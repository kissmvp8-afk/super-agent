'use strict';
// 手机白板那栋楼（mobile/tower.js）：每一步站在楼板的哪里、一层楼的灯是什么颜色、手机页真的拿得到这些文件。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { layout, toneOf } = require('../src/mobile/tower.js');

const step = (state, extra = {}) => ({ name: '一步', state, ...extra });

test('every step has its own place on the plate, in order, none on top of another', () => {
  for (let n = 1; n <= 12; n++) {
    const out = layout(Array.from({ length: n }, () => step('todo')));
    assert.deepEqual(out.map(r => r.room.i), Array.from({ length: n }, (_, i) => i));
    for (const [i, { at: a }] of out.entries()) {
      assert.ok(a.w > 0 && a.d > 0 && a.x >= 0 && a.y >= 0 && a.x + a.w <= 3.3 && a.y + a.d <= 2.3, n + ' / ' + i);
      for (const { at: b } of out.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.d <= b.y || b.y + b.d <= a.y, n + ' / ' + i);
    }
  }
  assert.deepEqual(layout([step('没听过的状态')]).map(r => r.room.state), ['todo']);
  assert.deepEqual(layout(null), []);
});

test('a long floor draws the steps around the work, still knowing which they are', () => {
  for (const at of [0, 9, 19, 20]) {
    const out = layout(Array.from({ length: 20 }, (_, i) => step(i < at ? 'done' : i === at ? 'doing' : 'todo')));
    assert.equal(out.length, 12);
    if (at < 20) assert.equal(out.find(r => r.room.state === 'doing').room.i, at);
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
