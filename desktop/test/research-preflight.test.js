'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const preflight = require('../src/research-preflight');
const protocol = require('../src/research-protocol');
const { Research, MARKS } = require('../src/research');
const { Workspace } = require('../src/workspace');
const { MachineStore, Machines } = require('../src/machine');

const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
const unix = process.platform !== 'win32';

function mkTemp(t, prefix = 'sa-preflight-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('checkSnapshot catches Python/JS/JSON syntax errors and conflict markers while skipping deleted and valid files', async t => {
  const dir = mkTemp(t);
  fs.writeFileSync(path.join(dir, 'good.py'), 'def ok():\n    return 1\n');
  fs.writeFileSync(path.join(dir, 'bad.py'), 'def broken(:\n    pass\n');
  fs.writeFileSync(path.join(dir, 'good.js'), 'const x = 1;\n');
  fs.writeFileSync(path.join(dir, 'bad.js'), 'const x = ;\n');
  fs.writeFileSync(path.join(dir, 'bad.json'), '{"a": }\n');
  fs.writeFileSync(path.join(dir, 'conflict.py'), '<<<<<<< HEAD\na = 1\n=======\na = 2\n>>>>>>> branch\n');

  const ok = await preflight.checkSnapshot(dir, [
    { path: 'good.py', status: 'M' },
    { path: 'good.js', status: 'A' },
    { path: 'gone.py', status: 'D' },
  ]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.problems, []);

  const bad = await preflight.checkSnapshot(dir, [
    { path: 'bad.py', status: 'M' },
    { path: 'bad.js', status: 'M' },
    { path: 'bad.json', status: 'M' },
    { path: 'conflict.py', status: 'M' },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.problems.length, 4);
  assert.ok(bad.problems.some(p => p.includes('bad.py') && p.includes('Python')));
  assert.ok(bad.problems.some(p => p.includes('bad.js') && p.includes('JS')));
  assert.ok(bad.problems.some(p => p.includes('bad.json') && p.includes('JSON')));
  assert.ok(bad.problems.some(p => p.includes('conflict.py') && p.includes('冲突')));
});

test('validateMetricsContract catches all 6 contract violations without misclassifying scientific failures', () => {
  const thresholds = [{ key: 'brake_distance', label: '刹车距离', op: '<=', target: 0.5, unit: 'm' }];

  // 1. Missing all threshold keys
  const missKey = preflight.validateMetricsContract({ metrics: { loss: 0.2 } }, { thresholds });
  assert.equal(missKey.ok, false);
  assert.deepEqual(missKey.issues.map(i => i.code), ['missing-thresholds']);

  // 1b. Some threshold keys missing (2026-12-11, a real run on the UCI heart data: brier_rf never written, the round read as 未达标)
  const two = [...thresholds, { key: 'reward', label: '奖励', op: '>=', target: 1, unit: '' }];
  const missSome = preflight.validateMetricsContract({ metrics: { brake_distance: 0.4 } }, { thresholds: two });
  assert.deepEqual(missSome.issues.map(i => i.code), ['missing-some-thresholds']);
  assert.match(missSome.issues[0].message, /reward/);

  // Valid scientific miss (brake_distance > target) MUST pass contract validation
  const sciMiss = preflight.validateMetricsContract({ metrics: { brake_distance: 0.85 } }, { thresholds });
  assert.equal(sciMiss.ok, true);

  // 2. Missing trials under confirmed protocol
  const titaProto = protocol.confirm({
    checkpoints: ['ckpt1'], trainingSeed: 42, evaluationSeed: 0,
    platform: 'simulation', environment: 'controlled',
    windows: [{ kind: 'stop', from: 0, to: 199 }, { kind: 'track', from: 200, to: 399, target: 1 }, { kind: 'stop', from: 400, to: 599 }],
  });
  const noTrials = preflight.validateMetricsContract({ metrics: { brake_distance: 0.4 } }, { thresholds, protocol: titaProto });
  assert.equal(noTrials.ok, false);
  assert.deepEqual(noTrials.issues.map(i => i.code), ['missing-protocol-trials']);

  // 3. Malformed tita-braking-v1 trials (599 steps + null sample -> 0 valid measurements)
  const badSamples = Array.from({ length: 600 }, (_, step) => ({ step, vx: 0, vy: 0, wz: 0 }));
  badSamples[10] = null;
  const badBatch = [
    { ...protocol.measure(titaProto, { checkpoint: 'ckpt1', initial: 1, mode: 'D', trainingSeed: 42, evaluationSeed: 0, survived: true, taskPass: true, samples: badSamples }), attempt: 'a1' },
    { ...protocol.measure(titaProto, { checkpoint: 'ckpt1', initial: 1, mode: 'S', trainingSeed: 42, evaluationSeed: 0, survived: true, taskPass: true, samples: badSamples.slice(0, 599) }), attempt: 'a1' },
  ];
  const badCoverage = protocol.manifest(titaProto, badBatch);
  const malformedTita = preflight.validateMetricsContract(
    { metrics: { brake_distance: 0.4 }, trials: [{}] },
    { thresholds, protocol: titaProto, coverage: badCoverage }
  );
  assert.equal(malformedTita.ok, false);
  assert.deepEqual(malformedTita.issues.map(i => i.code), ['malformed-protocol-trials']);
  assert.match(malformedTita.issues[0].message, /控制步/);

  // Valid protocol measurement where model fails threshold (status: 'below') passes contract even without summary metric
  const belowSamples = Array.from({ length: 600 }, (_, step) => ({ step, vx: 0.5, vy: 0, wz: 0 }));
  const belowBatch = [{
    ...protocol.measure(titaProto, { checkpoint: 'ckpt1', initial: 1, mode: 'D', trainingSeed: 42, evaluationSeed: 0, survived: true, taskPass: true, samples: belowSamples }),
    attempt: 'a1',
  }];
  const belowCoverage = protocol.manifest(titaProto, belowBatch);
  const validBelow = preflight.validateMetricsContract(
    { metrics: {}, trials: [{}] },
    { thresholds, protocol: titaProto, coverage: belowCoverage }
  );
  assert.equal(validBelow.ok, true);

  // 4. Malformed groups protocol
  const groupProto = protocol.confirm({ type: 'groups', groups: ['baseline', 'variant-a'] });
  const badGroupBatch = [{ ...protocol.measure(groupProto, { group: 'baseline', observations: {} }, thresholds), attempt: 'a1' }];
  const badGroup = preflight.validateMetricsContract(
    { metrics: { brake_distance: 0.4 }, trials: [{}] },
    { thresholds, protocol: groupProto, coverage: protocol.manifest(groupProto, badGroupBatch) }
  );
  assert.equal(badGroup.ok, false);
  assert.deepEqual(badGroup.issues.map(i => i.code), ['malformed-protocol-trials']);

  // 5. Fixed-budget comparison: missing budgetKey, mismatched budgetKey, missing objective
  const opt = { key: 'distance', direction: 'min', budgetKey: 'steps', budget: 20, rounds: 3, evaluationFiles: ['eval.js'] };
  const missBudget = preflight.validateMetricsContract({ metrics: { brake_distance: 0.4 } }, { thresholds, optimization: opt, expectedBudget: 20 });
  assert.deepEqual(missBudget.issues.map(i => i.code).sort(), ['missing-budget', 'missing-objective']);
  const wrongBudget = preflight.validateMetricsContract({ metrics: { brake_distance: 0.4, distance: 0.4, steps: 19 } }, { thresholds, optimization: opt, expectedBudget: 20 });
  assert.deepEqual(wrongBudget.issues.map(i => i.code), ['budget-mismatch']);

  // 6. SUPER_AGENT_SEED ignored
  const badSeed = preflight.validateMetricsContract({ metrics: { brake_distance: 0.4 }, seed: 42 }, { thresholds, expectedSeed: 137 });
  assert.equal(badSeed.ok, false);
  assert.deepEqual(badSeed.issues.map(i => i.code), ['seed-mismatch']);
});

test('integration: static preflight blocks broken Python syntax before launching any training run', { skip: !unix }, async t => {
  const root = mkTemp(t), project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.py'), 'import json\nopen("super_agent_metrics.json","w").write(json.dumps({"metrics":{"brake":0.4}}))\n');
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  let changeCalls = 0, runStarts = 0;
  const machines = new Machines();
  const realStart = machines.start.bind(machines);
  machines.start = (...args) => { runStarts += 1; return realStart(...args); };

  const engine = new Research({
    dir: path.join(root, 'state'),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id),
    discard: Workspace.discard,
    machines,
    machineStore: store,
    pollMs: 20,
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '降低刹车距离', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }],
        train: 'true', eval: 'python3 eval.py', notes: '测试',
      });
      if (activity.step === 'change') {
        changeCalls += 1;
        if (changeCalls === 1) {
          fs.writeFileSync(path.join(cwd, 'eval.py'), 'def broken(:\n  pass\n');
          return marked('change', { summary: '第 1 次改写（含语法错）' });
        }
        assert.match(prompt, /Python 语法错误/);
        fs.writeFileSync(path.join(cwd, 'eval.py'), 'import json\nopen("super_agent_metrics.json","w").write(json.dumps({"metrics":{"brake":0.4}}))\n');
        return marked('change', { summary: '修复语法错误' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', options: [{ title: '收尾', what: '完成' }], recommended: 0 });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('syn', project, '降低刹车距离');
  await engine.start('syn');
  engine.confirm('syn', { machine: machine.id, autoRounds: 1 });
  await engine.start('syn');
  const v = engine.view('syn');
  assert.equal(v.status, 'done');
  assert.equal(changeCalls, 2, 'broken Python syntax bounced back to change before launch');
  assert.equal(runStarts, 1, 'training machine was never launched on broken syntax');
});

test('integration: post-eval seed & metrics contract violation auto-recovers and completes 3-seed replication', { skip: !unix }, async t => {
  const root = mkTemp(t), project = path.join(root, 'project');
  fs.mkdirSync(project);
  // Initial eval ignores SUPER_AGENT_SEED and omits seed field; after auto-fix it reads SUPER_AGENT_SEED.
  fs.writeFileSync(path.join(project, 'eval.js'),
    "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { wrong_key: 0.4 } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  let changeCalls = 0;

  const engine = new Research({
    dir: path.join(root, 'state'),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id),
    discard: Workspace.discard,
    machines: new Machines(),
    machineStore: store,
    handsOff: () => 'easy',
    pollMs: 20,
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '3 种子验证刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }],
        train: 'true', eval: 'node eval.js', notes: '测试',
      });
      if (activity.step === 'change') {
        changeCalls += 1;
        if (changeCalls === 1) {
          return marked('change', { summary: '初版评估脚本（漏写门槛键）' });
        }
        if (changeCalls === 2) {
          assert.match(prompt, /缺少已确认的全部门槛指标/);
          // Fixes threshold key, still forgets SUPER_AGENT_SEED
          fs.writeFileSync(path.join(cwd, 'eval.js'),
            "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ seed: 1, metrics: { brake: 0.41 } }));\n");
          return marked('change', { summary: '补上 brake 键，暂未读环境变量种子' });
        }
        assert.match(prompt, /SUPER_AGENT_SEED/);
        fs.writeFileSync(path.join(cwd, 'eval.js'),
          "const s = process.env.SUPER_AGENT_SEED ? Number(process.env.SUPER_AGENT_SEED) : 1;\n"
          + "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ seed: s, metrics: { brake: 0.4 + (s % 5) * 0.005 } }));\n");
        return marked('change', { summary: '修复读取 SUPER_AGENT_SEED 并写入 seed' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', options: [{ title: '继续', what: '优化' }], recommended: 0 });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('seedfix', project, '3 种子验证刹车');
  await engine.start('seedfix');
  engine.confirm('seedfix', { machine: machine.id, autoRounds: 1, targetSeeds: 3 });
  await engine.start('seedfix');
  const v = engine.view('seedfix');
  assert.equal(v.status, 'done', JSON.stringify(v.ask));
  assert.equal(changeCalls, 3);
  const r0 = v.rounds[0];
  assert.equal(r0.seedIgnored, undefined);
  const commitSeeds = new Set([r0.trace.seed, ...(r0.expertTrials || []).filter(x => x.commit === r0.trace.commit).map(x => x.seed)]);
  assert.equal(commitSeeds.size, 3, 'all 3 independent seeds recorded on the fixed commit');
});

test('integration: paid machine contract auto-fix never launches a second paid run without approval', { skip: !unix }, async t => {
  const root = mkTemp(t), project = path.join(root, 'project');
  fs.mkdirSync(project);
  // Produces invalid JSON on first attempt so metrics reading fails.
  fs.writeFileSync(path.join(project, 'eval.js'), "require('fs').writeFileSync('super_agent_metrics.json', 'not-json');\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const paid = store.put({ kind: 'local', name: '租机', folder: '', paid: true, price: 2.5, maxHours: 1 });
  let runStarts = 0;
  const machines = new Machines();
  const realStart = machines.start.bind(machines);
  machines.start = (...args) => { runStarts += 1; return realStart(...args); };

  const engine = new Research({
    dir: path.join(root, 'state'),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id),
    discard: Workspace.discard,
    machines,
    machineStore: store,
    pollMs: 20,
    runAI: async (_p, _prompt, { activity, cwd }) => {
      if (activity.step === 'roadmap') return marked('roadmap', {
        goal: '租机刹车实验', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }],
        train: 'true', eval: 'node eval.js', notes: '测试',
      });
      if (activity.step === 'change') {
        if (runStarts === 1) {
          fs.writeFileSync(path.join(cwd, 'eval.js'),
            "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: 0.4 } }));\n");
        }
        return marked('change', { summary: '准备脚本' });
      }
      if (activity.step === 'review') return marked('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', options: [{ title: '停', what: '结束' }], recommended: 0 });
      return marked('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('paidfix', project, '租机刹车实验');
  await engine.start('paidfix');
  engine.confirm('paidfix', { machine: paid.id, autoRounds: 1 });
  await engine.start('paidfix');
  // First paid approval
  let v = engine.view('paidfix');
  assert.equal(v.ask?.kind, 'paid');
  engine.approveRun('paidfix', v.quote.version);
  await engine.start('paidfix');
  // After metrics read error, code was auto-fixed and re-reviewed, then paused AGAIN for paid approval without running a 2nd time!
  v = engine.view('paidfix');
  assert.equal(runStarts, 1, 'must NOT spend a second paid run automatically');
  assert.equal(v.ask?.kind, 'paid', 'must re-ask user for paid approval after fixing the script');
  assert.equal(v.rounds[0].fixes, 1);
  // Approving second run completes cleanly
  engine.approveRun('paidfix', v.quote.version);
  await engine.start('paidfix');
  assert.equal(engine.view('paidfix').status, 'done');
  assert.equal(runStarts, 2);
});
