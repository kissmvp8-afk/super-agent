'use strict';
// 折页、工位条、控制室的记数：the parts of the 2026-12-22 pages that decide something, away from the window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', f), 'utf8');

test('the page loads the new pieces, and the controls come before what dresses them', () => {
  const html = read('index.html');
  for (const f of ['seal', 'fold-book', 'control-room']) { assert.ok(html.includes(f + '.css')); assert.ok(html.includes(f + '.js')); }
  assert.ok(html.includes('focus-chat.css'));
  assert.ok(!html.includes('home-sky.css') && !html.includes('home-sky.js'));
  assert.ok(html.indexOf('classic.css') < html.indexOf('controls.css') && html.indexOf('controls.css') < html.indexOf('control-room.css'));
});
test('every part named in the control room is on its page', () => {
  const html = read('index.html');
  const nav = html.slice(html.indexOf('class="cr-nav"'), html.indexOf('</nav>', html.indexOf('class="cr-nav"')));
  const parts = [...nav.matchAll(/data-to="([\w-]+)"/g)].map(m => m[1]);
  assert.ok(parts.length >= 6);
  for (const id of parts) assert.ok(html.includes('id="' + id + '"'), id);
  for (const gone of ['id="scrim"', 'id="permits-close"', 'id="phone-close"', 'id="helpers-close"']) assert.ok(!html.includes(gone), gone);
});
test('the 小区总管 and the phone draw an answer with the same files', () => {
  const phone = fs.readFileSync(path.join(__dirname, '..', 'src', 'mobile', 'index.html'), 'utf8');
  for (const f of ['answer-parts.js', 'answer-blocks.js', 'answer-view.js', 'answer-view.css']) { assert.ok(phone.includes(f)); assert.ok(read('index.html').includes(f)); }
});
test('a module stands where its work is, with the AI that does it', () => {
  const { place, words } = require('../src/renderer/work-lanes');
  const m = { dispatch: { write: { provider: 'claude' }, review: { provider: 'codex' } }, steps: [] };
  assert.deepEqual(place(m), { at: 0, kind: 'todo', who: null });
  assert.deepEqual(place({ ...m, working: true }, { kind: 'write', provider: 'claude' }), { at: 26, kind: 'working', who: 'claude' });
  assert.equal(place({ ...m, working: true }, { kind: 'review', provider: 'codex' }).who, 'codex');
  assert.equal(place({ ...m, done: true }).at, 100);
  assert.equal(words({ ...m, state: 'accepting' }), '等你验收');
  assert.equal(words({ ...m, waiting_for: ['接口', '页面'] }), '等「接口」等 2 块');
});
test('the folded page is plain: no gold ruling, no serif, no wide letters, no heavy shadow (UI-3)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/fold-book.css'), 'utf8');
  assert.doesNotMatch(css, /--gold|--font-serif|drop-shadow|--shadow-[23]|linear-gradient\([^)]*rgba/);
  assert.ok([...css.matchAll(/letter-spacing:\s*\.(\d+)em/g)].every(m => Number('.' + m[1]) <= .06));
});
