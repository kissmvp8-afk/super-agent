'use strict';
// 写作层三处（2026-12-23）：改完掉分只退改坏的章、按 PDF 真实页数精简、缺的引用出处自动补查。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const length = require('../src/paper-length'), cites = require('../src/paper-cites'), pmr = require('../src/paper-mock-review');
const work = require('../src/paper-work'), paper = require('../src/paper');

const SOURCE = '这份资料说明了制动方法的基本步骤';
const line = '这份资料说明了制动方法的基本步骤。[[S1]]';
const signal = new AbortController().signal;

// A writing floor whose AIs answer from a script; the "PDF" has one page per 100 words, and the log says so.
function writer(t, { format = 'neurips', long = 60, draft, items = null, find = null, sources = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-upkeep-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = [];
  const engine = {
    paperRoot: root, save() {}, publish: async () => {}, manager: { context: () => '' }, handsOff: () => 'watch',
    who: (author) => ({ maker: 'one', checker: author === 'one' ? 'two' : 'one' }),
    paperEvidence: () => ({ sources: ['资料甲'], facts: {}, texts: { S1: sources.first || SOURCE }, experiments: [], factInfo: {} }),
    paperSources: async (_f, data) => Object.fromEntries(data.sources.flatMap((l, i) => (sources[l] ? [['S' + (i + 1), sources[l]]] : []))),
    ...(find ? { paperFind: find } : {}),
    paperCompile: async (_b, _a, { cwd }) => {
      const all = fs.readdirSync(path.join(cwd, 'chapters')).map((f) => fs.readFileSync(path.join(cwd, 'chapters', f), 'utf8')).join('');
      fs.writeFileSync(path.join(cwd, 'main.pdf'), '%PDF-' + all.length);
      fs.writeFileSync(path.join(cwd, 'main.log'), 'SA-BODY-END 1\nSA-BODY-END ' + Math.ceil((all.match(/[\u4e00-\u9fff]/g) || []).length / 100) + '\n');
    },
    runAI: async (id, prompt, options) => {
      const step = options.activity.step;
      calls.push({ id, step, prompt });
      if (step === 'cites') return { output: '<<<CITES_JSON\n' + JSON.stringify({ items }) + '\nCITES_JSON>>>' };
      const [i, phase] = step.split('-');
      const body = phase === 'review' ? null : draft(Number(i), prompt);
      const text = prompt.split('待审正文：')[1] || '';
      const answer = phase === 'review'
        ? { pass: !text.includes('待退回'), note: '核对过', expertChecks: [], sourceChecks: [...text.split('\n用 <<<')[0].matchAll(/\[\[(S\d+)\]\]/g)].map((m) => ({ id: m[1], supported: true, evidence: m[1] === 'S1' ? sources.first || SOURCE : sources.any })) }
        : { body };
      return { output: '<<<CHAPTER_JSON\n' + JSON.stringify(answer) + '\nCHAPTER_JSON>>>' };
    },
  };
  const s = { folder: root, request: 'p', goal: '写一篇制动论文', status: 'running', step: 'draft',
    paper: { format, index: 0, chapters: ['方法', '相关工作'], sections: [{ title: '方法', attempt: 0 }, { title: '相关工作', attempt: 0 }] } };
  return { engine, s, calls, long };
}

test('页数从日志里读：取最后一个记号；缺模板时不算数', () => {
  assert.equal(length.read('SA-BODY-END 3\nx\nSA-BODY-END 9\nSA-BODY-END 8\n'), 9);
  assert.equal(length.read('nothing'), null);
  assert.equal(length.measured({ format: 'cvpr' }, { pdf: true, bodyPages: 9, problems: [{ kind: 'missing-file' }] }), null);
  const p = { format: 'cvpr', pages: { format: 'cvpr', body: 10 }, sections: [{ title: '摘要', body: '字'.repeat(200) }, { title: '方法', body: '字'.repeat(3000) }, { title: '实验', body: '字'.repeat(2000) }, { title: '附录 A', body: '字'.repeat(9000) }] };
  const plan = length.plan(p, (c) => c.title === '摘要');
  assert.deepEqual(plan.map((x) => x.index), [1, 2], '先动最长的，不动摘要和附录');
  assert.ok(plan.every((x) => x.to >= x.from * 0.65));
  assert.deepEqual(length.plan({ ...p, format: 'nature' }), [], '没有硬上限的刊会不自动精简');
});

test('超页：自动退回最长的一章精简，重排后不再超就交付', async (t) => {
  const { engine, s, calls } = writer(t, { draft: (i, prompt) => (/这一稿必须做到/.test(prompt) ? line.repeat(28) : line.repeat(i ? 20 : 45)) });
  await require('./paper-export-fixture').deliver(engine, s, signal);
  assert.equal(s.status, 'done');
  assert.equal(s.paper.trimmed.from, 11);
  assert.ok(s.paper.trimmed.to <= 9);
  assert.deepEqual(s.paper.trimmed.sections, ['方法']);
  assert.match(calls.find((c) => /这一稿必须做到/.test(c.prompt)).prompt, /最多 9 页/);
  assert.equal(s.paper.preflight.bodyPages, s.paper.trimmed.to);
  assert.equal(s.paper.sections[0].brief, undefined);
  assert.equal(s.paper.rewriting, undefined);
});

test('精简三稿都没过：用回原来的正文照常交付，只提醒超页', async (t) => {
  const { engine, s } = writer(t, { draft: (i, prompt) => (/这一稿必须做到/.test(prompt) ? '待退回。' : line.repeat(i ? 20 : 45)) });
  await require('./paper-export-fixture').deliver(engine, s, signal);
  assert.equal(s.status, 'done');
  assert.equal(s.paper.sections[0].body, line.repeat(45));
  assert.equal(s.paper.trimmed.to, 11);
  assert.ok(s.paper.preflight.warnings.some((w) => /PDF 正文有 11 页/.test(w)));
});

test('缺出处：按题名找到原文，退回那一章补引用；找不到的列出来，不编', async (t) => {
  const text = 'We introduce BrakeSet, a public dataset of braking runs.', label = 'BrakeSet: A Dataset of Braking Runs https://arxiv.org/abs/2101.00001';
  const asked = [];
  const { engine, s } = writer(t, {
    items: [{ name: 'BrakeSet', kind: 'dataset', title: 'BrakeSet: A Dataset of Braking Runs', cited: null },
      { name: 'StopNet', kind: 'baseline', title: 'StopNet for Everyone', cited: 'S7' }, { name: '没出现过', kind: 'metric', title: 'x', cited: null }],
    find: async (title) => { asked.push(title); return [{ title: 'BrakeSet: A Dataset of Braking Runs', arxiv: '2101.00001' }, { title: 'Another paper on braking', url: 'https://arxiv.org/abs/1' }]; },
    sources: { [label]: text, any: text, first: 'BrakeSet and StopNet are described in this source.' },
    draft: (i, prompt) => (i ? 'BrakeSet and StopNet are described in this source [[S1]].' : /引用 \[\[S2\]\]/.test(prompt) ? 'We introduce BrakeSet, a public dataset of braking runs [[S2]].' : 'BrakeSet and StopNet are described in this source [[S1]].'),
  });
  await require('./paper-export-fixture').deliver(engine, s, signal);
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual(asked, ['BrakeSet: A Dataset of Braking Runs', 'StopNet for Everyone']);
  assert.deepEqual(s.paper.cites.added.map((x) => x.name), ['BrakeSet']);
  assert.deepEqual(s.paper.cites.missing.map((x) => x.name), ['StopNet'], '写了 S7 但正文里没有，不算引过');
  assert.match(s.paper.sections[0].body, /\[\[S2\]\]/);
  assert.ok(s.paper.preflight.warnings.some((w) => /StopNet/.test(w)));
});

test('题名要对得上才收', () => {
  assert.ok(cites.same('Attention Is All You Need', 'Attention is all you need.'));
  assert.ok(!cites.same('Attention Is All You Need', 'Attention Is Not All You Need'));
  assert.ok(!cites.same('Adam: A Method for Stochastic Optimization', 'Adam'));
  assert.equal(cites.pick([{ title: 'Attention is all you need', arxiv: '1706.03762', retracted: true }], 'Attention is all you need'), null);
});

test('掉没掉分：数字高的好，分类档位排前面的好，同档看各维度', () => {
  const v = (id, a, b, da = [], db = []) => pmr.dropped({ venueId: id, overallScore: a, dimensions: da }, { overallScore: b, dimensions: db }, id);
  assert.equal(v('neurips', 4, 3), true);
  assert.equal(v('neurips', 3, 4), false);
  assert.equal(v('nature-flagship', 'Minor Revision', 'Major Revision'), true);
  assert.equal(v('nature-flagship', 'Major Revision', 'Minor Revision'), false);
  assert.equal(v('neurips', 4, 4, [{ score: 3 }], [{ score: 2 }]), true);
  assert.equal(v('neurips', 4, null), false, '没有总评就不比');
});

test('真实楼层：再审掉分，编辑说哪章改坏就退哪章；补进新实验的章不退；AI 说没改坏就都不动', async (t) => {
  const { getVenue } = require('../src/research-mock-review');
  const v = getVenue('neurips');
  const high = { kind: 'writing', section: '引言', comment: '引言的主张没有证据支持，请收窄。', severity: 'high' };
  for (const agree of [true, false]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-undo-'));
    const folder = path.join(dir, 'proj'); fs.mkdirSync(folder);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const handlers = {}, compared = [];
    let score = 4;
    const app = require('../src/floor-actions').register({
      dataDir: dir, handle: (k, fn) => (handlers[k] = fn), projectInfo: () => ({ folder }),
      credentials: { has: () => false, get: () => null }, fetcher: async () => { throw Error('offline'); },
      agents: () => ['claude', 'codex'].map((id) => ({ id, name: id })), secretOf: () => null,
      runAI: async (id, prompt, options) => {
        const name = options.activity?.name || '';
        if (options.activity?.step !== 'paper-review') throw Error('只测审稿');
        if (/对照改前改后/.test(name)) { compared.push(prompt); return '<<<WORSE_JSON\n' + JSON.stringify({ chapters: [{ index: 0, worse: agree, why: '丢了问题的边界' }, { index: 1, worse: true, why: '编的' }] }) + '\nWORSE_JSON>>>'; }
        if (/责任编辑$/.test(name)) return '<<<PAPER_REVIEW_JSON\n' + JSON.stringify({ venueId: v.id, overallScore: score,
          dimensions: v.dimensions.map((d) => ({ id: d.id, score: d.scale === 'qualitative' ? '尚可' : Number(d.scale.split('-')[0]), note: '还可以' })),
          comments: [high], summary: '看过了', notViolatingOfficialExclusions: true }) + '\nPAPER_REVIEW_JSON>>>';
        return '<<<SEAT_REVIEW_JSON\n' + JSON.stringify({ seat: 'x', recommendation: 'major', comments: [], summary: '看过' }) + '\nSEAT_REVIEW_JSON>>>';
      },
      send() {}, notify() {}, openArtifact: async () => {}, settings: { roles: {}, projects: [], notesVault: () => null }, expertServices: {},
    });
    const [floor] = app.floors.add(folder, [{ template: 'writing' }]);
    app.floors.assign(folder, floor, 'ms');
    app.documents.create(folder, 'ms', 'writing', '研究论文', { format: 'neurips' });
    const good = (title, body) => ({ title, body, author: 'claude', reviewer: 'codex', reviewPass: true, sourceChecks: [{ id: 'S1', supported: true, evidence: SOURCE }] });
    const s = app.documents.get('ms');
    Object.assign(s, { status: 'done' });
    Object.assign(s.paper, { title: 'Braking study', bundle: { revision: 'r1' }, index: 2, chapters: ['引言', '实验结果'], evidence: { facts: { F1: '第 3 轮 acc 为 0.91' }, sources: ['甲'], texts: { S1: SOURCE } },
      sections: [good('引言', line), good('实验结果', line)] });
    app.documents.save(s);
    const review = () => handlers['floors:document']('ms', 'paper-mock-review');
    const rest = async () => { await app.documents.pause('ms'); };
    await review(); await rest();
    const again = app.documents.get('ms');
    assert.equal(compared.length, 0, '第一次没有可比的');
    Object.assign(again, { status: 'done' });
    Object.assign(again.paper.sections[0], good('引言', '改写以后，' + line));
    Object.assign(again.paper.sections[1], good('实验结果', line + '新的实验 {{F1}}。'));
    for (const q of again.paper.rebuttal.items) if (q.autoReply) q.autoReply.status = 'drafted';
    Object.assign(again.paper, { index: 2, bundle: { revision: 'r2' }, evidence: { facts: { F1: '第 3 轮 acc 为 0.91' }, sources: ['甲'], texts: { S1: SOURCE } } });
    app.documents.save(again);
    score = 3;
    await review(); await rest();
    const p = app.documents.get('ms').paper;
    assert.equal(compared.length, 1);
    assert.ok(!/实验结果/.test(compared[0].split('用 <<<WORSE_JSON')[1]), '补进新实测的章不拿去比');
    if (agree) {
      assert.deepEqual(p.mockReview.undone, [{ index: 0, title: '引言', why: '丢了问题的边界' }]);
      assert.deepEqual(p.mockRounds.at(-1).undone, ['引言']);
      assert.equal(p.sections[0].body || p.sections[0].previousBody, line);
      assert.match(p.rebuttal.items[0].comment, /上次按这条改写反而更差：丢了问题的边界/);
      assert.equal(p.mockBase.overallScore, 4, '下一次还是和最好的那次比');
    } else {
      assert.equal(p.mockReview.undone, undefined);
      assert.equal(p.sections[0].body || p.sections[0].previousBody, '改写以后，' + line);
    }
    assert.match(p.sections[1].body || p.sections[1].previousBody, /F1/);
  }
});

// 真的排一遍：只在装了 XeLaTeX 的电脑上跑得到
test('XeLaTeX 真排：正文页数不算参考文献和附录，图落在后面也算', async (t) => {
  try { execFileSync('xelatex', ['--version'], { stdio: 'ignore' }); } catch { return t.skip('没装 XeLaTeX'); }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pages-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const text = 'The source describes the basic steps of braking [[S1]]. '.repeat(200), source = 'The source describes the basic steps of braking.';
  const c = (title, body) => ({ title, body, author: 'one', reviewer: 'two', review: 'ok', reviewPass: true, sourceChecks: Array(200).fill({ id: 'S1', supported: true, evidence: source }) });
  const s = { request: 'p', folder: root, goal: 'Braking', paper: { title: 'Braking study', format: 'cvpr', layout: { fit: true, classes: true, pages: true },
    evidence: { sources: ['Braking https://arxiv.org/abs/2101.00001'], facts: {}, texts: { S1: source }, experiments: [], factInfo: {} }, sections: [c('Methods', text), c('Appendix', text)] } };
  await require('./paper-export-fixture').approve(s);
  const bundle = await paper.build(root, s, promisify(execFile));
  assert.ok(bundle.pdf, bundle.reason + JSON.stringify(bundle.problems));
  assert.ok(Number.isInteger(bundle.bodyPages));
  const total = Number(/Output written on .*?\((\d+) pages?/.exec(execFileSync('sh', ['-c', 'cd "$1" && xelatex -interaction=nonstopmode main.tex', 'x', path.join(root, 'p', bundle.revision)]).toString().replace(/\n/g, ''))[1]);
  assert.ok(bundle.bodyPages >= 2 && bundle.bodyPages < total, '正文 ' + bundle.bodyPages + ' 页，全文 ' + total + ' 页');
});

test('旧论文没有页数开关时，稿子里没有记号', () => {
  const lay = require('../src/paper-layout');
  assert.equal(lay.chapter('\\begin{figure}x\\end{figure}', {}), '\\begin{figure}x\\end{figure}');
  assert.ok(lay.chapter('\\begin{figure*}x\\end{figure*}', { pages: true }).includes(length.MARK));
  assert.ok(!lay.chapter('\\begin{figure}x\\end{figure}', { pages: true, appendix: true }).includes(length.MARK));
});
