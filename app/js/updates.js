var Updates = (function () {
  var DAY = 24 * 3600 * 1000;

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

    return fetch('https://api.github.com/repos/' + CFG.repo + '/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' }
    })
      .then(function (r) {
        if (!r.ok) throw new Error('GitHub ' + r.status);
        return r.json();
      })
      .then(
        function (j) {
          if (!j || !j.tag_name || j.draft || j.prerelease) throw new Error('no release');
          Store.gset('update', { t: Date.now(), version: String(j.tag_name).replace(/^v/i, '') });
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
      [{ label: 'OK', back: true }]
    );
  }

  function start() {
    setTimeout(function () {
      check(false).then(function (v) {
        var told = Store.gget('updateTold', null);

        if (!v) return;
        if (told && told.version === v && Date.now() - told.t < DAY) return;

        Store.gset('updateTold', { version: v, t: Date.now() });
        tell(v);
      });
    }, 8000);
  }

  return { start: start, check: check, available: available, newer: newer };
})();
