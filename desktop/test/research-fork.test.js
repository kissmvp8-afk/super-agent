'use strict';
// 研究层多候选分叉（research-fork.js）：只在 /swarm 时，同一轮把结论给的几个方案一起试，挑最好的并回主线。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fork = require('../src/research-fork');

const decided = options => ({ n: 0, step: 'decided', conclusion: { options, recommended: 0 } });
const base = (extra = {}) => ({ request: 'rq', roadmap: { thresholds: [] }, rounds: [decided([{ title: 'A', what: 'a' }, { title: 'B', what: 'b' }, { title: '停', what: '够了', stop: true }, { title: 'C', what: 'c' }])], ...extra });
const begin = { kind: 'begin', n: 1, auto: true, plan: { title: 'A', what: 'a' } };
const local = { kind: 'local', name: '本机' };

test('fork: only with /swarm, only an automatic round, never on a paid machine or with comparison/ablation/protocol/manual data', () => {
  assert.equal(fork.eligible(base(), begin, 3, local), true);
  assert.equal(fork.eligible(base(), begin, null, local), false, 'no /swarm: one plan at a time');
  assert.equal(fork.eligible(base(), begin, 1, local), false);
  assert.equal(fork.eligible(base(), { ...begin, auto: false }, 3, local), false, 'a plan the user picked is just that plan');
  assert.equal(fork.eligible(base(), begin, 3, { ...local, paid: true }), false);
  assert.equal(fork.eligible(base({ forkOf: { parent: 'x', n: 1 } }), begin, 3, local), false, 'a branch never forks again');
  assert.equal(fork.eligible(base({ noForkAt: 1 }), begin, 3, local), false, 'a fork that failed goes back to one plan');
  for (const extra of [{ ablation: {} }, { protocol: {} }, { cycleResume: {} }, { roadmap: { optimization: {} } }, { roadmap: { collection: 'manual' } }])
    assert.equal(fork.eligible(base(extra), begin, 3, local), false, JSON.stringify(extra));
  assert.equal(fork.eligible(base({ rounds: [decided([{ title: 'A', what: 'a' }])] }), begin, 3, local), false, 'one option: nothing to compare');
});

test('fork: the recommended plan first, then the other options (not "stop"), at most N', () => {
  assert.deepEqual(fork.plans(base(), begin, 3).map(p => p.title), ['A', 'B', 'C']);
  assert.deepEqual(fork.plans(base(), begin, 2).map(p => p.title), ['A', 'B']);
  const id = fork.childId('rq', 1, 2);
  assert.equal(id, 'rq-r1c2');
  const s = fork.childState({ ...base(), status: 'running', ask: { kind: 'x' }, pivot: {}, log: [1] }, { title: 'B', what: 'b' }, id, 'c'.repeat(40), 5);
  assert.equal(s.request, id);
  assert.deepEqual(s.forkOf, { parent: 'rq', n: 1, commit: 'c'.repeat(40) });
  assert.equal(s.rounds.at(-1).next.title, 'B');
  assert.equal(s.status, 'idle');
  assert.equal(s.pivot, undefined);
  assert.deepEqual(s.log, []);
  const { nextAction } = require('../src/research');
  assert.equal(nextAction({ ...s, confirmed: true }).kind, 'begin');
  assert.equal(nextAction({ ...s, confirmed: true, rounds: [...s.rounds, { n: 1, step: 'decided' }] }).kind, 'done', 'a branch stops once its round is decided');
});

test('integration: /swarm tries the options of one round side by side and takes the best into the main line', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-fork-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = fs.existsSync('value.txt') ? Number(fs.readFileSync('value.txt', 'utf8')) : 0.8;\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const changes = [];
  const events = [];
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 20,
    swarmFor: id => (id === 'fk' ? 4 : null), maxParallelFor: () => 3,
    onEvent: (kind, payload) => events.push([kind, payload.request]),
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'change' && /VALUE=0\.9(?!\d)/.test(prompt)) throw new Error('这个方案的 AI 调用失败了');
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) {
          fs.writeFileSync(path.join(cwd, 'value.txt'), value);
          changes.push(value);
        }
        return marked('change', { summary: value ? '刹车改到 ' + value : '评估脚本' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '没达标', recommended: 0, options: [
        { title: '方案甲', what: '调参 VALUE=0.45' }, { title: '方案乙', what: '换结构 VALUE=0.3' }, { title: '方案丙', what: '加数据 VALUE=0.9' },
        { title: '方案丁', what: '换损失 VALUE=0.99' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('fk', project, '刹车距离降到 0.5 米以内');
  await engine.start('fk');
  engine.confirm('fk', { machine: machine.id, autoRounds: 1 });
  await engine.start('fk');
  const v = engine.view('fk');
  assert.equal(v.status, 'done', JSON.stringify(v.ask) + JSON.stringify(v.log.slice(-4)));
  assert.deepEqual(changes.sort(), ['0.3', '0.45'], 'each option was tried once, in its own work copy (丙 failed before writing)');
  const r1 = v.rounds[1];
  assert.equal(r1.n, 1);
  assert.equal(r1.step, 'decided');
  assert.equal(r1.passed, true);
  assert.equal(r1.data.metrics.brake, 0.3, 'the best branch (smallest brake) is the main line\'s round');
  assert.deepEqual(r1.fork.children.map(c => [c.title, Boolean(c.chosen), c.passed]), [['方案甲', false, true], ['方案乙', true, true], ['方案丙', false, undefined]]);
  assert.match(r1.fork.children[2].failed, /AI 调用失败/, 'a branch that got stuck is one line of the comparison, not a question to the user');
  const ws = Workspace.for(path.join(root, 'work'), 'fk');
  assert.equal(await ws.head(), r1.change.commit, 'the main line\'s work copy is at the chosen branch\'s version');
  assert.equal(fs.readFileSync(path.join(ws.files, 'value.txt'), 'utf8'), '0.3');
  assert.ok(!fs.existsSync(Workspace.for(path.join(root, 'work'), 'fk-r1c0').root), 'branch work copies are removed');
  assert.ok(v.log.some(l => /采用「方案乙」/.test(l.text)));
  assert.equal(r1.fork.children.length, 3, '/swarm 4 within the project\'s limit of 3 at once');
  assert.ok(!events.some(([kind, id]) => /-r1c/.test(id) || (kind === 'research:ask' && id !== 'fk')), 'branches never ask or notify the user themselves');
  assert.deepEqual(fs.readdirSync(path.join(root, 'state')).filter(f => /-r1c/.test(f)), [], 'branch records are removed once the main line has its round');

  // ended by the user while branches are still at work: they are stopped and removed, the main line ends with what it had
  const fork = require('../src/research-fork');
  const base = JSON.parse(fs.readFileSync(path.join(root, 'state', 'fk.json'), 'utf8'));
  const head = await ws.head();
  const parent = { ...base, request: 'fe', status: 'stopped', ask: null, rounds: base.rounds.slice(0, 1) };
  const kids = [0, 1].map(i => ({ id: fork.childId('fe', 1, i), title: 'x' + i, plan: { title: 'x' + i, what: 'VALUE=0.45' } }));
  parent.rounds.push({ n: 1, step: 'fork', title: '同时试 2 个方案', fork: { commit: head, children: kids } });
  engine.save(parent);
  for (const k of kids) engine.save(fork.childState(parent, k.plan, k.id, head, 1));
  await engine.end('fe');
  assert.deepEqual(fs.readdirSync(path.join(root, 'state')).filter(f => /^fe-r1c/.test(f)), []);
  const ended = engine.view('fe');
  assert.equal(ended.status, 'done');
  assert.ok(ended.rounds.every(x => x.step !== 'fork'));
  const { floorSteps } = require('../src/floor-steps');
  const forking = { ...v, status: 'running', rounds: [v.rounds[0], { n: 1, step: 'fork', title: '同时试 3 个方案', fork: { children: [{ title: '方案甲', done: true }, { title: '方案乙' }, { title: '方案丙' }] } }] };
  const lines = floorSteps({ template: 'research', rooms: [{ id: 'fk', text: 'x', research: forking, running: true }] });
  assert.match(JSON.stringify(lines), /3 个方案同时在试（做完 1 个）/);
});

test('integration: without /swarm the same round tries only the recommended plan', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-nofork-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = fs.existsSync('value.txt') ? Number(fs.readFileSync('value.txt', 'utf8')) : 0.8;\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const changes = [];
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines(), machineStore: store, handsOff: () => 'easy', pollMs: 20, swarmFor: () => null,
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) { fs.writeFileSync(path.join(cwd, 'value.txt'), value); changes.push(value); }
        return marked('change', { summary: '改' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '没达标', recommended: 0, options: [
        { title: '方案甲', what: '调参 VALUE=0.45' }, { title: '方案乙', what: '换结构 VALUE=0.3' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('nf', project, '刹车距离降到 0.5 米以内');
  await engine.start('nf');
  engine.confirm('nf', { machine: machine.id, autoRounds: 1 });
  await engine.start('nf');
  const v = engine.view('nf');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  assert.deepEqual(changes, ['0.45']);
  assert.equal(v.rounds[1].fork, undefined);
});

test('forkWait: waiting child without ask fails immediately and silent-idle child stops after <= 2 restarts', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-fork-wait-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = fs.existsSync('value.txt') ? Number(fs.readFileSync('value.txt', 'utf8')) : 0.8;\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const starts = new Map();
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 15,
    swarmFor: id => (id === 'fw' ? 3 : null),
    manager: {
      context: () => '',
      // Child 1 enters waiting without ask (simulating AwaitingLiterature); Child 2 stays idle via joint-wait
      receipts: async () => [],
      waitingTickets: (_folder, req) => req === 'fw-r1c1',
      officeNext: (st, normal) => {
        if (st.request === 'fw-r1c2') return { kind: 'joint-wait' };
        return normal;
      },
    },
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) fs.writeFileSync(path.join(cwd, 'value.txt'), value);
        return marked('change', { summary: '改 ' + (value || '0') });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '继续', recommended: 0, options: [
        { title: '健康方案', what: 'VALUE=0.3' }, { title: '等文献方案', what: 'VALUE=0.4' }, { title: '静默空转方案', what: 'VALUE=0.45' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  const origStart = engine.start.bind(engine);
  engine.start = (id) => {
    starts.set(id, (starts.get(id) || 0) + 1);
    if (id === 'fw-r1c1') {
      // Put child 1 directly into status='waiting' with ask=null
      const st = engine.get(id);
      if (st) { st.status = 'waiting'; st.ask = null; engine.save(st); }
      return Promise.resolve();
    }
    return origStart(id);
  };
  engine.create('fw', project, '刹车距离降到 0.5 米以内');
  await engine.start('fw');
  engine.confirm('fw', { machine: machine.id, autoRounds: 1 });
  await engine.start('fw');
  const v = engine.view('fw');
  assert.equal(v.status, 'done');
  const kids = v.rounds[1].fork.children;
  assert.equal(kids[0].chosen, true);
  assert.ok(kids[1].failed, 'waiting child without ask is marked failed');
  assert.equal(starts.get('fw-r1c1') || 0, 1, 'waiting child without ask is never restarted in a loop');
  assert.ok(kids[2].failed, 'silent-idle child is marked failed after restart cap');
  assert.equal(kids[2].restarts, 2, 'restart counter caps at 2');
  assert.equal(starts.get('fw-r1c2'), 3, '1 initial start + 2 restarts max');
});

test('forkWait: stopping parent awaits child pause, remote cancel, and slot release', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-fork-stop-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: 0.8 } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const machines = new Machines({ store });
  let childJobStartedResolve;
  const childJobStarted = new Promise(r => { childJobStartedResolve = r; });
  let cancelFinished = false;
  const origStart = machines.start.bind(machines);
  const origStatus = machines.status.bind(machines);
  const origCancel = machines.cancel.bind(machines);
  let holdChildJob = false;
  machines.start = async (m, opts) => {
    const job = await origStart(m, opts);
    if (holdChildJob) childJobStartedResolve();
    return job;
  };
  machines.status = async (m, job, opts) => {
    if (holdChildJob) return { done: false, gone: false, alive: true, tail: '', exits: {} };
    return origStatus(m, job, opts);
  };
  machines.cancel = async (m, job) => {
    await new Promise(r => setTimeout(r, 60));
    const status = await origCancel(m, job);
    cancelFinished = true;
    return status;
  };
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines, machineStore: store, handsOff: () => 'easy', pollMs: 15,
    swarmFor: id => (id === 'fs' ? 2 : null),
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) { fs.writeFileSync(path.join(cwd, 'value.txt'), value); holdChildJob = true; }
        return marked('change', { summary: '改' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '继续', recommended: 0, options: [
        { title: '方案甲', what: 'VALUE=0.4' }, { title: '方案乙', what: 'VALUE=0.3' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('fs', project, '刹车距离降到 0.5 米以内');
  await engine.start('fs');
  engine.confirm('fs', { machine: machine.id, autoRounds: 1 });
  const runPromise = engine.start('fs');
  await childJobStarted;
  await engine.pause('fs');
  await runPromise;
  assert.equal(cancelFinished, true, 'parent pause waited for async remote cancel to finish');
  assert.equal(engine.running('fs-r1c0'), false, 'child 0 fully settled');
  assert.equal(engine.running('fs-r1c1'), false, 'child 1 fully settled');
  assert.equal(store.get(machine.id).slots.some(s => s.busy), false, 'training slot released before parent pause resolved');
});

test('seed batch: cancel clears job without setting noBatch, resume completes cleanly, and restore reclaims orphan seed slots', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-batch-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const s = Number(process.env.SUPER_AGENT_SEED || 1);\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ seed: s, metrics: { brake: 0.35 + (s % 5) * 0.01 } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '双槽机', folder: '' });
  store.devices[machine.id] = { gpus: [{ index: 0, name: 'GPU0', memMB: 16000 }, { index: 1, name: 'GPU1', memMB: 16000 }], slots: [
    { id: 'slot-0', gpu: 0, mem: null, mig: null }, { id: 'slot-1', gpu: 1, mem: null, mig: null }] };
  store.save();

  let holdBatch = true;
  let batchRunningResolve;
  const batchRunning = new Promise(r => { batchRunningResolve = r; });
  let cancelledCount = 0;
  let startedBatchSeeds = 0;
  const machines = new Machines({ store });
  const origStart = machines.start.bind(machines);
  const origStatus = machines.status.bind(machines);
  const origCancel = machines.cancel.bind(machines);
  machines.start = async (m, opts) => {
    const job = await origStart(m, opts);
    if (Number.isInteger(opts.seed)) {
      startedBatchSeeds++;
      if (holdBatch && startedBatchSeeds >= 2) batchRunningResolve();
    }
    return job;
  };
  machines.status = async (m, job, opts) => {
    if (holdBatch && job.token && /-s\d+-/.test(job.token)) return { done: false, gone: false, alive: true, tail: '', exits: {} };
    return origStatus(m, job, opts);
  };
  machines.cancel = async (m, job) => {
    cancelledCount++;
    return origCancel(m, job).catch(() => {});
  };

  let swarmVal = 3;
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines, machineStore: store, handsOff: () => 'easy', pollMs: 15,
    swarmFor: id => (id === 'rb' ? swarmVal : null),
    runAI: async (_p, _prompt, { activity }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }],
        train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') return marked('change', { summary: '基线' });
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', recommended: 0, options: [{ title: '继续', what: '优化' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('rb', project, '多种子复现');
  await engine.start('rb');
  engine.confirm('rb', { machine: machine.id, autoRounds: 1, targetSeeds: 3 });
  const firstRun = engine.start('rb');
  await batchRunning;
  await engine.pause('rb');
  await firstRun;

  const paused = engine.get('rb');
  assert.equal(paused.status, 'stopped');
  assert.ok(cancelledCount >= 1, 'running batch jobs were cancelled');
  const batchAfterCancel = paused.rounds[0].run.batch;
  assert.equal(paused.rounds[0].noBatch, undefined, 'cancel must not set noBatch');
  for (const it of batchAfterCancel) {
    assert.equal(it.job, null, 'cancelled batch item job cleared to null');
    assert.equal(it.failed, undefined, 'cancelled batch item not marked failed');
  }

  // Resume cleanly without triggering goneLooks -> noBatch
  holdBatch = false;
  await engine.start('rb');
  const doneState = engine.view('rb');
  assert.equal(doneState.status, 'done');
  assert.equal(doneState.rounds[0].noBatch, undefined, 'resumed batch did not degrade to noBatch');
  assert.equal(doneState.rounds[0].data.seedRuns.length, 2, 'both batch seeds merged cleanly');

  // Orphan slot reclamation on restore() when a crash happened after claim before it.job was saved
  const orphanState = {
    ...engine.get('rb'),
    request: 'orb',
    status: 'stopped',
    rounds: [{
      n: 0, step: 'run', title: '基线', plan: { title: '基线', what: '' },
      run: { batch: [{ seed: 137, claimed: true }] },
    }],
  };
  engine.save(orphanState);
  assert.ok(machines.claim(store.get(machine.id), 'orb#seed-137', '刹车', project));
  assert.ok(store.get(machine.id).slots.some(s => s.busy?.request === 'orb#seed-137'));
  await engine.restore(project, 'orb', { jointRunning: false, projectAvailable: true });
  assert.equal(store.get(machine.id).slots.some(s => s.busy?.request === 'orb#seed-137'), false, 'orphan #seed-* slot released on restore');
  assert.equal(engine.get('orb').rounds[0].run.batch[0].claimed, undefined, 'orphan claimed flag cleared');
});

test('fork with real FloorOrders + pickBranchJob: no missing-floor crash, concurrent changes, rootRequest, and r.fork.children runInfo sync', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const { FloorOrders } = require('../src/floor-orders');
  const { swarmView } = require('../src/swarm-view');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-fork-orders-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'value.txt'), '0.8');
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = Number(fs.readFileSync('value.txt', 'utf8'));\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });

  // Real FloorOrders whose floors.floorOf ONLY knows the parent request 'fko' (never child 'fko-r1c0' / 'fko-r1c1')
  const floor = { id: 'f-lab', requests: ['fko'], orders: {} };
  const floors = { floorOf: (_folder, req) => (req === 'fko' ? floor : null), save() {} };
  const offices = {
    job: () => ({ provider: 'deepseek', model: 'deepseek-flash', level: 'light' }),
    draft: async () => ({
      text: '<<<OFFICE_ORDER_JSON\n{"steps":[{"action":"修改参数文件","result":"value.txt"}],"files":["value.txt"]}\nOFFICE_ORDER_JSON>>>',
      job: { provider: 'claude', model: 'claude-opus-4-6' },
    }),
  };
  const orders = new FloorOrders({ floors, offices, changed() {} });

  const pickCalls = [];
  const aiCalls = [];
  let branchChangeActive = 0, branchChangePeak = 0;
  let liveParentDuringFork = null;
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 15,
    swarmFor: id => (id === 'fko' ? 2 : null),
    manager: { context: () => '', orders },
    pickBranchJob: (ctx) => {
      pickCalls.push({ req: ctx.state.request, stepId: ctx.stepId, planTitle: ctx.plan?.title, attempt: ctx.attempt, exclude: ctx.exclude });
      if (ctx.stepId === 'change' && ctx.plan?.title === '方案甲') {
        return { provider: 'codex', model: 'gpt-6.2-sol', level: 'normal', effort: 'medium', difficulty: '常规', reason: '超参微调分流', spreadFrom: 'claude' };
      }
      if (ctx.stepId === 'change' && ctx.plan?.title === '方案乙') {
        return { provider: 'claude', model: 'claude-opus-4-6', level: 'hard', effort: 'high', difficulty: '重', reason: '核心网络改动' };
      }
      if (ctx.stepId === 'review') {
        const rev = ctx.exclude.includes('antigravity') ? 'codex' : 'antigravity';
        return { provider: rev, model: rev === 'antigravity' ? 'gemini-4-neon' : 'gpt-6.3-astra', level: 'hard', effort: 'high', difficulty: '重', reason: '独立代码复核' };
      }
      return { provider: ctx.exclude.includes('claude') ? 'codex' : 'claude', model: ctx.exclude.includes('claude') ? 'gpt-6.3-astra' : 'claude-opus-4-6', level: 'hard', effort: 'high', difficulty: '重', reason: '深度结论复核' };
    },
    runAI: async (pid, prompt, opts) => {
      const { activity, cwd } = opts;
      aiCalls.push({ req: activity.request, rootRequest: opts.rootRequest, step: activity.step, pid, model: opts.model, level: opts.level, effort: opts.effort });
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const isBranch = /-r1c/.test(activity.request);
        if (isBranch) {
          branchChangeActive++;
          branchChangePeak = Math.max(branchChangePeak, branchChangeActive);
          // 等另一路也进来再往下走：机器忙时两路起步能差几十毫秒，只睡固定时间会误判成没有并行
          for (const until = Date.now() + 5000; branchChangePeak < 2 && Date.now() < until;) await new Promise(r => setTimeout(r, 5));
        }
        await new Promise(r => setTimeout(r, isBranch ? 45 : 5));
        if (isBranch && !liveParentDuringFork) {
          const snap = engine.get('fko');
          if (snap?.rounds.at(-1)?.fork?.children?.some(c => c.provider)) liveParentDuringFork = structuredClone(snap);
        }
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) fs.writeFileSync(path.join(cwd, 'value.txt'), value);
        if (isBranch) branchChangeActive--;
        return marked('change', { summary: value ? '改到 ' + value : '基线', files: value ? ['value.txt'] : [] });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '对比', recommended: 0, options: [
        { title: '方案甲', what: '调参 VALUE=0.45' }, { title: '方案乙', what: '换网络结构 VALUE=0.3' }] });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });

  engine.create('fko', project, '刹车距离降到 0.5 米以内');
  await engine.start('fko');
  engine.confirm('fko', { machine: machine.id, autoRounds: 1 });
  await engine.start('fko');

  const v = engine.view('fko');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  assert.equal(branchChangePeak, 2, 'real FloorOrders lets forked branches run _change concurrently');
  const branchCalls = aiCalls.filter(c => /-r1c/.test(c.req));
  assert.ok(branchCalls.length >= 8, 'branches ran change/review/analyze/critique');
  for (const c of branchCalls) {
    assert.equal(c.rootRequest, 'fko', `branch call ${c.req}/${c.step} carries parent rootRequest`);
  }
  const c0Change = branchCalls.find(c => c.req === 'fko-r1c0' && c.step === 'change');
  const c1Change = branchCalls.find(c => c.req === 'fko-r1c1' && c.step === 'change');
  assert.deepEqual({ pid: c0Change.pid, model: c0Change.model, level: c0Change.level, effort: c0Change.effort }, { pid: 'codex', model: 'gpt-6.2-sol', level: 'normal', effort: 'medium' });
  assert.deepEqual({ pid: c1Change.pid, model: c1Change.model, level: c1Change.level, effort: c1Change.effort }, { pid: 'claude', model: 'claude-opus-4-6', level: 'hard', effort: 'high' });

  // Verify r.fork.children has synced step & runInfo fields for swarm-view
  const kids = v.rounds[1].fork.children;
  for (const kid of kids) {
    assert.equal(kid.step, 'decided');
    assert.ok(kid.provider, 'synced provider on fork child');
    assert.ok(kid.model, 'synced model on fork child');
    assert.ok(kid.effort, 'synced effort on fork child');
    assert.ok(kid.difficulty, 'synced difficulty on fork child');
    assert.ok(kid.reason, 'synced reason on fork child');
  }
  if (liveParentDuringFork) {
    const sv = swarmView({ template: 'research', swarm: 2, research: liveParentDuringFork, running: true });
    assert.equal(sv.scope, '多方案分叉');
    assert.ok(sv.lanes.some(l => l.provider && l.difficulty && l.effort));
  }
});

// 2026-12-15 第八次实测：分支请求号不在任何楼层上，真实的执行单（floor-orders.js）按它找楼层，三个分支 20 秒内全部失败。
// 这里用 floor-actions.js 的真实 manager 和执行单，不模拟执行单。
test('integration: branches write their 执行单 on the main line\'s floor (real orders, not a stub)', { skip: process.platform === 'win32' }, async t => {
  const { register } = require('../src/floor-actions');
  const { MARKS } = require('../src/research');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-fork-orders-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = fs.existsSync('value.txt') ? Number(fs.readFileSync('value.txt', 'utf8')) : 0.8;\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const orderPrompts = [];
  const building = register({
    dataDir: path.join(root, 'data'), handle() {}, send() {}, notify() {}, secretOf: () => null,
    settings: { roles: {}, handsOff: 'easy', notesVault: () => null },
    agents: () => [{ id: 'claude' }, { id: 'codex' }], critic: p => (p === 'codex' ? 'claude' : 'codex'),
    backend: () => ({ request: async () => ({}) }),
    swarmFor: id => (id === 'fo' ? 3 : null), maxParallelFor: () => 3,
    runAI: async (_p, prompt, { activity = {}, cwd } = {}) => {
      if (/OFFICE_ORDER_JSON/.test(prompt) && !/只按下列执行单/.test(prompt)) {
        orderPrompts.push(activity.request);
        return '<<<OFFICE_ORDER_JSON\n' + JSON.stringify({ steps: [{ action: '照方案改 value.txt', result: 'value.txt' }], files: ['value.txt'] }) + '\nOFFICE_ORDER_JSON>>>';
      }
      if (/PANEL_REPLY_JSON/.test(prompt)) return '<<<PANEL_REPLY_JSON\n{"replies":[{"n":1,"reply":"adopt","replyReason":"好"}]}\nPANEL_REPLY_JSON>>>';
      if (/PANEL_CRITIC_JSON/.test(prompt)) return '<<<PANEL_CRITIC_JSON\n{"items":[{"point":"门槛","stance":"agree","reason":"合理","topic":"detail"}]}\nPANEL_CRITIC_JSON>>>';
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) fs.writeFileSync(path.join(cwd, 'value.txt'), value);
        return marked('change', { summary: value ? '刹车改到 ' + value : '评估脚本', files: value ? ['value.txt'] : [] });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '没达标', recommended: 0, options: [
        { title: '方案甲', what: '调参 VALUE=0.45' }, { title: '方案乙', what: '换结构 VALUE=0.3' }, { title: '方案丙', what: '加数据 VALUE=0.4' }] });
      if (activity.step === 'critique') return marked('critique', { verdict: 'ok', problems: [] });
      return '{}';
    },
  });
  const [floorId] = building.floors.add(project, [{ template: 'research' }]);
  building.floors.assign(project, floorId, 'fo');
  const machine = building.machines.store.put({ kind: 'local', name: '本机', folder: '' });
  const engine = building.research;
  engine.pollMs = 20;
  engine.create('fo', project, '刹车距离降到 0.5 米以内');
  await engine.start('fo');
  assert.ok(engine.view('fo').roadmap, JSON.stringify(engine.view('fo').ask) + JSON.stringify(engine.view('fo').log.slice(-4)));
  engine.confirm('fo', { machine: machine.id, autoRounds: 1 });
  await engine.start('fo');
  const v = engine.view('fo');
  const r1 = v.rounds[1];
  assert.ok(r1?.fork, JSON.stringify(v.log.slice(-6)));
  assert.deepEqual(r1.fork.children.map(c => c.failed || null), [null, null, null], JSON.stringify(r1.fork.children));
  assert.ok(!v.log.some(l => /找不到执行单所在的楼层/.test(l.text)));
  assert.ok(orderPrompts.some(id => /^fo-r1c\d$/.test(id)), 'each branch wrote its own order: ' + orderPrompts.join(','));
  assert.equal(r1.data.metrics.brake, 0.3);
  const f = building.floors.floor(project, floorId);
  assert.ok(!Object.values(f.orders || {}).some(o => /-r1c/.test(o.request)), 'branch orders go with the branches');
});
