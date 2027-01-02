'use strict';
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const test = require('node:test');
const { ForkRegistry, mergeKeyOf, normalizeRef, validateCrossBranchRefs, planSelectiveMerge } = require('../src/core/project-fork');

const MODULE = path.resolve(__dirname, '../src/core/project-fork.js');
const COMMIT = 'a'.repeat(40);
const refs = rows => rows.map(r => r.ref);

function place(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-fork-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state', 'forks.json');
  let at = 100;
  return { file, open: () => new ForkRegistry(file, { now: () => at++ }) };
}
const spec = (branch, more) => ({ projectKey: 'shop', label: '试 ' + branch, baseCommit: COMMIT, branch, ...more });

// One paper on both sides. The source fork read another paper, measured again and rewrote section 3; the main line rewrote section 1.
const world = () => {
  const base = { forkId: null, headHash: 'h0', items: {
    'survey/来源一': { value: '综述', registers: { S1: 'arxiv:1' } },
    'research/结论一': { value: { lr: 0.1, acc: 0.8 }, registers: { F1: 'run1/acc' } },
    'writing/第1节': { value: '背景见 [[S1]]。' },
    'writing/第3节': { value: '准确率 {{F1}}。' } } };
  const target = structuredClone(base), source = { ...structuredClone(base), forkId: 'fork-a', headHash: 'h1' };
  target.headHash = 'h9';
  target.items['writing/第1节'].value = '主线改过的背景 [[S1]]。';
  source.items['survey/来源二'] = { value: '新方法', registers: { S2: 'arxiv:2' } };
  source.items['research/结论二'] = { value: { lr: 0.01, acc: 0.9 }, registers: { F2: 'run2/acc' } };
  source.items['writing/第3节'].value = '准确率 {{F2}}，方法出自 [[S2]]。';
  return { base, target, source };
};
const SECTION = ['writing/第3节', 'survey/来源二', 'research/结论二'];

test('分叉谱系落盘，重启后各条分叉的层和状态仍然隔离', t => {
  const { file, open } = place(t);
  const first = open();
  assert.deepEqual(first.listForks(), []);
  assert.equal(fs.existsSync(file), false);
  const a = first.createFork(spec('try/a'));
  assert.deepEqual(Object.keys(a), ['id', 'projectKey', 'label', 'parentForkId', 'baseCommit', 'branch', 'createdAt', 'status', 'layers', 'merges']);
  assert.deepEqual([a.parentForkId, a.status, a.createdAt, a.layers, a.merges], [null, 'active', 100, {}, []]);
  const b = first.createFork(spec('try/b', { parentForkId: a.id, layers: { survey: { requestId: 'r1', snapshotHash: 'x' } } }));
  first.attachLayer(a.id, 'research', { requestId: 'r2', branch: 'try/a' });
  first.attachLayer(b.id, 'writing', { requestId: 'r3', draftHash: 'd1' });
  first.attachLayer(b.id, 'writing', { requestId: 'r3', draftHash: 'd2' });
  const other = first.createFork(spec('try/a', { projectKey: 'blog' }));

  const next = open();
  assert.deepEqual(next.getFork(a.id).layers, { research: { requestId: 'r2', branch: 'try/a' } });
  assert.deepEqual(next.getFork(b.id).layers, { survey: { requestId: 'r1', snapshotHash: 'x' }, writing: { requestId: 'r3', draftHash: 'd2' } });
  assert.deepEqual(next.listForks({ projectKey: 'shop' }).map(f => f.id), [a.id, b.id]);
  assert.deepEqual(next.listForks({ parentForkId: a.id }).map(f => f.id), [b.id]);
  assert.equal(next.getFork('fork-none'), null);

  next.getFork(a.id).layers.research.branch = '改了返回值';   // a caller's copy is never the record
  next.abandonFork(a.id);
  assert.equal(next.abandonFork(a.id).status, 'abandoned');
  const last = open();
  assert.equal(last.getFork(a.id).layers.research.branch, 'try/a');
  assert.deepEqual(last.listForks({ status: 'active' }).map(f => f.id), [b.id, other.id]);
  assert.throws(() => last.attachLayer(a.id, 'survey', { requestId: 'r', snapshotHash: 'x' }), /FORK_CLOSED/);
  assert.throws(() => last.createFork(spec('try/c', { parentForkId: a.id })), /FORK_CLOSED/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('两条在用的分叉不能共用代码分支，写错的信息不落盘', t => {
  const { file, open } = place(t), r = open();
  const a = r.createFork(spec('try/a')), b = r.createFork(spec('try/b'));
  const saved = fs.readFileSync(file, 'utf8');
  assert.throws(() => r.createFork(spec('Try/A')), /FORK_BRANCH_TAKEN/);
  assert.throws(() => r.attachLayer(b.id, 'research', { requestId: 'r', branch: 'try/a' }), /FORK_BRANCH_TAKEN/);
  assert.throws(() => r.createFork(spec('c', { projectKey: 'blog', parentForkId: a.id })), /FORK_PROJECT/);
  assert.throws(() => r.createFork(spec('c', { parentForkId: 'fork-none' })), /FORK_NOT_FOUND/);
  for (const bad of [{ label: ' ' }, { baseCommit: 'HEAD' }, { branch: '' }, { layers: { build: {} } }, { layers: { survey: { requestId: 'r' } } }])
    assert.throws(() => r.createFork(spec('c', bad)), TypeError);
  for (const [layer, info] of [['build', {}], ['constructor', {}], ['survey', { requestId: 'r', snapshotHash: 'x', approved: 'yes' }]])
    assert.throws(() => r.attachLayer(a.id, layer, info), TypeError);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  r.abandonFork(a.id);
  r.createFork(spec('try/a'));   // free again once the other one is closed
});

test('记录文件坏了、版本不认识或不见了都会报错，任何写入都不覆盖它', t => {
  const { file, open } = place(t);
  const id = open().createFork(spec('try/a')).id;
  const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  const edit = change => { const data = structuredClone(good); change(data); return JSON.stringify(data); };
  const cases = [
    ['{"version":1,"forks":[', /FORKS_DAMAGED/], ['', /FORKS_DAMAGED/], ['null', /FORKS_DAMAGED/], ['[]', /FORKS_DAMAGED/],
    [edit(d => { d.version = 2; }), /FORKS_VERSION/],
    [edit(d => { d.forks[0].status = 'paused'; }), /FORKS_DAMAGED/],
    [edit(d => { d.forks[0].parentForkId = d.forks[0].id; }), /FORKS_DAMAGED/],
    [edit(d => { d.forks.push(d.forks[0]); }), /FORKS_DAMAGED/],
    [edit(d => { d.forks[0].merges.push({ mergeKey: 'x' }); }), /FORKS_DAMAGED/],
  ];
  for (const [raw, error] of cases) {
    fs.writeFileSync(file, raw);
    for (const act of [r => r.listForks(), r => r.createFork(spec('try/b')), r => r.abandonFork(id)]) assert.throws(() => act(open()), error);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
  fs.unlinkSync(file);
  assert.throws(() => open().listForks(), /FORKS_MISSING/);
  assert.throws(() => open().createFork(spec('try/b')), /FORKS_MISSING/);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, JSON.stringify(good));
  assert.equal(open().getFork(id).branch, 'try/a');
});

test('首次写入前就中断，不会被当成记录丢失', t => {
  const { file, open } = place(t);
  assert.throws(() => open().createFork(spec('try/a', { label: '' })), TypeError);
  assert.equal(fs.existsSync(file + '.lock.sqlite'), true);
  assert.deepEqual(open().listForks(), []);
  open().createFork(spec('try/a'));
});

test('几个进程同时写，谁的记录都不丢', async t => {
  const { file, open } = place(t);
  const code = 'const { ForkRegistry } = require(process.argv[1]); const r = new ForkRegistry(process.argv[2]);' +
    'for (let i = 0; i < 5; i++) r.createFork({ projectKey: "shop", label: "并发", baseCommit: "' + COMMIT + '", branch: process.argv[3] + i });';
  await Promise.all(['a', 'b', 'c'].map(name => promisify(execFile)(process.execPath, ['-e', code, MODULE, file, name])));
  assert.equal(new Set(open().listForks().map(f => f.branch)).size, 15);
});

test('同一个引用的几种写法算一个，认不出的写法不放行', () => {
  for (const ref of ['S1', 'S-1', 'S-01', 's1', 'Ｓ１', 'S–01']) assert.equal(normalizeRef(ref), 'S1', ref);
  assert.equal(normalizeRef('F-12'), 'F12');
  assert.equal(normalizeRef('M-0A1B2C3D'), 'M-0a1b2c3d');
  for (const ref of ['S0', 'S', 'X1', 'S1-S3', 'M-0a1b2c3', 'M-variant', 'M0a1b2c3d', '', null, 7]) assert.equal(normalizeRef(ref), null, String(ref));

  const target = { id: null, refs: { 'S-01': 'arxiv:1', 'M-0a1b2c3d': '第一批' } };
  const source = { id: 'fork-a', refs: { S1: 'arxiv:1', F2: 'run2/acc', 'M-0A1B2C3D': '第一批' }, carried: ['F-02'] };
  assert.deepEqual(validateCrossBranchRefs(target, ['S1', 'S-01', 'F2', 'F-02', 'M-0a1b2c3d'], source), { ok: true, missingRefs: [], foreignRefs: [] });
  const odd = validateCrossBranchRefs(target, ['S1-S3', null, {}, 'M-variant'], source);
  assert.equal(odd.ok, false);
  assert.equal(odd.missingRefs.length, 4);
  assert.throws(() => validateCrossBranchRefs({ id: null, refs: { S1: 'a', 'S-01': 'b' } }, [], source), /REF_AMBIGUOUS/);
  assert.throws(() => validateCrossBranchRefs({ id: null, refs: { S1: '' } }, [], source), TypeError);
  assert.throws(() => validateCrossBranchRefs({ id: null, refs: ['S1'] }, [], source), TypeError);
});

test('悬空的、没一并合回的、编号相同但不是同一份的、第三条分叉的引用都拦下', () => {
  const target = { id: 'fork-t', refs: { S1: 'arxiv:1', F1: 'run1/acc' } };
  const source = { id: 'fork-a', refs: { S1: 'arxiv:9', S2: 'arxiv:2', F1: 'run1/acc', F3: 'run3/acc' }, carried: ['F3'] };
  const check = (...list) => { const out = validateCrossBranchRefs(target, list, source); return [out.ok, refs(out.missingRefs), refs(out.foreignRefs)]; };
  assert.deepEqual(check('F1', 'F3'), [true, [], []]);
  assert.deepEqual(check('S7'), [false, ['S7'], []]);
  assert.deepEqual(check('S2'), [false, ['S2'], []]);   // registered in the source, but it stays behind
  assert.deepEqual(check('S-01'), [false, [], ['S1']]);   // both sides have an S1, of different papers
  assert.deepEqual(check({ ref: 'F1', forkId: 'fork-z' }), [false, [], ['F1']]);
  assert.deepEqual(check({ ref: 'S1', forkId: 'fork-t' }), [true, [], []]);
  assert.deepEqual(check({ ref: 'F1', identity: 'run8/acc' }), [false, [], ['F1']]);
  const silent = validateCrossBranchRefs(target, ['S1'], { id: 'fork-a' });   // the number exists, nobody says what it means
  assert.deepEqual([silent.ok, refs(silent.missingRefs)], [false, ['S1']]);
});

test('只合回挑中的条目，主线自己的改动留着，输入不被改动', () => {
  const w = world(), before = structuredClone(w);
  const plan = planSelectiveMerge({ ...w, picks: SECTION });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes, [{ id: 'research/结论二', op: 'add' }, { id: 'survey/来源二', op: 'add' }, { id: 'writing/第3节', op: 'update' }]);
  assert.equal(plan.items['writing/第3节'].value, '准确率 {{F2}}，方法出自 [[S2]]。');
  assert.equal(plan.items['writing/第1节'].value, '主线改过的背景 [[S1]]。');
  assert.equal(plan.complete, true);
  const one = planSelectiveMerge({ ...w, picks: ['research/结论二'] });
  assert.deepEqual([one.ok, one.complete, Object.keys(one.items).length], [true, false, 5]);
  assert.equal(one.items['writing/第3节'].value, '准确率 {{F1}}。');
  one.items['research/结论二'].value.acc = 0;
  assert.deepEqual(w, before);
  assert.throws(() => planSelectiveMerge({ ...w, picks: ['writing/第9节'] }), /第9节/);
  for (const picks of [[], [''], undefined, 'writing/第3节']) assert.throws(() => planSelectiveMerge({ ...w, picks }), TypeError);
});

test('条目里的引用靠不住就整批不合回', () => {
  const w = world();
  const alone = planSelectiveMerge({ ...w, picks: ['writing/第3节'] });
  assert.deepEqual([alone.ok, alone.receipt, refs(alone.missingRefs)], [false, null, ['F2', 'S2']]);
  assert.deepEqual(alone.items, w.target.items);

  w.target.items['survey/主线来源'] = { value: '主线也找了一篇', registers: { S2: 'arxiv:77' } };
  assert.deepEqual(refs(planSelectiveMerge({ ...w, picks: SECTION }).foreignRefs), ['S2']);
  assert.deepEqual(refs(planSelectiveMerge({ ...w, picks: ['survey/来源二'] }).foreignRefs), ['S2']);   // cited by nobody yet, still taken

  const cite = (value, extra) => { const x = world(); x.source.items['writing/第3节'] = { value, ...extra }; return planSelectiveMerge({ ...x, picks: ['writing/第3节'] }); };
  assert.equal(cite('用 S3 存储桶，F1 分数，M-estimator 和 M-2 螺丝').ok, true);
  assert.deepEqual(refs(cite('见 [[S1，S-08]]').missingRefs), ['S8']);
  assert.deepEqual(refs(cite('见 [[S1-S3]]').missingRefs), ['S1-S3']);
  assert.deepEqual(refs(cite({ 表: [{ 格: '实测记录 M-0a1b2c3d' }] }).missingRefs), ['M-0a1b2c3d']);
  assert.deepEqual(refs(cite('实测记录 M-0a1b2c3').missingRefs), ['M-0a1b2c3']);
  assert.deepEqual(refs(cite('没写标记', { refs: ['S-09'] }).missingRefs), ['S9']);
  assert.deepEqual(refs(cite('抄来的', { refs: [{ ref: 'S1', forkId: 'fork-z' }] }).foreignRefs), ['S1']);
});

test('合回不能抽走或换掉主线还在引用的登记', () => {
  const gone = world();
  delete gone.source.items['survey/来源一'];
  assert.deepEqual(refs(planSelectiveMerge({ ...gone, picks: ['survey/来源一'] }).missingRefs), ['S1']);
  const swapped = world();
  swapped.source.items['survey/来源一'].registers.S1 = 'arxiv:另一篇';
  assert.deepEqual(refs(planSelectiveMerge({ ...swapped, picks: ['survey/来源一'] }).foreignRefs), ['S1']);
});

test('两边改了同一条就标出冲突，目标原值不动，也不给回执', () => {
  const w = world();
  w.target.items['writing/第3节'].value = '主线也改了 {{F1}}。';
  const plan = planSelectiveMerge({ ...w, picks: SECTION });
  assert.deepEqual([plan.ok, plan.receipt, plan.complete], [false, null, false]);
  assert.deepEqual(plan.conflicts, [{ id: 'writing/第3节', base: w.base.items['writing/第3节'], target: w.target.items['writing/第3节'],
    source: w.source.items['writing/第3节'] }]);
  assert.deepEqual(plan.items, w.target.items);
  assert.equal(planSelectiveMerge({ ...w, picks: SECTION.slice(1) }).ok, true);   // the rest can still go in

  const conflict = (edit, id) => { const x = world(); edit(x); return planSelectiveMerge({ ...x, picks: [id] }).conflicts.map(c => [c.target, c.source].map(Boolean)); };
  const s3 = 'writing/第3节', fresh = 'writing/第5节';
  assert.deepEqual(conflict(x => { delete x.target.items[s3]; }, s3), [[false, true]]);
  assert.deepEqual(conflict(x => { delete x.source.items[s3]; x.target.items[s3].value = '改'; }, s3), [[true, false]]);
  assert.deepEqual(conflict(x => { x.target.items[fresh] = { value: 1 }; x.source.items[fresh] = { value: 2 }; }, fresh), [[true, true]]);
  assert.deepEqual(conflict(x => { x.target.items[fresh] = { value: { a: 1, b: 2 } }; x.source.items[fresh] = { value: { b: 2, a: 1 } }; }, fresh), []);
  const removed = world();
  delete removed.source.items['writing/第1节'];
  removed.target.items['writing/第1节'] = removed.base.items['writing/第1节'];
  assert.equal('writing/第1节' in planSelectiveMerge({ ...removed, picks: ['writing/第1节'] }).items, false);
});

test('外部副作用一律剥离，不靠条目自己承认', () => {
  const effects = [{ sideEffect: true }, { sideEffect: 'true' }, { sideEffect: 1 }, { sideEffect: null }, { SIDE_EFFECT: 'false' }, { type: 'github_pr' },
    { type: 'GitHub-PR', sideEffect: false }, { kind: ' PAYMENT ' }, { action: 'externalMcpWrite' }, { action_type: ['external_mcp_write'] },
    { value: { steps: [{ type: 'payment', amount: 9 }] } }];
  for (const [i, effect] of effects.entries()) {
    const w = world();
    w.source.items['research/动作'] = { value: '第 ' + i + ' 种', ...effect };
    const plan = planSelectiveMerge({ ...w, picks: [...SECTION, 'research/动作'] });
    assert.deepEqual([plan.ok, plan.sideEffects.map(s => s.id), 'research/动作' in plan.items, plan.receipt.stripped, plan.complete],
      [true, ['research/动作'], false, ['research/动作'], true], JSON.stringify(effect));
  }
  const w = world();
  w.source.items['research/结论二'].sideEffect = false;
  w.source.items['research/结论二'].value.note = '比较了 payment 和 github_pr 两种流程';
  assert.deepEqual(planSelectiveMerge({ ...w, picks: SECTION }).sideEffects, []);
  // A record of something already done on the main line is not removed or rewritten by a fork either.
  w.base.items['research/已付'] = w.target.items['research/已付'] = { value: '已付 9 元', type: 'payment' };
  w.source.items['research/已付'] = { value: '改成没付' };
  const paid = planSelectiveMerge({ ...w, picks: ['research/已付'] });
  assert.deepEqual([paid.noop, paid.items['research/已付'].value, paid.sideEffects.length], [true, '已付 9 元', 1]);
  // What is stripped registers nothing.
  const lost = world();
  lost.source.items['survey/来源二'].sideEffect = true;
  assert.deepEqual(refs(planSelectiveMerge({ ...lost, picks: SECTION }).missingRefs), ['S2']);
});

test('同一批重复合回严格幂等，重启后也是', t => {
  const { file, open } = place(t);
  const fork = open().createFork(spec('try/a')), w = world();
  w.source.forkId = fork.id;
  const merge = (registry, more) => planSelectiveMerge({ ...w, picks: SECTION, existingReceipts: registry.getFork(fork.id).merges, ...more });
  const plan = merge(open());
  assert.equal(plan.mergeKey, mergeKeyOf({ sourceForkId: fork.id, targetForkId: null, pickIds: [...SECTION].reverse(), sourceHeadHash: 'h1' }));
  assert.equal(plan.mergeKey, createHash('sha256').update(JSON.stringify([fork.id, null, [...SECTION].sort(), 'h1'])).digest('hex'));

  // Stopped after storing the items, before the receipt: planning again changes nothing and hands out an equal key.
  const again = merge(open(), { target: { ...w.target, items: plan.items } });
  assert.deepEqual([again.noop, again.changes, again.mergeKey, again.complete], [true, [], plan.mergeKey, true]);

  const done = open().recordMerge(fork.id, plan.receipt);
  assert.deepEqual([done.alreadyApplied, done.receipt.applied], [false, [...SECTION].sort()]);
  const saved = fs.readFileSync(file, 'utf8');
  for (const r of [open(), open()]) assert.deepEqual(r.recordMerge(fork.id, plan.receipt), { alreadyApplied: true, noop: true });
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  assert.equal(open().getFork(fork.id).status, 'merged');
  assert.deepEqual(merge(open()), { alreadyApplied: true, noop: true });
  assert.deepEqual(merge(open(), { picks: [...SECTION, ...SECTION].reverse() }), { alreadyApplied: true, noop: true });
  // The main line moved on: still done, neither a conflict nor an overwrite.
  w.target.items['writing/第3节'] = { value: '合回以后又改了' };
  assert.deepEqual(merge(open()), { alreadyApplied: true, noop: true });
  assert.equal(merge(open(), { source: { ...w.source, headHash: 'h2' } }).alreadyApplied, false);
});

test('各段拼接分得开，主线和叫 null 的分叉不是一回事', () => {
  const key = (sourceForkId, targetForkId, pickIds, sourceHeadHash) => mergeKeyOf({ sourceForkId, targetForkId, pickIds, sourceHeadHash });
  const keys = [key('ab', 'c', ['d'], 'e'), key('a', 'bc', ['d'], 'e'), key('ab', 'c', ['de'], ''), key('ab', 'c', ['d', 'e'], ''), key('ab', 'c', ['d,e'], ''),
    key('ab', null, ['d'], 'e'), key('ab', 'null', ['d'], 'e')];
  assert.equal(new Set(keys).size, keys.length);
});

test('只合回一部分时分叉还开着，回执不能伪造或记错分叉', t => {
  const { open } = place(t), r = open(), w = world();
  const a = r.createFork(spec('try/a')), b = r.createFork(spec('try/b'));
  w.source.forkId = a.id;
  const part = planSelectiveMerge({ ...w, picks: ['research/结论二'] }).receipt;
  for (const bad of [null, { ...part, mergeKey: 'x' }, { ...part, sourceHeadHash: 'h2' }, { ...part, applied: ['writing/第3节'] }, { ...part, approved: true }])
    assert.throws(() => r.recordMerge(a.id, bad), TypeError);
  assert.throws(() => r.recordMerge(b.id, part), TypeError);
  r.recordMerge(a.id, part);
  assert.equal(r.getFork(a.id).status, 'active');
  w.target.forkId = b.id;   // all of it, but into a sibling: it has not gone back to where it came from
  r.recordMerge(a.id, planSelectiveMerge({ ...w, picks: SECTION }).receipt);
  assert.deepEqual([r.getFork(a.id).status, r.getFork(a.id).merges.length, r.getFork(b.id).merges.length], ['active', 2, 0]);
  w.target.forkId = null;
  r.recordMerge(a.id, planSelectiveMerge({ ...w, picks: SECTION }).receipt);
  assert.equal(open().getFork(a.id).status, 'merged');
  assert.throws(() => r.abandonFork(a.id), /FORK_CLOSED/);
  r.abandonFork(b.id);
  w.source.forkId = b.id;
  assert.throws(() => r.recordMerge(b.id, planSelectiveMerge({ ...w, picks: SECTION }).receipt), /FORK_CLOSED/);
  w.source.forkId = a.id;
  w.target.forkId = a.id;
  assert.throws(() => planSelectiveMerge({ ...w, picks: SECTION }), TypeError);
});
