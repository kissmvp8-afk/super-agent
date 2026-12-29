'use strict';
const { sentences } = require('./paper-proof');
const { bare } = require('./source-ledger');
const { sourceKey } = require('./source-link');

const MARK = /\[\[(S\d+)\]\]|\{\{(F\d+)\}\}/g;
const marks = text => [...String(text || '').matchAll(MARK)].map(m => m[1] || m[2]);
const written = chapter => [chapter.body, chapter.title, ...(chapter.captions || [])].filter(Boolean).flatMap(sentences);
const recordOf = (info, value) => info?.record || String(value || '').match(/实测记录 (M-[\w-]+)/)?.[1] || '';

// Page, table and figure numbers as the source states them. A number nobody wrote down is not guessed.
const SPOTS = [
  [/第\s*(\d+(?:\s*[-–—~～至到]\s*\d+)?)\s*页|(?:\b(?:pages?|pp?\.)\s*|#page=)(\d+(?:\s*[-–—]\s*\d+)?)(?!\.?\d)/gi, n => '第 ' + n + ' 页'],
  [/(?<![代发列])表\s*(\d+[a-z]?)(?!\.?\d)|\btable\s*(\d+[a-z]?)(?!\.?\d)/gi, n => '表 ' + n],
  [/图\s*(\d+[a-z]?)(?!\.?\d)|\bfig(?:ure|\.)?\s*(\d+[a-z]?)(?!\.?\d)/gi, n => '图 ' + n],
];
const spots = text => [...new Set(SPOTS.flatMap(([re, say]) => [...String(text || '').matchAll(re)].map(m => say((m[1] || m[2]).replace(/\s+/g, '')))))];
// The source's own sentence around a checked quote: 「(Table 2)」 often stands just outside the words that were quoted.
const END = /[。！？]|(?<!\b(?:[Tt]able|[Ff]ig(?:ure)?)\.?\s*\d{1,3}[a-z]?)[.!?](?=\s+[A-Z\u4e00-\u9fff])/g;
function around(source, quote) {
  const at = quote ? String(source || '').indexOf(quote) : -1;
  if (at < 0) return quote;
  const from = Math.max(0, at - 400), near = source.slice(from, at + quote.length + 400), start = at - from;
  const ends = [...near.matchAll(END)].map(m => m.index + 1);
  return near.slice(ends.findLast(e => e <= start) || 0, ends.find(e => e >= start + quote.length) || near.length);
}

// What to read in a chapter. A finished check that still covers every reference in the text is used as it is. Otherwise (not checked
// yet, or changed since) its sentences with a reference are listed as waiting for the check, so that none of them goes missing.
function clauses(chapter) {
  const results = (chapter.proof?.results || []).filter(r => r.text && r.relation !== 'unsafe' && r.code !== 'STRENGTH_DRIFT');
  if (!chapter.body) return results;
  if (chapter.proof?.reason === 'PROMPT_INJECTION') {
    const ids = [...new Set(written(chapter).flatMap(marks))];
    return ids.length ? [{ text: ids.map(id => (id[0] === 'S' ? '[[' + id + ']]' : '{{' + id + '}}')).join(''), hidden: true,
      decision: 'BLOCK', reason: chapter.proof.results?.[0]?.reason || '' }] : [];
  }
  const all = written(chapter), linked = results.filter(r => marks(r.text).length);
  const count = texts => texts.flatMap(marks).sort().join();
  if (chapter.proof && count(all) === count(linked.map(r => r.text)) && linked.every(r => all.some(s => s.includes(r.text)))) return results;
  return all.filter(s => marks(s).length).map(text => ({ text, decision: 'PENDING', reason: '这一章的最新正文还没核查完' }));
}

// Use the clause boundaries and decisions of paper-proof. Never infer a link from similar words.
function claimLinks(paper) {
  const data = paper?.evidence || {};
  const claims = [];
  for (const [n, chapter] of (paper?.sections || []).entries()) {
    let offset = 0;
    for (const result of clauses(chapter)) {
      const links = [];
      const text = result.text.replace(MARK, (_, source, fact) => {
        if (source) {
          const check = result.hidden || result.decision === 'PENDING' ? null : chapter.sourceChecks?.[offset++];
          const ref = data.sources?.[Number(source.slice(1)) - 1];
          const quote = check?.id === source && check.supported === true ? check.evidence : '';
          links.push({ id: source, type: '文献', title: String(ref || '来源已缺失').slice(0, 400),
            excerpt: String(quote || '').slice(0, 300), missing: !ref || !quote, absent: !ref,
            where: spots(ref + ' ' + around(data.texts?.[source], quote)) });
          return '〔' + source + '〕';
        }
        const info = data.factInfo?.[fact] || {};
        const value = data.facts?.[fact], record = recordOf(info, value);
        const round = Number.isInteger(info.round) ? '第 ' + info.round + ' 轮' : info.joint ? '联合实验' : '实验记录';
        links.push({ id: fact, type: round, title: String(value || '未找到对应记录').slice(0, 400), missing: !value, absent: !value,
          request: info.request, version: String(info.checkpoint || info.record || '').slice(0, 100),
          where: record ? ['原始表 ' + record + (info.key ? ' 的「' + info.key + '」' : '')] : [],
          excerpt: [info.key, info.scope, info.attempt && '尝试 ' + info.attempt].filter(Boolean).join(' · ').slice(0, 180) });
        return data.values?.[fact] || data.prose?.[fact] || value || '〔' + fact + '〕';
      });
      if (!links.length && result.decision === 'ALLOW') continue;
      claims.push({ chapter: chapter.title, section: n + 1, text: result.hidden ? '这一章没有通过安全检查，原句先不显示' : text.slice(0, 600),
        decision: result.decision, reason: result.reason, links,
        verified: Boolean(chapter.proofIdentity && chapter.proofIdentity === chapter.proof?.identity) });
    }
  }
  return claims;
}

// The same links read from the other end: pick a source (S), a measurement (F) or a manual record (M), get the sentences that cite it.
// A projection of what is already stored: no model is asked and nothing is written. Sentences are positions in `claims`.
//   entries  { id, ids, kind, type, title, version?, request?, bare?, direct, chapters, hits: [{ claim, where }], tables }
//   unknown  what this index cannot answer for: ids with no record behind them, sentences with no reference, chapters not read
function evidenceIndex(paper, claims = claimLinks(paper)) {
  const data = paper?.evidence || {}, sections = paper?.sections || [];
  const entries = new Map(), byId = new Map(), records = new Map(), missing = new Map();
  const add = (key, id, about) => {
    const e = entries.get(key) || { id, ids: [], ...about, hits: [], tables: [] };
    e.ids.push(id);
    entries.set(key, e);
    byId.set(id, [...(byId.get(id) || []), e]);
    return e;
  };
  for (const [i, label] of (data.sources || []).entries())
    // one paper listed twice (its abs and its pdf address) is one source
    if (label) add('S:' + sourceKey(label), 'S' + (i + 1), { kind: 'source', type: '文献', title: String(label).slice(0, 200), ...(bare(label) ? { bare: true } : {}) });
  for (const [id, value] of Object.entries(data.facts || {})) {
    if (!value) continue;
    const info = data.factInfo?.[id] || {}, record = recordOf(info, value);
    const e = add(id, id, { kind: 'fact', type: Number.isInteger(info.round) ? '第 ' + info.round + ' 轮' : info.joint ? '联合实验' : '实验记录',
      title: String(value).slice(0, 200), version: String(info.checkpoint || record || '').slice(0, 100), request: info.request });
    if (!record) continue;
    if (!records.has(record)) records.set(record, { id: record, ids: [record], kind: 'record', type: '实测记录', title: '', version: record, request: e.request, hits: [], tables: [], facts: [] });
    records.get(record).facts.push(id);
    byId.get(id).push(records.get(record));
  }
  for (const r of records.values()) r.title = '整张原始表，读出 ' + r.facts.length + ' 条实测：' + r.facts.join('、');
  for (const [claim, c] of claims.entries())
    for (const link of c.links) {
      if (link.absent) { missing.set(link.id, (missing.get(link.id) || new Set()).add(claim)); continue; }
      for (const e of byId.get(link.id) || []) {
        // a sentence that cites the same thing twice is one sentence
        let hit = e.hits.find(h => h.claim === claim);
        if (!hit) e.hits.push(hit = { claim, where: [] });
        for (const spot of link.where) if (!hit.where.includes(spot)) hit.where.push(spot);
      }
    }
  // The result tables the paper prints from facts by number, without a sentence of their own.
  for (const table of data.ablations || [])
    for (const row of table.rows || [])
      for (const id of Object.values(row.cells || {}))
        for (const e of byId.get(id) || []) {
          const place = (table.title || '结构化消融') + ' · ' + table.primaryKey + '，' + row.id + ' 行';
          if (!e.tables.includes(place)) e.tables.push(place);
        }
  const chapter = i => ({ section: i + 1, chapter: sections[i].title });
  const all = [...entries.values(), ...records.values()];
  for (const e of all) {
    e.direct = e.hits.length;
    e.chapters = new Set(e.hits.map(h => claims[h.claim].section)).size;
  }
  return { entries: all, total: sections.length, unknown: {
    missing: [...missing].map(([id, at]) => ({ id, claims: [...at] })),
    unregistered: claims.flatMap((c, i) => (c.links.length ? [] : [i])),
    unchecked: sections.flatMap((c, i) => (c.body && (!c.proof || claims.some(x => x.section === i + 1 && x.decision === 'PENDING')) ? [chapter(i)] : [])),
    unwritten: sections.flatMap((c, i) => (c.body || c.proof ? [] : [chapter(i)])),
  } };
}
module.exports = { claimLinks, evidenceIndex };
