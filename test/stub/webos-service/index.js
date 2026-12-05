// Stand-in for webOS's webos-service module, for tests: methods are called directly instead of over luna.
// Mimics what the service relies on: subscriptions (respond many times, cancel when the caller goes away) and
// the keep-alive activity. ES5 so it runs on Node 0.12 like the TV.
'use strict';
var tokens = 0;

function ActivityManager() { this.active = {}; this.n = 0; }
ActivityManager.prototype.create = function (label, cb) { var a = { id: ++this.n, label: label }; this.active[a.id] = a; if (cb) cb(a); };
ActivityManager.prototype.complete = function (a, cb) { delete this.active[a.id]; if (cb) cb(a); };
ActivityManager.prototype.count = function () { return Object.keys(this.active).length; };

function Service(name) {
  this.name = name; this.methods = {}; this.activityManager = new ActivityManager();
  Service.instance = this;
}
Service.prototype.register = function (name, request, cancel) { this.methods[name] = { request: request, cancel: cancel }; };

// Test API: Service.call(method, payload, onResponse) -> { cancel() }
Service.call = function (method, payload, onResponse) {
  var svc = Service.instance, m = svc.methods[method];
  if (!m) throw new Error('no method ' + method);
  var live = true, msg = {
    payload: payload || {}, isSubscription: !!(payload && payload.subscribe), uniqueToken: 't' + (++tokens),
    respond: function (o) { if (live) onResponse(JSON.parse(JSON.stringify(o))); }
  };
  m.request(msg);
  return { cancel: function () { if (!live) return; live = false; if (msg.isSubscription && m.cancel) m.cancel(msg); } };
};

module.exports = Service;
