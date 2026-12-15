'use strict';
// 2026-12-15 用户：白板「做成那种思维导图一样的形式吧，然后点开能看详情」，并且「训练什么，分开的三路分别改了什么参数，这些都要展示」。
// 导图的布局（board.js mapLayout）、研究层每一路的细节（floor-steps.js facts / about）、分支并回前留下的快照（research-fork.js snapshot）。
const test = require('node:test');
const assert = require('node:assert/strict');
const Board = require('../src/renderer/board.js');
const { floorSteps } = require('../src/floor-steps');
const fork = require('../src/research-fork');

const floor = (id, steps) => ({ id, name: id, steps: { title: id, steps } });

test('the 导图 hangs floors off the project and steps off their floor, with no two steps on top of each other', () => {
  const lay = Board.mapLayout([
    floor('b', [{ name: '做模块 1', state: 'done' }, { name: '做模块 2', state: 'doing', who: 'Claude 在写', tag: 'Claude Opus · xhigh' }, { name: '做模块 3', state: 'todo' }]),
    floor('r', [{ name: '试「A」', state: 'doing', facts: [{ k: '方案', v: 'horizon 20' }, { k: '参数', v: 'lr 0.001' }, { k: '种子', v: '种子 7' }] }]),
  ], { name: '项目' });
  const kinds = k => lay.nodes.filter(n => n.kind === k);
  assert.equal(kinds('root').length, 1);
  assert.equal(kinds('floor').length, 2);
  assert.equal(kinds('leaf').length, 4);
  assert.equal(kinds('fact').length, 3);
  assert.equal(lay.edges.length, 2 + 4 + 3);
  const leaves = kinds('leaf').sort((a, b) => a.y - b.y);
  for (let i = 1; i < leaves.length; i++) assert.ok(leaves[i].y - leaves[i - 1].y >= 46, 'steps must not overlap');
  // a step with a second and a third line gets a taller row than a bare one
  const bare = Board.mapLayout([floor('b', [{ name: '1' }, { name: '2' }, { name: '3' }])]).nodes.filter(n => n.kind === 'leaf');
  assert.ok(leaves[2].y - leaves[0].y > bare[2].y - bare[0].y);
  assert.equal(kinds('fact')[0].leaf, leaves[3].id);
  assert.ok(lay.width > 0 && lay.height > 0);
  assert.equal(Board.mapLayout([]), null);
});

test('the 导图 shows at most 24 steps of a floor and says how many more', () => {
  const lay = Board.mapLayout([floor('w', Array.from({ length: 30 }, (_, i) => ({ name: '第 ' + i + ' 步', state: 'todo' })))]);
  assert.equal(lay.nodes.filter(n => n.kind === 'leaf').length, 24);
  assert.equal(lay.nodes.find(n => n.kind === 'more').more, 6);
});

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

test('蜂群: the steps it runs side by side are marked, boxed together on the 导图, and only the running ones flow', () => {
  // 2026-12-15 用户：「哪里用了蜂群？应该标记得明显一点，然后就是可以加一点动效」
  const view = { stage: 'working', done: 1, total: 3, modules: [{ index: 0, name: 'A', state: 'done' }, { index: 1, name: 'B', state: 'waiting' }, { index: 2, name: 'C', state: 'waiting' }] };
  const s = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, swarm: 2, swarmScope: 'modules', view,
    workerSteps: [{ name: 'B', module: 1, provider: 'claude', kind: 'write' }] }] });
  assert.deepEqual(s.steps.map(x => x.swarm || 0), [0, 0, 1, 2, 3, 0]);
  const plain = floorSteps({ template: 'build', rooms: [{ id: 'b2', text: '记账', running: true, view }] });
  assert.ok(plain.steps.every(x => !x.swarm), 'no /swarm, no marks');
  const lay = Board.mapLayout([{ id: 'b', name: '开发层', steps: { swarmLive: true, swarmRun: [1, 2], swarmScope: '开发多模块',
    steps: s.steps.map(x => ({ ...x, lane: x.swarm || 0 })) } }]);
  assert.equal(lay.bands.length, 1);
  const lanes = lay.nodes.filter(n => n.lane);
  assert.equal(lanes.length, 3);
  const band = lay.bands[0];
  for (const l of lanes) assert.ok(l.y - l.h / 2 >= band.y && l.y + l.h / 2 <= band.y + band.h + 1, 'every lane sits inside its band');
  const others = lay.nodes.filter(n => n.kind === 'leaf' && !n.lane);
  for (const o of others) assert.ok(o.y + o.h / 2 <= band.y || o.y - o.h / 2 >= band.y + band.h, 'other steps stay outside the band');
  assert.deepEqual(lay.edges.filter(e => e.swarm).map(e => e.live), [false, true, false]);
  assert.equal(lay.nodes.find(n => n.kind === 'floor').swarm, 3);
});
