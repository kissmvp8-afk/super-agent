'use strict';
// 调研报告的出处账（2026-12-25 实测：「比较方案」重写以后，上一稿引用过的 3 篇重点论文没了，换成 4 条只读到摘要的，2 条连题名都没有，复核也放行了）。
// A rewrite started from the question alone: the writer was never shown what earlier drafts had cited or what the floor had read, and the
// reviewer saw only the sources that were left. Here is that list, for both of them. It states facts; whether a paper is still needed is
// for the writer to say (droppedSources) and the reviewer to judge (sourceNote). Documents.advance keeps it on the survey as `sourceLedger`.
//   note(s, records, papers)           a draft's sources were read for its review: remember them, with their titles and how far they were read
//   pool(s, papers) -> what can be cited, the important ones first; lost(s, papers) -> important ones this draft no longer cites
//   forWriter / forReviewer            the same, as text for a prompt
//   title(s, records, papers)          a bare link gets the title the floor knows it by; named(...) the one the reviewer found in the text
const { linkIn, linksIn, sourceKey } = require('./source-link');
const { fold } = require('./paper-sources');

const KEPT = 40, TEXT = 1500, SHOWN = 20;
const list = v => (Array.isArray(v) ? v : []);
const flat = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const PAPER = /(?:^|\.)(?:arxiv\.org|doi\.org|europepmc\.org|ncbi\.nlm\.nih\.gov|openreview\.net|aclanthology\.org|proceedings\.mlr\.press)$/i;
const isPaper = source => { try { return PAPER.test(new URL(linkIn(source)).hostname); } catch { return false; } };
// a source that is a link and nothing a person could tell the paper by
const bare = source => { const link = linkIn(source); return Boolean(link) && flat(String(source).replace(link, '')).replace(/[\s（）()\[\]:：,，。.;；-]/g, '').length < 4; };
const withTitle = (source, title) => (title && bare(source) ? flat(title).slice(0, 200) + ' ' + linkIn(source) : source);

function known(s, papers) {
  const out = new Map();
  const add = (link, title, depth) => {
    if (!link) return;
    const key = sourceKey(link), was = out.get(key) || {};
    out.set(key, { title: was.title || flat(title), depth: was.depth === '全文' ? was.depth : depth || was.depth });
  };
  for (const r of list(s.field?.reading)) if (r.depth && r.depth !== '未读到') add(r.link, r.title, r.depth);
  for (const p of list(papers)) for (const link of [p.link, p.requested]) add(link, p.title, p.depth || '全文');
  return out;
}

function title(s, records, papers = []) {
  const about = known(s, papers), before = new Map(list(s.sourceLedger).map(e => [e.key, e]));
  for (const r of records) {
    const key = sourceKey(r.source), k = about.get(key);
    r.source = withTitle(r.source, k?.title || before.get(key)?.title);
    // read as it is just now (no stored excerpt): a paper's own link gives its full text
    const depth = r.stored ? k?.depth : isPaper(r.source) ? '全文' : k?.depth;
    delete r.stored;
    if (depth) r.depth = depth;
  }
  return records;
}
// titles: { S2: '…' } from the reviewer, for the ones that came without. Kept only when the text really carries it. -> [[old, new]]
function named(records, titles) {
  const out = [];
  if (!titles || typeof titles !== 'object') return out;
  for (const r of records) {
    const t = flat(titles[r.id]);
    if (t.length < 8 || t.length > 200 || !bare(r.source) || !fold(r.text).text.toLowerCase().includes(fold(t).text.toLowerCase())) continue;
    const was = r.source;
    r.source = withTitle(was, t);
    out.push([was, r.source]);
  }
  return out;
}

function note(s, records) {
  const all = new Map(list(s.sourceLedger).map(e => [e.key, e]));
  for (const r of records) {
    const key = sourceKey(r.source), was = all.get(key);
    all.set(key, { ...(was || { key }), source: r.source, title: bare(r.source) ? was?.title || '' : flat(String(r.source).replace(linkIn(r.source) || '', '')),
      ...(r.depth ? { depth: r.depth } : {}), text: String(r.text || '').slice(0, TEXT) });
  }
  s.sourceLedger = [...all.values()].slice(-KEPT);
}
const texts = s => new Map(list(s.sourceLedger).filter(e => e.text).map(e => [e.key, e.text]));

function pool(s, papers = []) {
  const about = known(s, papers), out = new Map();
  const add = (source, why, important) => {
    const key = sourceKey(source), k = about.get(key), e = out.get(key) || { key, source, why: [], important: false };
    e.source = withTitle(e.source, k?.title); e.important ||= important;
    if (k?.depth) e.depth = k.depth;
    if (!e.why.includes(why)) e.why.push(why);
    out.set(key, e);
  };
  for (const e of list(s.sourceLedger)) { add(e.source, '前面的稿子引用过', true); if (e.depth) out.get(e.key).depth = e.depth; }
  // a survey from before there was a ledger: its last checked draft
  if (!s.sourceLedger && s.draft?.checks) for (const source of list(s.draft.sources)) add(source, '前面的稿子引用过', true);
  for (const n of list(s.userNotes)) for (const link of linksIn(n.note)) add(link, '用户点名要看的', about.has(sourceKey(link)) || out.has(sourceKey(link)));
  for (const r of list(s.field?.reading)) if (r.link && r.depth && r.depth !== '未读到' && r.reading?.action !== 'skip')
    add(r.link, r.reading?.action === 'reconstruct' ? '开工前当核心论文精读过' : '开工前读过', r.reading?.action === 'reconstruct');
  for (const p of list(papers)) if (p.link) add(p.link, '补查时读到的', false);
  const rank = e => (e.important ? 0 : 2) + (e.depth === '全文' ? 0 : 1);
  return [...out.values()].map((e, i) => [e, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([e]) => e);
}
// One known only by its abstract is no loss when something better stands in for it.
function lost(s, papers = []) {
  const cited = new Set([...list(s.draft?.sources), ...list(s.draft?.moreSources)].map(sourceKey));
  return pool(s, papers).filter(e => e.important && e.depth !== '摘要' && !cited.has(e.key));
}

const row = e => ({ source: e.source, ...(e.depth ? { read: e.depth } : {}), why: e.why.join('、') });
function forWriter(s, papers = []) {
  const all = pool(s, papers);
  if (!all.length) return '';
  return '\n这一层已经读到过的出处，可以直接引用，不用联网重找（read 是读到的程度）：' + JSON.stringify(all.slice(0, SHOWN).map(row))
    + '。前面的稿子引用过的、用户点名的、当核心论文精读过的，和这次的比较仍然有关就留着；确实用不上的，在 JSON 里加 droppedSources:[{"source":"原样照抄","why":"为什么不用了"}]。'
    + '同一个说法，有读到全文的就别只靠摘要。sources 每条写成「题名 网址」。';
}
function forReviewer(s, records, papers = []) {
  const gone = lost(s, papers), said = new Map(list(s.droppedSources).map(d => [sourceKey(d?.source), flat(d?.why)])), text = texts(s);
  const thin = records.filter(r => r.depth && r.depth !== '全文').map(r => r.id + (r.depth === '摘要' ? '（只读到摘要）' : '（' + r.depth + '）')), noName = records.filter(r => bare(r.source)).map(r => r.id);
  return (thin.length ? '\n这几条不是论文全文：' + thin.join('、') + '。只读到摘要的，撑不起具体数值和适用条件。' : '')
    + (noName.length ? '\n这几条只有网址、没有题名：' + noName.join('、') + '。在 JSON 里加 titles:{"' + noName[0] + '":"原文里写着的题名"}，原文里看不到就不写。' : '')
    + (gone.length ? '\n下面这些重要出处已经读到过，这一稿却没有引用：' + JSON.stringify(gone.slice(0, 10).map(e => ({ ...row(e), ...(said.get(e.key) ? { writerSays: said.get(e.key).slice(0, 200) } : {}), ...(text.has(e.key) ? { text: text.get(e.key).slice(0, 500) } : {}) })))
      + '。请判断去掉以后结论的依据是不是变弱了：变弱了就 pass:false，在 note 里点名补回哪几条、各支撑哪一点；确实可以不用，就在 JSON 里加 sourceNote，写清为什么。' : '');
}
module.exports = { title, named, note, texts, pool, lost, forWriter, forReviewer, bare };
