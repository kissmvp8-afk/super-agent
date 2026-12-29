'use strict';
// 左栏的窄条和一栏 (renderer/side-bar.js): what is decided away from the window; the window itself is in side-bar-e2e.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { seatsFor, initial, partOf, CHIPS } = require('../src/renderer/side-bar');
const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');

test('what waits for you or is being made is never dropped from the rail without saying how many', () => {
  assert.equal(seatsFor(0, 9), 0);
  assert.equal(seatsFor(3, 9), 3);
  assert.equal(seatsFor(CHIPS, 9), CHIPS);
  assert.equal(seatsFor(CHIPS + 1, 9), CHIPS - 1, 'the last seat goes to 「+n」');
  assert.equal(seatsFor(3, 2), 1, 'a low window');
  assert.equal(seatsFor(3, 0), 0);
  assert.equal(seatsFor(3, -1), 0);
});
test('a project on the rail is the first character of its name', () => {
  assert.equal(initial('记账小程序'), '记');
  assert.equal(initial(' cartPole'), 'C');
  assert.equal(initial('🚀 发射'), '🚀');
  assert.equal(initial(''), '·');
});
test('how far a floor is: done, not reached, or by its finished work', () => {
  assert.equal(partOf({ state: 'done', rooms: [] }), 1);
  assert.equal(partOf({ state: 'todo', rooms: [{ done: true }, {}] }), 0);
  assert.equal(partOf({ state: 'now', rooms: [{ done: true }, {}, {}, {}] }), .25);
  assert.equal(partOf({ state: 'ask', rooms: [] }), 0);
});
test('every seat on the rail is an icon with a name, and the panel has no search box', () => {
  const html = read('index.html'), side = html.slice(html.indexOf('<aside id="side-left"'), html.indexOf('</aside>'));
  const rail = side.slice(side.indexOf('<nav class="side-rail"'), side.indexOf('</nav>'));
  const seats = [...rail.matchAll(/<button ([^>]*)>/g)].map(m => m[1]);
  assert.deepEqual(seats.map(a => a.match(/id="([^"]*)"/)[1]), ['nav-home', 'nav-works', 'nav-memory', 'tool-wheel', 'settings-button']);
  for (const a of seats) assert.match(a, /aria-label="[^"]+"/);
  assert.doesNotMatch(side, /<input/);
  assert.ok(html.indexOf('side-bar.js') < html.indexOf('"app.js"') && html.indexOf('water.css') < html.indexOf('side-bar.css'));
});
// 用户 2026-12-28：左栏「AI味太重了」；选的「甲 目录」不用宋体，也不用酒红和金
test('the left bar keeps to its own type and colours', () => {
  const css = read('side-bar.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /font-serif|--font-sans/);
  for (const w of css.matchAll(/font-weight: (\d+)|font: (\d+)/g)) assert.ok(['400', '500'].includes(w[1] || w[2]), w[0]);
});
