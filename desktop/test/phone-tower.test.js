'use strict';
// 手机白板那栋楼（mobile/tower.js）：一层摆哪些房间、一层楼的灯是什么颜色、手机页真的拿得到这些文件。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { rooms, toneOf } = require('../src/mobile/tower.js');

const step = (state, extra = {}) => ({ name: '一步', state, ...extra });

test('a short floor shows every step as a room, in order', () => {
  const out = rooms([step('done'), step('doing'), step('没听过的状态')]);
  assert.deepEqual(out.map(r => [r.kind, r.i, r.state]), [['room', 0, 'done'], ['room', 1, 'doing'], ['room', 2, 'todo']]);
  assert.deepEqual(rooms(null), []);
});

test('the lanes of one swarm share a hall; a single lane is a plain room', () => {
  const out = rooms([step('done'), step('doing', { lane: 1 }), step('doing', { lane: 2 }), step('todo')]);
  assert.deepEqual(out.map(r => r.kind), ['room', 'hall', 'room']);
  assert.deepEqual(out[1].rooms.map(r => r.i), [1, 2]);
  assert.deepEqual(rooms([step('doing', { lane: 1 }), step('todo')]).map(r => r.kind), ['room', 'room']);
});

test('a long floor keeps the rooms around the work and piles up the rest, losing none', () => {
  for (const at of [0, 9, 19, 20]) {
    const out = rooms(Array.from({ length: 20 }, (_, i) => step(i < at ? 'done' : i === at ? 'doing' : 'todo')));
    assert.ok(out.length <= 10);
    assert.equal(out.reduce((n, r) => n + (r.kind === 'pile' ? r.n : 1), 0), 20);
    if (at < 20) assert.ok(out.some(r => r.kind === 'room' && r.state === 'doing'));
    for (const p of out.filter(r => r.kind === 'pile')) assert.equal(p, p.state === 'done' ? out[0] : out.at(-1));
  }
});

test('the lamp of a floor: what needs you, then stuck, then being done', () => {
  const floor = (...states) => ({ steps: { steps: states.map(s => step(s)) } });
  assert.equal(toneOf(floor('doing', 'stuck', 'wait')), 'wait');
  assert.equal(toneOf({ ...floor('done'), tone: 'ask' }), 'wait');
  assert.equal(toneOf(floor('doing', 'stuck')), 'stuck');
  assert.equal(toneOf(floor('done', 'doing')), 'doing');
  assert.equal(toneOf(floor('done', 'done')), 'done');
  assert.equal(toneOf(floor('done', 'todo')), 'todo');
  assert.equal(toneOf({}), 'todo');
});

test('every script and stylesheet the phone page asks for is one the computer hands out', () => {
  const src = path.join(__dirname, '..', 'src');
  const html = fs.readFileSync(path.join(src, 'mobile', 'index.html'), 'utf8'), phone = fs.readFileSync(path.join(src, 'phone.js'), 'utf8');
  const asked = [...html.matchAll(/(?:src|href)="([\w-]+\.(?:js|css))"/g)].map(m => m[1]);
  assert.ok(asked.includes('tower.js'));
  for (const f of asked) assert.match(phone, new RegExp("['/]" + f.replace('.', '\\.') + "'"), f);
});
