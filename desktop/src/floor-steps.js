'use strict';
// The step checklist of a floor's conversation: the whole plan from the start, one line per step, each done / doing / waiting for
// the user / stuck / not started, under one plain sentence of what comes first or what it is on now (`lead`). Built from the ledgers the floor already keeps (research.js rounds, documents.js steps and paper
// chapters, the build request's outline and modules, the routine of an ops floor); it never asks an AI anything. The computer
// (renderer/floor-steps.js) and the phone draw the same list. The project 总管's conversation has no checklist.
//
//   floorSteps({ template, routine, rooms: [{ id, text, view?, research?, document?, running? }], key?, now? })
//     -> null | { request, title, lead, changed?, steps: [{ name, state: 'done'|'doing'|'wait'|'stuck'|'todo', since?, took?, fresh?, part?, tag? }],
//                 parts? }
//
// 具体步骤（2026-12-15 用户：「改代码这一块，改哪一个模块？……要细分到某一个步骤」）：开发层开工后一个模块一行（「做模块 2「登录页」」），
// 论文一章一行，研究层每轮的改配置、审改动、写结论、挑毛病各一行。这些行带 part（request-tuning.js 的 key：module:1、chapter:2、
// step:change），对这一步说过的 /model /effort 写在那一行的 tag 上；parts 列出这条需求能单独指定的步骤，/model /effort 的命令块
// 第一级就列它们（slash-commands.js next）。大纲还没开工时，模块不进步骤清单（那时只有「写大纲」「你确认大纲」），但照样进 parts。
//
// With a `key` (project folder + floor), the computer also remembers, while it runs, when each step it saw change began (`since`,
// for the step being done or waiting) and how long a finished one took (`took`, ms), and marks steps the plan gained since it was
// last seen (`fresh`, and `changed` on the list) for a quarter of an hour. Only what it saw happen: after a restart the times of
// steps already under way are unknown and left out rather than guessed.

const { STEP_WORDS } = require('./research');
const { swarmView } = require('./swarm-view');

const ROUND = ['change', 'review', 'run', 'analyze', 'critique'];
// A room whose data is collected by hand (research-records.js): the person enters each batch, then the same conclusion and critique.
const MANUAL_ROUND = ['collect', 'analyze', 'critique'];
const DOC_STEPS = { survey: ['比较方案', '独立复核', '交给上一层'], writing: ['起草定稿', '核稿', '交给上一层'] };
const line = (name, state) => ({ name: String(name).slice(0, 80), state });
// Steps before `at` are done, `at` has `now`, the rest are still to come.
const walk = (names, at, now) => names.map((n, i) => line(n, i < at ? 'done' : i === at ? now : 'todo'));

function research(s, running) {
  if (!s) return { title: '研究实验', steps: walk([STEP_WORDS.roadmap, '你确认路线图', ...ROUND.map(k => STEP_WORDS[k])], 0, running ? 'doing' : 'todo') };
  const ask = s.ask?.kind;
  const stuck = null;   // a stopped experiment is paused by the user, not stuck: its step stays to come
  if (!s.roadmap || !s.confirmed) {
    const head = [STEP_WORDS.roadmap, '你确认路线图'];
    const at = s.roadmap ? 1 : 0;
    const now = ask === 'stuck' ? 'stuck' : s.roadmap || ask === 'roadmap' ? 'wait' : stuck || (running ? 'doing' : 'todo');
    const steps = walk([...head, ...(s.roadmap?.collection === 'manual' ? MANUAL_ROUND : ROUND).map(k => STEP_WORDS[k])], at, now);
    if (at === 0) steps[at].progressLabel = '起草实验路线图';
    else if (s.roadmap.compliance) {
      try {
        if (!require('./research-compliance').validateCompliance(s.roadmap.compliance).ok) steps[at].progressLabel = '伦理与合规门禁';
      } catch { steps[at].progressLabel = '伦理与合规门禁'; } // An incomplete legacy declaration also needs a decision.
    }
    return { title: '实验路线图', steps };
  }
  const r = s.rounds?.at(-1);
  const order = s.roadmap.collection === 'manual' ? MANUAL_ROUND : ROUND;
  const names = order.map(k => STEP_WORDS[k]).concat('定下一轮');
  if (!r) return { title: '第 1 轮', steps: walk(names, 0, stuck || (running ? 'doing' : 'todo')) };
  const title = (r.n ? '第 ' + r.n + ' 轮' : '基线') + (r.title ? ' · ' + String(r.title).slice(0, 40) : '');
  if (s.status === 'done') return { title, steps: names.map(n => line(n, 'done')) };
  if (r.step === 'fork' && Array.isArray(r.fork?.children)) {   // several plans tried side by side (research-fork.js)
    const kids = r.fork.children, over = kids.filter(c => c.done || c.failed).length;
    const steps = [...kids.map(c => line('试「' + c.title + '」', c.done ? 'done' : c.failed ? 'stuck' : running || s.status === 'running' ? 'doing' : 'todo')),
      line('挑出最好的一个', 'todo'), line('定下一轮', 'todo')];
    const at = steps.findIndex(x => x.state === 'doing');
    if (at >= 0) steps[at].progressLabel = (r.n ? '第 ' + r.n + ' 轮' : '基线') + ' · ' + kids.length + ' 个方案同时在试（做完 ' + over + ' 个）';
    return { title: s.status === 'stopped' ? title + '（已暂停）' : title, steps };
  }
  const step = r.step === 'stuck' ? r.stuckAt : r.step;
  const at = step === 'decided' ? names.length - 1 : Math.max(0, order.indexOf(step));
  const now = r.step === 'stuck' || ask === 'stuck' ? 'stuck' : ask === 'paid' && step === 'run' ? 'wait'
    : ask === 'choose' || ask === 'transfer' || ask === 'collect' || (step === 'decided' && ask) ? 'wait' : stuck || (running || s.status === 'running' ? 'doing' : step === 'decided' ? 'wait' : 'todo');
  const steps = walk(names, at, now);
  if (now === 'wait' && step === 'run') steps[at].name = STEP_WORDS.run + '（等你批准花费）';
  const round = Number.isSafeInteger(r.n) && r.n > 0 ? '第 ' + r.n + ' 轮' : '基线';
  const variants = s.ablation?.variants;
  const variant = r.ablationId && Array.isArray(variants) ? variants.findIndex(v => v.id === r.ablationId) : -1;
  const prefix = variant >= 0 ? '消融变体 ' + (variant + 1) + '/' + variants.length : round;
  steps[at].progressLabel = prefix + ' · ' + steps[at].name;
  return { title: s.status === 'stopped' ? title + '（已暂停）' : title, steps };
}

// 深度研究 before a survey's comparison (documents.js researchFirst): one line ahead of the others while it is there.
const DEEP_BY = { gemini: 'Gemini Deep Research', chatgpt: 'ChatGPT Deep Research', perplexity: 'Perplexity Deep Research', antigravity: 'Antigravity 联网搜索' };
function deepLine(d) {
  const deep = d?.deep;
  if (!deep) return null;
  if (deep.status === 'running') return line(deep.by === 'gemini' ? '深度研究 · Gemini 在研究，一般 10 到 20 分钟'
    : deep.by === 'antigravity' ? '深度研究 · Deep Research 用不了，改用联网搜索' : '深度研究', 'doing');
  if (deep.by === 'gemini-member' && deep.status === 'waiting') {
    if (deep.memberState === 'connect') return line('连接 Gemini 会员浏览器扩展', 'wait');
    if (deep.memberState === 'blocked') return line('Gemini 会员调研需要处理' + (deep.reason ? ' · ' + deep.reason : ''), 'wait');
    return line('Gemini 会员调研 · ' + (deep.reason || '等网页返回报告'), 'doing');
  }
  if (deep.by === 'gemini-member' && deep.status === 'done') {
    return line(deep.source === 'extension' ? '深度研究 · 扩展已取回 Gemini 会员报告' : '深度研究 · 用户提供的 Gemini 会员报告', 'done');
  }
  if (deep.skipped) return line('Gemini 会员研究报告 · 你已跳过', 'done');
  if (deep.papersOnly) return line('按设置直接检索论文', 'done');
  if (deep.quick) return line('快速调研 · 直接检索文献', 'done');
  if (deep.status === 'done') return line('深度研究 · ' + (DEEP_BY[deep.by] || '已完成'), 'done');
  return line(deep.offline ? '深度研究 · 离线模式，跳过' : '深度研究 · 没做成，直接比较方案', 'done');
}

// 领域现状 (documents.js fieldFirst): reading the newest papers, then whether the direction is worth doing.
const VERDICT = { worth: '值得做', pivot: '建议换个角度', drop: '不值得做' };
function fieldLines(d) {
  const f = d?.field;
  if (!f || f.followup) return [];
  if (f.offline) return [line('读最新论文 · 离线模式，没法查论文库', 'done')];
  const searching = Object.entries(f.ai || {}).filter(([, state]) => state === 'start').map(([name]) => name.replace(/（.*$|联网搜索$/, '').trim());
  const reading = f.stage === 'read' && f.total ? '读最新论文 · 已读 ' + (f.read || 0) + ' / ' + f.total + ' 篇'
    : '读最新论文 · 在几个论文库里找' + (searching.length ? '，' + searching.join('、') + ' 在联网搜' : '');
  if (f.status === 'running') return f.stage === 'judge'
    ? [line('读最新论文 · 实际读了 ' + (f.read ?? f.total ?? 0) + ' 篇', 'done'), line('判断值不值得做', 'doing')]
    : [line(reading, 'doing'), line('判断值不值得做', 'todo')];
  if (f.status === 'failed') return [line('读最新论文', 'stuck'), line('判断值不值得做', 'todo')];
  const read = line('读最新论文 · 读了 ' + (f.read ?? f.papers ?? 0) + ' 篇（全文 ' + (f.fulltext || 0) + ' 篇）', 'done');
  if (f.status === 'asked') return [read, line('判断值不值得做 · ' + (f.thin ? '没读到论文，证据不足' : VERDICT[f.verdict] || '') + '，等你决定', 'wait')];
  if (f.status === 'stopped') return [read, line('判断值不值得做 · 你决定先不做', 'done')];
  return [read, line('判断值不值得做 · ' + (f.answer === 'go' ? '你决定继续' : VERDICT[f.verdict] || '已判断'), 'done')];
}

function document(template, d, running) {
  const out = documentSteps(template, d, running);
  if (template !== 'survey' || d?.paper) return out;
  const head = [deepLine(d), ...fieldLines(d)].filter(Boolean);
  if (!head.length) return out;
  if (head.some(st => ['doing', 'wait', 'stuck'].includes(st.state))) out.steps = out.steps.map(st => (st.state === 'done' ? st : line(st.name, 'todo')));
  return { ...out, steps: [...head, ...out.steps] };
}

// Summary chapters (摘要、结论…) are written last, from the others (paper-work.js SUMMARY): same list.
const SUMMARY_CHAPTER = /^(?:摘要|内容提要|abstract|总结|结论|结语|结论与展望|总结与展望|conclusions?|summary)$/i;
function documentSteps(template, d, running) {
  const names = DOC_STEPS[template] || DOC_STEPS.survey;
  const busy = running || d?.status === 'running';
  if (!d) return { title: template === 'writing' ? '写作' : '调研', steps: walk(names, 0, busy ? 'doing' : 'todo') };
  const p = d.paper;
  if (p?.sections?.length) {   // a paper: one line per chapter, then hand-over
    const all = [...p.sections.map(c => '写「' + c.title + '」'), '汇总成稿，交给上一层'];
    if (d.status === 'done') return { title: '论文', steps: all.map(n => line(n, 'done')) };
    const now = d.status === 'waiting' ? (p.sections[p.index]?.proof?.decision === 'REVIEW' ? 'wait' : 'stuck') : busy ? 'doing' : 'todo';
    // Chapters are written side by side (paper-work.js writeChapters): each line shows its own chapter, not just its place.
    // While they run, the first chapter still to do may be one that waits (a summary waits for the others): lead with one being written.
    const writing = new Set(busy && Array.isArray(p.active) ? p.active : []);
    const first = Math.min(p.index, all.length - 1);
    const at = now === 'doing' && writing.size && !writing.has(first) ? Math.min(...writing) : first;
    const signed = sec => Boolean(sec.reviewer && sec.proofIdentity);
    const steps = all.map((n, i) => {
      if (i === first && i !== at) return line(n, 'todo');
      const sec = p.sections[i];
      if (i === at) return line(n, now);
      if (sec ? signed(sec) : false) return line(n, 'done');
      if (writing.has(i)) return Object.assign(line(n, 'doing'), { progressLabel: sec.body ? '核稿' : '起草定稿' });
      // A summary chapter before the current one is not done until signed off: it waits for the others even when a later chapter
      // stopped (2026-12-15 第八次实测: 「写摘要」 was ticked while its lane said 「等前章汇总」).
      return line(n, i < at && !(sec && SUMMARY_CHAPTER.test(String(sec.title || '').trim().replace(/^[一二三四五六七八九十\d]+[、.．\s]*/, ''))) ? 'done' : 'todo');
    });
    const active = steps[at], c = p.sections[at];
    if (now === 'wait') active.name += '（等你核对几句）';
    active.progressLabel = now === 'wait' ? '证据与图表核查' : !c ? '汇总成稿' : c.body ? '核稿' : '起草定稿';
    const together = steps.filter(st => st.state === 'doing').length;
    return { title: '论文 · ' + p.sections.length + ' 章' + (together > 1 ? ' · ' + together + ' 章同时在写' : ''), steps };
  }
  if (d.status === 'done') return { title: template === 'writing' ? '写作' : '调研', steps: names.map(n => line(n, 'done')) };
  const at = d.step === 'publish' ? 2 : d.step === 'review' ? 1 : 0;
  const now = d.status === 'waiting' ? (d.waitingForTicket ? 'wait' : 'stuck') : busy ? 'doing' : 'todo';
  const steps = walk(names, at, now);
  if (at === 0 && d.drafts > 0) steps[0].name += '（第 ' + (d.drafts + 1) + ' 稿）';
  return { title: template === 'writing' ? '写作' : '调研', steps };
}

// One line per module while the work runs: done, waiting for the user's acceptance, stuck, being written or checked, or to come.
const AI_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', gemini: 'Gemini', grok: 'Grok', glm: 'GLM', kimi: 'Kimi', deepseek: 'DeepSeek' };
const MODULE_STATE = { done: 'done', accepting: 'wait', failed: 'stuck' };
const moduleName = m => '做模块 ' + (m.index + 1) + (m.name ? '「' + String(m.name).slice(0, 24) + '」' : '');
function moduleLines(v, running, workerSteps) {
  const live = new Map();
  for (const w of workerSteps || []) if (Number.isInteger(w?.module) && !live.has(w.module)) live.set(w.module, w);
  return v.modules.map(m => {
    const w = live.get(m.index);
    const l = line(moduleName(m), MODULE_STATE[m.state] || (w ? 'doing' : 'todo'));
    if (l.state === 'wait') l.name += '（等你验收）';
    if (w && l.state === 'doing') {
      l.progressLabel = (w.kind === 'review' ? '检查' : '编写') + '模块 ' + (m.index + 1);
      if (w.provider) l.who = (AI_NAMES[w.provider] || String(w.provider)) + (w.kind === 'review' ? ' 在查' : ' 在写');
    }
    else if (l.state === 'todo' && m.state === 'reviewing') l.name += '（写好了，等检查）';
    l.part = 'module:' + m.index;
    return l;
  });
}

// A build request: outline, the user's OK, the modules, acceptance, into the project (or GitHub).
function build(v, running, workerSteps = []) {
  if (!v) return null;
  const github = Boolean(v.pr) || v.stage === 'merge' || /GitHub/.test(v.words || '');
  const started = Array.isArray(v.modules) && v.modules.length && v.modules.every(m => Number.isInteger(m?.index) && m.state !== 'planned');
  if (v.stage === 'working' && started) {   // the modules themselves, each with its own state
    return { steps: [line('写大纲', 'done'), line('你确认大纲', 'done'), ...moduleLines(v, running, workerSteps),
      line(github ? '合并进 GitHub' : '放进项目', 'todo')] };
  }
  const names = ['写大纲', '你确认大纲', v.total ? '写代码 · ' + v.done + ' / ' + v.total + ' 个模块' : '写代码', '检查和验收',
    github ? '合并进 GitHub' : '放进项目'];
  const need = v.need?.kind || '';
  switch (v.stage) {
    case 'planning': return { steps: walk(names, 0, running ? 'doing' : 'todo') };
    case 'outline': return { steps: walk(names, 1, 'wait') };
    case 'approved': return { steps: walk(names, 2, running ? 'doing' : 'todo') };
    case 'working': {
      const at = v.done >= v.total && v.total ? 3 : 2;
      return { steps: walk(names, at, /fail/.test(need) ? 'stuck' : /accept/.test(need) ? 'wait' : running ? 'doing' : 'todo') };
    }
    case 'finished': return { steps: walk(names, 4, 'wait') };
    case 'merge': return { steps: walk(names, 4, 'wait') };
    case 'applied': return { steps: names.map(n => line(n, 'done')) };
    default: return null;
  }
}

const ROUTINE = { checking: 0, working: 1, done: 3, skipped: 3 };
const ROUTINE_WORK = { checking: 0, working: 1, started: 3, skipped: 3 };
function routine(r) {
  if (r.schedule?.action === 'work') {   // 例行任务按时开工 (routine-work.js)
    const names = ['等到约好的时间', '看看要不要做', '新建需求并规划', '已开工'];
    if (r.status === 'paused') return { title: '例行任务（已暂停）', steps: walk(names, 0, 'todo') };
    if (r.status === 'waiting') return { title: '例行任务', steps: walk(names, 2, 'stuck') };
    const at = ROUTINE_WORK[r.status];
    if (at === 3) return { title: '例行任务', steps: names.map(n => line(n, 'done')) };
    return { title: '例行任务', steps: at === undefined ? walk(names, 0, 'doing') : walk(names, at + 1, 'doing') };
  }
  const names = ['等到约好的时间', '查有没有新变化', '整理简报', '报告更新'];
  if (r.status === 'paused') return { title: '例行检查（已暂停）', steps: walk(names, 0, 'todo') };
  if (r.status === 'waiting') return { title: '例行检查', steps: walk(names, 1, 'stuck') };
  const at = ROUTINE[r.status];
  if (at === 3) return { title: '例行检查', steps: names.map(n => line(n, 'done')) };
  return { title: '例行检查', steps: at === undefined ? walk(names, 0, 'doing') : walk(names, at + 1, 'doing') };
}

const finished = room => Boolean(room.done);
// The request the floor is on now: one waiting for the user, else one running, else the newest unfinished, else the newest.
function current(rooms) {
  return rooms.find(r => r.need) || rooms.find(r => r.running) || [...rooms].reverse().find(r => !finished(r)) || rooms.at(-1) || null;
}

// A step's name without its live detail ("写代码 · 1 / 3 个模块" is still 写代码, "写「方法」（等你核对几句）" still 写「方法」):
// what the lead sentence says and what the timings are kept by.
const base = name => String(name).split(' · ')[0].replace(/（[^）]*）$/, '').trim();

// One sentence over the list, in the voice of the floor: what comes first and after, or what it is on now and what is next.
function lead(steps) {
  const i = steps.findIndex(s => s.state !== 'done');
  if (i < 0) return '全部做完了。';
  const s = steps[i], next = steps.slice(i + 1).find(x => x.state !== 'done');
  const then = next ? base(next.name) : '';
  if (s.state === 'wait') return '等你处理「' + base(s.name) + '」' + (then ? '，之后接着' + then : '') + '。';
  if (s.state === 'stuck') return '「' + base(s.name) + '」卡住了，需要你看一下。';
  if (s.state === 'doing') return '正在' + base(s.name) + (then ? '，接下来' + then : '') + '。';
  return (i === 0 ? '还没开始：先' : '暂停在这里：下一步') + base(s.name) + (then ? '，再' + then : '') + '。';
}

// What the computer saw of each floor's steps while it runs (never written to disk): key -> { request, title, steps: { base: { state,
// since, start, took } }, fresh: { base: at } }.
const FRESH_MS = 15 * 60000, KEEP = 400;
const seen = new Map();
const LIVE = new Set(['doing', 'wait', 'stuck']);
function track(key, out, now) {
  const prev = seen.get(key);
  const first = !prev || prev.request !== out.request;
  const rec = first ? { request: out.request, title: base(out.title), steps: {}, fresh: {} } : prev;
  // a research floor's next round: another title over the same step names, which start over
  const restart = !first && rec.title !== base(out.title) && out.steps.every(step => rec.steps[base(step.name)]);
  if (restart) { rec.title = base(out.title); rec.fresh = {}; for (const k in rec.steps) { const st = rec.steps[k]; st.took = null; st.start = null; } }
  const names = new Set();
  out.steps = out.steps.map(step => {
    const b = base(step.name);
    names.add(b);
    let st = rec.steps[b];
    if (!st) {
      st = rec.steps[b] = { state: step.state, observedAt: now, since: first ? null : now, start: !first && LIVE.has(step.state) ? now : null, took: null };
      if (!first && !restart) rec.fresh[b] = now;
    } else if (st.state !== step.state) {
      if (LIVE.has(step.state) && !st.start && st.state === 'todo') st.start = now;
      if (step.state === 'done' && st.start != null) st.took = now - st.start;
      if (step.state === 'todo') { st.start = null; st.took = null; }
      st.state = step.state;
      st.since = now;
    }
    const extra = {};
    if (LIVE.has(step.state) && st.since != null) extra.since = st.since;
    if (LIVE.has(step.state) && st.since == null && step.since == null) extra.observedAt = st.observedAt;
    if (step.state === 'done' && st.took != null) extra.took = Math.max(0, st.took);
    if (rec.fresh[b] && now - rec.fresh[b] < FRESH_MS) extra.fresh = true;
    return { ...step, ...extra };
  });
  for (const k of Object.keys(rec.steps)) if (!names.has(k)) { delete rec.steps[k]; delete rec.fresh[k]; }
  seen.delete(key);
  seen.set(key, rec);
  if (seen.size > KEEP) seen.delete(seen.keys().next().value);
  const added = Object.values(rec.fresh).filter(at => now - at < FRESH_MS);
  if (added.length) out.changed = Math.max(...added);
  return out;
}

// Which line is which step (part), the /model /effort said for it (tag), and the steps of this request that can be named on their
// own: [{ value, title, note, part, check? }] (value is what /model takes: 「模块2」「第3章」「改配置」).
const RESEARCH_PARTS = { roadmap: STEP_WORDS.roadmap, change: STEP_WORDS.change, review: STEP_WORDS.review, analyze: STEP_WORDS.analyze, critique: STEP_WORDS.critique };
const STATE_WORD = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
function annotate(template, steps, room) {
  const sections = room.document?.paper?.sections;
  steps.forEach((st, i) => {
    if (st.part) return;
    if (template === 'research') {
      const id = Object.keys(RESEARCH_PARTS).find(k => RESEARCH_PARTS[k] === base(st.name));
      if (id) st.part = 'step:' + id;
    } else if ((template === 'writing' || template === 'survey') && Array.isArray(sections) && i < sections.length && /^写「/.test(st.name)) st.part = 'chapter:' + i;
  });
  const tags = room.tuningParts || {};
  const parts = [];
  for (const st of steps) {
    if (!st.part) continue;
    const mine = [tags[st.part], tags[st.part + ':check'] ? '检查 ' + tags[st.part + ':check'] : ''].filter(Boolean).join(' · ');
    if (mine) st.tag = mine.slice(0, 60);
    const m = /^(module|chapter):(\d+)$/.exec(st.part);
    parts.push({ part: st.part, value: m ? (m[1] === 'module' ? '模块' + (Number(m[2]) + 1) : '第' + (Number(m[2]) + 1) + '章') : base(st.name),
      title: (m?.[1] === 'chapter' ? '第 ' + (Number(m[2]) + 1) + ' 章' + base(st.name).replace(/^写/, '') : base(st.name).replace(/^做/, '')).slice(0, 40), note: [STATE_WORD[st.state] || '', mine].filter(Boolean).join(' · '), ...(m ? { check: true } : {}) });
  }
  // modules of an outline not started yet (or still waiting for the OK): nameable before the work begins
  const v = room.view;
  if (template !== 'research' && template !== 'writing' && template !== 'survey' && !parts.length && Array.isArray(v?.modules)) {
    for (const m of v.modules.slice(0, 40)) {
      if (!Number.isInteger(m?.index)) continue;
      const key = 'module:' + m.index;
      const mine = [tags[key], tags[key + ':check'] ? '检查 ' + tags[key + ':check'] : ''].filter(Boolean).join(' · ');
      parts.push({ part: key, value: '模块' + (m.index + 1), title: moduleName(m).replace(/^做/, ''), note: ['还没开工', mine].filter(Boolean).join(' · '), check: true });
    }
  }
  return parts.slice(0, 40);
}

function floorSteps({ template, routine: r, rooms = [], key = null, now = Date.now(), maxParallel = null, machineOf = null }) {
  let out = null;
  if (template === 'ops' && r) out = { request: null, ...routine(r) };
  else {
    const room = current(rooms);
    if (!room) return null;
    if (template === 'research') out = research(room.research, room.running);
    else if (template === 'survey' || template === 'writing') out = document(template, room.document, room.running);
    else out = build(room.view, room.running, room.workerSteps);
    if (!out) return null;
    const parts = annotate(template, out.steps, room);
    const text = String(room.text || '').replace(/\s+/g, ' ').trim();
    const machine = template === 'research' && room.research?.machine && typeof machineOf === 'function'
      ? machineOf(room.research.machine) : null;
    const sv = swarmView({
      template, swarm: room.swarm, maxParallel, view: room.view,
      workerSteps: room.workerSteps || [], document: room.document,
      research: room.research, machine, running: room.running,
      usage: room.swarmUsage || null, scope: room.swarmScope || null,
    });
    // /swarm N（swarm-view.js）和 /model /effort /plan（request-tuning.js label）由页面以徽章与并行轨道呈现
    out = {
      request: room.id,
      title: out.title || (text.length > 24 ? text.slice(0, 23) + '…' : text),
      steps: out.steps,
      ...(room.swarm ? { swarm: room.swarm } : {}),
      ...(sv ? { swarmView: sv } : {}),
      ...(room.tuning ? { tuning: String(room.tuning).slice(0, 60) } : {}),
      ...(parts.length ? { parts } : {}),
    };
  }
  out.lead = lead(out.steps);
  return key ? track(String(key), out, now) : out;
}

module.exports = { floorSteps, lead };
