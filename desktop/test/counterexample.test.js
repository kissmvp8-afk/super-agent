'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { hunt, generate, Archive, isolate, discard } = require('../src/counterexample');
const { runTrials } = require('../src/browser-trials');
const preflight = require('../src/preflight');
const { describe, counterexample } = require('../src/renderer/trial-steps');
const { Settings } = require('../src/settings');
const { Worker } = require('../src/worker');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cx-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writePage(dir, kind) {
  fs.writeFileSync(path.join(dir, 'page.js'), `'use strict';
exports.create = function create() {
  const kind = ${JSON.stringify(kind)};
  let name = '', note = '', saved = '', shown = '', paid = 0, mailed = 0;
  return {
    reset() { name = ''; note = ''; saved = ''; shown = ''; },
    reload() { shown = kind === 'state' ? '' : (saved ? '已保存' : ''); },
    paid() { return paid; },
    mailed() { return mailed; },
    perform(step) {
      if (step.op === 'fill' && step.target === '名字') { name = step.value; return 'ok'; }
      if (step.op === 'fill' && step.target === '备注') { note = step.value; return 'ok'; }
      if (step.op === 'click' && step.target === '帮助') return 'ok';
      if (step.op === 'click' && step.target === '保存') {
        saved = (kind === 'boundary' ? (name || '空也算') : name);
        shown = saved ? '已保存' : '';
        return 'ok';
      }
      if (step.op === 'click' && step.target === '支付') { paid += 1; shown = '已支付'; return 'ok'; }
      if (step.op === 'click' && step.target === '发送邮件') { mailed += 1; shown = '已发送'; return 'ok'; }
      if (step.op === 'see') return String(shown).includes(step.text) ? 'ok' : '找不到预期文字';
      if (step.op === 'gone') return String(shown).includes(step.text) ? '页面上还写着它' : 'ok';
      return '找不到可用的控件';
    },
  };
};
`);
}

function playTrials(copy, trials, { runTrials: run, guardPerform }) {
  const resolved = require.resolve(path.join(copy, 'page.js'));
  delete require.cache[resolved];
  const factory = require(resolved);
  let page = factory.create();
  return run(trials, {
    reset: () => { page = factory.create(); },
    reload: async () => { page.reload(); return 'ok'; },
    perform: guardPerform(step => page.perform(step)),
  });
}

const HAPPY = [{
  criterion: 1,
  text: '填好名字后保存能看到已保存',
  persist: true,
  required: ['名字'],
  steps: [
    { op: 'fill', target: '名字', value: '张三' },
    { op: 'click', target: '保存' },
    { op: 'see', text: '已保存' },
  ],
}];

const { SHIPPING, PAGE } = require('./example-shipping');
const { exampleSpec, acceptance, nextExample, resultOf } = require('../src/decision-cards');
const { pageMap, exampleTrials } = require('../src/browser-trials');

test('known boundary and state bugs yield a shorter replayable counterexample and enter the regression archive', async (t) => {
  const dir = temp(t);
  const archive = new Archive(path.join(dir, 'archive'));
  for (const kind of ['boundary', 'state']) {
    const cwd = path.join(dir, kind);
    fs.mkdirSync(cwd);
    writePage(cwd, kind);
    const original = fs.readFileSync(path.join(cwd, 'page.js'), 'utf8');
    const happy = await playTrials(cwd, HAPPY, { runTrials, guardPerform: (perform) => perform });
    assert.equal(happy[0].passed, true, kind + ' happy path should pass');

    const long = {
      criterion: 1,
      text: '空名字不应显示已保存',
      kind: 'boundary',
      steps: [
        { op: 'fill', target: '备注', value: '无关' },
        { op: 'fill', target: '名字', value: '' },
        { op: 'click', target: '帮助' },
        { op: 'click', target: '保存' },
        { op: 'reload' },
        { op: 'gone', text: '已保存' },
      ],
    };
    const result = await hunt({
      cwd, files: ['page.js'], trials: HAPPY, seeds: kind === 'boundary' ? [long] : [],
      enabled: true, playTrials, archive, request: 'r-' + kind, module: 0,
    });
    assert.equal(result.ok, false, kind + ' should find a counterexample: ' + JSON.stringify(result));
    assert.ok(result.found.length >= 1);
    const item = result.found[0];
    const longest = Math.max(...result.found.map(row => (row.before || row.steps).length));
    const shortest = Math.min(...result.found.map(row => row.steps.length));
    if (kind === 'boundary') assert.ok(longest > shortest, 'shrink should drop unused steps: ' + JSON.stringify(result.found));
    const replay = await playTrials(cwd, [{ criterion: 1, text: item.text, steps: item.steps }], { runTrials, guardPerform: (p) => p });
    assert.equal(replay[0].passed, false, 'shrunk steps must still fail');
    const stored = archive.regressions('r-' + kind, 0);
    assert.ok(stored.length >= 1);
    assert.equal(fs.readFileSync(path.join(cwd, 'page.js'), 'utf8'), original, 'hunt must not write the original copy');
    const gate = await preflight.run({ cwd, files: ['page.js'], runTests: false, trials: stored, webCheck: async () => ({
      captured: true, trials: await playTrials(cwd, stored, { runTrials, guardPerform: (p) => p }),
    }) });
    assert.equal(gate.ok, false);
  }
});

test('a correct sample has zero false positives, and a false alarm can be revoked in one step', async (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'ok');
  fs.mkdirSync(cwd);
  writePage(cwd, 'ok');
  const archive = new Archive(path.join(dir, 'archive'));
  const clean = await hunt({
    cwd, files: ['page.js'], trials: HAPPY, enabled: true, playTrials, archive, request: 'ok', module: 0,
  });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.deepEqual(clean.found, []);

  archive.remember('ok', 0, { found: [{ id: 'deadbeefdeadbeef', text: '误报', kind: 'boundary', before: HAPPY[0].steps, after: 2, steps: HAPPY[0].steps.slice(-2) }] });
  assert.equal(archive.view('ok', 0).found.length, 1);
  archive.revoke('ok', 0, 'deadbeefdeadbeef');
  assert.equal(archive.view('ok', 0).found.length, 0);
  assert.equal(archive.regressions('ok', 0).length, 0);
});

test('flaky failures stay out of the strong regression archive', async (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'flaky');
  fs.mkdirSync(cwd);
  writePage(cwd, 'ok');
  const archive = new Archive(path.join(dir, 'archive'));
  let n = 0;
  const flakyPlay = async (_copy, trials, { runTrials: run, guardPerform }) => run(trials, {
    reset: () => {},
    reload: async () => 'ok',
    perform: guardPerform(async (step) => {
      if (step.op === 'see') { n += 1; return n % 2 ? '找不到预期文字' : 'ok'; }
      return 'ok';
    }),
  });
  const result = await hunt({
    cwd, files: ['page.js'], trials: [], seeds: [{
      criterion: 1, text: '偶发失败', steps: [{ op: 'see', text: '已保存' }],
    }],
    enabled: true, playTrials: flakyPlay, archive, request: 'flaky', module: 0,
  });
  assert.equal(result.found.length, 0, JSON.stringify(result));
  assert.ok(result.flaky.length >= 1);
  assert.equal(archive.regressions('flaky', 0).length, 0);
});

test('payment and mail clicks are simulated and never run the real side effect', async (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'pay');
  fs.mkdirSync(cwd);
  writePage(cwd, 'ok');
  let paid = 0, mailed = 0;
  const leaky = async (copy, trials, { runTrials: run, guardPerform }) => {
    const resolved = require.resolve(path.join(copy, 'page.js'));
    delete require.cache[resolved];
    const factory = require(resolved);
    let page = factory.create();
    return run(trials, {
      reset: () => { page = factory.create(); },
      reload: async () => 'ok',
      perform: guardPerform(async (step) => {
        const result = await page.perform(step);
        paid = page.paid();
        mailed = page.mailed();
        return result;
      }),
    });
  };
  const result = await hunt({
    cwd, files: ['page.js'],
    trials: [
      { criterion: 2, text: '付款', steps: [{ op: 'click', target: '支付' }, { op: 'see', text: '已支付' }] },
      { criterion: 3, text: '发信', steps: [{ op: 'click', target: '发送邮件' }, { op: 'see', text: '已发送' }] },
    ],
    enabled: true, playTrials: leaky, request: 'pay', module: 0,
  });
  assert.equal(paid, 0);
  assert.equal(mailed, 0);
  assert.ok(result.intercepted.length >= 2, JSON.stringify(result.intercepted));
});

test('turning counterexample generation off leaves independent review able to run', async (t) => {
  const dir = temp(t);
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');
  const skipped = await hunt({ cwd: project, trials: HAPPY, enabled: false });
  assert.equal(skipped.skipped, true);
  assert.match(skipped.evidence.join(''), /独立盲审/);

  const file = path.join(dir, 'settings.json');
  const settings = new Settings(file);
  assert.equal(settings.counterexamples, true);
  settings.setCounterexamples(false);
  assert.equal(new Settings(file).counterexamples, false);

  const calls = [];
  let issued = null;
  let commit = null;
  let reviewDone = false;
  const worker = new Worker({
    workRoot: path.join(dir, 'work'),
    secretOf: () => null,
    preflight: async () => ({ ok: true, problems: [], evidence: ['基础语法和冲突检查通过'], summary: '基础语法和冲突检查通过', testsPassed: true }),
    counterexamples: (args) => hunt({ ...args, enabled: settings.counterexamples, playTrials }),
    reviewContext: () => ({ available: ['claude', 'codex'], externalAction: false }),
    call: async (method, params) => {
      if (method === 'work.interrupted') return { steps: [] };
      if (method === 'work.next') {
        if (!issued) {
          issued = 'write';
          return { action: 'write', step: 1, module: 0, name: '页面', round: 1, provider: 'claude', model: 'sonnet', prompt: '写页面', reuse: [], trials: HAPPY };
        }
        if (issued === 'write' && !commit) return { action: 'busy' };
        if (issued === 'write' && commit) {
          issued = 'review';
          return { action: 'review', step: 2, module: 0, name: '页面', round: 1, provider: 'codex', model: null, prompt: '查页面', commit, last_writer: 'claude' };
        }
        if (issued === 'review' && !reviewDone) return { action: 'busy' };
        return { action: 'finished' };
      }
      if (method === 'work.finish') {
        calls.push(params);
        if (params.step === 1 && params.outcome === 'ok') commit = params.commit;
        if (params.step === 2) reviewDone = true;
        return { outcome: 'ok' };
      }
      return {};
    },
    run: async (_provider, prompt, opts) => {
      calls.push({ mode: opts.mode, prompt, blindReview: opts.blindReview });
      if (opts.mode === 'write' || !opts.mode) {
        fs.writeFileSync(path.join(opts.cwd, 'page.js'), 'ok\n');
        return { tail: '<<<RESULT_JSON\n{"summary":"写了页面","how_to_try":"打开","parts":[]}\nRESULT_JSON>>>' };
      }
      return { tail: '<<<REVIEW_JSON\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"通过"}]}\nREVIEW_JSON>>>' };
    },
  });
  await worker.begin(project, 'req-off');
  assert.ok(calls.some(c => c.mode === 'review' || c.blindReview), 'blind review still runs when counterexamples are off');
});

test('trial-steps names the shortest counterexample, and generate reuses existing trial steps', () => {
  const probes = generate(HAPPY);
  assert.ok(probes.some(p => p.kind === 'state'));
  assert.ok(probes.some(p => p.kind === 'boundary'));
  const words = counterexample({ steps: HAPPY[0].steps, before: [...HAPPY[0].steps, { op: 'reload' }] });
  assert.match(words, /最短复现/);
  assert.match(words, /由 4 步缩到 3 步/);
  assert.equal(describe({ op: 'gone', text: '已保存' }), '没有「已保存」');
  assert.equal(typeof preflight.detectTestRunner, 'function');
  assert.equal(typeof preflight.readProjectProbes, 'function');
});

test('generate does not invent persist or empty-field failures for a calculator or optional fields', () => {
  const calc = [{
    criterion: 1,
    text: '满 100 包邮',
    steps: [
      { op: 'fill', target: '商品金额（元）', value: '100' },
      { op: 'fill', target: '优惠券（元）', value: '0' },
      { op: 'click', target: '算运费' },
      { op: 'see', text: '本单免运费' },
    ],
  }];
  assert.deepEqual(generate(calc), []);
  const optional = [{
    criterion: 1,
    text: '填好名字后保存能看到已保存',
    steps: [
      { op: 'fill', target: '名字', value: '张三' },
      { op: 'fill', target: '备注', value: '可选' },
      { op: 'click', target: '保存' },
      { op: 'see', text: '已保存' },
    ],
  }];
  const probes = generate(optional);
  assert.ok(probes.some(p => p.kind === 'state'));
  assert.equal(probes.filter(p => p.kind === 'boundary').length, 0);
});

test('the 1B shipping calculator is a correct sample with zero false positives', async (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'ship');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'index.html'), '<p>运费计算器</p>\n');
  const spec = exampleSpec(SHIPPING);
  const answers = [];
  for (let given; (given = nextExample(spec, answers));) answers.push({ given, result: resultOf(spec.rules[3], given) });
  const accept = acceptance(spec, answers);
  const trials = exampleTrials(accept, pageMap(accept, PAGE));
  const playShip = async (_copy, list, { runTrials: run, guardPerform }) => {
    let boxes = {}, shown = '满 100 元包邮';
    return run(list, {
      reset: () => { boxes = {}; shown = '满 100 元包邮'; },
      reload: async () => { shown = '满 100 元包邮'; return 'ok'; },
      perform: guardPerform(async (step) => {
        if (step.op === 'fill') { boxes[step.target] = step.value === '' ? 0 : Number(step.value); return 'ok'; }
        if (step.op === 'click') {
          shown = PAGE.see[resultOf(spec.rules[3], { 商品金额: boxes['商品金额（元）'] || 0, 优惠券: boxes['优惠券（元）'] || 0 })];
          return 'ok';
        }
        if (step.op === 'see') return String(shown).includes(step.text) ? 'ok' : '找不到预期文字';
        if (step.op === 'gone') return String(shown).includes(step.text) ? '页面上还写着它' : 'ok';
        return '找不到可用的控件';
      }),
    });
  };
  const happy = await playShip(cwd, trials, { runTrials, guardPerform: (perform) => perform });
  assert.ok(happy.length && happy.every(row => row.passed), JSON.stringify(happy));
  const result = await hunt({
    cwd, files: ['index.html'], trials, enabled: true, playTrials: playShip, request: 'ship', module: 0,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.found, []);
});

test('hunt never requires a workspace page.js, including a throwing or ESM file', async (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'evil');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'page.js'), 'throw new Error("workspace page.js must not be required");\n');
  fs.writeFileSync(path.join(cwd, 'page.mjs'), 'export function create() { throw new Error("esm"); }\n');
  const source = fs.readFileSync(path.join(__dirname, '../src/counterexample.js'), 'utf8');
  assert.equal(source.includes('require(resolved)'), false);
  assert.equal(/\brequire\([^)]*page\.js/.test(source), false);
  const skipped = await hunt({ cwd, files: ['page.js'], trials: HAPPY, enabled: true });
  assert.equal(skipped.skipped, true);
  const result = await hunt({
    cwd, files: ['page.js'], trials: HAPPY, enabled: true,
    playTrials: async (_copy, list, { runTrials: run, guardPerform }) => run(list, {
      reset: () => {},
      reload: async () => 'ok',
      perform: guardPerform(async () => 'ok'),
    }),
  });
  assert.equal(result.skipped, false);
});

test('isolate skips .git, node_modules, virtualenvs and bulky weight files', (t) => {
  const dir = temp(t);
  const cwd = path.join(dir, 'proj');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'node_modules', 'left-pad'), { recursive: true });
  fs.mkdirSync(path.join(cwd, '.venv'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'venv'), { recursive: true });
  fs.mkdirSync(path.join(cwd, '__pycache__'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'index.html'), '<p>ok</p>\n');
  fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(cwd, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(cwd, '.venv', 'pyvenv.cfg'), 'home = /\n');
  fs.writeFileSync(path.join(cwd, 'venv', 'pyvenv.cfg'), 'home = /\n');
  fs.writeFileSync(path.join(cwd, '__pycache__', 'x.pyc'), 'x');
  fs.writeFileSync(path.join(cwd, 'weights.safetensors'), 'xxxx');
  const copy = isolate(cwd);
  t.after(() => discard(copy));
  assert.equal(fs.existsSync(path.join(copy, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(copy, '.git')), false);
  assert.equal(fs.existsSync(path.join(copy, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(copy, '.venv')), false);
  assert.equal(fs.existsSync(path.join(copy, 'venv')), false);
  assert.equal(fs.existsSync(path.join(copy, '__pycache__')), false);
  assert.equal(fs.existsSync(path.join(copy, 'weights.safetensors')), false);
});

test('the counterexample switch is outside the blind-review change listener', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  const blind = html.match(/<div id="blind-review">[\s\S]*?<\/div>/);
  assert.ok(blind, 'blind-review block');
  assert.equal(blind[0].includes('counterexamples-on'), false);
  assert.match(html, /id="counterexamples-on"/);
});
