'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const { schedule, dueSlot, researchRows, compare, Routines } = require('../src/routines');
const friday = (hour) => new Date(2026, 10, 27, hour).getTime();
const floor = { id: 'ops', goal: '每周五 9点 请 AI 分析新实验', state: 'active', createdAt: friday(8) };
const row = (n, value) => ({
  n,
  step: 'decided',
  verdict: [{ key: 'distance', label: '刹车距离', value, target: 0.5, unit: 'm', op: '<=' }],
  data: { metrics: { distance: value } },
});

test('local schedule, unchanged precheck and single flight; only a measurable regression notifies', async () => {
  let clock = friday(8),
    calls = 0;
  const alarms = [],
    rounds = [row(1, 0.5)];
  const f = { ...floor, routine: { enabled: true, schedule: schedule(floor.goal) } };
  const store = { data: { projects: { p: { floors: [f] } } }, save() {} };
  const deps = {
    store,
    now: () => clock,
    changed() {},
    notify: (_f, _t, msg) => alarms.push(msg),
    read: () => ({
      rows: researchRows({ floors: [{ template: 'research', requests: ['r'] }] }, () => ({ goal: '刹车', rounds })),
    }),
    write: async () => {
      calls++;
      return '简报';
    },
  };
  const ops = new Routines(deps);
  await ops.run('p', f);
  assert.equal(calls, 0);
  clock = friday(10);
  await Promise.all([ops.run('p', f), ops.run('p', f)]);
  assert.equal(calls, 1);
  assert.match(f.routine.reports[0].body, /刹车距离/);
  assert.deepEqual(alarms, []);
  rounds.push({ n: 2, step: 'stuck' }, row(3, 0.503));
  await ops.run('p', f, true);
  assert.equal(calls, 2);
  assert.deepEqual(alarms, []);
  rounds.push(row(4, 0.66));
  clock += 7 * 86400000;
  await ops.run('p', f);
  assert.equal(calls, 3);
  assert.match(alarms[0], /0\.503 变为 0\.66/);
  const restored = new Routines(deps);
  await restored.run('p', f, true);
  assert.equal(calls, 3);
  assert.equal(f.routine.status, 'skipped');
  assert.equal(alarms.length, 1);
  f.routine.enabled = false;
  rounds.push(row(5, 0.9));
  await restored.run('p', f, true);
  assert.equal(calls, 3);
});
test('a blocked call keeps the last good checkpoint; an explicit retry can finish', async () => {
  const f = { ...floor, routine: { enabled: true, schedule: schedule(floor.goal) } };
  const store = { save() {} };
  let fail = true,
    calls = 0;
  const ops = new Routines({
    store,
    read: () => ({ rows: [{ request: 'a', room: 'A', n: 1, metrics: [{ key: 'x', op: '<=', target: 2, value: 1 }] }] }),
    write: async () => {
      calls++;
      if (fail) throw Error('等月度预算确认');
      return '已整理';
    },
    notify() {},
    changed() {},
    now: () => friday(10),
  });
  await ops.run('p', f);
  assert.equal(f.routine.status, 'waiting');
  assert.equal(f.routine.known, undefined);
  await ops.run('p', f);
  assert.equal(calls, 1);
  fail = false;
  await ops.run('p', f, true);
  assert.equal(f.routine.status, 'done');
  assert.equal(calls, 2);
});
test('weekends catch up once, and projects with no changes make no report', () => {
  const s = schedule('每个工作日下午3点检查项目');
  assert.equal(s.time, '15:00');
  assert.equal(schedule('每周五下午三点半更新实验对比表').time, '15:30');
  assert.equal(schedule('周报每天上午十点零五分发').time, '10:05');
  assert.equal(schedule('每晚九点一刻查进度').time, '21:15');
  assert.equal(schedule('每晚九点一刻查进度').period, 'daily');
  assert.equal(dueSlot(s, new Date(2026, 10, 29, 10).getTime()), friday(15));
  assert.equal(compare('project', { rows: [], commit: null }, []).body, '');
  const view = { rows: [{ request: 'r', title: '做首页', done: 1, total: 1 }], commit: 'abc' };
  const first = compare('project', view, []);
  assert.match(first.body, /做首页/);
  assert.equal(compare('project', view, first.ids).body, '');
});
test('pausing while a report waits on budget cancels that call and preserves the last report', async () => {
  const f = { ...floor, routine: { enabled: true, schedule: schedule(floor.goal), reports: [] } };
  let ready;
  const started = new Promise((r) => {
    ready = r;
  });
  const ops = new Routines({
    store: { save() {} },
    read: () => ({ rows: [{ request: 'r', n: 1, metrics: [{ key: 'x', op: '<=', target: 2, value: 1 }] }] }),
    write: (_folder, _floor, _body, signal) =>
      new Promise((_resolve, reject) => {
        ready();
        signal.addEventListener('abort', () => reject(Error('已暂停')), { once: true });
      }),
    notify() {},
    changed() {},
    now: () => friday(10),
  });
  const run = ops.run('p', f);
  await started;
  f.routine.enabled = false;
  f.routine.status = 'paused';
  ops.cancel('p', f);
  await run;
  assert.equal(f.routine.status, 'paused');
  assert.deepEqual(f.routine.reports, []);
});

test('asking to check once leaves a paused weekly schedule paused',async()=>{
  const f = {...floor,routine:{enabled:false,status:'paused',slot:17,schedule:schedule(floor.goal)}};
  let reads=0, clock=friday(10);
  const ops=new Routines({store:{save(){}},now:()=>clock,notify(){},changed(){},
    read:()=>{ reads++; return {rows:[{request:'a',n:1,metrics:[{key:'x',value:1,target:2,op:'<='}]}]}; },write:async()=>'已整理'});
  await ops.run('p',f,'once');
  assert.equal(f.routine.reports.length,1);
  assert.equal(f.routine.slot,17); assert.equal(f.routine.enabled,false);
  clock+=7*86400000; await ops.run('p',f);
  assert.equal(reads,1);
});
