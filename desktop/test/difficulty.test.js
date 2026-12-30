'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const difficulty = require('../src/difficulty');
const providers = require('../src/providers');
const costs = require('../src/costs');

const agents = [{ id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] }, { id: 'kimi', models: [{ model: null }] }];

test('1A lead bands keep strong models on light and ordinary work, and guard hard or weak ones', () => {
  const tiers = difficulty.modelTiers(agents, providers.modelFor);
  assert.equal(difficulty.leadBand({ level: 'light', provider: 'claude', model: 'sonnet', tiers }).band, 'slim');
  assert.equal(difficulty.leadBand({ level: 'hard', provider: 'claude', model: 'opus', tiers }).band, 'guarded');
  assert.equal(difficulty.downgradeBand({ band: 'slim' }, 'hard').downgraded, true);
});

test('the level decides the writer model of each AI; 质量优先 writes ordinary modules with the hard one', () => {
  assert.deepEqual(difficulty.modelTiers(agents, providers.modelFor), {
    claude: { light: 'sonnet', normal: 'sonnet', hard: 'opus' }, kimi: { light: null, normal: null, hard: null } });
  assert.deepEqual(difficulty.modelTiers(agents, providers.modelFor, 'quality').claude, { light: 'sonnet', normal: 'opus', hard: 'opus' });
});

test('the app weighs only the writer model of the level, and leaves the checker as before', () => {
  // Claude's everyday model fails here and its strong one is untried; Codex's everyday model does well: only the strong ones may be picked
  const row = (provider, model, first) => ({ provider, model, role: 'write', kind: 'logic', difficulty: 'hard', first });
  const seen = [...Array(20)].flatMap(() => [row('claude', 'opus', 'failure'), row('claude', 'sonnet', 'success')]);
  const cells = { available: true, recent: () => seen };
  const module = { name: '同步', what: '多设备同步', difficulty: 'hard',
    dispatch: { write: { provider: 'claude', model: 'opus' }, review: { provider: 'kimi', model: null } } };
  const pool = agents.flatMap(a => a.models.map(m => ({ provider: a.id, model: m.model })));
  const tiers = difficulty.modelTiers(agents, providers.modelFor);
  assert.equal(costs.recommend(module, pool, cells, 'balanced').write.model, 'sonnet');
  const out = costs.recommend(module, pool, cells, 'balanced', {}, { tiers });
  assert.equal(out.write.model, tiers[out.write.provider].hard);
  assert.deepEqual(out.review, module.dispatch.review);
});

const rows = (level, passed, failed, more = {}) => [...Array(passed + failed)].map((_, i) =>
  ({ role: 'write', scored: true, difficulty: level, first: i < passed ? 'success' : 'failure', at: 100, ...more }));

test('a threshold is suggested only from enough results of the formula itself, one point at a time', () => {
  const now = 1e12;
  assert.equal(difficulty.suggest(rows('normal', 2, 9), null, now), null, 'too few');
  assert.deepEqual(difficulty.suggest(rows('normal', 4, 8), null, now).to, { light: 0, hard: 3 });
  assert.equal(difficulty.suggest(rows('normal', 9, 3), null, now), null, 'fine as it is');
  assert.equal(difficulty.suggest(rows('normal', 4, 8, { scored: false }), null, now), null, 'set by hand or before the formula');
  assert.deepEqual(difficulty.suggest(rows('hard', 12, 0), null, now).to, { light: 0, hard: 5 });
  assert.equal(difficulty.suggest(rows('normal', 4, 8), { light: 0, hard: 3 }, now), null, 'never below 3');
  assert.equal(difficulty.suggest(rows('normal', 4, 8), { light: 0, hard: 4, since: 101 }, now), null, 'results from before the last change do not count');
  assert.equal(difficulty.suggest(rows('normal', 4, 8), { light: 0, hard: 4, asked: now - 1000 }, now), null, 'turned down a moment ago');
});

test('only sensible thresholds are read back', () => {
  assert.deepEqual(difficulty.clean({ light: 0, hard: 40 }), { light: 0, hard: 4 });
  assert.deepEqual(difficulty.clean({ light: 0, hard: 5, since: 7 }), { light: 0, hard: 5, since: 7 });
});
