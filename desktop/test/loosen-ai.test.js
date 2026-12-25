'use strict';
// 给 AI 松绑 (2026-12-23, the user): a hard step is one strong AI's from thinking to doing, small changes are checked once, the survey's
// AI searches take an angle each, and the AI that made a page looks at the app's pictures of it. No AI program is run here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { FloorOrders, changedFiles } = require('../src/floor-orders');
const { Research, MARKS } = require('../src/research');
const { Workspace } = require('../src/workspace');
const { Worker } = require('../src/worker');
const { search } = require('../src/ai-web-search');
const { parsePlan } = require('../src/research-guidance');

const temp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-loosen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('a direct order asks no AI to write steps, and the runner is told the work is its own', async () => {
  const floor = { id: 'f1', requests: ['r1'], orders: {} };
  const asked = [];
  const orders = new FloorOrders({ floors: { floorOf: () => floor, save() {} }, changed() {},
    offices: { job: kind => { asked.push(kind); return { provider: kind === 'algorithm' ? 'claude' : 'deepseek', model: null }; } } });
  const s = { folder: '/p', request: 'r1' };
  const order = orders.direct(s, 'k', 'algorithm');
  assert.deepEqual([order.files, order.steps, order.runner.provider], [null, [], 'claude']);
  const said = await orders.run(s, order, async (job, words) => { assert.equal(job.provider, 'claude'); return words; });
  assert.match(said, /从头到尾负责/);
  assert.equal(floor.orders.k.status, 'done');
});

test('what an AI changed without an order is found by comparing, without caches, data or the person\'s own files', t => {
  const before = temp(t), after = temp(t);
  const put = (dir, name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  put(before, 'train.py', 'a'); put(after, 'train.py', 'b');
  put(before, 'same.py', 'a'); put(after, 'same.py', 'a');
  put(after, 'net/new.py', 'x'); put(after, 'node_modules/x/i.js', 'x'); put(after, '__pycache__/a.py', 'x');
  put(after, 'notes/mine.md', 'x'); put(after, 'super_agent_metrics.json', '{}'); put(after, 'blob.dat', 'a\0b'); put(after, '.env', 'KEY=1');
  assert.deepEqual(changedFiles(after, before, { skip: ['notes/mine.md'] }).sort(), ['net/new.py', 'train.py']);
});

test('a round that only turned a setting is not read by an AI before it runs; anything more is', { skip: process.platform === 'win32' }, async t => {
  const root = temp(t), folder = path.join(root, 'project');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'config.json'), '{\n  "lr": 0.1,\n  "gamma": 0.9\n}\n');
  fs.writeFileSync(path.join(folder, 'train.py'), 'print(1)\n');
  let made = 0;
  const make = async (file, words, { paid = false, what = '把学习率 lr 从 0.1 调到 0.05' } = {}) => {
    const ws = Workspace.for(root, 'w' + (++made));
    await ws.create(folder);
    const base = await ws.head();
    fs.writeFileSync(path.join(ws.files, file), words);
    const commit = await ws.commit('change');
    let reviews = 0;
    const e = new Research({ dir: path.join(root, 'research'), who: () => ({ maker: 'claude', checker: 'codex' }), workspaceFor: () => ws,
      machineStore: { get: () => ({ id: 'm', kind: 'local', name: 'm', paid }), list: () => [] },
      runAI: async () => { reviews += 1; return MARKS.review[0] + '\n{"verdict":"ok","problems":[]}\n' + MARKS.review[1]; } });
    const state = { request: 'r1', folder, goal: 'g', confirmed: true, machine: 'm', status: 'running', lastSent: base,
      roadmap: { goal: 'g', train: 'python train.py', eval: 'python eval.py', thresholds: [] },
      rounds: [{ n: 1, title: '调学习率', plan: { title: '调学习率', what }, step: 'review', returns: 0, critiques: 0, problems: [], change: { by: 'claude', summary: 's', commit } }] };
    await e._review(state, new AbortController().signal);
    return { reviews, round: state.rounds[0] };
  };
  const one = '{\n  "lr": 0.05,\n  "gamma": 0.9\n}\n';
  const simple = await make('config.json', one);
  assert.equal(simple.reviews, 0);
  assert.deepEqual([simple.round.step, simple.round.review.by], ['run', 'app']);
  assert.match(simple.round.checkLater, /lr：0\.1 → 0\.05/, 'the check after the run is told what moved');
  assert.equal((await make('config.json', one, { paid: true })).reviews, 1, 'a machine that costs money is always checked first');
  assert.equal((await make('train.py', 'print(2)\n')).reviews, 1, 'code is always checked first');
  assert.equal((await make('config.json', one, { what: '改奖励函数和网络结构' })).reviews, 1);
});

const found = url => ({ output: '<<<SOURCES\n' + JSON.stringify([{ title: url, url, kind: 'official_doc' }]) + '\nSOURCES>>>' });
const angles = ['进展', '实现', '反例'].map((title, i) => ({ title, queries: ['query ' + i] }));

test('the survey deals one angle to each search, with a number of searches; a straggler is put down once most are back', async () => {
  const prompts = [];
  const engine = id => ({ id, run: async (prompt, signal) => {
    prompts.push([id, prompt]);
    if (/一个角度：反例/.test(prompt)) return new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(Error('x'), { name: 'AbortError' }))));
    return found('https://example.org/' + prompts.length);
  } });
  const out = await search({ goal: '课题', queries: ['q'], angles, engines: [engine('claude'), engine('codex')], laggard: 10 });
  assert.deepEqual(prompts.map(p => p[0]), ['claude', 'codex', 'claude']);
  assert.ok(prompts.every(([, p]) => /最多搜 \d+ 次/.test(p)));
  assert.match(prompts[0][1], /query 0/); assert.doesNotMatch(prompts[0][1], /query 1/);
  assert.equal(out.items.length, 2, 'what the others found is kept');
  assert.match(out.tried.find(x => /反例/.test(x.name)).error, /没再等/);
});

test('the plan\'s angles: a badly written one is left out, private words never go out', () => {
  const plan = more => '<<<SURVEY_PLAN_JSON\n' + JSON.stringify({ action: 'search', reason: 'r', kind: 'academic', queries: ['a'], indexes: ['openalex'], platforms: [], since: 2020, limit: 5, snowball: false, ...more }) + '\nSURVEY_PLAN_JSON>>>';
  const read = more => parsePlan(plan(more), { indexes: { openalex: 'x' }, platforms: [], web: true, remaining: 10 });
  const p = read({ angles: [...angles, { title: '没有词' }, 7] });
  assert.equal(p.angles.length, 3);
  assert.deepEqual(p.webQueries, ['query 0', 'query 1', 'query 2']);
  assert.equal(read({}).angles, undefined);
  assert.doesNotMatch(JSON.stringify(read({ angles: [{ title: 'a', queries: ['/home/me/secret'] }, { title: '/home/me/plan', queries: ['b'] }] })), /home/);
});

// 界面做完自己看一眼
function looker({ provider = 'claude', files = ['modules/a/index.html'], round = 1, second = async () => ({ tail: '改了间距' }), gates = [], role } = {}) {
  const prompts = [], calls = [], ws = { rewound: null, resets: 0, n: 0 };
  Object.assign(ws, { lane: async () => '/lane', laneRefresh: async () => false, shareDeps: async () => {}, laneHead: async () => 'c0', placeReuse() {},
    laneCommit: async () => 'c' + (++ws.n), changesBetween: async (a, b) => ({ files: a === b ? [] : files.map(p => ({ path: p })) }),
    laneReset: async () => { ws.resets += 1; }, laneRewind: async (_, c) => { ws.rewound = c; } });
  const worker = new Worker({ call: async (method, params) => { calls.push(params); return { outcome: 'ok' }; }, workRoot: '/none', secretOf: () => null, retryDelayMs: 0, selfLook: true,
    run: async (id, prompt) => { prompts.push(prompt); return prompts.length === 1 ? { tail: '第一份汇报' } : second(); },
    preflight: async () => gates.shift() || { ok: true, preview: { captured: true } }, placeReviewPreview: () => ['.super-agent-preview/desktop.png', '.super-agent-preview/mobile.png'] });
  const go = () => worker.perform(ws, { request: 'r1', folder: '/p', controller: new AbortController(), approvals: new AbortController(), steps: new Map([[1, {}]]) },
    { action: 'write', step: 1, module: 0, name: '首页', round, provider, model: null, prompt: '做首页', ...(role ? { role } : {}) });
  return { go, prompts, calls, ws };
}

test('the AI that made a page sees its pictures once and may change it; the report stays the first one', async () => {
  const h = looker();
  await h.go();
  assert.equal(h.prompts.length, 2);
  assert.match(h.prompts[1], /mobile\.png[\s\S]*做首页/);
  const sent = h.calls.at(-1);
  assert.deepEqual([sent.outcome, sent.output, sent.commit], ['ok', '第一份汇报', 'c2']);
});

test('no second look for code without a page, a later round, or an AI that cannot open pictures', async () => {
  for (const more of [{ files: ['modules/a/store.py'] }, { round: 2 }, { provider: 'deepseek' }]) {
    const h = looker(more);
    await h.go();
    assert.equal(h.prompts.length, 1, JSON.stringify(more));
    assert.equal(h.calls.at(-1).commit, 'c1');
  }
});

test('a second look that fails or breaks the page leaves the first version standing', async () => {
  const failed = looker({ second: async () => { throw Error('额度用完了'); } });
  await failed.go();
  assert.deepEqual([failed.calls.at(-1).outcome, failed.calls.at(-1).commit], ['ok', 'c1']);
  const good = { ok: true, preview: { captured: true } };
  const broke = looker({ gates: [good, { ok: false, problems: ['页面打不开'] }, good] });
  await broke.go();
  assert.equal(broke.ws.rewound, 'c1');
  assert.deepEqual([broke.calls.at(-1).commit, broke.calls.at(-1).gate_problems], ['c1', undefined]);
});
