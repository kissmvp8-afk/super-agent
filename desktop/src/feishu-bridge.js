'use strict';
// Adapt the existing lark-cli channel to the desktop's live, single-use ChatAsk prompts.
// Only the CLI owns credentials. No inbound HTTP server and no persistent answer queue.
const { randomInt } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { RED, LEARNABLE, remoteAllowed } = require('./permits');

const TTL = 10 * 60 * 1000;
function validOwner(value) { return typeof value === 'string' && /^ou_[a-zA-Z0-9_-]{3,100}$/.test(value); }

function createBridge({ owner, ask, now = Date.now }) {
  if (!validOwner(owner)) throw new Error('请填写飞书 Open ID');
  const controller = new AbortController();
  const cards = new Map();
  let wake, timer;
  const signal = controller.signal;
  function sync(items) {
    if (signal.aborted) return;
    const pending = new Set(items.map(item => item.id));
    for (const [id, entry] of cards) {
      if (pending.has(entry.askId) && now() < entry.expires) continue;
      if (entry.closed) {
        if (!pending.has(entry.askId) && !entry.dirty && !entry.sending) cards.delete(id);
        continue;
      }
      entry.closed = true;
      entry.card = { ...entry.card, state: 'closed', options: [], result: '请以电脑上的最新状态为准。', version: 2 };
      entry.dirty = Boolean(entry.card.ref || entry.sending);
    }
    for (const item of items) {
      if ([...cards.values()].some(e => e.askId === item.id)) continue;
      if (item.at + TTL <= now()) continue;
      const allowed = item.level !== 'red' && !item.share && remoteAllowed(item.category);
      if (!allowed && item.level !== 'red') continue;
      // Never forward the dialog detail, file list, secrets or AI-supplied markup.
      const id = randomInt(1, 2 ** 47);
      if (cards.has(id)) continue;
      const card = { id, ref: null, version: 1, kind: 'decision', state: 'open', choice: null, answer: null,
        title: allowed ? 'Super Agent · 单次审批' : 'Super Agent · 仅电脑确认',
        text: allowed ? LEARNABLE[item.category] + '。' + (item.summary || '') + ' 本次选择十分钟内有效。'
          : (RED[item.category] || '高风险操作') + '。请在电脑核对详情。',
        options: allowed ? [...item.buttons] : [], recommend: item.cancelId };
      cards.set(id, { card, askId: item.id, expires: item.at + TTL, allowed, dirty: true, attempts: 0 });
    }
    wake?.();
  }
  const hub = {
    async nextCard() {
      while (!signal.aborted) {
        sync(ask.list());
        for (const entry of cards.values()) {
          if (!entry.dirty || entry.sending || entry.retryAt > now()) continue;
          entry.sending = true;
          return { card: entry.card };
        }
        await new Promise(resolve => {
          wake = () => { clearTimeout(timer); wake = null; resolve(); };
          timer = setTimeout(wake, 5000);
          timer.unref?.();
        });
      }
      return { card: null };
    },
    async delivered(id, version, ref) {
      const e = cards.get(id);
      if (!e || signal.aborted) return;
      if (typeof ref !== 'string' || !ref.trim() || (e.card.ref && ref !== e.card.ref)) return hub.failed(id, version);
      e.card = { ...e.card, ref };
      e.sending = false;
      e.dirty = e.card.version !== version;
      e.attempts = 0;
    },
    async failed(id) {
      const e = cards.get(id);
      if (!e) return;
      e.sending = false;
      e.dirty = ++e.attempts < 3 && (!e.closed || Boolean(e.card.ref));
      e.retryAt = now() + 10000;
    },
    async answer(id, body) {
      const e = cards.get(id);
      if (signal.aborted || !e?.allowed || e.closed || !e.card.ref || now() >= e.expires ||
          body?.ref !== e.card.ref || body.by !== owner || body.text !== undefined ||
          !Number.isInteger(body.choice) || body.choice < 0 || body.choice >= e.card.options.length)
        return { changed: false };
      try {
        const changed = ask.answer(e.askId, body.choice, 'feishu');
        sync(ask.list());
        return { changed };
      } catch { return { changed: false }; }
    },
  };
  return { hub, sync, signal, stop() { controller.abort(); wake?.(); cards.clear(); },
    async run(file) {
      const channel = await import(pathToFileURL(file).href);
      if (!signal.aborted) await channel.default({ hub, options: { user: owner }, signal, log: () => {} });
    } };
}
module.exports = { createBridge, validOwner, TTL };
