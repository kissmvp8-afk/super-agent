'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const layout = require('../src/paper-layout');
const paper = require('../src/paper');

test('从排版日志认出毛病：公式、表格、长词、缺字、缺模板、出错的那一章', () => {
  const kinds = log => layout.inspect(log).map(p => p.kind);
  assert.deepEqual(kinds('Overfull \\hbox (31.2pt too wide) detected at line 12\nOverfull \\hbox (8.0pt too wide) in alignment at lines 3--9\nOverfull \\hbox (5.0pt too wide) in paragraph at lines 3--9\nOverfull \\hbox (1.1pt too wide) in paragraph at lines 3--9'),
    ['wide-math', 'wide-table', 'wide-text'], '不到 3pt 看不出来，不算');
  assert.deepEqual(layout.inspect('Missing character: There is no ∇ (U+2207) in font x!\nMissing character: There is no 龘 in font x!')[0], { kind: 'missing-glyph', chars: ['∇', '龘'] });
  assert.deepEqual(layout.inspect('./chapters/02.tex:7: Undefined control sequence.\nl.7 \\foo'), [{ kind: 'error', section: 1, line: 7, what: 'Undefined control sequence.' }]);
  assert.equal(layout.inspect("! LaTeX Error: File `algorithm9.sty' not found.")[0].file, 'algorithm9.sty');
  assert.deepEqual(layout.inspect('all fine'), []);
  // TeX 每 79 个字符折一行
  const long = 'Overfull \\hbox (44.0pt too wide) in paragraph at lines 3--9'.padStart(100, 'x');
  assert.deepEqual(kinds(long.slice(0, 79) + '\n' + long.slice(79)), ['wide-text']);
});

test('每种毛病开对应的开关，开过还不行才换下一招，没招了就停', () => {
  let lay = { ...layout.START };
  lay = layout.switches([{ kind: 'wide-text' }], lay);
  assert.deepEqual([lay.breaks, lay.loose], [true, undefined]);
  lay = layout.switches([{ kind: 'wide-text' }], lay);
  assert.equal(lay.loose, true);
  assert.equal(layout.switches([{ kind: 'wide-text' }], lay), null);
  assert.equal(layout.switches([{ kind: 'error', section: 0 }], lay), null);
  assert.deepEqual(layout.switches([{ kind: 'missing-glyph', chars: ['∇', '龘'] }], layout.START), { ...layout.START, glyphs: ['∇'], font: true });
  assert.equal(layout.escaped('沿 ∇ 方向', { glyphs: ['∇'] }), '沿 \\ensuremath{\\nabla} 方向');
  assert.equal(layout.escaped('a\\_very\\_long\\_identifier\\_name', { breaks: true }), 'a\\_\\allowbreak{}very\\_\\allowbreak{}long\\_\\allowbreak{}identifier\\_\\allowbreak{}name');
  assert.equal(layout.escaped('\\textbackslash{}averyveryverylongword', { breaks: true }), '\\textbackslash{}averyveryverylongword', '命令不能从中间拆');
});

test('看图的回答：没看全的、编出来的页码都不算', () => {
  const say = v => '<<<LAYOUT_JSON\n' + JSON.stringify(v) + '\nLAYOUT_JSON>>>';
  assert.equal(layout.readLook('好的', 3), null);
  assert.equal(layout.readLook(say({ seen: 2, issues: [] }), 3), null);
  assert.deepEqual(layout.readLook(say({ seen: 3, issues: [{ page: 2, kind: 'overlap', what: '图压住了正文' }, { page: 9, kind: 'overlap' }, { page: 1, kind: 'ugly' }] }), 3),
    [{ page: 2, kind: 'overlap', what: '图压住了正文' }]);
});

function engineFor(t, answers) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-layout-')), calls = [];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { calls, engine: { paperRoot: root, save() {}, paperEyes: () => 'codex',
    paperPages: async (pdf, dir) => [1, 2].map(i => { const f = path.join(dir, 'page-' + i + '.png'); fs.writeFileSync(f, 'png'); return f; }),
    runAI: async (id, prompt, options) => {
      const cwd = fs.mkdtempSync(path.join(root, 'cwd-')); options.stageRefs(cwd);
      calls.push({ id, files: fs.readdirSync(path.join(cwd, 'pages')).sort() });
      return { output: '<<<LAYOUT_JSON\n' + JSON.stringify({ seen: 2, issues: answers.shift() || [] }) + '\nLAYOUT_JSON>>>' };
    } } };
}
const signal = new AbortController().signal;

test('自动修：日志修完再看图，看出毛病再修一次；修不好的列给用户，不来回折腾', async t => {
  const overlap = [{ page: 2, kind: 'overlap', what: '图 2 压住了表头' }];
  const { engine, calls } = engineFor(t, [overlap, overlap]);
  const s = { request: 'p', goal: '课题', paper: {} }, seen = [];
  const build = async () => { seen.push({ ...s.paper.layout }); return { revision: 'r' + seen.length, pdf: true, problems: s.paper.layout.breaks ? [] : [{ kind: 'wide-text', pt: 20 }] }; };
  const bundle = await layout.tidy(engine, s, build, { signal });
  assert.deepEqual(seen.map(l => [Boolean(l.breaks), Boolean(l.floats)]), [[false, false], [true, false], [true, true]]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].files, ['page-01.png', 'page-02.png']);
  assert.equal(s.paper.layoutCheck.revision, bundle.revision);
  assert.deepEqual(s.paper.layoutCheck.left, ['第 2 页：图 2 压住了表头']);
  assert.ok(s.paper.layoutCheck.fixed.some(x => /断行/.test(x)));
  assert.equal(s.paper.layoutCheck.pages, 2);
});

test('某个开关反而让 PDF 出不来时退回上一版；没装 LaTeX 时照旧只给 Markdown', async t => {
  const { engine } = engineFor(t, []);
  const s = { request: 'p', goal: '课题', paper: {} };
  const bundle = await layout.tidy(engine, s, async () => (s.paper.layout.math ? { revision: 'bad', pdf: false, problems: [{ kind: 'error', what: 'x' }] }
    : { revision: 'good', pdf: true, problems: [{ kind: 'wide-math', pt: 40 }] }), { signal });
  assert.equal(bundle.revision, 'good');
  assert.equal(s.paper.layout.math, undefined);
  assert.equal(s.paper.layoutCheck.left.length, 1);
  const none = { request: 'q', goal: '课题', paper: {} };
  assert.equal((await layout.tidy(engine, none, async () => ({ revision: 'm', pdf: false, reason: '没装' }), { signal })).pdf, false);
  assert.deepEqual(none.paper.layoutCheck.left, []);
});

test('只有正文能解决的两种情况写明退回哪一章、改什么', async t => {
  const { engine } = engineFor(t, []);
  const run = async problems => { const s = { request: 'p', goal: 'g', paper: {} }; await layout.tidy(engine, s, async () => ({ revision: 'r', pdf: problems[0].kind !== 'error', problems }), {}); return s.paper.layoutCheck.repair; };
  assert.equal((await run([{ kind: 'error', section: 2, line: 4, what: 'Undefined control sequence.' }])).section, 2);
  assert.match((await run([{ kind: 'small-math', section: 1 }])).note, /拆成几行/);
});

// 真的排一遍：只在装了 XeLaTeX 的电脑上跑得到，没装时看编译前的稿子
test('稿子里的开关：太宽的公式缩到栏宽、没有期刊模板时换通用版式', t => {
  const text = layout.chapter('$$a+b$$\n\n\\begin{tabular}{ll}x & y\\end{tabular}', { fit: true, math: true }, 3);
  assert.match(text, /\$\$\\samath\{3\}\{a\+b\}\$\$/);
  assert.match(text, /\\begin\{sawidth\}\\begin\{tabular\}/);
  assert.match(layout.documentclass('IEEEtran', '[conference]', layout.START), /\\IfFileExists\{IEEEtran\.cls\}/);
  assert.equal(layout.documentclass('IEEEtran', '[conference]'), '\\documentclass[conference]{IEEEtran}');
  try { execFileSync('xelatex', ['--version'], { stdio: 'ignore' }); } catch { return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-tex-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lay = { ...layout.START, math: true };
  const wide = '$$' + 'a_{1}+b_{2}+'.repeat(60) + 'c$$', table = '\\begin{tabular}{l}' + 'wide words '.repeat(30) + '\\end{tabular}';
  fs.writeFileSync(path.join(dir, 'main.tex'), [layout.documentclass('no-such-class', '', lay), '\\usepackage{graphicx,amsmath}', ...layout.preamble(lay), '\\begin{document}',
    layout.chapter(wide + '\n\n\\noindent' + table, lay, 5), '\\end{document}'].join('\n'));
  execFileSync('xelatex', ['-interaction=nonstopmode', '-halt-on-error', '-file-line-error', 'main.tex'], { cwd: dir, stdio: 'ignore' });
  assert.deepEqual(layout.inspect(fs.readFileSync(path.join(dir, 'main.log'), 'utf8')), [{ kind: 'small-math', section: 5 }]);
});

test('旧论文没有这些开关时，稿子一个字节都不变', () => {
  const text = '$$a$$ \\begin{tabular}{l}x\\end{tabular} \\includegraphics[width=\\linewidth]{a.pdf}';
  assert.equal(layout.chapter(text, {}), text);
  assert.deepEqual(layout.preamble({}), []);
  assert.ok(paper.CLASSES.article);
});
