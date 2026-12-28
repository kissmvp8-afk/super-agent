'use strict';
// 「总管正在做什么」: while a coordinator (小区总管 or a project's 总管) works out an answer, one short plain line says what it is
// doing right now: a stage of its own work (正在理解你的意思, 正在整理灵感卡) or what the AI is actually doing when its program says so
// (Claude's stream-json tool events: 正在查资料：SAC 温度系数; other programs' printed tool lines where they are recognisable).
// Besides these labels, one thing the AI writes is shown: what it is saying to the person (reply-draft.js), as `draft`, while it is
// still being written, so the page shows the answer coming in (2026-12-11, user: talking to the 总管 should feel like a chat).
//
// track(report, fn) runs fn with a reporter; anything fn starts (also through awaits and child processes) can call say()/who()
// without passing it around. report({ words, who }) is called at most every GAP ms, with the latest line; report({ words, who, draft })
// at most every DRAFT_GAP ms while the answer is being written.
const { AsyncLocalStorage } = require('async_hooks');
const path = require('path');
const replyDraft = require('./reply-draft');

const store = new AsyncLocalStorage();
const GAP = 600;
const DRAFT_GAP = 120;

function clip(text, max = 24) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return Array.from(s).length > max ? Array.from(s).slice(0, max - 1).join('') + '…' : s;
}
const base = file => clip(path.basename(String(file || '').replace(/\\/g, '/')), 28);
function host(url) { try { return new URL(String(url)).hostname.replace(/^www\./, ''); } catch { return ''; } }

// One tool call of an AI, in plain words. null: nothing worth saying. max: how much of what it searched for is quoted
function fromTool(name, input = {}, max = 24) {
  name = String(name || '');
  input = input && typeof input === 'object' ? input : {};
  // 由本轮查询直接报出读的是哪份资料，不用服务器的通用工具名盖掉它。
  if (/(?:^|_)project_(?:list|find|read)$/.test(name)) return null;
  if (/^web_?search$|google_web_search|^search$/i.test(name)) return input.query ? '正在查资料：' + clip(input.query, max) : '正在查资料';
  if (/^web_?fetch$|fetch_url|^fetch$/i.test(name)) { const h = host(input.url || input.prompt); return h ? '正在看网页：' + h : '正在看网页'; }
  if (/^(?:read|read_file|readfile|notebookread|view)$/i.test(name)) return input.file_path || input.path ? '正在看文件：' + base(input.file_path || input.path) : '正在看文件';
  if (/^(?:grep|glob|ls|list_directory|search_file_content|find)$/i.test(name)) return '正在翻找相关的文件';
  if (/^(?:bash|shell|run_shell_command|exec)$/i.test(name)) return '正在运行一条命令';
  if (/^(?:edit|write|multiedit|notebookedit|write_file|replace)$/i.test(name)) return input.file_path || input.path ? '正在改文件：' + base(input.file_path || input.path) : '正在改文件';
  if (/^(?:task|agent)$/i.test(name)) return '正在请帮手一起看';
  if (/^todo/i.test(name)) return '正在列要做的几步';
  const mcp = name.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/);
  if (mcp) return '正在用 ' + clip(mcp[1], 16) + ' 查';
  return name ? '正在用工具：' + clip(name, 20) : null;
}

// A line another program printed while it works (Codex, Gemini/Antigravity, Kimi, OpenCode): only clear tool lines are read.
function fromLine(line) {
  const s = String(line || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim();
  if (!s || s.length > 240 || /^[{\uFF08]|^<<</.test(s)) return null;
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:thinking|reasoning)\s*(?:\.{3}|…|:|：)?$/i.test(s)) return '正在思考';
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:grep_search|list_directory|search_file_content|ripgrep)\b/i.test(s)
    || /^(?:[✓✔•●▸›>*-]\s*)?(?:grep|glob)\s*[:：(]/i.test(s)
    || /^(?:[✓✔•●▸›>*-]\s*)?(?:searching\s+files|listing\s+(?:files|directory))(?:\s*[:：(]|\s+(?:in\b|for\b|["'`])|\s*(?:\.{3}|…)?$)/i.test(s)) {
    return '正在翻找相关的文件';
  }
  let m = s.match(/(?:web_?search|google_web_search)(?:\s*[:：(]\s*["“'(]?|\s+["“'(])([^"”')]{2,80}?)["”')]?\s*\)?(?:\.{3}|…)?$/i)
    || s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:web[_ ]?search|google_web_search)\s*[:：(]?\s*["“'(]?([^"”')]{2,80}?)["”')]?\s*\)?(?:\.{3}|…)?$/i)
    || s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:searching|searched)\s+the\s+web(?:\s+for)?\s*[:：(]?\s*["“'(]?([^"”')]{2,80}?)["”')]?\s*\)?(?:\.{3}|…)?$/i)
    || s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:searching|searched)(?:\s+for)?(?:\s*[:：(]\s*["“'(]?|\s+["“'(])([^"”')]{2,80}?)["”')]?\s*\)?(?:\.{3}|…)?$/i)
    || s.match(/^(?:[✓✔•●▸›>*-]\s*)?searching(?:\s+for)?\s+([^"”').]{2,80}?)(?:\.{3}|…)$/i);
  if (m) return '正在查资料：' + clip(m[1]);
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:web[_ ]?search|google_web_search|searching(?:\s+the\s+web)?)\s*(?:\.{3}|…)?$/i.test(s)) return '正在查资料';
  m = s.match(/(?:web_?fetch|fetch_url|open_url)\s*[:：(]?\s*["'`(]?(https?:\/\/[^\s"'`)]+)/i)
    || s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:fetching|browsing|browse|opening)\s*[:：(]?\s*["'`(]?(https?:\/\/[^\s"'`)]+)/i);
  if (m) return host(m[1]) ? '正在看网页：' + host(m[1]) : '正在看网页';
  m = s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:browsing|fetching)\s*[:：(]?\s*["'`]?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|ai|edu|gov|dev|app|cn|co|uk|de|jp|fr|ca|au|info|me|xyz|tech|cloud|wiki|news|blog|site|page)(?:\/[^\s"'`)]*)?)["'`]?\s*\)?(?:\.{3}|…)?$/i);
  if (m) { const h = host('https://' + m[1]); return h ? '正在看网页：' + h : '正在看网页'; }
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:browsing|fetching)(?:\s+(?:the\s+)?(?:web|page|url))?\s*(?:\.{3}|…)?$/i.test(s)) return '正在看网页';
  m = s.match(/^(?:[✓✔•●▸›>*-]\s*)?(?:read_file|readfile|view_file|open_file|reading|read|viewing)\s*[:：(]?\s*["'`]?(?!https?:\/\/)([^\s"'`)]+\.[A-Za-z][A-Za-z0-9]{0,7})(?=$|[\s"'`),:：…]|\.{3})/i);
  if (m) return '正在看文件：' + base(m[1]);
  m = s.match(/^(?:\*{3}\s+(?:Update|Add|Delete)\s+File\s*:\s*|(?:[✓✔•●▸›>*-]\s*)?(?:edit_file|write_file|apply_patch|editing|edited|writing|updating|patching|creating|replace)\s*[:：(]?\s*)["'`]?(?!https?:\/\/)([^\s"'`)]+\.[A-Za-z][A-Za-z0-9]{0,7})(?=$|[\s"'`),:：…]|\.{3})/i);
  if (m) return '正在改文件：' + base(m[1]);
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:apply_patch|edit_file|write_file)(?:\s*[:：(]|\s*(?:\.{3}|…)?$)/i.test(s)) return '正在改文件';
  if (/^(?:[✓✔•●▸›>*-]\s*)?(?:exec|run_shell_command|running\s+command)\b/i.test(s)
    || /^(?:[✓✔•●▸›>*-]\s*)?(?:bash|shell)\s*[:：(]/i.test(s)
    || /^(?:[✓✔•●▸›>*-]\s*)?running(?:\s*[:：]|\s+[`$]|\s+(?:bash|sh|zsh|shell|script|tests?)\b)/i.test(s)) {
    return '正在运行一条命令';
  }
  return null;
}

// The reporter behind track(): keeps the stage (what the coordinator is on), the latest action (a tool of the AI, cleared when the AI
// goes back to thinking) and who answers; tells report() the line to show, at most every GAP ms, never the same line twice.
function reporter(report, { now = Date.now, gap = GAP, draftGap = DRAFT_GAP } = {}) {
  let stage = '', action = '', name = '', run = null, sent = '', last = -Infinity, timer = null, ended = false;
  let draft = '', draftSent = '', draftTimer = null;
  function flushDraft() {
    draftTimer = null;
    if (ended || !draft || draft === draftSent) return;
    draftSent = draft;
    try { report({ words: line() || '', who: name || null, ...(run ? { run } : {}), draft }); } catch { /* the page went away */ }
  }
  const line = () => action || stage;
  function flush() {
    timer = null;
    if (ended) return;
    const words = line(), key = words + '\u0000' + name + '\u0000' + (run ? run.model + '|' + run.effort : '');
    if (!words || key === sent) return;
    sent = key;
    last = now();
    try { report({ words, who: name || null, ...(run ? { run } : {}) }); } catch { /* the page went away */ }
  }
  function soon() {
    if (ended || timer) return;
    const wait = Math.max(0, last + gap - now());
    if (!wait) flush();
    else { timer = setTimeout(flush, wait); timer.unref?.(); }
  }
  return {
    say(words) { stage = clip(words, 40); action = ''; soon(); },
    act(words) { if (words) { action = clip(words, 40); soon(); } },
    think() { if (action) { action = ''; soon(); } },
    // r (optional): which model and how hard it thinks, for the face · model · effort the line shows (2026-12-18 谁/模型)
    who(n, r = null) { name = clip(n, 20); run = r && typeof r === 'object' ? { ai: name, model: r.model ? clip(r.model, 40) : null, effort: r.effort ? clip(r.effort, 12) : null } : null; soon(); },
    draft(text) {
      const t = String(text || '').slice(0, replyDraft.MAX);
      if (ended || !t || t === draft) return;
      draft = t;
      if (!draftTimer) { draftTimer = setTimeout(flushDraft, draftGap); draftTimer.unref?.(); }
    },
    end() { ended = true; clearTimeout(timer); clearTimeout(draftTimer); },
  };
}

// signal (optional, an AbortSignal): the person pressed 停 by the input box (2026-12-16). Every AI run of this answer (main.js runAI)
// takes it, so a stop ends the run in hand and any run the answer would start after it.
function track(report, fn, { signal = null } = {}) {
  const r = reporter(report);
  r.signal = signal;
  r.since = Date.now();
  return store.run(r, async () => { try { return await fn(); } finally { r.end(); } });
}
const current = () => store.getStore() || null;
const signal = () => current()?.signal || null;
const since = () => current()?.since || null;   // when the person said what is being answered: their words are written down only with the answer (room-log.js)
const say = words => current()?.say(words);
const who = (name, r = null) => current()?.who(name, r);

// For one AI run (main.js runAI): what it does, read from Claude/Codex's events (onStep) or another program's printed lines (onProgress).
function watchRun(id) {
  const r = current();
  if (!r) return null;
  let pending = '', said = '', sawStep = false;
  return {
    step(event) {
      sawStep = true;
      if (event?.kind === 'tool') r.act(fromTool(event.name, event.input));
      else if (event?.kind === 'think' || event?.kind === 'text') r.think();
    },
    // what the program writes (planner.js onText): the words for the person, once it starts writing them (reply-draft.js)
    text(chunk) {
      said = (said + String(chunk || '')).slice(-200000);
      const d = replyDraft.draftOf(said);
      if (d) r.draft(d);
    },
    progress(chunk) {
      if (id === 'claude' || sawStep) return;   // structured events already come through step()
      pending += String(chunk || '');
      const lines = pending.split('\n');
      pending = lines.pop().slice(-400);
      for (const l of lines) { const w = fromLine(l); if (w) r.act(w); }
    },
  };
}

module.exports = { track, current, signal, since, say, who, watchRun, reporter, fromTool, fromLine, GAP, DRAFT_GAP };
