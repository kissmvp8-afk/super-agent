'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const registry = require('../src/protocol-registry');
const protocol = require('../src/research-protocol');
const cycles = require('../src/research-cycles');
const obsidian = require('../src/obsidian');

const type = 'ml-benchmark-v1', plugin = registry.get(type);
const input = { type, models: ['base', 'candidate'], datasets: ['dev', 'test'], evaluationSeeds: [0, 7] };
const thresholds = [{ key: 'accuracy', unit: '%', statistic: 'mean', op: '>=', target: 90 }];
const trial = (value, extra = {}) => ({ checkpoint: 'base', group: 'dev', evaluationSeed: 0,
  observations: { accuracy: { type: 'measurement', unit: '%', statistic: 'mean', value, ...extra } } });

test('ML goals expose a serializable list form, with a stable ID for the normalized plan', () => {
  for (const goal of ['机器学习模型评测', 'ML benchmark', 'image classification']) assert.ok(registry.matchGoal(goal).includes(plugin));
  assert.ok(!registry.matchGoal('刹车制动').includes(plugin));
  const fields = JSON.parse(JSON.stringify(registry.metadata(plugin))).uiFields;
  assert.deepEqual(fields.map(f => f.key), ['models', 'datasets', 'evaluationSeeds']);
  assert.ok(fields.every(f => f.kind === 'list'));
  const provided = { ...input, models: [...input.models], evaluationSeeds: ['0', '7'] };
  const plan = protocol.confirm(provided);
  provided.models.pop();
  assert.deepEqual(plan, protocol.confirm(input));
  assert.notEqual(plan.id, protocol.confirm({ ...input, evaluationSeeds: [0, 8] }).id);
  assert.equal(protocol.expected(plan).length, 8);
  assert.deepEqual(protocol.expected(plan).at(-1), { checkpoint: 'candidate', mode: 'test', initial: 7 });
});

test('reject malformed, duplicate or oversized dimensions before the machine can truncate trials', () => {
  for (const patch of [{ models: [] }, { datasets: ['../x'] }, { models: ['a', 'a'] }, { datasets: null },
    { evaluationSeeds: [''] }, { evaluationSeeds: [1, '01'] }, { evaluationSeeds: [0.25] }, { evaluationSeeds: [-1] },
    { evaluationSeeds: [Number.MAX_SAFE_INTEGER + 1] }, { evaluationSeeds: Array.from({ length: 41 }, (_, i) => i) },
    { trainingSeeds: [] }, { trainingSeeds: [1, 1] }]) assert.throws(() => protocol.confirm({ ...input, ...patch }));
  const full = protocol.confirm({ ...input, evaluationSeeds: Array.from({ length: 40 }, (_, i) => i) });
  assert.equal(protocol.expected(full).length, 160);
});

test('only comparable typed measurements pass, and independent training seeds must match the run', () => {
  const plan = protocol.confirm(input);
  const status = raw => protocol.measure(plan, raw, thresholds).status;
  assert.equal(status(trial(90)), 'passed');
  assert.equal(status(trial(89)), 'below');
  assert.equal(status({ ...trial(99), exitCode: 1 }), 'error');
  for (const raw of [null, {}, trial(90, { decimals: 2 }), trial(Infinity), trial(92, { statistic: 'max' }),
    trial(99, { unit: 'ratio' }), trial(99, { type: 'prediction' }), { ...trial(99), evaluationSeed: '0' },
    { ...trial(99), checkpoint: 'outside' }, { ...trial(99), group: 'train' }]) assert.equal(status(raw), 'missing');
  assert.equal(protocol.measure(plan, trial(95), []).status, 'missing');
  const repeated = protocol.confirm({ ...input, trainingSeeds: [42, 81] });
  assert.notEqual(repeated.id, plan.id);
  for (const [reported, run, expected] of [[42, 42, 'passed'], [42, 81, 'missing'], [9, 9, 'missing'], [42, undefined, 'missing']])
    assert.equal(protocol.measure(repeated, { ...trial(95), trainingSeed: reported }, thresholds, run).status, expected);
});

test('first valid measurement, conflicts, coverage gates and paper evidence use the same cases', () => {
  const plan = protocol.confirm(input);
  const measure = (attempt, raw) => ({ ...protocol.measure(plan, raw, thresholds), attempt });
  const low = measure('a', trial(80)), high = measure('b', trial(95));
  const partial = protocol.manifest(plan, [measure('failed', { ...trial(99), exitCode: 2 }), low, low, high,
    measure('outside', { ...trial(99), group: 'train' }), { ...high, protocol: 'different' }]);
  assert.equal(partial.unexpected.length, 2);
  assert.equal(partial.rows[0].chosen, 'a');
  assert.equal(partial.rows[0].history.length, 3);
  assert.equal(partial.counts.below, 1);
  assert.equal(partial.counts.unrun, 7);
  assert.deepEqual(partial.worst, {});
  assert.equal(cycles.covered({ coverage: partial }, plan), false);
  const facts = plugin.paperFacts(partial);
  assert.equal(facts.length, 1);
  assert.match(facts[0][0], /base.*dev.*种子 0.*80 %/);
  assert.equal(facts[0][1].attempt, 'a');
  const conflict = protocol.manifest(plan, [low, { ...high, attempt: 'a' }]);
  assert.equal(conflict.counts.missing, 1);
  assert.deepEqual(plugin.paperFacts(conflict), []);
  const all = protocol.expected(plan).map(({ checkpoint, mode, initial }) =>
    measure('c', { ...trial(97), checkpoint, group: mode, evaluationSeed: initial }));
  const complete = protocol.manifest(plan, [low, ...all]);
  assert.deepEqual(complete.counts, { passed: 7, below: 1, error: 0, missing: 0, unrun: 0 });
  assert.match(plugin.paperSummary(complete)[0], /base.*已测 4 项，达标 3 项/);
  const round = { n: 1, step: 'decided', run: { ok: true }, coverage: complete, data: { metrics: { accuracy: 94 } } };
  assert.equal(cycles.winner([round, { ...round, n: 2, coverage: partial, data: { metrics: { accuracy: 99 } } }], thresholds, plan).round, 1);
});

test('Obsidian roadmap records all benchmark dimensions without braking fields', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ml-roadmap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = protocol.confirm({ ...input, trainingSeeds: [42, 81] });
  const { dir } = obsidian.writeExperiment(root, { project: 'ML', title: '基准', state: { protocol: plan, goal: '评估' },
    round: { n: 1, title: '测试', plan: { what: '对比' }, coverage: protocol.manifest(plan, []) } });
  const text = fs.readFileSync(path.join(dir, '路线图.md'), 'utf8');
  assert.match(text, /模型 base、candidate.*数据集 dev、test.*评测种子 0、7/);
  assert.match(text, /训练种子 42、81/);
  assert.doesNotMatch(text, /停车|初态/);
});
