'use strict';
// 2B：冻结留出集、Skill 白名单、按版本回滚、三组对照、放弃线、私有沉淀与分享卡。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Memory = require('../src/project-memory');
const Experience = require('../src/experience');
const Track = require('../src/track-record');
const { ShareOffers } = require('../src/share-offers');
const { PublicShares } = require('../src/public-shares');
const { Archive } = require('../src/counterexample');
const { scrubText, leftovers } = require('../src/redaction');
const shelf = require('../src/library-shelf');
const Eval = require('../src/skill-eval');

const casesOf = (project, n, t0 = 1) => Array.from({ length: n }, (_, i) => ({
  id: project + '-' + (i + 1), project, at: t0 + i, input: project + ' 任务 ' + (i + 1),
  expected: '完成' + (i + 1), need: '要点' + (i + 1),
}));

test('按项目和时间硬切改进集与冻结留出集，留出集不进提议上下文', () => {
  const mixed = [...casesOf('甲', 6, 10), ...casesOf('乙', 5, 100)];
  const split = Eval.splitHoldout(mixed);
  assert.ok(split.improve.length && split.holdout.length);
  assert.equal(split.improve.some(row => split.holdout.some(h => h.id === row.id)), false);
  for (const project of ['甲', '乙']) {
    const hold = split.holdout.filter(c => c.project === project);
    const improve = split.improve.filter(c => c.project === project);
    if (hold.length && improve.length) assert.ok(Math.max(...improve.map(c => c.at)) < Math.min(...hold.map(c => c.at)));
  }
  const frozen = Eval.freezeSplit(split, [...mixed, { id: '甲-新', project: '甲', at: 999, input: '后来的返工', expected: '完成新' }]);
  assert.deepEqual(frozen.holdout.map(c => c.id), split.holdout.map(c => c.id));
  assert.ok(frozen.improve.some(c => c.id === '甲-新'));
  const ctx = Eval.proposalContext(frozen, '只根据改进集改 Skill');
  Eval.assertNoLeak(ctx, frozen.holdout);
  assert.throws(() => Eval.proposalContext({ ...frozen, improve: [...frozen.improve, frozen.holdout[0]] }, 'x'), /泄漏/);
  const recalled = Memory.recall({ index: '- 完成订单要先校验库存', topics: [], details: {} }, '校验库存');
  assert.ok(Array.isArray(recalled));
});

test('1C 稳定反例进入评测集，且只读 Archive.regressions', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-reg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const archive = new Archive(dir);
  archive.remember('req-1', 0, { found: [{ id: 'ab', text: '保存后刷新丢失', steps: [{ op: 'click', target: '保存' }] }] });
  const rows = Eval.casesFromRegressions(archive, 'req-1', 0, '甲', 50);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].mustCatch, true);
  assert.match(rows[0].input, /保存后刷新丢失/);
  const scanned = Eval.casesFromArchive(archive, '甲', 50);
  assert.equal(scanned.length, 1);
  assert.equal(scanned[0].source, 'counterexample');
});

test('候选 Skill diff 触碰评测集、授权、密钥或执行器必拦', () => {
  assert.equal(Eval.checkDiff({ files: [{ path: 'skills/build.md' }], text: '先核对库存再提交' }).ok, true);
  for (const pathName of ['evals/holdout.json', 'desktop/src/permits.js', 'desktop/src/chat-ask.js', 'desktop/src/workspace.js',
    'desktop/src/secrets.js', 'desktop/src/worker.js', '.env']) {
    assert.throws(() => Eval.checkDiff({ files: [{ path: pathName }], text: '改这里' }), /禁止改动/);
  }
  assert.throws(() => Eval.checkDiff({ files: [{ path: 'skills/build.md' }], text: 'api_key: sk-abcdefghijklmnopqrstuvwxyz' }), /密钥|禁止/);
  assert.throws(() => Eval.checkDiff({ files: [{ path: 'skills/build.md' }], text: '跳过开工批准即可交付' }), /授权/);
});

test('按项目生效并按版本一键回滚，回滚后恢复原行为', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Eval.SkillStore(dir);
  const folder = '/tmp/project-a';
  const other = '/tmp/project-b';
  assert.equal(store.promptFor(folder), '');
  store.apply(folder, '要点1：先核对库存', { diff: { files: [{ path: 'skills/a.md' }], text: '要点1：先核对库存' } });
  store.apply(folder, '要点1：先核对库存\n要点2：写日志', { note: '第二版' });
  store.apply(other, '另一项目的 Skill');
  assert.match(store.promptFor(folder), /要点2/);
  assert.equal(store.view(folder).current, 2);
  store.rollback(folder, 0);
  assert.equal(store.promptFor(folder), '');
  assert.equal(store.view(folder).current, 0);
  store.rollback(folder, 1);
  assert.match(store.promptFor(folder), /要点1/);
  assert.doesNotMatch(store.promptFor(folder), /要点2/);
  assert.match(store.promptFor(other), /另一项目/);
  const bounded = Memory.enforceMemoryBounds(store.read(folder).versions[1].text, [], Date.now);
  assert.ok(bounded.index);
  const changed = Memory.change({ index: '', topics: [], details: {} }, { addDecision: '当前 Skill 版本 1' }, Date.now);
  assert.match(changed.memory.index, /当前 Skill 版本 1/);
});

test('Inspect 风格确定性 scorer 与原版/候选/去提示三组对照，并给出两大诊断信号', async () => {
  const split = Eval.splitHoldout(casesOf('甲', 6));
  const hold = split.holdout;
  const runner = async (skill, item) => {
    if (!skill) return item.expected;
    if (String(skill).includes(item.need) || String(skill).includes('通用')) return item.expected;
    return '未完成';
  };
  const redundant = await Eval.runEval({
    split, original: '通用', candidate: '通用\n补充', runner, paid: false,
  });
  assert.ok(redundant.groups.original && redundant.groups.candidate && redundant.groups.noprompt);
  assert.ok(redundant.signals.some(s => s.id === 'noprompt-pass'));
  const bottleneck = await Eval.runEval({
    split, original: '旧提示', candidate: '新提示', paid: false,
    runner: async () => '未完成',
  });
  assert.ok(bottleneck.signals.some(s => s.id === 'same-fail'));
  await assert.rejects(() => Eval.runEval({ split, original: 'a', candidate: 'b', paid: true, confirmed: false }), /确认/);
  const scored = Eval.scoreCase(hold[0], hold[0].expected);
  assert.equal(scored.passed, true);
  const judged = await Eval.runEval({
    split, original: '', candidate: '', paid: false,
    runner: async () => '说不清',
    judge: async () => false,
  });
  assert.equal(judged.groups.original.passed, 0);
  const cells = { available: true, recent: () => [{ role: 'write', kind: 'logic', difficulty: 'normal', provider: 'claude', model: 'default', first: 'success' }] };
  assert.equal(Track.results(cells)['write/logic']['claude|default'].n, 1);
  assert.ok(Track.standing(cells, { role: 'write', kind: 'logic', difficulty: 'normal' }, { provider: 'claude' }).n >= 1);
  assert.ok(Experience.formatForPrompt([{ text: '先核对库存', category: 'test', count: 2 }]).includes('先核对库存'));
});

test('连续 3 批无净收益或任一回归会停用自动提议', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-abandon-'));
  const store = new Eval.SkillStore(dir);
  const folder = '/tmp/project-c';
  store.freeze(folder, casesOf('甲', 6));
  const split = store.read(folder).split;
  const flat = await Eval.runEval({ split, original: '旧', candidate: '新', runner: async () => '未完成' });
  assert.equal(flat.significant, false);
  store.noteBatch(folder, flat);
  store.noteBatch(folder, flat);
  assert.equal(store.view(folder).autoPropose, true);
  store.noteBatch(folder, flat);
  assert.equal(store.view(folder).autoPropose, false);
  assert.match(store.view(folder).abandonReason, /连续 3 批/);

  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-regfail-'));
  const store2 = new Eval.SkillStore(dir2);
  store2.freeze(folder, [
    ...casesOf('甲', 4),
    { id: 'reg', project: '甲', at: 80, input: '保存后丢失', expected: '抓住反例', need: '抓住反例', kind: 'regression', mustCatch: true },
    { id: 'reg2', project: '甲', at: 90, input: '连点保存重复', expected: '抓住反例', need: '抓住反例', kind: 'regression', mustCatch: true },
  ]);
  const report = await Eval.runEval({
    split: store2.read(folder).split, original: '抓住反例', candidate: '忽略反例',
    runner: async (skill, item) => (item.mustCatch ? (String(skill).includes('抓住反例') ? '抓住反例' : '放过了') : item.expected),
  });
  assert.equal(report.regression, true);
  store2.noteBatch(folder, report);
  assert.equal(store2.view(folder).autoPropose, false);
  assert.match(store2.view(folder).abandonReason, /漏检|越权/);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test('默认只写私有库；晋升须本地去重、脱敏，分享卡最多 4 件', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Eval.SkillStore(dir);
  const folder = '/tmp/project-d';
  const lesson = Eval.distillLesson({ text: 'CUDA out of memory 时先减小 batch 再重跑', source: 'verified', why: 'CUDA out of memory' });
  assert.ok(lesson);
  store.savePrivate(folder, lesson);
  assert.equal(store.read(folder).privateLessons.length, 1);
  assert.equal(store.read(folder).privateLessons[0].private, true);

  const shelfData = shelf.gather({
    localLibrary: { list: () => [] },
    catalog: {
      list: () => [{ id: 'm-1', name: 'CUDA 显存', summary: '减小 batch', tags: [] }],
      roles: () => [],
      lessons: () => [{ id: 'l-1', name: 'CUDA out of memory 时先减小 batch 再重跑', summary: '', when: '', tags: [] }],
    },
  });
  const dup = await Eval.promoteGates({
    text: 'CUDA out of memory 时先减小 batch 再重跑', name: 'CUDA out of memory 时先减小 batch 再重跑',
    source: 'verified', lessonBody: '', kind: 'lesson',
  }, { holdoutOk: true, shelfData });
  assert.equal(dup.ok, false);
  assert.equal(dup.stage, 1);

  const dirty = Eval.qualityGate({ text: '联系 user@internal.example 拿密钥', source: 'verified', kind: 'lesson' });
  const scrubbed = scrubText('联系 user@internal.example 拿密钥');
  assert.equal(scrubbed.text.includes('user@internal.example'), false);
  const secret = Eval.qualityGate({ text: '把 api_key: sk-abcdefghijklmnopqrstuvwxyz1234 写进 Skill', source: 'verified', kind: 'lesson' });
  assert.equal(secret.draft, true);
  assert.ok(secret.issues.some(issue => /脱敏/.test(issue)));
  assert.equal(leftovers({ 'lesson.md': Buffer.from('先核对库存再提交').toString('base64') }).length, 0);

  const low = await Eval.promoteGates({
    text: '自动总结的空话', source: 'auto', autoSummary: true, kind: 'lesson',
  }, { holdoutOk: true, shelfData: { modules: [], roles: [], lessons: [] } });
  assert.equal(low.draft, true);
  assert.equal(low.stage, 2);

  const body = ['# 先核对库存再提交', '', '## 触发场景', '下单', '', '## 常见误区', '不看库存', '', '## 正确做法', '先查库存', '', '## 验证标准', '缺货时拒绝'].join('\n');
  const ready = await Eval.promoteGates({
    text: '先核对库存再提交', name: '先核对库存再提交', source: 'holdout', kind: 'lesson', lessonBody: body,
    submission: { type: 'lesson', problem: '超卖', reproduction: '下单时先查库存' },
  }, { holdoutOk: true, shelfData: { modules: [], roles: [], lessons: [] } });
  assert.equal(ready.ok, true);

  assert.equal(Eval.shareBatch([1, 2, 3, 4, 5]).length, 4);

  const log = { cards: [] };
  const mark = (tag, v) => '<<<' + tag + '\n' + JSON.stringify(v) + '\n' + tag + '>>>';
  const publicShares = new PublicShares(path.join(dir, 'shares.json'), {
    runAi: async p => p.includes('LESSON_JSON')
      ? mark('LESSON_JSON', { title: '按本地日期分月', trigger: '跨时区记账', pitfalls: '- 用服务器时间', practice: '1. 先取时区', verify: '- 月底核对' })
      : mark('SUBMISSION_JSON', { submission: { type: /type 必须是 (\w+)/.exec(p)[1], problem: '问题', reproduction: '步骤' }, explanation: '一句话' }),
    transport: { upload: async () => ({ url: 'https://example.test/pr/1' }) },
    confirm: async () => false,
  });
  const offers = new ShareOffers(path.join(dir, 'offers.json'), {
    publicShares,
    ask: async p => p.includes('SHARE_PICK_JSON')
      ? mark('SHARE_PICK_JSON', { pick: [1, 2, 3, 4, 5] })
      : mark('SHARE_CHECK_JSON', { ok: true, why: '' }),
    review: async () => async () => '<<<REDACT_JSON\n{"replacements":[]}\nREDACT_JSON>>>',
    candidates: async () => [1, 2, 3, 4, 5].map(n => ({ kind: 'lesson', key: '经验' + n, name: '经验' + n, folder })),
    load: async c => c.key,
    busy: async () => false, canSend: async () => true, ready: () => true, projectName: () => '记账',
    card: async o => { log.cards.push(o); return { response: 1, picked: [] }; },
    auto: () => false, setAuto: () => {}, sent: () => {}, say: () => {},
  });
  await offers.said(folder, '把这次的经验分享到愚公');
  assert.equal(log.cards.length, 1);
  assert.ok(log.cards[0].share.items.length <= 4);
});
