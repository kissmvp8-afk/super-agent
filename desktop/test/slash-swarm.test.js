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
  const short = slash.COMMANDS.filter(c => c.short).map(c => c.name).sort();
  assert.deepEqual(short, ['easy', 'full', 'remember', 'report', 'rerun', 'research', 'watch'], '另一条命令的快捷写法，菜单里不列');
  for (const name of short) {
    assert.ok(!slash.offered('').some(c => c.name === name) && !slash.offered(name.slice(0, 3)).some(c => c.name === name), name);
    assert.equal(slash.offered(name, { floorTemplate: 'research' })[0]?.name, name, name + ' typed whole is still offered first');
    assert.equal(slash.expand('/' + name).command, name);
  }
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
        // Stay busy until as many runs as allowed have started (or 5 s): a fixed 40 ms let a slow work-copy setup (macOS CI) start
        // the next module only after this one was done, so the overlap was never seen.
        const until = Date.now() + 5000;
        while (most < (swarm || 1) && Date.now() < until) await new Promise(r => setTimeout(r, 10));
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

for (const failure of ['exit', 'control', 'missing-seed']) test('integration: parallel ' + failure + ' retries only the failed seed serially', { skip: process.platform === 'win32' }, async t => {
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
  // Seed 137 fails once, even if it finishes first. Its tempting but invalid zero must never be counted.
  const failOnce = failure === 'exit' ? 'process.exit(3)' : failure === 'control'
    ? "result.controls = [{ kind: 'positive', passed: false }]" : 'delete result.seed';
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const s = Number(process.env.SUPER_AGENT_SEED || 1);\n"
    + "const result = { seed: s, metrics: { brake: 0.4 } };\n"
    + "if (s === 137 && !fs.existsSync(process.env.FAIL_FLAG)) { fs.writeFileSync(process.env.FAIL_FLAG, ''); result.metrics.brake = 0; " + failOnce + "; }\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify(result));\n");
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
  assert.equal(r0.runHistory.filter(x => x.failed).length, 1);
  assert.equal(r0.trace.seed, 137);
  assert.ok(Math.abs(r0.verdict[0].value - 0.4) < 1e-10);
  if (failure !== 'exit') assert.deepEqual(r0.executionErrors[0].codes, [failure === 'control' ? 'control-failed' : 'seed-mismatch']);
  const seeds = new Set([r0.trace.seed, ...(r0.data.seedRuns || []).map(x => x.seed), ...(r0.expertTrials || []).filter(x => x.commit === r0.trace.commit).map(x => x.seed)]);
  assert.equal(seeds.size, 3);
});

test('/swarm without body expands for in-place tuning and slash.next exposes off + ON_HAND', () => {
  const inPlace = slash.expand('/swarm 4');
  assert.equal(inPlace.swarm, 4);
  assert.equal(inPlace.text, '');
  assert.equal(inPlace.command, 'swarm');

  const firstLevel = slash.next('swarm', '');
  assert.ok(firstLevel && firstLevel.items.some(i => i.value === 'off'), 'first level offers off');
  const secondLevel = slash.next('swarm', '4 ');
  assert.ok(secondLevel && secondLevel.items.some(i => i.value === '分章'), 'second level picks which step goes side by side');
  const thirdLevel = slash.next('swarm', '4 分章 ');
  assert.ok(thirdLevel && thirdLevel.items.some(i => i.value === '' && i.send === true), 'third level offers ON_HAND');
});

test('PhoneLink /api/swarm validates permissions, ownership, and concurrency range', async t => {
  const { PhoneLink, projectId } = require('../src/phone');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-phone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proj = path.join(dir, 'demo');
  fs.mkdirSync(proj);
  const pid = projectId(proj);
  const calls = [];
  const actions = {
    appState: async () => ({ project: { folder: proj, name: 'demo' }, working: [] }),
    folderFor: id => (id === pid ? proj : null),
    ownsRequest: async (folder, req) => folder === proj && req === 'req-1',
    setSwarm: async (folder, req, n) => { calls.push({ folder, req, n }); return { request: req, n }; },
  };
  const link = new PhoneLink({ dataDir: path.join(dir, 'data'), actions, allowStart: true });
  assert.deepEqual(await link._act('swarm', { project: pid, request: 'req-1', n: 4 }), { request: 'req-1', n: 4 });
  assert.deepEqual(await link._act('swarm', { project: pid, request: 'req-1', n: 0 }), { request: 'req-1', n: 0 });
  assert.deepEqual(calls, [
    { folder: proj, req: 'req-1', n: 4 },
    { folder: proj, req: 'req-1', n: 0 },
  ]);
  await assert.rejects(() => link._act('swarm', { project: pid, request: 'req-1', n: 1 }), err => err.status === 400);
  await assert.rejects(() => link._act('swarm', { project: pid, request: 'req-1', n: 7 }), err => err.status === 400);
  await assert.rejects(() => link._act('swarm', { project: pid, request: 'other', n: 3 }), err => err.status === 404);

  const locked = new PhoneLink({ dataDir: path.join(dir, 'data2'), actions, allowStart: false });
  await assert.rejects(() => locked._act('swarm', { project: pid, request: 'req-1', n: 3 }), err => err.status === 403);
});

test('floor-actions wires three-tier relay, realistic metered exposure check, pickChapterJob, and pickBranchJob', t => {
  const floorActions = require('../src/floor-actions');
  const { SwarmRouter } = require('../src/swarm-router');
  const { MonthlyBudget } = require('../src/budget');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-fa-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const budget = new MonthlyBudget(path.join(root, 'budget.json'), { runs: () => [] });
  budget.setLimit(0.01); // terms(0).exceeds is false, but estimated metered exposure exceeds ¥0.01
  const router = new SwarmRouter();
  const reg = floorActions.register({
    handle: () => {},
    dataDir: root,
    projectInfo: () => null,
    backend: () => ({ request: async () => [] }),
    settings: {
      roles: { plan: 'claude', write: 'claude', review: 'codex' },
      critics: ['codex'],
      dispatchMode: 'balanced',
      handsOff: 'watch',
      available: ['claude', 'codex', 'antigravity', 'deepseek'],
      projects: [],
      notesVault: () => null,
      modelStore: {},
      surveyPapers: 8,
      surveyDepth: 'normal',
      surveyEngine: 'default',
      scholarSearch: false,
      value: {},
    },
    runAI: async () => ({ tail: '' }),
    secretOf: () => null,
    agents: () => [{ id: 'claude' }, { id: 'codex' }, { id: 'antigravity' }, { id: 'deepseek' }],
    critic: author => (author === 'claude' ? 'codex' : 'claude'),
    reviewAvailable: () => true,
    send: () => {},
    notify: () => {},
    budget,
    quotas: () => ({ claude: { left: 80 }, codex: { left: 80 }, antigravity: { left: 80 } }),
    swarmRouter: router,
    swarmFor: id => (id === 'swarm-doc' ? 3 : null),
  });

  // 1. relay preserves light / normal / hard instead of collapsing normal -> hard
  assert.equal(reg.relay({ level: 'light' }).modelFor('claude'), 'haiku');
  assert.equal(reg.relay({ level: 'normal' }).modelFor('claude'), 'sonnet');
  assert.equal(reg.relay({ level: 'hard' }).modelFor('claude'), 'opus');
  assert.equal(budget.terms(0).exceeds, false);
  assert.equal(reg.relay({ level: 'hard' }).allow('deepseek'), false, 'relay.allow rejects metered provider when estimated exposure exceeds monthly limit');

  // 2. pickChapterJob classifies chapter difficulty, spreads load, and preserves writer != reviewer
  const lightCh = reg.pickChapterJob({ section: { title: '致谢' }, index: 4, phase: 'draft', exclude: [], attempt: 1, defaultJob: { provider: 'claude' } });
  assert.equal(lightCh.level, 'light');
  assert.equal(lightCh.difficulty, '轻');
  const hardCh = reg.pickChapterJob({ section: { title: '方法与实验设计' }, index: 2, phase: 'draft', exclude: [], attempt: 1, defaultJob: { provider: 'claude' } });
  assert.equal(hardCh.level, 'hard');
  assert.equal(hardCh.difficulty, '重');
  router.acquire('claude');
  router.acquire('claude');
  // without /swarm the chapter stays with the AI it was given; only its model and effort follow the difficulty
  const keptCh = reg.pickChapterJob({ section: { title: '实验分析' }, index: 3, phase: 'draft', exclude: [], attempt: 1, defaultJob: { provider: 'claude' }, document: { request: 'plain-doc' } });
  assert.equal(keptCh.provider, 'claude');
  assert.equal(keptCh.model, 'opus');
  assert.equal(keptCh.spreadFrom, undefined);
  const spreadCh = reg.pickChapterJob({ section: { title: '实验分析' }, index: 3, phase: 'draft', exclude: [], attempt: 1, defaultJob: { provider: 'claude' }, document: { request: 'swarm-doc' } });
  assert.notEqual(spreadCh.provider, 'claude', 'spreads away from saturated provider');
  assert.equal(spreadCh.spreadFrom, 'claude');
  router.release('claude');
  router.release('claude');
  const revCh = reg.pickChapterJob({ section: { title: '方法与实验设计' }, index: 2, phase: 'review', exclude: ['claude'], attempt: 1, defaultJob: { provider: 'claude' } });
  assert.notEqual(revCh.provider, 'claude', 'review strictly excludes chapter author');

  // 3. pickBranchJob classifies research steps and respects author exclusion
  // the researcher's steps keep the researcher's model (Astra) when the researcher keeps the step; changing code follows difficulty
  const analyzeJob = reg.pickBranchJob({ stepId: 'analyze', round: {}, attempt: 1, defaultJob: { provider: 'codex', model: 'gpt-6.3-astra', level: 'hard' } });
  assert.equal(analyzeJob.provider, 'codex');
  assert.equal(analyzeJob.model, 'gpt-6.3-astra');
  const tuneCodex = reg.pickBranchJob({ stepId: 'change', plan: { title: '调整学习率' }, attempt: 1, defaultJob: { provider: 'codex', model: 'gpt-6.3-astra' } });
  assert.equal(tuneCodex.model, 'gpt-6.2-sol');
  const tuneJob = reg.pickBranchJob({ stepId: 'change', plan: { title: '调整学习率与 batch size' }, attempt: 1, defaultJob: { provider: 'codex' } });
  assert.equal(tuneJob.level, 'normal');
  const coreJob = reg.pickBranchJob({ stepId: 'change', plan: { title: '重写注意力网络架构与奖励函数' }, attempt: 1, defaultJob: { provider: 'codex' } });
  assert.equal(coreJob.level, 'hard');
  const revBranch = reg.pickBranchJob({ stepId: 'review', round: { change: { diffLines: 12 } }, plan: { title: '调整学习率' }, author: 'codex', exclude: ['codex'] });
  assert.equal(revBranch.level, 'normal');
  assert.notEqual(revBranch.provider, 'codex');
});

test('Worker integrates with SwarmRouter pickJob & extraRunningProviders while preserving fixed_dispatch', async t => {
  const { SwarmRouter } = require('../src/swarm-router');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-router-worker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'a.txt'), 'init\n');
  const router = new SwarmRouter();
  router.acquire('claude');
  router.acquire('claude'); // claude saturated in another layer
  const seenByPrompt = new Map();
  const liveSnapshots = [];
  let idx = 0;
  const steps = [
    { action: 'write', step: 1, module: 0, name: '核心模块', round: 1, provider: 'claude', model: 'opus', level: 'hard', prompt: 'p1', reuse: [] },
    { action: 'write', step: 2, module: 1, name: '固定模块', round: 1, provider: 'claude', model: 'sonnet', level: 'normal', fixed_dispatch: true, prompt: 'p2', reuse: [] },
  ];
  const worker = new Worker({
    workRoot: path.join(dir, 'work'),
    secretOf: () => null,
    swarmFor: () => 2,
    extraRunningProviders: () => router.activeProviders(),
    pickJob: ({ step, exclude }) => router.pick({
      role: step.action === 'review' ? 'review' : 'write',
      level: step.level || 'normal',
      stage: step.action,
      exclude,
      preferred: step.provider,
      available: ['claude', 'codex'],
    }),
    call: async (method) => {
      if (method === 'work.interrupted') return { steps: [] };
      if (method === 'work.next') return idx < steps.length ? steps[idx++] : { action: 'finished' };
      if (method === 'work.finish') return { outcome: 'ok' };
      return {};
    },
    run: async (provider, prompt, opts) => {
      seenByPrompt.set(prompt.split('\n')[0], { provider, model: opts.model, effort: opts.effort });
      liveSnapshots.push(...(worker.current('req-w')?.steps || []).map(s => ({ ...s })));
      fs.writeFileSync(path.join(opts.cwd, 'f-' + Math.random() + '.txt'), 'ok');
      return { output: 'ok', tail: 'ok' };
    },
  });
  assert.ok(worker.runningProviders().has('claude'), 'merges extraRunningProviders');
  await worker.begin(project, 'req-w');
  assert.equal(seenByPrompt.get('p1').provider, 'codex', 'non-fixed module spreads away from saturated claude');
  assert.equal(seenByPrompt.get('p2').provider, 'claude', 'fixed_dispatch module stays on pinned provider');
  assert.ok(liveSnapshots.some(s => s.name === '核心模块' && s.difficulty === '重' && typeof s.reason === 'string' && s.reason.length > 0), 'active.steps carries difficulty & reason');
  router.release('claude');
  router.release('claude');
});

test('ProjectStore persists swarmPending across restarts for propose and route-ask messages', t => {
  const { ProjectStore } = require('../src/project-store');
  const { effectiveParallel } = require('../src/swarm-router');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-pstore-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'projects-coord.json');
  const folder = '/tmp/demo-proj';
  const store = new ProjectStore(file);

  // 1. route-ask keyed by user source message id survives reload and is found via either ask.id or ask.routeAsk.message
  const userMsg = store.appendMessage(folder, { role: 'user', text: '加一个登录页' });
  const askMsg = store.appendMessage(folder, {
    role: 'coordinator',
    kind: 'route-ask',
    text: '补进还是新开？',
    routeAsk: { message: userMsg.id, request: 'req-old', title: '旧需求' },
  });
  assert.ok(store.setSwarmPending(folder, userMsg.id, { n: 4, note: '4 路' }));

  // 2. propose card keyed by propose message id supports partial launch (clear: false) then final clear
  const propMsg = store.appendMessage(folder, {
    role: 'coordinator',
    kind: 'propose',
    text: '建议拆成两件事',
    suggestions: [{ text: '任务 A' }, { text: '任务 B' }],
  });
  assert.ok(store.setSwarmPending(folder, propMsg.id, { n: 5 }));

  // Reload from disk to verify real persistence (not shallow-copy mutation)
  const reloaded = new ProjectStore(file);
  const takenRoute = reloaded.takeSwarmPending(folder, [askMsg.id, userMsg.id], { clear: true });
  assert.equal(takenRoute?.n, 4);
  assert.equal(takenRoute?.note, '4 路');
  assert.equal(reloaded.takeSwarmPending(folder, [askMsg.id, userMsg.id], { clear: true }), null);

  const peekProp = reloaded.takeSwarmPending(folder, propMsg.id, { clear: false });
  assert.equal(peekProp?.n, 5);
  const finalProp = reloaded.takeSwarmPending(folder, propMsg.id, { clear: true });
  assert.equal(finalProp?.n, 5);
  assert.equal(new ProjectStore(file).takeSwarmPending(folder, propMsg.id, { clear: false }), null);

  // 3. effectiveParallel keeps parallel limit when >= 2 healthy subscription AIs exist despite tight metered budget
  const subEnough = effectiveParallel({
    asked: 3,
    available: ['claude', 'codex', 'deepseek'],
    quotas: { claude: { left: 85 }, codex: { left: 90 } },
    budgetRatio: 0.92,
    budgetExceeds: true,
  });
  assert.equal(subEnough.limit, 3);
  assert.equal(subEnough.adjustments.some(a => a.kind === 'budget'), false);
});

test('main.js, preload.js, and renderer/app.js wire in-place /swarm, swarmOff refresh, propose inheritance, and swarm:set', () => {
  const mainSrc = ['main.js','ipc/phone-ipc.js','core/engine.js','core/ai-runner.js'].map(f => fs.readFileSync(path.join(__dirname,'../src',f),'utf8')).join('\n');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8');
  const appSrc = ['app.js','outline-work-view.js'].map(f => fs.readFileSync(path.join(__dirname,'../src/renderer',f),'utf8')).join('\n');

  assert.match(mainSrc, /if\s*\(!cleanText\s*&&\s*slash\.swarm\)\s*return\s+swarmOnHand\(/, 'bodyless /swarm N tunes in place');
  assert.match(mainSrc, /function swarmMark[\s\S]*?worker\.wake\(\)/, 'swarmMark wakes worker');
  assert.match(mainSrc, /function swarmOff[\s\S]*?send\('floors:changed',\s*\{\s*folder\s*\}\)[\s\S]*?swarm:\s*\{\s*n:\s*0,\s*requests:\s*chosen\.ids\.length\s*\}/, 'swarmOff emits floors:changed and returns swarm flag');
  assert.match(mainSrc, /res\?\.reply\?\.kind\s*===\s*'propose'[\s\S]*?rememberPendingSwarm\(/, 'propose card saves pending /swarm');
  assert.match(mainSrc, /async function launchSuggestions[\s\S]*?takeSwarmPending\([\s\S]*?swarmMark\(/, 'launchSuggestions inherits /swarm N via takeSwarmPending');
  assert.match(mainSrc, /handle\('swarm:set'/, 'registers swarm:set IPC');
  assert.match(mainSrc, /setSwarm:\s*\(folder,\s*request,\s*n\)\s*=>\s*setRequestSwarm\(/, 'passes setSwarm to phoneActions');
  assert.match(mainSrc, /liveQuota\.readFresh\(id,\s*30000\)/, 'refreshes quota with readFresh');
  assert.match(preloadSrc, /setSwarm:\s*\(request,\s*n\)\s*=>\s*ipcRenderer\.invoke\('swarm:set'/, 'preload exposes setSwarm');
  assert.match(appSrc, /onSwarm: setSwarmCount/, 'the 步骤树 changes a swarm through renderer/app.js');
  assert.match(appSrc, /api\.setSwarm\(request,\s*n\)/, 'renderer/app.js calls api.setSwarm');
});


test('01/02 parallel measurements reject missing and wrong echoes and check each control and budget before averaging', () => {
  const good = { seed: 2, data: { seed: 2, metrics: { score: 0.7, steps: 20 }, controls: [{ kind: 'positive', passed: true }] } };
  const contract = { thresholds: [{ key: 'score' }], optimization: { key: 'score', budgetKey: 'steps' }, expectedBudget: 20 };
  for (const [patch, code] of [
    [{ controls: [{ kind: 'positive', passed: false }] }, 'control-failed'],
    [{ seed: null, seedsDeclared: [2, 3] }, 'seed-mismatch'],
    [{ seed: 2 }, 'seed-mismatch'],
    [{ metrics: { score: 1, steps: 21 } }, 'budget-mismatch'],
  ]) {
    const bad = { seed: 3, data: { seed: 3, metrics: { score: 1, steps: 20 }, ...patch } };
    for (const order of [[good, bad], [bad, good]]) {
      const errors = [];
      const merged = batch.merge(order, contract, (item, issues) => errors.push([item.seed, issues[0].code]));
      assert.deepEqual(errors, [[3, code]]);
      assert.equal(merged.seed, 2);
      assert.equal(merged.metrics.score, 0.7);
      assert.equal(merged.seedRuns, undefined);
      assert.throws(() => batch.merge(order, contract), /实验契约/);
    }
    assert.equal(batch.merge([bad], contract, () => {}), null);
  }
});

test('01 batch preserves a later split overlap and counts all passing controls', () => {
  const { splitAudit } = require('../src/research-method');
  const rows = [2, 3].map(seed => ({ seed, data: { seed, metrics: { score: 1 },
    controls: [{ kind: 'negative', passed: true }],
    splits: splitAudit({ unit: 'sample', train: ['x'], test: [seed === 3 ? 'x' : 'y'] }) } }));
  assert.equal(batch.merge(rows).splits.status, 'overlap');
  assert.equal(batch.merge(rows).controls.length, 2);
});
