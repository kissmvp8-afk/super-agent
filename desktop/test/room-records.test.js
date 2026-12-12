'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { merge, floorEntry, refresh, LIMIT, REFRESH_BATCH } = require('../src/renderer/room-records');
test('room projection deduplicates overlapping pages and orders equal timestamps by stored sequence', () => {
  assert.deepEqual(merge(null, [null, { id: '../bad', text: 'x' }]), []);
  const a = { id: 'c-a', text: '旧', at: 1, seq: 2 }, b = { id: 'fc-b', text: '层', at: 1, seq: 1 };
  assert.deepEqual(merge([a, b], [{ ...a, text: '新' }]).map(x => [x.id, x.text]), [['fc-b', '层'], ['c-a', '新']]);
  assert.equal(merge([], Array.from({ length: LIMIT + 10 }, (_, i) => ({ id: 'c-' + i, text: 'x', at: i }))).length, LIMIT);
});
test('ticket position/id stay fixed while business state changes; missing floors and joints degrade to text', () => {
  const m = { id: 'ticket:t1', ticketId: 't1', text: '补数据', at: 1, to: 'floor:f-a', kind: 'ticket' };
  const f = { id: 'f-a', tickets: [{ id: 't1', at: 99, needsUser: true }] };
  assert.equal(floorEntry(m, [f]).key, m.id);
  assert.equal(floorEntry(m, [f]).at, 1);
  assert.ok(floorEntry(m, [f]).ticket);
  f.tickets[0].needsUser = false;
  assert.ok(floorEntry(m, [f]).handoff);
  assert.equal(floorEntry(m, []).said.text, '补数据');
  assert.match(floorEntry({ ...m, kind: 'joint', jointId: 'j1' }, []).said.text, /归档/);
  assert.equal(floorEntry({ ...m, to: null }, [f]), null);
});
test('refresh updates old visible cards outside the recent page, preserving ordering and deduplication', async () => {
  const history = Array.from({ length: 66 }, (_, n) => ({ id: 'c-' + n, text: '消息', at: n, seq: n }));
  history[0].action = { do: 'floor' };
  let calls = 0;
  const changed = { ...history[0], action: { do: 'floor', done: '已选择' } };
  const rows = await refresh(history, async options => {
    calls++; assert.deepEqual(options.filter.ids, history.map(m => m.id));
    return { entries: [changed, { id: 'fc-injected', text: '别的消息', at: 100 }] };
  });
  const merged = merge(rows, history.slice(-60));
  assert.equal(merged[0].action.done, '已选择');
  assert.deepEqual(merged.map(m => m.id), history.map(m => m.id));
  assert.equal(calls, 1);
});
test('refresh is bounded, does no work for empty history and discards a response after navigation', async () => {
  let calls = 0;
  assert.deepEqual(await refresh([], async () => { calls++; }), []);
  assert.equal(calls, 0);
  const many = Array.from({ length: LIMIT + 50 }, (_, n) => ({ id: 'c-' + n, text: '消息', at: n }));
  const rows = await refresh(many, async options => {
    calls++; assert.ok(options.filter.ids.length <= REFRESH_BATCH);
    return { entries: null };
  });
  assert.equal(rows.length, LIMIT);
  assert.equal(calls, Math.ceil(LIMIT / REFRESH_BATCH));
  let active = true;
  assert.equal(await refresh([many[0]], async () => { active = false; return { entries: [many[0]] }; }, () => active), null);
});
