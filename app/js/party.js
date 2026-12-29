// guests add songs from their phones, the most voted one plays next
var Party = (function () {
  var LIMITS = [1, 2, 3, 5, 10];
  var KEEP_FOUND = 400;

  var on = false,
    url = '',
    list = [],
    next = null,
    now = null,
    found = {},
    foundUris = [],
    lastAdded = 0,
    handing = false,
    retryTimer = 0,
    pushTimer = 0,
    endsAt = 0,
    ended = false,
    changed = null;

  function limit(n) {
    if (n != null) {
      Store.set('partyLimit', n);
      push();
    }

    return Store.get('partyLimit', 3);
  }

  function reset() {
    on = false;
    url = '';
    list = [];
    next = null;
    now = null;
    found = {};
    foundUris = [];
    handing = false;
    clearTimeout(retryTimer);
    clearTimeout(pushTimer);
    if (changed) changed();
  }

  function forPhone(item) {
    return (
      item && {
        uri: item.track.uri,
        name: item.track.name,
        artist: item.track.artist_names.join(', '),
        cover: item.track.cover_small || '',
        by: item.by,
        key: item.guest,
        voters: item.voters
      }
    );
  }

  function push() {
    if (!on) return;
    clearTimeout(pushTimer);

    pushTimer = setTimeout(function () {
      Helper.call('partyState', {
        state: {
          limit: limit(),
          now: forPhone(now),
          next: forPhone(next && !next.removed ? next : null),
          list: list.map(forPhone)
        }
      }).catch(function (e) {
        Log.add('party state', e.message);
      });
    }, 50);

    if (changed) changed();
  }

  function sort() {
    list.sort(function (a, b) {
      return b.voters.length - a.voters.length || a.added - b.added;
    });
  }

  // spotify can't reorder its queue without a restart, so it only ever gets one song ahead
  function handOver() {
    if (!on || next || handing || !list.length) return Promise.resolve();

    var s = Playback.state,
      item = list[0];

    if (!s.track || (s.paused && ended)) {
      list.shift();
      next = item;
      next.misses = 0;
      ended = false;
      push();
      Playback.play([item.track], 0, { name: 'Party queue' });

      // it never started, so put it back for the next try
      clearTimeout(retryTimer);

      retryTimer = setTimeout(function () {
        if (next !== item) return;

        next = null;
        if (!item.removed) list.unshift(item);
        push();
      }, 20000);

      return Promise.resolve();
    }

    if (s.paused) return Promise.resolve();

    handing = true;
    list.shift();
    next = item;
    next.misses = 0;
    push();

    return Playback.enqueue(item.track).then(function (ok) {
      handing = false;
      if (ok || next !== item) return;

      next = null;
      if (!item.removed) list.unshift(item);
      push();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(handOver, 30000);
    });
  }

  // spotify can swap a song for the same one under another id
  function same(a, b) {
    return a.uri === b.uri || (a.name === b.name && a.artist_names[0] === b.artist_names[0]);
  }

  function onTrack(t) {
    if (!on || !t) return;

    if (next && same(next.track, t)) {
      now = next;
      next = null;

      if (now.removed) {
        now = null;
        push();

        // the next pick has to be in place before this one is skipped
        handOver().then(Playback.next);
        return;
      }

      UI.toast(now.by + ' picked ' + now.track.name);
    } else {
      if (now && !same(now.track, t)) now = null;

      // two other songs went by, so the player lost it
      if (next && ++next.misses > 1) {
        if (!next.removed) list.unshift(next);
        next = null;
      }
    }

    push();
    handOver();
  }

  function onState(s) {
    if (!s.paused) {
      endsAt = Date.now() + Playback.duration() - Playback.position();
      ended = false;
    } else if (endsAt) {
      ended = Date.now() > endsAt - 2500;
      endsAt = 0;
    }

    handOver();
  }

  function waiting(guest) {
    return list.concat(next || []).filter(function (item) {
      return item.guest === guest && !item.removed;
    }).length;
  }

  function find(uri) {
    return list.filter(function (item) {
      return item.track.uri === uri;
    })[0];
  }

  function fail(status, message) {
    var e = new Error(message);

    e.status = status;
    return e;
  }

  function search(ev) {
    var q = ev.q.trim();

    if (!q) return { songs: [] };

    return Cat.search(q).then(function (r) {
      return {
        songs: r.tracks
          .filter(function (t) {
            return t && t.src && Playback.allows(t);
          })
          .slice(0, 15)
          .map(function (t) {
            if (!found[t.uri]) foundUris.push(t.uri);
            found[t.uri] = t;
            if (foundUris.length > KEEP_FOUND) delete found[foundUris.shift()];

            return {
              uri: t.uri,
              name: t.name,
              artist: t.artist_names.join(', '),
              cover: t.cover_small || ''
            };
          })
      };
    });
  }

  function add(ev) {
    var t = found[ev.uri],
      there = find(ev.uri);

    if (there) {
      if (there.voters.indexOf(ev.guest) < 0) there.voters.push(ev.guest);
      sort();
      push();
      return { message: 'Already on the list, so it got your vote' };
    }

    if ((next && next.track.uri === ev.uri) || (now && now.track.uri === ev.uri))
      throw fail(409, 'That one is already on');

    if (!t) throw fail(404, 'Search for that song again');

    if (waiting(ev.guest) >= limit())
      throw fail(
        409,
        'You have ' + limit() + (limit() === 1 ? ' song' : ' songs') + ' waiting. Let one play first'
      );

    list.push({
      track: t,
      by: ev.name,
      guest: ev.guest,
      voters: [ev.guest],
      added: ++lastAdded
    });

    sort();
    push();
    UI.toast(ev.name + ' added ' + t.name);
    handOver();
    return { message: 'Added' };
  }

  // songs from the remote, there is no limit on those
  function addHere(songs) {
    var by = (Profiles.current() || {}).name || 'TV',
      count = 0;

    songs.slice(0, 50).forEach(function (t) {
      if (find(t.uri)) return;
      if ((next && next.track.uri === t.uri) || (now && now.track.uri === t.uri)) return;

      count++;

      list.push({
        track: t,
        by: by,
        guest: 'tv',
        voters: ['tv'],
        added: ++lastAdded
      });
    });

    sort();
    push();
    handOver();
    return count;
  }

  function vote(ev) {
    var item = find(ev.uri);

    if (!item) throw fail(404, 'That song is not waiting any more');

    var at = item.voters.indexOf(ev.guest);

    if (at < 0) item.voters.push(ev.guest);
    else item.voters.splice(at, 1);

    sort();
    push();
    return {};
  }

  function drop(ev) {
    var item = find(ev.uri);

    if (!item || item.guest !== ev.guest) throw fail(404, 'That song is not waiting any more');

    list.splice(list.indexOf(item), 1);
    push();
    return { message: 'Removed' };
  }

  var KINDS = { search: search, add: add, vote: vote, remove: drop };

  function onEvent(ev) {
    if (ev.event === 'closed') {
      var was = on;

      reset();
      if (was) UI.toast(ev.reason || 'The party queue closed');
      return;
    }

    if (ev.event !== 'party' || !on || !KINDS.hasOwnProperty(ev.kind)) return;

    Promise.resolve(ev)
      .then(KINDS[ev.kind])
      .then(
        function (data) {
          return { id: ev.id, status: 200, data: data };
        },
        function (e) {
          return { id: ev.id, status: e.status || 502, data: { error: e.message } };
        }
      )
      .then(function (answer) {
        return Helper.call('partyReply', answer);
      })
      .catch(function (e) {
        Log.add('party reply', e.message);
      });
  }

  function start() {
    if (on) return Promise.resolve(url);

    return Helper.open('party', onEvent)
      .then(function () {
        return Helper.call('party', { on: true });
      })
      .then(
        function (r) {
          on = true;
          url = r.url;
          Log.add('party on');
          push();
          return url;
        },
        function (e) {
          Helper.close('party');
          throw e;
        }
      );
  }

  function stop() {
    if (!on) return;

    Helper.call('party', { on: false })
      .catch(function () {})
      .then(function () {
        Helper.close('party');
      });

    reset();
  }

  function takeBack(item) {
    var queue = Playback.queue(),
      at = queue.indexOf(item.track, Playback.index() + 1);

    if (at >= 0) {
      queue.splice(at, 1);
      Playback.setQueue(queue);
    }

    next = null;
  }

  function remove(item) {
    var at = list.indexOf(item);

    if (at >= 0) list.splice(at, 1);
    else if (item === next) {
      item.removed = true;

      // spotify can't take a song back, so there it gets skipped when it comes up
      if (item.track.src.source !== 'spotify') takeBack(item);
    }

    push();
    handOver();
  }

  // taken out on the queue page
  function tookOut(t) {
    if (!next || !same(next.track, t)) return;

    next = null;
    push();
    handOver();
  }

  Playback.on('track', onTrack);
  Playback.on('state', onState);

  Playback.on('seek', function () {
    if (endsAt) endsAt = Date.now() + Playback.duration() - Playback.position();
  });

  return {
    start: start,
    stop: stop,
    limit: limit,
    limits: LIMITS,
    add: addHere,
    remove: remove,
    tookOut: tookOut,
    active: function () {
      return on;
    },
    url: function () {
      return url;
    },
    songs: function () {
      return (next && !next.removed ? [next] : []).concat(list);
    },
    isNext: function (item) {
      return item === next;
    },
    pickedBy: function (t) {
      return now && t && same(now.track, t) ? now.by : '';
    },
    onChange: function (fn) {
      changed = fn;
    }
  };
})();

(function () {
  var h = UI.h,
    esc = UI.esc;

  function row(parent, icon, title, sub, tag) {
    var b = h(
      'button',
      'set-row f',
      Icon(icon, 30) +
        '<span><span class="t">' +
        esc(title) +
        '</span><span class="s">' +
        esc(sub) +
        '</span></span>' +
        (tag ? '<span class="tag gone">' + esc(tag) + '</span>' : '')
    );

    parent.appendChild(b);
    return b;
  }

  function votes(item) {
    var n = item.voters.length;

    return n + (n === 1 ? ' vote' : ' votes');
  }

  function askRemove(item) {
    UI.dialog('Remove ' + item.track.name + '?', '<p class="dim">Added by ' + esc(item.by) + '</p>', [
      { label: 'Keep', back: true },
      {
        label: 'Remove',
        onClick: function () {
          Party.remove(item);
        }
      }
    ]);
  }

  UI.register('party', function (root) {
    root.appendChild(h('h1', 'page-title', 'Party queue'));

    var body = h('div');

    root.appendChild(body);

    function off(message) {
      body.innerHTML = '';

      body.appendChild(
        h(
          'p',
          'lead dim',
          esc(
            message ||
              'Friends scan a code and add songs from their phones. The song with the most votes plays next.'
          )
        )
      );

      row(body, 'phone', 'Start the party', 'Works for phones on the same Wi-Fi as this TV').onclick =
        begin;

      Focus.first(body);
    }

    function begin() {
      Party.start().then(
        function () {
          if (document.body.contains(root)) paint();
        },
        function (e) {
          off(e.message);
        }
      );
    }

    function paintSongs(box) {
      var songs = Party.songs(),
        at = [].indexOf.call(box.querySelectorAll('.f'), Focus.current);

      box.innerHTML = '';

      box.appendChild(h('h2', 'sub-h', 'Coming up'));

      if (!songs.length)
        box.appendChild(h('p', 'dim', 'Nothing yet. Songs show up here as people add them.'));
      else if (Playback.state.track && Playback.state.paused)
        box.appendChild(h('p', 'lead dim', 'The music is paused. Press play and these come after it.'));

      songs.forEach(function (item) {
        var sub = 'Added by ' + item.by + ' · ' + (Party.isNext(item) ? 'up next' : votes(item));

        row(
          box,
          'music',
          item.track.name + ' · ' + item.track.artist_names.join(', '),
          sub,
          'Remove'
        ).onclick = function () {
          askRemove(item);
        };
      });

      // a box is open over the page, so the row it came from is gone
      if (Focus.inLayer()) return Focus.first(body);
      if (at < 0) return;

      var rows = box.querySelectorAll('.f');

      if (rows.length) Focus.set(rows[Math.min(at, rows.length - 1)]);
      else Focus.first(body);
    }

    function paint() {
      body.innerHTML = '';

      body.appendChild(
        h(
          'div',
          'qr-box',
          '<div class="qr-slot">' +
            UI.qr(Party.url(), 280) +
            '</div><div class="qr-text"><h3>Scan to add songs</h3>' +
            '<p class="dim">No app and no Spotify account needed, just the same Wi-Fi as this TV. You can leave this page, the party keeps going.</p>' +
            '<p>' +
            esc(Party.url()) +
            '</p></div>'
        )
      );

      var controls = h('div', 'set-sec party-controls');

      body.appendChild(controls);

      var lim = row(controls, 'user', '', 'Press left or right to change it');

      function paintLimit() {
        var n = Party.limit();

        lim.querySelector('.t').textContent =
          'Each person can have ' + n + (n === 1 ? ' song' : ' songs') + ' waiting';
      }

      lim._key = function (k) {
        if (k !== 'left' && k !== 'right') return false;

        var i = Party.limits.indexOf(Party.limit()) + (k === 'left' ? -1 : 1);

        Party.limit(Party.limits[Math.max(0, Math.min(Party.limits.length - 1, i))]);
        paintLimit();
        return true;
      };

      paintLimit();

      row(controls, 'close', 'End the party', 'The code stops working and waiting songs are cleared').onclick =
        function () {
          Party.stop();
        };

      var box = h('div', 'set-sec');

      body.appendChild(box);
      paintSongs(box);

      Party.onChange(function () {
        if (!Party.active()) return off();
        paintSongs(box);
      });

      Focus.first(body);
    }

    root._cleanup = function () {
      Party.onChange(null);
    };

    if (Party.active()) paint();
    else off();
  });
})();
