// NODE_PATH=test/stub node test/service-test.js
'use strict';

var http = require('http'),
  https = require('https'),
  zlib = require('zlib'),
  fs = require('fs'),
  net = require('net'),
  path = require('path');

var Service = require('webos-service');

require('../service/service.js');

var svc = Service.instance;

function bytes(x) {
  return typeof Buffer.alloc === 'function' ? Buffer.from(x) : new Buffer(x);
}

function zeros(n) {
  var b = typeof Buffer.alloc === 'function' ? Buffer.alloc(n) : new Buffer(n);

  b.fill(0);
  return b;
}

var tests = [],
  failed = 0;

function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

function ok(cond, msg) {
  if (!cond) throw new Error('assertion failed: ' + msg);
}

function eq(a, b, msg) {
  if (a !== b)
    throw new Error(msg + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
}

function run(i) {
  if (i >= tests.length) {
    console.log(failed ? failed + ' FAILED' : 'all ' + tests.length + ' passed');
    process.exit(failed ? 1 : 0);
  }

  var t = tests[i],
    timer = setTimeout(function () {
      done(new Error('timed out'));
    }, 30000),
    finished = false;

  function done(err) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);

    if (err) {
      failed++;

      console.log(
        'FAIL ' +
          t.name +
          '\n     ' +
          (err.stack || err).toString().split('\n').slice(0, 3).join('\n     ')
      );
    } else console.log('ok   ' + t.name);

    closeAll().then(function () {
      setTimeout(function () {
        run(i + 1);
      }, 50);
    });
  }

  try {
    Promise.resolve(t.fn()).then(function () {
      done();
    }, done);
  } catch (e) {
    done(e);
  }
}

var open = [];

function session() {
  return new Promise(function (resolve, reject) {
    var events = [],
      first = true,
      s = { events: events, waiters: [] };

    s.sub = Service.call('session', { subscribe: true }, function (r) {
      if (first) {
        first = false;
        if (!r.returnValue) return reject(new Error(r.errorText));
        s.info = r;
        return resolve(s);
      }

      events.push(r);

      s.waiters = s.waiters.filter(function (w) {
        if (w.match(r)) {
          w.resolve(r);
          return false;
        }

        return true;
      });
    });

    open.push(s.sub);
  });
}

function nextEvent(s, type) {
  var have = s.events.filter(function (e) {
    return e.event === type;
  })[0];

  if (have) {
    s.events.splice(s.events.indexOf(have), 1);
    return Promise.resolve(have);
  }

  return new Promise(function (resolve) {
    s.waiters.push({
      match: function (e) {
        return e.event === type;
      },
      resolve: function (e) {
        s.events.splice(s.events.indexOf(e), 1);
        resolve(e);
      }
    });
  });
}

function call(method, payload) {
  return new Promise(function (resolve) {
    Service.call(method, payload, resolve);
  });
}

function closeAll() {
  open.forEach(function (s) {
    s.cancel();
  });

  open = [];

  return new Promise(function (r) {
    setTimeout(r, 100);
  });
}

function code(s) {
  return s.info.phoneUrl.match(/:8899\/([a-z0-9]+)\/$/)[1];
}

function req(method, p, body, opts) {
  opts = opts || {};

  return new Promise(function (resolve, reject) {
    var lib = opts.tls ? https : http;

    var r = lib.request(
      {
        host: '127.0.0.1',
        port: opts.tls ? 8900 : 8899,
        path: p,
        method: method,
        agent: false,
        rejectUnauthorized: false,
        headers: opts.headers || {}
      },
      function (res) {
        var chunks = [];

        res.on('data', function (c) {
          chunks.push(c);
        });

        res.on('end', function () {
          var b = Buffer.concat(chunks).toString('utf8'),
            j = null;

          try {
            j = JSON.parse(b);
          } catch (e) {}

          resolve({ status: res.statusCode, headers: res.headers, body: b, json: j });
        });
      }
    );

    r.on('error', reject);
    if (body != null) r.write(body);
    r.end();
  });
}

function refused(port) {
  return new Promise(function (resolve) {
    var c = net.connect(port, '127.0.0.1');

    c.on('connect', function () {
      c.destroy();
      resolve(false);
    });

    c.on('error', function () {
      resolve(true);
    });
  });
}

function readImport(id) {
  var parts = [];

  function piece(off) {
    return call('importData', { id: id, offset: off }).then(function (r) {
      if (!r.returnValue) throw new Error(r.errorText);
      parts.push(r.data);
      return r.next == null ? JSON.parse(parts.join('')) : piece(r.next);
    });
  }

  return piece(0);
}

function makeZip(entries) {
  var locals = [],
    central = [],
    off = 0;

  entries.forEach(function (e) {
    var raw = bytes(e.data),
      data = e.deflate ? zlib.deflateRawSync(raw) : raw,
      name = bytes(e.name);

    var lh = zeros(30);

    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(e.usize != null ? e.usize : raw.length, 22);
    lh.writeUInt16LE(name.length, 26);

    var ch = zeros(46);

    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(e.usize != null ? e.usize : raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    locals.push(lh, name, data);
    central.push(ch, name);
    off += 30 + name.length + data.length;
  });

  var cd = Buffer.concat(central),
    end = zeros(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return Buffer.concat(locals.concat([cd, end]));
}

test('nothing listens until the app opens a session', function () {
  return Promise.all([refused(8899), refused(8900)]).then(function (r) {
    ok(r[0] && r[1], 'ports closed at start');
    eq(svc.activityManager.count(), 0, 'no keep-alive');
  });
});

test('session opens both ports with a random phone code and holds the service alive', function () {
  return session().then(function (s) {
    ok(
      /^http:\/\/[\d.]+:8899\/[a-z2-9]{8}\/$/.test(s.info.phoneUrl),
      'phone url ' + s.info.phoneUrl
    );

    ok(/^https:\/\/[\d.]+:8900\/callback$/.test(s.info.callback), 'callback url');
    eq(s.info.version, require('../service/package.json').version, 'version');
    eq(svc.activityManager.count(), 1, 'keep-alive held');

    return Promise.all([refused(8899), refused(8900)]).then(function (r) {
      ok(!r[0] && !r[1], 'ports open');
    });
  });
});

test('closing the last subscription stops the servers and lets the service end', function () {
  return session()
    .then(function (s) {
      s.sub.cancel();

      return new Promise(function (r) {
        setTimeout(r, 100);
      });
    })
    .then(function () {
      return Promise.all([refused(8899), refused(8900)]);
    })
    .then(function (r) {
      ok(r[0] && r[1], 'ports closed again');
      eq(svc.activityManager.count(), 0, 'keep-alive released');
    });
});

test('two holders share one session; it ends only when both let go', function () {
  var a, b;

  return session()
    .then(function (s) {
      a = s;
      return session();
    })
    .then(function (s) {
      b = s;
      eq(a.info.phoneUrl, b.info.phoneUrl, 'same code');
      a.sub.cancel();
      return refused(8899);
    })
    .then(function (r) {
      ok(!r, 'still open with one holder');
      b.sub.cancel();

      return new Promise(function (r) {
        setTimeout(r, 100);
      });
    })
    .then(function () {
      return refused(8899);
    })
    .then(function (r) {
      ok(r, 'closed after both');
    });
});

test('a new session gets a new code', function () {
  var first;

  return session()
    .then(function (s) {
      first = code(s);
      return closeAll();
    })
    .then(session)
    .then(function (s) {
      ok(code(s) !== first, 'code changed');
    });
});

test('without the code nothing is served, and there is no CORS header anywhere', function () {
  return session().then(function (s) {
    var c = code(s);

    return Promise.all([
      req('GET', '/'),
      req('GET', '/api/info'),
      req('GET', '/api/login/status'),
      req('POST', '/api/upload?name=a.csv', 'x'),
      req('POST', '/api/clientid', '{}'),
      req('GET', '/login'),
      req('GET', '/abcdefgh/'),
      req('OPTIONS', '/' + c + '/api/info'),
      req('GET', '/' + c + '/'),
      req('GET', '/' + c + '/api/info')
    ]).then(function (rs) {
      rs.slice(0, 7).forEach(function (r, i) {
        eq(r.status, 404, 'request ' + i);
      });

      eq(rs[8].status, 200, 'phone page with code');
      ok(/<title>TuneDeck<\/title>/.test(rs[8].body), 'phone html');
      eq(rs[9].json.callback, s.info.callback, 'info with code');

      rs.forEach(function (r, i) {
        ok(!r.headers['access-control-allow-origin'], 'no ACAO on ' + i);
      });

      eq(rs[8].headers['referrer-policy'], 'no-referrer', 'referrer policy');
    });
  });
});

test('the bare code redirects to the page', function () {
  return session().then(function (s) {
    return req('GET', '/' + code(s)).then(function (r) {
      eq(r.status, 302, 'status');
      eq(r.headers.location, '/' + code(s) + '/', 'location');
    });
  });
});

test('the phone page images are served, and nothing else from that folder', function () {
  return session().then(function (s) {
    var c = code(s);

    return Promise.all([
      req('GET', '/' + c + '/img/create.jpg'),
      req('GET', '/' + c + '/img/missing.jpg'),
      req('GET', '/' + c + '/img/../session.js'),
      req('GET', '/' + c + '/img/create.png')
    ]).then(function (rs) {
      eq(rs[0].status, 200, 'real image');
      eq(rs[0].headers['content-type'], 'image/jpeg', 'image type');
      eq(rs[1].status, 404, 'missing image');
      eq(rs[2].status, 404, 'path outside img');
      eq(rs[3].status, 404, 'other extension');
    });
  });
});

test('guessing ends the session after too many wrong paths (favicon does not count)', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;

      var chain = Promise.resolve();

      for (var i = 0; i < 5; i++)
        chain = chain.then(function () {
          return req('GET', '/favicon.ico');
        });

      for (var j = 0; j < 29; j++)
        (function (j) {
          chain = chain.then(function () {
            return req('GET', '/guess' + j + '/api/login/status');
          });
        })(j);

      return chain;
    })
    .then(function () {
      return refused(8899);
    })
    .then(function (r) {
      ok(!r, 'still open after 29 wrong + 5 favicon');
      return req('GET', '/guess-last/');
    })
    .then(function () {
      return nextEvent(s, 'closed');
    })
    .then(function (e) {
      ok(/Too many wrong addresses/.test(e.reason), 'reason: ' + e.reason);

      return new Promise(function (r) {
        setTimeout(r, 100);
      });
    })
    .then(function () {
      return Promise.all([refused(8899), refused(8900)]);
    })
    .then(function (r) {
      ok(r[0] && r[1], 'ports closed');
      eq(svc.activityManager.count(), 0, 'keep-alive released');
    });
});

test('login: status, Client ID from the phone, redirect, callback, one use only', function () {
  var s,
    c,
    url = 'https://accounts.spotify.com/authorize?client_id=x&state=S1';

  return session()
    .then(function (x) {
      s = x;
      c = code(s);
      return req('GET', '/' + c + '/api/login/status');
    })
    .then(function (r) {
      eq(r.json.pending, false, 'nothing pending yet');

      return req(
        'POST',
        '/' + c + '/api/clientid',
        JSON.stringify({ clientId: '0123456789abcdef0123456789ABCDEF' })
      );
    })
    .then(function (r) {
      eq(r.status, 409, 'Client ID refused without a login');
      return call('login', { url: null, state: 'S0', clientId: null });
    })
    .then(function (r) {
      ok(r.returnValue, 'login registered');
      return req('GET', '/' + c + '/api/login/status');
    })
    .then(function (r) {
      eq(r.json.pending, true, 'pending');
      eq(r.json.clientId, null, 'no key yet');
      return req('POST', '/' + c + '/api/clientid', JSON.stringify({ clientId: 'not-a-key' }));
    })
    .then(function (r) {
      eq(r.status, 400, 'bad key');

      return req(
        'POST',
        '/' + c + '/api/clientid',
        JSON.stringify({ clientId: '0123456789abcdef0123456789ABCDEF' })
      );
    })
    .then(function (r) {
      eq(r.status, 200, 'key accepted');
      return nextEvent(s, 'clientId');
    })
    .then(function (e) {
      eq(e.clientId, '0123456789abcdef0123456789abcdef', 'lower-cased key event');
      return call('login', { url: url, state: 'S1', clientId: e.clientId });
    })
    .then(function () {
      return req('GET', '/' + c + '/login');
    })
    .then(function (r) {
      eq(r.status, 302, 'login redirect');
      eq(r.headers.location, url, 'to Spotify');
      return req('GET', '/callback?state=WRONG&code=abc', null, { tls: true });
    })
    .then(function (r) {
      eq(r.status, 400, 'wrong state refused');
      return req('GET', '/callback?state=S1&code=THECODE', null, { tls: true });
    })
    .then(function (r) {
      eq(r.status, 200, 'callback ok');
      return nextEvent(s, 'login');
    })
    .then(function (e) {
      eq(e.code, 'THECODE', 'code relayed');
      eq(e.state, 'S1', 'state relayed');
      return req('GET', '/callback?state=S1&code=AGAIN', null, { tls: true });
    })
    .then(function (r) {
      eq(r.status, 400, 'replay refused');
    });
});

test('login urls that are not Spotify are never redirected to', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;
      return call('login', { url: 'https://evil.example/', state: 'S', clientId: null });
    })
    .then(function () {
      return req('GET', '/' + code(s) + '/login');
    })
    .then(function (r) {
      eq(r.status, 302, 'status');
      eq(r.headers.location, '/' + code(s) + '/', 'back to the phone page');
    });
});

test('a cancelled Spotify login is relayed as an error', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;
      return call('login', { url: null, state: 'S9', clientId: null });
    })
    .then(function () {
      return req('GET', '/callback?state=S9&error=access_denied', null, { tls: true });
    })
    .then(function () {
      return nextEvent(s, 'login');
    })
    .then(function (e) {
      eq(e.error, 'access_denied', 'error');
    });
});

test('the callback certificate is made for this session (no files)', function () {
  return session()
    .then(function () {
      return new Promise(function (resolve, reject) {
        var r = https.request(
          {
            host: '127.0.0.1',
            port: 8900,
            path: '/callback',
            agent: false,
            rejectUnauthorized: false
          },
          function (res) {
            var cert = res.socket.getPeerCertificate();

            eq(cert.subject.CN, 'TuneDeck TV', 'subject');
            res.resume();
            res.on('end', resolve);
          }
        );

        r.on('error', reject);
        r.end();
      });
    })
    .then(function () {
      var left = fs.readdirSync(path.join(__dirname, '..', 'service')).filter(function (f) {
        return /\.pem$|^data$/.test(f);
      });

      eq(left.length, 0, 'nothing written next to the service');
    });
});

test('CSV upload becomes an import event; the app reads it in pieces and marks it done', function () {
  var s,
    c,
    csv = 'Video ID,Time Added\n' + new Array(40000).join('abcdefghijk,2024-01-01\n');

  return session()
    .then(function (x) {
      s = x;
      c = code(s);

      return req(
        'POST',
        '/' + c + '/api/upload?name=' + encodeURIComponent('Takeout/playlists/Mix-videos.csv'),
        csv
      );
    })
    .then(function (r) {
      eq(r.status, 200, 'upload ok');
      eq(r.json.files, 1, 'one file');
      return nextEvent(s, 'import');
    })
    .then(function (e) {
      ok(e.size > 256 * 1024, 'big enough to come in several pieces');

      return readImport(e.id)
        .then(function (files) {
          eq(files['Mix-videos.csv'], csv, 'content intact');
          return call('importDone', { id: e.id });
        })
        .then(function () {
          return call('importData', { id: e.id, offset: 0 });
        });
    })
    .then(function (r) {
      eq(r.returnValue, false, 'gone after done');
    });
});

test('zip upload keeps only library files; deflated entries are read', function () {
  var s,
    lib = JSON.stringify({ tracks: [{ track: 'Song', artist: 'Artist', album: 'Album' }] });

  var zip = makeZip([
    { name: 'Spotify Account Data/YourLibrary.json', data: lib, deflate: true },
    { name: 'Spotify Account Data/Playlist1.json', data: '{"playlists":[]}' },
    {
      name: 'Spotify Account Data/StreamingHistory0.json',
      data: new Array(5000).join('x'),
      deflate: true
    },
    { name: 'Spotify Account Data/Userdata.json', data: '{"email":"private"}' }
  ]);

  return session()
    .then(function (x) {
      s = x;
      return req('POST', '/' + code(s) + '/api/upload?name=my_spotify_data.zip', zip);
    })
    .then(function (r) {
      eq(r.status, 200, 'upload ok ' + r.body);
      eq(r.json.files, 2, 'two library files');
      return nextEvent(s, 'import');
    })
    .then(function (e) {
      return readImport(e.id);
    })
    .then(function (files) {
      eq(
        Object.keys(files).sort().join(','),
        'Spotify Account Data/Playlist1.json,Spotify Account Data/YourLibrary.json',
        'only library files'
      );

      eq(files['Spotify Account Data/YourLibrary.json'], lib, 'inflated');
    });
});

test('uploads with nothing importable are refused', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;
      return req('POST', '/' + code(s) + '/api/upload?name=photo.jpg', 'xx');
    })
    .then(function (r) {
      eq(r.status, 400, 'status');
      ok(/No Spotify or YouTube/.test(r.json.error), r.json.error);
    })
    .then(function () {
      return req(
        'POST',
        '/' + code(s) + '/api/upload?name=broken.zip',
        'PK\u0003\u0004 not really'
      );
    })
    .then(function (r) {
      eq(r.status, 400, 'damaged zip');
    });
});

test('an upload declared over 32 MB is refused before it is read', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;

      return new Promise(function (resolve, reject) {
        var r = http.request(
          {
            host: '127.0.0.1',
            port: 8899,
            path: '/' + code(s) + '/api/upload?name=a.zip',
            method: 'POST',
            agent: false,
            headers: { 'Content-Length': String(200 * 1024 * 1024) }
          },
          function (res) {
            var b = '';

            res.on('data', function (d) {
              b += d;
            });

            res.on('end', function () {
              resolve({ status: res.statusCode, body: b });
              r.abort();
            });
          }
        );

        r.on('error', function () {});
        r.write(zeros(1024));
      });
    })
    .then(function (r) {
      eq(r.status, 413, 'refused');
      ok(/over 32 MB/.test(r.body), r.body);
    });
});

test('an upload that grows past 32 MB without saying so is cut off', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;

      return new Promise(function (resolve) {
        var r = http.request(
          {
            host: '127.0.0.1',
            port: 8899,
            path: '/' + code(s) + '/api/upload?name=a.csv',
            method: 'POST',
            agent: false,
            headers: { 'Transfer-Encoding': 'chunked' }
          },
          function (res) {
            var b = '';

            res.on('data', function (d) {
              b += d;
            });

            res.on('end', function () {
              resolve({ status: res.statusCode, body: b });
            });
          }
        );

        r.on('error', function (e) {
          setTimeout(function () {
            resolve({ cut: e.code });
          }, 200);
        });

        var chunk = zeros(1024 * 1024),
          sent = 0;

        (function more() {
          if (sent++ < 34) {
            r.write(chunk);
            setImmediate(more);
          } else r.end();
        })();
      });
    })
    .then(function (r) {
      ok(
        r.status === 413 || r.cut === 'EPIPE' || r.cut === 'ECONNRESET',
        'refused: ' + JSON.stringify(r)
      );

      eq(s.events.length, 0, 'nothing imported');
      return req('POST', '/' + code(s) + '/api/upload?name=b.csv', 'Video ID\nx\n');
    })
    .then(function (r) {
      eq(r.status, 200, 'the next upload still works');
    });
});

test('a zip bomb is stopped at the extracted-size cap', function () {
  var s,
    bomb = makeZip([
      { name: 'YourLibrary.json', data: zeros(40 * 1024 * 1024), deflate: true, usize: 100 }
    ]);

  ok(bomb.length < 1024 * 1024, 'small on the wire (' + bomb.length + ' bytes)');

  return session()
    .then(function (x) {
      s = x;
      return req('POST', '/' + code(s) + '/api/upload?name=a.zip', bomb);
    })
    .then(function (r) {
      eq(r.status, 413, 'status');
      ok(/too big/.test(r.json.error), r.json.error);
      eq(s.events.length, 0, 'no import');
    });
});

test('one upload at a time', function () {
  var s, first;

  return session()
    .then(function (x) {
      s = x;

      first = http.request({
        host: '127.0.0.1',
        port: 8899,
        path: '/' + code(s) + '/api/upload?name=a.csv',
        method: 'POST',
        agent: false,
        headers: { 'Transfer-Encoding': 'chunked' }
      });

      first.on('error', function () {});
      first.write('Video ID,Time Added\n');

      return new Promise(function (r) {
        setTimeout(r, 100);
      });
    })
    .then(function () {
      return req('POST', '/' + code(s) + '/api/upload?name=b.csv', 'Video ID\nx\n');
    })
    .then(function (r) {
      eq(r.status, 429, 'second refused while the first is read');

      return new Promise(function (resolve) {
        first.on('response', function (res) {
          res.resume();
          resolve(res.statusCode);
        });

        first.end('abc,2024\n');
      });
    })
    .then(function (st) {
      eq(st, 200, 'first finishes');
    });
});

test('an interrupted upload does not block the next one', function () {
  var s;

  return session()
    .then(function (x) {
      s = x;

      var r = http.request({
        host: '127.0.0.1',
        port: 8899,
        path: '/' + code(s) + '/api/upload?name=a.csv',
        method: 'POST',
        agent: false,
        headers: { 'Transfer-Encoding': 'chunked' }
      });

      r.on('error', function () {});
      r.write('Video ID\n');

      return new Promise(function (res) {
        setTimeout(function () {
          r.abort();
          setTimeout(res, 150);
        }, 100);
      });
    })
    .then(function () {
      return req('POST', '/' + code(s) + '/api/upload?name=b.csv', 'Video ID\nx\n');
    })
    .then(function (r) {
      eq(r.status, 200, 'next upload accepted ' + r.body);
    });
});

test('imports waiting for the app are capped, and dropped when the session ends', function () {
  var s, id;
  var big = 'Video ID\n' + new Array(Math.floor((9 * 1024 * 1024) / 12)).join('abcdefghijk\n');

  return session()
    .then(function (x) {
      s = x;
      return req('POST', '/' + code(s) + '/api/upload?name=one.csv', big);
    })
    .then(function (r) {
      eq(r.status, 200, 'first');
      return req('POST', '/' + code(s) + '/api/upload?name=two.csv', big);
    })
    .then(function (r) {
      eq(r.status, 413, 'second would pass the cap');
      return nextEvent(s, 'import');
    })
    .then(function (e) {
      id = e.id;
      return closeAll();
    })
    .then(session)
    .then(function () {
      return call('importData', { id: id, offset: 0 });
    })
    .then(function (r) {
      eq(r.returnValue, false, 'gone with the old session');
    });
});

test('a new holder is told about imports already waiting', function () {
  var a;

  return session()
    .then(function (x) {
      a = x;
      return req('POST', '/' + code(a) + '/api/upload?name=a.csv', 'Video ID\nx\n');
    })
    .then(function () {
      return nextEvent(a, 'import');
    })
    .then(function () {
      return session();
    })
    .then(function (b) {
      return nextEvent(b, 'import');
    })
    .then(function (e) {
      ok(!!e.id, 'replayed');
    });
});

test('a port already in use fails the session cleanly', function () {
  var blocker = net.createServer();

  return new Promise(function (r) {
    blocker.listen(8899, '0.0.0.0', r);
  })
    .then(function () {
      return session().then(
        function () {
          throw new Error('should have failed');
        },
        function (e) {
          ok(/Port 8899 on this TV is taken/.test(e.message), e.message);
        }
      );
    })
    .then(function () {
      blocker.close();
      eq(svc.activityManager.count(), 0, 'keep-alive released');
      return refused(8900);
    })
    .then(function (r) {
      ok(r, 'callback port not left open');
    });
});

test('session without subscribe is refused; other methods need a session', function () {
  return call('session', {})
    .then(function (r) {
      eq(r.returnValue, false, 'needs subscribe');
      return call('login', { url: null, state: 'x' });
    })
    .then(function (r) {
      eq(r.returnValue, false, 'login needs a session');
    });
});

function party() {
  return session().then(function (s) {
    return call('party', { on: true }).then(function (r) {
      s.party = r.url.match(/:8899\/([a-z0-9]+)\/$/)[1];
      return s;
    });
  });
}

// a second phone, seen by the tv as another address
function guestReq(from, method, p, body) {
  return new Promise(function (resolve, reject) {
    var r = http.request(
      {
        host: '127.0.0.1',
        port: 8899,
        path: p,
        method: method,
        agent: false,
        localAddress: from
      },
      function (res) {
        var text = '';

        res.on('data', function (c) {
          text += c;
        });

        res.on('end', function () {
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        });
      }
    );

    r.on('error', reject);
    if (body) r.write(JSON.stringify(body));
    r.end();
  });
}

test('the party code opens the party and nothing else', function () {
  return party().then(function (s) {
    var c = '/' + s.party;

    ok(s.party !== code(s), 'not the sign-in code');

    return Promise.all([
      req('GET', c + '/'),
      req('GET', c + '/api/state'),
      req('GET', c + '/api/info'),
      req('GET', c + '/api/login/status'),
      req('POST', c + '/api/clientid', '{}'),
      req('POST', c + '/api/upload?name=a.csv', 'x'),
      req('GET', c + '/login'),
      req('GET', c)
    ]).then(function (rs) {
      eq(rs[0].status, 200, 'page');
      ok(/TuneDeck party/.test(rs[0].body), 'party html');
      eq(rs[1].json.ready, false, 'no state yet');

      rs.slice(2, 7).forEach(function (r, i) {
        eq(r.status, 404, 'closed to guests ' + i);
      });

      eq(rs[7].headers.location, c + '/', 'bare code redirects');
    });
  });
});

test('a guest asks, the app answers, one at a time per guest', function () {
  return party().then(function (s) {
    var c = '/' + s.party,
      first = req('POST', c + '/api/search', JSON.stringify({ q: 'abba', name: ' Sam\u0007 ' }));

    return nextEvent(s, 'party').then(function (ev) {
      eq(ev.kind, 'search', 'kind');
      eq(ev.q, 'abba', 'query');
      eq(ev.name, 'Sam', 'name is cleaned');

      return req('POST', c + '/api/search', JSON.stringify({ q: 'x' }))
        .then(function (r) {
          eq(r.status, 429, 'second one waits its turn');
          return call('partyReply', { id: ev.id, status: 200, data: { songs: [] } });
        })
        .then(function () {
          return first;
        })
        .then(function (r) {
          eq(r.status, 200, 'answered');
          eq(JSON.stringify(r.json), '{"songs":[]}', 'data');
        });
    });
  });
});

test('guests see votes and their own songs, never addresses', function () {
  return party().then(function (s) {
    var song = {
      uri: 'u1',
      name: 'One',
      artist: 'A',
      cover: '',
      by: 'Sam',
      key: '127.0.0.1',
      voters: ['127.0.0.1', '10.9.8.7']
    };

    return call('partyState', { state: { limit: 3, now: null, next: null, list: [song] } })
      .then(function () {
        return Promise.all([
          guestReq('127.0.0.1', 'GET', '/' + s.party + '/api/state'),
          guestReq('127.0.0.2', 'GET', '/' + s.party + '/api/state')
        ]);
      })
      .then(function (rs) {
        var mine = rs[0].json.list[0],
          theirs = rs[1].json.list[0];

        eq(mine.votes, 2, 'votes');
        ok(mine.mine && mine.voted, 'own song');
        ok(!theirs.mine && !theirs.voted, 'someone else’s');
        ok(!/127\.0|10\.9/.test(JSON.stringify(rs[1].json)), 'no addresses');
      });
  });
});

test('ending the party answers waiting phones, and old phones do not close the session', function () {
  return party().then(function (s) {
    var c = '/' + s.party,
      waiting = req('POST', c + '/api/search', JSON.stringify({ q: 'abba' }));

    return nextEvent(s, 'party')
      .then(function () {
        return call('party', { on: false });
      })
      .then(function () {
        return waiting;
      })
      .then(function (r) {
        eq(r.status, 410, 'told it is over');

        var polls = [];

        for (var i = 0; i < 40; i++) polls.push(req('GET', c + '/api/state'));

        return Promise.all(polls);
      })
      .then(function (rs) {
        eq(rs[39].status, 410, 'still over');
        return req('GET', '/' + code(s) + '/api/info');
      })
      .then(function (r) {
        eq(r.status, 200, 'the session is still open');
        return call('party', { on: true });
      })
      .then(function (r) {
        ok(r.url.indexOf(s.party) < 0, 'the next party has a new code');
      });
  });
});

test('oversize and broken guest requests are refused', function () {
  return party().then(function (s) {
    var big = new Array(4000).join('x');

    return Promise.all([
      req('POST', '/' + s.party + '/api/add', big),
      req('POST', '/' + s.party + '/api/add', 'nope'),
      req('GET', '/' + s.party + '/api/add')
    ]).then(function (rs) {
      eq(rs[0].status, 413, 'too big');
      eq(rs[1].status, 400, 'not json');
      eq(rs[2].status, 404, 'wrong method');
    });
  });
});

test('the report code opens the report and nothing else, until it is closed', function () {
  var data = { info: [['TV model', 'OLED']], logs: ['one', 'two'] };

  return session().then(function (s) {
    return call('report', { report: data }).then(function (r) {
      var c = /:8899(\/[a-z2-9]{8})\/$/.exec(r.url)[1];

      ok(c !== '/' + code(s), 'not the sign-in code');

      return Promise.all([
        req('GET', c + '/'),
        req('GET', c + '/api/report'),
        req('GET', c + '/api/info'),
        req('POST', c + '/api/clientid', '{}'),
        req('GET', c + '/login'),
        req('GET', c)
      ])
        .then(function (rs) {
          eq(rs[0].status, 200, 'page');
          ok(/Report a bug/.test(rs[0].body), 'report html');
          eq(rs[1].body, JSON.stringify(data), 'the report');

          rs.slice(2, 5).forEach(function (x, i) {
            eq(x.status, 404, 'closed to the report code ' + i);
          });

          eq(rs[5].headers.location, c + '/', 'bare code redirects');
          return call('report', {});
        })
        .then(function () {
          return req('GET', c + '/api/report');
        })
        .then(function (x) {
          eq(x.status, 410, 'gone after closing');
        });
    });
  });
});

test('log lines go to /tmp/tunedeck-app.log', function () {
  var mark = 'test-line-' + Date.now();

  return call('log', { lines: mark }).then(function (r) {
    ok(r.returnValue, 'ok');
    ok(fs.readFileSync('/tmp/tunedeck-app.log', 'utf8').indexOf(mark) >= 0, 'written');
  });
});

console.log('node ' + process.version);
run(0);
