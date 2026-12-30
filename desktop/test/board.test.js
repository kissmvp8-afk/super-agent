'use strict';
// 钉到白板（renderer/board-pins.js）：按项目文件夹分开记、同一条钉两次只留一张、以前在旧白板上钉的都还在。
const test = require('node:test');
const assert = require('node:assert/strict');
const Pins = require('../src/renderer/board-pins.js');

const memory = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };

test('pins are kept per project folder, and pinning the same message twice keeps one card', () => {
  const store = memory();
  let pins = Pins.load(store, '/a');
  assert.deepEqual(pins, []);
  pins = Pins.pin(pins, { id: 'msg:1', title: '研究层', text: '路线图拟好了' });
  pins = Pins.pin(pins, { id: 'msg:1', title: '研究层', text: '路线图拟好了（新）' });
  Pins.save(store, '/a', pins);
  assert.deepEqual(Pins.load(store, '/a').map(p => p.text), ['路线图拟好了（新）']);
  assert.deepEqual(Pins.load(store, '/b'), [], 'another project has its own');
  assert.deepEqual(Pins.unpin(pins, 'msg:1'), []);
});

test('what was pinned on the old whiteboard is still there; a broken store reads as nothing pinned', () => {
  const store = memory(), old = { pins: [{ id: 'msg:2', title: '总管', text: 'x' }], at: { 'msg:2': { x: 5, y: 5 } }, fold: {} };
  store.setItem('side.board./a', JSON.stringify(old));
  store.setItem('board./b', JSON.stringify(old));   // from before the side panel
  assert.equal(Pins.load(store, '/a')[0].id, 'msg:2');
  assert.equal(Pins.load(store, '/b')[0].id, 'msg:2');
  store.setItem(Pins.keyOf('/c'), '{not json');
  assert.deepEqual(Pins.load(store, '/c'), []);
});
