'use strict';
// 数字对不上时只改那一处：先补查原文，查不到标「待核实」，不整份重写（measurement-fix.js）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fp = require('../src/field-papers');
const sources = require('../src/survey-sources');
const { settle, passages, plain } = require('../src/measurement-fix');

const FILL = 'The policy network is trained with domain randomisation over friction and payload. '.repeat(30);
const answer = rows => '<<<NUMBERS_JSON\n' + JSON.stringify(rows) + '\nNUMBERS_JSON>>>';
const verdict = (over = {}) => ({ verdict: 'worth', landscape: '已有不少工作。[1] 全文报成功率 94.5%；多数方法只测过仿真', done: ['跌倒检测已有成熟方案 [1]'], gaps: ['传感器延迟没人测 [1]'],
  reason: '还有空白', suggestion: '', ...over });
const notes = () => [{ title: 'Paper A', link: 'https://arxiv.org/abs/2401.00001', depth: '全文', excerpt: 'We study braking.', found: [] }];
const run = async (text, reply, over = {}) => {
  const asked = [], steps = [], opened = [], list = over.notes || notes();
  const out = await settle({ judged: verdict(over.judged), notes: list, goal: '机器人制动', papers: [], onStep: (label, basis) => steps.push(label + '|' + basis),
    read: async url => { opened.push(url); if (text === null) throw Error('打不开'); return { text }; },
    ai: async p => { asked.push(p); return typeof reply === 'function' ? reply(p) : answer(reply); }, ...over.args });
  return { ...out, asked, steps, opened, notes: list };
};

test('a figure missing from the excerpt but standing in the full text is kept after one small question; nothing else changes', async () => {
  const r = await run(FILL + 'Our method reaches a success rate of 94.5% on the test set. ' + FILL,
    [{ n: 1, action: 'keep', quote: 'reaches a success rate of 94.5% on the test set', source: '[1]' }]);
  assert.deepEqual(r.judged, verdict());
  assert.deepEqual(r.unverified, []);
  assert.equal(r.asked.length, 1);
  assert.ok(r.asked[0].length < 3000, 'only the sentence and the passages go out: ' + r.asked[0].length);
  assert.doesNotMatch(r.asked[0], /传感器延迟没人测/);
  assert.equal(r.opened[0], 'https://arxiv.org/html/2401.00001');
  assert.equal(fp.checkMeasurements(r.judged, r.notes, ''), '', 'the next round finds it backed');
  assert.match(fp.lines(r.notes), /补查全文：reaches a success rate of 94\.5%/);
  assert.match(r.steps[0], /^补查「94\.5%」的原文\|.*\[1\]/);
  assert.match(r.steps[1], /^重写「94\.5%」这一处\|.*只改这 1 句/);
});

test('a wrong figure is corrected in its own sentence only', async () => {
  const r = await run(FILL + 'Our method reaches a success rate of 92.1% on the test set. ' + FILL,
    [{ n: 1, action: 'fix', text: '[1] 全文报成功率 92.1%。', quote: 'success rate of 92.1% on the test set', source: '[1]' }]);
  assert.deepEqual(r.judged, verdict({ landscape: '已有不少工作。[1] 全文报成功率 92.1%；多数方法只测过仿真' }));
  assert.deepEqual(r.unverified, []);
});

test('a table row carries the number without its unit', async () => {
  const text = FILL + 'Success rate (%) Baseline 81.0 Ours 94.5 ' + FILL;
  const r = await run(text, [{ n: 1, action: 'keep', quote: 'Success rate (%) Baseline 81.0 Ours 94.5', source: '[1]' }]);
  assert.deepEqual(r.unverified, []);
  assert.equal(passages('was 194.5 and 94.57 and 2.94.5', { number: '94.5', unit: '%' }, '').exact, false);
  assert.match(plain('<math><mn>94.5</mn><mo>%</mo><annotation encoding="x">94.5\\%</annotation></math>'), /94\.5\s+%\s*$/);
});

test('not found, not readable, or an answer that does not hold: the figure is marked and the rest stays', async () => {
  const want = verdict({ landscape: '已有不少工作。[1] 全文报成功率 94.5%（待核实）；多数方法只测过仿真' });
  const closed = await run(null, []);
  assert.deepEqual(closed.judged, want);
  assert.equal(closed.asked.length, 0, 'no AI is asked when there is nothing to compare');
  assert.deepEqual(closed.unverified, ['94.5%']);
  const absent = await run(FILL, []);
  assert.deepEqual(absent.judged, want);
  assert.equal(absent.asked.length, 0);

  const text = FILL + 'The baseline reaches 90.0% on dry floors. ' + FILL;
  const made = { n: 1, action: 'fix', text: '[1] 全文报成功率 90.0%', quote: 'our method reaches 90.0% on wet floors', source: '[1]' };
  const real = 'The baseline reaches 90.0% on dry floors';
  for (const reply of [[made], [{ ...made, text: '[1] 全文报成功率 91.0%', quote: real }], [{ ...made, text: '全文报成功率 90.0%', quote: real }],
    [{ ...made, text: '[7] 全文报成功率 90.0%', quote: real }], [{ n: 1, action: 'keep', quote: real, source: '[1]' }], [{ n: 1, action: 'unsure' }], () => 'no idea', () => { throw Error('额度用完'); }]) {
    const r = await run(text, reply);
    assert.deepEqual(r.judged, want);
    assert.equal(r.notes[0].checked, undefined, 'an answer that was refused leaves no evidence behind');
  }
});

test('several sentences go in one question, a retracted paper is not opened, and a wider condition is marked as such', async () => {
  const list = [...notes(), { title: 'Gone', link: 'https://example.org/gone', depth: '全文', retracted: true, excerpt: 'x' },
    { title: 'Dry', link: 'https://example.org/dry', depth: '摘要', excerpt: 'In simulation on dry ground stopping distance was 0.45 m.' }];
  const r = await run(FILL + 'success rate of 92.1% on the test set. ' + FILL,
    [{ n: 1, action: 'fix', text: '[1] 成功率 92.1%', quote: 'success rate of 92.1% on the test set', source: '[1]' }],
    { notes: list, judged: { landscape: '[1] 成功率 94.5%', done: ['[2] 达到 88%'], gaps: ['实机刹车距离 0.45 m [3]'] } });
  assert.equal(r.asked.length, 1);
  assert.equal(r.judged.landscape, '[1] 成功率 92.1%');
  assert.deepEqual(r.judged.done, ['[2] 达到 88%（待核实）']);
  assert.deepEqual(r.judged.gaps, ['实机刹车距离 0.45 m（实机条件待核实） [3]']);
  assert.ok(!r.opened.includes('https://example.org/gone'));
});

test('a stop while the original is read stops the step', async () => {
  const ac = new AbortController();
  await assert.rejects(settle({ judged: verdict(), notes: notes(), signal: ac.signal, ai: async () => '', read: async () => { ac.abort(); throw Error('x'); } }), { name: 'AbortError' });
});

test('the survey asks the lead once, repairs the one sentence with the light AI and says so on the card', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'measure-fix-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj'); fs.mkdirSync(folder);
  let finds = 0, leads = 0, repairs = 0, body = null;
  t.mock.method(fp, 'find', async () => { finds++; return { papers: [{ title: 'Recent braking', link: 'https://example.org/p1', year: 2025, abstract: 'Robot braking.' }], found: 1, down: [], downDetails: [], webSources: [] }; });
  t.mock.method(fp, 'studyInPasses', async ({ papers }) => papers.map(p => ({ ...p, depth: '全文', excerpt: 'Robot braking compared.', method: 'm', data: 'd', result: 'r', limits: '未知', found: ['OpenAlex'] })));
  t.mock.method(sources, 'searchMultiPlatform', async args => ({ topic: sources.classifyTopic('', { kind: args.platformQueries.kind }), items: [], diagnostics: [], counterLinks: [] }));
  t.mock.method(require('../src/public-document'), 'readOfficial', async () => { if (!body) throw Error('打不开'); return { text: body }; });
  const marked = (tag, data) => ({ output: '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>' });
  const cards = [];
  let b = null;
  const { register } = require('../src/floor-actions');
  b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    fetcher: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], surveyPapers: 1, notesVault: () => null },
    agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => p === 'codex' ? 'claude' : 'codex',
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: async (provider, prompt) => {
      if (prompt.includes('NUMBERS_JSON')) {
        repairs++;
        const s = ['one', 'two'].map(id => { try { return b.documents.get(id); } catch { return null; } }).filter(Boolean).at(-1);
        cards.push(s.field.live.step);
        return marked('NUMBERS_JSON', [{ n: 1, action: 'fix', text: '[1] 成功率 92.1%', quote: 'a success rate of 92.1% on wet floors', source: '[1]' }]);
      }
      if (prompt.includes('SURVEY_PLAN_JSON')) return marked('SURVEY_PLAN_JSON', { action: finds ? 'finish' : 'search', reason: '先查一批', kind: 'academic',
        queries: ['robot braking wet'], counterQueries: [], webQueries: [], platformQueries: { code: [], model: [], dataset: [], pitfall: [] }, indexes: ['openalex'], platforms: [], since: 2023, limit: 5 });
      if (prompt.includes('CRITIQUE_JSON')) return marked('CRITIQUE_JSON', { agree: true, note: '核对过', missingQueries: [] });
      if (prompt.includes('FIELD_JSON')) { leads++;
        const dim = { score: 4, reason: 'r', refs: ['[1]'], nearest: [{ ref: '[1]', diff: 'd' }] };
        return marked('FIELD_JSON', { landscape: '[1] 成功率 94.5%', done: [], gaps: ['延迟没测 [1]'], verdict: 'worth', reason: '还有空白', suggestion: '',
          value: { novelty: dim, significance: dim, feasibility: dim, scoop: dim, contribution: 'c', collisionQueries: [] } }); }
      throw Error('unexpected model request ' + prompt.slice(0, 80));
    } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  const go = async id => { b.floors.assign(folder, floor, id); b.documents.create(folder, id, 'survey', '机器人湿地面制动'); const s = b.documents.get(id); const on = await b.documents.fieldFirst(s, new AbortController().signal); return { s, on }; };
  body = FILL + 'We report a success rate of 92.1% on wet floors. ' + FILL;
  const good = await go('one');
  assert.deepEqual([leads, repairs], [1, 1], 'the whole verdict is written once');
  assert.equal(good.s.field.landscape, '[1] 成功率 92.1%');
  assert.equal(good.on, true);
  assert.equal(cards[0], '重写「94.5%」这一处');

  body = null; leads = repairs = finds = 0;
  const closed = await go('two');
  assert.deepEqual([leads, repairs], [1, 0]);
  assert.equal(closed.s.field.landscape, '[1] 成功率 94.5%（待核实）');
  assert.match(closed.s.field.reason, /「94\.5%」在原文里没核对上，待核实/);
  assert.equal(closed.on, false, 'an unverified figure still waits for the person');
});
