'use strict';
// 大纲页的转轮 (outline-dials.js, request-tuning.js settle, renderer/stage-dials.js): what a turn shows, what it writes, what it leaves alone.
const test = require('node:test');
const assert = require('node:assert/strict');
const dials = require('../src/outline-dials');
const tuning = require('../src/request-tuning');
const page = require('../src/renderer/stage-dials');

const sonnet = { provider: 'claude', model: 'sonnet' }, opus = { provider: 'claude', model: 'opus' };
const sol = { provider: 'codex', model: 'gpt-6.2-sol' }, astra = { provider: 'codex', model: 'gpt-6.3-astra' };
const neon = { provider: 'antigravity', model: 'gemini-4-neon-high' };
const agents = [
  { id: 'claude', name: 'Claude', models: [{ model: 'sonnet', label: 'Sonnet（省额度）' }, { model: 'opus', label: 'Opus（质量高）' }] },
  { id: 'codex', name: 'ChatGPT（Codex）', models: [{ model: 'gpt-6.2-sol', label: 'GPT-6.2 Sol（省额度）' }, { model: 'gpt-6.3-astra', label: 'GPT-6.3 Astra（质量高）' }] },
  { id: 'antigravity', name: 'Antigravity（Gemini）', models: [{ model: 'gemini-4-neon-high', label: 'Gemini 4 Neon High' }] },
];
const tiers = { claude: { light: 'sonnet', normal: 'sonnet', hard: 'opus' }, codex: { light: 'gpt-6.2-sol', normal: 'gpt-6.2-sol', hard: 'gpt-6.3-astra' } };
const mod = (folder, write, review, difficulty = 'normal', extra = {}) => ({ folder, name: folder, difficulty, dispatch: { write, review }, ...extra });
const outline = () => ({ roles: [{ id: 'r1', name: '前端', steps: ['write'], ai: opus, parts: { write: { task: '做页面', ai: opus } } }],
  modules: [mod('store', opus, astra, 'hard'), mod('entry', sonnet, sol), mod('sync', astra, opus, 'hard'), mod('look', opus, sol, 'normal', { roles: { write: 'r1' } })] });
const recommended = { store: { write: opus, review: astra }, entry: { write: sonnet, review: sol }, sync: { write: astra, review: opus }, look: { write: opus, review: sol } };
const look = (entry = null, o = outline()) => dials.view({ latest: { outline: o }, recommended }, { agents, entry, plan: neon, tiers,
  effortOf: (id, model, side, level) => require('../src/providers').workEffort(id, model, side, level), presetOf: () => null });
const at = (view, folder) => view.modules.find(m => m.folder === folder);

test('the drums show who really does each stage, /model and /effort included', () => {
  const plain = look();
  assert.deepEqual(plain.rows.map(r => r.label), ['Sonnet', 'Opus', 'Sol', 'Astra', 'Neon High']);
  assert.equal(at(plain, 'entry').write.model, 'sonnet');
  assert.equal(at(plain, 'entry').write.effort, 'medium');
  assert.deepEqual(plain.plan.job, neon);
  assert.equal(plain.final.job, null, 'the finished product: chosen by itself');
  assert.equal(at(plain, 'look').write.fixed, '前端');
  assert.ok(plain.rows.every(r => r.why.write.length < 40));
  const store = new tuning.TuningStore(null); store.save = () => {};
  store.set('q', { stage: 'code', model: { ...neon, label: 'Neon' } });
  store.set('q', { part: 'module:1:check', effort: { level: 'medium' } });
  store.set('q', { stage: 'final', model: { provider: 'claude', model: 'haiku', label: 'Claude Haiku' } });
  const tuned = look(store.get('q'));
  assert.equal(at(tuned, 'entry').write.provider, 'antigravity');
  assert.equal(at(tuned, 'entry').write.effort, null, 'Gemini takes no thinking level per run');
  assert.equal(at(tuned, 'entry').review.effort, 'medium');
  assert.equal(tuned.final.job.model, 'haiku');
  assert.ok(tuned.rows.some(r => r.model === 'haiku'), 'a model no list offers still has a row');
  assert.equal(dials.view({ latest: null }), null);
  assert.equal(look(null, { modules: [mod('one', sonnet, sol)] }).final, null, 'a single module without a page is not looked at again');
});

test('the recommended writer follows the difficulty within its AI', () => {
  const o = outline();
  o.modules[1].difficulty = 'hard';
  assert.equal(at(look(null, o), 'entry').write.best.model, 'opus');
});

test('a turn for the whole stage is written into every module, except those whose role names its AI', () => {
  const ops = [{ kind: 'jobs', every: true, jobs: ['store', 'entry', 'sync', 'look'].map(folder => ({ folder, side: 'write', job: neon })) }];
  const done = dials.apply(outline(), null, ops, { recommended });
  assert.deepEqual(done.outline.modules.map(m => m.dispatch.write.provider), ['antigravity', 'antigravity', 'antigravity', 'claude']);
  assert.deepEqual(done.outline.modules[0].dispatch.review, astra);
  assert.deepEqual(done.patches, [{ follow: { side: 'write', model: { ...neon, label: neon.model } } }]);
  assert.equal(done.chosen.length, 3);
});

test('a module added later follows the AI the whole stage was turned to, its checker being another one', () => {
  const choices = agents.flatMap(a => a.models.map(m => ({ provider: a.id, model: m.model })));
  const entry = { follow: { write: { ...astra, label: 'Astra' } } };
  const added = { folder: 'export', dispatch: { write: sonnet, review: sol }, fixed_dispatch: [] };
  const got = dials.follow({ difficulty: 'normal' }, added, entry, choices);
  assert.deepEqual(got.write, astra);
  assert.notEqual(got.review.provider, 'codex');
  assert.deepEqual(dials.follow({}, { ...added, fixed_dispatch: ['write', 'review'] }, entry, choices), {}, 'the modules it had before keep theirs');
  assert.deepEqual(dials.follow({}, added, null, choices), {});
  const store = new tuning.TuningStore(null); store.save = () => {};
  for (const p of dials.apply(outline(), null, [page.jobsOp(look(), 'write', null, neon)], { recommended }).patches) store.set('q', p);
  assert.equal(store.get('q').follow.write.provider, 'antigravity');
  assert.equal(tuning.label(store.get('q')), '', 'nothing the person has to read');
  for (const p of dials.apply(outline(), store.get('q'), [page.jobsOp(look(), 'write', null, null)], { recommended }).patches) store.set('q', p);
  assert.equal(store.get('q'), null, '按难度配: nothing to follow any more');
});

test('after the start the outline stays as confirmed: a turn becomes that module\'s own setting, finished ones are left alone', () => {
  const state = { latest: { outline: outline() }, recommended, approval: { version: 1 } };
  const v = dials.view(state, { agents, plan: neon, work: { modules: [{ done: true }, { done: false }, { done: false }, { done: false }] } });
  assert.ok(v.started && !v.over && v.modules[0].done);
  const op = page.jobsOp(v, 'write', null, neon);
  assert.ok(!op.jobs.some(j => j.folder === 'store'));
  const { patches } = dials.apply(outline(), null, [op], { recommended, done: new Set(['store']) });
  assert.equal(patches[0].follow.model.provider, 'antigravity', 'and a module added later goes there too');
  assert.deepEqual(patches.slice(1).map(p => [p.part, p.model.provider]), [['module:1', 'antigravity'], ['module:2', 'antigravity']]);
});

test('a module the app added during the work is on the drums too, and turning it is said for that module', async () => {
  const state = { latest: { version: 1, outline: outline() }, recommended, approval: { version: 1 } };
  const work = { modules: [...outline().modules.map(m => ({ ...m, done: true })),
    { folder: 'save', name: '账目保存', level: 'normal', done: false, added: { why: '没人管保存', by: 'entry' }, dispatch: { write: sonnet, review: sol } }] };
  const v = dials.view(state, { agents, plan: neon, work });
  assert.equal(v.modules.length, 5);
  assert.ok(!v.over && at(v, 'save').added && !at(v, 'save').done);
  assert.deepEqual(at(v, 'save').write.best, sonnet);
  assert.equal(state.latest.outline.modules.length, 4, 'the confirmed outline itself stays');
  let handler = null;
  const said = [];
  dials.register({ handle: (_name, fn) => { handler = fn; }, folder: () => '/p', state: async () => state, edit: async () => assert.fail('frozen'),
    look: () => v, entry: () => null, tune: (_r, p) => said.push(p), record: () => {} });
  await handler('q', [{ kind: 'jobs', every: false, jobs: [{ folder: 'save', side: 'write', job: opus }] }]);
  assert.deepEqual(said.map(p => [p.part, p.model.model]), [['module:4', 'opus']]);
});

test('an earlier /model gives way to the drum, and only where the drum was turned', () => {
  const store = new tuning.TuningStore(null); store.save = () => {};
  store.set('q', { stage: 'code', model: { ...sol, label: 'Sol' } });
  const turn = ops => { const r = dials.apply(outline(), store.get('q'), ops, { recommended }); for (const p of r.patches) store.set('q', p); return r; };
  const writes = i => tuning.overrideFor(store.get('q'), 'code', 'module:' + i);
  turn([{ kind: 'jobs', every: false, jobs: [{ folder: 'entry', side: 'write', job: opus }] }]);
  assert.equal(writes(1).model, 'opus');
  assert.equal(writes(0).provider, 'codex', 'the others keep what /model said');
  turn([{ kind: 'jobs', every: true, jobs: ['store', 'entry', 'sync'].map(folder => ({ folder, side: 'write', job: neon })) }]);
  assert.deepEqual([writes(0), writes(1)], [{}, {}], 'nothing is left to win over the outline');
  store.set('q', { model: { ...sol, label: 'Sol' } });   // 「/model sol」 on the whole request
  turn([{ kind: 'jobs', every: true, jobs: [{ folder: 'store', side: 'write', job: opus }] }]);
  assert.equal(writes(0).model, 'opus');
  turn([{ kind: 'reset', jobs: Object.entries(recommended).map(([folder, r]) => ({ folder, side: 'write', job: r.write })) }]);
  assert.equal(store.get('q'), null, '按推荐 clears everything said for this request');
});

test('thinking levels go to the stage or to one module, and the whole stage wins over earlier ones', () => {
  const store = new tuning.TuningStore(null); store.save = () => {};
  const turn = ops => { for (const p of dials.apply(outline(), store.get('q'), ops, { recommended }).patches) store.set('q', p); };
  turn([{ kind: 'effort', stage: 'check', folder: 'sync', level: 'xhigh' }]);
  assert.equal(tuning.overrideFor(store.get('q'), 'check', 'module:2:check').effort, 'xhigh');
  turn([{ kind: 'effort', stage: 'check', folder: null, level: 'medium' }]);
  assert.equal(tuning.overrideFor(store.get('q'), 'check', 'module:2:check').effort, 'medium');
});

test('only what a drum can say gets through', () => {
  const offered = look().rows;
  assert.throws(() => dials.clean([{ kind: 'jobs', jobs: [{ folder: 'store', side: 'write', job: { provider: 'grok', model: null } }] }], offered), /还没连接/);
  assert.throws(() => dials.clean([{ kind: 'effort', stage: 'code', level: 'max' }], offered), /refused/);
  assert.throws(() => dials.clean([{ kind: 'stage', stage: 'code', job: opus }], offered), /refused/);
  assert.throws(() => dials.clean([], offered), /refused/);
});

test('one turn counts as one choice; what the page moved out of the way and the recommended ones do not count', async () => {
  const said = [], saved = [];
  let handler = null;
  dials.register({ handle: (_name, fn) => { handler = fn; }, folder: () => '/p', state: async () => ({ latest: { version: 3, outline: outline() }, approval: null, recommended }),
    edit: async (_f, _r, o, version) => saved.push([version, o]), look: () => look(), entry: () => null, tune: () => {}, record: c => said.push(c) });
  await handler('q', [{ kind: 'jobs', every: true, jobs: [...['store', 'entry'].map(folder => ({ folder, side: 'write', job: neon })), { folder: 'sync', side: 'write', job: astra }, { folder: 'store', side: 'review', job: opus, moved: true }] }]);
  assert.equal(saved.length, 1);
  assert.equal(saved[0][0], 3);
  assert.deepEqual(said.map(c => [c.role, c.to.provider]), [['write', 'antigravity']]);
  await handler('q', [{ kind: 'effort', stage: 'code', folder: null, level: 'high' }]);
  assert.equal(saved.length, 1, 'a thinking level makes no new version');
  assert.deepEqual(said.at(-1), { role: 'write', effort: 'high', source: 'effort' });
});

test('what was said for one module follows it when the outline is rewritten', () => {
  const store = new tuning.TuningStore(null); store.save = () => {};
  store.set('q', { part: 'module:0', effort: { level: 'xhigh' } });
  store.set('q', { part: 'module:1:check', effort: { level: 'medium' } });
  const after = { modules: [{ folder: 'new' }, { folder: 'store' }] };
  for (const p of dials.renumber(store.get('q'), outline(), after)) store.set('q', p);
  assert.deepEqual(store.get('q').parts, { 'module:1': { effort: 'xhigh' } });
});

test('the look at the finished product follows 检查 until it is given its own AI', () => {
  const store = new tuning.TuningStore(null); store.save = () => {};
  store.set('q', { stage: 'check', model: { ...opus, label: 'Opus' } });
  assert.equal(tuning.overrideFor(store.get('q'), 'final').model, 'opus');
  store.set('q', { stage: 'final', model: { ...neon, label: 'Neon' } });
  assert.equal(tuning.overrideFor(store.get('q'), 'final').provider, 'antigravity');
  assert.equal(tuning.parseModel('看成品 neon').stage, 'final');
  store.set('w', { model: { ...opus, label: 'Opus' } });
  assert.deepEqual(tuning.overrideFor(store.get('w'), 'final'), {}, 'a /model for the whole request leaves it independent');
});

// ---- the page's side -------------------------------------------------------------------------------------------------------------
test('writing and checking stay with two families: the checker moves out of the way', () => {
  const v = look();
  const op = page.jobsOp(v, 'write', null, opus);
  assert.equal(op.every, true);
  assert.ok(!op.jobs.some(j => j.folder === 'look'), 'its role names its AI');
  const moved = op.jobs.filter(j => j.moved);
  assert.deepEqual(moved.map(j => [j.folder, j.side]), [['sync', 'review']]);
  assert.notEqual(moved[0].job.provider, 'claude');
  const next = page.applied(v, [op]);
  assert.ok(next.modules.every(m => m.write.provider !== m.review.provider));
  assert.equal(at(v, 'sync').write.provider, 'codex', 'the view it was given is not touched');
});

test('a checker of the writer\'s own family is refused for one module and passed over for the whole stage', () => {
  const v = look();
  assert.equal(page.jobsOp(v, 'review', 'sync', sol), null);
  const op = page.jobsOp(v, 'review', null, astra);
  assert.deepEqual(op.jobs.map(j => j.folder), ['store', 'entry', 'look']);
  const one = { ...v, rows: v.rows.filter(r => r.provider === 'codex') };
  assert.ok(page.jobsOp(one, 'review', 'sync', sol), 'with a single AI it checks its own work');
});

test('a drum stands on 按难度配, on the model, or on 各块不同', () => {
  const v = look();
  assert.equal(page.standing(v, 'write', null), 'auto');
  const mixed = page.applied(v, [page.jobsOp(v, 'write', 'entry', opus)]);
  assert.equal(page.standing(mixed, 'write', null), 'mixed');
  assert.equal(page.standing(mixed, 'write', 'entry'), 'claude|opus');
  const all = page.applied(v, [page.jobsOp(v, 'write', null, neon)]);
  assert.equal(page.standing(all, 'write', null), 'antigravity|gemini-4-neon-high');
  assert.equal(page.standing(page.applied(all, [page.resetOp(all)]), 'write', null), 'auto');
});

test('the recommended row stands in the middle of its drum, the better ones next to it', () => {
  const v = look();
  const keys = page.order(v, 'review', null, 'auto');
  assert.equal(keys.length, v.rows.length + 1);
  assert.ok(keys.indexOf('auto') > 0 && keys.indexOf('auto') < keys.length - 1);
  assert.equal(new Set(keys).size, keys.length);
});

test('after the start the worker gives the step to the AI chosen for that module, records it, and its checker is still another one', async t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Worker } = require('../src/worker');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dials-worker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'a.txt'), 'init\n');
  const steps = [{ action: 'write', step: 1, module: 0, name: '记一笔', round: 1, provider: 'claude', model: 'sonnet', write_provider: 'claude', review_provider: 'codex', level: 'normal', prompt: 'p1', reuse: [] }];
  const ran = [], finished = [];
  const worker = new Worker({ workRoot: path.join(dir, 'work'), secretOf: () => null, pickJob: () => ({ provider: 'claude', model: 'sonnet' }),
    helpers: () => [{ provider: 'claude', model: 'opus' }],
    named: ({ module, action }) => (module === 0 ? { provider: 'codex', model: action === 'write' ? 'gpt-6.3-astra' : 'gpt-6.2-sol' } : null),
    call: async (method, params) => {
      if (method === 'work.interrupted') return { steps: [] };
      if (method === 'work.next') return steps.shift() || { action: 'finished' };
      if (method === 'work.finish') {
        finished.push([params.step, params.provider, params.model]);
        if (params.step === 1) steps.push({ action: 'review', step: 2, module: 0, name: '记一笔', round: 1, provider: 'codex', model: 'gpt-6.2-sol', write_provider: 'claude', review_provider: 'codex', last_writer: 'codex', commit: params.commit, level: 'normal', prompt: 'p2', reuse: [] });
        return { outcome: 'ok' };
      }
      return {};
    },
    run: async (provider, prompt, opts) => { ran.push([opts.mode, provider, opts.model, opts.excludeProviders || []]); if (opts.mode === 'write') fs.writeFileSync(path.join(opts.cwd, 'f.txt'), 'ok'); return { output: 'ok', tail: 'ok' }; } });
  await worker.begin(project, 'q');
  assert.deepEqual(ran[0], ['write', 'codex', 'gpt-6.3-astra', []], 'the outline\'s checker may write it when the person says so');
  assert.deepEqual(finished[0], [1, 'codex', 'gpt-6.3-astra']);
  assert.equal(ran[1][1], 'claude', 'never checked by the AI that wrote it');
});
