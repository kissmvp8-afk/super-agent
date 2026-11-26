'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ProjectStore,
  ProjectStoreError,
  enforceMemoryBounds,
  matchTopics,
  MAX_BRIEF_CHARS,
  MAX_MEMORY_LINES,
  MAX_MEMORY_BYTES,
  DEFAULT_REDLINES,
} = require('../src/project-store');
const coordinator = require('../src/coordinator');
const { Memory } = require('../src/memory');
const { Worker } = require('../src/worker');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sa-p1-'));
}

test('ProjectStore upgrades light project, sets default anti-hallucination redlines, and enforces 16K brief cap', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'projects-coord.json');
  const store = new ProjectStore(file);
  const folder = '/tmp/demo-app';

  assert.equal(store.get(folder).mode, 'simple');
  const up = store.upgrade(folder, { goal: '把支付接口 p95 压在 200ms 以内' });
  assert.equal(up.firstTime, true);
  assert.equal(up.state.mode, 'project');
  assert.equal(up.state.brief.goal, '把支付接口 p95 压在 200ms 以内');
  assert.equal(up.state.brief.redlines, DEFAULT_REDLINES);

  // Brief over 16,000 chars is rejected cleanly.
  assert.throws(() => store.setBrief(folder, {
    goal: '目标',
    verify: '运行测试',
    redlines: '不要瞎猜',
    extra: '字'.repeat(MAX_BRIEF_CHARS + 50),
  }), ProjectStoreError);

  const reloaded = new ProjectStore(file);
  assert.equal(reloaded.get(folder).brief.goal, '把支付接口 p95 压在 200ms 以内');
  const lines = reloaded.planningLines(folder);
  assert.ok(lines.some(l => l.includes('200ms')));
  assert.ok(reloaded.workerBrief(folder).includes('项目常驻简报'));

  fs.rmSync(dir, { recursive: true, force: true });
});

test('MEMORY.md enforces 200-line / 25 KB hard bound via automatic topic archiving and on-demand topic matching', () => {
  const lines240 = Array.from({ length: 240 }, (_, i) => `- 决策 ${i + 1}：关于支付模块缓存与退款策略的第 ${i + 1} 条记录`).join('\n');
  const res = enforceMemoryBounds(lines240, []);
  assert.equal(res.compacted, true);
  assert.ok(res.archivedTopic);
  assert.ok(res.index.split('\n').length <= MAX_MEMORY_LINES);
  assert.ok(Buffer.byteLength(res.index, 'utf8') <= MAX_MEMORY_BYTES);
  assert.match(res.index.split('\n')[0], /\[归档主题:t-[0-9a-f]+\]/);

  // Byte-bound compaction even with fewer than 200 lines.
  const hugeLines = Array.from({ length: 40 }, (_, i) => `- 段落${i}：` + 'A'.repeat(900)).join('\n');
  const resBytes = enforceMemoryBounds(hugeLines, []);
  assert.equal(resBytes.compacted, true);
  assert.ok(Buffer.byteLength(resBytes.index, 'utf8') <= MAX_MEMORY_BYTES);

  // On-demand topic matching pulls only matching archived topics.
  const matched = matchTopics([
    { id: 't-1', title: '支付退款策略', content: '所有退款必须做幂等校验', updatedAt: 10 },
    { id: 't-2', title: '暗色主题配色', content: '主色用靛蓝', updatedAt: 20 },
  ], '请帮我检查退款接口的幂等性');
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 't-1');
});

test('ProjectStore rolling coordinator context compresses overflow messages into rollingSummary and deduplicates worker reports', () => {
  const dir = tmpDir();
  const store = new ProjectStore(path.join(dir, 'projects-coord.json'));
  const folder = '/tmp/rolling-proj';
  for (let i = 0; i < 70; i++) {
    store.appendMessage(folder, { role: i % 2 === 0 ? 'user' : 'coordinator', text: '消息编号 ' + i });
  }
  const st = store.get(folder);
  assert.equal(st.messages.length, 60);
  assert.ok(st.rollingSummary.includes('消息编号 0'));

  const r1 = store.appendMessage(folder, { role: 'report', text: '模块做好了', dedupeKey: 'fin:req-1' });
  const r2 = store.appendMessage(folder, { role: 'report', text: '模块做好了', dedupeKey: 'fin:req-1' });
  assert.ok(r1);
  assert.equal(r2, null);

  const ctx = store.buildRollingContext(folder, { query: '测试', rules: ['函数保持简短'], projectFiles: ['index.html', 'app.js'] });
  assert.ok(ctx.includes('更早对话的滚动摘要'));
  assert.ok(ctx.includes('函数保持简短'));
  assert.ok(ctx.includes('index.html'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('coordinator.parseTuning parses natural-language concurrency, notification, propose-first, memory, and team rules', () => {
  const t1 = coordinator.parseTuning('以后最多同时跑 2 个模块，只在卡住或完工时叫我，先给我看建议再开工');
  assert.equal(t1.patch.maxParallel, 2);
  assert.equal(t1.patch.notifyMode, 'action_only');
  assert.equal(t1.patch.proposeFirst, true);
  assert.equal(t1.pureCommand, true);

  const t2 = coordinator.parseTuning('取消并发限制，完全静音');
  assert.equal(t2.patch.maxParallel, null);
  assert.equal(t2.patch.notifyMode, 'quiet');
  assert.equal(t2.pureCommand, true);

  const t3 = coordinator.parseTuning('记住：所有金额统一按分存整数');
  assert.deepEqual(t3.memoryDecisions, ['所有金额统一按分存整数']);
  assert.equal(t3.pureCommand, true);

  const t4 = coordinator.parseTuning('团队规矩：每次改动都要带单元测试');
  assert.deepEqual(t4.rules, ['每次改动都要带单元测试']);
  assert.equal(t4.pureCommand, true);

  // Mixed message with an actual task should NOT be treated as pure tuning command.
  const t5 = coordinator.parseTuning('最多同时跑 2 个，帮我修复登录页按钮点击无反应的问题');
  assert.equal(t5.patch.maxParallel, 2);
  assert.equal(t5.pureCommand, false);

  // A task that happens to read like a setting is not a setting (the coordinator only applies pure commands).
  const t6 = coordinator.parseTuning('做个商品页面，最多同时做 3 个按钮');
  assert.equal(t6.pureCommand, false);
});

test('coordinator.buildOverview classifies requests by human attention priority and auto-archives applied items after 7 days', () => {
  const now = Date.now();
  const tenDaysAgo = Math.floor((now - 10 * 86400 * 1000) / 1000);
  const oneHourAgo = Math.floor((now - 3600 * 1000) / 1000);

  const requests = [
    { id: 'r-accept', text: '需要人验收的需求', work: { done: 1, total: 2, finished: false, applied: false } },
    { id: 'r-review', text: '做完待放进项目', work: { done: 2, total: 2, finished: true, applied: false } },
    { id: 'r-work', text: '正在后台跑', work: { done: 0, total: 2, finished: false, applied: false } },
    { id: 'r-done-new', text: '刚完成的', work: { done: 1, total: 1, finished: true, applied: true, applied_at: oneHourAgo } },
    { id: 'r-done-old', text: '十天前完成的', work: { done: 1, total: 1, finished: true, applied: true, applied_at: tenDaysAgo } },
  ];
  const ov = coordinator.buildOverview(requests, {
    workByRequest: { 'r-accept': { done: 1, total: 2, finished: false, applied: false, modules: [{ state: 'accepting' }] } },
    runningSet: new Set(['r-work']),
    now,
  });

  assert.equal(ov.buckets.waiting.length, 1);
  assert.equal(ov.buckets.waiting[0].id, 'r-accept');
  assert.equal(ov.buckets.review.length, 1);
  assert.equal(ov.buckets.review[0].id, 'r-review');
  assert.equal(ov.buckets.working.length, 1);
  assert.equal(ov.buckets.working[0].id, 'r-work');
  assert.equal(ov.buckets.done.length, 1);
  assert.equal(ov.buckets.done[0].id, 'r-done-new');
  assert.equal(ov.buckets.archived.length, 1);
  assert.equal(ov.buckets.archived[0].id, 'r-done-old');
  assert.equal(ov.attentionCount, 2);
});

test('coordinator.shouldNotify respects focus and calm notifyMode, and pickCoordinatorJob decouples fast model', () => {
  assert.equal(coordinator.shouldNotify({ eventKind: 'wait_person', notifyMode: 'action_only', windowFocused: true }), false);
  assert.equal(coordinator.shouldNotify({ eventKind: 'wait_person', notifyMode: 'action_only', windowFocused: false }), true);
  assert.equal(coordinator.shouldNotify({ eventKind: 'progress', notifyMode: 'action_only', windowFocused: false }), false);
  assert.equal(coordinator.shouldNotify({ eventKind: 'wait_person', notifyMode: 'quiet', windowFocused: false }), false);
  assert.equal(coordinator.shouldNotify({ eventKind: 'progress', notifyMode: 'all', windowFocused: false }), true);

  const avail = [
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'deepseek', models: [{ model: 'deepseek/deepseek-v4-flash' }, { model: 'deepseek/deepseek-v4-pro' }] },
  ];
  const fastJob = coordinator.pickCoordinatorJob(avail, { provider: null, model: null, level: 'fast' }, 'claude');
  assert.equal(fastJob.provider, 'claude');
  assert.equal(fastJob.model, 'sonnet');
  const hardJob = coordinator.pickCoordinatorJob(avail, { provider: 'deepseek', model: null, level: 'hard' }, 'claude');
  assert.equal(hardJob.provider, 'deepseek');
  assert.equal(hardJob.model, 'deepseek/deepseek-v4-pro');
});

test('the coordinator defaults to Gemini 4 Hydrogen High, keeps a chosen AI, and stands in with a reason when Gemini cannot', () => {
  const avail = [
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'antigravity', models: [{ model: 'gemini-4-neon-high' }] },
  ];
  const job = coordinator.pickCoordinatorJob(avail, null, 'claude');
  assert.deepEqual([job.provider, job.model, job.switched], ['antigravity', 'gemini-4-hydrogen-high', undefined]);
  const chosen = coordinator.pickCoordinatorJob(avail, { provider: 'claude', model: null, level: 'fast' }, 'claude');
  assert.equal(chosen.provider, 'claude');
  const held = coordinator.pickCoordinatorJob(avail, null, 'claude', { held: ['antigravity'] });
  assert.equal(held.provider, 'claude');
  assert.match(held.switched, /额度/);
  const missing = coordinator.pickCoordinatorJob([avail[0]], null, 'claude');
  assert.equal(missing.provider, 'claude');
  assert.match(missing.switched, /没连上/);
});

test('the project list summary supplies progress and prioritizes modules needing attention even while others run', () => {
  const work = { done: 1, total: 3, applied: false, finished: false };
  const requests = [
    { id: 'partly-done', work, attention: { accepting: 0, failed: 0 } },
    { id: 'needs-person', work, attention: { accepting: 1, failed: 1 } },
  ];
  const { buckets } = coordinator.buildOverview(requests, { runningSet: new Set(requests.map(r => r.id)) });
  assert.equal(buckets.working[0].badge, '后台推进中 · 1/3 个模块');
  assert.equal(buckets.waiting[0].waitingCount, 2);
  assert.equal(buckets.waiting[0].badge, '1 个等你验收，1 个卡住需看');
});

test('only a whole project-status question gets a local progress answer', () => {
  const overview = coordinator.buildOverview([{ id: 'r', text: '记账工具' }]);
  for (const text of ['请问目前项目的进度怎么样？', '请帮我看看项目现在的进度', '查一下状态', '现在怎么样', '现在有哪些任务在等我拍板？', '还有什么没做', '做完了吗', '卡在哪']) {
    assert.equal(coordinator.statusQueryScope(text), 'project', text);
    const reply = coordinator.heuristicTriage({ text, overview });
    assert.equal(reply.action, 'answer');
    assert.match(reply.reply, /记账工具/);
  }
  for (const text of ['给订单页加一个状态筛选', '修复导出进度条卡在 99% 的问题', '进度怎么样？顺便把按钮改大']) {
    assert.equal(coordinator.statusQueryScope(text), null, text);
    assert.equal(coordinator.heuristicTriage({ text, overview }).requestText, text);
    assert.equal(coordinator.heuristicTriage({ text, overview, proposeFirst: true }).action, 'propose');
  }
  const scoped = '导出任务的进度如何？';
  assert.equal(coordinator.statusQueryScope(scoped), 'specific');
  assert.equal(coordinator.statusQueryScope('请查一下导出任务的状态'), 'specific');
  const offline = coordinator.heuristicTriage({ text: scoped, overview });
  assert.equal(offline.action, 'answer');
  assert.match(offline.reply, /项目整体进度/);
});

test('coordinator.parseCoordinatorOutput parses 3-way routing JSON and heuristicTriage splits multi-line tasks', () => {
  const raw = '分析中...\n<<<COORD_JSON\n' + JSON.stringify({
    action: 'propose',
    reply: '我把你的想法拆成两条建议任务：',
    target_request_id: null,
    instruction: null,
    request_text: null,
    mode: 'plan',
    suggestions: [
      { title: '修导出乱码', text: '修复 CSV 导出中文乱码问题', mode: 'fast', reason: '小问题走快车道' },
      { title: '增加月度折线图', text: '新增按月消费趋势折线图页面', mode: 'plan', reason: '新页面走完整规划' },
    ],
    memory_note: '导出统一使用 UTF-8 BOM',
  }) + '\nCOORD_JSON>>>\n';
  const parsed = coordinator.parseCoordinatorOutput(raw);
  assert.equal(parsed.action, 'propose');
  assert.equal(parsed.suggestions.length, 2);
  assert.equal(parsed.memoryNote, '导出统一使用 UTF-8 BOM');

  const multi = coordinator.heuristicTriage({ text: '1. 把按钮改成圆角\n2. 给统计页加按周筛选', overview: null, proposeFirst: false });
  assert.equal(multi.action, 'propose');
  assert.equal(multi.suggestions.length, 2);
});

test('Memory.forPlanning prioritizes standing project brief lines within MAX limit', () => {
  const dir = tmpDir();
  const mem = new Memory(path.join(dir, 'memory.json'));
  mem.noteRequest('做一个深色界面、极简风格的网页');
  const lines = mem.forPlanning('/tmp/p', ['项目目标：保持页面秒开', '项目红线：缺密钥直接报错']);
  assert.equal(lines[0], '项目目标：保持页面秒开');
  assert.equal(lines[1], '项目红线：缺密钥直接报错');
  assert.ok(lines.some(l => l.includes('深色界面')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Worker enforces maxParallelFor concurrency limit and injects standing briefFor into write prompt', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  const workRoot = path.join(dir, 'work');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');

  let activeRuns = 0;
  let maxConcurrent = 0;
  let seenPrompts = [];
  let nextIdx = 0;
  const steps = [
    { action: 'write', step: 1, module: 0, name: '模块A', round: 1, provider: 'claude', model: 'sonnet', prompt: '做模块A', reuse: [] },
    { action: 'write', step: 2, module: 1, name: '模块B', round: 1, provider: 'claude', model: 'sonnet', prompt: '做模块B', reuse: [] },
    { action: 'finished' },
  ];

  const worker = new Worker({
    workRoot,
    secretOf: () => null,
    maxParallelFor: () => 1,
    briefFor: () => '\n\n项目常驻简报：禁止自己 mock 接口',
    call: async (method) => {
      if (method === 'work.abandon') return { abandoned: 0 };
      if (method === 'work.next') return steps[Math.min(nextIdx++, steps.length - 1)];
      if (method === 'work.finish') return { outcome: 'ok' };
      return {};
    },
    run: async (_provider, prompt, opts) => {
      activeRuns += 1;
      maxConcurrent = Math.max(maxConcurrent, activeRuns);
      seenPrompts.push(prompt);
      fs.writeFileSync(path.join(opts.cwd, 'out-' + activeRuns + '.txt'), 'ok');
      await new Promise(r => setTimeout(r, 40));
      activeRuns -= 1;
      return { output: 'done', tail: 'done' };
    },
  });

  await worker.begin(project, 'req-par-1');
  assert.equal(maxConcurrent, 1, 'maxParallelFor=1 must serialize module writes');
  assert.equal(seenPrompts.length, 2);
  assert.ok(seenPrompts.every(p => p.includes('禁止自己 mock 接口')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Worker: the concurrency cap counts every request of the same project', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');
  let activeRuns = 0;
  let maxConcurrent = 0;
  const queues = {
    r1: [{ action: 'write', step: 1, module: 0, name: 'A', round: 1, provider: 'claude', model: 'sonnet', prompt: 'A', reuse: [] }, { action: 'finished' }],
    r2: [{ action: 'write', step: 1, module: 0, name: 'B', round: 1, provider: 'codex', model: null, prompt: 'B', reuse: [] }, { action: 'finished' }],
  };
  const worker = new Worker({
    workRoot: path.join(dir, 'work'),
    secretOf: () => null,
    maxParallelFor: () => 1,
    call: async (method, params) => {
      if (method === 'work.abandon') return { abandoned: 0 };
      if (method === 'work.next') { const q = queues[params.request]; return q.length > 1 ? q.shift() : q[0]; }
      if (method === 'work.finish') return { outcome: 'ok' };
      return {};
    },
    run: async (_provider, _prompt, opts) => {
      activeRuns += 1;
      maxConcurrent = Math.max(maxConcurrent, activeRuns);
      fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'ok');
      await new Promise(r => setTimeout(r, 40));
      activeRuns -= 1;
      return { output: 'done', tail: 'done' };
    },
  });
  await Promise.all([worker.begin(project, 'r1'), worker.begin(project, 'r2')]);
  assert.equal(maxConcurrent, 1, 'two requests of one project with a cap of 1 never run two steps at once');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the one input box writes a plain new request down without asking a model', () => {
  const c = require('../src/coordinator');
  assert.equal(c.plainNewRequest('给订单页加一个状态筛选', { openCount: 3 }), true);   // "状态" here is a feature, not a question
  assert.equal(c.plainNewRequest('做一个登录页'), true);
  assert.equal(c.plainNewRequest('现在进度怎么样'), false);
  assert.equal(c.plainNewRequest('能不能加个导出？'), false);
  assert.equal(c.plainNewRequest('- 加导出\n- 加筛选'), false);
  assert.equal(c.plainNewRequest('刚才那个按钮再改一下颜色', { openCount: 1 }), false);
  assert.equal(c.plainNewRequest('最多同时跑 2 个模块'), false);
});
