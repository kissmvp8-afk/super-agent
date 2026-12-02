'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const fp = require('../src/field-papers');
const paper = require('../src/paper');
const proof = require('../src/paper-proof');
const lit = require('../src/literature-order');
const ev = require('../src/research-evidence');
const templates = require('../src/templates');
const ideaGuide = require('../src/idea-guide');

test('field-papers.study preserves relevance & faithful non-numeric summaries while still blocking fabricated numbers', async () => {
  const papers = [{ title: 'Sparse Attention', year: 2025, link: 'https://arxiv.org/abs/2501.00001', abstract: 'We use block-sparse atten-\ntion and achieve 92.4% accuracy on long context.' }];
  const notes = await fp.study({
    goal: '长文本高效注意力机制',
    papers,
    read: async () => ({ text: '' }),
    ai: async () => '<<<PAPERS_JSON\n' + JSON.stringify([{
      n: 1,
      method: '采用分块稀疏注意力降低长序列计算开销',
      data: 'fabricated 5000 samples',
      result: 'achieve 92.4% accuracy on long context',
      limits: '需要固定分块大小，超长动态上下文可能退化',
      relevance: '直接回答本课题的长文本加速需求，可作为核心基线',
      compute: '未知',
      assumptions: '假设注意力权重具有局部块稀疏结构',
    }]) + '\nPAPERS_JSON>>>',
  });
  assert.equal(notes[0].method, '采用分块稀疏注意力降低长序列计算开销');
  assert.equal(notes[0].limits, '需要固定分块大小，超长动态上下文可能退化');
  assert.equal(notes[0].relevance, '直接回答本课题的长文本加速需求，可作为核心基线');
  assert.equal(notes[0].assumptions, '假设注意力权重具有局部块稀疏结构');
  assert.equal(notes[0].result, 'achieve 92.4% accuracy on long context');
  // Fabricated numeric data is still wiped to 未知.
  assert.equal(notes[0].data, '未知');

  // A relevance line that fabricates unbacked numbers is still rejected.
  const bad = await fp.study({
    goal: '长文本高效注意力机制',
    papers,
    read: async () => ({ text: '' }),
    ai: async () => '<<<PAPERS_JSON\n' + JSON.stringify([{
      n: 1,
      method: '分块稀疏注意力',
      data: '未知',
      result: '未知',
      limits: '未知',
      relevance: '可把推理速度提升 8.5 倍',
      compute: '用 4 块 GPU 训练',
      assumptions: '未知',
    }]) + '\nPAPERS_JSON>>>',
  });
  assert.equal(bad[0].relevance, '未知');
  // "4" is not backed by the "92.4" or "2501" in the original: numbers are matched whole (review of #154).
  assert.equal(bad[0].compute, '未知');
});

test('paper.checkBody allows non-measurement structural numbers and math exponents while blocking fabricated metrics', () => {
  const quote = 'We freeze the encoder and train a lightweight adapter on standard splits';
  const data = {
    sources: ['Smith 2025'],
    texts: { S1: 'We freeze the en-\ncoder and train a “lightweight” adapter on standard splits' },
    facts: { F1: '第 1 轮准确率为 0.91' },
    factInfo: {},
  };

  // Legitimate structural numbers in prose + dimension/scientific exponents in LaTeX math pass cleanly.
  const prose = '如第 2 节和图 1 所示，2024 年提出的 ResNet-50 与 GPT-4 在 3D 与 Top-5 场景下使用 FP16 和 A100 训练，'
    + '隐向量位于 $h \\in \\mathbb{R}^{128}$ 且学习率尺度为 $\\eta = 10^{-4}$。'
    + '实测见 {{F1}}，参见 Section 3 与 (2025) [[S1]]。';
  assert.ok(paper.checkBody(prose, data).includes('ResNet-50'));

  // Fabricated experimental measurements are still strictly blocked!
  assert.throws(() => paper.checkBody('准确率达到 93.2% [[S1]]', data), /手写的数字/);
  assert.throws(() => paper.checkBody('刹车距离为 0.42 米 [[S1]]', data), /手写的数字/);
  assert.throws(() => paper.checkBody('Reward $R = 120$ [[S1]]', data), /实验数值请用/);
  assert.throws(() => paper.checkBody('Loss $0.45$ [[S1]]', data), /不能有实测数值/);
  // Review of #154: a model name, a year in brackets or a power of ten must not carry a measured value past the gate.
  for (const bad of ['相比 SAC 0.71，PPO 0.93 的成功率更高 [[S1]]', 'PPO-0.93 [[S1]]', 'GPT-4-93% 的提升 [[S1]]', '奖励升到 (2050) [[S1]]'])
    assert.throws(() => paper.checkBody(bad, data), /手写的数字/, bad);
  assert.throws(() => paper.checkBody('误差为 $3 \\times 10^{-2}$ [[S1]]', data), /不能有实测数值/);
  assert.ok(paper.checkBody('Llama-3.1-8B、Qwen2.5-7B-Instruct 与 GPT-4o [[S1]]', data));

  // checkReview accepts PDF line-break hyphens and curly quotes via fold().
  const revIssue = paper.checkReview(
    { pass: true, note: 'ok', sourceChecks: [{ id: 'S1', supported: true, evidence: 'We freeze the encoder and train a "lightweight" adapter' }] },
    'Adapter [[S1]]',
    data,
  );
  assert.equal(revIssue, '');
});

test('paper-proof preserves cited compound sentences, accepts neutral signposts, and tolerates PDF typography', () => {
  const src = 'We freeze the en-\ncoder and train a “lightweight” adapter on standard splits';
  const data = {
    sources: ['S'],
    texts: { S1: src },
    facts: {},
    factInfo: {},
    registers: [],
  };
  const res = proof.assess({
    title: '方法',
    body: '本文结构如下。We freeze the encoder and train a "lightweight" adapter on standard splits[[S1]]。详见附录。',
    sourceChecks: [{ id: 'S1', supported: true, evidence: 'We freeze the encoder and train a "lightweight" adapter on standard splits' }],
  }, data, { heading: '方法' });
  assert.equal(res.decision, 'ALLOW', JSON.stringify(res));

  // Scope widening without register still triggers REVIEW.
  const wide = proof.assess({
    title: '结论',
    body: '任何初态都能稳定停车[[S1]]。',
    sourceChecks: [{ id: 'S1', supported: true, evidence: 'We freeze the encoder and train a "lightweight" adapter on standard splits' }],
  }, data, { heading: '结论' });
  assert.equal(wide.decision, 'REVIEW');
});

test('literature-order accepts OpenReview and ACL Anthology OA links and keeps papers missing optional fields', async () => {
  const or = lit.openSource('https://openreview.net/forum?id=AbCd1234');
  assert.equal(or.url, 'https://openreview.net/forum?id=AbCd1234');
  assert.equal(or.download, 'https://openreview.net/pdf?id=AbCd1234');
  assert.throws(() => lit.openSource('https://openreview.net/forum?id=AbCd1234&token=secret'), /OpenReview/);

  const acl = lit.openSource('https://aclanthology.org/2024.acl-long.1/');
  assert.equal(acl.download, 'https://aclanthology.org/2024.acl-long.1.pdf');

  // Extraction succeeds when result + verbatim quote are present even if optional trust/relevance are omitted.
  const quote = 'Block-sparse attention lowers memory footprint on long sequences';
  const t = { order: { sources: ['https://arxiv.org/abs/2501.00001'], search: '', limit: 1, minimum: 1 }, source: 'r1', why: '调研' };
  const summary = await lit.perform({
    folder: os.tmpdir(),
    t,
    read: async () => ({ text: 'Abstract. ' + quote + '.' }),
    offices: {
      call: async () => JSON.stringify({ title: 'Sparse', result: quote, quote }),
    },
  });
  assert.match(summary, /已读 1 篇/);
  assert.equal(t.papers.length, 1);
  assert.equal(t.papers[0].method, '未知');
  assert.equal(t.papers[0].trust, '未标明');
});

test('research-evidence keeps a decision-blocking gap stated in prose and uses fold() in quoted()', () => {
  const prose = '尚无真机对照文献，难以仅靠文献判断实机表现，后续会在仿真验证。';
  // evidenceGap "无" next to a sentence saying missing evidence blocks the judgement: the sentence wins (review of #154).
  assert.ok(ev.evidenceGap({ evidenceGap: '无' }, prose));
  // An ordinary caveat that blocks no decision is not a gap.
  assert.equal(ev.evidenceGap({ evidenceGap: '无' }, '尚无真机文献，后续可以补充。'), '');
  assert.equal(ev.evidenceGap({ evidenceGap: '' }, '方法 A 在仿真里更稳。'), '');
  // Legacy response with no evidenceGap key still detects decision-critical gap.
  assert.ok(ev.evidenceGap({}, prose));

  // quoted() matches curly quotes & PDF hyphenated words.
  const checks = ev.surveyChecks(
    { options: [{ title: '方法A' }] },
    { checks: [{ option: '方法A', source: 'S1', quote: 'control policy is "stable" on benchmarks', reason: '基准稳定' }] },
    [{ id: 'S1', source: 'https://arxiv.org/abs/2501.00001', text: 'The con-\ntrol policy is “stable” on benchmarks.' }],
  );
  assert.ok(checks && checks.length === 1);
});

test('role prompts are domain-general and distinguish hard flaws from normal exploration', () => {
  const researchTpl = templates.load('research');
  const roadmapText = researchTpl.steps.find(s => s.id === 'roadmap').say.join('\n');
  assert.doesNotMatch(roadmapText, /你是一个做机器人强化学习实验的研究助手/);
  const critiqueText = researchTpl.steps.find(s => s.id === 'critique').say.join('\n');
  assert.match(critiqueText, /前期探索轮次只跑了一个随机种子/);
  assert.match(critiqueText, /不要因此反复退回重写/);

  const ideaText = ideaGuide.prompt({
    text: '想做一个文献管理工具',
    card: null,
    guide: { name: '需求顾问', checks: [] },
    shared: {},
    projects: [],
    otherCards: [],
    corrections: [],
  });
  assert.match(ideaText, /不必像做笔录一样反复审问/);
});
