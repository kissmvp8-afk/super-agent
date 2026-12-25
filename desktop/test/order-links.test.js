'use strict';
// 补查单带上论文链接（2026-12-25）: a paper named in a question reaches whoever looks it up, whatever happens to the wording.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { linksIn } = require('../src/source-link');
const { lessonText } = require('../src/redaction');
const { perform } = require('../src/literature-order');
const { surveySources } = require('../src/research-evidence');
const { FloorStore } = require('../src/floors');
const { FloorTickets } = require('../src/floor-tickets');
const { Documents } = require('../src/documents');

const A = 'https://arxiv.org/abs/1706.03762', B = 'https://openreview.net/forum?id=AbCd1234';

test('every link in a text is found, however it is written', () => {
  assert.deepEqual(linksIn('比较（' + A + '）；' + B + '、http://arxiv.org/abs/1512.03385,https://doi.org/10.1000/x(1)y。另见 arXiv:2401.12345v2、DOI 10.1109/ICRA.2024.123；重复 https://arxiv.org/pdf/1706.03762.pdf'),
    [A, B, 'https://arxiv.org/abs/1512.03385', 'https://doi.org/10.1000/x(1)y', 'https://arxiv.org/abs/2401.12345v2', 'https://doi.org/10.1109/ICRA.2024.123']);
  assert.deepEqual(linksIn('没有链接，比例是 10.5/3'), []);
  assert.deepEqual(linksIn(null), []);
});

test('cleaning a text leaves its paper links whole and still drops other queries', () => {
  assert.equal(lessonText('见（' + A + '）；再看'), '见（' + A + '）；再看');
  assert.equal(lessonText('见 ' + B + '&token=abc'), '见 ' + B);
  assert.equal(lessonText('https://docs.example.org/a?id=12345'), 'https://docs.example.org/a');
});

function floors(t, answer, template = 'survey') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'proj'), store = new FloorStore(path.join(dir, 'floors.json')), ran = [], prompts = [];
  fs.mkdirSync(project);
  const [id] = store.add(project, [{ template, name: '本层', goal: '低附着路面刹车' }]);
  store.assign(project, id, 'r');
  const tickets = new FloorTickets({ floors: store, research: () => ({ get: () => null }), changed() {},
    offices: { job: () => ({ provider: 'glm' }), draft: async (_k, prompt) => { prompts.push(prompt); return { job: { provider: 'claude' }, text: JSON.stringify(answer) }; } },
    dispatch: async (_, ticket) => { ran.push(ticket.order); return '读到了'; } });
  return { ran, prompts, tickets, ask: raw => tickets.request(project, 'r', { kind: 'literature', why: '核对', ...raw }) };
}
const accept = { status: 'accept', reason: '查', steps: ['检索'], search: 'braking low friction', limit: 6 };

test('links survive a question too long to keep and an AI that forgets to copy them', async t => {
  const x = floors(t, accept);
  await x.ask({ text: '缺口'.repeat(300) + '（' + A + '）；' + B });
  assert.deepEqual(x.ran[0].links, [A, B]);
  assert.equal(x.ran[0].soft, true);
  assert.match(x.prompts[0], /links 里的论文链接软件会自己先去读/);
  await x.ask({ text: '另一处', links: [A, 'https://user:pw@arxiv.org/abs/1', 7], linksOnly: true });
  assert.deepEqual([x.ran[1].links, x.ran[1].linksOnly], [[A], true], 'an address with an account in it is not passed on');
  await x.ask({ text: '没有链接的一处' });
  assert.equal(x.ran[2].links, undefined);
});

test('a question that names a paper still gets search words when the AI gave none', async t => {
  const x = floors(t, { status: 'accept', reason: '读链接' });
  await x.ask({ text: '自行车防抱死制动对照，见 ' + A });
  assert.deepEqual(x.ran[0].links, [A]);
  assert.ok(x.ran[0].search);
  assert.doesNotMatch(x.ran[0].search, /arxiv|https/i);
});

const QUOTE = '制动距离在低附着路面更长';
const reading = shut => ({ read: async url => { if (shut.some(s => url.includes(s))) throw Error('打不开'); return { text: '原文 ' + url + '：' + QUOTE + '。' }; },
  offices: { call: async () => JSON.stringify({ title: '某篇', method: '对照', data: '实测', result: '更长', relevance: '基线', trust: '台架', quote: QUOTE }) } });
const found = n => Array.from({ length: n }, (_, i) => ({ url: 'https://arxiv.org/abs/2411.0000' + (i + 1), download: 'p' + (i + 1), title: '第 ' + (i + 1) + ' 篇' }));
const run = async (order, { shut = [], lookup = async () => found(9) } = {}) => {
  const asked = [], t = { source: 'r', why: '比较', order: { sources: [], search: 'braking', limit: 3, ...order } };
  const result = await perform({ t, folder: os.tmpdir(), lookup: async q => { asked.push(q); return lookup(q); }, ...reading(shut) });
  return { t, result, asked, links: t.papers.map(p => p.link) };
};

test('the named papers are read first and the search still goes on for the rest of the question', async () => {
  const x = await run({ links: [A, B] });
  assert.deepEqual(x.links, [A, B, found(1)[0].url]);
  assert.equal(x.t.unread, undefined);
});

test('a question about the links alone is done once they are read', async () => {
  const x = await run({ links: [A, B], linksOnly: true });
  assert.deepEqual([x.links, x.asked], [[A, B], []]);
});

test('a link that does not open is reported, never fails the lookup and does not narrow it', async () => {
  const x = await run({ soft: true, links: [A], sources: [B], linksOnly: true }, { shut: ['1706.03762'] });
  assert.deepEqual(x.links.slice(0, 2), [B, found(1)[0].url]);
  assert.deepEqual(x.t.unread, [A]);
  assert.match(x.result, /^已读 3 篇[^\n]*还没读到原文的链接：https:\/\/arxiv\.org\/abs\/1706\.03762（打不开）。\n/);
});

test('another copy of a named paper found by the search counts as that paper', async () => {
  const doi = 'https://doi.org/10.1000/closed', copy = { url: 'https://arxiv.org/abs/2411.77777', download: 'copy', title: '同一篇', aliases: [doi] };
  const fetcher = async () => ({ ok: false });
  const t = { source: 'r', why: '比较', order: { sources: [], links: [doi], search: 'braking', limit: 1 } };
  await perform({ t, folder: os.tmpdir(), fetcher, lookup: async () => [...found(2), copy], ...reading([]) });
  assert.equal(t.papers[0].link, copy.url);
  assert.equal(t.papers[0].requested, doi);
  assert.equal(t.unread, undefined);
  const checked = await surveySources([doi], t.papers, async () => ({}));
  assert.deepEqual([checked.missing, checked.records.length], [[], 1], 'the draft that cites the DOI is checked against it');
});

test('what the links took is not counted against the first gap', async () => {
  const x = await run({ links: [A, B], searches: ['gap one', 'gap two'], limit: 4 },
    { lookup: async q => (q === 'gap one' ? found(5) : found(9).slice(5)) });
  assert.deepEqual(x.asked, ['gap one', 'gap two']);
  assert.deepEqual(x.links, [A, B, found(1)[0].url, found(6)[5].url]);
});

test('a survey hands over all the links it needs, and is told which one stayed closed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'order-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sources = [1, 2, 3, 4].map(n => 'https://arxiv.org/abs/2411.0000' + n), orders = [], prompts = [];
  const options = [{ title: '甲', tradeoff: '一' }, { title: '乙', tradeoff: '二' }];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async () => {}, who: () => ({ maker: 'codex', checker: 'claude' }),
    surveyTexts: async () => ({}),
    manager: { context: () => '', papers: () => [], literature: async (_, q) => { orders.push(q); return { status: 'done', unread: [sources[3]] }; } },
    runAI: async (_, prompt, { activity }) => { prompts.push(prompt);
      const answer = activity.step === 'draft' ? { options, chosen: '甲', reason: '先做', sources,
        ...(orders.length === 1 ? { evidenceGap: '长'.repeat(500) + '，见 ' + A } : {}) } : { pass: true, note: '通过', checks: [] };
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(answer) + '\nDOCUMENT_JSON>>>' }; } });
  docs.create(dir, 'survey', 'survey', '刹车策略');
  await docs.start('survey');
  assert.deepEqual([orders[0].links, orders[0].linksOnly], [sources, true]);
  assert.deepEqual([orders[1].links, orders[1].linksOnly], [[A], undefined]);
  assert.match(prompts[1], /这几个链接没读到原文，不要当出处：https:\/\/arxiv\.org\/abs\/2411\.00004/);
});

// 整张被退回（2026-12-25，用户）: one named source that stays closed used to void the order, and a page that is no paper was never opened
const SITE = 'https://dataset.example.org/licence';
test('a dataset page a question names is read as a page', async () => {
  const x = await run({ sources: [A], unresolved: [SITE], search: '', limit: 2 });
  assert.deepEqual(x.links, [A, SITE]);
  assert.deepEqual([x.t.papers[1].depth, x.t.papers[1].fullText, x.t.unread], ['网页', undefined, undefined]);
  assert.match(x.result, /^已读 2 篇（检索上限 2 篇）。\n[\s\S]*（网页）/);
});

test('one named source that stays closed: the rest is handed over, the missing one is named with its reason', async () => {
  const x = await run({ sources: [A, B], unresolved: [SITE], limit: 3 }, { shut: ['dataset.example.org', 'openreview'] });
  assert.deepEqual(x.links.slice(0, 1), [A]);
  assert.deepEqual(x.t.unread, [B, SITE]);
  assert.match(x.result, /还没读到原文的指定资料：https:\/\/openreview\.net\/forum\?id=AbCd1234（打不开）、https:\/\/dataset\.example\.org\/licence（打不开）。其中 2 篇是另外找来的，不是指定的那几份/);
  const receipt = require('../src/research-evidence').ticketEvidence({ id: 't', text: '核对', status: 'done', ...x.t });
  assert.deepEqual(receipt.unread, [B, SITE], 'the floor that asked is told as well');
});

test('a site that is only down for the moment gets its second try first; nothing read at all still goes back', async () => {
  const down = { ...reading([]), read: async url => { if (url.includes('openreview')) throw Object.assign(Error('暂时不可用'), { retryable: true }); return { text: QUOTE }; } };
  const t = { source: 'r', why: '比较', order: { sources: [A, B], limit: 2 } }, go = () => perform({ t, folder: os.tmpdir(), lookup: async () => [], ...down });
  await assert.rejects(go(), e => e.needsMaterial && e.retryable);
  t.autoRetried = true;
  assert.match(await go(), /^已读 1 篇（检索上限 2 篇），比要的少 1 篇。还没读到原文的指定资料：https:\/\/openreview/);
  await assert.rejects(run({ sources: [A], search: '' }, { shut: ['arxiv'] }), e => e.needsMaterial && /指定的资料没读到原文/.test(e.message));
});

test('an address with an account, a query or a private use in it is not opened as a page', async () => {
  for (const bad of ['https://user:pw@dataset.example.org/x', 'https://dataset.example.org/x?key=1', 'http://dataset.example.org/x'])
    await assert.rejects(run({ sources: [], unresolved: [bad], search: '' }), e => e.needsMaterial, bad);
});

test('an order whose reader gives out half way hands over what was read', async t => {
  const x = floors(t, accept);
  const store = x.tickets.floors, project = Object.keys(store.data.projects)[0];
  x.tickets.dispatch = async (_, ticket) => { ticket.papers = [{ title: '甲', link: A, result: '更长', excerpt: QUOTE }]; throw Error('额度用完了'); };
  await x.ask({ text: '一处缺口' });
  const done = x.tickets.all(project)[0];
  assert.equal(done.status, 'done');
  assert.match(done.result, /^已读 1 篇，其余没读完（额度用完了）。\n?/);
});
