'use strict';
// 「/」命令和 /swarm（slash-commands.js、swarm.js、research-seed-batch.js、worker.js 的 swarmFor）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const slash = require('../src/slash-commands');
const intents = require('../src/assistant-intents');
const { SwarmStore, pick, words, offTargets } = require('../src/swarm');
const batch = require('../src/research-seed-batch');
const { Worker } = require('../src/worker');

test('/swarm takes how many and the task; the other commands become a sentence the assistant already understands', () => {
  assert.deepEqual(slash.expand('/swarm 4 把论文写完'), { text: '把论文写完', swarm: 4, panel: null, command: 'swarm', action: null });
  assert.equal(slash.expand('/swarm 写论文').swarm, slash.SWARM_DEFAULT);
  assert.equal(slash.expand('/swarm 9 写').swarm, slash.SWARM_MAX);
  assert.match(slash.expand('/swarm 9 写').swarmNote, /最多 6 路/, 'a number past the limit is said, not silently cut');
  assert.equal(slash.expand('/swarm 4 写').swarmNote, undefined);
  for (const off of ['/swarm off', '/swarm 关', '/swarm 1 写', '/swarm 0']) assert.equal(slash.expand(off).swarm, 0, off);
  assert.equal(slash.expand('/swarm off 论文那条').text, '论文那条');
  assert.equal(slash.expand('/SWARM 3路 写').text, '写');
  assert.deepEqual(slash.expand('/board'), { text: '', swarm: null, panel: 'board', command: 'board', action: null });
  assert.equal(slash.expand('/xyz 你好').text, '/xyz 你好', 'an unknown command stays as typed');
  assert.equal(slash.expand('2/3 的人').command, null);
  assert.equal(slash.expand('/topic 刹车更稳').text, '研究课题：刹车更稳');
  for (const c of slash.COMMANDS.filter(c => c.kind === 'say')) assert.ok(intents.parse(slash.expand('/' + c.name).text), c.name + ' → ' + c.say);
  assert.equal(intents.parse(slash.expand('/topic 刹车').text).do, 'topic');
  assert.equal(intents.parse(slash.expand('/floor 写作层 周报').text).do, 'add-floor');
  const sMatches = slash.match('s').map(c => c.name);
  assert.equal(sMatches[0], 'swarm');
  for (const name of ['status', 'stop', 'survey', 'snooze', 'settings']) assert.ok(sMatches.includes(name), name);
  assert.equal(slash.match('').length, slash.COMMANDS.length);
  assert.ok(slash.COMMANDS.every(c => /^[a-z]+$/.test(c.name) && c.title && c.note));
});

test('swarm store remembers N per request across restarts; which requests a /swarm sentence is about', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-')), 'swarm.json');
  const a = new SwarmStore(file);
  a.set('r1', 4); a.set('r2', 1); a.set('r3', 7);
  assert.equal(new SwarmStore(file).get('r1'), 4);
  assert.equal(new SwarmStore(file).get('r2'), null);
  assert.equal(new SwarmStore(file).get('r3'), null);
  // the requests it made
  assert.deepEqual(pick({ created: ['b'], floorOpen: ['a'] }).ids, ['b']);
  // added to an existing request: that one gets it (it used to get nothing)
  assert.deepEqual(pick({ reply: { kind: 'supplement', requestId: 'a' } }).ids, ['a']);
  // asked 「新开还是补充」: waits on that sentence, not on the whole project (it used to hang on the folder for 30 minutes)
  assert.deepEqual(pick({ reply: { kind: 'route-ask', routeAsk: { message: 'c-1', request: 'a' } } }), { ids: [], pending: 'c-1', why: null });
  // said to a floor: only when the floor has one open request (it used to mark every open one)
  assert.deepEqual(pick({ floorOpen: ['a'] }).ids, ['a']);
  const two = pick({ floorOpen: ['a', 'b'] });
  assert.deepEqual(two.ids, []);
  assert.match(two.why, /2 条没做完/);
  assert.match(pick({}).why, /\/swarm N 要做的事/);
  // the assistant always says what happened
  assert.match(words({ titles: ['写论文'], n: 4 }), /「写论文」分 4 路同时做.*\/swarm off/);
  assert.match(words({ titles: ['写论文'], n: 4, cap: 2 }), /分 2 路.*项目设了同时最多 2 件/);
  assert.match(words({ titles: ['写论文'], n: 6, note: '最多 6 路，按 6 路做' }), /最多 6 路/);
  assert.doesNotMatch(words({ titles: ['写论文'], n: 6, note: '最多 6 路，按 6 路做', cap: 2 }), /按 6 路做/, 'the project\'s limit is the one said');
  assert.match(words({ titles: [], n: 3, why: '这一层有 2 条' }), /^没有记下 \/swarm：这一层有 2 条/);
  // /swarm off: the floor's, else every open one, that has it
  assert.deepEqual(offTargets(a, ['r1', 'x'], null), ['r1']);
  assert.deepEqual(offTargets(a, ['r1', 'x'], ['x']), []);
});

test('seeds side by side: only with /swarm, as far as the machine allows, merged as one run of several seeds', () => {
  const state = { roadmap: { thresholds: [] } };
  const r = { batchSeeds: [137, 256], change: { commit: 'c' } };
  const local = { kind: 'local' };
  assert.equal(batch.eligible(state, r, local, null), false, 'no /swarm');
  assert.equal(batch.eligible(state, r, local, 3), true);
  assert.equal(batch.eligible(state, r, { ...local, paid: true }, 3), false, 'a rented machine bills each run: one at a time');
  assert.equal(batch.eligible({ ...state, protocol: {} }, r, local, 3), false);
  assert.equal(batch.eligible(state, { ...r, noBatch: true }, local, 3), false);
  assert.equal(batch.capacity(local, 1, 4, 16), 4);
  assert.equal(batch.capacity(local, 1, 4, 2), 1);
  assert.equal(batch.capacity({ kind: 'ssh' }, 1, 4), 1);
  assert.equal(batch.capacity({ kind: 'ssh' }, 3, 4), 3);
  assert.equal(batch.capacity({ kind: 'ssh', platform: 'slurm' }, 1, 5), 5);
  const merged = batch.merge([{ seed: 137, data: { seed: 137, metrics: { acc: 0.8, loss: 1 }, curves: { c: [1] } } },
    { seed: 256, data: { seed: 256, metrics: { acc: 0.9 } } }]);
  assert.deepEqual(merged.seedRuns.map(x => x.seed), [137, 256]);
  assert.ok(Math.abs(merged.metrics.acc - 0.85) < 1e-9);
  assert.equal(merged.metrics.loss, undefined, 'a metric only one seed reports is not averaged');
  assert.deepEqual(merged.curves, { c: [1] });
  assert.deepEqual(batch.remaining([42, 137, 256, 512], new Set([42]), 2), [137, 256]);
});

test('Worker: without /swarm a request writes one module at a time; /swarm N lets N go at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-worker-'));
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');
  const run = async (swarm) => {
    let active = 0, most = 0, i = 0;
    const steps = [0, 1, 2].map(m => ({ action: 'write', step: m + 1, module: m, name: 'M' + m, round: 1, provider: 'claude', model: 'sonnet', prompt: 'p', reuse: [] }));
    const worker = new Worker({
      workRoot: path.join(dir, 'work-' + swarm), secretOf: () => null, swarmFor: () => swarm,
      call: async (method) => {
        if (method === 'work.interrupted') return { steps: [] };
        if (method === 'work.next') return i < steps.length ? steps[i++] : { action: 'finished' };
        if (method === 'work.finish') return { outcome: 'ok' };
        return {};
      },
      run: async (_p, _prompt, opts) => {
        active++; most = Math.max(most, active);
        fs.writeFileSync(path.join(opts.cwd, 'out-' + Math.random() + '.txt'), 'ok');
        await new Promise(r => setTimeout(r, 40));
        active--;
        return { output: 'done', tail: 'done' };
      },
    });
    await worker.begin(project, 'req-' + swarm);
    return most;
  };
  assert.equal(await run(null), 1);
  assert.equal(await run(3), 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('integration: /swarm on a research request runs the remaining seeds together and analyses them once', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-research-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  // each run sleeps a little, so two seeds side by side overlap; the start and end times show it
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const s = Number(process.env.SUPER_AGENT_SEED || 1); const t0 = Date.now(); while (Date.now() - t0 < 300) {}\n"
    + "require('fs').appendFileSync(process.env.SPAN_LOG, s + ' ' + t0 + ' ' + Date.now() + '\\n');\n"
    + "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ seed: s, metrics: { brake: 0.4 + (s % 5) * 0.01 } }));\n");
  const spans = path.join(root, 'spans.log');
  process.env.SPAN_LOG = spans;
  t.after(() => { delete process.env.SPAN_LOG; });
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const steps = [];
  const engine = new Research({
    dir: path.join(root, 'state'),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id),
    discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store,
    handsOff: () => 'easy', pollMs: 20,
    swarmFor: id => (id === 'sw' ? 3 : null),
    runAI: async (_p, _prompt, { activity }) => {
      steps.push(activity.step);
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') return marked('change', { summary: '评估脚本读 SUPER_AGENT_SEED' });
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', options: [{ title: '继续', what: '优化' }], recommended: 0 });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('sw', project, '3 种子验证刹车');
  await engine.start('sw');
  engine.confirm('sw', { machine: machine.id, autoRounds: 1, targetSeeds: 3 });
  await engine.start('sw');
  const v = engine.view('sw');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  const r0 = v.rounds[0];
  const seeds = new Set([r0.trace.seed, ...(r0.data.seedRuns || []).map(x => x.seed), ...(r0.expertTrials || []).filter(x => x.commit === r0.trace.commit).map(x => x.seed)]);
  assert.equal(seeds.size, 3, 'three independent seeds on the commit');
  assert.equal(r0.data.seedRuns.length, 2, 'the two replications came back as one run of two seeds');
  assert.equal(steps.filter(s => s === 'analyze').length, 2, 'the baseline and the two replications together: two analyses, not three');
  const lines = fs.readFileSync(spans, 'utf8').trim().split('\n').map(l => l.split(' ').map(Number));
  assert.equal(lines.length, 3);
  const [a, b] = lines.slice(1);
  if (require('node:os').cpus().length >= 4) assert.ok(a[1] < b[2] && b[1] < a[2], 'the two replications overlapped in time');
});

test('integration: a seed that fails side by side sends the rest back to one-at-a-time runs', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-fail-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  const flag = path.join(root, 'failed-once');
  process.env.FAIL_FLAG = flag;
  t.after(() => { delete process.env.FAIL_FLAG; });
  // the first replication seed breaks once in the side-by-side run; run again on its own it works
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const s = Number(process.env.SUPER_AGENT_SEED || 1);\n"
    + "if (process.env.SUPER_AGENT_SEED && !fs.existsSync(process.env.FAIL_FLAG)) { fs.writeFileSync(process.env.FAIL_FLAG, ''); process.exit(3); }\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ seed: s, metrics: { brake: 0.4 } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 20, swarmFor: () => 3,
    runAI: async (_p, _prompt, { activity }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') return marked('change', { summary: '评估脚本' });
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', options: [{ title: '继续', what: '优化' }], recommended: 0 });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('sf', project, '3 种子验证刹车');
  await engine.start('sf');
  engine.confirm('sf', { machine: machine.id, autoRounds: 1, targetSeeds: 3 });
  await engine.start('sf');
  const v = engine.view('sf');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  const r0 = v.rounds[0];
  assert.equal(r0.noBatch, true);
  const seeds = new Set([r0.trace.seed, ...(r0.data.seedRuns || []).map(x => x.seed), ...(r0.expertTrials || []).filter(x => x.commit === r0.trace.commit).map(x => x.seed)]);
  assert.equal(seeds.size, 3);
});
