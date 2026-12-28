'use strict';
// 「先放几天再提醒我」(2026-12-03, borrowed from Claude projects: a thread can be set aside and comes back after some days).
// The person tells the project assistant 「这条先放 3 天」: the request is set aside, leaves 待你处理 (computer, phone board, phone
// push), and on the day the assistant says once in the project chat, and on the phone, that it is back. Nothing about the request's
// own work changes: what runs keeps running, and the person can bring it back at any time (× on the chip, or 「取消先放」).
//
// Only words here, no AI: a sentence counts only when it is short and plainly about setting something aside, so a task such as
// 「做一个先放几天再提醒的功能」 is never taken for the command.

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DAYS = 30;
const DEFAULT_DAYS = 3;
const NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 };

// a number said in digits or in plain Chinese up to 三十 (「十五」「二十」「两」)
function number(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === '几') return DEFAULT_DAYS;
  if (raw === '半') return 0.5;
  const m = /^([一二两三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(raw);
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[2]) return NUM[m[1]];
  return (m[1] ? NUM[m[1]] : 1) * 10 + (m[3] ? NUM[m[3]] : 0);
}

const N = '(\\d{1,2}|半|[一二两三四五六七八九十几]{1,3})';
// 「3 天」「两周」「半个月」, with the 「过」 before and 「后」 after that often come with it
const SPAN = new RegExp('(?:再?过)?\\s*' + N + '\\s*(?:个)?\\s*(天|日|周|星期|礼拜|月)(?:以后|之后|后)?');
const ASIDE = new RegExp('(?:先放(?:一放|一下|着|放)?|先搁(?:一搁|一下|着)?|搁置|放一放|搁一搁|缓一缓|先缓(?:一下)?|晚几天|过(?:一阵子?|段时间)|过\\s*' + N
  + '\\s*个?\\s*(?:天|日|周|星期|礼拜|月)|(?:明天|后天|下周|下个?星期|下个?礼拜)再)');
const REMIND = /(?:提醒我?|再说|再看|再做|再弄|再继续|叫我)/;
// 「取消先放」「「导出表格」不用放了」「别放了」「现在就提醒我」
const CANCEL = /(?:取消.{0,6}?(?:先放|搁置|提醒)|不用(?:再)?放了|别放了|不放了|现在就提醒)/;
// words of a task, not of setting one aside (checked outside 「」, where a title may say anything)
const TASK = /(?:功能|按钮|做一个|做个|加一个|加个|新增|实现|开发|页面|界面|支持|设计|修复|写一个|写个|模块)/;
const FILLER = /(?:这一?条|这一?个|那一?条|那一?个|这件事|那件事|这需求|这个需求|那个需求|需求|任务|它|我们|你|先|再|就|吧|了|呢|啊|呀|的|把|帮我|麻烦|请|提醒我?|叫我|一下|再说|再看|再做|再弄|再继续)/g;

// What a sentence asks, or null when it is not about setting a request aside:
//   { cancel: true, id, title }              bring it back now
//   { days, id, title }                      set it aside for that many days (1..30)
// id: a 「#r-xxx」 named in the sentence; title: the words naming the request (quoted, or what is left once the command is taken out)
function parse(text) {
  const input = String(text || '').trim();
  if (!input || input.length > 60 || /[\r\n]/.test(input)) return null;
  const quoted = /[「“"『]([^」”"』]{1,60})[」”"』]/.exec(input);
  const outside = quoted ? input.replace(quoted[0], ' ') : input;
  if (TASK.test(outside)) return null;
  const id = (/#([a-z0-9][\w-]{0,79})/i.exec(outside) || [])[1] || null;
  const cancel = CANCEL.test(outside);
  const span = SPAN.exec(outside);
  const aside = ASIDE.test(outside);
  const asks = (aside && (span || REMIND.test(outside) || /先放|搁置|放一放|搁一搁/.test(outside))) || (span && REMIND.test(outside));
  if (!cancel && !asks) return null;
  let rest = outside.replace(/#[a-z0-9][\w-]{0,79}/ig, ' ');
  for (const re of [CANCEL, SPAN, ASIDE, REMIND]) rest = rest.replace(new RegExp(re.source, 'g'), ' ');
  rest = rest.replace(FILLER, ' ').replace(/[\s，,。.！!？?、；;：:~～]+/g, ' ').trim();
  const title = quoted ? quoted[1].trim() : (Array.from(rest.replace(/\s+/g, '')).length >= 2 ? rest : null);
  if (cancel) return { cancel: true, id, title };
  return { days: daysOf(outside, span), id, title };
}

function daysOf(text, span) {
  if (span) {
    const n = number(span[1]);
    if (n !== null) {
      const days = Math.round(/周|星期|礼拜/.test(span[2]) ? n * 7 : span[2] === '月' ? n * 30 : n);
      return Math.min(MAX_DAYS, Math.max(1, days));
    }
  }
  if (/明天/.test(text)) return 1;
  if (/后天/.test(text)) return 2;
  if (/下个?(?:周|星期|礼拜)|一阵|段时间/.test(text)) return 7;
  return DEFAULT_DAYS;
}

// Which request the sentence means, among the open ones (newest last, as request.list gives them). messages: the project chat,
// for 「这条」 = the one talked about last. Answers { request } or { ask: words } when it cannot tell.
function pickTarget(parsed, requests, messages = []) {
  const open = Array.isArray(requests) ? requests : [];
  if (!open.length) return { ask: '这个项目现在没有没做完的需求，没有可以先放的。' };
  const title = r => String(r.text || '').trim().split(/\r?\n/)[0];
  if (parsed.id) {
    const hit = open.find(r => r.id.toLowerCase() === parsed.id.toLowerCase());
    return hit ? { request: hit } : { ask: '没找到 #' + parsed.id + ' 这条需求，它可能已经做完了。' };
  }
  if (parsed.title) {
    const words = parsed.title.replace(/\s+/g, '');
    const hits = open.filter(r => title(r).replace(/\s+/g, '').includes(words));
    if (hits.length === 1) return { request: hits[0] };
    if (hits.length > 1) return { ask: '有 ' + hits.length + ' 条需求都提到「' + parsed.title + '」，请用更完整的标题再说一次。' };
    return { ask: '没找到标题里有「' + parsed.title + '」的需求。请用它标题里的几个字再说一次，比如「' + shortTitle(title(open.at(-1))) + '」先放 3 天。' };
  }
  if (open.length === 1) return { request: open[0] };
  for (const m of [...messages].reverse().slice(0, 12)) {
    const id = m.requestId || m.route?.requestId || m.routeAsk?.request;
    const hit = id && open.find(r => r.id === id);
    if (hit) return { request: hit };
  }
  return { ask: '要先放哪一条？在前面写上它的标题就行，比如「' + shortTitle(title(open.at(-1))) + '」先放 3 天。' };
}

function shortTitle(text, max = 16) {
  const chars = Array.from(String(text || '').trim().replace(/[「」『』]/g, ''));
  return chars.length > max ? chars.slice(0, max).join('') + '…' : chars.join('');
}

// The day it comes back, said the way a person says it: 「12月6日（周六）」 (local time of this computer).
function dayLabel(ms) {
  const d = new Date(ms);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日（周' + '日一二三四五六'[d.getDay()] + '）';
}

// When the reminder fires: that many days on, at 9 in the morning local time (not in the middle of the night it was said at).
function untilFor(days, now = Date.now()) {
  const d = new Date(now + Math.max(1, Math.min(MAX_DAYS, days)) * DAY_MS);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

// what a parsed sentence would do, for the AI that says whether the person means it (heard-first.js)
const words = aside => { const r = aside.title ? '「' + aside.title + '」' : aside.id ? '#' + aside.id + ' ' : '一条需求';
  return aside.cancel ? '把先放着的' + r + '现在就拿回来' : '把' + r + '先放 ' + aside.days + ' 天，到时候再提醒他'; };

module.exports = { parse, words, pickTarget, untilFor, dayLabel, shortTitle, number, MAX_DAYS, DEFAULT_DAYS, DAY_MS };
