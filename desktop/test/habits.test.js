'use strict';
// The team's rules grown from what the user keeps asking for (src/habits.js). No Electron, no AI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const habits = require('../src/habits');

function store() {
  return new habits.HabitStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'habits-')), 'habits.json'));
}

test('similar wishes are recognised, different ones are not', () => {
  assert.ok(habits.similarity('写明只存在这台电脑上', '要写明数据只存在这台电脑上') >= 0.5);
  assert.ok(habits.similarity('按钮太小了', '金额要保留两位小数') < 0.2);
});

test('a wish is offered once it comes up on two occasions, and never again once answered', () => {
  const s = store();
  s.note('金额要保留两位小数', 'adopt', 'req1');
  s.note('金额要保留两位小数呀', 'adopt', 'req1');   // the same moment of the same request: still one occasion
  assert.equal(s.suggestion(), null);
  s.note('金额少了一位，要保留两位小数', 'reject', 'req1');   // planning, then acceptance: two occasions
  const offer = s.suggestion();
  assert.equal(offer.times, 2);
  assert.equal(offer.text, '金额少了一位，要保留两位小数');
  s.keep('金额保留两位小数', offer.key);
  assert.deepEqual(s.rules, ['金额保留两位小数']);
  assert.equal(s.suggestion(), null);
  s.note('金额要两位小数', 'reject', 'req2');
  assert.equal(s.suggestion(), null, 'already a rule');
  s.note('按钮要大一点', 'reject', 'req2');
  s.note('按钮要再大一点', 'revise', 'req3');
  const second = s.suggestion();
  s.dismiss(second.key);
  assert.equal(s.suggestion(), null, 'waved away: not asked again');
  s.removeRule('金额保留两位小数');
  assert.deepEqual(new habits.HabitStore(s.file).rules, []);
  assert.equal(new habits.HabitStore(s.file).suggestion(), null, 'a rule taken away is not offered again');
  assert.throws(() => s.keep('  ', null), habits.HabitError);
  s.note('ab', 'reject', 'x');   // too short to mean anything
  assert.equal(s.notes.some(n => n.text === 'ab'), false);
});
