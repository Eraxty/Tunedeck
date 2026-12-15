// webos 4 is chrome 53: es2016 max, no ?. or object spread
var CFG = {
  appName: 'tunedeck',
  version: '0.6.10',
  audius: 'https://api.audius.co/v1',
  lrclib: 'https://lrclib.net/api',
  spotifyApi: 'https://api.spotify.com/v1',
  spotifyAuth: 'https://accounts.spotify.com',
  spotifyScopes:
    'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state ' +
    'user-read-currently-playing user-read-recently-played user-read-playback-position user-top-read user-follow-read user-library-read user-library-modify ' +
    'playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public',
  deviceName: 'TuneDeck TV',
  syncEveryMs: 6 * 3600 * 1000,
  genres: [
    'Electronic',
    'Hip-Hop/Rap',
    'Lo-Fi',
    'Pop',
    'R&B/Soul',
    'Alternative',
    'Ambient',
    'House',
    'Rock'
  ]
};
