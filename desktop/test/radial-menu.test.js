'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { hit, point, childrenAngles, INNER, OUTER, CENTER } = require('../src/renderer/radial-menu');
const at = (r, angle, count = 8, active = -1, length = 0) => hit(...point(r, angle), count, active, length);
test('eight directions are selectable and gaps are not actions', () => {
  for (let i = 0; i < 8; i++) {
    assert.deepEqual(at(100, i * 45), { kind: 'group', index: i });
    assert.deepEqual(at(100, i * 45 + 22.5), { kind: 'none' });
  }
  assert.deepEqual(hit(CENTER, CENTER, 8, 2, 3), { kind: 'center' });
  assert.deepEqual(at(INNER[1] + 4, 0, 8, 0, 3), { kind: 'none' });
  assert.deepEqual(at(OUTER[1] + 1, 0, 8, 0, 3), { kind: 'none' });
  assert.deepEqual(at(175, 0), { kind: 'none' });
});
test('submenu hit testing wraps through north and never picks a hidden action', () => {
  for (let group = 0; group < 8; group++) {
    for (let count = 1; count <= 3; count++) {
      const angles = childrenAngles(group, 8, count);
      angles.forEach((a, i) => assert.deepEqual(at(175, a, 8, group, count), { kind: 'action', index: i }));
      assert.deepEqual(at(175, angles[0] - 16, 8, group, count), { kind: 'none' });
    }
  }
});
test('entry is present on the desktop and retains the original search', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../src/renderer', file), 'utf8');
  const html = read('index.html'), app = read('app.js');
  assert.match(html, /id="radial-trigger".*aria-controls="radial-menu"/);
  assert.match(html, /<dialog id="radial-menu"/);
  assert.ok(html.indexOf('src="radial-menu.js"') < html.indexOf('src="app.js"'));
  assert.match(app, /window\.RadialMenu\.mount/);
  assert.match(app, /buildGroups: radialGroups/);
  assert.match(app, /event\.shiftKey && event\.key\.toLowerCase\(\) === 'k'/);
  assert.match(app, /!event\.shiftKey && event\.key\.toLowerCase\(\) === 'k'/);
});
