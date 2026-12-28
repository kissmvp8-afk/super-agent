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
