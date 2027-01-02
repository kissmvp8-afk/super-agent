'use strict';
// 事实核查走快速路径（2027-01-02，用户）: checking one dataset's licence is not a topic to be judged; an open topic still is.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents, isFactCheckSurvey, surveySize, packageOf, handoff } = require('../src/documents');
const { floorSteps } = require('../src/floor-steps');

const FACT = '请核实YawDD与YawDD+的原始发布来源、版本关系、研究许可、标注字段和官方数据划分';
const TOPIC = '调研近3年基于YOLO的飞行员疲劳检测文献与创新空白';
const URL = 'https://yawdd.example/license', TEXT = 'YawDD is released for non-commercial research use only.';
const of = (goal, more = {}) => ({ template: 'survey', goal, ...more });

test('a named thing and the fact wanted make a fact check; anything open or unclear stays a full survey', () => {
  for (const goal of [FACT, '核对《Attention Is All You Need》原文的训练集划分', '查证 10.1109/5.771073 的 DOI 与作者', '帮我验证 NTHU-DDD 数据集的许可',
    '事实核查：核实 UTA-RLDD 的版本', 'Verify the license of NTHU-DDD']) assert.equal(isFactCheckSurvey(of(goal)), true, goal);
  for (const goal of [TOPIC, '', '低附着路面的刹车策略', '比较 PPO 与 SAC 两种算法', '核实疲劳检测数据集的许可', '核实 YawDD 是否好用',
    '核实YawDD的许可，并调研近三年疲劳检测的创新空白', '核实所有公开疲劳数据集的许可和版本，如 YawDD', '验证 YOLOv8 在 YawDD 不同版本上的检测效果',
    '调研 YawDD 的许可和版本', '核实 YawDD 的来源并提出一种新的检测方法']) assert.equal(isFactCheckSurvey(of(goal)), false, goal);
});

test('the marks: factCheck always counts, simple does not turn an open topic into a lookup', () => {
  assert.equal(isFactCheckSurvey(of(TOPIC, { factCheck: true })), true);
  assert.equal(isFactCheckSurvey(of('CartPole 的杆长是多少', { simple: true })), true);
  assert.equal(isFactCheckSurvey(of(TOPIC, { simple: true })), false);
  assert.equal(isFactCheckSurvey(of(FACT, { reResearch: true })), false);
  assert.equal(isFactCheckSurvey({ template: 'writing', goal: FACT, factCheck: true }), false);
});

test('a fact check is normal work, its review included, until a draft is sent back', () => {
  assert.equal(surveySize(of(FACT)), 'normal');
  assert.equal(surveySize(of(FACT, { drafts: 1, feedback: '已补查' })), 'normal');
  assert.equal(surveySize(of(FACT, { drafts: 1, reviewHistory: [{ note: '和原文矛盾' }] })), null);
  assert.equal(surveySize(of(TOPIC)), null);
});

test('one point is a whole fact check, and no point is written up as a rejected option', () => {
  const one = { options: [{ title: '许可', tradeoff: '仅限非商业研究' }], reason: '只能用于研究', sources: [URL] };
  const d = packageOf('survey', one, { facts: true });
  assert.equal(d.chosen, '许可'); assert.deepEqual(d.discarded, []);
  assert.match(handoff('survey', d), /^核查结论：只能用于研究\n「许可」：仅限非商业研究/);
  assert.throws(() => packageOf('survey', one), /至少要有两个/);
  assert.throws(() => packageOf('survey', { ...one, options: [] }, { facts: true }), /没有写出核查到的条目/);
});

function survey(t, goal, { verdict = 'worth', field } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-factcheck-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seen = { deep: 0, field: 0, sizes: [], calls: [], lookups: 0, published: [], log: [] };
  t.mock.method(console, 'info', line => seen.log.push(line));
  const options = [{ title: '研究许可', tradeoff: '仅限非商业研究' }, { title: '发布来源', tradeoff: '作者主页发布' }];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async s => { seen.published.push(s.handoff); },
    who: (author, template, step, size) => { seen.sizes.push([step, size]); return { maker: 'codex', checker: 'claude' }; },
    deepResearch: async () => { seen.deep++; return { by: null, tried: [] }; },
    fieldReview: async () => { seen.field++; return { landscape: '现状', done: [], gaps: [], verdict, reason: '理由', by: 'codex', critic: { by: 'claude', agree: true, note: '核对过' }, papers: 3, read: 3 }; },
    surveyTexts: async () => ({ S1: TEXT }),
    manager: { context: () => '', papers: () => [], literature: async () => { seen.lookups++; return { status: 'done' }; } },
    runAI: async (_, prompt, { activity }) => {
      seen.calls.push({ step: activity.step, prompt });
      assert.ok(seen.calls.length < 8, 'the survey keeps going round');
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(activity.step === 'draft'
        ? { options, chosen: '研究许可', reason: '只能用于非商业研究', sources: [URL] }
        : { pass: true, note: '通过', checks: options.map(o => ({ option: o.title, source: 'S1', quote: TEXT, reason: '官方许可原句' })) }) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'r1', 'survey', goal);
  if (field) { const s = docs.get('r1'); s.field = field; docs.save(s); }
  return { docs, seen, run: async () => { await docs.start('r1'); return docs.get('r1'); } };
}

test('核实 YawDD: no deep research, no worth-doing review, straight to the originals and an independent check', async t => {
  const x = survey(t, FACT), s = await x.run();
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
  assert.match(shown, /快速调研 · 直接检索文献/);
  assert.doesNotMatch(shown, /值得做|读了 0 篇/);
});

test('an open topic still goes through both gates, and its comparison is asked for as before', async t => {
  const x = survey(t, TOPIC); await x.run();
  assert.deepEqual([x.seen.deep, x.seen.field], [1, 1]);
  assert.deepEqual(x.seen.sizes[0], ['draft', null]);
  assert.doesNotMatch(x.seen.calls[0].prompt, /事实核查/);
  assert.equal(x.seen.log.length, 0);
  assert.ok(x.seen.lookups > 0, 'two options on one sentence still need their own evidence');
  const stop = survey(t, TOPIC, { verdict: 'drop' }), s = await stop.run();
  assert.equal(s.field.status, 'asked'); assert.equal(stop.seen.calls.length, 0);
});

test('a question already put to the person is not skipped over', async t => {
  const x = survey(t, FACT, { field: { status: 'asked', verdict: 'drop' } }), s = await x.run();
  assert.equal(s.status, 'waiting'); assert.equal(s.field.status, 'asked'); assert.equal(x.seen.calls.length, 0);
});
