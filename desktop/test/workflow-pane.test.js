'use strict';
// 工作流面板（renderer/workflow-pane.js）：分叉流程图只来自真实账目、选中一个节点检查器跟着换并回调、证据链复用 swarm-figures.js。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDom } = require('./fake-dom');
const { snapshot, forked, serial, worlds } = require('./pane-floors');
const pane = require('../src/renderer/workflow-pane');

function mounted(callbacks = {}) {
  const env = createDom(), picked = [], host = env.document.createElement('div');
  env.document.body.append(host);
  for (const f of ['tool-words.js', 'renderer/step-flow.js', 'renderer/collaboration.js', 'renderer/workflow-pane.js']) env.run(f);
  const figures = [];
  env.window.SwarmFigures = { create: o => { const f = { tabs: o.tabs, shown: [], stopped: 0, open: o.open, show(slot, item) { f.shown.push(item.room.id); slot.textContent = '论断反查 ' + item.room.id; }, stop() { f.stopped++; } }; figures.push(f); return f; } };
  const view = env.window.WorkflowPane.mount(host, { nameOf: id => ({ claude: 'Claude', codex: 'Codex' })[id], onSelectNode: t => picked.push(t), ...callbacks });
  view.update(snapshot());
  return { env, host, view, picked, figures, node: id => host.querySelectorAll('.wp-node').find(n => n.dataset.id === id) };
}

test('the flow holds who is really there: the lead, an agent a lane, and the tools somebody used or holds', () => {
  const t = pane.topology(snapshot());
  assert.deepEqual(t.agents.map(a => a.name + ' ' + a.state), ['实验 wait', '导出 working', '研究层 working', '登录 done', '方法 done']);
  assert.deepEqual(t.tools.map(x => x.kind).sort(), ['experts', 'files', 'github', 'machine', 'papers', 'web']);
  const count = (from, to) => t.edges.find(e => e.from === from && e.to === to);
  assert.equal(count('r1|module:0', 'tool:web').count, 2);
  assert.equal(count('r1|module:0', 'tool:files').count, 3);
  assert.equal(count('r1|module:1', 'tool:files').count, 4);
  assert.equal(count('r1|module:1', 'tool:web'), undefined, 'nothing it did not do');
  assert.equal(count('e1|main', 'tool:machine:m').note, '正在用');
  assert.equal(t.tools.find(x => x.kind === 'machine').sub, 'RTX 4090 · 1/2 在用');
  assert.equal(t.perHour, 2, 'only the calls of the last hour');
  assert.equal(t.active, 2);
  assert.deepEqual(pane.topology({ floors: [] }).tools, [], 'a project with nothing in it shows no tools');
});

test('it draws them a task at a time, with the counts in the head', () => {
  const { host, view } = mounted();
  assert.equal(host.querySelectorAll('.wp-node.is-lead').length, 1);
  assert.equal(host.querySelectorAll('.wp-node.is-agent').length, 5, 'a direction that is done stays beside the one still going');
  assert.equal(host.querySelectorAll('.wp-node.is-tool').length, 6);
  assert.match(host.querySelector('.wp-title').textContent, /刹车5 个执行员 · 6 个工具/);
  assert.ok(host.querySelectorAll('.wp-wire').length >= 6);
  assert.equal(host.querySelector('.wp-more'), null);
  const done = snapshot();
  Object.assign(done.floors[0].rooms[0], { done: true, running: false });
  done.floors[0].rooms[0].collaboration.calls = [];
  done.floors[0].rooms[0].collaboration.lanes[1].status = 'done';
  view.update(done);
  assert.equal(host.querySelectorAll('.wp-node.is-agent').length, 3, 'a task that is over folds away whole');
  host.querySelector('.wp-more').click();
  assert.equal(host.querySelectorAll('.wp-node.is-agent').length, 5);
});

const flowOf = snap => pane.topology({ now: Date.parse('2026-12-30T10:00:00Z'), ...snap });
test('three plans side by side: one way each with its own step, model, effort and number, and one place they come together', () => {
  const { groups: [g] } = flowOf({ floors: [forked()] });
  assert.equal(g.head.name, '研究层 · 第 2 轮');
  assert.deepEqual(g.members.map(m => [m.id, m.model, m.effort || null, m.state, m.metric || null]), [
    ['q|fork:r2c0', 'claude-opus-5-6', 'high', 'working', null], ['q|fork:r2c1', 'gpt-6.3-astra', 'medium', 'working', 'mAP 0.742'], ['q|fork:r2c2', 'gemini-4-neon', null, 'done', 'mAP 0.761，全部达标']]);
  assert.deepEqual(g.members[0].steps.map(s => s.name + ' ' + s.state), ['改配置 done', '审改动 doing', '跑训练 todo', '写结论 todo', '挑毛病 todo']);
  assert.deepEqual([g.gather.name, g.gather.state, g.gather.sub], ['按门槛择优', 'todo', '1 / 3 路交回']);
  const after = flowOf({ floors: [forked({ over: true })] }).groups[0];
  assert.deepEqual([after.gather.state, after.gather.sub], ['done', '采用「更强的数据增强」']);
  assert.deepEqual(after.members[1].steps.map(s => s.state), ['done', 'done', 'failed', 'todo', 'todo']);
});

test('a direction and the place they meet are picked like any node: the inspector and the pane beside follow', () => {
  const { host, node, view, picked } = mounted();
  view.update({ project: { name: '识别' }, floors: [forked({ over: true })] });
  const way = node('q|fork:r2c2');
  assert.equal(way.querySelector('.wp-badge').textContent, '采用');
  assert.match(way.querySelector('.wp-node-now').textContent, /mAP 0\.761/);
  assert.equal(way.querySelectorAll('.wp-track .is-done').length, 5);
  assert.equal(way.querySelector('.wp-node-effort'), null, 'no effort on record, none shown');
  node('q|fork:r2c0').click();
  assert.deepEqual([picked.at(-1).lane, picked.at(-1).round, picked.at(-1).stepKey], ['fork:r2c0', 2, 'fork:0']);
  assert.match(host.querySelector('.wp-side').textContent, /加大输入分辨率.*claude-opus-5-6.*思考强度 高.*改配置做完了.*输入改到 960，批量减半.*mAP 0\.733.*汇入按门槛择优/s);
  assert.equal(host.querySelectorAll('.wp-wire.is-on').length, 2, 'from the task and on to where it is weighed');
  node('q|gather:fork:2').click();
  assert.equal(picked.at(-1).request, 'q');
  assert.match(host.querySelector('.wp-side').textContent, /按门槛择优.*采用「更强的数据增强」.*来自加大输入分辨率/s);
});

test('a task done in order is one wide card with its steps as dots and the one it is on; every step is in the inspector', () => {
  const { host, node, view, picked } = mounted();
  view.update({ project: { name: '识别' }, floors: [serial()] });
  const card = node('z|main');
  assert.equal(card.querySelector('b').textContent, '实验层');
  assert.equal(host.querySelectorAll('.wp-node.is-step').length, 0, 'no card a step');
  assert.deepEqual(card.querySelectorAll('.wp-track i').map(i => i.className), ['is-done', 'is-done', 'is-done', 'is-doing', 'is-todo', 'is-todo', 'is-todo']);
  assert.equal(card.querySelector('.wp-node-now').textContent, '跑训练');
  assert.ok(parseFloat(card.style.getPropertyValue('--w')) >= 264);
  card.click();
  const line = name => host.querySelectorAll('.wp-side button.wp-step-line').find(l => l.querySelector('b').textContent === name);
  assert.deepEqual(host.querySelectorAll('.wp-step-line b').map(b => b.textContent).slice(0, 5), ['定路线图', '改配置', '审改动', '跑训练', '写结论']);
  line('改配置').click();
  assert.equal(picked.at(-1).stepKey, 'step:change');
  assert.match(host.querySelector('.wp-side').textContent, /改配置.*Codex · gpt-6\.3-astra.*思考强度 高.*学习率降到 0\.001/s);
  assert.equal(host.querySelectorAll('.wp-effort-bars .is-on').length, 3);
  assert.equal(node('z|main').getAttribute('aria-pressed'), 'true', 'its task stays lit');
  assert.equal(view.selectNode({ request: 'z' }, { silent: true }), true);
  assert.equal(view.selected.id, 'z|main', 'a task is its worker, not one of the hands on it');
});

test('the columns are real px: never pressed under their width, wider where there is room, and a floor nobody is on is one short line', () => {
  const waiting = { id: 'n', name: '写作层', template: 'writing', state: 'active', tickets: [], rooms: [{ id: 'n1', text: '写论文' }] };
  const t = flowOf({ floors: [forked(), serial(), waiting], worlds }), at = room => pane.layout(t, t.groups, { room });
  const tight = at(300), wide = at(1600), w = (l, id) => l.at.get(id).w;
  assert.deepEqual(['lead', 'q|fork:2|head', 'q|fork:r2c0', 'q|gather:fork:2', 'z|main', 'n1|main'].map(id => w(tight, id)), [148, 148, 280, 132, 264, 176]);
  assert.deepEqual([tight.at.get('n1|main').h, tight.gap, wide.gap, w(wide, 'q|fork:r2c0')], [44, 44, 56, 310]);
  assert.ok(tight.width > 300, 'it scrolls instead');
  for (const l of [tight, wide]) for (const e of l.wires) assert.ok(l.at.get(e.from).x + l.at.get(e.from).w + 44 <= l.at.get(e.to).x, e.from + ' → ' + e.to);
  const boxes = [...tight.at.values()];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'no card on another')));
  // on its own, a task takes the room there is, up to 340
  const one = flowOf({ floors: [serial()] }), alone = room => pane.layout(one, one.groups, { room }).at.get('z|main').w;
  assert.deepEqual([alone(300), alone(1600)], [264, 340]);
  assert.equal(tight.at.get('world:world-1').h, 64, 'three lines of a 平行世界 have their height');
  const { host, view, node } = mounted();
  view.update({ floors: [waiting] });
  assert.match(node('n1|main').className, /is-idle/);
  assert.equal(node('n1|main').querySelector('.wp-node-line'), null);
  assert.equal(host.querySelector('.wp-names'), null);
});

test('「详情」 opens and shuts the inspector; in the upper frame of 三框 it starts shut, and 平行世界 opens it', () => {
  const plain = mounted();
  const press = m => m.host.querySelector('.wp-detail');
  assert.equal(press(plain).getAttribute('aria-pressed'), 'true');
  press(plain).click();
  assert.equal(plain.host.querySelector('.wp-side'), null);

  const asked = [], { env, host, view, node, picked } = mounted({ controls: n => { asked.push(n.id); return null; } }), frame = env.document.createElement('div');
  frame.id = 'ws-workflow';
  env.document.body.append(frame);
  frame.append(host);
  view.update(snapshot({ worlds }));
  assert.equal(host.querySelector('.wp-side'), null, 'moved into the frame, it is put away');
  assert.equal(press({ host }).getAttribute('aria-pressed'), 'false');
  node('r1|module:1').click();
  assert.equal(picked.length, 1, 'the pane below is told all the same');
  assert.equal(host.querySelector('.wp-side'), null);
  press({ host }).click();
  assert.match(host.querySelector('.wp-side').textContent, /导出/);
  press({ host }).click();
  for (const [id, says] of [['world:world-1', /包邮吗/], ['worlds', /平行世界/], ['lead', /项目总管/], ['tool:experts', /愚公专家/], ['tool:machine:m', /实验室服务器/]]) {
    assert.equal(host.querySelector('.wp-side'), null);
    node(id).click();
    assert.match(host.querySelector('.wp-side').textContent, says, id + ' has no task below, so it is told of here');
    press({ host }).click();
  }
  assert.ok(asked.includes('lead') && !asked.some(id => /^(tool|world)/.test(id)), 'controls are asked for only where there is something to steer');
  view.selectNode('lead', { silent: true });
  assert.equal(host.querySelector('.wp-side'), null, 'only a click opens it');
  node('r1|module:1').click();
  assert.equal(host.querySelector('.wp-side'), null, 'a task leaves it shut');
});

test('an earlier round that only the history knows does not make this one a fork', () => {
  const snap = snapshot(), room = snap.floors[2].rooms[0];
  room.collaboration.lanes = [{ id: 'main', kind: 'main', status: 'working' }, ...[0, 1].map(i => ({ id: 'fork:r1c' + i, kind: 'fork', label: '旧方案 ' + i, provider: 'claude', status: 'done', past: true }))];
  const t = pane.topology(snap), g = t.groups.find(x => x.id === 'e1');
  assert.equal(g.kind, 'line');
  assert.equal(g.main.id, 'e1|main');
  assert.equal(t.home['e1|fork:r1c0'], 'e1|main');
});

test('平行世界 are a branch of their own off the lead, looked at here and opened in Memory', () => {
  const opened = [], { host, node, view } = mounted({ onOpenWorld: w => opened.push(w) });
  assert.equal(host.querySelector('.is-world'), null);
  view.update(snapshot({ worlds }));
  assert.match(node('world:world-1').textContent, /分支 1a2b3c4d来自「包邮吗」1 项实验 · 2 份设计/);
  assert.ok(host.querySelectorAll('.wp-wire').some(w => w.dataset.id === 'lead worlds'));
  node('world:world-1').click();
  assert.match(host.querySelector('.wp-side').textContent, /平行世界.*包邮吗.*1 项实验/s);
  host.querySelector('.wp-open').click();
  assert.deepEqual({ ...opened[0] }, { id: 'world-1', at: 123 });
});

test('cards put the compact model first and show only recorded effort', () => {
  const { host, view, node } = mounted({ nameOf: p => ({ codex: 'ChatGPT (Codex)', claude: 'Claude' })[p] });
  const snap = snapshot(), build = snap.floors[0].rooms[0].collaboration;
  Object.assign(build.calls[0], { model: 'gpt-6.3-astra', effort: 'high' });
  Object.assign(build.lanes[1], { model: 'gpt-6.3-astra', effort: 'low' });
  Object.assign(build.lanes[0], { model: 'claude-opus-5-6' });
  Object.assign(build.history[0], { model: 'claude-opus-5-6', effort: 'max' });
  Object.assign(snap.floors[2].rooms[0].collaboration.calls[0], { model: 'gemini-4-neon-high' });
  view.update(snap);
  const card = node('r1|module:1');
  assert.equal(card.querySelector('.wp-node-model').textContent, 'gpt-6.3-astra');
  assert.match(card.querySelector('.wp-node-meta').textContent, /gpt-6\.3-astra.*强度高/);
  assert.match(card.title, /ChatGPT \(Codex\) · gpt-6\.3-astra · 思考强度 高/);
  assert.match(card.getAttribute('aria-label'), /ChatGPT \(Codex\) · gpt-6\.3-astra · 思考强度 高/);
  card.click();
  assert.match(host.querySelector('.wp-side').textContent, /ChatGPT \(Codex\) · gpt-6\.3-astra.*思考强度 高/);
  assert.equal(host.querySelectorAll('.wp-effort-bars .is-on').length, 3);
  assert.equal(node('r1|module:0').querySelector('.wp-node-model').textContent, 'Opus 5.6');
  assert.match(node('r1|module:0').title, /claude-opus-5-6 · 思考强度 最高/);
  delete build.calls[0].effort;
  view.update(snap);
  assert.match(node('r1|module:1').title, /思考强度 低/);
  assert.equal(node('p1|chapter:1').querySelector('.wp-node-model').textContent, 'Claude');
  assert.equal(node('e1|main').querySelector('.wp-node-effort'), null);
  node('e1|main').click();
  assert.equal(host.querySelector('.wp-side-effort'), null);
});

test('picking a node turns the inspector to it, lights its wires and says where it is', () => {
  const { host, picked, node, view } = mounted();
  assert.equal(view.selected.id, 'p1|chapter:1', 'the one that waits for you, before anything is picked');
  assert.deepEqual(picked, [], 'and nobody is told of that');
  node('r1|module:1').click();
  assert.equal(picked.length, 1);
  assert.deepEqual({ ...picked[0] }, { id: 'r1|module:1', role: 'agent', kind: 'module', floor: 'b', template: 'build', request: 'r1', lane: 'module:1', module: 1, stepKey: 'module:1' });
  const side = host.querySelector('.wp-side').textContent;
  assert.match(side, /导出.*Agent · Codex · sol.*执行中.*开发层 · 记账软件.*跑命令/s);
  assert.match(side, /被调用项目总管1 次/);
  assert.match(side, /调用项目文件与命令4 次/);
  assert.match(side, /受写作层 委托办理中/);
  assert.equal(node('r1|module:1').getAttribute('aria-pressed'), 'true');
  assert.ok(host.querySelectorAll('.wp-wire.is-on').length >= 2);
  host.querySelectorAll('.wp-link').find(l => /项目文件/.test(l.textContent)).click();
  assert.equal(view.selected.id, 'tool:files', 'a line in the list goes to that node');
  assert.equal(view.selectNode({ floor: 'l' }, { silent: true }), true);
  assert.equal(view.selected.request, 'e1');
  assert.equal(picked.length, 2, 'silent tells nobody');
  assert.equal(view.selectNode('gone'), false);
});

test('a target says where a branch, a chapter or a seed is', () => {
  assert.deepEqual(pane.placeOf('fork:r3c1'), { round: 3, stepKey: 'fork:1' });
  assert.deepEqual(pane.placeOf('chapter:2'), { chapter: 2, stepKey: 'chapter:2' });
  assert.deepEqual(pane.placeOf('main'), {});
});

test('证据链 is the figure of swarm-figures.js in the same place, and only where there is evidence', () => {
  const opened = [], { host, view, figures } = mounted({ onOpenEvidence: x => opened.push(x.request) });
  const button = word => host.querySelectorAll('.wp-switch button').find(b => b.textContent === word);
  button('证据链').click();
  assert.equal(view.mode, 'evidence');
  assert.equal(host.querySelector('.wp-map'), null);
  assert.equal(figures[0].tabs.join(), 'claims');
  assert.deepEqual(figures[0].shown, ['p1']);
  figures[0].open('e1');
  assert.deepEqual(opened, ['e1']);
  view.update(snapshot({ project: { name: '新名字' } }));
  assert.equal(figures.length, 1, 'a refresh keeps the figure, and what was picked in it');
  button('流程').click();
  assert.equal(figures[0].stopped, 1);
  assert.ok(host.querySelector('.wp-map'));
  view.update(snapshot({ floors: snapshot().floors.slice(0, 1) }));
  assert.equal(host.querySelector('.wp-switch'), null, 'no paper, no switch');
  assert.equal(view.showEvidence(true), false);
});

test('the same news draws nothing, and destroy() leaves nothing behind', () => {
  const { host, view } = mounted(), was = host.querySelector('.wp-map');
  view.update(snapshot());
  assert.equal(host.querySelector('.wp-map'), was);
  view.destroy();
  assert.equal(host.children.length, 0);
  assert.equal(view.selected, null);
});

test('both panes stand on their own: no fixed element, no page API, and no saturated colour', () => {
  for (const name of ['workflow-pane', 'artifacts-pane']) {
    const file = ext => fs.readFileSync(path.join(__dirname, '../src/renderer', name + ext), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(file('.js'), /getElementById|superAgent|localStorage|\$\('/, name);
    for (const [hex] of file('.css').matchAll(/#[0-9a-f]{6}\b/gi)) assert.equal(new Set(hex.slice(1).match(/../g)).size, 1, name + ' ' + hex);
  }
});
