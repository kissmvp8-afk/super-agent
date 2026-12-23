'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const figure = require('../src/paper-method-figure');
const code = require('../src/paper-code');

const N = (id, label, kind = 'module') => ({ id, label, kind });
const SPEC = { caption: '双网络价值学习的训练流程',
  nodes: [N('env', 'CartPole 环境', 'input'), N('buf', '经验回放池'), N('q', '在线 Q 网络'), N('t', '目标网络'), N('d', '双网络目标值', 'ours'), N('l', 'Huber 损失', 'loss')],
  edges: [{ from: 'env', to: 'buf', label: '存转移' }, { from: 'buf', to: 'q' }, { from: 'buf', to: 't' }, { from: 'q', to: 'd' }, { from: 't', to: 'd' }, { from: 'd', to: 'l' },
    { from: 'q', to: 'l' }, { from: 'l', to: 'q', label: '梯度更新', dashed: true }, { from: 'q', to: 't', label: '定期同步', dashed: true }] };
const PATCH = 'diff --git a/test/x.py b/test/x.py\n+assert True\ndiff --git a/agent.py b/agent.py\n+target = r + gamma * q_target[argmax_q]\n';
const wrap = (tag, v) => ({ output: '<<<' + tag + '\n' + JSON.stringify(v) + '\n' + tag + '>>>' });

test('方法图只收结构：数值、公式、断开的部件和指错的连线都不收', () => {
  assert.equal(figure.shape(SPEC).nodes.length, 6);
  const bad = change => { const s = structuredClone(SPEC); change(s); return () => figure.shape(s); };
  assert.throws(bad(s => { s.nodes[0].label = '准确率 91%'; }), /数值/);
  assert.throws(bad(s => { s.nodes[0].label = '$\\theta$'; }), /公式/);
  assert.throws(bad(s => { s.edges[0].to = 'zz'; }), /不存在/);
  assert.throws(bad(s => { s.nodes.push(N('alone', '没人连')); }), /没有连到/);
  assert.throws(bad(s => { s.nodes[0].kind = 'magic'; }), /类型/);
});

test('排版：部件互不重叠、都在图内，成环的箭头方向不反，单栏排不下就跨两栏', () => {
  for (const venue of ['article', 'ieee', 'nature']) {
    const { plan, svg, pdf } = figure.drawing(figure.shape(SPEC), { venue });
    for (const [i, a] of plan.boxes.entries()) {
      assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.w <= plan.W + 0.01 && a.y + a.h <= plan.H + 0.01, venue + ' ' + a.v.label);
      for (const b of plan.boxes.slice(i + 1)) assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, a.v.label + ' / ' + b.v.label);
    }
    const back = plan.lines.find(l => l.e.from === 'l' && l.e.to === 'q'), q = plan.boxes.find(b => b.v.id === 'q'), [x, y] = back.pts.at(-1);
    assert.ok(x >= q.x - 0.01 && x <= q.x + q.w + 0.01 && y >= q.y - 0.01 && y <= q.y + q.h + 0.01, '箭头落在在线 Q 网络上');
    assert.equal(plan.tags.length, 3);
    assert.match(svg, /本文提出的部分/);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  }
  const chain = { caption: '长链', nodes: Array.from({ length: 12 }, (_, i) => N('n' + i, '第' + '一二三四五六七八九十甲乙'[i] + '步处理')), edges: Array.from({ length: 11 }, (_, i) => ({ from: 'n' + i, to: 'n' + (i + 1) })) };
  assert.ok(figure.drawing(figure.shape(chain), { venue: 'ieee' }).plan.boxes.length === 12);
});

function setup(replies, extra = {}) {
  const calls = [];
  const s = { folder: '/p', request: 'r', goal: '课题', paper: { format: 'article', sections: [{ title: '引言', body: '背景。', author: 'claude', reviewer: 'codex' }, { title: '方法', body: '用两个网络。', author: 'claude', reviewer: 'codex' }], ...extra } };
  const engine = { save() {}, paperCode: () => code.collect([{ request: 'x', name: '研究', snapshot: { winner: { commit }, codePatch: { status: 'ok', patchText: PATCH } } }]),
    runAI: async (id, prompt, o) => { calls.push({ id, prompt, stage: o.stage }); const r = replies.shift(); if (r instanceof Error) throw r; return r; } };
  return { s, engine, calls };
}
const commit = 'b'.repeat(40), signal = new AbortController().signal;

test('一家画、另一家对着代码核对；退回后照意见改；改过两稿还不行就不放图，论文照常', async () => {
  const ok = setup([wrap('FIGURE_JSON', SPEC), wrap('FIGURE_CHECK', { pass: false, note: '目标网络要停梯度' }), wrap('FIGURE_JSON', SPEC), wrap('FIGURE_CHECK', { pass: true })]);
  await figure.ensure(ok.engine, ok.s, signal);
  assert.deepEqual(ok.calls.map(c => c.id + ' ' + c.stage), ['claude draft', 'codex check', 'claude draft', 'codex check']);
  assert.match(ok.calls[2].prompt, /目标网络要停梯度/);
  assert.match(ok.calls[1].prompt, /q_target\[argmax_q\]/);
  assert.equal(ok.s.paper.methodFigure.status, 'done');
  assert.equal(ok.s.paper.methodFigure.chapter, '方法');
  await figure.ensure(ok.engine, ok.s, signal);
  assert.equal(ok.calls.length, 4, '正文和代码没变，不再画');
  ok.s.paper.sections[1].body = '用两个网络，定期同步。';
  ok.engine.runAI = async (id, p, o) => { ok.calls.push({ id, stage: o.stage }); return wrap('FIGURE_CHECK', { pass: true }); };
  await figure.ensure(ok.engine, ok.s, signal);
  assert.equal(ok.calls.at(-1).stage, 'check'); assert.equal(ok.calls.length, 5, '正文改了先核对旧图，还对就不重画');

  const no = setup([wrap('FIGURE_JSON', SPEC), wrap('FIGURE_CHECK', { pass: false, note: '错' }), { output: '不会' }]);
  await figure.ensure(no.engine, no.s, signal);
  assert.equal(no.calls.length, 3);
  assert.equal(no.s.paper.methodFigure.status, 'failed');
  assert.equal(figure.shown(no.s.paper), null);
});

test('原则上不收 AI 示意图的刊不画；画了要写进 AI 使用台账', async () => {
  const sn = setup([], { aiDisclosure: { venueId: 'springer-nature' } });
  await figure.ensure(sn.engine, sn.s, signal);
  assert.equal(sn.calls.length, 0);
  assert.match(sn.s.paper.methodFigure.note, /不接受/);
  const { collectLedger } = require('../src/ai-disclosure');
  const doc = { folder: '/p', paper: { sections: [], methodFigure: { key: 'k', spec: SPEC, by: 'claude', checker: 'codex', at: 1 } } };
  assert.deepEqual(collectLedger({ paperDoc: doc }).filter(e => e.category === 'conceptual_diagram').length, 2);
  doc.paper.aiDisclosure = { venueId: 'springer-nature' };
  assert.equal(collectLedger({ paperDoc: doc }).filter(e => e.category === 'conceptual_diagram').length, 0);
});

test('代码材料：核心代码在前，太长时说明只列了一部分；结果、相关工作不算方法章', () => {
  const got = code.collect([{ request: 'x', name: '研究', snapshot: { winner: { commit }, codePatch: { status: 'ok', patchText: PATCH } } }]);
  assert.ok(got.text.indexOf('agent.py') < got.text.indexOf('test/x.py'));
  assert.equal(got.cut, false);
  assert.equal(code.collect([{ request: 'x', snapshot: null }]), null);
  assert.equal(code.collect([{ request: 'x', snapshot: { codePatch: { status: 'ok', patchText: PATCH + '+' + 'x'.repeat(20000) } } }]).cut, true);
  assert.deepEqual(['方法', '实验设置', 'Method', '实验结果', '相关工作', '结论'].map(code.isMethod), [true, true, true, false, false, false]);
});
