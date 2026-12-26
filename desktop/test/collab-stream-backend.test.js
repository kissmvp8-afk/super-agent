'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { History, withTraining, laneOf } = require('../src/board-history');
const { collaboration, enrichStream, canQuickApproveRoadmap, ALLOWED_ACTIONS } = require('../src/collaboration');
const { buildingBrief } = require('../src/neighborhood');
const { Worker } = require('../src/worker');

const VALID_STREAM_KINDS = new Set(['start', 'working', 'tool', 'judge', 'return', 'sendback', 'accept', 'handoff', 'fail', 'train']);
const VALID_STREAM_BADGES = new Set(['进行中', '已推进', '已交回', '已开始', '已退回', '已通过', '核查中', '受阻']);
const VALID_STREAM_STATES = new Set(['working', 'done', 'wait', 'failed', 'queued']);
const VALID_LANE_KINDS = new Set(['main', 'module', 'chapter', 'fork', 'review', 'search', 'seed', 'ticket']);
const VALID_PENDING_KINDS = new Set([
  'decision', 'accepting', 'paper-proof', 'choose', 'field-verdict', 'paper-left',
  'review-split', 'pivot', 'ticket', 'reopen', 'joint-plan', 'synthesis',
  'outline', 'roadmap', 'failed', 'stuck', 'paused', 'collect', 'paid', 'finished', 'merge',
]);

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
  assert.ok(Array.isArray(collab.pending) && collab.pending.length <= 12);
  for (const card of collab.pending) {
    assert.ok(card.id && typeof card.id === 'string');
    assert.ok(VALID_PENDING_KINDS.has(card.kind), 'unexpected pending kind: ' + card.kind);
    assert.ok(['room', 'floor'].includes(card.scope));
    assert.ok(laneIds.has(card.lane), 'pending.lane missing from lanes[]: ' + card.lane);
    assert.ok(['approve-sendback', 'choices', 'open-only'].includes(card.actions.mode));
    assert.equal(typeof card.actions.undoable, 'boolean');
    assert.equal(typeof card.actions.openFallback, 'boolean');
    const checkAction = a => {
      if (!a) return;
      assert.ok(ALLOWED_ACTIONS.has(a.action), 'disallowed action: ' + a.action);
      assert.ok(a.payload && typeof a.payload === 'object');
    };
    checkAction(card.actions.primary);
    checkAction(card.actions.secondary);
    checkAction(card.actions.sendBack);
    for (const ch of card.actions.choices || []) checkAction(ch);
    if (card.actions.mode === 'open-only') {
      assert.equal(card.actions.undoable, false);
      assert.equal(card.actions.openFallback, true);
      assert.equal(card.actions.primary, null);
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

test('Group A pending cards cover decision, accepting, failed, paper-proof (with chapterIndex), choose, stuck, and paused', () => {
  const now = 1700001000000;
  // 1. Build room: going decision + accepting (with waiting decision & plain module) + failed (retryable & non-retryable trouble)
  const buildView = {
    id: 'b1',
    stage: 'working',
    total: 4,
    done: 1,
    at: now - 5000,
    decisions: [
      {
        number: 1, module: 0, status: 'going', recommended: 0, reversible: true,
        question: '登录态保存在本地数据库还是内存？', why: '本地持久化更稳妥',
        options: [{ label: '本地持久化', consequence: '重启不丢' }, { label: '仅放内存', consequence: '重启清空' }],
      },
      {
        number: 2, module: 1, status: 'waiting', recommended: 0, reversible: false,
        question: '确认采用深色导航栏？', why: '与主视觉一致',
        options: [{ label: '采用深色', consequence: '保持当前样式' }, { label: '改为浅色', consequence: '退回重写样式' }],
      },
    ],
    waitingModules: [
      { index: 1, name: '导航栏', state: 'accepting' },
      { index: 2, name: '导出器', state: 'accepting' },
      { index: 3, name: '支付网关', state: 'failed' },
    ],
    modules: [
      { index: 0, name: '认证', state: 'done', criteria: 2, passed: 2, writer: 'claude' },
      { index: 1, name: '导航栏', state: 'accepting', criteria: 3, passed: 2, writer: 'codex', wrote: '完成导航栏布局', files: ['src/nav.js', '/Users/alice/app/src/nav.css'] },
      { index: 2, name: '导出器', state: 'accepting', criteria: 4, passed: 4, writer: 'claude', wrote: '支持导出 CSV', files: ['src/export.js'] },
      { index: 3, name: '支付网关', state: 'failed', round: 3, writer: 'codex', problems: ['签名校验失败'] },
    ],
  };
  const buildCollab = collaboration({ id: 'f-build', template: 'build', state: 'active' }, { id: 'b1', text: '开发应用', view: buildView }, buildView, null, null, now);
  assertContractInvariants(buildCollab);

  const byId = new Map(buildCollab.pending.map(c => [c.id, c]));
  const dec = byId.get('b1:decision:1');
  assert.equal(dec.actions.mode, 'approve-sendback');
  assert.equal(dec.actions.undoable, true);
  assert.equal(dec.actions.primary.action, 'work-answer');
  assert.deepEqual(dec.actions.primary.payload, { request: 'b1', card: 1, choice: 0 });
  assert.equal(dec.actions.sendBack.action, 'work-answer');
  assert.deepEqual(dec.actions.sendBack.payload, { request: 'b1', card: 1, choice: 1 });
  assert.equal(dec.actions.sendBack.required, true);

  const accCard = byId.get('b1:accepting:1');
  assert.equal(accCard.actions.primary.action, 'work-answer');
  assert.deepEqual(accCard.actions.primary.payload, { request: 'b1', card: 2, choice: 0 });
  assert.deepEqual(accCard.basis.files.map(f => f.path), ['src/nav.js', 'nav.css']);
  assert.deepEqual(accCard.checking, { done: 2, total: 3, label: '验收条款 2/3' });

  const accPlain = byId.get('b1:accepting:2');
  assert.equal(accPlain.actions.primary.action, 'work-decide-all');
  assert.deepEqual(accPlain.actions.primary.payload, { request: 'b1', module: 2 });
  assert.equal(accPlain.actions.sendBack.action, 'work-decide');
  assert.deepEqual(accPlain.actions.sendBack.payload, { request: 'b1', module: 2, criterion: null, passed: false });

  const failedCard = byId.get('b1:failed:3');
  assert.equal(failedCard.actions.mode, 'approve-sendback');
  assert.equal(failedCard.actions.primary.action, 'work-retry');
  assert.deepEqual(failedCard.actions.primary.payload, { request: 'b1', module: 3 });

  // Non-retryable trouble forces open-only; quiet trouble suppresses card
  const authFailed = collaboration(
    { id: 'f-build', template: 'build', state: 'active' },
    { id: 'b1', text: '开发', view: buildView },
    buildView, null, null, now,
    { troubleOf: (_req, mod) => (mod === 3 ? { kind: 'auth', head: '登录过期' } : null) },
  );
  const authCard = authFailed.pending.find(c => c.id === 'b1:failed:3');
  assert.equal(authCard.actions.mode, 'open-only');
  assert.equal(authCard.actions.undoable, false);

  const quietFailed = collaboration(
    { id: 'f-build', template: 'build', state: 'active' },
    { id: 'b1', text: '开发', view: buildView },
    buildView, null, null, now,
    { troubleOf: (_req, mod) => (mod === 3 ? { quiet: true, head: '自动重试中' } : null) },
  );
  assert.equal(quietFailed.pending.some(c => c.id === 'b1:failed:3'), false);

  // 2. Writing paper-proof via buildingBrief (verifies neighborhood.js chapterIndex!)
  const doc = {
    template: 'writing',
    status: 'waiting',
    updatedAt: now - 1000,
    paper: {
      index: 1,
      evidence: { facts: { F1: '92.4%' }, prose: { F1: '92.4%' } },
      sections: [
        { title: '引言', body: '已通过', proofIdentity: 'id-0' },
        {
          title: '实验结果',
          body: '准确率达到 {{F1}}',
          author: 'claude',
          authorModel: 'sonnet',
          proof: {
            decision: 'REVIEW',
            identity: 'proof-sha-1',
            results: [
              { decision: 'REVIEW', reason: '需核对表述', text: '准确率达到 {{F1}}' },
              { decision: 'BLOCK', relation: 'unsafe', reason: '检测到隐藏指令', text: 'PRIVATE_INJECTION_BODY' },
            ],
          },
        },
      ],
    },
  };
  const brief = buildingBrief({
    floors: [{ id: 'f-write', level: 3, name: '写作层', template: 'writing', state: 'active', requests: ['w1'] }],
    views: [{ id: 'w1', text: '写论文' }],
    document: () => doc,
    running: () => false,
    officeExperts: () => [],
    board: (f, raw, v, k, n, ctx) => collaboration(f, raw, v, null, k, n, ctx),
    now,
  });
  const room = brief.floors[0].rooms[0];
  assert.equal(room.need.kind, 'paper-proof');
  assert.equal(room.need.chapterIndex, 1);
  assertContractInvariants(room.collaboration);
  const proofCard = room.collaboration.pending.find(c => c.kind === 'paper-proof');
  assert.equal(proofCard.lane, 'chapter:1');
  assert.equal(proofCard.actions.primary.action, 'doc-confirm-evidence');
  assert.deepEqual(proofCard.actions.primary.payload, { request: 'w1', identity: 'proof-sha-1' });
  assert.equal(proofCard.actions.sendBack.action, 'doc-revise-section');
  assert.deepEqual(proofCard.actions.sendBack.payload, { request: 'w1', index: 1 });
  assert.deepEqual(proofCard.checking, { done: 1, total: 2, label: '已核查章节 1/2' });

  // Direct call without neighborhood.js spells {{F1}} and never leaks unsafe injection text
  const directProof = collaboration({ id: 'f-write', template: 'writing', state: 'active' }, { id: 'w1', text: '写论文', document: doc }, {}, null, null, now);
  const directCard = directProof.pending.find(c => c.kind === 'paper-proof');
  assert.ok(directCard.basis.issues.some(x => x.includes('92.4%')));
  assert.doesNotMatch(JSON.stringify(directProof), /PRIVATE_INJECTION_BODY/);

  // 3. Research choose + stuck + paused (1-click work-go-on)
  const chooseCollab = collaboration(
    { id: 'f-res', template: 'research', state: 'active' },
    {
      id: 'r1', text: '研究实验',
      research: {
        request: 'r1', status: 'waiting', ask: { kind: 'choose' }, confirmed: true, roadmap: { goal: '提准确率' },
        rounds: [{
          n: 2, step: 'decided',
          verdict: [{ key: 'acc', label: '准确率', value: 0.91, pass: true }],
          conclusion: {
            by: 'claude', model: 'opus', text: '第 2 轮已达标', recommended: 0,
            options: [
              { title: '微调学习率', what: '降到 1e-4 再试' },
              { title: '到此为止', what: '收尾交报告', stop: true },
            ],
          },
        }],
      },
    },
    {}, null, null, now,
  );
  assertContractInvariants(chooseCollab);
  const ch = chooseCollab.pending.find(c => c.kind === 'choose');
  assert.equal(ch.actions.mode, 'choices');
  assert.equal(ch.actions.undoable, true);
  assert.equal(ch.actions.choices[0].action, 'research-choose');
  assert.deepEqual(ch.actions.choices[0].payload, { request: 'r1', pick: 0 });
  assert.equal(ch.actions.choices[0].recommended, true);
  assert.equal(ch.actions.choices[1].action, 'research-end');
  assert.deepEqual(ch.actions.choices[1].payload, { request: 'r1' });
  assert.equal(ch.actions.sendBack.action, 'research-choose');

  // Survey stuck with go button + paused room
  const stuckSurvey = collaboration(
    { id: 'f-sur', template: 'survey', state: 'active' },
    { id: 's1', text: '调研', paused: true, document: { template: 'survey', status: 'waiting', error: '网络超时' }, need: { kind: 'stuck', words: '报告停在半路了', go: '继续这一步' } },
    {}, null, null, now,
  );
  assertContractInvariants(stuckSurvey);
  const stuckCard = stuckSurvey.pending.find(c => c.kind === 'stuck');
  assert.equal(stuckCard.actions.primary.action, 'work-go-on');
  assert.equal(stuckCard.actions.sendBack.action, 'doc-supply');
  const pausedCard = stuckSurvey.pending.find(c => c.kind === 'paused');
  assert.equal(pausedCard.actions.primary.action, 'work-go-on');
  assert.deepEqual(pausedCard.actions.primary.payload, { request: 's1' });
  assert.equal(pausedCard.actions.undoable, true);
});

test('Group B pending cards cover field-verdict, paper-left, review-split, pivot, ticket, reopen, joint-plan, and synthesis', () => {
  const now = 1700002000000;
  // Survey field-verdict (valueGate failed -> recommended false) + floor ticket + reopen
  const surveyFloor = {
    id: 'f-sur', template: 'survey', state: 'active',
    pendingReopen: { id: 'reopen-1', note: '请补充 2026 年最新基准论文' },
    reopenQueue: [
      { id: 'reopen-paid-flag', note: '补跑消融实验', paid: true, reason: '下层涉及付费训练机，需要你单独确认' },
      { id: 'reopen-paid-reason', note: '补跑一组 GPU', reason: '涉及租用训练机确认' },
    ],
  };
  const surveyDoc = {
    template: 'survey', status: 'waiting', updatedAt: now - 2000,
    field: {
      status: 'asked', verdict: 'worth', read: 5, fulltext: 3,
      reason: '方向有一定研究空白',
      valueGate: { pass: false, reasons: ['创新性得分偏低'] },
      critic: { agree: false, note: '缺少真实数据支撑' },
    },
  };
  const tickets = [
    { id: 'tk-1', from: 'f-res', to: 'f-sur', text: '补查开源数据集许可', why: '实验层要用', needsUser: true, status: 'asked', at: now - 1000 },
    { id: 'tk-2', from: 'f-res', to: 'f-sur', text: '补充实验说明', needsUser: true, needsDetail: true, status: 'asked', at: now - 1500 },
    { id: 'tk-3', from: 'f-res', to: 'f-sur', text: '导入本地 PDF', needsUser: true, needsMaterial: true, status: 'asked', at: now - 1600 },
    { id: 'tk-4', from: 'f-res', to: 'f-sur', text: '补做一轮小实验', paid: true, needsUser: true, status: 'asked', at: now - 1700 },
    { id: 'tk-5', from: 'f-res', to: 'f-sur', text: '需要租用训练机跑额外验证', needsUser: true, status: 'asked', at: now - 1800 },
  ];
  const surveyCollab = collaboration(
    surveyFloor,
    { id: 's1', text: '领域调研', document: surveyDoc },
    {}, null, null, now,
    { tickets, floorNames: { 'f-res': '2 楼 · 研究层' } },
  );
  assertContractInvariants(surveyCollab);

  const fv = surveyCollab.pending.find(c => c.kind === 'field-verdict');
  assert.equal(fv.actions.mode, 'choices');
  assert.equal(fv.actions.undoable, true);
  assert.equal(fv.actions.choices[0].action, 'field-verdict');
  assert.equal(fv.actions.choices[0].recommended, false);
  assert.deepEqual(fv.actions.choices[0].payload, { request: 's1', go: true });

  const tk1 = surveyCollab.pending.find(c => c.id === 'f-sur:ticket:tk-1');
  assert.equal(tk1.scope, 'floor');
  assert.match(tk1.title, /2 楼 · 研究层/);
  assert.equal(tk1.actions.mode, 'choices');
  assert.deepEqual(tk1.actions.choices[0].payload, { floor: 'f-sur', ticket: 'tk-1', approve: true });

  const tk2 = surveyCollab.pending.find(c => c.id === 'f-sur:ticket:tk-2');
  assert.equal(tk2.actions.mode, 'approve-sendback');
  assert.equal(tk2.actions.sendBack.action, 'ticket-decide');
  assert.equal(tk2.actions.secondary.action, 'ticket-decide');

  const tk3 = surveyCollab.pending.find(c => c.id === 'f-sur:ticket:tk-3');
  assert.equal(tk3.actions.mode, 'open-only');
  assert.equal(tk3.actions.undoable, false);

  for (const paidId of ['f-sur:ticket:tk-4', 'f-sur:ticket:tk-5']) {
    const tkPaid = surveyCollab.pending.find(c => c.id === paidId);
    assert.ok(tkPaid, 'missing paid ticket ' + paidId);
    assert.equal(tkPaid.actions.mode, 'open-only');
    assert.equal(tkPaid.actions.undoable, false);
    assert.equal(tkPaid.actions.primary, null);
    assert.equal(tkPaid.actions.openFallback, true);
  }

  const reopen = surveyCollab.pending.find(c => c.id === 'f-sur:reopen:reopen-1');
  assert.equal(reopen.scope, 'floor');
  assert.equal(reopen.actions.mode, 'choices');
  assert.equal(reopen.actions.undoable, true);
  assert.equal(reopen.actions.choices[0].action, 'floor-reopen');
  assert.deepEqual(reopen.actions.choices[0].payload, { floor: 'f-sur', approve: true, ticket: 'reopen-1' });

  for (const paidReopenId of ['f-sur:reopen:reopen-paid-flag', 'f-sur:reopen:reopen-paid-reason']) {
    const rp = surveyCollab.pending.find(c => c.id === paidReopenId);
    assert.ok(rp, 'missing paid reopen ' + paidReopenId);
    assert.equal(rp.actions.mode, 'open-only');
    assert.equal(rp.actions.undoable, false);
    assert.equal(rp.actions.primary, null);
    assert.equal(rp.actions.openFallback, true);
  }

  // Writing paper-left
  const leftCollab = collaboration(
    { id: 'f-w', template: 'writing', state: 'active' },
    {
      id: 'w1', text: '写论文',
      document: {
        template: 'writing', status: 'done',
        paper: { mockLeft: { round: 3, comments: [{ comment: '缺少消融实验对照' }] } },
      },
    },
    {}, null, null, now,
  );
  assertContractInvariants(leftCollab);
  const pl = leftCollab.pending.find(c => c.kind === 'paper-left');
  assert.equal(pl.actions.choices[0].action, 'paper-left');
  assert.deepEqual(pl.actions.choices[0].payload, { request: 'w1', go: true });

  // Research review-split + pivot (normal & continueOnly) + joint-plan + synthesis
  const resFloor = {
    id: 'f-res', template: 'research', state: 'active',
    joint: { id: 'j1', status: 'asked', why: '共享基座训练省算力', rooms: ['r1'] },
    synthesisPending: 'stale',
  };
  const resState = {
    request: 'r1', status: 'waiting', confirmed: false,
    roadmap: {
      goal: '优化收敛',
      review: {
        planner: 'claude', critic: 'codex',
        items: [{ id: 'it-1', key: true, point: '是否冻结前两层', stance: 'disagree', reply: 'reject', reason: '会降精度', replyReason: '省显存' }],
      },
    },
    pivot: { id: 'pv-1', status: 'asked', words: '连续两轮未涨点', verdict: { kind: 'survey', reason: '先补调研' } },
  };
  const resCollab = collaboration(resFloor, { id: 'r1', text: '实验', research: resState }, {}, null, null, now);
  assertContractInvariants(resCollab);
  const sp = resCollab.pending.find(c => c.kind === 'review-split');
  assert.equal(sp.actions.choices[0].action, 'review-choice');
  assert.deepEqual(sp.actions.choices[0].payload, { request: 'r1', item: 'it-1', side: 'planner' });
  const pv = resCollab.pending.find(c => c.kind === 'pivot');
  assert.equal(pv.actions.choices.length, 2);
  assert.deepEqual(pv.actions.choices[0].payload, { request: 'r1', pivot: 'pv-1', approve: true });
  const jp = resCollab.pending.find(c => c.kind === 'joint-plan');
  assert.equal(jp.actions.choices[0].action, 'research-joint');
  const syn = resCollab.pending.find(c => c.kind === 'synthesis');
  assert.equal(syn.actions.choices[0].action, 'research-redo-synthesis');

  // continueOnly pivot has only approve: false
  const contPivot = collaboration(
    { id: 'f-res', template: 'research', state: 'active' },
    { id: 'r2', text: '实验', research: { request: 'r2', status: 'waiting', pivot: { id: 'pv-2', status: 'asked', verdict: null } } },
    {}, null, null, now,
  );
  const pv2 = contPivot.pending.find(c => c.kind === 'pivot');
  assert.equal(pv2.actions.choices.length, 1);
  assert.deepEqual(pv2.actions.choices[0].payload, { request: 'r2', pivot: 'pv-2', approve: false });
});

test('Group C pending cards strictly gate roadmap canQuickApprove and keep outline/paid/collect/finished/merge open-only', () => {
  const now = 1700003000000;
  const validResearch = {
    request: 'r-ok',
    status: 'waiting',
    ask: { kind: 'roadmap' },
    machine: 'm1',
    roadmap: {
      goal: '提升 F1 到 0.90',
      train: 'python /home/alice/PRIVATE_TRAIN.py --lr=1e-4',
      eval: 'python /home/alice/PRIVATE_EVAL.py',
      thresholds: [{ key: 'f1', label: 'F1', op: '>=', target: 0.9 }],
      compliance: { involvesHuman: false, involvesAnimal: false, involvesPersonalData: false },
    },
  };
  const ctxWithMachine = { machineOf: id => (id === 'm1' ? { id: 'm1', name: 'SECRET_GPU_BOX', host: 'gpu-01.autodl.com' } : null) };

  // 1. Valid roadmap passes canQuickApprove -> inline research-confirm + research-retry (regenRoadmap) + checking indicator when mock-review runs
  assert.equal(canQuickApproveRoadmap(validResearch, ctxWithMachine).ok, true);
  const okCollab = collaboration(
    { id: 'f-res', template: 'research', state: 'active' },
    { id: 'r-ok', text: '提升 F1', research: validResearch },
    { activity: [{ provider: 'codex', step: 'mock-review', name: '立项预审', startedAt: now - 3000 }] },
    null, null, now, ctxWithMachine,
  );
  assertContractInvariants(okCollab);
  const rmOk = okCollab.pending.find(c => c.kind === 'roadmap');
  assert.equal(rmOk.actions.mode, 'approve-sendback');
  assert.equal(rmOk.actions.undoable, true);
  assert.equal(rmOk.actions.primary.action, 'research-confirm');
  assert.deepEqual(rmOk.actions.primary.payload, { request: 'r-ok', patch: {} });
  assert.equal(rmOk.actions.sendBack.action, 'research-retry');
  assert.deepEqual(rmOk.actions.sendBack.payload, { request: 'r-ok', regenRoadmap: true });
  assert.deepEqual(rmOk.checking, { done: 0, total: 1, label: '立项预审运行中' });
  assert.doesNotMatch(JSON.stringify(okCollab), /PRIVATE_TRAIN|PRIVATE_EVAL|SECRET_GPU_BOX|autodl\.com/);

  // 2. Gated roadmap cases MUST be open-only & undoable: false
  const badVariants = [
    ['missing machine', { ...validResearch, machine: null }],
    ['missing train command', { ...validResearch, roadmap: { ...validResearch.roadmap, train: '' } }],
    ['failed ethics compliance', { ...validResearch, roadmap: { ...validResearch.roadmap, compliance: { involvesHuman: true, ethics: { approvalNumber: 'IRB-SECRET-999' } } } }],
    ['evidenceReview active', { ...validResearch, evidenceReview: { questions: ['SECRET_Q'] } }],
    ['unresolved debate split', { ...validResearch, roadmap: { ...validResearch.roadmap, review: { items: [{ id: 's1', key: true, point: '争议', stance: 'disagree', reply: 'reject' }] } } }],
    ['cycleCommandNeeded', { ...validResearch, cycleCommandNeeded: true }],
    ['expectsCheckpoint missing checkpoint', { ...validResearch, roadmap: { ...validResearch.roadmap, expectsCheckpoint: true } }],
    ['resume missing {checkpoint} placeholder', { ...validResearch, resume: { n: 1, checkpoint: 'best.pt' } }],
  ];
  for (const [label, state] of badVariants) {
    const gate = canQuickApproveRoadmap(state, ctxWithMachine);
    assert.equal(gate.ok, false, 'expected canQuickApprove=false for ' + label);
    const out = collaboration({ id: 'f-res', template: 'research', state: 'active' }, { id: state.request, text: '实验', research: state }, {}, null, null, now, ctxWithMachine);
    assertContractInvariants(out);
    const card = out.pending.find(c => c.kind === 'roadmap');
    assert.equal(card.actions.mode, 'open-only', label + ' should be open-only');
    assert.equal(card.actions.undoable, false, label + ' must not be undoable');
    assert.equal(card.actions.primary, null, label + ' must have primary=null');
    assert.equal(card.actions.openFallback, true);
    assert.ok(card.basis?.issues?.length >= 1);
    assert.doesNotMatch(JSON.stringify(out), /IRB-SECRET-999|SECRET_Q|PRIVATE_TRAIN|PRIVATE_EVAL/);
  }

  // 3. Build outline: open-only + outline-revise sendBack; disappears once work started
  const outlineView = { id: 'b-out', stage: 'outline', outline: { versions: 2, approved: false }, modules: [{ index: 0, name: 'A', state: 'planned' }] };
  const outlineCollab = collaboration({ id: 'f-b', template: 'build', state: 'active' }, { id: 'b-out', text: '做网页', view: outlineView }, outlineView, null, null, now);
  assertContractInvariants(outlineCollab);
  const outCard = outlineCollab.pending.find(c => c.kind === 'outline');
  assert.equal(outCard.actions.mode, 'open-only');
  assert.equal(outCard.actions.undoable, false);
  assert.equal(outCard.actions.primary, null);
  assert.equal(outCard.actions.sendBack.action, 'outline-revise');
  assert.deepEqual(outCard.actions.sendBack.payload, { request: 'b-out' });

  const startedView = { id: 'b-go', stage: 'working', total: 2, done: 0, outline: { versions: 2, approved: false } };
  const startedCollab = collaboration({ id: 'f-b', template: 'build', state: 'active' }, { id: 'b-go', text: '已开工', view: startedView }, startedView, null, null, now);
  assert.equal(startedCollab.pending.some(c => c.kind === 'outline'), false);

  // 4. Money redlines & native dialogs strictly open-only (paid, collect, finished, merge)
  const paidOut = collaboration({ id: 'f-r', template: 'research', state: 'active' }, { id: 'r-pay', text: '花钱训练', research: { request: 'r-pay', status: 'waiting', ask: { kind: 'paid' }, rounds: [{ n: 1 }] } }, {}, null, null, now);
  const collectOut = collaboration({ id: 'f-r', template: 'research', state: 'active' }, { id: 'r-col', text: '录数据', research: { request: 'r-col', status: 'waiting', ask: { kind: 'collect' }, rounds: [{ n: 1 }] } }, {}, null, null, now);
  const finOut = collaboration({ id: 'f-b', template: 'build', state: 'active' }, { id: 'b-fin', text: '完工', view: { id: 'b-fin', stage: 'finished', total: 2, done: 2 } }, { id: 'b-fin', stage: 'finished', total: 2, done: 2 }, null, null, now);
  const mergeOut = collaboration({ id: 'f-b', template: 'build', state: 'active' }, { id: 'b-pr', text: '合并', view: { id: 'b-pr', stage: 'merge', pr: { state: 'open', number: 445 } } }, { id: 'b-pr', stage: 'merge', pr: { state: 'open', number: 445 } }, null, null, now);

  for (const [kind, out] of [['paid', paidOut], ['collect', collectOut], ['finished', finOut], ['merge', mergeOut]]) {
    assertContractInvariants(out);
    const card = out.pending.find(c => c.kind === kind);
    assert.ok(card, 'missing pending card for ' + kind);
    assert.equal(card.actions.mode, 'open-only');
    assert.equal(card.actions.undoable, false);
    assert.equal(card.actions.primary, null);
    assert.equal(card.actions.sendBack, null);
    assert.equal(card.actions.openFallback, true);
  }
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

  // 3. Review swarm + enrichStream post-fusion helper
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
  const enriched = enrichStream(reviewCollab, [
    { id: 'post-h1', lane: 'chapter:0', provider: 'claude', name: '第 1 章 · 起草', queued: now - 50000, start: now - 49000, end: now - 40000, status: 'returned', actions: [] },
  ], now);
  assertContractInvariants(enriched);
  assert.ok(enriched.stream.some(e => e.id === 'hist:post-h1'));
  assert.ok(enriched.lanes.some(l => l.id === 'chapter:0'));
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

  const planAFields = JSON.stringify({ calls: collab.calls, pending: collab.pending, lanes: collab.lanes, stream: collab.stream });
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
  const acc = collab.pending.find(c => c.kind === 'accepting');
  assert.deepEqual(acc.basis.files.map(f => f.path), ['src/core.js', 'helper.js', 'notes.md', 'ok.js']);
  for (const f of acc.basis.files) {
    assert.equal(/^(?:\/|~\/|[A-Za-z]:)/.test(f.path), false, 'absolute/home path in basis.files: ' + f.path);
    assert.equal(f.path.includes('..'), false);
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

  // 3. Structural guard on main.js: board-only extras stay strictly gated under board, officesFor forwards paid/source/waitingTicket
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(mainSrc, /const boardView = board \? \{/);
  assert.match(mainSrc, /officesFor:[\s\S]{0,1600}tickets\.all\(folder\)[\s\S]{0,800}paid: true[\s\S]{0,200}source: t\.source/);
  assert.match(mainSrc, /officesFor:[\s\S]{0,1800}history, tickets, waitingTicket, hasRunningSlot/);
  assert.match(mainSrc, /officesFor:[\s\S]{0,1800}historyUnavailable: boardHistory\?\.unavailable/);

  // 4. Waiting ticket blocks canQuickApproveRoadmap via tickets[].source AND context.waitingTicket
  const rmReady = {
    request: 'r-tk', status: 'waiting', ask: { kind: 'roadmap' }, machine: 'm1',
    roadmap: { goal: '目标', train: 't', eval: 'e', thresholds: [{ key: 'a', target: 1 }] },
  };
  const ctxM = { machineOf: () => ({ id: 'm1' }) };
  assert.equal(canQuickApproveRoadmap(rmReady, ctxM, []).ok, true);
  assert.equal(canQuickApproveRoadmap(rmReady, ctxM, [{ source: 'r-tk', status: 'running' }]).ok, false);
  assert.equal(canQuickApproveRoadmap(rmReady, { ...ctxM, waitingTicket: true }, []).ok, false);
});
