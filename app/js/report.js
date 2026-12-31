var Report = (function () {
  var PROPERTY = 'luna://com.webos.service.tv.systemproperty/getSystemInfo';
  var esc = UI.esc;
  var asking = null;

  // issues on github are public
  function clean(line) {
    return line
      .replace(/\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)\.\d+Z/, '$1')
      .replace(/[^\s@]+@[^\s@]+\.[a-z]+/gi, '(email)')
      .replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, '(address)')
      .replace(/(users?[\/:])[^\/\s?]+/g, '$1(id)')
      .replace(/[\w-]{20,}/g, function (word) {
        return /\d/.test(word) ? '(id)' : word;
      })
      .slice(0, 220);
  }

  function logs() {
    return Log.lines()
      .filter(function (line) {
        return !/ start Mozilla/.test(line);
      })
      .map(clean);
  }

  function systemInfo() {
    return new Promise(function (resolve) {
      if (typeof PalmServiceBridge === 'undefined') return resolve({});

      asking = new PalmServiceBridge();

      asking.onservicecallback = function (msg) {
        try {
          resolve(JSON.parse(msg));
        } catch (e) {
          resolve({});
        }
      };

      asking.call(
        PROPERTY,
        JSON.stringify({ keys: ['modelName', 'sdkVersion', 'firmwareVersion'] })
      );

      setTimeout(function () {
        resolve({});
      }, 3000);
    });
  }

  function collect() {
    return systemInfo().then(function (tv) {
      var chrome = /Chrome\/([\d.]+)/.exec(navigator.userAgent);

      return {
        info: [
          ['TV model', tv.modelName || 'unknown'],
          ['webOS', tv.sdkVersion || 'unknown'],
          ['Firmware', tv.firmwareVersion || 'unknown'],
          ['TuneDeck', CFG.version],
          ['Browser', 'Chrome ' + (chrome ? chrome[1] : 'unknown')],
          ['Music from', SpotifyApi.linked() ? 'Spotify' : 'Audius']
        ],
        logs: logs()
      };
    });
  }

  function open() {
    var d = null;
    var closed = false;

    function stop() {
      closed = true;
      Helper.call('report', {}).catch(function () {});
      Helper.close('report');
    }

    function onEvent(ev) {
      if (ev.event !== 'closed' || closed || !d) return;

      closed = true;
      d.close();
      UI.toast(ev.reason || 'The phone connection closed. Open Report a bug again.');
    }

    return Helper.open('report', onEvent)
      .then(collect)
      .then(function (report) {
        return Helper.call('report', { report: report }).then(function (r) {
          show(report, r.url);
        });
      })
      .catch(function (e) {
        Helper.close('report');
        UI.toast(e.message);
      });

    function show(report, url) {
      var tv = report.info
        .slice(0, 4)
        .map(function (pair) {
          return esc(pair[0]) + ': <b>' + esc(pair[1]) + '</b>';
        })
        .join('<br>');

      d = UI.dialog(
        'Report a bug',
        '<div class="qr-box"><div class="qr-slot">' +
          UI.qr(url, 280) +
          '<div class="qr-url">' +
          esc(url) +
          '</div></div><div class="qr-text"><h3>Scan with your phone</h3>' +
          '<p>Put your phone on the same Wi-Fi as this TV, scan the code and write what went wrong. You need a GitHub account to send it.</p>' +
          '<p>Your TV info and the latest logs are added for you, and you can read them before sending.</p>' +
          '<p class="dim">' +
          tv +
          '</p></div></div>',
        [{ label: 'Close', back: true }],
        {
          onClose: function () {
            if (!closed) stop();
          }
        }
      );

      d.el.querySelector('.dialog').classList.add('xwide');
    }
  }

  return { open: open, clean: clean };
})();
