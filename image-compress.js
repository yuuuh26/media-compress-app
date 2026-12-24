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
    DEFAULT_TARGET_MB: 1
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

  async function inspectFile(file) {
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
      headBytes = null;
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
      probed = await probeJpegSizeAsync(file);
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
      animated = await probeAnimated(file);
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

  async function makeThumbnail(file, maxEdge) {
    if (!file || typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
      return null;
    }

    var limit = Number(maxEdge) > 0 ? Math.round(Number(maxEdge)) : CONSTANTS.THUMB_MAX_EDGE;
    var fileSize = typeof file.size === 'number' ? file.size : 0;
    if (fileSize <= 0 || fileSize > CONSTANTS.MAX_FILE_BYTES) {
      return null;
    }

    var probed = await probeImageSize(file);
    if (!probed) {
      return null;
    }
    var preCheck = checkLimits({ fileBytes: fileSize, width: probed.width, height: probed.height });
    if (preCheck.exceeded) {
      return null;
    }

    var bitmap = null;
    try {
      if (Math.max(probed.width, probed.height) > limit) {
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
          bitmap = null;
        }
      }

      if (!bitmap) {
        try {
          bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (orientErr) {
          bitmap = await createImageBitmap(file);
        }
      }

      if (!bitmap || !bitmap.width || !bitmap.height) {
        return null;
      }

      var postCheck = checkLimits({ fileBytes: fileSize, width: bitmap.width, height: bitmap.height });
      if (postCheck.exceeded) {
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

        var thumbBlob = null;
        try {
          thumbBlob = await canvasToBlob(canvas, 'image/webp', 0.75);
        } catch (webpErr) {
          thumbBlob = null;
        }
        if (!thumbBlob || thumbBlob.size === 0) {
          try {
            thumbBlob = await canvasToBlob(canvas, 'image/jpeg', 0.75);
          } catch (jpegErr) {
            thumbBlob = null;
          }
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
        bitmap.close();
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

    var curW = Math.max(1, Math.round(Number(params.initialWidth) || 1));
    var curH = Math.max(1, Math.round(Number(params.initialHeight) || 1));

    var smallestAttempt = null;
    var totalAttempts = 0;
    var executedScaleSteps = 0;

    function recordAttempt(res, step) {
      totalAttempts += 1;
      executedScaleSteps = step;
      if (!smallestAttempt || res.size < smallestAttempt.size) {
        smallestAttempt = res;
      }
      return res;
    }

    for (var scaleStep = 0; scaleStep <= maxScaleSteps; scaleStep += 1) {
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

      var maxRes = recordAttempt(await encodeAt(curW, curH, roundQuality(qMax)), scaleStep);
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
          scaleStepsUsed: executedScaleSteps,
          attempts: totalAttempts
        };
      }

      if (evalCount >= maxQualitySteps) {
        continue;
      }

      var minRes = recordAttempt(await encodeAt(curW, curH, roundQuality(qMin)), scaleStep);
      evalCount += 1;
      if (minRes.size > targetBytes) {
        continue;
      }

      var bestFit = minRes;
      var low = qMin;
      var high = qMax;

      while (evalCount < maxQualitySteps) {
        var mid = roundQuality((low + high) / 2);
        var midRes = recordAttempt(await encodeAt(curW, curH, mid), scaleStep);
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
        scaleStepsUsed: executedScaleSteps,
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
      scaleStepsUsed: executedScaleSteps,
      attempts: totalAttempts
    };
  }

  async function decodeImageBitmap(file, sniffedFormat) {
    if (typeof createImageBitmap !== 'function') {
      throw new Error('このブラウザは createImageBitmap に対応していません');
    }
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (err) {
      try {
        return await createImageBitmap(file);
      } catch (fallbackErr) {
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
    if (typeof file.size === 'number' && file.size <= 0) {
      throw new Error('ファイルが空のため処理できません');
    }
    if (typeof file.size === 'number' && file.size > CONSTANTS.MAX_FILE_BYTES) {
      throw new Error('ファイルサイズが上限（' + formatBytes(CONSTANTS.MAX_FILE_BYTES) + '）を超えています（' + formatBytes(file.size) + '）');
    }
    if (typeof document === 'undefined') {
      throw new Error('ブラウザ環境でのみ実行できます');
    }

    var opts = options || {};
    var mode = opts.mode === 'quality' ? 'quality' : 'target';
    var format = opts.format === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    var maxLongEdge = Number(opts.maxLongEdge) || 0;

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

    var inspected = await inspectFile(file);
    if (inspected.kind === 'video') {
      throw new Error('動画は未対応です');
    }
    if (inspected.rejectReason) {
      throw new Error(inspected.rejectReason);
    }
    if (inspected.kind !== 'image') {
      throw new Error('画像形式を判定できないため処理できません');
    }

    var bitmap = await decodeImageBitmap(file, inspected.format);
    var canvas = document.createElement('canvas');

    try {
      var origWidth = bitmap.width;
      var origHeight = bitmap.height;
      var postLimitCheck = checkLimits({
        fileBytes: file.size,
        width: origWidth,
        height: origHeight
      });
      if (postLimitCheck.exceeded) {
        throw new Error(postLimitCheck.reasons.join(' / '));
      }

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
        if (!blob) {
          throw new Error('画像の書き出しに失敗しました（メモリ不足の可能性があります）');
        }
        if (typeof blob.size !== 'number' || blob.size === 0) {
          throw new Error('書き出し結果が空（0B）でした');
        }
        var actualMime = typeof blob.type === 'string' ? blob.type.toLowerCase() : '';
        if (!actualMime || actualMime !== format) {
          var mismatchErr = new Error(
            '指定した形式で書き出せませんでした。別の形式（JPEG/WebP）で再試行してください（出力形式: ' + (actualMime || '不明') + '）'
          );
          mismatchErr.code = 'FORMAT_MISMATCH';
          throw mismatchErr;
        }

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
        inputFormat: inspected.format,
        animatedInput: Boolean(inspected.animated),
        isGifInput: inspected.format === 'gif' || isGifFile(file)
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
