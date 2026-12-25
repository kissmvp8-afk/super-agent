'use strict';
// 并行过程卡（2026-12-23）：账上的调研 → 一路一路的样子（run-lanes.js），和卡片自己的几条规则（renderer/run-card.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { survey, build, writing, research, of } = require('../src/run-lanes');
const RunCard = require('../src/renderer/run-card');
const web = require('../src/ai-web-search');
const { Documents } = require('../src/documents');

const T = Date.parse('2026-12-23T10:00:00Z'), iso = s => new Date(T + s * 1000).toISOString();
const doc = (field, more = {}) => ({ template: 'survey', request: 'r1', goal: '湿滑地面怎么刹得更短', field: field && { startedAt: T, stages: { find: T }, ...field }, ...more });
const event = (database, s, status = 'searched', retrieved = 3) => ({ date: iso(s), database, query: 'q', status, retrieved });
const lane = (run, id) => run.lanes.find(l => l.id === id);

test('looking for papers: one lane per kind of source and per AI, one step per library', () => {
  const run = survey(doc({ status: 'running', stage: 'find', searchTeam: [{ provider: 'codex', name: 'Codex · 反例', angle: '反例', status: 'working', startedAt: T + 1000, queries: ['wet braking', 'slip'] }] },
    { prismaSearch: [event('openalex', -90), event('openalex', 2), event('openalex', 3, 'cache', 4), event('dblp', 4, 'failed', null), event('github_repos', 5), event('AI 联网 · Kimi', 5)] }));
  assert.equal(run.state, 'run');
  assert.deepEqual(run.lanes.map(l => l.id), ['papers', 'sites', 'ai:Codex · 反例']);
  assert.deepEqual(lane(run, 'papers').steps.map(s => [s.text, s.state]), [['OpenAlex 找到 7 条', 'done'], ['DBLP 连不上', 'bad'], ['等其他几处返回', 'now']], 'an earlier try is not counted');
  assert.equal(lane(run, 'ai:Codex · 反例').canDrop, true);
  assert.equal(lane(run, 'ai:Codex · 反例').title, '反例', 'a lane is called by its angle');
  assert.equal(run.answer, undefined);
  assert.equal(run.sources, undefined, 'no number that nobody reported');
});

test('reading, then judging: finished lanes keep one line each, and what is unknown is left out', () => {
  const base = { stages: { find: T, read: T + 20e3 }, found: 40, total: 12, read: 7, searchTeam: [{ provider: 'codex', status: 'failed', dropped: true, startedAt: T, elapsed: 9000 }] };
  const more = { prismaSearch: [event('openalex', 2)], prismaScreening: [{ date: iso(30), title: 'Paper A', depth: '全文' }, { date: iso(30), title: 'Paper B', depth: '未读到' }] };
  const reading = survey(doc({ ...base, status: 'running', stage: 'read' }, more));
  assert.deepEqual(lane(reading, 'read').steps.map(s => s.text), ['Paper A', '在读原文，读完 7 / 12 篇']);
  assert.equal(lane(reading, 'papers').end, '1 处论文库，找到 3 条');
  assert.equal(lane(reading, 'ai:codex').state, 'dropped');
  const judging = survey(doc({ ...base, stages: { ...base.stages, judge: T + 60e3 }, status: 'running', stage: 'judge' }, more));
  assert.equal(judging.state, 'write');
  assert.equal(lane(judging, 'read').endedAt, T + 60e3);
  assert.equal(judging.answer, undefined, 'no conclusion before there is one');
  assert.equal(judging.words, '在判断值不值得做');
  const measure = state => ({ step: '重写「94.5%」这一处', trail: [{ id: 'measure', label: '重写「94.5%」这一处', state }] });
  const fixing = state => survey(doc({ ...base, stages: { ...base.stages, judge: T + 60e3 }, status: 'running', stage: 'judge', live: measure(state) }, more)).words;
  assert.equal(fixing('doing'), '在重写「94.5%」这一处', 'the card says which figure is being put right');
  assert.equal(fixing('done'), '在判断值不值得做');
});

test('an AI search that failed says why', () => {
  const run = error => survey(doc({ status: 'running', stage: 'judge', stages: { find: T, judge: T + 9e3 }, searchTeam: [{ provider: 'antigravity', status: 'failed', startedAt: T, elapsed: 9000, ...(error ? { error } : {}) }] }, { prismaSearch: [event('openalex', 2)] }));
  assert.equal(lane(run('Antigravity 的额度用完了'), 'ai:antigravity').end, '没搜成：Antigravity 的额度用完了。用别的几路的结果');
  assert.equal(lane(run(), 'ai:antigravity').end, '没搜成。用别的几路的结果');
});

test('done: the verdict and its reasons; a reason is tied to the reading only when it cites it', () => {
  const run = survey(doc({ status: 'asked', stages: { find: T, read: T + 1e3, judge: T + 5e3 }, endedAt: T + 9e3, at: T + 9e3, read: 12, fulltext: 9, found: 40, verdict: 'worth', reason: '还没人做到',
    done: ['有人估计摩擦系数 [2]'], gaps: ['没有公开基准'], tokens: 5000 }, { prismaSearch: [event('openalex', 2)] }));
  assert.equal(run.state, 'done');
  assert.equal(run.answer.title, '值得做');
  assert.deepEqual(run.answer.points.map(p => p.lane), ['read', undefined]);
  assert.equal(run.full, true);
  assert.equal(lane(run, 'read').end, '读了 12 篇，9 篇是全文');
});

test('stopped stays on the page as stopped; one lane, a follow-up and an old record have no card', () => {
  const field = { startedAt: T, stages: { find: T }, status: 'running', stage: 'find', endedAt: T + 8e3, searchTeam: [{ provider: 'codex', status: 'working', startedAt: T }, { provider: 'claude', status: 'working', startedAt: T }] };
  const run = survey({ ...doc(null), fieldStopped: field });
  assert.equal(run.state, 'stopped');
  assert.deepEqual(run.lanes.map(l => l.state), ['dropped', 'dropped']);
  const read = survey({ ...doc(null), fieldStopped: { ...field, stage: 'read', stages: { find: T, read: T + 2e3 }, read: 0, searchTeam: [{ ...field.searchTeam[0], status: 'returned', count: 2 }] } });
  assert.deepEqual(read.lanes.map(l => l.state), ['done', 'dropped'], 'reading was cut short, the search was through');
  assert.equal(survey(doc({ status: 'done', followup: true })), null);
  assert.equal(survey({ ...doc(null), field: { status: 'done', verdict: 'worth', at: T } }), null);
  assert.equal(survey(doc({ status: 'done', endedAt: T + 1 }, { prismaSearch: [event('openalex', 0)] })), null);
});

test('the card: words, the folded line, and when it folds', () => {
  const run = { title: '调研', state: 'done', startedAt: T, endedAt: T + 134e3, unit: '来源', sources: 15, lanes: [{ state: 'done' }, { state: 'done' }, { state: 'done' }] };
  assert.equal(RunCard.oneLine(run), '调研 · 3 路 · 15 个来源 · 2 分 14 秒');
  assert.equal(RunCard.folded(run, T + 100e3), false, 'said while it ran');
  assert.equal(RunCard.folded(run, T + 200e3), true);
  assert.equal(RunCard.folded(run, T + 200e3, true), false, 'opened by hand');
  assert.equal(RunCard.folded({ ...run, state: 'run' }, T + 200e3), false);
  assert.equal(RunCard.chipOf({ state: 'run', lanes: [{ state: 'busy' }, { state: 'done' }] }), '1 路在跑');
  const seen = RunCard.visible({ steps: Array.from({ length: 8 }, (_, i) => ({ id: String(i) })) });
  assert.deepEqual([seen.earlier, seen.steps.length, seen.steps.at(-1).id], [3, 5, '7']);
});

test('「先放下」 one lane: that AI stops, the others go on and their results stay', async () => {
  const drop = new AbortController(), heard = [];
  const engines = [{ id: 'codex', run: (_, signal) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('x'), { name: 'AbortError' })))) },
    { id: 'claude', run: async () => ({ output: '<<<SOURCES\n[{"title":"A","url":"https://arxiv.org/abs/2401.00001","kind":"paper"}]\nSOURCES>>>' }) }];
  const going = web.search({ goal: 'g', queries: ['q'], engines, signal: new AbortController().signal, dropOf: name => (name === web.NAMES.codex ? drop.signal : null), onEngine: e => heard.push(e) });
  drop.abort();
  const out = await going;
  assert.equal(out.groups.length, 1);
  assert.equal(heard.find(e => e.by === 'codex' && e.state === 'failed').dropped, true);
});

test('a survey that is stopped keeps what it had done for the card, and starts clean the next time', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stop = new AbortController();
  const documents = new Documents({ dir, changed: () => {}, tokensOf: () => 1200,
    fieldReview: async (_s, _deep, signal, onStage) => { onStage({ stage: 'read', read: 1, total: 4 }); if (!signal.aborted) { stop.abort(); signal.throwIfAborted(); } } });
  documents.create(dir, 'r1', 'survey', '题目');
  const s = documents.get('r1');
  await assert.rejects(documents.fieldFirst(s, stop.signal));
  assert.equal(s.field, undefined);
  assert.equal(s.fieldStopped.tokens, 1200);
  assert.ok(s.fieldStopped.stages.read >= s.fieldStopped.startedAt);
  documents.fieldReview = async () => ({ offline: true });
  await documents.fieldFirst(s, new AbortController().signal);
  assert.equal(s.fieldStopped, undefined);
});

// ---- 开发、写作、实验
const S = T / 1000, step = (kind, ai, at, end, outcome = end ? 'ok' : null, more = {}) => ({ kind, ai, round: 1, at: S + at, end: end ? S + end : null, outcome, said: '', ...more });
const view = (modules, more = {}) => ({ id: 'b1', text: '记账网页', stage: 'working', startedAt: T, modules: modules.map((m, index) => ({ index, state: 'waiting', ...m })), ...more });

test('build: a card only when two modules really went side by side; the third says what it waits for', () => {
  const two = [{ name: '首页', beside: true, log: [step('write', 'claude', 0, 5), step('review', 'codex', 5, 8, 'changes', { said: '能填负数' }), step('write', 'claude', 8, null, null, { round: 2 })] },
    { name: '保存', beside: true, state: 'done', wrote: '存在本机', log: [step('write', 'claude', 1, 6), step('review', 'codex', 6, 9)] }, { name: '汇总', after: [0, 1] }];
  assert.equal(build(view(two.map(({ beside, ...m }) => m)), { running: true }), null);
  const run = build(view(two), { running: true });
  assert.equal(run.state, 'run');
  assert.deepEqual(run.lanes.map(l => l.state), ['busy', 'done', 'wait']);
  assert.deepEqual(run.lanes[0].steps.map(s => [s.text, s.state]), [['写代码', 'done'], ['退回：能填负数', 'bad'], ['按意见改', 'now']]);
  assert.deepEqual([run.lanes[1].end, run.lanes[1].ai], ['存在本机', 'claude'], 'a finished lane carries the face of who wrote it');
  assert.equal(run.lanes[2].steps[0].text, '等「首页」做完', 'what is done already is not waited for');
  const held = build(view(two), { running: false, held: true });
  assert.equal(held.state, 'stopped');
  assert.deepEqual(held.lanes.map(l => [l.state, l.end]), [['dropped', '没做完就停了'], ['done', '存在本机'], ['dropped', '还没开始']]);
  const asks = build(view([{ ...two[0], state: 'accepting', log: two[0].log.slice(0, 1) }, two[1]], { need: { kind: 'accepting' } }), { running: false });
  assert.deepEqual([asks.state, asks.words, asks.canStop], ['run', '等你处理', false]);
});

test('build: done counts what was checked, and nothing when there was nothing to check', () => {
  const m = { state: 'done', beside: true, criteria: 2, passed: 2, log: [step('write', 'claude', 0, 5)] };
  const run = build(view([{ name: 'A', ...m }, { name: 'B', ...m, passed: 1 }], { stage: 'finished', finishedAt: T + 9000 }), {});
  assert.deepEqual([run.state, run.endedAt, run.answer.lead], ['done', T + 9000, '验收一共 4 条，查过 3 条通过。']);
  assert.equal(build(view([{ name: 'A', ...m, criteria: 0 }, { name: 'B', ...m, criteria: 0 }], { stage: 'finished', finishedAt: T }), {}).answer.lead, '');
});

test('writing: chapters written side by side; one after another keeps the old list', () => {
  const log = (at, end, more = {}) => ({ phase: 'draft', ai: 'claude', at: T + at, ...(end ? { end: T + end, ok: true } : {}), ...more });
  const doc = (a, b, more = {}) => ({ template: 'writing', request: 'w1', goal: '写论文', status: 'running', paper: { run: { at: T }, active: [0, 1], sections: [{ title: '方法', body: '字字', log: a }, { title: '实验', log: b }, { title: '摘要' }], ...more } });
  assert.equal(writing(doc([log(0, 10)], [log(10, null)]), { running: true }), null);
  const run = writing(doc([log(0, 10), log(10, null, { phase: 'review', ai: 'codex' })], [log(1, null)]), { running: true });
  assert.deepEqual(run.lanes.map(l => [l.state, l.steps.at(-1).text]), [['busy', 'Codex 在核稿'], ['busy', '起草'], ['wait', '等前面几章']]);
  const done = writing(doc([log(0, 10)], [log(1, 12)], { active: undefined, run: { at: T, endedAt: T + 20 } }), {});
  assert.deepEqual([done.state, done.lanes[0].end], ['done', '定稿，2 字']);
  assert.equal(writing({ paper: { sections: [{}, {}] } }), null, 'a paper from before this was kept');
});

test('research: every round that tried several plans or seeds keeps its card, the newest last', () => {
  const kid = (title, more) => ({ title, started: true, log: [{ step: 'change', at: T }, { step: 'run', at: T + 1000 }], ...more });
  const s = { request: 'e1', goal: '刹得更短', status: 'running', roadmap: { thresholds: [] }, rounds: [
    { n: 1, step: 'decided', fork: { at: T, endedAt: T + 9000, children: [kid('加惩罚', { done: true, chosen: true, met: 1, total: 2 }), kid('换网络', { failed: '显存不够' })] } },
    { n: 2, step: 'run', run: { startedAt: T + 10000, batch: [{ seed: 1, startedAt: T + 10000, elapsedMs: 5000, data: {} }, { seed: 2, startedAt: T + 10000, job: {} }, { seed: 3 }] } }] };
  const [fork, seeds] = of('research', { research: s }, { running: true });
  assert.deepEqual([fork.state, fork.answer.title, fork.lanes[1].end], ['done', '采用「加惩罚」', '没做完：显存不够']);
  assert.deepEqual([seeds.state, ...seeds.lanes.map(l => l.state)], ['run', 'done', 'busy', 'wait']);
  assert.deepEqual(research({ rounds: [{ fork: { children: [{}, {}] } }] }), [], 'a round from before this was kept');
});

test('where a running card stands: last while nobody talks, above whatever is said to or by you since', () => {
  const run = { startedAt: 1000, state: 'run' }, me = at => ({ at, who: 'me' }), reply = at => ({ at, who: 'reply' }), note = at => ({ at, who: 'note' });
  const above = (said, since) => { const at = RunCard.standsAt(run, said, since); return said.filter(m => m.at < at).map(m => m.at).sort((a, b) => a - b); };
  assert.deepEqual(above([me(900), reply(950)]), [900, 950]);
  assert.deepEqual(above([me(900), reply(1200), note(1300)]), [900, 1200, 1300], 'the answer to what started it, and the notes on the way');
  assert.deepEqual(above([me(900), reply(1200), note(1300), me(2000), reply(2100), note(2200)]), [900, 1200, 1300], 'a question and its answer go below');
  assert.deepEqual(above([{ at: 1200, asked: 900, seq: 1, who: 'me' }, { at: 1200, seq: 2, who: 'reply' }, reply(1500)]), [1200, 1200], 'said before it began, written down with the answer');
  assert.deepEqual(above([me(900), reply(950), reply(1500)]), [900, 950], 'someone comes to tell you something');
  assert.deepEqual(above([me(900), reply(1200), reply(1500)]), [900, 1200]);
  assert.deepEqual(above([reply(2100), me(1001)]), [], 'in any order');
  assert.deepEqual(above([me(900), me(2000), reply(2100), me(5000), reply(5200)], 5100), [900, 2000, 2100, 5000, 5200], 'stopped and gone on with: from there on');
});

// ---- 一件接一件做的活（2026-12-24「以后汇报都用这个吧」）
const { serial, card } = require('../src/run-lanes');
const brief = l => [l.title, l.state, l.end || ''];

test('one step after another is a card too: a lane a step, what each rests on opened by a tap', () => {
  const steps = { request: 's1', title: '调研', steps: [
    { name: 'Gemini 研究报告 · 已跳过', state: 'done' }, { name: '读最新论文 · 已读 2 篇', state: 'done', took: 65000 },
    { name: '判断值不值得做', state: 'doing', since: T, live: { step: '四维评估', who: 'ChatGPT（Codex）', trail: [
      { id: 'trend', label: '查趋势', state: 'done', basis: '依据：近 3 年稳步增长' }, { id: 'assess', label: '四维评估', state: 'doing', scores: [{ k: '新颖性', n: 3 }] }, { id: 'gate', label: '汇总', state: 'todo' }] } },
    { name: '比较方案', state: 'todo' }] };
  const run = serial('survey', steps, { id: 's1', text: '题目', startedAt: T }, { running: true });
  assert.deepEqual([run.key, run.serial, run.title, run.split, run.state, run.words], ['steps:s1', true, '调研', '分 4 步', 'run', '第 3 / 4 步']);
  assert.deepEqual(run.lanes.map(brief), [['Gemini 研究报告', 'done', '已跳过'], ['读最新论文', 'done', '已读 2 篇'], ['判断值不值得做', 'busy', ''], ['比较方案', 'wait', '']]);
  assert.equal(run.lanes[1].took, 65000);
  assert.equal(run.lanes[2].ai, 'ChatGPT');
  assert.deepEqual(run.lanes[2].steps.map(s => [s.text, s.state, s.more, s.scores?.[0].n]), [['查趋势', 'done', '近 3 年稳步增长', undefined], ['四维评估', 'now', undefined, 3]]);
  assert.equal(serial('survey', { steps: [{ name: 'a', state: 'todo' }] }, { id: 'x', startedAt: T }, {}), null, 'nothing has begun');
  assert.equal(serial('survey', steps.steps && { steps: [{ name: 'a', state: 'doing' }] }, { id: 'x' }, { running: true }), null, 'nobody knows when it began');
});

test('one step after another: waiting for you, stopped by you, and done', () => {
  const got = state => ({ title: '第 2 轮', steps: [{ name: '改配置', state: 'done' }, { name: '你确认路线图', state }] }), room = { id: 'e', text: '刹得更短', startedAt: T };
  const asks = serial('research', got('wait'), { ...room, need: true }, {});
  assert.deepEqual([asks.state, asks.words, asks.waits, asks.sub, asks.lanes[1].state], ['run', '等你处理', true, '第 2 轮', 'ask']);
  const held = serial('research', got('doing'), room, { held: true });
  assert.deepEqual([held.state, ...held.lanes.map(l => l.state)], ['stopped', 'done', 'dropped']);
  const done = serial('research', got('done'), { ...room, done: true, endedAt: T + 5000, summary: '缩短了 12%' }, {});
  assert.deepEqual([done.state, done.endedAt, done.answer.lead, done.full], ['done', T + 5000, '缩短了 12%', true]);
});

test('one step after another: modules and chapters keep their own log, rounds before are one line', () => {
  const mods = [{ index: 0, name: '首页', state: 'done', wrote: '存在本机', log: [step('write', 'claude', 0, 5)] }, { index: 1, name: '保存', state: 'writing', log: [step('write', 'codex', 5, null)] }];
  const build1 = card('build', { id: 'b1', text: '记账', view: { id: 'b1', modules: mods }, startedAt: T }, () => ({ steps: [{ name: '首页', part: 'module:0', state: 'done' }, { name: '保存', part: 'module:1', state: 'doing' }] }), { running: true });
  assert.equal(build1.length, 1);
  assert.equal(build1[0].key, 'build:b1', 'the same card if two modules go side by side later');
  assert.deepEqual(build1[0].lanes.map(l => [l.id, l.state, l.end || l.steps[0].text]), [['m0', 'done', '存在本机'], ['m1', 'busy', '写代码']]);
  const rounds = serial('research', { title: '第 2 轮', past: [{ n: 1, title: '加惩罚', best: true, label: '距离', value: .612345 }], steps: [{ name: '跑训练', state: 'doing' }] }, { id: 'e', startedAt: T }, { running: true });
  assert.deepEqual(brief(rounds.lanes[0]), ['前面 1 轮', 'done', '最好的是第 1 轮，距离 0.6123']);
  assert.equal(rounds.split, '分 1 步');
});

test('after several ways at once the steps go on in a card of their own, and the one before folds', () => {
  const field = { status: 'done', stage: 'judge', startedAt: T, searchAt: T, endedAt: T + 9000, stages: { read: T + 4000, judge: T + 6000 }, read: 2, verdict: 'worth', reason: '有空白', searchTeam: [{ name: 'a', provider: 'codex', status: 'done', startedAt: T, elapsed: 3000, queries: ['x'], count: 3 }] };
  const doc = { template: 'survey', request: 's1', goal: '题目', field, prismaSearch: [], prismaScreening: [] };
  const [first, next] = card('survey', { id: 's1', text: '题目', document: doc, startedAt: T }, () => ({ steps: [{ name: '比较方案', state: 'doing' }] }), { running: true });
  assert.deepEqual([first.past, next.from, next.serial], [true, T + 9000, true]);
  assert.equal(RunCard.folded(first, 0), true);
  assert.equal(RunCard.folded(first, 0, true), false, 'opened by you');
});

test('a task has one card open: the newest report of it', () => {
  assert.equal(RunCard.told('q', 'm1', 100), true);
  assert.equal(RunCard.told('q', 'm1', 100), false, 'drawn again');
  assert.equal(RunCard.told('q', 'm2', 200), true);
  assert.equal(RunCard.told('q', 'm1', 100), false);
  assert.equal(RunCard.newest('q'), 'm2');
  const plan = RunCard.plan('这周', [{ name: 'a', state: 'done' }, { name: 'b', state: 'wait', tag: '09:30', note: '说明' }]);
  assert.deepEqual([plan.state, RunCard.chipOf(plan), RunCard.oneLine(plan), plan.lanes[1].tag], ['run', '1 / 2', '这周 · 2 步', '09:30']);
});

test('第 1 稿是 Codex 写的、第 2 稿换 Gemini 改：头像和「正在」写 Gemini，下面的内容写明是上一稿 Codex 的', () => {
  const { floorSteps } = require('../src/floor-steps');
  const doc = { id: 's', template: 'survey', status: 'running', step: 'draft', drafts: 1, author: 'codex', reviewer: 'claude', feedback: '出处不够',
    reviewHistory: [{ draft: 1, note: '出处不够', at: T }], draft: { options: [{ title: '甲' }, { title: '乙' }], chosen: '乙', reason: '更稳', sources: ['https://a.example', 'https://b.example'] } };
  const room = { id: 's', text: '题目', running: true, startedAt: T, document: doc, activity: [{ provider: 'antigravity', step: 'draft', startedAt: T }] };
  const lane = r => card('survey', r, () => floorSteps({ template: 'survey', rooms: [r] }), { running: true }).at(-1).lanes.find(l => /^比较方案/.test(l.title));
  const l = lane(room);
  assert.equal(l.ai, 'Gemini');
  assert.deepEqual(l.steps.map(s => s.text), ['Gemini 正在修订比较方案（第 2 稿）', '上一稿：第 1 稿，Codex 写的，内容如下', '方案：甲 / 乙', '推荐：乙：更稳', '出处：2 条']);
  assert.equal(lane({ ...room, activity: [] }).ai, undefined, 'nobody is on it yet: the last author does not stand in');
  const kept = lane({ ...room, document: { ...doc, step: 'review' }, activity: [{ provider: 'claude', step: 'review', startedAt: T }] });
  assert.equal(kept.steps.at(-1).text, '写的：Codex', 'once it is written, the author is the author');
});
