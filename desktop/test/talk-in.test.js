'use strict';
// 对话气泡展开（renderer/talk-in.js）：刚打开的对话一句不动；之后新出现的那几句才展开，重画不重放。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { freshIds, forget } = require('../src/renderer/talk-in');

test('what is on screen when a conversation first opens is old: nothing unfolds', () => {
  assert.deepEqual(freshIds('t1', ['a', 'b', 'c']), []);
});

test('only a line not seen before in that conversation unfolds, once', () => {
  freshIds('t2', ['a', 'b']);
  assert.deepEqual(freshIds('t2', ['a', 'b', 'c']), ['c']);
  assert.deepEqual(freshIds('t2', ['a', 'b', 'c']), [], 'a redraw does not replay it');
  assert.deepEqual(freshIds('t2', ['a', 'b', 'c', 'thinking']), ['thinking']);
  assert.deepEqual(freshIds('t2', ['a', 'b', 'c', 'me1', 'ai1']), ['me1', 'ai1'], 'the question and its answer arrive together');
});

test('conversations are kept apart, and a forgotten one starts again as opened', () => {
  freshIds('hub:/x', ['a']);
  assert.deepEqual(freshIds('hub:/y', ['a', 'b']), [], 'another project is opened, not new');
  forget('hub:/x');
  assert.deepEqual(freshIds('hub:/x', ['a', 'z']), []);
});

test('the page loads it before app.js, and no CSS entrance plays on top of it', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(html.indexOf('talk-in.js') > 0 && html.indexOf('talk-in.js') < html.indexOf('src="app.js"'));
  const motion = fs.readFileSync(path.join(dir, 'motion.css'), 'utf8');
  assert.doesNotMatch(motion, /\.message\.fresh\s*\{[^}]*animation/);
  assert.doesNotMatch(motion, /\.assistant-turn\s*\{[^}]*animation/);
});
