'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { Research } = require('../src/research');
const framing = require('../src/research-framing'),
  compliance = require('../src/research-compliance'),
  mock = require('../src/research-mock-review');
const { assertArchiveClean } = require('../src/redaction');
const field = require('../src/field-papers');
function temp(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'research-design-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}
function engine(t, overrides = {}) {
  const dir = temp(t),
    store = {
      list: () => [{ id: 'local', kind: 'local' }],
      get: (id) => (id === 'local' ? { id, kind: 'local' } : null),
    };
  const r = new Research({
    dir,
    who: () => ({ checker: 'codex' }),
    machineStore: store,
    runAI: async () => '',
    ...overrides,
  });
  const s = r.create('design', dir, '比较独立样本');
  s.roadmap = {
    by: 'claude',
    goal: s.goal,
    thresholds: [{ key: 'metric', op: '>=', target: 1 }],
    train: 'train',
    eval: 'evaluate',
    notes: '',
    evidenceReviewed: true,
  };
  s.status = 'waiting';
  s.ask = { kind: 'roadmap' };
  r.save(s);
  return r;
}
const formal = {
  committee: 'Sample University Committee',
  approvalNumber: 'SYNTH-0412',
  protocolVersion: 'Protocol-Sample-V1',
  isFormalApproval: true,
};
function reply(v) {
  return {
    venueId: v.id,
    overallScore: v.overallScale.values[0],
    dimensions: v.dimensions.map((d) => ({
      id: d.id,
      score: d.scale === 'qualitative' ? '待补证据' : 1,
      note: '请补对照记录',
    })),
    fatalRisks: v.fatalRejectReasons
      .slice(0, 3)
      .map((reason) => ({
        severity: 'high',
        title: '待核对的前置条件',
        why: '路线图未给出相应依据',
        mitigation: '登记独立核查与责任人',
        rubricReason: reason,
      })),
    limitationsCheck: '已核对本计划能检验的范围',
    notViolatingOfficialExclusions: true,
  };
}

test('五类构题、FINER 五维、七类空白及跨词反查可完成、留草稿或记录跳过', () => {
  assert.equal(Object.keys(framing.gaps).length, 7);
  for (const [id, fields] of Object.entries(framing.frameworks)) {
    const input = {
      framework: id,
      status: 'completed',
      fields: Object.fromEntries(Object.keys(fields).map((k) => [k, '已说明'])),
      finer: Object.fromEntries(Object.keys(framing.finer).map((k) => [k, '已核对'])),
      gap: { type: 'empirical', rationale: '缺少独立测量' },
      crossChecks: [
        { query: 'repeatability OR reproducibility', finding: '查到不同术语的先行工作', source: 'Crossref' },
      ],
    };
    assert.equal(framing.validateFraming(input).status, 'completed');
    assert.throws(() => framing.validateFraming({ ...input, fields: {} }), /填齐/);
    assert.equal(framing.validateFraming({ ...input, status: 'draft', finer: {} }).status, 'draft');
  }
  assert.equal(framing.validateFraming({ status: 'skipped', reason: '探索阶段' }).reason, '探索阶段');
  assert.throws(() => framing.validateFraming({ status: 'skipped', reason: ' ' }), /理由/);
});
test('实际索引查询、失败、缓存与筛选动作导出为两种 PRISMA-S 文件，旧项目不补造历史', async () => {
  const searches = [],
    batches = [];
  const paper = {
    title: 'A thoroughly reproducible example',
    doi: '10.1234/example',
    year: 2026,
    cites: 0,
    authors: 'A',
  };
  const found = await field.find({
    queries: ['matched terms'],
    since: 2020,
    limit: 8,
    indexes: {
      one: async () => [paper],
      two: async () => [paper],
      three: async () => {
        throw Error('offline');
      },
    },
    cache: { get: (k) => (k.includes(':two:') ? [paper] : null), set() {} },
    onSearch: (v) => searches.push(v),
    onBatch: (b) => batches.push(b),
  });
  assert.equal(found.papers.length, 1);
  assert.deepEqual(
    Object.fromEntries(searches.map((s) => [s.database, s.status])),   // asked side by side: they answer in any order
    { one: 'searched', two: 'cache', three: 'failed' }
  );
  assert.equal(batches[0].duplicates, 1);
  assert.equal(searches.find((s) => s.database === 'three').retrieved, null);
  assert.ok(searches.every((s) => s.date && s.database && s.since === 2020));
  const files = framing.exportPrismaSLog({
    goal: '方法比较',
    prismaSearch: searches,
    prismaBatches: batches,
    field: {
      reading: [
        {
          title: 'A',
          link: 'https://doi.org/10.1234/example',
          reading: { action: 'defer', reason: '尚缺独立验证' },
        },
      ],
    },
  });
  assertArchiveClean(files);
  const log = JSON.parse(files.get('prisma-s-search-log.json'));
  assert.equal(log.counts.defer, 1);
  assert.equal(log.searches[0].totalHits, null);
  assert.match(files.get('prisma-s-search-log.md'), /matched terms/);
  assert.equal(
    JSON.parse(framing.exportPrismaSLog({ goal: '旧课题' }).get('prisma-s-search-log.json')).coverage,
    'no-contemporaneous-search-log'
  );
});
test('四种伦理触发、拒绝意见函、持久化未完成声明，许可提示不妨碍旧课题确认', (t) => {
  for (const trigger of compliance.flags) {
    const r = engine(t);
    assert.throws(
      () =>
        r.confirm('design', {
          machine: 'local',
          compliance: { [trigger]: true, ethics: { ...formal, isFormalApproval: false } },
        }),
      /正式伦理批件/
    );
    assert.equal(r.get('design').confirmed, false);
    assert.throws(() => r.confirm('design', { machine: 'local' }), /正式伦理批件/);
    for (const f of ['committee', 'approvalNumber', 'protocolVersion'])
      assert.throws(
        () => r.confirm('design', { machine: 'local', compliance: { ethics: { ...formal, [f]: ' ' } } }),
        /正式伦理批件/
      );
    r.confirm('design', {
      machine: 'local',
      compliance: { ethics: formal, licenses: [{ asset: 'Corpus', spdx: 'CC-BY-NC-4.0', role: 'dataset' }] },
    });
    assert.equal(r.get('design').confirmed, true);
    assert.match(r.view('design').methodology.compliance.licenseWarnings[0], /Corpus/);
  }
  const old = engine(t);
  old.confirm('design', { machine: 'local' });
  assert.ok(old.get('design').confirmed);
  assert.throws(() => compliance.validateCompliance({ involvesHuman: 'true' }), /标记/);
  assert.equal(
    compliance.validateCompliance({
      licenses: [{ spdx: 'GPL-3.0-or-later' }, { spdx: 'research-only' }, { spdx: 'MIT' }],
    }).licenseWarnings.length,
    2
  );
});
test('正态分位点、均值、比例、相关性的双侧样本量与反算一致', () => {
  for (const [p, z] of [
    [0.5, 0],
    [0.975, 1.959963984540054],
    [0.8, 0.8416212335729143],
    [1e-10, -6.361340902404056],
  ])
    assert.ok(Math.abs(compliance.normInv(p) - z) < 1e-9);
  const size = compliance.estimateSampleSize({ kind: 'two-sample-mean', effectSize: 0.5, dropoutRate: 0.1 });
  assert.equal(size.perGroup, 63);
  assert.equal(size.totalRaw, 126);
  assert.equal(size.totalWithDropout, 140);
  const unequal = compliance.estimateSampleSize({ kind: 'two-sample-mean', effectSize: 0.5, allocationRatio: 2 });
  assert.deepEqual(unequal.groupSizes, [48, 96]);
  assert.ok(compliance.estimateMDE({ kind: 'two-sample-mean', perGroup: 63 }).mde <= 0.5);
  const corr = compliance.estimateSampleSize({ kind: 'correlation', effectSize: -0.3 });
  assert.equal(corr.totalRaw, 85);
  assert.ok(Math.abs(compliance.estimateMDE({ kind: 'correlation', perGroup: 85 }).mde - 0.3) < 0.002);
  const prop = compliance.estimateSampleSize({ kind: 'two-sample-proportion', p1: 0.3, p2: 0.5 });
  assert.equal(prop.perGroup, 93);
  assert.ok(
    Math.abs(compliance.estimateMDE({ kind: 'two-sample-proportion', p1: 0.3, perGroup: 93 }).mde - 0.2) < 0.002
  );
  assert.throws(() => compliance.estimateSampleSize({ kind: 'two-sample-mean', effectSize: 0 }));
  assert.throws(() => compliance.estimateMDE({ kind: 'two-sample-proportion', perGroup: 5, p1: 0.99 }), /无法检出/);
});
test('七条封板轨道含独立评分尺度和排除条款，总评、维度和风险依据均受校验', () => {
  const bytes = fs.readFileSync(require.resolve('../src/data/review-rubrics.json'));
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    '009440a8e61f5f1391da1369040d089fec50404244bab96b7445ce9cb071732d'
  );
  assert.equal(mock.venues.length, 7);
  for (const v of mock.venues) {
    const prompt = mock.buildPrompt({ goal: 'A', roadmap: { notes: 'B' } }, v.id);
    for (const value of [...v.notValidRejectReasons, ...v.fatalRejectReasons, ...v.specialFlags])
      assert.ok(prompt.includes(value));
    const good = reply(v);
    assert.equal(mock.parseMockReview(JSON.stringify(good), v).venueId, v.id);
    for (const patch of [
      { overallScore: 'wrong' },
      { dimensions: good.dimensions.slice(1) },
      { fatalRisks: null },
      { notViolatingOfficialExclusions: false },
    ])
      assert.throws(() => mock.parseMockReview({ ...good, ...patch }, v));
    assert.throws(
      () =>
        mock.parseMockReview(
          { ...good, fatalRisks: good.fatalRisks.map((r) => ({ ...r, title: v.notValidRejectReasons[0] })) },
          v
        ),
      /拒稿理由/
    );
  }
  const cvpr = mock.getVenue('cvpr'),
    allowed = reply(cvpr);
  allowed.dimensions[0].note = '本轮不会因未开源代码扣分。应补充统计不确定性。';
  assert.equal(mock.parseMockReview(allowed, cvpr).venueId, cvpr.id);
  for (const [id, title] of [
    ['cvpr', '未开源代码'],
    ['scientific-reports', '创新性不足'],
  ]) {
    const v = mock.getVenue(id),
      o = reply(v);
    o.fatalRisks[0].title = title;
    assert.throws(() => mock.parseMockReview(o, v), /拒稿理由/);
  }
});
test('独立 AI 预审真实写入历史；无独立评审、过时响应及跳过均不会自动确认或开跑', async (t) => {
  let calls = 0;
  const r = engine(t, {
    runAI: async (id) => {
      assert.equal(id, 'codex');
      calls++;
      return { output: JSON.stringify(reply(mock.getVenue('cvpr'))) };
    },
  });
  const view = await r.runMockReview('design', 'cvpr');
  assert.equal(view.methodology.mockReview.by, 'codex');
  assert.equal(view.mockReviews.length, 1);
  assert.equal(view.confirmed, false);
  assert.equal(calls, 1);
  const single = engine(t, { who: () => ({ checker: 'claude' }) });
  await assert.rejects(single.runMockReview('design', 'cvpr'), /另一家/);
  const alias = engine(t, { who: () => ({ checker: 'antigravity' }) });
  const oldState = alias.get('design');
  oldState.roadmap.by = 'gemini';
  alias.save(oldState);
  await assert.rejects(alias.runMockReview('design', 'cvpr'), /另一家/);
  let resume;
  const late = engine(t, {
    runAI: () =>
      new Promise((r) => {
        resume = r;
      }),
  });
  const pending = late.runMockReview('design', 'cvpr'),
    change = late.get('design');
  change.roadmap.goal = '改变了的问题';
  late.save(change);
  resume(JSON.stringify(reply(mock.getVenue('cvpr'))));
  await assert.rejects(pending, /已更新/);
  assert.equal(late.get('design').mockReviews, undefined);
  for (const item of ['mockReview', 'power', 'preregistration'])
    single.designAudit('design', { skip: { item, reason: '本轮探索' } });
  single.confirm('design', { machine: 'local' });
  assert.ok(single.get('design').confirmed);
});
test('OSF / Stage 1 用同一冻结设计导出，两种视图独立脱敏，既有结果明确标识', (t) => {
  const r = engine(t),
    s = r.get('design');
  s.roadmap.compliance = { involvesHuman: true, ethics: formal };
  s.authorNames = ['Alice Example'];
  s.roadmap.notes = 'anything';
  s.roadmap.goal = 'Alice Example 在 /home/private/data 核对公开研究';
  r.save(s);
  const internal = r.exportPreregistration('design'),
    blind = r.exportPreregistration('design', { anonymous: true });
  assertArchiveClean(internal);
  assertArchiveClean(blind);
  assert.deepEqual([...blind.keys()], ['preregistration.json', 'preregistration-osf.md']);
  const a = JSON.parse(internal.get('preregistration.json')),
    b = JSON.parse(blind.get('preregistration.json'));
  assert.equal(a.preparedAt, b.preparedAt);
  assert.equal(a.timing, 'before-recorded-outcomes');
  assert.equal(a.compliance.ethics.approvalNumber, formal.approvalNumber);
  assert.ok(a.designIdentity);
  assert.doesNotMatch(
    [...blind.values()].join('\n'),
    /Alice Example|\/home\/private|Sample University|SYNTH-0412|Protocol-Sample-V1/
  );
  assert.equal(b.designIdentity, undefined);
  assert.equal(b.status, 'local-draft');
  assert.equal(b.revision, 1);
  const amended = r.get('design');
  amended.roadmap.study = {
    mode: 'explore',
    question: '第二版研究问题',
    test: '独立比对',
    sampling: '按受试者取样',
    stop: '达到预设样本量',
  };
  amended.protocol = { id: 'protocol-id', type: 'groups', groups: ['control', 'variant'] };
  r.save(amended);
  const second = r.exportPreregistration('design', { anonymous: true });
  const b2 = JSON.parse(second.get('preregistration.json'));
  assert.equal(b2.revision, 2);
  assert.deepEqual(b2.protocol, { type: 'groups', groups: ['control', 'variant'] });
  assert.match(second.get('preregistration-osf.md'), /按受试者取样/);
  const seen = r.get('design');
  seen.rounds = [{ n: 1, data: { metrics: { observedSecret: 19 } } }];
  seen.roadmap.study.question = '事后重新提问';
  r.save(seen);
  assert.equal(
    JSON.parse(r.exportPreregistration('design').get('preregistration.json')).frozenDesign.design.question,
    '第二版研究问题'
  );
  s.rounds = [
    {
      n: 1,
      data: { metrics: { observedSecret: 19 } },
      method: { at: 21, identity: 'frozen', plan: { title: '事前计划' }, thresholds: [] },
    },
  ];
  const later = JSON.parse(compliance.exportPreregistration(s).get('preregistration.json'));
  assert.equal(later.frozenDesign.at, 21);
  assert.equal(later.timing, 'outcomes-already-available');
  assert.doesNotMatch(JSON.stringify(later), /observedSecret/);
});
