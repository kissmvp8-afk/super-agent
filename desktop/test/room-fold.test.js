// 聊天室主线瘦身（room-fold.js）：主线留谁、折起来的是哪些、三档开关
const test = require('node:test');
const assert = require('node:assert/strict');
const { fold, words } = require('../src/renderer/room-fold.js');

const M = 60e3;
const r = { id: 'r', name: '研究层', level: 2 }, w = { id: 'w', name: '写作层', level: 3 };
const coord = (key, at) => ({ key, at, coord: { id: key } });
const said = (key, at, f = r, extra = {}) => ({ key, at, floor: f, said: { id: key, role: 'floor', ...extra } });
const bs = (key, at, f = r) => ({ key, at, floor: f, backstage: { id: key } });
const hand = (key, at, f = w) => ({ key, at, floor: f, handoff: { id: key, from: 'r', status: 'running' } });
const ask = (key, at, f = w) => ({ key, at, floor: f, backstage: { id: key, kind: 'ask' } });
const keys = list => list.map(x => x.fold ? '[' + x.fold.entries.map(e => e.key).join(',') + ']' : x.key);

test('one floor talking on: the earlier lines and its backstage fold, its last line stays as the conclusion', () => {
  const room = [coord('c1', 0), said('s1', 1 * M), bs('b1', 2 * M), said('s2', 5 * M), said('s3', 13 * M), coord('c2', 14 * M)];
  const out = fold(room);
  assert.deepEqual(keys(out), ['c1', '[s1,b1,s2]', 's3', 'c2']);
  assert.equal(words(out[1].fold), '干了 4 分钟 · 2 句 · 幕后 1 段');
});

test('what you said, the 总管, cards and round reports never fold', () => {
  const room = [said('s1', 0), { key: 'u', at: 1, floor: r, said: { role: 'user' } }, said('s2', 2), said('rep', 3, r, { report: {} }),
    { key: 't', at: 4, floor: r, ticket: { id: 't' } }];
  assert.deepEqual(keys(fold(room)), ['s1', 'u', 's2', 'rep', 't']);
});

test('each floor gets one fold between two kept lines, even when floors talk in turns', () => {
  const room = [said('a1', 0), said('b1', 1, w), said('a2', 2), bs('b2', 3, w), said('a3', 4), said('b3', 5, w)];
  assert.deepEqual(keys(fold(room)), ['[a1,a2]', 'a3', '[b1,b2]', 'b3']);
  assert.deepEqual(keys(fold([said('a1', 0), said('a2', 1)])), ['a1', 'a2']);
});

test('a run that ends in backstage folds whole; a single quiet line stays as it is', () => {
  assert.deepEqual(keys(fold([said('s1', 0), bs('b1', 1), bs('b2', 2)])), ['[s1,b1,b2]']);
  assert.deepEqual(keys(fold([bs('b1', 1), coord('c', 2)])), ['b1', 'c']);
});

test('全部 shows everything; 只看结果 drops the folded rows', () => {
  const room = [said('s1', 0), said('s2', 1), said('s3', 2)];
  assert.deepEqual(keys(fold(room, 'all')), ['s1', 's2', 's3']);
  assert.deepEqual(keys(fold(room, 'result')), ['s3']);
});

test('精简 keeps every 递单 and every question between floors as a line of its own, in its place', () => {
  const room = [said('s1', 0), said('s2', 1), said('s3', 2), hand('h1', 3), hand('h2', 4), bs('b1', 5), bs('b2', 6), ask('q1', 7), coord('c', 8)];
  assert.deepEqual(keys(fold(room)), ['[s1,s2]', 's3', 'h1', 'h2', '[b1,b2]', 'q1', 'c']);
  assert.deepEqual(keys(fold(room, '没有这一档')), room.map(e => e.key));
  assert.deepEqual(keys(fold(room, 'all')), room.map(e => e.key));
});

test('只看结果 leaves out what passed between floors, also one alone, and does not let it cut a stretch in two', () => {
  assert.deepEqual(keys(fold([said('s1', 0), said('s2', 1), hand('h1', 2), ask('q1', 3), said('s3', 4), coord('c', 5), hand('h2', 6)], 'result')), ['s3', 'c']);
});

test('the summary line says hours when it ran long', () => {
  assert.equal(words({ from: 0, to: 75 * M, said: 3 }), '干了 1 小时 15 分 · 3 句');
  assert.equal(words({ from: 0, to: 0, said: 0, handoffs: 2 }), '递单 2 张');
});
