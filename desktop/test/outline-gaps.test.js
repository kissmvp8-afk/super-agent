'use strict';
// 自己补漏掉的模块 (outline-gaps.js + worker.js extend) against the real Python ledger; the AIs are functions here.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const gaps = require('../src/outline-gaps');
const providers = require('../src/providers');
const difficulty = require('../src/difficulty');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { Worker } = require('../src/worker');
const { stopBackend, removeDir } = require('./cleanup');

const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const JOBS = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } };
const plan = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ name: 'M' + i, difficulty: 'normal', dispatch: JOBS, ...more }));

test('asks only when the added part costs clearly more', () => {
  const normal = { level: 'normal', dispatch: JOBS };
  assert.equal(gaps.costly({ planned: plan(1), ...normal }), null, 'one ordinary module is never much');
  assert.equal(gaps.costly({ planned: [...plan(1), ...plan(1, { added: true })], ...normal }), null);
  assert.match(gaps.costly({ planned: [...plan(1), ...plan(2, { added: true })], ...normal }), /300%/);
  assert.equal(gaps.costly({ planned: [...plan(8), ...plan(3, { added: true })], ...normal }), null, 'half of a big plan is fine');
  assert.match(gaps.costly({ planned: [...plan(8), ...plan(4, { added: true })], ...normal }), /63%/);
  const paid = { ...JOBS, write: { provider: 'deepseek', model: 'deepseek/deepseek-flash' } };
  assert.match(gaps.costly({ planned: plan(3), level: 'light', dispatch: paid }), /按量付费/);
  assert.equal(gaps.costly({ planned: plan(3, { dispatch: paid }), level: 'light', dispatch: paid }), null);
});

test('the module gets the model its difficulty calls for, checked by another AI', () => {
  const agents = ['claude', 'codex'].map(id => ({ id, models: providers.MODELS[id].options.map(([model]) => ({ model })) }));
  const base = { agents, tiers: difficulty.modelTiers(agents, providers.modelFor), modelFor: providers.modelFor, ranking: providers.RANKING, mode: 'balanced', fallback: JOBS };
  const module = { name: '导入旧账', what: '把旧表格读进来' };
  assert.equal(gaps.levelOf(4, difficulty.DEFAULT), 'hard');
  assert.deepEqual(gaps.assign(module, { ...base, level: 'hard' }).write, { provider: 'claude', model: providers.modelFor('claude', 'hard') });
  const normal = gaps.assign(module, { ...base, level: 'normal' });
  assert.deepEqual([normal.write.model, normal.review.provider], [providers.modelFor('claude', 'normal'), 'codex']);
  assert.equal(gaps.assign(module, { ...base, level: 'normal', roles: { write: 'codex' } }).write.provider, 'codex', 'the writer the user pinned');
  assert.equal(gaps.assign(module, { ...base, level: 'normal', agents: [agents[0]] }).review.provider, 'claude', 'one AI only: it does both');
  assert.deepEqual(gaps.assign(module, { ...base, level: 'normal', agents: [] }).write, JOBS.write);
});

test('the words: said once in the chat; a card says why it asks and what each answer means', () => {
  const words = { title: '做一个记账小工具', module: { name: '导入旧账', what: '读旧表格' }, why: '旧账进不来。', who: 'Claude 写，ChatGPT 检查' };
  assert.equal(gaps.addedText(words), '「做一个记账小工具」做到一半，发现大纲漏了一块，我自己补上了「导入旧账」：旧账进不来。\nClaude 写，ChatGPT 检查，不用你做什么。');
  const card = gaps.askCard({ ...words, changesGoal: true, costs: null });
  assert.deepEqual(card.buttons, ['加上（推荐）', '不加']);
  assert.match(card.detail, /改变原来定的目标/);
});

async function run(onNewModule, check) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gaps-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  const call = (method, params) => backend.request(method, { folder: project, ...params });
  try {
    const request = (await call('request.submit', { text: '做一个记账小工具' })).id;
    const outline = { goal: '记账小工具', questions: [], modules: [{ name: '记一笔账', folder: 'entry', what: '记下来', criteria: [{ text: '能用', check: 'auto' }], dispatch: JOBS }] };
    const version = await call('outline.edit', { request, outline });
    await call('outline.approve', { request, version: version.version, digest: version.digest });
    await call('work.start', { request });
    const wrote = [], errors = [];
    const worker = new Worker({ call, workRoot: path.join(dir, 'work'), secretOf: () => null, onNewModule,
      onEvent: (kind, e) => { if (kind === 'error') errors.push(e.message); },
      run: async (_id, prompt, options) => {
        if (options.mode === 'review') return { tail: '<<<REVIEW_JSON\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"看过"}]}\nREVIEW_JSON>>>' };
        const name = /这次只做模块 \d+：(.*)/.exec(prompt)[1];
        wrote.push(name);
        fs.writeFileSync(path.join(options.cwd, name + '.txt'), String(wrote.length));
        const report = { summary: '做好了', how_to_try: '看', ...(wrote.length === 1 ? {
          new_modules: [{ folder: 'import-old', name: '导入旧账', what: '读旧表格', why: '旧账进不来', criteria: ['每一行都在'] }],
          waiting_for: [{ folder: 'import-old', why: '要它的数据' }] } : {}) };
        return { tail: '<<<RESULT_JSON\n' + JSON.stringify(report) + '\nRESULT_JSON>>>' };
      } });
    await worker.begin(project, request);
    await check({ state: await call('work.state', { request }), wrote, errors, worker, request });
  } finally { await stopBackend(backend); await removeDir(dir); }
}
const yes = { accept: true, dispatch: JOBS, difficulty: 'normal', kind: 'data' };

test('a missing module is added, built first, and the one that waited goes on', { skip: !hasGit }, async () => {
  const told = [];
  await run(async ({ proposal }) => ({ ...yes, told: () => told.push(proposal.module.name) }), ({ state, wrote, errors, worker, request }) => {
    assert.deepEqual(errors, []);
    assert.equal(state.finished, true);
    assert.deepEqual(wrote, ['记一笔账', '导入旧账', '记一笔账']);
    assert.deepEqual(told, ['导入旧账']);
    assert.ok(fs.existsSync(path.join(worker.workspace(request).files, '导入旧账.txt')));
  });
});

test('the user is asked without stopping the loop, and 不加 lets the module go on without it', { skip: !hasGit }, async () => {
  await run(async () => ({ ask: async () => { await new Promise(r => setTimeout(r, 200)); return { accept: false, reason: '用户决定不加' }; } }), ({ state, wrote, errors }) => {
    assert.deepEqual(errors, []);
    assert.equal(state.finished, true);
    assert.deepEqual(wrote, ['记一笔账', '记一笔账']);
    assert.equal(state.modules.length, 1);
  });
});

test('a module that cannot be arranged is turned down instead of holding the work up', { skip: !hasGit }, async () => {
  await run(async () => { throw new Error('坏了'); }, ({ state, errors }) => {
    assert.equal(state.finished, true);
    assert.deepEqual(errors, ['坏了']);
  });
});
