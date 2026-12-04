'use strict';
// 待你处理一有就发 (card-push.js): each new entry is sent once, as its own card, the moment it shows up; nothing old floods in.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const push = require('../src/card-push');
const { districtView } = require('../src/attention');
const { ProjectStore } = require('../src/project-store');

const view = items => districtView([{ folder: '/p', name: 'p', items, brief: { floors: [] } }], { planningNow: [] }).items;
const outline = id => ({ id, text: '需求 ' + id, outline: { versions: 1, approved: false } });
const accepting = id => ({ id, text: '需求 ' + id, work: { finished: false }, waitingModules: [{ index: 0, name: '图表', state: 'accepting' }] });

test('the first look at a project only remembers what is there: no pile of old cards', () => {
  const items = [outline('r1'), accepting('r2')];
  const first = push.fresh(view(items), items, null, 1000);
  assert.deepEqual(first.cards, []);
  assert.equal(Object.keys(first.record.ids).length, 2);
});

test('each new entry is sent as soon as it shows up, once, in the order of the board', () => {
  let items = [outline('r1')];
  let { record } = push.fresh(view(items), items, null, 1000);
  items = [outline('r1'), accepting('r2'), outline('r3')];
  const next = push.fresh(view(items), items, record, 2000);
  assert.deepEqual(next.cards.map(c => c.request).sort(), ['r2', 'r3']);
  for (const c of next.cards) assert.ok(c.options.length && c.question);
  // nothing changed: nothing sent, and the record is the same (no write)
  const again = push.fresh(view(items), items, next.record, 3000);
  assert.deepEqual(again.cards, []);
  assert.deepEqual(again.record, next.record);
});

test('an entry that left for a moment is not sent again; one that comes back much later is new', () => {
  const items = [outline('r1')];
  const { record } = push.fresh(view([]), [], null, 0);
  const sent = push.fresh(view(items), items, record, 1000);
  assert.equal(sent.cards.length, 1);
  const gone = push.fresh([], [], sent.record, 2000);         // answered, or could not be read for a moment
  assert.equal(Object.values(gone.record.ids)[0], 2000);
  const back = push.fresh(view(items), items, gone.record, 2000 + push.FORGET_MS - 1);
  assert.deepEqual(back.cards, []);
  const goneLong = push.fresh([], [], gone.record, 2000 + push.FORGET_MS);
  assert.deepEqual(goneLong.record.ids, {});
  assert.equal(push.fresh(view(items), items, goneLong.record, 2000 + push.FORGET_MS + 1).cards.length, 1);
});

test('the words above a card name the thing and the recommendation (the phone shows only words)', () => {
  const items = [outline('r1')];
  const { record } = push.fresh([], [], null, 0);
  const [card] = push.fresh(view(items), items, record, 1).cards;
  assert.equal(push.textFor(card), '新来一件事等你处理：大纲写好了，要不要开工？（推荐：去看大纲并开工）');
  assert.match(push.textFor({ ...card, recommended: null }), /（这件要你判断）$/);
});

test('the project store keeps what was sent across restarts, and a bad record is dropped', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'card-push-'));
  const file = path.join(dir, 'projects.json');
  const store = new ProjectStore(file);
  assert.equal(store.cardsPushed('/p'), null);
  store.setCardsPushed('/p', { ids: { a: 0, b: 5 } });
  assert.deepEqual(new ProjectStore(file).cardsPushed('/p'), { ids: { a: 0, b: 5 } });
  assert.equal(push.cleanRecord({ ids: 'x' }), null);
  assert.deepEqual(push.cleanRecord({ ids: { a: 'no', b: 1 } }), { ids: { b: 1 } });
  fs.rmSync(dir, { recursive: true, force: true });
});
