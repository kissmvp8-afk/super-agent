'use strict';
// 2026-12-15 用户：白板「做成那种思维导图一样的形式吧，然后点开能看详情」，并且「训练什么，分开的三路分别改了什么参数，这些都要展示」。
// 研究层每一路的细节（floor-steps.js facts / about）、分支并回前留下的快照（research-fork.js snapshot）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorSteps } = require('../src/floor-steps');
const fork = require('../src/research-fork');

test('a branch keeps what it changed, its settings and its seed when it is folded back', () => {
  const snap = fork.snapshot({ step: 'analyze', change: { summary: '把 horizon 改成 20', files: ['config.yaml'], by: 'claude' },
    data: { settings: { horizon: 20, lr: 0.001, huge: 'x'.repeat(400) } }, trace: { seed: 7 } });
  assert.deepEqual(snap, { step: 'analyze', change: { summary: '把 horizon 改成 20', files: ['config.yaml'] }, who: 'claude', settings: { horizon: 20, lr: 0.001 }, seed: 7 });
  assert.deepEqual(fork.snapshot(null), {});
});

test('research steps say what is trained and what each of the plans tried side by side changed', () => {
  const research = {
    status: 'running', confirmed: true,
    roadmap: { goal: '刹车距离更短', train: 'python /home/me/train.py', notes: 'MPC 控制器在 CARLA 上跑 200 回合', thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 12, unit: 'm' }] },
    rounds: [{ n: 4, step: 'fork', fork: { children: [
      { title: '加长预测视野', plan: { what: 'horizon 从 10 加到 20' }, change: { summary: 'config.yaml 里 horizon 改为 20' }, settings: { horizon: 20, dt: 0.05 }, seed: 7, who: 'claude', step: 'run' },
      { title: '调终端代价权重', plan: { what: 'w_terminal 从 1 调到 3' }, change: { summary: 'w_terminal 1 → 3' }, settings: { w_terminal: 3 }, seed: 7, who: 'codex', step: 'change' },
    ] } }],
  };
  const s = floorSteps({ template: 'research', rooms: [{ id: 'r1', text: '刹车', research, running: true }] });
  const kids = s.steps.filter(x => x.name.startsWith('试「'));
  assert.equal(kids.length, 2);
  const words = f => Object.fromEntries(f.facts.map(x => [x.k, x.v]));
  assert.deepEqual(words(kids[0]), { 方案: 'horizon 从 10 加到 20', 改了: 'config.yaml 里 horizon 改为 20', 参数: 'horizon 20 · dt 0.05', 种子: '种子 7' });
  assert.equal(words(kids[1]).参数, 'w_terminal 3');
  assert.equal(kids[1].who, 'Codex');
  const about = Object.fromEntries(s.about.map(x => [x.k, x.v]));
  assert.equal(about.怎么练, 'MPC 控制器在 CARLA 上跑 200 回合');
  assert.doesNotMatch(JSON.stringify(s), /train\.py/);
  assert.match(about.门槛, /刹车距离 <= 12 m/);
});

test('not only training: each module, chapter and survey step says what it was for, what was done and what the check found', () => {
  // 2026-12-15 用户：「我说的是以训练为例子，你其他地方也要改的」
  const words = st => Object.fromEntries((st.facts || []).map(x => [x.k, x.v]));
  const build = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, view: { stage: 'working', done: 1, total: 2, modules: [
    { index: 0, name: '记账页面', state: 'done', what: '一个表单记下金额和类别', wrote: '加了表单和本地保存', files: ['app.js', 'index.html'], criteria: 2, passed: 2, writer: 'claude', reviewer: 'codex' },
    { index: 1, name: '导出', state: 'waiting', what: '导出成 Excel', problems: ['金额可以填负数'], round: 2, criteria: 1, writer: 'codex' }] } }] });
  const [m1, m2] = build.steps.filter(x => /^做模块/.test(x.name));
  assert.deepEqual(words(m1), { 要做: '一个表单记下金额和类别', 改了: '加了表单和本地保存', 文件: 'app.js、index.html', 验收: '2 / 2 条标准通过' });
  assert.equal(m1.who, 'Claude 写 · Codex 查');
  assert.equal(words(m2).查出, '金额可以填负数');
  assert.equal(words(m2).验收, '1 条验收标准 · 第 2 轮');

  const paper = floorSteps({ template: 'writing', rooms: [{ id: 'd1', text: '写论文', running: true, document: { status: 'running', paper: { index: 1, sections: [
    { title: '引言', body: '刹车很重要[[S1]]，见 [[S2]]。', author: 'claude', reviewer: 'codex', review: '论证清楚', proofIdentity: 'x' },
    { title: '方法', feedback: '缺少 MPC 的参数说明', author: 'kimi', attempt: 2 }] } } }] });
  assert.deepEqual(words(paper.steps[0]), { 写的: 'Claude', 篇幅: '8 字 · 引 2 处文献', 审稿: 'Codex：论证清楚' });
  assert.deepEqual(words(paper.steps[1]), { 写的: 'Kimi · 第 2 稿', 退回: '缺少 MPC 的参数说明' });

  const survey = floorSteps({ template: 'survey', rooms: [{ id: 's1', text: '调研', running: true, document: { status: 'running', step: 'review', drafts: 1, author: 'claude',
    draft: { options: [{ title: 'MPC' }, { title: 'PID' }], chosen: 'MPC', reason: '能提前看路况', sources: ['a', 'b', 'c'] } } }] });
  assert.deepEqual(words(survey.steps[0]), { 方案: 'MPC / PID', 推荐: 'MPC：能提前看路况', 出处: '3 条', 写的: 'Claude' });
});

test('蜂群: the steps it runs side by side are marked, and nothing is without /swarm', () => {
  // 2026-12-15 用户：「哪里用了蜂群？应该标记得明显一点，然后就是可以加一点动效」
  const view = { stage: 'working', done: 1, total: 3, modules: [{ index: 0, name: 'A', state: 'done' }, { index: 1, name: 'B', state: 'waiting' }, { index: 2, name: 'C', state: 'waiting' }] };
  const s = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, swarm: 2, swarmScope: 'modules', view,
    workerSteps: [{ name: 'B', module: 1, provider: 'claude', kind: 'write' }] }] });
  assert.deepEqual(s.steps.map(x => x.swarm || 0), [0, 0, 1, 2, 3, 0]);
  const plain = floorSteps({ template: 'build', rooms: [{ id: 'b2', text: '记账', running: true, view }] });
  assert.ok(plain.steps.every(x => !x.swarm), 'no /swarm, no marks');
});

// 2026-12-15 用户：「白板应该放在最显眼的位置……点层显示这一层在干什么，点下几级显示具体在干什么，要做好可视化……建层或加模块的时候应该是自然生长的动画」
const Detail = require('../src/renderer/board-detail.js');
const Stage = require('../src/renderer/stage.js');

// 2026-12-17 用户：「白板可以做成蛛网样式的，而且可以不做成侧栏，做成一个悬浮窗一类的，点击就会浮现」
test('the 白板 floats over the window instead of being a view of the side panel', () => {
  const floors = [{ id: 'b', template: 'build', state: 'active', requests: ['b1'], steps: { steps: [{ name: '写大纲', state: 'done' }] } }];
  assert.ok(!Stage.available(floors, []).some(v => v.id === 'map'), 'no 白板 tab in the side panel');
});

test('the 详情 draws settings against the other lanes, rings and bars from plain numbers', () => {
  assert.deepEqual(Detail.paramDiff([['horizon', 20], ['dt', 0.05]], [[['horizon', 10], ['dt', 0.05]], [['horizon', 10], ['dt', 0.05]]]),
    [{ k: 'horizon', v: '20', diff: true, else: '10' }, { k: 'dt', v: '0.05', diff: false }]);
  assert.deepEqual(Detail.paramDiff([['lr', 1]], []), [{ k: 'lr', v: '1', diff: false }], 'no other lanes, nothing to set apart');
  const r = Detail.ringDash(3, 4, 10);
  assert.equal(r.c, 62.83);
  assert.equal(r.on, 47.12);
  assert.equal(Detail.ringDash(5, 0, 10).on, 0);
  const b = Detail.barSpan(0.49, 0.5);
  assert.ok(b.v < b.t && b.t < 1);
  assert.equal(Detail.barSpan(3, undefined).t, null);
});

test('the facts carry their numbers too, so the 详情 can draw them', () => {
  const view = { stage: 'working', done: 0, total: 1, modules: [{ index: 0, name: 'A', state: 'waiting', files: ['a.js'], criteria: 3, passed: 2, round: 2, problems: ['负数'] }] };
  const s = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: 'x', running: true, view }] });
  const m = s.steps.find(x => /^做模块/.test(x.name));
  const data = Object.fromEntries(m.facts.map(f => [f.k, f.data]));
  assert.deepEqual(data.文件, { kind: 'chips', items: ['a.js'] });
  assert.deepEqual(data.验收, { kind: 'ratio', n: 2, of: 3, round: 2 });
  assert.deepEqual(data.查出, { kind: 'list', items: ['负数'], bad: true });
  const research = { status: 'running', confirmed: true, roadmap: { goal: 'g', thresholds: [] }, rounds: [{ n: 2, step: 'fork', fork: { children: [
    { title: 'A', settings: { horizon: 20 }, seed: 7, done: true, verdict: [{ key: 'dist', label: '刹车距离', value: 0.49, target: 0.5, op: '<=', pass: true }] }] } }] };
  const r = floorSteps({ template: 'research', rooms: [{ id: 'r1', text: 'x', research, running: true }] });
  const lane = Object.fromEntries(r.steps[0].facts.map(f => [f.k, f.data]));
  assert.deepEqual(lane.参数, { kind: 'pairs', items: [['horizon', '20']] });
  assert.deepEqual(lane.结果, { kind: 'bars', items: [{ label: '刹车距离', value: 0.49, target: 0.5, op: '<=', pass: true }] });
});
