'use strict';
// 分章并行：用了 /swarm N 的论文/PRD 等分章稿，各章同时起草和复核，摘要、结论等其余章写完再写（paper-work.js writeChapters）。
// 没用 /swarm 的一章一章写。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const paperWork = require('../src/paper-work');
const { floorSteps } = require('../src/floor-steps');

const BODY = '资料指出，在仿真中固定起始速度后测量制动距离[[S1]]。';
const REVIEW = { pass: true, note: '核对无误', sourceChecks: [{ id: 'S1', supported: true, evidence: '在仿真中固定起始速度后测量制动距离。' }], expertChecks: [] };
const reply = (json) => ({ output: '<<<CHAPTER_JSON\n' + JSON.stringify(json) + '\nCHAPTER_JSON>>>' });

function setup({ chapters, swarm = 3, limit = null, draft = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-chapters-'));
  const log = [];
  let now = 0, most = 0;
  const engine = {
    handsOff: () => 'easy',
    maxParallelFor: () => limit,
    swarmFor: (id) => (id === 'w1' ? swarm : null),
    paperEvidence: async () => ({
      sources: ['论文A'], texts: { S1: '在仿真中固定起始速度后测量制动距离。' },
      facts: { F1: '第 1 轮在受控条件下测得刹车距离为 0.42 米' }, factInfo: { F1: { key: 'brake_distance', scope: '受控条件' } },
      experiments: [], registers: [],
    }),
    context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {},
    paperRoot: path.join(dir, 'papers'),
    who: (author) => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    runAI: async (pid, prompt, opts) => {
      const [i, kind] = opts.activity.step.split('-');
      log.push({ i: Number(i), kind, prompt, start: true });
      now++; most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 15));
      now--;
      log.push({ i: Number(i), kind, end: true });
      if (kind === 'review') return reply(REVIEW);
      return reply({ body: draft ? draft(Number(i)) : BODY });
    },
  };
  const s = { goal: '制动研究', folder: dir, request: 'w1',
    paper: { format: 'markdown', sections: chapters.map((title) => ({ title, attempt: 0 })), index: 0, chapters } };
  return { engine, s, log, most: () => most };
}

test('chapters are drafted side by side; the abstract and conclusion wait for the rest and see their text', async () => {
  const t = setup({ chapters: ['摘要', '引言', '方法', '实验', '结论'] });
  await paperWork.advance(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  assert.equal(t.s.paper.index, 5);
  assert.equal(t.s.paper.active, undefined);
  assert.equal(t.most(), 3, 'three chapters at once with /swarm 3');
  // the body chapters all finish before the first summary chapter starts
  const lastBody = Math.max(...t.log.map((e, k) => (e.end && [1, 2, 3].includes(e.i) ? k : -1)));
  const firstSummary = t.log.findIndex((e) => e.start && [0, 4].includes(e.i));
  assert.ok(firstSummary > lastBody);
  const abstract = t.log.find((e) => e.start && e.i === 0 && e.kind === 'draft').prompt;
  assert.match(abstract, /要概括它们实际写了什么/);
  assert.match(abstract, /【方法】/);
  for (const c of t.s.paper.sections) assert.ok(c.reviewer && c.proofIdentity, c.title + ' signed off');
});

test('without /swarm the chapters go one at a time; /swarm N sets how many, the project cap still holds', async () => {
  const none = setup({ chapters: ['引言', '方法', '实验'], swarm: null });
  await paperWork.advance(none.engine, none.s, new AbortController().signal);
  assert.equal(none.s.status, 'done');
  assert.equal(none.most(), 1);
  const capped = setup({ chapters: ['引言', '方法', '实验'], swarm: 3, limit: 1 });
  await paperWork.advance(capped.engine, capped.s, new AbortController().signal);
  assert.equal(capped.most(), 1);
  const four = setup({ chapters: ['引言', '方法', '实验', '讨论'], swarm: 4 });
  await paperWork.advance(four.engine, four.s, new AbortController().signal);
  assert.equal(four.most(), 4);
});

test('a chapter that cannot pass stops the run on that chapter; the others are kept', async () => {
  const t = setup({ chapters: ['引言', '方法', '实验'], draft: (i) => (i === 1 ? 42 : BODY) });   // 方法 never returns text
  await assert.rejects(paperWork.advance(t.engine, t.s, new AbortController().signal), /「方法」三稿未通过/);
  assert.equal(t.s.paper.index, 1, 'the page points at the chapter that stopped');
  assert.ok(t.s.paper.sections[0].proofIdentity && t.s.paper.sections[2].proofIdentity, 'the other chapters were finished');
  assert.equal(t.s.paper.active, undefined);
  // after the fix the next run only redoes 方法
  const fixed = setup({ chapters: ['x'] });
  t.engine.runAI = fixed.engine.runAI;
  await paperWork.advance(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  assert.deepEqual([...new Set(fixed.log.map((e) => e.i))], [1]);
});

test('floor steps show each chapter being written and lead with one in progress', () => {
  const sections = [{ title: '摘要' }, { title: '引言', body: 'x' }, { title: '方法' }, { title: '实验', body: 'y', reviewer: 'b', proofIdentity: 'p' }, { title: '结论' }];
  const s = floorSteps({ template: 'writing', rooms: [{ id: 'w1', text: '写论文', document: { status: 'running', paper: { index: 0, active: [1, 2], sections } }, running: true }] });
  assert.deepEqual(s.steps.map((x) => x.state), ['todo', 'doing', 'doing', 'done', 'todo', 'todo']);
  assert.match(s.title, /2 章同时在写/);
  assert.equal(s.steps[1].progressLabel, '核稿');
  assert.equal(s.steps[2].progressLabel, '起草定稿');
});
