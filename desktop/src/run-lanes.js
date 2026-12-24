'use strict';
// 并行过程卡的数据（2026-12-23）：分几路同时做的活 → renderer/run-card.js 画的一份样子（格式见那边开头）。纯函数，只搬账上有的，
// 没有的就不写：没报来源数就没有来源数，结论里没标出处的理由就不连到哪一路。
//   survey(doc) -> run | null    doc：documents.js 里的调研文稿（field / fieldStopped、prismaSearch、prismaScreening）
//   build(view, on)              view.modules 的 log / beside（local_work.py _module_details）：真有两个模块同时做过才有卡
//   writing(doc, on)             paper.sections[].log（paper-work.js chapterStep）、paper.run：真有两章同时写过才有卡
//   research(state, on) -> [run] 每一轮同时试的几个方案（round.fork）、同时复现的几个种子（round.run.batch），旧的在前
//   of(template, { view, document, research }, on) -> [run]    on：{ running, held }，held = 你说过停下
// 只有一路，或者还没分工就结束了：null，照旧用步骤清单。
const { INDEX_NAMES } = require('./field-papers');
const { unreadWords } = require('./public-document');
const { aiLabel } = require('./swarm-view');
const fork = require('./research-fork');
const { primaryMetric } = require('./research-report');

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
    lanes.push({ id: 'ai:' + (t.name || t.provider), title: t.angle ? clip(t.angle, 40) : '联网搜', ai: t.provider, state: st, startedAt: t.startedAt || null,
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
function card(base, lanes, { done, on, need, endedAt, answer }) {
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

function build(v, on = {}) {
  const list = Array.isArray(v?.modules) ? v.modules : [];
  if (list.length < 2 || !list.some(m => m.beside)) return null;
  const over = m => m.state === 'done', need = Boolean(v.need) || list.some(m => m.state === 'accepting' || m.state === 'failed');
  const lanes = list.map(m => {
    const log = (m.log || []).map(s => ({ write: s.kind === 'write', again: s.round > 1, ai: s.ai, at: Math.round(s.at * 1000), end: s.end ? Math.round(s.end * 1000) : on.running ? null : Math.round(s.at * 1000),
      ok: s.outcome === 'ok', cut: s.outcome === 'stopped' || (!s.end && !on.running), note: s.outcome === 'changes' ? s.said : '' }));
    const last = log.at(-1), going = Boolean(last && !last.end), ahead = (m.after || []).map(i => list.find(x => x.index === i)).filter(x => x && !over(x));
    const state = over(m) ? 'done' : m.state === 'failed' ? 'failed' : going ? 'busy' : m.state === 'accepting' || !log.length ? 'wait' : 'busy';
    const steps = log.length ? checked(log, { write: '写代码', check: '检查', icon: 'code' }) : state === 'wait' ? [{ id: 'wait', icon: 'more', text: ahead.length ? '等' + ahead.slice(0, 2).map(x => '「' + clip(x.name, 14) + '」').join('') + '做完' : '排队中', state: 'done' }] : [];
    return { id: 'm' + m.index, title: clip(m.name, 40), state, ...(last ? { ai: faceOf(log, state), startedAt: log[0].at } : {}), ...(m.log_before ? { earlier: m.log_before } : {}), ...(last?.end && state !== 'busy' ? { endedAt: last.end } : {}), steps,
      ...(state === 'done' ? { end: clip(m.wrote, 60) || '做好了' } : state === 'failed' ? { end: '几次没过，等你看一下' } : m.state === 'accepting' ? { end: '写好了，等你验收' } : {}) };
  });
  const all = list.reduce((s, m) => s + (m.criteria || 0), 0), passed = list.reduce((s, m) => s + (m.passed || 0), 0);
  const starts = lanes.map(l => l.startedAt).filter(Boolean);
  return card({ key: 'build:' + v.id, request: v.id, icon: 'code', title: '开发', sub: '几个模块同时做', question: clip(v.text, 120), split: '拆成 ' + lanes.length + ' 个模块',
    startedAt: v.startedAt || Math.min(...starts), ...(v.spentAI?.tokens ? { tokens: v.spentAI.tokens } : {}) }, lanes,
  { done: ['finished', 'merge', 'applied'].includes(v.stage), on, need, endedAt: v.finishedAt || null,
    answer: { title: lanes.length + ' 个模块都做好了', lead: all ? '验收一共 ' + all + ' 条，查过 ' + Math.min(passed, all) + ' 条通过。' : '', points: [] } });
}

function writing(d, on = {}) {
  const p = d?.paper, from = p?.run?.at;
  if (!from || !Array.isArray(p.sections) || p.sections.length < 2) return null;
  const logs = p.sections.map(c => (Array.isArray(c?.log) ? c.log : []).filter(s => s.at >= from));
  if (!together(logs)) return null;
  const done = Boolean(p.run.endedAt), active = new Set(on.running && Array.isArray(p.active) ? p.active : []);
  const lanes = p.sections.map((c, i) => {
    const log = logs[i].map(s => ({ write: s.phase !== 'review', ai: s.ai, at: s.at, end: s.end || (active.has(i) ? null : s.at), ok: Boolean(s.ok), cut: Boolean(s.cut) || (!s.end && !active.has(i)), note: s.note }));
    const last = log.at(-1), signed = done || Boolean(c.reviewer && c.proofIdentity);
    const state = active.has(i) ? 'busy' : signed ? 'done' : log.length ? 'failed' : 'wait';
    const stopped = state === 'failed' && last.cut;
    return { id: 'c' + i, title: clip(c.title || '第 ' + (i + 1) + ' 章', 40), state: stopped ? 'dropped' : state, ...(last ? { ai: faceOf(log, state), startedAt: log[0].at } : {}), ...(last?.end && state !== 'busy' ? { endedAt: last.end } : {}),
      steps: log.length ? checked(log, { write: '起草', check: '核稿', icon: 'write' }) : state === 'wait' ? [{ id: 'wait', icon: 'more', text: '等前面几章', state: 'done' }] : [],
      ...(state === 'done' ? { end: c.body ? '定稿，' + Array.from(String(c.body).replace(/\s/g, '')).length + ' 字' : '定稿' } : stopped ? { end: STOPPED } : state === 'failed' ? { end: '停在这一章' } : {}) };
  });
  return card({ key: 'writing:' + d.request + ':' + from, request: d.request, icon: 'write', title: '写作', sub: '几章同时写', question: clip(d.goal, 120), split: '分成 ' + lanes.length + ' 章',
    startedAt: from }, lanes, { done, on, need: !on.held && d.status === 'waiting', endedAt: p.run.endedAt, answer: { title: lanes.length + ' 章都定稿了', lead: '', points: [] } });
}

const TRIAL = { change: ['code', '改配置'], review: ['check', '审改动'], run: ['test', '跑训练'], analyze: ['read', '看结果'], critique: ['think', '挑毛病'] };
function trials(s, r, on) {
  const kids = r.fork.children, metric = primaryMetric(s), over = r.step !== 'fork';
  const lanes = kids.map((c, i) => {
    const state = c.failed ? 'failed' : c.done || over ? 'done' : c.log?.length ? 'busy' : 'wait', log = c.log || [];
    return { id: 'k' + i, title: clip(c.title, 40), state, ...(c.provider || c.who ? { ai: c.provider || c.who } : {}), ...(log.length ? { startedAt: log[0].at } : {}), ...(c.endedAt ? { endedAt: c.endedAt } : {}),
      steps: log.length ? log.map((x, n) => ({ id: 's' + x.at, icon: (TRIAL[x.step] || ['more'])[0], text: (TRIAL[x.step] || [0, '处理问题'])[1], state: state === 'busy' && n === log.length - 1 ? 'now' : 'done' }))
        : state === 'wait' ? [{ id: 'wait', icon: 'more', text: '排队中', state: 'done' }] : [],
      ...(state === 'failed' ? { end: '没做完：' + clip(c.failed, 50) } : state === 'done' ? { end: (c.chosen ? '采用，' : '') + fork.result(c, metric) } : {}) };
  });
  const top = kids.findIndex(c => c.chosen);
  return card({ key: 'fork:' + s.request + ':' + r.fork.at, request: s.request, icon: 'test', title: '实验', sub: '第 ' + r.n + ' 轮', question: clip(s.goal, 120), split: '同时试 ' + kids.length + ' 个方案', startedAt: r.fork.at }, lanes,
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
  return card({ key: 'seeds:' + s.request + ':' + r.run.startedAt, request: s.request, icon: 'test', title: '实验', sub: '第 ' + r.n + ' 轮', question: clip(s.goal, 120), split: '同时跑 ' + all.length + ' 个种子', startedAt: r.run.startedAt }, lanes,
    { done: over, on, need: !on.held && s.status === 'waiting', endedAt: r.run.endedAt });
}
function research(s, on = {}) {
  return (Array.isArray(s?.rounds) ? s.rounds : []).flatMap((r, i, a) => {
    const now = i === a.length - 1 ? on : { running: false, held: false };
    return [...(r.fork?.at && r.fork.children?.length > 1 ? [trials(s, r, now)] : []),
      ...(r.run?.batch?.length > 1 && r.run.startedAt && r.run.batch.some(it => it.startedAt) ? [seeds(s, r, now)] : [])];
  });
}

const one = run => (run ? [run] : []);
function of(template, { view = null, document = null, research: state = null } = {}, on = {}) {
  if (template === 'survey') return one(survey(document));
  if (template === 'writing') return one(writing(document, on));
  if (template === 'research') return research(state, on);
  return template && template !== 'build' ? [] : one(build(view, on));
}

module.exports = { survey, build, writing, research, of };
