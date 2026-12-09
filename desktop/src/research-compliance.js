'use strict';
const { freeze } = require('./research-method');
const { checkedPair } = require('./research-design-export');
const flags = ['involvesHuman', 'involvesAnimal', 'involvesSensitivePersonalData', 'involvesHighRiskAlgorithm'];
const note = '立项申报意见函不可替代正式伦理批件，须先取得正式批件号与方案版本号';
const str = (v) => (typeof v === 'string' ? v.trim() : '');
function validateCompliance(input) {
  const c = input ?? {};
  if (typeof c !== 'object' || Array.isArray(c) || flags.some((k) => k in c && typeof c[k] !== 'boolean'))
    throw Error('请逐项确认伦理风险标记');
  const needsApproval = flags.some((k) => c[k] === true);
  const ethics = {
    committee: str(c.ethics?.committee),
    approvalNumber: str(c.ethics?.approvalNumber),
    protocolVersion: str(c.ethics?.protocolVersion),
    isFormalApproval: c.ethics?.isFormalApproval === true,
  };
  const reasons =
    needsApproval &&
    !(ethics.isFormalApproval && ethics.committee && ethics.approvalNumber && ethics.protocolVersion)
      ? [note]
      : [];
  if (c.licenses != null && !Array.isArray(c.licenses)) throw Error('复用资产的许可须为列表');
  const licenses = (c.licenses || []).map((v) => ({
    asset: str(v?.asset),
    spdx: str(v?.spdx),
    role: str(v?.role),
  }));
  const licenseWarnings = licenses
    .filter((l) => /(?:^|[^a-z])(?:a?gpl|nc)(?:[^a-z]|$)|cc-by-nc|non[- ]commercial|research[- ]only/i.test(l.spdx))
    .map((l) => (l.asset || '复用资产') + ' 使用 ' + l.spdx + '，请核对再分发、衍生作品或商业用途的许可条件');
  return {
    ok: !reasons.length,
    blocking: !!reasons.length,
    needsApproval,
    reasons,
    licenseWarnings,
    compliance: { ...Object.fromEntries(flags.map((k) => [k, c[k] === true])), ethics, licenses },
  };
}

// Acklam's approximation followed by one Newton correction using the lower-tail probability.
const poly = (coefficients, x) => coefficients.reduce((sum, a) => sum * x + a, 0);
function normalTail(x) {
  if (x < 7.071067811865475)
    return (
      (Math.exp((-x * x) / 2) *
        poly(
          [
            0.0352624965998911, 0.700383064443688, 6.37396220353165, 33.912866078383, 112.079291497871,
            221.213596169931, 220.206867912376,
          ],
          x
        )) /
      poly(
        [
          0.0883883476483184, 1.75566716318264, 16.064177579207, 86.7807322029461, 296.564248779674,
          637.333633378831, 793.826512519948, 440.413735824752,
        ],
        x
      )
    );
  let fraction = 0;
  for (let k = 32; k; k--) fraction = k / (x + fraction);
  return Math.exp((-x * x) / 2) / (Math.sqrt(2 * Math.PI) * (x + fraction));
}
function normInv(p) {
  if (!(p > 0 && p < 1)) throw Error('概率必须介于零与一之间');
  if (p > 0.5) return -normInv(1 - p);
  if (p === 0.5) return 0;
  let x;
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    x =
      poly(
        [
          -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968,
          2.938163982698783,
        ],
        q
      ) / poly([0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416, 1], q);
  } else {
    const q = p - 0.5,
      r = q * q;
    x =
      (q *
        poly(
          [
            -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716,
            2.506628277459239,
          ],
          r
        )) /
      poly(
        [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572, 1],
        r
      );
  }
  return x - (normalTail(-x) - p) / (Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI));
}
const disclaimer = '正态/大样本近似估算；复杂层次或序贯设计请用 G*Power/R 复核';
function design(input) {
  const { alpha = 0.05, power = 0.8, dropoutRate = 0, allocationRatio = 1, kind } = input;
  if (
    ![alpha, power, dropoutRate, allocationRatio].every(Number.isFinite) ||
    !(
      alpha > 0 &&
      alpha < 1 &&
      power > alpha &&
      power < 1 &&
      dropoutRate >= 0 &&
      dropoutRate < 1 &&
      allocationRatio > 0
    )
  )
    throw Error('请核对双侧 α、功效、脱落率和分配比');
  if (!['two-sample-mean', 'two-sample-proportion', 'correlation'].includes(kind)) throw Error('未知功效设计');
  return { kind, alpha, power, dropoutRate, allocationRatio, za: -normInv(alpha / 2), zb: normInv(power) };
}
function proportionN(p1, p2, ratio, za, zb) {
  const pooled = (p1 + ratio * p2) / (1 + ratio);
  return (
    ((za * Math.sqrt(pooled * (1 - pooled) * (1 + 1 / ratio)) +
      zb * Math.sqrt(p1 * (1 - p1) + (p2 * (1 - p2)) / ratio)) /
      (p2 - p1)) **
    2
  );
}
function estimateSampleSize(input = {}) {
  const { kind, alpha, power, dropoutRate, allocationRatio: ratio, za, zb } = design(input);
  const effect = Math.abs(input.effectSize);
  let n, assumptions;
  if (kind === 'two-sample-proportion') {
    const { p1, p2 } = input;
    if (![p1, p2].every((p) => Number.isFinite(p) && p >= 0 && p <= 1) || p1 === p2)
      throw Error('请输入两个不同的预期比例');
    n = proportionN(p1, p2, ratio, za, zb);
    assumptions = '双侧检验，独立二项样本，合并零假设方差，分配比为第二组/第一组。';
  } else {
    if (!Number.isFinite(input.effectSize) || !(effect > 0) || (kind === 'correlation' && effect >= 1))
      throw Error('请核对预期效应量');
    n =
      kind === 'correlation'
        ? 3 + ((za + zb) / Math.atanh(effect)) ** 2
        : (1 + 1 / ratio) * ((za + zb) / effect) ** 2;
    assumptions =
      kind === 'correlation'
        ? '单队列独立观测对，双侧 Fisher z 检验，零假设相关为零。'
        : '两独立组，共同标准差，双侧检验，效应量为 Cohen d。';
  }
  const perGroup = Math.max(1, Math.ceil(n));
  const groupSizes = kind === 'correlation' ? [perGroup] : [perGroup, Math.ceil(perGroup * ratio)];
  const totalRaw = groupSizes.reduce((a, b) => a + b, 0);
  const totalWithDropout = groupSizes.reduce((sum, v) => sum + Math.ceil(v / (1 - dropoutRate)), 0);
  if (!Number.isSafeInteger(totalWithDropout)) throw Error('样本量超过可精确表示的范围');
  return {
    kind,
    perGroup,
    groupSizes,
    totalRaw,
    totalWithDropout,
    alpha,
    power,
    dropoutRate,
    allocationRatio: ratio,
    assumptions,
    disclaimer,
  };
}
function estimateMDE(input = {}) {
  const { kind, alpha, power, za, zb, allocationRatio: ratio } = design(input),
    n = input.perGroup;
  if (!Number.isSafeInteger(n) || n < (kind === 'correlation' ? 4 : 1)) throw Error('请填写可分析的独立样本数');
  let mde;
  if (kind === 'correlation') mde = Math.tanh((za + zb) / Math.sqrt(n - 3));
  else if (kind === 'two-sample-mean') mde = (za + zb) * Math.sqrt((1 + 1 / ratio) / n);
  else {
    const p1 = input.p1,
      sign = input.direction === 'decrease' ? -1 : 1;
    if (!Number.isFinite(p1) || p1 < 0 || p1 > 1) throw Error('比例反算需填写基线比例 p1');
    let low = 0,
      high = sign > 0 ? 1 - p1 : p1;
    if (!high || proportionN(p1, p1 + sign * high, ratio, za, zb) > n)
      throw Error('当前样本量在所选方向无法检出可行的比例差');
    for (let i = 0; i < 64; i++) {
      const mid = (low + high) / 2;
      if (proportionN(p1, p1 + sign * mid, ratio, za, zb) > n) low = mid;
      else high = mid;
    }
    mde = high;
  }
  return { kind, mde, perGroup: n, alpha, power, allocationRatio: ratio, disclaimer };
}

function preregSnapshot(state, at = Date.now()) {
  if (!state?.roadmap) throw Error('请先生成研究路线图');
  const rounds = state.rounds || [],
    rm = state.roadmap;
  const frozen =
    rounds.find((r) => !r.imported && r.method?.identity)?.method ||
    freeze(
      { ...state, rounds, roadmap: { ...rm, thresholds: rm.thresholds || [] } },
      {
        plan: {
          title: rm.goal || state.goal,
          what: rm.hypothesis?.claim || rm.notes || rm.goal || state.goal,
          study: rm.study,
        },
      },
      at
    );
  return {
    design: frozen,
    goal: rm.goal || state.goal,
    hypothesis: rm.hypothesis,
    protocol: state.protocol
      ? Object.fromEntries(
          [
            'id',
            'type',
            'groups',
            'selection',
            'scope',
            'checkpoints',
            'trainingSeed',
            'trainingSeeds',
            'evaluationSeed',
            'steps',
            'windows',
            'limits',
          ]
            .filter((k) => Object.hasOwn(state.protocol, k))
            .map((k) => [k, structuredClone(state.protocol[k])])
        )
      : null,
    seeds: rm.replicationSeeds || [],
    compliance: rm.compliance || null,
    power: state.designAudit?.power || null,
    timing: rounds.some((r) => r.data || r.conclusion || r.imported)
      ? 'outcomes-already-available'
      : 'before-recorded-outcomes',
    preparedAt: at,
  };
}
function preregMarkdown(r) {
  const study = r.frozenDesign.design || {};
  const section = (title, value) => {
    const body =
      typeof value === 'string'
        ? value
        : value != null && (!Array.isArray(value) || value.length)
          ? JSON.stringify(value, null, 2)
          : '';
    return '## ' + title + '\n\n' + (body || '尚未登记');
  };
  return [
    '# OSF / Registered Report Stage 1',
    (r.anonymous ? '匿名只读稿' : '预注册草稿') +
      ' · 第 ' +
      r.revision +
      ' 版 · ' +
      new Date(r.preparedAt).toISOString(),
    '本地导出。正式注册时间以平台回执为准。',
    section('研究问题', study.question || r.question),
    section(
      '时间顺序',
      r.timing === 'outcomes-already-available' ? '准备本稿时已有结果记录。' : '冻结时尚无已登记结果。'
    ),
    section(
      '研究模式与方案',
      [r.frozenDesign.mode, study.test || r.frozenDesign.plan?.what].filter(Boolean).join('\n\n')
    ),
    section('假设与证伪条件', study.hypotheses?.length ? study.hypotheses : r.hypothesis),
    section('取样与独立单位', study.sampling),
    section('预设排除规则', study.exclusions),
    section('对照与独立验证', [study.baseline, study.holdout].filter(Boolean).join('\n\n')),
    section('主要指标与阈值', r.frozenDesign.thresholds),
    section('分析计划', study.analysis),
    section('停止规则', study.stop),
    section('实验协议', r.protocol),
    section('重复与随机种子', r.seeds),
    section('功效与样本量依据', r.power),
    section('伦理审批与复用许可', r.compliance),
  ].join('\n\n');
}
function exportPreregistration(state, { anonymous = false, extraSensitive = [], now = Date.now(), scrub } = {}) {
  const saved = state.preregistration || preregSnapshot(state, now),
    { identity, ...design } = saved.design;
  const compliance = saved.compliance && validateCompliance(saved.compliance).compliance;
  const privateTerms = [
    state.folder,
    ...(anonymous
      ? [
          state.request,
          ...(Array.isArray(extraSensitive)
            ? extraSensitive.filter((term) => typeof term === 'string' && term.trim()).map((term) => term.trim())
            : []),
          ...(state.authorNames || []),
          ...(state.institutions || []),
          ...(state.roadmap?.authorNames || []),
          ...(state.roadmap?.institutions || []),
          compliance?.ethics.committee,
          compliance?.ethics.approvalNumber,
          compliance?.ethics.protocolVersion,
        ]
      : []),
  ].filter(Boolean);
  if (anonymous) delete design.protocol;
  if (anonymous && compliance) compliance.ethics = { isFormalApproval: compliance.ethics.isFormalApproval };
  const protocol = saved.protocol ? { ...saved.protocol } : null;
  if (anonymous && protocol) delete protocol.id;
  const record = {
    schemaVersion: 1,
    revision: saved.revision || 1,
    anonymous,
    status: 'local-draft',
    timing: saved.timing,
    preparedAt: saved.preparedAt,
    question: saved.goal,
    hypothesis: saved.hypothesis,
    frozenDesign: design,
    ...(anonymous ? {} : { designIdentity: identity }),
    protocol,
    seeds: saved.seeds,
    compliance,
    power: saved.power,
  };
  return checkedPair('preregistration.json', 'preregistration-osf.md', record, preregMarkdown, {
    anonymous,
    extraSensitive: privateTerms,
    scrub,
  });
}
module.exports = {
  flags,
  validateCompliance,
  normInv,
  estimateSampleSize,
  estimateMDE,
  preregSnapshot,
  exportPreregistration,
};
