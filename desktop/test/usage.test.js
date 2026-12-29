'use strict';
// Counting what the app used of each AI (usage.js): counts and times only, kept 60 days.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { Usage, QUOTA, IN_SESSION } = require('../src/usage');

test('runs are counted per provider: today, 7 and 30 days, by model; old runs are dropped; nothing else is stored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-usage-'));
  let clock = new Date(2026, 10, 23, 15, 0, 0).getTime();
  const day = 24 * 3600 * 1000;
  try {
    const file = path.join(dir, 'usage.json');
    const usage = new Usage(file, { now: () => clock });
    clock -= 70 * day; usage.record('claude', 'opus', 'write', 60000, true);   // dropped later (older than 60 days)
    clock += 50 * day; usage.record('claude', 'opus', 'write', 120000, true);   // 20 days ago: month only
    clock += 15 * day; usage.record('claude', 'sonnet', 'review', 60000, false); // 5 days ago: week
    clock += 5 * day; usage.record('claude', 'opus', 'plan', 180000, true);      // today
    usage.record('codex', null, 'review', 30000, true);
    usage.record('claude', 'opus', 'unknown-mode', 1, true);                     // ignored
    const s = new Usage(file, { now: () => clock }).summary();
    assert.deepEqual(s.claude.today, { runs: 1, minutes: 3, tokens: 0, counted: 0 });
    assert.deepEqual(s.claude.week, { runs: 2, minutes: 4, tokens: 0, counted: 0 });
    assert.deepEqual(s.claude.month, { runs: 3, minutes: 6, tokens: 0, counted: 0 });
    assert.deepEqual(s.claude.models, { opus: 1, sonnet: 1 });
    assert.deepEqual(s.codex.models, { 默认模型: 1 });
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(stored.length, 4, 'the 70-day-old run is gone');
    assert.ok(stored.every(r => Object.keys(r).sort().join() === 'at,mode,model,ms,ok,provider'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('tokens a program reported are kept with the kind of work and summed per provider and per kind; nothing of the prompt is kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-usage-'));
  try {
    const usage = new Usage(path.join(dir, 'usage.json'), { now: () => 1e12 });
    usage.record('claude', 'opus', 'plan', 1000, true, null, { tokens: { input: 30000, output: 2000, cached: 20000 }, promptChars: 9000, kind: '拟定大纲' });
    usage.record('claude', 'opus', 'plan', 1000, true, null, { tokens: { input: 10000, output: 1000 }, promptChars: 900, kind: '拟定大纲' });
    usage.record('codex', null, 'text', 1000, true, null, { tokens: { total: 5000 }, kind: '判断补充还是新需求' });
    usage.record('antigravity', null, 'review', 1000, true, null, { tokens: null, kind: null });
    const s = usage.summary();
    assert.deepEqual([s.claude.week.tokens, s.claude.week.counted, s.codex.week.tokens, s.antigravity.week.counted], [43000, 2, 5000, 0]);
    assert.deepEqual(usage.kinds().map(k => [k.kind, k.runs, k.counted, k.tokens]),
      [['拟定大纲', 2, 2, 43000], ['判断补充还是新需求', 1, 1, 5000], ['检查', 1, 0, 0]]);
    assert.deepEqual(usage.runs[0].tokens, { input: 30000, output: 2000, cached: 20000, total: 32000 });
    assert.equal(usage.runs[0].promptChars, 9000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('quota: only commands verified in each program\'s help; the others are looked up in the program itself', () => {
  assert.deepEqual(QUOTA.grok.args, ['usage', '--json']);
  assert.deepEqual(QUOTA.deepseek.args, ['stats', '--days', '30', '--models']);
  for (const id of ['claude', 'codex', 'antigravity', 'kimi']) {
    assert.equal(QUOTA[id], undefined);
    assert.ok(IN_SESSION[id]);
  }
  for (const spec of Object.values(QUOTA)) for (const arg of spec.args) assert.ok(!/\s/.test(arg));
});

test('request usage separates overlapping AI time, partial prices and failures, and counts only real branches', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-usage-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 0;
  const usage = new Usage(path.join(dir, 'usage.json'), { now: () => clock });
  const add = (at, ms, request, ok = true, extras = {}) => {
    clock = at;
    usage.record('claude', null, 'plan', ms, ok, null, { request, ...extras });
  };
  add(160, 40, 'q-r2c1', false, { tokenCost: 0, promptChars: 200 });
  add(180, 100, 'q', true, { tokenCost: 0.25, promptChars: 500 });
  add(200, 60, 'q-r2c0');
  add(260, 20, 'q');
  add(300, 200, 'q-rewrite');
  add(320, 170, 'q-r2c1-extra');
  const agg = usage.forRequest('q');
  assert.equal(agg.runs, 4);
  assert.equal(agg.failed, 1);
  assert.equal(agg.ms, 220);
  assert.equal(agg.activeMs, 140); // [80,200] + [240,260]
  assert.equal(agg.promptChars, 700);
  assert.equal(agg.promptCounted, 2);
  assert.equal(agg.tokenCost, 0.25);
  assert.equal(agg.costCounted, 2);
  assert.equal(usage.forRequest('q', 150).activeMs, 70);
  assert.equal(usage.forRequest('q', 190).tokenCost, null);
  assert.equal(usage.forRequest('q', 190).promptChars, null);
  assert.equal(usage.forRequest('q', 280), null);
});

test('usage recognizes the same shortened parent as research branch IDs', () => {
  const parent = 'a'.repeat(72);
  const usage = new Usage(null);
  usage.runs = [{ request: require('../src/research-fork').childId(parent, 1, 0), provider: 'claude', at: 100, ms: 50 }];
  assert.equal(usage.forRequest(parent).runs, 1);
});

const flowStats = require('../src/flow-stats');

test('flow export merges retries, concurrent branches and six disjoint wall-clock phases across a restart', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-flow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 0;
  const now = () => clock;
  const file = path.join(dir, 'flow.json'), runs = path.join(dir, 'usage.json');
  const usage = new Usage(runs, { now }), stats = flowStats.create({ file, now });
  const add = (at, ms, mode, request, ok = true, repair = false) => {
    clock = at;
    usage.record('claude', 'sonnet', mode, ms, ok, null, { request, repair, detail: 'private failure',
      tokens: { input: 1000000, output: 0 } });
  };
  add(100, 50, 'plan', 'q');
  const queued = stats.timer('q', 'queue');
  clock = 160; queued();
  add(200, 50, 'write', 'q', false);
  add(250, 50, 'write', 'q', false);
  add(320, 70, 'write', 'q');
  add(350, 160, 'write', 'q-r1c0');
  add(360, 80, 'review', 'q-r1c1');
  add(380, 40, 'review', 'q', true, true);
  const done = stats.timer('q', 'verify');
  clock = 400; done();
  add(410, 400, 'plan', 'q-r1c1-extra');
  add(510, 500, 'plan', 'q'); // after delivery
  const ledger = { started: .1, finished: .48, applied: .5, waits: [[.3, .43], [.41, .46]], stops: { user: { time: 1 } } };
  const routes = {}, filePath = path.join(dir, 'report.json');
  let canceled = true;
  require('../src/story-actions').register({ handle: (name, fn) => { routes[name] = fn; },
    folder: () => '/private', documents: () => dir, getWindow: () => null,
    stats: flowStats.create({ file }), usage: new Usage(runs), call: async () => ledger,
    dialog: { showSaveDialog: async () => ({ canceled, filePath }) } });
  assert.deepEqual(await routes['flow:export']('q'), { saved: null });
  assert.ok(!fs.existsSync(filePath));
  canceled = false;
  assert.deepEqual(await routes['flow:export']('q'), { saved: 'report.json' });
  const text = fs.readFileSync(filePath, 'utf8'), report = JSON.parse(text);
  assert.doesNotMatch(text, /private|detail|prompt/);
  assert.deepEqual([report.runs, report.failed, report.wallMs, report.modelMs], [7, 2, 450, 280]);
  assert.deepEqual(report.phaseMs, { plan: 50, queue: 50, execute: 130, verify: 80, repair: 40, user: 60 });
  assert.equal(report.unattributedMs, 40);
  assert.ok(Math.abs(report.equivalentCny - 7 * 13.4) < 1e-9);
  assert.equal(report.stops.user.time, 1);
});

test('missing prices, incomplete tokens and lost history never masquerade as a free request', () => {
  const stats = flowStats.create(), usage = new Usage(null, { now: () => 1500 });
  const report = () => stats.report('/p', 'q', { started: 1, finished: 2 }, usage);
  assert.equal(report().equivalentCny, 'unknown');
  const record = (model, extras) => usage.record('claude', model, 'plan', 100, true, null, { request: 'q', ...extras });
  record('unknown', { tokens: { input: 1, output: 1 } });
  record('opus', { tokens: { total: 50 } });
  record('sonnet', { tokens: { input: 10, output: 5, partial: true } });
  record('sonnet', { tokens: { input: 10, output: 5, cached: 8 } });
  assert.equal(report().knownCny, 'unknown');
  record('other', { tokenCost: 0.125 });
  assert.deepEqual([report().equivalentCny, report().knownCny, report().unknownRuns], ['unknown', 0.125, 4]);
});

test('turning reporting off preserves real channel routing, model outputs and budget accounting', async t => {
  const { trial } = require('./benchmark-channels');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-flow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'flow.json');
  const run = async enabled => {
    const stats = flowStats.create({ file, enabled });
    const { ms, ...result } = await trial({ flowStats: stats, count: 3, projectCap: 1, latency: 10 });
    if (!enabled) assert.equal(stats.report('/p', 'root', { finished: 2 }), null);
    return result;
  };
  const off = await run(false);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await run(true), off);
  assert.ok(JSON.parse(fs.readFileSync(file)).spans.some(s => s.phase === 'queue' && s.request === 'root'));
});

test('a broken collector cannot replace a model result or error, or leave a reservation open', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-flow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const budget = new (require('../src/budget').MonthlyBudget)(path.join(dir, 'budget.json'));
  const run = fn => budget.runAI('glm', 'task', { request: 'q' }, { name: 'GLM', timeout: 5000, run: fn,
    usage: { record() { throw Error('unavailable'); } } });
  assert.equal(await run(async () => 'ok'), 'ok');
  await assert.rejects(run(async () => { throw Error('model failed'); }), /model failed/);
  assert.equal(budget.totals().reserved, 0);
});

test('a real review repair keeps the same provider and result, and the settled cached-token price', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-flow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1000;
  const now = () => clock;
  const usage = new Usage(path.join(dir, 'usage.json'), { now });
  const budget = new (require('../src/budget').MonthlyBudget)(path.join(dir, 'budget.json'), { now });
  const stats = flowStats.create({ file: path.join(dir, 'flow.json'), now });
  const worker = new (require('../src/worker').Worker)({
    call: async (_, { output }) => ({ problem: output === '{}' ? '缺结论' : null }),
    onRepair: stats.repaired,
    run: (id, prompt, opts) => budget.runAI(id, prompt, opts, { usage, timeout: 1000, run: async provider => {
      assert.equal(provider, 'openai-compat');
      clock += 100;
      return { tail: '{"ok":true}', tokens: { input: 100, cached: 80, output: 10 } };
    } }),
  });
  const options = { request: 'q', mode: 'review', http: { prices: { input: 2, cached: 1, output: 4 } } };
  assert.equal(await worker.readableReview({ request: 'q', step: {}, provider: 'openai-compat', options }, '{}'), '{"ok":true}');
  const report = stats.report('/p', 'q', { started: 1, finished: 2 }, usage);
  assert.deepEqual([report.repairs.fixed, report.phaseMs.repair, report.phaseMs.verify, report.equivalentCny], [1, 100, 0, 0.00016]);
});
