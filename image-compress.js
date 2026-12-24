(function (root) {
  'use strict';

  var CONSTANTS = {
    QUALITY_MIN: 0.05,
    QUALITY_MAX: 0.95,
    MAX_QUALITY_STEPS: 8,
    SCALE_FACTOR: 0.85,
    MAX_SCALE_STEPS: 4,
    MIN_LONG_EDGE: 16,
    MAX_FILE_BYTES: 100000000,
    MAX_PIXELS: 100000000,
    MAX_EDGE: 20000,
    THUMB_MAX_EDGE: 320,
    HEADER_PROBE_BYTES: 65536,
    ANIM_PROBE_BYTES: 2 * 1024 * 1024,
    GIF_ANIM_MAX_BYTES: 32 * 1024 * 1024,
    DEFAULT_FORMAT: 'image/webp',
    DEFAULT_QUALITY_PERCENT: 80,
    DEFAULT_TARGET_MB: 1,
    DEFAULT_TONE_PRESET: 'none',
    MAX_COMPARE_RETAINED_BYTES: 50000000,
    SHARPEN_MAX_PIXELS: 6000000,
    SHARPEN_MIN_EDGE: 3,
    SHARPEN_YIELD_ROWS: 128
  };

  var TONE_PRESETS = Object.freeze({
    none: Object.freeze({ id: 'none', label: 'なし', brightness: 1.00, contrast: 1.00, saturate: 1.00, sharpen: false }),
    bright: Object.freeze({ id: 'bright', label: '明るめ', brightness: 1.06, contrast: 1.00, saturate: 1.01, sharpen: false }),
    crisp: Object.freeze({ id: 'crisp', label: 'くっきり', brightness: 1.00, contrast: 1.06, saturate: 1.03, sharpen: true }),
    soft: Object.freeze({ id: 'soft', label: 'やわらか', brightness: 1.03, contrast: 0.95, saturate: 0.97, sharpen: false }),
    vivid: Object.freeze({ id: 'vivid', label: '鮮やか', brightness: 1.00, contrast: 1.02, saturate: 1.08, sharpen: false })
  });

  var TONE_PRESET_ORDER = Object.freeze(['none', 'bright', 'crisp', 'soft', 'vivid']);

  var PATTERN_DEFINITIONS = Object.freeze({
    high: Object.freeze({ id: 'high', label: '高画質', mode: 'quality', qualityPercent: 95, quality: 0.95, maxLongEdge: 3840 }),
    standard: Object.freeze({ id: 'standard', label: '標準', mode: 'quality', qualityPercent: 80, quality: 0.80, maxLongEdge: 2560 }),
    light: Object.freeze({ id: 'light', label: '軽量', mode: 'quality', qualityPercent: 65, quality: 0.65, maxLongEdge: 1920 }),
    small: Object.freeze({ id: 'small', label: '最小', mode: 'quality', qualityPercent: 50, quality: 0.50, maxLongEdge: 1280 }),
    target: Object.freeze({ id: 'target', label: '目標サイズ', mode: 'target', qualityPercent: null, quality: null, maxLongEdge: 3840 })
  });

  var PATTERN_DISPLAY_ORDER = Object.freeze(['high', 'standard', 'light', 'small', 'target']);
  var PATTERN_EXECUTION_ORDER = Object.freeze(['target', 'small', 'light', 'standard', 'high']);

  var filterSupportCache = {
    checked: false,
    supported: false,
    doc: null,
    createElement: null
  };

  var VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|3g2|mpeg|mpg|ogv|ts|mts|wmv|flv)$/i;
  var IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|jfif)$/i;
  var GIF_EXT_RE = /\.gif$/i;

  var IMAGE_FORMATS = {
    jpeg: true,
    png: true,
    gif: true,
    webp: true,
    bmp: true,
    heic: true,
    heif: true,
    avif: true
  };

  var VIDEO_FORMATS = {
    mp4: true,
    mov: true,
    '3gp': true,
    webm: true,
    mkv: true,
    avi: true,
    flv: true,
    wmv: true,
    mpeg: true,
    ts: true,
    ogv: true
  };

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function roundQuality(q) {
    return Math.round(q * 10000) / 10000;
  }

  function createAbortError() {
    var err = new Error('処理が中止されました');
    err.name = 'AbortError';
    err.code = 'ABORTED';
    return err;
  }

  function yieldToEventLoop() {
    return new Promise(function (resolve) {
      if (typeof setTimeout === 'function') {
        setTimeout(resolve, 0);
      } else {
        Promise.resolve().then(resolve);
      }
    });
  }

  function normalizeTonePreset(id) {
    if (id === undefined) {
      return CONSTANTS.DEFAULT_TONE_PRESET;
    }
    if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(TONE_PRESETS, id)) {
      return id;
    }
    var err = new Error('指定された色合いプリセットは無効です');
    err.code = 'INVALID_TONE_PRESET';
    throw err;
  }

  function buildToneFilter(id) {
    var presetId = normalizeTonePreset(id);
    if (presetId === 'none') {
      return 'none';
    }
    var preset = TONE_PRESETS[presetId];
    return 'brightness(' + preset.brightness.toFixed(2) + ') ' +
      'contrast(' + preset.contrast.toFixed(2) + ') ' +
      'saturate(' + preset.saturate.toFixed(2) + ')';
  }

  function parseFilterFunctions(str) {
    if (typeof str !== 'string') {
      return null;
    }
    var trimmed = str.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'none') {
      return null;
    }
    var re = /([a-zA-Z-]+)\(\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)(%?)\s*\)/g;
    var funcs = [];
    var lastIndex = 0;
    var match;
    while ((match = re.exec(trimmed)) !== null) {
      var between = trimmed.slice(lastIndex, match.index);
      if (between.trim() !== '') {
        return null;
      }
      var num = Number(match[2]);
      if (!Number.isFinite(num)) {
        return null;
      }
      if (match[3] === '%') {
        num = num / 100;
      }
      funcs.push({
        name: match[1].toLowerCase(),
        value: num
      });
      lastIndex = re.lastIndex;
    }
    if (trimmed.slice(lastIndex).trim() !== '') {
      return null;
    }
    return funcs.length > 0 ? funcs : null;
  }

  function matchesExpectedFilterSequence(readback, expected) {
    var parsed = parseFilterFunctions(readback);
    if (!parsed || !Array.isArray(expected) || parsed.length !== expected.length) {
      return false;
    }
    var EPSILON = 1e-4;
    for (var i = 0; i < expected.length; i += 1) {
      if (parsed[i].name !== expected[i].name) {
        return false;
      }
      if (Math.abs(parsed[i].value - expected[i].value) > EPSILON) {
        return false;
      }
    }
    return true;
  }

  function matchesExpectedToneFilter(readback, tonePreset) {
    var presetId = normalizeTonePreset(tonePreset);
    if (presetId === 'none') {
      return typeof readback === 'string' && readback.trim().toLowerCase() === 'none';
    }
    var preset = TONE_PRESETS[presetId];
    return matchesExpectedFilterSequence(readback, [
      { name: 'brightness', value: preset.brightness },
      { name: 'contrast', value: preset.contrast },
      { name: 'saturate', value: preset.saturate }
    ]);
  }

  function detectCanvasFilterSupport() {
    var supported = false;
    var doc = typeof document !== 'undefined' ? document : null;
    var createElFn = doc && typeof doc.createElement === 'function' ? doc.createElement : null;

    if (!doc || !createElFn) {
      filterSupportCache.checked = true;
      filterSupportCache.supported = false;
      filterSupportCache.doc = doc;
      filterSupportCache.createElement = createElFn;
      return false;
    }

    var inCanvas = null;
    var outCanvas = null;
    try {
      inCanvas = doc.createElement('canvas');
      outCanvas = doc.createElement('canvas');
      inCanvas.width = 1;
      inCanvas.height = 1;
      outCanvas.width = 1;
      outCanvas.height = 1;

      var inCtx = inCanvas.getContext('2d');
      var outCtx = outCanvas.getContext('2d');
      if (!inCtx || !outCtx || !('filter' in outCtx)) {
        supported = false;
      } else {
        var checkOk = true;

        outCtx.filter = 'none';
        outCtx.filter = 'brightness(0.5)';
        var halfReadback = outCtx.filter;
        if (!matchesExpectedFilterSequence(halfReadback, [{ name: 'brightness', value: 0.5 }])) {
          checkOk = false;
        }

        if (checkOk) {
          for (var i = 0; i < TONE_PRESET_ORDER.length; i += 1) {
            var pid = TONE_PRESET_ORDER[i];
            if (pid === 'none') continue;
            outCtx.filter = 'none';
            outCtx.filter = buildToneFilter(pid);
            var rb = outCtx.filter;
            if (!matchesExpectedToneFilter(rb, pid)) {
              checkOk = false;
              break;
            }
          }
        }

        if (checkOk) {
          inCtx.fillStyle = '#ffffff';
          inCtx.fillRect(0, 0, 1, 1);

          outCtx.filter = 'none';
          outCtx.clearRect(0, 0, 1, 1);
          outCtx.filter = 'brightness(0.5)';
          outCtx.drawImage(inCanvas, 0, 0, 1, 1);
          outCtx.filter = 'none';

          var imgData = outCtx.getImageData(0, 0, 1, 1);
          var px = imgData && imgData.data;
          if (
            px && px.length >= 4 &&
            px[0] >= 120 && px[0] <= 136 &&
            px[1] >= 120 && px[1] <= 136 &&
            px[2] >= 120 && px[2] <= 136 &&
            px[3] === 255
          ) {
            supported = true;
          }
        }
      }
    } catch (err) {
      supported = false;
    } finally {
      if (inCanvas) {
        inCanvas.width = 0;
        inCanvas.height = 0;
      }
      if (outCanvas) {
        outCanvas.width = 0;
        outCanvas.height = 0;
      }
    }

    filterSupportCache.checked = true;
    filterSupportCache.supported = supported;
    filterSupportCache.doc = doc;
    filterSupportCache.createElement = createElFn;
    return supported;
  }

  function ensureCanvasFilterSupport() {
    var doc = typeof document !== 'undefined' ? document : null;
    var createElFn = doc && typeof doc.createElement === 'function' ? doc.createElement : null;
    if (
      filterSupportCache.checked &&
      filterSupportCache.doc === doc &&
      filterSupportCache.createElement === createElFn
    ) {
      return filterSupportCache.supported;
    }
    return detectCanvasFilterSupport();
  }

  function resolveSharpenStatus(tonePreset, width, height) {
    var presetId = normalizeTonePreset(tonePreset);
    if (presetId !== 'crisp') {
      return 'off';
    }
    var w = Number(width) || 0;
    var h = Number(height) || 0;
    if (w * h > CONSTANTS.SHARPEN_MAX_PIXELS) {
      return 'pixel-limit';
    }
    if (w < CONSTANTS.SHARPEN_MIN_EDGE || h < CONSTANTS.SHARPEN_MIN_EDGE) {
      return 'too-small';
    }
    return 'applied';
  }

  function sharpenRgbaData(data, width, height) {
    var w = Math.floor(Number(width) || 0);
    var h = Math.floor(Number(height) || 0);
    if (!data || w < 3 || h < 3 || data.length < w * h * 4) {
      return data;
    }

    var rowBytes = w * 4;
    var prevRow = new Uint8ClampedArray(rowBytes);
    var currRow = new Uint8ClampedArray(rowBytes);
    var nextRow = new Uint8ClampedArray(rowBytes);

    prevRow.set(data.subarray(0, rowBytes));
    currRow.set(data.subarray(rowBytes, rowBytes * 2));
    nextRow.set(data.subarray(rowBytes * 2, rowBytes * 3));

    for (var y = 1; y < h - 1; y += 1) {
      var rowOffset = y * rowBytes;
      for (var x = 1; x < w - 1; x += 1) {
        var idx = x * 4;
        if (
          currRow[idx + 3] < 255 ||
          prevRow[idx + 3] < 255 ||
          nextRow[idx + 3] < 255 ||
          currRow[idx - 1] < 255 ||
          currRow[idx + 7] < 255
        ) {
          continue;
        }
        for (var c = 0; c < 3; c += 1) {
          var v = Math.round(
            (24 * currRow[idx + c] - prevRow[idx + c] - nextRow[idx + c] - currRow[idx - 4 + c] - currRow[idx + 4 + c]) / 20
          );
          data[rowOffset + idx + c] = v < 0 ? 0 : (v > 255 ? 255 : v);
        }
      }

      if (y + 1 < h - 1) {
        var recycled = prevRow;
        prevRow = currRow;
        currRow = nextRow;
        nextRow = recycled;
        var nextOffset = (y + 2) * rowBytes;
        nextRow.set(data.subarray(nextOffset, nextOffset + rowBytes));
      }
    }

    prevRow = null;
    currRow = null;
    nextRow = null;
    return data;
  }

  async function sharpenRgbaDataAsync(data, width, height, opts) {
    var options = opts || {};
    var yieldRows = Number(options.yieldRows) || 0;
    var signal = options.signal || null;

    if (yieldRows <= 0) {
      if (signal && signal.aborted) {
        throw createAbortError();
      }
      return sharpenRgbaData(data, width, height);
    }

    var w = Math.floor(Number(width) || 0);
    var h = Math.floor(Number(height) || 0);
    if (!data || w < 3 || h < 3 || data.length < w * h * 4) {
      return data;
    }

    var rowBytes = w * 4;
    var prevRow = new Uint8ClampedArray(rowBytes);
    var currRow = new Uint8ClampedArray(rowBytes);
    var nextRow = new Uint8ClampedArray(rowBytes);

    prevRow.set(data.subarray(0, rowBytes));
    currRow.set(data.subarray(rowBytes, rowBytes * 2));
    nextRow.set(data.subarray(rowBytes * 2, rowBytes * 3));

    var processedRows = 0;
    try {
      for (var y = 1; y < h - 1; y += 1) {
        var rowOffset = y * rowBytes;
        for (var x = 1; x < w - 1; x += 1) {
          var idx = x * 4;
          if (
            currRow[idx + 3] < 255 ||
            prevRow[idx + 3] < 255 ||
            nextRow[idx + 3] < 255 ||
            currRow[idx - 1] < 255 ||
            currRow[idx + 7] < 255
          ) {
            continue;
          }
          for (var c = 0; c < 3; c += 1) {
            var v = Math.round(
              (24 * currRow[idx + c] - prevRow[idx + c] - nextRow[idx + c] - currRow[idx - 4 + c] - currRow[idx + 4 + c]) / 20
            );
            data[rowOffset + idx + c] = v < 0 ? 0 : (v > 255 ? 255 : v);
          }
        }

        if (y + 1 < h - 1) {
          var recycled = prevRow;
          prevRow = currRow;
          currRow = nextRow;
          nextRow = recycled;
          var nextOffset = (y + 2) * rowBytes;
          nextRow.set(data.subarray(nextOffset, nextOffset + rowBytes));
        }

        processedRows += 1;
        if (processedRows % yieldRows === 0) {
          await yieldToEventLoop();
          if (signal && signal.aborted) {
            throw createAbortError();
          }
        }
      }
    } finally {
      prevRow = null;
      currRow = null;
      nextRow = null;
    }

    return data;
  }

  function buildPatternSpecs(settings) {
    var s = settings || {};
    var mode = s.mode === 'quality' ? 'quality' : 'target';
    var format = s.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var tonePreset = normalizeTonePreset(s.tonePreset);
    var uiLongEdge = Number(s.maxLongEdge);
    if (!Number.isFinite(uiLongEdge) || uiLongEdge < 0) {
      uiLongEdge = 0;
    }

    var ids = mode === 'target'
      ? ['high', 'standard', 'light', 'small', 'target']
      : ['high', 'standard', 'light', 'small'];

    var specs = [];
    for (var i = 0; i < ids.length; i += 1) {
      var def = PATTERN_DEFINITIONS[ids[i]];
      var effectiveMaxLongEdge = uiLongEdge === 0
        ? def.maxLongEdge
        : Math.min(uiLongEdge, def.maxLongEdge);

      var specSettings;
      if (def.mode === 'target') {
        specSettings = {
          mode: 'target',
          targetMB: s.targetMB,
          maxLongEdge: effectiveMaxLongEdge,
          format: format,
          tonePreset: tonePreset
        };
      } else {
        specSettings = {
          mode: 'quality',
          qualityPercent: def.qualityPercent,
          maxLongEdge: effectiveMaxLongEdge,
          format: format,
          tonePreset: tonePreset
        };
      }

      specs.push({
        id: def.id,
        label: def.label,
        mode: def.mode,
        qualityPercent: def.qualityPercent,
        quality: def.quality,
        targetMB: def.mode === 'target' ? s.targetMB : undefined,
        patternMaxLongEdge: def.maxLongEdge,
        maxLongEdge: effectiveMaxLongEdge,
        format: format,
        tonePreset: tonePreset,
        settings: specSettings
      });
    }

    return specs;
  }

  function makePatternDedupKey(width, height, quality, format, tonePreset, sharpenStatus) {
    return width + 'x' + height + '|' + roundQuality(quality) + '|' + format + '|' + tonePreset + '|' + sharpenStatus;
  }

  function mbToBytes(mb) {
    if (mb === null || mb === undefined || typeof mb === 'boolean') {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }
    var raw;
    if (typeof mb === 'number') {
      if (!Number.isFinite(mb) || mb <= 0) {
        throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
      }
      raw = String(mb);
    } else if (typeof mb === 'string') {
      raw = mb.trim();
    } else {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }

    if (raw === '') {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }

    var match = /^([+-]?)(?:([0-9]+)(?:\.([0-9]*))?|\.([0-9]+))(?:[eE]([+-]?[0-9]+))?$/.exec(raw);
    if (!match) {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }

    var sign = match[1];
    if (sign === '-') {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }

    var intPart = match[2] || '';
    var fracPart = match[3] !== undefined ? match[3] : (match[4] || '');
    var expStr = match[5];

    var digitsStr = (intPart + fracPart).replace(/^0+/, '');
    if (digitsStr.length === 0) {
      throw new Error('目標サイズは 0 より大きい数値（MB）を指定してください');
    }

    var expBig = expStr ? BigInt(expStr) : BigInt(0);
    var scaleExp = expBig - BigInt(fracPart.length) + BigInt(6);
    var digitEstimate = BigInt(digitsStr.length) + scaleExp;

    if (digitEstimate <= BigInt(0)) {
      throw new Error('目標サイズは 1 バイト以上（0.000001 MB 以上）を指定してください');
    }
    if (digitEstimate >= BigInt(17)) {
      throw new Error('目標サイズが大きすぎます');
    }

    var bytesBig = BigInt(digitsStr);
    if (scaleExp >= BigInt(0)) {
      bytesBig = bytesBig * (BigInt(10) ** scaleExp);
    } else {
      bytesBig = bytesBig / (BigInt(10) ** (-scaleExp));
    }

    if (bytesBig < BigInt(1)) {
      throw new Error('目標サイズは 1 バイト以上（0.000001 MB 以上）を指定してください');
    }
    if (bytesBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('目標サイズが大きすぎます');
    }

    return Number(bytesBig);
  }

  function calculateDimensions(width, height, maxLongEdge) {
    var w = Math.max(1, Math.round(Number(width) || 1));
    var h = Math.max(1, Math.round(Number(height) || 1));
    var limit = Number(maxLongEdge) || 0;
    var longEdge = Math.max(w, h);

    if (limit <= 0 || longEdge <= limit) {
      return { width: w, height: h, resized: false };
    }

    var ratio = limit / longEdge;
    return {
      width: Math.max(1, Math.round(w * ratio)),
      height: Math.max(1, Math.round(h * ratio)),
      resized: true
    };
  }

  function extensionForMime(mimeType) {
    if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
      return '.jpg';
    }
    if (mimeType === 'image/png') {
      return '.png';
    }
    return '.webp';
  }

  function buildOutputFileName(originalName, mimeType) {
    var raw = typeof originalName === 'string' ? originalName.trim() : '';
    var base = raw.replace(/\.[^./\\]+$/, '');
    if (!base) {
      base = 'image';
    }
    return base + '-comp' + extensionForMime(mimeType);
  }

  function calculateReductionPercent(originalBytes, resultBytes) {
    var orig = Number(originalBytes) || 0;
    var res = Number(resultBytes) || 0;
    if (orig <= 0) {
      return 0;
    }
    return ((orig - res) / orig) * 100;
  }

  function formatBytes(bytes) {
    var n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) {
      return '0 B';
    }
    if (n < 1000) {
      return Math.round(n) + ' B';
    }
    if (n < 1000000) {
      return (n / 1000).toFixed(1) + ' KB';
    }
    return (n / 1000000).toFixed(2) + ' MB';
  }

  function isVideoFile(file) {
    if (!file) return false;
    var type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    var name = typeof file.name === 'string' ? file.name : '';
    if (type.indexOf('video/') === 0) {
      return true;
    }
    return VIDEO_EXT_RE.test(name);
  }

  function isImageFile(file) {
    if (!file) return false;
    if (isVideoFile(file)) return false;
    var type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    var name = typeof file.name === 'string' ? file.name : '';
    if (type.indexOf('image/') === 0) {
      return true;
    }
    return IMAGE_EXT_RE.test(name);
  }

  function isGifFile(file) {
    if (!file) return false;
    var type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    var name = typeof file.name === 'string' ? file.name : '';
    return type === 'image/gif' || GIF_EXT_RE.test(name);
  }

  async function readSliceBytes(file, start, maxLength) {
    if (!file) return null;
    var s = Math.max(0, start || 0);
    var total = typeof file.size === 'number' ? file.size : null;
    var end = typeof maxLength === 'number' ? s + maxLength : undefined;
    if (total !== null && end !== undefined && end > total) {
      end = total;
    }

    if (file instanceof ArrayBuffer) {
      var u = new Uint8Array(file);
      return end !== undefined ? u.subarray(s, end) : u.subarray(s);
    }
    if (ArrayBuffer.isView(file)) {
      var v = new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
      return end !== undefined ? v.subarray(s, end) : v.subarray(s);
    }

    var target = file;
    var usedSlice = false;
    if (typeof file.slice === 'function') {
      target = end !== undefined ? file.slice(s, end) : file.slice(s);
      usedSlice = true;
    }

    var buf = null;
    if (target && typeof target.arrayBuffer === 'function') {
      buf = await target.arrayBuffer();
    } else if (typeof FileReader !== 'undefined' && typeof Blob !== 'undefined' && target instanceof Blob) {
      buf = await new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(reader.result); };
        reader.onerror = function () { reject(reader.error || new Error('ファイルの読み込みに失敗しました')); };
        reader.readAsArrayBuffer(target);
      });
    } else {
      return null;
    }

    if (!buf) return null;
    var bytes = new Uint8Array(buf);
    if (!usedSlice) {
      return end !== undefined ? bytes.subarray(s, end) : bytes.subarray(s);
    }
    return bytes;
  }

  function readAscii(bytes, offset, length) {
    if (!bytes || offset < 0 || offset + length > bytes.length) return '';
    var out = '';
    for (var i = 0; i < length; i += 1) {
      out += String.fromCharCode(bytes[offset + i]);
    }
    return out;
  }

  function readU16BE(bytes, off) {
    return (bytes[off] << 8) | bytes[off + 1];
  }

  function readU16LE(bytes, off) {
    return bytes[off] | (bytes[off + 1] << 8);
  }

  function readU24LE(bytes, off) {
    return bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
  }

  function readU32BE(bytes, off) {
    return ((bytes[off] << 24) >>> 0) + ((bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]);
  }

  function readU32LE(bytes, off) {
    return ((bytes[off + 3] << 24) >>> 0) + ((bytes[off + 2] << 16) | (bytes[off + 1] << 8) | bytes[off]);
  }

  function readI32LE(bytes, off) {
    return bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24);
  }

  function containsAscii(bytes, needle, maxScan) {
    if (!bytes || !needle) return false;
    var limit = Math.min(bytes.length, maxScan || bytes.length);
    var nLen = needle.length;
    if (nLen === 0 || limit < nLen) return false;
    for (var i = 0; i <= limit - nLen; i += 1) {
      var matched = true;
      for (var j = 0; j < nLen; j += 1) {
        if (bytes[i + j] !== needle.charCodeAt(j)) {
          matched = false;
          break;
        }
      }
      if (matched) return true;
    }
    return false;
  }

  function classifyFtypBrands(brands) {
    var i, b;
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (b === 'avif' || b === 'avis') {
        return 'avif';
      }
    }
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (b === 'heic' || b === 'heix' || b === 'hevc' || b === 'hevx') {
        return 'heic';
      }
    }
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (b === 'mif1' || b === 'msf1' || b === 'heif' || b === 'heim' || b === 'heis' || b === 'hevm' || b === 'hevs') {
        return 'heif';
      }
    }
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (b === 'qt  ') {
        return 'mov';
      }
    }
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (b.indexOf('3gp') === 0 || b.indexOf('3g2') === 0) {
        return '3gp';
      }
    }
    for (i = 0; i < brands.length; i += 1) {
      b = brands[i];
      if (
        b === 'isom' || b === 'iso2' || b === 'iso3' || b === 'iso4' ||
        b === 'iso5' || b === 'iso6' || b === 'mp41' || b === 'mp42' ||
        b === 'mp71' || b === 'avc1' || b === 'M4V ' || b === 'M4VH' ||
        b === 'M4VP' || b === 'f4v ' || b === 'dash' || b === 'mp4v' ||
        b.indexOf('mp4') === 0
      ) {
        return 'mp4';
      }
    }
    return 'unknown';
  }

  function sniffFormatFromBytes(bytes) {
    if (!bytes || bytes.length < 2) {
      return 'unknown';
    }

    // JPEG: FF D8 FF
    if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'jpeg';
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A
    ) {
      return 'png';
    }

    // GIF: GIF87a / GIF89a
    if (bytes.length >= 6) {
      var gifSig = readAscii(bytes, 0, 6);
      if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
        return 'gif';
      }
    }

    // RIFF containers: WebP / AVI
    if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF') {
      var riffType = readAscii(bytes, 8, 4);
      if (riffType === 'WEBP') {
        return 'webp';
      }
      if (riffType === 'AVI ') {
        return 'avi';
      }
    }

    // BMP: 'BM' + reserved 0 bytes (offset 6..9)
    if (
      bytes.length >= 14 &&
      bytes[0] === 0x42 && bytes[1] === 0x4D &&
      bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0
    ) {
      return 'bmp';
    }

    // ISO Base Media File Format (ftyp): AVIF / HEIC / HEIF / MP4 / MOV / 3GP
    if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
      var boxSize = readU32BE(bytes, 0);
      var end = (boxSize >= 12 && boxSize <= bytes.length) ? boxSize : bytes.length;
      var brands = [readAscii(bytes, 8, 4)];
      for (var pos = 16; pos + 4 <= end; pos += 4) {
        brands.push(readAscii(bytes, pos, 4));
      }
      return classifyFtypBrands(brands);
    }

    // EBML / WebM / Matroska
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x1A && bytes[1] === 0x45 && bytes[2] === 0xDF && bytes[3] === 0xA3
    ) {
      if (containsAscii(bytes, 'webm', 512)) {
        return 'webm';
      }
      return 'mkv';
    }

    // FLV
    if (bytes.length >= 4 && readAscii(bytes, 0, 3) === 'FLV' && bytes[3] === 0x01) {
      return 'flv';
    }

    // ASF / WMV
    if (
      bytes.length >= 16 &&
      bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xB2 && bytes[3] === 0x75 &&
      bytes[4] === 0x8E && bytes[5] === 0x66 && bytes[6] === 0xCF && bytes[7] === 0x11 &&
      bytes[8] === 0xA6 && bytes[9] === 0xD9 && bytes[10] === 0x00 && bytes[11] === 0xAA &&
      bytes[12] === 0x00 && bytes[13] === 0x62 && bytes[14] === 0xCE && bytes[15] === 0x6C
    ) {
      return 'wmv';
    }

    // Ogg video
    if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'OggS') {
      if (containsAscii(bytes, 'theora', 512) || containsAscii(bytes, 'VP80', 512) || containsAscii(bytes, 'fishead', 512)) {
        return 'ogv';
      }
    }

    // MPEG-PS
    if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && (bytes[3] === 0xBA || bytes[3] === 0xB3)) {
      return 'mpeg';
    }

    // MPEG-TS
    if (bytes.length >= 377 && bytes[0] === 0x47 && bytes[188] === 0x47 && bytes[376] === 0x47) {
      return 'ts';
    }

    return 'unknown';
  }

  async function sniffFormat(file) {
    try {
      var bytes = await readSliceBytes(file, 0, 512);
      if (!bytes || bytes.length === 0) {
        return 'unknown';
      }
      return sniffFormatFromBytes(bytes);
    } catch (err) {
      return 'unknown';
    }
  }

  // 寸法フィールドが宣言された範囲内かつ読み取りバッファ内に実在することを検証してから読み取る。
  // GIF の論理スクリーン寸法は先頭 10 バイトの固定長ヘッダ内にあり長さ欄を持たない。
  // BMP は固定長ファイルヘッダ（14 B）に続く DIB ヘッダ内の寸法フィールド（CORE: オフセット 18〜21、INFO 系: 18〜25）が、
  // dibSize の分岐（12 または 40 以上）とバッファ長チェック（bytes.length >= 26）により実在範囲内にあることまでを担保する。
  // 一方で DIB ヘッダ全体がファイル内に存在することや、ファイルヘッダのファイルサイズ欄と実長の整合は検証しない。
  function probeImageSizeFromBytes(bytes) {
    if (!bytes || bytes.length < 10) {
      return null;
    }

    // PNG (IHDR BE: 先頭チャンク長が 13 かつ IHDR データ全体オフセット 16..29 がバッファ内に存在すること)
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A
    ) {
      if (
        bytes.length >= 29 &&
        readAscii(bytes, 12, 4) === 'IHDR' &&
        readU32BE(bytes, 8) === 13
      ) {
        var pngW = readU32BE(bytes, 16);
        var pngH = readU32BE(bytes, 20);
        if (pngW > 0 && pngH > 0) {
          return { width: pngW, height: pngH, format: 'png' };
        }
      }
      return null;
    }

    // GIF (LE: 固定長ヘッダ内)
    var gifSig = readAscii(bytes, 0, 6);
    if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
      var gifW = readU16LE(bytes, 6);
      var gifH = readU16LE(bytes, 8);
      if (gifW > 0 && gifH > 0) {
        return { width: gifW, height: gifH, format: 'gif' };
      }
      return null;
    }

    // BMP (LE: bytes.length >= 26 と dibSize 分岐により DIB 内の寸法欄 18..21 / 18..25 の実在を担保。DIB 全体やファイルサイズ欄と実長の整合は未検証)
    if (
      bytes.length >= 26 &&
      bytes[0] === 0x42 && bytes[1] === 0x4D &&
      bytes[6] === 0 && bytes[7] === 0 && bytes[8] === 0 && bytes[9] === 0
    ) {
      var dibSize = readU32LE(bytes, 14);
      var bmpW = 0;
      var bmpH = 0;
      if (dibSize === 12) {
        bmpW = readU16LE(bytes, 18);
        bmpH = readU16LE(bytes, 20);
      } else if (dibSize >= 40) {
        bmpW = readI32LE(bytes, 18);
        bmpH = Math.abs(readI32LE(bytes, 22));
      }
      if (bmpW > 0 && bmpH > 0) {
        return { width: bmpW, height: bmpH, format: 'bmp' };
      }
      return null;
    }

    // WebP (VP8X / VP8L / VP8: 外側 RIFF の宣言終端とチャンク宣言サイズ内に寸法欄が収まることを確認)
    if (bytes.length >= 16 && readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
      var riffEnd = 8 + readU32LE(bytes, 4);
      var off = 12;
      while (off + 8 <= bytes.length && off + 8 <= riffEnd) {
        var chunkFourCC = readAscii(bytes, off, 4);
        var chunkSize = readU32LE(bytes, off + 4);

        if (chunkFourCC === 'VP8X') {
          if (chunkSize >= 10 && off + 18 <= bytes.length && off + 18 <= riffEnd) {
            var vxW = readU24LE(bytes, off + 12) + 1;
            var vxH = readU24LE(bytes, off + 15) + 1;
            if (vxW > 0 && vxH > 0) {
              return { width: vxW, height: vxH, format: 'webp' };
            }
          }
          return null;
        }

        if (chunkFourCC === 'VP8L') {
          if (chunkSize >= 5 && off + 13 <= bytes.length && off + 13 <= riffEnd && bytes[off + 8] === 0x2F) {
            var bits = readU32LE(bytes, off + 9);
            var vlW = (bits & 0x3FFF) + 1;
            var vlH = ((bits >>> 14) & 0x3FFF) + 1;
            if (vlW > 0 && vlH > 0) {
              return { width: vlW, height: vlH, format: 'webp' };
            }
          }
          return null;
        }

        if (chunkFourCC === 'VP8 ') {
          if (
            chunkSize >= 10 &&
            off + 18 <= bytes.length &&
            off + 18 <= riffEnd &&
            (bytes[off + 8] & 0x01) === 0 &&
            bytes[off + 11] === 0x9D && bytes[off + 12] === 0x01 && bytes[off + 13] === 0x2A
          ) {
            var v8W = readU16LE(bytes, off + 14) & 0x3FFF;
            var v8H = readU16LE(bytes, off + 16) & 0x3FFF;
            if (v8W > 0 && v8H > 0) {
              return { width: v8W, height: v8H, format: 'webp' };
            }
          }
          return null;
        }

        var step = 8 + chunkSize + (chunkSize & 1);
        if (step <= 8 || off + step <= off) {
          break;
        }
        off += step;
      }
      return null;
    }

    // JPEG (SOF marker scan: segLen とバッファ内範囲を確認)
    if (bytes.length >= 4 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      var pos = 2;
      while (pos + 1 < bytes.length) {
        if (bytes[pos] !== 0xFF) {
          pos += 1;
          continue;
        }
        while (pos < bytes.length && bytes[pos] === 0xFF) {
          pos += 1;
        }
        if (pos >= bytes.length) {
          break;
        }
        var marker = bytes[pos];
        pos += 1;

        if (marker === 0x00 || marker === 0x01 || marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7)) {
          continue;
        }
        if (marker === 0xD9 || marker === 0xDA) {
          break;
        }
        if (pos + 1 >= bytes.length) {
          break;
        }
        var segLen = readU16BE(bytes, pos);
        if (segLen < 2) {
          break;
        }

        var isSOF = (marker >= 0xC0 && marker <= 0xCF) &&
          marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;

        if (isSOF) {
          if (segLen >= 7 && pos + segLen <= bytes.length) {
            var jpgH = readU16BE(bytes, pos + 3);
            var jpgW = readU16BE(bytes, pos + 5);
            if (jpgW > 0 && jpgH > 0) {
              return { width: jpgW, height: jpgH, format: 'jpeg' };
            }
          }
          return null;
        }

        if (pos + segLen > bytes.length) {
          return null;
        }

        pos += segLen;
      }
      return null;
    }

    return null;
  }

  async function probeJpegSizeAsync(file) {
    var MAX_SEGMENTS = 10000;
    var MAX_PADDING_READS = 1024;
    try {
      var totalSize = (typeof file.size === 'number' && Number.isFinite(file.size))
        ? file.size
        : (file instanceof ArrayBuffer || ArrayBuffer.isView(file) ? file.byteLength : null);

      var offset = 2;
      var segCount = 0;

      while (segCount < MAX_SEGMENTS) {
        if (totalSize !== null && offset >= totalSize) {
          return null;
        }

        var chunk = await readSliceBytes(file, offset, 16);
        if (!chunk || chunk.length === 0) {
          return null;
        }
        if (chunk[0] !== 0xFF) {
          return null;
        }

        var idx = 0;
        var paddingReads = 0;
        while (true) {
          while (idx < chunk.length && chunk[idx] === 0xFF) {
            idx += 1;
          }
          if (idx < chunk.length) {
            break;
          }
          offset += chunk.length;
          paddingReads += 1;
          if (paddingReads >= MAX_PADDING_READS || (totalSize !== null && offset >= totalSize)) {
            return null;
          }
          chunk = await readSliceBytes(file, offset, 16);
          if (!chunk || chunk.length === 0) {
            return null;
          }
          idx = 0;
        }

        var marker = chunk[idx];
        var markerDataOffset = offset + idx + 1;
        segCount += 1;

        if (marker === 0xD9 || marker === 0xDA || marker === 0x00) {
          return null;
        }
        if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) {
          offset = markerDataOffset;
          continue;
        }

        var isSOF = (marker >= 0xC0 && marker <= 0xCF) &&
          marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
        var needed = isSOF ? 7 : 2;
        var avail = chunk.length - (idx + 1);
        var segHead;
        if (avail >= needed) {
          segHead = chunk.subarray(idx + 1, idx + 1 + needed);
        } else {
          segHead = await readSliceBytes(file, markerDataOffset, needed);
        }
        if (!segHead || segHead.length < needed) {
          return null;
        }

        var segLen = readU16BE(segHead, 0);
        if (segLen < 2) {
          return null;
        }

        if (isSOF) {
          if (segLen < 7) {
            return null;
          }
          if (totalSize !== null && markerDataOffset + segLen > totalSize) {
            return null;
          }
          var jpgH = readU16BE(segHead, 3);
          var jpgW = readU16BE(segHead, 5);
          if (jpgW > 0 && jpgH > 0) {
            return { width: jpgW, height: jpgH, format: 'jpeg' };
          }
          return null;
        }

        offset = markerDataOffset + segLen;
      }

      return null;
    } catch (err) {
      return null;
    }
  }

  async function probeImageSize(file) {
    try {
      var bytes = await readSliceBytes(file, 0, CONSTANTS.HEADER_PROBE_BYTES);
      if (!bytes || bytes.length === 0) {
        return null;
      }
      var result = probeImageSizeFromBytes(bytes);
      if (result) {
        return result;
      }
      if (sniffFormatFromBytes(bytes) === 'jpeg') {
        return await probeJpegSizeAsync(file);
      }
      return null;
    } catch (err) {
      return null;
    }
  }

  function skipGifSubBlocks(bytes, pos) {
    while (pos < bytes.length) {
      var subLen = bytes[pos];
      pos += 1;
      if (subLen === 0) {
        break;
      }
      pos += subLen;
    }
    return pos;
  }

  function isAnimatedGifBytes(bytes) {
    if (!bytes || bytes.length < 14) return false;
    var sig = readAscii(bytes, 0, 6);
    if (sig !== 'GIF87a' && sig !== 'GIF89a') return false;

    var packed = bytes[10];
    var pos = 13;
    if ((packed & 0x80) !== 0) {
      pos += 3 * (1 << ((packed & 0x07) + 1));
    }

    var frameCount = 0;
    while (pos < bytes.length) {
      var intro = bytes[pos];
      pos += 1;

      if (intro === 0x2C) {
        frameCount += 1;
        if (frameCount >= 2) {
          return true;
        }
        if (pos + 9 > bytes.length) {
          break;
        }
        var imgPacked = bytes[pos + 8];
        pos += 9;
        if ((imgPacked & 0x80) !== 0) {
          pos += 3 * (1 << ((imgPacked & 0x07) + 1));
        }
        if (pos >= bytes.length) {
          break;
        }
        pos += 1; // LZW minimum code size
        pos = skipGifSubBlocks(bytes, pos);
      } else if (intro === 0x21) {
        if (pos >= bytes.length) {
          break;
        }
        pos += 1; // extension label
        pos = skipGifSubBlocks(bytes, pos);
      } else if (intro === 0x3B) {
        break;
      } else {
        break;
      }
    }

    return frameCount >= 2;
  }

  function isAnimatedPngBytes(bytes) {
    if (
      !bytes || bytes.length < 24 ||
      bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4E || bytes[3] !== 0x47 ||
      bytes[4] !== 0x0D || bytes[5] !== 0x0A || bytes[6] !== 0x1A || bytes[7] !== 0x0A
    ) {
      return false;
    }

    var pos = 8;
    while (pos + 8 <= bytes.length) {
      var chunkLen = readU32BE(bytes, pos);
      var chunkType = readAscii(bytes, pos + 4, 4);
      if (chunkType === 'acTL') {
        return true;
      }
      if (chunkType === 'IDAT' || chunkType === 'IEND') {
        return false;
      }
      var nextPos = pos + 12 + chunkLen;
      if (chunkLen > bytes.length || nextPos <= pos) {
        break;
      }
      pos = nextPos;
    }
    return false;
  }

  function isAnimatedWebpBytes(bytes) {
    if (!bytes || bytes.length < 21 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
      return false;
    }
    var off = 12;
    while (off + 8 <= bytes.length) {
      var chunkFourCC = readAscii(bytes, off, 4);
      var chunkSize = readU32LE(bytes, off + 4);
      if (chunkFourCC === 'VP8X') {
        if (off + 9 <= bytes.length) {
          return (bytes[off + 8] & 0x02) !== 0;
        }
        return false;
      }
      if (chunkFourCC === 'ANIM') {
        return true;
      }
      var step = 8 + chunkSize + (chunkSize & 1);
      if (step <= 8 || off + step <= off) {
        break;
      }
      off += step;
    }
    return false;
  }

  async function probeAnimated(file) {
    try {
      var head = await readSliceBytes(file, 0, 32);
      if (!head || head.length < 6) {
        return false;
      }
      var fmt = sniffFormatFromBytes(head);

      if (fmt === 'webp') {
        if (isAnimatedWebpBytes(head)) {
          return true;
        }
        var webpBytes = await readSliceBytes(file, 0, CONSTANTS.ANIM_PROBE_BYTES);
        return isAnimatedWebpBytes(webpBytes);
      }

      if (fmt === 'png') {
        var pngBytes = await readSliceBytes(file, 0, CONSTANTS.ANIM_PROBE_BYTES);
        return isAnimatedPngBytes(pngBytes);
      }

      if (fmt === 'gif') {
        var firstChunk = await readSliceBytes(file, 0, CONSTANTS.ANIM_PROBE_BYTES);
        if (isAnimatedGifBytes(firstChunk)) {
          return true;
        }
        var totalSize = typeof file.size === 'number' ? file.size : (firstChunk ? firstChunk.length : 0);
        if (totalSize > CONSTANTS.ANIM_PROBE_BYTES) {
          var fullScanLimit = Math.min(totalSize, CONSTANTS.GIF_ANIM_MAX_BYTES);
          var gifBytes = await readSliceBytes(file, 0, fullScanLimit);
          return isAnimatedGifBytes(gifBytes);
        }
        return false;
      }

      return false;
    } catch (err) {
      return false;
    }
  }

  function checkLimits(params) {
    var fileBytes = params && Number(params.fileBytes) || 0;
    var width = params && Number(params.width) || 0;
    var height = params && Number(params.height) || 0;
    var pixels = width * height;
    var maxEdge = Math.max(width, height);

    var exceedsSize = fileBytes > CONSTANTS.MAX_FILE_BYTES;
    var exceedsEdge = maxEdge > CONSTANTS.MAX_EDGE;
    var exceedsPixels = pixels > CONSTANTS.MAX_PIXELS;
    var reasons = [];

    if (exceedsSize) {
      reasons.push('ファイルサイズが上限（' + formatBytes(CONSTANTS.MAX_FILE_BYTES) + '）を超えています（' + formatBytes(fileBytes) + '）');
    }
    if (exceedsEdge) {
      reasons.push('画像の辺の長さが上限（' + CONSTANTS.MAX_EDGE + ' px）を超えています（' + width + '×' + height + ' px）');
    }
    if (exceedsPixels) {
      reasons.push('画素数が上限（100MP）を超えています（' + width + '×' + height + ' px）');
    }

    return {
      exceedsSize: exceedsSize,
      exceedsEdge: exceedsEdge,
      exceedsPixels: exceedsPixels,
      exceeded: exceedsSize || exceedsEdge || exceedsPixels,
      reasons: reasons
    };
  }

  async function inspectFile(file, signal) {
    if (signal && signal.aborted) {
      throw createAbortError();
    }
    if (!file) {
      return {
        kind: 'unknown',
        format: 'unknown',
        width: null,
        height: null,
        dimensionUnknown: false,
        animated: false,
        rejectReason: 'ファイルが指定されていません'
      };
    }

    var fileSize = typeof file.size === 'number' ? file.size : null;
    if (fileSize !== null && fileSize <= 0) {
      var emptyKind = isVideoFile(file) ? 'video' : (isImageFile(file) ? 'image' : 'unknown');
      return {
        kind: emptyKind,
        format: 'unknown',
        width: null,
        height: null,
        dimensionUnknown: false,
        animated: false,
        rejectReason: 'ファイルが空（0 B）のため処理できません'
      };
    }

    var headBytes = null;
    try {
      headBytes = await readSliceBytes(file, 0, CONSTANTS.HEADER_PROBE_BYTES);
    } catch (err) {
      if (signal && signal.aborted) {
        throw createAbortError();
      }
      headBytes = null;
    }

    if (signal && signal.aborted) {
      throw createAbortError();
    }

    var format = (headBytes && headBytes.length > 0) ? sniffFormatFromBytes(headBytes) : 'unknown';
    var kind = 'unknown';

    if (IMAGE_FORMATS[format]) {
      kind = 'image';
    } else if (VIDEO_FORMATS[format]) {
      kind = 'video';
    } else if (headBytes === null) {
      // バイト列を読めない環境（模擬オブジェクト等）のみメタデータにフォールバック
      if (isVideoFile(file)) {
        kind = 'video';
      } else if (isImageFile(file)) {
        kind = 'image';
      }
    } else if (isVideoFile(file)) {
      kind = 'video';
    }

    if (kind === 'video') {
      return {
        kind: 'video',
        format: format,
        width: null,
        height: null,
        dimensionUnknown: false,
        animated: false,
        rejectReason: null
      };
    }

    if (kind === 'unknown') {
      return {
        kind: 'unknown',
        format: format,
        width: null,
        height: null,
        dimensionUnknown: false,
        animated: false,
        rejectReason: null
      };
    }

    // 寸法取得分岐がある形式は PNG(IHDR) / JPEG(SOF走査・probeJpegSizeAsync含む) / GIF / BMP / WebP(VP8X/VP8L/VP8)。
    // AVIF / HEIC / HEIF には寸法取得分岐がないため、結果として寸法不明（dimensionUnknown=true）となり安全のため一律スキップされる（意図した仕様）。
    var probed = (headBytes && headBytes.length > 0) ? probeImageSizeFromBytes(headBytes) : null;
    if (!probed && format === 'jpeg') {
      if (signal && signal.aborted) {
        throw createAbortError();
      }
      probed = await probeJpegSizeAsync(file);
      if (signal && signal.aborted) {
        throw createAbortError();
      }
    }
    var width = probed ? probed.width : null;
    var height = probed ? probed.height : null;
    var dimensionUnknown = width === null || height === null;

    var effectiveFileSize = fileSize !== null ? fileSize : 0;
    var limitCheck = checkLimits({
      fileBytes: effectiveFileSize,
      width: width || 0,
      height: height || 0
    });

    var rejectReason = limitCheck.exceeded ? limitCheck.reasons.join(' / ') : null;
    if (!rejectReason && dimensionUnknown) {
      rejectReason = '寸法を確認できないため、安全のため処理をスキップしました（デコード前に寸法を確定できない画像は、大きな画像を読み込んでしまう可能性があるため）';
    }

    var animated = false;
    if (!rejectReason && (format === 'gif' || format === 'png' || format === 'webp')) {
      if (signal && signal.aborted) {
        throw createAbortError();
      }
      animated = await probeAnimated(file);
      if (signal && signal.aborted) {
        throw createAbortError();
      }
    }

    return {
      kind: 'image',
      format: format,
      width: width,
      height: height,
      dimensionUnknown: dimensionUnknown,
      animated: animated,
      rejectReason: rejectReason
    };
  }

  async function makeThumbnail(file, maxEdge, optionsOrSignal) {
    var signal = null;
    var edgeParam = maxEdge;
    if (maxEdge && typeof maxEdge === 'object') {
      if ('aborted' in maxEdge) {
        signal = maxEdge;
      } else if (maxEdge.signal) {
        signal = maxEdge.signal;
      }
      edgeParam = maxEdge.maxEdge;
    } else if (optionsOrSignal && typeof optionsOrSignal === 'object') {
      if ('aborted' in optionsOrSignal) {
        signal = optionsOrSignal;
      } else if (optionsOrSignal.signal) {
        signal = optionsOrSignal.signal;
      }
    }

    function isAborted(err) {
      return Boolean(
        (signal && signal.aborted) ||
        (err && (err.name === 'AbortError' || err.code === 'ABORTED'))
      );
    }

    if (isAborted()) {
      return null;
    }
    if (!file || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      return null;
    }

    var limit = Number(edgeParam) > 0 ? Math.round(Number(edgeParam)) : CONSTANTS.THUMB_MAX_EDGE;
    var fileSize = typeof file.size === 'number' ? file.size : 0;
    if (fileSize <= 0 || fileSize > CONSTANTS.MAX_FILE_BYTES) {
      return null;
    }

    var probed = await probeImageSize(file);
    if (isAborted() || !probed) {
      return null;
    }
    var preCheck = checkLimits({ fileBytes: fileSize, width: probed.width, height: probed.height });
    if (preCheck.exceeded) {
      return null;
    }

    var bitmap = null;
    try {
      if (Math.max(probed.width, probed.height) > limit) {
        if (isAborted()) {
          return null;
        }
        var resizeOpts = {
          imageOrientation: 'from-image',
          resizeQuality: 'medium'
        };
        if (probed.width >= probed.height) {
          resizeOpts.resizeWidth = limit;
        } else {
          resizeOpts.resizeHeight = limit;
        }
        try {
          bitmap = await createImageBitmap(file, resizeOpts);
        } catch (resizeErr) {
          if (isAborted(resizeErr)) {
            return null;
          }
          bitmap = null;
        }
        if (isAborted()) {
          return null;
        }
      }

      if (!bitmap) {
        if (isAborted()) {
          return null;
        }
        try {
          bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (orientErr) {
          if (isAborted(orientErr)) {
            return null;
          }
          bitmap = await createImageBitmap(file);
        }
        if (isAborted()) {
          return null;
        }
      }

      if (!bitmap || !bitmap.width || !bitmap.height) {
        return null;
      }

      var postCheck = checkLimits({ fileBytes: fileSize, width: bitmap.width, height: bitmap.height });
      if (postCheck.exceeded) {
        return null;
      }

      if (isAborted()) {
        return null;
      }

      var finalDims = calculateDimensions(bitmap.width, bitmap.height, limit);
      var canvas = document.createElement('canvas');
      try {
        canvas.width = finalDims.width;
        canvas.height = finalDims.height;
        var ctx = canvas.getContext('2d');
        if (!ctx) {
          return null;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'medium';
        ctx.clearRect(0, 0, finalDims.width, finalDims.height);
        ctx.drawImage(bitmap, 0, 0, finalDims.width, finalDims.height);

        if (isAborted()) {
          return null;
        }

        var thumbBlob = null;
        try {
          thumbBlob = await canvasToBlob(canvas, 'image/webp', 0.75);
        } catch (webpErr) {
          if (isAborted(webpErr)) {
            return null;
          }
          thumbBlob = null;
        }
        if (isAborted()) {
          return null;
        }
        if (!thumbBlob || thumbBlob.size === 0) {
          try {
            thumbBlob = await canvasToBlob(canvas, 'image/jpeg', 0.75);
          } catch (jpegErr) {
            if (isAborted(jpegErr)) {
              return null;
            }
            thumbBlob = null;
          }
        }
        if (isAborted()) {
          return null;
        }
        return (thumbBlob && thumbBlob.size > 0) ? thumbBlob : null;
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } catch (err) {
      return null;
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try {
          bitmap.close();
        } catch (closeErr) {
          // ignore close errors
        }
      }
    }
  }

  async function searchTargetSize(params) {
    var targetBytes = Number(params.targetBytes);
    if (!Number.isFinite(targetBytes) || targetBytes <= 0) {
      throw new Error('目標サイズは 0 より大きい値を指定してください');
    }

    var encodeAt = params.encodeAt;
    if (typeof encodeAt !== 'function') {
      throw new Error('エンコード関数が指定されていません');
    }

    var opts = params.options || {};
    var qMin = typeof opts.qualityMin === 'number' ? opts.qualityMin : CONSTANTS.QUALITY_MIN;
    var qMax = typeof opts.qualityMax === 'number' ? opts.qualityMax : CONSTANTS.QUALITY_MAX;
    var maxQualitySteps = typeof opts.maxQualitySteps === 'number' ? opts.maxQualitySteps : CONSTANTS.MAX_QUALITY_STEPS;
    var scaleFactor = typeof opts.scaleFactor === 'number' ? opts.scaleFactor : CONSTANTS.SCALE_FACTOR;
    var maxScaleSteps = typeof opts.maxScaleSteps === 'number' ? opts.maxScaleSteps : CONSTANTS.MAX_SCALE_STEPS;
    var minLongEdge = typeof opts.minLongEdge === 'number' ? opts.minLongEdge : CONSTANTS.MIN_LONG_EDGE;
    var signal = opts.signal || null;

    var curW = Math.max(1, Math.round(Number(params.initialWidth) || 1));
    var curH = Math.max(1, Math.round(Number(params.initialHeight) || 1));

    var smallestAttempt = null;
    var totalAttempts = 0;
    var executedScaleSteps = 0;

    function recordUnreached(res, step) {
      totalAttempts += 1;
      executedScaleSteps = step;
      if (!smallestAttempt || res.size < smallestAttempt.size) {
        smallestAttempt = res;
      }
    }

    function buildReturn(chosen, reached) {
      var out = {
        blob: chosen ? chosen.blob : null,
        size: chosen ? chosen.size : 0,
        width: chosen ? chosen.width : curW,
        height: chosen ? chosen.height : curH,
        quality: chosen ? chosen.quality : qMin,
        mimeType: chosen ? chosen.mimeType : CONSTANTS.DEFAULT_FORMAT,
        reachedTarget: reached,
        scaleStepsUsed: executedScaleSteps,
        attempts: totalAttempts
      };
      if (chosen && chosen.notRetainable) {
        out.notRetainable = true;
      }
      return out;
    }

    for (var scaleStep = 0; scaleStep <= maxScaleSteps; scaleStep += 1) {
      if (signal && signal.aborted) {
        smallestAttempt = null;
        throw createAbortError();
      }
      if (scaleStep > 0) {
        var curLong = Math.max(curW, curH);
        if (curLong <= minLongEdge) {
          break;
        }
        var newLongEdge = Math.max(minLongEdge, Math.floor(curLong * scaleFactor));
        if (newLongEdge >= curLong) {
          break;
        }
        var ratio = newLongEdge / curLong;
        var nextW;
        var nextH;
        if (curW >= curH) {
          nextW = newLongEdge;
          nextH = Math.max(1, Math.round(curH * ratio));
          if (nextH > newLongEdge) nextH = newLongEdge;
        } else {
          nextH = newLongEdge;
          nextW = Math.max(1, Math.round(curW * ratio));
          if (nextW > newLongEdge) nextW = newLongEdge;
        }
        if (nextW === curW && nextH === curH) {
          break;
        }
        curW = nextW;
        curH = nextH;
      }

      var evalCount = 0;

      var maxRes = await encodeAt(curW, curH, roundQuality(qMax));
      evalCount += 1;
      if (maxRes.size <= targetBytes) {
        totalAttempts += 1;
        executedScaleSteps = scaleStep;
        smallestAttempt = null;
        var maxWinner = maxRes;
        maxRes = null;
        return buildReturn(maxWinner, true);
      }
      recordUnreached(maxRes, scaleStep);
      maxRes = null;

      if (evalCount >= maxQualitySteps) {
        continue;
      }

      if (signal && signal.aborted) {
        smallestAttempt = null;
        throw createAbortError();
      }

      var minRes = await encodeAt(curW, curH, roundQuality(qMin));
      evalCount += 1;
      if (minRes.size > targetBytes) {
        recordUnreached(minRes, scaleStep);
        minRes = null;
        continue;
      }

      totalAttempts += 1;
      executedScaleSteps = scaleStep;
      smallestAttempt = null;
      var bestFit = minRes;
      minRes = null;
      var low = qMin;
      var high = qMax;

      while (evalCount < maxQualitySteps) {
        if (signal && signal.aborted) {
          bestFit = null;
          throw createAbortError();
        }
        var mid = roundQuality((low + high) / 2);
        var midRes = await encodeAt(curW, curH, mid);
        totalAttempts += 1;
        executedScaleSteps = scaleStep;
        evalCount += 1;

        if (midRes.size <= targetBytes) {
          bestFit = midRes;
          low = mid;
        } else {
          high = mid;
        }
        midRes = null;
      }

      var finalFit = bestFit;
      bestFit = null;
      return buildReturn(finalFit, true);
    }

    var finalSmallest = smallestAttempt;
    smallestAttempt = null;
    return buildReturn(finalSmallest, false);
  }

  async function decodeImageBitmap(file, sniffedFormat, signal) {
    if (signal && signal.aborted) {
      throw createAbortError();
    }
    if (typeof createImageBitmap !== 'function') {
      throw new Error('このブラウザは createImageBitmap に対応していません');
    }
    try {
      var bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (signal && signal.aborted) {
        if (bmp && typeof bmp.close === 'function') {
          try {
            bmp.close();
          } catch (closeErr) {
            // ignore close errors
          }
        }
        throw createAbortError();
      }
      return bmp;
    } catch (err) {
      if ((signal && signal.aborted) || (err && (err.name === 'AbortError' || err.code === 'ABORTED'))) {
        throw createAbortError();
      }
      try {
        var fallbackBmp = await createImageBitmap(file);
        if (signal && signal.aborted) {
          if (fallbackBmp && typeof fallbackBmp.close === 'function') {
            try {
              fallbackBmp.close();
            } catch (fallbackCloseErr) {
              // ignore close errors
            }
          }
          throw createAbortError();
        }
        return fallbackBmp;
      } catch (fallbackErr) {
        if ((signal && signal.aborted) || (fallbackErr && (fallbackErr.name === 'AbortError' || fallbackErr.code === 'ABORTED'))) {
          throw createAbortError();
        }
        if (sniffedFormat === 'heic' || sniffedFormat === 'heif') {
          throw new Error('HEIC/HEIF画像を読み込めませんでした（ブラウザ非対応の形式の可能性があります）');
        }
        throw new Error('画像を読み込めませんでした（破損しているか、ブラウザ非対応の形式です）');
      }
    }
  }

  function canvasToBlob(canvas, mimeType, quality) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(
          function (blob) {
            if (!blob) {
              var nullErr = new Error('画像の書き出しに失敗しました（メモリ不足の可能性があります）');
              nullErr.code = 'BLOB_NULL';
              reject(nullErr);
              return;
            }
            resolve(blob);
          },
          mimeType,
          quality
        );
      } catch (err) {
        var writeErr = new Error('画像の書き出し中にエラーが発生しました');
        writeErr.code = 'TO_BLOB_ERROR';
        reject(writeErr);
      }
    });
  }

  function formatCompressionResult(params) {
    var file = params.file;
    var inspected = params.inspected;
    var origWidth = params.origWidth;
    var origHeight = params.origHeight;
    var format = params.format;
    var tonePreset = params.tonePreset;
    var mode = params.mode;
    var targetBytes = params.targetBytes;
    var encoded = params.encoded;
    var sharpenStatus = resolveSharpenStatus(tonePreset, encoded.width, encoded.height);

    return {
      blob: encoded.blob,
      fileName: buildOutputFileName(file.name, encoded.mimeType),
      mimeType: encoded.mimeType,
      requestedMimeType: format,
      formatFallback: encoded.mimeType !== format,
      originalBytes: file.size,
      resultBytes: encoded.size,
      reductionPercent: calculateReductionPercent(file.size, encoded.size),
      originalWidth: origWidth,
      originalHeight: origHeight,
      resultWidth: encoded.width,
      resultHeight: encoded.height,
      quality: encoded.quality,
      mode: mode,
      targetBytes: targetBytes,
      reachedTarget: encoded.reachedTarget,
      scaleStepsUsed: encoded.scaleStepsUsed,
      attempts: encoded.attempts,
      inputFormat: inspected.format,
      animatedInput: Boolean(inspected.animated),
      isGifInput: inspected.format === 'gif' || isGifFile(file),
      tonePreset: tonePreset,
      sharpenStatus: sharpenStatus
    };
  }

  async function withImageEncoder(file, options, run) {
    if (!file) {
      var noFileErr = new Error('ファイルが指定されていません');
      noFileErr.code = 'INPUT_INVALID';
      throw noFileErr;
    }
    if (typeof file.size === 'number' && file.size <= 0) {
      var emptyFileErr = new Error('ファイルが空のため処理できません');
      emptyFileErr.code = 'INPUT_INVALID';
      throw emptyFileErr;
    }
    if (typeof file.size === 'number' && file.size > CONSTANTS.MAX_FILE_BYTES) {
      var sizeErr = new Error('ファイルサイズが上限（' + formatBytes(CONSTANTS.MAX_FILE_BYTES) + '）を超えています（' + formatBytes(file.size) + '）');
      sizeErr.code = 'LIMIT_EXCEEDED';
      throw sizeErr;
    }
    if (typeof document === 'undefined') {
      var envErr = new Error('ブラウザ環境でのみ実行できます');
      envErr.code = 'ENV_UNSUPPORTED';
      throw envErr;
    }

    var opts = options || {};
    var format = opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var tonePreset = normalizeTonePreset(opts.tonePreset);
    var signal = opts.signal || null;
    var yieldDuringSharpen = Boolean(opts.yieldDuringSharpen);
    var onEncodeProgress = typeof opts.onEncodeProgress === 'function' ? opts.onEncodeProgress : null;

    if (tonePreset !== 'none' && !ensureCanvasFilterSupport()) {
      var unsupportedErr = new Error('このブラウザでは色合いを変更できません。色合いなしで圧縮できます');
      unsupportedErr.code = 'TONE_UNSUPPORTED';
      throw unsupportedErr;
    }

    if (signal && signal.aborted) {
      throw createAbortError();
    }

    var inspected = await inspectFile(file, signal);
    if (signal && signal.aborted) {
      throw createAbortError();
    }
    if (inspected.kind === 'video') {
      var videoErr = new Error('動画は未対応です');
      videoErr.code = 'INPUT_VIDEO';
      throw videoErr;
    }
    if (inspected.rejectReason) {
      var rejErr = new Error(inspected.rejectReason);
      rejErr.code = 'INPUT_REJECTED';
      throw rejErr;
    }
    if (inspected.kind !== 'image') {
      var unknownErr = new Error('画像形式を判定できないため処理できません');
      unknownErr.code = 'INPUT_UNKNOWN';
      throw unknownErr;
    }

    var bitmap = null;
    var canvas = null;

    try {
      bitmap = await decodeImageBitmap(file, inspected.format, signal);
      if (signal && signal.aborted) {
        throw createAbortError();
      }

      var origWidth = bitmap ? bitmap.width : 0;
      var origHeight = bitmap ? bitmap.height : 0;
      if (!origWidth || !origHeight || origWidth <= 0 || origHeight <= 0) {
        var dimErr = new Error('画像の寸法を取得できませんでした');
        dimErr.code = 'DECODE_FAILED';
        throw dimErr;
      }

      var postLimitCheck = checkLimits({
        fileBytes: file.size,
        width: origWidth,
        height: origHeight
      });
      if (postLimitCheck.exceeded) {
        var postLimErr = new Error(postLimitCheck.reasons.join(' / '));
        postLimErr.code = 'LIMIT_EXCEEDED';
        throw postLimErr;
      }

      canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d');
      if (!ctx) {
        var ctxErr = new Error('Canvas の初期化に失敗しました');
        ctxErr.code = 'CANVAS_INIT_FAILED';
        throw ctxErr;
      }

      var lastDrawnState = null;

      async function encodeAt(width, height, quality) {
        if (signal && signal.aborted) {
          throw createAbortError();
        }

        var sharpenStatus = resolveSharpenStatus(tonePreset, width, height);
        var canReuse = lastDrawnState !== null &&
          lastDrawnState.width === width &&
          lastDrawnState.height === height &&
          lastDrawnState.format === format &&
          lastDrawnState.tonePreset === tonePreset &&
          lastDrawnState.sharpenStatus === sharpenStatus;

        if (!canReuse) {
          lastDrawnState = null;
          try {
            // 1. 寸法設定・スムージング high・filter 初期化（色合い指定時のみ）
            canvas.width = width;
            canvas.height = height;
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            if (tonePreset !== 'none' && 'filter' in ctx) {
              try {
                ctx.filter = 'none';
              } catch (initFilterErr) {
                var initWrap = new Error('色合いフィルターの初期化に失敗しました');
                initWrap.code = 'TONE_FILTER_ERROR';
                throw initWrap;
              }
            }

            // 2. 背景作成（JPEG は白塗り、WebP はクリア。filter なし）
            if (format === 'image/jpeg') {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, width, height);
            } else {
              ctx.clearRect(0, 0, width, height);
            }

            // 3. 色合い指定時のみ filter を代入・読み戻しして描画し、finally で none に戻す
            if (tonePreset !== 'none') {
              if (!('filter' in ctx)) {
                var noFilterErr = new Error('このブラウザでは色合いを変更できません。色合いなしで圧縮できます');
                noFilterErr.code = 'TONE_UNSUPPORTED';
                throw noFilterErr;
              }
              var filterStr = buildToneFilter(tonePreset);
              var filterDrawErr = null;
              try {
                try {
                  ctx.filter = filterStr;
                } catch (setFilterErr) {
                  var setWrap = new Error('色合いフィルターの設定に失敗しました');
                  setWrap.code = 'TONE_FILTER_ERROR';
                  throw setWrap;
                }
                var readback = ctx.filter;
                if (!matchesExpectedToneFilter(readback, tonePreset)) {
                  var ignoredErr = new Error('色合いフィルターの適用を確認できませんでした');
                  ignoredErr.code = 'TONE_FILTER_IGNORED';
                  throw ignoredErr;
                }
                ctx.drawImage(bitmap, 0, 0, width, height);
              } catch (toneDrawErr) {
                filterDrawErr = toneDrawErr;
                throw toneDrawErr;
              } finally {
                try {
                  ctx.filter = 'none';
                } catch (resetFilterErr) {
                  if (!filterDrawErr) {
                    var resetWrap = new Error('色合いフィルターの解除に失敗しました');
                    resetWrap.code = 'TONE_FILTER_ERROR';
                    throw resetWrap;
                  }
                }
              }
            } else {
              ctx.drawImage(bitmap, 0, 0, width, height);
            }

            // 4. 「くっきり」シャープ化（条件を満たす場合のみ）
            if (sharpenStatus === 'applied') {
              if (signal && signal.aborted) {
                throw createAbortError();
              }
              if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
                var noPixelErr = new Error('画素処理（くっきり）を実行できませんでした');
                noPixelErr.code = 'SHARPEN_FAILED';
                throw noPixelErr;
              }
              var imageData;
              try {
                imageData = ctx.getImageData(0, 0, width, height);
              } catch (getErr) {
                var getWrap = new Error('画素データの取得に失敗しました');
                getWrap.code = 'SHARPEN_FAILED';
                throw getWrap;
              }
              if (!imageData || !imageData.data || imageData.data.length < width * height * 4) {
                var badDataErr = new Error('画素データの取得に失敗しました');
                badDataErr.code = 'SHARPEN_FAILED';
                throw badDataErr;
              }
              try {
                await sharpenRgbaDataAsync(imageData.data, width, height, {
                  yieldRows: yieldDuringSharpen ? CONSTANTS.SHARPEN_YIELD_ROWS : 0,
                  signal: signal
                });
                if (signal && signal.aborted) {
                  throw createAbortError();
                }
                try {
                  ctx.putImageData(imageData, 0, 0);
                } catch (putErr) {
                  var putWrap = new Error('画素データの書き戻しに失敗しました');
                  putWrap.code = 'SHARPEN_FAILED';
                  throw putWrap;
                }
              } finally {
                imageData = null;
              }
            }

            lastDrawnState = {
              width: width,
              height: height,
              format: format,
              tonePreset: tonePreset,
              sharpenStatus: sharpenStatus
            };
          } catch (drawErr) {
            lastDrawnState = null;
            if (!drawErr.code && drawErr.name !== 'AbortError') {
              drawErr.code = 'DRAW_ERROR';
            }
            throw drawErr;
          }
        }

        if (signal && signal.aborted) {
          throw createAbortError();
        }

        // 5. Blob 書き出しと検証
        var blob;
        try {
          blob = await canvasToBlob(canvas, format, quality);
        } catch (blobErr) {
          lastDrawnState = null;
          throw blobErr;
        }

        if (signal && signal.aborted) {
          throw createAbortError();
        }

        if (!blob) {
          lastDrawnState = null;
          var nullErr = new Error('画像の書き出しに失敗しました（メモリ不足の可能性があります）');
          nullErr.code = 'BLOB_NULL';
          throw nullErr;
        }
        if (typeof blob.size !== 'number' || blob.size === 0) {
          lastDrawnState = null;
          var emptyErr = new Error('書き出し結果が空（0B）でした');
          emptyErr.code = 'EMPTY_BLOB';
          throw emptyErr;
        }
        var actualMime = typeof blob.type === 'string' ? blob.type.toLowerCase() : '';
        if (!actualMime || actualMime !== format) {
          lastDrawnState = null;
          var mismatchErr = new Error(
            '指定した形式で書き出せませんでした。別の形式（JPEG/WebP）で再試行してください（出力形式: ' + (actualMime || '不明') + '）'
          );
          mismatchErr.code = 'FORMAT_MISMATCH';
          throw mismatchErr;
        }

        if (onEncodeProgress) {
          onEncodeProgress({
            width: width,
            height: height,
            quality: quality,
            size: blob.size
          });
        }

        return {
          blob: blob,
          size: blob.size,
          width: width,
          height: height,
          quality: quality,
          mimeType: actualMime,
          sharpenStatus: sharpenStatus
        };
      }

      return await run({
        inspected: inspected,
        origWidth: origWidth,
        origHeight: origHeight,
        encodeAt: encodeAt,
        format: format,
        tonePreset: tonePreset
      });
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        try {
          bitmap.close();
        } catch (closeErr) {
          // ignore close errors
        }
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }

  async function compressImage(file, options) {
    var opts = options || {};
    var mode = opts.mode === 'quality' ? 'quality' : 'target';
    var format = opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var maxLongEdge = Number(opts.maxLongEdge) || 0;
    var tonePreset = normalizeTonePreset(opts.tonePreset);

    var targetBytes = null;
    if (mode === 'target') {
      targetBytes = mbToBytes(opts.targetMB);
    }

    var qualityValue;
    if (typeof opts.quality === 'number' && opts.quality > 0 && opts.quality <= 1) {
      qualityValue = clamp(opts.quality, CONSTANTS.QUALITY_MIN, CONSTANTS.QUALITY_MAX);
    } else {
      var qPercent = Number(opts.qualityPercent);
      if (!Number.isFinite(qPercent)) {
        qPercent = CONSTANTS.DEFAULT_QUALITY_PERCENT;
      }
      qualityValue = clamp(qPercent / 100, 0.1, 0.95);
    }

    return await withImageEncoder(
      file,
      {
        format: format,
        tonePreset: tonePreset,
        onEncodeProgress: opts.onProgress
      },
      async function (ctxObj) {
        var initialDims = calculateDimensions(ctxObj.origWidth, ctxObj.origHeight, maxLongEdge);
        var result;

        if (mode === 'quality') {
          var single = await ctxObj.encodeAt(initialDims.width, initialDims.height, roundQuality(qualityValue));
          result = {
            blob: single.blob,
            size: single.size,
            width: single.width,
            height: single.height,
            quality: single.quality,
            mimeType: single.mimeType,
            reachedTarget: true,
            scaleStepsUsed: 0,
            attempts: 1
          };
        } else {
          result = await searchTargetSize({
            targetBytes: targetBytes,
            initialWidth: initialDims.width,
            initialHeight: initialDims.height,
            encodeAt: ctxObj.encodeAt
          });
        }

        return formatCompressionResult({
          file: file,
          inspected: ctxObj.inspected,
          origWidth: ctxObj.origWidth,
          origHeight: ctxObj.origHeight,
          format: format,
          tonePreset: tonePreset,
          mode: mode,
          targetBytes: targetBytes,
          encoded: result
        });
      }
    );
  }

  async function compressPatterns(file, options) {
    var opts = options || {};
    var signal = opts.signal || null;

    if (signal && signal.aborted) {
      return {
        candidates: [],
        issues: [],
        retainedBytes: 0,
        status: 'cancelled'
      };
    }

    var maxRetainedBytes = opts.maxRetainedBytes;
    if (
      typeof maxRetainedBytes !== 'number' ||
      !Number.isInteger(maxRetainedBytes) ||
      maxRetainedBytes <= 0 ||
      maxRetainedBytes > CONSTANTS.MAX_COMPARE_RETAINED_BYTES
    ) {
      return {
        candidates: [],
        issues: [{
          id: null,
          code: 'INVALID_RETAIN_BUDGET',
          message: '比較用の保持容量上限が不正です（1〜50,000,000 B の整数を指定してください）'
        }],
        retainedBytes: 0,
        status: 'failed'
      };
    }

    var mode = opts.mode === 'quality' ? 'quality' : 'target';
    var format = opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var maxLongEdge = Number(opts.maxLongEdge) || 0;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

    var tonePreset;
    try {
      tonePreset = normalizeTonePreset(opts.tonePreset);
    } catch (toneErr) {
      return {
        candidates: [],
        issues: [{
          id: null,
          code: toneErr.code || 'INVALID_TONE_PRESET',
          message: toneErr.message
        }],
        retainedBytes: 0,
        status: 'failed'
      };
    }

    var targetBytes = null;
    if (mode === 'target') {
      try {
        targetBytes = mbToBytes(opts.targetMB);
      } catch (targetErr) {
        return {
          candidates: [],
          issues: [{
            id: null,
            code: 'INVALID_TARGET',
            message: targetErr && targetErr.message ? targetErr.message : '目標サイズが不正です'
          }],
          retainedBytes: 0,
          status: 'failed'
        };
      }
    }

    var displaySpecs = buildPatternSpecs({
      mode: mode,
      targetMB: opts.targetMB,
      maxLongEdge: maxLongEdge,
      format: format,
      tonePreset: tonePreset
    });

    var specById = Object.create(null);
    for (var s = 0; s < displaySpecs.length; s += 1) {
      specById[displaySpecs[s].id] = displaySpecs[s];
    }

    var execSpecs = [];
    for (var e = 0; e < PATTERN_EXECUTION_ORDER.length; e += 1) {
      var execId = PATTERN_EXECUTION_ORDER[e];
      if (specById[execId]) {
        execSpecs.push(specById[execId]);
      }
    }

    var retainedByKey = Object.create(null);
    var candidates = [];
    var issues = [];
    var retainedBytes = 0;

    function notifyProgress(id, index, total, attempt) {
      if (onProgress) {
        onProgress({
          id: id,
          index: index,
          total: total,
          attempt: attempt
        });
      }
    }

    function isAbortError(err) {
      return Boolean(
        (signal && signal.aborted) ||
        (err && (err.name === 'AbortError' || err.code === 'ABORTED'))
      );
    }

    try {
      await withImageEncoder(
        file,
        {
          format: format,
          tonePreset: tonePreset,
          signal: signal,
          yieldDuringSharpen: true
        },
        async function (ctxObj) {
          var totalSpecs = execSpecs.length;

          for (var i = 0; i < totalSpecs; i += 1) {
            await yieldToEventLoop();
            if (signal && signal.aborted) {
              throw createAbortError();
            }

            var spec = execSpecs[i];
            var execIndex = i + 1;
            var specDims = calculateDimensions(ctxObj.origWidth, ctxObj.origHeight, spec.maxLongEdge);

            if (spec.mode === 'target') {
              var attemptNum = 0;
              try {
                var searchResult = await searchTargetSize({
                  targetBytes: targetBytes,
                  initialWidth: specDims.width,
                  initialHeight: specDims.height,
                  options: { signal: signal },
                  encodeAt: async function (w, h, q) {
                    if (signal && signal.aborted) {
                      throw createAbortError();
                    }
                    attemptNum += 1;
                    notifyProgress(spec.id, execIndex, totalSpecs, attemptNum);
                    var encoded = await ctxObj.encodeAt(w, h, q);
                    if (retainedBytes + encoded.size > maxRetainedBytes) {
                      return {
                        blob: null,
                        size: encoded.size,
                        width: encoded.width,
                        height: encoded.height,
                        quality: encoded.quality,
                        mimeType: encoded.mimeType,
                        notRetainable: true
                      };
                    }
                    return encoded;
                  }
                });

                if (signal && signal.aborted) {
                  throw createAbortError();
                }

                if (searchResult.notRetainable || !searchResult.blob || retainedBytes + searchResult.blob.size > maxRetainedBytes) {
                  issues.push({
                    id: spec.id,
                    code: 'RETAIN_LIMIT',
                    message: '比較用の容量上限で保持できません。単独で処理してください'
                  });
                  continue;
                }

                var targetFormatted = formatCompressionResult({
                  file: file,
                  inspected: ctxObj.inspected,
                  origWidth: ctxObj.origWidth,
                  origHeight: ctxObj.origHeight,
                  format: format,
                  tonePreset: tonePreset,
                  mode: 'target',
                  targetBytes: targetBytes,
                  encoded: searchResult
                });

                var tKey = makePatternDedupKey(
                  targetFormatted.resultWidth,
                  targetFormatted.resultHeight,
                  targetFormatted.quality,
                  targetFormatted.mimeType,
                  targetFormatted.tonePreset,
                  targetFormatted.sharpenStatus
                );

                var targetCand = {
                  ids: [spec.id],
                  settings: spec.settings,
                  result: targetFormatted
                };
                retainedByKey[tKey] = targetCand;
                candidates.push(targetCand);
                retainedBytes += targetFormatted.blob.size;
              } catch (targetRunErr) {
                if (isAbortError(targetRunErr)) {
                  throw createAbortError();
                }
                var tCode = targetRunErr && targetRunErr.code ? targetRunErr.code : 'ENCODE_ERROR';
                var tMsg = targetRunErr && targetRunErr.message ? targetRunErr.message : '目標サイズの圧縮に失敗しました';

                if (tCode === 'EMPTY_BLOB') {
                  issues.push({ id: spec.id, code: tCode, message: tMsg });
                  continue;
                }

                issues.push({ id: spec.id, code: tCode, message: tMsg });
                for (var remT = i + 1; remT < totalSpecs; remT += 1) {
                  issues.push({
                    id: execSpecs[remT].id,
                    code: 'STOPPED_AFTER_ERROR',
                    message: '前の候補でエラーが発生したため停止しました（' + tMsg + '）'
                  });
                }
                break;
              }
            } else {
              var fixedQ = roundQuality(spec.quality);
              var fixedSharpen = resolveSharpenStatus(tonePreset, specDims.width, specDims.height);
              var dedupKey = makePatternDedupKey(
                specDims.width,
                specDims.height,
                fixedQ,
                format,
                tonePreset,
                fixedSharpen
              );

              if (retainedByKey[dedupKey]) {
                notifyProgress(spec.id, execIndex, totalSpecs, 0);
                if (retainedByKey[dedupKey].ids.indexOf(spec.id) === -1) {
                  retainedByKey[dedupKey].ids.push(spec.id);
                }
                continue;
              }

              notifyProgress(spec.id, execIndex, totalSpecs, 1);

              try {
                var single = await ctxObj.encodeAt(specDims.width, specDims.height, fixedQ);
                if (signal && signal.aborted) {
                  throw createAbortError();
                }

                if (retainedBytes + single.blob.size > maxRetainedBytes) {
                  single = null;
                  issues.push({
                    id: spec.id,
                    code: 'RETAIN_LIMIT',
                    message: '比較用の容量上限で保持できません。単独で処理してください'
                  });
                  continue;
                }

                var fixedFormatted = formatCompressionResult({
                  file: file,
                  inspected: ctxObj.inspected,
                  origWidth: ctxObj.origWidth,
                  origHeight: ctxObj.origHeight,
                  format: format,
                  tonePreset: tonePreset,
                  mode: 'quality',
                  targetBytes: null,
                  encoded: {
                    blob: single.blob,
                    size: single.size,
                    width: single.width,
                    height: single.height,
                    quality: single.quality,
                    mimeType: single.mimeType,
                    reachedTarget: true,
                    scaleStepsUsed: 0,
                    attempts: 1
                  }
                });

                var fixedCand = {
                  ids: [spec.id],
                  settings: spec.settings,
                  result: fixedFormatted
                };
                retainedByKey[dedupKey] = fixedCand;
                candidates.push(fixedCand);
                retainedBytes += fixedFormatted.blob.size;
              } catch (fixedRunErr) {
                if (isAbortError(fixedRunErr)) {
                  throw createAbortError();
                }
                var fCode = fixedRunErr && fixedRunErr.code ? fixedRunErr.code : 'ENCODE_ERROR';
                var fMsg = fixedRunErr && fixedRunErr.message ? fixedRunErr.message : '圧縮に失敗しました';

                if (fCode === 'EMPTY_BLOB') {
                  issues.push({ id: spec.id, code: fCode, message: fMsg });
                  continue;
                }

                issues.push({ id: spec.id, code: fCode, message: fMsg });
                for (var remF = i + 1; remF < totalSpecs; remF += 1) {
                  issues.push({
                    id: execSpecs[remF].id,
                    code: 'STOPPED_AFTER_ERROR',
                    message: '前の候補でエラーが発生したため停止しました（' + fMsg + '）'
                  });
                }
                break;
              }
            }
          }
        }
      );
    } catch (outerErr) {
      if (isAbortError(outerErr)) {
        candidates = [];
        issues = [];
        retainedByKey = Object.create(null);
        return {
          candidates: [],
          issues: [],
          retainedBytes: 0,
          status: 'cancelled'
        };
      }
      candidates = [];
      retainedByKey = Object.create(null);
      return {
        candidates: [],
        issues: [{
          id: null,
          code: outerErr && outerErr.code ? outerErr.code : 'SETUP_ERROR',
          message: outerErr && outerErr.message ? outerErr.message : '画像の準備中にエラーが発生しました'
        }],
        retainedBytes: 0,
        status: 'failed'
      };
    }

    if (signal && signal.aborted) {
      return {
        candidates: [],
        issues: [],
        retainedBytes: 0,
        status: 'cancelled'
      };
    }

    // 返却時に表の表示順へ戻す
    for (var c = 0; c < candidates.length; c += 1) {
      candidates[c].ids.sort(function (a, b) {
        return PATTERN_DISPLAY_ORDER.indexOf(a) - PATTERN_DISPLAY_ORDER.indexOf(b);
      });
    }
    candidates.sort(function (a, b) {
      return PATTERN_DISPLAY_ORDER.indexOf(a.ids[0]) - PATTERN_DISPLAY_ORDER.indexOf(b.ids[0]);
    });

    var status;
    if (candidates.length === 0) {
      status = 'failed';
    } else if (issues.length === 0) {
      status = 'complete';
    } else {
      status = 'partial';
    }

    return {
      candidates: candidates,
      issues: issues,
      retainedBytes: retainedBytes,
      status: status
    };
  }

  var api = {
    CONSTANTS: CONSTANTS,
    TONE_PRESETS: TONE_PRESETS,
    TONE_PRESET_ORDER: TONE_PRESET_ORDER,
    PATTERN_DEFINITIONS: PATTERN_DEFINITIONS,
    PATTERN_DISPLAY_ORDER: PATTERN_DISPLAY_ORDER,
    PATTERN_EXECUTION_ORDER: PATTERN_EXECUTION_ORDER,
    mbToBytes: mbToBytes,
    calculateDimensions: calculateDimensions,
    buildOutputFileName: buildOutputFileName,
    calculateReductionPercent: calculateReductionPercent,
    formatBytes: formatBytes,
    isVideoFile: isVideoFile,
    isImageFile: isImageFile,
    isGifFile: isGifFile,
    sniffFormat: sniffFormat,
    probeImageSize: probeImageSize,
    probeAnimated: probeAnimated,
    inspectFile: inspectFile,
    makeThumbnail: makeThumbnail,
    checkLimits: checkLimits,
    normalizeTonePreset: normalizeTonePreset,
    buildToneFilter: buildToneFilter,
    detectCanvasFilterSupport: detectCanvasFilterSupport,
    resolveSharpenStatus: resolveSharpenStatus,
    sharpenRgbaData: sharpenRgbaData,
    buildPatternSpecs: buildPatternSpecs,
    searchTargetSize: searchTargetSize,
    compressImage: compressImage,
    compressPatterns: compressPatterns
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MediaCompressImage = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
