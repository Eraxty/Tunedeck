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
      });
  }

  return { probe: probe };
})();
