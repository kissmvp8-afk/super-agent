'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Push, encrypt, checkSubscription } = require('../src/push');

const unb64 = t => Buffer.from(t, 'base64url');

// RFC 8291 appendix A
const A = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

function decrypt(body, uaPrivate, auth) {
  const salt = body.subarray(0, 16), idlen = body[20], as = body.subarray(21, 21 + idlen), rest = body.subarray(21 + idlen);
  const ecdh = crypto.createECDH('prime256v1'); ecdh.setPrivateKey(uaPrivate);
  const ua = ecdh.getPublicKey();
  const hk = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hk(ecdh.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]), 32);
  const d = crypto.createDecipheriv('aes-128-gcm', hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  d.setAuthTag(rest.subarray(rest.length - 16));
  const out = Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]);
  assert.strictEqual(out[out.length - 1], 2);
  return out.subarray(0, -1).toString();
}

test('encrypt matches RFC 8291 appendix A', () => {
  const out = encrypt(A.plaintext, { p256dh: A.uaPublic, auth: A.auth }, { salt: unb64(A.salt), senderKeys: { privateKey: A.asPrivate } });
  assert.strictEqual(out.toString('base64url'), A.body);
});

function phoneKeys() {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { priv: ecdh.getPrivateKey(), auth, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } } };
}

test('checkSubscription only takes known push services', () => {
  const { sub } = phoneKeys();
  assert.ok(checkSubscription(sub));
  assert.ok(checkSubscription({ ...sub, endpoint: 'https://web.push.apple.com/QG' }));
  for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com.evil.example/x', 'https://u:p@fcm.googleapis.com/x', 'https://127.0.0.1/x'])
    assert.strictEqual(checkSubscription({ ...sub, endpoint }), null, endpoint);
  assert.strictEqual(checkSubscription({ ...sub, keys: { p256dh: 'AAAA', auth: sub.keys.auth } }), null);
  assert.strictEqual(checkSubscription(null), null);
});

test('notify sends an encrypted message signed by this computer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-'));
  const calls = [];
  let status = 201;
  const push = new Push({ dir, send: async (url, options, body) => { calls.push({ url, options, body }); return status; }, now: () => 1e12 });
  const { priv, auth, sub } = phoneKeys();
  assert.strictEqual(await push.notify(sub, { title: '等你确认', body: '大纲写好了', url: '/#open=a:b', tag: 'a:b' }), 'sent');
  const { url, options, body } = calls[0];
  assert.strictEqual(url, sub.endpoint);
  assert.strictEqual(options.headers['Content-Encoding'], 'aes128gcm');
  assert.strictEqual(options.headers.Topic, 'ab');
  assert.deepStrictEqual(JSON.parse(decrypt(body, priv, auth)), { title: '等你确认', body: '大纲写好了', url: '/#open=a:b', tag: 'a:b' });
  // VAPID: signed with the key the page subscribed with
  const [, t, k] = options.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.strictEqual(k, push.publicKey);
  const [h, c, s] = t.split('.');
  const claims = JSON.parse(unb64(c));
  assert.strictEqual(claims.aud, 'https://fcm.googleapis.com');
  assert.strictEqual(claims.exp, 1e9 + 12 * 3600);
  const raw = unb64(push.publicKey);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + c), { key: pub, dsaEncoding: 'ieee-p1363' }, unb64(s)));
  // the key pair is kept
  assert.strictEqual(new Push({ dir }).publicKey, push.publicKey);
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(dir, 'push.json')).mode & 0o777, 0o600);
  status = 410; assert.strictEqual(await push.notify(sub, { title: 'x' }), 'gone');
  status = 500; assert.strictEqual(await push.notify(sub, { title: 'x' }), 'failed');
  assert.strictEqual(await push.notify({ endpoint: 'https://evil.example/' }, { title: 'x' }), 'gone');
  assert.strictEqual(calls.length, 3);
});
