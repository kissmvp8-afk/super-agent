'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { createEventBus, bridgeToIpc } = require('../src/core/event-bus');

test('精确和通配订阅按注册顺序收到同一信封，退订可重复执行', () => {
  const bus = createEventBus();
  const all = [], calls = [];
  const unsubscribe = bus.on('work:event', e => calls.push(e.seq));
  bus.on('*', e => { all.push(e); calls.push('*' + e.seq); });
  bus.once('*', e => calls.push('once' + e.seq));
  const first = bus.emit('work:event', { kind: 'progress' }, { folder: 'project', requestId: 'r' });
  assert.deepEqual(first, { seq: 1, type: 'work:event', folder: 'project', requestId: 'r',
    payload: { kind: 'progress' }, at: first.at });
  assert.ok(Number.isFinite(first.at));
  assert.equal(first, all[0]);
  bus.emit('board:changed');
  unsubscribe();
  unsubscribe();
  bus.emit('work:event', { request: 'r' });
  assert.deepEqual(calls, [1, '*1', 'once1', '*2', '*3']);
  assert.equal(all[1].folder, null);
  assert.equal(all[2].requestId, 'r');
});

test('一次订阅可提前取消，重入时不会重复触发或颠倒顺序', () => {
  const bus = createEventBus();
  const seen = [];
  bus.once('board:changed', () => seen.push('cancelled'))();
  bus.once('board:changed', () => bus.emit('board:changed'));
  bus.on('*', e => seen.push(e.seq));
  bus.emit('board:changed');
  assert.deepEqual(seen, [1, 2]);
});

test('监听器抛错、异步拒绝和错误上报失败均不影响其他订阅', async () => {
  const seen = [], errors = [];
  const bus = createEventBus({ onError: async (error, event) => {
    errors.push([error.message, event.seq]);
    throw new Error('report failed');
  } });
  bus.on('*', () => { throw new Error('sync'); });
  bus.once('floors:changed', async () => { throw new Error('async'); });
  bus.on('floors:changed', e => seen.push(e.seq));
  bus.emit('floors:changed');
  bus.emit('floors:changed');
  assert.deepEqual(seen, [1, 2]);
  await setImmediate();
  assert.deepEqual(errors, [['sync', 1], ['sync', 2], ['async', 1]]);
});

test('环形缓冲多次回绕，按谓词筛选后截取最新记录，默认保留 200 条', () => {
  const bus = createEventBus();
  for (let i = 1; i <= 405; i++) bus.emit(i % 2 ? 'board:changed' : 'work:event');
  assert.equal(bus.recent().length, 200);
  assert.equal(bus.recent()[0].seq, 206);
  assert.deepEqual(bus.recent(2, e => e.type === 'work:event').map(e => e.seq), [402, 404]);
  assert.deepEqual(bus.recent(0), []);
  const small = createEventBus({ capacity: 2 });
  for (let i = 0; i < 7; i++) small.emit('floors:changed');
  assert.deepEqual(small.recent(10).map(e => e.seq), [6, 7]);
  assert.throws(() => createEventBus({ capacity: 0 }), /capacity/);
});

test('派发与回放前浅脱敏，保留可区分的项目标识，不改写原始参数', () => {
  const bus = createEventBus();
  const input = { folder: '/home/private/repo', path: 'C:\\private\\log', unc: '\\\\private\\share',
    apiKey: 'private', access_token: 'private', authorization: 'private', password: 'private',
    text: 'failed at /tmp/private/file', note: 'Bearer private', other: 'sk-private1234567891234', kind: 'ok' };
  const event = bus.emit('work:event', input, { requestId: '/private/id' });
  assert.equal(input.apiKey, 'private');
  input.kind = 'changed';
  assert.equal(event.payload.kind, 'ok');
  assert.equal(event.folder, event.payload.folder);
  assert.equal(bus.emit('board:changed', {}, { folder: input.folder }).folder, event.folder);
  assert.notEqual(bus.emit('board:changed', {}, { folder: '/private/other' }).folder, event.folder);
  assert.doesNotMatch(JSON.stringify(bus.recent()), /private/);
  assert.throws(() => { event.payload.kind = 'changed'; }, TypeError);
  assert.throws(() => bus.emit('/private/repo'), TypeError);
});

test('IPC 仅发白名单内的频道和脱敏 payload，白名单取快照并可解绑', () => {
  const bus = createEventBus(), sent = [];
  const types = new Set(['research:changed', 'work:event']);
  const send = (...args) => sent.push(args);
  assert.throws(() => bridgeToIpc(bus, send, 'work:event'), /allowedTypes/);
  const detach = bridgeToIpc(bus, send, types);
  bridgeToIpc(bus, send, ['*']);
  bridgeToIpc(bus, send);
  types.add('internal');
  bus.emit('internal');
  bus.emit('research:changed', { request: 'r' });
  bus.emit('work:event', { kind: 'changed', token: 'private' });
  detach();
  bus.emit('work:event');
  assert.deepEqual(sent, [
    ['research:changed', { request: 'r' }],
    ['work:event', { kind: 'changed', token: '[redacted]' }],
  ]);
});

test('发布者和订阅者不能改写 IPC 与回放使用的嵌套快照', () => {
  const sent = [], errors = [];
  const bus = createEventBus({ onError: error => errors.push(error) });
  const payload = { tokens: 42, rows: [{ status: 'done' }] };
  bus.on('*', event => { event.payload.rows[0].status = 'modified'; });
  bridgeToIpc(bus, (_, data) => sent.push(data), ['work:event']);
  bus.emit('work:event', payload);
  payload.rows.length = 0;
  assert.ok(errors[0] instanceof TypeError);
  assert.deepEqual(sent, [{ tokens: 42, rows: [{ status: 'done' }] }]);
  assert.deepEqual(bus.recent()[0].payload, sent[0]);
});
