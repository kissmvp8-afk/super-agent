'use strict';
// 事实核查走快速路径（2027-01-02，用户）: checking one dataset's licence is not a topic to be judged; an open topic still is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents, isFactCheckSurvey, surveySize, packageOf, handoff } = require('../src/documents');
const { DEPTH_TIERS } = require('../src/deep-research');
const { scopePrompt, parseScope, planPrompt, parsePlan } = require('../src/research-guidance');
const { floorSteps } = require('../src/floor-steps');

const FACT = '请核实YawDD与YawDD+的原始发布来源、版本关系、研究许可、标注字段和官方数据划分';
const TOPIC = '调研近3年基于YOLO的飞行员疲劳检测文献与创新空白';
const URL = 'https://yawdd.example/license', TEXT = 'YawDD is released for non-commercial research use only.';
const of = (goal, more = {}) => ({ template: 'survey', goal, ...more });

test('only the explicit mark counts: not the words of the goal, not an easy survey, not a new direction', () => {
  assert.equal(isFactCheckSurvey(of(TOPIC, { factCheck: true })), true);
  for (const s of [of(FACT), of(FACT, { simple: true }), of(FACT, { factCheck: 'true' }), of(FACT, { factCheck: true, reResearch: true }),
    { template: 'writing', goal: FACT, factCheck: true }, null]) assert.equal(isFactCheckSurvey(s), false, JSON.stringify(s));
});

test('a fact check is normal work, its review included, until a draft is sent back; so is any survey that is not deep (2027-01-02)', () => {
  const fact = more => surveySize(of(FACT, { factCheck: true, ...more }));
  assert.equal(fact(), 'normal');
  assert.equal(fact({ drafts: 1, feedback: '已补查' }), 'normal');
  assert.equal(fact({ drafts: 1, reviewHistory: [{ note: '和原文矛盾' }] }), null);
  assert.equal(surveySize(of(TOPIC, { simple: true })), 'normal');
  assert.equal(surveySize(of(TOPIC, { simple: true, drafts: 1 })), 'normal');
  assert.equal(surveySize(of(FACT)), 'normal');
});

const said = (tag, data) => '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>';
test('the planning AI says it outright in the depth answer and in the first plan; anything but true is a full survey', () => {
  const scope = more => parseScope(said('SURVEY_SCOPE_JSON', { depth: 'quick', papers: 4, reason: '查许可', ...more }), DEPTH_TIERS).factCheck;
  const plan = more => parsePlan(said('SURVEY_PLAN_JSON', { action: 'search', reason: '查许可', queries: ['yawdd license'], indexes: ['openalex'], ...more }),
    { indexes: { openalex: 'x' }, platforms: [], web: false, remaining: 10 }).factCheck;
  for (const read of [scope, plan]) {
    assert.equal(read({ factCheck: true }), true);
    for (const more of [{}, { factCheck: false }, { factCheck: 'true' }, { simple: true }]) assert.equal(read(more), undefined);
  }
  const catalogue = { indexes: {}, platforms: [], web: false, remaining: 10 };
  assert.match(scopePrompt(FACT, DEPTH_TIERS), /factCheck：[\s\S]*拿不准写 false[\s\S]*"factCheck":false/);
  assert.match(planPrompt(FACT, catalogue), /factCheck：/);
  assert.doesNotMatch(planPrompt(FACT, { ...catalogue, history: [{}] }), /factCheck：/, 'asked of the first plan only');
});

test('one point is a whole fact check, and no point is written up as a rejected option', () => {
  const one = { options: [{ title: '许可', tradeoff: '仅限非商业研究' }], reason: '只能用于研究', sources: [URL] };
  const d = packageOf('survey', one, { facts: true });
  assert.equal(d.chosen, '许可'); assert.deepEqual(d.discarded, []);
  assert.match(handoff('survey', d), /^核查结论：只能用于研究\n「许可」：仅限非商业研究/);
  assert.throws(() => packageOf('survey', one), /至少要有两个/);
  assert.throws(() => packageOf('survey', { ...one, options: [] }, { facts: true }), /没有写出核查到的条目/);
});

function survey(t, goal, { verdict = 'worth', state = null, deepSays = null, fieldSays = null, factCheck = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-factcheck-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = { deep: 0, field: 0, sizes: [], calls: [], lookups: 0, published: [], log: [] };
  t.mock.method(console, 'info', line => seen.log.push(line));
  const options = [{ title: '研究许可', tradeoff: '仅限非商业研究' }, { title: '发布来源', tradeoff: '作者主页发布' }];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async s => { seen.published.push(s.handoff); },
    who: (author, template, step, size) => { seen.sizes.push([step, size]); return { maker: 'codex', checker: 'claude' }; },
    deepResearch: async () => { seen.deep++; return deepSays || { by: null, tried: [] }; },
    fieldReview: async () => { seen.field++; return fieldSays || { landscape: '现状', done: [], gaps: [], verdict, reason: '理由', by: 'codex', critic: { by: 'claude', agree: true, note: '核对过' }, papers: 3, read: 3 }; },
    surveyTexts: async () => ({ S1: TEXT }),
    manager: { context: () => '', papers: () => [], literature: async () => { seen.lookups++; return { status: 'done' }; } },
    runAI: async (_, prompt, { activity }) => {
      seen.calls.push({ step: activity.step, prompt });
      assert.ok(seen.calls.length < 8, 'the survey keeps going round');
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(activity.step === 'draft'
        ? { options, chosen: '研究许可', reason: '只能用于非商业研究', sources: [URL] }
        : { pass: true, note: '通过', checks: options.map(o => ({ option: o.title, source: 'S1', quote: TEXT, reason: '官方许可原句' })) }) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'r1', 'survey', goal, undefined, { factCheck });
  if (state) docs.save({ ...docs.get('r1'), ...state });
  return { docs, seen, run: async () => { await docs.start('r1'); return docs.get('r1'); } };
}

test('核实 YawDD: no deep research, no worth-doing review, straight to the originals and an independent check', async t => {
  const x = survey(t, FACT, { factCheck: true }), s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual([x.seen.deep, x.seen.field, x.seen.lookups], [0, 0, 0], 'two points quoting one licence page need no comparison');
  assert.deepEqual(x.seen.calls.map(c => c.step), ['draft', 'review']);
  assert.deepEqual(x.seen.sizes, [['draft', 'normal'], ['review', 'normal']]);
  assert.match(x.seen.calls[0].prompt, /这次是事实核查，不是比较方向/);
  assert.match(x.seen.calls[1].prompt, /这份稿子是事实核查/);
  assert.equal(x.seen.log.length, 1);
  assert.match(x.seen.log[0], /这是事实核查子任务，跳过选题立项压测，直接核对原文/);
  assert.match(x.seen.published[0], /^核查结论：[\s\S]*「发布来源」：作者主页发布/);
  assert.equal(s.draft.checks.length, 2, 'every point is still held against the original');
  const shown = JSON.stringify(floorSteps({ template: 'survey', rooms: [{ id: 'r1', text: FACT, document: s, running: false }] }));
  assert.match(shown, /直接检索文献 · 没有另开深度研究/);
  assert.doesNotMatch(shown, /值得做|读了 0 篇/);
});

test('an open topic still goes through both gates, and its comparison is asked for as before', async t => {
  const x = survey(t, TOPIC); await x.run();
  assert.deepEqual([x.seen.deep, x.seen.field], [1, 1]);
  assert.deepEqual(x.seen.sizes[0], ['draft', 'normal']);
  assert.doesNotMatch(x.seen.calls[0].prompt, /事实核查/);
  assert.equal(x.seen.log.length, 0);
  assert.ok(x.seen.lookups > 0, 'two options on one sentence still need their own evidence');
  const stop = survey(t, TOPIC, { verdict: 'drop' }), s = await stop.run();
  assert.equal(s.field.status, 'asked'); assert.equal(stop.seen.calls.length, 0);
});

test('a question already put to the person is not skipped over', async t => {
  const x = survey(t, FACT, { factCheck: true, state: { field: { status: 'asked', verdict: 'drop' } } }), s = await x.run();
  assert.equal(s.status, 'waiting'); assert.equal(s.field.status, 'asked'); assert.equal(x.seen.calls.length, 0);
});

test('an easy topic that was interrupted half way goes back through the worth-doing gate', async t => {
  const x = survey(t, '低附着路面的刹车策略', { verdict: 'drop', state: { simple: true, deep: { status: 'done' }, fieldStopped: { status: 'running' } } }), s = await x.run();
  assert.equal(x.seen.field, 1);
  assert.equal(s.field.status, 'asked'); assert.equal(s.status, 'waiting');
  assert.equal(x.seen.calls.length, 0);
});

test('said by the AI before the deep research or at the first plan, it is kept on the document', async t => {
  const early = survey(t, FACT, { deepSays: { by: null, factCheck: true } }), a = await early.run();
  assert.equal(a.status, 'done', a.error); assert.equal(a.factCheck, true);
  assert.deepEqual([early.seen.deep, early.seen.field], [1, 0]);
  const late = survey(t, FACT, { fieldSays: { factCheck: true } }), b = await late.run();
  assert.equal(b.status, 'done', b.error); assert.equal(b.factCheck, true); assert.equal(b.field.factCheck, true);
  assert.deepEqual(late.seen.sizes, [['draft', 'normal'], ['review', 'normal']]);
  assert.match(late.seen.calls[0].prompt, /这次是事实核查/);
});

// the real wiring of floor-actions.js, every AI answered here
function building(t, { settings = {}, answer }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-factcheck-floors-')), folder = path.join(dir, 'project'), prompts = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(folder);
  t.mock.method(console, 'info', () => {});
  const b = require('../src/floor-actions').register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }),
    backend: () => ({ request: async (method, p) => (method === 'request.submit_suggestions' ? p.suggestions.map(x => ({ id: 'made-' + p.message_id.replace(/\W/g, '').slice(0, 20), text: x.text })) : []) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], notesVault: () => null, surveyDepth: null, surveyEngine: 'gemini', ...settings },
    agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => (p === 'codex' ? 'claude' : 'codex'),
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    fetcher: async () => { throw Error('no network in this test'); },
    researchInDepth: async () => assert.fail('no deep research for a fact check'),
    runAI: async (_, prompt) => { prompts.push(prompt); return { output: answer(prompt) }; } });
  return { b, folder, prompts };
}

test('a 递单 for data or a check opens a survey marked as a fact check; what the person asks for is not marked', async t => {
  const { b, folder } = building(t, { answer: prompt => (/拍板方/.test(prompt) ? JSON.stringify({ status: 'accept', reason: '能查', steps: ['打开官方发布页核对'] }) : '') });
  const [low, high] = b.floors.add(folder, [{ template: 'survey' }, { template: 'writing' }]);
  b.floors.assign(folder, high, 'w');
  const starts = []; t.mock.method(b.documents, 'start', id => { starts.push(id); });
  for (const kind of ['data', 'check']) {
    await b.tickets.request(folder, 'w', { floor: low, kind, text: '核对 YawDD 的许可 ' + kind, why: '数据一节要写' });
    const ticket = b.tickets.all(folder).find(x => x.kind === kind);
    assert.ok(ticket.work, kind + ' opened a survey: ' + ticket.decision);
    assert.ok(starts.includes(ticket.work));
    const s = b.documents.get(ticket.work);
    assert.equal(s.factCheck, true); assert.equal(isFactCheckSurvey(s), true);
    assert.equal(await b.documents.researchFirst(s, new AbortController().signal), true);
    assert.equal(await b.documents.fieldFirst(s, new AbortController().signal), true);
    assert.equal(s.field.factCheck, true);
  }
  await b.placed(folder, { id: 'own', text: FACT }, low);
  assert.equal(b.documents.get('own').factCheck, undefined);
});

test('the wiring: the depth answer skips the deep research; with a fixed depth the first plan says it before anything is searched', async t => {
  const on = new AbortController().signal;
  const open = (x, id) => { const [floor] = x.b.floors.add(x.folder, [{ template: 'survey' }]); x.b.floors.assign(x.folder, floor, id); x.b.documents.create(x.folder, id, 'survey', FACT); return x.b.documents.get(id); };
  const first = building(t, { answer: () => said('SURVEY_SCOPE_JSON', { depth: 'quick', papers: 3, factCheck: true, reason: '只查许可' }) }), a = open(first, 'a');
  await first.b.documents.researchFirst(a, on); await first.b.documents.fieldFirst(a, on);
  assert.equal(a.factCheck, true); assert.equal(a.field.factCheck, true); assert.equal(first.prompts.length, 1, 'one cheap question');
  const fixed = building(t, { settings: { surveyDepth: 'quick' }, answer: prompt => { assert.match(prompt, /SURVEY_PLAN_JSON/);
    return said('SURVEY_PLAN_JSON', { action: 'search', reason: '只查许可', queries: ['yawdd license'], indexes: ['openalex'], factCheck: true }); } }), b = open(fixed, 'b');
  await fixed.b.documents.researchFirst(b, on); await fixed.b.documents.fieldFirst(b, on);
  assert.equal(b.factCheck, true); assert.equal(b.field.factCheck, true); assert.equal(fixed.prompts.length, 1);
});
