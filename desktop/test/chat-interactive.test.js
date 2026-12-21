'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore } = require('../src/project-store');
const { clean, calculate } = require('../src/renderer/chat-interactive');
const { coordinatorPrompt, parseCoordinatorOutput } = require('../src/coordinator');
const { updateLiveMetrics } = require('../src/live-metrics');
const { readMetrics } = require('../src/machine');
const item = { label: '种子', min: 1, max: 8, value: 3, step: 1 };
const spec = { title: '训练预算', kind: 'product', items: [item, { ...item, label: '轮数' }], unit: '次' };
const parse = (interactive, other) => parseCoordinatorOutput('<<<REPLY\n先试算。\nREPLY>>>\n<<<COORD_JSON\n'
  + JSON.stringify({ action: 'answer', interactive, ...other }) + '\nCOORD_JSON>>>');

test('coordinator panels survive persistence and cannot carry commands or be supplied by user messages', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-widgets-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'project.json');
  const store = new ProjectStore(file);
  assert.match(coordinatorPrompt({ projectName: 'p', userMessage: '估算' }), /"interactive"/);
  const { interactive, reply } = parse({ ...spec, say: '/start', formula: 'x()', html: '<script>' });
  assert.deepEqual(interactive, clean(spec));
  assert.equal(reply, '先试算。');
  assert.equal(parse(spec, { action: 'create_request' }).interactive, undefined);
  assert.equal(store.appendMessage('/p', { role: 'user', text: 'x', interactive }).interactive, undefined);
  const m = store.appendMessage('/p', { role: 'coordinator', text: reply, interactive });
  assert.deepEqual(new ProjectStore(file).get('/p').messages.find(x => x.id === m.id).interactive, interactive);
});
test('invalid inputs leave the reply intact, multi-select and calculation accept only typed options', () => {
  for (const bad of [{ kind: 'eval' }, { items: Array(6).fill(item) }, ...[null, { step: 0 }, { min: -1 }, { max: 2 }, { value: 1.1 }, { value: '4' }]
    .map(changes => ({ items: [item, changes && { ...item, ...changes }] }))]) {
    const decision = parse({ ...spec, ...bad });
    assert.equal(decision.reply, '先试算。');
    assert.equal(decision.interactive, null);
  }
  assert.equal(clean({ ...spec, kind: 'select', items: [{ label: '耗时', checked: true }, { label: '成本', checked: 1 }] }).items[1].checked, false);
  assert.equal(calculate('select', [true, false, true]), 2);
  assert.equal(calculate('sum', [2, 3, 12]), 17);
  assert.equal(calculate('product', [2, 3, 12]), 72);
});
test('sampling time is thinned with the measured point, preserving paired values for figures', () => {
  const now = 1800000000000;
  const loss = Array.from({ length: 1000 }, (_, i) => [i, -i, now + i]);
  const data = readMetrics(JSON.stringify({ metrics: { score: 1 }, curves: { loss, score: [[0, 2], [1, 4, 50]] } }));
  assert.ok(data.curves.loss.length < loss.length);
  assert.deepEqual(data.curveTimes.loss, data.curves.loss.map(([step]) => now + step));
  assert.ok(data.curves.loss.every(p => p.length === 2));
  assert.equal(data.curveTimes.score, undefined);
  const prev = updateLiveMetrics(null, 'step 1 loss=0.9', { now });
  const live = updateLiveMetrics(prev, 'step 1 loss=0.9\nstep 2 loss=0.8', { now: now + 5000 });
  assert.deepEqual(live.series.loss, [[1, 0.9, now], [2, 0.8, now + 5000]]);
});
