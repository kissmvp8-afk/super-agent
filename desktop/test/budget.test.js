'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MonthlyBudget } = require('../src/budget');
const { Usage } = require('../src/usage');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = new Date(2026, 10, 25, 12).getTime();
  const now = () => clock, notices = [];
  const usage = new Usage(path.join(dir, 'usage.json'), { now });
  const open = () => new MonthlyBudget(path.join(dir, 'budget.json'), { now, runs: () => usage.runs, warn: x => notices.push(x) });
  return { usage, notices, open, advance: ms => { clock += ms; } };
}

test('80% warns once across reads and restarts; at 100% only the explicitly approved metered call runs', async t => {
  const f = fixture(t), b = f.open();
  const min = 60000;
  assert.equal(b.view().limit, null);
  b.setLimit(1);
  f.usage.record('deepseek', null, 'write', 4 * min, true);
  b.update(); b.update(); f.open().update();
  assert.equal(f.notices.length, 1);
  f.usage.record('deepseek', null, 'write', min, true);
  assert.equal(b.view().reached, true);
  const started = [];
  const deps = { name: 'AI', timeout: min, usage: f.usage, run: async id => started.push(id) };
  const paid = () => b.runAI('deepseek', '', { purpose: '项目 A · 编写' }, deps);
  const waiting = paid();
  await b.runAI('claude', '', {}, deps);
  assert.deepEqual(started, ['claude']);
  let p = b.view().pending[0];
  assert.match(p.words, /超出本月/);
  assert.equal(p.amount, 0.66);
  b.answer(p.id, true, p.version);
  await waiting;
  assert.deepEqual(started, ['claude', 'deepseek']);
  assert.throws(() => b.answer(p.id, true, p.version));
  const another = paid();
  p = b.view().pending[0];
  b.answer(p.id, false);
  await assert.rejects(another, /已取消/);
  assert.equal(started.length, 2);
  assert.equal(f.notices.length, 1);
});

test('with no limit or room left under it, a metered AI runs without asking; the run is still billed', async t => {
  const f = fixture(t), b = f.open();
  const deps = { name: 'AI', timeout: 60000, usage: f.usage, run: async id => id };
  assert.equal(await b.runAI('deepseek', '', {}, deps), 'deepseek');
  assert.deepEqual(b.view().pending, []);
  b.setLimit(100);
  assert.equal(await b.runAI('deepseek', '', {}, deps), 'deepseek');
  assert.deepEqual(b.view().pending, []);
  assert.equal(b.view().reserved, 0);
});

test('concurrent reservations invalidate a previously affordable quote; rentals and AI share the month', async t => {
  const f = fixture(t), b = f.open();
  b.setLimit(10);
  const waiting = b.ask('第二次', 1, 6 * 60000);
  const old = b.view().pending[0];
  const rental = b.begin(0.1, 3600000, b.terms(6).key);
  assert.throws(() => b.answer(old.id, true, old.version), /预算已变化/);
  let p = b.view().pending[0];
  assert.match(p.words, /仅这一次/);
  f.advance(30 * 60000);
  assert.equal(f.open().view().spent, 3);
  b.finish(rental); b.finish(rental);
  p = b.view().pending[0];
  const id = (b.answer(p.id, true, p.version), await waiting);
  f.advance(60000); b.finish(id);
  assert.equal(f.open().view().spent, 4);
  assert.equal(b.view().reserved, 0);
  f.advance(8 * 86400000);
  assert.equal(f.open().view().spent, 0);
});

test('approvals never survive cancellation and changing the limit never approves waiting work', async t => {
  const { open } = fixture(t), b = open(), controller = new AbortController();
  const work = b.ask('这一次', 1, 60000, controller.signal);
  const p = b.view().pending[0];
  b.setLimit(0);
  assert.throws(() => b.answer(p.id, true, p.version), /预算已变化/);
  controller.abort();
  await assert.rejects(work);
  assert.deepEqual(b.view().pending, []);
  for (const value of [-1, false, '4', NaN, Infinity, 2.003]) assert.throws(() => b.setLimit(value));
  b.setLimit(null);
  assert.equal(open().view().limit, null);
});

test('cancellation before an AI starts releases its approval, reservation and usage entry', async t => {
  const f = fixture(t), b = f.open();
  const starts = [];
  const deps = { name: '测试', timeout: 60000, usage: f.usage, run: async id => starts.push(id) };
  const stopped = new AbortController();
  stopped.abort();
  for (const id of ['claude', 'deepseek']) {
    await assert.rejects(b.runAI(id, '取消', { signal: stopped.signal }, deps), error => error.aborted === true);
  }
  assert.deepEqual(b.data.charges, []);
  b.setLimit(0);
  for (const alreadyApproved of [false, true]) {
    const controller = new AbortController();
    const options = { signal: controller.signal, approvalSignal: new AbortController().signal };
    const outcome = b.runAI('deepseek', '取消', options, deps).then(() => 'ran', error => error.aborted);
    const [pending] = b.view().pending;
    if (alreadyApproved) b.answer(pending.id, true, pending.version);
    controller.abort();
    const remaining = b.view().pending;
    if (remaining.length) b.answer(pending.id, false);
    f.advance(60000);
    assert.deepEqual(remaining, []);
    assert.equal(await outcome, true);
  }
  assert.deepEqual(starts, []);
  assert.deepEqual(f.usage.runs, []);
  assert.equal(b.view().reserved, 0);
  assert.equal(b.view().spent, 0);
});

test('an unreadable ledger blocks spending, preserves the original file and lets subscriptions continue', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-unreadable-budget-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'budget.json');
  fs.writeFileSync(file, '{');
  const budget = new MonthlyBudget(file);
  assert.match(budget.view().error, /付费任务已暂停/);
  assert.throws(() => budget.setLimit(null), /账单/);
  assert.throws(() => budget.begin(1, 60000, null), /账单/);
  const deps = { name: '测试', timeout: 60000, usage: { record() {} }, run: async id => id };
  assert.equal(await budget.runAI('claude', '订阅', {}, deps), 'claude');
  await assert.rejects(budget.runAI('deepseek', '按量', {}, deps), /账单/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
