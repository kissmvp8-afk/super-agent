'use strict';
// The 15th CartPole run (main 78fa944): a plan not taken read 「Zoo 参数 最低的评估平均回报」 with a space where the seed count was,
// the results table set in bold a metric every round had the same of and one no threshold points a way for, the writing floor's
// facts listed 439.68600000000004 and one number under two names, the whiteboard cut the project's name in the middle of the web,
// and a step's model name lost its last letters.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const paper = require('../src/paper');
const fork = require('../src/research-fork');
const Board = require('../src/renderer/board.js');

test('1. a 避坑 is a line of its own on the Memory page, whole, and no strip over the message box (moved 2026-12-26)', () => {
  const read = name => fs.readFileSync(path.join(__dirname, '../src/renderer', name), 'utf8');
  assert.match(read('memory-page.js'), /make\('li', 'mem-entry mem-pit'\)/);
  assert.doesNotMatch(read('memory-page.css'), /\.mem-pit[^{]*\{[^}]*(nowrap|line-clamp)/, 'said whole');
  for (const name of ['app.js', 'index.html', 'water.css', 'newcomer.css']) assert.doesNotMatch(read(name), /memory-line|gotcha-chip/, name);
});

test('2. a metric\'s short name leaves no space where the seed count was cut next to Chinese', () => {
  const c = { done: true, passed: false, total: 3, met: 1, metrics: { k: 103.1 } };
  const said = label => fork.result(c, { key: 'k', label, target: 400, op: '>=' });
  assert.equal(said('Zoo 参数 5 个种子中最低的评估平均回报'), 'Zoo 参数最低的评估平均回报 103.1 没过，3 项门槛过了 1 项');
  assert.match(said('最低回报（5 个种子）'), /^最低回报 103\.1/);
  assert.match(said('min return (5 seeds) eval'), /^min return eval 103\.1/);   // Latin words keep their space
});

test('3. the results table sets in bold only a gated metric the rounds differ on', () => {
  const exp = { name: 'CartPole', thresholds: [{ key: 'zoo_min_return', label: '最低回报', op: '>=', target: 475 }], rounds: [
    { n: 0, metrics: { zoo_min_return: 188.4, env_steps_budget: 30000, zoo_seeds: 5 } },
    { n: 1, metrics: { zoo_min_return: 493.8, env_steps_budget: 30000, zoo_seeds: 5 } },
  ] };
  const { md } = paper.tables(exp, s => s, false);
  const bold = md.split('\n').filter(l => l.includes('**'));
  assert.equal(bold.length, 1, md);
  assert.match(bold[0], /493\.8/);
  // the same in every round: no best
  const same = paper.tables({ ...exp, rounds: exp.rounds.map(r => ({ ...r, metrics: { ...r.metrics, zoo_min_return: 500 } })) }, s => s, false).md;
  assert.ok(!same.includes('**'), same);
});

test('4. the writing floor\'s facts print the table\'s numbers and one number under two names once', () => {
  const state = { request: 'q', folder: '/p', goal: 'CartPole', status: 'done',
    roadmap: { thresholds: [{ key: 'zoo_min_return', label: '最低回报', op: '>=', target: 475, unit: '' }] },
    rounds: [{ n: 2, step: 'decided', verdict: [{ key: 'zoo_min_return', pass: true }],
      data: { metrics: { zoo_min_return: 493.77, zoo_mean_return: 439.69, zoo_eval_mean: 439.68600000000004 } } }] };
  const floors = { room: () => [{ template: 'research', name: 'CartPole', floor: 'r' }], floor: () => ({ requests: ['q'] }) };
  const data = paper.evidence(floors, '/p', 'w', { get: () => state });
  const text = Object.values(data.facts).join('\n');
  assert.doesNotMatch(text, /439\.6860000/);
  assert.equal((text.match(/439\.69/g) || []).length, 1, text);
  // a fact a chapter already cites keeps its number and its place
  const cited = Object.entries(data.factMap).concat([['round:q:2:zoo_eval_mean', 'F9']]);
  const again = paper.evidence(floors, '/p', 'w', { get: () => state }, { factMap: Object.fromEntries(cited) });
  assert.match(again.facts.F9, /439\.686/);
  assert.doesNotMatch(again.facts.F9, /439\.6860000/);
});

test('5. the project in the middle of the web is as wide as its name needs, and a longer one takes two lines', () => {
  const floor = id => ({ id, name: id, template: 'research', steps: { steps: [{ name: '基线', state: 'done' }] } });
  const rootOf = name => Board.webLayout([floor('a'), floor('b')], { name }).nodes.find(n => n.kind === 'root');
  assert.equal(rootOf('p').w, 176);
  const long = rootOf('PPO 在 CartPole-v1 上的超参数对比');
  assert.ok(long.w > 176 && long.w <= 260, String(long.w));
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/board-float.css'), 'utf8');
  assert.match(css, /\.wb-map\.is-web \.wb-node\.k-root > \* \{ grid-column: 1; \}/);
  assert.match(css, /-webkit-line-clamp: 2/);
});

test('6. a step\'s small badge leaves its model name a few more pixels', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/step-flow.css'), 'utf8');
  assert.match(css, /\.sf-run\.is-small \.sf-model \{ padding: 2px 6px; \}/);
});

test('7. no --stage-rail is left that nothing reads', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/renderer/room.css'), 'utf8');
  assert.doesNotMatch(css, /--stage-rail/);
});

test('8. opening the board loads the floors again, so a change made while it was away shows', () => {
  const app = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const open = app.slice(app.indexOf('function openBoard()'), app.indexOf('function closeBoard()'));
  assert.match(open, /loadFloors\(\)/);
});
