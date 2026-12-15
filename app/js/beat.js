var Beat = (function () {
  // flashes peak a touch early, a light after the sound feels late
  var LEAD = 185,
    POOLS = 4,
    SHOWS = ['chase', 'pairs', 'bounce', 'halves', 'middle'];

  var lights = null,
    flips = [false, false, false, false],
    shown = ['', '', '', ''],
    palette = [],
    on = false,
    announce = false,
    feat = null,
    status = 'finding',
    featReq = 0,
    pending = null,
    timer = 0,
    frame = 0,
    clockOffset = null,
    lastIndex = -1;

  function cached() {
    return Store.gget('feat', {}) || {};
  }

  function remember(id, f) {
    var all = cached(),
      keys = Object.keys(all);

    if (keys.length > 400) delete all[keys[0]];
    all[id] = f;
    Store.gset('feat', all);
  }

  // null only when the service says it has nothing; other failures throw so we retry later
  function getJson(url) {
    return fetch(url).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });
  }

  var mbNext = 0;

  // musicbrainz allows one request a second
  function musicbrainz(url) {
    var wait = Math.max(0, mbNext - Date.now());

    mbNext = Date.now() + wait + 1100;

    return new Promise(function (done) {
      setTimeout(done, wait);
    }).then(function () {
      return getJson(url);
    });
  }

  function setStatus(s, req) {
    if (req !== featReq) return;

    status = s;
    if (s !== 'finding') tell();
    schedule();
  }

  function tell() {
    if (announce && status === 'none') UI.toast('Beat not available for this song');
    if (status !== 'finding') announce = false;
  }

  function useFeatures(t, id, f, req) {
    if (req === featReq) feat = f;

    if (f.grid) setStatus('ready', req);
    else if (f.grid === false) setStatus('none', req);
    else loadGrid(t, id, f, req);
  }

  // spotify keeps tempo from apps, reccobeats has it for most songs
  function load(t) {
    var m = /^spotify:track:([A-Za-z0-9]+)$/.exec((t && t.uri) || ''),
      req = featReq;

    if (!m) return setStatus('none', req);

    var id = m[1],
      hit = cached()[id];

    if (hit) return useFeatures(t, id, hit, req);

    getJson('https://api.reccobeats.com/v1/audio-features?ids=' + id)
      .then(function (d) {
        var f = d && d.content && d.content[0];

        var out = f ? { tempo: f.tempo || 100, known: true } : { tempo: 0, known: false };

        remember(id, out);
        useFeatures(t, id, out, req);
      })
      .catch(function () {
        setStatus('none', req);
      });
  }

  function isrcOf(t, id) {
    if (t.isrc) return Promise.resolve(t.isrc);

    return getJson('https://api.reccobeats.com/v1/track?ids=' + id).then(function (d) {
      return d && d.content && d.content[0] ? d.content[0].isrc : null;
    });
  }

  // the same recording is analysed from many files, only one with spotify's length lines up
  function matchingAnalysis(mbids, durSec, accept) {
    var tries = [];

    mbids.slice(0, 2).forEach(function (mbid) {
      for (var n = 0; n < 5; n++) tries.push([mbid, n]);
    });

    function next(i) {
      if (i >= tries.length) return Promise.resolve(null);

      var url =
        'https://acousticbrainz.org/api/v1/' + tries[i][0] + '/low-level?n=' + tries[i][1];

      return getJson(url).then(function (d) {
        var len = d && d.metadata && d.metadata.audio_properties.length;

        if (len && Math.abs(len - durSec) < 1 && d.rhythm && d.rhythm.beats_position.length > 16) {
          var grid = accept(d.rhythm.beats_position);

          if (grid) return grid;
        }

        // a missing submission means this recording has no more files
        if (!d) {
          while (i + 1 < tries.length && tries[i + 1][0] === tries[i][0]) i++;
        }

        return next(i + 1);
      });
    }

    return next(0);
  }

  function phaseOf(beats, period) {
    var c = 0,
      sn = 0;

    for (var i = 0; i < beats.length; i++) {
      var a = (2 * Math.PI * (beats[i] % period)) / period;

      c += Math.cos(a);
      sn += Math.sin(a);
    }

    var off = ((Math.atan2(sn, c) / (2 * Math.PI)) * period + period) % period;

    return { r: Math.sqrt(c * c + sn * sn) / beats.length, off: off };
  }

  // tracked beats wobble, so trust the grid only where they agree on one phase
  function fitGrid(beats, tempo) {
    var n = beats.length,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      i;

    for (i = 0; i < n; i++) {
      sx += i;
      sy += beats[i];
      sxx += i * i;
      sxy += i * beats[i];
    }

    var periods = [(n * sxy - sx * sy) / (n * sxx - sx * sx)],
      best = null;

    if (tempo) periods.push(60 / tempo, 120 / tempo);

    periods.forEach(function (p) {
      if (!(p > 0.25 && p < 1.5)) return;

      var ph = phaseOf(beats, p);

      if (!best || ph.r > best.r) best = { r: ph.r, p: p, off: ph.off };
    });

    if (!best || best.r < 0.8) return false;

    return { p: Math.round(best.p * 10000) / 10, o: Math.round(best.off * 1000) };
  }

  function loadGrid(t, id, f, req) {
    f.grid = null;

    isrcOf(t, id)
      .then(function (isrc) {
        if (!isrc) return null;
        return musicbrainz('https://musicbrainz.org/ws/2/isrc/' + isrc + '?fmt=json');
      })
      .then(function (mb) {
        var ids = ((mb && mb.recordings) || []).map(function (r) {
          return r.id;
        });

        if (!ids.length) return null;

        return matchingAnalysis(ids, t.duration / 1000, function (beats) {
          return fitGrid(beats, f.known ? f.tempo : 0);
        });
      })
      .then(function (grid) {
        f.grid = grid || false;
        remember(id, f);
        setStatus(grid ? 'ready' : 'none', req);
      })
      .catch(function () {
        f.grid = undefined;
        setStatus('none', req);
      });
  }

  function beatMs() {
    var g = feat.grid,
      ratio = feat.known ? feat.tempo / (60000 / g.p) : 0;

    // beat trackers often lock onto half time
    return ratio > 1.8 && ratio < 2.2 ? g.p / 2 : g.p;
  }

  // which lights come on for this beat; the show changes every two bars
  function poolsFor(index) {
    var show = SHOWS[Math.floor(index / 8) % SHOWS.length],
      beat = index % 4;

    // beats between the downbeats, so a chase reaches every light
    var step = index - Math.floor(index / 4) - 1;

    if (beat === 0) return [0, 1, 2, 3];
    if (show === 'chase') return [step % 4];
    if (show === 'pairs') return index % 2 ? [1, 2] : [0, 3];
    if (show === 'bounce') return [[0, 1, 2, 3, 2, 1][step % 6]];
    if (show === 'halves') return index % 2 ? [2, 3] : [0, 1];

    return beat === 2 ? [1, 2] : [index % 8 < 4 ? 0 : 3];
  }

  // each light keeps a colour, and they move along when the show changes
  function colorFor(i, index) {
    if (!palette.length) return '';
    return palette[(i + Math.floor(index / 8)) % palette.length];
  }

  function flash(index) {
    var on = poolsFor(index),
      strong = index % 4 === 0;

    for (var k = 0; k < on.length; k++) {
      var i = on[k],
        c = colorFor(i, index);

      // a new colour repaints the light, so only set it when it changes
      if (c && c !== shown[i]) {
        lights[i].style.setProperty('--bc', c);
        shown[i] = c;
      }

      flips[i] = !flips[i];
      lights[i].className = 'bt bt-' + i + ' ' + (strong ? 'hi' : 'lo') + (flips[i] ? 'A' : 'B');
    }
  }

  // spotify's position jumps a little on every sync, so run a steady clock and steer it gently
  function songTime() {
    var now = performance.now(),
      off = Playback.position() - now;

    if (clockOffset === null || Math.abs(off - clockOffset) > 250) clockOffset = off;
    else clockOffset += (off - clockOffset) * 0.15;

    return now + clockOffset;
  }

  function stop() {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = 0;
    frame = 0;
  }

  // lights up on the screen refresh closest to the beat
  function onFrame(index, target) {
    frame = requestAnimationFrame(function (now) {
      if (now < target - 8) return onFrame(index, target);

      frame = 0;
      lastIndex = index;
      flash(index);
      schedule();
    });
  }

  // one timer per beat, nothing runs between beats
  function schedule() {
    stop();

    if (!lights || !on || status !== 'ready' || Playback.state.paused || !Playback.state.track) {
      lastIndex = -1;
      clockOffset = null;
      return;
    }

    var beat = beatMs(),
      at = songTime() + Lyrics.offset(Playback.state.track.uri) + LEAD - feat.grid.o,
      index = lastIndex >= 0 ? lastIndex + 1 : Math.floor(at / beat) + 1,
      due = index * beat - at;

    // a beat only just missed still flashes, a seek starts over
    if (due < -150 || due > beat + 150) index = Math.floor(at / beat) + 1;

    var wait = Math.max(0, index * beat - at),
      target = performance.now() + wait;

    timer = setTimeout(function () {
      timer = 0;
      onFrame(index, target);
    }, Math.max(0, wait - 25));
  }


  function loadPending() {
    if (!pending || !lights || !on) return;

    var t = pending;

    pending = null;
    load(t);
  }

  function onTrack(t) {
    featReq++;
    feat = null;
    status = 'finding';
    pending = t;
    lastIndex = -1;
    clockOffset = null;
    announce = false;

    // nothing is fetched unless the flash is on and the player is open
    loadPending();
    schedule();
  }

  function enable(v) {
    on = !!v;
    loadPending();
    schedule();
  }

  function attach(root) {
    root.innerHTML = '';
    lights = [];
    shown = ['', '', '', ''];

    for (var i = 0; i < POOLS; i++) {
      var el = document.createElement('div');

      el.className = 'bt bt-' + i;
      root.appendChild(el);
      lights.push(el);
    }

    loadPending();
    schedule();
  }

  // only says the beat is missing right after the user turns it on
  function turnedOn() {
    announce = true;
    tell();
  }

  function detach() {
    stop();
    lights = null;
  }

  Playback.on('state', function () {
    if (lights) schedule();
  });

  return {
    onTrack: onTrack,
    enable: enable,
    attach: attach,
    detach: detach,
    turnedOn: turnedOn,
    colors: function (list) {
      palette = list;
    },
    status: function () {
      return { status: status, grid: feat && feat.grid };
    }
  };
})();
