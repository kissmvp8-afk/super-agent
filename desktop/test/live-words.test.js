'use strict';
// 过程卡实时长出来的话和动作 (live-words.js), where they go on the card (run-lanes.js speak), and what a page makes of the messages (run-card.js take).
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, readable, headline, partOf } = require('../src/live-words');
const { speak } = require('../src/run-lanes');
const figures = require('../src/run-figures');
const RunCard = require('../src/renderer/run-card');
const { PhoneLink } = require('../src/phone');
const later = ms => new Promise(r => setTimeout(r, ms));

test('what an answer in our formats says, at any point of it', () => {
  const full = '先看一下。\n<<<REVIEW_JSON\n{"verdict":"revise","file":"/a/配置.py","problems":["种子没有\\n固定","学习率写了\\"两遍\\""],"url":"https://a.example/x y"}\nREVIEW_JSON>>>\n就这些。';
  assert.equal(readable(full), '先看一下。\n种子没有\n固定\n学习率写了"两遍"\n就这些。');
  for (let i = 0; i <= full.length; i++) assert.doesNotMatch(readable(full.slice(0, i)), /REVIEW|<<<|verdict|\{|\\|配置/, full.slice(0, i));
  assert.equal(readable('<<<REPLY\n**好了**，见 `a.py`\nREPL').trim(), '好了，见 a.py');
  assert.equal(readable('```json\n{"conclusion":"距离缩短了"}\n```'), '距离缩短了');
  assert.equal(headline('先对照方案，再看代码。没有超出范围。'), '先对照方案，再看代码');
  assert.equal(Array.from(headline('长'.repeat(300))).length, 56);
});

test('whose words they are', () => {
  assert.equal(partOf({ part: 'module:3:check', request: 'q', root: 'q' }), 'module:3');
  assert.equal(partOf({ step: '2-review', request: 'q', root: 'q' }), 'chapter:2');
  assert.equal(partOf({ step: 'change', request: 'q-r2c1', root: 'q' }), 'kid:1');
  assert.equal(partOf({ step: 'analyze', request: 'q', root: 'q' }), 'step:analyze');
});

test('letters and actions go out as they come, a page puts them together again, and private things stay out', async () => {
  const sent = [], words = create({ send: m => sent.push(structuredClone(m)), gap: 5 });
  const e = words.begin({ request: 'q', step: 'change', provider: 'claude' });
  for (const s of ['先读配置，', '机器在 /home/kiss/secret/run.py ', '上，token=abcd1234efgh', '5678 不要写出来。']) { e.text(s); await later(12); }
  assert.doesNotMatch(JSON.stringify(sent), /kiss|abcd/, 'a key is not shown even while it is half written');
  e.step({ kind: 'tool', name: 'WebSearch', input: { query: 'wet braking' } });
  e.step({ kind: 'tool', name: 'Edit', input: { file_path: '/home/kiss/wet/train.yaml' } });
  e.step({ kind: 'tool', name: 'Edit', input: { file_path: '/home/kiss/wet/train.yaml' } });
  await later(12);
  e.text('改好了，正在写说明。');
  await later(12);
  const [now] = words.of('q');
  assert.deepEqual(now.rows.map(r => [r.icon, r.text, r.state]), [['write', '先读配置，机器在 run.py 上，[已隐藏] 不要写出来', 'done'], ['search', '查资料：wet braking', 'done'], ['code', '改文件：train.yaml ×2', 'done']]);
  const page = sent.map(m => RunCard.take(m)).at(-1);
  assert.equal(page.words, '改好了，正在写说明。');
  assert.deepEqual([...page.rows.values()], now.rows, 'the page has what a whole card would bring');
  assert.equal(RunCard.adopt({ ...now, words: '改好' }).words, page.words, 'an older whole card does not take words back');
  e.end();
  assert.deepEqual([words.of('q'), sent.at(-1).over], [[], true]);
});

test('a program that prints its tools among its words', async () => {
  const words = create({ gap: 5 }), e = words.begin({ request: 'q', provider: 'kimi' });
  e.text('Searching the web: legged braking\n我查到三篇相关的论文。\nread_file: notes.md\n');
  await later(12);
  assert.deepEqual(words.of('q')[0].rows.map(r => r.text), ['查资料：legged braking', '我查到三篇相关的论文', '正在看文件：notes.md']);
});

test('a card opened in the middle of a long passage goes on from there', () => {
  const h = RunCard.adopt({ id: 'mid', p: 2, cut: 100, words: '后半段', rows: [] });
  RunCard.take({ id: 'mid', p: 2, at: 103, add: '接着写' });
  assert.equal(h.words, '后半段接着写');
  RunCard.take({ id: 'mid', p: 3, at: 0, add: '下一段' });
  assert.deepEqual([h.words, h.cut], ['下一段', 0]);
  let left = 5000, frames = 0;
  while (left > 0) { left -= RunCard.pace(left); frames += 1; }
  assert.ok(frames < 500, 'thousands of letters at once are written out within seconds');
});

test('words go under their own step; with one step going on, everything heard is its; several AIs side by side', () => {
  const lane = (id, state, part) => ({ id, title: id, state, part, steps: [{ id: 'now', text: id, state: 'now', more: '门槛 0.5' }, { id: 'act', text: '正在翻找', state: 'now' }] });
  const said = (id, part, at) => ({ id, part, at, who: 'claude', rows: [], words: '话' });
  const run = speak({ state: 'run', lanes: [lane('a', 'busy', 'module:0'), lane('b', 'busy', 'module:1'), lane('c', 'done', 'module:2')] }, [said('x', 'module:1', 2), said('y', 'module:2', 1), said('z', 'module:1', 1)]);
  assert.deepEqual(run.lanes.map(l => l.say?.map(e => e.id)), [undefined, ['z', 'x'], undefined]);
  assert.deepEqual(run.lanes[1].steps.map(s => [s.text, s.more]), [['依据', '门槛 0.5']]);
  assert.deepEqual(speak({ state: 'run', lanes: [lane('a', 'busy', 'step:change')] }, [said('x', 'step:claim-check', 1)]).lanes[0].say.map(e => e.id), ['x']);
  assert.equal(speak({ state: 'write', lanes: [lane('c', 'done')] }, [said('x', 'step:assess', 1)]).say.length, 1, 'the conclusion being written');
  assert.equal(speak({ state: 'done', lanes: [lane('a', 'busy')] }, [said('x', '', 1)]).lanes[0].say, undefined);
});

test('the curve is the one the round is judged by, else what the training prints; rounds on another measure stay out', () => {
  const metric = { key: 'stop_dist', label: '刹车距离', unit: '米', op: '<=', target: .5 }, pts = [[0, 1, 9], [10, .6, 9], [20, .5, 9]];
  assert.deepEqual(figures.curve({ loss: pts, 'Stop/Dist': pts }, metric), { kind: 'curve', key: 'Stop/Dist', label: '刹车距离', unit: '米', target: .5, op: '<=', points: [[0, 1], [10, .6], [20, .5]] });
  assert.deepEqual([figures.curve({ loss: pts }, metric).label, figures.curve({ loss: pts }, metric).target], ['损失', undefined], 'no bar for a number it is not judged by');
  assert.equal(figures.curve({ loss: [[0, 1]] }, metric), null);
  assert.equal(figures.curve({ loss: Array.from({ length: 900 }, (_, i) => [i, i]) }, metric).points.length, 80);
  const past = [{ n: 0, label: '误差', value: 9 }, { n: 1, label: '刹车距离', value: .7, target: .6 }, { n: 2, label: '刹车距离', value: .6, target: .5, pass: false, best: true }];
  assert.deepEqual([figures.rounds(past, metric).items.map(r => r.n), figures.rounds(past, metric).target], [[1, 2], .5]);
  assert.deepEqual(RunCard.chosen(Array.from({ length: 9 }, (_, n) => ({ n, best: n === 1 }))).map(r => r.n), [1, 5, 6, 7, 8]);
});

test('only the owner\'s phones hear it', () => {
  const link = Object.create(PhoneLink.prototype), got = [];
  Object.assign(link, { server: {}, phones: [{ id: 'me' }, { id: 'you', role: 'member' }], streams: new Set(['me', 'you', 'gone'].map(phone => ({ phone, write: () => got.push(phone) }))) });
  link.stream({ kind: 'words', id: 'x', add: '话' });
  assert.deepEqual(got, ['me']);
});
