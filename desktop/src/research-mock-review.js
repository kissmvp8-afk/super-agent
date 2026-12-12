'use strict';
const { venues } = require('./data/review-rubrics.json');
const { cleanText } = require('./research-design-export');
const { digest } = require('./research-protocol');
const getVenue = (id) => {
  const v = venues.find((p) => p.id === id);
  if (!v) throw Error('未知的模拟预审轨道');
  return v;
};
// No venue named: soundness on the reliability track, not novelty at a top venue (2026-12-11). The plan review and the review
// of the finished paper use the same venue (2026-12-12 实测: the plan was reviewed for Scientific Reports, the paper for NeurIPS).
const DEFAULT_VENUE = (venues.find((v) => v.id === 'scientific-reports') || venues[0]).id;
// The venue a research floor's plan was reviewed for: the one named on the roadmap, else the one its plan review used.
function planVenue(state) {
  const ids = venues.map((v) => v.id);
  return [state?.roadmap?.venue, state?.mockReviews?.at(-1)?.venueId, state?.designAudit?.mockReview?.venueId].find((id) => ids.includes(id)) || null;
}
function material(state) {
  const r = state.roadmap || {};
  return {
    question: r.goal || state.goal,
    hypothesis: r.hypothesis,
    study: r.study,
    protocol: state.protocol || r.protocol,
    metrics: r.thresholds,
    components: r.components,
    seeds: r.replicationSeeds,
    optimization: r.optimization,
    surveyDesign: state.surveyDesign,
    literature: r.evidenceDecisions || state.evidenceReview?.questions,
    gap: state.framing?.gap || state.notebook?.brief?.gap,
    plan: r.notes,
  };
}
function identity(state) {
  return digest(material(state));
}
function buildPrompt(state, id) {
  const v = getVenue(id);
  return [
    '你是独立于路线图作者的立项前模拟二号审稿人。对照所选轨道审查计划的可检验性与证据。尚未完成的实验不要写作已验证事实。',
    '总评须取 overallScale.values 中的原值。逐一评所有 dimensions，定性维度写评语。只提交 3–5 条有依据、可缓解的风险。风险标题和分析不得将官方排除的理由作为扣分依据。每项风险用 rubricReason 原样引用一个适用的 fatalRejectReasons 条款。',
    '禁止用作拒稿或扣分依据：' + JSON.stringify(v.notValidRejectReasons),
    '按轨道核查限制和特殊标记。',
    JSON.stringify({
      venueId: v.id,
      overallScale: v.overallScale,
      dimensions: v.dimensions,
      fatalRejectReasons: v.fatalRejectReasons,
      specialFlags: v.specialFlags,
    }),
    '只返回 JSON {venueId,overallScore,dimensions:[{id,score,note}],fatalRisks:[{severity:"high|medium",title,why,mitigation,rubricReason}],limitationsCheck,notViolatingOfficialExclusions:true}。',
    '待审计划资料：' +
      cleanText(JSON.stringify(material(state)), { extraSensitive: [state.folder].filter(Boolean) }),
  ].join('\n');
}
function excludedReason(text, venue) {
  const aliases = [
    [
      /开源代码/,
      /(?:未|不|没有|缺少).{0,5}(?:开源|公开|提供|发布).{0,5}(?:代码|源码)|(?:code|source).{0,12}(?:not released|unavailable)|lack of (?:open[- ]source )?code/i,
    ],
    [
      /重要性不足/,
      /(?:创新[性度]?|新颖[性质度]?|重要性|读者兴趣).{0,6}(?:不足|不够|有限|太低|欠缺)|缺乏(?:创新性|新颖性|重要性)|(?:lack of|insufficient|limited) (?:novelty|importance|reader interest)/i,
    ],
    [/SOTA|榜单/, /(?:未|没|缺乏).{0,9}(?:SOTA|刷新榜单|榜单第一)|lack of (?:a )?SOTA/i],
  ];
  return text.split(/[。！？;；\n]|(?:但是|然而|却仍然)/).some((clause) => {
    const acknowledged =
      /(?:不(?:得|应|能)|并非|不会|不能仅|不构成).{0,28}(?:拒稿|扣分|理由)|(?:not (?:a |an )?(?:valid )?(?:reason|ground)|must not penalize)/i;
    if (acknowledged.test(clause) && !venue.notValidRejectReasons.includes(clause.trim())) return false;
    return venue.notValidRejectReasons.some((rule) => {
      const core = rule.split(/[（，]/)[0];
      return (
        clause.includes(rule) ||
        (core.length >= 7 && clause.includes(core)) ||
        aliases.some(([source, pattern]) => source.test(rule) && pattern.test(clause))
      );
    });
  });
}
function parseJson(rawText, what) {
  const raw =
    typeof rawText === 'string' ? rawText.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '') : rawText;
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw Error(what + '未返回合法 JSON');
  }
}
const words = (x) => {
  if (typeof x !== 'string' || !x.trim()) throw Error('预审的说明字段缺失');
  return cleanText(x.trim()).slice(0, 2500);
};
// The scores shared by the plan review and the whole-paper review (paper-mock-review.js): the venue, an overall value from the
// track's own scale, every dimension in range, and no dimension marked down for a reason the track rules out.
function checkScores(o, v) {
  if (
    !o ||
    o.venueId !== v.id ||
    !v.overallScale.values.includes(o.overallScore) ||
    o.notViolatingOfficialExclusions !== true
  )
    throw Error('刊会、总评或排除条款声明不符合评分卡');
  if (!Array.isArray(o.dimensions) || o.dimensions.length !== v.dimensions.length)
    throw Error('预审缺少必需的评分维度');
  const dimensions = v.dimensions.map((d) => {
    const row = o.dimensions.find((r) => r?.id === d.id);
    if (!row) throw Error('预审缺少维度 ' + d.id);
    const range = d.scale.match(/^(\d+)-(\d+)$/);
    if (range && !(Number.isInteger(row.score) && row.score >= +range[1] && row.score <= +range[2]))
      throw Error('维度分数超出评分卡范围');
    const note = words(row.note);
    if (excludedReason(note, v)) throw Error('维度扣分使用了评分卡排除的理由');
    return { id: d.id, score: range ? row.score : row.score == null ? null : words(row.score), note };
  });
  return { overallScore: o.overallScore, dimensions };
}
function parseMockReview(rawText, venue) {
  const v = typeof venue === 'string' ? getVenue(venue) : venue;
  const o = parseJson(rawText, '模拟预审');
  const { dimensions } = checkScores(o, v);
  if (!Array.isArray(o.fatalRisks) || o.fatalRisks.length < 3 || o.fatalRisks.length > 5)
    throw Error('请返回最重要的 3～5 条拒稿风险');
  const risks = o.fatalRisks.map((r) => {
    if (!r || !['high', 'medium'].includes(r.severity)) throw Error('风险等级无效');
    const title = words(r.title),
      why = words(r.why),
      mitigation = words(r.mitigation);
    if (
      (r.rubricReason != null && !v.fatalRejectReasons.includes(r.rubricReason)) ||
      excludedReason(title, v) ||
      excludedReason(why, v)
    )
      throw Error('预审使用了评分卡未允许的拒稿理由');
    return {
      severity: r.severity,
      title,
      why,
      mitigation,
      ...(r.rubricReason ? { rubricReason: r.rubricReason } : {}),
    };
  });
  return {
    venueId: v.id,
    overallScore: o.overallScore,
    dimensions,
    fatalRisks: risks,
    limitationsCheck: words(o.limitationsCheck),
    notViolatingOfficialExclusions: true,
  };
}
module.exports = { DEFAULT_VENUE, planVenue, venues, getVenue, buildPrompt, material, identity, parseMockReview, parseJson, checkScores, excludedReason, words };
