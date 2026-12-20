'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const costs = require('../src/costs');
const providers = require('../src/providers');
const { Settings } = require('../src/settings');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-costs-'));
const HOUR = 3600 * 1000;

function moduleState(over = {}) {
  return {
    index: 0, name: '记账页面', what: '一个能记账的页面', level: 'normal', state: 'done', round: 1, rescues: 0, rescuer: null,
    dispatch: { write: { provider: 'deepseek', model: 'deepseek/deepseek-flash' }, review: { provider: 'claude', model: 'opus' } },
    steps: [
      { kind: 'write', round: 1, provider: 'deepseek', model: 'deepseek/deepseek-flash', started_at: 0, finished_at: 600, outcome: 'ok' },
      { kind: 'review', round: 1, provider: 'claude', model: 'opus', started_at: 600, finished_at: 720, outcome: 'ok', extra: null },
    ],
    ...over,
  };
}

test('kinds of work come from the module name first, then from what it does', () => {
  assert.equal(costs.classify('记账页面'), 'ui');
  assert.equal(costs.classify('导出 CSV'), 'data');
  assert.equal(costs.classify('打包脚本'), 'chore');
  assert.equal(costs.classify('单元测试'), 'test');
  assert.equal(costs.classify('记账核心', '计算每月合计'), 'logic');
  assert.equal(costs.classify('核心', '做一个设置页面'), 'ui');
});

test('a finished module becomes one sample: who wrote it, first-pass, rounds and the estimated cost', () => {
  const s = costs.sampleOf('r1', moduleState(), 1000);
  assert.equal(s.id, 'r1:0');
  assert.equal(s.provider, 'deepseek');
  assert.equal(s.kind, 'ui');
  assert.equal(s.firstPass, true);
  assert.equal(s.rounds, 1);
  // 10 min of flash (0.37/min) + 2 min of opus (2.71/min)
  assert.equal(s.cost, 9.12);
  const failedFirst = moduleState({ round: 2, steps: [
    ...moduleState().steps.slice(0, 1),
    { kind: 'review', round: 1, provider: 'claude', model: 'opus', started_at: 600, finished_at: 700, outcome: 'changes' },
    { kind: 'write', round: 2, provider: 'deepseek', model: 'deepseek/deepseek-flash', started_at: 700, finished_at: 800, outcome: 'ok' },
    { kind: 'review', round: 2, provider: 'claude', model: 'opus', started_at: 800, finished_at: 900, outcome: 'ok' },
  ] });
  assert.equal(costs.sampleOf('r1', failedFirst).firstPass, false);
  assert.equal(costs.sampleOf('r1', failedFirst).rounds, 2);
  assert.equal(costs.sampleOf('r1', moduleState({ rescues: 1, rescuer: { provider: 'claude', model: 'opus' } })).firstPass, false);
  assert.equal(costs.sampleOf('r1', moduleState({ state: 'waiting' })), null);
});

test('the scorecard keeps one sample per module, survives a restart and speaks to the planning AI', () => {
  const file = path.join(tmp(), 'scorecard.json');
  const card = new costs.Scorecard(file);
  for (let i = 0; i < 4; i++) card.record(costs.sampleOf('r' + i, moduleState({ round: i === 3 ? 2 : 1 })));
  card.record(costs.sampleOf('r0', moduleState()));   // the same module again: replaces, does not add
  const again = new costs.Scorecard(file);
  assert.equal(again.samples.length, 4);
  const s = again.stats('deepseek', 'ui');
  assert.equal(s.n, 4);
  assert.equal(s.firstPass, 1);
  assert.equal(s.rounds, 1.25);
  assert.match(again.line('deepseek'), /在你这里的成绩：界面 4 个，一次过审 100%，平均 1\.3 轮/);
  assert.equal(again.line('claude'), '');
  assert.ok(again.untried(['deepseek', 'claude']).includes('data'));
  assert.ok(!again.untried(['deepseek', 'claude']).includes('ui'));
  assert.deepEqual(again.untried(['deepseek']), []);
});

test('the user\'s own record gradually outweighs the public ranking', () => {
  const card = new costs.Scorecard(path.join(tmp(), 's.json'));
  const ranking = providers.RANKING.write;
  const before = costs.quality('grok', null, { ranking, scorecard: card });
  for (let i = 0; i < 10; i++) card.record({ id: 'x' + i, at: Date.now(), provider: 'grok', kind: 'ui', firstPass: true, rounds: 1, cost: 1 });
  assert.ok(costs.quality('grok', null, { ranking, scorecard: card }) > before + 0.2);
});

test('rescue goes up: the strong model first, a subscription about to reset preferred among near equals; 省钱 cheapest first', () => {
  const helpers = ['antigravity', 'claude', 'deepseek'].map(id => ({ provider: id, model: providers.modelFor(id, 'hard') }));
  const ranking = providers.RANKING.write;
  // 质量优先: Claude Opus first (Gemini's hard work is Neon High since 2026-12-14, a middle-tier model, not Extra)
  assert.deepEqual(costs.orderHelpers(helpers, { mode: 'quality', ranking }).map(h => h.provider)[0], 'claude');
  // 省钱: by marginal cost less a little for quality: DeepSeek's ¥0.37 first; Claude, first in the writing order since 2026-12-19,
  // now edges out the already-paid Gemini plan (third for writing) on that quality allowance.
  assert.deepEqual(costs.orderHelpers(helpers, { mode: 'save', ranking }).map(h => h.provider), ['deepseek', 'claude', 'antigravity']);
  const nearlyOut = { antigravity: { left: 5, hours: 100, label: '本周' } };
  assert.notEqual(costs.orderHelpers(helpers, { mode: 'balanced', ranking, quotas: nearlyOut })[0].provider, 'antigravity');
});

test('cost notes and the policy the planning AI reads', () => {
  assert.match(costs.costNote('deepseek', null), /按量付费/);
  assert.match(costs.costNote('claude', { left: 80, hours: 3, label: '5 小时' }), /剩 80%，约 3 小时后重置，快重置了，优先多用/);
  assert.match(costs.costNote('claude', { left: 30, hours: 50, label: '本周' }), /少派一些/);
  assert.match(costs.policy('balanced').join('\n'), /便宜的干、贵的审/);
  assert.match(costs.policy('save').join('\n'), /省钱/);
  assert.match(costs.policy('quality').join('\n'), /质量优先/);
  assert.match(costs.policy('balanced', { untried: ['data'] }).join('\n'), /这几类活还缺成绩：数据/);
  assert.ok(costs.policy('balanced', { untried: ['data'], metered: true }).every(l => l.length <= 300));
  assert.deepEqual(costs.fastLevels('balanced'), { write: 'normal', review: 'hard' });
  assert.deepEqual(costs.fastLevels('save'), { write: 'normal', review: 'normal' });
});

test('the weekly bill: pay-as-you-go spent, subscriptions counted, saved against the most expensive model, who did best', () => {
  const now = 10 * 24 * HOUR;
  const runs = [
    { at: now - HOUR, provider: 'deepseek', model: 'deepseek/deepseek-flash', mode: 'write', ms: 20 * 60000, ok: true },
    { at: now - HOUR, provider: 'claude', model: 'opus', mode: 'review', ms: 4 * 60000, ok: true },
    { at: now - 9 * 24 * HOUR, provider: 'glm', model: null, mode: 'write', ms: 60 * 60000, ok: true },   // older than a week
  ];
  const card = new costs.Scorecard(path.join(tmp(), 's.json'), { now: () => now });
  card.record({ id: 'a', at: now - HOUR, provider: 'deepseek', kind: 'ui', firstPass: true, rounds: 1, cost: 1 });
  card.record({ id: 'b', at: now - HOUR, provider: 'deepseek', kind: 'ui', firstPass: false, rounds: 2, cost: 1 });
  const bill = costs.weeklyBill(runs, card, { now, names: { deepseek: 'DeepSeek', claude: 'Claude' } });
  assert.equal(bill.runs, 2);
  assert.equal(bill.spent, 7.4);               // 20 min × 0.37
  assert.equal(bill.equivalent, 18.24);        // + 4 min × 2.71
  assert.equal(bill.saved, 46.8);              // 24 min × 2.71 (Opus) − 18.24
  assert.deepEqual(bill.subscriptions, [{ provider: 'claude', name: 'Claude', runs: 1, minutes: 4 }]);
  assert.deepEqual(bill.best, { provider: 'deepseek', name: 'DeepSeek', modules: 2, firstPass: 50, rounds: 1.5 });
  assert.equal(costs.weeklyBill([], null).best, null);
});

test('the dial is saved, 均衡 by default', () => {
  const file = path.join(tmp(), 'settings.json');
  const s = new Settings(file);
  assert.equal(s.dispatchMode, 'balanced');
  s.setDispatchMode('save');
  assert.equal(new Settings(file).dispatchMode, 'save');
  assert.throws(() => s.setDispatchMode('cheap'));
  s.file = path.join(file, 'unwritable');
  assert.throws(() => s.setDispatchMode('quality'));
  assert.equal(s.dispatchMode, 'save');
  assert.equal(new Settings(file).dispatchMode, 'save');
});
