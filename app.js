(function () {
  'use strict';

  var imgMod = window.MediaCompressImage;
  var videoProbe = window.MediaCompressVideoProbe;

  var MAX_RESULT_TOTAL_BYTES = 200000000;
  var MEMORY_LIMIT_REASON = '結果の合計容量の上限（200MB）に達したため、この画像の結果を保持できませんでした。保存や削除をしてから再試行してください';
  var SW_CACHE_NAME = 'media-compress-v1.5';
  var SW_READY_TIMEOUT_MS = 2500;
  var SW_STEP_TIMEOUT_MS = 5000;
  var SW_REGISTER_TIMEOUT_MS = 8000;
  var SW_REQUIRED_ASSETS = [
    './index.html',
    './styles.css',
    './app.js',
    './image-compress.js',
    './video-probe.js',
    './manifest.json',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './icons/icon-maskable-512.png',
    './icons/icon.svg'
  ];
  var OFFLINE_READY_TEXT = 'オフライン利用可';
  var OFFLINE_NOT_READY_TEXT = 'オフライン準備が未完了です（オンラインで再読み込みすると準備されます）';

  var intakeChain = Promise.resolve();

  var state = {
    activeTab: 'image',
    mode: 'target',
    targetMB: 1,
    qualityPercent: 80,
    format: 'image/webp',
    maxLongEdge: 0,
    isProcessing: false,
    isSavingAll: false,
    intakeGeneration: 0,
    queue: [],
    nextId: 1,
    videoProbed: false,
    previewItemId: null,
    previewMode: 'split',
    noticeImportant: false,
    noticeTag: null,
    noticeBaseMessage: null
  };

  var dom = {};

  function cacheDom() {
    dom.tabImageBtn = document.getElementById('tabImageBtn');
    dom.tabVideoBtn = document.getElementById('tabVideoBtn');
    dom.imagePanel = document.getElementById('imagePanel');
    dom.videoPanel = document.getElementById('videoPanel');

    dom.fileInput = document.getElementById('fileInput');
    dom.modeTargetRadio = document.getElementById('modeTarget');
    dom.modeQualityRadio = document.getElementById('modeQuality');
    dom.targetSection = document.getElementById('targetSection');
    dom.qualitySection = document.getElementById('qualitySection');
    dom.presetButtons = Array.prototype.slice.call(document.querySelectorAll('[data-preset-mb]'));
    dom.targetMbInput = document.getElementById('targetMbInput');
    dom.qualityRange = document.getElementById('qualityRange');
    dom.qualityValueLabel = document.getElementById('qualityValueLabel');
    dom.formatRadios = Array.prototype.slice.call(document.querySelectorAll('input[name="outputFormat"]'));
    dom.maxLongEdgeSelect = document.getElementById('maxLongEdgeSelect');

    dom.startBtn = document.getElementById('startBtn');
    dom.saveAllBtn = document.getElementById('saveAllBtn');
    dom.clearAllBtn = document.getElementById('clearAllBtn');

    dom.noticeBanner = document.getElementById('noticeBanner');
    dom.noticeText = document.getElementById('noticeText');
    dom.noticeCloseBtn = document.getElementById('noticeCloseBtn');
    dom.queueSummary = document.getElementById('queueSummary');
    dom.queueList = document.getElementById('queueList');

    dom.videoProbeResult = document.getElementById('videoProbeResult');
    dom.reprobeBtn = document.getElementById('reprobeBtn');

    dom.offlineStatus = document.getElementById('offlineStatus');

    dom.previewModal = document.getElementById('previewModal');
    dom.previewTitle = document.getElementById('previewTitle');
    dom.previewCloseBtn = document.getElementById('previewCloseBtn');
    dom.previewModeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-preview-mode]'));
    dom.previewStage = document.getElementById('previewStage');
    dom.previewMeta = document.getElementById('previewMeta');
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  function createEl(tag, className, text) {
    var el = document.createElement(tag);
    if (className) {
      el.className = className;
    }
    if (typeof text === 'string') {
      el.textContent = text;
    }
    return el;
  }

  function showNotice(message, type, tag) {
    if (!dom.noticeBanner || !dom.noticeText) return;
    var noticeType = type || 'info';
    var isNewImportant = noticeType === 'error' || noticeType === 'warn';
    if (state.noticeImportant === true && !isNewImportant) {
      return;
    }
    dom.noticeText.textContent = message;
    dom.noticeBanner.className = 'notice-banner notice-' + noticeType;
    dom.noticeBanner.hidden = false;
    state.noticeImportant = isNewImportant;
    state.noticeTag = tag || null;
    if (state.noticeTag !== 'target-guidance') {
      state.noticeBaseMessage = null;
    }
  }

  function hideNotice() {
    state.noticeImportant = false;
    state.noticeTag = null;
    state.noticeBaseMessage = null;
    if (!dom.noticeBanner) return;
    dom.noticeBanner.hidden = true;
    dom.noticeText.textContent = '';
  }

  function hideNoticeIfNotImportant() {
    if (!state.noticeImportant) {
      hideNotice();
    }
  }

  function checkCanShareFile(blob, fileName) {
    if (!blob || !blob.type ||
      typeof navigator === 'undefined' ||
      typeof navigator.share !== 'function' ||
      typeof navigator.canShare !== 'function' ||
      typeof File !== 'function') {
      return false;
    }
    try {
      var shareFile = new File([blob], fileName, {
        type: blob.type
      });
      return navigator.canShare({ files: [shareFile] }) === true;
    } catch (err) {
      return false;
    }
  }

  function ensureOriginalUrl(item) {
    if (!item) return null;
    if (!item.originalUrl && item.file) {
      item.originalUrl = URL.createObjectURL(item.file);
    }
    return item.originalUrl;
  }

  function revokeItemUrls(item) {
    if (!item) return;
    if (item.originalUrl) {
      URL.revokeObjectURL(item.originalUrl);
      item.originalUrl = null;
    }
    if (item.thumbUrl) {
      URL.revokeObjectURL(item.thumbUrl);
      item.thumbUrl = null;
    }
    if (item.resultUrl) {
      URL.revokeObjectURL(item.resultUrl);
      item.resultUrl = null;
    }
    if (item.resultThumbUrl) {
      URL.revokeObjectURL(item.resultThumbUrl);
      item.resultThumbUrl = null;
    }
  }

  function revokeResultUrl(item) {
    if (!item) return;
    if (item.resultUrl) {
      URL.revokeObjectURL(item.resultUrl);
      item.resultUrl = null;
    }
    if (item.resultThumbUrl) {
      URL.revokeObjectURL(item.resultThumbUrl);
      item.resultThumbUrl = null;
    }
  }

  function getTotalResultBytes(excludeItemId) {
    var total = 0;
    for (var i = 0; i < state.queue.length; i += 1) {
      var it = state.queue[i];
      if (it.id === excludeItemId) continue;
      if (it.result && it.result.blob && typeof it.result.blob.size === 'number') {
        total += it.result.blob.size;
      }
    }
    return total;
  }

  function buildSettingsKey(opts) {
    var normalizedMode = opts.mode === 'quality' ? 'quality' : 'target';
    var normalizedTarget = null;
    var normalizedQuality = null;

    if (normalizedMode === 'target') {
      try {
        normalizedTarget = imgMod.mbToBytes(opts.targetMB);
      } catch (err) {
        normalizedTarget = opts.targetMB;
      }
    } else {
      normalizedQuality = Number(opts.qualityPercent);
    }

    return JSON.stringify({
      mode: normalizedMode,
      targetMB: normalizedTarget,
      qualityPercent: normalizedQuality,
      format: opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp',
      maxLongEdge: Number(opts.maxLongEdge) || 0
    });
  }

  function getCurrentSettingsKey() {
    var effectiveTarget = state.targetMB;
    if (state.mode === 'target' && dom.targetMbInput) {
      var rawVal = dom.targetMbInput.value;
      try {
        imgMod.mbToBytes(rawVal);
        effectiveTarget = rawVal;
      } catch (err) {
        effectiveTarget = state.targetMB;
      }
    }
    return buildSettingsKey({
      mode: state.mode,
      targetMB: effectiveTarget,
      qualityPercent: state.qualityPercent,
      format: state.format,
      maxLongEdge: state.maxLongEdge
    });
  }

  function isItemStale(item) {
    if (!item || !item.result || !item.resultSettingsKey) {
      return false;
    }
    if (item.status !== 'done' && item.status !== 'exceeded') {
      return false;
    }
    return item.resultSettingsKey !== getCurrentSettingsKey();
  }

  function formatTargetMbText(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes)) {
      return null;
    }
    var mb = bytes / 1000000;
    if (!Number.isFinite(mb)) {
      return null;
    }
    return mb.toFixed(6).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  }

  function getBulkSaveGuidance() {
    var count = 0;
    var firstItem = null;
    for (var i = 0; i < state.queue.length; i += 1) {
      var item = state.queue[i];
      if (item.status === 'done' && !isItemStale(item) && item.result && item.resultUrl) {
        if (!firstItem) {
          firstItem = item;
        }
        count += 1;
      }
    }
    if (count === 0) {
      return null;
    }
    var targetMBText = null;
    if (firstItem && firstItem.resultSettingsKey) {
      try {
        var parsed = JSON.parse(firstItem.resultSettingsKey);
        if (parsed && parsed.mode === 'target' && typeof parsed.targetMB === 'number') {
          targetMBText = formatTargetMbText(parsed.targetMB);
        }
      } catch (err) {
        targetMBText = null;
      }
    }
    return {
      count: count,
      targetMBText: targetMBText
    };
  }

  function buildTargetGuidanceMessage(baseMsg, guidance) {
    var base = baseMsg || '目標サイズは 0 より大きい数値（MB）を入力してください。';
    if (!guidance) {
      return base;
    }
    var sep = /[。！？]$/.test(base) ? '' : '。';
    if (guidance.targetMBText) {
      return base + sep + 'なお、目標 ' + guidance.targetMBText + ' MB で処理した結果 ' + guidance.count + ' 件は、そのまま「まとめて保存」できます。';
    }
    return base + sep + 'なお、保存できる結果が ' + guidance.count + ' 件あります。そのまま「まとめて保存」できます。';
  }

  function isTargetInputErrorNotice() {
    return state.noticeTag === 'target-guidance' || state.noticeTag === 'target-input-error';
  }

  function clearTargetInputErrorNotice() {
    if (isTargetInputErrorNotice()) {
      hideNotice();
    }
  }

  function refreshTargetGuidanceNotice() {
    if (state.noticeTag === 'target-input-error') {
      hideNotice();
      return;
    }
    if (state.noticeTag !== 'target-guidance') {
      return;
    }
    var guidance = getBulkSaveGuidance();
    if (!guidance) {
      hideNotice();
      return;
    }
    var baseMsg = state.noticeBaseMessage || '目標サイズは 0 より大きい数値（MB）を入力してください。';
    showNotice(buildTargetGuidanceMessage(baseMsg, guidance), 'error', 'target-guidance');
  }

  function makeUniqueFileName(desiredName, currentItemId) {
    var used = Object.create(null);
    for (var i = 0; i < state.queue.length; i += 1) {
      var other = state.queue[i];
      if (other.id === currentItemId) continue;
      if (other.result && other.result.fileName) {
        used[other.result.fileName.toLowerCase()] = true;
      }
    }
    if (!used[desiredName.toLowerCase()]) {
      return desiredName;
    }
    var dotIdx = desiredName.lastIndexOf('.');
    var stem = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
    var ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';
    var counter = 2;
    while (true) {
      var candidate = stem + '-' + counter + ext;
      if (!used[candidate.toLowerCase()]) {
        return candidate;
      }
      counter += 1;
    }
  }

  function switchTab(tabName) {
    state.activeTab = tabName === 'video' ? 'video' : 'image';
    var isImage = state.activeTab === 'image';

    dom.tabImageBtn.classList.toggle('is-active', isImage);
    dom.tabImageBtn.setAttribute('aria-selected', isImage ? 'true' : 'false');
    dom.tabVideoBtn.classList.toggle('is-active', !isImage);
    dom.tabVideoBtn.setAttribute('aria-selected', !isImage ? 'true' : 'false');

    dom.imagePanel.hidden = !isImage;
    dom.videoPanel.hidden = isImage;

    if (!isImage && !state.videoProbed && videoProbe) {
      state.videoProbed = true;
      videoProbe.renderProbe(dom.videoProbeResult);
    }
  }

  function syncSettingsUi() {
    var busy = state.isProcessing || state.isSavingAll;
    var isTarget = state.mode === 'target';
    dom.targetSection.hidden = !isTarget;
    dom.qualitySection.hidden = isTarget;
    dom.qualityValueLabel.textContent = state.qualityPercent + '%';

    var currentTargetBytes = null;
    try {
      currentTargetBytes = imgMod.mbToBytes(state.targetMB);
    } catch (err) {
      currentTargetBytes = null;
    }

    dom.presetButtons.forEach(function (btn) {
      var presetRaw = btn.getAttribute('data-preset-mb');
      var isPresetSelected = false;
      if (currentTargetBytes !== null) {
        try {
          isPresetSelected = imgMod.mbToBytes(presetRaw) === currentTargetBytes;
        } catch (err) {
          isPresetSelected = false;
        }
      }
      btn.classList.toggle('is-selected', isPresetSelected);
      btn.disabled = busy;
    });

    dom.modeTargetRadio.disabled = busy;
    dom.modeQualityRadio.disabled = busy;
    dom.targetMbInput.disabled = busy;
    dom.qualityRange.disabled = busy;
    dom.formatRadios.forEach(function (r) {
      r.disabled = busy;
    });
    dom.maxLongEdgeSelect.disabled = busy;
    dom.fileInput.disabled = busy;
  }

  function onSettingsChanged() {
    renderQueue();
    updateControls();
    refreshTargetGuidanceNotice();
  }

  function getActionStats() {
    var total = state.queue.length;
    var pendingCount = 0;
    var processingCount = 0;
    var doneCount = 0;
    var exceededCount = 0;
    var errorCount = 0;
    var staleCount = 0;
    var savableCount = 0;
    var reprocessCount = 0;

    for (var i = 0; i < total; i += 1) {
      var item = state.queue[i];
      var st = item.status;
      var stale = isItemStale(item);

      if (st === 'pending') {
        pendingCount += 1;
        reprocessCount += 1;
      } else if (st === 'processing') {
        processingCount += 1;
      } else if (st === 'error') {
        errorCount += 1;
        reprocessCount += 1;
      } else if (stale) {
        staleCount += 1;
        reprocessCount += 1;
      } else if (st === 'done') {
        doneCount += 1;
        if (item.result && item.resultUrl) {
          savableCount += 1;
        }
      } else if (st === 'exceeded') {
        exceededCount += 1;
      }
    }

    return {
      total: total,
      pendingCount: pendingCount,
      processingCount: processingCount,
      doneCount: doneCount,
      exceededCount: exceededCount,
      errorCount: errorCount,
      staleCount: staleCount,
      savableCount: savableCount,
      reprocessCount: reprocessCount,
      finishedInRun: doneCount + exceededCount + errorCount + staleCount
    };
  }

  function updateControls() {
    var stats = getActionStats();
    var busy = state.isProcessing || state.isSavingAll;
    syncSettingsUi();

    if (state.isProcessing) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理中… (' + stats.finishedInRun + '/' + stats.total + ')';
    } else if (state.isSavingAll) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = 'まとめて保存中…';
    } else if (stats.total === 0) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理を開始';
    } else if (stats.reprocessCount > 0) {
      dom.startBtn.disabled = false;
      dom.startBtn.textContent = '処理を開始 (' + stats.reprocessCount + '件)';
    } else {
      dom.startBtn.disabled = false;
      dom.startBtn.textContent = '現在の設定で再圧縮';
    }

    var showSaveAll = stats.savableCount > 0 && stats.processingCount === 0;
    var canSaveAll = !busy && showSaveAll;
    dom.saveAllBtn.hidden = !showSaveAll && !state.isSavingAll;
    dom.saveAllBtn.disabled = !canSaveAll;
    if (state.isSavingAll) {
      dom.saveAllBtn.textContent = 'まとめて保存中…';
    } else if (showSaveAll) {
      dom.saveAllBtn.textContent = 'まとめて保存 (' + stats.savableCount + '件)';
    }

    dom.clearAllBtn.disabled = busy || stats.total === 0;

    if (stats.total === 0) {
      dom.queueSummary.textContent = '画像を選ぶとここに一覧が表示されます';
    } else {
      var parts = [
        '完了 ' + stats.doneCount,
        '目標超過 ' + stats.exceededCount,
        '失敗 ' + stats.errorCount
      ];
      if (stats.pendingCount > 0) {
        parts.push('待機 ' + stats.pendingCount);
      }
      if (stats.staleCount > 0) {
        parts.push('旧設定 ' + stats.staleCount);
      }
      dom.queueSummary.textContent = '全 ' + stats.total + ' 件（' + parts.join(' / ') + '）';
    }
  }

  function handleFileSelection(fileList) {
    if (!fileList || fileList.length === 0) {
      return Promise.resolve();
    }

    var files = Array.prototype.slice.call(fileList);
    var myGen = state.intakeGeneration;

    var run = intakeChain.then(function () {
      return processFileSelectionBatch(files, myGen);
    });
    intakeChain = run.then(function () {}, function () {});
    return run;
  }

  async function processFileSelectionBatch(files, myGen) {
    while ((state.isProcessing || state.isSavingAll) && state.intakeGeneration === myGen) {
      await delay(120);
    }
    if (state.intakeGeneration !== myGen) {
      return;
    }

    var rejectedVideos = [];
    var rejectedUnknown = [];
    var rejectedReasons = [];
    var addedCount = 0;

    for (var i = 0; i < files.length; i += 1) {
      if (state.intakeGeneration !== myGen) {
        return;
      }

      var file = files[i];
      var fileName = file && file.name ? file.name : 'ファイル';
      var inspected;
      try {
        inspected = await imgMod.inspectFile(file);
      } catch (err) {
        if (state.intakeGeneration !== myGen) {
          return;
        }
        rejectedUnknown.push(fileName);
        continue;
      }

      if (state.intakeGeneration !== myGen) {
        return;
      }

      if (inspected.kind === 'video') {
        rejectedVideos.push(fileName);
        continue;
      }

      if (inspected.kind === 'unknown') {
        rejectedUnknown.push(
          inspected.rejectReason ? (fileName + '（' + inspected.rejectReason + '）') : fileName
        );
        continue;
      }

      if (inspected.rejectReason) {
        rejectedReasons.push(fileName + '（' + inspected.rejectReason + '）');
        continue;
      }

      var thumbBlob = null;
      if (typeof imgMod.makeThumbnail === 'function') {
        try {
          thumbBlob = await imgMod.makeThumbnail(file);
        } catch (thumbErr) {
          thumbBlob = null;
        }
      }

      if (state.intakeGeneration !== myGen) {
        return;
      }

      var thumbUrl = thumbBlob ? URL.createObjectURL(thumbBlob) : null;

      if (state.intakeGeneration !== myGen) {
        if (thumbUrl) {
          URL.revokeObjectURL(thumbUrl);
        }
        return;
      }

      state.queue.push({
        id: state.nextId,
        file: file,
        name: fileName,
        originalBytes: file.size || 0,
        originalUrl: null,
        thumbUrl: thumbUrl,
        inputFormat: inspected.format,
        animatedInput: Boolean(inspected.animated),
        isHeic: inspected.format === 'heic' || inspected.format === 'heif',
        status: 'pending',
        errorReason: '',
        result: null,
        resultUrl: null,
        resultThumbUrl: null,
        resultSettingsKey: null,
        canShare: false
      });
      state.nextId += 1;
      addedCount += 1;
    }

    if (state.intakeGeneration !== myGen) {
      return;
    }

    var messages = [];
    if (rejectedVideos.length > 0) {
      messages.push('動画は未対応です（除外: ' + rejectedVideos.join('、') + '）');
    }
    if (rejectedUnknown.length > 0) {
      messages.push('形式を判定できませんでした（除外: ' + rejectedUnknown.join('、') + '）');
    }
    if (rejectedReasons.length > 0) {
      messages.push('処理上限等のため除外しました: ' + rejectedReasons.join('、'));
    }

    if (messages.length > 0) {
      showNotice(messages.join(' / '), 'error');
    } else if (addedCount > 0) {
      hideNoticeIfNotImportant();
    }

    renderQueue();
    updateControls();
  }

  function formatReductionLabel(originalBytes, resultBytes) {
    var orig = Number(originalBytes);
    var res = Number(resultBytes);
    if (!Number.isFinite(orig) || !Number.isFinite(res)) {
      return '変化なし';
    }
    var diff = res - orig;
    if (diff === 0) {
      return '変化なし';
    }
    if (orig <= 0) {
      return diff > 0 ? '増加' : '削減';
    }
    var absPercent = (Math.abs(diff) / orig) * 100;
    if (absPercent < 0.1) {
      return diff > 0 ? '0.1%未満増加' : '0.1%未満削減';
    }
    var rounded = absPercent.toFixed(1);
    return diff > 0 ? '+' + rounded + '% 増加' : '-' + rounded + '% 削減';
  }

  function statusInfo(item) {
    if (item.status === 'processing') {
      return { cls: 'status-processing', text: '処理中' };
    }
    if (item.status === 'error') {
      return { cls: 'status-error', text: '失敗' };
    }
    if (item.status === 'exceeded') {
      return { cls: 'status-warn', text: '目標超過' };
    }
    if (item.status === 'done') {
      return { cls: 'status-done', text: '完了' };
    }
    return { cls: 'status-pending', text: '待機中' };
  }

  function triggerDownload(url, fileName) {
    if (!url) {
      throw new Error('保存用データが見つかりません');
    }
    var link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  function downloadItem(item) {
    if (!item || !item.result || !item.resultUrl) {
      return;
    }
    triggerDownload(item.resultUrl, item.result.fileName);
  }

  async function shareItem(item) {
    if (!item || !item.result || !item.result.blob || !item.canShare) {
      return;
    }
    try {
      var shareFile = new File([item.result.blob], item.result.fileName, {
        type: item.result.blob.type || item.result.mimeType
      });
      if (!navigator.canShare || !navigator.canShare({ files: [shareFile] })) {
        showNotice('この端末ではファイル共有を利用できません。「保存」をお使いください。', 'warn');
        return;
      }
      await navigator.share({
        files: [shareFile],
        title: item.result.fileName
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      showNotice('共有に失敗しました。端末の共有先設定を確認するか「保存」をお使いください。', 'error');
    }
  }

  function removeItem(itemId) {
    if (state.isProcessing || state.isSavingAll) {
      return;
    }
    var index = -1;
    for (var i = 0; i < state.queue.length; i += 1) {
      if (state.queue[i].id === itemId) {
        index = i;
        break;
      }
    }
    if (index === -1) {
      return;
    }
    var removed = state.queue.splice(index, 1)[0];
    revokeItemUrls(removed);

    if (state.previewItemId === itemId) {
      closePreviewModal();
    }

    renderQueue();
    updateControls();
    refreshTargetGuidanceNotice();
  }

  function clearAllItems() {
    if (state.isProcessing || state.isSavingAll) {
      return;
    }
    state.intakeGeneration += 1;
    for (var i = 0; i < state.queue.length; i += 1) {
      revokeItemUrls(state.queue[i]);
    }
    state.queue = [];
    closePreviewModal();
    hideNotice();
    renderQueue();
    updateControls();
  }

  function renderQueue() {
    dom.queueList.textContent = '';

    if (state.queue.length === 0) {
      dom.queueList.appendChild(
        createEl('div', 'empty-state', '圧縮したい画像を上のボタンから選択してください。')
      );
      return;
    }

    for (var i = 0; i < state.queue.length; i += 1) {
      dom.queueList.appendChild(buildQueueCard(state.queue[i]));
    }
  }

  function buildQueueCard(item) {
    var hasResult = (item.status === 'done' || item.status === 'exceeded') && Boolean(item.result);
    var stale = isItemStale(item);
    var busy = state.isProcessing || state.isSavingAll;

    var card = createEl('article', 'queue-card');
    card.setAttribute('data-item-id', String(item.id));

    var top = createEl('div', 'queue-card-top');

    var thumbWrap = createEl('div', 'queue-thumb-wrap');
    if (item.thumbUrl) {
      var thumbImg = document.createElement('img');
      thumbImg.className = 'queue-thumb';
      thumbImg.src = item.thumbUrl;
      thumbImg.alt = item.name;
      thumbImg.loading = 'lazy';
      thumbWrap.appendChild(thumbImg);
    } else {
      thumbWrap.appendChild(createEl('div', 'queue-thumb-placeholder', 'プレビューを表示できません'));
    }
    top.appendChild(thumbWrap);

    var info = createEl('div', 'queue-info');
    var headerRow = createEl('div', 'queue-header-row');
    headerRow.appendChild(createEl('h3', 'queue-filename', item.name));

    var badgesWrap = createEl('div', 'queue-badges');
    var badgeMeta = statusInfo(item);
    badgesWrap.appendChild(createEl('span', 'status-badge ' + badgeMeta.cls, badgeMeta.text));
    if (stale) {
      badgesWrap.appendChild(createEl('span', 'status-badge status-warn', '設定変更あり'));
    }
    headerRow.appendChild(badgesWrap);
    info.appendChild(headerRow);

    if (hasResult) {
      var res = item.result;
      var sizeLine = createEl(
        'p',
        'queue-size-line',
        imgMod.formatBytes(res.originalBytes) + ' → ' + imgMod.formatBytes(res.resultBytes)
      );
      var reductionSpan = createEl(
        'span',
        'reduction-pill ' + (res.resultBytes > res.originalBytes ? 'is-larger' : 'is-smaller'),
        formatReductionLabel(res.originalBytes, res.resultBytes)
      );
      sizeLine.appendChild(document.createTextNode(' '));
      sizeLine.appendChild(reductionSpan);
      info.appendChild(sizeLine);

      var detailText = res.resultWidth + '×' + res.resultHeight + 'px' +
        ' / 品質 ' + Math.round(res.quality * 100) + '%' +
        ' / ' + res.fileName;
      info.appendChild(createEl('p', 'queue-meta-line', detailText));

      if (item.status === 'exceeded') {
        var actualFormatted = imgMod.formatBytes(res.resultBytes);
        var actualRaw = Number(res.resultBytes).toLocaleString('en-US');
        var targetFormatted = res.targetBytes !== null ? imgMod.formatBytes(res.targetBytes) : '-';
        var targetRaw = res.targetBytes !== null ? Number(res.targetBytes).toLocaleString('en-US') : '-';
        info.appendChild(
          createEl(
            'p',
            'queue-warn-text',
            '目標超過: ' + actualRaw + ' B（' + actualFormatted + ' / 目標 ' + targetRaw + ' B・' + targetFormatted + '）。最大長辺を下げるとさらに小さくできます。'
          )
        );
      }

      if (stale) {
        info.appendChild(
          createEl(
            'p',
            'queue-warn-text',
            '現在の設定と異なる旧設定の結果です。「処理を開始」で再処理できます（まとめて保存の対象外）。'
          )
        );
      }
    } else {
      info.appendChild(createEl('p', 'queue-size-line', '元容量: ' + imgMod.formatBytes(item.originalBytes)));
    }

    if (item.animatedInput || (item.result && item.result.animatedInput)) {
      info.appendChild(createEl('p', 'queue-note-text', 'アニメーション画像は先頭フレームの静止画として圧縮されます。'));
    }

    if (item.isHeic) {
      info.appendChild(createEl('p', 'queue-warn-text', 'HEIC/HEIF形式はこのブラウザで読み込めない場合があります。'));
    }

    if (item.status === 'error' && item.errorReason) {
      info.appendChild(createEl('p', 'queue-error-text', '失敗理由: ' + item.errorReason));
    }

    top.appendChild(info);
    card.appendChild(top);

    if (hasResult && item.resultUrl) {
      var compare = createEl('div', 'compare-strip compare-strip-single');
      var afterPane = createEl('figure', 'compare-pane');
      if (item.resultThumbUrl) {
        var afterImg = document.createElement('img');
        afterImg.src = item.resultThumbUrl;
        afterImg.alt = '圧縮後: ' + item.result.fileName;
        afterImg.loading = 'lazy';
        afterPane.appendChild(afterImg);
      } else {
        afterPane.appendChild(createEl('div', 'queue-thumb-placeholder', 'プレビューを表示できません'));
      }
      afterPane.appendChild(
        createEl(
          'figcaption',
          'compare-caption',
          '圧縮後 (' + imgMod.formatBytes(item.result.resultBytes) + ') ・ タップで前後比較'
        )
      );

      compare.appendChild(afterPane);
      compare.addEventListener('click', function () {
        openPreviewModal(item.id);
      });
      card.appendChild(compare);
    }

    var actions = createEl('div', 'queue-actions');

    if (hasResult) {
      var previewBtn = createEl('button', 'btn btn-ghost btn-sm', '見比べる');
      previewBtn.type = 'button';
      previewBtn.addEventListener('click', function () {
        openPreviewModal(item.id);
      });
      actions.appendChild(previewBtn);

      var saveBtn = createEl('button', 'btn btn-primary btn-sm', '保存');
      saveBtn.type = 'button';
      saveBtn.addEventListener('click', function () {
        downloadItem(item);
      });
      actions.appendChild(saveBtn);

      if (item.canShare) {
        var shareBtn = createEl('button', 'btn btn-secondary btn-sm', '共有');
        shareBtn.type = 'button';
        shareBtn.addEventListener('click', function () {
          shareItem(item);
        });
        actions.appendChild(shareBtn);
      }
    }

    var deleteBtn = createEl('button', 'btn btn-danger-ghost btn-sm', '削除');
    deleteBtn.type = 'button';
    deleteBtn.disabled = busy;
    deleteBtn.addEventListener('click', function () {
      removeItem(item.id);
    });
    actions.appendChild(deleteBtn);

    card.appendChild(actions);
    return card;
  }

  function findItemById(id) {
    for (var i = 0; i < state.queue.length; i += 1) {
      if (state.queue[i].id === id) {
        return state.queue[i];
      }
    }
    return null;
  }

  function openPreviewModal(itemId) {
    var item = findItemById(itemId);
    if (!item || !item.result || !item.resultUrl) {
      return;
    }
    state.previewItemId = itemId;
    state.previewMode = 'split';
    renderPreviewModal(item);
    dom.previewModal.hidden = false;
  }

  function closePreviewModal() {
    state.previewItemId = null;
    if (dom.previewModal) {
      dom.previewModal.hidden = true;
      dom.previewStage.textContent = '';
    }
  }

  function renderPreviewModal(item) {
    dom.previewTitle.textContent = item.name;
    dom.previewMeta.textContent =
      imgMod.formatBytes(item.result.originalBytes) + ' → ' +
      imgMod.formatBytes(item.result.resultBytes) + ' (' +
      formatReductionLabel(item.result.originalBytes, item.result.resultBytes) + ')';

    dom.previewModeBtns.forEach(function (btn) {
      var m = btn.getAttribute('data-preview-mode');
      btn.classList.toggle('is-active', m === state.previewMode);
    });

    dom.previewStage.textContent = '';
    dom.previewStage.className = 'preview-stage mode-' + state.previewMode;

    if (state.previewMode === 'split' || state.previewMode === 'before') {
      var figBefore = createEl('figure', 'preview-figure');
      figBefore.appendChild(createEl('figcaption', 'preview-label', '圧縮前'));
      var imgBefore = document.createElement('img');
      imgBefore.src = ensureOriginalUrl(item) || '';
      imgBefore.alt = '圧縮前';
      figBefore.appendChild(imgBefore);
      dom.previewStage.appendChild(figBefore);
    }

    if (state.previewMode === 'split' || state.previewMode === 'after') {
      var figAfter = createEl('figure', 'preview-figure');
      figAfter.appendChild(createEl('figcaption', 'preview-label', '圧縮後'));
      var imgAfter = document.createElement('img');
      imgAfter.src = item.resultUrl;
      imgAfter.alt = '圧縮後';
      figAfter.appendChild(imgAfter);
      dom.previewStage.appendChild(figAfter);
    }
  }

  async function startProcessing() {
    if (state.isProcessing || state.isSavingAll || state.queue.length === 0) {
      return;
    }

    if (state.mode === 'target') {
      var rawTargetStr = dom.targetMbInput.value;
      try {
        imgMod.mbToBytes(rawTargetStr);
      } catch (targetErr) {
        var targetErrMsg = targetErr && targetErr.message
          ? targetErr.message
          : '目標サイズは 0 より大きい数値（MB）を入力してください。';
        var guidance = getBulkSaveGuidance();
        if (guidance) {
          state.noticeBaseMessage = targetErrMsg;
          showNotice(buildTargetGuidanceMessage(targetErrMsg, guidance), 'error', 'target-guidance');
        } else {
          state.noticeBaseMessage = null;
          showNotice(targetErrMsg, 'error', 'target-input-error');
        }
        return;
      }
      state.targetMB = rawTargetStr;
    }

    var targets = state.queue.filter(function (item) {
      return item.status === 'pending' || item.status === 'error' || isItemStale(item);
    });

    if (targets.length === 0) {
      targets = state.queue.slice();
    }

    for (var r = 0; r < targets.length; r += 1) {
      revokeResultUrl(targets[r]);
      targets[r].result = null;
      targets[r].resultSettingsKey = null;
      targets[r].canShare = false;
      targets[r].errorReason = '';
      targets[r].status = 'pending';
    }

    hideNotice();
    state.isProcessing = true;
    renderQueue();
    updateControls();

    var optionsSnapshot = {
      mode: state.mode,
      targetMB: state.targetMB,
      qualityPercent: state.qualityPercent,
      format: state.format,
      maxLongEdge: state.maxLongEdge
    };
    var settingsKeySnapshot = buildSettingsKey(optionsSnapshot);

    var memoryLimitHit = false;

    for (var i = 0; i < targets.length; i += 1) {
      var item = targets[i];

      if (getTotalResultBytes(item.id) >= MAX_RESULT_TOTAL_BYTES) {
        memoryLimitHit = true;
        for (var m0 = i; m0 < targets.length; m0 += 1) {
          var rem0 = targets[m0];
          revokeResultUrl(rem0);
          rem0.result = null;
          rem0.resultSettingsKey = null;
          rem0.canShare = false;
          rem0.status = 'error';
          rem0.errorReason = MEMORY_LIMIT_REASON;
        }
        break;
      }

      item.status = 'processing';
      item.errorReason = '';
      renderQueue();
      updateControls();
      await delay(16);

      try {
        var result = await imgMod.compressImage(item.file, optionsSnapshot);
        var existingBytes = getTotalResultBytes(item.id);
        var nextBytes = result && result.blob && typeof result.blob.size === 'number' ? result.blob.size : 0;

        if (existingBytes + nextBytes > MAX_RESULT_TOTAL_BYTES) {
          memoryLimitHit = true;
          for (var m1 = i; m1 < targets.length; m1 += 1) {
            var rem1 = targets[m1];
            revokeResultUrl(rem1);
            rem1.result = null;
            rem1.resultSettingsKey = null;
            rem1.canShare = false;
            rem1.status = 'error';
            rem1.errorReason = MEMORY_LIMIT_REASON;
          }
          break;
        }

        result.fileName = makeUniqueFileName(result.fileName, item.id);
        revokeResultUrl(item);
        item.result = result;
        item.resultUrl = URL.createObjectURL(result.blob);
        var resultThumbBlob = null;
        if (typeof imgMod.makeThumbnail === 'function') {
          try {
            resultThumbBlob = await imgMod.makeThumbnail(result.blob);
          } catch (resultThumbErr) {
            resultThumbBlob = null;
          }
        }
        item.resultThumbUrl = resultThumbBlob ? URL.createObjectURL(resultThumbBlob) : null;
        item.resultSettingsKey = settingsKeySnapshot;
        item.canShare = checkCanShareFile(result.blob, result.fileName);
        if (result.animatedInput) {
          item.animatedInput = true;
        }

        if (result.mode === 'target' && !result.reachedTarget) {
          item.status = 'exceeded';
        } else {
          item.status = 'done';
        }
      } catch (err) {
        revokeResultUrl(item);
        item.result = null;
        item.resultSettingsKey = null;
        item.canShare = false;
        item.status = 'error';
        item.errorReason = err && err.message ? err.message : '圧縮中に不明なエラーが発生しました';
      }

      renderQueue();
      updateControls();
    }

    state.isProcessing = false;
    renderQueue();
    updateControls();

    var totalDoneCount = 0;
    var totalExceededCount = 0;
    var totalFailedCount = 0;
    for (var q = 0; q < state.queue.length; q += 1) {
      var qStatus = state.queue[q].status;
      if (qStatus === 'done') {
        totalDoneCount += 1;
      } else if (qStatus === 'exceeded') {
        totalExceededCount += 1;
      } else if (qStatus === 'error') {
        totalFailedCount += 1;
      }
    }

    if (memoryLimitHit) {
      showNotice(MEMORY_LIMIT_REASON, 'error');
    } else if (totalFailedCount > 0 && totalExceededCount > 0) {
      showNotice('一部の画像で失敗（' + totalFailedCount + '件）・目標超過（' + totalExceededCount + '件）がありました。各項目を確認してください。', 'error');
    } else if (totalFailedCount > 0) {
      showNotice('一部の画像で圧縮に失敗しました（' + totalFailedCount + '件）。各項目の失敗理由を確認してください。', 'error');
    } else if (totalExceededCount > 0) {
      showNotice('処理が完了しました。' + totalExceededCount + '件は目標超過のため「まとめて保存」の対象外です（個別保存できます）。', 'warn');
    } else if (state.queue.length > 0 && totalDoneCount === state.queue.length) {
      showNotice('すべての画像の圧縮が完了しました。', 'info');
    }
  }

  async function saveAllCompleted() {
    if (state.isProcessing || state.isSavingAll) {
      return;
    }

    var snapshot = [];
    for (var i = 0; i < state.queue.length; i += 1) {
      var it = state.queue[i];
      if (it.status === 'done' && !isItemStale(it) && it.result && it.resultUrl) {
        snapshot.push({
          resultUrl: it.resultUrl,
          fileName: it.result.fileName
        });
      }
    }
    if (snapshot.length === 0) {
      return;
    }

    if (state.noticeTag === 'bulk-save') {
      hideNotice();
    }

    state.isSavingAll = true;
    renderQueue();
    updateControls();

    var savedCount = 0;
    var failedCount = 0;
    try {
      for (var s = 0; s < snapshot.length; s += 1) {
        var entry = snapshot[s];
        if (!entry.resultUrl) {
          failedCount += 1;
          continue;
        }
        try {
          triggerDownload(entry.resultUrl, entry.fileName);
          savedCount += 1;
        } catch (dlErr) {
          failedCount += 1;
        }
        if (s < snapshot.length - 1) {
          await delay(350);
        }
      }
    } finally {
      state.isSavingAll = false;
      renderQueue();
      updateControls();
    }

    if (failedCount > 0) {
      showNotice(
        'まとめて保存の一部（' + failedCount + '件）を開始できませんでした（開始済み: ' + savedCount + '/' + snapshot.length + '件）。各項目の「保存」ボタンから個別に保存してください。',
        'error',
        'bulk-save'
      );
    } else if (savedCount < snapshot.length) {
      showNotice(
        'まとめて保存が中断されました（' + savedCount + '/' + snapshot.length + '件）。各項目の「保存」ボタンから個別に保存してください。',
        'warn',
        'bulk-save'
      );
    } else {
      showNotice(
        savedCount + '件の保存を開始しました。端末やブラウザの制限で一部が保存されない場合は、各項目の「保存」ボタンから個別に保存してください。',
        'info',
        'bulk-save'
      );
    }
  }

  function bindEvents() {
    dom.tabImageBtn.addEventListener('click', function () {
      switchTab('image');
    });
    dom.tabVideoBtn.addEventListener('click', function () {
      switchTab('video');
    });

    dom.fileInput.addEventListener('change', function (e) {
      var files = e.target.files ? Array.prototype.slice.call(e.target.files) : [];
      e.target.value = '';
      handleFileSelection(files);
    });

    dom.modeTargetRadio.addEventListener('change', function () {
      if (dom.modeTargetRadio.checked) {
        state.mode = 'target';
        clearTargetInputErrorNotice();
        onSettingsChanged();
      }
    });
    dom.modeQualityRadio.addEventListener('change', function () {
      if (dom.modeQualityRadio.checked) {
        state.mode = 'quality';
        clearTargetInputErrorNotice();
        onSettingsChanged();
      }
    });

    dom.presetButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mb = Number(btn.getAttribute('data-preset-mb'));
        if (Number.isFinite(mb) && mb > 0) {
          state.targetMB = mb;
          dom.targetMbInput.value = String(mb);
          clearTargetInputErrorNotice();
          onSettingsChanged();
        }
      });
    });

    dom.targetMbInput.addEventListener('input', function () {
      var raw = dom.targetMbInput.value;
      try {
        imgMod.mbToBytes(raw);
        state.targetMB = raw;
      } catch (err) {
        // 不正・空入力時は最後に確定した値を維持する
      }
      clearTargetInputErrorNotice();
      onSettingsChanged();
    });

    dom.qualityRange.addEventListener('input', function () {
      state.qualityPercent = Number(dom.qualityRange.value) || 80;
      dom.qualityValueLabel.textContent = state.qualityPercent + '%';
      onSettingsChanged();
    });

    dom.formatRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (radio.checked) {
          state.format = radio.value;
          onSettingsChanged();
        }
      });
    });

    dom.maxLongEdgeSelect.addEventListener('change', function () {
      state.maxLongEdge = Number(dom.maxLongEdgeSelect.value) || 0;
      onSettingsChanged();
    });

    dom.startBtn.addEventListener('click', startProcessing);
    dom.saveAllBtn.addEventListener('click', saveAllCompleted);
    dom.clearAllBtn.addEventListener('click', clearAllItems);
    dom.noticeCloseBtn.addEventListener('click', hideNotice);

    if (dom.reprobeBtn && videoProbe) {
      dom.reprobeBtn.addEventListener('click', function () {
        state.videoProbed = true;
        videoProbe.renderProbe(dom.videoProbeResult);
      });
    }

    dom.previewCloseBtn.addEventListener('click', closePreviewModal);
    dom.previewModal.addEventListener('click', function (e) {
      if (e.target === dom.previewModal) {
        closePreviewModal();
      }
    });
    dom.previewModeBtns.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var item = findItemById(state.previewItemId);
        if (!item) return;
        state.previewMode = btn.getAttribute('data-preview-mode') || 'split';
        renderPreviewModal(item);
      });
    });

    window.addEventListener('pagehide', function (event) {
      if (event && event.persisted) {
        return;
      }
      for (var i = 0; i < state.queue.length; i += 1) {
        revokeItemUrls(state.queue[i]);
      }
    });
  }


  // アプリ情報: 現在の公開URLの表示とコピー（APP-SPEC §12。外部通信は追加しない）
  function setupAppInfo() {
    var urlEl = document.getElementById('appUrlText');
    var btn = document.getElementById('copyAppUrlBtn');
    var feedback = document.getElementById('copyAppUrlFeedback');
    if (!urlEl || !btn) return;
    var appUrl = window.location.href.split('#')[0].split('?')[0].replace(/index\.html$/, '');
    urlEl.textContent = appUrl;
    var feedbackTimer = null;
    btn.addEventListener('click', function () {
      function showFeedback(text) {
        if (feedback) {
          feedback.textContent = text;
          if (feedbackTimer !== null && typeof window.clearTimeout === 'function') {
            window.clearTimeout(feedbackTimer);
          }
          feedbackTimer = window.setTimeout(function () {
            feedback.textContent = '';
            feedbackTimer = null;
          }, 2000);
        }
      }
      function done() {
        showFeedback('コピーしました');
      }
      function fail() {
        showFeedback('コピーできませんでした');
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(appUrl).then(done, function () { fallbackCopy(); });
      } else {
        fallbackCopy();
      }
      function fallbackCopy() {
        var ta = document.createElement('textarea');
        ta.value = appUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        var copied = false;
        try {
          copied = document.execCommand('copy') === true;
        } catch (e) {
          copied = false;
        }
        document.body.removeChild(ta);
        if (copied) {
          done();
        } else {
          fail();
        }
      }
    });
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timerId = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('操作がタイムアウトしました'));
      }, ms);

      Promise.resolve(promise).then(
        function (val) {
          if (settled) return;
          settled = true;
          if (typeof window.clearTimeout === 'function') {
            window.clearTimeout(timerId);
          }
          resolve(val);
        },
        function (err) {
          if (settled) return;
          settled = true;
          if (typeof window.clearTimeout === 'function') {
            window.clearTimeout(timerId);
          }
          reject(err);
        }
      );
    });
  }

  function setOfflineStatusText(text, isReady) {
    var el = dom.offlineStatus || document.getElementById('offlineStatus');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-ready', Boolean(isReady));
    el.classList.toggle('is-not-ready', !isReady);
  }

  var offlineCheckGeneration = 0;

  function getExpectedSwTarget() {
    var scriptUrl = new URL('./sw.js', window.location.href).href;
    var scopeUrl = new URL('./', scriptUrl).href;
    return {
      scriptUrl: scriptUrl,
      scopeUrl: scopeUrl
    };
  }

  function isMatchingActiveRegistration(reg, expectedScope, expectedScriptUrl) {
    if (!reg || reg.scope !== expectedScope) {
      return false;
    }
    if (!reg.active || reg.active.state !== 'activated') {
      return false;
    }
    if (typeof reg.active.scriptURL === 'string' && reg.active.scriptURL !== expectedScriptUrl) {
      return false;
    }
    return true;
  }

  function isMatchingController(controller, expectedScriptUrl) {
    return Boolean(
      controller &&
      typeof controller.scriptURL === 'string' &&
      controller.scriptURL === expectedScriptUrl
    );
  }

  async function resolveActiveRegistration(target) {
    var sw = navigator.serviceWorker;
    if (!sw) {
      return null;
    }

    var expected = target || getExpectedSwTarget();
    var expectedScope = expected.scopeUrl;
    var expectedScriptUrl = expected.scriptUrl;

    var reg = null;
    if (typeof sw.getRegistration === 'function') {
      try {
        reg = await withTimeout(sw.getRegistration(expectedScope), SW_READY_TIMEOUT_MS);
      } catch (regErr) {
        reg = null;
      }
    }

    if (isMatchingActiveRegistration(reg, expectedScope, expectedScriptUrl)) {
      return reg;
    }

    if (isMatchingController(sw.controller, expectedScriptUrl)) {
      return { active: sw.controller, scope: expectedScope };
    }

    try {
      var readyPromise = sw.ready;
      if (readyPromise) {
        var readyReg = await withTimeout(
          Promise.resolve(readyPromise).catch(function () { return null; }),
          SW_READY_TIMEOUT_MS
        );
        if (isMatchingActiveRegistration(readyReg, expectedScope, expectedScriptUrl)) {
          return readyReg;
        }
        if (isMatchingController(sw.controller, expectedScriptUrl)) {
          return { active: sw.controller, scope: expectedScope };
        }
      }
    } catch (readyErr) {
      if (isMatchingController(sw.controller, expectedScriptUrl)) {
        return { active: sw.controller, scope: expectedScope };
      }
    }

    return null;
  }

  async function checkOfflineReadiness() {
    var myGeneration = ++offlineCheckGeneration;

    function updateOfflineStatus(text, isReady) {
      if (myGeneration !== offlineCheckGeneration) {
        return;
      }
      setOfflineStatusText(text, isReady);
    }

    if (!('serviceWorker' in navigator) || typeof caches === 'undefined') {
      updateOfflineStatus(OFFLINE_NOT_READY_TEXT, false);
      return false;
    }
    try {
      var expected = getExpectedSwTarget();
      var baseUrl = expected.scopeUrl;
      var activeReg = await resolveActiveRegistration(expected);
      if (!activeReg) {
        updateOfflineStatus(OFFLINE_NOT_READY_TEXT, false);
        return false;
      }

      var hasCache = true;
      if (typeof caches.has === 'function') {
        hasCache = await withTimeout(caches.has(SW_CACHE_NAME), SW_STEP_TIMEOUT_MS);
      }
      var cache = await withTimeout(caches.open(SW_CACHE_NAME), SW_STEP_TIMEOUT_MS);
      if (!cache) {
        updateOfflineStatus(OFFLINE_NOT_READY_TEXT, false);
        return false;
      }

      var assetUrls = [];
      for (var i = 0; i < SW_REQUIRED_ASSETS.length; i += 1) {
        assetUrls.push(new URL(SW_REQUIRED_ASSETS[i], baseUrl).href);
      }

      var missingUrls = [];
      if (!hasCache) {
        missingUrls = assetUrls.slice();
      } else {
        for (var j = 0; j < assetUrls.length; j += 1) {
          var matched = null;
          try {
            matched = await withTimeout(cache.match(assetUrls[j]), SW_STEP_TIMEOUT_MS);
          } catch (matchErr) {
            matched = null;
          }
          if (!matched) {
            missingUrls.push(assetUrls[j]);
          }
        }
      }

      if (missingUrls.length > 0) {
        if (typeof fetch === 'function') {
          for (var k = 0; k < missingUrls.length; k += 1) {
            var targetUrl = missingUrls[k];
            try {
              var resp = await withTimeout(fetch(targetUrl), SW_STEP_TIMEOUT_MS);
              if (resp && resp.ok) {
                await withTimeout(cache.put(targetUrl, resp), SW_STEP_TIMEOUT_MS);
              }
            } catch (fetchErr) {
              // 資産ごとの取得・補充失敗またはタイムアウトは無視して次へ進む
            }
          }
        }

        for (var m = 0; m < assetUrls.length; m += 1) {
          var rechecked = null;
          try {
            rechecked = await withTimeout(cache.match(assetUrls[m]), SW_STEP_TIMEOUT_MS);
          } catch (recheckErr) {
            rechecked = null;
          }
          if (!rechecked) {
            updateOfflineStatus(OFFLINE_NOT_READY_TEXT, false);
            return false;
          }
        }
      }

      updateOfflineStatus(OFFLINE_READY_TEXT, true);
      return true;
    } catch (err) {
      updateOfflineStatus(OFFLINE_NOT_READY_TEXT, false);
      return false;
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) {
      offlineCheckGeneration += 1;
      setOfflineStatusText(OFFLINE_NOT_READY_TEXT, false);
      return;
    }

    offlineCheckGeneration += 1;
    setOfflineStatusText('オフライン準備を確認中…', false);

    if (typeof navigator.serviceWorker.addEventListener === 'function') {
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        checkOfflineReadiness();
      });
    }

    function doRegister() {
      var regPromise;
      try {
        regPromise = navigator.serviceWorker.register('./sw.js');
      } catch (syncErr) {
        offlineCheckGeneration += 1;
        setOfflineStatusText(OFFLINE_NOT_READY_TEXT, false);
        return;
      }

      withTimeout(regPromise, SW_REGISTER_TIMEOUT_MS).then(function (reg) {
        if (reg && typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', function () {
            window.setTimeout(function () {
              checkOfflineReadiness();
            }, 1500);
          });
        }
        checkOfflineReadiness();
        window.setTimeout(function () {
          checkOfflineReadiness();
        }, 3000);
      }).catch(function () {
        offlineCheckGeneration += 1;
        setOfflineStatusText(OFFLINE_NOT_READY_TEXT, false);
        window.setTimeout(function () {
          checkOfflineReadiness();
        }, 3000);
      });
    }

    if (document.readyState === 'complete') {
      doRegister();
    } else {
      window.addEventListener('load', doRegister);
    }
  }

  function init() {
    cacheDom();
    bindEvents();
    renderQueue();
    updateControls();
    registerServiceWorker();
    setupAppInfo();

    if (videoProbe && dom.videoProbeResult) {
      state.videoProbed = true;
      videoProbe.renderProbe(dom.videoProbeResult);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
