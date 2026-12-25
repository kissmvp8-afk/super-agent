'use strict';
// 选题价值关口（topic-value.js）：打分要有出处，分低、两家分歧、撞车或空白没出处都交给用户。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tv = require('../src/topic-value');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');

const notes = [
  { title: 'Paper A', link: 'https://example.org/a', depth: '全文', excerpt: 'A did braking on dry floors.', found: ['OpenAlex'] },
  { title: 'Paper B', link: 'https://example.org/b', depth: '摘要', excerpt: 'B measured wet floors.', found: ['OpenAlex'] },
  { title: 'Gone', link: 'https://example.org/c', depth: '未读到', found: [] },
  { title: 'Retracted', link: 'https://example.org/d', depth: '全文', retracted: true, excerpt: 'x', found: [] },
];
const dims = (score, extra = {}) => ({
  novelty: { score, reason: 'n', nearest: [{ ref: '[1]', diff: '只测干地面' }], ...extra.novelty },
  significance: { score, reason: 's', refs: ['[2]'] },
  feasibility: { score, reason: 'f', refs: ['https://example.org/b'] },
  scoop: { score, reason: 'c', refs: ['[1]'] },
  contribution: '湿地面制动对照', collisionQueries: ['wet floor braking robot', '', 'x'.repeat(400)],
});
const critic = score => Object.fromEntries(Object.keys(tv.DIMENSIONS).map(k => [k, { score, reason: 'r' }]));

test('scores need sources this survey read; a high score without one counts as 3', () => {
  const v = tv.parseValue(dims(5), notes, []);
  assert.equal(v.novelty.score, 5);
  assert.equal(v.novelty.refs[0].diff, '只测干地面');
  assert.equal(v.feasibility.refs[0].title, 'Paper B');
  assert.equal(v.collisionQueries.length, 2);
  assert.ok(v.collisionQueries[1].length <= 160);
  const unread = tv.parseValue({ ...dims(5), significance: { score: 5, reason: 's', refs: ['[3]', '[4]', '[9]', 'https://elsewhere.org/x'] } }, notes, []);
  assert.deepEqual([unread.significance.score, unread.significance.claimed, unread.significance.unsupported], [3, 5, true]);
  assert.equal(tv.parseValue({ ...dims(4), scoop: { score: 7 } }, notes, []), null);
  assert.equal(tv.parseValue(null, notes, []), null);
  const item = tv.parseValue({ ...dims(4), feasibility: { score: 4, refs: ['https://github.com/o/r'] } }, notes,
    [{ title: 'repo', link: 'https://github.com/o/r', abstract: 'README' }]);
  assert.equal(item.feasibility.refs[0].title, 'repo');
});

test('the gate stops low scores, missing nearest work, disagreement, collisions and uncited gaps', () => {
  const good = tv.parseValue(dims(4), notes, []);
  assert.deepEqual(tv.gate(good, { critic: critic(4), cover: { gaps: 1, cited: 1 } }), { pass: true, reasons: [] });
  assert.match(tv.gate(null).reasons[0], /没有交回价值评分/);
  assert.match(tv.gate(tv.parseValue(dims(2), notes, [])).reasons.join(), /新颖性只有 2 分/);
  const noNearest = tv.parseValue(dims(4, { novelty: { nearest: [] } }), notes, []);
  assert.match(tv.gate(noNearest).reasons.join(), /最相近工作/);
  assert.match(tv.gate(good, { critic: critic(2) }).reasons.join(), /点评方给新颖性 2 分/);
  const five = tv.parseValue(dims(5), notes, []);
  assert.match(tv.gate(five, { critic: critic(3) }).reasons.join(), /评分差 2 分（5 对 3）/);
  assert.match(tv.gate(good, { collision: { rows: [{ relation: 'same', title: 'Old work', year: 2009 }] } }).reasons.join(), /已有人做过：Old work（2009）/);
  assert.equal(tv.gate(good, { collision: { rows: [{ relation: 'overlap', title: 'Near' }] } }).pass, true);
  assert.match(tv.gate(good, { cover: tv.coverage({ gaps: ['没有出处的空白'] }) }).reasons.join(), /空白都没有出处/);
  assert.equal(tv.gate(good, { cover: tv.coverage({ gaps: [] }) }).pass, true);
  assert.match(tv.gate(good, { verdict: 'pivot' }).reasons.join(), /不是「值得做」/);
  assert.equal(tv.criticValue({ novelty: { score: 2 } }), null);
});

test('collision check: candidates are the nearest works plus any-year hits, and every row gets a relation', () => {
  const v = tv.parseValue(dims(4), notes, []);
  const found = [{ title: 'Old work', link: 'https://example.org/old', year: 2008, abstract: 'braking on wet floors' },
    { title: 'Paper A', link: 'https://example.org/a', abstract: 'dup' }, { title: 'No abstract', link: 'https://example.org/n' }];
  const list = tv.collisionCandidates(found, v, notes);
  assert.deepEqual(list.map(c => c.title), ['Paper A', 'Old work']);
  const prompt = tv.collisionPrompt(v.contribution, list);
  assert.match(prompt, /湿地面制动对照/);
  assert.match(prompt, /\[2\] Old work（2008）/);
  const rows = tv.parseCollision('<<<COLLISION_JSON\n[{"n":2,"relation":"same","reason":"同一实验"},{"n":1,"relation":"bogus"}]\nCOLLISION_JSON>>>', list);
  assert.deepEqual(rows.map(r => r.relation), ['unknown', 'same']);
  assert.throws(() => tv.parseCollision('nothing', list), /没有交回/);
});

test('field trend reads OpenAlex yearly counts as a reference and survives a failed request', async () => {
  const asked = [];
  const fetcher = async url => {
    asked.push(url);
    if (asked.length === 2) return { ok: false, status: 503 };
    return { ok: true, json: async () => ({ group_by: [{ key: '2022', count: 10 }, { key: '2023', count: 20 }, { key: '2024', count: 30 }, { key: '2025', count: 40 }] }) };
  };
  const trend = await tv.fieldTrend(['wet braking', 'second', 'third'], fetcher, new Date('2026-06-01'));
  assert.equal(asked.length, 2);
  assert.match(asked[0], /group_by=publication_year/);
  assert.equal(trend.length, 1);
  assert.equal(trend[0].growth, 100);
  assert.match(tv.trendText(trend), /2025 年 40；最近一年比前三年平均多 100%/);
});

test('the value block reaches the lead prompt, the critic prompt and the report', () => {
  assert.match(fp.verdictPrompt('目标', notes, '', { trend: [{ query: 'q', years: [{ year: 2025, count: 3 }], growth: null }] }), /方向热度[\s\S]*value：选题价值打分/);
  assert.match(fp.critiquePrompt('目标', notes, { verdict: 'worth' }), /顶会审稿人[\s\S]*value:\{novelty/);
  const judged = fp.parseVerdict('<<<FIELD_JSON\n' + JSON.stringify({ landscape: 'l', reason: 'r', verdict: 'worth', gaps: ['g [1]'], value: dims(4) }) + '\nFIELD_JSON>>>', { notes });
  assert.equal(judged.value.novelty.score, 4);
  const c = fp.parseCritique('<<<CRITIQUE_JSON\n' + JSON.stringify({ agree: true, note: 'ok', value: critic(3) }) + '\nCRITIQUE_JSON>>>');
  assert.equal(c.value.scoop.score, 3);
  const gate = tv.gate(judged.value, { critic: c.value });
  const md = fp.landscapeMarkdown('目标', judged, null, notes, { valueField: { value: judged.value, criticValue: c.value, valueGate: gate,
    collision: { rows: [{ relation: 'overlap', title: 'Near', year: 2010, reason: '部分', link: '' }] } } });
  assert.match(md, /## 选题价值评估[\s\S]*\| 新颖性 \| 4 \| 3 \|[\s\S]*部分重叠 · Near（2010）[\s\S]*价值关口通过/);
  assert.match(fp.forPrompt({ ...judged, value: judged.value, collision: { rows: [{ relation: 'same', title: 'Old' }] } }), /拟新增的贡献：湿地面制动对照[\s\S]*Old（已做过）/);
});

test('a lead that says worth still waits for the person when the collision check finds the same work', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-value-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj'); fs.mkdirSync(folder);
  const searches = [];
  t.mock.method(fp, 'find', async args => {
    searches.push(args);
    const n = searches.length;
    return { papers: [{ title: n === 1 ? 'Recent braking' : 'Old identical study', link: 'https://example.org/p' + n, year: n === 1 ? 2025 : 2011,
      abstract: 'Robot braking compared on wet floors.' }], found: 1, down: [], downDetails: [], webSources: [] };
  });
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: 'Robot braking compared on wet floors.',
    method: 'm', data: 'd', result: 'Robot braking compared on wet floors.', limits: '未知', found: ['OpenAlex'] })));
  t.mock.method(sources, 'searchMultiPlatform', async args => ({ topic: sources.classifyTopic('', { kind: args.platformQueries.kind }), items: [], diagnostics: [], counterLinks: [] }));
  const marked = (tag, data) => ({ output: '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>' });
  const asked = [];
  const { register } = require('../src/floor-actions');
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], surveyPapers: 12, notesVault: () => null },
    agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => p === 'codex' ? 'claude' : 'codex',
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt) => {
      asked.push(provider + ':' + (prompt.match(/<<<([A-Z_]+)/)?.[1] || ''));
      if (prompt.includes('SURVEY_PLAN_JSON')) return marked('SURVEY_PLAN_JSON', { action: searches.length ? 'finish' : 'search', reason: '先查一批', kind: 'academic',
        queries: ['robot braking wet'], counterQueries: [], webQueries: [], platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 2023, limit: 5 });
      if (prompt.includes('COLLISION_JSON')) return marked('COLLISION_JSON', [{ n: 1, relation: 'overlap', reason: '同方向' }, { n: 2, relation: 'same', reason: '已做过同样的对照' }]);
      if (prompt.includes('FIELD_JSON')) return marked('FIELD_JSON', { landscape: '已有湿地面对照 [1]', done: [], gaps: ['传感器延迟没测 [1]'], verdict: 'worth', reason: '还有空白', suggestion: '',
        value: { ...dims(4), novelty: { score: 4, reason: 'n', nearest: [{ ref: '[1]', diff: '没测延迟' }] }, collisionQueries: ['robot braking wet floor comparison'] } });
      if (prompt.includes('CRITIQUE_JSON')) return marked('CRITIQUE_JSON', { agree: true, note: '核对过', missingQueries: [], value: critic(4) });
      throw Error('unexpected model request ' + prompt.slice(0, 80));
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey'); b.documents.create(folder, 'survey', 'survey', '机器人湿地面制动');
  const state = b.documents.get('survey');
  const ac = new AbortController();
  assert.equal(await b.documents.fieldFirst(state, ac.signal), false);
  const collisionSearch = searches.find(s => s.since === 1990 && s.queries[0] === 'robot braking wet floor comparison');
  assert.ok(collisionSearch, 'the contribution is searched again with no year limit');
  assert.ok(asked.includes('claude:COLLISION_JSON'), 'the independent critic judges the collision');
  assert.equal(state.field.status, 'asked');
  assert.equal(state.field.valueGate.pass, false);
  assert.match(state.field.valueGate.reasons.join(), /已有人做过：Old identical study（2011）/);
  assert.match(fs.readFileSync(state.field.file, 'utf8'), /撞车检查[\s\S]*已做过 · Old identical study/);
});

test('a failed value gate is a card with no recommended answer', () => {
  const cards = require('../src/pending-cards');
  const card = cards.cardFor({ kind: 'field-verdict', label: '读完 3 篇最新论文，选题价值评估没过，要继续吗', verdict: 'worth',
    reason: '还有空白', valueNote: '可能已有人做过：Old' });
  assert.equal(card.recommended, null);
  assert.match(card.why, /不替你推荐/);
  assert.equal(cards.cardFor({ kind: 'field-verdict', label: 'x，要继续吗', verdict: 'worth', reason: '有空白' }).recommended, 0);
  assert.match(card.detail, /选题价值评估没过：可能已有人做过/);
});

test('a survey that failed after the verdict was written resumes from it: no new search, no second verdict call', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj'); fs.mkdirSync(folder);
  let finds = 0, verdicts = 0, breakAfterVerdict = true, garbled = false;
  t.mock.method(fp, 'find', async () => { finds++; return { papers: [{ title: 'Recent braking', link: 'https://example.org/p1', year: 2025, abstract: 'Robot braking compared on wet floors.' }],
    found: 1, down: [], downDetails: [], webSources: [] }; });
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: 'Robot braking compared on wet floors.',
    method: 'm', data: 'd', result: 'r', limits: '未知', found: ['OpenAlex'] })));
  t.mock.method(sources, 'searchMultiPlatform', async args => ({ topic: sources.classifyTopic('', { kind: args.platformQueries.kind }), items: [], diagnostics: [], counterLinks: [] }));
  const measure = fp.checkMeasurements;
  t.mock.method(fp, 'checkMeasurements', (...args) => { if (breakAfterVerdict) throw Error('软件自己的毛病'); return measure(...args); });
  const marked = (tag, data) => ({ output: '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>' });
  const { register } = require('../src/floor-actions');
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], surveyPapers: 1, notesVault: () => null },
    agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => p === 'codex' ? 'claude' : 'codex',
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt) => {
      if (prompt.includes('SURVEY_PLAN_JSON')) return marked('SURVEY_PLAN_JSON', { action: finds ? 'finish' : 'search', reason: '先查一批', kind: 'academic',
        queries: ['robot braking wet'], counterQueries: [], webQueries: [], platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 2023, limit: 5 });
      if (prompt.includes('CRITIQUE_JSON')) return marked('CRITIQUE_JSON', { agree: true, note: '核对过', missingQueries: [], value: critic(4) });
      if (prompt.includes('FIELD_JSON')) {
        verdicts++;
        if (garbled) return { output: '<<<FIELD_JSON\n{"landscape":\nFIELD_JSON>>>' };
        return marked('FIELD_JSON', { landscape: '已有湿地面对照 [1]', done: [], gaps: ['传感器延迟没测 [1]'], verdict: 'pivot', reason: '还有空白', suggestion: '换角度',
          method: { question: '问什么', approach: { input: '视频', output: '状态' }, evidence: [{ claim: 'c', source: 'https://example.org/elsewhere', quote: 'never read', relation: 'supports', scope: 's' }] },
          value: { ...dims(3), collisionQueries: [] } });
      }
      throw Error('unexpected model request ' + prompt.slice(0, 80));
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  const saved = id => path.join(dir, 'documents', id + '-判断存档.json');
  const start = id => { b.floors.assign(folder, floor, id); b.documents.create(folder, id, 'survey', '机器人湿地面制动'); return b.documents.get(id); };
  const run = state => b.documents.fieldFirst(state, new AbortController().signal);

  const state = start('survey');
  await assert.rejects(run(state), /^Error: 判断值不值得做没做成：软件自己的毛病/);
  assert.equal(fs.existsSync(saved('survey')), true);
  breakAfterVerdict = false;
  assert.equal(await run(state), false);
  assert.equal(finds, 1, 'the search is not repeated');
  assert.equal(verdicts, 1, 'the written verdict is used again');
  assert.equal(state.field.status, 'asked');
  assert.equal(state.field.verdict, 'pivot');
  assert.equal(state.field.method.brief.approach, '视频；状态');
  assert.equal(state.field.method.evidence.length, 0);
  assert.equal(fs.existsSync(saved('survey')), false, 'an accepted verdict leaves no checkpoint');

  // 交回的原话真读不懂：先请它只改那一处，仍读不懂才停；材料留着，判断重写一次
  finds = 0; verdicts = 0; garbled = true;
  const second = start('survey2');
  await assert.rejects(run(second), /不是完整的 JSON/);
  garbled = false;
  await run(second);
  assert.equal(finds, 1); assert.equal(verdicts, 3);
});

test('a checkpoint is only used for the same goal and settings, within a day, and by the same AI', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-checkpoint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { open, KEEP_MS } = require('../src/survey-checkpoint');
  const a = open(dir, 'r', { goal: 'g' }, { now: () => 1000 });
  a.saveAnswer('codex', 'nothing gathered yet'); assert.equal(a.answer('codex'), null);
  a.saveGathered({ notes: [1] }); a.saveAnswer('codex', 'raw');
  const again = open(dir, 'r', { goal: 'g' }, { now: () => 2000 });
  assert.deepEqual(again.gathered(), { notes: [1] }); assert.equal(again.answer('codex'), 'raw'); assert.equal(again.answer('claude'), null);
  assert.equal(open(dir, 'r', { goal: 'other' }, { now: () => 2000 }).gathered(), null);
  assert.equal(open(dir, 'r', { goal: 'g' }, { now: () => 1000 + KEEP_MS }).gathered(), null);
  again.clear(); assert.equal(open(dir, 'r', { goal: 'g' }, { now: () => 2000 }).gathered(), null);
});
