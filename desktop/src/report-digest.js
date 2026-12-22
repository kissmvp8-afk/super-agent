'use strict';
// What a request's pause says in the project coordinator's conversation (方案第 1 条, 2026-12-03, after Claude 项目里讨论串的汇报):
//   - each report names the request and the module, and says what the person is asked to decide (the criteria waiting for their
//     pass / fail, or why the module is stuck), instead of a fixed sentence such as 「有模块正在等你验收或拍板」;
//   - while the person is away from the window, reports are held (one per request and kind, the newest wins) and, when they come
//     back, become ONE summary: how many finished, what waits for them (each listed), what is stuck.
// Only the ledger's own state is used: no AI call.

const MAX_TITLE = 24;
const MAX_LINE = 160;
const MAX_ITEMS = 8;   // items listed one by one in a summary; the rest are counted

function cut(text, max) {
  const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('').replace(/[\s，,、。；;：:]+$/u, '') + '…' : chars.join('');
}

// A name said inside 「」, with its own 「」 turned into “” so the brackets still pair up.
function quoted(text, max = MAX_TITLE) {
  const line = String(text || '').trim().split(/\r?\n/)[0].replace(/[「『]/g, '“').replace(/[」』]/g, '”');
  return '「' + cut(line, max) + '」';
}

const CHECK_PERSON = new Set(['person', 'screenshot']);

// The criteria a module waiting for acceptance asks the person to pass or fail.
function pendingCriteria(module) {
  return (Array.isArray(module?.criteria) ? module.criteria : [])
    .filter(c => c && c.result === 'pending' && (!c.check || CHECK_PERSON.has(c.check)))
    .map(c => cut(c.text, 40)).filter(Boolean);
}

function firstProblem(module) {
  const p = (Array.isArray(module?.problems) ? module.problems : []).map(x => typeof x === 'string' ? x : x?.text).find(Boolean);
  return p ? cut(p, 60) : '';
}

// One line per module that needs the person: what it is and what they are asked.
function moduleLine(m) {
  const name = quoted(m.name, 20);
  if (m.state === 'accepting') {
    const items = pendingCriteria(m);
    return cut(items.length ? name + '等你验收 ' + items.length + ' 项：' + items.join('；') : name + '做好了，等你验收', MAX_LINE);
  }
  if (m.state === 'failed') {
    const why = cut(m.reason, 80) || firstProblem(m);
    return cut(name + '自动试过后仍卡住' + (why ? '：' + why : '') + '。要你看一下怎么改', MAX_LINE);
  }
  return '';
}

/**
 * The words for one pause or error of a request.
 *   action: 'finished' | 'wait_person' | 'blocked' | 'error'
 *   title: the request's text; state: work.state (or null when it could not be read); reason / message: what the event carried
 * Returns { kind, text, key, label } — key says which earlier report this one repeats (same module, same round, same ask).
 */
function describe({ action, request = '', title = '', state = null, reason = '', message = '' }) {
  const head = title ? quoted(title) : '一条需求';
  const modules = Array.isArray(state?.modules) ? state.modules : [];
  if (action === 'finished') {
    const n = modules.length;
    const weak = (Array.isArray(state?.weak) ? state.weak : []).map(w => cut(w, MAX_LINE)).filter(Boolean).slice(0, 3);
    return { kind: 'finished', label: '打开试玩',
      text: head + (n ? '的 ' + n + ' 个模块' : '') + (weak.length ? '全部做好了。可以点开先试玩，满意就放进项目文件夹。\n还弱的、没能核实的：\n'
        + weak.map(w => '· ' + w).join('\n') : '全部做好了，体检也过了。可以点开先试玩，满意就放进项目文件夹。'),
      key: 'finished:' + request };
  }
  if (action === 'wait_person' || action === 'blocked') {
    const want = action === 'wait_person' ? 'accepting' : 'failed';
    const needs = modules.filter(m => m && m.state === want);
    const lines = needs.map(moduleLine).filter(Boolean);
    const key = (action === 'wait_person' ? 'wait:' : 'blocked:') + request + ':' +
      needs.map(m => m.index + '.' + m.round + (want === 'accepting' ? '.' + pendingCriteria(m).length : '.' + cut(m.reason, 30))).join(',');
    if (!lines.length) {   // the ledger could not be read, or the stuck module is not a failed one (modules waiting on each other)
      const why = cut(reason, 80);
      return action === 'wait_person'
        ? { kind: 'wait_person', label: '去验收', text: head + '有模块做好了，等你验收。', key: key + ':' + cut(reason, 20) }
        : { kind: 'blocked', label: '去看看', text: head + '卡住了' + (why ? '：' + why : '') + '。要你看一下怎么改。', key: key + ':' + cut(reason, 20) };
    }
    const text = lines.length === 1
      ? head + '里' + lines[0] + '。'
      : head + '里有 ' + lines.length + ' 个模块' + (action === 'wait_person' ? '等你验收' : '卡住了') + '：\n' + lines.map(l => '· ' + l).join('\n');
    return { kind: action, label: action === 'wait_person' ? '去验收' : '去看看', text, key };
  }
  if (action === 'error') {
    return { kind: 'error', label: '去看看', text: head + '执行遇到问题：' + cut(message, 120), key: 'err:' + request + ':' + cut(message, 40) };
  }
  return null;
}

function spanWords(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return minutes + ' 分钟';
  const hours = minutes / 60;
  if (hours < 24) return (hours < 10 ? Math.round(hours * 2) / 2 : Math.round(hours)) + ' 小时';
  return Math.round(hours / 24) + ' 天';
}

/**
 * Held reports -> one summary message. held: [{ kind, text, requestId, label, at }]. since: when the person left (or null).
 * Returns { text, links } or null when nothing was held. A single held report is said as it is, without the summary frame.
 */
function summarize(held, { since = null, now = Date.now() } = {}) {
  const list = (Array.isArray(held) ? held : []).filter(h => h && h.text);
  if (!list.length) return null;
  const links = list.filter(h => h.requestId).map(h => ({ requestId: h.requestId, label: h.label || '查看这条任务' }));
  const uniq = [...new Map(links.map(l => [l.requestId, l])).values()].slice(0, MAX_ITEMS);
  if (list.length === 1) return { text: list[0].text, links: uniq, kind: list[0].kind };
  const start = since !== null && Number.isFinite(Number(since)) ? Number(since) : Math.min(...list.map(h => Number(h.at) || now));
  const groups = [
    ['finished', '做完', '条'],
    ['wait_person', '等你决定', '件'],
    ['blocked', '卡住', '件'],
    ['error', '出错', '件'],
  ];
  const counts = groups.map(([kind, word, unit]) => [kind, word, unit, list.filter(h => h.kind === kind)]).filter(g => g[3].length);
  const lines = ['你不在的这 ' + spanWords(now - start) + '里：' + counts.map(([, word, unit, items]) => word + ' ' + items.length + ' ' + unit).join('，') + '。'];
  let shown = 0;
  for (const [kind, word, , items] of counts) {
    lines.push('');
    lines.push(word + '：');
    for (const h of items) {
      if (shown >= MAX_ITEMS) break;
      shown += 1;
      lines.push(shown + '. ' + (kind === 'finished' ? h.text.split('。')[0] + '。' : h.text));
    }
  }
  if (list.length > shown) lines.push('', '还有 ' + (list.length - shown) + ' 件没列出，点「待你处理」看全部。');
  return { text: lines.join('\n'), links: uniq, kind: 'digest' };
}

module.exports = { describe, summarize, pendingCriteria, spanWords };
