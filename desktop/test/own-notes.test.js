'use strict';
// 2026-12-24 实测：调研复核把《研究工作笔记》《开工前的领域现状》和假设编号当成打不开的论文，为它们补查了一次文献。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents } = require('../src/documents');
const { ownNote, surveySources } = require('../src/research-evidence');
const { checkedOptions } = require('./survey-fixture');

const QUOTE = '甲 and 乙 were evaluated on the same stairs with five seeds';
const PAPER = 'https://arxiv.org/abs/2501.12345';
const NOTES = ['项目《研究工作笔记》', '《开工前的领域现状》', '假设 H-3f9a01bc'];

test('only the project\'s own notes and hypothesis numbers are told apart from papers', () => {
  for (const label of [...NOTES, '研究工作笔记', '项目的研究工作笔记（主张与证据）', '【开工前的领域现状（已读 28 篇最新论文）】', '领域现状：四足机器人', '假设 H1', '假设2', 'H-3f9a01bc', '本项目《研究工作笔记》假设 H-3f9a01bc'])
    assert.equal(ownNote(label), true, label);
  for (const label of [PAPER, '研究工作笔记里的 ' + PAPER, '《领域现状》10.1234/abc.5', '机器人领域现状与展望', '领域现状与展望：一篇综述', 'Smith 2020（支持假设 H-3f9a01bc）',
    '假设检验的常见误用', '假设 5% 显著性水平下的检验', '假设 Bellman 误差有界', '假设 a linear value function', 'H-infinity control of legged robots', 'H-deadbeef01 dataset', '资料室/对照实验.md', '', null])
    assert.equal(ownNote(label), false, String(label));
});

test('a note that is a real file is still read; an unreadable paper is still missing', async () => {
  const got = await surveySources(['研究工作笔记', '《开工前的领域现状》', 'Smith 2020'], [], async () => ({ S1: '文件里的内容' }));
  assert.deepEqual(got.records.map(r => r.source), ['研究工作笔记']);
  assert.deepEqual(got.notes, ['《开工前的领域现状》']);
  assert.deepEqual(got.missing, ['Smith 2020']);
});

function survey(t, sourcesOf, reviews = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-notes-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asked = [], prompts = [];
  let drafts = 0;
  const docs = new Documents({ dir, who: () => ({ maker: 'codex', checker: 'antigravity' }), relay: () => ({ candidates: [], allow: () => true }),
    context: () => '', changed() {}, publish: async () => {},
    manager: { context: () => '', deliver() {}, literature: async (_, q) => { asked.push(q.text); return { status: 'done' }; } },
    surveyTexts: async (_, { sources }) => Object.fromEntries(sources.flatMap((s, i) => (s === PAPER ? [['S' + (i + 1), QUOTE + '.']] : []))),
    runAI: async (pid, prompt) => {
      prompts.push({ pid, prompt });
      const obj = pid === 'codex'
        ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '乙', reason: '更稳', sources: sourcesOf(drafts++) }
        : reviews.shift() || { pass: true, note: '可以', checks: checkedOptions(['甲', '乙'], QUOTE) };
      const out = '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>';
      return { output: out, tail: out };
    } });
  docs.create(dir, 'r1', 'survey', '四足机器人上楼梯');
  return { docs, asked, prompts };
}

test('citing the project\'s notes next to a readable paper costs no literature order, and they go on as 待验证', async t => {
  // the first review leaves the options unchecked, so the review runs twice on the same draft
  const { docs, asked, prompts } = survey(t, () => [...NOTES, PAPER], [{ pass: true, note: '可以', checks: [] }]);
  await docs.start('r1');
  const s = docs.get('r1');
  assert.equal(s.error, null);
  assert.equal(s.status, 'done');
  assert.deepEqual(asked, []);
  assert.deepEqual(s.draft.sources, [PAPER]);
  const reviews = prompts.filter(p => p.pid === 'antigravity');
  assert.equal(reviews.length, 2);
  for (const r of reviews) assert.match(r.prompt, /项目自己的笔记：.*研究工作笔记.*H-3f9a01bc.*待验证/);
  assert.match(s.handoff, /出处：https:\/\/arxiv\.org\/abs\/2501\.12345\n另参考项目笔记（待验证，不算出处）：项目《研究工作笔记》/);
});

test('a draft resting on notes alone, or on a paper nobody can open, is still looked up', async t => {
  const alone = survey(t, n => (n ? [PAPER] : NOTES));
  await alone.docs.start('r1');
  assert.equal(alone.docs.get('r1').status, 'done');
  assert.equal(alone.asked.length, 1);
  assert.match(alone.asked[0], /只引用了项目自己的笔记/);
  const mixed = survey(t, n => (n ? [PAPER] : [...NOTES, 'Smith 2020', PAPER]));
  await mixed.docs.start('r1');
  assert.equal(mixed.asked.length, 1);
  assert.match(mixed.asked[0], /当前未读到：Smith 2020$/);
});
