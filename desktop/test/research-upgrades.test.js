'use strict';
const test = require('node:test');
const assert = require('node:assert');
const proto = require('../src/research-protocol');
const { normalizeRoadmap, hypothesisOf } = require('../src/research');
const paperWork = require('../src/paper-work');
const machine = require('../src/machine');

test('the comparison with round 0 is said in plain words, and asks for more runs only when it cannot tell', () => {
  const one = proto.plainComparison(proto.compareAgainstBaseline([0.7], [0.8]), '成功率');
  assert.equal(one.tone, 'unsure');
  assert.ok(one.moreSeeds >= 2 && /运气/.test(one.words));
  const sure = proto.plainComparison(proto.compareAgainstBaseline([0.70, 0.71, 0.69, 0.70], [0.85, 0.86, 0.84, 0.85]), '成功率');
  assert.equal(sure.tone, 'better');
  assert.equal(sure.moreSeeds, 0);
  const worse = proto.plainComparison(proto.compareAgainstBaseline([0.40, 0.41, 0.42], [0.90, 0.91, 0.92], { lowerIsBetter: true }), '刹车距离');
  assert.equal(worse.tone, 'worse');
  assert.equal(proto.plainComparison({ ok: false }), null);
});

test('a roadmap keeps a falsifiable hypothesis and ablation parts, and drops a half-written one without failing', () => {
  const base = { goal: 'g', thresholds: [{ key: 'acc', label: '准确率', op: '>=', target: 0.9 }], train: 't', eval: 'e' };
  const rm = normalizeRoadmap({ ...base, hypothesis: { claim: '加经验回放会更稳', falsification: '三个种子方差不降' }, components: ['经验回放', '温度', '经验回放', ''] });
  assert.equal(rm.hypothesis.claim, '加经验回放会更稳');
  assert.match(rm.hypothesis.id, /^H-/);
  assert.deepEqual(rm.components, ['经验回放', '温度']);
  const none = normalizeRoadmap({ ...base, hypothesis: { claim: '只有主张' } });
  assert.equal(none.hypothesis, undefined);
  assert.equal(none.components, undefined);
  assert.equal(hypothesisOf(null), null);
});

test('the reply to reviewers is built from what the user wrote, and marks every comment still unanswered', () => {
  const s = { paper: { rebuttal: { items: [
    { id: 'R1', comment: 'Please add an ablation.', status: 'done', response: 'We added Table 3.' },
    { id: 'R2', comment: 'Missing related work.', status: 'pending' },
  ] } } };
  paperWork.updateRebuttalItem(s, 'R2', { tickets: ['t-1', 5] });
  assert.deepEqual(s.paper.rebuttal.items[1].tickets, ['t-1']);
  const letter = paperWork.rebuttalLetter(s);
  assert.ok(letter.text.includes('We added Table 3.'));
  assert.ok(letter.text.includes('[TODO: response not written yet]'));
  assert.deepEqual(letter.missing, ['R2']);
  assert.throws(() => paperWork.rebuttalLetter({ paper: {} }), /还没有拆解/);
});

test('a machine can be a Slurm cluster and can stop a broken training run by itself', () => {
  const m = machine.normalize({ name: '学校集群', kind: 'ssh', host: 'me@hpc', os: 'unix', folder: '/home/me/tita', platform: 'slurm',
    slurm: { partition: 'gpu', gpus: 'a100:1', time: '12:00:00', account: '' }, autoEarlyStop: true });
  assert.equal(m.platform, 'slurm');
  assert.equal(m.slurm.gpus, 'a100:1');
  assert.equal(m.slurm.account, null);
  assert.equal(m.autoEarlyStop, true);
  assert.throws(() => machine.normalize({ name: 'x', kind: 'ssh', host: 'me@hpc', os: 'unix', folder: '/x', platform: 'slurm', slurm: { partition: 'gpu; rm -rf ~' } }), /格式不对/);
  const script = machine.buildSlurmScript(m, '/home/me/tita/.super-agent-run/abc', '/home/me/tita/.super-agent-run/abc/run.sh', 'abc');
  assert.match(script, /#SBATCH --gres=gpu:a100:1/);
  assert.doesNotMatch(script, /--account/);
});
