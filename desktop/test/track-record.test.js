'use strict';
// 按你的实际成绩派活 (track-record.js, costs.recommend, 2026-12-22)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const costs = require('../src/costs');
const { Cells } = require('../src/score-cells');
const { value, standing, muchWorse, withReactions, results, TrackRecord } = require('../src/track-record');
const { ModelChoices } = require('../src/model-choices');
const { proof } = require('../src/renderer/module-figure');

const OPUS = { provider: 'claude', model: 'opus' }, SOL = { provider: 'codex', model: 'gpt-6.2-sol' };
const NEON = { provider: 'antigravity', model: 'gemini-4-neon-high' }, FLASH = { provider: 'deepseek', model: 'deepseek/deepseek-flash' };
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-track-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
let made = 0;
// rows: [job, kind, difficulty, good, of, more]
function cellsOf(t, rows) {
  const cells = new Cells(path.join(temp(t), 'cells.json'));
  for (const [job, kind, difficulty, good, of, more = {}] of rows) for (let i = 0; i < of; i++) {
    cells.observe('p', 'r' + made++, [{ folder: 'm', score_kind: kind, difficulty,
      performance: [{ ...job, role: 'write', version: 1, first: i < good ? 'success' : 'failure', accepted: 'unknown', ...more }] }]);
  }
  return cells;
}
const module_ = { name: 'x', score_kind: 'ui', difficulty: 'normal', fixed_dispatch: [], dispatch: { write: OPUS, review: NEON } };
const pick = (cells, mode = 'balanced') => costs.recommend(module_, [OPUS, SOL, NEON, FLASH], cells, mode);

test('one that keeps failing is replaced, even by one with a short or only related record, and the reason is kept', t => {
  const short = pick(cellsOf(t, [[OPUS, 'ui', 'normal', 0, 20], [SOL, 'ui', 'normal', 2, 2]]));
  assert.equal(short.write.provider, 'codex');
  assert.deepEqual(short.moves.write, { from: OPUS, to: SOL, why: 'better', was: { n: 20, good: 0 }, now: { n: 2, good: 2 } });
  assert.equal(pick(cellsOf(t, [[OPUS, 'ui', 'normal', 2, 10], [SOL, 'ui', 'hard', 10, 10], [SOL, 'logic', 'normal', 20, 20]])).write.provider, 'codex');
});

test('a difference that may be luck moves nothing', t => {
  for (const rows of [
    [[OPUS, 'ui', 'normal', 1, 3], [SOL, 'ui', 'normal', 2, 3]],
    [[OPUS, 'ui', 'normal', 3, 3], [SOL, 'ui', 'normal', 3, 3]],
    [[OPUS, 'ui', 'normal', 9, 10], [SOL, 'ui', 'normal', 6, 10]],
    [],
  ]) {
    const out = pick(cellsOf(t, rows));
    assert.deepEqual(out.write, OPUS);
    assert.equal(out.moves, undefined);
  }
});

test('about as good and cheaper wins, but not under 质量优先; an AI that is slow and rewrites a lot here is not cheap', t => {
  const rows = more => [[OPUS, 'ui', 'normal', 15, 15, { minutes: 10, writes: 1 }], [FLASH, 'ui', 'normal', 15, 15, more]];
  const out = pick(cellsOf(t, rows({ minutes: 10, writes: 1 })));
  assert.equal(out.write.provider, 'deepseek');
  assert.equal(out.moves.write.why, 'cheaper');
  assert.deepEqual(pick(cellsOf(t, rows({ minutes: 10, writes: 1 })), 'quality').write, OPUS);
  assert.deepEqual(pick(cellsOf(t, rows({ minutes: 60, writes: 3 }))).write, OPUS);
});

test('what the person did afterwards counts: sent back or rolled back is a failure, a later change takes a little off', t => {
  const ok = { first: 'success' };
  assert.equal(value(ok), 1);
  assert.equal(value({ ...ok, rejected: true }), 0);
  assert.equal(value({ ...ok, reverted: true }), 0);
  assert.equal(value({ ...ok, tweaks: 1 }), 0.85);
  assert.equal(value({ ...ok, tweaks: 9 }), 0.7);
  assert.equal(value({ first: 'unknown', rejected: true }), null);

  const cells = new Cells(path.join(temp(t), 'cells.json'));
  const state = { decisions: [{ kind: 'accept', status: 'answered', chosen: 1, module: 0 }, { kind: 'accept', status: 'waiting', chosen: null, module: 1 }],
    tweaks: [{ module: 1 }, { module: 1 }],
    modules: [0, 1].map(index => ({ index, folder: 'm' + index, score_kind: 'ui', difficulty: 'normal',
      performance: [{ ...OPUS, role: 'write', version: 1, first: 'success', accepted: 'success' }] })) };
  const rows = () => cells.recent().map(value);
  cells.observe('p', 'r', withReactions(state));
  assert.deepEqual(rows(), [0, 0.7]);
  cells.revert('p', 'r', [state.modules[1]]);
  assert.deepEqual(rows(), [0, 0]);
  cells.observe('p', 'r', withReactions({ modules: state.modules }));   // the older cards are gone from the state: still remembered
  assert.deepEqual(rows(), [0, 0]);
  assert.deepEqual(results(cells)['write/ui'], { 'claude|opus': { n: 2, good: 0 } });
});

test('an old record that only gains details keeps its date', t => {
  let now = 1e12;
  const cells = new Cells(path.join(temp(t), 'cells.json'), () => now);
  const seen = more => cells.observe('p', 'r', [{ folder: 'm', score_kind: 'ui', difficulty: 'normal',
    performance: [{ ...OPUS, role: 'write', version: 1, first: 'success', accepted: 'unknown', ...more }] }]);
  seen({});
  now += 5000;
  seen({ minutes: 4, writes: 1 });
  assert.deepEqual(cells.recent().map(r => [r.at, r.minutes]), [[1e12, 4]]);
});

test('records of writing never speak for build work, nor the other way round', t => {
  const cells = cellsOf(t, [[OPUS, 'chapter', 'normal', 0, 9]]);
  assert.equal(standing(cells, { kind: 'ui', difficulty: 'normal', role: 'write' }, OPUS).weight, 0);
  assert.equal(standing(cells, { kind: 'chapter', difficulty: 'normal', role: 'write' }, OPUS).n, 9);
  assert.deepEqual(results(cells), {});
});

test('a habit is only questioned when it is much worse here, once; leaving it holds until the person chooses it again', t => {
  const cells = cellsOf(t, [[OPUS, 'ui', 'normal', 2, 12], [SOL, 'ui', 'normal', 11, 12], [NEON, 'ui', 'normal', 9, 12]]);
  const of = job => standing(cells, { kind: 'ui', difficulty: 'normal', role: 'write' }, job);
  assert.equal(muchWorse(of(OPUS), of(SOL)), true);
  assert.equal(muchWorse(of(NEON), of(SOL)), false);

  let now = 1e12;
  const dir = temp(t), file = path.join(dir, 'track.json');
  const track = new TrackRecord(file, () => now), choices = new ModelChoices(path.join(dir, 'choices.json'), { now: () => now });
  for (let i = 0; i < 2; i++) choices.record({ role: 'write', kind: 'ui', from: SOL, to: OPUS });
  const left = (...a) => track.left(...a, choices.lastChange(a[0], a[1]));
  now += 1000;
  assert.equal(track.asked('write', 'ui', 'claude'), false);
  track.answer('write', 'ui', 'claude', 'switch');
  assert.equal(new TrackRecord(file).asked('write', 'ui', 'claude'), true);
  assert.equal(left('write', 'ui', 'claude'), true);
  assert.equal(choices.policyLines({}, 4).length, 1);
  assert.equal(choices.policyLines({}, 4, left).length, 0);
  now += 1000;
  choices.record({ role: 'write', kind: 'ui', from: SOL, to: OPUS });
  assert.equal(left('write', 'ui', 'claude'), false);
  track.answer('write', 'ui', 'claude', 'keep');
  assert.equal(left('write', 'ui', 'claude'), false);
});

test('the reason stays on the card only while the module is with that AI, and says the numbers', t => {
  const track = new TrackRecord(path.join(temp(t), 'track.json'));
  track.moved('r', [{ folder: 'm', role: 'write', from: OPUS, to: SOL, why: 'better', was: { n: 10, good: 2 }, now: { n: 8, good: 7 } }]);
  const outline = write => ({ modules: [{ folder: 'm', dispatch: { write, review: NEON } }] });
  const move = track.why('r', outline(SOL)).m.write;
  assert.deepEqual(track.why('r', outline(OPUS)), {});
  assert.deepEqual(proof(move, '界面', 'Claude'), { text: '8 次成 7', brief: '按成绩换的：它 8 次成 7，Claude 10 次成 2',
    words: '界面类的活，按成绩换的：它在你这里做过 8 次、做好 7 次，原定的 Claude 做过 10 次、做好 2 次' });
});
