var Ext = (function () {
  var topbar = [],
    menus = [],
    modal = null,
    muted = 0;

  var GH = 'https://api.github.com/search/repositories?sort=stars&order=desc&per_page=60&q=topic:';

  var VARS = [
    'text',
    'subtext',
    'main',
    'main-elevated',
    'highlight',
    'highlight-elevated',
    'sidebar',
    'player',
    'card',
    'shadow',
    'selected-row',
    'button',
    'button-active',
    'button-disabled',
    'tab-active',
    'notification',
    'notification-error',
    'misc'
  ];

  function db() {
    return Store.get('ext', {
      themes: [],
      extensions: [],
      activeTheme: null,
      scheme: null
    });
  }

  var FEATURED = [
    {
      id: 'builtin:catppuccin',
      name: 'Catppuccin Mocha',
      c: {
        text: 'cdd6f4',
        subtext: 'a6adc8',
        main: '1e1e2e',
        sidebar: '181825',
        player: '11111b',
        card: '313244',
        button: 'cba6f7',
        'button-active': 'b4befe',
        highlight: '45475a',
        'main-elevated': '262637',
        'highlight-elevated': '585b70'
      }
    },
    {
      id: 'builtin:nord',
      name: 'Nord',
      c: {
        text: 'eceff4',
        subtext: 'd8dee9',
        main: '2e3440',
        sidebar: '272c36',
        player: '242933',
        card: '3b4252',
        button: '88c0d0',
        'button-active': '8fbcbb',
        highlight: '434c5e',
        'main-elevated': '343b48',
        'highlight-elevated': '4c566a'
      }
    },
    {
      id: 'builtin:dracula',
      name: 'Dracula',
      c: {
        text: 'f8f8f2',
        subtext: 'bfbfbf',
        main: '282a36',
        sidebar: '21222c',
        player: '191a21',
        card: '343746',
        button: 'bd93f9',
        'button-active': 'ff79c6',
        highlight: '44475a',
        'main-elevated': '2f3141',
        'highlight-elevated': '565970'
      }
    },
    {
      id: 'builtin:rosepine',
      name: 'Rosé Pine',
      c: {
        text: 'e0def4',
        subtext: '908caa',
        main: '191724',
        sidebar: '1f1d2e',
        player: '13111d',
        card: '26233a',
        button: 'ebbcba',
        'button-active': 'f6c177',
        highlight: '403d52',
        'main-elevated': '1f1d2e',
        'highlight-elevated': '524f67'
      }
    },
    {
      id: 'builtin:gruvbox',
      name: 'Gruvbox',
      c: {
        text: 'ebdbb2',
        subtext: 'a89984',
        main: '282828',
        sidebar: '1d2021',
        player: '1d2021',
        card: '3c3836',
        button: 'b8bb26',
        'button-active': 'fabd2f',
        highlight: '504945',
        'main-elevated': '32302f',
        'highlight-elevated': '665c54'
      }
    },
    {
      id: 'builtin:tokyonight',
      name: 'Tokyo Night',
      c: {
        text: 'c0caf5',
        subtext: '9aa5ce',
        main: '1a1b26',
        sidebar: '16161e',
        player: '13131a',
        card: '24283b',
        button: '7aa2f7',
        'button-active': 'bb9af7',
        highlight: '2f3549',
        'main-elevated': '1f2335',
        'highlight-elevated': '3b4261'
      }
    }
  ];

  function featuredIni(f) {
    return (
      '[' +
      f.name +
      ']\n' +
      Object.keys(f.c)
        .map(function (k) {
          return k + ' = ' + f.c[k];
        })
        .join('\n')
    );
  }

  function save(d) {
    Store.set('ext', d);
  }

  function catalogue(kind) {
    var key = 'market.' + kind,
      c = Store.gget(key, null);

    if (c && Date.now() - c.t < 24 * 3600 * 1000 && c.items.length) return Promise.resolve(c.items);

    return fetch(GH + (kind === 'themes' ? 'spicetify-themes' : 'spicetify-extensions'))
      .then(
        function (r) {
          if (r.status === 403)
            throw new Error('GitHub is limiting requests right now. Try again in a minute.');

          if (!r.ok) throw new Error('GitHub error ' + r.status);
          return r.json();
        },
        function () {
          throw new Error('Cannot reach GitHub');
        }
      )
      .then(function (j) {
        var items = (j.items || [])
          .filter(function (r) {
            return !r.archived;
          })
          .map(function (r) {
            return {
              repo: r.full_name,
              name: r.name,
              owner: r.owner.login,
              stars: r.stargazers_count,
              branch: r.default_branch,
              desc: r.description || ''
            };
          });

        Store.gset(key, { t: Date.now(), items: items });
        return items;
      });
  }

  function raw(repo, branch, path) {
    return (
      'https://raw.githubusercontent.com/' + repo + '/' + branch + '/' + path.replace(/^\.?\//, '')
    );
  }

  function abs(repo, branch, p) {
    return !p ? '' : /^https?:/.test(p) ? p : raw(repo, branch, p);
  }

  var manifests = {};

  function manifest(it) {
    if (manifests[it.repo]) return manifests[it.repo];

    var p = fetch(raw(it.repo, it.branch, 'manifest.json'))
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (m) {
        if (!m) return [];

        return (Array.isArray(m) ? m : [m]).map(function (x) {
          return {
            repo: it.repo,
            branch: x.branch || it.branch,
            name: x.name || it.name,
            desc: x.description || it.desc,
            owner: it.owner,
            stars: it.stars,
            preview: abs(it.repo, x.branch || it.branch, x.preview),
            main: x.main,
            usercss: x.usercss,
            schemes: x.schemes,
            readme: x.readme
          };
        });
      })
      .catch(function () {
        return [];
      });

    manifests[it.repo] = p;
    return p;
  }

  function items(kind) {
    return catalogue(kind).then(function (repos) {
      if (
        kind === 'themes' &&
        !repos.some(function (r) {
          return r.repo === 'spicetify/spicetify-themes';
        })
      )
        repos.unshift({
          repo: 'spicetify/spicetify-themes',
          name: 'spicetify-themes',
          owner: 'spicetify',
          stars: 0,
          branch: 'master',
          desc: ''
        });

      var out = [],
        i = 0,
        list = repos.slice(0, 30);

      return new Promise(function (done) {
        var active = 0;

        function next() {
          if (i >= list.length && !active) return done(out);

          while (active < 6 && i < list.length) {
            active++;

            manifest(list[i++]).then(function (ms) {
              ms.forEach(function (m) {
                if (kind === 'themes' ? m.schemes || m.usercss : m.main) out.push(m);
              });

              active--;
              next();
            });
          }
        }

        next();
      }).then(function (all) {
        all.sort(function (a, b) {
          return b.stars - a.stars;
        });

        return all;
      });
    });
  }

  function text(url) {
    return fetch(url).then(function (r) {
      if (!r.ok) throw new Error('Download failed (' + r.status + ')');
      return r.text();
    });
  }

  function parseIni(txt) {
    var out = {},
      cur = null;

    txt.split(/\r?\n/).forEach(function (l) {
      l = l.replace(/[;#].*$/, '').trim();

      var s = /^\[(.+)\]$/.exec(l);

      if (s) {
        cur = s[1].trim();
        out[cur] = {};
        return;
      }

      var m = /^([a-z0-9-]+)\s*=\s*#?([0-9a-f]{6})/i.exec(l);

      if (m && cur) out[cur]['--spice-' + m[1]] = m[2];
    });

    return out;
  }

  function hexRgb(h) {
    return (
      parseInt(h.slice(0, 2), 16) +
      ',' +
      parseInt(h.slice(2, 4), 16) +
      ',' +
      parseInt(h.slice(4, 6), 16)
    );
  }

  function applyTheme() {
    var d = db(),
      el = document.getElementById('theme-css'),
      t = d.themes.filter(function (x) {
        return x.id === d.activeTheme;
      })[0];

    var f = FEATURED.filter(function (x) {
      return x.id === d.activeTheme;
    })[0];

    if (f) t = { ini: featuredIni(f), css: '' };
    document.body.classList.toggle('themed', !!t);
    if (window.UI && UI.syncTint) setTimeout(UI.syncTint, 0);

    if (!t) {
      el.textContent = '';
      return;
    }

    var schemes = parseIni(t.ini || ''),
      name = d.scheme && schemes[d.scheme] ? d.scheme : Object.keys(schemes)[0],
      vars = schemes[name] || {};

    var css =
      ':root{' +
      Object.keys(vars)
        .map(function (k) {
          return (
            k + ':#' + vars[k] + ';' + k.replace('--spice-', '--spice-rgb-') + ':' + hexRgb(vars[k])
          );
        })
        .join(';') +
      '}';

    el.textContent = css;
  }

  function themeSchemes(m) {
    if (!m.schemes) return Promise.resolve({});

    return text(abs(m.repo, m.branch, m.schemes)).then(function (ini) {
      m._ini = ini;
      return parseIni(ini);
    });
  }

  function installTheme(m, scheme) {
    return (
      m._ini
        ? Promise.resolve(m._ini)
        : m.schemes
          ? text(abs(m.repo, m.branch, m.schemes))
          : Promise.resolve('')
    ).then(function (ini) {
      if (!ini)
        throw new Error(
          'This theme only changes Spotify desktop’s layout, so it can’t restyle TuneDeck'
        );

      var d = db(),
        id = m.repo + '#' + m.name;

      d.themes = d.themes.filter(function (x) {
        return x.id !== id;
      });

      d.themes.push({
        id: id,
        name: m.name,
        author: m.owner,
        preview: m.preview,
        ini: ini
      });
      d.activeTheme = id;
      d.scheme = scheme || null;
      save(d);
      applyTheme();
      return Object.keys(parseIni(ini));
    });
  }

  function remove(kind, id) {
    var d = db();

    d[kind] = d[kind].filter(function (x) {
      return x.id !== id;
    });

    if (kind === 'themes' && d.activeTheme === id) d.activeTheme = null;
    save(d);
    applyTheme();
  }

  function installed(m) {
    var d = db(),
      id = m.repo + '#' + m.name;

    return (
      d.themes.some(function (x) {
        return x.id === id;
      }) ||
      d.extensions.some(function (x) {
        return x.id === id;
      })
    );
  }

  // tuneDeck's own versions of three spicetify extensions, see THIRD_PARTY_NOTICES.md
  var TWEAKS = [
    {
      id: 'sleep',
      name: 'Sleep timer',
      by: 'Theblockbuster1',
      desc: 'Stops the music after 15 to 60 minutes, or at the end of the song you are on. Set it in Settings, under Playback.'
    },
    {
      id: 'short',
      name: 'Skip very short songs',
      by: 'daksh2k and Kamiloo13',
      desc: 'Leaves skits, intros and interludes out of albums and playlists. Pick the length in Settings, under Playback.'
    },
    {
      id: 'queuetime',
      name: 'Queue time left',
      by: 'Theblockbuster1',
      desc: 'The queue page and the player panel show how long the queue runs for, this song included.'
    }
  ];

  // nothing is added until you ask for it in the marketplace
  function tweakOn(id) {
    return Store.get('tweaks', {})[id] === true;
  }

  function setTweak(id, on) {
    var t = Store.get('tweaks', {});

    t[id] = !!on;
    Store.set('tweaks', t);
  }

  function tweaks() {
    return TWEAKS.map(function (t) {
      return {
        id: t.id,
        name: t.name,
        by: t.by,
        desc: t.desc,
        on: tweakOn(t.id)
      };
    });
  }

  function boot() {
    var d = db();

    if (
      d.themes.some(function (t) {
        return t.css;
      }) ||
      'themeCss' in d
    ) {
      d.themes.forEach(function (t) {
        delete t.css;
      });

      delete d.themeCss;
      save(d);
    }

    // marketplace extensions used to run here; the useful ones are built in now
    if (d.extensions.length) {
      d.extensions = [];
      save(d);
    }

    applyTheme();
  }

  return {
    boot: boot,
    db: db,
    catalogue: catalogue,
    manifest: manifest,
    items: items,
    featured: function () {
      return FEATURED;
    },
    themeSchemes: themeSchemes,
    installTheme: installTheme,
    tweaks: tweaks,
    tweakOn: tweakOn,
    setTweak: setTweak,
    remove: remove,
    installed: installed,
    schemes: function (t) {
      return Object.keys(parseIni(t.ini || ''));
    },
    parseIni: parseIni,
    setTheme: function (id, scheme) {
      var d = db();

      d.activeTheme = id;
      d.scheme = scheme || null;
      save(d);
      applyTheme();
    }
  };
})();
