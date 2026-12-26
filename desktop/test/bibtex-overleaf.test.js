'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temp, build, manuscript, unzip } = require('./paper-export-fixture');
const { parseBibtex, serializeBibtex, MAX_BYTES } = require('../src/bibtex');
const { parseSeedBibtex, personalSeeds, buildSurveySnapshot } = require('../src/survey-sources');
const { exportOverleaf } = require('../src/paper-overleaf');
const { exportBibtex } = require('../src/paper-export');

const library = String.raw`% @article{hidden,title={comment}}
@comment{block { @book{hidden,title={nested}} } }
@string{prefix = "Test " }
@preamble{"ignored"}
@ARTICLE(ML2025, title=prefix # {A {Nested {GPU}}, B \& C},
  author = "Wang, Li and Smith, Bob", date={2025-06-08}, journal = "Data, Methods",
  volume=2, pages={1--10}, doi={10.1000/XyZ}, file={/home/private/file.pdf},)
@book{ML2025,title="A {quoted, title} with \"X\"",year=2020,publisher={Press},url={file:///home/private/file.pdf}}`;

test('Zotero imports balanced groups, quotes, macros, parentheses, bare numbers, comments and multiple records', () => {
  const records = parseBibtex(library);
  assert.deepEqual(records.map(r => r.type), ['article', 'book']);
  assert.equal(records[1].fields.title, 'A {quoted, title} with \\"X\\"');
  const seeds = parseSeedBibtex(library);
  assert.equal(seeds[0].title, 'Test A Nested GPU, B & C');
  assert.equal(seeds[0].authors, 'Wang, Li、Smith, Bob');
  assert.equal(seeds[0].year, 2025);
  assert.equal(seeds[0].doi, '10.1000/xyz');
  assert.equal(seeds[1].link, '');
  const output = serializeBibtex(seeds);
  assert.doesNotMatch(output, /file:|\/home\/|private/);
  assert.match(output, /@book\{ML2025-2,/);
  const again = parseSeedBibtex(output);
  for (const k of ['authors', 'title', 'year', 'journal', 'volume', 'pages', 'doi']) assert.equal(again[0][k], seeds[0][k]);
});

test('invalid, oversized or incomplete input cannot create partial seed records or arbitrary TeX paths', () => {
  assert.deepEqual(parseSeedBibtex('@book{x, title={{broken}}'), []);
  assert.deepEqual(parseSeedBibtex('@article{n,abstract={title={fake}}}'), []);
  assert.equal(parseSeedBibtex('@book{k,title={X}}'.repeat(70)).length, 50);
  assert.throws(() => parseBibtex('x'.repeat(MAX_BYTES + 1)), /2 MiB/);
  assert.throws(() => serializeBibtex([]), /没有/);
  const output = serializeBibtex([{ citeKey: 'x},', title: 'X\\input{other}', link: 'javascript:void(0)' }]);
  assert.doesNotMatch(output, /javascript|\\input|x\},/);
});

test('a malformed library does not hide the next file and balanced DOI parentheses survive a round trip', t => {
  const root = temp(t), room = path.join(root, '资料室');
  assert.deepEqual(personalSeeds(root), []);
  fs.mkdirSync(room);
  fs.writeFileSync(path.join(room, '01.bib'), '@book{x,title={unfinished');
  fs.writeFileSync(path.join(room, '02.bib'), '@article{k,title={Control},doi={10.1234/ABC(123)}}');
  const seeds = personalSeeds(root);
  assert.equal(seeds.length, 1);
  assert.equal(parseSeedBibtex(serializeBibtex(seeds))[0].doi, '10.1234/abc(123)');
});

test('survey import uses the chosen local file and the export contains only snapshot references', async t => {
  const root = temp(t), handlers = {}, opened = [];
  const chosen = path.join(root, 'library.bib');
  fs.writeFileSync(chosen, library);
  const app = require('../src/floor-actions').register({ dataDir: root, handle: (k, fn) => { handlers[k] = fn; },
    projectInfo: () => ({ folder: root }), send() {}, notify() {}, settings: { roles: {}, projects: [], notesVault: () => null },
    agents: () => [], critic: () => null, secretOf: () => null, pickMaterial: () => chosen, openArtifact: f => opened.push(f) });
  const imported = await handlers['floors:import-material']({ bibtex: true });
  assert.equal(imported.count, 2);
  const papers = personalSeeds(root);
  assert.equal(papers.length, 2);
  const [floor] = app.floors.add(root, [{ template: 'survey' }]);
  app.floors.assign(root, floor, 's1');
  app.documents.create(root, 's1', 'survey', '对比');
  const doc = app.documents.get('s1');
  doc.field = { snapshotFile: path.join(root, 'documents', 's1-调研快照.json') };
  fs.writeFileSync(doc.field.snapshotFile, JSON.stringify(buildSurveySnapshot({ papers: papers.slice(0, 1) })));
  app.documents.save(doc);
  const result = await handlers['floors:document']('s1', 'export-bibtex');
  const output = fs.readFileSync(path.join(opened[0], result.exportedBibtex), 'utf8');
  assert.equal(parseSeedBibtex(output).length, 1);
  assert.equal(parseSeedBibtex(output)[0].authors, papers[0].authors);
  assert.doesNotMatch(output, /file.pdf|private/);
  fs.writeFileSync(chosen, '@broken{');
  await assert.rejects(handlers['floors:import-material']({ bibtex: true }), /标题/);
});

test('flat Overleaf ZIP resolves every input and image at the root, with the reviewed anonymous bibliography', async t => {
  const root = temp(t), state = await build(root);
  const result = await exportOverleaf(root, state), files = unzip(result.file);
  assert.deepEqual([...files.keys()], result.files);
  assert.ok(files.has('01.tex') && files.has('02.tex') && files.has('main.tex') && files.has('references.bib'));
  assert.match(files.get('latexmkrc').toString(), /pdf_mode = 5/);
  assert.match(files.get('main.tex').toString(), /xelatex/);
  assert.ok(files.has('figure-1.pdf'));
  for (const [name, bytes] of files) {
    assert.doesNotMatch(name, /\/|\.json$|\.md$|\.svg$|main\.pdf/);
    if (name.endsWith('.pdf')) continue;
    const src = bytes.toString();
    assert.doesNotMatch(src, /Alice Wang|chapters\/|figures\//);
    for (const [, ref] of src.matchAll(/\\(?:input|includegraphics)(?:\[[^\]]*\])?\{([^}]+)\}/g)) assert.ok(files.has(ref), ref);
  }
  const bib = fs.readFileSync(exportBibtex(root, state).file);
  assert.deepEqual(bib, files.get('references.bib'));
  assert.equal(parseSeedBibtex(bib.toString())[0].title, 'Brake & Control');
  const md = manuscript(root, false);
  md.paper.format = 'markdown';
  await build(root, md);
  await assert.rejects(exportOverleaf(root, md), /LaTeX/);
});
