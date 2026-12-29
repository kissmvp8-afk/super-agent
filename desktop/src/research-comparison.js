'use strict';

const { createHash } = require('node:crypto');
const { safeInventoryPath } = require('./project-assets');

const seeds = [42, 137, 256, 512, 1024];
const metricKey = /^[A-Za-z][A-Za-z0-9_./-]{0,59}$/;
function objective(input) {
  const { key, direction, budgetKey, budget, pilotBudget, rounds, evaluationFiles } = input;
  if (typeof key !== 'string' || typeof budgetKey !== 'string' || !metricKey.test(key) || !metricKey.test(budgetKey) || key === budgetKey ||
      !['min', 'max'].includes(direction) || !Number.isFinite(budget) || budget <= 0 ||
      (pilotBudget !== undefined && (!Number.isFinite(pilotBudget) || pilotBudget <= 0 || pilotBudget >= budget)) ||
      !Number.isInteger(rounds) || rounds < 2 || rounds > 10 ||
      !Array.isArray(evaluationFiles) || !evaluationFiles.length || evaluationFiles.length > 8 ||
      !evaluationFiles.every(safeInventoryPath)) throw Error('比较方案需指定指标、增减方向、每次相同的实测训练量、2～10 个候选（含基线）和固定的评估文件');
  return { key, direction, budgetKey, budget, ...(pilotBudget === undefined ? {} : { pilotBudget }), rounds, evaluationFiles: [...new Set(evaluationFiles)].sort() };
}
function scope(state) {
  const { optimization, thresholds, train, eval: evaluate, targetSeeds } = state.roadmap;
  const start = state.jointBase || state.cycleResume || state.resume;
  const initial = start && [start.n, start.commit, start.machine, start.sourceFolder, start.checkpoint, start.config,
    start.remote?.machine, start.remote?.checkpoint, start.remote?.config];
  return createHash('sha256').update(JSON.stringify([optimization, thresholds, train, evaluate, targetSeeds || 1,
    state.protocol?.id, state.machine, state.cycleStarts?.at(-1)?.n || 1, initial, ...(state.roadmap.replicationSeeds ? [state.roadmap.replicationSeeds] : [])])).digest('hex');
}
function requiredSeeds(state) {
  return state.roadmap.replicationSeeds || seeds.slice(0, Math.max(2, state.roadmap.targetSeeds || 1));
}
function shortPilot(state, r) {
  return Boolean(r.comparison && state.roadmap.optimization.pilotBudget && !r.comparison.pilot);
}
function runBudget(state, r) {
  const o = state.roadmap.optimization;
  return shortPilot(state, r) ? o.pilotBudget : o.budget;
}
function eligibleRun(state, r) {
  if (r.basisChanged) return false;
  const { key, budgetKey } = state.roadmap.optimization;
  const metrics = r.data.metrics;
  return r.run?.ok === true && r.trace?.commit === r.change?.commit && !r.seedIgnored &&
    Number.isFinite(metrics[key]) && metrics[budgetKey] === runBudget(state, r) &&
    state.roadmap.thresholds.every(t => Number.isFinite(metrics[t.key]) &&
      (t.op === '<=' ? metrics[t.key] <= t.target : metrics[t.key] >= t.target)) &&
    (!state.protocol || (r.coverage?.protocol === state.protocol.id && r.coverage.planned > 0 &&
      r.coverage.counts.passed === r.coverage.planned));
}
// Each seed contributes once, after the same revision and the same evaluation have passed review.
function samples(state, r, cohort) {
  if (r.step !== 'decided' || r.critique?.verdict !== 'ok' || r.expertProblems?.length || shortPilot(state, r) ||
      !r.comparison?.evaluator || r.comparison.scope !== cohort || !eligibleRun(state, r)) return new Map();
  const trials = (r.expertTrials || []).filter(t => t.comparable && t.commit === r.trace.commit);
  const own = r.data.seedRuns?.length ? r.data.seedRuns : [{ seed: r.trace.seed, metrics: r.data.metrics }];
  return new Map([...trials, ...own]
    .map(t => [t.seed, t.metrics[state.roadmap.optimization.key]]));
}
const improves = (candidate, incumbent, direction) => direction === 'min' ? candidate < incumbent : candidate > incumbent;
function ranking(state, rounds = state.rounds, cohort = scope(state)) {
  const required = requiredSeeds(state);
  let winner = null;
  for (const round of rounds) {
    const values = samples(state, round, cohort);
    if (!required.every(s => values.has(s))) continue;
    const mean = required.reduce((sum, s) => sum + values.get(s), 0) / required.length;
    if (!winner || improves(mean, winner.mean, state.roadmap.optimization.direction)) winner = { round, mean, pilot: round.comparison.pilot?.metrics[state.roadmap.optimization.key] ?? values.get(required[0]) };
  }
  return winner;
}
function validPilot(state, round) {
  return round.step === 'decided' && round.critique?.verdict === 'ok' && !round.expertProblems?.length &&
    Boolean(round.comparison?.evaluator) && round.comparison.scope === scope(state) &&
    round.trace?.seed === requiredSeeds(state)[0] && eligibleRun(state, round);
}
// Read-only. Compare only pilot evidence, never the candidate's future seed results.
// A second gain like the last observed interval is an optimistic scenario, not a forecast.
function recommend(state, offers, budget) {
  const { QuotaPlan } = require('./quota-plan');
  const fork = require('./research-fork');
  const o = state.roadmap.optimization;
  if (!o?.pilotBudget) return null;
  const cohort = scope(state), incumbent = ranking(state);
  const sign = o.direction === 'min' ? -1 : 1;
  const explored = state.rounds.some(r => r.comparison?.scope === cohort && r.comparison.exploration);
  const choices = [];
  for (const { round: r, allowed, cost, paid } of offers) {
    if (!r?.comparison || !shortPilot(state, r) ||
        !r.trace?.commit || !r.data?.metrics || !validPilot(state, r) ||
        (incumbent && r.comparison.evaluator !== incumbent.round.comparison.evaluator)) continue;
    const terms = QuotaPlan.validationTerms({ allowed, cost, paid }, budget);
    if (!terms) continue;
    const { voi, exploration } = fork.validationValue(r.data, o.key, sign, incumbent, cost);
    if (exploration && (explored || voi <= 0)) continue;
    if (Number.isFinite(voi)) choices.push({ n: r.n, cost, voi, exploration, terms, requiresApproval: true });
  }
  return fork.winner(choices, (a, b) => a.voi > b.voi);
}
function needsConfirmation(state, round) {
  const required = requiredSeeds(state);
  let pilotValue;
  if (shortPilot(state, round)) {
    if (!validPilot(state, round)) return false;
    pilotValue = round.data.metrics[state.roadmap.optimization.key];
  } else {
    const values = samples(state, round, scope(state));
    if (!values.has(required[0]) || required.every(s => values.has(s))) return false;
    if (round.comparison?.pilot) return true;
    pilotValue = values.get(required[0]);
  }
  const incumbent = ranking(state, state.rounds.filter(r => r !== round));
  return !incumbent || improves(pilotValue, incumbent.pilot, state.roadmap.optimization.direction);
}
function exhausted(state) {
  const cohort = scope(state);
  return state.rounds.filter(r => !r.basisChanged && r.comparison?.scope === cohort).length >= state.roadmap.optimization.rounds;
}
async function stamp(ws, commit, files) {
  const tree = await ws.git(['--literal-pathspecs', 'ls-tree', '-z', commit, '--', ...files]);
  const entries = tree.split('\0').filter(Boolean);
  if (entries.length !== files.length || !entries.every(row => /^100(?:644|755) blob /.test(row)))
    return null;
  return createHash('sha256').update(tree).digest('hex');
}
async function startFrom(ws, round, base) {
  const branch = 'research-candidate-' + round.n;
  if ((await ws.git(['symbolic-ref', '--short', 'HEAD'])).trim() === branch) return;
  if ((await ws.git(['status', '--porcelain'])).trim()) throw Error('研究工作副本里有未保存的改动，请先核对再切换候选');
  await ws.git(['switch', '--no-overwrite-ignore', '-c', branch, base]);
}
module.exports = { recommend, objective, scope, requiredSeeds, eligibleRun, shortPilot, runBudget, ranking, needsConfirmation, exhausted, stamp, startFrom };
