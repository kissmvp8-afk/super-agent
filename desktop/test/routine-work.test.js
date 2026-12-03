'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { schedule, words } = require('../src/renderer/routine-schedule');
const { Routines } = require('../src/routines');
const { PermitStore } = require('../src/permits');
const work = require('../src/routine-work');

const monday = (hour) => new Date(2026, 10, 30, hour).getTime();
const GOAL = '每周一早上9点检查依赖，有更新就升级并开 PR';

test('words that ask for work make a work routine; report routines stay as they were', () => {
  const s = schedule(GOAL);
  assert.equal(s.action, 'work');
  assert.equal(s.day, 1);
  assert.equal(s.time, '09:00');
  assert.match(words(s), /到点新建一条需求并开工/);
  assert.equal(schedule('每晚十点跑全量测试，挂了就修').action, 'work');
  assert.equal(schedule('每周五 9点 请 AI 分析新实验').action, undefined);
  assert.equal(schedule('有新论文就更新简报').action, undefined);
  assert.equal(schedule('每天看看项目', { action: 'work' }).action, 'work');
  assert.throws(() => schedule('每天看看项目', { action: 'run' }), /出报告还是开工/);
});

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routine-permits-'));
  let clock = 1_000_000;
  const permits = new PermitStore(path.join(dir, 'permits.json'), { now: () => clock });
  return { permits, tick: (ms) => (clock += ms) };
}

test('a routine approval covers only the requests its routine opened, and a new one replaces the old', () => {
  const { permits } = store();
  assert.throws(() => permits.grant('routine', '/p', 'r1'), /refused/);
  const first = permits.grantRoutine('/p', 'ops', work.taskKey(GOAL), GOAL);
  assert.equal(permits.covering('/p', 'r1'), null);
  permits.adopt(first.id, 'r1');
  assert.equal(permits.covering('/p', 'r1').id, first.id);
  assert.equal(permits.covering('/p', 'r2'), null);
  assert.equal(permits.covering('/other', 'r1'), null);
  assert.deepEqual(PermitStore.ledger(first), { scope: 'request' });
  const second = permits.grantRoutine('/p', 'ops', work.taskKey(GOAL), GOAL);
  assert.equal(permits.routineFor('/p', 'ops').id, second.id);
  assert.equal(permits.covering('/p', 'r1'), null);
  permits.revoke(second.id);
  assert.equal(permits.routineFor('/p', 'ops'), null);
  assert.throws(() => permits.adopt(second.id, 'r3'), /refused/);
  const reread = new PermitStore(permits.file);
  assert.equal(reread.data.permits.filter((p) => p.kind === 'routine').length, 2);
});

test('ledger scopes for the other kinds are unchanged', () => {
  const { permits } = store();
  assert.deepEqual(PermitStore.ledger(permits.grant('hours', '/p', 'r')), { scope: 'hours' });
  assert.deepEqual(PermitStore.ledger(permits.grant('request', '/p', 'r')), { scope: 'request' });
  assert.equal(PermitStore.ledger(permits.grant('project', '/p', 'r'), 1_000_000).scope, 'project');
});

function deps(over = {}) {
  const calls = [];
  const permit = { id: 'p1', task: work.taskKey(GOAL) };
  const outline = { latest: { outline: { questions: [], review: null } } };
  const d = {
    permit: () => permit,
    linked: () => true,
    lastRun: async () => ({ finished: true }),
    submit: async (text) => (calls.push(['submit', text]), { id: 'r' + calls.length }),
    draft: async (r) => calls.push(['draft', r]),
    outline: async () => outline,
    professional: () => false,
    adopt: (p, r) => calls.push(['adopt', p.id, r]),
    approve: async (r, p) => (calls.push(['approve', r, p.id]), { approved: true }),
    ...over,
  };
  return { d, calls, outline };
}

test('a run inside the approval opens, plans, adopts and starts one request', async () => {
  const { d, calls } = deps();
  const floor = { goal: GOAL, routine: { runs: [] } };
  const run = await work.startRun(d, floor, { findings: '- **lodash 有新版本**' });
  assert.deepEqual(run, { request: 'r1' });
  assert.deepEqual(calls.map((c) => c[0]), ['submit', 'adopt', 'draft', 'approve']);
  assert.match(calls[0][1], /例行任务：每周一/);
  assert.match(calls[0][1], /lodash 有新版本/);
  assert.match(calls[0][1], /开合并请求/);
});

test('outside the approval it stops with the reason and starts nothing', async () => {
  const floor = { goal: GOAL, routine: { runs: [] } };
  const reasons = [
    [{ permit: () => null }, /还没批准例行授权/],
    [{ permit: () => ({ id: 'p1', task: work.taskKey('别的话') }) }, /内容改过了/],
    [{ linked: () => false }, /GitHub/],
  ];
  for (const [over, why] of reasons) {
    const { d, calls } = deps(over);
    const run = await work.startRun(d, floor);
    assert.match(run.blocked, why);
    assert.deepEqual(calls, []);
  }
  const busy = deps({ lastRun: async () => ({ finished: false }) });
  const run = await work.startRun(busy.d, { goal: GOAL, routine: { runs: [{ at: 1, request: 'old' }] } });
  assert.match(run.blocked, /上次例行开的需求还没做完/);
  assert.deepEqual(busy.calls, []);
});

test('an outline that needs the person waits for them instead of starting', async () => {
  const floor = { goal: GOAL, routine: { runs: [] } };
  const asked = deps();
  asked.outline.latest.outline.questions = [{ text: '要不要升到大版本？', answer: null }, { text: '已答', answer: '好' }];
  let run = await work.startRun(asked.d, floor);
  assert.equal(run.request, 'r1');
  assert.match(run.blocked, /1 个问题要你拿主意.*大版本/);
  assert.ok(!asked.calls.some((c) => c[0] === 'approve'));
  const split = deps();
  split.outline.latest.outline.review = { items: [{ key: 'k', stance: 'disagree', reply: 'reject' }] };
  run = await work.startRun(split.d, floor);
  assert.match(run.blocked, /关键分歧/);
  const pro = deps({ professional: () => true });
  run = await work.startRun(pro.d, floor);
  assert.match(run.blocked, /专业模式/);
  const failing = deps({ draft: async () => { throw new Error('请先在“AI 助手”里连接至少一个 AI'); } });
  run = await work.startRun(failing.d, floor);
  assert.equal(run.request, 'r1');
  assert.match(run.blocked, /连接至少一个 AI/);
});

function opsFloor(goal = GOAL, extra = {}) {
  return { id: 'ops', goal, state: 'active', createdAt: monday(8), routine: { enabled: true, schedule: schedule(goal, extra) } };
}

test('the scheduler starts a work routine once per time slot and records the run', async () => {
  let clock = monday(8);
  const starts = [], alarms = [];
  const f = opsFloor();
  const ops = new Routines({
    store: { save() {} }, now: () => clock, changed() {}, notify: (_f, t, m) => alarms.push(t + '：' + m),
    read: () => { throw new Error('a plain work routine reads nothing'); },
    write: async () => { throw new Error('no report'); },
    work: async (_folder, floor, options) => (starts.push(options), { request: 'r' + starts.length }),
  });
  await ops.run('p', f);
  assert.equal(starts.length, 0);   // before Monday 9:00
  clock = monday(10);
  await Promise.all([ops.run('p', f), ops.run('p', f)]);
  await ops.run('p', f);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].findings, '');
  assert.equal(f.routine.status, 'started');
  assert.deepEqual(f.routine.runs.map((r) => r.request), ['r1']);
  assert.deepEqual(alarms, []);
  clock += 7 * 86400000;
  await ops.run('p', f);
  assert.equal(starts.length, 2);
});

test('a blocked run waits with the reason and tells the person; no work hook means no start', async () => {
  const alarms = [];
  const f = opsFloor();
  const ops = new Routines({
    store: { save() {} }, now: () => monday(10), changed() {}, notify: (_f, t, m) => alarms.push(t + '：' + m),
    read: () => ({}), write: async () => '',
    work: async () => ({ blocked: '还没批准例行授权' }),
  });
  await ops.run('p', f);
  assert.equal(f.routine.status, 'waiting');
  assert.equal(f.routine.error, '还没批准例行授权');
  assert.deepEqual(alarms, ['例行任务没有开工：还没批准例行授权']);
  const g = opsFloor();
  await new Routines({ store: { save() {} }, now: () => monday(10), changed() {}, notify() {}, read: () => ({}), write: async () => '' }).run('p', g);
  assert.equal(g.routine.status, 'waiting');
  assert.match(g.routine.error, /还不能按时开工/);
});

test('a work routine watching outside sources starts only when something new turned up', async () => {
  const goal = '每周一早上9点看依赖漏洞，有 CVE 就升级并开 PR';
  const f = opsFloor(goal);
  assert.equal(f.routine.schedule.source, 'external');
  assert.equal(f.routine.schedule.action, 'work');
  let clock = monday(10), findings = [];
  const starts = [];
  const ops = new Routines({
    store: { save() {} }, now: () => clock, changed() {}, notify() {}, write: async () => '',
    read: () => ({ ids: findings.map((x) => x.id), findings }),
    work: async (_folder, _floor, options) => (starts.push(options.findings), { request: 'r' }),
  });
  await ops.run('p', f);
  assert.equal(f.routine.status, 'skipped');
  assert.equal(starts.length, 0);
  findings = [{ id: 'vuln:npm:lodash:CVE-1', kind: 'security_vuln', actionable: true, title: '依赖安全漏洞预警：lodash (CVE-1)' }];
  clock += 7 * 86400000;
  await ops.run('p', f);
  assert.equal(starts.length, 1);
  assert.match(starts[0], /lodash/);
  assert.deepEqual(f.routine.known, ['vuln:npm:lodash:CVE-1']);
});
