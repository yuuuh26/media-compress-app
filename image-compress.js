(function (root) {
  'use strict';

  var CONSTANTS = {
    QUALITY_MIN: 0.05,
    QUALITY_MAX: 0.95,
    MAX_QUALITY_STEPS: 8,
    SCALE_FACTOR: 0.85,
    MAX_SCALE_STEPS: 4,
    MIN_LONG_EDGE: 16,
    WARN_FILE_BYTES: 100 * 1024 * 1024,
    WARN_PIXELS: 100 * 1000 * 1000,
    DEFAULT_FORMAT: 'image/webp',
    DEFAULT_QUALITY_PERCENT: 80,
    DEFAULT_TARGET_MB: 1
  };

  var VIDEO_EXT_RE = /\.(mp4|m4v|mov|webm|mkv|avi|3gp|3g2|mpeg|mpg|ogv|ts|mts|wmv|flv)$/i;
  var IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|jfif)$/i;
  var GIF_EXT_RE = /\.gif$/i;

  function clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  function roundQuality(q) {
    return Math.round(q * 10000) / 10000;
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
    if (n < 1024) {
      return Math.round(n) + ' B';
    }
    if (n < 1024 * 1024) {
      return (n / 1024).toFixed(1) + ' KB';
    }
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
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

  function checkLimits(params) {
    var fileBytes = params && Number(params.fileBytes) || 0;
    var width = params && Number(params.width) || 0;
    var height = params && Number(params.height) || 0;
    var pixels = width * height;

    var exceedsSize = fileBytes > CONSTANTS.WARN_FILE_BYTES;
    var exceedsPixels = pixels > CONSTANTS.WARN_PIXELS;
    var warnings = [];

    if (exceedsSize) {
      warnings.push('ファイルサイズが100MBを超えています（メモリ不足や処理遅延に注意してください）');
    }
    if (exceedsPixels) {
      warnings.push('画素数が100MPを超えています（メモリ不足になる場合があります）');
    }

    return {
      exceedsSize: exceedsSize,
      exceedsPixels: exceedsPixels,
      warnings: warnings
    };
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

    var curW = Math.max(1, Math.round(Number(params.initialWidth) || 1));
    var curH = Math.max(1, Math.round(Number(params.initialHeight) || 1));

    var smallestAttempt = null;
    var totalAttempts = 0;
    var lastScaleStep = 0;

    function recordAttempt(res) {
      totalAttempts += 1;
      if (!smallestAttempt || res.size < smallestAttempt.size) {
        smallestAttempt = res;
      }
      return res;
    }

    for (var scaleStep = 0; scaleStep <= maxScaleSteps; scaleStep += 1) {
      lastScaleStep = scaleStep;

      if (scaleStep > 0) {
        if (Math.max(curW, curH) <= minLongEdge) {
          break;
        }
        var nextW = Math.max(1, Math.round(curW * scaleFactor));
        var nextH = Math.max(1, Math.round(curH * scaleFactor));
        if (nextW === curW && nextH === curH) {
          break;
        }
        curW = nextW;
        curH = nextH;
      }

      var evalCount = 0;

      var maxRes = recordAttempt(await encodeAt(curW, curH, roundQuality(qMax)));
      evalCount += 1;
      if (maxRes.size <= targetBytes) {
        return {
          blob: maxRes.blob,
          size: maxRes.size,
          width: maxRes.width,
          height: maxRes.height,
          quality: maxRes.quality,
          mimeType: maxRes.mimeType,
          reachedTarget: true,
          scaleStepsUsed: scaleStep,
          attempts: totalAttempts
        };
      }

      if (evalCount >= maxQualitySteps) {
        continue;
      }

      var minRes = recordAttempt(await encodeAt(curW, curH, roundQuality(qMin)));
      evalCount += 1;
      if (minRes.size > targetBytes) {
        continue;
      }

      var bestFit = minRes;
      var low = qMin;
      var high = qMax;

      while (evalCount < maxQualitySteps) {
        var mid = roundQuality((low + high) / 2);
        var midRes = recordAttempt(await encodeAt(curW, curH, mid));
        evalCount += 1;

        if (midRes.size <= targetBytes) {
          bestFit = midRes;
          low = mid;
        } else {
          high = mid;
        }
      }

      return {
        blob: bestFit.blob,
        size: bestFit.size,
        width: bestFit.width,
        height: bestFit.height,
        quality: bestFit.quality,
        mimeType: bestFit.mimeType,
        reachedTarget: true,
        scaleStepsUsed: scaleStep,
        attempts: totalAttempts
      };
    }

    return {
      blob: smallestAttempt ? smallestAttempt.blob : null,
      size: smallestAttempt ? smallestAttempt.size : 0,
      width: smallestAttempt ? smallestAttempt.width : curW,
      height: smallestAttempt ? smallestAttempt.height : curH,
      quality: smallestAttempt ? smallestAttempt.quality : qMin,
      mimeType: smallestAttempt ? smallestAttempt.mimeType : CONSTANTS.DEFAULT_FORMAT,
      reachedTarget: false,
      scaleStepsUsed: lastScaleStep,
      attempts: totalAttempts
    };
  }

  async function decodeImageBitmap(file) {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('このブラウザは createImageBitmap に対応していません');
    }
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (err) {
      try {
        return await createImageBitmap(file);
      } catch (fallbackErr) {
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
              reject(new Error('画像の書き出しに失敗しました（メモリ不足の可能性があります）'));
              return;
            }
            resolve(blob);
          },
          mimeType,
          quality
        );
      } catch (err) {
        reject(new Error('画像の書き出し中にエラーが発生しました'));
      }
    });
  }

  async function compressImage(file, options) {
    if (!file) {
      throw new Error('ファイルが指定されていません');
    }
    if (isVideoFile(file)) {
      throw new Error('動画は未対応です');
    }
    if (typeof file.size === 'number' && file.size <= 0) {
      throw new Error('ファイルが空のため処理できません');
    }
    if (typeof document === 'undefined') {
      throw new Error('ブラウザ環境でのみ実行できます');
    }

    var opts = options || {};
    var mode = opts.mode === 'quality' ? 'quality' : 'target';
    var format = opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var maxLongEdge = Number(opts.maxLongEdge) || 0;
    var targetMB = Number(opts.targetMB);
    if (!Number.isFinite(targetMB) || targetMB <= 0) {
      targetMB = CONSTANTS.DEFAULT_TARGET_MB;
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

    var bitmap = await decodeImageBitmap(file);
    var canvas = document.createElement('canvas');

    try {
      var origWidth = bitmap.width;
      var origHeight = bitmap.height;
      var limitCheck = checkLimits({
        fileBytes: file.size,
        width: origWidth,
        height: origHeight
      });

      var initialDims = calculateDimensions(origWidth, origHeight, maxLongEdge);
      var ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Canvas の初期化に失敗しました');
      }

      async function encodeAt(width, height, quality) {
        canvas.width = width;
        canvas.height = height;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        if (format === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
        } else {
          ctx.clearRect(0, 0, width, height);
        }

        ctx.drawImage(bitmap, 0, 0, width, height);

        var blob = await canvasToBlob(canvas, format, quality);
        var actualMime = blob.type || format;

        if (typeof opts.onProgress === 'function') {
          opts.onProgress({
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
          mimeType: actualMime
        };
      }

      var result;
      var targetBytes = null;

      if (mode === 'quality') {
        var single = await encodeAt(initialDims.width, initialDims.height, roundQuality(qualityValue));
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
        targetBytes = Math.max(1, Math.round(targetMB * 1024 * 1024));
        result = await searchTargetSize({
          targetBytes: targetBytes,
          initialWidth: initialDims.width,
          initialHeight: initialDims.height,
          encodeAt: encodeAt
        });
      }

      return {
        blob: result.blob,
        fileName: buildOutputFileName(file.name, result.mimeType),
        mimeType: result.mimeType,
        requestedMimeType: format,
        formatFallback: result.mimeType !== format,
        originalBytes: file.size,
        resultBytes: result.size,
        reductionPercent: calculateReductionPercent(file.size, result.size),
        originalWidth: origWidth,
        originalHeight: origHeight,
        resultWidth: result.width,
        resultHeight: result.height,
        quality: result.quality,
        mode: mode,
        targetBytes: targetBytes,
        reachedTarget: result.reachedTarget,
        scaleStepsUsed: result.scaleStepsUsed,
        attempts: result.attempts,
        isGifInput: isGifFile(file),
        warnings: limitCheck.warnings
      };
    } finally {
      if (bitmap && typeof bitmap.close === 'function') {
        bitmap.close();
      }
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  var api = {
    CONSTANTS: CONSTANTS,
    calculateDimensions: calculateDimensions,
    buildOutputFileName: buildOutputFileName,
    calculateReductionPercent: calculateReductionPercent,
    formatBytes: formatBytes,
    isVideoFile: isVideoFile,
    isImageFile: isImageFile,
    isGifFile: isGifFile,
    checkLimits: checkLimits,
    searchTargetSize: searchTargetSize,
    compressImage: compressImage
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MediaCompressImage = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
