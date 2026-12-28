'use strict';
// 过程卡里实时长出来的那部分（2026-12-28，用户选「AI 写的话加每个动作」）：一次 AI 运行正在写的话，和它读了什么、搜了什么、改了什么。
// core/ai-runner.js 每跑一次 AI 就 begin 一份，run-lanes.js 的 speak 把它挂到卡片上对应的那一步，main.js 一边把新长出来的几个字
// 直接送给页面和手机（频道 work:words），不等整张卡重新算。写多长都不拦；卡上露几行由 renderer/run-card.js 管。
//
//   const w = words.begin({ request, root, folder, part, step, name, provider })   part：'module:2' / 'ai:…'；没有就从 step 认
//   w.step(event) 用了工具、开始想（planner.js onStep）；w.text(chunk) 写出来的原文（onWords）；w.end()
//   words.of(request) -> [{ id, part, who, at, rows, p, cut, words }]
//
// 送出去的一条：{ id, request, rows?: [变了的动作], p: 第几段话, at, add }，意思是「第 p 段从第 at 个字起换成 add」；{ id, request, over: true } 说完了
const doing = require('./doing');
const { scrubber } = require('./collaboration');

const GAP = 120;
const ROWS = 40;        // actions kept of one run
const SNAP_ROWS = 14;   // and of these, what goes along whenever the whole card is worked out again
const SNAP = 6000;      // the end of what is being written, for a page that opens in the middle of it
const EVENTS = new Set(['claude', 'codex']);   // they say what they do as events; the others print it among their words

const ICONS = [[/搜|查资料/, 'search'], [/网页/, 'web'], [/改文件/, 'code'], [/命令/, 'test'], [/列要做/, 'list'], [/帮手/, 'fork'], [/看|翻找/, 'read']];
const iconOf = label => (ICONS.find(([re]) => re.test(label)) || [0, 'go'])[1];
const past = label => label.replace(/^正在/, '');

// 引号里的话：AI 交回来的常是 JSON。只取写给人看的那几句（有中文，或是一句完整的外文），网址、路径、选项名这些不算话。
const NOT_WORDS = /^(?:command|cmd|path|paths|file|files|url|urls|link|links|code|patch|diff|id|ids|key|model|provider|queries|query|regex)$/i;
const isWords = s => (/[\u3400-\u9fff]/.test(s) ? s.trim().length > 3 : /\S\s+\S+\s+\S+\s+\S/.test(s));
function jsonWords(text) {
  const out = [], stack = [];
  let key = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i], top = stack.at(-1);
    if (c === '{') stack.push({ object: true, key: true });
    else if (c === '[') stack.push({ object: false });
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',' && top?.object) top.key = true;
    else if (c === ':' && top?.object) top.key = false;
    else if (c === '"') {
      let s = '', j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] !== '\\') { s += text[j]; continue; }
        const e = text[++j];
        if (e === undefined) break;
        if (e === 'u') {
          const hex = text.slice(j + 1, j + 5);
          if (!/^[\da-f]{4}$/i.test(hex)) { j = text.length; break; }   // half an escape: wait for the rest
          s += String.fromCharCode(parseInt(hex, 16)); j += 4;
        } else s += e === 'n' ? '\n' : e === 't' ? ' ' : e === 'r' ? '' : e;
      }
      if (top?.object && top.key) key = s;
      else if (!NOT_WORDS.test(key) && isWords(s)) out.push(s);
      i = j;
    }
  }
  return out.join('\n');
}

// 原文 → 给人看的话：标记去掉，JSON 换成里面的话，Markdown 记号去掉。写到一半也能用，每次都从头算。
function readable(raw) {
  let text = String(raw || '').replace(/<{1,3}[A-Z_]*$/, ''), out = '';
  const chunk = body => {
    const fence = body.replace(/^\s*```\w*\s*\n?/, '');
    out += /^\s*[{[]\s*(?:["{[\]}]|$)/.test(fence) ? jsonWords(fence) : body.replace(/```(?:json)?[ \t]*\n(\s*[{[][\s\S]*?)(?:```|$)/g, (_, json) => jsonWords(json)).replace(/^\s*```.*$/gm, '');
  };
  for (;;) {
    const at = /<<<([A-Z][A-Z_]*)[ \t]*\r?\n?/.exec(text);
    if (!at) { chunk(text); break; }
    chunk(text.slice(0, at.index));
    if (out && !out.endsWith('\n')) out += '\n';
    const rest = text.slice(at.index + at[0].length), close = rest.indexOf(at[1] + '>>>');
    let body = close < 0 ? rest : rest.slice(0, close);
    if (close < 0) for (let n = at[1].length + 2; n > 0; n--) if (body.endsWith((at[1] + '>>>').slice(0, n))) { body = body.slice(0, -n); break; }
    chunk(body);
    if (close < 0) break;
    out += '\n';
    text = rest.slice(close + at[1].length + 3);
  }
  return out.replace(/\*\*|`/g, '').replace(/^[ \t]*(?:#{1,6}[ \t]+|:::.*$)/gm, '').replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n').replace(/^\s+/, '');
}
// 一段写完收成的那一行：它的第一句
function headline(text) {
  const line = text.split('\n').find(l => l.trim())?.trim() || '', stop = /[。！？；]|[.!?](?=\s)/.exec(line);
  const s = Array.from(stop && stop.index > 3 ? line.slice(0, stop.index) : line);
  return s.length > 56 ? s.slice(0, 55).join('') + '…' : s.join('');
}
const same = (a, b) => { const n = Math.min(a.length, b.length); let i = 0; while (i < n && a[i] === b[i]) i += 1; return i; };

const partOf = ({ part, step, request, root }) => {
  const m = /^(module:\d+)/.exec(part || '') || /^(ai:.+)$/.exec(part || '');
  if (m) return m[1];
  const kid = root && request !== root && /-r\d+c(\d+)$/.exec(request || '');
  if (kid) return 'kid:' + kid[1];
  const chapter = /^(\d+)-/.exec(step || '');
  return chapter ? 'chapter:' + chapter[1] : step ? 'step:' + step : '';
};

function create({ send = () => {}, now = Date.now, gap = GAP } = {}) {
  const live = new Map();
  const strip = r => ({ id: r.id, icon: r.icon, text: r.text, state: r.state, ...(r.more ? { more: r.more } : {}) });
  let ids = 0;

  function begin({ request, root = null, folder = null, part = '', step = '', name = '', provider = '' } = {}) {
    const clean = scrubber(), known = new Map();   // a line already looked at is not looked at again each time a word is added
    const e = { id: now().toString(36) + '-' + (++ids), request: root || request, folder, part: partOf({ part, step, request, root }), who: provider, name, at: now(), rows: [], p: 0, words: '' };
    const talks = !EVENTS.has(provider);
    let raw = '', line = '', sent = '', sentP = 0, timer = null, last = 0, over = false, changed = new Set(), events = false, n = 0;

    const scrub = (text, whole) => {
      const lines = text.split('\n');
      // the last word may be half a key or half an address: it shows once it is finished
      if (!whole) lines.push(lines.pop().replace(/[!-~]+$/, ''));
      return lines.map((l, i) => {
        if (i === lines.length - 1 && !whole) return clean(l, Infinity);
        if (!known.has(l)) known.set(l, clean(l, Infinity));
        return known.get(l);
      }).filter(Boolean).join('\n');
    };
    const spoken = whole => scrub(readable(raw + line), whole);
    const touch = row => { changed.add(row); soon(); };
    function flush() {
      clearTimeout(timer); timer = null;
      if (over) return;
      last = now();
      e.words = spoken(false);
      const m = { id: e.id, request: e.request };
      if (changed.size) m.rows = [...changed].map(strip);
      changed = new Set();
      if (sentP !== e.p) { sentP = e.p; sent = ''; m.p = e.p; m.at = 0; m.add = ''; }
      if (e.words !== sent) { const at = same(sent, e.words); Object.assign(m, { p: e.p, at, add: e.words.slice(at) }); sent = e.words; }
      if (m.rows || m.p !== undefined) send(m);
    }
    function soon() {
      if (over || timer) return;
      timer = setTimeout(flush, Math.max(0, last + gap - now()));
      timer.unref?.();
    }
    function row(r) {
      e.rows.push(r);
      if (e.rows.length > ROWS) e.rows.shift();
      touch(r);
      return r;
    }
    function rest() {   // whatever was being done is behind it now
      const r = e.rows.at(-1);
      if (r?.state === 'now') { r.state = 'done'; r.text = past(r.label) + (r.n > 1 ? ' ×' + r.n : ''); touch(r); }
    }
    function passage() {   // what it was writing becomes one line; the whole of it opens at a tap
      const text = spoken(true);
      raw = ''; line = ''; known.clear();
      if (!text) return;
      rest();
      const head = headline(text);
      e.p += 1; e.words = '';
      row({ id: 'p' + e.p, icon: 'write', text: head, state: 'done', ...(text.length > head.length + 1 ? { more: text } : {}) });
    }
    function act(label) {
      if (!label || over) return;
      label = clean(label, 90);
      passage();
      const r = e.rows.at(-1);
      if (r?.label === label) { r.n += 1; r.state = 'now'; r.text = label; touch(r); return; }
      rest();
      row({ id: 'a' + (++n), icon: iconOf(label), label, n: 1, text: label, state: 'now' });
    }
    e.step = event => {
      events = true;
      if (event?.kind === 'tool') act(doing.fromTool(event.name, event.input, 60));
      else if (event?.kind === 'text' && raw && !raw.endsWith('\n')) raw += '\n';   // the next thing it says starts on its own line
      else if (event?.kind === 'think') rest();
    };
    e.text = chunk => {
      if (over || !chunk) return;
      chunk = String(chunk).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      if (!talks || events) raw += chunk;
      else {   // it prints what it does among what it says (doing.js fromLine)
        const lines = (line + chunk).split('\n');
        line = '';
        for (const [i, l] of lines.entries()) {
          const did = doing.fromLine(l);
          if (i === lines.length - 1) line = l;
          else if (did) act(did);
          else raw += l + '\n';
        }
        if (line && doing.fromLine(line)) { soon(); return; }
      }
      if (raw.trim() || line.trim()) rest();
      soon();
    };
    e.end = () => {
      if (over) return;
      over = true; clearTimeout(timer);
      live.delete(e.id);
      send({ id: e.id, request: e.request, over: true });
    };
    live.set(e.id, e);
    return e;
  }

  function of(request) {
    return [...live.values()].filter(e => e.request === request).map(e => {
      const cut = Math.max(0, e.words.length - SNAP);
      return { id: e.id, part: e.part, who: e.who, at: e.at, rows: e.rows.slice(-SNAP_ROWS).map(strip), ...(e.rows.length > SNAP_ROWS ? { before: e.rows.length - SNAP_ROWS } : {}), p: e.p, cut, words: e.words.slice(cut) };
    });
  }
  return { begin, of };
}

module.exports = { create, readable, jsonWords, headline, partOf };
