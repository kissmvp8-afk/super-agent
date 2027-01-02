'use strict';
// 运行轨迹自动落盘（core/run-trace-sink.js）：从流程报告到 JSONL 的整条路，脱敏、去重、清旧、写不进去都不影响正事。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sinks = require('../src/core/run-trace-sink');
const { parseJsonl, validateTrace, fromFlowReport } = require('../src/core/run-trace');
const { compare } = require('../src/core/eval-compare');
const flowStats = require('../src/flow-stats');
const { Usage } = require('../src/usage');
const { Worker } = require('../src/worker');

const DAY = 86400000, NOW = Date.UTC(2027, 0, 2, 0, 30);
const FOLDER = '/Users/alice/秘密项目';
const LEDGER = { started: NOW / 1000 - 600, finished: NOW / 1000 - 60, applied: null, steps: 4, unreadable: 0, rechecks: 0, tweaks: 1,
  lost: { format: 1 }, stops: { user: { time: 1 }, ai: {} }, asked: { stops: 1, cards: 0, judged: 0 }, waits: [], first_pass: { passed: 2, modules: 2 } };

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-sink-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function setup(t) {
  const data = temp(t), clock = { at: NOW - 120000 }, now = () => clock.at;
  const usage = new Usage(path.join(data, 'usage.json'), { now });
  usage.record('claude', 'sonnet', 'write', 90000, true, null, { request: 'r1', tokens: { input: 1000, output: 50 },
    effort: { requested: 'high', sent: 'high', how: 'flag' } });
  usage.record('codex', 'unlisted-model', 'review', 30000, true, null, { request: 'r1', tokens: { input: 200, output: 20 } });
  clock.at = NOW;
  return { data, clock, now, usage, stats: flowStats.create({ file: path.join(data, 'flow-stats.json'), now }) };
}
const rowsIn = dir => fs.readdirSync(dir).sort().flatMap(name => parseJsonl(fs.readFileSync(path.join(dir, name), 'utf8')));

test('a flow report lands as one valid, private JSONL row under the UTC date', t => {
  const { data, usage, stats } = setup(t);
  assert.equal(stats.tracesDir, path.join(data, 'traces'));
  const report = stats.report(FOLDER, 'r1', LEDGER, usage);
  assert.equal(stats.recordTrace(report), true);
  const file = path.join(stats.tracesDir, '2027-01-02.jsonl');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^[^\n]+\n$/);
  const [row] = parseJsonl(text);
  assert.equal(validateTrace(row), true);
  assert.deepEqual([row.taskId, row.arm, row.route], ['r1', 'baseline', 'ledger']);
  assert.deepEqual(row.model, { provider: 'claude', model: 'sonnet', effort: 'high', band: null });
  assert.deepEqual([row.cost.inputTokens, row.cost.cachedInputTokens, row.cost.outputTokens], [1200, 0, 70]);
  assert.deepEqual([row.cost.equivalentUsd, row.cost.unknownModels], [null, ['codex:unlisted-model']]);
  assert.deepEqual([row.quality.firstPass, row.quality.tweaks, row.quality.humanInterrupts], [true, 1, 1]);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(stats.tracesDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  // the exported report keeps its old shape: nothing the trace needs leaks into it
  assert.doesNotMatch(JSON.stringify(report), /alice|秘密|usage|finishedAt/);
});

test('paths, tokens, prompts and everything outside the contract never reach the file', t => {
  const dir = path.join(temp(t), 'traces'), sink = sinks.create({ dir, now: () => NOW });
  const key = 'sk-' + 'a'.repeat(24);
  assert.equal(sink.appendFromFlowReport({ request: 'r1', end: NOW, summary: '请帮我写一个登录页', prompt: '请帮我写一个登录页',
    leadBand: { band: 'slim', downgraded: false, reason: 'C:\\Users\\alice\\plan.txt' } }, { folder: FOLDER, model: { provider: 'claude', model: key },
    tools: [{ name: 'run ' + FOLDER, ok: false, errorCode: 'Bearer ' + key, ms: 5, args: '正文' }],
    blindVerdict: { judgedBy: 'alice@host.local', passed: true, notes: '请帮我写一个登录页' }, forbid: ['登录页'] }), true);
  const trace = fromFlowReport({ request: 'r2' }, { projectKey: 'p', arm: 'a', route: 'codename' });
  assert.equal(sink.appendTrace({ ...trace, projectKey: FOLDER, finishedAt: 7, prompt: '请帮我写一个登录页' }, ['codename']), true);
  const text = fs.readFileSync(path.join(dir, '2027-01-02.jsonl'), 'utf8');
  assert.doesNotMatch(text, /alice|秘密|登录|正文|sk-|Bearer|Users|host\.|codename|finishedAt|prompt/);
  const rows = parseJsonl(text);
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(validateTrace(row), true);
});

test('the same task and finish time is written once, a new finish again', t => {
  const { usage, stats, clock } = setup(t);
  const record = ledger => stats.recordTrace(stats.report(FOLDER, 'r1', ledger, usage));
  assert.equal(record(LEDGER), true);
  assert.equal(record(LEDGER), false);
  assert.equal(record({ ...LEDGER, applied: NOW / 1000 }), false, 'delivering it is not a second run');
  assert.equal(rowsIn(stats.tracesDir).length, 1);
  clock.at += DAY;
  assert.equal(record({ ...LEDGER, finished: LEDGER.finished + 3600 }), true, 'changed after delivery and finished again');
  assert.deepEqual(fs.readdirSync(stats.tracesDir).sort(), ['2027-01-02.jsonl', '2027-01-03.jsonl']);

  const sink = sinks.create({ dir: path.join(temp(t), 'traces'), now: () => NOW });
  const trace = arm => fromFlowReport({ request: 'q' }, { projectKey: 'p', arm, route: 'x' });
  assert.deepEqual([sink.appendTrace(trace('a')), sink.appendTrace(trace('a')), sink.appendTrace(trace('b'))], [true, false, true]);
  assert.equal(sink.appendTrace({ ...trace('a'), finishedAt: 9 }), true);
});

test('files past keepDays go, at the start and when the day changes; other files stay', t => {
  const dir = temp(t);
  const touch = name => fs.writeFileSync(path.join(dir, name), '');
  ['2026-12-02.jsonl', '2026-12-03.jsonl', '2027-01-01.jsonl', '2020-01-01.json', 'notes.jsonl'].forEach(touch);
  let at = NOW;
  const sink = sinks.create({ dir, now: () => at });
  const kept = ['2020-01-01.json', '2026-12-03.jsonl', '2027-01-01.jsonl', 'notes.jsonl'];
  assert.deepEqual(fs.readdirSync(dir).sort(), kept);
  at += DAY;
  sink.appendFromFlowReport({ request: 'q', end: at });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['2020-01-01.json', '2027-01-01.jsonl', '2027-01-03.jsonl', 'notes.jsonl']);
});

test('disk trouble and bad input are swallowed, and a failed write may be tried again', t => {
  const root = temp(t), blocked = path.join(root, 'traces');
  fs.writeFileSync(blocked, '');   // a file where the folder should be: fails for every user, root included
  const sink = sinks.create({ dir: blocked, now: () => NOW });
  const report = { request: 'q', end: NOW };
  assert.equal(sink.appendFromFlowReport(report), false);
  fs.unlinkSync(blocked);
  assert.equal(sink.appendFromFlowReport(report), true);
  const denied = t.mock.method(fs, 'appendFileSync', () => { throw Object.assign(Error('read-only'), { code: 'EROFS' }); });
  assert.equal(sink.appendFromFlowReport({ ...report, end: 1 }), false);
  denied.mock.restore();
  for (const bad of [null, undefined, {}, { request: 'q', runs: -1 }]) {
    assert.equal(sink.appendFromFlowReport(bad), false);
    assert.equal(sink.appendTrace(bad), false);
  }
  assert.equal(sink.appendFromFlowReport({ request: 'r', end: 2 }, null), true);
  sinks.create({ dir: root, now: () => { throw Error('clock'); } });

  for (const off of [flowStats.create(), flowStats.create({ file: path.join(root, 'off', 'f.json'), enabled: false })]) {
    assert.equal(off.tracesDir, null);
    assert.equal(off.recordTrace(report), false);
  }
  assert.ok(!fs.existsSync(path.join(root, 'off')));
});

test('eval-compare reads the files as they are', t => {
  const dir = path.join(temp(t), 'traces'), sink = sinks.create({ dir, now: () => NOW });
  for (let i = 0; i < 6; i++) for (const arm of ['baseline', 'candidate']) {
    const report = { request: 'run-' + arm + i, end: NOW, runs: 1, tokenRuns: 1, unknownRuns: 0, equivalentCny: arm === 'baseline' ? 6.7 : 3.35,
      firstPass: { passed: 1, modules: 1 }, tweaks: 0, wallMs: 1000, modelMs: 800 };
    assert.equal(sink.appendFromFlowReport(report, { folder: '/p' + i, taskId: 'q' + i, arm, blindVerdict: { judgedBy: 'user', passed: true } }), true);
  }
  const result = compare({ input: rowsIn(dir), stage: 'screen' });
  assert.equal(result.pairing.paired, 6);
  assert.deepEqual([result.pairing.unpaired, result.pairing.missingBlind, result.totalRatio], [[], [], 0.5]);
  // rows nobody labelled all sit in one arm, which is a valid --baseline file
  const plain = sinks.create({ dir: path.join(temp(t), 'traces'), now: () => NOW });
  plain.appendFromFlowReport({ request: 'r1', end: NOW });
  assert.equal(compare({ input: rowsIn(plain.dir) }).pairing.unpaired.length, 1);
});

test('the worker leaves a trace by itself when a request is finished, and only then', async t => {
  const { data, stats } = setup(t);
  async function work(action, answer, worn = stats) {
    const calls = [], paused = [];
    const worker = new Worker({ workRoot: path.join(data, 'work'), secretOf: () => null, run: async () => assert.fail('no AI here'),
      onEvent: (kind, payload) => { if (kind === 'paused') paused.push(payload.action); if (kind === 'error') assert.fail(payload.message); },
      call: async (method, params) => {
        calls.push(method);
        if (method === 'work.interrupted') return { steps: [] };
        if (method === 'work.next') return { action };
        assert.deepEqual([method, params], ['work.flow_stats', { folder: FOLDER, request: 'r1' }]);
        return answer();
      } });
    worker.flowStats = worn;
    worker.workspace = () => ({ create: async () => {}, outside: () => null });
    await worker.begin(FOLDER, 'r1');
    await new Promise(setImmediate);
    assert.deepEqual(paused, [action]);
    return calls.includes('work.flow_stats');
  }
  const written = () => (fs.existsSync(stats.tracesDir) ? rowsIn(stats.tracesDir) : []);
  assert.equal(await work('wait_person', () => LEDGER), false);
  assert.equal(await work('finished', () => { throw Error('backend gone'); }), true);
  assert.equal(await work('finished', () => null), true);
  assert.equal(await work('finished', () => LEDGER, null), false);
  assert.deepEqual(written(), []);
  assert.equal(await work('finished', () => LEDGER), true);
  await work('finished', () => LEDGER);
  const [row, ...more] = written();
  assert.deepEqual(more, []);
  assert.deepEqual([row.taskId, row.flow.runs, row.cost.inputTokens, row.model.model], ['r1', 2, 1200, 'sonnet'], 'usage is read back from usage.json');
  // nothing on record about its AI runs: no row, rather than one full of blanks
  const bare = flowStats.create({ file: path.join(temp(t), 'flow-stats.json'), now: () => NOW });
  assert.equal(await work('finished', () => LEDGER, bare), true);
  assert.ok(!fs.existsSync(bare.tracesDir));
});

test('exporting the flow report leaves a trace too, even when the save dialog is cancelled', async t => {
  const { stats, usage } = setup(t), routes = {};
  require('../src/story-actions').register({ handle: (name, fn) => { routes[name] = fn; }, folder: () => FOLDER, documents: () => '/',
    getWindow: () => null, stats, usage, call: async () => LEDGER, dialog: { showSaveDialog: async () => ({ canceled: true }) } });
  assert.deepEqual(await routes['flow:export']('r1'), { saved: null });
  await routes['flow:export']('r1');
  assert.equal(rowsIn(stats.tracesDir).length, 1);
});
