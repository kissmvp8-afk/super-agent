'use strict';
// 派活：默认用公共评分表，用户改过某类任务的模型，就按用户的选择加权 (model-choices.js, 2026-12-19)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ModelChoices, outlineChanges, stageRole, PRIOR, OWN_CAP, ownWeight } = require('../src/model-choices');

const RANKING = { plan: ['claude', 'codex'], write: ['antigravity', 'claude', 'codex'], review: ['codex', 'claude'], ui: ['antigravity'] };
function fresh(now = () => 1e12) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'choices-'));
  return { dir, choices: new ModelChoices(path.join(dir, 'choices.json'), { now, ranking: RANKING }) };
}
const job = (provider, model = null) => ({ provider, model });

test('with no changes the public table decides: first place highest, an unranked AI lowest', () => {
  const { dir, choices } = fresh();
  try {
    const table = choices.table();
    assert.equal(table.write.antigravity, 100);
    assert.ok(table.write.claude > table.write.codex && table.write.codex > 0);
    assert.equal(table.write.kimi, 0);
    assert.deepEqual(choices.order('write', 'ui', ['codex', 'claude', 'antigravity']), ['antigravity', 'claude', 'codex']);
    assert.equal(choices.steer('write', 'ui', job('antigravity'), [job('claude', 'opus'), job('antigravity')]), null);
    assert.deepEqual(choices.summary(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the user moving a kind of task to another AI weighs more with every change, for that kind only, and is kept', () => {
  let t = 1e12;
  const { dir, choices } = fresh(() => t);
  try {
    assert.equal(choices.record({ role: 'write', kind: 'ui', from: job('antigravity'), to: job('claude', 'opus') }), true);
    assert.equal(choices.record({ role: 'write', kind: 'ui', from: job('claude'), to: job('claude') }), false, 'not a change');
    const once = choices.score('write', 'ui', 'claude');
    // one change: not yet enough to move a module by itself (the planner hears about it only as a weight)
    assert.equal(choices.steer('write', 'ui', job('antigravity', 'gemini-4-neon-high'), [job('claude', 'sonnet'), job('claude', 'opus'), job('antigravity', 'gemini-4-neon-high')]), null);
    choices.record({ role: 'write', kind: 'ui', from: job('antigravity'), to: job('claude', 'opus') });
    assert.ok(choices.score('write', 'ui', 'claude') > once);
    assert.deepEqual(choices.order('write', 'ui', ['antigravity', 'claude', 'codex'])[0], 'claude');
    assert.deepEqual(choices.order('write', 'data', ['antigravity', 'claude', 'codex'])[0], 'antigravity', 'another kind keeps the public order');
    const moved = choices.steer('write', 'ui', job('antigravity', 'gemini-4-neon-high'), [job('claude', 'sonnet'), job('claude', 'opus'), job('antigravity', 'gemini-4-neon-high')]);
    assert.equal(moved.provider, 'claude');
    assert.equal(choices.steer('write', 'ui', job('antigravity'), [job('claude'), job('antigravity')], 'claude'), null, 'never the AI that checks it');
    const [line] = choices.summary({ claude: 'Claude' });
    assert.match(line.words, /「界面」类的写代码：按你的实际使用，目前最好的是 Claude（你改过 2 次）/);
    assert.match(choices.policyLines({ claude: 'Claude' })[0], /用户自己的选择优先于公共排名：「界面」类的写代码优先派给 Claude（用户在这类任务上改过 2 次分配）/);
    // kept across restarts
    const again = new ModelChoices(choices.file, { now: () => t, ranking: RANKING });
    assert.equal(again.order('write', 'ui', ['antigravity', 'claude'])[0], 'claude');
    // three months later a change counts half
    t += 90 * 24 * 3600 * 1000;
    assert.ok(Math.abs(choices.preference('write', 'ui').n - 1) < 1e-9);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('after PRIOR changes the user weighs as much as the public table; a change for every kind counts for each kind', () => {
  const { dir, choices } = fresh();
  try {
    for (let i = 0; i < PRIOR; i++) choices.record({ role: 'review', kind: null, to: job('claude'), source: 'model' });
    assert.ok(choices.score('review', 'logic', 'claude') > choices.score('review', 'logic', 'codex'));
    assert.equal(choices.record({ role: 'nope', to: job('claude') }), false);
    assert.equal(choices.record({ role: 'write', to: job('not-an-ai') }), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the changes the user made in an outline, by module, and the job a /model changes', () => {
  const before = { modules: [{ folder: 'a', name: '记账页面', what: '', dispatch: { write: job('antigravity'), review: job('codex') } },
    { folder: 'b', name: '导出', what: '', dispatch: { write: job('claude'), review: job('codex') } }] };
  const after = { modules: [{ folder: 'a', name: '记账页面', what: '', dispatch: { write: job('claude', 'opus'), review: job('codex') } },
    { folder: 'b', name: '导出', what: '', dispatch: { write: job('claude'), review: job('codex') } }] };
  assert.deepEqual(outlineChanges(before, after), [{ role: 'write', kind: 'ui', from: job('antigravity'), to: job('claude', 'opus'), source: 'outline' }]);
  assert.deepEqual(outlineChanges(null, after), []);
  assert.equal(stageRole('code'), 'write');
  assert.equal(stageRole('check'), 'review');
  assert.equal(stageRole(undefined), 'write');
  assert.equal(stageRole('read'), null);
  assert.equal(stageRole(undefined, 'module:2:check'), 'review');
});

// 排行榜（2026-12-19，用户在卡片上选「逐步加到八成封顶」「模型和强度一起排」「只留在本机」）
test('the user weighs half after one change and at most 80%: the public table always keeps a fifth', () => {
  assert.equal(ownWeight(0), 0);
  assert.equal(ownWeight(1), 0.5);
  assert.ok(Math.abs(ownWeight(2) - 2 / 3) < 1e-9);
  assert.equal(ownWeight(4), OWN_CAP);
  assert.equal(ownWeight(50), 0.8);
});

test('a /effort is kept as a choice; after two the job thinks at that level by default, for an AI that can be told one', () => {
  let t = 1e12;
  const { dir, choices } = fresh(() => t);
  try {
    assert.equal(choices.record({ role: 'review', effort: 'mighty' }), false);
    assert.equal(choices.record({ role: 'review', effort: 'xhigh', source: 'effort' }), true);
    assert.equal(choices.effortFor('review', 'claude', 'opus'), null);
    t += 3 * 24 * 3600 * 1000;   // a few days later still counts as the second
    choices.record({ role: 'review', effort: 'xhigh', source: 'effort' });
    assert.equal(choices.effortFor('review', 'claude', 'opus'), 'xhigh');
    assert.equal(choices.effortFor('review', 'codex', 'gpt-6.2-sol'), 'xhigh');
    assert.equal(choices.effortFor('review', 'claude', 'haiku'), null);
    assert.equal(choices.effortFor('review', 'antigravity', 'gemini-4-neon-high'), null);
    assert.equal(choices.effortFor('write', 'claude', 'opus'), null);
    // kept on disk with the model changes
    const again = new ModelChoices(path.join(dir, 'choices.json'), { now: () => t, ranking: RANKING });
    assert.equal(again.effortFor('review', 'claude', 'opus'), 'xhigh');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the ranking page: every model at every level it takes, per job and kind; the user moves rows up as their weight grows', () => {
  const { dir, choices } = fresh();
  try {
    const page = choices.leaderboard({ names: { claude: 'Claude' }, available: ['claude', 'codex'] });
    assert.deepEqual(page.roles.map(r => r.id), ['plan', 'write', 'review', 'ui']);
    assert.ok(page.kinds.some(k => k.id === 'ui'));
    assert.equal(page.cap, 0.8);
    const board = page.boards['write/'];
    assert.equal(board.weight, 0);
    const keys = board.rows.map(r => r.key);
    assert.equal(new Set(keys).size, keys.length);
    // Claude and Codex at four levels for each model; Antigravity's level is part of its model; the others take none
    assert.equal(board.rows.filter(r => r.provider === 'claude').length, 8);
    assert.deepEqual(board.rows.filter(r => r.provider === 'antigravity').map(r => r.effort).sort(), ['high', 'xhigh']);
    assert.ok(board.rows.filter(r => r.provider === 'kimi').every(r => r.effort === null && !r.available));
    assert.deepEqual(board.rows.map(r => r.rank), board.rows.map((_, i) => i + 1));
    assert.equal(board.rows[0].provider, 'antigravity');   // public order before any change
    const opusHigh = board.rows.find(r => r.key === 'claude|opus|high'), opusLow = board.rows.find(r => r.key === 'claude|opus|low');
    assert.ok(opusHigh.public > opusLow.public);
    assert.ok(board.rows.every(r => r.own === null && Math.abs(r.score - r.public) <= 0.5));

    // the user moves writing to Codex Sol at xhigh, twice: Codex Sol xhigh goes to the top, its weight 2/3
    for (let i = 0; i < 2; i++) {
      choices.record({ role: 'write', from: job('antigravity', 'gemini-4-neon-high'), to: job('codex', 'gpt-6.2-sol'), source: 'model' });
      choices.record({ role: 'write', effort: 'xhigh', source: 'effort' });
    }
    const after = choices.leaderboard({}).boards['write/'];
    assert.ok(after.weight > 0.75 && after.weight <= 0.8);
    assert.equal(after.rows[0].key, 'codex|gpt-6.2-sol|xhigh');
    assert.ok(after.rows.find(r => r.key === 'antigravity|gemini-4-neon-high|high').rank > 3);
    // other jobs stay on the public table
    assert.equal(choices.leaderboard({}).boards['review/'].weight, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
