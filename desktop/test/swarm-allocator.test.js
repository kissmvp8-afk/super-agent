'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canonical, modelFor } = require('../src/providers');
const { allocateDirections } = require('../src/core/swarm-allocator');

const providers = ['claude', 'codex', 'gemini'];
const directions = ['A', 'B', 'C'];
const allocate = options => allocateDirections({ directions, providers, ...options });
const writers = rows => rows.map(r => r.provider);

test('三方向轮换执行和检查，第二轮重新分散，同一输入可重放', () => {
  const input = { directions: [...directions, 'D', 'E', 'F'], providers, quotaState: { claude: { left: 95 }, codex: { left: 60 }, gemini: { left: 40 } } };
  const before = structuredClone(input);
  const rows = allocateDirections(input);
  assert.deepEqual(writers(rows), [...providers, ...providers]);
  for (const row of rows) {
    assert.notEqual(canonical(row.checkerProvider), canonical(row.provider));
    assert.equal(row.degraded, false);
    assert.ok(row.reason);
  }
  assert.deepEqual(allocateDirections(input), rows);
  assert.deepEqual(input, before);
  assert.deepEqual(allocate().map(r => r.checkerProvider), ['codex', 'gemini', 'claude']);
});

test('冷却、受限或用尽的厂商不参与写查，额度未知仍可用', () => {
  for (const state of [{ left: 0 }, { remainingRatio: 0 }, { coolingDown: true }, { restricted: true }, { rateLimited: true }]) {
    const rows = allocate({ quotaState: { claude: state } });
    assert.deepEqual(writers(rows), ['codex', 'gemini', 'codex']);
    assert.deepEqual(rows.map(r => r.checkerProvider), ['gemini', 'codex', 'gemini']);
  }
});

test('旧别名的余额不能绕过已知限流，回避条件最严的方向优先占位', () => {
  const blocked = allocate({ quotaState: { antigravity: { restricted: true }, gemini: { left: 100 } } });
  assert.ok(blocked.every(r => r.provider !== 'gemini' && r.checkerProvider !== 'gemini'));
  const constrained = allocate({ avoidSameAs: { C: ['codex', 'gemini'] } });
  assert.deepEqual(writers(constrained), ['codex', 'gemini', 'claude']);
});

test('架构改动比普通调参先分配，有强模型且余额充裕者优先，输出顺序不变', () => {
  const input = {
    directions: [{ id: 'lr', what: '调学习率' }, { id: 'net', what: '改主干网络' }],
    providers: [{ id: 'light', models: { light: 'mini' } }, 'claude', 'codex'],
    quotaState: { light: { left: 100 }, claude: { left: 20 }, codex: { remainingRatio: 0.85 } },
  };
  const [lr, net] = allocate(input);
  assert.equal(lr.directionId, 'lr');
  assert.equal(net.directionId, 'net');
  assert.equal(net.provider, 'codex');
  assert.equal(net.model, modelFor('codex', 'hard'));
  assert.equal(net.effort, 'xhigh');
  assert.equal(allocate({ ...input, directions: ['lr', { id: 'A', highValue: true }] })[1].provider, 'codex');
});

test('后列的固定项预占位置；回避厂商按规范名匹配，固定项优先', () => {
  const fixed = { C: { provider: 'claude', model: 'opus', effort: 'medium' } };
  const rows = allocate({ fixed, avoidSameAs: { A: 'antigravity', C: 'claude' } });
  assert.deepEqual(writers(rows), ['codex', 'gemini', 'claude']);
  assert.deepEqual(rows[2], { directionId: 'C', ...fixed.C, checkerProvider: 'codex', reason: '用户指定', degraded: false });
  assert.equal(allocate({ avoidSameAs: { A: ['claude', 'codex'] } })[0].provider, 'gemini');
});

test('固定项没额度或指定型号不在池中时保留选择并明确等待', () => {
  const choice = { provider: 'claude', model: 'sonnet', effort: null };
  for (const options of [{ quotaState: { claude: { left: 0 } } }, { providers: [{ id: 'claude', models: ['opus'] }, 'codex'] }]) {
    const [row] = allocate({ ...options, fixed: { A: choice } });
    assert.deepEqual({ provider: row.provider, model: row.model, effort: row.effort }, choice);
    assert.equal(row.checkerProvider, null);
    assert.match(row.reason, /暂停/);
  }
});

test('仅剩一家时降级到另一型号，保留固定的执行型号', () => {
  const [row] = allocate({ fixed: { A: { provider: 'claude', model: 'opus' } },
    quotaState: { codex: { left: 0 }, antigravity: { coolingDown: true } } });
  assert.equal(row.provider, 'claude');
  assert.equal(row.model, 'opus');
  assert.equal(row.checkerProvider, 'claude');
  assert.equal(row.degraded, true);
  assert.match(row.reason, /同厂商降级盲审.*sonnet/);
  const [custom] = allocate({ providers: [{ id: 'claude', models: { normal: 'base', hard: 'pro' } }] });
  assert.equal(custom.model, 'base');
  assert.match(custom.reason, /同厂商降级盲审.*pro/);
});

test('别名、同型号不同强度和池外型号均不能充当第二个型号', () => {
  const [alias] = allocate({ providers: ['gemini', 'antigravity'] });
  assert.equal(alias.degraded, true);
  assert.equal(alias.provider, alias.checkerProvider);
  for (const entry of [{ id: 'gemini', models: ['gemini-4-neon-high', 'gemini-4-neon-xhigh'] }, { id: 'claude', models: ['opus'] }]) {
    const [row] = allocate({ providers: [entry] });
    assert.equal(row.degraded, true);
    assert.equal(row.checkerProvider, null);
    assert.match(row.reason, /暂停/);
  }
});

test('全部无额度时不虚构执行者或复核人，保留每条方向', () => {
  const rows = allocate({ quotaState: Object.fromEntries(providers.map(id => [id, { left: 0 }])) });
  assert.deepEqual(rows.map(r => r.directionId), directions);
  for (const row of rows) {
    assert.equal(row.provider, null);
    assert.equal(row.checkerProvider, null);
    assert.match(row.reason, /暂停/);
  }
  assert.deepEqual(allocate({ directions: [] }), []);
});
