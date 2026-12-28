'use strict';
// 流程统计（2026-12-28，用户：「是不是给 AI 套的枷锁太多了」，改造方案第 1 步）：一条需求里，格式、时长、轮数这些限制各拦下几次，另外问了用户几次。
// 只记数，不改任何流程。大部分数从工作账本读回来（super_agent/flow_stats.py，work.flow_stats）；账本看不到的两样记在这里：
//   repaired(request, stage, fixed)   交回的格式不对，请同一家 AI 改一处（answer-repair.js），改好了没有
//   card(folder, view)                聊天框上方的「请你定夺」卡片由真人答了一张（chat-ask.js onAnswer）
// 存在 <userData>/flow-stats.json：只有需求号、项目文件夹、时间和代号，没有提示词、回答或卡片上的字。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const KEEP_DAYS = 60, KEEP = 2000;
const DAY = 24 * 3600 * 1000;
// 开工和放进项目这两下每条需求都有，新旧流程一样多，不算打断
const EXPECTED = new Set(['apply', 'start']);
const WORDS = { format: '格式', time: '超时', quota: '额度', rounds: '轮数', program: '程序出错' };

function create({ file, now = () => Date.now() } = {}) {
  let data = null;
  const load = () => {
    if (data) return data;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    const rows = key => (Array.isArray(raw?.[key]) ? raw[key].filter(r => r && Number.isFinite(r.at)) : []);
    return (data = { repairs: rows('repairs'), cards: rows('cards') });
  };
  const add = (key, row) => {
    const all = load(), oldest = now() - KEEP_DAYS * DAY;
    all[key].push({ at: now(), ...row });
    for (const k of ['repairs', 'cards']) all[k] = all[k].filter(r => r.at >= oldest).slice(-KEEP);
    try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeStateJson(file, all); } catch { /* counting never stops the work */ }
  };

  function repaired(request, stage, fixed) {
    if (typeof request === 'string' && request) add('repairs', { request, stage: String(stage || '').slice(0, 20), fixed: fixed === true });
  }
  function card(folder, view) {
    if (typeof folder === 'string' && folder && view) add('cards', { folder, ...(view.category ? { category: String(view.category).slice(0, 20) } : {}) });
  }

  // ledger: work.flow_stats of the request (seconds). A card carries no request, so these are the project's cards while this one was worked
  // on; other work in the same project may have asked some of them, and words() says so.
  function of(folder, request, ledger) {
    if (!ledger) return null;
    const all = load(), from = ledger.started * 1000, to = (ledger.applied || ledger.finished) ? (ledger.applied || ledger.finished) * 1000 : now();
    const mine = all.repairs.filter(r => r.request === request);
    const cards = all.cards.filter(c => c.folder === folder && c.at >= from && c.at <= to && !EXPECTED.has(c.category)).length;
    return { ...ledger, repairs: { fixed: mine.filter(r => r.fixed).length, failed: mine.filter(r => !r.fixed).length }, cards };
  }

  return { repaired, card, of };
}

// One plain line for the page, or null when the work never started. Limits that cost something first, then what the user was asked.
function words(stats) {
  if (!stats) return null;
  const hit = { ...WORDS };
  for (const key of Object.keys(hit)) hit[key] = (stats.lost?.[key] || 0);
  hit.format += (stats.unreadable || 0) + (stats.repairs?.fixed || 0);   // a repair that did not help is already a lost step in the ledger
  hit.rounds = (stats.stops?.ai?.rounds || 0) + (stats.stops?.user?.rounds || 0);
  const listed = Object.entries(hit).filter(([, n]) => n).map(([key, n]) => WORDS[key] + ' ' + n + ' 次');
  const stops = stats.asked?.stops || 0, asked = (stats.asked?.cards || 0) + (stats.asked?.judged || 0);
  return (listed.length ? '被限制拦下：' + listed.join('、') : '没有被限制拦下')
    + '。' + (stops ? '停下等你 ' + stops + ' 次' : '没有停下等你') + (asked ? '，请你验收 ' + asked + ' 次' : '')
    + (stats.cards ? '，这段时间项目里还有 ' + stats.cards + ' 张卡片问过你' : '') + '。';
}

module.exports = { create, words, KEEP, KEEP_DAYS };
