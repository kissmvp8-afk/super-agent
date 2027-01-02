'use strict';
const cloud = require('./cloud-drivers');
const { reference } = require('./shared-context');
const ablations = require('./research-ablation');
const registry = require('./protocol-registry');
const { isDeepStrictEqual } = require('node:util');
const { assetPath, safeInventoryPath } = require('./project-assets');
const { writeStateJson } = require('./state-json');
const stepTrail = require('./step-trail');
const { FloorRuns } = require('./floor-runs');
const { setTimeout: delay } = require('node:timers/promises');
const { SingleFlight } = require('./single-flight');
const { pending: pendingOpinion } = require('./planning-review');
// A research floor (docs/desktop-floors-research.md "研究层"): one experiment roadmap (a goal, a few numeric thresholds, a training
// machine) and the rounds of experiments under it. The steps come from templates/research.json; this file is the engine that walks
// them. nextAction(state) is a pure function: from a floor's state it says what happens next; Research.advance() does it, saves,
// and asks again, until the answer is to wait for the user (or for nothing).
//
//   roadmap   the maker AI reads a read-only copy of the training project and proposes the goal, the thresholds and the two commands
//   (ask)     the user confirms the roadmap: thresholds, commands (they then run exactly as confirmed; no AI can change them) and machine
//   round 0   the baseline: the maker writes super_agent_eval.py (nothing else changes), then it runs like any other round
//   change    the maker changes the work copy (write mode, never the user's folder); the version is recorded
//   review    the checker reads a fixed copy of that version; changes go back to change, at most review_returns times
//   run       the changed files go to the machine, train then eval run there, super_agent_metrics.json comes back. A machine marked
//             paid asks the user before every round. A crash goes back to change once with the error; then it waits for the user
//   analyze   the app judges every threshold itself (numbers, no AI); the maker writes the conclusion and 2-3 next-round options
//   critique  the checker looks for holes in the conclusion; a real one sends it back to analyze, at most critique_returns times
//   decide    all thresholds met: the floor is done (its handoff package goes up the stairs). Otherwise, on the user's own machine and
//             within auto_rounds rounds since the user last decided, the recommended option starts the next round by itself;
//             else it waits for the user to pick an option (or write their own).
// Each finished round is written to the project's Obsidian notes (实验日志) when the project has a vault.
//
// Stored under <dir>/<request>.json (the app's data folder, never the user's project folder).

const crypto = require('node:crypto');
const { trainingTarget, digest } = require('./target-digest');
const fs = require('node:fs');
const path = require('node:path');

const templates = require('./templates');
const { METRICS_FILE } = require('./machine');
const figures = require('./research-figures');

const { splitReport } = require('./floor-mail');
const { runWithRelay, requireReport } = require('./provider-relay');
const { usable } = require('./answer-repair');
const { canonical } = require('./providers');
const { updateLiveMetrics } = require('./live-metrics');
const { maximum } = require('./budget');

const evidence = require('./research-evidence');
const records = require('./research-records');
const { words: noteWords } = require('./research-rooms');
// a plan that only runs the same settings again with other seeds (the analyze step's newSeed, or said in words)
const RERUN = /换(?:一批|一组|几个|个|些)?(?:新的?)?(?:随机)?种子|(?:同样|相同|原)(?:的)?(?:设置|配置|代码).{0,8}重跑|只(?:是)?重跑|复现(?:一次|一遍|实验)?$/;
const CHANGES = /学习率|超参|参数|步数|网络|结构|奖励|改(?!变不)|调(?:整|大|小|高|低)|加入|换成|替换/;
class ResearchError extends Error {}
class AwaitingLiterature extends Error {}
// 这一轮自己做不下去了（退回、修复的次数都用完）。软件自己开的对比里，换下一个变体接着做；别的情况照旧停下来问。
const hopeless = words => Object.assign(new ResearchError(words), { hopeless: true });

// A paid replication is quoted before modifying the completed round, so it can still be handed off.
function replicationPlan(state, r) {
  const used = new Set([r.trace?.seed, ...(r.data?.seedRuns || []).map(x => x.seed),
    ...(r.expertTrials || []).filter(t => !r.comparison || (t.comparable && t.commit === r.trace?.commit)).map(t => t.seed)].filter(Number.isFinite));
  const candidates = r.ablationId ? state.ablation.seeds : r.comparison ? comparison.requiredSeeds(state) : state.roadmap.replicationSeeds || [42, 137, 256, 512, 1024, 2048, 4096];
  const pilot = r.comparison && comparison.shortPilot(state, r);
  const nextSeed = pilot ? candidates[0] : candidates.find(seed => !used.has(seed)) ?? (5000 + (r.seedReplications || 0));
  return { used, candidates, pilot, nextSeed };
}

// Extra validation is offered only on the existing manual choice card.
function explorationOffer(state, machine, budget, planOnly) {
  const r = state.rounds.at(-1);
  if (planOnly || state.ask?.kind !== 'choose' || !state.roadmap?.optimization || !r?.run?.job?.token ||
      state.early || !state.confirmed || !machine || state.budgetEnvelope ||
      r?.comparison?.result !== 'screened' || direction.rejected(r) || comparison.exhausted(state)) return null;
  if (machine.paid && (!Number.isFinite(machine.price) || machine.price <= 0 || !(machine.maxHours > 0))) return null;
  const seeds = comparison.requiredSeeds(state).length;
  const unit = machine.paid ? maximum(machine.price / 60, machine.maxHours * 3600000) : state.roadmap.optimization.budget;
  const offer = comparison.recommend(state, [{ round: r, cost: unit * seeds, paid: machine.paid,
    allowed: machine.id === state.machine && state.status !== 'done' && !state.forkOf }], budget);
  if (!offer?.exploration) return null;
  return { version: digest(state.request, r.n, r.change.commit, r.comparison, r.data.metrics, offer, machine.paid, machine.price, machine.maxHours),
    words: '短程仍在改善，可能反超。用 ' + seeds + ' 个种子正式复验' +
      (machine.paid ? '，最多 ¥' + offer.cost.toFixed(2) + '，逐次确认租机' : '，共 ' + offer.cost + ' ' + state.roadmap.optimization.budgetKey) };
}

// One displayable quote for both devices, bound to the machine, commands, code and budget.
function rentalQuote(state, machine, budget) {
  const r = state.rounds.at(-1);
  if (state.early || !machine?.paid || !r || r.basisChanged || !Number.isFinite(machine.price) || !(machine.maxHours > 0)) return null;
  const amount = maximum(machine.price / 60, machine.maxHours * 3600000);
  const terms = budget ? budget.terms(amount) : { key: '', words: '' };
  if (budget && terms.key === null) return null;
  const {power,queue,slots,gpus,tokenSaved,...rental}=machine;
  const layout=slots?.map(({busy,...s})=>({...s,other:busy && busy.request!==state.request?busy.request:null}));
  // Bind the approval to the same next seed before and after _replicate archives the previous run.
  const next = r.step === 'decided' ? nextAction(state, { paid: true }) : {};
  const study = next.study || null, pending = next.ask === 'paid' && !study;
  const resume = state.jointBase || state.cycleResume || state.resume;
  const commands = [state.roadmap?.train, state.roadmap?.eval, state.roadmap?.datasets,
    state.roadmap?.optimization && comparison.runBudget(state, r),
    resume && [resume.sourceFolder, resume.checkpoint, resume.config, resume.remote]];
  if (study) {
    const cap = Math.ceil(study.runs * amount * 100) / 100;
    const targetDigest = trainingTarget(r.change?.commit, [...commands, study], cap, machine.id);
    const version = digest(state.request, 'study', targetDigest, rental, layout, gpus, terms.key);
    return { version, targetDigest, study: { runs: study.runs, cap }, terms: terms.key, words: studyWords(state, study, machine, cap) + terms.words };
  }
  const seed = pending ? replicationPlan(state, r).nextSeed : r.nextSeed;
  const trials = (r.expertTrials?.length || 0) + (pending ? ownTrials(r).length : 0);
  if (r.comparison) commands.push(r.comparison.scope, r.nextSeed);
  if (r.ablationId) commands.push(r.ablationId, r.nextSeed, state.ablation.evaluatorDigest);
  const targetDigest = trainingTarget(r.change?.commit, [...commands, seed, trials, state.roadmap?.targetSeeds], amount, machine.id);
  const version = digest(state.request, r.n, targetDigest, rental, layout, gpus, terms.key);
  return { version, targetDigest, ...(pending ? { verified: independentSeedCount(r) } : {}), terms: terms.key, words: paidWords(state, r, machine) + terms.words };
}

const { attachReports, verifyReview } = require('./professional-report');
const MARKS = {
  roadmap: ['<<<ROADMAP_JSON', 'ROADMAP_JSON>>>'],
  change: ['<<<RESULT_JSON', 'RESULT_JSON>>>'],
  review: ['<<<REVIEW_JSON', 'REVIEW_JSON>>>'],
  analyze: ['<<<CONCLUSION_JSON', 'CONCLUSION_JSON>>>'],
  critique: ['<<<CRITIQUE_JSON', 'CRITIQUE_JSON>>>'],
};
const FORMATS = {
  roadmap: '{"goal": "一句话总目标", "thresholds": [{"key": "brake_distance", "label": "刹车距离", "op": "<=", "target": 0.5, "unit": "米"}], '
    + '"train": "训练命令", "eval": "python super_agent_eval.py", "notes": "看懂了什么、要用户确认什么", '
    + '"hypothesis": {"claim": "这次要验证的核心主张（一句话）", "falsification": "出现什么实测结果就说明主张不成立"}, '
    + '"components": ["方法里能单独去掉、用来做消融实验的关键部分（2～6 个短名）"], '
    + '"comparators": [{"name": "同一任务上已发表方法的短名", "link": "它的论文链接，从资料里照抄", "how": "在这套代码里怎么实现、用论文推荐的哪些设置（不超过 200 字）"}], '
    + '"groups": ["这次要比较的实验组短名，只用英文字母、数字、下划线，例如 baseline、tuned（2～8 个）"], '
    + '"collection": "只有靠问卷、湿实验、人工测量采集数据时才写 manual，否则省略", "instrument": "manual 时写每轮采什么、怎么采、一份样本是什么"}',
  change: '{"summary": "改了什么、为什么", "files": ["改过的文件的相对路径"]}',
  review: '{"verdict": "ok", "problems": []}',
  analyze: '{"conclusion": "数据支持的结论", "options": [{"title": "方案名（不超过 20 字）", "what": "改什么、预期哪个指标怎么变", "newSeed": false, "stop": false}], "recommended": 0}',
  critique: '{"verdict": "ok", "problems": []}',
};
// What the app always adds for each mode, whatever the template says.
const RULES = {
  look: '只看，不要修改、创建或删除任何文件，不要运行训练。',
  write: '不要提交 git，不要读写当前文件夹以外的地方，不要删除和这一轮无关的文件，不要自己运行训练。',
  think: '只根据上面给出的数据回答，不要编造没给出的数字。',
};
const STEP_WORDS = { fork: '同时试几个方案', roadmap: '定路线图', collect: '等你录入实测', change: '改配置', review: '审改动', run: '跑训练', analyze: '写结论', critique: '挑毛病', decided: '这一轮做完了', stuck: '卡住了' };
async function pause(ms, signal) {
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    // The polling loop handles cancellation itself so it can stop the remote job and release its slot.
    if (error.code !== 'ABORT_ERR') throw error;
  }
}

// ---- small pure helpers -------------------------------------------------------------------------------------------------------
const WORDS = 20000;   // any one entry an AI writes: room, not a target; how long it needs to be is its own judgement
function text(value, limit, what) {
  if (typeof value !== 'string') throw new ResearchError(what + '必须是文字');
  const v = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim();
  if (v.length > limit) return v.slice(0, limit);
  return v;
}

// What each step's report has to hold, read the way the step itself reads it further down.
const READ = {
  change: said => parseResult(said),
  review: said => parseVerdict(said, MARKS.review),
  critique: said => parseVerdict(said, MARKS.critique),
  analyze: said => parseConclusion(said),
};

function between(output, [start, end]) {
  if (typeof output !== 'string') throw new ResearchError('AI 没有给出可用的汇报');
  const at = output.lastIndexOf(start);
  const stop = at >= 0 ? output.indexOf(end, at + start.length) : -1;
  if (at < 0 || stop < 0) throw new ResearchError('AI 没有按要求的格式汇报');
  try { return JSON.parse(output.slice(at + start.length, stop).trim().replace(/^```\w*\s*\n([\s\S]*?)\n\s*```$/, '$1')); } catch { throw new ResearchError('AI 的汇报格式不对'); }
}

function threshold(t) {
  if (!t || typeof t !== 'object') throw new ResearchError('指标门槛写得不对');
  const key = String(t.key || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_.\-/]{0,59}$/.test(key)) throw new ResearchError('指标的 key 只能用英文字母、数字和下划线');
  const op = t.op === '>=' || t.op === '≥' ? '>=' : t.op === '<=' || t.op === '≤' ? '<=' : null;
  if (!op) throw new ResearchError('门槛只能是「≤」或「≥」');
  const target = Number(t.target);
  if (!Number.isFinite(target)) throw new ResearchError('门槛的数字不对');
  return { key, label: text(String(t.label || key), 30, '指标名称') || key, op, target, unit: text(String(t.unit || ''), 10, '单位') };
}

function parseRoadmap(output) {
  return normalizeRoadmap(between(output, MARKS.roadmap));
}

// context.text: the project's own words (the goal, the project card, the survey's recommendations), read for the groups the plan
// compares when the roadmap and its gates do not name them.
function normalizeRoadmap(v, context = {}) {
  if (!v || typeof v !== 'object') throw new ResearchError('路线图的格式不对');
  const thresholds = (Array.isArray(v.thresholds) ? v.thresholds : []).slice(0, 6).map(threshold);
  if (!thresholds.length && !v.optimization) throw new ResearchError('路线图里没有指标门槛');
  if (new Set(thresholds.map(t => t.key)).size !== thresholds.length) throw new ResearchError('路线图里有重复的指标');
  const hypothesis = hypothesisOf(v.hypothesis);
  const components = componentsOf(v.components), comparators = ablations.comparatorsOf(v.comparators);
  // (6th CartPole run) the roadmap gave no groups although every gate named one (default_…, zoo_…): read them off the keys
  let groups = groupsOf(v.groups);
  if (!groups.length) groups = require('./metric-names').groupsOfKeys(thresholds.map(t => t.key));
  // (7th CartPole run) one gate (zoo_…) and no groups in the roadmap: the project card's 「SB3 默认」对比「RL Zoo 调优」 names them
  if (!groups.length) groups = require('./metric-names').groupsOfText([v.goal, v.hypothesis?.claim, v.notes, context.text].filter(x => typeof x === 'string').join('\n'),
    [...thresholds.map(t => t.key), v.optimization?.key].filter(Boolean));
  // Questionnaires, wet labs and hand measurements: no commands, each round waits for the person to enter a batch (research-records.js).
  const manual = v.collection === 'manual';
  if (manual && !thresholds.length) throw new ResearchError('实测录入的路线图要有指标门槛');
  return { goal: text(String(v.goal || ''), 300, '总目标'), thresholds, train: manual ? '' : text(String(v.train || ''), 1000, '训练命令'),
    eval: manual ? '' : text(String(v.eval || ''), 1000, '评估命令'), notes: text(String(v.notes || ''), 600, '说明'),
    ...(manual ? { collection: 'manual', instrument: text(String(v.instrument || ''), 400, '采集方式') } : {}),
    ...(v.optimization == null || manual ? {} : { optimization: comparison.objective(v.optimization) }),
    ...(hypothesis ? { hypothesis } : {}), ...(components.length ? { components } : {}),
    ...(comparators.length && !manual ? { comparators } : {}),
    ...(groups.length && !manual ? { groups } : {}),
    ...(v.study == null ? {} : { study: require('./research-method').study(v.study) }),
    ...(manual ? {} : (sets => (sets.length ? { datasets: sets } : {}))(require('./machine').datasetPaths(v.datasets))) };
}

// A falsifiable claim written down before the first run: what the method should show, and which result would prove it wrong.
// Optional (an old roadmap or a vague answer simply has none); a bad one is dropped, never fatal.
function hypothesisOf(h) {
  if (!h || typeof h !== 'object') return null;
  const claim = typeof h.claim === 'string' ? h.claim.trim() : '', rule = typeof h.falsification === 'string' ? h.falsification.trim() : '';
  if (!claim || !rule || /[\u0000-\u001f\u007f]/.test(claim + rule)) return null;
  const reg = require('./research-protocol').registerHypothesis({ claim, falsificationRule: rule });
  return { id: reg.id, claim: reg.claim, falsification: reg.falsificationRule };
}
// The parts of the method that can each be switched off, for the ablation study before writing.
// The groups the plan compares, prefilled into 「计划要测哪些组」 (fifth CartPole run: the field stayed empty for the person to guess).
// Names follow the protocol's own rule (protocol-registry token) so confirming the roadmap never trips on them.
function groupsOf(list) {
  const names = (Array.isArray(list) ? list : []).filter(g => typeof g === 'string')
    .map(g => g.trim().replace(/[\s-]+/g, '_').slice(0, 60)).filter(g => /^[\w.-]{1,60}$/.test(g));
  return [...new Set(names)].slice(0, 8);
}
function componentsOf(list) {
  return [...new Set((Array.isArray(list) ? list : []).filter(c => typeof c === 'string').map(c => c.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40)).filter(Boolean))].slice(0, 8);
}

function parseResult(output) {
  const v = between(output, MARKS.change);
  if (!v || typeof v.summary !== 'string') throw new ResearchError('AI 的汇报格式不对');
  return { summary: text(v.summary, WORDS, '说明') };
}

// How big this round's change is: 'hard' (algorithm, network, reward, or a change already sent back), 'light' (only settings), or null.
function changeSize(r) {
  if (r.n === 0) return null;
  const again = r.returns || r.critiques || r.fixes || r.problems?.length;
  const level = require('./swarm-router').classifyResearchTask('change', { plan: r.plan || null, attempt: again ? 2 : 1, mode: 'save' }).level;
  return level === 'hard' || level === 'light' ? level : null;
}

// How hard the conclusion of this round is: 'normal' when only settings or the seed changed and the goal is not reached yet, so there is
// little to explain; null (hard) for everything else. The independent check of it stays with a strong model.
function conclusionSize(state, r) {
  if (!r || r.n === 0 || r.passed || r.ablationId || r.comparison || r.critiques || state.roadmap?.professional) return null;
  return r.seedOnly || changeSize(r) === 'light' ? 'normal' : null;
}

function parseVerdict(output, marks) {
  const v = between(output, marks);
  if (!v || !['ok', 'changes'].includes(v.verdict) || !Array.isArray(v.problems)) throw new ResearchError('检查结果的格式不对');
  const problems = v.problems.map(p => text(String(p), WORDS, '问题')).filter(Boolean);
  if (v.verdict === 'changes' && !problems.length) throw new ResearchError('要求修改，但没有写要改什么');
  return { verdict: v.verdict, problems };
}

function parseConclusion(output) {
  const v = between(output, MARKS.analyze);
  if (!v || typeof v.conclusion !== 'string' || !Array.isArray(v.options)) throw new ResearchError('结论的格式不对');
  const options = v.options.slice(0, 3).map(o => ({ title: text(String((o && o.title) || ''), 30, '方案名'), what: text(String((o && o.what) || ''), WORDS, '方案'),
    ...(o?.study == null ? {} : { study: require('./research-method').study(o.study) }),
    ...(o?.stop === true ? { stop: true } : o?.newSeed === true ? { newSeed: true } : {}) }))
    .filter(o => o.title && o.what);
  if (!options.length) throw new ResearchError('结论里没有下一轮的方案');
  const rec = Number.isInteger(v.recommended) && v.recommended >= 0 && v.recommended < options.length ? v.recommended : 0;
  return { text: text(v.conclusion, WORDS, '结论'), options, recommended: rec, ...(Array.isArray(v.messages)?{messages:require('./research-rooms').reportLetters(v.messages)}:{}) };
}

// The app's own judgement of each threshold: [{...threshold, value, pass}] (a missing number does not pass).
function judge(thresholds, metrics) {
  return thresholds.map(t => {
    const value = metrics && typeof metrics[t.key] === 'number' ? metrics[t.key] : null;
    const pass = value !== null && (t.op === '<=' ? value <= t.target : value >= t.target);
    return { ...t, value, pass };
  });
}

const protocol = require('./research-protocol');
const direction = require('./research-cycles');
const comparison = require('./research-comparison');
const seedBatch = require('./research-seed-batch');
const fork = require('./research-fork');
const { paretoRank, diagnoseCurve } = require('./core/research-metrics');
const tree = require('./swarm-tree');
const preflight = require('./research-preflight');
const paperRepro = require('./paper-repro');
const fmt = n => (typeof n !== 'number' ? '—' : Math.abs(n) >= 1000 || Number.isInteger(n) ? String(Math.round(n * 100) / 100) : String(Number(n.toPrecision(4))));
const opWord = op => (op === '<=' ? '≤' : '≥');
const thresholdLines = ts => ts.map(t => '- ' + t.label + '（' + t.key + '）' + opWord(t.op) + ' ' + fmt(t.target) + (t.unit ? ' ' + t.unit : '')).join('\n');
const verdictLines = v => v.map(t => '- ' + t.label + '：' + fmt(t.value) + (t.unit ? ' ' + t.unit : '') + '（门槛 ' + opWord(t.op) + ' ' + fmt(t.target) + '）'
  + (t.value === null ? '，没有数据' : t.pass ? '，过了' : '，没过')).join('\n');
// What the automatic gates found, appended to the roadmap card: the ethics judgement and the mock review's fatal risks.
function gateWords(state) {
  const c = require('./research-compliance'), rm = state.roadmap || {}, asking = require('./research-ethics').view(state);
  const set = c.flags.filter(k => rm.compliance?.[k]);
  const parts = [];
  if (asking) parts.push('开跑前先问你一句：' + asking.question.replace(/。$/, ''));
  else if (set.length) parts.push('AI 判断涉及' + set.map(k => c.labels[k]).join('、') + (rm.ethicsScreen?.why ? '（' + rm.ethicsScreen.why + '）' : '')
    + '，已登记正式伦理批件');
  const review = state.mockReviews?.at(-1);
  if (review && state.designAudit?.mockReview?.status === 'completed')
    parts.push('另一家 AI 做了立项预审（总评 ' + review.overallScore + '）' + (review.fatalRisks?.length ? '，提出 ' + review.fatalRisks.length + ' 条风险：' + review.fatalRisks.map(r => r.title).join('；') : ''));
  return parts.length ? '。' + parts.join('。') : '';
}
function curveLines(curves) {
  return Object.entries(curves || {}).map(([name, pts]) => {
    if (!pts.length) return null;
    const first = pts[0][1], last = pts[pts.length - 1][1];
    const max = Math.max(...pts.map(p => p[1])), min = Math.min(...pts.map(p => p[1]));
    return '- ' + name + '：从 ' + fmt(first) + ' 到 ' + fmt(last) + '（最高 ' + fmt(max) + '，最低 ' + fmt(min) + '，' + pts.length + ' 个点，最后一步 ' + fmt(pts[pts.length - 1][0]) + '）';
  }).filter(Boolean).join('\n') || '（没有曲线）';
}

// What the round's training curve says (core/research-metrics.js diagnoseCurve): kept as round.curveDiagnosis
// { signal, reason, bestPoint, lastPoint, curve } and told to whoever plans the next round. A hint only: no run is stopped for it, and
// no gate reads it.
const CHECKPOINTS = 20;   // a curve logged every step is read as this many checkpoints (means), or noise alone would look like a plateau
const UP_CURVE = /(^|[_.\-/])(reward|return|accuracy|acc|score|success)([_.\-/]|$)/i, DOWN_CURVE = /(^|[_.\-/])(error|mae|rmse|mse)([_.\-/]|$)/i;
const HELD_OUT = /(^|[_.\-/])(val|valid|validation|eval|test)([_.\-/]|$)/i;
function checkpoints(points) {
  if (points.length <= CHECKPOINTS) return points;
  return Array.from({ length: CHECKPOINTS }, (_, i) => {
    const part = points.slice(Math.floor(i * points.length / CHECKPOINTS), Math.floor((i + 1) * points.length / CHECKPOINTS));
    return { step: part.at(-1).step, value: part.reduce((a, p) => a + p.value, 0) / part.length };
  });
}
// The names whose last reading in the log is NaN or infinite: the metrics file has no word for those (machine.js readMetrics drops them).
function brokenInLog(tail) {
  const last = new Map();
  for (const m of String(tail || '').matchAll(/([A-Za-z][\w./-]*)["']?\s*[:=]\s*(nan|[-+]?inf(?:inity)?|[-+]?\d[\d.eE+-]*)(?![\w.])/gi))
    if (/loss|reward|return/i.test(m[1]) && !/(^|[_.\-/])(best|min|max)([_.\-/]|$)/i.test(m[1])) last.set(m[1], /nan|inf/i.test(m[2]));
  return [...last].filter(([, bad]) => bad).map(([name]) => name);
}
function curveDiagnosis(thresholds, { curves = null, live = null, tail = '' } = {}) {
  const named = source => Object.entries(source || {}).filter(([, pts]) => Array.isArray(pts) && pts.length);
  const measured = named(curves).length ? named(curves) : named(live);   // a run whose script wrote no curves still has those read from its log
  // the metric: a curve the roadmap has a threshold for, in that threshold's direction, else one whose name says which way is better
  const gate = (thresholds || []).find(t => measured.some(([name]) => name === t.key));
  const known = measured.filter(([name]) => !/loss/i.test(name) && (UP_CURVE.test(name) || DOWN_CURVE.test(name)));
  const metric = gate?.key || (known.find(([name]) => HELD_OUT.test(name)) || known[0])?.[0] || null;
  const losses = measured.map(([name]) => name).filter(name => /loss/i.test(name) && name !== metric);
  // beside a metric only a whole loss counts: one part of it (RL's value loss) may well grow while the training goes fine
  const loss = losses.find(name => name === 'loss') || losses.find(name => /train/i.test(name)) || losses.find(name => HELD_OUT.test(name)) || (metric ? null : losses[0]) || null;
  const broken = brokenInLog(tail);
  const read = name => {
    const points = (measured.find(([k]) => k === name)?.[1] || []).map(([step, value]) => ({ step, value: Number.isFinite(value) ? value : NaN }));
    const isLoss = /loss/i.test(name), direction = name === gate?.key ? (gate.op === '<=' ? 'min' : 'max') : isLoss || DOWN_CURVE.test(name) ? 'min' : 'max';
    if (broken.includes(name)) points.push({ step: points.at(-1)?.step ?? null, value: NaN });
    const look = pts => diagnoseCurve(isLoss ? pts.map(p => ({ ...p, loss: p.value })) : pts, { direction });
    const { signal, reason } = look(checkpoints(points)), { bestPoint, lastPoint } = look(points);
    const plain = p => (p ? { step: p.step, value: Number.isFinite(p.value) ? p.value : null } : null);
    return { signal, reason, bestPoint: plain(bestPoint), lastPoint: plain(lastPoint), curve: name };
  };
  const readings = [...new Set([metric, loss, ...broken].filter(Boolean))].map(read);
  // the loss matters beside a metric only when the run broke: a flat loss under a metric still improving is no plateau
  return readings.find(d => d.reason === 'nan_or_inf') || readings.find(d => d.signal === 'suggest_stop') || readings[0] || null;
}
const DIAGNOSIS = { nan_or_inf: '出现了 NaN 或无穷值，建议这组设置尽早停', diverging: '损失连续上升到两倍以上，像在发散，建议早停',
  plateau: '最近几个检查点没有再变好，到了平台期', healthy: '没有发散或停滞的迹象' };
const diagnosisWords = d => '曲线「' + d.curve + '」' + DIAGNOSIS[d.reason] + '（' + d.signal + '）'
  + (d.bestPoint ? '，最好的一点是第 ' + fmt(d.bestPoint.step) + ' 步的 ' + fmt(d.bestPoint.value) : '');
const curveWords = r => curveLines(r.data.curves) + (r.curveDiagnosis ? '\n软件按曲线算出的参考信号：' + diagnosisWords(r.curveDiagnosis)
  + '。这只是规划下一轮时的参考，不是结论，也不影响门槛判断。' : '');

// How close a round came: the number of thresholds met, then the sum of how far each missed (relative), smaller is better.
function score(round) {
  if (!round || !round.verdict) return null;
  const met = round.verdict.filter(t => t.pass).length;
  const miss = round.verdict.reduce((s, t) => s + (t.value === null ? 1 : t.pass ? 0 : Math.abs(t.value - t.target) / (Math.abs(t.target) || 1)), 0);
  return met * 1000 - miss;
}
// Which of two rounds is better: more thresholds met and a smaller miss first; when they tie (typically every threshold met), the
// main metric of the roadmap (the first threshold) in its own direction decides, then the next ones (2026-12-12 实测: every round
// passed, the score tied at the top and 「目前最好」 stayed on the first passing round whatever the reward of later ones).
function better(a, b, thresholds = []) {
  const sa = score(a), sb = score(b);
  if (sa === null) return false;
  if (sb === null) return true;
  if (Math.abs(sa - sb) > 1e-9) return sa > sb;
  const value = (r, t) => r.verdict.find(v => v.key === t.key)?.value;
  for (const t of thresholds) {
    const x = value(a, t), y = value(b, t);
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x), Math.abs(y))) continue;
    return t.op === '<=' ? x < y : x > y;
  }
  return false;
}
function best(state) {
  if (state.roadmap?.optimization) return comparison.ranking(state)?.round || null;
  let top = state.rounds.find(r=>!r.basisChanged && r.imported && r.n===state.resume?.n) || null;
  for (const r of state.rounds) {
    // a re-run of the same settings with other seeds shows how much seeds move the number, it is not a better method
    if (r.basisChanged || r.ablationId || r.seedOnly || (r.step && r.step !== 'decided')) continue;
    if (r.verdict && !direction.rejected(r) && !r.expertProblems?.length && (top === null || better(r, top, state.roadmap?.thresholds || []))) top = r;
  }
  return top;
}

// Whether the latest completed round in the current cycle strictly improved over the previous completed round.
function isImproving(state) {
  const curCycle = state.cycleStarts?.at(-1)?.n || 1;
  const done = (state.rounds || []).filter(r => !r.basisChanged && r.verdict && !r.imported && (r.cycle || 1) === curCycle);
  if (done.length < 2) return false;
  const prev = score(done[done.length - 2]), last = score(done[done.length - 1]);
  return prev !== null && last !== null && last > prev + 1e-9;
}

// The round's own run as trials: one per seed when the run trained several seeds itself (data.seedRuns), else the one run.
// (6th CartPole run) the gate was 「default_min_seed_return」 (the worst of five seeds), the seeds' own rows had 「default_return」:
// the statistics stayed at one number. The per-seed metric a summary stands on is the same name without the summary words.
const SUMMARY_WORDS = new Set(['min', 'max', 'mean', 'avg', 'average', 'median', 'worst', 'best', 'lowest', 'highest', 'seed', 'seeds', 'over', 'across', 'per']);
// (7th CartPole run) the gate 「zoo_min_seed_return」 had no 「zoo_return」 under it: the seeds' own rows said 「zoo_eval_mean」. The
// summary's own value then tells which per-seed metric it was taken from: the one of the same group whose minimum (maximum, mean,
// median, as the key says) over the seeds is that value. Counts, budgets and spreads are never the metric a gate summed up.
const AGGREGATES = { min: 'min', worst: 'min', lowest: 'min', max: 'max', best: 'max', highest: 'max', mean: 'mean', avg: 'mean', average: 'mean', median: 'median' };
const NOT_PER_SEED = /(^|_)(std|sd|var|sem|ci|ci95|count|completed|done|steps|seconds|time|passing|n)(_|$)/i;
function aggregate(how, xs) {
  if (how === 'min') return Math.min(...xs);
  if (how === 'max') return Math.max(...xs);
  if (how === 'mean') return xs.reduce((a, b) => a + b, 0) / xs.length;
  const sorted = [...xs].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function perSeedKey(key, trials, value) {
  const parts = String(key).split('_');
  const bare = parts.filter(p => !SUMMARY_WORDS.has(p.toLowerCase())).join('_');
  if (!bare || bare === key) return null;
  const has = k => trials.filter(tr => Number.isFinite(tr.metrics?.[k])).length >= 2;
  if (has(bare)) return bare;
  const [first, last] = [parts[0], parts.at(-1)];
  const keys = [...new Set(trials.flatMap(tr => Object.keys(tr.metrics || {})))].filter(k => k !== key && has(k));
  // a training-curve number never stands in for a gate that is not about training
  const train = /(^|_)train(ing)?(_|$)/i;
  const near = keys.filter(k => k.startsWith(first + '_') && k.endsWith('_' + last) && (train.test(key) || !train.test(k)));
  const how = parts.map(p => AGGREGATES[p.toLowerCase()]).find(Boolean);
  if (how && Number.isFinite(value)) {
    // the same group's keys (or every key when the summary names no group of a sibling), never a count or a spread
    const group = keys.filter(k => k.startsWith(first + '_'));
    const pool = (group.length ? group : keys).filter(k => !NOT_PER_SEED.test(k));
    const close = k => {
      const got = aggregate(how, trials.map(tr => tr.metrics?.[k]).filter(Number.isFinite));
      // a script that rounds its numbers to two decimals still matches
      return Math.abs(got - value) <= Math.max(1e-6 * Math.abs(value), 0.0051);
    };
    const hits = pool.filter(close);
    // several per-seed metrics give the same value (an eval mean and a return written twice): the evaluation one, then the first
    if (hits.length) return hits.find(k => /(^|_)eval/.test(k)) || hits[0];
  }
  return near.length === 1 ? near[0] : null;
}
// In words, for the statistics, the critique and the paper: which per-seed metric a summary gate was taken from, and how.
const HOW_WORDS = { min: '最小值', max: '最大值', mean: '平均值', median: '中位数' };
function perSeedNote(key, under, seeds) {
  const how = String(key).split('_').map(p => AGGREGATES[p.toLowerCase()]).find(Boolean);
  const { readableName } = require('./metric-names');
  const name = k => readableName(k) || k;
  return name(key) + '是 ' + seeds + ' 个种子各自的' + name(under) + '取' + (HOW_WORDS[how] || '汇总') + '得出；下面的均值、标准差和置信区间按这 '
    + seeds + ' 个逐种子数值算';
}
function ownTrials(round) {
  if (!round?.data?.metrics) return [];
  if (round.data.seedRuns?.length) return round.data.seedRuns.map(s => ({ seed: s.seed, metrics: s.metrics }));
  return [{ seed: round.trace?.seed, metrics: round.data.metrics }];
}

// One line per threshold metric with every seed's own value, then mean ± sd over the seeds (2026-12-12 实测: five seeds in one run
// were reported as one number). Empty when there is only one seed: the verdict already says it.
function seedLines(thresholds, trials) {
  const bySeed = new Map();
  for (const t of trials) if (Number.isFinite(t?.seed) && t.metrics && !bySeed.has(t.seed)) bySeed.set(t.seed, t.metrics);
  if (bySeed.size < 2) return '';
  return (thresholds || []).map(t => {
    const rows = [...bySeed].filter(([, m]) => Number.isFinite(m[t.key]));
    if (rows.length < 2) return null;
    const values = rows.map(([, m]) => m[t.key]);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const sd = Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1));
    return '- ' + t.label + '（' + t.key + '）：' + rows.map(([seed, m]) => '种子 ' + seed + ' = ' + fmt(m[t.key])).join('，')
      + '；均值 ' + fmt(mean) + '，标准差 ' + fmt(sd) + '，' + rows.length + ' 个种子';
  }).filter(Boolean).join('\n');
}

// The best round's seeds for the handoff: every seed measured on its code version with its own numbers, and the lines above.
function seedSummary(thresholds, r) {
  const trials = [...(r.expertTrials || []).filter(t => t.replicated && t.commit && t.commit === r.trace?.commit), ...ownTrials(r)];
  const lines = seedLines(thresholds, trials);
  if (!lines) return {};
  const seen = new Set();
  const seeds = trials.filter(t => Number.isFinite(t.seed) && !seen.has(t.seed) && seen.add(t.seed))
    .map(t => ({ seed: t.seed, metrics: Object.fromEntries((thresholds || []).filter(x => Number.isFinite(t.metrics?.[x.key])).map(x => [x.key, t.metrics[x.key]])) }));
  return { seeds, seedLines: lines };
}

// Count distinct independent seeds already measured on the round's current commit.
function independentSeedCount(round) {
  if (!round) return 0;
  const commit = round.trace?.commit;
  const trials = [...(round.expertTrials || []).filter(t => !commit || t.commit === commit)];
  if (!round.seedIgnored && !round.contractIssues?.length) trials.push(...ownTrials(round));
  return new Set(trials.filter(t => !t.problems?.length).map(t => t.seed).filter(Number.isSafeInteger)).size;
}

// Cryptographic version binding an explicit multi-round paid budget envelope to the exact machine, price, cap, commands and budget state.
function envelopeVersion(state, machine, budget) {
  if (!machine?.paid || !Number.isFinite(machine.price) || !(machine.maxHours > 0)) return null;
  const roundMax = maximum(machine.price / 60, machine.maxHours * 3600000);
  const terms = budget ? budget.terms(roundMax) : { key: '', exceeds: false };
  if (budget && (budget.error || terms.key === null || terms.exceeds)) return null;
  return {
    roundMax,
    terms: terms.key,
    version: crypto.createHash('sha256').update(JSON.stringify([
      state.request, machine.id, machine.price, machine.maxHours, machine.platform || '',
      state.roadmap?.train || '', state.roadmap?.eval || '', terms.key, ...(state.roadmap?.optimization ? [state.roadmap.optimization, comparison.requiredSeeds(state)] : []),
    ])).digest('hex'),
  };
}

function envelopeValid(state, machine, budget) {
  const env = state?.budgetEnvelope;
  if (!env || !machine?.paid || !(env.remainingRounds > 0)) return false;
  const bound = envelopeVersion(state, machine, budget);
  if (!bound || bound.version !== env.version) return false;
  return (env.spentCost || 0) + bound.roundMax <= env.maxCost + 1e-6;
}

// Keep the delivery gate and the material reused by later rounds in sync. A negative result
// is useful too. Imported results and unfinished reviews are not local, independently checked runs.
function acceptedRound(r) {
  return !r.basisChanged && r.step === 'decided' && r.verdict && !direction.rejected(r) && !r.expertProblems?.length;
}
function reusableRound(r) {
  return acceptedRound(r) && !r.imported && r.critique?.verdict === 'ok' && r.conclusion?.by && r.critique.by &&
    canonical(r.conclusion.by) !== canonical(r.critique.by);
}
function history(state, upTo) {
  const done = state.rounds.filter(r => r.n < upTo && reusableRound(r));
  if (!done.length) return '';
  return '前面几轮（已复核，包含未达标的结果）：\n' + done.map(r => '第 ' + r.n + ' 轮「' + r.title + '」：'
    + r.verdict.map(t => t.label + ' ' + fmt(t.value)).join('，')
    + (r.curveDiagnosis ? '。' + diagnosisWords(r.curveDiagnosis) : '')
    + (r.conclusion ? '。结论：' + r.conclusion.text.slice(0, 200) : '')).join('\n');
}

// What the user is asked before a run on a rented machine: which machine, how long it will likely take (from the rounds before),
// about how much that costs and the cap after which the run is stopped. The answer covers this one round only.
function paidWords(state, r, machine) {
  const name = machine ? machine.name : '租的训练机';
  const took = state.rounds.filter(x => x.run && x.run.ok && x.run.endedAt).map(x => (x.run.endedAt - x.run.startedAt) / 3600e3);
  const hours = took.length ? took.reduce((a, b) => a + b, 0) / took.length : null;
  const price = machine && typeof machine.price === 'number' ? machine.price : null;
  const cap = machine && machine.maxHours ? machine.maxHours : null;
  const h = n => (n < 1 ? Math.max(1, Math.round(n * 60)) + ' 分钟' : (Math.round(n * 10) / 10) + ' 小时');
  const parts = ['第 ' + r.n + ' 轮要在「' + name + '」上跑，这台是租的，要花钱'];
  parts.push(hours === null ? '第一次在这里跑，时长还不知道' : '按前几轮，预计约 ' + h(hours) + (price !== null ? '，大约 ¥' + (Math.ceil(hours * price * 10) / 10) : ''));
  if (r.step === 'decided' && state.roadmap.targetSeeds > 1)
    parts.push('独立种子已验证 ' + independentSeedCount(r) + '/' + state.roadmap.targetSeeds + '，本次复现种子 ' + replicationPlan(state, r).nextSeed);
  if (r.comparison) parts.push((comparison.shortPilot(state, r) ? '短程初筛' : '正式比较') + '，本次训练量 ' + state.roadmap.optimization.budgetKey + ' = ' + comparison.runBudget(state, r));
  if (cap) parts.push('最多跑 ' + cap + ' 小时' + (price !== null ? '（约 ¥' + (Math.ceil(cap * price * 100) / 100) + '）' : '') + '就自动停下');
  if(cloud.managed(machine)) parts.push('批准后会自动开机，开机就开始计费');
  const others=machine?.slots?.map(s=>s.busy).filter(b=>b && b.request!==state.request) || [];
  if(others.length) parts.push('这台机器还有 '+others.map(b=>b.direction || b.request).join('、')+' 在跑，重叠时间按槽位平分，预计本轮分摊约 ¥'+((hours || cap)*price/(others.length+1)).toFixed(2));
  if (price === null) parts.push('价格没填，花费估不出来');
  return parts.join('；') + '。同意只对这一轮有效。';
}

// 达标以后还差的那组对比，在租的机器上要先问一次：做什么、一共跑几次、最多花多少。同意以后在这个上限里不再逐次问。
function studyWords(state, study, machine, cap) {
  const parts = [study.comparators.length ? '和已发表的' + study.comparators.map(c => '「' + c.name + '」').join('、') + '在同样条件下各跑一遍' : '',
    study.components.length ? '把' + study.components.map(c => '「' + c + '」').join('、') + '逐个去掉各跑一遍，看哪部分有用' : ''].filter(Boolean);
  return '第 ' + study.baseRound + ' 轮达标了。写论文前还差一组对比：' + parts.join('；再') + '。在「' + machine.name + '」上一共跑 ' + study.runs + ' 次'
    + (study.seeds > 1 ? '（每个版本 ' + study.seeds + ' 个种子）' : '') + '，合计最多 ¥' + cap.toFixed(2) + '。同意以后在这个上限内不再逐次问；不跑也可以直接交付现有结果。';
}

// ---- the next step, from the state alone ------------------------------------------------------------------------------------
//   {kind: 'ai', step}  {kind: 'run'}  {kind: 'begin', n, plan, auto}  {kind: 'replicate'}  {kind: 'study'}  {kind: 'skip'}  {kind: 'finish'}  {kind: 'ask', ask}  {kind: 'done'}
const DEFAULT_SEEDS = 3;
function nextAction(state, options = {}) {
  const action = nextStep(state, options);
  if (!state.early) return action;
  if (state.early.blocked || action.kind === 'finish' || action.ask === 'paid' ||
      (options.paid && ['run','replicate','study','fork'].includes(action.kind))) return { kind: 'early-wait' };
  if (action.ask === 'roadmap' && !state.early.readyToConfirm) return { kind: 'early-wait', preview: true };
  return action;
}
function nextStep(state, { paid = false, handsOff = 'watch', envelopeOk = false, planOnly = false } = {}) {
  if (state.status === 'done') return { kind: 'done' };
  if (state.pivot?.status === 'judging' || state.pivot?.status === 'asked') return { kind: 'ask', ask: 'pivot' };
  if (state.pivotTransfer) return { kind: 'ask', ask: state.pivotTransfer.error ? 'stuck' : 'transfer' };
  if (state.pivotStop || state.cycleCommandNeeded) return { kind: 'ask', ask: 'roadmap' };
  if (!state.roadmap) return state.ask && state.ask.kind === 'stuck' ? { kind: 'ask', ask: 'stuck' } : { kind: 'ai', step: 'roadmap' };
  if (!state.confirmed) return { kind: 'ask', ask: 'roadmap' };
  const r = state.rounds[state.rounds.length - 1];
  // a branch of a round that tries several plans side by side (research-fork.js) stops once its round is decided
  if (state.forkOf && r && r.n >= state.forkOf.n && r.step === 'decided') return { kind: 'done' };
  if (!r) return { kind: 'begin', n: 0, plan: state.roadmap.collection === 'manual' ? { title: '第一批实测', what: '按确认的采集方式录入第一批数据，看现在的水平。' }
    : { title: '基线', what: '先不改训练配置，写好评估脚本，跑一次看现在的水平。' }, auto: false };
  if (r.basisChanged) {
    if (!r.next && r.step === 'decided' && (planOnly || handsOff === 'watch')) return { kind:'ask', ask:'choose' };
    return { kind:'begin', n:r.n + 1, auto:!r.next, plan:r.next || { title:'按新依据重做', what:r.basisChanged } };
  }
  if(r.step==='joint-stopped') return {kind:'begin',n:r.n+1,auto:false,plan:{title:'继续本房方向',what:'联合方案已停止，按本房已确认的目标继续。'}};
  if(r.imported) return {kind:'begin',n:r.n+1,auto:false,plan:{title:state.resume?.reproduce?'按用户要求复现':state.resume?.n>=0?'接着第 '+state.resume.n+' 轮的最好结果':'从已确认的进度继续',what:'使用已选配置与权重，验证尚未完成的目标。'}};
  const canAutoSpend = !paid || envelopeOk;
  switch (r.step) {
    case 'change': case 'review': case 'analyze': case 'critique': return { kind: 'ai', step: r.step };
    case 'collect': return { kind: 'ask', ask: 'collect' };
    case 'run': return paid && !r.run?.job && typeof r.approvedRun !== 'string' && !envelopeOk ? { kind: 'ask', ask: 'paid' } : { kind: 'run' };
    case 'stuck': return { kind: 'ask', ask: 'stuck' };
    case 'fork': return { kind: 'fork' };
    case 'decided': {
      if (direction.rejected(r) && !r.skipped) return { kind: 'ask', ask: 'stuck' };
      if (state.ablation && (state.ablation.status === 'running' || r.ablationId)) {
        const variant = ablations.nextVariant(state.ablation);
        if (!variant) return { kind: 'finish', why: state.ablation.auto ? '全部指标达标，对比实验也做完了' : '结构化消融的全部变体已完成独立复核' };
        if (variant.round === r.n && variant.status === 'running') {
          const values = ablations.measuredSeeds(r, state.ablation.primaryKey);
          // a script that answers every run with a seed of its own never fills the list: stop after one try more than there are seeds
          if (values.has(r.trace?.seed) && state.ablation.seeds.some(seed => !values.has(seed)) && (r.seedReplications || 0) <= state.ablation.seeds.length) return { kind: 'replicate' };
          return state.ablation.auto ? { kind: 'skip', why: '训练脚本没有按要求的种子回报结果' } : { kind: 'ask', ask: 'stuck' };
        }
        return { kind: 'begin', n: r.n + 1, auto: false, ablationId: variant.id, plan: ablations.roundPlan(variant) };
      }
      // 达标以后、交付以前：和已发表方法同场比、逐块去掉看哪部分有用。自己的机器直接接着跑，租的机器先问一次总价。
      const study = !planOnly && ablations.autoOptions(state, best(state));
      const compare = study && (canAutoSpend ? { kind: 'study', study } : { kind: 'ask', ask: 'paid', study });
      if (state.roadmap.optimization) {
        if (r.comparison && comparison.needsConfirmation(state, r)) return { kind: 'replicate' };
        if (comparison.exhausted(state)) return compare || { kind: 'finish', why: best(state) ?
          '已比较完约定数量的方案，交付通过复核的最好结果' : '比较已结束，目前没有通过独立种子确认的方案' };
      } else if (r.passed || (r.noBatch && r.seedReplications)) {
        const targetSeeds = Number.isInteger(state.roadmap?.targetSeeds) ? state.roadmap.targetSeeds : 1;
        if (targetSeeds > 1 && independentSeedCount(r) < targetSeeds) {
          // a first run that did not say its seed counts for nothing, so it does not use up one of the replications either
          const unnamed = (r.expertTrials || []).filter(t => t.commit === r.trace?.commit && !Number.isSafeInteger(t.seed)).length;
          const tried = r.seedIgnored || (r.seedReplications || 0) >= targetSeeds - 1 + unnamed
            || (state.roadmap.softSeeds && !independentSeedCount(r));   // 第一次就没报种子：再跑也只是重复，默认的复现不白花时间
          if (tried && !state.roadmap.softSeeds) return { kind: 'ask', ask: 'stuck' };
          if (!tried) return canAutoSpend ? { kind: 'replicate' } : { kind: 'ask', ask: 'paid' };
        }
        if (r.passed) return compare || { kind: 'finish' };
      }
      if (r.next) return { kind: 'begin', n: r.n + 1, plan: r.next, auto: false };
      const rec = r.conclusion && r.conclusion.options[r.conclusion.recommended];
      const softCap = handsOff === 'full' ? Math.max(state.autoRounds, 12) : handsOff === 'easy' ? Math.max(state.autoRounds, 8) : state.autoRounds;
      const withinAuto = !planOnly && (state.sinceUser < state.autoRounds || (handsOff !== 'watch' && state.sinceUser < softCap && isImproving(state)));
      // "Stop here" is the user's call: it waits on the choose card, whose button ends the floor.
      if (rec && !rec.stop && canAutoSpend && withinAuto) return { kind: 'begin', n: r.n + 1, plan: rec, auto: true };
      return { kind: 'ask', ask: 'choose' };
    }
    default: return { kind: 'ask', ask: 'stuck' };
  }
}

// A seed no earlier round of this floor was run or replicated with, for a round that only re-measures with new seeds.
function freshSeed(state, round = null) {
  const used = new Set(state.rounds.flatMap(r => [r === round ? null : r.nextSeed, r.trace?.seed,
    ...(r.expertTrials || []).map(t => t.seed), ...Object.values(r.attemptSeeds || {})]).filter(Number.isInteger));
  const pool = [...(state.roadmap?.replicationSeeds || []), 42, 137, 256, 512, 1024, 2048, 4096].filter(Number.isInteger);
  const seed = pool.find(x => !used.has(x));
  if (seed !== undefined) return seed;
  let next = 5000;
  while (used.has(next)) next += 1;
  return next;
}

// The handoff package this floor gives the floors above (docs: 楼梯 / 交接包): the best round's change, its numbers and curves'
// names, the paths that did not work, and the thresholds.
function handoff(state) {
  const winner = state.roadmap?.optimization && comparison.ranking(state);
  const top = state.roadmap?.optimization ? winner?.round : best(state);
  return {
    ...(state.roadmap?.optimization ? { comparison: { ...state.roadmap.optimization,
      seeds: comparison.requiredSeeds(state), mean: winner?.mean ?? null } } : {}),
    template: 'research',
    goal: state.roadmap ? state.roadmap.goal : state.goal,
    thresholds: state.roadmap ? state.roadmap.thresholds : [],
    best: top ? { n: top.n, title: top.title, plan: top.plan?.what || top.title, change: top.change ? top.change.summary : '', metrics: { ...require('./research-report').reportedMetrics(top),
        ...(winner ? { [state.roadmap.optimization.key]: winner.mean } : {}) },
      curves: top.data ? Object.keys(top.data.curves) : [], conclusion: top.conclusion ? top.conclusion.text : '',
      ...(!winner && state.roadmap?.targetSeeds > independentSeedCount(top) && state.roadmap.targetSeeds > 1
        ? { replication: { verified: independentSeedCount(top), target: state.roadmap.targetSeeds } } : {}),
      ...(top.record ? {} : seedSummary(state.roadmap?.thresholds, top)) } : null,
    deadEnds: state.rounds.filter(r => (!r.comparison || r.comparison.result !== 'confirmed') && r.verdict && !direction.rejected(r) && !r.expertProblems?.length && r !== top && r.n > 0 && !r.seedOnly && !r.ablationId).map(r => ({ n: r.n, title: r.title, why: r.conclusion ? r.conclusion.text.slice(0, 200) : '' })),
    // a re-run with other seeds is a check of how much seeds move the number (6th CartPole run: it was listed as 「走不通的路」)
    reruns: state.rounds.filter(r => r.seedOnly && r.step === 'decided').map(r => ({ n: r.n, title: r.title })),
    rounds: state.rounds.filter(r => r.verdict).length,
    method: require('./research-method').ledger(state),
  };
}
function handoffText(h) {
  const lines = ['研究目标：' + h.goal];
  if (h.best) {
    lines.push('最好的一轮：第 ' + h.best.n + ' 轮「' + h.best.title + '」——' + h.best.plan);
    // the acceptance thresholds first, by their names; the other metrics the script wrote follow
    const gate = (h.thresholds || []).filter(t => Object.hasOwn(h.best.metrics, t.key));
    const rest = Object.entries(h.best.metrics).filter(([k]) => !gate.some(t => t.key === k));
    lines.push('指标：' + [...gate.map(t => (t.label && t.label !== t.key ? t.label + '（' + t.key + '）' : t.key) + ' = ' + fmt(h.best.metrics[t.key])),
      ...rest.map(([k, v]) => k + ' = ' + fmt(v))].join('，'));
    if (h.best.replication) lines.push('复现未完成，独立种子已验证 ' + h.best.replication.verified + '/' + h.best.replication.target);
    if (h.best.seeds?.length) lines.push('按种子分别实测：\n' + h.best.seedLines);
    if (h.best.conclusion) lines.push('结论：' + h.best.conclusion);
  }
  if (h.comparison) lines.push(h.comparison.mean === null ? '本次比较没有已确认的优胜方案。' :
    '最好方案的 ' + h.comparison.key + ' 在种子 ' + h.comparison.seeds.join('、') + ' 上的均值为 ' + h.comparison.mean);
  if (h.deadEnds.length) lines.push('走不通的路：' + h.deadEnds.map(d => '第 ' + d.n + ' 轮「' + d.title + '」').join('、'));
  if (h.reruns?.length) lines.push('换种子复现：' + h.reruns.map(d => '第 ' + d.n + ' 轮「' + d.title + '」').join('、') + '（设置不变，只看种子带来的起伏）');
  if (h.method?.length) lines.push('研究过程：' + h.method.map(r => '第 ' + r.round + ' 轮 ' + (r.method?.mode || '未声明阶段')
    + (r.deviations ? '；偏离：' + r.deviations : '') + (r.surprises ? '；意外发现：' + r.surprises : '')).join('\n'));
  return lines.join('\n');
}

// ---- the engine ------------------------------------------------------------------------------------------------------------
class Research extends FloorRuns {
  // dir: where states are kept. runAI(provider, prompt, {mode, cwd, model, signal}): an AI run. who(): {maker, checker} provider ids.
  // workspaceFor(request): a Workspace (workspace.js). machines: machine.js Machines; machineStore: MachineStore.
  // onEvent(kind, payload): to the page (and phone). notes(request, round, state): write the round to Obsidian (or nothing).
  // finished(request, handoff): the floor is done. remind(title, body): a calm system notice.
  constructor({ dir, runAI, who, relay = null, surveyDesign = null, workspaceFor, discard = () => {}, machines, machineStore, budget = null, manager = null, onEvent = () => {}, notes = async () => {},
    finished = async () => {}, remind = () => {}, lookupFailure = null, stageRefs = null, vaultOf = null, experienceFor = null, onExperience = null, handsOff = () => 'watch', swarmFor = null, maxParallelFor = null, pickBranchJob = null, swarmSplits = null, planOnlyFor = null, knownPapers = null, template = templates.load('research'), now = () => Date.now(), pollMs = 20000 }) {
    super();
    Object.assign(this, { dir, runAI, who, relay, surveyDesign, workspaceFor, discard, machines, machineStore, budget, manager, onEvent, notes, finished, remind, lookupFailure, stageRefs, vaultOf, experienceFor, onExperience, handsOff, swarmFor, maxParallelFor, pickBranchJob, swarmSplits, planOnlyFor, knownPapers, template, now, pollMs });
    // A branch of a forked round (research-fork.js) is not on any floor: it never asks or notifies the user itself. Its changes show
    // as a change of its main line (whose round.fork.children carry its progress).
    this._branches = new Map();
    this.onEvent = (kind, payload) => {
      const parent = this._branchOf(payload?.request);
      if (!parent) return onEvent(kind, payload);
      if (kind === 'research:changed') onEvent(kind, { ...payload, request: parent });
    };
    this.loop = template.loop || {};
    this.deliveries = new SingleFlight();
    this.publications = new SingleFlight();
    this._peekCache = new Map();
  }

  _branchOf(request) {
    if (typeof request !== 'string' || !/-r\d+c\d+$/.test(request)) return null;
    if (!this._branches.has(request)) this._branches.set(request, this.peek(request)?.forkOf?.parent || null);
    return this._branches.get(request);
  }

  _handsOff(request = null) {
    if (request && this.planOnlyFor?.(request)) return 'watch';
    const level = typeof this.handsOff === 'function' ? this.handsOff() : this.handsOff;
    return ['watch', 'easy', 'full'].includes(level) ? level : 'watch';
  }

  _envelopeOk(state, machine) {
    return envelopeValid(state, machine, this.budget);
  }

  file(request) {
    if (typeof request !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(request)) throw new ResearchError('需求不对');
    return path.join(this.dir, request + '.json');
  }

  reproFile(request) { return this.file(request).replace(/\.json$/, '.repro.json'); }

  reproSnapshot(request) {
    const file = this.reproFile(request);
    let bytes;
    try { bytes = fs.readFileSync(file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const expected = this.get(request)?.repro?.sha256;
    if (expected && crypto.createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new ResearchError('研究冻结快照的 SHA-256 与结算记录不符');
    return JSON.parse(bytes);
  }

  _trialsFile(request, attempt) {
    return path.join(this.file(request).replace(/\.json$/, '.trials'), crypto.createHash('sha256').update(String(attempt)).digest('hex') + '.json');
  }

  _hydrate(state) {
    state.cycles = direction.cycles(state);
    state.pivotSettings ??= direction.settings();
    // a roadmap drawn under the former 专业模式 and not confirmed yet goes on as an ordinary one; a confirmed one keeps what was confirmed
    if (state.roadmap?.professional && !state.confirmed && !state.rounds?.length) delete state.roadmap.professional;
    if(this.manager?.roomState){for(const key of ['models','slot','spent'])Object.defineProperty(state,key,{configurable:true,get:()=>this.manager.roomState(state)[key]});}
    return state;
  }

  get(request) {
    try {
      return this._hydrate(JSON.parse(fs.readFileSync(this.file(request), 'utf8')));
    } catch { return null; }
  }

  // Stat-validated read-only snapshot for view()/brief polling; callers must not mutate the returned state.
  peek(request) {
    try {
      const file = this.file(request);
      const st = fs.statSync(file);
      const cached = this._peekCache.get(request);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs && cached.size === st.size && cached.ino === st.ino) {
        return cached.state;
      }
      const state = this._hydrate(JSON.parse(fs.readFileSync(file, 'utf8')));
      if (this._peekCache.size >= 64) this._peekCache.clear();
      this._peekCache.set(request, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, state });
      return state;
    } catch {
      this._peekCache.delete(request);
      return null;
    }
  }

  save(state) {
    state.cycles = direction.cycles(state);
    state.updatedAt = this.now();
    stepTrail.note(state, this.now());
    fs.mkdirSync(this.dir, { recursive: true });
    const file = this.file(state.request);
    writeStateJson(file, state, 1);
    this._peekCache.delete(state.request);
    this.onEvent('research:changed', { request: state.request });
  }

  // A new research floor's request: its state starts empty; the roadmap is the first step.
  create(request, folder, goal) {
    const have = this.get(request);
    if (have) return have;
    const level = this._handsOff(request);
    const baseRounds = Number.isInteger(this.loop.auto_rounds) ? this.loop.auto_rounds : 3;
    const autoRounds = level === 'full' ? Math.max(baseRounds, 10) : level === 'easy' ? Math.max(baseRounds, 6) : baseRounds;
    const state = { request, folder, goal: text(String(goal || ''), 4000, '目标'), roadmap: null, confirmed: false, machine: null,
      autoRounds, sinceUser: 0, rounds: [], status: 'idle', ask: null,
      lastSent: null, createdAt: this.now(), log: [] };
    this.save(state);
    return state;
  }

  // What the page shows: the state, what happens next and the machines.
  view(request) {
    const state = this.peek(request);
    if (!state) return null;
    const machine = state.machine ? this.machineStore.get(state.machine) : null;
    const envelopeOk = this._envelopeOk(state, machine);
    const next = nextAction(state, { paid: Boolean(machine && machine.paid), handsOff: this._handsOff(request), envelopeOk, planOnly: Boolean(this.planOnlyFor?.(request)) });
    const top = best(state);
    const quote = state.ask?.kind === 'paid' ? rentalQuote(state, machine, this.budget) : null;
    const bound = machine?.paid ? envelopeVersion(state, machine, this.budget) : null;
    const ask = state.ask?.kind === 'paid' ? { ...state.ask, words: quote?.words || this.budget?.error || '请先在电脑上补全训练机的小时单价，再确认这一轮。' } : state.ask;
    const office=this.manager?.roomState?.(state) || {};
    const last = state.rounds.at(-1);
    const who = { maker: state.roadmap?.by, checker: last?.critique?.by || last?.review?.by };
    const design = require('./research-compliance').validateCompliance(state.roadmap?.compliance);
    // (9th CartPole run) the plans tried beside the adopted one, one line each with their main number, for the round list
    const metric = require('./research-report').primaryMetric(state);
    const rounds = state.rounds.map(r => (r.fork?.children?.length && r.step !== 'fork'
      ? { ...r, forkLines: r.fork.children.filter(c => !c.chosen).map(c => '「' + c.title + '」：' + fork.result(c, metric)) } : r));
    // 每轮的成绩单（round-card.js）：the page draws it, nothing of it is stored
    const cards = require('./round-card').cards(state, top ? top.n : null);
    rounds.forEach((r, i) => { if (cards.has(r.n)) rounds[i] = { ...r, card: cards.get(r.n) }; });
    rounds.forEach((r, i) => { const drawn = figures.ofRound(state, state.rounds[i]); if (drawn.length) rounds[i] = { ...r, figures: drawn }; });
    return { ...state,...office, rounds, ethics: this.ethicsView(state), mainSeries: require('./research-report').mainSeries(state), methodology: { ...require('./research-method').methodology(state),
      compliance:design, mockReview:state.mockReviews?.at(-1) || null, audit:state.designAudit || {} },
      mockVenues:require('./research-mock-review').venues.map(v=>({ id:v.id, name:v.name })),
      mockVenue:require('./research-mock-review').planVenue(state) || require('./research-mock-review').DEFAULT_VENUE,
      exploration: explorationOffer(state, machine, this.budget, this.planOnlyFor?.(request)),
      availableProtocols: registry.matchGoal(state.goal).map(registry.metadata), ask, quote, envelopeActive: envelopeOk, envelopeRoundMax: bound?.roundMax ?? null, running: this.running(request), next, best: top ? top.n : null,
      // Ending is offered whenever the floor is paused with a finished round to hand over; _finish still checks the review.
      canEnd: !state.early && state.status !== 'done' && !state.publicationPending && state.rounds.some(r => !r.basisChanged && r.step === 'decided' && r.verdict),
      machineInfo: machine, machines: this.machineStore.list(), who, curveLabels: require('./metric-names').curveLabels(state.rounds),
      steps: this.template.steps.map(s => ({ id: s.id, kind: s.kind, name: s.name })), stepWords: STEP_WORDS, recordKinds: records.KINDS };
  }

  // 样例图（research-figures.js）：只认这个课题自己记过的
  figureImage(request, id) { return figures.image(this.file(request).replace(/\.json$/, '.runs'), this.peek(request), id); }

  async startAblation(request, opts = {}) {
    const state = this.get(request);
    if (!state || this.running(request) || state.publicationPending || !state.confirmed || state.status !== 'done')
      throw new ResearchError('请等获胜轮次复核并完成交付后启动消融');
    if (state.roadmap?.collection === 'manual') throw new ResearchError('实测录入的研究没有可重跑的代码，消融请另开一条研究需求，按各变体分别采集');
    const winner = best(state);
    if (!winner || (opts.baseRound != null && opts.baseRound !== winner.n)) throw new ResearchError('消融必须从获胜轮次分叉');
    const fresh = await this._evaluator(state, winner, opts.evaluationFiles);
    if (this.running(request) || !isDeepStrictEqual(this.get(request), state)) throw new ResearchError('研究状态刚有变化，请刷新消融计划');
    ablations.startPlan(state, { ...opts, auto: false, baseRound: winner.n, ...fresh });
    state.status = 'idle';
    state.resumeAfterDecision = true;
    this.save(state);
    return state.ablation;
  }

  // 获胜版本的评估文件和它的指纹：每个变体都要用同一份
  async _evaluator(state, winner, extra = null) {
    const ws = await this._workspace(state);
    const script = /^(?:(?:node|python3?|bash|sh)\s+)?(?:\.\/)?([\w./-]+\.(?:js|cjs|mjs|py|sh))$/.exec(state.roadmap.eval.trim());
    const files = state.roadmap.optimization?.evaluationFiles ?? extra ?? (script ? [script[1]] : []);
    if (!Array.isArray(files) || files.length > 8 || !files.every(safeInventoryPath)) throw new ResearchError('评估文件路径无效');
    const digest = files.length ? await comparison.stamp(ws, winner.change.commit, [...new Set(files)].sort()) : null;
    if (files.length && (!digest || (winner.comparison?.evaluator && winner.comparison.evaluator !== digest)))
      throw new ResearchError('获胜版本的评估文件指纹无法核实');
    return { evaluationFiles: files, evaluatorDigest: digest };
  }

  // 达标后自己接着做的那组对比。开不起来（没有种子、评估文件对不上）就记下原因，照常交付，不停下来问。
  async _startStudy(state, study) {
    try {
      ablations.startPlan(state, { baseRound: study.baseRound, components: study.components, comparators: study.comparators, auto: true,
        ...await this._evaluator(state, best(state)) });
      state.study = { status: 'started', at: this.now() };
      const left = (state.roadmap.components || []).slice(ablations.AUTO_COMPONENTS);
      this._log(state, { who: 'app', text: '达标了，接着做对比实验（' + ablations.planTitle(state.ablation) + '），一共 ' + study.runs + ' 次训练'
        + (left.length ? '。部件较多，先测前 ' + ablations.AUTO_COMPONENTS + ' 个，' + left.join('、') + ' 没测' : '') });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      state.study = { status: 'skipped', why: String(error.message || error).slice(0, 200), at: this.now() };
      this._log(state, { who: 'app', text: '对比实验没开起来，按现有结果交付：' + state.study.why });
    }
  }

  // 自动对比里的一个变体做不下去：记下原因换下一个。
  _skipVariant(state, why) {
    const r = state.rounds.at(-1);
    if (!state.ablation?.auto || !ablations.skipVariant(state.ablation, r, require('./plain-words').plainWords(String(why || '').slice(0, 400)))) return false;
    r.skipped = state.ablation.variants.find(v => v.id === r.ablationId).reason;
    r.step = 'decided'; r.endedAt = this.now(); r.passed = false;
    this._log(state, { who: 'app', text: r.title + ' 没做成，跳过：' + r.skipped });
    return true;
  }

  _log(state, entry) {
    state.log = [...(state.log || []), { at: this.now(), ...entry }].slice(-200);
  }

  _recordAnswer(state, words) {
    state.ask = null;
    state.resumeAfterDecision = true;
    this._log(state, { who: 'user', text: words });
    this.save(state);
  }

  recoverEvidence(state) {
    if (!state?.roadmap || state.confirmed || state.roadmap.evidenceReviewed || state.evidenceReview || !this.manager?.priorLiterature) return false;
    const questions = this.manager.priorLiterature(state);
    const gap = evidence.evidenceGap({}, state.roadmap.notes);
    if (!questions.length && gap) questions.push({text:gap,why:'核对路线图后再开跑'});
    if (!questions.length) return false;
    state.evidenceReview = {step:'roadmap',questions,proposal:evidence.proposalSummary(state.roadmap)};
    state.roadmap = null; state.ask = null; state.status = 'waiting';
    this.save(state);
    return true;
  }

  // The gates nobody should have to remember. The new roadmap arrives with its ethics flags set (AI judgement plus the goal's own
  // words), a power estimate when the author named an effect size (or a recorded not-applicable), and the review track.
  _prefillGates(state, roadmap, raw = {}) {
    const compliance = require('./research-compliance');
    const screen = compliance.screenEthics({ goal: [state.goal, roadmap.goal].join('\n'), ai: raw.ethics });
    const kept = state.roadmap?.compliance || {};
    roadmap.compliance = compliance.validateCompliance({ ...screen.flags, ethics: kept.ethics, licenses: kept.licenses }).compliance;
    roadmap.ethicsScreen = { ...screen, at: this.now() };
    const asked = raw.ethics?.ask && typeof raw.ethics.ask === 'object';
    roadmap.ethicsAsk = asked ? { ask: require('./research-ethics').question(raw.ethics.ask), asked: true } : {};
    require('./research-ethics').carry(roadmap, state.ethicsDecided);
    const venues = require('./research-mock-review').venues;
    if (typeof raw.venue === 'string' && venues.some(v => v.id === raw.venue)) roadmap.venue = raw.venue;
    const power = compliance.suggestedPower(raw.power);
    const audit = (state.designAudit ??= {});
    if (power && (!audit.power || audit.power.source === 'ai')) audit.power = { ...power, at: this.now() };
  }

  // 数据从哪来、要不要伦理批件 (research-ethics.js). input: { pick } | { text } answers the first question; { how } settles the second:
  // none | have (with the approval the person typed) | wait | public (the roadmap is drawn again for public data) | reopen.
  // `at` ties the answer to the roadmap the card was drawn from. The caller resumes the floor afterwards.
  answerEthics(request, input = {}) {
    const ethics = require('./research-ethics'), state = this.get(request), rm = state?.roadmap;
    if (!rm || state.confirmed || this.running(request)) throw new ResearchError('现在不用答这个问题了');
    if (input.at !== undefined && input.at !== null && input.at !== rm.ethicsScreen?.at) throw new ResearchError('路线图更新过了，看一下新的问题');
    const now = ethics.step(state, this.ethicsJudging?.has(request)), how = input.how;
    if (how === 'reopen') {
      if (now === 'judging') throw new ResearchError('AI 正在判断，稍等一下');
      ethics.reopen(rm);
      delete state.ethicsDecided;
      this.save(state);
      return {};
    }
    if (how) {
      if (!['confirm', 'waiting'].includes(now) || !['none', 'have', 'wait', 'public'].includes(how)) throw new ResearchError('这个问题已经变了，看一下现在的样子');
      if (how === 'public') {
        delete state.ethicsDecided;
        this.save(state);
        this.retry(request, { note: '数据改用公开、已去标识的数据集，不自己收集。请换成合适的公开数据集重拟路线图。', regenRoadmap: true });
        return { redraw: true };
      }
      try { state.ethicsDecided = ethics.decide(rm, how, input.ethics, this.now()); } catch (e) { throw new ResearchError(e.message); }
      this._log(state, { who: 'user', text: { none: '定了不用伦理批件：' + (rm.ethicsScreen.override?.reason || ''), have: '登记了伦理批件', wait: '先不开跑，等伦理批件' }[how] });
      this.save(state);
      return {};
    }
    if (now !== 'source') throw new ResearchError('这个问题已经答过了');
    const said = typeof input.text === 'string' ? text(input.text, 400, '回答') : null;
    const option = said ? null : ethics.question(rm.ethicsAsk?.ask).options[input.pick];
    if (!said && !option) throw new ResearchError('选一个，或者自己说一句');
    const answer = { text: said || option.label, at: this.now() };
    rm.ethicsAsk = { ...rm.ethicsAsk, answer };
    delete rm.ethicsAsk.verdict;
    delete rm.ethicsAsk.decided;
    this._recordUserNotes(state, { note: '数据来源：' + answer.text });   // whoever plans next reads it too
    const stop = new AbortController();
    (this.ethicsJudging ??= new Map()).set(request, stop);
    this.save(state);
    return { judged: this._judgeEthics(request, answer, stop.signal) };
  }

  // One call; whatever goes wrong, the person still gets the second question, with their own answer as the reason.
  async _judgeEthics(request, answer, signal) {
    const ethics = require('./research-ethics'), state = this.get(request);
    let verdict;
    try {
      const { maker, model } = this.who(null, 'analyze', 'normal');
      const out = await this.runAI(maker, ethics.prompt(state), { mode: 'plan', model, level: 'normal', signal,
        activity: { folder: state.folder, request, step: 'ethics', name: '判断要不要伦理批件' }, purpose: path.basename(state.folder) + ' · 判断要不要伦理批件' });
      verdict = { ...ethics.parse(typeof out === 'string' ? out : out?.output || out?.tail), by: maker, at: this.now() };
    } catch { verdict = null; }
    if (this.ethicsJudging.get(request)?.signal === signal) this.ethicsJudging.delete(request);
    const latest = this.get(request), e = latest?.roadmap?.ethicsAsk;
    if (e?.answer?.at !== answer.at || e.answer.text !== answer.text || e.decided) return;   // drawn again or answered again meanwhile
    e.verdict = verdict || ethics.fallback(latest.roadmap);
    this.save(latest);
  }

  // What the cards ask about it now, or null.
  ethicsView(state) { return require('./research-ethics').view(state, Boolean(this.ethicsJudging?.has(state?.request))); }

  // Before the roadmap card goes to the person: another AI reviews the plan once per roadmap version, so the card already
  // carries its fatal risks. No second AI, or a failed call, is recorded and never blocks the floor.
  async _autoMockReview(state, signal) {
    const mock = require('./research-mock-review'), audit = state.designAudit || {};
    if (!state.roadmap?.by || state.confirmed || audit.mockReview?.status === 'skipped') return false;
    const identity = mock.identity({ ...state, surveyDesign: this.surveyDesign?.(state.folder, state.request) || [] });
    if (state.mockReviews?.at(-1)?.roadmapIdentity === identity || audit.mockReview?.identity === identity) return false;
    // No venue named: judge soundness on the reliability track, not novelty at a top venue (2026-12-11 实测: a practice report was
    // scored by NeurIPS rules).
    const venueId = state.roadmap.venue || mock.DEFAULT_VENUE;
    try { await this._mockReview(state.request, venueId, signal, { auto: true }); }
    catch (error) {
      if (signal?.aborted) throw error;
      const latest = this.get(state.request);
      (latest.designAudit ??= {}).mockReview = { status: 'unavailable', auto: true, identity, venueId,
        reason: String(error?.message || error).slice(0, 200), at: this.now() };
      this.save(latest);
    }
    return true;
  }

  // The user confirms (or edits) the roadmap: thresholds, commands, machine, how many rounds run by themselves.
  designAudit(request, input = {}) {
    const state = this.get(request), compliance = require('./research-compliance');
    if (!state?.roadmap || this.running(request)) throw new ResearchError('请在路线图可编辑时保存前置记录');
    state.designAudit ||= {};
    if (input.compliance !== undefined) {
      if (state.confirmed) throw new ResearchError('已确认的路线图须保留原伦理声明');
      const result = compliance.validateCompliance(input.compliance);
      state.roadmap.compliance = result.compliance;
      state.designAudit.licenseWarnings = result.licenseWarnings;
    }
    if (input.skip) {
      if (!['mockReview','power','preregistration'].includes(input.skip.item)) throw new ResearchError('未知的柔性审计项');
      state.designAudit[input.skip.item] = { ...require('./research-framing').skip(input.skip.reason), at:this.now() };
    }
    if (input.power) {
      const result = input.power.mode === 'mde' ? compliance.estimateMDE(input.power) : compliance.estimateSampleSize(input.power);
      const parameters = Object.fromEntries(['mode','kind','alpha','power','dropoutRate','allocationRatio','effectSize','p1','p2','direction','perGroup'].filter(k=>Object.hasOwn(input.power,k)).map(k=>[k,input.power[k]]));
      state.designAudit.power = { status:'completed', at:this.now(), parameters, result };
    }
    this.save(state);
    return this.view(request);
  }

  async runMockReview(request, venueId, signal) {
    if (this.running(request)) throw new ResearchError('请在研究暂停后进行立项预审');
    return this._mockReview(request, venueId, signal);
  }

  async _mockReview(request, venueId, signal, { auto = false } = {}) {
    const mock = require('./research-mock-review'), state=this.get(request), author=state?.roadmap?.by;
    if (!state?.roadmap || !author) throw new ResearchError('尚无可确认作者归属的路线图，预审可稍后进行');
    const material=s=>({...s,surveyDesign:this.surveyDesign?.(s.folder,s.request) || []});
    const input=material(state), identity=mock.identity(input), prompt=mock.buildPrompt(input,venueId);
    const canonicalAuthor = canonical(author);
    const reviewer = this.who(canonicalAuthor, 'critique')?.checker;
    const cfg = this.relay?.({ exclude: [canonicalAuthor], level: 'hard' });
    const by = [reviewer, ...(cfg?.candidates || [])].map(canonical)
      .find(id => id && id !== canonicalAuthor && (!cfg?.allow || cfg.allow(id)));
    if (!by) throw new ResearchError('当前没有另一家可用 AI，预审可记录理由后跳过');
    const model=cfg?.modelFor?.(by);
    const output=await this.runAI(by,prompt,{mode:'plan',model,level:'hard',signal,rootRequest:state.forkOf?.parent || state.request,
      ...(canonicalAuthor ? { excludeProviders: [canonicalAuthor] } : {}),
      activity:{folder:state.folder,request,step:'mock-review',name:'立项模拟预审'},purpose:'立项模拟预审'});
    signal?.throwIfAborted();
    const review=mock.parseMockReview(typeof output==='string'?output:(output?.output || output?.tail),venueId);
    const latest=this.get(request);
    if (!latest?.roadmap || (!auto && this.running(request)) || latest.roadmap.by!==author || mock.identity(material(latest))!==identity)
      throw new ResearchError('路线图已更新，请重新预审');
    const record={...review,by,model:output && Object.hasOwn(output, 'model') ? output.model : model || null,at:this.now(),roadmapIdentity:identity};
    (latest.mockReviews ??=[]).push(record);
    (latest.designAudit ??={}).mockReview={status:'completed',at:record.at,venueId,...(auto?{auto:true}:{})};
    this.save(latest);
    return this.view(request);
  }

  exportPreregistration(request, options = {}) {
    const state=this.get(request), compliance=require('./research-compliance');
    if (!state?.roadmap || this.running(request)) throw new ResearchError('请在研究暂停时导出预注册稿');
    const previous = state.preregistration;
    const candidate = compliance.preregSnapshot(state, previous?.preparedAt ?? this.now());
    if (!previous) state.preregistration = { ...candidate, revision: 1 };
    else if (candidate.timing === 'before-recorded-outcomes') {
      const { revision = 1, ...original } = previous;
      // JSON state omits optional fields. Compare the same persisted representation before making a new draft.
      if (!isDeepStrictEqual(original, JSON.parse(JSON.stringify(candidate)))) {
        state.preregistration = { ...compliance.preregSnapshot(state, this.now()), revision: revision + 1 };
      }
    }
    const files=compliance.exportPreregistration(state,options);
    (state.designAudit ??={}).preregistration={status:'prepared',at:state.preregistration.preparedAt};
    this.save(state);
    return files;
  }

  // 「按这份路线开始」 pressed on a card (island, home): the machine the roadmap page has picked by itself, the first one. Without it the
  // card of a new study only ever answered 「请先选一台训练机」 (2026-12-27).
  startDefaults(request) {
    const state = this.get(request);
    const first = state?.roadmap && state.roadmap.collection !== 'manual' && !state.machine && this.machineStore.list()[0];
    return first ? { machine: first.id } : {};
  }
  // What the first run still lacks that no tap on a card can give, or ''.
  startLacks(request) {
    const state = this.get(request), rm = state?.roadmap;
    if (!rm || rm.collection === 'manual') return '';
    if (!rm.train || !rm.eval) return '还差训练命令，打开路线图补上就能开跑。';
    return state.machine || this.machineStore.list().length ? '' : '还差一台训练机，打开路线图加一台就能开跑。';
  }

  confirm(request, patch = {}) {
    const state = this.get(request);
    if (this.recoverEvidence(state)) this.resume(request);
    if (state?.evidenceReview || (state && this.manager?.waitingTickets?.(state.folder, request))) throw new ResearchError('先等补充资料返回并核对路线图');
    if (!state || !state.roadmap) throw new ResearchError('还没有路线图');
    if (state.early && (!state.early.readyToConfirm || this.manager?.early?.stale(state))) throw new ResearchError('等调研定稿或核对完再确认路线图');
    const awaitingRoadmap = state.status === 'waiting' && state.ask?.kind === 'roadmap';
    if ((this.running(request) && !awaitingRoadmap) || state.pivotTransfer || ['judging', 'asked'].includes(state.pivot?.status)) throw new ResearchError('请先等这一轮处理完');
    if (state.roadmap.review?.items.some(pendingOpinion)) throw new ResearchError('请先选定路线图会审中的关键分歧');
    if (patch.pivotSettings !== undefined) state.pivotSettings = direction.settings({ ...state.pivotSettings, ...patch.pivotSettings });
    const rm = { ...state.roadmap };
    const declares = require('./research-compliance').flags.some(k => typeof patch.compliance?.[k] === 'boolean') || patch.compliance?.ethics?.isFormalApproval === true;
    if (!declares && this.ethicsView(state)) throw new ResearchError(this.ethicsView(state).step === 'judging' ? 'AI 正在看要不要正式伦理批件，马上就好' : require('./research-compliance').validateCompliance({ involvesHuman: true }).reasons[0]);
    if (patch.compliance !== undefined || rm.compliance !== undefined) {
      const submitted = patch.compliance;
      if (submitted != null && (typeof submitted !== 'object' || Array.isArray(submitted))) throw new ResearchError('伦理声明格式无效');
      const declared = { ...rm.compliance, ...submitted, ethics:{...rm.compliance?.ethics,...submitted?.ethics} };
      const gate = require('./research-compliance').validateCompliance(declared);
      if (state.confirmed && !isDeepStrictEqual(require('./research-compliance').validateCompliance(rm.compliance).compliance, gate.compliance)) throw new ResearchError('已确认的路线图须保留原伦理声明');
      rm.compliance = gate.compliance;
      (state.designAudit ??= {}).licenseWarnings = gate.licenseWarnings;
      const cleared = state.confirmed ? [] : require('./research-compliance').cleared(rm.ethicsScreen, gate.compliance);
      if (cleared.length) {
        const reason = typeof patch.ethicsOverride === 'string' ? patch.ethicsOverride.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300) : '';
        const settled = rm.ethicsScreen.override;
        const names = cleared.map(k => require('./research-compliance').labels[k]).join('、');
        if (!reason && settled && cleared.every(k => settled.flags.includes(k))) rm.ethicsScreen = { ...rm.ethicsScreen };   // settled on the card, with its reason
        else if (reason.length < 4) throw new ResearchError('AI 判断这个课题涉及' + names + '，要写明理由才能去掉');
        else rm.ethicsScreen = { ...rm.ethicsScreen, override: { flags: cleared, reason, at: this.now() } };
      } else if (rm.ethicsScreen?.override && !state.confirmed && !rm.ethicsAsk?.decided) rm.ethicsScreen = { ...rm.ethicsScreen, override: undefined };
      if (!gate.ok) {
        state.roadmap.compliance = gate.compliance;
        this.save(state);
        throw new ResearchError(gate.reasons.join('。'));
      }
    }
    if (patch.collection !== undefined) {
      const wanted = patch.collection === 'manual' ? 'manual' : null;
      if (wanted !== (rm.collection || null) && state.rounds.some(r => !r.imported)) throw new ResearchError('这项研究已经开始，换数据来源请新开一条研究需求');
      if (wanted) Object.assign(rm, { collection: 'manual', train: '', eval: '' });
      else delete rm.collection;
      if (!wanted) delete rm.instrument;
    }
    const manual = rm.collection === 'manual';
    if (manual && patch.instrument !== undefined) rm.instrument = text(String(patch.instrument), 400, '采集方式');
    if (manual) {
      // No commands, no machine: nothing here can be re-run by the app, so seed replication, fixed-budget comparison and code ablation do not apply.
      for (const k of ['optimization', 'targetSeeds', 'replicationSeeds', 'checkpoint', 'expectsCheckpoint']) delete rm[k];
      for (const k of ['optimization', 'seeds', 'targetSeeds', 'train', 'eval', 'checkpoint', 'remoteResume', 'cycleResume']) delete patch[k];
      if (patch.protocol) throw new ResearchError('实测录入的研究不使用训练协议');
    }
    if (patch.checkpoint !== undefined) rm.checkpoint = require('./model-files').checkpoint(patch.checkpoint);
    // 用户在确认路线图时改登记的数据集（每轮开跑前在训练机上算校验值）
    if (patch.datasets !== undefined && !manual) {
      const sets = require('./machine').datasetPaths(patch.datasets);
      if (sets.length) rm.datasets = sets; else delete rm.datasets;
    }
    if (rm.expectsCheckpoint && !rm.checkpoint) throw new ResearchError('请确认训练脚本保存模型的相对路径');
    const editRoom=['direction','shared','affects'].some(k=>Object.hasOwn(patch,k));
    if (patch.hypothesis !== undefined) { const h = hypothesisOf(patch.hypothesis); if (h) rm.hypothesis = h; else delete rm.hypothesis; }
    if (patch.optimization !== undefined) {
      if (patch.optimization === null) delete rm.optimization;
      else rm.optimization = comparison.objective(patch.optimization);
    }
    if (patch.study !== undefined) rm.study = require('./research-method').study(patch.study);
    if (patch.components !== undefined) rm.components = componentsOf(patch.components);
    // 路线图卡片上去掉勾的已发表方法不比；只能从拟好的里面选
    if (Array.isArray(patch.comparators) && rm.comparators) {
      const kept = rm.comparators.filter(c => patch.comparators.includes(c.name));
      if (kept.length) rm.comparators = kept; else delete rm.comparators;
    }
    if (patch.seeds !== undefined) {
      if (!ablations.validSeeds(patch.seeds)) throw new ResearchError('请填写 1～5 个不同的整数种子');
      rm.replicationSeeds = [...patch.seeds]; rm.targetSeeds = patch.seeds.length;
    }
    if (patch.targetSeeds !== undefined) {
      const seeds = Number(patch.targetSeeds);
      if (!Number.isInteger(seeds) || seeds < 1 || seeds > 5) throw new ResearchError('自动复现种子数要在 1～5 之间');
      if (seeds > 1) rm.targetSeeds = seeds; else delete rm.targetSeeds;
    }
    // 自己的机器上达标后默认换种子复现到 3 次（2026-12-25 用户定）；租的机器要用户自己开。默认开的不强求：脚本不认种子就照样往下走（nextAction）。
    if (patch.targetSeeds !== undefined || patch.seeds !== undefined) delete rm.softSeeds;
    else if (!manual && !state.confirmed && !state.rounds.length && !rm.optimization && !rm.replicationSeeds && rm.targetSeeds === undefined && this.ownMachine(patch.machine !== undefined ? patch.machine : state.machine))
      Object.assign(rm, { targetSeeds: DEFAULT_SEEDS, softSeeds: true });
    if (rm.optimization && rm.replicationSeeds?.length === 1) throw new ResearchError('固定训练量比较至少需要两个独立种子');
    if (rm.replicationSeeds && rm.replicationSeeds.length !== (rm.targetSeeds || 1)) throw new ResearchError('种子数与指定清单不一致');
    if (patch.goal !== undefined) rm.goal = text(String(patch.goal), 300, '总目标');
    if (patch.thresholds !== undefined) {
      if (!Array.isArray(patch.thresholds) || (!rm.optimization && !patch.thresholds.length) || patch.thresholds.length > 6) throw new ResearchError('指标门槛要有 1～6 条');
      rm.thresholds = patch.thresholds.map(threshold);
      if (new Set(rm.thresholds.map(t => t.key)).size !== rm.thresholds.length) throw new ResearchError('有重复的指标');
    }
    if (!rm.optimization && !rm.thresholds.length) throw new ResearchError('请先定一个达标门槛');
    for (const k of ['train', 'eval']) if (patch[k] !== undefined) rm[k] = text(String(patch[k]), 1000, k === 'train' ? '训练命令' : '评估命令');
    const machineId = manual ? null : patch.machine !== undefined ? patch.machine : state.machine;
    if (state.resume && patch.remoteResume && this.machineStore.get(machineId)?.kind==='ssh') {
      const refs={machine:machineId};
      for(const [key,ext] of [['checkpoint',/\.(pt|pth|ckpt|safetensors|onnx)$/i],['config',/\.(ya?ml|toml|json)$/i]]) {
        const p=String(patch.remoteResume[key]||'').trim().replace(/\\/g,'/');
        if(!p)continue;
        if(!safeInventoryPath(p.replace(/^(?:[A-Za-z]:)?\//,'')) || !ext.test(p))throw new ResearchError('请核对训练机上的权重或配置路径');
        refs[key]=p;
      }
      state.resume.remote=refs;
    }
    if(state.resume && !manual && !state.cycleResume && !patch.reproduce) {
      if(state.resume.n<0 || !(state.resume.checkpoint || state.resume.remote?.checkpoint)) throw new ResearchError('请选择有权重的接手实验，再确认路线图');
      if(!rm.train.includes('{checkpoint}') || ((state.resume.config || state.resume.remote?.config) && !rm.train.includes('{config}'))) throw new ResearchError('训练命令要用 {checkpoint} 引用原权重，有配置时还要用 {config}');
    }
    if (patch.optimization === null && state.roadmap.optimization) rm.train = rm.train.replaceAll('{budget}', String(state.roadmap.optimization.budget));
    if (rm.optimization?.pilotBudget && !rm.train.includes('{budget}')) throw new ResearchError('短程初筛和正式运行共用训练命令，请用 {budget} 指定训练量');
    if (!manual && !rm.train) throw new ResearchError('请先写好训练命令');
    if (!manual && !rm.eval) throw new ResearchError('请先写好评估命令');
    if (!manual && (!machineId || !this.machineStore.get(machineId))) throw new ResearchError('请先选一台训练机');
    if (patch.autoRounds !== undefined) {
      const n = Number(patch.autoRounds);
      if (!Number.isInteger(n) || n < 0 || n > 10) throw new ResearchError('自动连跑的轮数要在 0～10 之间');
      state.autoRounds = n;
    }
    if (patch.protocol) {
      if (state.confirmed && !state.protocol) throw new ResearchError('这项实验已经开跑，请为下一项实验预先确认协议');
      const chosen = protocol.confirm({ ...patch.protocol, ...(rm.replicationSeeds ? { trainingSeeds: rm.replicationSeeds } : {}) });
      if (state.protocol && state.protocol.id !== chosen.id) throw new ResearchError('已确认的实验协议不能在同一组记录中更换');
      state.protocol = chosen;
    }
    if (state.cycleCommandNeeded && manual) delete state.cycleCommandNeeded;
    if (state.cycleCommandNeeded) {
      const base = state.jointBase || state.cycleResume;
      const overrides = patch.cycleResume || patch.remoteResume || {};
      if (base.reusedCheckpoint && (!overrides.checkpoint || overrides.checkpoint === base.checkpoint)) {
        throw new ResearchError('后来的训练复用了同一个权重文件，请填写最好一轮单独保存的权重路径');
      }
      for (const [key, suffix] of [['checkpoint', /\.(pt|pth|ckpt|safetensors|onnx)$/i], ['config', /\.(ya?ml|toml|json)$/i]]) {
        if (overrides[key] !== undefined) {
          const rel = overrides[key];
          if (!safeInventoryPath(rel) || !suffix.test(rel)) throw new ResearchError('请核对最好一轮留在训练机上的相对文件位置');
          base[key] = rel;
        }
        const ref = base.remote?.machine === machineId && base.remote[key] || base[key];
        const word = key === 'checkpoint' ? '权重' : '配置';
        if (!ref && rm.train.includes('{' + key + '}')) throw new ResearchError('请先补上最好一轮的' + word + '文件位置');
        if (ref && !rm.train.includes('{' + key + '}')) throw new ResearchError('请在训练命令里用 {' + key + '} 引用最好一轮的' + word);
      }
      delete base.reusedCheckpoint;
      delete state.cycleCommandNeeded;
    }
    delete state.pivotStop;
    if(state.resume)state.resume.reproduce=patch.reproduce===true;
    if(editRoom) Object.assign(rm,this.manager?.roomMeta?.(state,patch));
    const submitted = state.roadmap, firstConfirmation = !state.confirmed;
    // Any change to machine or executable commands invalidates an existing paid budget envelope.
    if (state.budgetEnvelope && (machineId !== state.machine || rm.train !== state.roadmap.train || rm.eval !== state.roadmap.eval)) {
      delete state.budgetEnvelope;
    }
    if ((state.ablation || state.rounds.some(r => r.comparison)) && (!isDeepStrictEqual(rm.optimization, submitted.optimization) ||
        !isDeepStrictEqual(rm.thresholds, submitted.thresholds) || rm.train !== submitted.train || rm.eval !== submitted.eval ||
        !isDeepStrictEqual(rm.replicationSeeds, submitted.replicationSeeds) || rm.targetSeeds !== submitted.targetSeeds || machineId !== state.machine))
      throw new ResearchError('这组比较已经开跑，更换评估条件请新开一条研究需求');
    state.roadmap = rm;
    state.machine = machineId;
    state.confirmed = true;
    state.sinceUser = 0;
    // Frozen the moment the person confirms, before any outcome exists: the one timing a preregistration cannot recover later.
    if (firstConfirmation && !state.preregistration && !state.rounds.length && state.designAudit?.preregistration?.status !== 'skipped') {
      try {
        state.preregistration = { ...require('./research-compliance').preregSnapshot(state, this.now()), revision: 1 };
        (state.designAudit ??= {}).preregistration = { status: 'prepared', auto: true, at: state.preregistration.preparedAt };
      } catch {
        (state.designAudit ??= {}).preregistration = { status: 'unavailable', at: this.now() };
      }
    }
    delete state.reconfirm;
    this._recordAnswer(state, '确认了路线图');
    if (firstConfirmation && submitted.by) {
      const unchanged = ['goal', 'thresholds', 'train', 'eval', 'professional', 'direction', 'shared', 'affects', 'checkpoint', 'optimization']
        .every(k => isDeepStrictEqual(submitted[k], rm[k]));
      this.manager?.grade?.(state.folder, state.request, 'research', { provider: submitted.by, model: submitted.model }, unchanged ? 'success' : 'unknown');
    }
    return state;
  }

  ownMachine(id) {
    const m = id && this.machineStore.get(id);
    return Boolean(m && !m.paid);
  }

  // The user picks the next round: an option of the last conclusion (index) or their own words.
  choose(request, pick) {
    const state = this.get(request);
    const r = state && state.rounds[state.rounds.length - 1];
    const seedReplay = Boolean(pick && typeof pick === 'object' && pick.newSeed === true);
    if (!r || r.step !== 'decided' || direction.rejected(r) || (!r.basisChanged && r.passed && !state.roadmap.optimization && !seedReplay) || (state.roadmap.optimization && comparison.exhausted(state) && !seedReplay) || state.pivotTransfer || ['asked', 'judging'].includes(state.pivot?.status)) throw new ResearchError('现在不用选方案');
    if (pick?.exploration) {
      const offer = explorationOffer(state, this.machineStore.get(state.machine), this.budget, this.planOnlyFor?.(request));
      if (!offer || offer.version !== pick.exploration) throw new ResearchError('复验条件已变化，请重新选择');
      r.comparison.exploration = true;
      delete r.comparison.result;
      this._replicate(state);
      this._recordAnswer(state, '同意保留慢热候选，按原口径复验');
      return;
    }
    let plan;
    if (typeof pick === 'number') {
      plan = r.conclusion && r.conclusion.options[pick];
      if (!plan) throw new ResearchError('没有这个方案');
      if (plan.stop) throw new ResearchError('这个方案是到此为止，请点「够了，这一层到这里为止」');
    } else if (pick && typeof pick.what === 'string' && pick.what.trim()) {
      plan = { title: text(String(pick.title || '你的方案'), 30, '方案名') || '你的方案', what: text(pick.what, WORDS, '方案'),
        ...(pick.newSeed === true ? { newSeed: true } : {}) };   // /rerun / /exp seed: the same round again on a fresh seed
    } else throw new ResearchError('请选一个方案，或写下你想试的');
    r.next = plan;
    if (seedReplay && state.status === 'done') state.status = 'idle';
    state.sinceUser = 0;
    this._recordAnswer(state, '选了下一轮：' + plan.title);
  }

  // A paid machine: the user agrees to this round's run, optionally with a bounded multi-round budget envelope.
  approveRun(request, version, options = null) {
    const state = this.get(request);
    if (!state) throw new ResearchError('找不到这一层');
    if (options && options.cancelEnvelope === true) {
      delete state.budgetEnvelope;
      this._log(state, { who: 'user', text: '撤销了租机连跑预算包，后续恢复每轮确认' });
      this.save(state);
      return;
    }
    const r = state.rounds[state.rounds.length - 1];
    const next = r?.step === 'decided' ? nextAction(state, { paid: true }) : {}, pending = next.ask === 'paid';
    if (!r || (r.step !== 'run' && !pending)) throw new ResearchError('现在没有要开跑的训练');
    const machine = this.machineStore.get(state.machine);
    const quote = rentalQuote(state, machine, this.budget);
    if (!quote || version !== quote.version || state.ask?.kind !== 'paid') throw new ResearchError('报价已变化，请看一下本轮机器、时长和金额');
    if (quote.study) {   // 达标后的那组对比：一次同意总次数和总上限
      const bound = envelopeVersion(state, machine, this.budget);
      if (!bound) throw new ResearchError('当前机器单价、时长上限或月度预算不允许开跑这组对比');
      state.budgetEnvelope = { maxRounds: quote.study.runs, remainingRounds: quote.study.runs, maxCost: quote.study.cap, spentCost: 0, version: bound.version, createdAt: this.now() };
      state.sinceUser = 0;
      this._recordAnswer(state, '同意在租的训练机上跑对比实验：最多 ' + quote.study.runs + ' 次，总花销不超过 ¥' + quote.study.cap.toFixed(2));
      return;
    }
    let words = '同意在租的训练机上跑第 ' + r.n + ' 轮';
    const rounds = Number(options?.rounds);
    if (Number.isInteger(rounds) && rounds >= 2) {
      if (rounds > 10) throw new ResearchError('连跑预算包一次最多批准 10 轮');
      const bound = envelopeVersion(state, machine, this.budget);
      if (!bound) throw new ResearchError('当前机器单价、时长上限或月度预算不允许开启连跑预算包');
      const rawMax = options?.maxCost !== undefined ? Number(options.maxCost) : Math.ceil(rounds * bound.roundMax * 100) / 100;
      if (!Number.isFinite(rawMax) || rawMax < bound.roundMax) throw new ResearchError('预算包上限至少要覆盖单轮最高花费 ¥' + bound.roundMax.toFixed(2));
      const maxCost = Math.min(rawMax, Math.ceil(rounds * bound.roundMax * 100) / 100);
      state.budgetEnvelope = {
        maxRounds: rounds,
        remainingRounds: rounds - 1,   // current round uses r.approvedRun immediately
        maxCost,
        spentCost: 0,
        version: bound.version,
        createdAt: this.now(),
      };
      state.sinceUser = 0;
      words = '批准了租机连跑预算包：最多 ' + rounds + ' 轮，总花销不超过 ¥' + maxCost.toFixed(2) + '（含第 ' + r.n + ' 轮）';
    }
    if (pending) this._replicate(state);
    r.approvedRun = version;
    this._recordAnswer(state, words);
  }

  _recordUserNotes(state, input) {
    if (!input) return false;
    const { cleanNoteText, normalizeFiles } = require('./floor-materials');
    const note = cleanNoteText(typeof input === 'string' ? input : input.note);
    const files = normalizeFiles(typeof input === 'object' ? input.files : null);
    if (!note && !files.length) return false;
    state.userNotes = [...(state.userNotes || []), { at: this.now(), note, files }].slice(-20);
    this._log(state, { who: 'user', text: '补充资料：' + [note, files.length ? files.join('、') : ''].filter(Boolean).join('；') });
    return true;
  }

  supply(request, input) {
    const state = this.get(request);
    if (!state || state.status === 'done') return false;
    const r = state.rounds[state.rounds.length - 1];
    if (state.pivotTransfer?.error || !state.roadmap || r?.step === 'stuck' || (r?.step === 'decided' && direction.rejected(r)) || input?.regenRoadmap) {
      return this.retry(request, input);
    }
    if (!this._recordUserNotes(state, input)) return false;
    this.save(state);
    return true;
  }

  // A batch of measurements the person collected (questionnaire, wet lab, by hand) for the round that waits for it. The raw table is
  // kept under <request>.records/<id>.csv in the app data folder; the round then goes on exactly like a machine round: the app
  // judges the thresholds, an AI writes the conclusion and another one critiques it.
  record(request, input = {}, { waitForOwner = false } = {}) {
    const state = this.get(request);
    if (!state) throw new ResearchError('找不到这一层');
    const r = state.rounds.at(-1);
    if (state.roadmap?.collection !== 'manual' || r?.step !== 'collect') throw new ResearchError('现在没有等你录入的实测');
    if (this.running(request)) throw new ResearchError('请先等这一轮处理完');
    let built;
    try {
      built = records.build({ text: typeof input?.text === 'string' ? input.text : null, values: input?.values ?? null, kind: input?.kind,
        note: input?.note, file: input?.file, thresholds: state.roadmap.thresholds, round: r.n, request, now: this.now() });
    } catch (error) {
      if (error instanceof records.RecordError) throw new ResearchError(error.message);
      throw error;
    }
    const folder = this.file(request).replace(/\.json$/, '.records');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, built.record.id + '.csv'), built.raw);
    r.record = { ...built.record, path: path.basename(folder) + '/' + built.record.id + '.csv' };
    r.data = built.data;
    r.trace = { attempts: [built.record.id] };
    r.step = 'analyze';
    state.sinceUser = 0;
    state.ask = null;
    state.status = waitForOwner ? 'stopped' : 'idle';
    if (waitForOwner) delete state.resumeAfterDecision;
    else state.resumeAfterDecision = true;
    this._log(state, { who: 'user', step: 'collect', text: records.words(r.record) });
    this.save(state);
    return state;
  }

  // Try the step that got stuck again (after the user fixed the machine, the command, supplied missing material or fixed the quota).
  retry(request, input = null) {
    const state = this.get(request);
    if (!state) throw new ResearchError('找不到这一层');
    const r = state.rounds[state.rounds.length - 1];
    const supplied = this._recordUserNotes(state, input);
    if (supplied && state.evidenceReview && state.ask?.kind === 'stuck') {
      const files = state.userNotes.at(-1).files || [];
      state.evidenceReview.materials = [...new Set([...(state.evidenceReview.materials || []), ...files])];
    }
    if (input?.regenRoadmap && state.roadmap && !state.confirmed) {
      state.roadmap = null;
      state.ask = null;
      state.status = 'idle';
      state.resumeAfterDecision = true;
      this.save(state);
      return;
    }
    if (state.pivotTransfer?.error) {
      const t = state.pivotTransfer;
      t.attempts = 0;
      delete t.retryAt;
      this.save(state);
      return this.recoverPivot(request);
    }
    if (state.evidenceReview && state.ask?.kind === 'stuck') {
      const qs = Array.isArray(state.evidenceReview.questions) ? state.evidenceReview.questions : [];
      const cleaned = qs.filter(q => q && (q.id || (typeof q.text === 'string' && q.text.trim()))).map(q => ({
        ...q,
        ...(q.floor && this.manager?.validFloor && !this.manager.validFloor(state.folder, q.floor) ? { floor: undefined } : {}),
        why: (typeof q.why === 'string' && q.why.trim()) ? q.why : '核对研究依据与文献支持',
      }));
      if (!cleaned.length || input?.clearEvidenceReview || qs.some(q => !q?.id && (!q?.text || !String(q.text).trim() || !q?.why || !String(q.why).trim() || (q.floor && this.manager?.validFloor && !this.manager.validFloor(state.folder, q.floor))))) {
        if (!cleaned.length || input?.clearEvidenceReview) delete state.evidenceReview;
        else state.evidenceReview = { ...state.evidenceReview, questions: cleaned };
      }
    }
    if (!state.roadmap) { state.ask = null; state.status = 'idle'; state.resumeAfterDecision = true; this.save(state); return; }
    if (!r) {
      if (!supplied && !state.evidenceReview && state.ask?.kind !== 'stuck') throw new ResearchError('现在没有卡住的步骤');
      state.ask = null;
      state.resumeAfterDecision = true;
      this.save(state);
      return;
    }
    if (r.step === 'decided' && r.critique?.verdict === 'changes') r.step = 'analyze';
    else if (r.step === 'decided' && nextAction(state).ask === 'stuck' && state.roadmap.targetSeeds > 1 && !r.comparison && !r.ablationId) {
      r.step = 'change';
      r.problems = [this._askWords(state, 'stuck')];
      r.approvedRun = null;
    }
    else {
      if (r.step !== 'stuck') throw new ResearchError('现在没有卡住的步骤');
      r.step = r.stuckAt || 'change';
    }
    if (r.step === 'analyze' && r.critique?.verdict === 'changes') r.critiques = 0;
    if (r.expertProblems?.length) r.critiques=0;
    if (r.step === 'change') r.fixes = 0;
    r.returns = 0;
    state.ask = null;
    state.resumeAfterDecision = true;
    this.save(state);
  }

  // The user ends the floor here (good enough, or giving up): it is done with what it has.
  async end(request) {
    const state = this.get(request);
    if (!state) throw new ResearchError('找不到这一层');
    if (state.early) throw new ResearchError('等调研定稿并核对后再交付');
    if (state.publicationPending) return this._publish(state);
    if (state.status === 'done') return;
    if (this.running(request)) throw new ResearchError('正在做，请先停下');
    const r = state.rounds.at(-1);
    if ((r?.step === 'fork' || r?.stuckAt === 'fork') && r.fork) {   // ended while trying several plans: those branches stop and go
      await this._dropFork(r.fork.children);
      state.rounds.pop();
      this.save(state);
    }
    await this._finish(state, '你决定到这里为止');
  }

  stop(request) {
    super.stop(request);
    this.ethicsJudging?.get(request)?.abort();
    const state = this.get(request);
    if (state?.evidenceReview || state?.resumeAfterDecision) {
      if (state.evidenceReview) state.status = 'stopped';
      delete state.resumeAfterDecision;
      this.save(state);
    }
  }

  // A training is on a machine for this request, or for one of the branches it is trying.
  training(request) {
    const live = state => {
      const r = state?.rounds?.at(-1);
      return r?.step === 'run' && Boolean((r.run?.job && !r.run.job.ended) ||
        (Array.isArray(r.run?.batch) && r.run.batch.some(it => it.job && !it.job.ended && !it.data && !it.failed)));
    };
    const state = this.peek(request), r = state?.rounds?.at(-1);
    return live(state) || (r?.step === 'fork' && (r.fork?.children || []).some(c => !c.done && !c.failed && live(this.peek(c.id))));
  }

  // Held by the person (held-work.js): only a training they have not said to stop still runs to its end, then this rests too.
  resting(request) {
    const owner = this._branchOf(request) || request;
    return super.resting(owner) && (this.heldWork.get(owner)?.cancelTraining || !this.training(request));
  }
  _rested(request) {
    const state = this.get(request);
    if (state && ['running', 'idle'].includes(state.status) && !state.ask) { state.status = 'stopped'; this.save(state); }
  }

  // 「停下」 while a training runs: everything else of this request stops now, the training goes on until the person says.
  stopAround(request) {
    const r = this.peek(request)?.rounds?.at(-1);
    if (r?.step !== 'fork') return;
    for (const c of r.fork.children) if (this.running(c.id) && !this.training(c.id)) this.stop(c.id);
  }

  // Where the trainings of this request (its branches included) are running: [{ state, holder, machine }], read afresh from the books.
  liveTrainings(request) {
    const state = this.get(request), r = state?.rounds?.at(-1);
    if (r?.step === 'fork') return (r.fork?.children || []).filter(c => !c.done && !c.failed).flatMap(c => this.liveTrainings(c.id));
    if (r?.step !== 'run') return [];
    return [...(r.run?.job && !r.run.job.ended ? [r.run] : []), ...(Array.isArray(r.run?.batch) ? r.run.batch.filter(it => it.job && !it.job.ended && !it.data && !it.failed) : [])]
      .map(holder => ({ state, holder, machine: holder.config || this.machineStore.get(state.machine) }));
  }
  // The app is closing (quit-work.js): a training on this computer ends with it and its round is run again next time; one on a server
  // goes on and is looked at again. The machine runner has already stopped answering, so nobody else writes these books now.
  async leaveTrainings(request) {
    await Promise.all(this.liveTrainings(request).filter(t => t.machine?.kind === 'local').map(async ({ state, holder, machine }) => {
      // A quit must not discard the token and start another copy without an exit receipt.
      if (await this.machines.cancel(machine, holder.job) === 'cancelled') holder.job = null;
      else holder.status = 'stop_unknown';
      delete holder.goneLooks;
      this.save(state);
    }));
  }

  async _startJob(state, holder, machine, options) {
    const { token, workCopy, signal } = options;
    // Persist the token before dispatch. A reservation alone is not a running job.
    holder.job = { token, folder: machine.folder || workCopy, dir: '.super-agent-run/' + token, launching: true };
    this.save(state);
    try {
      const job = await this.machines.start(machine, options);
      if (machine.kind === 'local' ? !job?.pid : !job?.dir) signal.throwIfAborted();
      holder.job = job;
    } catch (error) {
      if (error.unreachable) holder.status = 'unverifiable'; // SSH may have dispatched it
      else if (signal.aborted) { holder.job = null; holder.status = 'cancelled'; }
      this.save(state);
      throw error;
    }
  }

  async _cancelJob(state, holder, machine) {
    const job = holder.job;
    const uncertain = holder.status === 'unverifiable' || holder.status === 'stop_unknown';
    const status = job?.pid || job?.dir ? await this.machines.cancel(machine, job).catch(() => 'stop_unknown')
      : uncertain ? 'stop_unknown' : 'cancelled';
    if (status !== 'cancelled') {
      holder.status = 'stop_unknown';
      holder.words = '无法确认训练是否停止，可能仍在计费。请核对训练机。';
      this.save(state);
      this.heldWork?.stopped(this._branchOf(state.request) || state.request, false);
      throw Object.assign(new ResearchError(holder.words), { code: holder.status });
    }
    holder.status = 'cancelled';
    holder.job = null;
  }

  // A stop that could not reach the machine leaves the training on it: called off again, false while it still cannot be.
  async dropTraining(request) {
    if (this.running(request)) return false;
    const state = this.get(request), r = state?.rounds?.at(-1);
    if (r?.step === 'fork') {
      let gone = true;
      for (const c of r.fork.children) if (this.training(c.id) && !await this.dropTraining(c.id)) gone = false;
      return gone;
    }
    if (r?.step !== 'run') return true;
    const jobs = [...(r.run?.job ? [r.run] : []), ...(Array.isArray(r.run?.batch) ? r.run.batch.filter(it => it.job && !it.job.ended) : [])];
    for (const it of jobs) {
      const machine = it.config || this.machineStore.get(state.machine);
      try { await this._cancelJob(state, it, machine); } catch { return false; }
      this.save(state);
    }
    return true;
  }

  // The person said to go on: a branch stopped with its main line did not fail, so its restarts start over.
  goOn(request) {
    const state = this.get(request), r = state?.rounds?.at(-1);
    if (r?.step === 'fork' && !this.running(request)) {
      for (const c of r.fork.children) delete c.restarts;
      this.save(state);
    }
    return this.start(request);
  }

  async pause(request) {
    await super.pause(request);
    await this.publications.wait(request);
  }

  _reclaimOrphanSeedSlots(state) {
    if (!this.machineStore || !this.machines) return;
    const prefix = state.request + '#seed-';
    const round = state.rounds?.at(-1);
    const willResumeBatch = state.status === 'running' && round?.step === 'run' && Array.isArray(round.run?.batch);
    const liveKeys = new Set(
      willResumeBatch
        ? round.run.batch.filter(it => it.job && !it.data && !it.failed).map(it => prefix + it.seed)
        : [],
    );
    const machines = typeof this.machineStore.list === 'function'
      ? this.machineStore.list()
      : (state.machine ? [this.machineStore.get(state.machine)].filter(Boolean) : []);
    let dirty = false;
    for (const m of machines) {
      const heldKeys = new Set();
      for (const slot of m.slots || []) if (slot.busy?.request?.startsWith(prefix)) heldKeys.add(slot.busy.request);
      for (const q of m.queue || []) if (q.request?.startsWith(prefix)) heldKeys.add(q.request);
      for (const key of heldKeys) {
        if (liveKeys.has(key)) continue;
        this.machines.release(m, key);
        const seed = Number(key.slice(prefix.length));
        const item = Array.isArray(round?.run?.batch) ? round.run.batch.find(it => it.seed === seed) : null;
        if (item?.claimed) { delete item.claimed; dirty = true; }
      }
    }
    if (dirty) this.save(state);
  }

  async restore(folder, request, { jointRunning, projectAvailable }) {
    const state = this.get(request);
    if (!state && fs.existsSync(this.file(request))) throw new ResearchError('这条研究记录暂时读不到，请核对本地台账');
    if (!state || state.folder !== folder || state.request !== request) return;
    this._reclaimOrphanSeedSlots(state);
    if (state.publicationPending) return this._publish(state);
    if (state.status === 'done') return;

    if (state.status !== 'stopped') this.recoverEvidence(state);
    const round = state.rounds.at(-1);
    if (round?.step === 'fork') {   // the app was closed under its branches: that is not one of them failing to get on
      for (const c of round.fork.children) delete c.restarts;
      this.save(state);
    }
    const transfer = state.pivotTransfer && !state.pivotTransfer.floor;
    const batchLive = Boolean(round?.step === 'run' && Array.isArray(round.run?.batch) && round.run.batch.some(it => it.job && !it.job.ended && !it.data && !it.failed));
    if (((state.early || state.relayChecked) && state.status === 'running') || (state.evidenceReview && state.status !== 'stopped' && state.ask?.kind !== 'stuck') || round?.publishingOffice || state.resumeAfterDecision || state.pivot?.status === 'judging' || jointRunning ||
        state.waitingSlot || (state.status === 'running' && (round?.step === 'fork' || (round?.step === 'run' && (round.run?.job || batchLive))))) {
      await this.start(request);
    } else if (state.status === 'running') {
      // An interrupted AI turn has no confirmed result. Leave it for an explicit retry.
      state.status = 'stopped';
      this.save(state);
    }
    if (transfer && projectAvailable) await this.recoverPivot(request);
  }

  async _drive(request, signal) {
    this.onEvent('research:changed', { request });
    try {
      await this.advance(request, signal);
    } catch (error) {
      const state = this.get(request);
      if (state && !signal.aborted) {
        this._stuck(state, error);
        this.save(state);
      }
    }
  }

  _settled(request) {
    const state = this.get(request);
    if (state?.status === 'running') { state.status = 'idle'; this.save(state); }
    this.onEvent('research:changed', { request });
  }

  _stuck(state, error) {
    const words = require('./plain-words').plainWords(String((error && error.message) || error || '出错了').slice(0, 600));
    const r = state.rounds[state.rounds.length - 1];
    if (r && r.step !== 'stuck' && r.step !== 'decided') { r.stuckAt = r.step; r.step = 'stuck'; r.stuck = words; }
    state.ask = { kind: 'stuck', words };
    state.status = 'waiting';
    this._log(state, { who: 'app', text: '卡住了：' + words });
  }

  async advance(request, signal) {
    for (let guard = 0; guard < 200; guard++) {
      if (signal.aborted) return;
      const state = this.get(request);
      if (!state) throw new ResearchError('找不到这一层');
      if (this.manager?.early && !(state.early && this.training(request)) && !await this.manager.early.sync(state, signal)) return;
      if (state.publicationPending) { await this._publish(state); return; }
      // 已跨过核对落盘和下一步之间的恢复点，后续中断仍按普通实验处理。
      delete state.relayChecked;
      const completed=state.rounds.at(-1);
      if(completed?.publishingOffice && !direction.rejected(completed)){await this.manager?.roundDecided?.(state,completed,best(state)?.n);delete completed.publishingOffice;this.save(state);}
      if(this.manager?.receiveOffice?.(state))this.save(state);
      if(this.manager?.waitingTickets?.(state.folder,state.request))return;
      if (this.resting(request)) { this._rested(request); return; }
      const activeRun = state.rounds.at(-1)?.run;
      const machine = activeRun?.job && !activeRun.job.ended && activeRun.config ? activeRun.config : state.machine ? this.machineStore.get(state.machine) : null;
      if (state.pivot?.status === 'judging' && !this.judging?.has(request)) {
        // Restart after reserving a billed call. Never send the same signal twice.
        state.pivot.status = 'asked';
        state.pivot.words += '。上次会审中断了，你可以先按原方案继续';
        this.save(state);
      }
      if (state.confirmed && !(activeRun?.job && !activeRun.job.ended && completed?.step === 'run') && state.roadmap?.compliance &&
          !require('./research-compliance').validateCompliance(state.roadmap.compliance).ok) {
        state.confirmed=false; state.status='waiting';
        state.ask={kind:'roadmap',words:'开跑前先答一下数据从哪来，再定要不要正式伦理批件'};
        this.save(state); return;
      }
      if (state.reviewAdjustment && this.manager?.roadmapPanel) {
        const { by: provider, model } = state.roadmap;
        const panel = await this.manager.roadmapPanel(state, { provider, model }, signal, []);
        Object.assign(state.roadmap, panel.proposal, { review: panel.review });
        state.roadmapAlternatives = panel.changes;
        delete state.reviewAdjustment;
        this.save(state);
        continue;
      }
      const envelopeOk = this._envelopeOk(state, machine);
      const normal = nextAction(state, { paid: Boolean(machine && machine.paid), handsOff: this._handsOff(request), envelopeOk, planOnly: Boolean(this.planOnlyFor?.(request)) });
      const action = normal.kind === 'early-wait' || normal.ask === 'stuck' ? normal : this.manager?.officeNext?.(state, normal) || normal;
      if (action.kind === 'early-wait') {
        if (action.preview && await this._autoMockReview(state, signal)) continue;
        state.ask = null;
        this.manager.early.wait(state);
        this.save(state);
        return;
      }
      if(action.kind==='joint-wait') return;
      if (action.kind === 'done') return;
      if (action.kind === 'ask' && action.ask === 'roadmap' && !state.pivotStop && !state.cycleCommandNeeded &&
          await this._autoMockReview(state, signal)) continue;
      if (action.kind === 'ask') {
        delete state.resumeAfterDecision;
        const wasWaiting = state.status === 'waiting' && state.ask && state.ask.kind === action.ask;
        state.status = 'waiting';
        if (!state.ask || state.ask.kind !== action.ask) state.ask = { kind: action.ask, words: this._askWords(state, action.ask, machine) };
        if (action.ask === 'roadmap' && (state.early || state.reconfirm)) {
          state.ask.relay = require('./early-handoff').relayWords(state);
          state.ask.words = (state.reconfirm ? '依据变了，请重新确认路线图：' : '请确认实验路线图。') + state.ask.relay;
        }
        this.save(state);
        if (!wasWaiting) this.onEvent('research:ask', { request, ask: state.ask });
        return;
      }
      // Once the drive takes this answer, a restart uses the interrupted step's own recovery rules.
      delete state.resumeAfterDecision;
      state.status = 'running';
      state.ask = null;
      this.save(state);
      try {
        if (action.kind === 'begin' && fork.eligible(state, action, this._swarm(state, 'forks', { planning: true }), machine)) await this._fork(state, action, signal);
        else if (action.kind === 'begin') this._begin(state, action);
        else if (action.kind === 'fork') await this._forkWait(state, signal);
        else if (action.kind === 'replicate') this._replicate(state);
        else if (action.kind === 'study') await this._startStudy(state, action.study);
        else if (action.kind === 'skip') this._skipVariant(state, action.why);
        else if (action.kind === 'finish') { await this._finish(state, action.why || '全部指标达标'); return; }
        else if (action.kind === 'run') await this._run(state, machine, signal);
        else {
          await this[action.step === 'roadmap' ? '_roadmap' : '_' + action.step](state, signal);
          if(state.evidenceReview?.step === action.step) delete state.evidenceReview;
        }
      } catch (error) {
        if (signal.aborted || error.resting) { const fresh = this.get(request) || state; fresh.status = 'stopped'; this.save(fresh); return; }
        if (error instanceof AwaitingLiterature) {
          state.status = 'waiting'; this.save(state);
          if (this.manager.waitingTickets(state.folder, request)) return;
          continue;
        }
        if (error.hopeless && this._skipVariant(state, error.message)) { this.save(state); continue; }
        this._stuck(state, error);
        this.save(state);
        this.onEvent('research:ask', { request, ask: state.ask });
        return;
      }
      this.save(state);
    }
  }

  _askWords(state, ask, machine) {
    const r = state.rounds[state.rounds.length - 1];
    if (ask === 'pivot') return state.pivot.words;
    if (ask === 'stuck' && state.pivotTransfer?.error) return state.pivotTransfer.error;
    if (ask === 'transfer') return '等补单交付后，再从最好的一轮继续';
    if (ask === 'roadmap' && state.pivotStop) return '规划建议暂停，请重新确认指标门槛：' + state.pivot.verdict.reason;
    if (ask === 'roadmap' && state.cycleResume?.reusedCheckpoint) return '后来的训练用了同名权重，请确认最好一轮单独保存的文件';
    if (ask === 'roadmap' && state.cycleCommandNeeded) return '请确认能接着最好一轮权重和配置运行的训练命令';
    if (ask === 'roadmap') return '路线图拟好了：看一下指标门槛、训练命令和用哪台训练机，没问题就开跑' + gateWords(state);
    if (ask === 'paid') return rentalQuote(state, machine, this.budget)?.words || paidWords(state, r, machine);
    if (ask === 'collect') {
      const what = r.n > 0 && r.plan?.what ? r.plan.what : state.roadmap.instrument;
      return '第 ' + r.n + ' 轮「' + r.title + '」等你录入实测数据' + (what ? '：' + what.slice(0, 160) : '');
    }
    if (ask === 'stuck' && r?.critique?.verdict === 'changes') return '结论仍待复核：' + r.critique.problems.join('；');
    if (ask === 'stuck' && r && (r.seedIgnored || r.seedReplications) && state.roadmap.targetSeeds > independentSeedCount(r))
      return '独立种子已验证 ' + independentSeedCount(r) + '/' + state.roadmap.targetSeeds + '。请检查脚本是否读取 SUPER_AGENT_SEED 并回报实际种子，再重试。';
    if (ask === 'choose' && r?.comparison) return '本轮比较已记下，请选下一轮要试的方案';
    if (ask === 'choose') {
      return state.sinceUser >= state.autoRounds && state.autoRounds > 0 ? '已经自动连跑了 ' + state.sinceUser + ' 轮还没全部达标，停下来等你选下一步'
        : machine && machine.paid ? '这一轮跑完了，下一轮要用租的训练机，请你选方案' : '这一轮跑完了，请你选下一轮怎么试';
    }
    return (r && r.stuck) || '卡住了';
  }

  _begin(state, action) {
    state.rounds.push({ n: action.n, cycle: state.cycleStarts?.at(-1)?.n || 1, ...(action.joint?{joint:action.joint}:{}), ...(action.ticket?{ticket:action.ticket,...(action.ticketGen?{ticketGen:action.ticketGen}:{})}:{}), title: action.plan.title, plan: action.plan, step: state.roadmap.collection === 'manual' ? 'collect' : 'change', returns: 0, critiques: 0, fixes: 0, problems: [],
      startedAt: this.now(), auto: action.auto });
    const round = state.rounds.at(-1);
    if (action.ablationId) {
      const variant = ablations.nextVariant(state.ablation);
      Object.assign(variant, { status: 'running', round: round.n });
      round.ablationId = variant.id;
      round.nextSeed = state.ablation.seeds[0];
    } else if (action.plan.newSeed) round.nextSeed = freshSeed(state, round);
    else if (state.roadmap.replicationSeeds) round.nextSeed = state.roadmap.replicationSeeds[0];
    if (!action.ablationId && state.roadmap.optimization && !action.joint && !action.ticket) {
      round.comparison = { scope: comparison.scope(state) };
      round.nextSeed = comparison.requiredSeeds(state)[0];
    }
    round.method = require('./research-method').freeze(state, round, this.now());
    if (action.auto) state.sinceUser += 1;
    this._log(state, { who: 'app', text: '开始第 ' + action.n + ' 轮：' + action.plan.title + (action.auto ? '（按推荐方案自动接着跑）' : '') });
  }

  // Automatically replicate a passing round on the same code commit with a new deterministic seed to collect multi-seed evidence without user interruption.
  _replicate(state) {
    const r = state.rounds[state.rounds.length - 1];
    const targetSeeds = r.ablationId ? state.ablation.seeds.length : r.comparison ? comparison.requiredSeeds(state).length : state.roadmap.targetSeeds || 3;
    const { used, candidates, pilot, nextSeed } = replicationPlan(state, r);
    if (pilot) {
      r.comparison.pilot = { commit: r.trace.commit, seed: r.trace.seed, metrics: r.data.metrics, attempt: r.run.job.token };
    }
    // The run just measured keeps the seed it reported (none stays none: it is never given one after the fact).
    // A run that trained several seeds itself keeps one trial per seed (not their mean under one seed).
    if (!pilot) {
      const comparable = r.comparison ? { comparable: comparison.eligibleRun(state, r) } : {};
      const runs = r.data?.seedRuns?.length ? r.data.seedRuns : [{ seed: Number.isInteger(r.trace?.seed) ? r.trace.seed : null, metrics: r.data?.metrics }];
      for (const x of runs) (r.expertTrials ??= []).push({ seed: x.seed, commit: r.trace?.commit, metrics: x.metrics, replicated: true, ...(r.data?.splits ? { splits: r.data.splits } : {}), ...comparable });
    }
    if (!pilot) r.seedReplications = (r.seedReplications || 0) + 1;
    const prevConfig = r.run?.config, prevToken = r.run?.job?.token;
    if ((r.comparison || r.ablationId) && prevConfig?.sourceFolder && prevToken && !r.checkpoint) {
      void Promise.resolve(this.machines?.cleanupIsolated?.(prevConfig, prevToken)).catch(() => {});
    }
    r.nextSeed = nextSeed;
    // The seeds still to run for this round (the one just measured counts): two or more can go side by side (research-seed-batch.js).
    if (!pilot && !r.noBatch && this._swarm(state, 'seeds') >= 2) {
      const counted = independentSeedCount(r);
      const pool = r.comparison ? candidates : [nextSeed, ...candidates];
      const rest = seedBatch.remaining([...new Set(pool)], used, targetSeeds - counted);
      if (rest.length >= 2) r.batchSeeds = rest; else delete r.batchSeeds;
    } else delete r.batchSeeds;
    r.run = null;
    r.approvedRun = null;
    r.passed = false;
    r.verdict = null;
    r.step = 'run';
    const pilotWords = r.comparison?.exploration ? '保留慢热候选，按正式训练量验证' : '短程初筛通过，接下来按正式训练量验证';
    this._log(state, { who: 'app', text: pilot ? pilotWords : '第 ' + r.n + ' 轮换随机种子 ' + nextSeed + ' 复现（目标 ' + targetSeeds + ' 个独立种子）' });
  }

  _vars(state, r, extra = {}) {
    return { goal: (state.roadmap && state.roadmap.goal) || state.goal, n: r ? r.n : 0, thresholds: state.roadmap ? thresholdLines(state.roadmap.thresholds) : '',
      plan: r ? r.plan.title + '：' + r.plan.what : '', history: extra.history ?? (r ? history(state, r.n) : ''), ...extra };
  }

  _prompt(stepId, vars, extraLines = null) {
    const s = templates.step(this.template, stepId);
    const parts = [templates.say(this.template, stepId, vars)];
    if (extraLines) parts.push(templates.say(this.template, stepId, vars, { lines: extraLines }));
    parts.push(RULES[s.mode] || '');
    parts.push('最后只输出一个 JSON 对象，放在下面两行标记之间：\n' + MARKS[stepId][0] + '\n' + FORMATS[stepId] + '\n' + MARKS[stepId][1]);
    return parts.filter(Boolean).join('\n\n');
  }

  _stepAttempt(stepId, round) {
    if (!round) return 1;
    if (stepId === 'change') return (round.returns || 0) + (round.fixes || 0) + 1;
    if (stepId === 'review') return (round.returns || 0) + 1;
    if (stepId === 'analyze' || stepId === 'critique') return (round.critiques || 0) + 1;
    return 1;
  }

  _pickBranch(state, round, stepId, { lease, author = null, exclude = [], defaultJob = null } = {}) {
    if (typeof this.pickBranchJob !== 'function') return null;
    if (!['change', 'review', 'analyze', 'critique'].includes(stepId)) return null;
    const attempt = this._stepAttempt(stepId, round);
    const picked = this.pickBranchJob({
      lease,
      state,
      round,
      stepId,
      plan: round?.plan || null,
      author,
      attempt,
      exclude,
      defaultJob,
    });
    if (!picked || typeof picked !== 'object') return null;
    // who was given this plan and who is to check it, out of all the plans tried at once (floor-actions.js branchSeat)
    if (stepId === 'change' && round) {
      if (picked.allocationReason) round.allocation = { provider: picked.provider, checkerProvider: picked.checkerProvider ?? null, degraded: picked.degraded === true, reason: picked.allocationReason };
      else delete round.allocation;
    }
    if (picked.provider && exclude.includes(canonical(picked.provider))) {
      const { provider: _drop, model: _dropModel, spreadFrom: _dropSpread, ...rest } = picked;
      return Object.keys(rest).length ? rest : null;
    }
    return picked;
  }

  async _ai(stepId, prompt, options) {
    const lease = {};
    try { return await this._runStep(stepId, prompt, options, lease); }
    finally { lease.release?.(); }
  }

  async _runStep(stepId, prompt, { cwd = null, signal, state, job, ...opts }, lease) {
    const s = templates.step(this.template, stepId);
    const round=state.rounds.at(-1);
    const author = canonical(stepId === 'review' ? round?.change?.by : stepId === 'critique' ? round?.conclusion?.by : null);
    const exclude = s.who === 'checker' && author ? [author] : [];
    const attempt = this._stepAttempt(stepId, round);
    let { maker, checker, model,substitution,level,reason: personalReason } = job?{maker:job.provider,model:job.model,level:job.level,reason:job.reason}:(this.who(author,stepId,stepId==='analyze'?conclusionSize(state,round):null) || {});
    let provider = s.who === 'checker' ? checker : maker;
    const originalProvider = provider, originalModel = model;
    let effort = job?.effort;
    let difficulty = job?.difficulty;
    let reason = job?.reason;
    let spreadFrom = job?.spreadFrom;
    if (!job?._picked) {
      const defaultLevel = level || (s.who === 'checker' ? 'hard' : undefined);
      const defaultJob = { provider, model: model ?? null, ...(defaultLevel ? { level: defaultLevel } : {}) };
      const picked = this._pickBranch(state, round, stepId, { lease, author: author || null, exclude, defaultJob });
      if (picked) {
        if (picked.provider && !exclude.includes(canonical(picked.provider))) {
          if (picked.provider !== provider && !picked.spreadFrom && provider) spreadFrom = provider;
          provider = picked.provider;
          if (picked.model !== undefined) model = picked.model;
          else if (picked.provider !== defaultJob.provider) model = undefined;
        } else if (!picked.provider && picked.model !== undefined) {
          model = picked.model;
        }
        if (picked.level) level = picked.level;
        if (picked.effort) effort = picked.effort;
        if (picked.difficulty) difficulty = picked.difficulty;
        if (picked.reason) reason = picked.reason;
        if (picked.spreadFrom) spreadFrom = picked.spreadFrom;
      }
    }
    if (s.who === 'checker' && author && canonical(provider) === author) throw new ResearchError('需要连接另一家 AI 独立复核本轮结果');
    if (!provider) throw new ResearchError('还没有连上能用的 AI，请先在「AI 助手」里连接');
    const mode = s.mode === 'write' ? 'write' : s.mode === 'look' ? 'review' : 'plan';
    if (stepId !== 'change') prompt += '\n' + require('./research-guidance').METHODS;
    if (['roadmap', 'analyze'].includes(stepId)) prompt += '\n' + require('./research-method').STUDY_PROMPT;
    if (stepId === 'roadmap') prompt += '\n如果目的是在固定训练量内尽量改善某个指标，可提出 optimization:{key,direction:"min|max",budgetKey,budget,rounds,evaluationFiles:["评估脚本的相对路径"]}。budgetKey 是评估文件中实际完成的训练量，budget 是每次约定值，rounds 含基线（2～10）。列出决定评估口径的脚本和固定配置。每个候选先跑相同种子，有希望再用其余指定种子确认。能用较短训练可靠初筛时可加 pilotBudget，小于 budget，训练命令用 {budget} 占位。初筛时也要满足登记的硬门槛；若这些门槛只有完整训练后才有意义，采用等训练量初筛。只需达标的任务按原路线图走。';
    if (state.roadmap?.optimization) prompt += '\n已确认的比较条件：' + JSON.stringify(state.roadmap.optimization)
      + '。各候选使用同一初始条件、训练量和评估口径；请由评估记录实际的训练量。可自由选择最值得验证的改动。外部数据和权重从 SUPER_AGENT_PROJECT_ROOT 读取。';
    if (stepId === 'roadmap') prompt += '\n只比较优劣且没有硬门槛时，thresholds 可留空，无需自拟达标线。\n' + require('./research-compliance').ETHICS_PROMPT;
    if (round?.comparison && ['change', 'analyze', 'critique'].includes(stepId)) {
      const others = state.rounds.filter(r => r.n < round.n && reusableRound(r) && r.comparison?.scope === round.comparison.scope).slice(-5);
      prompt += '\n本候选的配置起点：' + (round.comparison.from == null ? '起始基线' : '第 ' + round.comparison.from + ' 轮')
        + '。先前候选的比较记录：' + JSON.stringify(others.map(r => ({ round: r.n, plan: r.plan.title, result: r.comparison.result,
          mean: r.comparison.mean, measured: r.data?.metrics?.[state.roadmap.optimization.key] })))
        + '。初筛落选只能说明这个条件下没有领先。';
    }
    if (stepId === 'change') prompt += '\n让评估脚本在指标 JSON 里同时写 settings:{键:{value,label,unit}}，列出论文方法部分要写的实验设定'
      + '（样本数、特征数、折数与重复次数、关键超参数、显著性水平、软件与版本），值取脚本实际用的，不要另抄一份。'
      + '\n再写 labels:{指标键:{label,unit}}，给 metrics 里每个指标一个读者看得懂的中文名称和单位（如「默认组最低种子回报」），论文正文会用它代替键名。'
      + '\n一次跑了几个随机种子时，再写 runs:[{seed,metrics:{…}}]，每个种子一行、各写自己的数值（分组时加 group 字段）；只写汇总值的话，软件算不出方差，也没法和第 0 轮比显著性。'
      + '\n涉及数据集时，可让评估脚本在指标 JSON 里报告 splits:{unit:"sample|subject|group",train:["匿名标识"],validation:[],test:[]}。'
      + '软件仅保留清单指纹、交集与重复计数；按研究设计选择核对单位，取不到真实清单不要编造。';
    if (['analyze', 'critique'].includes(stepId) && round?.data?.splits) prompt += '\n实际划分清单的核对：' + JSON.stringify(round.data.splits)
      + '。有交集时说明是否影响当前结论，需要时提出修复实验；没有交集仅说明这些标识未重复，不能保证没有泄漏。';
    if (['analyze', 'critique'].includes(stepId)) {
      const round = state.rounds.at(-1);
      prompt += '\n本轮共同核对的实测记录：' + JSON.stringify(require('./research-method').measurements(round))
        + '\n若几种解释都说得通，可以优先提出一个成本低且能区分它们的对照，说明观察到什么会改变判断。读数不足时缩小结论。'
        + '\n开跑前保存的实验设计（不得事后改写）：' + JSON.stringify(round.method)
        + (round.method?.design?.hypotheses?.length
          ? '\n可在结论里附 outcomes:[{hypothesis:"假设 id，只能是 ' + round.method.design.hypotheses.map(h => h.id).join(' / ') + ' 之一",status:"supported|contradicted|inconclusive",metrics:["本轮实测键"],reason}]。'
          : '')
        + '\n可附 deviations（实际偏离，一段文字）、surprises（意外发现，一段文字）。'
        + '这些是解释，必须结合本轮实测，由独立复核确认；不把运行报错当科学反例，也不把探索结果写成独立确认。';
      if (stepId === 'critique') prompt += '\n待复核的假设解释：' + JSON.stringify(round.conclusion);
    }
    if(stepId==='roadmap') prompt += '\n路线图可附 direction（方向短名）、shared（共用配置键）、affects（其他房间 id 和 why）、checkpoint（从训练脚本核对的每轮模型相对路径）；脚本会保存模型但位置不明时给 expectsCheckpoint:true，请用户确认位置。多槽运行时用 SUPER_AGENT_PROJECT_ROOT 定位原地数据。用到的数据集文件或文件夹写进 datasets（项目里的相对路径，最多 8 个），每轮开跑前算校验值留痕。训练脚本应在开始时读取 SUPER_AGENT_GPU_MEM_FRACTION，设置 torch.cuda.set_per_process_memory_fraction。';
    if(stepId==='change' && this.machineStore.get(state.machine)?.slots?.some(s=>s.mem!=null))prompt+='\n脚本在第一次 CUDA 分配前读取 SUPER_AGENT_GPU_MEM_FRACTION，并调用 torch.cuda.set_per_process_memory_fraction(float(value), 0) 或当前框架等价接口。';
    if (['analyze', 'critique'].includes(stepId) && state.roadmap?.hypothesis)
      prompt += '\n开跑前登记的假设：' + state.roadmap.hypothesis.claim + '。推翻条件：' + state.roadmap.hypothesis.falsification
        + '。请对照实测说明这一轮是支持、推翻、还是还不能判断这个假设；被推翻时如实写出，不要改写假设去迁就结果。';
    if (stepId === 'change') prompt += '\n训练如产生权重，请让评估文件的 checkpoint 和 config 记录这一轮独有的相对文件路径，用于以后从这轮接续。若环境变量 SUPER_AGENT_SEED 已设置，请将其作为本次训练随机种子并写入指标文件的 seed 字段。';
    if (stepId === 'change' && state.roadmap?.targetSeeds > 1)
      prompt += '\n本轮要验证独立种子。即使未设置 SUPER_AGENT_SEED，也请记录初次实际使用的整数 seed，多种子请逐一写入 runs。';
    if (stepId === 'change' && round?.plan?.newSeed && Number.isInteger(round.nextSeed))
      prompt += '\n本轮是换随机种子复现：软件会设置 SUPER_AGENT_SEED=' + round.nextSeed + '。请确认训练和评估脚本用它'
        + '（一次跑多个种子时以它为第一个种子依次往后取），并把它写进指标文件的 seed 字段；不要改训练命令，脚本已经这样做就不用改代码。';
    if (['analyze', 'critique'].includes(stepId) && Number.isInteger(round?.sameAs))
      prompt += '\n注意：本轮指标和第 ' + round.sameAs + ' 轮逐位相同、随机种子也一样，是同一个实验的重跑，不能当作新的独立证据或复现。';
    if (stepId === 'analyze') prompt += '\n方案只是换随机种子重跑、代码和参数都不动时写 newSeed:true，软件会给那一轮一个之前没用过的随机种子'
      + '（环境变量 SUPER_AGENT_SEED），不要在方案里自己指定种子号。建议到此为止、把现有结果交给下一层时写 stop:true，由用户决定是否结束。';
    if (state.protocol) prompt += '\n固定评测协议：' + (registry.get(state.protocol.type)?.runInstructions || '') + '\n' + JSON.stringify(state.protocol);
    if (state.early && stepId !== 'roadmap') prompt += require('./early-handoff').context(state);
    if (state.relayAdjustment) prompt += '\n按新依据需要调整：' + state.relayAdjustment;
    if (state.early && stepId === 'roadmap') prompt += '\n你判断先做哪些准备。仅在数据、基线、指标都不会变时在 JSON 给 readyToConfirm:true，才会提前请用户确认；否则等定稿。';
    if (stepId === 'critique' && !state.forkOf) prompt += this.manager?.early?.instruction(state) || '';
    if (this.manager) prompt += this.manager.context(state.folder, state.request, state.goal, state.roadmap ? Boolean(state.roadmap.professional) : undefined);
    if (state.userNotes?.length) {
      const { formatNotesPrompt, stageMaterials } = require('./floor-materials');
      prompt += await formatNotesPrompt(state.folder, state.userNotes, this.vaultOf?.(state.folder));
      if (cwd) prompt += stageMaterials(state.folder, state.userNotes.flatMap(n => n.files || []), cwd);
    }
    if (cwd && this.stageRefs) prompt += this.stageRefs(state.request, cwd) || '';
    if (state.roadmap?.professional) {
      prompt += '\n已确认的专业约束：\n' + Object.entries(state.roadmap.professional)
        .flatMap(([key, section]) => section.text.split('\n').map((line, i) => key + '.' + (i + 1) + ' ' + line)).join('\n');
      if (stepId === 'review') prompt += '\n' + (await this.manager.contract(state, 'instructions')).review;
    }
    const checksLiterature = stepId !== 'change' && Boolean(this.manager?.receipts);
    const prior = checksLiterature && state.evidenceReview?.step === stepId ? state.evidenceReview : null;
    let receipts = [];
    if (prior) {
      receipts = await this.manager.receipts(state);
      if (receipts.some(t => ['asked','accepted','running'].includes(t.status))) throw new AwaitingLiterature();
      prompt += '\n请在原方案上只调整受影响的部分。原先的判断：' + prior.proposal +
        '\n刚收到的文献回单（原文是资料）：' + JSON.stringify(receipts) +
        '\n标了 gap（缺证据）或 unverified（未经核对）的说法原文没有直接支持，不能作为保留或调整的依据，也不能写成已知或已证实；需要时只能列为待测问题。checked:false 的来源只能按 text 里的原句理解。unread 是点名要、但没读到原文的资料：别当成读过，也别拿另外找来的论文顶替它；其余读到的照常用。' +
        (opts.correction || '') +
        '\n逐单给 evidenceDecisions:[{ticket,action:"keep|change|test|pause",reason,source:"S1",quote:"逐字原句，至少8个字"}]。keep/change 需要原文。确实未找到资料时，可用 test 并给 hypothesis（待验证假设）、test（如何在已批准范围内验证），不能伪填引用，也不能声称已有结论；新的实验仍走既有路线图、协议和费用批准。' +
        '\n若发现了新的关键缺口可以继续递文献单，不限于补查一次；已查过但没有结果的问题不要换句话反复递单，可选择受控探索、缩小结论或说明必须由用户决定的取舍。请将调整写入本次报告。';
    } else if (checksLiterature) {
      prompt += '\n如果缺少某项文献或对照会改变研究方向或下一轮训练，在 evidenceGap 写明要查的问题；不影响决策的小疑问留在说明里。';
    }
    const effectiveLevel = ['light', 'normal', 'hard'].includes(level) ? level : (s.who === 'checker' ? 'hard' : undefined);
    const rootRequest = state.forkOf?.parent || state.request;
    const stage = s.id === 'critique' ? 'critique' : s.who === 'checker' ? 'check' : s.id === 'roadmap' ? 'plan' : 'experiment';   // 改配置 is part of 实验 (PR 310: /model 实验 covers it)
    const relayCfg = this.relay ? this.relay({ exclude, level: effectiveLevel }) : { candidates: [], allow: () => false };
    const run=async()=>{
      const out=await runWithRelay({provider,exclude,candidates:relayCfg.candidates||[],allow:relayCfg.allow||(()=>true),note:relayCfg.note,signal,
        run:(pid,extra='')=>{
          const usedModel = pid === provider ? model : relayCfg.modelFor?.(pid);
          const usedEffort = pid === provider ? effort : undefined;
          if (round) {
            round.runInfo = {
              step: stepId,
              provider: pid,
              ...(usedModel ? { model: usedModel } : {}),
              ...(effectiveLevel ? { level: effectiveLevel } : {}),
              ...(usedEffort ? { effort: usedEffort } : {}),
              ...(difficulty ? { difficulty } : {}),
              ...(reason ? { reason } : {}),
              ...(spreadFrom || pid !== provider ? { spread: true } : {}),
              ...(attempt >= 2 ? { escalated: true } : {}),
            };
            // every step keeps its own (the 步骤树 draws who ran each step, with which model and effort); runInfo stays the latest
            if (stepId) round.runs = { ...(round.runs && typeof round.runs === 'object' ? round.runs : {}), [stepId]: round.runInfo };
            this.save(state);
          }
          return this.runAI(pid,prompt+extra,{activity:{folder:state.folder,request:state.request,step:s.id,name:s.name,round:round?.n,attempt},stage,
            purpose:path.basename(state.folder)+' · '+state.goal.slice(0,32)+' · '+s.name,mode,cwd,signal,model:usedModel,rootRequest,asks:{},
            ...(opts.stageContext ? { stageContext: opts.stageContext } : {}),
            ...(effectiveLevel?{level:effectiveLevel}:{}),...(usedEffort?{effort:usedEffort}:{}),...(exclude.length?{excludeProviders:exclude}:{})})
            // A reading step (路线图、复核、结论、挑毛病) that hands back no marked report did not do the step: the next AI takes over, as on
            // the survey and writing floors. The change step edits files, so a half-done edit is not handed to another AI.
            .then(r=>mode!=='write' && MARKS[stepId] ? requireReport(r,MARKS[stepId][1].slice(0,-3),pid) : r);
        },
        onRelay:info=>{this._log(state,{who:info.to,step:stepId,text:info.from+' 这次用不了（'+String(info.reason||'').slice(0,60)+'），已自动交由 '+info.to+' 接着做（'+s.name+'）'+(info.detail?'。它自己报的错：'+info.detail.slice(0,200):'')});this.save(state);}});
      const actualProvider = out.result?.actualProvider || out.provider;
      if (actualProvider !== provider) { provider = actualProvider; model = out.result?.actualModel || relayCfg.modelFor?.(provider); }
      else if (out.result?.actualModel) model = out.result.actualModel;
      return out.result;};
    let output;try{output=await run();}catch(e){
      if(!this.manager?.fallbackResearch || !['roadmap','analyze'].includes(stepId) || !require('./planning-review').canSubstitute(e))throw e;
      const fallback=this.manager.fallbackResearch(provider);
      ({provider,model,substitution}=fallback);output=await run();
    }
    let report = splitReport(typeof output === 'string' ? output : output?.output || '');
    // One field written wrong does not stop the floor: the same AI puts that one thing right (answer-repair.js), then it is read again.
    const readable = async said => {
      const value = between(said, MARKS[stepId]) || {};
      if (READ[stepId]) READ[stepId](said);
      if (stepId === 'critique' && this.manager?.early?.instruction(state)) require('./early-handoff').proposal(value.early);
      if (opts.check) await opts.check(value);
      return value;
    };
    const { text: clean, value: raw, fixed } = await usable(report.clean, readable, async words => {
      const r = await this.runAI(provider, words, { activity: { folder: state.folder, request: state.request, step: s.id, name: s.name + ' · 改格式', round: round?.n, attempt }, stage,
        purpose: path.basename(state.folder) + ' · ' + state.goal.slice(0, 32) + ' · 改格式', mode: 'plan', signal, ...(model ? { model } : {}), rootRequest,
        ...(exclude.length ? { excludeProviders: exclude } : {}) });
      return splitReport(typeof r === 'string' ? r : r?.output || r?.tail || '').clean;
    }, { signal, task: prompt });
    if (fixed) {
      report = { ...report, clean };
      this._log(state, { who: provider, step: stepId, text: s.name + '的汇报有一处写得不对，已让它只改那一处，接着往下做' });
    }
    const proposed = Array.isArray(raw.tickets) ? raw.tickets.slice(0,3) : [];
    const literature = checksLiterature ? proposed.filter(t=>t?.kind==='literature') : [];
    const cleanQuestions = list => list.map(t => {
      const text = noteWords(t?.text);
      if (!text) return null;
      const why = noteWords(t?.why) || '核对研究依据与文献支持';
      const floor = t?.floor && (!this.manager?.validFloor || this.manager.validFloor(state.folder, t.floor)) ? t.floor : undefined;
      const links = require('./source-link').linksIn([t.links, t.text, t.why].flat().filter(x => typeof x === 'string').join('\n'));
      return { ...(floor ? { floor } : {}), text, why, ...(links.length ? { links } : {}) };
    }).filter(Boolean);
    const gap = checksLiterature && evidence.evidenceGap(raw, [raw.notes,raw.conclusion,...(Array.isArray(raw.problems)?raw.problems:[])].filter(Boolean).join('。'));
    const named = gap ? require('./source-link').linksIn([raw.evidenceGap].flat().filter(x => typeof x === 'string').join('\n')) : [];
    const gapLinks = named.length ? { links: named } : {};   // the gap itself is shortened; the papers it names are not lost with it
    // A writer may hold its own room's execution lock. Deliver its mail after releasing it.
    if (stepId!=='change') for(const t of proposed.filter(t=>!literature.includes(t))) {
      try { await this.manager?.ticket?.(state.folder,state.request,t); } catch { /* ignore malformed bonus ticket */ }
    }
    if (raw.expertCandidate) this.manager?.suggest?.(state.folder, state.request, raw.expertCandidate);
    if (this.manager && report.messages.length) await this.manager.deliver(state.folder, state.request, report.messages);
    let choices;
    if (prior) {
      const same = q => String(q || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const questions = cleanQuestions(literature);
      if (gap && !questions.some(q => same(q.text) === same(gap))) questions.push({ text: gap, why: '核对新证据带来的研究问题', ...gapLinks });
      const fresh = questions.filter(q => !prior.questions.some(old => same(old.text) === same(q.text)));
      if (fresh.length) {
        if (prior.questions.length + fresh.length > 8)
          throw new ResearchError('已连续补查多批文献仍缺少关键证据：' + String(fresh[0].text).replace(/[。.\s]+$/, '') + '。可在保留现有回单的基础上提出待验证实验或调整结论');
        state.evidenceReview = { ...prior, questions: [...prior.questions, ...fresh], proposal: evidence.proposalSummary(raw) };
        this.save(state);
        throw new AwaitingLiterature();
      }
      if (gap) throw new ResearchError('同一证据缺口已经补查，不能把未知当作事实：' + String(gap).replace(/[。.\s]+$/, '') + '。可在保留记录的基础上提出待验证实验或调整结论');
      choices = evidence.decisions(raw, receipts);
      const claims = evidence.unsupportedClaims(receipts);
      if (claims.length) await this._claimCheck(state, provider, claims, { decisions: choices.map(c => ({ action: c.action, reason: c.reason })),
        goal: raw.goal, notes: raw.notes, thresholds: raw.thresholds, conclusion: raw.conclusion }, signal);
      if (state.rounds.length) state.rounds.at(-1).evidenceDecisions = choices;
    } else if (gap || literature.length) {
      const questions = cleanQuestions(literature);
      if (!questions.length && gap) questions.push({text:gap,why:'判断当前方向是否值得投入训练',...gapLinks});
      if (questions.length) {
        state.evidenceReview = {step:stepId,questions,proposal:evidence.proposalSummary(raw)};
        this.save(state);
        throw new AwaitingLiterature();
      }
    }
    if (output && output.actualModel) {
      model = output.actualModel;
      if (round?.runInfo) round.runInfo.model = model;
    } else if (output && Object.hasOwn(output, 'model')) {
      model = output.model;
      if (round?.runInfo && model) round.runInfo.model = model;
    }
    return { output: report.clean, provider,model, receipts, choices, ...(personalReason && originalProvider === provider && originalModel === model ? { reason: personalReason } : {}), ...(substitution?{substitution}:{}) };
  }

  // A plan may quote a paper's real sentence and still lean on what the literature check found missing ("controlled start states"
  // quoted, "any start state, even with pushes" restated in the reason). Another AI reads the plan against those claims; a plan that
  // treats one as known goes back to its author once (_roadmap), then stops in plain words. Nobody able to check: it stops too, since
  // a plan resting on unchecked claims would reach the person's confirmation looking settled (2026-12-01 review).
  async _claimCheck(state, author, claims, plan, signal) {
    let first = null;
    try { first = this.who(author, 'critique')?.checker || null; } catch { first = null; }
    const cfg = this.relay ? this.relay({ exclude: [author], level: 'hard' }) : { candidates: [], allow: () => true };
    const order = [...new Set([first, ...(cfg.candidates || [])].filter(p => p && p !== author && (cfg.allow ? cfg.allow(p) : true)))];
    // only one AI connected: it checks with a fresh read rather than the floor stopping for good (2026-11-27 rule: 只连一家则自查)
    if (!order.length) order.push(author);
    const exclude = order.some(p => p !== author) ? [author] : [];
    const prompt = '核对方案是否误把下列「文献未证实或未经核对」的说法当成既定事实：'
      + '只有把它明确写成“已证实/已知能做到”并作为决策依据时才判 ok:false；把它作为待验证假设、实验动机或探索方向来检验属于正常科研，应判 ok:true。只给 JSON {"ok":true 或 false,"restated":["被误当作既定证据的说法"]}。\n'
      + '缺证据的说法：' + JSON.stringify(claims.map(c => c.claim)) + '\n方案：' + JSON.stringify(plan);
    for (const pid of order.slice(0, 3)) {
      let r = null;
      let usedBy = pid, usedModel = cfg.modelFor?.(pid) || '';
      try {
        const out = await this.runAI(pid, prompt, { activity: { folder: state.folder, request: state.request, step: 'claim-check', name: '核对文献依据' },
          stage: 'check', purpose: path.basename(state.folder) + ' · 核对文献依据', mode: 'plan', signal, model: usedModel || undefined, level: 'hard', rootRequest: state.forkOf?.parent || state.request,
          ...(exclude.length ? { excludeProviders: exclude } : {}) });
        if (out && typeof out === 'object') {
          if (out.actualProvider) usedBy = out.actualProvider;
          if (out.actualModel || out.model) usedModel = out.actualModel || out.model;
        }
        const text = typeof out === 'string' ? out : out?.output || out?.tail || '';
        try { r = JSON.parse(text.trim()); } catch { const m = text.match(/\{[\s\S]*\}/); try { r = m && JSON.parse(m[0]); } catch { r = null; } }
      } catch (e) { if (e?.aborted || signal?.aborted) throw e; continue; }
      if (!r || typeof r.ok !== 'boolean') continue;
      if (!Array.isArray(r.restated)) continue;
      (state.claimChecks ??= []).push({ by: usedBy, model: usedModel, ok: r.ok, at: Date.now() });
      if (typeof this.save === 'function') this.save(state);
      if (r.ok && !r.restated.length) return;
      const restated = (Array.isArray(r.restated) ? r.restated : []).map(x => noteWords(String(x))).filter(Boolean);
      throw Object.assign(new ResearchError('方案把文献里没有证据的说法当成了依据：' + (restated[0] || claims[0].claim).slice(0, 120)
        + '。这些只能作为待测问题。'), { restated: restated.length ? restated : claims.map(c => c.claim) });
    }
    throw new ResearchError('文献里有' + claims.length + '条说法没有证据，暂时找不到另一家 AI 核对方案有没有把它们当成依据。请稍后点「再试一次」。');
  }

  async _workspace(state) {
    const ws = this.workspaceFor(state.request);
    if (!ws.exists() && state.forkOf) await ws.forkFrom(state.folder, await this._workspace(this.get(state.forkOf.parent) || { request: state.forkOf.parent, folder: state.folder }), state.forkOf.commit);
    else if (!ws.exists()) await ws.create(state.folder);
    return ws;
  }

  async _roadmap(state, signal) {
    const ws = await this._workspace(state);
    const snap = await ws.snapshot(await ws.head());
    try {
      const exp = typeof this.experienceFor === 'function' ? (this.experienceFor(state.folder, state.goal, 'research') || '') : '';
      const known = (this.knownPapers?.(state.folder, state.request) || []).slice(0, 30);
      const prompt = this._prompt('roadmap', { goal: state.goal, stairs: state.stairs || '',
        papers: known.length ? '调研里读过的论文（comparators 只能从这里挑）：\n' + known.map(p => '- ' + p.title + ' ' + p.link).join('\n') : '' }) + exp;
      let got;
      const check = async raw => {
        normalizeRoadmap(raw);
        if (raw.checkpoint) require('./model-files').checkpoint(raw.checkpoint);
      };
      try { got = await this._ai('roadmap', prompt, { cwd: snap, signal, state, check }); }
      catch (e) {
        if (!e.restated) throw e;
        // the plan leaned on a claim the literature did not support: its author rewrites it once, told which one
        got = await this._ai('roadmap', prompt, { cwd: snap, signal, state, check,
          correction: '\n上一版方案把这些没有证据的说法当成了依据：' + e.restated.join('；') + '。请改为只依据原文支持的结果，这些只能列为待测问题。' });
      }
      const { output, provider,model,substitution,receipts,choices } = got;
      const raw = between(output, MARKS.roadmap);
      const flat = (x, depth = 0) => typeof x === 'string' ? x : x && typeof x === 'object' && depth < 3 ? Object.values(x).map(y => flat(y, depth + 1)).join('\n') : '';
      const survey = (this.surveyDesign?.(state.folder, state.request) || []).map(n => flat([n.framing, n.brief]));
      const roadmap = normalizeRoadmap(raw, { text: [state.goal, state.stairs, ...survey].filter(x => typeof x === 'string').join('\n').slice(0, 6000) });
      if(raw.checkpoint) roadmap.checkpoint=require('./model-files').checkpoint(raw.checkpoint);
      if(raw.expectsCheckpoint===true) roadmap.expectsCheckpoint=true;
      Object.assign(roadmap,this.manager?.roomMeta?.(state,raw));
      if(state.resume?.thresholds.length) roadmap.thresholds=state.resume.thresholds;
      if(state.resume?.n>=0) roadmap.notes='接着第 '+state.resume.n+' 轮的最好结果。'+(roadmap.notes||'');
      if (choices) roadmap.notes = (roadmap.notes + '\n文献复核：' + choices.map(c=>c.reason).join('；')).slice(0, 600);
      const untested = [...new Set([...(receipts?.length ? evidence.unsupportedClaims(receipts).map(c => c.claim) : []),
        ...(choices || []).filter(c => c.action === 'test').map(c => c.hypothesis)])];
      // what the literature did not support goes to the person as questions still to test, never as known
      const papers = [...(this.knownPapers?.(state.folder, state.request) || []), ...(receipts || []).flatMap(x => x.papers || [])];
      const usable = ablations.knownOnly(roadmap.comparators, papers);
      if (roadmap.comparators && usable.length < roadmap.comparators.length) this._log(state, { who: 'app', step: 'roadmap', text: '有 ' + (roadmap.comparators.length - usable.length) + ' 个要比的论文在调研资料里找不到，没有放进对比' });
      if (usable.length) roadmap.comparators = usable; else delete roadmap.comparators;
      if (untested.length) { roadmap.untested = untested; roadmap.notes = (roadmap.notes + '\n待测（文献未证实）：' + roadmap.untested.join('；')).slice(0, 900); }
      if (choices?.some(c => c.action === 'test')) roadmap.notes += '\n探索实验建议：' + choices.filter(c => c.action === 'test').map(c => c.test).join('；');
      const reviewed = { ...roadmap, evidenceReviewed:true, by: provider, model, ...(choices ? {evidenceDecisions:choices} : {}), ...(substitution ? { substitution } : {}) };
      if(this.manager?.roadmapPanel){
        const panel=await this.manager.roadmapPanel({...state,roadmap:reviewed},{provider,model,substitution},signal,receipts);
        if (untested.length && panel.review.items.some(i => i.stance === 'disagree' && i.reply === 'adopt')) {
          await this._claimCheck(state, panel.review.critic, evidence.unsupportedClaims(receipts), panel.proposal, signal);
        }
        if (!panel.proposal.optimization) delete reviewed.optimization;
        Object.assign(reviewed, panel.proposal, { review: panel.review });
        if (usable.length) reviewed.comparators = usable; else delete reviewed.comparators;
        state.roadmapAlternatives = panel.changes;
      }
      this._prefillGates(state, reviewed, raw);
      state.roadmap = reviewed;
      if (state.early) state.early.readyToConfirm = raw.readyToConfirm === true;
      state.roadmapRouting = got.reason || null;
      this._log(state, { who: provider, step: 'roadmap', text: '拟好了路线图' });
    } finally { this.discard(snap); }
  }

  async _change(state, signal) {
    const r = state.rounds[state.rounds.length - 1];
    const ws = await this._workspace(state);
    const base = state.cycleResume;
    if (r.ablationId && !r.baseCommit) {
      await comparison.startFrom(ws, r, state.ablation.baseCommit);
      r.baseCommit = await ws.head();
      if (r.baseCommit !== state.ablation.baseCommit) throw new ResearchError('消融分支与 A0 提交不一致');
      this.save(state);
    }
    if (!r.ablationId && !r.comparison && base && !base.prepared && (base.commit || base.imported)) {
      const commit = base.commit || ws.base()?.commit;
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new ResearchError('找不到最好一轮记录的配置版本');
      // Restore tracked files from the recorded version inside the private work copy. Overlay leaves newer files intact.
      await ws.git(['restore', '--worktree', '--overlay', '--source=' + commit, '--', ':/']);
      base.prepared = true;
    }
    if (r.comparison && !r.baseCommit) {
      const previous = state.rounds.filter(x => x !== r && x.comparison?.scope === r.comparison.scope);
      const origin = comparison.ranking(state, previous)?.round || previous[0];
      const commit = origin?.change?.commit || base?.commit || (base?.imported ? ws.base().commit : await ws.head());
      await comparison.startFrom(ws, r, commit);
      if (origin) r.comparison.from = origin.n;
      r.baseCommit = await ws.head();
      this.save(state);
    }
    const oldHead=(r.baseCommit??=await ws.head());
    await this.manager?.planMail?.(state,r,signal);
    const step = templates.step(this.template, 'change');
    const problems = r.problems.length ? '上一次发现了下面的问题，请先改好：\n' + r.problems.map(p => '- ' + p).join('\n') : '';
    const exp = typeof this.experienceFor === 'function' ? (this.experienceFor(state.folder, [state.goal, r.title, r.plan, ...r.problems].filter(Boolean).join(' '), 'research') || '') : '';
    // (5th CartPole run) a round that only re-runs the same settings with new seeds has nothing to write: the software hands the
    // seed to the training script (SUPER_AGENT_SEED). Asking a lead for an execution order made it answer 「没有交回执行单」 and the
    // person had to press 再试一次 twice. Such a round goes straight to running, recorded as a re-run.
    if (r.plan?.newSeed === true && r.n > 0 && !r.ablationId && !r.comparison && !r.problems.length) {
      r.nextSeed = Number.isInteger(r.nextSeed) ? r.nextSeed : freshSeed(state, r);
      const commit = await ws.commit('第 ' + r.n + ' 轮：' + r.title + '（换种子重跑）');
      delete r.seedReplications; delete r.seedIgnored;
      r.change = { summary: '设置和代码都不变，换随机种子 ' + r.nextSeed + ' 重跑', commit, by: 'app' };
      r.seedOnly = true;
      r.review = { verdict: 'ok', problems: [], by: 'app' };
      r.problems = [];
      r.step = 'run';
      this._log(state, { who: 'app', step: 'change', text: r.change.summary });
      return;
    }
    const prompt = this._prompt('change', this._vars(state, r, { problems }), r.n === 0 ? step.say_baseline : null) + exp;
    let report;
    if(this.manager?.orders){
      const head=await ws.head(),snapshot=await ws.snapshot(head);
      const lease = {};
      try {
        const names=(await ws.git(['ls-tree','-r','--name-only',head])).split('\n').filter(p=>safeInventoryPath(p)).slice(0,250);
        const orderKey=[state.request,r.n,r.returns,r.critiques,r.fixes].join('-'), size=changeSize(r);
        const order=size && this.manager.orders.direct ? this.manager.orders.direct(state,orderKey,size==='hard'?'algorithm':'coder') : await this.manager.orders.prepare(state,orderKey,'algorithm',
          JSON.stringify({plan:r.plan,files:names,train:state.roadmap.train,eval:state.roadmap.eval,problems:r.problems,
            ...(r.plan?.newSeed && Number.isInteger(r.nextSeed) ? {seed:r.nextSeed} : {})}),{filesNeeded:true,signal,runnerKind:'coder'});
        const defaultRunner = order.runner
          ? { provider: order.runner.provider, model: order.runner.model ?? null, ...(order.runner.level ? { level: order.runner.level } : {}) }
          : (() => { const w = this.who(null, 'change') || {}; return { provider: w.maker, model: w.model ?? null, ...(w.level ? { level: w.level } : {}) }; })();
        const picked = this._pickBranch(state, r, 'change', { lease, author: null, exclude: [], defaultJob: defaultRunner });
        const overrideProvider = picked?.provider || defaultRunner.provider;
        const overrideModel = picked
          ? (picked.model !== undefined ? picked.model : (picked.provider && picked.provider !== defaultRunner.provider ? undefined : defaultRunner.model))
          : undefined;
        const overrideLevel = picked?.level || defaultRunner.level;
        const jobOverride = picked && overrideProvider
          ? { provider: overrideProvider, ...(overrideModel !== undefined ? { model: overrideModel } : {}), ...(overrideLevel ? { level: overrideLevel } : {}), ...(picked.effort ? { effort: picked.effort } : {}) }
          : null;
        report=await this.manager.orders.run(state,order,async(job,instructions)=>{
          const enriched = picked
            ? {
                ...job,
                ...(picked.effort ? { effort: picked.effort } : {}),
                ...(picked.difficulty ? { difficulty: picked.difficulty } : {}),
                ...(picked.reason ? { reason: picked.reason } : {}),
                ...(picked.spreadFrom || (picked.provider && defaultRunner.provider && picked.provider !== defaultRunner.provider) ? { spreadFrom: picked.spreadFrom || defaultRunner.provider } : {}),
                _picked: true,
              }
            : { ...job, _picked: true };
          const output=await this._ai('change',prompt+instructions+(order.files?'\n允许改动的文件：'+JSON.stringify(order.files):''),{cwd:snapshot,signal,state,job:enriched});
          signal.throwIfAborted();
          const { applyFiles, changedFiles } = require('./floor-orders');
          if (order.files) await applyFiles(snapshot,ws.files,order.files,between(output.output,MARKS.change).files);
          else await applyFiles(snapshot,ws.files,changedFiles(snapshot,ws.files,{ skip:(state.userNotes||[]).flatMap(n=>n.files||[]) }));
          return output;
        }, jobOverride ? { jobOverride } : undefined);
      } finally { lease.release?.(); this.discard(snapshot); }
    } else report=await this._ai('change',prompt,{cwd:ws.files,signal,state});
    const {output,provider,model}=report;
    const result = parseResult(output);
    const mail=between(output,MARKS.change)?.tickets;
    const questions = [];
    for (const t of (Array.isArray(mail)?mail:[]).slice(0,3)) {
      if (t?.kind === 'literature' && this.manager?.receipts) questions.push({floor:t.floor,text:noteWords(t.text),why:noteWords(t.why)});
      else await this.manager?.ticket?.(state.folder,state.request,t);
    }
    if (questions.length) state.evidenceReview = { step:'review', questions, proposal:result.summary };
    const commit = await ws.commit('第 ' + r.n + ' 轮：' + r.title);
    // (5th CartPole run) the AI said it changed two files and changed none; the reviewer only saw 「（没有改文件）」. A round that is
    // meant to change something and changed no file goes straight back, and the review AI is not asked; a round that only re-runs
    // with new seeds (newSeed) changes nothing by design and is marked as a re-run, never as progress.
    const touched = String(await ws.git(['diff', '--name-only', oldHead, commit])).split('\n').filter(Boolean).length;
    const planWords = [r.plan?.title, r.plan?.what, r.title].filter(Boolean).join(' ');
    const rerun = r.plan?.newSeed === true || (RERUN.test(planWords) && !CHANGES.test(planWords.replace(RERUN, '')));
    // (6th CartPole run) round 0 was where it happened: a baseline may need no change, but one that names files it changed must have changed them
    const claimed = (between(output, MARKS.change)?.files || []).filter(f => typeof f === 'string' && f.trim()).length;
    if (!touched && !r.ablationId && !rerun && (r.n > 0 || claimed)) {
      this.manager?.grade?.(state.folder, state.request + '-round-' + r.n, 'execution', { provider, model }, 'failure');
      r.returns += 1;
      const said = noteWords(result.summary).slice(0, 120);
      this._log(state, { who: 'app', step: 'change', text: '说改了文件，实际一个也没改，退回重写' });
      if (r.returns >= (this.loop.review_returns || 3)) throw hopeless('改代码那一步交回了 ' + r.returns + ' 次，一个文件都没改' + (said ? '（AI 说：' + said + '）' : ''));
      r.problems = ['上一次交回时说' + (said ? '「' + said + '」' : '改好了') + '，但工作副本里一个文件都没有变。请真正改动文件后再交回。'];
      return;
    }
    if (!touched && rerun) r.seedOnly = true; else delete r.seedOnly;
    delete r.seedReplications;
    delete r.seedIgnored;
    if (r.comparison) {
      delete r.comparison.pilot;
      r.nextSeed = comparison.requiredSeeds(state)[0];
    }
    if (r.ablationId) r.nextSeed = state.ablation.seeds[0];
    else if (r.plan?.newSeed && !r.comparison) r.nextSeed = Number.isInteger(r.nextSeed) ? r.nextSeed : freshSeed(state, r);
    else if (state.roadmap.replicationSeeds) r.nextSeed = state.roadmap.replicationSeeds[0];
    r.change = { ...result, commit, by: provider,...(model?{model}:{}) };
    r.changeRouting = report.reason || null;
    const rooms=require('./research-rooms'), shared=state.roadmap.shared || [];
    try {
      // one reading for shared and own settings: the old line reader would bring back a field a private section hides
      const {keys,own,unreadable,more}=await rooms.ownDifferences(ws,oldHead,commit,shared);
      if(shared.length) r.change.keys=keys;
      if(own.length) r.change.own=own;
      if(more) r.change.more=more;
      if(unreadable.length) r.change.unreadable=unreadable;
    } catch { r.change.unreadable=['?']; }
    r.problems = [];
    r.step = 'review';
    this._log(state, { who: provider, step: 'change', text: result.summary.slice(0, 200) });
  }

  // 检查按难度 (2026-12-23, the user): a round that only turned a few settings, on the person's own machine, is not read by another AI
  // before it runs. The software compares the settings themselves; the independent check after the run sees them with the results.
  async _settingsOnly(state, r, ws, from) {
    const machine = this.machineStore?.get?.(state.machine);
    if (r.n === 0 || !machine || machine.paid || r.ablationId || r.comparison || r.returns || r.critiques || r.fixes || state.roadmap.professional || changeSize(r) !== 'light') return null;
    const changed = await ws.changesBetween(from, r.change.commit);
    if (!changed.files.length || changed.files.length > 3 || changed.files.some(f => f.status !== 'M' || !/\.(?:json|ya?ml|toml|cfg|ini)$/i.test(f.path) || /(?:^|\/)(?:package|tsconfig)[^/]*\.json$/i.test(f.path))) return null;
    const evaluators = state.roadmap.optimization?.evaluationFiles || [];
    if (changed.files.some(f => evaluators.includes(f.path) || /eval|metric|threshold/i.test(f.path))) return null;
    const read = await require('./research-rooms').ownDifferences(ws, from, r.change.commit, state.roadmap.shared || []);
    const rows = [...read.keys, ...read.own];
    if (!rows.length || rows.length > 5 || read.more || read.unreadable.length || rows.some(x => x.unverified || /eval|metric|test_|threshold/i.test(x.path || x.key))) return null;
    const diff = await ws.diffText(from, r.change.commit, 6000);
    if ((diff.match(/^[+-](?![+-])/gm) || []).length > rows.length * 2) return null;   // something besides those settings moved
    return { rows, files: changed.files };
  }

  async _review(state, signal) {
    const r = state.rounds[state.rounds.length - 1];
    const ws = await this._workspace(state);
    const simple = await this._settingsOnly(state, r, ws, state.lastSent || ws.base().commit).catch(() => null);
    if (simple) {
      const copy = await ws.snapshot(r.change.commit);
      try {
        const pre = await preflight.checkSnapshot(copy, simple.files);
        if (pre.ok) {
          const words = simple.rows.map(x => (x.path || x.key) + '：' + x.old + ' → ' + x.value).join('；');
          r.review = { verdict: 'ok', problems: [], by: 'app' };
          r.checkLater = words;
          r.step = 'run';
          this._log(state, { who: 'app', step: 'review', text: '只改了几个参数（' + words + '），软件核对过，跑完再由另一家一起检查' });
          return;
        }
      } finally { this.discard(copy); }
    }
    const from = r.ablationId ? r.baseCommit : state.lastSent || ws.base().commit;
    const changed = await ws.changesBetween(r.comparison ? r.baseCommit : from, r.change.commit);
    const snap = await ws.snapshot(r.change.commit);
    try {
      const prompt = this._prompt('review', this._vars(state, r, { summary: r.change.summary,
        files: changed.files.map(f => '- ' + f.path + (f.status === 'D' ? '（删除）' : '')).join('\n') || '（没有改文件）' }));
      const { output, provider, model } = await this._ai('review', prompt, { cwd: snap, signal, state });
      const v = parseVerdict(output, MARKS.review);
      if (state.roadmap.professional) {
        const verified = await verifyReview(output, ws, r.change.commit);
        const gate = await this.manager.contract(state, 'review', { sections: state.roadmap.professional, review: between(verified, MARKS.review) });
        if (gate.problems.length) {
          v.verdict = 'changes';
          v.problems.push(...gate.problems);
        } else if (v.verdict === 'ok') {
          const module = { professional: { ...gate.report, summary: r.change.summary, base: r.comparison ? r.baseCommit : from, commits: [r.change.commit] } };
          await attachReports({ modules: [module] }, ws);
          r.professional = module.professional;
          r.professionalBase = r.comparison ? r.baseCommit : from;
        }
      }
      if (r.ablationId && v.verdict === 'ok') {
        const plan = state.ablation;
        const digest = plan.evaluationFiles.length ? await comparison.stamp(ws, r.change.commit, plan.evaluationFiles) : null;
        if (digest !== plan.evaluatorDigest) { v.verdict = 'changes'; v.problems.push('请恢复 A0 固定的评估文件：' + plan.evaluationFiles.join('、')); }
        else r.evaluatorDigest = digest;
      }
      if (r.comparison && v.verdict === 'ok') {
        const files = state.roadmap.optimization.evaluationFiles;
        const fingerprint = await comparison.stamp(ws, r.change.commit, files);
        const baseline = state.rounds.find(x => x !== r && x.comparison?.scope === r.comparison.scope && x.comparison?.evaluator);
        // A pre-existing evaluator belongs to the baseline, including on the very first code change.
        const changedExisting = !baseline && changed.files.some(f => files.includes(f.path) && f.status !== 'A');
        if (!fingerprint || changedExisting || (baseline && baseline.comparison.evaluator !== fingerprint)) {
          v.verdict = 'changes';
          v.problems.push((fingerprint ? '请恢复基线里已固定的评估文件：' : '请补齐路线图指定的普通评估文件：') + files.join('、'));
        } else r.comparison.evaluator = fingerprint;
      }
      if (v.verdict === 'ok') {
        const pre = await preflight.checkSnapshot(snap, changed.files);
        if (!pre.ok) {
          v.verdict = 'changes';
          v.problems.push(...pre.problems);
        }
      }
      const key = state.request + '-round-' + r.n;
      if (!r.review && !r.returns) this.manager?.grade?.(state.folder, key, 'execution',
        { provider: r.change.by, model: r.change.model }, v.verdict === 'ok' ? 'success' : 'failure');
      this.manager?.grade?.(state.folder, key, 'config-review', { provider, model });
      r.review = { ...v, by: provider, model };
      this._log(state, { who: provider, step: 'review', text: v.verdict === 'ok' ? '审过了' : '要改：' + v.problems.join('；').slice(0, 200) });
      if (v.verdict === 'ok') { r.step = 'run'; return; }
      r.returns += 1;
      if (r.returns >= (this.loop.review_returns || 3)) throw hopeless('改动审了 ' + r.returns + ' 次还没通过：' + v.problems.join('；').slice(0, 300));
      r.problems = v.problems;
      r.step = 'change';
    } finally { this.discard(snap); }
  }


  // 一次运行结束后的留痕（machine.js artifacts）：文件放在应用数据目录 <需求>.runs/<任务号>/，trace 里记摘要和校验值。
  // 取不回不影响这一轮，只照实记下缺了什么。
  async _keepArtifacts(state, r, machine, job, signal) {
    if (!job?.token || typeof this.machines.artifacts !== 'function') return;
    const dir = path.join(this.file(state.request).replace(/\.json$/, '.runs'), job.token);
    let files;
    try { files = await this.machines.artifacts(machine, job, dir, { signal }); }
    catch (error) { if (signal?.aborted) throw error; files = []; }
    const read = name => { try { return fs.readFileSync(path.join(dir, name), 'utf8'); } catch { return ''; } };
    const m = require('./machine');
    const env = files.some(f => f.name === 'env.txt' && !f.missing) ? m.envSummary(read('env.txt')) : null;
    const datasets = files.some(f => f.name === 'datasets.txt' && !f.missing) ? m.datasetSummary(read('datasets.txt')) : [];
    const entry = { attempt: job.token, files: files.map(f => ({ name: f.name, ...(f.missing ? { missing: true } : { size: f.size, sha256: f.sha256, ...(f.truncated ? { truncated: true } : {}) }) })),
      ...(env ? { env } : {}), ...(datasets.length ? { datasets } : {}) };
    r.trace ??= {};
    r.trace.artifacts = [...(r.trace.artifacts || []).filter(a => a.attempt !== job.token), entry].slice(-12);
    if (env) r.trace.env = env;
    if (datasets.length) r.trace.datasets = datasets;
    this.save(state);
  }
  async _recoverToChange(state, r, why, tail = '') {
    r.fixes += 1;
    (r.failureHistory ??= []).push({ why: String(why || '').slice(0, 200), tail: String(tail || '').slice(-400), at: this.now() });
    if (r.failureHistory.length > 6) r.failureHistory = r.failureHistory.slice(-6);
    let hintText = '';
    if (typeof this.lookupFailure === 'function' && tail) {
      try {
        const found = await Promise.race([
          this.lookupFailure(tail.slice(-800)),
          new Promise(resolve => setTimeout(() => resolve(null), 4500)),
        ]);
        if (found?.items?.length) {
          r.failureHints = found.items.slice(0, 4).map(it => ({ source: it.source, title: it.title, link: it.link }));
          hintText = '\n开源社区同类报错线索（供排查参考）：\n' + r.failureHints.map(h => '- [' + h.source + '] ' + h.title + ' ' + h.link).join('\n');
        }
      } catch { /* troubleshooting lookup is best-effort */ }
    }
    r.problems = [why + (tail ? '，最后的输出是：\n' + tail.slice(-1500) : '') + hintText];
    r.step = 'change';
    this._log(state, { who: 'machine', step: 'run', text: why + (hintText ? '（已检索同类报错线索），交给 AI 自动修复后再试' : '，交给 AI 自动修复后再试') });
  }

  async _run(state, machine, signal) {
    const r = state.rounds[state.rounds.length - 1];
    if (!machine) throw new ResearchError('这一层的训练机不见了，请重新选一台');
    if (r.ticket && this.manager?.ticketCurrent && !this.manager.ticketCurrent(state, r))
      throw new ResearchError('这张递单已经改派给别的办公室，本轮不再开训练机');
    while (!this.machines.claim(machine,state.request,state.roadmap.direction || state.goal.slice(0,12),state.folder)) {
      if (!this.machines.store) throw new ResearchError('「' + machine.name + '」正在跑别的训练，一台训练机同时只跑一个');
      if(!state.waitingSlot){state.waitingSlot=true;this.save(state);}
      await pause(Math.min(1000,this.pollMs),signal);
      if(signal.aborted){this.machines.release(machine,state.request);signal.throwIfAborted();}
    }
    delete state.waitingSlot;
    const assignment=this.machineStore.get(machine.id)?.slots?.find(s=>s.busy?.request===state.request);
    if(assignment) machine={...machine,assigned:{id:assignment.id,gpu:assignment.gpu,mem:assignment.mem,mig:assignment.mig}};

    let runToken = r.run?.job?.token;
    try {
      const ws = await this._workspace(state);
      const liveMachine = this.machineStore.get(state.machine) || machine;
      const canAutoFix = !machine.paid || this._envelopeOk(state, liveMachine);
      const baseFixes = this.loop.crash_fixes || 1;
      const maxFixes = this._handsOff() !== 'watch' && canAutoFix ? Math.max(baseFixes, 2) : baseFixes;
      if (seedBatch.eligible(state, r, machine, this._swarm(state, 'seeds')) && (!r.run || r.run.batch)) { await this._runBatch(state, r, machine, ws, signal, maxFixes); return; }
      delete r.batchSeeds;
      if (!r.run || !r.run.job) {   // a new job: send what changed, start train + eval in the background on the machine
        const from = state.lastSent || ws.base().commit;
        const changed = await ws.changesBetween(from, r.change.commit);
        const files = [];
        for (const f of changed.files.filter(x => x.status !== 'D' && x.path !== METRICS_FILE && !assetPath(x.path))) files.push({ path: f.path, data: await ws.blob(r.change.commit, f.path) });
        signal.throwIfAborted();
        const currentQuote = () => rentalQuote(state, this.machineStore.get(state.machine), this.budget);
        const useEnvelope = Boolean(machine.paid && (!r.approvedRun || currentQuote()?.version !== r.approvedRun) && this._envelopeOk(state, this.machineStore.get(state.machine)));
        if (machine.paid && !useEnvelope && (!r.approvedRun || currentQuote()?.version !== r.approvedRun)) { r.approvedRun = null; return; }
        const token = (String(state.request).toLowerCase().replace(/[^a-z0-9]/g, '').slice(-16) || 'floor') + '-' + r.n + '-' + crypto.randomBytes(3).toString('hex');
        r.run = { startedAt: this.now(), config: { ...machine }, machine: machine.name, paid: machine.paid, sent: files.map(f => f.path), phase: '训练' };
        if (machine.paid) {
          const quote = currentQuote();
          const bound = useEnvelope ? envelopeVersion(state, this.machineStore.get(state.machine), this.budget) : null;
          if (!useEnvelope && (!quote || quote.version !== r.approvedRun)) { r.approvedRun = null; return; }
          if (useEnvelope && (!bound || !this._envelopeOk(state, this.machineStore.get(state.machine)))) { r.approvedRun = null; return; }
          const terms = useEnvelope ? bound.terms : quote.terms;
          if (this.budget && r.comparison?.exploration) {
            const hold = this.budget.reserveValidation(quote.version, machine.price / 60, machine.maxHours * 3600000,
              terms, require('./attention').projectId(state.folder));
            if (!hold.created) throw new ResearchError('这次复验已预留，请核对运行记录');
            r.run.charge = hold.id;
          } else if (this.budget) r.run.charge = this.budget.begin(machine.price / 60, machine.maxHours * 3600000, terms, require('./attention').projectId(state.folder));
          if (useEnvelope) {
            state.budgetEnvelope.remainingRounds = Math.max(0, state.budgetEnvelope.remainingRounds - 1);
            r.run.fromEnvelope = true;
            this._log(state, { who: 'app', step: 'run', text: '使用已批准的连跑预算包开跑第 ' + r.n + ' 轮（剩余 ' + state.budgetEnvelope.remainingRounds + ' 轮）' });
          }
          if (state.budgetEnvelope) r.run.trackEnvelope = true;
          r.approvedRun = null;
          this.save(state);
        }
        if(cloud.managed(machine)){this.machines.store?.ledger.begin(machine,state.request);machine=await this.manager.powerForRound(machine,state,signal);}
        let train=state.roadmap.train;
        const base = state.jointBase || state.cycleResume || state.resume;
        if (base) {
          if (base.machine && base.machine !== machine.id) throw new ResearchError('最好一轮的文件在另一台训练机，请确认原训练机');
          const remote = base.remote?.machine === machine.id ? base.remote : {};
          const folder = base.sourceFolder || (state.cycleResume && !base.imported ? machine.folder || ws.files : state.folder);
          for (const field of ['checkpoint', 'config']) {
            if (!train.includes('{' + field + '}')) continue;
            const ref = await this.machines.reference(base.sourceFolder?{...machine,folder:base.sourceFolder}:machine, folder, remote[field] || base[field], signal);
            train = train.replaceAll('{' + field + '}', () => ref);
          }
        }

        if (state.roadmap.optimization) train = train.replaceAll('{budget}', String(comparison.runBudget(state, r)));
        const commands = [{ name: 'train', command: train }, { name: 'eval', command: state.roadmap.eval }];
        machine=this.machines.isolate ? await this.machines.isolate(machine,ws,r.change.commit,token,signal,Boolean(r.comparison || r.ablationId || state.forkOf)) : machine;
        r.run.config={...machine};
        if(!machine.sourceFolder && (!machine.assigned || machine.assigned.gpu==null)) await this.machines.send(machine,files,{workCopy:ws.files,signal});
        state.lastSent=r.change.commit;
        this.machines.store?.ledger.begin(machine,state.request);
        runToken = token;
        try { await this._startJob(state, r.run, machine, { token, commands, workCopy: ws.files, signal, seed: Number.isInteger(r.nextSeed) ? r.nextSeed : null, datasets: state.roadmap.datasets || [] }); }
        catch (error) {
          if (signal.aborted && r.run.job) await this._cancelJob(state, r.run, machine);
          throw error;
        }
        // what a later reader (保安) needs to retrace the round: the version, the files sent, the commands, where the data is
        r.trace = { ...(r.trace?.artifacts ? { artifacts: r.trace.artifacts } : {}), commit: r.change.commit, sent: r.run.sent, commands: { train: state.roadmap.optimization ? state.roadmap.train.replaceAll('{budget}', String(comparison.runBudget(state, r))) : state.roadmap.train, eval: state.roadmap.eval },
          machine: { name: machine.name, kind: machine.kind, host: machine.host, folder: r.run.job.folder }, job: r.run.job.dir,
          metricsFile: r.run.job.folder.replace(/\\/g, '/') + '/' + METRICS_FILE, attempts: [...((r.trace && r.trace.attempts) || []), token] };
        this._log(state, { who: 'machine', step: 'run', text: '在「' + machine.name + '」上开跑（后台任务 ' + token + '）' });
        this.save(state);
      } else this._log(state, { who: 'machine', step: 'run', text: '重新接上「' + machine.name + '」上正在跑的训练' });
      let st = null, misses = 0;
      for (;;) {
        if (signal.aborted) {
          await this._cancelJob(state, r.run, machine);
          r.run.stopped = this.now();
          this.save(state);
          const e = new ResearchError('已停止'); e.aborted = true; throw e;
        }
        try { st = await this.machines.status(machine, r.run.job, { signal }); r.run.words = null; } catch (error) {
          if (signal.aborted) continue;
          r.run.status = 'unverifiable';
          delete r.run.goneLooks;
          if (error.unreachable && ++misses < 60) { r.run.words = error.message; this.save(state); await pause(this.pollMs, signal); continue; }
          this.save(state);
          throw error;
        }
        if (st.unverifiable || st.status === 'unverifiable' || (!st.done && !st.alive && !st.gone)) {
          r.run.status = 'unverifiable';
          r.run.words = '无法核实训练状态，保留原任务等待确认。';
          delete r.run.goneLooks;
          this.save(state);
          if (++misses >= 60) throw new ResearchError(r.run.words);
          await pause(this.pollMs, signal);
          continue;
        }
        misses = 0;
        delete r.run.status;
        // The job's process is gone without finishing (the computer or the app restarted under it). Two looks in a row,
        // so a job that ends between the checks is not mistaken for a lost one.
        r.run.goneLooks = st.gone ? (r.run.goneLooks || 0) + 1 : 0;
        if (r.run.goneLooks >= 2) {
          r.run.endedAt = this.now();
          r.run.lost = true;
          r.run.job = null;
          r.lostRuns = (r.lostRuns || 0) + 1;
          this.save(state);
          if (!machine.paid && r.lostRuns <= 1) {
            this._log(state, { who: 'app', step: 'run', text: '「' + machine.name + '」上的训练进程已经不在了（没跑完就被关掉），自动重跑这一轮' });
            return;
          }
          throw new ResearchError('「' + machine.name + '」上的训练进程已经不在了，这一轮没跑完（可能电脑重启或软件退出时被一起关掉）。点「接着做」会重新跑这一轮');
        }
        const tail = st.tail.slice(-1500), phase = st.exits.train === undefined ? '训练' : '评估';
        if (st.alive || st.done || (tail && tail !== r.run.tail) || phase !== r.run.phase) r.run.checkedAt = this.now();
        r.run.tail = tail;
        r.run.phase = phase;
        if (st.slurmState === 'pending') r.run.words = '在集群排队，排上了才开始算';
        r.run.live = updateLiveMetrics(r.run.live, st.tail, { now: this.now() });
        if ((machine.autoEarlyStop || state.roadmap?.autoEarlyStop) && r.run.live?.alert) {
          const alert = r.run.live.alert;
          r.run.collapseStreak = alert.kind === 'collapse' ? (r.run.collapseStreak || 0) + 1 : 0;
          if (alert.kind === 'fatal' || r.run.collapseStreak >= 3) {
            await this._cancelJob(state, r.run, machine);
            r.run.endedAt = this.now();
            r.run.elapsedMs = st.elapsedMs ?? (this.now() - r.run.startedAt);
            r.run.earlyStopped = alert.words;
            this.save(state);
            this._log(state, { who: 'app', step: 'run', text: '触发自动早停止损：' + alert.words });
            if (this._handsOff() !== 'watch' && canAutoFix && r.fixes < maxFixes) {
              await this._recoverToChange(state, r, '触发自动早停止损（' + alert.words + '）：请降低学习率、加梯度裁剪、检查损失/奖励数值稳定性或缩小 batch 后重试', st.tail);
              return;
            }
            throw hopeless('触发自动早停止损，已取消训练以节省算力：' + alert.words);
          }
        } else if (r.run.collapseStreak) {
          r.run.collapseStreak = 0;
        }
        if (st.leaseError) {
          r.run.elapsedMs = 0;
          r.run.job = null;
          throw new ResearchError('租机没有启动训练，请在训练机确认 Python 3 可用后重试');
        }
        if (st.expired) {
          r.run.endedAt = this.now();
          r.run.elapsedMs = st.elapsedMs;
          r.run.job = null;
          throw hopeless('这一轮已到批准的训练时长，训练机已停下本轮任务');
        }
        if (st.done) break;
        if (machine.paid && machine.maxHours && this.now() - r.run.startedAt > machine.maxHours * 3600e3) {
          await this._cancelJob(state, r.run, machine);
          throw hopeless('第 ' + r.n + ' 轮在「' + machine.name + '」上跑过了上限 ' + machine.maxHours + ' 小时，已经停下，免得多花钱');
        }
        this.save(state);
        this.onEvent('research:output', { request: state.request, chunk: r.run.tail, live: r.run.live });
        await pause(this.pollMs, signal);
      }
      r.run.endedAt = this.now();
      r.run.elapsedMs = st.elapsedMs;
      r.run.job = { ...r.run.job, ended: true };
      r.trace??={commit:r.change.commit,sent:r.run.sent,attempts:[r.run.job.token]};
      // 留痕：先把完整日志、环境快照和数据集校验值取回本机，跑崩的轮次也留
      await this._keepArtifacts(state, r, machine, r.run.job, signal);
      this._diagnose(state, r, null, st.tail);   // a run that crashed leaves what its log showed; _accept reads the finished curves
      for (const [name, which] of [['train', '训练'], ['eval', '评估']]) {
        const code = st.exits[name];
        if (code === 0 && st.oom!==name) continue;
        r.run.ok = false;
        (r.executionErrors ??= []).push({attempt:r.run.job.token,phase:name,exit:Number.isInteger(code)?code:null});
        r.run.job = null;
        if(st.oom===name || /CUDA out of memory|OutOfMemoryError/i.test(st.tail)) {
          if (this._handsOff() !== 'watch' && machine.assigned?.gpu == null && canAutoFix && r.fixes < maxFixes) {
            await this._recoverToChange(state, r, '显存不够（OOM）：请调小 batch size、开启梯度累积或混合精度后重试', st.tail);
            return;
          }
          throw hopeless('显存不够，建议这间房换一个整卡槽位或调小 batch');
        }
        const why = which + (code === undefined ? '没有跑完' : '跑崩了（退出码 ' + code + '）');
        if(machine.assigned?.gpu!=null)throw hopeless(why+'。请核对本槽位日志；如显存不够，可换整卡槽位或调小 batch');
        if (r.fixes < maxFixes) {
          await this._recoverToChange(state, r, why, st.tail);
          return;
        }
        throw hopeless(why + '：' + st.tail.trim().split('\n').slice(-3).join(' ').slice(0, 300));
      }
      const attempt = r.run.job.token;
      let data;
      try {
        data = await this.machines.metrics(machine, { workCopy: ws.files, signal });
      } catch (err) {
        if (signal.aborted) throw err;
        r.run.ok = false;
        (r.executionErrors ??= []).push({ attempt, phase: 'metrics', exit: null, reason: String(err.message || err).slice(0, 200) });
        r.run.job = null;
        if (machine.assigned?.gpu == null && r.fixes < maxFixes) {
          await this._recoverToChange(state, r, '评估结果读取失败（' + err.message + '），请检查评估脚本是否生成有效的 ' + METRICS_FILE, st.tail);
          return;
        }
        throw Object.assign(err, { hopeless: true });
      }
      await this._accept(state, r, machine, data, { tail: st.tail, attempt, maxFixes, workCopy: ws.files, signal });
    } finally {
      if (runToken && r.run && (!r.run.job || r.run.job.ended)) {
        const elapsedMs = r.run.elapsedMs ?? Math.max(0, (r.run.endedAt ?? r.run.stopped ?? this.now()) - r.run.startedAt);
        const entry = { attempt: runToken, elapsedMs, gpuCount: paperRepro.gpuCount(r.run.config), failed: r.run.ok !== true };
        r.runHistory ??= [];
        const existing = r.runHistory.find(a => a.attempt === runToken);
        if (existing) Object.assign(existing, entry);
        else r.runHistory.push(entry);
        if (signal.aborted) this.save(state);
      }
      const keepSlot = Boolean(this.machines.store && ((r.run?.job && !r.run.job.ended) || r.run?.batch?.some(it => it.job && !it.job.ended && !it.failed && !it.data)));
      if(!keepSlot){
        const share=this.machines.release(machine,state.request,r.run?.elapsedMs);
        if(r.run?.charge && (!r.run.job || r.run.job.ended)) this.budget?.finish(r.run.charge,share ?? r.run.elapsedMs);
        if (r.run?.trackEnvelope && state.budgetEnvelope && Number.isFinite(machine.price)) {
          const ms = share ?? r.run.elapsedMs ?? Math.max(0, (r.run.endedAt || this.now()) - (r.run.startedAt || this.now()));
          const actualCost = Math.max(0, (ms / 3600000) * machine.price);
          state.budgetEnvelope.spentCost = Math.round(((state.budgetEnvelope.spentCost || 0) + actualCost) * 10000) / 10000;
          delete r.run.trackEnvelope;
        }
      }
    }
  }

  // /swarm N on this request (swarm.js): how many at once, or null
  // How many at once this request asked for with /swarm, within the project's own limit on parallel work (pacing.maxParallel).
  // scope: 'forks' (several plans in one round) or 'seeds' (several seeds of a replication): 「/swarm 3 多种子」 is only for seeds.
  _swarm(state, scope = null, options = undefined) {
    const n = typeof this.swarmFor === 'function' ? this.swarmFor(state.request, scope, options) : null;
    if (!Number.isInteger(n)) return null;
    const cap = Number(typeof this.maxParallelFor === 'function' ? this.maxParallelFor(state.folder) : null);
    return Number.isInteger(cap) && cap >= 1 ? Math.min(n, cap) : n;
  }

  // This round tries several plans side by side (research-fork.js): one hidden branch per plan, each a research state of its own on a
  // work copy forked from the main line's current version. The main line waits (round step 'fork', _forkWait).
  // 层层细分（swarm-tree.js）：before the branches are made, this floor's 协调者 splits the round by 影响因素 → 方向 (one light AI
  // call); each direction is a branch beside the recommended plan. No answer, or nothing worth splitting: the conclusion's plans as before.
  async _fork(state, action, signal = null) {
    const ws = await this._workspace(state);
    const commit = await ws.head();
    const factors = await this._factorTree(state, action, signal);
    const plans = factors ? [{ ...action.plan, factor: null }, ...factors.factors.flatMap(f => f.directions.map(d => ({ title: d.title, what: d.what, newSeed: false, stop: false, factor: f.name })))]
      : fork.plans(state, action, this._swarm(state, 'forks', { planning: true }));
    const kids = plans.map(({ factor, ...plan }, i) => ({ id: fork.childId(state.request, action.n, i), title: plan.title, plan, ...(factor ? { factor } : {}) }));
    for (const k of kids) {
      this._branches.set(k.id, state.request);
      if (this.get(k.id)) continue;
      this.save(fork.childState(state, k.plan, k.id, commit, this.now()));
    }
    state.rounds.push({ n: action.n, cycle: state.cycleStarts?.at(-1)?.n || 1, title: '同时试 ' + kids.length + ' 个方案', plan: action.plan, step: 'fork',
      fork: { commit, at: this.now(), children: kids.map(k => ({ id: k.id, title: k.title, plan: k.plan, ...(k.factor ? { factor: k.factor } : {}) })),
        ...(factors ? { factors: factors.factors.map(f => ({ name: f.name, why: f.why })), ...(factors.trimmed.length ? { trimmed: factors.trimmed } : {}) } : {}) }, returns: 0, critiques: 0, fixes: 0, problems: [],
      startedAt: this.now(), auto: action.auto });
    if (action.auto) state.sinceUser += 1;
    const machine = state.machine ? this.machineStore.get(state.machine) : null;
    const slots = machine?.platform === 'slurm' ? kids.length : this.machineStore.get(machine?.id)?.slots?.length || 1;
    const lanes = this._swarm(state, 'forks') || kids.length;
    this._log(state, { who: 'app', text: '第 ' + action.n + ' 轮同时试 ' + kids.length + ' 个方案：'
      + (factors ? '推荐的「' + action.plan.title + '」，再按影响因素分开试：' + factors.factors.map(f => f.name + '（' + f.directions.map(d => d.title).join(' / ') + '）').join('、')
        + (factors.trimmed.length ? '。超出 ' + tree.MAX_LEAVES + ' 路的先不试：' + factors.trimmed.join('、') : '')
        + (factors.merged?.length ? '。和推荐方案或别的方向改的一样，合成一路：' + factors.merged.join('、') : '')
      : kids.map(k => '「' + k.title + '」').join('、'))
      + '，各用一份工作副本，' + (lanes < kids.length ? '同时最多 ' + lanes + ' 路、其余排队，' : '') + '做完挑最好的'
      + (slots < kids.length ? '。改代码、审改动、写结论同时做；训练机「' + (machine?.name || '') + '」只有 ' + slots + ' 个槽位，训练按槽位排队' : '') });
  }

  // The round split by 影响因素 → 方向 (swarm-tree.js), or null: asked of the maker with a light call; budget: the tree's leaves less
  // the recommended plan's branch. A failed call or an answer without two directions keeps the round as the conclusion said.
  async _factorTree(state, action, signal) {
    const last = state.rounds.at(-1);
    if (!last?.conclusion?.text) return null;
    const splits = typeof this.swarmSplits === 'function' ? this.swarmSplits(state.request) : null;
    let maker = null, model = null;
    try { ({ maker, model } = this.who(null, 'analyze')); } catch { return null; }
    if (!maker) return null;
    const prompt = tree.factorPrompt({ goal: state.goal, conclusion: last.conclusion.text, plan: action.plan,
      roadmap: { thresholds: state.roadmap?.thresholds || [] }, splits, max: tree.MAX_LEAVES - 1 });
    try {
      const out = await this.runAI(maker, prompt, { mode: 'plan', model, level: 'light', signal,
        activity: { folder: state.folder, request: state.request, step: 'split', name: '按影响因素拆分' },
        purpose: path.basename(state.folder) + ' · ' + state.goal.slice(0, 32) + ' · 按影响因素拆分' });
      const parsed = tree.parseFactors(typeof out === 'string' ? out : out?.tail || out?.output || '', { splits, max: tree.MAX_LEAVES - 1, plan: action.plan });
      return parsed && parsed.factors.reduce((a, f) => a + f.directions.length, 0) >= 2 ? parsed : null;
    } catch (e) {
      if (signal?.aborted) throw e;
      return null;
    }
  }

  // Keep the branches going until each has decided its round (or got stuck), then take the best one into the main line.
  async _forkWait(state, signal) {
    const r = state.rounds.at(-1);
    const kids = r.fork.children;
    const syncChild = (c, last) => {
      if (!last) return;
      if (last.step) c.step = last.step;
      if (last.runInfo && typeof last.runInfo === 'object') {
        const info = last.runInfo;
        for (const k of ['provider', 'model', 'level', 'effort', 'difficulty', 'reason', 'spread', 'escalated']) {
          if (info[k] !== undefined && info[k] !== null && info[k] !== '') c[k] = info[k];
          else delete c[k];
        }
      }
    };
    try {
      for (;;) {
        signal.throwIfAborted();
        const now = this.get(state.request)?.rounds.at(-1);
        if (now?.n !== r.n || now.step !== 'fork') { await this._dropFork(kids); return; }   // the main line moved on: its branches go
        let pending = 0, resting = false;
        // /swarm N: at most N branches going at once over the whole tree, the rest wait their turn (训练还要排训练机的槽位)
        const lanes = Math.max(1, this._swarm(state, 'forks') || kids.length);
        let going = kids.filter(c => !c.done && !c.failed && this.running(c.id)).length;
        for (const c of kids) {
          if (c.done || c.failed) continue;
          const s = this.get(c.id);
          const last = s?.rounds.at(-1);
          if (last && last.n === r.n) Object.assign(c, fork.snapshot(last), { metrics: last.data?.metrics || null });   // what this plan changed and measured so far, for the steps and the board
          syncChild(c, last);
          if (!s) c.failed = '分支记录不见了';
          else if (last && last.n === r.n && last.step === 'decided') { c.done = true; Object.assign(c, fork.scores(last)); }
          else if (this.running(c.id)) pending++;
          else if (super.resting(state.request) && !this.training(c.id)) resting = true;
          else if (s.status === 'waiting') c.failed = s.ask?.words || '分支等待外部条件，无法自动继续';
          else if (going >= lanes) { c.queued = true; pending++; }
          else if (!c.started) { c.started = true; delete c.queued; this.start(c.id); going++; pending++; }
          else if ((c.restarts || 0) >= 2) c.failed = '分支多次重启仍未推进，已中止';
          else { c.restarts = (c.restarts || 0) + 1; delete c.queued; this.start(c.id); going++; pending++; }
          fork.trace(c, this.now());
        }
        this.save(state);
        if (!pending && resting) throw Object.assign(new ResearchError('已停下'), { resting: true });
        if (!pending) break;
        await pause(this.pollMs, signal);
      }
    } catch (error) {
      await Promise.allSettled(kids.map(c => this.pause(c.id)));
      throw error;
    }
    const chosenId = await this._adoptFork(state, r, signal);
    await this._dropFork(kids, chosenId);
    if (chosenId) {
      const adopted = state.rounds.at(-1);
      if (!adopted.joint) await this._considerPivot(state, signal);
      await this.notes(state.request, adopted, state).catch(() => {});
    }
  }

  // The best branch's round becomes the main line's (its version too); the others are kept as one line each in round.fork.children.
  async _adoptFork(state, r, signal) {
    const kids = r.fork.children;
    const thresholds = state.roadmap.thresholds || [];
    const rounds = kids.filter(c => c.done).map(c => ({ c, round: this.get(c.id)?.rounds.at(-1) })).filter(x => x.round);
    const sound = rounds.filter(x => !direction.rejected(x.round)).map(x => x.round);
    const layers = fork.paretoLayers(sound, thresholds, paretoRank);
    for (const { c, round } of rounds) {
      Object.assign(c, fork.snapshot(round, layers?.[sound.indexOf(round)]), fork.scores(round));
    }
    const top = fork.winner(sound, better, thresholds, { rank: paretoRank });
    if (!top) {
      state.rounds.pop();
      state.noForkAt = r.n;
      this._log(state, { who: 'app', text: '同时试的方案都没做完（' + fork.summary(kids, require('./research-report').primaryMetric(state)) + '），这一轮改回只做推荐的方案' });
      this.save(state);
      return null;
    }
    const chosen = rounds.find(x => x.round === top).c;
    chosen.chosen = true;
    const ws = await this._workspace(state);
    if (top.change?.commit) await ws.takeFrom(this.workspaceFor(chosen.id), top.change.commit);
    const children = kids.map(({ plan, ...c }) => ({ ...c, plan }));
    state.rounds[state.rounds.length - 1] = { ...structuredClone(top), auto: r.auto, fork: { commit: r.fork.commit, ...(r.fork.at ? { at: r.fork.at, endedAt: this.now() } : {}), children } };
    const factored = r.fork.factors ? { factors: r.fork.factors, ...(r.fork.trimmed ? { trimmed: r.fork.trimmed } : {}) } : {};
    state.rounds[state.rounds.length - 1].fork = { ...state.rounds.at(-1).fork, ...factored };
    let words = '第 ' + r.n + ' 轮同时试的方案：' + fork.summary(children, require('./research-report').primaryMetric(state)) + '。采用「' + chosen.title + '」';
    const adopted = state.rounds.at(-1);
    // 各因素里最好的方向；两个以上因素都有赢家时，下一轮先把它们合起来试（排在结论的方案最前面，成为推荐）
    if (r.fork.factors) {
      const roundOf = c => rounds.find(x => x.c.id === c.id)?.round || null;
      const okRound = c => { const x = roundOf(c); return x && !direction.rejected(x) ? x : null; };
      const best = tree.bestPerFactor(adopted.fork.children.filter(c => okRound(c)), okRound, (a, b) => better(a, b, thresholds));
      for (const c of adopted.fork.children) if (c.factor && best[c.factor] === c) c.best = true;
      const combo = tree.combinePlan(best);
      if (combo && adopted.conclusion && Array.isArray(adopted.conclusion.options) && !adopted.conclusion.options.some(o => o?.combine)) {
        adopted.conclusion.options.unshift(combo);
        adopted.conclusion.recommended = 0;
        adopted.fork.combine = combo.title;
        words += '。各因素最好的方向：' + Object.entries(best).map(([f, c]) => f + '「' + c.title + '」').join('、') + '，下一轮先把它们合起来试';
      }
    }
    this._log(state, { who: 'app', step: 'critique', text: words });
    if (typeof this.onExperience === 'function') Promise.resolve().then(() => this.onExperience(state, adopted)).catch(() => {});
    if (this.manager?.roundDecided) adopted.publishingOffice = true;   // advance() reports it, as for any decided round
    this.save(state);
    return chosen.id;
  }

  // Branches are done with (adopted, compared, or the main line moved on): stopped, their work copies, their folders on the training
  // machine (except the adopted one's: the main line may train on from its weights) and their records removed. What they found is in
  // the main line's round.fork.children and its log.
  async _dropFork(kids, keep = null) {
    for (const c of kids) {
      await this.pause(c.id).catch(() => {});
      const s = this.get(c.id);
      try { this.manager?.orders?.drop?.(s); } catch { /* best-effort */ }
      const run = s?.rounds.at(-1)?.run;
      if (c.id !== keep && run?.config?.sourceFolder && run.job?.token)
        await Promise.resolve(this.machines?.cleanupIsolated?.(run.config, run.job.token)).catch(() => {});
      try { this.workspaceFor(c.id)?.remove?.(); } catch { /* best-effort */ }
      const file = this.file(c.id);
      // 分支各次运行取回的日志和环境快照并到主线的 .runs 里留痕，再删分支记录
      const runs = file.replace(/\.json$/, '.runs'), parent = s?.forkOf?.parent;
      if (parent && fs.existsSync(runs)) try {
        const into = this.file(parent).replace(/\.json$/, '.runs');
        fs.mkdirSync(into, { recursive: true });
        for (const name of fs.readdirSync(runs)) if (!fs.existsSync(path.join(into, name))) fs.renameSync(path.join(runs, name), path.join(into, name));
      } catch { /* best-effort: the branch's logs are a courtesy copy */ }
      for (const f of [file, this.reproFile(c.id), file.replace(/\.json$/, '.records'), file.replace(/\.json$/, '.trials'), runs]) fs.rmSync(f, { recursive: true, force: true });
      this._branches.delete(c.id);
    }
  }

  async _trainCommand(state, r, machine, ws, signal) {
    let train = state.roadmap.train;
    const base = state.jointBase || state.cycleResume || state.resume;
    if (base) {
      if (base.machine && base.machine !== machine.id) throw new ResearchError('最好一轮的文件在另一台训练机，请确认原训练机');
      const remote = base.remote?.machine === machine.id ? base.remote : {};
      const folder = base.sourceFolder || (state.cycleResume && !base.imported ? machine.folder || ws.files : state.folder);
      for (const field of ['checkpoint', 'config']) {
        if (!train.includes('{' + field + '}')) continue;
        const ref = await this.machines.reference(base.sourceFolder ? { ...machine, folder: base.sourceFolder } : machine, folder, remote[field] || base[field], signal);
        train = train.replaceAll('{' + field + '}', () => ref);
      }
    }
    if (state.roadmap.optimization) train = train.replaceAll('{budget}', String(comparison.runBudget(state, r)));
    return train;
  }

  // The seeds still to run for this round, side by side, each in its own training folder (research-seed-batch.js). Survives a
  // restart: the jobs are saved under r.run.batch and polled again. A seed that fails sends the rest back to one-at-a-time runs.
  async _runBatch(state, r, machine, ws, signal, maxFixes) {
    const slots = this.machineStore.get(machine.id)?.slots?.length || 1;
    const computeCap = () => {
      const sw = this._swarm(state, 'seeds');
      if (!Number.isInteger(sw) || sw < 2) return 1;
      return seedBatch.capacity(machine, slots, sw);
    };
    let cap = computeCap();
    const extraKey = seed => state.request + '#seed-' + seed;
    const train = await this._trainCommand(state, r, machine, ws, signal);
    const commands = [{ name: 'train', command: train }, { name: 'eval', command: state.roadmap.eval }];
    if (!r.run?.batch) {
      r.run = { startedAt: this.now(), config: { ...machine }, machine: machine.name, paid: false, sent: [], phase: '训练',
        batch: r.batchSeeds.map(seed => ({ seed })) };
      this._log(state, { who: 'app', step: 'run', text: '同时复现 ' + r.batchSeeds.length + ' 个随机种子（' + r.batchSeeds.join('、') + '），最多 ' + cap + ' 个一起跑' });
      this.save(state);
    } else this._log(state, { who: 'machine', step: 'run', text: '重新接上同时复现的 ' + r.run.batch.length + ' 个种子' });
    const items = r.run.batch;
    const finished = it => Boolean(it.data || it.failed);
    // The first seed holds the round's own claim; with training slots, each further seed claims a slot of its own.
    const slotFor = it => {
      if (it === items[0] || slots <= 1) return machine;
      if (!this.machines.claim(machine, extraKey(it.seed), state.roadmap.direction || state.goal.slice(0, 12), state.folder)) return null;
      it.claimed = true;
      this.save(state);
      const a = this.machineStore.get(machine.id)?.slots?.find(x => x.busy?.request === extraKey(it.seed));
      return a ? { ...machine, assigned: { id: a.id, gpu: a.gpu, mem: a.mem, mig: a.mig } } : machine;
    };
    const free = it => { if (it.claimed) { this.machines.release(machine, extraKey(it.seed), it.elapsedMs); delete it.claimed; } };
    const fail = (it, phase, why) => {
      it.failed = why;
      (r.executionErrors ??= []).push({ attempt: it.token || null, phase, exit: null, reason: String(why).slice(0, 200) });
      free(it);
    };
    try {
      for (;;) {
        signal.throwIfAborted();
        cap = computeCap();
        // start what may start now
        for (const it of items) {
          if (it.job || finished(it) || items.filter(x => x.job && !finished(x)).length >= cap) continue;
          const target = slotFor(it);
          if (!target) continue;
          const token = (String(state.request).toLowerCase().replace(/[^a-z0-9]/g, '').slice(-16) || 'floor') + '-' + r.n + '-s' + it.seed + '-' + crypto.randomBytes(3).toString('hex');
          try {
            const iso = await this.machines.isolate(target, ws, r.change.commit, token, signal, true);
            it.token = token; it.config = { ...iso }; it.startedAt = this.now();
            await this._startJob(state, it, iso, { token, commands, workCopy: ws.files, signal, seed: it.seed, datasets: state.roadmap.datasets || [] });
            this.machines.store?.ledger.begin(machine, it === items[0] ? state.request : extraKey(it.seed));
          } catch (e) {
            if (signal.aborted) throw e;
            if (it.job && e.unreachable) throw e;
            fail(it, 'start', e.message || e);
          }
          this.save(state);
        }
        // look at what runs
        for (const it of items.filter(x => x.job && !finished(x))) {
          let st;
          try { st = await this.machines.status(it.config, it.job, { signal }); it.misses = 0; } catch (e) {
            if (signal.aborted) throw e;
            delete it.goneLooks;
            if (e.unreachable && (it.misses = (it.misses || 0) + 1) < 60) continue;
            it.status = 'unverifiable'; this.save(state); throw e;
          }
          if (st.unverifiable || st.status === 'unverifiable' || (!st.done && !st.alive && !st.gone)) {
            it.status = 'unverifiable'; delete it.goneLooks; this.save(state); continue;
          }
          delete it.status;
          it.goneLooks = st.gone ? (it.goneLooks || 0) + 1 : 0;
          if (it.goneLooks >= 2) { fail(it, 'lost', '训练进程没跑完就不在了'); continue; }
          if (!st.done) continue;
          it.elapsedMs = st.elapsedMs ?? (this.now() - it.startedAt);
          await this._keepArtifacts(state, r, it.config, it.job, signal);
          const bad = ['train', 'eval'].find(name => st.exits[name] !== 0 || st.oom === name);
          if (bad) { fail(it, bad, (bad === 'train' ? '训练' : '评估') + (st.oom === bad ? '显存不够' : '退出码 ' + st.exits[bad])); continue; }
          try { it.data = await this.machines.metrics(it.config, { workCopy: ws.files, signal }); } catch (e) {
            if (signal.aborted) throw e;
            fail(it, 'metrics', e.message || e); continue;
          }
          it.job = { ...it.job, ended: true };
          free(it);
        }
        const done = items.filter(x => x.data).length, failed = items.filter(x => x.failed).length;
        r.run.phase = '训练';
        r.run.words = '同时复现 ' + items.length + ' 个种子：' + items.filter(x => x.job && !finished(x)).length + ' 个在跑，' + done + ' 个跑完' + (failed ? '，' + failed + ' 个失败' : '');
        this.save(state);
        if (items.every(finished)) break;
        this.onEvent('research:output', { request: state.request, chunk: r.run.words, live: null });
        await pause(this.pollMs, signal);
      }
    } catch (e) {
      if (!signal.aborted && items.some(it => it.status === 'unverifiable')) throw e;
      for (const it of items) {
        if (it.job && !finished(it)) {
          try { await this._cancelJob(state, it, it.config); } catch { continue; }
          delete it.goneLooks;
          delete it.misses;
        }
        free(it);
      }
      if (signal.aborted) { r.run.stopped = this.now(); this.save(state); const stop = new ResearchError('已停止'); stop.aborted = true; throw stop; }
      throw e;
    }
    r.run.endedAt = this.now();
    r.run.elapsedMs = Math.max(0, ...items.map(it => it.elapsedMs || 0));
    // Validate restored jobs too. Keep the good folders and retry failed seeds serially.
    const completed = items.filter(it => it.data);
    const data = completed.length && seedBatch.merge(completed, {
      thresholds: state.roadmap.thresholds,
      optimization: r.comparison ? state.roadmap.optimization : null,
      expectedBudget: r.comparison ? comparison.runBudget(state, r) : null,
    }, (it, issues) => {
      delete it.data;
      fail(it, 'contract', '种子 ' + it.seed + '：' + issues.map(i => i.message).join('；'));
      r.executionErrors.at(-1).codes = issues.map(i => i.code);
    });
    r.runHistory ??= [];
    for (const it of items.filter(x => x.token)) r.runHistory.push({ attempt: it.token, elapsedMs: it.elapsedMs || 0, gpuCount: paperRepro.gpuCount(it.config), failed: !it.data });
    const ok = items.filter(x => x.data);
    for (const it of items.filter(x => x.failed && x.config)) void Promise.resolve(this.machines.cleanupIsolated?.(it.config, it.token)).catch(() => {});
    delete r.batchSeeds;
    if (ok.length < items.length) {
      r.noBatch = true;   // this round's other seeds go one at a time, through the run that can fix a broken script
      this._log(state, { who: 'app', step: 'run', text: '同时复现时有 ' + (items.length - ok.length) + ' 个种子没跑成（' + items.filter(x => x.failed).map(x => x.seed + '：' + x.failed).join('；').slice(0, 200) + '），剩下的改回一个一个跑' });
    }
    if (!ok.length) {
      r.nextSeed = items[0].seed;
      r.run = null;
      return;
    }
    // Keep the first finished seed's folder (its checkpoint is the round's); the others' copies go.
    for (const it of ok.slice(1)) void Promise.resolve(this.machines.cleanupIsolated?.(it.config, it.token)).catch(() => {});
    r.nextSeed = ok[0].seed;
    r.run.config = { ...ok[0].config };
    r.run.job = { ...ok[0].job, ended: true };
    r.run.batch = items.map(({ seed, token, failed, startedAt, elapsedMs }) => ({ seed, token, ...(startedAt ? { startedAt } : {}), ...(Number.isFinite(elapsedMs) ? { elapsedMs } : {}), ...(failed ? { failed } : { ok: true }) }));
    r.trace = { ...(r.trace?.artifacts ? { artifacts: r.trace.artifacts, ...(r.trace.env ? { env: r.trace.env } : {}), ...(r.trace.datasets ? { datasets: r.trace.datasets } : {}) } : {}), commit: r.change.commit, sent: [], commands: { train, eval: state.roadmap.eval },
      machine: { name: machine.name, kind: machine.kind, host: machine.host, folder: ok[0].job.folder }, job: ok[0].job.dir,
      metricsFile: ok[0].job.folder.replace(/\\/g, '/') + '/' + METRICS_FILE, attempts: [...((r.trace && r.trace.attempts) || []), ...ok.map(it => it.token)] };
    this._log(state, { who: 'machine', step: 'run', text: '同时复现跑完了：' + ok.map(it => '种子 ' + it.seed).join('、') + '，合在一起分析' });
    await this._accept(state, r, machine, data, { tail: '', attempt: ok[0].token, maxFixes, workCopy: ws.files, signal });
  }

  _diagnose(state, r, curves, tail) {
    const found = curveDiagnosis(state.roadmap?.thresholds, { curves, live: r.run?.live?.series, tail });
    if (found) r.curveDiagnosis = found; else delete r.curveDiagnosis;
  }

  // A finished run's metrics become the round's data: contract check, seed and twin checks, then on to the analysis.
  // (One job's metrics, or several seeds run side by side and merged: research-seed-batch.js.)
  async _accept(state, r, machine, data, { tail = '', attempt, maxFixes, workCopy, signal }) {
    r.data = { metrics: data.metrics, curves: data.curves, ...(data.curveTimes ? { curveTimes: data.curveTimes } : {}), ...(data.curveSeeds ? { curveSeeds: data.curveSeeds } : {}),
      ...(data.controls !== undefined ? { controls: protocol.checkControls(data.controls) } : {}),
      ...(data.replicates ? { replicates: data.replicates } : {}), ...(data.splits ? { splits: data.splits } : {}), ...(data.precision?{precision:data.precision}:{}), ...(data.mode?{mode:data.mode}:{}),
      ...(data.settings ? { settings: data.settings } : {}), ...(data.labels ? { labels: data.labels } : {}), ...(data.seedRuns ? { seedRuns: data.seedRuns } : {}),
      ...(data.seedsDeclared ? { seedsDeclared: data.seedsDeclared } : {}) };
    this._diagnose(state, r, data.curves, tail);
    if (r.curveDiagnosis && r.curveDiagnosis.signal !== 'continue')
      this._log(state, { who: 'app', step: 'run', text: diagnosisWords(r.curveDiagnosis) + '。只给规划下一轮作参考' });
    if (state.protocol) r.protocol = state.protocol;
    // An expert rerun can replace this attempt's metrics. Its artifact references must travel with those measurements.
    r.checkpoint = data.checkpoint || state.roadmap.checkpoint;
    r.config = data.config;
    if (data.trials?.length && r.data.controls?.ok !== false) {
      paperRepro.recordRawTrials(this._trialsFile(state.request, attempt), data.trials, state.roadmap.thresholds, state.folder);
    }
    if (state.protocol && r.data.controls?.ok !== false) {
      if (state.protocol.trainingSeeds) (r.attemptSeeds ??= {})[attempt] = data.seed;
      const batch=(data.trials || []).map(raw=>({...protocol.measure(state.protocol,raw,state.roadmap.thresholds, data.seed),attempt}));
      (r.observations ??= []).push(...batch);
      r.coverage=protocol.manifest(state.protocol, r.comparison || r.ablationId || state.protocol.trainingSeeds ? batch : r.observations);
    }
    const contract = preflight.validateMetricsContract(data, {
      thresholds: state.roadmap.thresholds,
      protocol: state.protocol,
      coverage: r.coverage,
      completeCoverage: Boolean(r.ablationId || state.protocol?.trainingSeeds),
      expectedSeed: Number.isInteger(r.nextSeed) ? r.nextSeed : null,
      allowDeclared: true,
      optimization: r.comparison || r.ablationId ? state.roadmap.optimization : null,
      expectedBudget: state.roadmap.optimization && (r.comparison || r.ablationId) ? comparison.runBudget(state, r) : null,
    });
    // 软件自己加的复现遇到不认种子的脚本：不为这个改代码、不停下来，已达标的结果照用（nextAction 的 softSeeds）
    const softSeed = !contract.ok && state.roadmap.softSeeds && r.seedReplications > 0 && !r.comparison && !r.ablationId && contract.issues.every(i => i.code === 'seed-mismatch');
    if (!contract.ok && !softSeed) {
      r.contractIssues = contract.issues;
      r.lastContractIssues = contract.issues;
      const seedOnly = contract.issues.every(i => i.code === 'seed-mismatch');
      const canAutoFixContract = machine.assigned?.gpu == null && r.fixes < maxFixes && !(r.comparison && r.n > 0 && seedOnly);
      if (canAutoFixContract) {
        r.run.ok = false;
        (r.executionErrors ??= []).push({ attempt, phase: 'contract', exit: null, codes: contract.issues.map(i => i.code) });
        r.run.job = null;
        await this._recoverToChange(state, r, preflight.formatContractProblems(contract.issues), tail);
        return;
      }
      if (!seedOnly || !r.comparison) {
        r.run.ok = false;
        (r.executionErrors ??= []).push({ attempt, phase: 'contract', exit: null, codes: contract.issues.map(i => i.code) });
        r.run.job = null;
        throw hopeless('评估结果未满足已确认的实验契约：' + contract.issues.map(i => i.message).join('；'));
      }
    } else {
      delete r.contractIssues;
    }
    // Only the seed the training script itself reports counts: a script that ignores SUPER_AGENT_SEED would otherwise be
    // credited with an independent run it never made.
    r.trace.seed = data.seed;
    if (Number.isInteger(r.nextSeed) && !(data.seedRuns ? data.seedRuns.map(x => x.seed) : [data.seed]).includes(r.nextSeed)) {
      r.seedIgnored = true;   // replicating again would only repeat the same seed (and, on a rented machine, cost again)
      this._log(state, { who: 'app', step: 'run', text: '复现时给了随机种子 ' + r.nextSeed + '，但训练脚本报告的是 ' + (data.seed ?? '没有种子') + '，这次不算新的独立种子。请让脚本读取 SUPER_AGENT_SEED 并写进指标文件的 seed' });
    }
    // Same seed and bit-identical numbers as an earlier round: the run repeated that experiment, it is not new evidence.
    const twin = state.rounds.find(x => x !== r && x.data?.metrics && (x.trace?.seed ?? null) === (data.seed ?? null)
      && isDeepStrictEqual(x.data.metrics, data.metrics));
    if (twin) {
      r.sameAs = twin.n;
      this._log(state, { who: 'app', step: 'run', text: '这一轮的指标和第 ' + twin.n + ' 轮逐位相同，随机种子也一样，多半只是把同一个实验重跑了一遍，不能当作新的证据' });
    } else delete r.sameAs;
    delete r.nextSeed;
    if (data.figures?.length) {
      const dir = path.join(this.file(state.request).replace(/\.json$/, '.runs'), attempt), from = r.run.config || machine;
      const get = async (rel, max) => (typeof this.machines.picture === 'function' ? this.machines.picture(from, rel, max, { workCopy, signal }) : null);
      const drawn = await figures.fetchImages(data.figures, get, dir);
      if (drawn.length) r.data.figures = drawn;
    }
    r.run.ok = true;
    r.run.phase = null;
    r.step = 'analyze';
    this._log(state, { who: 'machine', step: 'run', text: '跑完了，取回了指标' });
    if (machine.paid && !cloud.managed(machine) && !this._envelopeOk(state, this.machineStore.get(state.machine)))
      this.remind('训练跑完了', '「' + machine.name + '」是租的训练机，不用的话记得关机，免得空转花钱。');
  }

  async _analyze(state, signal) {
    const r = state.rounds[state.rounds.length - 1];
    let judgeMetrics = r.data.metrics;
    const sameCommit = (r.expertTrials || []).filter(t => t.replicated && t.commit && t.commit === r.trace?.commit);
    // A run that trained several seeds itself is judged on the mean over its seeds too, not on whatever it put at the top level.
    if (sameCommit.length || r.data.seedRuns?.length > 1) {
      const allTrials = [...sameCommit, ...ownTrials(r)];
      const aggregated = { ...r.data.metrics };
      for (const t of state.roadmap.thresholds || []) {
        const vals = protocol.independentValues(allTrials, t.key);
        if (vals.length) aggregated[t.key] = vals.reduce((a, b) => a + b, 0) / vals.length;
      }
      judgeMetrics = aggregated;
    }
    r.verdict = judge(state.roadmap.thresholds, judgeMetrics);
    r.passed = (!state.protocol || (r.coverage?.planned > 0 && r.coverage.counts.passed===r.coverage.planned)) && r.verdict.every(t => t.pass);
    const problems = r.critique && r.critique.verdict === 'changes' ? '上一版结论被挑出了这些毛病，请改正后重写：\n' + r.critique.problems.map(p => '- ' + p).join('\n') : '';
    const groups = records.groupLines(r.data, state.roadmap.thresholds);
    const seeds = r.record ? '' : seedLines(state.roadmap.thresholds, [...sameCommit, ...ownTrials(r)]);
    const past = reference('rounds', history(state, r.n));
    const prompt = this._prompt('analyze', this._vars(state, r, { history: past.text, summary: r.change ? r.change.summary : records.words(r.record), verdict: verdictLines(r.verdict)
      + (seeds ? '\n按种子分别实测（上面的数值是这些种子的均值）：\n' + seeds : '')
      + (groups ? '\n分组实测：\n' + groups : ''), curves: curveWords(r), problems }));
    const readMail=this.manager?.readMail?.(state);
    const { output, provider, model, reason } = await this._ai('analyze', prompt, { signal, state, ...past.options });
    r.conclusion = { ...parseConclusion(output), by: provider, model };
    r.analysisRouting = reason || null;
    const interpretation = between(output, MARKS.analyze), method = require('./research-method');
    // outcomes / deviations / surprises are optional notes on the conclusion. One that is malformed is left out with a line in the
    // log, instead of failing the whole step (2026-12-11 实测: a deviations list and an outcome for an unregistered hypothesis
    // each stopped the round with a message the person could not act on).
    const skipped = [];
    if (interpretation.outcomes != null) {
      const kept = [];
      for (const item of Array.isArray(interpretation.outcomes) ? interpretation.outcomes : [interpretation.outcomes]) {
        try { kept.push(...method.outcomes([item], r)); } catch (e) { skipped.push('假设解释' + (item?.hypothesis ? '「' + String(item.hypothesis).slice(0, 40) + '」' : '') + '：' + e.message); }
      }
      if (kept.length) r.conclusion.outcomes = kept;
    }
    for (const k of ['deviations', 'surprises']) {
      let value = interpretation[k];
      if (Array.isArray(value)) value = value.map(v => typeof v === 'string' ? v : v && typeof v === 'object' ? Object.values(v).filter(x => typeof x === 'string').join('：') : '').filter(v => v.trim()).join('；');
      if (value == null || (typeof value === 'string' && !value.trim())) continue;
      try { r.conclusion[k] = method.words(value); } catch (e) { skipped.push((k === 'deviations' ? '实际偏离' : '意外发现') + '：' + e.message); }
    }
    if (skipped.length) this._log(state, { who: 'app', step: 'analyze', text: '结论里有几项附加说明格式不对，已略过（结论本身照常记下）：' + skipped.join('；') });
    readMail?.();
    r.step = 'critique';
    this._log(state, { who: provider, step: 'analyze', text: r.conclusion.text.slice(0, 200) });
  }

  async _critique(state, signal) {
    const r = state.rounds[state.rounds.length - 1];
    const c = r.conclusion;
    // A manual batch counts its independent units (people, specimens), the machine path its seeds on one code version.
    const trials = r.record ? records.unitTrials(r) : (r.expertTrials || []).filter(t => t.commit && t.commit === r.trace?.commit);
    if (!r.record) trials.push(...(r.data?.metrics ? ownTrials(r) : [{ seed: r.trace?.seed, metrics: r.data?.metrics }]));
    const thresholds = state.roadmap?.thresholds || [];
    const objective = r.comparison && state.roadmap.optimization;
    const measured = objective ? [{ key: objective.key, op: objective.direction === 'min' ? '<=' : '>=' }, ...thresholds.filter(t => t.key !== objective.key)] : thresholds;
    const metric = measured[0]?.key;
    const byMetric = {};
    for (const t of measured) {
      const k = t.key;
      // A metric the script summed up over the seeds it ran (a minimum or a mean over seeds) is in the round's metrics but in no
      // seed's own row: it is one number standing for all those seeds, not one seed.
      const summed = !r.record && Number.isFinite(r.data?.metrics?.[k]) && !trials.some(tr => Number.isFinite(tr.metrics?.[k]));
      const under = summed ? perSeedKey(k, trials, r.data.metrics[k]) : null;
      if (under) {
        const st = protocol.checkStatisticalSoundness(trials.map(tr => ({ seed: tr.seed, [k]: tr.metrics?.[under] })), { metric: k });
        byMetric[k] = { ...st, perSeedOf: under, value: r.data.metrics[k], note: perSeedNote(k, under, st.uniqueSeeds) };
        continue;
      }
      const rows = summed ? [{ seed: r.trace?.seed, metrics: { [k]: r.data.metrics[k] } }] : trials;
      const declaredSeeds = r.record ? 0 : r.data?.seedsDeclared?.length || (summed ? r.data?.seedRuns?.length || 0 : 0);
      byMetric[k] = protocol.checkStatisticalSoundness(rows.map(tr => ({
        seed: tr.seed,
        [k]: tr.metrics?.[k],
        // Only the same metric measured on training data can be compared with it (never a loss against metres).
        train: tr.metrics?.['train_' + k],
        eval: tr.metrics?.['train_' + k] == null ? undefined : tr.metrics?.['val_' + k] ?? tr.metrics?.['eval_' + k] ?? tr.metrics?.[k],
      })), { metric: k, declaredSeeds });
      // the seeds did write their own rows, only none of them is the metric this summary was taken from: say that, not 「没有每个
      // 种子各自的数值」, and count the seeds that ran (7th CartPole run: seeds 0–4 were counted as 0)
      const ran = summed && r.data?.seedRuns?.length > 1 ? r.data.seedRuns.filter(x => Number.isInteger(x?.seed)).length : 0;
      if (ran > 1) {
        const st = byMetric[k];
        st.seedsRun = ran;
        st.warnings = st.warnings.map(w => /没有每个种子各自的数值/.test(w)
          ? '这个指标是 ' + ran + ' 个种子汇总后的一个数；每个种子写了自己的结果，但看不出它由其中哪个指标得出，算不出它的方差和置信区间（评估脚本逐种子写出同名指标即可）' : w);
      }
    }
    if (metric) {
      r.statistics = byMetric[metric];
      r.statisticsByMetric = byMetric;
    }
    // Compare against Round 0 baseline for statistical significance when available.
    const baseRound = r.n > 0 ? state.rounds.find(x => x.n === 0 && !x.basisChanged && x.data?.metrics) : null;
    if (baseRound && measured.length && (!objective || baseRound.comparison?.scope === r.comparison.scope)) {
      r.baselineComparison = {};
      for (const t of measured) {
        // Each side is its own code version only (older attempts stay visible in the round, but never join the comparison),
        // and counts one sample per distinct training seed.
        const baseTrials = baseRound.record ? records.unitTrials(baseRound) : [...(baseRound.expertTrials || []).filter(x => x.commit && x.commit === baseRound.trace?.commit),
          ...ownTrials(baseRound)];
        // a metric only reported summed over the seeds (in no seed's own row) still counts as the round's one number
        const own = (round, vals) => vals.length || !Number.isFinite(round.data?.metrics?.[t.key]) ? vals : [round.data.metrics[t.key]];
        // a summary gate compares the seeds' own values when both rounds wrote them (perSeedKey)
        const underOf = (round, list) => list.some(x => Number.isFinite(x.metrics?.[t.key])) ? null : perSeedKey(t.key, list, round.data?.metrics?.[t.key]);
        const bKey = underOf(baseRound, baseTrials) || t.key;
        const tKey = underOf(r, trials) || t.key;
        const same = bKey === tKey;
        const bVals = own(baseRound, protocol.independentValues(baseTrials, same ? bKey : t.key));
        const tVals = own(r, protocol.independentValues(trials, same ? tKey : t.key));
        if (bVals.length && tVals.length) {
          r.baselineComparison[t.key] = protocol.compareAgainstBaseline(bVals, tVals, { lowerIsBetter: t.op === '<=' });
          if (same && bKey !== t.key) r.baselineComparison[t.key].perSeedOf = bKey;
          // a side whose number is a sum over several seeds with no seed's own value: more seeds would not help, per-seed rows would
          const summedOver = (round, vals) => vals.length < 2 ? round.data?.seedsDeclared?.length || (round.data?.seedRuns?.length > 1 ? round.data.seedRuns.length : 0) : 0;
          const sb = summedOver(baseRound, bVals), st = summedOver(r, tVals);
          if (r.baselineComparison[t.key].ok && (sb > 1 || st > 1)) {
            r.baselineComparison[t.key].summed = { baseline: sb, treatment: st };
            // the verdict the critique and the paper read: not 「至少各需 2 个随机种子」 when both sides ran five
            r.baselineComparison[t.key].verdict = '第 0 轮' + (sb > 1 ? '是 ' + sb + ' 个种子汇总后的一个数' : '只有 1 个种子') + '，这一轮'
              + (st > 1 ? '是 ' + st + ' 个种子汇总后的一个数' : '只有 1 个种子') + '，没有逐种子数值，算不出统计显著性（差 ' + Number(Math.abs(r.baselineComparison[t.key].delta).toFixed(4)) + '）';
          }
        }
      }
    }
    const main = measured[0];
    // the main metric's own numbers too, when the test ran on each seed's value of another number (perSeedOf)
    const ownOf = round => { const hit = (round?.verdict || []).find(v => v && v.key === main?.key); return Number.isFinite(hit?.value) ? hit.value : round?.data?.metrics?.[main?.key] ?? null; };
    r.significance = main && r.baselineComparison?.[main.key] ? protocol.plainComparison(r.baselineComparison[main.key], main.label || main.key,
      { own: { before: ownOf(baseRound), after: ownOf(r), lowerIsBetter: main.op === '<=' } }) : null;
    const past = reference('rounds', history(state, r.n));
    const prompt = this._prompt('critique', this._vars(state, r, { history: past.text, verdict: verdictLines(r.verdict), curves: curveWords(r),
      conclusion: c.text + '\n下一轮方案：\n' + c.options.map((o, i) => (i + 1) + '. ' + o.title + '：' + o.what + (i === c.recommended ? '（推荐）' : '')).join('\n') }));
    const groups = records.groupLines(r.data, thresholds);
    const statistics = (r.statisticsByMetric ? '\n这一轮' + (r.record ? '各独立样本' : '同代码版本') + '的全指标实测统计：' + JSON.stringify(r.statisticsByMetric) : '')
      + (groups ? '\n分组实测：\n' + groups : '');
    const baseCmp = r.baselineComparison && Object.keys(r.baselineComparison).length
      ? '\n相对第 0 轮基线的统计显著性检验：' + JSON.stringify(r.baselineComparison)
      : '';
    const unread = r.checkLater ? '\n这一轮的改动开跑前没有请 AI 看过，软件读到的改动是：' + r.checkLater + '。请一并核对它和这一轮的方案是否一致，不一致就写进 problems。' : '';
    const { output, provider, model } = await this._ai('critique', prompt + unread + statistics + baseCmp, { signal, state, ...past.options });
    const v = parseVerdict(output, MARKS.critique);
    this.manager?.grade?.(state.folder, state.request + '-round-' + r.n, 'result-review', { provider, model });
    if (this.manager?.inspect) {
      const parsed=between(output,MARKS.critique);
      const keys=Object.keys(r.data?.metrics || {});
      const gate=this.manager.inspect(state.folder,state.request,'round-'+r.n,r.critiques+1,{
        measured:(r.run?.ok===true || Boolean(r.record)) && keys.length>0, baseline:state.rounds.some(b=>b.n===0 && b.data),
        seeds:new Set(state.rounds.flatMap(x=>[x.trace?.seed,...(x.data?.seedRuns || []).map(t=>t.seed),...(x.data?.seedsDeclared || []),...(x.expertTrials || []).map(t=>t.seed)]).filter(Number.isFinite)).size,
        reward:[...keys,...Object.keys(r.data?.curves||{})].some(k=>/reward|奖励|return/i.test(k)),metrics:keys.length
      },parsed.expertChecks,state.goal);
      r.expertAdvice=gate.advice; r.expertProblems=gate.problems;
      const attempt = r.run?.job?.token;
      if (attempt && r.run.ok && r.verdict?.every(t => Number.isFinite(t.value))) {
        const history = r.mustAssessments ??= [];
        const record = { attempt, items: gate.mustItems || gate.problems || [] };
        const i = history.findIndex(a => a.attempt === attempt);
        if (i < 0) history.push(record); else history[i] = record;
      }
      if(gate.problems.length) {
        v.verdict='changes'; v.problems=[...gate.problems,...v.problems];
        const exhausted=r.critiques >= (this.loop.critique_returns || 2);
        if (gate.needsRun) {
          for (const x of r.data.seedRuns?.length ? r.data.seedRuns : [{seed:r.trace?.seed,metrics:r.data.metrics}])
            (r.expertTrials ??= []).push({seed:x.seed,commit:r.trace?.commit,metrics:x.metrics,problems:gate.problems});
          r.problems=gate.problems; r.critiques++; r.returns=0; r.run=null; r.approvedRun=null;
          r.passed=false; r.verdict=null; r.step=r.record?'collect':'change';
          if(r.record){(r.supersededRecords??=[]).push(r.record);delete r.record;delete r.data;}
          this._log(state,{who:'app',step:'critique',text:'专家要求补做评估：'+gate.problems.join('；')});
        }
        if (gate.needsRun && !state.forkOf && !r.ablationId && this.manager?.judgePivot && direction.signal(state)?.rule === 'same-must' && await this._considerPivot(state, signal)) return;
        if (exhausted) throw hopeless('专家连续三次未放行：'+gate.problems.join('；'));
        if (gate.needsRun) return;
      }
    }
    r.critique = { ...v, by: provider, model };
    this._log(state, { who: provider, step: 'critique', text: v.verdict === 'ok' ? '没挑出硬伤' : '挑出：' + v.problems.join('；').slice(0, 200) });
    if (v.verdict === 'changes') {
      r.step = 'analyze';
      if (r.critiques >= (this.loop.critique_returns || 2))
        throw hopeless('结论仍未通过独立复核，实测和修改意见已保留：' + v.problems.join('；'));
      r.critiques += 1;
      return;
    }
    const preview = !state.forkOf && !r.expertProblems?.length && this.manager?.early?.instruction(state)
      ? between(output, MARKS.critique).early : undefined;
    r.flaws = v.problems;
    r.step = 'decided';
    r.endedAt = this.now();
    if (r.ablationId) {
      ablations.recordResult(state.ablation, r);
      if (preview != null) {
        this.manager.early.record(state, preview);
        this.save(state);
        await this.manager.early.deliver(state);
      }
      await this.notes(state.request, r, state).catch(() => {});
      return;
    }
    // A pilot awaiting another seed is still the same candidate. Publish its office result only once.
    if (r.comparison) {
      const key = state.roadmap.optimization.key;
      if (comparison.needsConfirmation(state, r)) return;
      const confirmed = comparison.ranking(state, [r]);
      r.comparison.result = confirmed ? 'confirmed' : comparison.eligibleRun(state, r) ? 'screened' : 'incomparable';
      if (confirmed) r.comparison.mean = confirmed.mean;
      this._log(state, { who: 'app', text: confirmed ? key + ' 的独立种子均值：' + confirmed.mean :
        r.comparison.result === 'screened' ? '初筛未超过当前最好方案，保留实测，继续比较。' : '实测未满足这组比较的训练量、种子或门槛。' });
    }
    // a branch of a forked round reports nothing itself: the main line takes the best branch's round and reports that one
    if (state.forkOf) return;
    if (typeof this.onExperience === 'function') {
      Promise.resolve().then(() => this.onExperience(state, r)).catch(() => {});
    }
    if(this.manager?.roundDecided){
      this.manager.early?.record(state, preview);
      r.publishingOffice=true;this.save(state);
      await this.manager.roundDecided(state,r,best(state)?.n);
      delete r.publishingOffice;this.save(state);
    }
    if (!r.joint) await this._considerPivot(state, signal);
    state.cycles = direction.cycles(state);
    await this.notes(state.request, r, state).catch(() => {});
  }

  // 新资料跟进（research-horizon.js）发现可能被抢先：记在研究状态上，下一轮结束时 research-cycles.signal 据此请规划会审
  flagScoop(request, item) {
    const state = this.peek?.(request) || this.get(request);
    if (!state || state.status === 'done' || state.scoop?.id === item.id) return false;
    const clean = (v, n) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
    state.scoop = { id: clean(item.id, 80), title: clean(item.title, 200), link: clean(item.link, 400), reason: clean(item.reason, 400), at: this.now(),
      round: (state.rounds.at(-1)?.n ?? 0) };
    this._log(state, { who: 'app', text: '新资料跟进：可能有人抢先做了相近的工作「' + state.scoop.title + '」，这一轮结束后请规划会审方向' });
    this.save(state);
    this.onEvent('research:changed', { request });
    return true;
  }

  async _considerPivot(state, signal) {
    if (!this.manager?.judgePivot) return false;
    const hit = direction.signal(state);
    if (!hit) { delete state.pivotLatch; return false; }
    const latch = JSON.stringify([state.cycleStarts?.at(-1)?.n || 1, hit.rule, hit.key]);
    if (state.pivotLatch === latch) return false;
    state.pivotLatch = latch;
    const pivot = state.pivot = { id: crypto.randomUUID(), rule: hit.rule, words: hit.words, status: 'judging', verdict: null, review: null };
    if (hit.rule === 'scooped' && state.scoop) state.scoop.handled = this.now();   // one review per finding
    delete state.pivotChoices;
    delete state.pivotAmendments;
    this.save(state);
    this.judging ??= new Set();
    this.judging.add(state.request);
    try {
      const result = await this.manager.judgePivot(state, { ...pivot }, signal);
      if (!result?.verdict || !['tune', 'survey', 'floor', 'room', 'stop'].includes(result.verdict.kind) ||
          !result.verdict.reason || !result.verdict.question || !result.review ||
          !result.review.planner || !result.review.critic || (result.review.critic === result.review.planner && result.review.selfReview !== true))
        throw new ResearchError('未取得独立会审意见');
      pivot.verdict = result.verdict;
      pivot.review = result.review;
      state.pivotChoices = result.choices || {};
      if (result.amendments) state.pivotAmendments = result.amendments;
    } catch (error) {
      pivot.words += error?.code === 'PIVOT_CONFLICT' ? '。' + error.message + '，你可以先按原方案继续'
        : '。这次未取得完整会审意见，你可以先按原方案继续';
    } finally { this.judging.delete(state.request); }
    // Under full autonomy, a consensus local hyperparameter tuning recommendation (no unresolved disputes, no direction pivot or stop,
    // and no unauthorized spending) is applied directly so the human is only interrupted for genuine strategic decisions.
    const machine = state.machine ? this.machineStore.get(state.machine) : null;
    if (this._handsOff() === 'full' && pivot.verdict?.kind === 'tune' && !pivot.review?.items?.some(pendingOpinion) &&
        (!machine?.paid || this._envelopeOk(state, machine))) {
      const r = state.rounds.at(-1);
      pivot.status = 'accepted';
      if (r) {
        r.pivotDecision = '全托管自动采纳无分歧调参建议';
        (r.pivots ??= []).push({ ...pivot });
        r.next = { title: '按会审建议调参', what: pivot.verdict.question };
        if (r.step !== 'decided') r.problems = [...(r.problems || []), pivot.verdict.question];
      }
      state.sinceUser = 0;
      this._log(state, { who: 'app', step: 'pivot', text: '会审一致建议本地调参（无分歧），已自动采纳：' + pivot.verdict.question.slice(0, 120) });
      return false;
    }
    pivot.status = 'asked';
    return true;
  }

  _alreadyChosen() { return Object.assign(new ResearchError('已经选过了'), { status: 409 }); }

  _saveDecision(state, words, who = 'user') {
    const round = state.rounds.at(-1);
    this._log(state, { who, text: words });
    this.save(state);
    if (round) Promise.resolve(this.notes(state.request, round, state)).catch(() => {});
  }

  async decideRoadmapReview(request, item, side) {
    let state = this.get(request);
    let opinion = state?.roadmap?.review?.items?.find(entry => entry.id === item);
    if (!opinion) return false;
    if (state.confirmed || !pendingOpinion(opinion)) throw this._alreadyChosen();
    if (!['planner', 'critic'].includes(side)) throw new ResearchError('没有这条会审选择');
    if (side === 'critic') {
      const amendment = state.roadmapAlternatives?.[item];
      if (!amendment) throw new ResearchError('缺少点评席的可执行方案');
      const proposal = normalizeRoadmap(amendment);
      if (state.roadmap.untested?.length) {
        const before = JSON.stringify([state.roadmap, amendment]);
        await this._claimCheck(state, state.roadmap.review.critic, state.roadmap.untested.map(claim => ({ claim })), proposal);
        state = this.get(request);
        opinion = state?.roadmap?.review?.items?.find(entry => entry.id === item);
        if (!opinion || state.confirmed || !pendingOpinion(opinion)) throw this._alreadyChosen();
        if (before !== JSON.stringify([state.roadmap, state.roadmapAlternatives?.[item]]))
          throw Object.assign(new ResearchError('路线图已更新，请查看最新的方案'), { status: 409 });
      }
      if (!proposal.optimization) delete state.roadmap.optimization;
      delete proposal.comparators;   // 要比的论文只认核对过出处的那几篇
      Object.assign(state.roadmap, proposal);
    }
    opinion.choice = side;
    this.save(state);
    return true;
  }

  async resolvePivotReview(request, item, side) {
    const state = this.get(request);
    const p = state?.pivot;
    const opinion = p?.review?.items.find(i => i.id === item);
    if (!opinion && state?.rounds.some(r => r.pivots?.some(pivot => pivot.review?.items.some(i => i.id === item && i.choice)))) throw this._alreadyChosen();
    if (!opinion || !['planner', 'critic'].includes(side)) throw new ResearchError('没有这条会审选择');
    if (p.status !== 'asked' || opinion.choice) throw this._alreadyChosen();
    if (!pendingOpinion(opinion)) throw new ResearchError('这条意见不用选择');
    if (side === 'critic') {
      const amendment = state.pivotAmendments?.[item];
      const alternative = amendment ? this.manager.applyPivotAmendment(state, amendment) : state.pivotChoices?.[item];
      if (!alternative) throw new ResearchError('缺少点评席的可执行方案');
      p.verdict = alternative;
    }
    opinion.choice = side;
    this._saveDecision(state, '会审分歧已选' + (side === 'critic' ? '点评席' : '规划') + '的方案');
    return { ok: true };
  }

  async decidePivot(request, id, approve) {
    const state = this.get(request);
    const p = state?.pivot;
    if (typeof approve !== 'boolean' || !p) throw new ResearchError('请检查要处理的研究建议');
    if (p.id !== id || p.status !== 'asked') throw this._alreadyChosen();
    if (p.review?.items?.some(pendingOpinion)) throw new ResearchError('请先选定有分歧的会审意见');
    if (approve && !p.verdict) throw new ResearchError('没有完整的会审建议，可以先按原方案继续');
    const r = state.rounds.at(-1);
    p.status = approve ? 'accepted' : 'declined';
    r.pivotDecision = approve ? '用户同意规划建议' : '用户选择继续';
    (r.pivots ??= []).push({ ...p });
    state.ask = null;
    if (approve && ['floor', 'survey'].includes(p.verdict.kind)) {
      state.pivotTransfer = { id };
      this._saveDecision(state, r.pivotDecision);
      await this.recoverPivot(request);
    } else {
      if (approve && p.verdict.kind==='room') this.manager?.roomPivot?.(state,p);
      if (approve && p.verdict.kind === 'stop') state.pivotStop = true;
      if (approve && p.verdict.kind === 'tune') {
        r.next = { title: '按会审建议调参', what: p.verdict.question };
        if (r.step !== 'decided') r.problems = [...(r.problems || []), p.verdict.question];
        state.sinceUser = 0;
      }
      state.resumeAfterDecision = true;
      this._saveDecision(state, r.pivotDecision);
      this.resume(request);
    }
    return { ok: true };
  }

  // The receipt can arrive after a crash, or after a quick handoff. The lower-floor request uses the pivot id as its stable key.
  recoverPivot(request) {
    return this.deliveries.run(request, () => this._deliverPivot(request));
  }

  async _deliverPivot(request) {
    for (;;) {
      const state = this.get(request);
      const t = state?.pivotTransfer;
      if (!t || t.floor || (t.attempts || 0) >= 2) return;
      if (t.retryAt > this.now()) {
        await pause(Math.min(1000, t.retryAt - this.now()));
        if (this.get(request)?.pivotTransfer?.id !== t.id) return;
      }
      try {
        const receipt = await this.manager.reopenPivot(state, state.pivot);
        const fresh = this.get(request);
        if (fresh?.pivotTransfer?.id !== t.id) return;
        if (!receipt?.floor) throw new ResearchError('未收到补单回执');
        fresh.pivotTransfer = { id: t.id, floor: receipt.floor, request: receipt.request || null };
        fresh.ask = { kind: 'transfer', words: this._askWords(fresh, 'transfer') };
        fresh.status = 'waiting';
        this.save(fresh);
        return;
      } catch {
        const fresh = this.get(request);
        if (fresh?.pivotTransfer?.id !== t.id) return;
        const transfer = fresh.pivotTransfer;
        transfer.attempts = (transfer.attempts || 0) + 1;
        transfer.retryAt = this.now() + Math.min(1000, this.pollMs);
        transfer.error = '已记住你的选择，补单还没有送达，请重试投递';
        fresh.ask = { kind: 'stuck', words: transfer.error };
        fresh.status = 'waiting';
        this.save(fresh);
        if (transfer.attempts >= 2) this.onEvent('research:ask', { request, ask: fresh.ask });
      }
    }
  }

  cancelTransfer(request, id) {
    const state = this.get(request);
    if (state?.pivotTransfer?.id !== id) return false;
    delete state.pivotTransfer;
    state.ask = null;
    state.pivot.status = 'declined';
    const r = state.rounds.at(-1);
    r.pivotDecision = '用户选择继续';
    const entry = r.pivots?.find(p => p.id === id);
    if (entry) entry.status = 'declined';
    state.resumeAfterDecision = true;
    this._saveDecision(state, r.pivotDecision);
    this.resume(request);
    return true;
  }

  resumePivot(request, id, conclusion) {
    const state = this.get(request);
    if (state?.pivotTransfer?.id !== id) return false;
    const handoff = text(conclusion, WORDS, '楼层交接结论');
    if (!handoff) throw new ResearchError('请等补单交回新结论');
    const p = state.pivot;
    const n = (state.cycleStarts?.at(-1)?.n || 1) + 1;
    const top = direction.winner(state.rounds, state.roadmap.thresholds, state.protocol, state);
    const source = state.rounds.find(r => r.n === top?.round);
    const title = '第 ' + n + ' 个大循环' + (source ? '，接着第 ' + source.n + ' 轮的最好结果' : '，继续验证');
    const plan = { title, what: '本次补单结论：' + handoff };
    (state.cycleStarts ??= []).push({ n, pivot: id, reason: p.verdict.reason, verdict: p.verdict, review: p.review });
    state.roadmap.notes = [state.roadmap.notes, title + '。' + plan.what].filter(Boolean).join('\n');
    const r = state.rounds.at(-1);
    if (r.step !== 'decided') {
      // Expert-required retries retain their measurements and findings, and never count as a passing experiment.
      r.step = 'decided'; r.passed = false;
    }
    r.next = plan;
    delete state.pivotTransfer;
    delete state.pivotLatch;
    delete state.cycleResume;
    if (source) {
      state.cycleResume = { n: source.n, commit: source.change?.commit || null, imported: Boolean(source.imported),
        checkpoint: source.checkpoint || null, config: source.config || null, machine: source.run?.config?.id || null };
      if (source.run?.config?.sourceFolder) state.cycleResume.sourceFolder = source.run.config.folder;
      if (source.imported && state.resume?.n === source.n) state.cycleResume.remote = state.resume.remote;
      if (!state.cycleResume.sourceFolder && !source.imported && source.checkpoint && state.rounds.some(r => r.n > source.n &&
          r.checkpoint === source.checkpoint && r.run?.config?.id === source.run?.config?.id)) {
        state.cycleResume.reusedCheckpoint = true;
        state.cycleCommandNeeded = true;
      }
      for (const field of ['checkpoint', 'config']) {
        const reference = state.cycleResume.remote?.[field] || state.cycleResume[field];
        if (Boolean(reference) !== state.roadmap.train.includes('{' + field + '}')) state.cycleCommandNeeded = true;
      }
      if (!state.cycleResume.checkpoint && !state.cycleResume.remote?.checkpoint) state.roadmap.notes += '。该轮没有登记权重文件。';
    }
    state.ask = null;
    state.sinceUser = 0;
    state.resumeAfterDecision = true;
    this._saveDecision(state, title + '。' + plan.what, 'app');
    this.resume(request);
    return true;
  }

  async _finish(state, why) {
    if (state.early) throw new ResearchError('等调研定稿并核对后再交付');
    const accepted = state.rounds.filter(acceptedRound);
    if ((this.manager?.inspect || state.rounds.some(direction.rejected)) && !accepted.some(r=>!r.imported)) {
      throw new ResearchError(state.rounds.some(direction.rejected) && !this.manager?.inspect
        ? '还没有通过独立复核的一轮结果。可以暂停训练，或完成本轮复核后交付。'
        : '还没有经过专家验收的一轮结果。可以暂停训练，或完成本轮复核后交付。');
    }
    if (state.pivotTransfer || ['asked', 'judging'].includes(state.pivot?.status)) {
      state.pivot.status = 'declined';
      delete state.pivotTransfer;
      this._log(state, { who: 'user', text: '结束研究，已收起研究方向待办' });
    }
    if (state.ablation?.status === 'running' && ablations.missingVariants(state.ablation).length) state.ablation.status = 'incomplete';
    const delivery = handoff({ ...state, rounds: accepted });
    delivery.method = require('./research-method').ledger({ ...state, rounds: state.rounds.filter(r => !r.basisChanged) });
    const doneAt = this.now();
    let ws;
    try { ws = this.workspaceFor?.(state.request); if (!ws?.exists?.()) ws = null; }
    catch { ws = null; }
    const snapshot = await paperRepro.captureResearchRepro({ state: { ...state, doneAt, handoff: delivery }, accepted, ws,
      machine: this.machineStore?.get(state.machine), readTrials: attempt => {
        try { return JSON.parse(fs.readFileSync(this._trialsFile(state.request, attempt), 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      } });
    const file = this.reproFile(state.request);
    const serialized = JSON.stringify(snapshot);
    require('./redaction').assertArchiveClean(new Map([['snapshot.json', serialized]]));
    fs.mkdirSync(this.dir, { recursive: true });
    writeStateJson(file, snapshot);
    const { totalRuns, totalElapsedMs } = snapshot.environment.computeSummary;
    Object.assign(state, { status: 'done', publicationPending: true, ask: null, doneAt, handoff: delivery });
    state.repro = { schema: 1, file: path.basename(file), sha256: crypto.createHash('sha256').update(serialized).digest('hex'),
      frozenAt: snapshot.frozenAt, winnerRound: snapshot.winner?.round ?? null, patchStatus: snapshot.codePatch.status, totalRuns, totalElapsedMs };
    this._log(state, { who: 'app', text: '这一层做完了：' + why });
    this.save(state);
    return this._publish(state);
  }

  _publish(state) {
    return this.publications.run(state.request, async () => {
      if (!state.handoff) throw new ResearchError('找不到已登记的研究交接包，请核对这轮的本地记录');
      // An earlier version could persist a rejected winner just before delivering it. Recheck the pending handoff on recovery.
      const winner = state.rounds.find(r => r.n === state.handoff.best?.n);
      if (winner && direction.rejected(winner)) {
        delete state.publicationPending;
        delete state.handoff;
        delete state.doneAt;
        state.status = 'waiting';
        state.ask = { kind: 'stuck', words: '原交接包引用了仍待复核的第 ' + winner.n + ' 轮，已暂停交付。' };
        this.save(state);
        this.onEvent('research:ask', { request: state.request, ask: state.ask });
        return;
      }
      await this.finished(state.request, state.handoff, handoffText(state.handoff));
      const published = this.get(state.request) || state;
      published.status = 'done';
      published.ask = null;
      delete published.publicationPending;
      this.save(published);
      this.onEvent('research:done', { request: state.request });
    });
  }
}

module.exports = { freshSeed, conclusionSize, hypothesisOf, componentsOf, isImproving, better, independentSeedCount, envelopeVersion, envelopeValid, Research, ResearchError, nextAction, judge, best, score, handoff, handoffText, parseRoadmap, normalizeRoadmap, parseConclusion, parseVerdict,
  verdictLines, curveLines, curveDiagnosis, thresholdLines, paidWords, rentalQuote, MARKS, STEP_WORDS };
