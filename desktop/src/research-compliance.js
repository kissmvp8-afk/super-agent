'use strict';
const { freeze } = require('./research-method');
const { checkedPair } = require('./research-design-export');
const flags = ['involvesHuman', 'involvesAnimal', 'involvesSensitivePersonalData', 'involvesHighRiskAlgorithm'];
const note = '还没定要不要正式伦理批件：答一下数据从哪来就行；需要批件的，填上正式批件号和方案版本（立项意见函不能代替）';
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

// Which ethics flags a study needs, judged before anyone has to remember the checkboxes. The roadmap author answers
// ETHICS_PROMPT; words in the goal that plainly name participants or animals are a second, independent signal, so a missing
// or careless AI answer cannot leave a human study unflagged. Either one is enough to set a flag (the person can clear it
// on the roadmap card, with a reason).
const ETHICS_PROMPT =
  '路线图须附 ethics:{involvesHuman,involvesAnimal,involvesSensitivePersonalData,involvesHighRiskAlgorithm,why}，四项均为布尔值：' +
  '按课题和项目文件判断是否招募或测量人体受试者（含问卷、访谈、用户实验、人工标注者以外的被试）、是否使用实验动物、' +
  '是否处理可识别个人或健康、生物特征等敏感数据、是否属于可能直接影响人身安全或权益的高风险算法。只用公开去标识数据集或纯仿真时写 false。' +
  'why 用一两句大白话说明依据，用户会看到，不写 true、false 和字段名。' +
  '四项里有 true，或看不出数据从哪来而答案会影响判断时，加 ask:{question,options:[{label,consequence}],recommended,why}，软件会拿它去问用户：' +
  '先问清数据来源（例如用公开数据集还是自己收集），2～4 个选项，用大白话、按这个课题写，consequence 用一句话说明选了会怎样；' +
  'recommended 是推荐那项的序号（从 0 数），why 是推荐理由。来源已经说清、又不涉及这四项时不写 ask。' +
  '可附 power：需要招募样本做组间比较或相关分析时给 {kind:"two-sample-mean|two-sample-proportion|correlation",effectSize 或 p1、p2,alpha,power,dropoutRate,source:"效应量出处"}；' +
  '只跑计算实验、样本量由数据集决定时给 {applicable:false,why}。可附 venue（目标投稿轨道 id，取自：' +
  require('./data/review-rubrics.json').venues.map((v) => v.id).join('、') + '）。';
const RULES = [
  ['involvesHuman', /受试者|被试|志愿者|患者|病人|临床试验|临床研究|问卷|访谈|招募|用户实验|用户研究|人体实验|participants?\b|human subjects?|volunteers?|patients?|clinical trial|questionnaire|survey respondents|interviews?\b|user stud(?:y|ies)/i],
  ['involvesAnimal', /实验动物|动物实验|小鼠|大鼠|斑马鱼|果蝇|家兔|猕猴|比格犬|\bmice\b|mouse models?|\brats?\b|zebrafish|drosophila|primates?|animal (?:model|experiment|study)/i],
  ['involvesSensitivePersonalData', /病历|电子病历|健康记录|临床数据|临床指标|病例数据|医疗数据|诊疗数据|体检数据|clinical (?:data|records?|variables)|patient data|health data|基因组|人脸识别|指纹|声纹|身份证|住址|ehr\b|medical records?|health records?|genom(?:e|ic)|biometric|face recognition|personally identifiable/i],
];
function screenEthics({ goal = '', ai } = {}) {
  const text = String(goal || '');
  const hits = RULES.filter(([, re]) => re.test(text)).map(([k, re]) => [k, text.match(re)[0]]);
  const answer =
    ai && typeof ai === 'object' && !Array.isArray(ai) && flags.every((k) => typeof ai[k] === 'boolean') ? ai : null;
  const set = Object.fromEntries(flags.map((k) => [k, answer?.[k] === true || hits.some(([h]) => h === k)]));
  const why = [
    answer && str(answer.why).slice(0, 300),
    hits.length ? '课题里提到「' + [...new Set(hits.map(([, w]) => w))].join('」「') + '」' : '',
  ].filter(Boolean);
  return {
    flags: set,
    by: answer && hits.length ? 'ai+rules' : answer ? 'ai' : hits.length ? 'rules' : 'none',
    why: why.join('；') || (answer ? '' : 'AI 没有给出伦理判断，按课题文字未发现人体或动物研究'),
  };
}
// The person cleared a flag the screening set: allowed, with a reason that stays on record.
function cleared(screen, compliance) {
  return flags.filter((k) => screen?.flags?.[k] === true && compliance?.[k] !== true);
}
const labels = {
  involvesHuman: '人体受试者',
  involvesAnimal: '实验动物',
  involvesSensitivePersonalData: '敏感个人数据',
  involvesHighRiskAlgorithm: '高风险算法',
};
// A power suggestion from the roadmap: computed now when it is usable, an explicit not-applicable is recorded as skipped.
function suggestedPower(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.applicable === false) {
    const why = str(raw.why).slice(0, 300);
    return why ? { status: 'skipped', reason: 'AI 判断不适用：' + why, source: 'ai' } : null;
  }
  const input = Object.fromEntries(
    ['kind', 'alpha', 'power', 'dropoutRate', 'allocationRatio', 'effectSize', 'p1', 'p2']
      .filter((k) => raw[k] != null)
      .map((k) => [k, k === 'kind' ? raw[k] : Number(raw[k])])
  );
  try {
    const result = estimateSampleSize(input);
    return {
      status: 'completed',
      source: 'ai',
      basis: str(raw.source).slice(0, 300),
      parameters: { mode: 'size', ...input },
      result,
    };
  } catch {
    return null;
  }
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
  labels,
  ETHICS_PROMPT,
  screenEthics,
  cleared,
  suggestedPower,
  validateCompliance,
  normInv,
  estimateSampleSize,
  estimateMDE,
  preregSnapshot,
  exportPreregistration,
};
