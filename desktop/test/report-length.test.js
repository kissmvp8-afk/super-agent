'use strict';
// 交回的稿子不因为长被退回（2026-12-25，用户「这个限制是不是太死了」）: what is long is taken, what is empty is named, the text sent back is
// kept and handed over for repair, and the AI that looks into the error is not led to blame something else.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents, packageOf } = require('../src/documents');
const { surveyChecks } = require('../src/research-evidence');
const { Mender, prompt, mendable } = require('../src/mender');
const { documentFacts } = require('../src/stop-reasons');
const { diagnose } = require('../src/renderer/friendly');
const { FloorStore } = require('../src/floors');

const URLS = ['https://a.example/1', 'https://b.example/2'];
const TEXT = ['改奖励之后制动距离缩短了一成', '传统控制在低附着路面更稳定'];
const long = '在湿滑路面上，这个办法的收益和代价都要分条件说清楚。'.repeat(200);
const base = { options: [{ title: '改奖励', tradeoff: long }, { title: '传统控制', tradeoff: '先比较基线' }], chosen: '传统控制', reason: long, sources: URLS };
const pass = { pass: true, note: long, checks: [0, 1].map(i => ({ option: base.options[i].title, source: 'S' + (i + 1), quote: TEXT[i], reason: '同初速对照' })) };

function survey(t, answers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-length-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async () => {}, who: () => ({ maker: 'antigravity', checker: 'claude' }),
    surveyTexts: async (_, { sources }) => Object.fromEntries(sources.map((s, i) => ['S' + (i + 1), TEXT[URLS.indexOf(s)] || ''])),
    manager: { context: () => '', papers: () => [], literature: async () => ({ status: 'done' }) },
    runAI: async (_, asked, { activity }) => {
      calls.push({ step: activity.step, prompt: asked });
      const a = answers[calls.length - 1];
      return { output: '<<<DOCUMENT_JSON\n' + (typeof a === 'string' ? a : JSON.stringify(a)) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'survey', 'survey', '低附着路面的刹车策略');
  return { dir, docs, calls, run: async () => { await docs.start('survey'); return docs.get('survey'); } };
}

test('long fields go through whole, in the draft and in the review', async t => {
  assert.ok(long.length > 1800);
  const s = await survey(t, [base, pass]).run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(s.draft.options[0].tradeoff, long);
  assert.equal(s.draft.reason, long);
  assert.equal(s.feedback, long);
  const doc = '正文'.repeat(20000);
  assert.equal(packageOf('writing', { title: '题', document: doc, sources: ['a'] }).document, doc);
});

test('small differences in form are taken as they are meant', () => {
  const p = packageOf('survey', { ...base, options: [{ title: '改奖励', tradeoff: { 收益: '短', 代价: ['慢', '贵'] } }, ...base.options.slice(1), { title: '丙', tradeoff: 'x' }, { title: '丁', tradeoff: 'y' }],
    chosen: '「传统控制」。', sources: [{ title: '论文甲', url: URLS[0] }, ...Array.from({ length: 30 }, (_, i) => 'https://c.example/' + i)] });
  assert.equal(p.options[0].tradeoff, '收益：短；代价：慢；贵');
  assert.equal(p.options.length, 4);
  assert.equal(p.chosen, '传统控制');
  assert.equal(p.sources[0], '论文甲 ' + URLS[0]);
  assert.deepEqual([p.sources.length, p.moreSources.length], [24, 7], 'none is dropped without a word');
});

test('what is empty is named', () => {
  const why = d => { try { packageOf('survey', { ...base, ...d }); } catch (e) { assert.equal(e.answer, true); return e.message; } return ''; };
  assert.equal(why({ options: [base.options[0], { title: '传统控制', tradeoff: ' ' }] }), '第 2 个方案的「收益与代价」是空的');
  assert.equal(why({ options: [{ tradeoff: 'x' }, base.options[1]] }), '第 1 个方案的名称是空的');
  assert.equal(why({ reason: null }), '推荐理由是空的');
  assert.equal(why({ chosen: '' }), '推荐的方案是空的');
  assert.equal(why({ chosen: '别的' }), '推荐的方案和列出的方案名对不上');
  assert.equal(why({ options: [base.options[0]] }), '只写了 1 个方案，至少要有两个才能比较');
  assert.equal(why({ options: undefined }), '没有写出可以比较的方案');
});

test('an answer sent back is kept word for word and the next try only repairs it', async t => {
  const x = survey(t, [{ ...base, reason: '' }, '{"options": [坏的', base, pass]);
  let s = await x.run();
  assert.equal(s.status, 'waiting');
  assert.equal(s.error, '推荐理由是空的。原稿已经存下，再做时只补这一处');
  assert.equal(diagnose(s.error).head, '推荐理由是空的');
  assert.equal(diagnose(s.error).cause, 'other');
  assert.ok(mendable({ type: 'document', cause: 'other', message: s.error }));
  assert.equal(s.returned[0].by, 'antigravity');
  assert.deepEqual(JSON.parse(fs.readFileSync(s.returned[0].file, 'utf8')), { ...base, reason: '' });
  assert.doesNotMatch(x.calls[0].prompt, /已经交回过一份/);

  s = await x.run();
  assert.match(x.calls[1].prompt, /只因为这一处没能收下：推荐理由是空的[\s\S]*"title":"改奖励"/);
  assert.match(s.error, /^报告格式不完整，交回的 JSON 读不出来/);
  assert.equal(fs.readFileSync(s.returned[1].file, 'utf8'), '{"options": [坏的');

  s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(s.badAnswer, undefined);
  assert.doesNotMatch(x.calls[3].prompt, /已经交回过一份/, 'the review is another step');
});

test('something new to go by: the old answer is not handed over again; only the last few are kept', async t => {
  const x = survey(t, Array(8).fill({ ...base, reason: '' }));
  await x.run();
  const s = x.docs.get('survey'); s.feedback = '用户补充：只看湿地面'; x.docs.save(s);
  await x.run();
  assert.doesNotMatch(x.calls[1].prompt, /已经交回过一份/);
  for (let i = 0; i < 6; i++) { await x.run(); await new Promise(r => setTimeout(r, 2)); }
  assert.equal(x.docs.get('survey').returned.length, 5);
  assert.equal(fs.readdirSync(x.dir).filter(f => f.includes('退回原稿')).length, 5);
});

test('the AI that looks into it keeps to the error; an unusable answer is never the person\'s to mend', async () => {
  const rec = { key: 'k', type: 'document', request: 'r1', folder: '/p', message: '推荐理由是空的', cause: 'other', tried: [], extra: { badAnswer: true } };
  const asked = [];
  const m = new Mender({ pick: () => null, ask: async p => { asked.push(p); return '<<<MEND_JSON\n{"why":"请放行网页并恢复远程服务器","person":true}\nMEND_JSON>>>'; } });
  const plan = await m.plan(rec);
  assert.match(asked[0], /报错：推荐理由是空的/);
  assert.match(asked[0], /person 写 false/);
  assert.ok(!plan.person);
  assert.equal(plan.why, '');
  assert.match(plan.note, /推荐理由是空的/);
  assert.match(prompt({ rec: { ...rec, extra: null }, tried: [], facts: '- 没读到的网页' }), /报错里没提到就不要当成原因/);
  assert.equal((await m.plan({ ...rec, extra: null })).person, true, 'other troubles may still need the person');
});

test('the coordinator is told that what could not be read is not why it stopped', () => {
  const d = { template: 'survey', step: 'draft', error: '推荐理由是空的', badAnswer: true, returned: [{ chars: 5200 }], unread: [{ source: URLS[0] }] };
  assert.match(documentFacts(d).join('\n'), /原稿（5200 字）存着[\s\S]*不是这次停下的原因/);
  assert.doesNotMatch(documentFacts({ ...d, badAnswer: undefined }).join('\n'), /原稿/);
});

test('a long quote still counts; a long report still fits its floor', t => {
  const text = '低附着路面的实测原句，'.repeat(100), draft = { options: [{ title: '甲', tradeoff: 'x' }] };
  const [row] = surveyChecks(draft, { checks: [{ option: '甲', source: 'S1', quote: text, reason: '有据' }] }, [{ id: 'S1', source: 'a', text }]);
  assert.equal(row.quote.length, 600);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-floor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const floors = new FloorStore(path.join(dir, 'floors.json')), pkg = { reason: '长'.repeat(80000) };
  const [a, b] = floors.add(dir, [{ template: 'survey', name: '调研', goal: 'g' }, { template: 'research', name: '研究', goal: 'g' }]);
  floors.finish(dir, a, pkg, 'x');
  assert.throws(() => floors.finish(dir, b, pkg, 'x'), /太大/);
});
