'use strict';
// 并行过程卡（2026-12-23）：账上的调研 → 一路一路的样子（run-lanes.js），和卡片自己的几条规则（renderer/run-card.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { survey } = require('../src/run-lanes');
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
