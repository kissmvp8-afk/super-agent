'use strict';
// 蜂群分工（swarm-team.js）：/swarm 开的几路排成 协调者（听本层的）、执行者、检查者，电脑和手机共用。
const test = require('node:test');
const assert = require('node:assert/strict');
const { team } = require('../src/swarm-team');
const { swarmView } = require('../src/swarm-view');

test('no team when /swarm is off or the floor does things in order', () => {
  assert.equal(team(null), null);
  const sv = swarmView({ template: 'survey', swarm: 3 });
  assert.equal(sv.status, 'unsupported');
  assert.equal(team(sv), null);
  assert.equal(sv.team, undefined);
});

test('before work starts: the coordinator waits for the floor, N workers stand by, someone checks', () => {
  const sv = swarmView({ template: 'build', swarm: 3, view: null });
  const m = sv.team.members;
  assert.equal(m[0].role, 'coordinator');
  assert.match(m[0].task, /^听本层的：3 路/);
  assert.match(m[0].doing, /层开工后按 3 路分活/);
  assert.equal(m.filter(x => x.role === 'worker').length, 3);
  assert.ok(m.some(x => x.role === 'checker' && /另一家 AI 复核/.test(x.task)));
});

test('build: a module being written is a worker, a module being reviewed a checker, each with its AI', () => {
  const sv = swarmView({ template: 'build', swarm: 3, running: true, view: { stage: 'work', total: 4, done: 1 },
    workerSteps: [{ module: 0, name: '登录', kind: 'write', provider: 'codex' }, { module: 1, name: '导出', kind: 'review', provider: 'claude' }] });
  const m = sv.team.members;
  const w = m.find(x => x.task === '登录'), c = m.find(x => x.task === '导出');
  assert.equal(w.role, 'worker'); assert.equal(w.who, 'Codex'); assert.equal(w.name, '执行者 1');
  assert.equal(c.role, 'checker'); assert.equal(c.who, 'Claude'); assert.equal(c.name, '检查者 1');
  assert.match(m[0].doing, /分了 2 路，盯着进度/);
  assert.equal(m.filter(x => x.role === 'checker').length, 1, 'a reviewing lane is the checker: no extra standing one');
});

test('writing: drafting is the writer, 核稿 the other AI; the coordinator gathers the chapters for the floor', () => {
  const document = { status: 'running', paper: { index: 0, active: [0, 1], sections: [
    { title: '引言', author: 'claude' }, { title: '方法', body: '……', author: 'claude', reviewer: 'gemini' }, { title: '结论' }] } };
  const sv = swarmView({ template: 'writing', swarm: 3, document, running: true });
  const by = t => sv.team.members.find(x => x.task === t);
  assert.equal(by('引言').role, 'worker');
  assert.equal(by('方法').role, 'checker'); assert.equal(by('方法').who, 'Gemini');
  assert.match(sv.team.members[0].doing, /合成全文/);
});

test('research forks: a plan at 审改动 / 挑毛病 is being checked; when done the coordinator hands the chosen plan back', () => {
  const research = { status: 'running', roadmap: { thresholds: [] }, rounds: [{ n: 2, step: 'fork', fork: { children: [
    { title: '加大学习率', step: 'run', who: 'codex' }, { title: '换网络', step: 'review', who: 'claude' }] } }] };
  const sv = swarmView({ template: 'research', swarm: 2, research, running: true });
  const [a, b] = ['加大学习率', '换网络'].map(t => sv.team.members.find(x => x.task === t));
  assert.equal(a.role, 'worker'); assert.equal(a.doing, '训练中');
  assert.equal(b.role, 'checker'); assert.equal(b.doing, '审改动中');
  research.rounds[0].step = 'decided';
  Object.assign(research.rounds[0].fork.children[1], { done: true, chosen: true });
  Object.assign(research.rounds[0].fork.children[0], { done: true });
  const done = swarmView({ template: 'research', swarm: 2, research });
  assert.equal(done.team.members[0].state, 'done');
  assert.match(done.team.members[0].doing, /已收拢，交回本层：采用「换网络」/);
});

test('the coordinator says what the floor told it: only one step, and the project cap', () => {
  const sv = swarmView({ template: 'build', swarm: 4, maxParallel: 2, scope: 'modules', view: null });
  assert.match(sv.team.lead.says, /4 路 · 只并行「开发多模块」 · 受项目并行上限/);
  assert.equal(sv.team.members.filter(x => x.role === 'worker').length, 2);
});
