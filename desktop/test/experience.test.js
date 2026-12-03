'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const exp = require('../src/experience');
const { Memory } = require('../src/memory');
const { Documents } = require('../src/documents');
const { collectGuildContext } = require('../src/neighborhood-guild');

test('sanitizeLesson scrubs private paths, blocks secrets/noise, and auto-classifies categories', () => {
  assert.equal(exp.sanitizeLesson('请继续完善。'), null);
  assert.equal(exp.sanitizeLesson('短'), null);
  // Real API key / secret must never enter experience memory
  assert.equal(exp.sanitizeLesson('设置密钥 sk-proj-1234567890abcdefghijklmnop 就能过认证'), null);

  const envLesson = exp.sanitizeLesson('运行 /Users/alice/work/train.py 时出现 CUDA out of memory，需要减小 batch_size');
  assert.ok(envLesson);
  assert.equal(envLesson.category, 'env');
  assert.equal(envLesson.portable, true);
  assert.doesNotMatch(envLesson.text, /\/Users\/alice/);
  assert.match(envLesson.text, /~\/work\/train\.py/);

  const paperLesson = exp.sanitizeLesson('论文 BibTeX 引用条目缺少 arXiv 年份和作者名');
  assert.equal(paperLesson.category, 'paper');
  assert.equal(paperLesson.portable, true);
});

test('extractFromModuleSteps captures preflight fixes, rescue fixes, repeated review fixes, and user rejections', () => {
  const mod = {
    name: '导出表格',
    steps: [
      { round: 1, outcome: 'changes', summary: '自动体检未通过（已直接退回修改，未消耗检查 AI 额度）：\n自动测试（pytest）没有通过：AssertionError UTF-8 BOM missing' },
      { round: 2, outcome: 'changes', summary: '金额列未保留两位小数' },
      { round: 3, outcome: 'changes', summary: '金额列未保留两位小数' },
      { round: 4, outcome: 'changes', rescue: true, summary: 'TypeScript 编译失败：tsc 报 ExportRow 缺少 currency 字段' },
      { round: 5, outcome: 'changes', kind: 'user', summary: '导出文件名必须带当日日期前缀' },
      { round: 6, outcome: 'ok', summary: '全部通过' },
    ],
  };
  const lessons = exp.extractFromModuleSteps(mod);
  const preflightLesson = lessons.find(l => l.source === 'preflight-fixed');
  assert.ok(preflightLesson && /UTF-8 BOM/.test(preflightLesson.text));
  assert.doesNotMatch(preflightLesson.text, /已直接退回修改/);
  assert.ok(lessons.some(l => l.source === 'verified' && /两位小数/.test(l.text)));
  assert.ok(lessons.some(l => l.source === 'rescue-fixed' && /ExportRow/.test(l.text)));
  const userLesson = lessons.find(l => l.source === 'user-fixed');
  assert.ok(userLesson);
  assert.equal(userLesson.category, 'user');
  assert.equal(userLesson.portable, false);
});

test('extractFromResearchRound distills failure->recovery, breakthroughs, and negative-result dead ends', () => {
  const recoveryLessons = exp.extractFromResearchRound(
    { goal: '四足机器人步态优化' },
    {
      n: 1,
      title: '引入余弦退火与梯度累积',
      change: { summary: '将 batch_size 从 128 降为 32 并开启 4 步梯度累积' },
      failureHistory: [{ why: '训练脚本异常退出', tail: 'RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB' }],
      run: { ok: true },
      data: { metrics: { reward: 4.8 } },
      passed: true,
      significance: '比基线提升 +18.2%（p=0.01）',
      baselineComparison: { reward: { direction: 'better', significant: true, deltaPct: 18.2 } },
    },
  );
  assert.ok(recoveryLessons.some(l => l.source === 'research-recovery' && l.category === 'env' && /CUDA 显存溢出/.test(l.text) && /梯度累积/.test(l.text)));
  assert.ok(recoveryLessons.some(l => l.source === 'research-win' && /有效实验策略/.test(l.text) && /18\.2%/.test(l.text)));

  const deadEndLessons = exp.extractFromResearchRound(
    { goal: '四足机器人步态优化' },
    {
      n: 2,
      title: '去掉速度惩罚项',
      change: { summary: '移除奖励函数中的角速度惩罚系数' },
      run: { ok: true },
      data: { metrics: { reward: 2.1 } },
      passed: false,
      baselineComparison: { reward: { direction: 'worse', significant: true, deltaPct: -24.5 } },
    },
  );
  assert.ok(deadEndLessons.some(l => l.source === 'research-deadend' && /负结果/.test(l.text) && /去掉速度惩罚项/.test(l.text)));
});

test('distillWithAI refines valid JSON output and falls back cleanly on error or invalid reply', async () => {
  const fallback = [exp.sanitizeLesson('运行 pytest 需先激活虚拟环境')];
  const refined = await exp.distillWithAI({
    context: 'Round 1 failed with CUDA OOM, round 2 fixed via gradient checkpointing',
    fallbackLessons: fallback,
    category: 'research',
    runAI: async () => ({ output: '```json\n[{"trigger":"大模型微调显存溢出","fix":"开启 gradient_checkpointing 并启用 bf16","portable":true}]\n```' }),
  });
  assert.equal(refined.length, 1);
  assert.equal(refined[0].source, 'ai-distilled');
  assert.match(refined[0].text, /gradient_checkpointing/);

  const degraded = await exp.distillWithAI({
    context: 'bad run',
    fallbackLessons: fallback,
    runAI: async () => { throw new Error('offline'); },
  });
  assert.deepEqual(degraded, fallback);
});

test('Memory merges semantic near-duplicates, ranks by query relevance, pins critical lessons, and feeds cross-project guild', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-exp-mem-'));
  try {
    let clock = 1000;
    const file = path.join(dir, 'memory.json');
    const mem = new Memory(file, { now: () => (clock += 1000) });

    // Semantic near-duplicate reinforcement increments count instead of duplicating
    assert.equal(mem.noteGotcha('/proj/a', '训练出现 CUDA out of memory 时需减小 batch_size 并启用梯度累积', 'research-recovery'), true);
    assert.equal(mem.noteGotcha('/proj/a', '训练出现 CUDA out of memory 时需减小 batch_size 并开启梯度累积', 'research-recovery'), true);
    const listAfterMerge = mem.listGotchas('/proj/a');
    assert.equal(listAfterMerge.length, 1);
    assert.equal(listAfterMerge[0].count, 2);
    assert.equal(listAfterMerge[0].category, 'env');
    assert.equal(listAfterMerge[0].portable, true);

    // Add unrelated lessons and test relevance-ranked retrieval
    mem.noteGotcha('/proj/a', '导出 CSV 表格需要加 UTF-8 BOM 避免中文乱码', 'preflight-fixed');
    mem.noteGotcha('/proj/a', '论文 BibTeX 参考文献必须核对真实 DOI 编号', 'paper-review');
    mem.noteGotcha('/proj/a', { text: '按钮配色按老板要求固定深蓝色', category: 'user', portable: false, source: 'user-fixed' });

    const csvHits = mem.matchGotchas('/proj/a', '导出 CSV 报表乱码修复', { limit: 2, recordHit: true });
    assert.match(csvHits[0].text, /UTF-8 BOM/);
    assert.equal(csvHits[0].hits, 1);

    const paperHits = mem.matchGotchas('/proj/a', '核对论文参考文献与引用', { category: 'paper', limit: 2 });
    assert.match(paperHits[0].text, /BibTeX/);

    // Pinning persists across reload & stats aggregate cleanly
    mem.pinGotcha('/proj/a', listAfterMerge[0].text, true);
    const reloaded = new Memory(file);
    assert.equal(reloaded.listGotchas('/proj/a').find(g => /CUDA/.test(g.text))?.pinned, true);
    const stats = reloaded.experienceStats('/proj/a');
    assert.equal(stats.total, 4);
    assert.equal(stats.verified, 1);
    assert.ok(stats.portable >= 3);

    // Portable lessons exclude private user taste lessons and surface in Neighborhood Guild
    const portable = reloaded.portableGotchas('/proj/a');
    assert.ok(!portable.some(g => /老板要求/.test(g.text)));
    const guild = collectGuildContext({
      currentFolder: '/proj/b',
      query: 'CUDA 显存溢出 batch_size 训练报错',
      projects: ['/proj/a', '/proj/b'],
      lessonsFor: f => reloaded.portableGotchas(f),
    });
    assert.match(guild, /CUDA out of memory/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Documents loop distills resolved review feedback into Memory and injects it into subsequent drafts + attaches decisionCard on field pause', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-exp-doc-'));
  try {
    const mem = new Memory(path.join(dir, 'memory.json'));
    const seenDraftPrompts = [];
    let reviewCount = 0;
    const docs = new Documents({
      dir: path.join(dir, 'docs'),
      who: () => ({ maker: 'codex', checker: 'claude' }),
      relay: () => ({ candidates: [], allow: () => true }),
      context: () => '',
      manager: { context: () => '', deliver() {} },
      changed() {},
      publish: async () => {},
      experienceFor: (folder, query, cat) => exp.formatForPrompt(mem.matchGotchas(folder, query, { category: cat, limit: 4 })),
      onExperience: doc => mem.noteGotchas(doc.folder, exp.extractFromDocumentReview(doc)),
      runAI: async (pid, prompt) => {
        if (pid === 'codex') {
          seenDraftPrompts.push(prompt);
          const out = '<<<DOCUMENT_JSON\n' + JSON.stringify({
            title: '方案对比',
            document: '正文：已补充实测延迟与显存数据对比。',
            sources: ['https://arxiv.org/abs/2501.00001'],
          }) + '\nDOCUMENT_JSON>>>';
          return { output: out, tail: out };
        }
        reviewCount += 1;
        const pass = reviewCount >= 2;
        const out = '<<<DOCUMENT_JSON\n' + JSON.stringify({
          pass,
          note: pass ? '通过' : '缺少实测延迟与显存开销对比表，请补充量化指标',
        }) + '\nDOCUMENT_JSON>>>';
        return { output: out, tail: out };
      },
    });

    docs.create('/tmp/exp-proj', 'w1', 'writing', '写一份推理加速方案对比报告');
    await docs.start('w1');
    assert.equal(docs.get('w1').status, 'done');
    assert.ok(mem.listGotchas('/tmp/exp-proj').some(g => /实测延迟与显存开销/.test(g.text)));

    // Second writing floor in same project should automatically receive the distilled lesson in its draft prompt
    reviewCount = 2;
    docs.create('/tmp/exp-proj', 'w2', 'writing', '写一份量化加速与显存优化方案对比');
    await docs.start('w2');
    assert.match(seenDraftPrompts[seenDraftPrompts.length - 1], /本项目自动积累的已验证经验[\s\S]*实测延迟与显存开销/);

    // Survey fieldFirst pivot pause attaches structured decisionCard
    const docs2 = new Documents({
      dir: path.join(dir, 'docs2'),
      who: () => ({ maker: 'codex', checker: 'claude' }),
      relay: () => ({ candidates: [], allow: () => true }),
      context: () => '',
      manager: { context: () => '', deliver() {} },
      changed() {},
      publish: async () => {},
      fieldReview: async () => ({
        verdict: 'pivot', reason: '原方向已被多篇论文做完', suggestion: '改切入低显存边缘端部署',
        landscape: '综述', done: ['已有工作'], gaps: ['边缘端缺口'], by: 'codex',
        papers: [], read: 5, fulltext: 2, found: 10,
      }),
      runAI: async () => ({ output: '', tail: '' }),
    });
    docs2.create('/tmp/exp-proj', 's1', 'survey', '边缘端模型压缩调研');
    await docs2.start('s1');
    const paused = docs2.get('s1');
    assert.equal(paused.status, 'waiting');
    assert.equal(paused.field.decisionCard?.reversible, true);
    assert.equal(paused.field.decisionCard?.recommended, 'go');
    assert.equal(paused.field.decisionCard?.options.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
