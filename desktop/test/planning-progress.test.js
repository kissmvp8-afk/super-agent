'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PlanningProgress, readableSummary, reviewRunner } = require('../src/planning-progress');
const { convene } = require('../src/planning-review');
const { operationName } = require('../src/document-operations');
const { outlineView } = require('../src/phone');

function fixture() {
  const events = [];
  let clock = 10000;
  const ledger = new PlanningProgress({
    now: () => ++clock,
    providerName: (id) => ({ claude: 'Claude', codex: 'ChatGPT' })[id],
    emit: (value, key, type) => events.push({ ...value, type }),
  });
  return { ledger, events };
}

test('prepare, draft, actual independent hearing and store share a reconnectable snapshot', async () => {
  const { ledger, events } = fixture();
  const job = ledger.begin('fixture', 'r1', 'r1', 'draft');
  const stream = job.stage('draft', 'claude');
  stream('拆分模块。\n');
  const draft = ledger.snapshot('fixture', 'r1');
  const fakeAI = async (provider, prompt, { onProgress }) => {
    onProgress('正在核对验证方案。\n');
    const snap = ledger.snapshot('fixture', 'r1');
    assert.equal(snap.provider, provider);
    assert.equal(snap.phase, 'review');
    assert.equal(snap.summary, '正在核对验证方案。');
    assert.ok(snap.lastActivityAt > snap.phaseStartedAt);
    assert.equal(snap.startedAt, draft.startedAt);
    const phone = outlineView({ running: true, progress: snap });
    assert.equal(phone.progress.lastActivityAt, snap.lastActivityAt);
    assert.equal(phone.version, null);
    assert.doesNotMatch(JSON.stringify(phone), /正在核对验证方案/);
    return {
      tail:
        provider === 'codex'
          ? '<<<PANEL_CRITIC_JSON\n{"items":[{"point":"验证","stance":"disagree","topic":"detail","reason":"有依据"}]}\nPANEL_CRITIC_JSON>>>'
          : '<<<PANEL_REPLY_JSON\n{"replies":[{"n":1,"reply":"reject","replyReason":"已核对"}]}\nPANEL_REPLY_JSON>>>',
    };
  };
  await convene({
    planner: 'claude',
    critic: 'codex',
    proposal: {},
    context: '合成测试',
    validate: () => true,
    run: reviewRunner(fakeAI, job, 'claude', () => ({})),
  });
  job.stage('store');
  stream('晚到的旧输出\n');
  assert.equal(ledger.snapshot('fixture', 'r1').phase, 'store');
  assert.deepEqual(
    events.filter((e) => e.type === 'stage').map((e) => [e.stepIndex, e.phase, e.provider]),
    [
      [1, 'prepare', null],
      [2, 'draft', 'claude'],
      [3, 'review', 'codex'],
      [3, 'review', 'claude'],
      [4, 'store', null],
    ]
  );
  job.finish();
  assert.equal(ledger.snapshot('fixture', 'r1'), null);
  assert.equal(events.at(-1).ended, true);
});

test('parallel critiques, project switches and stale output cannot overwrite another live job', () => {
  const { ledger } = fixture();
  const a = ledger.begin('a', 'r1', 'r1/one', 'critique');
  const b = ledger.begin('a', 'r1', 'r1/two', 'refine');
  const c = ledger.begin('b', 'r1', 'r1/one', 'draft');
  const late = a.stage('critique', 'codex');
  b.stage('refine', 'claude');
  a.finish();
  late('旧的输出\n');
  assert.equal(ledger.snapshot('a', 'r1').phase, 'refine');
  assert.equal(ledger.snapshot('b', 'r1').phase, 'prepare');
  b.finish();
  c.finish();
  assert.equal(ledger.list('a').length, 0);
});

test('summaries and optional logs filter JSON noise, code, credentials and paths across chunk boundaries', () => {
  assert.match(readableSummary('{"modules":[{"folder":"sample"}]}'), /模块/);
  assert.match(readableSummary('{}\n[ ]'), /结构化/);
  assert.equal(
    readableSummary('摘要。\n\x60\x60\x60js\nconst privateValue = 123;\n\x60\x60\x60\n正在核对验证条件。'),
    '正在核对验证条件。'
  );
  assert.ok([...readableSummary('检查'.repeat(90) + '。')].length <= 60);
  assert.match(readableSummary('-----BEGIN PRIVATE KEY-----\nfixture-body\n-----END PRIVATE KEY-----'), /结构化/);
  assert.doesNotMatch(readableSummary('服务令牌 TEST_API_KEY = "fixture-value"'), /fixture-value/);
  const { ledger, events } = fixture();
  const stream = ledger.begin('folder', 'r', 'r', 'draft').stage('draft', 'claude');
  for (const part of [
    'api_',
    'key = synthetic-only\n',
    '查看/fixture-private/a\n',
    'C:\\fixture-private\\example\n',
    '-----BEGIN PRIVATE KEY-----\n',
    'fixture-body\n',
    '-----END PRIVATE KEY-----\n',
    '\x60\x60\x60\n',
    'fixture-code\n',
    '\x60\x60\x60\n',
    '正在评估数据。',
  ])
    stream(part);
  assert.equal(ledger.snapshot('folder', 'r').summary, '正在评估数据。');
  assert.doesNotMatch(
    JSON.stringify(events),
    /synthetic-only|fixture-private|fixture-body|fixture-code|PRIVATE KEY/
  );
});

test('what is looked over or exported after the steps has a plain name; anything else has none', () => {
  assert.equal(operationName('mock-review'), '独立红队预审（Mock Review）');
  assert.equal(operationName('export-zip'), '导出归档');
  assert.equal(operationName('/fixture-private/x'), '');
});

test('the authenticated phone outline action returns the desktop projection before a draft exists', async () => {
  const { PhoneLink, projectId } = require('../src/phone');
  const { ledger } = fixture(),
    folder = '/fixture-private/folder';
  ledger.begin(folder, 'r1', 'r1', 'draft').stage('draft', 'claude')('桌面可读摘要。');
  const actions = {
    listProjects: async () => [
      {
        folder,
        name: '示例',
        items: [],
        brief: { floors: [], total: 0, done: 0, working: 0, waiting: 0 },
      },
    ],
    appState: async () => ({}),
    folderFor: () => folder,
    outlineState: async (request, dir) => ({ running: true, progress: ledger.snapshot(dir, request) }),
  };
  const call = (method, body) => PhoneLink.prototype._act.call({ actions }, method, body);
  const o = await call('outline', { project: projectId(folder), request: 'r1' });
  assert.equal(o.progress.providerName, 'Claude');
  assert.doesNotMatch(JSON.stringify(o), /fixture-private|桌面可读摘要/);
});
