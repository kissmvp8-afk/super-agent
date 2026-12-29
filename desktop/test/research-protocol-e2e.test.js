'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { fork, execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Research, MARKS } = require('../src/research');
const { Machines, MachineStore } = require('../src/machine');
const { Workspace } = require('../src/workspace');
const { Documents } = require('../src/documents');
const { checkedOptions } = require('./survey-fixture');
const { resolveSources } = require('../src/paper-sources');
const proof = require('../src/paper-proof');
const paper = require('../src/paper');
const repro = require('../src/paper-repro');

const request = 'synthetic-research', quote = '方法甲固定初态以比较轨迹，方法乙改变初态以评估敏感性';
const components = ['反馈', '预测'];
const locked = { type: 'tita-braking-v1', checkpoints: ['synthetic'], platform: 'simulation', environment: 'controlled',
  trainingSeed: 0, evaluationSeed: 7, windows: [{ kind: 'stop', from: 0, to: 199 },
    { kind: 'track', from: 200, to: 399, target: 1 }, { kind: 'stop', from: 400, to: 599 }] };
const train = [
  "const fs = require('node:fs'), cfg = require('./model.json');",
  'const seed = Number(process.env.SUPER_AGENT_SEED);',
  'const noise = ((seed * 17 + 3) % 11) / 1000;',
  'const score = (cfg.feedback ? .4 : .1) + (cfg.prediction ? .5 : .2) + noise;',
  "fs.writeFileSync('result.json', JSON.stringify({seed, score}));",
].join('\n');
const evaluate = [
  "const fs = require('node:fs'), m = require('./result.json'), cfg = require('./model.json');",
  'const trials = [];',
  "for (let initial = 1; initial <= 10; initial++) for (const mode of ['D','S']) {",
  '  const samples = Array.from({length: 600}, (_, step) => ({ step, vx: step >= 200 && step <= 399 ? 1 : 0, vy: 0, wz: 0 }));',
  "  trials.push({checkpoint:'synthetic', initial, mode, trainingSeed:m.seed, evaluationSeed:7, survived:true, taskPass:true, samples});",
  '}',
  "const controls = [{kind:'positive',name:'合成参考',passed:cfg.ready},{kind:'negative',name:'合成空白',passed:true}];",
  "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({seed:m.seed, metrics:{score:m.score}, controls, trials}));",
].join('\n');

async function survey(root) {
  const project = path.join(root, 'project');
  fs.writeFileSync(path.join(project, '合成来源.md'), quote + '。');
  const draft = { chosen: '方法甲', options: [{ title: '方法甲', tradeoff: '固定初态' }, { title: '方法乙', tradeoff: '改变初态' }],
    reason: '采用可比较的固定初态', sources: ['合成来源.md'] };
  const engine = new Documents({ dir: path.join(root, 'survey'), who: () => ({ maker: 'author', checker: 'reviewer' }),
    runAI: async provider => ({ output: '<<<DOCUMENT_JSON\n' + JSON.stringify(provider === 'author' ? draft :
      { pass: true, note: '逐项核对合成原文', checks: checkedOptions(['方法甲','方法乙'], quote) }) + '\nDOCUMENT_JSON>>>' }),
    manager: { context: () => '' }, context: () => '', changed() {}, publish: async () => {} });
  engine.create(project, 'survey', 'survey', '比较两种合成评估方式');
  await engine.start('survey');
  const result = engine.get('survey');
  assert.equal(result.status, 'done', result.error);
  assert.ok(result.handoff.includes(quote));
  assert.equal(result.draft.checks.length, 2);
  return result;
}
function runtime(root, notifyFirst = false) {
  const project = path.join(root, 'project');
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machines = new Machines();
  const status = machines.status.bind(machines);
  const polled = [];
  machines.status = async (machine, job, options) => {
    polled.push(job.token);
    if (notifyFirst) {
      process.send({ token: job.token });
      await new Promise(() => {}); // The parent terminates this desktop process while the machine keeps its job.
    }
    return status(machine, job, options);
  };
  const workspaceFor = id => Workspace.for(path.join(root, 'work'), id);
  const engine = new Research({ dir: path.join(root, 'research'), workspaceFor, discard: Workspace.discard, machines,
    machineStore: store, pollMs: 20, who: () => ({ maker: 'claude', checker: 'codex' }),
    runAI: async (_provider, prompt, { activity, cwd }) => {
      const step = activity.step, round = engine.get(request).rounds.at(-1);
      let result;
      if (step === 'roadmap') result = { goal: '合成制动评估', train: 'node train.js', eval: 'node eval.js', notes: '依据固定初态的调研',
        thresholds: [{ key: 'score', label: '得分', op: '>=', target: .7, unit: '分' }] };
      else if (step === 'change') {
        const config = { ready: true, feedback: true, prediction: true };
        if (!round.ablationId) {
          config.ready = round.fixes > 0;
          fs.writeFileSync(path.join(cwd, 'train.js'), !round.returns && !round.fixes ? 'const broken = ;' : train);
        } else {
          assert.match(prompt, /从完整方法 A0 仅移除/);
          config[round.ablationId === 'A1' ? 'feedback' : 'prediction'] = false;
          fs.writeFileSync(path.join(cwd, 'eval.js'), round.ablationId === 'A1' && !round.returns ? evaluate + '\n// drift' : evaluate);
        }
        fs.writeFileSync(path.join(cwd, 'model.json'), JSON.stringify(config));
        result = { summary: '更新合成模型配置' };
      } else if (step === 'analyze') result = { conclusion: '已记录合成轨迹', options: [{ title: '继续', what: '复核实测' }], recommended: 0 };
      else result = { verdict: 'ok', problems: [] };
      return MARKS[step][0] + '\n' + JSON.stringify(result) + '\n' + MARKS[step][1];
    } });
  return { engine, store, project, polled, workspaceFor };
}

if (process.argv[2] === '--initial-desktop') {
  (async () => {
    const root = process.argv[3], { engine, store, project } = runtime(root, true);
    const source = new Documents({ dir: path.join(root, 'survey') }).delivered('survey', 'survey');
    engine.create(request, project, '合成制动评估。调研交接：' + source);
    await engine.start(request);
    const m = store.put({ kind: 'local', name: '合成运行目录', folder: path.join(root, 'machine') });
    engine.confirm(request, { machine: m.id, seeds: [0, 1, 2], components, protocol: locked });
    await engine.start(request);
    throw Error('未观察到运行中的机器任务：' + JSON.stringify(engine.get(request).ask));
  })().catch(error => { console.error(error); process.exitCode = 1; });
} else test('offline synthetic survey, restored 20×600 simulation, three seeds per variant, paper and independent archive verification',
  { skip: process.platform === 'win32', timeout: 180000 }, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-protocol-e2e-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const report = await survey(root);
    for (const [name, value] of [['train.js', train], ['eval.js', evaluate], ['model.json', '{}']])
      fs.writeFileSync(path.join(project, name), value);
    fs.cpSync(project, path.join(root, 'machine'), { recursive: true });
    const child = fork(__filename, ['--initial-desktop', root], { execArgv: [], silent: true });
    let err = ''; child.stderr.on('data', chunk => { err += chunk; });
    t.after(() => { if (child.exitCode === null && !child.killed) child.kill(); });
    const exited = once(child, 'exit');
    const [message] = await Promise.race([once(child, 'message'), exited.then(() => { throw Error(err || '桌面未启动训练'); })]);
    child.kill('SIGKILL'); await exited;
    const { engine, polled, workspaceFor } = runtime(root);
    const persisted = engine.get(request);
    assert.equal(persisted.rounds[0].run.job.token, message.token);
    await engine.restore(project, request, { projectAvailable: true });
    let state = engine.get(request);
    assert.equal(state.status, 'done', JSON.stringify(state.ask));
    assert.equal(polled[0], message.token);
    assert.equal(state.rounds[0].returns, 1);
    assert.ok(state.rounds[0].executionErrors.some(e => e.codes?.includes('control-failed')));
    assert.equal(state.rounds[0].trace.attempts.length, 4);
    await engine.startAblation(request, { baseRound: 0, evaluationFiles: ['eval.js'] });
    await engine.start(request);
    state = engine.get(request);
    assert.equal(state.status, 'done', JSON.stringify(state.ask));
    assert.equal(state.ablation.status, 'done');
    assert.deepEqual(state.ablation.seeds, [0, 1, 2]);
    const ws = workspaceFor(request);
    const [a0, a1, a2] = state.rounds;
    assert.equal(a1.returns, 1);
    assert.equal((await ws.git(['rev-parse', a2.change.commit + '^'])).trim(), a0.change.commit);
    assert.equal(a1.baseCommit, a0.change.commit);
    for (const r of state.rounds) {
      assert.deepEqual(new Set([r.trace.seed, ...r.expertTrials.filter(t => t.replicated).map(t => t.seed)]), new Set([0, 1, 2]));
      assert.equal(r.coverage.counts.passed, 20);
    }
    const table = engine.view(request).methodology.ablation;
    assert.deepEqual(table.missing, []); assert.equal(table.rows.length, 3);
    assert.ok(table.rows.slice(1).every(r => r.pHolm < .05 && r.pFdr < .05 && r.deltaFromA0 < 0));
    const floors = { room: () => [{ template: 'survey', floor: 'S', package: report.draft },
      { template: 'research', floor: 'R', name: '合成实验' }], floor: () => ({ requests: [request] }) };
    const data = paper.evidence(floors, project, 'writing', engine);
    data.texts = await resolveSources(data, [project], null);
    const fact = data.ablations[0].rows[1].cells.pHolm;
    const section = { title: '实验结果', body: quote + '[[S1]]。结果为{{' + fact + '}}。',
      sourceChecks: [{ id: 'S1', supported: true, evidence: quote }], review: '核对原文与实测事实',
      author: 'a', reviewer: 'b', reviewPass: true };
    const doc = { folder: project, request: 'synthetic-paper', goal: '合成制动研究',
      paper: { title: '合成制动研究', format: 'markdown', sections: [section], evidence: data, bundle: { revision: 'r1' } } };
    const gate = proof.assess(section, data, { heading: doc.paper.title });
    assert.equal(gate.decision, 'ALLOW', JSON.stringify(gate.results));
    section.proofIdentity = gate.identity;
    assert.equal(proof.assess({ ...section, body: '{{F999999}}' }, data).decision, 'BLOCK');
    assert.match(paper.filesFor(doc).get('paper.md'), /结构化消融[\s\S]*Holm p/);
    await require('./paper-export-fixture').approve(doc);
    const zip = await repro.exportReproZip(root, doc, [{ request, state, snapshot: engine.reproSnapshot(request) }]);
    const dir = fs.mkdtempSync(path.join(root, 'offline-'));
    execFileSync('python3', ['-m', 'zipfile', '-e', zip.file, dir]);
    const verify = () => spawnSync(process.execPath, ['verify_repro.mjs', '--json'], { cwd: dir, encoding: 'utf8', env: {} });
    const run = verify();
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.ok(Object.values(JSON.parse(run.stdout).checks).every(c => c.ok));
    const filename = path.join(dir, 'repro-manifest.json'), manifest = JSON.parse(fs.readFileSync(filename));
    const offline = Object.values(manifest.expectedChecks.ablation)[0];
    assert.deepEqual(offline, { rows: table.rows, missing: table.missing });
    offline.rows[1].pHolm = 1;
    fs.writeFileSync(filename, JSON.stringify(manifest));
    const altered = verify();
    assert.notEqual(altered.status, 0);
    assert.equal(JSON.parse(altered.stdout).checks.statistics.ok, false);
  });
