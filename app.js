(function () {
  'use strict';

  var imgMod = window.MediaCompressImage;
  var videoProbe = window.MediaCompressVideoProbe;

  var MAX_RESULT_TOTAL_BYTES = 200000000;
  var MAX_COMPARE_RETAINED_BYTES = 50000000;
  var MAX_COMPARE_THUMB_BYTES = 1000000;
  var MEMORY_LIMIT_REASON = '結果の合計容量の上限（200MB）に達したため、この画像の結果を保持できませんでした。保存や削除をしてから再試行してください';
  var COMPARE_MEMORY_LIMIT_REASON = '結果の合計容量の上限（200MB）に達しているため比較を開始できません。保存してから不要な項目を削除し、画像を選び直してください。';
  var SW_CACHE_NAME = 'media-compress-v2.1';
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
  var TONE_LABELS = {
    none: 'なし',
    bright: '明るめ',
    crisp: 'くっきり',
    soft: 'やわらか',
    vivid: '鮮やか'
  };
  var PATTERN_LABELS = {
    high: '高画質',
    standard: '標準',
    light: '軽量',
    small: '最小',
    target: '目標サイズ'
  };
  var SHARPEN_PIXEL_LIMIT_TEXT = '600万画素を超えるため輪郭強調を省略。色合いのみ適用';
  var SHARPEN_TOO_SMALL_TEXT = '画像が小さいため輪郭強調を省略';

  var intakeChain = Promise.resolve();

  var state = {
    activeTab: 'image',
    mode: 'target',
    targetMB: 1,
    qualityPercent: 80,
    format: 'image/webp',
    maxLongEdge: 0,
    tonePreset: 'none',
    toneSupported: true,
    isProcessing: false,
    isSavingAll: false,
    pendingIntakeCount: 0,
    intakeGeneration: 0,
    comparisonRunSeq: 0,
    comparison: null,
    queue: [],
    nextId: 1,
    videoProbed: false,
    previewItemId: null,
    previewPatternId: null,
    previewPatternObjectUrl: null,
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
    dom.tonePresetSelect = document.getElementById('tonePresetSelect');
    dom.toneUnsupportedNote = document.getElementById('toneUnsupportedNote');

    dom.startBtn = document.getElementById('startBtn');
    dom.compareBtn = document.getElementById('compareBtn');
    dom.compareHint = document.getElementById('compareHint');
    dom.comparePreNotice = document.getElementById('comparePreNotice');
    dom.saveAllBtn = document.getElementById('saveAllBtn');
    dom.clearAllBtn = document.getElementById('clearAllBtn');

    dom.noticeBanner = document.getElementById('noticeBanner');
    dom.noticeText = document.getElementById('noticeText');
    dom.noticeCloseBtn = document.getElementById('noticeCloseBtn');

    dom.comparisonSection = document.getElementById('comparisonSection');
    dom.comparisonStatusText = document.getElementById('comparisonStatusText');
    dom.comparisonAbortBtn = document.getElementById('comparisonAbortBtn');
    dom.comparisonCloseBtn = document.getElementById('comparisonCloseBtn');
    dom.comparisonOriginalBox = document.getElementById('comparisonOriginalBox');
    dom.comparisonIssues = document.getElementById('comparisonIssues');
    dom.comparisonGrid = document.getElementById('comparisonGrid');

    dom.queueSummary = document.getElementById('queueSummary');
    dom.queueList = document.getElementById('queueList');

    dom.videoProbeResult = document.getElementById('videoProbeResult');
    dom.reprobeBtn = document.getElementById('reprobeBtn');

    dom.offlineStatus = document.getElementById('offlineStatus');

    dom.previewModal = document.getElementById('previewModal');
    dom.previewTitle = document.getElementById('previewTitle');
    dom.previewCloseBtn = document.getElementById('previewCloseBtn');
    dom.previewModeBtns = Array.prototype.slice.call(document.querySelectorAll('[data-preview-mode]'));
    dom.previewPatternNav = document.getElementById('previewPatternNav');
    dom.previewPrevPatternBtn = document.getElementById('previewPrevPatternBtn');
    dom.previewPatternCounter = document.getElementById('previewPatternCounter');
    dom.previewNextPatternBtn = document.getElementById('previewNextPatternBtn');
    dom.previewNotice = document.getElementById('previewNotice');
    dom.previewStage = document.getElementById('previewStage');
    dom.previewPatternActions = document.getElementById('previewPatternActions');
    dom.previewAdoptBtn = document.getElementById('previewAdoptBtn');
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

    var rawTone = opts.tonePreset;
    var normalizedTone = 'none';
    if (rawTone !== undefined && rawTone !== null && rawTone !== '') {
      if (typeof imgMod.normalizeTonePreset === 'function') {
        try {
          normalizedTone = imgMod.normalizeTonePreset(rawTone);
        } catch (toneErr) {
          normalizedTone = String(rawTone);
        }
      } else {
        normalizedTone = String(rawTone);
      }
    }

    return JSON.stringify({
      mode: normalizedMode,
      targetMB: normalizedTarget,
      qualityPercent: normalizedQuality,
      format: opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp',
      maxLongEdge: Number(opts.maxLongEdge) || 0,
      tonePreset: normalizedTone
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
      maxLongEdge: state.maxLongEdge,
      tonePreset: state.tonePreset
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

  function clearNoticeByTags(tags) {
    if (!Array.isArray(tags) || !state.noticeTag) {
      return;
    }
    if (tags.indexOf(state.noticeTag) !== -1) {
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
    if (state.comparison !== null) {
      return;
    }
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
    var isComparing = state.comparison !== null;
    var busy = state.isProcessing || state.isSavingAll || isComparing;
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
    if (dom.tonePresetSelect) {
      dom.tonePresetSelect.value = state.toneSupported ? state.tonePreset : 'none';
      dom.tonePresetSelect.disabled = busy || !state.toneSupported;
    }
    if (dom.toneUnsupportedNote) {
      dom.toneUnsupportedNote.hidden = state.toneSupported;
    }
    dom.fileInput.disabled = busy;
    if (dom.tabImageBtn) {
      dom.tabImageBtn.disabled = isComparing;
    }
    if (dom.tabVideoBtn) {
      dom.tabVideoBtn.disabled = isComparing;
    }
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
    var isComparing = state.comparison !== null;
    var busy = state.isProcessing || state.isSavingAll || isComparing;
    syncSettingsUi();

    if (state.isProcessing) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理中… (' + stats.finishedInRun + '/' + stats.total + ')';
    } else if (state.isSavingAll) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = 'まとめて保存中…';
    } else if (isComparing) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理を開始';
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

    if (dom.compareBtn) {
      var compareLabel = state.mode === 'target' ? '5パターンを比較' : '4パターンを比較';
      if (isComparing) {
        dom.compareBtn.disabled = true;
        dom.compareBtn.textContent = state.comparison.phase === 'selecting' ? '比較を表示中' : '比較中…';
      } else {
        var canCompare = !busy &&
          state.pendingIntakeCount === 0 &&
          state.previewItemId === null &&
          stats.total === 1;
        dom.compareBtn.disabled = !canCompare;
        dom.compareBtn.textContent = compareLabel;
      }
    }

    if (dom.compareHint) {
      var hintText = '';
      if (isComparing) {
        hintText = '';
      } else if (state.pendingIntakeCount > 0) {
        hintText = '画像を読み込み中です…';
      } else if (stats.total === 0) {
        hintText = '画像を1枚選んでください';
      } else if (stats.total >= 2) {
        hintText = '比較は1枚ずつです。複数枚には『処理を開始』を使えます';
      }
      dom.compareHint.textContent = hintText;
      dom.compareHint.hidden = hintText === '';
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
    state.pendingIntakeCount += 1;
    updateControls();

    var run = intakeChain.then(async function () {
      try {
        return await processFileSelectionBatch(files, myGen);
      } finally {
        state.pendingIntakeCount = Math.max(0, state.pendingIntakeCount - 1);
        updateControls();
      }
    });
    intakeChain = run.then(function () {}, function () {});
    return run;
  }

  async function processFileSelectionBatch(files, myGen) {
    while ((state.isProcessing || state.isSavingAll || state.comparison !== null) && state.intakeGeneration === myGen) {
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
        originalWidth: inspected.width || null,
        originalHeight: inspected.height || null,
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
      showNotice(messages.join(' / '), 'error', 'intake-reject');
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
    if (state.isProcessing || state.isSavingAll || state.comparison !== null) {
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
    if (state.isProcessing || state.isSavingAll || state.comparison !== null) {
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
    var isComparing = state.comparison !== null;
    var busy = state.isProcessing || state.isSavingAll || isComparing;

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
        ' / 品質 ' + formatQualityPercent(res.quality) +
        ' / 色合い: ' + getToneLabel(res.tonePreset) +
        ' / ' + res.fileName;
      info.appendChild(createEl('p', 'queue-meta-line', detailText));

      if (res.resultBytes > res.originalBytes) {
        info.appendChild(createEl('p', 'queue-warn-text', '元より大きくなります'));
      }

      var sharpenNote = getSharpenNotice(res.sharpenStatus);
      if (sharpenNote) {
        info.appendChild(createEl('p', 'queue-note-text', sharpenNote));
      }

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
            '現在の設定と異なる旧設定の結果です（生成時の色合い: ' + getToneLabel(res.tonePreset) + '）。「処理を開始」で再処理できます（まとめて保存の対象外）。'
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
      var compare = createEl('div', 'compare-strip compare-strip-single' + (isComparing ? ' is-disabled' : ''));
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
        if (state.comparison !== null) return;
        openPreviewModal(item.id);
      });
      card.appendChild(compare);
    }

    var actions = createEl('div', 'queue-actions');

    if (hasResult) {
      var previewBtn = createEl('button', 'btn btn-ghost btn-sm', '見比べる');
      previewBtn.type = 'button';
      previewBtn.disabled = isComparing;
      previewBtn.addEventListener('click', function () {
        if (state.comparison !== null) return;
        openPreviewModal(item.id);
      });
      actions.appendChild(previewBtn);

      var saveBtn = createEl('button', 'btn btn-primary btn-sm', '保存');
      saveBtn.type = 'button';
      saveBtn.disabled = isComparing;
      saveBtn.addEventListener('click', function () {
        if (state.comparison !== null) return;
        downloadItem(item);
      });
      actions.appendChild(saveBtn);

      if (item.canShare) {
        var shareBtn = createEl('button', 'btn btn-secondary btn-sm', '共有');
        shareBtn.type = 'button';
        shareBtn.disabled = isComparing;
        shareBtn.addEventListener('click', function () {
          if (state.comparison !== null) return;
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

  function getToneLabel(toneId) {
    var key = toneId || 'none';
    return TONE_LABELS[key] || TONE_LABELS.none;
  }

  function getSharpenNotice(sharpenStatus) {
    if (sharpenStatus === 'pixel-limit') {
      return SHARPEN_PIXEL_LIMIT_TEXT;
    }
    if (sharpenStatus === 'too-small') {
      return SHARPEN_TOO_SMALL_TEXT;
    }
    return '';
  }

  function formatQualityPercent(quality) {
    var q = Number(quality);
    if (!Number.isFinite(q)) {
      return '-';
    }
    var pct = Math.round(q * 10000) / 100;
    return pct.toFixed(2).replace(/\.?0+$/, '') + '%';
  }

  function getCandidateDisplayName(candidate) {
    if (!candidate || !Array.isArray(candidate.ids) || candidate.ids.length === 0) {
      return '';
    }
    return candidate.ids.map(function (id) {
      return PATTERN_LABELS[id] || id;
    }).join('・');
  }

  function findComparisonCandidate(comp, patternId) {
    if (!comp || !Array.isArray(comp.candidates)) {
      return null;
    }
    for (var i = 0; i < comp.candidates.length; i += 1) {
      var cand = comp.candidates[i];
      if (cand.primaryId === patternId || (Array.isArray(cand.ids) && cand.ids.indexOf(patternId) !== -1)) {
        return { candidate: cand, index: i };
      }
    }
    return null;
  }

  function revokePreviewPatternUrl() {
    if (state.previewPatternObjectUrl) {
      URL.revokeObjectURL(state.previewPatternObjectUrl);
      state.previewPatternObjectUrl = null;
    }
  }

  function openPreviewModal(itemId, patternId) {
    var item = findItemById(itemId);
    if (!item) {
      return;
    }

    if (patternId) {
      var comp = state.comparison;
      if (!comp || comp.phase !== 'selecting' || comp.itemId !== itemId) {
        return;
      }
      var found = findComparisonCandidate(comp, patternId);
      if (!found || !found.candidate.result || !found.candidate.result.blob) {
        return;
      }
      if (dom.previewStage) {
        dom.previewStage.textContent = '';
      }
      revokePreviewPatternUrl();
      state.previewItemId = itemId;
      state.previewPatternId = found.candidate.primaryId;
      state.previewMode = 'split';
      try {
        renderPreviewModal(item);
        if (dom.previewModal) {
          dom.previewModal.hidden = false;
        }
        clearNoticeByTags(['preview-error']);
        updateControls();
      } catch (openPatErr) {
        closePreviewModal();
        showNotice('プレビューの表示に失敗しました。再度お試しください。', 'error', 'preview-error');
      }
      return;
    }

    if (state.comparison !== null) {
      return;
    }
    if (!item.result || !item.resultUrl) {
      return;
    }
    if (dom.previewStage) {
      dom.previewStage.textContent = '';
    }
    revokePreviewPatternUrl();
    state.previewItemId = itemId;
    state.previewPatternId = null;
    state.previewMode = 'split';
    try {
      renderPreviewModal(item);
      if (dom.previewModal) {
        dom.previewModal.hidden = false;
      }
      clearNoticeByTags(['preview-error']);
      updateControls();
    } catch (openItemErr) {
      closePreviewModal();
      showNotice('プレビューの表示に失敗しました。再度お試しください。', 'error', 'preview-error');
    }
  }

  function closePreviewModal() {
    if (dom.previewStage) {
      dom.previewStage.textContent = '';
    }
    revokePreviewPatternUrl();
    state.previewItemId = null;
    state.previewPatternId = null;
    if (dom.previewModal) {
      dom.previewModal.hidden = true;
    }
    if (dom.previewPatternNav) {
      dom.previewPatternNav.hidden = true;
    }
    if (dom.previewPatternActions) {
      dom.previewPatternActions.hidden = true;
    }
    if (dom.previewNotice) {
      dom.previewNotice.hidden = true;
      dom.previewNotice.textContent = '';
    }
    if (dom.startBtn) {
      updateControls();
    }
  }

  function switchPreviewPattern(delta) {
    var comp = state.comparison;
    if (!comp || comp.phase !== 'selecting' || state.previewPatternId === null) {
      return;
    }
    var found = findComparisonCandidate(comp, state.previewPatternId);
    if (!found) {
      return;
    }
    var nextIdx = found.index + delta;
    if (nextIdx < 0 || nextIdx >= comp.candidates.length) {
      return;
    }
    var nextCand = comp.candidates[nextIdx];
    var item = findItemById(state.previewItemId);
    if (!item || !nextCand || !nextCand.result || !nextCand.result.blob) {
      return;
    }
    if (dom.previewStage) {
      dom.previewStage.textContent = '';
    }
    revokePreviewPatternUrl();
    state.previewPatternId = nextCand.primaryId;
    try {
      renderPreviewModal(item);
      clearNoticeByTags(['preview-error']);
    } catch (switchErr) {
      closePreviewModal();
      showNotice('プレビューの切替に失敗しました。再度お試しください。', 'error', 'preview-error');
    }
  }

  function renderPreviewModal(item) {
    var isPatternPreview = state.previewPatternId !== null &&
      state.comparison !== null &&
      state.comparison.itemId === item.id;

    var comp = isPatternPreview ? state.comparison : null;
    var found = isPatternPreview ? findComparisonCandidate(comp, state.previewPatternId) : null;
    var cand = found ? found.candidate : null;
    var res = null;
    var needBefore = state.previewMode === 'split' || state.previewMode === 'before';
    var needAfter = state.previewMode === 'split' || state.previewMode === 'after';
    var beforeUrl = null;
    var afterUrl = null;
    var noticeParts = [];

    if (isPatternPreview) {
      if (!cand || !cand.result || !cand.result.blob) {
        closePreviewModal();
        return;
      }
      res = cand.result;
    } else {
      if (!item.result || !item.resultUrl) {
        closePreviewModal();
        return;
      }
      res = item.result;
    }

    var hadOriginalUrl = Boolean(item.originalUrl);
    var createdPatternUrl = null;
    try {
      if (needBefore) {
        beforeUrl = ensureOriginalUrl(item) || '';
      }
      if (needAfter) {
        if (isPatternPreview) {
          if (!state.previewPatternObjectUrl) {
            createdPatternUrl = URL.createObjectURL(res.blob);
            state.previewPatternObjectUrl = createdPatternUrl;
          }
          afterUrl = state.previewPatternObjectUrl;
        } else {
          afterUrl = item.resultUrl;
        }
      }

      if (isPatternPreview) {
        dom.previewTitle.textContent = getCandidateDisplayName(cand) + ' ・ ' + item.name;
        dom.previewMeta.textContent =
          imgMod.formatBytes(res.originalBytes) + ' → ' +
          imgMod.formatBytes(res.resultBytes) + ' (' +
          formatReductionLabel(res.originalBytes, res.resultBytes) + ') / ' +
          res.resultWidth + '×' + res.resultHeight + 'px / 品質 ' +
          formatQualityPercent(res.quality) + ' / 色合い: ' + getToneLabel(res.tonePreset);

        var candSharpen = getSharpenNotice(res.sharpenStatus);
        if (candSharpen) {
          noticeParts.push(candSharpen);
        }
        if (res.resultBytes > res.originalBytes) {
          noticeParts.push('元より大きくなります');
        }
        if (cand.ids.length > 1 && cand.ids.indexOf('target') !== -1) {
          noticeParts.push('目標サイズと一致したため、目標サイズの条件で確定します');
        }

        if (dom.previewPatternNav) {
          dom.previewPatternNav.hidden = false;
        }
        if (dom.previewPatternCounter) {
          dom.previewPatternCounter.textContent = (found.index + 1) + ' / ' + comp.candidates.length;
        }
        if (dom.previewPrevPatternBtn) {
          dom.previewPrevPatternBtn.disabled = found.index <= 0;
        }
        if (dom.previewNextPatternBtn) {
          dom.previewNextPatternBtn.disabled = found.index >= comp.candidates.length - 1;
        }
        if (dom.previewPatternActions) {
          dom.previewPatternActions.hidden = false;
        }
      } else {
        dom.previewTitle.textContent = item.name;
        dom.previewMeta.textContent =
          imgMod.formatBytes(res.originalBytes) + ' → ' +
          imgMod.formatBytes(res.resultBytes) + ' (' +
          formatReductionLabel(res.originalBytes, res.resultBytes) + ') / 色合い: ' +
          getToneLabel(res.tonePreset);

        var itemSharpen = getSharpenNotice(res.sharpenStatus);
        if (itemSharpen) {
          noticeParts.push(itemSharpen);
        }

        if (dom.previewPatternNav) {
          dom.previewPatternNav.hidden = true;
        }
        if (dom.previewPatternActions) {
          dom.previewPatternActions.hidden = true;
        }
      }

      if (dom.previewNotice) {
        if (noticeParts.length > 0) {
          dom.previewNotice.textContent = noticeParts.join(' / ');
          dom.previewNotice.hidden = false;
        } else {
          dom.previewNotice.textContent = '';
          dom.previewNotice.hidden = true;
        }
      }

      dom.previewModeBtns.forEach(function (btn) {
        var m = btn.getAttribute('data-preview-mode');
        btn.classList.toggle('is-active', m === state.previewMode);
      });

      dom.previewStage.textContent = '';
      dom.previewStage.className = 'preview-stage mode-' + state.previewMode;

      if (needBefore) {
        var figBefore = createEl('figure', 'preview-figure');
        figBefore.appendChild(createEl('figcaption', 'preview-label', '圧縮前'));
        var imgBefore = document.createElement('img');
        imgBefore.src = beforeUrl;
        imgBefore.alt = '圧縮前';
        figBefore.appendChild(imgBefore);
        dom.previewStage.appendChild(figBefore);
      }

      if (needAfter) {
        var figAfter = createEl('figure', 'preview-figure');
        figAfter.appendChild(createEl('figcaption', 'preview-label', '圧縮後'));
        var imgAfter = document.createElement('img');
        if (isPatternPreview) {
          imgAfter.src = afterUrl;
        } else {
          imgAfter.src = item.resultUrl;
        }
        imgAfter.alt = '圧縮後';
        figAfter.appendChild(imgAfter);
        dom.previewStage.appendChild(figAfter);
      }
    } catch (renderErr) {
      if (createdPatternUrl) {
        URL.revokeObjectURL(createdPatternUrl);
        if (state.previewPatternObjectUrl === createdPatternUrl) {
          state.previewPatternObjectUrl = null;
        }
      }
      if (!hadOriginalUrl && item.originalUrl) {
        URL.revokeObjectURL(item.originalUrl);
        item.originalUrl = null;
      }
      throw renderErr;
    }
  }

  function cleanupComparisonResources(comp, keepThumbUrl) {
    if (dom.comparisonGrid) {
      dom.comparisonGrid.textContent = '';
    }
    if (dom.comparisonOriginalBox) {
      dom.comparisonOriginalBox.textContent = '';
    }
    if (dom.comparisonIssues) {
      dom.comparisonIssues.textContent = '';
      dom.comparisonIssues.hidden = true;
    }
    if (dom.comparisonSection) {
      dom.comparisonSection.hidden = true;
    }

    if (state.previewPatternId !== null) {
      if (dom.previewStage) {
        dom.previewStage.textContent = '';
      }
      revokePreviewPatternUrl();
      state.previewItemId = null;
      state.previewPatternId = null;
      if (dom.previewModal) {
        dom.previewModal.hidden = true;
      }
    }

    if (!comp) {
      return;
    }
    if (Array.isArray(comp.candidates)) {
      for (var i = 0; i < comp.candidates.length; i += 1) {
        var cand = comp.candidates[i];
        if (cand.thumbUrl && cand.thumbUrl !== keepThumbUrl) {
          URL.revokeObjectURL(cand.thumbUrl);
        }
        cand.thumbUrl = null;
        cand.result = null;
      }
    }
    comp.candidates = [];
    comp.issues = [];
    comp.retainedBytes = 0;
    comp.thumbBytes = 0;
    comp.controller = null;
  }

  function renderComparison() {
    if (!dom.comparisonSection) {
      return;
    }
    var comp = state.comparison;
    if (!comp) {
      dom.comparisonSection.hidden = true;
      if (dom.comparisonStatusText) dom.comparisonStatusText.textContent = '';
      if (dom.comparisonOriginalBox) dom.comparisonOriginalBox.textContent = '';
      if (dom.comparisonIssues) {
        dom.comparisonIssues.textContent = '';
        dom.comparisonIssues.hidden = true;
      }
      if (dom.comparisonGrid) dom.comparisonGrid.textContent = '';
      return;
    }

    dom.comparisonSection.hidden = false;
    if (dom.comparisonStatusText) {
      dom.comparisonStatusText.textContent = comp.progressText || '';
    }

    var isRunning = comp.phase === 'generating' || comp.phase === 'thumbnails';
    var isAborting = comp.phase === 'aborting';
    var isSelecting = comp.phase === 'selecting';

    if (dom.comparisonAbortBtn) {
      dom.comparisonAbortBtn.hidden = !(isRunning || isAborting);
      dom.comparisonAbortBtn.disabled = isAborting;
      dom.comparisonAbortBtn.textContent = isAborting ? '中止中…' : '中止';
    }
    if (dom.comparisonCloseBtn) {
      dom.comparisonCloseBtn.hidden = !isSelecting;
      dom.comparisonCloseBtn.disabled = !isSelecting;
    }

    if (dom.comparisonOriginalBox) {
      dom.comparisonOriginalBox.textContent = '';
      var item = findItemById(comp.itemId);
      if (item) {
        var origRow = createEl('div', 'comparison-original-row');
        var origThumbWrap = createEl('div', 'queue-thumb-wrap');
        if (item.thumbUrl) {
          var origImg = document.createElement('img');
          origImg.className = 'queue-thumb';
          origImg.src = item.thumbUrl;
          origImg.alt = '元画像: ' + item.name;
          origThumbWrap.appendChild(origImg);
        } else {
          origThumbWrap.appendChild(createEl('div', 'queue-thumb-placeholder', 'プレビューを表示できません'));
        }
        origRow.appendChild(origThumbWrap);

        var origInfo = createEl('div', 'comparison-original-info');
        origInfo.appendChild(createEl('p', 'comparison-original-title', '元画像: ' + item.name));

        var origW = (comp.candidates.length > 0 && comp.candidates[0].result)
          ? comp.candidates[0].result.originalWidth
          : item.originalWidth;
        var origH = (comp.candidates.length > 0 && comp.candidates[0].result)
          ? comp.candidates[0].result.originalHeight
          : item.originalHeight;
        var dimText = (origW && origH) ? (origW + '×' + origH + ' px') : '寸法確認中';
        var origBytesRaw = Number(item.originalBytes).toLocaleString('en-US');
        origInfo.appendChild(
          createEl(
            'p',
            'comparison-original-meta',
            '元容量: ' + imgMod.formatBytes(item.originalBytes) + '（' + origBytesRaw + ' B） / ' + dimText + ' / 色合い: ' + getToneLabel(comp.settingsSnapshot.tonePreset)
          )
        );
        if (comp.settingsSnapshot.mode === 'target') {
          origInfo.appendChild(
            createEl(
              'p',
              'queue-note-text',
              '固定4種（高画質・標準・軽量・最小）の目標達否は参考表示です。保存時は品質指定として確定します。'
            )
          );
        }
        origRow.appendChild(origInfo);
        dom.comparisonOriginalBox.appendChild(origRow);
      }
    }

    if (dom.comparisonIssues) {
      dom.comparisonIssues.textContent = '';
      if (isSelecting && Array.isArray(comp.issues) && comp.issues.length > 0) {
        dom.comparisonIssues.hidden = false;
        dom.comparisonIssues.appendChild(createEl('p', 'comparison-issues-title', '一部候補の注意・失敗理由:'));
        for (var k = 0; k < comp.issues.length; k += 1) {
          var issue = comp.issues[k];
          var prefix = issue.id ? ((PATTERN_LABELS[issue.id] || issue.id) + ': ') : '';
          dom.comparisonIssues.appendChild(createEl('p', 'comparison-issue-line', prefix + issue.message));
        }
      } else {
        dom.comparisonIssues.hidden = true;
      }
    }

    if (dom.comparisonGrid) {
      dom.comparisonGrid.textContent = '';
      if (!isSelecting || !Array.isArray(comp.candidates) || comp.candidates.length === 0) {
        return;
      }

      var minBytes = Infinity;
      for (var m = 0; m < comp.candidates.length; m += 1) {
        var cBytes = comp.candidates[m].result ? comp.candidates[m].result.resultBytes : Infinity;
        if (cBytes < minBytes) {
          minBytes = cBytes;
        }
      }

      var snapshotTargetBytes = null;
      if (comp.settingsSnapshot.mode === 'target') {
        try {
          snapshotTargetBytes = imgMod.mbToBytes(comp.settingsSnapshot.targetMB);
        } catch (tbErr) {
          snapshotTargetBytes = null;
        }
      }

      for (var i = 0; i < comp.candidates.length; i += 1) {
        (function (cand) {
          var res = cand.result;
          var displayName = getCandidateDisplayName(cand);
          var card = createEl('article', 'comparison-card');
          card.setAttribute('data-pattern-id', cand.primaryId);

          var head = createEl('div', 'comparison-card-header');
          head.appendChild(createEl('h3', 'comparison-card-title', displayName));

          var badgeBox = createEl('div', 'comparison-card-badges');
          if (res.resultBytes === minBytes) {
            badgeBox.appendChild(createEl('span', 'status-badge status-done', '最小容量'));
          }
          if (comp.settingsSnapshot.mode === 'target' && snapshotTargetBytes !== null) {
            var within = res.resultBytes <= snapshotTargetBytes;
            var isTargetKind = cand.settings && cand.settings.mode === 'target';
            var targetBadgeText = (within ? '目標以内' : '目標超過') + (isTargetKind ? '' : '（参考）');
            badgeBox.appendChild(
              createEl('span', 'status-badge ' + (within ? 'status-done' : 'status-warn'), targetBadgeText)
            );
          }
          head.appendChild(badgeBox);
          card.appendChild(head);

          var thumbBox = createEl('div', 'comparison-card-thumb');
          if (cand.thumbUrl) {
            var thumbImg = document.createElement('img');
            thumbImg.src = cand.thumbUrl;
            thumbImg.alt = displayName + ' プレビュー';
            thumbBox.appendChild(thumbImg);
          } else {
            thumbBox.appendChild(createEl('div', 'queue-thumb-placeholder', 'プレビューを表示できません'));
          }
          thumbBox.addEventListener('click', function () {
            openPreviewModal(comp.itemId, cand.primaryId);
          });
          card.appendChild(thumbBox);

          var capLine = createEl(
            'p',
            'comparison-card-size',
            imgMod.formatBytes(res.originalBytes) + ' → ' + imgMod.formatBytes(res.resultBytes)
          );
          var redPill = createEl(
            'span',
            'reduction-pill ' + (res.resultBytes > res.originalBytes ? 'is-larger' : 'is-smaller'),
            formatReductionLabel(res.originalBytes, res.resultBytes)
          );
          capLine.appendChild(document.createTextNode(' '));
          capLine.appendChild(redPill);
          card.appendChild(capLine);

          card.appendChild(
            createEl(
              'p',
              'comparison-card-meta',
              Number(res.originalBytes).toLocaleString('en-US') + ' B → ' + Number(res.resultBytes).toLocaleString('en-US') + ' B'
            )
          );

          if (res.resultBytes > res.originalBytes) {
            card.appendChild(createEl('p', 'queue-warn-text', '元より大きくなります'));
          }

          var fmtLabel = res.mimeType === 'image/jpeg' ? 'JPEG' : 'WebP';
          card.appendChild(
            createEl(
              'p',
              'comparison-card-meta',
              res.resultWidth + '×' + res.resultHeight + ' px / ' + fmtLabel + ' / 指定品質 ' + formatQualityPercent(res.quality)
            )
          );
          card.appendChild(
            createEl(
              'p',
              'comparison-card-meta',
              '色合い: ' + getToneLabel(res.tonePreset)
            )
          );

          var sharpenMsg = getSharpenNotice(res.sharpenStatus);
          if (sharpenMsg) {
            card.appendChild(createEl('p', 'queue-note-text', sharpenMsg));
          }

          if (comp.settingsSnapshot.mode === 'target' && snapshotTargetBytes !== null) {
            var withinT = res.resultBytes <= snapshotTargetBytes;
            var isTargetAdopted = cand.settings && cand.settings.mode === 'target';
            card.appendChild(
              createEl(
                'p',
                'comparison-card-meta',
                '目標 ' + Number(snapshotTargetBytes).toLocaleString('en-US') + ' B: ' +
                (withinT ? '目標以内' : '目標超過') +
                (isTargetAdopted ? '' : '（参考・保存時は品質指定）')
              )
            );
            if (cand.ids.length > 1 && cand.ids.indexOf('target') !== -1) {
              card.appendChild(
                createEl(
                  'p',
                  'queue-note-text',
                  '目標サイズと一致したため、目標サイズの条件で確定します（探索 ' + res.attempts + '試行・縮小 ' + res.scaleStepsUsed + '段階）'
                )
              );
            } else if (isTargetAdopted) {
              card.appendChild(
                createEl(
                  'p',
                  'queue-note-text',
                  '探索 ' + res.attempts + '試行・縮小 ' + res.scaleStepsUsed + '段階'
                )
              );
            }
          }

          var actions = createEl('div', 'comparison-card-actions');
          var viewBtn = createEl('button', 'btn btn-ghost btn-sm', '見比べる');
          viewBtn.type = 'button';
          viewBtn.addEventListener('click', function () {
            openPreviewModal(comp.itemId, cand.primaryId);
          });
          actions.appendChild(viewBtn);

          var adoptBtn = createEl('button', 'btn btn-primary btn-sm', 'これで保存');
          adoptBtn.type = 'button';
          adoptBtn.addEventListener('click', function () {
            adoptComparisonCandidate(cand.primaryId);
          });
          actions.appendChild(adoptBtn);

          card.appendChild(actions);
          dom.comparisonGrid.appendChild(card);
        })(comp.candidates[i]);
      }
    }
  }

  async function startComparison() {
    if (
      state.isProcessing ||
      state.isSavingAll ||
      state.comparison !== null ||
      state.pendingIntakeCount > 0 ||
      state.previewItemId !== null ||
      state.queue.length !== 1
    ) {
      return;
    }

    var rawTargetStrForCompare;
    if (state.mode === 'target') {
      rawTargetStrForCompare = dom.targetMbInput ? dom.targetMbInput.value : String(state.targetMB);
      try {
        imgMod.mbToBytes(rawTargetStrForCompare);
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
    }

    var effectiveTone = state.toneSupported ? state.tonePreset : 'none';
    var Q = getTotalResultBytes();
    var B = Math.min(MAX_COMPARE_RETAINED_BYTES, MAX_RESULT_TOTAL_BYTES - Q);
    if (B <= 0) {
      showNotice(COMPARE_MEMORY_LIMIT_REASON, 'error', 'compare-error');
      return;
    }

    var targetItem = state.queue[0];
    var runId = ++state.comparisonRunSeq;
    var myIntakeGen = state.intakeGeneration;
    var controller = typeof AbortController === 'function'
      ? new AbortController()
      : {
          signal: { aborted: false },
          abort: function () { this.signal.aborted = true; }
        };

    var settingsSnapshot = {
      mode: state.mode,
      targetMB: state.mode === 'target' ? rawTargetStrForCompare : undefined,
      qualityPercent: state.qualityPercent,
      maxLongEdge: state.maxLongEdge,
      format: state.format,
      tonePreset: effectiveTone
    };
    var totalPatterns = settingsSnapshot.mode === 'target' ? 5 : 4;

    var comp = {
      runId: runId,
      intakeGeneration: myIntakeGen,
      itemId: targetItem.id,
      settingsSnapshot: settingsSnapshot,
      controller: controller,
      phase: 'generating',
      candidates: [],
      issues: [],
      retainedBytes: 0,
      thumbBytes: 0,
      progressText: '比較を開始しています… (0/' + totalPatterns + ')'
    };
    state.comparison = comp;

    function isStillValid() {
      return state.comparison === comp &&
        comp.runId === runId &&
        state.intakeGeneration === myIntakeGen &&
        !controller.signal.aborted &&
        comp.phase !== 'aborting' &&
        findItemById(targetItem.id) === targetItem;
    }

    try {
      clearNoticeByTags(['compare-error', 'compare-adopt-error', 'preview-error', 'target-guidance', 'target-input-error']);
      hideNoticeIfNotImportant();
      renderComparison();
      renderQueue();
      updateControls();

      var patternRes = await imgMod.compressPatterns(targetItem.file, {
        mode: settingsSnapshot.mode,
        targetMB: settingsSnapshot.targetMB,
        maxLongEdge: settingsSnapshot.maxLongEdge,
        format: settingsSnapshot.format,
        tonePreset: settingsSnapshot.tonePreset,
        maxRetainedBytes: B,
        signal: controller.signal,
        onProgress: function (p) {
          if (!isStillValid()) {
            return;
          }
          var pLabel = PATTERN_LABELS[p.id] || p.id;
          var text = p.index + '/' + p.total + ' ' + pLabel;
          if (p.id === 'target' && p.attempt > 0) {
            text += '（試行 ' + p.attempt + '）';
          }
          text += ' を生成中…';
          comp.progressText = text;
          if (dom.comparisonStatusText) {
            dom.comparisonStatusText.textContent = text;
          }
        }
      });

      if (!isStillValid() || !patternRes || patternRes.status === 'cancelled') {
        var wasAborting = comp.phase === 'aborting' || controller.signal.aborted || (patternRes && patternRes.status === 'cancelled');
        if (state.comparison === comp) {
          cleanupComparisonResources(comp, null);
          state.comparison = null;
          if (wasAborting) {
            showNotice('比較を中止しました。', 'info');
          }
          renderComparison();
          renderQueue();
          updateControls();
        }
        return;
      }

      if (!Array.isArray(patternRes.candidates) || patternRes.candidates.length === 0) {
        var failReasons = [];
        if (Array.isArray(patternRes.issues)) {
          for (var f = 0; f < patternRes.issues.length; f += 1) {
            var iss = patternRes.issues[f];
            var pref = iss.id ? ((PATTERN_LABELS[iss.id] || iss.id) + ': ') : '';
            failReasons.push(pref + iss.message);
          }
        }
        var failMsg = failReasons.length > 0
          ? '比較パターンを生成できませんでした（' + failReasons.join(' / ') + '）'
          : '比較パターンを生成できませんでした。';
        cleanupComparisonResources(comp, null);
        state.comparison = null;
        showNotice(failMsg, 'error', 'compare-error');
        renderComparison();
        renderQueue();
        updateControls();
        return;
      }

      comp.candidates = patternRes.candidates.map(function (c) {
        return {
          ids: c.ids.slice(),
          primaryId: c.ids[0],
          settings: c.settings,
          result: c.result,
          thumbUrl: null
        };
      });
      comp.issues = Array.isArray(patternRes.issues) ? patternRes.issues.slice() : [];
      comp.retainedBytes = typeof patternRes.retainedBytes === 'number' ? patternRes.retainedBytes : 0;
      comp.thumbBytes = 0;
      comp.phase = 'thumbnails';
      comp.progressText = 'プレビュー縮小版を作成中… (0/' + comp.candidates.length + ')';
      renderComparison();
      updateControls();

      var thumbBytesTotal = 0;
      for (var t = 0; t < comp.candidates.length; t += 1) {
        if (!isStillValid()) {
          break;
        }
        comp.progressText = 'プレビュー縮小版を作成中… (' + (t + 1) + '/' + comp.candidates.length + ')';
        if (dom.comparisonStatusText) {
          dom.comparisonStatusText.textContent = comp.progressText;
        }

        var cand = comp.candidates[t];
        var thumbBlob = null;
        if (typeof imgMod.makeThumbnail === 'function' && cand.result && cand.result.blob) {
          try {
            thumbBlob = await imgMod.makeThumbnail(cand.result.blob, 320, { signal: controller.signal });
          } catch (tErr) {
            thumbBlob = null;
          }
        }

        if (!isStillValid()) {
          thumbBlob = null;
          break;
        }

        if (
          thumbBlob &&
          typeof thumbBlob.size === 'number' &&
          thumbBlob.size > 0 &&
          thumbBytesTotal + thumbBlob.size <= MAX_COMPARE_THUMB_BYTES &&
          Q + comp.retainedBytes + thumbBytesTotal + thumbBlob.size <= MAX_RESULT_TOTAL_BYTES
        ) {
          try {
            cand.thumbUrl = URL.createObjectURL(thumbBlob);
            thumbBytesTotal += thumbBlob.size;
            comp.thumbBytes = thumbBytesTotal;
          } catch (urlErr) {
            cand.thumbUrl = null;
          }
        } else {
          cand.thumbUrl = null;
        }
      }

      if (!isStillValid()) {
        if (state.comparison === comp) {
          cleanupComparisonResources(comp, null);
          state.comparison = null;
          showNotice('比較を中止しました。', 'info');
          renderComparison();
          renderQueue();
          updateControls();
        }
        return;
      }

      comp.phase = 'selecting';
      comp.progressText = comp.issues.length > 0
        ? comp.candidates.length + 'パターンを生成しました（一部失敗・除外あり）。細部は「見比べる」から本体表示で確認できます。'
        : comp.candidates.length + 'パターンを生成しました。見比べて「これで保存」を選んでください（細部は「見比べる」から本体表示で確認できます）。';
      renderComparison();
      renderQueue();
      updateControls();
    } catch (unexpectedErr) {
      if (state.comparison === comp) {
        var abortedNow = controller.signal.aborted || comp.phase === 'aborting';
        state.comparison = null;
        try {
          if (controller && typeof controller.abort === 'function' && !controller.signal.aborted) {
            controller.abort();
          }
        } catch (abortErr) {
          // ignore abort errors
        }
        try {
          cleanupComparisonResources(comp, null);
        } catch (cleanupErr) {
          // ignore cleanup errors after lock release
        }
        if (abortedNow) {
          showNotice('比較を中止しました。', 'info');
        } else {
          var errMsg = unexpectedErr && unexpectedErr.message ? unexpectedErr.message : '比較処理中に不明なエラーが発生しました';
          showNotice('比較に失敗しました: ' + errMsg, 'error', 'compare-error');
        }
        try {
          renderComparison();
        } catch (rcErr) {
          // ignore render errors during recovery
        }
        try {
          renderQueue();
        } catch (rqErr) {
          // ignore render errors during recovery
        }
        updateControls();
      }
    }
  }

  function abortComparison() {
    var comp = state.comparison;
    if (!comp || (comp.phase !== 'generating' && comp.phase !== 'thumbnails')) {
      return;
    }
    comp.phase = 'aborting';
    comp.progressText = '中止しています…';
    if (comp.controller && typeof comp.controller.abort === 'function') {
      comp.controller.abort();
    }
    renderComparison();
    updateControls();
  }

  function closeComparison() {
    var comp = state.comparison;
    if (!comp || comp.phase !== 'selecting') {
      return;
    }
    closePreviewModal();
    cleanupComparisonResources(comp, null);
    state.comparison = null;
    clearNoticeByTags(['compare-error', 'compare-adopt-error', 'preview-error']);
    renderComparison();
    renderQueue();
    updateControls();
  }

  function adoptComparisonCandidate(patternId) {
    var comp = state.comparison;
    if (!comp || comp.phase !== 'selecting') {
      return;
    }

    // 手順1: 世代・対象・候補・容量を再検査し、保存名・URL・共有可否・設定キーを準備
    if (
      comp.runId !== state.comparisonRunSeq ||
      comp.intakeGeneration !== state.intakeGeneration ||
      (comp.controller && comp.controller.signal && comp.controller.signal.aborted)
    ) {
      return;
    }
    var item = findItemById(comp.itemId);
    var found = findComparisonCandidate(comp, patternId);
    if (!item || !found || !found.candidate.result || !found.candidate.result.blob) {
      return;
    }

    var cand = found.candidate;
    var chosenResult = cand.result;
    var otherBytes = getTotalResultBytes(item.id);
    if (otherBytes + chosenResult.blob.size > MAX_RESULT_TOTAL_BYTES) {
      showNotice(MEMORY_LIMIT_REASON, 'error', 'compare-adopt-error');
      return;
    }

    var newResultUrl = null;
    var finalFileName;
    var canShare;
    var settingsKey;
    try {
      finalFileName = makeUniqueFileName(chosenResult.fileName, item.id);
      newResultUrl = URL.createObjectURL(chosenResult.blob);
      canShare = checkCanShareFile(chosenResult.blob, finalFileName);
      settingsKey = buildSettingsKey(cand.settings);
    } catch (prepErr) {
      if (newResultUrl) {
        URL.revokeObjectURL(newResultUrl);
        newResultUrl = null;
      }
      showNotice('保存用の準備に失敗しました。再度お試しください。', 'error', 'compare-adopt-error');
      return;
    }

    // 手順2: 再エンコードせず設定欄と state を候補条件へ同期
    var adopted = cand.settings;
    state.mode = adopted.mode === 'quality' ? 'quality' : 'target';
    if (state.mode === 'quality') {
      state.qualityPercent = Number(adopted.qualityPercent) || 80;
    } else if (adopted.targetMB !== undefined) {
      state.targetMB = adopted.targetMB;
    }
    state.maxLongEdge = Number(adopted.maxLongEdge) || 0;
    state.format = adopted.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    state.tonePreset = state.toneSupported ? (adopted.tonePreset || 'none') : 'none';

    if (dom.modeTargetRadio) {
      dom.modeTargetRadio.checked = state.mode === 'target';
    }
    if (dom.modeQualityRadio) {
      dom.modeQualityRadio.checked = state.mode === 'quality';
    }
    if (state.mode === 'target' && dom.targetMbInput) {
      dom.targetMbInput.value = String(state.targetMB);
    }
    if (dom.qualityRange) {
      dom.qualityRange.value = String(state.qualityPercent);
    }
    if (dom.formatRadios) {
      dom.formatRadios.forEach(function (r) {
        r.checked = r.value === state.format;
      });
    }
    if (dom.maxLongEdgeSelect) {
      dom.maxLongEdgeSelect.value = String(state.maxLongEdge);
    }
    if (dom.tonePresetSelect) {
      dom.tonePresetSelect.value = state.tonePreset;
    }

    // 手順3: 旧結果のURL解放と結果・縮小版URLの移管、モーダルと比較の終了
    var transferredThumbUrl = cand.thumbUrl || null;
    chosenResult.fileName = finalFileName;

    revokeResultUrl(item);
    item.result = chosenResult;
    item.resultUrl = newResultUrl;
    item.resultThumbUrl = transferredThumbUrl;
    item.resultSettingsKey = settingsKey;
    item.canShare = canShare;
    if (chosenResult.animatedInput) {
      item.animatedInput = true;
    }
    item.errorReason = '';
    item.status = (chosenResult.mode === 'target' && !chosenResult.reachedTarget) ? 'exceeded' : 'done';

    // 移管済み資源を候補側の解放対象から除外
    cand.thumbUrl = null;
    cand.result = null;

    closePreviewModal();
    cleanupComparisonResources(comp, transferredThumbUrl);
    state.comparison = null;

    clearTargetInputErrorNotice();
    clearNoticeByTags(['compare-error', 'compare-adopt-error', 'preview-error', 'process-summary']);
    renderComparison();
    renderQueue();
    updateControls();

    // 手順4: 同じタップ処理内で downloadItem(item) を呼ぶ
    try {
      downloadItem(item);
      showNotice('保存を開始しました。保存されない場合は一覧の「保存」ボタンから再度お試しください。', 'info', 'compare-adopt');
    } catch (dlErr) {
      showNotice('保存を開始できませんでした。一覧の「保存」ボタンから個別に再試行してください。', 'error', 'compare-adopt-error');
    }
  }

  async function startProcessing() {
    if (state.isProcessing || state.isSavingAll || state.comparison !== null || state.queue.length === 0) {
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

    var myIntakeGen = state.intakeGeneration;
    function isProcessingSessionValid() {
      return state.intakeGeneration === myIntakeGen;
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
      maxLongEdge: state.maxLongEdge,
      tonePreset: state.toneSupported ? state.tonePreset : 'none'
    };
    var settingsKeySnapshot = buildSettingsKey(optionsSnapshot);

    var memoryLimitHit = false;

    for (var i = 0; i < targets.length; i += 1) {
      if (!isProcessingSessionValid()) {
        return;
      }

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

      if (!isProcessingSessionValid()) {
        return;
      }

      try {
        var result = await imgMod.compressImage(item.file, optionsSnapshot);
        if (!isProcessingSessionValid()) {
          return;
        }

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
        var resultThumbBlob = null;
        if (typeof imgMod.makeThumbnail === 'function') {
          try {
            resultThumbBlob = await imgMod.makeThumbnail(result.blob);
          } catch (resultThumbErr) {
            resultThumbBlob = null;
          }
        }

        if (!isProcessingSessionValid()) {
          return;
        }

        revokeResultUrl(item);
        var newResultUrl = URL.createObjectURL(result.blob);
        var newResultThumbUrl = null;
        if (resultThumbBlob) {
          try {
            newResultThumbUrl = URL.createObjectURL(resultThumbBlob);
          } catch (thumbUrlErr) {
            newResultThumbUrl = null;
          }
        }
        item.result = result;
        item.resultUrl = newResultUrl;
        item.resultThumbUrl = newResultThumbUrl;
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
        if (!isProcessingSessionValid()) {
          return;
        }
        revokeResultUrl(item);
        item.result = null;
        item.resultSettingsKey = null;
        item.canShare = false;
        item.status = 'error';
        item.errorReason = err && err.message ? err.message : '圧縮中に不明なエラーが発生しました';
      }

      if (!isProcessingSessionValid()) {
        return;
      }

      renderQueue();
      updateControls();
    }

    if (!isProcessingSessionValid()) {
      return;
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
      showNotice(MEMORY_LIMIT_REASON, 'error', 'process-summary');
    } else if (totalFailedCount > 0 && totalExceededCount > 0) {
      showNotice('一部の画像で失敗（' + totalFailedCount + '件）・目標超過（' + totalExceededCount + '件）がありました。各項目を確認してください。', 'error', 'process-summary');
    } else if (totalFailedCount > 0) {
      showNotice('一部の画像で圧縮に失敗しました（' + totalFailedCount + '件）。各項目の失敗理由を確認してください。', 'error', 'process-summary');
    } else if (totalExceededCount > 0) {
      showNotice('処理が完了しました。' + totalExceededCount + '件は目標超過のため「まとめて保存」の対象外です（個別保存できます）。', 'warn', 'process-summary');
    } else if (state.queue.length > 0 && totalDoneCount === state.queue.length) {
      showNotice('すべての画像の圧縮が完了しました。', 'info', 'process-summary');
    }
  }

  async function saveAllCompleted() {
    if (state.isProcessing || state.isSavingAll || state.comparison) {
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
      if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
      if (dom.modeTargetRadio.checked) {
        state.mode = 'target';
        clearTargetInputErrorNotice();
        onSettingsChanged();
      }
    });
    dom.modeQualityRadio.addEventListener('change', function () {
      if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
      if (dom.modeQualityRadio.checked) {
        state.mode = 'quality';
        clearTargetInputErrorNotice();
        onSettingsChanged();
      }
    });

    dom.presetButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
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
      if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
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
      if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
      state.qualityPercent = Number(dom.qualityRange.value) || 80;
      dom.qualityValueLabel.textContent = state.qualityPercent + '%';
      onSettingsChanged();
    });

    dom.formatRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
        if (radio.checked) {
          state.format = radio.value;
          onSettingsChanged();
        }
      });
    });

    dom.maxLongEdgeSelect.addEventListener('change', function () {
      if (state.isProcessing || state.isSavingAll || state.comparison !== null) return;
      state.maxLongEdge = Number(dom.maxLongEdgeSelect.value) || 0;
      onSettingsChanged();
    });

    if (dom.tonePresetSelect) {
      dom.tonePresetSelect.addEventListener('change', function () {
        if (state.isProcessing || state.isSavingAll || state.comparison !== null || !state.toneSupported) {
          dom.tonePresetSelect.value = state.toneSupported ? state.tonePreset : 'none';
          return;
        }
        var nextTone = dom.tonePresetSelect.value;
        if (typeof imgMod.normalizeTonePreset === 'function') {
          try {
            state.tonePreset = imgMod.normalizeTonePreset(nextTone);
          } catch (err) {
            state.tonePreset = 'none';
            dom.tonePresetSelect.value = 'none';
          }
        } else {
          state.tonePreset = nextTone || 'none';
        }
        onSettingsChanged();
      });
    }

    dom.startBtn.addEventListener('click', startProcessing);
    if (dom.compareBtn) {
      dom.compareBtn.addEventListener('click', startComparison);
    }
    if (dom.comparisonAbortBtn) {
      dom.comparisonAbortBtn.addEventListener('click', abortComparison);
    }
    if (dom.comparisonCloseBtn) {
      dom.comparisonCloseBtn.addEventListener('click', closeComparison);
    }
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
        var prevMode = state.previewMode;
        var nextMode = btn.getAttribute('data-preview-mode') || 'split';
        state.previewMode = nextMode;
        try {
          renderPreviewModal(item);
          clearNoticeByTags(['preview-error']);
        } catch (modeErr) {
          state.previewMode = prevMode;
          try {
            renderPreviewModal(item);
          } catch (restoreErr) {
            closePreviewModal();
          }
          showNotice('プレビュー表示の切替に失敗しました。再度お試しください。', 'error', 'preview-error');
        }
      });
    });
    if (dom.previewPrevPatternBtn) {
      dom.previewPrevPatternBtn.addEventListener('click', function () {
        switchPreviewPattern(-1);
      });
    }
    if (dom.previewNextPatternBtn) {
      dom.previewNextPatternBtn.addEventListener('click', function () {
        switchPreviewPattern(1);
      });
    }
    if (dom.previewAdoptBtn) {
      dom.previewAdoptBtn.addEventListener('click', function () {
        if (state.previewPatternId !== null) {
          adoptComparisonCandidate(state.previewPatternId);
        }
      });
    }

    window.addEventListener('pagehide', function (event) {
      if (event && event.persisted) {
        return;
      }
      state.intakeGeneration += 1;
      state.comparisonRunSeq += 1;
      state.isProcessing = false;
      if (state.comparison) {
        if (state.comparison.controller && typeof state.comparison.controller.abort === 'function') {
          state.comparison.controller.abort();
        }
        cleanupComparisonResources(state.comparison, null);
        state.comparison = null;
      }
      if (dom.previewStage) {
        dom.previewStage.textContent = '';
      }
      revokePreviewPatternUrl();
      state.previewItemId = null;
      state.previewPatternId = null;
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
      controller.scriptURL === expectedScriptUrl &&
      controller.state === 'activated'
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

    async function fetchMatchingRegistration() {
      if (typeof sw.getRegistration !== 'function') {
        return null;
      }
      try {
        var fetched = await withTimeout(sw.getRegistration(expectedScope), SW_READY_TIMEOUT_MS);
        if (isMatchingActiveRegistration(fetched, expectedScope, expectedScriptUrl)) {
          return fetched;
        }
      } catch (regErr) {
        return null;
      }
      return null;
    }

    var reg = await fetchMatchingRegistration();
    if (reg) {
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
        if (
          sw.controller &&
          typeof sw.controller.scriptURL === 'string' &&
          sw.controller.scriptURL === expectedScriptUrl &&
          typeof sw.controller.state !== 'string'
        ) {
          var postReadyReg = await fetchMatchingRegistration();
          if (postReadyReg) {
            return postReadyReg;
          }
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
    state.toneSupported = typeof imgMod.detectCanvasFilterSupport === 'function'
      ? Boolean(imgMod.detectCanvasFilterSupport())
      : false;
    if (!state.toneSupported) {
      state.tonePreset = 'none';
      if (dom.tonePresetSelect) {
        dom.tonePresetSelect.value = 'none';
      }
    }
    bindEvents();
    renderComparison();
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
