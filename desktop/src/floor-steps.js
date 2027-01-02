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
const { clause } = require('./text-cut');
const { unreadWords } = require('./public-document');
const { lookingUp } = require('./research-evidence');

const ROUND = ['change', 'review', 'run', 'analyze', 'critique'];
// A room whose data is collected by hand (research-records.js): the person enters each batch, then the same conclusion and critique.
const MANUAL_ROUND = ['collect', 'analyze', 'critique'];
const DOC_STEPS = { survey: ['比较方案', '独立复核', '交给上一层'], writing: ['起草定稿', '核稿', '交给上一层'] };
const line = (name, state) => ({ name: String(name).slice(0, 80), state });
// Steps before `at` are done, `at` has `now`, the rest are still to come.
const walk = (names, at, now) => names.map((n, i) => line(n, i < at ? 'done' : i === at ? now : 'todo'));

// ---- 研究层每一步的具体内容（2026-12-15 用户：「训练什么，分开的三路分别改了什么参数，这些都要展示」）---------------------------
// facts: [{ k, v, full? }] under a step — v short for the 导图 and the line, full for the 详情. about: the same for the whole request.
const clip = (t, n) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
// data (optional): the same fact in a shape the 白板 详情 draws instead of a sentence (renderer/board-detail.js) —
// pairs [[k, v]], chips [..], list [..] (bad: problems), ratio { n, of, round }, size { chars, refs, measured }, bars [{ label, value, target, op, pass }].
const fact = (k, t, data) => { const full = clip(t, 600); return full ? { k, v: clip(full, 56), ...(full.length > 56 ? { full } : {}), ...(data ? { data } : {}) } : null; };
const chips = list => { const items = (list || []).filter(x => x !== null && x !== undefined && x !== '').slice(0, 12).map(x => clip(x, 60)); return items.length ? { kind: 'chips', items } : null; };
const listOf = (list, bad) => { const items = (list || []).filter(Boolean).slice(0, 6).map(x => clip(x, 160)); return items.length ? { kind: 'list', items, ...(bad ? { bad: true } : {}) } : null; };
const numOf = v => (Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(+v) ? +v : null);
function verdictBars(v) {
  if (!Array.isArray(v)) return null;
  const items = v.filter(t => t && t.key && numOf(t.value) !== null).slice(0, 4).map(t => ({ label: clip(t.label || t.key, 24), value: numOf(t.value),
    ...(numOf(t.target) !== null ? { target: numOf(t.target), op: String(t.op || '') } : {}), pass: Boolean(t.pass) }));
  return items.length ? { kind: 'bars', items } : null;
}
// The settings a training run reported (metrics file 「settings」): 「lr 0.001 · gamma 0.99 · horizon 20」.
function settingsWords(st) {
  if (!st || typeof st !== 'object') return '';
  const val = v => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  return Object.entries(st).filter(([k]) => k !== 'seeds' && k !== 'seed').slice(0, 8).map(([k, v]) => {
    const x = val(v);
    return k + ' ' + (Array.isArray(x) ? x.slice(0, 4).join('/') : x && typeof x === 'object' ? clip(JSON.stringify(x), 24) : String(x));
  }).join(' · ');
}
function settingsPairs(st) {
  if (!st || typeof st !== 'object') return null;
  const val = v => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  const items = Object.entries(st).filter(([k]) => k !== 'seeds' && k !== 'seed').slice(0, 8).map(([k, v]) => {
    const x = val(v);
    return [clip(k, 24), Array.isArray(x) ? x.slice(0, 4).join('/') : x && typeof x === 'object' ? clip(JSON.stringify(x), 24) : clip(x, 24)];
  });
  return items.length ? { kind: 'pairs', items } : null;
}
const seedList = r => (Array.isArray(r?.batchSeeds) && r.batchSeeds.length ? r.batchSeeds : [r?.trace?.seed ?? r?.nextSeed].filter(x => x !== undefined && x !== null));
const seedWords = r => {
  const list = Array.isArray(r?.batchSeeds) && r.batchSeeds.length ? r.batchSeeds : [r?.trace?.seed ?? r?.nextSeed].filter(x => x !== undefined && x !== null);
  return list.length ? (list.length > 1 ? list.length + ' 个种子同时跑：' : '种子 ') + list.join('、') : '';
};
const verdictWords = v => (Array.isArray(v) ? v.filter(t => t && t.key).slice(0, 4).map(t => (t.label || t.key) + ' ' + (Number.isFinite(t.value) ? +Number(t.value).toPrecision(4) : '—')
  + (t.target !== undefined ? '（门槛 ' + (t.op || '') + ' ' + t.target + '，' + (t.pass ? '达标' : '没达标') + '）' : '')).join('；') : '');
const problemsWords = x => (x ? (x.verdict === 'ok' ? '没问题' : (x.problems || []).join('；')) : '');
const aiName = p => (p ? AI_NAMES[p] || String(p) : '');
// 步骤树（2026-12-17 用户：每一步谁做、哪个模型、用了什么思考强度都要画出来）：one run of an AI as the step list carries it —
// { ai, provider, model?, effort?, up? (it was moved up a level after a failure) }. null when nobody is known to have run it.
const EFFORT_SET = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
function runOf(x) {
  if (!x || typeof x !== 'object' || !x.provider) return null;
  return { ai: aiName(x.provider), provider: String(x.provider).slice(0, 40), ...(x.model ? { model: String(x.model).slice(0, 60) } : {}),
    ...(EFFORT_SET.has(x.effort) ? { effort: x.effort } : {}), ...(x.escalated ? { up: true } : {}) };
}
function aboutResearch(s) {
  const rm = s?.roadmap;
  if (!rm) return [];
  const th = (rm.thresholds || []).slice(0, 3).map(t => (t.label || t.key) + ' ' + (t.op || '') + ' ' + t.target + (t.unit ? ' ' + t.unit : '')).join('；');
  // Not the training command itself: it can hold paths and hosts, and this goes to the phone and the home page too.
  return [fact('目标', rm.goal), fact('怎么练', rm.notes || rm.instrument), fact('假设', rm.hypothesis?.claim), fact('门槛', th)].filter(Boolean);
}
// The rounds before the one on hand (步骤树 draws them ahead of its steps, so 已经做了什么 is in sight): number, title, the first
// threshold's value and whether it passed, the best one marked. Newest last, at most 8.
function pastRounds(s) {
  const all = Array.isArray(s?.rounds) ? s.rounds : [];
  const rounds = all.slice(0, -1).filter(r => r && r.step === 'decided');
  const first = r => (Array.isArray(r.verdict) ? r.verdict.find(t => t && t.key && numOf(t.value) !== null) : null);
  return rounds.slice(-8).map(r => {
    const t = first(r);
    return { n: Number.isSafeInteger(r.n) ? r.n : 0, title: (r.basisChanged ? '依据已改 · ' : '') + clip(r.title || r.plan?.title || '', 24), ...(t ? { label: clip(t.label || t.key, 16), value: numOf(t.value), pass: Boolean(t.pass),
      ...(numOf(t.target) !== null ? { target: numOf(t.target) } : {}) } : {}), ...(s.best === r.n ? { best: true } : {}), ...pickOf(r, all[all.indexOf(r) + 1]) };
  });
}
// 花费 of a floor's request (main.js aiSpentOf → the request's view): the runs, tokens and time each AI spent, for the ring on its floor
function spentOf(u) {
  if (!u || !Number.isFinite(u.runs) || u.runs <= 0) return null;
  const by = (Array.isArray(u.by) ? u.by : []).filter(b => b && b.provider && b.runs > 0).slice(0, 6)
    .map(b => ({ ai: aiName(b.provider), runs: b.runs, tokens: Math.max(0, Math.round(b.tokens || 0)), ms: Math.max(0, Math.round(b.ms || 0)) }));
  return { runs: u.runs, tokens: Math.max(0, Math.round(u.tokens || 0)), ms: Math.max(0, Math.round(u.ms || 0)), by };
}
// 决定史 of a floor, newest first: the decision cards of a build request the person answered (on the module they were about), and
// for research the direction taken after each round. Each: the question, the options, the one taken, the one recommended.
function decisionsOf(template, room) {
  if (template === 'research') {
    const all = Array.isArray(room?.research?.rounds) ? room.research.rounds : [];
    return all.slice(0, -1).map((r, i) => ({ r, p: pickOf(r, all[i + 1]).pick })).filter(x => x.p)
      .map(({ r, p }) => ({ q: '第 ' + r.n + ' 轮之后', ...p, part: null })).reverse().slice(0, 12);
  }
  const cards = Array.isArray(room?.view?.decided) ? room.view.decided : [];
  return cards.filter(c => c && Array.isArray(c.options) && c.options.length && Number.isInteger(c.chosen)).slice(0, 12).map(c => ({
    q: clip(c.question || '', 40), options: c.options.slice(0, 4).map(o => clip(o?.label || '', 18)), chosen: c.chosen,
    rec: Number.isInteger(c.recommended) ? c.recommended : -1, ...(Number.isFinite(c.answered_at) ? { at: Math.round(c.answered_at * 1000) } : {}),
    part: Number.isInteger(c.module) ? 'module:' + c.module : null, ...(c.reason ? { why: clip(c.reason, 60) } : {}) }));
}
// 决定史（2026-12-18 盘点「决定选完就消失」）: the options a round's conclusion gave, the one you took (the next round's plan) and the
// one recommended; nothing when the round gave no options or the next round's plan matches none of them (it was your own idea → mine).
function pickOf(r, next) {
  const opts = Array.isArray(r?.conclusion?.options) ? r.conclusion.options.filter(o => o && o.title).slice(0, 4) : [];
  if (opts.length < 2 || !next) return {};
  const plan = String(next.plan?.title || next.title || '').trim();
  const chosen = opts.findIndex(o => plan && (String(o.title).trim() === plan || plan.includes(String(o.title).trim())));
  const rec = Number.isInteger(r.conclusion.recommended) && r.conclusion.recommended < opts.length ? r.conclusion.recommended : -1;
  return { pick: { options: opts.map(o => clip(o.title, 18)), chosen, rec, ...(chosen < 0 && plan ? { own: clip(plan, 18) } : {}) } };
}
// What each step of a round did, from the round's own record.
function roundFacts(id, r, s) {
  if (!r) return { facts: [] };
  const plan = r.plan && (r.plan.title || r.plan.what) ? [r.plan.title, r.plan.what].filter(Boolean).join('：') : '';
  const problems = x => (x && x.verdict !== 'ok' ? listOf(x.problems, true) : null);
  if (id === 'change') return { who: aiName(r.change?.by), facts: [fact('方案', plan), fact('改了', r.change?.summary), fact('文件', (r.change?.files || []).slice(0, 6).join('、'), chips(r.change?.files))].filter(Boolean) };
  if (id === 'review') return { who: aiName(r.review?.by), facts: [fact('审出', problemsWords(r.review), problems(r.review))].filter(Boolean) };
  if (id === 'run') return { facts: [fact('方案', r.plan?.title || r.plan?.what), fact('种子', seedWords(r), chips(seedList(r))), fact('参数', settingsWords(r.data?.settings), settingsPairs(r.data?.settings)),
    fact('指标', r.data?.metrics ? Object.entries(r.data.metrics).slice(0, 4).map(([k, v]) => k + ' ' + (Number.isFinite(v) ? +Number(v).toPrecision(4) : v)).join(' · ') : '')].filter(Boolean) };
  if (id === 'analyze') return { who: aiName(r.conclusion?.by), facts: [fact('结果', verdictWords(r.verdict), verdictBars(r.verdict)), fact('结论', r.conclusion?.text)].filter(Boolean) };
  if (id === 'critique') return { who: aiName(r.critique?.by), facts: [fact('挑出', problemsWords(r.critique), problems(r.critique))].filter(Boolean) };
  return { facts: [] };
}
// One plan tried side by side: what it was to change, what its branch really changed, the settings it ran with, how it did.
function forkFacts(c, s) {
  const metric = (() => { try { return require('./research-report').primaryMetric(s); } catch { return null; } })();
  const out = [fact('方案', c.plan?.what), fact('改了', c.change?.summary), fact('参数', settingsWords(c.settings), settingsPairs(c.settings)),
    fact('种子', c.seed !== undefined && c.seed !== null ? '种子 ' + c.seed : '', chips(c.seed !== undefined && c.seed !== null ? [c.seed] : [])),
    fact('结果', c.done || c.failed ? require('./research-fork').result(c, metric) + (c.chosen ? '（采用）' : '') : c.step ? '做到「' + (STEP_WORDS[c.step] || c.step) + '」' : '',
      c.done || c.failed ? verdictBars(c.verdict) : null)];
  return out.filter(Boolean).slice(0, 4);
}

function research(s, running) {
  if (!s) return { title: '研究实验', steps: walk([STEP_WORDS.roadmap, '你确认路线图', ...ROUND.map(k => STEP_WORDS[k])], 0, running ? 'doing' : 'todo') };
  const ask = s.ask?.kind;
  running = running || lookingUp(s);   // the step that sent for papers is still on: it goes on by itself when they come
  if (!s.roadmap || !s.confirmed) {
    const head = [STEP_WORDS.roadmap, s.early?.waiting && !ask ? '等' + s.early.name + '定稿' : '你确认路线图'];
    const at = s.roadmap ? 1 : 0;
    const now = ask === 'stuck' ? 'stuck' : s.early && !ask ? 'todo' : s.roadmap || ask === 'roadmap' ? 'wait' : (running ? 'doing' : 'todo');
    const steps = walk([...head, ...(s.roadmap?.collection === 'manual' ? MANUAL_ROUND : ROUND).map(k => STEP_WORDS[k])], at, now);
    if (at === 0) steps[at].progressLabel = '起草实验路线图';
    else if (s.roadmap.compliance) {
      try {
        if (!require('./research-compliance').validateCompliance(s.roadmap.compliance).ok) steps[at].progressLabel = '先说数据来源和伦理批件';
      } catch { steps[at].progressLabel = '先说数据来源和伦理批件'; } // An incomplete legacy declaration also needs a decision.
    }
    return { title: '实验路线图', steps };
  }
  const r = s.rounds?.at(-1);
  const automaticRerun = r?.seedOnly && r.change?.by === 'app' && r.review?.by === 'app' && !['change', 'review'].includes(r.stuckAt || r.step);
  const order = s.roadmap.collection === 'manual' ? MANUAL_ROUND : automaticRerun ? ROUND.slice(2) : ROUND;
  const names = order.map(k => STEP_WORDS[k]).concat('定下一轮');
  if (!r) return { title: '第 1 轮', steps: walk(names, 0, running ? 'doing' : 'todo') };
  const title = (r.n ? '第 ' + r.n + ' 轮' : '基线') + (r.title ? ' · ' + String(r.title).slice(0, 40) : '');
  if (automaticRerun) names[0] = '换种子重跑（沿用代码）';
  if (s.status === 'done') return { title, steps: withFactors(r, s, names.map(n => line(n, 'done'))) };
  if (r.step === 'fork' && Array.isArray(r.fork?.children)) {   // several plans tried side by side (research-fork.js)
    const kids = r.fork.children, over = kids.filter(c => c.done || c.failed).length;
    const going = running || s.status === 'running';
    const kidState = c => (c.done ? 'done' : c.failed ? 'stuck' : going && !c.queued ? 'doing' : 'todo');
    // 层层细分（swarm-tree.js）: the plans grouped by 影响因素, one line per factor with its directions as a tree under it
    const plain = r.fork.factors ? kids.filter(c => !c.factor) : kids;
    const steps = [...plain.map(c => Object.assign(line('试「' + c.title + '」', kidState(c)),
      { facts: forkFacts(c, s), ...(c.who ? { who: aiName(c.who) } : {}) })),
      ...factorSteps(r.fork, s, kidState),
      line('挑出最好的一个', 'todo'), line('定下一轮', 'todo')];
    const at = steps.findIndex(x => x.state === 'doing');
    if (at >= 0) steps[at].progressLabel = (r.n ? '第 ' + r.n + ' 轮' : '基线') + ' · ' + kids.length + ' 个方案同时在试（做完 ' + over + ' 个）';
    return { title: s.status === 'stopped' ? title + '（已暂停）' : title, steps };
  }
  const step = r.step === 'stuck' ? r.stuckAt : r.step;
  const at = step === 'decided' ? names.length - 1 : Math.max(0, order.indexOf(step));
  const now = r.step === 'stuck' || ask === 'stuck' ? 'stuck' : ask === 'paid' && step === 'run' ? 'wait'
    : ask === 'choose' || ask === 'transfer' || ask === 'collect' || (step === 'decided' && ask) ? 'wait' : (running || s.status === 'running' ? 'doing' : step === 'decided' && !s.early ? 'wait' : 'todo');
  const steps = walk(names, at, now);
  steps.forEach((st, i) => {   // what each step of this round did (or is doing): the plan, the change, seeds and settings, the result
    if (i > at) return;
    const got = roundFacts(order[i], r, s);
    if (got.facts.length) st.facts = got.facts.slice(0, 4);
    if (got.who) st.who = got.who;
    const run = runOf(r.runs?.[order[i]] || (r.runInfo?.step === order[i] ? r.runInfo : null));
    if (run) st.run = run;
  });
  // the next round's options (research.js parseConclusion): the 步骤树 draws them as dashed branches off 「定下一轮」, the recommended one marked
  const opts = Array.isArray(r.conclusion?.options) ? r.conclusion.options.filter(o => o && o.title) : [];
  if (opts.length && (step === 'decided' || step === 'critique')) steps[steps.length - 1].next = opts.slice(0, 4).map((o, i) => ({ title: clip(o.title, 30), ...(o.what ? { what: clip(o.what, 140) } : {}),
    ...(i === r.conclusion.recommended ? { rec: true } : {}), ...(o.stop ? { stop: true } : {}) }));
  if (now === 'wait' && step === 'run') steps[at].name = STEP_WORDS.run + '（等你批准花费）';
  const round = Number.isSafeInteger(r.n) && r.n > 0 ? '第 ' + r.n + ' 轮' : '基线';
  const variants = s.ablation?.variants;
  const variant = r.ablationId && Array.isArray(variants) ? variants.findIndex(v => v.id === r.ablationId) : -1;
  const prefix = variant >= 0 ? (variants[variant].role === 'external' ? '对比已发表方法 ' : '消融变体 ') + (variant + 1) + '/' + variants.length : round;
  steps[at].progressLabel = prefix + ' · ' + steps[at].name;
  return { title: s.status === 'stopped' ? title + '（已暂停）' : title, steps: withFactors(r, s, steps) };
}
// a round already decided after trying the factors: one done line ahead of its steps keeps the tree, the best path in gold
function withFactors(r, s, steps) {
  const tried = r?.fork?.factors ? factorSteps(r.fork, s, c => (c.done ? 'done' : c.failed ? 'stuck' : 'todo')) : [];
  if (!tried.length) return steps;
  const kids = tried.flatMap(t => t.tree);
  return [Object.assign(line('按影响因素分开试', 'done'), { tree: tried.map(t => ({ key: 'factor:' + t.factor, label: t.factor, state: t.state,
    ...(t.detail ? { detail: t.detail } : {}), ...(t.best ? { best: true } : {}), children: t.tree })),
    facts: [fact('因素', tried.map(t => t.factor).join('、')), fact('方向', kids.length + ' 个'),
      fact('最好', kids.filter(k => k.best).map(k => k.label).join(' + ')), r.fork.combine ? fact('下一轮', r.fork.combine) : null].filter(Boolean) }), ...steps];
}

// 层层细分 · 研究（swarm-tree.js）：one step per 影响因素, its directions as tree nodes. A factor's state: stuck/doing wins, done once all
// its directions are; its best direction (research.js _adoptFork c.best, or the one ahead so far) is marked for the gold path.
const treeState = list => (list.some(x => x.state === 'stuck') ? 'stuck' : list.some(x => x.state === 'wait') ? 'wait' : list.some(x => x.state === 'doing') ? 'doing'
  : list.length && list.every(x => x.state === 'done') ? 'done' : list.some(x => x.state === 'done') ? 'doing' : 'todo');
function factorSteps(f, s, kidState) {
  if (!Array.isArray(f?.factors)) return [];
  const metric = (() => { try { return require('./research-report').primaryMetric(s); } catch { return null; } })();
  return f.factors.map(fc => {
    const kids = f.children.filter(c => c.factor === fc.name);
    if (!kids.length) return null;
    const tree = kids.map(c => ({ key: 'fork:' + c.id, label: c.title, state: kidState(c),
      detail: c.done || c.failed ? require('./research-fork').result(c, metric) : c.queued ? '排队中' : c.step ? STEP_WORDS[c.step] || c.step : '',
      ...(c.best || c.chosen ? { best: true } : {}), ...(c.chosen ? { chosen: true } : {}), facts: forkFacts(c, s), ...(c.who ? { who: aiName(c.who) } : {}) }));
    const state = treeState(tree), best = tree.find(x => x.best);
    const st = Object.assign(line('试「' + fc.name + '」', state), { tree, factor: fc.name,
      facts: [fact('为什么', fc.why), fact('方向', kids.map(c => c.title).join(' / ')), best ? fact('最好', best.label + (best.detail ? '：' + best.detail : '')) : null].filter(Boolean) });
    if (best) st.best = true;
    st.detail = kids.length + ' 路' + (best ? ' · 最好：' + best.label : '');
    return st;
  }).filter(Boolean);
}

// 层层细分 · 写作（swarm-tree.js、paper-work.js draftSplit）：a split chapter's small sections as tree nodes under its line.
function sectionTree(c, chapterState) {
  const t = c?.tree;
  if (!t || !Array.isArray(t.nodes) || !t.nodes.length) return null;
  const whole = chapterState === 'done' || Boolean(c.body);
  const walkNodes = (nodes, prefix) => nodes.map((x, i) => {
    const key = prefix ? prefix + '.' + i : String(i);
    if (x.children?.length) {
      const children = walkNodes(x.children, key);
      return { key: 'sec:' + key, label: x.title, state: treeState(children), detail: children.length + ' 小节', children, ...(x.brief ? { facts: [fact('要讲', x.brief)].filter(Boolean) } : {}) };
    }
    const raw = t.state?.[key];
    const state = whole ? 'done' : raw === 'drafting' ? 'doing' : raw === 'done' ? 'done' : raw === 'failed' ? 'stuck' : 'todo';
    return { key: 'sec:' + key, label: x.title, state, detail: { drafting: '起草中', done: '写好了', failed: '没写成', waiting: '排队中' }[raw] || (whole ? '合进本章' : ''),
      ...(t.by?.[key] ? { who: aiName(t.by[key]) } : {}), ...(x.brief ? { facts: [fact('要讲', x.brief)].filter(Boolean) } : {}) };
  });
  return walkNodes(t.nodes, '');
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
  if (deep.quick) return line('直接检索文献 · 没有另开深度研究', 'done');
  if (deep.status === 'done') return line('深度研究 · ' + (DEEP_BY[deep.by] || '已完成'), 'done');
  return line(deep.offline ? '深度研究 · 离线模式，跳过' : '深度研究 · 没做成，直接比较方案', 'done');
}

// 领域现状 (documents.js fieldFirst): reading the newest papers, then whether the direction is worth doing.
const VERDICT = { worth: '值得做', pivot: '建议换个角度', drop: '不值得做' };
const FIELD_DIMS = { novelty: '新颖性', significance: '重要性', feasibility: '可行性', scoop: '被抢先风险' };
function fieldScoresText(val) {
  if (!val || typeof val !== 'object') return '';
  return Object.entries(FIELD_DIMS)
    .filter(([k]) => Number.isFinite(val[k]?.score))
    .map(([k, label]) => label + ' ' + val[k].score + '分')
    .join(' / ');
}
// the same scores as numbers, drawn as small rows of dots in the 过程卡 (run-card.js)
function scoresOf(val) {
  const scores = Object.entries(FIELD_DIMS).filter(([k]) => Number.isFinite(val?.[k]?.score)).map(([k, label]) => ({ k: label, n: val[k].score }));
  return scores.length ? { scores } : {};
}
function normalizeFieldLive(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const step = clip(raw.step || '', 80);
  const basis = clip(raw.basis || '', 360);
  if (!step && !basis) return null;
  const trail = Array.isArray(raw.trail)
    ? raw.trail.slice(0, 10).filter(t => t && t.label).map(t => ({
        id: clip(t.id || '', 32),
        label: clip(t.label, 60),
        state: ['done', 'doing', 'todo'].includes(t.state) ? t.state : 'todo',
        ...(t.basis ? { basis: clip(t.basis, 240) } : {}),
        ...(t.who ? { who: clip(t.who, 40) } : {}),
      }))
    : [];
  return {
    step,
    basis,
    ...(raw.action ? { action: clip(raw.action, 80) } : {}),
    ...(raw.who ? { who: clip(raw.who, 40) } : {}),
    ...(Number.isFinite(raw.updatedAt) ? { updatedAt: raw.updatedAt } : {}),
    ...(trail.length ? { trail } : {}),
  };
}
function fieldDoneSummary(f) {
  const readN = f.read ?? f.papers ?? 0;
  const ftN = f.fulltext || 0;
  const repoN = Array.isArray(f.repos) ? f.repos.length : 0;
  const leadScores = fieldScoresText(f.value);
  const criticScores = fieldScoresText(f.criticValue || f.critic?.value);
  const basisParts = ['已读 ' + readN + ' 篇论文' + (ftN ? '（全文 ' + ftN + ' 篇）' : '')];
  if (repoN) basisParts.push('开源/平台线索 ' + repoN + ' 条');
  if (leadScores) basisParts.push('主评：' + leadScores);
  if (criticScores) basisParts.push('点评：' + criticScores);
  if (f.critic) basisParts.push((f.critic.by ? aiName(f.critic.by) : '独立点评') + (f.critic.agree === true ? '同意' : f.critic.agree === false ? '有异议' : '未明确表态'));
  const colRows = Array.isArray(f.collision?.rows) ? f.collision.rows : [];
  if (colRows.length) {
    const same = colRows.filter(r => r.relation === 'same').length;
    const ov = colRows.filter(r => r.relation === 'overlap').length;
    basisParts.push('撞车检查：' + (same ? same + ' 篇已做过' : '无已做过') + (ov ? '、' + ov + ' 篇部分重叠' : ''));
  }
  if (f.valueGate) basisParts.push(f.valueGate.pass ? '价值关口通过' : '关口拦截：' + (f.valueGate.reasons || []).slice(0, 2).join('；'));
  else if (f.reason) basisParts.push(clip(f.reason, 120));

  const trail = [];
  if (Array.isArray(f.trend) && f.trend.length) {
    const tSum = f.trend.map(t => {
      const last = t.years?.at(-1);
      return '「' + t.query + '」' + (last ? last.year + ' 年 ' + last.count + ' 篇' : '')
        + (t.growth == null ? '' : '（' + (t.growth >= 0 ? '+' : '') + t.growth + '%）');
    }).join('；');
    trail.push({ id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: clip(tSum, 240) });
  }
  trail.push({
    id: 'assess',
    label: '主判断与四维价值评估',
    state: 'done',
    ...scoresOf(f.value),
    basis: clip((VERDICT[f.verdict] || '已判断') + (leadScores ? '（' + leadScores + '）' : '') + (f.reason ? '：' + f.reason : ''), 240),
    ...(f.by ? { who: aiName(f.by) } : {}),
  });
  if (f.critic) {
    trail.push({
      id: 'critic',
      label: '独立点评唱反调与复核',
      state: 'done',
      ...scoresOf(f.criticValue || f.critic?.value),
      basis: clip((f.critic.agree === true ? '同意' : f.critic.agree === false ? '有异议' : '未明确表态')
        + (criticScores ? '（' + criticScores + '）' : '') + (f.critic.note ? '：' + f.critic.note : ''), 240),
      ...(f.critic.by ? { who: aiName(f.critic.by) } : {}),
    });
  }
  if (f.collision) {
    const same = colRows.filter(r => r.relation === 'same').length;
    const ov = colRows.filter(r => r.relation === 'overlap').length;
    const cText = colRows.length
      ? '比对 ' + colRows.length + ' 篇候选：' + (same ? same + ' 篇已做过' : '无已做过') + (ov ? '，' + ov + ' 篇部分重叠' : '')
      : f.collision.error ? '未完成：' + f.collision.error : '未命中相近候选';
    trail.push({ id: 'collision', label: '不限年份撞车检查', state: 'done', basis: clip(cText, 240), ...(f.collision.by ? { who: aiName(f.collision.by) } : {}) });
  }
  if (f.valueGate) {
    trail.push({
      id: 'gate',
      label: '汇总选题价值关口',
      state: 'done',
      basis: clip(f.valueGate.pass ? '价值关口通过' : (f.valueGate.reasons || []).slice(0, 3).join('；'), 240),
    });
  }

  const stepLabel = f.status === 'asked'
    ? (f.thin ? '证据不足，等你决定' : '判断完成，等你决定')
    : f.status === 'stopped'
      ? '已决定先不做'
      : '判断完成 · ' + (f.answer === 'go' ? '继续推进' : VERDICT[f.verdict] || '已判断');
  const live = {
    step: stepLabel,
    basis: clip('依据：' + basisParts.join('；'), 360),
    ...(f.by ? { who: aiName(f.by) } : {}),
    ...(Number.isFinite(f.at) ? { updatedAt: f.at } : {}),
    ...(trail.length ? { trail } : {}),
  };
  const facts = [
    fact('结论', (VERDICT[f.verdict] || '') + (f.reason ? '：' + f.reason : '')),
    fact('四维评分', [leadScores ? '主评 ' + leadScores : '', criticScores ? '点评 ' + criticScores : ''].filter(Boolean).join(' ｜ ')),
    f.critic ? fact('独立点评', (f.critic.by ? aiName(f.critic.by) + '：' : '') + (f.critic.agree === true ? '同意' : f.critic.agree === false ? '有异议' : '未表态') + (f.critic.note ? '，' + f.critic.note : '')) : null,
    colRows.length ? fact('撞车检查', '比对 ' + colRows.length + ' 篇：' + (colRows.filter(r => r.relation === 'same').length ? colRows.filter(r => r.relation === 'same').length + ' 篇已做过' : '无已做过')
      + (colRows.filter(r => r.relation === 'overlap').length ? '，' + colRows.filter(r => r.relation === 'overlap').length + ' 篇部分重叠' : '')) : null,
    f.valueGate && !f.valueGate.pass ? fact('价值关口', (f.valueGate.reasons || []).join('；'), listOf(f.valueGate.reasons, true)) : null,
  ].filter(Boolean).slice(0, 4);
  const who = f.by ? aiName(f.by) + (f.critic?.by ? ' 评 · ' + aiName(f.critic.by) + ' 复核' : '') : '';
  return { live, facts, who };
}
function fieldLines(d) {
  const f = d?.field;
  if (!f || f.followup === true) return [];
  if (f.offline) return [line('读最新论文 · 离线模式，没法查论文库', 'done')];
  const searching = Object.entries(f.ai || {}).filter(([, state]) => state === 'start').map(([name]) => name.replace(/（.*$|联网搜索$/, '').trim());
  const reading = f.stage === 'read' && f.total ? '读最新论文 · 已读 ' + (f.read || 0) + ' / ' + f.total + ' 篇'
    : '读最新论文 · 在几个论文库里找' + (searching.length ? '，' + searching.join('、') + ' 在联网搜' : '');
  if (f.status === 'running') {
    const judging = f.stage === 'judge' || f.stage === 'collision' || Boolean(f.followupPhase);
    const savedLive = normalizeFieldLive(f.live);
    if (judging) {
      const readLine = line('读最新论文 · 实际读了 ' + (f.read ?? f.total ?? 0) + ' 篇', 'done');
      const judgeLine = line('判断值不值得做', 'doing');
      const live = savedLive || (f.stage === 'collision'
        ? { step: '不限年份撞车检查', basis: '依据：按拟新增贡献不限年份检索并逐篇比对是否已做过' }
        : { step: '主判断与四维价值评估', basis: '依据：已读 ' + (f.read ?? f.total ?? 0) + ' 篇论文，按新颖性/重要性/可行性/被抢先风险与独立点评评估' });
      judgeLine.live = live;
      judgeLine.progressLabel = clip(live.step || '判断值不值得做', 48);
      if (live.who) judgeLine.who = live.who;
      const jFacts = [fact('当前子步', live.step), fact('判断依据', live.basis)].filter(Boolean);
      if (jFacts.length) judgeLine.facts = jFacts;
      return [readLine, judgeLine];
    }
    const readLine = line(reading, 'doing');
    const live = savedLive || (f.stage === 'read'
      ? { step: '精读文献与核对实测', basis: '依据：已读 ' + (f.read || 0) + (f.total ? ' / ' + f.total : '') + ' 篇，对照原文提取方法、数值与条件' }
      : { step: '并行检索论文库、平台与联网来源', basis: '依据：按查证路线在学术论文库、开源平台' + (searching.length ? '与 ' + searching.join('、') + ' 联网搜索' : '') + '并行检索' });
    readLine.live = live;
    readLine.progressLabel = clip(live.step || (f.stage === 'read' ? '精读文献' : '检索论文'), 48);
    if (live.who) readLine.who = live.who;
    const rFacts = [fact('当前子步', live.step), fact('查证依据', live.basis)].filter(Boolean);
    if (rFacts.length) readLine.facts = rFacts;
    return [readLine, line('判断值不值得做', 'todo')];
  }
  if (f.status === 'failed') return [line('读最新论文', 'stuck'), line('判断值不值得做', 'todo')];
  const read = line('读最新论文 · 读了 ' + (f.read ?? f.papers ?? 0) + ' 篇（全文 ' + (f.fulltext || 0) + ' 篇）', 'done');
  // why some were read from the abstract only, or not at all
  const unread = fact('没读到原文', unreadWords(f.unread));
  if (unread) read.facts = [unread];
  const judge = f.status === 'asked'
    ? line('判断值不值得做 · ' + (f.thin ? '没读到论文，证据不足' : VERDICT[f.verdict] || '') + '，等你决定', 'wait')
    : f.status === 'stopped'
      ? line('判断值不值得做 · 你决定先不做', 'done')
      : line('判断值不值得做 · ' + (f.answer === 'go' ? '你决定继续' : VERDICT[f.verdict] || '已判断'), 'done');
  const doneInfo = fieldDoneSummary(f);
  judge.live = doneInfo.live;
  if (doneInfo.who) judge.who = doneInfo.who;
  if (doneInfo.facts.length) judge.facts = doneInfo.facts;
  return [read, judge];
}

function document(template, d, running) {
  const out = documentSteps(template, d, running);
  if (template !== 'survey' || d?.paper) return out;
  const head = [deepLine(d), ...fieldLines(d)].filter(Boolean);
  if (!head.length) return out;
  if (head.some(st => ['doing', 'wait', 'stuck'].includes(st.state))) out.steps = out.steps.map(st => (st.state === 'done' ? st : line(st.name, 'todo')));
  return { ...out, steps: [...head, ...out.steps] };
}

// 哪几步在蜂群里（2026-12-15 用户：「哪里用了蜂群？应该标记得明显一点」）：/swarm 管的那一步的每一路标 swarm: n（第几路，从 1 起），
// 白板导图把它们框成一组、连线流动。开发层是各模块、写作/调研是各章、研究是同一轮的几个方案或同时跑的几个种子（「跑训练」一行）。
function markLanes(template, steps, sv) {
  const seeds = sv.scope === '多种子复现';
  const lane = st => template === 'research' ? (seeds ? st.name === STEP_WORDS.run : /^试「/.test(st.name))
    : template === 'writing' || template === 'survey' ? /^chapter:\d+$/.test(st.part || '') : /^module:\d+$/.test(st.part || '');
  let n = 0;
  for (const st of steps) if (lane(st)) st.swarm = ++n;
}

// What one chapter holds and how its check went (paper-work.js chapterRound): 写的 / 篇幅 / 审稿 / 退回.
function chapterFacts(c) {
  if (!c) return [];
  const body = typeof c.body === 'string' ? c.body : '';
  const refs = new Set(body.match(/\[\[S\d+\]\]/g) || []).size, measured = new Set(body.match(/\{\{F\d+\}\}/g) || []).size;
  const size = body ? body.replace(/\[\[S\d+\]\]|\{\{F\d+\}\}|\s+/g, '').length + ' 字' + (refs ? ' · 引 ' + refs + ' 处文献' : '') + (measured ? ' · 用 ' + measured + ' 条实测' : '') : '';
  return [fact('写的', [c.author ? aiName(c.author) : '', c.attempt > 1 ? '第 ' + c.attempt + ' 稿' : ''].filter(Boolean).join(' · ')),
    fact('篇幅', size, body ? { kind: 'size', chars: body.replace(/\[\[S\d+\]\]|\{\{F\d+\}\}|\s+/g, '').length, refs, measured } : null),
    fact('审稿', c.reviewer ? aiName(c.reviewer) + (c.review ? '：' + c.review : ' 通过') : ''),
    fact('退回', !c.reviewer && c.feedback ? c.feedback : '', !c.reviewer && c.feedback ? listOf([c.feedback], true) : null),
    fact('专家', Array.isArray(c.expertProblems) && c.expertProblems.length ? c.expertProblems.join('；') : '', listOf(c.expertProblems, true))].filter(Boolean).slice(0, 4);
}
// A survey or a plain document: what was compared and chosen, who checked it and what came back.
function documentFacts(d, i) {
  if (!d) return [];
  const dr = d.draft || {};
  // being rewritten: what is here is the sent-back draft, by whoever wrote that one, not by the AI on it now (whose face the step carries)
  const redo = i === 0 && d.step === 'draft' && d.drafts > 0 && d.status !== 'done';
  if (i === 0) return [fact('上一稿', redo && d.author ? '第 ' + d.drafts + ' 稿，' + aiName(d.author) + ' 写的，内容如下' : ''), fact('方案', Array.isArray(dr.options) ? dr.options.map(o => o.title).join(' / ') : dr.title,
      Array.isArray(dr.options) && dr.options.length ? { kind: 'options', items: dr.options.slice(0, 4).map(o => ({ title: clip(o.title, 40), chosen: o.title === dr.chosen })) } : null),
    fact('推荐', dr.chosen ? dr.chosen + (dr.reason ? '：' + dr.reason : '') : ''),
    fact('出处', Array.isArray(dr.sources) && dr.sources.length ? dr.sources.length + ' 条' : '', Array.isArray(dr.sources) && dr.sources.length ? { kind: 'size', refs: dr.sources.length } : null),
    fact('写的', redo ? '' : [d.author ? aiName(d.author) : '', d.drafts > 1 ? '第 ' + d.drafts + ' 稿' : ''].filter(Boolean).join(' · '))].filter(Boolean);
  if (i === 1) {
    const back = (d.reviewHistory || []).slice(-2).map(h => '第 ' + h.draft + ' 稿：' + h.note).join('；');
    return [fact('复核', d.reviewer ? aiName(d.reviewer) + (d.step === 'publish' || d.status === 'done' ? ' 通过' : '') : ''), fact('意见', d.feedback), fact('退回过', back, listOf((d.reviewHistory || []).slice(-3).map(h => '第 ' + h.draft + ' 稿：' + h.note), true)),
      fact('核对', Array.isArray(dr.checks) && dr.checks.length ? dr.checks.length + ' 个方案逐条对过原文' : '')].filter(Boolean);
  }
  return [];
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
    if (d.status === 'done') return { title: '论文', steps: all.map((n, i) => Object.assign(line(n, 'done'), chapterFacts(p.sections[i]).length ? { facts: chapterFacts(p.sections[i]) } : {},
      runOf(p.sections[i]?.runInfo) ? { run: runOf(p.sections[i].runInfo) } : {},
      sectionTree(p.sections[i], 'done') ? { tree: sectionTree(p.sections[i], 'done') } : {})) };
    const now = d.status === 'waiting' ? (p.sections[p.index]?.proof?.decision === 'REVIEW' ? 'wait' : d.waitingForTicket ? 'doing' : 'stuck') : busy ? 'doing' : 'todo';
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
    steps.forEach((st, i) => {
      const f = chapterFacts(p.sections[i]); if (f.length) st.facts = f;
      const run = runOf(p.sections[i]?.runInfo); if (run) st.run = run;
      const tr = sectionTree(p.sections[i], st.state);
      if (tr) { st.tree = tr; st.detail = require('./swarm-tree').count(p.sections[i].tree.nodes) + ' 小节分头写' + (p.sections[i].tree.fallback ? ' · 有一节没写成，整章重写' : ''); }
    });
    const together = steps.filter(st => st.state === 'doing').length;
    return { title: '论文 · ' + p.sections.length + ' 章' + (together > 1 ? ' · ' + together + ' 章同时在写' : ''), steps };
  }
  if (d.status === 'done') return { title: template === 'writing' ? '写作' : '调研', steps: names.map((n, i) => Object.assign(line(n, 'done'), documentFacts(d, i).length ? { facts: documentFacts(d, i) } : {})) };
  const at = d.step === 'publish' ? 2 : d.step === 'review' ? 1 : 0;
  const now = d.status === 'waiting' ? (d.waitingForTicket ? 'doing' : 'stuck') : busy ? 'doing' : 'todo';
  const steps = walk(names, at, now);
  if (at === 0 && d.drafts > 0) steps[0].name += '（第 ' + (d.drafts + 1) + ' 稿）';
  const loopOf = d2 => {   // 复核往返: each draft the reviewer sent back, then where the last one stands
    const back = Array.isArray(d2.reviewHistory) ? d2.reviewHistory.slice(-7) : [];
    if (!back.length) return null;
    return { writer: aiName(d2.author), checker: aiName(d2.reviewer), notes: back.map(h => clip('第 ' + h.draft + ' 稿：' + (h.note || ''), 60)),
      rounds: [...back.map(() => 'back'), d2.status === 'done' || d2.step === 'publish' ? 'ok' : d2.step === 'review' && busy ? 'doing' : 'back'] };
  };
  if (steps[1] && loopOf(d)) steps[1].loop = loopOf(d);
  steps.forEach((st, i) => { if (i <= at) { const f = documentFacts(d, i); if (f.length) st.facts = f; } });
  return { title: template === 'writing' ? '写作' : '调研', steps };
}

// One line per module while the work runs: done, waiting for the user's acceptance, stuck, being written or checked, or to come.
const AI_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', gemini: 'Gemini', grok: 'Grok', glm: 'GLM', kimi: 'Kimi', deepseek: 'DeepSeek' };
const MODULE_STATE = { done: 'done', accepting: 'wait', failed: 'stuck' };
const moduleName = m => '做模块 ' + (m.index + 1) + (m.name ? '「' + String(m.name).slice(0, 24) + '」' : '');
// What one module is for and what really happened to it (local_work.py _module_details): 要做 / 改了 / 文件 / 查出 / 验收.
function moduleFacts(m) {
  const problems = Array.isArray(m.problems) ? m.problems.filter(Boolean) : [];
  const checked = m.checked && m.checked.summary ? (m.checked.outcome === 'ok' ? '通过：' : '要改：') + m.checked.summary : '';
  return [fact('要做', m.what), fact('改了', m.wrote), fact('文件', (m.files || []).slice(0, 6).join('、'), chips(m.files)),
    fact('查出', problems.length ? problems.join('；') : checked, problems.length ? listOf(problems, true) : null),
    fact('验收', Number.isInteger(m.criteria) && m.criteria ? (Number.isInteger(m.passed) ? m.passed + ' / ' + m.criteria + ' 条标准通过' : m.criteria + ' 条验收标准')
      + (m.round > 1 ? ' · 第 ' + m.round + ' 轮' : '') : '',
      Number.isInteger(m.criteria) && m.criteria ? { kind: 'ratio', n: Number.isInteger(m.passed) ? m.passed : null, of: m.criteria, round: Number.isInteger(m.round) ? m.round : 1 } : null)].filter(Boolean);
}

function moduleLines(v, running, workerSteps) {
  const live = new Map();
  for (const w of workerSteps || []) if (Number.isInteger(w?.module) && !live.has(w.module)) live.set(w.module, w);
  return v.modules.map(m => {
    const w = live.get(m.index);
    const l = line(moduleName(m), MODULE_STATE[m.state] || (w ? 'doing' : 'todo'));
    if (l.state === 'wait') l.name += '（等你验收）';
    if (w && l.state === 'doing') {
      l.progressLabel = (w.kind === 'review' ? '检查' : '编写') + '模块 ' + (m.index + 1);
      if (w.waiting) { l.progressLabel = w.waiting.ask ? '等你回答' : w.waiting.queued ? '服务器排队' : '服务器在跑'; l.server = w.waiting; }
      if (w.provider) l.who = (AI_NAMES[w.provider] || String(w.provider)) + (w.kind === 'review' ? ' 在查' : ' 在写');
    }
    else if (l.state === 'todo' && m.state === 'reviewing') l.name += '（写好了，等检查）';
    l.part = 'module:' + m.index;
    const facts = moduleFacts(m);
    if (facts.length) l.facts = facts;
    if (!l.who && m.writer) l.who = aiName(m.writer) + ' 写' + (m.reviewer ? ' · ' + aiName(m.reviewer) + ' 查' : '');
    // who runs it now (the worker's live step) or ran its last write, and its last check (local_work.py _module_details)
    const run = runOf(w && l.state === 'doing' ? w : null) || runOf(m.write_run);
    if (run) l.run = run;
    const check = runOf(m.check_run);
    if (check && !(w && l.state === 'doing' && w.kind === 'review')) l.check = check;
    if (Number.isFinite(m.took) && m.took > 0 && l.state !== 'doing') l.spent = Math.round(m.took * 1000);
    // 复核往返（2026-12-18）: each round the checker sent the module back is a bead, the last one how it stands now
    if (Number.isInteger(m.round) && m.round > 1) l.loop = { writer: run?.ai || aiName(m.writer), checker: check?.ai || aiName(m.reviewer),
      rounds: [...Array(Math.min(m.round, 8) - 1).fill('back'), l.state === 'done' || l.state === 'wait' || m.checked?.outcome === 'ok' ? 'ok' : l.state === 'stuck' ? 'back' : 'doing'] };
    if (Array.isArray(m.after) && m.after.length) l.after = m.after.filter(Number.isInteger).map(i => 'module:' + i);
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
// a request's name as the person said it: its first line, cut at a clause end
const titleOf = room => clause(String(room?.text || '这件事').split('\n')[0].replace(/\s+/g, ' ').trim(), 24);
function current(rooms) {
  return rooms.find(r => r.need) || rooms.find(r => r.running) || [...rooms].reverse().find(r => !finished(r)) || rooms.at(-1) || null;
}

// A step's name without its live detail ("写代码 · 1 / 3 个模块" is still 写代码, "写「方法」（等你核对几句）" still 写「方法」):
// what the lead sentence says and what the timings are kept by.
const base = name => String(name).split(' · ')[0].replace(/（[^）]*）$/, '').trim();

// One sentence over the list, in the voice of the floor: what comes first and after, or what it is on now and what is next.
function lead(steps, waits = false) {
  const i = steps.findIndex(s => s.state !== 'done');
  if (i < 0) return '全部做完了。';
  const s = steps[i], next = steps.slice(i + 1).find(x => x.state !== 'done');
  const then = next ? base(next.name) : '';
  if (s.state === 'wait') return '等你处理「' + base(s.name) + '」' + (then ? '，之后接着' + then : '') + '。';
  if (s.state === 'stuck') return '「' + base(s.name) + '」卡住了，需要你看一下。';
  if (s.state === 'doing' && waits) return '在等要用的资料，拿到就接着' + base(s.name) + '。';
  if (s.state === 'doing' && s.trouble) return s.trouble.head + (s.trouble.mending ? '，AI 在修。' : '，我在自己再试。');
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

function mergeAdjustments(...lists) {
  const out = [];
  for (const list of lists) {
    if (Array.isArray(list)) out.push(...list);
  }
  return out.length ? out : null;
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
    st.value = m ? (m[1] === 'module' ? '模块' + (Number(m[2]) + 1) : '第' + (Number(m[2]) + 1) + '章') : base(st.name);   // what /model takes
    parts.push({ part: st.part, value: st.value,
      title: (m?.[1] === 'chapter' ? '第 ' + (Number(m[2]) + 1) + ' 章' + base(st.name).replace(/^写/, '') : base(st.name).replace(/^做/, '')).slice(0, 40), note: [st.state === 'doing' && st.trouble?.quiet ? '重试中' : STATE_WORD[st.state] || '', mine].filter(Boolean).join(' · '), ...(m ? { check: true } : {}) });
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

const LIVE_PRIVATE_RE = /(?<![A-Za-z0-9_./-])\/(?!\/)(?:[A-Za-z0-9_.-]+\/)+[^\s"'`)）]*|~\/[^\s"'`)）]+|[A-Za-z]:\\[^\s"'`]+|\\\\[^\s"'`]+|\S+@\S+\.\S+|-----BEGIN|```|\b(?:api[_-]?key|token|secret|password)\s*[:=]/i;
const LIVE_REL_PATH_RE = /(?<![:/A-Za-z0-9_.-])(?:\.{1,2}\/)?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+\.[A-Za-z][A-Za-z0-9]{0,7}\b/;
const LIVE_CMD_RE = /\b(?:python3?|bash|sh|torchrun|accelerate|deepspeed|sbatch|ssh|scp|rsync|cuda_visible_devices)\b/i;

function safeSnippet(raw, max, forbid = [], { strictResearch = false } = {}) {
  const s = clip(raw ?? '', max);
  if (!s || LIVE_PRIVATE_RE.test(s)) return '';
  if (strictResearch && (LIVE_REL_PATH_RE.test(s) || LIVE_CMD_RE.test(s))) return '';
  for (const bad of forbid) {
    const token = String(bad || '').trim();
    if (token.length >= 2 && s.includes(token)) return '';
  }
  return s;
}

function surveyEvidenceParts(d) {
  const f = d?.field;
  const parts = [];
  const readN = f ? (f.read ?? f.papers ?? 0) : 0;
  const ftN = f?.fulltext || 0;
  if (readN > 0) parts.push('已读 ' + readN + ' 篇论文' + (ftN ? '（全文 ' + ftN + ' 篇）' : ''));
  if (f?.verdict) parts.push('方向判断「' + (VERDICT[f.verdict] || f.verdict) + '」');
  else if (f?.answer === 'go') parts.push('方向已确认继续');
  if (d?.deep?.status === 'done') parts.push(d.deep.by === 'gemini-member' ? '已纳入 Gemini 会员研究报告' : '已纳入深度研究报告');
  const repoN = Array.isArray(f?.repos) ? f.repos.length : 0;
  if (repoN > 0) parts.push('开源/平台线索 ' + repoN + ' 条');
  const leadScores = fieldScoresText(f?.value);
  if (leadScores) parts.push('四维评分（' + leadScores + '）');
  if (Array.isArray(d?.userNotes) && d.userNotes.length) parts.push('用户补充资料 ' + d.userNotes.length + ' 份');
  if (Array.isArray(d?.surveySearchHistory) && d.surveySearchHistory.length) parts.push('已补查对照文献 ' + d.surveySearchHistory.length + ' 次');
  return parts;
}

function surveyDraftLive(d, state) {
  const ev = surveyEvidenceParts(d);
  if (state === 'done') {
    const dr = d?.draft;
    if (!dr || (!Array.isArray(dr.options) && !dr.chosen && !Array.isArray(dr.sources))) return null;
    const summary = [];
    if (Array.isArray(dr.options) && dr.options.length) summary.push('对比 ' + dr.options.length + ' 个候选方案');
    const chosen = safeSnippet(dr.chosen, 36);
    if (chosen) summary.push('推荐「' + chosen + '」');
    if (Array.isArray(dr.sources) && dr.sources.length) summary.push('引用 ' + dr.sources.length + ' 条可核对出处');
    if (Array.isArray(dr.unverified) && dr.unverified.length) summary.push(dr.unverified.length + ' 处待核实');
    if (!ev.length && !summary.length) return null;
    const segments = [ev.length ? ev.join('、') : '', ...summary].filter(Boolean);
    return {
      step: '方案对比完成',
      basis: clip('依据：' + segments.join('；'), 360),
      ...(d?.author ? { who: aiName(d.author) } : {}),
    };
  }
  const rev = [];
  if (d?.drafts > 0) {
    const fb = safeSnippet(d.feedback, 56);
    rev.push('第 ' + (d.drafts + 1) + ' 稿修订' + (fb ? '（回应复核：' + fb + '）'
      : Array.isArray(d.reviewHistory) && d.reviewHistory.length ? '（回应前 ' + d.reviewHistory.length + ' 轮复核意见）' : ''));
  }
  const segments = [ev.length ? ev.join('、') : '', ...rev].filter(Boolean);
  const basis = segments.length
    ? '依据：' + segments.join('；') + '；对比 2–3 个候选方案利弊并附可核对出处'
    : '依据：结合领域现状与已读材料，对比 2–3 个候选方案利弊并附可核对出处';
  return {
    step: d?.drafts > 0 ? '修订比较方案（第 ' + (d.drafts + 1) + ' 稿）' : '比较方案',
    basis: clip(basis, 360),   // no name here: the author on the ledger wrote the draft before, whoever is on this one comes from the activity
  };
}

function surveyReviewLive(d) {
  const dr = d?.draft;
  const optsN = Array.isArray(dr?.options) ? dr.options.length : 0;
  const srcN = Array.isArray(dr?.sources) ? dr.sources.length : 0;
  const readN = d?.field ? (d.field.read ?? d.field.papers ?? 0) : 0;
  const ftN = d?.field?.fulltext || 0;
  const roundN = Math.max(1, Number(d?.drafts) || 1);
  const redoN = Number(d?.reviewRedos) || 0;
  const details = [];
  if (optsN || srcN) details.push('核对 ' + [optsN ? optsN + ' 个候选方案' : '', srcN ? srcN + ' 条引用出处' : ''].filter(Boolean).join('与'));
  if (readN > 0) details.push('已读 ' + readN + ' 篇材料' + (ftN ? '（全文 ' + ftN + ' 篇）' : ''));
  if (d?.drafts > 0 || (Array.isArray(d?.reviewHistory) && d.reviewHistory.length)) details.push('第 ' + roundN + ' 轮复核');
  if (redoN > 0) details.push('第 ' + redoN + ' 次补全逐方案原文核对');
  if (d?.author) details.push('独立于起草方 ' + aiName(d.author));
  const basis = '依据：由独立复核 AI 逐项核对调研草案、引用出处与方案对照缺口' + (details.length ? '；' + details.join('；') : '');
  return {
    step: redoN > 0 ? '补充逐方案原文核对' : '独立复核',
    basis: clip(basis, 360),
    ...(d?.reviewer && d.reviewer !== d.author ? { who: aiName(d.reviewer) } : {}),
  };
}

function researchRoundTag(r, s) {
  if (!r) return '';
  const variants = s?.ablation?.variants;
  const vi = r.ablationId && Array.isArray(variants) ? variants.findIndex(v => v.id === r.ablationId) : -1;
  if (vi >= 0) return (variants[vi].role === 'external' ? '对比已发表方法 ' : '消融变体 ') + (vi + 1) + '/' + variants.length;
  return Number.isSafeInteger(r.n) && r.n > 0 ? '第 ' + r.n + ' 轮' : '基线轮';
}

function researchThresholds(rm, forbid) {
  if (!Array.isArray(rm?.thresholds) || !rm.thresholds.length) return '';
  const th = rm.thresholds.slice(0, 2)
    .filter(t => t && (t.label || t.key) && t.target !== undefined && t.target !== null)
    .map(t => clip(t.label || t.key, 18) + ' ' + (t.op || '') + ' ' + t.target + (t.unit ? ' ' + t.unit : ''))
    .join('、');
  return safeSnippet(th, 80, forbid, { strictResearch: true });
}

function safeSettingsWords(st, forbid) {
  if (!st || typeof st !== 'object') return '';
  const val = v => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v.value : v);
  const parts = [];
  for (const [k, raw] of Object.entries(st)) {
    if (k === 'seeds' || k === 'seed') continue;
    const x = val(raw);
    const piece = k + ' ' + (Array.isArray(x) ? x.slice(0, 4).join('/') : x && typeof x === 'object' ? clip(JSON.stringify(x), 24) : String(x));
    const cleanPiece = safeSnippet(piece, 36, forbid, { strictResearch: true });
    if (cleanPiece) parts.push(cleanPiece);
    if (parts.length >= 6) break;
  }
  return clip(parts.join(' · '), 64);
}

function researchPlanSnippet(r, forbid) {
  let raw = r?.plan?.what || '';
  if (raw && r?.title && raw.startsWith(r.title)) raw = raw.slice(r.title.length).replace(/^[：:\s—-]+/, '');
  const w = safeSnippet(raw, 68, forbid, { strictResearch: true });
  if (w) return w;
  if (r?.plan?.title && r.plan.title !== r.title) return safeSnippet(r.plan.title, 48, forbid, { strictResearch: true });
  return '';
}

function researchDoneSummary(s, r) {
  const done = (Array.isArray(s?.rounds) ? s.rounds : []).filter(x => x && x !== r && x.step === 'decided' && x.verdict);
  if (!done.length) return '';
  return '已有 ' + done.length + ' 轮实测' + (Number.isSafeInteger(s?.best) ? '（当前最佳第 ' + s.best + ' 轮）' : '');
}

function researchMetricsSummary(r, forbid) {
  const v = verdictWords(r?.verdict);
  if (v) {
    const sv = safeSnippet(v, 96, forbid, { strictResearch: true });
    if (sv) return '实测：' + sv;
  }
  if (r?.data?.metrics && typeof r.data.metrics === 'object') {
    const entries = Object.entries(r.data.metrics).slice(0, 3);
    if (entries.length) {
      const ms = entries.map(([k, val]) => clip(k, 20) + ' ' + (Number.isFinite(val) ? +Number(val).toPrecision(4) : clip(val, 16))).join(' · ');
      const sms = safeSnippet(ms, 72, forbid, { strictResearch: true });
      return '已取回 ' + Object.keys(r.data.metrics).length + ' 项实测指标' + (sms ? '（' + sms + '）' : '');
    }
  }
  return '';
}

function researchStepLive(st, s, act, machine = null) {
  const rm = s?.roadmap;
  const r = Array.isArray(s?.rounds) ? s.rounds.at(-1) : null;
  const forbid = [s?.machine, machine?.name, machine?.host, r?.title, st?.factor].filter(Boolean);
  const roundTag = researchRoundTag(r, s);
  const th = researchThresholds(rm, forbid);
  const goal = safeSnippet(rm?.goal || s?.goal, 48, forbid, { strictResearch: true });
  const hyp = safeSnippet(rm?.hypothesis?.claim, 52, forbid, { strictResearch: true });
  const doneSum = researchDoneSummary(s, r);
  const actStep = String(act?.step || '');

  if (actStep === 'claim-check') {
    const qN = Array.isArray(s?.evidenceReview?.questions) ? s.evidenceReview.questions.length : 0;
    const parts = [roundTag, qN ? '核查 ' + qN + ' 项待确认依据' : '', goal ? '目标「' + goal + '」' : '', th ? '门槛：' + th : ''].filter(Boolean);
    return {
      step: '核对文献依据',
      basis: clip('依据：对照已读文献原文核查实验主张与方法依据' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (actStep === 'mock-review') {
    const parts = [goal ? '目标「' + goal + '」' : '', th ? '门槛：' + th : '', hyp ? '核心假设「' + hyp + '」' : ''].filter(Boolean);
    return {
      step: '立项模拟预审',
      basis: clip('依据：按目标刊会评审维度独立预审实验路线图、指标门槛与潜在漏洞' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (actStep === 'split') {
    const parts = [roundTag, doneSum, th ? '门槛：' + th : ''].filter(Boolean);
    return {
      step: '按影响因素拆分',
      basis: clip('依据：按影响因素拆解并行实验方向，对照达标门槛同时试多组方案' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }

  if (r?.step === 'fork' && Array.isArray(r.fork?.children)) {
    if (st.factor) {
      const fc = (r.fork.factors || []).find(x => x && x.name === st.factor);
      const kids = r.fork.children.filter(c => c && c.factor === st.factor);
      const over = kids.filter(c => c.done || c.failed).length;
      const why = safeSnippet(fc?.why, 60, forbid, { strictResearch: true });
      const parts = [roundTag, '按影响因素分开试，并行 ' + kids.length + ' 个方向（已完成 ' + over + '/' + kids.length + '）', why ? '聚焦：' + why : '', th ? '门槛：' + th : ''].filter(Boolean);
      return { step: '按影响因素分开试', basis: clip('依据：' + parts.join('；'), 320) };
    }
    if (/^试「/.test(st.name)) {
      const c = r.fork.children.find(x => x && '试「' + x.title + '」' === st.name);
      const over = r.fork.children.filter(x => x && (x.done || x.failed)).length;
      const cForbid = [...forbid, c?.title].filter(Boolean);
      const what = safeSnippet(c?.plan?.what, 56, cForbid, { strictResearch: true });
      const params = safeSettingsWords(c?.settings, cForbid);
      const parts = [roundTag, '并行对比 ' + r.fork.children.length + ' 个方案（已完成 ' + over + '/' + r.fork.children.length + '）',
        what ? '方案：' + what : '', params ? '参数：' + params : '', c?.seed != null ? '种子 ' + c.seed : '', th ? '门槛：' + th : ''].filter(Boolean);
      const stepLabel = c?.step && STEP_WORDS[c.step] ? STEP_WORDS[c.step] : '并行试验方案';
      return {
        step: stepLabel,
        basis: clip('依据：' + parts.join('；'), 320),
        ...(c?.who ? { who: aiName(c.who) } : {}),
      };
    }
  }

  const b = base(st.name);
  const id = /^step:(\w+)$/.exec(st.part || '')?.[1]
    || (b === STEP_WORDS.run || b === '换种子重跑' ? 'run' : b === STEP_WORDS.collect ? 'collect' : null);

  if (lookingUp(s)) {
    const asked = (Array.isArray(s.evidenceReview.questions) ? s.evidenceReview.questions : []).map(q => safeSnippet(q?.text, 80, forbid, { strictResearch: true })).filter(Boolean);
    return { step: '在等补查的资料，拿到就接着做', basis: clip('依据：' + (asked.length ? '要查的是：' + asked.join('；') : '写这一步时发现还缺文献依据'), 320) };
  }
  if (id === 'roadmap') {
    const parts = [
      Array.isArray(s?.cycleStarts) && s.cycleStarts.length > 1 ? '第 ' + s.cycleStarts.length + ' 个研究周期' : '',
      goal ? '目标「' + goal + '」' : '',
      th ? '门槛：' + th : '',
      hyp ? '假设「' + hyp + '」' : '',
      Array.isArray(s?.evidenceReview?.questions) && s.evidenceReview.questions.length ? '待核对 ' + s.evidenceReview.questions.length + ' 项文献依据' : '',
    ].filter(Boolean);
    return {
      step: '起草实验路线图',
      basis: clip('依据：结合研究目标与约束起草实验路线图与达标门槛' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'change') {
    const what = researchPlanSnippet(r, forbid);
    const params = safeSettingsWords(r?.data?.settings, forbid);
    const probN = r?.review?.verdict && r.review.verdict !== 'ok' && Array.isArray(r.review.problems) ? r.review.problems.length : 0;
    const parts = [
      roundTag,
      what ? '方案：' + what : '',
      params ? '参数：' + params : '',
      !what && hyp ? '假设「' + hyp + '」' : '',
      th ? '门槛：' + th : (goal ? '目标「' + goal + '」' : ''),
      doneSum,
      r?.returns > 0 ? '第 ' + (r.returns + 1) + ' 次修订' : '',
      probN ? '回应复核 ' + probN + ' 项问题' : '',
    ].filter(Boolean);
    return {
      step: STEP_WORDS.change,
      basis: clip('依据：按本轮方案修改实验代码与配置参数' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'review') {
    const chSum = safeSnippet(r?.change?.summary, 64, forbid, { strictResearch: true });
    const fileN = Array.isArray(r?.change?.files) ? r.change.files.length : 0;
    const parts = [
      roundTag,
      chSum ? '改动：' + chSum : '',
      fileN ? '涉及 ' + fileN + ' 个文件' : '',
      r?.change?.by ? '独立于改动方 ' + aiName(r.change.by) : '',
      r?.returns > 0 ? '第 ' + (r.returns + 1) + ' 次复核' : '',
      th ? '对照门槛：' + th : '',
    ].filter(Boolean);
    return {
      step: STEP_WORDS.review,
      basis: clip('依据：由独立复核 AI 审查改动是否偏离协议或引入问题' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'run') {
    const sw = seedWords(r);
    const params = safeSettingsWords(r?.data?.settings, forbid);
    const what = !params ? researchPlanSnippet(r, forbid) : '';
    const parts = [
      roundTag,
      r?.seedOnly ? '沿用已审代码换种子复现' : '',
      sw,
      rm?.targetSeeds > 1 ? '目标复现 ' + rm.targetSeeds + ' 个种子' : '',
      params ? '参数：' + params : '',
      what ? '方案：' + what : '',
      th ? '检验门槛：' + th : (goal ? '目标「' + goal + '」' : ''),
      doneSum,
    ].filter(Boolean);
    return {
      step: r?.seedOnly ? '换种子重跑' : STEP_WORDS.run,
      basis: clip('依据：按已审实验配置执行训练与指标评测' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'analyze') {
    const met = researchMetricsSummary(r, forbid);
    const sw = seedWords(r);
    const parts = [
      roundTag,
      met,
      !met && th ? '门槛：' + th : '',
      sw,
      doneSum,
      r?.critiques > 0 ? '按第 ' + r.critiques + ' 轮挑毛病意见修订' : '',
    ].filter(Boolean);
    return {
      step: STEP_WORDS.analyze,
      basis: clip('依据：对照达标门槛与实测指标撰写结论并规划下一轮' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'critique') {
    const met = researchMetricsSummary(r, forbid);
    const optN = Array.isArray(r?.conclusion?.options) ? r.conclusion.options.length : 0;
    const parts = [
      roundTag,
      r?.conclusion?.by ? '独立于结论方 ' + aiName(r.conclusion.by) : '',
      met,
      optN ? '审视 ' + optN + ' 个下轮候选方向' : '',
      r?.critiques > 0 ? '第 ' + (r.critiques + 1) + ' 轮复核' : '',
      doneSum,
    ].filter(Boolean);
    return {
      step: STEP_WORDS.critique,
      basis: clip('依据：由独立点评 AI 挑毛病，核查结论实测支撑与潜在遗漏' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (id === 'collect') {
    const parts = [roundTag, th ? '门槛：' + th : '', doneSum].filter(Boolean);
    return {
      step: STEP_WORDS.collect,
      basis: clip('依据：按已确认采集协议录入本批实测数据' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  return null;
}

function evidenceCounts(ev) {
  const sources = Array.isArray(ev?.sources) ? ev.sources.filter(Boolean).length : 0;
  const facts = Array.isArray(ev?.facts) ? ev.facts.length
    : (ev?.facts && typeof ev.facts === 'object' ? Object.keys(ev.facts).length : 0);
  const ablations = Array.isArray(ev?.ablations) ? ev.ablations.length : 0;
  return { sources, facts, ablations };
}

function writingStepLive(st, d, act, allActs = []) {
  const actStep = String(act?.step || '');
  const p = d?.paper;
  const ev = evidenceCounts(p?.evidence);

  if (actStep === 'paper-review') {
    const totalCh = Array.isArray(p?.sections) ? p.sections.length : 0;
    const seats = allActs.filter(a => a && a.step === 'paper-review').length;
    const parts = [
      totalCh ? '全稿共 ' + totalCh + ' 章' : '',
      seats > 1 ? seats + ' 个专家席位并行审稿' : '独立专家团多维度审稿',
      ev.sources ? '核验 ' + ev.sources + ' 条出处' : '',
      ev.facts ? '对照 ' + ev.facts + ' 条核准实测' : '',
    ].filter(Boolean);
    return {
      step: '专家团整篇审稿',
      basis: clip('依据：由独立专家团整篇审稿，核查方法、论证、数据与引用一致性' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }

  const chap = /^chapter:(\d+)$/.exec(st.part || '');
  if (chap && Array.isArray(p?.sections)) {
    const idx = Number(chap[1]);
    const c = p.sections[idx];
    const totalCh = p.sections.length;
    const splitting = /split/.test(actStep);
    const reviewing = !splitting && (/review/.test(actStep) || Boolean(c?.body));
    const attempt = reviewing ? Math.max(1, Number(c?.attempt) || 1) : (Number(c?.attempt) || 0) + 1;
    const body = typeof c?.body === 'string' ? c.body : '';
    const refs = body ? new Set(body.match(/\[\[S\d+\]\]/g) || []).size : 0;
    const measured = body ? new Set(body.match(/\{\{F\d+\}\}/g) || []).size : 0;
    const chars = body ? body.replace(/\[\[S\d+\]\]|\{\{F\d+\}\}|\s+/g, '').length : 0;
    const leafStates = c?.tree?.state && typeof c.tree.state === 'object' ? Object.values(c.tree.state) : [];
    const leafDone = leafStates.filter(x => x === 'done').length;
    const leafProgress = leafStates.length ? '分小节并行起草（已完成 ' + leafDone + '/' + leafStates.length + ' 节）' : '';

    if (splitting) {
      const parts = [
        '第 ' + (idx + 1) + '/' + totalCh + ' 章',
        ev.sources ? '可引 ' + ev.sources + ' 条核验出处' : '',
        ev.facts ? '核准实测 ' + ev.facts + ' 条' : '',
      ].filter(Boolean);
      return {
        step: '拆小节',
        basis: clip('依据：将本章拆分为可并行起草的小节；' + parts.join('；'), 320),
      };
    }
    if (reviewing) {
      const parts = [
        '第 ' + (idx + 1) + '/' + totalCh + ' 章',
        '第 ' + attempt + ' 稿',
        chars ? '约 ' + chars + ' 字' : '',
        refs ? '引用 ' + refs + ' 处文献' : (ev.sources ? '对照 ' + ev.sources + ' 条核验出处' : ''),
        measured ? '核对 ' + measured + ' 条实测数据' : (ev.facts ? '对照 ' + ev.facts + ' 条核准实测' : ''),
        c?.author ? '独立于起草方 ' + aiName(c.author) : '',
        Array.isArray(c?.expertProblems) && c.expertProblems.length ? '待复检 ' + c.expertProblems.length + ' 项专家意见' : '',
      ].filter(Boolean);
      return {
        step: '核稿',
        basis: clip('依据：由独立审稿 AI 核对本章论据、实测数据与文献出处一致性；' + parts.join('；'), 320),
        ...(c?.reviewer && c.reviewer !== c.author ? { who: aiName(c.reviewer) } : {}),
      };
    }
    const parts = [
      '第 ' + (idx + 1) + '/' + totalCh + ' 章',
      attempt > 1 ? '第 ' + attempt + ' 稿修订' : '第 1 稿',
      c?.feedback ? '按前轮审稿退回意见修订' : '',
      c?.previousBody ? '保留已核实段落' : '',
      ev.sources ? '可引 ' + ev.sources + ' 条核验出处' : '',
      ev.facts ? '核准实测 ' + ev.facts + ' 条' : '',
      ev.ablations ? '含 ' + ev.ablations + ' 组消融对比' : '',
      leafProgress,
      Array.isArray(d?.userNotes) && d.userNotes.length ? '纳入 ' + d.userNotes.length + ' 份补充资料' : '',
    ].filter(Boolean);
    return {
      step: '起草定稿',
      basis: clip('依据：按论文提纲、已核对证据与实测记录起草本章正文；' + parts.join('；'), 320),
      ...(c?.author && !c?.body ? { who: aiName(c.author) } : {}),
    };
  }

  const b = base(st.name);
  if (b === '汇总成稿，交给上一层' && Array.isArray(p?.sections)) {
    const allRefs = new Set(), allFacts = new Set();
    for (const sec of p.sections) {
      if (typeof sec?.body !== 'string') continue;
      for (const m of sec.body.match(/\[\[S\d+\]\]/g) || []) allRefs.add(m);
      for (const m of sec.body.match(/\{\{F\d+\}\}/g) || []) allFacts.add(m);
    }
    const parts = [
      '全稿共 ' + p.sections.length + ' 章',
      allRefs.size ? '引用 ' + allRefs.size + ' 处文献' : (ev.sources ? '核验 ' + ev.sources + ' 条出处' : ''),
      allFacts.size ? '使用 ' + allFacts.size + ' 条实测数据' : (ev.facts ? '对照 ' + ev.facts + ' 条核准实测' : ''),
    ].filter(Boolean);
    return {
      step: '汇总成稿',
      basis: clip('依据：汇总各章定稿、图表与引用出处并准备交接；' + parts.join('；'), 320),
    };
  }
  if (b === '起草定稿') {
    const parts = [
      d?.drafts > 0 ? '第 ' + (d.drafts + 1) + ' 稿修订' : '第 1 稿',
      d?.feedback ? '按前轮核稿意见修订' : '',
      Array.isArray(d?.reviewHistory) && d.reviewHistory.length ? '已历 ' + d.reviewHistory.length + ' 轮核稿往返' : '',
      Array.isArray(d?.draft?.sources) && d.draft.sources.length ? '参考 ' + d.draft.sources.length + ' 条出处' : '',
      Array.isArray(d?.userNotes) && d.userNotes.length ? '纳入 ' + d.userNotes.length + ' 份补充资料' : '',
    ].filter(Boolean);
    return {
      step: '起草定稿',
      basis: clip('依据：按本层目标、下层交接材料与可核对出处起草文稿' + (parts.length ? '；' + parts.join('；') : ''), 320),
    };
  }
  if (b === '核稿') {
    const chars = typeof d?.draft?.document === 'string' ? d.draft.document.replace(/\s+/g, '').length : 0;
    const srcN = Array.isArray(d?.draft?.sources) ? d.draft.sources.length : 0;
    const parts = [
      d?.drafts > 0 ? '第 ' + d.drafts + ' 轮核稿' : '',
      chars ? '正文约 ' + chars + ' 字' : '',
      srcN ? '核对 ' + srcN + ' 条引用出处' : '',
      d?.author ? '独立于起草方 ' + aiName(d.author) : '',
    ].filter(Boolean);
    return {
      step: '核稿',
      basis: clip('依据：由独立审稿 AI 核对逻辑、数据与引用出处' + (parts.length ? '；' + parts.join('；') : ''), 320),
      ...(d?.reviewer && d.reviewer !== d.author ? { who: aiName(d.reviewer) } : {}),
    };
  }
  return null;
}

function defaultStepBasis(template, st, room, act) {
  const b = base(st.name);
  if (template === 'survey' && b === '深度研究') return '依据：开展深度文献与公开资料检索，汇总研究背景与参考链接';
  if (st.part?.startsWith('chapter:')) return '依据：正在推进本章写作与核查';
  if (st.part?.startsWith('module:')) {
    return act?.kind === 'review'
      ? '依据：按模块验收标准独立检查代码改动与测试结果'
      : '依据：按已确认大纲与验收标准编写该模块代码';
  }
  if (b === '写大纲') return '依据：拆解需求为可执行模块并明确各模块验收标准';
  const safeActName = safeSnippet(act?.name, 40);
  return safeActName ? '依据：正在执行「' + safeActName + '」' : '依据：正在推进当前步骤';
}

function mergeActivityLive(template, steps, room, machine = null) {
  const acts = Array.isArray(room?.activity) ? room.activity.filter(Boolean) : [];
  const stamp = a => Number(a.updatedAt || a.lastActivity || a.startedAt || 0);
  const latest = list => [...list].sort((a, b) => stamp(b) - stamp(a))[0] || null;
  const isPaperSurvey = template === 'survey' && Boolean(room?.document?.paper);

  // Completed survey comparison carries a concise judgment-basis summary alongside its facts.
  if (template === 'survey' && !isPaperSurvey) {
    for (const st of steps) {
      if (st.state === 'done' && !st.live && base(st.name) === '比较方案') {
        const doneLive = surveyDraftLive(room.document, 'done');
        if (doneLive) {
          st.live = doneLive;
          if (!st.who && doneLive.who) st.who = doneLive.who;
        }
      }
    }
  }

  const doingSteps = steps.filter(st => st.state === 'doing');
  for (const st of doingSteps) {
    const mod = /^module:(\d+)$/.exec(st.part || '');
    const chap = /^chapter:(\d+)$/.exec(st.part || '');
    const rstep = /^step:(\w+)$/.exec(st.part || '');
    let matched = [];
    if (mod) matched = acts.filter(a => a.module === Number(mod[1]));
    else if (chap) matched = acts.filter(a => new RegExp('^' + chap[1] + '(?:-|$)').test(String(a.step || '')));
    else if (rstep) matched = acts.filter(a => a.step === rstep[1] || ['claim-check', 'mock-review', 'split'].includes(a.step));
    const act = latest(matched) || (doingSteps.length === 1 ? latest(acts) : null);
    const actWho = act ? clip(act.who || (act.provider ? aiName(act.provider) : ''), 40) : '';
    const action = act?.liveAction ? clip(act.liveAction, 80) : '';
    const updatedAt = act ? (stamp(act) || null) : null;

    if (st.live) {
      if (act) {
        st.live = {
          ...st.live,
          ...(action ? { action } : {}),
          ...(!st.live.who && actWho ? { who: actWho } : {}),
          ...(updatedAt && (!st.live.updatedAt || updatedAt > st.live.updatedAt) ? { updatedAt } : {}),
        };
        if (!st.who && actWho) st.who = actWho;
      }
      continue;
    }

    let baseLive = null;
    if (template === 'survey' && !isPaperSurvey) {
      const b = base(st.name);
      if (b === '比较方案') baseLive = surveyDraftLive(room?.document, 'doing');
      else if (b === '独立复核') baseLive = surveyReviewLive(room?.document);
    } else if (template === 'research') {
      baseLive = researchStepLive(st, room?.research, act, machine);
    } else if (template === 'writing' || isPaperSurvey) {
      baseLive = writingStepLive(st, room?.document, act, acts);
    }

    if (baseLive) {
      const who = actWho || baseLive.who || '';
      st.live = {
        step: baseLive.step,
        basis: baseLive.basis,
        ...(action ? { action } : {}),
        ...(who ? { who } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      };
      if (!st.who && who) st.who = who;
      continue;
    }

    if (!act) continue;
    const safeActStep = safeSnippet(act.name, 60);
    const stepLabel = chap
      ? (st.progressLabel || (/review/.test(String(act.step || '')) ? '核稿' : /split/.test(String(act.step || '')) ? '拆小节' : '起草定稿'))
      : mod
        ? (st.progressLabel || (act.kind === 'review' ? '检查模块 ' + (Number(mod[1]) + 1) : '编写模块 ' + (Number(mod[1]) + 1)))
        : clip(safeActStep || st.progressLabel || base(st.name), 60);
    st.live = {
      step: stepLabel,
      basis: clip(defaultStepBasis(template, st, room, act), 240),
      ...(action ? { action } : {}),
      ...(actWho ? { who: actWho } : {}),
      ...(updatedAt ? { updatedAt } : {}),
    };
    if (!st.progressLabel && stepLabel) st.progressLabel = clip(stepLabel, 48);
    if (!st.who && actWho) st.who = actWho;
  }

  // Whole-paper expert panel review runs after chapters are done; surface its live basis on the final step without altering state.
  if (!doingSteps.length && (template === 'writing' || isPaperSurvey) && acts.length && steps.length) {
    const reviewActs = acts.filter(a => a.step === 'paper-review');
    if (reviewActs.length) {
      const act = latest(reviewActs);
      const target = steps.at(-1);
      const baseLive = writingStepLive(target, room?.document, act, reviewActs);
      if (baseLive && target) {
        const who = clip(act.who || (act.provider ? aiName(act.provider) : ''), 40);
        const action = act.liveAction ? clip(act.liveAction, 80) : '';
        const updatedAt = stamp(act) || null;
        target.live = {
          ...baseLive,
          ...(action ? { action } : {}),
          ...(who ? { who } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        };
      }
    }
  }
  // Research plan mock-review runs while the drafted roadmap waits for confirmation.
  if (!doingSteps.length && template === 'research' && acts.length) {
    const mockActs = acts.filter(a => a.step === 'mock-review');
    const waitStep = mockActs.length ? steps.find(s => s.state === 'wait') : null;
    if (waitStep && !waitStep.live) {
      const act = latest(mockActs);
      const baseLive = researchStepLive(waitStep, room?.research, act, machine);
      if (baseLive) {
        const who = clip(act.who || (act.provider ? aiName(act.provider) : ''), 40);
        const action = act.liveAction ? clip(act.liveAction, 80) : '';
        const updatedAt = stamp(act) || null;
        waitStep.live = {
          ...baseLive,
          ...(action ? { action } : {}),
          ...(who ? { who } : {}),
          ...(updatedAt ? { updatedAt } : {}),
        };
      }
    }
  }
}

// How the request in hand stands when nothing waits for you, one answer for everywhere that says it in a word (board-feed.js STANDING)
function standingOf(template, room, steps, trouble) {
  if (room.paused || (template === 'research' && room.research?.status === 'stopped')) return 'paused';
  const early = (room.research || room.document)?.early;
  if (early?.waiting) return 'preliminary';
  if (room.running) return early ? 'early' : 'work';
  if (trouble?.quiet) return 'retry';
  if (room.document?.waitingForTicket || lookingUp(room.research)) return 'ticket';
  if (early) return 'early';
  return steps.some(s => s.state !== 'todo') ? 'rest' : 'todo';
}

function floorSteps({ template, routine: r, rooms = [], key = null, now = Date.now(), maxParallel = null, machineOf = null, throttled = null, adjustments = null, troubleOf = () => null }) {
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
    // what stopped a step, drawn in its detail (trouble-figure.js); one the app is trying again by itself is still being done
    for (const st of out.steps) {
      if (st.state !== 'stuck') continue;
      const mod = /^module:(\d+)$/.exec(st.part || ''), t = troubleOf(room.id, mod ? Number(mod[1]) : null);
      if (!t) continue;
      st.trouble = t;
      if (t.quiet) st.state = 'doing';
    }
    // said to stop: no step is being done, whatever its ledger was in the middle of
    if (room.paused) for (const st of out.steps) if (st.state === 'doing') st.state = 'todo';
    const machine = template === 'research' && room.research?.machine && typeof machineOf === 'function'
      ? machineOf(room.research.machine) : null;
    mergeActivityLive(template, out.steps, room, machine);
    const text = String(room.text || '').replace(/\s+/g, ' ').trim();
    const sv = swarmView({
      template, swarm: room.swarm, maxParallel, view: room.view,
      workerSteps: room.workerSteps || [], document: room.document,
      research: room.research, machine, running: room.running,
      usage: room.swarmUsage || null, scope: room.swarmScope || null,
      throttled: room.swarmThrottled ?? room.throttled ?? throttled,
      adjustments: mergeAdjustments(adjustments, room.swarmAdjustments, room.adjustments),
    });
    if (sv && sv.status !== 'unsupported') markLanes(template, out.steps, sv);
    // 几个方向各开了蜂群（2026-12-15 用户：「如果有多个方向，多个蜂群呢？」）: each request sent with /swarm is its own swarm with its own
    // 协调者. The one on hand is swarmView; with others on this floor, swarms lists them all, the one on hand first, each named by its request.
    const swarms = [];
    if (sv) swarms.push({ request: room.id, title: titleOf(room), view: sv, current: true });
    for (const other of rooms) {
      if (other === room || !other.swarm || finished(other)) continue;
      const om = template === 'research' && other.research?.machine && typeof machineOf === 'function' ? machineOf(other.research.machine) : null;
      const ov = swarmView({ template, swarm: other.swarm, maxParallel, view: other.view, workerSteps: other.workerSteps || [], document: other.document,
        research: other.research, machine: om, running: other.running, usage: other.swarmUsage || null, scope: other.swarmScope || null });
      if (ov) swarms.push({ request: other.id, title: titleOf(other), view: ov });
    }
    const state = room.research || room.document;
    const early = state?.early;
    const detail = require('./early-handoff').note(state);
    const decided = decisionsOf(template, room);
    const spent = spentOf(room.view?.spentAI);
    // /swarm N（swarm-view.js）和 /model /effort /plan（request-tuning.js label）由页面以徽章与并行轨道呈现
    out = {
      request: room.id,
      title: (out.title || (text.length > 24 ? text.slice(0, 23) + '…' : text)) + (room.paused && !/（已暂停）$/.test(out.title || '') ? '（已暂停）' : ''),
      ...(room.paused || (template === 'research' && room.research?.status === 'stopped') ? { paused: true } : {}),
      standing: standingOf(template, room, out.steps, troubleOf(room.id)),
      ...(early ? { earlyLead: early.waiting ? (early.blocked ? '先歇一下，在等' : '先做的做完了，在等') + early.name + '定稿' : '先做着', earlyDetail: detail } : {}),
      steps: out.steps,
      ...(room.swarm ? { swarm: room.swarm } : {}),
      ...(sv ? { swarmView: sv } : {}),
      ...(swarms.length ? { swarms: swarms.slice(0, 6) } : {}),
      ...(room.tuning ? { tuning: String(room.tuning).slice(0, 60) } : {}),
      ...(parts.length ? { parts } : {}),
      ...(template === 'research' && aboutResearch(room.research).length ? { about: aboutResearch(room.research) } : {}),
      ...(template === 'research' && pastRounds(room.research).length ? { past: pastRounds(room.research) } : {}),
      ...(decided.length ? { decisions: decided } : {}),
      ...(spent ? { cost: spent } : {}),
    };
  }
  out.lead = lead(out.steps, out.standing === 'ticket').replace(/^还没开始：先/, out.paused ? '暂停在这里：下一步' : '$&');
  if (out.earlyLead) {
    out.lead = out.earlyLead + (out.standing === 'early' ? ' · ' + out.lead : '');
    out.about = [fact('初步结论', out.earlyDetail), ...(out.about || [])].filter(Boolean);
  }
  return key ? track(String(key), out, now) : out;
}

module.exports = { floorSteps, lead };
