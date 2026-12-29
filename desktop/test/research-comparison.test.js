'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Research, MARKS, nextAction, best, normalizeRoadmap } = require('../src/research');
const comparison = require('../src/research-comparison');
const { measurements } = require('../src/research-method');
const { cycles } = require('../src/research-cycles');
const { Workspace } = require('../src/workspace');
const { MachineStore, Machines } = require('../src/machine');

const optimization = { key: 'distance', direction: 'min', budgetKey: 'steps', budget: 20, rounds: 3, evaluationFiles: ['eval.js'] };
const roadmap = { goal: '在相同训练量下改进制动', train: 'node train.js', eval: 'node eval.js', optimization,
  thresholds: [{ key: 'distance', op: '<=', target: 0.5, label: '距离', unit: 'm' }] };
const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
const plan = { title: '下一个候选', what: '比较另一组参数' };
const conclusion = { conclusion: '比较这个训练量下的实测结果', options: [plan], recommended: 0 };
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-candidates-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return dir;
}

for (const pilotBudget of [null, 5]) test('local comparison starts from winning code and verifies independent seeds: ' +
  (pilotBudget ? 'short pilot' : 'equal training budget'), async t => {
  const proposal = structuredClone(roadmap);
  if (pilotBudget) { proposal.optimization.pilotBudget = pilotBudget; proposal.train += ' {budget}'; }
  const root = temp(t), project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'distance.json'), '0.49');
  fs.writeFileSync(path.join(project, 'train.js'), "require('fs').writeFileSync('steps.json',process.argv[2] || '20')");
  fs.writeFileSync(path.join(project, 'eval.js'), `const fs=require('fs');
const seed=Number(process.env.SUPER_AGENT_SEED);
const steps=Number(fs.readFileSync('steps.json'));
const distance=(fs.existsSync('loser.txt') ? 0.495 : Number(fs.readFileSync('distance.json'))) + (steps<20 ? 0.003 : 0);
fs.writeFileSync('super_agent_metrics.json',JSON.stringify({seed,metrics:{distance,steps},
curves:{distance:[[0,0.8],[10,0.55],[20,distance]]}}));`);
  const store = new MachineStore(path.join(root, 'machines.json')), machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const turns = [], prompts = [], handoffs = [];
  const runAI = async (_provider, prompt, { activity, cwd }) => {
    const step = activity.step;
    if (step === 'roadmap') return marked(step, proposal);
    if (step === 'change') {
      turns.push([fs.readFileSync(path.join(cwd, 'distance.json'), 'utf8'), fs.existsSync(path.join(cwd, 'loser.txt'))]);
      if (turns.length === 2) fs.writeFileSync(path.join(cwd, 'loser.txt'), 'discarded-only code');
      if (turns.length === 3) fs.writeFileSync(path.join(cwd, 'distance.json'), '0.42');
      return marked(step, { summary: '比较候选' });
    }
    if (step === 'analyze' || step === 'critique') prompts.push([step, JSON.parse(prompt.match(/本轮共同核对的实测记录：([^\n]+)/)[1])]);
    return marked(step, step === 'analyze' ? conclusion : { verdict: 'ok', problems: [] });
  };
  const engine = new Research({ dir: path.join(root, 'state'), runAI, who: () => ({ maker: 'codex', checker: 'claude' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard, machines: new Machines(), machineStore: store,
    finished: async (_id, pkg) => handoffs.push(pkg), pollMs: 20 });
  engine.create('case', project, roadmap.goal);
  await engine.start('case');
  engine.confirm('case', { machine: machine.id, autoRounds: 6 });
  await engine.start('case');
  const v = engine.view('case');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  assert.equal(v.best, 2);
  assert.deepEqual(turns, [['0.49', false], ['0.49', false], ['0.49', false]]);
  assert.deepEqual(v.rounds.map(r => r.comparison.from), [undefined, 0, 0]);
  assert.deepEqual(v.rounds.map(r => r.seedReplications || 0), [1, 0, 1]);
  assert.equal(handoffs[0].comparison.mean, 0.42);
  assert.equal(v.cycles[0].best.round, 2);
  assert.equal(handoffs[0].rounds, 3);
  assert.deepEqual(prompts.filter(([k]) => k === 'analyze').map(p => p[1]),
    prompts.filter(([k]) => k === 'critique').map(p => p[1]));
  const budgets = prompts.filter(([k]) => k === 'analyze').map(p => p[1].metrics.steps);
  assert.deepEqual(budgets, pilotBudget ? [5, 20, 20, 5, 5, 20, 20] : [20, 20, 20, 20, 20]);
  if (pilotBudget) {
    assert.equal(v.rounds[2].comparison.pilot.metrics.distance, 0.423);
    assert.equal(v.rounds[2].expertTrials[0].metrics.steps, 20);
  }
  assert.deepEqual(prompts[0][1].curves.distance.points, [[0, 0.8], [10, 0.55], [20, pilotBudget ? 0.493 : 0.49]]);
  assert.equal(fs.readFileSync(path.join(project, 'distance.json'), 'utf8'), '0.49');
});

function measuredState() {
  const state = { confirmed: true, status: 'running', machine: 'm', roadmap: structuredClone(roadmap), rounds: [], sinceUser: 0, autoRounds: 4 };
  const scope = comparison.scope(state);
  for (const [n, distance] of [0.49, 0.42].entries()) state.rounds.push({
    n, step: 'decided', comparison: { scope, evaluator: 'fixed' }, change: { commit: 'c' + n }, trace: { seed: 137, commit: 'c' + n },
    data: { metrics: { distance, steps: 20 } }, verdict: [], passed: true, run: { ok: true }, critique: { verdict: 'ok' },
    expertTrials: [{ comparable: true, seed: 42, commit: 'c' + n, metrics: { distance, steps: 20 } }], conclusion,
  });
  return state;
}

test('only reviewed measurements on the agreed seeds, training budget and guardrails enter the comparison', () => {
  for (const mutate of [
    r => { r.data.metrics.steps = 21; }, r => { r.data.metrics.distance = 0.51; },
    r => { r.trace.seed = 42; }, r => { r.critique.verdict = 'changes'; }, r => { r.trace.commit = 'other'; },
    r => { r.seedIgnored = true; }, r => { r.expertTrials[0].comparable = false; },
    r => { r.comparison.scope = 'different protocol'; },
  ]) {
    const s = measuredState(); mutate(s.rounds[1]);
    assert.equal(best(s).n, 0);
    assert.equal(cycles(s)[0].best.round, 0);
  }
  const s = measuredState(), r = s.rounds.at(-1);
  r.trace.seed = 42; r.expertTrials = [];
  assert.deepEqual(nextAction(s, { paid: true }), { kind: 'replicate' });
  r.step = 'run';
  assert.deepEqual(nextAction(s, { paid: true }), { kind: 'ask', ask: 'paid' });
  assert.throws(() => normalizeRoadmap({ ...roadmap, optimization: { ...optimization, evaluationFiles: ['../eval.js'] } }), /比较方案/);
});

test('persistent independent objections hold the existing measurements at analysis, including on restart', async t => {
  const dir = temp(t);
  let reviews = 0, rewrites = 0, published = 0, allow = false;
  const engine = new Research({ dir, who: () => ({ maker: 'codex', checker: 'claude' }), machineStore: { get: () => null },
    finished: async () => { published++; },
    runAI: async (_p, _prompt, {activity}) => {
      if (activity.step === 'analyze') { rewrites++; return marked('analyze', conclusion); }
      assert.equal(activity.step, 'critique'); reviews++;
      return marked('critique', allow ? { verdict: 'ok', problems: [] } : { verdict: 'changes', problems: ['窗口均值不支持结论'] });
    } });
  const s = engine.create('ant', dir, '根据评估窗口选择候选');
  s.confirmed = true; s.roadmap = { ...roadmap }; delete s.roadmap.optimization;
  s.rounds = [{ n: 0, title: '盲测', plan, change: { commit: 'a' }, trace: { seed: 42, commit: 'a' }, run: { ok: true },
    step: 'analyze', critiques: 0, data: { metrics: { distance: 0.42 }, curves: { distance: [[0, 0.42]] } } }];
  engine.save(s);
  await engine.start('ant');
  const held = engine.get('ant'), r = held.rounds[0];
  assert.deepEqual([r.step, r.stuckAt, reviews, rewrites, published], ['stuck', 'analyze', 3, 3, 0]);
  assert.equal(best(held), null);
  assert.deepEqual(nextAction({ ...held, rounds: [{ ...r, step: 'decided' }] }), { kind: 'ask', ask: 'stuck' });
  await assert.rejects(engine.end('ant'), /复核|验收/);
  await engine.start('ant');
  assert.equal(reviews, 3);
  allow = true; engine.retry('ant', '请用保留的曲线核算'); await engine.start('ant');
  assert.deepEqual([engine.get('ant').status, reviews, published], ['done', 4, 1]);
});

test('long curves retain bounded and explicitly sampled windows instead of only the two endpoints', () => {
  const points = Array.from({length: 240}, (_, i) => [i * 2, i]);
  const curve = measurements({ data: { curves: { reward: points } } }).curves.reward;
  assert.equal(curve.retainedSampleWindows.length, 8);
  assert.deepEqual(curve.retainedSampleWindows[0], { firstStep: 0, lastStep: 58, count: 30, mean: 14.5 });
});

test('a passing code review cannot move the baseline evaluator or omit a declared evaluation file', async t => {
  const dir = temp(t), project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'), '// original evaluation');
  const ws = new Workspace(path.join(dir, 'work'));
  const original = await ws.create(project);
  fs.writeFileSync(path.join(ws.files, 'eval.js'), '// easier evaluation');
  const changed = await ws.commit('alter scoring');
  const engine = new Research({ dir: path.join(dir, 'research'), workspaceFor: () => ws, discard: Workspace.discard,
    who: () => ({ maker: 'codex', checker: 'claude' }), runAI: async () => marked('review', { verdict: 'ok', problems: [] }) });
  const s = engine.create('review', project, roadmap.goal);
  s.roadmap = structuredClone(roadmap);
  const r = { n: 0, step: 'review', plan, problems: [], returns: 0, comparison: { scope: comparison.scope(s) },
    baseCommit: original, change: { commit: changed, summary: 'candidate', by: 'codex' } };
  s.rounds.push(r);
  await engine._review(s, new AbortController().signal);
  assert.deepEqual([r.step, r.review.verdict], ['change', 'changes']);
  assert.match(r.problems[0], /恢复基线/);
  s.roadmap.optimization.evaluationFiles = ['absent.js'];
  await engine._review(s, new AbortController().signal);
  assert.match(r.problems[0], /补齐/);
  assert.equal(r.comparison.evaluator, undefined);
});

test('without a hard threshold the fixed-budget maximum uses the same seeds, keeps ties, and ends without inventing a winner', () => {
  const s = measuredState();
  const rm = normalizeRoadmap({ ...roadmap, thresholds: [], optimization: { ...optimization, rounds: 2, direction: 'max' } });
  s.roadmap = rm;
  for (const r of s.rounds) r.comparison.scope = comparison.scope(s);
  assert.equal(best(s).n, 0);
  const later = s.rounds.at(-1);
  later.expertTrials[0].metrics.distance = 0.49; later.data.metrics.distance = 0.49;
  assert.equal(best(s).n, 0);
  later.data.metrics.distance = 0.51;
  assert.equal(best(s).n, 1);
  assert.equal(comparison.ranking(s).mean, 0.5);
  for (const r of s.rounds) r.seedIgnored = true;
  assert.equal(best(s), null);
  assert.match(nextAction(s).why, /没有通过/);
});

test('resuming an old pending handoff cannot publish a winner whose review is still open', async t => {
  const dir = temp(t), engine = new Research({ dir, finished: () => assert.fail('unexpected publication') });
  const state = engine.create('old', dir, '保留测量');
  Object.assign(state, { status: 'done', publicationPending: true, handoff: { best: { n: 0 } },
    rounds: [{ n: 0, step: 'decided', critique: { verdict: 'changes', problems: ['请核对窗口'] } }] });
  engine.save(state);
  await engine.end('old');
  const held = engine.get('old');
  assert.equal(held.publicationPending, undefined);
  assert.equal(held.ask.kind, 'stuck');
  assert.match(held.ask.words, /第 0 轮/);
  assert.equal(held.rounds[0].critique.verdict, 'changes');
});

test('different starting checkpoints are separate comparisons and earlier cycles keep their recorded winner', () => {
  const s = measuredState();
  assert.equal(best(s).n, 1);
  s.cycleStarts = [{ n: 2 }];
  s.cycleResume = { commit: 'new-base', checkpoint: 'new.pt' };
  assert.equal(best(s), null);
  assert.deepEqual(cycles(s).map(c => c.best?.round ?? null), [1, null]);
});

test('exhausted counts only the active scope, shortPilot enforces expert/evaluator gates, and round 0 can fix a newly added evaluator', async t => {
  const s = measuredState();
  s.roadmap.optimization.rounds = 2;
  for (const r of s.rounds) r.comparison.scope = comparison.scope(s);
  assert.equal(comparison.exhausted(s), true);
  s.cycleStarts = [{ n: 2 }];
  s.cycleResume = { commit: 'new-base', checkpoint: 'new.pt' };
  assert.equal(comparison.exhausted(s), false, 'a new comparison scope must not be exhausted by prior cycle rounds');

  const sp = measuredState();
  sp.roadmap.optimization.pilotBudget = 5;
  const pilotRound = sp.rounds.at(-1);
  pilotRound.comparison.scope = comparison.scope(sp);
  pilotRound.trace.seed = 42;
  pilotRound.data.metrics.steps = 5;
  pilotRound.data.metrics.distance = 0.2;
  pilotRound.expertTrials = [];
  assert.equal(comparison.needsConfirmation(sp, pilotRound), true);
  pilotRound.expertProblems = ['需核对数据泄漏'];
  assert.equal(comparison.needsConfirmation(sp, pilotRound), false);
  delete pilotRound.expertProblems;
  delete pilotRound.comparison.evaluator;
  assert.equal(comparison.needsConfirmation(sp, pilotRound), false);

  const dir = temp(t), project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'train.js'), '// trainer');
  const ws = new Workspace(path.join(dir, 'work'));
  const baseCommit = await ws.create(project);
  fs.writeFileSync(path.join(ws.files, 'eval.js'), '// v1 buggy');
  const commit1 = await ws.commit('add eval v1');
  const engine = new Research({ dir: path.join(dir, 'research'), workspaceFor: () => ws, discard: Workspace.discard,
    who: () => ({ maker: 'codex', checker: 'claude' }), runAI: async () => marked('review', { verdict: 'ok', problems: [] }) });
  const state = engine.create('r0fix', project, roadmap.goal);
  state.roadmap = structuredClone(roadmap);
  const r0 = { n: 0, step: 'review', plan, problems: [], returns: 0, comparison: { scope: comparison.scope(state) },
    baseCommit, change: { commit: commit1, summary: 'add eval v1', by: 'codex' } };
  state.rounds.push(r0);
  await engine._review(state, new AbortController().signal);
  assert.equal(r0.step, 'run');
  const stamp1 = r0.comparison.evaluator;
  assert.ok(stamp1);
  fs.writeFileSync(path.join(ws.files, 'eval.js'), '// v2 fixed bug');
  r0.change.commit = await ws.commit('fix eval v2');
  r0.step = 'review';
  await engine._review(state, new AbortController().signal);
  assert.equal(r0.step, 'run', 'round 0 fixing its newly created evaluator must not lock itself out');
  assert.notEqual(r0.comparison.evaluator, stamp1);

  const isolated = path.join(dir, 'run-work');
  const tokenDir = path.join(isolated, '.super-agent-run', 'job-123456', 'work');
  fs.mkdirSync(tokenDir, { recursive: true });
  fs.writeFileSync(path.join(tokenDir, 'temp.txt'), 'tmp');
  await new Machines().cleanupIsolated({ kind: 'local', sourceFolder: isolated }, 'job-123456');
  assert.equal(fs.existsSync(tokenDir), false);
});

const { MonthlyBudget } = require('../src/budget');
function cohort() {
  const state = { roadmap: { ...roadmap, optimization: { ...optimization, rounds: 4, pilotBudget: 5 } }, rounds: [] };
  const scope = comparison.scope(state);
  // Baseline, early plateau, late improvement, flat loser. Store the complete outcomes separately.
  const pairs = [[.4,.42,.36],[.35,.35,.39],[.42,.54,.28],[.47,.47,.46]].map(([distance, prior, end], n) => {
    const commit = 'rev' + n;
    const pilot = { n, step: 'decided', critique: { verdict: 'ok' }, change: { commit }, trace: { commit, seed: 42 },
      run: { ok: true, job: { token: commit } }, comparison: { scope, evaluator: 'fixed' },
      data: { metrics: { steps: 5, distance }, curves: { distance: [[3, prior], [5, distance]] } } };
    const final = structuredClone(pilot);
    final.comparison.pilot = { metrics: pilot.data.metrics };
    final.data = { metrics: { steps: 20, distance: end }, seedRuns: [42,137].map(seed => ({ seed, metrics: { steps: 20, distance: end } })) };
    return { pilot, final, slow: n === 2 };
  });
  return { state, pairs };
}

test('VOI filters permissions, prices, budget, scope and evaluator without changing final scoring', t => {
  const { state, pairs } = cohort();
  state.rounds.push(pairs[0].final);
  const budget = new MonthlyBudget(path.join(temp(t), 'budget.json'));
  budget.setLimit(10);
  const offer = { round: pairs[2].pilot, allowed: true, paid: true, cost: 5 };
  const before = structuredClone(state);
  for (const override of [{ allowed: false }, { allowed: undefined }, { cost: 11 }, { cost: NaN }, { cost: null }, { cost: 0 }])
    assert.equal(comparison.recommend(state, [{ ...offer, ...override }], budget), null);
  for (const change of [{ evaluator: 'other' }, { scope: comparison.scope({ ...state,
    roadmap: { ...state.roadmap, optimization: { ...optimization, direction: 'max' } } }) }]) {
    const round = structuredClone(offer.round);
    Object.assign(round.comparison, change);
    assert.equal(comparison.recommend(state, [{ ...offer, round }], budget), null);
  }
  const pick = comparison.recommend(state, [{ ...offer, round: pairs[1].pilot, cost: 10 }, offer], budget);
  assert.equal(pick.n, 2);
  assert.equal(pick.exploration && pick.requiresApproval, true);
  assert.equal(comparison.recommend(state, [{ ...offer, round: pairs[1].pilot, cost: 1 }, offer], budget).n, 1);
  assert.deepEqual(state, before);
  assert.equal(comparison.ranking(state, [offer.round]), null);
  state.rounds[0].comparison.exploration = true;
  assert.equal(comparison.recommend(state, [offer], budget), null);
  assert.equal(budget.data.charges.length, 0);
});

test('same approval reserves once across reload and settlement', t => {
  const file = path.join(temp(t), 'monthly.json');
  const budget = new MonthlyBudget(file);
  budget.setLimit(5);
  const args = ['approval', 5, 60000, budget.terms(5).key, 'project'];
  const first = budget.reserveValidation(...args);
  assert.equal(first.created, true);
  const reopened = new MonthlyBudget(file);
  assert.deepEqual(reopened.reserveValidation(...args), { id: first.id, created: false });
  assert.equal(reopened.totals().reserved, 5);
  reopened.finish(first.id, 60000);
  assert.equal(reopened.reserveValidation(...args).created, false);
  assert.equal(reopened.data.charges.length, 1);
});

// Input pairs are snapshots before and after full training. Only reveal approved results to subsequent decisions.
function replay({ state, pairs }) {
  const full = [], selected = [], legacy = [];
  let cost = 0, baseline = 0, slow = 0, misses = 0, legacyCost = 0;
  for (const { pilot, final, slow: late } of pairs) {
    assert.equal(typeof late, 'boolean');
    assert.equal(pilot.n, final.n);
    assert.equal(pilot.comparison.scope, comparison.scope(state));
    assert.equal(pilot.change.commit, final.change.commit);
    assert.deepEqual(pilot.data.metrics, final.comparison.pilot.metrics);
    assert.equal(pilot.comparison.evaluator, final.comparison.evaluator);
    assert.ok(comparison.shortPilot(state, pilot) && comparison.eligibleRun(state, pilot));
    assert.ok(comparison.ranking(state, [final]));
    const screen = comparison.runBudget(state, pilot);
    const validation = comparison.runBudget(state, final) * comparison.requiredSeeds(state).length;
    baseline += screen + validation;
    cost += screen;
    legacyCost += screen;
    if (comparison.needsConfirmation({ ...state, rounds: legacy }, pilot)) {
      legacyCost += validation;
      legacy.push(final);
    }
    const pick = comparison.recommend({ ...state, rounds: selected }, [{ round: pilot, allowed: true, paid: false, cost: validation }]);
    full.push(final);
    if (late) { slow++; if (!pick) misses++; }
    if (!pick) continue;
    cost += validation;
    selected.push({ ...final, comparison: { ...final.comparison, exploration: pick.exploration } });
  }
  const reference = comparison.ranking(state, full).mean, actual = comparison.ranking(state, selected)?.mean;
  const qualityDelta = state.roadmap.optimization.direction === 'min' ? reference - actual : actual - reference;
  const saved = (baseline - cost) / baseline, missRate = slow ? misses / slow : null;
  return { reference, actual, qualityDelta, baseline, cost, saved, missRate, legacyCost, legacyMean: comparison.ranking(state, legacy)?.mean,
    passes: qualityDelta >= 0 && saved >= .15 && missRate !== null && missRate <= .05 };
}

test('offline replay includes every pilot, protects late improvement and rejects a missed winner', () => {
  const sample = cohort();
  const report = replay(sample);
  console.log('2A synthetic', report);
  assert.deepEqual(report, { reference: .28, actual: .28, qualityDelta: 0, baseline: 180, cost: 140, saved: 40/180, missRate: 0, legacyCost: 100, legacyMean: .36, passes: true });
  const max = cohort();
  max.state.roadmap.optimization.direction = 'max';
  for (const { pilot, final } of max.pairs) {
    for (const r of [pilot, final]) {
      r.comparison.scope = comparison.scope(max.state);
      r.data.metrics.distance *= -1;
    }
    for (const point of pilot.data.curves.distance) point[1] *= -1;
    for (const run of final.data.seedRuns) run.metrics.distance *= -1;
  }
  assert.equal(replay(max).passes, true);
  const expensive = cohort();
  expensive.pairs.pop();
  assert.equal(replay(expensive).passes, false);
  sample.pairs[2].pilot.data.curves = {};
  assert.equal(replay(sample).missRate, 1);
  assert.equal(replay(sample).passes, false);
  if (process.env.RESEARCH_REPLAY) console.log('2A historical', replay(JSON.parse(fs.readFileSync(process.env.RESEARCH_REPLAY, 'utf8'))));
});

test('manual exploration rechecks the quote and waits for paid approval before running', t => {
  const dir = temp(t);
  const machine = { id: 'rental', paid: true, price: 2, maxHours: 1 };
  const budget = new MonthlyBudget(path.join(dir, 'monthly.json'));
  const engine = new Research({ dir, budget, machineStore: { get: () => machine, list: () => [machine] } });
  const { state, pairs } = cohort();
  const current = pairs[2].pilot;
  current.comparison.result = 'screened';
  state.rounds = [pairs[0].final, current];
  state.machine = machine.id;
  for (const r of state.rounds) {
    r.comparison.scope = comparison.scope(state);
    r.plan = plan;
    r.conclusion = conclusion;
  }
  engine.save({ ...engine.create('case', dir, roadmap.goal), ...state, confirmed: true, ask: { kind: 'choose' } });
  engine.planOnlyFor = () => true;
  assert.equal(engine.view('case').exploration, null);
  engine.planOnlyFor = () => false;
  machine.price = null;
  assert.equal(engine.view('case').exploration, null);
  machine.price = 2;
  const pick = { exploration: engine.view('case').exploration.version };
  budget.setLimit(3);
  assert.equal(engine.view('case').exploration, null);
  assert.throws(() => engine.choose('case', pick), /复验条件/);
  assert.equal(engine.get('case').rounds.at(-1).step, 'decided');
  budget.setLimit(10);
  engine.choose('case', { exploration: engine.view('case').exploration.version });
  const pending = engine.get('case');
  assert.equal(nextAction(pending, { paid: true }).ask, 'paid');
  assert.equal(comparison.runBudget(pending, pending.rounds.at(-1)), 20);
  assert.equal(comparison.ranking(pending).mean, .36);
  assert.equal(budget.data.charges.length, 0);
  assert.throws(() => engine.choose('case', pick));
});
