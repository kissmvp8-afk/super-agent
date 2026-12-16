'use strict';
// The 11th CartPole run (main 5146b30): the number check refused 「一轮」 as a hand-written number, every {{F}} read as a whole
// statement so the prose repeated itself, round 4's card compared with round 3 (which the app had found to be a re-run of round 0),
// and a finished research floor's swarm still read 「3 路待命」「0 / 3 路在跑」 on the whiteboard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const paper = require('../src/paper');
const { roundReport } = require('../src/research-report');
const { swarmView } = require('../src/swarm-view');
const Stage = require('../src/renderer/stage.js');
const Board = require('../src/renderer/board.js');
const BoardDetail = require('../src/renderer/board-detail.js');

const data = { facts: { F1: '默认组第 2 轮的最低种子回报为 498.2' }, prose: {}, sources: [] };

test('1. a small count in words passes the number check; digits and counts with a measuring unit do not', () => {
  for (const body of ['它是一轮探索发现。', '我们比较了两个方案。', '第一次复现没有达标。', '这一次探索只跑了两次。', '默认组第 2 轮的最低种子回报为 {{F1}}。',
    '三个方案里只有一个达标。'])
    assert.equal(paper.checkBody(body, data, '实验'), body, body);
  for (const body of ['默认组 5 个种子都达标。', '训练了三十轮。', '一共做了两次试验。', '耗时二十小时。', '提升了两倍。', '回报为三百。'])
    assert.throws(() => paper.checkBody(body, data, '实验'), /手写的数字/, body);
});

const T = [{ key: 'min_ret', label: '最低种子回报', op: '>=', target: 475 }];
function researchState() {
  const verdict = v => [{ key: 'min_ret', value: v, pass: v >= 475 }];
  return { request: 'q', folder: '/p', goal: 'PPO 在 CartPole-v1 上对比默认与 Zoo 超参数', status: 'done',
    roadmap: { goal: 'CartPole', thresholds: T, train: 'python train.py', eval: 'python eval.py' },
    rounds: [
      { n: 0, step: 'decided', verdict: verdict(188.4), data: { metrics: { min_ret: 188.4 }, settings: { steps: { label: '环境步预算', value: 30000, unit: '步' } } } },
      { n: 2, step: 'decided', verdict: verdict(198.4), data: { metrics: { min_ret: 198.4 } } },
    ] };
}

test('2. evidence carries each fact\'s value; a value-style chapter prints the value and lists the statement in the appendix', () => {
  const state = researchState();
  const floors = { room: () => [{ template: 'research', name: 'CartPole', floor: 'r' }], floor: () => ({ requests: ['q'] }) };
  const ev = paper.evidence(floors, '/p', 'w', { get: () => state });
  const id = Object.keys(ev.facts).find(k => ev.factInfo[k].round === 2 && ev.factInfo[k].key === 'min_ret');
  const setting = Object.keys(ev.facts).find(k => ev.factInfo[k].type === 'setting');
  const gate = Object.keys(ev.facts).find(k => ev.factInfo[k].type === 'threshold');
  assert.equal(ev.values[id], '198.4');
  assert.equal(ev.values[setting], '30000 步');
  assert.equal(ev.values[gate], '≥ 475');
  const body = '默认组第 2 轮的最低种子回报为 {{' + id + '}}，仍低于门槛 {{' + gate + '}}。';
  assert.equal(paper.checkBody(body, ev, '实验'), body);
  assert.equal(paper.readable(body, ev, 'value'), '默认组第 2 轮的最低种子回报为198.4，仍低于门槛≥ 475。');
  // a chapter written before this change keeps the whole statement
  assert.match(paper.readable('{{' + id + '}}', ev), /第 2 轮的最低种子回报为 198\.4/);
  // a fact with no value of its own reads as the part after its last 为, without the record note
  assert.equal(paper.factValue({ facts: { F9: '第 1 轮 5 个独立种子的回报均值为 188.36，标准差 2.1（实测记录 R1）' } }, 'F9'), '188.36，标准差 2.1');
  const rows = paper.factAppendix([{ body, factStyle: 'value' }, { body: '{{' + setting + '}}' }], ev);
  assert.deepEqual(rows.map(r => r.id), [id, gate], 'only value-style chapters, in the order cited, once each');
  assert.match(rows[0].words, /第 2 轮的最低种子回报为 198\.4/);
});

test('2. the exported paper prints values in the body and the statements in an appendix', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'eleventh-'));
  const state = researchState();
  const floors = { room: () => [{ template: 'research', name: 'CartPole', floor: 'r' }], floor: () => ({ requests: ['q'] }) };
  const ev = paper.evidence(floors, folder, 'w', { get: () => state });
  ev.texts = {};
  const id = Object.keys(ev.facts).find(k => ev.factInfo[k].round === 2 && ev.factInfo[k].key === 'min_ret');
  const body = '按同样的条件评估，{{' + id + '}}。';
  const doc = { request: 'paper', folder, goal: '根据调研出处和实测结果分章撰写论文，回答「CartPole 超参数」', paper: { format: 'markdown', evidence: ev,
    sections: [{ title: '实验', body, factStyle: 'value', author: 'one', reviewer: 'two', review: '核过', sourceChecks: [] }] } };
  const md = paper.filesFor(doc).get('paper.md');
  assert.match(md, /按同样的条件评估，198\.4。/);
  assert.doesNotMatch(md.split('## 正文实测数字出处')[0], /为 CartPole/);
  assert.match(md, /## 正文实测数字出处\n\n- 198\.4 · 第 2 轮的最低种子回报为 198\.4/);
});

test('3. a round the app found to be a re-run is skipped: the next round is compared with the last valid one', () => {
  const now = Date.now();
  const verdict = v => [{ key: 'min_ret', value: v, pass: v >= 475 }];
  const state = { request: 'q', roadmap: { thresholds: T }, rounds: [
    { n: 0, step: 'decided', verdict: verdict(188.4), endedAt: now - 9e5 },
    { n: 1, step: 'decided', seedOnly: true, verdict: verdict(347.4), endedAt: now - 8e5 },
    { n: 2, step: 'decided', verdict: verdict(198.4), endedAt: now - 7e5 },
    { n: 3, step: 'decided', sameAs: 0, verdict: verdict(188.4), endedAt: now - 6e5 },
    { n: 4, step: 'decided', verdict: verdict(493.8), endedAt: now - 1e3 },
  ] };
  const rep = roundReport(state, now);
  assert.match(rep.text, /比第 2 轮（第 3 轮是重跑，不算）好 149%/);
  assert.doesNotMatch(rep.text, /162%/);
  // the re-run itself says what it is and is not the best
  const at3 = roundReport({ ...state, rounds: state.rounds.slice(0, 4).map(r => r.n === 3 ? { ...r, endedAt: now - 1e3 } : r) }, now);
  assert.match(at3.text, /和第 0 轮逐位相同、种子也一样，是同一个实验的重跑，不算新证据/);
  assert.deepEqual(at3.report.facts.slice(0, 2), ['第 3 轮 · 第 0 轮的重跑', '最好 198 · 第 2 轮']);
  // the record card on the curve
  const L = Stage.labLine({ request: 'q', roadmap: { thresholds: T }, rounds: state.rounds.map((r, i) => ({ ...r, startedAt: i })) }, 'CartPole');
  const p = n => L.points.find(x => x.n === n);
  assert.equal(Stage.recDelta(L, p(4)).words, '更好 149%（比第 2 轮，第 3 轮是重跑）');
  assert.equal(Stage.recDelta(L, p(3)).words, '第 0 轮的重跑，不算新证据');
  assert.equal(Stage.recDelta(L, p(2)).words, '更好 5%（比第 0 轮，同一组种子）');
});

test('4. a finished research floor\'s swarm reads 「蜂群完成」 on the whiteboard and the floor card', () => {
  const sv = swarmView({ template: 'research', swarm: 3, research: { ...researchState(), confirmed: true }, machine: { kind: 'local', slots: [{}, {}, {}] } });
  assert.equal(sv.status, 'done');
  // a finished floor whose last round ran its seeds side by side
  const seeded = researchState();
  seeded.rounds[1].run = { batch: [{ seed: 1, data: {} }, { seed: 2, data: {} }, { seed: 3, data: {} }] };
  const batch = swarmView({ template: 'research', swarm: 3, research: seeded, machine: { kind: 'local', slots: [{}, {}, {}], assigned: { gpu: 0 } } });
  assert.equal(batch.status, 'done');
  assert.match(batch.summary, /研究已完成/);
  assert.equal(Board.bandTag({ done: true, live: false, scope: '多种子复现', run: [0, 3], lanes: 3 }), '蜂群完成 · 多种子复现');
  assert.equal(Board.bandTag({ done: false, live: false, scope: '多种子复现', run: [0, 3], lanes: 3 }), '蜂群 · 多种子复现 · 3 路待命');
  assert.equal(Board.bandTag({ live: true, scope: '论文分章', run: [3, 3], lanes: 6 }), '蜂群 · 论文分章 · 3 / 3 路同时在跑');
  assert.equal(BoardDetail.swarmHeading({ swarmDone: true, swarmScope: '多种子复现', swarmRun: [0, 3] }), '⬢ 蜂群完成 · 多种子复现');
  assert.equal(BoardDetail.swarmHeading({ swarmScope: '论文分章', swarmRun: [2, 3], swarmLive: true }), '⬢ 蜂群 · 论文分章 · 2 / 3 路在跑');
});
