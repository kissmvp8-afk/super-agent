'use strict';
// Work goes to the floor it belongs to and to AIs that can take it (2026-11-28: a survey ask on a research building was planned
// as code and written and checked by Claude, whose quota was at 2%).
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorForWords } = require('../src/floor-actions');
const { selectCritic } = require('../src/planning-review');

const floor = (id, template, state = 'active') => ({ id, template, state, requests: [] });

test('an ask said in a research building stays on its own floors, by its words', () => {
  const building = [floor('s', 'survey'), floor('r', 'research', 'shell'), floor('w', 'writing', 'shell')];
  assert.equal(floorForWords(building, '调研一下四足机器人步态的相关论文').id, 's');
  assert.equal(floorForWords(building, '把第三章的摘要写完').id, 'w');
  assert.equal(floorForWords(building, '再跑一轮训练，调一下奖励函数').id, 'r');
  // no telling words: the building has no build floor, so the active floor takes it, never a build floor made up for it
  assert.equal(floorForWords(building, '整理一下目前的进度').id, 's');
});

test('a building with a build floor keeps plain asks on it; finished floors take nothing', () => {
  const building = [floor('b', 'build'), floor('s', 'survey')];
  assert.equal(floorForWords(building, '加一个导出按钮'), null);
  assert.equal(floorForWords(building, '调研一下竞品的导出方案').id, 's');
  assert.equal(floorForWords([floor('b', 'build'), floor('s', 'survey', 'done')], '调研一下竞品'), null);
  assert.equal(floorForWords([], '调研一下竞品'), null);
});

test('research and survey are critiqued by Gemini when it is there, otherwise by another AI, never the author', () => {
  assert.equal(selectCritic('codex', { available: ['claude', 'codex', 'antigravity'], fallback: () => 'claude' }).critic, 'antigravity');
  assert.equal(selectCritic('codex', { available: ['claude', 'codex'], fallback: () => 'claude' }).critic, 'claude');
  assert.equal(selectCritic('codex', { available: ['codex'], fallback: () => 'codex' }), null);
});

test('a failed run keeps what the program itself said, keys blanked, and the hand-over note carries it', async () => {
  const { rawDetail } = require('../src/planner');
  const said = '\x1b[31mError\x1b[0m: loading config\nProviderInitError: deepseek: invalid api key sk-abcdefghijklmnopqrstuvwx1234\n    at /Users/someone/.opencode/bin/run.js:1';
  const detail = rawDetail(said);
  assert.match(detail, /ProviderInitError: deepseek/);
  assert.doesNotMatch(detail, /sk-abcdefghijklmnop/);
  assert.doesNotMatch(detail, /someone|\x1b/);
  const { runWithRelay } = require('../src/provider-relay');
  const notes = [];
  const out = await runWithRelay({ provider: 'deepseek', candidates: ['deepseek', 'glm'], onRelay: n => notes.push(n),
    run: async pid => { if (pid === 'deepseek') throw Object.assign(new Error('DeepSeek 的额度用完了'), { detail }); return 'ok'; } });
  assert.equal(out.provider, 'glm');
  assert.equal(notes[0].detail, detail);
});

test('the research and survey critic is called 点评 in the office; writing keeps 检查', () => {
  const { occupants } = require('../src/floor-office');
  const survey = occupants('survey', {}, { author: 'codex', reviewer: 'antigravity' });
  assert.deepEqual(survey.team.map(t => [t.provider, t.job]), [['codex', '调研'], ['antigravity', '点评']]);
  const writing = occupants('writing', {}, { author: 'claude', reviewer: 'codex' });
  assert.deepEqual(writing.team.map(t => t.job), ['写论文', '检查']);
});

test('the research office seats the planner, the algorithm designer, the runner and the reviewer', () => {
  const { occupants } = require('../src/floor-office');
  const record = { roadmap: { by: 'codex' }, rounds: [{ change: { by: 'deepseek' }, review: { by: 'antigravity' }, conclusion: { by: 'codex' } }] };
  const research = occupants('research', {}, record, 'claude');
  assert.deepEqual(research.team.map(t => [t.provider, t.job]),
    [['codex', '规划'], ['claude', '算法'], ['deepseek', '实验'], ['antigravity', '点评']]);
  assert.equal(research.gate, 'codex');
  const drafting = occupants('research', { activity: [{ provider: 'claude', step: 'algorithm' }] }, record);
  assert.deepEqual(drafting.team[0], { provider: 'claude', job: '算法', working: true });
});

test('a working seat keeps the model it runs, so hovering it in 整栋楼 can say which model drives it', () => {
  const { occupants } = require('../src/floor-office');
  const view = { activity: [{ provider: 'antigravity', step: 'draft', model: 'gemini-4-hydrogen-low' }, { provider: 'claude', step: 'review', model: { bad: 1 } }] };
  const office = occupants('survey', view, {});
  assert.deepEqual(office.team, [
    { provider: 'antigravity', job: '调研', working: true, model: 'gemini-4-hydrogen-low' },
    { provider: 'claude', job: '点评', working: true },
  ]);
});

test('a saved bare "astra" is written back to the settings file as the real model id', (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ roles: { research: { provider: 'codex', model: 'astra' } } }));
  const { Settings } = require('../src/settings');
  const s = new Settings(file);
  assert.match(s.value.roles.research.model, /^gpt-[0-9.]+-astra$/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).roles.research.model, s.value.roles.research.model);
});

test('light work goes to fast cheap models and hands over within that level first', () => {
  const { selectJob } = require('../src/research-roles');
  const { relayOrder } = require('../src/floor-actions');
  const { modelFor } = require('../src/providers');
  const deps = ids => ({ settings: { roles: { plan: 'claude' } }, agents: () => ids.map(id => ({ id })) });
  // 执行员 with Claude and Gemini only: a light model (Hydrogen or Haiku), never Opus or Neon
  const job = selectJob('runner', deps(['claude', 'antigravity']));
  assert.equal(job.level, 'light');
  assert.ok(['gemini-4-hydrogen-low', 'haiku'].includes(job.model), job.model);
  // routine briefs are light work too, not the planner's hard model
  assert.equal(selectJob('execution', deps(['claude', 'deepseek'])).level, 'light');
  assert.equal(modelFor('claude', 'light'), 'haiku');
  assert.equal(modelFor('codex', 'light'), 'gpt-6-luna');
  assert.equal(modelFor('kimi', 'light'), null);
  // hand-over order for light work: subscription fast models first (Hydrogen, Haiku, Luna), metered DeepSeek next, Kimi (no light model) last; hard work keeps its order
  const order = relayOrder(['claude', 'codex', 'antigravity', 'deepseek', 'kimi'], 'light');
  assert.equal(order.at(-1), 'kimi');
  assert.equal(order[0], 'antigravity');
  assert.ok(order.indexOf('codex') < order.indexOf('deepseek'));
  assert.deepEqual(relayOrder(['claude', 'codex'], 'hard'), ['claude', 'codex']);
});

test('a hand-over of light work to a stronger model says why', async () => {
  const { runWithRelay } = require('../src/provider-relay');
  const notes = [];
  await runWithRelay({ provider: 'deepseek', candidates: ['codex'], onRelay: n => notes.push(n),
    note: (from, to) => (to === 'codex' ? '同样又快又便宜的都用不了，这次换了档次高一些的模型' : ''),
    run: async pid => { if (pid === 'deepseek') throw new Error('DeepSeek 的额度用完了'); return 'ok'; } });
  assert.match(notes[0].reason, /额度用完了；同样又快又便宜的都用不了/);
});
