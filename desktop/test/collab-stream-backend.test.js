'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { History, withTraining, laneOf } = require('../src/board-history');
const { collaboration } = require('../src/collaboration');
const { buildingBrief } = require('../src/neighborhood');
const { Worker } = require('../src/worker');

const VALID_STREAM_KINDS = new Set(['start', 'working', 'tool', 'judge', 'return', 'sendback', 'accept', 'handoff', 'fail', 'train']);
const VALID_STREAM_BADGES = new Set(['进行中', '已推进', '已交回', '已开始', '已退回', '已通过', '核查中', '受阻']);
const VALID_STREAM_STATES = new Set(['working', 'done', 'wait', 'failed', 'queued']);
const VALID_LANE_KINDS = new Set(['main', 'module', 'chapter', 'fork', 'review', 'search', 'seed', 'ticket']);
function assertContractInvariants(collab) {
  assert.ok(Number.isInteger(collab.workingCount) && collab.workingCount >= 0);
  assert.ok(Array.isArray(collab.lanes) && collab.lanes.length >= 1 && collab.lanes.length <= 6);
  assert.equal(collab.lanes[0].id, 'main');
  assert.equal(collab.lanes[0].colorSlot, 0);
  const laneIds = new Set(collab.lanes.map(l => l.id));
  const parallelSlots = new Set();
  for (const lane of collab.lanes) {
    assert.ok(VALID_LANE_KINDS.has(lane.kind), 'unexpected lane kind: ' + lane.kind);
    assert.ok(VALID_STREAM_STATES.has(lane.status), 'unexpected lane status: ' + lane.status);
    if (lane.id !== 'main') {
      assert.ok(lane.colorSlot >= 1 && lane.colorSlot <= 5);
      assert.equal(parallelSlots.has(lane.colorSlot), false, 'duplicate colorSlot: ' + lane.colorSlot);
      parallelSlots.add(lane.colorSlot);
    }
  }
  assert.ok(Array.isArray(collab.stream) && collab.stream.length <= 40);
  const seenIds = new Set();
  for (const ev of collab.stream) {
    assert.ok(ev.id && !seenIds.has(ev.id), 'duplicate stream id: ' + ev.id);
    seenIds.add(ev.id);
    assert.ok(laneIds.has(ev.lane), 'stream.lane missing from lanes[]: ' + ev.lane);
    assert.ok(VALID_STREAM_KINDS.has(ev.kind), 'unexpected stream kind: ' + ev.kind);
    assert.ok(VALID_STREAM_BADGES.has(ev.badge), 'unexpected stream badge: ' + ev.badge);
    assert.ok(VALID_STREAM_STATES.has(ev.state), 'unexpected stream state: ' + ev.state);
  }
}

test('board-history stamps enum/index-only lane keys in begin() and withTraining() without leaking user text or secrets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-collab-hist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1700000000000;
  const now = () => clock;
  const file = path.join(dir, 'runs.json');
  const history = new History(file, now);

  assert.equal(laneOf({ request: 'r-r2c1', step: 'change' }), 'fork:r2c1');
  assert.equal(laneOf({ request: 'r', part: 'module:3:check', mode: 'review' }), 'module:3');
  assert.equal(laneOf({ request: 'r', step: '2-draft', name: 'SECRET_CHAPTER' }), 'chapter:2');
  assert.equal(laneOf({ request: 'r', part: 'chapter:4' }), 'chapter:4');
  assert.equal(laneOf({ request: 'r', seat: 1 }), 'seat:1');
  assert.equal(laneOf({ request: 'r', seat: -1 }), 'editor');
  assert.equal(laneOf({ request: 'r', mode: 'search', provider: 'codex' }), 'search:codex');
  assert.equal(laneOf({ request: 'r', mode: 'search', provider: '/Users/alice/secret' }), 'main');
  assert.equal(laneOf({ request: 'r', step: 'plan' }), 'main');

  const cases = [
    { request: 'r-r2c1', step: 'change', provider: 'claude' },
    { request: 'r', part: 'module:2', mode: 'write', provider: 'codex' },
    { request: 'r', step: '1-review', name: 'PRIVATE_TITLE', provider: 'claude' },
    { request: 'r', seat: 0, provider: 'codex' },
    { request: 'r', seat: -1, provider: 'claude' },
    { request: 'r', mode: 'search', provider: 'grok' },
    { request: 'r', step: 'plan', provider: 'claude' },
  ];
  for (const c of cases) {
    const h = history.begin({ folder: '/Users/alice/PRIVATE_FOLDER', root: 'r', ...c });
    h.start();
    clock += 1000;
    h.finish('returned');
  }
  const rawDisk = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(rawDisk, /PRIVATE_TITLE|PRIVATE_FOLDER/);

  const reloaded = new History(file, now).forRoom('/Users/alice/PRIVATE_FOLDER', 'r');
  assert.deepEqual(reloaded.map(x => x.lane), ['fork:r2c1', 'module:2', 'chapter:1', 'seat:0', 'editor', 'search:grok', 'main']);

  const withSeeds = withTraining(reloaded, {
    status: 'running',
    rounds: [{
      n: 1,
      run: {
        startedAt: clock - 500,
        batch: [
          { seed: 42, startedAt: clock - 400, elapsedMs: 100, data: { secret: 'PRIVATE_DATA' } },
          { seed: 99, startedAt: clock - 300 },
        ],
      },
    }],
  }, clock);
  const seedRows = withSeeds.filter(r => r.machine);
  assert.deepEqual(seedRows.map(r => r.lane), ['seed:42', 'seed:99']);
  assert.doesNotMatch(JSON.stringify(withSeeds), /PRIVATE_DATA/);
});

test('what waits for the person is left to the shared cards: a waiting ticket only marks its lane', () => {
  const now = 1700002000000;
  const out = collaboration({ id: 'f-sur', template: 'survey', state: 'active' }, { id: 's1', text: '领域调研', document: { template: 'survey', status: 'running', field: { status: 'running' } } }, {}, null, null, now,
    { tickets: [{ id: 'tk-1', from: 'f-res', to: 'f-sur', text: '核对付费用户数据集的来源', needsUser: true, status: 'asked', at: now - 1000 }] });
  assertContractInvariants(out);
  assert.equal('pending' in out, false);
  assert.equal(out.lanes.find(l => l.id === 'ticket:tk-1').status, 'wait');
  assert.match(JSON.stringify(out.stream), /核对付费用户数据集的来源/);
});

test('ordinary words about tokens, passwords and payment stay readable; real secrets do not', () => {
  const now = 1700002000000;
  const titleOf = name => collaboration({ id: 'f-b', template: 'build', state: 'active' }, { id: 'b1', text: '开发' },
    { id: 'b1', activity: [{ provider: 'codex', kind: 'write', name, startedAt: now - 1000 }] }, null, null, now).calls[0].task;
  for (const words of ['统计每个 token 的平均计算成本', '密码 重置流程说明', '核对付费用户数据集的来源', 'max_token = 4096', '改 token 计费'])
    assert.equal(titleOf(words), words);
  for (const [words, secret] of [['密码：hunter2go', 'hunter2go'], ['token=SUPERSECRET999', 'SUPERSECRET999'], ['Bearer abcdefghij1234567890', 'abcdefghij1234567890']])
    assert.equal(titleOf(words).includes(secret), false, words);
});

test('lanes, stable colorSlots, workingCount deduplication, calls enrichment, and multi-source stream fusion work end-to-end', () => {
  const now = 1700004000000;

  // 1. Build room with parallel module logs + live worker steps + history + calls
  const modules = [
    {
      index: 0, name: '数据层', state: 'done', beside: true, criteria: 2, passed: 2, writer: 'claude',
      files: ['src/db.js', '/Users/alice/work/src/schema.sql'],
      log: [
        { kind: 'write', round: 1, ai: 'claude', at: (now - 30000) / 1000, end: (now - 20000) / 1000, outcome: 'ok', said: '实现数据层' },
        { kind: 'review', round: 1, ai: 'codex', at: (now - 19000) / 1000, end: (now - 15000) / 1000, outcome: 'changes', said: '缺少索引' },
        { kind: 'write', round: 2, ai: 'claude', at: (now - 14000) / 1000, end: (now - 10000) / 1000, outcome: 'ok', said: '已补索引' },
        { kind: 'review', round: 2, ai: 'codex', at: (now - 9000) / 1000, end: (now - 6000) / 1000, outcome: 'ok', said: '通过' },
      ],
    },
    {
      index: 1, name: '接口层', state: 'working', beside: true, writer: 'codex',
      log: [{ kind: 'write', round: 1, ai: 'codex', at: (now - 8000) / 1000, outcome: null }],
    },
    {
      index: 2, name: '界面层', state: 'working', beside: true, writer: 'claude',
      log: [{ kind: 'write', round: 1, ai: 'claude', at: (now - 7000) / 1000, outcome: null }],
    },
  ];
  const view1 = {
    id: 'b-par', text: '开发系统', stage: 'working', total: 3, done: 1, modules,
    activity: [
      { module: 1, provider: 'codex', model: 'gpt-5', kind: 'write', name: '接口层', startedAt: now - 8000, updatedAt: now - 1000, effort: 'high', liveAction: '改代码 /Users/alice/proj/src/api.js' },
      { module: 2, provider: 'claude', model: 'sonnet', kind: 'write', name: '界面层', startedAt: now - 7000, updatedAt: now - 500, effort: 'medium', liveAction: '编写组件 src/view.js' },
    ],
  };
  const brief1 = buildingBrief({
    floors: [{ id: 'f-b', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['b-par'] }],
    views: [view1],
    running: () => true,
    officeExperts: () => [],
    board: (f, raw, v, k, n, ctx) => collaboration(f, raw, v, null, k, n, {
      ...ctx,
      history: [
        { id: 'h1', lane: 'module:0', provider: 'claude', model: 'sonnet', name: '模块 1 · 编写', queued: now - 31000, start: now - 30000, end: now - 20000, status: 'returned', actions: [{ name: 'read', at: now - 28000, count: 3 }, { name: 'edit', at: now - 25000, count: 2 }] },
      ],
    }),
    now,
  });
  const col1 = brief1.floors[0].rooms[0].collaboration;
  assertContractInvariants(col1);
  // Deduplicated: 2 active modules across calls + room.run.lanes = 2 (NOT 4!)
  assert.equal(col1.workingCount, 2);
  assert.equal(col1.calls[0].lane, 'module:1');
  assert.equal(col1.calls[0].effort, 'high');
  assert.equal(col1.calls[0].kind, 'write');
  assert.ok(col1.calls[0].liveAction.length <= 80 && !col1.calls[0].liveAction.includes('/Users/alice'));

  // Stream contains history tool summary, sendback ('已退回'), accept ('已通过'), and live working calls, sorted newest first
  assert.ok(col1.stream.some(e => e.id === 'hist:h1' && e.detail?.tools?.some(x => x.label === '读文件' && x.count === 3)));
  assert.ok(col1.stream.some(e => e.kind === 'sendback' && e.badge === '已退回'));
  assert.ok(col1.stream.some(e => e.kind === 'accept' && e.badge === '已通过'));
  assert.ok(col1.stream.some(e => e.lane === 'module:1' && e.state === 'working' && e.detail?.action));
  for (let i = 1; i < col1.stream.length; i++) {
    const prevAt = col1.stream[i - 1].at || (col1.stream[i - 1].state === 'working' ? now : 0);
    const curAt = col1.stream[i].at || (col1.stream[i].state === 'working' ? now : 0);
    assert.ok(prevAt >= curAt, 'stream must be newest first');
  }

  // Stable colorSlots when module:1 finishes while module:2 stays working
  const slotMap1 = new Map(col1.lanes.map(l => [l.id, l.colorSlot]));
  const view2 = {
    ...view1,
    modules: modules.map(m => (m.index === 1 ? { ...m, state: 'done' } : m)),
    activity: [view1.activity[1]],
  };
  const brief2 = buildingBrief({
    floors: [{ id: 'f-b', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['b-par'] }],
    views: [view2],
    running: () => true,
    officeExperts: () => [],
    board: (f, raw, v, k, n, ctx) => collaboration(f, raw, v, null, k, n, ctx),
    now: now + 5000,
  });
  const col2 = brief2.floors[0].rooms[0].collaboration;
  assert.equal(col2.workingCount, 1);
  for (const lane of col2.lanes) {
    if (slotMap1.has(lane.id)) assert.equal(lane.colorSlot, slotMap1.get(lane.id), 'colorSlot drifted for ' + lane.id);
  }

  // 2. Survey with live searchTeam (canDrop + dropKey) + step.live trail + basis + orders + debate + tickets
  const surveyDoc = {
    template: 'survey',
    status: 'running',
    request: 's-live',
    goal: '自动驾驶感知综述',
    field: {
      status: 'running',
      stage: 'judge',
      startedAt: now - 60000,
      read: 6,
      total: 10,
      searchTeam: [
        { name: 'claude-web', provider: 'claude', angle: '近两年顶会论文', status: 'working', startedAt: now - 15000, queries: ['3D detection'] },
        { name: 'codex-web', provider: 'codex', angle: '开源基准代码', status: 'returned', startedAt: now - 20000, elapsed: 9000, count: 14 },
      ],
      live: {
        step: '价值评估打分',
        basis: '已读 6 篇论文，正在核对 4 维创新性与数据集可得性',
        updatedAt: now - 2000,
        trail: [
          { id: 'trend', label: '核对近年热度', state: 'done', basis: '近三年相关论文增长 40%' },
          { id: 'assess', label: '四维价值评估', state: 'doing', basis: '重点核查开源基准复现条件', scores: { novelty: 4, feasibility: 3 } },
        ],
      },
    },
  };
  const surveyCollab = collaboration(
    {
      id: 'f-sur', template: 'survey', state: 'active',
      orders: { o1: { request: 's-live', by: { provider: 'claude' }, runner: { provider: 'codex' }, status: 'working', steps: [{ action: '核验数据集链接', result: '已验证 3 个', done: true }] } },
    },
    { id: 's-live', text: '自动驾驶感知综述', document: surveyDoc, running: true },
    {}, null, null, now,
    { tickets: [{ id: 'tk-9', from: 'f-res', to: 'f-sur', text: '补查 nuScenes 许可', status: 'running', at: now - 3000 }] },
  );
  assertContractInvariants(surveyCollab);
  const dropLane = surveyCollab.lanes.find(l => l.id === 'search:claude-web');
  assert.ok(dropLane && dropLane.canDrop === true && dropLane.dropKey === 'ai:claude-web');
  assert.equal(surveyCollab.lanes.find(l => l.id === 'search:codex-web').canDrop, undefined);
  assert.ok(surveyCollab.stream.some(e => e.id.startsWith('trail:') && e.detail?.basis?.includes('开源基准复现条件')));
  assert.ok(surveyCollab.stream.some(e => e.id === 'order:0' && e.kind === 'handoff'));
  assert.ok(surveyCollab.stream.some(e => e.id === 'ticket:tk-9'));

  // 3. Review swarm
  const reviewCollab = collaboration(
    { id: 'f-w', template: 'writing', state: 'active' },
    {
      id: 'w-rev', text: '审稿', running: false,
      document: {
        template: 'writing', status: 'done',
        paper: {
          mockReview: {
            status: 'running',
            panel: [{ name: '方法学', summary: '方法推导清晰' }],
            swarm: {
              branches: [
                { name: '方法学', provider: 'claude', status: 'done' },
                { name: '实验复现', provider: 'codex', status: 'working' },
              ],
              editor: { provider: 'claude', status: 'waiting' },
            },
          },
        },
      },
    },
    {}, null, null, now,
  );
  assert.equal(reviewCollab.workingCount, 1);
  assert.ok(reviewCollab.stream.some(e => e.id === 'review:seat:1' && e.badge === '核查中'));
});

test('strict privacy guard scrubs paths, ~/ home paths, secrets, commands, approvalNumber, hosts, and prompts across all fields', () => {
  const now = 1700005000000;
  const dirtyResearch = {
    request: 'r-priv',
    status: 'waiting',
    ask: { kind: 'stuck', words: 'Failed at /Users/alice/secret-repo/train.py and ~/keys/my_secret.pem with sk-proj-1234567890abcdef1234567890 token=SUPERSECRET999 on gpu-node-01.autodl.com' },
    machine: 'm-priv',
    evidenceReview: { questions: ['SECRET_EVIDENCE_QUESTION'] },
    roadmap: {
      goal: '运行 /home/bob/private_lab/run.sh 并避开 ghp_1234567890abcdef1234567890abcdef1234',
      train: 'SECRET_TRAIN_CMD --key=xyz',
      eval: 'SECRET_EVAL_CMD --key=abc',
      compliance: { involvesHuman: true, ethics: { approvalNumber: 'IRB-2026-PRIVATE-777' } },
    },
    rounds: [{
      n: 1, step: 'run',
      run: { startedAt: now - 5000, config: 'SECRET_RUN_CONFIG' },
    }],
  };
  const dirtyView = {
    id: 'r-priv',
    activity: [{
      provider: 'codex', step: 'change', name: '改配置 ~/private/secret.py',
      prompt: 'RAW_PROMPT_MUST_NEVER_LEAK',
      liveAction: '读取 C:\\Users\\Alice\\Desktop\\.env 与 /Users/alice/secret/model.py',
      startedAt: now - 3000,
    }],
    modules: [{
      index: 0, name: '核心模块', state: 'accepting',
      wrote: '更新了 /Users/alice/secret-repo/src/core.js',
      files: ['src/core.js', '/Users/alice/secret-repo/src/helper.js', '~/private/notes.md', '.env', 'keys/id_rsa', 'C:\\Users\\Bob\\secret.key', '../outside/ok.js'],
      problems: ['密码泄漏 password="MY_PASSWORD_123" 在 ~/private/app.js'],
    }],
    waitingModules: [{ index: 0, name: '核心模块', state: 'accepting' }],
  };
  const collab = collaboration(
    { id: 'f-priv', template: 'research', state: 'active' },
    { id: 'r-priv', text: '安全测试', research: dirtyResearch, view: dirtyView },
    dirtyView, null, null, now,
    { machineOf: () => ({ id: 'm-priv', name: 'PRIVATE_MACHINE_NAME', host: 'gpu-node-01.autodl.com' }) },
  );
  assertContractInvariants(collab);

  const planAFields = JSON.stringify({ calls: collab.calls, lanes: collab.lanes, stream: collab.stream });
  for (const forbidden of [
    '/Users/alice', '/home/bob', '~/keys', '~/private', 'C:\\\\Users',
    'sk-proj-1234567890abcdef1234567890', 'ghp_1234567890abcdef1234567890abcdef1234',
    'SUPERSECRET999', 'MY_PASSWORD_123',
    'SECRET_TRAIN_CMD', 'SECRET_EVAL_CMD', 'IRB-2026-PRIVATE-777',
    'SECRET_EVIDENCE_QUESTION', 'RAW_PROMPT_MUST_NEVER_LEAK',
    'PRIVATE_MACHINE_NAME', 'gpu-node-01.autodl.com', 'SECRET_RUN_CONFIG',
    'id_rsa', 'secret.key',
  ]) {
    assert.equal(planAFields.includes(forbidden), false, 'leaked forbidden token in Plan A fields: ' + forbidden);
  }
  const fullDumped = JSON.stringify(collab);
  for (const forbidden of [
    'SECRET_TRAIN_CMD', 'SECRET_EVAL_CMD', 'IRB-2026-PRIVATE-777',
    'SECRET_EVIDENCE_QUESTION', 'RAW_PROMPT_MUST_NEVER_LEAK',
    'PRIVATE_MACHINE_NAME', 'gpu-node-01.autodl.com', 'SECRET_RUN_CONFIG',
    'id_rsa', 'secret.key', 'sk-proj-1234567890abcdef1234567890', 'SUPERSECRET999',
  ]) {
    assert.equal(fullDumped.includes(forbidden), false, 'leaked forbidden token in full collab: ' + forbidden);
  }
});

test('worker.nextStep stamps startedAt on active.steps and buildingBrief without board leaves room.collaboration undefined', async () => {
  // 1. Worker startedAt stamp
  const w = new Worker({
    call: async () => ({ action: 'write', step: 7, name: '模块A', module: 0, provider: 'claude', model: 'sonnet', level: 'normal' }),
    run: async () => ({}),
    workRoot: os.tmpdir(),
    secretOf: () => null,
  });
  const active = { request: 'req-1', folder: '/tmp/fake', steps: new Map() };
  w.actives.set('req-1', active);
  const before = Date.now();
  const step = await w.nextStep(active);
  const after = Date.now();
  assert.equal(step.action, 'write');
  const tracked = active.steps.get(7);
  assert.ok(Number.isFinite(tracked.startedAt) && tracked.startedAt >= before && tracked.startedAt <= after);

  // 2. buildingBrief without board leaves room.collaboration undefined
  const briefNoBoard = buildingBrief({
    floors: [{ id: 'f1', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['r1'] }],
    views: [{ id: 'r1', text: '测试需求', stage: 'working', total: 1, done: 0 }],
    running: () => true,
    officeExperts: () => [],
  });
  assert.equal(briefNoBoard.floors[0].rooms[0].collaboration, undefined);
});
