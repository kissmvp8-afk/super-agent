'use strict';
// 多候选题（topic-candidates.js）：拆 3 个研究问题、各查几篇摘要、按选题价值四项打分排好。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tc = require('../src/topic-candidates');
const fp = require('../src/field-papers');

const marked = (tag, data) => '<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>';
const dims = (score, ref = '[1]') => ({
  novelty: { score, reason: 'n', nearest: [{ ref, diff: '对象不同' }] },
  significance: { score, reason: 's', refs: [ref] }, feasibility: { score, reason: 'f', refs: [ref] }, scoop: { score, reason: 'c', refs: [ref] },
});

test('candidates are distinct questions with public queries; fewer than two is an error', () => {
  const rows = tc.parseCandidates(marked('CANDIDATES_JSON', { candidates: [
    { question: '湿地面上轮足机器人的制动距离', why: '安全', queries: ['wheel-legged braking wet', '/home/me/notes'] },
    { question: '湿地面上轮足机器人的制动距离', why: '重复', queries: ['dup'] },
    { question: '用强化学习学习制动策略', why: '新方法', queries: ['RL braking policy legged'] },
    { question: '没有检索式', queries: [] },
    { question: '第四个', queries: ['x'] },
  ] }));
  assert.deepEqual(rows.map(r => r.question), ['湿地面上轮足机器人的制动距离', '用强化学习学习制动策略', '第四个']);
  assert.deepEqual(rows[0].queries, ['wheel-legged braking wet']);
  assert.throws(() => tc.parseCandidates(marked('CANDIDATES_JSON', { candidates: [{ question: 'only', queries: ['q'] }] })), /不到两个/);
  assert.throws(() => tc.parseCandidates('none'), /没有交回候选题/);
  assert.match(tc.candidatesPrompt('缩短刹车距离'), /3 个具体[\s\S]*缩短刹车距离[\s\S]*CANDIDATES_JSON/);
});

test('scores only count each candidate\'s own papers, and the ranking puts passing, higher totals first', () => {
  const rows = [
    { question: 'A', why: '', queries: ['a'], papers: [{ title: 'Pa', year: 2025, link: 'https://example.org/a', abstract: 'about A' }] },
    { question: 'B', why: '', queries: ['b'], papers: [{ title: 'Pb1', link: 'https://example.org/b1', abstract: 'b1' }, { title: 'Pb2', link: 'https://example.org/b2', abstract: 'b2' }] },
    { question: 'C', why: '', queries: ['c'], papers: [] },
  ];
  const prompt = tc.scorePrompt('目标', rows);
  assert.match(prompt, /候选 1：A[\s\S]*\[1\] Pa（2025）[\s\S]*候选 2：B[\s\S]*\[2\] Pb2[\s\S]*候选 3：C[\s\S]*没查到论文/);
  const scored = tc.parseScores(marked('CANDIDATE_SCORES_JSON', [
    { n: 1, value: dims(5, '[2]'), summary: '引用了别人的论文' },
    { n: 2, value: dims(4, '[2]'), summary: 'B 稳' },
    { n: 3, value: dims(2), summary: 'C 没资料' },
  ]), rows);
  assert.equal(scored[0].value.novelty.score, 3, 'A has only one paper, so [2] is not its source');
  assert.equal(scored[0].value.novelty.unsupported, true);
  assert.equal(scored[0].pass, false);
  assert.equal(scored[1].pass, true);
  assert.equal(scored[1].total, 16);
  assert.equal(scored[2].pass, false);
  const view = tc.view(scored);
  assert.deepEqual(view.map(v => v.question), ['B', 'A', 'C']);
  assert.deepEqual(view[0].scores, { novelty: 4, significance: 4, feasibility: 4, scoop: 4 });
  assert.deepEqual(view[0].nearest, [{ title: 'Pb2', link: 'https://example.org/b2', diff: '对象不同' }]);
  assert.ok(view[1].reasons.length);
  assert.throws(() => tc.parseScores('nothing', rows), /没有交回打分/);
});

test('floors:topic candidates asks the lead, searches each question and returns the ranked list', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-candidates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'p'); fs.mkdirSync(folder);
  const searched = [];
  t.mock.method(fp, 'find', async args => {
    searched.push({ queries: args.queries, indexes: Object.keys(args.indexes) });
    return { papers: [{ title: 'Paper for ' + args.queries[0], year: 2025, link: 'https://example.org/' + searched.length, abstract: 'abstract ' + args.queries[0] }] };
  });
  const handlers = {}, prompts = [];
  const { register } = require('../src/floor-actions');
  register({
    handle: (id, fn) => { handlers[id] = fn; }, dataDir: root, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    settings: { notesVault: () => null, roles: { research: { provider: 'codex' } }, critics: [] }, secretOf: () => null,
    agents: () => [{ id: 'codex' }, { id: 'claude' }], critic: p => p === 'codex' ? 'claude' : 'codex', send() {}, notify() {}, planRequest() {},
    expertServices: { offline: () => false }, fetcher: async () => ({ ok: false }),
    runAI: async (provider, prompt) => {
      prompts.push(prompt.match(/<<<([A-Z_]+)/)?.[1]);
      if (prompt.includes('CANDIDATES_JSON')) return { output: marked('CANDIDATES_JSON', { candidates: [
        { question: '问题一', why: 'w1', queries: ['q one'] }, { question: '问题二', why: 'w2', queries: ['q two'] }, { question: '问题三', why: 'w3', queries: ['q three'] }] }) };
      if (prompt.includes('CANDIDATE_SCORES_JSON')) return { output: marked('CANDIDATE_SCORES_JSON', [
        { n: 1, value: dims(3), summary: 's1' }, { n: 2, value: dims(5), summary: 's2' }, { n: 3, value: dims(1), summary: 's3' }]) };
      throw Error('unexpected ' + prompt.slice(0, 60));
    },
  });
  const out = await handlers['floors:topic']('candidates', { goal: '缩短轮足机器人的刹车距离' });
  assert.deepEqual(prompts, ['CANDIDATES_JSON', 'CANDIDATE_SCORES_JSON']);
  assert.deepEqual(searched.map(s => s.queries[0]), ['q one', 'q two', 'q three']);
  assert.ok(searched.every(s => s.indexes.every(id => ['openalex', 'semanticscholar', 'arxiv'].includes(id))));
  assert.equal(out.goal, '缩短轮足机器人的刹车距离');
  assert.deepEqual(out.candidates.map(c => c.question), ['问题二', '问题一', '问题三']);
  assert.equal(out.candidates[0].total, 20);
  assert.equal(out.candidates[0].papers[0].title, 'Paper for q two');
  assert.equal(out.candidates[0].papers[0].abstract, undefined, 'abstracts stay in the main process');
});

test('candidates need a connected AI and are refused offline', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-candidates-off-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = {};
  let offline = true, agents = [{ id: 'codex' }];
  require('../src/floor-actions').register({
    handle: (id, fn) => { handlers[id] = fn; }, dataDir: root, projectInfo: () => ({ folder: root }), backend: () => ({ request: async () => [] }),
    settings: { notesVault: () => null, roles: {} }, secretOf: () => null, agents: () => agents, critic: () => null, send() {}, notify() {}, planRequest() {},
    expertServices: { offline: () => offline }, runAI: async () => { throw Error('no'); },
  });
  await assert.rejects(handlers['floors:topic']('candidates', { goal: '目标' }), /离线模式/);
  offline = false; agents = [];
  await assert.rejects(handlers['floors:topic']('candidates', { goal: '目标' }), /先连接一位 AI/);
});
