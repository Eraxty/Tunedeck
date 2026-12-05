// Talks to TuneDeck's own webOS service (com.ice.tunedeck.service, shipped in the same package). The service
// serves the phone page and the Spotify callback only while something here holds a session open: the Spotify
// sign-in dialog, or the import card in Settings. When the last holder lets go, the service shuts its web
// servers and webOS ends it. It needs no root and starts nothing at boot.
var Helper = (function () {
  var SVC = 'luna://com.ice.tunedeck.service/';
  var calls = [];   // bridges must stay referenced until they answer
  var sub = null;   // { bridge, ready (promise of info), info, holders: { name: onEvent } }

  function parse(msg) { try { return JSON.parse(msg); } catch (e) { return {}; } }
  function noBridge() { return new Error('Phone sign-in and imports work on the TV only'); }

  // One request, one answer.
  function call(method, params) {
    return new Promise(function (resolve, reject) {
      if (typeof PalmServiceBridge === 'undefined') return reject(noBridge());
      var b = new PalmServiceBridge();
      calls.push(b);
      b.onservicecallback = function (msg) {
        calls.splice(calls.indexOf(b), 1);
        var j = parse(msg);
        if (j.returnValue) resolve(j); else reject(new Error(j.errorText || 'TuneDeck’s service didn’t answer'));
      };
      b.call(SVC + method, JSON.stringify(params || {}));
    });
  }

  function dispatch(j) {
    if (!sub) return;
    Object.keys(sub.holders).forEach(function (k) { try { sub.holders[k](j); } catch (e) { Log.add('helper event', k, e.message); } });
  }
  function drop(reason) {
    var s = sub; sub = null;
    if (!s) return;
    try { s.bridge.cancel(); } catch (e) {}
    Object.keys(s.holders).forEach(function (k) { try { s.holders[k]({ event: 'closed', reason: reason }); } catch (e) {} });
  }

  // Opens (or joins) the phone session for holder. Resolves with { phoneUrl, callback }; onEvent gets the
  // service's events ({ event: 'import' | 'clientId' | 'login' | 'closed', ... }).
  function open(holder, onEvent) {
    if (sub) { sub.holders[holder] = onEvent; return sub.ready; }
    if (typeof PalmServiceBridge === 'undefined') return Promise.reject(noBridge());
    var s = sub = { bridge: new PalmServiceBridge(), holders: {}, info: null };
    s.holders[holder] = onEvent;
    s.ready = new Promise(function (resolve, reject) {
      s.bridge.onservicecallback = function (msg) {
        if (sub !== s) return;
        var j = parse(msg);
        if (!j.returnValue) {
          var err = new Error('Couldn’t open the phone connection: ' + (j.errorText || 'TuneDeck’s service didn’t start'));
          Log.add('helper session failed', j.errorText);
          if (!s.info) { sub = null; return reject(err); }
          return drop(err.message);
        }
        if (j.event === 'ready') { s.info = { phoneUrl: j.phoneUrl, callback: j.callback }; Log.add('helper session', j.version); Log.flush(); return resolve(s.info); }
        if (j.event === 'closed') { sub = null; return Object.keys(s.holders).forEach(function (k) { try { s.holders[k](j); } catch (e) {} }); }
        dispatch(j);
      };
      s.bridge.call(SVC + 'session', JSON.stringify({ subscribe: true }));
    });
    return s.ready;
  }

  // The holder is done; the session ends when nobody else holds it.
  function close(holder) {
    if (!sub || !sub.holders[holder]) return;
    delete sub.holders[holder];
    if (!Object.keys(sub.holders).length) { var s = sub; sub = null; try { s.bridge.cancel(); } catch (e) {} }
  }

  function active() { return !!(sub && sub.info); }

  // Versions before 0.6 set up a helper that ran as root, started at boot and kept files in
  // /var/lib/webosbrew/tunedeck. On a TV that had one (it has TuneDeck profiles from before) it is removed
  // once, through the Homebrew Channel if that is there. New installs never call it.
  function removeOldHelper() {
    if (Store.gget('oldHelperChecked', false)) return;
    var upgraded = Store.gget('profiles', null) !== null;
    Store.gset('oldHelperChecked', true);
    if (!upgraded || typeof PalmServiceBridge === 'undefined') return;
    // "helpe[r]" so the pattern can't match the shell running this very command.
    var cmd = 'rm -f /var/lib/webosbrew/init.d/tunedeck; pkill -f "/com.ice.tunedeck/helpe[r]/"; rm -rf /var/lib/webosbrew/tunedeck; echo ok';
    var b = new PalmServiceBridge();
    calls.push(b);
    b.onservicecallback = function (msg) { calls.splice(calls.indexOf(b), 1); var j = parse(msg); Log.add('old helper removal', j.returnValue ? 'done' : (j.errorText || 'not possible')); };
    b.call('luna://org.webosbrew.hbchannel.service/exec', JSON.stringify({ command: cmd }));
  }

  return { open: open, close: close, call: call, active: active, removeOldHelper: removeOldHelper };
})();
