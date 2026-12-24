(function () {
  'use strict';

  var imgMod = window.MediaCompressImage;
  var videoProbe = window.MediaCompressVideoProbe;

  var state = {
    activeTab: 'image',
    mode: 'target',
    targetMB: 1,
    qualityPercent: 80,
    format: 'image/webp',
    maxLongEdge: 0,
    isProcessing: false,
    queue: [],
    nextId: 1,
    videoProbed: false,
    previewItemId: null,
    previewMode: 'split'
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

  function showNotice(message, type) {
    if (!dom.noticeBanner || !dom.noticeText) return;
    dom.noticeText.textContent = message;
    dom.noticeBanner.className = 'notice-banner notice-' + (type || 'info');
    dom.noticeBanner.hidden = false;
  }

  function hideNotice() {
    if (!dom.noticeBanner) return;
    dom.noticeBanner.hidden = true;
    dom.noticeText.textContent = '';
  }

  function checkCanShareFile(blob, fileName) {
    if (typeof navigator === 'undefined' ||
      typeof navigator.share !== 'function' ||
      typeof navigator.canShare !== 'function' ||
      typeof File !== 'function') {
      return false;
    }
    try {
      var shareFile = new File([blob], fileName, {
        type: blob.type || 'application/octet-stream'
      });
      return navigator.canShare({ files: [shareFile] }) === true;
    } catch (err) {
      return false;
    }
  }

  function revokeItemUrls(item) {
    if (!item) return;
    if (item.originalUrl) {
      URL.revokeObjectURL(item.originalUrl);
      item.originalUrl = null;
    }
    if (item.resultUrl) {
      URL.revokeObjectURL(item.resultUrl);
      item.resultUrl = null;
    }
  }

  function revokeResultUrl(item) {
    if (item && item.resultUrl) {
      URL.revokeObjectURL(item.resultUrl);
      item.resultUrl = null;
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
    var isTarget = state.mode === 'target';
    dom.targetSection.hidden = !isTarget;
    dom.qualitySection.hidden = isTarget;
    dom.qualityValueLabel.textContent = state.qualityPercent + '%';

    dom.presetButtons.forEach(function (btn) {
      var val = Number(btn.getAttribute('data-preset-mb'));
      btn.classList.toggle('is-selected', Math.abs(val - state.targetMB) < 0.0001);
      btn.disabled = state.isProcessing;
    });

    dom.modeTargetRadio.disabled = state.isProcessing;
    dom.modeQualityRadio.disabled = state.isProcessing;
    dom.targetMbInput.disabled = state.isProcessing;
    dom.qualityRange.disabled = state.isProcessing;
    dom.formatRadios.forEach(function (r) {
      r.disabled = state.isProcessing;
    });
    dom.maxLongEdgeSelect.disabled = state.isProcessing;
    dom.fileInput.disabled = state.isProcessing;
  }

  function getActionStats() {
    var total = state.queue.length;
    var pendingCount = 0;
    var processingCount = 0;
    var doneCount = 0;
    var errorCount = 0;

    for (var i = 0; i < total; i += 1) {
      var st = state.queue[i].status;
      if (st === 'pending') pendingCount += 1;
      else if (st === 'processing') processingCount += 1;
      else if (st === 'done') doneCount += 1;
      else if (st === 'error') errorCount += 1;
    }

    return {
      total: total,
      pendingCount: pendingCount,
      processingCount: processingCount,
      doneCount: doneCount,
      errorCount: errorCount,
      allFinished: total > 0 && pendingCount === 0 && processingCount === 0
    };
  }

  function updateControls() {
    var stats = getActionStats();
    syncSettingsUi();

    if (state.isProcessing) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理中… (' + (stats.doneCount + stats.errorCount) + '/' + stats.total + ')';
    } else if (stats.total === 0) {
      dom.startBtn.disabled = true;
      dom.startBtn.textContent = '処理を開始';
    } else if (stats.pendingCount > 0 || stats.errorCount > 0) {
      dom.startBtn.disabled = false;
      dom.startBtn.textContent = '処理を開始 (' + (stats.pendingCount + stats.errorCount) + '件)';
    } else {
      dom.startBtn.disabled = false;
      dom.startBtn.textContent = '現在の設定で再圧縮';
    }

    var canSaveAll = !state.isProcessing && stats.allFinished && stats.doneCount > 0;
    dom.saveAllBtn.hidden = !canSaveAll;
    dom.saveAllBtn.disabled = !canSaveAll;
    if (canSaveAll) {
      dom.saveAllBtn.textContent = 'まとめて保存 (' + stats.doneCount + '件)';
    }

    dom.clearAllBtn.disabled = state.isProcessing || stats.total === 0;

    if (stats.total === 0) {
      dom.queueSummary.textContent = '画像を選ぶとここに一覧が表示されます';
    } else {
      dom.queueSummary.textContent = '全 ' + stats.total + ' 件（完了 ' + stats.doneCount + ' / 待機 ' + stats.pendingCount + (stats.errorCount > 0 ? ' / 失敗 ' + stats.errorCount : '') + '）';
    }
  }

  function handleFileSelection(fileList) {
    if (!fileList || fileList.length === 0) {
      return;
    }

    var rejectedVideos = [];
    var rejectedOthers = [];
    var largeWarnings = [];
    var addedCount = 0;

    for (var i = 0; i < fileList.length; i += 1) {
      var file = fileList[i];
      if (imgMod.isVideoFile(file)) {
        rejectedVideos.push(file.name);
        continue;
      }
      if (!imgMod.isImageFile(file)) {
        rejectedOthers.push(file.name);
        continue;
      }

      var preLimits = imgMod.checkLimits({ fileBytes: file.size, width: 0, height: 0 });
      if (preLimits.exceedsSize) {
        largeWarnings.push(file.name);
      }

      state.queue.push({
        id: state.nextId,
        file: file,
        name: file.name || 'image',
        originalBytes: file.size || 0,
        originalUrl: URL.createObjectURL(file),
        status: 'pending',
        errorReason: '',
        warnings: preLimits.warnings.slice(),
        isGif: imgMod.isGifFile(file),
        result: null,
        resultUrl: null,
        canShare: false
      });
      state.nextId += 1;
      addedCount += 1;
    }

    var messages = [];
    if (rejectedVideos.length > 0) {
      messages.push('動画は未対応です（除外: ' + rejectedVideos.join('、') + '）');
    }
    if (rejectedOthers.length > 0) {
      messages.push('画像以外のファイルは追加できません（除外: ' + rejectedOthers.join('、') + '）');
    }
    if (largeWarnings.length > 0) {
      messages.push('100MB超のファイルが含まれます（メモリ不足に注意: ' + largeWarnings.join('、') + '）');
    }

    if (messages.length > 0) {
      showNotice(messages.join(' / '), rejectedVideos.length > 0 || rejectedOthers.length > 0 ? 'error' : 'warn');
    } else if (addedCount > 0) {
      hideNotice();
    }

    renderQueue();
    updateControls();
  }

  function formatReductionLabel(percent) {
    if (!Number.isFinite(percent)) {
      return '0.0%';
    }
    var rounded = Math.abs(percent).toFixed(1);
    if (percent > 0.05) {
      return '-' + rounded + '% 削減';
    }
    if (percent < -0.05) {
      return '+' + rounded + '% 増加';
    }
    return 'ほぼ変化なし';
  }

  function statusInfo(item) {
    if (item.status === 'processing') {
      return { cls: 'status-processing', text: '処理中' };
    }
    if (item.status === 'error') {
      return { cls: 'status-error', text: '失敗' };
    }
    if (item.status === 'done') {
      if (item.result && !item.result.reachedTarget) {
        return { cls: 'status-warn', text: '目標未達（最小結果）' };
      }
      return { cls: 'status-done', text: '完了' };
    }
    return { cls: 'status-pending', text: '待機中' };
  }

  function downloadItem(item) {
    if (!item || !item.result || !item.resultUrl) {
      return;
    }
    var link = document.createElement('a');
    link.href = item.resultUrl;
    link.download = item.result.fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  async function shareItem(item) {
    if (!item || !item.result || !item.canShare) {
      return;
    }
    try {
      var shareFile = new File([item.result.blob], item.result.fileName, {
        type: item.result.mimeType || 'application/octet-stream'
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
    if (state.isProcessing) {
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
  }

  function clearAllItems() {
    if (state.isProcessing) {
      return;
    }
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
    var card = createEl('article', 'queue-card');
    card.setAttribute('data-item-id', String(item.id));

    var top = createEl('div', 'queue-card-top');

    var thumbWrap = createEl('div', 'queue-thumb-wrap');
    var thumbImg = document.createElement('img');
    thumbImg.className = 'queue-thumb';
    thumbImg.src = item.resultUrl || item.originalUrl;
    thumbImg.alt = item.name;
    thumbImg.loading = 'lazy';
    thumbWrap.appendChild(thumbImg);
    top.appendChild(thumbWrap);

    var info = createEl('div', 'queue-info');
    var headerRow = createEl('div', 'queue-header-row');
    headerRow.appendChild(createEl('h3', 'queue-filename', item.name));

    var badgeMeta = statusInfo(item);
    headerRow.appendChild(createEl('span', 'status-badge ' + badgeMeta.cls, badgeMeta.text));
    info.appendChild(headerRow);

    if (item.status === 'done' && item.result) {
      var res = item.result;
      var sizeLine = createEl(
        'p',
        'queue-size-line',
        imgMod.formatBytes(res.originalBytes) + ' → ' + imgMod.formatBytes(res.resultBytes)
      );
      var reductionSpan = createEl(
        'span',
        'reduction-pill ' + (res.reductionPercent >= 0 ? 'is-smaller' : 'is-larger'),
        formatReductionLabel(res.reductionPercent)
      );
      sizeLine.appendChild(document.createTextNode(' '));
      sizeLine.appendChild(reductionSpan);
      info.appendChild(sizeLine);

      var detailText = res.resultWidth + '×' + res.resultHeight + 'px' +
        ' / 品質 ' + Math.round(res.quality * 100) + '%' +
        ' / ' + res.fileName;
      info.appendChild(createEl('p', 'queue-meta-line', detailText));

      if (!res.reachedTarget) {
        info.appendChild(
          createEl(
            'p',
            'queue-warn-text',
            '目標サイズに到達できなかったため、最小の結果を出力しました（最大長辺を下げるとさらに小さくできます）。'
          )
        );
      }
      if (res.formatFallback) {
        info.appendChild(
          createEl(
            'p',
            'queue-warn-text',
            '選択した出力形式にブラウザが非対応のため、' + res.mimeType + ' として書き出しました。'
          )
        );
      }
    } else {
      info.appendChild(createEl('p', 'queue-size-line', '元容量: ' + imgMod.formatBytes(item.originalBytes)));
    }

    if (item.isGif) {
      info.appendChild(createEl('p', 'queue-note-text', 'GIF画像は静止画（先頭フレーム）として圧縮されます。'));
    }

    if (item.warnings && item.warnings.length > 0) {
      for (var w = 0; w < item.warnings.length; w += 1) {
        info.appendChild(createEl('p', 'queue-warn-text', item.warnings[w]));
      }
    }

    if (item.status === 'error' && item.errorReason) {
      info.appendChild(createEl('p', 'queue-error-text', '失敗理由: ' + item.errorReason));
    }

    top.appendChild(info);
    card.appendChild(top);

    if (item.status === 'done' && item.result && item.resultUrl) {
      var compare = createEl('div', 'compare-strip');
      var beforePane = createEl('figure', 'compare-pane');
      var beforeImg = document.createElement('img');
      beforeImg.src = item.originalUrl;
      beforeImg.alt = '圧縮前: ' + item.name;
      beforeImg.loading = 'lazy';
      beforePane.appendChild(beforeImg);
      beforePane.appendChild(
        createEl('figcaption', 'compare-caption', '圧縮前 (' + imgMod.formatBytes(item.result.originalBytes) + ')')
      );

      var afterPane = createEl('figure', 'compare-pane');
      var afterImg = document.createElement('img');
      afterImg.src = item.resultUrl;
      afterImg.alt = '圧縮後: ' + item.result.fileName;
      afterImg.loading = 'lazy';
      afterPane.appendChild(afterImg);
      afterPane.appendChild(
        createEl('figcaption', 'compare-caption', '圧縮後 (' + imgMod.formatBytes(item.result.resultBytes) + ')')
      );

      compare.appendChild(beforePane);
      compare.appendChild(afterPane);
      compare.addEventListener('click', function () {
        openPreviewModal(item.id);
      });
      card.appendChild(compare);
    }

    var actions = createEl('div', 'queue-actions');

    if (item.status === 'done' && item.result) {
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
    deleteBtn.disabled = state.isProcessing;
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
      formatReductionLabel(item.result.reductionPercent) + ')';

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
      imgBefore.src = item.originalUrl;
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
    if (state.isProcessing || state.queue.length === 0) {
      return;
    }

    if (state.mode === 'target') {
      var parsedTarget = Number(dom.targetMbInput.value);
      if (!Number.isFinite(parsedTarget) || parsedTarget <= 0) {
        showNotice('目標サイズは 0 より大きい数値（MB）を入力してください。', 'error');
        return;
      }
      state.targetMB = parsedTarget;
    }

    var targets = state.queue.filter(function (item) {
      return item.status === 'pending' || item.status === 'error';
    });

    if (targets.length === 0) {
      targets = state.queue.slice();
      for (var r = 0; r < targets.length; r += 1) {
        revokeResultUrl(targets[r]);
        targets[r].result = null;
        targets[r].canShare = false;
        targets[r].errorReason = '';
        targets[r].status = 'pending';
      }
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

    var unreachableCount = 0;
    var failedCount = 0;

    for (var i = 0; i < targets.length; i += 1) {
      var item = targets[i];
      item.status = 'processing';
      item.errorReason = '';
      renderQueue();
      updateControls();
      await delay(16);

      try {
        var result = await imgMod.compressImage(item.file, optionsSnapshot);
        revokeResultUrl(item);
        item.result = result;
        item.resultUrl = URL.createObjectURL(result.blob);
        item.canShare = checkCanShareFile(result.blob, result.fileName);
        if (result.warnings && result.warnings.length > 0) {
          item.warnings = result.warnings.slice();
        }
        item.status = 'done';
        if (!result.reachedTarget) {
          unreachableCount += 1;
        }
      } catch (err) {
        item.status = 'error';
        item.errorReason = err && err.message ? err.message : '圧縮中に不明なエラーが発生しました';
        failedCount += 1;
      }

      renderQueue();
      updateControls();
    }

    state.isProcessing = false;
    renderQueue();
    updateControls();

    if (failedCount > 0) {
      showNotice('一部の画像で圧縮に失敗しました（' + failedCount + '件）。各項目の失敗理由を確認してください。', 'error');
    } else if (unreachableCount > 0) {
      showNotice('処理が完了しました。' + unreachableCount + '件は目標サイズに到達できなかったため最小結果を出力しています。', 'warn');
    } else {
      showNotice('すべての画像の圧縮が完了しました。', 'info');
    }
  }

  async function saveAllCompleted() {
    if (state.isProcessing) {
      return;
    }
    var completed = state.queue.filter(function (item) {
      return item.status === 'done' && item.result && item.resultUrl;
    });
    if (completed.length === 0) {
      return;
    }

    dom.saveAllBtn.disabled = true;
    for (var i = 0; i < completed.length; i += 1) {
      downloadItem(completed[i]);
      if (i < completed.length - 1) {
        await delay(350);
      }
    }
    dom.saveAllBtn.disabled = false;
  }

  function bindEvents() {
    dom.tabImageBtn.addEventListener('click', function () {
      switchTab('image');
    });
    dom.tabVideoBtn.addEventListener('click', function () {
      switchTab('video');
    });

    dom.fileInput.addEventListener('change', function (e) {
      var files = e.target.files;
      handleFileSelection(files);
      e.target.value = '';
    });

    dom.modeTargetRadio.addEventListener('change', function () {
      if (dom.modeTargetRadio.checked) {
        state.mode = 'target';
        syncSettingsUi();
      }
    });
    dom.modeQualityRadio.addEventListener('change', function () {
      if (dom.modeQualityRadio.checked) {
        state.mode = 'quality';
        syncSettingsUi();
      }
    });

    dom.presetButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var mb = Number(btn.getAttribute('data-preset-mb'));
        if (Number.isFinite(mb) && mb > 0) {
          state.targetMB = mb;
          dom.targetMbInput.value = String(mb);
          syncSettingsUi();
        }
      });
    });

    dom.targetMbInput.addEventListener('input', function () {
      var mb = Number(dom.targetMbInput.value);
      if (Number.isFinite(mb) && mb > 0) {
        state.targetMB = mb;
      }
      syncSettingsUi();
    });

    dom.qualityRange.addEventListener('input', function () {
      state.qualityPercent = Number(dom.qualityRange.value) || 80;
      dom.qualityValueLabel.textContent = state.qualityPercent + '%';
    });

    dom.formatRadios.forEach(function (radio) {
      radio.addEventListener('change', function () {
        if (radio.checked) {
          state.format = radio.value;
        }
      });
    });

    dom.maxLongEdgeSelect.addEventListener('change', function () {
      state.maxLongEdge = Number(dom.maxLongEdgeSelect.value) || 0;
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

    window.addEventListener('pagehide', function () {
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
    btn.addEventListener('click', function () {
      function done() {
        if (feedback) {
          feedback.textContent = 'コピーしました';
          window.setTimeout(function () { feedback.textContent = ''; }, 2000);
        }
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
        try { document.execCommand('copy'); done(); } catch (e) { /* 選択状態のURLを手動コピー可能 */ }
        document.body.removeChild(ta);
      }
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('./sw.js').catch(function () {
          // Offline caching registration is best-effort in non-SW environments
        });
      });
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
