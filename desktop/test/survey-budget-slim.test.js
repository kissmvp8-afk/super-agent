'use strict';
// 默认档位瘦身与省额度（2027-01-02，用户）：常规课题走标准档；补查有上限、点评同意就收住；不深的调研用标准档模型，独立复核照旧由另一家做。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DEPTH_TIERS } = require('../src/deep-research');
const guidance = require('../src/research-guidance');
const { Documents, surveySize, handoff } = require('../src/documents');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');
const { modelFor } = require('../src/providers');

const marked = (tag, data) => '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>';
const catalogue = { indexes: { openalex: 'OpenAlex' }, platforms: [], web: false, remaining: 16 };
const rawPlan = (query, more = {}) => ({ action: 'search', reason: '查证据', kind: 'academic', queries: [query], counterQueries: [], webQueries: [],
  platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 2020, limit: 10, snowball: false, ...more });
const parse = (raw, context = catalogue) => guidance.parsePlan(marked('SURVEY_PLAN_JSON', raw), context);

test('the tiers: fewer papers, and only deep opens Deep Research and traces citations by itself', () => {
  assert.deepEqual(Object.values(DEPTH_TIERS).map(t => [t.id, t.paperLimit, t.useDeepResearch, t.snowball, t.followRounds]),
    [['quick', 8, false, false, 0], ['standard', 16, false, false, 1], ['deep', 28, true, true, 2]]);
});

test('scopePrompt: an ordinary topic, its first look at novelty included, is standard; deep is for the person who asks for it', () => {
  const lines = guidance.scopePrompt('判断湿滑地面制动补偿有没有创新性', DEPTH_TIERS).split('\n');
  const of = id => lines.find(l => l.startsWith(id + '：'));
  assert.match(of('standard'), /默认档/);
  for (const words of ['日常科研课题探索', '创新性初判', '方法比较', '下一步实验切入点']) assert.ok(of('standard').includes(words), words);
  assert.match(of('deep'), /只有用户明确要求深度综述、全面系统的文献调研或引文追踪，或者课题跨好几个学科、体量极大时才选/);
  assert.match(of('deep'), /只是要判断创新性或价值、会影响后面的实验，还不用选它。拿不准选 standard/);
  assert.match(of('quick'), /具体参数[\s\S]*清单[\s\S]*快速扫一眼/);
  assert.ok(lines.some(l => /快慢、深浅或篇数的，一律照用户说的定/.test(l)));
  assert.ok(lines.some(l => l.includes('quick 8，standard 16，deep 28')));
});

test('a number of papers the person named is kept apart from the AI\'s own estimate', () => {
  const read = more => guidance.parseScope(marked('SURVEY_SCOPE_JSON', { depth: 'standard', papers: 40, reason: '', ...more }), DEPTH_TIERS);
  assert.equal(read({ papersSaid: true }).papersSaid, true);
  for (const more of [{}, { papersSaid: false }, { papersSaid: 'true' }, { papersSaid: true, papers: null }]) assert.equal(read(more).papersSaid, undefined, JSON.stringify(more));
});

test('citations: the plan starts from the tier\'s habit and the AI may still decide otherwise', () => {
  const prompt = snowball => guidance.planPrompt('g', { ...catalogue, snowball });
  assert.match(prompt(false), /默认不追，写 false；确实要靠引文脉络才能判断时可以写 true[\s\S]*"snowball":false/);
  assert.match(prompt(true), /默认追[\s\S]*"snowball":true/);
  const silent = rawPlan('q'); delete silent.snowball;
  assert.deepEqual([false, true].map(snowball => parse(silent, { ...catalogue, snowball }).snowball), [false, true]);
  assert.equal(parse(rawPlan('q', { snowball: true })).snowball, true);
  assert.equal(parse(rawPlan('q'), { ...catalogue, snowball: true }).snowball, false);
});

// one run of the follow-up loop; answers: what each reassessment says, the last one repeated
async function follow({ depth, current, answers = [current], remaining = 10 }) {
  let n = 0;
  const history = [{ plan: parse(rawPlan('first')), added: 1 }];
  const out = await guidance.followups({ current, history, remaining, maxRounds: DEPTH_TIERS[depth].followRounds, signal: new AbortController().signal,
    propose: async () => parse(rawPlan('again ' + n)), collect: async () => ({ added: 1, read: 1 }), save: async () => {},
    assess: async () => answers[Math.min(n++, answers.length - 1)] });
  return { rounds: n, ...out };
}
const critic = (agree, ...missingQueries) => ({ judged: {}, critic: { by: 'claude', agree, note: '', missingQueries } });

test('followups: a critic that disagrees and names the gap starts at most 0, 1 or 2 rounds by depth, and the rest is kept', async () => {
  for (const [depth, rounds] of [['quick', 0], ['standard', 1], ['deep', 2]]) {
    const out = await follow({ depth, current: critic(false, '湿地面', '传感器延迟') });
    assert.equal(out.rounds, rounds, depth);
    assert.deepEqual(out.open, ['湿地面', '传感器延迟']);
    assert.match(out.reason, rounds ? new RegExp('已补查 ' + rounds + ' 轮') : /这次的深度不再补查/);
    assert.equal(out.critic.agree, false, 'the disagreement is not smoothed over');
  }
});

test('followups: agreeing ends it at any depth, whatever else the critic would look up', async () => {
  for (const depth of ['standard', 'deep']) {
    const out = await follow({ depth, current: critic(true, '顺手再看看低温') });
    assert.equal(out.rounds, 0);
    assert.deepEqual(out.open, ['顺手再看看低温']);
    assert.match(out.reason, /已同意主判断/);
  }
  const settled = await follow({ depth: 'deep', current: critic(false, 'a'), answers: [critic(true)] });
  assert.deepEqual([settled.rounds, settled.reason, settled.open], [1, '', []]);
  assert.equal((await follow({ depth: 'deep', current: critic(false) })).rounds, 0, 'nothing named, nothing to look for');
});

test('followups: with no original material at all one more round is always allowed, and never an endless one', async () => {
  const nothing = { judged: {}, critic: null, needsSources: true };
  for (const [depth, rounds] of [['quick', 1], ['standard', 1], ['deep', 2]]) {
    const out = await follow({ depth, current: nothing });
    assert.equal(out.rounds, rounds, depth);
    assert.equal(out.needsSources, true);
  }
  assert.equal((await follow({ depth: 'standard', current: nothing, remaining: 0 })).rounds, 1);
  const quick = await follow({ depth: 'quick', current: nothing, answers: [critic(false, 'x')] });
  assert.deepEqual([quick.rounds, quick.open], [1, ['x']], 'material found: the depth\'s own limit holds again');
  assert.match(quick.reason, /已补查 1 轮/);
});

test('surveySize: strong models for a deep survey and for what came back; /survey depth wins over the AI\'s choice', () => {
  const at = (depth, more = {}) => ({ template: 'survey', goal: 'g', drafts: 0, feedback: '', ...(depth ? { scope: { depth, goal: 'g' } } : {}), ...more });
  for (const s of [at('quick'), at('standard'), at(null), at('standard', { drafts: 1, feedback: '已补查' }), at('deep', { factCheck: true })]) assert.equal(surveySize(s), 'normal');
  assert.equal(surveySize(at('deep')), null);
  for (const depth of ['quick', 'standard']) for (const more of [{ reviewHistory: [{ note: '和原文矛盾' }] }, { needsStrong: true }])
    assert.equal(surveySize(at(depth, more)), null, JSON.stringify(more));
  assert.equal(surveySize(at(null), 'deep'), null);
  assert.equal(surveySize(at('deep'), 'standard'), 'normal');
  assert.equal(surveySize({ template: 'writing' }), null);
});

const HINT = /前序选题评估已完成检索、阅读与独立点评，结论见下方领域现状；请优先直接基于已有材料整理成简洁可执行的交付报告，无需重复全网翻搜相同方向。/;
const TEXT = 'Braking distance was measured on a wet floor at 1 m/s.';
function report(t, field, { first = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-slim-draft-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], sizes = [], options = [{ title: '补偿', tradeoff: '能缩短距离' }, { title: '限速', tradeoff: '简单但慢' }];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async () => {},
    who: (author, template, step, size) => { sizes.push([step, size]); return { maker: 'codex', checker: 'claude' }; },
    deepResearch: async () => ({ by: null, quick: true }), fieldReview: async () => assert.fail('the field is judged already'),
    surveyTexts: async () => ({ S1: TEXT }), manager: { context: () => '', papers: () => [], literature: async () => ({ status: 'done' }) },
    runAI: async (provider, prompt, { activity, mode, web }) => {
      calls.push({ step: activity.step, provider, prompt, mode, web });
      if (calls.length === 1 && first) return { output: first };
      assert.ok(calls.length < 8, 'the survey keeps going round');
      return { output: marked('DOCUMENT_JSON', activity.step === 'draft' ? { options, chosen: '补偿', reason: '距离更短', sources: ['https://example.org/p1'] }
        : { pass: true, note: '通过', checks: options.map(o => ({ option: o.title, source: 'S1', quote: TEXT, reason: '原文实测' })) }) };
    } });
  docs.create(dir, 'r1', 'survey', '湿滑地面制动');
  docs.save({ ...docs.get('r1'), deep: { status: 'none', quick: true }, field });
  return { docs, calls, sizes, run: async () => { await docs.start('r1'); return docs.get('r1'); } };
}
const FIELD = { status: 'done', verdict: 'worth', reason: '有空白', landscape: '已有实测', done: ['干地面'], gaps: ['湿地面'], read: 12, by: 'codex',
  inquiry: { history: [], reason: '独立点评已同意主判断', open: ['低温工况'] } };

test('the report is written from the findings already there, and another company still reviews it', async t => {
  const x = report(t, FIELD); await x.run();
  const [draft, review] = ['draft', 'review'].map(step => x.calls.find(c => c.step === step));
  assert.match(draft.prompt, HINT);
  assert.ok(draft.prompt.search(HINT) < draft.prompt.indexOf('【开工前的领域现状'), 'the findings follow the hint');
  assert.match(draft.prompt, /待后续核实\/实验验证[^\n]*低温工况/);
  assert.equal(draft.web, true, 'a hint only: it can still search');
  assert.doesNotMatch(review.prompt, HINT);
  assert.deepEqual([draft.provider, review.provider], ['codex', 'claude']);
  assert.deepEqual(x.sizes[0], ['draft', 'normal']);
  for (const field of [{ status: 'done', followup: true }, { status: 'done', offline: true }]) {
    const y = report(t, field); await y.run();
    assert.doesNotMatch(y.calls[0].prompt, HINT, 'no findings, no hint');
  }
});

test('what was left unchecked is written under the delivered conclusion', () => {
  const text = handoff('survey', { options: [], chosen: '补偿', reason: '距离更短', discarded: [], sources: [], later: ['低温工况'] });
  assert.match(text, /^推荐「补偿」。距离更短\n待后续核实\/实验验证：低温工况\n/);
});

test('a draft that cannot be used, or a report the person wants done again, goes to the strong model', async t => {
  for (const first of ['写好了', marked('DOCUMENT_JSON', { options: [], sources: ['https://example.org/p1'] })]) {   // no report at all, and one with nothing to compare
    const x = report(t, FIELD, { first });
    assert.equal((await x.run()).status, 'waiting');
    await x.run();
    assert.deepEqual(x.sizes.filter(([step]) => step === 'draft').map(([, size]) => size).slice(0, 2), ['normal', null]);
  }
  const y = report(t, FIELD);
  y.docs.start = () => {}; t.mock.method(y.docs, 'resume', () => {});
  const dir = y.docs.get('r1').folder;
  y.docs.supply(dir, 'r1', { note: '再考虑低温' });
  assert.equal(surveySize(y.docs.get('r1')), 'normal', 'a note before anything was written');
  y.docs.save({ ...y.docs.get('r1'), draft: { options: [] }, status: 'done' });
  y.docs.supply(dir, 'r1', { note: '结论太笼统，重写' });
  assert.equal(surveySize(y.docs.get('r1')), null);
});

// the real wiring of floor-actions.js up to the verdict. said(kind, n) may answer the nth question of that kind instead of the usual answer.
async function wired(t, { scope = { depth: 'standard', papers: 16, reason: '常规' }, settings = {}, ids = ['codex', 'claude'], said = () => null, plan = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-slim-')), folder = path.join(dir, 'proj');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(folder);
  const found = [], asked = [], count = {};
  t.mock.method(fp, 'find', async args => {
    found.push({ limit: args.limit, snowball: args.snowball, queries: args.queries });
    return { papers: [{ title: 'Wet braking ' + found.length, link: 'https://example.org/p' + found.length, year: 2025, abstract: TEXT }], found: 1, down: [], downDetails: [], webSources: [] };
  });
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: p.abstract, method: '实测', data: 'wet floor', result: p.abstract, limits: '未测低温', found: ['OpenAlex'] })));
  t.mock.method(sources, 'searchMultiPlatform', async a => ({ topic: sources.classifyTopic('', { kind: a.platformQueries?.kind }), items: [], diagnostics: [], counterLinks: [] }));
  const part = { score: 4, reason: '有依据', refs: ['[1]'] };
  const b = require('../src/floor-actions').register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'gpt-6.3-astra' } }, critics: [], notesVault: () => null, surveyDepth: null, surveyEngine: 'gemini', ...settings },
    agents: () => ids.map(id => ({ id })), critic: p => ids.find(id => id !== p), researchInDepth: async () => ({ by: 'gemini', text: '报告', links: [], tried: [] }),
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt, options) => {
      const kind = ['SURVEY_SCOPE_JSON', 'SURVEY_PLAN_JSON', 'FIELD_JSON', 'CRITIQUE_JSON'].find(tag => prompt.includes('<<<' + tag));
      const n = count[kind] = (count[kind] || 0) + 1;
      asked.push({ kind, provider, model: options.model, level: options.level, prompt });
      return { output: said(kind, n) ?? marked(kind, { SURVEY_SCOPE_JSON: scope, SURVEY_PLAN_JSON: rawPlan('query ' + n, plan),
        FIELD_JSON: { landscape: '已有实测 [1]', done: [], gaps: ['低温未测 [1]'], verdict: 'worth', reason: '有空白', suggestion: '',
          value: { novelty: { ...part, nearest: [{ ref: '[1]', diff: '补低温' }] }, significance: part, feasibility: part, scoop: part, contribution: '低温制动补偿', collisionQueries: [] } },
        CRITIQUE_JSON: { agree: false, note: '缺低温', missingQueries: ['低温制动'], value: { novelty: part, significance: part, feasibility: part, scoop: part } } }[kind]) };
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey'); b.documents.create(folder, 'survey', 'survey', '湿滑地面制动补偿有没有创新性');
  const state = b.documents.get('survey'), signal = new AbortController().signal;
  await b.documents.researchFirst(state, signal);
  const error = await b.documents.fieldFirst(state, signal).then(() => null, e => e);
  const of = kind => asked.filter(a => a.kind === kind).map(a => [a.provider, a.model, a.level]);
  return { state, found, of, error, asked };
}
const NORMAL = { lead: ['codex', modelFor('codex', 'normal'), 'normal'], critic: ['claude', modelFor('claude', 'normal'), 'normal'] };

test('a standard survey: no deep research, one more round for a critic that still disagrees, normal models, two companies', async t => {
  const { state, found, of, error } = await wired(t);
  assert.ifError(error);
  assert.equal(state.deep.quick, true);
  assert.deepEqual(found.map(f => f.snowball), [false, false]);
  assert.deepEqual(of('FIELD_JSON'), [NORMAL.lead, NORMAL.lead]);
  assert.deepEqual(of('CRITIQUE_JSON'), [NORMAL.critic, NORMAL.critic]);
  assert.ok(of('SURVEY_PLAN_JSON').every(([, , level]) => level === 'normal'));
  assert.equal(state.field.inquiry.history.length, 2);
  assert.deepEqual(state.field.inquiry.open, ['低温制动']);
  assert.equal(state.field.status, 'asked', 'a disagreement is still the person\'s to settle');
  assert.match(fs.readFileSync(state.field.file, 'utf8'), /收束原因：已补查 1 轮[\s\S]*## 待后续核实\/实验验证\n\n- 低温制动/);
});

test('a deep survey, chosen by the AI or fixed by the person, keeps the strong models, the citations and two rounds', async t => {
  for (const more of [{ scope: { depth: 'deep', papers: 28, reason: '用户要综述' } }, { settings: { surveyDepth: 'deep' } }]) {
    const silent = { snowball: undefined };   // left to the tier
    const { state, found, of, error } = await wired(t, { ...more, plan: silent });
    assert.ifError(error);
    assert.equal(state.deep.by, 'gemini');
    assert.deepEqual(found.map(f => f.snowball), [true, true, true]);
    assert.deepEqual(of('FIELD_JSON')[0], ['codex', 'gpt-6.3-astra', 'hard']);
    assert.deepEqual(of('CRITIQUE_JSON')[0], ['claude', modelFor('claude', 'hard'), undefined]);
    assert.ok(of('SURVEY_PLAN_JSON').every(([, , level]) => level === 'normal'), 'arranging the search is routine at every depth');
    t.mock.restoreAll();
  }
});

test('what the person set stays: the research model they picked, and the strong critic of 「质量优先」', async t => {
  const { of } = await wired(t, { settings: { researchPinned: true, dispatchMode: 'quality' } });
  assert.deepEqual(of('FIELD_JSON')[0], ['codex', 'gpt-6.3-astra', 'hard']);
  assert.deepEqual(of('CRITIQUE_JSON')[0], ['claude', modelFor('claude', 'hard'), undefined]);
});

test('an answer that cannot be used moves to the strong model of the same company, critic and lead apart', async t => {
  const unclear = await wired(t, { said: (kind, n) => (kind === 'CRITIQUE_JSON' && n === 1 ? '看着还行' : null) });
  assert.ifError(unclear.error);
  assert.deepEqual(unclear.of('CRITIQUE_JSON').slice(0, 2), [NORMAL.critic, ['claude', modelFor('claude', 'hard'), undefined]]);
  assert.equal(unclear.state.field.critic.by, 'claude');
  t.mock.restoreAll();
  const chat = await wired(t, { said: (kind, n) => (kind === 'FIELD_JSON' && n === 1 ? '我判断值得做' : null) });
  assert.ifError(chat.error);
  assert.deepEqual(chat.of('FIELD_JSON').slice(0, 2), [NORMAL.lead, ['codex', 'gpt-6.3-astra', 'hard']]);
});

test('the number of papers the person named is searched for at once, in a standard survey too', async t => {
  const agree = kind => (kind === 'CRITIQUE_JSON' ? marked(kind, { agree: true, note: '核对过', missingQueries: [] }) : null);
  const named = await wired(t, { scope: { depth: 'standard', papers: 40, papersSaid: true, reason: '用户要 40 篇' }, said: agree });
  assert.equal(named.found[0].limit, 80, 'twice as many as will be read');
  assert.match(named.asked.find(a => a.kind === 'SURVEY_PLAN_JSON').prompt, /用户点名要读这么多，首批就按这个数/);
  t.mock.restoreAll();
  const own = await wired(t, { scope: { depth: 'standard', papers: 40, reason: '方向宽' }, said: agree });
  assert.equal(own.found[0].limit, 20);
});

test('the report itself is written at the survey\'s level through the real floor, and its final review stays with a strong model of another company', async t => {
  for (const [scope, model, level] of [['standard', modelFor('codex', 'normal'), 'normal'], ['deep', 'gpt-6.3-astra', 'hard']]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-slim-write-')), folder = path.join(dir, 'proj');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.mkdirSync(folder);
    const ran = [], options = [{ title: '补偿', tradeoff: '能缩短距离' }, { title: '限速', tradeoff: '简单但慢' }];
    const b = require('../src/floor-actions').register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
      fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
      settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'gpt-6.3-astra' } }, critics: [], notesVault: () => null, surveyDepth: null, surveyEngine: 'papers-only' },
      agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => (p === 'codex' ? 'claude' : 'codex'),
      secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
      runAI: async (provider, prompt, o) => {
        ran.push([o.activity.step, provider, o.model, o.level]);
        if (o.activity.step === 'review') throw Error('this test ends at the review');
        return { output: marked('DOCUMENT_JSON', { options, chosen: '补偿', reason: '距离更短', sources: ['https://example.org/p1'] }) };
      } });
    t.mock.method(b.documents, 'surveyTexts', async () => ({ S1: TEXT }));
    const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
    b.floors.assign(folder, floor, 'survey'); b.documents.create(folder, 'survey', 'survey', '湿滑地面制动');
    b.documents.save({ ...b.documents.get('survey'), deep: { status: 'none', quick: true }, field: FIELD, scope: { depth: scope, papers: 16, goal: '湿滑地面制动' } });
    await b.documents.start('survey');
    assert.deepEqual(ran.find(r => r[0] === 'draft'), ['draft', 'codex', model, level]);
    assert.deepEqual(ran.find(r => r[0] === 'review').slice(0, 3), ['review', 'claude', modelFor('claude', 'hard')]);
    t.mock.restoreAll();
  }
});
