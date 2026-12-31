// needs playwright-core: CHROME=/path/to/chrome node test/app-test.js
'use strict';

const { spawn } = require('child_process');

const http = require('http'),
  https = require('https'),
  net = require('net'),
  path = require('path'),
  fs = require('fs');

const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');

const ROOT = path.join(__dirname, '..');
const BASE = 'http://127.0.0.1:9999';
const KEY = '0123456789abcdef0123456789abcdef';

const WAV = (() => {
  const rate = 8000,
    n = rate * 90,
    b = Buffer.alloc(44 + n, 128);

  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write('data', 36);
  b.writeUInt32LE(n, 40);
  return b;
})();

const LRC =
  '[00:10.00]Hello there my friend\n[00:14.00]\n[00:20.00]Second line here\n[00:30.00]<00:30.00>Word <00:30.80>by <00:31.60>word';

function audius(id, name) {
  return {
    uri: 'audius:' + id,
    id,
    name,
    artist_names: ['Tester'],
    album_name: '',
    album_cover_url: '',
    cover_big: '',
    cover_small: '',
    duration: 90000,
    src: { source: 'audius', id }
  };
}

const PALM_SHIM = `
  window.PalmServiceBridge = function () { this.es = null; };
  PalmServiceBridge.prototype.call = function (uri, params) {
    var self = this, once = !JSON.parse(params || '{}').subscribe;
    this.es = new EventSource('/luna?uri=' + encodeURIComponent(uri) + '&payload=' + encodeURIComponent(params));
    this.es.onmessage = function (e) { if (once) self.es.close(); if (self.onservicecallback) self.onservicecallback(e.data); };
  };
  PalmServiceBridge.prototype.cancel = function () { if (this.es) this.es.close(); };`;

const CHROMIUM53_IO = `
  (function () {
    var IO = window.IntersectionObserver;
    window.IntersectionObserver = function (cb, opts) {
      return new IO(function (es, o) { cb(es.map(function (e) { return { target: e.target, intersectionRatio: e.intersectionRatio, boundingClientRect: e.boundingClientRect }; }), o); }, opts);
    };
  })();`;

let failed = 0,
  count = 0,
  seen = 0;

// PART=2/3 runs one third of the tests, ONLY=queue runs the ones with that in the name
const [part, parts] = (process.env.PART || '1/1').split('/').map(Number);
const only = new RegExp(process.env.ONLY || '');

// these share one phone session, so they stay together
const SESSION_TESTS = 8;

async function test(name, fn) {
  const n = seen++;
  const mine = n < SESSION_TESTS ? part === 1 : n % parts === part - 1;

  if (!mine || !only.test(name)) return;

  count++;

  try {
    await fn();
    console.log('ok   ' + name);
  } catch (e) {
    failed++;

    console.log(
      'FAIL ' +
        name +
        '\n     ' +
        String(e.stack || e)
          .split('\n')
          .slice(0, 4)
          .join('\n     ')
    );
  }
}

function ok(c, m) {
  if (!c) throw new Error('assertion failed: ' + m);
}

function eq(a, b, m) {
  if (a !== b)
    throw new Error(m + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;

  for (;;) {
    const v = await fn();

    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(100);
  }
}

function req(method, p, body, tls) {
  return new Promise((resolve, reject) => {
    const r = (tls ? https : http).request(
      {
        host: '127.0.0.1',
        port: tls ? 8900 : 8899,
        path: p,
        method,
        agent: false,
        rejectUnauthorized: false
      },
      (res) => {
        let b = '';

        res.on('data', (d) => (b += d));

        res.on('end', () => {
          let j = null;

          try {
            j = JSON.parse(b);
          } catch (e) {}

          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: b,
            json: j
          });
        });
      }
    );

    r.on('error', reject);
    if (body != null) r.write(body);
    r.end();
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const c = net.connect(port, '127.0.0.1');

    c.on('connect', () => {
      c.destroy();
      resolve(true);
    });

    c.on('error', () => resolve(false));
  });
}

const hbCalls = () =>
  new Promise((resolve) =>
    http.get(BASE + '/hbchannel', (res) => {
      let b = '';

      res.on('data', (d) => (b += d));
      res.on('end', () => resolve(JSON.parse(b)));
    })
  );

async function newPage(browser, opts = {}) {
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 }
  });

  await ctx.addInitScript(PALM_SHIM);
  await ctx.addInitScript(WATCH_FLASHES);
  if (opts.chromium53) await ctx.addInitScript(CHROMIUM53_IO);

  const tokenCalls = [];

  await ctx.route(
    (u) => !/^http:\/\/127\.0\.0\.1:9999\//.test(u.href),
    (route) => {
      const u = route.request().url();

      if (u === 'https://accounts.spotify.com/api/token') {
        tokenCalls.push(new URLSearchParams(route.request().postData()));

        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            access_token: 'AT',
            refresh_token: 'RT',
            expires_in: 3600
          })
        });
      }

      if (/^https:\/\/api\.audius\.co\/v1\/tracks\/[^/]+\/stream/.test(u)) {
        const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');

        if (!m)
          return route.fulfill({
            status: 200,
            contentType: 'audio/wav',
            headers: { 'Accept-Ranges': 'bytes' },
            body: WAV
          });

        const a = +m[1],
          z = m[2] ? Math.min(+m[2], WAV.length - 1) : WAV.length - 1;

        return route.fulfill({
          status: 206,
          contentType: 'audio/wav',
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Range': 'bytes ' + a + '-' + z + '/' + WAV.length
          },
          body: WAV.slice(a, z + 1)
        });
      }

      if (u.indexOf('https://lrclib.net/api/get') === 0)
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ syncedLyrics: LRC, plainLyrics: 'x' })
        });

      if (u.indexOf('https://api.spotify.com/v1/me') === 0 && !/\/me\//.test(u)) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'tester',
            display_name: 'Test Person',
            images: [],
            product: 'premium'
          })
        });
      }

      return route.abort();
    }
  );

  const page = await ctx.newPage();

  page.on('pageerror', (e) => console.log('     page error:', e.message));
  await page.goto(BASE + '/app/assets/note.svg');

  await page.evaluate((seed) => {
    localStorage.clear();
    Object.keys(seed).forEach((k) => localStorage.setItem(k, JSON.stringify(seed[k])));
  }, opts.seed || {});

  await page.goto(BASE + '/app/index.html');
  return { ctx, page, tokenCalls };
}

// flashes are handed over early with a start time, so note those and not when it was asked
const LEAD = -30;
const WATCH_FLASHES = `
  (function () {
    var real = Element.prototype.animate, runs = [];

    Element.prototype.animate = function (frames) {
      var run = real.apply(this, arguments);

      if (/\\bbt\\b/.test(this.className)) runs.push({ run: run, frames: frames, asked: performance.now() });
      return run;
    };

    // one entry a beat, without the ones taken back
    window.flashes = function (since) {
      var out = [], now = performance.now();

      runs.forEach(function (r) {
        var at = r.run.startTime;

        if (at === null || at > now || at < (since || 0)) return;

        var beat = out.filter(function (b) { return Math.abs(b.at - at) < 1; })[0];

        if (!beat) out.push(beat = { at: at, asked: r.asked, lights: [] });
        beat.lights.push(r.frames[1].opacity);
      });

      return out.sort(function (a, b) { return a.at - b.at; });
    };
  })();`;

const FREE_PROFILE = {
  'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1 }],
  'g:lastProfile': 'u1'
};

// a player that ignores the first pause, the way spotify does mid-song-change
const FAKE_SDK = `(function () {
  function Player(o) {
    this.o = o;
    this.on = {};
    window.fake = this;
    this.pauses = 0;
    this.stubborn = true;
    this.skips = 0;
  }

  Player.prototype.addListener = function (name, fn) {
    this.on[name] = fn;
  };

  Player.prototype.connect = function () {
    var self = this;

    setTimeout(function () {
      self.on.ready({ device_id: 'dev1' });
    }, 0);

    return Promise.resolve(true);
  };

  Player.prototype.pause = function () {
    this.pauses++;

    if (this.stubborn) this.stubborn = false;
    else this.say({ paused: true });

    return Promise.resolve();
  };

  Player.prototype.nextTrack = function () {
    this.skips++;
    return Promise.resolve();
  };

  Player.prototype.say = function (o) {
    var t = {
      id: o.id || 'b',
      uri: 'spotify:track:' + (o.id || 'b'),
      name: o.name || 'Song B',
      duration_ms: 90000,
      artists: [{ name: 'A' }],
      album: { name: 'Al', images: [] }
    };

    this.on.player_state_changed({
      paused: !!o.paused,
      position: o.position || 0,
      duration: 90000,
      shuffle: false,
      repeat_mode: 0,
      context: { uri: null },
      track_window: { current_track: t, next_tracks: [], previous_tracks: [] }
    });
  };

  Player.prototype.setVolume = function () {
    return Promise.resolve();
  };

  Player.prototype.getVolume = function () {
    return Promise.resolve(1);
  };

  window.Spotify = { Player: Player };
  window.onSpotifyWebPlaybackSDKReady();
})();`;

(async () => {
  const bridge = spawn(process.execPath, ['--max-http-header-size=200000', path.join(__dirname, 'bridge.js')], {
    env: Object.assign({}, process.env, {
      NODE_PATH: path.join(__dirname, 'stub')
    }),
    stdio: ['ignore', 'pipe', 'inherit']
  });

  await new Promise((resolve) => bridge.stdout.once('data', resolve));

  const browser = await chromium.launch({ executablePath: process.env.CHROME });

  await test('a fresh install never calls the Homebrew Channel', async () => {
    const before = (await hbCalls()).length;
    const { ctx, page } = await newPage(browser);

    await page.waitForSelector('.welcome');
    await sleep(500);
    eq((await hbCalls()).length, before, 'no exec calls');
    await ctx.close();
  });

  await test('an upgraded TV removes the 0.5 root helper once', async () => {
    const before = (await hbCalls()).length;
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await until(async () => (await hbCalls()).length > before, 'exec call');

    const cmd = (await hbCalls())[before];

    ok(cmd.indexOf('rm -f /var/lib/webosbrew/init.d/tunedeck') >= 0, 'removes the boot link');
    ok(cmd.indexOf('rm -rf /var/lib/webosbrew/tunedeck') >= 0, 'removes the state folder');

    ok(
      cmd.indexOf('pkill -f "/com.ice.tunedeck/helpe[r]/"') >= 0,
      'stops the old processes without matching itself'
    );

    await page.reload();
    await sleep(800);
    eq((await hbCalls()).length, before + 1, 'only once');
    await ctx.close();
  });

  let shared;

  await test('Settings opens the phone connection and shows its code', async () => {
    ok(!(await portOpen(8899)), 'nothing listening before');
    shared = await newPage(browser, { seed: FREE_PROFILE });
    await shared.page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');
    await shared.page.evaluate(() => UI.go('settings'));

    const url = await until(
      () =>
        shared.page.evaluate(() => {
          const e = document.querySelector('.qr-url');

          return e && e.textContent;
        }),
      'phone url'
    );

    ok(/^http:\/\/[\d.]+:8899\/[a-z2-9]{8}\/$/.test(url), 'phone url ' + url);
    shared.code = url.match(/8899\/(\w+)\//)[1];

    ok(
      await shared.page.evaluate(
        () =>
          !!document.querySelector(
            '.qr-slot svg, .qr-slot canvas, .qr-slot table, .qr-slot img, .qr-slot div'
          )
      ),
      'QR drawn'
    );

    ok((await portOpen(8899)) && (await portOpen(8900)), 'ports open');

    ok(
      !/isn.t running|Reinstall/.test(await shared.page.evaluate(() => document.body.innerText)),
      'old helper message gone'
    );
  });

  await test('an upload from the phone is imported into the library', async () => {
    const lib = {
      playlists: [
        {
          name: 'Road Trip',
          items: [
            { track: { trackName: 'One', artistName: 'A', albumName: 'X' } },
            { track: { trackName: 'Two', artistName: 'B', albumName: 'Y' } }
          ]
        }
      ]
    };

    const r = await req(
      'POST',
      '/' + shared.code + '/api/upload?name=Playlist1.json',
      JSON.stringify(lib)
    );

    eq(r.status, 200, 'upload ' + r.body);

    await until(
      () =>
        shared.page.evaluate(() =>
          /Imported 1 playlists \(2 songs\)/.test(document.getElementById('toast').textContent)
        ),
      'import toast'
    );

    const names = await shared.page.evaluate(() => Library.playlists().map((p) => p.name));

    ok(names.indexOf('Road Trip') >= 0, 'playlist saved: ' + names);

    ok(
      fs.readFileSync('/tmp/tunedeck-app.log', 'utf8').indexOf('helper session') >= 0,
      'log reached the service while open'
    );
  });

  await test('the phone page: oversize files refused on the phone, a real upload goes through to the TV', async () => {
    const phone = await browser.newPage({
      viewport: { width: 400, height: 800 }
    });

    await phone.goto('http://127.0.0.1:8899/' + shared.code + '/');
    await phone.waitForSelector('#file', { state: 'attached' });

    await phone.setInputFiles('#file', {
      name: 'huge.zip',
      mimeType: 'application/zip',
      buffer: Buffer.alloc(33 * 1024 * 1024)
    });

    await until(
      () => phone.evaluate(() => /over 32 MB/.test(document.getElementById('status').textContent)),
      'size message'
    );

    const lib = {
      playlists: [
        {
          name: 'From The Phone',
          items: [{ track: { trackName: 'Three', artistName: 'C', albumName: 'Z' } }]
        }
      ]
    };

    await phone.setInputFiles('#file', {
      name: 'Playlist2.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(lib))
    });

    await until(
      () =>
        phone.evaluate(() =>
          /Sent 1 library file/.test(document.getElementById('status').textContent)
        ),
      'sent message'
    );

    await until(
      () =>
        shared.page.evaluate(() => Library.playlists().some((p) => p.name === 'From The Phone')),
      'playlist on the TV'
    );

    await phone.close();
  });

  await test('Spotify sign-in: key from the phone, redirect, callback, token exchange', async () => {
    const { page, tokenCalls } = shared;

    await page.evaluate(() => {
      window.__signin = null;

      Account.signIn((err) => {
        window.__signin = err ? err.message : 'ok';
      });
    });

    const dlgUrl = await until(
      () =>
        page.evaluate(() => {
          const m = /http:\/\/[\d.]+:8899\/\w+\//.exec(document.body.innerText);

          return m && m[0];
        }),
      'sign-in dialog'
    );

    ok(dlgUrl.indexOf('/' + shared.code + '/') > 0, 'sign-in shares the open session');

    let st = await req('GET', '/' + shared.code + '/api/login/status');

    eq(st.json.pending, true, 'login waiting');
    eq(st.json.clientId, null, 'no key yet');

    eq(
      (
        await req(
          'POST',
          '/' + shared.code + '/api/clientid',
          JSON.stringify({ clientId: KEY.toUpperCase() })
        )
      ).status,
      200,
      'key sent'
    );

    await until(
      async () => (await req('GET', '/' + shared.code + '/api/login/status')).json.clientId === KEY,
      'TV switched to the key'
    );

    const go = await req('GET', '/' + shared.code + '/login');

    eq(go.status, 302, 'redirect');

    const auth = new URL(go.headers.location);

    eq(auth.origin + auth.pathname, 'https://accounts.spotify.com/authorize', 'to Spotify');
    eq(auth.searchParams.get('client_id'), KEY, 'with the phone key');

    ok(
      /^https:\/\/[\d.]+:8900\/callback$/.test(auth.searchParams.get('redirect_uri')),
      'redirect uri'
    );

    eq(
      (
        await req(
          'GET',
          '/callback?state=' + encodeURIComponent(auth.searchParams.get('state')) + '&code=CODE1',
          null,
          true
        )
      ).status,
      200,
      'callback'
    );

    await until(() => page.evaluate(() => window.__signin), 'sign-in result');
    eq(await page.evaluate(() => window.__signin), 'ok', 'signed in');
    eq(tokenCalls.length, 1, 'one token request');
    eq(tokenCalls[0].get('code'), 'CODE1', 'code');
    eq(tokenCalls[0].get('client_id'), KEY, 'client id');

    eq(
      tokenCalls[0].get('redirect_uri'),
      auth.searchParams.get('redirect_uri'),
      'same redirect uri'
    );

    ok((tokenCalls[0].get('code_verifier') || '').length >= 43, 'PKCE verifier');

    eq(
      await page.evaluate(() => (Store.get('spotify', {}) || {}).refresh_token),
      'RT',
      'refresh token stored'
    );

    ok(await portOpen(8899), 'import card still holds the session');
  });

  await test('closing the app closes the phone connection', async () => {
    await shared.ctx.close();
    await until(async () => !(await portOpen(8899)) && !(await portOpen(8900)), 'ports closed');
  });

  await test('cancelling sign-in, with nothing else holding it, closes the connection', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');
    await page.evaluate(() => Account.signIn(() => {}));
    await until(() => portOpen(8899), 'session open');
    await page.keyboard.press('Escape').catch(() => {});

    await page.evaluate(() => {
      const b = [].slice
        .call(document.querySelectorAll('button'))
        .filter((x) => x.textContent.trim() === 'Cancel')[0];

      if (b) b.click();
    });

    await until(async () => !(await portOpen(8899)), 'ports closed after cancel');
    await ctx.close();
  });

  await test('card artwork loads on an engine without isIntersecting (webOS 4)', async () => {
    const { ctx, page } = await newPage(browser, {
      seed: FREE_PROFILE,
      chromium53: true
    });

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');

    const probe = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const o = new IntersectionObserver((es) => {
            o.disconnect();
            resolve({
              has: 'isIntersecting' in es[0],
              ratio: es[0].intersectionRatio
            });
          });

          o.observe(document.body);
        })
    );

    ok(!probe.has && probe.ratio > 0, 'entries look like Chromium 53 ' + JSON.stringify(probe));

    const bg = await page.evaluate(async () => {
      const box = document.createElement('div');

      box.style.cssText = 'position:fixed;left:0;top:0;z-index:99';

      box.innerHTML =
        '<div class="art" style="width:100px;height:100px" data-bg="' +
        location.origin +
        '/app/assets/icon160.png"></div>';

      document.body.appendChild(box);
      UI.lazy(box);

      for (let i = 0; i < 40 && box.firstChild.hasAttribute('data-bg'); i++)
        await new Promise((r) => setTimeout(r, 50));

      return box.firstChild.style.backgroundImage;
    });

    ok(/icon160\.png/.test(bg), 'background set: ' + JSON.stringify(bg));
    await ctx.close();
  });

  await test('the TV remembers what was playing: back paused at the same spot after a restart', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');

    await page.evaluate(
      (list) => Playback.play(list, 1, { kind: 'mine', name: 'Mix' }),
      [audius('a1', 'One'), audius('a2', 'Two'), audius('a3', 'Three')]
    );

    await until(
      () => page.evaluate(() => !Playback.state.paused && Playback.position() > 500),
      'playing'
    );

    await page.evaluate(() => Playback.seek(31000));
    await until(() => page.evaluate(() => Playback.position() > 31500), 'past the seek');
    await page.evaluate(() => Playback.pause());

    const left = await page.evaluate(() => Playback.position());

    await page.reload();
    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');

    const st = await until(
      () =>
        page.evaluate(
          () =>
            Playback.state.track && {
              name: Playback.state.track.name,
              paused: Playback.state.paused,
              pos: Playback.position(),
              q: Playback.queue().map((t) => t.name),
              i: Playback.index(),
              bar: document.querySelector('.btitle').textContent
            }
        ),
      'restored'
    );

    eq(st.name, 'Two', 'same song');
    eq(st.paused, true, 'paused, not blasting on start');
    eq(st.bar, 'Two', 'shown in the player bar');
    ok(Math.abs(st.pos - left) < 1500, 'same spot: ' + st.pos + ' vs ' + left);
    eq(st.q.join(','), 'One,Two,Three', 'queue back');
    eq(st.i, 1, 'at the same place in it');
    await page.evaluate(() => Playback.toggle());

    await until(
      () => page.evaluate(() => !Playback.state.paused && Playback.position() > 30000),
      'carries on from the spot'
    );

    await page.evaluate(() => Playback.next());

    await until(
      () =>
        page.evaluate(() => Playback.state.track.name === 'Three' && Playback.position() < 5000),
      'next song'
    );

    await ctx.close();
  });

  await test('skipping before pressing play goes to the next song from its start', async () => {
    const seed = Object.assign({}, FREE_PROFILE, {
      'p:u1:resume': {
        engine: 'audius',
        track: audius('a1', 'One'),
        pos: 40000,
        at: Date.now(),
        list: [audius('a1', 'One'), audius('a2', 'Two')],
        idx: 0
      }
    });

    const { ctx, page } = await newPage(browser, { seed });

    await until(
      () => page.evaluate(() => Playback.state.track && Playback.state.track.name === 'One'),
      'restored'
    );

    await page.evaluate(() => Playback.next());

    await until(
      () =>
        page.evaluate(
          () =>
            Playback.state.track.name === 'Two' &&
            !Playback.state.paused &&
            Playback.position() < 5000
        ),
      'second song from 0'
    );

    await ctx.close();
  });

  await test('a Spotify profile gets its last song back too (without starting it)', async () => {
    const t = {
      uri: 'spotify:track:abc',
      id: 'abc',
      name: 'Spotify Song',
      artist_names: ['Band'],
      album_name: 'LP',
      album_cover_url: '',
      cover_big: '',
      cover_small: '',
      duration: 200000,
      src: { source: 'spotify' }
    };

    const seed = {
      'g:profiles': [
        {
          id: 'u1',
          name: 'Tester',
          color: '#1ed760',
          created: 1,
          spotify: true
        }
      ],
      'g:lastProfile': 'u1',
      'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 },
      'p:u1:resume': {
        engine: 'spotify',
        track: t,
        pos: 65000,
        at: Date.now(),
        spCtx: 'spotify:album:xyz'
      }
    };

    const { ctx, page } = await newPage(browser, { seed });

    const st = await until(
      () =>
        page.evaluate(
          () =>
            Playback.state.track && {
              name: Playback.state.track.name,
              paused: Playback.state.paused,
              pos: Playback.position()
            }
        ),
      'restored'
    );

    eq(st.name, 'Spotify Song', 'song');
    eq(st.paused, true, 'paused');
    eq(st.pos, 65000, 'position');
    await ctx.close();
  });

  await test('a restored Spotify queue shows up before you press play', async () => {
    const sp = (id, name, ms) => ({
      uri: 'spotify:track:' + id,
      id: id,
      name: name,
      artist_names: ['Band'],
      album_name: 'LP',
      album_cover_url: '',
      cover_big: '',
      cover_small: '',
      duration: ms,
      src: { source: 'spotify' }
    });

    const one = sp('a1', 'First', 200000),
      two = sp('a2', 'Second', 180000),
      three = sp('a3', 'Third', 240000);

    const seed = {
      'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1, spotify: true }],
      'g:lastProfile': 'u1',
      'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 },
      'p:u1:resume': { engine: 'spotify', track: one, pos: 1000, at: Date.now() },
      'p:u1:spQueue': [one, two, three],
      'p:u1:tweaks': { queuetime: true }
    };

    const { ctx, page } = await newPage(browser, { seed });

    await until(() => page.evaluate(() => !!Playback.state.track), 'restored');
    await page.evaluate(() => UI.go('queue'));

    const names = await until(
      () =>
        page.evaluate(() => {
          const rows = [].slice.call(document.querySelectorAll('#view .trow .tt'));

          return rows.length > 1 ? rows.map((r) => r.textContent) : null;
        }),
      'the queue page lists the songs it remembers'
    );

    eq(names.join(' | '), 'First | Second | Third', 'all three, paused');

    const next = await until(
      () =>
        page.evaluate(() => {
          const el = document.querySelector('.next-card .next-item .tt');

          return el ? el.textContent : null;
        }),
      'the player card names the next one too'
    );

    eq(next, 'Second', 'next up');
    await ctx.close();
  });

  await test('a profile without Spotify never gets a Spotify song restored (and the other way round)', async () => {
    const t = {
      uri: 'spotify:track:abc',
      name: 'S',
      artist_names: ['B'],
      duration: 1000,
      src: { source: 'spotify' }
    };

    const seed = Object.assign({}, FREE_PROFILE, {
      'p:u1:resume': { engine: 'spotify', track: t, pos: 1, at: Date.now() }
    });

    const { ctx, page } = await newPage(browser, { seed });

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');
    await sleep(300);
    eq(await page.evaluate(() => Playback.state.track), null, 'nothing restored');
    await ctx.close();
  });

  await test('the app opens on the last page after a restart, and back still goes home', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });
    const opened = () => page.waitForFunction(() => window.UI && UI.current && UI.current());

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');
    await page.evaluate(() => UI.go('settings'));
    await sleep(700);
    await page.reload();
    await opened();
    eq(await page.evaluate(() => UI.current()), 'settings', 'reopened page');

    const log = await page.evaluate(() => Log.lines());

    ok(
      log.some((l) => /^\(before reload\) .* start /.test(l)),
      'log from before the reload is kept'
    );
    ok(
      log.some((l) => / page was reloaded$/.test(l)),
      'says the page was reloaded'
    );

    await page.evaluate(() => UI.back());
    eq(await page.evaluate(() => UI.current()), 'home', 'back');

    await page.evaluate(() =>
      localStorage.setItem(
        'p:u1:nav',
        JSON.stringify([
          ['home', null],
          ['gone', 1]
        ])
      )
    );

    await page.reload();
    await opened();
    eq(await page.evaluate(() => UI.current()), 'home', 'unknown page falls back to home');
    await ctx.close();
  });

  await test('a song from search plays a mix of that artist and your own songs', async () => {
    const seed = {
      'g:profiles': [
        {
          id: 'u1',
          name: 'Tester',
          color: '#1ed760',
          created: 1,
          spotify: true
        }
      ],
      'g:lastProfile': 'u1',
      'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
    };

    const { ctx, page } = await newPage(browser, { seed });

    await page.waitForFunction(() => window.Cat && UI.current && UI.current() === 'home');

    const mix = await page.evaluate(() => {
      function song(id, name, artist, artistId) {
        return {
          uri: 'spotify:track:' + id,
          id,
          name,
          artists: [{ id: artistId, name: artist }],
          album: { images: [] },
          duration_ms: 1000
        };
      }

      const band = [1, 2, 3, 4, 5].map((n) => song('b' + n, 'Band Song ' + n, 'Band', 'band'));
      const remaster = song('b1x', 'Band Song 1', 'Band', 'band');
      const stranger = song('x1', 'Not Theirs', 'Someone Else', 'else');
      const top = [song('t1', 'Top One', 'Other', 'o'), song('t2', 'Top Two', 'Other', 'o')];
      const liked = [song('l1', 'Liked One', 'Other', 'o'), band[0]];

      SpotifyApi.get = (path) => {
        if (path.indexOf('/search') === 0) {
          const first = path.indexOf('offset=0') > 0;

          return Promise.resolve({
            tracks: { items: first ? band.concat(stranger) : [remaster] }
          });
        }

        if (path.indexOf('/me/top/tracks') === 0) return Promise.resolve({ items: top });
        return Promise.reject(new Error('unexpected ' + path));
      };

      SpotifyApi.getAll = (path) => {
        if (path.indexOf('/me/tracks') === 0)
          return Promise.resolve(liked.map((t) => ({ track: t })));

        return Promise.reject(new Error('unexpected ' + path));
      };

      Cat.clear();

      return Cat.radio(Cat.track(band[0])).then((list) =>
        list.map((t) => ({
          uri: t.uri,
          name: t.name,
          artist: t.artist_names[0]
        }))
      );
    });

    const uris = mix.map((t) => t.uri);
    const names = mix.map((t) => t.name);

    eq(mix[0].uri, 'spotify:track:b1', 'picked song first');
    eq(mix[1].artist + mix[2].artist, 'BandBand', 'two more by the artist next');
    ok(mix[3].artist !== 'Band', 'then one of yours');
    eq(new Set(uris).size, uris.length, 'no song twice');
    eq(new Set(names).size, names.length, 'no remaster of a song already in');
    ok(uris.indexOf('spotify:track:x1') < 0, 'leaves out other artists from the search');

    ['b2', 'b3', 'b4', 'b5', 't1', 't2', 'l1'].forEach((id) =>
      ok(uris.indexOf('spotify:track:' + id) > 0, id + ' in the mix')
    );

    eq(mix.length, 8, 'everything else is in');
    await ctx.close();
  });

  await test('pressing Beat steps through the looks and then turns it off', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.UI && UI.current && UI.current() === 'home');

    await page.evaluate(
      (t) => {
        Playback.play([t], 0, { name: 'Test' });
        UI.openPlayer();
      },
      audius('a1', 'Song')
    );

    await page.waitForSelector('.player .t-beat');

    const press = () =>
      page.evaluate(() => {
        document.querySelector('.player .t-beat').click();

        const player = document.querySelector('.player'),
          toast = document.getElementById('toast');

        return {
          on: player.classList.contains('beat-on'),
          look: ['lights', 'corners', 'edges']
            .filter((l) => player.classList.contains('beat-' + l))
            .join(),
          toast: toast.textContent
        };
      });

    const seen = [];

    for (let i = 0; i < 5; i++) seen.push(await press());

    eq(
      seen.map((s) => s.on + ' ' + s.look).join(' | '),
      'true lights | true corners | true edges | false edges | true lights',
      'cycle'
    );

    // free songs have no beat data, and saying so beats naming the look
    eq(
      seen
        .map((s) => s.toast)
        .slice(0, 4)
        .join(' | '),
      'Beat not available for this song | Beat: Corners | Beat: Edges | Beat off',
      'popups'
    );

    eq(await page.evaluate(() => Store.get('player').look), 'lights', 'look remembered');
    await ctx.close();
  });

  await test('the sleep timer stops the music, and short songs get skipped', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const songs = [audius('a1', 'Skit'), audius('a2', 'Real Song'), audius('a3', 'Another')];

    songs[0].duration = 20000;

    // a short first song is skipped, the full-length one plays
    const played = await page.evaluate((list) => {
      Ext.setTweak('short', true);
      Playback.play(list, 0, { name: 'Album' });

      return new Promise((done) => setTimeout(() => done(Playback.state.track.name), 600));
    }, songs);

    eq(played, 'Real Song', 'left the skit out with no length set');
    eq(await page.evaluate(() => Playback.skipUnder()), 45000, 'starts at 45 seconds');

    await page.evaluate(() => Playback.skipUnder(30000));
    eq(await page.evaluate(() => Store.get('skipUnder')), 30000, 'and can be changed');

    await page.evaluate(() => Playback.skipUnder(0));

    // the timer runs on the clock, so a tiny one proves it fires and pauses
    const slept = await page.evaluate(
      () =>
        new Promise((done) => {
          Playback.on('sleep', () => done({ left: Playback.sleepLeft() }));
          Playback.sleep(1200);
        })
    );

    eq(slept.left, 0, 'timer cleared after it fires');

    // the audio element reports the pause a moment later
    await until(() => page.evaluate(() => Playback.state.paused), 'music paused');

    await page.evaluate(() => Playback.sleep('track'));
    eq(await page.evaluate(() => Playback.sleepLeft()), 'track', 'can stop after this song');

    await page.evaluate(() => Playback.sleep(0));
    eq(await page.evaluate(() => Playback.sleepLeft()), 0, 'and off again');
    await ctx.close();
  });

  await test('the TV screensaver stays away while music plays, and comes back when paused', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await ctx.addInitScript(() => {
      var Bridge = window.PalmServiceBridge;

      window.saverReplies = [];

      window.PalmServiceBridge = function () {
        Bridge.call(this);
      };

      PalmServiceBridge.prototype = Object.create(Bridge.prototype);

      PalmServiceBridge.prototype.call = function (uri, params) {
        if (uri.indexOf('luna://com.webos.service.tvpower/') !== 0)
          return Bridge.prototype.call.apply(this, arguments);

        var self = this;
        var method = uri.split('/').pop();

        if (method === 'registerScreenSaverRequest') {
          // the tv keeps a name until it restarts, even after the page is gone
          var name = JSON.parse(params).clientName;
          var taken = JSON.parse(sessionStorage.getItem('saverNames') || '[]');

          if (taken.indexOf(name) >= 0) {
            setTimeout(function () {
              self.onservicecallback(
                '{"returnValue":false,"errorCode":"-3","errorText":"The client is already registered"}'
              );
            });

            return;
          }

          sessionStorage.setItem('saverNames', JSON.stringify(taken.concat(name)));
          window.saverName = name;

          window.saverRequest = function (timestamp) {
            self.onservicecallback(
              JSON.stringify({ returnValue: true, subscribed: true, timestamp: timestamp })
            );
          };

          return;
        }

        saverReplies.push(JSON.parse(params));

        setTimeout(function () {
          self.onservicecallback('{"returnValue":true}');
        });
      };
    });

    await page.reload();
    await page.waitForFunction(() => window.saverRequest && UI.current() === 'home');

    const last = () => page.evaluate(() => saverReplies[saverReplies.length - 1]);

    await page.evaluate(() => saverRequest(1));
    await until(async () => (await last()) && (await last()).timestamp === 1, 'answered when idle');
    eq((await last()).ack, true, 'nothing playing: screensaver allowed');

    await page.evaluate((list) => Playback.play(list, 0, { name: 'Album' }), [
      audius('a1', 'One'),
      audius('a2', 'Two')
    ]);
    await until(() => page.evaluate(() => !Playback.state.paused), 'music playing');

    await page.evaluate(() => saverRequest(2));
    await until(async () => (await last()).timestamp === 2, 'answered while playing');
    eq((await last()).ack, false, 'playing: screensaver held off');
    eq((await last()).clientName, await page.evaluate(() => saverName), 'answers with the name it registered');

    await page.evaluate(() => Playback.toggle());
    await until(() => page.evaluate(() => Playback.state.paused), 'music paused');

    await page.evaluate(() => saverRequest(3));
    await until(async () => (await last()).timestamp === 3, 'answered when paused');
    eq((await last()).ack, true, 'paused: screensaver allowed again');

    await page.reload();
    await page.waitForFunction(() => window.Playback && UI.current() === 'home');
    await until(() => page.evaluate(() => !!window.saverRequest), 'registered again after a reload');

    await page.evaluate((list) => Playback.play(list, 0, { name: 'Album' }), [audius('a1', 'One')]);
    await until(() => page.evaluate(() => !Playback.state.paused), 'music playing after a reload');

    await page.evaluate(() => saverRequest(4));
    await until(async () => (await last()) && (await last()).timestamp === 4, 'answered after a reload');
    eq((await last()).ack, false, 'still held off after a reload');
    await ctx.close();
  });

  await test('explicit songs can be skipped, and the E tag hidden', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const songs = [audius('a1', 'Rude One'), audius('a2', 'Clean One')];

    songs[0].explicit = true;

    // it must never start, not start and then get skipped
    const played = await page.evaluate((list) => {
      const seen = [];

      Playback.on('track', (t) => t && seen.push(t.name));
      Playback.skipExplicit(true);
      Playback.play(list, 0, { name: 'Album' });

      return new Promise((done) =>
        setTimeout(() => done({ now: Playback.state.track.name, seen: seen }), 600)
      );
    }, songs);

    eq(played.now, 'Clean One', 'left the explicit song out');
    eq(played.seen.join(), 'Clean One', 'the explicit one never played at all');

    const stays = await page.evaluate((list) => {
      Playback.skipExplicit(false);
      Playback.play(list, 0, { name: 'Album' });

      return new Promise((done) => setTimeout(() => done(Playback.state.track.name), 600));
    }, songs);

    eq(stays, 'Rude One', 'plays it when the setting is off');

    const tag = await page.evaluate((list) => {
      Playback.play(list, 0, { name: 'Album' });
      UI.go('queue');

      return new Promise((done) =>
        setTimeout(() => {
          const badge = document.querySelector('.tracks .ex');

          done({
            there: !!badge,
            display: badge && getComputedStyle(badge).display
          });
        }, 900)
      );
    }, songs);

    ok(tag.there, 'the badge is in the list');
    eq(tag.display, 'none', 'E tag hidden by default');

    const shown = await page.evaluate(() => {
      Store.set('hideE', false);
      UI.syncBadges();

      return getComputedStyle(document.querySelector('.tracks .ex')).display;
    });

    ok(shown !== 'none', 'and shown once turned on');
    await ctx.close();
  });

  await test('stop after this song pauses Spotify, and stays paused if it tries to carry on', async () => {
    const seed = {
      'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1, spotify: true }],
      'g:lastProfile': 'u1',
      'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
    };


    const { ctx, page } = await newPage(browser, { seed });

    await ctx.route('https://sdk.scdn.co/spotify-player.js', r =>
      r.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_SDK })
    );

    await page.waitForFunction(() => window.Playback);
    await page.evaluate(() => Playback.initSpotify());
    await until(() => page.evaluate(() => !!window.fake && !!window.fake.on.player_state_changed), 'sdk ready');

    // song A is playing, then the user asks to stop after it
    await page.evaluate(() => {
      window.fake.say({ id: 'a', name: 'Song A', paused: false });
      Playback.sleep('track');
    });

    eq(await page.evaluate(() => Playback.sleepLeft()), 'track', 'armed');

    // song B starts: that is the end of song A
    await page.evaluate(() => window.fake.say({ id: 'b', name: 'Song B', paused: false }));

    await until(() => page.evaluate(() => Playback.state.paused), 'playback stopped');
    ok((await page.evaluate(() => window.fake.pauses)) >= 2, 'kept pausing until it stuck');
    eq(await page.evaluate(() => Playback.sleepLeft()), 0, 'timer cleared');
    await ctx.close();
  });

  await test('the marketplace lists the three built-in extensions and can remove them', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Ext && UI.current() === 'home');

    const names = await page.evaluate(() => {
      UI.go('market', 'extensions');

      return [].slice.call(document.querySelectorAll('.set-row .t')).map(e => e.textContent);
    });

    eq(names.join(' | '), 'Sleep timer | Skip very short songs | Queue time left', 'the three');
    eq(await page.evaluate(() => Ext.tweakOn('sleep')), false, 'nothing added to start with');

    const after = await page.evaluate(() => {
      const row = document.querySelectorAll('.set-row')[0];

      row.click();

      return {
        on: Ext.tweakOn('sleep'),
        tag: row.querySelector('.tag').textContent,
        stillThere: document.querySelectorAll('.set-row').length
      };
    });

    eq(after.on, true, 'added');
    eq(after.tag, 'Remove', 'the button says Remove now');
    eq(after.stillThere, 3, 'the page is not rebuilt under the remote');

    // the setting goes away with it
    const rows = await page.evaluate(() => {
      UI.go('settings');

      return [].slice.call(document.querySelectorAll('.set-row .t')).map(e => e.textContent);
    });

    ok(rows.some(t => /Sleep timer/.test(t)), 'the sleep row appears: ' + rows.join());
    ok(!rows.some(t => /Skip very short songs/.test(t)), 'the one not added stays away');
    await ctx.close();
  });

  await test('the up arrow moves a song up the queue, and plus adds one to it', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(
      list => {
        Playback.play(list, 0, { name: 'Album' });
        UI.go('queue');
      },
      [audius('a1', 'One'), audius('a2', 'Two'), audius('a3', 'Three'), audius('a4', 'Four')]
    );

    await until(() => page.evaluate(() => document.querySelectorAll('.up-btn').length), 'rows drawn');

    // Four is last; one press should put it above Three
    const after = await page.evaluate(() => {
      const upNext = document.querySelector('.up-btn').closest('.tracks');

      const names = () =>
        [].slice.call(upNext.querySelectorAll('.tt')).map(e => e.textContent);

      const before = names();

      document.querySelectorAll('.up-btn')[2].click();

      return {
        before: before,
        after: names(),
        focused: document.activeElement && document.activeElement.className,
        onSameSong: (document.querySelector('.focus') || {}).parentNode
          ? document.querySelector('.focus').parentNode.querySelector('.tt').textContent
          : null
      };
    });

    eq(after.before.join(), 'Two,Three,Four', 'started in play order');
    eq(after.after.join(), 'Two,Four,Three', 'Four moved up one');
    eq(after.onSameSong, 'Four', 'the remote is still on the song that moved');

    // the real queue follows once the presses stop
    await until(
      () => page.evaluate(() => Playback.queue().map(t => t.name).join() === 'One,Two,Four,Three'),
      'playback took the new order'
    );

    // and the plus button offers the queue as well as playlists
    const dialog = await page.evaluate(() => {
      document.querySelectorAll('.tracks .ico-btn:not(.up-btn)')[1].click();

      return [].slice.call(document.querySelectorAll('.dlist .drow')).map(e => e.textContent);
    });

    eq(dialog[0], 'The queue', 'first choice in the dialog: ' + dialog.join(' | '));

    const queued = await page.evaluate(() => {
      const before = Playback.queue().length;

      document.querySelectorAll('.dlist .drow')[0].click();

      return { before: before, after: Playback.queue().length };
    });

    eq(queued.after, queued.before + 1, 'the song went into the queue');
    await ctx.close();
  });

  await test('the queue page says how much time is left', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(
      (list) => {
        Ext.setTweak('queuetime', true);
        Playback.play(list, 0, { name: 'Album' });
        UI.go('queue');
      },
      [audius('a1', 'One'), audius('a2', 'Two'), audius('a3', 'Three')]
    );

    const head = await until(
      () =>
        page.evaluate(() => {
          const hs = [].slice.call(document.querySelectorAll('.sub-h'));

          return hs.map((h) => h.textContent).filter((t) => /Next up/.test(t))[0] || null;
        }),
      'queue header'
    );

    // two 90s songs still to come, plus what is left of the one playing
    ok(/· 2 songs · \d+:\d\d left in the queue$/.test(head), 'header: ' + head);

    const card = await until(
      () =>
        page.evaluate(() => {
          const el = document.querySelector('.next-card .next-left');

          return el && el.textContent ? el.textContent : null;
        }),
      'the player queue card shows it too'
    );

    // the time sits under the song, not beside its name, so it reads as the queue's
    ok(/^\d+:\d\d left in the queue$/.test(card), 'card: ' + card);

    const head2 = await page.evaluate(
      () => document.querySelector('.next-card .card-head span').textContent
    );

    eq(head2, 'Next in queue', 'the card head names the song below it only');
    await ctx.close();
  });

  await test('the queue page fills in songs that arrive after it opened', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(
      (one) => {
        Playback.play(one, 0, { name: 'Album' });
        UI.go('queue');
      },
      [audius('a1', 'One')]
    );

    await until(
      () => page.evaluate(() => UI.current() === 'queue' && !document.querySelector('.up-btn')),
      'the page opens with nothing next'
    );

    // the rest of the queue lands a moment later, the way Spotify hands it over
    await page.evaluate(
      (list) => Playback.setQueue(list, true),
      [audius('a1', 'One'), audius('a2', 'Two'), audius('a3', 'Three')]
    );

    const rows = await until(
      () =>
        page.evaluate(() => {
          const ups = document.querySelectorAll('#view .up-btn').length;

          return ups ? ups : null;
        }),
      'the page catches up'
    );

    eq(rows, 2, 'both new songs are listed');

    const head = await page.evaluate(
      () =>
        [].slice
          .call(document.querySelectorAll('.sub-h'))
          .map((h) => h.textContent)
          .filter((t) => /Next up/.test(t))[0] || ''
    );

    ok(/2 songs/.test(head), 'header: ' + head);
    await ctx.close();
  });

  await test('what is new shows once after an update and not on a fresh install', async () => {
    const seed = Object.assign({}, FREE_PROFILE, { 'p:u1:nav': [['home']] });
    const { ctx, page } = await newPage(browser, { seed });

    const title = await until(
      () =>
        page.evaluate(() => {
          const d = document.querySelector('.dialog-layer .dialog h2');

          return d ? d.textContent : null;
        }),
      'the notes box'
    );

    ok(/^New in \d+\.\d+\.\d+$/.test(title), 'title: ' + title);

    const lines = await page.evaluate(
      () => document.querySelectorAll('.dialog-layer .notes li').length
    );

    ok(lines >= 1, 'it lists the changes, lines: ' + lines);

    // presses in the first moment are ignored
    await sleep(900);
    await page.evaluate(() => document.querySelector('.dialog-layer .dbtns .pill').click());

    const gone = await page.evaluate(() => !document.querySelector('.dialog-layer'));

    ok(gone, 'OK closes it');

    const version = await page.evaluate(() => CFG.version);
    const seen = await page.evaluate(() => Store.gget('seenNotes', null));

    eq(seen, version, 'the version is remembered');
    await ctx.close();

    const second = await newPage(browser, {
      seed: Object.assign({}, seed, { 'g:seenNotes': version })
    });

    await second.page.waitForFunction(() => window.UI && UI.current());
    await second.page.waitForTimeout(1600);

    ok(
      await second.page.evaluate(() => !document.querySelector('.dialog-layer')),
      'it stays away the next time'
    );

    await second.ctx.close();

    const fresh = await newPage(browser, { seed: FREE_PROFILE });

    await fresh.page.waitForFunction(() => window.UI && UI.current());
    await fresh.page.waitForTimeout(1600);

    ok(
      await fresh.page.evaluate(() => !document.querySelector('.dialog-layer')),
      'a fresh install does not get it'
    );

    await fresh.ctx.close();
  });

  await test('the queue button closes the queue again and goes back to where you were', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });
    const current = () => page.evaluate(() => UI.current());
    const press = () => page.evaluate(() => document.querySelector('.c-queue').click());

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await press();
    eq(await current(), 'queue', 'first press opens it');
    await sleep(200);

    ok(
      await page.evaluate(() => /Find something/.test(Focus.current.textContent)),
      'the remote is on the page, not on the party button'
    );

    ok(
      await page.evaluate(() => document.querySelector('.c-queue').classList.contains('on')),
      'the button is lit while it is open'
    );

    await press();
    eq(await current(), 'home', 'second press closes it');

    ok(
      await page.evaluate(() => !document.querySelector('.c-queue').classList.contains('on')),
      'the button is not lit any more'
    );

    await page.evaluate(() => {
      const p = Library.createPlaylist('Mix');

      UI.go('playlist', p.id);
    });

    await press();
    await press();
    eq(await current(), 'playlist', 'it goes back to the playlist it was opened from');

    await page.evaluate(() => UI.back());
    eq(await current(), 'home', 'and back still goes home from there');

    // the button in the full player opens the queue, it never closes it
    await press();

    await page.evaluate((list) => {
      Playback.play(list, 0, { name: 'Album' });
      UI.openPlayer();
      document.querySelector('.pl-extra .c-openq').click();
    }, [audius('a1', 'One')]);

    eq(await current(), 'queue', 'the player button leaves the queue open');
    await ctx.close();
  });

  await test('the play button on a playlist turns into pause while it plays', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const ids = await page.evaluate(
      async (songs) => {
        const make = async (name) => {
          const p = Library.createPlaylist(name);

          songs.forEach((t) => Library.addToPlaylist(p.id, t));

          // ids come from the clock
          await new Promise((resolve) => setTimeout(resolve, 5));
          return p.id;
        };

        return [await make('Mix'), await make('Other')];
      },
      [audius('a1', 'One'), audius('a2', 'Two')]
    );

    const showing = () =>
      page.evaluate(() => {
        const b = document.querySelector('#view .abtn.primary');

        return /M7 4h3\.5v16/.test(b.innerHTML) ? 'pause' : 'play';
      });

    const press = () => page.evaluate(() => document.querySelector('#view .abtn.primary').click());
    const shows = (what, why) => until(async () => (await showing()) === what, why);

    await page.evaluate((id) => UI.go('playlist', id), ids[0]);
    eq(await showing(), 'play', 'before playing');

    await press();
    await shows('pause', 'pause while it plays');

    await page.evaluate(() => Playback.seek(20000));
    await press();
    await until(() => page.evaluate(() => Playback.state.paused), 'pressing it pauses');
    await shows('play', 'play again once paused');

    await press();
    await shows('pause', 'pause after carrying on');

    ok(
      (await page.evaluate(() => Playback.position())) >= 19000,
      'it carries on from the same spot'
    );

    await page.evaluate((id) => UI.go('playlist', id), ids[1]);
    eq(await showing(), 'play', 'another playlist with the same songs still says play');

    await page.evaluate((id) => UI.go('playlist', id), ids[0]);
    eq(await showing(), 'pause', 'coming back to the one playing says pause');

    await page.evaluate(() => Playback.pause());
    await shows('play', 'pausing from the bar changes it too');
    await ctx.close();
  });

  await test('the play button follows what Spotify says is playing', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const got = await page.evaluate(() => {
      const album = { kind: 'album', id: 'x', uri: 'spotify:album:x' };
      const list = { kind: 'playlist', id: 'p', uri: 'spotify:playlist:p' };
      const liked = { kind: 'mine', id: 'liked' };
      const same = Playback.sameContext;

      return {
        album: same(album, 'spotify:album:x', list),
        moved: same(list, 'spotify:album:x', list),
        noUri: same(list, null, list),
        liked: same(liked, null, liked),
        likedFromPhone: same(liked, 'spotify:user:me:collection', null),
        likedLeft: same(liked, 'spotify:album:x', liked),
        nothing: same(album, null, null)
      };
    });

    eq(
      JSON.stringify(got),
      JSON.stringify({
        album: true,
        moved: false,
        noUri: true,
        liked: true,
        likedFromPhone: true,
        likedLeft: false,
        nothing: false
      }),
      'matches'
    );

    await ctx.close();
  });

  await test('a page that loads late never draws over the one you moved on to', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(() => {
      Cat.artist = () => new Promise((resolve) => (window.finish = resolve));
      UI.go('artist', 'x');
      UI.go('settings');
    });

    await sleep(200);

    const after = await page.evaluate(async () => {
      const was = Focus.current;

      window.finish({
        artist: { id: 'x', name: 'Late Artist' },
        top: [],
        albums: [],
        singles: [],
        playlists: []
      });

      await new Promise((r) => setTimeout(r, 200));

      return {
        text: document.querySelector('#view').textContent,
        sameFocus: Focus.current === was
      };
    });

    ok(!/Late Artist/.test(after.text), 'the artist stayed away');
    ok(/About/.test(after.text), 'settings are still there');
    ok(after.sameFocus, 'the remote is where it was');
    await ctx.close();
  });

  await test('a page that loads behind a box leaves the remote in the box', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const got = await page.evaluate(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));

      Cat.liked = () => new Promise((resolve) => (window.finish = resolve));
      UI.go('liked');

      const d = UI.dialog('Hello', '', [{ label: 'OK', back: true }]);

      await wait(100);
      window.finish([{ name: 'S', artist_names: ['A'], duration: 1000, src: {} }]);
      await wait(100);

      const inside = d.el.contains(Focus.current);

      d.close();
      return { inside: inside, after: Focus.current.className };
    });

    ok(got.inside, 'still on OK');
    ok(/primary/.test(got.after), 'then on the play button: ' + got.after);
    await ctx.close();
  });

  await test('the new version box survives a stray press, and Settings can open it again', async () => {
    const seed = Object.assign({}, FREE_PROFILE, {
      'p:u1:nav': [['home']],
      'g:seenNotes': '0.7.0'
    });

    const { ctx, page } = await newPage(browser, { seed });
    const seen = () => page.evaluate(() => Store.gget('seenNotes', null));

    // check and press in one go, so the press lands right as the box opens
    await page.waitForFunction(() => {
      if (!document.querySelector('.dialog-layer .notes')) return false;

      document.querySelector('.dialog-layer .dbtns .pill').click();
      return true;
    });

    ok(
      await page.evaluate(() => !!document.querySelector('.dialog-layer .notes')),
      'a press as it opens does not close it'
    );

    eq(await seen(), '0.7.0', 'not counted as seen yet');

    ok(
      await page.evaluate(() =>
        /screensaver/.test(document.querySelector('.dialog-layer .notes').textContent)
      ),
      'it includes the version that was skipped'
    );

    await sleep(1000);
    await page.evaluate(() => document.querySelector('.dialog-layer .dbtns .pill').click());
    ok(await page.evaluate(() => !document.querySelector('.dialog-layer')), 'OK closes it');
    eq(await seen(), await page.evaluate(() => CFG.version), 'now it is seen');

    await page.evaluate(() => {
      UI.go('settings');

      [].slice
        .call(document.querySelectorAll('.set-row'))
        .filter((r) => /What’s new/.test(r.textContent))[0]
        .click();
    });

    ok(
      await page.evaluate(() => !!document.querySelector('.dialog-layer .notes li')),
      'Settings opens it again'
    );

    await ctx.close();
  });

  await test('lyrics with word timings show as plain lines, without <mm:ss> tags', async () => {
    const seed = Object.assign({}, FREE_PROFILE, {
      'p:u1:resume': {
        engine: 'audius',
        track: audius('a9', 'Lyric Song'),
        pos: 0,
        at: Date.now(),
        list: [audius('a9', 'Lyric Song')],
        idx: 0
      }
    });

    const { ctx, page } = await newPage(browser, { seed });

    await until(() => page.evaluate(() => !!Playback.state.track), 'restored');
    await page.evaluate(() => UI.openPlayer('lyrics'));

    await until(
      () => page.evaluate(() => document.querySelectorAll('.pl-lines .ln:not(.sk)').length === 4),
      'lyrics lines'
    );

    const last = await page.evaluate(
      () => [...document.querySelectorAll('.pl-lines .ln')].pop().textContent
    );

    eq(last, 'Word by word', 'last line');
    await page.evaluate(() => Playback.seek(30900));

    await until(
      () =>
        page.evaluate(
          () => (document.querySelector('.pl-lines .ln.on') || {}).textContent === 'Word by word'
        ),
      'word-timed line on'
    );

    await ctx.close();
  });

  await test('clicking a lyric line jumps to that part of the song', async () => {
    const seed = Object.assign({}, FREE_PROFILE, {
      'p:u1:resume': {
        engine: 'audius',
        track: audius('a9', 'Lyric Song'),
        pos: 0,
        at: Date.now(),
        list: [audius('a9', 'Lyric Song')],
        idx: 0
      }
    });

    const { ctx, page } = await newPage(browser, { seed });

    const position = () => page.evaluate(() => Math.round(Playback.position()));
    const lit = () =>
      page.evaluate(() => (document.querySelector('.pl-lines .ln.on') || {}).textContent);

    await until(() => page.evaluate(() => !!Playback.state.track), 'restored');
    await page.evaluate(() => UI.openPlayer('lyrics'));

    await until(
      () => page.evaluate(() => document.querySelectorAll('.pl-lines .ln:not(.sk)').length === 4),
      'lyrics lines'
    );

    await page.click('.pl-lines .ln:nth-child(3)');
    eq(await position(), 20000, 'before pressing play');
    eq(await lit(), 'Second line here', 'clicked line is on');

    await page.evaluate(() => Playback.toggle());
    await until(() => page.evaluate(() => !Playback.state.paused), 'playing');
    await page.click('.pl-lines .ln:nth-child(1)');

    const back = await position();

    eq(back >= 10000 && back < 12000, true, 'back to the first line, at ' + back);
    eq(await lit(), 'Hello there my friend', 'first line is on');

    await page.evaluate(() => {
      Playback.toggle();
      Lyrics.setOffset(Playback.state.track.uri, 2000);
    });

    await page.click('.pl-lines .ln:nth-child(4)');
    eq(await position(), 28000, 'follows the timing set for this song');
    eq(await lit(), 'Word by word', 'last line is on');

    await ctx.close();
  });

  await test('beat flash finds the beat from the analysis that matches the song length', async () => {
    const seed = FREE_PROFILE;
    const { ctx, page } = await newPage(browser, { seed });
    let mbDown = true,
      mbHits = 0,
      lookups = 0;

    const beats = (count, period, offset, jitter) => {
      const out = [];

      for (let i = 0; i < count; i++) out.push(offset + i * period + (i % 2 ? jitter : -jitter));
      return out;
    };

    const files = {
      0: { length: 260, beats: beats(400, 0.5, 0.1, 0) },
      1: { length: 200.7, beats: beats(400, 0.5, 0.2, 0.01) },
      2: { length: 200.1, beats: beats(400, 0.5, 0.2, 0.125) },
      3: { length: 200.2, beats: beats(400, 0.5, 0.31, 0.01) }
    };

    const json = (route, status, body) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body)
      });

    await ctx.route(/reccobeats|musicbrainz|acousticbrainz/, (route) => {
      const u = route.request().url();

      lookups++;

      if (/audio-features/.test(u))
        return json(route, 200, {
          content: [{ tempo: 120, energy: 0.8, valence: 0.5 }]
        });

      if (/musicbrainz/.test(u)) mbHits++;

      if (/musicbrainz/.test(u))
        return mbDown ? json(route, 503, {}) : json(route, 200, { recordings: [{ id: 'rec1' }] });

      if (/recording_ids/.test(u)) {
        const rec = {};

        Object.keys(files).forEach((n) => {
          rec[n] = { metadata: { audio_properties: { length: files[n].length } } };
        });

        return json(route, 200, { rec1: rec });
      }

      const n = /n=(\d+)/.exec(u)[1],
        f = files[n];

      if (!f) return json(route, 404, {});

      return json(route, 200, {
        metadata: { audio_properties: { length: f.length } },
        rhythm: { beats_position: f.beats }
      });
    });

    await until(() => page.evaluate(() => typeof Beat !== 'undefined'), 'app');

    const song = {
      uri: 'spotify:track:abc123',
      duration: 200000,
      isrc: 'XX0000000001'
    };
    const grid = () => page.evaluate(() => Beat.status().grid);
    const toast = () =>
      page.evaluate(() => {
        const el = document.getElementById('toast'),
          text = el.classList.contains('show') ? el.textContent : '';

        el.classList.remove('show');
        return text;
      });

    await page.evaluate((t) => {
      Beat.enable(true);
      Beat.onTrack(t);
    }, song);
    await sleep(800);
    eq(lookups, 0, 'no lookups while the player is closed');

    await page.evaluate(() => {
      Beat.attach(document.createElement('div'));
      Beat.turnedOn();
    });

    await until(
      () => mbHits > 3 && grid().then((g) => g === undefined),
      'retry state after outage',
      20000
    );
    await until(
      () => toast().then((t) => t === 'Beat not available for this song'),
      'says so after turning it on'
    );
    eq(
      await page.evaluate(() => 'grid' in JSON.parse(localStorage.getItem('g:feat')).abc123),
      false,
      'outage not cached'
    );

    mbDown = false;
    await page.evaluate((t) => Beat.onTrack(t), song);
    await until(() => grid().then((g) => !!g), 'grid found');
    eq(
      JSON.stringify(
        await grid().then((g) => [
          Math.round(g.p * 100) / 100,
          g.o,
          g.d.length,
          Math.max(...g.d.map(Math.abs))
        ])
      ),
      JSON.stringify([500, 310, 17, 0]),
      'grid from the closest clean file, with no drift'
    );
    eq(await toast(), '', 'quiet when the beat is known');

    const gaps = await page.evaluate(
      () =>
        new Promise((done) => {
          const el = document.createElement('div'),
            start = performance.now();

          let noise = 0;

          Playback.state.paused = false;
          Playback.state.track = { uri: 'spotify:track:abc123' };
          Playback.position = () => performance.now() - start + noise;
          Playback.heard = Playback.position;

          // spotify's reported position wobbles around the real one on every sync
          const sync = setInterval(() => {
            noise = Math.round(Math.random() * 80 - 40);
            Beat.enable(true);
          }, 230);

          Beat.attach(el);

          // the tv stutters on a heavy repaint
          setTimeout(() => {
            const until = performance.now() + 400;

            while (performance.now() < until);
          }, 3000);

          setTimeout(() => {
            clearInterval(sync);
            Playback.state.paused = true;

            const seen = flashes(start).map((b) => b.at);

            done(seen.slice(2).map((t, i) => Math.round(t - seen[i + 1])));
          }, 6000);
        })
    );

    ok(gaps.length >= 8, 'flashes keep coming: ' + gaps.length);
    ok(
      gaps.every((d) => d > 465 && d < 535),
      'on the beat all through, even with a stall: ' + gaps
    );

    await page.evaluate(() => Beat.onTrack({ uri: 'audius:track:1', duration: 200000 }));
    eq(await toast(), '', 'no popup on song changes');
    await page.evaluate(() => Beat.turnedOn());
    eq(await toast(), 'Beat not available for this song', 'free songs have no beat data');

    await ctx.close();
  });

  await test('the Spotify app volume slider moves the TV volume, TuneDeck stays at full', async () => {
    const seed = {
      'g:profiles': [
        {
          id: 'u1',
          name: 'Tester',
          color: '#1ed760',
          created: 1,
          spotify: true
        }
      ],
      'g:lastProfile': 'u1',
      'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
    };

    const fakeSdk = `(function () {
      var frame = document.createElement('iframe'),
        refs = {},
        next = 1,
        loaded;

      var frameLoaded = new Promise(function (resolve) {
        loaded = resolve;
      });

      frame.src = 'https://sdk.scdn.co/embedded/index.html';
      document.body.appendChild(frame);

      function send(m) {
        frame.contentWindow.postMessage(m, 'https://sdk.scdn.co');
      }

      window.addEventListener('message', function (e) {
        var d = e.data;

        if (!d || !d.fake) return;
        if (d.fake === 'loaded') loaded();

        if (d.fake === 'volume' && refs[d.ref]) {
          refs[d.ref](d.volume);
          delete refs[d.ref];
        }
      });

      function Player(o) {
        this.o = o;
        this.on = {};
      }

      Player.prototype.addListener = function (name, fn) {
        this.on[name] = fn;
      };

      Player.prototype.connect = function () {
        var self = this;

        frameLoaded.then(function () {
          send({ fake: 'set', volume: self.o.volume });
          self.on.ready({ device_id: 'dev1' });
        });

        return Promise.resolve(true);
      };

      Player.prototype.setVolume = function (v) {
        send({ fake: 'set', volume: v });
        return Promise.resolve();
      };

      Player.prototype.getVolume = function () {
        var ref = next++;

        send({ fake: 'get', ref: ref });

        return new Promise(function (resolve) {
          refs[ref] = resolve;
        });
      };

      window.Spotify = { Player: Player };
      window.onSpotifyWebPlaybackSDKReady();
    })();`;

    const fakeFrame = `(function () {
      var audio = document.createElement('audio'),
        logical = 1,
        reported = [];

      document.body.appendChild(audio);

      audio.addEventListener('volumechange', function () {
        reported.push(logical);
      });

      function set(v) {
        logical = v;
        audio.volume = v;
      }

      window.addEventListener('message', function (e) {
        var d = e.data;

        if (!d || !d.fake) return;
        if (d.fake === 'set') set(d.volume);
        if (d.fake === 'get') parent.postMessage({ fake: 'volume', ref: d.ref, volume: logical }, '*');
      });

      window.fakeRemote = set;
      window.fakeAudio = audio;

      window.fakeLogical = function () {
        return logical;
      };

      window.fakeReported = function () {
        return reported[reported.length - 1];
      };

      parent.postMessage({ fake: 'loaded' }, '*');
    })();`;

    const { ctx, page } = await newPage(browser, { seed });

    await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) =>
      r.fulfill({ status: 200, contentType: 'text/javascript', body: fakeSdk })
    );

    await ctx.route('https://sdk.scdn.co/embedded/index.js', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: fakeFrame
      })
    );

    await page.waitForFunction(() => window.Playback);

    await page.evaluate(() => {
      var Bridge = window.PalmServiceBridge;

      window.tvCalls = [];

      window.PalmServiceBridge = function () {
        Bridge.call(this);
      };

      PalmServiceBridge.prototype = Object.create(Bridge.prototype);

      PalmServiceBridge.prototype.call = function (uri, params) {
        if (uri.indexOf('luna://com.webos.audio/') !== 0)
          return Bridge.prototype.call.apply(this, arguments);

        var self = this,
          method = uri.split('/').pop();

        tvCalls.push(method);

        if (method === 'getVolume') {
          window.tvVolume = function (v) {
            self.onservicecallback(
              JSON.stringify({
                returnValue: true,
                subscribed: true,
                volume: v
              })
            );
          };

          setTimeout(function () {
            tvVolume(30);
          });

          return;
        }

        setTimeout(function () {
          self.onservicecallback('{"returnValue":true}');
        });
      };

      Playback.initSpotify();
    });

    const inFrame = (fn) =>
      page.evaluate((fn) => {
        var el = document.querySelector('iframe'),
          w = Object.getOwnPropertyDescriptor(
            HTMLIFrameElement.prototype,
            'contentWindow'
          ).get.call(el),
          real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'volume').get;

        return new Function('w', 'real', 'return (' + fn + ')(w, real)')(w, real);
      }, String(fn));

    const count = (m) => page.evaluate((m) => tvCalls.filter((c) => c === m).length, m);

    await until(() => page.evaluate(() => Playback.spotify().status === 'ready'), 'sdk ready');
    await until(
      () => inFrame((w) => w.fakeLogical() === 0.3),
      'phone slider synced to the TV volume'
    );
    eq(await inFrame((w, real) => real.call(w.fakeAudio)), 1, 'TuneDeck audio at full');
    await until(
      () => inFrame((w) => w.fakeReported() === 0.3),
      'Spotify told about the synced volume'
    );

    await inFrame((w) => w.fakeRemote(0.35));
    await until(async () => (await count('volumeUp')) === 5, '5 steps up');
    await until(
      () => inFrame((w) => w.fakeReported() === 0.35),
      'Spotify told about the new volume'
    );

    await inFrame((w) => w.fakeRemote(0.32));
    await until(async () => (await count('volumeDown')) === 3, '3 steps down');
    eq(await inFrame((w, real) => real.call(w.fakeAudio)), 1, 'still at full');

    await page.evaluate(() => tvVolume(50));
    await until(
      () => inFrame((w) => w.fakeLogical() === 0.5),
      'TV remote change shows on the phone slider'
    );
    await sleep(300);
    eq((await count('volumeUp')) + (await count('volumeDown')), 8, 'no echo back to the TV');

    await page.evaluate(() => Playback.tvVolume(false));
    await inFrame((w) => w.fakeRemote(0.2));
    await sleep(300);
    eq(await count('volumeDown'), 3, 'switched off: TV left alone');
    eq(
      await inFrame((w, real) => Math.round(real.call(w.fakeAudio) * 100)),
      20,
      'switched off: TuneDeck volume follows'
    );

    await ctx.close();
  });

  // each address counts as another guest
  const guest = (from, base, kind, body) =>
    new Promise((resolve, reject) => {
      const u = new URL(base);

      const r = http.request(
        {
          host: '127.0.0.1',
          port: u.port,
          path: u.pathname + 'api/' + kind,
          method: body ? 'POST' : 'GET',
          agent: false,
          localAddress: from
        },
        (res) => {
          let text = '';

          res.on('data', (d) => (text += d));
          res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
        }
      );

      r.on('error', reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });

  const partyPage = async (songs) => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate((list) => {
      Cat.search = (q) =>
        Promise.resolve({
          tracks: list.filter((t) => t.name.toLowerCase().indexOf(q.toLowerCase()) >= 0)
        });

      document.querySelector('.c-queue').click();
    }, songs);

    await page.evaluate(() => document.querySelector('.queue-head .abtn').click());

    await page.evaluate(() =>
      [].slice
        .call(document.querySelectorAll('#view .set-row'))
        .filter((r) => /Start the party/.test(r.textContent))[0]
        .click()
    );

    await until(() => page.evaluate(() => Party.active()), 'party on');
    return { ctx, page, url: await page.evaluate(() => Party.url()) };
  };

  const songs = [
    audius('s1', 'Song One'),
    audius('s2', 'Song Two'),
    audius('s3', 'Song Three'),
    audius('s4', 'Song Four'),
    audius('s5', 'Song Five')
  ];

  await test('party queue: a phone finds a song, adds it, and it plays on the TV', async () => {
    const { ctx, page, url } = await partyPage(songs);

    ok(
      await page.evaluate(() => !!document.querySelector('#view .qr svg')),
      'the TV shows the code'
    );

    const phone = await browser.newPage({ viewport: { width: 390, height: 800 } });

    phone.on('pageerror', (e) => console.log('     phone error:', e.message));
    await phone.goto(url.replace(/\/\/[\d.]+:/, '//127.0.0.1:'));
    await phone.fill('#who', '<b>Sam</b>');
    await phone.fill('#q', 'song');
    await phone.waitForSelector('#results .song');
    eq(await phone.locator('#results .song').count(), 5, 'results');
    await phone.locator('#results button').first().click();

    await until(
      () => page.evaluate(() => (Playback.state.track || {}).name === 'Song One'),
      'nothing was on, so it starts'
    );

    await phone.waitForSelector('#now .song');
    ok(/Song One/.test(await phone.textContent('#now')), 'the phone says it is playing');
    eq(await page.evaluate(() => Party.pickedBy(Playback.state.track)), '<b>Sam</b>', 'who');

    await page.evaluate(() => UI.openPlayer());

    ok(
      /^Added by <b>Sam<\/b>$/.test(
        await page.evaluate(() => document.querySelector('.pl-from').textContent)
      ),
      'the player shows the name as plain text'
    );

    await phone.close();
    await ctx.close();
  });

  await test('party queue: votes decide the order, with a limit per person', async () => {
    const { ctx, page, url } = await partyPage(songs);
    const sam = '127.0.0.1',
      ana = '127.0.0.2',
      joe = '127.0.0.3';

    const add = async (from, name, n) => {
      await guest(from, url, 'search', { q: 'song', name });
      return guest(from, url, 'add', { uri: 'audius:s' + n, name });
    };

    const order = () => page.evaluate(() => Party.songs().map((i) => i.track.name.slice(5)).join());

    await add(sam, 'Sam', 1);
    await until(() => page.evaluate(() => !Playback.state.paused), 'first one plays');

    await add(sam, 'Sam', 2);
    await add(sam, 'Sam', 3);
    await add(ana, 'Ana', 4);
    eq(await order(), 'Two,Three,Four', 'in the order they came');

    ok(
      await page.evaluate(() => Playback.queue().map((t) => t.name).join() === 'Song One,Song Two'),
      'the player only has the next one'
    );

    await guest(joe, url, 'vote', { uri: 'audius:s4', name: 'Joe' });
    eq(await order(), 'Two,Four,Three', 'the most voted one moves up, the next one stays');

    await add(sam, 'Sam', 5);

    const over = await guest(sam, url, 'add', { uri: 'audius:s1', name: 'Sam' });

    eq(over.status, 409, 'no more than three waiting, or one that is on');

    const stolen = await guest(joe, url, 'remove', { uri: 'audius:s3' });

    eq(stolen.status, 404, 'nobody removes someone else’s song');

    await page.evaluate(() => Playback.next());

    await until(
      () => page.evaluate(() => Playback.state.track.name === 'Song Two'),
      'Two plays next'
    );

    await until(async () => (await order()) === 'Four,Three,Five', 'the rest move up');

    // taking back the one already handed over
    await page.evaluate(() => Party.remove(Party.songs()[0]));
    eq(await order(), 'Three,Five', 'gone from the list');
    await page.evaluate(() => Playback.next());

    await until(
      () => page.evaluate(() => Playback.state.track.name === 'Song Three'),
      'Four was skipped'
    );

    await page.evaluate(() => Party.stop());

    const gone = await until(
      () =>
        guest(sam, url, 'state').then(
          (r) => r.status === 410,
          () => true
        ),
      'the code stops working'
    );

    ok(gone, 'closed');
    await ctx.close();
  });

  await test('party queue: with Spotify only one song is handed over, and a removed one is skipped', async () => {
    const sp = (id, name) => ({
      uri: 'spotify:track:' + id,
      id,
      name,
      artist_names: ['A'],
      cover_small: '',
      duration: 90000,
      src: { source: 'spotify' }
    });

    const { ctx, page } = await newPage(browser, {
      seed: {
        'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1, spotify: true }],
        'g:lastProfile': 'u1',
        'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
      }
    });

    const queued = [];

    await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) =>
      r.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_SDK })
    );

    await ctx.route('https://api.spotify.com/v1/me/player/queue?uri=**', (r) => {
      queued.push(new URL(r.request().url()).searchParams.get('uri').slice(14));
      return r.fulfill({ status: 204, body: '' });
    });

    await page.waitForFunction(() => window.Playback && window.UI && UI.current());
    await page.evaluate(() => Playback.initSpotify());

    await until(
      () => page.evaluate(() => !!window.fake && !!window.fake.on.player_state_changed),
      'sdk ready'
    );

    const say = (id, name) =>
      page.evaluate((o) => window.fake.say(o), { id, name, paused: false });

    await say('mine', 'Mine');

    const url = await page.evaluate(
      (list) => {
        Cat.search = () => Promise.resolve({ tracks: list });
        return Party.start();
      },
      [sp('p1', 'P One'), sp('p2', 'P Two'), sp('p3', 'P Three')]
    );

    await guest('127.0.0.1', url, 'search', { q: 'p', name: 'Sam' });
    for (const id of ['p1', 'p2', 'p3'])
      await guest('127.0.0.1', url, 'add', { uri: 'spotify:track:' + id, name: 'Sam' });

    await until(() => queued.length > 0, 'handed over');
    await sleep(300);
    eq(queued.join(), 'p1', 'only one goes to Spotify');

    // spotify plays the same song under another id
    await say('other', 'P One');
    await until(() => queued.length > 1, 'the next one goes');
    eq(queued.join(), 'p1,p2', 'in order');
    eq(await page.evaluate(() => Party.pickedBy(Playback.state.track)), 'Sam', 'still known');

    await page.evaluate(() => Party.remove(Party.songs()[0]));
    eq(await page.evaluate(() => window.fake.skips), 0, 'nothing skipped yet');

    await say('p2', 'P Two');
    await until(() => page.evaluate(() => window.fake.skips === 1), 'the removed one is skipped');
    eq(queued.join(), 'p1,p2,p3', 'after the next one was put in place');
    await ctx.close();
  });

  await test('party queue: a paused TV stays paused, and songs wait for play', async () => {
    const { ctx, page, url } = await partyPage(songs);

    await page.evaluate((t) => Playback.play([t], 0, { name: 'Album' }), audius('a1', 'Mine'));
    await until(() => page.evaluate(() => !Playback.state.paused), 'playing');
    await page.evaluate(() => Playback.pause());
    await until(() => page.evaluate(() => Playback.state.paused), 'paused');

    await guest('127.0.0.1', url, 'search', { q: 'song', name: 'Sam' });
    await guest('127.0.0.1', url, 'add', { uri: 'audius:s1', name: 'Sam' });
    await sleep(300);

    eq(
      await page.evaluate(() => Playback.state.track.name + Playback.state.paused),
      'Minetrue',
      'still paused on the same song'
    );

    await page.evaluate(() => Playback.toggle());

    await until(
      () => page.evaluate(() => Playback.queue().map((t) => t.name).join() === 'Mine,Song One'),
      'queued once it plays'
    );

    await ctx.close();
  });

  // a small spotify: songs added by hand play before the rest of the list
  const spotifyPage = async () => {
    const { ctx, page } = await newPage(browser, {
      seed: {
        'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1, spotify: true }],
        'g:lastProfile': 'u1',
        'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
      }
    });

    const plays = [];

    await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) =>
      r.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_SDK })
    );

    await ctx.route('https://api.spotify.com/v1/me/player/queue**', (r) => {
      if (r.request().method() === 'POST') return r.fulfill({ status: 204, body: '' });
      return r.fulfill({ status: 500, body: '{}' });
    });

    await ctx.route('https://api.spotify.com/v1/me/player/play**', (r) => {
      plays.push(r.request().postDataJSON());
      return r.fulfill({ status: 204, body: '' });
    });

    await page.waitForFunction(() => window.Playback && window.UI && UI.current());
    await page.evaluate(() => Playback.initSpotify());

    await until(
      () => page.evaluate(() => !!window.fake && !!window.fake.on.player_state_changed),
      'sdk ready'
    );

    await page.evaluate(() => {
      window.song = (id) => ({
        uri: 'spotify:track:' + id,
        id: id,
        name: 'Song ' + id,
        artist_names: ['A'],
        cover_small: '',
        duration: 90000,
        src: { source: 'spotify' }
      });

      window.raw = (id) => ({
        id: id,
        uri: 'spotify:track:' + id,
        name: 'Song ' + id,
        duration_ms: 90000,
        artists: [{ name: 'A' }],
        album: { name: 'Al', images: [] }
      });

      window.tell = (o) =>
        window.fake.on.player_state_changed({
          paused: !!o.paused,
          position: o.position || 0,
          duration: 90000,
          shuffle: false,
          repeat_mode: 0,
          context: { uri: null },
          track_window: {
            current_track: raw(o.id),
            next_tracks: (o.next || []).map(raw),
            previous_tracks: []
          }
        });
    });

    return { ctx, page, plays };
  };

  const homeIcons = (page) =>
    page.evaluate(() => {
      const icon = (el) => (/M7 4h3\.5v16/.test(el.innerHTML) ? 'pause' : 'play');
      const cards = [...document.querySelectorAll('#view .card .play-badge')].map(icon);

      return cards.concat(icon(document.querySelector('#bar .c-play'))).join();
    });

  const clickCard = (page, i) =>
    page.evaluate((n) => document.querySelectorAll('#view .card')[n].click(), i);

  await test('a song on the home page shows pause while it plays, and pressing it pauses', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });
    const shows = (what, why) => until(async () => (await homeIcons(page)) === what, why);

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(
      (songs) => {
        const list = songs.slice(0, 2);

        Sources.trending = () => Promise.resolve(list);
        Sources.underground = () => Promise.resolve([]);
        Sources.trendingPlaylists = () => Promise.resolve([]);
        CFG.genres = [];
        UI.go('home');
      },
      [audius('a1', 'One'), audius('a2', 'Two')]
    );

    await shows('play,play,play', 'nothing on yet');

    await clickCard(page, 0);
    await shows('pause,play,pause', 'the first song is on');

    await page.evaluate(() => Playback.seek(20000));
    await clickCard(page, 0);
    await until(() => page.evaluate(() => Playback.state.paused), 'pressing it again pauses');
    await shows('play,play,play', 'play again once paused');

    await clickCard(page, 0);
    await shows('pause,play,pause', 'carries on');
    ok((await page.evaluate(() => Playback.position())) >= 19000, 'from the same spot');

    await page.evaluate(() => Playback.next());
    await shows('play,pause,pause', 'moves along to the next song');

    await page.evaluate(() => UI.go('settings'));
    await page.evaluate(() => UI.go('home'));
    await shows('play,pause,pause', 'still right after coming back');
    await ctx.close();
  });

  await test('a Spotify song on the home page shows pause too, even as another copy', async () => {
    const { ctx, page, plays } = await spotifyPage();
    const shows = (what, why) => until(async () => (await homeIcons(page)) === what, why);

    await page.evaluate(() => {
      const none = () => Promise.resolve([]);

      Cat.recent = none;
      Cat.playlists = none;
      Cat.topArtists = none;
      Cat.newFromArtists = none;
      Cat.albums = none;
      Cat.following = none;
      Cat.topTracks = () => Promise.resolve(['t1', 't2'].map(song));
      window.toggles = 0;

      window.fake.togglePlay = () => {
        toggles++;
        return Promise.resolve();
      };

      UI.go('home');
    });

    await shows('play,play,play', 'nothing on yet');

    await clickCard(page, 0);
    await until(() => plays.length === 1, 'sent to Spotify');
    await page.evaluate(() => tell({ id: 't1', next: ['t2'] }));
    await shows('pause,play,pause', 'the first song is on');

    await clickCard(page, 0);
    await until(() => page.evaluate(() => toggles === 1), 'pressing it again pauses');
    await sleep(200);
    eq(plays.length, 1, 'it does not start over');

    await page.evaluate(() => tell({ id: 't1', next: ['t2'], paused: true, position: 30000 }));
    await shows('play,play,play', 'play again once paused');

    // spotify swaps in the copy for your country, with its own id
    await page.evaluate(() => {
      const raw = window.raw;

      window.raw = (id) => Object.assign(raw(id), { id: 'x' + id, uri: 'spotify:track:x' + id });
      tell({ id: 't2' });
    });

    await shows('play,pause,pause', 'another copy of the second song is on');
    await ctx.close();
  });

  await test('picking a song you added skips to it, so Spotify does not play it twice', async () => {
    const { ctx, page, plays } = await spotifyPage();

    await page.evaluate(() => {
      window.left = ['a1', 'a2', 'c1', 'c2'];

      window.fake.nextTrack = function () {
        this.skips++;

        setTimeout(() => {
          const id = left.shift();

          tell({ id, next: left.slice(0, 2), paused: true });
          tell({ id, next: left.slice(0, 2) });
        }, 30);

        return Promise.resolve();
      };

      window.fake.resume = () => Promise.resolve();
      window.seen = [];
      tell({ id: 'now', next: ['c1', 'c2'] });
      Playback.on('track', (t) => seen.push(t.id));

      return Playback.enqueue(song('a1')).then(() => Playback.enqueue(song('a2')));
    });

    await page.evaluate(() => Playback.jump(2, ['now', 'a1', 'a2', 'c1', 'c2'].map(song)));
    await until(() => page.evaluate(() => Playback.state.track.id === 'a2'), 'on the picked song');
    await sleep(300);

    eq(await page.evaluate(() => window.fake.skips), 2, 'two skips');
    eq(await page.evaluate(() => seen.join()), 'a2', 'the song in between never shows');
    eq(plays.length, 0, 'no new list was started');
    eq(await page.evaluate(() => Store.get('spAdded').length), 0, 'both are used up');

    // one from the playlist itself still starts from there
    await page.evaluate(() => Playback.jump(1, ['a2', 'c1', 'c2'].map(song)));
    await until(() => plays.length === 1, 'started');
    eq(plays[0].uris.join(), 'spotify:track:c1,spotify:track:c2', 'from the picked song on');
    await ctx.close();
  });

  await test('picking a song you added still plays it when Spotify never gets there', async () => {
    const { ctx, page, plays } = await spotifyPage();

    await page.evaluate(() => {
      tell({ id: 'now', next: ['c1'] });
      return Playback.enqueue(song('a1'));
    });

    await page.evaluate(() => Playback.jump(1, ['now', 'a1', 'c1'].map(song)));
    await until(() => plays.length === 1, 'started the old way');
    eq(plays[0].uris.join(), 'spotify:track:a1,spotify:track:c1', 'the right song');
    await ctx.close();
  });

  // spotify the way it really is: added songs go first, nothing can be moved or taken out,
  // it shows 20 songs at most, and a new list starts the song over
  const realSpotify = async (songs) => {
    const { ctx, page, plays } = await spotifyPage();
    const json = (r, body) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    await page.evaluate((songs) => {
      const LONG = 60000;

      const sim = (window.sim = {
        list: songs,
        at: 0,
        extra: [],
        on: songs[0],
        paused: false,
        pos: 0,
        since: Date.now(),
        heard: [songs[0]],
        began: [Date.now()],
        again: 0,
        end: 0,
        // a queued song takes this long to reach the player, and a skip this long
        slow: 700,
        skip: 400,
        quiet: false,
        loud: [0],
        loudAt: Date.now(),
        late: 0,
        was: songs.slice(1),
        now: () => (sim.paused ? sim.pos : sim.pos + Date.now() - sim.since),
        next: () => sim.extra.concat(sim.list.slice(sim.at + 1)),

        say: () => {
          clearTimeout(sim.end);
          if (!sim.paused) sim.end = setTimeout(sim.advance, LONG - sim.now());

          fake.on.player_state_changed({
            paused: sim.paused,
            position: sim.now(),
            timestamp: Date.now(),
            duration: LONG,
            shuffle: false,
            repeat_mode: 0,
            context: { uri: 'spotify:playlist:p' },
            track_window: {
              current_track: Object.assign(raw(sim.on), { duration_ms: LONG }),
              next_tracks: sim.next().slice(0, 2).map(raw),
              previous_tracks: []
            }
          });
        },

        // how long each song could be heard
        count: () => {
          if (!sim.quiet && !sim.paused) sim.loud[sim.loud.length - 1] += Date.now() - sim.loudAt;
          sim.loudAt = Date.now();
        },

        really: () => {
          sim.count();
          return sim.heard
            .filter((id, i) => sim.loud[i] > 250 || (!sim.quiet && i === sim.heard.length - 1))
            .join();
        },

        queued: (id) => {
          window.lastQueued = id;

          setTimeout(() => {
            sim.extra.push(id);
            sim.say();
          }, sim.slow);
        },

        // right after a song change the list can still be the old one
        listed: () =>
          Date.now() - sim.began[sim.began.length - 1] < sim.late ? sim.was : sim.next(),

        start: (id) => {
          sim.count();
          sim.loud.push(0);
          sim.was = [id].concat(sim.next());
          sim.began.push(Date.now());
          sim.on = id;
          sim.pos = 0;
          sim.since = Date.now();
          sim.heard.push(id);
          sim.say();
        },

        advance: () => {
          if (sim.extra.length) return sim.start(sim.extra.shift());
          if (sim.list[sim.at + 1]) return sim.start(sim.list[++sim.at]);

          sim.paused = true;
          sim.pos = 0;
          sim.say();
        },

        load: (body) => {
          const to = body.offset || {};

          if (body.uris) sim.list = body.uris.map((u) => u.split(':')[2]);
          sim.at = to.uri ? sim.list.indexOf(to.uri.split(':')[2]) : to.position || 0;
          if (sim.list[sim.at] === sim.on) sim.again++;
          sim.paused = false;
          sim.start(sim.list[sim.at]);
        }
      });

      const later = (fn) => () => {
        setTimeout(fn, 15);
        return Promise.resolve();
      };

      const hold = (paused) =>
        later(() => {
          sim.count();
          sim.pos = sim.now();
          sim.since = Date.now();
          sim.paused = paused;
          sim.say();
        });

      fake.nextTrack = () => {
        setTimeout(sim.advance, sim.skip);
        return Promise.resolve();
      };

      fake.setVolume = (v) => {
        sim.count();
        sim.quiet = v < 0.01;
        return Promise.resolve();
      };
      fake.pause = hold(true);
      fake.resume = hold(false);

      fake.seek = (ms) => {
        sim.pos = ms;
        sim.since = Date.now();
        return later(sim.say)();
      };

      Autoplay.on(false);
      sim.say();
    }, songs);

    await ctx.route('https://api.spotify.com/v1/me/player/queue**', async (r) => {
      if (r.request().method() === 'POST') {
        const id = new URL(r.request().url()).searchParams.get('uri').split(':')[2];

        await page.evaluate((x) => sim.queued(x), id);
        return r.fulfill({ status: 204, body: '' });
      }

      const now = await page.evaluate(() => ({
        currently_playing: raw(sim.on),
        queue: sim.listed().slice(0, 20).map(raw)
      }));

      return json(r, now);
    });

    await ctx.route('https://api.spotify.com/v1/me/player/play**', async (r) => {
      const body = r.request().postDataJSON();

      plays.push(body);
      await page.evaluate((b) => sim.load(b), body);
      return r.fulfill({ status: 204, body: '' });
    });

    const order = () =>
      page.evaluate(() => Playback.fullQueue().then((q) => q.map((t) => t.id).join()));

    const rows = () =>
      page.evaluate(() => {
        const list = document.querySelector('.out-btn');

        return list
          ? [...list.closest('.tracks').querySelectorAll('.tmain')]
              .map((b) => b.querySelector('.num').textContent + b.querySelector('.tt').textContent)
              .join()
          : '';
      });

    return { ctx, page, plays, order, rows };
  };

  await test('moving a song up the Spotify queue leaves the music alone', async () => {
    const { ctx, page, plays, rows } = await realSpotify(['a', 'b', 'c', 'd', 'e']);

    await page.evaluate(() => UI.go('queue'));
    await until(async () => (await rows()) === '1Song b,2Song c,3Song d,4Song e', 'the queue');
    await page.evaluate(() => Playback.seek(20000));

    for (const i of [3, 2, 1])
      await page.evaluate((n) => document.querySelectorAll('.up-btn')[n].click(), i);

    eq(await rows(), '1Song e,2Song b,3Song c,4Song d', 'e is on top');

    // long enough for it to be handed over
    await until(() => page.evaluate(() => sim.extra.join() === 'e'), 'only e is handed over');
    await sleep(300);

    const at = await page.evaluate(() => ({ on: sim.on, pos: sim.now(), heard: sim.heard.join() }));

    eq(plays.length, 0, 'nothing is loaded again');
    eq(at.heard, 'a', 'the song never started over');
    ok(at.pos > 22000, 'and kept going: ' + at.pos);

    // the clicked row is the song that plays
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.tmain')].find((x) => /Song c/.test(x.textContent));

      b.click();
    });

    await until(() => page.evaluate(() => Playback.state.track.id === 'c'), 'the picked song');
    eq(plays.length, 0, 'still nothing loaded again');
    await ctx.close();
  });

  await test('Next or a click right after moving a song plays the right one', async () => {
    const { ctx, page, order } = await realSpotify(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']);
    const playing = () => page.evaluate(() => Playback.state.track.id);

    await page.evaluate(() => {
      sim.slow = 1500;
      sim.late = 900;
      return Playback.fullQueue();
    });

    const top = (id) =>
      page.evaluate(async (id) => {
        const q = await Playback.fullQueue(),
          i = q.findIndex((t) => t.id === id);

        q.splice(1, 0, q.splice(i, 1)[0]);
        Playback.setQueue(q);
      }, id);

    // before it was handed over, and people press again when nothing happens
    await top('e');
    await sleep(300);
    await page.evaluate(() => Playback.next());
    await sleep(500);
    await page.evaluate(() => Playback.next());
    await until(async () => (await playing()) === 'e', 'e plays');
    await sleep(3500);
    eq(await order(), 'e,b,c,d,f,g,h,i,j', 'and is in the list once');

    // handed over, but not there yet
    await top('g');
    await until(() => page.evaluate(() => window.lastQueued === 'g'), 'g sent');
    await page.evaluate(() => Playback.next());
    await until(async () => (await playing()) === 'g', 'g plays');
    await sleep(3500);
    eq(await order(), 'g,b,c,d,f,h,i,j', 'g is in the list once');

    // picked from the list
    await top('i');
    await page.evaluate(() => Playback.fullQueue().then((q) => Playback.jump(1, q)));
    await until(async () => (await playing()) === 'i', 'i plays');
    await sleep(3500);
    eq(await order(), 'i,b,c,d,f,h,j', 'i is in the list once');

    // the rest follows by itself
    for (const id of ['b', 'c', 'd']) {
      await page.evaluate(() => Playback.seek(59300));
      await until(async () => (await playing()) === id, id + ' follows');
      await sleep(3200);
    }

    eq(await page.evaluate(() => sim.really()), 'a,e,g,i,b,c,d', 'what you heard');
    await ctx.close();
  });

  await test('switching by hand never lets you hear a wrong song', async () => {
    const cases = [
      ['next', [], () => Playback.next(), 'a,b'],
      ['pick one', [], () => pick('d'), 'a,d'],
      ['move and next', ['f'], () => Playback.next(), 'a,f'],
      ['move two and next', ['f', 'g'], () => Playback.next(), 'a,g'],
      ['move and pick another', ['f'], () => pick('c'), 'a,c'],
      ['move two and pick another', ['f', 'g'], () => pick('b'), 'a,b'],
      ['take out two and next', ['-b', '-c'], () => Playback.next(), 'a,d']
    ];

    await Promise.all(
      cases.map(async ([name, changes, go, want]) => {
        const { ctx, page } = await realSpotify('abcdefghijkl'.split(''));

        await page.evaluate(() => {
          sim.slow = 1200;

          window.pick = (id) =>
            Playback.fullQueue().then((q) => Playback.jump(q.findIndex((t) => t.id === id), q));

          window.change = async (what) => {
            const q = await Playback.fullQueue(),
              t = q.splice(q.findIndex((x) => x.id === what.slice(-1)), 1)[0];

            if (what[0] !== '-') q.splice(1, 0, t);
            Playback.setQueue(q);
          };

          return Playback.fullQueue();
        });

        await sleep(500);

        for (const what of changes) {
          await page.evaluate((x) => change(x), what);
          await sleep(what[0] === '-' ? 300 : 3500);
        }

        await page.evaluate(go);
        await until(async () => (await page.evaluate(() => sim.on)) === want.slice(-1), name, 9000);
        await sleep(1200);
        eq(await page.evaluate(() => sim.really()), want, name);
        eq(await page.evaluate(() => sim.quiet), false, name + ', and the sound is back');
        await ctx.close();
      })
    );
  });

  await test('the X takes a song out of the queue, and it never plays', async () => {
    const { ctx, page, plays, rows, order } = await realSpotify(['a', 'b', 'c', 'd', 'e']);

    await page.evaluate(() => UI.go('queue'));
    await until(async () => (await rows()) === '1Song b,2Song c,3Song d,4Song e', 'the queue');

    const out = (i) => page.evaluate((n) => document.querySelectorAll('.out-btn')[n].click(), i);

    await out(0);
    eq(await rows(), '1Song c,2Song d,3Song e', 'b is gone and the numbers move up');

    eq(
      await page.evaluate(() => {
        const on = document.querySelector('.focus');

        return on.className.indexOf('out-btn') >= 0 && on.closest('.trow').querySelector('.tt').textContent;
      }),
      'Song c',
      'the remote is on the next X'
    );

    ok(/· 3 songs/.test(await page.evaluate(() => document.querySelectorAll('.sub-h')[1].textContent)), 'the count');
    await out(1);
    eq(await order(), 'a,c,e', 'd is gone too');
    eq(plays.length, 0, 'the music is left alone');

    // let each song run out by itself
    for (const next of ['c', 'e']) {
      await sleep(2300);
      await page.evaluate(() => Playback.seek(59000));
      await until(() => page.evaluate((id) => Playback.state.track.id === id, next), next + ' is on');
    }

    await sleep(1000);
    await page.evaluate(() => Playback.seek(59000));
    await until(() => page.evaluate(() => sim.paused), 'it stops at the end');

    eq(await page.evaluate(() => sim.really()), 'a,c,e', 'what you heard');
    eq(plays.length, 0, 'nothing was loaded again');
    eq(await page.evaluate(() => Playback.state.track.id), 'e', 'and stays on the last one');

    await ctx.close();
  });

  await test('free songs: the X takes one out too', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(
      (list) => {
        Playback.play(list, 0, { name: 'Album' });
        UI.go('queue');
      },
      [audius('a1', 'One'), audius('a2', 'Two'), audius('a3', 'Three')]
    );

    await until(() => page.evaluate(() => document.querySelectorAll('.out-btn').length === 2), 'rows');
    await page.evaluate(() => document.querySelectorAll('.out-btn')[0].click());
    eq(await page.evaluate(() => Playback.queue().map((t) => t.name).join()), 'One,Three', 'Two is out');
    await page.evaluate(() => document.querySelectorAll('.out-btn')[0].click());
    eq(await page.evaluate(() => Playback.queue().map((t) => t.name).join()), 'One', 'Three is out');

    await until(
      () => page.evaluate(() => UI.current() === 'queue' && !document.querySelector('.out-btn')),
      'the page shows an empty queue'
    );

    await ctx.close();
  });

  for (const run of (process.env.RUNS || '1,2,3').split(','))
    await test('any mix of moving, taking out, adding and skipping plays in the right order ' + run, async () => {
      const songs = 'abcdefghijklmnopqrstuvwxyz'.split('').map((x) => 's' + x);
      const { ctx, page, plays, order } = await realSpotify(songs);

      // repeatable
      let seed = run * 7919;
      const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;

      await page.evaluate(() => Playback.fullQueue());

      let expect = songs.slice(1, 21),
        fresh = 0;

      const log = [];
      const playing = () => page.evaluate(() => Playback.state.track.id);
      const send = () =>
        page.evaluate((ids) => Playback.setQueue([Playback.state.track].concat(ids.map(song))), expect);

      const wanted = [];

      await send();

      for (let turn = 0; turn < 22; turn++) {
        for (let n = pick(3); n >= 0; n--) {
          const what = pick(3),
            i = pick(Math.min(6, expect.length));

          if (what === 0 && i > 0) {
            const to = pick(i);

            expect.splice(to, 0, expect.splice(i, 1)[0]);
            log.push('move ' + i + '>' + to);
            await send();
          } else if (what === 1 && expect.length > 8) {
            log.push('out ' + expect.splice(i, 1)[0]);
            await send();
          } else if (turn > 0) {
            const id = 'n' + ++fresh;

            await page.evaluate((x) => Playback.enqueue(song(x)), id);

            // it lands behind the other added ones, wherever that is
            const now = (await order()).split(',').slice(1);

            ok(now.indexOf(id) >= 0, 'added ' + id);
            eq(now.filter((x) => x !== id).slice(0, 8).join(), expect.slice(0, 8).join(), 'the rest stays');
            expect.splice(now.indexOf(id), 0, id);
            log.push('add ' + id);
          }
        }

        const want = expect.shift();

        wanted.push(want);

        // by itself, with Next, or by picking it
        const how = pick(3);

        if (how === 0) {
          await sleep(1900);
          await page.evaluate(() => Playback.seek(59200));
        } else if (how === 1) await page.evaluate(() => Playback.next());
        else await page.evaluate((id) => Playback.jump(1, [Playback.state.track, song(id)]), want);

        log.push(['ends', 'next', 'pick'][how] + ' -> ' + want);

        try {
          await until(async () => (await playing()) === want, 'on ' + want, 6000);
        } catch (e) {
          throw new Error('wanted ' + want + ', got ' + (await playing()) + ' after ' + log.slice(-9).join(' | '));
        }

        // more of the playlist turns up as it goes
        await sleep(450);
        const known = (await order()).split(',').slice(1);

        // 20 songs is all it shows, so the end can be out of view
        const same = known.length < 20 ? expect.length : Math.min(known.length, expect.length);

        eq(
          known.slice(0, same).join(),
          expect.slice(0, same).join(),
          'the order after ' + log.slice(-9).join(' | ')
        );
        expect = known;
      }

      eq(
        (await page.evaluate(() => sim.really())).replace(/^sa,/, ''),
        wanted.join(),
        'what you heard'
      );
      eq(await page.evaluate(() => sim.again), 0, 'the song that was on never started over');
      ok(plays.every((b) => b.context_uri), 'it stayed in the playlist');
      console.log('     jumps in the playlist: ' + plays.length);
      await ctx.close();
    });

  await test('autoplay: Spotify carries on with similar songs after the last one', async () => {
    const { ctx, page, plays } = await spotifyPage();

    await page.evaluate(() => {
      Cat.radio = (t) => Promise.resolve([t, song('old'), song('m1'), song('m2')]);
      tell({ id: 'old', next: ['last'] });
      tell({ id: 'last', position: 1000 });
      UI.go('queue');
    });

    await until(
      () => page.evaluate(() => /Autoplay/.test(document.querySelector('#view').textContent)),
      'the queue page lists what comes next'
    );

    // a pause in the middle is only a pause
    await page.evaluate(() => tell({ id: 'last', position: 40000, paused: true }));
    await sleep(1300);
    eq(plays.length, 0, 'a pause stays a pause');

    // the end of a playlist, where spotify goes back to its first song
    await page.evaluate(() => {
      tell({ id: 'last', position: 89500 });
      tell({ id: 'old', next: ['last'], paused: true });
    });

    await until(() => plays.length === 1, 'autoplay started');
    eq(plays[0].uris.join(), 'spotify:track:m1,spotify:track:m2', 'songs not heard yet');
    await ctx.close();
  });

  await test('autoplay: a moment of silence between songs is not the end', async () => {
    const { ctx, page, plays } = await spotifyPage();

    await page.evaluate(() => {
      Cat.radio = (t) => Promise.resolve([t, song('m1')]);
      tell({ id: 'last', position: 89500 });
      tell({ id: 'last', paused: true });
      setTimeout(() => tell({ id: 'added' }), 300);
    });

    await sleep(1600);
    eq(plays.length, 0, 'left alone');
    eq(await page.evaluate(() => Playback.state.track.id), 'added', 'the next song plays');
    await ctx.close();
  });

  await test('autoplay: free songs carry on, Next works too, and Settings turns it off', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const end = () =>
      page.evaluate((list) => {
        Cat.radio = (t) => Promise.resolve([t].concat(list));
        Playback.play([list[2]], 0, { name: 'Album' });
      }, [audius('m1', 'Mix One'), audius('m2', 'Mix Two'), audius('one', 'Only')]);

    const name = () => page.evaluate(() => Playback.state.track.name);

    await end();
    await until(() => page.evaluate(() => Autoplay.songs().length > 0), 'songs are ready');
    await page.evaluate(() => Playback.next());
    eq(await name(), 'Mix One', 'Next goes on to similar songs');
    eq(await page.evaluate(() => Playback.queue().length), 2, 'as a list');

    await end();
    await until(() => page.evaluate(() => !Playback.state.paused), 'playing');
    await page.evaluate(() => Playback.seek(Playback.duration()));
    await until(async () => /^Mix/.test(await name()), 'carries on by itself', 15000);

    await page.evaluate(() => UI.go('settings'));
    await until(() => page.evaluate(() => /Autoplay: on/.test(document.body.textContent)), 'row');

    await page.evaluate(() => {
      [].slice
        .call(document.querySelectorAll('#view .f'))
        .filter((e) => /Autoplay: on/.test(e.textContent))
        .pop()
        .click();
    });

    ok(await page.evaluate(() => /Autoplay: off/.test(document.body.textContent)), 'says off');

    await end();
    await until(() => page.evaluate(() => !Playback.state.paused), 'playing again');
    await page.evaluate(() => Playback.seek(Playback.duration()));
    await until(() => page.evaluate(() => Playback.state.paused), 'stopped', 15000);
    await sleep(500);
    eq(await name(), 'Only', 'the music stops');
    await ctx.close();
  });

  await test('autoplay: the sleep timer and party songs come first', async () => {
    const { ctx, page, plays } = await spotifyPage();

    await page.evaluate(() => {
      Cat.radio = (t) => Promise.resolve([t, song('m1')]);
      tell({ id: 'last', position: 89500 });
      Playback.sleep('track');
    });

    await until(() => page.evaluate(() => Playback.state.paused), 'asleep');
    await page.evaluate(() => tell({ id: 'last', paused: true }));
    await sleep(1600);
    eq(plays.length, 0, 'stays asleep');

    await page.evaluate(() => {
      Playback.sleep(0);
      Party.active = () => true;
      Party.songs = () => [{}];
    });

    await sleep(5200);

    await page.evaluate(() => {
      tell({ id: 'last', position: 89500 });
      tell({ id: 'last', paused: true });
    });

    await sleep(1600);
    eq(plays.length, 0, 'leaves it to the party');
    await ctx.close();
  });

  const choose = (page, label) =>
    page.evaluate((label) => {
      const row = [].slice
        .call(document.querySelectorAll('.dlist .drow'))
        .filter((e) => e.textContent === label)[0];

      row.click();
    }, label);

  const choices = (page) =>
    page.evaluate(() =>
      [].slice.call(document.querySelectorAll('.dlist .drow')).map((e) => e.textContent).join()
    );

  await test('songs you add play in the order you added them', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    const queue = await page.evaluate((s) => {
      Playback.play([s[0], s[1]], 0, { name: 'Album' });
      Playback.enqueue(s[2]);
      Playback.enqueue(s[3]);
      return Playback.queue().map((t) => t.name).join();
    }, [audius('a', 'Now'), audius('b', 'Album Two'), audius('c', 'First'), audius('d', 'Second')]);

    eq(queue, 'Now,First,Second,Album Two', 'added songs come first, in order');
    await ctx.close();
  });

  await test('a whole playlist goes in the queue or in another playlist', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await page.waitForFunction(() => window.Playback && UI.current() === 'home');

    await page.evaluate(async (s) => {
      const from = Library.createPlaylist('From');

      // ids come from the clock
      await new Promise((r) => setTimeout(r, 5));

      const to = Library.createPlaylist('To');

      window.toId = to.id;
      s.slice(1).forEach((t) => Library.addToPlaylist(from.id, t));
      Library.addToPlaylist(to.id, s[1]);
      Playback.play([s[0]], 0, { name: 'Album' });
      UI.go('playlist', from.id);
    }, [audius('a', 'Now'), audius('b', 'One'), audius('c', 'Two'), audius('d', 'Three')]);

    const open = () =>
      page.evaluate(() => {
        [].slice
          .call(document.querySelectorAll('#view .abtn'))
          .filter((e) => e.textContent === 'Add to')[0]
          .click();
      });

    await open();
    await until(async () => /To/.test(await choices(page)), 'playlists listed');
    eq(await choices(page), 'The queue,New playlist,To', 'not the playlist they are in');
    await choose(page, 'The queue');

    await until(
      () => page.evaluate(() => Playback.queue().map((t) => t.name).join() === 'Now,One,Two,Three'),
      'all of them queued'
    );

    await open();
    await until(async () => /To/.test(await choices(page)), 'playlists listed again');
    await choose(page, 'To');

    await until(
      () =>
        page.evaluate(
          () => Library.getPlaylist(toId).tracks.map((t) => t.name).join() === 'One,Two,Three'
        ),
      'the new ones were added once'
    );

    await until(
      () => page.evaluate(() => /Added 2 songs to To/.test(document.querySelector('#toast').textContent)),
      'says how many'
    );

    await ctx.close();
  });

  await test('many songs at once with Spotify', async () => {
    const { ctx, page } = await spotifyPage();
    const queued = [];
    const sent = [];

    await ctx.route('https://api.spotify.com/v1/me/player/queue?uri=**', (r) => {
      queued.push(new URL(r.request().url()).searchParams.get('uri').slice(14));
      if (queued.length === 4) return r.fulfill({ status: 403, body: '{"error":{"message":"No"}}' });
      return r.fulfill({ status: 204, body: '' });
    });

    await ctx.route('https://api.spotify.com/v1/playlists/pl/items', (r) => {
      sent.push(r.request().postDataJSON().uris.length);
      return r.fulfill({ status: 201, contentType: 'application/json', body: '{}' });
    });

    const got = await page.evaluate(async () => {
      const many = [];

      for (let i = 0; i < 130; i++) many.push(song('s' + i));
      tell({ id: 'now', next: ['c1'] });

      return [
        await Playback.enqueueAll(many.slice(0, 3)),
        await Playback.enqueueAll(many.slice(3, 9)),
        await Lib.addToPlaylist({ id: 'pl' }, many)
      ];
    });

    eq(got.join(), '3,0,130', 'counts what really went in');
    eq(queued.join(), 's0,s1,s2,s3', 'in order, and stops when refused');
    eq(sent.join(), '100,30', 'a hundred at a time');
    await ctx.close();
  });

  await test('party queue: the TV can add songs too, behind the ones with more votes', async () => {
    const { ctx, page, url } = await partyPage(songs);

    await page.evaluate((t) => Playback.play([t], 0, { name: 'Album' }), audius('a1', 'Mine'));
    await until(() => page.evaluate(() => !Playback.state.paused), 'playing');

    await page.evaluate((list) => {
      UI.go('home');
      Party.add([list[0]]);
      Party.add([list[1], list[0]]);
      Party.add([list[2]]);
    }, [audius('t1', 'Tv One'), audius('t2', 'Tv Two'), audius('t3', 'Tv Three')]);

    const order = () => page.evaluate(() => Party.songs().map((i) => i.track.name).join());

    eq(await order(), 'Tv One,Tv Two,Tv Three', 'in order, and none twice');

    await guest('127.0.0.1', url, 'vote', { uri: 'audius:t3', name: 'Sam' });
    await until(async () => (await order()) === 'Tv One,Tv Three,Tv Two', 'votes still count');

    // yours in the normal queue goes in front of the rest of the party
    await page.evaluate((t) => Playback.enqueue(t), audius('q', 'Queued'));

    eq(
      await page.evaluate(() => Playback.queue().map((t) => t.name).join()),
      'Mine,Tv One,Queued',
      'after the party song that is up next'
    );

    await page.evaluate((t) => {
      Playback.next();
      UI.go('queue');
      document.querySelector('.npv-add').click();
    });

    await until(async () => /^The party,The queue/.test(await choices(page)), 'the party is offered');
    await ctx.close();
  });

  await test('the update reminder comes back every day until you update', async () => {
    const hour = 3600 * 1000;
    const update = { version: '99.0.0', t: Date.now() };

    const open = async (told) => {
      const seed = Object.assign({}, FREE_PROFILE, { 'g:update': update });

      if (told) seed['g:updateTold'] = told;

      const { ctx, page } = await newPage(browser, { seed });

      await page.waitForFunction(() => window.UI && UI.current());
      return { ctx, page };
    };

    const title = (page) =>
      page.evaluate(() => {
        const d = document.querySelector('.dialog-layer .dialog h2');

        return d ? d.textContent : '';
      });

    // told this morning, then the app stays open and comes back the next evening
    const { ctx, page } = await open({ version: '99.0.0', t: Date.now() - 10 * hour });

    await sleep(9000);
    eq(await title(page), '', 'not yet');

    const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

    await page.evaluate((t) => {
      Store.gset('updateTold', { version: '99.0.0', t });
      UI.dialog('Busy', '', [{ label: 'OK', back: true }]);
    }, Date.now() - 23 * hour);

    await back();
    await sleep(9000);
    eq(await title(page), 'Busy', 'waits for the open box');

    const press = () =>
      page.evaluate(() => document.querySelector('.dialog-layer .dbtns .pill').click());

    await press();
    await until(async () => (await title(page)) === 'Update TuneDeck', 'shown once that closes');

    await press();
    eq(await title(page), 'Update TuneDeck', 'a stray press does not close it');

    await sleep(900);
    await press();
    eq(await title(page), '', 'OK does');

    const age = await page.evaluate(() => Date.now() - Store.gget('updateTold', null).t);

    ok(age < 5000, 'the day starts over');
    await ctx.close();
  });

  await test('the update reminder shows for a newer version, and never when up to date', async () => {
    const start = async (version, told) => {
      const { ctx, page } = await newPage(browser, {
        seed: Object.assign({}, FREE_PROFILE, {
          'g:update': { version, t: Date.now() },
          'g:updateTold': { version: told, t: Date.now() }
        })
      });

      await page.waitForFunction(() => window.UI && UI.current());
      await sleep(10000);

      const shown = await page.evaluate(() => /is out/.test(document.body.textContent));

      await ctx.close();
      return shown;
    };

    const shown = await Promise.all([start('99.1.0', '99.0.0'), start('0.0.1', '0.0.0')]);

    eq(shown[0], true, 'a newer one does not wait a day');
    eq(shown[1], false, 'nothing to say when up to date');
  });

  const beatPage = async (feat) => {
    const { ctx, page } = await newPage(browser, {
      seed: Object.assign({}, FREE_PROFILE, { 'g:feat': { abc123: feat } })
    });

    await page.waitForFunction(() => window.Beat && window.UI && UI.current());

    // a song clock we can move, and the song time of every flash since then
    await page.evaluate(() => {
      const el = document.createElement('div');

      window.base = 0;
      window.since = 0;
      window.seen = () => flashes(since).map((b) => b.at + base);
      Playback.state.paused = false;
      Playback.state.track = { uri: 'spotify:track:abc123', duration: 200000 };
      Playback.position = () => performance.now() + base;
      Playback.heard = Playback.position;

      window.goTo = (ms) => {
        since = performance.now();
        base = ms - since;
      };

      window.lightsEl = el;
    });

    return { ctx, page };
  };

  await test('every beat is as strong as the others', async () => {
    const { ctx, page } = await beatPage({
      tempo: 230,
      known: true,
      grid: { p: 260, o: 0, d: [0] }
    });

    await page.evaluate(() => {
      goTo(0);
      Beat.attach(lightsEl);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
    });

    // long enough to see every pattern
    await until(() => page.evaluate(() => seen().length >= 42), '42 beats', 20000);

    const kinds = await page.evaluate(() => [...new Set(flashes().map((b) => b.lights.join()))]);

    eq(kinds.join(' / '), '0.85,0.85', 'two lights each time, equally bright');
    await ctx.close();
  });

  await test('beat flash loses no beat when Spotify reports in right on the beat', async () => {
    const { ctx, page } = await beatPage({ tempo: 120, known: true, grid: { p: 500, o: 0, d: [0] } });

    await page.evaluate(() => {
      goTo(0);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
      Beat.attach(lightsEl);
      setInterval(() => Beat.enable(true), 10);
    });

    await until(() => page.evaluate(() => seen().length >= 11), 'ten beats', 15000);

    const gaps = await page.evaluate(() => {
      const all = seen();

      return all.slice(1).map((t, i) => Math.round(t - all[i]));
    });

    ok(
      gaps.every((d) => d > 450 && d < 550),
      'one flash per beat: ' + gaps
    );
    await ctx.close();
  });

  await test('a song saved without a beat gets one more try, quiet parts and all', async () => {
    const { ctx, page } = await beatPage({ tempo: 119.6, known: true, grid: false });
    const steady = [],
      noise = [];

    // the tracker loses the beat in the last quarter
    for (let i = 0; i < 400; i++) steady.push(0.2 + i * 0.5 + (i > 300 ? ((i * 37) % 23) / 50 : 0));
    for (let i = 0; i < 400; i++) noise.push(0.2 + i * 0.5 + ((i * 37) % 23) / 50);

    let beats = noise,
      busy = 0,
      lookups = 0;

    const json = (route, body) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body)
      });

    await ctx.route(/musicbrainz|acousticbrainz/, (route) => {
      const u = route.request().url();

      if (busy) {
        busy--;
        return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' } });
      }

      lookups++;
      if (/musicbrainz/.test(u)) return json(route, { recordings: [{ id: 'rec1' }] });

      if (/recording_ids/.test(u))
        return json(route, { rec1: { 0: { metadata: { audio_properties: { length: 200 } } } } });

      return json(route, { rhythm: { beats_position: beats } });
    });

    const play = () =>
      page.evaluate(() => {
        Playback.state.track.isrc = 'XX0000000001';
        Beat.enable(true);
        Beat.attach(lightsEl);
        Beat.onTrack(Playback.state.track);
      });

    const status = () => page.evaluate(() => Beat.status().status);

    await play();
    await until(async () => lookups === 3 && (await status()) === 'none', 'tried again, still nothing');

    await play();
    await sleep(300);
    eq(lookups, 3, 'and then left alone');

    // saved by an older version
    await page.evaluate(() => {
      const all = Store.gget('feat');

      delete all.abc123.search;
      Store.gset('feat', all);
    });

    beats = steady;
    busy = 2;
    await play();
    await until(async () => (await status()) === 'ready', 'found this time, busy site or not');

    const grid = await page.evaluate(() => Beat.status().grid);

    ok(Math.abs(grid.p - 500) < 0.3, 'the real tempo: ' + grid.p);
    ok(Math.abs(grid.o + grid.d[4] - 200) < 15, 'on the beat: ' + grid.o + ' ' + grid.d);
    await ctx.close();
  });

  await test('the beat follows the sound, not the position Spotify reports', async () => {
    const { ctx, page } = await newPage(browser, {
      seed: {
        'g:profiles': [{ id: 'u1', name: 'Tester', color: '#1ed760', created: 1, spotify: true }],
        'g:lastProfile': 'u1',
        'g:tvVolume': true,
        'p:u1:spotify': { refresh_token: 'RT', clientId: KEY, linkedAt: 1 }
      }
    });

    await ctx.route('https://sdk.scdn.co/spotify-player.js', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body:
          `(function () {
            var f = document.createElement('iframe');
            f.src = 'https://sdk.scdn.co/embedded/index.html';
            document.body.appendChild(f);
          })();` + FAKE_SDK
      })
    );

    // an audio clock that moves every 200 ms, like the one on the tv
    await ctx.route('https://sdk.scdn.co/embedded/index.js', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: `(function () {
          var el = document.createElement('audio');

          Object.defineProperty(el, 'paused', { value: false });
          Object.defineProperty(el, 'currentTime', {
            get: function () {
              var now = Date.now();
              return parent.soundAt ? (parent.soundAt + now - (now % 200)) / 1000 : 0;
            }
          });

          parent.soundEl = el;
          el.play().catch(function () {});
        })();`
      })
    );

    await page.waitForFunction(() => window.Playback && window.UI && UI.current());
    await page.evaluate(() => Playback.initSpotify());

    await until(
      () => page.evaluate(() => !!window.fake && !!window.fake.on.player_state_changed),
      'sdk ready'
    );

    // spotify says 30 s, the sound is somewhere else
    const off = (ms) =>
      page.evaluate((by) => {
        window.soundAt = 30000 + by - Date.now();
        fake.say({ position: 30000 });
        window.wrong = () => Math.round(Playback.heard() - (soundAt + Date.now()));
      }, ms);

    await off(400);
    ok(Math.abs(await page.evaluate(() => wrong())) > 150, 'a guess before the clock is read');
    await page.evaluate(() => Playback.listen(true));
    await until(() => page.evaluate(() => Math.abs(wrong()) < 25), 'follows the sound');

    const muted = () => page.evaluate(() => soundEl.muted);

    await page.evaluate(() => tunedeckQuiet(true));
    eq(await muted(), true, 'silent while it passes other songs');
    await page.evaluate(() => tunedeckQuiet(false));
    eq(await muted(), false, 'and back');

    await page.evaluate(() => {
      fake.seek = () => Promise.resolve();
      Playback.seek(60000);
    });

    await page.evaluate(() => (window.soundAt = 60000 + 90 - Date.now()));
    await until(() => page.evaluate(() => Math.abs(wrong()) < 25), 'and after a jump');
    await ctx.close();
  });

  await test('a busy TV still flashes on every beat, right on time', async () => {
    const { ctx, page } = await beatPage({ tempo: 120, known: true, grid: { p: 500, o: 0, d: [0] } });

    await page.evaluate(() => {
      const screen = document.createElement('div');

      screen.className = 'beat-on';
      lightsEl.className = 'pl-beats';
      screen.appendChild(lightsEl);
      document.body.appendChild(screen);

      goTo(0);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
      Beat.attach(lightsEl);

      // the longest hang seen on the tv was 225 ms
      window.hog = setInterval(() => {
        const end = performance.now() + 80 + Math.random() * 170;

        while (performance.now() < end);
      }, 330);

      // what is really on screen
      window.bright = [];

      (function look() {
        const most = Math.max(
          ...[...lightsEl.children].map((el) => +getComputedStyle(el).opacity)
        );

        bright.push([performance.now(), most]);
        requestAnimationFrame(look);
      })();
    });

    await sleep(8000);

    const got = await page.evaluate((lead) => {
      clearInterval(hog);

      const all = flashes(since);

      return {
        beats: all.map((b) => Math.round((b.at + base + lead) / 500)),
        off: all.map((b) => Math.round(((b.at + base + lead + 250) % 500) - 250)),
        early: all.map((b) => Math.round(b.at - b.asked)),
        seen: all.map((b) => bright.some((x) => x[0] >= b.at && x[0] < b.at + 320 && x[1] > 0.02))
      };
    }, LEAD);

    ok(got.beats.length >= 14, 'beats: ' + got.beats.length);
    ok(
      got.beats.every((b, i) => !i || b === got.beats[i - 1] + 1),
      'none missing: ' + got.beats
    );
    ok(
      got.off.every((d) => Math.abs(d) <= 3),
      'on time: ' + got.off
    );
    ok(got.seen.slice(0, -1).filter((x) => !x).length <= 1, 'they light up: ' + got.seen);
    await ctx.close();
  });

  await test('beat flash carries on after jumping back in the song', async () => {
    const { ctx, page } = await beatPage({ tempo: 120, known: true, grid: { p: 500, o: 0, d: [] } });

    await page.evaluate(() => {
      goTo(100000);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
      Beat.attach(lightsEl);
    });

    await until(() => page.evaluate(() => seen().length >= 3), 'flashing');

    await page.evaluate(() => {
      goTo(20000);
    });

    await sleep(2600);

    const count = await page.evaluate(() => seen().filter((t) => t < 30000).length);

    ok(count >= 3, 'flashes after the jump: ' + count);
    await ctx.close();
  });

  await test('beat flash catches up at once when Spotify corrects the position', async () => {
    const { ctx, page } = await beatPage({ tempo: 120, known: true, grid: { p: 500, o: 0, d: [] } });

    await page.evaluate(() => {
      goTo(50000);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
      Beat.attach(lightsEl);
    });

    await until(() => page.evaluate(() => seen().length >= 3), 'flashing');

    // it buffered for a moment, so the song is behind where we thought
    await page.evaluate(() => {
      base -= 180;
      since = performance.now();
    });

    await sleep(2300);

    // how far each flash is from where the last ones settle
    const off = await page.evaluate(
      (lead) => seen().map((t) => Math.round((t + lead) % 500)),
      LEAD
    );
    const late = off.slice(1).filter((d) => Math.min(d, 500 - d) > 60);

    eq(late.length, 0, 'on the beat again after one: ' + off.join());
    await ctx.close();
  });

  await test('beat flash follows a band that drifts, and refreshes a song saved before', async () => {
    const { ctx, page } = await beatPage({ tempo: 120, known: true, grid: { p: 500, o: 250 } });
    const beats = [];

    // up to 60 ms ahead and behind through the song
    for (let i = 0; i < 400; i++) beats.push(0.2 + i * 0.5 + 0.06 * Math.sin((i / 400) * 2 * Math.PI));

    const json = (route, body) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body)
      });

    let release;
    const held = new Promise((r) => (release = r));

    await ctx.route(/musicbrainz|acousticbrainz/, async (route) => {
      const u = route.request().url();

      await held;
      if (/musicbrainz/.test(u)) return json(route, { recordings: [{ id: 'rec1' }] });

      if (/recording_ids/.test(u))
        return json(route, { rec1: { 0: { metadata: { audio_properties: { length: 200 } } } } });

      return json(route, { rhythm: { beats_position: beats } });
    });

    await page.evaluate(() => {
      Playback.state.track.isrc = 'XX0000000001';
      goTo(48000);
      Beat.enable(true);
      Beat.onTrack(Playback.state.track);
      Beat.attach(lightsEl);
    });

    await until(() => page.evaluate(() => seen().length >= 2), 'the saved beat is used meanwhile');
    release();
    await until(() => page.evaluate(() => !!Beat.status().grid.d), 'refreshed');

    for (const at of [48000, 148000]) {
      await page.evaluate((ms) => {
        goTo(ms);
      }, at);

      await sleep(2600);

      const off = await page.evaluate(
        ([beats, lead]) =>
          seen()
            .slice(1)
            .map((t) => Math.round(Math.min(...beats.map((b) => Math.abs(b * 1000 - lead - t))))),
        [beats, LEAD]
      );

      ok(off.length >= 3 && off.every((d) => d < 35), 'on the real beats at ' + at + ': ' + off);
    }

    ok(
      await page.evaluate(() => JSON.parse(localStorage.getItem('g:feat')).abc123.grid.d.length > 10),
      'saved for next time'
    );

    await ctx.close();
  });

  await test('report a bug: the phone gets the TV info and logs, without names, and fills in GitHub', async () => {
    const { ctx, page } = await newPage(browser, { seed: FREE_PROFILE });

    await ctx.addInitScript(() => {
      var call = PalmServiceBridge.prototype.call;

      PalmServiceBridge.prototype.call = function (uri) {
        if (!/systemproperty\/getSystemInfo/.test(uri)) return call.apply(this, arguments);

        var self = this;

        setTimeout(function () {
          self.onservicecallback(
            '{"returnValue":true,"modelName":"OLED55TEST","sdkVersion":"4.1.0","firmwareVersion":"05.40.97"}'
          );
        });
      };
    });

    await page.reload();
    await page.waitForFunction(() => window.Report && UI.current() === 'home');

    await page.evaluate(() => {
      Log.add('ERROR oldest failure');
      for (var i = 0; i < 70; i++) Log.add('filler ' + i, new Array(30).join('ab c '));

      Log.add(
        'leak me@example.com 192.168.1.20 /users/somebody/playlists 0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        'chrome 53.0.2785.34 requestMediaKeySystemAccess'
      );

      UI.go('settings');
    });

    const row = () =>
      page.evaluate(() => {
        var first = document.querySelector('#view .set-row');

        return !!first && /Report a bug/.test(first.textContent);
      });

    await until(row, 'the first row in Settings');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/settings.png' });
    await page.evaluate(() => document.querySelector('#view .set-row').click());
    await until(() => page.evaluate(() => !!document.querySelector('.dialog .qr svg')), 'the code');

    const shown = await page.evaluate(() => document.querySelector('.dialog').textContent);

    eq(/OLED55TEST/.test(shown) && /4\.1\.0/.test(shown), true, 'the TV shows its model');
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/report-tv.png' });

    const url = await page.evaluate(() => document.querySelector('.dialog .qr-url').textContent);
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const p = await phone.newPage();

    await p.goto(url);
    await until(() => p.evaluate(() => /OLED55TEST/.test(preview.textContent)), 'report on the phone');
    eq(await p.evaluate(() => send.classList.contains('off')), true, 'nothing written yet');

    await p.fill('#text', 'Music stops & won\'t start\nafter the ad');
    if (process.env.SHOTS) await p.screenshot({ path: process.env.SHOTS + '/report-phone.png' });

    const link = new URL(await p.evaluate(() => send.href));
    const body = link.searchParams.get('body');

    eq(link.origin + link.pathname, 'https://github.com/Eraxty/Tunedeck/issues/new', 'github');
    eq(link.href.length <= 6000, true, 'short enough for github');
    eq(link.searchParams.get('title'), "Music stops & won't start", 'title is the first line');
    eq(body, await p.evaluate(() => preview.textContent), 'sends what it shows');

    ['OLED55TEST', '4.1.0', '05.40.97', 'after the ad', 'oldest failure', 'older lines left out'].forEach(
      (s) => eq(body.indexOf(s) >= 0, true, 'has ' + s)
    );

    eq(/leak \(email\) \(address\) \/users\/\(id\)\/playlists \(id\)/.test(body), true, 'cleaned');
    eq(/53\.0\.2785\.34 requestMediaKeySystemAccess/.test(body), true, 'keeps what is useful');

    await p.fill('#text', 'संगीत '.repeat(250));
    eq(await p.evaluate(() => send.href), link.origin + link.pathname, 'too long opens an empty issue');
    eq(await p.evaluate(() => /too long/.test(note.textContent)), true, 'and says to paste');

    await page.evaluate(() => document.querySelector('.dialog .pill').click());
    await until(async () => (await p.request.get(url)).status() === 410, 'closing it takes the report away');
    await phone.close();
    await ctx.close();
  });

  await browser.close();
  bridge.kill();
  console.log(failed ? failed + ' of ' + count + ' FAILED' : 'all ' + count + ' passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
