'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');

const paper = require('../src/paper');
const bib = require('../src/paper-bib');
const figs = require('../src/paper-figures');
const proof = require('../src/paper-proof');

function jsonResp(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  };
}

test('paper.js preserves symbolic LaTeX math while blocking fabricated decimals and dangerous TeX primitives', () => {
  const quote = 'We optimize the regularized loss $\\mathcal{L}(\\theta) = \\sum_{i=1}^{N} w_i \\ell_i$ on standard tasks';
  const evidence = {
    sources: ['Smith 2025'],
    texts: { S1: quote },
    facts: { F1: '实测指标为 0.91' },
    factInfo: {},
    experiments: [{
      name: 'Main Exp',
      thresholds: [{ key: 'acc', label: 'Accuracy', op: '>=', target: 0.85, unit: '' }],
      rounds: [
        { n: 0, metrics: { acc: 0.80 }, curves: {}, statistics: { n: 3, uniqueSeeds: 3, mean: 0.80, std: 0.02, ci95: 0.022 } },
        { n: 1, metrics: { acc: 0.91 }, curves: {}, statistics: { n: 3, uniqueSeeds: 3, mean: 0.91, std: 0.01, ci95: 0.011 } },
      ],
    }],
    registers: [],
    executions: [],
    attempts: [],
    barComparisons: [{ title: 'Ablation Study', yLabel: 'Acc', target: 0.85, bars: [{ label: 'Base', value: 0.80, std: 0.02 }, { label: 'Ours', value: 0.91, std: 0.01 }] }],
    customFigures: [{ name: 'arch.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), caption: 'Architecture Diagram' }],
  };

  // Symbolic math passes checkBody
  assert.ok(paper.checkBody(quote + ' [[S1]]', evidence).includes('\\mathcal{L}'));
  // Fabricated decimal inside math is rejected
  assert.throws(() => paper.checkBody('Loss is $0.45$ [[S1]]', evidence), /不能有实测数值/);
  // Integers that read as measurements, a bare number, or a percent sign right after the formula are rejected too
  for (const body of ['Success $95$ [[S1]]', 'Reward $R = 120$ [[S1]]', 'Rate $p$\\% [[S1]]', 'Rate $p$％ [[S1]]', 'Gain $x = {{F1}}$ [[S1]]'])
    assert.throws(() => paper.checkBody(body, evidence), /实验数值请用/, body);
  // Dangerous TeX primitive inside math is rejected
  for (const body of ['Bad $\\write18{rm -rf}$ [[S1]]', 'Bad $\\makeatletter x$ [[S1]]', 'Bad $x^^5cinput$ [[S1]]', 'Bad $\\usepackage{x} y$ [[S1]]'])
    assert.throws(() => paper.checkBody(body, evidence), /少见的 TeX 命令/, body);
  assert.ok(paper.checkBody('Policy $\\pi_\\theta(a \\mid s) = \\frac{1}{2} x^2$ [[S1]]', evidence));

  const s = {
    goal: 'Sparse Attention Architecture Study',
    paper: {
      format: 'icml',
      anonymous: true,
      sections: [
        {
          title: 'Abstract',
          body: quote + ' [[S1]]',
          author: 'claude',
          reviewer: 'codex',
          review: 'verified',
          reviewPass: true,
          sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
        },
        {
          title: 'Experiments',
          body: '{{F1}} [[S1]]',
          author: 'claude',
          reviewer: 'codex',
          review: 'verified',
          reviewPass: true,
          sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
        },
        {
          title: 'Appendix',
          body: quote + ' [[S1]]',
          author: 'claude',
          reviewer: 'codex',
          review: 'verified',
          reviewPass: true,
          sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
        },
      ],
      evidence,
    },
  };

  const files = paper.filesFor(s);
  const mainTex = files.get('main.tex');
  const ch1 = files.get('chapters/01.tex');
  const ch2 = files.get('chapters/02.tex');
  const ch3 = files.get('chapters/03.tex');

  assert.ok(mainTex.includes('\\documentclass[twocolumn]{article}'));
  assert.ok(mainTex.includes('\\usepackage{amsmath,amssymb}'));
  assert.ok(mainTex.includes('\\usepackage{booktabs}'));
  assert.ok(mainTex.includes('\\usepackage[hidelinks]{hyperref}'));
  // Abstract uses \begin{abstract}, Appendix emits \appendix
  assert.ok(ch1.includes('\\begin{abstract}'));
  assert.ok(ch1.includes('$\\mathcal{L}(\\theta) = \\sum_{i=1}^{N} w_i \\ell_i$'));
  assert.ok(ch3.includes('\\appendix'));
  // Booktabs three-line table with bold best & mean ± std
  assert.ok(ch2.includes('\\toprule') && ch2.includes('\\midrule') && ch2.includes('\\bottomrule'));
  assert.ok(ch2.includes('\\textbf{0.91'));
  assert.ok(ch2.includes('0.01'));
  // Bar comparison chart & custom PNG figure embedded
  assert.ok(files.has('figures/figure-2.pdf') && files.has('figures/figure-2.svg'));
  assert.ok(files.has('figures/custom-3.png'));
  assert.ok(ch2.includes('figures/custom-3.png'));
  // Pure English manuscript uses T1 fontenc instead of fontspec/CJK
  const enS = { ...s, paper: { ...s.paper, evidence: { ...evidence, facts: { F1: 'Measured accuracy is 0.91' }, experiments: [] } } };
  const enMain = paper.filesFor(enS).get('main.tex');
  assert.ok(enMain.includes('\\usepackage[T1]{fontenc}'));
  assert.ok(!enMain.includes('\\usepackage{fontspec}'));
});

test('paper-figures draw() renders CI bands and drawBarComparison() renders vector bars with error bars', () => {
  const lineOut = figs.draw([{
    label: 'Ours',
    points: [[0, 0.5], [1, 0.8], [2, 0.9]],
    band: [[0, 0.45, 0.55], [1, 0.75, 0.85], [2, 0.86, 0.94]],
  }], 0.85, { xLabel: 'Round', yLabel: 'Acc' });
  assert.ok(lineOut.svg.includes('<polygon'));
  assert.ok(lineOut.svg.includes('Round'));
  assert.ok(lineOut.pdf.toString('ascii').startsWith('%PDF-1.4'));

  const barOut = figs.drawBarComparison([
    { label: 'Baseline', value: 0.72, std: 0.03 },
    { label: 'Ours', value: 0.91, std: 0.015 },
  ], { yLabel: 'F1', target: 0.85 });
  assert.ok(barOut.svg.includes('<rect'));
  assert.ok(barOut.svg.includes('Baseline'));
  assert.ok(barOut.svg.includes('Ours'));
  assert.ok(barOut.pdf.toString('ascii').startsWith('%PDF-1.4'));
});

test('paper-proof supports cross-disciplinary scopes and descriptive academic titles while blocking unbacked claims', () => {
  const quote = 'In zero-shot evaluation on OOD splits the baseline degrades';
  const data = { sources: ['S'], texts: { S1: quote }, facts: {}, factInfo: {}, registers: [] };

  // Descriptive English & Chinese academic titles pass without false UNCHECKED error
  const ok1 = proof.assess({
    title: 'Ablation Study',
    body: quote + ' [[S1]]',
    sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
  }, data, { heading: 'Sparse Attention Framework for Long-Context Models' });
  assert.equal(ok1.decision, 'ALLOW');

  // Scope mismatch (claiming in-vivo when evidence only says zero-shot OOD) triggers REVIEW DIFFERENT_MEASURE
  const scopeBad = proof.assess({
    title: 'Experiments',
    body: 'In vivo clinical evaluation confirms the result [[S1]]',
    sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
  }, data, { heading: '跨学科多模态评测研究' });
  assert.equal(scopeBad.decision, 'REVIEW');
  assert.ok(scopeBad.results.some(r => r.code === 'DIFFERENT_MEASURE'));

  // Title claiming unbacked SOTA/universal achievement is still caught
  const boastTitle = proof.assess({
    title: 'Abstract',
    body: quote + ' [[S1]]',
    sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
  }, data, { heading: 'Our Method Outperforms Every Baseline Always' });
  assert.equal(boastTitle.decision, 'REVIEW');
});

test('paper-bib resolves real metadata from OpenReview, Europe PMC, PubMed, ACL Anthology, and Hugging Face', async () => {
  const fetcher = async url => {
    const u = String(url);
    if (u.includes('api2.openreview.net/notes?id=XYZ987')) {
      return jsonResp({
        notes: [{
          id: 'XYZ987', forum: 'XYZ987', pdate: Date.UTC(2025, 4, 1),
          content: { title: { value: 'Sparse Policy Learning' }, authors: { value: ['Alice Chen', 'Bob Wu'] }, venue: { value: 'ICLR 2025' } },
        }],
      });
    }
    if (u.includes('europepmc/webservices/rest/search') && u.includes('PMC999999')) {
      return jsonResp({
        resultList: { result: [{ title: 'Clinical Genomic Study', authorString: 'Doe J, Roe K', pubYear: '2025', journalTitle: 'Nature Medicine', doi: '10.1038/test1' }] },
      });
    }
    if (u.includes('api.crossref.org/works/10.18653%2Fv1%2F2024.acl-long.10')) {
      return jsonResp({
        message: {
          DOI: '10.18653/v1/2024.acl-long.10',
          title: ['ACL Long Paper'],
          author: [{ family: 'Lin', given: 'Mei' }],
          'container-title': ['Proceedings of ACL'],
          type: 'proceedings-article',
          published: { 'date-parts': [[2024]] },
        },
      });
    }
    return jsonResp({}, 404);
  };

  const orBib = await bib.resolveBibtex('S1', 'https://openreview.net/forum?id=XYZ987', fetcher);
  assert.ok(orBib.startsWith('@inproceedings{S1,'));
  assert.ok(orBib.includes('Sparse Policy Learning'));
  assert.ok(orBib.includes('ICLR 2025'));

  const pmcBib = await bib.resolveBibtex('S2', 'https://pmc.ncbi.nlm.nih.gov/articles/PMC999999/', fetcher);
  assert.ok(pmcBib.startsWith('@article{S2,'));
  assert.ok(pmcBib.includes('Nature Medicine'));

  const aclBib = await bib.resolveBibtex('S3', 'https://aclanthology.org/2024.acl-long.10/', fetcher);
  assert.ok(aclBib.startsWith('@inproceedings{S3,'));
  assert.ok(aclBib.includes('Proceedings of ACL'));

  const hfBib = await bib.resolveBibtex('S4', 'https://huggingface.co/meta-llama/Llama-3-8B', fetcher);
  assert.ok(hfBib.includes('Hugging Face model attribution'));
});

test('preflightManuscript estimates pages against venue limit, checks math delimiters, and returns checklist', () => {
  const longText = 'word '.repeat(6500);
  const res = paper.preflightManuscript({
    paper: {
      format: 'neurips',
      anonymous: false,
      sections: [
        { title: 'Introduction', body: longText + ' broken $x + y' },
      ],
    },
  }, new Map([['figures/figure-1.pdf', Buffer.from('%PDF')]]));
  assert.equal(res.ok, false);
  assert.equal(res.pageLimit, 9);
  assert.ok(res.estimatedPages > 9);
  assert.ok(res.warnings.some(w => w.includes('页上限')));
  assert.ok(res.warnings.some(w => w.includes('分隔符')));
  assert.ok(res.warnings.some(w => w.includes('Limitations')));
  assert.equal(res.checklist.find(c => c.item === '双盲匿名设置').ok, false);
});

test('descriptive titles pass the proof gate, but captions and quality words still need evidence', () => {
  const proof = require('../src/paper-proof');
  const data = { sources: ['S'], texts: {}, facts: {}, factInfo: {}, registers: [] };
  const run = (over) => proof.assess({ title: '', body: '', ...over }, data, { draft: true });
  assert.equal(run({ title: 'A Sparse Attention Framework for Legged Robots' }).decision, 'ALLOW');
  assert.notEqual(run({ title: 'A Robust Braking Framework for Legged Robots' }).decision, 'ALLOW');
  assert.notEqual(run({ captions: ['Braking framework for legged robots'] }).decision, 'ALLOW');
});

test('the table, the bold best value and the band all use the seed mean, whatever order the seeds came in', () => {
  const proto = require('../src/research-protocol');
  const { figures, roundValue } = require('../src/paper-figures');
  const stat = rows => proto.checkStatisticalSoundness(rows.map(([seed, v]) => ({ seed, brake: v })), { metric: 'brake' });
  const thresholds = [{ key: 'brake', label: '刹车距离', op: '<=', target: 0.55, unit: 'm' }];
  const build = order => {
    const exp = [[1, 0.40], [2, 0.50], [3, 0.60]], base = [[1, 0.50], [2, 0.51], [3, 0.52]];
    const seq = order ? exp : [...exp].reverse();
    return { name: 'tita', thresholds, rounds: [
      { n: 0, metrics: { brake: 0.52 }, curves: {}, statisticsByMetric: { brake: stat(base) } },
      { n: 1, metrics: { brake: seq.at(-1)[1] }, curves: {}, statisticsByMetric: { brake: stat(seq) } },
    ] };
  };
  for (const order of [true, false]) {
    const exp = build(order);
    assert.ok(Math.abs(roundValue(exp.rounds[1], 'brake', thresholds).center - 0.5) < 1e-9);
    const chart = figures([exp])[0];
    assert.deepEqual(chart.series[0].points.map(p => Number(p[1].toFixed(4))), [0.51, 0.5]);
    const band = chart.series[0].band.find(b => b[0] === 1);
    assert.ok(Math.abs((band[1] + band[2]) / 2 - 0.5) < 1e-9);
  }
});
