'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Usage } = require('../src/usage');
const { create } = require('../src/flow-stats');
const { TRACE_VERSION, fromFlowReport, validateTrace, redactTrace, serializeJsonl, parseJsonl } = require('../src/core/run-trace');

const meta = { projectKey: 'p1', arm: 'candidate', route: 'lead-1a' };

test('real flow report preserves overlap, module counts, accepted costs, cached tokens and last leadBand', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-trace-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = () => 1800, request = 'private-request';
  const stats = create({ file: path.join(dir, 'stats.json'), now });
  stats.band(request, { band: 'guarded', downgraded: true, reason: 'round' });
  const usage = new Usage(path.join(dir, 'usage.json'), { now });
  usage.record('claude', 'sonnet', 'write', 500, true, null, { request, tokens: { input: 1e6, output: 0 } });
  usage.record('openai-compat', 'custom', 'review', 300, true, null,
    { request: request + '-r0c1', tokenCost: 6.7, tokens: { input: 80, cached: 65, output: 10 } });
  const ledger = { started: 1, finished: 2, first_pass: { passed: 1, modules: 2 }, tweaks: 3, asked: { cards: 1, judged: 2, stops: 1 },
    stops: { user: { time: 1 }, ai: { rounds: 1 } }, lost: { format: 1, program: 2 } };
  const report = stats.report(dir, request, ledger, usage);
  const trace = fromFlowReport(report, { ...meta, usage, taskId: 'q1', model: { provider: 'claude', model: 'sonnet', effort: 'high' },
    quotaShare: 0.1, firstResultMs: 550, postDeliveryReturns: 1, blindVerdict: { judgedBy: 'user', passed: true, notes: '窄屏、通过' } });
  assert.equal(trace.version, 1);
  assert.equal(TRACE_VERSION, trace.version);
  assert.equal(validateTrace(trace), true);
  assert.deepEqual(trace.timing, { activeMs: 500, totalMs: 1000, firstResultMs: 550 });
  assert.deepEqual(trace.model, { provider: 'claude', model: 'sonnet', effort: 'high', band: { band: 'guarded', downgraded: true, reason: 'round' } });
  assert.deepEqual(trace.cost, { equivalentUsd: 3, inputTokens: 1000080, cachedInputTokens: 65, outputTokens: 10, quotaShare: 0.1, unknownModels: [] });
  assert.deepEqual(trace.quality, { firstPass: false, postDeliveryReturns: 1, tweaks: 3, humanInterrupts: 4, stops: ledger.stops, lost: ledger.lost });
  assert.deepEqual(trace.flow.firstPass, ledger.first_pass);
  assert.deepEqual(trace.flow.phaseMs, report.phaseMs);
  assert.deepEqual(trace.safety, { unauthorizedWrite: 0, wrongVersionWrite: 0, duplicateCharge: 0, skippedRequiredCheck: 0 });
  const text = serializeJsonl([trace, trace]);
  assert.doesNotMatch(text, /private-request/);
  assert.deepEqual(parseJsonl('\n' + text.replaceAll('\n', '\r\n')), [trace, trace]);
});

test('unknown pricing, total-only tokens and absent observations do not turn into zero', () => {
  const usage = new Usage(null);
  usage.runs = [
    { request: 'q', provider: 'claude', model: 'opus', at: 1500, ms: 42, tokenCost: 1 },
    { request: 'q', provider: 'codex', model: 'unlisted', at: 1800, ms: 80, tokens: { total: 23 } },
    { request: 'q', provider: 'codex', model: 'after', at: 2300, ms: 80 },
  ];
  const report = create().report('/private', 'q', { started: 1, finished: 2, first_pass: { passed: 0, modules: 0 } }, usage);
  const row = fromFlowReport(report, { ...meta, usage });
  assert.deepEqual(row.cost.unknownModels, ['codex:unlisted']);
  assert.deepEqual([row.flow.knownCny, row.flow.unknownRuns, row.flow.tokens], [1, 1, 23]);
  assert.deepEqual([row.cost.equivalentUsd, row.cost.inputTokens, row.quality.firstPass, row.quality.postDeliveryReturns, row.timing.firstResultMs],
    [null, null, null, null, null]);
  assert.equal(fromFlowReport(report, meta).cost.equivalentUsd, null);
  usage.runs.shift(); // a later, incomplete snapshot must not change the frozen report
  assert.deepEqual(fromFlowReport(report, { ...meta, usage }).cost.unknownModels, ['unknown']);
});

test('manual annotations cannot clear an incident and numeric tool codes survive JSONL', () => {
  const report = { request: 'q', safety: { duplicateCharge: 2 } };
  const row = fromFlowReport(report, { ...meta, safety: { duplicateCharge: 0, unauthorizedWrite: 1 },
    tools: [{ name: 'verify.preflight', ok: false, errorCode: -32602 }] });
  const [copy] = parseJsonl(serializeJsonl([row]));
  assert.equal(copy.safety.duplicateCharge, 2);
  assert.equal(copy.safety.unauthorizedWrite, 1);
  assert.deepEqual(copy.tools, [{ name: 'verify.preflight', ok: false, errorCode: '-32602', ms: null }]);
  assert.throws(() => fromFlowReport(report, { ...meta, safety: { typo: 1 } }), /safety/);
});

test('projection redacts paths, credentials, hosts, arbitrary prompt/source and nested extras at every boundary', () => {
  const token = 'sk-' + 'a'.repeat(24);
  const dirty = fromFlowReport({ request: 'q', summary: 'internal-prompt' }, meta);
  dirty.projectKey = '/Users/alice/private workspace';
  dirty.taskId = 'C:\\Users\\alice\\file.txt';
  dirty.model.model = token;
  dirty.model.provider = 'host.example.org';
  dirty.model.band = { band: 'slim', downgraded: false, reason: 'privatePrompt', prompt: 'private body' };
  dirty.cost.unknownModels = ['train.internal', 'privatePrompt'];
  dirty.quality.lost['/home/alice'] = 1;
  dirty.tools = [{ name: 'check_run', errorCode: 'Bearer ' + token, ok: false, ms: 7, args: 'sourcecode' }];
  dirty.blindVerdict = { judgedBy: 'reviewer@host.local', passed: true, notes: 'const body = "sourcecode";\nssh remote-server' };
  dirty.prompt = 'private body';
  const safe = redactTrace(dirty, ['privatePrompt']);
  const text = serializeJsonl([dirty], ['privatePrompt']);
  assert.doesNotMatch(text, /alice|private|sourcecode|remote-server|reviewer|host\.|train\.|sk-|Bearer|Users|home/i);
  assert.deepEqual(parseJsonl(text), [safe]);
  assert.equal(safe.blindVerdict.passed, true);
  assert.equal(safe.tools[0].name, 'check_run');
  assert.notEqual(safe.projectKey, redactTrace({ ...dirty, projectKey: '/Users/alice/other' }).projectKey);
  assert.equal(dirty.model.model, token);
  assert.throws(() => validateTrace(dirty), /projectKey/);
  for (const notes of ['\\\\nas\\personal data', 'file:///tmp/secret', 'https://external.example', 'token=abc', '127.0.0.1', '请帮我实现私密需求']) {
    dirty.blindVerdict.notes = notes;
    assert.ok(!serializeJsonl([dirty]).includes(notes));
    assert.equal(redactTrace(dirty).blindVerdict.notes, '[已隐藏]');
  }
});

test('invalid versions, counts, verdicts and corrupt JSONL fail with a safe line number', () => {
  const row = fromFlowReport({ request: 'q' }, meta);
  for (const patch of [{ version: 2 }, { taskId: '' }, { safety: {} }, { safety: { ...row.safety, duplicateCharge: -1 } },
    { timing: { ...row.timing, activeMs: NaN } }, { cost: { ...row.cost, equivalentUsd: -1 } },
    { quality: { ...row.quality, firstPass: 'yes' } }, { blindVerdict: { judgedBy: 'user', passed: 1 } }])
    assert.throws(() => validateTrace({ ...row, ...patch }), /RunTrace/);
  assert.throws(() => parseJsonl(serializeJsonl([row]) + '\n{"secret-text"'), /^Error: JSONL 第 3 行：JSON 无效$/);
  assert.throws(() => parseJsonl('{}'), /第 1 行.*version/);
});
