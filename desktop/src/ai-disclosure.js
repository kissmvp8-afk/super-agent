'use strict';
const { createHash } = require('node:crypto');
const { PROVIDERS } = require('./providers');
const { scrubArchiveText, assertArchiveClean } = require('./redaction');
const { anonymizeDoubleBlind } = require('./paper-bib');
const catalog = require('./data/ai-disclosure-policies.json');

const venues = new Map(catalog.venues.map(policy => [policy.id, policy]));
const vendors = new Map(PROVIDERS.map(provider => [provider.id, provider.vendor]));
vendors.set('gemini-member', 'Google');
const labels = {
  spelling_grammar: ['拼写与语法', 'spelling and grammar'],
  writing_rewrite: ['写作与改写', 'writing and revision'],
  code_assist: ['代码辅助', 'code assistance'],
  core_method: ['研究分析与文献检索', 'research analysis and literature search'],
  conceptual_diagram: ['概念示意图', 'conceptual diagrams'],
  raw_experimental_image: ['原始观测图', 'raw experimental images'],
  synthetic_data: ['合成数据', 'synthetic data'],
};
const unique = list => [...new Set(list.filter(Boolean))];
function clean(value, context = {}) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/(?:^|\n)\s*(?:private prompt|system prompt|raw prompt|私有提示词|提示词原文)\s*[:：][\s\S]*/i, '').trim();
  const options = { anonymous: !!context.anonymous, extraSensitive: (context.extraSensitive || []).filter(Boolean) };
  return scrubArchiveText(options.anonymous ? anonymizeDoubleBlind(text, context) : text, options).text.trim();
}
function day(value) {
  if (!value || !(typeof value === 'number' || typeof value === 'string' && /^\d{4}-\d\d-\d\d/.test(value))) return '';
  const d = new Date(value);
  return Number.isNaN(d.valueOf()) ? '' : d.toISOString().slice(0, 10);
}
function normalizeEntry(input, { source = 'manual', context = {} } = {}) {
  if (!input || !catalog.usageCategories.includes(input.category)) throw Error('请选择有效的 AI 用途');
  const val = (s, limit) => clean(s, context).slice(0, limit);
  const tool = val(input.tool, 100);
  if (!tool) throw Error('请填写使用的 AI 工具');
  const affected = unique((Array.isArray(input.affected) ? input.affected : []).map(s => val(s, 160))).sort();
  const entry = { tool, version: val(input.version, 100), vendor: val(input.vendor || vendors.get(tool), 100),
    dateRange: val(input.dateRange, 100), category: input.category, affected, summary: val(input.summary, 500) };
  const key = createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 20);
  return { id: key, source, ...entry, humanVerification: val(input.humanVerification, 400), privacyConfirmed: input.privacyConfirmed === true };
}
function collectLedger({ surveyDocs = [], researchStates = [], paperDoc = {} } = {}) {
  const p = paperDoc.paper || paperDoc, config = p.aiDisclosure || {}, entries = new Map();
  const context = { extraSensitive: [paperDoc.folder] }, executions = new Map();
  function append(input, source, event = '') {
    const e = normalizeEntry(input, { source, context });
    const prior = entries.get(e.id);
    if (!executions.has(e.id)) executions.set(e.id, new Set());
    if (event) executions.get(e.id).add(String(event));
    if (prior && source === 'auto') return;
    entries.set(e.id, prior && source === 'manual' ? { ...e, source: prior.source } : e);
  }
  function record(call, category, affected, summary, model, at, revision = '') {
    if (typeof call === 'string') call = { by: call, model, at };
    const tool = call?.by || call?.provider || call?.tool;
    if (!tool || call.offline || call.skipped || ['none', 'running', 'waiting', 'failed'].includes(call.status)) return;
    const when = call.at || call.timestamp || at;
    append({ tool, version: call.model || call.version || model, vendor: call.vendor, dateRange: day(when),
      category, affected: [affected], summary }, 'auto', [when || '', revision].join('/'));
  }
  function relays(list, category, area) {
    for (const relay of list || []) {
      const step = /改代码|代码修改|change|implement/i.test(relay.step || '') ? 'code_assist' : category;
      record(relay.to, step, area, '工具接替调用', relay.toModel, relay.at);
    }
  }
  for (const entry of config.upstreamEntries || []) append(entry, 'auto', entry.verificationKey);
  for (const [i, doc] of surveyDocs.entries()) {
    const area = '调研 ' + (i + 1);
    for (const use of [doc.deep, doc.deepResearch, doc.deepReview, doc.field, doc.field?.critic])
      record(use, 'core_method', area, '研究分析与文献检索辅助');
    const calls = doc.aiCalls || [];
    for (const call of calls) record(call, 'core_method', area, call.step === 'review' ? '调研复核' : '调研起草');
    if (!calls.some(c => c.step === 'draft' && c.by === doc.author))
      record(doc.author, 'core_method', area, '调研起草', doc.authorModel, doc.authoredAt);
    if (!calls.some(c => c.step === 'review' && c.by === (doc.checker || doc.reviewer)))
      record(doc.checker || doc.reviewer, 'core_method', area, '调研复核', doc.checkerModel, doc.reviewedAt);
    relays(doc.relays, 'core_method', area);
  }
  for (const [i, state] of researchStates.entries()) {
    const area = '研究 ' + (i + 1);
    record(state.roadmap, 'core_method', area, '研究路线分析');
    for (const mr of state.mockReviews || []) record(mr, 'core_method', area, '立项模拟预审');
    for (const cc of state.claimChecks || []) record(cc, 'core_method', area, '文献依据核对');
    if (state.pivot) {
      record(state.pivot, 'core_method', area, '方向停滞会审');
      for (const op of state.pivot.opinions || []) record(op, 'core_method', area, '方向停滞会审');
    }
    for (const [j, round] of (state.rounds || []).entries()) {
      const roundLabel = area + ' · 轮次 ' + (round.n || j + 1);
      for (const [key, category, use] of [['change', 'code_assist', '代码改动'], ['review', 'code_assist', '代码复核'],
        ['analyze', 'core_method', '研究分析'], ['conclusion', 'core_method', '结论分析'], ['critique', 'core_method', '独立评议']])
        record(round[key], category, roundLabel, use);
      relays(round.relays, 'core_method', roundLabel);
    }
    relays(state.relays, 'core_method', area);
  }
  for (const [i, c] of (p.sections || []).entries()) {
    const area = '论文·' + (c.title || ('章节 ' + (i + 1)));
    const calls = c.aiCalls || [];
    const revision = createHash('sha256').update(JSON.stringify([c.body, c.captions])).digest('hex');
    for (const call of calls) record(call, 'writing_rewrite', area, call.step === 'review' ? '章节复核' : '章节起草与改写', null, null, revision);
    if (!calls.some(x => x.step === 'draft' && x.by === c.author))
      record(c.author, 'writing_rewrite', area, '章节起草与改写', c.authorModel || c.model, c.authoredAt, revision);
    if (!calls.some(x => x.step === 'review' && x.by === (c.checker || c.reviewer)))
      record(c.checker || c.reviewer, 'writing_rewrite', area, '章节复核', c.checkerModel || c.reviewerModel, c.reviewedAt, revision);
    relays(c.relays, 'writing_rewrite', area);
  }
  if (p.mockReview && p.mockReview.status !== 'unavailable') {
    for (const seat of p.mockReview.panel || []) record(seat, 'writing_rewrite', '论文·模拟审稿', '专家团审稿');
    record(p.mockReview.editor || p.mockReview, 'writing_rewrite', '论文·模拟审稿', '模拟审稿裁决');
  }
  relays(paperDoc.relays || p.relays, 'writing_rewrite', '论文');
  for (const [i, fig] of (p.evidence?.customFigures || p.customFigures || []).entries()) {
    if (fig?.aiAssisted && ['raw_observation', 'conceptual_diagram'].includes(fig.assetKind))
      record(fig.aiTool || 'AI 工具待补录', fig.assetKind === 'raw_observation' ? 'raw_experimental_image' : 'conceptual_diagram',
        '图 ' + (i + 1), '图像制作', fig.aiModel, fig.at);
  }
  // the method flow chart (paper-method-figure.js): only when this venue takes one, the same test the export uses
  if (p.methodFigure?.spec && autoDiagram(p)) {
    const m = p.methodFigure;
    record(m.by, 'conceptual_diagram', '论文·方法流程图', '方法流程图的部件与连线（由软件绘制）', m.model, m.at, m.key);
    record(m.checker, 'conceptual_diagram', '论文·方法流程图', '对照代码核对方法流程图', m.checkerModel, m.at, m.key);
  }
  for (const input of config.manualEntries || []) append(input, 'manual');
  for (const e of entries.values()) {
    e.verificationKey = createHash('sha256').update(JSON.stringify([e.id, [...executions.get(e.id)].sort()])).digest('hex');
    const confirmation = config.confirmations?.[e.id];
    if (confirmation?.verificationKey === e.verificationKey) {
      e.humanVerification = clean(confirmation.humanVerification, context).slice(0, 400);
      e.privacyConfirmed = confirmation.privacyConfirmed === true;
    }
  }
  return [...entries.values()];
}

function targetVenue(p) {
  return p.aiDisclosure?.venueId || (venues.has(p.format) ? p.format : '');
}
// Whether the software may put in a diagram AI helped to draw. Springer Nature's rule is written as 「restricted」, but its note says AI
// illustrations are in principle not taken without an editor's leave: nothing is drawn for it on its own.
const NO_AUTO_DIAGRAM = new Set(['springer-nature']);
function autoDiagram(p) {
  const venue = targetVenue(p);
  return venues.get(venue)?.rules?.conceptual_diagram?.status !== 'forbidden' && !NO_AUTO_DIAGRAM.has(venue);
}
function renderStatement(entries, policy, { lang = 'zh', anonymous = false, ...context } = {}) {
  if (!entries.length || !policy) return '';
  const en = lang === 'en', writing = x => ['spelling_grammar', 'writing_rewrite'].includes(x.category);
  const variant = entries.every(writing) ? 'writing_only' : entries.some(writing) ? 'mixed' : 'method_or_code';
  const join = xs => unique(xs).join(en ? ', ' : '、');
  const field = key => join(entries.map(e => e[key] || (en ? 'unrecorded' : '未记录')));
  const verified = entries.every(e => e.privacyConfirmed && e.humanVerification);
  const sections = anonymous ? entries.map(e => labels[e.category][en ? 1 : 0]) : entries.flatMap(e => e.affected);
  const replacements = { tool: field('tool'), version: field('version'), vendor: field('vendor'), dateRange: field('dateRange'),
    scope: join(entries.map(e => labels[e.category][en ? 1 : 0])), sections: join(en ? sections.map(s => s.replace(/^论文·/, 'Chapter: ').replace(/^研究 /, 'Research ').replace(/^调研 /, 'Survey ').replace(' · 轮次 ', ', round ').replace(/^图 /, 'Figure ')) : sections) || (en ? 'unrecorded' : '未记录'),
    verification: verified ? (anonymous ? (en ? 'confirmed by the authors' : '作者已核验') : field('humanVerification'))
      : (en ? 'pending author verification' : '待作者核验') };
  const statement = policy.templates[variant][lang].replace(/\{(\w+)\}/g, (_, key) => replacements[key]);
  const draft = en ? 'Draft for author verification. Use the following wording only after all checks are complete.'
    : '待核验草稿。以下模板中的完成时表述仅供作者逐项核验后使用。';
  const disclaimer = en ? 'These rules summarize public policies for 2025–2026. Before submitting, consult the current instructions of the target journal or conference.' : catalog.disclaimer;
  return clean((verified ? '' : draft + '\n\n> ') + statement + '\n\n' + disclaimer, { ...context, anonymous });
}
function routeDisclosure(ledger, venueId, options = {}) {
  const policy = venues.get(venueId);
  if (venueId && !policy) throw Error('所选刊会没有已登记的规则');
  const entries = [], warnings = [], blockingViolations = [], placements = new Set(), required = [];
  for (const entry of ledger) {
    const rule = policy?.rules[entry.category];
    if (policy && !rule) throw Error('台账中有未登记的 AI 用途');
    const placement = (rule?.placement || []).filter(p => p !== 'exempt' && p !== 'forbidden');
    const status = rule?.status || (entry.category === 'raw_experimental_image' ? 'forbidden' : 'unselected');
    const item = { ...entry, status, placements: placement, note: rule?.note || '' };
    entries.push(item);
    if (status === 'forbidden') { blockingViolations.push(item); continue; }
    if (status === 'restricted') warnings.push(item.note);
    if (placement.length) { required.push(entry); placement.forEach(p => placements.add(p)); }
  }
  if (ledger.length && !policy) warnings.push('请选择目标刊会以生成披露声明');
  if (required.some(e => !e.humanVerification || !e.privacyConfirmed)) warnings.push('有披露条目待作者核验或确认隐私');
  const bilingual = !blockingViolations.length ? Object.fromEntries(['zh', 'en'].map(lang =>
    [lang, renderStatement(required, policy, { ...options, lang })])) : { zh: '', en: '' };
  return { venueId, entries, warnings: unique(warnings), blockingViolations, placements: [...placements],
    statements: bilingual, statement: bilingual[options.lang || 'zh'], disclaimer: catalog.disclaimer };
}
function forPaper(s) {
  const p = s.paper, context = { anonymous: !!p.anonymous, authorNames: p.authorNames, institutions: p.institutions,
    extraSensitive: [s.folder, ...(p.anonymous ? [s.request, s.goal, ...(p.authorNames || []), ...(p.institutions || [])] : [])] };
  const venueId = targetVenue(p);
  return routeDisclosure(collectLedger({ paperDoc: s }), venueId, context);
}
function archiveFiles(route, context = {}) {
  const files = new Map();
  if (!route.placements.length || route.blockingViolations.length) return files;
  if (!context.anonymous) files.set('ai-disclosure-ledger.json', JSON.stringify({ venueId: route.venueId, entries: route.entries.map(({ verificationKey, ...entry }) => entry) }, null, 2) + '\n');
  files.set('ai-disclosure-statement.md', '# AI 使用披露 / AI disclosure\n\n' + route.statements.zh + '\n\n' + route.statements.en + '\n');
  assertArchiveClean(files);
  return files;
}

module.exports = { autoDiagram, forPaper, collectLedger, normalizeEntry, routeDisclosure, renderStatement, targetVenue, archiveFiles, venues, labels, catalog };
