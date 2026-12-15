var Account = (function () {
  var h = UI.h,
    esc = UI.esc;

  function signIn(done) {
    var d = null,
      steps = {
        opened: 'Phone connected ✓ Follow the steps on it.',
        key: 'Your Spotify key arrived ✓ Now tap “Log in with Spotify” on the phone.',
        spotify: 'Logging in on Spotify… Tap Agree on the phone.'
      };

    function progress(step) {
      var el = d && d.el.querySelector('.si-wait');

      if (el && steps[step]) {
        el.textContent = steps[step];
        el.classList.add('live');
      }
    }

    SpotifyApi.startLogin(function (err) {
      if (d) d.close();

      if (err) {
        UI.toast(err.message);
        Log.add('login fail', err.message);
        return done && done(err);
      }

      Cat.clear();

      SpotifyApi.me().then(
        function (m) {
          Profiles.linkSpotify(m);
          UI.toast('Signed in as ' + m.name);
          if (done) done(null, m);
        },
        function (e) {
          UI.toast(e.message);
          if (done) done(e);
        }
      );
    }, progress).then(
      function (info) {
        d = UI.dialog(
          'Sign in with Spotify',
          '<div class="signin">' +
            UI.qr(info.phoneUrl, 320) +
            '<div class="si-steps">' +
            (info.moved
              ? '<div class="si-moved"><b>This TV’s address changed</b> since you last signed in. Your phone will show the new Redirect URI to add to your Spotify app: <b>' +
                esc(info.callback) +
                '</b></div>'
              : '') +
            '<div class="step"><b>1</b><span>Put your phone on the <b>same Wi-Fi as this TV</b> and scan the code</span></div>' +
            '<div class="step"><b>2</b><span>' +
            (Store.get('clientId', null)
              ? 'Your Spotify key is saved on this TV: tap <i>Log in with Spotify</i>'
              : 'Follow the 3-minute setup on your phone to create your Spotify key (needs Premium)') +
            '</span></div>' +
            '<div class="step"><b>3</b><span>When your phone says the connection isn’t private, tap <i>Advanced</i>, then <i>Proceed</i>: it’s this TV’s own certificate</span></div>' +
            '<p class="dim small">No phone? Open <b>' +
            esc(info.phoneUrl) +
            '</b> on any computer on the same Wi-Fi.</p>' +
            '<p class="si-wait dim small">Waiting for your phone…</p></div></div>',
          [
            {
              label: 'Cancel',
              back: true,
              onClick: function () {
                SpotifyApi.stopLogin();
                if (done) done(new Error('cancelled'));
              }
            }
          ]
        );
      },
      function (e) {
        UI.toast(e.message);
        if (done) done(e);
      }
    );
  }

  var importTimer = null,
    importChain = Promise.resolve(),
    importBox = null;

  function openImports(box) {
    if (box) importBox = box;
    clearTimeout(importTimer);

    importTimer = setTimeout(
      function () {
        Helper.close('import');

        paintImportClosed(
          'The phone connection closed after 15 minutes. Open Settings again for a new code.'
        );
      },
      15 * 60 * 1000
    );

    return Helper.open('import', onImportEvent);
  }

  function paintImportClosed(msg) {
    var slot =
      importBox && document.body.contains(importBox) && importBox.querySelector('.qr-slot');

    if (slot) slot.innerHTML = '<p class="dim">' + esc(msg) + '</p>';
  }

  function onImportEvent(ev) {
    if (ev.event === 'closed') {
      clearTimeout(importTimer);

      return paintImportClosed(
        ev.reason || 'The phone connection closed. Open Settings again for a new code.'
      );
    }

    if (ev.event !== 'import') return;
    openImports();

    importChain = importChain.then(function () {
      if (!Profiles.started() || SpotifyApi.linked())
        return Helper.call('importDone', { id: ev.id }).catch(function () {});

      return Library.importUpload(ev.id, function (m) {
        UI.toast(m);
      }).then(
        function (pls) {
          var songs = pls.reduce(function (a, p) {
            return a + p.songs.length;
          }, 0);

          UI.toast(
            pls.length
              ? 'Imported ' + pls.length + ' playlists (' + songs + ' songs)'
              : 'Nothing to import in those files'
          );

          UI.buildLibrary();
          if (UI.current() === 'library' || UI.current() === 'settings') UI.refresh();
        },
        function (e) {
          UI.toast('Import failed: ' + e.message);
          Log.add('import fail', e.message);
        }
      );
    });
  }

  return { signIn: signIn, openImports: openImports };
})();

(function () {
  var h = UI.h,
    esc = UI.esc,
    $ = function (s, r) {
      return (r || document).querySelector(s);
    };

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
  }

  function swatches(vars) {
    var keys = [
      '--spice-main',
      '--spice-sidebar',
      '--spice-card',
      '--spice-button',
      '--spice-text'
    ];

    return (
      '<span class="sw">' +
      keys
        .map(function (k) {
          return vars[k] ? '<i style="background:#' + vars[k] + '"></i>' : '';
        })
        .join('') +
      '</span>'
    );
  }

  var thumbQ = [],
    thumbBusy = false;

  // chrome 53 has no isIntersecting
  var thumbIO =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          function (es) {
            es.forEach(function (e) {
              if (
                typeof e.isIntersecting === 'boolean' ? e.isIntersecting : e.intersectionRatio > 0
              ) {
                thumbIO.unobserve(e.target);
                thumbQ.push(e.target);
                pump();
              }
            });
          },
          { rootMargin: '300px' }
        )
      : null;

  function thumbs(scope) {
    [].forEach.call(scope.querySelectorAll('[data-thumb]'), function (el) {
      if (thumbIO) thumbIO.observe(el);
      else {
        thumbQ.push(el);
        pump();
      }
    });
  }

  function pump() {
    if (thumbBusy || !thumbQ.length) return;

    var el = thumbQ.shift(),
      url = el.getAttribute('data-thumb');

    el.removeAttribute('data-thumb');
    if (!document.body.contains(el) || !url) return pump();
    thumbBusy = true;

    var img = new Image();

    function done() {
      img.onload = img.onerror = null;
      img.src = '';
      thumbBusy = false;
      setTimeout(pump, 60);
    }

    img.onload = function () {
      var c = document.createElement('canvas'),
        w = el.clientWidth || 320,
        hh = el.clientHeight || 180,
        k = Math.max(w / img.width, hh / img.height);

      c.width = w;
      c.height = hh;
      c.className = 'thumb';

      c.getContext('2d').drawImage(
        img,
        (w - img.width * k) / 2,
        (hh - img.height * k) / 2,
        img.width * k,
        img.height * k
      );

      el.appendChild(c);
      done();
    };

    img.onerror = done;
    img.src = url;
  }

  function thumb(url) {
    return url ? ' data-thumb="' + esc(url) + '"' : '';
  }

  function detail(html) {
    document.body.classList.add('mmodal');

    var d = UI.layer('dialog-layer', html, {
      onClose: function () {
        document.body.classList.remove('mmodal');
      }
    });

    thumbs(d.el);
    return d;
  }

  UI.register('market', function (root, tab) {
    tab = tab || 'themes';
    root.appendChild(h('h1', 'page-title', 'Marketplace'));

    root.appendChild(
      h(
        'p',
        'dim lead',
        'Themes and extensions from the Spicetify community, downloaded to this TV for ' +
          esc(Profiles.current().name) +
          '.'
      )
    );

    chips(
      root,
      [
        ['themes', 'Themes'],
        ['extensions', 'Extensions'],
        ['installed', 'Installed']
      ],
      tab,
      function (t) {
        UI.go('market', t, true);
      }
    );

    if (tab === 'installed') return installedTab(root);

    if (tab === 'themes') {
      var fs = h(
        'section',
        'shelf',
        '<div class="shelf-head"><div class="over">One press, no download</div><h2>Featured palettes</h2></div><div class="hs"><div class="in"></div></div>'
      );

      root.appendChild(fs);

      var row = $('.in', fs),
        active = Ext.db().activeTheme;

      var def = h(
        'button',
        'pal f' + (!active ? ' on' : ''),
        '<span class="sw"><i style="background:#121214"></i><i style="background:#0c0c0e"></i><i style="background:#1c1c1f"></i><i style="background:#1ed760"></i><i style="background:#fff"></i></span><span class="pn">Spotify</span>'
      );

      def.onclick = function () {
        Ext.setTheme(null);
        UI.toast('Default theme');
        UI.refresh();
      };

      row.appendChild(def);

      Ext.featured().forEach(function (f) {
        var vars = {};

        Object.keys(f.c).forEach(function (k) {
          vars['--spice-' + k] = f.c[k];
        });

        var b = h(
          'button',
          'pal f' + (active === f.id ? ' on' : ''),
          swatches(vars) + '<span class="pn">' + esc(f.name) + '</span>'
        );

        b.onclick = function () {
          Ext.setTheme(f.id);
          UI.toast(f.name + ' applied');
          UI.refresh();
        };

        row.appendChild(b);
      });

      root.appendChild(
        h(
          'div',
          'shelf-head pad-top',
          '<div class="over">From GitHub</div><h2>Community themes</h2>'
        )
      );
    } else
      root.appendChild(
        h(
          'div',
          'shelf-head pad-top',
          '<div class="over">From GitHub</div><h2>Community extensions</h2>'
        )
      );

    var grid = h('div', 'grid market');

    root.appendChild(grid);
    grid.appendChild(h('p', 'dim pad', 'Loading the catalogue from GitHub…'));

    Ext.items(tab).then(
      function (list) {
        grid.innerHTML = '';

        if (!list.length)
          return grid.appendChild(
            h(
              'p',
              'dim pad',
              'Nothing found. GitHub may be limiting requests; try again in a minute.'
            )
          );

        if (tab === 'themes')
          list = list
            .filter(function (m) {
              return m.schemes;
            })
            .concat(
              list.filter(function (m) {
                return !m.schemes;
              })
            );

        list.slice(0, 60).forEach(function (m) {
          var tag =
            tab !== 'themes'
              ? ''
              : m.schemes
                ? '<span class="mtag ok">Colours work here</span>'
                : '<span class="mtag no">Spotify desktop only</span>';

          var c = h(
            'button',
            'mcard f' +
              (Ext.installed(m) ? ' is-installed' : '') +
              (tab === 'themes' && !m.schemes ? ' desktop-only' : ''),
            '<div class="mprev"' +
              thumb(m.preview) +
              '></div><div class="mbody"><div class="t">' +
              esc(m.name) +
              '</div>' +
              '<div class="s">' +
              esc(m.owner) +
              (m.stars ? ' · ' + UI.count(m.stars) + ' stars' : '') +
              '</div>' +
              tag +
              '<div class="md">' +
              esc((m.desc || '').slice(0, 96)) +
              '</div></div>'
          );

          c.onclick = function () {
            (tab === 'themes' ? themeDetail : extDetail)(m);
          };

          grid.appendChild(c);
        });

        thumbs(grid);
      },
      function (e) {
        grid.innerHTML = '<p class="dim pad">' + esc(e.message) + '</p>';
      }
    );
  });

  function themeDetail(m) {
    var d = detail(
      '<div class="dialog xwide"><div class="mdetail"><div class="mbig"' +
        thumb(m.preview) +
        '></div><div class="mtext"><h2>' +
        esc(m.name) +
        '</h2>' +
        '<p class="dim">by ' +
        esc(m.owner) +
        (m.stars ? ' · ' + UI.count(m.stars) + ' stars' : '') +
        '</p><p>' +
        esc(m.desc || '') +
        '</p>' +
        (m.schemes
          ? '<p class="compat dim"><span class="ok">Its colours work on TuneDeck.</span> Its layout and effects (shapes, corners, blur, animations) are written for Spotify desktop’s screen, so they aren’t used here: they can’t match TuneDeck and would only slow the TV down.</p>'
          : '<p class="compat dim"><span class="bad">Not compatible.</span> This theme only changes Spotify desktop’s layout and has no colours TuneDeck can use.</p>') +
        '</div></div>' +
        '<h3 class="sch-h">Colour schemes</h3><div class="schemes"><p class="dim">Downloading…</p></div><div class="dbtns"><button class="pill f close-d">Close</button></div></div>'
    );

    d.el.querySelector('.close-d').onclick = d.close;

    var box = d.el.querySelector('.schemes');

    Ext.themeSchemes(m).then(
      function (sch) {
        var names = Object.keys(sch);

        box.innerHTML = '';

        if (!names.length) {
          box.innerHTML = '<p class="dim">No colour schemes to install.</p>';
          return;
        }

        names.forEach(function (n, i) {
          var b = h(
            'button',
            'scheme f' + (i === 0 ? ' default' : ''),
            swatches(sch[n]) + '<span>' + esc(n) + '</span>'
          );

          b.onclick = function () {
            UI.toast('Downloading ' + m.name + '…');

            Ext.installTheme(m, n).then(
              function () {
                d.close();
                UI.toast(m.name + ' · ' + n + ' applied');
                UI.refresh();
              },
              function (e) {
                UI.toast(e.message);
              }
            );
          };

          box.appendChild(b);
        });

        Focus.first(box);
      },
      function (e) {
        box.innerHTML = '<p class="dim">' + esc(e.message) + '</p>';
      }
    );
  }

  function extDetail(m) {
    var d = detail(
      '<div class="dialog xwide"><div class="mdetail"><div class="mbig"' +
        thumb(m.preview) +
        '></div><div class="mtext"><h2>' +
        esc(m.name) +
        '</h2>' +
        '<p class="dim">by ' +
        esc(m.owner) +
        (m.stars ? ' · ' + UI.count(m.stars) + ' stars' : '') +
        '</p><p>' +
        esc(m.desc || '') +
        '</p><p class="compat dim">Getting it ready for this TV…</p></div></div>' +
        '<div class="dbtns"><button class="pill primary f inst" disabled>Install</button><button class="pill f close-d">Close</button></div></div>'
    );

    d.el.querySelector('.close-d').onclick = d.close;

    var inst = d.el.querySelector('.inst'),
      compat = d.el.querySelector('.compat');

    Ext.checkExtension(m).then(
      function (r) {
        compat.innerHTML = !r.missing.length
          ? '<span class="ok">Ready for this TV.</span> Everything it asks Spicetify for is available here.'
          : '<span class="warn">Partly works.</span> It also uses ' +
            esc(r.missing.join(', ')) +
            ' from Spotify desktop, which TuneDeck doesn’t have, so those parts do nothing here.';

        inst.disabled = false;

        inst.textContent = Ext.installed(m)
          ? 'Reinstall'
          : r.missing.length
            ? 'Install anyway'
            : 'Install';

        inst.onclick = function () {
          Ext.installExtension(m).then(
            function () {
              d.close();
              UI.toast(m.name + ' installed and running');
              UI.refresh();
            },
            function (e) {
              UI.toast(e.message);
            }
          );
        };

        Focus.set(inst);
      },
      function (e) {
        compat.innerHTML = '<span class="bad">Can’t run on this TV.</span> ' + esc(e.message);
      }
    );
  }

  function installedTab(root) {
    var d = Ext.db(),
      list = h('div', 'set-sec');

    root.appendChild(list);

    function row(title, sub, on, fn, icon) {
      var b = h(
        'button',
        'set-row f' + (on ? ' on' : ''),
        Icon(icon || 'star', 30) +
          '<span><span class="t">' +
          esc(title) +
          '</span><span class="s">' +
          sub +
          '</span></span>'
      );

      b.onclick = fn;
      list.appendChild(b);
    }

    list.appendChild(h('h2', null, 'Themes'));

    row(
      'Spotify (default)',
      !d.activeTheme ? 'Active' : 'Select to use',
      !d.activeTheme,
      function () {
        Ext.setTheme(null);
        UI.refresh();
      }
    );

    Ext.featured().forEach(function (f) {
      if (d.activeTheme === f.id) row(f.name, 'Active · featured palette', true, function () {});
    });

    d.themes.forEach(function (t) {
      var sch = Ext.parseIni(t.ini || '');

      Object.keys(sch).forEach(function (s) {
        var on =
          d.activeTheme === t.id && (d.scheme === s || (!d.scheme && Object.keys(sch)[0] === s));

        row(t.name + ' · ' + s, swatches(sch[s]) + (on ? ' Active' : ''), on, function () {
          Ext.setTheme(t.id, s);
          UI.refresh();
        });
      });

      row(
        'Remove ' + t.name,
        'Deletes the download',
        false,
        function () {
          Ext.remove('themes', t.id);
          UI.refresh();
        },
        'trash'
      );
    });

    list.appendChild(h('h2', 'pad-top', 'Extensions'));
    if (!d.extensions.length) list.appendChild(h('p', 'dim pad', 'No extensions installed.'));

    d.extensions.forEach(function (x) {
      var note = x.missing && x.missing.length ? ' · partly works here' : '';

      row(
        x.name,
        !x.compatible
          ? 'Made for a newer browser · reinstall it from Extensions to convert it, or select to remove'
          : (x.on ? 'On' : 'Off') + note + ' · changes apply after restarting TuneDeck',
        x.on,
        function () {
          if (!x.compatible) {
            Ext.remove('extensions', x.id);
            UI.refresh();
            return;
          }

          Ext.setExtension(x.id, !x.on);
          UI.refresh();
        },
        'store'
      );

      if (x.compatible)
        row(
          'Remove ' + x.name,
          'Deletes it from this profile',
          false,
          function () {
            Ext.remove('extensions', x.id);
            UI.refresh();
          },
          'trash'
        );
    });
  }

  UI.register('settings', function (root) {
    root.appendChild(h('h1', 'page-title', 'Settings'));

    var prof = Profiles.current();

    section(root, 'Spotify', function (s) {
      if (SpotifyApi.linked()) {
        var me = SpotifyApi.cachedMe() || { name: 'your account' },
          st = Playback.spotify();

        row(
          s,
          'user',
          'Signed in as ' + me.name,
          'Your playlists, Liked Songs and library sync live with Spotify',
          null
        );

        row(
          s,
          'link',
          'Your Spotify key',
          'Client ID ' +
            (SpotifyApi.clientId() || '').slice(0, 6) +
            '…, saved on this TV for this profile',
          null
        );

        row(
          s,
          'music',
          'Spotify player on this TV',
          st.status === 'ready'
            ? 'Ready · shows up as “' + CFG.deviceName + '” in Spotify Connect'
            : st.status === 'error'
              ? st.error
              : st.status === 'loading'
                ? 'Starting…'
                : 'Starts when you play something',
          function () {
            Playback.initSpotify().then(
              function () {
                UI.toast('Spotify player ready');
                UI.refresh();
              },
              function (e) {
                UI.toast(e.message);
              }
            );
          }
        );

        var tvv = row(s, 'volume', '', '', function () {
          Playback.tvVolume(!Playback.tvVolume());
          paintTvVolume();
        });

        function paintTvVolume() {
          var on = Playback.tvVolume();

          tvv.querySelector('.t').textContent = 'Spotify app controls the TV volume: ' + (on ? 'on' : 'off');

          tvv.querySelector('.s').textContent =
            on && st.status === 'ready' && !Playback.tvVolumeActive()
              ? 'Restart TuneDeck to use it'
              : 'The volume slider in the Spotify app changes the TV volume (and soundbars over HDMI CEC). TuneDeck itself stays at full volume.';

          tvv.classList.toggle('on', on);
        }

        paintTvVolume();

        row(
          s,
          'close',
          'Sign out of Spotify',
          'This profile goes back to free Audius music',
          function () {
            SpotifyApi.unlink();
            SpotifyApi.forgetKey();
            Cat.clear();
            Profiles.linkSpotify(null);
            UI.toast('Signed out');
            location.reload();
          }
        );
      } else {
        row(
          s,
          'link',
          'Sign in with Spotify',
          'Play your Spotify music, playlists and Liked Songs on this TV (Premium)',
          function () {
            Account.signIn(function (err) {
              if (!err) location.reload();
            });
          }
        );
      }
    });

    section(root, 'Profile', function (s) {
      row(s, 'user', prof.name, 'Rename this profile', function () {
        UI.askText('Rename profile', prof.name, 'Save', function (n) {
          Profiles.rename(n);
          UI.buildTop();
          UI.refresh();
        });
      });

      row(
        s,
        'user',
        'Switch profile',
        Profiles.all().length +
          (Profiles.all().length === 1 ? ' profile' : ' profiles') +
          ' on this TV',
        function () {
          Profiles.pick();
        }
      );

      row(
        s,
        'trash',
        'Delete this profile',
        'Removes its library, likes and settings from this TV',
        function () {
          UI.dialog(
            'Delete ' + prof.name + '?',
            '<p class="dim">Its library, likes, history and sign-in are removed from this TV.</p>',
            [
              { label: 'Cancel' },
              {
                label: 'Delete',
                onClick: function () {
                  Profiles.remove(prof.id);
                }
              }
            ]
          );
        }
      );
    });

    if (!SpotifyApi.linked())
      section(root, 'Import from your phone', function (s) {
        var box = h(
          'div',
          'qr-box',
          '<div class="qr-slot"><p class="dim">Starting…</p></div><div class="qr-text"><h3>Bring your playlists</h3>' +
            '<p class="dim">Scan with your phone and upload your Spotify “Download your data” zip or a Google Takeout (YouTube / YouTube Music) export.</p><p class="imp-status">Last import: ' +
            UI.ago(Library.importedAt()) +
            '</p></div>'
        );

        s.appendChild(box);

        Account.openImports(box).then(
          function (i) {
            $('.qr-slot', box).innerHTML =
              UI.qr(i.phoneUrl, 280) + '<div class="qr-url">' + esc(i.phoneUrl) + '</div>';
          },
          function (e) {
            $('.qr-slot', box).innerHTML = '<p class="dim">' + esc(e.message) + '</p>';
          }
        );
      });

    section(root, 'Playback', function (s) {
      var g = row(s, 'lyrics', '', '', function () {});

      function paint() {
        var o = Lyrics.globalOffset();

        g.querySelector('.t').textContent =
          'Lyrics delay for this TV: ' +
          (o === 0
            ? 'none'
            : (Math.abs(o) / 1000).toFixed(1) + 's ' + (o > 0 ? 'earlier' : 'later'));

        g.querySelector('.s').textContent =
          'Press left or right to adjust in 0.1s steps. Use it if lyrics are always off, e.g. with a soundbar. Songs can be fine-tuned in the player (Earlier / Later, or the red and green buttons).';
      }

      g._key = function (k) {
        if (k !== 'left' && k !== 'right') return false;
        Lyrics.setGlobal(Lyrics.globalOffset() + (k === 'left' ? -100 : 100));
        paint();
        return true;
      };

      paint();

      var fr = row(s, 'music', '', '', function () {});
      var STEPS = [0, 3000, 6000, 9000, 12000];

      function paintFade() {
        var ms = Playback.fade();

        fr.querySelector('.t').textContent =
          'Smooth transitions: ' + (ms ? ms / 1000 + ' seconds' : 'off');

        fr.querySelector('.s').textContent =
          'Press left or right. Free songs crossfade (overlap). Spotify songs play back to back: Spotify’s player for other apps plays one song at a time, so a fade there only sounds like a pause.';
      }

      var ed = row(s, 'orbit', '', '', function () {
        Playback.eightD(!Playback.eightD());
        paint8d();
      });

      function paint8d() {
        ed.querySelector('.t').textContent = '8D audio: ' + (Playback.eightD() ? 'on' : 'off');

        ed.querySelector('.s').textContent =
          'Sound slowly circles around you. Plays by itself on every song that supports it (free songs; Spotify keeps its audio locked to outside apps).';

        ed.classList.toggle('on', Playback.eightD());
      }

      paint8d();

      fr._key = function (k) {
        if (k !== 'left' && k !== 'right') return false;

        var i = STEPS.indexOf(Playback.fade());

        if (i < 0) i = 2;
        Playback.fade(STEPS[Math.max(0, Math.min(STEPS.length - 1, i + (k === 'left' ? -1 : 1)))]);
        paintFade();
        return true;
      };

      paintFade();

      var SLEEPS = [0, 15, 30, 45, 60, 'track'],
        si = 0;

      var sl = row(s, 'clock', '', '', function () {
        si = (si + 1) % SLEEPS.length;

        var v = SLEEPS[si];

        Playback.sleep(v === 'track' ? 'track' : v * 60000);
        paintSleep();
      });

      function paintSleep() {
        var left = Playback.sleepLeft();

        sl.querySelector('.t').textContent =
          'Sleep timer: ' +
          (left === 'track'
            ? 'stops after this song'
            : left
              ? Math.ceil(left / 60000) + ' minutes left'
              : 'off');

        sl.querySelector('.s').textContent =
          'Select to change: 15, 30, 45 or 60 minutes, after this song, then off.';

        sl.classList.toggle('on', !!left);
      }

      paintSleep();

      var ticker = setInterval(paintSleep, 20000);

      root._cleanup = function () {
        clearInterval(ticker);
      };

      var UNDER = [0, 30000, 45000, 60000, 90000];
      var sk = row(s, 'music', '', '', function () {});

      function paintSkip() {
        var ms = Playback.skipUnder();

        sk.querySelector('.t').textContent =
          'Skip very short songs: ' + (ms ? 'under ' + ms / 1000 + ' seconds' : 'off');

        sk.querySelector('.s').textContent =
          'Press left or right. Skits, intros and interludes get skipped as they come up.';

        sk.classList.toggle('on', !!ms);
      }

      sk._key = function (k) {
        if (k !== 'left' && k !== 'right') return false;

        var i = UNDER.indexOf(Playback.skipUnder());

        if (i < 0) i = 0;
        Playback.skipUnder(UNDER[Math.max(0, Math.min(UNDER.length - 1, i + (k === 'left' ? -1 : 1)))]);
        paintSkip();
        return true;
      };

      paintSkip();

      var ex = row(s, 'music', '', '', function () {
        Playback.skipExplicit(!Playback.skipExplicit());
        paintExplicit();
      });

      function paintExplicit() {
        var on = Playback.skipExplicit();

        ex.querySelector('.t').textContent = 'Explicit songs: ' + (on ? 'skipped' : 'played');

        ex.querySelector('.s').textContent = on
          ? 'Songs marked E are left out when an album, playlist or search starts playing, so none of it is heard'
          : 'Songs marked E play like any other';

        ex.classList.toggle('on', on);
      }

      paintExplicit();

      if (!SpotifyApi.linked())
        row(s, 'music', 'Re-match imported songs', 'Look up playable versions again', function () {
          Library.clearMatches();
          UI.toast('Matches cleared');
        });
    });

    section(root, 'Look', function (s) {
      var tint = row(s, 'image', '', '', function () {
        Store.set('tint', !Store.get('tint', true));
        UI.syncTint();
        paintTint();
      });

      function paintTint() {
        var on = Store.get('tint', true);

        tint.querySelector('.t').textContent = 'Colors from the cover: ' + (on ? 'on' : 'off');

        tint.querySelector('.s').textContent = document.body.classList.contains('themed')
          ? 'Your marketplace theme sets the colors right now'
          : 'Buttons, progress and highlights take the color of the song that is playing';

        tint.classList.toggle('on', on);
      }

      paintTint();

      var eb = row(s, 'text', '', '', function () {
        Store.set('hideE', !Store.get('hideE', true));
        UI.syncBadges();
        paintBadge();
      });

      function paintBadge() {
        var hidden = Store.get('hideE', true);

        eb.querySelector('.t').textContent = 'E tag on songs: ' + (hidden ? 'hidden' : 'shown');

        eb.querySelector('.s').textContent =
          'The small E next to explicit songs in lists and the queue';

        eb.classList.toggle('on', !hidden);
      }

      paintBadge();
    });

    section(root, 'About', function (s) {
      var up = row(s, 'download', '', '', function () {
        paintUp('Checking…');

        Updates.check(true).then(function (v) {
          paintUp();
          if (!v) UI.toast('TuneDeck is up to date');
        });
      });

      function paintUp(busy) {
        var v = Updates.available();

        up.querySelector('.t').textContent =
          busy ||
          (v ? 'TuneDeck ' + v + ' is available' : 'TuneDeck ' + CFG.version + ' · up to date');

        up.querySelector('.s').textContent = v
          ? 'Open the Homebrew Channel on this TV, choose TuneDeck and press Update'
          : 'Select to check for a newer version';

        up.classList.toggle('on', !!v);
      }

      paintUp();

      row(s, 'text', 'Diagnostics', 'What TuneDeck logged on this TV, for bug reports', showLog);

      s.appendChild(
        h(
          'p',
          'dim about-txt',
          'TuneDeck ' +
            CFG.version +
            '. Spotify playback through Spotify’s Web Playback SDK. Free music from Audius. Lyrics from LRCLIB. Themes and extensions from the Spicetify community.'
        )
      );
    });

    Focus.first(root);
  });

  function showLog() {
    var lines = Log.lines()
      .filter(function (l) {
        return !/ start Mozilla/.test(l);
      })
      .slice(-22)
      .map(function (l) {
        return l.slice(11, 19) + l.slice(24, 170);
      });

    UI.dialog(
      'Diagnostics',
      '<p class="dim">Take a photo of this and add it to your bug report on GitHub.</p><pre class="diag">' +
        esc(lines.join('\n') || 'Nothing logged yet') +
        '</pre>',
      [{ label: 'Close', back: true }]
    ).el.querySelector('.dialog').classList.add('xwide');
  }

  function section(root, title, fill) {
    var s = h('section', 'set-sec', '<h2>' + esc(title) + '</h2>');

    root.appendChild(s);
    fill(s);
  }

  function row(s, icon, title, sub, fn) {
    var b = h(
      fn ? 'button' : 'div',
      'set-row' + (fn ? ' f' : ''),
      Icon(icon, 30) +
        '<span><span class="t">' +
        esc(title) +
        '</span><span class="s">' +
        esc(sub) +
        '</span></span>'
    );

    if (fn) b.onclick = fn;
    s.appendChild(b);
    return b;
  }
})();
