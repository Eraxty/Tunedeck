// Tells you when a newer TuneDeck is out. The Homebrew Channel installs updates, but only if you open it, so
// once a day this asks GitHub for the latest release (one small request, no account needed) and says so once
// per new version. Settings shows the result too. Nothing is downloaded or installed from here.
var Updates = (function () {
  var DAY = 24 * 3600 * 1000;

  // 'v0.10.1' -> [0, 10, 1]; compares numerically, so 0.10 is newer than 0.9.
  function parts(v) { return String(v || '').replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; }); }
  function newer(a, b) {
    var x = parts(a), y = parts(b);
    for (var i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
    return false;
  }

  function known() { return Store.gget('update', null); }
  // The newest version if it is newer than this one, otherwise null.
  function available() { var k = known(); return k && newer(k.version, CFG.version) ? k.version : null; }

  function check(force) {
    var k = known();
    if (!force && k && Date.now() - k.t < DAY) return Promise.resolve(available());
    return fetch('https://api.github.com/repos/' + CFG.repo + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' } })
      .then(function (r) { if (!r.ok) throw new Error('GitHub ' + r.status); return r.json(); })
      .then(function (j) {
        if (!j || !j.tag_name || j.draft || j.prerelease) throw new Error('no release');
        Store.gset('update', { t: Date.now(), version: String(j.tag_name).replace(/^v/i, '') });
        return available();
      }, function (e) { Log.add('update check', e.message); return available(); });
  }

  // At start, a little after the home screen is up: one toast per new version, never again for the same one.
  function start() {
    setTimeout(function () {
      check(false).then(function (v) {
        if (!v || Store.gget('updateToldFor', null) === v) return;
        Store.gset('updateToldFor', v);
        UI.toast('TuneDeck ' + v + ' is out. Update it in the Homebrew Channel.');
      });
    }, 8000);
  }

  return { start: start, check: check, available: available, newer: newer };
})();
