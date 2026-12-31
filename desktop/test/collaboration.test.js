'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildingBrief } = require('../src/neighborhood');
const { collaboration } = require('../src/collaboration');
const { task } = require('../src/renderer/collaboration');
const { reviewSwarm } = require('../src/review-swarm');

test('all parallel rooms have separate steps, including waiting for evidence and repeated providers', () => {
  const states = {
    a: { status: 'waiting', rounds: [], evidenceReview: { questions: ['private'] } },
    b: { status: 'running', roadmap: { train: 'private' }, confirmed: true, rounds: [{ n: 2, step: 'run', seedOnly: true,
      change: { by: 'app' }, review: { by: 'app' }, data: { splits: { status: 'overlap' } },
      method: { design: { hypotheses: [{ id: 'H1' }, { id: 'H2' }] } }, conclusion: { outcomes: [{ hypothesis: 'H2' }] } }] },
  };
  const options = { floors: [{ id: 'lab', state: 'active', template: 'research', requests: ['a', 'b'] }],
    views: Object.keys(states).map(id => ({ id, text: id, activity: id === 'a' ? [] :
      Array.from({ length: 7 }, (_, i) => ({ provider: 'codex', step: 'review', name: '核查 ' + i, prompt: 'private' })) })),
    officeExperts: () => [], research: id => states[id], running: id => id === 'b' };
  const floor = buildingBrief({ ...options, board: (f, raw, view) => collaboration(f, raw, view) }).floors[0];
  const [a, b] = floor.rooms.map(r => task(floor, r));
  assert.equal(a.state, 'pending');
  assert.equal(b.state, 'doing');
  assert.equal(b.calls.length, 7);
  assert.equal(new Set(b.calls.map(x => x.task)).size, 7);
  assert.match(b.steps[0].name, /换种子/);
  assert.equal(b.steps.some(x => x.name === '审改动'), false);
  assert.ok(b.data.checks.some(x => x.warn && /重叠/.test(x.detail)));
  assert.ok(b.data.checks.some(x => x.warn && x.name === '事前假设' && /1 \/ 2/.test(x.detail)));
  assert.doesNotMatch(JSON.stringify([a.data, b.data]), /private/);
  assert.equal(buildingBrief(options).floors[0].rooms[1].collaboration, undefined);
});

test('an order and the actual author of the completed step are visible without training commands or approval identifiers', () => {
  const f = { template: 'research', orders: { x: { request: 'r', by: { provider: 'claude' }, runner: { provider: 'codex' },
    steps: [{ action: '调整奖励', result: '奖励函数', done: true }] } } };
  const lab = { confirmed: true, roadmap: { train: 'private', compliance: { involvesHuman: true, ethics: { approvalNumber: 'private' } } },
    rounds: [{ n: 1, step: 'review', change: { by: 'codex', model: 'v2', effort: 'high', summary: '调整奖励' },
      critique: { by: 'claude', model: 'opus', effort: 'max' } }] };
  const data = collaboration(f, { id: 'r', research: lab, running: true }, {});
  assert.equal(data.plan.steps[0].output.model, 'v2');
  assert.equal(data.plan.steps[0].output.effort, 'high');
  assert.equal(data.stream.find(e => e.actor?.provider === 'codex' && e.actor.model === 'v2').actor.effort, 'high');
  assert.equal(data.work.find(w => w.label === '挑毛病').effort, 'max');
  assert.equal(data.order.planner, 'claude');
  assert.equal(data.order.steps[0].result, '奖励函数');
  assert.ok(data.checks.some(x => x.name === '伦理审批' && x.warn));
  assert.doesNotMatch(JSON.stringify(data), /private/);
});

test('lanes, review branches and stream actors carry effort from their own records', () => {
  const history = [
    { id: 'old', lane: 'module:0', provider: 'claude', model: 'opus', effort: 'low', status: 'returned' },
    { id: 'legacy', lane: 'main', provider: 'codex', model: 'gpt-6.3-astra', status: 'returned' },
  ];
  const modules = [
    { index: 0, name: '登录', writer: 'claude', state: 'done', write_run: { provider: 'claude', model: 'opus', effort: 'medium' } },
    { index: 1, name: '导出', writer: 'codex', state: 'reviewing' },
  ];
  const activity = [
    { provider: 'codex', model: 'gpt-6.3-astra', effort: 'high', step: 'write', module: 1, liveAction: '读文件' },
    { provider: 'claude', model: 'opus', effort: 'max', step: 'plan' },
  ];
  const view = { modules, activity };
  const build = collaboration({ template: 'build' }, { id: 'r', running: true, view }, view, null, null, 100, { history });
  const effort = (d, id) => d.lanes.find(l => l.id === id).effort;
  assert.equal(effort(build, 'module:0'), 'medium');
  assert.equal(effort(build, 'module:1'), 'high');
  assert.equal(effort(build, 'main'), 'max');
  assert.deepEqual(build.history, history);
  assert.equal(build.stream.find(e => e.id === 'hist:old').actor.effort, 'low');
  assert.equal(build.stream.find(e => e.lane === 'module:1').actor.effort, 'high');
  assert.equal(build.stream.find(e => e.lane === 'module:1').subtitle, '读文件');
  assert.equal(Object.hasOwn(build.stream.find(e => e.id === 'hist:legacy').actor, 'effort'), false);

  const branches = [{ name: '方法', provider: 'claude', model: 'opus', status: 'returned', effort: 'xhigh' },
    { name: '数据', provider: 'codex', model: 'gpt-6.3-astra-high', status: 'working' }];
  const paper = { index: 0, sections: [{ title: '方法', author: 'claude', effort: 'low' }, { title: '数据' }], mockReview: { status: 'running', swarm: { branches } } };
  const writing = collaboration({ template: 'writing' }, { id: 'p', document: { paper } }, {});
  assert.equal(effort(writing, 'chapter:0'), 'low');
  assert.equal(effort(writing, 'seat:0'), 'xhigh');
  assert.equal(writing.review.branches[0].effort, 'xhigh');
  assert.equal(writing.stream.find(e => e.id === 'review:seat:0').actor.effort, 'xhigh');
  for (const record of [writing.review.branches[1], writing.lanes.find(l => l.id === 'seat:1'), writing.stream.find(e => e.id === 'review:seat:1').actor]) {
    assert.equal(Object.hasOwn(record, 'effort'), false);
  }
});

test('each plan tried side by side carries its own step, change and number; six ways are all there; nothing private goes along', () => {
  const { forkState } = require('./pane-floors');
  const of = (research, x = {}) => collaboration({ template: 'research' }, { id: 'q', running: true, research, ...x }, {}).lanes;
  const [, ...ways] = of(forkState());
  const way = i => ways.find(l => l.id === 'fork:r2c' + i);
  assert.deepEqual(way(0).steps.map(s => s.state), ['done', 'doing', 'todo', 'todo', 'todo']);
  assert.equal(way(0).step, 'review');
  assert.equal(way(0).summary, '输入改到 960，批量减半');
  assert.equal(way(0).checker.provider, 'claude');
  assert.equal(Object.hasOwn(way(0), 'metric'), false, 'nothing measured, nothing said');
  assert.equal(way(1).metric, 'mAP 0.742');
  assert.equal(way(2).metric, 'mAP 0.761，全部达标');
  assert.equal(of(forkState({ over: true })).find(l => l.chosen).id, 'fork:r2c2');
  // held: a branch that is not running is not drawn as done or as going
  const held = of(forkState(), { running: false }).find(l => l.id === 'fork:r2c0');
  assert.equal(held.status, 'queued');
  assert.equal(held.steps.some(s => s.state === 'doing'), false);

  const six = forkState();
  six.rounds[0].fork.children = Array.from({ length: 6 }, (_, i) => ({ id: 'x' + i, title: '方案 ' + i, step: 'change', change: { summary: '写进 /Users/me/secret/lab' + i + '.py' } }));
  const lanes = of(six);
  assert.equal(lanes.length, 7);
  assert.doesNotMatch(JSON.stringify(lanes), /Users|secret/);
  const old = [{ lane: 'fork:r1c0', provider: 'claude', status: 'working' }];
  assert.equal(collaboration({ template: 'research' }, { id: 'q', running: true, research: forkState() }, {}, null, null, 1, { history: old }).lanes.find(l => l.id === 'fork:r1c0').past, true);
});

test('modules and chapters say how far each is and who checks it, from their own records', () => {
  const modules = [{ index: 0, name: '登录', state: 'done', writer: 'claude', wrote: '加了登录页', check_run: { provider: 'codex', model: 'sol', effort: 'high' }, checked: { outcome: 'ok' } },
    { index: 1, name: '导出', state: 'waiting', writer: 'codex' }, { index: 2, name: '统计', state: 'failed', log: [{ kind: 'write' }, { kind: 'review' }] }];
  const view = { modules, activity: [{ provider: 'codex', step: 'write', module: 1, liveAction: '跑命令' }] };
  const { lanes } = collaboration({ template: 'build' }, { id: 'r', running: true, view }, view);
  const lane = id => lanes.find(l => l.id === id), states = id => lane(id).steps.map(s => s.state);
  assert.deepEqual(states('module:0'), ['done', 'done', 'done']);
  assert.deepEqual(lane('module:0').checker, { provider: 'codex', model: 'sol', effort: 'high', verdict: '通过' });
  assert.equal(lane('module:0').summary, '加了登录页');
  assert.deepEqual(states('module:1'), ['doing', 'todo', 'todo']);
  assert.equal(lane('module:1').action, '跑命令');
  assert.equal(Object.hasOwn(lane('module:1'), 'checker'), false);
  assert.deepEqual(states('module:2'), ['done', 'failed', 'todo']);
});

test('reviewers work in parallel, queue on the same provider, retry independently, then hand off to the editor', async () => {
  const seen = [], busy = new Set(), tried = new Set();
  const seats = ['方法', '数据', '复现', '写作'].map(name => ({ name }));
  const swarm = reviewSwarm(seats, ['codex', 'claude'], () => seen.push(structuredClone(swarm.view)));
  const { answers } = await swarm.collect(async ({ name }, by) => {
    assert.equal(busy.has(by), false);
    busy.add(by);
    await new Promise(resolve => setImmediate(resolve));
    busy.delete(by);
    if (!tried.has(name) && ['方法', '数据'].includes(name)) { tried.add(name); throw Error('private'); }
    return { name, model: 'actual', comments: [], ...(name === '方法' ? { effort: 'high' } : {}) };
  });
  assert.deepEqual(answers.map(a => a.name), seats.map(s => s.name));
  assert.ok(seen.some(v => v.branches.filter(b => b.status === 'working').length === 2 && v.branches.some(b => b.status === 'queued')));
  assert.ok(seen.some(v => v.branches.filter(b => b.status === 'working' && b.previous).length === 2));
  assert.equal(swarm.view.branches[0].previous, 'codex');
  assert.equal(swarm.view.branches[0].provider, 'claude');
  assert.equal(swarm.view.branches[0].effort, 'high');
  assert.equal(Object.hasOwn(swarm.view.branches[1], 'effort'), false);
  assert.equal(swarm.view.editor.status, 'waiting');
  await swarm.edit('codex', async () => ({ comments: [{ text: 'private' }], model: 'actual' }));
  assert.equal(swarm.view.editor.count, 1);
  assert.doesNotMatch(JSON.stringify(seen), /private/);
});

test('a failed single-provider seat stays missing and does not fake a result', async () => {
  const swarm = reviewSwarm([{ name: '方法' }], ['codex'], () => {});
  const { answers } = await swarm.collect(async () => { throw Error('no report'); });
  assert.deepEqual(answers, []);
  assert.equal(swarm.view.branches[0].status, 'failed');
  assert.equal(task({}, { done: true, collaboration: { review: { status: 'running' } } }).state, 'doing');
});

test('the search figure follows the survey: waiting, checking, reading, judging, over; nothing runs once it stopped', () => {
  const team = [{ name: 'a', status: 'returned' }, { name: 'b', status: 'working' }], back = [team[0], { name: 'b', status: 'failed' }];
  const of = (field, more = {}) => collaboration({ template: 'survey', state: 'active' }, { id: 's', text: '调研', document: { template: 'survey', status: 'running', field, ...more } }, {});
  const at = (field, more) => { const { status, stage } = of(field, more).gather; return [status, stage]; };
  assert.deepEqual(at({ status: 'running', stage: 'find', searchTeam: team }), ['waiting', 'find']);
  assert.deepEqual(at({ status: 'running', stage: 'find', searchTeam: back }), ['working', 'find']);
  assert.deepEqual(at({ status: 'running', stage: 'read', searchTeam: team, read: 3, total: 12 }), ['working', 'read']);
  assert.deepEqual(at({ status: 'running', stage: 'judge', searchTeam: back }), ['working', 'judge']);
  assert.deepEqual(at({ status: 'asked', searchTeam: back }), ['wait', null]);
  assert.deepEqual(at({ status: 'done', searchTeam: back }), ['done', null]);
  assert.deepEqual(at({ status: 'failed', stage: 'judge', searchTeam: back }), ['failed', 'judge']);
  // stopped by you, or the app was closed in the middle: the branch that was out is not shown at work
  const stopped = of(undefined, { status: 'idle', fieldStopped: { status: 'running', stage: 'find', searchTeam: team } });
  assert.deepEqual([stopped.gather.status, stopped.search[1].status], ['cancelled', 'cancelled']);
  assert.equal(of({ status: 'running', stage: 'find', searchTeam: team }, { status: 'idle' }).search[1].status, 'cancelled');
  assert.equal(of({ status: 'running', stage: 'find' }).gather, undefined);
});
