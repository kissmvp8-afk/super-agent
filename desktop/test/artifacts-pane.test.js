'use strict';
// 成果与执行面板（renderer/artifacts-pane.js，UI-3）：分段进度、步骤和日志、focusTarget 定位、实验曲线与文稿抽检。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDom } = require('./fake-dom');
const { T, floors } = require('./pane-floors');
const pane = require('../src/renderer/artifacts-pane');
const { task } = require('../src/renderer/collaboration');

const items = Object.fromEntries(floors().map(f => [f.rooms[0].id, task(f, f.rooms[0])]));
const tick = () => new Promise(r => setTimeout(r, 0));
const WORK = { github: { pr: { number: 7, branch: 'super-agent/r1' } }, counterexamples: { 0: { found: [{ id: 'x1', words: '空密码也能登录' }] } }, modules: [
  { index: 0, name: '登录', commit: 'e07b5d2aa', parts: [{ name: '登录页', what: '表单', file: 'login.js', start: 1, end: 12 }],
    steps: [{ step_no: 1, kind: 'write', round: 1, provider: 'claude', model: 'opus', started_at: T / 1000, outcome: 'ok', summary: '加了表单' }] }, { index: 1, name: '导出', steps: [] }] };
const RESEARCH = { best: 1, rounds: [{ n: 0, verdict: 'x', data: { metrics: { d: .8 } } }, { n: 1, verdict: 'x', data: { metrics: { d: .48 } } }], roadmap: { thresholds: [{ key: 'd', label: '刹车距离', unit: '米' }] }, exploration: { words: '第 1 轮起得慢，但后程更好', version: 'v1' } };
const DOC = { status: 'waiting', paper: { index: 1, bundle: { pdf: 'a.pdf', files: ['main.tex'] }, finalEval: { identity: 'i', pending: 's1', rows: [{ id: 's1', index: 1, verdict: 'supported', text: '刹车距离降到 0.48 米', where: ['第 6 页'], excerpts: ['原文一句'] }] },
  sections: [{ title: '方法', body: '讲方法', author: 'claude', reviewer: 'codex' }, { title: '实验', body: '讲实验', author: 'claude' }] } };

function mounted(callbacks = {}) {
  const env = createDom(), host = env.document.createElement('div'), calls = [];
  env.document.body.append(host);
  for (const f of ['tool-words.js', 'renderer/step-flow.js', 'renderer/collaboration.js', 'renderer/artifacts-pane.js']) env.run(f);
  env.window.TrialSteps = { counterexample: x => '反例 ' + x.id };
  env.window.ResearchCharts = { panel: (_t, rounds) => { const n = env.document.createElement('div'); n.className = 'rc-fake'; n.textContent = rounds.length + ' 轮曲线'; return n; } };
  const say = name => (...a) => { calls.push([name, ...a]); };
  const view = env.window.ArtifactsPane.mount(host, { nameOf: id => ({ claude: 'Claude', codex: 'Codex' })[id], notify: say('notify'),
    load: async kind => ({ work: WORK, flow: { words: '一次通过', canExport: true }, research: RESEARCH, document: DOC, story: null })[kind],
    onOpen: say('open'), openCode: say('code'), revoke: say('revoke'), preview: say('preview'), exportFlow: say('flow'), explore: say('explore'), document: say('document'), ...callbacks });
  view.update({ floors: floors(), prs: {} });
  return { env, host, view, calls, row: key => host.querySelectorAll('[data-key]').find(n => n.dataset.key === key), button: word => host.querySelectorAll('button').find(b => b.textContent === word) };
}

test('which view a task opens on, and which others it has', () => {
  assert.deepEqual(pane.viewsOf(items.r1), { list: ['run', 'replay'], first: 'run' });
  assert.deepEqual(pane.viewsOf(items.e1), { list: ['run', 'lab', 'replay'], first: 'lab' });
  assert.deepEqual(pane.viewsOf(items.p1).list, ['run', 'doc']);
});

test('the bar has a segment a step, in its own state', async () => {
  assert.deepEqual(pane.segments(items.r1).map(s => s.state), ['done', 'done', 'doing', 'todo']);
  const { host, view } = mounted();
  view.focusTarget({ request: 'r1' });
  await tick();
  assert.deepEqual(host.querySelectorAll('.ap-bar i').map(i => i.className), ['s-done', 's-done', 's-doing', 's-todo']);
  assert.equal(host.querySelector('.ap-bar').getAttribute('aria-label'), '已完成 2 / 4 步');
  assert.equal(host.querySelector('.ap-pill').textContent, '进行中');
  assert.match(host.querySelector('.ap-meta').textContent, /Codex · sol.*super-agent\/r1.*PR #7.*e07b5d2/);
});

test('a time is said in seconds, minutes or hours', () => {
  assert.equal(pane.span(31200), '31 秒');
  assert.equal(pane.span(125000), '2 分 05 秒');
  assert.equal(pane.span(3900000), '1 小时 05 分');
  assert.equal(pane.elapsedOf(items.r1, T), '1 分 00 秒');
});

test('task metadata, step captions and both log sources show effort only when recorded', async () => {
  const list = floors(), floor = list[0], data = floor.rooms[0].collaboration, step = floor.steps.steps[2];
  data.calls[0].effort = 'high';
  step.run = { ai: 'Codex', model: 'gpt-6.3-astra', effort: 'high' };
  step.live = { action: '跑命令' };
  data.stream = [
    { at: T, lane: 'module:1', title: '应用改动', actor: { provider: 'codex', model: 'gpt-6.3-astra', effort: 'xhigh' } },
    { at: T + 100, lane: 'module:1', title: '旧记录', actor: { provider: 'codex', model: 'gemini-4-neon-high' } },
  ];
  const work = structuredClone(WORK);
  work.modules[0].steps[0].effort = 'max';
  const { host, view, row } = mounted({ load: async kind => kind === 'work' ? work : null });
  view.update({ floors: list });
  view.focusTarget({ request: 'r1' });
  await tick();
  assert.equal(host.querySelector('.ap-who').textContent, 'Codex · sol · 强度高');
  assert.equal(row('module:1').querySelector('.ap-said').textContent, '跑命令 · 强度高');
  assert.equal(row('module:0').querySelector('.ap-effort'), null);
  row('module:0').querySelector('.ap-line').click();
  assert.match(row('module:0').querySelector('.ap-log').textContent, /Claude opus · 强度最高 · 第 1 轮/);
  const stream = pane.logOf(step, task(floor, floor.rooms[0]), null);
  assert.match(stream[0], /应用改动 · codex gpt-6\.3-astra · 强度很高/);
  assert.doesNotMatch(stream[1], /强度/);
  delete data.calls[0].effort;
  view.update({ floors: list });
  assert.equal(host.querySelector('.ap-meta .ap-effort'), null);
});

test('a step unfolds into its log, its files and its counterexample; the one being done is open and takes what is printed', async () => {
  const { host, view, calls, row, button } = mounted();
  view.focusTarget({ request: 'r1', role: 'agent', kind: 'module', module: 1 });
  await tick();
  view.output('r1', 'npm test\n', { module: 1 });
  assert.match(row('module:1').querySelector('.ap-log')?.textContent || '', /npm test/, 'the first thing printed makes the log');
  view.output('r1', '12 passed\n', { module: 1 });
  assert.match(row('module:1').querySelector('.ap-log').textContent, /npm test\n12 passed/);
  assert.equal(row('module:0').querySelector('.ap-more'), null);
  row('module:0').querySelector('.ap-line').click();
  const done = row('module:0');
  assert.equal(done.querySelector('.ap-line').getAttribute('aria-expanded'), 'true');
  assert.match(done.querySelector('.ap-log').textContent, /写代码 · Claude opus · 第 1 轮 · 通过\n\s+加了表单/);
  done.querySelector('.part').click();
  button('撤销误报').click();
  await tick();
  button('先在沙盒里试玩').click();
  await tick();
  button('导出流程报告').click();
  await tick();
  assert.deepEqual(calls.map(c => c[0]), ['code', 'revoke', 'preview', 'flow']);
  assert.deepEqual(calls[1], ['revoke', 'r1', 0, 'x1']);
  assert.equal(calls[0][3].file, 'login.js');
  assert.match(host.querySelector('.ap-picks').textContent, /1 次，照推荐 0 次.*登录用什么.*邮箱.*推荐的是手机号/s);
});

test('focusTarget goes to the task, its view and its row, lights it and brings it into sight', async () => {
  const at = t => pane.placeFor(t, items[t.request]);
  assert.deepEqual(at({ request: 'r1', role: 'agent', module: 0 }), { view: 'run', key: 'module:0' });
  assert.deepEqual(at({ request: 'p1', role: 'agent', chapter: 1 }), { view: 'doc', key: 'chapter:1' });
  assert.deepEqual(at({ request: 'e1', role: 'agent', round: 1 }), { view: 'lab', key: 'round:1' });
  const { env, view, row } = mounted();
  assert.equal(view.focusTarget({ request: 'e1', role: 'agent', kind: 'fork', round: 1 }), true);
  await tick();
  assert.deepEqual([view.request, view.view], ['e1', 'lab']);
  assert.ok(row('round:1').classList.contains('is-target'), 'lit once it is read and drawn');
  assert.equal(env.document.scrolledTo, row('round:1'));
  assert.equal(view.focusTarget({ request: 'gone' }), false);
  view.destroy();
});

test('an experiment shows its curves, its best and the slow starter worth another try', async () => {
  const { host, view, calls, button } = mounted();
  view.focusTarget({ request: 'e1' });
  await tick();
  assert.match(host.querySelector('.ap-best').textContent, /第 1 轮.*刹车距离0\.48 米/);
  assert.equal(host.querySelector('.rc-fake').textContent, '2 轮曲线');
  button('按这个复验').click();
  await tick();
  assert.deepEqual(calls, [['explore', 'e1', 'v1']]);
});

test('a paper unfolds the sentence to spot-check, with the two answers, and its exports', async () => {
  const { view, calls, row, button } = mounted();
  view.focusTarget({ request: 'p1', chapter: 1 });
  await tick();
  assert.equal(view.view, 'doc');
  assert.match(row('chapter:1').textContent, /等你核对.*封存前抽检 · 支持 · 刹车距离降到 0\.48 米.*第 6 页.*原文一句/s);
  assert.ok(button('预览上一版 PDF'));
  assert.equal(button('导出 Word (.docx)'), undefined, 'not before it is done');
  button('依据不足，退回修订').click();
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['document', 'p1', 'confirm-evidence', { sample: 's1', identity: 'i', supported: false }]]);
});

test('what cannot be read is said in the pane, and a refusal is said once', async () => {
  const { host, view, calls, button } = mounted({ load: async () => { throw new Error('读不到'); } });
  view.focusTarget({ request: 'e1' });
  await tick();
  assert.match(host.querySelector('.ap-body').textContent, /读不到/);
  const other = mounted({ explore: async () => { throw new Error('已经选过了'); } });
  other.view.focusTarget({ request: 'e1' });
  await tick();
  other.button('按这个复验').click();
  await tick();
  assert.deepEqual(other.calls, [['notify', '已经选过了']]);
  assert.ok(!button('按这个复验') && !calls.length);
});
