'use strict';
// Whole-paper mock review (2026-12-10): once a paper is delivered, another AI reads the whole manuscript as a reviewer of the
// chosen venue, scores it on the same rubric as the plan review (research-mock-review.js, data/review-rubrics.json) with the
// expert seats' checks in view, and lists what a real reviewer would ask for. Its comments go into the ordinary rebuttal flow:
// 补实验 and 补文献 as tickets to the floors below, writing comments straight back to the chapter they point at
// (paper-followup.js), so the paper is revised before the person ever sees a real review.
// A paper is reviewed this way once. A review that found the manuscript changed under it is tried again at most once more;
// a real review the person pasted is never replaced.
const { createHash } = require('node:crypto');
const mock = require('./research-mock-review');
const { readable } = require('./paper');
const { cleanText } = require('./research-design-export');

const KINDS = {
  experiment: 'research:补实验',
  literature: 'survey:补文献对比',
  writing: 'writing:修订正文说明',
};
const MAX_COMMENTS = 6;
const MAX_ATTEMPTS = 2;
const BODY_BUDGET = 60000;
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

// The manuscript as delivered: a review is about this text and nothing else.
function identity(s) {
  const p = s?.paper || {};
  return digest([p.bundle?.revision || null, (p.sections || []).map((c) => [c.title, c.body || null, c.captions || []])]);
}

// The track the paper is aimed at: the one chosen for submission, then the plan's track, then one matching the format.
function venueFor(s, planVenue) {
  const ids = mock.venues.map((v) => v.id);
  const chosen = [s?.paper?.submission?.venueId, s?.paper?.rebuttal?.venueId, planVenue].find((id) => ids.includes(id));
  if (chosen) return chosen;
  const format = String(s?.paper?.format || '').toLowerCase();
  const byFormat = [
    [/nature/, 'nature-flagship'],
    [/ieee/, 'ieee-transactions'],
    [/iclr/, 'iclr-2026'],
    [/cvpr/, 'cvpr'],
    [/neurips|nips/, 'neurips'],
    [/scientific|srep/, 'scientific-reports'],
  ].find(([re, id]) => re.test(format) && ids.includes(id));
  return byFormat ? byFormat[1] : ids[0];
}

// Whether a delivered paper should be reviewed now. Returns null when it should, otherwise why not.
function due(s) {
  const p = s?.paper;
  if (!p?.bundle || s.status !== 'done' || !Array.isArray(p.sections)) return 'not-delivered';
  if (p.rebuttal && !p.rebuttal.mock) return 'real-review';
  const r = p.mockReview;
  if (!r) return null;
  if (r.status === 'stale' && (r.attempts || 0) < MAX_ATTEMPTS && r.identity !== identity(s)) return null;
  return 'reviewed';
}

function buildPrompt(s, venueId, { context = '' } = {}) {
  const v = mock.getVenue(venueId), p = s.paper;
  const data = p.evidence || { facts: {}, sources: [] };
  let budget = BODY_BUDGET;
  const chapters = p.sections.map((c, i) => {
    const text = readable([c.body || c.previousBody || '', ...(c.captions || [])].join('\n'), { facts: data.facts || {} });
    const cut = text.slice(0, Math.max(0, Math.min(text.length, budget)));
    budget -= cut.length;
    return '## ' + (i + 1) + '. ' + c.title + '\n' + cut + (cut.length < text.length ? '\n（篇幅所限，后文略）' : '');
  });
  return [
    '你是独立于作者的期刊审稿人，代表本项目的专家团对整篇论文做投稿前模拟审稿。对照所选轨道的评分卡逐维度打分，再提出真实审稿人最可能提的意见。',
    '总评须取 overallScale.values 中的原值，逐一评所有 dimensions，定性维度写评语。意见只针对论文里能看到的问题，引用具体章节；文中实测数字来自核准记录，不要质疑数字本身是否被测过，可以质疑是否足以支持结论。',
    '每条意见写 kind：experiment（需要补实验、补测量、补对照或补种子）、literature（需要补文献或与相关工作对比）、writing（论证、结构、表述、局限说明、图表说明）；section 原样填章节标题；comment 写成审稿意见本身（一两句话，可直接交给作者），不要换行。最多 ' +
      MAX_COMMENTS + ' 条，按重要性排序；没有值得提的问题就返回空数组。',
    '禁止用作拒稿或扣分依据：' + JSON.stringify(v.notValidRejectReasons),
    JSON.stringify({
      venueId: v.id,
      overallScale: v.overallScale,
      dimensions: v.dimensions,
      fatalRejectReasons: v.fatalRejectReasons,
      specialFlags: v.specialFlags,
    }),
    '只返回 JSON {venueId,overallScore,dimensions:[{id,score,note}],comments:[{kind:"experiment|literature|writing",section,comment,severity:"high|medium|low"}],summary,notViolatingOfficialExclusions:true}，用 <<<PAPER_REVIEW_JSON 和 PAPER_REVIEW_JSON>>> 两行包住。',
    context ? '专家团的检查项与项目背景：' + context.slice(0, 12000) : '',
    '论文标题：' + (p.title || s.goal),
    '待审全文：\n' + cleanText(chapters.join('\n\n'), { extraSensitive: [s.folder].filter(Boolean) }),
    '引用出处：' + JSON.stringify((data.sources || []).slice(0, 60)).slice(0, 12000),
  ]
    .filter(Boolean)
    .join('\n');
}

function sectionIndex(sections, title) {
  const t = String(title || '').replace(/^\s*\d+[.、]\s*/, '').trim();
  if (!t) return null;
  const exact = sections.findIndex((c) => c.title === t);
  if (exact >= 0) return exact;
  const loose = sections.findIndex((c) => c.title && (c.title.includes(t) || t.includes(c.title)));
  return loose >= 0 ? loose : null;
}

// The reviewer's answer, checked the same way as the plan review. Comments that lean on a reason the track rules out are
// dropped rather than failing the whole review.
function parse(rawText, venueId, sections = []) {
  const v = mock.getVenue(venueId);
  const text = typeof rawText === 'string' ? rawText : '';
  const marked = text.match(/<<<PAPER_REVIEW_JSON\s*([\s\S]+?)\s*PAPER_REVIEW_JSON>>>/);
  const o = mock.parseJson(marked ? marked[1] : rawText, '整篇模拟审稿');
  const { overallScore, dimensions } = mock.checkScores(o, v);
  if (!Array.isArray(o.comments)) throw Error('整篇模拟审稿缺少意见列表');
  const dropped = [];
  const comments = [];
  for (const c of o.comments.slice(0, MAX_COMMENTS * 2)) {
    if (!c || !Object.hasOwn(KINDS, c.kind) || typeof c.comment !== 'string' || !c.comment.trim()) continue;
    const comment = cleanText(c.comment.replace(/\s+/g, ' ').trim()).slice(0, 600);
    if (mock.excludedReason(comment, v)) { dropped.push(comment.slice(0, 80)); continue; }
    const index = sectionIndex(sections, c.section);
    comments.push({
      kind: c.kind,
      comment,
      severity: ['high', 'medium', 'low'].includes(c.severity) ? c.severity : 'medium',
      ...(index == null ? {} : { section: index, sectionTitle: sections[index].title }),
    });
    if (comments.length >= MAX_COMMENTS) break;
  }
  return {
    venueId: v.id,
    overallScore,
    dimensions,
    comments,
    dropped,
    summary: typeof o.summary === 'string' ? cleanText(o.summary.trim()).slice(0, 1200) : '',
  };
}

// The comments as review text the rebuttal splitter reads (one numbered line each, under one reviewer with the score).
function reviewText(review) {
  return ['Reviewer 1 (score: ' + review.overallScore + ')', ...review.comments.map((c, i) => i + 1 + '. ' + c.comment)].join('\n');
}

// After paper-rebuttal.planRebuttal split reviewText(review): each item carries the reviewer's own kind and chapter, not a
// keyword guess. Experiments with no research floor to run them are answered in the text as a stated limitation. Writing
// comments are marked for paper-followup to send straight back to their chapter.
function shapeItems(rebuttal, review, { lab = true } = {}) {
  if (rebuttal.items.length !== review.comments.length) throw Error('模拟审稿意见没有按条拆开');
  rebuttal.items.forEach((item, i) => {
    const c = review.comments[i];
    const kind = c.kind === 'experiment' && !lab ? 'writing' : c.kind;
    const comment = c.comment + (kind !== c.kind ? '（项目里没有研究层可以补跑，请在正文如实写明这一局限，不推断未测的结果）' : '');
    const actions = [KINDS[kind]];
    Object.assign(item, {
      comment,
      actions,
      priority: c.severity === 'high' ? 'high' : 'normal',
      ...(c.section == null ? {} : { sectionIndex: c.section, sectionRef: c.sectionTitle }),
      ...(kind === 'writing' ? { autoWrite: true } : {}),
      subItems: [{ id: item.reviewer + '-Q' + (i + 1) + 'a', comment, actions, status: 'pending' }],
    });
  });
  rebuttal.mock = { by: review.by, model: review.model || null, venueId: review.venueId, at: review.at };
  return rebuttal;
}

module.exports = { identity, venueFor, due, buildPrompt, parse, reviewText, shapeItems, KINDS, MAX_ATTEMPTS };
