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
    rounds: [{ n: 1, step: 'review', change: { by: 'codex', model: 'v2', summary: '调整奖励' } }] };
  const data = collaboration(f, { id: 'r', research: lab, running: true }, {});
  assert.equal(data.plan.steps[0].output.model, 'v2');
  assert.equal(data.order.planner, 'claude');
  assert.equal(data.order.steps[0].result, '奖励函数');
  assert.ok(data.checks.some(x => x.name === '伦理审批' && x.warn));
  assert.doesNotMatch(JSON.stringify(data), /private/);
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
    return { name, model: 'actual', comments: [] };
  });
  assert.deepEqual(answers.map(a => a.name), seats.map(s => s.name));
  assert.ok(seen.some(v => v.branches.filter(b => b.status === 'working').length === 2 && v.branches.some(b => b.status === 'queued')));
  assert.ok(seen.some(v => v.branches.filter(b => b.status === 'working' && b.previous).length === 2));
  assert.equal(swarm.view.branches[0].previous, 'codex');
  assert.equal(swarm.view.branches[0].provider, 'claude');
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
