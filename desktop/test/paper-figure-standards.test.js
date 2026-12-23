'use strict';
// 论文数据图对照顶刊作图规范（2026-12-23，用户选「八处全改」）：字体嵌入、刊会版式与核查、训练曲线叠图加区间、
// 坐标轴、去掉凑数图与门槛标注、图注自包含、色序与线宽、多指标拼图。
const test = require('node:test'),
  assert = require('node:assert/strict');
const f = require('../src/paper-figures'),
  pdfFont = require('../src/pdf-font'),
  paper = require('../src/paper'),
  { readMetrics } = require('../src/machine'),
  batch = require('../src/research-seed-batch');

const T = [
  { key: 'zoo_min_seed_return', label: 'Zoo 参数 5 个种子中最低的评估平均回报', op: '>=', target: 475, unit: '回报' },
  { key: 'seeds_completed', label: '每组完成的种子数', op: '>=', target: 5, unit: '个' },
  { key: 'zoo_env_steps', label: '单个种子实际用的环境步数', op: '<=', target: 30000, unit: '步' },
  { key: 'default_min_seed_return', label: '默认参数最低种子回报', op: '>=', target: 475, unit: '回报' },
];
const curve = (k, s) => Array.from({ length: 16 }, (_, i) => [i * 2000, 20 + i * 12 * k + s * 3]);
const seeds = (k) => Object.fromEntries([0, 1, 2, 3, 4].map((s) => [s, curve(k, s)]));
function experiment({ withSeeds = true } = {}) {
  return {
    name: '研究层', thresholds: T, bestRound: 2,
    rounds: [0, 1, 2, 3].map((n) => ({
      n,
      metrics: { zoo_min_seed_return: [188.36, 341, 496, 494][n], seeds_completed: 5, zoo_env_steps: [29700, 29800, 30000, 29900][n], default_min_seed_return: [498.2, 500, 470, 499][n] },
      curves: { default_train_return: curve(1, 0), zoo_train_return: curve(1.5, 0) },
      ...(withSeeds ? { curveSeeds: { default_train_return: seeds(1), zoo_train_return: seeds(1.5) } } : {}),
    })),
  };
}
function doc(format = 'ieee', experiments = [experiment()]) {
  return { request: 'draft', goal: 'CartPole 超参比较', folder: '/home/private/project',
    paper: { format, sections: [], evidence: { experiments, facts: {}, sources: [] } } };
}
// x of every <text>, with its anchor and measured width: none may stick out of the canvas
function textBoxes(svg) {
  const set = new pdfFont.FontSet(), W = Number(/viewBox="0 0 ([\d.]+) /.exec(svg)[1]);
  return { W, boxes: [...svg.matchAll(/<text x="([\d.-]+)" y="([\d.-]+)"[^>]*font-size="([\d.]+)"([^>]*)>([^<]*)<\/text>/g)].map((m) => {
    const x = Number(m[1]), size = Number(m[3]), rest = m[4], text = m[5].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const w = set.width(text, size, /bold/.test(rest)), anchor = /text-anchor="(\w+)"/.exec(rest)?.[1] || 'start';
    if (/rotate/.test(rest)) return { text, lo: x - size, hi: x + size * 0.3 };
    const lo = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
    return { text, lo, hi: lo + w };
  }) };
}

test('一、图里的字体全部嵌入：英文 Liberation Sans 子集、中文自带宋体子集，文字可搜索', () => {
  const image = f.draw([{ points: [[0, 1], [1, 2]] }], null, { venue: 'ieee', xLabel: '训练步数 steps', yLabel: '回报 return' });
  const pdf = image.pdf.toString('latin1');
  assert.equal((pdf.match(/\/FontFile2 /g) || []).length, 2);
  assert.match(pdf, /\/BaseFont \/[A-Z]{6}\+LiberationSans/);
  assert.match(pdf, /\/BaseFont \/[A-Z]{6}\+LXGWNeoZhiSong/);
  assert.match(pdf, /\/ToUnicode \d+ 0 R/);
  assert.doesNotMatch(pdf, /\/Type1|STSong|Adobe-GB1/);
  // the embedded subset is a well-formed TrueType file: whole-file checksum adjusted, glyph count as asked
  const font = pdfFont.load('regular');
  const { file, index } = pdfFont.subset(font, [font.glyph(65), font.glyph(66)]);
  let sum = 0;
  for (let i = 0; i < file.length; i += 4) sum = (sum + file.readUInt32BE(i)) >>> 0;
  assert.equal(sum, 0xb1b0afba);
  assert.equal(index.size, 3);
  // a character neither font has is drawn as ?, not dropped
  assert.equal(new pdfFont.FontSet().runs('\u{1F600}').length, 1);
  assert.equal(image.meta.fontsEmbedded, true);
});

test('二、刊会版式：RA-L / T-RO / ICRA / IROS 走 IEEE 双栏，通用论文按版心宽画，投稿自检核查数据图', () => {
  for (const v of ['ral', 'tro', 'icra', 'iros']) {
    assert.equal(f.venueCanvas(v).venueId, 'ieee-double');
    assert.equal(paper.options({ format: v }).format, v);
  }
  assert.equal(f.venueCanvas('article').widthPt, 345);
  const ral = paper.filesFor(doc('ral')).get('main.tex'), iros = paper.filesFor(doc('iros')).get('main.tex');
  assert.match(ral, /\\documentclass\[journal\]\{IEEEtran\}/);
  assert.match(iros, /\\documentclass\[conference\]\{IEEEtran\}/);
  const plain = paper.preflightManuscript(doc('article'));
  assert.ok(plain.warnings.some((w) => /还没选目标刊会/.test(w)));
  assert.ok(plain.checklist.some((c) => c.item === '数据图符合刊会作图规范' && !c.ok));
  const ieee = paper.preflightManuscript(doc('ieee'));
  assert.ok(ieee.checklist.some((c) => c.item === '数据图符合刊会作图规范' && c.ok));
  assert.ok(f.auditFigureSpec({ ...f.venueCanvas('nature'), fontsEmbedded: false }, 'nature').issues.includes('font-embed'));
});

test('三、训练曲线：同一族的几组叠在一张图，取采用的那一轮，画种子均值和 95% 区间，图注写清种子数', () => {
  const charts = f.figures([experiment()]).filter((c) => c.role === 'curves');
  assert.equal(charts.length, 1);
  const [c] = charts;
  assert.equal(c.title, '训练回报曲线');
  assert.deepEqual(c.series.map((s) => s.label), ['默认组', 'Zoo 组']);
  assert.ok(c.series.every((s) => s.band.length >= 2 && s.band.every(([, lo, hi]) => lo < hi)));
  assert.match(c.caption, /第 2 轮/);
  assert.match(c.caption, /5 个种子的均值，阴影为双侧 95% t 置信区间/);
  assert.equal(c.xLabel, '训练步数');
  const plain = f.figures([experiment({ withSeeds: false })]).find((x) => x.role === 'curves');
  assert.match(plain.caption, /没有写出每个种子各自的曲线，因此没有画置信区间/);
  const svg = f.draw(c.series, null, { venue: 'ieee', xLabel: c.xLabel, yLabel: c.yLabel }).svg;
  assert.equal((svg.match(/fill-opacity="0.22"/g) || []).length, 2);
});

test('三、评估脚本按种子写的曲线（两种写法）和并行种子合并都保留每个种子的曲线，曲线本身是均值', () => {
  const a = readMetrics(JSON.stringify({ metrics: { x: 1 }, curves: { train_return: { 0: [[0, 1], [10, 3]], 1: [[0, 3], [10, 5]] } } }));
  assert.deepEqual(Object.keys(a.curveSeeds.train_return), ['0', '1']);
  assert.deepEqual(a.curves.train_return, [[0, 2], [10, 4]]);
  const b = readMetrics(JSON.stringify({ runs: [
    { seed: 0, group: 'zoo', metrics: { r: 1 }, curves: { train_return: [[0, 0], [10, 10]] } },
    { seed: 1, group: 'zoo', metrics: { r: 2 }, curves: { train_return: [[0, 2], [10, 12]] } },
  ] }));
  assert.deepEqual(b.curves.zoo_train_return, [[0, 1], [10, 11]]);
  assert.equal(Object.keys(b.curveSeeds.zoo_train_return).length, 2);
  const merged = batch.merge([
    { seed: 3, data: { seed: 3, metrics: { r: 1 }, curves: { loss: [[0, 1], [5, 0.5]] } } },
    { seed: 7, data: { seed: 7, metrics: { r: 2 }, curves: { loss: [[0, 3], [5, 1.5]] } } },
  ]);
  assert.deepEqual(Object.keys(merged.curveSeeds.loss), ['3', '7']);
  assert.deepEqual(merged.curves.loss, [[0, 2], [5, 1]]);
});

test('四、坐标轴：整齐刻度带 k、刻度线、纵轴标题竖排，所有文字都在画布里', () => {
  assert.deepEqual(f.niceTicks(22.5, 218, 5).ticks, [0, 50, 100, 150, 200, 250]);
  const fmt = f.tickFormat([0, 10000, 20000, 30000], 10000);
  assert.deepEqual([0, 10000, 30000].map(fmt), ['0', '10k', '30k']);
  assert.equal(f.tickFormat([0, 0.25, 0.5], 0.25)(0.25), '0.25');
  for (const venue of ['ieee', 'nature', 'neurips', 'article']) {
    for (const c of f.figures([experiment()])) {
      const { svg } = f.draw(c.series, c.target, { venue, xLabel: c.xLabel, yLabel: c.yLabel, xInteger: c.xInteger });
      assert.match(svg, /transform="rotate\(-90 /);
      const { W, boxes } = textBoxes(svg);
      for (const b of boxes) assert.ok(b.lo >= -0.01 && b.hi <= W + 0.01, venue + ' 「' + b.text + '」超出画布 ' + b.lo.toFixed(1) + '..' + b.hi.toFixed(1) + ' / ' + W);
    }
  }
  const per = f.figures([experiment()]).find((c) => c.role === 'rounds');
  const svg = f.draw(per.series, per.target, { venue: 'ieee', xLabel: per.xLabel, yLabel: per.yLabel, xInteger: true }).svg;
  for (const r of ['0', '1', '2', '3']) assert.ok(svg.includes('>' + r + '</text>'));
});

test('五、记账指标和每轮都一样的指标不出图，门槛线写明是门槛，图注自包含', () => {
  const charts = f.figures([experiment()]).filter((c) => c.role === 'rounds');
  assert.deepEqual(charts.map((c) => c.yLabel), ['Zoo 参数 5 个种子中最低的评估平均回报', '默认参数最低种子回报']);
  assert.match(charts[0].caption, /随研究轮次的变化。每点为该轮的一次测量。虚线为验收门槛（≥ 475 回报）。/);
  const svg = f.draw(charts[0].series, charts[0].target, { venue: 'ieee', yLabel: charts[0].yLabel, xInteger: true }).svg;
  assert.match(svg, />门槛 475</);
  assert.match(f.draw([{ points: [[0, 1], [1, 2]] }], 1.5, { venue: 'ieee', yLabel: 'acc' }).svg, />Target 1.5</);
  // the first threshold is the main result: kept even when it does not change
  const flat = { name: 'x', thresholds: [T[1]], rounds: [{ n: 0, metrics: { seeds_completed: 5 } }, { n: 1, metrics: { seeds_completed: 5 } }] };
  assert.equal(f.figures([flat]).length, 1);
});

test('六、色序把黄色放最后，数据线宽不超过 1 pt，网格线不细于 0.25 pt', () => {
  assert.ok(!f.palette.slice(0, 4).includes('#F0E442'));
  assert.equal(f.palette.at(-1), '#F0E442');
  const { svg } = f.draw([0, 1, 2, 3].map((i) => ({ label: 'm' + i, points: [[0, i], [1, i + 1]] })), null, { venue: 'nature' });
  const widths = [...svg.matchAll(/stroke-width="([\d.]+)"/g)].map((m) => Number(m[1]));
  assert.ok(widths.every((w) => w >= 0.25 && w <= 1), widths.join(','));
});

test('七、同一实验两个以上逐轮指标拼成一张 (a)(b) 双栏图，图注逐个说明', () => {
  const files = paper.filesFor(doc('ieee'));
  const svg = files.get('figures/figure-1.svg');
  assert.ok(svg.includes('>a</text>') && svg.includes('>b</text>'));
  assert.match(svg, /width="181.86mm"/);
  const charts = f.figures([experiment()]).filter((c) => c.role === 'rounds');
  const caption = paper.panelCaption(charts);
  assert.match(caption, /^\(a\) Zoo 参数 5 个种子中最低的评估平均回报随研究轮次的变化/);
  assert.match(caption, / \(b\) 默认参数最低种子回报随研究轮次的变化/);
  // the LaTeX of a two-column figure goes in figure* at the double-column width
  const src = require('node:fs').readFileSync(require.resolve('../src/paper.js'), 'utf8');
  assert.match(src, /const env = image\.meta\.cols === 'double' \? 'figure\*' : 'figure';/);
  assert.equal(f.composite(charts, { venue: 'ieee' }).meta.cols, 'double');
  assert.ok(files.has('figures/figure-2.pdf') && !files.has('figures/figure-3.pdf'));
  const plan = paper.figurePlan([experiment()], { venue: 'ieee' });
  assert.deepEqual(plan.map((e) => (e.panels ? 'panels:' + e.panels.length : e.chart.role)), ['panels:2', 'curves']);
});

// ---- 2026-12-23 审 PR 396 后补修的四处 ----
const curveCharts = (curves, extra = {}) => f.figures([{ name: '研究层', thresholds: [], rounds: [{ n: 0, metrics: {}, curves, ...extra }] }]);
const flatCurve = (v) => [[0, v], [100, v * 1.1]];

test('补一、多快达到目标、推理多慢是结果，照样出图；跑了几个种子、用了多少步仍不出图', () => {
  const drawn = (key, label) => f.figures([{ name: 'x', thresholds: [{ key: 'main', label: '回报' }, { key, label }],
    rounds: [{ n: 0, metrics: { main: 1, [key]: 9 } }, { n: 1, metrics: { main: 2, [key]: 3 } }] }]).length === 2;
  for (const [key, label] of [['steps_to_475', '达到 475 分所需的训练步数'], ['inference_seconds', '单次推理耗时'], ['infer_seconds', 'Inference seconds'],
    ['budget_error', '预算误差'], ['convergence_steps', '收敛速度']]) assert.ok(drawn(key, label), key);
  for (const [key, label] of [['seeds_completed', '每组完成的种子数'], ['zoo_env_steps', '单个种子实际用的环境步数'], ['step_budget', '步数预算'],
    ['train_seconds', '训练耗时'], ['wall_clock', 'Wall clock']]) assert.ok(!drawn(key, label), key);
});

test('补二、只有同一种量才叠在一张曲线图里', () => {
  const families = (curves) => curveCharts(curves).map((c) => c.curveKeys);
  assert.deepEqual(families({ learning_rate: flatCurve(3e-4), success_rate: flatCurve(0.8) }), [['learning_rate'], ['success_rate']]);
  assert.deepEqual(families({ policy_loss: flatCurve(0.01), value_loss: flatCurve(400) }), [['policy_loss'], ['value_loss']]);
  assert.deepEqual(families({ train_loss: flatCurve(1), val_loss: flatCurve(2) }), [['train_loss', 'val_loss']]);
  // the same measure of two groups stays together however far apart they end
  assert.deepEqual(families({ default_train_return: flatCurve(9), zoo_train_return: flatCurve(500) }), [['default_train_return', 'zoo_train_return']]);
});

test('补三、Nature / Science / Cell 导出稿是单栏，拼图不超过正文宽度，自检按同一宽度核查', () => {
  const textWidthMm = 345 / 72.27 * 25.4, charts = f.figures([experiment()]).filter((c) => c.role === 'rounds');
  for (const venue of ['nature', 'science', 'cell']) {
    const { meta } = f.composite(charts, { venue });
    assert.ok(meta.widthMm <= textWidthMm, venue + ' ' + meta.widthMm);
    assert.deepEqual(paper.figureAudit(doc(venue)).warnings, []);
  }
  assert.equal(f.composite(charts, { venue: 'ral' }).meta.cols, 'double');
});

test('补四、只写了一个种子的曲线不丢（时间戳也留着），并行种子照样合成均值', () => {
  const one = (s) => readMetrics(JSON.stringify({ metrics: { x: 1 }, seed: s, curves: { loss: { [s]: [[0, 1, 1766000000000], [10, 3 + s, 1766000001000]] } } }));
  assert.deepEqual(one(0).curves.loss, [[0, 1], [10, 3]]);
  assert.ok(one(0).curveTimes.loss);
  assert.equal(one(0).curveSeeds, undefined);
  const merged = batch.merge([{ seed: 0, data: one(0) }, { seed: 1, data: one(1) }]);
  assert.deepEqual(merged.curves.loss, [[0, 1], [10, 3.5]]);
  assert.deepEqual(Object.keys(merged.curveSeeds.loss), ['0', '1']);
});

test('补四、种子起止步数略有不同时均值曲线不在两端跳，差得多时保留全程并在图注说明', () => {
  const { meanCurve } = require('../src/curve-seeds');
  const line = (count, base) => Array.from({ length: count }, (_, i) => [i * 10, base + i]);
  assert.equal(meanCurve({ 0: line(11, 0), 1: line(10, 100) }).at(-1)[0], 90);
  const short = { 0: line(11, 0), 1: line(11, 2), 2: line(4, 100) };
  assert.equal(meanCurve(short).at(-1)[0], 100);
  const [c] = curveCharts({ train_return: meanCurve(short) }, { curveSeeds: { train_return: short } });
  assert.match(c.caption, /3 个种子的均值.*两端只统计有记录的种子/);
});
