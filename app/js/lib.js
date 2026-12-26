var Lib = (function () {
  function liked(n) {
    return {
      kind: 'mine',
      view: 'liked',
      id: 'liked',
      liked: true,
      name: 'Liked Songs',
      libSub: 'Playlist · ' + (n == null ? '' : n + ' songs')
    };
  }

  function mineLocal(p) {
    var n = p.songs ? p.songs.length : (p.tracks || []).length;

    return {
      kind: 'mine',
      view: 'playlist',
      arg: p.id,
      id: p.id,
      name: p.name,
      cover: p.cover || (p.tracks && p.tracks[0] && p.tracks[0].album_cover_url) || '',
      libSub: (Library.ORIGIN[p.origin] || 'Playlist') + ' · ' + n + ' songs',
      sub: (Library.ORIGIN[p.origin] || 'Playlist') + ' · ' + n + ' songs'
    };
  }

  function libraryItems(filter) {
    filter = filter || 'all';

    var want = function (k) {
      return filter === 'all' || filter === k;
    };

    if (!SpotifyApi.linked()) {
      var out = want('playlists')
        ? [liked(Library.liked().length)].concat(Library.playlists().map(mineLocal))
        : [];

      if (want('albums'))
        out = out.concat(
          Library.saved().map(function (x) {
            x.libSub = (x.kind === 'album' ? 'Album · ' : 'Playlist · ') + x.owner;
            return x;
          })
        );

      if (want('artists'))
        out = out.concat(
          Library.following().map(function (x) {
            x.libSub = 'Artist';
            return x;
          })
        );

      return Promise.resolve(out);
    }

    var shows = want('shows')
      ? Cat.shows().catch(function () {
          return [];
        })
      : [];

    return Promise.all([
      want('playlists') ? Cat.playlists() : [],
      want('albums') ? Cat.albums() : [],
      want('artists') ? Cat.following() : [],
      shows
    ]).then(function (r) {
      var out = want('playlists') ? [liked(null)] : [];

      r[0].forEach(function (p) {
        p.libSub = 'Playlist · ' + p.owner;
        out.push(p);
      });

      r[1].forEach(function (a) {
        a.libSub = 'Album · ' + a.owner;
        out.push(a);
      });

      r[2].forEach(function (a) {
        a.libSub = 'Artist';
        out.push(a);
      });

      r[3].forEach(function (x) {
        x.libSub = 'Podcast · ' + x.owner;
        out.push(x);
      });

      return out;
    });
  }

  function editablePlaylists() {
    if (!SpotifyApi.linked())
      return Promise.resolve(
        Library.playlists()
          .filter(function (p) {
            return p.origin === 'local';
          })
          .map(function (p) {
            return { id: p.id, name: p.name, cover: p.cover, local: true };
          })
      );

    return Cat.playlists().then(function (l) {
      return l.filter(function (p) {
        return p.own;
      });
    });
  }

  function createPlaylist(name, first) {
    if (!SpotifyApi.linked()) {
      var p = Library.createPlaylist(name);

      if (first) Library.addToPlaylist(p.id, first);
      return Promise.resolve(p);
    }

    return SpotifyApi.call('POST', '/me/playlists', {
      name: name,
      public: false,
      description: 'Made on TuneDeck'
    }).then(function (p) {
      Cat.clear();

      return first
        ? addToPlaylist({ id: p.id }, first).then(function () {
            return p;
          })
        : p;
    });
  }

  // takes one song or many, resolves to how many went in
  function addToPlaylist(p, songs) {
    songs = [].concat(songs);

    if (!SpotifyApi.linked() || p.local)
      return Promise.resolve(Library.addToPlaylist(p.id, songs));

    var uris = songs
      .filter(function (t) {
        return t.src && t.src.source === 'spotify';
      })
      .map(function (t) {
        return t.uri;
      });

    if (!uris.length)
      return Promise.reject(new Error('Only Spotify songs can go in a Spotify playlist'));

    // spotify takes 100 at a time
    function send(from) {
      if (from >= uris.length) return uris.length;

      return SpotifyApi.call('POST', '/playlists/' + p.id + '/items', {
        uris: uris.slice(from, from + 100)
      }).then(function () {
        Cat.forgetCollection('playlist', p.id);
        return send(from + 100);
      });
    }

    return send(0);
  }

  return {
    libraryItems: libraryItems,
    editablePlaylists: editablePlaylists,
    createPlaylist: createPlaylist,
    addToPlaylist: addToPlaylist,
    liked: liked,
    mineLocal: mineLocal
  };
})();
