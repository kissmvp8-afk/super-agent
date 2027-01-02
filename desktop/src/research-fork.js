'use strict';
const cloud = require('./cloud-drivers');
// 研究层多候选分叉（只在这条需求用了 /swarm N 时，slash-commands.js / swarm.js）：上一轮的结论给了几个下一步方案，原来只按推荐的
// 那个往下做；现在同一轮把推荐的和其余几个一起试。每个方案是一条看不见的「分支研究」（research.js 的同一套流程：改配置 → 审改动 →
// 跑训练 → 写结论 → 挑毛病），各有一份从主线当前版本分出来的工作副本（workspace.js forkFrom），训练在训练机上各自的独立目录里跑
// （machine.js isolate），能同时跑几个由训练机的槽位决定。都做完后按门槛挑最好的一个，并回主线：主线的这一轮就是它，代码版本
// 也接过来（workspace.js takeFrom）；其余方案的结果记在这一轮的 fork.children 里，供比较。
// 哪里不合适就不分叉，照旧一个方案一个方案做：不是自动往下走的一轮（用户自己选的方案）、租的训练机（要算钱）、线下录入数据、
// 比较模式 / 消融 / 实验协议 / 联合实验 / 递单 / 接着旧权重跑。分叉全失败时，这一轮改回只做推荐的方案。
const { isDeepStrictEqual } = require('node:util');

const MAX = 6;

// Whether this round may try several plans side by side.
function eligible(state, action, n, machine) {
  if (!Number.isInteger(n) || n < 2 || action?.kind !== 'begin' || action.auto !== true) return false;
  if (action.ablationId || action.joint || action.ticket || state.forkOf || state.noForkAt === action.n) return false;
  if (!machine || machine.paid || cloud.managed(machine)) return false;
  if (state.roadmap?.collection === 'manual' || state.roadmap?.optimization || state.ablation || state.protocol || state.jointBase || state.cycleResume || state.resume) return false;
  return plans(state, action, n).length >= 2;
}

// The plans to try: the one the round would take anyway first, then the other options of the last conclusion (not "stop here"), at most n.
function plans(state, action, n) {
  const last = state.rounds.at(-1);
  const out = [action.plan];
  for (const o of last?.conclusion?.options || []) {
    if (out.length >= Math.min(n, MAX)) break;
    if (!o || o.stop || typeof o.what !== 'string' || !o.what.trim()) continue;
    if (out.some(p => isDeepStrictEqual(p, o) || (p.title === o.title && p.what === o.what) || require('./swarm-tree').samePlan(p, o))) continue;
    out.push(o);
  }
  return out;
}

// A branch's own request id (research.js file(): letters, digits, _ and -; at most 80).
function childId(parent, n, i) {
  const id = String(parent).slice(0, 64) + '-r' + n + 'c' + i;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error('分支研究的编号不对');
  return id;
}

// A branch's state: the main line's history and roadmap, its last round told to try `plan` next. It never forks again, never finishes
// the floor, never asks the user (research.js stops it once its round is decided).
function childState(parent, plan, id, commit, now) {
  const s = structuredClone(parent);
  for (const k of ['budgetEnvelope', 'pivot', 'pivotLatch', 'pivotChoices', 'pivotTransfer', 'pivotStop', 'publicationPending', 'evidenceReview',
    'resumeAfterDecision', 'waitingSlot', 'cycleCommandNeeded', 'noForkAt']) delete s[k];
  for (const k of ['models', 'slot', 'spent']) delete s[k];
  Object.assign(s, { request: id, forkOf: { parent: parent.request, n: parent.rounds.length ? parent.rounds.at(-1).n + 1 : 0, commit },
    status: 'idle', ask: null, log: [], createdAt: now, sinceUser: 0 });
  const last = s.rounds.at(-1);
  if (last) { delete last.publishingOffice; last.next = plan; }
  return s;
}

// What a round is compared on: every threshold, in the direction its own operator says.
const objectivesOf = thresholds => (thresholds || []).filter(t => t?.key && ['<=', '>='].includes(t.op))
  .filter((t, i, all) => all.findIndex(x => x.key === t.key) === i)
  .map(t => ({ key: t.key, direction: t.op === '<=' ? 'min' : 'max' }));

// Non-dominated layers of one fork, in the order given: [{ paretoFront, paretoRank }], 1 is the front; null for a round that misses
// a number (it cannot be compared). null as a whole when there is only one metric, or fewer than two rounds to compare.
// `rank` is core/research-metrics.js paretoRank, handed in by research.js: that file reads valueOf from here, and modules never
// require each other in a circle (architecture.test.js).
function paretoLayers(rounds, thresholds, rank) {
  const axes = objectivesOf(thresholds);
  if (typeof rank !== 'function' || axes.length < 2 || rounds.length < 2) return null;
  let left = rounds.map((r, id) => ({ id, verdict: r?.verdict, metrics: r?.data?.metrics || {} }));
  const out = rounds.map(() => null);
  for (let layer = 1; left.length; layer++) {
    const front = new Set(rank(left, axes).filter(row => row.paretoFront).map(row => row.id));
    if (!front.size) break;
    for (const id of front) out[id] = { paretoFront: layer === 1, paretoRank: layer };
    left = left.filter(row => !front.has(row.id));
  }
  return out.some(Boolean) ? out : null;
}

// The branch whose round did best: more thresholds met and the main metric, as research.js better() ranks rounds. With several
// metrics and `rank`, a round another one beats or equals on every metric is out first. A round with a number missing has no layer
// and stays in: better() already counts the missing number against it.
function winner(rounds, better, thresholds = [], { rank = null } = {}) {
  const real = rounds.filter(Boolean);
  const layers = paretoLayers(real, thresholds, rank);
  let top = null;
  for (const [i, r] of real.entries()) if (!(layers?.[i]?.paretoRank > 1) && (top === null || better(r, top, thresholds))) top = r;
  return top;
}

// (9th CartPole run) the plans not taken were only on the swarm card: what each measured on the main metric travels with them into the
// paper's facts, the reproduction package and the round list. A branch's number on a metric: its judged value (mean over its seeds, or
// the summed per-seed figure a threshold asks for) when judged, else what it measured.
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
function valueOf(c, key) {
  if (!c || !key) return null;
  const hit = Array.isArray(c.verdict) && c.verdict.find(t => t && t.key === key);
  return num(hit && hit.value) ?? num(c.metrics?.[key]);
}
// Pilot-only value per unit of validation cost. Never use this score to choose a final result.
function validationValue(data, key, sign, incumbent, cost) {
  const value = valueOf(data, key);
  const lead = incumbent ? sign * (value - incumbent.pilot) : 0;
  const points = data.curves?.[key];
  const prev = points?.at?.(-2), last = points?.at?.(-1);
  const gain = last?.[1] === value && last[0] > prev?.[0] && Number.isFinite(prev[1])
    ? Math.max(0, sign * (value - prev[1])) : 0;
  const exploration = Boolean(incumbent && lead <= 0);
  // Equal weight to a plateau and continued improvement. First establish a baseline.
  const voi = incumbent ? (Math.max(0, lead) + Math.max(0, lead + gain)) / (2 * cost) : 1 / cost;
  return { voi, exploration };
}
const fmt = v => (Math.abs(v) >= 100 ? String(+v.toFixed(1)) : String(+v.toPrecision(4)));

// The plans tried beside the adopted one: [{ title, key, value, passed, met, total }] (or { title, failed } when it did not finish).
// `metric` is research-report.primaryMetric(state).
function alternatives(round, metric) {
  const kids = Array.isArray(round?.fork?.children) ? round.fork.children : [];
  return kids.filter(c => !c.chosen).map(c => c.done && !c.failed
    ? { title: String(c.title || ''), key: metric?.key || null, value: valueOf(c, metric?.key), passed: Boolean(c.passed), met: c.met ?? null, total: c.total ?? null }
    : { title: String(c.title || ''), failed: String(c.failed || '没做完').slice(0, 120) });
}

// How a branch did, in a few words: its main number first (「最低回报 103.1，1/3 达标」), as the swarm card and the log show it.
function result(c, metric) {
  if (c.failed) return '没做完';
  if (!c.done) return '方案试验中';
  const v = valueOf(c, metric?.key);
  // (12th CartPole run) 「2/3 达标」 read as two seeds of three: it counts the round's thresholds
  const reach = c.passed ? '全部达标' : (c.total ?? 0) + ' 项门槛过了 ' + (c.met ?? 0) + ' 项';
  if (v === null) return reach;
  // (10th CartPole run) 「Zoo 参数 5 个种… 103.1」 was cut inside the metric's name, and a plan that missed the main bar read only
  // 「2/3 达标」 after its number: the name is shortened only by words that say how it was measured, and a miss is said first.
  const main = mainPass(c, metric, v);
  return shortLabel(metric.label || metric.key) + ' ' + fmt(v) + (metric.unit ? ' ' + metric.unit : '') + (main === false && !c.passed ? ' 没过' : '') + '，' + reach;
}

// A metric's name for a card: without the part that says over how many seeds or in brackets how it is counted. Never cut inside it.
function shortLabel(label) {
  const full = String(label || '').replace(/\s+/g, ' ').trim();
  // (15th CartPole run) 「Zoo 参数 最低的评估平均回报」: where a cut part sat next to Chinese, no space is left in its place
  const cjk = /[\u3400-\u9fff\uf900-\ufaff]/;
  const short = full.replace(/[（(][^）)]*[）)]/g, '\0').replace(/\d+\s*(?:个|组)?\s*(?:随机)?种子\s*(?:的|中|里|上|下)?/g, '\0')
    .replace(/\s*\0[\s\0]*/g, (m, at, str) => {
      const before = str[at - 1] || '', after = str[at + m.length] || '';
      return !before || !after || cjk.test(before) || cjk.test(after) ? '' : ' ';
    }).replace(/\s+/g, ' ').trim();
  return short.length >= 2 ? short : full;
}

// Whether the branch met the main threshold: its judged pass, else its number against the target. null when that is not known.
function mainPass(c, metric, v) {
  const hit = Array.isArray(c.verdict) && c.verdict.find(t => t && t.key === metric?.key);
  if (hit && typeof hit.pass === 'boolean') return hit.pass;
  if (v === null || num(metric?.target) === null) return null;
  return metric.op === '<=' ? v <= metric.target : v >= metric.target;
}

// What a branch has measured, for the 白板's flow: the same words as result() once it is judged, the bare number while it goes on.
// '' when nothing was measured.
function measured(c, metric) {
  const v = valueOf(c, metric?.key);
  if (c.done && !c.failed && c.total) return result(c, metric);
  return v === null ? '' : shortLabel(metric.label || metric.key) + ' ' + fmt(v) + (metric.unit ? ' ' + metric.unit : '');
}
// The numbers of a branch's round, kept on its line: { metrics, verdict, passed, met, total }.
function scores(round) {
  const verdict = Array.isArray(round?.verdict) ? round.verdict : [];
  return { passed: Boolean(round?.passed), met: verdict.filter(t => t.pass).length, total: verdict.length, metrics: round?.data?.metrics || null,
    // the judged numbers too (a summed per-seed threshold such as the lowest seed's return is not in data.metrics)
    verdict: verdict.map(t => ({ key: t.key, value: Number.isFinite(t.value) ? t.value : null, pass: Boolean(t.pass) })) };
}

// One line per branch for the log and the page.
function summary(children, metric = null) {
  return children.map(c => '「' + c.title + '」' + (c.chosen ? '（采用）' : '') + '：' + (c.failed ? '没做完，' + String(c.failed).slice(0, 60)
    : result(c, metric) + (Number.isInteger(c.paretoRank) ? '，' + (c.paretoRank === 1 ? '综合各指标没有被别的方案比下去' : '综合各指标排在第 ' + c.paretoRank + ' 层') : ''))).join('；');
}

// (2026-12-15 用户：「分开的三路分别改了什么参数，这些都要展示」) What a branch's round has done so far, kept on its line in the main
// line's round.fork.children (the branch's own record is removed once the fork is decided): the step it is on, what it changed,
// the settings and seed it trained with. Only short words; the page shows them in the floor's steps and the board's 导图.
// pareto: this round's row of paretoLayers, once the whole fork is compared.
function snapshot(round, pareto = null) {
  if (!round) return {};
  const cut = (t, n) => String(t || '').slice(0, n);
  return {
    ...(round.step ? { step: round.step === 'stuck' ? round.stuckAt || 'stuck' : round.step } : {}),
    ...(round.change?.summary ? { change: { summary: cut(round.change.summary, 600), files: (round.change.files || []).slice(0, 12).map(f => cut(f, 120)) } } : {}),
    ...(round.change?.by ? { who: cut(round.change.by, 20) } : {}),
    ...(round.data?.settings && typeof round.data.settings === 'object' && !Array.isArray(round.data.settings)
      ? { settings: Object.fromEntries(Object.entries(round.data.settings).slice(0, 12).filter(([, v]) => JSON.stringify(v ?? null).length <= 300)) } : {}),
    ...(round.trace?.seed !== undefined && round.trace?.seed !== null ? { seed: round.trace.seed } : round.nextSeed !== undefined && round.nextSeed !== null ? { seed: round.nextSeed } : {}),
    ...(round.allocation ? { allocation: { ...round.allocation } } : {}),
    ...(pareto ? { paretoFront: pareto.paretoFront, paretoRank: pareto.paretoRank } : {}),
  };
}

// 并行过程卡 (run-lanes.js): when a branch went from one step to the next, kept on its line: c.log = [{ step, at }]; c.endedAt once it is over
function trace(c, now = Date.now()) {
  const step = c.step, last = c.log?.at(-1);
  if (c.started && !c.endedAt && step && step !== 'decided' && last?.step !== step) c.log = [...(c.log || []), { step, at: now }].slice(-20);
  if ((c.done || c.failed) && !c.endedAt) c.endedAt = now;
}

module.exports = { measured, scores, trace, snapshot, eligible, plans, childId, childState, paretoLayers, winner, summary, alternatives, result, valueOf, validationValue, MAX };
