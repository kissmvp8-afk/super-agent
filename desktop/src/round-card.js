'use strict';
// 一轮的成绩单（2026-12-22，用户「每轮实验成果的展示看看能不能再优化」）：把散在 state 里的数整理成页面能直接画的样子，一个数都不新算结论：
// 好不好、是不是运气仍只看 research.js 的复核结果（significance），这里只负责摆到一起。画在 renderer/round-card.js。
//   cards(state) -> Map(n -> card)，还没有判定（verdict）的轮次没有 card
//   card = { n, tone, word, best, tags, metrics: [{ key, label, unit, op, target, lanes: [{ kind, n, value, dots }] }], from, changed, bets, next, said, took }
//     tone    better / worse / unsure（和基线比）、first（基线自己）、rerun（换种子重跑或同一实验）、ablation、none（没得比）
//     lanes   基线 base、此前最好 best、这一轮 this；dots 是每个种子（或每份样本）自己的数
//     changed 评估脚本写的 settings 和起点那一轮不同的几项（from 是起点轮号）
//     bets    开跑前登记的猜想，和这一轮之后的判断
const { primaryMetric, valueOf, labelOf } = require('./research-report');
const { unitOf } = require('./metric-names');
const { unitTrials } = require('./research-records');
const { ofRound, forChat } = require('./research-figures');

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const WORDS = { better: '确实比基线好', worse: '确实比基线差', unsure: '和基线还分不出高下', first: '基线', rerun: '换种子重跑', ablation: '消融', none: '' };
const MAX_DOTS = 40, MAX_METRICS = 6, MAX_CHANGED = 8;

// each seed's own numbers on this round's code; older attempts on other code never join
function trials(r) {
  if (r.record) return unitTrials(r);
  const own = r.data?.seedRuns?.length ? r.data.seedRuns : [{ seed: r.trace?.seed, metrics: r.data?.metrics }];
  return [...(r.expertTrials || []).filter(t => t.commit && t.commit === r.trace?.commit), ...own];
}
function dotsOf(r, key) {
  // a gate summed over the seeds (the lowest seed's return): the dots are the per-seed numbers it was taken from
  const under = r.statisticsByMetric?.[key]?.perSeedOf || key;
  const bySeed = new Map();
  for (const t of trials(r)) {
    const v = num(t?.metrics?.[under]);
    if (v === null || !Number.isInteger(t.seed)) continue;
    (bySeed.get(t.seed) || bySeed.set(t.seed, []).get(t.seed)).push(v);
  }
  const dots = [...bySeed].sort((a, b) => a[0] - b[0]).map(([seed, vs]) => ({ seed, value: vs.reduce((a, b) => a + b, 0) / vs.length }));
  return dots.length > 1 ? dots.slice(0, MAX_DOTS) : [];
}

function metricsOf(state) {
  const list = (state.roadmap?.thresholds || []).filter(t => t?.key)
    .map(t => { const label = labelOf(t.label, t.key); return { key: t.key, label, unit: unitOf(t.unit, label) || '', op: t.op === '>=' ? '>=' : '<=', target: num(t.target) }; });
  const o = state.roadmap?.optimization;
  if (o?.key) {
    // what the rounds are ranked by comes first, whether or not it also has a threshold
    const at = list.findIndex(m => m.key === o.key);
    const label = labelOf(o.label, o.key);
    list.unshift(at >= 0 ? list.splice(at, 1)[0] : { key: o.key, label, unit: unitOf(o.unit, label) || '', op: o.direction === 'max' ? '>=' : '<=', target: null });
  }
  return list.slice(0, MAX_METRICS);
}

const plainRound = r => !r.ablationId && !r.seedOnly && !Number.isInteger(r.sameAs);
const comparable = (a, b) => (a.comparison?.scope || null) === (b.comparison?.scope || null);

function changedFrom(r, parent) {
  const now = r.data?.settings, was = parent?.data?.settings;
  if (!now || !was) return [];
  const out = [];
  for (const [key, s] of Object.entries(now)) {
    if (/seed/i.test(key)) continue;
    const old = was[key];
    if (old && String(old.value) === String(s.value)) continue;
    out.push({ label: clip(labelOf(s.label, key), 24), from: old ? old.value : null, to: s.value, unit: clip(s.unit || old?.unit, 12) });
  }
  return out.slice(0, MAX_CHANGED);
}

function card(state, r, metrics, primary, bestN) {
  if (!Array.isArray(r.verdict) || !metrics.length) return null;
  const earlier = state.rounds.filter(x => x !== r && x.n < r.n && Array.isArray(x.verdict));
  const base = r.n > 0 ? earlier.find(x => x.n === 0 && comparable(x, r)) || null : null;
  const beats = (a, b) => (primary.op === '>=' ? a > b : a < b);
  let top = null;
  if (primary) for (const x of earlier) {
    const v = plainRound(x) && comparable(x, r) ? valueOf(x, primary) : null;
    if (v !== null && (!top || beats(v, valueOf(top, primary)))) top = x;
  }
  const lanes = m => [[base, 'base'], [top && top !== base ? top : null, 'best'], [r, 'this']].flatMap(([x, kind]) => {
    const value = x && valueOf(x, m);
    return x && value !== null ? [{ kind, n: x.n, value, dots: dotsOf(x, m.key) }] : [];
  });
  const drawn = metrics.map(m => ({ ...m, lanes: lanes(m) })).filter(m => m.lanes.some(l => l.kind === 'this'));
  const tone = r.ablationId ? 'ablation' : !plainRound(r) ? 'rerun' : r.n === 0 ? 'first' : r.significance?.tone || 'none';
  // the round this one started from, when its own commit is known; else the round before it
  const parent = (r.baseCommit && [...earlier].reverse().find(x => x.change?.commit === r.baseCommit)) || earlier.at(-1) || null;
  const said = r.conclusion?.outcomes || [];
  const bets = (r.method?.design?.hypotheses || []).slice(0, 4).map(h => {
    const o = said.find(x => x.hypothesis === h.id);
    return { claim: clip(h.claim, 160), prediction: clip(h.prediction, 160), status: o?.status || null, reason: clip(o?.reason, 240) };
  });
  const after = state.rounds.find(x => x.n > r.n && x.plan?.title);
  const option = r.conclusion?.options?.[r.conclusion.recommended];
  const next = after ? { title: clip(after.plan.title, 60), n: after.n } : option ? { title: clip(option.title, 60), what: clip(option.what, 160) } : null;
  const passed = r.verdict.filter(t => t.pass).length;
  return { n: r.n, tone, word: WORDS[tone] ?? '', best: r.n === bestN, passed, total: r.verdict.length, metrics: drawn,
    from: parent ? parent.n : null, changed: changedFrom(r, parent), bets, next,
    took: num(r.startedAt) && num(r.endedAt) && r.endedAt > r.startedAt ? r.endedAt - r.startedAt : null };
}

function cards(state, bestN = null) {
  const out = new Map();
  if (!Array.isArray(state?.rounds)) return out;
  const metrics = metricsOf(state), primary = primaryMetric(state) || metrics[0];
  for (const r of state.rounds) {
    const c = card(state, r, metrics, primary, bestN);
    if (c && c.metrics.length) out.set(r.n, c);
  }
  return out;
}

// the chat's report card (research-report.js) in the colour of the same judgement, with the drawings of that round (实测图览)
function dress(report, state) {
  const c = cards(state).get(report.round), r = state?.rounds?.find(x => x.n === report.round);
  const figures = r ? forChat(ofRound(state, r)) : [];
  return { ...report, ...(c?.word && c.tone !== 'first' ? { tone: c.tone } : {}), ...(figures.length ? { figures } : {}) };
}

module.exports = { cards, dress };
