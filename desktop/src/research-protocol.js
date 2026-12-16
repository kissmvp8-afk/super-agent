'use strict';
const registry = require('./protocol-registry');
const { compare, digest, LIMITS } = registry;
function plugin(type) {
  const selected = registry.get(type);
  if (!selected) throw Error('无法识别的实验协议');
  return selected;
}
function confirm(input) { return plugin(input?.type ?? 'tita-braking-v1').confirm(input); }
function expected(protocol) { return plugin(protocol.type).expected?.(protocol) || []; }
function measure(protocol, raw, thresholds = [], runSeed) { return plugin(protocol.type).measure(protocol, raw, thresholds, runSeed); }
function manifest(protocol, attempts) { return protocol ? plugin(protocol.type).manifest(protocol, attempts) : null; }

// Domain-agnostic statistical soundness check for any ML / CV / NLP / systems / robotics experiment:
// verifies multi-seed replication (>= 3 seeds), computes mean / sample std / 95% CI, and flags potential overfitting or data leakage.
// declaredSeeds: how many seeds a number the script already summed up stands for (it wrote "seeds": [...] but no row per seed).
function checkStatisticalSoundness(runs = [], { metric = 'score', minSeeds = 3, maxTrainEvalGap = 0.25, declaredSeeds = 0 } = {}) {
  const numeric = v => (typeof v === 'number' || (typeof v === 'string' && v.trim())) && Number.isFinite(Number(v));
  const rows = Array.isArray(runs) ? runs : [];
  const valid = rows.filter(r => r && numeric(r[metric]));
  const warnings = [];
  if (!valid.length) return { ok: false, n: 0, uniqueSeeds: 0, mean: null, std: null, ci95: null, warnings: ['没有有效实测数据'] };
  if (valid.length < rows.length) warnings.push('部分实验缺少有效实测值');
  const bySeed = new Map();
  for (const r of valid) {
    if (!numeric(r.seed) || !Number.isInteger(Number(r.seed))) continue;
    const seed = Number(r.seed);
    if (!bySeed.has(seed)) bySeed.set(seed, []);
    bySeed.get(seed).push(Number(r[metric]));
  }
  if (valid.some(r => !numeric(r.seed) || !Number.isInteger(Number(r.seed)))) warnings.push('部分实验没有可核对的随机种子');
  if (bySeed.size < minSeeds && declaredSeeds >= minSeeds)
    warnings.push('这个指标是 ' + declaredSeeds + ' 个种子汇总后的值，没有每个种子各自的数值，算不出方差和置信区间（评估脚本在 metrics.json 的 runs 里逐个种子写出即可）');
  else if (bySeed.size < minSeeds) warnings.push('随机种子数偏少（仅 ' + bySeed.size + ' 个，建议至少 ' + minSeeds + ' 个独立随机种子以评估方差）');
  const average = xs => xs.reduce((a,b) => a + b, 0) / xs.length;
  const means = [...bySeed.values()].map(average);
  const mean = means.length ? average(means) : average(valid.map(r => Number(r[metric])));
  const std = means.length > 1 ? Math.sqrt(means.reduce((sum,v) => sum + (v - mean) ** 2, 0) / (means.length - 1)) : null;
  // Two-sided 95% Student-t critical values by degrees of freedom, conservative between tabulated bounds.
  const critical = [0,12.706,4.303,3.182,2.776,2.571,2.447,2.365,2.306,2.262,2.228,2.201,2.179,2.160,2.145,2.131,2.120,2.110,2.101,2.093,2.086,2.080,2.074,2.069,2.064,2.060,2.056,2.052,2.048,2.045,2.042];
  const ci95 = std === null ? null : critical[Math.min(30, means.length - 1)] * std / Math.sqrt(means.length);
  const overfit = valid.filter(r => numeric(r.train) && numeric(r.eval) && Math.abs(Number(r.train) - Number(r.eval)) > maxTrainEvalGap);
  if (overfit.length) warnings.push('检测到 ' + overfit.length + ' 组实验存在明显的训练/验证指标鸿沟（可能过拟合或数据分布漂移）');
  const suspiciousPerfect = valid.filter(r => Number(r[metric]) === 1.0 && /acc|auc|f1|exact/i.test(metric));
  if (suspiciousPerfect.length) {
    warnings.push('指标达到 1.00，请排查是否存在训练/测试集数据泄露（Data Leakage）');
  }
  return {
    ok: warnings.length === 0,
    n: valid.length,
    uniqueSeeds: bySeed.size,
    ...(declaredSeeds > bySeed.size ? { declaredSeeds } : {}),
    mean: Number(mean.toFixed(6)),
    std: std == null ? null : Number(std.toFixed(6)),
    ci95: ci95 == null ? null : Number(ci95.toFixed(6)),
    // each seed's own value (the mean of its runs when a seed ran more than once), so a summary can show them one by one
    perSeed: [...bySeed].slice(0, 40).map(([seed, xs]) => ({ seed, value: Number(average(xs).toFixed(6)), runs: xs.length })),
    warnings,
  };
}

// Two-sided p-value of Student's t: I_{df/(df+t²)}(df/2, 1/2), the regularized incomplete beta (Numerical Recipes betacf).
function logGamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5, ser = 1.000000000190015;
  tmp -= (x + 0.5) * Math.log(tmp);
  for (const v of c) ser += v / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betaFraction(a, b, x) {
  const tiny = 1e-30;
  let c = 1, d = 1 - (a + b) * x / (a + 1);
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 200; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
    d = 1 + aa * d; if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-12) break;
  }
  return h;
}
function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? front * betaFraction(a, b, x) / a : 1 - front * betaFraction(b, a, 1 - x) / b;
}
function studentTwoSided(t, df) {
  if (!Number.isFinite(t) || !(df > 0)) return null;
  return incompleteBeta(df / 2, 0.5, df / (df + t * t));
}

// Welch's two-sided interval for the signed treatment minus baseline difference.
function welchInterval(delta, se, df) {
  if (se === 0) return [delta, delta];
  let lo = 0, hi = 1;
  while (studentTwoSided(hi, df) > 0.05) hi *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (studentTwoSided(mid, df) > 0.05) lo = mid;
    else hi = mid;
  }
  return [delta - hi * se, delta + hi * se];
}
function welchCI95(baseline, treatment) {
  return compareAgainstBaseline(baseline, treatment).ci95;
}
function adjustedPValues(values, fdr) {
  const result = Array(values.length).fill(null);
  const sorted = values.map((p, index) => ({ p, index }))
    .filter(({ p }) => Number.isFinite(p) && p >= 0 && p <= 1).sort((a, b) => a.p - b.p);
  const m = sorted.length;
  let bound = fdr ? 1 : 0;
  for (let k = 0; k < m; k++) {
    const i = fdr ? m - 1 - k : k;
    const { p, index } = sorted[i];
    bound = fdr ? Math.min(bound, m * p / (i + 1)) : Math.min(1, Math.max(bound, (m - i) * p));
    result[index] = bound;
  }
  return result;
}
function holmBonferroni(pValues = []) { return adjustedPValues(pValues, false); }
function benjaminiHochberg(pValues = []) { return adjustedPValues(pValues, true); }

function checkControls(controls) {
  if (controls === undefined) return { ok: true, passed: 0, failed: [] };
  const rows = Array.isArray(controls) ? controls : [null];
  const failed = [];
  for (const [i, c] of rows.entries()) {
    if (!['positive', 'negative'].includes(c?.kind) || c.passed !== true)
      failed.push(typeof c?.name === 'string' ? c.name.slice(0, 80) : '对照 ' + (i + 1));
  }
  return { ok: !failed.length, passed: rows.length - failed.length, failed };
}

function aggregateReplicates(samples, key) {
  const rows = Array.isArray(samples) ? samples : [];
  const entityOf = row => row?.entityId ?? row?.subjectId ?? row?.biologicalReplicate;
  const identified = rows.some(row => entityOf(row) != null);
  const groups = new Map();
  let usable = 0;
  const mean = values => values.reduce((sum, x) => sum + x, 0) / values.length;
  for (const row of rows) {
    const value = row?.metrics?.[key] ?? row?.[key];
    if (!Number.isFinite(value)) continue;
    const seed = Number.isSafeInteger(row.seed) ? row.seed : null;
    const id = identified ? entityOf(row) : seed;
    if (identified && !(typeof id === 'string' && id.trim() || Number.isSafeInteger(id))) continue;
    if (!groups.has(id)) groups.set(id, new Map());
    const bySeed = groups.get(id);
    if (!bySeed.has(seed)) bySeed.set(seed, []);
    bySeed.get(seed).push(value);
    usable++;
  }
  // Equal weight per entity, then equal weight per seed within that entity.
  const values = [...groups.values()].map(seeds => mean([...seeds.values()].map(mean)));
  const independentN = values.length;
  return { independentN, totalRows: rows.length, technicalCollapseCount: usable - independentN,
    omittedRows: rows.length - usable, values, mean: independentN ? mean(values) : null,
    warning: rows.length > independentN ? '技术重复或未标明实体的记录不能增加独立样本量' : null };
}

// Welch's two-sample comparison against baseline: returns mean delta, % gain, Cohen's d, Welch t, two-sided p-value, and verdict.
function compareAgainstBaseline(baselineValues = [], treatmentValues = [], { lowerIsBetter = false, preciseP = false } = {}) {
  const numbers = values => (Array.isArray(values) ? values : [])
    .filter(v => typeof v === 'number' || (typeof v === 'string' && v.trim())).map(Number).filter(Number.isFinite);
  const b = numbers(baselineValues), t = numbers(treatmentValues);
  if (!b.length || !t.length) return { ok: false, ci95: null, verdict: '缺少基线或实验组样本，无法检验显著性', significant: false };
  const mean = (arr) => arr.reduce((a, v) => a + v, 0) / arr.length;
  const variance = (arr, m) => arr.length > 1 ? arr.reduce((a, v) => a + (v - m) ** 2, 0) / (arr.length - 1) : 0;
  const mb = mean(b), mt = mean(t);
  const vb = variance(b, mb), vt = variance(t, mt);
  const delta = mt - mb;
  const improvement = lowerIsBetter ? -delta : delta;
  const relPct = Math.abs(mb) > 1e-12 ? (improvement / Math.abs(mb)) * 100 : null;
  const pooledSd = Math.sqrt(((b.length - 1) * vb + (t.length - 1) * vt) / Math.max(1, b.length + t.length - 2));
  const cohenD = pooledSd > 1e-12 ? improvement / pooledSd : null;
  const se = Math.sqrt(vb / b.length + vt / t.length);
  let tStat = null, pValue = null, ci95 = b.length >= 2 && t.length >= 2 && se === 0 ? [delta, delta] : null;
  if (b.length >= 2 && t.length >= 2 && se > 0) {
    tStat = delta / se;
    // Welch–Satterthwaite degrees of freedom, then the exact Student t tail. With two or three seeds a normal
    // approximation calls far too many differences "significant".
    const dfNum = (vb / b.length + vt / t.length) ** 2;
    const dfDen = (vb / b.length) ** 2 / (b.length - 1) + (vt / t.length) ** 2 / (t.length - 1);
    const df = dfDen > 0 ? dfNum / dfDen : (b.length + t.length - 2);
    pValue = Math.min(1, Math.max(0, studentTwoSided(tStat, df)));
    ci95 = welchInterval(delta, se, df);
  }
  const significant = pValue != null ? pValue < 0.05 : false;
  const direction = improvement > 0 ? '提升' : improvement < 0 ? '退步' : '持平';
  const verdict = pValue == null
    ? '单次样本对比（' + direction + ' ' + Number(Math.abs(delta).toFixed(4)) + '），至少各需 2 个随机种子才能检验统计显著性'
    : significant
      ? '统计显著' + direction + '（p=' + Number(pValue.toFixed(4)) + (cohenD != null ? '，Cohen\'s d=' + Number(cohenD.toFixed(2)) : '') + '）'
      : '差异未达到统计显著（p=' + Number(pValue.toFixed(4)) + '，可能属于随机波动）';
  return {
    ok: true,
    ci95,
    nBaseline: b.length,
    nTreatment: t.length,
    baselineMean: Number(mb.toFixed(6)),
    treatmentMean: Number(mt.toFixed(6)),
    delta: Number(delta.toFixed(6)),
    improvement: Number(improvement.toFixed(6)),
    relPct: relPct == null ? null : Number(relPct.toFixed(2)),
    cohenD: cohenD == null ? null : Number(cohenD.toFixed(4)),
    tStat: tStat == null ? null : Number(tStat.toFixed(4)),
    pValue: pValue == null || preciseP ? pValue : Number(pValue.toFixed(6)),
    significant,
    verdict,
  };
}

// Independent samples of one metric: one value per distinct training seed (repeats of a seed are averaged first).
// Runs without a recorded seed cannot be told apart, so together they count as a single sample, and only when no
// run carries a seed at all. Order never matters.
function independentValues(trials = [], key) {
  const bySeed = new Map(), unseeded = [];
  for (const t of Array.isArray(trials) ? trials : []) {
    const v = Number(t?.metrics?.[key]);
    if (t?.metrics?.[key] == null || !Number.isFinite(v)) continue;
    if (Number.isInteger(t?.seed)) (bySeed.get(t.seed) || bySeed.set(t.seed, []).get(t.seed)).push(v);
    else unseeded.push(v);
  }
  const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
  if (bySeed.size) return [...bySeed.keys()].sort((a, b) => a - b).map(seed => avg(bySeed.get(seed)));
  return unseeded.length ? [avg(unseeded)] : [];
}

// The comparison in words a newcomer can act on: better / worse / can't tell yet (and how many more runs would help).
// `own` ({ before, after, lowerIsBetter }): the metric's own number in round 0 and this round, given when the test compared the seeds'
// values of another number (cmp.perSeedOf, e.g. the lowest seed's return tested on each seed's return): the label's change is then
// the metric's own, and the per-seed means' change is named as such (12th CartPole run: 「最低种子回报…约 +14%」 was the mean's +14%,
// the lowest seed went 188.4 → 493.8).
function plainComparison(cmp, label = '主要指标', { own = null } = {}) {
  if (!cmp?.ok) return null;
  const pctOf = x => x == null || !Number.isFinite(x) ? '' : '约 ' + (x > 0 ? '+' : '') + Number(x.toFixed(1)) + '%';
  const pct = cmp.relPct == null ? '' : '（' + pctOf(cmp.relPct) + '）';
  const p = cmp.pValue == null ? '' : cmp.pValue < 0.001 ? 'p<0.001' : 'p=' + Number(cmp.pValue.toFixed(3));
  const counts = '第 0 轮有 ' + cmp.nBaseline + ' 个独立种子，这一轮有 ' + cmp.nTreatment + ' 个';
  const dirOf = x => x > 0 ? '比第 0 轮好' : x < 0 ? '比第 0 轮差' : '和第 0 轮一样';
  const dir = dirOf(cmp.improvement);
  let lead = label + dir + pct, unsureLead = label + '看着' + dir + pct;
  const b = Number(own?.before), a = Number(own?.after);
  if (cmp.perSeedOf && own && own.before != null && own.after != null && Number.isFinite(b) && Number.isFinite(a)) {
    const gain = own.lowerIsBetter ? b - a : a - b;
    const num = v => String(Math.abs(v) >= 100 ? +v.toFixed(1) : +v.toPrecision(4));
    const ownPct = Math.abs(b) > 1e-12 ? pctOf(gain / Math.abs(b) * 100) : '';
    const mean = cmp.improvement > 0 ? '平均好' : cmp.improvement < 0 ? '平均差' : '平均一样';
    lead = unsureLead = label + dirOf(gain) + '（' + num(b) + ' → ' + num(a) + (ownPct ? '，' + ownPct : '') + '）；逐个种子比，' + mean
      + (cmp.relPct == null || !cmp.improvement ? '' : '约 ' + Number(Math.abs(cmp.relPct).toFixed(1)) + '%');
  }
  if (cmp.pValue == null && cmp.summed) {
    // one side only reported a number summed up over its seeds: running more seeds the same way would not help
    const side = (n, name) => n > 1 ? name + '只给了 ' + n + ' 个种子汇总后的一个数' : '';
    const sides = [side(cmp.summed.baseline, '第 0 轮'), side(cmp.summed.treatment, '这一轮')].filter(Boolean).join('，');
    return { tone: 'unsure', moreSeeds: 0,
      words: lead + '，但' + sides + '，没有每个种子各自的数值，分不清是方法起作用还是运气。让评估脚本在指标 JSON 的 runs 里逐个种子写出数值，就能判断。' };
  }
  if (cmp.pValue == null) {
    const more = Math.max(0, 2 - cmp.nTreatment) + Math.max(0, 2 - cmp.nBaseline);
    return { tone: 'unsure', moreSeeds: Math.max(2, more),
      words: lead + '，但' + counts + '（同一种子重复测、没记种子的都只算一个），还分不清是方法起作用还是运气。两边各用至少 2 个不同的种子才能判断。' };
  }
  if (cmp.significant && cmp.improvement > 0)
    return { tone: 'better', moreSeeds: 0, words: lead + '，' + counts + '，结果一致，不像是运气（' + p + '）。' };
  if (cmp.significant && cmp.improvement < 0)
    return { tone: 'worse', moreSeeds: 0, words: lead + '，' + counts + '，确实退步了（' + p + '）。' };
  return { tone: 'unsure', moreSeeds: cmp.nTreatment < 5 ? 2 : 0,
    words: unsureLead + '，但' + counts + '，起伏较大，还不能确定（' + p + '）。' + (cmp.nTreatment < 5 ? '再换种子多跑两次会更清楚。' : '可能本来就没有实质差别。') };
}

// Generates deterministic per-seed commands so a single code commit can be replicated across N random seeds.
function planMultiSeedBatch(baseCommand, seeds = [0, 1, 2], { envVar = 'SUPER_AGENT_SEED', placeholder = '{seed}' } = {}) {
  const cmd = String(baseCommand || '').trim();
  if (!cmd || /[\r\n]/.test(cmd)) throw new Error('训练或评估命令不能为空或包含换行');
  const uniqueSeeds = [...new Set((Array.isArray(seeds) ? seeds : [0, 1, 2]).map(Number).filter(Number.isInteger))].slice(0, 10);
  if (!uniqueSeeds.length) throw new Error('请至少提供一个整数随机种子');
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(envVar)) throw new Error('种子环境变量名无效');
  return uniqueSeeds.map((seed) => ({
    seed,
    command: cmd.includes(placeholder) ? cmd.replaceAll(placeholder, String(seed)) : envVar + '=' + seed + ' ' + cmd,
  }));
}

// Structured leave-one-out ablation matrix generator for rigorous mechanism attribution.
function planAblationMatrix(fullName = 'Full Method', components = [], { controlVars = [] } = {}) {
  const cleanComps = [...new Set((Array.isArray(components) ? components : []).map((c) => String(c || '').trim()).filter(Boolean))].slice(0, 12);
  const controls = (Array.isArray(controlVars) ? controlVars : []).map((c) => String(c || '').trim()).filter(Boolean);
  return [
    { id: 'A0', variant: String(fullName || 'Full Method').trim(), disabled: [], controls, role: 'full' },
    ...cleanComps.map((comp, i) => ({
      id: 'A' + (i + 1),
      variant: 'w/o ' + comp,
      disabled: [comp],
      controls,
      role: 'ablation',
      expectation: '移除「' + comp + '」后核心指标应出现可测回落，以证明该组件贡献',
    })),
  ];
}

// Explicit falsifiable scientific hypothesis ledger entry linking survey gaps to controlled experiments.
function registerHypothesis({ claim, mechanism = '', controlVars = [], expectedOutcome = '', falsificationRule = '', gapRef = '' } = {}) {
  const c = String(claim || '').trim();
  const f = String(falsificationRule || '').trim();
  if (!c) throw new Error('科学假设必须写明核心主张（claim）');
  if (!f) throw new Error('科学假设必须写明可证伪判据（falsificationRule）');
  const id = 'H-' + digest([c, mechanism, f]).slice(0, 8);
  return {
    id,
    claim: c.slice(0, 400),
    mechanism: String(mechanism || '').trim().slice(0, 400),
    controlVars: (Array.isArray(controlVars) ? controlVars : []).map((v) => String(v || '').trim()).filter(Boolean).slice(0, 12),
    expectedOutcome: String(expectedOutcome || '').trim().slice(0, 300),
    falsificationRule: f.slice(0, 300),
    gapRef: String(gapRef || '').trim().slice(0, 200),
    status: 'registered',
    createdAt: Date.now(),
  };
}

module.exports = {
  confirm, compare, measure, manifest, expected, digest,
  checkStatisticalSoundness, compareAgainstBaseline, studentTwoSided, plainComparison, independentValues, planMultiSeedBatch, planAblationMatrix, registerHypothesis,
  LIMITS, welchCI95, welchInterval, adjustedPValues, holmBonferroni, benjaminiHochberg, checkControls, aggregateReplicates,
};
