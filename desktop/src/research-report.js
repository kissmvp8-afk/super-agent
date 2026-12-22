'use strict';
// 研究层的汇报卡（2026-12-13，第四轮界面升级没做完的那一块）：一轮实验做完（挑完毛病、定下来），研究层在聊天室里说一句，
// 下面挂一条主指标的小曲线、几个关键数字。参照原型 ui-round4「一句大白话结论 + 小曲线 + 三个数字」。
//   roundReport(state, now) -> null | { round, text, report }
//     text   是给人看的一段话（手机、通知只看得到字，所以结论和数字都写进字里）；
//     report 是聊天室画卡片用的：{ request, round, metric: { label, unit, op, target }, points: [{ n, value }], facts: [..] }。
// 只报最近 6 小时里定下来的那一轮（软件升级后不会把老项目的每一轮都补报一遍）；消融实验、没有数的轮次不报。
// 主指标：路线图的第一条达标线；没有达标线、只比优劣的（optimization）用它要比的那个指标。

const TONES = ['better', 'worse', 'unsure', 'rerun'];   // how the round compares with the baseline (round-card.js)
const RECENT_MS = 6 * 3600e3;
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const fmt = v => (v === null ? '—' : Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toFixed(Math.abs(v) >= 10 ? 1 : Math.abs(v) >= 1 ? 2 : 3)));
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// (5th CartPole run) a roadmap that wrote 「回报」 as the unit of 「最低种子回报」 made the card read 「188 回报」: a unit that only
// repeats the metric's name is not a unit.
const { unitOf, readableName } = require('./metric-names');
const labelOf = (label, key) => (!label || label === key ? readableName(key) || key : label);
// the end of a conclusion, cut at a sentence end rather than in the middle of a word (「两组实…」)
function sentences(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const end = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
  return end > 0 ? cut.slice(0, end + 1) : clip(t, n);
}
// the metric the card draws: { key, label, unit, op ('<=' lower is better / '>='), target (null when only compared) }
function primaryMetric(state) {
  const t = Array.isArray(state?.roadmap?.thresholds) && state.roadmap.thresholds[0];
  if (t && t.key) {
    const label = labelOf(t.label, t.key);
    return { key: String(t.key), label, unit: unitOf(t.unit, label), op: t.op === '>=' ? '>=' : '<=', target: num(t.target) };
  }
  const o = state?.roadmap?.optimization;
  if (o && o.key) return { key: String(o.key), label: labelOf(o.label, o.key), unit: unitOf(o.unit, labelOf(o.label, o.key)), op: o.direction === 'max' ? '>=' : '<=', target: null };
  return null;
}

// a round's number on that metric: the judged value (the mean over its seeds) when it was judged, else what it measured
function valueOf(round, metric) {
  const hit = Array.isArray(round.verdict) && round.verdict.find(x => x && x.key === metric.key);
  return num(hit && hit.value) ?? num(round.comparison?.mean) ?? num(round.data?.metrics?.[metric.key]);
}

// Preserve raw run data for replay. A published round uses the numbers that actually decided it.
function reportedMetrics(round, objectiveKey) {
  const metrics = { ...round.data?.metrics };
  for (const t of round.verdict || []) {
    if (Number.isFinite(t.value) && Object.hasOwn(metrics, t.key)) metrics[t.key] = t.value;
  }
  if (objectiveKey && round.comparison?.result === 'confirmed' && Number.isFinite(round.comparison.mean))
    metrics[objectiveKey] = round.comparison.mean;
  return metrics;
}

// The whole run on that metric, for a curve drawn in the conversation (renderer/answer-blocks.js, `名字 | @需求编号`): the rounds as they
// are in the record, a round without a number left out.
function mainSeries(state) {
  const metric = primaryMetric(state);
  if (!metric || !Array.isArray(state?.rounds)) return null;
  return { label: metric.label, unit: metric.unit || '', goal: metric.target,
    points: state.rounds.map(r => ({ n: r.n, v: valueOf(r, metric) })).filter(p => Number.isInteger(p.n) && p.v !== null) };
}

const better = (metric, a, b) => (metric.op === '>=' ? b > a : b < a);

function roundReport(state, now = Date.now()) {
  if (!state || !Array.isArray(state.rounds)) return null;
  const metric = primaryMetric(state);
  if (!metric) return null;
  const decided = state.rounds.filter(r => r && r.step === 'decided' && !r.ablationId);
  const r = decided[decided.length - 1];
  if (!r || !num(r.endedAt) || now - r.endedAt > RECENT_MS || now < r.endedAt - 60e3) return null;
  const value = valueOf(r, metric);
  if (value === null) return null;
  // (11th CartPole run) a round the app found bit-identical to an earlier one (same seed, same numbers: sameAs) repeated that
  // experiment; it is no new evidence, so it is never what a later round is compared with (round 4 read 「比上一轮好 162%」
  // against round 3, a re-run of round 0), nor the best
  const points = decided.map(x => ({ n: x.n, value: valueOf(x, metric), ...(num(x.endedAt) ? { at: x.endedAt } : {}), ...(x.seedOnly ? { rerun: true } : {}),
    ...(Number.isInteger(x.sameAs) ? { twinOf: x.sameAs } : {}) })).filter(p => p.value !== null).slice(-24);
  // (9th CartPole run) a re-run with other seeds is not what the next round is compared with: the rounds after it go back to the usual
  // seeds, so they (and the re-run itself) are compared with the last round run on those
  const prev = points.slice(0, -1).filter(p => !p.rerun && p.twinOf === undefined).at(-1) || null;
  const skipped = prev ? points.slice(points.indexOf(prev) + 1, -1) : [];
  const skipNote = skipped.some(p => p.rerun) ? '（同一组种子）'
    : skipped.length ? '（' + skipped.map(p => '第 ' + p.n + ' 轮').join('、') + '是重跑，不算）' : '';
  const prevName = !prev ? '' : !skipped.length ? '上一轮' : (prev.n ? '第 ' + prev.n + ' 轮' : '基线') + skipNote;
  // (5th CartPole run) a re-run of the same settings with other seeds was reported 「更好 84%」 and as the best: it is neither
  const best = points.filter(p => !p.rerun && p.twinOf === undefined).reduce((b, p) => (!b || better(metric, b.value, p.value) ? p : b), null);
  const unit = metric.unit ? ' ' + metric.unit : '';
  const name = r.n ? '第 ' + r.n + ' 轮' : '基线';
  const parts = [metric.label + ' ' + fmt(value) + unit];
  const twin = Number.isInteger(r.sameAs);
  if (twin) parts.push('和第 ' + r.sameAs + ' 轮逐位相同、种子也一样，是同一个实验的重跑，不算新证据');
  else if (prev && prev.value !== value) {
    const pct = prev.value ? Math.abs((value - prev.value) / prev.value) * 100 : 0;
    const by = pct >= 1 ? Math.round(pct) + '%' : fmt(Math.abs(value - prev.value));
    const way = better(metric, prev.value, value) ? '好' : '差';
    if (r.seedOnly) parts.push('设置没变、只换了种子，比' + prevName.replace(skipNote, '') + way + ' ' + by + '，这是种子带来的起伏，不算进步也不算退步');
    else parts.push('比' + prevName + way + (pct >= 1 ? ' ' + Math.round(pct) + '%' : ''));
  }
  const op = metric.op === '>=' ? '≥' : '≤';
  if (metric.target !== null) {
    const met = metric.op === '>=' ? value >= metric.target : value <= metric.target;
    parts.push(met ? '已达到目标 ' + op + ' ' + fmt(metric.target) : '离目标 ' + op + ' ' + fmt(metric.target) + ' 还差 ' + fmt(Math.abs(metric.target - value)));
  }
  const lead = name + '做完了：' + parts.join('，') + '。';
  const said = sentences(r.conclusion && r.conclusion.text, 240);
  const facts = [name + (r.seedOnly ? ' · 换种子重跑' : twin ? ' · 第 ' + r.sameAs + ' 轮的重跑' : '')];
  if (best && best.n !== r.n) facts.push('最好 ' + fmt(best.value) + unit + ' · 第 ' + best.n + ' 轮');
  else if (points.length > 1 && !r.seedOnly && !twin) facts.push('目前最好');
  const verdict = Array.isArray(r.verdict) ? r.verdict : [];
  if (verdict.length > 1) facts.push(verdict.filter(x => x && x.pass).length + ' / ' + verdict.length + ' 项达标');
  const seeds = Array.isArray(r.data?.seedRuns) ? r.data.seedRuns.length : 0;
  if (seeds > 1) facts.push(seeds + ' 个种子');
  return {
    round: r.n,
    text: lead + (said ? said : ''),
    report: { request: String(state.request || ''), round: r.n, metric: { label: clip(metric.label, 40), unit: clip(metric.unit, 12), op: metric.op, target: metric.target },
      points, facts: facts.slice(0, 4) },
  };
}

// what floors.js keeps of a report (the chat message carries it): known fields, numbers, short words
function cleanReport(rep) {
  if (!rep || typeof rep !== 'object') return null;
  const points = (Array.isArray(rep.points) ? rep.points : []).map(p => ({ n: Number.isInteger(p?.n) ? p.n : 0, value: num(p?.value), ...(num(p?.at) ? { at: p.at } : {}) }))
    .filter(p => p.value !== null).slice(-24);
  if (!points.length) return null;
  const m = rep.metric || {};
  const plain = v => (typeof v === 'number' ? num(v) : typeof v === 'string' ? clip(v, 40) : null);
  const changed = (Array.isArray(rep.changed) ? rep.changed : []).slice(0, 4)
    .map(c => ({ label: clip(c?.label, 24), from: plain(c?.from), to: plain(c?.to), unit: clip(c?.unit, 12) })).filter(c => c.label && c.to !== null);
  return { request: clip(rep.request, 80), round: Number.isInteger(rep.round) ? rep.round : 0,
    metric: { label: clip(m.label, 40), unit: clip(m.unit, 12), op: m.op === '>=' ? '>=' : '<=', target: num(m.target) },
    points, facts: (Array.isArray(rep.facts) ? rep.facts : []).slice(0, 4).map(f => clip(f, 40)).filter(Boolean),
    ...(TONES.includes(rep.tone) ? { tone: rep.tone } : {}), ...(changed.length ? { changed } : {}) };
}

module.exports = { valueOf, labelOf, sentences, reportedMetrics, mainSeries, roundReport, cleanReport, primaryMetric, RECENT_MS };
