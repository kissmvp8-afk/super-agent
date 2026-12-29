'use strict';
// Offline, paired replay. The real chapter scheduler, order ledger, proof checks
// and publisher run with scripted responses. No API call, token estimate or bill.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');

const chapters = ['引言', '背景', '方法', '实验', '讨论', '结论'];
const materials = ['起始速度', '道路坡度', '车辆载荷', '路面温度', '制动压力', '采样间隔', '轮胎温度', '测试时刻'];
const quote = i => '在仿真中固定' + materials[i] + '后测量制动距离。';
const expected = i => '资料指出，' + quote(i).slice(0, -1) + '[[S' + (i + 1) + ']]。';
const evidence = () => ({
  sources: materials.map(name => '制动距离研究 · ' + name),
  texts: Object.fromEntries(materials.map((name, i) => ['S' + (i + 1), quote(i) + ('测试记录按照' + name + '分类，分别列出方法与局限。').repeat(64)])),
  facts: {}, experiments: [], registers: [],
});

async function replay(src, { lanes, scenario = 'normal', latency = 0 }) {
  const paperWork = require(path.join(src, 'paper-work'));
  const { FloorOrders } = require(path.join(src, 'floor-orders'));
  const { classifyChapterDifficulty } = require(path.join(src, 'swarm-router'));
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'chapter-replay-'));
  const s = { folder, request: 'bench', goal: '制动研究', paper: {
    format: 'markdown', chapters, index: 0, sections: chapters.map(title => ({ title, attempt: 0 })),
  } };
  const calls = [], validated = new Set();
  let busy = 0, peak = 0, injected = false, premature = 0, grades = 0;
  let queue = Promise.resolve();
  async function serve() {
    peak = Math.max(peak, ++busy);
    if (latency) await delay(latency);
    busy--;
  }
  function call(step, prompt) {
    calls.push({ step, chars: prompt.length });
    if (scenario !== 'shared') return serve();
    // Same roles, one upstream slot shared by all calls, including plan orders.
    queue = queue.then(serve);
    return queue;
  }
  const floor = { id: 'writing' };
  const orders = new FloorOrders({
    floors: { floorOf: () => floor, save() {} }, changed() {},
    offices: {
      job: () => ({ provider: 'claude' }),
      draft: async (_kind, prompt) => {
        await call('order', prompt);
        return { text: '{"steps":[{"action":"核实来源并起草","result":"正文"}],"files":[]}', job: { provider: 'claude' } };
      },
    },
  });
  const engine = {
    swarmFor: () => lanes > 1 ? lanes : null, handsOff: () => 'easy',
    manager: {
      orders, context: () => '',
      grade: (_folder, id, _kind, _job, result) => {
        if (result === 'success') {
          grades++;
          if (!validated.has(id)) premature++;
        }
      },
    },
    paperRoot: path.join(folder, 'papers'), paperEvidence: async () => evidence(),
    who: () => ({ maker: 'claude', checker: scenario === 'solo' ? 'claude' : 'codex' }),
    pickChapterJob: ({ section, defaultJob, phase, attempt }) => ({
      ...defaultJob, level: phase === 'review' ? 'hard' : classifyChapterDifficulty(section.title, { attempt }).level,
    }),
    save() {}, publish: async () => {},
    runAI: async (_provider, prompt, { activity: { step } }) => {
      const [idx, phase] = step.split('-'), i = Number(idx);
      await call(step, prompt);
      let answer = { body: expected(i) };
      if (phase === 'review') {
        const bad = scenario === 'missing' && i === 2 && !injected;
        if (bad) injected = true;
        const supported = prompt.includes(quote(i));
        if (!bad && supported) validated.add('bench-chapter-' + i);
        answer = { pass: supported, note: supported ? '已核对' : '未见原文', expertChecks: [],
          sourceChecks: bad ? [] : [{ id: 'S' + (i + 1), supported, evidence: supported ? quote(i) : '' }] };
      }
      return { output: '<<<CHAPTER_JSON\n' + JSON.stringify(answer) + '\nCHAPTER_JSON>>>' };
    },
  };
  try {
    const start = performance.now();
    let blocked = false;
    try { await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal, paperWork); }
    catch (e) {
      if (scenario !== 'solo' || !/独立复核/.test(e.message)) throw e;
      blocked = true;
    }
    const elapsed = performance.now() - start;
    const checked = s.paper.sections.filter((c, i) => c.body === expected(i) && c.author && c.reviewer &&
      c.author !== c.reviewer && c.proofIdentity && c.sourceChecks?.[0]?.evidence === quote(i)).length;
    if (scenario === 'solo') assert.ok(blocked && s.status !== 'done');
    else {
      assert.equal(s.status, 'done');
      assert.equal(checked, chapters.length);
      assert.equal(grades, chapters.length);
      assert.ok(peak <= lanes);
      if (scenario === 'missing') assert.ok(injected);
    }
    return { scenario, lanes, peak, checked, calls: calls.length, chars: calls.reduce((n, c) => n + c.chars, 0),
      drafts: calls.filter(c => c.step.endsWith('-draft')).length,
      reviews: calls.filter(c => c.step.endsWith('-review')).length, premature, ms: Math.round(elapsed) };
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
}

async function main() {
  const current = path.join(__dirname, '../src');
  const baseline = process.argv[2] && path.resolve(process.argv[2], 'desktop/src');
  const rows = [];
  for (const scenario of ['normal', 'missing', 'shared']) {
    const plans = (baseline && scenario !== 'shared' ? [['base', baseline]] : []).concat([['current', current]])
      .flatMap(([version, src]) => [1, 3].map(lanes => ({ version, src, lanes, times: [] })));
    for (let round = 0; round < 6; round++) {
      for (const plan of plans) {
        const { ms, ...metrics } = await replay(plan.src, { ...plan, scenario, latency: 20 });
        if (round) plan.times.push(ms);
        if (plan.metrics) assert.deepEqual(metrics, plan.metrics);
        plan.metrics = metrics;
      }
      plans.reverse();
    }
    for (const plan of plans) rows.push({ version: plan.version, ...plan.metrics, medianMs: plan.times.sort((a, b) => a - b)[2] });
  }
  await replay(current, { lanes: 1, scenario: 'solo' });
  console.log('Offline, 20 ms per scripted call. Single provider blocked by independent review. Five measured runs after warmup.');
  console.table(rows);
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { replay };
