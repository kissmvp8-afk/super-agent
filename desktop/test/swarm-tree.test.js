'use strict';
// 层层细分（swarm-tree.js）：写作「章 → 小节 → 更小的小节」、研究「一轮 → 影响因素 → 方向」，白板折叠成一行摘要、点开逐级展开、
// 超过 4 个叠成一摞。/swarm N 管整棵树同时几路，一棵树最多 12 片叶子；「/swarm 细分 温度」「/swarm 不细分 温度」。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tree = require('../src/swarm-tree');
const paperWork = require('../src/paper-work');
const { floorSteps } = require('../src/floor-steps');
const slash = require('../src/slash-commands');
const { SwarmStore, splitWords } = require('../src/swarm');
const Board = require('../src/renderer/board');

const marked = (body) => '<<<TREE_JSON\n' + JSON.stringify(body) + '\nTREE_JSON>>>';

test('sections: at most three levels, at most 12 leaves (the last ones trimmed and named), 「不细分」 keeps a node whole', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ title: '节' + i, brief: '讲' + i, children: [{ title: '甲' + i }, { title: '乙' + i }, { title: '丙' + i }, { title: '丁' + i }] }));
  const got = tree.parseSections(marked({ sections: many }));
  assert.ok(tree.count(got.nodes) <= tree.MAX_LEAVES);
  assert.ok(got.trimmed.length > 0 && got.trimmed.every(t => / · |^节/.test(t)), 'what was cut is said');
  assert.equal(got.nodes[0].children.length, 4, 'the first sections keep their parts');
  const deep = tree.parseSections(marked({ sections: [{ title: 'A', children: [{ title: 'B', children: [{ title: 'C' }, { title: 'D' }] }, { title: 'E' }] }, { title: 'F' }] }));
  assert.equal(deep.nodes[0].children[0].children, undefined, 'no level below 章 → 小节 → 更小的小节');
  const none = tree.parseSections(marked({ sections: [{ title: '实验', children: [{ title: '甲' }, { title: '乙' }] }, { title: '结果' }] }), { splits: { 实验: 'none' } });
  assert.equal(none.nodes[0].children, undefined);
  assert.equal(tree.parseSections('不是 JSON'), null);
  assert.deepEqual(tree.leaves(deep.nodes).map(l => l.key), ['0.0', '0.1', '1']);
  assert.equal(tree.mergeBody([{ title: '提出' }, { title: '进行', children: [{ title: '准备' }, { title: '操作' }] }], { 0: '甲', '1.0': '乙', '1.1': '丙' }),
    '### 提出\n\n甲\n\n### 进行\n\n#### 准备\n\n乙\n\n#### 操作\n\n丙');
});

test('factors: every factor keeps one direction before any gets a second; 「细分」 factors first, 「不细分」 ones dropped', () => {
  const answer = marked({ factors: [
    { name: '温度', why: 'a', directions: [{ title: '升温', what: '升 5 度' }, { title: '降温', what: '降 5 度' }, { title: '恒温', what: '固定' }] },
    { name: '环境', why: 'b', directions: [{ title: '平地', what: 'x' }, { title: '坡道', what: 'y' }] },
    { name: '奖励函数', why: 'c', directions: [{ title: '加惩罚', what: 'z' }] }] });
  const four = tree.parseFactors(answer, { max: 4 });
  assert.deepEqual(four.factors.map(f => [f.name, f.directions.map(d => d.title)]), [['温度', ['升温', '降温']], ['环境', ['平地']], ['奖励函数', ['加惩罚']]]);
  assert.deepEqual(four.trimmed, ['温度 · 恒温', '环境 · 坡道']);
  const wish = tree.parseFactors(answer, { max: 12, splits: { 奖励函数: 'more', 环境: 'none' } });
  assert.deepEqual(wish.factors.map(f => f.name), ['奖励函数', '温度']);
  assert.match(tree.factorPrompt({ goal: 'g', conclusion: 'c', plan: {}, splits: { 温度: 'more' } }), /「温度」要细分得更细/);
  const best = tree.bestPerFactor([{ id: 'a', factor: '温度', done: true }, { id: 'b', factor: '温度', done: true }, { id: 'c', factor: '环境', done: true }],
    c => ({ v: { a: 1, b: 2, c: 3 }[c.id] }), (x, y) => x.v > y.v);
  assert.deepEqual(Object.fromEntries(Object.entries(best).map(([k, c]) => [k, c.id])), { 温度: 'b', 环境: 'c' });
  const combo = tree.combinePlan({ 温度: { id: 'b', title: '降温', factor: '温度', plan: { what: '降 5 度' } }, 环境: { id: 'c', title: '坡道', factor: '环境', plan: { what: 'y' } } });
  assert.match(combo.title, /合并各因素最优/);
  assert.deepEqual(combo.combine, ['b', 'c']);
  assert.equal(tree.combinePlan({ 温度: { id: 'b', title: '降温' } }), null, 'one factor alone has nothing to combine');
});

test('「/swarm 细分 温度」「/swarm 不细分 温度」 are kept on the swarm, the newest word wins', () => {
  assert.deepEqual(slash.expand('/swarm 细分 温度').swarmSplit, { word: '温度', mode: 'more' });
  assert.deepEqual(slash.expand('/swarm 不细分 奖励函数').swarmSplit, { word: '奖励函数', mode: 'none' });
  assert.equal(slash.expand('/swarm 3 分章 写完').swarmSplit, undefined);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-split-'));
  const store = new SwarmStore(path.join(dir, 'swarm.json'));
  assert.equal(store.split('x', '温度', 'more'), false, 'only a request that swarms');
  store.set('x', 3);
  store.split('x', '温度', 'more');
  store.split('x', '温度', 'none');
  store.set('x', 4);
  assert.deepEqual(new SwarmStore(path.join(dir, 'swarm.json')).splits('x'), { 温度: 'none' }, 'kept on disk and across a new N');
  assert.match(splitWords({ word: '温度', mode: 'more' }, 1), /单独拆成一支/);
  assert.match(splitWords({ word: '温度', mode: 'none' }, 0), /没有分路在做/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 写作：章 → 小节，各小节同时起草，合成一章再整章核稿 -----------------------------------------------------------------------------
const BODY = '资料指出，在仿真中固定起始速度后测量制动距离[[S1]]。';
const REVIEW = { pass: true, note: '核对无误', sourceChecks: [{ id: 'S1', supported: true, evidence: '在仿真中固定起始速度后测量制动距离。' }], expertChecks: [] };
const reply = (json) => ({ output: '<<<CHAPTER_JSON\n' + JSON.stringify(json) + '\nCHAPTER_JSON>>>' });
function writing({ swarm = 2, split, splits = null, fail = null }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-tree-paper-'));
  const log = [];
  let now = 0, most = 0;
  const engine = {
    handsOff: () => 'easy', maxParallelFor: () => null, swarmFor: (id) => (id === 'w1' ? swarm : null), swarmSplits: () => splits,
    paperEvidence: async () => ({ sources: ['论文A'], texts: { S1: '在仿真中固定起始速度后测量制动距离。' }, facts: { F1: '第 1 轮测得刹车距离为 0.42 米' },
      factInfo: { F1: { key: 'brake_distance', scope: '受控条件' } }, experiments: [], registers: [] }),
    context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {}, paperRoot: path.join(dir, 'papers'),
    who: (author) => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    runAI: async (pid, prompt, opts) => {
      const step = opts.activity.step;
      log.push({ step, prompt, level: opts.level });
      now++; most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 10));
      now--;
      if (/-split$/.test(step)) return { output: split(Number(step.split('-')[0])) };
      if (/-review$/.test(step)) {   // one check per citation, as a real checker gives
        const cites = (String(prompt.split('待审正文：')[1] || '').split('\n本章的论证')[0].match(/\[\[S1\]\]/g) || []).length;
        return reply({ ...REVIEW, sourceChecks: Array.from({ length: Math.max(1, cites) }, () => REVIEW.sourceChecks[0]) });
      }
      if (fail && fail(step)) throw new Error('这一节没写成');
      return reply({ body: BODY });
    },
  };
  const chapters = ['引言', '实验', '结论'];
  const s = { goal: '制动研究', folder: dir, request: 'w1', paper: { format: 'markdown', sections: chapters.map((title) => ({ title, attempt: 0 })), index: 0, chapters } };
  return { engine, s, log, most: () => most, dir };
}
const SECTIONS = marked({ sections: [{ title: '实验的提出', brief: '为什么做' }, { title: '实验目的', brief: '要验证什么' },
  { title: '实验的进行', brief: '怎么做', children: [{ title: '准备' }, { title: '操作' }] }, { title: '实验结果', brief: '看到了什么' }] });

test('writing: a chapter split into small sections, drafted side by side within /swarm N, put together in order, then checked whole', async () => {
  const t = writing({ swarm: 2, split: (i) => (i === 1 ? SECTIONS : marked({ sections: [] })) });
  await paperWork.advance(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  const c = t.s.paper.sections[1];
  assert.deepEqual(tree.leaves(c.tree.nodes).map(l => l.path.join('›')), ['实验的提出', '实验目的', '实验的进行›准备', '实验的进行›操作', '实验结果']);
  assert.deepEqual(Object.values(c.tree.state), ['done', 'done', 'done', 'done', 'done']);
  assert.ok(t.most() <= 2, 'never more than /swarm 2 AI calls at once over chapters and their sections');
  const leaves = t.log.filter(e => /^1-draft-/.test(e.step));
  assert.equal(leaves.length, 5, 'one draft per small section');
  assert.match(leaves[2].prompt, /只写其中一节：实验的进行 › 准备/);
  assert.match(leaves[2].prompt, /本章的全部小节：实验的提出；实验目的；实验的进行 › 准备/);
  assert.equal(t.log.find(e => e.step === '1-split').level, 'light', 'the 协调者 splits with a light call');
  assert.match(c.body, /^### 实验的提出[\s\S]+### 实验的进行\n\n#### 准备[\s\S]+#### 操作[\s\S]+### 实验结果/);
  assert.equal(t.log.filter(e => e.step === '1-review').length, 1, 'the checker reads the whole chapter once');
  assert.equal(t.log.some(e => e.step === '1-draft'), false, 'no whole-chapter draft');
  assert.ok(c.reviewer && c.proofIdentity);
  assert.equal(t.s.paper.sections[0].tree.none, true, 'a chapter the 协调者 left whole is written whole');
  assert.equal(t.log.some(e => e.step === '2-split'), false, 'a summary chapter is never split');
  // the board's steps carry the tree; folded by default once done, one line of summary
  const steps = floorSteps({ template: 'writing', rooms: [{ id: 'w1', text: '写论文', document: t.s }] });
  const st = steps.steps.find(x => x.name === '写「实验」');
  assert.deepEqual(st.tree.map(n => [n.label, n.state]), [['实验的提出', 'done'], ['实验目的', 'done'], ['实验的进行', 'done'], ['实验结果', 'done']]);
  assert.deepEqual(st.tree[2].children.map(n => n.label), ['准备', '操作']);
  const folded = Board.stepTree(st, 'k', { fold: {} });
  assert.equal(folded.open, false, 'done: folded');
  assert.match(folded.summary.text, /^5 路 · 都做完了/);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

test('writing: a small section that fails sends the chapter back to one whole draft; 「不细分」 keeps a chapter whole', async () => {
  const t = writing({ swarm: 3, split: () => SECTIONS, fail: (step) => step === '1-draft-1' });
  await paperWork.advance(t.engine, t.s, new AbortController().signal);
  assert.equal(t.s.status, 'done');
  const c = t.s.paper.sections[1];
  assert.match(c.tree.fallback, /没写成/);
  assert.ok(t.log.some(e => e.step === '1-draft'), 'drafted whole after the failed section');
  const whole = writing({ swarm: 3, split: () => SECTIONS, splits: { 实验: 'none' } });
  await paperWork.advance(whole.engine, whole.s, new AbortController().signal);
  assert.equal(whole.log.some(e => e.step === '1-split'), false);
  assert.equal(whole.s.paper.sections[1].tree.none, true);
  fs.rmSync(t.dir, { recursive: true, force: true });
  fs.rmSync(whole.dir, { recursive: true, force: true });
});

test('no /swarm: nothing is split', async () => {
  const t = writing({ swarm: null, split: () => SECTIONS });
  await paperWork.advance(t.engine, t.s, new AbortController().signal);
  assert.equal(t.log.some(e => /split/.test(e.step)), false);
  fs.rmSync(t.dir, { recursive: true, force: true });
});

// ---- 研究：一轮 → 影响因素 → 方向 ----------------------------------------------------------------------------------------------------
test('integration: research splits a round by factors, runs at most /swarm N at once, picks the best of each factor and combines them next', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const mark = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'research-tree-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'),
    "const fs = require('fs'); const v = fs.existsSync('value.txt') ? Number(fs.readFileSync('value.txt', 'utf8')) : 0.8;\n"
    + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: v } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  let now = 0, most = 0;
  const splitPrompts = [];
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 20,
    swarmFor: id => (id === 'ft' ? 2 : null), swarmSplits: () => ({ 奖励函数: 'more' }), maxParallelFor: () => null,
    runAI: async (_p, prompt, { activity, cwd }) => {
      if (activity.step === 'split') {
        splitPrompts.push(prompt);
        return marked({ factors: [
          { name: '温度', why: '摩擦随温度变', directions: [{ title: '升温', what: '升温 VALUE=0.45' }, { title: '降温', what: '降温 VALUE=0.3' }] },
          { name: '奖励函数', why: '奖励决定刹车早晚', directions: [{ title: '加惩罚', what: '加惩罚 VALUE=0.4' }] }] });
      }
      if (activity.step === 'roadmap') return mark('roadmap', {
        goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        now++; most = Math.max(most, now);
        await new Promise(r => setTimeout(r, 30));
        now--;
        const value = /VALUE=([0-9.]+)/.exec(prompt)?.[1];
        if (value) fs.writeFileSync(path.join(cwd, 'value.txt'), value);
        return mark('change', { summary: value ? '刹车改到 ' + value : '评估脚本' });
      }
      if (activity.step === 'review') return mark('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return mark('analyze', { conclusion: '没达标，温度和奖励函数可能有关', recommended: 0, options: [
        { title: '方案甲', what: '调参 VALUE=0.48' }, { title: '方案乙', what: '换结构 VALUE=0.6' }] });
      return mark('critique', { verdict: 'ok', problems: [] });
    },
  });
  engine.create('ft', project, '刹车距离降到 0.5 米以内');
  await engine.start('ft');
  engine.confirm('ft', { machine: machine.id, autoRounds: 1 });
  await engine.start('ft');
  const v = engine.view('ft');
  assert.equal(v.status, 'done', JSON.stringify(v.ask) + JSON.stringify(v.log.slice(-4)));
  const r1 = v.rounds[1];
  assert.deepEqual(r1.fork.children.map(c => [c.title, c.factor || null]), [['方案甲', null], ['加惩罚', '奖励函数'], ['升温', '温度'], ['降温', '温度']], 'the factor the user said 「细分」 comes first');
  assert.deepEqual(r1.fork.factors.map(f => f.name), ['奖励函数', '温度']);
  assert.ok(most <= 2, 'at most /swarm 2 branches at once over the whole tree (saw ' + most + ')');
  assert.match(splitPrompts[0], /「奖励函数」要细分得更细/, 'the user\'s 「/swarm 细分」 reaches the 协调者');
  assert.equal(r1.data.metrics.brake, 0.3, 'the best direction overall is the main line\'s round');
  assert.deepEqual(r1.fork.children.filter(c => c.best).map(c => c.title), ['加惩罚', '降温'], 'the best of each factor');
  assert.match(r1.conclusion.options[0].title, /合并各因素最优：加惩罚 \+ 降温/);
  assert.equal(r1.conclusion.recommended, 0, 'the next round tries the winners together first');
  assert.ok(v.log.some(l => /按影响因素分开试：奖励函数（加惩罚）、温度（升温 \/ 降温）/.test(l.text)));
  assert.ok(v.log.some(l => /同时最多 2 路、其余排队/.test(l.text)));
  // the board: a done line 「按影响因素分开试」 with the factors and their directions, the best path marked
  const steps = floorSteps({ template: 'research', rooms: [{ id: 'ft', text: 'x', research: v }] });
  const st = steps.steps.find(x => x.name === '按影响因素分开试');
  assert.ok(st, JSON.stringify(steps.steps.map(x => x.name)));
  assert.deepEqual(st.tree.map(f => [f.label, f.children.map(d => d.label + (d.best ? '★' : ''))]), [['奖励函数', ['加惩罚★']], ['温度', ['升温', '降温★']]]);
  // while forking: one line per factor, its directions under it, the queued ones 「排队中」
  const forking = { ...v, status: 'running', rounds: [v.rounds[0], { n: 1, step: 'fork', title: '同时试', fork: { factors: r1.fork.factors,
    children: [{ id: 'a', title: '方案甲', done: true }, { id: 'b', title: '升温', factor: '温度' }, { id: 'c', title: '降温', factor: '温度', queued: true }, { id: 'd', title: '加惩罚', factor: '奖励函数', failed: 'x' }] } }] };
  const live = floorSteps({ template: 'research', rooms: [{ id: 'ft', text: 'x', research: forking, running: true }] });
  const temp = live.steps.find(x => x.name === '试「温度」');
  assert.equal(temp.state, 'doing');
  assert.deepEqual(temp.tree.map(d => [d.label, d.state, d.detail]), [['升温', 'doing', ''], ['降温', 'todo', '排队中']]);
  assert.equal(live.steps.find(x => x.name === '试「奖励函数」').state, 'stuck');
  assert.equal(Board.stepTree(temp, 'k', { fold: {} }).open, true, 'a branch with work going on opens by itself');
  assert.equal(Board.stepTree(temp, 'k', { fold: { k: false } }).open, false, 'and folds by hand');
});

test('board: more than four under one branch stack into a pile 「+N」 until it is fanned out; layouts place every row', () => {
  const kids = Array.from({ length: 6 }, (_, i) => ({ key: 'd' + i, label: '方向' + i, state: i === 0 ? 'doing' : 'todo', ...(i === 2 ? { best: true } : {}) }));
  const st = { name: '试「温度」', state: 'doing', tree: kids };
  const rows = Board.treeRows(kids, 'k', {});
  assert.deepEqual(rows.map(r => r.pile ? '+' + r.pile : r.node.label), ['方向0', '方向1', '方向2', '+3']);
  assert.equal(Board.treeRows(kids, 'k', { pile: { k: true } }).length, 6);
  assert.match(Board.treeSummary(kids).text, /^6 路 · 1 在跑 · 最好：方向2$/);
  const floors = [{ id: 'f1', name: '研究层', template: 'research', steps: { title: '第 1 轮', steps: [st, { name: '定下一轮', state: 'todo' }] } }];
  for (const layout of [Board.columnLayout, Board.mapLayout]) {
    const lay = layout(floors, { name: 'p' }, { fold: {}, pile: {} });
    const subs = lay.nodes.filter(n => n.kind === 'sub' || n.kind === 'pile');
    assert.equal(subs.length, 4);
    assert.ok(lay.edges.some(e => e.best), 'the best direction\'s branch is gold');
    const ys = lay.nodes.filter(n => n.kind === 'sub' || n.kind === 'pile' || n.kind === 'leaf').map(n => [n.x, n.y]);
    assert.equal(new Set(ys.map(p => p.join(','))).size, ys.length, 'no two rows on top of each other');
    const folded = layout(floors, { name: 'p' }, { fold: { 'f:f1|试「温度」': false } });
    assert.equal(folded.nodes.filter(n => n.kind === 'sub').length, 0);
    assert.equal(layout(floors.concat({ id: 'f2', name: '写作层', steps: { steps: [{ name: 'x', state: 'todo' }] } }), {}, { focus: 'f2' }).nodes.filter(n => n.kind === 'floor').length, 1, '聚焦: one floor');
  }
});
