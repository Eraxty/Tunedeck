// keeps the music going with similar songs once the queue runs out
var Autoplay = (function () {
  var WAIT = 4000,
    LATE = 30000,
    MOST = 50,
    REMEMBER = 200;

  var songs = [],
    base = null,
    ready = false,
    loading = false,
    failed = false,
    wantedAt = 0,
    timer = 0,
    heard = [],
    changed = null;

  function enabled(v) {
    if (v != null) {
      Store.set('autoplay', !!v);
      check();
    }

    return Store.get('autoplay', true) !== false;
  }

  function tell() {
    if (changed) changed();
  }

  function hide() {
    clearTimeout(timer);
    timer = 0;

    if (!ready) return;

    ready = false;
    tell();
  }

  function clear() {
    songs = [];
    base = null;
    failed = false;
    wantedAt = 0;
    hide();
  }

  function able() {
    var t = Playback.state.track;

    return enabled() && !!t && !t.episode && Playback.isLast();
  }

  // spotify names the next songs a moment late, so wait before calling a song the last one
  function check() {
    if (!able()) return hide();
    if (Playback.state.paused || ready || timer || failed) return;

    timer = setTimeout(function () {
      timer = 0;
      if (!able()) return;
      if (!songs.length) return load();

      ready = true;
      tell();
    }, WAIT);
  }

  function choose(mix, t) {
    var fine = mix.filter(function (x) {
      return x.uri !== t.uri && Playback.allows(x);
    });

    var fresh = fine.filter(function (x) {
      return heard.indexOf(x.uri) < 0;
    });

    return (fresh.length ? fresh : fine).slice(0, MOST);
  }

  function find(t) {
    return Cat.radio(t).then(function (mix) {
      var list = choose(mix, t);

      if (list.length || t.src.source === 'spotify') return list;

      return Sources.trending(null, MOST).then(function (top) {
        return choose(top, t);
      });
    });
  }

  function load() {
    if (loading) return;

    var t = Playback.state.track;

    loading = true;

    find(t)
      .catch(function (e) {
        Log.add('autoplay', e.message);
        return [];
      })
      .then(function (list) {
        var wanted = wantedAt && Date.now() - wantedAt < LATE;

        loading = false;

        if (Playback.state.track !== t && (Playback.state.track || {}).uri !== t.uri) {
          check();
          return;
        }

        songs = list;
        base = t;
        failed = !list.length;
        wantedAt = 0;

        if (wanted && Playback.state.paused && able()) {
          if (list.length) start(0);
          else UI.toast('Autoplay couldn’t find more songs');
          return;
        }

        if (!list.length || !able()) return;

        ready = true;
        tell();
      });
  }

  function start(i) {
    var list = songs,
      name = base.name + ' Radio';

    clear();
    Playback.play(list, i, { name: name });
  }

  // true when autoplay takes it from here
  function take(asked) {
    if (!able() || (Party.active() && Party.songs().length)) return false;

    if (songs.length && (ready || !asked)) {
      start(0);
      return true;
    }

    if (asked) return false;

    wantedAt = Date.now();
    load();
    return true;
  }

  Playback.onEnd(take);

  Playback.on('track', function (t) {
    clear();

    if (t) {
      heard.push(t.uri);
      if (heard.length > REMEMBER) heard.shift();
    }

    check();
  });

  Playback.on('state', function (s) {
    if (!s.paused) wantedAt = 0;
    check();
  });

  Playback.on('queue', check);

  return {
    on: enabled,
    play: start,
    songs: function () {
      return ready ? songs : [];
    },
    onChange: function (fn) {
      changed = fn;
    }
  };
})();
