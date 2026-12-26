'use strict';
// API 直连 works only where the person put it by name (2026-12-26, the user), and does everything when it is the only AI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Cells } = require('../src/score-cells');
const providers = require('../src/providers');
const directUse = require('../src/direct-use');
const { recommend } = require('../src/costs');
const { selectJob } = require('../src/research-roles');
const { resolveModel } = require('../src/request-tuning');

const API = 'openai-compat';
const agent = id => ({ id, name: providers.provider(id).name, models: [{ model: id === API ? 'demo-1' : providers.modelFor(id, 'normal') }] });
const agents = ['claude', 'codex', API].map(agent);
const outline = extra => directUse.of({ agents, words: ['做一个计算器'], ...extra });

test('the app passes API 直连 over unless it was named or stands alone', () => {
  const list = ['claude', API];
  assert.deepEqual(providers.standing(list), ['claude']);
  assert.deepEqual(providers.standing(list, { named: [API] }), list);
  assert.deepEqual(providers.standing(list, { named: ['claude'] }), ['claude']);
  assert.deepEqual(providers.standing(list, { away: new Set(['claude']) }), list);
  assert.deepEqual(providers.standing([API]), [API]);
  assert.deepEqual(providers.standing([{ id: API }, { id: 'claude' }]), [{ id: 'claude' }]);
  const rec = providers.recommend(['claude', 'codex', API]);
  for (const role of Object.keys(rec)) assert.notEqual(rec[role].provider, API, role);
  assert.equal(providers.recommend([API]).write.provider, API);
});

test('research work goes to it only when that seat was given to it', () => {
  const pool = (named = []) => providers.standing(['claude', API].map(id => ({ id })), { named });
  assert.equal(selectJob('runner', { settings: { roles: {} }, agents: pool }).provider, 'claude');
  assert.equal(selectJob('runner', { settings: { roles: { runner: { provider: API, model: 'demo-1' } } }, agents: pool }).provider, API);
});

test('an outline hears of it only when it was named', () => {
  assert.equal(outline(), null);
  assert.equal(outline({ jobs: { write: API } }), null);   // a default, not the person's choice
  assert.deepEqual(outline({ words: ['计算模块让 API 直连 来写'] }).ids, [API]);
  assert.deepEqual(outline({ pinned: { write: true }, jobs: { write: API } }).ids, [API]);
  assert.deepEqual(outline({ before: { modules: [{ folder: 'a', dispatch: { write: { provider: API } } }] } }).ids, [API]);
  assert.equal(directUse.of({ agents: [agent(API)], words: ['x'] }), null);   // alone: nothing to hold back
});

test('modules nobody gave it go back to the others, the named ones stay', () => {
  const use = outline({ before: { modules: [{ folder: 'a', dispatch: { write: { provider: API, model: 'demo-1' } } }] } });
  const modules = ['a', 'b'].map(folder => ({ folder, dispatch: { write: { provider: API, model: 'demo-1' }, review: { provider: 'codex', model: null } } }));
  const scores = modules.map(() => ({ difficulty: 'normal' }));
  use.keep(modules, scores, { agents });
  assert.equal(scores[0].write, undefined);
  assert.equal(scores[1].write.provider, 'claude');
  assert.equal(scores[1].review, undefined);
});

test('better records never move a module to it by themselves', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-direct-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const now = { provider: 'claude', model: 'opus' }, review = { provider: 'antigravity', model: 'gemini-4-neon-high' };
  const module = { name: 'x', score_kind: 'ui', difficulty: 'normal', fixed_dispatch: [], dispatch: { write: now, review } };
  const moved = to => {
    const cells = new Cells(path.join(dir, to.provider + '.json'));
    for (let i = 0; i < 40; i++) cells.observe('p', 'r' + i, [{ folder: 'm', score_kind: 'ui', difficulty: 'normal',
      performance: [{ ...(i % 2 ? now : to), role: 'write', version: 1, first: i % 2 ? 'failure' : 'success', accepted: 'unknown' }] }]);
    return recommend(module, [now, review, to], cells, 'balanced').write.provider;
  };
  assert.equal(moved({ provider: 'codex', model: 'gpt-6.2-sol' }), 'codex');   // the same record moves it to another AI
  assert.equal(moved({ provider: API, model: 'demo-1' }), 'claude');
});

test('/model api names it', () => {
  for (const word of ['api', 'direct', 'openai-compat']) assert.equal(resolveModel(word)?.provider, API, word);
});
