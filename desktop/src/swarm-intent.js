'use strict';
// 跟总管直接说「第三章分头写」「研究层开 4 路多方案」「蜂群都停了吧」就开/停蜂群，不用打 /swarm（2026-12-18 用户：「我直接给项目总管说
// 哪一步要用蜂群可以实现吗」）。纯函数：话进来，出 { do: 'on' | 'off', n, scope, part, request, which, task } 或 null。
//   gate      关键词粗筛：没有「蜂群、分头、并行、N 路…」这类字就不是，不多花一次 AI
//   prompt / parseAnswer  过了粗筛先问总管用的轻量 AI（听懂说法、对上是哪条需求）；AI 说不是就不是
//   fallback  AI 不在或读不出来时按关键词猜，宁可漏听也不乱开
//   target / choices  落在哪条需求；哪条说不清、路数没说，就出一张选择卡（第一项是推荐），说清楚了直接开
// 开起来以后和 /swarm 完全一样（main.js swarmMark / swarmOff，swarm.js 的 SwarmStore）。

const { SCOPES, SCOPE_FLOOR, MAX } = require('./swarm');

const DEFAULT_N = 3;
const CN = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const validScope = s => typeof s === 'string' && Object.prototype.hasOwnProperty.call(SCOPES, s);
const validN = n => Number.isInteger(n) && n >= 2 && n <= MAX;
const KIND_WORD = { build: '开发层', writing: '写作层', research: '研究层', survey: '调研层', ops: '运营层' };

// 「三」「十二」「3」 → 3, 12
function cnNum(s) {
  const w = String(s || '').trim();
  if (/^\d{1,2}$/.test(w)) return Number(w);
  if (CN[w]) return CN[w];
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(w);
  return m ? (m[1] ? CN[m[1]] : 1) * 10 + (m[2] ? CN[m[2]] : 0) : null;
}

const GATE = /蜂群|分头|分路|兵分|并行|子代理|同时(?:做|写|跑|干|搞|开|进行|推进)|(?:\d{1,2}|[两二三四五六七八九十])\s*路|一[件个章步]一[件个章步]/;
// 「改回一件一件做」「蜂群都停了吧」「别分头了」「把并行关掉」
const OFF = new RegExp([
  '(?:蜂群|分路|分头|并行|子代理).{0,8}(?:停|关(?:掉|了|闭|上)|撤|收(?:掉|了|回|起)|解散|取消|算了|不用了|不要了)',
  '(?:停|关(?:掉|了|闭)|撤|收(?:掉|了|回|起)|取消|不要|不用|先不|别)(?:掉|了|下|止)?.{0,6}(?:蜂群|分路|分头|并行)',
  '(?:改回|换回|回到|还是)?一([件个章步])一\\1(?:地|的)?(?:做|来|写|跑|干)',
].join('|'));
const ASKING = /什么|怎么|为什么|为啥|如何|多少|是不是|有没有|哪些|啥|几[路个条]/;
const POLITE = /^(?:能不能|可不可以|可以|能否|帮我|请|麻烦|那就|那)/;
const COUNT = /(?:\d{1,2}|[两二三四五六七八九十])(?=\s*(?:路|个(?:子代理|蜂群|分身|人)|组|队))/;

function asking(w) {
  if (POLITE.test(w)) return false;
  return ASKING.test(w) || /[？?]$|吗[。！!？?~～]*$/.test(w);
}
function countIn(w) {
  const m = COUNT.exec(w);
  return m ? cnNum(m[0]) : null;
}
function scopeIn(w) {
  if (/种子|复现/.test(w)) return 'seeds';
  if (/方案|方向|分叉|几种(?:做法|思路|办法)|因素/.test(w)) return 'forks';
  if (/模块/.test(w)) return 'modules';
  if (/章|小节|论文|稿|写作/.test(w)) return 'chapters';
  return null;
}
// 「第三章」「第 3 章」→ { kind: 'chapter', index: 2, label: '第3章' }；「模块2」→ { kind: 'module', index: 1, label: '模块2' }
function partIn(w) {
  let m = /第\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*章/.exec(w);
  if (m && cnNum(m[1]) >= 1) return { kind: 'chapter', index: cnNum(m[1]) - 1, label: '第' + cnNum(m[1]) + '章' };
  m = /模块\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})/.exec(w);
  if (m && cnNum(m[1]) >= 1) return { kind: 'module', index: cnNum(m[1]) - 1, label: '模块' + cnNum(m[1]) };
  return null;
}
// 话里除了开蜂群还带着一件新的事（「用 3 路写一篇综述」）：交给原来的流程建需求，再给它开蜂群
const NEW_WORK = /(?:写|做|开发|实现|搞|研究|调研|整理|翻译|设计)(?:一[篇个份套本]|个|份|一下)/;

function shape(n) {
  if (!Number.isInteger(n) || n < 2) return { n: null, note: null };
  if (n > MAX) return { n: MAX, note: '最多 ' + MAX + ' 路，按 ' + MAX + ' 路做' };
  return { n, note: null };
}

// 关键词兜底（AI 不在、AI 的回答读不出来）。宁可漏听：问句、要做的东西本身带「并行」的（「做个能并行下载的工具」）都不算。
function fallback(text) {
  const w = String(text || '').replace(/\s+/g, ' ').trim();
  if (!w || w.length > 80 || !GATE.test(w) || asking(w)) return null;
  if (OFF.test(w)) return { do: 'off', n: null, note: null, scope: null, part: null, request: null, which: /都|全部|所有|统统|全都/.test(w) ? '全部' : '', task: null };
  if (/再想想|再说|不急|回头再|考虑一下/.test(w)) return null;
  const asked = countIn(w);
  const strong = /蜂群|分头|分路|兵分|并行|子代理/.test(w) || (asked && /开|分|派|同时|用/.test(w));
  if (!strong) return null;
  if (!/蜂群/.test(w) && /程序|系统|软件|网站|应用|app|功能|工具|脚本/i.test(w)) return null;
  const part = partIn(w);
  const { n, note } = shape(asked);
  return { do: 'on', n, note, scope: scopeIn(w) || (part?.kind === 'chapter' ? 'chapters' : part?.kind === 'module' ? 'modules' : null),
    part: part ? part.label : null, request: null, which: '', task: NEW_WORK.test(w) ? w : null };
}

const gate = text => {
  const w = String(text || '').trim();
  return Boolean(w) && w.length <= 200 && !/^[/／]/.test(w) && GATE.test(w);
};

// requests: [{ title, floor, template, swarm }] in the order they are numbered for the AI (1-based).
function prompt(text, { requests = [], here = null } = {}) {
  const list = requests.slice(0, 12).map((r, i) => (i + 1) + '. ' + (r.floor ? r.floor + ' · ' : (KIND_WORD[r.template] ? KIND_WORD[r.template] + ' · ' : ''))
    + String(r.title || '').slice(0, 40) + (r.swarm ? '（正在分 ' + r.swarm + ' 路做）' : ''));
  return [
    '你在帮项目总管听一句话：用户是不是想让某件事「分头同时做」（开蜂群：几个子代理分几路一起干），或者想让分头做的停下来、改回一件一件做。',
    '能分头做的步骤：writing 写作层分章写（chapters）、build 开发层多个模块一起做（modules）、research 研究层几种方案一起试（forks）、research 研究层多个种子一起复现（seeds）。',
    '这个项目正在做的事：', list.length ? list.join('\n') : '（没有）',
    here ? '用户现在是对着某一层在说话，没点名就是指这一层的事。' : '',
    '用户说：「' + String(text).slice(0, 200) + '」',
    '只回一个 JSON，不要别的字：',
    '{"do":"on|off|none","n":用户说出的路数(2-6)或null,"scope":"chapters|modules|forks|seeds"或null,"part":"用户点名的那一章/那个模块/那个因素，原话，如 第3章、实验结果、温度"或null,"request":上面列表里的编号或null,"which":"off 时：全部、或要停的那件事的编号/名字；其它情况空字符串","new":这句话是不是还要新做一件上面没有的事(true/false)}',
    '只是在问问题、闲聊、或者要做的东西本身叫「并行」「多路」（比如做个并行下载工具）时，do 写 none。路数没说就写 null，不要自己补。',
  ].filter(Boolean).join('\n');
}

// The AI's answer → an intent, null when it says this is not about swarming, undefined when it cannot be read (then: fallback).
function parseAnswer(raw, count = 0, text = '') {
  const body = (/\{[\s\S]*\}/.exec(String(raw || '')) || [null])[0];
  if (!body) return undefined;
  let a;
  try { a = JSON.parse(body); } catch { return undefined; }
  if (!a || typeof a !== 'object' || !['on', 'off', 'none'].includes(a.do)) return undefined;
  if (a.do === 'none') return null;
  const request = Number.isInteger(a.request) && a.request >= 1 && a.request <= count ? a.request : null;
  let which = typeof a.which === 'string' ? a.which.replace(/\s+/g, ' ').trim().slice(0, 40) : Number.isInteger(a.which) ? String(a.which) : '';
  if (/^(?:all|全部|都|所有)$/i.test(which)) which = '全部';
  if (a.do === 'off') return { do: 'off', n: null, note: null, scope: null, part: null, request, which, task: null };
  const { n, note } = shape(Number.isInteger(a.n) ? a.n : null);
  const part = typeof a.part === 'string' && a.part.trim() ? a.part.replace(/\s+/g, '').slice(0, 30) : null;
  return { do: 'on', n, note, scope: validScope(a.scope) ? a.scope : null, part: part ? (partIn(part)?.label || part) : null, request, which: '',
    task: a.new === true && !request ? String(text || '').trim() || null : null };
}

// The swarm card this sentence may answer: the assistant's last word, a card with swarm choices for one request still not picked.
// 「开 4 路」 said after it goes to that request, with its step.
function cardOf(msg) {
  const a = msg?.action;
  if (!a || a.done || a.do !== 'choose' || !Array.isArray(a.choices) || !a.choices.length || !a.choices.every(c => c.do === 'swarm')) return null;
  const ids = [...new Set(a.choices.map(c => c.request))];
  return ids.length === 1 ? { message: msg.id, request: ids[0], scope: a.choices[0].scope || null, part: a.choices[0].part || null } : { message: msg.id, request: null };
}

// open: [{ id, title, template, floorId }] (the project's open requests, numbered as in prompt). here: the floor talked to.
// → { id, scope, part, card } | { ask: [requests] , scope, part } | { why }
function target(intent, open, { here = null, card = null } = {}) {
  const all = Array.isArray(open) ? open : [];
  let scope = intent.scope || null, part = intent.part || null;
  if (intent.request && all[intent.request - 1]) return { id: all[intent.request - 1].id, scope, part };
  // only 路数 said, right after a swarm card for one request: that request, with the card's step
  if (card?.request && !scope && !part && all.some(r => r.id === card.request)) return { id: card.request, scope: card.scope, part: card.part, card: card.message };
  let list = here ? all.filter(r => r.floorId === here) : all;
  const kind = scope ? SCOPE_FLOOR[scope] : null;
  if (kind) {
    const same = list.filter(r => r.template === kind);
    if (same.length || !here) list = same;
  }
  if (list.length === 1) return { id: list[0].id, scope, part };
  if (!list.length) {
    const what = kind && !here ? KIND_WORD[kind] : here ? '这一层' : '项目里';
    return { why: (what === '项目里' || what === '这一层' ? what + '现在没有在做的事' : what + '上现在没有在做的事')
      + '，蜂群没处开。说一句要做什么，比如「用 3 路把论文写完」，我就新开一件并分头做' };
  }
  return { ask: list.slice(0, 4), scope, part };
}

const short = (t, n) => { const s = String(t || '').split('\n')[0].replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

// The card when the request or 路数 is not clear: { text, action: { do: 'choose', choices } }, the first choice the recommended one.
// cap: the project's 同时最多 N 件 (pacing.maxParallel), so the recommendation never asks for more than runs.
function choices(intent, t, { cap = null, here = false } = {}) {
  const rec = Number.isInteger(cap) && cap >= 2 && cap < DEFAULT_N ? cap : DEFAULT_N;
  const scope = validScope(t.scope) ? t.scope : null, part = t.part || null;
  const base = c => ({ do: 'swarm', ...c, ...(scope ? { scope } : {}), ...(part ? { part } : {}) });
  const step = (part ? '「' + part + '」' : '') + (scope && !part ? '「' + SCOPES[scope] + '」' : '');
  if (t.ask) {
    const n = intent.n || rec;
    return {
      text: '这' + (here ? '一层' : '个项目') + '有 ' + t.ask.length + ' 件事在做，' + (step ? step + '要' : '') + '分头做哪一件？点一下就开 ' + n + ' 路'
        + (intent.n ? '' : '（想换路数，点完再说「开 4 路」）') + '。',
      action: { do: 'choose', choices: t.ask.map(r => base({ request: r.id, n, label: short(r.title, 14) + ' · ' + n + ' 路' })) },
    };
  }
  const order = [rec, ...[2, 3, 4].filter(x => x !== rec)].filter(validN);
  return {
    text: (t.title ? '「' + short(t.title, 24) + '」' : '这件事') + (step ? '的' + step : '') + '要分几路同时做？我推荐 ' + rec + ' 路'
      + (rec < DEFAULT_N ? '（项目设了同时最多 ' + cap + ' 件）' : '，快不少，花的额度也跟着多') + '。点一下就开，也可以直接说「开 4 路」。',
    action: { do: 'choose', choices: order.map(n => base({ request: t.id, n, label: '分 ' + n + ' 路' + (n === rec ? '（推荐）' : '') })) },
  };
}

module.exports = { gate, fallback, prompt, parseAnswer, cardOf, target, choices, partIn, cnNum, DEFAULT_N };
