'use strict';
const test = require('node:test'), assert = require('node:assert');
const { note, KEEP } = require('../src/step-trail');

test('a room notes each change of step once, with its time', () => {
  const doc = { step: 'draft', status: 'running' };
  note(doc, 1); note(doc, 2); doc.step = 'review'; note(doc, 3); doc.status = 'done'; note(doc, 4);
  assert.deepEqual(doc.trail, [{ at: 1, step: 'draft', status: 'running' }, { at: 3, step: 'review', status: 'running' }, { at: 4, step: 'review', status: 'done' }]);
  const lab = { status: 'running', rounds: [{ n: 1, step: 'change' }] };
  note(lab, 1); lab.rounds[0].step = 'run'; note(lab, 2); lab.rounds.push({ n: 2, step: 'change' }); note(lab, 3);
  assert.deepEqual(lab.trail.map(x => [x.round, x.step, x.at]), [[1, 'change', 1], [1, 'run', 2], [2, 'change', 3]]);
});

test('the trail stays bounded and an empty room writes nothing', () => {
  assert.equal(note({}, 1).trail, undefined);
  const s = {};
  for (let i = 0; i < KEEP + 5; i++) { s.step = 's' + i; note(s, i); }
  assert.equal(s.trail.length, KEEP);
  assert.equal(s.trail.at(-1).step, 's' + (KEEP + 4));
});
