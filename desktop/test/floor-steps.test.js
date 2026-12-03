'use strict';
// A floor's step checklist (floor-steps.js) and talking to a floor directly (floor-talk.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorSteps } = require('../src/floor-steps');
const floorTalk = require('../src/floor-talk');
const { COORD_START, COORD_END } = require('../src/coordinator');

const states = s => s.steps.map(x => x.state);

test('research: roadmap drafted and waiting for you, then a round step by step', () => {
  const room = (research, more = {}) => ({ id: 'r1', text: '缩短刹车距离', research, ...more });
  let s = floorSteps({ template: 'research', rooms: [room({ roadmap: null, confirmed: false, rounds: [], status: 'running' }, { running: true })] });
  assert.equal(s.request, 'r1');
  assert.deepEqual(states(s).slice(0, 2), ['doing', 'todo']);
  s = floorSteps({ template: 'research', rooms: [room({ roadmap: {}, confirmed: false, rounds: [], status: 'waiting', ask: { kind: 'roadmap' } })] });
  assert.deepEqual(states(s).slice(0, 3), ['done', 'wait', 'todo']);
  s = floorSteps({ template: 'research', rooms: [room({ roadmap: {}, confirmed: true, status: 'running', rounds: [{ n: 2, step: 'run', title: '加大刹车奖励' }] }, { running: true })] });
  assert.match(s.title, /第 2 轮/);
  assert.deepEqual(states(s), ['done', 'done', 'doing', 'todo', 'todo', 'todo']);
  s = floorSteps({ template: 'research', rooms: [room({ roadmap: {}, confirmed: true, status: 'waiting', ask: { kind: 'paid' }, rounds: [{ n: 1, step: 'run' }] })] });
  assert.equal(s.steps[2].state, 'wait');
  assert.match(s.steps[2].name, /批准花费/);
  s = floorSteps({ template: 'research', rooms: [room({ roadmap: {}, confirmed: true, status: 'waiting', ask: { kind: 'stuck' }, rounds: [{ n: 1, step: 'stuck', stuckAt: 'review' }] })] });
  assert.deepEqual(states(s).slice(0, 3), ['done', 'stuck', 'todo']);
  s = floorSteps({ template: 'research', rooms: [room({ roadmap: {}, confirmed: true, status: 'done', rounds: [{ n: 3, step: 'decided' }] }, { done: true })] });
  assert.ok(states(s).every(x => x === 'done'));
});

test('survey and writing: draft, review, hand over; a paper goes chapter by chapter', () => {
  const doc = (template, document, running = false) => floorSteps({ template, rooms: [{ id: 'd1', text: '调研', document, running }] });
  assert.deepEqual(states(doc('survey', { step: 'review', status: 'running', drafts: 1 }, true)), ['done', 'doing', 'todo']);
  assert.equal(doc('survey', { step: 'review', status: 'running' }).steps[1].name, '独立复核');
  const second = doc('writing', { step: 'draft', status: 'running', drafts: 1 }, true);
  assert.match(second.steps[0].name, /第 2 稿/);
  assert.deepEqual(states(doc('survey', { step: 'draft', status: 'waiting', error: '格式不完整' })), ['stuck', 'todo', 'todo']);
  assert.ok(states(doc('writing', { step: 'publish', status: 'done' })).every(x => x === 'done'));
  const paper = doc('writing', { status: 'waiting', paper: { index: 1, sections: [{ title: '引言', body: 'x' }, { title: '方法', body: 'y', proof: { decision: 'REVIEW' } }, { title: '实验' }] } });
  assert.deepEqual(paper.steps.map(x => x.name).slice(0, 2), ['写「引言」', '写「方法」（等你核对几句）']);
  assert.deepEqual(states(paper), ['done', 'wait', 'todo', 'todo']);
});

test('build: outline, your OK, modules, checking, into the project', () => {
  const build = (view, more = {}) => floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '做个记账工具', view, ...more }] });
  assert.deepEqual(states(build({ stage: 'planning' }, { running: true })), ['doing', 'todo', 'todo', 'todo', 'todo']);
  assert.deepEqual(states(build({ stage: 'outline', need: { kind: 'outline' } }, { need: { kind: 'outline' } })), ['done', 'wait', 'todo', 'todo', 'todo']);
  const working = build({ stage: 'working', done: 1, total: 3 }, { running: true });
  assert.equal(working.steps[2].name, '写代码 · 1 / 3 个模块');
  assert.equal(working.steps[2].state, 'doing');
  assert.equal(build({ stage: 'working', done: 1, total: 3, need: { kind: 'failed' } }).steps[2].state, 'stuck');
  assert.equal(build({ stage: 'merge', words: '在 GitHub 上等你合并' }).steps[4].name, '合并进 GitHub');
  assert.ok(states(build({ stage: 'applied' }, { done: true })).every(x => x === 'done'));
});

test('the floor is on the request that waits for you, else the running one, else the newest unfinished', () => {
  const rooms = [
    { id: 'a', text: '旧的', view: { stage: 'applied' }, done: true },
    { id: 'b', text: '在跑', view: { stage: 'working', done: 0, total: 2 }, running: true },
    { id: 'c', text: '新的', view: { stage: 'planning' } },
  ];
  assert.equal(floorSteps({ template: 'build', rooms }).request, 'b');
  rooms[2].need = { kind: 'outline' };
  assert.equal(floorSteps({ template: 'build', rooms }).request, 'c');
  assert.equal(floorSteps({ template: 'build', rooms: [] }), null);
  assert.equal(floorSteps({ template: 'ops', routine: { status: 'checking' } }).steps[1].state, 'doing');
});

test('one sentence over the plan: what comes first, what it is on, what waits for you', () => {
  const build = (view, more = {}) => floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '做个记账工具', view, ...more }] });
  assert.equal(build({ stage: 'planning' }).lead, '还没开始：先写大纲，再你确认大纲。');
  assert.equal(build({ stage: 'planning' }, { running: true }).lead, '正在写大纲，接下来你确认大纲。');
  assert.equal(build({ stage: 'outline' }).lead, '等你处理「你确认大纲」，之后接着写代码。');
  assert.equal(build({ stage: 'working', done: 1, total: 3, need: { kind: 'failed' } }).lead, '「写代码」卡住了，需要你看一下。');
  assert.equal(build({ stage: 'applied' }).lead, '全部做完了。');
  // the whole plan is there from the start
  assert.equal(build({ stage: 'planning' }).steps.length, 5);
});

test('timings and plan changes: only what the computer saw happen', () => {
  const key = '/p\nf-test-' + Math.random();
  const doc = (document, now, running = true) => floorSteps({ template: 'writing', key, now, rooms: [{ id: 'w1', text: '写', document, running }] });
  const t0 = 1_000_000;
  let s = doc({ step: 'draft', status: 'running' }, t0);
  assert.equal(s.steps[0].since, undefined, 'first sight: when it began is unknown, not guessed');
  assert.equal(s.changed, undefined);
  s = doc({ step: 'review', status: 'running' }, t0 + 60000);
  assert.equal(s.steps[0].took, undefined, 'its start was never seen');
  assert.equal(s.steps[1].since, t0 + 60000);
  s = doc({ step: 'publish', status: 'running' }, t0 + 5 * 60000);
  assert.equal(s.steps[1].took, 4 * 60000);
  assert.equal(s.steps[2].since, t0 + 5 * 60000);
  // a paper: the plan gains chapters; the new lines say so for a while
  const paper = { status: 'running', paper: { index: 0, sections: [{ title: '引言' }, { title: '方法' }] } };
  s = doc(paper, t0 + 6 * 60000);
  assert.ok(s.changed);
  assert.ok(s.steps.filter(x => x.fresh).length >= 2);
  s = doc(paper, t0 + 30 * 60000);
  assert.equal(s.changed, undefined, 'after a quarter of an hour a new step is just a step');
  assert.ok(s.steps.every(x => !x.fresh));
  // without a key nothing is remembered
  assert.equal(floorSteps({ template: 'writing', rooms: [{ id: 'w1', text: '写', document: { step: 'review', status: 'running' }, running: true }] }).steps[1].since, undefined);
});

test('talking to a floor: only this floor in the prompt, answers kept to its open requests', () => {
  const floor = { id: 'f1', name: '研究层', level: 2, goal: '刹车距离小于 0.5 米', chat: [{ role: 'user', text: '上一句' }] };
  const view = { rooms: [{ id: 'r1', text: '缩短刹车', words: '第 1 轮 · 跑训练' }], steps: floorSteps({ template: 'research', rooms: [{ id: 'r1', text: '缩短刹车', research: { roadmap: {}, confirmed: true, status: 'running', rounds: [{ n: 1, step: 'run' }] }, running: true }] }) };
  const prompt = floorTalk.floorPrompt({ projectName: 'tita', floor, view, open: [{ id: 'r1', text: '缩短刹车' }], userMessage: '到哪了？' });
  assert.match(prompt, /研究层/);
  assert.match(prompt, /跑训练（在做）/);
  assert.match(prompt, /用户：上一句/);
  assert.doesNotMatch(prompt, /项目总管（Coordinator/);
  const out = json => COORD_START + '\n' + JSON.stringify(json) + '\n' + COORD_END;
  assert.equal(floorTalk.parseFloorOutput(out({ action: 'route_existing', reply: '好', target_request_id: 'other' }), [{ id: 'r1' }]).action, 'answer');
  assert.equal(floorTalk.parseFloorOutput(out({ action: 'route_existing', reply: '好', target_request_id: 'r1' }), [{ id: 'r1' }]).action, 'route_existing');
  const proposed = floorTalk.parseFloorOutput(out({ action: 'propose', reply: '拆成两步', suggestions: [{ text: '先做 A' }, { text: '再做 B' }] }), []);
  assert.deepEqual([proposed.action, proposed.requestText], ['create_request', '先做 A']);
  assert.equal(floorTalk.leadKind('survey'), 'research');
  assert.equal(floorTalk.leadKind('writing'), 'plan');
  assert.match(floorTalk.plainStatus(view), /跑训练/);
});
