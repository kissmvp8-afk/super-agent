'use strict';
// 待你处理一有就发（2026-12-04 用户：「现有的发卡片机制貌似是挤压的卡片一起发出来而不是一有卡片就发，这样会造成卡片过多的问题人在处理的时候会很晕」）。
// 以前卡片只在你问「有什么要我处理的」或总管回答里提到「等你处理」时才出来，那时把攒下的一次全列出来。现在每出现一件新的待你处理，
// 就在项目总管的对话里立刻发一张卡片（一件事一条消息），问的时候再列全部。
// 这里只管「哪些是新的」：record 记着每件已经发过卡片的事（id → 0 表示还在看板上，否则是它离开看板的时间），存在 project-store.js。
// 还在看板上的记成 0，所以没变化时 record 也不变，不会每次都写文件。
//   - 第一次看到一个项目（升级后、或新项目）：现有的都算发过了，不补发一大堆；
//   - 一件事离开看板超过 FORGET_MS 才忘掉，之后再出现（例如退回重做后又等你验收）算新的再发一次；短暂读不到不会重发。

const { cardFor } = require('./pending-cards');

const FORGET_MS = 10 * 60 * 1000;
const MAX_KEPT = 500;

const words = (value, max) => {
  const chars = Array.from(String(value ?? '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
};

/**
 * items: 这个项目在看板上的条目（attention.js districtView，已排好序）；rawItems: 需求列表；record: 上次存的（没有就是 null）。
 * 返回 { cards: 要立刻发的卡片（按看板顺序）, record: 要存回去的 }。
 */
function fresh(items, rawItems, record, now = Date.now()) {
  const list = (Array.isArray(items) ? items : []).filter(it => it && typeof it.id === 'string' && it.id);
  const before = record && typeof record === 'object' && record.ids && typeof record.ids === 'object' ? record.ids : null;
  const ids = {};
  for (const it of list) ids[it.id] = 0;
  if (!before) return { cards: [], record: { ids } };
  const byId = new Map((Array.isArray(rawItems) ? rawItems : []).map(r => [r.id, r]));
  const cards = list.filter(it => !Object.hasOwn(before, it.id))
    .map(it => cardFor(it, byId.get(it.request))).filter(c => c && c.options.length);
  for (const [id, gone] of Object.entries(before)) {
    if (Object.hasOwn(ids, id) || !Number.isFinite(gone)) continue;
    if (gone === 0) ids[id] = now;                       // just left the board
    else if (now - gone < FORGET_MS) ids[id] = gone;     // gone a while; forgotten after FORGET_MS
  }
  const entries = Object.entries(ids);
  if (entries.length <= MAX_KEPT) return { cards, record: { ids } };
  const rank = v => v === 0 ? Infinity : v;   // what is still on the board first, then what left most recently
  return { cards, record: { ids: Object.fromEntries(entries.sort((a, b) => (rank(b[1]) - rank(a[1])) || 0).slice(0, MAX_KEPT)) } };
}

// 卡片上面那一句；手机只看得到字，所以事情和推荐也写进去。
function textFor(card) {
  const rec = Number.isInteger(card.recommended) ? card.options[card.recommended] : null;
  return '新来一件事等你处理：' + words(card.question, 60) + (rec ? '（推荐：' + rec.label + '）' : '（这件要你判断）');
}

// 存进 project-store 前清一遍。
function cleanRecord(record) {
  if (!record || typeof record !== 'object' || !record.ids || typeof record.ids !== 'object') return null;
  const ids = {};
  for (const [id, at] of Object.entries(record.ids).slice(0, MAX_KEPT)) {
    if (typeof id === 'string' && id.length <= 200 && Number.isFinite(at)) ids[id] = at;
  }
  return { ids };
}

module.exports = { fresh, textFor, cleanRecord, FORGET_MS };
