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
  const rows = new Map(raw.samples.map((r) => [r.step, r]));
  if (rows.size !== 600 || [...rows.keys()].some((i) => !Number.isInteger(i) || i < 0 || i >= 600))
    return missing('控制步有重复、缺测或超出范围');
  const windows = [];
  const decimals = raw.decimals;
  if (decimals != null && (!Number.isInteger(decimals) || decimals < 0 || decimals > 15))
    return missing('原始速度的精度不清楚');
  const half = decimals == null ? 0 : 0.5 * 10 ** -decimals;
  for (const win of protocol.windows) {
    const means = [
      { P: 0, W: 0, MAE: 0 },
      { P: 0, W: 0, MAE: 0 },
      { P: 0, W: 0, MAE: 0 },
    ];
    for (let i = win.from; i <= win.to; i++) {
      const r = rows.get(i);
      if (![r?.vx, r?.vy, r?.wz].every(Number.isFinite)) return missing('窗口内有缺测，不能当作零');
      for (const [n, margin] of [-half, 0, half].entries()) {
        const abs = (v) => Math.max(0, Math.abs(v) + margin);
        const point = { P: Math.hypot(abs(r.vx), abs(r.vy)), W: abs(r.wz), MAE: abs(r.vx - (win.target ?? 0)) };
        for (const k of Object.keys(LIMITS)) means[n][k] += (point[k] - means[n][k]) / (i - win.from + 1);
      }
    }
    windows.push({ kind: win.kind, from: win.from, to: win.to, metrics: means[1], lo: means[0], hi: means[2] });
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
  const rows = expected(protocol).map((unit) => {
    const all = attempts.filter((r) => caseKey(r) === caseKey(unit) && r.protocol === protocol.id);
    const byId = new Map();
    let conflict = false;
    for (const row of all) {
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
  const measured = rows.flatMap((r) => (r.chosen == null ? [] : [r.history.find((a) => a.attempt === r.chosen)]));
  const checkpoints = Object.fromEntries(
    [...new Set(rows.map((r) => r.checkpoint))].map((key) => {
      const group = rows.filter((r) => r.checkpoint === key);
      const valid = group.filter((r) => r.chosen != null).map((r) => r.history.find((a) => a.attempt === r.chosen));
      return [
        key,
        {
          planned: group.length,
          measured: valid.length,
          passed: group.filter((r) => r.status === 'passed').length,
          survived: valid.filter((r) => r.survived).length,
          taskPassed: valid.filter((r) => r.taskPass).length,
        },
      ];
    })
  );
  const counts = Object.fromEntries(
    ['passed', 'below', 'error', 'unrun', 'missing'].map((s) => [s, rows.filter((r) => r.status === s).length])
  );
  return {
    protocol: protocol.id,
    type: protocol.type,
    scope: protocol.scope,
    rows,
    counts,
    checkpoints,
    planned: rows.length,
    survived: measured.filter((r) => r.survived).length,
    taskPassed: measured.filter((r) => r.taskPass).length,
    unexpected: attempts
      .filter((a) => a.protocol !== protocol.id || !rows.some((r) => caseKey(r) === caseKey(a)))
      .map((a) => ({ checkpoint: a.checkpoint, mode: a.mode, initial: a.initial, attempt: a.attempt })),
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

module.exports = { confirm, compare, measure, manifest, expected, digest, checkStatisticalSoundness, LIMITS };
