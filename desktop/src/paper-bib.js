'use strict';
// Zero-hallucination BibTeX, software/dataset attribution, double-blind anonymization,
// four-way numerical consistency auditing, rebuttal planning, and reproducible evidence manifests (paper.js companion).

const crypto = require('node:crypto');

const clean = (v, max = 300) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

const { doiOf } = require('./source-link');

function arxivOf(text) {
  const m = String(text || '').match(/arxiv\.org\/(?:abs|pdf)\/([\w.-]+?\d)(?:v\d+)?(?:\.pdf)?(?:[?#]|$)/i);
  return m ? m[1] : null;
}

function githubRepoOf(text) {
  const m = String(text || '').match(/https?:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  return m ? m[1].replace(/\.git$/i, '') : null;
}

function openReviewIdOf(text) {
  const m = String(text || '').match(/openreview\.net\/(?:forum|pdf)\?[^#\s]*\bid=([A-Za-z0-9_-]{4,60})/i);
  return m ? m[1] : null;
}

function pmcIdOf(text) {
  const m = String(text || '').match(/(?:pmc\.ncbi\.nlm\.nih\.gov|europepmc\.org)\/articles\/(PMC\d+)/i);
  return m ? m[1].toUpperCase() : null;
}

function pmidOf(text) {
  const m = String(text || '').match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,12})\/?/i);
  return m ? m[1] : null;
}

function aclIdOf(text) {
  const m = String(text || '').match(/aclanthology\.org\/([A-Za-z0-9._-]+?)(?:\.pdf)?\/?(?:[?#]|$)/i);
  return m ? m[1] : null;
}

function hfRepoOf(text) {
  const m = String(text || '').match(/https?:\/\/huggingface\.co\/((?:datasets\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);
  return m ? m[1] : null;
}

function escBib(v) {
  return clean(v, 1400).replace(/[{}\\]/g, '').replace(/([#$%&_])/g, '\\$1').replace(/[~^]/g, ' ');
}

function formatBibEntry(id, meta) {
  const type = meta.entryType || (meta.journal ? 'article' : meta.booktitle ? 'inproceedings' : 'misc');
  const fields = [];
  const add = (k, v) => { if (v) fields.push('  ' + k + ' = {' + escBib(v) + '}'); };
  add('title', meta.title);
  add('author', meta.author);
  add('year', meta.year);
  add('journal', meta.journal);
  add('booktitle', meta.booktitle);
  add('doi', meta.doi);
  add('eprint', meta.arxiv);
  add('archivePrefix', meta.arxiv ? 'arXiv' : null);
  add('url', meta.url);
  add('note', meta.note);
  return '@' + type + '{' + id + ',\n' + fields.join(',\n') + '\n}';
}

// Fetch real BibTeX metadata for a citation text/URL using Crossref, arXiv, OpenReview, PMC/PubMed, ACL Anthology, GitHub, or HF; never invents authors/venues.
async function resolveMetadata(text, fetcher) {
  const raw = String(text || '').trim();
  const acl = aclIdOf(raw);
  const doi = doiOf(raw) || (acl ? ('10.18653/v1/' + acl).toLowerCase() : null);
  if (doi && fetcher) {
    try {
      const res = await fetcher('https://api.crossref.org/works/' + encodeURIComponent(doi), {
        headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const w = (await res.json()).message || {};
        if (doiOf(w.DOI || w.URL) !== doi) throw new Error('DOI 与书目记录不一致');
        const authors = (w.author || []).map(a => [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean).join(' and ');
        const venue = Array.isArray(w['container-title']) ? w['container-title'][0] : w['container-title'];
        const year = w.published?.['date-parts']?.[0]?.[0] || w.issued?.['date-parts']?.[0]?.[0] || null;
        const isProc = /proceedings|conference/i.test(w.type || '');
        return {
          entryType: isProc ? 'inproceedings' : venue ? 'article' : 'misc',
          title: Array.isArray(w.title) ? w.title[0] : w.title || raw,
          author: authors || null,
          year: year ? String(year) : null,
          journal: !isProc ? venue : null,
          booktitle: isProc ? venue : null,
          doi,
          url: w.URL || (acl ? 'https://aclanthology.org/' + acl : 'https://doi.org/' + doi),
        };
      }
    } catch { /* fall through to next resolver */ }
  }
  const ax = arxivOf(raw);
  if (ax && fetcher) {
    try {
      const res = await fetcher('https://export.arxiv.org/api/query?id_list=' + encodeURIComponent(ax), {
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const atom = await res.text();
        const entry = atom.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1];
        if (entry && arxivOf(entry.match(/<id>([^<]+)<\/id>/i)?.[1]?.trim()) === ax) {
          const title = clean(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1], 300);
          const authors = [...entry.matchAll(/<name>([^<]+)<\/name>/gi)].map(m => clean(m[1], 80)).join(' and ');
          const year = entry.match(/<published>(\d{4})/)?.[1] || null;
          return {
            entryType: 'misc',
            title: title || raw,
            author: authors || null,
            year,
            arxiv: ax,
            url: 'https://arxiv.org/abs/' + ax,
          };
        }
      }
    } catch { /* fall through */ }
  }
  const orId = openReviewIdOf(raw);
  if (orId && fetcher) {
    try {
      const res = await fetcher('https://api2.openreview.net/notes?id=' + encodeURIComponent(orId), {
        headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const note = (await res.json()).notes?.[0];
        const val = v => (v && typeof v === 'object' && 'value' in v ? v.value : v);
        if (note && (note.id === orId || note.forum === orId)) {
          const c = note.content || {};
          const yr = new Date(note.pdate || note.cdate || 0).getFullYear();
          const venue = clean(val(c.venue) || val(c.venueid) || 'OpenReview', 140);
          return {
            entryType: /iclr|neurips|icml|corl|aaai|acl|cvpr|conference/i.test(venue) ? 'inproceedings' : 'misc',
            title: clean(val(c.title), 300) || raw,
            author: [].concat(val(c.authors) || []).filter(Boolean).join(' and ') || null,
            year: yr > 1990 ? String(yr) : null,
            booktitle: venue || null,
            url: 'https://openreview.net/forum?id=' + orId,
          };
        }
      }
    } catch { /* fall through */ }
  }
  const pmc = pmcIdOf(raw);
  const pmid = pmidOf(raw);
  if ((pmc || pmid) && fetcher) {
    try {
      const q = pmc ? 'PMCID:' + pmc : 'EXT_ID:' + pmid;
      const res = await fetcher('https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=' + encodeURIComponent(q) + '&format=json&pageSize=1', {
        headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const hit = (await res.json()).resultList?.result?.[0];
        if (hit && hit.title) {
          return {
            entryType: 'article',
            title: clean(hit.title, 300),
            author: clean(String(hit.authorString || '').replace(/,\s*/g, ' and '), 300) || null,
            year: hit.pubYear ? String(hit.pubYear) : null,
            journal: clean(hit.journalTitle, 140) || null,
            doi: doiOf(hit.doi) || null,
            url: pmc ? 'https://europepmc.org/articles/' + pmc : 'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/',
          };
        }
      }
    } catch { /* fall through */ }
  }
  const repo = githubRepoOf(raw);
  if (repo) {
    return {
      entryType: 'misc',
      title: clean(raw, 240),
      url: 'https://github.com/' + repo,
      note: 'Open-source repository / software attribution',
    };
  }
  const hf = hfRepoOf(raw);
  if (hf) {
    return {
      entryType: 'misc',
      title: clean(raw, 240),
      url: 'https://huggingface.co/' + hf,
      note: hf.startsWith('datasets/') ? 'Hugging Face dataset attribution' : 'Hugging Face model attribution',
    };
  }
  return { entryType: 'misc', title: clean(raw, 240) };
}

async function resolveBibtex(id, text, fetcher = fetch) {
  return formatBibEntry(id, await resolveMetadata(text, fetcher));
}

// Read the flat fields written by previous versions. New exports keep structured, source-bound metadata.
function legacyMetadata(entry) {
  if (typeof entry !== 'string') return null;
  const match = entry.match(/^@(article|misc|inproceedings)\{/i);
  if (!match) return null;
  const meta = { entryType: match[1].toLowerCase() };
  for (const [, key, value] of entry.matchAll(/\b(title|author|year|journal|booktitle|doi|url)\s*=\s*\{([^{}]*)\}/gi))
    meta[key.toLowerCase()] = value;
  return meta;
}

function anonymizeDoubleBlind(text, { authorNames = [], institutions = [] } = {}) {
  let out = String(text || '');
  out = out.replace(/https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/gi, 'https://anonymous.4open.science/r/REDACTED');
  out = out.replace(/(?:\/Users\/|\/home\/|C:\\Users\\)[^\s"'`<>)]+/g, '<ANONYMOUS_PATH>');
  const terms = [...authorNames, ...institutions].filter(t => typeof t === 'string' && t.trim()).sort((a, b) => b.length - a.length);
  for (const term of terms) {
    const escaped = term.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '[ANONYMIZED]');
  }
  return out;
}

// Four-way numerical consistency audit: verifies numbers cited in sections match recorded experimental facts.
function auditNumericConsistency(sections = {}, evidence = {}) {
  const knownNumbers = new Set();
  for (const exp of evidence.experiments || []) {
    for (const r of exp.rounds || []) {
      for (const v of Object.values(r.metrics || {})) {
        if (Number.isFinite(v)) {
          knownNumbers.add(String(v));
          knownNumbers.add(String(Number(v.toPrecision(6))));   // as the facts and the results table print it
          knownNumbers.add(Number(v).toFixed(2));
          knownNumbers.add(Number(v).toFixed(3));
        }
      }
    }
  }
  const issues = [];
  for (const [key, sec] of Object.entries(sections || {})) {
    const chapter = sec?.title || key;
    const body = String(sec?.body || '');
    // Flag decimal metrics in 实验/结论 chapters that aren't backed by {{F...}} placeholders or known values
    if (!/实验|结果|结论|摘要|experiment|result/i.test(chapter)) continue;
    const stripped = body.replace(/\{\{F\d+\}\}/g, '').replace(/\[\[S\d+\]\]/g, '');
    const decimals = stripped.match(/\b\d+\.\d+\b/g) || [];
    for (const num of decimals) {
      if (!knownNumbers.has(num) && Number(num) !== 0) {
        issues.push({ chapter, value: num, message: '章节「' + chapter + '」出现未通过事实占位符引用的小数 ' + num + '，请核对是否与实测表一致' });
      }
    }
  }
  return { ok: issues.length === 0, issues };
}

// Parse reviewer comments into actionable Rebuttal items linked to evidence/experiment gaps.
function buildRebuttalPlan(reviewerText = '') {
  const raw = String(reviewerText || '').trim();
  if (!raw) return [];
  const blocks = raw.split(/\n\s*(?=(?:[-*•]|\d+[.)、]|\[?R\d+\]?|Weakness\s*\d*|Q\d+|Comment\s*\d*)\s*)/i)
    .map(s => s.trim()).filter(s => s.length >= 6);
  return blocks.slice(0, 30).map((text, idx) => {
    const needsExperiment = /ablation|experiment|baseline|seed|variance|metric|dataset|compare|benchmark|实测|实验|消融|对比|基线|种子|复现/i.test(text);
    const needsCitation = /cite|citation|related work|prior work|reference|missing paper|引用|文献|相关工作|漏引/i.test(text);
    const needsClarity = /typo|unclear|notation|figure|table|caption|writing|表述|公式|图|表|措辞/i.test(text);
    return {
      id: 'R' + (idx + 1),
      comment: clean(text, 800),
      actions: [
        ...(needsExperiment ? ['research:补实验'] : []),
        ...(needsCitation ? ['survey:补文献对比'] : []),
        ...(needsClarity || (!needsExperiment && !needsCitation) ? ['writing:修订正文说明'] : []),
      ],
      status: 'pending',
    };
  });
}

// Reproducible evidence bundle manifest with SHA-256 digests of every exported file.
function evidenceBundleManifest(filesMap, meta = {}) {
  const entries = [];
  for (const [name, content] of filesMap.entries()) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    entries.push({
      file: name,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    });
  }
  entries.sort((a, b) => a.file.localeCompare(b.file));
  return {
    version: 1,
    ...meta,
    files: entries,
  };
}

module.exports = {
  doiOf,
  arxivOf,
  githubRepoOf,
  openReviewIdOf,
  pmcIdOf,
  pmidOf,
  aclIdOf,
  hfRepoOf,
  formatBibEntry, resolveMetadata, legacyMetadata,
  resolveBibtex,
  anonymizeDoubleBlind,
  auditNumericConsistency,
  buildRebuttalPlan,
  evidenceBundleManifest,
};
