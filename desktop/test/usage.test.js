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
    assert.deepEqual(s.claude.today, { runs: 1, minutes: 3 });
    assert.deepEqual(s.claude.week, { runs: 2, minutes: 4 });
    assert.deepEqual(s.claude.month, { runs: 3, minutes: 6 });
    assert.deepEqual(s.claude.models, { opus: 1, sonnet: 1 });
    assert.deepEqual(s.codex.models, { 默认模型: 1 });
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(stored.length, 4, 'the 70-day-old run is gone');
    assert.ok(stored.every(r => Object.keys(r).sort().join() === 'at,mode,model,ms,ok,provider'));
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
