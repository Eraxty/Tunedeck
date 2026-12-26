var Updates = (function () {
  var DAY = 24 * 3600 * 1000,
    // under a day, so opening the app a bit earlier than yesterday still counts
    REMIND = 18 * 3600 * 1000,
    waiting = 0;

  function parts(v) {
    return String(v || '')
      .replace(/^v/i, '')
      .split('.')
      .map(function (n) {
        return parseInt(n, 10) || 0;
      });
  }

  function newer(a, b) {
    var x = parts(a),
      y = parts(b);

    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    }

    return false;
  }

  function known() {
    return Store.gget('update', null);
  }

  function available() {
    var k = known();

    return k && newer(k.version, CFG.version) ? k.version : null;
  }

  function check(force) {
    var k = known();

    if (!force && k && Date.now() - k.t < DAY) return Promise.resolve(available());

    return fetch('https://repo.webosbrew.org/api/apps/com.ice.tunedeck/releases/latest.json')
      .then(function (r) {
        if (!r.ok) throw new Error('Homebrew ' + r.status);
        return r.json();
      })
      .then(
        function (j) {
          if (!j || !j.manifest || !j.manifest.version) throw new Error('no release');
          Store.gset('update', { t: Date.now(), version: String(j.manifest.version) });
          return available();
        },
        function (e) {
          Log.add('update check', e.message);
          return available();
        }
      );
  }

  function tell(v) {
    UI.dialog(
      'Update TuneDeck',
      '<p>TuneDeck ' +
        v +
        ' is out. You have ' +
        CFG.version +
        '.</p><p class="dim">Please update it from the Homebrew Channel: open Homebrew Channel, choose TuneDeck and press Update.</p>',
      [{ label: 'OK', back: true }],
      {
        hold: 800,
        onClose: function () {
          Store.gset('updateTold', { version: v, t: Date.now() });
        }
      }
    );
  }

  function due(v) {
    var told = Store.gget('updateTold', null);

    return !told || told.version !== v || Date.now() - told.t >= REMIND;
  }

  // never on top of another box or the full player
  function remind() {
    var v = available();

    clearTimeout(waiting);
    if (!v || !due(v) || document.hidden) return;

    if (Focus.inLayer()) {
      waiting = setTimeout(remind, 1000);
      return;
    }

    tell(v);
  }

  function look() {
    clearTimeout(waiting);

    waiting = setTimeout(function () {
      check(false).then(remind);
    }, 8000);
  }

  // the tv can keep the app open for days, so look again whenever it comes back
  function start() {
    look();

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) clearTimeout(waiting);
      else look();
    });
  }

  return { start: start, check: check, available: available, newer: newer };
})();
