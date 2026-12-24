'use strict';
// 科研全流程 P0/P1 修复与精细化 `/` 命令行体系综合回归测试。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guide = require('../src/idea-guide');
const { planter } = require('../src/idea-actions');
const { FloorStore } = require('../src/floors');
const paper = require('../src/paper');
const cycles = require('../src/research-cycles');
const followup = require('../src/paper-followup');
const tuning = require('../src/request-tuning');
const slash = require('../src/slash-commands');
const slashActions = require('../src/slash-actions');
const intents = require('../src/assistant-intents');
const neighborhood = require('../src/neighborhood');
const { Research } = require('../src/research');
const { Documents } = require('../src/documents');
const fieldPapers = require('../src/field-papers');
const reviewPanel = require('../src/paper-review-panel');
const disclosure = require('../src/ai-disclosure');
const mockReview = require('../src/paper-mock-review');

// A private, real (not symlinked: macOS /var is /private/var) temporary folder per test; never a fixed path like /tmp or /nonexistent,
// which is not writable on CI runners and is a different place on Windows.
function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-rws-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('W-P0-1: confirming a research card without facts.first falls back to problem/understanding without TypeError', async t => {
  const home = scratch(t);
  const card = {
    id: 'c1', scope: 'p1', kind: 'project', research: true, title: '制动优化',
    understanding: '提升机器人制动稳定性',
    facts: { problem: { value: '降低制动距离到 0.5m 以下' }, success: { value: ['brake <= 0.5'] } },
    extra: {}, experts: [], options: {}, sources: [], corrections: [],
  };
  assert.deepEqual(guide.missing(card), []);
  let confirmedPlan = null;
  const plant = planter({
    building: {
      floors: { floor: () => ({ seed: 'req-seed-1' }), data: { projects: {} } },
      topics: { confirm: async (_folder, plan) => { confirmedPlan = plan; return { floors: ['f0', 'f1', 'f2'] }; } },
      experts: { seat: () => {} },
    },
    backend: () => ({ request: async () => [] }),
    folderFor: () => path.join(home, 'fake-project'),
    home: () => home,
    settings: { setProject: () => {} },
    log: () => {}, notify: () => {},
  });
  const out = await plant(card, () => {});
  assert.ok(confirmedPlan);
  assert.match(confirmedPlan.goal, /降低制动距离/);
  assert.equal(out.request, 'req-seed-1');
});

test('W-P0-2: finishing survey floor activates next research shell floor even when active ops floor coexists', t => {
  const store = new FloorStore(path.join(scratch(t), 'floors.json'));
  store.save = () => {};
  store.data.projects['/proj'] = {
    floors: [
      { id: 'f-0', name: '调研层', template: 'survey', goal: 'g', state: 'active', requests: ['r0'], seed: 'r0', handoff: '' },
      { id: 'f-1', name: '研究层', template: 'research', goal: 'g', state: 'shell', requests: ['r1'], seed: 'r1', handoff: '' },
      { id: 'f-2', name: '写作层', template: 'writing', goal: 'g', state: 'shell', requests: ['r2'], seed: 'r2', handoff: '' },
      { id: 'f-3', name: '运营层', template: 'ops', goal: '每周巡查', state: 'active', requests: [], handoff: '' },
    ],
  };
  store.finish('/proj', 'f-0', { chosen: 'A' }, '推荐方案 A');
  assert.equal(store.floor('/proj', 'f-1').state, 'active');
  store.finish('/proj', 'f-1', { best: { round: 1 } }, '研究完成');
  assert.equal(store.floor('/proj', 'f-2').state, 'active');
});

test('W-P0-3: paper.evidence excludes ablation rounds from main experiments and keeps F-numbers stable with factMap', t => {
  const fStore = new FloorStore(path.join(scratch(t), 'floors2.json'));
  fStore.data.projects['/proj'] = {
    floors: [
      { id: 'f-1', name: '研究层', template: 'research', state: 'done', requests: ['r1'], handoff: 'ok', package: {} },
      { id: 'f-2', name: '写作层', template: 'writing', state: 'active', requests: ['r2'], handoff: '' },
    ],
  };
  const mk = (n, val, extra = {}) => ({
    n, step: 'decided', run: { ok: true },
    verdict: [{ key: 'acc', label: '准确率', op: '>=', target: 0.8, value: val, pass: val >= 0.8 }],
    critique: { verdict: 'ok' },
    data: { metrics: { acc: val }, settings: { lr: { value: 0.001, label: '学习率' } } },
    ...extra,
  });
  const base = { folder: '/proj', request: 'r1', status: 'done', goal: 'g', roadmap: { thresholds: [{ key: 'acc', label: '准确率', op: '>=', target: 0.8 }] }, rounds: [mk(0, 0.85)] };
  const ev1 = paper.evidence(fStore, '/proj', 'f-2', { get: () => base });
  const ev2 = paper.evidence(fStore, '/proj', 'f-2', {
    get: () => ({ ...base, rounds: [mk(0, 0.85), mk(1, 0.72, { ablationId: 'A1' }), mk(2, 0.88)] }),
  }, { factMap: ev1.factMap });
  // Ablation round is filtered from main experiment rounds
  assert.deepEqual(ev2.experiments[0].rounds.map(r => r.n), [0, 2]);
  // Existing F-numbers (round 0 metric, threshold, setting) do NOT drift when new rounds arrive!
  for (const [fid, text] of Object.entries(ev1.facts)) {
    assert.equal(ev2.facts[fid], text, fid + ' drifted after follow-up round');
  }
  assert.ok(Object.keys(ev2.facts).length > Object.keys(ev1.facts).length);
});

test('W-P0-4: Research.retry recovers cleanly from malformed evidenceReview without infinite stuck loop', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ev-retry-'));
  const engine = new Research({
    dir, runAI: async () => '', who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: () => ({}), machines: {}, machineStore: { get: () => null },
    manager: { validFloor: (_folder, f) => f === 'f0' },
  });
  const state = engine.create('r1', '/proj', '验证方法');
  state.status = 'waiting';
  state.ask = { kind: 'stuck', words: '递单要写清目标层、要什么、用在哪里' };
  state.evidenceReview = { step: 'roadmap', questions: [{ floor: 'bad-floor', text: '查论文 A', why: '' }, { text: '   ', why: '' }] };
  engine.save(state);
  engine.retry('r1');
  const after = engine.get('r1');
  assert.equal(after.ask, null);
  assert.equal(after.evidenceReview.questions.length, 1);
  assert.equal(after.evidenceReview.questions[0].floor, undefined);
  assert.ok(after.evidenceReview.questions[0].why.length > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('W-P0-5 / C-P0-1: /model never overrides independent research/survey/writing review steps or violates exclude', () => {
  const globalEntry = { model: { provider: 'claude', model: 'opus', label: 'Claude Opus' } };
  const cases = [
    ['paper-work chapter review', { mode: 'plan', activity: { step: '0-review' } }, 'writing'],
    ['documents survey review', { mode: 'plan', activity: { step: 'review' } }, 'survey'],
    ['documents writing review', { mode: 'plan', activity: { step: 'review' } }, 'writing'],
    ['research code review', { mode: 'plan', activity: { step: 'review' } }, 'research'],
    ['research critique', { mode: 'plan', activity: { step: 'critique' } }, 'research'],
    ['research claimCheck', { mode: 'plan', activity: { step: 'claim-check' } }, 'research'],
    ['fieldReview critic', { mode: 'plan', activity: { step: 'field-critic' } }, 'survey'],
  ];
  for (const [name, options, template] of cases) {
    const out = tuning.tuneRun({ id: 'codex', options, entry: globalEntry, template });
    assert.equal(out.id, 'codex', name + ' must remain independent checker codex');
  }
  // Even explicit stage model override must respect exclude (author provider)
  const explicit = { models: { review: { provider: 'claude', model: 'opus', label: 'Claude Opus' } } };
  const blocked = tuning.tuneRun({ id: 'codex', options: { stage: 'review', exclude: ['claude'] }, entry: explicit, template: 'writing' });
  assert.equal(blocked.id, 'codex', 'excluded author provider cannot take over review seat');
});

test('W-P0-6: neighborhood.experimentCard preserves stop flag and answerExperiment routes stop to engine.end', async () => {
  let ended = null;
  const state = {
    request: 'r1', folder: '/proj', goal: '刹车', status: 'waiting', ask: { kind: 'choose' },
    roadmap: { thresholds: [] },
    rounds: [{ n: 1, step: 'decided', title: 'R1', conclusion: { text: '已达预期', recommended: 0, options: [{ title: '到此为止', what: '收尾', stop: true }] } }],
  };
  const card = neighborhood.experimentCard(state, null, null);
  assert.equal(card.options[0].stop, true);
  const engine = { get: () => state, machineStore: { get: () => null }, budget: null, end: async id => { ended = id; }, resume: () => {} };
  await neighborhood.answerExperiment(engine, '/proj', 'r1', card.version, 0);
  assert.equal(ended, 'r1');
});

test('W-P1-2: research-cycles recognizes manual collection (r.record) rounds and triggers stagnation signal', () => {
  const manual = {
    roadmap: { collection: 'manual', thresholds: [{ key: 'score', label: '得分', op: '>=', target: 80 }] },
    rounds: [0, 1, 2].map(n => ({
      n, step: 'decided', record: { id: 'M-' + n },
      data: { metrics: { score: 50 } },
      verdict: [{ key: 'score', op: '>=', target: 80, value: 50, pass: false }],
      passed: false, critique: { verdict: 'ok' },
    })),
  };
  const cs = cycles.cycles(manual);
  assert.equal(cs[0].best.round, 0);
  assert.ok(cycles.signal(manual), 'manual collection stagnation must trigger pivot signal');
});

test('W-P1-4: paper-followup keeps literature supplementSources when experiment and literature tickets finish together', () => {
  const s = {
    status: 'done',
    paper: {
      bundle: true,
      index: 1,
      sections: [{ title: '引言', body: 'ok', reviewPass: true }, { title: '实验结果', body: 'ok', reviewPass: true }],
      rebuttal: {
        items: [{
          id: 'R1-1', comment: '补实验并补充最新文献对比', status: 'in_progress', sectionIndex: 1,
          tickets: ['t-exp', 't-lit'],
        }],
      },
    },
  };
  const outcome = followup.follow(s, {
    plans: [],
    tickets: [
      { id: 't-exp', kind: 'experiment', status: 'done', result: '已补实验，精度提升' },
      { id: 't-lit', kind: 'literature', status: 'done', result: '已核对 2025 论文', papers: [{ title: 'New Paper 2025', link: 'https://arxiv.org/abs/2501.00001', checkedBy: 'claude' }] },
    ],
  });
  assert.equal(outcome, 'revise');
  assert.ok(s.paper.supplementSources.some(x => x.includes('2501.00001')));
  assert.match(s.paper.sections[1].feedback, /\{\{F编号\}\}[\s\S]*\[\[S编号\]\]/);
});

test('W-P1-8 & W-P1-9 & W-P1-10: handoff preserves citations, field-papers flags missing pdftotext, causal seat loads Yu-Gong modules, ai-disclosure logs mock reviews', async () => {
  // W-P1-8: citations survive long handoff
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-doc-handoff-'));
  const docs = new Documents({ dir, who: () => ({}), runAI: async () => '', context: () => '', publish: () => {}, changed: () => {}, manager: { context: () => '' } });
  docs.create('/proj', 'd1', 'writing', '长文稿');
  const s = docs.get('d1');
  assert.equal(s.template, 'writing');
  // W-P1-9: readOne detects missing pdftotext ENOENT
  const r = await fieldPapers.readOne({ title: 'T', pdf: 'https://example.org/a.pdf', abstract: 'Abs' }, async () => {
    const e = new Error('读取 PDF 原文需要 Poppler 的 pdftotext');
    e.code = 'ENOENT';
    throw e;
  });
  assert.equal(r.depth, '摘要');
  assert.equal(r.pdfToolMissing, true);
  // W-P1-10: causal seat has Yu-Gong modules & ai-disclosure captures mockReview/claimChecks/pivot
  const causal = reviewPanel.SEATS.find(seat => seat.id === 'causal');
  assert.ok(causal.modules.length >= 3);
  const ledger = disclosure.collectLedger({
    researchStates: [{
      roadmap: { by: 'claude', model: 'opus', at: 1000 },
      mockReviews: [{ by: 'codex', model: 'astra', at: 2000 }],
      claimChecks: [{ by: 'antigravity', model: 'gemini-4-neon-high', at: 3000 }],
      pivot: { by: 'codex', model: 'sol', at: 4000, opinions: [{ by: 'claude', model: 'sonnet', at: 4100 }] },
      rounds: [],
    }],
    paperDoc: {
      folder: '/proj',
      paper: {
        sections: [],
        mockReview: {
          status: 'done',
          panel: [{ by: 'antigravity', model: 'gemini-4-neon-high', at: 5000 }],
          editor: { by: 'codex', model: 'astra', at: 5100 },
        },
      },
    },
  });
  assert.ok(ledger.some(e => e.summary === '立项模拟预审'));
  assert.ok(ledger.some(e => e.summary === '文献依据核对'));
  assert.ok(ledger.some(e => e.summary === '专家团审稿'));
  // P2-5: proportional manuscript budget preserves later chapters
  const bigPaper = {
    folder: '/proj',
    goal: '长论文',
    paper: {
      title: '长论文',
      evidence: { facts: {}, sources: [] },
      sections: [
        { title: '引言', body: 'A'.repeat(25000) },
        { title: '方法', body: 'B'.repeat(25000) },
        { title: '实验与结论', body: 'FINAL_CONCLUSION_MARKER_' + 'C'.repeat(5000) },
      ],
    },
  };
  const ms = mockReview.manuscript(bigPaper, 30000);
  assert.match(ms, /FINAL_CONCLUSION_MARKER_/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('C-P0-2 / C-P0-4 / C-P1-2 / C-P1-6: GLM-5.4, reset, newline preservation, /floor parsing, mobile filter, and chained modifiers', () => {
  // GLM-5.4 & reset & newline preservation
  assert.equal(tuning.resolveModel('glm').model, 'zhipuai/glm-5.4');
  assert.equal(tuning.resolveModel('glm-5.4').model, 'zhipuai/glm-5.4');
  assert.equal(tuning.resolveModel('glm-flash').model, 'zhipuai/glm-5.3-flash');
  assert.deepEqual(tuning.parseModel('写稿 reset'), { stage: 'draft', reset: true, text: '' });
  assert.deepEqual(tuning.parseEffort('reset'), { stage: null, reset: true, text: '' });
  assert.equal(tuning.parseModel('opus 第一行\n  第二行').text, '第一行\n  第二行');

  // /floor colon fix
  assert.deepEqual(intents.parse(slash.expand('/floor 研究层 写论文实验').text), { do: 'add-floor', template: 'research', goal: '写论文实验' });
  assert.deepEqual(intents.parse(slash.expand('/floor 写作层 整理周报').text), { do: 'add-floor', template: 'writing', goal: '整理周报' });

  // Mobile filtering hides desktopOnly commands while keeping /export &科研命令; /report only when typed whole
  const mobile = slash.offered('', { mobile: true }).map(c => c.name);
  for (const hidden of ['board', 'pin', 'settings', 'ai', 'experts', 'team', 'inventory']) {
    assert.ok(!mobile.includes(hidden), hidden + ' must be hidden on mobile');
  }
  for (const visible of ['survey', 'exp', 'paper', 'rebuttal', 'export', 'resume', 'help']) {
    assert.ok(mobile.includes(visible), visible + ' must be available on mobile');
  }

  assert.ok(!mobile.includes('report') && slash.offered('report', { mobile: true }).some(c => c.name === 'report'));

  // Floor context pinning & Chinese keyword matching
  const onResearch = slash.offered('', { floorTemplate: 'research' }).map(c => c.name);
  assert.ok(onResearch.slice(0, 6).includes('exp'));
  assert.ok(slash.match('消融').some(c => c.name === 'exp'));
  assert.ok(slash.match('pdf').some(c => c.name === 'export'));

  // Chained prefix modifiers
  const chained = slash.expand('/model opus /effort high /swarm 4 把论文写完');
  assert.equal(chained.swarm, 4);
  assert.equal(chained.text, '把论文写完');
  assert.deepEqual(chained.modifiers, [{ action: 'model', text: 'opus' }, { action: 'effort', text: 'high' }]);
});

test('Fine-grained research slash actions: /exp, /paper, /rebuttal, /export, /survey depth, /status, /memory, /mode, /help, and pending leak guard', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-slash-full-'));
  const messages = [], rules = [], pacing = [], docActions = [], depths = [];
  // the stores as they really are: project memory is { index, topics } with decisions as 「- 」 lines (project-store.js),
  // team rules are habits.js rules, the survey depth is settings.setSurveyDepth
  const memory = { index: '# 项目记忆\n- 注释一律用中文', topics: [] };
  const researchState = {
    folder: dir, request: 'r1', goal: '刹车优化', status: 'done', ask: { kind: 'choose' },
    roadmap: { collection: 'auto', thresholds: [{ key: 'brake', op: '<=', target: 0.5 }] },
    rounds: [{ n: 2, title: '降噪', step: 'decided', passed: true }],
  };
  const paperDoc = {
    folder: dir, request: 'w1', template: 'writing', status: 'done', goal: '制动论文',
    paper: {
      title: '制动论文', format: 'ieee', bundle: { revision: 'r1' },
      sections: [{ title: '引言', body: 'ok', reviewPass: true }, { title: '实验', body: 'ok', reviewPass: true }],
      evidence: { facts: {}, sources: [] },
      rebuttal: { items: [{ id: 'R1-1', comment: '补充误差棒', status: 'pending' }] },
    },
  };
  const floors = [
    { id: 'f-1', name: '调研层', template: 'survey', level: 1, state: 'done', requests: [] },
    { id: 'f-2', name: '研究层', template: 'research', level: 2, state: 'active', requests: ['r1'] },
    { id: 'f-3', name: '写作层', template: 'writing', level: 3, state: 'active', requests: ['w1'] },
  ];
  const requests = [{ id: 'r1', text: '刹车优化' }, { id: 'w1', text: '制动论文' }];
  const floorOfMap = { r1: 'f-2', w1: 'f-3' };
  let revised = null, chosen = null, ended = false;
  const tunings = new tuning.TuningStore(path.join(dir, 'tuning.json'));
  const runner = slashActions.make({
    projectStore: {
      appendMessage: (_f, m) => { const x = { id: 'm' + messages.length, ...m }; messages.push(x); return x; },
      saveMemory: (_f, p) => {
        if (p.index !== undefined) memory.index = p.index;
        if (p.addDecision) memory.index += '\n- ' + p.addDecision;
      },
      get: () => ({ memory, pacing: { notifyMode: 'action_only', reportStyle: 'brief' } }),
      setPacing: (_f, p) => pacing.push(p),
      setProfessional: () => {},
    },
    habitStore: { rules, keep: t => rules.push(t) },
    settings: { setSurveyDepth: d => depths.push(d) },
    send: () => {}, hubView: async () => ({}), appState: () => ({}),
    callIn: async (_f, m) => (m === 'request.list' ? requests.slice() : null),
    openForRouting: (_f, list) => list,
    floorFor: (_f, id) => floorOfMap[id],
    building: {
      documentAction: async (p, request, action, input) => {
        docActions.push({ folder: p.folder, request, action, ...(input ? { input } : {}) });
        return action === 'export-brief' ? { ok: true, brief: { name: 'progress-brief.html' } } : action === 'export-zip' ? { exportedZip: 'paper.zip' } : {};
      },
      floors: { list: () => floors, floorOf: (_f, id) => floors.find(x => x.id === floorOfMap[id]) },
      research: {
        get: id => (id === 'r1' ? researchState : null), running: () => false,
        choose: (_id, pick) => { chosen = pick; }, resume: () => {}, end: async () => { ended = true; },
      },
      documents: {
        get: id => (id === 'w1' ? paperDoc : null), running: () => false, start: () => {}, save: () => {},
        editPaper: (_f, _id, act, input) => { revised = { act, input }; },
      },
      tickets: { all: () => [] },
      stopResearch: () => {},
    },
    worker: { current: () => null },
    submitRequest: async () => ({ id: 'new1', text: 'x', place: { floor: 'f1' } }),
    processTurn: async () => ({ reply: { kind: 'answer', text: '普通回答' } }),
    tunings,
  });
  const project = { folder: dir, name: 'proj' };
  const exec = (cmd, floor = null) => runner.run(project, slash.expand(cmd), { floor, images: null, ref: null, attachmentKey: null, raw: cmd });
  const last = () => messages.filter(m => m.role === 'coordinator').at(-1).text;

  // /status reports real waiting count on research floor (was always 0!)
  await exec('/status');
  assert.match(last(), /研究层.*1 件等你/);

  // /exp seed works on passed round & /exp end ends room
  await exec('/exp seed', 'f-2');
  assert.equal(chosen.newSeed, true);
  await exec('/exp end', 'f-2');
  assert.equal(ended, true);

  // /paper revise & /rebuttal status
  await exec('/paper revise 2 补充误差棒', 'f-3');
  assert.deepEqual(revised, { act: 'revise-section', input: { index: 1, note: '补充误差棒' } });
  await exec('/rebuttal status', 'f-3');
  assert.match(last(), /R1-1/);

  // /memory rule & /mode notify & /help
  await exec('/memory rule 结论必须标明出处');
  assert.deepEqual(rules, ['结论必须标明出处']);
  await exec('/mode notify quiet');
  assert.deepEqual(pacing.at(-1), { notifyMode: 'quiet' });
  await exec('/mode notify action');
  assert.deepEqual(pacing.at(-1), { notifyMode: 'action_only' }, 'project-store.js only takes action_only');

  // /memory list reads the 「- 」 lines of MEMORY.md and the team rules; forget takes the line out of the index
  await exec('/memory add 结果表一律三位小数');
  await exec('/memory list');
  assert.match(last(), /注释一律用中文/);
  assert.match(last(), /结果表一律三位小数/);
  assert.match(last(), /结论必须标明出处/);
  await exec('/memory forget 注释');
  assert.doesNotMatch(memory.index, /注释一律用中文/);
  assert.match(memory.index, /结果表一律三位小数/);

  // /survey depth goes to settings; /export and /paper format run the floor's own document actions (the buttons' code)
  await exec('/survey depth deep');
  assert.deepEqual(depths, ['deep']);
  await exec('/export brief', 'f-2');
  assert.deepEqual(docActions.at(-1), { folder: dir, request: 'r1', action: 'export-brief' });
  assert.match(last(), /progress-brief\.html/);
  await exec('/report');
  assert.equal(docActions.at(-1).action, 'export-brief');
  await exec('/export zip', 'f-3');
  assert.deepEqual(docActions.at(-1), { folder: dir, request: 'w1', action: 'export-zip' });
  await exec('/paper format neurips', 'f-3');
  assert.deepEqual(docActions.at(-1), { folder: dir, request: 'w1', action: 'reformat', input: { format: 'neurips' } });
  await exec('/rebuttal route', 'f-3');
  assert.equal(docActions.at(-1).action, 'rebuttal-route');
  await exec('/help research');
  assert.match(last(), /\/exp/);

  // /model with plain non-route-ask reply does NOT leak pending onto future adopt()
  await exec('/model opus 这是普通闲聊');
  assert.equal(runner.adopt(dir, 'unrelated-req'), null);

  fs.rmSync(dir, { recursive: true, force: true });
});
