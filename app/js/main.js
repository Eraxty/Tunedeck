Helper.removeOldHelper();
Library.load();

Profiles.start(function () {
  Log.add('profile', Profiles.current().name, SpotifyApi.linked() ? 'spotify' : 'audius');
  Ext.boot();
  UI.init();
  UI.resume();
  Playback.restore();
  Updates.start();
  Diag.probe();
  Awake.start();

  if (SpotifyApi.linked()) {
    SpotifyApi.me().catch(function (e) {
      UI.toast(e.message);
    });

    Playback.initSpotify().catch(function () {});
  }
});

(function reveal() {
  var shown = false;

  function show() {
    if (shown) return;
    shown = true;
    Log.add('shown', Math.round(performance.now()) + 'ms');

    requestAnimationFrame(function () {
      document.body.classList.remove('boot');
    });
  }

  if (!document.fonts || !document.fonts.load) return show();

  Promise.all(
    ['400', '600', '700', '800'].map(function (weight) {
      return document.fonts.load(weight + ' 22px Figtree');
    })
  ).then(show, show);

  setTimeout(show, 1000);
})();
