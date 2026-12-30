'use strict';
// Research floors (docs/desktop-floors-research.md): the step machine (nextAction), the app's own judgement of the thresholds, the
// machine (local, with commands run by sh; ssh lines checked without a network), floors and the whole loop with fake AIs.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { getEventListeners } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const research = require('../src/research');
const machine = require('../src/machine');
const templates = require('../src/templates');
const { FloorStore } = require('../src/floors');
const { Workspace } = require('../src/workspace');

const unix = process.platform !== 'win32';
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const T = [{ key: 'brake_distance', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }, { key: 'reward', label: '平均奖励', op: '>=', target: 200, unit: '' }];

test('quota relay excludes a past analyst saved under its old provider name and records the actual review model', async t => {
  const calls = [];
  const dir = temp('sa-review-relay-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new research.Research({ dir, who: () => ({ checker: 'claude', model: 'opus' }),
    relay: () => ({ candidates: ['antigravity', 'deepseek'], modelFor: () => 'deepseek/deepseek-v4-pro' }),
    runAI: async (id, _, { model }) => {
      calls.push([id, model]);
      if (id === 'claude') throw Error('quota exceeded');
      return { output: research.MARKS.critique.join('\n{"verdict":"ok","problems":[]}\n'), model: null };
    } });
  const state = engine.create('q', dir, '复核刹车实验');
  state.rounds.push({ n: 1, conclusion: { by: 'gemini' } });
  const result = await engine._ai('critique', '', { state });
  assert.deepEqual(calls, [['claude', 'opus'], ['deepseek', 'deepseek/deepseek-v4-pro']]);
  assert.deepEqual([result.provider, result.model], ['deepseek', null]);
});

test('a reviewer that ends without its marked report is replaced by the next AI', async t => {
  const calls = [];
  const dir = temp('sa-review-noreport-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new research.Research({ dir, who: () => ({ checker: 'antigravity', model: 'neon' }),
    relay: () => ({ candidates: ['antigravity', 'deepseek'], modelFor: () => 'deepseek/deepseek-v4-flash' }),
    runAI: async id => {
      calls.push(id);
      if (id === 'antigravity') return { output: '我先运行一条命令看看文件。', model: null };
      return { output: research.MARKS.critique.join('\n{"verdict":"ok","problems":[]}\n'), model: null };
    } });
  const state = engine.create('q', dir, '复核刹车实验');
  state.rounds.push({ n: 1, conclusion: { by: 'codex' } });
  const result = await engine._ai('critique', '', { state });
  assert.deepEqual(calls, ['antigravity', 'deepseek']);
  assert.equal(result.provider, 'deepseek');
  assert.match(state.log.at(-1).text, /我先运行一条命令/);
});

test('training polls release their abort listeners and cancel only the recorded job', async t => {
  const dir = temp('training-poll-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const controller = new AbortController(), listeners = [], cancelled = [];
  const gpu = { id: 'g', name: '实验机' };
  const engine = new research.Research({
    dir, pollMs: 1, machineStore: { get: () => gpu },
    machines: {
      claim: () => true, release() {},
      async status() {
        listeners.push(getEventListeners(controller.signal, 'abort').length);
        if (listeners.length === 20) controller.abort();
        return { alive: true, done: false, exits: {}, tail: '' };
      },
      async cancel(_, job) { cancelled.push(job.token); return 'cancelled'; },
    },
  });
  const state = engine.create('r', dir, '轮询任务');
  Object.assign(state, { confirmed: true, machine: gpu.id, roadmap: { thresholds: [] },
    rounds: [{ n: 0, step: 'run', run: { job: { token: 'this-slot', dir: '.super-agent-run/this-slot' }, config: gpu } }] });
  engine._workspace = async () => ({});
  await assert.rejects(engine._run(state, gpu, controller.signal), /已停止/);
  assert.equal(Math.max(...listeners), 0);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  assert.deepEqual(cancelled, ['this-slot']);
});

test('templates: research has do/check/wait steps, every check checks a do; words are filled in and empty lines left out', () => {
  const t = templates.load('research');
  assert.deepEqual(t.steps.map(s => s.kind), ['do', 'do', 'check', 'wait', 'do', 'check']);
  const words = templates.say(t, 'roadmap', { goal: '刹车更稳', stairs: '' });
  assert.match(words, /刹车更稳/);
  assert.doesNotMatch(words, /\{\{/);
  assert.throws(() => templates.load('../x'), /没有这种模板/);
});

test('judge: numbers decide, a missing metric does not pass; best round = most thresholds met, then closest', () => {
  const v = research.judge(T, { brake_distance: 0.42, reward: 150 });
  assert.deepEqual(v.map(x => x.pass), [true, false]);
  assert.equal(research.judge(T, {})[0].pass, false);
  const state = { rounds: [{ n: 0, verdict: research.judge(T, { brake_distance: 0.9, reward: 100 }) },
    { n: 1, verdict: research.judge(T, { brake_distance: 0.45, reward: 120 }) }, { n: 2, verdict: research.judge(T, { brake_distance: 0.6, reward: 190 }) }] };
  assert.equal(research.best(state).n, 1);
  assert.match(research.verdictLines(v), /刹车距离：0\.42 米（门槛 ≤ 0\.5），过了/);
});

test('nextAction: roadmap, confirm, baseline, the steps, auto rounds on an own machine, ask on a paid one', () => {
  const base = { status: 'idle', roadmap: null, confirmed: false, rounds: [], sinceUser: 0, autoRounds: 3 };
  assert.deepEqual(research.nextAction(base), { kind: 'ai', step: 'roadmap' });
  assert.deepEqual(research.nextAction({ ...base, roadmap: {} }), { kind: 'ask', ask: 'roadmap' });
  const ready = { ...base, roadmap: {}, confirmed: true };
  assert.equal(research.nextAction(ready).kind, 'begin');
  assert.equal(research.nextAction(ready).n, 0);
  const round = step => ({ ...ready, rounds: [{ n: 1, step }] });
  assert.deepEqual(research.nextAction(round('review')), { kind: 'ai', step: 'review' });
  assert.deepEqual(research.nextAction(round('run')), { kind: 'run' });
  assert.deepEqual(research.nextAction(round('run'), { paid: true }), { kind: 'ask', ask: 'paid' });
  const decided = sinceUser => ({ ...ready, sinceUser, rounds: [{ n: 1, step: 'decided', passed: false,
    conclusion: { options: [{ title: 'a', what: 'x' }, { title: 'b', what: 'y' }], recommended: 1 } }] });
  assert.deepEqual(research.nextAction(decided(2)), { kind: 'begin', n: 2, plan: { title: 'b', what: 'y' }, auto: true });
  assert.deepEqual(research.nextAction(decided(3)), { kind: 'ask', ask: 'choose' });
  assert.deepEqual(research.nextAction(decided(0), { paid: true }), { kind: 'ask', ask: 'choose' });
  assert.deepEqual(research.nextAction({ ...ready, rounds: [{ n: 1, step: 'decided', passed: true }] }), { kind: 'finish' });
});

test('parsers: the roadmap needs thresholds; a conclusion needs options; verdicts are ok or changes with problems', () => {
  const wrap = (m, v) => m[0] + '\n' + JSON.stringify(v) + '\n' + m[1];
  const rm = research.parseRoadmap(wrap(research.MARKS.roadmap, { goal: 'g', thresholds: [{ key: 'brake_distance', op: '≤', target: '0.5' }], train: 't', eval: 'e' }));
  assert.equal(rm.thresholds[0].op, '<=');
  assert.equal(rm.thresholds[0].target, 0.5);
  assert.throws(() => research.parseRoadmap(wrap(research.MARKS.roadmap, { goal: 'g', thresholds: [] })), /没有指标门槛/);
  assert.throws(() => research.parseRoadmap(wrap(research.MARKS.roadmap, { thresholds: [{ key: 'a b', op: '<=', target: 1 }] })), /key/);
  assert.throws(() => research.parseVerdict(wrap(research.MARKS.review, { verdict: 'changes', problems: [] }), research.MARKS.review), /没有写要改什么/);
  const c = research.parseConclusion(wrap(research.MARKS.analyze, { conclusion: 'c', options: [{ title: 'a', what: 'x' }], recommended: 5 }));
  assert.equal(c.recommended, 0);
});

test('machine: settings are checked; the ssh line is one argument after cd; Windows quotes; metrics are numbers only', () => {
  assert.throws(() => machine.normalize({ kind: 'ssh', name: 'gpu', host: '-oProxyCommand=x', folder: '/x' }), /地址/);
  assert.throws(() => machine.normalize({ kind: 'ssh', name: 'gpu', host: 'me@gpu', folder: 'C:\\a"b', os: 'windows' }), /符号/);
  const linux = machine.normalize({ kind: 'ssh', name: 'gpu', host: 'me@gpu-pc', folder: "/home/me/tita's", port: '2222' });
  assert.equal(linux.port, 2222);
  assert.equal(machine.remoteLine(linux, 'python train.py'), "cd '/home/me/tita'\\''s' && python train.py");
  const win = machine.normalize({ kind: 'ssh', name: 'win', host: 'me@win-gpu', folder: 'C:/Users/me/tita', os: 'windows' });
  assert.equal(machine.remoteLine(win, 'python train.py'), 'cd /d "C:\\Users\\me\\tita" && python train.py');
  const m = machine.readMetrics(JSON.stringify({ metrics: { brake_distance: 0.4, bad: 'x', 'a b': 1 }, curves: { reward: Array.from({ length: 1000 }, (_, i) => [i, i * 2]) }, extra: 1 }));
  assert.deepEqual(m.metrics, { brake_distance: 0.4 });
  assert.equal(m.curves.reward.length, 240);
  assert.deepEqual(m.curves.reward[239], [999, 1998]);
  assert.match(machine.sshWords('me@gpu: Permission denied (publickey).'), /钥匙/);
});

test('machine (ssh): a background job; ssh and scp get BatchMode, the port and the folder; status is read back', { skip: !unix }, async () => {
  const calls = [];
  const fakeSpawn = (file, args) => {
    calls.push([file, ...args]);
    const { EventEmitter } = require('node:events');
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    setImmediate(() => {
      const last = args[args.length - 1];
      if (file === 'scp' && last.endsWith('super_agent_metrics.json')) fs.writeFileSync(last, '{"metrics":{"x":1},"seed":7}');
      child.stdout.emit('data', /status\.sh$/.test(last) ? 'EXIT train 0\nEXIT eval 0\nDONE\n---LOG\nepoch 9\n' : 'ok\n');
      child.emit('close', 0);
    });
    return child;
  };
  const ms = new machine.Machines({ spawnFn: fakeSpawn });
  const gpu = machine.normalize({ kind: 'ssh', name: 'gpu', host: 'me@gpu', folder: '/srv/tita', port: 2200 });
  await ms.send(gpu, [{ path: 'source/rewards.py', data: Buffer.from('x') }]);
  assert.deepEqual(calls[0].slice(0, 3), ['ssh', '-o', 'BatchMode=yes']);
  assert.ok(calls[0].includes('2200'));
  assert.equal(calls[0][calls[0].length - 1], "cd '/srv/tita' && mkdir -p 'source'");
  assert.equal(calls[1][0], 'scp');
  assert.ok(calls[1].includes('-P') && calls[1].includes('BatchMode=yes'));
  assert.equal(calls[1][calls[1].length - 1], 'me@gpu:/srv/tita/source/rewards.py');
  calls.length = 0;
  const job = await ms.start(gpu, { token: 'q1-1-abcdef', commands: [{ name: 'train', command: 'python train.py --headless' }, { name: 'eval', command: 'python super_agent_eval.py' }] });
  assert.ok(calls.some(c => c[0] === 'scp' && c[c.length - 1] === 'me@gpu:/srv/tita/.super-agent-run/q1-1-abcdef/run.sh'));
  assert.match(calls[calls.length - 1][calls[calls.length - 1].length - 1], /^cd '\/srv\/tita' && \{ \(if command -v setsid .*nohup sh \.super-agent-run\/q1-1-abcdef\/run\.sh/);
  const script = ms.scripts(gpu, 'q1-1-abcdef', [{ name: 'train', command: 'python train.py' }, { name: 'eval', command: 'python e.py' }], '/srv/tita').files[0].data.toString();
  assert.match(script, /\( python train\.py \) > \.super-agent-run\/q1-1-abcdef\/train\.log 2>&1/);
  assert.match(script, /rm -f super_agent_metrics\.json/);
  const st = await ms.status(gpu, job);
  assert.deepEqual(st, { done: true, alive: false, expired: false, leaseError: false, elapsedMs: null, exits: { train: 0, eval: 0 }, tail: 'epoch 9\n' });
  const got = await ms.metrics(gpu);
  assert.deepEqual(got, { metrics: { x: 1 }, curves: {}, seed: 7 });
  const win = machine.normalize({ kind: 'ssh', name: 'win', host: 'me@win', folder: 'C:/tita', os: 'windows', paid: true, price: 3.5, maxHours: 6 });
  assert.equal(win.maxHours, 6);
  const cmd = ms.scripts(win, 'q1-1-abcdef', [{ name: 'train', command: 'python train.py' }], win.folder).files[0].data.toString();
  assert.match(cmd, /cd \/d "C:\\tita" \|\| exit \/b 1\r\n/);
  assert.match(cmd, /cmd \/s \/c \^"python train\.py\^" > "\.super-agent-run\\q1-1-abcdef\\train\.log" 2>&1/);
  await assert.rejects(() => ms.send(gpu, [{ path: '../x', data: Buffer.from('') }]), /路径不对/);
  await assert.rejects(() => ms.start(gpu, { token: 'q1-1-abcdef', commands: [{ name: 'train', command: 'a\nb' }] }), /换行/);
});

test('floors: a project without floors has one build floor; add shells on top; finishing hands up a package; only shells can go', () => {
  const dir = temp('sa-floors-');
  const store = new FloorStore(path.join(dir, 'floors.json'));
  const one = store.list('/p', ['r1', 'r2']);
  assert.equal(one.length, 1);
  assert.deepEqual(one[0].requests, ['r1', 'r2']);
  const [survey, lab, paper] = store.add('/p', [{ template: 'survey', goal: '看看别人怎么做刹车' }, { template: 'research', goal: '1 米/秒刹车更稳' }, { template: 'writing' }], { requestIds: ['r1', 'r2'] });
  let floors = store.list('/p', ['r1', 'r2']);
  assert.deepEqual(floors.map(f => [f.level, f.template, f.state]), [[1, 'build', 'active'], [2, 'survey', 'shell'], [3, 'research', 'shell'], [4, 'writing', 'shell']]);
  store.assign('/p', lab, 'r3', { requestIds: ['r1', 'r2'] });
  assert.equal(store.floorOf('/p', 'r3').id, lab);
  assert.equal(store.list('/p', ['r1', 'r2', 'r3'])[2].state, 'active');
  assert.throws(() => store.remove('/p', lab), /毛坯层/);
  store.finish('/p', lab, { template: 'research', goal: '刹车', best: { n: 2, title: '加大刹车奖励', plan: 'x', metrics: { brake_distance: 0.41 }, curves: [], conclusion: '好' }, deadEnds: [], thresholds: [] }, '最好的一轮：第 2 轮');
  assert.match(store.stairs('/p', paper), /研究层（研究实验）的结论】\n最好的一轮：第 2 轮/);
  const room = store.room('/p', paper);
  assert.equal(room.length, 1);
  assert.equal(room[0].package.best.metrics.brake_distance, 0.41);
  store.remove('/p', survey);
  assert.equal(store.list('/p', ['r1', 'r2', 'r3']).length, 3);
});

test('the whole loop with fake AIs and a local machine: baseline, two automatic rounds, thresholds met, handoff', { skip: !unix || !hasGit }, async () => {
  const root = temp('sa-research-');
  const project = path.join(root, 'tita'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'rewards.py'), 'BRAKE = 1.0\n');
  // The "training" reads BRAKE from rewards.py; the "evaluation" writes the metrics: a bigger brake reward, a shorter distance.
  const train = 'echo training >> train.log';
  const evalCmd = "python3 -c \"import re,json;b=float(re.search(r'BRAKE = ([0-9.]+)',open('rewards.py').read()).group(1));"
    + "json.dump({'metrics':{'brake_distance':round(0.9/b,3),'reward':150+30*b},'curves':{'reward':[[0,10],[100,150+30*b]]}},open('super_agent_metrics.json','w'))\"";
  const prompts = [];
  let bump = 1;
  const runAI = async (provider, prompt, { mode, model, cwd, activity }) => {
    prompts.push({ provider, mode, prompt, model, step: activity.step });
    const m = (marks, v) => marks[0] + '\n' + JSON.stringify(v) + '\n' + marks[1];
    if (prompt.includes(research.MARKS.roadmap[0])) {
      assert.ok(fs.existsSync(path.join(cwd, 'rewards.py')));   // a read-only copy of the project
      return m(research.MARKS.roadmap, { goal: '刹车距离 ≤ 0.5 米', thresholds: T, train, eval: evalCmd, notes: '看懂了' });
    }
    if (prompt.includes(research.MARKS.change[0])) {
      assert.equal(mode, 'write');
      if (prompt.includes('第 0 轮（基线）')) fs.writeFileSync(path.join(cwd, 'super_agent_eval.py'), '# eval\n');
      else { bump += 0.5; fs.writeFileSync(path.join(cwd, 'rewards.py'), 'BRAKE = ' + bump + '\n'); }
      return m(research.MARKS.change, { summary: '把刹车奖励调到 ' + bump });
    }
    if (prompt.includes(research.MARKS.review[0])) return m(research.MARKS.review, { verdict: 'ok', problems: [] });
    if (prompt.includes(research.MARKS.analyze[0])) {
      assert.match(prompt, /软件按数字判的|按门槛判过了/);
      return m(research.MARKS.analyze, { conclusion: '刹车距离在变短', options: [{ title: '再加大刹车奖励', what: '奖励 +0.5' }, { title: '换学习率', what: 'lr 减半' }], recommended: 0 });
    }
    if (prompt.includes(research.MARKS.critique[0])) return m(research.MARKS.critique, { verdict: 'ok', problems: ['只跑了一个随机种子'] });
    throw new Error('unexpected prompt');
  };
  const store = new machine.MachineStore(path.join(root, 'machines.json'));
  const local = store.put({ kind: 'local', name: '这台电脑', folder: '' });
  const finished = [];
  const notes = [];
  const { ResearchOffices } = require('../src/research-offices');
  const { Cells } = require('../src/score-cells');
  const { modelFor } = require('../src/providers');
  const cells = new Cells(path.join(root, 'scores.json'));
  const runner = { provider: 'deepseek', model: modelFor('deepseek', 'light') };
  const offices = new ResearchOffices({ settings: { roles: { plan: 'claude' } },
    agents: () => ['claude', 'codex', 'antigravity', 'deepseek'].map(id => ({ id })), grades: () => cells });
  const r = new research.Research({ dir: path.join(root, 'research'), runAI, who: (author, step) => offices.roundJob(author, step),
    manager: { context: () => '', grade: offices.grade.bind(offices) },
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: d => Workspace.discard(d), machines: new machine.Machines(), machineStore: store, pollMs: 30,
    notes: async (req, round) => notes.push(round.n), finished: async (req, h) => finished.push(h) });
  r.create('q1', project, '让 tita 在 1 米/秒下刹车更稳');
  await r.start('q1');
  let v = r.view('q1');
  assert.equal(v.ask.kind, 'roadmap');
  assert.equal(v.roadmap.thresholds.length, 2);
  r.confirm('q1', { machine: local.id, autoRounds: 3 });
  await r.start('q1');
  v = r.view('q1');
  // baseline: 0.9 / 1.0; round 1: 0.6 / 1.5; round 2: 0.45 / 2.0 (reward 210): both met, done after 2 automatic rounds
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  assert.deepEqual(v.rounds.map(x => x.verdict.map(t => t.value)), [[0.9, 180], [0.6, 195], [0.45, 210]]);
  assert.equal(v.sinceUser, 2);
  assert.deepEqual(notes, [0, 1, 2]);
  assert.equal(finished[0].best.n, 2);
  assert.equal(finished[0].best.metrics.brake_distance, 0.45);
  const calls = step => prompts.filter(p => p.step === step).map(p => [p.provider, p.model]);
  const lead = ['codex', 'gpt-6.3-astra'], reviewer = ['antigravity', modelFor('antigravity', 'hard')];
  assert.deepEqual(calls('roadmap'), [lead]);
  assert.deepEqual(calls('change'), Array(3).fill([runner.provider, runner.model]));
  assert.deepEqual(calls('review'), Array(3).fill(reviewer));
  assert.deepEqual(calls('analyze'), Array(3).fill(lead));
  assert.deepEqual(calls('critique'), Array(3).fill(reviewer));
  assert.deepEqual(calls('mock-review').map(c => c[0]), [reviewer[0]]); // another AI reviewed the roadmap before the card
  assert.equal(v.methodology.audit.mockReview.status, 'unavailable'); // its reply did not parse: recorded, the floor went on
  assert.equal(prompts.length, 14); // the three training runs did not call a model
  assert.equal(v.who.maker, v.roadmap.by);
  assert.deepEqual([v.rounds[2].critique.by, v.rounds[2].critique.model], reviewer);
  const scores = Object.fromEntries(cells.report().map(c => [c.kind, c]));
  assert.deepEqual([scores.research.role, scores.research.accepted.success], ['plan', 1]);
  assert.deepEqual([scores.execution.role, scores.execution.first.success, scores.execution.first.failure], ['do', 3, 0]);
  for (const kind of ['config-review', 'result-review']) {
    assert.deepEqual([scores[kind].role, scores[kind].first.unknown, scores[kind].first.success], ['review', 3, 0]);
  }
  assert.equal(fs.readFileSync(path.join(project, 'rewards.py'), 'utf8'), 'BRAKE = 1.0\n');   // the user's folder is never changed
});

test('the loop stops after the automatic rounds, and a crash goes back to the AI once', { skip: !unix || !hasGit }, async () => {
  const root = temp('sa-research2-');
  const project = path.join(root, 'tita'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'cfg.txt'), 'ok\n');
  let crashes = 0;
  const m = (marks, v) => marks[0] + '\n' + JSON.stringify(v) + '\n' + marks[1];
  const runAI = async (provider, prompt, { cwd }) => {
    if (prompt.includes(research.MARKS.roadmap[0])) {
      return m(research.MARKS.roadmap, { goal: 'g', thresholds: [T[0]], train: 'test -f crash && exit 3 || true', eval: "echo '{\"metrics\":{\"brake_distance\":0.8}}' > super_agent_metrics.json" });
    }
    if (prompt.includes(research.MARKS.change[0])) {
      if (prompt.includes('跑崩了')) { crashes += 1; fs.rmSync(path.join(cwd, 'crash'), { force: true }); }
      else if (prompt.includes('做第 1 轮实验')) fs.writeFileSync(path.join(cwd, 'crash'), '');
      fs.appendFileSync(path.join(cwd, 'cfg.txt'), 'x\n');
      return m(research.MARKS.change, { summary: '改了' });
    }
    if (prompt.includes(research.MARKS.review[0])) return m(research.MARKS.review, { verdict: 'ok', problems: [] });
    if (prompt.includes(research.MARKS.analyze[0])) return m(research.MARKS.analyze, { conclusion: '没变', options: [{ title: 'a', what: 'x' }], recommended: 0 });
    return m(research.MARKS.critique, { verdict: 'ok', problems: [] });
  };
  const store = new machine.MachineStore(path.join(root, 'machines.json'));
  const local = store.put({ kind: 'local', name: '这台电脑', folder: '' });
  const r = new research.Research({ dir: path.join(root, 'research'), runAI, who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: d => Workspace.discard(d), machines: new machine.Machines(), machineStore: store, pollMs: 30 });
  r.create('q2', project, 'g');
  await r.start('q2');
  r.confirm('q2', { machine: local.id, autoRounds: 2 });
  await r.start('q2');
  let v = r.view('q2');
  assert.equal(v.ask.kind, 'choose');
  assert.equal(v.rounds.length, 3);   // baseline + 2 automatic rounds
  assert.equal(crashes, 1);
  r.choose('q2', { title: '我的想法', what: '把 cfg 改回去' });
  assert.equal(r.view('q2').next.kind, 'begin');
  // a paid machine asks before the run
  const cloud = store.put({ kind: 'local', name: '租的', folder: '', paid: true });
  r.confirm('q2', { machine: cloud.id });
  await r.start('q2');
  v = r.view('q2');
  assert.equal(v.ask.kind, 'paid');
  assert.equal(v.quote, null);
  assert.throws(() => r.approveRun('q2'), /报价/);
  store.put({ ...cloud, price: 2 });
  v = r.view('q2');
  assert.match(v.ask.words, /「租的」上跑.*预计约 1 分钟.*最多跑 8 小时.*¥16.*只对这一轮有效/);
  store.put({ ...cloud, price: 3 });
  assert.throws(() => r.approveRun('q2', v.quote.version), /报价/);
  r.approveRun('q2', r.view('q2').quote.version);
  await r.start('q2');
  v = r.view('q2');
  assert.equal(v.ask.kind, 'choose');
  const last = v.rounds[v.rounds.length - 1];
  assert.match(last.trace.commit, /^[0-9a-f]{40}$/);   // what a later check can retrace: version, commands, where the data is
  assert.equal(last.trace.commands.train, 'test -f crash && exit 3 || true');
  assert.match(last.trace.metricsFile, /super_agent_metrics\.json$/);
});

test('a training that is still running when the app restarts is picked up again, not started over', { skip: !unix || !hasGit }, async () => {
  const root = temp('sa-research3-');
  const project = path.join(root, 'tita'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'cfg.txt'), 'ok\n');
  const gate = path.join(root, 'go');
  const m = (marks, v) => marks[0] + '\n' + JSON.stringify(v) + '\n' + marks[1];
  const runAI = async (provider, prompt) => {
    if (prompt.includes(research.MARKS.roadmap[0])) return m(research.MARKS.roadmap, { goal: 'g', thresholds: [T[0]],
      train: "echo started >> runs.txt; while [ ! -f '" + gate + "' ]; do sleep 0.05; done", eval: "echo '{\"metrics\":{\"brake_distance\":0.3}}' > super_agent_metrics.json" });
    if (prompt.includes(research.MARKS.change[0])) return m(research.MARKS.change, { summary: '写了评估脚本' });
    if (prompt.includes(research.MARKS.review[0])) return m(research.MARKS.review, { verdict: 'ok', problems: [] });
    if (prompt.includes(research.MARKS.analyze[0])) return m(research.MARKS.analyze, { conclusion: '达标', options: [{ title: 'a', what: 'x' }], recommended: 0 });
    return m(research.MARKS.critique, { verdict: 'ok', problems: [] });
  };
  const store = new machine.MachineStore(path.join(root, 'machines.json'));
  const local = store.put({ kind: 'local', name: '这台电脑', folder: '' });
  const make = () => new research.Research({ dir: path.join(root, 'research'), runAI, who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: d => Workspace.discard(d), machines: new machine.Machines(), machineStore: store, pollMs: 30 });
  const first = make();
  first.create('q3', project, 'g');
  await first.start('q3');
  first.confirm('q3', { machine: local.id });
  const running = first.start('q3');
  const ws = Workspace.for(path.join(root, 'work'), 'q3');
  for (let i = 0; i < 200 && !fs.existsSync(path.join(ws.files, 'runs.txt')); i++) await new Promise(res => setTimeout(res, 25));
  assert.ok(fs.existsSync(path.join(ws.files, 'runs.txt')));
  // the app goes away: its loop is gone, the job on the machine is not
  const state = first.get('q3');
  assert.equal(state.rounds[0].step, 'run');
  assert.ok(state.rounds[0].run.job.token);
  const second = make();   // a restarted app reads the same state
  const resumed = second.start('q3');
  fs.writeFileSync(gate, '');
  await resumed;
  await running.catch(() => {});
  assert.equal(second.view('q3').status, 'done');
  assert.equal(fs.readFileSync(path.join(ws.files, 'runs.txt'), 'utf8'), 'started\n');   // trained once, not started over
});

test('a rented Unix job stops at its approved duration while the desktop is offline', { skip: !unix }, async t => {
  const folder = temp('sa-rental-');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const machines = new machine.Machines();
  const rented = machine.normalize({ kind: 'local', name: '测试租机', folder, paid: true, price: 2, maxHours: 0.0001 });
  const job = await machines.start(rented, { token: 'rental-abcdef', commands: [
    { name: 'train', command: 'sleep 1 && touch after-deadline' }, { name: 'eval', command: 'touch evaluated' },
  ] });
  // No polling or desktop-side cancel until after the command would have finished.
  await new Promise(resolve => setTimeout(resolve, 1400));
  const status = await machines.status(rented, job);
  assert.equal(status.done, true);
  assert.equal(status.expired, true);
  assert.ok(status.elapsedMs >= 300);
  assert.equal(fs.existsSync(path.join(folder, 'after-deadline')), false);
  assert.equal(fs.existsSync(path.join(folder, 'evaluated')), false);
});

test('only the job process and its status files attest liveness and completion', { skip: !unix }, async t => {
  const folder = temp('sa-heartbeat-');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const machines = new machine.Machines();
  const own = machine.normalize({ kind: 'local', name: '本机', folder });
  const dir = '.super-agent-run/quiet-job';
  fs.mkdirSync(path.join(folder, dir), { recursive: true });
  fs.writeFileSync(path.join(folder, dir, 'train.log'), 'training output\nDONE\nEXIT eval 0\nALIVE\n');
  const job = { token: 'quiet-job', dir, folder, pid: null };
  const missing = await machines.status(own, job);
  assert.equal(missing.alive, false);
  assert.equal(missing.done, false);
  assert.deepEqual(missing.exits, {});
  assert.equal((await machines.status(own, { ...job, pid: process.pid })).alive, true);
});

test('a job whose process died without writing done is reported gone, not running', { skip: !unix }, async t => {
  const folder = temp('sa-gone-');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const machines = new machine.Machines();
  const own = machine.normalize({ kind: 'local', name: '本机', folder });
  const dir = '.super-agent-run/lost-job';
  fs.mkdirSync(path.join(folder, dir), { recursive: true });
  const dead = require('node:child_process').spawnSync('sh', ['-c', 'echo $$']).stdout.toString().trim();
  const st = await machines.status(own, { token: 'lost-job', dir, folder, pid: Number(dead) });
  assert.equal(st.alive, false);
  assert.equal(st.gone, true);
  fs.writeFileSync(path.join(folder, dir, 'done'), 'done\n');
  assert.equal((await machines.status(own, { token: 'lost-job', dir, folder, pid: Number(dead) })).gone, undefined);
});

test('Linux: a zombie still accepts signal zero but no longer holds a training slot', { skip: process.platform !== 'linux' }, async t => {
  const folder = temp('sa-zombie-');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  // The parent waits for exit without reaping, then reaps on EOF. No timing assumption about SIGCHLD.
  const parent = require('node:child_process').spawn(process.env.SUPER_AGENT_PYTHON || 'python3', ['-c', [
    'import os, sys',
    'pid = os.fork()',
    'if not pid: os._exit(0)',
    'os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT)',
    'print(pid, flush=True)',
    'sys.stdin.read()',
    'os.waitpid(pid, 0)',
  ].join('\n')]);
  const closed = require('node:events').once(parent, 'close');
  try {
    const [line] = await require('node:events').once(parent.stdout, 'data');
    const pid = Number(line);
    assert.equal(process.kill(pid, 0), true);
    const status = await new machine.Machines().status({ kind: 'local' }, { folder, dir: 'job', pid });
    assert.equal(status.alive, false);
    assert.equal(status.gone, true);
  } finally {
    parent.stdin.end();
    await closed;
  }
});

test('cancel signals once, rechecks delayed exit locally and over SSH, and requires proof', async () => {
  for (const kind of ['local', 'ssh']) {
    const runner = new machine.Machines();
    let sent = 0, probes = 0;
    runner.endLocal = runner._cancel = async () => { sent++; };
    runner._status = async () => {
      if (++probes === 1) return { alive: true };
      if (probes === 2) throw new Error('temporary loss of contact');
      return kind === 'local' ? { gone: true } : { done: true };
    };
    assert.equal(await runner.cancel({ kind }, { token: 'same' }), 'cancelled');
    assert.deepEqual([sent, probes], [1, 3]);
  }
  const runner = new machine.Machines();
  runner._cancel = async () => {};
  runner._status = async () => ({ unverifiable: true, gone: true });
  assert.equal(await runner.cancel({ kind: 'ssh' }, { token: 'lost' }), 'stop_unknown');
});

test('start abort releases an unlaunched slot but retains a remote job after dispatch', async t => {
  const dir = temp('sa-start-abort-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const phase of ['local', 'empty', 'no-pid', 'upload', 'dispatched', 'batch']) {
    const controller = new AbortController(), runner = new machine.Machines();
    const target = { id: 'm', kind: ['upload', 'dispatched'].includes(phase) ? 'ssh' : 'local', host: 'gpu', folder: dir, name: '训练机' };
    let releases = 0, cancels = 0;
    runner.send = async () => { if (phase === 'upload') controller.abort(); };
    runner.exec = async () => { controller.abort(); controller.signal.throwIfAborted(); };
    const machines = {
      store: { ledger: { begin() {} } }, claim: () => true, release: () => { releases++; },
      isolate: async m => m, send: async () => {},
      start: async (m, options) => {
        if (m.kind === 'local') controller.abort();
        if (phase === 'empty') return undefined;
        if (phase === 'no-pid') return { token: options.token, pid: null };
        return runner.start(m, options);
      },
      cancel: async () => { cancels++; return 'stop_unknown'; },
    };
    const engine = new research.Research({ dir, machineStore: { get: () => target }, machines, swarmFor: () => 2 });
    engine._workspace = async () => ({ files: dir, base: () => ({ commit: 'a' }), changesBetween: async () => ({ files: [] }) });
    const state = engine.create(phase, dir, '中止开跑');
    const round = { n: 1, step: 'run', change: { commit: 'b' }, batchSeeds: phase === 'batch' ? [1, 2] : undefined };
    Object.assign(state, { machine: target.id, roadmap: { train: 'true', eval: 'true', thresholds: [] }, rounds: [round] });
    await assert.rejects(engine._run(state, target, controller.signal), e => e.name === 'AbortError' || e.aborted || e.code === 'stop_unknown');
    const holder = round.run.batch?.[0] || round.run;
    if (phase === 'dispatched') {
      assert.equal(holder.status, 'stop_unknown');
      assert.ok(holder.job.token && holder.job.dir);
      assert.deepEqual([releases, cancels], [0, 1]);
    } else {
      assert.deepEqual([releases, cancels], [1, 0], phase);
      assert.equal(holder.job, null);
      assert.equal(holder.status, 'cancelled');
    }
  }
});

test('a training process that vanished is rerun once on an own machine, and stops with a plain reason after that', async t => {
  const dir = temp('training-gone-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const own = { id: 'g', name: '这台电脑' };
  const engine = new research.Research({
    dir, pollMs: 1, machineStore: { get: () => own },
    machines: { claim: () => true, release() {}, async status() { return { alive: false, gone: true, done: false, exits: {}, tail: '' }; }, async cancel() {} },
  });
  const state = engine.create('g1', dir, '进程丢了');
  Object.assign(state, { confirmed: true, machine: own.id, roadmap: { thresholds: [] },
    rounds: [{ n: 1, step: 'run', fixes: 0, run: { startedAt: 0, job: { token: 'lost-1' }, config: own } }] });
  engine._workspace = async () => ({});
  await engine._run(state, own, new AbortController().signal);
  const r = state.rounds[0];
  assert.equal(r.run.job, null);
  assert.equal(r.step, 'run');   // the loop starts the round again
  assert.match(state.log.at(-1).text, /训练进程已经不在了.*自动重跑/);
  r.run.job = { token: 'lost-2' };
  await assert.rejects(engine._run(state, own, new AbortController().signal), /训练进程已经不在了.*接着做/);
  assert.equal(r.run.job, null);
});

test('a metrics file with one row per seed counts each seed, and fills a missing top-level metric with their mean', () => {
  const data = machine.readMetrics(JSON.stringify({ runs: [
    { seed: 0, metrics: { mean_reward: 500 } }, { seed: 1, metrics: { mean_reward: 498.2 } }, { seed: 2, mean_reward: 488 },
    { seed: 2, mean_reward: 1 }, { seed: 'x', mean_reward: 3 } ] }));
  assert.deepEqual(data.seedRuns.map(s => s.seed), [0, 1, 2]);
  assert.equal(Math.round(data.metrics.mean_reward * 10) / 10, 495.4);
  const preflight = require('../src/research-preflight');
  assert.equal(preflight.validateMetricsContract(data, { thresholds: [], expectedSeed: 2 }).issues.some(i => i.code === 'seed-mismatch'), false);
  assert.equal(preflight.validateMetricsContract(data, { thresholds: [], expectedSeed: 7 }).issues.some(i => i.code === 'seed-mismatch'), true);
  assert.equal(machine.readMetrics(JSON.stringify({ metrics: { a: 1 }, seed: 3 })).seedRuns, undefined);
});

test('「目前最好」: when every threshold passes the main metric decides; seeds stay one trial each and reach the handoff', t => {
  // 2026-12-12 实测: every round passed, the score tied, and the first passing round stayed 「目前最好」
  const thresholds = [{ key: 'mean_reward', label: '平均奖励', op: '>=', target: 475 }, { key: 'steps', label: '训练步数', op: '<=', target: 1e6 }];
  const round = (n, reward, steps) => ({ n, step: 'decided', verdict: research.judge(thresholds, { mean_reward: reward, steps }) });
  const state = { roadmap: { thresholds }, rounds: [round(0, 480, 5e5), round(1, 499, 8e5), round(2, 490, 2e5), round(3, 300, 1e5)] };
  assert.equal(research.best(state).n, 1);
  state.rounds[2] = round(2, 499, 2e5);   // same reward: fewer steps wins
  assert.equal(research.best(state).n, 2);
  state.rounds.push(round(4, 520, 2e6));  // misses the steps threshold: never above a round that meets both
  assert.equal(research.best(state).n, 2);

  const seedRuns = [{ seed: 0, metrics: { mean_reward: 500, steps: 1e5 } }, { seed: 1, metrics: { mean_reward: 470, steps: 1e5 } },
    { seed: 2, metrics: { mean_reward: 490, steps: 1e5 } }];
  const dir = temp('sa-seeds-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new research.Research({ dir, runAI: async () => '', who: () => ({}) });
  const s = { request: 'r', goal: 'g', log: [], roadmap: { thresholds, targetSeeds: 5 },
    rounds: [{ n: 1, step: 'decided', trace: { seed: 0, commit: 'c1' }, data: { metrics: { mean_reward: 486.7, steps: 1e5 }, seedRuns, curves: {} },
      run: { ok: true, job: { token: 'a' } }, verdict: research.judge(thresholds, { mean_reward: 486.7, steps: 1e5 }), title: 't' }] };
  engine._replicate(s);
  const r = s.rounds[0];
  assert.deepEqual(r.expertTrials.map(x => [x.seed, x.metrics.mean_reward]), [[0, 500], [1, 470], [2, 490]]);
  assert.equal([0, 1, 2].includes(r.nextSeed), false);
  r.step = 'decided'; r.verdict = research.judge(thresholds, { mean_reward: 486.7, steps: 1e5 });
  r.data = { metrics: { mean_reward: 480, steps: 1e5 }, curves: {} }; r.trace.seed = r.nextSeed;
  const h = research.handoff(s);
  assert.deepEqual(h.best.seeds.map(x => x.seed), [0, 1, 2, r.nextSeed]);
  assert.match(h.best.seedLines, /种子 0 = 500，种子 1 = 470，种子 2 = 490，种子 \d+ = 480；均值 485，标准差 12\.91，4 个种子/);
  assert.match(research.handoffText(h), /按种子分别实测/);
  const stat = require('../src/research-protocol').checkStatisticalSoundness(seedRuns.map(x => ({ seed: x.seed, mean_reward: x.metrics.mean_reward })), { metric: 'mean_reward' });
  assert.deepEqual(stat.perSeed.map(x => [x.seed, x.value]), [[0, 500], [1, 470], [2, 490]]);
});

test('05 verdict, handoff and paper agree on the mean and preserve the final raw measurement', () => {
  const thresholds = [{ key: 'score', label: '得分', target: 0.8, op: '>=', unit: '分' }];
  const mean = (1 + 0.8 + 0.65) / 3;
  const r = { n: 0, step: 'decided', data: { metrics: { score: 0.65 }, curves: {} }, title: '复现',
    verdict: research.judge(thresholds, { score: mean }), statisticsByMetric: { score: { uniqueSeeds: 3, mean } } };
  const state = { roadmap: { thresholds }, status: 'done', rounds: [r] };
  const floors = { room: () => [{ name: '研究层', floor: 'lab', template: 'research' }], floor: () => ({ requests: ['r'] }) };
  assert.equal(research.handoff(state).best.metrics.score, mean);
  assert.equal(research.handoff(state).method[0].metrics.score, mean);
  const evidence = require('../src/paper').evidence(floors, 'test', 'paper', { get: () => state });
  assert.match(evidence.facts.F1, /0\.816667分（3 个独立种子的均值）/);
  assert.doesNotMatch(Object.values(evidence.facts).join('\n'), /0\.65分/);
  assert.equal(r.data.metrics.score, 0.65);
});

test('05 confirmed mean preserves the original paper fact ID, and 08 partial delivery is explicit', () => {
  const floors = { room: () => [{ name: '研究层', floor: 'lab', template: 'research' }], floor: () => ({ requests: ['r'] }) };
  const r = { n: 0, step: 'decided', title: '实验', trace: { seed: 1 }, data: { metrics: { score: 0.9 }, curves: {} },
    verdict: [], comparison: { result: 'confirmed', mean: 0.8 } };
  const state = { status: 'done', rounds: [r], roadmap: { thresholds: [], optimization: { key: 'score' } } };
  const facts = () => require('../src/paper').evidence(floors, 'test', 'paper', { get: () => state },
    { factMap: { 'stat:r:0:score:正式验证的单次实测': 'F88' } }).facts;
  assert.match(facts().F88, /正式验证.*0\.8/);
  delete r.comparison;
  state.roadmap = { targetSeeds: 3, thresholds: [{ key: 'score', label: '得分', op: '>=', target: 0.8 }] };
  state.handoff = research.handoff(state);
  assert.match(Object.values(facts()).join('\n'), /复现未完成，已验证 1\/3/);
});

test('unverifiable probes interrupt loss evidence, never relaunch and retain an unconfirmed cancellation', async t => {
  const dir = temp('training-unverifiable-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = { id: 'remote', kind: 'ssh', name: '训练机' }, controller = new AbortController();
  let probes = 0, starts = 0;
  const engine = new research.Research({ dir, pollMs: 1, machineStore: { get: () => target },
    machines: { claim: () => true, release() {}, start: async () => { starts++; },
      async status() {
        probes++;
        if (probes === 2) return { unverifiable: true, gone: true };
        if (probes === 4) controller.abort();
        return { gone: probes < 4, done: false, alive: false, exits: {}, tail: '' };
      }, async cancel() { return 'stop_unknown'; } },
  });
  const state = engine.create('unknown', dir, '原任务');
  Object.assign(state, { confirmed: true, machine: target.id, roadmap: { thresholds: [] },
    rounds: [{ n: 1, step: 'run', fixes: 0, run: { startedAt: 0, job: { token: 'same', dir: '.super-agent-run/same' }, config: target } }] });
  engine._workspace = async () => ({});
  await assert.rejects(engine._run(state, target, controller.signal), e => e.code === 'stop_unknown');
  assert.equal(starts, 0);
  assert.equal(probes, 4);
  const run = engine.get('unknown').rounds[0].run;
  assert.equal(run.job.token, 'same');
  assert.equal(run.status, 'stop_unknown');
  assert.equal(await engine.dropTraining('unknown'), false);
  engine.machines.cancel = async () => {};
  assert.equal(await engine.dropTraining('unknown'), false, 'a missing receipt cannot establish cancellation');
  target.kind = 'local';
  await engine.leaveTrainings('unknown');
  assert.equal(engine.get('unknown').rounds[0].run.job.token, 'same');
});
