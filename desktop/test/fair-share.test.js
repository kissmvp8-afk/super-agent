'use strict';
// 按剩余额度轮流分 (fair-share.js): the next piece goes to the AI with more quota left and less done lately.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const share = require('../src/fair-share');
const providers = require('../src/providers');

const all = providers.PROVIDERS.map(p => p.id);

test('with equal quota the work goes round, and nobody does it all', () => {
  const fit = share.suited('plan', all);
  assert.ok(fit.length >= 2);
  const work = {}, count = {};
  for (let i = 0; i < 12; i++) {
    const id = share.next(fit[0], fit, { quotas: {}, work });
    work[id] = (work[id] || 0) + 1; count[id] = (count[id] || 0) + 1;
  }
  assert.equal(Object.keys(count).length, fit.length);
  assert.ok(Math.max(...Object.values(count)) <= 6 && Math.min(...Object.values(count)) >= 3, JSON.stringify(count));   // the usual one keeps a small lead
});

test('the one with more left takes more; a hair of difference moves nothing', () => {
  assert.equal(share.next('claude', ['claude', 'codex'], { quotas: { claude: { left: 20 }, codex: { left: 90 } } }), 'codex');
  assert.equal(share.next('claude', ['claude', 'codex'], { quotas: { claude: { left: 80 }, codex: { left: 85 } } }), 'claude');
  assert.equal(share.next('claude', ['claude'], { quotas: { claude: { left: 1 } } }), 'claude');
});

test('an AI paid by use is never brought in to even things out', () => {
  const costs = require('../src/costs');
  for (const role of Object.keys(providers.RANKING)) assert.ok(share.suited(role, all).every(id => costs.billingOf(id) !== 'metered'), role);
});

test('only the last day counts, and a run still going counts too', () => {
  const now = 1e12, runs = [{ provider: 'claude', model: 'opus', ms: 60000, at: now - 1000 }, { provider: 'codex', model: null, ms: 60000, at: now - 48 * 3600e3 }];
  const work = share.workOf(runs, { now, inFlight: id => (id === 'antigravity' ? 1 : 0) });
  assert.ok(work.claude > 0 && work.antigravity > 0 && !work.codex);
});

test('modules of a new outline: spread, the writer never checks itself, what is not free stays', () => {
  const list = Array.from({ length: 6 }, (_, i) => ({ folder: 'm' + i, dispatch: {} }));
  const scores = list.map(() => ({ kind: 'logic', difficulty: 'normal', write: { provider: 'claude', model: 'opus' }, review: { provider: 'codex', model: null } }));
  const choices = all.flatMap(id => providers.modelFor ? [{ provider: id, model: providers.modelFor(id, 'hard') ?? null }] : []);
  const moves = share.modules(list, scores, { choices, available: all, free: i => i !== 0 });
  assert.deepEqual([scores[0].write.provider, scores[0].review.provider], ['claude', 'codex']);
  assert.ok(moves.length > 0 && moves.every(m => m.why === 'share' && m.folder !== 'm0'));
  for (const sc of scores) assert.notEqual(sc.write.provider, sc.review.provider);
  assert.ok(new Set(scores.map(sc => sc.write.provider)).size > 1);
});
