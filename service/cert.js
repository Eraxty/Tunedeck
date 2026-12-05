// A throwaway self-signed certificate for the Spotify callback (Spotify only redirects to HTTPS). Made in
// memory for each sign-in session from a fresh P-256 key, with nothing but Node's own crypto: no openssl
// binary, no files. ES5 only (webOS 4 runs services on Node 0.12).
'use strict';
var crypto = require('crypto');

function bytes(x) { return typeof Buffer.alloc === 'function' ? Buffer.from(x) : new Buffer(x); }

// --- just enough DER ---
function len(n) {
  if (n < 128) return bytes([n]);
  var out = [];
  while (n > 0) { out.unshift(n & 255); n = n >>> 8; }
  return bytes([0x80 | out.length].concat(out));
}
function tlv(tag, body) { return Buffer.concat([bytes([tag]), len(body.length), body]); }
function seq() { return tlv(0x30, Buffer.concat([].slice.call(arguments))); }
function set(x) { return tlv(0x31, x); }
function int(buf) { if (buf[0] & 0x80) buf = Buffer.concat([bytes([0]), buf]); return tlv(0x02, buf); }
function bits(buf) { return tlv(0x03, Buffer.concat([bytes([0]), buf])); }
function octets(buf) { return tlv(0x04, buf); }
function utf8(s) { return tlv(0x0c, bytes(s)); }
function ctx(n, body) { return tlv(0xa0 + n, body); }
function oid(s) {
  var p = s.split('.').map(Number), out = [40 * p[0] + p[1]];
  p.slice(2).forEach(function (v) {
    var b = [v & 127]; v = Math.floor(v / 128);
    while (v > 0) { b.unshift(128 | (v & 127)); v = Math.floor(v / 128); }
    out = out.concat(b);
  });
  return tlv(0x06, bytes(out));
}
function utcTime(d) {
  function two(n) { return ('0' + n).slice(-2); }
  return tlv(0x17, bytes(two(d.getUTCFullYear() % 100) + two(d.getUTCMonth() + 1) + two(d.getUTCDate()) +
    two(d.getUTCHours()) + two(d.getUTCMinutes()) + two(d.getUTCSeconds()) + 'Z'));
}
function pem(label, der) {
  return '-----BEGIN ' + label + '-----\n' + der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '') + '\n-----END ' + label + '-----\n';
}

var P256 = '1.2.840.10045.3.1.7', EC_KEY = '1.2.840.10045.2.1', ECDSA_SHA256 = '1.2.840.10045.4.3.2';

// Returns { key, cert } as PEM strings. ip (optional) goes in subjectAltName.
function make(ip) {
  var ec = crypto.createECDH('prime256v1');
  ec.generateKeys();
  var priv = ec.getPrivateKey(), pub = ec.getPublicKey();
  if (priv.length < 32) priv = Buffer.concat([bytes(new Array(32 - priv.length + 1).join('\0')), priv]);
  var key = pem('EC PRIVATE KEY', seq(int(bytes([1])), octets(priv), ctx(0, oid(P256)), ctx(1, bits(pub))));

  var name = seq(set(seq(oid('2.5.4.3'), utf8('TuneDeck TV'))));
  var now = Date.now();
  var exts = [seq(oid('2.5.29.19'), octets(seq()))]; // basicConstraints: not a CA
  if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    exts.push(seq(oid('2.5.29.17'), octets(seq(tlv(0x87, bytes(ip.split('.').map(Number)))))));
  }
  var serial = crypto.randomBytes(16); serial[0] &= 0x7f; serial[0] |= 0x01;
  var tbs = seq(
    ctx(0, int(bytes([2]))),
    int(serial),
    seq(oid(ECDSA_SHA256)),
    name,
    seq(utcTime(new Date(now - 86400000)), utcTime(new Date(now + 30 * 86400000))),
    name,
    seq(seq(oid(EC_KEY), oid(P256)), bits(pub)),
    ctx(3, seq.apply(null, exts))
  );
  var sig = crypto.createSign('sha256').update(tbs).sign(key);
  return { key: key, cert: pem('CERTIFICATE', seq(tbs, seq(oid(ECDSA_SHA256)), bits(sig))) };
}

module.exports = { make: make };
