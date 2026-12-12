Helper.removeOldHelper();
Library.load();

Profiles.start(function () {
  Log.add('profile', Profiles.current().name, SpotifyApi.linked() ? 'spotify' : 'audius');
  Ext.boot();
  UI.init();
  UI.go('home');
  Playback.restore();
  Updates.start();
  Diag.probe();

  if (SpotifyApi.linked()) {
    SpotifyApi.me().catch(function (e) {
      UI.toast(e.message);
    });

    Playback.initSpotify().catch(function () {});
  }
});
