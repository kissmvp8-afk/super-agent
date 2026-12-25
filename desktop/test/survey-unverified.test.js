'use strict';
// 补不到的证据标「待核实」继续（2026-12-24，用户选定）: a survey whose lookups are used up finishes and says what it could not back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents } = require('../src/documents');

const QUOTE = '同初速下传统控制器制动距离更短';
const GOAL = '想做一个很长很长的课题：' + '低附着地面上的四足机器人刹车策略比较'.repeat(8);
const options = [{ title: '改奖励', tradeoff: '需要实测' }, { title: '传统控制', tradeoff: '先比较基线' }];
const draftOf = (sources, more = {}) => ({ options, chosen: '传统控制', reason: '先做基线', sources, discarded: [options[0]], ...more });
const row = option => ({ option, source: 'S1', quote: QUOTE, reason: '同初速对照', term: option });

function setup(t, { draft, review, texts = {}, before = {}, inspect }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-open-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], lookups = [], published = [];
  const docs = new Documents({ dir, changed() {}, context: () => '', publish: async s => { published.push(s.handoff); },
    who: () => ({ maker: 'codex', checker: 'claude' }),
    surveyTexts: async (_, { sources }) => Object.fromEntries(sources.map((s, i) => ['S' + (i + 1), texts[s] || ''])),
    manager: { context: () => '', papers: () => [], inspect, literature: async (_, q) => { lookups.push(q.text); return { status: 'done' }; } },
    runAI: async (_, prompt, { activity }) => {
      const n = calls.filter(c => c.step === activity.step).length;
      calls.push({ step: activity.step, prompt });
      assert.ok(calls.length < 30, 'the survey keeps going round');
      const out = (activity.step === 'draft' ? draft : review)(n, prompt);
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(out) + '\nDOCUMENT_JSON>>>' };
    } });
  docs.create(dir, 'survey', 'survey', GOAL);
  docs.save({ ...docs.get('survey'), ...before });
  return { docs, calls, lookups, published, run: async () => { await docs.start('survey'); return docs.get('survey'); } };
}
const six = Array.from({ length: 6 }, (_, i) => '问题 ' + i);

test('a survey that stopped after six lookups goes on when retried, and names the source nobody could read', async t => {
  const x = setup(t, { texts: { 'https://a.example/1': QUOTE },
    before: { status: 'waiting', error: '已连续补查 6 个问题仍缺少关键证据', step: 'review', drafts: 1, author: 'codex',
      surveySearchHistory: six, draft: draftOf(['https://a.example/1', 'https://b.example/2']) },
    draft: () => { throw Error('no redraft needed'); },
    review: () => ({ pass: true, note: '已核对', checks: [{ ...row('改奖励'), term: '制动距离' }, { ...row('传统控制'), term: '传统控制' }] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(x.lookups.length, 0);
  assert.deepEqual(s.draft.sources, ['https://a.example/1'], 'only what was read is handed on as a source');
  assert.deepEqual(s.draft.unverified, ['没读到原文的出处：https://b.example/2']);
  assert.match(x.published[0], /待核实（[^）]*）：没读到原文的出处：https:\/\/b\.example\/2/);
  assert.ok(!x.published[0].includes(GOAL.slice(0, 60)), 'the goal is not pasted into the note');
  assert.match(x.calls[0].prompt, /按「待核实」处理/);
});

test('no readable source at all still finishes, with every option marked', async t => {
  const x = setup(t, { draft: () => draftOf(['https://b.example/2']), review: () => ({ pass: true, note: '依据都待核实', checks: [] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.equal(x.lookups.length, 1, 'looked up once, the same question is not sent again');
  assert.deepEqual(s.draft.sources, []);
  assert.deepEqual(s.draft.checks, []);
  assert.ok(s.draft.unverified.some(p => p.includes('改奖励')) && s.draft.unverified.some(p => p.includes('传统控制')));
  assert.ok(!x.published[0].includes('出处：、') && !/\n出处：$/.test(x.published[0]));
});

test('an AI that keeps asking for material: the draft is used, the reviewer returns it once, then it is delivered', async t => {
  const x = setup(t, { texts: { 'https://a.example/1': QUOTE }, before: { surveySearchHistory: six },
    draft: n => (n ? draftOf(['https://a.example/1']) : { evidenceGap: '湿地面的直接对照' }),
    review: () => ({ pass: false, note: '', evidenceGap: '湿地面的直接对照', checks: [row('改奖励'), { ...row('传统控制') }] }) });
  const s = await x.run();
  assert.equal(s.status, 'done', s.error);
  assert.deepEqual(x.calls.map(c => c.step), ['draft', 'draft', 'review', 'draft', 'review']);
  assert.ok(s.draft.unverified.includes('湿地面的直接对照（补查满 2 轮，这一处没再查）'));
});

test('a real objection still holds the report back', async t => {
  const x = setup(t, { texts: { 'https://a.example/1': QUOTE }, before: { surveySearchHistory: six },
    draft: () => draftOf(['https://a.example/1', 'https://b.example/2']),
    review: () => ({ pass: false, note: '引用与结论矛盾', checks: [] }) });
  const s = await x.run();
  assert.equal(s.status, 'waiting');
  assert.match(s.error, /三稿仍未通过复核：引用与结论矛盾/);
  assert.equal(x.published.length, 0);
});
