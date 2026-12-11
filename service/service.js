// TuneDeck's JS service: serves the phone page and the Spotify callback while the TV app is signing in or
// waiting for an import. Runs as an ordinary (non-root) webOS service, started on demand by the app.
//
// The app subscribes to "session"; the web servers run for as long as at least one subscription is open, and
// stop when the last one is cancelled (the app closes the dialog, or is closed itself) or after MAX_SESSION.
// Then nothing holds the service and webOS ends it. Nothing starts at boot and nothing is written to disk.
//
//   session    {subscribe:true} -> {event:'ready', phoneUrl, callback, version}, then events:
//              {event:'clientId', clientId}  {event:'login', code, state | error}
//              {event:'import', id, from, size}  {event:'closed', reason}
//              {event:'phone', step: 'opened' | 'spotify'}   how far the phone has got
//   login      {url, state, clientId, oldCallback}  the login the phone page should start; oldCallback is the
//              Redirect URI this key last signed in with, so the phone can warn when the TV's address changed
//   importData {id, offset}            -> {data, next, total}: a piece of the import's JSON
//   importDone {id}
//   log        {lines}                 appends to /tmp/tunedeck-app.log (tmpfs, capped)
'use strict';
var Service = require('webos-service'), fs = require('fs'), path = require('path'), Session = require('./session').Session;
var pkg = require('./package.json');
var service = new Service(pkg.name);
var MAX_SESSION = 30 * 60 * 1000;

var session = null, starting = [], subs = {}, keepAlive = null, timer = null;

function reply(m, o) { o.returnValue = true; m.respond(o); }
function refuse(m, text) { m.respond({ returnValue: false, errorText: text }); }

function broadcast(ev) {
  Object.keys(subs).forEach(function (k) {
    var o = { subscribed: true }; for (var f in ev) o[f] = ev[f];
    try { reply(subs[k], o); } catch (e) {}
  });
}

function hold() {
  if (!keepAlive) service.activityManager.create('tunedeck-session', function (a) { keepAlive = a; });
}
function release() {
  if (keepAlive) { var a = keepAlive; keepAlive = null; service.activityManager.complete(a, function () {}); }
}

function endSession(reason) {
  clearTimeout(timer); timer = null;
  if (session) { session.stop(); session = null; }
  var left = subs; subs = {};
  Object.keys(left).forEach(function (k) {
    try { left[k].respond({ returnValue: true, subscribed: false, event: 'closed', reason: reason || '' }); } catch (e) {}
  });
  release();
}

// cb(err, session): one session is shared by everyone subscribed.
function ensureSession(cb) {
  if (session) return cb(null, session);
  starting.push(cb);
  if (starting.length > 1) return;
  hold();
  var s = new Session({ phoneHtml: path.join(__dirname, 'phone.html'), onEvent: function (ev) {
    if (ev.event === 'closed') return endSession(ev.reason);
    broadcast(ev);
  } });
  s.start(function (err) {
    var waiting = starting; starting = [];
    if (err) { if (!Object.keys(subs).length) release(); return waiting.forEach(function (f) { f(err); }); }
    session = s;
    timer = setTimeout(function () { endSession('The phone connection was open for 30 minutes and has been closed. Start again from the TV.'); }, MAX_SESSION);
    waiting.forEach(function (f) { f(null, s); });
  });
}

service.register('session', function (m) {
  if (!m.isSubscription) return refuse(m, 'Call with subscribe: true');
  ensureSession(function (err, s) {
    if (err) return refuse(m, err.message);
    subs[m.uniqueToken] = m;
    var info = s.info();
    reply(m, { subscribed: true, event: 'ready', phoneUrl: info.phoneUrl, callback: info.callback, version: pkg.version });
    s.pending().forEach(function (ev) { ev.subscribed = true; reply(m, ev); });
  });
}, function (m) {
  delete subs[m.uniqueToken];
  if (!Object.keys(subs).length) endSession('');
});

service.register('login', function (m) {
  if (!session) return refuse(m, 'No phone session is open');
  session.setLogin(m.payload || {});
  reply(m, {});
});

service.register('importData', function (m) {
  var p = m.payload || {}, piece = session && session.importPiece(String(p.id), p.offset);
  if (!piece) return refuse(m, 'That import is gone. Upload it again from your phone.');
  reply(m, piece);
});

service.register('importDone', function (m) {
  if (session) session.importDone(String((m.payload || {}).id));
  reply(m, {});
});

service.register('log', function (m) {
  try {
    var f = '/tmp/tunedeck-app.log', lines = String((m.payload || {}).lines || '').slice(0, 16000);
    if (fs.existsSync(f) && fs.statSync(f).size > 512 * 1024) fs.renameSync(f, f + '.1');
    fs.appendFileSync(f, lines + '\n');
  } catch (e) {}
  reply(m, {});
});
