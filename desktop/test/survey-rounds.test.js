'use strict';
// 调研提速（2026-12-25，用户「改」）: at most two lookups, papers of one lookup read side by side, only what is affected written again.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents, LOOKUPS } = require('../src/documents');
const { perform } = require('../src/literature-order');
const { keptRows, checkedRows, evidenceGap } = require('../src/research-evidence');

const wait = ms => new Promise(r => setTimeout(r, ms));
const URLS = { A: 'https://a.example/1', B: 'https://b.example/2' };
const TEXT = { A: '改奖励之后制动距离缩短了一成', B: '传统控制在低附着路面更稳定' };
const base = { options: [{ title: '改奖励', tradeoff: '收益明确，代价待测' }, { title: '传统控制', tradeoff: '先比较基线' }],
  chosen: '传统控制', reason: '先做基线', sources: [URLS.A, URLS.B] };
const row = (option, k) => ({ option, source: 'S' + (k === 'A' ? 1 : 2), quote: TEXT[k], reason: '同初速对照' });

function survey(t, { draft, review, literature }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-rounds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], lookups = [], published = [];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async s => { published.push(s.handoff); },
    who: () => ({ maker: 'codex', checker: 'claude' }),
    surveyTexts: async (_, { sources }) => Object.fromEntries(sources.map((s, i) => ['S' + (i + 1), s === URLS.A ? TEXT.A : s === URLS.B ? TEXT.B : ''])),
    manager: { context: () => '', papers: () => [], literature: async (_, q) => { lookups.push(q.text); return literature?.(q) || { status: 'done' }; } },
    runAI: async (_, prompt, { activity }) => {
      const n = calls.filter(c => c.step === activity.step).length;
      calls.push({ step: activity.step, prompt });
      assert.ok(calls.length < 20, 'the survey keeps going round');
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify((activity.step === 'draft' ? draft : review)(n, prompt)) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'survey', 'survey', '低附着路面的刹车策略');
  return { docs, calls, lookups, published, run: async () => { await docs.start('survey'); return docs.get('survey'); } };
}

test('after a lookup only the option it is about is written again and checked again', async t => {
  const x = survey(t, {
    draft: n => (n ? { changed: [{ title: '改奖励', tradeoff: '湿地面已有实测' }] } : base),
    review: n => (n ? { pass: true, note: '通过', checks: [row('改奖励', 'A')] }
      : { pass: false, note: '', evidenceGap: '湿地面的实测', affected: ['改奖励'], checks: [row('改奖励', 'A'), row('传统控制', 'B')] }),
  });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual(x.lookups, ['湿地面的实测']);
  assert.deepEqual(x.calls.map(c => c.step), ['draft', 'review', 'draft', 'review']);
  assert.match(x.calls[2].prompt, /不用整份重写[\s\S]*点名的是：「改奖励」/);
  assert.match(x.calls[3].prompt, /一个字没改：\[\{"option":"传统控制"[\s\S]*只核对改过的：「改奖励」/);
  assert.deepEqual(s.draft.options, [{ title: '改奖励', tradeoff: '湿地面已有实测' }, base.options[1]], 'the other option stays word for word');
  assert.equal(s.draft.reason, base.reason);
  assert.deepEqual(s.draft.checks.map(c => [c.option, c.quote]), [['改奖励', TEXT.A], ['传统控制', TEXT.B]]);
  assert.equal(s.revise, undefined); assert.equal(s.keptChecks, undefined);
});

test('a draft that came with a gap is not thrown away', async t => {
  const x = survey(t, { draft: n => (n ? { reason: '补到了湿地面的实测' } : { ...base, evidenceGap: ['湿地面的实测', '不同初速度'] }),
    review: () => ({ pass: true, note: '通过', checks: [row('改奖励', 'A'), row('传统控制', 'B')] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual(x.lookups, ['湿地面的实测；不同初速度'], 'every gap in one round');
  assert.deepEqual(s.draft.options, base.options);
  assert.equal(s.draft.reason, '补到了湿地面的实测');
});

test('two rounds, then what was never looked for is 待核实 and said to be so', async t => {
  const x = survey(t, { draft: n => (n ? { reason: '第 ' + (n + 1) + ' 稿' } : base),
    review: n => ({ pass: false, note: '', evidenceGap: '缺口 ' + (n + 1) + (n === 2 ? '；缺口 4' : ''), checks: [row('改奖励', 'A'), row('传统控制', 'B')] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(LOOKUPS, 2);
  assert.deepEqual(x.lookups, ['缺口 1', '缺口 2']);
  assert.deepEqual(s.draft.unverified, ['缺口 3（补查满 2 轮，这一处没再查）', '缺口 4（补查满 2 轮，这一处没再查）']);
  assert.match(x.published[0], /待核实（没拿到原文，先别当结论用）：缺口 3（补查满 2 轮/);
  assert.match(x.calls[0].prompt, /还剩 2 轮/);
  assert.match(x.calls[4].prompt, /补查已经用完/);
});

test('a change that does not fit the comparison is written whole once; a whole new comparison is taken as it is', async t => {
  const other = { ...base, options: [{ title: '分段刹车', tradeoff: '新方向' }, base.options[1]], chosen: '分段刹车' };
  const x = survey(t, { draft: n => [base, { dropped: ['改奖励'] }, other][n],
    review: n => (n ? { pass: true, note: '通过', checks: [row('分段刹车', 'A'), row('传统控制', 'B')] } : { pass: false, note: '改奖励和引用矛盾', checks: [] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual(x.calls.map(c => c.step), ['draft', 'review', 'draft', 'draft', 'review']);
  assert.match(x.calls[2].prompt, /不用整份重写/); assert.doesNotMatch(x.calls[3].prompt, /不用整份重写/);
  assert.equal(s.draft.chosen, '分段刹车');
});

test('a check is kept only while the option and the original both still say the same', () => {
  const records = [{ id: 'S1', source: URLS.A, text: TEXT.A }];
  const kept = { option: '改奖励', source: URLS.A, quote: TEXT.A, reason: '实测', tradeoff: base.options[0].tradeoff };
  const rows = keptRows(base, records, [kept]);
  assert.deepEqual(rows.map(r => r.option), ['改奖励']);
  assert.deepEqual(keptRows({ options: [{ title: '改奖励', tradeoff: '改过了' }] }, records, [kept]), []);
  assert.deepEqual(keptRows(base, [{ ...records[0], text: '换了一版原文，没有那句话' }], [kept]), []);
  assert.deepEqual(keptRows(base, [], [kept]), []);
  // the reviewer looked again and quoted something that is not there: that is not covered by the older check
  assert.equal(checkedRows(base, { checks: [{ option: '改奖励', source: 'S1', quote: '原文里没有的一句话', reason: 'x' }] }, records, rows)[0], null);
  assert.equal(evidenceGap({ evidenceGap: ['甲', '', '乙'] }), '甲；乙');
});

const papers = n => Array.from({ length: n }, (_, i) => ({ url: 'https://arxiv.org/abs/2411.0000' + (i + 1), download: 'p' + (i + 1), title: '第 ' + (i + 1) + ' 篇' }));
function reader({ ms = i => 30, bad = () => false } = {}) {
  const seen = { open: 0, most: 0, calls: 0 };
  return { seen,
    read: async url => ({ text: '原文 ' + url + '：制动距离在低附着路面更长。' }),
    offices: { call: async (job, prompt) => {
      const n = Number(prompt.match(/原文 p(\d+)/)[1]);
      seen.calls++; seen.most = Math.max(seen.most, ++seen.open);
      await wait(ms(n)); seen.open--;
      if (bad(n)) throw Error('服务暂时不可用');
      return JSON.stringify({ method: '对照', data: '实测', result: '更长', relevance: '基线', trust: '台架', quote: '制动距离在低附着路面更长' });
    } } };
}
const order = more => ({ order: { sources: [], search: 'braking', limit: 6, ...more }, source: 'r', why: '比较方法' });

test('papers of one lookup are read three at a time, kept in the order they were found, and never more than asked for', async () => {
  const r = reader({ ms: n => (n % 3 === 1 ? 60 : 10) }), t = order({ limit: 5 });
  await perform({ t, folder: os.tmpdir(), lookup: async () => papers(9), ...r });
  assert.equal(r.seen.most, 3);
  assert.equal(r.seen.calls, 5, 'no excerpt is paid for beyond the limit');
  assert.deepEqual(t.papers.map(p => p.title), ['第 1 篇', '第 2 篇', '第 3 篇', '第 4 篇', '第 5 篇']);
});

test('one service that cannot run ends the order, but the papers under way are kept for the next try', async () => {
  const r = reader({ ms: n => n * 10, bad: n => n === 1 }), t = order();
  let saved = 0;
  await assert.rejects(perform({ t, folder: os.tmpdir(), lookup: async () => papers(9), persist: () => { saved++; }, ...r }), /暂时不可用/);
  assert.deepEqual(t.papers.map(p => p.title), ['第 2 篇', '第 3 篇']);
  assert.equal(saved, 2);
  assert.equal(r.seen.calls, 3, 'nothing new is started after it');
});

test('a lookup with several gaps searches for each and shares the papers out', async () => {
  const r = reader({ ms: () => 1 }), asked = [], t = order({ limit: 4, searches: ['gap one', 'gap two'] });
  const found = { 'gap one': papers(9).slice(0, 5), 'gap two': papers(9).slice(5) };
  await perform({ t, folder: os.tmpdir(), lookup: async q => { asked.push(q); return found[q]; }, ...r });
  assert.deepEqual(asked, ['gap one', 'gap two']);
  assert.deepEqual(t.papers.map(p => p.title), ['第 1 篇', '第 2 篇', '第 6 篇', '第 7 篇']);
});

test('a survey passes a finished report to the author and the original S records to an independent review', async t => {
  const x = survey(t, { draft: () => base, review: n => ({ pass: true, note: '通过',
    checks: [row('改奖励', 'A'), { ...row('传统控制', 'B'), ...(!n ? { quote: '这句引文不在原文中' } : {}) }] }) });
  const s = x.docs.get('survey');
  const file = path.join(s.folder, 'survey.md');
  fs.writeFileSync(file, '这份报告只用于起草。'.repeat(180));
  s.deep = { status: 'done', file, by: 'gemini' };
  x.docs.save(s);
  x.docs.surveyTexts = async () => ({ S1: TEXT.A.repeat(75), S2: TEXT.B.repeat(75) });
  const run = x.docs.runAI, snapshots = [];
  x.docs.runAI = (by, prompt, opts) => {
    const cwd = fs.mkdtempSync(path.join(s.folder, 'agent-'));
    const name = by === 'codex' ? 'survey-report.md' : 'survey-sources.md';
    assert.match(opts.stageContext(cwd, by), new RegExp(name));
    const body = fs.readFileSync(path.join(cwd, name), 'utf8');
    assert.equal(opts.stageContext(cwd, 'openai-compat'), body);
    assert.deepEqual(fs.readdirSync(cwd), [name]);
    snapshots.push({ by, body });
    return run(by, prompt, opts);
  };
  const result = await x.run();
  assert.equal(result.status, 'done', result.error);
  assert.equal(snapshots[0].by, 'codex');
  assert.match(snapshots[0].body, /这份报告只用于起草/);
  const checks = snapshots.filter(c => c.by === 'claude');
  assert.equal(checks.length, 2, 'incorrect quotation must be returned for another review');
  for (const c of checks) {
    assert.match(c.body, /S1.*改奖励之后制动距离缩短了一成.*S2.*传统控制在低附着路面更稳定/s);
    assert.doesNotMatch(c.body, /这份报告只用于起草/);
  }
  assert.equal(result.draft.checks[1].quote, TEXT.B);
});
