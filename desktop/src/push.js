'use strict';
const { writeStateJson } = require('./state-json');
// Notifications on the phone when something waits for the user (docs/mobile.md, 2026-11-26): the standard Web Push of the phone's
// browser, sent from this computer with nothing in between of ours. The phone's browser gives the page a "subscription" (an address
// at its maker's push service and two keys); this computer encrypts each message for that phone alone (RFC 8291, aes128gcm) and
// signs who sent it (VAPID, RFC 8292) with a key pair of its own, kept in the app's data folder. Only the push services of the phone
// makers are ever called (SERVICES), so a phone cannot make this computer post anywhere else.
//
// Needs the https address (在外面也能用): a browser offers push only to a page served over https, and an iPhone only once the
// page is added to the home screen (iOS 16.4 and later).
const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');

// Apple, Google (Chrome on Android), Mozilla, Microsoft
const SERVICES = [/^([a-z0-9-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^([a-z0-9-]+\.)*notify\.windows\.com$/];
const b64 = buf => Buffer.from(buf).toString('base64url');
const unb64 = text => Buffer.from(String(text), 'base64url');

// A subscription as the browser gives it, checked: an https endpoint at a known push service, and keys of the right size.
function checkSubscription(sub) {
  if (!sub || typeof sub !== 'object' || typeof sub.endpoint !== 'string' || sub.endpoint.length > 1000) return null;
  let url;
  try { url = new URL(sub.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !SERVICES.some(re => re.test(url.hostname))) return null;
  const keys = sub.keys || {};
  if (typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return null;
  const p256dh = unb64(keys.p256dh), auth = unb64(keys.auth);
  if (p256dh.length !== 65 || p256dh[0] !== 4 || auth.length !== 16) return null;
  return { endpoint: url.href, keys: { p256dh: b64(p256dh), auth: b64(auth) } };
}

// RFC 8291: the message encrypted for one subscription. salt and senderKeys are for tests (RFC 8291 appendix A).
function encrypt(payload, { p256dh, auth }, { salt = crypto.randomBytes(16), senderKeys = null } = {}) {
  const ua = unb64(p256dh);
  const secret = unb64(auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (senderKeys) ecdh.setPrivateKey(unb64(senderKeys.privateKey)); else ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(ua);
  const hkdf = (ikm, salt2, info, length) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt2, info, length));
  const ikm = hkdf(shared, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(4096, 16);
  head[20] = as.length;
  return Buffer.concat([head, as, body]);
}

class Push {
  // dir: the app's data folder (push.json there holds this computer's key pair); send: (url, options, body) => Promise<status>
  // (tests pass a fake; the real one posts over https)
  constructor({ dir, send = post, now = () => Date.now() } = {}) {
    this.file = path.join(dir, 'push.json');
    this.send = send;
    this.now = now;
    this.keys = this._keys();
  }

  _keys() {
    try {
      const k = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (k && typeof k.publicKey === 'string' && typeof k.privateJwk === 'object') return k;
    } catch { /* first time */ }
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const k = { publicKey: b64(Buffer.concat([Buffer.from([4]), unb64(jwk.x), unb64(jwk.y)])), privateJwk: privateKey.export({ format: 'jwk' }) };
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, k);
    return k;
  }

  // what the page passes to the browser when it subscribes (applicationServerKey)
  get publicKey() { return this.keys.publicKey; }

  // RFC 8292: who sends, signed, valid for 12 hours, for one push service
  _vapid(endpoint) {
    const head = b64(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(this.now() / 1000) + 12 * 3600, sub: 'mailto:push@super-agent.invalid' }));
    const key = crypto.createPrivateKey({ key: this.keys.privateJwk, format: 'jwk' });
    const signature = crypto.sign('sha256', Buffer.from(head + '.' + claims), { key, dsaEncoding: 'ieee-p1363' });
    return 'vapid t=' + head + '.' + claims + '.' + b64(signature) + ', k=' + this.keys.publicKey;
  }

  // Send one message ({ title, body, url, tag }) to one subscription. Answers 'sent', 'gone' (the phone turned notifications off
  // or the subscription expired: forget it) or 'failed'.
  async notify(subscription, message) {
    const sub = checkSubscription(subscription);
    if (!sub) return 'gone';
    const body = encrypt(JSON.stringify(message).slice(0, 3000), sub.keys);
    try {
      const status = await this.send(sub.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Encoding': 'aes128gcm', 'Content-Length': body.length,
          TTL: '86400', Urgency: 'normal', Topic: String(message.tag || 'super-agent').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'super-agent',
          Authorization: this._vapid(sub.endpoint) },
      }, body);
      if (status === 404 || status === 410) return 'gone';
      return status >= 200 && status < 300 ? 'sent' : 'failed';
    } catch {
      return 'failed';
    }
  }
}

function post(url, options, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { ...options, timeout: 15000 }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

module.exports = { Push, encrypt, checkSubscription, SERVICES };
