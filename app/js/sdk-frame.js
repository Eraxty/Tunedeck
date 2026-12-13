// runs in our own srcdoc copy of spotify's player frame, before spotify's code
(function () {
  var sent = 0;

  function text(a) {
    if (a && a.message) return (a.name ? a.name + ' ' : '') + a.message;

    try {
      return typeof a === 'string' ? a : JSON.stringify(a);
    } catch (e) {
      return String(a);
    }
  }

  function log() {
    if (sent >= 80) return;
    sent++;

    var line = [].slice.call(arguments).map(text).join(' ');

    try {
      parent.postMessage({ tunedeck: 'frame', line: line.slice(0, 300) }, '*');
    } catch (e) {}
  }

  // spotify's code posts to itself with location.origin, which doesn't match inside srcdoc
  var post = window.postMessage;

  window.postMessage = function (message) {
    return post.call(window, message, '*');
  };

  function hardware(cap) {
    return /HW_SECURE/.test(cap.robustness || '');
  }

  function copy(obj) {
    var out = {};

    Object.keys(obj).forEach(function (k) {
      out[k] = obj[k];
    });

    return out;
  }

  function software(caps) {
    return (caps || []).filter(function (cap) {
      return !hardware(cap);
    });
  }

  // strip the hardware robustness spotify asks for first.
  // keep the video part: webos widevine refuses audio only configs with sessionTypes
  function softwareOnly(configs) {
    return configs
      .filter(function (c) {
        var video = c.videoCapabilities || [];

        return !video.length || software(video).length;
      })
      .map(function (c) {
        var out = copy(c);

        out.audioCapabilities = software(c.audioCapabilities);
        out.videoCapabilities = software(c.videoCapabilities);
        return out;
      })
      .filter(function (c) {
        return c.audioCapabilities.length;
      });
  }

  var request = navigator.requestMediaKeySystemAccess;

  if (request) {
    navigator.requestMediaKeySystemAccess = function (system, configs) {
      if (system !== 'com.widevine.alpha') return request.call(navigator, system, configs);

      return request.call(navigator, system, softwareOnly(configs)).then(
        function (access) {
          var conf = access.getConfiguration();

          var robust = (conf.audioCapabilities || []).map(function (c) {
            return c.robustness || 'none';
          });

          log('drm config', conf.label || '?', 'audio ' + robust.join(','));
          return access;
        },
        function (e) {
          log('drm access fail', e);
          throw e;
        }
      );
    };
  }

  function watch(proto, name, label) {
    var original = proto && proto[name];

    if (!original) return;

    proto[name] = function () {
      var result = original.apply(this, arguments);

      if (result && result.then) {
        result.then(null, function (e) {
          log('drm ' + label + ' fail', e);
        });
      }

      return result;
    };
  }

  if (window.MediaKeySession) {
    watch(MediaKeySession.prototype, 'generateRequest', 'request');
    watch(MediaKeySession.prototype, 'update', 'license update');
  }

  if (window.MediaKeySystemAccess) {
    watch(MediaKeySystemAccess.prototype, 'createMediaKeys', 'media keys');
  }

  if (window.MediaKeys) {
    watch(MediaKeys.prototype, 'setServerCertificate', 'cert set');

    var createSession = MediaKeys.prototype.createSession;

    MediaKeys.prototype.createSession = function () {
      var session = createSession.apply(this, arguments);

      session.addEventListener('keystatuseschange', function () {
        var statuses = [];

        session.keyStatuses.forEach(function (status) {
          statuses.push(status);
        });

        log('drm keys', statuses.join(',') || 'none');
      });

      return session;
    };
  }

  var setMediaKeys = window.HTMLMediaElement && HTMLMediaElement.prototype.setMediaKeys;

  if (setMediaKeys) {
    HTMLMediaElement.prototype.setMediaKeys = function () {
      var el = this;

      if (!el.tunedeckWatched) {
        el.tunedeckWatched = true;

        el.addEventListener('error', function () {
          var err = el.error || {};

          log('media error', err.code, err.message || '');
        });

        el.addEventListener('waitingforkey', function () {
          log('media waiting for key at', Math.round(el.currentTime) + 's');
        });
      }

      return setMediaKeys.apply(el, arguments);
    };
  }

  function drmUrl(url) {
    return /license|certificate/.test(String(url));
  }

  var fetchOriginal = window.fetch;

  if (fetchOriginal) {
    window.fetch = function (input) {
      var url = typeof input === 'string' ? input : input && input.url;
      var result = fetchOriginal.apply(window, arguments);

      if (drmUrl(url)) {
        result.then(
          function (r) {
            log('drm http', r.status, String(url).split('?')[0].split('/').slice(-3).join('/'));
          },
          function (e) {
            log('drm http fail', e);
          }
        );
      }

      return result;
    };
  }

  var open = XMLHttpRequest.prototype.open;

  XMLHttpRequest.prototype.open = function (method, url) {
    var xhr = this;

    if (drmUrl(url)) {
      xhr.addEventListener('loadend', function () {
        log('drm http', xhr.status, String(url).split('?')[0].split('/').slice(-3).join('/'));
      });
    }

    return open.apply(xhr, arguments);
  };

  ['warn', 'error'].forEach(function (level) {
    var original = console[level];

    console[level] = function () {
      log.apply(null, [level].concat([].slice.call(arguments)));
      return original.apply(console, arguments);
    };
  });

  log('own frame loaded');
})();
