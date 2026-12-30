'use strict';
// 工作流面板（renderer/workflow-pane.js，UI-3）：三列拓扑只来自真实账目、选中一个节点检查器跟着换并回调、证据链复用 swarm-figures.js。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDom } = require('./fake-dom');
const { snapshot } = require('./pane-floors');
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

test('the three columns hold who is really there: the lead, an agent a lane, and the tools somebody used or holds', () => {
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

test('it draws them, with a wire for every call and the counts in the head', () => {
  const { host } = mounted();
  assert.equal(host.querySelectorAll('.wp-col').length, 3);
  assert.equal(host.querySelectorAll('.wp-node.is-lead').length, 1);
  assert.equal(host.querySelectorAll('.wp-node.is-agent').length, 3, 'the finished fold away');
  assert.equal(host.querySelectorAll('.wp-node.is-tool').length, 6);
  assert.match(host.querySelector('.wp-title').textContent, /刹车5 个执行员 · 6 个工具/);
  assert.ok(host.querySelectorAll('.wp-wire').length >= 6);
  host.querySelector('.wp-more').click();
  assert.equal(host.querySelectorAll('.wp-node.is-agent').length, 5);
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
  host.querySelector('.wp-more').click();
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
  button('拓扑').click();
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
