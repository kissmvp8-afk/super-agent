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

test('sanitizeLesson scrubs private paths, blocks secrets/noise, and keeps portability strict', () => {
  assert.equal(exp.sanitizeLesson('请继续完善。'), null);
  assert.equal(exp.sanitizeLesson('短'), null);
  assert.equal(exp.sanitizeLesson('设置密钥 sk-proj-1234567890abcdefghijklmnop 就能过认证'), null);

  const envLesson = exp.sanitizeLesson('运行 /Users/alice/work/train.py 时出现 CUDA out of memory，需要减小 batch_size');
  assert.ok(envLesson);
  assert.equal(envLesson.category, 'env');
  assert.equal(envLesson.portable, true);
  assert.doesNotMatch(envLesson.text, /\/Users\/alice/);
  assert.match(envLesson.text, /~\/work\/train\.py/);

  // Broad words like 超时 / 环境 / timeout must NOT auto-mark a lesson as portable across buildings
  const localTimeout = exp.sanitizeLesson('订单接口偶发超时，建议重试一次');
  assert.ok(localTimeout);
  assert.equal(localTimeout.portable, false);

  const paperLesson = exp.sanitizeLesson('论文 BibTeX 引用条目缺少 arXiv 年份和作者名');
  assert.equal(paperLesson.category, 'paper');
  assert.equal(paperLesson.portable, true);
});

test('extractFromModuleSteps keeps only problems that came back in two or more rounds, never one-off slips', () => {
  const banner = '自动体检未通过（已直接退回修改，未消耗检查 AI 额度）：\n';
  const mod = {
    name: '导出表格',
    steps: [
      { round: 1, outcome: 'changes', summary: banner + '脚本 export.js 有语法错误：Unexpected token }' },
      { round: 2, outcome: 'changes', summary: banner + '脚本 export.js 有语法错误：Unexpected token }' },
      { round: 2, outcome: 'changes', summary: banner + '自动测试（pytest）没有通过：AssertionError UTF-8 BOM missing' },
      { round: 3, outcome: 'changes', summary: banner + '自动测试（pytest）没有通过：AssertionError UTF-8 BOM missing' },
      { round: 3, outcome: 'changes', summary: banner + 'TypeScript 类型检查没有通过：ExportRow 缺少 currency 字段' },
      { round: 4, outcome: 'changes', summary: '金额列未保留两位小数' },
      { round: 5, outcome: 'changes', summary: '金额列未保留两位小数' },
      { round: 6, outcome: 'changes', summary: '导出文件名必须带当日日期前缀' },
      { round: 7, outcome: 'ok', summary: '全部通过' },
    ],
  };
  const lessons = exp.extractFromModuleSteps(mod);
  // Syntax typos are never lessons, even when repeated
  assert.ok(!lessons.some(l => /Unexpected token/.test(l.text)));
  // A preflight line seen once (type check) or a remark seen once is not a lesson
  assert.ok(!lessons.some(l => /ExportRow/.test(l.text)));
  assert.ok(!lessons.some(l => /日期前缀/.test(l.text)));
  // A preflight line seen in two rounds is kept, without the banner
  const preflightLesson = lessons.find(l => l.source === 'preflight-fixed');
  assert.ok(preflightLesson && /UTF-8 BOM/.test(preflightLesson.text));
  assert.doesNotMatch(preflightLesson.text, /已直接退回修改/);
  assert.ok(lessons.some(l => l.source === 'verified' && /两位小数/.test(l.text)));
  assert.equal(lessons.length, 2);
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

test('Memory merges semantic near-duplicates, keeps legacy & count=1 gotchas out of cross-building guild, and ranks by relevance', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-exp-mem-'));
  try {
    let clock = 1000;
    const file = path.join(dir, 'memory.json');
    // Seed a legacy gotcha without `portable` field: load() must keep it project-local (portable=false)
    fs.writeFileSync(file, JSON.stringify({
      items: [],
      gotchas: { '/proj/legacy': [{ text: '旧项目里 CUDA 显存不够', at: 500, source: 'verified' }] },
    }));
    const mem = new Memory(file, { now: () => (clock += 1000) });
    assert.equal(mem.listGotchas('/proj/legacy')[0].portable, false);
    assert.deepEqual(mem.portableGotchas('/proj/legacy'), []);

    // A single-count portable lesson is NOT shared across buildings yet
    assert.equal(mem.noteGotcha('/proj/a', '训练出现 CUDA out of memory 时需减小 batch_size 并启用梯度累积', 'research-recovery'), true);
    assert.equal(mem.portableGotchas('/proj/a').length, 0);

    // Once verified a second time (semantic near-duplicate merge -> count=2), it becomes eligible for cross-building guild
    assert.equal(mem.noteGotcha('/proj/a', '训练出现 CUDA out of memory 时需减小 batch_size 并开启梯度累积', 'research-recovery'), true);
    const listAfterMerge = mem.listGotchas('/proj/a');
    assert.equal(listAfterMerge.length, 1);
    assert.equal(listAfterMerge[0].count, 2);
    assert.equal(mem.portableGotchas('/proj/a').length, 1);

    // Relevance-ranked retrieval
    mem.noteGotcha('/proj/a', '导出 CSV 表格需要加 UTF-8 BOM 避免中文乱码', 'preflight-fixed');
    mem.noteGotcha('/proj/a', '论文 BibTeX 参考文献必须核对真实 DOI 编号', 'paper-review');
    mem.noteGotcha('/proj/a', { text: '按钮配色按老板要求固定深蓝色', category: 'user', portable: false, source: 'user-fixed' });

    const csvHits = mem.matchGotchas('/proj/a', '导出 CSV 报表乱码修复', { limit: 2, recordHit: true });
    assert.match(csvHits[0].text, /UTF-8 BOM/);
    assert.equal(csvHits[0].hits, 1);

    const paperHits = mem.matchGotchas('/proj/a', '核对论文参考文献与引用', { category: 'paper', limit: 2 });
    assert.match(paperHits[0].text, /BibTeX/);

    const reloaded = new Memory(file);
    const guild = collectGuildContext({
      currentFolder: '/proj/b',
      query: 'CUDA 显存溢出 batch_size 训练报错',
      projects: ['/proj/a', '/proj/b'],
      lessonsFor: f => reloaded.portableGotchas(f),
    });
    assert.match(guild, /CUDA out of memory/);
    assert.doesNotMatch(guild, /老板要求/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Documents loop distills resolved review feedback, injects into later drafts, and survives synchronous onExperience throws', async () => {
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
      onExperience: doc => { for (const lesson of exp.extractFromDocumentReview(doc)) mem.noteGotcha(doc.folder, lesson, lesson.source); },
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
    // Allow microtask onExperience to settle
    await new Promise(r => setImmediate(r));
    assert.equal(docs.get('w1').status, 'done');
    assert.ok(mem.listGotchas('/tmp/exp-proj').some(g => /实测延迟与显存开销/.test(g.text)));

    // Second writing floor automatically receives distilled lesson in draft prompt
    reviewCount = 2;
    docs.create('/tmp/exp-proj', 'w2', 'writing', '写一份量化加速与显存优化方案对比');
    await docs.start('w2');
    assert.match(seenDraftPrompts[seenDraftPrompts.length - 1], /本项目自动积累的已验证经验[\s\S]*实测延迟与显存开销/);

    // Synchronous throw inside onExperience must never abort or fail the document floor
    let rev2 = 0;
    const docsThrow = new Documents({
      dir: path.join(dir, 'docs-throw'),
      who: () => ({ maker: 'codex', checker: 'claude' }),
      relay: () => ({ candidates: [], allow: () => true }),
      context: () => '',
      manager: { context: () => '', deliver() {} },
      changed() {},
      publish: async () => {},
      onExperience: () => { throw new Error('EACCES: read-only vault'); },
      runAI: async (pid) => {
        if (pid === 'codex') {
          const out = '<<<DOCUMENT_JSON\n' + JSON.stringify({ title: 'T', document: 'D', sources: ['https://example.com'] }) + '\nDOCUMENT_JSON>>>';
          return { output: out, tail: out };
        }
        rev2 += 1;
        const out = '<<<DOCUMENT_JSON\n' + JSON.stringify({ pass: rev2 >= 2, note: rev2 >= 2 ? 'ok' : '补充实验细节和对比数据' }) + '\nDOCUMENT_JSON>>>';
        return { output: out, tail: out };
      },
    });
    docsThrow.create('/tmp/exp-proj', 'w3', 'writing', '测试同步异常隔离');
    await docsThrow.start('w3');
    await new Promise(r => setImmediate(r));
    assert.equal(docsThrow.get('w3').status, 'done');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a research win reads as words: the significance object and a plan object never show as [object Object]', () => {
  const exp = require('../src/experience');
  const round = { n: 3, title: '第 3 轮', passed: true, plan: { title: '加大并行环境', what: '8 个并行环境' },
    change: { summary: '8 个并行环境下每次更新' },
    significance: { tone: 'unsure', moreSeeds: 2, words: '主要指标看着比第 0 轮好，但……' } };
  const [win] = exp.extractFromResearchRound({ goal: 'CartPole' }, round);
  assert.equal(win.text, '有效实验策略：8 个并行环境下每次更新（实测达标）');
  const better = exp.extractFromResearchRound({}, { ...round, significance: { tone: 'better', words: 'x' } })[0];
  assert.match(better.text, /（比第 0 轮显著更好）$/);
  const noChange = exp.extractFromResearchRound({}, { ...round, change: null })[0];
  assert.equal(noChange.text, '有效实验策略：加大并行环境（实测达标）');
  assert.equal(exp.sanitizeLesson('有效实验策略：8 个并行环境下每次更新（[object Object]）').text, '有效实验策略：8 个并行环境下每次更新');
});

test('a lesson saved with an object pasted in is repaired when memory loads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-object-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'memory.json');
  fs.writeFileSync(file, JSON.stringify({ items: [], gotchas: { '/p': [{ text: '有效实验策略：8 个并行环境下每次更新（[object Object]）', at: 1 }] } }));
  const m = new Memory(file);
  assert.equal(m.listGotchas('/p')[0].text, '有效实验策略：8 个并行环境下每次更新');
});

test('任务只采纳有依据的避坑，类别、验证次数、环境和时间不能单独触发命中', () => {
  const lessons = [
    { text: '部署时先校验端口', category: 'env', count: 8 },
    { text: '图例放在页面下方', category: 'paper', count: 9 },
    { text: '论文格式需要再次确认', module: 'exporter', category: 'paper' },
  ];
  assert.deepEqual(exp.rankLessons(lessons, { query: '核对引文', category: 'paper' }), []);
  assert.deepEqual(exp.rankLessons(lessons, { query: '检查' }), []);
  assert.deepEqual(exp.rankLessons(lessons, { moduleName: 'exporter' }), [lessons[2]]);
  assert.equal(exp.rankLessons(lessons, { limit: 1 }).length, 1);
  const runs = ['第 42 轮测量温度', '第 42 轮保留速度', '第 17 轮保留速度'].map(text => ({ text }));
  const chosen = exp.rankLessons(runs, { query: '比较第 17 轮与第 42 轮', limit: 2 });
  assert.deepEqual(chosen, [runs[0], runs[2]]);
  assert.deepEqual(exp.rankLessons([{ text: '实验数据保留签名' }], { query: '检查制动实验的输入数据' }), []);
});

test('避坑按主题和篇幅动态选择，只有实际入选的经验累计使用次数', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dynamic-lessons-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mem = new Memory(path.join(dir, 'memory.json'));
  const keys = ['GPS', 'RadarSync', 'Lidar', 'Traction', 'PyTorch', 'BibTeX', 'SQLite'];
  for (const key of keys) mem.noteGotcha('/a', key + ' ' + key + '_check ' + key + '_local');
  const query = keys.join(' ');
  assert.equal(mem.matchGotchas('/a', query).length, keys.length);
  assert.equal(mem.matchGotchas('/a', query, { limit: 3 }).length, 3);
  assert.equal(mem.matchGotchas('/a', query, { chars: 0, recordHit: true }).length, 0);
  const picked = mem.matchGotchas('/a', query, { chars: 35, recordHit: true });
  assert.equal(picked.length, 1);
  assert.ok(picked[0].text.length <= 35);
  assert.deepEqual(mem.listGotchas('/a').filter(g => g.hits).map(g => g.text), [picked[0].text]);
  assert.equal(mem.matchGotchas('/a', '怎样修理手表', { recordHit: true }).length, 0);
  assert.equal(mem.listGotchas('/a').reduce((sum, g) => sum + g.hits, 0), 1);
});
