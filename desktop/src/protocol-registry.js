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
  const seeds = input.trainingSeeds;
  if (seeds !== undefined && (!Array.isArray(seeds) || seeds.length > 5 || !seeds.includes(input.trainingSeed) ||
      !seeds.every(Number.isSafeInteger) || new Set(seeds).size !== seeds.length)) throw Error('请核对预先指定的训练种子');
  const plan = {
    type: 'tita-braking-v1',
    ...(seeds ? { trainingSeeds: [...seeds] } : {}),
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
function confirmBenchmark({ models, datasets, evaluationSeeds, trainingSeeds }) {
  for (const labels of [models, datasets]) {
    if (!Array.isArray(labels) || !labels.length || labels.length > 160 ||
        !labels.every(token) || new Set(labels).size !== labels.length)
      throw Error('请分别填写简短、不重复的模型和数据集标识');
  }
  if (!Array.isArray(evaluationSeeds) || !evaluationSeeds.length || models.length * datasets.length * evaluationSeeds.length > 160)
    throw Error('请填写评测种子，模型、数据集与评测种子的组合总数不能超过 160');
  // The list control returns strings. Normalize before checking uniqueness and hashing the frozen plan.
  const seeds = evaluationSeeds.map(v => typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);
  if (!seeds.every(v => Number.isSafeInteger(v) && v >= 0) || new Set(seeds).size !== seeds.length)
    throw Error('评测种子须为不重复的非负整数');
  if (trainingSeeds !== undefined && (!Array.isArray(trainingSeeds) || !trainingSeeds.length || trainingSeeds.length > 5 ||
      !trainingSeeds.every(Number.isSafeInteger) || new Set(trainingSeeds).size !== trainingSeeds.length))
    throw Error('请核对预先指定的训练种子');
  const plan = { type: 'ml-benchmark-v1', models: [...models], datasets: [...datasets], evaluationSeeds: seeds,
    ...(trainingSeeds ? { trainingSeeds: [...trainingSeeds] } : {}), selection: 'first-valid' };
  return { ...plan, id: digest(plan) };
}

const caseKey = ({ checkpoint, initial, mode }) => JSON.stringify([checkpoint, initial, mode]);
function expected(protocol) {
  if (protocol.type === 'groups') return protocol.groups.map((checkpoint) => ({ checkpoint, initial: null, mode: null }));
  // Reuse the register's case key. Training seeds are independent runs, never extra evaluation cases.
  if (protocol.type === 'ml-benchmark-v1') return protocol.models.flatMap(checkpoint =>
    protocol.datasets.flatMap(mode => protocol.evaluationSeeds.map(initial => ({ checkpoint, initial, mode }))));
  return protocol.checkpoints.flatMap((checkpoint) =>
    Array.from({ length: 10 }, (_, i) => ['D', 'S'].map((mode) => ({ checkpoint, initial: i + 1, mode }))).flat()
  );
}
function measure(protocol, raw, thresholds = [], runSeed) {
  if (protocol.type === 'groups' || protocol.type === 'ml-benchmark-v1') {
    let id;
    if (protocol.type === 'groups') {
      id = { checkpoint: token(raw?.group) ? raw.group : 'unknown', initial: null, mode: null, protocol: protocol.id };
      if (!protocol.groups.includes(id.checkpoint)) return { ...id, status: 'missing', reason: '计划外实验组' };
    } else {
      const checkpoint = token(raw?.checkpoint) ? raw.checkpoint : null;
      const mode = token(raw?.group) ? raw.group : null;
      const initial = Number.isSafeInteger(raw?.evaluationSeed) ? raw.evaluationSeed : null;
      id = { checkpoint, initial, mode, protocol: protocol.id, evaluationSeed: initial };
      if (!protocol.models.includes(checkpoint) || !protocol.datasets.includes(mode) || !protocol.evaluationSeeds.includes(initial))
        return { ...id, status: 'missing', reason: '模型、数据集或评测种子与协议不一致' };
      if (protocol.trainingSeeds) {
        id.trainingSeed = Number.isSafeInteger(raw.trainingSeed) ? raw.trainingSeed : null;
        if (!protocol.trainingSeeds.includes(id.trainingSeed) || id.trainingSeed !== runSeed)
          return { ...id, status: 'missing', reason: '训练种子与本次运行不一致' };
      }
    }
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
    if (protocol.type === 'ml-benchmark-v1')
      id.units = Object.fromEntries(thresholds.map(t => [t.key, raw.observations[t.key].unit]));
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
    (protocol.trainingSeeds ? !protocol.trainingSeeds.includes(trainingSeed) || (runSeed !== undefined && trainingSeed !== runSeed) : trainingSeed !== protocol.trainingSeed) ||
    evaluationSeed !== protocol.evaluationSeed
  )
    return missing('检查点、模式、初态或两种种子与协议不一致');
  if (raw.exitCode != null && raw.exitCode !== 0) return { ...id, status: 'error', reason: '运行出错，没有得到有效测量' };
  if (typeof raw.survived !== 'boolean' || typeof raw.taskPass !== 'boolean') return missing('缺少独立的存活或任务判定');
  if (!Array.isArray(raw.samples) || raw.samples.length !== 600) return missing('控制步数不足或多于 600，无法计算窗口均值');
  const rows = new Map(raw.samples.map((r) => [r?.step, r]));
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
      (protocol.type === 'tita-braking-v1' ? Object.keys(LIMITS) : []).map((k) => [
        k,
        measured.length ? Math.max(...measured.map((r) => r.metrics[k])) : null,
      ])
    ),
  };
}

function benchmarkFacts(reg) {
  return reg.rows.flatMap(row => {
    const selected = row.history.find(a => row.chosen != null && a.attempt === row.chosen);
    if (!selected) return [];
    const scope = '模型 ' + row.checkpoint + ' 在 ' + row.mode + ' 上，评测种子 ' + row.initial +
      (selected.trainingSeed == null ? '' : '，训练种子 ' + selected.trainingSeed);
    return Object.entries(selected.metrics).map(([key, value]) => [
      scope + '，' + key + ' 实测为 ' + value + (selected.units?.[key] ? ' ' + selected.units[key] : ''),
      { type: 'measurement', register: reg.protocol, request: reg.request, key, scope, attempt: row.chosen },
    ]);
  });
}

function brakingFacts(reg) {
  const facts = [];
  const addFact = (text, info) => facts.push([text, info]);
  const scope = '本次协议 ' + (reg.scope || '');
  for (const [key, word] of [
        ['survived', '存活'],
        ['taskPassed', '任务通过'],
      ]) {
    addFact(scope + '计划 ' + reg.planned + ' 条轨迹，已测' + word + ' ' + reg[key] + ' 条',
      { type: 'measurement', register: reg.protocol, key, scope, request: reg.request, round: reg.round });
  }
  for (const unit of reg.rows) {
    const a = unit.history.find((h) => unit.chosen != null && h.attempt === unit.chosen);
    if (!a) continue;
    for (const [key, value] of Object.entries(a.metrics || {})) {
      const label =
        scope +
        ' 第 ' +
        a.round +
        ' 轮 ' +
        unit.checkpoint +
        ' ' +
        unit.mode +
        '模式 初态 ' +
        unit.initial +
        ' 的最差窗口均值';
      const unitText = (reg.units && reg.units[key]) || (unit.units && unit.units[key]) || (key === 'W' ? 'rad/s' : key === 'V' ? 'm/s' : '');
      addFact(label + ' ' + key + ' 实测为 ' + value + (unitText ? ' ' + unitText : ''),
        { type: 'measurement', register: reg.protocol, key, scope: label, attempt: a.attempt });
    }
  }
  return facts;
}

function brakingSummary(reg) {
  return Object.entries(reg.checkpoints || {}).map(([id, group]) =>
    id + ' · 计划 ' + group.planned + ' 条、' + group.planned / 2 + ' 对初态，存活 ' + group.survived +
    '，任务通过 ' + group.taskPassed + '，全部指标达标 ' + group.passed);
}

function brakingProof(sentence, reg, bindings, selected) {
  const survival = /存活|surviv/i.test(sentence), task = /任务通过|任务达标/.test(sentence);
  const stopping = /停车|刹车|制动|达标|通过/.test(sentence);
  const chosen = selected.map(row => ({ row, attempt: row.history.find(a => row.chosen != null && a.attempt === row.chosen) }));
  if (chosen.some(({ row, attempt }) => row.status === 'below' && attempt && ((survival || task)
    ? (survival && !attempt.survived) || (task && !attempt.taskPass)
    : stopping && (attempt.taskPass === false || /指标|达标/.test(sentence)))))
    return 'contradicted';
  const scoped = /^(?:在)?(?:所测|已测|本次|这些|上述|协议内)(?:受控)?(?:初态|轨迹|实验|组|中|下|的|，|\s)*(?:全部|均)(?:存活|任务通过|任务达标)$/;
  if (scoped.test(sentence) && (survival || task) && chosen.length && bindings.some(f => f.register === reg.protocol) &&
      (!survival || bindings.some(f => f.key === 'survived')) && (!task || bindings.some(f => f.key === 'taskPassed')) &&
      chosen.every(({ attempt }) => attempt && (!survival || attempt.survived) && (!task || attempt.taskPass))) return 'supported';
  return null;
}

const plugins = new Map();
function register(plugin) {
  if (!plugin || !token(plugin.id) || plugins.has(plugin.id) ||
      !['confirm', 'measure', 'manifest'].every(key => typeof plugin[key] === 'function'))
    throw Error('协议标识重复或未实现确认、测量和汇总接口');
  plugins.set(plugin.id, Object.freeze({ ...plugin }));
  return plugins.get(plugin.id);
}
const get = id => plugins.get(id === 'cases' ? 'tita-braking-v1' : id);
const list = () => [...plugins.values()];
const matchGoal = goal => list().filter(plugin => plugin.matchGoal?.(goal));
function metadata(plugin) {
  const { id, label, description = '', uiFields = [] } = plugin;
  return { id, label, description, uiFields };
}
register({ id: 'groups', label: '计划要测哪些组', matchGoal: () => true, confirm, expected, measure, manifest,
  runInstructions: '请在 trials 中逐组记录 group 和 observations，保留实测单位、统计口径与精度。',
  uiFields: [{ key: 'groups', label: '实验组（用逗号分开）', kind: 'list', hint: 'baseline, variant-a' }] });
register({ id: 'ml-benchmark-v1', label: '机器学习基准评测',
  matchGoal: goal => /机器学习|深度学习|模型评测|模型对比|分类模型|回归模型|图像分类|目标检测|基准评测|\b(?:ml|machine learning|benchmark|classification|regression|NLP|F1|AUC)\b/i.test(goal || ''),
  description: '固定模型、数据集和评测种子的全部组合，按事前门槛逐项核验，保留首次有效实测。标识请用字母、数字、点、下划线或短横线。',
  runInstructions: '对 models × datasets × evaluationSeeds 每种组合输出一条 trials。checkpoint 填模型标识，group 填数据集标识，evaluationSeed 填整数评测种子。若指定 trainingSeeds，每轮报告与顶层 seed 相同的 trainingSeed。observations 按门槛键记录 type=measurement、数值 value、unit、statistic 和有效小数位 decimals（未经舍入可省略），另在 metrics 报告汇总值。',
  uiFields: [
    { key: 'models', label: '模型（用逗号分开）', kind: 'list', hint: 'baseline, resnet18' },
    { key: 'datasets', label: '数据集及划分（用逗号分开）', kind: 'list', hint: 'cifar10-test, cifar100-test' },
    { key: 'evaluationSeeds', label: '评测种子（用逗号分开）', kind: 'list', hint: '0, 1, 2' },
  ],
  confirm: confirmBenchmark, expected, measure, manifest, paperFacts: benchmarkFacts,
  paperSummary: reg => Object.entries(reg.checkpoints).map(([model, m]) =>
    '模型 ' + model + ' · 数据集与评测种子组合共 ' + m.planned + ' 项，已测 ' + m.measured + ' 项，达标 ' + m.passed + ' 项'),
});
register({ id: 'tita-braking-v1', label: '刹车评测协议', matchGoal: goal => /tita|刹车|制动/i.test(String(goal || '')),
  runInstructions: '窗口为闭区间，步号从零起。trials 每例包含 checkpoint、initial、mode、trainingSeed、evaluationSeed、survived、taskPass 与 samples:[{step,vx,vy,wz}]。速度单位 m/s，角速度 rad/s，独立重复须报告本次实际训练种子。',
  description: '固定 10 对初态、D/S 两种模式，每条 600 步。每个检查点核对存活、任务通过与最差窗口 P、W、MAE。',
  confirm, expected, measure, manifest, paperFacts: brakingFacts, paperSummary: brakingSummary, proofRule: brakingProof,
  descriptiveTitle: words => /^(?:(?:tita|sac|机器人)\s*)?(?:制动|刹车|停车|仿真|控制)(?:研究|评估|实验|协议|方法|分析)?$/i.test(words),
  uiFields: [
    { key: 'checkpoints', label: '检查点（用逗号分开）', kind: 'list', hint: 'model_1000.pt, model_2000.pt' },
    { key: 'trainingSeed', label: '训练种子', kind: 'integer', hint: '42' },
    { key: 'evaluationSeed', label: '评测种子', kind: 'integer', hint: '0' },
    { key: 'stop', target: 'windows', label: '两个停车窗口（步号闭区间）', kind: 'windows', hint: '0-150, 300-450' },
    { key: 'track', target: 'windows', label: '跟踪窗口及目标速度 m/s', kind: 'windows', hint: '151-299=1.0' },
    { key: 'platform', label: '评测平台', choices: [['simulation','仿真'],['hardware','实机']] },
    { key: 'environment', label: '环境', choices: [['controlled','受控'],['external','有外力']] },
  ] });

// These named pure functions are also embedded in the standalone v1 archive verifier.
module.exports = { register, get, list, matchGoal, metadata, compare, digest, LIMITS,
  portable: { expected, measure, manifest } };
