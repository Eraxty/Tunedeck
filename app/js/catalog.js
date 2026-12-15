var Cat = (function () {
  function isSp() {
    return SpotifyApi.linked();
  }

  function imgs(list, big) {
    list = list || [];
    if (!list.length) return '';
    if (big) return list[0].url;

    var pick = list[list.length - 1].url;

    list.forEach(function (i) {
      if (i.height && i.height >= 200 && i.height <= 400) pick = i.url;
    });

    return pick;
  }

  function track(t, album) {
    if (!t || t.type === 'episode' || t.is_local) return null;

    var al = t.album || album || {};

    return {
      uri: t.uri,
      id: t.id,
      name: t.name,
      artist_names: (t.artists || []).map(function (a) {
        return a.name;
      }),
      artist_id: t.artists && t.artists[0] ? t.artists[0].id : null,
      album_name: al.name || '',
      album_id: al.id || null,
      album_cover_url: imgs(al.images),
      cover_big: imgs(al.images, true),
      cover_small: al.images && al.images.length ? al.images[al.images.length - 1].url : '',
      duration: t.duration_ms || 0,
      explicit: !!t.explicit,
      isrc: (t.external_ids && t.external_ids.isrc) || '',
      src: { source: 'spotify' }
    };
  }

  function album(a) {
    return {
      kind: 'album',
      id: a.id,
      uri: a.uri,
      name: a.name,
      owner: (a.artists || [])
        .map(function (x) {
          return x.name;
        })
        .join(', '),
      owner_id: a.artists && a.artists[0] ? a.artists[0].id : null,
      cover: imgs(a.images),
      cover_big: imgs(a.images, true),
      count: a.total_tracks || 0,
      year: (a.release_date || '').slice(0, 4),
      type: a.album_type || 'album',
      description: ''
    };
  }

  function playlist(p) {
    var me = SpotifyApi.cachedMe();

    return {
      kind: 'playlist',
      id: p.id,
      uri: p.uri,
      name: p.name,
      owner: p.owner ? p.owner.display_name || p.owner.id : '',
      owner_id: null,
      own: !!(me && p.owner && p.owner.id === me.id) || !!p.collaborative,
      cover: imgs(p.images),
      cover_big: imgs(p.images, true),
      count: (p.items || p.tracks || {}).total || 0,
      description: (p.description || '').replace(/<[^>]+>/g, '')
    };
  }

  function artist(a) {
    return {
      kind: 'artist',
      id: a.id,
      uri: a.uri,
      name: a.name,
      avatar: imgs(a.images),
      avatar_big: imgs(a.images, true),
      followers: null,
      genres: a.genres || []
    };
  }

  function show(s) {
    return {
      kind: 'show',
      id: s.id,
      uri: s.uri,
      name: s.name,
      owner: s.publisher || '',
      cover: imgs(s.images),
      cover_big: imgs(s.images, true),
      count: s.total_episodes || 0,
      description: (s.description || '').replace(/<[^>]+>/g, '')
    };
  }

  function episode(e, sh) {
    if (!e || !e.uri) return null;

    sh = e.show || sh || null;

    var rp = e.resume_point || {};

    return {
      uri: e.uri,
      id: e.id,
      name: e.name,
      episode: true,
      artist_names: [sh ? sh.name : niceDate(e.release_date)],
      show_id: sh ? sh.id : null,
      show_name: sh ? sh.name : '',
      album_name: '',
      release: e.release_date || '',
      date: niceDate(e.release_date),
      album_cover_url: imgs(e.images),
      cover_big: imgs(e.images, true),
      cover_small: e.images && e.images.length ? e.images[e.images.length - 1].url : '',
      duration: e.duration_ms || 0,
      explicit: !!e.explicit,
      resume_ms: rp.resume_position_ms || 0,
      played: !!rp.fully_played,
      src: { source: 'spotify' }
    };
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function niceDate(d) {
    if (!d) return '';

    var p = d.split('-');

    if (p.length < 3) return p[0];

    var s = MONTHS[Number(p[1]) - 1] + ' ' + Number(p[2]);

    return Number(p[0]) === new Date().getFullYear() ? s : s + ', ' + p[0];
  }

  function clean(list) {
    return list.filter(Boolean);
  }

  function lookupContext(x) {
    var path = x.kind === 'album' ? '/albums/' : x.kind === 'artist' ? '/artists/' : '/playlists/';

    return SpotifyApi.get(
      path +
        x.id +
        (x.kind === 'playlist'
          ? '?fields=id,uri,name,images,owner,description,collaborative,items.total,tracks.total'
          : '')
    ).then(
      function (d) {
        return x.kind === 'album' ? album(d) : x.kind === 'artist' ? artist(d) : playlist(d);
      },
      function (e) {
        return x.kind === 'playlist' && e.code !== 429 ? mix(x.id, x.art) : null;
      }
    );
  }

  function mix(id, cover) {
    var base = {
      kind: 'playlist',
      id: id,
      uri: 'spotify:playlist:' + id,
      name: 'Spotify mix',
      owner: 'Spotify',
      own: false,
      cover: cover || '',
      cover_big: cover || '',
      count: 0,
      description: '',
      mix: true
    };

    return fetch('https://open.spotify.com/oembed?url=spotify:playlist:' + id)
      .then(function (r) {
        return r.ok ? r.json() : {};
      })
      .then(
        function (j) {
          if (j.title) base.name = j.title;

          if (j.thumbnail_url && !cover) {
            base.cover = base.cover_big = j.thumbnail_url;
          }

          return base;
        },
        function () {
          return base;
        }
      );
  }

  function spAll(path, cap, map) {
    return SpotifyApi.getAll(path, cap).then(function (items) {
      return clean(items.map(map));
    });
  }

  var likedSet = {},
    likedLoaded = null;

  function loadLiked() {
    if (!likedLoaded)
      likedLoaded = spAll('/me/tracks?limit=50', 2000, function (i) {
        return track(i.track);
      }).then(
        function (ts) {
          likedSet = {};

          ts.forEach(function (t) {
            likedSet[t.uri] = 1;
          });

          return ts;
        },
        function (e) {
          likedLoaded = null;
          throw e;
        }
      );

    return likedLoaded;
  }

  var cache = {},
    usedKept = {};

  var KEEP = ['playlists', 'albums', 'following', 'shows', 'topA', 'topT', 'recent'];

  function memo(key, ms, fn) {
    var c = cache[key];

    if (c && Date.now() - c.t < ms) return c.p;

    var p = fn(),
      entry = { t: Date.now(), p: p };

    cache[key] = entry;

    p.catch(function () {
      if (cache[key] === entry) delete cache[key];
    });

    if (KEEP.indexOf(key) < 0) return p;

    var kept = usedKept[key] ? null : Store.get('cat:' + key, null);

    usedKept[key] = true;

    p.then(
      function (v) {
        Store.set('cat:' + key, v);
        if (cache[key] === entry) entry.p = p;
      },
      function () {}
    );

    if (!kept) return p;

    // show last launch's copy until the fresh one arrives
    entry.p = Promise.resolve(kept);
    return entry.p;
  }

  function forget(key) {
    delete cache[key];
    Store.set('cat:' + key, null);
  }

  function none() {
    return [];
  }

  function shuffle(list) {
    var out = list.slice();

    for (var i = out.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)),
        swap = out[i];

      out[i] = out[j];
      out[j] = swap;
    }

    return out;
  }

  function artistSongs(id, name) {
    var key = 'artistSongs:' + id,
      q = encodeURIComponent('artist:"' + name + '"');

    return memo(key, 3600000, function () {
      return Promise.all(
        [0, 10].map(function (off) {
          return SpotifyApi.get('/search?type=track&limit=10&offset=' + off + '&q=' + q).then(
            function (s) {
              return s.tracks.items;
            },
            none
          );
        })
      ).then(function (pages) {
        var seen = {};

        var songs = clean(
          [].concat
            .apply([], pages)
            .filter(function (t) {
              var mine =
                  t &&
                  t.artists &&
                  t.artists.some(function (x) {
                    return x.id === id;
                  }),
                title = t && t.name.toLowerCase();

              if (!mine || seen[title]) return false;
              seen[title] = 1;
              return true;
            })
            .map(function (t) {
              return track(t);
            })
        );

        if (!songs.length) delete cache[key];
        return songs;
      });
    });
  }

  function topTracks() {
    if (!isSp()) return Promise.resolve([]);

    return memo('topT', 600000, function () {
      return SpotifyApi.get('/me/top/tracks?limit=30&time_range=short_term').then(function (j) {
        return clean(
          j.items.map(function (t) {
            return track(t);
          })
        );
      });
    });
  }

  function recentLikes() {
    return memo('recentLikes', 600000, function () {
      return spAll('/me/tracks?limit=50', 50, function (i) {
        return track(i.track);
      });
    });
  }

  // spotify gives apps no radio, so mix the artist's songs with your own
  function radio(t) {
    var source = t.src && t.src.source,
      artistName = t.artist_names && t.artist_names[0],
      fromArtist = Promise.resolve([]),
      yours;

    if (source === 'spotify') {
      if (t.artist_id && artistName) fromArtist = artistSongs(t.artist_id, artistName);

      yours = Promise.all([topTracks().catch(none), recentLikes().catch(none)]).then(
        function (r) {
          return r[0].concat(r[1]);
        }
      );
    } else {
      if (t.artist_id) fromArtist = Sources.artistTracks(t.artist_id, 20).catch(none);
      yours = Promise.resolve(Library.liked());
    }

    return Promise.all([fromArtist, yours]).then(function (r) {
      var seen = {};

      function fresh(x) {
        if (!x || !x.src || x.src.source !== source || x.episode) return false;

        var name = (x.name + '|' + ((x.artist_names && x.artist_names[0]) || '')).toLowerCase();

        if (seen[x.uri] || seen[name]) return false;
        seen[x.uri] = 1;
        seen[name] = 1;
        return true;
      }

      fresh(t);

      var artist = shuffle(r[0]).filter(fresh).slice(0, 15),
        own = shuffle(r[1]).filter(fresh),
        out = [t].concat(artist.splice(0, 2));

      while (artist.length || own.length) {
        if (own.length) out.push(own.shift());
        if (artist.length) out.push(artist.shift());
      }

      return out.slice(0, 100);
    });
  }

  function fetchCollection(kind, id) {
    if (kind === 'album')
      return SpotifyApi.get('/albums/' + id).then(function (a) {
        var al = album(a),
          list = clean(
            ((a.tracks && a.tracks.items) || []).map(function (t) {
              return track(t, a);
            })
          );

        var next = a.tracks && a.tracks.next;

        if (!next) return { item: al, tracks: list };

        return SpotifyApi.getAll(next, 500).then(function (rest) {
          return {
            item: al,
            tracks: list.concat(
              clean(
                rest.map(function (t) {
                  return track(t, a);
                })
              )
            )
          };
        });
      });

    var MIXNOTE =
      'Spotify doesn’t let apps list the songs of its own mixes and playlists. Press Play to listen to it.';

    return SpotifyApi.get('/playlists/' + id).then(
      function (p) {
        var pl = playlist(p),
          snap = p.snapshot_id || null,
          items = p.items || p.tracks;

        if (!items || !items.items)
          return {
            item: pl,
            tracks: null,
            note:
              pl.owner === 'Spotify'
                ? MIXNOTE
                : 'Spotify only lets apps list the songs of playlists you own. Press Play to listen to it.'
          };

        var list = clean(
          items.items.map(function (i) {
            return track(i.item || i.track);
          })
        );

        if (!items.next) return { item: pl, tracks: list, snap: snap };

        return SpotifyApi.getAll(items.next, 1000).then(function (rest) {
          return {
            item: pl,
            snap: snap,
            tracks: list.concat(
              clean(
                rest.map(function (i) {
                  return track(i.item || i.track);
                })
              )
            )
          };
        });
      },
      function (e) {
        if (e.code !== 404 && e.code !== 403) throw e;

        return mix(id).then(function (m) {
          return { item: m, tracks: null, note: MIXNOTE };
        });
      }
    );
  }

  var COL_MAX = 15,
    COL_BYTES = 1500000,
    COL_CHECK = 60000,
    ALBUM_KEEP = 7 * 864e5,
    colMem = {},
    colLoading = {},
    prefetching = false;

  function colKey(kind, id) {
    return kind + ':' + id;
  }

  function colIndex() {
    return Store.get('colIndex', []) || [];
  }

  function keepCollection(key, entry) {
    var size = JSON.stringify(entry).length,
      used = 0,
      kept = [];

    // big playlists stay in memory only, localStorage is small
    if (size <= COL_BYTES / 3 && Store.set('col:' + key, entry)) {
      kept.push([key, size]);
      used = size;
    } else Store.set('col:' + key, null);

    colIndex().forEach(function (x) {
      if (x[0] === key) return;

      if (kept.length < COL_MAX && used + x[1] <= COL_BYTES) {
        kept.push(x);
        used += x[1];
      } else Store.set('col:' + x[0], null);
    });

    Store.set('colIndex', kept);

    var keys = kept.map(function (x) {
      return x[0];
    });

    Object.keys(colMem).forEach(function (k) {
      if (keys.indexOf(k) < 0) delete colMem[k];
    });

    colMem[key] = entry;
  }

  function storedCollection(key) {
    if (colMem[key]) return colMem[key];

    var entry = Store.get('col:' + key, null);

    if (entry && entry.v) {
      colMem[key] = entry;
      return entry;
    }

    return null;
  }

  function loadCollection(kind, id) {
    var key = colKey(kind, id);

    if (colLoading[key]) return colLoading[key];

    colLoading[key] = fetchCollection(kind, id).then(
      function (v) {
        var now = Date.now();

        delete colLoading[key];
        keepCollection(key, { t: now, checked: now, snap: v.snap || null, v: v });
        return v;
      },
      function (e) {
        delete colLoading[key];
        throw e;
      }
    );

    return colLoading[key];
  }

  function revalidate(kind, id, entry, onFresh) {
    var now = Date.now();

    if (now - (entry.checked || 0) < COL_CHECK) return;
    if (kind === 'album' && now - entry.t < ALBUM_KEEP) return;

    entry.checked = now;

    var changed =
      kind === 'playlist' && entry.snap
        ? SpotifyApi.get('/playlists/' + id + '?fields=snapshot_id').then(function (j) {
            return !j || j.snapshot_id !== entry.snap;
          })
        : Promise.resolve(true);

    changed
      .then(function (yes) {
        if (!yes) return;

        return loadCollection(kind, id).then(function (v) {
          if (onFresh && JSON.stringify(v) !== JSON.stringify(entry.v)) onFresh(v);
        });
      })
      .catch(function () {});
  }

  return {
    provider: function () {
      return isSp() ? 'spotify' : 'audius';
    },
    track: track,

    search: function (q) {
      if (!isSp())
        return Promise.all([
          Sources.searchTracks(q, 20),
          Sources.searchArtists(q, 10),
          Sources.searchPlaylists(q, 12)
        ]).then(function (r) {
          return {
            tracks: r[0],
            artists: r[1],
            albums: [],
            playlists: r[2],
            shows: [],
            episodes: []
          };
        });

      var e = encodeURIComponent(q);

      return Promise.all([
        SpotifyApi.get('/search?type=track,artist,album,playlist,show,episode&limit=10&q=' + e),
        SpotifyApi.get('/search?type=track&limit=10&offset=10&q=' + e).catch(function () {
          return {};
        })
      ]).then(function (r) {
        var a = r[0],
          more = (r[1].tracks && r[1].tracks.items) || [];

        return {
          tracks: clean(
            ((a.tracks && a.tracks.items) || []).concat(more).map(function (t) {
              return track(t);
            })
          ),
          artists: clean(
            ((a.artists && a.artists.items) || []).map(function (x) {
              return x && artist(x);
            })
          ),
          albums: clean(
            ((a.albums && a.albums.items) || []).map(function (x) {
              return x && album(x);
            })
          ),
          playlists: clean(
            ((a.playlists && a.playlists.items) || []).map(function (x) {
              return x && playlist(x);
            })
          ),
          shows: clean(
            ((a.shows && a.shows.items) || []).map(function (x) {
              return x && show(x);
            })
          ),
          episodes: clean(
            ((a.episodes && a.episodes.items) || []).map(function (x) {
              return episode(x);
            })
          )
        };
      });
    },

    show: function (id) {
      return SpotifyApi.get('/shows/' + id).then(function (s) {
        var sh = show(s),
          page = s.episodes || {};

        return {
          item: sh,
          episodes: clean(
            (page.items || []).map(function (x) {
              return episode(x, s);
            })
          ),
          next: page.next || null
        };
      });
    },

    moreEpisodes: function (url, item) {
      return SpotifyApi.get(url).then(function (page) {
        return {
          episodes: clean(
            (page.items || []).map(function (x) {
              return episode(x, item);
            })
          ),
          next: page.next || null
        };
      });
    },

    searchShows: function (q, n) {
      return memo('showSearch:' + q, 3600000, function () {
        var kept = Store.get('showSearch', {}),
          hit = kept[q];

        if (hit && Date.now() - hit.t < 86400000) return Promise.resolve(hit.v);

        return SpotifyApi.get(
          '/search?type=show&limit=' + Math.min(n || 10, 10) + '&q=' + encodeURIComponent(q)
        ).then(function (r) {
          var list = clean(
            ((r.shows && r.shows.items) || []).map(function (x) {
              return x && show(x);
            })
          );

          kept = Store.get('showSearch', {});
          kept[q] = { t: Date.now(), v: list };
          Store.set('showSearch', kept);
          return list;
        });
      });
    },

    shows: function () {
      if (!isSp()) return Promise.resolve([]);

      return memo('shows', 600000, function () {
        return spAll('/me/shows?limit=50', 200, function (i) {
          return i.show && show(i.show);
        });
      });
    },

    collection: function (kind, id, onFresh) {
      if (!isSp())
        return Promise.all([Sources.collection(id), Sources.collectionTracks(id)]).then(
          function (r) {
            return { item: r[0], tracks: r[1] };
          }
        );

      var entry = storedCollection(colKey(kind, id));

      if (!entry) return loadCollection(kind, id);

      revalidate(kind, id, entry, onFresh);
      return Promise.resolve(entry.v);
    },
    prefetch: function (kind, id) {
      if (!isSp() || prefetching || storedCollection(colKey(kind, id))) return;

      prefetching = true;

      function done() {
        prefetching = false;
      }

      loadCollection(kind, id).then(done, done);
    },
    forgetCollection: function (kind, id) {
      var key = colKey(kind, id);

      delete colMem[key];
      Store.set('col:' + key, null);
    },

    artist: function (id) {
      if (!isSp())
        return Promise.all([
          Sources.artist(id),
          Sources.artistTracks(id, 10),
          Sources.artistAlbums(id),
          Sources.artistPlaylists(id)
        ]).then(function (r) {
          return { artist: r[0], top: r[1], albums: r[2], singles: [], playlists: r[3] };
        });

      var bad = false,
        key = 'artistPage:' + id;

      return memo(key, 3600000, function () {
        return SpotifyApi.get('/artists/' + id).then(function (a) {
          var ar = artist(a);

          return Promise.all([
            artistSongs(id, a.name),
            spAll('/artists/' + id + '/albums?include_groups=album&limit=10', 40, album)
              .catch(function (e) {
                bad = true;
                Log.add('artist albums fail', e.code, e.message);
                return [];
              })
              .then(function (albums) {
                return spAll('/artists/' + id + '/albums?include_groups=single&limit=10', 40, album)
                  .catch(function (e) {
                    bad = true;
                    Log.add('artist singles fail', e.code, e.message);
                    return [];
                  })
                  .then(function (singles) {
                    return [albums, singles];
                  });
              })
          ]).then(function (r) {
            if (bad) delete cache[key];
            return { artist: ar, top: r[0], albums: r[1][0], singles: r[1][1], playlists: [] };
          });
        });
      });
    },

    artistInfo: function (id) {
      if (!isSp()) return Sources.artist(id);

      return memo('artist:' + id, 3600000, function () {
        return SpotifyApi.get('/artists/' + id).then(artist);
      });
    },
    checkLikedMany: function (tracks) {
      if (!isSp()) return Promise.resolve();

      var uris = tracks
          .filter(function (t) {
            return t && t.src && t.src.source === 'spotify';
          })
          .map(function (t) {
            return t.uri;
          }),
        chunks = [];

      for (var i = 0; i < uris.length; i += 20) chunks.push(uris.slice(i, i + 20));

      return Promise.all(
        chunks.map(function (c) {
          return SpotifyApi.get(
            '/me/library/contains?uris=' + encodeURIComponent(c.join(','))
          ).then(
            function (r) {
              if (Array.isArray(r))
                c.forEach(function (u, n) {
                  if (r[n]) likedSet[u] = 1;
                  else delete likedSet[u];
                });
            },
            function () {}
          );
        })
      );
    },

    liked: function () {
      return isSp() ? loadLiked() : Promise.resolve(Library.liked());
    },
    isLiked: function (t) {
      if (!t) return false;
      return t.src && t.src.source === 'spotify' ? !!likedSet[t.uri] : Library.isLiked(t);
    },
    toggleLike: function (t) {
      if (!(t.src && t.src.source === 'spotify')) return Promise.resolve(Library.toggleLike(t));

      var on = !likedSet[t.uri];

      if (on) likedSet[t.uri] = 1;
      else delete likedSet[t.uri];

      likedLoaded = null;

      return SpotifyApi.call(
        on ? 'PUT' : 'DELETE',
        '/me/library?uris=' + encodeURIComponent(t.uri)
      ).then(
        function () {
          return on;
        },
        function (e) {
          if (on) delete likedSet[t.uri];
          else likedSet[t.uri] = 1;

          throw e;
        }
      );
    },
    checkLiked: function (t) {
      if (!isSp() || !t || t.src.source !== 'spotify') return Promise.resolve(Library.isLiked(t));

      return SpotifyApi.get('/me/library/contains?uris=' + encodeURIComponent(t.uri)).then(
        function (r) {
          var on = Array.isArray(r) ? !!r[0] : false;

          if (on) likedSet[t.uri] = 1;
          else delete likedSet[t.uri];

          return on;
        },
        function () {
          return !!likedSet[t.uri];
        }
      );
    },
    isSaved: function (item) {
      return isSp()
        ? !!(cache.saved && cache.saved[item.uri])
        : Library.isSaved(item.kind, item.id);
    },
    toggleSaved: function (item) {
      if (!isSp()) return Promise.resolve(Library.toggleSaved(item));
      cache.saved = cache.saved || {};

      var on = !cache.saved[item.uri];

      if (on) cache.saved[item.uri] = 1;
      else delete cache.saved[item.uri];

      forget('albums');
      forget('following');
      forget('playlists');
      forget('shows');

      return SpotifyApi.call(
        on ? 'PUT' : 'DELETE',
        '/me/library?uris=' + encodeURIComponent(item.uri)
      ).then(function () {
        return on;
      });
    },
    loadSavedFlags: function (item) {
      if (!isSp() || !item.uri) return Promise.resolve(Library.isSaved(item.kind, item.id));

      return SpotifyApi.get('/me/library/contains?uris=' + encodeURIComponent(item.uri)).then(
        function (r) {
          cache.saved = cache.saved || {};

          var on = Array.isArray(r) && !!r[0];

          if (on) cache.saved[item.uri] = 1;
          else delete cache.saved[item.uri];

          return on;
        },
        function () {
          return false;
        }
      );
    },
    playlists: function () {
      if (!isSp()) return Promise.resolve(Library.playlists());

      return memo('playlists', 600000, function () {
        return spAll('/me/playlists?limit=50', 500, playlist);
      });
    },
    albums: function () {
      return isSp()
        ? memo('albums', 600000, function () {
            return spAll('/me/albums?limit=50', 300, function (i) {
              return album(i.album);
            });
          })
        : Promise.resolve(Library.saved());
    },
    following: function () {
      if (!isSp()) return Promise.resolve(Library.following());

      return memo('following', 600000, function () {
        var out = [];

        function page(url) {
          return SpotifyApi.get(url).then(function (j) {
            out = out.concat(clean(j.artists.items.map(artist)));
            return j.artists.next && out.length < 300 ? page(j.artists.next) : out;
          });
        }

        return page('/me/following?type=artist&limit=50');
      });
    },
    topArtists: function () {
      return isSp()
        ? memo('topA', 600000, function () {
            return SpotifyApi.get('/me/top/artists?limit=20&time_range=medium_term').then(
              function (j) {
                return clean(j.items.map(artist));
              }
            );
          })
        : Promise.resolve([]);
    },
    topTracks: topTracks,
    radio: radio,
    recent: function () {
      if (!isSp()) return Promise.resolve(Library.recent());

      return memo('recent', 300000, function () {
        return SpotifyApi.get('/me/player/recently-played?limit=50').then(function (j) {
          var seen = {},
            out = [];

          (j.items || []).forEach(function (i) {
            var c = i.context,
              t = i.track;

            if (c && /^spotify:(album|playlist|artist):/.test(c.uri)) {
              if (!seen[c.uri]) {
                seen[c.uri] = 1;

                out.push({
                  kind: c.type,
                  id: c.uri.split(':')[2],
                  uri: c.uri,
                  pending: true,
                  art: t && t.album ? imgs(t.album.images) : ''
                });
              }
            } else if (t && t.album && !seen[t.album.uri]) {
              seen[t.album.uri] = 1;
              out.push(album(t.album));
            }
          });

          var known = Store.get('ctxCache', {}),
            now = Date.now(),
            budget = 8;

          return Promise.all(
            out.slice(0, 16).map(function (x) {
              if (!x.pending) return x;

              var k = known[x.uri];

              if (k && now - k.t < 7 * 864e5) return k.v;
              if (budget-- <= 0) return null;

              return lookupContext(x).then(function (v) {
                if (v) {
                  known[x.uri] = { t: now, v: v };
                  Store.set('ctxCache', known);
                }

                return v;
              });
            })
          ).then(clean);
        });
      });
    },
    newFromArtists: function () {
      if (!isSp()) return Promise.resolve([]);

      return memo(
        'newrel',
        3600000,
        function () {
          var kept = Store.get('newrel', null);

          if (kept && Date.now() - kept.t < 43200000) return Promise.resolve(kept.v);

          return this.topArtists().then(function (as) {
            var lists = [],
              stop = false;

            return as
              .slice(0, 8)
              .reduce(function (p, a) {
                return p.then(function () {
                  if (stop) return;

                  return SpotifyApi.get(
                    '/artists/' + a.id + '/albums?include_groups=album,single&limit=3'
                  ).then(
                    function (j) {
                      lists.push(j.items.map(album));
                    },
                    function (e) {
                      if (e.code === 429) stop = true;
                    }
                  );
                });
              }, Promise.resolve())
              .then(function () {
                var all = [].concat.apply([], lists);

                all.sort(function (a, b) {
                  return b.year.localeCompare(a.year);
                });

                all = clean(all).slice(0, 20);
                if (!stop && all.length) Store.set('newrel', { t: Date.now(), v: all });
                return all;
              });
          });
        }.bind(this)
      );
    },
    clear: function () {
      KEEP.forEach(forget);

      colIndex().forEach(function (x) {
        Store.set('col:' + x[0], null);
      });

      Store.set('colIndex', []);
      colMem = {};
      cache = {};
      likedLoaded = null;
      likedSet = {};
    }
  };
})();
