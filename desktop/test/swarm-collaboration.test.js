'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { replay } = require('./benchmark-collaboration');
const src = path.join(__dirname, '../src');

test('six independent chapter reviews produce the expected text with no extra calls for parallelism', async () => {
  const serial = await replay(src, { lanes: 1 });
  const parallel = await replay(src, { lanes: 3, latency: 2 });
  assert.equal(parallel.peak, 3);
  for (const result of [serial, parallel]) {
    assert.equal(result.calls, 14); // two plan orders, six drafts, six independent reviews
    assert.equal(result.drafts, 6);
    assert.equal(result.reviews, 6);
    assert.equal(result.checked, 6);
    assert.equal(result.premature, 0);
  }
  const shared = await replay(src, { lanes: 3, scenario: 'shared' });
  assert.equal(shared.peak, 1);
  assert.equal(shared.checked, 6);
});

test('missing checks cost one review, never a redraft or a premature pass', async () => {
  const result = await replay(src, { lanes: 3, scenario: 'missing' });
  assert.equal(result.checked, 6);
  assert.equal(result.calls, 15);
  assert.equal(result.drafts, 6);
  assert.equal(result.reviews, 7);
  assert.equal(result.premature, 0);
});

test('a single provider cannot stand in for an independent reviewer', async () => {
  const result = await replay(src, { lanes: 1, scenario: 'solo' });
  assert.equal(result.checked, 0);
  assert.equal(result.reviews, 0);
});

test('read-only local comparison windows usage, excludes unchanged chapters and never outputs user content', t => {
  const fs = require('node:fs');
  const { compare } = require('./compare-chapter-runs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'local-runs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'documents'));
  const save = (name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value));
  const approved = { body: 'PRIVATE', author: 'a', reviewer: 'b', reviewPass: true, proofIdentity: 'digest', proof: { identity: 'digest' } };
  save('documents/PRIVATE', { request: 'PRIVATE', paper: { run: { at: 100, endedAt: 170 }, sections: [
    { ...approved, aiCalls: [{ at: 90, step: 'review' }] },
    { ...approved, aiCalls: [{ at: 130, step: 'draft' }, { at: 150, step: 'review' }, { at: 170, step: 'review' }] },
  ] } });
  save('documents/other', { request: 'other', paper: { run: { at: 105 }, sections: [] } });
  save('usage', [90, 130, 150, 170, 180].map(at => ({ at, ms: 30, provider: 'a', request: 'PRIVATE', ok: true, detail: 'PRIVATE',
    ...(at === 150 ? { tokenCost: 0.2, tokens: { total: 50 } } : {}) })));
  const data = compare(dir, ['PRIVATE', 'other']);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|digest/);
  assert.deepEqual(data[0], { run: 1, completed: true, elapsedMs: 70, touched: 1, signed: 1, redrafts: 0, rechecks: 1,
    calls: 3, failed: 0, activeMs: 70, serviceMs: 90, promptChars: null, promptCounted: 0, tokens: 50, counted: 1, tokenCost: 0.2, costCounted: 1 });
  assert.equal(data[1].elapsedMs, null);
  assert.equal(data[1].tokenCost, null);
  assert.equal(data[1].calls, null);
  assert.throws(() => compare(dir, ['../usage']), /需求编号/);
});
