var Helper = (function () {
  var SVC = 'luna://com.ice.tunedeck.service/';
  var calls = [];
  var sub = null;

  function parse(msg) {
    try {
      return JSON.parse(msg);
    } catch (e) {
      return {};
    }
  }

  function noBridge() {
    return new Error('Phone sign-in and imports work on the TV only');
  }

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      if (typeof PalmServiceBridge === 'undefined') return reject(noBridge());

      var b = new PalmServiceBridge();

      calls.push(b);

      b.onservicecallback = function (msg) {
        calls.splice(calls.indexOf(b), 1);

        var j = parse(msg);

        if (j.returnValue) resolve(j);
        else reject(new Error(j.errorText || 'TuneDeck’s service didn’t answer'));
      };

      b.call(SVC + method, JSON.stringify(params || {}));
    });
  }

  function dispatch(j) {
    if (!sub) return;

    Object.keys(sub.holders).forEach(function (k) {
      try {
        sub.holders[k](j);
      } catch (e) {
        Log.add('helper event', k, e.message);
      }
    });
  }

  function drop(reason) {
    var s = sub;

    sub = null;
    if (!s) return;

    try {
      s.bridge.cancel();
    } catch (e) {}

    Object.keys(s.holders).forEach(function (k) {
      try {
        s.holders[k]({ event: 'closed', reason: reason });
      } catch (e) {}
    });
  }

  function open(holder, onEvent) {
    if (sub) {
      sub.holders[holder] = onEvent;
      return sub.ready;
    }

    if (typeof PalmServiceBridge === 'undefined') return Promise.reject(noBridge());

    var s = (sub = { bridge: new PalmServiceBridge(), holders: {}, info: null });

    s.holders[holder] = onEvent;

    s.ready = new Promise(function (resolve, reject) {
      s.bridge.onservicecallback = function (msg) {
        if (sub !== s) return;

        var j = parse(msg);

        if (!j.returnValue) {
          var err = new Error(
            'Couldn’t open the phone connection: ' +
              (j.errorText || 'TuneDeck’s service didn’t start')
          );

          Log.add('helper session failed', j.errorText);

          if (!s.info) {
            sub = null;
            return reject(err);
          }

          return drop(err.message);
        }

        if (j.event === 'ready') {
          s.info = { phoneUrl: j.phoneUrl, callback: j.callback };
          Log.add('helper session', j.version);
          Log.flush();
          return resolve(s.info);
        }

        if (j.event === 'closed') {
          sub = null;

          return Object.keys(s.holders).forEach(function (k) {
            try {
              s.holders[k](j);
            } catch (e) {}
          });
        }

        dispatch(j);
      };

      s.bridge.call(SVC + 'session', JSON.stringify({ subscribe: true }));
    });

    return s.ready;
  }

  function close(holder) {
    if (!sub || !sub.holders[holder]) return;
    delete sub.holders[holder];

    if (!Object.keys(sub.holders).length) {
      var s = sub;

      sub = null;

      try {
        s.bridge.cancel();
      } catch (e) {}
    }
  }

  function active() {
    return !!(sub && sub.info);
  }

  function removeOldHelper() {
    if (Store.gget('oldHelperChecked', false)) return;

    var upgraded = Store.gget('profiles', null) !== null;

    Store.gset('oldHelperChecked', true);
    if (!upgraded || typeof PalmServiceBridge === 'undefined') return;

    var cmd =
      'rm -f /var/lib/webosbrew/init.d/tunedeck; pkill -f "/com.ice.tunedeck/helpe[r]/"; rm -rf /var/lib/webosbrew/tunedeck; echo ok';

    var b = new PalmServiceBridge();

    calls.push(b);

    b.onservicecallback = function (msg) {
      calls.splice(calls.indexOf(b), 1);

      var j = parse(msg);

      Log.add('old helper removal', j.returnValue ? 'done' : j.errorText || 'not possible');
    };

    b.call('luna://org.webosbrew.hbchannel.service/exec', JSON.stringify({ command: cmd }));
  }

  return { open: open, close: close, call: call, active: active, removeOldHelper: removeOldHelper };
})();
