'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { FloorStore, BUILDING_PRESETS } = require('../src/floors');
const { register } = require('../src/floor-actions');
const {
  TOPIC_START,
  TOPIC_END,
  inferTopicName,
  looksLikeResearchTopic,
  fallbackTopicPlan,
  parseTopicPlan,
  planResearchTopic,
} = require('../src/topic-plan');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-topic-'));

test('topic-plan: parses AI JSON, falls back gracefully, and infers clean folder names', async () => {
  const goal = '让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文';
  assert.equal(looksLikeResearchTopic(goal), true);
  assert.equal(looksLikeResearchTopic('做一个家庭买菜清单'), false);
  assert.match(inferTopicName(goal), /tita/);

  const fb = fallbackTopicPlan(goal);
  assert.deepEqual(fb.map(f => f.template), ['survey', 'research', 'writing']);
  assert.ok(fb.every(f => f.goal && f.request));

  const aiOut = [
    TOPIC_START,
    JSON.stringify({
      floors: [
        { template: 'survey', name: '调研层', goal: '对比刹车控制方案', request: '比较三种轮足刹车策略与奖励设计，列出处' },
        { template: 'research', name: '研究层', goal: '调优刹车距离 < 0.5m', request: '按调研结论建刹车实验路线图并迭代训练' },
        { template: 'writing', name: '写作层', goal: '整理实验写论文', request: '结合调研出处与实验数据撰写 tita 刹车论文' },
      ],
    }),
    TOPIC_END,
  ].join('\n');
  const parsed = parseTopicPlan(aiOut, goal);
  assert.equal(parsed[0].request, '比较三种轮足刹车策略与奖励设计，列出处');
  assert.equal(parsed[1].request, '按调研结论建刹车实验路线图并迭代训练');
  assert.equal(parsed[2].request, '结合调研出处与实验数据撰写 tita 刹车论文');

  // Offline / malformed fallback never throws
  const offline = await planResearchTopic({ goal, who: () => ({ maker: null }) });
  assert.equal(offline.by, null);
  assert.deepEqual(offline.floors.map(f => f.template), ['survey', 'research', 'writing']);
});

test('FloorStore: supports inserting a floor between existing floors and topic blueprint lifecycle', () => {
  const dir = tmp();
  const folder = path.join(dir, 'tita');
  const store = new FloorStore(path.join(dir, 'floors.json'));
  assert.equal(BUILDING_PRESETS.research_topic.name, '研究课题');

  const draft = store.setTopicDraft(folder, '让 tita 刹车 < 0.5m 并写论文', fallbackTopicPlan('让 tita 刹车 < 0.5m 并写论文'));
  assert.equal(draft.length, 3);
  assert.ok(store.topicPending(folder));
  const [surveyId, researchId, writingId] = draft.map(f => f.id);

  // Insert a build floor between 2F research and 3F writing
  const [buildId] = store.add(folder, [{ template: 'build', goal: '把模型部署到真机遥控器' }], { after: researchId });
  const afterInsert = store.list(folder);
  assert.deepEqual(afterInsert.map(f => f.template), ['survey', 'research', 'build', 'writing']);
  assert.deepEqual(afterInsert.map(f => f.level), [1, 2, 3, 4]);
  // Removing the inserted shell floor restores the 3-floor order cleanly
  store.remove(folder, buildId);
  assert.deepEqual(store.list(folder).map(f => f.id), [surveyId, researchId, writingId]);

  // Confirm with a user edit on 2F
  const confirmed = store.confirmTopic(folder, { [researchId]: '用户微调后的研究层首条需求' });
  assert.equal(confirmed.firstFloorId, surveyId);
  assert.equal(store.topicPending(folder), null);
  assert.equal(store.floor(folder, surveyId).state, 'active');
  assert.equal(store.floor(folder, researchId).queuedRequest, '用户微调后的研究层首条需求');
  assert.equal(store.floor(folder, researchId).autoStart, true);
  assert.equal(store.floor(folder, writingId).autoStart, true);

  // Cancel works on an unconfirmed empty project
  const folder2 = path.join(dir, 'other');
  store.setTopicDraft(folder2, '测试撤销', fallbackTopicPlan('测试撤销'));
  assert.equal(store.cancelTopic(folder2), true);
  assert.equal(store.topicPending(folder2), null);
  assert.equal(store.list(folder2).length, 1);
  assert.equal(store.list(folder2)[0].virtual, true);
});

test('research topic end-to-end: one sentence -> 3 floors -> confirm -> survey conclusion auto-feeds research roadmap', async () => {
  const dir = tmp();
  const folder = path.join(dir, 'tita-brake');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'rewards.py'), 'BRAKE = 1.0\n');
  const handlers = new Map();
  const requests = [];
  const prompts = [];
  let seq = 0;

  const backend = () => ({
    async request(method, params) {
      if (method === 'request.list') return requests;
      if (method === 'request.submit_suggestions') {
        const existing = requests.find(r => r.message_id === params.message_id);
        if (existing) return [existing];
        const item = { id: 'req-' + (++seq), text: params.suggestions[0].text, message_id: params.message_id };
        requests.push(item);
        return [item];
      }
      if (method === 'request.get') return requests.find(r => r.id === params.request);
      assert.fail('unexpected backend method: ' + method);
    },
  });

  const runAI = async (provider, prompt) => {
    prompts.push({ provider, prompt });
    if (prompt.includes(TOPIC_START)) {
      return {
        tail: [
          TOPIC_START,
          JSON.stringify({
            floors: [
              { template: 'survey', name: '调研层', goal: '调研 tita 刹车方案', request: '调研 tita 1m/s 刹车奖励与基准' },
              { template: 'research', name: '研究层', goal: '实验验证 < 0.5m', request: '基于调研结论设计 tita 刹车路线图' },
              { template: 'writing', name: '写作层', goal: '撰写刹车论文', request: '基于调研与实验记录写论文' },
            ],
          }),
          TOPIC_END,
        ].join('\n'),
      };
    }
    if (prompt.includes('DOCUMENT_JSON')) {
      if (provider === 'claude') {
        return {
          output: '<<<DOCUMENT_JSON\n' + JSON.stringify({
            chosen: '分段速度衰减刹车奖励',
            options: [
              { title: '分段速度衰减刹车奖励', tradeoff: '刹车平顺且易复现' },
              { title: '纯最大反向力矩', tradeoff: '容易打滑侧翻' },
            ],
            reason: '实测可稳定压低刹车距离且不掉奖励',
            sources: ['IsaacLab-Tita-Brake-2026'],
          }) + '\nDOCUMENT_JSON>>>',
        };
      }
      return {
        output: '<<<DOCUMENT_JSON\n' + JSON.stringify({ pass: true, note: '出处与对比维度完整' }) + '\nDOCUMENT_JSON>>>',
      };
    }
    if (prompt.includes('ROADMAP_JSON')) {
      return '<<<ROADMAP_JSON\n' + JSON.stringify({
        goal: '让 tita 在 1 米/秒下刹车距离不超过 0.5 米',
        notes: '已采用调研层的分段速度衰减刹车奖励',
        thresholds: [{ key: 'brake_distance', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }],
        train: 'echo train',
        eval: 'echo eval',
      }) + '\nROADMAP_JSON>>>';
    }
    assert.fail('unexpected prompt: ' + prompt.slice(0, 120));
  };

  const b = register({
    handle: (ch, fn) => handlers.set(ch, fn),
    dataDir: dir,
    projectInfo: () => ({ folder }),
    backend,
    settings: { roles: { plan: 'claude' }, notesVault: () => null },
    runAI,
    secretOf: () => null,
    agents: () => [{ id: 'claude' }, { id: 'codex' }],
    critic: id => (id === 'claude' ? 'codex' : 'claude'),
    send: () => {},
    notify: () => {},
  });

  // 1. One sentence on an empty project -> 3 floors + 3 planned first requests
  await handlers.get('floors:plan-topic')('让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
  const beforeConfirm = await handlers.get('floors:list')();
  assert.ok(beforeConfirm.topicPending);
  assert.deepEqual(beforeConfirm.floors.map(f => f.template), ['survey', 'research', 'writing']);
  assert.ok(beforeConfirm.floors.every(f => typeof f.queuedRequest === 'string' && f.queuedRequest.length > 0));
  assert.equal(requests.length, 0, 'nothing runs before the user confirms');

  // 2. Confirm -> 1F survey starts, finishes, and automatically hands off to 2F research roadmap
  const confirmed = await handlers.get('floors:confirm-topic')({});
  assert.equal(confirmed.request, 'req-1');
  await b.documents.active.get('req-1')?.job;

  // Wait for auto-launched 2F research roadmap to finish drafting and pause at ask='roadmap'
  const researchFloor = b.floors.list(folder, requests.map(r => r.id)).find(f => f.template === 'research');
  assert.equal(researchFloor.state, 'active');
  assert.equal(researchFloor.requests.length, 1, '2F research floor automatically received its first request');
  const researchReqId = researchFloor.requests[0];
  await b.research.actives.get(researchReqId)?.done;

  const researchState = b.research.get(researchReqId);
  assert.ok(researchState.stairs && researchState.stairs.includes('分段速度衰减刹车奖励'));
  assert.ok(researchState.stairs.includes('IsaacLab-Tita-Brake-2026'));
  assert.equal(researchState.ask.kind, 'roadmap', 'roadmap drafted and waiting for user confirmation');
  const roadmapCall = prompts.find(p => p.prompt.includes('ROADMAP_JSON'));
  assert.ok(roadmapCall && roadmapCall.prompt.includes('分段速度衰减刹车奖励'), 'survey conclusion was injected into research roadmap prompt');
  assert.ok(roadmapCall.prompt.includes('IsaacLab-Tita-Brake-2026'), 'survey source was injected into research roadmap prompt');
});
