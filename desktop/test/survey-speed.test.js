'use strict';
// 调研边找边读 (2026-12-23): sources asked side by side, a dead one once, what arrives first read first, about ten papers read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fp = require('../src/field-papers');
const ss = require('../src/survey-sources');
const web = require('../src/ai-web-search');

const signal = () => new AbortController().signal;
const wait = ms => new Promise(r => setTimeout(r, ms));
const now = new Date('2026-12-23');
const paper = (name, extra = {}) => ({ title: 'fatigue detection study ' + name, year: 2026, abstract: 'fatigue', link: 'https://example.org/' + name, ...extra });
const marked = (tag, data) => '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>';

test('libraries are asked at the same time, and one that cannot be reached only once', async () => {
  let open = 0, most = 0, dead = 0;
  const library = name => async q => { most = Math.max(most, ++open); await wait(10); open--; return [paper(name + q)]; };
  const out = await fp.find({ queries: ['a', 'b', 'c'], now, indexes: { openalex: library('x'), arxiv: library('y'), hal: library('z'),
    huggingface: async () => { dead++; throw new Error('fetch failed'); } } });
  assert.equal(most, 3, 'three libraries at once, never two queries to one library');
  assert.equal(dead, 1);
  assert.equal(out.papers.length, 9);
  assert.deepEqual(out.down, ['Hugging Face Papers']);
});

test('a library that dislikes one query is still asked the next', async () => {
  const asked = [];
  const out = await fp.find({ queries: ['bad', 'good'], now, indexes: { openalex: async q => { asked.push(q); if (q === 'bad') throw new Error('OpenAlex 400'); return [paper('g')]; } } });
  assert.deepEqual(asked, ['bad', 'good']);
  assert.equal(out.papers.length, 1);
});

test('early: what is there is handed over, the slow library and the AI papers follow through rest()', async () => {
  const slow = Promise.withResolvers(), ai = Promise.withResolvers();
  const first = await fp.find({ queries: ['fatigue'], now, limit: 10, early: { ms: 20, limit: 5 }, extraGroups: ai.promise,
    indexes: { openalex: async () => [paper('quick')], hal: () => slow.promise } });
  assert.deepEqual(first.papers.map(p => p.link), ['https://example.org/quick']);
  assert.deepEqual(first.down, [], 'still under way is not down');
  slow.resolve([paper('slow')]); ai.resolve([{ from: 'AI', items: [paper('found-by-ai')] }]);
  const rest = await first.rest({ exclude: ['https://example.org/quick'] });
  assert.deepEqual(rest.papers.map(p => p.link).sort(), ['https://example.org/found-by-ai', 'https://example.org/slow']);
  assert.equal(rest.found, 3);
});

test('early: after the cutoff a library that never answers is noted as late, not waited for', async () => {
  const first = await fp.find({ queries: ['fatigue'], now, early: { ms: 5, limit: 5 }, indexes: { openalex: async () => [paper('quick')], hal: () => new Promise(() => {}) } });
  const rest = await first.rest({ cutoff: AbortSignal.timeout(10) });
  assert.deepEqual(rest.downDetails.map(d => [d.name, d.label]), [['HAL', '太久没有返回，没再等']]);
});

test('early: everything answered in time needs no second part; a stop is not swallowed', async () => {
  assert.equal((await fp.find({ queries: ['a'], now, early: { ms: 1000, limit: 5 }, indexes: { openalex: async () => [paper('q')] } })).rest, undefined);
  const controller = new AbortController();
  const run = fp.find({ queries: ['a', 'b'], now, signal: controller.signal, early: { ms: 1000, limit: 5 },
    indexes: { openalex: async () => { controller.abort(); return []; } } });
  await assert.rejects(run, { name: 'AbortError' });
});

test('reading aims at a number: an unreadable paper is replaced, deferred ones fill in, irrelevant ones never do', async () => {
  const papers = ['a', 'closed', 'b', 'later', 'off-topic', 'c', 'spare'].map(n => ({ title: n, link: 'https://example.org/' + n, pdf: 'https://example.org/' + n + '.pdf' }));
  const actions = { later: 'defer', 'off-topic': 'skip', spare: 'defer' };
  const opened = [], progress = [];
  const notes = await fp.studyInPasses({ goal: '疲劳', papers, target: 4, signal: signal(), onRead: (n, total) => progress.push([n, total]),
    read: async url => { opened.push(path.basename(url, '.pdf')); if (url.includes('closed')) throw new Error('403'); return 'fatigue '.repeat(300); },
    ai: async prompt => prompt.includes('READING_JSON')
      ? marked('READING_JSON', papers.map((p, i) => ({ n: i + 1, action: actions[p.title] || 'read', reason: '理由' }))) : marked('PAPERS_JSON', []) });
  const read = notes.filter(n => n.depth === '全文').map(n => n.title);
  assert.deepEqual(read, ['a', 'b', 'later', 'c']);
  assert.ok(!opened.includes('off-topic') && !opened.includes('spare'));
  assert.deepEqual(notes.filter(n => n.reading.spare).map(n => n.title), ['spare']);
  assert.equal(notes[3].reading.action, 'read');
  assert.deepEqual(progress.at(-1), [4, 4]);
});

test('a site that turns programs away is not reported as a missing key or a changed format', () => {
  assert.equal(ss.classifyFetchError(null, 403).label, '网站拒绝了访问');
  let html; try { JSON.parse('<!DOCTYPE html><html>'); } catch (error) { html = error; }
  assert.equal(ss.classifyFetchError(html).label, '网站拒绝了访问');
  assert.equal(ss.classifyFetchError(null, 401).label, '需要认证或 Key');
  let broken; try { JSON.parse('{"a":'); } catch (error) { broken = error; }
  assert.equal(ss.classifyFetchError(broken).kind, 'api_changed');
});

test('DBLP is asked at its address for programs', async () => {
  let asked;
  const rows = await fp.INDEXES.dblp('yolo', 5, 2023, async url => { asked = new URL(url); return new Response(JSON.stringify({ result: { hits: { hit: [{ info: { title: 'T.', year: '2025', ee: 'https://doi.org/10.1/x' } }] } } })); });
  assert.equal(asked.origin + asked.pathname, 'https://api.dblp.org/v1/search/publ/api');
  assert.equal(rows[0].title, 'T');
});

test('calls to one rate-limited host line up even when made side by side', async () => {
  const slept = [];
  const call = () => ss.throttledFetch('https://api.crossref.org/works', {}, { fetcher: async () => new Response('{}'), sleep: async ms => { slept.push(ms); } });
  await Promise.all([call(), call(), call()]);
  assert.ok(slept.at(-1) - slept.at(-2) > 300, 'each waits one more gap than the one before: ' + slept);
});

test('platforms: different sites at once, one site in turn, results in the asked order', async () => {
  const open = new Map(); let most = 0;
  const fetcher = async url => {
    const host = new URL(url).host;
    assert.ok(!open.get(host), 'one call at a time to ' + host);
    open.set(host, true); most = Math.max(most, [...open.values()].filter(Boolean).length);
    await wait(10); open.set(host, false);
    return new Response(JSON.stringify(host === 'huggingface.co' ? [] : { items: [], hits: [] }));
  };
  await ss.searchMultiPlatform({ goal: 'yolo', queries: ['yolo fatigue'], platforms: ['github_repos', 'github_issues', 'hf_models', 'hf_datasets', 'hn'], fetcher });
  assert.equal(most, 3);
});

test('AI web search: an engine still searching at the cutoff is stopped and noted, the others are kept', async () => {
  const out = await web.search({ goal: 'x', signal: signal(), cutoff: AbortSignal.timeout(20), engines: [
    { id: 'claude', run: async () => ({ output: marked('SOURCES', [{ title: 'P', url: 'https://arxiv.org/abs/2501.00001', kind: 'paper' }]) }) },
    { id: 'codex', run: (_, s) => new Promise((_, no) => s.addEventListener('abort', () => no(s.reason))) }] });
  assert.equal(out.groups[0].items.length, 1);
  assert.equal(out.tried.find(t => t.by === 'codex').error, '太久没有返回，没再等');
});

test('the survey reads the first papers at once and fills the batch from what came late', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-speed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'pilot'); fs.mkdirSync(folder);
  const names = (prefix, n) => Array.from({ length: n }, (_, i) => paper(prefix + i));
  const targets = [], events = [];
  t.mock.method(fp, 'find', async args => {
    assert.equal(args.early.limit, 10); assert.equal(typeof args.rescue, 'function');
    return { papers: names('first', 10), found: 10, down: [], downDetails: [], webSources: [],
      rest: async ({ exclude, limit, cutoff }) => {
        events.push('rest'); assert.equal(exclude.length, 6); assert.equal(limit, 8); assert.ok(cutoff instanceof AbortSignal);
        return { papers: names('late', 8), found: 18, down: ['HAL'], downDetails: [{ name: 'HAL', label: '太久没有返回，没再等' }], webSources: [] };
      } };
  });
  t.mock.method(fp, 'studyInPasses', async ({ papers, target }) => {
    targets.push(target); events.push('read');
    return papers.map((p, i) => i < target ? { ...p, depth: '全文', excerpt: 'Measured.', method: 'm', data: 'd', result: 'r', limits: 'l', found: [], reading: { action: 'read' } }
      : { ...p, depth: '未读到', found: [], reading: { action: 'read', spare: true } });
  });
  t.mock.method(ss, 'searchMultiPlatform', async () => ({ topic: ss.classifyTopic(''), items: [], diagnostics: [], counterLinks: [] }));
  const { register } = require('../src/floor-actions');
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], surveyPapers: 30, notesVault: () => null },
    agents: () => ['codex', 'claude'].map(id => ({ id })), critic: () => 'claude', secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    searchWithAIs: async () => null,
    runAI: async (_, prompt) => {
      if (prompt.includes('SURVEY_PLAN_JSON')) return { output: marked('SURVEY_PLAN_JSON', { action: 'search', reason: '先查近期论文', kind: 'academic', queries: ['pilot fatigue'],
        counterQueries: [], webQueries: [], platformQueries: {}, indexes: ['openalex'], platforms: [], since: 2020, limit: 5, snowball: false }) };
      if (prompt.includes('FIELD_JSON')) return { output: marked('FIELD_JSON', { landscape: '现状', done: [], gaps: [], verdict: 'worth', reason: '可做', suggestion: '' }) };
      return { output: marked('CRITIQUE_JSON', { agree: true, note: '同意', missingQueries: [] }) };
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  b.floors.assign(folder, floor, 'survey'); b.documents.create(folder, 'survey', 'survey', '飞行员疲劳检测');
  const state = b.documents.get('survey');
  await b.documents.fieldFirst(state, signal());
  assert.deepEqual(events, ['read', 'rest', 'read']);
  assert.deepEqual(targets, [6, 4]);
  assert.equal(state.field.read, 10, 'about ten papers although the plan asked for five');
  assert.equal(state.field.papers, 10);
  assert.deepEqual(state.field.down, ['HAL']);
});

test('a library that cannot be reached: one AI is sent to its site, once, and its papers join the late ones', async () => {
  const asked = [];
  const first = await fp.find({ queries: ['a', 'b'], now, limit: 10, early: { ms: 1000, limit: 5 },
    rescue: async sites => { asked.push(sites.map(s => s.site)); await wait(20); return [{ from: 'Claude（代查）', items: [paper('from-site')] }]; },
    indexes: { openalex: async () => [paper('quick')], hal: async () => { throw new Error('fetch failed'); }, zenodo: async () => { throw new Error('403'); } } });
  assert.deepEqual(first.papers.map(p => p.link), ['https://example.org/quick'], 'reading does not wait for the AI');
  const rest = await first.rest({ exclude: ['https://example.org/quick'] });
  assert.deepEqual(asked, [['hal.science', 'zenodo.org']]);
  assert.deepEqual(rest.papers.map(p => p.link), ['https://example.org/from-site']);
  assert.deepEqual(rest.downDetails.map(d => d.label), ['网络/代理不可达或服务超时，已请 AI 去网站上搜', '网站拒绝了访问，已请 AI 去网站上搜']);
});

test('every library reached: no AI is asked; an AI that fails too leaves the library noted as down', async () => {
  const never = () => assert.fail('no AI needed');
  assert.equal((await fp.find({ queries: ['a'], now, early: { ms: 1000, limit: 5 }, rescue: never, indexes: { openalex: async () => [paper('q')] } })).rest, undefined);
  const out = await fp.find({ queries: ['a'], now, allowUnavailable: true, rescue: async () => { throw new Error('额度用完'); }, indexes: { hal: async () => { throw new Error('fetch failed'); } } });
  assert.deepEqual(out.downDetails.map(d => d.label), ['网络/代理不可达或服务超时']);
  assert.match(web.searchPrompt('目标', ['yolo'], [{ name: 'DBLP', site: 'dblp.org' }]), /DBLP：dblp\.org/);
  assert.doesNotMatch(web.searchPrompt('目标', ['yolo']), /专门到下面/);
});
