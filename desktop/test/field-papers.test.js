'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fp = require('../src/field-papers');
const { checkedOptions } = require('./survey-fixture');
const QUOTE = '方法甲偏重速度，方法乙偏重稳定性';
const { Documents } = require('../src/documents');
const { floorSteps } = require('../src/floor-steps');
const { districtView } = require('../src/attention');

const paper = (title, extra = {}) => ({ title, year: 2026, cites: 0, authors: 'A', abstract: 'abs of ' + title, link: 'https://x/' + encodeURIComponent(title), pdf: null, ...extra });

test('find: the report\'s papers first, the same paper from several libraries once, old papers left out, a down library noted', async () => {
  const indexes = {
    openalex: async () => [paper('Reward shaping for legged robots', { doi: '10.1/abc', cites: 50 }), paper('Old work', { year: 2015 })],
    semanticscholar: async () => [paper('Reward Shaping for Legged Robots.', { arxiv: '2501.00001' }), paper('Another 2025 study', { year: 2025 })],
    dblp: async () => { throw new Error('down'); },
  };
  const out = await fp.find({ queries: ['legged reward'], reportLinks: ['https://arxiv.org/abs/2401.12345v2', 'https://example.com/blog'], limit: 10,
    indexes, now: new Date('2026-11-30') });
  assert.equal(out.papers[0].arxiv, '2401.12345', 'cited by the deep research report: first');
  const shaped = out.papers.filter(p => /reward shaping/i.test(p.title));
  assert.equal(shaped.length, 1, 'merged by title across libraries');
  assert.deepEqual(shaped[0].found.sort(), ['OpenAlex', 'Semantic Scholar']);
  assert.equal(shaped[0].doi, '10.1/abc');
  assert.equal(shaped[0].arxiv, '2501.00001');
  assert.ok(!out.papers.some(p => p.title === 'Old work'));
  assert.deepEqual(out.down, ['DBLP']);
  assert.ok(out.papers.indexOf(shaped[0]) < out.papers.findIndex(p => p.title === 'Another 2025 study'), 'found in two libraries ranks higher');
});

test('find: every library down and nothing from the report is an error the person can retry', async () => {
  await assert.rejects(fp.find({ queries: ['q'], indexes: { a: async () => { throw new Error('x'); } } }), /连不上/);
});

test('scholarPage detects Google Sorry block pages and find skips Scholar across queries while keeping other libraries', async () => {
  const vm = require('node:vm');
  const runScholarPage = (innerText, title = 'Sorry...', pathname = '/sorry/index') => JSON.parse(JSON.stringify(vm.runInNewContext(
    `(${fp.scholarPage.toString()})()`,
    {
      location: { pathname },
      document: { title, body: { innerText }, querySelector: () => null, querySelectorAll: () => [] },
    },
  )));
  assert.deepEqual(runScholarPage("We're sorry... but your computer or network may be sending automated queries. To protect our users, we can't process your request right now."), { blocked: true, items: [] });
  assert.deepEqual(runScholarPage('Google Scholar results...', 'Google Scholar', '/scholar'), { blocked: false, items: [] });
  const consent = JSON.parse(JSON.stringify(vm.runInNewContext(`(${fp.scholarPage.toString()})()`, {
    location: { pathname: '/m', hostname: 'consent.google.com' },
    document: { title: 'Before you continue', body: { innerText: 'Before you continue to Google' }, querySelector: () => null, querySelectorAll: () => [] },
  })));
  assert.deepEqual(consent, { blocked: false, consent: true, items: [] });

  let scholarCalls = 0;
  const out = await fp.find({
    queries: ['q1', 'q2', 'q3'],
    limit: 10,
    now: new Date('2026-11-30'),
    indexes: {
      scholar: async () => { scholarCalls++; throw Object.assign(new Error('Google Scholar 要人机验证，这次先跳过'), { stopIndex: true }); },
      openalex: async () => [paper('Found elsewhere')],
    },
  });
  assert.equal(scholarCalls, 1, 'stops querying blocked Google Scholar after first block');
  assert.deepEqual(out.down, ['Google Scholar']);
  assert.equal(out.papers[0].title, 'Found elsewhere');
});

test('indexes: the free ones always, a keyed one only with its key, Google Scholar only when it is on', () => {
  const free = Object.keys(fp.indexesFor());
  for (const id of ['openalex', 'semanticscholar', 'dblp', 'arxiv', 'europepmc', 'pubmed', 'doaj', 'openreview', 'huggingface', 'hal', 'zenodo']) assert.ok(free.includes(id), id);
  assert.ok(!free.includes('core') && !free.includes('scholar'));
  const keyed = Object.keys(fp.indexesFor({ keyOf: id => (id === 'core' ? 'k-123456789' : null), scholar: async () => [] }));
  assert.ok(keyed.includes('core') && keyed.includes('scholar') && !keyed.includes('ieee'));
});

test('a keyed library gets its key in its own header, nothing else does', async () => {
  const calls = [];
  const fetcher = async (url, opts) => { calls.push({ url: String(url), opts }); return { ok: true, json: async () => ({ results: [{ title: 'T', yearPublished: 2026, downloadUrl: 'https://core.ac.uk/download/1.pdf' }] }) }; };
  const items = await fp.KEYED.core('secret-key-1')('robot', 5, 2023, fetcher);
  assert.equal(items[0].pdf, 'https://core.ac.uk/download/1.pdf');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer secret-key-1');
  assert.ok(!calls[0].url.includes('secret-key-1'));
});

test('libraries read their answers into the same shape', async () => {
  const json = body => async () => ({ ok: true, json: async () => body, text: async () => body });
  const oa = await fp.INDEXES.openalex('q', 5, 2023, json({ results: [{ display_name: 'X', publication_year: 2025, cited_by_count: 3, doi: 'https://doi.org/10.5555/XY',
    abstract_inverted_index: { hello: [0], world: [1] }, best_oa_location: { pdf_url: 'https://a/x.pdf' }, authorships: [{ author: { display_name: 'Ann' } }] }] }));
  assert.deepEqual([oa[0].title, oa[0].abstract, oa[0].doi, oa[0].pdf, oa[0].authors], ['X', 'hello world', '10.5555/xy', 'https://a/x.pdf', 'Ann']);
  const or = await fp.INDEXES.openreview('q', 5, 2023, json({ notes: [{ id: 'abc', forum: 'abc', cdate: Date.parse('2025-05-01'), content: { title: { value: 'Paper' }, abstract: { value: 'A' }, authors: { value: ['B'] }, pdf: { value: '/pdf/x.pdf' } } }] }));
  assert.deepEqual([or[0].title, or[0].pdf, or[0].year], ['Paper', 'https://openreview.net/pdf?id=abc', 2025]);
  const atom = '<feed><entry><id>http://arxiv.org/abs/2502.00002v1</id><published>2025-02-01</published><title>Arx</title><summary>S</summary><name>C</name></entry></feed>';
  const ax = await fp.INDEXES.arxiv('q', 5, 2023, async () => ({ ok: true, text: async () => atom }));
  assert.deepEqual([ax[0].arxiv, ax[0].pdf], ['2502.00002', 'https://arxiv.org/pdf/2502.00002']);
  const sch = fp.fromScholar([{ title: '[PDF] Legged locomotion', link: 'https://arxiv.org/abs/2503.00003', meta: 'A Author - CoRL, 2025 - arxiv.org', snippet: 's', pdf: '', cites: 12 }], 2023);
  assert.deepEqual([sch[0].title, sch[0].year, sch[0].arxiv, sch[0].cites], ['Legged locomotion', 2025, '2503.00003', 12]);
});

test('study: full text where it can be had, the abstract otherwise, a few papers per light-tier run, and it says how far it got', async () => {
  const papers = [paper('P1', { pdf: 'https://a/1.pdf' }), paper('P2'), paper('P3', { abstract: '' }), paper('P4')];
  const prompts = [], progress = [];
  const notes = await fp.study({ goal: '目标', papers, onRead: (d, t) => progress.push(d + '/' + t),
    read: async url => ({ text: 'full text '.repeat(400) + url }),
    ai: async prompt => {
      prompts.push(prompt);
      const n = (prompt.match(/【第 \d+ 篇】/g) || []).length;
      return '<<<PAPERS_JSON\n' + JSON.stringify(Array.from({ length: n }, (_, i) => ({ n: i + 1, method: 'full text', data: '仿真 2000 回合', result: '实测 0.6 米', limits: 'L', relevance: 'Y' }))) + '\nPAPERS_JSON>>>';
    } });
  assert.equal(prompts.length, 2, 'two runs for four papers (three per run)');
  assert.deepEqual(notes.map(n => n.depth), ['全文', '摘要', '未读到', '摘要']);
  assert.equal(notes[0].method, 'full text');
  assert.equal(notes[0].result, '未知');
  assert.equal(notes[0].data, '未知');
  const critique = fp.critiquePrompt('目标', notes, { verdict: 'worth' });
  assert.match(critique, /可核对原文：full text/);
  assert.doesNotMatch(critique, /0\.6 米|2000 回合/);
  assert.equal(notes[2].method, undefined);
  assert.equal(progress.length, 2); assert.equal(progress.at(-1), '3/4');
  assert.match(fp.table(notes), /\| 1 \| P1 \| 2026 /);
});

const field = verdict => '<<<FIELD_JSON\n' + JSON.stringify({ landscape: '大家都用 PPO [1]', done: ['平地行走 [1]'], gaps: ['楼梯上的奖励 [2]'], verdict, reason: '有空白', suggestion: verdict === 'pivot' ? '改做楼梯' : '' }) + '\nFIELD_JSON>>>';

test('the verdict is read strictly; the critic\'s answer loosely', () => {
  assert.equal(fp.parseVerdict(field('worth')).verdict, 'worth');
  assert.throws(() => fp.parseVerdict('nothing'), /没有交回/);
  assert.throws(() => fp.parseVerdict(field('maybe')), /不完整/);
  assert.deepEqual(fp.parseCritique('<<<CRITIQUE_JSON\n{"agree":false,"note":"漏了 2026 的工作"}\nCRITIQUE_JSON>>>'), { agree: false, note: '漏了 2026 的工作' });
  assert.equal(fp.parseCritique('嗯').agree, null);
  const md = fp.landscapeMarkdown('目标', fp.parseVerdict(field('pivot')), { by: 'antigravity', agree: true, note: '同意' }, [{ title: 'P', year: 2026, found: ['OpenAlex'], depth: '全文', link: 'https://x' }], { found: 40, down: ['DBLP'], queries: ['q1'] });
  assert.match(md, /\*\*结论：换个角度再做\*\*/);
  assert.match(md, /共找到 40 篇/);
  assert.match(md, /这次连不上：DBLP/);
});

function surveyDocs(root, review) {
  const prompts = [];
  const docs = new Documents({
    dir: path.join(root, 'docs'), who: () => ({ maker: 'codex', checker: 'antigravity' }), relay: () => ({ candidates: [], allow: () => true }),
    context: () => '', manager: { context: () => '', deliver() {} }, changed() {}, publish: async () => {}, surveyTexts: async () => ({ S1: QUOTE + '。' }),
    fieldReview: review,
    runAI: async (pid, prompt) => {
      prompts.push({ pid, prompt });
      const obj = pid === 'codex' ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '乙', reason: '围绕空白', sources: ['https://x'] } : { pass: true, note: '可以', checks: checkedOptions(['甲', '乙'], QUOTE) };
      const out = '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>';
      return { output: out, tail: out };
    },
  });
  return { docs, prompts };
}
const judged = (verdict, agree = true) => async (s, deep, signal, onStage) => {
  onStage({ stage: 'read', total: 2, read: 1 });
  return { ...fp.parseVerdict(field(verdict)), by: 'codex', critic: { by: 'antigravity', agree, note: agree ? '同意' : '不同意' }, papers: 30, read: 28, fulltext: 20, found: 120, down: [] };
};

test('「值得做」 the critic agrees with goes straight on, and the comparison is built on the field\'s gaps', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    const { docs, prompts } = surveyDocs(root, judged('worth'));
    docs.create('/tmp/demo', 'f1', 'survey', '四足机器人上楼梯');
    await docs.start('f1');
    const s = docs.get('f1');
    assert.equal(s.status, 'done');
    assert.equal(s.field.status, 'done');
    assert.match(prompts.find(p => p.pid === 'codex').prompt, /开工前的领域现状（已读 28 篇最新论文）[\s\S]*空白：楼梯上的奖励/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('「换个角度」 waits for the person on the board; 「按新角度继续」 goes on with the new angle, 「先不做了」 stops', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    const { docs, prompts } = surveyDocs(root, judged('pivot'));
    docs.create('/tmp/demo', 'f2', 'survey', '四足机器人上楼梯');
    await docs.start('f2');
    let s = docs.get('f2');
    assert.equal(s.status, 'waiting');
    assert.equal(s.field.status, 'asked');
    assert.equal(prompts.length, 0, 'nothing compared before the person answers');
    const steps = floorSteps({ template: 'survey', rooms: [{ id: 'f2', text: 't', document: s }] }).steps;
    assert.deepEqual(steps.map(x => x.state).slice(0, 3), ['done', 'wait', 'todo']);
    assert.match(steps[1].name, /建议换个角度，等你决定/);

    await docs.start('f2');   // starting again does not judge again
    assert.equal(docs.get('f2').field.status, 'asked');

    docs.answerField('/tmp/demo', 'f2', true);
    await new Promise(r => setTimeout(r, 50));
    await docs.start('f2');
    s = docs.get('f2');
    assert.equal(s.status, 'done');
    assert.match(prompts.find(p => p.pid === 'codex').prompt, /用户同意换角度：改做楼梯/);

    const other = surveyDocs(root, judged('drop'));
    other.docs.create('/tmp/demo', 'f3', 'survey', '再做一遍平地行走');
    await other.docs.start('f3');
    other.docs.answerField('/tmp/demo', 'f3', false);
    assert.equal(other.docs.get('f3').field.status, 'stopped');
    assert.equal(other.docs.get('f3').status, 'idle');
    assert.throws(() => other.docs.answerField('/tmp/demo', 'nope', true));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('「值得做」 the critic disputes is the person\'s call too', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    const { docs } = surveyDocs(root, judged('worth', false));
    docs.create('/tmp/demo', 'f4', 'survey', '目标');
    await docs.start('f4');
    assert.equal(docs.get('f4').field.status, 'asked');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('reading papers that fails leaves the floor stuck with the reason, and a retry reads again', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    let tries = 0;
    const { docs } = surveyDocs(root, async (...a) => { if (++tries === 1) throw new Error('论文检索都连不上'); return judged('worth')(...a); });
    docs.create('/tmp/demo', 'f5', 'survey', '目标');
    await docs.start('f5');
    let s = docs.get('f5');
    assert.equal(s.status, 'waiting');
    assert.match(s.error, /开工前读论文没做成：论文检索都连不上/);
    assert.equal(floorSteps({ template: 'survey', rooms: [{ id: 'f5', text: 't', document: s }] }).steps[0].state, 'stuck');
    await docs.start('f5');
    assert.equal(docs.get('f5').status, 'done');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the board shows the field verdict as a decision, on the phone too', () => {
  const view = districtView([{ folder: '/p', name: 'P', items: [], brief: { floors: [{ id: 'f', level: 1, name: '调研层', template: 'survey',
    rooms: [{ id: 'r', text: '目标', need: { kind: 'field-verdict', words: '读完 30 篇最新论文，建议换个角度再做，要继续吗', text: '有人做过', verdict: 'pivot' } }] }] } }], {});
  const it = view.items.find(i => i.kind === 'field-verdict');
  assert.ok(it);
  assert.equal(it.mobile, true);
  assert.equal(it.verdict, 'pivot');
  assert.equal(it.request, 'r');
});

test('two surveys on one floor that both ask 「要继续吗」 make one card, answered once for both', () => {
  const need = (papers, brief, verdict = 'pivot') => ({ kind: 'field-verdict', words: '读完 ' + papers + ' 篇最新论文，建议换个角度再做，要继续吗',
    text: '很长的理由', verdict, papers, brief });
  const floorWith = (...rooms) => [{ folder: '/p', name: 'P', items: [], brief: { floors: [{ id: 'f', level: 1, name: '调研层', template: 'survey', rooms }] } }];
  const view = districtView(floorWith(
    { id: 'a', text: '比较实现「疲劳检测」的可行方向', need: need(20, '改做跨被试与遮挡评估') },
    { id: 'b', text: '梳理已有疲劳检测方法与YOLO应用', need: need(21, '改做固定误报预算下的告警') },
    { id: 'c', text: '别的事', need: { kind: 'stuck', words: '报告这一步停下了' } }), {});
  const cards = view.items.filter(i => i.kind === 'field-verdict');
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].requests, ['a', 'b']);
  assert.equal(cards[0].request, 'a');
  assert.equal(cards[0].verdict, 'pivot');
  assert.match(cards[0].label, /2 项调研共读完 41 篇最新论文，都建议换个角度再做/);
  assert.match(cards[0].text, /①比较实现.*改做跨被试与遮挡评估 ②梳理已有.*改做固定误报预算下的告警/);
  assert.ok(view.items.some(i => i.kind === 'stuck' && i.request === 'c'));
  const card = require('../src/pending-cards').cardsFor(cards, cards)[0];
  assert.equal(card.options[0].label, '按新角度继续');
  assert.match(card.options[0].consequence, /2 项调研/);
  assert.match(card.question, /这一层 2 项调研共读完 41 篇/);
  assert.match(card.detail, /①比较实现[\s\S]*②梳理已有/);
  // different conclusions still make one card, with a neutral 「继续」
  const mixed = districtView(floorWith({ id: 'a', text: 'x', need: need(5, '换') }, { id: 'b', text: 'y', need: need(6, '别做', 'drop') }), {})
    .items.filter(i => i.kind === 'field-verdict');
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0].verdict, 'mixed');
  assert.match(mixed[0].label, /结论不一样/);
  // one asking alone keeps its own card as before; a room set aside does not join the merged card
  const alone = districtView(floorWith({ id: 'a', text: 'x', need: need(5, '换') }, { id: 'b', text: 'y', need: need(6, '换') }), { snoozed: { '/p': ['b'] } })
    .items.filter(i => i.kind === 'field-verdict');
  assert.equal(alone.length, 1);
  assert.equal(alone[0].requests, undefined);
  assert.equal(alone[0].request, 'a');
});

test('the floor-wide answer reaches every survey that still asks, each with its own angle', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    const { docs } = surveyDocs(root, judged('pivot'));
    docs.create('/tmp/demo', 'g1', 'survey', '目标一');
    docs.create('/tmp/demo', 'g2', 'survey', '目标二');
    await docs.start('g1');
    await docs.start('g2');
    assert.equal(docs.get('g1').field.status, 'asked');
    assert.equal(docs.get('g2').field.status, 'asked');
    assert.deepEqual(docs.answerFields('/tmp/demo', ['g1', 'g2', 'missing', 'g1'], false), ['g1', 'g2']);
    assert.equal(docs.get('g1').field.status, 'stopped');
    assert.equal(docs.get('g2').field.status, 'stopped');
    assert.throws(() => docs.answerFields('/elsewhere', ['g1', 'g2'], true), /不需要你决定/);
    const resumed = [];
    docs.resume = id => resumed.push(id);
    docs.answerFields('/tmp/demo', ['g1', 'g2'], true);
    assert.deepEqual(resumed, ['g1', 'g2']);
    assert.match(docs.get('g1').feedback, /用户同意换角度：改做楼梯/);
    assert.match(docs.get('g2').feedback, /用户同意换角度：改做楼梯/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a follow-up on a survey floor (a 补充 or a pivot\'s question) neither researches nor judges the direction again', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'field-'));
  try {
    let judgedRuns = 0, deepRuns = 0;
    const { docs } = surveyDocs(root, async (...a) => { judgedRuns++; return judged('worth')(...a); });
    docs.followup = s => s.request === 'f6';
    docs.deepResearch = async () => { deepRuns++; return null; };
    docs.create('/tmp/demo', 'f6', 'survey', '补一个问题');
    await docs.start('f6');
    const s = docs.get('f6');
    assert.equal(s.status, 'done');
    assert.equal(judgedRuns + deepRuns, 0);
    assert.equal(floorSteps({ template: 'survey', rooms: [{ id: 'f6', text: 't', document: s }] }).steps[0].name, '比较方案');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('experimental figures must occur with their unit in the cited original; one report cannot certify another', () => {
  const notes = [{ excerpt:'At 1 m/s stopping distance was 0.45 m without disturbance.' },
    { excerpt:'With external force stopping distance was 2.80 m.' }];
  const judged = landscape => ({landscape, done:[], gaps:[], reason:'先补强对照', suggestion:''});
  assert.equal(fp.checkMeasurements(judged('制动距离为 0.45 米 [1]'),notes,''), '');
  assert.match(fp.checkMeasurements(judged('制动距离为 0.6 米 [1]'),notes,''), /0\.6 米/);
  assert.match(fp.checkMeasurements(judged('制动距离为 2.80 米 [1]'),notes,''), /2\.80 米/);
  assert.match(fp.checkMeasurements(judged('速度为 0.45 米/秒 [1]'),notes,''), /米\/秒/);
  assert.equal(fp.checkMeasurements(judged('目标是 0.5 米'),notes,'在 0.5 米内停车'), '');
  assert.match(fp.checkMeasurements({...judged(''),suggestion:'已测 0.6 米，因此建议调参'},notes,''), /0.6 米/);
  assert.equal(fp.checkMeasurements({...judged(''),suggestion:'建议设 0.6 米的门槛'},notes,''), '');
  assert.match(fp.checkMeasurements(judged('行程 5 cm [1]'),[{excerpt:'Speed was 5 cm/s.'}],' '), /5 cm/);
  // a figure the person gave in the goal, or one that stands in a read source when the sentence names none, is traceable
  assert.equal(fp.checkMeasurements(judged('每集最多 500 步'),notes,'CartPole 每集最多 500 步，要达到 475 分'), '');
  assert.equal(fp.checkMeasurements(judged('受外力时制动距离为 2.80 米'),notes,''), '');
  assert.match(fp.checkMeasurements(judged('制动距离为 3.1 米'),notes,''), /3\.1 米/);
});

test('larger literature budgets refill a small cache and keep usable results if another query fails', async () => {
  const cache = new Map(), calls = [];
  const indexes = { synthetic:async (q,n) => {
    calls.push(n);
    if (q === 'unavailable') throw Error('unavailable');
    return Array.from({length:n},(_,i) => paper(q+' replicated observation '+i,{doi:'10.5555/'+q+i}));
  } };
  const options = {queries:['brake','speed','friction'],indexes,cache};
  assert.equal((await fp.find({...options, limit:30})).papers.length,30);
  assert.equal((await fp.find({...options, limit:100})).papers.length,100);
  assert.equal(calls.length,6);
  assert.ok((await fp.find({...options, queries:['brake','unavailable']})).papers.length);
});

test('overlapping queries still fill the batch: each query asks for the whole limit', async () => {
  const asked = [];
  const same = Array.from({length:12},(_,i) => paper('Braking study '+i,{doi:'10.5555/same'+i}));
  const indexes = { synthetic:async (q,n) => { asked.push(n); return same.slice(0,n); } };
  const out = await fp.find({queries:['legged braking','legged braking review'], indexes, limit:12});
  assert.deepEqual(asked,[12,12]);
  assert.equal(out.papers.length,12);
});

test('a missing independent field verdict waits even when the research lead is confident',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'field-review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for (const critic of [null, {by:'codex',agree:true,note:'同意'}, {by:'antigravity',agree:null,note:'没有结论'}]) {
    const {docs}=surveyDocs(dir,async()=>({verdict:'worth',by:'codex',critic,read:1,papers:1}));
    const s={folder:dir,request:'r',template:'survey',step:'draft',goal:'评估方向'};
    assert.equal(await docs.fieldFirst(s,new AbortController().signal),false);
    assert.equal(s.field.status,'asked');
  }
});

test('papers sharing no word with any query are read last, never dropped (2026-12-11: essays and a chronicle came back for a heart-disease topic)', () => {
  const fp = require('../src/field-papers');
  const papers = [{ title: '《拉达克王统记》' }, { title: 'Heart disease prediction with random forest' }, { title: '中医经济学', report: true },
    { title: 'Unrelated', abstract: 'a logistic regression model of coronary artery disease' }];
  const out = fp.relevantFirst(papers, ['heart disease prediction', 'logistic regression coronary']);
  assert.deepEqual(out.map(p => p.title), ['Heart disease prediction with random forest', '中医经济学', 'Unrelated', '《拉达克王统记》']);
  assert.deepEqual(fp.relevantFirst(papers, []), papers);
  assert.equal(fp.relevantFirst([{ title: '冠心病风险预测模型' }, { title: '藏文史书' }], ['冠心病 预测'])[0].title, '冠心病风险预测模型');
});

test('a goal or retracted abstract cannot substantiate a reported measurement', () => {
  const check = (landscape, items = []) => fp.checkMeasurements({ landscape, done: [], gaps: [] },
    [{ excerpt: 'Stopping distance was 0.9 m.' }], '目标为 0.5 米', items);
  assert.match(check('文献 [1] 实测制动距离为 0.5 米'), /0\.5 米/);
  assert.match(check('实测达到 0.5 米'), /0\.5 米/);
  assert.equal(check('文献 [1] 实测为 0.9 米，我们的目标为 0.5 米'), '');
  const web = { title: '来源甲', abstract: 'Distance 0.5 m', retracted: true };
  assert.match(check('来源甲实测 0.5 米', [web, { title: '来源乙', abstract: web.abstract }]), /0\.5 米/);
  assert.match(check('实测 0.5 米', [web]), /0\.5 米/);
  assert.equal(check('来源甲实测 0.5 米', [{ ...web, retracted: false }]), '');
});

test('the goal\'s own number may be named in a sentence that claims no result for it', () => {
  const check = (landscape, suggestion = '') => fp.checkMeasurements({ landscape, done: [], gaps: [], suggestion },
    [{ excerpt: 'Stopping distance was 0.9 m.' }], '把刹车距离缩短到 0.5 米以内，训练不超过 500 步');
  for (const said of ['现有工作只做到 0.9 米，离用户要求的 0.5 米以内还有差距 [1]', '最好成绩是 0.9 米 [1]，要缩短到 0.5 米以内还需要新方法',
    '没有论文做到 0.5 米以内', '尚无研究实测达到 0.5 米', '文献 [1] 尚未达到 0.5 米', '尚无研究在 500 步内把刹车距离压到 0.5 米',
    '用户希望刹车距离在 0.5 米以内，这个方向值得做']) assert.equal(check(said), '', said);
  assert.equal(check('', '先复现 0.9 米的结果，再缩短到 0.5 米以内'), '');
  for (const said of ['实测 0.5 米', '文献 [1] 的刹车距离为 0.5 米', '文献 [1] 做到 0.5 米以内', '现有方法已做到 0.5 米', '现有方法降到了 0.5 米',
    '没有研究者干预时实测 0.5 米']) assert.match(check(said), /0\.5 米/, said);
});
