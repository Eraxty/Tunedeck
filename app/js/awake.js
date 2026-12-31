// keeps the tv's screensaver away while music plays
var Awake = (function () {
  var POWER = 'luna://com.webos.service.tvpower/power/';

  // the tv never frees a name until it restarts, so every launch needs a new one
  var CLIENT = 'com.ice.tunedeck.' + Date.now().toString(36);

  var bridge = null;
  var replies = [];
  var held = 0;

  function parse(msg) {
    try {
      return JSON.parse(msg);
    } catch (e) {
      return {};
    }
  }

  function playing() {
    var s = Playback.state;

    return !!(s.track && !s.paused);
  }

  function answer(timestamp) {
    var keep = playing();
    var b = new PalmServiceBridge();

    replies.push(b);

    b.onservicecallback = function (msg) {
      replies.splice(replies.indexOf(b), 1);

      var j = parse(msg);

      if (j.returnValue === false) Log.add('screensaver reply fail', j.errorText || '');
    };

    b.call(
      POWER + 'responseScreenSaverRequest',
      JSON.stringify({ clientName: CLIENT, ack: !keep, timestamp: timestamp })
    );

    if (keep) {
      held++;
      if (held === 1) Log.add('screensaver held off');
    }
  }

  function start() {
    if (bridge || typeof PalmServiceBridge === 'undefined') return;

    bridge = new PalmServiceBridge();

    bridge.onservicecallback = function (msg) {
      var j = parse(msg);

      if (j.returnValue === false) {
        Log.add('screensaver watch fail', j.errorText || '');
        return;
      }

      if (j.timestamp != null) answer(j.timestamp);
    };

    bridge.call(
      POWER + 'registerScreenSaverRequest',
      JSON.stringify({ subscribe: true, clientName: CLIENT })
    );
  }

  return { start: start };
})();
