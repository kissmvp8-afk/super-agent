'use strict';
// 手机只留白板和聊天（2026-12-18）：图文汇报的图块（district-blocks.js）数字要和那段话出自同一处、精确；手机拿不到路径；
// 白板的数据（renderer/board-feed.js）电脑和手机同一份；小区总管认准了项目就直接交给那个项目的总管，拿不准才给选项。
const test = require('node:test');
const assert = require('node:assert/strict');
const { districtBlocks, projectBlock, floorRow, cleanBlocks, needsBlock } = require('../src/district-blocks');
const { districtReport, projectId } = require('../src/attention');
const { briefAnswer } = require('../src/neighborhood');
const BoardFeed = require('../src/renderer/board-feed');
const { askAssistant } = require('../src/phone');

const step = (name, state, extra = {}) => ({ name, state, ...extra });
const floor = (id, level, name, template, steps, rooms = [], extra = {}) => ({ id, level, name, template, state: 'active', rooms, steps: { steps }, ...extra });
const brief = (floors, extra = {}) => {
  const rooms = floors.flatMap(f => f.rooms);
  return { goal: '做一个喝水提醒', total: rooms.length, done: rooms.filter(r => r.done).length, working: rooms.filter(r => r.running).length,
    waiting: rooms.filter(r => r.need).length, floors, ...extra };
};
const water = {
  folder: '/p/water', name: '喝水', brief: brief([
    floor('f1', 1, '开发层', 'build', [step('表单', 'done'), step('接口', 'doing', { run: { provider: 'claude', ai: 'Claude', model: 'opus', effort: 'high' } }), step('上线', 'todo')],
      [{ id: 'r1', text: '做表单', done: true }, { id: 'r2', text: '做接口', running: true }]),
    floor('f2', 2, '研究层', 'research', [step('第 1 轮', 'done'), step('选方向', 'wait')], [{ id: 'r3', text: '找最佳提醒时间', need: { words: '等你选方向' } }]),
  ]),
};
const notes = {
  folder: '/p/notes', name: '笔记', brief: brief([floor('f9', 1, '开发层', 'build', [step('整理', 'done')], [{ id: 'n1', text: '整理', done: true }])]),
};

test('a project card counts what its brief counts, and one floor asked counts only that floor', () => {
  const card = projectBlock({ ...water, id: 'w' }, { waiting: 1, spent: 3.456 });
  assert.equal(card.type, 'project');
  assert.deepEqual([card.done, card.total, card.working, card.waiting, card.spent], [1, 3, 1, 1, 3.46]);
  assert.deepEqual(card.floors.map(f => [f.name, f.tone, f.steps.join(',')]), [['开发层', 'doing', 'done,doing,todo'], ['研究层', 'wait', 'done,wait']]);
  assert.deepEqual(card.floors[0].who, { ai: 'Claude', model: 'opus', effort: 'high' });
  assert.equal(card.floors[1].now, '选方向');
  const one = projectBlock({ ...water, id: 'w' }, { floors: [water.brief.floors[1]] });
  assert.deepEqual([one.done, one.total, one.working, one.waiting, one.floors.length], [0, 1, 0, 1, 1]);
  assert.equal(floorRow({ id: 'x', name: '空', steps: null }).steps.length, 0);
});

test('the district report draws the same numbers it says, busy projects first', () => {
  const projects = [notes, water];
  const wid = projectId(water.folder);
  const state = { budget: { spent: 12.5 } };
  const spentFor = id => (id === wid ? 10 : 0);
  // the board's own entries: one request on water waits for the person
  const report = districtReport(projects, state, spentFor);
  const entries = report.links.filter(l => l.request);
  const stats = report.blocks.find(b => b.type === 'stats');
  const value = k => stats.items.find(i => i.key === k).value;
  assert.equal(value('projects'), 2);
  assert.equal(value('done'), 2);
  assert.equal(stats.items.find(i => i.key === 'done').of, 4);
  assert.equal(value('working'), 1);
  assert.equal(value('waiting'), entries.length);
  assert.equal(stats.items.find(i => i.key === 'spent'), undefined, 'the spend chart carries the month\'s total');
  assert.match(report.reply, /2 个项目，4 条需求里已交付 2 条/);
  assert.match(report.reply, /12\.50/);
  const cards = report.blocks.filter(b => b.type === 'project');
  assert.deepEqual(cards.map(c => c.name), ['喝水', '笔记']);   // 等你的、在做的排前
  assert.equal(cards[0].id, wid);
  const spend = report.blocks.find(b => b.type === 'spend');
  assert.deepEqual(spend.items, [{ project: wid, name: '喝水', value: 10 }]);
  assert.equal(spend.total, 12.5);
  // one project named: no district totals, only its card
  const named = districtReport(projects, state, spentFor, wid);
  assert.deepEqual(named.blocks.map(b => b.type).filter(t => t !== 'needs'), ['project']);
});

test('a brief answer carries a card per project with the project id, and one for what waits', () => {
  const out = briefAnswer([water, notes], false, '各个项目怎么样了');
  const cards = out.blocks.filter(b => b.type === 'project');
  assert.deepEqual(cards.map(c => c.id), [projectId(water.folder), projectId(notes.folder)]);
  const needs = out.blocks.find(b => b.type === 'needs');
  assert.equal(needs.items.length, 1);
  assert.equal(needs.items[0].floorName, '2 楼 · 研究层');
  assert.match(needs.items[0].label, /等你选方向/);
  assert.equal(needsBlock([]), null);
});

test('only the drawn fields reach the phone: no folders, no strange states, bounded lengths', () => {
  const dirty = [
    { type: 'project', id: 'w', name: 'x'.repeat(100), folder: '/secret/path', done: 2, total: 1, working: -1, waiting: 'a',
      floors: [{ id: 'f', level: 1, name: '开发层', tone: 'weird', steps: ['done', 'evil'], folder: '/x', who: { ai: 'Claude', path: '/y' } }] },
    { type: 'needs', items: [{ project: 'w', name: '喝水', label: '看一下', folder: '/z' }] },
    { type: 'script', html: '<img onerror=1>' },
    null,
  ];
  const clean = cleanBlocks(dirty);
  assert.equal(clean.length, 2);
  assert.doesNotMatch(JSON.stringify(clean), /secret|\/x|\/y|\/z|script/);
  assert.equal(Array.from(clean[0].name).length, 40);
  assert.equal(clean[0].floors[0].tone, 'todo');
  assert.deepEqual(clean[0].floors[0].steps, ['done', 'todo']);
  assert.equal(clean[0].working, 0);
  assert.deepEqual(cleanBlocks('nope'), []);
});

test('the board is fed the same floors on the computer and the phone', () => {
  const f = floor('f1', 1, '开发层', 'build', [step('表单', 'done'), step('接口', 'doing')], [{ id: 'r', need: { words: '看' } }], {
    tickets: [{ id: 't1', from: 'f1', to: 'f2', status: 'asked', kind: 'data', text: '要数据' }, { id: 't2', from: 'f1', to: 'f2', status: 'done' }],
  });
  const [live] = BoardFeed.live([f]);
  assert.equal(live.tone, 'ask');
  assert.equal(live.words, '等你');
  assert.deepEqual(live.steps.steps.map(s => s.name), ['表单', '接口']);
  assert.deepEqual(live.handoffs.map(h => h.id), ['t1']);
  assert.equal(BoardFeed.tone({ state: 'done' }), 'done');
  assert.equal(BoardFeed.steps({ steps: { steps: [] } }), null);
});

// the 小区总管's AI recognised one existing project: straight to that project's 总管, which puts it on a floor
const actions = (answer, sent) => ({
  listProjects: async () => [{ folder: water.folder, name: water.name }, { folder: notes.folder, name: notes.name }],
  appState: async () => ({}),
  folderFor: async id => [water, notes].find(p => projectId(p.folder) === id)?.folder,
  guideIdea: async () => answer,
  sendCoordinator: async (text, folder) => { sent.push({ text, folder }); return { created: { id: 'r9', text, stage: 'pending' }, floorName: '1 楼 · 开发层' }; },
});

test('a change for a project the assistant is sure about goes straight to that project\'s 总管, and says to whom', async () => {
  const sent = [];
  const wid = projectId(water.folder);
  const out = await askAssistant(actions({ reply: '这是喝水项目的事', choices: [{ project: wid, name: '喝水' }] }, sent), { text: '喝水那个表单的按钮改得不对，换回原来的蓝色' });
  assert.deepEqual(sent, [{ text: '喝水那个表单的按钮改得不对，换回原来的蓝色', folder: water.folder }]);
  assert.deepEqual(out.forwarded, { project: wid, name: '喝水', floorName: '1 楼 · 开发层', auto: true });
  assert.match(out.reply, /已交给它的总管，放在「1 楼 · 开发层」去做/);
  assert.equal(out.choices.length, 0);
});

test('not sure, or asked for a new project: the choices stay and nothing is sent', async () => {
  const sent = [];
  const two = [{ project: projectId(water.folder), name: '喝水' }, { project: projectId(notes.folder), name: '笔记' }];
  const both = await askAssistant(actions({ reply: '是哪个项目的？', choices: two }, sent), { text: '按钮颜色改一下' });
  assert.equal(both.choices.length, 2);
  assert.equal(both.forwarded, undefined);
  const fresh = await askAssistant(actions({ reply: '要放进喝水吗？', choices: two.slice(0, 1) }, sent), { text: '我想另开一个新项目做提醒' });
  assert.equal(fresh.choices.length, 1);
  const seeded = await askAssistant(actions({ reply: '听起来是新想法', seed: { name: 'x', core: 'y' }, choices: two.slice(0, 1) }, sent), { text: '做个提醒' });
  assert.ok(seeded.seed);
  assert.equal(sent.length, 0);
});

// 2026-12-18: the live 「正在做什么」 line to one phone had the same method name as the push notification sender, so the later one won
// and the phone never heard what its 总管 was doing (and push got junk). Each has its own name now.
test('the doing line to one phone is not shadowed by the push sender', () => {
  const { PhoneLink } = require('../src/phone');
  const writes = [];
  const link = Object.create(PhoneLink.prototype);
  link.streams = new Set([{ phone: 'p1' }, { phone: 'p2' }]);
  link._safeWrite = (s, line) => writes.push([s.phone, line]);
  link._toPhone('p1', { kind: 'doing', words: '正在汇总各栋楼的进度' });
  assert.deepEqual(writes, [['p1', 'data: {"kind":"doing","words":"正在汇总各栋楼的进度"}\n\n']]);
  assert.notEqual(PhoneLink.prototype._toPhone, PhoneLink.prototype._tell);
});
