'use strict';
// three-pane.js: what is kept of the layout, and that 三框 never makes a second chat (the window itself is in three-pane-e2e.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { modeOf, share, SPLIT, WIDE, ROOMY } = require('../src/renderer/three-pane');

const read = name => fs.readFileSync(path.join(__dirname, '../src/renderer', name), 'utf8');

test('the first time it is 聚焦, and whatever else is stored counts as 聚焦', () => {
  assert.deepEqual([null, '', 'focus', 'four', 'three'].map(modeOf), ['focus', 'focus', 'focus', 'focus', 'three']);
  assert.deepEqual([WIDE, ROOMY], [1180, 1440]);
});

test('a share is kept inside its limits, and is the usual one when nothing sensible was stored', () => {
  assert.deepEqual([null, '', 'x', '0.5', .1, .9].map(v => share('row', v)), [.38, .38, .38, .5, .24, .62]);
  assert.deepEqual([undefined, 0, .333333, 1].map(v => share('col', v)), [.5, .3, .333, .7]);
  assert.deepEqual([SPLIT.row.usual, SPLIT.col.usual], [.38, .5]);
});

test('one chat, one set of panes: 三框 has places for them, not copies', () => {
  const html = read('index.html');
  for (const id of ['chat', 'project-hub', 'composer', 'input', 'ws-workflow', 'ws-artifacts', 'view-mode-switch']) assert.equal(html.split('id="' + id + '"').length, 2, id);
  assert.ok(html.indexOf('id="view-mode-switch"') < html.indexOf('id="load-open"'), 'left of 负载');
  assert.doesNotMatch(read('three-pane.js'), /cloneNode|innerHTML/);
});

test('the look of the 三框 chat stays on the desktop and under .is-three-pane', () => {
  const css = read('three-pane.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of css.split('}').map(r => r.split('{')[0].trim()).filter(r => /#chat|#project-hub|#composer/.test(r))) assert.match(rule, /is-three-pane/, rule);
  assert.doesNotMatch(css, /gradient/);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../src/phone.js'), 'utf8'), /three-pane/);
});
