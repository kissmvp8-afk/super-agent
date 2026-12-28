'use strict';
// 并行过程卡的数据（2026-12-23）：分几路同时做的活 → renderer/run-card.js 画的一份样子（格式见那边开头）。纯函数，只搬账上有的，
// 没有的就不写：没报来源数就没有来源数，结论里没标出处的理由就不连到哪一路。
//   survey(doc) -> run | null    doc：documents.js 里的调研文稿（field / fieldStopped、prismaSearch、prismaScreening）
//   build(view, on)              view.modules 的 log / beside（local_work.py _module_details）：真有两个模块同时做过才有卡
//   writing(doc, on)             paper.sections[].log（paper-work.js chapterStep）、paper.run：真有两章同时写过才有卡
//   research(state, on) -> [run] 每一轮同时试的几个方案（round.fork）、同时复现的几个种子（round.run.batch），旧的在前
//   of(template, { view, document, research }, on) -> [run]    on：{ running, held }，held = 你说过停下
//   serial(template, steps, room, on) -> run | null    一件接一件做的活也是这张卡（2026-12-24 用户「以后汇报都用这个吧」）：一步一行，
//                                steps 是 floor-steps.js 算好的那份清单；room：{ id, text, view?, document?, research?, activity?, tokens?, startedAt?, endedAt?, summary?, planning? }
//   speak(run, said) -> run      正在写的话和动作（live-words.js of）挂到它属于的那一步上：lane.say；在汇总的那一段挂在 run.say
//   card(template, room, steps(), on) -> [run]    一条需求的卡，旧的在前：几路同时做时是并行卡，其余时候是一步一行的
const { INDEX_NAMES } = require('./field-papers');
const { unreadWords } = require('./public-document');
const { aiLabel } = require('./swarm-view');
const fork = require('./research-fork');
const { primaryMetric } = require('./research-report');
const { operationName } = require('./document-operations');
const figures = require('./run-figures');

const SITES = { github_repos: 'GitHub 仓库', github_issues: 'GitHub 议题', github_awesome: 'GitHub 清单', github_datasets: 'GitHub 数据集', gitlab: 'GitLab',
  hf_models: 'Hugging Face 模型', hf_datasets: 'Hugging Face 数据集', hn: 'Hacker News', stackoverflow: 'Stack Overflow', reddit: 'Reddit', npm: 'npm', pypi: 'PyPI',
  crates: 'crates.io', uspto_patents: '美国专利', sec_edgar: 'SEC 公告', wikipedia: '维基百科', wikipedia_zh: '中文维基百科' };
const VERDICT = { worth: '值得做', pivot: '建议换个角度', drop: '不建议做' };
const clip = (v, n) => { const a = Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
const ms = date => { const n = Date.parse(date); return Number.isFinite(n) ? n : null; };

// One line per library or site, however many words were asked of it
function searched(events, names, busy) {
  const by = new Map();
  for (const e of events) {
    const name = names[e.database];
    if (!name) continue;
    const at = by.get(name) || { ok: false, n: 0, bad: 0 };
    if (e.status === 'searched' || e.status === 'cache') { at.ok = true; at.n += Number(e.retrieved) || 0; } else if (e.status === 'failed') at.bad += 1;
    by.set(name, at);
  }
  const rows = [...by].filter(([, v]) => v.ok || v.bad);
  const steps = rows.map(([name, v]) => (v.ok ? { id: name, icon: 'search', text: name + ' 找到 ' + v.n + ' 条', state: 'done' } : { id: name, icon: 'alert', text: name + ' 连不上', state: 'bad' }));
  if (busy) steps.push({ id: 'now', icon: 'search', text: rows.length ? '等其他几处返回' : '正在查', state: 'now' });
  return { steps, answered: rows.filter(([, v]) => v.ok).length, n: rows.reduce((s, [, v]) => s + v.n, 0) };
}

function survey(d) {
  const f = d?.field || d?.fieldStopped;
  if (d?.template !== 'survey' || !f || !f.startedAt || f.followup || f.offline) return null;
  const stopped = !d.field, finished = ['done', 'asked', 'stopped'].includes(f.status), failed = f.status === 'failed';
  const judging = f.stage === 'judge' || f.stage === 'collision', live = !stopped && !finished && !failed;
  const fixing = f.live?.trail?.some(t => t.id === 'measure' && t.state === 'doing') ? '在' + f.live.step : '';   // 数字对不上：写明在查哪一处、改哪一处
  const endedAt = live ? null : f.endedAt || f.at || null, stages = f.stages || {};
  const mine = e => { const at = ms(e.date); return at !== null && at >= f.startedAt && (!endedAt || at <= endedAt + 1000); };
  const events = (Array.isArray(d.prismaSearch) ? d.prismaSearch : []).filter(mine);
  const finding = live && f.stage === 'find', cut = stopped || failed, state = stage => (f.stage !== stage || finished ? 'done' : live ? 'busy' : 'dropped');   // cut short in the middle of it
  const lanes = [];
  const lane = (id, title, names, unit) => {
    const own = events.filter(e => names[e.database]);
    if (!own.length) return;
    const got = searched(own, names, finding), last = Math.max(...own.map(e => ms(e.date)));
    lanes.push({ id, title, state: !finding && !got.answered ? 'failed' : state('find'), startedAt: f.searchAt || f.startedAt, ...(finding ? {} : { endedAt: last }), steps: got.steps,
      ...(finding ? {} : { end: got.answered ? got.answered + ' 处' + unit + '，找到 ' + got.n + ' 条' : '都没连上' }) });
  };
  lane('papers', '查论文库', INDEX_NAMES, '论文库');
  lane('sites', '查代码、数据和讨论', Object.fromEntries(Object.entries(SITES).filter(([id]) => !INDEX_NAMES[id])), '网站');
  for (const t of Array.isArray(f.searchTeam) ? f.searchTeam : []) {
    if (!t?.provider) continue;
    const busy = live && t.status === 'working', words = Array.isArray(t.queries) ? t.queries : [];
    const st = busy ? 'busy' : t.dropped || (!busy && t.status === 'working') ? 'dropped' : t.status === 'failed' ? 'failed' : 'done';
    lanes.push({ id: 'ai:' + (t.name || t.provider), part: 'ai:' + t.name, title: t.angle ? clip(t.angle, 40) : '联网搜', ai: t.provider, state: st, startedAt: t.startedAt || null,
      ...(busy ? { canDrop: true } : { endedAt: t.startedAt && Number.isFinite(t.elapsed) ? t.startedAt + t.elapsed : endedAt }),
      steps: (words.length ? words : ['这个课题']).slice(0, 6).map((q, i) => ({ id: 'q' + i, icon: 'web', text: '搜「' + clip(q, 48) + '」', state: busy ? 'now' : 'done' })),
      ...(busy ? {} : { end: st === 'done' ? '找到 ' + (t.count || 0) + ' 条' : st === 'dropped' ? (/没再等/.test(t.error || '') ? '太久没回，先放下了' : cut && t.status === 'working' ? '没查完就停了' : '先放下了') : '没搜成' + (t.error ? '：' + clip(t.error, 80) : '') + '。用别的几路的结果' }) });
  }
  if (stages.read) {
    const busy = live && f.stage === 'read', notes = (Array.isArray(d.prismaScreening) ? d.prismaScreening : []).filter(mine).filter(n => n.depth && n.depth !== '未读到');
    const steps = notes.map((n, i) => ({ id: 'p' + i, icon: 'read', text: clip(n.title || n.source, 64), state: 'done' }));
    const read = f.read || 0, unread = unreadWords(f.unread);
    if (busy) steps.push({ id: 'now', icon: 'read', text: '在读原文，读完 ' + read + (f.total ? ' / ' + f.total : '') + ' 篇', state: 'now' });
    lanes.push({ id: 'read', title: '读论文', state: state('read'), startedAt: stages.read, ...(busy ? {} : { endedAt: stages.judge || endedAt || Date.now(), end: '读了 ' + read + ' 篇' + (f.fulltext ? '，' + f.fulltext + ' 篇是全文' : '') + (unread ? '。没读到原文的：' + unread : '') }), steps });
  }
  if (lanes.length < 2 && !(live && !judging)) return null;
  const refs = text => (/\[\d+\]/.test(text) && lanes.some(l => l.id === 'read') ? { lane: 'read' } : {});
  const points = [...(f.done || []).slice(0, 2), ...(f.gaps || []).slice(0, 2)].map(t => ({ text: clip(t, 160), ...refs(String(t)) }));
  if (f.suggestion && f.verdict === 'pivot') points.push({ text: '可以改成：' + clip(f.suggestion, 160) });
  return { key: 'survey:' + d.request + ':' + f.startedAt, request: d.request, icon: 'search', title: '调研', sub: '几路同时查', question: clip(d.goal, 120),
    split: '拆成 ' + lanes.length + ' 路同时查',
    state: stopped ? 'stopped' : failed ? 'failed' : finished ? 'done' : judging ? 'write' : lanes.length ? 'run' : 'plan',
    ...(live && judging ? { words: f.stage === 'collision' ? '在查有没有人做过' : fixing || '在判断值不值得做' } : {}),
    startedAt: f.startedAt, ...(endedAt ? { endedAt } : {}), unit: '来源', ...(Number.isFinite(f.found) ? { sources: f.found } : {}),
    ...(f.tokens ? { tokens: f.tokens } : {}), lanes, ...(finished ? { full: true } : {}),
    ...(finished && f.verdict ? { answer: { title: f.thin ? '证据不够' : VERDICT[f.verdict] || '结论', lead: clip(f.reason, 400), points } } : {}) };
}

// ---- 开发、写作、实验
const STOPPED = '没做完就停了';
const spans = steps => steps.map(s => [s.at, s.end || Infinity]);
// did two of these lists of steps ever go on at the same time
const together = lists => { const all = lists.flatMap((l, i) => spans(l).map(([a, b]) => ({ i, a, b }))).sort((x, y) => x.a - y.a);
  return all.some((x, n) => all.slice(n + 1).some(y => y.i !== x.i && y.a < x.b)); };
const lastEnd = lanes => Math.max(0, ...lanes.map(l => l.endedAt || 0)) || null;
// what a lane that is not over says once the whole thing stands still
const rest = l => (l.state === 'busy' || l.state === 'wait' ? { ...l, state: 'dropped', end: l.startedAt ? STOPPED : '还没开始', steps: l.startedAt ? l.steps : [] } : l);
function parallel(base, lanes, { done, on, need, endedAt, answer }) {
  const state = done ? 'done' : on.running || need ? 'run' : 'stopped';
  const shown = state === 'stopped' ? lanes.map(rest) : lanes;
  return { ...base, state, lanes: shown, split: base.split || '拆成 ' + lanes.length + ' 路同时做',
    ...(state === 'run' && !on.running ? { words: '等你处理', canStop: false } : state === 'run' && on.held ? { words: '正在停' } : {}),
    ...(state !== 'run' ? { endedAt: endedAt || lastEnd(lanes) || base.startedAt } : {}), ...(state === 'done' && answer ? { answer } : {}) };
}
// whose face the lane carries: who is on it now; once it is over, who wrote it
const faceOf = (log, state) => (state === 'busy' ? log.at(-1) : log.filter(s => s.write).at(-1) || log.at(-1)).ai;
// one written-then-checked step list: [{ write, ai, at, end, ok, cut, note }]
function checked(log, words) {
  let n = 0;
  return log.map((s, i) => {
    if (s.write) n += 1;
    const who = aiLabel(s.ai), now = !s.end;
    const text = s.write ? (n + (s.before || 0) > 1 || (i === 0 && s.again) ? '按意见改' : words.write) : now ? who + ' 在' + words.check : s.cut ? words.check + '停下了' : s.ok ? who + ' ' + words.check + '通过' : '退回' + (s.note ? '：' + clip(s.note, 60) : '');
    return { id: 's' + s.at, icon: s.write ? words.icon : 'check', text: s.write && !now && !s.ok && !s.cut ? text + '，没做成' : text, state: now ? 'now' : s.ok || s.cut ? 'done' : 'bad' };
  });
}

const over = m => m.state === 'done';
// one module: written, checked, sent back, as its log says
function moduleLane(m, list, on) {
  const log = (m.log || []).map(s => ({ write: s.kind === 'write', again: s.round > 1, ai: s.ai, at: Math.round(s.at * 1000), end: s.end ? Math.round(s.end * 1000) : on.running ? null : Math.round(s.at * 1000),
    ok: s.outcome === 'ok', cut: s.outcome === 'stopped' || (!s.end && !on.running), note: s.outcome === 'changes' ? s.said : '' }));
  const last = log.at(-1), going = Boolean(last && !last.end), ahead = (m.after || []).map(i => list.find(x => x.index === i)).filter(x => x && !over(x));
  const state = over(m) ? 'done' : m.state === 'failed' ? 'failed' : going ? 'busy' : m.state === 'accepting' || !log.length ? 'wait' : 'busy';
  const steps = log.length ? checked(log, { write: '写代码', check: '检查', icon: 'code' }) : state === 'wait' ? [{ id: 'wait', icon: 'more', text: ahead.length ? '等' + ahead.slice(0, 2).map(x => '「' + clip(x.name, 14) + '」').join('') + '做完' : '排队中', state: 'done' }] : [];
  return { id: 'm' + m.index, part: 'module:' + m.index, title: clip(m.name, 40), state, ...(last ? { ai: faceOf(log, state), startedAt: log[0].at } : {}), ...(m.log_before ? { earlier: m.log_before } : {}), ...(last?.end && state !== 'busy' ? { endedAt: last.end } : {}), steps,
    ...(state === 'done' ? { end: clip(m.wrote, 60) || '做好了' } : state === 'failed' ? { end: '几次没过，等你看一下' } : m.state === 'accepting' ? { end: '写好了，等你验收' } : {}) };
}
function build(v, on = {}) {
  const list = Array.isArray(v?.modules) ? v.modules : [];
  if (list.length < 2 || !list.some(m => m.beside)) return null;
  const need = Boolean(v.need) || list.some(m => m.state === 'accepting' || m.state === 'failed');
  const lanes = list.map(m => moduleLane(m, list, on));
  const all = list.reduce((s, m) => s + (m.criteria || 0), 0), passed = list.reduce((s, m) => s + (m.passed || 0), 0);
  const starts = lanes.map(l => l.startedAt).filter(Boolean);
  return parallel({ key: 'build:' + v.id, request: v.id, icon: 'code', title: '开发', sub: '几个模块同时做', question: clip(v.text, 120), split: '拆成 ' + lanes.length + ' 个模块',
    startedAt: v.startedAt || Math.min(...starts), ...(v.spentAI?.tokens ? { tokens: v.spentAI.tokens } : {}) }, lanes,
  { done: ['finished', 'merge', 'applied'].includes(v.stage), on, need, endedAt: v.finishedAt || null,
    answer: { title: lanes.length + ' 个模块都做好了', lead: all ? '验收一共 ' + all + ' 条，查过 ' + Math.min(passed, all) + ' 条通过。' : '', points: [] } });
}

// one chapter: drafted, checked, sent back
function chapterLane(c, i, log0, { writing, done }) {
  const log = log0.map(s => ({ write: s.phase !== 'review', ai: s.ai, at: s.at, end: s.end || (writing ? null : s.at), ok: Boolean(s.ok), cut: Boolean(s.cut) || (!s.end && !writing), note: s.note }));
  const last = log.at(-1), signed = done || Boolean(c.reviewer && c.proofIdentity);
  const state = writing ? 'busy' : signed ? 'done' : log.length ? 'failed' : 'wait';
  const stopped = state === 'failed' && last.cut;
  return { id: 'c' + i, part: 'chapter:' + i, title: clip(c.title || '第 ' + (i + 1) + ' 章', 40), state: stopped ? 'dropped' : state, ...(last ? { ai: faceOf(log, state), startedAt: log[0].at } : {}), ...(last?.end && state !== 'busy' ? { endedAt: last.end } : {}),
    steps: log.length ? checked(log, { write: '起草', check: '核稿', icon: 'write' }) : state === 'wait' ? [{ id: 'wait', icon: 'more', text: '等前面几章', state: 'done' }] : [],
    ...(state === 'done' ? { end: c.body ? '定稿，' + Array.from(String(c.body).replace(/\s/g, '')).length + ' 字' : '定稿' } : stopped ? { end: STOPPED } : state === 'failed' ? { end: '停在这一章' } : {}) };
}
function writing(d, on = {}) {
  const p = d?.paper, from = p?.run?.at;
  if (!from || !Array.isArray(p.sections) || p.sections.length < 2) return null;
  const logs = p.sections.map(c => (Array.isArray(c?.log) ? c.log : []).filter(s => s.at >= from));
  if (!together(logs)) return null;
  const done = Boolean(p.run.endedAt), active = new Set(on.running && Array.isArray(p.active) ? p.active : []);
  const lanes = p.sections.map((c, i) => chapterLane(c, i, logs[i], { writing: active.has(i), done }));
  return parallel({ key: 'writing:' + d.request + ':' + from, request: d.request, icon: 'write', title: '写作', sub: '几章同时写', question: clip(d.goal, 120), split: '分成 ' + lanes.length + ' 章',
    startedAt: from }, lanes, { done, on, need: !on.held && d.status === 'waiting', endedAt: p.run.endedAt, answer: { title: lanes.length + ' 章都定稿了', lead: '', points: [] } });
}

const TRIAL = { change: ['code', '改配置'], review: ['check', '审改动'], run: ['test', '跑训练'], analyze: ['read', '看结果'], critique: ['think', '挑毛病'] };
function trials(s, r, on) {
  const kids = r.fork.children, metric = primaryMetric(s), over = r.step !== 'fork';
  const lanes = kids.map((c, i) => {
    const state = c.failed ? 'failed' : c.done || over ? 'done' : c.log?.length ? 'busy' : 'wait', log = c.log || [];
    return { id: 'k' + i, part: 'kid:' + i, title: clip(c.title, 40), state, ...(c.provider || c.who ? { ai: c.provider || c.who } : {}), ...(log.length ? { startedAt: log[0].at } : {}), ...(c.endedAt ? { endedAt: c.endedAt } : {}),
      steps: log.length ? log.map((x, n) => ({ id: 's' + x.at, icon: (TRIAL[x.step] || ['more'])[0], text: (TRIAL[x.step] || [0, '处理问题'])[1], state: state === 'busy' && n === log.length - 1 ? 'now' : 'done' }))
        : state === 'wait' ? [{ id: 'wait', icon: 'more', text: '排队中', state: 'done' }] : [],
      ...(state === 'failed' ? { end: '没做完：' + clip(c.failed, 50) } : state === 'done' ? { end: (c.chosen ? '采用，' : '') + fork.result(c, metric) } : {}) };
  });
  const top = kids.findIndex(c => c.chosen);
  return parallel({ key: 'fork:' + s.request + ':' + r.fork.at, request: s.request, icon: 'test', title: '实验', sub: '第 ' + r.n + ' 轮', question: clip(s.goal, 120), split: '同时试 ' + kids.length + ' 个方案', startedAt: r.fork.at }, lanes,
    { done: over, on, need: !on.held && s.status === 'waiting', endedAt: r.fork.endedAt, answer: top < 0 ? null : { title: '采用「' + clip(kids[top].title, 40) + '」', lead: '', points: [] } });
}
function seeds(s, r, on) {
  const all = r.run.batch, over = Boolean(r.run.endedAt);
  const lanes = all.map(it => {
    const state = it.failed ? 'failed' : it.data || it.ok ? 'done' : it.job ? 'busy' : 'wait';
    return { id: 'n' + it.seed, title: '种子 ' + it.seed, state, ...(it.startedAt ? { startedAt: it.startedAt } : {}), ...(it.startedAt && Number.isFinite(it.elapsedMs) ? { endedAt: it.startedAt + it.elapsedMs } : {}),
      steps: [state === 'wait' ? { id: 'wait', icon: 'more', text: '排队中', state: 'done' } : { id: 'run', icon: 'test', text: '跑训练和评估', state: state === 'busy' ? 'now' : 'done' }],
      ...(state === 'done' ? { end: '跑完了' } : state === 'failed' ? { end: '没跑成：' + clip(it.failed, 50) } : {}) };
  });
  return parallel({ key: 'seeds:' + s.request + ':' + r.run.startedAt, request: s.request, icon: 'test', title: '实验', sub: '第 ' + r.n + ' 轮', question: clip(s.goal, 120), split: '同时跑 ' + all.length + ' 个种子', startedAt: r.run.startedAt }, lanes,
    { done: over, on, need: !on.held && s.status === 'waiting', endedAt: r.run.endedAt });
}
function research(s, on = {}) {
  return (Array.isArray(s?.rounds) ? s.rounds : []).flatMap((r, i, a) => {
    const now = i === a.length - 1 ? on : { running: false, held: false };
    return [...(r.fork?.at && r.fork.children?.length > 1 ? [trials(s, r, now)] : []),
      ...(r.run?.batch?.length > 1 && r.run.startedAt && r.run.batch.some(it => it.startedAt) ? [seeds(s, r, now)] : [])];
  });
}

// ---- 一件接一件做的活：一步一行（2026-12-24 用户「以后汇报都用这个吧，第二张图里面的就不用了」，代替聊天里的竖向时间线和「正在推进」清单）
const WORK = { survey: ['search', '调研'], research: ['test', '实验'], writing: ['write', '写作'], build: ['code', '开发'] };
const LANE = { done: 'done', doing: 'busy', wait: 'ask', stuck: 'failed', todo: 'wait' };
const TRAIL = { trend: 'table', assess: 'think', critic: 'check', collision: 'search', gate: 'test', measure: 'write' };
const FACT = { 上一稿: 'retry', 方案: 'think', 改了: 'code', 文件: 'read', 审出: 'check', 挑出: 'check', 复核: 'check', 意见: 'check', 退回过: 'retry', 种子: 'test', 参数: 'table', 指标: 'table', 结果: 'table', 结论: 'think', 出处: 'read', 写的: 'write' };
const SAYS = ['改了', '审出', '结果', '指标', '挑出', '推荐', '复核'];   // the fact that says how a finished step came out
const plainBasis = t => String(t || '').replace(/^依据：/, '');
// a step's name in three: 「判断值不值得做 · 你决定继续」「写「方法」（等你核对几句）」 → its name, and how it came out or what it waits for
function named(name) {
  const at = name.indexOf(' · '), head = at < 0 ? name : name.slice(0, at), ask = /（(等你[^）]*)）$/.exec(head);
  return { title: ask ? head.slice(0, ask.index) : head, note: [ask?.[1], at < 0 ? '' : name.slice(at + 3)].filter(Boolean).join('，') };
}
// what is under one step: the smaller steps with what each rests on (opened by a tap), else what is being done now, else what it left
function under(st) {
  const lv = st.live || {}, rows = [];
  const redo = lv.step && (st.facts || []).some(f => f.k === '上一稿');   // two drafts, often two AIs: say who is on this one
  if (st.trouble?.quiet && st.trouble.head) rows.push({ id: 'again', icon: 'retry', text: clip(st.trouble.head, 60), state: 'now' });
  if (lv.trail?.length) for (const [i, t] of lv.trail.entries()) {
    if (t.state === 'todo') continue;
    rows.push({ id: 't' + (t.id || i), icon: TRAIL[t.id] || 'more', text: t.label, state: t.state === 'doing' ? 'now' : 'done', ...(t.basis ? { more: plainBasis(t.basis) } : {}), ...(t.scores ? { scores: t.scores } : {}) });
  }
  else if (st.state === 'doing' && (lv.step || lv.action)) rows.push({ id: 'now', icon: 'think', text: (redo && lv.who ? lv.who + ' 正在' : '') + (lv.step || lv.action), state: 'now', ...(lv.basis ? { more: plainBasis(lv.basis) } : {}) });
  if (lv.action && lv.action !== lv.step && st.state === 'doing') rows.push({ id: 'act', icon: 'go', text: lv.action, state: 'now' });
  for (const [i, x] of (st.tree || []).entries()) rows.push({ id: 'x' + i, icon: 'fork', text: x.label + (x.detail ? '：' + clip(x.detail, 40) : ''), state: x.state === 'doing' ? 'now' : x.state === 'stuck' ? 'bad' : 'done' });
  if (!lv.trail?.length) for (const f of st.facts || []) if (!/^(当前子步|判断依据|查证依据)$/.test(f.k)) rows.push({ id: 'f' + f.k, icon: FACT[f.k] || 'more', text: f.k + '：' + f.v, state: 'done', ...(f.full ? { more: f.full } : {}) });
  return rows;
}
function stepLane(st, id) {
  const { title, note } = named(st.name), state = LANE[st.state] || 'wait', said = (st.facts || []).find(f => SAYS.includes(f.k));
  const ai = st.run?.provider || String(st.live?.who || st.who || '').split(/[\s·（(]/)[0];
  const end = state === 'done' ? note || said?.v || '' : state === 'ask' ? note || '等你处理' : state === 'failed' ? st.trouble?.head || note || '停在这一步' : '';
  const steps = under(st);
  if (state === 'busy' && note && !steps.length) steps.push({ id: 'now', icon: 'more', text: note, state: 'now' });
  const part = st.part || (title === '跑训练' || /^换种子重跑/.test(title) ? 'step:run' : title === '定下一轮' ? 'step:next' : '');
  return { id, ...(part ? { part } : {}), title: clip(title, 40), state, ...(ai && state !== 'wait' ? { ai } : {}), ...(state === 'busy' && st.since ? { startedAt: st.since } : {}),
    ...(state === 'done' && (st.took || st.spent) ? { took: st.took || st.spent } : {}), steps, ...(end ? { end: clip(end, 80) } : {}) };
}
function pastLane(past) {
  const best = past.find(r => r.best) || null, num = r => (r.label ? r.label + ' ' + Number(r.value.toPrecision(4)) : '');
  return { id: 'past', title: '前面 ' + past.length + ' 轮', state: 'done', ...(best ? { end: '最好的是第 ' + best.n + ' 轮' + (best.label ? '，' + num(best) : '') } : {}),
    steps: past.map(r => ({ id: 'r' + r.n, icon: r.pass ? 'check' : 'test', text: [(r.n ? '第 ' + r.n + ' 轮' : '基线'), r.title, num(r)].filter(Boolean).join(' · '), state: 'done' })) };
}
function serial(template, got, room, on = {}) {
  const kind = WORK[template] ? template : 'build', list = got?.steps || [];
  const broken = room.research?.status === 'stopped' || Boolean(on.held && (room.research || room.document));   // stopped in its first step
  if (!list.length || (!on.running && !room.done && !broken && list.every(s => s.state === 'todo'))) return null;   // nothing has begun
  const mods = kind === 'build' && Array.isArray(room.view?.modules) ? room.view.modules : [], paper = room.document?.paper;
  const seen = new Set();
  let lanes = list.map(st => {
    const [, what, n] = /^(module|chapter):(\d+)$/.exec(st.part || '') || [], i = Number(n);
    const m = what === 'module' && mods.find(x => x.index === i), c = what === 'chapter' && paper?.sections?.[i];
    if (m?.log?.length && st.state !== 'stuck' && !st.trouble) return { ...moduleLane(m, mods, on), ...(st.state === 'wait' ? { state: 'ask' } : {}) };
    if (c?.log?.length && st.state !== 'stuck' && !st.trouble && !st.tree) {
      const l = chapterLane(c, i, c.log, { writing: st.state === 'doing' && Boolean(on.running), done: st.state === 'done' });
      return st.state === 'wait' ? { ...l, state: 'ask', end: named(st.name).note || '等你核对' } : l;
    }
    let id = what === 'module' ? 'm' + i : what === 'chapter' ? 'c' + i : 's:' + named(st.name).title;
    while (seen.has(id)) id += "'";
    seen.add(id);
    return stepLane(what === 'module' ? { ...st, name: m?.name || st.name } : st, id);
  });
  const plan = room.planning;   // the outline being written: who is on it, and at what (planning-progress.js)
  if (plan && lanes[0].state === 'busy') Object.assign(lanes[0], { startedAt: plan.startedAt, ...(plan.provider ? { ai: plan.provider } : {}), steps: [{ id: 'plan', icon: 'think', text: plan.label, state: 'now' }] });
  if (got.past?.length) lanes.unshift(pastLane(got.past));
  if (kind === 'research') lanes = figures.draw(room.research, lanes, got.past);
  // looked over or exported after the steps are through
  let extra = false;
  if (!lanes.some(l => l.state === 'busy')) for (const a of room.activity || []) {
    const name = operationName(a.step), id = 'op:' + name;
    if (!name || lanes.some(l => l.id === id)) continue;
    extra = true;
    lanes.push({ id, part: 'step:' + a.step, title: name, state: 'busy', ...(a.provider ? { ai: a.provider } : {}), ...(a.startedAt ? { startedAt: a.startedAt } : {}), steps: [] });
  }
  const running = Boolean(on.running || extra), waits = !running && !room.done && Boolean(room.need || lanes.some(l => l.state === 'ask')) && !on.held;
  const soft = !running && !room.done && !waits && !on.held && (room.retrying ? '在自己再试' : room.fetching ? '等资料' : '');
  const state = running || waits || soft ? 'run' : room.done ? 'done' : 'stopped';
  const at = lanes.findIndex(l => ['busy', 'ask', 'failed'].includes(l.state)), total = lanes.filter(l => !l.id.startsWith('op:') && l.id !== 'past').length, through = lanes.filter(l => l.state === 'done' && l.id !== 'past').length;
  const round = kind === 'research' && /^(第 \d+ 轮|基线)/.exec(got.title || '')?.[1];
  const [icon, title] = WORK[kind], began = room.startedAt || lanes.map(l => l.startedAt).filter(Boolean)[0] || list.map(s => s.since || s.observedAt).filter(Boolean)[0] || 0;
  if (!began) return null;   // nobody knows when: it has no place in the conversation
  const shown = state !== 'stopped' ? lanes : lanes.map(l => (l.state === 'busy' ? { ...l, state: 'dropped', end: STOPPED } : l));
  return { key: (kind === 'build' ? 'build:' : 'steps:') + room.id, request: room.id, serial: true, icon, title, sub: round || '一步接一步', question: clip(room.text, 120), split: '分 ' + total + ' 步',
    state, words: waits ? '等你处理' : running && on.held ? '正在停' : soft || (state === 'run' && at >= 0 && !extra ? '第 ' + Math.min(total, through + 1) + ' / ' + total + ' 步' : ''),
    ...(waits ? { waits: true } : soft ? { canStop: false } : {}), startedAt: began, ...(state !== 'run' ? { endedAt: Math.max(began, room.endedAt || lastEnd(lanes) || 0) } : {}),
    ...(room.tokens ? { tokens: room.tokens } : {}), ...(Number.isFinite(room.document?.field?.found) ? { unit: '来源', sources: room.document.field.found } : {}), lanes: shown,
    ...(state === 'done' ? { full: true, ...(room.summary ? { answer: { title: '结论', lead: clip(room.summary, 240), points: [] } } : {}) } : {}) };
}

function card(template, room, steps, on = {}) {
  const runs = of(template, room, on), last = runs.at(-1), settled = ['asked', 'stopped'].includes(room.document?.field?.status);
  // several ways at once is still that card; what comes after it, one step at a time, is a card of its own and the one before folds
  if (last && (last.state !== 'done' || !WORK[template] || template === 'build' || settled || (template === 'writing' && room.done))) return runs;
  const next = serial(template, steps(), room, on);
  return next ? [...runs.map(r => ({ ...r, past: true })), next] : runs;
}

// what is being written right now goes under the step it belongs to; with only one step going on, everything heard belongs to it
const TALKS = 3;   // several AIs on one step: the first few are shown side by side
function speak(run, said) {
  if (!run || !said?.length || ['done', 'stopped', 'failed'].includes(run.state)) return run;
  const heard = [...said].sort((a, b) => a.at - b.at), first = list => list.slice(0, TALKS), taken = new Set();
  const busy = run.lanes.filter(l => l.state === 'busy');
  const put = (l, own) => {
    own.forEach(e => taken.add(e));
    const b = figures.basis(l);
    return { ...b, steps: b.steps.filter(s => s.id !== 'act'), say: first(own) };
  };
  let lanes = run.lanes.map(l => { const own = l.state === 'busy' && l.part ? heard.filter(e => e.part === l.part) : []; return own.length ? put(l, own) : l; });
  const rest = heard.filter(e => !taken.has(e));
  if (!rest.length) return { ...run, lanes };
  if (run.state === 'write') return { ...run, lanes, say: first(rest) };
  if (busy.length === 1) lanes = lanes.map(l => (l.state === 'busy' && !l.say ? put(l, rest) : l));
  return { ...run, lanes };
}

const one = run => (run ? [run] : []);
function of(template, { view = null, document = null, research: state = null } = {}, on = {}) {
  if (template === 'survey') return one(survey(document));
  if (template === 'writing') return one(writing(document, on));
  if (template === 'research') return research(state, on);
  return template && template !== 'build' ? [] : one(build(view, on));
}

module.exports = { survey, build, writing, research, of, serial, card, speak };
