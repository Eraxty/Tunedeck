'use strict';

var Service = require('webos-service'),
  fs = require('fs'),
  path = require('path'),
  Session = require('./session').Session;

var pkg = require('./package.json');
var service = new Service(pkg.name);
var MAX_SESSION = 30 * 60 * 1000;
var MAX_PARTY = 12 * 60 * 60 * 1000;

var session = null,
  starting = [],
  subs = {},
  subCount = 0,
  keepAlive = null,
  timer = null;

function reply(m, o) {
  o.returnValue = true;
  m.respond(o);
}

function refuse(m, text) {
  m.respond({ returnValue: false, errorText: text });
}

function broadcast(ev) {
  Object.keys(subs).forEach(function (k) {
    var o = { subscribed: true };

    for (var f in ev) o[f] = ev[f];

    try {
      reply(subs[k], o);
    } catch (e) {}
  });
}

function hold() {
  if (!keepAlive)
    service.activityManager.create('tunedeck-session', function (a) {
      keepAlive = a;
    });
}

function release() {
  if (keepAlive) {
    var a = keepAlive;

    keepAlive = null;
    service.activityManager.complete(a, function () {});
  }
}

function endSession(reason) {
  clearTimeout(timer);
  timer = null;

  if (session) {
    session.stop();
    session = null;
  }

  var left = subs;

  subs = {};
  subCount = 0;

  Object.keys(left).forEach(function (k) {
    try {
      left[k].respond({
        returnValue: true,
        subscribed: false,
        event: 'closed',
        reason: reason || ''
      });
    } catch (e) {}
  });

  release();
}

function expire() {
  if (session && session.party && Date.now() - session.party.at < MAX_PARTY) {
    timer = setTimeout(expire, MAX_SESSION);
    return;
  }

  endSession(
    'The phone connection was open for a long time and has been closed. Start again from the TV.'
  );
}

function ensureSession(cb) {
  if (session) return cb(null, session);
  starting.push(cb);
  if (starting.length > 1) return;
  hold();

  var s = new Session({
    phoneHtml: path.join(__dirname, 'phone.html'),
    partyHtml: path.join(__dirname, 'party.html'),
    reportHtml: path.join(__dirname, 'report.html'),
    onEvent: function (ev) {
      if (ev.event === 'closed') return endSession(ev.reason);
      broadcast(ev);
    }
  });

  s.start(function (err) {
    var waiting = starting;

    starting = [];

    if (err) {
      if (!subCount) release();

      return waiting.forEach(function (f) {
        f(err);
      });
    }

    session = s;

    timer = setTimeout(expire, MAX_SESSION);

    waiting.forEach(function (f) {
      f(null, s);
    });
  });
}

service.register(
  'session',
  function (m) {
    if (!m.isSubscription) return refuse(m, 'Call with subscribe: true');

    ensureSession(function (err, s) {
      if (err) return refuse(m, err.message);
      if (!subs.hasOwnProperty(m.uniqueToken)) subCount++;
      subs[m.uniqueToken] = m;

      var info = s.info();

      reply(m, {
        subscribed: true,
        event: 'ready',
        phoneUrl: info.phoneUrl,
        callback: info.callback,
        version: pkg.version
      });

      s.pending().forEach(function (ev) {
        ev.subscribed = true;
        reply(m, ev);
      });
    });
  },
  function (m) {
    if (subs.hasOwnProperty(m.uniqueToken)) {
      delete subs[m.uniqueToken];
      subCount--;
    }

    if (!subCount) endSession('');
  }
);

service.register('login', function (m) {
  if (!session) return refuse(m, 'No phone session is open');
  session.setLogin(m.payload || {});
  reply(m, {});
});

service.register('party', function (m) {
  if (!session) return refuse(m, 'No phone session is open');

  if ((m.payload || {}).on) return reply(m, { url: session.startParty() });

  session.endParty();
  reply(m, {});
});

service.register('partyState', function (m) {
  if (session && session.party) session.party.state = (m.payload || {}).state || null;
  reply(m, {});
});

service.register('partyReply', function (m) {
  var p = m.payload || {};

  if (session && session.party) session.party.answer(String(p.id), p.status || 200, p.data || {});
  reply(m, {});
});

service.register('report', function (m) {
  if (!session) return refuse(m, 'No phone session is open');

  var report = (m.payload || {}).report;

  if (report) return reply(m, { url: session.startReport(report) });

  session.endReport();
  reply(m, {});
});

service.register('importData', function (m) {
  var p = m.payload || {},
    piece = session && session.importPiece(String(p.id), p.offset);

  if (!piece) return refuse(m, 'That import is gone. Upload it again from your phone.');
  reply(m, piece);
});

service.register('importDone', function (m) {
  if (session) session.importDone(String((m.payload || {}).id));
  reply(m, {});
});

service.register('log', function (m) {
  try {
    var f = '/tmp/tunedeck-app.log',
      lines = String((m.payload || {}).lines || '').slice(0, 16000);

    if (fs.existsSync(f) && fs.statSync(f).size > 512 * 1024) fs.renameSync(f, f + '.1');
    fs.appendFileSync(f, lines + '\n');
  } catch (e) {}

  reply(m, {});
});
