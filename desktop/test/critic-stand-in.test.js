'use strict';
// 独立点评没做成时换别的 AI 补审（2026-12-24）：和主判断始终不是同一家，都不行才交给用户。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { reviewWithRelay } = require('../src/provider-relay');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');

const boom = (message = '搜索工具被拒绝', extra = {}) => Object.assign(Error(message), extra);

test('reviewWithRelay asks the next AI whatever went wrong, never the author', async () => {
  const asked = [], handed = [];
  const done = await reviewWithRelay({ first: 'antigravity', exclude: ['codex'], candidates: ['codex', 'antigravity', 'claude', 'kimi'],
    ask: async (id, out) => { asked.push([id, out]); if (id !== 'kimi') throw boom(); return 'ok'; }, onRelay: i => handed.push(i.from + '>' + i.to) });
  assert.deepEqual([done.value, done.provider], ['ok', 'kimi']);
  assert.deepEqual(asked, [['antigravity', ['codex']], ['claude', ['codex', 'antigravity']], ['kimi', ['codex', 'antigravity', 'claude']]]);
  assert.deepEqual(handed, ['antigravity>claude', 'claude>kimi']);
});

test('reviewWithRelay: nobody left, a stop, a payment turned down, and signed out never moves to a paid one', async () => {
  const run = (error, more = {}) => {
    const asked = [];
    return reviewWithRelay({ first: 'claude', exclude: ['codex'], candidates: ['codex', 'claude', 'deepseek'], ask: async id => { asked.push(id); throw error; }, ...more })
      .then(done => ({ done, asked }));
  };
  const none = await run(boom());
  assert.equal(none.done.value, null);
  assert.deepEqual(none.asked, ['claude', 'deepseek']);
  assert.deepEqual((await run(boom('已取消这次付费', { aborted: true }))).asked, ['claude']);
  assert.deepEqual((await run(boom('Claude 需要重新登录'))).asked, ['claude']);
  assert.deepEqual((await run(boom(), { allow: () => false })).asked, ['claude']);
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(run(boom('停下'), { signal: ctl.signal }), /停下/);
});

test('reviewWithRelay: /model sent it elsewhere and that one failed, so the planned one still gets its turn', async () => {
  const asked = [];
  const done = await reviewWithRelay({ first: 'claude', exclude: ['codex'], candidates: ['claude', 'kimi'],
    ask: async (id, out) => { asked.push(id); if (!out.includes('kimi')) throw boom('x', { actualProvider: 'kimi' }); return id; } });
  assert.equal(done.value, 'claude');
  assert.deepEqual(asked, ['claude', 'claude']);
});

// one survey's 开工前调研 up to its verdict; reply(provider, 'critic' | 'collision') -> the answer's text, or it throws
async function survey(t, ids, reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'critic-stand-in-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);
  let n = 0;
  t.mock.method(fp, 'find', async () => ({ papers: [{ title: 'Wet braking ' + ++n, link: 'https://example.org/p' + n, year: 2025, abstract: 'Measured robot wet-floor braking performance.' }],
    found: 1, down: [], downDetails: [], webSources: [] }));
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: p.abstract, method: 'MPC', data: 'wet floor', result: p.abstract,
    limits: '未测延迟', found: ['OpenAlex'], reading: { action: 'read', reason: '相关' } })));
  t.mock.method(sources, 'searchMultiPlatform', async a => ({ topic: sources.classifyTopic('', { kind: a.platformQueries?.kind }), items: [], diagnostics: [], counterLinks: [] }));
  t.mock.method(sources, 'readFoundSources', async () => {});
  const marked = (tag, data) => '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>';
  const part = { score: 4, reason: '有依据', refs: ['[1]'] };
  const asked = [], basis = [];
  const b = require('../src/floor-actions').register({
    dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], notesVault: () => null },
    agents: () => ids.map(id => ({ id })), critic: p => ids.find(id => id !== p),
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt, options) => {
      if (prompt.includes('SURVEY_SCOPE_JSON')) return { output: marked('SURVEY_SCOPE_JSON', { depth: 'quick', papers: 12, reason: '窄' }) };
      if (prompt.includes('SURVEY_PLAN_JSON')) return { output: marked('SURVEY_PLAN_JSON', { action: 'search', reason: '查', kind: 'academic', queries: ['wet floor braking'], counterQueries: [],
        webQueries: [], platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 2023, limit: 4, snowball: false }) };
      const kind = prompt.includes('COLLISION_JSON') ? 'collision' : prompt.includes('FIELD_JSON') ? 'lead' : 'critic';
      if (kind === 'lead') return { output: marked('FIELD_JSON', { landscape: '已有研究 [1]', done: [], gaps: ['延迟未测 [1]'], verdict: 'worth', reason: '有明确空白', suggestion: '',
        value: { novelty: { ...part, nearest: [{ ref: '[1]', diff: '补测延迟' }] }, significance: part, feasibility: part, scoop: part, contribution: '湿滑地面延迟补偿制动', collisionQueries: ['wet floor braking delay'] } }) };
      asked.push(kind + ':' + provider);
      assert.ok(options.excludeProviders.includes('codex') && options.exclude.includes('codex'));
      const said = reply(provider, kind);
      return { output: said || marked(...(kind === 'critic' ? ['CRITIQUE_JSON', { agree: true, note: '核对通过', value: { novelty: part, significance: part, feasibility: part, scoop: part } }]
        : ['COLLISION_JSON', [{ n: 1, relation: 'different', reason: '工况不同' }]])) };
    },
  });
  const save = b.documents.save.bind(b.documents);
  b.documents.save = st => { save(st); if (st.field?.live?.basis) basis.push(st.field.live.basis); };
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey');
  b.documents.create(folder, 'survey', 'survey', '湿滑地面机器人制动控制');
  const state = b.documents.get('survey');
  await b.documents.fieldFirst(state, new AbortController().signal);
  return { state, asked, basis };
}

test('点评的 Gemini 失败：换 Claude 补审，撞车检查也接着用 Claude，不用问用户', async t => {
  const { state, asked, basis } = await survey(t, ['codex', 'antigravity', 'claude'], who => { if (who === 'antigravity') throw boom(); });
  assert.deepEqual(asked, ['critic:antigravity', 'critic:claude', 'collision:claude']);
  assert.equal(state.field.critic.by, 'claude');
  assert.equal(state.field.critic.agree, true);
  assert.equal(state.field.collision.by, 'claude');
  assert.equal(state.field.valueGate.pass, true);
  assert.ok(basis.some(x => /没能给出点评，换 Claude 补审/.test(x)));
  assert.deepEqual(state.relays.map(r => [r.step, r.from, r.to]), [['点评领域现状', 'antigravity', 'claude']]);
});

test('点评没给明确结论、撞车检查没交回判断，也换别家', async t => {
  const { state, asked } = await survey(t, ['codex', 'antigravity', 'claude'], (who, kind) => (kind === 'critic' ? who === 'antigravity' && '看起来还行' : who === 'claude' && '没查到'));
  assert.deepEqual(asked, ['critic:antigravity', 'critic:claude', 'collision:claude', 'collision:antigravity']);
  assert.equal(state.field.critic.by, 'claude');
  assert.equal(state.field.collision.by, 'antigravity');
});

test('别家都不行：不拿主判断那家顶替，交给用户', async t => {
  const { state, asked } = await survey(t, ['codex', 'antigravity', 'claude'], (_who, kind) => { if (kind === 'critic') throw boom(); });
  assert.deepEqual(asked.filter(x => x.startsWith('critic')), ['critic:antigravity', 'critic:claude']);
  assert.equal(state.field.critic, null);
  assert.equal(state.status, 'waiting');
});
