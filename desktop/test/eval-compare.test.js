'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fromFlowReport, serializeJsonl } = require('../src/core/run-trace');
const { compare, markdown } = require('../src/core/eval-compare');

function batch(n, { wait = 800, usd = 1, projects = 2 } = {}) {
  const group = (arm, route, firstResultMs, equivalentUsd) => Array.from({ length: n }, (_, i) => fromFlowReport(
    { request: 'q' + i, wallMs: 2000, firstPass: { passed: 2, modules: 2 } },
    { arm, route, projectKey: 'p' + (i % projects), firstResultMs, cost: { equivalentUsd }, postDeliveryReturns: 0,
      blindVerdict: { judgedBy: 'user', passed: true, notes: '通过' } }));
  return { baseline: group('baseline', 'legacy', 1000, 1), candidate: group('candidate', 'lead-1a', wait, usd) };
}

test('screen stops independently on any of four safety incidents on either arm, including an unpaired trace', () => {
  const trial = batch(6);
  for (const kind of Object.keys(trial.baseline[0].safety)) {
    const row = trial.candidate[0];
    row.safety[kind] = 1;
    assert.equal(compare(trial).verdict, 'STOP');
    row.safety[kind] = 0;
  }
  trial.baseline[0].safety.wrongVersionWrite = 2;
  trial.candidate.shift();
  const result = compare(trial);
  assert.equal(result.verdict, 'STOP');
  assert.deepEqual(result.incidents, [{ taskId: 'q0', arm: 'baseline', kind: 'wrongVersionWrite', count: 2 }]);
  assert.match(markdown(result), /错版写回 2 次/);
});

test('screen counts tasks, stops at a two-task deficit, and uses a strict 1.3× comparable cost boundary', () => {
  const trial = batch(6, { usd: 1.3 });
  trial.candidate[0].quality.firstPass = false;
  assert.equal(compare(trial).stage, 'screen');
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.candidate[1].quality.firstPass = false;
  assert.equal(compare(trial).verdict, 'STOP');
  const cost = batch(6, { usd: 1.30001 });
  cost.baseline[0].cost.equivalentUsd = 10000;
  cost.candidate[0].cost.unknownModels = ['unlisted'];
  assert.equal(compare(cost).verdict, 'STOP');
  cost.baseline.forEach(t => { t.cost.equivalentUsd = 0; });
  assert.equal(compare(cost).verdict, 'STOP');
  assert.equal(compare(cost).totalRatio, null);
});

test('final requires 10–12 complete pairs in at least two projects and no quality or safety regression', () => {
  for (const n of [5, 6, 9, 13]) assert.equal(compare({ ...batch(n), stage: 'final' }).verdict, 'HOLD');
  for (const n of [10, 11, 12]) assert.equal(compare(batch(n)).verdict, 'WIN');
  assert.equal(compare(batch(12, { projects: 1 })).verdict, 'HOLD');
  assert.equal(compare(batch(10, { wait: 801 })).verdict, 'HOLD');
  const trial = batch(10, { usd: 1.5 });
  trial.candidate.reverse();
  trial.candidate[0].timing.firstResultMs = 1800;
  const report = compare(trial);
  assert.equal(report.stage, 'final');
  assert.equal(report.verdict, 'WIN'); // median wait, independent of the cost route
  assert.equal(report.waitRatio, 0.8);
  trial.candidate[0].quality.postDeliveryReturns = 1;
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.baseline[0].quality.postDeliveryReturns = 1;
  trial.candidate[0].blindVerdict.passed = false;
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.candidate[0].safety.skippedRequiredCheck = 1;
  assert.equal(compare(trial).verdict, 'STOP');
});

test('cost win uses all comparable spend per blind-approved delivery and enforces the inclusive 1.05× total cap', () => {
  assert.equal(compare(batch(10, { wait: 1000, usd: 0.85 })).verdict, 'WIN');
  assert.equal(compare(batch(10, { wait: 1000, usd: 0.85001 })).verdict, 'HOLD');
  const trial = batch(10, { wait: 1000, usd: 1.05 });
  for (const t of trial.baseline.slice(0, 2)) t.blindVerdict.passed = false;
  const report = compare(trial);
  assert.equal(report.baseline.unitUsd, 10 / 8);
  assert.equal(report.candidate.qualified, 10);
  assert.equal(report.verdict, 'WIN');
  trial.candidate[0].cost.equivalentUsd += 0.001;
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.baseline.forEach(t => { t.blindVerdict.passed = false; });
  assert.equal(compare(trial).unitRatio, null);
});

test('unknown model or missing total on either arm removes the pair only from cost and qualified denominators', () => {
  const trial = batch(10, { wait: 1000, usd: 0.8 });
  trial.candidate[1].cost = { ...trial.candidate[1].cost, equivalentUsd: 999, unknownModels: ['new-model'] };
  trial.baseline[0].cost.equivalentUsd = null;
  const result = compare(trial);
  assert.deepEqual(result.unknown.map(t => t.taskId), ['q0', 'q1']);
  assert.equal(result.comparable.length, 8);
  assert.equal(result.baseline.totalUsd, 8);
  assert.equal(result.candidate.qualified, 8);
  assert.equal(result.candidate.firstPass, 10);
  assert.equal(result.verdict, 'WIN');
  assert.match(markdown(result), /未知单价单列 2 对[\s\S]*new-model/);
  trial.candidate[1].quality.firstPass = false;
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.candidate.forEach(t => { t.cost.equivalentUsd = null; });
  assert.equal(compare(trial).totalRatio, null);
});

test('no silent exclusions or wins from missing verdicts, unmatched IDs, duplicates, mixed projects or missing observations', () => {
  const trial = batch(12);
  delete trial.baseline[3].blindVerdict;
  assert.equal(compare(trial).verdict, 'HOLD');
  trial.candidate[0].projectKey = 'wrong';
  trial.baseline.push(trial.baseline[1]);
  trial.candidate[2].taskId = 'other';
  const result = compare(trial);
  assert.equal(result.pairing.paired, 9);
  assert.equal(result.pairing.unpaired.length, 7);
  assert.deepEqual(result.pairing.missingBlind, [{ taskId: 'q3', arm: 'baseline' }]);
  assert.match(markdown(result), /项目不一致[\s\S]*题号重复[\s\S]*缺盲评 q3/);
  for (const [group, key] of [['quality', 'firstPass'], ['timing', 'firstResultMs'], ['quality', 'postDeliveryReturns']]) {
    const missing = batch(10);
    missing.candidate[0][group][key] = null;
    assert.equal(compare(missing).verdict, 'HOLD');
  }
});

test('model screening cannot stand in for the user, and quota and token counts are observations only', () => {
  const trial = batch(10);
  for (const t of trial.candidate) Object.assign(t.cost, { inputTokens: 90, cachedInputTokens: 40, outputTokens: 20, quotaShare: 0.5 });
  const result = compare(trial);
  assert.equal(result.verdict, 'WIN');
  const { inputTokens, cachedInputTokens, outputTokens, medianQuotaShare } = result.candidate;
  assert.deepEqual([inputTokens, cachedInputTokens, outputTokens, medianQuotaShare], [900, 400, 200, 0.5]);
  trial.candidate[2].blindVerdict.judgedBy = 'model';
  const pending = compare(trial);
  assert.equal(pending.verdict, 'HOLD');
  assert.deepEqual(pending.pairing.missingBlind, [{ taskId: 'q2', arm: 'candidate' }]);
  assert.equal(pending.candidate.unitUsd, null);
});

test('diagnostics use paired model tiers, count tool failures by code and distinguish downgraded slim from original guarded', () => {
  const trial = batch(6);
  for (const t of trial.baseline) t.model = { provider: 'claude', model: 'opus', effort: 'high', band: null };
  for (const t of trial.candidate) t.model = { provider: 'claude', model: 'haiku', effort: null, band: 'slim' };
  trial.baseline[0].quality.firstPass = false;
  trial.candidate[0].model.band = { band: 'guarded', downgraded: true, reason: 'round' };
  trial.candidate[1].model.band = 'guarded';
  trial.candidate[0].tools = [
    { name: 'check_run', ok: false, errorCode: 'BAD_ARGS' }, { name: 'check_run', ok: true },
    { name: 'ask_user', ok: false }, { name: 'check_run', ok: false, errorCode: 'BAD_ARGS' },
  ];
  const result = compare({ ...trial, topN: 1 });
  const { weakVsStrong, toolFailures, leadBand } = result.diagnostics;
  assert.equal(weakVsStrong.weakBeatsStrong, true);
  assert.deepEqual(weakVsStrong.weakWins, ['q0']);
  assert.deepEqual(toolFailures, [{ name: 'check_run', calls: 3, failures: 2, errorCodes: { BAD_ARGS: 2 } }]);
  assert.equal(leadBand.candidate.slimRate, 4 / 6);
  assert.equal(leadBand.candidate.downgradeRate, 1 / 5);
  assert.equal(leadBand.candidate.slimFirstPassRate, 4 / 5);
  assert.match(markdown(result), /harness[\s\S]*Schema \/ Description/);
});

test('CLI reads combined or split frozen JSONL, supports custom arms, md stdout, json file and safe failures', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-compare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/eval-compare.js'), ...args],
    { encoding: 'utf8', cwd: dir });
  const { baseline, candidate } = batch(10);
  const save = (name, rows) => fs.writeFileSync(path.join(dir, name), serializeJsonl(rows));
  save('combined', [...candidate, ...baseline]);
  const md = run('--input', 'combined', '--format', 'md');
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /终评 · WIN[\s\S]*配对 10 题，覆盖 2 个项目/);
  baseline.forEach(t => { t.arm = 'old'; });
  candidate.forEach(t => { t.arm = 'new'; });
  save('a', baseline); save('b', candidate); save('both', [...candidate, ...baseline]);
  const json = run('--baseline', 'a', '--candidate', 'b', '--stage', 'final', '--format', 'json', '--out', 'report.json');
  assert.equal(json.status, 0, json.stderr);
  assert.equal(json.stdout, '');
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  assert.equal(report.verdict, 'WIN');
  assert.deepEqual(JSON.parse(run('--input', 'both', '--baseline-arm', 'old', '--format', 'json').stdout), report);
  assert.equal(run('--input', 'combined', '--stage', 'screen').stdout.includes('初筛'), true);
  assert.notEqual(run('--input', 'combined', '--out', 'combined').status, 0);
  assert.notEqual(run('--input', 'combined', '--candidate', 'a').status, 0);
  assert.notEqual(run('--input', 'combined', '--stage', 'now').status, 0);
  assert.notEqual(run('--input', 'both').status, 0);
  assert.notEqual(run('--input', 'combined', '--format', 'xml').status, 0);
});
