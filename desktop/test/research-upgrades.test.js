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

test('one seed measured three times, or runs without a seed, count as one independent sample', () => {
  const tr = (seed, v) => ({ seed, metrics: { brake: v } });
  const same = proto.independentValues([tr(7, 0.42), tr(7, 0.40), tr(7, 0.41)], 'brake');
  assert.equal(same.length, 1);
  assert.equal(proto.independentValues([tr(null, 0.42), tr(undefined, 0.40), tr(null, 0.41)], 'brake').length, 1);
  assert.deepEqual(proto.independentValues([tr(3, 0.6), tr(1, 0.4), tr(2, 0.5), tr(null, 9)], 'brake'), [0.4, 0.5, 0.6]);
  const base = proto.independentValues([tr(7, 0.81), tr(7, 0.79), tr(7, 0.80)], 'brake');
  const cmp = proto.compareAgainstBaseline(base, same, { lowerIsBetter: true });
  assert.equal(cmp.significant, false);
  const words = proto.plainComparison(cmp, '刹车距离');
  assert.equal(words.tone, 'unsure');
  assert.match(words.words, /第 0 轮有 1 个独立种子，这一轮有 1 个/);
  assert.ok(words.moreSeeds >= 2);
  const uneven = proto.plainComparison(proto.compareAgainstBaseline([0.8], [0.40, 0.42, 0.41], { lowerIsBetter: true }), '刹车距离');
  assert.match(uneven.words, /第 0 轮有 1 个独立种子，这一轮有 3 个/);
  const tiny = proto.plainComparison(proto.compareAgainstBaseline([0.81, 0.79, 0.80], [0.42, 0.40, 0.41], { lowerIsBetter: true }), '刹车距离');
  assert.match(tiny.words, /p<0\.001/);
});

test('a number from a dry-floor simulation cannot be restated as a wet-floor real-robot result', () => {
  const fp = require('../src/field-papers');
  const notes = [{ excerpt: '在干燥水平地面的仿真中测得刹车距离 0.45 m，未验证真机和湿地', data: '', result: '', limits: '', method: '' }];
  const judged = text => ({ landscape: text, done: [], gaps: [], reason: '', suggestion: '' });
  assert.match(fp.checkMeasurements(judged('湿地实机测得刹车距离 0.45 m [1]'), notes, 'tita 刹车'), /实机、湿滑地面.*待验证/);
  assert.equal(fp.checkMeasurements(judged('干燥地面仿真测得刹车距离 0.45 m [1]，湿地实机待验证'), notes, 'tita 刹车'), '');
  assert.equal(fp.checkMeasurements(judged('仿真中测得刹车距离 0.45 m [1]'), notes, 'tita 刹车'), '');
});
