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
  await require('./paper-export-fixture').deliver(t.engine, t.s, new AbortController().signal);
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
  await require('./paper-export-fixture').deliver(none.engine, none.s, new AbortController().signal);
  assert.equal(none.s.status, 'done');
  assert.equal(none.most(), 1);
  const capped = setup({ chapters: ['引言', '方法', '实验'], swarm: 3, limit: 1 });
  await require('./paper-export-fixture').deliver(capped.engine, capped.s, new AbortController().signal);
  assert.equal(capped.most(), 1);
  const four = setup({ chapters: ['引言', '方法', '实验', '讨论'], swarm: 4 });
  await require('./paper-export-fixture').deliver(four.engine, four.s, new AbortController().signal);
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
  await require('./paper-export-fixture').deliver(t.engine, t.s, new AbortController().signal);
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

test('a single chapter REVIEW or failure does not short-circuit remaining wave-1 chapters and keeps wave-2 summary blocked', async () => {
  const t = setup({
    chapters: ['摘要', '引言', '方法', '实验', '讨论'],
    swarm: 2,
    // Index 1 includes an unsupported comparison claim -> proof.decision === 'REVIEW' in watch mode
    draft: (i) => (i === 1 ? '实验表明本方法显著优于所有基线方案，带来显著突破。' + BODY : BODY),
  });
  t.engine.handsOff = () => 'watch';
  await assert.rejects(paperWork.advance(t.engine, t.s, new AbortController().signal));
  assert.equal(t.s.paper.index, 1, 'points at the chapter that needs review');
  assert.equal(t.s.paper.sections[1].proof?.decision, 'REVIEW');
  // Even with swarm=2 and 4 body chapters, healthy chapters 2, 3, 4 all ran to completion
  for (const idx of [2, 3, 4]) {
    assert.ok(t.s.paper.sections[idx].reviewer && t.s.paper.sections[idx].proofIdentity, `chapter ${idx} finished despite sibling REVIEW`);
  }
  // Wave-2 summary chapter (index 0) must not start when wave-1 is incomplete
  assert.equal(t.log.some((e) => e.i === 0), false, 'summary chapter did not start');
});

test('mid-run /swarm off shrinks concurrency dynamically before pulling next queued chapters', async () => {
  let swarm = 3;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-chapters-shrink-'));
  let activeDrafts = 0, peakBeforeOff = 0, peakAfterOff = 0;
  let turnedOff = false;
  let offSettled = false;
  let initialInFlight = new Set();
  const engine = {
    handsOff: () => 'easy',
    maxParallelFor: () => null,
    swarmFor: () => swarm,
    paperEvidence: async () => ({
      sources: ['论文A'], texts: { S1: '在仿真中固定起始速度后测量制动距离。' },
      facts: { F1: '第 1 轮在受控条件下测得刹车距离为 0.42 米' }, factInfo: { F1: { key: 'brake_distance', scope: '受控条件' } },
      experiments: [], registers: [],
    }),
    context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {},
    paperRoot: path.join(dir, 'papers'),
    who: (author) => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    runAI: async (_pid, _prompt, opts) => {
      const [iStr, kind] = opts.activity.step.split('-');
      const i = Number(iStr);
      activeDrafts++;
      if (!turnedOff) {
        initialInFlight.add(i);
        peakBeforeOff = Math.max(peakBeforeOff, activeDrafts);
        if (activeDrafts >= 3) {
          turnedOff = true;
          swarm = null;   // simulate /swarm off
        }
      } else if (!initialInFlight.has(i)) {
        offSettled = true;
        peakAfterOff = Math.max(peakAfterOff, activeDrafts);
      }
      await new Promise((r) => setTimeout(r, 25));
      activeDrafts--;
      return kind === 'review' ? reply(REVIEW) : reply({ body: BODY });
    },
  };
  const chapters = ['引言', '背景', '方法', '实验', '讨论'];
  const s = {
    goal: '制动研究', folder: dir, request: 'w1',
    paper: { format: 'markdown', sections: chapters.map((title) => ({ title, attempt: 0 })), index: 0, chapters },
  };
  await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  assert.equal(s.status, 'done');
  assert.equal(peakBeforeOff, 3, 'started 3 chapters concurrently');
  assert.equal(offSettled, true, 'remaining queued chapters ran after /swarm off');
  assert.equal(peakAfterOff, 1, 'remaining chapters ran 1 at a time after /swarm off');
});

test('waitingForTicket is preserved and saved when a sibling chapter throws concurrently', async () => {
  let hasWaitingTicket = false;
  let savedWaiting = false;
  const t = setup({ chapters: ['引言', '方法'], swarm: 2 });
  t.engine.manager = {
    context: () => '',
    waitingTickets: () => hasWaitingTicket,
    ticket: async () => { hasWaitingTicket = true; },
  };
  t.engine.save = (doc) => { if (doc.waitingForTicket) savedWaiting = true; };
  t.engine.runAI = async (_pid, _prompt, opts) => {
    const [iStr, kind] = opts.activity.step.split('-');
    const i = Number(iStr);
    await new Promise((r) => setTimeout(r, i === 0 ? 10 : 30));
    if (i === 0 && kind === 'draft') {
      return reply({ body: BODY, tickets: [{ kind: 'literature', text: '补文献' }] });
    }
    if (i === 1) throw new Error('兄弟章生成中断');
    return reply(REVIEW);
  };
  await assert.rejects(paperWork.advance(t.engine, t.s, new AbortController().signal), /兄弟章生成中断/);
  assert.equal(t.s.waitingForTicket, true, 'waitingForTicket must not be swallowed by sibling error');
  assert.equal(savedWaiting, true, 'waitingForTicket was persisted via engine.save');
});

test('Documents accepts pickChapterJob; chapterRound passes level/effort, records runInfo, and auto-escalates retried drafts', async () => {
  const { Documents } = require('../src/documents');
  const { swarmView } = require('../src/swarm-view');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-pick-'));
  const picker = () => null;
  const docs = new Documents({ dir: tmpDir, pickChapterJob: picker });
  assert.equal(docs.pickChapterJob, picker);

  // 1) Explicit pickChapterJob routing + runInfo + swarmView alignment
  const t = setup({ chapters: ['引言', '方法'], swarm: 2 });
  const pickCalls = [];
  const runOpts = [];
  let liveSnapshot = null;
  t.engine.pickChapterJob = (ctx) => {
    pickCalls.push(ctx);
    if (ctx.phase === 'draft' && ctx.section.title === '方法') {
      return { provider: 'claude', model: 'claude-opus-4-6', level: 'hard', effort: 'high', difficulty: '重', reason: '核心方法章', spreadFrom: 'codex' };
    }
    if (ctx.phase === 'draft') {
      return { provider: 'codex', model: 'gpt-6.2-sol', level: 'normal', effort: 'medium', difficulty: '常规', reason: '常规引言章' };
    }
    return { provider: ctx.exclude.includes('claude') ? 'antigravity' : 'claude', model: 'gemini-4-neon', level: 'hard', effort: 'high', difficulty: '重', reason: '独立核稿' };
  };
  const origRun = t.engine.runAI;
  t.engine.runAI = async (pid, prompt, opts) => {
    runOpts.push({ pid, step: opts.activity.step, level: opts.level, effort: opts.effort, model: opts.model });
    if (opts.activity.step === '1-draft' && !liveSnapshot) {
      liveSnapshot = structuredClone(t.s);
      liveSnapshot.status = 'running';
    }
    return origRun(pid, prompt, opts);
  };
  await require('./paper-export-fixture').deliver(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  const methodDraftOpt = runOpts.find((o) => o.step === '1-draft');
  assert.equal(methodDraftOpt.pid, 'claude');
  assert.equal(methodDraftOpt.level, 'hard');
  assert.equal(methodDraftOpt.effort, 'high');
  assert.equal(methodDraftOpt.model, 'claude-opus-4-6');
  assert.equal(liveSnapshot.paper.sections[1].runInfo.phase, 'draft');
  assert.equal(liveSnapshot.paper.sections[1].runInfo.spread, true);
  assert.equal(liveSnapshot.paper.sections[1].runInfo.difficulty, '重');
  const sv = swarmView({ template: 'writing', swarm: 2, document: liveSnapshot, running: true });
  const methodLane = sv.lanes[1];
  assert.equal(methodLane.provider, 'claude');
  assert.equal(methodLane.difficulty, '重');
  assert.equal(methodLane.effort, '高');
  assert.equal(methodLane.spread, true);
  assert.match(methodLane.reason, /核心方法章/);
  assert.ok(pickCalls.some((c) => c.phase === 'review' && c.exclude.includes('claude')));

  // 2) Auto-escalation on retried draft (attempt >= 2) even without pickChapterJob
  const retry = setup({ chapters: ['引言'], swarm: 1 });
  const retryOpts = [];
  let draftCount = 0;
  let reviewCount = 0;
  retry.engine.runAI = async (pid, _prompt, opts) => {
    const [, kind] = opts.activity.step.split('-');
    retryOpts.push({ kind, level: opts.level });
    if (kind === 'draft') {
      draftCount++;
      return reply({ body: draftCount === 1 ? BODY : '在仿真中固定起始速度后测量制动距离[[S1]]。' });
    }
    reviewCount++;
    if (reviewCount === 1) return reply({ pass: false, note: '请补充论证', sourceChecks: REVIEW.sourceChecks, expertChecks: [] });
    return reply(REVIEW);
  };
  await require('./paper-export-fixture').deliver(retry.engine, retry.s, new AbortController().signal);
  assert.equal(retry.s.status, 'done');
  const drafts = retryOpts.filter((o) => o.kind === 'draft');
  assert.equal(drafts.length, 2);
  assert.equal(drafts[0].level, undefined);
  assert.equal(drafts[1].level, 'hard', 'second draft auto-escalates to hard');
  assert.equal(retry.s.paper.sections[0].runInfo.escalated, true);
});

test('with real FloorOrders, chapters draft concurrently without being downgraded to runner/light', async () => {
  const { FloorOrders } = require('../src/floor-orders');
  const t = setup({ chapters: ['引言', '方法'], swarm: 2 });
  const floor = { id: 'f-writing', requests: ['w1'], orders: {} };
  const floors = { floorOf: (_folder, req) => (req === 'w1' ? floor : null), save() {} };
  const offices = {
    job: () => ({ provider: 'deepseek', model: 'deepseek-flash', level: 'light' }),
    draft: async () => ({
      text: '<<<OFFICE_ORDER_JSON\n{"steps":[{"action":"起草本章","result":"正文"}],"files":[]}\nOFFICE_ORDER_JSON>>>',
      job: { provider: 'claude', model: 'claude-opus-4-6' },
    }),
  };
  t.engine.manager = {
    context: () => '',
    orders: new FloorOrders({ floors, offices, changed() {} }),
  };
  t.engine.pickChapterJob = ({ section, phase, exclude }) => {
    if (phase === 'draft' && section.title === '方法') {
      return { provider: 'claude', model: 'claude-opus-4-6', level: 'hard', effort: 'high', difficulty: '重', reason: '核心方法章' };
    }
    if (phase === 'draft') {
      return { provider: 'codex', model: 'gpt-6.2-sol', level: 'normal', effort: 'medium', difficulty: '常规', reason: '常规引言章' };
    }
    return { provider: exclude.includes('claude') ? 'antigravity' : 'claude', model: 'gemini-4-neon', level: 'hard', effort: 'high', difficulty: '重', reason: '独立复核' };
  };
  let draftInFlight = 0, draftPeak = 0;
  const seenDrafts = [];
  t.engine.runAI = async (pid, _prompt, opts) => {
    const [iStr, kind] = opts.activity.step.split('-');
    if (kind === 'draft') {
      draftInFlight++;
      draftPeak = Math.max(draftPeak, draftInFlight);
      seenDrafts.push({ i: Number(iStr), pid, model: opts.model, level: opts.level, effort: opts.effort });
    }
    await new Promise((r) => setTimeout(r, 30));
    if (kind === 'draft') draftInFlight--;
    return kind === 'review' ? reply(REVIEW) : reply({ body: BODY });
  };
  await require('./paper-export-fixture').deliver(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  assert.equal(draftPeak, 2, 'real FloorOrders allows concurrent per-chapter drafting');
  assert.equal(seenDrafts.some((d) => d.pid === 'deepseek' || d.level === 'light'), false, 'never downgraded to runner/light');
  const intro = seenDrafts.find((d) => d.i === 0);
  const method = seenDrafts.find((d) => d.i === 1);
  assert.deepEqual({ pid: intro.pid, model: intro.model, level: intro.level, effort: intro.effort }, { pid: 'codex', model: 'gpt-6.2-sol', level: 'normal', effort: 'medium' });
  assert.deepEqual({ pid: method.pid, model: method.model, level: method.level, effort: method.effort }, { pid: 'claude', model: 'claude-opus-4-6', level: 'hard', effort: 'high' });
});


test('review scopes originals to body, captions and argument, and checks repeats separately', async t => {
  const { s, engine } = setup({ chapters: ['引言'], swarm: null });
  t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
  const original = await engine.paperEvidence();
  const caption = '控制道路坡度后测量制动距离。';
  const basis = '这项工作只针对受控仿真中的制动距离。';
  const unused = '没有引用的第三篇全文不应出现在复核提示中。';
  engine.paperEvidence = async () => ({ ...original, sources: ['论文A', '论文B', '论文C', '论文D'],
    texts: { ...original.texts, S2: caption, S3: unused, S4: basis } });
  const prompts = [];
  engine.runAI = async (pid, prompt, options) => {
    prompts.push(prompt);
    if (options.stage === 'draft') return reply({ body: BODY + BODY, captions: [caption.slice(0, -1) + '[[S2]]。'],
      argument: { claim: '固定起始速度', reason: '受控仿真', warrant: '控制变量', qualification: '限定条件', sources: ['S4'] } });
    const first = REVIEW.sourceChecks[0];
    return reply({ ...REVIEW, sourceChecks: prompts.length === 2 ? [first] : [first, first, { id: 'S2', supported: true, evidence: caption }] });
  };
  await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  assert.equal(prompts.length, 3);
  assert.ok(prompts[0].includes(unused));
  for (const prompt of prompts.slice(1)) {
    assert.ok(prompt.includes(original.texts.S1) && prompt.includes(caption) && prompt.includes(basis));
    assert.ok(prompt.includes('S3 论文C') && !prompt.includes(unused));
  }
  assert.match(prompts[2], /全部 3 处引用/);
  assert.equal(s.paper.sections[0].attempt, 1);
  assert.equal(s.paper.sections[0].sourceChecks.length, 3);
  assert.equal(s.status, 'done');
});

test('repeated missing checks pause with the draft intact, then a valid review resumes without a rewrite', async t => {
  const { s, engine } = setup({ chapters: ['引言'], swarm: null });
  t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
  const grades = [];
  engine.manager.grade = (...args) => grades.push(args.at(-1));
  engine.runAI = async (pid, prompt, options) => {
    if (options.stage === 'draft') return reply({ body: BODY });
    return reply(prompt.includes('上一轮复核漏交') ? { pass: true, note: '通过' }
      : { ...REVIEW, sourceChecks: [{ id: 'S1', supported: true, evidence: ' ' }] });
  };
  const advance = () => require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  await assert.rejects(advance(), /两次复核均漏交/);
  const c = s.paper.sections[0];
  assert.deepEqual(c.aiCalls.map(call => call.step), ['draft', 'review', 'review']);
  assert.equal(c.body, BODY);
  assert.ok(!c.reviewer && !c.proofIdentity && !c.graded);
  assert.deepEqual(grades, []);
  engine.runAI = async () => reply(REVIEW);
  await advance();
  assert.equal(c.attempt, 1);
  assert.deepEqual(grades, ['success']);
  assert.equal(s.status, 'done');
});

test('reviewer rejection and expert objections still reject a draft even with missing source checks', async t => {
  for (const expert of [false, true]) {
    const { s, engine } = setup({ chapters: ['引言'], swarm: null });
    t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
    const grades = [];
    engine.manager.grade = (...args) => grades.push(args.at(-1));
    if (expert) engine.manager.inspect = () => ({ problems: ['结论需要重写'], advice: [] });
    engine.runAI = async (pid, prompt, options) => reply(options.stage === 'draft'
      ? { body: BODY } : { pass: expert, note: '材料不足', sourceChecks: [] });
    await assert.rejects(paperWork.advance(engine, s, new AbortController().signal));
    const c = s.paper.sections[0];
    assert.deepEqual(grades, ['failure']);
    assert.ok(c.rejectedBodies.length);
    assert.deepEqual(c.aiCalls.slice(0, 3).map(call => call.step), ['draft', 'review', 'draft']);
  }
});

test('a fabricated quotation never earns success, nor can an override review its own work', async t => {
  for (const override of [false, true]) {
    const { s, engine } = setup({ chapters: ['引言'], swarm: null });
    t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
    const grades = [];
    engine.manager.grade = (...args) => grades.push(args.at(-1));
    engine.runAI = async (pid, prompt, options) => {
      if (options.stage === 'draft') return reply({ body: BODY });
      if (override) return { ...reply(REVIEW), actualProvider: 'a' };
      return reply({ ...REVIEW, sourceChecks: [{ ...REVIEW.sourceChecks[0], evidence: '原始资料没有出现过这段引文。' }] });
    };
    await assert.rejects(paperWork.advance(engine, s, new AbortController().signal),
      override ? /实际复核者参与了起草/ : /原文未能证实/);
    assert.deepEqual(grades, []);
    assert.ok(!s.paper.sections[0].reviewer);
    assert.notEqual(s.status, 'done');
  }
});

test('live budget pressure serializes dispatch without altering chapter quality checks or the stored width', async t => {
  const { guardedSwarm } = require('../src/swarm-router');
  const job = setup({ chapters: ['引言', '实验', '讨论'], swarm: 3 });
  t.after(() => fs.rmSync(job.s.folder, { recursive: true, force: true }));
  job.engine.swarmFor = guardedSwarm(job.engine.swarmFor, () => ({ available: ['deepseek', 'claude'], budgetRatio: 0.93 }));
  await require('./paper-export-fixture').deliver(job.engine, job.s, new AbortController().signal);
  assert.equal(job.most(), 1);
  assert.equal(job.engine.swarmFor('w1'), 3);
  assert.ok(job.s.paper.sections.every(c => c.author !== c.reviewer && c.proofIdentity));
});

test('a parallel writer sees only accepted sibling snapshots, with long references isolated from the next agent', { timeout: 5000 }, async t => {
  const { s, engine } = setup({ chapters: ['引言', '方法', '实验', '结论'], swarm: 2 });
  t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const observations = {};
  engine.runAI = async (provider, prompt, opts) => {
    const step = opts.activity.step;
    if (step.endsWith('split')) return { output: '' };
    if (step === '0-review') { started.resolve(); await release.promise; }
    if (step === '1-review') await started.promise;
    if (step.endsWith('-review')) return reply({ ...REVIEW, sourceChecks: Array(step === '1-review' ? 45 : 1).fill(REVIEW.sourceChecks[0]) });
    if (step === '2-draft') {
      observations.draft = prompt;
      observations.stage = opts.stageContext;
      release.resolve();
    }
    if (step === '3-draft') observations.summary = prompt;
    return reply({ body: step === '1-draft' ? BODY.repeat(45) : BODY });
  };
  await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  assert.equal(s.status, 'done');
  assert.doesNotMatch(observations.draft, /【方法】|【引言】/);
  const first = fs.mkdtempSync(path.join(s.folder, 'first-'));
  const second = fs.mkdtempSync(path.join(s.folder, 'second-'));
  const target = path.join(first, 'verified-chapters.md');
  assert.match(observations.stage(first, 'codex'), /verified-chapters\.md/);
  const snapshot = fs.readFileSync(target, 'utf8');
  assert.match(snapshot, /【方法】/);
  assert.doesNotMatch(snapshot, /【引言】/);
  assert.throws(() => observations.stage(first, 'claude'), { code: 'EEXIST' });
  assert.equal(observations.stage(second, 'openai-compat'), snapshot);
  assert.deepEqual(fs.readdirSync(second), []);
  assert.match(observations.summary, /【引言】.*\n【方法】/);
});

test('parallel planning reserves idle models before preparation and releases leases even on draft failure', async t => {
  const { SwarmRouter } = require('../src/swarm-router');
  const router = new SwarmRouter();
  const { s, engine } = setup({ chapters: ['引言', '方法'], swarm: 2, draft: i => i === 1 ? 45 : BODY });
  t.after(() => fs.rmSync(s.folder, { recursive: true, force: true }));
  const picks = [];
  engine.who = () => ({ maker: 'claude', checker: 'codex' });
  engine.pickChapterJob = ({ phase, defaultJob, exclude, lease }) => {
    const picked = router.pick({ lease, available: ['claude', 'codex'], preferred: defaultJob.provider, exclude, spread: true, level: 'hard' });
    if (phase === 'draft') picks.push(picked.provider);
    return picked;
  };
  await assert.rejects(paperWork.advance(engine, s, new AbortController().signal), /三稿未通过/);
  assert.deepEqual(picks.slice(0, 2), ['claude', 'codex']);
  assert.equal(router.assigned.size, 0);
});
