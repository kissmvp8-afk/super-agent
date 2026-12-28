'use strict';
// 研究层的过程卡上直接画出来的东西（2026-12-28，用户选「关键内容直接画在卡上」）：正在跑的训练曲线对着目标线、每一轮的成绩、这一轮过没过
// 门槛、审出和挑出的每一条、结论原文、下一轮的几条路。只搬账上有的；画法在 renderer/run-card.js 的 figure。
//   draw(state, lanes, past) -> lanes   lanes：run-lanes.js serial 做好的几步
//   figs：{ kind: 'curve', key, label, unit, op, target, points: [[步, 数]] }
//         { kind: 'rounds', label, unit, target, items: [{ n, title, v, pass, best }] }
//         { kind: 'marks', items: [{ label, unit, v, target, op, pass }] }
//         { kind: 'ways', items: [{ title, what, rec, stop }] }
const { primaryMetric } = require('./research-report');
const { readableName, unitOf } = require('./metric-names');

const POINTS = 80;
const num = v => (Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(+v) ? +v : null);
const thin = list => (list.length <= POINTS ? list : Array.from({ length: POINTS }, (_, i) => list[Math.round(i * (list.length - 1) / (POINTS - 1))]));
const plain = k => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// the numbers a training is printing: the one the round is judged by when it prints that, with its bar; else the first it prints
function curve(series, metric) {
  const all = Object.entries(series || {}).map(([k, pts]) => [k, (Array.isArray(pts) ? pts : []).filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])).map(p => [p[0], p[1]])]).filter(([, pts]) => pts.length > 1);
  const mine = metric && (all.find(([k]) => k === metric.key) || all.find(([k]) => plain(k) === plain(metric.key))), hit = mine || all[0];
  if (!hit) return null;
  return { kind: 'curve', key: hit[0], label: mine ? metric.label : readableName(hit[0]) || hit[0], unit: mine ? metric.unit || '' : '', points: thin(hit[1]),
    ...(mine && metric.target !== null ? { target: metric.target, op: metric.op } : {}) };
}
function rounds(past, metric) {
  const label = past.findLast(r => num(r.value) !== null)?.label;   // rounds judged by another measure do not stand on the same scale
  const items = past.filter(r => num(r.value) !== null && r.label === label).map(r => ({ n: r.n, title: r.title && r.title !== '基线' ? r.title : '', v: r.value, pass: Boolean(r.pass), ...(r.best ? { best: true } : {}) }));
  const target = past.findLast(r => r.label === label && num(r.target) !== null)?.target;
  return items.length ? { kind: 'rounds', label, unit: metric?.label === label ? metric.unit || '' : '', ...(target !== undefined ? { target } : {}), items } : null;
}
function marks(verdict, thresholds = []) {
  const items = (Array.isArray(verdict) ? verdict : []).filter(t => t?.key && num(t.value) !== null).slice(0, 4).map(t => {
    const label = t.label && t.label !== t.key ? t.label : readableName(t.key) || t.key;
    return { label, unit: unitOf(thresholds.find(x => x.key === t.key)?.unit ?? t.unit, label) || '', v: num(t.value), ...(num(t.target) !== null ? { target: num(t.target), op: String(t.op || '') } : {}), pass: Boolean(t.pass) };
  });
  return items.length ? { kind: 'marks', items } : null;
}
const ways = c => ({ kind: 'ways', items: c.options.filter(o => o?.title).slice(0, 4).map((o, i) => ({ title: o.title, what: o.what || '', ...(i === c.recommended ? { rec: true } : {}), ...(o.stop ? { stop: true } : {}) })) });
// a whole passage: two lines of it show, the rest opens at a tap
const whole = (id, icon, text, state = 'done') => (text ? [{ id, icon, text: String(text).trim(), state, fold: true }] : []);
const problems = (x, id) => (x && x.verdict !== 'ok' ? (x.problems || []).filter(Boolean).slice(0, 12).flatMap((p, i) => whole(id + i, 'alert', p)) : []);

// the line that only says the step's name again keeps what it rests on, under that name
const basis = l => ({ ...l, steps: l.steps.flatMap(s => (s.id !== 'now' || s.text !== l.title ? [s] : s.more ? [{ ...s, text: '依据', state: 'done' }] : [])) });

function draw(state, lanes, past = []) {
  const r = state?.rounds?.at(-1);
  if (!state?.confirmed || !r || r.step === 'fork') return lanes;
  const metric = primaryMetric(state);
  // the facts these say in short (floor-steps.js roundFacts) make way for the thing itself
  const put = (l, { steps = [], fig = null, gone = [] }) => ({ ...l, steps: [...l.steps.filter(s => !gone.includes(s.id)), ...steps], ...(fig ? { fig } : {}) });
  return lanes.map(l => {
    if (l.id === 'past') { const fig = rounds(past, metric); return fig ? { ...l, steps: [], fig, keep: true } : l; }
    if (l.state === 'wait') return l;
    if (l.part === 'step:change') {
      const plan = r.plan && [r.plan.title, r.plan.what].filter(Boolean).join('：');
      return put(l, { gone: ['f方案', 'f改了'], steps: [...whole('plan', 'think', plan && '方案：' + plan), ...whole('did', 'code', r.change?.summary && '改了：' + r.change.summary)] });
    }
    if (l.part === 'step:review') { const said = problems(r.review, 'q'); return said.length ? { ...put(l, { gone: ['f审出'], steps: said }), ...(l.state === 'done' ? { end: '审出 ' + said.length + ' 条' } : {}) } : l; }
    if (l.part === 'step:critique') { const said = problems(r.critique, 'q'); return said.length ? { ...put(l, { gone: ['f挑出'], steps: said }), ...(l.state === 'done' ? { end: '挑出 ' + said.length + ' 条' } : {}) } : l; }
    if (l.part === 'step:analyze') return put(l, { gone: ['f结果', 'f结论'], steps: whole('concl', 'think', r.conclusion?.text), fig: marks(r.verdict, state.roadmap?.thresholds) });
    if (l.part === 'step:run') { const fig = curve(r.run?.live?.series, metric); return fig ? put(basis(l), { fig }) : l; }
    if (l.part === 'step:next' && r.conclusion?.options?.length) return put(l, { fig: ways(r.conclusion) });
    return l;
  });
}

module.exports = { draw, basis, curve, rounds, marks };
