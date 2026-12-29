'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { temp, build, manuscript, unzip } = require('./paper-export-fixture');
const { exportDocx } = require('../src/paper-docx');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
test('DOCX is a self-contained OOXML package with native tables, selectable text and SVG/PNG relationships', async t => {
  const root = temp(t), s = await build(root), originals = [];
  const result = await exportDocx(root, s, { rasterize: svg => { originals.push(svg); return png; } });
  const files = unzip(result.file);
  assert.match(result.name, /^paper-[a-f0-9]+\.docx$/);
  assert.equal(originals.length, 2);
  const text = files.get('word/document.xml').toString();
  assert.match(text, /w:pStyle w:val="Heading1"/);
  assert.match(text, /参考文献/);
  assert.match(text, /A &amp; B/);
  assert.match(text, /0\.91 m/);
  assert.match(text, /<w:tblBorders><w:top .*?<w:bottom /);
  assert.match(text, /w:tblHeader/);
  assert.match(text, /<w:tcBorders><w:bottom /);
  assert.doesNotMatch(text, /w:inside[HV]|\{\{F1\}\}|\[\[S1\]\]|\*\*|Alice Wang/);
  assert.match(files.get('[Content_Types].xml').toString(), /image\/svg\+xml/);
  assert.match(files.get('_rels/.rels').toString(), /Target="word\/document.xml"/);
  assert.match(files.get('word/styles.xml').toString(), /w:eastAsia="宋体"/);
  const rels = files.get('word/_rels/document.xml.rels').toString();
  assert.doesNotMatch(rels, /External/);
  const links = new Map([...rels.matchAll(/Id="(\w+)" Type="[^"]+" Target="([^"]+)"/g)].map(([, k, v]) => [k, v]));
  const pictures = [...text.matchAll(/<a:blip r:embed="(\w+)">.*?<asvg:svgBlip r:embed="(\w+)"/g)];
  assert.equal(pictures.length, originals.length);
  for (const [i, [, bitmap, vector]] of pictures.entries()) {
    assert.deepEqual(files.get('word/' + links.get(bitmap)), png);
    assert.deepEqual(files.get('word/' + links.get(vector)), originals[i]);
  }
});

test('local PNG and manuscript without a TeX project need no renderer, no remote URL is followed', async t => {
  const root = temp(t), s = manuscript(root, false);
  s.paper.format = 'markdown';
  s.paper.evidence.customFigures = [{ name: 'sample.png', data: png, caption: 'A & B' }];
  await build(root, s);
  const files = unzip((await exportDocx(root, s)).file);
  assert.deepEqual(files.get('word/media/figure-1.png'), png);
  assert.doesNotMatch(files.get('word/document.xml').toString(), /<asvg:svgBlip/);
});

test('failed rendering, active SVG and unsupported PDF-only images never publish incomplete documents', async t => {
  const root = temp(t), s = await build(root);
  await assert.rejects(exportDocx(root, s, { rasterize: () => Buffer.alloc(0) }), /PNG/);
  const dir = path.join(root, s.request, s.paper.bundle.revision);
  assert.ok(!fs.readdirSync(dir).some(f => /\.(docx|tmp)$/.test(f)));
  for (const [name, data, error] of [['file.svg', '<svg><image href="https://example.org/img"/></svg>', /静态 SVG/],
    ['file.pdf', '%PDF-1.4', /PDF/]]) {
    const doc = manuscript(root, false);
    doc.paper.evidence.customFigures = [{ name, data: Buffer.from(data), caption: 'sample' }];
    await build(root, doc);
    await assert.rejects(exportDocx(root, doc), error);
  }
});

test('export binds both the document and the evidence manifest and rechecks after rendering', async t => {
  const { reviewed } = require('../src/paper-export');
  const { paperTarget } = require('../src/target-digest');
  const root = temp(t), s = await build(root);
  const approved = reviewed(root, s);
  const doc = approved.files.get('paper.md'), manifest = approved.files.get('evidence-manifest.json');
  assert.ok(doc && manifest);
  assert.equal(approved.targetDigest, paperTarget(doc, manifest));
  for (const targetDigest of [paperTarget('changed', manifest), paperTarget(doc, 'changed')]) {
    assert.throws(() => reviewed(root, s, { ...approved, targetDigest }), /提案已失效/);
  }
  const next = manuscript(root, false);
  await build(root, next);
  await assert.rejects(exportDocx(root, s, { rasterize: () => { s.paper = next.paper; return png; } }), /提案已失效/);
  assert.ok(!fs.existsSync(path.join(approved.dir, 'paper-' + approved.revision + '.docx')));
});
