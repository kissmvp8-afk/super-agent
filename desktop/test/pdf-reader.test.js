'use strict';
// 软件自带的 PDF 读取（pdf-reader.js，2026-12-24）：不用另装 Poppler 也能读论文；读不了的说清楚是为什么，并一路带到界面上。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pdfText, unreadCounts, unreadWords, MAX_PDF } = require('../src/public-document');
const fieldPapers = require('../src/field-papers');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name));

test('a PDF is read with nothing installed on the computer, units and Chinese fonts included', async () => {
  const prior = process.env.PATH;
  try {
    process.env.PATH = '';
    const text = await pdfText(fixture('braking-units.pdf'));
    assert.match(text, /Controlled braking distance: 0\.45 m Pushed braking distance: 2\.80 m/);
    assert.match(text, /20 μN/);
    assert.match(await pdfText(fixture('chinese-font.pdf')), /湿滑路面的制动距离为 0\.45 米/, 'the font is not in the file: its character map comes with the app');
  } finally { process.env.PATH = prior; }
});

test('what cannot be read says why instead of passing for a source', async () => {
  assert.equal(await pdfText(fixture('scanned.pdf')), '', 'a scan has no text');
  await assert.rejects(pdfText(fixture('password.pdf')), error => error.unread === 'locked' && /密码/.test(error.message));
  await assert.rejects(pdfText(Buffer.from('%PDF-1.7\nnot really a pdf')), { unread: 'broken' });
  await assert.rejects(pdfText(Buffer.from('<html>sign in</html>')), { unread: 'broken' });
  await assert.rejects(pdfText(Buffer.alloc(MAX_PDF + 1)), { unread: 'big' });
});

test('many papers at once all come back, bad ones among them', async () => {
  const files = ['braking-units.pdf', 'password.pdf', 'chinese-font.pdf', 'braking-units.pdf', 'password.pdf', 'braking-units.pdf'];
  const got = await Promise.allSettled(files.map(f => pdfText(fixture(f))));
  assert.deepEqual(got.map(g => g.status), files.map(f => (f === 'password.pdf' ? 'rejected' : 'fulfilled')));
});

test('a paper read from its abstract only carries the reason, and the reasons are counted for people', async () => {
  const paper = { title: 'T', pdf: 'https://example.org/a.pdf', arxiv: '2401.00001', abstract: 'Abs' };
  const read = answers => async url => { const a = answers[url.includes('/html/') ? 'html' : url.includes('example') ? 'pdf' : 'arxiv']; if (a instanceof Error) throw a; return a; };
  const gone = new Error('官方文档暂时读不到'), scan = { text: '', body: Buffer.from(''), extension: 'pdf' };
  assert.equal((await fieldPapers.readOne(paper, read({ html: gone, pdf: scan, arxiv: gone }))).unread, 'scan', 'what the PDF was like matters more than an address that did not open');
  assert.equal((await fieldPapers.readOne(paper, read({ html: gone, pdf: gone, arxiv: gone }))).unread, 'net');
  const whole = await fieldPapers.readOne(paper, read({ html: gone, pdf: gone, arxiv: { text: 'word '.repeat(500), extension: 'pdf' } }));
  assert.equal(whole.depth, '全文');
  assert.equal(whole.unread, undefined, 'read in the end: nothing to explain');
  assert.equal((await fieldPapers.readOne({ title: 'T', abstract: 'Abs' }, read({}))).unread, undefined, 'no public original was known');
  const counts = unreadCounts([{ unread: 'net' }, { unread: 'scan' }, {}, { unread: 'scan' }]);
  assert.deepEqual(counts, { net: 1, scan: 2 });
  assert.equal(unreadWords(counts), '2 篇是扫描件，里面只有图片没有文字；1 篇网站没给出原文');
});

test('the run card, the step on the board and the report all say which originals were not read', () => {
  const T = Date.parse('2026-12-24T10:00:00Z');
  const field = { status: 'done', verdict: 'worth', reason: 'r', startedAt: T, stages: { find: T, read: T + 1000, judge: T + 9000 }, endedAt: T + 20000, found: 20, read: 6, fulltext: 4, papers: 6, unread: { scan: 1, locked: 1 } };
  const words = '1 篇是扫描件，里面只有图片没有文字；1 篇有密码锁着';
  const lane = require('../src/run-lanes').survey({ template: 'survey', request: 'r1', goal: 'g', field, prismaSearch: [{ date: new Date(T + 500).toISOString(), database: 'openalex', query: 'q', status: 'searched', retrieved: 3 }] }).lanes.find(l => l.id === 'read');
  assert.equal(lane.end, '读了 6 篇，4 篇是全文。没读到原文的：' + words);
  const step = require('../src/floor-steps').floorSteps({ template: 'survey', rooms: [{ id: 'd1', text: '调研', document: { template: 'survey', status: 'running', step: 'draft', field }, running: true }] }).steps.find(s => /^读最新论文/.test(s.name));
  assert.equal(step.facts[0].k, '没读到原文');
  assert.equal(step.facts[0].full || step.facts[0].v, words);
  const report = fieldPapers.landscapeMarkdown('g', { verdict: 'worth', reason: 'r', landscape: 'l', done: [], gaps: [] }, null,
    [{ title: 'A', found: [], depth: '摘要', unread: 'scan' }, { title: 'B', found: [], depth: '未读到', unread: 'locked' }]);
  assert.ok(report.includes('没读到原文的：' + words + '。'));
});

test('importing a PDF nobody can read says so at once; the file is still kept', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pdf-import-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'), handlers = {};
  fs.mkdirSync(project);
  let chosen;
  require('../src/floor-actions').register({ handle: (name, action) => { handlers[name] = action; }, dataDir: dir, projectInfo: () => ({ folder: project }),
    pickMaterial: async () => chosen, settings: { roles: {}, notesVault: () => null }, agents: () => [], send() {}, notify() {} });
  const add = name => { chosen = path.join(__dirname, 'fixtures', name); return handlers['floors:import-material']({}); };
  assert.equal((await add('braking-units.pdf')).note, undefined);
  const scan = await add('scanned.pdf');
  assert.match(scan.note, /「scanned\.pdf」是扫描件/);
  assert.ok(fs.existsSync(path.join(project, scan.relPath)));
});
