// 白板（renderer/board.js）的存取与摆放：按项目文件夹分开记、同一条钉两次只留一张、取下时位置一起忘掉、缩放有上下限。
const test = require('node:test');
const assert = require('node:assert/strict');
const Board = require('../src/renderer/board.js');

const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

test('pins are kept per project folder, and pinning the same message twice keeps one card', () => {
  const store = memory();
  let b = Board.load(store, '/a');
  assert.deepEqual(b.pins, []);
  b = Board.pin(b, { id: 'msg:1', title: '研究层', text: '路线图拟好了' });
  b = Board.pin(b, { id: 'msg:1', title: '研究层', text: '路线图拟好了（新）' });
  b = { ...b, at: { 'msg:1': { x: 300, y: 40 } }, view: { x: 10, y: 20, s: 1.5 } };
  Board.save(store, '/a', b);
  const again = Board.load(store, '/a');
  assert.equal(again.pins.length, 1);
  assert.equal(again.pins[0].text, '路线图拟好了（新）');
  assert.deepEqual(again.at['msg:1'], { x: 300, y: 40 });
  assert.deepEqual(again.view, { x: 10, y: 20, s: 1.5 });
  assert.deepEqual(Board.load(store, '/b').pins, [], 'another project has its own board');
});

test('taking a card off forgets where it was; a broken store reads as an empty board', () => {
  let b = Board.pin({ pins: [], at: {} }, { id: 'msg:2', text: 'x' });
  b = { ...b, at: { 'msg:2': { x: 5, y: 5 } } };
  b = Board.unpin(b, 'msg:2');
  assert.deepEqual(b.pins, []);
  assert.equal(b.at['msg:2'], undefined);
  const store = memory(); store.setItem(Board.keyOf('/c'), '{not json');
  assert.deepEqual(Board.load(store, '/c').pins, []);
});

test('places and zoom stay in range', () => {
  assert.deepEqual(Board.clamp(-20, 33.6), { x: 0, y: 34 });
  assert.equal(Board.zoomOf(9), 2.5);
  assert.equal(Board.zoomOf(0.01), 0.25);
  assert.equal(Board.zoomOf('x'), 1);
  const b = { pins: [], at: {} };
  assert.notDeepEqual(Board.placeOf(b, 'live:progress', 0), Board.placeOf(b, 'live:who', 1), 'the two live cards do not overlap');
  assert.notDeepEqual(Board.placeOf(b, 'msg:a', 0), Board.placeOf(b, 'msg:b', 1));
});
