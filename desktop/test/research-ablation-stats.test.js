'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const protocol = require('../src/research-protocol');
const registry = require('../src/protocol-registry');
const { splitAudit } = require('../src/research-method');
const { validateMetricsContract } = require('../src/research-preflight');
const { readMetrics } = require('../src/machine');
const ablations = require('../src/research-ablation');
const { nextAction } = require('../src/research');

test('Holm and BH preserve invalid slots and Welch uses the small-sample Student interval', () => {
  const ps = [.04, null, .01, .03, NaN, 2];
  assert.deepEqual(protocol.holmBonferroni(ps), [.06, null, .03, .06, null, null]);
  assert.deepEqual(protocol.benjaminiHochberg(ps), [.04, null, .03, .04, null, null]);
  const c = protocol.compareAgainstBaseline([1, 2, 3], [4, 5, 6]);
  assert.ok(Math.abs(c.ci95[0] - 0.73304) < .0001 && Math.abs(c.ci95[1] - 5.26696) < .0001);
  assert.deepEqual(protocol.welchCI95([2, 2], [1, 1]), [-1, -1]);
  assert.equal(protocol.welchCI95([1], [2, 3]), null);
});

test('failed or malformed controls survive metrics ingestion and block the contract', () => {
  for (const controls of [[{ kind: 'negative', passed: false }], [{ kind: 'positive', passed: false }],
    [{ kind: 'other', passed: true }], [{ kind: 'negative', passed: 'true' }], null]) {
    const data = readMetrics(JSON.stringify({ metrics: { score: 1 }, controls }));
    assert.equal(validateMetricsContract(data).issues[0].code, 'control-failed');
  }
  assert.ok(validateMetricsContract({ metrics: { score: 0 } }).ok);
  assert.ok(protocol.checkControls([{ kind: 'positive', passed: true }]).ok);
});

test('technical repeats and repeat observations of the same subjects do not increase N', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ subjectId: 'person-' + Math.floor(i / 4),
    seed: i % 2, score: Math.floor(i / 4) + 1 }));
  const summary = protocol.aggregateReplicates(rows, 'score');
  assert.deepEqual([summary.independentN, summary.totalRows, summary.technicalCollapseCount, summary.mean], [3, 12, 9, 2]);
  const data = readMetrics(JSON.stringify({ metrics: { score: 20 }, samples: rows }));
  assert.equal(data.metrics.score, 2);
  assert.equal(data.replicates.score.independentN, 3);
  assert.ok(!JSON.stringify(data).includes('person-'));
  const unequal = [{ biologicalReplicate: 1, score: 1 }, ...Array(8).fill({ biologicalReplicate: 2, score: 9 })];
  assert.equal(protocol.aggregateReplicates(unequal, 'score').mean, 5);
});

test('temporal audit uses ordered numeric and ISO intervals and keeps the legacy projection', () => {
  const data = { unit: 'subject', train: ['a'], validation: ['b'], test: ['c'] };
  assert.equal(Object.hasOwn(splitAudit(data), 'temporalOverlap'), false);
  assert.equal(splitAudit({ ...data, timeRanges: { train: [0, 2], test: [2, 4] } }).status, 'disjoint');
  const leak = splitAudit({ ...data, timeRanges: { train: ['2024-01-01', '2024-03-01'],
    validation: ['2024-02-01', '2024-02-03'], test: ['2024-02-02', '2024-03-02'] } });
  assert.equal(leak.status, 'overlap');
  assert.equal(leak.temporalLeak, true);
  assert.equal(leak.temporalOverlap.length, 3);
  assert.throws(() => splitAudit({ ...data, timeRanges: { train: ['2024-02-30', '2024-03-01'], test: [3, 4] } }));
});

test('a registered protocol dispatches without engine changes and exposes serializable form metadata', () => {
  const id = 'synthetic-scale';
  registry.register({ id, label: '合成刻度', matchGoal: goal => goal.includes('刻度'), uiFields: [],
    confirm: input => ({ type: id, id: 'locked', factor: input.factor }), expected: () => ['score'],
    measure: (p, row) => row.score * p.factor, manifest: (_p, values) => ({ sum: values.reduce((a, b) => a + b, 0) }) });
  const p = protocol.confirm({ type: id, factor: 3 });
  assert.deepEqual(protocol.expected(p), ['score']);
  assert.deepEqual(protocol.manifest(p, [protocol.measure(p, { score: 4 })]), { sum: 12 });
  assert.ok(registry.matchGoal('刻度').some(plugin => plugin.id === id));
  assert.deepEqual(JSON.parse(JSON.stringify(registry.metadata(registry.get(id)))).uiFields, []);
});

test('ablation locks reviewed seeds and evaluations, reports missing variants and preserves paid approvals', () => {
  const commit = 'a'.repeat(40), evaluator = 'c'.repeat(64);
  const round = { n: 0, step: 'decided', passed: true, run: { ok: true }, change: { commit }, trace: { commit, seed: 2 },
    critique: { verdict: 'ok' }, data: { metrics: { score: 3 } }, expertTrials: [0, 1].map(seed => ({ seed, commit, metrics: { score: seed + 1 }, replicated: true })) };
  const state = { confirmed: true, rounds: [round], roadmap: { thresholds: [{ key: 'score', op: '>=' }], components: ['甲', '乙'] } };
  assert.throws(() => ablations.startPlan(state, { baseRound: 0, seeds: [0, 2] }), /种子/);
  const plan = ablations.startPlan(state, { baseRound: 0, seeds: [0, 1, 2], evaluationFiles: ['eval.js'], evaluatorDigest: evaluator });
  assert.deepEqual(ablations.missingVariants(plan).map(v => v.id), ['A1', 'A2']);
  for (const v of plan.variants.slice(1)) {
    const n = Number(v.id.slice(1)), variant = { ...round, ablationId: v.id, baseCommit: commit,
      evaluatorDigest: evaluator, n, data: { metrics: { score: n + 4 } } };
    v.round = n;
    assert.equal(ablations.recordResult(plan, { ...variant, evaluatorDigest: 'changed' }), false);
    assert.equal(ablations.recordResult(plan, variant), true);
  }
  const table = ablations.summaryTable(plan);
  assert.equal(plan.status, 'done'); assert.deepEqual(table.missing, []);
  assert.ok(table.rows[1].ci95.every(Number.isFinite));
  assert.ok(table.rows.slice(1).every(r => Number.isFinite(r.pHolm) && Number.isFinite(r.pFdr)));
  assert.deepEqual(nextAction({ ...state, rounds: [{ ...round, step: 'run', run: null, ablationId: 'A1' }] }, { paid: true }), { kind: 'ask', ask: 'paid' });
});

test('both candidate branches fork from A0 and review sends an altered evaluator back before any run', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Research, MARKS } = require('../src/research');
  const comparison = require('../src/research-comparison');
  const { Workspace } = require('../src/workspace');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ablation-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'), '// fixed\n');
  const ws = new Workspace(path.join(root, 'work')), baseCommit = await ws.create(project);
  const files = ['eval.js'], digest = await comparison.stamp(ws, baseCommit, files);
  const engine = new Research({ dir: path.join(root, 'state'), workspaceFor: () => ws, discard: Workspace.discard,
    who: () => ({ maker: 'codex', checker: 'claude' }), runAI: async () => MARKS.review[0] + '\n{"verdict":"ok","problems":[]}\n' + MARKS.review[1] });
  const state = engine.create('test', project, '比较组件');
  state.roadmap = { goal: state.goal, train: 'true', eval: 'node eval.js', thresholds: [] };
  state.ablation = { baseCommit, evaluatorDigest: digest, evaluationFiles: files };
  for (const n of [1, 2]) {
    const round = { n, ablationId: 'A' + n, baseCommit, plan: { title: '比较', what: '去掉组件' },
      step: 'review', problems: [], returns: 0 };
    await comparison.startFrom(ws, round, baseCommit);
    fs.writeFileSync(path.join(ws.files, n === 1 ? 'eval.js' : 'component'), 'different\n');
    const commit = await ws.commit('component ' + n);
    assert.equal((await ws.git(['rev-parse', commit + '^'])).trim(), baseCommit);
    round.change = { commit, summary: '准备变体', by: 'codex' };
    state.rounds.push(round);
    await engine._review(state, new AbortController().signal);
    assert.equal(round.step, n === 1 ? 'change' : 'run');
    if (n === 1) assert.match(round.problems.join(' '), /A0.*评估文件/);
    else assert.equal(round.evaluatorDigest, digest);
  }
});
