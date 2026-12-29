'use strict';
const { sentences, spots, around } = require('./paper-proof');
const { bare } = require('./source-ledger');
const { sourceKey } = require('./source-link');

const MARK = /\[\[(S\d+)\]\]|\{\{(F\d+)\}\}/g;
const marks = text => [...String(text || '').matchAll(MARK)].map(m => m[1] || m[2]);
const written = chapter => [chapter.body, chapter.title, ...(chapter.captions || [])].filter(Boolean).flatMap(sentences);
const recordOf = (info, value) => info?.record || String(value || '').match(/实测记录 (M-[\w-]+)/)?.[1] || '';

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

// Compare the reverse index with a fresh full pass before reusing any independent review.
function reviewPlan(paper, previous, heading) {
  const { assess, universal } = require('./paper-proof');
  const { digest } = require('./research-protocol');
  const { sections, evidence } = paper;
  const gates = sections.map(c => assess(c, evidence, { heading }));
  const current = { ...paper, sections: sections.map((c,i) => ({ ...c, proof: gates[i] })) };
  const claims = claimLinks(current), index = evidenceIndex(current, claims);
  const all = sections.map((_, i) => i);
  const { facts, factInfo } = evidence;
  const row = (d, id) => [d.facts?.[id], d.values?.[id], d.prose?.[id], d.factInfo?.[id]];
  const ids = Object.keys(facts || {});
  const changed = ids.filter(id => digest(row(previous,id)) !== digest(row(evidence,id)));
  const dependencies = sections.map(() => new Set());
  for (const e of index.entries) {
    if (e.kind !== 'fact') continue;
    for (const hit of e.hits) dependencies[claims[hit.claim].section - 1].add(e.id);
  }
  const fingerprint = (i, data) => digest([...dependencies[i]].map(id => [id, ...row(data,id)]));
  const fingerprints = all.map(i => fingerprint(i,evidence));
  const affected = all.filter(i => fingerprints[i] !== fingerprint(i,previous));
  const full = reason => ({ gates, review: all, reason, fingerprints });
  if (paper.incremental?.reason === 'miss') return full('miss');
  const global = structuredClone(evidence), rest = structuredClone(previous);
  // A measured number is duplicated in the raw round. Mask only that precise cell.
  for (const id of changed) {
    const info = factInfo?.[id];
    if (info?.type !== 'measurement' || info.alternative) continue;
    let before;
    for (const data of [rest, global]) {
      const experiment = data.experiments?.find(e => e.request === info.request);
      const round = experiment?.rounds?.find(r => r.n === info.round);
      const value = round?.metrics?.[info.key];
      if (!Number.isFinite(value) || !data.values?.[id]) return full('unknown');
      for (const threshold of experiment.thresholds || []) {
        if (data === global && threshold.key === info.key && Number.isFinite(threshold.target) &&
            Math.sign(value - threshold.target) !== Math.sign(before - threshold.target)) return full('reversal');
      }
      before = value;
      delete round.metrics[info.key];
    }
  }
  for (const key of ['facts','values','prose','factInfo']) {
    if ([...Object.keys(rest[key] || {}), ...Object.keys(global[key] || {})].some(id => !ids.includes(id))) return full('unknown');
    delete rest[key];
    delete global[key];
  }
  if (digest(global) !== digest(rest) || digest(ids) !== digest(Object.keys(previous.facts || {})) ||
      Object.values(index.unknown).some(list => list.length)) return full('unknown');
  const risk = /所有|全部|全称|均已|均可|均为|始终|必然|从未|优于|高于|超过|不及|不如|未通过|反而|逆转|相悖|反例|相反|反转|未达标|失败|不再|下降|降低|劣于|低于|推翻|矛盾|否定|counterexample|failed|worse|decreas|contradict|\bnot\b/i;
  for (const id of changed) {
    const entry = index.entries.find(e => e.id === id);
    if (!entry?.direct || entry.tables.length || digest(previous.factInfo?.[id] ?? null) !== digest(factInfo?.[id] ?? null) ||
        risk.test(JSON.stringify([row(previous,id), row(evidence,id)]))) return full('counterexample');
  }
  for (const [i,c] of sections.entries()) {
    const lines = [c.body,...(c.captions || [])].flatMap(sentences);
    if (paper.finalEval?.rows.some(r => r.index === i && (r.verdict !== 'supported' || r.yellow)) ||
        !c.body || !c.proofIdentity || c.proofIdentity !== c.proof?.identity || c.proof.decision !== 'ALLOW' ||
        !lines.length || lines.some(x => !marks(x).length || /\d/.test(x.replace(MARK,''))) ||
        gates[i].results.some(r => !marks(r.text).length) ||
        written(c).some(x => universal.test(x) || risk.test(x)) || claims.some(x => x.section === i+1 && x.links.some(l => l.missing)))
      return full('unknown');
    if (assess(c, previous, { heading }).identity !== c.proofIdentity) return full('unknown');
    if (gates[i].decision !== 'ALLOW' || digest(gates[i].results) !== digest(c.proof.results))
      return full(affected.includes(i) ? 'changed' : 'miss');
  }
  return { gates, review: affected, fingerprints, reason: 'indexed' };
}
module.exports = { claimLinks, evidenceIndex, reviewPlan };
