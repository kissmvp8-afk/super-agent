'use strict';
// 「新消息」线（renderer/new-line.js）：线画在上次看过之后的第一条上面，看过后下次打开就没有。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { marks, SETTLE } = require('../src/renderer/new-line');

const T = 1.8e12;
const said = (...ats) => ats.map(n => ({ at: T + n }));
function book(kept = {}) {
  const box = { kept };
  return Object.assign(marks({ get: () => box.kept, set: next => { box.kept = next; } }), { box });
}
const here = { focused: true, atEnd: true }, away = { focused: false, atEnd: true };

test('the first time a conversation is seen nothing in it is new', () => {
  const b = book();
  assert.equal(b.plan('p', said(1, 2, 3), { ...away, now: T + 9 }).index, -1);
  assert.equal(b.plan('p', said(1, 2, 3, 20), { ...away, now: T + 21 }).index, 3);
});

test('opening puts the line above the first unread; read to the end, the next opening has none', () => {
  const b = book({ p: T + 2 });
  b.open('p', T + 100);
  const got = b.plan('p', said(1, 2, 3, 4), { ...here, now: T + 100 });
  assert.equal(got.index, 2);
  b.seen('p', got.latest);
  assert.equal(b.plan('p', said(1, 2, 3, 4), { ...here, now: T + 200 }).index, 2, 'it stays while they are here');
  b.open('p', T + 300);
  assert.equal(b.plan('p', said(1, 2, 3, 4), { ...here, now: T + 300 }).index, -1);
});

test('left before the end, the line is still there next time', () => {
  const b = book({ p: T + 2 });
  b.open('p', T); b.plan('p', said(1, 2, 3, 4), { focused: true, atEnd: false, now: T });
  b.open('p', T + 50);
  assert.equal(b.plan('p', said(1, 2, 3, 4, 5), { ...here, now: T + 50 }).index, 2);
});

test('what is read in just after opening is still new, even when the older part was already seen', () => {
  const b = book({ p: T + 2 });
  b.open('p', T + 100);
  b.seen('p', b.plan('p', said(1, 2), { ...here, now: T + 100 }).latest);
  b.seen('p', b.plan('p', said(1, 2, 3), { ...here, now: T + 100 + SETTLE / 2 }).latest);
  assert.equal(b.plan('p', said(1, 2, 3), { ...here, now: T + 200 }).index, 2);
});

test('what arrives in front of them gets no line; while away or reading further up it does', () => {
  const at = SETTLE + 1000;
  for (const [how, index] of [[here, -1], [away, 2], [{ focused: true, atEnd: false }, 2]]) {
    const b = book({ p: T + 2 });
    b.open('p', T); b.plan('p', said(1, 2), { ...here, now: T });
    assert.equal(b.plan('p', said(1, 2, at), { ...how, now: T + at }).index, index, JSON.stringify(how));
  }
});

test('their own words and the backstage never start a line, and conversations do not mix', () => {
  const b = book({ p: T + 2, q: T + 9 });
  const items = [...said(1, 2), { at: T + 3, mine: true }, { at: T + 4, quiet: true }];
  assert.equal(b.plan('p', items, { ...away, now: T }).index, -1);
  assert.equal(b.plan('p', [...items, { at: T + 5 }], { ...away, now: T }).index, 4);
  assert.equal(b.plan('q', said(1, 2, 5), { ...away, now: T }).index, -1);
});

test('the home page, the project room and the phone all use it, and the phone is served the file', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  for (const page of ['renderer/index.html', 'mobile/index.html']) assert.match(read(page), /new-line\.js/);
  assert.match(read('phone.js'), /'\.\.\/renderer\/new-line\.js'/);
  for (const file of ['renderer/app.js', 'renderer/project-hub-view.js'])
    assert.equal(read(file).match(/NewLine\.make\(/g).length, 1, file);
  assert.equal(read('mobile/app.js').match(/NewLine\.make\(/g).length, 1);
});
