'use strict';
// 停住了马上在聊天里说一声 (halt-notes.js), and the one word every place uses for how a floor stands (floor-steps.js standing).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HaltNotes, saidHalt } = require('../src/halt-notes');
const HaltLine = require('../src/renderer/halt-line');
const BoardFeed = require('../src/renderer/board-feed');
const { buildingBrief } = require('../src/neighborhood');
const { RoomLog } = require('../src/room-log');

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-halt-'));
function room(file = path.join(dir(), 'halt.json')) {
  const w = { t: 1e12, log: [], toasts: [], file };
  w.notes = new HaltNotes({ file, now: () => w.t, name: id => ({ claude: 'Claude', codex: 'ChatGPT' }[id] || id), toast: x => w.toasts.push(x),
    put: (folder, request, text, halt) => { w.log.push({ id: 'm' + w.log.length, folder, request, text, halt }); return w.log.at(-1).id; },
    change: (_f, id, patch) => Object.assign(w.log.find(m => m.id === id), patch) });
  return w;
}
const RUN = { activity: { folder: '/p', request: 'r1', step: 'draft', name: '比较方案' }, stage: 'draft' };
const REPORT = '<<<DOCUMENT_JSON\n{}\nDOCUMENT_JSON>>>';
const rec = more => ({ type: 'document', folder: '/p', request: 'r1', module: null, tries: 0, tried: [], at: null, running: false, ...more });

test('an AI saying its own work has stopped is told from one that writes about something else stopping', () => {
  for (const said of ['已暂停，等你说恢复。', '好的，当前调研已暂停，等待用户明确通知后再恢复。', '**已暂停**。需要继续时告诉我。', '调研仍处于暂停状态。\n等你说「恢复」再继续。', 'I have paused the survey.'])
    assert.ok(saidHalt(said), said);
  for (const said of ['', '该数据集 2019 年起已暂停更新，因此不能用作对照。', '这个项目的维护者说服务已停止。', REPORT, '已暂停。\n' + REPORT, '没有找到合适的方案，需要更多资料。'])
    assert.equal(saidHalt(said), '', said);
});

test('an AI that stops itself is told at once, and the same line says who took over and that it goes on', () => {
  const w = room();
  w.notes.began('claude', RUN);
  w.notes.ran('claude', RUN, '已暂停，等你说恢复。');
  assert.equal(w.log.length, 1);
  assert.equal(w.toasts.length, 1);
  assert.match(w.log[0].text, /「比较方案」停住了：Claude 自己停下了，说「已暂停，等你说恢复」/);
  w.notes.began('codex', RUN);
  assert.match(w.log[0].text, /已换 ChatGPT 接着做，不用你动手/);
  w.notes.ran('codex', RUN, REPORT);
  assert.equal(w.log[0].halt.state, 'on');
  w.t += 5 * 60e3;
  w.notes.ran('claude', RUN, '已暂停，等你说恢复。');   // again a few minutes later: the same line, counted
  assert.equal(w.log.length, 1);
  assert.equal(w.log[0].halt.n, 2);
  assert.equal(w.toasts.length, 1);
  w.t += 60 * 60e3;
  w.notes.ran('codex', RUN, REPORT); w.notes.settle('r1', 'on');
  w.t += 60 * 60e3;
  w.notes.ran('claude', RUN, '已暂停，等你说恢复。');   // much later: news
  assert.equal(w.log.length, 2);
});

test('a chat run, a second opinion and an ordinary answer say nothing', () => {
  const w = room();
  w.notes.ran('claude', { folder: '/p', purpose: '层内对话' }, '已暂停。');
  w.notes.ran('claude', { ...RUN, stage: 'critique' }, '已暂停。');
  w.notes.ran('claude', RUN, REPORT);
  assert.equal(w.log.length, 0);
});

test('a failed step is one line from the stop through each try to the end; one that needs the person says so', () => {
  const w = room(), how = { quiet: true, step: '比较方案', head: '没有收到完整报告' };
  w.notes.trouble(rec({ mend: true, at: w.t + 1500 }), how);
  assert.match(w.log[0].text, /「比较方案」没做成：没有收到完整报告。AI 在找原因/);
  w.notes.trouble(rec({ mend: true, running: true, diagnosing: true }), how);
  w.notes.trouble(rec({ running: true, tried: ['照报错改'] }), how);
  assert.equal(w.log[0].halt.state, 'again');
  w.notes.trouble(rec({ tried: ['照报错改', '换一家来做'], needs: true }), { ...how, quiet: false });
  assert.match(w.log[0].text, /要你在卡片上点一下/);
  w.notes.trouble(rec(), { gone: true, held: false });
  assert.match(w.log[0].text, /^「比较方案」接上了/);
  assert.equal(w.log.length, 1);
});

test('what needs the person from the start is left to its own card; stopped by the person is said so', () => {
  const w = room();
  w.notes.trouble(rec(), { quiet: false, step: '比较方案', head: '要登录' });
  assert.equal(w.log.length, 0);
  w.notes.trouble(rec({ at: w.t + 60e3 }), { quiet: true, step: '比较方案', head: '网断了' });
  w.notes.trouble(rec(), { gone: true, held: true });
  assert.equal(w.log[0].halt.state, 'stopped');
});

test('a halt no other AI could take over keeps its reason while the app tries again', () => {
  const w = room();
  w.notes.ran('claude', RUN, '已暂停，等你说恢复。');
  w.notes.trouble(rec({ mend: true, at: w.t + 1500 }), { quiet: true, step: '比较方案', head: 'Claude 没有交回完整报告' });
  assert.equal(w.log.length, 1);
  assert.match(w.log[0].text, /Claude 自己停下了，说「已暂停/);
});

test('after a restart a line nobody took up again no longer says it is being tried', () => {
  const a = room();
  a.notes.trouble(rec({ running: true }), { quiet: true, step: '比较方案', head: '网断了' });
  a.notes.trouble(rec({ request: 'r2', at: a.t + 6e5 }), { quiet: true, step: '写稿', head: '网断了' });
  const b = room(a.file);
  b.log = a.log;
  b.notes.start(key => key === 'r2');
  assert.deepEqual(a.log.map(m => m.halt.state), ['past', 'retry']);
});

test('the chat keeps the line where it was and only its state changes', () => {
  const log = new RoomLog(dir());
  log.append('/p', { id: 'm1', role: 'floor', from: 'floor:f-1', to: 'floor:f-1', at: 5, text: 'a', halt: { state: 'retry', step: '比较方案', why: 'x' } });
  log.update('/p', 'm1', { text: 'b', halt: { state: 'on', step: '比较方案', why: 'x' } });
  const m = log.find('/p', 'm1');
  assert.deepEqual([m.at, m.text, m.halt.state], [5, 'b', 'on']);
});

test('every state has its words', () => {
  for (const state of HaltLine.STATES) assert.ok(HaltLine.words({ state, step: '写稿', why: '网断了' }).say.includes('「写稿」'), state);
});

test('a survey being tried again, stopped, or not begun reads the same on the left panel, the board and the steps', () => {
  const brief = (doc, trouble = null, held = false) => buildingBrief({ goal: '', running: () => false, research: () => null, document: () => doc, heldOf: () => held, troubleOf: () => trouble,
    floors: [{ id: 'f-1', level: 1, name: '调研层', template: 'survey', state: 'active', ready: true, requests: ['r1'] }], views: [{ id: 'r1', text: '调研' }] });
  const word = b => BoardFeed.word(b.floors[0]);
  const failed = { request: 'r1', template: 'survey', status: 'waiting', step: 'draft', error: '没有收到完整报告', field: { status: 'done', read: 3 } };
  const quiet = { quiet: true, mending: true, head: '没有收到完整报告' };
  const b = brief(failed, quiet);
  assert.equal(word(b), '自己在重试');
  assert.equal(b.retrying, 1);
  assert.equal(b.floors[0].rooms[0].retrying, true);
  assert.equal(b.floors[0].steps.steps.map(BoardFeed.stepWord).filter(x => x === '重试中').length, 1);
  assert.equal(word(brief(failed, { ...quiet, quiet: false })), '等你');
  assert.equal(word(brief({ ...failed, status: 'running', error: null })), '在做');
  assert.equal(word(brief({ ...failed, status: 'idle', error: null }, null, true)), '已暂停');
  assert.equal(word(brief({ ...failed, status: 'idle', error: null })), '停着');
  assert.equal(word(brief(null)), '还没开始');
});

test('waiting for something to be looked up asks nothing of the person; a stop without a reason says which button to press', () => {
  const { cardFor } = require('../src/pending-cards');
  const brief = doc => buildingBrief({ goal: '', running: () => false, research: () => null, document: () => doc,
    floors: [{ id: 'f-1', level: 1, name: '调研层', template: 'survey', state: 'active', ready: true, requests: ['r1'] }], views: [{ id: 'r1', text: '调研' }] });
  const doc = { request: 'r1', template: 'survey', status: 'waiting', step: 'draft', error: null, field: { status: 'done', read: 3 } };
  const b = brief({ ...doc, waitingForTicket: true }), room = b.floors[0].rooms[0];
  assert.equal(room.need, null);
  assert.equal(b.waiting, 0);
  assert.equal(b.fetching, 1);
  assert.equal(BoardFeed.word(b.floors[0]), '在等资料');
  assert.match(b.floors[0].steps.lead, /拿到就接着/);
  assert.equal(b.floors[0].steps.steps.some(s => ['wait', 'stuck'].includes(s.state)), false);
  const need = brief(doc).floors[0].rooms[0].need;
  assert.equal(need.go, '继续这一步');
  const card = cardFor({ id: 'x', kind: need.kind, label: need.words, text: need.text, go: need.go, request: 'r1', floorName: '1 楼 · 调研层' }, { text: '很长的需求' });
  assert.match(card.question, /继续这一步/);
  assert.match(card.why, /不用准备别的/);
});

// 2026-12-25 the user, over a card of seven dashed circles and 0 / 7: 「这里UI怎么突然失败了？」 The roadmap had been drafted and was
// waiting for two papers to be looked up; the floor read that as not begun, so the answer drew a bare list in place of the task's card.
test('a research floor waiting for papers before its roadmap stands is at work on step one, with its own card', () => {
  const state = more => ({ request: 'e1', folder: '/p', goal: '判断疲劳', status: 'waiting', ask: null, roadmap: null, confirmed: false, rounds: [], createdAt: 1e12, updatedAt: 1e12,
    evidenceReview: { step: 'roadmap', questions: [{ text: '公开的闭眼数据集许可能不能用于训练' }] }, ...more });
  const brief = (s, held = false) => buildingBrief({ goal: '', running: () => false, document: () => null, research: () => s, heldOf: () => held,
    floors: [{ id: 'f-2', level: 2, name: '研究层', template: 'research', state: 'active', ready: true, requests: ['e1'] }], views: [{ id: 'e1', text: '判断疲劳' }] });
  const b = brief(state()), room = b.floors[0].rooms[0], step = b.floors[0].steps.steps[0];
  assert.deepEqual([room.fetching, room.need, b.fetching], [true, null, 1]);
  assert.match(room.words, /在等要用的资料/);
  assert.equal(BoardFeed.word(b.floors[0]), '在等资料');
  assert.match(b.floors[0].steps.lead, /拿到就接着定路线图/);
  assert.equal(step.state, 'doing');
  assert.deepEqual([room.run.state, room.run.words, room.run.lanes.length, room.run.lanes[0].state], ['run', '等资料', 7, 'busy']);
  assert.match(room.run.lanes[0].steps[0].text, /在等补查的资料/);
  assert.match(room.run.lanes[0].steps[0].more, /闭眼数据集/);
  // in the middle of a round it is the step that asked
  const round = brief(state({ roadmap: { thresholds: [] }, confirmed: true, rounds: [{ n: 1, step: 'analyze' }], evidenceReview: { step: 'analyze', questions: [] } }));
  assert.deepEqual(round.floors[0].steps.steps.filter(s => s.state === 'doing').map(s => s.name), ['写结论']);
  // told to stop, or cut off, before the roadmap was there: still its card, and it can go on
  assert.equal(brief(state(), true).floors[0].rooms[0].run.state, 'stopped');
  assert.equal(brief(state({ status: 'stopped', evidenceReview: null })).floors[0].rooms[0].run.state, 'stopped');
  // stuck asks for you as before; nothing recorded yet is nothing begun
  assert.equal(brief(state({ ask: { kind: 'stuck', words: '没查到' } })).floors[0].rooms[0].fetching, undefined);
  assert.equal(brief(null).floors[0].rooms[0].run, undefined);
  const RunCard = require('../src/renderer/run-card');
  assert.equal(RunCard.plan('进展', [{ name: '定路线图', state: 'wait' }], '还没开始').words, '还没开始');
  assert.equal(RunCard.plan('安排', [{ name: '备料', state: 'wait' }]).words, '0 / 1');
});
