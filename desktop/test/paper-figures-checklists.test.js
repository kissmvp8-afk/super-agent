'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const f = require('../src/paper-figures'),
  spec = require('../src/data/figure-specs.json'),
  engine = require('../src/checklist-engine'),
  suite = require('../src/paper-compliance'),
  paper = require('../src/paper');
const { assertArchiveClean } = require('../src/redaction');
const roles = { contribution: true, drafting: true, approval: true, accountability: true };
function doc() {
  return {
    request: 'draft',
    goal: 'A blinded study',
    folder: '/home/private/project',
    paper: { format: 'nature', sections: [], evidence: { experiments: [], facts: {}, sources: [] } },
  };
}
test('九套原件栏宽逐一写入 PDF MediaBox 与 SVG，面板大小写、无 Type 3、双重编码', () => {
  assert.equal(spec.venues.length, 9);
  for (const v of spec.venues)
    for (const [cols, width] of Object.entries(v.widthsPt)) {
      if (!width) {
        assert.throws(() => f.venueCanvas(v.id, cols));
        continue;
      }
      const canvas = f.venueCanvas(v.id, cols, 9);
      assert.ok(canvas.heightMm <= v.maxHeightMm + 0.002);
      const image = f.draw(
        ['one', 'two', 'three', 'four'].map((label, i) => ({
          label,
          points: [
            [1, i],
            [2, i + 1],
          ],
        })),
        null,
        { venue: v.id, cols, panel: 0 }
      );
      assert.ok(image.pdf.toString().includes('/MediaBox [0 0 ' + width + ' '));
      // fonts travel inside the figure (IEEE PDF eXpress refuses fonts that are only named)
      assert.match(image.pdf.toString('latin1'), /\/Subtype \/CIDFontType2 \/BaseFont \/[A-Z]{6}\+LiberationSans/);
      assert.match(image.pdf.toString('latin1'), /\/FontFile2 /);
      assert.doesNotMatch(image.pdf.toString('latin1'), /\/Type1|STSong/);
      assert.doesNotMatch(image.pdf.toString(), /Type3/);
      assert.match(image.svg, new RegExp('width="' + v.widthsMm[cols] + 'mm"'));
      for (const x of [
        '#E69F00',
        'stroke-dasharray="5 3"',
        'stroke-dasharray="5 2 1 2"',
        'stroke-dasharray="2 2"',
        '<circle',
        '<rect',
        '<polygon',
      ])
        assert.ok(image.svg.includes(x));
      assert.ok(image.svg.includes('>' + (v.fonts.panelLabelCase === 'uppercase' ? 'A' : 'a') + '</text>'));
    }
  assert.equal(f.venueCanvas('ieee').widthPt, 252);
  assert.equal(f.venueCanvas('acm').venueId, 'acm-sigconf');
});
test('小样本分布与森林使用独立观测、原始区间与校正 p，缺估计清楚标记', () => {
  const exp = {
    name: 'Test',
    thresholds: [{ key: 'x' }],
    rounds: [{ n: 1, metrics: { x: 3 }, independentValues: { x: [1, 3, 5] } }],
  };
  const chart = f.figures([exp])[0];
  assert.equal(chart.kind, 'distribution');
  const d = f.drawDistribution(chart.groups, { venue: 'ieee' });
  assert.match(d.svg, /n=3/);
  assert.match(d.svg, /95% t CI/);
  assert.equal((d.svg.match(/<circle /g) || []).length, 3);
  const rows = [
    { id: 'A0', deltaFromA0: 0 },
    { id: 'A1', deltaFromA0: -0.3, ci95: [-0.5, -0.1], pHolm: 0.016 },
    { id: 'A2', deltaFromA0: 0.1, ci95: null, pHolm: null },
  ];
  const forest = f.drawAblationForest({ rows });
  assert.match(forest.svg, /0\.016/);
  assert.match(forest.svg, /NA/);
  assert.match(forest.svg, /A2/);
  const s = doc();
  s.paper.evidence.experiments = [exp];
  const files = paper.filesFor(s);
  assert.match(files.get('figures/figure-1.svg'), /width="89mm"/);
  assert.match(files.get('figures/figure-1.svg'), /n=3/);
});
test('Nature Extended Data 上限与普通线稿下限方向独立', () => {
  const meta = {
    widthMm: 89,
    heightMm: 80,
    fontPt: 6,
    format: 'tiff',
    extendedData: true,
    dpi: 300,
    fileSizeMb: 10,
  };
  assert.ok(f.auditFigureSpec(meta, 'nature').ok);
  assert.deepEqual(f.auditFigureSpec({ ...meta, dpi: 301, fileSizeMb: 10.01 }, 'nature').issues, [
    'extended-dpi',
    'extended-file-size',
  ]);
  assert.deepEqual(f.auditFigureSpec({ ...meta, extendedData: false, lineArt: true, dpi: 998 }, 'nature').issues, [
    'raster-dpi',
  ]);
  assert.ok(f.auditFigureSpec({ ...meta, widthMm: 92, fontPt: 4 }, 'nature').issues.includes('width'));
});
test('五份清单 128 项；区分实际证据、缺失、硬伤与作者核对', () => {
  assert.deepEqual(
    engine.listChecklists().map((x) => x.count),
    [32, 16, 7, 35, 38]
  );
  const s = doc();
  for (const d of engine.listChecklists())
    assert.ok(engine.evaluateChecklist(s, d.id).items.every((i) => i.status === 'needs_human'));
  s.paper.reportingEvidence = {
    rooms: [
      {
        request: 'lab',
        frozen: true,
        patchStatus: 'ok',
        commands: true,
        computeSummary: { totalRuns: 3, totalElapsedMs: 999 },
        splits: { status: 'disjoint', unit: 'subject' },
        uncertainty: true,
      },
    ],
    surveys: [],
  };
  const check = (id, it) => engine.evaluateChecklist(s, id).items.find((i) => i.id === it);
  for (const it of ['2b', '2c', '2e', '6a', '6b', '7b'])
    assert.equal(check('reforms-v1', it).machineStatus, 'pass', it);
  assert.equal(check('reforms-v1', '6a').complete, false);
  s.paper.reportingEvidence.rooms[0].splits.temporalLeak = true;
  assert.equal(check('reforms-v1', '6a').status, 'fail');
  assert.equal(check('neurips-paper-checklist', '8').status, 'pass');
  s.paper.aiDisclosure = {
    ledger: [{ category: 'core_method', placements: ['Methods'], humanVerification: true, privacyConfirmed: true }],
  };
  assert.equal(check('neurips-paper-checklist', '16').status, 'pass');
  const top = engine.definition('top-2025');
  assert.ok(top.items.every((x) => Object.keys(x.levels).length === 3));
  assert.throws(() => engine.updateChecklistItem(s, top.id, 'T1', { status: 'na', naReason: 'not relevant' }));
  assert.throws(() => engine.updateChecklistItem(s, top.id, 'T1', { status: 'done', sectionRef: 'p4', level: 3 }));
  engine.updateChecklistItem(s, top.id, 'T1', { status: 'done', sectionRef: 'p4 /home/private/project', level: 1 });
  const files = engine.exportChecklist(s, top.id);
  assertArchiveClean(files);
  assert.doesNotMatch([...files.values()].join('\n'), /\/home\/private/);
  assert.ok(files.has('reporting-checklist-top-2025.json'));
});
test('CARS、三个出版商硬限、四项署名资格与匿名贡献声明', () => {
  assert.ok(
    suite.checkIntroCARS('This is important. However, the cause remains unclear. We investigate this effect.').ok
  );
  assert.match(suite.checkIntroCARS('本文考察一项重要任务').warnings.join(' '), /Move 2/);
  for (const [publisher, min, max, chars] of [
    ['elsevier', 3, 5, 85],
    ['cell', 3, 4, 85],
    ['agu', 1, 3, 140],
  ]) {
    assert.ok(suite.validateHighlights({ publisher, items: Array(min).fill('研'.repeat(chars)) }).ok);
    assert.ok(!suite.validateHighlights({ publisher, items: Array(max + 1).fill('研究') }).ok);
    assert.ok(!suite.validateHighlights({ publisher, items: Array(min).fill('研'.repeat(chars + 1)) }).ok);
  }
  assert.ok(!suite.validateHighlights(['see [1]', 'ABCD model', 'text'], 'elsevier').ok);
  const s = doc();
  s.paper.authorship = [
    { name: 'Author Alpha', icmje: roles, roles: ['Investigation'] },
    { name: 'Helper Beta', icmje: { ...roles, approval: false }, roles: ['Resources'] },
  ];
  assert.equal(suite.CREDIT_ROLES.length, 14);
  assert.equal(suite.validateAuthorship(s.paper.authorship).acknowledgments[0].name, 'Helper Beta');
  assert.match(paper.filesFor(s).get('credit-statement.md'), /Author Alpha/);
  assert.doesNotMatch(paper.filesFor(s).get('credit-statement.md'), /Helper Beta/);
  s.paper.anonymous = true;
  assert.doesNotMatch(paper.filesFor(s).get('credit-statement.md'), /Alpha|Beta/);
  s.paper.sections = [{ title: 'Introduction', body: 'Important work. We propose a method.' }];
  assert.ok(paper.preflightManuscript(s).warnings.some((w) => w.includes('Move 2')));
});
test('真实写作楼层 IPC 保存、重读、导出当前论文的报告清单', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporting-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = {},
    opened = [],
    folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);
  const app = require('../src/floor-actions').register({
    dataDir: dir,
    handle: (id, fn) => (handlers[id] = fn),
    projectInfo: () => ({ folder }),
    agents: () => [],
    send() {},
    notify() {},
    openArtifact: async (d) => opened.push(d),
    settings: { roles: {}, projects: [], notesVault: () => null },
  });
  const [floor] = app.floors.add(folder, [{ template: 'writing' }]);
  app.floors.assign(folder, floor, 'ms');
  app.documents.create(folder, 'ms', 'writing', '研究论文', { format: 'nature' });
  const call = (a, v) => handlers['floors:document']('ms', a, v);
  const selected = await call('checklist-evaluate', { checklistId: 'top-2025' });
  assert.equal(selected.reportingOptions.reports[0].total, 7);
  await call('checklist-update', {
    checklistId: 'top-2025',
    itemId: 'T1',
    status: 'done',
    sectionRef: 'Methods p2',
    level: 1,
  });
  await call('checklist-export', { checklistId: 'top-2025' });
  assert.ok(fs.existsSync(path.join(opened[0], 'reporting-checklist-top-2025.md')));
  assert.equal((await call('view')).reportingOptions.reports[0].done, 1);
  await assert.rejects(call('highlights-update', { publisher: 'agu', items: ['x'.repeat(141)] }));
});
