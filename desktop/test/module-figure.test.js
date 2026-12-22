'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const figure = require('../src/renderer/module-figure');

const where = score => figure.arcs(score).list.map(a => [a.id, a.from, a.to, a.cut]);

test('the ring lays the reasons end to end, and what takes points away over the end', () => {
  assert.deepEqual(where({ points: 5, items: [{ id: 'reason', points: 3 }, { id: 'after', points: 1 }] }),
    [['base', 0, 1, false], ['reason', 1, 4, false], ['after', 4, 5, false]]);
  assert.deepEqual(where({ points: 3, items: [{ id: 'reuse', points: -1 }, { id: 'risk', points: 3 }] }),
    [['base', 0, 1, false], ['risk', 1, 4, false], ['reuse', 3, 4, true]]);
  assert.deepEqual(where({ points: -2, items: [{ id: 'reuse', points: -1 }, { id: 'chore', points: -2 }] }),
    [['base', 0, 1, false], ['reuse', 0, 1, true]], 'never below nothing');
});

test('the ring holds the highest score there is', () => {
  const all = [3, 3, 2, 2, 1, 1].map((points, i) => ({ id: 'x' + i, points }));
  const { list, span } = figure.arcs({ points: 13, items: all });
  assert.equal(span, 13);
  assert.equal(list.at(-1).to, 13);
  assert.equal(figure.arcs({ points: 1, items: [] }).span, 8);
});

test('the page draws exactly the icons the outline allows, and has words for every reason of the formula', () => {
  const py = name => fs.readFileSync(path.join(__dirname, '..', '..', 'super_agent', name), 'utf8');
  const allowed = [.../OPTION_ICONS = \(([^)]*)\)/.exec(py('outline_plans.py'))[1].matchAll(/'(\w+)'/g)].map(m => m[1]);
  assert.deepEqual([...figure.ICONS].sort(), allowed.sort());
  for (const icon of allowed) assert.ok(py('local_planner.py').includes(icon));
  const score = py('local_score.py');
  for (const id of Object.keys(figure.POINTS).filter(id => id !== 'base')) assert.ok(score.includes("'" + id + "'"), id);
});
