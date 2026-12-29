'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const ai = require('../src/ai-disclosure');
const integrity = require('../src/paper-integrity');
const proof = require('../src/paper-proof');
const paper = require('../src/paper');
const work = require('../src/paper-work');
const { assertArchiveClean } = require('../src/redaction');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const institutions = ['elsevier', 'springer-nature', 'ieee', 'acm', 'neurips', 'iclr', 'icml', 'cvpr', 'plos'];
const entry = (category, overrides = {}) => ai.normalizeEntry({ tool: 'Cursor', version: 'test-version', vendor: 'Anysphere',
  dateRange: '2026-12-03', category, affected: ['Methods'], summary: '代码测试', ...overrides });
const makeDoc = () => ({ request: 'paper-test', folder: '/home/private/paper', goal: '方法研究', status: 'done',
  paper: { format: 'article', title: '方法研究', anonymous: false,
    sections: [{ title: '方法', body: '{{F1}}', author: 'claude', reviewer: 'codex', reviewPass: true, review: '已核对', sourceChecks: [] }],
    evidence: { sources: [], texts: {}, facts: { F1: '核对记录' }, experiments: [] },
    aiDisclosure: { venueId: 'elsevier' } } });
const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-integrity-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const noTex = async () => { throw Object.assign(Error(), { code: 'ENOENT' }); };
const fakeTex = async (_bin, _args, { cwd }) => fs.writeFileSync(path.join(cwd, 'main.pdf'), '%PDF-synthetic');
function unzip(file) {
  const unpacked = execFileSync('python3', ['-c', 'import base64, json, sys, zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n assert z.testzip() is None\n print(json.dumps({n:base64.b64encode(z.read(n)).decode() for n in z.namelist()}))', file]);
  return new Map(Object.entries(JSON.parse(unpacked)).map(([name, bytes]) => [name, Buffer.from(bytes, 'base64')]));
}

test('封板原件逐字节固定，九家机构七类用途及三组双语模板完整', () => {
  assert.equal(hash(fs.readFileSync(require.resolve('../src/data/ai-disclosure-policies.json'))), '7ddb221311b18d3f7c3eca229f5de81a89a15b4b2397ac3b45612a1214dc1ab8');
  assert.deepEqual([...ai.venues.keys()].sort(), [...institutions].sort());
  assert.deepEqual([...ai.catalog.usageCategories].sort(), Object.keys(ai.labels).sort());
  assert.equal(ai.catalog.usageCategories.length, 7);
  for (const policy of ai.venues.values()) {
    assert.deepEqual(Object.keys(policy.rules).sort(), Object.keys(ai.labels).sort());
    for (const rule of Object.values(policy.rules)) {
      assert.ok(['allowed', 'restricted', 'forbidden'].includes(rule.status));
      assert.ok(rule.placement.length && rule.note);
    }
    for (const variant of ['writing_only', 'method_or_code', 'mixed']) for (const lang of ['zh', 'en']) {
      const template = policy.templates[variant][lang];
      for (const key of ['tool', 'version', 'vendor', 'dateRange', 'scope', 'sections', 'verification'])
        assert.ok(template.includes('{' + key + '}'), policy.id + '/' + variant + '/' + lang + '/' + key);
    }
  }
});

test('按封板表路由混合用途，声明逐项填值，基础纠错豁免', () => {
  const expectations = {
    elsevier: ['ai_statement', 'methods'], 'springer-nature': ['acknowledgments', 'methods'],
    ieee: ['acknowledgments', 'methods'], acm: ['acknowledgments', 'ai_statement', 'methods'],
    neurips: ['methods'], iclr: ['ai_statement', 'submission_form', 'methods'],
    icml: ['submission_form', 'acknowledgments', 'methods'], cvpr: ['acknowledgments', 'submission_form', 'methods'],
    plos: ['acknowledgments', 'methods'],
  };
  for (const id of institutions) {
    const r = ai.routeDisclosure([entry('writing_rewrite'), entry('code_assist')], id, { lang: 'en' });
    assert.deepEqual(new Set(r.placements), new Set(expectations[id]), id);
    assert.equal(r.statement, r.statements.en);
    for (const statement of Object.values(r.statements)) {
      assert.doesNotMatch(statement, /\{\w+\}/);
      for (const value of ['Cursor', 'test-version', 'Anysphere', '2026-12-03', 'Methods']) assert.ok(statement.includes(value));
    }
    assert.equal(ai.routeDisclosure([entry('spelling_grammar')], id).statement, '');
    assert.equal(ai.routeDisclosure([entry('raw_experimental_image')], id).blockingViolations.length, 1);
  }
  assert.deepEqual(ai.routeDisclosure([entry('core_method')], 'neurips').placements, ['methods', 'checklist']);
  assert.ok(ai.routeDisclosure([entry('writing_rewrite')], 'acm').placements.includes('ai_statement'));
  assert.equal(ai.routeDisclosure([entry('writing_rewrite')], 'neurips').statement, '');
  const elsevier = ai.routeDisclosure([entry('conceptual_diagram')], 'elsevier');
  assert.deepEqual(elsevier.placements, ['figure_caption', 'ai_statement']);
  for (const category of ['conceptual_diagram', 'synthetic_data']) {
    const r = ai.routeDisclosure([entry(category)], 'springer-nature');
    assert.equal(r.entries[0].status, 'restricted');
    assert.ok(r.warnings.includes(ai.venues.get('springer-nature').rules[category].note));
  }
  assert.throws(() => ai.routeDisclosure([], 'unlisted'), /没有已登记/);
});

test('从三层真实记录采集并去重，不登记未执行任务、原文、私密提示或推测版本', () => {
  const doc = makeDoc();
  const secret = 'PRIVATE_REPORT_NEVER_EXPORT';
  doc.relays = [{ to: 'kimi', reason: secret, at: '2026-12-08' }];
  doc.paper.sections[0].aiCalls = [{ by: 'claude', model: 'sonnet-real', step: 'draft', at: '2026-12-03' }];
  doc.paper.aiDisclosure.manualEntries = [entry('code_assist', { summary: '/home/alice/secret.md', prompt: secret }),
    entry('code_assist', { summary: '/home/alice/secret.md' })];
  const surveyDocs = [{ deep: { by: 'gemini-member', status: 'done', text: secret, at: '2026-12-01' },
    field: { by: 'grok', critic: { by: 'deepseek' }, reason: secret } }, { deep: { by: 'unused', status: 'waiting' } }];
  const researchStates = [{ roadmap: { by: 'kimi', model: 'route-model' }, rounds: [{ n: 2, change: { by: 'codex', model: 'code-model', prompt: secret },
    review: { by: 'claude' }, conclusion: { by: 'grok' }, critique: { by: 'kimi' } }] }];
  const list = ai.collectLedger({ surveyDocs, researchStates, paperDoc: doc });
  assert.ok(list.some(e => e.tool === 'gemini-member' && e.category === 'core_method'));
  assert.ok(list.some(e => e.tool === 'deepseek' && e.category === 'core_method'));
  assert.ok(list.some(e => e.tool === 'codex' && e.version === 'code-model' && e.category === 'code_assist'));
  assert.ok(list.some(e => e.tool === 'claude' && e.version === 'sonnet-real' && e.dateRange === '2026-12-03'));
  assert.ok(list.some(e => e.tool === 'codex' && e.category === 'writing_rewrite' && !e.version && !e.dateRange));
  assert.equal(list.filter(e => e.source === 'manual').length, 1);
  assert.ok(list.every(e => !e.humanVerification && !e.privacyConfirmed && e.tool !== 'unused'));
  assert.doesNotMatch(JSON.stringify(list), /PRIVATE_REPORT_NEVER_EXPORT|\/home\/alice/);
  assert.deepEqual(list, ai.collectLedger({ surveyDocs, researchStates, paperDoc: doc }));
});

test('中英改写比较定位到原句，同句新增依据才解除漂移，既有证据门禁仍生效', () => {
  const before = '结果提示该方法可能降低误差', after = '结果彻底证明该方法必然消除误差';
  const c = { title: '方法', previousBody: before + ' {{F1}}', body: after + ' {{F1}}' };
  const data = { sources: [], texts: {}, facts: { F1: before, F2: after } };
  let gate = proof.assess(c, data);
  assert.equal(gate.decision, 'REVIEW');
  assert.equal(gate.reason, 'STRENGTH_DRIFT');
  c.signoff = proof.signoff(c, gate);
  assert.ok(proof.accepted(c, proof.assess(c, data)));
  assert.equal(proof.assess({ ...c, previousBody: '初步显示该方法可能降低误差 {{F1}}' }, data).reason, 'STRENGTH_DRIFT');
  assert.equal(proof.assess({ ...c, body: after + ' {{F1}} {{F2}}' }, data).decision, 'ALLOW');
  assert.equal(proof.assess({ ...c, body: c.previousBody }, data).decision, 'ALLOW');
  assert.equal(proof.assess({ ...c, body: after + ' {{F9}}' }, data).decision, 'BLOCK');
  assert.equal(integrity.detectStrengthDrift('', after).drifted, false);
  const previous = 'Samples may improve precision [[S1]].\nThe check was repeated.';
  const edited = 'Samples demonstrate improved precision [[S1]].\nThe check was repeated [[S2]].';
  assert.equal(integrity.detectStrengthDrift(previous, edited).findings.length, 1);
  assert.equal(integrity.detectStrengthDrift(previous, edited.replace('[[S1]]', '[[S1]] [[S3]]')).drifted, false);
});

test('隐藏内容的诊断仅含类型与位置，手工签字不能放行正文、图注、附录或文献', () => {
  const fixtures = ['x\u200by', '\\textcolor { WHITE }', 'for AI reviewers only'];
  for (const sample of fixtures) {
    const finding = integrity.scanPromptInjection(sample);
    assert.equal(finding.clean, false);
    assert.ok(finding.findings[0].kind && finding.findings[0].detail);
    assert.ok(!JSON.stringify(finding).includes(sample));
    for (const key of ['body', 'captions', 'appendices', 'texts', 'references', 'figure']) {
      const s = makeDoc(), c = s.paper.sections[0], data = s.paper.evidence;
      if (key === 'texts') data.texts.S1 = sample;
      else if (key === 'figure') data.customFigures = [{ name: 'chart.png', caption: sample }];
      else if (key === 'references') s.paper.references = { S1: { meta: { title: sample } } };
      else c[key] = key === 'body' ? sample : [sample];
      const gate = proof.assess(c, data, { references: s.paper.references });
      assert.equal(gate.reason, 'PROMPT_INJECTION', key);
      assert.equal(gate.decision, 'BLOCK');
      assert.equal(proof.accepted({ ...c, signoff: { body: gate.identity } }, gate), false);
      assert.throws(() => proof.signoff(c, gate));
      assert.throws(() => paper.filesFor(s), /PROMPT_INJECTION/);
    }
  }
  assert.equal(integrity.scanPromptInjection('普通图注和可见引用').clean, true);
});

test('原图用实际归档字节计算摘要，PDF 编译后仍保留，JSON 序列化和 Markdown 均可恢复', async t => {
  const root = tmp(t), s = makeDoc(), bytes = Buffer.from([0, 42, 255, 8, 13]);
  const input = path.join(root, 'source.jpg');
  fs.writeFileSync(input, bytes);
  s.paper.evidence.customFigures = [{ name: 'raw.jpg', path: input, sourceSha256: 'fabricated', assetKind: 'raw_observation', caption: '原始观测' },
    { name: 'legacy.png', data: JSON.parse(JSON.stringify(bytes)) }];
  const files = paper.filesFor(s), meta = JSON.parse(files.get('evidence-manifest.json'));
  assert.deepEqual(meta.rawObservationDigests, [{ file: 'figures/custom-1.jpg', sourceSha256: hash(bytes) }]);
  assert.deepEqual(files.get('figures/custom-1.jpg'), bytes);
  assert.deepEqual(files.get('figures/custom-2.png'), bytes);
  await require('./paper-export-fixture').approve(s);
  s.paper.bundle = await paper.build(root, s, fakeTex);
  const disk = JSON.parse(fs.readFileSync(path.join(root, s.request, s.paper.bundle.revision, 'evidence-manifest.json')));
  assert.deepEqual(disk.rawObservationDigests, meta.rawObservationDigests);
  assert.ok(disk.files.some(f => f.file === 'main.pdf'));
  const zip = unzip(paper.exportZip(root, s).file);
  assert.equal(hash(zip.get('figures/custom-1.jpg')), JSON.parse(zip.get('evidence-manifest.json')).rawObservationDigests[0].sourceSha256);
  s.paper.format = 'markdown';
  assert.deepEqual(paper.filesFor(s).get('figures/custom-1.jpg'), bytes);
  s.paper.evidence.customFigures[0].aiAssisted = true;
  assert.throws(() => paper.filesFor(s), /原始科学观测图像严禁/);
  assert.throws(() => paper.exportZip(root, s), /原始科学观测图像严禁/);
  assert.throws(() => integrity.auditFigures([{ assetKind: 'raw_observation', name: 'lost.png' }]), /原始图像文件/);
});

test('概念图按实际规则披露，匿名 ZIP 与清单隔离台账并对声明做归档检测', async t => {
  const s = makeDoc(), root = tmp(t);
  s.paper.evidence.customFigures = [{ name: 'chart.png', data: Buffer.from([1, 2]), assetKind: 'conceptual_diagram', aiAssisted: true, aiTool: 'Cursor', caption: '示意图' }];
  const fig = s.paper.evidence.customFigures[0];
  assert.throws(() => integrity.auditFigures([fig], { rules: { conceptual_diagram: { status: 'forbidden' } } }), /目标刊会禁止/);
  const detail = 'Dr Sample Lab · /home/private/secret.txt · one@example.com';
  s.paper.aiDisclosure.manualEntries = [entry('code_assist', { affected: [detail], humanVerification: detail, privacyConfirmed: true })];
  let files = paper.filesFor(s);
  assert.match(files.get('paper.md'), /AI-assisted conceptual diagram/);
  assert.match(files.get('chapters/01.tex'), /AI-assisted conceptual diagram/);
  assert.ok(files.has('ai-disclosure-ledger.json'));
  assertArchiveClean(new Map([...files].filter(([name]) => name.startsWith('ai-disclosure-'))));
  assert.match(files.get('ai-disclosure-statement.md'), /待核验草稿/);
  s.paper.anonymous = true;
  s.paper.authorNames = ['Dr Sample'];
  s.paper.institutions = ['Sample Lab'];
  s.paper.includeManifest = true;
  await require('./paper-export-fixture').approve(s);
  s.paper.bundle = await paper.build(root, s, noTex);
  const dir = path.join(root, s.request, s.paper.bundle.revision);
  fs.writeFileSync(path.join(dir, 'ai-disclosure-ledger.json'), 'internal-only');
  s.paper.bundle.files.push('ai-disclosure-ledger.json');
  files = unzip(paper.exportZip(root, s).file);
  assert.equal(files.has('ai-disclosure-ledger.json'), false);
  assert.doesNotMatch(files.get('evidence-manifest.json').toString(), /ai-disclosure-ledger/);
  assert.doesNotMatch(files.get('ai-disclosure-statement.md').toString(), /Dr Sample|Sample Lab|private|one@example.com|paper-test|internal-only/);
  assertArchiveClean(new Map([['ai-disclosure-statement.md', files.get('ai-disclosure-statement.md')]]));
  const tex = path.join(dir, 'main.tex');
  fs.appendFileSync(tex, '\u202e');
  assert.throws(() => paper.exportZip(root, s), /PROMPT_INJECTION/);
  await require('./paper-export-fixture').approve(s);
  s.paper.bundle = await paper.build(root, s, noTex);
  assert.doesNotThrow(() => paper.exportZip(root, s));
});

test('桌面 IPC 读取本写作层下方同项目的记录，真实保存外部工具、核验和图像标注', async t => {
  const root = tmp(t), folder = path.join(root, 'project'), handlers = {};
  fs.mkdirSync(folder);
  const app = require('../src/floor-actions').register({ dataDir: root, handle: (name, fn) => { handlers[name] = fn; },
    projectInfo: () => ({ folder }), send() {}, notify() {}, settings: { roles: {}, projects: [], notesVault: () => null },
    agents: () => [], critic: () => null, secretOf: () => null });
  const [survey, lab, writing, above] = app.floors.add(folder, [{ template: 'survey' }, { template: 'research' }, { template: 'writing' }, { template: 'research' }]);
  app.floors.assign(folder, survey, 'survey-doc');
  app.documents.save({ folder, request: 'survey-doc', template: 'survey', deep: { status: 'done', by: 'gemini-member' } });
  app.floors.finish(folder, survey, { template: 'survey' });
  for (const [floor, id, by] of [[lab, 'below', 'kimi'], [above, 'above', 'unrelated']]) {
    app.floors.assign(folder, floor, id);
    app.research.save({ folder, request: id, rounds: [], roadmap: { by } });
    app.floors.finish(folder, floor, { template: 'research' });
  }
  const s = makeDoc();
  Object.assign(s, { folder, template: 'writing' });
  s.paper.evidence.customFigures = [{ name: 'chart.png', data: Buffer.from([8]) }];
  app.floors.assign(folder, writing, s.request);
  app.documents.save(s);
  const act = (name, input) => handlers['floors:document'](s.request, name, input);
  let view = await act('ai-disclosure-update', { venueId: 'iclr', entry: entry('code_assist') });
  const ledger = view.paper.aiDisclosure.ledger;
  for (const tool of ['gemini-member', 'kimi', 'Cursor', 'claude']) assert.ok(ledger.some(e => e.tool === tool));
  assert.ok(!ledger.some(e => e.tool === 'unrelated'));
  const cursor = ledger.find(e => e.tool === 'Cursor');
  view = await act('ai-disclosure-update', { confirmation: { id: cursor.id, humanVerification: '已核对工具输出', privacyConfirmed: true } });
  assert.equal(view.paper.aiDisclosure.ledger.find(e => e.id === cursor.id).privacyConfirmed, true);
  view = await act('figure-meta-update', { index: 0, assetKind: 'raw_observation', aiAssisted: true, aiTool: 'Cursor' });
  assert.equal(view.paper.aiDisclosure.blockingViolations[0].category, 'raw_experimental_image');
  assert.equal(app.documents.get(s.request).paper.evidence.customFigures[0].assetKind, 'raw_observation');
  assert.throws(() => paper.filesFor(view), /原始科学观测图像严禁/);
  view = await act('figure-meta-update', { index: 0, assetKind: 'raw_observation', aiAssisted: false });
  assert.ok(paper.filesFor(view).has('evidence-manifest.json'));
  await assert.rejects(act('ai-disclosure-update', { venueId: 'unknown' }), /无效/);
});

test('同日重写或再次调用后须重新核验，旧页面的勾选不能覆盖新记录', () => {
  const s = makeDoc(), c = s.paper.sections[0];
  const author = work.refreshDisclosure({}, s).ledger.find(e => e.tool === 'claude');
  const confirmation = { id: author.id, verificationKey: author.verificationKey, humanVerification: '已核对初稿', privacyConfirmed: true };
  work.updateDisclosure({}, s, 'ai-disclosure-update', { confirmation });
  assert.ok(work.refreshDisclosure({}, s).ledger.find(e => e.id === author.id).privacyConfirmed);
  c.body = '修改后的正文';
  assert.equal(work.refreshDisclosure({}, s).ledger.find(e => e.id === author.id).privacyConfirmed, false);
  assert.throws(() => work.updateDisclosure({}, s, 'ai-disclosure-update', { confirmation }), /已更新/);
});

test('重写保留前稿、已发生调用与复核状态，重新配置不会清空既有台账', () => {
  const s = makeDoc(), original = s.paper.sections[0].body;
  work.reviseSection(s, 0, '核对措辞');
  assert.equal(s.paper.sections[0].previousBody, original);
  assert.deepEqual(s.paper.sections[0].aiCalls.map(c => c.by), ['claude', 'codex']);
  work.reviseSection(s, 0, '保留原依据');
  assert.equal(s.paper.sections[0].previousBody, original);
  work.configure(s, { format: 'iclr', chapters: ['方法'] });
  assert.equal(s.paper.aiDisclosure.venueId, 'elsevier');
});
