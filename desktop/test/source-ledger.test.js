'use strict';
// 重写以后出处变差（2026-12-25 实测）: what earlier drafts cited and the floor has read is shown to the writer and to the reviewer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents } = require('../src/documents');
const ledger = require('../src/source-ledger');

const A = 'https://arxiv.org/abs/2401.00001', B = 'https://arxiv.org/abs/2401.00002', C = 'https://doi.org/10.1000/closed';
const TEXT = { 'https://arxiv.org/abs/2401.00003': '哈欠时长随驾驶时间增加', [A]: 'YOLO Based Drowsiness Detection. 按人隔离后召回率降到八成', [B]: '闭眼比例比哈欠更早出现变化', [C]: '摘要：我们提出一种疲劳检测方法' };
const options = [{ title: '方向一', tradeoff: '快' }, { title: '方向二', tradeoff: '稳' }];
const first = { options, chosen: '方向二', reason: '按人隔离', sources: [A, B] };
const second = { ...first, reason: '换了写法', sources: [C, B] };
const checks = [{ option: '方向一', source: 'S1', reason: '适用条件' }, { option: '方向二', source: 'S2', reason: '适用条件' }];

function survey(t, { draft, review, papers = [], field = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-ledger-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], published = [], shut = new Set();
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async s => { published.push(s.handoff); }, who: () => ({ maker: 'claude', checker: 'codex' }),
    surveyTexts: async (_, { sources, texts = {} }) => Object.fromEntries(sources.flatMap((s, i) => { const k = Object.keys(TEXT).find(x => s.includes(x)); return texts['S' + (i + 1)] || !k || shut.has(k) ? [] : [['S' + (i + 1), TEXT[k]]]; })),
    manager: { context: () => '', papers: () => papers, literature: async () => ({ status: 'declined', decision: '没有' }) },
    runAI: async (_, prompt, { activity }) => {
      const n = calls.filter(c => c.step === activity.step).length;
      calls.push({ step: activity.step, prompt });
      assert.ok(calls.length < 14, 'it keeps going round');
      const records = JSON.parse(prompt.match(/按 S 编号核对：(\[.*?\}\])\n/)?.[1] || '[]');
      const answer = (activity.step === 'draft' ? draft : review)(n, prompt);
      if (answer.checks) answer.checks = answer.checks.map((c, i) => ({ ...c, source: records[i % records.length].id, quote: records[i % records.length].text.slice(0, 24) }));
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(answer) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'survey', 'survey', '疲劳检测');
  if (field) { const s = docs.get('survey'); s.field = field; docs.save(s); }
  return { docs, dir, calls, published, shut, run: async () => { await docs.start('survey'); return docs.get('survey'); } };
}
const field = { status: 'done', landscape: '', reading: [{ title: '按人隔离的疲劳检测', link: A, depth: '全文', reading: { action: 'reconstruct' } }, { title: '闭眼比例综述', link: B, depth: '全文', reading: { action: 'read' } },
  { title: '没打开的', link: 'https://arxiv.org/abs/2401.00009', depth: '未读到', reading: { action: 'read' } }] };

test('the first draft is told what the floor has read, by title, and how far', async t => {
  const x = survey(t, { field, draft: () => first, review: () => ({ pass: true, note: '通过', checks }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.match(x.calls[0].prompt, /不用联网重找[^\n]*"source":"按人隔离的疲劳检测 https:\/\/arxiv\.org\/abs\/2401\.00001","read":"全文","why":"开工前当核心论文精读过"/);
  assert.doesNotMatch(x.calls[0].prompt, /没打开的/);
  assert.deepEqual(s.draft.sources, ['按人隔离的疲劳检测 ' + A, '闭眼比例综述 ' + B], 'a bare link is given its title');
  assert.match(x.published[0], /出处：按人隔离的疲劳检测 https/);
});

test('a rewrite after a failed review sees the earlier sources, and one that loses them is sent back by name', async t => {
  const x = survey(t, { papers: [{ title: '', link: C, depth: '摘要', excerpt: TEXT[C] }],
    draft: n => [first, second, { sources: ['按人隔离 ' + A, B] }][n],
    review: (n, prompt) => (n === 0 ? { pass: false, note: '推荐理由没写清', checks }
      : /重要出处已经读到过，这一稿却没有引用/.test(prompt) ? { pass: false, note: '补回 2401.00001，它支撑按人隔离', affected: ['方向二'], checks } : { pass: true, note: '通过', checks }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  const [, redraft] = x.calls.filter(c => c.step === 'draft'), [, review] = x.calls.filter(c => c.step === 'review');
  assert.match(redraft.prompt, /已经读到过的出处[^\n]*2401\.00001[^\n]*前面的稿子引用过/);
  assert.match(review.prompt, /这几条不是论文全文：S1（只读到摘要）/);
  assert.match(review.prompt, /这几条只有网址、没有题名：S1、S2/);
  assert.match(review.prompt, /这一稿却没有引用：\[\{"source":"https:\/\/arxiv\.org\/abs\/2401\.00001"[^\n]*"text":"YOLO Based/);
  assert.ok(s.draft.sources.some(x => x.includes(A)), 'it is back in the last draft');
  assert.equal(s.draft.leftOut, undefined);
});

test('passing without a word on what went missing is asked about once; its reason is kept and printed', async t => {
  const x = survey(t, { papers: [{ title: '', link: C, depth: '摘要', excerpt: TEXT[C] }], draft: n => (n ? second : first),
    review: n => (n === 0 ? { pass: false, note: '理由没写清', checks } : n === 1 ? { pass: true, note: '通过', checks } : { pass: true, note: '通过', checks, sourceNote: '新方向不再用按人隔离' }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(x.calls.filter(c => c.step === 'review').length, 3);
  assert.match(x.calls.at(-1).prompt, /上一次复核没有做完：没有说「https:\/\/arxiv\.org\/abs\/2401\.00001」/);
  assert.deepEqual(s.draft.leftOut, { sources: [A], why: '新方向不再用按人隔离' });
  assert.match(x.published[0], /其中只读到摘要的：https:\/\/doi\.org\/10\.1000\/closed/);
  assert.match(x.published[0], /读到过、这一稿没有引用的重要出处：https:\/\/arxiv\.org\/abs\/2401\.00001（新方向不再用按人隔离）/);
});

test('its judgement stands the second time, said or not', async t => {
  const x = survey(t, { draft: n => (n ? { ...first, sources: [B, 'https://arxiv.org/abs/2401.00003'] } : first), review: n => (n ? { pass: true, note: '通过', checks } : { pass: false, note: '改', checks }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(x.calls.filter(c => c.step === 'review').length, 3);
});

test('a source read for an earlier draft is not lost because its site is down now', async t => {
  const x = survey(t, { draft: n => (n ? { reason: '写清了' } : first), review: n => { x.shut.add(A); return n ? { pass: true, note: '通过', checks } : { pass: false, note: '改', checks }; } });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual([s.draft.sources, s.unverified], [[A, B], undefined]);
});

test('a title is taken from the reviewer only when the text carries it', () => {
  const records = [{ id: 'S1', source: A, text: TEXT[A] }, { id: 'S2', source: B, text: TEXT[B] }];
  assert.deepEqual(ledger.named(records, { S1: 'YOLO based drowsiness detection', S2: 'A title nobody wrote' }), [[A, 'YOLO based drowsiness detection ' + A]]);
  assert.equal(records[1].source, B);
});

test('a survey from before the ledger: its checked draft and the papers the person named count', () => {
  const s = { draft: { sources: [C], checks: [] }, userNotes: [{ note: '重读 ' + A }], field: { reading: [{ title: '甲', link: A, depth: '全文' }] } };
  assert.deepEqual(ledger.pool(s).filter(e => e.important).map(e => e.source), ['甲 ' + A, C]);
  assert.deepEqual(ledger.lost({ ...s, draft: { sources: [C], checks: [] } }).map(e => e.source), ['甲 ' + A]);
  assert.equal(ledger.forWriter({}), '');
});
