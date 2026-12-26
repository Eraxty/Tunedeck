// es5 only, services run on node 0.12
'use strict';

var MAX_ASKS = 20;
var ASK_TIMEOUT = 15000;
var NAME_LENGTH = 20;

// one party: guests ask, the app on the tv answers
function Party(code, emit, reply) {
  this.code = code;
  this.at = Date.now();
  this.emit = emit;
  this.reply = reply;
  this.state = null;
  this.asks = {};
  this.lastId = 0;
}

function cleanName(name) {
  var plain = String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_LENGTH)
    .trim();

  return plain || 'Guest';
}

// guests are told apart by their address, but never shown anyone else's
function songFor(song, guest) {
  if (!song) return null;

  var voters = song.voters || [];

  return {
    uri: song.uri,
    name: song.name,
    artist: song.artist,
    cover: song.cover,
    by: song.by,
    votes: voters.length,
    voted: voters.indexOf(guest) >= 0,
    mine: song.key === guest
  };
}

Party.prototype.view = function (guest) {
  var s = this.state;

  if (!s) return { ready: false, list: [] };

  return {
    ready: true,
    limit: s.limit,
    now: songFor(s.now, guest),
    next: songFor(s.next, guest),
    list: (s.list || []).map(function (song) {
      return songFor(song, guest);
    })
  };
};

Party.prototype.ask = function (res, guest, kind, body) {
  var asks = this.asks,
    ids = Object.keys(asks),
    self = this;

  var busy = ids.some(function (id) {
    return asks[id].guest === guest;
  });

  if (busy || ids.length >= MAX_ASKS)
    return this.reply(res, 429, { error: 'One moment, the TV is still busy.' });

  var id = String(++this.lastId);

  asks[id] = {
    guest: guest,
    res: res,
    timer: setTimeout(function () {
      self.answer(id, 504, { error: 'The TV didn’t answer. Try again.' });
    }, ASK_TIMEOUT)
  };

  this.emit({
    event: 'party',
    id: id,
    kind: kind,
    guest: guest,
    name: cleanName(body.name),
    q: String(body.q || '').slice(0, 100),
    uri: String(body.uri || '').slice(0, 200)
  });
};

Party.prototype.answer = function (id, status, data) {
  if (!this.asks.hasOwnProperty(id)) return;

  var ask = this.asks[id];

  clearTimeout(ask.timer);
  delete this.asks[id];
  this.reply(ask.res, status, data);
};

Party.prototype.end = function () {
  var self = this;

  Object.keys(this.asks).forEach(function (id) {
    self.answer(id, 410, { error: 'The party is over.' });
  });
};

module.exports = { Party: Party, cleanName: cleanName };
