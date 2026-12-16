'use strict';
// 第八次 CartPole 实测（蜂群模式，2026-12-15）发现的界面对不上：研究层卡片只提多种子复现、写作层「写摘要」打勾却还在等前章、
// 开写后再发 /swarm 却显示几路待命、额度消耗各处起算点不同。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { swarmView } = require('../src/swarm-view');
const { floorSteps } = require('../src/floor-steps');

test('research swarm card names both: plans side by side and seeds side by side', () => {
  const idle = swarmView({ template: 'research', swarm: 3, research: { status: 'running', confirmed: true, rounds: [{ n: 0, step: 'decided' }] } });
  assert.match(idle.scope, /多方案分叉/);
  assert.match(idle.scope, /多种子复现/);
  assert.match(idle.summary, /候选方案时同时试/);
  const before = swarmView({ template: 'research', swarm: 3, research: null });
  assert.match(before.scope, /多方案分叉/);
  const forking = swarmView({ template: 'research', swarm: 3, machine: { kind: 'local', slots: [{ id: 'default' }, { id: 'cpu-2' }] },
    research: { status: 'running', rounds: [{ n: 3, step: 'fork', fork: { children: [{ title: '甲' }, { title: '乙' }, { title: '丙' }] } }] } });
  assert.equal(forking.scope, '多方案分叉');
  assert.match(forking.capReason, /2 个槽位/);
});

const paper = (extra = {}) => ({
  status: 'waiting',
  paper: {
    index: 3,
    sections: [
      { title: '摘要' },
      { title: '引言', reviewer: 'codex', proofIdentity: 'a', body: 'x' },
      { title: '方法', reviewer: 'codex', proofIdentity: 'b', body: 'x' },
      { title: '实验', body: 'x', proof: { decision: 'REVIEW' } },
      { title: '结论' },
    ],
    ...extra,
  },
});

test('a summary chapter that waits for the others is not ticked when a later chapter stops', () => {
  const out = floorSteps({ template: 'writing', rooms: [{ id: 'w', text: '写论文', document: paper(), running: false }] });
  const state = Object.fromEntries(out.steps.map(s => [s.name.replace(/（.*/, ''), s.state]));
  assert.equal(state['写「摘要」'], 'todo', JSON.stringify(out.steps));
  assert.equal(state['写「引言」'], 'done');
  assert.equal(state['写「方法」'], 'done');
  assert.equal(state['写「实验」'], 'wait');
  const sv = swarmView({ template: 'writing', swarm: 3, document: paper() });
  assert.equal(sv.lanes[0].detail, '等前章汇总', 'the card and the steps agree');
});

test('a /swarm sent after writing began shows the pass under way, not lanes standing by', () => {
  const doc = { status: 'running', paper: { index: 0, active: [0], parallel: 1, sections: [{ title: '引言' }, { title: '方法' }, { title: '摘要' }] } };
  const sv = swarmView({ template: 'writing', swarm: 3, document: doc, running: true });
  assert.equal(sv.limit, 1);
  assert.match(sv.summary, /^1 \/ 1 路写作中/);
  assert.match(sv.capReason, /下一轮开写起生效/);
  const fresh = swarmView({ template: 'writing', swarm: 3, document: { ...doc, paper: { ...doc.paper, parallel: 3, active: [0, 1] } }, running: true });
  assert.equal(fresh.limit, 3);
  assert.equal(fresh.capReason, null);
  const stale = swarmView({ template: 'writing', swarm: 3, document: { ...doc, status: 'waiting' }, running: false });
  assert.equal(stale.limit, 3, 'a pass that is not running says nothing about the next one');
});

test('a swarm\'s cost counts from when /swarm was first turned on; sending /swarm again does not restart it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-since-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { SwarmStore } = require('../src/swarm');
  const { Usage } = require('../src/usage');
  const store = new SwarmStore(path.join(dir, 'swarm.json'));
  store.set('rq', 3, 1000);
  store.set('rq', 4, 5000);
  assert.equal(store.get('rq'), 4);
  assert.equal(store.since('rq'), 1000);
  assert.equal(new SwarmStore(path.join(dir, 'swarm.json')).since('rq'), 1000, 'survives a restart');
  let now = 500;
  const usage = new Usage(path.join(dir, 'usage.json'), { now: () => now });
  usage.record('claude', null, 'plan', 10, true, null, { request: 'rq' });
  now = 2000;
  usage.record('claude', null, 'plan', 10, true, null, { request: 'rq' });
  usage.record('codex', null, 'plan', 10, true, null, { request: 'rq-r3c0' });
  assert.equal(usage.forRequest('rq').runs, 3);
  assert.equal(usage.forRequest('rq', store.since('rq')).runs, 2, 'only since /swarm, branches included');
});
