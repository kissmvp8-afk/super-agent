'use strict';
// Real-time AI work & judgment progress: fieldReview live sub-steps/basis, collision/followup non-regression,
// floorSteps live propagation across all templates, neighborhood forwarding, floorPrompt live binding, and privacy filtering.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { floorSteps } = require('../src/floor-steps');
const { buildingBrief } = require('../src/neighborhood');
const { liveProgress } = require('../src/project-live-progress');
const floorTalk = require('../src/floor-talk');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');
const { role } = require('../src/roles');

test('fieldLines keeps 判断值不值得做 doing on collision and followupPhase without regressing to todo', () => {
  const key = '/p\nf-collision-' + Math.random();
  const runAt = (field, now) => floorSteps({
    template: 'survey',
    key,
    now,
    rooms: [{ id: 's1', text: '机器人湿滑地面制动', running: true, document: { status: 'running', step: 'draft', field } }],
  });

  const t0 = 1_000_000;
  const sFind = runAt({ status: 'running', stage: 'find', live: { step: '并行检索论文库、平台与联网来源', basis: '依据：检索词「wet braking」' } }, t0);
  assert.deepEqual(sFind.steps.slice(0, 2).map(x => x.state), ['doing', 'todo']);
  assert.equal(sFind.steps[0].live.step, '并行检索论文库、平台与联网来源');

  const sJudge = runAt({
    status: 'running', stage: 'judge', read: 6, total: 8,
    live: { step: '主判断与四维价值评估', basis: '依据：已读 6 篇论文（全文 4 篇）', who: 'ChatGPT（Codex）' },
  }, t0 + 10_000);
  assert.deepEqual(sJudge.steps.slice(0, 2).map(x => x.state), ['done', 'doing']);
  assert.equal(sJudge.steps[1].name, '判断值不值得做');
  assert.equal(sJudge.steps[1].since, t0 + 10_000);

  // followupPhase keeps 判断值不值得做 doing (even if legacy followup array existed or followupPhase=true)
  const sFollow = runAt({
    status: 'running', stage: 'judge', followupPhase: true, read: 7, total: 9,
    live: { step: '按点评缺口补充检索与重评', basis: '依据：点评指出缺口（wet slip），补查后重新评估' },
  }, t0 + 20_000);
  assert.deepEqual(sFollow.steps.slice(0, 2).map(x => x.state), ['done', 'doing']);
  assert.equal(sFollow.steps[1].since, t0 + 10_000, 'timing must not reset during followup');
  assert.equal(sFollow.steps[1].live.step, '按点评缺口补充检索与重评');

  // collision stage must NOT regress 判断值不值得做 back to todo
  const sCollision = runAt({
    status: 'running', stage: 'collision', read: 7, total: 9,
    live: { step: '不限年份撞车检查', basis: '依据：命中 4 篇相近候选，由 Claude 逐篇比对是否已做过/重叠/不同', who: 'Claude' },
  }, t0 + 30_000);
  assert.deepEqual(sCollision.steps.slice(0, 2).map(x => x.state), ['done', 'doing']);
  assert.equal(sCollision.steps[1].since, t0 + 10_000, 'timing must not reset during collision');
  assert.equal(sCollision.steps[1].live.step, '不限年份撞车检查');
  assert.match(sCollision.steps[1].live.basis, /命中 4 篇相近候选/);
});

test('fieldReview emits structured real-time live sub-steps and basis across trend, assess, critic, followup, collision, and gate', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-field-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);

  const searches = [];
  t.mock.method(fp, 'find', async args => {
    searches.push(args);
    const n = searches.length;
    return {
      papers: [{
        title: n === 3 ? 'Old identical wet braking' : 'Wet braking study ' + n,
        link: 'https://example.org/paper-' + n,
        year: n === 3 ? 2012 : 2025,
        abstract: 'Measured robot wet-floor braking performance.',
      }],
      found: 1, down: [], downDetails: [], webSources: [],
    };
  });
  t.mock.method(fp, 'studyInPasses', async ({ papers, onRead }) => {
    onRead?.(papers.length, papers.length);
    return papers.map(p => ({
      ...p, depth: '全文', excerpt: 'Measured robot wet-floor braking performance.',
      method: 'MPC', data: 'wet floor', result: 'Measured robot wet-floor braking performance.',
      limits: '未测传感器延迟', found: ['OpenAlex'], reading: { action: 'read', reason: '直接相关' },
    }));
  });
  t.mock.method(sources, 'searchMultiPlatform', async args => ({
    topic: sources.classifyTopic('', { kind: args.platformQueries?.kind }),
    items: [{ title: 'braking-sim', link: 'https://github.com/org/braking-sim', kind: 'code', source: 'GitHub', abstract: 'Sim code' }],
    diagnostics: [], counterLinks: [],
  }));
  t.mock.method(sources, 'readFoundSources', async () => {});
  t.mock.method(sources, 'fetchRepoReadme', async () => ({ excerpt: 'Install and run sim.' }));

  const marked = (tag, data) => ({ output: '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>' });
  const dims = score => ({
    novelty: { score, reason: '有新意', nearest: [{ ref: '[1]', diff: '补测延迟' }] },
    significance: { score, reason: '制动安全重要', refs: ['[1]'] },
    feasibility: { score, reason: '本地可仿真', refs: ['[1]'] },
    scoop: { score, reason: '近期无同类', refs: ['[1]'] },
    contribution: '湿滑地面传感器延迟补偿制动控制',
    collisionQueries: ['wet floor braking sensor delay robot'],
  });
  const criticDims = score => ({
    novelty: { score, reason: '认可' },
    significance: { score, reason: '认可' },
    feasibility: { score, reason: '认可' },
    scoop: { score, reason: '认可' },
  });

  const { register } = require('../src/floor-actions');
  const b = register({
    dataDir: dir,
    handle() {},
    projectInfo: () => ({ folder }),
    backend: () => ({ request: async () => [] }),
    fetcher: async url => {
      if (String(url).includes('group_by=publication_year')) {
        return { ok: true, json: async () => ({ group_by: [{ key: '2022', count: 10 }, { key: '2023', count: 15 }, { key: '2024', count: 20 }, { key: '2025', count: 30 }] }) };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    },
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], surveyPapers: 12, notesVault: () => null },
    agents: () => ['codex', 'claude'].map(id => ({ id })),
    critic: p => (p === 'codex' ? 'claude' : 'codex'),
    secretOf: () => null, notify() {}, send() {},
    expertServices: { offline: () => false },
    runAI: async (_provider, prompt) => {
      if (prompt.includes('SURVEY_PLAN_JSON')) {
        const q = searches.length === 0 ? 'wet floor braking' : 'braking sensor delay';
        return marked('SURVEY_PLAN_JSON', {
          action: 'search', reason: '按湿滑制动和延迟补查', kind: 'academic',
          queries: [q], counterQueries: [], webQueries: [],
          platformQueries: { code: [], model: [], dataset: [], pitfall: [] },
          indexes: ['openalex'], platforms: [], since: 2023, limit: 4, snowball: false,
        });
      }
      if (prompt.includes('COLLISION_JSON')) {
        return marked('COLLISION_JSON', [
          { n: 1, relation: 'overlap', reason: '部分重叠' },
          { n: 2, relation: 'different', reason: '工况不同' },
        ]);
      }
      if (prompt.includes('FIELD_JSON')) {
        return marked('FIELD_JSON', {
          landscape: '已有湿地面制动研究 [1]', done: [], gaps: ['传感器延迟未测 [1]'],
          verdict: 'worth', reason: '有明确空白', suggestion: '', value: dims(4),
        });
      }
      if (prompt.includes('CRITIQUE_JSON')) {
        const isFirst = searches.length === 1;
        return marked('CRITIQUE_JSON', {
          agree: !isFirst,
          note: isFirst ? '建议补查传感器延迟' : '补查后核对通过',
          missingQueries: isFirst ? ['braking sensor delay'] : [],
          value: criticDims(4),
        });
      }
      throw Error('unexpected prompt: ' + prompt.slice(0, 80));
    },
  });

  // Capture every field state saved during fieldFirst
  const snapshots = [];
  const origSave = b.documents.save.bind(b.documents);
  b.documents.save = st => {
    origSave(st);
    if (st.field) snapshots.push(structuredClone(st.field));
  };

  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey');
  b.documents.create(folder, 'survey', 'survey', '湿滑地面机器人制动控制');
  const state = b.documents.get('survey');

  assert.equal(await b.documents.fieldFirst(state, new AbortController().signal), true);

  const runningLiveSteps = snapshots.filter(f => f.status === 'running' && f.live?.step).map(f => ({
    stage: f.stage,
    step: f.live.step,
    basis: f.live.basis,
    who: f.live.who,
    trailIds: (f.live.trail || []).map(x => x.id),
    followupField: f.followup,
  }));

  // Verify all key sub-steps emitted with informative basis
  assert.ok(runningLiveSteps.some(x => x.stage === 'find' && x.step === '安排查证路线'));
  assert.ok(runningLiveSteps.some(x => x.stage === 'find' && x.step === '并行检索论文库、平台与联网来源' && /OpenAlex/.test(x.basis)));
  assert.ok(runningLiveSteps.some(x => x.stage === 'read' && x.step === '筛选候选文献'));
  assert.ok(runningLiveSteps.some(x => x.stage === 'read' && x.step === '精读文献与核对实测' && /已读/.test(x.basis)));
  assert.ok(runningLiveSteps.some(x => x.stage === 'judge' && x.step === '查方向近年发文趋势' && /OpenAlex/.test(x.basis)));
  assert.ok(runningLiveSteps.some(x => x.stage === 'judge' && x.step.startsWith('主判断与四维价值评估') && /已读 \d+ 篇论文.*全文 \d+ 篇/.test(x.basis) && /平台\/开源线索 1 条/.test(x.basis)));
  assert.ok(runningLiveSteps.some(x => x.stage === 'judge' && x.step === '独立点评唱反调与复核' && x.who === 'Claude'));
  // Followup ran with real onRead, stayed in judge stage, and did NOT set array `followup`
  assert.ok(runningLiveSteps.some(x => x.stage === 'judge' && x.step === '按点评缺口补充检索与重评' && /补读 1\/1 篇/.test(x.basis)));
  assert.ok(runningLiveSteps.every(x => x.followupField === undefined), 'must never set s.field.followup array during running');
  // Collision emitted search + judgment under collision stage without regressing floorSteps
  const colEvents = runningLiveSteps.filter(x => x.stage === 'collision');
  assert.ok(colEvents.length >= 2, 'collision emits both search and critic comparison updates');
  assert.ok(colEvents.some(x => /湿滑地面传感器延迟补偿制动控制/.test(x.basis)));
  assert.ok(colEvents.some(x => /命中 \d+ 篇相近候选/.test(x.basis)));
  // Gate emitted
  assert.ok(runningLiveSteps.some(x => x.stage === 'judge' && x.step === '汇总选题价值关口'));

  // Every running judge/collision snapshot maps to 判断值不值得做 = 'doing'
  for (const snap of snapshots.filter(f => f.status === 'running' && (f.stage === 'judge' || f.stage === 'collision'))) {
    const out = floorSteps({ template: 'survey', rooms: [{ id: 'survey', text: '湿滑制动', running: true, document: { status: 'running', step: 'draft', field: snap } }] });
    assert.equal(out.steps[0].state, 'done');
    assert.equal(out.steps[1].state, 'doing');
    assert.ok(out.steps[1].live?.step);
    assert.ok(out.steps[1].live?.basis);
  }

  // Finalized state clears temporary running live while preserving value/critic/collision/gate/trend
  assert.equal(state.field.status, 'done');
  assert.equal(state.field.live, undefined);
  assert.equal(state.field.valueGate.pass, true);
  assert.ok(state.field.value && state.field.criticValue && state.field.collision && state.field.trend.length);

  // Completed floorSteps still summarizes judgment basis/scores/critic/collision/gate in live + facts
  const doneOut = floorSteps({ template: 'survey', rooms: [{ id: 'survey', text: '湿滑制动', running: false, document: state }] });
  const judgeStep = doneOut.steps.find(x => x.name.startsWith('判断值不值得做'));
  assert.ok(judgeStep.live);
  assert.match(judgeStep.live.basis, /主评：新颖性 4分/);
  assert.match(judgeStep.live.basis, /点评：新颖性 4分/);
  assert.match(judgeStep.live.basis, /价值关口通过/);
  assert.ok(judgeStep.live.trail.some(x => x.id === 'collision' && x.state === 'done'));
});

test('floorSteps merges live room.activity across field, survey, research, writing, and build steps', () => {
  // 1) Survey field judge step merges liveAction from activeOfficeSteps
  const fieldOut = floorSteps({
    template: 'survey',
    rooms: [{
      id: 's1', text: '调研', running: true,
      document: {
        status: 'running', step: 'draft',
        field: {
          status: 'running', stage: 'judge', read: 5, total: 6,
          live: { step: '主判断与四维价值评估', basis: '依据：已读 5 篇论文', who: 'ChatGPT（Codex）', updatedAt: 1000 },
        },
      },
      activity: [{ step: 'plan', name: '判断值不值得做', provider: 'codex', liveAction: '思考与整理判断中', updatedAt: 2000 }],
    }],
  });
  assert.equal(fieldOut.steps[1].live.step, '主判断与四维价值评估');
  assert.equal(fieldOut.steps[1].live.action, '思考与整理判断中');
  assert.equal(fieldOut.steps[1].live.updatedAt, 2000);

  // 2) Survey 比较方案 / 独立复核 step
  const cmpOut = floorSteps({
    template: 'survey',
    rooms: [{
      id: 's2', text: '比较控制方案', running: true,
      document: { status: 'running', step: 'review', field: { status: 'done', read: 8, fulltext: 5, verdict: 'worth', reason: 'ok' } },
      activity: [{ step: 'review', name: '独立复核', provider: 'claude', liveAction: '正在看文件：notes.md', updatedAt: 3000 }],
    }],
  });
  const revStep = cmpOut.steps.find(x => x.name === '独立复核');
  assert.equal(revStep.state, 'doing');
  assert.equal(revStep.live.step, '独立复核');
  assert.equal(revStep.live.action, '正在看文件：notes.md');
  assert.equal(revStep.live.who, 'Claude');
  assert.match(revStep.live.basis, /独立复核 AI/);

  // 3) Research step
  const resOut = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r1', text: '缩短刹车距离', running: true,
      research: { roadmap: {}, confirmed: true, status: 'running', rounds: [{ n: 1, step: 'analyze' }] },
      activity: [{ step: 'analyze', name: '写结论', provider: 'claude', liveAction: '思考与整理判断中', updatedAt: 4000 }],
    }],
  });
  const anStep = resOut.steps.find(x => x.name === '写结论');
  assert.equal(anStep.live.action, '思考与整理判断中');
  assert.match(anStep.live.basis, /达标门槛/);

  // 4) Writing paper chapter does NOT leak chapter title into live.step or progressLabel
  const wOut = floorSteps({
    template: 'writing',
    rooms: [{
      id: 'w1', text: '写论文', running: true,
      document: { status: 'running', paper: { index: 0, sections: [{ title: '/secret/private-chapter' }] } },
      activity: [{ step: '0-draft', name: '/secret/private-chapter', provider: 'claude', liveAction: '思考与整理判断中', updatedAt: 5000 }],
    }],
  });
  assert.equal(wOut.steps[0].live.step, '起草定稿');
  assert.doesNotMatch(wOut.steps[0].live.step + ' ' + wOut.steps[0].live.basis, /secret|private-chapter/);
});

test('neighborhood forwards v.activity into floorSteps and uses live field step in room words', () => {
  const brief = buildingBrief({
    floors: [{ id: 'f1', level: 1, name: '调研层', template: 'survey', state: 'active', requests: ['r1'] }],
    views: [{
      id: 'r1', text: '湿滑制动调研', words: '正在准备报告',
      activity: [{ step: 'field-critic', name: '点评领域现状', provider: 'claude', liveAction: '思考与整理判断中', updatedAt: 9999 }],
    }],
    goal: '研究湿滑制动',
    document: () => ({
      status: 'running', step: 'draft',
      field: {
        status: 'running', stage: 'judge', read: 4, total: 6,
        live: { step: '独立点评唱反调与复核', basis: '依据：由 Claude 独立核查引用出处并四维打分', who: 'Claude' },
      },
    }),
    research: () => null,
    running: () => true,
  });
  const floor = brief.floors[0];
  assert.equal(floor.rooms[0].words, '判断值不值得做 · 独立点评唱反调与复核');
  const judgeStep = floor.steps.steps.find(x => x.name === '判断值不值得做');
  assert.equal(judgeStep.live.action, '思考与整理判断中');
  assert.equal(judgeStep.live.step, '独立点评唱反调与复核');
});

test('floorPrompt exposes live sub-step/basis/action and live :::steps floor binding instruction', () => {
  const steps = floorSteps({
    template: 'survey',
    rooms: [{
      id: 'req-42', text: '湿滑制动', running: true,
      document: {
        status: 'running', step: 'draft',
        field: {
          status: 'running', stage: 'judge', read: 6, total: 6,
          live: {
            step: '主判断与四维价值评估',
            basis: '依据：已读 6 篇论文（全文 4 篇）；按四维价值评估',
            who: 'ChatGPT（Codex）',
            trail: [
              { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '近一年增 20%' },
              { id: 'assess', label: '主判断与四维价值评估', state: 'doing' },
              { id: 'collision', label: '不限年份撞车检查', state: 'todo' },
            ],
          },
        },
      },
      activity: [{ step: 'plan', name: '判断值不值得做', provider: 'codex', liveAction: '思考与整理判断中' }],
    }],
  });
  const prompt = floorTalk.floorPrompt({
    projectName: 'tita',
    floor: { id: 'f-survey', name: '调研层', level: 1, goal: '摸清湿滑制动现状' },
    view: { rooms: [{ id: 'req-42', text: '湿滑制动', words: '判断值不值得做 · 主判断与四维价值评估' }], steps },
    open: [{ id: 'req-42', text: '湿滑制动' }],
    userMessage: '现在判断到哪一步了？根据什么判断？',
  });
  assert.match(prompt, /当前子步：主判断与四维价值评估/);
  assert.match(prompt, /实时动作：思考与整理判断中/);
  assert.match(prompt, /依据：已读 6 篇论文（全文 4 篇）/);
  assert.match(prompt, /:::steps <标题> floor=f-survey request=req-42/);
  assert.match(floorTalk.plainStatus({ steps }), /主判断与四维价值评估/);
  assert.match(role('answers'), /floor=楼层编号/);
});

test('project-live-progress attaches safe live substep/basis and strips private paths, secrets, floor names, chapter and experiment titles', () => {
  const safeFloor = {
    id: 'f-survey',
    template: 'survey',
    name: '/fixture-private/floor-name',
    rooms: [{ id: 's1' }],
    steps: floorSteps({
      template: 'survey',
      rooms: [{
        id: 's1', text: 't', running: true,
        document: {
          status: 'running', step: 'draft',
          field: {
            status: 'running', stage: 'judge', read: 5, total: 6,
            live: {
              step: '主判断与四维价值评估',
              basis: '依据：已读 5 篇论文（全文 3 篇）、平台/开源线索 2 条；按新颖性/重要性/可行性/被抢先风险与 FINER/Miles 评估（1/2，参考 https://example.org/a/b）',
            },
          },
        },
      }],
    }),
  };
  const leakyFloor = {
    id: 'f-writing',
    template: 'writing',
    name: '/fixture-private/floor-name',
    rooms: [{ id: 'w1' }],
    steps: {
      request: 'w1',
      title: '论文',
      steps: [{
        name: '写「机密章节标题」',
        state: 'doing',
        progressLabel: '起草定稿',
        part: 'chapter:0',
        live: {
          step: '查看/Users/alice/secret.py',
          basis: '依据：机密章节标题 api_key=supersecret',
        },
      }],
    },
  };
  const cjkPathFloor = {
    id: 'f-survey-2',
    template: 'survey',
    name: '调研层',
    rooms: [{ id: 's2' }],
    steps: {
      request: 's2',
      title: '调研',
      steps: [{
        name: '判断值不值得做',
        state: 'doing',
        live: {
          step: 'path:/home/alice/secret.json',
          basis: '路径：/Users/alice/project/data.csv',
        },
      }],
    },
  };
  const expTitleFloor = {
    id: 'f-research',
    template: 'research',
    name: '研究层',
    rooms: [{ id: 'r1' }],
    steps: {
      request: 'r1',
      title: '第 2 轮 · 私密客户项目实验',
      steps: [{
        name: '试「私密实验方向」',
        state: 'doing',
        live: {
          step: '正在执行私密实验方向',
          basis: '围绕私密客户项目实验分析结果',
        },
      }],
    },
  };
  const rows = liveProgress([], [safeFloor, leakyFloor, cjkPathFloor, expTitleFloor]);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].name, '判断值不值得做');
  assert.equal(rows[0].substep, '主判断与四维价值评估');
  assert.match(rows[0].basis, /平台\/开源线索 2 条.*新颖性\/重要性\/可行性.*FINER\/Miles.*1\/2.*https:\/\/example\.org\/a\/b/);
  assert.equal(rows[1].name, '起草定稿');
  assert.equal(rows[1].substep, undefined);
  assert.equal(rows[1].basis, undefined);
  assert.equal(rows[2].name, '判断值不值得做');
  assert.equal(rows[2].substep, undefined);
  assert.equal(rows[2].basis, undefined);
  assert.equal(rows[3].substep, undefined);
  assert.equal(rows[3].basis, undefined);
  assert.doesNotMatch(JSON.stringify(rows), /fixture-private|机密章节标题|私密实验方向|私密客户项目实验|alice|supersecret|data\.csv/);
});

test('Improvement #1: ProjectStore.buildRollingContext surfaces floor live sub-steps, judgment basis, and :::steps floor= binding hint without altering omitted-floors output', () => {
  const { ProjectStore } = require('../src/project-store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coord-live-floors-'));
  try {
    const store = new ProjectStore(path.join(dir, 'projects-coord.json'));
    const folder = '/tmp/proj-live-ctx';
    store.appendMessage(folder, { role: 'user', text: '调研层现在到哪一步了？' });

    const baseline = store.buildRollingContext(folder, { query: '调研进度' });
    assert.doesNotMatch(baseline, /各楼层当前步骤与实时判断/);
    assert.equal(store.buildRollingContext(folder, { query: '调研进度', floors: [] }), baseline);

    const surveySteps = floorSteps({
      template: 'survey',
      rooms: [{
        id: 'req-survey-1', text: '湿滑制动调研', running: true,
        document: {
          status: 'running', step: 'draft',
          field: {
            status: 'running', stage: 'judge', read: 6, total: 8,
            live: { step: '主判断与四维价值评估', basis: '依据：已读 6 篇论文（全文 4 篇）', who: 'ChatGPT（Codex）' },
          },
        },
        activity: [{ step: 'plan', name: '判断值不值得做', provider: 'codex', liveAction: '思考与整理判断中' }],
      }],
    });
    const researchSteps = floorSteps({
      template: 'research',
      rooms: [{
        id: 'req-res-2', text: '缩短刹车距离', running: true,
        research: {
          roadmap: { goal: '刹车距离 <= 0.5 米', thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }] },
          confirmed: true, status: 'running',
          rounds: [{ n: 2, step: 'run', trace: { seed: 42 }, data: { settings: { lr: 0.001 } } }],
        },
      }],
    });
    const doneSteps = floorSteps({
      template: 'survey',
      rooms: [{
        id: 'req-done-0', text: '前期摸底', done: true,
        document: {
          status: 'done', step: 'publish', author: 'claude',
          field: { status: 'done', read: 5, fulltext: 3, verdict: 'worth', reason: '可行' },
          draft: { options: [{ title: '方案A' }, { title: '方案B' }], chosen: '方案A', sources: ['S1', 'S2'] },
        },
      }],
    });

    const ctx = store.buildRollingContext(folder, {
      query: '调研进度',
      floors: [
        { id: 'f-done', name: '前期层', state: 'done', steps: doneSteps },
        { id: 'f-shell', name: '待建层', state: 'shell', steps: null },
        { id: 'f-survey', name: '调研层', state: 'active', steps: surveySteps },
        { id: 'f-research', name: '研究层', state: 'active', steps: researchSteps },
      ],
    });

    assert.match(ctx, /【各楼层当前步骤与实时判断】/);
    assert.match(ctx, /\[floor=f-survey request=req-survey-1\] 调研层：判断值不值得做（在做）/);
    assert.match(ctx, /当前子步：主判断与四维价值评估/);
    assert.match(ctx, /负责：ChatGPT（Codex）/);
    assert.match(ctx, /实时动作：思考与整理判断中/);
    assert.match(ctx, /依据：已读 6 篇论文（全文 4 篇）/);
    assert.match(ctx, /\[floor=f-research request=req-res-2\] 研究层：跑训练（在做）/);
    assert.match(ctx, /第 2 轮/);
    assert.match(ctx, /\[floor=f-done request=req-done-0\] 前期层：/);
    assert.doesNotMatch(ctx, /f-shell|待建层/);
    assert.ok(ctx.indexOf('f-survey') < ctx.indexOf('f-done'), 'active floors rank ahead of finished floors');
    assert.match(ctx, /:::steps <标题> floor=<楼层id> request=<任务id>/);
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
    assert.match(mainSrc, /projectBrief\(project\.folder,\s*requests,\s*false,\s*false,\s*false\)[\s\S]{0,300}buildRollingContext\(project\.folder,[\s\S]{0,300}\bfloors\b/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Improvement #3: rich concrete live.basis for Survey draft/review, Research steps, and Writing steps with privacy and timing guarantees', () => {
  // A) Survey 比较方案 (doing + revision + done) and 独立复核 (doing)
  const surveyDoing = floorSteps({
    template: 'survey',
    rooms: [{
      id: 's-draft', text: '湿滑制动比较', running: true,
      document: {
        status: 'running', step: 'draft', drafts: 1, author: 'codex',
        feedback: '补强与经典 PID 的量化对比',
        deep: { status: 'done', by: 'gemini' },
        field: {
          status: 'done', read: 10, fulltext: 6, verdict: 'worth',
          repos: [{ title: 'sim-a' }, { title: 'sim-b' }],
          value: { novelty: { score: 4 }, significance: { score: 5 }, feasibility: { score: 4 }, scoop: { score: 4 } },
        },
      },
    }],
  });
  const cmpDoing = surveyDoing.steps.find(x => x.name.startsWith('比较方案'));
  assert.equal(cmpDoing.state, 'doing');
  assert.equal(cmpDoing.live.step, '修订比较方案（第 2 稿）');
  assert.match(cmpDoing.live.basis, /已读 10 篇论文（全文 6 篇）/);
  assert.match(cmpDoing.live.basis, /方向判断「值得做」/);
  assert.match(cmpDoing.live.basis, /已纳入深度研究报告/);
  assert.match(cmpDoing.live.basis, /开源\/平台线索 2 条/);
  assert.match(cmpDoing.live.basis, /新颖性 4分/);
  assert.match(cmpDoing.live.basis, /第 2 稿修订/);

  const surveyRev = floorSteps({
    template: 'survey',
    rooms: [{
      id: 's-rev', text: '湿滑制动复核', running: true,
      document: {
        status: 'running', step: 'review', drafts: 2, author: 'codex', reviewRedos: 1,
        field: { status: 'done', read: 9, fulltext: 5, verdict: 'worth' },
        draft: { options: [{ title: 'MPC' }, { title: 'PID' }, { title: 'RL' }], chosen: 'MPC', sources: ['S1', 'S2', 'S3', 'S4'] },
      },
      activity: [{ step: 'review', name: '独立复核', provider: 'claude', liveAction: '核对出处原文', updatedAt: 7000 }],
    }],
  });
  const cmpDone = surveyRev.steps.find(x => x.name === '比较方案');
  assert.equal(cmpDone.state, 'done');
  assert.match(cmpDone.live.basis, /已读 9 篇论文（全文 5 篇）/);
  assert.match(cmpDone.live.basis, /对比 3 个候选方案/);
  assert.match(cmpDone.live.basis, /推荐「MPC」/);
  assert.match(cmpDone.live.basis, /引用 4 条可核对出处/);

  const revStep = surveyRev.steps.find(x => x.name === '独立复核');
  assert.equal(revStep.state, 'doing');
  assert.equal(revStep.live.who, 'Claude');
  assert.equal(revStep.live.action, '核对出处原文');
  assert.match(revStep.live.basis, /独立复核 AI 逐项核对调研草案、引用出处与方案对照缺口/);
  assert.match(revStep.live.basis, /3 个候选方案与4 条引用出处/);
  assert.match(revStep.live.basis, /已读 9 篇材料（全文 5 篇）/);
  assert.match(revStep.live.basis, /第 2 轮复核/);

  // B) Research active steps + strict non-leakage of commands, machine names, and local paths
  const baseRoadmap = {
    goal: '缩短湿滑地面刹车距离',
    train: 'python /Users/alice/secret/train.py --host gpu-secret-box',
    eval: 'bash /Users/alice/secret/eval.sh',
    hypothesis: { claim: '前馈补偿可降低传感器延迟抖动' },
    thresholds: [{ key: 'brake_m', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }],
    targetSeeds: 3,
  };
  const prevDoneRound = { n: 1, title: '基线控制', step: 'decided', verdict: [{ key: 'brake_m', label: '刹车距离', value: 0.62, target: 0.5, op: '<=', pass: false }] };

  const resRoadmap = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r0', text: '刹车', running: true,
      research: {
        goal: '缩短湿滑地面刹车距离', roadmap: null, confirmed: false, status: 'running', machine: 'gpu-secret-box',
        evidenceReview: { step: 'roadmap', questions: ['q1', 'q2'] }, rounds: [],
      },
    }],
  });
  assert.equal(resRoadmap.steps[0].state, 'doing');
  assert.match(resRoadmap.steps[0].live.basis, /缩短湿滑地面刹车距离/);
  assert.match(resRoadmap.steps[0].live.basis, /待核对 2 项文献依据/);
  assert.doesNotMatch(JSON.stringify(resRoadmap.steps[0].live), /train\.py|eval\.sh|alice|gpu-secret-box/);

  const resMock = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r0m', text: '刹车', running: false,
      research: { roadmap: baseRoadmap, confirmed: false, status: 'waiting', ask: { kind: 'roadmap' }, machine: 'gpu-secret-box', rounds: [] },
      activity: [{ step: 'mock-review', name: '立项模拟预审', provider: 'claude', liveAction: '核查实验协议漏洞' }],
    }],
  });
  assert.equal(resMock.steps[1].state, 'wait');
  assert.equal(resMock.steps[1].live.step, '立项模拟预审');
  assert.match(resMock.steps[1].live.basis, /刹车距离 <= 0\.5 米/);
  assert.doesNotMatch(JSON.stringify(resMock.steps[1].live), /train\.py|eval\.sh|alice|gpu-secret-box/);

  const resChange = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r1', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running', machine: 'gpu-secret-box', best: 1,
        rounds: [prevDoneRound, {
          n: 2, title: '前馈增益调整', step: 'change', returns: 1,
          plan: { title: '前馈增益调整', what: '将前馈系数 k_ff 从 0.2 调到 0.4' },
          data: { settings: { lr: 0.001, checkpoint: '/Users/alice/ckpt.pt' } },
          review: { verdict: 'fix', problems: ['缺少限幅保护'] },
        }],
      },
    }],
  });
  const stChange = resChange.steps.find(x => x.name === '改配置');
  assert.match(stChange.live.basis, /第 2 轮/);
  assert.match(stChange.live.basis, /将前馈系数 k_ff 从 0\.2 调到 0\.4/);
  assert.match(stChange.live.basis, /lr 0\.001/);
  assert.match(stChange.live.basis, /第 2 次修订/);
  assert.match(stChange.live.basis, /回应复核 1 项问题/);
  assert.doesNotMatch(stChange.live.basis, /ckpt\.pt|alice|train\.py|gpu-secret-box/);

  const resReview = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r2', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running', machine: 'gpu-secret-box',
        rounds: [prevDoneRound, {
          n: 2, title: '前馈增益调整', step: 'review',
          change: { by: 'codex', summary: '修改 src/secret/ctrl.py 里增益', files: ['/Users/alice/repo/ctrl.py', 'src/config.yaml'] },
        }],
      },
    }],
  });
  const stReview = resReview.steps.find(x => x.name === '审改动');
  assert.match(stReview.live.basis, /涉及 2 个文件/);
  assert.match(stReview.live.basis, /独立于改动方 Codex/);
  assert.doesNotMatch(stReview.live.basis, /ctrl\.py|config\.yaml|alice|gpu-secret-box/);

  const resRun = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r3', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running', machine: 'gpu-secret-box', best: 1,
        rounds: [prevDoneRound, { n: 2, step: 'run', trace: { seed: 42 }, data: { settings: { lr: 0.001, horizon: 20 } } }],
      },
    }],
  });
  const stRun = resRun.steps.find(x => x.name === '跑训练');
  assert.match(stRun.live.basis, /第 2 轮/);
  assert.match(stRun.live.basis, /种子 42/);
  assert.match(stRun.live.basis, /目标复现 3 个种子/);
  assert.match(stRun.live.basis, /lr 0\.001 · horizon 20/);
  assert.doesNotMatch(stRun.live.basis, /train\.py|gpu-secret-box|alice/);

  const resCritique = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r4', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running', best: 1,
        rounds: [prevDoneRound, {
          n: 2, step: 'critique',
          verdict: [{ key: 'brake_m', label: '刹车距离', value: 0.44, target: 0.5, op: '<=', pass: true }],
          conclusion: { by: 'claude', text: '达标', options: [{ title: '复现种子' }, { title: '消融' }] },
        }],
      },
    }],
  });
  const stCritique = resCritique.steps.find(x => x.name === '挑毛病');
  assert.match(stCritique.live.basis, /独立于结论方 Claude/);
  assert.match(stCritique.live.basis, /刹车距离 0\.44/);
  assert.match(stCritique.live.basis, /2 个下轮候选方向/);

  const resClaim = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r5', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running',
        evidenceReview: { step: 'analyze', questions: ['q1', 'q2', 'q3'] },
        rounds: [prevDoneRound, { n: 2, step: 'analyze' }],
      },
      activity: [{ step: 'claim-check', name: '核对文献依据', provider: 'claude', liveAction: '核对论文实测条件' }],
    }],
  });
  const stClaim = resClaim.steps.find(x => x.name === '写结论');
  assert.equal(stClaim.live.step, '核对文献依据');
  assert.match(stClaim.live.basis, /核查 3 项待确认依据/);

  const resFork = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r6', text: '刹车', running: true,
      research: {
        roadmap: baseRoadmap, confirmed: true, status: 'running',
        rounds: [prevDoneRound, {
          n: 2, step: 'fork',
          fork: {
            factors: [{ name: '奖励权重', why: '分离惩罚与速度项影响' }],
            children: [
              { id: 'c1', factor: '奖励权重', title: '高惩罚', done: true },
              { id: 'c2', factor: '奖励权重', title: '中惩罚', step: 'run' },
            ],
          },
        }],
      },
    }],
  });
  const stFactor = resFork.steps.find(x => x.factor === '奖励权重');
  assert.equal(stFactor.live.step, '按影响因素分开试');
  assert.match(stFactor.live.basis, /并行 2 个方向（已完成 1\/2）/);
  assert.match(stFactor.live.basis, /分离惩罚与速度项影响/);

  // C) Writing active steps (chapter draft/review, whole-paper review) with zero chapter title leakage
  const paperEvidence = { sources: ['S1', 'S2', 'S3', 'S4'], facts: { F1: '0.44m', F2: '0.62m', F3: '3 seeds' }, ablations: [{ id: 'a1' }] };
  const wDraft = floorSteps({
    template: 'writing',
    rooms: [{
      id: 'w-draft', text: '写论文', running: true,
      document: {
        status: 'running',
        paper: {
          index: 1,
          evidence: paperEvidence,
          sections: [
            { title: '机密引言标题', body: '已写[[S1]]', reviewer: 'claude', proofIdentity: 'id1' },
            { title: '机密方法章节', attempt: 1, feedback: '请补充机密方法章节消融说明', previousBody: '旧段' },
            { title: '机密实验章节' },
          ],
        },
      },
    }],
  });
  assert.equal(wDraft.steps[1].live.step, '起草定稿');
  assert.match(wDraft.steps[1].live.basis, /第 2\/3 章/);
  assert.match(wDraft.steps[1].live.basis, /第 2 稿修订/);
  assert.match(wDraft.steps[1].live.basis, /按前轮审稿退回意见修订/);
  assert.match(wDraft.steps[1].live.basis, /可引 4 条核验出处/);
  assert.match(wDraft.steps[1].live.basis, /核准实测 3 条/);
  assert.doesNotMatch(wDraft.steps[1].live.step + ' ' + wDraft.steps[1].live.basis, /机密方法章节|机密引言标题/);
  const liveRows = liveProgress([], [{ id: 'f-w', template: 'writing', name: '写作层', rooms: [{ id: 'w-draft' }], steps: wDraft }]);
  assert.equal(liveRows[0].name, '起草定稿');
  assert.match(liveRows[0].basis, /第 2\/3 章/);
  assert.doesNotMatch(JSON.stringify(liveRows), /机密方法章节|机密引言标题/);

  const wReview = floorSteps({
    template: 'writing',
    rooms: [{
      id: 'w-rev', text: '写论文', running: true,
      document: {
        status: 'running',
        paper: {
          index: 0,
          evidence: paperEvidence,
          sections: [{ title: '机密实验章节', attempt: 1, author: 'codex', body: '实测 {{F1}} 与 {{F2}}，见 [[S1]] 和 [[S2]]。' }],
        },
      },
      activity: [{ step: '0-review', name: '机密实验章节', provider: 'claude', liveAction: '核对实测引用' }],
    }],
  });
  assert.equal(wReview.steps[0].live.step, '核稿');
  assert.match(wReview.steps[0].live.basis, /引用 2 处文献/);
  assert.match(wReview.steps[0].live.basis, /核对 2 条实测数据/);
  assert.match(wReview.steps[0].live.basis, /独立于起草方 Codex/);
  assert.doesNotMatch(wReview.steps[0].live.basis, /机密实验章节/);

  const wPanel = floorSteps({
    template: 'writing',
    rooms: [{
      id: 'w-panel', text: '写论文', running: false,
      document: {
        status: 'done',
        paper: {
          index: 2,
          evidence: paperEvidence,
          sections: [
            { title: '机密章1', body: 'a[[S1]]', reviewer: 'claude', proofIdentity: 'p1' },
            { title: '机密章2', body: 'b{{F1}}', reviewer: 'claude', proofIdentity: 'p2' },
          ],
        },
      },
      activity: [
        { step: 'paper-review', name: '专家团整篇审稿 · 方法席', provider: 'claude', liveAction: '核查统计显著性', updatedAt: 9000 },
        { step: 'paper-review', name: '专家团整篇审稿 · 复现席', provider: 'codex', liveAction: '检查复现细节', updatedAt: 8500 },
      ],
    }],
  });
  assert.equal(wPanel.steps.at(-1).live.step, '专家团整篇审稿');
  assert.match(wPanel.steps.at(-1).live.basis, /全稿共 2 章/);
  assert.match(wPanel.steps.at(-1).live.basis, /2 个专家席位并行审稿/);
  assert.doesNotMatch(wPanel.steps.at(-1).live.basis, /机密章/);

  // D) track() timings stay anchored to base step names across revision drafts & sub-step changes
  const tKey = '/p\nf-track-' + Math.random();
  const s1 = floorSteps({
    template: 'survey', key: tKey, now: 100_000,
    rooms: [{ id: 's-t', text: '调研', running: true, document: { status: 'running', step: 'draft', drafts: 0, field: { status: 'done', read: 4, verdict: 'worth' } } }],
  });
  const s2 = floorSteps({
    template: 'survey', key: tKey, now: 120_000,
    rooms: [{ id: 's-t', text: '调研', running: true, document: { status: 'running', step: 'review', drafts: 1, author: 'codex', field: { status: 'done', read: 4, verdict: 'worth' }, draft: { options: [{ title: 'A' }, { title: 'B' }], chosen: 'A', sources: ['S1'] } } }],
  });
  const s3 = floorSteps({
    template: 'survey', key: tKey, now: 150_000,
    rooms: [{ id: 's-t', text: '调研', running: true, document: { status: 'running', step: 'review', drafts: 1, author: 'codex', reviewRedos: 1, field: { status: 'done', read: 4, verdict: 'worth' }, draft: { options: [{ title: 'A' }, { title: 'B' }], chosen: 'A', sources: ['S1'] } } }],
  });
  assert.equal(s1.steps.find(x => x.name === '比较方案').state, 'doing');
  assert.equal(s2.steps.find(x => x.name === '独立复核').since, 120_000);
  assert.equal(s3.steps.find(x => x.name === '独立复核').since, 120_000, 'sub-step change on reviewRedo must not reset track() timing');
  assert.equal(s3.steps.find(x => x.name === '独立复核').live.step, '补充逐方案原文核对');
});

test('Improvement #5: floor replies persist active request ID across FloorStore save/reload and main.js floorTurn binds view.steps.request', () => {
  const { FloorStore } = require('../src/floors');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-reply-req-'));
  try {
    const file = path.join(dir, 'floors.json');
    const folder = '/tmp/proj-floor-req';
    const store = new FloorStore(file);
    const [fid] = store.add(folder, [{ template: 'survey', name: '调研层', goal: '对比制动方案' }]);

    const aiReply = store.say(folder, fid, { role: 'floor', text: '当前正在做方案对比。', who: 'Claude', request: 'req-old-1' });
    const fallbackReply = store.say(folder, fid, { role: 'floor', text: '调研：现在在「比较方案」（2 / 5）。', request: 'req-old-1' });
    const emptyFloorReply = store.say(folder, fid, { role: 'floor', text: '这一层还没开工。', request: null });

    assert.equal(aiReply.request, 'req-old-1');
    assert.equal(fallbackReply.request, 'req-old-1');
    assert.equal(emptyFloorReply.request, undefined);

    // Reload from disk through RoomLog to guarantee request survives persistence.
    const reloaded = new FloorStore(file);
    const floor = reloaded.list(folder, []).find(f => f.id === fid);
    assert.equal(floor.chat.length, 3);
    assert.equal(floor.chat[0].request, 'req-old-1');
    assert.equal(floor.chat[1].request, 'req-old-1');
    assert.equal(floor.chat[2].request, undefined);

    // Verify main.js floorTurn binds active view?.steps?.request on floor reply saves.
    const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
    assert.match(mainSrc, /const replyRequest = request \|\| view\?\.steps\?\.request \|\| null;\s*\n\s*const floorReply = building\.floors\.say\(folder,\s*f\.id,\s*\{[^\n]*request:\s*replyRequest\s*\}\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit regressions: sawActivityStep guard, multi-chapter survey paper routing, sanitized act.name fallback, ~/ home paths, and resolved machine name/host filtering', () => {
  // 1) main.js runAIOnce guards onProgress doing.fromLine with sawActivityStep once structured onStep arrives
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(mainSrc, /let sawActivityStep = false;[\s\S]{0,1500}onStep:\s*event => \{[\s\S]{0,160}sawActivityStep = true;\s*\n\s*activityBuf = '';[\s\S]{0,600}onProgress:\s*chunk => \{[\s\S]{0,160}if \(id !== 'claude' && !sawActivityStep\)/);

  // 2) Multi-chapter survey paper routes to writingStepLive and never leaks chapter title / leaf title
  const surveyPaper = floorSteps({
    template: 'survey',
    rooms: [{
      id: 'sp1', text: '综述论文', running: true,
      document: {
        status: 'running',
        paper: {
          index: 0,
          evidence: { sources: ['S1', 'S2', 'S3'], facts: { F1: '10ms' } },
          sections: [{ title: '机密综述章标题', attempt: 1 }],
        },
      },
      activity: [{ step: '0-draft', name: '机密综述章标题 · 机密小节', provider: 'claude', liveAction: '整理文献脉络' }],
    }],
  });
  assert.equal(surveyPaper.steps[0].live.step, '起草定稿');
  assert.match(surveyPaper.steps[0].live.basis, /第 1\/1 章/);
  assert.match(surveyPaper.steps[0].live.basis, /可引 3 条核验出处/);
  assert.doesNotMatch(surveyPaper.steps[0].live.step + ' ' + surveyPaper.steps[0].live.basis, /机密综述章标题|机密小节/);
  const spRows = liveProgress([], [{ id: 'f-sp', template: 'survey', name: '调研层', rooms: [{ id: 'sp1' }], steps: surveyPaper }]);
  assert.equal(spRows[0].name, '起草定稿');
  assert.match(spRows[0].basis, /第 1\/1 章/);
  assert.doesNotMatch(JSON.stringify(spRows), /机密综述章标题|机密小节/);

  const surveyPaperDone = floorSteps({
    template: 'survey',
    rooms: [{
      id: 'sp2', text: '综述论文', running: false,
      document: {
        status: 'done',
        paper: { index: 1, evidence: { sources: ['S1'] }, sections: [{ title: '机密综述章', body: 'x[[S1]]', reviewer: 'claude', proofIdentity: 'id1' }] },
      },
      activity: [{ step: 'paper-review', name: '专家团整篇审稿 · 领域席', provider: 'claude', liveAction: '核对综述范围' }],
    }],
  });
  assert.equal(surveyPaperDone.steps.at(-1).live.step, '专家团整篇审稿');
  assert.doesNotMatch(surveyPaperDone.steps.at(-1).live.basis, /机密综述章/);

  // 3) Unguarded fallback act.name with paths/secrets is stripped cleanly
  const buildFallback = floorSteps({
    template: 'build',
    rooms: [{
      id: 'b-act', text: '做工具', running: true,
      view: { stage: 'working', done: 0, total: 2 },
      activity: [{ step: 'custom', name: '读取 ~/secret.env api_key=abc123', provider: 'codex', liveAction: '运行中' }],
    }],
  });
  const bDoing = buildFallback.steps.find(x => x.state === 'doing');
  assert.equal(bDoing.live.step, '写代码');
  assert.equal(bDoing.live.basis, '依据：正在推进当前步骤');
  assert.doesNotMatch(bDoing.live.step + ' ' + bDoing.live.basis, /secret\.env|abc123/);

  // 4) ~/ home paths are blocked in both floor-steps.js and project-live-progress.js
  const tildeRes = floorSteps({
    template: 'research',
    rooms: [{
      id: 'r-tilde', text: '实验', running: true,
      research: {
        roadmap: { goal: '读取 ~/secret.env 的实验', thresholds: [{ key: 'acc', label: '准确率', op: '>=', target: 0.9 }] },
        confirmed: true, status: 'running',
        rounds: [{ n: 1, step: 'change', plan: { what: '加载 ~/train.py 的权重' }, data: { settings: { lr: 0.002, cfg: '~/secret.yaml' } } }],
      },
    }],
  });
  const tildeStep = tildeRes.steps.find(x => x.name === '改配置');
  assert.match(tildeStep.live.basis, /lr 0\.002/);
  assert.doesNotMatch(tildeStep.live.basis, /secret\.env|train\.py|secret\.yaml|~\//);

  const tildeLiveRows = liveProgress([], [{
    id: 'f-tilde', template: 'survey', name: '调研层', rooms: [{ id: 'st1' }],
    steps: {
      request: 'st1', title: '调研',
      steps: [{ name: '判断值不值得做', state: 'doing', live: { step: '打开 ~/secret.env', basis: '依据：参考 ~/train.py' } }],
    },
  }]);
  assert.equal(tildeLiveRows[0].substep, undefined);
  assert.equal(tildeLiveRows[0].basis, undefined);

  // 5) Resolved machine.name and machine.host from machineOf(s.machine) are forbidden in researchStepLive
  const resMachine = floorSteps({
    template: 'research',
    machineOf: id => (id === 'm1' ? { id: 'm1', name: '内部A100集群', host: 'gpu01.corp.internal' } : null),
    rooms: [{
      id: 'r-mach', text: '刹车', running: true,
      research: {
        machine: 'm1',
        roadmap: { goal: '在 内部A100集群 上缩短刹车距离', thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }] },
        confirmed: true, status: 'running',
        rounds: [{
          n: 2, step: 'review',
          change: { by: 'codex', summary: '把任务提交到 gpu01.corp.internal 并调大增益', files: ['a.py'] },
        }],
      },
    }],
  });
  const mRev = resMachine.steps.find(x => x.name === '审改动');
  assert.match(mRev.live.basis, /涉及 1 个文件/);
  assert.match(mRev.live.basis, /刹车距离 <= 0\.5 米/);
  assert.doesNotMatch(mRev.live.basis, /内部A100集群|gpu01\.corp\.internal/);
});
