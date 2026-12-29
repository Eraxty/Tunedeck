(function () {
  var h = UI.h,
    esc = UI.esc,
    $ = function (s, r) {
      return (r || document).querySelector(s);
    };

  function sp() {
    return SpotifyApi.linked();
  }

  function greeting() {
    var hr = new Date().getHours();

    return hr < 5
      ? 'Good night'
      : hr < 12
        ? 'Good morning'
        : hr < 18
          ? 'Good afternoon'
          : 'Good evening';
  }

  function chips(parent, list, active, onPick) {
    var row = h('div', 'chips');

    list.forEach(function (c) {
      var b = h('button', 'chip f' + (c[0] === active ? ' on' : ''), esc(c[1]));

      b.onclick = function () {
        onPick(c[0]);
      };

      row.appendChild(b);
    });

    parent.appendChild(row);
    return row;
  }

  function empty(root, title, text, btn) {
    var e = h('div', 'empty', '<h2>' + esc(title) + '</h2><p class="dim">' + esc(text) + '</p>');

    if (btn) {
      var b = h('button', 'pill primary f', esc(btn.label));

      b.onclick = btn.onClick;
      e.appendChild(b);
    }

    root.appendChild(e);
  }

  function trackCtx(name) {
    return { name: name };
  }

  var radioReq = 0;

  // falls back to the search results if the mix is slow or fails
  function playRadio(t, list, i, name) {
    if (!t || t.episode) return Playback.play(list, i, trackCtx(name));

    var req = ++radioReq,
      before = Playback.context(),
      started = false;

    function start(tracks, index, ctxName) {
      if (started || req !== radioReq || Playback.context() !== before) return;

      started = true;
      Playback.play(tracks, index, trackCtx(ctxName));
    }

    var slow = setTimeout(function () {
      start(list, i, name);
    }, 2500);

    Cat.radio(t).then(
      function (mix) {
        clearTimeout(slow);
        start(mix, 0, t.name + ' Radio');
      },
      function (e) {
        clearTimeout(slow);
        Log.add('radio', e.message);
        start(list, i, name);
      }
    );
  }

  function rememberArt(items) {
    var urls = [];

    items.forEach(function (it) {
      var url = it && (it.avatar || it.cover || it.album_cover_url || it.art);

      if (url && urls.indexOf(url) < 0) urls.push(url);
    });

    Store.gset('homeArt', urls);
  }

  UI.register('home', function (root, filter) {
    filter = filter || 'all';

    var show = function (k) {
      return filter === 'all' || filter === k;
    };

    var top = h('div', 'home-top');

    root.appendChild(top);
    top.appendChild(h('h1', 'greet', greeting()));

    chips(
      top,
      [
        ['all', 'All'],
        ['music', 'Music'],
        ['playlists', 'Playlists'],
        ['artists', 'Artists']
      ],
      filter,
      function (f) {
        UI.go('home', f, true);
      }
    );

    var tiles = h('div', 'tiles');

    root.appendChild(tiles);

    function fillTiles(list) {
      tiles.innerHTML = '';

      list.slice(0, 8).forEach(function (it) {
        tiles.appendChild(
          UI.tile(it, function () {
            UI.open(it);
          })
        );
      });

      UI.lazy(tiles);
    }

    if (sp()) {
      var recent = Cat.recent();

      Promise.all([recent, Cat.playlists()])
        .then(function (r) {
          var list = [Lib.liked()].concat(r[0], r[1]);

          fillTiles(list);
          rememberArt(list.slice(0, 8).concat(r[0].slice(0, 8)));
        })
        .catch(function (e) {
          fillTiles([Lib.liked()]);
          UI.toast(e.message);
        });

      if (show('playlists')) UI.shelf(root, 'Jump back in', recent, { over: 'Recents' });

      if (show('music'))
        UI.shelf(root, 'Your top songs', Cat.topTracks(), {
          over: 'On repeat',
          ctx: trackCtx('Your top songs')
        });

      if (show('artists')) UI.shelf(root, 'Your favourite artists', Cat.topArtists());

      if (show('music'))
        UI.shelf(root, 'New from artists you love', Cat.newFromArtists(), {
          over: 'Fresh releases'
        });

      if (show('playlists'))
        UI.shelf(root, 'Your playlists', Cat.playlists(), {
          more: function () {
            UI.go('library', 'playlists');
          }
        });

      if (show('music'))
        UI.shelf(root, 'Saved albums', Cat.albums(), {
          more: function () {
            UI.go('library', 'albums');
          }
        });

      if (show('artists')) UI.shelf(root, 'Artists you follow', Cat.following());
      return;
    }

    var quick = [Lib.liked(Library.liked().length)].concat(
      Library.recent(),
      Library.playlists().map(Lib.mineLocal)
    );

    fillTiles(quick);

    var trendingPl = Sources.trendingPlaylists(16);

    if (quick.length < 8)
      trendingPl.then(
        function (l) {
          fillTiles(quick.concat(l));
        },
        function () {}
      );

    if (Library.recent().length && show('playlists'))
      UI.shelf(root, 'Jump back in', Library.recent(), { over: 'Recents' });

    if (show('playlists') && Library.playlists().length)
      UI.shelf(root, 'Your playlists', Library.playlists().map(Lib.mineLocal));

    var trending = Sources.trending(null, 20);

    if (show('music'))
      UI.shelf(root, 'Trending this week', trending, {
        over: 'On Audius',
        ctx: trackCtx('Trending this week')
      });

    if (show('playlists')) UI.shelf(root, 'Trending playlists', trendingPl);

    if (show('music'))
      UI.shelf(root, 'Underground', Sources.underground(20), {
        over: 'Fresh finds',
        ctx: trackCtx('Underground')
      });

    if (show('music'))
      CFG.genres.slice(0, 5).forEach(function (g) {
        UI.shelf(root, g, Sources.trending(g, 16), {
          over: 'Genre',
          ctx: trackCtx(g)
        });
      });
  });

  var lastQuery = '',
    searchCache = {},
    cacheKeys = [];

  function cachedSearch(q) {
    var key = Cat.provider() + ':' + q.trim().toLowerCase(),
      hit = searchCache[key];

    if (hit && Date.now() - hit.t < 300000) return hit.p;

    var p = Cat.search(q);

    searchCache[key] = { t: Date.now(), p: p };
    cacheKeys.push(key);
    if (cacheKeys.length > 30) delete searchCache[cacheKeys.shift()];

    p.catch(function () {
      if (searchCache[key] && searchCache[key].p === p) delete searchCache[key];
    });

    return p;
  }

  function recentKey(it) {
    return it.uri || (it.kind || 'track') + ':' + it.id;
  }

  function recentSearches() {
    return Store.get('recentSearch', []);
  }

  function remember(it) {
    var keep = {};

    Object.keys(it).forEach(function (k) {
      if (k.charAt(0) !== '_') keep[k] = it[k];
    });

    var key = recentKey(keep),
      list = recentSearches().filter(function (x) {
        return recentKey(x) !== key;
      });

    list.unshift(keep);
    Store.set('recentSearch', list.slice(0, 8));
  }

  function episodeInfo(t) {
    var p = Playback.episodePos(t),
      date = t.date || '',
      mins = Math.max(1, Math.round((p.dur - p.pos) / 60000)),
      sep = date ? ' · ' : '',
      left = mins < 60 ? mins + ' min' : Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min';

    if (p.played) return date + sep + 'Played';
    if (p.pos > 5000 && p.dur) return date + sep + left + ' left';
    return date;
  }

  UI.register('search', function (root) {
    var wrap = h('div', 'search-wrap');

    root.appendChild(wrap);

    var left = h('div', 'search-left'),
      right = h('div', 'search-right');

    wrap.appendChild(left);
    wrap.appendChild(right);

    var field = h(
      'div',
      'search-field',
      Icon('search', 30) + '<span class="sq"></span><span class="caret"></span>'
    );

    left.appendChild(field);

    var qEl = $('.sq', field),
      timer = null,
      seq = 0,
      hasResults = false,
      shownResults = null;

    function set(v, now) {
      lastQuery = v;
      qEl.textContent = v || '';
      field.classList.toggle('empty', !v);
      clearTimeout(timer);

      if (now) return run(v);

      timer = setTimeout(function () {
        run(v);
      }, 250);
    }

    var kb = Keyboard.create({ value: lastQuery, onChange: set });

    kb.querySelector('.key').classList.add('default');
    left.appendChild(kb);
    left.appendChild(h('p', 'dim small hint', 'Tip: the number keys on your remote type too.'));

    document.onkeydown = function (e) {
      if (UI.current() === 'search' && !Focus.inLayer() && kb.typeKey(e)) e.preventDefault();
    };

    function openRecent(it) {
      remember(it);
      if (it.kind) UI.open(it);
      else playRadio(it, [it], 0, 'Search');
    }

    function recentRow() {
      var list = recentSearches();

      if (!list.length) return;

      var head = h('div', 'recent-head', '<h2 class="rh">Recent searches</h2>'),
        clear = h('button', 'chip small f', 'Clear');

      clear.onclick = function () {
        Store.set('recentSearch', []);
        browse();
        Focus.first(right);
      };

      head.appendChild(clear);
      right.appendChild(head);

      var row = h('div', 'recent-chips');

      list.forEach(function (it) {
        var art = it.kind === 'artist' ? it.avatar : it.cover || it.album_cover_url,
          b = h(
            'button',
            'rchip f',
            '<span class="rc-art' +
              (it.kind === 'artist' ? ' round' : '') +
              '"' +
              UI.bg(art) +
              '></span><span class="rc-name">' +
              esc(it.name) +
              '</span>'
          );

        b.onclick = function () {
          openRecent(it);
        };

        row.appendChild(b);
      });

      right.appendChild(row);
      UI.lazy(row);
    }

    function browse() {
      hasResults = false;
      shownResults = null;
      right.classList.remove('stale');
      right.innerHTML = '';
      recentRow();
      right.appendChild(h('h2', 'rh', 'Browse all'));

      var g = h('div', 'genres');

      right.appendChild(g);

      var COL = [
        '#dc148c',
        '#006450',
        '#8400e7',
        '#1e3264',
        '#e8115b',
        '#148a08',
        '#bc5900',
        '#503750',
        '#0d73ec'
      ];

      if (sp()) {
        var pod = h('button', 'genre f', '<span>Podcasts</span>');

        pod.style.backgroundColor = '#27856a';

        pod.onclick = function () {
          UI.go('podcasts');
        };

        g.appendChild(pod);
      }

      CFG.genres.forEach(function (name, i) {
        var b = h('button', 'genre f', '<span>' + esc(name) + '</span>');

        b.style.backgroundColor = COL[i % COL.length];

        b.onclick = function () {
          UI.go('genre', name);
        };

        g.appendChild(b);
      });
    }

    function topResult(r, v) {
      var q = v.toLowerCase().trim(),
        artist = r.artists[0],
        show = r.shows[0];

      if (artist && artist.name.toLowerCase() === q) return artist;
      if (show && show.name.toLowerCase() === q) return show;
      if (artist && !r.tracks[0]) return artist;
      return r.tracks[0] || r.albums[0] || show;
    }

    function kindLabel(it) {
      if (it.kind === 'artist') return 'Artist';
      if (it.kind === 'album') return 'Album';
      if (it.kind === 'show') return 'Podcast';
      return 'Song';
    }

    function render(r, v) {
      right.classList.remove('stale');
      if (r === shownResults) return;
      shownResults = r;
      right.innerHTML = '';

      var nothing =
        !r.tracks.length &&
        !r.artists.length &&
        !r.albums.length &&
        !r.playlists.length &&
        !r.shows.length &&
        !r.episodes.length;

      if (nothing) {
        hasResults = false;
        shownResults = null;

        right.appendChild(
          h(
            'p',
            'dim pad',
            'No results for “' + esc(v) + '”. Check the spelling, or try fewer words.'
          )
        );

        return;
      }

      hasResults = true;

      var lead = h('div', 'lead-row');

      right.appendChild(lead);

      var best = topResult(r, v);

      if (best) {
        var tb = h(
          'button',
          'top-result f',
          '<div class="tr-art' +
            (best.kind === 'artist' ? ' round' : '') +
            '"' +
            UI.bg(best.avatar || best.cover || best.album_cover_url) +
            '></div><div class="tr-text"><div class="tr-name">' +
            esc(best.name) +
            '</div>' +
            '<div class="tr-sub"><span class="chip-sm">' +
            kindLabel(best) +
            '</span> ' +
            esc(
              best.kind === 'artist'
                ? ''
                : best.artist_names
                  ? best.artist_names.join(', ')
                  : best.owner
            ) +
            '</div></div><div class="play-badge">' +
            Icon('play', 28) +
            '</div>'
        );

        if (best.kind)
          tb.onclick = function () {
            remember(best);
            UI.open(best);
          };
        else
          UI.songBtn(tb, best, function () {
            remember(best);
            playRadio(best, r.tracks, 0, 'Search: ' + v);
          });

        var lw = h('div', 'lead-left', '<h2>Top result</h2>');

        lw.appendChild(tb);
        lead.appendChild(lw);
      }

      if (r.tracks.length) {
        var sw = h('div', 'lead-songs', '<h2>Songs</h2>');

        lead.appendChild(sw);

        UI.trackList(sw, r.tracks.slice(0, 4), {
          compact: true,
          onPick: function (i) {
            remember(r.tracks[i]);
            playRadio(r.tracks[i], r.tracks, i, 'Search: ' + v);
          }
        });
      }

      var shelfOpts = { onOpen: remember };

      if (r.artists.length) UI.shelf(right, 'Artists', r.artists, shelfOpts);
      if (r.albums.length) UI.shelf(right, 'Albums', r.albums, shelfOpts);
      if (r.playlists.length) UI.shelf(right, 'Playlists', r.playlists, shelfOpts);
      if (r.shows.length) UI.shelf(right, 'Podcasts', r.shows, shelfOpts);

      if (r.episodes.length) {
        var eps = h('section', 'shelf', '<div class="shelf-head"><h2>Episodes</h2></div>');

        right.appendChild(eps);

        UI.trackList(eps, r.episodes.slice(0, 6), {
          compact: true,
          noLike: true,
          albumCol: 'Released',
          col: episodeInfo,
          onPick: function (i) {
            var ep = r.episodes[i];

            remember(ep);
            Playback.play([ep], 0, trackCtx('Search: ' + v));
          }
        });
      }

      if (r.tracks.length > 4) {
        var more = h('section', 'shelf', '<div class="shelf-head"><h2>More songs</h2></div>');

        right.appendChild(more);

        UI.trackList(more, r.tracks.slice(4), {
          compact: true,
          onPick: function (i) {
            remember(r.tracks[i + 4]);
            playRadio(r.tracks[i + 4], r.tracks, i + 4, 'Search: ' + v);
          }
        });
      }

      UI.lazy(right);
    }

    function run(v) {
      var my = ++seq;

      if (!v.trim()) return browse();

      if (hasResults) right.classList.add('stale');
      else right.innerHTML = '<p class="dim pad">Searching for “' + esc(v) + '”…</p>';

      cachedSearch(v).then(
        function (r) {
          if (my !== seq) return;
          render(r, v);
        },
        function (e) {
          if (my !== seq) return;
          hasResults = false;
          shownResults = null;
          right.classList.remove('stale');
          right.innerHTML = '<p class="dim pad">' + esc(e.message) + '</p>';
        }
      );
    }

    set(lastQuery, true);
  });

  var PODCAST_TOPICS = [
    ['Popular podcasts', 'podcast'],
    ['Comedy', 'comedy podcast'],
    ['True crime', 'true crime'],
    ['News', 'daily news'],
    ['Technology', 'technology podcast'],
    ['Health & fitness', 'health podcast'],
    ['Business', 'business podcast'],
    ['Sports', 'sports podcast'],
    ['Learn something', 'history podcast']
  ];

  UI.register('podcasts', function (root) {
    root.appendChild(h('h1', 'page-title', 'Podcasts'));

    if (sp()) UI.shelf(root, 'Your podcasts', Cat.shows(), { over: 'Following' });

    var chain = Promise.resolve();

    // one at a time, avoids 429s
    PODCAST_TOPICS.forEach(function (t) {
      var p = chain.then(function () {
        return Cat.searchShows(t[1], 10);
      });

      chain = p.catch(function () {});
      UI.shelf(root, t[0], p);
    });
  });

  UI.register('genre', function (root, name) {
    root.appendChild(h('h1', 'page-title', esc(name)));

    if (sp()) {
      Cat.search(name).then(
        function (r) {
          UI.shelf(root, name + ' playlists', r.playlists);
          UI.shelf(root, 'Albums', r.albums);
          UI.shelf(root, 'Artists', r.artists);

          if (r.tracks.length) {
            var s = h('section', 'shelf', '<div class="shelf-head"><h2>Songs</h2></div>');

            root.appendChild(s);

            UI.trackList(s, r.tracks, {
              onPick: function (i) {
                Playback.play(r.tracks, i, trackCtx(name));
              }
            });
          }

          UI.lazy(root);
          Focus.first(root);
        },
        function (e) {
          root.appendChild(h('p', 'dim pad', esc(e.message)));
        }
      );

      return;
    }

    UI.shelf(root, 'Trending in ' + name, Sources.trending(name, 30), {
      ctx: trackCtx(name)
    });
    UI.shelf(root, name + ' playlists', Sources.searchPlaylists(name, 16));
  });

  UI.register('library', function (root, tab) {
    tab = tab || 'all';

    var head = h('div', 'lib-head', '<h1>Your Library</h1>');

    root.appendChild(head);

    var nb = h('button', 'pill f', Icon('plus', 26) + '<span>Create playlist</span>');

    nb.onclick = function () {
      UI.askText('Name your playlist', 'My playlist', 'Create', function (n) {
        Lib.createPlaylist(n).then(
          function () {
            UI.toast('Created ' + n);
            UI.buildLibrary();
            UI.refresh();
          },
          function (e) {
            UI.toast(e.message);
          }
        );
      });
    };

    head.appendChild(nb);

    var tabs = [
      ['all', 'All'],
      ['playlists', 'Playlists'],
      ['albums', 'Albums'],
      ['artists', 'Artists']
    ];

    if (sp()) tabs.push(['shows', 'Podcasts']);

    chips(root, tabs, tab, function (t) {
      UI.go('library', t, true);
    });

    var grid = h('div', 'grid');

    root.appendChild(grid);
    grid.appendChild(h('p', 'dim pad', 'Loading…'));

    Lib.libraryItems(tab).then(
      function (items) {
        grid.innerHTML = '';

        if (!items.length)
          return grid.appendChild(
            h(
              'p',
              'dim pad',
              tab === 'shows'
                ? 'No podcasts yet. Search for one and press Follow.'
                : 'Nothing here yet. Save albums, follow artists or create a playlist.'
            )
          );

        items.forEach(function (it) {
          grid.appendChild(
            UI.card(it, function () {
              UI.open(it);
            })
          );
        });

        UI.lazy(grid);
      },
      function (e) {
        grid.innerHTML = '<p class="dim pad">' + esc(e.message) + '</p>';
      }
    );
  });

  UI.register('liked', function (root) {
    var act = UI.pageHeader(root, {
      over: 'Playlist',
      title: 'Liked Songs',
      liked: true,
      sub: esc(Profiles.current().name),
      tint: false
    });

    $('.phead', root).style.setProperty('--tint', '#3f2a8c');

    var body = h('div');

    root.appendChild(body);
    body.appendChild(h('p', 'dim pad', 'Loading…'));

    Cat.liked().then(
      function (tracks) {
        body.innerHTML = '';

        $('.psub', root).innerHTML =
          '<b>' + esc(Profiles.current().name) + '</b> · ' + tracks.length + ' songs';

        var ctx = {
          name: 'Liked Songs',
          kind: 'mine',
          view: 'liked',
          id: 'liked'
        };

        if (!tracks.length)
          return empty(
            body,
            'Songs you like will appear here',
            'Save songs by pressing the heart.'
          );

        UI.playBtn(act, ctx, function () {
          Playback.play(tracks, null, ctx);
        });

        UI.shuffleBtn(act);

        UI.addBtn(act, function () {
          return tracks;
        });

        UI.trackList(body, tracks, {
          onPick: function (i) {
            Playback.play(tracks, i, ctx);
          }
        });

        Focus.first(root);
      },
      function (e) {
        body.innerHTML = '<p class="dim pad">' + esc(e.message) + '</p>';
      }
    );
  });

  UI.register('playlist', function (root, id) {
    var p = Library.getPlaylist(id);

    if (!p) return empty(root, 'Playlist not found', 'It may have been removed.');

    var local = p.origin === 'local',
      songs = p.songs || [];

    var tracks = local
      ? p.tracks
      : songs.map(function (s) {
          return {
            name: s.name,
            artist_names: [s.artist],
            album_name: s.album,
            duration: s.duration,
            cover_small: s.cover
          };
        });

    var ctx = {
      kind: 'mine',
      view: 'playlist',
      arg: p.id,
      id: p.id,
      name: p.name,
      cover: p.cover || ''
    };

    var act = UI.pageHeader(root, {
      over: Library.ORIGIN[p.origin] || 'Playlist',
      title: p.name,
      cover: p.cover || (tracks[0] && tracks[0].album_cover_url),
      sub:
        '<b>' +
        esc(Profiles.current().name) +
        '</b> · ' +
        tracks.length +
        ' songs' +
        (local ? '' : ' · <span class="found">finding playable versions…</span>')
    });

    var found = local
      ? tracks
      : songs.map(function (s) {
          var t = Library.cached(s);

          return t ? withOrig(t, s) : t;
        });

    function playFrom(i) {
      var q = found.filter(Boolean);

      if (!q.length)
        return UI.toast(local ? 'This playlist is empty' : 'No playable versions found yet');

      if (i == null) return Playback.play(q, null, ctx);

      Playback.play(q, Math.max(0, found[i] ? q.indexOf(found[i]) : 0), ctx);
      if (!found[i]) UI.toast('That song isn’t available, playing the next one');
    }

    UI.playBtn(act, ctx, function () {
      playFrom(null);
    });

    UI.shuffleBtn(act);

    if (tracks.length)
      UI.addBtn(
        act,
        function () {
          return found;
        },
        p.id
      );

    UI.actionBtn(act, 'trash', 'Remove', function () {
      UI.dialog(
        'Remove “' + p.name + '”?',
        '<p class="dim">' +
          (local ? 'This deletes the playlist.' : 'It comes back the next time you import.') +
          '</p>',
        [
          { label: 'Cancel' },
          {
            label: 'Remove',
            onClick: function () {
              Library.removePlaylist(p.id);
              UI.go('library');
            }
          }
        ]
      );
    });

    if (!tracks.length)
      return empty(root, 'Nothing here yet', 'Add songs with the + button next to any song.');

    var list = UI.trackList(root, tracks, { onPick: playFrom, noLike: !local });

    if (local) return;

    found.forEach(function (t, i) {
      if (t === null) list.mark(i, true);
    });

    var job = Library.resolve(songs, function (i, t) {
      found[i] = t ? withOrig(t, songs[i]) : null;
      list.mark(i, !t);
    });

    job.then(function () {
      var el = $('.found', root);

      if (el) el.textContent = found.filter(Boolean).length + ' of ' + songs.length + ' playable';
    });

    root._cleanup = job.stop;
  });

  function withOrig(t, s) {
    var c = {};

    for (var k in t) c[k] = t[k];
    c.orig = s;
    return c;
  }

  UI.register('collection', function (root, arg) {
    root.appendChild(h('div', 'loading-head'));

    function focusIndex() {
      var cur = Focus.current;

      if (!cur || !root.contains(cur)) return -1;
      return [].indexOf.call(root.querySelectorAll('.f'), cur);
    }

    function refresh(r) {
      if (!document.body.contains(root)) return;

      var at = focusIndex();

      render(r, true);
      if (at < 0) return;

      var el = root.querySelectorAll('.f')[at];

      if (el) Focus.set(el);
      else Focus.first(root);
    }

    function render(r, again) {
      var c = r.item,
        tracks = r.tracks,
        ctx = {
          kind: c.kind,
          id: c.id,
          uri: c.uri,
          name: c.name,
          cover: c.cover
        };

      root.innerHTML = '';

      var total = (tracks || []).reduce(function (a, t) {
        return a + t.duration;
      }, 0);

      var n = tracks ? tracks.length : c.count,
        sub =
          '<b>' +
          esc(c.owner) +
          '</b>' +
          (c.year ? ' · ' + c.year : '') +
          (n ? ' · ' + n + ' songs' : '') +
          (total ? ' · ' + Math.round(total / 60000) + ' min' : '');

      var act = UI.pageHeader(root, {
        over: c.kind === 'album' ? (c.type === 'single' ? 'Single' : 'Album') : 'Playlist',
        title: c.name,
        cover: c.cover_big || c.cover,
        desc: (c.description || '').slice(0, 180),
        sub: sub
      });

      UI.playBtn(act, ctx, function () {
        if (tracks && tracks.length) Playback.play(tracks, null, ctx);
        else if (c.uri) Playback.playContext(ctx);
      });

      UI.shuffleBtn(act);

      var sv = UI.actionBtn(act, 'plus', 'Save', function () {
        Cat.toggleSaved(c).then(
          function (on) {
            paintSave(on);
            UI.toast(on ? 'Saved to Your Library' : 'Removed from Your Library');
            UI.buildLibrary();
          },
          function (e) {
            UI.toast(e.message);
          }
        );
      });

      function paintSave(on) {
        sv.innerHTML =
          Icon(on ? 'check' : 'plus', 30) + '<span>' + (on ? 'Saved' : 'Save') + '</span>';

        sv.classList.toggle('on', on);
      }

      Cat.loadSavedFlags(c).then(paintSave);

      if (tracks && tracks.length)
        UI.addBtn(
          act,
          function () {
            return tracks;
          },
          c.id
        );

      if (c.owner_id)
        UI.actionBtn(act, 'user', c.owner, function () {
          UI.go('artist', c.owner_id);
        });

      if (!tracks) {
        empty(
          root,
          c.mix ? 'Made for you by Spotify' : 'Songs aren’t listed for this playlist',
          r.note || ''
        );
      } else
        UI.trackList(root, tracks, {
          onPick: function (i) {
            Playback.play(tracks, i, ctx);
          },
          noCover: c.kind === 'album',
          noAlbum: c.kind === 'album'
        });

      UI.lazy(root);
      if (!again) Focus.first(root);
    }

    Cat.collection(arg.kind, arg.id, refresh).then(render, function (e) {
      root.innerHTML = '';
      empty(root, 'Couldn’t open this', e.message, {
        label: 'Go back',
        onClick: UI.back
      });
      Focus.first(root);
    });
  });

  function resumeIndex(eps) {
    var best = 0,
      bestAt = 0;

    eps.forEach(function (t, i) {
      var p = Playback.episodePos(t);

      if (!p.played && p.pos > 5000 && (p.at || 0) > bestAt) {
        best = i;
        bestAt = p.at || 1;
      }
    });

    return best;
  }

  UI.register('show', function (root, id) {
    root.appendChild(h('div', 'loading-head'));

    Cat.show(id).then(
      function (r) {
        var s = r.item,
          eps = r.episodes,
          next = r.next,
          ctx = {
            kind: 'show',
            id: s.id,
            uri: s.uri,
            name: s.name,
            cover: s.cover
          };

        root.innerHTML = '';

        var act = UI.pageHeader(root, {
          over: 'Podcast',
          title: s.name,
          cover: s.cover_big || s.cover,
          desc: s.description.slice(0, 180),
          sub: '<b>' + esc(s.owner) + '</b>' + (s.count ? ' · ' + s.count + ' episodes' : '')
        });

        UI.playBtn(act, ctx, function () {
          if (eps.length) Playback.play(eps, resumeIndex(eps), ctx);
        });

        var sv = UI.actionBtn(act, 'plus', 'Follow', function () {
          Cat.toggleSaved(s).then(
            function (on) {
              paintSave(on);
              UI.toast(on ? 'Saved to Your Library' : 'Removed from Your Library');
              UI.buildLibrary();
            },
            function (e) {
              UI.toast(e.message);
            }
          );
        });

        function paintSave(on) {
          sv.innerHTML =
            Icon(on ? 'check' : 'plus', 30) + '<span>' + (on ? 'Following' : 'Follow') + '</span>';

          sv.classList.toggle('on', on);
        }

        Cat.loadSavedFlags(s).then(paintSave);

        var box = h('div', 'episodes');

        root.appendChild(box);

        var list = null;

        function draw() {
          box.innerHTML = '';

          if (!eps.length) {
            box.appendChild(h('p', 'dim pad', 'No episodes yet.'));
            return;
          }

          list = UI.trackList(box, eps, {
            noLike: true,
            albumCol: 'Released',
            col: episodeInfo,
            onPick: function (i) {
              Playback.play(eps, i, ctx);
            }
          });

          if (next) {
            var mb = h('button', 'pill f more-eps', 'More episodes');

            mb.onclick = function () {
              var from = eps.length;

              mb.textContent = 'Loading…';

              Cat.moreEpisodes(next, s).then(
                function (m) {
                  eps = eps.concat(m.episodes);
                  next = m.next;
                  draw();

                  list.focusIndex(from);
                },
                function (e) {
                  mb.textContent = 'More episodes';
                  UI.toast(e.message);
                }
              );
            };

            box.appendChild(mb);
          }

          UI.lazy(box);
        }

        draw();
        Focus.first(root);
      },
      function (e) {
        root.innerHTML = '';
        empty(root, 'Couldn’t open this podcast', e.message, {
          label: 'Go back',
          onClick: UI.back
        });
        Focus.first(root);
      }
    );
  });

  UI.register('artist', function (root, id) {
    root.appendChild(h('div', 'loading-head'));

    Cat.artist(id).then(
      function (r) {
        var a = r.artist,
          top = r.top,
          ctx = {
            kind: 'artist',
            id: a.id,
            uri: a.uri,
            name: a.name,
            cover: a.avatar
          };

        root.innerHTML = '';

        var act = UI.pageHeader(root, {
          over: 'Artist',
          title: a.name,
          cover: a.avatar_big || a.avatar,
          round: true,
          sub:
            a.genres && a.genres.length
              ? esc(a.genres.slice(0, 3).join(' · '))
              : a.followers
                ? UI.count(a.followers) + ' followers'
                : '',
          desc: (a.bio || '').slice(0, 160)
        });

        UI.playBtn(act, ctx, function () {
          if (a.uri) Playback.playContext(ctx);
          else if (top.length) Playback.play(top, 0, ctx);
        });

        var fb = UI.actionBtn(act, 'plus', 'Follow', function () {
          Cat.toggleSaved(a).then(
            function (on) {
              paint(on);
              UI.toast(on ? 'Following ' + a.name : 'Unfollowed ' + a.name);
              UI.buildLibrary();
            },
            function (e) {
              UI.toast(e.message);
            }
          );
        });

        function paint(on) {
          fb.innerHTML =
            Icon(on ? 'check' : 'plus', 30) + '<span>' + (on ? 'Following' : 'Follow') + '</span>';

          fb.classList.toggle('on', on);
        }

        Cat.loadSavedFlags(a).then(paint);

        if (top.length) {
          var sec = h('section', 'shelf', '<div class="shelf-head"><h2>Popular</h2></div>');

          root.appendChild(sec);

          UI.trackList(sec, top.slice(0, 10), {
            onPick: function (i) {
              Playback.play(top, i, { name: a.name });
            }
          });
        }

        var newest = function (l) {
          return l.slice().sort(function (x, y) {
            return y.year.localeCompare(x.year);
          });
        };

        if (r.albums.length)
          UI.shelf(root, 'Albums', newest(r.albums), {
            over: r.albums.length + ' albums'
          });

        if (r.singles.length)
          UI.shelf(root, 'Singles and EPs', newest(r.singles), {
            over: r.singles.length + ' releases'
          });

        if (SpotifyApi.linked() && !r.albums.length && !r.singles.length)
          empty(
            root,
            'Releases didn’t load',
            'Spotify is limiting requests right now. Open this artist again in a minute.'
          );

        if (r.playlists.length) UI.shelf(root, 'Playlists', r.playlists);
        UI.lazy(root);
        Focus.first(root);
      },
      function (e) {
        root.innerHTML = '';
        empty(root, 'Couldn’t open this artist', e.message, {
          label: 'Go back',
          onClick: UI.back
        });
        Focus.first(root);
      }
    );
  });

  UI.register('queue', function (root) {
    var head = h('div', 'queue-head', '<h1>Queue</h1>'),
      body = h('div');

    root.appendChild(head);
    root.appendChild(body);

    UI.actionBtn(head, 'phone', Party.active() ? 'Party is on' : 'Party queue', function () {
      UI.go('party');
    }).classList.toggle('on', Party.active());

    body.appendChild(h('p', 'dim pad', 'Loading your queue…'));

    // the remote starts on the songs, not on the button above them
    function land() {
      body.querySelector('.f').classList.add('default');
      Focus.first(body);
    }

    Playback.fullQueue().then(function (q) {
      body.innerHTML = '';

      var cur = Playback.state.engine === 'spotify' ? 0 : Playback.index();

      if (!q.length || !q[cur]) {
        empty(
          body,
          'Your queue is empty',
          'Play an album, playlist or song and it shows up here.',
          {
            label: 'Find something to play',
            onClick: function () {
              UI.go('search');
            }
          }
        );

        return land();
      }

      body.appendChild(h('h2', 'sub-h', 'Now playing'));

      UI.trackList(body, [q[cur]], {
        onPick: function () {
          Playback.toggle();
        }
      });

      var more = Autoplay.songs(),
        rest = more.length ? [] : q.slice(cur + 1);

      if (more.length) {
        body.appendChild(h('h2', 'sub-h', 'Autoplay · similar songs'));

        UI.trackList(body, more, {
          onPick: function (i) {
            Autoplay.play(i);
          }
        });
      }

      if (rest.length) {
        var title = h('h2', 'sub-h'),
          commit = 0,
          tl;

        body.appendChild(title);

        function paintTitle() {
          var left = !Ext.tweakOn('queuetime')
            ? 0
            : rest.reduce(
                function (n, t) {
                  return n + (t.duration || 0);
                },
                Math.max(0, Playback.duration() - Playback.position())
              );

          title.textContent =
            'Next up' +
            (Playback.context() && Playback.context().name
              ? ' from ' + Playback.context().name
              : '') +
            ' · ' +
            rest.length +
            (rest.length === 1 ? ' song' : ' songs') +
            (left ? ' · ' + UI.fmt(left) + ' left in the queue' : '');
        }

        function all() {
          return q.slice(0, cur + 1).concat(rest);
        }

        function sendOrder() {
          clearTimeout(commit);
          commit = 0;
          UI.queueShown(cur ? all() : [Playback.state.track].concat(rest));
          Playback.setQueue(all());
        }

        paintTitle();

        tl = UI.trackList(body, rest, {
          onPick: function (i) {
            var t = rest[i];

            if (commit) sendOrder();
            Playback.jump(cur + 1 + i, all());
            UI.toast('Playing ' + t.name);
          },
          // one press moves a song up one place, and the remote stays on that song
          onUp: function (i) {
            var moved = tl.swapUp(i);

            if (!moved) return;

            Focus.set(moved.querySelector('.up-btn'));
            clearTimeout(commit);

            // wait until the presses stop, so a few moves cost one change
            commit = setTimeout(sendOrder, 1200);
          },
          onRemove: function (i) {
            var t = rest[i],
              row = tl.takeOut(i);

            sendOrder();
            Party.tookOut(t);
            UI.toast('Removed ' + t.name);

            if (!rest.length) return UI.refresh();

            paintTitle();
            Focus.set(row.querySelector('.out-btn'));
          }
        });

        root._cleanup = function () {
          if (commit) sendOrder();
        };
      }

      UI.lazy(body);
      land();
    });
  });
})();
