'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { merge, floorEntry, LIMIT } = require('../src/renderer/room-records');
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
