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
