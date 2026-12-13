var SpotifyApi = (function () {
  var access = null,
    exp = 0,
    pendingRefresh = null,
    loginId = 0;

  function auth() {
    return Store.get('spotify', null);
  }

  function fail(msg, code) {
    var e = new Error(msg);

    e.code = code;
    return e;
  }

  function b64url(bytes) {
    var s = '';

    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomBytes(n) {
    var a = new Uint8Array(n);

    crypto.getRandomValues(a);
    return a;
  }

  function form(o) {
    return Object.keys(o)
      .map(function (k) {
        return k + '=' + encodeURIComponent(o[k]);
      })
      .join('&');
  }

  function tokenRequest(body) {
    return fetch(CFG.spotifyAuth + '/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form(body)
    }).then(
      function (r) {
        return r.json().then(function (j) {
          return { ok: r.ok, j: j };
        });
      },
      function () {
        throw fail('Cannot reach Spotify', 'network');
      }
    );
  }

  function clientId() {
    var a = auth();

    return (a && a.clientId) || Store.get('clientId', null);
  }

  function startLogin(onDone, onProgress) {
    var progress = onProgress || function () {};

    stopLogin();

    var me = ++loginId,
      verifier,
      cid,
      info;

    function live() {
      return me === loginId;
    }

    function finish(err) {
      if (!live()) return;
      stopLogin();
      onDone(err);
    }

    function register() {
      cid = Store.get('clientId', null);
      verifier = b64url(randomBytes(48));

      var state = b64url(randomBytes(16)),
        challenge = b64url(sha256(new TextEncoder().encode(verifier)));

      var url = cid
        ? CFG.spotifyAuth +
          '/authorize?' +
          form({
            client_id: cid,
            response_type: 'code',
            redirect_uri: info.callback,
            scope: CFG.spotifyScopes,
            state: state,
            code_challenge_method: 'S256',
            code_challenge: challenge
          })
        : null;

      return Helper.call('login', {
        url: url,
        state: state,
        clientId: cid,
        oldCallback: cid ? lastCallback(cid) : null
      });
    }

    function onEvent(ev) {
      if (!live()) return;

      if (ev.event === 'closed')
        return finish(fail(ev.reason || 'The phone connection closed. Start again.', 'helper'));

      if (ev.event === 'phone') return progress(ev.step);

      if (ev.event === 'clientId') {
        Store.set('clientId', ev.clientId);
        Log.add('own key received');
        progress('key');

        return register().catch(function (e) {
          finish(e);
        });
      }

      if (ev.event !== 'login') return;

      if (ev.error)
        return finish(
          fail(ev.error === 'access_denied' ? 'Login was cancelled' : 'Spotify said: ' + ev.error)
        );

      var c = cid,
        v = verifier;

      stopLogin();

      tokenRequest({
        grant_type: 'authorization_code',
        code: ev.code,
        redirect_uri: info.callback,
        client_id: c,
        code_verifier: v
      })
        .then(function (res) {
          if (!res.ok) throw fail(res.j.error_description || res.j.error || 'Login failed');
          save(res.j, { clientId: c });
          rememberCallback(c, info.callback);
          onDone(null);
        })
        .catch(onDone);
    }

    return Helper.open('signin', onEvent)
      .then(function (i) {
        info = i;
        if (!live()) throw fail('cancelled');
        return register();
      })
      .then(
        function () {
          var old = cid && lastCallback(cid);

          return {
            phoneUrl: info.phoneUrl,
            callback: info.callback,
            moved: old && old !== info.callback ? old : null
          };
        },
        function (e) {
          if (live()) stopLogin();
          throw e;
        }
      );
  }

  function stopLogin() {
    loginId++;
    Helper.close('signin');
  }

  function lastCallback(cid) {
    return (Store.gget('callbacks', {}) || {})[cid] || null;
  }

  function rememberCallback(cid, cb) {
    var m = Store.gget('callbacks', {}) || {};

    m[cid] = cb;
    Store.gset('callbacks', m);
  }

  function save(j, old) {
    access = j.access_token;
    exp = Date.now() + ((j.expires_in || 3600) - 60) * 1000;

    Store.set('spotify', {
      refresh_token: j.refresh_token || (old && old.refresh_token),
      linkedAt: (old && old.linkedAt) || Date.now(),
      clientId: (old && old.clientId) || clientId()
    });
  }

  function refresh() {
    if (pendingRefresh) return pendingRefresh;

    var cur = auth();

    if (!cur) return Promise.reject(fail('Spotify is not connected', 'login'));

    pendingRefresh = tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: cur.refresh_token,
      client_id: cur.clientId || clientId()
    }).then(
      function (r) {
        pendingRefresh = null;

        if (!r.ok) {
          if (r.j.error === 'invalid_grant') {
            Store.set('spotify', null);
            throw fail('Your Spotify link expired. Connect Spotify again in Settings.', 'login');
          }

          throw fail(r.j.error_description || r.j.error || 'Token refresh failed', 'auth');
        }

        save(r.j, cur);
        return access;
      },
      function (e) {
        pendingRefresh = null;
        throw e;
      }
    );

    return pendingRefresh;
  }

  var EARLY = 5 * 60 * 1000;

  function refreshEarly() {
    if (access && exp - Date.now() < EARLY) refresh().catch(function () {});
  }

  setInterval(refreshEarly, 60000);

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshEarly();
  });

  function token() {
    if (!access || Date.now() >= exp) return refresh();

    refreshEarly();
    return Promise.resolve(access);
  }

  function wait(ms) {
    return new Promise(function (res) {
      setTimeout(res, ms);
    });
  }

  function get(path, attempt) {
    return call('GET', path, null, attempt);
  }

  var coolUntil = 0,
    line = Promise.resolve();

  function slowDown() {
    return fail(
      'Spotify asked TuneDeck to slow down. Try again in ' +
        Math.ceil((coolUntil - Date.now()) / 1000) +
        ' s.',
      429
    );
  }

  function call(method, path, body, attempt) {
    attempt = attempt || 0;

    var cool = coolUntil - Date.now();

    if (cool > 30000) return Promise.reject(slowDown());

    if (cool > 0) {
      line = line.then(function () {
        return wait(Math.max(0, coolUntil - Date.now()) + 300);
      });

      return line.then(function () {
        return call(method, path, body, attempt);
      });
    }

    return token()
      .then(function (t) {
        var opts = { method: method, headers: { Authorization: 'Bearer ' + t } };

        if (body !== null && body !== undefined) {
          opts.headers['Content-Type'] = 'application/json';
          opts.body = JSON.stringify(body);
        }

        return fetch(path.indexOf('https://') === 0 ? path : CFG.spotifyApi + path, opts);
      })
      .then(function (r) {
        if (r.status === 204 || r.status === 202) return null;

        if (r.ok)
          return r.text().then(function (t) {
            if (!t) return null;

            try {
              return JSON.parse(t);
            } catch (e) {
              return t;
            }
          });

        if (r.status === 401 && attempt < 1) {
          access = null;
          return call(method, path, body, attempt + 1);
        }

        if (r.status >= 500 && method === 'GET' && attempt < 2)
          return wait(700 * (attempt + 1)).then(function () {
            return call(method, path, body, attempt + 1);
          });

        if (r.status === 429) {
          var ra = parseInt(r.headers.get('Retry-After'), 10),
            ms = ra > 0 ? ra * 1000 : 2000 * Math.pow(2, attempt);

          coolUntil = Math.max(coolUntil, Date.now() + ms);
          Log.add('429, waiting', Math.round(ms / 1000) + ' s', path.split('?')[0]);
          if (ms > 30000 || attempt >= 2) throw slowDown();
          return call(method, path, body, attempt + 1);
        }

        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (j) {
            var msg = (j.error && j.error.message) || 'Spotify error ' + r.status;

            if (
              r.status === 403 &&
              /not registered|user may not be registered|developer/i.test(msg)
            )
              msg =
                'This Spotify account isn’t on the app’s allowed users list (Spotify developer dashboard, Users and Access).';

            throw fail(msg, r.status);
          });
      });
  }

  function getAll(path, cap) {
    var out = [];

    function page(p) {
      return get(p).then(function (j) {
        out = out.concat(j.items || []);
        return j.next && out.length < (cap || 5000) ? page(j.next) : out;
      });
    }

    return page(path);
  }

  var meP = null;

  function me() {
    if (!meP)
      meP = get('/me').then(
        function (m) {
          var u = {
            id: m.id,
            account: m.account_id || m.id,
            name: m.display_name || m.id,
            avatar: m.images && m.images.length ? m.images[m.images.length - 1].url : ''
          };

          Store.set('spotifyMe', u);
          return u;
        },
        function (e) {
          meP = null;
          throw e;
        }
      );

    return meP;
  }

  return {
    linked: function () {
      return !!auth();
    },
    linkedAt: function () {
      var a = auth();

      return a && a.linkedAt;
    },
    token: token,
    call: call,
    me: me,
    clientId: clientId,
    forgetKey: function () {
      Store.set('clientId', null);
    },
    cachedMe: function () {
      return Store.get('spotifyMe', null);
    },
    unlink: function () {
      Store.set('spotify', null);
      Store.set('spotifyMe', null);
      access = null;
      meP = null;
    },
    startLogin: startLogin,
    stopLogin: stopLogin,
    get: get,
    getAll: getAll
  };
})();
