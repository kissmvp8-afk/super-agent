'use strict';
// motion.js 的弹簧：算得对、停得下、半路改主意时位置和速度都接得上。页面上怎么用见 docs/modules/desktop-ui/agent.md「动效」。
const test = require('node:test');
const assert = require('node:assert/strict');
const { swing, spring, SPRINGS, ms } = require('../src/renderer/motion.js');

const path = (way, d, v = 0) => Array.from({ length: 73 }, (_, i) => swing(way, d, v, i / 60));

test('every spring comes to rest, and only the one that opens goes over its goal, by less than one per cent', () => {
  for (const [name, way] of Object.entries(SPRINGS)) {
    const way100 = path(way, -100);
    assert.ok(Math.abs(way100.at(-1)[0]) < .05 && Math.abs(way100.at(-1)[1]) < .5, name + ' stands still');
    const over = Math.max(...way100.map(([d]) => d));
    assert.ok(name === 'open' ? over < 1 : over < .01, name + ' over by ' + over);
  }
  const first = way => path(way, -100).findIndex(([d]) => d > -10) / 60;
  assert.ok(first(SPRINGS.close) < first(SPRINGS.move), 'going away is quicker than coming');
});

test('the speed it gives is the speed it moves at, so a new goal can take it over', () => {
  for (const way of Object.values(SPRINGS)) for (const t of [.02, .1, .2, .35]) {
    const h = 1e-5, [, v] = swing(way, -240, 300, t);
    const moved = (swing(way, -240, 300, t + h)[0] - swing(way, -240, 300, t - h)[0]) / (2 * h);
    assert.ok(Math.abs(moved - v) < .5, moved + ' / ' + v);
  }
});

test('turned round halfway: it goes on from where it is, at the speed it had', t => {
  const runs = [];
  const timeline = { currentTime: 1000 };
  globalThis.document = { timeline };
  t.after(() => { delete globalThis.document; });
  const el = { animate(frames, options) { const a = { frames, options, cancelled: false, cancel() { this.cancelled = true; }, finished: new Promise(() => {}) }; runs.push(a); return a; } };
  const s = spring('move', v => [[el, { x: v.x }]]);
  s.to({ x: 100 }, { start: { x: 0 } });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].frames[0].x, 0);
  assert.equal(runs[0].frames.at(-1).x, 100, 'the last frame is the goal itself');
  timeline.currentTime += 100;
  const half = s.now();
  assert.ok(half.at.x > 20 && half.at.x < 80 && half.speed.x > 0);
  s.to({ x: 0 });
  assert.equal(runs[0].cancelled, true);
  assert.ok(Math.abs(runs[1].frames[0].x - half.at.x) < 1e-6, 'no jump');
  assert.ok(runs[1].frames[1].x > runs[1].frames[0].x, 'it still runs on a little before it turns');
  assert.equal(runs[1].frames.at(-1).x, 0);
  s.to({ x: 0 });
  assert.equal(runs.length, 2, 'the same goal again changes nothing');
});

test('the token names a script may use have a value without a stylesheet too', () => {
  assert.deepEqual(['press', 'fast', 'base', 'slow', 'exit', 'stagger', 'turn'].map(n => ms(n)), [100, 180, 280, 400, 260, 40, 1000]);
});
