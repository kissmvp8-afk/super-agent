'use strict';
// The way to share with the public library (Yu-Gong) without a GitHub account: the reviewed, desensitized item is signed with this
// computer's submission key and sent to the owner's inbox (relay/yugong-inbox), whose GitHub App opens the pull request in Yu-Gong.
// Yu-Gong's fixed check and the owner's review are the same as for any other share.
//
// The key is an Ed25519 key made on the first anonymous share and kept in a 0600 file in the app's data folder. It is not a
// secret anyone else needs: it only proves that later versions of an anonymous expert come from the same computer. The author
// id 「anon-<16 hex>」 is derived from its public half, and the inbox refuses an expert card whose author is not the sender's key.
//
// Nothing here runs until the inbox is deployed: INBOX_URL and BOT stay empty until then (or come from SUPER_AGENT_INBOX and
// SUPER_AGENT_INBOX_BOT for tests), and sharing then behaves exactly as before (GitHub's own program only).

const crypto = require('node:crypto');
const fs = require('node:fs');
const { writeStateJson } = require('./state-json');

const INBOX_URL = '';   // e.g. https://yugong-inbox.<name>.workers.dev, after relay/yugong-inbox/README.md
const BOT = '';         // the GitHub App's login, e.g. yugong-inbox[bot]
const ANON = /^anon-[0-9a-f]{16}$/;

class InboxError extends Error {}

function config(env = process.env) {
  const url = String(env.SUPER_AGENT_INBOX || INBOX_URL).replace(/\/+$/, '');
  const bot = String(env.SUPER_AGENT_INBOX_BOT || BOT);
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~/-]*)?$/.test(url) && !/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) return null;
  if (!/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\[bot\]$/i.test(bot)) return null;
  return { url, bot };
}

// The author id an anonymous expert carries: anon- and the first 16 hex digits of SHA-256 over the raw 32-byte public key.
function anonId(rawPublicKey) {
  return 'anon-' + crypto.createHash('sha256').update(rawPublicKey).digest('hex').slice(0, 16);
}
const isAnon = author => ANON.test(String(author || '').toLowerCase());

class Inbox {
  constructor(file, { fetch = globalThis.fetch, env = process.env, now = Date.now } = {}) {
    Object.assign(this, { file, fetch, env, now });
  }
  ready() { return Boolean(config(this.env)); }
  bot() { return config(this.env)?.bot || null; }
  key() {
    if (!this.cached) {
      let pem = null;
      try { pem = JSON.parse(fs.readFileSync(this.file, 'utf8')).privateKey; } catch { pem = null; }
      let privateKey;
      try { privateKey = pem && crypto.createPrivateKey(pem); } catch { privateKey = null; }
      if (!privateKey || privateKey.asymmetricKeyType !== 'ed25519') {
        // Only a missing file gets a new key: a damaged one is kept, so an anonymous expert's later versions are not lost silently.
        if (fs.existsSync(this.file)) throw new InboxError('本机投稿钥匙读不出来，请联系维护方');
        privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
        writeStateJson(this.file, { format: 1, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) });
      }
      const x = crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x;
      this.cached = { privateKey, x, author: anonId(Buffer.from(x, 'base64url')) };
    }
    return this.cached;
  }
  author() { return this.key().author; }
  async send(action, fields) {
    const where = config(this.env);
    if (!where) throw new InboxError('匿名投稿口还没开通，请先登录 GitHub 再分享');
    const { privateKey, x } = this.key();
    const payload = JSON.stringify({ action, at: this.now(), ...fields });
    const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
    let res, data;
    try {
      res = await this.fetch(where.url + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload, key: x, signature }), signal: AbortSignal.timeout(90000) });
      data = await res.json();
    } catch { throw new InboxError('匿名投稿口暂时连不上，请稍后再试'); }
    if (!res.ok) throw new InboxError(typeof data?.error === 'string' ? data.error.slice(0, 200) : '匿名投稿口暂时连不上，请稍后再试');
    return data;
  }
}

module.exports = { Inbox, InboxError, config, anonId, isAnon, ANON };
