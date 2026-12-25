'use strict';
// Research working notes travel with the existing document / round ledger. They are AI reasoning, never measured facts.
const { lessonText } = require('./redaction');
const { sourceKey } = require('./source-link');
const { registerHypothesis, digest } = require('./research-protocol');
const copy = value => JSON.parse(JSON.stringify(value));
function words(value) {
  if (typeof value !== 'string' || !value.trim()) throw Error('科研记录缺少说明');
  return lessonText(value.trim().slice(0, 4000)).trim();   // cut plainly: a quote is compared letter by letter with its source
}
function list(value) {
  if (!Array.isArray(value)) throw Error('科研记录的条目必须是列表');
  return value;
}
function record(value, label = '科研记录') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(label + '的格式不对');
  return value;
}
const present = value => value != null && (typeof value !== 'string' || value.trim() !== '');
function texts(value) { return list(value).map(words); }

const BRIEF = { question: '要解决什么', significance: '谁需要它、为何重要', baseline: '目前怎样做', gap: '还不知道什么',
  approach: '新的切入点', risk: '风险与替代办法', resources: '时间和资源', milestones: '中期与最终怎样判断' };
const DESIGN = { analysis: '怎样分析', sampling: '怎样取样', exclusions: '哪些情况不计入', stop: '何时停止', holdout: '留作独立验证', baseline: '与什么比较' };
function hypotheses(value) {
  const entries = list(value).map(item => {
    const h = record(item, '假设记录');
    const claim = words(h.claim), falsification = words(h.falsification);
    const details = { ...(present(h.mechanism) ? { mechanism: words(h.mechanism) } : {}),
      ...(present(h.prediction) ? { prediction: words(h.prediction) } : {}),
      controls: h.controls == null ? [] : texts(h.controls) };
    const entry = registerHypothesis({ claim, falsificationRule: falsification,
      mechanism: details.mechanism, expectedOutcome: details.prediction, controlVars: details.controls });
    return { id: entry.id, claim, falsification, ...details };
  });
  if (new Set(entries.map(h => h.id)).size !== entries.length) throw Error('同一个假设不需要重复登记');
  return entries;
}

// 真 AI 交回的栏目有时是列表（2026-12-22 实测）或分小项的对象（2026-12-23 实测：approach、resources）。都连成一段文字；
// 中文小项名留着，英文键名不进正文。太长的截短，不因为格式退回整份判断。
const joined = parts => parts.filter(Boolean).map((text, i, all) => (i < all.length - 1 ? text.replace(/[。；;.]+$/, '') : text)).join('；');
function flat(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return joined(value.filter(v => typeof v !== 'number').map(flat));
  if (value && typeof value === 'object') return joined(Object.entries(value)
    .map(([k, v]) => { const text = flat(v); return text && /[\u4e00-\u9fff]/.test(k) ? k + '：' + text : text; }));
  return '';
}
const note = value => lessonText(flat(value), 1500).trim();   // 合并后的分小项比一句话长，不按单条的 600 字截

// 一条不合格只去掉那一条，并记下原因（surveyText 会写出来）；核对本身不放宽，对不上原文的摘录仍然不会留下。
function survey(value, notes, items) {
  const dropped = [];
  const keep = (part, entries, read) => (entries == null ? [] : Array.isArray(entries) ? entries : [entries]).flatMap(item => {
    try { return [read(item)]; } catch (error) { dropped.push({ part, why: error.message }); return []; }
  });
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { brief: {}, hypotheses: [], evidence: [], questions: [],
    dropped: [{ part: '工作笔记', why: '调研工作笔记的格式不对' }] };
  const brief = Object.fromEntries(Object.keys(BRIEF).map(k => [k, note(value[k])]).filter(([, text]) => text));
  const sources = [...notes.map(n => ({ link: n.link, text: n.excerpt, retracted: n.retracted })),
    ...items.map(i => ({ link: i.link, text: i.report ? '' : i.abstract, retracted: i.retracted }))];
  const evidence = keep('证据', value.evidence, item => {
    const e = record(item, '证据图谱条目');
    const candidates = sources.filter(s => s.link && sourceKey(s.link) === sourceKey(words(e.source)));
    const quote = words(e.quote);
    const source = candidates.find(s => s.text && s.text.replace(/\s+/g, ' ').includes(quote.replace(/\s+/g, ' ')));
    if (!source) throw Error('证据图谱的摘录没有出现在已读原文中');
    if (!['supports', 'contrasts', 'mentions'].includes(e.relation)) throw Error('请区分支持、反驳和仅提及');
    const retracted = candidates.some(s => s.retracted);
    if (retracted && e.relation === 'supports') throw Error('已撤稿材料不能作为正向依据');
    return { claim: words(e.claim), source: source.link, quote, relation: e.relation, scope: words(e.scope),
      origin: sourceKey(source.link), ...(retracted ? { retracted: true } : {}) };
  });
  const seen = new Set();
  const guesses = keep('假设', value.hypotheses, item => {
    const [h] = hypotheses([item]);
    if (seen.has(h.id)) throw Error('同一个假设不需要重复登记');
    seen.add(h.id);
    return h;
  });
  return { brief, hypotheses: guesses, evidence, questions: keep('追踪问题', value.questions, words), ...(dropped.length ? { dropped } : {}) };
}

const SURVEY_PROMPT = '可随 FIELD_JSON 返回 method：{question,significance,baseline,gap,approach,risk,resources,milestones,'
  + 'hypotheses:[{claim,mechanism,prediction,falsification,controls:[]}],evidence:[{claim,source:"已读材料的原链接",quote:"逐字摘录",relation:"supports|contrasts|mentions",scope}],questions:["值得持续追踪的问题"]}。'
  + 'question 到 milestones 每栏写成一段文字，不要再分小项。'
  + '这是一页研究工作笔记，由你整理，用户已说过的不要再问；不相关的栏可省略。列出值得比较的解释及能区分它们的实验，不凑假设个数。'
  + '证据边只引用实际读到的材料；同一研究的转载不算独立证据。未确定的切入点留在假设和 questions 中，不伪造引文。';

function surveyText(method) {
  if (!method) return '';
  return ['## 研究工作笔记', ...Object.entries(method.brief).map(([k, v]) => '- ' + BRIEF[k] + '：' + v),
    ...method.hypotheses.map(h => '- 假设 ' + h.id + '：' + h.claim + '；推翻条件：' + h.falsification
      + (h.prediction ? '；预期：' + h.prediction : '')),
    '### 主张与证据（关系由 AI 判断，仍需独立核对）',
    ...method.evidence.map(e => '- ' + e.claim + ' ← ' + e.source + '（' + ({ supports: '支持', contrasts: '反面证据', mentions: '仅提及' })[e.relation] + '，范围：' + e.scope + '）\n  > ' + e.quote),
    ...(method.questions.length ? ['### 继续追踪', ...method.questions.map(q => '- ' + q)] : []),
    ...(method.dropped?.length ? ['### 没有采用的条目', ...method.dropped.map(d => '- ' + d.part + '：' + d.why)] : [])].join('\n');
}

// Optional research design chosen by the lead, not a universal checklist. A declaration is validated, never invented.
function study(value) {
  record(value, '实验设计');
  if (!['explore', 'confirm'].includes(value.mode)) throw Error('实验需要说明是探索还是验证');
  return { mode: value.mode, question: words(value.question), test: words(value.test),
    hypotheses: value.hypotheses == null ? [] : hypotheses(value.hypotheses),
    ...Object.fromEntries(['analysis', 'sampling', 'exclusions', 'stop', 'holdout', 'baseline'].filter(k => present(value[k])).map(k => [k, words(value[k])])) };
}
const STUDY_PROMPT = '可在路线图或下一轮 options 的方案中附 study:{mode:"explore|confirm",question,test,'
  + 'hypotheses:[{claim,prediction,falsification,controls:[]}],analysis,sampling,exclusions,stop,holdout,baseline}。'
  + '选择能区分竞争解释的小实验；未知现象可以自由探索，不必硬编已有假设。确定做验证时，写明事前分析、对照、样本划分和停止依据；不适用的栏不填。'
  + '这些设计会在开跑前留档，后续偏离可以说明理由，不把看过结果后产生的想法称为事前验证。'
  + '已有数据或权限不足时通过现有递单补齐；不得因这份建议扩大已批准范围或擅改实验协议。';

function freeze(state, round, at) {
  // The initial roadmap can describe the first run. Later plans must say whether they still confirm it;
  // a new option after seeing data must not silently inherit the old "confirm" label.
  const design = round.plan.study || (state.rounds.filter(r => !r.imported).length <= 1 ? state.roadmap?.study : undefined);
  const value = { mode: design ? design.mode : 'unspecified', ...(design ? { design: copy(design) } : {}),
    ...(round.comparison ? { optimization: copy(state.roadmap.optimization) } : {}),
    thresholds: copy(state.roadmap.thresholds), protocol: state.protocol ? digest(state.protocol) : null,
    plan: { title: words(round.plan.title), what: words(round.plan.what) }, at };
  return { ...value, identity: digest(value) };
}
function outcomes(value, round) {
  const choices = round.method?.design?.hypotheses || [];
  return list(value).map(item => {
    const o = record(item, '假设解释');
    if (!choices.some(h => h.id === o.hypothesis)) throw Error('实验解释引用了未登记的假设');
    if (!['supported', 'contradicted', 'inconclusive'].includes(o.status)) throw Error('请区分支持、反证和证据不足');
    const metrics = o.metrics == null ? [] : texts(o.metrics);
    if (metrics.some(k => !Number.isFinite(round.data?.metrics?.[k]))) throw Error('假设判断引用了本轮没有实测的指标');
    if (o.status !== 'inconclusive' && !metrics.length) throw Error('支持或反证需要说明用到的实测指标');
    return { hypothesis: o.hypothesis, status: o.status, metrics, reason: words(o.reason) };
  });
}
// Audit only identifiers reported by the evaluation script; no raw subject / sample IDs leave this function.
function splitAudit(value) {
  record(value, '数据划分');
  if (!['sample', 'subject', 'group'].includes(value.unit)) throw Error('数据划分需说明按样本、受试者还是组核对');
  const names = ['train', 'validation', 'test'].filter(k => Object.hasOwn(value, k));
  if (!names.includes('train') || !names.includes('test')) throw Error('数据划分需同时提供训练与测试的标识清单');
  const sets = {}, counts = {}, duplicate = {};
  for (const name of names) {
    const ids = list(value[name]);
    if (ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 256)) throw Error('划分清单需使用非空匿名标识');
    sets[name] = new Set(ids); counts[name] = ids.length; duplicate[name] = ids.length - sets[name].size;
  }
  const overlap = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const [a, b] = [names[i], names[j]];
    overlap.push({ a, b, count: [...sets[a]].filter(id => sets[b].has(id)).length });
  }
  let temporalOverlap;
  if (value.timeRanges !== undefined) {
    const ranges = value.timeRanges;
    const timestamp = input => {
      if (Number.isFinite(input)) return input;
      if (typeof input !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(input)) return NaN;
      const day = Date.parse(input.slice(0, 10));
      if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== input.slice(0, 10)) return NaN;
      return Date.parse(input.includes('T') && !/(?:Z|[+-]\d\d:\d\d)$/.test(input) ? input + 'Z' : input);
    };
    const ordered = ['train', 'validation', 'test'].filter(k => k !== 'validation' || ranges?.validation !== undefined);
    const intervals = {};
    for (const name of ordered) {
      const pair = ranges?.[name];
      if (!Array.isArray(pair) || pair.length !== 2) throw Error('训练、验证、测试时间范围需填写起止时间');
      const [from, to] = pair.map(timestamp);
      if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) throw Error('时间范围须为有序的 ISO 日期或有限时间戳');
      intervals[name] = [from, to];
    }
    temporalOverlap = [];
    for (const [i, a] of ordered.entries()) for (const b of ordered.slice(i + 1))
      if (intervals[a][1] > intervals[b][0]) temporalOverlap.push({ a, b });
  }
  return { unit: value.unit, counts, duplicate, overlap, identity: digest(value),
    ...(temporalOverlap ? { temporalOverlap, temporalLeak: temporalOverlap.length > 0 } : {}),
    status: temporalOverlap?.length || overlap.some(x => x.count) ? 'overlap' : names.some(k => !counts[k]) ? 'incomplete' : 'disjoint',
    scope: '仅核对评估脚本报告的标识；未核实清单是否完整，不能据此证明没有数据泄漏。' };
}
function roundText(round) {
  if (!round.method) return '';
  const m = round.method, d = m.design;
  return ['## 事前设计与事后认识', '- 记录于：' + new Date(m.at).toISOString(),
    '- 阶段：' + ({ explore: '探索', confirm: '验证', unspecified: '未声明，不能事后声称已经预注册' })[m.mode],
    '- 设计指纹：' + m.identity,
    ...(m.optimization ? ['- 候选比较：' + m.optimization.key + '；每次 ' + m.optimization.budgetKey + ' = ' + m.optimization.budget,
      ...(round.comparison?.mean !== undefined ? ['- 独立种子均值：' + round.comparison.mean] : [])] : []),
    ...(d ? ['- 要区分的问题：' + d.question, '- 判别实验：' + d.test,
      ...Object.keys(DESIGN).filter(k => d[k]).map(k => '- ' + DESIGN[k] + '：' + d[k]),
      ...d.hypotheses.map(h => '- ' + h.id + '：' + h.claim + '；推翻条件：' + h.falsification)] : []),
    ...((round.conclusion?.outcomes || []).map(o => '- 事后解释（' + ({ supported: '支持', contradicted: '反证', inconclusive: '尚不能判断' })[o.status]
      + '）：' + o.hypothesis + '；' + o.reason + '；实测指标：' + o.metrics.join('、'))),
    ...(round.conclusion?.deviations ? ['- 设计偏离：' + round.conclusion.deviations] : []),
    ...(round.data?.splits ? ['- 数据划分核对：' + JSON.stringify(round.data.splits)] : []),
    ...(round.conclusion?.surprises ? ['- 意外发现：' + round.conclusion.surprises] : [])].join('\n');
}
// Both sides see the same recorded points. Longer curves have bounded windows of retained samples.
function measurements(round) {
  const curves = Object.fromEntries(Object.entries(round.data?.curves || {}).map(([key, points]) => {
    if (points.length <= 24) return [key, { points }];
    const windows = [], width = Math.ceil(points.length / 8);
    for (let i = 0; i < points.length; i += width) {
      const chunk = points.slice(i, i + width);
      windows.push({ firstStep: chunk[0][0], lastStep: chunk.at(-1)[0], count: chunk.length,
        mean: chunk.reduce((sum, p) => sum + p[1], 0) / chunk.length });
    }
    return [key, { retainedPoints: points.length, retainedSampleWindows: windows }];
  }));
  return { plan: round.plan?.what, change: round.change?.summary, commit: round.trace?.commit,
    seed: round.trace?.seed, metrics: round.data?.metrics, curves,
    ...(round.expertTrials?.length ? { previousSeeds: round.expertTrials.filter(t => t.commit && t.commit === round.trace?.commit)
      .slice(-5).map(({ seed, metrics }) => ({ seed, metrics })) } : {}) };
}
// A clean later run cannot clear an overlap in another result available to the paper.
function splitSummary(reports) {
  if (!reports.some(Boolean)) return null;
  const audits = reports.map(value => {
    if (!value) return { status: 'incomplete' };
    try { return value.counts ? value : splitAudit(value); }
    catch { return { status: 'incomplete' }; }
  });
  return audits.find(s => s.temporalLeak) || audits.find(s => s.status === 'overlap')
    || audits.find(s => s.status !== 'disjoint') || audits.find(s => s.unit !== 'subject') || audits[0];
}
function roundSplits(r) {
  const earlier = (r.expertTrials || []).filter(t => t.replicated && t.commit && t.commit === r.trace?.commit);
  return splitSummary([...earlier.map(t => t.splits), r.data?.splits]);
}

function methodology(state) {
  const rounds = state.rounds || [];
  const method = rounds.findLast(r => r.method)?.method;
  const analysis = rounds.findLast(r => r.conclusion)?.conclusion;
  const report = rounds.findLast(r => r.data)?.data;
  const contract = rounds.findLast(r => r.contractIssues?.length || r.lastContractIssues?.length);
  const plan = state.ablation;
  const measured = rounds.filter(r => r.data && !r.sharedResult && r.data.controls?.ok !== false);
  const audits = measured.map(roundSplits);
  const risk = splitSummary(audits);
  let splits = null;
  if (risk) {
    const { unit, counts, duplicate, overlap, status, temporalOverlap, temporalLeak } = risk;
    const round = measured[audits.indexOf(risk)]?.n ?? measured[audits.indexOf(null)]?.n;
    splits = { unit, counts, duplicate, overlap, status, round, ...(temporalOverlap ? { temporalOverlap } : {}),
      ...(temporalLeak ? { temporalLeak } : {}) };
  }
  return { studyMode: method?.mode || state.roadmap?.study?.mode || 'unspecified',
    designIdentity: method?.identity?.slice(0, 8) || null, splits,
    controls: report?.controls ? { passed: report.controls.passed, failed: report.controls.failed.length } : null,
    replicates: Object.fromEntries(Object.entries(report?.replicates || {}).map(([key, s]) =>
      [key, { independentN: s.independentN, totalRows: s.totalRows, technicalCollapseCount: s.technicalCollapseCount }])),
    outcomes: analysis?.outcomes || [], deviations: analysis?.deviations || '', surprises: analysis?.surprises || '',
    contractIssues: contract?.contractIssues || contract?.lastContractIssues || [], contractActive: Boolean(contract?.contractIssues?.length),
    ablation: plan ? { ...require('./research-ablation').summaryTable(plan), completed: plan.variants.filter(v => v.status === 'done').length,
      total: plan.variants.length, status: plan.status } : null };
}
function ledger(state) {
  return state.rounds.map(r => ({ round: r.n, imported: Boolean(r.imported), status: r.step,
    ...(r.comparison ? { comparison: copy(r.comparison) } : {}),
    // the writing floor read 「第 0 轮 unspecified」 (6th CartPole run): the mode reads as words there
    ...(r.method ? { method: { ...copy(r.method), ...(r.method.mode ? { mode: ({ explore: '探索性', confirm: '验证性', unspecified: '未声明探索还是验证' })[r.method.mode] || r.method.mode } : {}) } } : {}),
    ...(r.seedOnly ? { rerun: '设置不变、只换随机种子的复现，不算方法改进' } : {}),
    ...(r.trace ? { trace: { commit: r.trace.commit, seed: r.trace.seed, attempts: r.trace.attempts } } : {}),
    metrics: r.data?.controls?.ok === false || r.contractIssues?.length ? {}
      : require('./research-report').reportedMetrics(r, state.roadmap?.optimization?.key), verdict: r.verdict,
    ...(r.data?.controls ? { controls: { passed: r.data.controls.passed, failed: r.data.controls.failed.length } } : {}),
    ...(r.data?.replicates ? { replicates: Object.fromEntries(Object.entries(r.data.replicates).map(([key, n]) => [key, { independentN: n.independentN, totalRows: n.totalRows }])) } : {}),
    errors: (r.executionErrors || []).map(e => ({ attempt: e.attempt, phase: e.phase, exitCode: e.exit })),
    splits: roundSplits(r) || undefined,
    outcomes: r.conclusion?.outcomes || [], deviations: r.conclusion?.deviations || '', surprises: r.conclusion?.surprises || '',
    review: r.critique ? { by: r.critique.by, model: r.critique.model, verdict: r.critique.verdict } : null,
    models: [r.change, r.conclusion].filter(Boolean).map(x => ({ provider: x.by, model: x.model })) }));
}

// This table explains how a chapter argues. Citation/number/semantic gates still judge the final visible text separately.
function argument(value, evidence) {
  record(value, '论证图');
  const links = value.sources == null ? [] : texts(value.sources), facts = value.facts == null ? [] : texts(value.facts);
  if (links.some(id => !/^S[1-9]\d*$/.test(id) || !evidence.texts?.[id])) throw Error('论证图引用了尚未读到的来源');
  if (facts.some(id => !Object.hasOwn(evidence.facts, id))) throw Error('论证图引用了不存在的实测');
  return { claim: words(value.claim), reason: words(value.reason), warrant: words(value.warrant), qualification: words(value.qualification),
    sources: links, facts, ...(present(value.counterargument) ? { counterargument: words(value.counterargument) } : {}),
    snapshot: digest([links.map(id => [id, evidence.texts[id]]), facts.map(id => [id, evidence.facts[id]])]) };
}
const ARGUMENT_PROMPT = '起草时同时整理 argument:{claim,reason,warrant,qualification,counterargument,sources:["S1"],facts:["F1"]}，说明本章的主张、理由、推理桥梁、适用边界和可能反驳。'
  + '这是可检索的论证工作图，不是正文证据的替代品。以一项核心贡献组织论文，先考虑图表怎样回答问题，按背景→证据→结论展开，不按实验发生顺序堆流水账。'
  + '只引用已有 S/F 编号；需要的新材料先用 tickets 递给相应楼层，保留已写好的局部内容。';
function argumentText(sections) {
  const names = { claim: '本章主张', reason: '理由', warrant: '推理依据', qualification: '适用边界', counterargument: '可能的反驳' };
  return ['# 论文论证图', ...sections.filter(c => c.argument).flatMap(c => ['\n## ' + c.title,
    ...Object.keys(names).filter(k => c.argument[k]).map(k => '- ' + names[k] + '：' + c.argument[k]),
    '- 证据：' + [...c.argument.sources, ...c.argument.facts].join('、')])].join('\n');
}
module.exports = { splitSummary, methodology, survey, surveyText, SURVEY_PROMPT, hypotheses, study, STUDY_PROMPT, freeze, outcomes, splitAudit, roundText, ledger, measurements,
  argument, ARGUMENT_PROMPT, argumentText, words };
