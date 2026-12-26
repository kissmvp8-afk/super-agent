'use strict';
// 对话分界（renderer/talk-break.js）：第一句上面一条线，隔 30 分钟以上再开口又一条；时间写成 7:36 / 昨天 7:36 / 12月1日 7:36。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { walker, label, timeOf, BREAK_GAP } = require('../src/renderer/talk-break');

const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();

test('a line above the first thing said and after every long pause, none in between', () => {
  const t0 = at(2026, 12, 3, 7, 36);
  const said = [t0, t0 + 60e3, t0 + 29 * 60e3, t0 + 29 * 60e3 + BREAK_GAP, t0 + 29 * 60e3 + BREAK_GAP + 5e3]
    .map((t, i) => ({ id: 'x' + i, at: t }));
  const opens = walker();
  assert.deepEqual(said.map(m => opens(m)), [t0, 0, 0, said[3].at, 0]);
});

test('messages without a time neither get a line nor start a new conversation', () => {
  const t0 = at(2026, 12, 3, 9, 0);
  const opens = walker();
  assert.deepEqual([{ id: 'a', at: t0 }, { id: 'ticket' }, { id: 'b', at: t0 + 1000 }].map(m => opens(m)), [t0, 0, 0]);
});

test('the home page\'s older messages carry their time in the id', () => {
  const t = at(2026, 12, 2, 22, 5);
  assert.equal(timeOf({ id: 'm' + t.toString(36) }), t);
  assert.equal(timeOf({ id: 'a' + t.toString(36) }), t);
  assert.equal(timeOf({ id: 'resume-' + t }), t);
  assert.equal(timeOf({ id: 'c-0a1b2c3d4e5f' }), 0);   // a random id is not a time
  assert.equal(timeOf({ id: 'x', at: Math.round(t / 1000) }), Math.round(t / 1000) * 1000);   // seconds are read as seconds
});

test('the time reads like the Claude app: today only the clock', () => {
  const now = at(2026, 12, 3, 10, 22);
  assert.equal(label(at(2026, 12, 3, 7, 36), now), '7:36');
  assert.equal(label(at(2026, 12, 3, 0, 5), now), '0:05');
  assert.equal(label(at(2026, 12, 2, 23, 50), now), '昨天 23:50');
  assert.equal(label(at(2026, 11, 28, 8, 0), now), '11月28日 8:00');
  assert.equal(label(at(2025, 12, 1, 8, 0), now), '2025年12月1日 8:00');
});

test('every conversation on the computer and the phone draws the line, and the phone is served the file', () => {
  const src = path.join(__dirname, '..', 'src');
  const read = f => fs.readFileSync(path.join(src, f), 'utf8');
  for (const page of ['renderer/index.html', 'mobile/index.html']) {
    assert.match(read(page), /talk-break\.js/);
    assert.match(read(page), /talk-break\.css/);
  }
  assert.match(read('phone.js'), /'\.\.\/renderer\/talk-break\.js', '\.\.\/renderer\/talk-break\.css'/);
  const app = read('renderer/app.js') + read('renderer/project-hub-view.js'), phone = read('mobile/app.js');
  assert.equal((app.match(/TalkBreak\.walker\(\)/g) || []).length, 2);     // 小区总管, the project's one chat room (总管 and floors, 2026-12-11)
  assert.equal((phone.match(/TalkBreak\.walker\(\)/g) || []).length, 1);   // 小区总管 (2026-12-18: the phone keeps only this chat and the board)
});
