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

// 2026-12-15 用户：「白板应该放在最显眼的位置……点层显示这一层在干什么，点下几级显示具体在干什么，要做好可视化……建层或加模块的时候应该是自然生长的动画」
const Detail = require('../src/renderer/board-detail.js');
const Stage = require('../src/renderer/stage.js');

// 2026-12-17 用户：「白板可以做成蛛网样式的，而且可以不做成侧栏，做成一个悬浮窗一类的，点击就会浮现」
test('the 白板 floats over the window instead of being a view of the side panel', () => {
  const floors = [{ id: 'b', template: 'build', state: 'active', requests: ['b1'], steps: { steps: [{ name: '写大纲', state: 'done' }] } }];
  assert.ok(!Stage.available(floors, []).some(v => v.id === 'map'), 'no 白板 tab in the side panel');
});

test('the web: the project in the middle, its floors in a ring, every step on the outer ring in its floor\'s slice, threaded in order', () => {
  const lay = Board.webLayout([floor('s', [{ name: '拆题', state: 'done' }, { name: '检索', state: 'done' }, { name: '写综述', state: 'doing' }]),
    floor('w', [{ name: '提纲', state: 'done' }, { name: '交付' }])]);
  assert.ok(lay.web);
  const [cx, cy] = lay.center, mid = n => [n.x + n.w / 2, n.y];
  const root = lay.nodes.find(n => n.kind === 'root');
  assert.deepEqual(mid(root).map(Math.round), [cx, cy].map(Math.round), 'the project sits in the middle');
  const d = n => { const [x, y] = mid(n); return Math.hypot((x - cx) / 1.22, (y - cy) / 0.74); };   // distance on the oval
  const floorsR = lay.nodes.filter(n => n.kind === 'floor').map(d), leavesR = lay.nodes.filter(n => n.kind === 'leaf').map(d);
  assert.equal(floorsR.length, 2);
  assert.equal(leavesR.length, 5);
  assert.ok(Math.max(...floorsR) < Math.min(...leavesR), 'the steps ring the floors');
  assert.ok(leavesR.every(r => Math.abs(r - leavesR[0]) < 1), 'all steps on one ring');
  assert.equal(lay.edges.filter(e => e.rail).length, 3, 'a thread from each step to the next, inside each floor');
  assert.ok(!lay.edges.some(e => e.web || e.ring), 'only the shape of a web: no cobweb drawn');
  assert.ok(lay.edges.filter(e => !e.rail).every(e => e.to), 'every branch says where it goes');
  for (const n of lay.nodes) assert.ok(n.x >= 0 && n.x + n.w <= lay.width && n.y >= 0 && n.y <= lay.height, n.id + ' is inside the board');
  assert.equal(Board.webLayout([]), null);
  // 聚焦一层（2026-12-18）: each floor owns a slice of the circle, and every thread says which floor it belongs to
  assert.deepEqual(lay.slices.map(x => x.id), ['s', 'w']);
  assert.ok(Math.abs(lay.slices[1].a1 - lay.slices[0].a0 - 2 * Math.PI) < 1e-6, 'the slices go all the way round');
  assert.ok(lay.edges.every(e => e.fl === 's' || e.fl === 'w'), 'every thread is one floor\'s');
  assert.ok(lay.rOut > lay.rIn, 'a slice is clicked between the floors and the outer ring');
  // 蜂群（「蜂群去哪了」）: the lanes leave their floor through one hub, and the running lanes' threads flow
  const sw = floor('r', [{ name: '定方向', state: 'done' }, { name: '方案 A', state: 'doing', lane: 1 }, { name: '方案 B', state: 'doing', lane: 2 }, { name: '方案 C', state: 'done', lane: 3 }, { name: '汇总', state: 'todo' }]);
  sw.steps.swarmLive = true; sw.steps.swarmRun = [2, 3];
  const ws = Board.webLayout([sw, floor('s', [{ name: '检索', state: 'done' }])], { name: 'p' });
  const hub = ws.bands.find(b => b.hub);
  assert.ok(hub && hub.lanes === 3 && hub.live, 'one hub for the swarm');
  const fromHub = ws.edges.filter(e => e.d.startsWith('M' + hub.cx + ' ' + hub.cy));
  assert.equal(fromHub.length, 3, 'every lane hangs off the hub');
  assert.equal(fromHub.filter(e => e.live).length, 2, 'the running lanes flow');
  assert.ok(ws.edges.some(e => e.swarm && e.to === 'b:r:1'), 'the floor ties to its hub');
});

test('every node and branch carries a key that stays the same when a step is put in before it, so the 导图 can grow the new one', () => {
  const one = Board.mapLayout([floor('b', [{ name: '模块 1', part: 'module:0' }, { name: '放进项目' }])]);
  const two = Board.mapLayout([floor('b', [{ name: '模块 1', part: 'module:0' }, { name: '模块 2', part: 'module:1' }, { name: '放进项目' }])]);
  const keys = lay => lay.nodes.map(n => n.key);
  const added = keys(two).filter(k => !keys(one).includes(k));
  assert.deepEqual(added, ['f:b|module:1']);
  const leaf = two.nodes.find(n => n.key === 'f:b|module:1');
  assert.equal(leaf.parent, 'f:b');
  assert.ok(two.edges.some(e => e.to === 'f:b|module:1'), 'its branch is found by the same key');
  assert.ok(two.edges.every(e => e.to), 'every branch says where it goes');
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

test('the main area reads the map top-down: a title plate, a column per floor, steps down a spine, facts counted not drawn', () => {
  const Board = require('../src/renderer/board.js');
  const floors = [
    { id: 'a', name: '1F 开发层', template: 'build', steps: { request: 'ra', steps: [{ name: '写大纲', state: 'done' }, { name: '做模块 1', state: 'doing', facts: [{ k: '文件', v: 'a.js' }, { k: '查出', v: '空值' }] }] } },
    { id: 'b', name: '2F 研究层', template: 'research', steps: { steps: [{ name: '改配置', state: 'wait' }] } },
  ];
  const lay = Board.columnLayout(floors, { name: 'x' });
  assert.equal(lay.columns, true);
  const root = lay.nodes.find(n => n.kind === 'root'), fa = lay.nodes.find(n => n.key === 'f:a'), fb = lay.nodes.find(n => n.key === 'f:b');
  assert.ok(fa.y > root.y && fa.y === fb.y && fb.x > fa.x, 'floors side by side under the title');
  const leaves = lay.nodes.filter(n => n.kind === 'leaf' && n.floor.id === 'a');
  assert.ok(leaves[1].y > leaves[0].y && leaves[0].x > fa.x, 'steps go down the column, set in from its edge');
  assert.equal(leaves[1].facts, 2);
  assert.ok(!lay.nodes.some(n => n.kind === 'fact'), 'no fact column in the main area');
  assert.ok(lay.edges.every(e => typeof e.d === 'string' && e.to), 'every branch has its own path and target');
  assert.equal(Board.columnLayout([], {}), null);
});

// 2026-12-15 用户：「还是太挤了……让用户一眼能看出来哪些在干活，哪些在蜂群，在做什么，还有什么等待，还有几步要做」「横着来放」，
// 「缩小到一定程度细小模块自动隐藏，放大到一定程度再展示出来」
test('the main area reads across: four numbers on top, a row per floor from done to to-do, a swarm framed, and three zoom levels', () => {
  const tree = [{ key: 'a', label: '升温', state: 'doing' }, { key: 'b', label: '降温', state: 'todo' }];
  const floors = [
    { id: 'r', name: '2F 研究层', template: 'research', steps: { swarmLive: true, steps: [
      { name: '定路线图', state: 'done' }, { name: '改配置', state: 'done' }, { name: '跑基线', state: 'done' }, { name: '看结果', state: 'done' },
      { name: '试「温度」', state: 'doing', lane: 1, tree }, { name: '试「环境」', state: 'wait', lane: 2 },
      { name: '挑最好的', state: 'todo' }, { name: '定下一轮', state: 'todo' }, { name: '写结论', state: 'todo' }, { name: '交接', state: 'todo' }] } },
    { id: 'w', name: '3F 写作层', template: 'writing', steps: { steps: [{ name: '写引言', state: 'doing' }, { name: '等你看大纲', state: 'wait' }] } },
  ];
  assert.equal(Board.levelOf(0.4), 'far'); assert.equal(Board.levelOf(0.9), 'mid'); assert.equal(Board.levelOf(1.4), 'near');
  const mid = Board.laneLayout(floors, {}, { level: 'mid' });
  assert.deepEqual({ ...mid.tally, waitOn: undefined }, { working: 2, floors: 2, swarms: 1, lanes: 1, swarmLanes: 2, swarmDone: 0, wait: 2, left: 8, done: 4, total: 12, waitOn: undefined });
  assert.deepEqual(mid.labels.map(l => l.text), ['做完了', '正在干活', '等你拍板', '还要做']);
  const x = c => mid.labels.find(l => l.col === c).x;
  assert.ok(x('done') < x('now') && x('now') < x('wait') && x('wait') < x('todo'), 'left to right in the order of the work');
  const leaves = mid.nodes.filter(n => n.kind === 'leaf' && n.floor.id === 'r');
  assert.deepEqual(leaves.map(l => l.step.name), ['跑基线', '看结果', '试「温度」', '试「环境」', '挑最好的', '定下一轮']);
  assert.equal(leaves.length, 6, 'four done and four to-do keep two each, the rest stack into 「+N」');
  assert.deepEqual(mid.nodes.filter(n => n.kind === 'pile').map(n => [n.of, n.pile]), [['done:r', 2], ['todo:r', 2]]);
  assert.ok(leaves.filter(l => l.cell).every(l => l.x >= x('now') && l.x < x('wait')), 'the swarm\'s lanes sit together in 正在干活');
  assert.equal(mid.bands.length, 1);
  assert.ok(!mid.nodes.some(n => n.kind === 'sub'), 'branches folded into their summary at 标准');
  const w = mid.nodes.find(n => n.kind === 'leaf' && n.step.name === '等你看大纲');
  assert.ok(w.x === x('wait'));
  const near = Board.laneLayout(floors, {}, { level: 'near' });
  assert.deepEqual(near.nodes.filter(n => n.kind === 'sub').map(n => n.node.label), ['升温', '降温'], 'zoomed in, the branches open');
  assert.ok(!near.nodes.some(n => n.kind === 'pile'), 'and the piles fan out');
  const far = Board.laneLayout(floors, {}, { level: 'far' });
  assert.deepEqual(far.nodes.map(n => n.kind), ['floor', 'track', 'floor', 'track'], 'zoomed out, a bar per floor and nothing small');
  assert.equal(far.nodes[1].segs.length, 10);
  assert.equal(far.nodes[1].on.name, '试「环境」', 'the bar says what waits for you first');
  // the steps keep the order of the work in the page (the chat's list, the e2e tests read them in order)
  const order = mid.nodes.filter(n => n.kind === 'leaf' && n.floor.id === 'r').map(n => Number(n.id.split(':')[2]));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

// 2026-12-16 用户：「蜂群显示 4/4，但如果一层有多个蜂群在跑怎么办」
test('a floor with several swarms running shows each as its own group, named, with its own lanes, the one on hand first', () => {
  const floors = [{ id: 'r', name: '2F 研究层', template: 'research', steps: { swarmLive: true, swarmRun: [2, 2], swarmScope: '多方案分叉',
    swarmList: [{ request: 'a', title: '刹车距离', current: true, live: true, run: [2, 2], scope: '多方案分叉', lanes: null },
      { request: 'b', title: '能耗', current: false, live: true, run: [1, 3], scope: '多种子', lanes: [{ key: '0', label: '种子 1', state: 'doing' }, { key: '1', label: '种子 2', state: 'todo' }, { key: '2', label: '空闲槽位', state: 'todo' }] },
      { request: 'c', title: '旧的', current: false, live: false, run: [0, 2], lanes: [{ key: '0', label: 'x', state: 'done' }] }],
    steps: [{ name: '试 A', state: 'doing', lane: 1 }, { name: '试 B', state: 'doing', lane: 2 }, { name: '挑最好的', state: 'todo' }] } }];
  const lay = Board.laneLayout(floors, {}, { level: 'mid' });
  assert.deepEqual(lay.bands.map(b => [b.index, b.title, b.run]), [[0, '刹车距离', [2, 2]], [1, '能耗', [1, 3]]], 'two groups; the finished swarm takes no room');
  assert.ok(lay.bands[1].y >= lay.bands[0].y + lay.bands[0].h, 'stacked, not on top of each other');
  const other = lay.nodes.filter(n => n.kind === 'sub' && n.cell).map(n => n.node.label);
  assert.deepEqual(other, ['种子 1', '种子 2'], 'the other swarm\'s lanes, without the idle slot');
  assert.equal(lay.tally.swarms, 2);
  assert.equal(lay.tally.lanes, 3, 'lanes running across both swarms');
});

test('层间递单: several handoffs between two floors are one thread that carries what they are passing, for the hover card', () => {
  const mk = (id, handoffs = []) => ({ id, name: id === 'w' ? '3F 写作层' : '1F 调研层', template: 'writing', steps: { steps: [{ name: 'a', state: 'doing' }, { name: 'b' }] }, handoffs });
  const lay = Board.webLayout([mk('s'), mk('w', [{ to: 's', kind: 'literature', status: 'asked', text: '补查 MPC 文献', why: '第 2 章要引' },
    { to: 's', kind: 'data', status: 'running', text: '要第 3 轮的数', needsUser: true }])], { name: 'p' });
  const hand = lay.edges.filter(e => e.hand);
  assert.equal(hand.length, 1);
  assert.equal(hand[0].state, 'wait', 'one waiting on you makes the thread orange');
  assert.deepEqual(hand[0].talk, { from: '3F 写作层', to: '1F 调研层', items: [
    { text: '补查 MPC 文献', kind: 'literature', status: 'asked', why: '第 2 章要引' }, { text: '要第 3 轮的数', kind: 'data', status: 'running', needsUser: true }] });
});

test('多级蜂群: a split step grows a ring further out while it runs (folded to beads otherwise), and a floor\'s other swarm gets its own hub', () => {
  const tree = [{ key: 's1', label: '3.1', state: 'done' }, { key: 's2', label: '3.2', state: 'doing', best: true }, { key: 's3', label: '3.3', state: 'todo' }];
  const w = floor('w', [{ name: '提纲', state: 'done' }, { name: '3 实验', state: 'doing', lane: 1, tree }, { name: '4 讨论', state: 'doing', lane: 2 }, { name: '交付' }]);
  w.steps.swarmLive = true;
  w.steps.swarmList = [{ request: 'w1', current: true }, { request: 'w2', title: '补附录', live: true, run: [1, 2], lanes: [{ label: '附录 A', state: 'doing' }, { label: '附录 B', state: 'todo' }] }];
  const lay = Board.webLayout([w], { name: 'p' });
  const twigs = lay.nodes.filter(n => n.twig);
  assert.equal(twigs.length, 3, 'the running split is open: one twig a part');
  assert.ok(twigs.find(n => n.best), 'the best part is marked');
  assert.ok(lay.edges.some(e => e.zone && e.depth === 1), 'a lighter fan behind the second level');
  const hubs = lay.bands.filter(b => b.hub);
  assert.deepEqual(hubs.map(b => b.mark), ['①', '②'], 'two swarms on one floor: two hubs, numbered');
  assert.equal(hubs[1].laneSteps.length, 2);
  const shut = Board.webLayout([w], { name: 'p' }, { fold: { ['tree:f:w|3 实验']: false } });
  assert.equal(shut.nodes.filter(n => n.twig).length, 0, 'folded by hand: back to beads');
  assert.ok(shut.nodes.find(n => n.treeKids && !n.treeOpen));
  const done = floor('w', [{ name: '3 实验', state: 'done', tree: tree.map(t => ({ ...t, state: 'done' })) }]);
  assert.equal(Board.webLayout([done], {}).nodes.filter(n => n.twig).length, 0, 'a finished split stays folded');
});
