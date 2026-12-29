'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { test } = require('node:test');
const { classifyReview } = require('../src/risk-classifier');
const { blindReviewer } = require('../src/provider-relay');
const { Workspace } = require('../src/workspace');
const { Settings } = require('../src/settings');
const { Worker } = require('../src/worker');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-blind-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const file = { path: 'src/title.js', status: 'M' };
const green = { files: [file], changedLines: 40, externalAction: false, preflight: { ok: true, testsPassed: true } };
test('only a measured one-file modification passing all five gates can waive a second vendor', () => {
  assert.deepEqual(classifyReview(green), { micro: true, requireIndependent: false });
  const force = change => assert.deepEqual(classifyReview({ ...green, ...change }),
    { micro: false, requireIndependent: true }, JSON.stringify(change));
  for (const files of [[], [file, file], [{ ...file, oldPath: 'old.js' }], ...['A', 'D', 'R', 'T', '?'].map(status => [{ ...file, status }])])
    force({ files });
  for (const changedLines of [41, null, -1, 0, NaN, '2']) force({ changedLines });
  for (const path of ['security.py', 'auth/user.js', 'src\\Permissions.cs', 'budget.js', 'billing.php', 'payment.ts',
    'delivery.js', 'src/write-back.js', 'workspace.js', 'package.json', 'yarn.lock', 'requirements-dev.txt', 'go.mod',
    'Cargo.toml', '.github/workflows/test.yml', 'ci/build', 'config/app.js', 'scripts/tool.py', 'install.sh', '.env.local'])
    force({ files: [{ ...file, path }] });
  for (const externalAction of [undefined, true, 'merge', 'publish', 'paid_train', 'final_export']) force({ externalAction });
  for (const preflight of [undefined, { ok: false, testsPassed: true }, { ok: true }, { ok: true, testsPassed: false }]) force({ preflight });
  force({ alwaysTwo: true });
});

test('reviewDiff measures additions plus deletions from the base, even on a small recheck', async t => {
  const dir = temp(t), project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'title.js'), 'old\n'.repeat(20));
  const ws = Workspace.for(path.join(dir, 'work'), 'r');
  await ws.create(project);
  const change = async (name, body) => {
    fs.writeFileSync(path.join(ws.files, name), body);
    return ws.reviewDiff(await ws.commit('changed'));
  };
  const first = await change('title.js', 'new\n'.repeat(20));
  assert.equal(first.changedLines, 40);
  assert.match(first.text, /-old/);
  assert.match(first.text, /\+new/);
  assert.equal(classifyReview({ ...green, ...first }).micro, true);
  assert.equal((await change('title.js', 'new\n'.repeat(21))).changedLines, 41);
  assert.equal((await change('title.js', Buffer.from([0, 1]))).changedLines, null);
  const many = await change('auth.js', 'secret\n');
  assert.equal(many.files.length, 2);
  assert.equal(classifyReview({ ...green, ...many }).requireIndependent, true);
});

const writer = { provider: 'claude', model: 'sonnet' };
const select = args => blindReviewer({ writer, preferred: writer, available: ['claude', 'codex'], requireIndependent: true, ...args });
test('quota relay uses independent reviewers first, degrades only with a known distinct model, and stops on exhaustion', () => {
  assert.equal(select({}).provider, 'codex');
  assert.equal(select({ requireIndependent: false }).mode, 'micro');
  assert.equal(select({ available: ['claude', 'antigravity', 'codex'], quotas: { codex: { left: 5 }, antigravity: { left: 90 } } }).provider, 'antigravity');
  assert.deepEqual(select({ quotas: { codex: { left: 0 } } }), { provider: 'claude', model: 'opus', mode: 'degraded' });
  assert.equal(select({ failed: ['codex'] }).mode, 'degraded');
  assert.equal(select({ available: ['claude'], reserve: ['codex'], quotas: { codex: { left: 1 } } }).provider, 'codex');
  assert.equal(select({ available: [], reserve: ['claude'], quotas: { claude: { left: 1 } } }).mode, 'degraded');
  const both = [writer, { provider: 'codex', model: 'gpt-6.2-sol' }];
  assert.equal(select({ writers: both, available: ['codex', 'antigravity', 'claude'] }).provider, 'antigravity');
  assert.throws(() => select({ writers: both }), { reviewBlocked: true });
  assert.equal(select({ writer: { provider: 'gemini', model: 'gemini-4-neon-medium' }, available: ['antigravity'] }).model,
    'gemini-4-hydrogen-low');
  assert.throws(() => select({ quotas: { codex: { left: 0 }, claude: { left: 0 } } }), { reviewBlocked: true });
  assert.throws(() => select({ available: ['claude'], writer: { provider: 'claude' } }), { reviewBlocked: true });
  assert.throws(() => select({ available: ['gemini', 'antigravity'], writer: { provider: 'gemini' }, strict: true }), { reviewBlocked: true });
});

test('each global switch persists, overrides the micro exception and blocks single-vendor fallback', t => {
  const file = path.join(temp(t), 'settings.json');
  const settings = new Settings(file);
  assert.deepEqual(settings.blindReview, { strict: false, alwaysTwo: false });
  for (const policy of [{ strict: true, alwaysTwo: false }, { strict: false, alwaysTwo: true }]) {
    settings.setBlindReview(policy);
    const saved = new Settings(file).blindReview;
    assert.deepEqual(saved, policy);
    assert.equal(select({ ...saved, requireIndependent: false }).provider, 'codex');
    assert.throws(() => select({ ...saved, failed: ['codex'] }), { reviewBlocked: true });
  }
  assert.throws(() => settings.setBlindReview({ strict: 'false' }), /refused/);
});

test('named and pinned checks, retries and quota stops go through the same gate', async () => {
  async function check(diff, policy, pinned = false, limit = false) {
    const calls = [], reports = [];
    const worker = new Worker({
      call: async (method, args) => { if (method === 'work.finish' || method === 'work.stop') reports.push([method, args.outcome]); },
      reviewContext: () => ({ available: ['claude', 'codex'], externalAction: false, ...policy }),
      named: () => writer, pickJob: () => writer, secretOf: () => null,
      lessonsFor: () => 'PRIVATE', floorManager: () => ({ context: () => 'PRIVATE' }),
      run: async (id, prompt, options) => {
        calls.push([id, options.blindReview.mode, options.model, options.resume, options.library, prompt.includes('PRIVATE')]);
        if (limit && id === 'codex') throw Object.assign(Error('limited'), { status: 429 });
        return { tail: 'ok' };
      },
    });
    const ws = { reviewDiff: async () => ({ ...green, ...diff, text: '+updated' }), snapshot: async () => null, shareDeps() {} };
    await worker.perform(ws, { request: 'r', folder: '/project', steps: new Map(), controller: new AbortController(), approvals: new AbortController() },
      { action: 'review', name: 'review', module: 0, step: 2, pinned, prompt: 'checked', lessons: ['x'], preflight: green.preflight,
        provider: 'claude', model: 'sonnet', last_writer: 'claude', last_writer_model: 'sonnet' });
    return { calls, reports };
  }
  assert.equal((await check({})).calls[0][1], 'micro');
  for (const diff of [{ files: [file, file] }, { files: [{ ...file, path: 'auth.js' }] }]) {
    for (const pinned of [true, false]) assert.equal((await check(diff, {}, pinned)).calls[0][0], 'codex');
  }
  const relayed = await check({ changedLines: 41 }, {}, false, true);
  assert.deepEqual(relayed.calls[1], ['claude', 'degraded', 'opus', undefined, false, false]);
  assert.deepEqual(relayed.reports, [['work.finish', 'ok']]);
  for (const policy of [{ strict: true }, { alwaysTwo: true }, { available: [] }]) {
    const stopped = await check({}, policy, true, true);
    assert.deepEqual(stopped.reports, [['work.stop', undefined], ['work.finish', 'stopped']]);
    assert.ok(stopped.calls.every(([id]) => id === 'codex'));
  }
});

test('a blind retry gets one format flag for its own module, never the mender note or a replacement', () => {
  const { Mender } = require('../src/mender');
  const mender = new Mender({ pick: () => assert.fail('only blindReviewer may dispatch') });
  const run = { request: 'r', part: 'module:0:check', stage: 'check', blindReview: { provider: 'codex' } };
  const rec = { key: 'module|r|0', request: 'r', type: 'module', module: 0, message: 'AI 连续 2 次没能完成这一步：检查结果的格式不对' };
  const plan = { note: 'PRIVATE_DIAGNOSIS', avoid: ['codex'] };
  mender.ran({ ...run, stage: 'code', part: 'module:0' }, { provider: 'claude', tail: 'PRIVATE_AUTHOR' });
  mender.prepare(rec, plan);
  assert.equal(mender.guide('codex', run), null);
  mender.ran(run, { provider: 'codex', tail: 'PRIVATE_REPORT' });
  mender.prepare({ ...rec, message: '网络断开' }, plan);
  assert.equal(mender.guide('codex', run), null);
  mender.prepare(rec, plan);
  assert.equal(mender.guide('codex', { ...run, request: 'other' }), null);
  assert.equal(mender.guide('codex', { ...run, part: 'module:1:check' }), null);
  assert.deepEqual(mender.guide('codex', run), { reviewFormat: true });
  assert.equal(mender.guide('codex', run), null);
});

test('only the original blind reviewer and model can submit a format repair to the ledger', async () => {
  const bad = '{"verdict":"fine"}', good = '{"verdict":"ok","problems":[],"criteria":[]}';
  for (const job of [select({ strict: true }), select({ available: ['claude'] })]) {
    const options = { mode: 'review', model: job.model, blindReview: job, resume: 'PRIVATE', cwd: '/snapshot' };
    const at = { request: 'r', step: { step: 9 }, prompt: '验收要求和真实改动', provider: job.provider, options };
    const repair = async override => {
      const validated = [], calls = [];
      const worker = new Worker({
        call: async (method, args) => {
          validated.push(args.output);
          return { problem: args.output === bad ? '检查结果的格式不对' : null };
        },
        run: async (provider, prompt, opts) => {
          calls.push({ provider, model: opts.model, resume: opts.resume, repair: opts.flowRepair });
          return { tail: good, actualProvider: provider, actualModel: opts.model, ...override };
        },
      });
      const answer = await worker.readableReview(at, bad);
      assert.deepEqual(calls, [{ provider: job.provider, model: job.model, resume: undefined, repair: true }]);
      return { answer, validated };
    };
    assert.deepEqual(await repair({}), { answer: good, validated: [bad, good] });
    for (const override of [{ actualProvider: 'other' }, { actualModel: 'other' }, { actualModel: null },
      { actualProvider: undefined }, { actualModel: undefined, model: job.model }, { modelFallback: { from: job.model } }]) {
      assert.deepEqual(await repair(override), { answer: bad, validated: [bad] });
    }
  }
});
