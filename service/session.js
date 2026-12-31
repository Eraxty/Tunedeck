// es5 only, services run on node 0.12
'use strict';

var http = require('http'),
  https = require('https'),
  fs = require('fs'),
  os = require('os'),
  zlib = require('zlib'),
  url = require('url'),
  path = require('path'),
  crypto = require('crypto'),
  Cert = require('./cert'),
  Party = require('./party').Party;

var PHONE_PORT = 8899,
  CALLBACK_PORT = 8900;

var MAX_UPLOAD = 32 * 1024 * 1024;
var MAX_EXTRACTED = 16 * 1024 * 1024;
var MAX_BAD = 30;
var CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

function lanIp() {
  var ifs = os.networkInterfaces(),
    best = null;

  Object.keys(ifs).forEach(function (n) {
    ifs[n].forEach(function (a) {
      if (a.family === 'IPv4' && !a.internal && !best) best = a.address;
    });
  });

  return best || '127.0.0.1';
}

function randomCode(n) {
  var b = crypto.randomBytes(n * 2),
    s = '';

  for (var i = 0; i < b.length && s.length < n; i++)
    if (b[i] < 248) s += CODE_CHARS[b[i] % CODE_CHARS.length];

  return s.length === n ? s : randomCode(n);
}

var HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

function send(res, code, body, type) {
  var h = { 'Content-Type': type || 'application/json' };

  for (var k in HEADERS) h[k] = HEADERS[k];
  res.writeHead(code, h);
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function redirect(res, to) {
  var h = { Location: to };

  for (var k in HEADERS) h[k] = HEADERS[k];
  res.writeHead(302, h);
  res.end();
}

function page(title, body) {
  return (
    '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>TuneDeck</title>' +
    '<body style="font-family:sans-serif;background:#121212;color:#fff;padding:24px"><h2>' +
    title +
    '</h2><p>' +
    body +
    '</p>'
  );
}

function readBody(req, max, cb) {
  var declared = Number(req.headers['content-length'] || 0),
    chunks = [],
    size = 0,
    done = false;

  function finish(err, buf) {
    if (done) return;
    done = true;
    cb(err, buf);
  }

  if (declared > max) {
    finish(tooBig(max));
    req.resume();
    return;
  }

  req.on('data', function (c) {
    if (done) return;
    size += c.length;

    if (size > max) {
      chunks = [];
      finish(tooBig(max));
      req.resume();
      return;
    }

    chunks.push(c);
  });

  req.on('end', function () {
    finish(null, Buffer.concat(chunks));
  });

  req.on('error', function (e) {
    finish(e);
  });

  req.on('close', function () {
    chunks = [];
    finish(new Error('The upload was interrupted'));
  });
}

function tooBig(max) {
  var e = new Error(
    'That file is over ' +
      Math.round(max / 1048576) +
      ' MB. Upload just the library files from it ' +
      '(YourLibrary.json and Playlist*.json, or the playlist CSVs).'
  );

  e.status = 413;
  return e;
}

function tooMuch() {
  var e = new Error('The library files in that upload are too big to import');

  e.status = 413;
  return e;
}

// don't close zlib mid-write, it crashes node 0.12
function inflateCapped(data, cap, cb) {
  var inf = zlib.createInflateRaw(),
    out = [],
    n = 0,
    done = false,
    pos = 0,
    STEP = 4096;

  function finish(err, buf) {
    if (done) return;
    done = true;
    out = null;
    cb(err, buf);
  }

  inf.on('data', function (c) {
    if (done) return;
    n += c.length;

    if (n > cap) finish(tooMuch());
    else out.push(c);
  });

  inf.on('end', function () {
    if (!done) finish(null, Buffer.concat(out));
  });

  inf.on('error', function () {
    finish(new Error('That zip file is damaged'));
  });

  (function feed() {
    if (done) return;
    if (pos >= data.length) return inf.end();

    var piece = data.slice(pos, pos + STEP);

    pos += STEP;
    inf.write(piece, feed);
  })();
}

function unzip(buf, want, cap, cb) {
  var entries = [];

  try {
    var eocd = -1;

    for (var i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }

    if (eocd < 0) throw new Error('Not a zip file');

    var count = buf.readUInt16LE(eocd + 10),
      p = buf.readUInt32LE(eocd + 16);

    for (var k = 0; k < count; k++) {
      if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;

      var method = buf.readUInt16LE(p + 10),
        csize = buf.readUInt32LE(p + 20),
        usize = buf.readUInt32LE(p + 24);

      var nlen = buf.readUInt16LE(p + 28),
        elen = buf.readUInt16LE(p + 30),
        clen = buf.readUInt16LE(p + 32);

      var off = buf.readUInt32LE(p + 42),
        name = buf.toString('utf8', p + 46, p + 46 + nlen);

      p += 46 + nlen + elen + clen;
      if (!want(name) || (method !== 0 && method !== 8)) continue;
      if (off + 30 > buf.length) throw new Error('That zip file is damaged');

      var start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);

      if (start + csize > buf.length) throw new Error('That zip file is damaged');

      entries.push({
        name: name,
        method: method,
        usize: usize,
        data: buf.slice(start, start + csize)
      });
    }
  } catch (e) {
    return cb(e.name === 'RangeError' ? new Error('That zip file is damaged') : e);
  }

  var out = {},
    total = 0;

  (function next(i) {
    if (i >= entries.length) return cb(null, out);

    var e = entries[i];

    if (total + e.usize > cap) return cb(tooMuch());

    function keep(data) {
      total += data.length;
      if (total > cap) return cb(tooMuch());
      out[e.name] = data.toString('utf8').replace(/^﻿/, '');
      next(i + 1);
    }

    if (e.method === 0) return keep(e.data);

    inflateCapped(e.data, cap - total, function (err, data) {
      if (err) return cb(err);
      keep(data);
    });
  })(0);
}

var fileCache = {};

function readCached(file) {
  if (!(file in fileCache)) {
    try {
      fileCache[file] = fs.readFileSync(file);
    } catch (e) {
      fileCache[file] = null;
    }
  }

  return fileCache[file];
}

function wanted(name) {
  var b = path.basename(name);

  return /^YourLibrary\.json$/i.test(b) || /^Playlist\d*\.json$/i.test(b) || /\.csv$/i.test(b);
}

function Session(opts) {
  this.opts = opts;
  this.code = randomCode(8);
  this.ip = opts.ip || lanIp();
  this.login = null;
  this.imports = {};
  this.importBytes = 0;
  this.uploading = false;
  this.bad = 0;
  this.servers = [];
  this.closed = false;
  this.party = null;
  this.report = null;
  this.ended = {};
}

Session.prototype.info = function () {
  return {
    phoneUrl: 'http://' + this.ip + ':' + PHONE_PORT + '/' + this.code + '/',
    callback: 'https://' + this.ip + ':' + CALLBACK_PORT + '/callback'
  };
};

Session.prototype.start = function (cb) {
  var self = this,
    left = 2,
    failed = false,
    tls;

  function up(err) {
    if (failed) return;

    if (err) {
      failed = true;
      self.stop();

      return cb(
        err.code === 'EADDRINUSE'
          ? new Error(
              'Port ' +
                err.port +
                ' on this TV is taken by another program. Restart the TV and try again.'
            )
          : err
      );
    }

    if (--left === 0) cb(null);
  }

  function listen(server, port) {
    self.servers.push(server);

    server.once('error', function (e) {
      e.port = port;
      up(e);
    });

    server.listen(port, '0.0.0.0', function () {
      up(null);
    });
  }

  try {
    tls = Cert.make(this.ip);
  } catch (e) {
    return cb(new Error('Couldn’t make the sign-in certificate: ' + e.message));
  }

  listen(
    http.createServer(function (req, res) {
      self.phone(req, res);
    }),
    PHONE_PORT
  );

  listen(
    https.createServer({ key: tls.key, cert: tls.cert }, function (req, res) {
      self.callback(req, res);
    }),
    CALLBACK_PORT
  );
};

// guests get their own code, it opens the party and nothing else
Session.prototype.startParty = function () {
  var self = this;

  if (!this.party)
    this.party = new Party(
      randomCode(8),
      function (ev) {
        self.emit(ev);
      },
      send
    );

  return 'http://' + this.ip + ':' + PHONE_PORT + '/' + this.party.code + '/';
};

Session.prototype.endParty = function () {
  if (!this.party) return;

  this.ended[this.party.code] = 'The party is over. Scan the new code on the TV.';
  this.party.end();
  this.party = null;
};

Session.prototype.guest = function (req, res, p) {
  var party = this.party,
    guest = req.connection.remoteAddress || '';

  if (p === '' && req.method === 'GET')
    return send(res, 200, readCached(this.opts.partyHtml), 'text/html; charset=utf-8');

  if (p === 'api/state' && req.method === 'GET') return send(res, 200, party.view(guest));

  var kind = /^api\/(search|add|vote|remove)$/.exec(p);

  if (!kind || req.method !== 'POST') return send(res, 404, { error: 'not found' });

  readBody(req, 2048, function (err, buf) {
    var body = null;

    if (err) return send(res, err.status || 400, { error: 'That was too long' });

    try {
      body = JSON.parse(buf.toString('utf8'));
    } catch (e) {}

    if (!body || typeof body !== 'object') return send(res, 400, { error: 'Bad request' });

    party.ask(res, guest, kind[1], body);
  });
};

// the report has its own code too, so it shows the report and nothing else
Session.prototype.startReport = function (data) {
  this.endReport();
  this.report = { code: randomCode(8), data: data };

  return 'http://' + this.ip + ':' + PHONE_PORT + '/' + this.report.code + '/';
};

Session.prototype.endReport = function () {
  if (!this.report) return;

  this.ended[this.report.code] = 'This report was closed on the TV. Open Report a bug again.';
  this.report = null;
};

Session.prototype.reportPage = function (req, res, p) {
  if (p === '' && req.method === 'GET')
    return send(res, 200, readCached(this.opts.reportHtml), 'text/html; charset=utf-8');

  if (p === 'api/report' && req.method === 'GET') return send(res, 200, this.report.data);

  send(res, 404, { error: 'not found' });
};

Session.prototype.stop = function () {
  this.endParty();
  this.endReport();
  this.closed = true;

  this.servers.forEach(function (s) {
    try {
      s.close();
    } catch (e) {}
  });

  this.servers = [];
  this.imports = {};
  this.importBytes = 0;
  this.login = null;
};

Session.prototype.emit = function (ev) {
  if (!this.closed) this.opts.onEvent(ev);
};

Session.prototype.wrong = function (req, res) {
  var p = url.parse(req.url).pathname;

  send(res, 404, 'Not found. Scan the code on the TV again.', 'text/plain; charset=utf-8');
  if (/^\/(favicon\.ico|apple-touch-icon[\w-]*\.png|robots\.txt)$/.test(p)) return;

  if (++this.bad >= MAX_BAD)
    this.emit({
      event: 'closed',
      reason:
        'Too many wrong addresses were tried on your network, so the phone connection was closed. Start again from the TV.'
    });
};

Session.prototype.phone = function (req, res) {
  var u = url.parse(req.url, true),
    prefix = '/' + this.code;

  var first = u.pathname.split('/')[1];

  // phones left open after a party keep asking, that is not someone guessing codes
  if (this.ended.hasOwnProperty(first))
    return send(res, 410, this.ended[first], 'text/plain; charset=utf-8');

  if (this.report && first === this.report.code) {
    if (u.pathname === '/' + first) return redirect(res, '/' + first + '/');
    return this.reportPage(req, res, u.pathname.slice(first.length + 2));
  }

  if (this.party && first === this.party.code) {
    if (u.pathname === '/' + first) return redirect(res, '/' + first + '/');
    return this.guest(req, res, u.pathname.slice(first.length + 2));
  }

  if (u.pathname === prefix) return redirect(res, prefix + '/');
  if (u.pathname.indexOf(prefix + '/') !== 0) return this.wrong(req, res);

  var p = u.pathname.slice(prefix.length + 1),
    self = this;

  if (p === '' && req.method === 'GET') {
    this.emit({ event: 'phone', step: 'opened' });
    return send(res, 200, readCached(this.opts.phoneHtml), 'text/html; charset=utf-8');
  }

  if (/^img\/[a-z]+\.jpg$/.test(p) && req.method === 'GET') {
    var img = readCached(path.join(path.dirname(this.opts.phoneHtml), p));

    if (!img) return send(res, 404, { error: 'not found' });

    return send(res, 200, img, 'image/jpeg');
  }

  if (p === 'api/info') return send(res, 200, { callback: this.info().callback });

  if (p === 'api/login/status') {
    var l = this.login,
      cb = this.info().callback;

    return send(res, 200, {
      pending: !!l,
      clientId: l ? l.clientId || null : null,
      callback: cb,
      oldCallback: l && l.oldCallback && l.oldCallback !== cb ? l.oldCallback : null
    });
  }

  if (p === 'api/clientid' && req.method === 'POST') {
    return readBody(req, 4096, function (err, buf) {
      var id = '';

      try {
        id = String(JSON.parse(buf.toString('utf8')).clientId || '').trim();
      } catch (e) {}

      if (!/^[0-9a-f]{32}$/i.test(id))
        return send(res, 400, {
          error: 'That doesn’t look like a Client ID. It is 32 letters and numbers.'
        });

      if (!self.login)
        return send(res, 409, { error: 'Open “Sign in with Spotify” on the TV first.' });

      self.emit({ event: 'clientId', clientId: id.toLowerCase() });
      send(res, 200, { ok: true });
    });
  }

  if (p === 'api/upload' && req.method === 'POST')
    return this.upload(req, res, String(u.query.name || 'upload'));

  if (p === 'login' && req.method === 'GET') {
    if (!this.login)
      return send(
        res,
        200,
        page(
          'Nothing to sign in yet',
          'On the TV, open <b>Settings</b> and choose <b>Sign in with Spotify</b> first.'
        ),
        'text/html; charset=utf-8'
      );

    if (this.login.url) this.emit({ event: 'phone', step: 'spotify' });
    return redirect(res, this.login.url || prefix + '/');
  }

  send(res, 404, { error: 'not found' });
};

Session.prototype.upload = function (req, res, name) {
  var self = this;

  if (this.uploading) {
    req.resume();
    return send(res, 429, { error: 'Another upload is still being read. Try again in a moment.' });
  }

  var waiting = this.importBytes;

  if (waiting >= MAX_EXTRACTED) {
    req.resume();

    return send(res, 429, {
      error: 'The TV is still importing your last upload. Try again in a moment.'
    });
  }

  this.uploading = true;

  readBody(req, MAX_UPLOAD, function (err, buf) {
    function fail(e) {
      self.uploading = false;
      send(res, e.status || 400, { error: e.message });
    }

    if (err) return fail(err);

    function queue(files) {
      self.uploading = false;

      if (self.closed)
        return send(res, 410, { error: 'The TV closed the connection. Scan the code again.' });

      var names = Object.keys(files);

      if (!names.length)
        return send(res, 400, {
          error: 'No Spotify or YouTube library files found in that upload'
        });

      var json = JSON.stringify(files);

      if (waiting + json.length > MAX_EXTRACTED)
        return send(res, 413, { error: tooMuch().message });

      var item = {
        id: String(Date.now()) + randomCode(4),
        from: name,
        json: json,
        size: json.length
      };

      self.imports[item.id] = item;
      self.importBytes += item.size;
      self.emit({ event: 'import', id: item.id, from: name, files: names.length, size: item.size });
      send(res, 200, { ok: true, files: names.length });
    }

    if (/\.zip$/i.test(name) || (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50)) {
      return unzip(buf, wanted, MAX_EXTRACTED - waiting, function (e, files) {
        buf = null;
        if (e) return fail(e);
        queue(files);
      });
    }

    var files = {};

    if (wanted(name)) {
      if (buf.length > MAX_EXTRACTED - waiting) return fail(tooMuch());
      files[path.basename(name)] = buf.toString('utf8').replace(/^﻿/, '');
    }

    queue(files);
  });
};

Session.prototype.callback = function (req, res) {
  var u = url.parse(req.url, true);

  if (u.pathname !== '/callback') return send(res, 404, 'not found', 'text/plain');

  var expect = this.login && this.login.state;

  if (!expect || u.query.state !== expect)
    return send(
      res,
      400,
      page('Login expired', 'Start again from the TV.'),
      'text/html; charset=utf-8'
    );

  this.login.state = null;

  if (u.query.error) {
    this.emit({ event: 'login', error: String(u.query.error) });

    return send(
      res,
      200,
      page('Spotify login cancelled', 'You can close this page.'),
      'text/html; charset=utf-8'
    );
  }

  this.emit({ event: 'login', code: String(u.query.code || ''), state: expect });

  send(
    res,
    200,
    page('Connected ✓', 'Spotify is linked. Look at the TV, you can close this page.'),
    'text/html; charset=utf-8'
  );
};

Session.prototype.setLogin = function (l) {
  this.login = {
    url:
      typeof l.url === 'string' && /^https:\/\/accounts\.spotify\.com\//.test(l.url) ? l.url : null,
    state: typeof l.state === 'string' ? l.state : null,
    clientId: typeof l.clientId === 'string' ? l.clientId : null,
    oldCallback:
      typeof l.oldCallback === 'string' && /^https:\/\/[\w.:-]+\/callback$/.test(l.oldCallback)
        ? l.oldCallback
        : null
  };
};

var PIECE = 256 * 1024;

Session.prototype.importPiece = function (id, offset) {
  var it = this.imports.hasOwnProperty(id) ? this.imports[id] : null;

  if (!it) return null;
  offset = Math.max(0, offset | 0);

  var end = Math.min(it.json.length, offset + PIECE);

  return {
    data: it.json.slice(offset, end),
    next: end < it.json.length ? end : null,
    total: it.json.length
  };
};

Session.prototype.importDone = function (id) {
  if (!this.imports.hasOwnProperty(id)) return;

  this.importBytes -= this.imports[id].size;
  delete this.imports[id];
};

Session.prototype.pending = function () {
  var imports = this.imports;

  return Object.keys(imports).map(function (id) {
    var i = imports[id];

    return { event: 'import', id: i.id, from: i.from, size: i.size };
  });
};

module.exports = {
  Session: Session,
  unzip: unzip,
  wanted: wanted,
  MAX_UPLOAD: MAX_UPLOAD,
  MAX_EXTRACTED: MAX_EXTRACTED,
  MAX_BAD: MAX_BAD
};
