'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const guidance = require('../src/research-guidance');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');
const { Documents } = require('../src/documents');
const { decisions, unsupportedClaims } = require('../src/research-evidence');

const catalogue = { indexes: { openalex: 'OpenAlex', pubmed: 'PubMed' }, platforms: ['github_repos', 'sec_edgar'], web: true, remaining: 12 };
const rawPlan = query => ({ action: 'search', reason: '查能区分两种解释的一手证据', kind: 'academic', queries: [query], counterQueries: [], webQueries: [],
  platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 1990, limit: 2, snowball: false });
const parse = data => guidance.parsePlan('<<<SURVEY_PLAN_JSON\n' + JSON.stringify(data) + '\nSURVEY_PLAN_JSON>>>', catalogue);
const plan = q => parse(rawPlan(q));
const signal = () => new AbortController().signal;
const pending = note => ({ judged: { reason: '保留局部结论' }, critic: { by: 'antigravity', agree: false, note, missingQueries: [note] } });

test('the research lead chooses sources and historical scope without a keyword classifier overriding it', async () => {
  const picked = parse({ ...rawPlan('clinical fatigue'), kind: 'applied', indexes: ['pubmed'], platforms: [], since: 1995 });
  assert.deepEqual(picked.indexes, ['pubmed']);
  assert.deepEqual(picked.platforms, []);
  let from;
  const found = await fp.find({ queries: picked.queries, since: picked.since, now: new Date('2026-12-07'),
    indexes: { pubmed: async (_, n, year) => { from = year; return [{ title: 'Foundational fatigue study', year: 1996, cites: 0, link: 'https://example.org/study' }]; } } });
  assert.equal(from, 1995);
  assert.equal(found.papers.length, 1, 'an older, little-cited but relevant paper is retained');
  let requests = 0;
  const platforms = await sources.searchMultiPlatform({ goal: 'YOLO 疲劳检测', platforms: [], queries: ['fatigue'],
    preferences: { preferredFor: () => ['github_repos'] }, fetcher: async () => { requests++; throw Error('not selected'); } });
  assert.equal(requests, 0);
  assert.deepEqual(platforms.items, []);
});

test('a search plan keeps what can be used: unknown tools and private queries are left out, the allowance is never exceeded; local-language public searches work', () => {
  assert.throws(() => parse({ ...rawPlan('fatigue'), indexes: ['imaginary'] }), /可调用的来源/, 'nothing usable is left');
  assert.deepEqual(parse({ ...rawPlan('fatigue'), indexes: ['imaginary', 'pubmed'] }).indexes, ['pubmed']);
  assert.throws(() => parse(rawPlan('use /Users/me/private.txt')), /私人信息/);
  const mixed = parse({ ...rawPlan('fatigue'), queries: ['fatigue', 'use /Users/me/private.txt', 'me@example.org results'] });
  assert.deepEqual(mixed.queries, ['fatigue']);
  assert.equal(parse({ ...rawPlan('fatigue'), limit: 50 }).limit, 12);
  const long = 'fatigue detection '.repeat(20).trim();
  assert.deepEqual(parse(rawPlan(long)).queries, [long], 'the words of a query are the AI\'s');
  const loose = parse({ ...rawPlan('fatigue'), kind: '综述', since: '去年', limit: null, snowball: 'yes', platformQueries: '没有' });
  assert.deepEqual([loose.kind, loose.limit, loose.snowball], ['hybrid', 10, false]);
  assert.throws(() => guidance.parsePlan('just ask the user', catalogue), /没有交回/);
  assert.deepEqual(parse({ ...rawPlan('疲劳检测'), webQueries: ['site:gov.cn 飞行员 疲劳'] }).webQueries, ['site:gov.cn 飞行员 疲劳']);
  assert.equal(parse({ action: 'finish', reason: '已有直接证据，可以开展验证' }).action, 'finish');
  assert.notEqual(guidance.planKey(plan('fatigue')), guidance.planKey(parse({ ...rawPlan('fatigue'), snowball: true })),
    'tracing citations is a new lookup, even with the same keywords');
});

test('previously read papers do not take the next batch slots away from new evidence', async () => {
  const found = await fp.find({ queries: ['braking limits'], limit: 1, exclude: ['https://doi.org/10.1234/read', 'https://arxiv.org/abs/2501.12345'],
    indexes: { openalex: async () => [
      { title: 'Already read high ranking study', year: 2026, cites: 10000, doi: '10.1234/read' },
      { title: 'Another previously read study', year: 2026, cites: 5000, link: 'https://arxiv.org/pdf/2501.12345v2.pdf' },
      { title: 'New independent counterevidence', year: 2026, cites: 0, link: 'https://example.org/new' },
    ] } });
  assert.equal(found.found, 3);
  assert.deepEqual(found.papers.map(p => p.title), ['New independent counterevidence']);
});

test('three successive evidence gaps are researched and independently re-reviewed, without a person passing messages', async () => {
  const history = [{ plan: plan('baseline'), added: 1 }];
  const searched = [], reviewed = [];
  const out = await guidance.followups({ current: pending('wet surface'), history, remaining: 10, signal: signal(),
    propose: async ({ critic }) => plan(critic.missingQueries[0]),
    collect: async p => { searched.push(p.queries[0]); return { added: 1, read: 1 }; }, save: async () => {},
    assess: async h => {
      reviewed.push(h.length);
      return searched.length < 3 ? pending(['wet surface', 'yaw control', 'independent replication'][searched.length])
        : { judged: { reason: '限定工况下可验证' }, critic: { by: 'antigravity', agree: true, note: '核对通过' } };
    } });
  assert.deepEqual(searched, ['wet surface', 'yaw control', 'independent replication']);
  assert.deepEqual(reviewed, [2, 3, 4]);
  assert.equal(out.critic.agree, true);
  assert.equal(out.history.length, 4);
});

test('an empty lookup can change sources; repeating a plan cannot loop or silently overrule the critic', async () => {
  const initial = plan('first query');
  let calls = 0;
  const out = await guidance.followups({ current: pending('need primary data'), history: [{ plan: initial, added: 0 }], remaining: 4, signal: signal(),
    propose: async () => plan('other source'), collect: async () => { calls++; return { added: 0, read: 0 }; },
    save: async () => {}, assess: async () => pending('need primary data') });
  assert.equal(calls, 1);
  assert.match(out.reason, /已查过/);
  assert.equal(out.critic.agree, false);
  assert.equal(out.judged.reason, '保留局部结论');
});

test('budget interruption and cancellation stop follow-ups; an explicit finish keeps unresolved disagreement', async () => {
  const history = [{ plan: plan('first'), added: 1 }];
  let calls = 0;
  const args = { current: pending('missing'), history, remaining: 3, signal: signal(),
    propose: async () => plan('new'), collect: async () => { calls++; return { added: 1, read: 1 }; }, save: async () => {}, assess: async () => pending('missing') };
  await assert.rejects(guidance.followups({ ...args, propose: async () => { throw Error('预算需要确认'); } }), /预算/);
  assert.equal(calls, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(guidance.followups({ ...args, signal: controller.signal }), { name: 'AbortError' });
  const out = await guidance.followups({ ...args, propose: async () => ({ action: 'finish', reason: '改用探索实验，尚不能宣布成功' }) });
  assert.equal(out.critic.agree, false);
  assert.match(out.reason, /探索实验/);
  assert.equal(calls, 0);
});

test('web summaries become source text only after retrieval, and a failed page stays a lead', async () => {
  const items = [{ link: 'https://example.org/a', source: 'AI', report: true, abstract: 'claimed success' },
    { link: 'https://example.org/b', source: 'AI', report: true, abstract: 'claimed success' }];
  const diagnostics = [];
  await sources.readFoundSources(items, { limit: 2, signal: signal(), diagnostics,
    read: async url => { if (url.endsWith('/b')) throw Error('unavailable'); return { text: 'Actual source: limited to controlled starts.' }; } });
  assert.equal(items[0].report, false);
  assert.match(items[0].abstract, /controlled starts/);
  assert.doesNotMatch(items[0].abstract, /claimed success/);
  assert.equal(items[1].report, true);
  assert.equal(diagnostics.length, 1);
  const web = require('../src/ai-web-search');
  const result = await web.search({ goal: 'braking', signal: signal(), engines: [{ id: 'codex', run: async () => ({ output:
    '<<<SOURCES\n' + JSON.stringify([{ title: 'Unfetched paper', url: 'https://arxiv.org/abs/2501.12345', kind: 'paper', summary: 'All starts are safe' }]) + '\nSOURCES>>>' }) }] });
  const note = await fp.readOne(result.groups[0].items[0], async () => { throw Error('unavailable'); });
  assert.equal(note.depth, '未读到');
  assert.equal(note.text, '');
});

test('the real survey entry uses the chosen sources, follows two new gaps, and publishes only its fresh independent review', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-autonomy-entry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'tita'); fs.mkdirSync(folder);
  const searches = [], authors = [], reviews = [];
  t.mock.method(fp, 'find', async args => {
    searches.push({ queries: args.queries, since: args.since, indexes: Object.keys(args.indexes) });
    return { papers: [{ title: args.queries[0], link: 'https://example.org/p' + searches.length }], found: 1, down: [], downDetails: [], webSources: [] };
  });
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: 'Controlled initial conditions were measured.',
    method: '原文对照', data: 'controlled starts', result: 'Controlled initial conditions were measured.', limits: '未测外部扰动', found: ['测试文献库'] })));
  t.mock.method(sources, 'searchMultiPlatform', async args => {
    assert.deepEqual(args.platforms, []);
    return { topic: sources.classifyTopic('', { kind: args.platformQueries.kind }), items: [], diagnostics: [], counterLinks: [] };
  });
  const marked = (tag, data) => ({ output: '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>' });
  const { register } = require('../src/floor-actions');
  const VALUE = { novelty: { score: 4, reason: '只测过受控初态', nearest: [{ ref: '[1]', diff: '没有外部扰动' }] },
    significance: { score: 4, reason: '制动安全', refs: ['[1]'] }, feasibility: { score: 4, reason: '仿真可做', refs: ['[1]'] },
    scoop: { score: 4, reason: '没见同类', refs: ['[1]'] }, contribution: '外部扰动下的制动对照', collisionQueries: [] };
  const CRITIC_VALUE = Object.fromEntries(['novelty', 'significance', 'feasibility', 'scoop'].map(k => [k, { score: 4, reason: '同意' }]));
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], notesVault: () => null, surveyDepth: 'deep' },   // two rounds of gaps: a deep survey's
    agents: () => ['codex', 'antigravity', 'claude'].map(id => ({ id })), critic: p => p === 'antigravity' ? 'claude' : 'antigravity',
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt) => {
      if (prompt.includes('SURVEY_PLAN_JSON')) {
        authors.push(provider);
        return marked('SURVEY_PLAN_JSON', rawPlan(['baseline', 'wet surface', 'sensor delay'][searches.length]));
      }
      if (prompt.includes('FIELD_JSON')) return marked('FIELD_JSON', { landscape: '目前只支持受控初态', done: [], gaps: ['外部扰动待测 [1]'],
        verdict: 'worth', reason: '可以开展限定工况下的验证', suggestion: '', value: VALUE,
        method: { question: '怎样区分滑移与控制延迟', hypotheses: [{ claim: '控制延迟影响制动', falsification: '固定初速缩短延迟仍无改善' }],
          evidence: [{ claim: '资料采用受控初态', source: 'https://example.org/p' + searches.length,
            quote: 'Controlled initial conditions were measured.', relation: 'mentions', scope: '受控初态' }], questions: ['湿地面下是否仍成立'] } });
      if (prompt.includes('CRITIQUE_JSON')) {
        reviews.push(provider);
        return marked('CRITIQUE_JSON', { agree: searches.length === 3, value: CRITIC_VALUE, note: searches.length === 3 ? '已核对限定结论' : '需要进一步查证',
          missingQueries: searches.length === 3 ? [] : [['wet surface'], ['sensor delay']][searches.length - 1] });
      }
      throw Error('unexpected model request');
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey'); b.documents.create(folder, 'survey', 'survey', 'tita 刹车方向');
  const state = b.documents.get('survey');
  assert.equal(await b.documents.fieldFirst(state, signal()), true);
  assert.deepEqual(searches.map(s => s.queries[0]), ['baseline', 'wet surface', 'sensor delay']);
  assert.ok(searches.every(s => s.since === 1990 && s.indexes.join() === 'openalex'));
  assert.ok(authors.every(p => p === 'codex'));
  assert.ok(reviews.every(p => p !== 'codex'));
  assert.equal(state.field.critic.agree, true);
  assert.equal(state.field.read, 3);
  assert.equal(state.field.inquiry.history.length, 3);
  assert.match(fs.readFileSync(state.field.file, 'utf8'), /自主查证过程/);
  assert.equal(state.field.valueGate.pass, true);
  assert.match(fs.readFileSync(state.field.file, 'utf8'), /选题价值评估/);
  assert.equal(state.field.method.hypotheses.length, 1);
  const [lab] = b.floors.add(folder, [{ template: 'research' }]); b.floors.assign(folder, lab, 'lab');
  b.research.create('lab', folder, '研究刹车');
  assert.match(b.manager.context(folder, 'lab'), /怎样区分滑移与控制延迟/);
  assert.match(b.manager.context(folder, 'lab'), /Controlled initial conditions/);
  assert.deepEqual(b.floors.floor(folder, floor).horizon.questions, ['湿地面下是否仍成立']);
});

test('survey drafting can request more than one distinct supplement; repeated missing evidence is marked 待核实', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-guidance-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asked = [];
  const docs = new Documents({ dir, changed() {}, manager: { literature: async (_, q) => { asked.push(q.text); return { status: 'done' }; } } });
  docs.create(dir, 'survey', 'survey', 'tita 刹车');
  const s = docs.get('survey');
  for (const q of ['低附着对照', '传感器延迟']) assert.equal(await docs.supplementSurvey(s, q), true);
  assert.deepEqual(asked, ['低附着对照', '传感器延迟']);
  assert.equal(await docs.supplementSurvey(s, '低附着对照'), 'open');
  assert.equal(asked.length, 2);
  assert.deepEqual(s.unverified, [{ text: '低附着对照', kind: 'gap' }]);
});

test('a supplement the floor could not find goes on as unverified instead of stopping the survey', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-declined-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const docs = new Documents({ dir, changed() {}, manager: { literature: async () => ({ status: 'declined', decision: '引用的网址读不到' }) } });
  docs.create(dir, 'survey', 'survey', 'CartPole PPO');
  const s = docs.get('survey');
  assert.equal(await docs.supplementSurvey(s, 'RL Zoo 的 PPO 参数'), true);
  assert.match(s.feedback, /没有拿到可读的原文（引用的网址读不到）[\s\S]*待验证/);
  assert.equal(s.waitingForTicket, undefined);
  assert.equal(await docs.supplementSurvey(s, 'RL Zoo 的 PPO 参数'), 'open');
});

test('missing literature may motivate a concrete experiment, but cannot support a claim that it already works', () => {
  const receipts = [{ id: 't1', question: '湿地面能否稳定停车', sources: [], status: 'declined' }];
  assert.throws(() => decisions({ evidenceDecisions: [{ ticket: 't1', action: 'keep', reason: '已经能做到', quote: '不存在的原文' }] }, receipts), /对照回单原文/);
  assert.throws(() => decisions({ evidenceDecisions: [{ ticket: 't1', action: 'test', reason: '试试' }] }, receipts), /验证办法/);
  const result = decisions({ evidenceDecisions: [{ ticket: 't1', action: 'test', reason: '未找到对应工况的实测',
    hypothesis: '降低初速度可能减少打滑', test: '在已批准仿真范围内对照两档初速度；记录距离与失稳' }] }, receipts);
  assert.equal(result[0].action, 'test');
  assert.equal(result[0].quote, undefined);
  assert.equal(unsupportedClaims(receipts)[0].claim, receipts[0].question);
});

test('public technical queries with slashes and omitted platformQueries work, private paths/emails stay blocked, and supplementSurvey is bounded', async t => {
  const parsed = parse({ ...rawPlan('sim/real CI/CD transfer'), webQueries: ['site:arxiv.org/abs BERT/RoBERTa'], platformQueries: null });
  assert.deepEqual(parsed.queries, ['sim/real CI/CD transfer']);
  assert.deepEqual(parsed.webQueries, ['site:arxiv.org/abs BERT/RoBERTa']);
  assert.deepEqual(parsed.platformQueries.code, []);
  assert.throws(() => parse(rawPlan('contact alice@corp.example for data')), /私人信息/);
  assert.throws(() => parse(rawPlan('check C:\\Users\\alice\\notes.txt')), /私人信息/);
  assert.equal(require('../src/source-link').sourceKey(undefined), '');
  assert.equal(require('../src/source-link').sourceKey(null), '');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const docs = new Documents({ dir, changed() {}, manager: { literature: async () => ({ status: 'done' }) } });
  docs.create(dir, 'survey', 'survey', 'tita 刹车');
  const s = docs.get('survey');
  for (let i = 1; i <= 2; i++) assert.equal(await docs.supplementSurvey(s, '独立问题 ' + i), true);
  assert.equal(await docs.supplementSurvey(s, '独立问题 3；独立问题 4'), 'open');
  assert.equal(s.surveySearchHistory.length, 2);
  assert.deepEqual(s.unverified.map(p => [p.text, p.cut]), [['独立问题 3', true], ['独立问题 4', true]]);
});

test('没有 AI 交回检索计划时，按课题公开词兜底一批，且计划能进入去重记录', () => {
  const { topicQueries } = require('../src/topic-keywords');
  const queries = topicQueries('四足机器人爬楼梯的步态控制');
  assert.ok(queries.length, '示例课题应能生成公开检索词');
  const plan = guidance.fallbackPlan({ queries: [...queries, '/Users/someone/私人项目', ''], indexes: ['openalex'], platforms: ['github'], remaining: 30, since: 2023 });
  assert.equal(plan.action, 'search');
  assert.equal(plan.fallback, true);
  assert.ok(plan.queries.every(q => queries.includes(q)), '只用课题生成的公开词');
  assert.equal(plan.limit, 12);
  assert.deepEqual(plan.webQueries, []);
  assert.doesNotThrow(() => guidance.planKey(plan));
  assert.equal(guidance.fallbackPlan({ queries: [], indexes: ['openalex'], platforms: [], remaining: 5, since: 2023 }), null);
});
