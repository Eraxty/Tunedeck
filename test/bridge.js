// Runs TuneDeck's service (with the webos-service stand-in) behind a small web server, so the app can be
// tried in a desktop browser against the real service:
//   http://127.0.0.1:9999/app/index.html   the app
//   /luna?uri=luna://...&payload={...}     a luna call as Server-Sent Events (one event per answer); closing
//                                          the stream cancels a subscription, as closing a webOS app does
//   /hbchannel                             Homebrew Channel exec calls the app made (JSON list)
// The page needs a PalmServiceBridge that uses /luna: see PALM_SHIM in app-test.js.
//   NODE_PATH=test/stub node test/bridge.js
'use strict';
var http = require('http'), fs = require('fs'), path = require('path'), url = require('url');
var Service = require('webos-service');
require('../service/service.js');

var APP = path.join(__dirname, '..', 'app'), PORT = Number(process.env.BRIDGE_PORT || 9999);
var TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' };
var hbCalls = [];

http.createServer(function (req, res) {
  var u = url.parse(req.url, true);
  if (u.pathname === '/luna') {
    var uri = String(u.query.uri || ''), payload = {};
    try { payload = JSON.parse(u.query.payload || '{}'); } catch (e) {}
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    function out(o) { res.write('data: ' + JSON.stringify(o) + '\n\n'); }
    var m = uri.match(/^luna:\/\/com\.ice\.tunedeck\.service\/(\w+)$/);
    if (uri === 'luna://org.webosbrew.hbchannel.service/exec') {
      hbCalls.push(payload.command);
      return out({ returnValue: false, errorText: 'no Homebrew Channel in the test bridge' });
    }
    if (!m) return out({ returnValue: false, errorText: 'Unknown service: ' + uri });
    var call;
    try { call = Service.call(m[1], payload, out); } catch (e) { return out({ returnValue: false, errorText: e.message }); }
    req.on('close', function () { call.cancel(); });
    return;
  }
  if (u.pathname === '/hbchannel') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(hbCalls)); }
  if (u.pathname.indexOf('/app/') === 0) {
    var f = path.join(APP, path.normalize(decodeURIComponent(u.pathname.slice(5))).replace(/^(\.\.[\/\\])+/, ''));
    return fs.readFile(f, function (err, data) {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); res.end(data);
    });
  }
  res.writeHead(404); res.end();
}).listen(PORT, '127.0.0.1', function () { console.log('bridge on http://127.0.0.1:' + PORT + '/app/index.html'); });
