'use strict';

const { clean, fold } = require('./paper-sources');
const { words } = require('./research-rooms');

// Treat the abstract/PDF/catalogue URLs for a paper as one source. Local names are case sensitive.
const { linkIn, doiOf, sourceKey } = require('./source-link');


function proposalSummary({ goal, notes, thresholds, conclusion, options, verdict, problems }) {
  const { scrubText } = require('./redaction');
  return (scrubText(JSON.stringify({ goal, notes, thresholds, conclusion, options, verdict, problems }))?.text || '').slice(0,3000);
}

const NO_GAP = /^(?:无|没有|暂无|无缺口|没有缺口|资料充足|none|n\/a|null)[。.!]?$/i;

function evidenceGap(report, prose) {
  const gap = words(Array.isArray(report?.evidenceGap) ? report.evidenceGap.filter(g => words(g)).join('；') : report?.evidenceGap);
  if (gap && !NO_GAP.test(gap)) return gap;
  // A model can write evidenceGap "无" and still say in its notes that missing evidence decides the direction; that sentence wins.
  // Only sentences that name both the missing evidence and the decision it blocks count, so ordinary caveats are not caught.
  const line = String(prose || '').split(/[\n。！？!?]/).find(s =>
    /(?:缺少|缺乏|尚无|还缺|缺失|仍缺|lack(?:s|ing)?|missing).*(?:资料|文献|原文|依据|对照|反例|证据|evidence|baseline|sources?)/i.test(s) &&
    /(?:无法|难以|不能|不足以|影响|决定|cannot|unable|decide).*(?:方向|选择|价值|训练|判断|选型|投入|direction|train|choice|worth)/i.test(s));
  return words(line);
}

// The project's own notes (research-method.js surveyText, field-papers.js forPrompt) and the hypothesis numbers in them. The AIs read
// them in their prompt and sometimes list them as sources; there is no original to open, so nobody is sent to look for one
// (2026-12-24 实测: three of these cost the survey a literature order). A label with a link or DOI is a real source.
const OWN_NOTE = /^(?:本|当前|这个)?(?:项目)?(?:自己)?(?:的|内|里)?\s*[《「【“"[]*(?:研究工作笔记|(?:开工前的?)?领域现状(?=$|[\s》」】”"\]（(：:，,、。·—-])|(?:研究|科研|登记的)?假设\s*(?:编号)?\s*[：:#]?\s*(?:H-?[0-9a-f]+|\d+)(?![\w%])|H-[0-9a-f]{8}(?!\w))/i;
function ownNote(label) {
  const name = String(label ?? '').trim();
  return !linkIn(name) && !doiOf(name) && OWN_NOTE.test(name);
}

// earlier: sourceKey -> text read for an earlier draft, for a source that does not open this time (source-ledger.js)
async function surveySources(labels, papers, resolve, earlier = new Map()) {
  const unique = new Map();
  for (const label of labels) if (!unique.has(sourceKey(label))) unique.set(sourceKey(label), label);
  const sources = [...unique.values()];
  const texts = {}, held = new Set();
  for (const [i, source] of sources.entries()) {
    const stored = papers.find(p => p.excerpt && [p.link, p.requested].filter(Boolean).some(x => sourceKey(x) === sourceKey(source)));
    if (stored) { texts['S' + (i + 1)] = stored.excerpt; held.add(source); }
  }
  const why = {};
  Object.assign(texts, await resolve({ sources, texts, why }));
  for (const [i, source] of sources.entries()) if (!texts['S' + (i + 1)] && earlier.has(sourceKey(source))) texts['S' + (i + 1)] = earlier.get(sourceKey(source));
  const records = [], missing = [], unread = [], notes = [], seen = new Set();
  for (const [i, source] of sources.entries()) {
    const id = 'S' + (i + 1), text = clean(texts[id]);
    if (!text && ownNote(source)) notes.push(source);
    else if (!text) { missing.push(source); unread.push({ source, ...(why[id] ? { why: why[id] } : {}) }); }
    else if (!seen.has(text)) {
      seen.add(text);
      records.push({ id: 'S' + (records.length + 1), source, text: text.slice(0, Math.min(4000, Math.floor(24000 / sources.length))), ...(held.has(source) ? { stored: true } : {}) });
    }
  }
  return { records, missing, unread, notes };
}

const QUOTE = 600;   // how much of a quote is kept; a longer one is still a quote
function quoted(record, raw) {
  const quote = typeof raw === 'string' && clean(raw);
  if (!record || !quote || quote.length < 8 || quote.includes('[已隐藏')) return false;
  if (clean(record.text).includes(quote)) return true;
  const fq = fold(raw).text;
  return fq.length >= 8 && fold(record.text).text.includes(fq);
}

// Rows of an earlier review whose option has not changed a word since and whose quote is still in what was read this time.
function keptRows(draft, records, rows) {
  return (Array.isArray(rows) ? rows : []).flatMap(({ tradeoff, ...row }) =>
    draft.options.some(o => o.title === row.option && o.tradeoff === tradeoff) && quoted(records.find(r => r.source === row.source), row.quote) ? [row] : []);
}

// One row per option, null where the reviewer's quote is not in the source. kept: rows from keptRows, for options not looked at again.
function checkedRows(draft, review, records, kept = []) {
  return draft.options.map(({ title }) => {
    const row = Array.isArray(review.checks) && review.checks.find(c => c?.option === title);
    const record = row && records.find(r => r.id === row.source);
    if (!quoted(record, row?.quote) || !words(row.reason)) return (!row && kept.find(k => k.option === title)) || null;
    const quote = clean(row.quote);
    const term = words(row.term) || title;
    return { option: title, source: record.source, quote: quote.slice(0, QUOTE), reason: words(row.reason), ...(quote.includes(term) ? { term } : {}) };
  });
}
function surveyChecks(draft, review, records, kept = []) {
  const checks = checkedRows(draft, review, records, kept);
  return checks.every(Boolean) ? checks : null;
}

// A single direct comparison can cover two options. Repeating one method sentence cannot.
function comparisonGap(checks) {
  for (const [i, a] of checks.entries()) {
    for (const b of checks.slice(i + 1)) {
      if (a.source !== b.source || !(a.quote.includes(b.quote) || b.quote.includes(a.quote))) continue;
      if (a.term && b.term && a.term !== b.term) continue;
      return '请补查「' + a.option + '」与「' + b.option + '」的直接比较或各自依据；当前两项重复引用同一段，原文里还分不清两种方法';
    }
  }
  return '';
}

function ticketEvidence(ticket) {
  return { id: ticket.id, question: ticket.text, status: ticket.status, reason: ticket.decision,
    ...(ticket.unread?.length ? { unread: ticket.unread } : {}),
    sources: (ticket.papers || []).map((p, i) => ({ id: 'S' + (i + 1), source: p.link, text: p.excerpt || '', ...paperClaim(p), relevance: p.relevance, trust: p.trust, ...(p.title ? { title: p.title } : {}), ...(p.depth ? { depth: p.depth } : {}) })) };
}
// What a paper's note may be used for. A result another AI checked against the original is evidence; the part it did not find there
// is 缺证据; a result nobody checked (both checkers out, or a note from before the check existed) is not evidence at all, only the
// quoted sentence is (2026-12-01 review).
function paperClaim(p) {
  if (p.gap) return { result: p.result, gap: '缺证据：' + p.gap };
  if (p.checkedBy) return { result: p.result };
  return p.result ? { unverified: '未经核对：' + p.result, checked: false } : { checked: false };
}
// The claims a plan must not rest on: each one marked 缺证据 or never checked, with its ticket and source.
function unsupportedClaims(receipts) {
  return receipts.flatMap(t => !t.sources.some(s => s.text)
    ? [{ ticket: t.id, source: null, claim: t.question }]
    : t.sources.flatMap(s => [s.gap, s.unverified].filter(Boolean)
      .map(claim => ({ ticket: t.id, source: s.id, claim: claim.replace(/^(缺证据|未经核对)：/, '') }))));
}

function decisions(raw, receipts) {
  return receipts.map(t => {
    const decision = Array.isArray(raw.evidenceDecisions) && raw.evidenceDecisions.find(d => d?.ticket === t.id);
    if (decision?.action === 'pause') throw Error('研究负责人建议先暂停：' + (words(decision.reason) || t.question));
    if (decision?.action === 'test') {
      if (!words(decision.reason) || !words(decision.hypothesis) || !words(decision.test))
        throw Error('把缺口交给实验前，请写明待验证假设、验证办法和理由');
      return { ticket: t.id, action: 'test', reason: words(decision.reason), hypothesis: words(decision.hypothesis), test: words(decision.test) };
    }
    const source = decision && t.sources.find(s => s.id === decision.source);
    if (!['keep','change'].includes(decision?.action) || !words(decision.reason) || !quoted(source, decision.quote))
      throw Error('研究负责人还需对照回单原文说明保留或调整什么：' + t.question);
    return { ticket: t.id, action: decision.action, source: source.source, quote: clean(decision.quote).slice(0, QUOTE), reason: words(decision.reason) };
  });
}

// The research floor has sent for papers and goes on by itself once they come: nobody is asked, nothing runs meanwhile
const lookingUp = s => Boolean(s?.status === 'waiting' && s.evidenceReview && !s.ask);

module.exports = { lookingUp, linkIn, sourceKey, proposalSummary, evidenceGap, ownNote, surveySources, checkedRows, keptRows, surveyChecks, comparisonGap, ticketEvidence, paperClaim, unsupportedClaims, decisions };
