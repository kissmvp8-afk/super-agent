'use strict';
// The phone's chat room (src/mobile/phone-room.js) and what the computer sends it (phone.js roomView): pure parts only.
const test = require('node:test');
const assert = require('node:assert/strict');
const PR = require('../src/mobile/phone-room.js');
const Room = require('../src/renderer/room.js');
const Stage = require('../src/renderer/stage.js');
const { roomView } = require('../src/phone.js');

const floors = [
  { id: 'f1', level: 1, name: '开发层', template: 'build', state: 'active', rooms: [{ id: 'r1', text: '做登录', running: true }],
    chat: [{ id: 'c1', role: 'user', text: '进度？', at: 10 }, { id: 'c2', role: 'floor', text: '做到一半', at: 20, who: 'Claude' }] },
  { id: 'f2', level: 2, name: '研究层', template: 'research', state: 'active', rooms: [{ id: 'q1', text: '比较两种方法', need: { kind: 'choose', words: '等你选' } }],
    tickets: [{ id: 't1', from: 'f1', to: 'f2', text: '请帮忙跑一组对照', needsUser: true, at: 30 }, { id: 't2', from: 'f1', to: 'f2', text: '补一张表', at: 40 },
      { id: 't3', from: 'f2', to: 'f1', text: '不是递给这一层的', at: 50 }] },
  { id: 'f3', level: 3, name: '写作层', template: 'writing', state: 'shell', rooms: [] },
];

test('the @ on the phone is the computer\'s own: Room.parse is the one implementation', () => {
  assert.deepEqual(Room.parse('@2F研究层 再跑一轮', floors), { floor: 'f2', text: '再跑一轮', mention: '@2F研究层' });
  assert.equal(Room.parse('@研究层的人 你好', floors).floor, null);
  assert.equal(Room.address('@2F研究层 再跑一轮', floors[0], floors), '@1F开发层 再跑一轮');
  assert.equal(Room.address('@2F研究层 再跑一轮', null, floors), '再跑一轮');
});

test('floorTone: waiting on you, stuck, working, shell, done', () => {
  assert.equal(PR.floorTone(floors[0]), 'work');
  assert.equal(PR.floorTone(floors[1]), 'ask');
  assert.equal(PR.floorTone(floors[2]), 'shell');
  assert.equal(PR.floorTone({ rooms: [{ need: { kind: 'failed' } }] }), 'stuck');
  assert.equal(PR.floorTone({ state: 'done', rooms: [] }), 'done');
  assert.equal(PR.floorTone(null), 'idle');
  assert.equal(PR.floorTone({ rooms: 'oops' }), 'idle');
});

test('roomFloors: top floor first, bad records left out, capped', () => {
  assert.deepEqual(PR.roomFloors(floors).map(f => f.id), ['f3', 'f2', 'f1']);
  assert.deepEqual(PR.roomFloors([null, { id: '../x', name: 'a' }, { id: 'ok', name: '' }, { id: 'v', name: 'v', virtual: true }, 7]), []);
  assert.deepEqual(PR.roomFloors('nope'), []);
  const many = Array.from({ length: 40 }, (_, i) => ({ id: 'f' + i, name: 'n' + i, level: i }));
  assert.equal(PR.roomFloors(many).length, 16);
});

test('sceneFocus: the @ floor, else the ones waiting, else the ones working', () => {
  assert.deepEqual(PR.sceneFocus(floors, 'f1').focus.map(f => f.id), ['f1']);
  assert.equal(PR.sceneFocus(floors, null).why, 'wait');
  assert.deepEqual(PR.sceneFocus(floors, 'gone').focus.map(f => f.id), ['f2']);
  assert.equal(PR.sceneFocus([floors[0]], null).why, 'work');
  assert.equal(PR.sceneFocus([], null).why, 'none');
});

test('floorEntries: each floor\'s words, the 递单 that reached it (a card when it waits on you), 幕后 lines', () => {
  const backstage = [{ id: 'b1', floor: 'f2', at: 60, title: '两条线互相提醒', lines: [{ who: 'A', text: 'x' }] }, { id: 'b2', floor: 'nowhere', at: 1 }];
  const e = PR.floorEntries(floors, backstage);
  const keys = e.map(x => x.key).sort();
  // t3 is in 研究层's list but went to 开发层: it shows once, from the floor it went to (whose own list has it), never twice
  assert.deepEqual(keys, ['bs:b1', 'fc:f1:c1', 'fc:f1:c2', 'handoff:t2', 'ticket:t1'].sort());
  assert.ok(e.find(x => x.key === 'ticket:t1').ticket);
  assert.deepEqual(PR.floorEntries(null, null), []);
  assert.deepEqual(PR.floorEntries([{ id: 'x', name: 'x', chat: [null, { id: 'a' }, { text: 'no id' }] }], 'bad'), []);
});

test('entryHtml / readerHtml escape what floors and AIs wrote', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const f = { id: 'f1', level: 1, name: evil, template: 'build' };
  const said = PR.entryHtml({ key: 'fc:f1:c', floor: f, said: { id: 'c', role: 'floor', text: evil, at: 5 } });
  assert.ok(!said.includes('<img'));
  const bs = { key: 'bs:1', floor: f, backstage: { id: '1', title: evil, lines: [{ who: evil, to: '', text: evil }] } };
  assert.ok(!PR.entryHtml(bs).includes('<img'));
  assert.ok(!PR.readerHtml(bs, [f]).includes('<img'));
  assert.ok(!PR.facesHtml([f], 'f1').includes('<img'));
  assert.ok(!PR.sceneHtml([{ ...f, rooms: [{ id: 'r', text: evil, words: evil }] }], 'f1').includes('<img'));
  // a run of the same floor folds under its first face
  assert.match(PR.entryHtml({ key: 'k', floor: f, said: { id: 'c', role: 'floor', text: 'hi' } }, { cont: true }), /m-msg cont/);
});

test('facesHtml: the 总管 and every floor, the @ one pressed', () => {
  const html = PR.facesHtml(floors, 'f2');
  assert.equal((html.match(/data-face=/g) || []).length, 4);
  assert.match(html, /data-face="f2" aria-pressed="true"/);
  assert.match(html, /data-face="" aria-pressed="false"/);
  assert.match(PR.facesHtml(floors, null), /data-face="" aria-pressed="true"/);
});

test('stageKind: by the project\'s type; nothing to draw, no card', () => {
  assert.equal(PR.stageKind(floors, []).kind, 'lab');
  assert.deepEqual(PR.stageKind(floors, []).requests, ['q1']);
  const writing = [{ id: 'w', name: '写作层', template: 'writing', state: 'active', rooms: [{ id: 'd1', done: true }, { id: 'd2' }] }];
  assert.deepEqual(PR.stageKind(writing, []), { kind: 'paper', floor: writing[0], requests: ['d2'] });
  const build = [{ id: 'b', name: '开发层', template: 'build', rooms: [{ id: 'r1' }] }];
  assert.equal(PR.stageKind(build, [{ id: 'r1', total: 3, stage: 'working' }]).kind, 'build');
  assert.equal(PR.stageKind(build, [{ id: 'r1', total: 0 }]), null, 'a request not split into modules yet');
  assert.equal(PR.stageKind([], []), null);
  assert.equal(PR.stageKind(null, 'x'), null);
  const lots = [{ id: 'l', name: 'l', template: 'research', rooms: Array.from({ length: 9 }, (_, i) => ({ id: 'q' + i })) }];
  assert.equal(PR.stageKind(lots, []).requests.length, 3, 'at most three lines are read');
});

test('labView feeds Stage.labLine the phone\'s experiment card', () => {
  const card = { goal: '比较', status: 'waiting', kind: 'choose',
    charts: { thresholds: [{ key: 'reward', label: '平均奖励', op: '>=', target: 8, unit: '分' }],
      rounds: [{ n: 1, verdict: [{ key: 'reward', value: 4 }] }, { n: 2, verdict: [{ key: 'reward', value: 9 }] }] } };
  const line = Stage.labLine(PR.labView(card, 'q1'), '方法 A');
  assert.deepEqual(line.points.map(p => [p.value, p.pass]), [[4, false], [9, true]]);
  assert.equal(line.ask.kind, 'choose');
  assert.equal(PR.labView(null, 'q1'), null);
  assert.equal(Stage.labLine(PR.labView({ charts: null }, 'q'), '').points.length, 0);
  const long = { charts: { thresholds: card.charts.thresholds, rounds: Array.from({ length: 100 }, (_, i) => ({ n: i, verdict: [{ key: 'reward', value: i }] })) } };
  assert.equal(Stage.labLine(PR.labView(long, 'q'), '').points.length, 24);
});

test('scenePeek: one line of how the floors stand', () => {
  assert.equal(PR.scenePeek(floors, null), '现场 · 1 层等你，1 层在干活');
  assert.equal(PR.scenePeek(floors, 'f1'), '现场 · 开发层 在干活');
  assert.equal(PR.scenePeek([], null), '现场');
});

test('roomView (phone.js): floors and 幕后 capped, cut, and only well-formed records', () => {
  const big = 'x'.repeat(5000);
  const raw = [
    { id: 'f1', name: '开发层', level: 1, chat: [...Array.from({ length: 50 }, (_, i) => ({ id: 'm' + i, role: 'ai', text: big, at: i })), { id: 'bad' }, null],
      tickets: [{ id: 't1', from: 'f2', to: 'f1', text: big, needsUser: true, needsDetail: true, order: { secret: 1 } }, { id: 't2', from: 'f1', to: 'f1', self: true, text: 'self' }, { id: 't3', from: 'f1', to: 'f2', text: 'out' }] },
    { id: 'f2', name: '研究层' }, null, { name: 'no id' },
  ];
  const v = roomView(raw, [{ id: 'b', floor: 'f1', title: big, lines: Array.from({ length: 30 }, () => ({ who: 'a', text: big })) }, { id: 'x', floor: 'elsewhere' }, 'junk']);
  assert.deepEqual(v.floors.map(f => f.id), ['f1', 'f2']);
  assert.equal(v.floors[0].chat.length, 30);
  assert.equal(v.floors[0].chat[0].text.length, 2000);
  assert.equal(v.floors[0].chat[0].role, 'floor');
  assert.deepEqual(v.floors[0].tickets.map(t => t.id), ['t1'], 'only 递单 to this floor, never one a floor sent itself');
  assert.equal(v.floors[0].tickets[0].order, undefined, 'nothing beyond what the room shows');
  assert.equal(v.floors[0].tickets[0].text.length, 1000);
  assert.equal(v.backstage.length, 1);
  assert.equal(v.backstage[0].lines.length, 12);
  assert.equal(v.backstage[0].lines[0].text.length, 600);
  assert.deepEqual(roomView(null, null), { floors: [], backstage: [] });
  assert.equal(roomView(Array.from({ length: 30 }, (_, i) => ({ id: 'f' + i, name: 'n' })), []).floors.length, 16);
});
