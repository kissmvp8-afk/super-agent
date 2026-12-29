'use strict';
// 达标后的那组对比（2026-12-22）：和已发表方法同场比、逐块去掉；自己的机器接着跑，租的机器一次问清总次数和总价。
const test = require('node:test');
const assert = require('node:assert/strict');
const ablations = require('../src/research-ablation');
const { nextAction } = require('../src/research');

const commit = 'a'.repeat(40);
const round = (n, extra = {}) => ({ n, step: 'decided', passed: true, run: { ok: true }, change: { commit }, trace: { commit, seed: 2 }, critique: { verdict: 'ok' },
  data: { metrics: { score: 3 } }, verdict: [{ key: 'score', value: 3, pass: true }],
  expertTrials: [0, 1].map(seed => ({ seed, commit, metrics: { score: seed + 2 }, replicated: true })), ...extra });
const comparators = [{ name: 'Dueling DQN', link: 'https://arxiv.org/abs/1511.06581', why: '同一类方法' }];
const state = (extra = {}, rounds = [round(0, { passed: false, verdict: [{ key: 'score', value: 1, pass: false }], data: { metrics: { score: 1 } } }), round(1)]) => ({ request: 'a', confirmed: true, rounds,
  roadmap: { thresholds: [{ key: 'score', op: '>=', target: 2 }], components: ['甲', '乙'], comparators, ...extra } });

test('达标后自己的机器直接接着跑；租的机器先问一次；没有东西可比就直接交付', () => {
  const s = state();
  const own = nextAction(s, {});
  assert.equal(own.kind, 'study');
  assert.deepEqual([own.study.runs, own.study.seeds, own.study.components.length, own.study.comparators.length], [9, 3, 2, 1]);
  const paid = nextAction(s, { paid: true });
  assert.deepEqual([paid.kind, paid.ask, paid.study.runs], ['ask', 'paid', 9]);
  assert.equal(nextAction(state({ components: [], comparators: undefined }), {}).kind, 'finish');
  assert.equal(nextAction({ ...s, study: { status: 'skipped' } }, {}).kind, 'finish', '开不起来只试一次，照常交付');
  // 第 0 轮就达标：还没加进任何部件，只比已发表的方法
  const first = nextAction(state({}, [round(0)]), {});
  assert.deepEqual([first.study.components.length, first.study.comparators.length], [0, 1]);
});

test('只比调研里真出现过的论文；同一篇的不同写法算一篇；最多两篇', () => {
  const papers = [{ link: 'https://arxiv.org/pdf/1511.06581v3' }];
  assert.deepEqual(ablations.knownOnly([...comparators, { name: '记错的', link: 'https://arxiv.org/abs/2001.99999' }], papers).map(c => c.name), ['Dueling DQN']);
  const many = [1, 2, 3].map(i => ({ name: 'M' + i, link: 'https://arxiv.org/abs/200' + i + '.00001' }));
  assert.equal(ablations.comparatorsOf(many).length, ablations.MAX_COMPARATORS);
});

test('已发表方法先跑，跑不成的记下原因不拦后面；表里区分已发表的和去掉部件的', () => {
  const s = state();
  const evaluator = 'c'.repeat(64);
  const plan = ablations.startPlan(s, { baseRound: 1, components: ['甲'], comparators, auto: true, evaluationFiles: ['eval.js'], evaluatorDigest: evaluator });
  assert.deepEqual(plan.variants.map(v => v.id), ['A0', 'B1', 'A1']);
  const first = ablations.nextVariant(plan);
  assert.equal(first.id, 'B1');
  assert.match(ablations.roundPlan(first).what, /不能为了让我们的方法好看而简化/);
  first.round = 2; first.status = 'running';
  assert.equal(ablations.skipVariant(plan, { n: 2, ablationId: 'B1' }, '代码跑不起来'), true);
  const second = ablations.nextVariant(plan);
  assert.equal(second.id, 'A1');
  second.round = 3; second.status = 'running';
  const done = { ...round(3), ablationId: 'A1', baseCommit: plan.baseCommit, evaluatorDigest: evaluator };
  assert.equal(ablations.recordResult(plan, done), true);
  assert.equal(plan.status, 'done');
  const table = ablations.summaryTable(plan);
  assert.deepEqual(table.missing, []);
  assert.deepEqual(table.skipped, [{ id: 'B1', variant: 'Dueling DQN', reason: '代码跑不起来' }]);
  assert.deepEqual(table.rows.map(r => r.id), ['A0', 'A1']);
  assert.ok(ablations.resultKey(plan));
});

test('自动对比里修不好的一轮跳过，不停下来等人', () => {
  const s = state();
  s.ablation = ablations.startPlan(s, { baseRound: 1, components: ['甲'], comparators, auto: true, evaluationFiles: ['eval.js'], evaluatorDigest: 'c'.repeat(64) });
  Object.assign(s.ablation.variants[1], { round: 2, status: 'running' });
  s.rounds.push(round(2, { ablationId: 'B1', trace: { commit, seed: 0 } }));
  assert.equal(nextAction(s, {}).kind, 'replicate', '种子还没跑全，先补');
  Object.assign(s.rounds.at(-1), { expertTrials: [], trace: { commit, seed: 99 }, seedReplications: 4 });
  assert.equal(nextAction(s, {}).kind, 'skip');
  s.ablation.auto = false;
  assert.equal(nextAction(s, {}).ask, 'stuck');
});

test('租机报价：一次写明一共几次、合计最多多少钱，机器换价后旧报价作废', () => {
  const { rentalQuote } = require('../src/research');
  const machine = { id: 'm', name: '租的卡', kind: 'ssh', paid: true, price: 6, maxHours: 2 };
  const s = { ...state(), machine: 'm' };
  const quote = rentalQuote(s, machine, null);
  assert.equal(quote.study.runs, 9);
  assert.ok(quote.study.cap >= 9 * 12 && quote.study.cap < 9 * 13, String(quote.study.cap));
  assert.match(quote.words, /一共跑 9 次.*合计最多 ¥/);
  assert.match(quote.words, /不跑也可以直接交付/);
  assert.notEqual(rentalQuote(s, { ...machine, price: 7 }, null).version, quote.version);
});

test('paid quote signs the commit, command specification, cap and machine before approval', () => {
  const { rentalQuote } = require('../src/research');
  const machine = { id: 'm', name: '租的卡', paid: true, price: 6, maxHours: 2 };
  const s = state({ train: 'train', eval: 'eval' }, [round(1, { step: 'run' })]);
  const approved = rentalQuote(s, machine);
  assert.match(approved.targetDigest, /^[a-f0-9]{64}$/);
  for (const changed of [
    rentalQuote({ ...s, rounds: [round(1, { step: 'run', change: { commit: 'b'.repeat(40) } })] }, machine),
    rentalQuote({ ...s, roadmap: { ...s.roadmap, train: 'other' } }, machine),
    rentalQuote({ ...s, roadmap: { ...s.roadmap, eval: 'other' } }, machine),
    rentalQuote({ ...s, roadmap: { ...s.roadmap, datasets: ['other'] } }, machine),
    rentalQuote({ ...s, resume: { checkpoint: 'other' } }, machine),
    rentalQuote(s, { ...machine, maxHours: 3 }),
    rentalQuote(s, { ...machine, id: 'other' }),
  ]) {
    assert.notEqual(changed.targetDigest, approved.targetDigest);
    assert.notEqual(changed.version, approved.version);
  }
});
