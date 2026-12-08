'use strict';
const { createHash } = require('node:crypto');
const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const LIMITS = { P: 0.04, W: 0.08, MAE: 0.08 };
const UNITS = { 'm/s': ['speed', 1], 'cm/s': ['speed', 0.01], 'rad/s': ['angular', 1] };
const token = (s) => typeof s === 'string' && /^[\w.-]{1,60}$/.test(s);
function compare(sample, threshold) {
  const same = sample.unit === threshold.unit && typeof sample.unit === 'string';
  const from = UNITS[sample.unit] || (same ? ['same', 1] : null),
    to = UNITS[threshold.unit] || (same ? ['same', 1] : null);
  if (
    !from ||
    !to ||
    from[0] !== to[0] ||
    !Number.isFinite(sample.value) ||
    !Number.isFinite(threshold.value) ||
    !['<=', '>='].includes(threshold.op)
  )
    return 'unknown';
  const places = sample.decimals;
  if (places != null && (!Number.isInteger(places) || places < 0 || places > 15)) return 'unknown';
  const half = places == null ? 0 : 0.5 * 10 ** -places;
  const lo = (sample.value - half) * from[1],
    hi = (sample.value + half) * from[1],
    t = threshold.value * to[1];
  return threshold.op === '<='
    ? hi <= t
      ? 'pass'
      : lo > t
        ? 'fail'
        : 'unknown'
    : lo >= t
      ? 'pass'
      : hi < t
        ? 'fail'
        : 'unknown';
}
function confirm(input) {
  if (input?.type === 'groups') {
    if (
      !Array.isArray(input.groups) ||
      !input.groups.length ||
      input.groups.length > 160 ||
      input.groups.some((g) => !token(g)) ||
      new Set(input.groups).size !== input.groups.length
    )
      throw Error('实验组名称须简短且不能重复');
    const plan = { type: 'groups', groups: [...input.groups], selection: 'first-valid' };
    return { ...plan, id: digest(plan) };
  }
  if (
    !input ||
    !Array.isArray(input.checkpoints) ||
    !input.checkpoints.length ||
    input.checkpoints.length > 8 ||
    input.checkpoints.some((c) => !token(c)) ||
    new Set(input.checkpoints).size !== input.checkpoints.length ||
    !Number.isSafeInteger(input.trainingSeed) ||
    !Number.isSafeInteger(input.evaluationSeed)
  )
    throw Error('请分别填写检查点、训练种子和评测种子');
  if (
    !Array.isArray(input.windows) ||
    input.windows.length > 12 ||
    input.windows.filter((w) => w.kind === 'stop').length < 2 ||
    !input.windows.some((w) => w.kind === 'track')
  )
    throw Error('请按原评测脚本填写两个停车窗口和速度跟踪窗口');
  const occupied = new Set();
  const windows = input.windows.map(({ kind, from, to, target }) => {
    if (
      !['stop', 'track'].includes(kind) ||
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      to < from ||
      to >= 600 ||
      (kind === 'track' && !Number.isFinite(target))
    )
      throw Error('窗口须使用 0～599 的闭区间，跟踪窗口要有目标前向速度');
    const id = [kind, from, to].join('/');
    if (occupied.has(id)) throw Error('同一个控制步窗口重复');
    occupied.add(id);
    return kind === 'track' ? { kind, from, to, target } : { kind, from, to };
  });
  const plan = {
    type: 'tita-braking-v1',
    scope: [
      input.platform === 'hardware' ? '实机' : input.platform === 'simulation' ? '仿真' : '',
      input.environment === 'controlled' ? '受控' : input.environment === 'external' ? '外力' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    checkpoints: [...input.checkpoints],
    trainingSeed: input.trainingSeed,
    evaluationSeed: input.evaluationSeed,
    steps: 600,
    windows,
    limits: { ...LIMITS },
    selection: 'first-valid',
  };
  return { ...plan, id: digest(plan) };
}
const caseKey = ({ checkpoint, initial, mode }) => JSON.stringify([checkpoint, initial, mode]);
function expected(protocol) {
  if (protocol.type === 'groups') return protocol.groups.map((checkpoint) => ({ checkpoint, initial: null, mode: null }));
  return protocol.checkpoints.flatMap((checkpoint) =>
    Array.from({ length: 10 }, (_, i) => ['D', 'S'].map((mode) => ({ checkpoint, initial: i + 1, mode }))).flat()
  );
}
function updateMean(mean, count, vx, vy, wz, error) {
  mean.P += (Math.hypot(vx, vy) - mean.P) / count;
  mean.W += (wz - mean.W) / count;
  mean.MAE += (error - mean.MAE) / count;
}
function measure(protocol, raw, thresholds = []) {
  if (protocol.type === 'groups') {
    const id = { checkpoint: token(raw?.group) ? raw.group : 'unknown', initial: null, mode: null, protocol: protocol.id };
    if (!protocol.groups.includes(id.checkpoint)) return { ...id, status: 'missing', reason: '计划外实验组' };
    if (raw.exitCode != null && raw.exitCode !== 0) return { ...id, status: 'error', reason: '运行出错，未得到实测' };
    const metrics = {},
      decisions = [];
    for (const t of thresholds) {
      const item = raw.observations?.[t.key];
      if (item?.type !== 'measurement' || !Number.isFinite(item.value) || (t.statistic && t.statistic !== item.statistic))
        return { ...id, status: 'missing', reason: '缺少该组实测值或指标口径' };
      metrics[t.key] = item.value;
      decisions.push(compare(item, { op: t.op, unit: t.unit, value: t.target }));
    }
    if (!decisions.length || decisions.includes('unknown'))
      return { ...id, status: 'missing', reason: '单位、精度或指标定义不足' };
    return { ...id, status: decisions.includes('fail') ? 'below' : 'passed', metrics };
  }
  if (!raw || typeof raw !== 'object') return { protocol: protocol.id, status: 'missing', reason: '试验记录不是有效数据' };
  const { checkpoint, initial, mode, trainingSeed, evaluationSeed } = raw;
  const id = { checkpoint, initial, mode, trainingSeed, evaluationSeed, protocol: protocol.id };
  const missing = (reason) => ({ ...id, status: 'missing', reason });
  if (
    !protocol.checkpoints.includes(checkpoint) ||
    !Number.isInteger(initial) ||
    initial < 1 ||
    initial > 10 ||
    !['D', 'S'].includes(mode) ||
    trainingSeed !== protocol.trainingSeed ||
    evaluationSeed !== protocol.evaluationSeed
  )
    return missing('检查点、模式、初态或两种种子与协议不一致');
  if (raw.exitCode != null && raw.exitCode !== 0) return { ...id, status: 'error', reason: '运行出错，没有得到有效测量' };
  if (typeof raw.survived !== 'boolean' || typeof raw.taskPass !== 'boolean') return missing('缺少独立的存活或任务判定');
  if (!Array.isArray(raw.samples) || raw.samples.length !== 600) return missing('控制步数不足或多于 600，无法计算窗口均值');
  const rows = new Array(600);
  for (const r of raw.samples) {
    if (!Number.isInteger(r?.step) || r.step < 0 || r.step >= rows.length || rows[r.step])
      return missing('控制步有重复、缺测或超出范围');
    rows[r.step] = r;
  }
  const windows = [];
  const decimals = raw.decimals;
  if (decimals != null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 15))
    return missing('原始速度的精度不清楚');
  const half = decimals == null ? 0 : 0.5 * 10 ** -decimals;
  for (const win of protocol.windows) {
    const metrics = { P: 0, W: 0, MAE: 0 }, lo = { ...metrics }, hi = { ...metrics };
    const target = win.target ?? 0;
    for (let i = win.from; i <= win.to; i++) {
      const r = rows[i];
      if (!r || !Number.isFinite(r.vx) || !Number.isFinite(r.vy) || !Number.isFinite(r.wz))
        return missing('窗口内有缺测，不能当作零');
      const n = i - win.from + 1;
      const x = Math.abs(r.vx), y = Math.abs(r.vy), w = Math.abs(r.wz), error = Math.abs(r.vx - target);
      updateMean(metrics, n, x, y, w, error);
      if (half) {
        updateMean(lo, n, Math.max(0, x - half), Math.max(0, y - half), Math.max(0, w - half), Math.max(0, error - half));
        updateMean(hi, n, x + half, y + half, w + half, error + half);
      }
    }
    windows.push({ kind: win.kind, from: win.from, to: win.to, metrics, lo: half ? lo : { ...metrics }, hi: half ? hi : { ...metrics } });
  }
  const metrics = {},
    bounds = {};
  for (const k of Object.keys(LIMITS)) {
    const relevant = windows.filter((w) => w.kind === (k === 'MAE' ? 'track' : 'stop'));
    metrics[k] = Math.max(...relevant.map((w) => w.metrics[k]));
    bounds[k] = [Math.max(...relevant.map((w) => w.lo[k])), Math.max(...relevant.map((w) => w.hi[k]))];
  }
  const failed = !raw.survived || !raw.taskPass || Object.keys(LIMITS).some((k) => bounds[k][0] > LIMITS[k]);
  const uncertain = Object.keys(LIMITS).some((k) => bounds[k][1] > LIMITS[k]);
  const status = failed ? 'below' : uncertain ? 'missing' : 'passed';
  return {
    ...id,
    status,
    survived: raw.survived,
    taskPass: raw.taskPass,
    metrics,
    windows,
    ...(half ? { bounds } : {}),
    ...(status === 'missing' ? { reason: '舍入区间跨过门槛，请核对原始精度' } : {}),
  };
}
function manifest(protocol, attempts) {
  if (!protocol) return null;
  const units = expected(protocol);
  const attemptsByUnit = new Map(units.map(unit => [caseKey(unit), []]));
  const unexpected = [];
  for (const row of attempts) {
    const group = attemptsByUnit.get(caseKey(row));
    if (group && row.protocol === protocol.id) group.push(row);
    else unexpected.push({ checkpoint: row.checkpoint, mode: row.mode, initial: row.initial, attempt: row.attempt });
  }
  const rows = units.map((unit) => {
    const byId = new Map();
    let conflict = false;
    for (const row of attemptsByUnit.get(caseKey(unit))) {
      if (byId.has(row.attempt) && digest(byId.get(row.attempt)) !== digest(row)) conflict = true;
      else byId.set(row.attempt, row);
    }
    const history = [...byId.values()];
    const selected = history.find((r) => ['passed', 'below'].includes(r.status));
    const last = history.at(-1);
    return {
      ...unit,
      status: conflict ? 'missing' : selected?.status || last?.status || 'unrun',
      chosen: conflict ? null : (selected?.attempt ?? null),
      reason: conflict ? '同一尝试有冲突记录' : selected ? '采用第一份有效实测' : last?.reason || '计划中，尚未运行',
      history,
    };
  });
  const measured = [], groups = new Map();
  const counts = { passed: 0, below: 0, error: 0, unrun: 0, missing: 0 };
  for (const row of rows) {
    if (Object.hasOwn(counts, row.status)) counts[row.status]++;
    if (!groups.has(row.checkpoint)) groups.set(row.checkpoint, { planned: 0, measured: 0, passed: 0, survived: 0, taskPassed: 0 });
    const group = groups.get(row.checkpoint);
    group.planned++;
    if (row.status === 'passed') group.passed++;
    if (row.chosen == null) continue;
    const attempt = row.history.find(a => a.attempt === row.chosen);
    measured.push(attempt);
    group.measured++;
    if (attempt.survived) group.survived++;
    if (attempt.taskPass) group.taskPassed++;
  }
  return {
    protocol: protocol.id,
    type: protocol.type,
    scope: protocol.scope,
    rows,
    counts,
    checkpoints: Object.fromEntries(groups),
    planned: rows.length,
    survived: measured.filter((r) => r.survived).length,
    taskPassed: measured.filter((r) => r.taskPass).length,
    unexpected,
    worst: Object.fromEntries(
      (protocol.type === 'groups' ? [] : Object.keys(LIMITS)).map((k) => [
        k,
        measured.length ? Math.max(...measured.map((r) => r.metrics[k])) : null,
      ])
    ),
  };
}
// Domain-agnostic statistical soundness check for any ML / CV / NLP / systems / robotics experiment:
// verifies multi-seed replication (>= 3 seeds), computes mean / sample std / 95% CI, and flags potential overfitting or data leakage.
function checkStatisticalSoundness(runs = [], { metric = 'score', minSeeds = 3, maxTrainEvalGap = 0.25 } = {}) {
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
  if (bySeed.size < minSeeds) warnings.push('随机种子数偏少（仅 ' + bySeed.size + ' 个，建议至少 ' + minSeeds + ' 个独立随机种子以评估方差）');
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
    mean: Number(mean.toFixed(6)),
    std: std == null ? null : Number(std.toFixed(6)),
    ci95: ci95 == null ? null : Number(ci95.toFixed(6)),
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

// Welch's two-sample comparison against baseline: returns mean delta, % gain, Cohen's d, Welch t, two-sided p-value, and verdict.
function compareAgainstBaseline(baselineValues = [], treatmentValues = [], { lowerIsBetter = false } = {}) {
  const b = (Array.isArray(baselineValues) ? baselineValues : []).map(Number).filter(Number.isFinite);
  const t = (Array.isArray(treatmentValues) ? treatmentValues : []).map(Number).filter(Number.isFinite);
  if (!b.length || !t.length) return { ok: false, verdict: '缺少基线或实验组样本，无法检验显著性', significant: false };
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
  let tStat = null, pValue = null;
  if (b.length >= 2 && t.length >= 2 && se > 1e-12) {
    tStat = delta / se;
    // Welch–Satterthwaite degrees of freedom, then the exact Student t tail. With two or three seeds a normal
    // approximation calls far too many differences "significant".
    const dfNum = (vb / b.length + vt / t.length) ** 2;
    const dfDen = (vb / b.length) ** 2 / (b.length - 1) + (vt / t.length) ** 2 / (t.length - 1);
    const df = dfDen > 0 ? dfNum / dfDen : (b.length + t.length - 2);
    pValue = Math.min(1, Math.max(0, studentTwoSided(tStat, df)));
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
    nBaseline: b.length,
    nTreatment: t.length,
    baselineMean: Number(mb.toFixed(6)),
    treatmentMean: Number(mt.toFixed(6)),
    delta: Number(delta.toFixed(6)),
    improvement: Number(improvement.toFixed(6)),
    relPct: relPct == null ? null : Number(relPct.toFixed(2)),
    cohenD: cohenD == null ? null : Number(cohenD.toFixed(4)),
    tStat: tStat == null ? null : Number(tStat.toFixed(4)),
    pValue: pValue == null ? null : Number(pValue.toFixed(6)),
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
function plainComparison(cmp, label = '主要指标') {
  if (!cmp?.ok) return null;
  const pct = cmp.relPct == null ? '' : '（约 ' + (cmp.relPct > 0 ? '+' : '') + Number(cmp.relPct.toFixed(1)) + '%）';
  const p = cmp.pValue == null ? '' : cmp.pValue < 0.001 ? 'p<0.001' : 'p=' + Number(cmp.pValue.toFixed(3));
  const counts = '第 0 轮有 ' + cmp.nBaseline + ' 个独立种子，这一轮有 ' + cmp.nTreatment + ' 个';
  const dir = cmp.improvement > 0 ? '比第 0 轮好' : cmp.improvement < 0 ? '比第 0 轮差' : '和第 0 轮一样';
  if (cmp.pValue == null) {
    const more = Math.max(0, 2 - cmp.nTreatment) + Math.max(0, 2 - cmp.nBaseline);
    return { tone: 'unsure', moreSeeds: Math.max(2, more),
      words: label + dir + pct + '，但' + counts + '（同一种子重复测、没记种子的都只算一个），还分不清是方法起作用还是运气。两边各用至少 2 个不同的种子才能判断。' };
  }
  if (cmp.significant && cmp.improvement > 0)
    return { tone: 'better', moreSeeds: 0, words: label + dir + pct + '，' + counts + '，结果一致，不像是运气（' + p + '）。' };
  if (cmp.significant && cmp.improvement < 0)
    return { tone: 'worse', moreSeeds: 0, words: label + dir + pct + '，' + counts + '，确实退步了（' + p + '）。' };
  return { tone: 'unsure', moreSeeds: cmp.nTreatment < 5 ? 2 : 0,
    words: label + '看着' + dir + pct + '，但' + counts + '，起伏较大，还不能确定（' + p + '）。' + (cmp.nTreatment < 5 ? '再换种子多跑两次会更清楚。' : '可能本来就没有实质差别。') };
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
  LIMITS,
};
