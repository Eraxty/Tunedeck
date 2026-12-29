var Playback = (function () {
  var listeners = {},
    context = null;

  var state = {
    track: null,
    paused: true,
    shuffle: false,
    repeat: 'off',
    buffering: false,
    engine: null
  };

  function on(type, fn) {
    (listeners[type] = listeners[type] || []).push(fn);
  }

  function emit(type, data) {
    (listeners[type] || []).forEach(function (fn) {
      try {
        fn(data);
      } catch (e) {
        console.error(e);
        Log.add('listener', type, e.message);
      }
    });
  }

  function setTrack(t) {
    var changed = (t && t.uri) !== (state.track && state.track.uri);

    state.track = t;

    if (changed) {
      sp.clock = null;

      if (t && isSp()) {
        notComing([t]);
        forget(t.uri);
        keepOrder(t);
      }

      emit('track', t);
      if (t) emit('played', { track: t, context: context });
      if (isSp()) rememberSp();
    }
  }

  // songs we put in spotify's own queue, they only leave it by being played
  function added(list) {
    if (list) Store.set('spAdded', list.slice(-50));
    return Store.get('spAdded', []) || [];
  }

  function forget(uri) {
    var list = added(),
      at = list.indexOf(uri);

    if (at < 0) return;

    list.splice(at, 1);
    added(list);
  }

  function rememberSp() {
    if (!state.track) return;
    if (hold) return Store.set('spQueue', [state.track].concat(hold.order).slice(0, 60));

    var list = Store.get('spQueue', []) || [];

    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].uri === state.track.uri) {
        // the list we already know reaches further than the few songs the sdk hands us
        if (list.length - i > sp.next.length + 1) return Store.set('spQueue', list.slice(i));
        break;
      }
    }

    Store.set('spQueue', [state.track].concat(sp.next));
  }

  var sp = {
    player: null,
    device: null,
    ready: null,
    status: 'off',
    error: '',
    pos: 0,
    at: 0,
    dur: 0,
    next: [],
    prev: [],
    ctx: null,
    // how far the audio is ahead of Date.now()
    clock: null
  };

  function spTrack(t) {
    if (!t) return null;

    var imgs = (t.album && t.album.images) || [],
      big = imgs[0] ? imgs[0].url : '',
      small = imgs.length ? imgs[imgs.length - 1].url : big;

    imgs.forEach(function (i) {
      if (i.height && i.height <= 320 && i.height >= 200) small = i.url;
    });

    var aid = t.artists && t.artists[0] && t.artists[0].uri ? t.artists[0].uri.split(':')[2] : null;

    if (t.type === 'episode' || /^spotify:episode:/.test(t.uri))
      return {
        uri: t.uri,
        id: t.id,
        name: t.name,
        episode: true,
        artist_names: [t.album ? t.album.name : ''],
        artist_id: null,
        show_id: t.album && t.album.uri ? t.album.uri.split(':')[2] : null,
        show_name: t.album ? t.album.name : '',
        album_name: t.album ? t.album.name : '',
        album_id: null,
        album_cover_url: big,
        cover_big: big,
        cover_small: small,
        duration: t.duration_ms || 0,
        src: { source: 'spotify' }
      };

    return {
      uri: t.uri,
      id: t.id,
      name: t.name,
      artist_names: (t.artists || []).map(function (a) {
        return a.name;
      }),
      artist_id: aid,
      album_name: t.album ? t.album.name : '',
      album_id: t.album && t.album.uri ? t.album.uri.split(':')[2] : null,
      album_cover_url: big,
      cover_big: big,
      cover_small: small,
      duration: t.duration_ms || 0,
      src: { source: 'spotify' }
    };
  }

  // issue #1: spotify's frame breaks its license fetch on chrome 66-102, see sdk-frame.js
  var FRAME_KEY = 'td:sdkFrame',
    REPLAY_KEY = 'td:sdkReplay',
    makeElement = document.createElement,
    ownFrame = false,
    earlyErrors = 0;

  // srcdoc keeps this page's origin, a file:// frame can get a unique one and lose drm
  var FRAME_HTML =
    '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body>' +
    '<script src="js/sdk-frame.js"></script>' +
    '<script src="https://sdk.scdn.co/embedded/index.js"></script>' +
    '</body></html>';

  function readKey(key) {
    try {
      return localStorage.getItem(key) || '';
    } catch (e) {
      return '';
    }
  }

  function writeKey(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (e) {}
  }

  function useOwnFrame() {
    ownFrame = true;

    document.createElement = function (tag) {
      var el = makeElement.apply(document, arguments);

      if (String(tag).toLowerCase() !== 'iframe') return el;

      var frameWindow = Object.getOwnPropertyDescriptor(
        HTMLIFrameElement.prototype,
        'contentWindow'
      ).get;

      Object.defineProperty(el, 'src', {
        configurable: true,
        get: function () {
          return el.getAttribute('src') || '';
        },
        set: function (url) {
          if (/sdk\.scdn\.co\/embedded\//.test(url)) el.setAttribute('srcdoc', FRAME_HTML);
          else el.setAttribute('src', url);
        }
      });

      Object.defineProperty(el, 'allow', {
        configurable: true,
        get: function () {
          return el.getAttribute('allow') || '';
        },
        set: function () {
          el.setAttribute('allow', 'encrypted-media *; autoplay *');
        }
      });

      // the sdk posts with spotify's origin as the target, which our frame doesn't have
      Object.defineProperty(el, 'contentWindow', {
        configurable: true,
        get: function () {
          return {
            postMessage: function (message) {
              frameWindow.call(el).postMessage(message, '*');
            }
          };
        }
      });

      return el;
    };
  }

  window.addEventListener('message', function (e) {
    if (!e.data) return;

    if (e.data.tunedeck === 'frame') Log.add('frame', e.data.line);
    else if (e.data.tunedeck === 'volume') frameVolume();
    else if (e.data.tunedeck === 'clock') setClock(e.data.ahead);
  });

  function switchFrame(key) {
    Log.add(
      'sdk frame',
      'early error, switching to ' + (key === 'own' ? 'own frame' : 'spotify frame')
    );
    writeKey(FRAME_KEY, key);
    writeKey(REPLAY_KEY, '1');

    emit('error', {
      track: null,
      message: 'Spotify’s audio stopped on this TV. Restarting TuneDeck to try another way…'
    });

    if (sp.player) sp.player.pause();
    save();

    setTimeout(function () {
      location.reload();
    }, 2500);
  }

  function needsOwnFrame() {
    return !!window.AbortController && !(window.AbortSignal && AbortSignal.timeout);
  }

  function frameBroken() {
    if (!ownFrame) return;

    Log.add('sdk frame', 'own frame never started');
    writeKey(FRAME_KEY, 'tried');
  }

  // true when the error was handled here
  function earlyError(played) {
    if (played >= 5000) return false;

    earlyErrors++;

    if (!ownFrame && !readKey(FRAME_KEY)) {
      switchFrame('own');
      return true;
    }

    // own frame was only there for tv volume, go back to spotify's
    if (ownFrame && earlyErrors >= 2 && !needsOwnFrame() && readKey(FRAME_KEY) !== 'own') {
      switchFrame('tried');
      return true;
    }

    if (ownFrame && earlyErrors >= 2 && readKey(FRAME_KEY) !== 'tried') {
      Log.add('sdk frame', 'own frame failed too');
      writeKey(FRAME_KEY, 'tried');

      emit('error', {
        track: state.track,
        message:
          'This TV couldn’t unlock Spotify’s audio. Please post Settings > About > Diagnostics on GitHub'
      });

      return true;
    }

    return false;
  }

  function spInit() {
    if (sp.ready) return sp.ready;
    sp.status = 'loading';
    emit('engine', sp);

    sp.ready = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        frameBroken();
        fail('Spotify player didn’t start (timed out)');
      }, 25000);

      function fail(msg) {
        clearTimeout(timer);
        sp.status = 'error';
        sp.error = msg;
        Log.add('sdk fail', msg);
        emit('engine', sp);
        sp.ready = null;
        reject(new Error(msg));
      }

      window.onSpotifyWebPlaybackSDKReady = function () {
        document.createElement = makeElement;
        Log.add('sdk script ready', ownFrame ? 'own frame' : '');

        var p = new window.Spotify.Player({
          name: CFG.deviceName,
          volume: window.tunedeckTvVolume ? 0.5 : 0.8,
          getOAuthToken: function (cb) {
            SpotifyApi.token().then(cb, function (e) {
              Log.add('token fail', e.message);
            });
          }
        });

        sp.player = p;

        p.addListener('ready', function (d) {
          clearTimeout(timer);
          sp.device = d.device_id;
          sp.status = 'ready';
          Log.add('sdk ready', d.device_id);
          emit('engine', sp);
          resolve(d.device_id);
          tvStart();
        });

        p.addListener('not_ready', function (d) {
          Log.add('sdk not_ready', d.device_id);
          sp.status = 'loading';
          emit('engine', sp);
        });

        p.addListener('initialization_error', function (e) {
          frameBroken();
          fail('This TV’s browser can’t run Spotify playback: ' + e.message);
        });

        p.addListener('authentication_error', function (e) {
          fail('Spotify sign-in problem: ' + e.message);
        });

        p.addListener('account_error', function (e) {
          fail('Spotify playback needs Premium: ' + e.message);
        });

        p.addListener('playback_error', function (e) {
          var played = sp.at ? sp.pos + (state.paused ? 0 : Date.now() - sp.at) : 0;

          Log.add(
            'playback_error',
            e.message,
            'at ' + Math.round(played / 1000) + 's',
            state.track ? state.track.uri : ''
          );

          if (earlyError(played)) return;

          emit('error', {
            track: state.track,
            message: 'Spotify couldn’t play this: ' + e.message
          });
        });

        p.addListener('autoplay_failed', function () {
          Log.add('autoplay_failed');
        });

        p.addListener('player_state_changed', spState);

        p.connect().then(function (ok) {
          Log.add('sdk connect', ok);
          if (!ok) fail('Spotify player couldn’t connect');
        });
      };

      var s = document.createElement('script');

      s.src = 'https://sdk.scdn.co/spotify-player.js';

      var frameKey = readKey(FRAME_KEY);

      if (needsOwnFrame() || frameKey === 'own' || (tvVolumeOn() && frameKey !== 'tried'))
        useOwnFrame();

      window.tunedeckTvVolume = ownFrame && tvVolumeOn();

      s.onerror = function () {
        document.createElement = makeElement;
        fail('Couldn’t load Spotify’s player. Is the TV online?');
      };

      document.head.appendChild(s);
    });

    return sp.ready;
  }

  // spotify only says it stopped, so work out whether that was the end of the last song
  var endsAt = 0,
    nextAt = 0,
    endTimer = 0;

  function spEnded(s) {
    var now = Date.now(),
      left = s.duration - s.position,
      last = isLast();

    if (!s.paused) {
      endsAt = now + left;
      return false;
    }

    var skipped = now - nextAt < 5000,
      ranOut = endsAt && now > endsAt - 2500 && now < endsAt + 15000;

    if (!skipped && !ranOut) {
      endsAt = 0;
      return false;
    }

    return last && (s.position < 500 || left < 500);
  }

  // it can look stopped for a moment between songs, and it goes back to the
  // first song after a playlist, so hold on to the last one until we are sure
  function spStopped(s) {
    clearTimeout(endTimer);
    sp.pos = 0;
    sp.at = Date.now();
    state.paused = true;
    emit('state', state);

    endTimer = setTimeout(function () {
      endTimer = 0;
      endsAt = 0;
      nextAt = 0;
      added([]);
      if (!done()) spApply(s);
    }, 1000);
  }

  function spState(s) {
    if (s && hop && !hopped(s)) return;

    if (!s) {
      Log.add('state null (playback moved to another device)');
      state.paused = true;
      emit('state', state);
      return;
    }

    if (spEnded(s)) return spStopped(s);

    clearTimeout(endTimer);
    endTimer = 0;
    spApply(s);
  }

  // a busy tv hears from spotify late, and the song has moved on by then
  function ageOf(s) {
    var age = s.timestamp ? Date.now() - s.timestamp : 0;

    return age > 0 && age < 1000 ? age : 0;
  }

  function spApply(s) {
    pending = null;
    state.engine = 'spotify';
    sp.pos = s.position;
    sp.at = Date.now() - ageOf(s);
    sp.dur = s.duration;
    sp.ctx = s.context && s.context.uri;
    sp.next = (s.track_window.next_tracks || []).map(spTrack);
    sp.prev = (s.track_window.previous_tracks || []).map(spTrack);
    if (s.paused || state.paused) sp.clock = null;
    state.paused = s.paused;
    state.buffering = !!s.loading;
    state.shuffle = s.shuffle;
    state.repeat = ['off', 'all', 'track'][s.repeat_mode] || 'off';
    setTrack(spTrack(s.track_window.current_track));
    arrived(sp.next);
    if (quietFor && alike(state.track, quietFor)) hush(null);
    emit('state', state);
    emit('queue');
    watchEnd();
  }

  function spDev(path) {
    return path + (path.indexOf('?') < 0 ? '?' : '&') + 'device_id=' + sp.device;
  }

  function spPlay(body, quiet, retried) {
    endHop();
    hush(null);
    letGo();
    clearTimeout(endTimer);
    endsAt = 0;
    nextAt = 0;

    if (body.uris) lastUris = body.uris;
    else if (body.context_uri) lastUris = null;

    return spInit()
      .then(function () {
        if (sp.player.activateElement) sp.player.activateElement();
        return SpotifyApi.call('PUT', spDev('/me/player/play'), body);
      })
      .catch(function (e) {
        Log.add('play fail', e.message, e.code);

        // device can drop off after the tv sleeps, reconnect and retry once
        if (e.code === 404 && sp.player && !/context|offset/i.test(e.message)) {
          sp.ready = null;
          sp.player.disconnect();
          sp.player = null;
          return spPlay(body, quiet, retried);
        }

        if (e.code >= 500 && !retried) {
          return new Promise(function (r) {
            setTimeout(r, 1500);
          }).then(function () {
            if (state.track && !state.paused && wanted(body, state.track)) return;
            return spPlay(body, quiet, true);
          });
        }

        if (quiet) throw e;
        emit('error', { track: null, message: e.message });
      });
  }

  function wanted(body, t) {
    if (body.offset && body.offset.uri) return body.offset.uri === t.uri;
    if (body.uris) return body.uris[(body.offset && body.offset.position) || 0] === t.uri;
    return !!body.context_uri && sp.ctx === body.context_uri;
  }

  // a song we added has to be reached by skipping, started any other way it plays again later
  var hop = null,
    MOST_HOPS = 50;

  function endHop() {
    if (hop) clearTimeout(hop.timer);
    hop = null;
  }

  var quietFor = null,
    quietTimer = 0;

  // no sound until this song is on, so nothing is heard of the ones it passes
  function hush(t) {
    var was = quietFor;

    clearTimeout(quietTimer);
    quietFor = t || null;
    if (t) quietTimer = setTimeout(hush, 8000, null);
    if (!was === !t) return;

    if (ownFrame && window.tunedeckQuiet) window.tunedeckQuiet(!!t);
    else if (sp.player) sp.player.setVolume(t ? 0.0001 : Math.max(0.0001, baseVol));
  }

  function step() {
    clearTimeout(hop.timer);
    if (hop.left-- <= 0) return hop.giveUp();

    hop.taken++;
    hop.timer = setTimeout(hop.giveUp, 4000);
    sp.player.nextTrack();
  }

  function hopTo(i, list, instead) {
    function giveUp() {
      Log.add('queue skip', 'never reached the song');
      spPlay(instead || urisFrom(i, list));
      hush(list[i]);
    }

    hush(list[i]);

    // one skip is still on its way
    if (hop) {
      hop.to = list[i];
      hop.left = i - hop.taken;
      hop.giveUp = giveUp;
      if (hop.left < 0) giveUp();
      return;
    }

    hop = {
      to: list[i],
      at: state.track.uri,
      left: i,
      taken: 0,
      timer: 0,
      giveUp: giveUp
    };

    step();
  }

  // true once the picked song is on
  function hopped(s) {
    var t = s.track_window.current_track;

    if (!t || t.uri === hop.at) return false;

    if (t.uri === hop.to.uri || t.name === hop.to.name) {
      forget(hop.to.uri);
      endHop();
      if (s.paused) sp.player.resume();
      return true;
    }

    hop.at = t.uri;
    forget(t.uri);
    step();
    return false;
  }

  function weAdded(i, list) {
    var uri = list[i].uri;

    if (i > MOST_HOPS || added().indexOf(uri) < 0) return false;

    for (var k = 1; k < i; k++) {
      if (list[k].uri === uri) return false;
    }

    return true;
  }

  function urisFrom(i, list) {
    return {
      uris: list.slice(i, i + 100).map(function (x) {
        return x.uri;
      })
    };
  }

  // spotify can't reorder its queue or take songs out, and sending it a new list reloads the
  // song that is on. so the order you made is kept here, and spotify gets the right song next
  //   order: what should play after this song
  //   real: what spotify would play
  var hold = null,
    seenQueue = null,
    // added songs that spotify's player doesn't have yet, it takes a few seconds
    coming = [],
    ARRIVE = 8000,
    skipping = false,
    SETTLE = 1500,
    // how many songs spotify tells us about
    SHOWN = 20,
    // how early the switch starts when spotify would play something else
    EARLY = 500;

  function alike(a, b) {
    if (!a || !b) return false;
    if (a.uri === b.uri) return true;
    return a.name === b.name && (a.artist_names || [])[0] === (b.artist_names || [])[0];
  }

  function placeOf(t, list) {
    for (var i = 0; i < list.length; i++) {
      if (alike(list[i], t)) return i;
    }

    return -1;
  }

  function letGo() {
    if (!hold) return;

    clearTimeout(hold.settling);
    clearTimeout(hold.ending);
    hold = null;
  }

  function holdOrder(order) {
    if (!hold) {
      var fresh = seenQueue && alike(seenQueue.track, state.track);

      hold = {
        order: [],
        real: fresh ? seenQueue.list.slice() : withComing(sp.next),
        whole: fresh,
        look: !fresh,
        tries: 0,
        back: null,
        passing: false,
        job: null,
        settling: 0,
        ending: 0
      };
    }

    hold.order = order;
    rememberSp();
    emit('queue');
    settleSoon(SETTLE);
  }

  function settleSoon(ms) {
    if (!hold) return;

    clearTimeout(hold.settling);
    hold.settling = setTimeout(settle, ms);
  }

  function isComing(t) {
    coming = coming.filter(function (c) {
      return c.by > Date.now();
    });

    return coming.some(function (c) {
      return alike(c.t, t);
    });
  }

  function notComing(list) {
    coming = coming.filter(function (c) {
      return placeOf(c.t, list) < 0;
    });
  }

  // what spotify has next when only the first few added songs got there
  function withFirst(count) {
    var real = hold.real.slice();

    coming.slice(count).forEach(function (c) {
      var at = real.indexOf(c.t);

      if (at >= 0) real.splice(at, 1);
    });

    return real;
  }

  // the same song can be next in the playlist too, so compare more than the song itself
  function arrived(next) {
    if (!hold) return notComing(next.slice(0, addedFirst(next)));

    var seen = next.slice(0, addedFirst(hold.real) + 2);

    for (var n = 0; n <= coming.length; n++) {
      var real = withFirst(n);

      var fits = seen.every(function (t, i) {
        return i >= real.length || alike(t, real[i]);
      });

      if (fits) {
        coming = coming.slice(n);
        return;
      }
    }
  }

  function withComing(list) {
    arrived(list);
    list = list.slice();

    coming.forEach(function (c) {
      if (isComing(c.t)) list.splice(addedFirst(list), 0, c.t);
    });

    return list;
  }

  // the player only shows its next two songs, the web api shows more
  function lookFurther() {
    if (!coming.length) return Promise.resolve();

    return SpotifyApi.get('/me/player/queue').then(
      function (j) {
        var list = ((j && j.queue) || [])
          .map(function (t) {
            return Cat.track(t);
          })
          .filter(Boolean);

        arrived(list);
      },
      function () {}
    );
  }

  function whenHere(t) {
    var end = Date.now() + 5000,
      looks = 0;

    return new Promise(function (done) {
      function look() {
        if (!isComing(t) || Date.now() > end) return done();
        if (looks++ % 10 === 0 && addedFirst(sp.next) > 1) lookFurther();

        setTimeout(look, 100);
      }

      look();
    });
  }

  function loading(on) {
    state.buffering = on;
    emit('state', state);
  }

  // songs added by hand play first, and they can only be skipped
  function addedFirst(list) {
    var left = added(),
      n = 0;

    while (n < list.length && left.indexOf(list[n].uri) >= 0) {
      left.splice(left.indexOf(list[n].uri), 1);
      n++;
    }

    return n;
  }

  // how many of spotify's songs are in the way of the one we want, or -1 if we still need them
  function inTheWay() {
    var real = hold.real,
      byHand = addedFirst(real);

    for (var i = 0; i < real.length; i++) {
      if (alike(real[i], hold.order[0])) return i;

      var needed = placeOf(real[i], hold.order) >= 0,
        again = placeOf(real[i], real.slice(i + 1)) >= 0;

      if (needed && !again && i >= byHand) return -1;
    }

    return -1;
  }

  // starts the same playlist further down
  function fromHere(t) {
    var uri = sp.ctx || (context && context.uri),
      at = lastUris ? lastUris.indexOf(t.uri) : -1;

    if (state.shuffle) return null;
    if (at >= 0) return { uris: lastUris, offset: { position: at } };

    if (uri && /^spotify:(album|playlist):|:collection$/.test(uri))
      return { context_uri: uri, offset: { uri: t.uri } };

    return null;
  }

  // a few songs can be skipped one by one, more than that takes a jump
  function fewInTheWay(n) {
    return n >= 0 && n <= addedFirst(hold.real) + 2;
  }

  function canReach(n) {
    return n >= 0 && (fewInTheWay(n) || !!fromHere(hold.order[0]));
  }

  // how far down the songs we knew about are now
  function shifted(old, real) {
    for (var by = 0; by < 6; by++) {
      var fits = old.every(function (t, i) {
        if (i + by >= real.length) return real.length >= SHOWN;
        return alike(t, real[i + by]);
      });

      if (fits) return by;
    }

    return -1;
  }

  function askSpotify(h) {
    return SpotifyApi.get('/me/player/queue').then(
      function (j) {
        var on = j && j.currently_playing ? Cat.track(j.currently_playing) : null;

        if (hold !== h) return;

        // spotify can take a moment to notice the new song
        if (!alike(on, state.track)) {
          if (h.tries++ < 2) settleSoon(2000);
          return;
        }

        var real = ((j && j.queue) || [])
          .map(function (t) {
            return Cat.track(t);
          })
          .filter(Boolean);

        // or to take it off the list
        if (alike(real[0], state.track) && !alike(h.real[0], state.track) && h.tries++ < 2) {
          settleSoon(1500);
          return;
        }

        real = withComing(real);

        // spotify only shows so many songs, so more of the playlist turns up as it plays,
        // and songs added from a phone turn up in front
        var front = h.whole ? shifted(h.real, real) : -1;

        if (front >= 0)
          h.order = real.slice(0, front).concat(h.order, real.slice(front + h.real.length));

        // added songs push the last ones out of view, but we have seen those
        if (front >= 0 && real.length >= SHOWN)
          real = real.concat(h.real.slice(Math.max(0, real.length - front)));

        h.real = real;
        h.whole = true;
        h.look = false;
        rememberSp();
        emit('queue');
      },
      function (e) {
        Log.add('queue look', e.message);
      }
    );
  }

  function toSpotify(t) {
    return SpotifyApi.call('POST', spDev('/me/player/queue?uri=' + encodeURIComponent(t.uri))).then(
      function () {
        var at = addedFirst(hold ? hold.real : sp.next);

        if (hold) hold.real.splice(at, 0, t);
        if (at > 1) setTimeout(lookFurther, 3000);
        coming.push({ t: t, by: Date.now() + ARRIVE });
        seenQueue = null;
        added(added().concat(t.uri));
      }
    );
  }

  function whenFree(h) {
    if (!h.job) return Promise.resolve();

    return h.job.then(function () {
      return whenFree(h);
    });
  }

  function addHeld(h, t) {
    return whenFree(h).then(function () {
      if (hold !== h) return toSpotify(t);

      var adding = toSpotify(t).then(function () {
        if (hold !== h) return;

        h.order.splice(addedFirst(h.order), 0, t);
        settleSoon(SETTLE);
      });

      function free() {
        h.job = null;
      }

      h.job = adding.then(free, free);
      return adding;
    });
  }

  // makes sure the song we want is the next one spotify has
  function settle() {
    var h = hold;

    if (!h) return Promise.resolve();

    clearTimeout(h.settling);
    if (h.job) return h.job.then(settle);

    // not while it is passing songs
    if (hop) {
      settleSoon(500);
      return Promise.resolve();
    }

    h.job = (h.look ? askSpotify(h) : Promise.resolve())
      .then(function () {
        var want = h.order[0];

        if (hold !== h || !want || alike(h.real[0], want)) return;

        // what is in front of it is not wanted now, so skip to it when this song ends
        if (canReach(inTheWay())) return;

        return toSpotify(want);
      })
      .catch(function (e) {
        Log.add('queue order', e.message);
      })
      .then(function () {
        h.job = null;
        if (hold === h) watchEnd();
      });

    return h.job;
  }

  // a new song is on, so move both lists along
  function keepOrder(t) {
    var h = hold;

    if (!h) return;

    clearTimeout(h.ending);

    var real = placeOf(t, h.real),
      at = placeOf(t, h.order),
      wrong = false;

    if (real >= 0) {
      // the ones still on their way come after this song
      var passed = h.real.splice(0, real + 1).slice(0, -1).filter(isComing);

      h.real = passed.concat(h.real);
    }

    // it only plays until the wanted song is there
    if (at > 0 && (skipping || h.passing || isComing(h.order[0]))) {
      hush(h.order[0]);
      wrong = true;
    } else if (at >= 0) h.order.splice(at, 1);
    else if (h.back) {
      h.order.unshift(h.back);
      h.whole = false;
    } else if (real < 0) return letGo();
    else wrong = true;

    if (wrong) setTimeout(skipOn, 0);

    var same =
      h.whole &&
      h.real.length === h.order.length &&
      h.real.every(function (x, i) {
        return alike(x, h.order[i]);
      });

    // spotify has the same list again, so it can carry on by itself
    if (same && !wrong && !coming.length) return letGo();

    h.back = null;
    h.passing = false;
    h.look = true;
    h.tries = 0;
    settleSoon(300);
  }

  // on to the next song in our order
  function skipOn() {
    if (!hold || skipping) return;
    if (!hold.order.length) return finish();

    var h = hold,
      from = state.track,
      want = h.order[0],
      ready = canReach(inTheWay()),
      wait = !ready || isComing(want);

    skipping = true;
    if (wait) loading(true);

    (ready ? Promise.resolve() : settle())
      .then(function () {
        return whenHere(want);
      })
      .then(function () {
        skipping = false;
        if (wait) loading(false);
        if (hold !== h || !sp.player || !h.order.length) return;

        // it got there by itself
        if (alike(state.track, want) && !alike(from, want)) return;
        if (!alike(h.order[0], want)) return skipOn();

        skipTo(h);
      });
  }

  function skipTo(h) {
    var n = inTheWay(),
      want = h.order[0],
      rest = urisFrom(0, h.order);

    clearTimeout(h.ending);

    // straight to it when only the playlist's own songs are in the way
    var direct = n > 0 && !addedFirst(h.real) && fromHere(want);

    if (fewInTheWay(n) && !direct) return hopTo(n + 1, [state.track].concat(h.real), rest);
    if (!canReach(n)) return spPlay(rest);

    spPlay(fromHere(want), true).catch(function () {
      spPlay(rest);
    });

    // only the place in the playlist changes, songs added by hand still wait after it
    h.real = [want].concat(h.real.slice(0, addedFirst(h.real)), h.real.slice(n + 1));
    hold = h;
  }

  // our order is done but spotify still has songs we took out or already played
  function finish() {
    if (done() || !sp.player) return;

    sp.player.pause();
    seek(0);
  }

  function watchEnd() {
    var h = hold;

    if (!h) return;

    clearTimeout(h.ending);
    if (state.paused || state.repeat === 'track') return;
    if (h.order.length ? alike(h.real[0], h.order[0]) : !h.real.length && !sp.next.length) return;

    h.ending = setTimeout(
      function () {
        if (hold !== h || state.paused) return;
        if (duration() - position() > EARLY + 300) return watchEnd();
        if (!h.order.length) return skipOn();

        // spotify moves on by itself, then it goes from there to the right one
        h.passing = true;
        hush(h.order[0]);
      },
      Math.max(0, duration() - position() - EARLY)
    );
  }

  function spJump(i, list, cold) {
    var t = list[i];

    if (!t) return;

    if (hold && !cold && i > 0) {
      var at = placeOf(t, hold.order);

      if (at >= 0) {
        hold.order = hold.order.slice(at);
        return skipOn();
      }
    }

    if (!cold && i > 0 && sp.player && state.track && weAdded(i, list)) return hopTo(i, list);

    var uri = sp.ctx || (context && context.uri),
      rest = urisFrom(i, list);

    if (uri && /^spotify:(album|playlist):|:collection$/.test(uri))
      return spPlay({ context_uri: uri, offset: { uri: t.uri } }, true).catch(function () {
        return spPlay(rest);
      });

    return spPlay(rest);
  }

  var els = [new Audio(), new Audio()],
    ai = 0,
    queue = [],
    orig = null,
    idx = -1,
    errors = 0,
    xf = null,
    startAt = 0;

  function au() {
    return els[ai];
  }

  // free songs added by hand, so the next one lands behind them and not in front
  var lined = [];

  function lineUp(list, t) {
    var at = list.indexOf(queue[idx]) + 1;

    while (at < list.length && lined.indexOf(list[at]) >= 0) at++;
    list.splice(at, 0, t);
  }

  els.forEach(function (a, n) {
    a.preload = 'auto';
    a.crossOrigin = 'anonymous';

    function mine() {
      return n === ai;
    }

    a.addEventListener('playing', function () {
      if (!mine()) return;
      errors = 0;
      state.paused = false;
      state.buffering = false;
      emit('state', state);
    });

    a.addEventListener('waiting', function () {
      if (!mine()) return;
      state.buffering = true;
      emit('state', state);
    });

    a.addEventListener('pause', function () {
      if (!mine() || xf) return;
      state.paused = true;
      emit('state', state);
    });

    a.addEventListener('ended', function () {
      // something else may have been started as this one stopped
      if (mine() && a.ended) auStep(1, true);
    });

    a.addEventListener('error', function () {
      if (!mine() || !a.getAttribute('src')) return;
      errors++;
      state.buffering = false;
      emit('error', {
        track: state.track,
        message: 'Could not play this track'
      });

      if (errors < 3 && queue.length > 1) auStep(1, true);
      else {
        state.paused = true;
        emit('state', state);
      }
    });
  });

  function stopEl(a) {
    a.pause();
    a.removeAttribute('src');
    a.load();
  }

  function endCrossfade() {
    if (xf) {
      stopEl(xf.old);
      xf = null;
    }
  }

  function auLoad() {
    endCrossfade();

    var t = queue[idx],
      a = au();

    state.engine = 'audius';
    setTrack(t || null);

    if (!t) {
      stopEl(a);
      state.paused = true;
      emit('state', state);
      return;
    }

    state.buffering = true;
    a.volume = baseVol;
    applied = baseVol;
    a.src = Sources.url(t.src);

    if (startAt > 0) {
      var at = startAt;

      startAt = 0;

      a.addEventListener('loadedmetadata', function once() {
        a.removeEventListener('loadedmetadata', once);
        if (at < a.duration - 3) a.currentTime = at;
      });
    }

    var p = a.play();

    if (p && p.catch) p.catch(function () {});
  }

  function shuffled(list, first) {
    var rest = list.filter(function (t) {
      return t !== first;
    });

    for (var i = rest.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)),
        x = rest[i];

      rest[i] = rest[j];
      rest[j] = x;
    }

    return [first].concat(rest);
  }

  function reorder(on) {
    var t = queue[idx];

    if (!t) return;

    if (on && !orig) {
      orig = queue;
      queue = shuffled(queue, t);
      idx = 0;
    } else if (!on && orig) {
      queue = orig;
      orig = null;
      idx = Math.max(0, queue.indexOf(t));
    }

    emit('queue');
  }

  function nextIndex(dir, auto) {
    if (!queue.length) return -1;

    var i = idx + dir;

    if (i >= queue.length) return state.repeat === 'all' || !auto ? 0 : -1;
    return i < 0 ? queue.length - 1 : i;
  }

  function auStep(dir, auto) {
    if (!queue.length) return;

    if (auto && state.repeat === 'track') {
      au().currentTime = 0;
      au().play();
      return;
    }

    var i = nextIndex(dir, auto);

    if (i < 0) {
      au().pause();
      done();
      return;
    }

    idx = i;
    auLoad();
    emit('queue');
  }

  function crossfadeTo(i, ms) {
    var old = au();

    ai ^= 1;
    idx = i;

    var a = au(),
      t = queue[i];

    xf = { old: old, at: Date.now(), ms: ms };
    setTrack(t);
    emit('queue');
    a.volume = 0;
    a.src = Sources.url(t.src);

    var p = a.play();

    if (p && p.catch) p.catch(function () {});
    route(a);
  }

  var ac = null,
    sweep = null,
    routed = [false, false];

  function eightD() {
    return Store.get('eightD', true);
  }

  function route(a) {
    if (!eightD() || !(window.AudioContext || window.webkitAudioContext)) return;

    try {
      if (!ac) {
        ac = new (window.AudioContext || window.webkitAudioContext)();

        var osc = ac.createOscillator();

        osc.frequency.value = 1 / 8;
        sweep = ac.createGain();
        sweep.gain.value = 0.85;
        osc.connect(sweep);
        osc.start();
      }

      var n = els.indexOf(a);

      if (routed[n]) return;

      var src = ac.createMediaElementSource(a),
        pan = ac.createStereoPanner();

      sweep.connect(pan.pan);
      src.connect(pan);
      pan.connect(ac.destination);
      routed[n] = true;
    } catch (e) {
      Log.add('8D unavailable', e.message);
    }
  }

  function setEightD(on) {
    Store.set('eightD', !!on);

    if (on) {
      route(els[0]);
      route(els[1]);
    }

    if (sweep) sweep.gain.value = on ? 0.85 : 0;
  }

  function isSp() {
    return state.engine === 'spotify';
  }

  var baseVol = 0.8,
    applied = -1,
    fadeMs = null;

  function fadeLength() {
    if (fadeMs === null) fadeMs = Store.get('fadeMs', 6000);
    return fadeMs;
  }

  function applyVolume(v) {
    if (Math.abs(v - applied) < 0.02) return;
    applied = v;

    if (isSp()) {
      if (sp.player) sp.player.setVolume(Math.max(0.0001, v));
    } else au().volume = v;
  }

  // the spotify app's volume slider moves the tv volume, our own audio stays at full
  var tv = {
      started: false,
      known: null,
      steps: 0,
      busy: false
    },
    lunaCalls = [];

  function tvVolumeOn() {
    return Store.gget('tvVolume', true) && typeof PalmServiceBridge !== 'undefined';
  }

  function luna(uri, params, done) {
    var b = new PalmServiceBridge();

    lunaCalls.push(b);

    b.onservicecallback = function (msg) {
      var j = {};

      if (!params.subscribe) lunaCalls.splice(lunaCalls.indexOf(b), 1);

      try {
        j = JSON.parse(msg);
      } catch (e) {}

      done(j);
    };

    b.call(uri, JSON.stringify(params));
  }

  function tvStep() {
    if (tv.busy || !tv.steps) return;

    var up = tv.steps > 0;

    tv.steps += up ? -1 : 1;
    tv.busy = true;

    luna('luna://com.webos.audio/' + (up ? 'volumeUp' : 'volumeDown'), {}, function (j) {
      tv.busy = false;

      if (j.returnValue === false) {
        Log.add('tv volume fail', j.errorText || '');
        tv.steps = 0;
        return;
      }

      tvStep();
    });
  }

  function setKnown(v) {
    tv.known = v;
    if (sp.player) sp.player.setVolume(Math.max(0.0001, v));
  }

  function frameVolume() {
    if (!window.tunedeckTvVolume || tv.known === null || !sp.player) return;

    sp.player.getVolume().then(function (v) {
      if (v == null || tv.known === null) return;

      var steps = Math.round((v - tv.known) * 100);

      if (!steps) return;

      tv.known = v;
      tv.steps += steps;
      tvStep();
    });
  }

  function tvStart() {
    if (tv.started || !window.tunedeckTvVolume) return;
    tv.started = true;

    luna('luna://com.webos.audio/getVolume', { subscribe: true }, function (j) {
      var level = j.volume;

      if (level == null && j.volumeStatus) level = j.volumeStatus.volume;

      if (typeof level !== 'number') {
        if (j.returnValue === false) Log.add('tv volume read fail', j.errorText || '');
        return;
      }

      // our own steps are still going out
      if (tv.steps || tv.busy) return;

      if (tv.known === null) Log.add('tv volume', level);
      if (tv.known === null || Math.abs(level / 100 - tv.known) > 0.005) setKnown(level / 100);
    });

    // no reading from the tv, start from wherever spotify is
    setTimeout(function () {
      if (tv.known !== null || !sp.player) return;

      sp.player.getVolume().then(function (v) {
        if (tv.known === null && v != null) tv.known = v;
      });
    }, 3000);
  }

  setInterval(function () {
    if (!state.track || state.paused || isSp()) return;

    var f = fadeLength(),
      d = duration(),
      left = d - position();

    if (xf) {
      var k = Math.min(1, (Date.now() - xf.at) / xf.ms);

      xf.old.volume = baseVol * (1 - k);
      au().volume = baseVol * k;
      applied = au().volume;
      if (k >= 1) endCrossfade();
      return;
    }

    if (f && d > f * 3 && left < f && left > 300 && state.repeat !== 'track') {
      var i = nextIndex(1, true);

      if (i >= 0) crossfadeTo(i, Math.max(1000, left));
      return;
    }

    applyVolume(baseVol);
  }, 200);

  var pending = null,
    lastUris = null,
    saveTimer = null;

  function snapshot() {
    if (pending) return pending;

    var t = state.track;

    if (!t || !t.src) return null;

    var o = {
      engine: state.engine,
      track: t,
      pos: Math.round(position()),
      at: Date.now(),
      ctx: context,
      shuffle: state.shuffle,
      repeat: state.repeat
    };

    if (isSp()) {
      o.spCtx = hold ? null : sp.ctx || (context && context.uri) || null;
      o.uris = hold ? urisFrom(0, [t].concat(hold.order)).uris : lastUris;
    } else {
      var from = Math.max(0, idx - 100);

      o.list = queue.slice(from, from + 300);
      o.idx = idx - from;
    }

    return o;
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!Store.profile()) return;

    var o = snapshot();

    if (o) Store.set('resume', o);
    if (o && o.track.episode) saveEpisode(o.track, o.pos);
  }

  var epCache = null,
    epProfile = null;

  function episodes() {
    if (!epCache || epProfile !== Store.profile()) {
      epCache = Store.get('epPos', {});
      epProfile = Store.profile();
    }

    return epCache;
  }

  function saveEpisode(t, pos) {
    var all = episodes(),
      d = t.duration || duration();

    all[t.uri] = { p: pos, d: d, t: Date.now() };

    var keys = Object.keys(all);

    if (keys.length > 300) {
      keys.sort(function (a, b) {
        return all[a].t - all[b].t;
      });

      keys.slice(0, keys.length - 300).forEach(function (k) {
        delete all[k];
      });
    }

    Store.set('epPos', all);
  }

  function episodePos(t) {
    var mine = episodes()[t.uri],
      d = t.duration || (mine && mine.d) || 0;

    if (mine) {
      var done = d && mine.p > d - 30000;

      return { pos: done ? 0 : mine.p, played: !!done, dur: d, at: mine.t };
    }

    return { pos: t.played ? 0 : t.resume_ms || 0, played: !!t.played, dur: d };
  }

  function doPause() {
    if (pending) return;

    if (isSp()) sp.player && sp.player.pause();
    else {
      endCrossfade();
      au().pause();
    }
  }

  var more = null,
    sleptAt = 0;

  function isLast() {
    if (pending || !state.track || state.repeat !== 'off') return false;
    if (isSp()) return hold ? !hold.order.length : !sp.next.length;
    return idx >= queue.length - 1;
  }

  // the queue ran out, let autoplay have it unless the sleep timer just stopped the music
  function done() {
    return !!more && Date.now() - sleptAt > 5000 && more(false);
  }

  function nextComing() {
    var t = coming[0].t,
      from = state.track;

    if (skipping) return;
    skipping = true;
    loading(true);

    whenHere(t).then(function () {
      skipping = false;
      loading(false);
      coming = [];
      if (alike(state.track, from)) doNext();
    });
  }

  function doNext() {
    if (pending) return startPending(1);
    if (more && isLast() && more(true)) return;
    if (isSp() && hold) return skipOn();
    if (isSp() && coming.length && !addedFirst(sp.next)) return nextComing();

    if (isSp()) {
      nextAt = isLast() ? Date.now() : 0;
      if (sp.player) sp.player.nextTrack();
    } else auStep(1, false);
  }

  // sleep timer and skipping skits, rebuilt from the spicetify extensions in THIRD_PARTY_NOTICES.md
  var sleepAt = 0,
    sleepTrack = false,
    sleepTimer = 0,
    skips = 0;

  function sleepLeft() {
    if (sleepTrack) return 'track';
    return sleepAt ? Math.max(0, sleepAt - Date.now()) : 0;
  }

  function clearSleep() {
    clearInterval(sleepTimer);
    sleepTimer = 0;
    sleepAt = 0;
    sleepTrack = false;
  }

  function fallAsleep() {
    clearSleep();
    sleptAt = Date.now();
    Log.add('sleep timer stopped the music');
    doPause();
    emit('sleep');

    // spotify can start the next song as we pause it, so make the pause stick
    var tries = 0;

    sleepTimer = setInterval(function () {
      if (state.paused || tries++ > 5) {
        clearInterval(sleepTimer);
        sleepTimer = 0;
        return;
      }

      doPause();
    }, 600);
  }

  // nothing ticks unless the timer is set
  function setSleep(ms) {
    clearSleep();
    Log.add('sleep timer', ms === 'track' ? 'after this song' : ms ? Math.round(ms / 60000) + ' min' : 'off');

    if (ms === 'track') {
      sleepTrack = true;

      // stop as the song ends, rather than a moment into the next one
      sleepTimer = setInterval(function () {
        var d = duration();

        if (d && !state.paused && d - position() < 900) fallAsleep();
      }, 400);

      return;
    }

    if (!ms) return;
    sleepAt = Date.now() + ms;

    sleepTimer = setInterval(function () {
      if (Date.now() >= sleepAt) fallAsleep();
    }, 1000);
  }

  // takes the whole list, with the song that is on in it
  function setQueue(list) {
    if (!list || !list.length) return;

    if (!isSp()) {
      var playing = queue[idx];

      queue = list.slice();
      orig = null;
      idx = Math.max(0, queue.indexOf(playing));
      emit('queue');
      return;
    }

    if (!state.track) return;

    var order = list.slice(placeOf(state.track, list) + 1);

    if (!pending) return holdOrder(order);

    // nothing has started since the app opened, so it simply starts with this
    pending.spCtx = null;
    pending.uris = urisFrom(0, [state.track].concat(order)).uris;
    Store.set('spQueue', [state.track].concat(order).slice(0, 60));
    emit('queue');
  }

  function skipUnder(ms) {
    if (ms != null) Store.set('skipUnder', ms);
    return Store.get('skipUnder', 45000);
  }

  function skipExplicit(on) {
    if (on != null) Store.set('skipExplicit', !!on);
    return !!Store.get('skipExplicit', false);
  }

  function filters() {
    var shortOn = typeof Ext !== 'undefined' && Ext.tweakOn('short');

    return { explicit: skipExplicit(), under: shortOn ? skipUnder() : 0 };
  }

  // songs are left out before playing; this is the net for ones spotify queues itself
  function allowed(t, f) {
    if (!t || t.episode) return true;
    if (f.explicit && t.explicit) return false;
    return !(f.under && t.duration && t.duration < f.under);
  }

  on('track', function (t) {
    if (sleepTrack && t) return fallAsleep();
    if (!t || t.episode) return;

    if (allowed(t, filters())) {
      skips = 0;
      return;
    }

    // a run of skips shouldn't take the whole queue away
    if (skips++ > 4) return;

    Log.add('skip', t.explicit ? 'explicit' : 'short', t.name);
    doNext();
  });

  function saveSoon() {
    if (!saveTimer) saveTimer = setTimeout(save, 1500);
  }

  on('track', saveSoon);
  on('state', saveSoon);
  on('seek', saveSoon);

  setInterval(function () {
    if (state.track && !state.paused) save();
  }, 10000);

  window.addEventListener('pagehide', save);
  window.addEventListener('beforeunload', save);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) save();
  });

  // spotify only tells us what is next once it is playing, so keep the last queue we saw
  function spRemembered() {
    var cur = state.track;

    if (!cur) return [];

    var list = Store.get('spQueue', []) || [];

    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].uri === cur.uri) return [cur].concat(list.slice(i + 1));
    }

    return [cur].concat(sp.next);
  }

  function restore() {
    var o = Store.get('resume', null),
      replay = readKey(REPLAY_KEY);

    writeKey(REPLAY_KEY, '');

    if (!o || !o.track || !o.track.src || state.track) return false;
    if ((o.engine === 'spotify') !== SpotifyApi.linked()) return false;
    pending = o;
    context = o.ctx || null;
    state.engine = o.engine;
    state.paused = true;
    state.buffering = false;
    state.shuffle = !!o.shuffle;
    state.repeat = o.repeat || 'off';

    if (o.engine === 'spotify') {
      sp.pos = o.pos || 0;
      sp.at = Date.now();
      sp.dur = o.track.duration || 0;
      sp.ctx = o.spCtx || null;
      lastUris = o.uris || null;
    } else {
      queue = o.list && o.list.length ? o.list : [o.track];
      orig = null;
      idx = Math.max(0, Math.min(queue.length - 1, o.idx | 0));
    }

    state.track = o.track;
    emit('track', o.track);
    emit('state', state);
    emit('queue');
    Log.add('restored', o.engine, o.track.name, Math.round((o.pos || 0) / 1000) + ' s');

    if (replay && o.engine === 'spotify') startPending(0);

    return true;
  }

  function startPending(step) {
    var o = pending;

    if (!o) return Promise.resolve();
    pending = null;

    if (o.engine !== 'spotify') {
      if (step) {
        var i = nextIndex(step, false);

        if (i >= 0) idx = i;
      } else startAt = (o.pos || 0) / 1000;

      route(au());
      auLoad();
      emit('queue');
      return Promise.resolve();
    }

    var t = o.track,
      pos = step ? 0 : Math.max(0, o.pos | 0),
      body;

    if (o.spCtx && /^spotify:(album|playlist):|:collection$/.test(o.spCtx))
      body = { context_uri: o.spCtx, offset: { uri: t.uri }, position_ms: pos };
    else if (o.uris && o.uris.indexOf(t.uri) >= 0)
      body = {
        uris: o.uris,
        offset: { position: o.uris.indexOf(t.uri) },
        position_ms: pos
      };
    else body = { uris: [t.uri], position_ms: pos };

    var current = SpotifyApi.get('/me/player').catch(function () {
      return null;
    });

    return Promise.all([spInit(), current]).then(function (r) {
      var now = r[1];

      if (now && now.is_playing && now.device && now.device.id !== sp.device)
        return SpotifyApi.call('PUT', '/me/player', {
          device_ids: [sp.device],
          play: true
        });

      return spPlay(body, true)
        .catch(function () {
          return spPlay({ uris: [t.uri], position_ms: pos });
        })
        .then(function () {
          if (step && sp.player)
            return step > 0 ? sp.player.nextTrack() : sp.player.previousTrack();
        });
    });
  }

  function play(tracks, start, ctx) {
    pending = null;
    context = ctx || null;

    var f = filters(),
      all = tracks.filter(function (t) {
        return t && t.src;
      });

    var list = all.filter(function (t) {
        return allowed(t, f);
      }),
      skipped = all.length - list.length,
      shuf = state.shuffle;

    if (all.length && !list.length) {
      emit('error', {
        track: null,
        message: 'Every song here is one you asked to skip'
      });
      return;
    }

    // start where they picked, or at the first song after it they allow
    var first = null;

    for (var n = start || 0; n < all.length && !first; n++) {
      if (allowed(all[n], f)) first = all[n];
    }

    if (!first) first = list[0];
    if (!first) return;
    if (shuf && start == null) first = list[Math.floor(Math.random() * list.length)];

    if (first.src.source === 'spotify') {
      if (state.engine === 'audius') {
        endCrossfade();
        au().pause();
      }

      state.engine = 'spotify';

      var body,
        uri = function (t) {
          return t.uri;
        };

      // handing spotify the whole album would play the songs we just left out
      if (!skipped && ctx && ctx.uri && /^spotify:(album|playlist|artist):/.test(ctx.uri))
        body =
          start == null && !shuf
            ? { context_uri: ctx.uri }
            : { context_uri: ctx.uri, offset: { uri: first.uri } };
      else if (shuf)
        body = {
          uris: shuffled(list, first).slice(0, 100).map(uri),
          offset: { position: 0 }
        };
      else {
        var i = Math.max(0, list.indexOf(first)),
          from = Math.max(0, i - 20);

        body = {
          uris: list.slice(from, from + 100).map(uri),
          offset: { position: i - from }
        };
      }

      if (first.episode) {
        var at = episodePos(first).pos;

        if (at > 5000) body.position_ms = Math.round(at);
      }

      return spPlay(body).then(function () {
        if (shuf && sp.device)
          return SpotifyApi.call('PUT', spDev('/me/player/shuffle?state=true')).catch(
            function () {}
          );
      });
    }

    if (state.engine === 'spotify' && sp.player) sp.player.pause();
    endCrossfade();
    lined = [];
    queue = shuf ? shuffled(list, first) : list;
    orig = shuf ? list : null;
    idx = Math.max(0, queue.indexOf(first));
    errors = 0;
    route(au());
    auLoad();
    emit('queue');
  }

  function playContext(ctx) {
    pending = null;
    context = ctx;
    state.engine = 'spotify';
    return spPlay({ context_uri: ctx.uri });
  }

  function position() {
    if (pending) return pending.pos || 0;

    return isSp()
      ? state.paused
        ? sp.pos
        : Math.min(sp.dur, sp.pos + Date.now() - sp.at)
      : au().currentTime * 1000;
  }

  // how far the audio usually is ahead of what spotify says
  var USUAL = 190;

  // where the sound is, exact when our own player frame reports its clock
  function heard() {
    if (!isSp() || state.paused || pending) return position();

    var at = sp.clock === null ? NaN : sp.clock + Date.now();

    if (Math.abs(at - position()) < 1500) return at;
    return position() + USUAL;
  }

  function setClock(ahead) {
    if (!isSp() || state.paused || hop) return;

    var was = heard();

    sp.clock = ahead;
    if (Math.abs(heard() - was) > 20) emit('clock');
  }

  function duration() {
    if (pending) return pending.track.duration || 0;
    if (isSp()) return sp.dur;

    return isFinite(au().duration) && au().duration > 0
      ? au().duration * 1000
      : state.track
        ? state.track.duration
        : 0;
  }

  function seek(ms) {
    if (!state.track) return;

    var d = duration();

    ms = Math.max(0, Math.min(d ? d - 500 : ms, ms));

    if (pending) pending.pos = ms;
    else if (isSp()) {
      sp.pos = ms;
      sp.at = Date.now();
      sp.clock = null;
      if (sp.player) sp.player.seek(Math.round(ms));
      watchEnd();
    } else {
      endCrossfade();
      au().currentTime = ms / 1000;
    }

    emit('seek', ms);
  }

  // spotify's own context wins when it names one, since a phone can change it under us
  function sameContext(ctx, playing, ours) {
    if (playing && /^spotify:(album|playlist|artist|show):|:collection$/.test(playing))
      return ctx.uri ? playing === ctx.uri : ctx.id === 'liked' && /:collection$/.test(playing);

    return !!(ours && ctx.id && ours.id === ctx.id && ours.kind === ctx.kind);
  }

  function isContext(ctx) {
    return !!state.track && sameContext(ctx, isSp() ? sp.ctx : null, context);
  }

  // spotify can play your country's copy of a song, which has another id
  function isTrack(t) {
    var on = state.track;

    if (!t || !on) return false;
    if (t.uri === on.uri) return true;
    if (!isSp() || !t.src || t.src.source !== 'spotify') return false;

    return (
      t.name === on.name &&
      (t.artist_names || [])[0] === (on.artist_names || [])[0] &&
      Math.abs(t.duration - on.duration) < 2000
    );
  }

  function enqueue(t) {
    if (!t || !t.src) return Promise.resolve(false);

    if (t.src.source === 'spotify') {
      return spInit()
        .then(function () {
          return hold ? addHeld(hold, t) : toSpotify(t);
        })
        .then(
          function () {
            emit('queue');
            return true;
          },
          function (e) {
            emit('error', { message: e.message });
            return false;
          }
        );
    }

    if (orig) lineUp(orig, t);
    lineUp(queue, t);
    lined.push(t);
    emit('queue');

    if (idx < 0) {
      idx = 0;
      auLoad();
    }

    return Promise.resolve(true);
  }

  // spotify takes them one at a time, so stop at the first it refuses
  function enqueueAll(tracks) {
    var list = tracks.slice(0, 50),
      count = 0;

    function next() {
      if (count >= list.length) return count;

      return enqueue(list[count]).then(function (ok) {
        if (!ok) return count;

        count++;
        return next();
      });
    }

    if (!state.track && list.length) {
      play(list, 0, { name: 'Queue' });
      return Promise.resolve(list.length);
    }

    return Promise.resolve(next());
  }

  return {
    on: on,
    play: play,
    sameContext: sameContext,
    isContext: isContext,
    isTrack: isTrack,
    playContext: playContext,
    state: state,
    seek: seek,
    duration: duration,
    position: position,
    heard: heard,
    // the clock is only read while something needs it
    listen: function (on) {
      window.tunedeckClock = !!on;
    },
    episodePos: episodePos,
    initSpotify: spInit,
    sleep: setSleep,
    sleepLeft: sleepLeft,
    skipUnder: skipUnder,
    setQueue: setQueue,
    skipExplicit: skipExplicit,
    spotify: function () {
      return { status: sp.status, error: sp.error, device: sp.device };
    },
    toggle: function () {
      if (!state.track) return;
      if (pending) return startPending(0);

      if (isSp()) sp.player && sp.player.togglePlay();
      else if (au().paused) au().play();
      else {
        endCrossfade();
        au().pause();
      }
    },
    resume: function () {
      if (!state.track) return;
      if (pending) return startPending(0);

      if (isSp()) sp.player && sp.player.resume();
      else au().play();
    },
    pause: doPause,
    next: doNext,
    isLast: isLast,
    onEnd: function (fn) {
      more = fn;
    },
    prev: function () {
      if (pending) {
        if (pending.pos > 4000) return seek(0);
        return startPending(-1);
      }

      if (isSp()) {
        if (position() > 4000) seek(0);
        else if (sp.player) {
          if (hold) hold.back = state.track;
          sp.player.previousTrack();
        }
      } else if (au().currentTime > 4) seek(0);
      else auStep(-1, false);
    },
    skipBy: function (ms) {
      seek(position() + ms);
    },
    volume: function (v) {
      if (v != null) {
        baseVol = Math.max(0, Math.min(1, v));
        applied = -1;
        applyVolume(baseVol);
        emit('volume', baseVol);
      }

      return baseVol;
    },
    tvVolume: function (on) {
      if (on != null) {
        Store.gset('tvVolume', !!on);

        if (!ownFrame) return tvVolumeOn();

        window.tunedeckTvVolume = tvVolumeOn();

        if (sp.player) {
          sp.player.getVolume().then(function (v) {
            if (v == null) return;

            if (window.tunedeckTvVolume) setKnown(v);
            else sp.player.setVolume(Math.max(0.0001, v));
          });
        }

        tvStart();
      }

      return tvVolumeOn();
    },
    tvVolumeActive: function () {
      return !!window.tunedeckTvVolume;
    },
    eightD: function (on) {
      if (on != null) setEightD(on);
      return eightD();
    },
    fade: function (ms) {
      if (ms != null) {
        fadeMs = ms;
        Store.set('fadeMs', ms);
      }

      return fadeLength();
    },
    setShuffle: function (v) {
      var was = state.shuffle;

      state.shuffle = !!v;
      if (was !== state.shuffle) letGo();
      emit('state', state);
      if (!isSp() && was !== state.shuffle) reorder(state.shuffle);

      if (isSp() && sp.device)
        SpotifyApi.call('PUT', spDev('/me/player/shuffle?state=' + !!v)).catch(function (e) {
          Log.add('shuffle', e.message);
        });
    },
    setRepeat: function (v) {
      state.repeat = v;
      emit('state', state);
      watchEnd();

      if (isSp() && sp.device)
        SpotifyApi.call(
          'PUT',
          spDev('/me/player/repeat?state=' + { off: 'off', all: 'context', track: 'track' }[v])
        ).catch(function (e) {
          Log.add('repeat', e.message);
        });
    },
    allows: function (t) {
      return allowed(t, filters());
    },
    // resolves to whether the song made it into the queue
    enqueue: enqueue,
    // resolves to how many did
    enqueueAll: enqueueAll,
    jump: function (i, list) {
      var cold = !!pending;

      pending = null;
      if (isSp()) return spJump(i, list || [], cold);

      if (queue[i]) {
        endCrossfade();
        idx = i;
        auLoad();
        emit('queue');
      }
    },
    queue: function () {
      if (!isSp()) return queue.slice();
      if (!state.track) return [];
      if (hold) return [state.track].concat(hold.order);

      var next = withComing(sp.next);

      return next.length ? [state.track].concat(next) : spRemembered();
    },
    fullQueue: function () {
      if (!isSp()) return Promise.resolve(queue.slice());
      if (hold) return Promise.resolve([state.track].concat(hold.order));

      return SpotifyApi.get('/me/player/queue').then(function (j) {
        var cur = j && j.currently_playing ? Cat.track(j.currently_playing) : state.track;

        var list = [cur]
          .concat(
            ((j && j.queue) || []).map(function (t) {
              return Cat.track(t);
            })
          )
          .filter(Boolean);

        if (list.length < 2) return spRemembered();

        list = [list[0]].concat(withComing(list.slice(1)));
        Store.set('spQueue', list.slice(0, 60));
        seenQueue = { track: list[0], list: list.slice(1) };

        return list;
      }, spRemembered);
    },
    index: function () {
      return isSp() ? 0 : idx;
    },
    context: function () {
      return context;
    },
    restore: restore,
    save: save
  };
})();
