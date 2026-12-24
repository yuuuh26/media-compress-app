(function (root) {
  'use strict';

  var PROBE_CONFIG_BASE = {
    width: 1280,
    height: 720,
    bitrate: 2000000,
    framerate: 30
  };

  var CODEC_TARGETS = [
    {
      codec: 'avc1.640028',
      label: 'H.264 / AVC (High L4.0)',
      note: 'MP4向け主要コーデック'
    },
    {
      codec: 'vp09.00.10.08',
      label: 'VP9 (Profile 0)',
      note: 'WebM向け'
    },
    {
      codec: 'av01.0.05M.08',
      label: 'AV1 (Main L3.1)',
      note: '高効率・端末依存あり'
    },
    {
      codec: 'hvc1.1.6.L123.B0',
      label: 'H.265 / HEVC (Main L4.1)',
      note: '高効率・Androidブラウザ対応は限定的'
    }
  ];

  var MUXER_NOTICE = 'WebCodecs には MP4/WebM の muxer が含まれないため、v1 では動画圧縮を行いません。';
  var PROBE_LIMITATION_NOTICE = 'この結果は設定への対応照会です。実際の変換成功や処理速度は確認していません。';
  var NO_WEBCODECS_MESSAGE = 'このブラウザでは WebCodecs が使えません';

  async function probeVideoCapabilities() {
    var hasVideoEncoder = typeof VideoEncoder !== 'undefined' &&
      typeof VideoEncoder.isConfigSupported === 'function';

    if (!hasVideoEncoder) {
      return {
        hasVideoEncoder: false,
        statusMessage: NO_WEBCODECS_MESSAGE,
        muxerNotice: MUXER_NOTICE,
        limitationNotice: PROBE_LIMITATION_NOTICE,
        probeCondition: PROBE_CONFIG_BASE.width + '×' + PROBE_CONFIG_BASE.height + ' / ' +
          PROBE_CONFIG_BASE.framerate + 'fps / 2 Mbps',
        codecs: []
      };
    }

    var results = [];
    for (var i = 0; i < CODEC_TARGETS.length; i += 1) {
      var target = CODEC_TARGETS[i];
      var config = {
        codec: target.codec,
        width: PROBE_CONFIG_BASE.width,
        height: PROBE_CONFIG_BASE.height,
        bitrate: PROBE_CONFIG_BASE.bitrate,
        framerate: PROBE_CONFIG_BASE.framerate
      };

      try {
        var support = await VideoEncoder.isConfigSupported(config);
        results.push({
          codec: target.codec,
          label: target.label,
          note: target.note,
          supported: Boolean(support && support.supported),
          error: null
        });
      } catch (err) {
        results.push({
          codec: target.codec,
          label: target.label,
          note: target.note,
          supported: false,
          error: err && err.message ? err.message : '判定中にエラーが発生しました'
        });
      }
    }

    return {
      hasVideoEncoder: true,
      statusMessage: 'VideoEncoder API を検出しました',
      muxerNotice: MUXER_NOTICE,
      limitationNotice: PROBE_LIMITATION_NOTICE,
      probeCondition: PROBE_CONFIG_BASE.width + '×' + PROBE_CONFIG_BASE.height + ' / ' +
        PROBE_CONFIG_BASE.framerate + 'fps / 2 Mbps',
      codecs: results
    };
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

  async function renderProbe(container) {
    if (!container) {
      return null;
    }

    container.textContent = '';
    container.appendChild(createEl('p', 'probe-loading', 'この端末の WebCodecs 対応状況を確認しています…'));

    var report = await probeVideoCapabilities();
    container.textContent = '';

    var summaryBox = createEl('div', 'probe-summary');
    var apiRow = createEl('div', 'probe-api-row');
    apiRow.appendChild(createEl('span', 'probe-api-label', 'VideoEncoder API'));
    apiRow.appendChild(
      createEl(
        'span',
        'status-badge ' + (report.hasVideoEncoder ? 'status-done' : 'status-error'),
        report.hasVideoEncoder ? '利用可能' : '利用不可'
      )
    );
    summaryBox.appendChild(apiRow);

    if (!report.hasVideoEncoder) {
      summaryBox.appendChild(createEl('p', 'probe-unavailable', report.statusMessage));
    } else {
      summaryBox.appendChild(createEl('p', 'probe-condition', '照会条件: ' + report.probeCondition));
    }

    summaryBox.appendChild(createEl('p', 'probe-muxer-note', report.muxerNotice));
    summaryBox.appendChild(createEl('p', 'probe-limitation-note', report.limitationNotice));
    container.appendChild(summaryBox);

    if (report.hasVideoEncoder) {
      var list = createEl('ul', 'probe-list');
      for (var i = 0; i < report.codecs.length; i += 1) {
        var item = report.codecs[i];
        var li = createEl('li', 'probe-item');

        var left = createEl('div', 'probe-item-info');
        left.appendChild(createEl('div', 'probe-codec-name', item.label));
        left.appendChild(createEl('code', 'probe-codec-id', item.codec));
        left.appendChild(createEl('div', 'probe-codec-note', item.note));

        var badgeClass;
        var badgeText;
        if (item.error) {
          badgeClass = 'status-badge status-warn';
          badgeText = '確認エラー';
        } else if (item.supported) {
          badgeClass = 'status-badge status-done';
          badgeText = '対応';
        } else {
          badgeClass = 'status-badge status-error';
          badgeText = '非対応';
        }

        li.appendChild(left);
        li.appendChild(createEl('span', badgeClass, badgeText));
        list.appendChild(li);
      }
      container.appendChild(list);
    }

    return report;
  }

  var api = {
    CODEC_TARGETS: CODEC_TARGETS,
    MUXER_NOTICE: MUXER_NOTICE,
    PROBE_LIMITATION_NOTICE: PROBE_LIMITATION_NOTICE,
    NO_WEBCODECS_MESSAGE: NO_WEBCODECS_MESSAGE,
    probeVideoCapabilities: probeVideoCapabilities,
    renderProbe: renderProbe
  };

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.MediaCompressVideoProbe = api;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
