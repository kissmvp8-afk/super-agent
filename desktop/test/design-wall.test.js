'use strict';
// DOM-independent wall helpers and the one decision boundary shared by chat, comparison and wall cards.
const test = require('node:test'),
  assert = require('node:assert/strict');
const { focusTarget, versions, selection, candidates, choose } = require('../src/renderer/design-wall');
test('version and selection helpers tolerate empty, malformed and oversized records', () => {
  for (const value of [null, undefined, {}, [], { versions: null }]) assert.deepEqual(versions(value), []);
  assert.equal(
    versions({ versions: [null, { n: -1, options: [] }, { n: 1, options: null }, { n: 1, options: [] }] }).length,
    1
  );
  assert.equal(versions({ versions: Array.from({ length: 300 }, () => ({ n: 1, options: [] })) }).length, 100);
  for (const value of [null, undefined, {}, [], { chosen: { n: 1, key: { toString: 1 } } }])
    assert.equal(selection(value, 1), null);
  assert.equal(selection(undefined, undefined), null);
  assert.equal(selection({ chosen: { n: 1, key: 'A' } }, 1), 'A');
  assert.equal(selection({ chosen: { n: 1, key: 'A' } }, 2), null);
});
test('return-pin candidates match exact names and version numbers with finite result bounds', () => {
  const d = {
    id: 'd-abc',
    name: '海报',
    versions: [
      { n: 1, options: [{ key: 'A' }] },
      { n: 10, options: [{ key: 'B' }] },
    ],
  };
  assert.deepEqual(
    candidates([null, {}, d], '海报 v10 应再检查').map((r) => r.n),
    [10]
  );
  assert.deepEqual(candidates([d], '别的设计 v1'), []);
  assert.deepEqual(candidates([d], 'x'.repeat(20001)), []);
  assert.equal(candidates(Array(50).fill(d), '海报 v1').length, 8);
});
test('all decision entry points share the same in-flight guard and release it after success or failure', async () => {
  let calls = 0,
    resolve;
  const d = { id: 'd-test' },
    v = { n: 1 },
    ctx = {
      folder: '/fiction',
      api: {
        designChoose: () => {
          calls++;
          return new Promise((r) => {
            resolve = r;
          });
        },
      },
      changed: async () => {},
    };
  const first = choose(ctx, d, v, 'A');
  await choose(ctx, d, v, 'B');
  assert.equal(calls, 1);
  resolve();
  await first;
  ctx.api.designChoose = async () => {
    calls++;
    throw new Error('未保存');
  };
  await assert.rejects(choose(ctx, d, v, 'A'), /未保存/);
  ctx.api.designChoose = async () => {
    calls++;
  };
  await choose(ctx, d, v, 'A');
  assert.equal(calls, 3);
  ctx.busy = () => {
    throw new Error('局部界面出错');
  };
  await assert.rejects(choose(ctx, d, v, 'A'), /局部/);
  delete ctx.busy;
  await choose(ctx, d, v, 'A');
  assert.equal(calls, 4);
});

test('chat pin focus survives asynchronous redraw only in the same project and within the design motion interval', () => {
  const target = {folder: 'fiction', id: 'c-1234', until: 100};
  assert.equal(focusTarget(target, 'fiction', 99), 'c-1234');
  assert.equal(focusTarget(target, 'fiction', 101), null);
  assert.equal(focusTarget(target, 'other', 99), null);
  for (const bad of [null, {}, {...target, until: Infinity}, {...target, id: 'x'.repeat(101)}, {...target, id: '"bad'}])
    assert.equal(focusTarget(bad, 'fiction', 99), null);
});
