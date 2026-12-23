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
    return { n: Number.isSafeInteger(r.n) ? r.n : 0, title: clip(r.title || r.plan?.title || '', 24), ...(t ? { label: clip(t.label || t.key, 16), value: numOf(t.value), pass: Boolean(t.pass),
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
  if (!s.roadmap || !s.confirmed) {
    const head = [STEP_WORDS.roadmap, '你确认路线图'];
    const at = s.roadmap ? 1 : 0;
    const now = ask === 'stuck' ? 'stuck' : s.roadmap || ask === 'roadmap' ? 'wait' : (running ? 'doing' : 'todo');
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
    : ask === 'choose' || ask === 'transfer' || ask === 'collect' || (step === 'decided' && ask) ? 'wait' : (running || s.status === 'running' ? 'doing' : step === 'decided' ? 'wait' : 'todo');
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
  if (i === 0) return [fact('方案', Array.isArray(dr.options) ? dr.options.map(o => o.title).join(' / ') : dr.title,
      Array.isArray(dr.options) && dr.options.length ? { kind: 'options', items: dr.options.slice(0, 4).map(o => ({ title: clip(o.title, 40), chosen: o.title === dr.chosen })) } : null),
    fact('推荐', dr.chosen ? dr.chosen + (dr.reason ? '：' + dr.reason : '') : ''),
    fact('出处', Array.isArray(dr.sources) && dr.sources.length ? dr.sources.length + ' 条' : '', Array.isArray(dr.sources) && dr.sources.length ? { kind: 'size', refs: dr.sources.length } : null),
    fact('写的', [d.author ? aiName(d.author) : '', d.drafts > 1 ? '第 ' + d.drafts + ' 稿' : ''].filter(Boolean).join(' · '))].filter(Boolean);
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
  const now = d.status === 'waiting' ? (d.waitingForTicket ? 'wait' : 'stuck') : busy ? 'doing' : 'todo';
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
function lead(steps) {
  const i = steps.findIndex(s => s.state !== 'done');
  if (i < 0) return '全部做完了。';
  const s = steps[i], next = steps.slice(i + 1).find(x => x.state !== 'done');
  const then = next ? base(next.name) : '';
  if (s.state === 'wait') return '等你处理「' + base(s.name) + '」' + (then ? '，之后接着' + then : '') + '。';
  if (s.state === 'stuck') return '「' + base(s.name) + '」卡住了，需要你看一下。';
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
    const text = String(room.text || '').replace(/\s+/g, ' ').trim();
    const machine = template === 'research' && room.research?.machine && typeof machineOf === 'function'
      ? machineOf(room.research.machine) : null;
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
    const decided = decisionsOf(template, room);
    const spent = spentOf(room.view?.spentAI);
    // /swarm N（swarm-view.js）和 /model /effort /plan（request-tuning.js label）由页面以徽章与并行轨道呈现
    out = {
      request: room.id,
      title: (out.title || (text.length > 24 ? text.slice(0, 23) + '…' : text)) + (room.paused && !/（已暂停）$/.test(out.title || '') ? '（已暂停）' : ''),
      ...(room.paused || (template === 'research' && room.research?.status === 'stopped') ? { paused: true } : {}),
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
  out.lead = lead(out.steps).replace(/^还没开始：先/, out.paused ? '暂停在这里：下一步' : '$&');
  return key ? track(String(key), out, now) : out;
}

module.exports = { floorSteps, lead };
