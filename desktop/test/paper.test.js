'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temp, build, manuscript, unzip } = require('./paper-export-fixture');
const paper = require('../src/paper');
const { exportDocx } = require('../src/paper-docx');
const { exportOverleaf } = require('../src/paper-overleaf');
const { exportBibtex } = require('../src/paper-export');

test('existing submission ZIP retains chapters, bibliography and audited vector assets', async t => {
  const root = temp(t), s = await build(root);
  const result = paper.exportZip(root, s);
  const files = unzip(result.file);
  for (const name of ['chapters/01.tex', 'chapters/02.tex', 'figures/figure-1.pdf', 'figures/figure-1.svg',
    'references.bib', 'main.bbl', 'paper.md', 'evidence-manifest.json']) assert.ok(files.has(name), name);
  assert.match(files.get('main.tex').toString(), /\\input\{chapters\/01.tex\}/);
  assert.equal(result.name, 'overleaf-' + s.paper.bundle.revision + '.zip');
});

test('all derivative exports enforce independent review, evidence, anonymity, revision and stored bytes', async t => {
  const root = temp(t), state = await build(root, manuscript(root, false));
  async function blocked(change, error) {
    for (const run of [exportDocx, exportOverleaf, exportBibtex]) {
      const doc = structuredClone(state);
      change(doc);
      await assert.rejects(async () => run(root, doc), error);
    }
  }
  await blocked(d => { d.status = 'running'; }, /复核/);
  await blocked(d => { d.request = '../escape'; }, /编号/);
  await blocked(d => { d.paper.bundle.anonymousVersion = 1; }, /匿名稿/);
  await blocked(d => { d.paper.sections[0].reviewer = 'writer'; }, /独立复核/);
  await blocked(d => { d.paper.sections[0].sourceChecks = []; }, /核查/);
  await blocked(d => { d.paper.sections[0].proofIdentity = 'old'; }, /材料有变动/);
  await blocked(d => { d.paper.evidence.facts.F1 = '实测为 0.83'; }, /重新生成/);
  const dir = path.join(root, state.request, state.paper.bundle.revision);
  fs.appendFileSync(path.join(dir, 'paper.md'), 'changed');
  await blocked(() => {}, /核验版本不一致/);
  assert.ok(!fs.readdirSync(dir).some(name => /\.(docx|zip)$/.test(name) || name.startsWith('zotero-')));
});

test('floor actions deliver checked files and clear live progress on both success and rejection', async t => {
  const root = temp(t), handlers = {}, opened = [];
  const app = require('../src/floor-actions').register({ dataDir: root, handle: (key, fn) => { handlers[key] = fn; },
    projectInfo: () => ({ folder: root }), send() {}, notify() {}, settings: { roles: {}, projects: [], notesVault: () => null },
    agents: () => [], critic: () => null, secretOf: () => null, openArtifact: file => opened.push(file) });
  const [writing] = app.floors.add(root, [{ template: 'writing' }]);
  const s = manuscript(root, false);
  app.floors.assign(root, writing, s.request);
  require('../src/paper-work').refreshDisclosure(app.documents, s);
  await build(path.join(root, 'papers'), s);
  app.documents.save(s);
  const act = action => handlers['floors:document'](s.request, action);
  assert.match((await act('export-docx')).exportedDocx, /\.docx$/);
  assert.match((await act('export-overleaf')).exportedOverleaf, /^overleaf-flat-/);
  assert.match((await act('export-bibtex')).exportedBibtex, /\.bib$/);
  assert.equal(app.documentActivity.size, 0);
  assert.ok(opened.every(f => fs.existsSync(f)));
  s.paper.bundle.anonymousVersion = 1;
  app.documents.save(s);
  await assert.rejects(act('export-docx'), /重新核对身份/);
  assert.equal(opened.length, 3);
  assert.equal(app.documentActivity.size, 0);
});
