var Focus = (function () {
  var KEYS = {
    37: 'left',
    38: 'up',
    39: 'right',
    40: 'down',
    13: 'enter',
    461: 'back',
    8: 'back',
    27: 'back',
    415: 'play',
    19: 'pause',
    413: 'stop',
    417: 'ff',
    412: 'rw',
    403: 'red',
    404: 'green',
    405: 'yellow',
    406: 'blue',
    33: 'chup',
    34: 'chdown'
  };

  var cur = null,
    handlers = {},
    layers = [];

  function root() {
    return layers.length ? layers[layers.length - 1].el : document;
  }

  // chrome 53 offsetParent skips transformed parents, so measure on screen
  function offsetIn(el, inner) {
    var a = el.getBoundingClientRect(),
      b = inner.getBoundingClientRect();

    return { x: a.left - b.left, y: a.top - b.top, w: el.offsetWidth, h: el.offsetHeight };
  }

  function scrollTo(p, off) {
    var inner = p.firstElementChild,
      vert = p.classList.contains('vs');

    p._off = off;

    inner.style.transform = vert
      ? 'translate3d(0,' + -off + 'px,0)'
      : 'translate3d(' + -off + 'px,0,0)';
  }

  function scrollInto(el) {
    var p = el.parentNode;

    while (p && p !== document.body) {
      if (p.classList && (p.classList.contains('vs') || p.classList.contains('hs'))) {
        var inner = p.firstElementChild,
          vert = p.classList.contains('vs');

        var o = offsetIn(el, inner),
          view = vert ? p.clientHeight : p.clientWidth,
          size = vert ? inner.scrollHeight : inner.scrollWidth;

        if (!vert) {
          if (p._pad == null) {
            var cs = getComputedStyle(p);

            p._pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
          }

          view -= p._pad;
        }

        var pos = vert ? o.y : o.x,
          len = vert ? o.h : o.w,
          cur0 = p._off || 0,
          pad = vert ? 120 : 80,
          off = cur0;

        var row = vert ? el.closest('.shelf') : null;

        if (row && p.contains(row)) {
          off = offsetIn(row, inner).y - 24;
        } else if (pos - cur0 < pad) off = pos - pad;
        else if (pos + len - cur0 > view - pad) off = pos + len - view + pad;

        off = Math.max(0, Math.min(off, Math.max(0, size - view)));
        if (off !== cur0) scrollTo(p, off);
      }

      p = p.parentNode;
    }
  }

  function set(el, fromPointer) {
    if (!el) return;
    if (cur) cur.classList.remove('focus');
    cur = el;
    el.classList.add('focus');

    var row = el.closest('.hs');

    if (row) row._last = el;

    var reg = el.closest('.region');

    if (reg) reg._last = el;
    if (!fromPointer) scrollInto(el);
    if (handlers.focus) handlers.focus(el);
  }

  function usable(el) {
    return el.offsetParent !== null && !el.disabled && !el.closest('[aria-hidden="true"]');
  }

  function clip(el) {
    var p = el.parentNode;

    while (p && p !== document.body) {
      if (p.classList && p.classList.contains('vs')) return p.getBoundingClientRect();
      p = p.parentNode;
    }

    return { top: 0, bottom: window.innerHeight };
  }

  var gen = 0;

  function rect(el) {
    var r = el.getBoundingClientRect(),
      p = el.closest('.vs');

    if (!p) return r;

    if (p._gen !== gen) {
      var m = getComputedStyle(p.firstElementChild).transform,
        v = m && m !== 'none' ? m.slice(m.indexOf('(') + 1, -1).split(',') : null;

      p._gen = gen;
      p._drift = (v ? -parseFloat(v[v.length === 16 ? 13 : 5]) : 0) - (p._off || 0);
    }

    if (!p._drift) return r;

    return {
      left: r.left,
      right: r.right,
      width: r.width,
      height: r.height,
      top: r.top + p._drift,
      bottom: r.bottom + p._drift
    };
  }

  function onScreen(el) {
    var r = rect(el),
      c = clip(el);

    return r.bottom > c.top + 8 && r.top < c.bottom - 8;
  }

  function seen(el) {
    var r = rect(el),
      c = clip(el),
      top = Math.max(r.top, c.top),
      bottom = Math.min(r.bottom, c.bottom);

    return {
      left: r.left,
      right: r.right,
      width: r.width,
      top: top,
      bottom: bottom,
      height: Math.max(0, bottom - top)
    };
  }

  function score(dir, c, r) {
    var vert = dir === 'up' || dir === 'down',
      gap,
      ov,
      mid;

    var tv = Math.min(16, c.height / 2),
      th = Math.min(16, c.width / 2);

    if (dir === 'down') {
      if (r.top < c.bottom - tv) return -1;
      gap = r.top - c.bottom;
    } else if (dir === 'up') {
      if (r.bottom > c.top + tv) return -1;
      gap = c.top - r.bottom;
    } else if (dir === 'right') {
      if (r.left < c.right - th) return -1;
      gap = r.left - c.right;
    } else {
      if (r.right > c.left + th) return -1;
      gap = c.left - r.right;
    }

    if (vert) {
      ov = Math.min(c.right, r.right) - Math.max(c.left, r.left);
      mid = Math.min(Math.abs(r.left + r.right - c.left - c.right) / 2, Math.abs(r.left - c.left));
    } else {
      ov = Math.min(c.bottom, r.bottom) - Math.max(c.top, r.top);
      mid = Math.abs(r.top + r.bottom - c.top - c.bottom) / 2;
    }

    return Math.max(0, gap) + (ov > 0 ? 0 : 60 - ov * (vert ? 2 : 3)) + mid * 0.05;
  }

  function move(dir) {
    var all = [].slice.call(root().querySelectorAll('.f')).filter(usable);

    if (!all.length) return;
    if (!cur || all.indexOf(cur) < 0) return set(all[0]);
    gen++;

    var sc = cur.closest('.vs');

    if (sc && !onScreen(cur)) {
      var vis = all.filter(function (e) {
        return sc.contains(e) && onScreen(e);
      });

      if (vis.length) return set(dir === 'up' ? vis[vis.length - 1] : vis[0]);
    }

    var c = seen(cur),
      best = null,
      bs = Infinity,
      inBest = null,
      ibs = Infinity;

    all.forEach(function (el) {
      if (el === cur) return;

      var mine = sc && sc.contains(el);

      if (!mine && !onScreen(el)) return;

      var s = score(dir, c, mine && !onScreen(el) ? rect(el) : seen(el));

      if (s < 0) return;

      if (s < bs) {
        bs = s;
        best = el;
      }

      if (mine && s < ibs) {
        ibs = s;
        inBest = el;
      }
    });

    if (inBest && (dir === 'up' || dir === 'down')) best = inBest;
    if (!best) return;

    function ok(el) {
      return el && all.indexOf(el) >= 0;
    }

    var reg = best.closest('.region');

    if (
      reg &&
      reg.id !== 'top' &&
      reg.id !== 'bar' &&
      reg !== cur.closest('.region') &&
      ok(reg._last) &&
      onScreen(reg._last) &&
      score(dir, c, seen(reg._last)) >= 0
    )
      return set(reg._last);

    if (dir === 'up' || dir === 'down') {
      var row = best.closest('.hs');

      if (row && row !== cur.closest('.hs') && ok(row._last)) best = row._last;
    }

    set(best);
  }

  function key(e) {
    var k = KEYS[e.keyCode];

    if (!k) return;
    e.preventDefault();

    var top = layers.length ? layers[layers.length - 1] : null;

    if (top && top.key && top.key(k, e) === true) return;
    if (cur && cur._key && cur._key(k, e) === true) return;
    if (handlers.any && handlers.any(k, e) === true) return;

    if (k === 'enter') {
      if (cur) cur.click();
    } else if (k === 'left' || k === 'right' || k === 'up' || k === 'down') move(k);
    else if (k === 'back') {
      if (top && top.back) top.back();
      else if (handlers.back) handlers.back(e);
    } else if (handlers[k]) handlers[k](e);
  }

  document.addEventListener('keydown', key);

  var shown = true,
    pointing = true,
    ax = 0,
    ay = 0,
    lastKey = 0;

  document.addEventListener('cursorStateChange', function (e) {
    shown = !(e.detail && e.detail.visibility === false);
    if (!shown) pointing = false;
  });

  document.addEventListener(
    'keydown',
    function () {
      lastKey = Date.now();
      pointing = false;
      ax = -1;
    },
    true
  );

  document.addEventListener('mousemove', function (e) {
    if (!shown) return;

    if (!pointing) {
      if (ax < 0) {
        ax = e.clientX;
        ay = e.clientY;
        return;
      }

      if (Math.abs(e.clientX - ax) + Math.abs(e.clientY - ay) < 40 || Date.now() - lastKey < 300)
        return;

      pointing = true;
    }

    var el = e.target.closest && e.target.closest('.f');

    if (el && el !== cur && root().contains(el) && usable(el)) set(el, true);
  });

  document.addEventListener('wheel', function (e) {
    var p = e.target.closest && e.target.closest('.vs');

    if (!p || !root().contains(p)) return;
    e.preventDefault();

    var dy = e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? p.clientHeight : 1);

    if (!dy) return;

    var inner = p.firstElementChild,
      step = (dy > 0 ? 1 : -1) * Math.max(90, Math.min(Math.abs(dy), 400));

    var max = Math.max(0, inner.scrollHeight - p.clientHeight),
      off = Math.max(0, Math.min(max, (p._off || 0) + step));

    if (off !== (p._off || 0)) {
      scrollTo(p, off);
      if (handlers.scroll) handlers.scroll(p, off + p.clientHeight >= max - 400);
    }
  });

  return {
    set: set,
    move: move,
    on: function (k, fn) {
      handlers[k] = fn;
    },
    get current() {
      return cur;
    },
    first: function (scope) {
      var el =
        (scope || root()).querySelector('.f.default') || (scope || root()).querySelector('.f');

      if (!el || !document.body.contains(el)) return;

      var top = layers[layers.length - 1];

      // a page loading behind a box gets the focus once the box closes
      if (top && !top.el.contains(el)) {
        layers[0].prev = el;
        return;
      }

      set(el);
    },
    push: function (layer) {
      layer.prev = cur;
      layers.push(layer);

      return function () {
        var i = layers.indexOf(layer);

        if (i >= 0) layers.splice(i, 1);

        if (layer.prev && document.body.contains(layer.prev)) set(layer.prev);
        else {
          cur = null;
          move('down');
        }
      };
    },
    inLayer: function () {
      return layers.length > 0;
    },
    resetScroll: function (scroller) {
      scroller._off = 0;
      scroller.firstElementChild.style.transform = '';
    }
  };
})();
