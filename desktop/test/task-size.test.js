'use strict';
// 简单的任务用便宜的模型，难的才用 Astra（2026-12-24 用户：「这个应该是简单的任务而不是简单的对话」）
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectJob, DEFAULT_RESEARCH } = require('../src/research-roles');
const { ResearchOffices } = require('../src/research-offices');
const { conclusionSize } = require('../src/research');
const { surveySize } = require('../src/documents');
const { parsePlan } = require('../src/research-guidance');

const settings = (extra = {}) => ({ roles: { plan: 'claude', research: DEFAULT_RESEARCH }, ...extra });
const both = () => [{ id: 'claude' }, { id: 'codex' }];

test('the research lead does simple work on its cheaper models, hard work on Astra', () => {
  const at = (size, s = settings()) => selectJob('research', { settings: s, agents: both, size });
  assert.deepEqual([at(null), at('normal'), at('light')].map(j => [j.model, j.level]),
    [['gpt-6.3-astra', 'hard'], ['gpt-6.2-sol', 'normal'], ['gpt-6-luna', 'light']]);
  assert.equal(at('light', settings({ researchPinned: true })).model, 'gpt-6.3-astra', 'a model the person picked stays');
  assert.equal(selectJob('algorithm', { settings: settings(), agents: both, size: 'normal' }).model, 'sonnet');
  assert.equal(selectJob('coder', { settings: settings(), agents: both, size: 'light' }).level, 'normal', 'code is never handed to a light model');
});

test('an unusable answer to a simple task is redone by a strong model', async () => {
  const ran = [];
  const offices = new ResearchOffices({ settings: settings(), agents: () => [{ id: 'codex' }], secretOf: () => null,
    runAI: async (id, prompt, o) => { ran.push(o.model); return { output: ran.length === 1 ? '？' : 'ok' }; } });
  const out = await offices.draft('research', 'p', '/p', 'r', '更新跟进检索词', undefined, { size: 'light', check: t => { if (t !== 'ok') throw Error('格式不对'); } });
  assert.equal(out.text, 'ok');
  assert.deepEqual(ran, ['gpt-6-luna', 'gpt-6.3-astra']);
});

test('only a round that turned settings and has not reached the goal is an easy conclusion', () => {
  const state = { roadmap: {} }, r = more => ({ n: 2, returns: 0, critiques: 0, fixes: 0, problems: [], plan: { title: '调学习率', what: '学习率从 0.001 改到 0.0005' }, ...more });
  assert.equal(conclusionSize(state, r()), 'normal');
  assert.equal(conclusionSize(state, r({ seedOnly: true, plan: { title: '再跑一次' } })), 'normal');
  for (const more of [{ n: 0 }, { passed: true }, { critiques: 1 }, { comparison: {} }, { plan: { title: '重写奖励函数', what: '改奖励函数' } }]) assert.equal(conclusionSize(state, r(more)), null, JSON.stringify(more));
  assert.equal(conclusionSize({ roadmap: { professional: {} } }, r()), null);
});

test('the AI that plans a survey says whether it only looks something up; a survey is normal work until something of it comes back (2027-01-02)', () => {
  const read = more => parsePlan('<<<SURVEY_PLAN_JSON\n' + JSON.stringify({ action: 'search', reason: '查参数', kind: 'academic', queries: ['cartpole pole length'], counterQueries: [], webQueries: [],
    platformQueries: {}, indexes: ['openalex'], platforms: [], since: 2020, limit: 5, snowball: false, ...more }) + '\nSURVEY_PLAN_JSON>>>', { indexes: { openalex: 'x' }, platforms: [], web: false, remaining: 10 }).simple;
  assert.equal(read({ simple: true }), true);
  for (const more of [{}, { simple: false }, { simple: 'true' }]) assert.equal(read(more), undefined);
  const s = { template: 'survey', simple: true, drafts: 0 };
  assert.equal(surveySize(s), 'normal');
  for (const more of [{ drafts: 1 }, { simple: false }]) assert.equal(surveySize({ ...s, ...more }), 'normal');
  for (const more of [{ reviewHistory: [{ note: '出处不够' }] }, { needsStrong: true }, { template: 'writing' }]) assert.equal(surveySize({ ...s, ...more }), null);
});
