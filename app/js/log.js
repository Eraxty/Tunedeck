// Diagnostics: errors and playback events go to the console (ares-inspect) and, while a phone sign-in or import
// is open, to /tmp/tunedeck-app.log through TuneDeck's service. Lines wait in memory (last 200) until then, so
// logging never starts the service by itself. Nothing leaves the TV.
var Log = (function () {
  var q = [], busy = false;
  function flush() {
    if (busy || !q.length || typeof Helper === 'undefined' || !Helper.active()) return;
    busy = true;
    var lines = q.splice(0, 40).join('\n');
    Helper.call('log', { lines: lines }).then(function () { busy = false; flush(); }, function () { busy = false; });
  }
  function add() {
    var parts = [].slice.call(arguments).map(function (a) { try { return typeof a === 'string' ? a : JSON.stringify(a); } catch (e) { return String(a); } });
    var line = new Date().toISOString() + ' ' + parts.join(' ');
    try { console.log('[tunedeck] ' + line); } catch (e) {}
    q.push(line.slice(0, 4000)); if (q.length > 200) q.shift();
    setTimeout(flush, 300);
  }
  window.addEventListener('error', function (e) { add('ERROR', e.message, (e.filename || '').split('/').pop() + ':' + e.lineno); });
  window.addEventListener('unhandledrejection', function (e) { add('REJECTION', e.reason && (e.reason.message || String(e.reason))); });
  add('start', navigator.userAgent);
  return { add: add, flush: flush };
})();
