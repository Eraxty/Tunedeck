var UI = (function () {
  var $ = function (s, r) {
    return (r || document).querySelector(s);
  };

  var $$ = function (s, r) {
    return [].slice.call((r || document).querySelectorAll(s));
  };

  var els = {},
    history = [],
    views = {},
    current = null,
    npvOpen = true,
    libFilter = 'all';

  var lyr = { lines: [], idx: -2, req: 0, result: null };

  function h(tag, cls, html) {
    var e = document.createElement(tag);

    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function fmt(ms) {
    var s = Math.floor((ms || 0) / 1000),
      m = Math.floor(s / 60);

    var sec = ('0' + (s % 60)).slice(-2);

    if (m < 60) return m + ':' + sec;
    return Math.floor(m / 60) + ':' + ('0' + (m % 60)).slice(-2) + ':' + sec;
  }

  function ago(t) {
    if (!t) return 'never';

    var m = Math.round((Date.now() - t) / 60000);

    return m < 1
      ? 'just now'
      : m < 60
        ? m + ' min ago'
        : m < 1440
          ? Math.round(m / 60) + ' h ago'
          : Math.round(m / 1440) + ' d ago';
  }

  function count(n) {
    return n >= 1e6
      ? (n / 1e6).toFixed(1) + 'M'
      : n >= 1e3
        ? (n / 1e3).toFixed(1) + 'K'
        : String(n);
  }

  function artCss(url) {
    return url ? 'url("' + url + '"), url("assets/note.svg")' : '';
  }

  // chrome 53 has no isIntersecting
  function seen(e) {
    return typeof e.isIntersecting === 'boolean' ? e.isIntersecting : e.intersectionRatio > 0;
  }

  var io =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          function (es) {
            es.forEach(function (e) {
              if (seen(e)) {
                var el = e.target;

                el.style.backgroundImage = artCss(el.getAttribute('data-bg'));
                el.removeAttribute('data-bg');
                io.unobserve(el);
              }
            });
          },
          { rootMargin: '700px' }
        )
      : null;

  function lazy(scope) {
    $$('[data-bg]', scope).forEach(function (el) {
      if (io) io.observe(el);
      else {
        el.style.backgroundImage = artCss(el.getAttribute('data-bg'));
        el.removeAttribute('data-bg');
      }
    });
  }

  function bg(url) {
    return url ? ' data-bg="' + esc(url) + '"' : '';
  }

  function setArt(el, url) {
    if (el) el.style.backgroundImage = artCss(url);
  }

  function itemSub(it) {
    if (it.sub) return it.sub;
    if (it.kind === 'artist') return 'Artist';

    if (it.kind === 'album')
      return (
        (it.type === 'single' ? 'Single' : 'Album') +
        (it.year ? ' · ' + it.year : '') +
        ' · ' +
        it.owner
      );

    if (it.kind === 'playlist') return 'Playlist · ' + it.owner;
    if (it.kind === 'show') return 'Podcast · ' + it.owner;
    return it.artist_names ? it.artist_names.join(', ') : '';
  }

  function cover(it) {
    return it.kind === 'artist' ? it.avatar : it.cover || it.album_cover_url;
  }

  function markCollection(el, it) {
    if ((it.kind === 'album' || it.kind === 'playlist') && it.id)
      el.setAttribute('data-col', it.kind + ':' + it.id);
  }

  var prefetchTimer = null;

  function prefetchSoon(el) {
    clearTimeout(prefetchTimer);

    var col = el.getAttribute('data-col');

    if (!col) return;

    prefetchTimer = setTimeout(function () {
      if (Focus.current !== el) return;

      var parts = col.split(':');

      Cat.prefetch(parts[0], parts[1]);
    }, 600);
  }

  function open(it, list, i, ctx) {
    if (it.kind === 'artist') return go('artist', it.id);

    if (it.kind === 'album' || it.kind === 'playlist')
      return go('collection', { kind: it.kind, id: it.id });

    if (it.kind === 'show') return go('show', it.id);

    if (it.kind === 'mine') return go(it.view, it.arg);
    Playback.play(list, i, ctx);
  }

  function card(it, onClick) {
    var c = h('button', 'card f' + (it.kind === 'artist' ? ' artist' : ''));

    c.innerHTML =
      '<div class="art' +
      (it.liked ? ' liked-cover' : '') +
      '"' +
      bg(cover(it)) +
      '>' +
      (it.liked ? Icon('heartFill', 72) : '') +
      '</div>' +
      '<div class="t">' +
      esc(it.name) +
      '</div><div class="s">' +
      esc(itemSub(it)) +
      '</div>' +
      '<div class="play-badge">' +
      Icon('play', 28) +
      '</div>';

    markCollection(c, it);
    if (it.kind) c.onclick = onClick;
    else songBtn(c, it, onClick);
    return c;
  }

  function tile(it, onClick) {
    var t = h('button', 'tile f');

    t.innerHTML =
      '<div class="tart' +
      (it.liked ? ' liked-cover' : '') +
      '"' +
      bg(cover(it)) +
      '>' +
      (it.liked ? Icon('heartFill', 34) : '') +
      '</div><div class="tname">' +
      esc(it.name) +
      '</div>';

    markCollection(t, it);
    t.onclick = onClick;
    return t;
  }

  function shelf(parent, title, items, opts) {
    opts = opts || {};

    var s = h('section', 'shelf');

    s.innerHTML =
      '<div class="shelf-head">' +
      (opts.over ? '<div class="over">' + esc(opts.over) + '</div>' : '') +
      '<h2>' +
      esc(title) +
      '</h2></div><div class="hs"><div class="in"></div></div>';

    parent.appendChild(s);

    var row = $('.in', s);

    function fill(list) {
      row.innerHTML = '';

      if (!list || !list.length) {
        if (opts.empty) row.appendChild(h('p', 'dim pad', esc(opts.empty)));
        else if (s.parentNode) s.parentNode.removeChild(s);

        return;
      }

      list.forEach(function (it, i) {
        row.appendChild(
          card(it, function () {
            if (opts.onOpen) opts.onOpen(it);
            open(it, list, i, opts.ctx);
          })
        );
      });

      if (opts.more) {
        var m = h(
          'button',
          'card more f',
          '<div class="art">' + Icon('plus', 48) + '</div><div class="t">Show all</div>'
        );

        m.onclick = opts.more;
        row.appendChild(m);
      }

      lazy(row);
    }

    if (items && items.then) {
      for (var i = 0; i < 6; i++)
        row.appendChild(h('div', 'card ghost', '<div class="art"></div><div class="t"></div>'));

      items.then(fill, function (e) {
        row.innerHTML = '';
        row.appendChild(h('p', 'dim pad', esc(e.message)));
      });
    } else fill(items);

    return s;
  }

  function trackList(parent, tracks, opts) {
    opts = opts || {};

    var noAlbum =
      !opts.col &&
      tracks.every(function (t) {
        return !t.album_name;
      });

    var list = h(
        'div',
        'tracks' +
          (opts.compact ? ' compact' : '') +
          (noAlbum || opts.noAlbum ? ' no-al' : '') +
          (opts.noLike ? ' no-like' : '')
      ),
      start = 0,
      end = 0,
      rowH = 76,
      measured = false,
      marked = {},
      rows = {},
      BEFORE = 30,
      AFTER = 50;

    list.innerHTML =
      '<div class="th"><span class="i">#</span><span class="n">Title</span><span class="al">' +
      (opts.albumCol || 'Album') +
      '</span><span class="len">' +
      Icon('clock', 22) +
      '</span></div>';

    var topPad = h('div', 'tpad'),
      bottomPad = h('div', 'tpad');

    list.appendChild(topPad);
    list.appendChild(bottomPad);
    parent.appendChild(list);

    function measure() {
      if (measured || end - start < 2) return;

      var a = rows[start].getBoundingClientRect(),
        b = rows[start + 1].getBoundingClientRect();

      if (b.top - a.top > 20) {
        rowH = b.top - a.top;
        measured = true;
      }
    }

    function pads() {
      topPad.style.height = start * rowH + 'px';
      bottomPad.style.height = (tracks.length - end) * rowH + 'px';
    }

    function build(from, to) {
      var frag = document.createDocumentFragment(),
        fresh = [];

      for (var i = from; i < to; i++) {
        rows[i] = row(tracks[i], i);
        frag.appendChild(rows[i]);
        fresh.push(tracks[i]);
      }

      if (!opts.noLike && fresh.length)
        Cat.checkLikedMany(fresh).then(function () {
          fresh.forEach(function (t) {
            if (t._paint) t._paint(Cat.isLiked(t));
          });
        });

      return frag;
    }

    function drop(i) {
      var r = rows[i];

      if (!r) return;

      if (io)
        $$('[data-bg]', r).forEach(function (el) {
          io.unobserve(el);
        });

      list.removeChild(r);
      delete rows[i];

      // let the removed row be freed
      var t = tracks[i];

      if (t && t._row === r) {
        t._row = null;
        t._paint = null;
      }
    }

    // keep only rows near the focus or scroll position in the page
    function ensure(center) {
      var len = tracks.length;

      if (!len) return;
      center = Math.max(0, Math.min(len - 1, center));

      var nearTop = start > 0 && center - start < 15,
        nearBottom = end < len && end - center < 25,
        outside = center < start || center >= end;

      if (end > 0 && !nearTop && !nearBottom && !outside) return;

      var want0 = Math.max(0, center - BEFORE),
        want1 = Math.min(len, center + AFTER),
        had = Focus.current && list.contains(Focus.current),
        k;

      if (want0 >= end || want1 <= start) {
        for (k = start; k < end; k++) drop(k);
        start = want0;
        end = want0;
      }

      for (k = start; k < want0; k++) drop(k);
      for (k = want1; k < end; k++) drop(k);

      if (want0 < start) list.insertBefore(build(want0, start), topPad.nextSibling);
      if (want1 > Math.max(end, want0))
        list.insertBefore(build(Math.max(end, want0), want1), bottomPad);

      start = want0;
      end = want1;
      pads();
      lazy(list);
      markPlaying();
      measure();
      pads();

      if (had && !list.contains(Focus.current)) {
        var r = rows[Math.min(end - 1, Math.max(start, center))];

        if (r) Focus.set(r.firstChild, true);
      }
    }

    function row(t, i) {
      var r = h('div', 'trow' + (t.missing || marked[i] ? ' missing' : ''));
      var b = h('button', 'tmain f');

      b.innerHTML =
        '<span class="i"><span class="num">' +
        (i + 1) +
        '</span><span class="eq"><i></i><i></i><i></i></span></span>' +
        (opts.noCover
          ? ''
          : '<span class="tc"' + bg(t.cover_small || t.album_cover_url) + '></span>') +
        '<span class="n"><span class="tt">' +
        esc(t.name) +
        (t.explicit ? ' <span class="ex">E</span>' : '') +
        '</span><span class="ta">' +
        esc((t.artist_names || []).join(', ')) +
        '</span></span>' +
        '<span class="al">' +
        esc(opts.col ? opts.col(t) : t.album_name || '') +
        '</span><span class="len">' +
        fmt(t.duration) +
        '</span>';

      b.setAttribute('data-uri', t.uri || '');
      b._i = i;

      b.onclick = function () {
        opts.onPick(b._i);
      };

      r.appendChild(b);

      if (opts.onUp) {
        var up = h('button', 'ico-btn up-btn f', Icon('up', 26));

        up.setAttribute('data-tip', 'Move up');

        up.onclick = function () {
          opts.onUp(b._i);
        };

        r.appendChild(up);
      }

      if (opts.onRemove) {
        var out = h('button', 'ico-btn out-btn f', Icon('close', 26));

        out.setAttribute('data-tip', 'Remove');

        out.onclick = function () {
          opts.onRemove(b._i);
        };

        r.appendChild(out);
      }

      if (t.src && !opts.noLike) {
        var like = h('button', 'ico-btn f like-' + i),
          add = h('button', 'ico-btn f', Icon('plus', 26));

        function paint(on) {
          like.classList.toggle('on', on);
          like.innerHTML = Icon(on ? 'heartFill' : 'heart', 26);
        }

        paint(Cat.isLiked(t));
        t._paint = paint;

        like.onclick = function () {
          var on = !like.classList.contains('on');

          paint(on);

          Cat.toggleLike(t).then(
            function () {
              toast(on ? 'Added to Liked Songs' : 'Removed from Liked Songs');
              syncLikeIcons();
            },
            function (e) {
              paint(!on);
              toast(e.message);
            }
          );
        };

        add.onclick = function () {
          addTo(t);
        };

        r.appendChild(like);
        r.appendChild(add);
      }

      t._row = r;
      return r;
    }

    list.more = function (el) {
      var r = el.closest('.trow'),
        b = r && r.firstChild;

      if (b && b._i != null) ensure(b._i);
    };

    list.view = function (scroller) {
      var top = scroller.getBoundingClientRect().top - topPad.getBoundingClientRect().top;

      ensure(Math.max(0, Math.floor(top / rowH)) + 6);
    };

    list.mark = function (i, missing) {
      marked[i] = missing;
      if (rows[i]) rows[i].classList.toggle('missing', missing);
    };

    // move one song up, rebuilding only the two rows it touches
    list.swapUp = function (i) {
      if (i < 1 || !tracks[i] || !rows[i] || !rows[i - 1]) return null;

      var moved = tracks[i];

      tracks[i] = tracks[i - 1];
      tracks[i - 1] = moved;

      var anchor = rows[i].nextSibling;

      drop(i - 1);
      drop(i);
      list.insertBefore(build(i - 1, i + 1), anchor);
      lazy(list);
      markPlaying();
      return rows[i - 1];
    };

    // take one song out and move the numbers below it up, without redrawing the rows
    list.takeOut = function (i) {
      if (!tracks[i] || !rows[i]) return;

      drop(i);
      tracks.splice(i, 1);
      end--;

      for (var k = i; k < end; k++) {
        rows[k] = rows[k + 1];

        var b = rows[k].firstChild;

        b._i = k;
        $('.num', b).textContent = k + 1;
      }

      delete rows[end];
      pads();
      if (tracks.length) ensure(Math.min(i, tracks.length - 1));
      return rows[Math.min(i, tracks.length - 1)] || null;
    };

    list.focusIndex = function (i) {
      i = Math.max(0, Math.min(tracks.length - 1, i));
      ensure(i);
      if (rows[i]) Focus.set(rows[i].firstChild);
    };

    ensure(0);
    return list;
  }

  function markPlaying() {
    var u = Playback.state.track && Playback.state.track.uri;

    $$('.tmain').forEach(function (b) {
      b.classList.toggle('playing', !!u && b.getAttribute('data-uri') === u);
    });
  }

  function pageHeader(parent, o) {
    var hd = h('header', 'phead' + (o.round ? ' round' : ''));

    hd.innerHTML =
      '<div class="pcover' +
      (o.liked ? ' liked-cover' : '') +
      '"' +
      bg(o.cover) +
      '>' +
      (o.liked ? Icon('heartFill', 120) : '') +
      '</div>' +
      '<div class="pmeta"><div class="over">' +
      esc(o.over) +
      '</div><h1 class="ptitle">' +
      esc(o.title) +
      '</h1>' +
      (o.desc ? '<p class="pdesc">' + esc(o.desc) + '</p>' : '') +
      '<div class="psub">' +
      o.sub +
      '</div><div class="pactions hs"><div class="in"></div></div></div>';

    parent.appendChild(hd);
    lazy(hd);
    if (o.cover && o.tint !== false) tintFrom(o.cover, hd);
    return $('.pactions .in', hd);
  }

  function actionBtn(parent, icon, label, onClick, cls) {
    var b = h(
      'button',
      'abtn f ' + (cls || ''),
      Icon(icon, cls && cls.indexOf('primary') >= 0 ? 40 : 30) +
        (label ? '<span>' + esc(label) + '</span>' : '')
    );

    b.onclick = onClick;
    parent.appendChild(b);
    return b;
  }

  function paintPlayBtn(b) {
    var on = Playback.isContext(b._ctx) && !Playback.state.paused;

    if (b._on === on) return;

    b._on = on;
    b.innerHTML = Icon(on ? 'pause' : 'play', 40);
    b.classList.toggle('playing', on);
  }

  function paintBadge(b) {
    var on = Playback.isTrack(b._song) && !Playback.state.paused;

    if (b._on === on) return;

    b._on = on;
    b.innerHTML = Icon(on ? 'pause' : 'play', 28);
    b.classList.toggle('playing', on);
  }

  // a card for one song: starts it, or pauses it if it is already on
  function songBtn(el, t, start) {
    var badge = $('.play-badge', el);

    badge._song = t;
    badge.classList.add('c-song-play');
    paintBadge(badge);

    el.onclick = function () {
      if (Playback.isTrack(t)) Playback.toggle();
      else start();
    };
  }

  function syncPlayBtns() {
    $$('.c-page-play', els.view).forEach(paintPlayBtn);
    $$('.c-song-play', els.view).forEach(paintBadge);
  }

  // the big round button: starts the page's songs, or pauses them if they are already on
  function playBtn(parent, ctx, start) {
    var b = actionBtn(
      parent,
      'play',
      '',
      function () {
        if (Playback.isContext(ctx)) Playback.toggle();
        else start();
      },
      'primary default c-page-play'
    );

    b._ctx = ctx;
    paintPlayBtn(b);
    return b;
  }

  function shuffleBtn(parent) {
    return actionBtn(
      parent,
      'shuffle',
      'Shuffle',
      function () {
        Playback.setShuffle(!Playback.state.shuffle);
        toast(Playback.state.shuffle ? 'Shuffle on' : 'Shuffle off');
      },
      'c-shuffle' + (Playback.state.shuffle ? ' on' : '')
    );
  }

  var TOP = ['home', 'search', 'library', 'market', 'settings'];

  function go(id, arg, noPush) {
    if (!views[id]) id = 'home';

    if (!noPush) {
      if (TOP.indexOf(id) >= 0)
        history =
          id === 'home'
            ? [['home', arg]]
            : [
                ['home', null],
                [id, arg]
              ];
      else history.push([id, arg]);

      if (history.length > 40) history.splice(1, 1);
    }

    Store.set('nav', history);

    if (current) document.body.classList.remove('page-' + current);
    current = id;
    document.body.classList.add('page-' + id);
    if (els.npv) syncNpv();

    $$('.topnav').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-id') === id);
    });

    $$('.c-queue').forEach(function (b) {
      b.classList.toggle('on', id === 'queue');
    });

    var vs = els.view,
      old = vs.firstElementChild,
      root = h('div', 'in');

    if (old._cleanup) old._cleanup();

    // a new root each time, so a page that loads late can't draw over this one
    vs.replaceChild(root, old);
    Focus.resetScroll(vs);
    els.main.style.removeProperty('--tint');
    views[id](root, arg);
    lazy(vs);
    if (id === 'queue') qSig = queueSig();

    setTimeout(function () {
      if (!Focus.inLayer()) Focus.first(vs);
    }, 0);
  }

  function back() {
    if (history.length > 1) {
      history.pop();

      var p = history[history.length - 1];

      go(p[0], p[1], true);
      return;
    }

    if (current !== 'home') return go('home');
    confirmExit();
  }

  function openQueue() {
    if (current !== 'queue') go('queue');
  }

  function toggleQueue() {
    if (current === 'queue') back();
    else go('queue');
  }

  function refresh() {
    var p = history[history.length - 1];

    if (p) go(p[0], p[1], true);
  }

  function resume() {
    var saved = Store.get('nav', null);

    if (!Array.isArray(saved)) return go('home');

    var pages = saved.filter(function (p) {
      return Array.isArray(p) && views[p[0]];
    });

    if (!pages.length) return go('home');

    var last = pages[pages.length - 1];

    history = pages;

    try {
      go(last[0], last[1], true);
    } catch (e) {
      Log.add('resume', last[0], e.message);
      go('home');
    }
  }

  function layer(cls, html, opts) {
    opts = opts || {};

    var el = h('div', 'layer ' + cls, html);

    document.body.appendChild(el);

    var pop = Focus.push({
      el: el,
      back: function () {
        close();
        if (opts.onBack) opts.onBack();
      },
      key: opts.key
    });

    function close() {
      if (!el.parentNode) return;
      pop();
      el.parentNode.removeChild(el);
      if (opts.onClose) opts.onClose();
    }

    lazy(el);

    setTimeout(function () {
      Focus.first(el);
    }, 0);

    return { el: el, close: close };
  }

  // opts.hold ignores presses for that many ms, for boxes that open on their own
  function dialog(title, body, buttons, opts) {
    opts = opts || {};

    var opened = Date.now();

    function early() {
      return Date.now() - opened < (opts.hold || 0);
    }

    var onBack = (buttons || []).filter(function (b) {
      return b.back;
    })[0];

    var d = layer(
      'dialog-layer',
      '<div class="dialog"><h2>' +
        esc(title) +
        '</h2><div class="dbody">' +
        (body || '') +
        '</div><div class="dbtns"></div></div>',
      { onBack: onBack && onBack.onClick, onClose: opts.onClose, key: early }
    );

    (buttons || []).forEach(function (b, i) {
      var e = h('button', 'pill f' + (i === 0 ? ' primary default' : ''), esc(b.label));

      e.onclick = function () {
        if (early()) return;
        if (b.keep !== true) d.close();
        if (b.onClick) b.onClick(d);
      };

      $('.dbtns', d.el).appendChild(e);
    });

    return d;
  }

  var firstRun = false,
    qSig = '';

  function queueSig(list) {
    return (list || Playback.queue())
      .map(function (t) {
        return t.uri;
      })
      .sort()
      .join();
  }

  // the queue page already shows this list, so it does not have to draw it again
  function queueShown(list) {
    qSig = queueSig(list);
  }

  var NOTES = {
    '0.7.4': [
      'The TV screensaver could still start while music was playing. Fixed.',
      'Report a bug from Settings: scan the code and send it from your phone.'
    ],
    '0.7.3': [
      'Beat flash was skipping beats and stopped after you rewind. Both fixed.',
      'Some songs that had no beat will get one next time you play them.',
      'Moving a song up the queue used to stop the music. Fixed too.',
      'Change the queue, press Next and you get the right song now.',
      'Every song in the queue has an X to take it out.',
      'Songs on the home page show the pause icon while they play.'
    ],
    '0.7.2': [
      'Party queue: friends scan a code and add songs from their phones, and the most voted one plays next. It is on the Queue page.',
      'Autoplay: similar songs keep playing when your queue runs out. Settings > Playback turns it off.',
      'Playlists, albums and Liked Songs have an Add to button, which puts all their songs in the queue or in another playlist.',
      'Free songs you add to the queue play in the order you added them.',
      'Picking a song you added to the queue no longer plays it a second time later.',
      'The queue button closes the queue again and takes you back to where you were.',
      'The big play button on playlists, albums, artists and podcasts turns into pause while they play.',
      'Shuffle starts playlists and Liked Songs on a random song instead of always the first.',
      'A page that loads slowly no longer appears on top of the one you moved on to.',
      'Click a line in the lyrics to jump to that part of the song.',
      'The update reminder comes back every day until you update.',
      'Missed this box? Settings has it under About.'
    ],
    '0.7.1': [
      'The TV screensaver no longer starts while music is playing. It comes back as usual when you pause.'
    ],
    '0.7.0': [
      'Extensions live in the Marketplace again, rebuilt to run on the TV: a sleep timer, skipping very short songs, and the time left in the queue. Add the ones you want, remove them whenever.',
      'Settings can leave explicit songs out of anything that plays, and hide the E tag.',
      'In the queue, the arrow on a song moves it up one place. The plus adds a song to the queue or a playlist.',
      'The beat flash keeps time better, and the Beat button cycles three looks.'
    ]
  };

  function showNotes(versions, opts) {
    var lines = [];

    versions.forEach(function (v) {
      lines = lines.concat(NOTES[v]);
    });

    var body = '<ul class="notes"><li>' + lines.map(esc).join('</li><li>') + '</li></ul>';

    dialog('New in ' + versions[0], body, [{ label: 'OK', back: true }], opts);
  }

  function latestNotes() {
    showNotes(Object.keys(NOTES).slice(0, 1));
  }

  function whatsNew() {
    var v = CFG.version,
      seen = Store.gget('seenNotes', null);

    if (seen === v) return;

    function done() {
      Store.gset('seenNotes', v);
    }

    var missed = Object.keys(NOTES)
      .filter(function (n) {
        return seen ? Updates.newer(n, seen) : n === v;
      })
      .slice(0, 3);

    // a fresh install has nothing to catch up on
    if (!missed.length || (!seen && firstRun)) return done();

    if (Focus.inLayer()) {
      setTimeout(whatsNew, 1000);
      return;
    }

    showNotes(missed, { hold: 800, onClose: done });
  }

  function confirmExit() {
    dialog('Leave TuneDeck?', '<p class="dim">Music stops when you leave.</p>', [
      { label: 'Stay' },
      {
        label: 'Exit',
        onClick: function () {
          window.close();
        }
      }
    ]);
  }

  function qr(text, size) {
    var q = qrcode(0, 'M');

    q.addData(text);
    q.make();

    return (
      '<div class="qr">' +
      q.createSvgTag({
        cellSize: Math.max(4, Math.floor((size || 300) / (q.getModuleCount() + 4))),
        margin: 2,
        scalable: false
      }) +
      '</div>'
    );
  }

  function countSongs(n) {
    return n + (n === 1 ? ' song' : ' songs');
  }

  function toQueue(songs) {
    var list = songs.length > 1 ? songs.filter(Playback.allows) : songs;

    if (!list.length) return toast('Every song here is one you asked to skip');
    if (list.length > 1) toast('Adding to the queue…');

    Playback.enqueueAll(list).then(function (n) {
      if (!n) return;

      if (songs.length === 1) toast('Added to the queue');
      else if (n < songs.length) toast('Added ' + n + ' of ' + songs.length + ' songs to the queue');
      else toast('Added ' + countSongs(n) + ' to the queue');
    });
  }

  function toPlaylist(p, songs) {
    Lib.addToPlaylist(p, songs).then(
      function (n) {
        if (!n) toast('Already in ' + p.name);
        else if (songs.length === 1) toast('Added to ' + p.name);
        else toast('Added ' + countSongs(n) + ' to ' + p.name);
      },
      function (e) {
        toast(e.message);
      }
    );
  }

  // one song or many, from is the playlist they are already in
  function addTo(songs, from) {
    songs = [].concat(songs).filter(function (t) {
      return t && t.src;
    });

    if (!songs.length) return toast('Nothing here can be played');

    var d = layer(
      'dialog-layer',
      '<div class="dialog"><h2>' +
        (songs.length > 1 ? 'Add ' + countSongs(songs.length) + ' to' : 'Add to') +
        '</h2><div class="dlist vs"><div class="in"></div></div></div>'
    );

    var list = $('.dlist .in', d.el);

    function choice(cover, label, onPick) {
      var b = h('button', 'drow f', cover + '<span>' + esc(label) + '</span>');

      b.onclick = function () {
        d.close();
        onPick();
      };

      if (!list.children.length) b.classList.add('default');
      list.appendChild(b);
    }

    function pic(icon) {
      return '<span class="dcov new">' + Icon(icon, 30) + '</span>';
    }

    if (Party.active())
      choice(pic('phone'), 'The party', function () {
        var n = Party.add(songs);

        if (!n) toast('Already in the party');
        else toast('Added ' + (songs.length === 1 ? '' : countSongs(n) + ' ') + 'to the party');
      });

    choice(pic('queue'), 'The queue', function () {
      toQueue(songs);
    });

    choice(pic('plus'), 'New playlist', function () {
      askText('Name your playlist', 'My playlist', 'Create', function (name) {
        Lib.createPlaylist(name, songs).then(
          function () {
            toast('Added to ' + name);
            buildLibrary();
          },
          function (e) {
            toast(e.message);
          }
        );
      });
    });

    Lib.editablePlaylists().then(function (pls) {
      pls.forEach(function (p) {
        if (from && p.id === from) return;

        choice('<span class="dcov"' + bg(p.cover) + '></span>', p.name, function () {
          toPlaylist(p, songs);
        });
      });

      lazy(list);
    });
  }

  function addBtn(parent, songs, from) {
    actionBtn(parent, 'queue', 'Add to', function () {
      addTo(songs(), from);
    });
  }

  function askText(title, value, doneLabel, onDone, onCancel) {
    var d = layer(
      'dialog-layer',
      '<div class="dialog wide"><h2>' +
        esc(title) +
        '</h2><div class="kbd-field"></div><div class="kbd-host"></div></div>',
      { onBack: onCancel }
    );

    var field = $('.kbd-field', d.el);

    field.textContent = value || '';

    var kb = Keyboard.create({
      value: value || '',
      onChange: function (v) {
        field.textContent = v;
      },
      onDone: function (v) {
        if (!v.trim()) return toast('Type a name first');
        d.close();
        onDone(v.trim());
      },
      doneLabel: doneLabel
    });

    $('.kbd-host', d.el).appendChild(kb);

    setTimeout(function () {
      Focus.first(kb);
    }, 0);
  }

  var toastT;

  var skips = 0;

  function skipTip() {
    if (Store.gget('tipChannel', false)) return;

    skips++;
    if (skips < 3) return;
    Store.gset('tipChannel', true);

    var tip = h(
      'div',
      'ch-tip',
      '<div class="tip-key"><span>' +
        Icon('back', 22) +
        '</span><b>CH</b><span>' +
        Icon('back', 22) +
        '</span></div><div class="tip-text"><b>Tip</b>You can also skip songs with the channel up and down buttons on your remote</div>'
    );

    document.body.appendChild(tip);

    requestAnimationFrame(function () {
      tip.classList.add('show');
    });

    setTimeout(function () {
      tip.classList.remove('show');

      setTimeout(function () {
        if (tip.parentNode) tip.parentNode.removeChild(tip);
      }, 400);
    }, 6000);
  }

  function toast(msg) {
    els.toast = els.toast || $('#toast');
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toastT);

    toastT = setTimeout(function () {
      els.toast.classList.remove('show');
    }, 3000);
  }

  function buildTop() {
    var t = els.top,
      prof = Profiles.current();

    t.innerHTML =
      '<button class="tnow f"><span class="tnc"></span><span class="tnm"><span class="tnt">TuneDeck</span><span class="tna">Nothing playing</span></span></button>' +
      '<div class="tcenter"><button class="hbtn topnav f" data-id="home">' +
      Icon('home', 30) +
      '</button>' +
      '<button class="spill topnav f" data-id="search">' +
      Icon('search', 28) +
      '<span>What do you want to play?</span></button></div>' +
      '<div class="tright"><button class="tico topnav f" data-id="market">' +
      Icon('store', 28) +
      '<span class="tip">Marketplace</span></button>' +
      '<button class="tico topnav f" data-id="settings">' +
      Icon('settings', 28) +
      '<span class="tip">Settings</span></button>' +
      '<button class="tav f"><span class="av" style="background:' +
      prof.color +
      '"' +
      bg(prof.avatar) +
      '>' +
      (prof.avatar ? '' : esc(prof.name.charAt(0).toUpperCase())) +
      '</span><span class="tip">' +
      esc(prof.name) +
      ' · switch</span></button></div>';

    $$('.topnav', t).forEach(function (b) {
      b.onclick = function () {
        go(b.getAttribute('data-id'));
      };
    });

    $('.tav', t).onclick = function () {
      Profiles.pick();
    };

    $('.tnow', t).onclick = openPlayer;
    lazy(t);
  }

  function buildLibrary() {
    var p = els.lib,
      mini = !!Store.get('libMini', false);

    document.body.classList.toggle('lib-min', mini);

    p.innerHTML =
      '<div class="lib-top"><button class="lib-head f">' +
      Icon('library', 30) +
      '<h2>Your Library</h2><span class="lib-hint">' +
      Icon(mini ? 'expand' : 'back', 22) +
      '</span></button></div>' +
      '<div class="lchips"></div><div class="llist vs"><div class="in"></div></div>';

    $('.lib-head', p).onclick = function () {
      Store.set('libMini', !mini);
      buildLibrary();

      setTimeout(function () {
        Focus.set($('.lib-head', els.lib));
      }, 0);
    };

    var chips = $('.lchips', p);

    var tabs = [
      ['all', 'All'],
      ['playlists', 'Playlists'],
      ['albums', 'Albums'],
      ['artists', 'Artists']
    ];

    if (SpotifyApi.linked()) tabs.push(['shows', 'Podcasts']);

    tabs.forEach(function (c) {
      var b = h('button', 'chip small f' + (libFilter === c[0] ? ' on' : ''), c[1]);

      b.onclick = function () {
        libFilter = c[0];
        buildLibrary();

        setTimeout(function () {
          Focus.set($('.lchips .on', els.lib));
        }, 0);
      };

      chips.appendChild(b);
    });

    var list = $('.llist .in', p);

    Lib.libraryItems(libFilter).then(
      function (items) {
        list.innerHTML = '';

        items.forEach(function (it) {
          var r = h(
            'button',
            'lrow f' + (it.kind === 'artist' ? ' round' : ''),
            '<span class="lc' +
              (it.liked ? ' liked-cover' : '') +
              '"' +
              bg(cover(it)) +
              '>' +
              (it.liked ? Icon('heartFill', 26) : '') +
              '</span><span class="lm"><span class="lt">' +
              esc(it.name) +
              '</span><span class="ls">' +
              esc(it.libSub || itemSub(it)) +
              '</span></span>'
          );

          r.onclick = function () {
            open(it);
          };

          list.appendChild(r);
        });

        if (!items.length) list.appendChild(h('p', 'dim small pad', 'Nothing here yet.'));
        lazy(list);
      },
      function (e) {
        list.innerHTML = '<p class="dim small pad">' + esc(e.message) + '</p>';
      }
    );
  }

  function seekKeys(el) {
    el._key = function (k) {
      if (k === 'left') {
        Playback.skipBy(-10000);
        return true;
      }

      if (k === 'right') {
        Playback.skipBy(10000);
        return true;
      }

      if (k === 'enter') {
        Playback.toggle();
        return true;
      }

      return false;
    };
  }

  function ctlBtn(parent, icon, fn, cls, size) {
    var e = h('button', 'ico-btn f ' + (cls || ''), Icon(icon, size || 28));

    e.onclick = fn;
    parent.appendChild(e);
    return e;
  }

  function controls(parent, big) {
    var s = big ? 40 : 28;

    ctlBtn(
      parent,
      'shuffle',
      function () {
        Playback.setShuffle(!Playback.state.shuffle);
        toast(Playback.state.shuffle ? 'Shuffle on' : 'Shuffle off');
      },
      'c-shuffle',
      s
    );

    ctlBtn(
      parent,
      'prev',
      function () {
        Playback.prev();
        skipTip();
      },
      '',
      s
    );

    ctlBtn(parent, 'play', Playback.toggle, 'c-play' + (big ? ' big default' : ''), big ? 48 : 32);

    ctlBtn(
      parent,
      'next',
      function () {
        Playback.next();
        skipTip();
      },
      '',
      s
    );
    ctlBtn(parent, 'repeat', cycleRepeat, 'c-repeat', s);
  }

  function seekRow(parent) {
    var r = h(
      'div',
      'seek',
      '<span class="tpos">0:00</span><button class="seekbar f"><span class="sbar"><span class="sfill"></span></span><span class="shint">Left / right: 10s</span></button><span class="tdur">0:00</span>'
    );

    parent.appendChild(r);
    seekKeys($('.seekbar', r));
    seekPointer($('.seekbar', r));
    return r;
  }

  var seekDrag = null;

  function seekRatio(bar, x) {
    var box = $('.sbar', bar).getBoundingClientRect();

    return Math.max(0, Math.min(1, (x - box.left) / box.width));
  }

  function seekHint(bar, x) {
    var d = Playback.duration(),
      hint = $('.shint', bar);

    if (!d) return;
    hint.textContent = fmt(seekRatio(bar, x) * d);
    hint.style.left = x - bar.getBoundingClientRect().left + 'px';
    bar.classList.add('pointing');
  }

  function seekHintOff(bar) {
    var hint = $('.shint', bar);

    hint.textContent = 'Left / right: 10s';
    hint.style.left = '';
    bar.classList.remove('pointing');
  }

  function seekPreview(bar, x) {
    var fill = $('.sfill', bar);

    fill.style.transform = 'scaleX(' + seekRatio(bar, x).toFixed(4) + ')';
    seekHint(bar, x);
  }

  var moveBar = null,
    moveX = 0,
    moveFrame = 0;

  function queueSeekMove(bar, x) {
    moveBar = bar;
    moveX = x;
    if (moveFrame) return;

    moveFrame = requestAnimationFrame(function () {
      moveFrame = 0;
      if (!moveBar) return;
      if (seekDrag === moveBar) seekPreview(moveBar, moveX);
      else seekHint(moveBar, moveX);
    });
  }

  function seekPointer(bar) {
    bar.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || !Playback.duration()) return;
      seekDrag = bar;
      $('.sfill', bar)._drag = true;
      seekPreview(bar, e.clientX);
      e.preventDefault();
    });

    bar.addEventListener('mousemove', function (e) {
      if (!seekDrag) queueSeekMove(bar, e.clientX);
    });

    bar.addEventListener('mouseleave', function () {
      if (seekDrag === bar) return;
      if (moveBar === bar) moveBar = null;
      seekHintOff(bar);
    });
  }

  document.addEventListener('mousemove', function (e) {
    if (seekDrag) queueSeekMove(seekDrag, e.clientX);
  });

  document.addEventListener('mouseup', function (e) {
    if (!seekDrag) return;

    var bar = seekDrag;

    seekDrag = null;
    moveBar = null;
    $('.sfill', bar)._drag = false;
    Playback.seek(seekRatio(bar, e.clientX) * Playback.duration());
    if (!bar.contains(e.target)) seekHintOff(bar);
  });

  function buildBar() {
    var b = els.bar;

    b.innerHTML =
      '<div class="bleft"><button class="bnow f"><span class="bcover"></span><span class="bmeta"><span class="btitle">Nothing playing</span><span class="bartist">Pick something to play</span></span></button>' +
      '<button class="ico-btn f c-like">' +
      Icon('heart', 28) +
      '</button></div><div class="bcenter"><div class="bctl"></div></div><div class="bright"></div>';

    controls($('.bctl', b), false);
    seekRow($('.bcenter', b));

    var right = $('.bright', b);

    ctlBtn(
      right,
      'lyrics',
      function () {
        openPlayer('lyrics');
      },
      'tipb'
    ).setAttribute('data-tip', 'Lyrics');

    ctlBtn(right, 'queue', toggleQueue, 'c-queue');

    els.npvBtn = ctlBtn(right, 'panel', function () {
      setNpv(!npvOpen);
    });

    ctlBtn(right, 'expand', function () {
      openPlayer();
    });

    $('.bnow', b).onclick = function () {
      openPlayer();
    };

    $('.c-like', b).onclick = likeCurrent;
  }

  function cycleRepeat() {
    var order = ['off', 'all', 'track'],
      n = order[(order.indexOf(Playback.state.repeat) + 1) % 3];

    Playback.setRepeat(n);
    toast(n === 'off' ? 'Repeat off' : n === 'all' ? 'Repeat all' : 'Repeat this song');
  }

  function likeCurrent() {
    var t = Playback.state.track;

    if (!t) return;

    var on = !Cat.isLiked(t);

    paintLikes(on);

    Cat.toggleLike(t).then(
      function () {
        toast(on ? 'Added to Liked Songs' : 'Removed from Liked Songs');
      },
      function (e) {
        paintLikes(!on);
        toast(e.message);
      }
    );
  }

  function paintLikes(on) {
    $$('.c-like').forEach(function (e) {
      e.classList.toggle('on', on);
      e.innerHTML = Icon(on ? 'heartFill' : 'heart', e.classList.contains('big') ? 40 : 28);
    });
  }

  function syncLikeIcons() {
    paintLikes(Cat.isLiked(Playback.state.track));
  }

  var shown = '';

  function onState(s, force) {
    var key = [s.paused, s.shuffle, s.repeat, !!s.buffering && !s.paused].join();

    if (key === shown && force !== true) return;
    shown = key;

    $$('.c-play').forEach(function (e) {
      e.innerHTML = Icon(s.paused ? 'play' : 'pause', e.classList.contains('big') ? 48 : 32);
    });

    $$('.c-shuffle').forEach(function (e) {
      e.classList.toggle('on', s.shuffle);
    });

    $$('.c-repeat').forEach(function (e) {
      e.classList.toggle('on', s.repeat !== 'off');
      e.classList.toggle('one', s.repeat === 'track');
    });

    document.body.classList.toggle('buffering', !!s.buffering && !s.paused);
    document.body.classList.toggle('paused', !!s.paused);
  }

  function onTrack(t) {
    $('.btitle').textContent = t ? t.name : 'Nothing playing';
    $('.bartist').textContent = t ? t.artist_names.join(', ') : 'Pick something to play';
    setArt($('.bcover'), t && (t.cover_small || t.album_cover_url));
    $('.tnt', els.top).textContent = t ? t.name : 'TuneDeck';
    $('.tna', els.top).textContent = t ? t.artist_names.join(', ') : 'Nothing playing';
    setArt($('.tnc', els.top), t && (t.cover_small || t.album_cover_url));
    clearTimeout(bgT);

    bgT = setTimeout(function () {
      setBackground(t);
    }, 1200);

    syncLikeIcons();

    if (t)
      Cat.checkLiked(t).then(function () {
        if (Playback.state.track === t) syncLikeIcons();
      });

    Beat.onTrack(t);
    fillNpv(t);
    if (els.player) fillPlayer();
    loadLyrics(t);
    markPlaying();
    syncPlayBtns();
    syncNpv();
  }

  var tmpA = document.createElement('canvas'),
    tmpB = document.createElement('canvas');

  function paintBlur(canvas, img) {
    var w = canvas.width,
      hgt = canvas.height,
      c = canvas.getContext('2d'),
      s = Math.max(w / img.width, hgt / img.height);

    var dw = img.width * s,
      dh = img.height * s,
      dx = (w - dw) / 2,
      dy = (hgt - dh) / 2,
      r = Math.round(w / 48);

    c.clearRect(0, 0, w, hgt);

    if (typeof c.filter === 'string') {
      c.filter = 'blur(' + r + 'px)';
      c.drawImage(img, dx - 2 * r, dy - 2 * r, dw + 4 * r, dh + 4 * r);
      c.filter = 'none';
      return;
    }

    var sw = Math.ceil(w / 8),
      sh = Math.ceil(hgt / 8);

    tmpA.width = sw;
    tmpA.height = sh;
    tmpA.getContext('2d').drawImage(img, dx / 8, dy / 8, dw / 8, dh / 8);

    var src = tmpA,
      dst = tmpB;

    while (sw * 2 < w) {
      sw *= 2;
      sh *= 2;
      dst.width = sw;
      dst.height = sh;
      dst.getContext('2d').drawImage(src, 0, 0, sw, sh);

      var t = src;

      src = dst;
      dst = t;
    }

    c.drawImage(src, 0, 0, w, hgt);
  }

  var bgFlip = 0,
    bgImg = null,
    bgT = null;

  function setBackground(t) {
    var layers = $$('#bg .bgimg'),
      next = layers[bgFlip ^ 1],
      prev = layers[bgFlip],
      url = t && (t.cover_big || t.album_cover_url);

    if (!url) {
      prev.style.opacity = 0;
      next.style.opacity = 0;
      bgImg = null;
      return;
    }

    var img = new Image();

    img.onload = function () {
      bgImg = img;
      paintBlur(next, img);
      next.style.opacity = 1;
      prev.style.opacity = 0;
      bgFlip ^= 1;
      if (els.player) paintBlur($('.pl-bg', els.player), img);
    };

    img.src = url;
    tintFrom(t.cover_small || url, null, '--accent-art');
  }

  var accent = '';

  function setAccent(col) {
    if (col) accent = col;

    [els.npv, els.player].forEach(function (e) {
      if (e && accent) e.style.setProperty('--accent-art', accent);
    });
  }

  // the hues covering most of the cover, biggest first; averaging mixed colors gives grey
  function coverColors(d) {
    var buckets = [],
      k;

    for (k = 0; k < 12; k++) buckets.push({ n: 0, r: 0, g: 0, b: 0 });

    for (var i = 0; i < d.length; i += 4) {
      var r = d[i],
        g = d[i + 1],
        b = d[i + 2],
        mx = Math.max(r, g, b),
        mn = Math.min(r, g, b);

      if (mx - mn < 40 || mx < 50) continue;

      var hue;

      if (mx === r) hue = ((g - b) / (mx - mn) + 6) % 6;
      else if (mx === g) hue = (b - r) / (mx - mn) + 2;
      else hue = (r - g) / (mx - mn) + 4;

      var bucket = buckets[Math.floor(hue * 2) % 12],
        weight = (mx - mn) / 255;

      bucket.n += weight;
      bucket.r += r * weight;
      bucket.g += g * weight;
      bucket.b += b * weight;
    }

    var found = buckets
      .filter(function (b) {
        return b.n > 2;
      })
      .sort(function (a, b) {
        return b.n - a.n;
      });

    return found.slice(0, 4).map(function (b) {
      return [b.r / b.n, b.g / b.n, b.b / b.n];
    });
  }

  // a cover with one hue still gets neighbouring hues to flash with
  function beatPalette(list, fallback) {
    var out = [],
      hues = [];

    // neighbouring buckets often hold the same colour twice
    list.forEach(function (c) {
      var hue = hueOf(c[0], c[1], c[2]);

      var near = hues.some(function (h) {
        var gap = Math.abs(h - hue);

        return Math.min(gap, 360 - gap) < 25;
      });

      if (near) return;

      hues.push(hue);
      out.push(vivid(c[0], c[1], c[2]));
    });

    if (!out.length) out.push(fallback);

    var base = out[0].split(',').map(Number),
      hue = hueOf(base[0], base[1], base[2]),
      grey = Math.max.apply(null, base) - Math.min.apply(null, base) < 20,
      shifts = [40, 320];

    while (out.length < 3) {
      out.push(grey ? out[0] : hsl((hue + shifts.shift()) % 360, 0.7));
    }

    return out;
  }

  function hueOf(r, g, b) {
    var mx = Math.max(r, g, b),
      mn = Math.min(r, g, b),
      d = mx - mn,
      hue = 0;

    if (!d) return 0;

    if (mx === r) hue = ((g - b) / d) % 6;
    else if (mx === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;

    return (hue * 60 + 360) % 360;
  }

  function vivid(r, g, b) {
    var mx = Math.max(r, g, b) / 255,
      mn = Math.min(r, g, b) / 255,
      sat = (mx - mn) / (1 - Math.abs(mx + mn - 1) || 1);

    if (sat < 0.12) return '235,235,235';
    return hsl(hueOf(r, g, b), Math.max(sat, 0.6));
  }

  function hsl(hue, sat) {
    var light = 0.62,
      c = (1 - Math.abs(2 * light - 1)) * sat,
      x = c * (1 - Math.abs(((hue / 60) % 2) - 1)),
      m = light - c / 2,
      rgb = [0, 0, 0];

    if (hue < 60) rgb = [c, x, 0];
    else if (hue < 120) rgb = [x, c, 0];
    else if (hue < 180) rgb = [0, c, x];
    else if (hue < 240) rgb = [0, x, c];
    else if (hue < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];

    return rgb
      .map(function (v) {
        return Math.round((v + m) * 255);
      })
      .join(',');
  }

  function syncBadges() {
    document.body.classList.toggle('no-e', !!Store.get('hideE', true));
  }

  var artRgb = '';

  function tintOn() {
    return Store.get('tint', true) && !document.body.classList.contains('themed');
  }

  function setArtColor(rgb) {
    if (rgb) artRgb = rgb;

    var on = tintOn() && !!artRgb;

    document.body.classList.toggle('tinted', on);
    if (on) document.body.style.setProperty('--art-rgb', artRgb);

    // the beat flash follows the cover even when a theme keeps the rest of the ui
    if (artRgb) document.body.style.setProperty('--beat-rgb', artRgb);
  }

  function tintFrom(url, el, prop) {
    var img = new Image();

    img.crossOrigin = 'anonymous';

    img.onload = function () {
      try {
        var c = document.createElement('canvas');

        c.width = c.height = 24;

        var x = c.getContext('2d');

        x.drawImage(img, 0, 0, 24, 24);

        var d = x.getImageData(0, 0, 24, 24).data,
          r = 0,
          g = 0,
          b = 0,
          n = 0;

        for (var i = 0; i < d.length; i += 4) {
          var mx = Math.max(d[i], d[i + 1], d[i + 2]),
            mn = Math.min(d[i], d[i + 1], d[i + 2]);

          if (mx - mn > 28) {
            r += d[i];
            g += d[i + 1];
            b += d[i + 2];
            n++;
          }
        }

        if (!n)
          for (i = 0; i < d.length; i += 4) {
            r += d[i];
            g += d[i + 1];
            b += d[i + 2];
            n++;
          }

        r /= n;
        g /= n;
        b /= n;

        var l = (Math.max(r, g, b) + Math.min(r, g, b)) / 2,
          k = l > 105 ? 105 / l : l < 50 ? 60 / Math.max(l, 1) : 1;

        var col =
          'rgb(' + Math.round(r * k) + ',' + Math.round(g * k) + ',' + Math.round(b * k) + ')';

        if (prop === '--accent-art') {
          var found = coverColors(d),
            art = found.length ? vivid(found[0][0], found[0][1], found[0][2]) : vivid(r, g, b);

          setAccent(col);
          setArtColor(art);
          Beat.colors(beatPalette(found, art));
        } else if (prop) el.style.setProperty(prop, col);
        else {
          el.style.setProperty('--tint', col);
          els.main.style.setProperty('--tint', col);
        }
      } catch (e) {}
    };

    img.src = url;
  }

  function setNpv(on) {
    npvOpen = on;
    syncNpv();
    els.npvBtn.classList.toggle('on', on);
  }

  function syncNpv() {
    var shown = npvOpen && !!Playback.state.track;

    document.body.classList.toggle('npv', shown);
    els.npv.setAttribute('aria-hidden', shown && current !== 'search' ? 'false' : 'true');
    if (!shown && Focus.current && els.npv.contains(Focus.current)) Focus.first(els.view);
  }

  function fillNpv(t) {
    var p = els.npv;

    if (!t) {
      p.innerHTML = '';
      return;
    }

    var ctx = Playback.context();

    p.innerHTML =
      '<div class="vs npv-scroll"><div class="in">' +
      '<div class="npv-head"><span>' +
      esc(ctx && ctx.name ? ctx.name : 'Now playing') +
      '</span><button class="ico-btn f npv-close">' +
      Icon('close', 26) +
      '</button></div>' +
      '<button class="npv-art f"' +
      bg(t.cover_big || t.album_cover_url) +
      '></button>' +
      '<div class="npv-row"><div class="npv-meta"><div class="npv-title">' +
      esc(t.name) +
      '</div><div class="npv-artist">' +
      esc(t.artist_names.join(', ')) +
      '</div></div>' +
      '<button class="ico-btn f c-like">' +
      Icon('heart', 28) +
      '</button><button class="ico-btn f npv-add">' +
      Icon('plus', 28) +
      '</button></div>' +
      '<button class="npv-card lyr-card f"><div class="card-head"><span>Lyrics</span><span class="card-act">Show</span></div><div class="lyr-mini"><p class="lm-msg">Looking for lyrics…</p></div></button>' +
      '<div class="npv-card next-card"><div class="card-head"><span>Next in queue</span></div><div class="next-body"></div><div class="next-left"></div></div>' +
      '<button class="npv-card about f"><div class="card-head"><span>' +
      (t.episode ? 'About the show' : 'About the artist') +
      '</span></div><div class="about-body"><div class="about-name">' +
      esc(t.artist_names[0]) +
      '</div></div></button>' +
      '</div></div>';

    lazy(p);

    $('.npv-close', p).onclick = function () {
      setNpv(false);
    };

    $('.npv-art', p).onclick = function () {
      openPlayer();
    };

    $('.c-like', p).onclick = likeCurrent;

    $('.npv-add', p).onclick = function () {
      addTo(t);
    };

    $('.lyr-card', p).onclick = function () {
      openPlayer('lyrics');
    };

    $('.about', p).onclick = function () {
      if (t.show_id) go('show', t.show_id);
      else if (t.artist_id) go('artist', t.artist_id);
    };

    syncLikeIcons();
    fillNext();
    renderMiniLyrics();

    if (t.artist_id)
      Cat.artistInfo(t.artist_id).then(
        function (a) {
          if (Playback.state.track !== t) return;

          $('.about-body', p).innerHTML =
            '<div class="about-img"' +
            bg(a.avatar_big || a.avatar) +
            '></div><div class="about-name">' +
            esc(a.name) +
            '</div>' +
            '<div class="dim small">' +
            (a.genres && a.genres.length
              ? esc(a.genres.slice(0, 3).join(' · '))
              : a.followers
                ? count(a.followers) + ' followers'
                : 'Artist') +
            '</div>';

          lazy(p);
        },
        function () {}
      );
  }

  function paintQueueLeft() {
    if (!npvOpen) return;

    var el = $('.next-card .next-left', els.npv);

    if (!el) return;

    var s = queueLeft();

    el.textContent = s;
    el.style.display = s ? '' : 'none';
  }

  // the whole queue, this song included, not the song named above it
  function queueLeft() {
    if (!Ext.tweakOn('queuetime')) return '';

    var q = Playback.queue(),
      rest = q.slice(Playback.index() + 1);

    if (!rest.length) return '';

    var ms = rest.reduce(function (n, t) {
      return n + (t.duration || 0);
    }, Math.max(0, Playback.duration() - Playback.position()));

    return ms ? fmt(ms) + ' left in the queue' : '';
  }

  function fillNext() {
    var nb = $('.next-body', els.npv);

    if (!nb) return;

    var q = Playback.queue(),
      n = q[Playback.index() + 1] || Autoplay.songs()[0],
      key = n ? n.uri : '-';

    if (nb._key === key) return;
    nb._key = key;


    nb.innerHTML = n
      ? '<div class="next-item"><span class="tc"' +
        bg(n.cover_small || n.album_cover_url) +
        '></span><span class="nm"><span class="tt">' +
        esc(n.name) +
        '</span><span class="ta">' +
        esc(n.artist_names.join(', ')) +
        '</span></span></div>'
      : '<p class="dim small">Nothing up next</p>';

    lazy(nb);
  }

  function loadLyrics(t) {
    lyr.lines = [];
    lyr.idx = -2;
    lyr.result = null;

    var req = ++lyr.req;

    renderMiniLyrics();
    if (els.player) renderPlayerLyrics();
    if (!t) return;

    if (t.episode) {
      lyr.result = { lines: [], synced: false, plain: '', episode: true };
      renderMiniLyrics();
      if (els.player) renderPlayerLyrics();
      return;
    }

    var o = t.orig;

    var meta = o
      ? {
          uri: t.uri,
          name: o.name,
          artist_names: [o.artist.split(',')[0]],
          album_name: o.album,
          duration: t.duration
        }
      : t;

    Lyrics.load(meta).then(function (r) {
      if (req !== lyr.req) return;
      lyr.lines = r.lines;
      lyr.result = r;
      renderMiniLyrics();
      if (els.player) renderPlayerLyrics();
    });
  }

  function renderMiniLyrics() {
    var mini = $('.lyr-mini', els.npv);

    if (!mini) return;

    var r = lyr.result;

    mini.innerHTML = !Playback.state.track
      ? ''
      : !r
        ? '<p class="lm-msg">Looking for lyrics…</p>'
        : r.synced
          ? '<div class="lm prev"></div><div class="lm cur">• • •</div><div class="lm nxt"></div>'
          : '<p class="lm-msg">' +
            (r.episode
              ? 'Podcasts don’t have lyrics.'
              : r.plain
                ? 'Lyrics aren’t synced for this song. Open to read them.'
                : 'No lyrics found for this song.') +
            '</p>';

    lyr.idx = -2;
  }

  // line switches land on time instead of waiting for the next 250ms tick
  function scheduleLyric(p, i) {
    clearTimeout(lyr.timer);

    var t = Playback.state.track,
      next = lyr.lines[i + 1];

    if (!next || !t || Playback.state.paused) return;

    var wait = next.t - (p + Lyrics.offset(t.uri) + 150);

    if (wait > 400) return;

    lyr.timer = setTimeout(
      function () {
        lyricTick(Playback.position());
      },
      Math.max(0, wait)
    );
  }

  function lyricTops(box) {
    if (lyr.tops && lyr.tops.length === box.children.length) return lyr.tops;

    lyr.view = box.parentNode.clientHeight;
    lyr.tops = [];
    lyr.heights = [];

    for (var k = 0; k < box.children.length; k++) {
      lyr.tops.push(box.children[k].offsetTop);
      lyr.heights.push(box.children[k].offsetHeight);
    }

    return lyr.tops;
  }

  function lyricTick(p) {
    if (!lyr.lines.length) return;

    var t = Playback.state.track,
      i = Lyrics.indexAt(lyr.lines, p + Lyrics.offset(t.uri) + 150);

    scheduleLyric(p, i);
    if (i === lyr.idx) return;

    lyr.idx = i;

    var mini = $('.lyr-mini', els.npv);

    if (mini && $('.cur', mini)) {
      $('.prev', mini).textContent = i > 0 ? lyr.lines[i - 1].text : '';
      $('.cur', mini).textContent = i >= 0 ? lyr.lines[i].text || '• • •' : '• • •';
      $('.nxt', mini).textContent = lyr.lines[i + 1] ? lyr.lines[i + 1].text : '';
    }

    var box = els.player && $('.pl-lines', els.player);

    if (box && box.children.length === lyr.lines.length) {
      var tops = lyricTops(box),
        lines = box.children,
        view = lyr.view,
        y = i >= 0 ? Math.round(view * 0.38 - tops[i]) : Math.round(view * 0.38);

      // lines that would be cut by the edges fade out, a mask there is slow to redraw on tvs
      for (var n = 0; n < lines.length; n++) {
        var top = tops[n] + y,
          bottom = top + lyr.heights[n],
          out = top < 0 || bottom > view;

        lines[n].classList.toggle('past', n < i);
        lines[n].classList.toggle('on', n === i);
        lines[n].classList.toggle('out', out);
        lines[n].classList.toggle('edge', !out && (top < view * 0.15 || bottom > view * 0.85));
      }

      box.style.transform = 'translate3d(0,' + y + 'px,0)';
    }
  }

  var clockTimer = null;

  var clockText = '';

  function paintClock() {
    var el = els.player && $('.pl-clock', els.player);

    if (!el || !els.player.classList.contains('show-clock')) return;

    var text = new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit'
    });

    if (text === clockText && el.textContent) return;
    clockText = text;
    el.textContent = text;
  }

  function prefs() {
    var p = Store.get('player', null) || {};

    return {
      cover: p.cover !== false,
      lyrics: p.lyrics !== false,
      info: p.info !== false,
      dark: !!p.dark,
      clock: !!p.clock,
      beat: !!p.beat,
      look: BEAT_LOOKS.indexOf(p.look) >= 0 ? p.look : BEAT_LOOKS[0],
      bar: p.bar !== false
    };
  }

  var BEAT_LOOKS = ['lights', 'corners', 'edges'],
    BEAT_NAMES = { lights: 'Stage lights', corners: 'Corners', edges: 'Edges' };

  // each press goes to the next look, and after the last one turns the beat off
  function nextBeatLook() {
    var p = prefs(),
      next = p.beat ? BEAT_LOOKS[BEAT_LOOKS.indexOf(p.look) + 1] : BEAT_LOOKS[0];

    p.beat = !!next;
    if (next) p.look = next;
    Store.set('player', p);
    applyPlayerMode();

    toast(next ? 'Beat: ' + BEAT_NAMES[next] : 'Beat off');
    if (next === BEAT_LOOKS[0]) Beat.turnedOn();
  }

  function openPlayer(mode) {
    if (!Playback.state.track) return toast('Play something first');

    if (mode === 'lyrics') {
      var p = prefs();

      if (!p.lyrics) {
        p.lyrics = true;
        Store.set('player', p);
      }
    }

    if (els.player) {
      applyPlayerMode();
      return;
    }

    var L = layer(
      'full player',
      '<canvas class="pl-bg" width="384" height="216"></canvas><div class="pl-shade"></div><div class="pl-beats"></div>' +
        '<div class="pl-clock"></div><div class="pl-top"><button class="pill f pl-back">' +
        Icon('back', 28) +
        '<span>Back</span></button><div class="pl-from"></div><div class="pl-now"><span class="pn-c"></span><span><b class="pn-t"></b><span class="pn-a"></span></span></div>' +
        '<div class="pl-toggles"><button class="tog f t-cover">' +
        Icon('image', 26) +
        '<span>Cover</span></button><button class="tog f t-lyrics">' +
        Icon('lyrics', 26) +
        '<span>Lyrics</span></button>' +
        '<button class="tog f t-info">' +
        Icon('text', 26) +
        '<span>Info</span></button>' +
        '<button class="tog f t-dark">' +
        Icon('moon', 26) +
        '<span>Dark</span></button>' +
        '<button class="tog f t-beat">' +
        Icon('music', 26) +
        '<span>Beat</span></button>' +
        '<button class="tog f t-clock">' +
        Icon('clock', 26) +
        '<span>Clock</span></button>' +
        '<span class="pl-sync"><button class="tog f t-early">Earlier</button><span class="pl-off">0.0s</span><button class="tog f t-late">Later</button></span></div></div>' +
        '<div class="pl-body"><div class="pl-left"><div class="pl-art"></div><div class="pl-meta"><div class="pl-title"></div><div class="pl-artist"></div></div></div>' +
        '<div class="pl-lyrics"><div class="pl-view"><div class="pl-lines"></div></div><div class="pl-empty"></div></div></div>' +
        '<div class="pl-foot"><button class="ico-btn f pl-hide">' +
        Icon('down', 34) +
        '</button><div class="pl-ctl"></div><div class="pl-extra"></div></div>' +
        '<button class="ico-btn f pl-show">' +
        Icon('up', 34) +
        '</button>',
      {
        onClose: function () {
          els.player = null;
          Beat.detach();
          clearInterval(clockTimer);
        }
      }
    );

    els.player = L.el;
    setAccent();
    Beat.attach($('.pl-beats', L.el));
    clearInterval(clockTimer);
    clockTimer = setInterval(paintClock, 5000);
    $('.pl-back', L.el).onclick = L.close;
    controls($('.pl-ctl', L.el), true);

    var ex = $('.pl-extra', L.el);
    var lk = ctlBtn(ex, 'heart', likeCurrent, 'c-like big', 40);

    ctlBtn(
      ex,
      'queue',
      function () {
        L.close();
        openQueue();
      },
      'c-openq',
      34
    );

    ctlBtn(
      ex,
      'user',
      function () {
        var t = Playback.state.track;

        L.close();
        if (t && t.show_id) go('show', t.show_id);
        else if (t && t.artist_id) go('artist', t.artist_id);
      },
      '',
      34
    );

    seekRow($('.pl-foot', L.el));

    $('.pl-lines', L.el).onclick = function (e) {
      var line = e.target.closest('.ln');

      if (line) seekToLine([].indexOf.call(this.children, line));
    };

    $('.t-cover', L.el).onclick = function () {
      toggle('cover');
    };

    $('.t-lyrics', L.el).onclick = function () {
      toggle('lyrics');
    };

    $('.t-dark', L.el).onclick = function () {
      toggle('dark');
    };

    $('.t-info', L.el).onclick = function () {
      toggle('info');
    };

    $('.t-clock', L.el).onclick = function () {
      toggle('clock');
    };

    $('.pl-hide', L.el).onclick = function () {
      toggle('bar');
      Focus.set($('.pl-show', L.el));
    };

    $('.pl-show', L.el).onclick = function () {
      toggle('bar');
      Focus.set($('.pl-hide', L.el));
    };

    $('.t-beat', L.el).onclick = nextBeatLook;

    $('.t-early', L.el).onclick = function () {
      nudge(100);
    };

    $('.t-late', L.el).onclick = function () {
      nudge(-100);
    };

    fillPlayer();
    onState(Playback.state, true);
    syncLikeIcons();

    setTimeout(function () {
      Focus.set($('.c-play.big', L.el));
    }, 0);
  }

  function toggle(what) {
    var p = prefs();

    p[what] = !p[what];
    Store.set('player', p);
    applyPlayerMode();
  }

  function applyPlayerMode() {
    var P = els.player;

    if (!P) return;

    var p = prefs(),
      t = Playback.state.track,
      ep = !!(t && t.episode);

    P.classList.toggle('episode', ep);
    P.classList.toggle('no-cover', !p.cover);
    P.classList.toggle('no-lyrics', !p.lyrics || ep);
    P.classList.toggle('dark', p.dark);
    P.classList.toggle('no-info', !p.info);
    $('.t-info', P).classList.toggle('on', p.info);
    $('.t-cover', P).classList.toggle('on', p.cover);
    $('.t-lyrics', P).classList.toggle('on', p.lyrics);
    $('.t-dark', P).classList.toggle('on', p.dark);
    P.classList.toggle('show-clock', p.clock);
    $('.t-clock', P).classList.toggle('on', p.clock);
    P.classList.toggle('beat-on', p.beat);

    BEAT_LOOKS.forEach(function (look) {
      P.classList.toggle('beat-' + look, p.look === look);
    });

    P.classList.toggle('foot-hidden', !p.bar);
    $('.t-beat', P).classList.toggle('on', p.beat);
    Beat.enable(p.beat);
    paintClock();
    lyr.tops = null;
    lyr.idx = -2;
  }

  function fillPlayer() {
    var P = els.player,
      t = Playback.state.track;

    if (!P || !t) return;
    setArt($('.pl-art', P), t.cover_big || t.album_cover_url);
    if (bgImg) paintBlur($('.pl-bg', P), bgImg);
    $('.pl-title', P).textContent = t.name;
    P.classList.toggle('long-title', t.name.length > 36);
    P.classList.toggle('xlong-title', t.name.length > 70);
    $('.pl-artist', P).textContent = t.artist_names.join(', ');
    setArt($('.pn-c', P), t.cover_small || t.album_cover_url);
    $('.pn-t', P).textContent = t.name;
    $('.pn-a', P).textContent = t.artist_names.join(', ');

    var ctx = Playback.context(),
      guest = Party.pickedBy(t);

    $('.pl-from', P).innerHTML = guest
      ? '<span class="dim">Added by</span> ' + esc(guest)
      : ctx && ctx.name ? '<span class="dim">Playing from</span> ' + esc(ctx.name) : '';

    $('.pl-off', P).textContent = syncLabel(t);
    applyPlayerMode();
    renderPlayerLyrics();
  }

  function renderPlayerLyrics() {
    var P = els.player;

    if (!P) return;

    var r = lyr.result,
      box = $('.pl-lines', P),
      empty = $('.pl-empty', P),
      t = Playback.state.track;

    lyr.tops = null;
    P.classList.remove('lyr-none', 'lyr-plain', 'lyr-loading');
    box.innerHTML = '';
    empty.innerHTML = '';
    box.style.transform = '';

    if (!r) {
      P.classList.add('lyr-loading');

      box.innerHTML =
        '<div class="ln sk"></div><div class="ln sk s2"></div><div class="ln sk s3"></div>';

      return;
    }

    if (r.synced) {
      box.innerHTML = r.lines
        .map(function (l) {
          return (
            '<div class="ln' + (l.text ? '' : ' gap') + '">' + esc(l.text || '• • •') + '</div>'
          );
        })
        .join('');

      lyr.idx = -2;
      return;
    }

    if (r.plain) {
      P.classList.add('lyr-plain');
      box.innerHTML = '<div class="plain">' + esc(r.plain).replace(/\n/g, '<br>') + '</div>';

      var view = $('.pl-view', P),
        y = 0;

      view.className = 'pl-view f';

      view._key = function (k) {
        if (k !== 'up' && k !== 'down') return false;

        var max = Math.max(0, box.scrollHeight - view.clientHeight + 80);

        if ((k === 'up' && y <= 0) || (k === 'down' && y >= max)) return false;
        y = Math.max(0, Math.min(max, y + (k === 'down' ? 240 : -240)));
        box.style.transform = 'translate3d(0,' + -y + 'px,0)';
        return true;
      };

      return;
    }

    P.classList.add('lyr-none');

    empty.innerHTML =
      '<div class="em-icon">' +
      Icon('lyrics', 56) +
      '</div><h3>No lyrics for this one</h3><p class="dim">We couldn’t find lyrics for “' +
      esc(t ? t.name : '') +
      '”.</p>';
  }

  function seekToLine(i) {
    var t = Playback.state.track,
      line = lyr.lines[i];

    if (!t || !line) return;
    Playback.seek(line.t - Lyrics.offset(t.uri));
    lyricTick(Playback.position());
  }

  function syncLabel(t) {
    var o = Lyrics.songOffset(t.uri);

    return (o > 0 ? '+' : o < 0 ? '−' : '') + (Math.abs(o) / 1000).toFixed(1) + 's';
  }

  function nudge(ms) {
    var t = Playback.state.track;

    if (!t) return;
    Lyrics.setOffset(t.uri, Lyrics.songOffset(t.uri) + ms);
    lyr.idx = -2;

    var o = Lyrics.songOffset(t.uri),
      s =
        o === 0
          ? 'Lyrics timing reset'
          : 'Lyrics ' +
            (Math.abs(o) / 1000).toFixed(1) +
            's ' +
            (o > 0 ? 'earlier' : 'later') +
            ' for this song';

    if (els.player) $('.pl-off', els.player).textContent = syncLabel(t);
    toast(s);
  }

  var lastSec = -1,
    lastF = -1,
    fills = document.getElementsByClassName('sfill'),
    curs = document.getElementsByClassName('tpos'),
    durs = document.getElementsByClassName('tdur');

  function tick() {
    var t = Playback.state.track;

    if (t) {
      var p = Playback.position(),
        d = Playback.duration(),
        f = d ? Math.min(1, p / d) : 0,
        sec = Math.floor(p / 1000),
        i;

      if (sec !== lastSec || Math.abs(f - lastF) > 0.01) {
        lastSec = sec;
        lastF = f;
        for (i = 0; i < curs.length; i++) curs[i].textContent = fmt(p);
        for (i = 0; i < durs.length; i++) durs[i].textContent = fmt(d);

        for (i = 0; i < fills.length; i++)
          if (!fills[i]._drag) fills[i].style.transform = 'scaleX(' + f.toFixed(4) + ')';

        paintQueueLeft();
      }

      lyricTick(p);
    }
  }

  function init() {
    firstRun = !Store.get('nav', null);
    els.top = $('#top');
    els.lib = $('#lib');
    els.main = $('#main');
    els.view = $('#view');
    els.npv = $('#npv');
    els.bar = $('#bar');
    els.toast = $('#toast');
    buildTop();
    buildLibrary();
    buildBar();
    syncBadges();
    Playback.on('track', onTrack);
    Playback.on('state', onState);
    Playback.on('queue', fillNext);
    Playback.on('state', syncPlayBtns);
    Playback.on('queue', syncPlayBtns);

    var qT = null;

    function redrawQueue(ms) {
      clearTimeout(qT);

      qT = setTimeout(function () {
        if (current === 'queue') refresh();
      }, ms);
    }

    Playback.on('track', function () {
      if (current === 'queue') redrawQueue(900);
    });

    // spotify hands over the songs after it hands over the one playing, so the page has to catch up
    Playback.on('queue', function () {
      if (current !== 'queue') return;

      var sig = queueSig();

      // the same songs in a new order are already on screen
      if (sig === qSig) return;

      qSig = sig;
      redrawQueue(400);
    });

    Autoplay.onChange(function () {
      fillNext();
      if (current === 'queue') redrawQueue(400);
    });

    Playback.on('played', function (e) {
      if (e.context && e.context.id && !SpotifyApi.linked()) Library.addRecent(e.context);
    });

    Playback.on('error', function (e) {
      toast(e.message + (e.track ? ': ' + e.track.name : ''));
    });

    Playback.on('sleep', function () {
      toast('Sleep timer: stopped the music');
    });

    Playback.on('engine', function (sp) {
      if (sp.status === 'error') toast(sp.error);
    });

    Library.onChange(function (what) {
      if (what === 'playlists' || what === 'saved' || what === 'following') buildLibrary();
    });

    Focus.on('focus', function (el) {
      var l = el.closest('.tracks');

      if (l && l.more) l.more(el);
      prefetchSoon(el);
    });

    Focus.on('scroll', function (p) {
      $$('.tracks', p).forEach(function (l) {
        if (l.view) l.view(p);
      });
    });

    Focus.on('back', back);
    Focus.on('play', Playback.resume);
    Focus.on('pause', Playback.pause);

    Focus.on('ff', function () {
      Playback.skipBy(10000);
    });

    Focus.on('rw', function () {
      Playback.skipBy(-10000);
    });

    Focus.on('chup', function () {
      Store.gset('tipChannel', true);
      Playback.next();
    });

    Focus.on('chdown', function () {
      Store.gset('tipChannel', true);
      Playback.prev();
    });

    Focus.on('yellow', function () {
      openPlayer('lyrics');
    });

    Focus.on('blue', function () {
      openPlayer();
    });

    Focus.on('any', function (k) {
      if (k === 'red' || k === 'green') {
        nudge(k === 'red' ? 100 : -100);
        return true;
      }

      return false;
    });

    onState(Playback.state);
    setNpv(true);
    setInterval(tick, 250);
    setTimeout(whatsNew, 1200);
  }

  return {
    init: init,
    go: go,
    back: back,
    refresh: refresh,
    resume: resume,
    register: function (id, fn) {
      views[id] = fn;
    },
    buildLibrary: buildLibrary,
    buildTop: buildTop,
    shuffleBtn: shuffleBtn,
    playBtn: playBtn,
    songBtn: songBtn,
    latestNotes: latestNotes,
    h: h,
    esc: esc,
    fmt: fmt,
    ago: ago,
    count: count,
    bg: bg,
    lazy: lazy,
    card: card,
    tile: tile,
    shelf: shelf,
    open: open,
    trackList: trackList,
    queueShown: queueShown,
    pageHeader: pageHeader,
    actionBtn: actionBtn,
    layer: layer,
    dialog: dialog,
    askText: askText,
    qr: qr,
    toast: toast,
    addBtn: addBtn,
    openPlayer: openPlayer,
    syncTint: function () {
      setArtColor();
    },
    syncBadges: syncBadges,
    current: function () {
      return current;
    }
  };
})();
