'use strict';
// 手机白板那棵树（mobile/tree.js）：每一步长在枝上哪里、蜂群从哪里分出来、一层的灯是什么颜色、手机页真的拿得到这些文件。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { layout, toneOf } = require('../src/mobile/tree.js');

const step = (state, extra = {}) => ({ name: '一步', state, ...extra });

const steps = out => out.flatMap(s => s.rooms.map(r => r.i));

test('every step grows on the bough, in the order it is done, from the trunk outward', () => {
  for (let n = 1; n <= 12; n++) {
    const out = layout(Array.from({ length: n }, () => step('todo')));
    assert.deepEqual(steps(out), Array.from({ length: n }, (_, i) => i));
    assert.ok(out.every((s, i) => s.t > .2 && s.t <= 1 && (!i || s.t > out[i - 1].t)), String(n));
  }
  assert.equal(layout([step('没听过的状态')])[0].rooms[0].state, 'todo');
  assert.deepEqual(layout(null), []);
});

test('the lanes of one swarm spring from one point, wherever in the work it is', () => {
  const lanes = [1, 2, 3].map(lane => step('doing', { lane }));
  for (const [before, after] of [[0, 0], [2, 2], [5, 0], [0, 5], [1, 1]]) {
    const out = layout([...Array(before).fill(step('done')), ...lanes, ...Array(after).fill(step('todo'))]);
    const at = out.findIndex(s => s.kind === 'swarm');
    assert.equal(at, before);
    assert.deepEqual(out[at].rooms.map(r => r.i), [before, before + 1, before + 2]);
    assert.ok(out[at].t >= .4 && out[at].t <= .6);
    assert.ok(out.every((s, i) => !i || s.t > out[i - 1].t - 1e-9), before + ' / ' + after + ': ' + out.map(s => s.t));
  }
  assert.deepEqual(layout([step('doing', { lane: 1 }), step('todo')]).map(s => s.kind), ['step', 'step']);   // one lane is no swarm
});

test('another swarm of the floor grows too, with no step of its own to open', () => {
  const out = layout([step('done')], [{ lanes: [{ state: 'done', best: true }, { state: 'doing' }] }]);
  assert.deepEqual(out.map(s => s.kind), ['step', 'swarm']);
  assert.deepEqual(out[1].rooms.map(r => [r.i, r.state]), [[-1, 'done'], [-1, 'doing']]);
});

test('a long bough draws the steps around the work, still knowing which they are', () => {
  for (const at of [0, 9, 19, 20]) {
    const out = layout(Array.from({ length: 20 }, (_, i) => step(i < at ? 'done' : i === at ? 'doing' : 'todo')));
    assert.equal(out.length, 12);
    if (at < 20) assert.equal(out.find(s => s.rooms[0].state === 'doing').rooms[0].i, at);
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
  assert.ok(asked.includes('tree.js'));
  for (const f of asked) assert.match(phone, new RegExp("['/]" + f.replace('.', '\\.') + "'"), f);
});
