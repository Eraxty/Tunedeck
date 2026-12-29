var Beat = (function () {
  // what the speakers take, less what the screen takes
  var LEAD = -30,
    // the tv can be busy for a while, so it gets each flash this long before it is due
    AHEAD = 250,
    // after a longer hang there is nothing left of the flash to show
    LATE = 150,
    LENGTH = 320,
    PULSE = [
      { opacity: 0, offset: 0 },
      { opacity: 0.85, offset: 0.08 },
      { opacity: 0, offset: 1 }
    ],
    PART = 12,
    // goes up when the search gets better, songs without a beat are tried again
    SEARCH = 2,
    POOLS = 4,
    SHOWS = [
      [[0, 1], [1, 2], [2, 3], [3, 0]],
      [[0, 3], [1, 2]],
      [[0, 1], [1, 2], [2, 3], [1, 2]],
      [[0, 1], [2, 3]],
      [[0, 2], [1, 3]]
    ];

  // two layers a light, so one can wait for its beat while the other still fades
  var lights = null,
    placed = [],
    palette = [],
    on = false,
    announce = false,
    feat = null,
    status = 'finding',
    featReq = 0,
    pending = null,
    timer = 0,
    clockOffset = null,
    steeredAt = 0,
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

  // these sites are often too busy for a moment, so ask a few more times
  function patiently(ask) {
    var waits = [2000, 3000, 5000];

    function attempt() {
      return ask().catch(function (e) {
        if (!waits.length || e.message === 'timed out') throw e;

        return new Promise(function (done) {
          setTimeout(done, waits.shift());
        }).then(attempt);
      });
    }

    return attempt();
  }

  // null only when the service says it has nothing; other failures throw so we retry later
  function askOnce(url) {
    var slow = new Promise(function (resolve, reject) {
      setTimeout(function () {
        reject(new Error('timed out'));
      }, 60000);
    });

    var answer = fetch(url).then(function (r) {
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('http ' + r.status);
      return r.json();
    });

    return Promise.race([answer, slow]);
  }

  function getJson(url) {
    return patiently(function () {
      return askOnce(url);
    });
  }

  var mbNext = 0;

  // musicbrainz allows one request a second
  function musicbrainz(url) {
    return patiently(function () {
      var wait = Math.max(0, mbNext - Date.now());

      mbNext = Date.now() + wait + 1100;

      return new Promise(function (done) {
        setTimeout(done, wait);
      }).then(function () {
        return askOnce(url);
      });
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

    if (f.grid) {
      setStatus('ready', req);

      // saved before songs were followed as they drift
      if (!f.grid.d) loadGrid(t, id, f, req);
    } else if (f.grid === false && f.search === SEARCH) setStatus('none', req);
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

  // the same recording is analysed from many files that start at slightly different
  // moments, so ask for the lengths and take the one closest to spotify's
  function matchingAnalysis(mbids, durSec, accept) {
    var api = 'https://acousticbrainz.org/api/v1/',
      ids = [];

    mbids.slice(0, 2).forEach(function (mbid) {
      for (var n = 0; n < 10; n++) ids.push(mbid + ':' + n);
    });

    function next(files) {
      var file = files.shift();

      if (!file) return null;

      return getJson(api + file.mbid + '/low-level?n=' + file.n).then(function (d) {
        var beats = d && d.rhythm && d.rhythm.beats_position,
          grid = beats && beats.length > 16 && accept(beats);

        return grid || next(files);
      });
    }

    return getJson(
      api + 'low-level?recording_ids=' + ids.join(';') + '&features=metadata.audio_properties'
    ).then(function (d) {
      var files = [];

      mbids.slice(0, 2).forEach(function (mbid) {
        var found = (d && d[mbid]) || {};

        Object.keys(found).forEach(function (n) {
          var about = found[n].metadata && found[n].metadata.audio_properties,
            off = about ? Math.abs(about.length - durSec) : 1;

          if (off < 1) files.push({ mbid: mbid, n: n, off: off });
        });
      });

      files.sort(function (x, y) {
        return x.off - y.off;
      });

      return next(files.slice(0, 3));
    });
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

  // bands speed up and slow down, so note how far each part of the song is off the grid
  function drift(beats, grid) {
    var parts = Math.ceil(beats[beats.length - 1] / PART),
      out = [],
      last = null,
      first = 0;

    for (var k = 0; k < parts; k++) {
      var from = (k - 0.25) * PART,
        to = (k + 1.25) * PART;

      var near = beats.filter(function (b) {
        return b >= from && b < to;
      });

      if (near.length > 5) {
        var ph = phaseOf(near, grid.p / 1000),
          step = (ph.off * 1000 - grid.o - (last || 0)) % grid.p;

        if (step > grid.p / 2) step -= grid.p;
        if (step < -grid.p / 2) step += grid.p;

        // a bigger step is the tracker slipping, not the band
        if (ph.r > 0.8 && Math.abs(step) < grid.p / 4) {
          if (last === null) first = k;
          last = Math.round((last || 0) + step);
        }
      }

      out.push(last || 0);
    }

    for (var i = 0; i < first; i++) out[i] = out[first];
    return out;
  }

  function driftAt(ms) {
    var d = feat.grid.d;

    if (!d || !d.length) return 0;

    var x = ms / 1000 / PART - 0.5,
      i = Math.max(0, Math.min(d.length - 1, Math.floor(x))),
      j = Math.min(d.length - 1, i + 1);

    return d[i] + (d[j] - d[i]) * Math.max(0, Math.min(1, x - i));
  }

  // a speed that is slightly off slips a whole beat by the end, so look closely around it
  function closest(beats, period) {
    var best = { r: 0, p: period, off: 0 },
      step = (period * 0.25) / beats.length,
      from = period * 0.985,
      to = period * 1.015;

    function look(p) {
      var ph = phaseOf(beats, p);

      if (ph.r > best.r) best = { r: ph.r, p: p, off: ph.off };
    }

    look(period);
    for (var p = from; p <= to; p += step) look(p);

    for (var n = 0; n < 6; n++) {
      step /= 2;
      var mid = best.p;

      look(mid - step);
      look(mid + step);
    }

    return best;
  }

  // quiet parts confuse the tracker, so count the parts that agree with the grid
  function agreeing(beats, fit) {
    var parts = Math.ceil(beats[beats.length - 1] / PART),
      clear = [],
      most = [],
      good = [],
      used = 0;

    for (var k = 0; k < parts; k++) {
      var near = beats.filter(function (b) {
        return b >= k * PART && b < (k + 1) * PART;
      });

      if (near.length < 6) continue;

      used++;

      var ph = phaseOf(near, fit.p);

      if (ph.r > 0.85) clear.push({ off: ph.off, beats: near });
    }

    if (!clear.length) return null;

    // where most of the clear parts are
    clear.forEach(function (a) {
      var same = clear.filter(function (b) {
        var d = Math.abs(a.off - b.off);

        return Math.min(d, fit.p - d) < fit.p / 6;
      });

      if (same.length > most.length) most = same;
    });

    if (most.length < used * 0.5 || clear.length - most.length > used * 0.15) return null;

    most.forEach(function (part) {
      good = good.concat(part.beats);
    });

    return good;
  }

  // tracked beats wobble, so trust the grid only where they agree on one phase
  function fitGrid(beats, tempo) {
    var n = beats.length,
      gaps = [],
      periods = [],
      best = null;

    for (var i = 1; i < n; i++) gaps.push(beats[i] - beats[i - 1]);

    gaps.sort(function (a, b) {
      return a - b;
    });

    // the middle gap, so a few missed beats don't matter
    periods.push(gaps[gaps.length >> 1], (beats[n - 1] - beats[0]) / (n - 1));
    if (tempo) periods.push(60 / tempo, 120 / tempo);

    periods.forEach(function (p) {
      if (!(p > 0.25 && p < 1.5) || (best && best.r > 0.95)) return;

      var fit = closest(beats, p);

      if (!best || fit.r > best.r) best = fit;
    });

    if (!best) return false;

    if (best.r < 0.8) {
      var good = agreeing(beats, best);

      if (!good) return false;

      best = closest(good, best.p);
      if (best.r < 0.8) return false;
    }

    var grid = {
      // rounding this adds up over hundreds of beats
      p: Math.round(best.p * 1000000) / 1000,
      o: Math.round(best.off * 1000)
    };

    grid.d = drift(beats, grid);
    return grid;
  }

  function loadGrid(t, id, f, req) {
    var old = f.grid || null;

    f.grid = old;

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
        if (!grid && old) {
          grid = old;
          grid.d = [];
        }

        f.grid = grid || false;
        f.search = SEARCH;
        remember(id, f);
        if (req === featReq) lastIndex = -1;
        setStatus(grid ? 'ready' : 'none', req);
      })
      .catch(function (e) {
        Log.add('beat', e.message);
        if (old) return;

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

  // nothing tells us which beat is the first of a bar, so every beat gets two lights.
  // the show changes every eight beats
  function poolsFor(index) {
    var show = SHOWS[Math.floor(index / 8) % SHOWS.length];

    return show[index % show.length];
  }

  // each light keeps a colour, and they move along when the show changes
  function colorFor(i, index) {
    if (!palette.length) return '';
    return palette[(i + Math.floor(index / 8)) % palette.length];
  }

  function place(index, target) {
    var beat = { index: index, target: target, runs: [] };

    poolsFor(index).forEach(function (i) {
      var light = lights[i][index % 2],
        c = colorFor(i, index);

      // a new colour repaints the light, so only set it when it changes
      if (c && c !== light.color) {
        light.el.style.setProperty('--bc', c);
        light.color = c;
      }

      var run = light.el.animate(PULSE, { duration: LENGTH, easing: 'linear' });

      run.startTime = target;
      beat.runs.push(run);
    });

    placed.push(beat);
    lastIndex = index;
  }

  // takes back the flashes that have not started
  function takeBack(now) {
    placed = placed.filter(function (beat) {
      return beat.target + LENGTH > now;
    });

    while (placed.length && placed[placed.length - 1].target > now) {
      var beat = placed.pop();

      beat.runs.forEach(function (run) {
        run.cancel();
      });

      lastIndex = beat.index - 1;
    }
  }

  // spotify's position jumps a little on every sync, so run a steady clock and steer it gently
  function songTime() {
    var now = performance.now(),
      off = Playback.heard() - now;

    // a jump in the song, so the beats already shown can come again
    if (clockOffset !== null && Math.abs(off - clockOffset) > 1000) lastIndex = -1;

    if (clockOffset === null || Math.abs(off - clockOffset) > 100) clockOffset = off;
    else clockOffset += (off - clockOffset) * Math.min(0.15, (now - steeredAt) / 3000);

    steeredAt = now;
    return now + clockOffset;
  }

  function stop() {
    clearTimeout(timer);
    timer = 0;
    takeBack(performance.now());
  }

  // one timer per beat, nothing runs between beats
  function schedule() {
    stop();
    Playback.listen(lights && on);

    if (!lights || !on || status !== 'ready' || Playback.state.paused || !Playback.state.track) {
      lastIndex = -1;
      clockOffset = null;
      return;
    }

    var beat = beatMs(),
      song = songTime() + Lyrics.offset(Playback.state.track.uri) + LEAD,
      now = performance.now(),
      at = song - feat.grid.o - driftAt(song),
      index = Math.floor(at / beat) + 1;

    // the one just gone still shows if it never got placed
    if (lastIndex >= 0 && lastIndex < index - 1 && at - (index - 1) * beat < LATE) index--;
    if (index <= lastIndex) index = lastIndex + 1;

    // a layer is free again two beats later
    var ahead = Math.max(0, Math.min(AHEAD, beat * 2 - LENGTH - 10)),
      wait = index * beat - at;

    while (wait <= ahead) {
      place(index, now + wait);
      index++;
      wait += beat;
    }

    timer = setTimeout(schedule, wait - ahead);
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

  function layer(root, i) {
    var el = document.createElement('div');

    el.className = 'bt bt-' + i;
    root.appendChild(el);
    return { el: el, color: '' };
  }

  function attach(root) {
    root.innerHTML = '';
    lights = [];
    placed = [];

    for (var i = 0; i < POOLS; i++) lights.push([layer(root, i), layer(root, i)]);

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
    Playback.listen(false);
  }

  function resync() {
    if (lights) schedule();
  }

  Playback.on('state', resync);
  Playback.on('seek', resync);

  // the real clock is exact, so go straight to it
  Playback.on('clock', function () {
    clockOffset = null;
    resync();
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
