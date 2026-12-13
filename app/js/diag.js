var Diag = (function () {
  var AUDIO = [
    'audio/mp4; codecs="mp4a.40.2"',
    'audio/mp4; codecs="flac"',
    'audio/webm; codecs="opus"',
    'audio/webm; codecs="vorbis"'
  ];

  function codecs() {
    var ms = window.MediaSource;

    if (!ms || !ms.isTypeSupported) return Log.add('mse', 'missing');

    var supported = AUDIO.filter(function (type) {
      return ms.isTypeSupported(type);
    });

    Log.add('mse', supported.length ? supported.join(', ') : 'no audio types');
  }

  function widevine(label, robustness) {
    var cap = { contentType: AUDIO[0] };

    if (robustness) cap.robustness = robustness;

    var config = {
      initDataTypes: ['cenc'],
      audioCapabilities: [cap],
      persistentState: 'optional',
      distinctiveIdentifier: 'optional'
    };

    return navigator
      .requestMediaKeySystemAccess('com.widevine.alpha', [config])
      .then(function (access) {
        return access.createMediaKeys();
      })
      .then(
        function () {
          Log.add('widevine ' + label, 'ok');
        },
        function (e) {
          Log.add('widevine ' + label, 'fail', e.name, e.message);
        }
      );
  }

  // same order the spotify sdk asks for them
  var SDK_CONFIGS = [
    ['video-hw-all', 'SW_SECURE_CRYPTO', 'HW_SECURE_ALL'],
    ['video-hw-decode', 'SW_SECURE_CRYPTO', 'HW_SECURE_DECODE'],
    ['video-hw-crypto', 'SW_SECURE_CRYPTO', 'HW_SECURE_CRYPTO'],
    ['video-sw-decode', 'SW_SECURE_CRYPTO', 'SW_SECURE_DECODE'],
    ['video-sw-crypto', 'SW_SECURE_CRYPTO', 'SW_SECURE_CRYPTO'],
    ['video-no-robustness', '', ''],
    ['audio-sw-crypto', 'SW_SECURE_CRYPTO', null],
    ['audio-no-robustness', '', null]
  ];

  var CERT_URL = 'https://spclient.wg.spotify.com/widevine-license/v1/application-certificate';

  function sdkConfigs() {
    return SDK_CONFIGS.map(function (c) {
      var audio = [AUDIO[0], 'audio/mp4; codecs="mp4a.40.5"'].map(function (type) {
        return { contentType: type, robustness: c[1] };
      });

      var video = [];

      if (c[2] !== null) {
        video = ['video/mp4; codecs="avc1.64002a"', 'video/mp4; codecs="avc1.4d401f"'].map(function (type) {
          return { contentType: type, robustness: c[2] };
        });
      }

      return {
        label: c[0],
        initDataTypes: ['cenc'],
        audioCapabilities: audio,
        videoCapabilities: video,
        distinctiveIdentifier: 'optional',
        persistentState: 'optional',
        sessionTypes: ['temporary']
      };
    });
  }

  function pssh() {
    var box = new Uint8Array(50);
    var view = new DataView(box.buffer);
    var widevine = [0xed, 0xef, 0x8b, 0xa9, 0x79, 0xd6, 0x4a, 0xce, 0xa3, 0xc8, 0x27, 0xdc, 0xd5, 0x1d, 0x21, 0xed];

    view.setUint32(0, 50);
    box.set([0x70, 0x73, 0x73, 0x68], 4);
    box.set(widevine, 12);
    view.setUint32(28, 18);
    box.set([0x12, 0x10], 32);

    for (var i = 34; i < 50; i++) {
      box[i] = i;
    }

    return box;
  }

  function step(name, promise) {
    return promise.then(
      function (value) {
        Log.add('drm ' + name, 'ok');
        return value;
      },
      function (e) {
        Log.add('drm ' + name, 'fail', e.name || '', e.message || String(e));
        throw e;
      }
    );
  }

  function sdkDrm() {
    var keys = null;

    return step('access', navigator.requestMediaKeySystemAccess('com.widevine.alpha', sdkConfigs()))
      .then(function (access) {
        var conf = access.getConfiguration();

        var robust = (conf.audioCapabilities || []).map(function (c) {
          return c.robustness || 'none';
        });

        Log.add('drm config', conf.label || '?', 'audio ' + robust.join(','));
        return step('media keys', access.createMediaKeys());
      })
      .then(function (k) {
        keys = k;

        var cert = fetch(CERT_URL).then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.arrayBuffer();
        });

        return step('cert fetch', cert);
      })
      .then(function (cert) {
        return step('cert set', keys.setServerCertificate(cert));
      })
      .then(function () {
        var session = keys.createSession('temporary');

        var message = new Promise(function (resolve, reject) {
          session.addEventListener('message', function (e) {
            resolve(e.messageType + ' ' + e.message.byteLength + 'b');
          });

          setTimeout(function () {
            reject(new Error('no message after 5s'));
          }, 5000);
        });

        return step('request', session.generateRequest('cenc', pssh()).then(function () {
          return message;
        })).then(function (info) {
          Log.add('drm request', info);
          session.close();
        });
      })
      .catch(function () {});
  }

  function probe() {
    var m = /Chrome\/([\d.]+)/.exec(navigator.userAgent);

    Log.add('version', CFG.version, 'chrome ' + (m ? m[1] : '?'));
    codecs();

    if (!navigator.requestMediaKeySystemAccess) return Log.add('widevine', 'no EME');

    widevine('basic', null)
      .then(function () {
        return widevine('sw crypto', 'SW_SECURE_CRYPTO');
      })
      .then(function () {
        return widevine('sw decode', 'SW_SECURE_DECODE');
      })
      .then(sdkDrm);
  }

  return { probe: probe };
})();
