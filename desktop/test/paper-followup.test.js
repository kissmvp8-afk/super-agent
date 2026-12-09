'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const followup = require('../src/paper-followup');
const rebuttal = require('../src/paper-rebuttal');

function paperDoc() {
  return {
    folder: '/tmp/demo', request: 'req-paper', status: 'done', goal: '课题',
    paper: {
      bundle: { revision: 'r1' }, index: 3, chapters: ['引言', '相关工作', '实验结果'],
      sections: [
        { title: '引言', body: '本文研究问题。', author: 'a', reviewer: 'b' },
        { title: '相关工作', body: '已有方法 [[S1]]。', author: 'a', reviewer: 'b' },
        { title: '实验结果', body: '主结果见 {{F1}}。\n对比基线 {{F2}}。', author: 'a', reviewer: 'b' },
      ],
    },
  };
}
const plan = (status = 'done') => ({
  baseCommit: 'c'.repeat(40), primaryKey: 'acc', status,
  variants: [
    { id: 'A0', role: 'full', status: 'done', round: 3, seedValues: [0.9, 0.91] },
    { id: 'A1', role: 'ablation', status: 'done', round: 4, seedValues: [0.8, 0.82] },
    { id: 'A2', role: 'ablation', status: status === 'done' ? 'done' : 'pending', round: 5, seedValues: [0.85, 0.84] },
  ],
});

test('a finished ablation sends the results chapter back to be rewritten once', () => {
  const s = paperDoc();
  assert.equal(followup.follow(s, { plans: [{ request: 'lab-1', plan: plan() }] }), 'revise');
  const c = s.paper.sections[2];
  assert.equal(c.body, null);
  assert.match(c.previousBody, /F1/);
  assert.match(c.feedback, /消融/);
  assert.match(c.feedback, /\{\{F编号\}\}/);
  assert.equal(s.paper.index, 2);
  assert.equal(s.status, 'idle');
  assert.deepEqual(s.paper.followLog.map(x => [x.kind, x.section]), [['ablation', '实验结果']]);
  // written again and delivered: the same plan does not send it back a second time
  Object.assign(c, { body: '消融见 {{F9}}。', reviewer: 'b' });
  s.status = 'done';
  s.paper.index = 3;
  assert.equal(followup.follow(s, { plans: [{ request: 'lab-1', plan: plan() }] }), null);
  // a plan with only the full method measured is not a result yet
  assert.equal(followup.ablationKey({ ...plan(), variants: [plan().variants[0]] }), null);
});

test('an ablation chapter is preferred; nothing happens while the paper is being written', () => {
  const s = paperDoc();
  s.paper.sections.splice(2, 0, { title: '消融实验', body: '待补。', author: 'a', reviewer: 'b' });
  assert.equal(followup.chapterFor(s.paper.sections, [/消融/, /结果/]), 2);
  s.status = 'running';
  assert.equal(followup.follow(s, { plans: [{ request: 'lab-1', plan: plan() }] }), null);
  assert.equal(s.paper.sections[2].body, '待补。');
});

test('the 回单 of a reviewer experiment ticket rewrites its chapter, then the reply is drafted for the letter', () => {
  const s = paperDoc();
  rebuttal.planRebuttal(s, 'Reviewer 1: Please add an ablation experiment against a stronger baseline.');
  const [item] = s.paper.rebuttal.items;
  assert.ok(item.actions.includes('research:补实验'));
  rebuttal.updateRebuttalItem(s, item.id, { status: 'in_progress', tickets: ['t1'], sentActions: ['research:补实验'] });
  const running = [{ id: 't1', kind: 'experiment', status: 'running' }];
  assert.equal(followup.follow(s, { tickets: running }), null);
  assert.equal(s.paper.sections[2].body.includes('F1'), true);

  const done = [{ id: 't1', kind: 'experiment', status: 'done', result: '第 6 轮 acc 为 0.93' }];
  assert.equal(followup.follow(s, { tickets: done }), 'revise');
  assert.equal(item.autoReply.status, 'revising');
  assert.equal(item.sectionIndex, 2);
  assert.equal(item.returns[0].status, 'done');
  const c = s.paper.sections[2];
  assert.equal(c.body, null);
  assert.match(c.feedback, /审稿意见 R1/);
  assert.match(c.feedback, /不照抄回单里的数字/);

  // the writer rewrote and another AI reviewed the chapter; the paper was delivered again
  Object.assign(c, { body: '主结果见 {{F1}}。\n对比基线 {{F2}}。\n更强基线下的结果见 {{F7}}。', author: 'a', reviewer: 'b' });
  s.status = 'done';
  s.paper.index = 3;
  assert.equal(followup.follow(s, { tickets: done }), 'saved');
  assert.equal(item.autoReply.status, 'drafted');
  assert.equal(item.stance, 'agree');
  assert.equal(item.status, 'done');
  assert.match(item.response, /additional experiments/);
  assert.doesNotMatch(item.response, /\d/);
  const letter = s.paper.rebuttal.letter;
  assert.ok(letter, 'the response letter is rebuilt');
  assert.deepEqual(letter.missing, []);
  assert.match(letter.text, /F7/);
  // nothing more to do the next time
  assert.equal(followup.follow(s, { tickets: done }), null);
});

test('a literature 回单 adds only checked open sources; a declined ticket is left to the person', () => {
  const s = paperDoc();
  rebuttal.planRebuttal(s, 'R1: The related work misses prior work on sparse attention, please cite it.\n\nR2: Please add an experiment on a second dataset.');
  const [lit, exp] = s.paper.rebuttal.items;
  rebuttal.updateRebuttalItem(s, lit.id, { tickets: ['L'], sentActions: ['survey:补文献对比'] });
  rebuttal.updateRebuttalItem(s, exp.id, { tickets: ['E'], sentActions: ['research:补实验'], status: 'in_progress' });
  const tickets = [
    { id: 'L', kind: 'literature', status: 'done', result: '读到 2 篇', papers: [
      { title: 'Sparse Attention', link: 'https://arxiv.org/abs/2001.00001', checkedBy: 'gemini' },
      { title: 'Unchecked', link: 'https://arxiv.org/abs/2001.00002' },
      { title: 'Gap', link: 'https://arxiv.org/abs/2001.00003', checkedBy: 'gemini', gap: '原文没说' },
    ] },
    { id: 'E', kind: 'experiment', status: 'declined', decision: '用户选择不执行' },
  ];
  assert.equal(followup.follow(s, { tickets }), 'revise');
  assert.deepEqual(s.paper.supplementSources, ['Sparse Attention https://arxiv.org/abs/2001.00001']);
  assert.equal(lit.sectionIndex, 1);
  assert.equal(s.paper.sections[1].body, null);
  assert.equal(exp.autoReply.status, 'declined');
  assert.equal(exp.status, 'pending');
  assert.match(exp.returns[0].result, /不执行/);
  assert.equal(s.paper.sections[2].body.includes('F1'), true);
});

test('a 递单 answered on the spot counts as returned', () => {
  const s = paperDoc();
  rebuttal.planRebuttal(s, 'R1: Report the variance across seeds in the experiments.');
  const [item] = s.paper.rebuttal.items;
  assert.equal(followup.recordInstant(s, item.id, 'experiment', '已有记录：5 个种子标准差 0.01'), true);
  assert.equal(followup.follow(s, { tickets: [] }), 'revise');
  assert.equal(item.autoReply.kind, 'experiment');
  assert.equal(s.paper.sections[2].body, null);
});

test('真实楼层：拆完审稿意见自动递单，回单回来后论文自己回到重写', async (t) => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-followup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);
  const handlers = {};
  const app = require('../src/floor-actions').register({
    dataDir: dir, handle: (k, fn) => (handlers[k] = fn), projectInfo: () => ({ folder }),
    credentials: { has: () => false, get: () => null }, fetcher: async () => { throw Error('offline'); },
    agents: () => [], send() {}, notify() {}, openArtifact: async () => {},
    settings: { roles: {}, projects: [], notesVault: () => null },
  });
  const [floor] = app.floors.add(folder, [{ template: 'writing' }]);
  app.floors.assign(folder, floor, 'ms');
  app.documents.create(folder, 'ms', 'writing', '研究论文', { format: 'nature' });
  const s = app.documents.get('ms');
  Object.assign(s, { status: 'done' });
  Object.assign(s.paper, paperDoc().paper, { title: '研究论文', format: 'nature' });
  app.documents.save(s);
  const call = (action, input) => handlers['floors:document']('ms', action, input);
  // no research floor in this project: the experiment request is reported, not lost
  const state = await call('plan-rebuttal', { text: 'Reviewer 1: Please add an experiment on a second dataset.' });
  assert.equal(state.paper.rebuttal.routed.sent, 0);
  assert.match(state.paper.rebuttal.routed.skipped[0], /还没有研究层/);

  // a ticket this paper sent comes back answered
  const project = app.floors.data.projects[folder];
  (project.tickets ??= []).push({ id: 't1', from: floor, to: floor, source: 'ms', kind: 'experiment', text: '补实验', why: '回应审稿人',
    status: 'running', order: { steps: [{ text: '跑第二个数据集', done: false }] }, at: Date.now() });
  app.documents.updateRebuttalItem(folder, 'ms', 'R1', { status: 'in_progress', tickets: ['t1'], sentActions: ['research:补实验'] });
  app.tickets.delivered(folder, 't1', '第二个数据集上已跑完一轮');
  await new Promise(r => setTimeout(r, 20));
  while (app.documents.running('ms')) await new Promise(r => setTimeout(r, 20));
  const after = app.documents.get('ms');
  const item = after.paper.rebuttal.items[0];
  assert.equal(item.autoReply.status, 'revising');
  assert.equal(item.returns[0].status, 'done');
  assert.match(after.paper.sections[2].feedback, /审稿意见 R1/);
  assert.equal(after.paper.sections[2].body, null, 'the results chapter went back to the writer');
  assert.notEqual(after.status, 'done');
});
