'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { Cells, estimate } = require('../src/score-cells');
const { recommend, helperOrders } = require('../src/costs');
test('A · unequal workloads reverse the pooled comparison; standardize identical task weights', () => {
  const a = [
      [90, 10],
      [1, 9],
    ],
    b = [
      [10, 0],
      [20, 80],
    ];
  const pooled = (groups) => groups.reduce((n, [s]) => n + s, 0) / groups.flat().reduce((x, y) => x + y);
  const standardized = (groups) => groups.reduce((x, [success, failure]) => x + estimate({ success, failure }).mean / 2, 0);
  assert.equal(pooled(a), 91 / 110);
  assert.equal(pooled(b), 30 / 110);
  assert.ok(Math.abs(standardized(a) - 0.5294117647) < 1e-10);
  assert.ok(Math.abs(standardized(b) - 0.5612745098) < 1e-10);
  for (const w of [0, 0.3, 1]) assert.ok(Math.abs(w * (1 - 0.9) + (1 - w) * (0.2 - 0.1) - 0.1) < 1e-12);
});
test('B and D · actual models, missingness bounds, empty cells, restarts and late snapshots', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cells-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cells.json');
  let card = new Cells(file);
  const task = { provider: 'p', model: 'one', role: 'write', kind: 'ui', difficulty: 'hard' };
  const snapshot = (index, model, first, version = 1) => ({
    index,
    score_kind: 'ui',
    difficulty: 'hard',
    performance: [{ provider: 'p', model, role: 'write', first, accepted: 'pending', version }],
  });
  const events = Array.from({ length: 100 }, (_, i) =>
    snapshot(i, 'one', i < 60 ? 'success' : i < 70 ? 'failure' : 'unknown')
  );
  events.push(snapshot(101, null, 'success'), snapshot(102, 'two', 'failure'), snapshot(103, 'one', 'pending'), {
    index: 104,
    performance: [],
  });
  card.observe('project', 'r', events);
  card = new Cells(file);
  card.observe('project', 'r', events);
  let counts = card.counts(task);
  assert.deepEqual(counts, { success: 60, failure: 10, unknown: 30, pending: 1 });
  assert.deepEqual(estimate(counts).bounds, [0.6, 0.9]);
  assert.equal(card.counts({ ...task, model: 'default' }).success, 1);
  assert.equal(card.counts({ ...task, model: 'two' }).failure, 1);
  assert.equal(estimate(card.counts({ ...task, model: 'absent' })).label, '证据不足');
  assert.equal(estimate({ success: 1 }).label, '证据不足');
  assert.ok(estimate({ success: 10 }).interval[1] < 1);
  card.observe('project', 'r', [snapshot(70, 'one', 'success', 3), snapshot(70, 'one', 'unknown', 2)]);
  assert.deepEqual(card.counts(task), { success: 61, failure: 10, unknown: 29, pending: 1 });
  const separate = [];
  for (let i = 0; i < 100; i++) separate.push(snapshot(200 + i, 'alpha', 'success'), snapshot(400 + i, 'beta', 'failure'));
  card.observe('project', 'r', separate);
  assert.equal(card.counts({ ...task, model: 'alpha' }).success, 100);
  assert.equal(card.counts({ ...task, model: 'beta' }).failure, 100);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /project|"name"|prompt|secret/);
});
test('recommendations and both report columns expire together at the end of a rolling 90-day window', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-score-window-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cells.json');
  let now = Date.UTC(2026, 0, 1, 12);
  const cell = { provider: 'codex', model: 'one', role: 'write', kind: 'ui', difficulty: 'normal' };
  const event = { index: 0, score_kind: cell.kind, difficulty: cell.difficulty,
    performance: [{ ...cell, first: 'failure', accepted: 'success', version: 1 }] };
  const card = new Cells(file, () => now);
  card.observe('p', 'old', [event]);
  now += 1000;
  card.observe('p', 'next', [event]);
  now += 90 * 86400000 - 1000;
  assert.equal(card.counts(cell).failure, 2);
  assert.equal(card.report()[0].accepted.success, 2);
  now++;
  assert.equal(card.report()[0].first.failure, 1);
  assert.equal(card.counts(cell, 'accepted').success, 1);
  const moved = { ...cell, model: 'two', first: 'success', accepted: 'pending', version: 2 };
  card.observe('p', 'next', [{ ...event, performance: [moved] }]);
  assert.deepEqual(card.report().map(r => [r.model, r.first.success, r.accepted.pending]), [['two', 1, 1]]);
  assert.equal(card.counts(cell).failure, 0);
  now += 90 * 86400000 + 1;
  assert.deepEqual(card.report(), []);
});

test('legacy research writer observations keep their identity when read, replayed and used to dispatch', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-research-scores-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cells.json');
  const { createHash } = require('node:crypto');
  const rows = ['research', 'execution', 'docs'].map(kind => ({
    id: createHash('sha256').update(JSON.stringify(['p', 'q', kind, 'write'])).digest('hex'),
    at: Date.now(), provider: 'claude', model: 'sonnet', role: 'write', kind, difficulty: 'hard',
    first: 'success', accepted: 'success', version: 1,
  }));
  fs.writeFileSync(file, JSON.stringify(rows));
  const card = new Cells(file);
  const roles = ['plan', 'do', 'write'];
  rows.forEach((row, i) => {
    const role = roles[i];
    assert.equal(card.counts({ ...row, role }).success, 1);
    card.observe('p', 'q', [{ folder: row.kind, score_kind: row.kind, difficulty: row.difficulty,
      performance: [{ ...row, role, accepted: 'unknown', version: 2 }] }]);
  });
  const reopened = new Cells(file);
  assert.deepEqual(reopened.report().map(c => [c.role, c.first.success, c.accepted.unknown]), roles.map(role => [role, 1, 1]));
  assert.deepEqual([...reopened.rows.keys()], rows.map(r => r.id));
});

test('recommendations use the frozen score cell; fallback and pins keep the incumbent', () => {
  const m = {
    name: '页面',
    what: '展示',
    criteria: [{ text: '能看', check: 'auto' }],
    after: [],
    level: 'hard',
    difficulty: 'normal',
    dispatch: { write: { provider: 'a', model: 'one' }, review: { provider: 'b', model: 'two' } },
  };
  assert.deepEqual(recommend({ ...m, difficulty: undefined }, [], null), { difficulty: 'unknown', kind: 'ui' });
  assert.deepEqual(recommend({ ...m, score_kind: 'data', after: ['a', 'b'] }, [], null), { difficulty: 'normal', kind: 'data' });
  const cells = {
    available: true,
    rows: new Map([[1, 1]]),
    recent: () => ['a', 'c'].flatMap(provider => ['normal', 'hard'].flatMap(difficulty => [...Array(10)].map((_, i) => ({
      provider, model: 'one', role: 'write', kind: 'ui', difficulty,
      first: (provider === 'a') === (difficulty === 'hard') || i === 0 ? 'success' : 'failure' })))),
  };
  const jobs = [m.dispatch.write, { provider: 'c', model: 'one' }];
  assert.equal(recommend(m, jobs, cells, 'quality').write.provider, 'c');
  assert.equal(recommend(m, jobs, cells, 'quality', { write: true }).write.provider, 'a');
  const orders = helperOrders(jobs, cells, 'quality');
  assert.equal(orders['ui/hard/write'][0], 'a');
  assert.equal(orders['ui/normal/write'][0], 'c');
  assert.equal(recommend(m, jobs, null, 'quality').write, undefined);
});
