'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const pmr = require('../src/paper-mock-review');
const followup = require('../src/paper-followup');
const rebuttal = require('../src/paper-rebuttal');
const { getVenue } = require('../src/research-mock-review');
const panel = require('../src/paper-review-panel');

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
function seatAnswer(seat, comments = []) {
  return '<<<SEAT_REVIEW_JSON\n' + JSON.stringify({ seat, recommendation: comments.length ? 'major' : 'accept', comments, summary: '这个方向看过了。' }) + '\nSEAT_REVIEW_JSON>>>';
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
  // no venue anywhere: the plan review's default (Scientific Reports), not the first venue on the list (2026-12-12 实测)
  const mock = require('../src/research-mock-review');
  assert.equal(pmr.venueFor({ paper: { format: 'plain' } }), mock.DEFAULT_VENUE);
  assert.equal(mock.DEFAULT_VENUE, 'scientific-reports');
  // the plan's venue is the one its review used when the roadmap names none
  assert.equal(mock.planVenue({ roadmap: {}, mockReviews: [{ venueId: 'scientific-reports' }] }), 'scientific-reports');
  assert.equal(mock.planVenue({ roadmap: { venue: 'cvpr' }, mockReviews: [{ venueId: 'neurips' }] }), 'cvpr');
  assert.equal(mock.planVenue({ roadmap: {}, designAudit: { mockReview: { venueId: 'iclr-2026' } } }), 'iclr-2026');
  assert.equal(mock.planVenue({ roadmap: {} }), null);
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

test('a seat reads the whole text for its own direction; the editor gets every seat, the rubric and the decision to make', () => {
  const s = doc();
  const { seats, editor } = panel.compose([]);
  const methods = seats.find((x) => x.id === 'methods');
  const prompt = pmr.seatPrompt(s, 'nature-flagship', methods, { brief: panel.brief(methods), notes: '研究笔记：竞争解释' });
  assert.match(prompt, /SEAT_REVIEW_JSON/);
  assert.doesNotMatch(prompt, /PAPER_REVIEW_JSON/, 'a seat is not answered as the editor');
  assert.match(prompt, /统计与方法学审稿人/);
  assert.match(prompt, /效应量与不确定度/, 'the built-in brief stands in when the project has no reviewing expert');
  assert.match(prompt, /第 3 轮 acc 为 0\.91/);
  assert.doesNotMatch(prompt, /\{\{F1\}\}/);
  assert.match(prompt, /## 3\. 实验结果/);
  assert.match(prompt, /研究笔记：竞争解释/);
  assert.doesNotMatch(prompt, /tickets:\[|expertCandidate/, 'no instructions meant for the working AI');
  const seat = pmr.parseSeat(seatAnswer('methods', COMMENTS), 'nature-flagship', methods);
  assert.equal(seat.comments.length, 3);
  assert.equal(seat.recommendation, 'major');
  const ed = pmr.editorPrompt(s, 'nature-flagship', [seat], { guide: panel.editorGuide(editor, [{ name: '修改建议分级', text: '大修的判据' }]) });
  assert.match(ed, /责任编辑/);
  assert.match(ed, /PAPER_REVIEW_JSON/);
  assert.doesNotMatch(ed, /SEAT_REVIEW_JSON/);
  assert.match(ed, /"venueId":"nature-flagship"/);
  assert.match(ed, /请在第二个数据集上补一组对照实验/);
  assert.match(ed, /大修的判据/);
});

test('the panel: the research floor\'s experts sit too, all their knowledge goes in, named reviewers take their seats', () => {
  const { SEEDS } = require('../src/experts');
  const stats = SEEDS.find((p) => p.id === 'research-design-stats');
  const reviewer = { id: 'r-x', name: '论文审稿师', checks: [{ level: 'advice', text: '核对作者资格、利益冲突和 AI 使用声明' }],
    knowledge: [{ text: '统计审查用《统计审查总纲》核对效应量；成稿用《审稿意见四段式》' }] };
  const editor = { id: 'r-e', name: '责任编辑', checks: [{ level: 'advice', text: '分歧逐条裁决' }], knowledge: [] };
  const repro = { id: 'r-r', name: '可复现性审稿人', checks: [{ level: 'advice', text: '看能不能一键复跑' }], knowledge: [] };
  const { seats, editor: ed } = panel.compose([stats, reviewer, editor, repro], '一般的实验论文');
  const by = Object.fromEntries(seats.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(by), ['methods', 'domain', 'reproducibility', 'ethics', 'writing']);
  assert.equal(stats.knowledge.length > 6, true);
  for (const k of stats.knowledge) assert.ok(by.methods.lines.some((l) => l.includes(k.text)), 'every knowledge item, not six');
  assert.ok(by.methods.modules.includes('统计审查总纲'), 'a module named by an expert line is read');
  assert.ok(by.ethics.lines.some((l) => l.includes('利益冲突')));
  assert.ok(by.reproducibility.lines.some((l) => l.includes('一键复跑')));
  assert.ok(ed.lines.some((l) => l.includes('分歧逐条裁决')));
  assert.ok(!seats.some((x) => x.lines.some((l) => l.includes('分歧逐条裁决'))));
  assert.ok(panel.compose([], '本文用双重差分估计政策效果').seats.some((x) => x.id === 'causal'), 'the causal seat sits for causal claims');
  // the statistics seat reads the public modules for what the paper does first (2026-12-11: UCI heart data, logistic regression,
  // six rows with missing values), at most two of them, and the seat carries no regexes
  const heart = panel.compose([], '对缺失值做中位数插补后，用逻辑回归和随机森林预测冠心病').seats.find((x) => x.id === 'methods');
  assert.deepEqual(heart.modules.slice(0, 3), ['缺失数据与敏感性分析审查：机制、多重插补与敏感性核查',
    '模型选择与诊断审查：混合效应、GLM 与残差诊断核查', '统计审查总纲：ASA p 值六原则与效应量、区间、多重比较核查']);
  assert.equal(heart.topical, undefined);
  assert.equal(by.methods.modules[0], '统计审查总纲：ASA p 值六原则与效应量、区间、多重比较核查', 'a paper naming none reads the general ones');
  // module titles resolve by full or short name, and their text is read SKILL.md first, within budget
  const entries = [{ id: 'm-1', name: '统计审查总纲：ASA p 值六原则' }, { id: 'm-2', name: '其他' }];
  assert.deepEqual(panel.resolve(['统计审查总纲', '不存在'], entries).map((e) => e.id), ['m-1']);
  const pkg = { files: { 'references/a.md': Buffer.from('附表').toString('base64'), 'SKILL.md': Buffer.from('# 正文').toString('base64'),
    'x.py': Buffer.from('code').toString('base64') } };
  assert.equal(panel.moduleText(pkg), '# 正文\n\n附表');
  assert.equal(panel.within([{ name: 'a', text: 'x'.repeat(900) }, { name: 'b', text: 'y'.repeat(900) }], 1300).map((m) => m.text.length).join(), '900,401');
});

test('with no editor answer the seats are merged by severity, duplicates once, and no score is made up', () => {
  const s = doc();
  const seats = [
    { seat: 'methods', comments: [{ kind: 'experiment', section: '实验结果', comment: '请补一组对照实验。', severity: 'high' }] },
    { seat: 'writing', comments: [{ kind: 'writing', section: '引言', comment: '引言边界不清。', severity: 'low' },
      { kind: 'experiment', section: '实验结果', comment: '请补一组对照实验', severity: 'medium' }] },
  ];
  const merged = pmr.mergeSeats(seats, s.paper.sections);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].from, ['methods', 'writing']);
  assert.equal(merged[0].section, 2);
  assert.equal(pmr.reviewText({ overallScore: null, comments: merged }).split('\n')[0], 'Reviewer 1');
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

function building(t, { agents = ['claude', 'codex'], reply, seat = () => seatAnswer('x'), catalog = null }) {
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
      const name = options.activity?.name || '';
      calls.push({ id, prompt, step: options.activity?.step, name });
      if (options.activity?.step === 'paper-review') return /责任编辑$/.test(name) ? reply(prompt, id) : seat(prompt, id, name);
      throw Error('this test runs only the paper review');
    },
    send() {}, notify() {}, openArtifact: async () => {},
    settings: { roles: {}, projects: [], notesVault: () => null },
    expertServices: catalog ? { catalog: () => catalog } : {},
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
  const { app, calls, call, folder } = building(t, { reply: () => answer('nature-flagship', [{ ...COMMENTS[2], from: ['writing', 'nobody'] }]) });
  await call('paper-mock-review');
  const reviews = calls.filter((c) => c.step === 'paper-review');
  assert.equal(reviews.length, 6, 'five seats and the editor, nothing more');
  assert.deepEqual(reviews.map((c) => c.name.split(' · ')[1]), ['统计与方法学审稿人', '领域审稿人', '可复现性审稿人', '伦理与合规审稿人', '学术语言与写作审稿人', '责任编辑']);
  assert.ok(reviews.every((c) => c.id === 'codex'), 'no reviewer is the chapters\' author');
  const s = app.documents.get('ms');
  assert.equal(s.paper.mockReview.status, 'completed');
  assert.equal(s.paper.mockReview.by, 'codex');
  assert.equal(s.paper.mockReview.editor, 'codex');
  assert.equal(s.paper.mockReview.panel.length, 5);
  assert.deepEqual(s.paper.mockReview.comments[0].from, ['writing']);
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

test('真实楼层：审稿人分到不同家的 AI；某位失败换一家再审，责任编辑答不上时合并各位意见、不编总分', async (t) => {
  const failedOnce = new Set();
  const { app, calls, call } = building(t, {
    agents: ['claude', 'codex', 'deepseek'],
    seat: (prompt, id, name) => {
      if (/可复现性/.test(name) && !failedOnce.has(name)) { failedOnce.add(name); throw Error('超时'); }
      return /统计与方法学/.test(name) ? seatAnswer('methods', [COMMENTS[0]]) : seatAnswer('x', /写作/.test(name) ? [COMMENTS[2]] : []);
    },
    reply: () => '不是 JSON',
  });
  await call('paper-mock-review');
  const reviews = calls.filter((c) => c.step === 'paper-review');
  const seats = reviews.filter((c) => !/责任编辑$/.test(c.name));
  assert.deepEqual([...new Set(seats.map((c) => c.id))].sort(), ['codex', 'deepseek'], 'the directions are spread over the AIs');
  assert.equal(seats.filter((c) => /可复现性/.test(c.name)).length, 2, 'a failed seat is tried once more');
  const repro = seats.filter((c) => /可复现性/.test(c.name));
  assert.notEqual(repro[0].id, repro[1].id, 'on another AI');
  assert.equal(reviews.filter((c) => /责任编辑$/.test(c.name)).length, 2, 'a second editor, then no more');
  assert.equal(reviews.length, 5 + 1 + 2);
  const m = app.documents.get('ms').paper.mockReview;
  assert.equal(m.status, 'completed');
  assert.equal(m.editor, null);
  assert.equal(m.overallScore, null);
  assert.equal(m.comments.length, 2);
  assert.equal(m.comments[0].severity, 'high');
  assert.equal(m.panel.length, 5);
  await settle(app);
});

test('真实楼层：审稿时读入公共库模块原文；研究层的统计专家也在席', async (t) => {
  const skill = '# 统计审查总纲\n模块原文：先查效应量再看 p 值';
  const catalog = {
    refresh: async () => ({ refreshed: false }),
    list: () => [{ id: 'm-aaaaaaaaaaaaaaaa', name: panel.SEATS[0].modules[0] }],
    get: async () => ({ files: { 'SKILL.md': Buffer.from(skill).toString('base64') } }),
  };
  const { calls, call } = building(t, { catalog, reply: () => answer('nature-flagship', []) });
  await call('paper-mock-review');
  const methods = calls.find((c) => /统计与方法学/.test(c.name));
  assert.match(methods.prompt, /模块原文：先查效应量再看 p 值/);
  assert.match(methods.prompt, /科研设计与统计方法学/, 'the research floor\'s expert reviews too');
  assert.doesNotMatch(calls.find((c) => /伦理/.test(c.name)).prompt, /模块原文/, 'each seat reads its own modules');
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

test('only general reviewers come in on the review words; a field reviewer must match the paper', () => {
  const { generalReviewer } = require('../src/paper-review-panel');
  for (const name of ['统计与方法学审稿人', '责任编辑', '论文审稿师', '领域审稿人']) assert.equal(generalReviewer(name), true, name);
  for (const name of ['医学审稿人', '临床与生物医学研究专家', '']) assert.equal(generalReviewer(name), false, name);
});

test('改完再审：有严重意见才再审，最多两次；还有就列给用户，用户选改才再动', async (t) => {
  const high = { kind: 'writing', section: '引言', comment: '引言的主张没有证据支持，请收窄。', severity: 'high' };
  const { app, calls, call, folder } = building(t, { reply: () => answer('nature-flagship', [high]) });
  const redeliver = async (body) => {
    await app.documents.stop?.('ms'); await settle(app);
    const s = app.documents.get('ms');
    Object.assign(s, { status: 'done' });
    for (const c of s.paper.sections) if (!c.body || c.title === '引言') Object.assign(c, { body, reviewer: 'codex', author: 'claude', feedback: '' });
    for (const q of s.paper.rebuttal.items) if (q.autoReply) q.autoReply.status = 'drafted';
    s.paper.index = 3; s.paper.bundle = { revision: body };
    app.documents.save(s);
    return s;
  };
  await call('paper-mock-review');
  assert.equal(app.documents.get('ms').paper.mockRounds.length, 1);
  for (const n of [1, 2]) {
    const s = await redeliver('第 ' + n + ' 次改写后的引言。');
    assert.equal(pmr.due(s), null, '第 ' + n + ' 次再审该开始了');
    assert.equal(pmr.due(s, { waiting: true }), 'revising', '补实验的单子没回来就先等');
    app.followPapers?.(folder);
    await call('paper-mock-review');
    if (n === 1) assert.notEqual(app.documents.get('ms').status, 'done', '同一句意见没改好，还要再退回去改');
  }
  const again = calls.filter((c) => c.step === 'paper-review' && /修改以后的再审/.test(c.prompt));
  assert.equal(again.length, 12, '两次再审，每次五位审稿人加责任编辑');
  const s = app.documents.get('ms');
  assert.equal(s.paper.mockRounds.length, 3);
  assert.equal(s.paper.mockLeft?.count ?? s.paper.mockLeft?.comments?.length, 1);
  assert.equal(s.status, 'done', '到顶以后不自己改');
  assert.notEqual(pmr.due(s), null, '不会有第三次再审');
  await call('paper-left', { revise: true });
  assert.equal(app.documents.get('ms').paper.mockLeft, undefined);
  assert.notEqual(app.documents.get('ms').status, 'done', '用户选了改，退回那一章');
  await assert.rejects(call('paper-left', { revise: false }), /已经处理过/);
  await app.documents.stop?.('ms'); await settle(app);
});
