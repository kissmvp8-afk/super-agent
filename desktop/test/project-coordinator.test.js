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
    { id: 'deepseek', models: [{ model: 'deepseek/deepseek-flash' }, { model: 'deepseek/deepseek-v4-pro' }] },
  ];
  const fastJob = coordinator.pickCoordinatorJob(avail, { provider: null, model: null, level: 'fast' }, 'claude');
  assert.equal(fastJob.provider, 'claude');
  assert.equal(fastJob.model, 'sonnet');
  const hardJob = coordinator.pickCoordinatorJob(avail, { provider: 'deepseek', model: null, level: 'hard' }, 'claude');
  assert.equal(hardJob.provider, 'deepseek');
  assert.equal(hardJob.model, 'deepseek/deepseek-flash');   // DeepSeek: V4.1 Flash only, at every level
});

test('the coordinator defaults to Gemini 4 Hydrogen (Low for routine turns), keeps a chosen AI, and stands in with a reason when Gemini cannot', () => {
  const avail = [
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'antigravity', models: [{ model: 'gemini-4-neon-high' }] },
  ];
  const job = coordinator.pickCoordinatorJob(avail, null, 'claude');
  assert.deepEqual([job.provider, job.model, job.switched], ['antigravity', 'gemini-4-hydrogen-low', undefined]);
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
      if (method === 'work.interrupted') return { steps: [] };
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
      if (method === 'work.interrupted') return { steps: [] };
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

for (const limit of ['project', 'provider']) {
  test('Worker reserves the ' + limit + ' limit while the first ledger reply is in flight', async () => {
    const firstRead = Promise.withResolvers(), deliver = Promise.withResolvers();
    const started = Promise.withResolvers(), finish = Promise.withResolvers();
    const claims = [], assigned = new Set();
    const worker = new Worker({
      maxParallelFor: () => limit === 'project' ? 1 : null,
      held: () => limit === 'provider' ? ['codex'] : [],
      call: async (method, {request, skip}) => {
        if (method === 'work.interrupted') return {steps:[]};
        if (method !== 'work.next') return {};
        claims.push({request, skip});
        if (request === 'unrelated' || assigned.has(request)) return {action:'finished'};
        if (request === 'first') { firstRead.resolve(); await deliver.promise; }
        if (skip.includes('codex')) return {action:'busy'};
        assigned.add(request);
        return {action:'write', step:1, module:0, provider:'codex', name:request};
      },
    });
    worker.workspace = () => ({create:async () => {}});
    worker.perform = async (_, active) => {
      if (active.request === 'first') { started.resolve(); await finish.promise; }
    };
    const a = worker.begin('lab', 'first');
    await firstRead.promise;
    const b = worker.begin(limit === 'project' ? 'lab' : 'another', 'second');
    if (limit === 'project') await worker.begin('elsewhere', 'unrelated');
    await new Promise(setImmediate);
    const askedEarly = claims.some(c => c.request === 'second');
    deliver.resolve();
    await started.promise;
    await new Promise(setImmediate);
    const wroteEarly = assigned.has('second');
    finish.resolve();
    await Promise.all([a, b]);
    assert.equal(askedEarly, false);
    assert.equal(wroteEarly, false);
    assert.ok(assigned.has('second'));
  });
}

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

test('request routing uses open titles first, then one bounded call to the selected coordinator', async () => {
  const open = [{ id: 'invoice', text: '按月导出发票' }, { id: 'map', text: '绘制机场地图' }];
  let calls = 0, answer;
  const model = async prompt => {
    calls++;
    assert.ok(prompt.length < 3500);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const route = (text, items = open) => coordinator.routeRequest(text, items, [], model);
  assert.deepEqual(await route('一句需求', []), { choice: 'new' });
  assert.deepEqual(await route('#invoice 再加日期'), { choice: 'add', request: 'invoice', by: 'named' });
  assert.deepEqual(await route('请在「按月导出发票」里加日期'), { choice: 'add', request: 'invoice', by: 'quoted' });
  // only a follow-up word: main.js checks it against that request's scope before adding it (一条需求只做一件事)
  assert.deepEqual(await route('接着改一下'), { choice: 'add', request: 'map', by: 'followup' });
  assert.deepEqual(await route('另外做个停车计时器'), { choice: 'new' });
  assert.equal(calls, 0);
  for (const result of ['new', 'add:invoice', 'unsure', 'add:not-open', new Error('预算已到上限')]) {
    answer = result;
    const before = calls;
    const decision = await route('导出的数据也带上颜色');
    assert.equal(calls, before + 1);
    if (result === 'new') assert.equal(decision.choice, 'new');
    else if (result === 'add:invoice') assert.deepEqual(decision, { choice: 'add', request: 'invoice', by: 'ai' });
    else assert.deepEqual(decision, { choice: 'ask', request: 'invoice', title: '按月导出发票' });
  }
  assert.equal(coordinator.routeCandidate('现在进度怎么样', {pureCommand:false}, 2), false);
  assert.equal(coordinator.routeCandidate('- 一个操作\n- 二个操作', {pureCommand:false}, 2), false);
});

test('route questions keep the original message across reports and restart; a supplement outlives the chat window', () => {
  const folder = tmpDir(), file = path.join(folder, 'projects.json');
  let store = new ProjectStore(file);
  const user = store.appendMessage(folder, {role:'user', text:'打印时显示课程名称'});
  const routeAsk = {message:user.id, request:'invoice', title:'导出课程表'};
  store.appendMessage(folder, {role:'coordinator', kind:'route-ask', text:'补进课程表吗？', routeAsk});
  for (let i = 0; i < 65; i++) store.appendMessage(folder, {role:'report', text:'第' + i + '个模块好了'});
  store = new ProjectStore(file);
  assert.deepEqual(store.routeQuestion(folder, user.id).routeAsk, routeAsk);
  assert.equal(store.get(folder).messages.find(m => m.id === user.id).text, user.text);
  store.attachSupplement(folder, 'invoice', user);
  store.attachSupplement(folder, 'invoice', user);
  const again = new ProjectStore(file);
  assert.equal(again.routeQuestion(folder, user.id).routeAnswered, 'add');
  assert.equal(again.supplementContext(folder, 'invoice').split(user.text).length, 2);
  assert.equal(again.supplementContext(folder, 'other'), '');
  assert.equal(again.supplementContext('another project', 'invoice'), '');
  const next = again.appendMessage(folder, {role:'user', text:'要能筛选'});
  again.appendMessage(folder, {role:'coordinator', kind:'route-ask', text:'加在哪里？', routeAsk:{...routeAsk,message:next.id}});
  again.skipRouteQuestions(folder);
  for (let i = 0; i < 65; i++) again.appendMessage(folder, {role:'report', text:'新进展 ' + i});
  const compacted = new ProjectStore(file);
  assert.ok(!compacted.get(folder).messages.some(m => m.routeAsk));
  assert.equal(compacted.routeQuestion(folder, next.id).routeAnswered, 'skipped');
  assert.equal(compacted.routeQuestion(folder, user.id).routeAnswered, 'add');
  assert.equal(compacted.routeQuestion(folder, 'never-asked'), null);
  assert.equal(compacted.routeQuestion('other project', user.id), null);
});

test('a question or a bare 继续 is never added to an open request as a supplement (2026-12-01: 「再继续吗」 three times)', async () => {
  const none = { pureCommand: false };
  for (const t of ['再继续吗', '在继续吗', '还在跑吗？', '为什么没动', '怎么回事', '继续', '再继续', '好的继续吧']) {
    assert.equal(coordinator.routeCandidate(t, none, 3), false, t);
    assert.equal(coordinator.plainNewRequest(t, { tuning: none, openCount: 0 }), false, t);
  }
  for (const t of ['继续把按钮改成红色', '刚才那个按钮再改大一点', '把标题改成蓝色']) assert.equal(coordinator.routeCandidate(t, none, 3), true, t);
  // With no AI it is answered from what can be read, not written down as a new task.
  const overview = { buckets: { waiting: [], review: [], working: [{ text: '比较实现「先调研文献」' }], done: [], archived: [] } };
  const d = coordinator.heuristicTriage({ text: '再继续吗', overview, proposeFirst: false });
  assert.equal(d.action, 'answer');
  assert.match(d.reply, /连不上 AI/);
  assert.match(d.reply, /1 件还在后台做着/);
});

test('a request title quoted in 「」 is cut with … and its own brackets still pair up', () => {
  const t = coordinator.quoteTitle('比较实现「先调研文献，再在我电脑上用 CPU 跑实验，每组至少三个种子」并写报告');
  assert.equal(t, '比较实现“先调研文献，再在我电脑上用 CPU 跑实验，每组至…”');
  assert.ok(!/[「」]/.test(t));
  assert.equal(coordinator.quoteTitle('短标题\n第二行'), '短标题');
});

test('「放到 GitHub 上」 in a few words is the GitHub ask; a task that mentions GitHub is not', () => {
  const { githubAsk } = require('../src/coordinator');
  for (const t of ['放到 GitHub 上', '把这个项目放到GitHub上吧', '帮我传到 github', '建个 GitHub 仓库', '备份到github']) assert.equal(githubAsk(t), true, t);
  for (const t of ['加一个能从 GitHub 登录的按钮', 'GitHub 上的改动合并了吗', '做一个记账小工具']) assert.equal(githubAsk(t), false, t);
});

test('总管两档模型路由：常规对话走 fast 快答，纠错/方案权衡/跨楼层/带图自动升级到好模型', () => {
  // Fast Q&A turns
  for (const t of ['写论文用的', '把标题改成蓝色', '现在进度怎么样', '先不做多模态']) {
    assert.equal(coordinator.classifyCoordinatorTurn(t, { turns: 1 }).tier, 'fast', t);
  }
  // Deep escalation turns
  assert.equal(coordinator.classifyCoordinatorTurn('不是怎么算成功', { turns: 2 }).tier, 'deep');
  assert.equal(coordinator.classifyCoordinatorTurn('你理解错了，别把数据集当成目标', { turns: 1 }).tier, 'deep');
  assert.equal(coordinator.classifyCoordinatorTurn('帮我对比一下 YOLO 和 RT-DETR 的方案利弊和实验设计', { turns: 0 }).tier, 'deep');
  assert.equal(coordinator.classifyCoordinatorTurn('先调研已有文献再跑模型训练实验最后写成论文', { turns: 0 }).tier, 'deep');
  const img = coordinator.classifyCoordinatorTurn('看看这个报错', { hasImages: true });
  assert.deepEqual([img.tier, img.vision], ['deep', true]);

  const pool = [
    { id: 'deepseek', models: [{ model: 'deepseek/deepseek-flash' }] },
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'antigravity', models: [{ model: 'gemini-4-neon-high' }] },
  ];
  // fast + preferFast: Gemini Hydrogen first; if Gemini is held, Claude (light) before DeepSeek Flash (2026-12-12: warmer models first)
  const fast1 = coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'fast', preferFast: true });
  assert.deepEqual([fast1.provider, fast1.model], ['antigravity', coordinator.COORDINATOR_DEFAULT.model]);
  const fast2 = coordinator.pickCoordinatorJob(pool, null, 'claude', { held: ['antigravity'], tier: 'fast', preferFast: true });
  assert.deepEqual([fast2.provider, fast2.model], ['claude', 'haiku']);
  const fast2b = coordinator.pickCoordinatorJob(pool, null, 'claude', { held: ['antigravity', 'claude'], tier: 'fast', preferFast: true });
  assert.deepEqual([fast2b.provider, fast2b.model], ['deepseek', 'deepseek/deepseek-flash']);
  const fast3 = coordinator.pickCoordinatorJob([pool[1]], null, 'claude', { tier: 'fast', preferFast: true });
  assert.deepEqual([fast3.provider, fast3.model], ['claude', 'haiku']);

  // deep: skips Flash-only DeepSeek and escalates along the planning order: Gemini 4 Neon first since 2026-12-19, Claude Sonnet next
  const deep = coordinator.pickCoordinatorJob(pool, null, 'deepseek', { tier: 'deep' });
  assert.deepEqual([deep.provider, deep.model, deep.tier], ['antigravity', 'gemini-4-neon-high', 'deep']);
  const deep2 = coordinator.pickCoordinatorJob(pool, null, 'deepseek', { held: ['antigravity'], tier: 'deep' });
  assert.deepEqual([deep2.provider, deep2.model, deep2.tier], ['claude', 'sonnet', 'deep']);

  // vision: skips non-vision DeepSeek even if preferred
  const vis = coordinator.pickCoordinatorJob([pool[0], pool[1]], { provider: 'deepseek' }, 'deepseek', { tier: 'deep', vision: true });
  assert.equal(vis.provider, 'claude');
});

test('项目总管松绑：观点/背景线索不走无回复直建捷径；礼貌请求句不被一刀切否决成纯提问', () => {
  const open = [{ id: 'r1', text: '跑通 YOLO 基线' }];
  // Opinions / clues / discussions must go to the 4-way coordinator AI instead of blind ticket creation
  for (const t of ['我觉得现在准确率还不够', 'ieee sensor是数据集来源', '先聊聊这个方案的思路', '貌似网上有开源数据集']) {
    assert.equal(coordinator.explicitTaskRoute(t, open), false, t);
  }
  // Explicit action directives and #id / quoted titles still keep fast routing
  for (const t of ['#r1 再加一个导出', '把标题改成蓝色', '给订单页加一个状态筛选', '请在「跑通 YOLO 基线」里加上评估']) {
    assert.equal(coordinator.explicitTaskRoute(t, open), true, t);
  }
  // Polite requests phrased as questions are actionable; pure status questions remain blocked
  for (const t of ['能不能帮我把按钮改成蓝色？', '可以加一个导出按钮吗？', '麻烦帮我修一下登录报错？']) {
    assert.equal(coordinator.isPoliteRequest(t), true, t);
  }
  for (const t of ['再继续吗', '还在跑吗？', '为什么没动', '怎么回事', '现在进度怎么样？']) {
    assert.equal(coordinator.isPoliteRequest(t), false, t);
  }
});


test('总管路由补丁：明说的新需求仍走直建，推迟/搁置不建单，问进度的礼貌句不算请求，「对不对」不算纠错', () => {
  for (const t of ['另外采集附近气温', '我想要一个暗色模式', '订单列表按时间倒序']) {
    assert.equal(coordinator.explicitTaskRoute(t, []), true, t);
  }
  for (const t of ['先不做多模态', '改天再说', '这个先放一放', '暂时不加导出了', '算了不做了']) {
    assert.equal(coordinator.explicitTaskRoute(t, []), false, t);
  }
  for (const t of ['请问改好了吗？', '能跑了吗？', '帮我查查进度？', '请问做完了吗', '可以查一下现在怎么样了吗？']) {
    assert.equal(coordinator.isPoliteRequest(t), false, t);
  }
  for (const t of ['这样对不对', '你说的不对称性那段挺好']) {
    assert.equal(coordinator.classifyCoordinatorTurn(t, { turns: 3 }).tier, 'fast', t);
  }
  assert.equal(coordinator.classifyCoordinatorTurn('不对，我要的是按月汇总', { turns: 3 }).tier, 'deep');
  // the AI the person picked keeps its usual model on the fast tier
  const pool = [{ id: 'claude', models: [{ model: 'sonnet' }, { model: 'haiku' }] }];
  const mine = coordinator.pickCoordinatorJob(pool, { provider: 'claude' }, null, { tier: 'fast', preferFast: true });
  assert.equal(mine.model, 'sonnet');
});

test('闲聊谈心走更有人味的模型：Claude Sonnet 4.6 优先，没有就 Gemini Neon；干活的话不变；模型被拒后不再用', () => {
  for (const t of ['今天被导师骂了，啥也不想干', '哈哈哈笑死我了', '你会讲笑话吗', '最近好累，感觉做啥都没意思', '晚安啦', '周末去哪玩好呢']) {
    assert.equal(coordinator.classifyCoordinatorTurn(t, { turns: 2 }).tier, 'chat', t);
  }
  for (const t of ['现在进度怎么样', '帮我把按钮改成蓝色', '哈哈这个 bug 终于修好了，帮我合并一下', '好累，登录页改好了吗', '把标题改成蓝色', '先不做多模态']) {
    assert.notEqual(coordinator.classifyCoordinatorTurn(t, { turns: 2 }).tier, 'chat', t);
  }
  assert.equal(coordinator.classifyCoordinatorTurn('好烦啊'.repeat(30), { turns: 2 }).tier, 'fast');   // a long outpouring is not a chat turn by words alone

  const pool = [
    { id: 'deepseek', models: [{ model: 'deepseek/deepseek-flash' }] },
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'antigravity', models: [{ model: 'gemini-4-neon-high' }] },
  ];
  // a day before Sonnet 4.6 leaves Claude Code (2026-12-17), so the test does not change with the calendar
  const before = Date.parse('2026-12-14T00:00:00Z');
  const chat = coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'chat', preferFast: true, now: before });
  assert.deepEqual([chat.provider, chat.model, chat.tier, chat.label], ['claude', 'claude-sonnet-4-6', 'chat', 'Claude Sonnet 4.6']);
  // Claude resting or out of quota: Gemini Neon
  const noClaude = coordinator.pickCoordinatorJob(pool, null, 'claude', { held: ['claude'], tier: 'chat', preferFast: true });
  assert.deepEqual([noClaude.provider, noClaude.model], ['antigravity', 'gemini-4-neon-high']);
  // neither connected: answered like a routine turn, with the fast ranking
  const neither = coordinator.pickCoordinatorJob([pool[0]], null, 'claude', { tier: 'chat', preferFast: true });
  assert.deepEqual([neither.provider, neither.model, neither.tier], ['deepseek', 'deepseek/deepseek-flash', 'fast']);
  // the AI the person picked for this project keeps answering, chat or not
  const mine = coordinator.pickCoordinatorJob(pool, { provider: 'deepseek' }, 'claude', { tier: 'chat', preferFast: true });
  assert.equal(mine.provider, 'deepseek');
  assert.equal(coordinator.chatLabel('gemini-4-neon-high'), 'Gemini 4 Neon High');
  assert.equal(coordinator.chatLabel('sonnet'), null);

  // an ordinary failure (quota, timeout) does not retire the model; Claude saying it does not know the model does
  assert.equal(coordinator.noteRefusal(chat, new Error('usage limit reached')), false);
  assert.equal(coordinator.noteRefusal(null, new Error('not_found_error')), false);
  assert.equal(coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'chat', now: before }).model, 'claude-sonnet-4-6');
  assert.equal(coordinator.noteRefusal(chat, Object.assign(new Error('Claude Code 出错'),
    { detail: "There's an issue with the selected model (claude-sonnet-4-6). It may not exist or you may not have access to it." })), true);
  // Sonnet 4.6 turned down (Claude Code drops it 2026-12-17): Gemini 4 Neon answers chatting turns (cheaper than Opus, the user)
  const after = coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'chat', preferFast: true, now: before });
  assert.deepEqual([after.provider, after.model, after.effort, after.label], ['antigravity', 'gemini-4-neon-high', undefined, 'Gemini 4 Neon High']);
  // Neon turned down as well (no paid Google plan): Claude Sonnet 5.5 at Low; Opus never answers a chatting turn
  assert.equal(coordinator.noteRefusal(after, new Error('not_found_error: model: gemini-4-neon-high')), true);
  const third = coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'chat', preferFast: true, now: before });
  assert.deepEqual([third.provider, third.model, third.effort, third.label], ['claude', 'claude-sonnet-5-5', 'low', 'Claude Sonnet 5.5']);
  assert.equal(coordinator.chatLabel('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.ok(!coordinator.CHAT_MODELS.some(m => /opus/.test(m.model)));
  // Claude itself still answers its other turns with its usual models; with Neon turned down, deep turns pass Gemini over for Claude
  assert.equal(coordinator.pickCoordinatorJob(pool, null, 'deepseek', { tier: 'deep' }).provider, 'claude');
});

test('闲聊模型到了下线那天就不再用，换接班的', () => {
  // a fresh copy: the refusals noted by the test above last as long as the module does
  const file = require.resolve('../src/coordinator');
  const kept = require.cache[file];
  delete require.cache[file];
  const coordinator = require('../src/coordinator');
  require.cache[file] = kept;
  const [sonnet, neon, sonnet55] = coordinator.CHAT_MODELS;
  assert.deepEqual([sonnet.model, neon.model, sonnet55.model], ['claude-sonnet-4-6', 'gemini-4-neon-high', 'claude-sonnet-5-5']);
  const day = s => Date.parse(s + 'T00:00:00Z');
  // Claude Code drops Sonnet 4.6 for Pro / Max / Ultra on 2026-12-17: from that day on, the successor answers at once
  assert.equal(sonnet.retiresOn, '2026-12-17');
  assert.equal(coordinator.chatModelRetired(sonnet, day('2026-12-16')), false);
  assert.equal(coordinator.chatModelRetired(sonnet, day('2026-12-17')), true);
  assert.equal(coordinator.chatModelRetired(neon, day('2030-01-01')), false);   // no date: never retired by the calendar
  assert.equal(coordinator.chatModelRetired({ retiresOn: 'soon' }, day('2030-01-01')), false);
  assert.equal(coordinator.chatModelRetired(null), false);
  const pool = [
    { id: 'claude', models: [{ model: 'sonnet' }, { model: 'opus' }] },
    { id: 'antigravity', models: [{ model: 'gemini-4-neon-high' }] },
  ];
  const at = (when, more = {}) => coordinator.pickCoordinatorJob(pool, null, 'claude', { tier: 'chat', preferFast: true, now: day(when), ...more });
  assert.equal(at('2026-12-14').model, 'claude-sonnet-4-6');
  assert.equal(at('2026-12-16').model, 'claude-sonnet-4-6');
  assert.equal(at('2026-12-17').model, 'gemini-4-neon-high');
  assert.equal(at('2030-01-01').model, 'gemini-4-neon-high');
  // Sonnet 4.6 gone and Gemini not connected: Claude Sonnet 5.5
  const claudeOnly = coordinator.pickCoordinatorJob([pool[0]], null, 'claude', { tier: 'chat', preferFast: true, now: day('2026-12-17') });
  assert.deepEqual([claudeOnly.model, claudeOnly.effort, claudeOnly.tier], ['claude-sonnet-5-5', 'low', 'chat']);
});

test('问进度的零 token 回答说成人话：先说等你拍板的，再一句带过其余', () => {
  const t = text => ({ text });
  const overview = { buckets: { waiting: [t('支付接口选哪家'), t('首页配色'), t('导出格式')], review: [t('登录页')], working: [t('a'), t('b')], done: [t('c')] } };
  const a = coordinator.heuristicTriage({ text: '现在进度怎么样', overview, proposeFirst: false });
  assert.equal(a.action, 'answer');
  assert.equal(a.reply, '先说要紧的：有 3 件等你拍板，「支付接口选哪家」、「首页配色」等。另外 1 件做好了等你试一下，2 件还在后台做着，最近做完了 1 件。');
  const calm = coordinator.heuristicTriage({ text: '进度呢', overview: { buckets: { waiting: [], review: [], working: [t('a')], done: [] } }, proposeFirst: false });
  assert.equal(calm.reply, '眼下没有要你拍板的事。1 件还在后台做着。');
  const empty = coordinator.heuristicTriage({ text: '进度呢', overview: { buckets: { waiting: [], review: [], working: [], done: [] } }, proposeFirst: false });
  assert.match(empty.reply, /还没有在做的事/);
  const odd = coordinator.heuristicTriage({ text: '进度呢', overview: { buckets: {} }, proposeFirst: false });
  assert.match(odd.reply, /还没有在做的事/);
});
