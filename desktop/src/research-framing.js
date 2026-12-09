'use strict';
const { cleanText, checkedPair } = require('./research-design-export');
const frameworks = {
  PICO: { population: '人群', intervention: '干预', comparison: '对照', outcome: '结局' },
  SPIDER: { sample: '样本', phenomenon: '关注现象', design: '设计', evaluation: '评价', researchType: '研究类型' },
  SPICE: { setting: '情境', perspective: '视角', intervention: '干预', comparison: '对照', evaluation: '评价' },
  PCC: { population: '人群', concept: '概念', context: '情境' },
  engineering: { goal: '目标', baseline: '基线', metric: '指标', constraints: '约束' },
};
const finer = { feasible: '可行性', interesting: '研究兴趣', novel: '新意', ethical: '伦理', relevant: '相关性' };
const gaps = {
  evidence: '证据矛盾',
  knowledge: '知识缺口',
  practical_knowledge: '实践与知识脱节',
  methodological: '方法缺口',
  empirical: '实证缺口',
  theoretical: '理论缺口',
  population: '人群覆盖缺口',
};
const text = (value) => (typeof value === 'string' ? cleanText(value.trim()).slice(0, 3000) : '');
function skip(reason) {
  const value = text(reason);
  if (!value) throw Error('请填写跳过这项审计的理由');
  return { status: 'skipped', reason: value };
}
function validateFraming(input = {}) {
  if (input.status === 'skipped') return skip(input.reason);
  if (!Object.hasOwn(frameworks, input.framework)) throw Error('请选择构题范式');
  const fields = Object.fromEntries(
    Object.keys(frameworks[input.framework]).map((k) => [k, text(input.fields?.[k])])
  );
  const assessments = Object.fromEntries(Object.keys(finer).map((k) => [k, text(input.finer?.[k])]));
  const gap = input.gap || {};
  if (gap.type && !Object.hasOwn(gaps, gap.type)) throw Error('请选择 Miles 七类空白之一');
  const crossChecks = (input.crossChecks || []).map((row) => ({
    query: text(row.query),
    finding: text(row.finding),
    source: text(row.source),
  }));
  const complete = input.status === 'completed';
  if (
    complete &&
    (!Object.values(fields).every(Boolean) ||
      !Object.values(assessments).every(Boolean) ||
      !gap.type ||
      !text(gap.rationale) ||
      !crossChecks.some((r) => r.query && r.finding))
  )
    throw Error('完成压测需填齐构题、FINER、空白依据和至少一条跨词反查记录');
  return {
    status: complete ? 'completed' : 'draft',
    framework: input.framework,
    fields,
    finer: assessments,
    gap: { type: gap.type || '', rationale: text(gap.rationale) },
    crossChecks,
  };
}
// The survey lead drafts the framing stress test with its verdict, so the person does not have to remember it. A cross-check
// counts only when its query is one the survey actually ran; the rest is kept as a draft for the person to finish.
const FRAMING_PROMPT =
  '同时附 framing：选题压测 {framework:"' + Object.keys(frameworks).join('|') + '",fields:{按所选范式：' +
  Object.entries(frameworks).map(([k, f]) => k + ' ' + Object.keys(f).join('/')).join('；') + '},finer:{' +
  Object.keys(finer).join(',') + '（各一两句评估）},gap:{type:"' + Object.keys(gaps).join('|') + '",rationale},' +
  'crossChecks:[{query:"上面已执行过的检索式原文",finding:"查到了什么",source:"链接或[编号]"}]}。工程类课题用 engineering。';
function fromAI(value, ranQueries = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const ran = new Set(ranQueries.map((q) => String(q).trim().toLowerCase()).filter(Boolean));
  const input = {
    ...value,
    crossChecks: (Array.isArray(value.crossChecks) ? value.crossChecks : []).filter(
      (c) => c && ran.has(String(c.query || '').trim().toLowerCase())
    ),
  };
  for (const status of ['completed', 'draft'])
    try {
      return validateFraming({ ...input, status });
    } catch {
      /* try the weaker status */
    }
  return null;
}
function exportPrismaSLog(doc, { scrub } = {}) {
  const history = doc.prismaSearch || doc.field?.prismaSearch || [];
  const searches = history.map((s) => ({
    date: s.date || null,
    database: s.database,
    query: s.query,
    since: s.since ?? null,
    limit: s.limit ?? null,
    retrieved: s.retrieved ?? null,
    totalHits: s.totalHits ?? null,
    requests: s.requests || [],
    status: s.status,
  }));
  const screening =
    doc.prismaScreening ||
    (doc.field?.reading || []).map((r) => ({
      title: r.title,
      source: r.link,
      action: r.reading?.action || 'unrecorded',
      reason: r.reading?.reason || '',
      depth: r.depth,
    }));
  const counts = Object.fromEntries(
    ['read', 'reconstruct', 'skip', 'defer', 'unrecorded'].map((k) => [
      k,
      screening.filter((r) => r.action === k).length,
    ])
  );
  const record = {
    schemaVersion: 1,
    question: doc.goal,
    searches,
    screening,
    counts,
    batches: doc.prismaBatches || [],
    framing: doc.framing || null,
    coverage: searches.length ? 'recorded-searches' : 'no-contemporaneous-search-log',
  };
  return checkedPair(
    'prisma-s-search-log.json',
    'prisma-s-search-log.md',
    record,
    (r) =>
      [
        '# PRISMA-S 检索与筛选记录',
        r.question,
        '## 逐次数据库检索',
        ...r.searches.map((s) =>
          [
            s.date,
            s.database,
            s.query,
            '起始年份 ' + (s.since ?? '未记录'),
            '上限 ' + (s.limit ?? '未记录'),
            '抓取 ' + (s.retrieved ?? '未知'),
            '库内命中 ' + (s.totalHits ?? '未知'),
            s.status,
            ...s.requests.map((r) => JSON.stringify(r)),
          ].join(' · ')
        ),
        ...(!r.searches.length ? ['此项目未保存逐次检索历史。'] : []),
        '## 初筛纳排',
        JSON.stringify(r.counts),
        ...r.screening.map((s) => [s.title, s.source, s.action, s.reason].filter(Boolean).join(' · ')),
        '## 去重与筛选批次',
        ...r.batches.map((b) => JSON.stringify(b)),
        '## 选题压测',
        JSON.stringify(r.framing, null, 2),
      ].join('\n\n'),
    { extraSensitive: [doc.folder].filter(Boolean), scrub }
  );
}
module.exports = { frameworks, finer, gaps, skip, validateFraming, exportPrismaSLog, FRAMING_PROMPT, fromAI };
