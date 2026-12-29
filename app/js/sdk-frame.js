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

  function copy(obj) {
    var out = {};

    Object.keys(obj).forEach(function (k) {
      out[k] = obj[k];
    });

    return out;
  }

  var request = navigator.requestMediaKeySystemAccess;

  if (request) {
    navigator.requestMediaKeySystemAccess = function (system, configs) {
      if (system !== 'com.widevine.alpha') return request.call(navigator, system, configs);

      return request.call(navigator, system, configs).then(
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

  // without AbortSignal.timeout (chrome < 103) spotify makes its own signal object,
  // and chrome 66-102 fetch throws on it. hand fetch a real one instead
  function realSignal(signal) {
    if (!signal || !window.AbortController || signal instanceof AbortSignal) return signal;

    var controller = new AbortController();

    if (signal.aborted) controller.abort();
    else {
      signal.addEventListener('abort', function () {
        controller.abort();
      });
    }

    return controller.signal;
  }

  if (fetchOriginal) {
    window.fetch = function (input, options) {
      var url = typeof input === 'string' ? input : input && input.url;

      if (options && options.signal) {
        options = copy(options);
        options.signal = realSignal(options.signal);
      }

      var result = fetchOriginal.call(window, input, options);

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

  function tvVolume() {
    try {
      return !!parent.tunedeckTvVolume;
    } catch (e) {
      return false;
    }
  }

  // spotify puts its volume on the media element. keep it at full and let the tv do the volume
  var volume = window.HTMLMediaElement && Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume');

  if (volume && volume.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'volume', {
      configurable: true,
      get: function () {
        if (tvVolume() && this.tunedeckVolume != null) return this.tunedeckVolume;
        return volume.get.call(this);
      },
      set: function (v) {
        if (!tvVolume()) {
          this.tunedeckVolume = null;
          volume.set.call(this, v);
          return;
        }

        var el = this;

        el.tunedeckVolume = v;
        volume.set.call(el, 1);

        // the real volume didn't change, but spotify only reports a new volume on volumechange
        setTimeout(function () {
          el.dispatchEvent(new Event('volumechange'));
        }, 0);

        try {
          parent.postMessage({ tunedeck: 'volume' }, '*');
        } catch (e) {}
      }
    });
  }

  // the position spotify reports is off by a different amount for every song, the audio isn't.
  // its clock moves in steps and is exact at each one, so the furthest reading is the right one
  var sounding = null,
    lastSent = null;

  function clockWanted() {
    try {
      return !!parent.tunedeckClock;
    } catch (e) {
      return false;
    }
  }

  function readClock() {
    if (!clockWanted() || !sounding || sounding.paused) return setTimeout(readClock, 500);

    var el = sounding,
      best = null,
      last = null,
      steps = 0,
      end = Date.now() + 600;

    function look() {
      var now = Date.now(),
        at = el.currentTime * 1000,
        ahead = at - now;

      // jumped to another part or another song
      if (best !== null && Math.abs(ahead - best) > 1000) {
        best = null;
        steps = 0;
        end = now + 600;
      }

      if (at !== last) {
        if (last !== null) steps++;
        last = at;
        best = best === null ? ahead : Math.max(best, ahead);
      }

      if (now < end) return setTimeout(look, 10);

      var steady = lastSent !== null && best !== null && Math.abs(best - lastSent) < 40;

      if (steps > 1 && !el.paused) {
        lastSent = best;

        try {
          parent.postMessage({ tunedeck: 'clock', ahead: best }, '*');
        } catch (e) {}
      }

      setTimeout(readClock, steady ? 2000 : 0);
    }

    look();
  }

  var startPlaying = window.HTMLMediaElement && HTMLMediaElement.prototype.play;

  if (startPlaying) {
    var quiet = false,
      silenced = [];

    HTMLMediaElement.prototype.play = function () {
      sounding = this;
      if (quiet) silence(this);

      return startPlaying.apply(this, arguments);
    };

    function silence(el) {
      if (silenced.indexOf(el) < 0) silenced.push(el);
      el.muted = true;
    }

    try {
      parent.tunedeckQuiet = function (on) {
        quiet = on;

        if (on) {
          if (sounding) silence(sounding);
          return;
        }

        silenced.forEach(function (el) {
          el.muted = false;
        });

        silenced = [];
      };
    } catch (e) {}

    readClock();
  }

  ['warn', 'error'].forEach(function (level) {
    var original = console[level];

    console[level] = function () {
      log.apply(null, [level].concat([].slice.call(arguments)));
      return original.apply(console, arguments);
    };
  });

  log('own frame loaded');
})();
