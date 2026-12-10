'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const pmr = require('../src/paper-mock-review');
const followup = require('../src/paper-followup');
const rebuttal = require('../src/paper-rebuttal');
const { getVenue } = require('../src/research-mock-review');

function paper() {
  return {
    bundle: { revision: 'r1' }, index: 3, title: '研究论文', format: 'nature',
    chapters: ['引言', '相关工作', '实验结果'],
    evidence: { facts: { F1: '第 3 轮 acc 为 0.91' }, sources: ['Prior work https://arxiv.org/abs/2001.00001'] },
    sections: [
      { title: '引言', body: '本文研究问题。', author: 'claude', reviewer: 'codex' },
      { title: '相关工作', body: '已有方法 [[S1]]。', author: 'claude', reviewer: 'codex' },
      { title: '实验结果', body: '主结果见 {{F1}}。', author: 'claude', reviewer: 'codex' },
    ],
  };
}
const doc = () => ({ folder: '/tmp/demo', request: 'ms', status: 'done', goal: '课题', paper: paper() });

function answer(venueId, comments) {
  const v = getVenue(venueId);
  return '<<<PAPER_REVIEW_JSON\n' + JSON.stringify({
    venueId: v.id,
    overallScore: v.overallScale.values[1] ?? v.overallScale.values[0],
    dimensions: v.dimensions.map((d) => ({ id: d.id, score: d.scale === 'qualitative' ? '尚可' : Number(d.scale.split('-')[0]), note: '论证还可以更扎实' })),
    comments,
    summary: '结论方向可信，证据还不够。',
    notViolatingOfficialExclusions: true,
  }) + '\nPAPER_REVIEW_JSON>>>';
}
const COMMENTS = [
  { kind: 'experiment', section: '实验结果', comment: '请在第二个数据集上补一组对照实验。', severity: 'high' },
  { kind: 'literature', section: '相关工作', comment: '相关工作漏了稀疏注意力方向的近作，请补充对比。' },
  { kind: 'writing', section: '引言', comment: '引言没有说清楚研究问题的边界。\n请收窄论断。' },
];

test('the venue follows the submission, then the plan, then the paper format', () => {
  const s = doc();
  assert.equal(pmr.venueFor(s), 'nature-flagship');
  assert.equal(pmr.venueFor(s, 'cvpr'), 'cvpr');
  s.paper.submission = { venueId: 'neurips' };
  assert.equal(pmr.venueFor(s, 'cvpr'), 'neurips');
  assert.equal(pmr.venueFor({ paper: { format: 'plain' } }), require('../src/research-mock-review').venues[0].id);
});

test('a delivered paper is reviewed once; a pasted real review is never replaced', () => {
  const s = doc();
  assert.equal(pmr.due(s), null);
  assert.equal(pmr.due({ ...s, status: 'running' }), 'not-delivered');
  s.paper.mockReview = { status: 'completed', identity: pmr.identity(s), attempts: 1 };
  assert.equal(pmr.due(s), 'reviewed');
  s.paper.mockReview = { status: 'unavailable', attempts: 1 };
  assert.equal(pmr.due(s), 'reviewed', 'a failed review is not retried by itself');
  // changed under the reviewer: once more, and only for a different manuscript
  s.paper.mockReview = { status: 'stale', identity: pmr.identity(s), attempts: 1 };
  assert.equal(pmr.due(s), 'reviewed');
  s.paper.sections[0].body = '本文研究问题，限定在离线场景。';
  assert.equal(pmr.due(s), null);
  s.paper.mockReview.attempts = pmr.MAX_ATTEMPTS;
  assert.equal(pmr.due(s), 'reviewed');
  const real = doc();
  rebuttal.planRebuttal(real, 'Reviewer 1: Please add an experiment on a second dataset.');
  assert.equal(pmr.due(real), 'real-review');
});

test('the prompt carries the rubric, the whole text with measured facts spelled out, and the expert checks', () => {
  const s = doc();
  const prompt = pmr.buildPrompt(s, 'nature-flagship', { context: '专家席检查项：统计功效' });
  assert.match(prompt, /PAPER_REVIEW_JSON/);
  assert.match(prompt, /"venueId":"nature-flagship"/);
  assert.match(prompt, /第 3 轮 acc 为 0\.91/);
  assert.doesNotMatch(prompt, /\{\{F1\}\}/);
  assert.match(prompt, /## 3\. 实验结果/);
  assert.match(prompt, /专家席检查项/);
});

test('the answer is checked against the rubric; comments become rebuttal items with the reviewer\'s own kind and chapter', () => {
  const s = doc();
  const review = { ...pmr.parse(answer('nature-flagship', COMMENTS), 'nature-flagship', s.paper.sections), by: 'codex', at: 1 };
  assert.equal(review.comments.length, 3);
  assert.equal(review.comments[2].comment.includes('\n'), false);
  assert.deepEqual(review.comments.map((c) => c.section), [2, 1, 0]);
  assert.throws(() => pmr.parse(answer('nature-flagship', COMMENTS), 'cvpr', s.paper.sections), /评分卡/);
  assert.throws(() => pmr.parse('不是 JSON', 'nature-flagship', s.paper.sections), /合法 JSON/);

  rebuttal.planRebuttal(s, pmr.reviewText(review), { venueId: 'nature-flagship' });
  pmr.shapeItems(s.paper.rebuttal, review, { lab: true });
  const [exp, lit, wri] = s.paper.rebuttal.items;
  assert.deepEqual(exp.actions, ['research:补实验']);
  assert.equal(exp.priority, 'high');
  assert.deepEqual(lit.actions, ['survey:补文献对比']);
  assert.deepEqual(wri.actions, ['writing:修订正文说明']);
  assert.equal(wri.autoWrite, true);
  assert.equal(s.paper.rebuttal.mock.by, 'codex');
  assert.deepEqual(rebuttal.routeItems(s).map((q) => q.id), ['R1', 'R2']);

  // with no research floor, the experiment is answered as a stated limitation instead
  const t = doc();
  rebuttal.planRebuttal(t, pmr.reviewText(review));
  pmr.shapeItems(t.paper.rebuttal, review, { lab: false });
  assert.equal(t.paper.rebuttal.items[0].autoWrite, true);
  assert.match(t.paper.rebuttal.items[0].comment, /如实写明这一局限/);
});

test('writing comments go straight back to their chapter once, and the reply is drafted after review', () => {
  const s = doc();
  const review = { ...pmr.parse(answer('nature-flagship', [COMMENTS[2]]), 'nature-flagship', s.paper.sections), by: 'codex', at: 1 };
  rebuttal.planRebuttal(s, pmr.reviewText(review));
  pmr.shapeItems(s.paper.rebuttal, review);
  assert.equal(followup.follow(s, { tickets: [] }), 'revise');
  const [item] = s.paper.rebuttal.items;
  assert.equal(item.autoReply.kind, 'writing');
  assert.equal(s.paper.sections[0].body, null);
  assert.match(s.paper.sections[0].feedback, /审稿意见 R1/);
  assert.equal(s.paper.index, 0);
  // rewritten and reviewed again: the reply goes into the letter, and nothing is sent back a second time
  Object.assign(s.paper.sections[0], { body: '本文研究离线场景下的问题，不讨论在线部署。', reviewer: 'codex' });
  s.status = 'done';
  s.paper.index = 3;
  assert.equal(followup.follow(s, { tickets: [] }), 'saved');
  assert.equal(item.status, 'done');
  assert.equal(item.revisionKind, 'structure');
  assert.match(item.response, /修订了「引言」/);
  assert.equal(followup.follow(s, { tickets: [] }), null);
  // a real review never triggers the writing shortcut
  const real = doc();
  rebuttal.planRebuttal(real, 'Reviewer 1: The introduction is unclear.');
  real.paper.rebuttal.items[0].autoWrite = true;
  assert.equal(followup.follow(real, { tickets: [] }), null);
});

function building(t, { agents = ['claude', 'codex'], reply }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-mock-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);
  const handlers = {}, calls = [];
  const app = require('../src/floor-actions').register({
    dataDir: dir, handle: (k, fn) => (handlers[k] = fn), projectInfo: () => ({ folder }),
    credentials: { has: () => false, get: () => null }, fetcher: async () => { throw Error('offline'); },
    agents: () => agents.map((id) => ({ id, name: id })), secretOf: () => null,
    runAI: async (id, prompt, options) => {
      calls.push({ id, prompt, step: options.activity?.step });
      if (options.activity?.step === 'paper-review') return reply(prompt);
      throw Error('this test runs only the paper review');
    },
    send() {}, notify() {}, openArtifact: async () => {},
    settings: { roles: {}, projects: [], notesVault: () => null },
  });
  const [floor] = app.floors.add(folder, [{ template: 'writing' }]);
  app.floors.assign(folder, floor, 'ms');
  app.documents.create(folder, 'ms', 'writing', '研究论文', { format: 'nature' });
  const s = app.documents.get('ms');
  Object.assign(s, { status: 'done' });
  Object.assign(s.paper, paper());
  app.documents.save(s);
  const call = (action, input) => handlers['floors:document']('ms', action, input);
  return { app, calls, call, folder };
}
const settle = async (app) => {
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 20));
    if (!app.documents.running('ms')) return;
  }
};

test('真实楼层：交付后另一家 AI 审整篇，写作意见直接退回重写，同一稿不再审第二次', async (t) => {
  const { app, calls, call, folder } = building(t, { reply: () => answer('nature-flagship', [COMMENTS[2]]) });
  await call('paper-mock-review');
  const reviews = calls.filter((c) => c.step === 'paper-review');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].id, 'codex', 'the reviewer is not the chapters\' author');
  const s = app.documents.get('ms');
  assert.equal(s.paper.mockReview.status, 'completed');
  assert.equal(s.paper.mockReview.by, 'codex');
  assert.ok(s.paper.rebuttal.mock);
  assert.equal(s.paper.rebuttal.items[0].autoReply.status, 'revising');
  assert.match(s.paper.sections[0].feedback, /审稿意见 R1/);
  assert.notEqual(s.status, 'done', 'the introduction went back to the writer');
  await app.documents.stop?.('ms');
  await settle(app);
  assert.equal(s.paper.followLog.some((x) => x.kind === 'mock-review'), true);
  // the paper is delivered again: the automatic path does not review it a second time
  const again = app.documents.get('ms');
  Object.assign(again, { status: 'done' });
  Object.assign(again.paper.sections[0], { body: '本文只讨论离线场景。', reviewer: 'codex', author: 'claude' });
  again.paper.index = 3;
  app.documents.save(again);
  assert.equal(pmr.due(app.documents.get('ms')), 'reviewed');
  assert.ok(folder);
});

test('真实楼层：没有另一家 AI 时记下原因，不卡住论文也不问用户', async (t) => {
  const { app, calls, call } = building(t, { agents: ['claude'], reply: () => '' });
  await call('paper-mock-review');
  const s = app.documents.get('ms');
  assert.equal(calls.length, 0);
  assert.equal(s.paper.mockReview.status, 'unavailable');
  assert.match(s.paper.mockReview.reason, /另一家/);
  assert.equal(s.status, 'done');
});

test('真实楼层：用户粘贴了真实审稿意见后，不再模拟审稿', async (t) => {
  const { calls, call } = building(t, { reply: () => answer('nature-flagship', [COMMENTS[2]]) });
  await call('plan-rebuttal', { text: 'Reviewer 1: The introduction is unclear.' });
  await assert.rejects(call('paper-mock-review'), /真实审稿意见/);
  assert.equal(calls.length, 0);
});
