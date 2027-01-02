'use strict';
// 领域现状 (2026-11-30, the person's rule): before a 调研层 compares options, it reads the newest related papers to learn how far
// researchers have got, and judges whether the direction is still worth doing.
//   find:  the papers the deep research report cites, and five free scholarly indexes searched with a few English queries:
//          OpenAlex (widest, marks free full text), Semantic Scholar (strong in AI and robotics), DBLP (computer science venues),
//          arXiv and Europe PMC. Merged by DOI / arXiv id / title, ranked (cited by the report, found in several indexes, relevance,
//          recent, cited often), the newest years only (the report's own picks are kept whatever their year).
//   read:  the free full text where there is one (first pages of the PDF), otherwise the abstract, marked as such.
//   note:  the light-tier AI notes each paper (method, data, result, limits, relevance), a few papers per run.
// Nothing here decides: the floor's research lead writes the field's state and the verdict from these notes (floor-actions.js).
// No account, key or e-mail address is sent to any index.

const surveySources = require('./survey-sources');
const aiWebSearch = require('./ai-web-search');

const YEARS = 3;
const CLASSIC_MIN_CITES = 200;
const BATCH = 3;
const PARALLEL = 3;
const FIRST_BATCH = 10;   // papers the first batch reads (2026-12-23, the person's choice)
const TEXT_PER_PAPER = 16000;
const TIMEOUT = 15000;

const clean = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const titleKey = t => clean(t, 300).toLowerCase().replace(/[^a-z0-9一-鿿]+/g, '');
function arxivId(url) { const m = String(url || '').match(/arxiv\.org\/(?:abs|pdf|html)\/([\w.-]+?\d)(?:v\d+)?(?:\.pdf)?(?:[?#]|$)/i); return m ? m[1] : null; }
const { doiOf } = require('./source-link');

// OpenAlex keeps abstracts as word -> positions.
function abstractFrom(index) {
  if (!index || typeof index !== 'object') return '';
  const words = [];
  for (const [w, at] of Object.entries(index)) for (const i of at || []) if (Number.isInteger(i) && i < 2000) words[i] = w;
  return clean(words.filter(Boolean).join(' '), 3000);
}

async function getJson(fetcher, url) {
  const res = await fetcher(url, { headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(new URL(url).host + ' 暂时不可用（' + res.status + '）');
  return res.json();
}

const INDEXES = {
  async openalex(q, n, from, fetcher) {
    const url = new URL('https://api.openalex.org/works');
    url.search = new URLSearchParams({ search: q, filter: 'from_publication_date:' + from + '-01-01', 'per-page': String(n) }).toString();
    return ((await getJson(fetcher, url.href)).results || []).map(w => ({
      title: clean(w.display_name || w.title, 300), year: w.publication_year, cites: w.cited_by_count || 0, retracted: w.is_retracted === true,
      authors: clean((w.authorships || []).slice(0, 6).map(a => a.author?.display_name).filter(Boolean).join('、'), 200),
      abstract: abstractFrom(w.abstract_inverted_index), doi: doiOf(w.doi), link: w.doi || w.id,
      pdf: w.best_oa_location?.pdf_url || (/\.pdf($|\?)/i.test(w.open_access?.oa_url || '') ? w.open_access.oa_url : null),
      venue: clean(w.primary_location?.source?.display_name, 120),
    }));
  },
  async semanticscholar(q, n, from, fetcher) {
    const url = new URL('https://api.semanticscholar.org/graph/v1/paper/search');
    url.search = new URLSearchParams({ query: q, limit: String(n), year: from + '-', fields: 'title,year,authors,abstract,citationCount,openAccessPdf,externalIds,url,venue' }).toString();
    // Without a key it allows about one request a second (2026-12-11: three queries back to back were all refused with 429).
    // Spaced and retried like the platform searches; still refused, the remaining queries are not sent.
    let res;
    try {
      res = await surveySources.throttledFetch(url.href, { headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent' } }, { fetcher, retries: 2 });
    } catch (error) {
      if (error?.diagnosis?.kind === 'rate_limited') error.stopIndex = true;
      throw error;
    }
    return ((await res.json()).data || []).map(p => ({
      title: clean(p.title, 300), year: p.year, cites: p.citationCount || 0,
      authors: clean((p.authors || []).slice(0, 6).map(a => a.name).join('、'), 200), abstract: clean(p.abstract, 3000),
      doi: doiOf(p.externalIds?.DOI), arxiv: p.externalIds?.ArXiv || null, link: p.url, pdf: p.openAccessPdf?.url || null, venue: clean(p.venue, 120),
    }));
  },
  async dblp(q, n, from, fetcher) {
    // dblp's address for programs since 2026-12-16 (its web pages turn programs away): two requests a second once the app names itself.
    const url = new URL('https://api.dblp.org/v1/search/publ/api');
    url.search = new URLSearchParams({ q, format: 'json', h: String(n), app: 'super-agent_2' }).toString();
    const res = await surveySources.throttledFetch(url.href, { headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent' } }, { fetcher });
    const hits = (await res.json()).result?.hits?.hit || [];
    return hits.map(h => h.info || {}).filter(i => Number(i.year) >= from).map(i => {
      const ee = [].concat(i.ee || []).map(String);
      const authors = [].concat(i.authors?.author || []).map(a => (typeof a === 'string' ? a : a.text)).filter(Boolean);
      const arxiv = ee.map(arxivId).find(Boolean) || null;
      return { title: clean(String(i.title || '').replace(/\.$/, ''), 300), year: Number(i.year), cites: 0, authors: clean(authors.slice(0, 6).join('、'), 200),
        abstract: '', doi: doiOf(i.doi || ee.join(' ')), arxiv, link: ee[0] || i.url, pdf: arxiv ? 'https://arxiv.org/pdf/' + arxiv : null, venue: clean(i.venue, 120) };
    });
  },
  async arxiv(q, n, from, fetcher, _signal, reportTotal) {
    const url = new URL('https://export.arxiv.org/api/query');
    url.search = new URLSearchParams({ search_query: 'all:' + q, start: '0', max_results: String(n), sortBy: 'relevance' }).toString();
    const res = await fetcher(url.href, { signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) throw new Error('arXiv 暂时不可用');
    const atom = (await res.text()).slice(0, 2 * 1024 * 1024);
    reportTotal?.(atom.match(/<(?:opensearch:)?totalResults>(\d+)<\//i)?.[1]);
    return [...atom.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].map(([, e]) => {
      const id = e.match(/<id>https?:\/\/arxiv\.org\/abs\/([\w./-]+?)(?:v\d+)?<\/id>/i)?.[1];
      const year = Number(e.match(/<published>(\d{4})/)?.[1]);
      if (!id || year < from) return null;
      return { title: clean(e.match(/<title>([\s\S]*?)<\/title>/i)?.[1], 300), year, cites: 0, arxiv: id,
        authors: clean([...e.matchAll(/<name>([^<]+)<\/name>/gi)].slice(0, 6).map(m => m[1]).join('、'), 200),
        abstract: clean(e.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1], 3000), doi: doiOf(e.match(/<arxiv:doi[^>]*>([^<]+)/i)?.[1]),
        link: 'https://arxiv.org/abs/' + id, pdf: 'https://arxiv.org/pdf/' + id, venue: 'arXiv' };
    }).filter(Boolean);
  },
  async europepmc(q, n, from, fetcher) {
    const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
    url.search = new URLSearchParams({ query: '(' + q + ') AND PUB_YEAR:[' + from + ' TO 3000]', format: 'json', pageSize: String(n), resultType: 'core' }).toString();
    return ((await getJson(fetcher, url.href)).resultList?.result || []).map(p => ({
      title: clean(p.title, 300), year: Number(p.pubYear), cites: p.citedByCount || 0, authors: clean(p.authorString, 200),
      abstract: clean(String(p.abstractText || '').replace(/<[^>]+>/g, ' '), 3000), doi: doiOf(p.doi),
      link: p.pmcid ? 'https://europepmc.org/articles/' + p.pmcid : p.doi ? 'https://doi.org/' + p.doi : 'https://europepmc.org/article/' + p.source + '/' + p.id,
      pdf: null, venue: clean(p.journalTitle, 120),
    }));
  },
};
const strip = v => String(Array.isArray(v) ? v[0] || '' : v || '').replace(/<[^>]+>/g, ' ');
Object.assign(INDEXES, {
  // PubMed (NCBI E-utilities): ids first, then their summaries. Abstracts are not in the summary; a PMC copy is free full text.
  async pubmed(q, n, from, fetcher, _signal, reportTotal) {
    const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
    const find = new URL(base + 'esearch.fcgi');
    find.search = new URLSearchParams({ db: 'pubmed', term: q, retmode: 'json', retmax: String(n), datetype: 'pdat', mindate: String(from), maxdate: '3000', sort: 'relevance' }).toString();
    if (!from) for (const param of ['datetype', 'mindate', 'maxdate']) find.searchParams.delete(param);
    const search = (await getJson(fetcher, find.href)).esearchresult;
    reportTotal?.(search?.count);
    const ids = (search?.idlist || []).slice(0, n);
    if (!ids.length) return [];
    const sum = new URL(base + 'esummary.fcgi');
    sum.search = new URLSearchParams({ db: 'pubmed', id: ids.join(','), retmode: 'json' }).toString();
    const result = (await getJson(fetcher, sum.href)).result || {};
    return ids.map(id => result[id]).filter(Boolean).map(r => {
      const idOf = type => (r.articleids || []).find(a => a.idtype === type)?.value;
      const pmc = idOf('pmc');
      return { title: clean(r.title, 300), year: Number(String(r.pubdate || '').slice(0, 4)) || null, cites: 0,
        authors: clean((r.authors || []).slice(0, 6).map(a => a.name).join('、'), 200), abstract: '', doi: doiOf(idOf('doi')),
        retracted:Array.isArray(r.pubtype) ? r.pubtype.some(t=>/^retracted publication$/i.test(t)) : null,
        link: 'https://pubmed.ncbi.nlm.nih.gov/' + r.uid + '/', pdf: pmc ? 'https://www.ebi.ac.uk/europepmc/webservices/rest/' + pmc + '/fullTextXML' : null,
        venue: clean(r.fulljournalname || r.source, 120) };
    });
  },
  // DOAJ: open-access journals only, so every hit has free full text somewhere.
  async doaj(q, n, from, fetcher, _signal, reportTotal) {
    const url = 'https://doaj.org/api/search/articles/' + encodeURIComponent(q + (from ? ' AND bibjson.year:>=' + from : '')) + '?pageSize=' + n;
    const search = await getJson(fetcher, url);
    reportTotal?.(search.total);
    return (search.results || []).map(r => r.bibjson || {}).map(b => {
      const full = (b.link || []).find(l => l.type === 'fulltext')?.url;
      return { title: clean(b.title, 300), year: Number(b.year) || null, cites: 0, authors: clean((b.author || []).slice(0, 6).map(a => a.name).join('、'), 200),
        abstract: clean(b.abstract, 3000), doi: doiOf((b.identifier || []).find(i => String(i.type).toLowerCase() === 'doi')?.id),
        link: full || '', pdf: /\.pdf($|\?)/i.test(full || '') ? full : null, venue: clean(b.journal?.title, 120) };
    });
  },
  // OpenReview: ICLR, NeurIPS, ICML ... submissions with their reviews; every paper there has its PDF.
  async openreview(q, n, from, fetcher) {
    const url = new URL('https://api2.openreview.net/notes/search');
    url.search = new URLSearchParams({ term: q, limit: String(n), type: 'terms', content: 'all', source: 'forum' }).toString();
    const value = v => (v && typeof v === 'object' && 'value' in v ? v.value : v);
    return ((await getJson(fetcher, url.href)).notes || []).map(note => {
      const c = note.content || {};
      const year = new Date(note.pdate || note.cdate || note.tcdate || 0).getFullYear();
      return { title: clean(value(c.title), 300), year: year > 1990 ? year : null, cites: 0, authors: clean([].concat(value(c.authors) || []).slice(0, 6).join('、'), 200),
        abstract: clean(value(c.abstract), 3000), doi: null, link: 'https://openreview.net/forum?id=' + (note.forum || note.id),
        pdf: value(c.pdf) ? 'https://openreview.net/pdf?id=' + (note.forum || note.id) : null, venue: clean(value(c.venue) || 'OpenReview', 120) };
    }).filter(p => !p.year || p.year >= from);
  },
  // Hugging Face papers: arXiv papers people in machine learning are reading. Its search is what huggingface.co/papers itself
  // calls, not a documented API (2026-11-30): when it changes it is only noted as down, like any index.
  async huggingface(q, n, from, fetcher) {
    const url = 'https://huggingface.co/api/papers/search?q=' + encodeURIComponent(q);
    const list = await getJson(fetcher, url);
    return (Array.isArray(list) ? list : []).slice(0, n).map(item => item.paper || item).map(p => {
      const year = new Date(p.publishedAt || 0).getFullYear();
      return { title: clean(p.title, 300), year: year > 1990 ? year : null, cites: 0, authors: clean((p.authors || []).slice(0, 6).map(a => a.name).join('、'), 200),
        abstract: clean(p.summary, 3000), arxiv: p.id || null, doi: null, link: p.id ? 'https://arxiv.org/abs/' + p.id : '', pdf: p.id ? 'https://arxiv.org/pdf/' + p.id : null,
        venue: 'Hugging Face Papers' };
    }).filter(p => p.title && (!p.year || p.year >= from));
  },
  // HAL: the French open archive (many European engineering and robotics papers, with their PDFs).
  async hal(q, n, from, fetcher) {
    const url = new URL('https://api.archives-ouvertes.fr/search/');
    url.search = new URLSearchParams({ q, wt: 'json', rows: String(n), fq: 'producedDateY_i:[' + from + ' TO *]',
      fl: 'title_s,authFullName_s,producedDateY_i,uri_s,fileMain_s,doiId_s,abstract_s,journalTitle_s,conferenceTitle_s' }).toString();
    return ((await getJson(fetcher, url.href)).response?.docs || []).map(d => ({
      title: clean(strip(d.title_s), 300), year: d.producedDateY_i || null, cites: 0, authors: clean((d.authFullName_s || []).slice(0, 6).join('、'), 200),
      abstract: clean(strip(d.abstract_s), 3000), doi: doiOf(d.doiId_s), link: d.uri_s || '', pdf: d.fileMain_s || null,
      venue: clean(d.journalTitle_s || d.conferenceTitle_s || 'HAL', 120) }));
  },
  // Zenodo: papers, reports and preprints deposited with their files.
  async zenodo(q, n, from, fetcher) {
    const url = new URL('https://zenodo.org/api/records');
    url.search = new URLSearchParams({ q: q + ' AND publication_date:[' + from + '-01-01 TO *]', size: String(Math.min(n, 25)), type: 'publication', sort: 'bestmatch' }).toString();
    return ((await getJson(fetcher, url.href)).hits?.hits || []).map(h => {
      const m = h.metadata || {};
      const pdf = (h.files || []).find(f => /\.pdf$/i.test(f.key || ''));
      return { title: clean(m.title, 300), year: Number(String(m.publication_date || '').slice(0, 4)) || null, cites: 0,
        authors: clean((m.creators || []).slice(0, 6).map(a => a.name).join('、'), 200), abstract: clean(strip(m.description), 3000),
        doi: doiOf(m.doi || h.doi), link: h.links?.self_html || h.links?.html || '', pdf: pdf?.links?.self || null, venue: 'Zenodo' };
    });
  },
  // Crossref & bioRxiv/medRxiv: broad DOI coverage (journals/proceedings/books/retractions) & life-science preprints.
  crossref(q, n, from, fetcher) { return surveySources.CONNECTORS.crossref(q, n, from, fetcher); },
  biorxiv(q, n, from, fetcher) { return surveySources.CONNECTORS.biorxiv(q, n, from, fetcher); },
});
// The ones that need the person's own key (settings → 论文库): skipped without one. The key goes only to that library.
const KEYED = {
  core(key) {
    return async (q, n, from, fetcher) => {
      const url = new URL('https://api.core.ac.uk/v3/search/works');
      url.search = new URLSearchParams({ q: '(' + q + ') AND yearPublished>=' + from, limit: String(n) }).toString();
      const res = await fetcher(url.href, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(TIMEOUT) });
      if (!res.ok) throw new Error('CORE 暂时不可用（' + res.status + '）');
      return ((await res.json()).results || []).map(w => ({
        title: clean(w.title, 300), year: w.yearPublished || null, cites: w.citationCount || 0, authors: clean((w.authors || []).slice(0, 6).map(a => a.name).join('、'), 200),
        abstract: clean(w.abstract, 3000), doi: doiOf(w.doi), link: (w.links || []).find(l => l.type === 'display')?.url || (w.id ? 'https://core.ac.uk/works/' + w.id : ''),
        pdf: w.downloadUrl || null, venue: clean(w.publisher || 'CORE', 120) }));
    };
  },
  ieee(key) {
    return async (q, n, from, fetcher) => {
      const url = new URL('https://ieeexploreapi.ieee.org/api/v1/search/articles');
      url.search = new URLSearchParams({ querytext: q, max_records: String(Math.min(n, 200)), start_year: String(from), sort_field: 'article_title', apikey: key }).toString();
      url.searchParams.delete('sort_field');
      return ((await getJson(fetcher, url.href)).articles || []).map(a => ({
        title: clean(a.title, 300), year: Number(a.publication_year) || null, cites: a.citing_paper_count || 0,
        authors: clean((a.authors?.authors || []).slice(0, 6).map(x => x.full_name).join('、'), 200), abstract: clean(a.abstract, 3000), doi: doiOf(a.doi),
        link: a.html_url || (a.doi ? 'https://doi.org/' + a.doi : ''), pdf: /open/i.test(a.accessType || a.access_type || '') ? a.pdf_url || null : null, venue: clean(a.publication_title, 120) }));
    };
  },
  springer(key) {
    return async (q, n, from, fetcher) => {
      const url = new URL('https://api.springernature.com/meta/v2/json');
      url.search = new URLSearchParams({ q: '(' + q + ') AND onlinedatefrom:' + from + '-01-01', p: String(Math.min(n, 50)), api_key: key }).toString();
      return ((await getJson(fetcher, url.href)).records || []).map(r => {
        const urls = [].concat(r.url || []);
        return { title: clean(r.title, 300), year: Number(String(r.publicationDate || r.onlineDate || '').slice(0, 4)) || null, cites: 0,
          authors: clean((r.creators || []).slice(0, 6).map(c => c.creator).join('、'), 200), abstract: clean(strip(typeof r.abstract === 'object' ? JSON.stringify(r.abstract) : r.abstract), 3000),
          doi: doiOf(r.doi), link: urls.find(u => u.format === 'html')?.value || (r.doi ? 'https://doi.org/' + r.doi : ''),
          pdf: String(r.openaccess) === 'true' ? urls.find(u => u.format === 'pdf')?.value || null : null, venue: clean(r.publicationName, 120) };
      });
    };
  },
};
const INDEX_NAMES = { openalex: 'OpenAlex', semanticscholar: 'Semantic Scholar', dblp: 'DBLP', arxiv: 'arXiv', europepmc: 'Europe PMC', pubmed: 'PubMed',
  doaj: 'DOAJ', openreview: 'OpenReview', huggingface: 'Hugging Face Papers', hal: 'HAL', zenodo: 'Zenodo', crossref: 'Crossref', biorxiv: 'bioRxiv/medRxiv',
  'wos-clarivate':'Web of Science', 'scopus-elsevier':'Scopus', core: 'CORE', ieee: 'IEEE Xplore', springer: 'Springer Nature', scholar: 'Google Scholar' };
// Where an AI looks when the library itself cannot be reached (find's `rescue`). Google Scholar is left out: it stops on its own rules.
const SITES = Object.freeze({ openalex: 'openalex.org', semanticscholar: 'semanticscholar.org', dblp: 'dblp.org', arxiv: 'arxiv.org', europepmc: 'europepmc.org',
  pubmed: 'pubmed.ncbi.nlm.nih.gov', doaj: 'doaj.org', openreview: 'openreview.net', huggingface: 'huggingface.co/papers', hal: 'hal.science', zenodo: 'zenodo.org',
  crossref: 'search.crossref.org', biorxiv: 'biorxiv.org', core: 'core.ac.uk', ieee: 'ieeexplore.ieee.org', springer: 'link.springer.com' });
const KEY_IDS = Object.freeze(['core', 'ieee', 'springer']);

// Every library this run can search: the free ones, the keyed ones the person gave a key for, and Google Scholar (through the
// 浏览器小窗) only when they turned it on. keyOf(id) -> key | null; scholar(q, n, from) or null.
function indexesFor({ keyOf = () => null, scholar = null, academic = null } = {}) {
  const out = { ...INDEXES };
  for (const id of KEY_IDS) { const key = keyOf(id); if (key) out[id] = KEYED[id](key); }
  if (academic) Object.assign(out, academic.indexes());
  if (scholar) out.scholar = (q, n, from) => scholar(q, n, from);
  return out;
}

// Google Scholar has no API: its result page is read in the 浏览器小窗 (main.js searchScholar). This runs inside that page.
function scholarPage() {
  const text = el => (el ? el.innerText.replace(/\s+/g, ' ').trim() : '');
  const body = document.body ? document.body.innerText.slice(0, 3000) : '';
  const pathName = typeof location !== 'undefined' && location.pathname ? location.pathname : '';
  const title = typeof document !== 'undefined' && document.title ? document.title : '';
  if (
    document.querySelector('#gs_captcha_ccl, form#captcha-form, #recaptcha, .g-recaptcha')
    || /\/sorry(?:\/|$)/i.test(pathName)
    || /^Sorry\b/i.test(title)
    || /unusual traffic|异常流量|not a robot|we're sorry|automated queries|can't process your request right now|请进行人机身份验证/i.test(body)
  ) {
    return { blocked: true, items: [] };
  }
  // Google's cookie consent page (some regions) comes before any result: not a block, but no results either.
  if (typeof location !== 'undefined' && /^consent\./i.test(location.hostname || '')) return { blocked: false, consent: true, items: [] };
  const items = Array.from(document.querySelectorAll('.gs_r.gs_or')).map(r => {
    const a = r.querySelector('.gs_rt a');
    const cited = Array.from(r.querySelectorAll('.gs_fl a')).map(x => x.innerText).find(t => /Cited by|被引用次数/.test(t)) || '';
    return { title: text(r.querySelector('.gs_rt')).replace(/^\[[^\]]+\]\s*/, ''), link: a ? a.href : '', meta: text(r.querySelector('.gs_a')),
      snippet: text(r.querySelector('.gs_rs')), pdf: (r.querySelector('.gs_or_ggsm a') || {}).href || '', cites: Number((cited.match(/\d+/) || [0])[0]) };
  });
  // a real results page with no match says so; a blank or half-loaded page has neither results nor that sentence
  const empty = !items.length && /did not match any articles|找不到和您的查询|没有找到符合/i.test(body);
  return { blocked: false, items, ...(empty ? { empty: true } : {}) };
}
function fromScholar(items, from) {
  return (items || []).map(i => {
    const year = Number((String(i.meta).match(/\b(19|20)\d{2}\b/) || [])[0]) || null;
    const ax = arxivId(i.link) || arxivId(i.pdf);
    return { title: clean(String(i.title || '').replace(/^\[[^\]]+\]\s*/, ''), 300), year, cites: Number(i.cites) || 0, authors: clean(String(i.meta).split(' - ')[0], 200), abstract: clean(i.snippet, 600),
      doi: doiOf(i.link), arxiv: ax, link: i.link || '', pdf: /^https:\/\//.test(i.pdf || '') ? i.pdf : ax ? 'https://arxiv.org/pdf/' + ax : null,
      venue: clean(String(i.meta).split(' - ')[1], 120) };
  }).filter(p => p.title && (!p.year || p.year >= from));
}

// The papers a report cites: arXiv and DOI links.
function fromReport(links) {
  const out = [];
  for (const link of links || []) {
    const ax = arxivId(link), doi = ax ? null : /doi\.org\//i.test(link) ? doiOf(link) : null;
    if (ax) out.push({ title: '', year: null, cites: 0, authors: '', abstract: '', arxiv: ax, link: 'https://arxiv.org/abs/' + ax, pdf: 'https://arxiv.org/pdf/' + ax, report: true });
    else if (doi) out.push({ title: '', year: null, cites: 0, authors: '', abstract: '', doi, link: 'https://doi.org/' + doi, pdf: null, report: true });
  }
  return out;
}

// Non-paper high-value sources cited by Deep Research (GitHub repos, Hugging Face, official docs, engineering blogs, benchmarks).
function webSourcesFromReport(links) {
  const out = [];
  const seen = new Set();
  for (const raw of links || []) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) continue;
    if (arxivId(raw) || /doi\.org\//i.test(raw)) continue;
    const key = raw.split('#')[0];
    if (seen.has(key)) continue;
    seen.add(key);
    let host = '';
    try { host = new URL(raw).host.toLowerCase(); } catch { continue; }
    if (/(^|\.)(google|gstatic|googleusercontent)\.com$/.test(host)) continue;
    const kind = /github\.com|gitlab\.com/i.test(host) ? 'code'
      : /huggingface\.co/i.test(host) ? 'model'
      : /docs\.|readthedocs|developer\.|w3\.org|ietf\.org|rfc-editor|mdn/i.test(host + raw) ? 'official_doc'
      : /patents\./i.test(host) ? 'patent'
      : 'community';
    const item = { kind, source: 'Deep Research 引用网页', title: clean(host + new URL(raw).pathname, 200), link: raw, venue: host, report: true };
    out.push({ ...item, evidence: surveySources.gradeEvidence(item) });
  }
  return out.slice(0, 30);
}

// Verifies external URLs cited by Deep Research to flag dead/404/hallucinated links.
async function verifyReportLinks(links, fetcher = fetch) {
  const unique = [...new Set((links || []).filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)))].slice(0, 20);
  const checked = [];
  await Promise.all(unique.map(async url => {
    try {
      let res = await fetcher(url, { method: 'HEAD', headers: { 'User-Agent': 'Super-Agent/1.0' }, signal: AbortSignal.timeout(5000) });
      if (res.status === 405 || res.status === 403) {
        res = await fetcher(url, { method: 'GET', headers: { 'User-Agent': 'Super-Agent/1.0' }, signal: AbortSignal.timeout(5000) });
      }
      checked.push({ url, ok: res.ok || res.status < 400, status: res.status });
    } catch {
      checked.push({ url, ok: false, status: null });
    }
  }));
  return {
    checked,
    live: checked.filter(c => c.ok).map(c => c.url),
    dead: checked.filter(c => !c.ok).map(c => c.url),
  };
}

// One list: the same paper found in several places is one entry that remembers every place.
function merge(groups) {
  const all = [], byKey = new Map();
  const keysOf = p => [p.doi && 'doi:' + p.doi, p.arxiv && 'arxiv:' + String(p.arxiv).toLowerCase(), titleKey(p.title).length > 12 && 't:' + titleKey(p.title)].filter(Boolean);
  for (const { from, items } of groups) {
    items.forEach((p, rank) => {
      const keys = keysOf(p);
      let hit = keys.map(k => byKey.get(k)).find(Boolean);
      if (!hit) { hit = { ...p, found: [], rank: rank, report: Boolean(p.report), foundational: Boolean(p.foundational), retracted: Boolean(p.retracted) }; all.push(hit); }
      else {
        for (const f of ['title', 'authors', 'abstract', 'doi', 'arxiv', 'pdf', 'venue', 'year']) if (!hit[f] && p[f]) hit[f] = p[f];
        hit.cites = Math.max(hit.cites || 0, p.cites || 0);
        hit.rank = Math.min(hit.rank, rank);
        hit.report = hit.report || Boolean(p.report);
        hit.foundational = hit.foundational || Boolean(p.foundational);
        hit.retracted = hit.retracted || Boolean(p.retracted);
      }
      if (from && !hit.found.includes(from)) hit.found.push(from);
      for (const k of keysOf(hit)) byKey.set(k, hit);
    });
  }
  return all;
}

function rank(papers, nowYear) {
  const score = p => (p.retracted ? -200 : 0)
    + (p.report ? 100 : 0)
    + (surveySources.TOP_VENUES.test(String(p.venue || '')) ? 12 : 0)
    + (p.foundational ? 10 : 0)
    + 8 * p.found.length - p.rank
    + 3 * Math.max(0, (p.year || nowYear - YEARS) - (nowYear - YEARS))
    + 2 * Math.log10((p.cites || 0) + 1);
  return [...papers].sort((a, b) => score(b) - score(a));
}

// A coarse relevance screen before any AI reads a paper (2026-12-11, a real run: a Chinese query brought back essays on philosophy
// and a Tibetan chronicle, each read with an AI call). A paper whose title and abstract share no word of any query (Latin words of
// three letters or more, Chinese two-character pieces) goes after all the others, so it is read only when the batch has room.
// Reports, seeds and foundational papers are never moved; nothing is dropped.
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'using', 'based', 'study', 'analysis', 'review', 'dataset', 'data', 'model', 'models', 'method', 'methods', 'approach', 'comparison', 'via', 'new', 'its', 'are', 'how']);
function termsOf(text) {
  const t = String(text || '').toLowerCase();
  const latin = (t.match(/[a-z][a-z0-9-]{2,}/g) || []).filter(w => !STOP.has(w));
  const cjk = (t.match(/[\u4e00-\u9fff]{2,}/g) || []).flatMap(run => Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)));
  return new Set([...latin, ...cjk]);
}
function relevantFirst(papers, queries) {
  const wanted = termsOf((queries || []).join(' '));
  if (!wanted.size) return papers;
  const hits = p => { const own = termsOf([p.title, p.abstract].join(' ')); return [...wanted].some(w => own.has(w)); };
  const keep = p => p.report || p.seed || p.foundational || hits(p);
  return [...papers.filter(keep), ...papers.filter(p => !keep(p))];
}

// Search the caller's selected indexes with its queries and year range. Defaults retain the existing recent-paper lookup.
// A down index is noted with structured diagnostics, not fatal; all of them down is.
const LATE = Object.freeze({ kind: 'late', label: '太久没有返回，没再等', retryable: true });
async function find({ queries, reportLinks = [], seedPapers = [], extraGroups = [], exclude = [], limit = 30, fetcher = fetch, now = new Date(), since = now.getFullYear() - YEARS, indexes = INDEXES, snowball = false, cache = null, signal, allowUnavailable = false, onSearch, onBatch, early = null, rescue = null }) {
  const nowYear = now.getFullYear(), from = since;
  // Each query asks for at least the whole batch: close variants ("X" and "X review", the fallback plan's pair) mostly
  // return the same papers, so splitting the batch between them left it short (12 asked, 10 read).
  const per = Math.min(50, Math.max(10, limit, Math.ceil(limit * 1.5 / Math.max(1, queries.length))));
  const groups = [
    { from: 'Gemini 报告', items: fromReport(reportLinks) },
    ...(Array.isArray(seedPapers) && seedPapers.length ? [{ from: '个人文献库', items: seedPapers.map(p => ({ ...p, foundational: true, seed: true })) }] : []),
  ];
  // Every library is asked at the same time, its own queries one after another. One that cannot be reached, refuses or limits
  // the rate is asked once: each further query would only wait for the same answer (2026-12-23: 15 seconds a query).
  const ids = Object.keys(indexes);
  const answers = ids.map(() => ({ items: [], answered: false, failure: null, done: false }));
  let closed = false;   // the caller stopped waiting: a library still under way is noted as late
  const ask = async (id, state) => {
    for (const q of queries) {
      if (closed) return;
      signal?.throwIfAborted();
      const cacheKey = 'paper:v2:' + id + ':' + from + ':' + per + ':' + String(q).toLowerCase();
      const cached = cache?.get(cacheKey);
      const record=(status, res, detail=res?.searchDetail) => onSearch?.({date:new Date().toISOString(),database:id,query:q,since:from,limit:per,
        retrieved:res?.length ?? null,totalHits:detail?.totalHits ?? null,requests:detail?.requests || [],status});
      if (cached) {
        const rows = Array.isArray(cached) ? cached : cached.rows;
        if (Array.isArray(rows)) { state.answered = true; state.items.push(...rows); record('cache', rows, cached.searchDetail); continue; }
      }
      try {
        const res = await indexes[id](q, per, from, fetcher,signal);
        if (cache && res.length) cache.set(cacheKey, res.searchDetail ? {rows:res, searchDetail:res.searchDetail} : res);
        if (closed) return;
        record('searched',res);
        state.answered = true;
        state.items.push(...res);
      } catch (error) {
        if (closed) return;
        record(signal?.aborted ? 'cancelled' : 'failed',null);
        signal?.throwIfAborted();
        const diagnosis = error?.diagnosis || surveySources.classifyFetchError(error);
        state.failure ||= diagnosis;
        if (error?.stopIndex || diagnosis.kind !== 'other') break;
      }
    }
  };
  // Papers other searches found (ai-web-search.js: the AI programs' own web search), possibly still on their way: merged like an index.
  // rescue(sites): asked once, when the libraries are done (or early.ms has passed), with the ones that could not be reached.
  let extra = null, stood = null;
  const libraries = Promise.all(ids.map((id, i) => ask(id, answers[i]).then(() => { answers[i].done = true; })));
  const others = Promise.resolve(extraGroups).then(v => { extra = v || []; }, () => { extra = []; });
  const standIn = (async () => {
    if (!rescue) return;
    let timer;
    await Promise.race([libraries, new Promise(r => { if (early) timer = setTimeout(r, early.ms + 2000); })]).finally(() => clearTimeout(timer));
    const sites = ids.flatMap((id, i) => (answers[i].failure && !answers[i].items.length && SITES[id] ? [{ id, name: INDEX_NAMES[id], site: SITES[id] }] : []));
    if (!sites.length) return;
    const found = await Promise.resolve(rescue(sites)).catch(() => null);
    const items = (found || []).flatMap(g => g.items || []);
    stood = { ids: sites.map(s => s.id), count: items.length, groups: found || [] };
  })();
  const everything = Promise.all([libraries, others, standIn]);
  libraries.catch(() => {}); standIn.catch(() => {}); everything.catch(() => {});   // awaited below; a stop meanwhile must not leave them unhandled

  const { sourceKey } = require('./research-evidence');
  const build = async ({ exclude, limit, last }) => {
    const all = [...groups, ...ids.map((id, i) => ({ from: INDEX_NAMES[id] || id, items: answers[i].items.filter(p => p.title) }))];
    for (const g of [...(Array.isArray(extra) ? extra : []), ...(stood?.groups || [])]) if (g?.items?.length) all.push({ from: g.from, items: g.items.filter(p => p.title || p.arxiv || p.doi) });
    const inYears = p => p.report || p.foundational || p.seed || !p.year || p.year >= from || (p.cites || 0) >= CLASSIC_MIN_CITES;
    let unique = merge(all), merged = unique.filter(inYears);
    if (last && snowball && merged.length) {
      const seeds = rank(merged, nowYear).slice(0, 3);
      const snow = await surveySources.snowballCitations(seeds, fetcher, {onSearch, signal}).catch(() => { signal?.throwIfAborted(); return []; });
      if (snow.length) {
        all.push({ from: '引文追踪', items: snow });
        unique = merge(all);
        merged = unique.filter(inYears);
      }
    }
    const seen = new Set(exclude.map(sourceKey));
    const fresh = relevantFirst(rank(merged, nowYear), queries).filter(p => !seen.has(sourceKey(summary(p).link || p.title)));
    const papers = fresh.slice(0, limit);
    const retrieved = all.reduce((n, group) => n + group.items.length, 0);
    onBatch?.({date: new Date().toISOString(), retrieved, duplicates: retrieved - unique.length, unique: unique.length,
      afterYearFilter: merged.length, previouslyRead: merged.length - fresh.length,
      beyondBatchLimit: fresh.length - papers.length, selectedForScreening: papers.length});
    const failed = ids.flatMap((id, i) => {
      const why = answers[i].failure || (last && !answers[i].done ? LATE : null);
      if (!why) return [];
      const helped = stood?.count && stood.ids.includes(id) ? { label: why.label + '，已请 AI 去网站上搜', stoodIn: true } : {};
      return [{ id, name: INDEX_NAMES[id] || id, ...why, ...helped }];
    });
    return { papers, found: merged.length, down: failed.map(d => d.name), downDetails: failed, webSources: webSourcesFromReport(reportLinks) };
  };

  // early: hand over what has arrived once every library has answered, or after early.ms; the rest follows through rest().
  if (early) {
    let timer;
    let finished = false;
    everything.then(() => { finished = true; }, () => {});
    await Promise.race([libraries, new Promise(r => { timer = setTimeout(r, early.ms); })]).finally(() => clearTimeout(timer));
    await new Promise(setImmediate);   // nothing else outstanding: `finished` is set by now
    signal?.throwIfAborted();
    if (!finished && answers.some(a => a.items.length)) {
      return { ...await build({ exclude, limit: early.limit, last: false }),
        // cutoff: an AbortSignal after which no library is waited for (extraGroups ends on its own: the AI search has the same cutoff).
        rest: async ({ exclude: read = [], limit: more = limit, cutoff = null } = {}) => {
          let stop;
          const over = new Promise(r => { if (!cutoff) return; stop = () => r(); if (cutoff.aborted) stop(); else cutoff.addEventListener('abort', stop, { once: true }); });
          try { await Promise.race([libraries, over]); await others; await Promise.race([standIn, over]); } finally { if (stop) cutoff.removeEventListener('abort', stop); }
          closed = true;
          signal?.throwIfAborted();
          return build({ exclude: [...exclude, ...read], limit: more, last: true });
        } };
    }
  }
  await everything;
  signal?.throwIfAborted();
  const answered = answers.some(a => a.answered) || (Array.isArray(extra) && extra.some(g => g?.items?.length));
  if (!allowUnavailable && !answered && !groups[0].items.length && !seedPapers.length) throw new Error('论文检索都连不上，请检查网络后重试');
  return build({ exclude, limit, last: true });
}

// What can be read of one paper: arXiv HTML (intact tables/sections) first when available, else free full text PDF, else abstract.
async function readOne(p, read) {
  const urls = [
    p.arxiv && 'https://arxiv.org/html/' + p.arxiv,
    p.pdf,
    p.arxiv && 'https://arxiv.org/pdf/' + p.arxiv,
  ].filter(Boolean);
  let unread = null;   // why the original was not read (public-document.js UNREAD); what the PDF itself said comes before an address that did not open
  for (const url of [...new Set(urls)]) {
    try {
      const doc = await read(url);
      const raw = typeof doc === 'string' ? doc : doc?.text;
      const text = clean(surveySources.sanitizeUntrustedText(raw, TEXT_PER_PAPER).text, TEXT_PER_PAPER);
      if (text.length > 1500) return { text, depth: '全文' };
      if (doc?.extension === 'pdf' && !text) unread = 'scan';
      else unread ??= 'net';
    } catch (err) {
      if (err?.unread) unread = err.unread;
      else unread ??= 'net';
    }
  }
  const extra = unread ? { unread } : {};
  if (p.abstract) return { text: surveySources.sanitizeUntrustedText(p.abstract, 3000).text, depth: '摘要', ...extra };
  return { text: '', depth: '未读到', ...extra };
}

function notePrompt(goal, batch) {
  return ['下面是几篇论文的内容（含开头、实验/消融与局限/结论节选，或摘要）。请准确提取要点，不编造原文没有的数字或实验条件。',
    '调研目标：' + goal,
    '对每篇返回 JSON 数组的一项 {n,title,year,method,data,result,limits,relevance,compute,assumptions}：',
    '- data、result（实验设置与带数字的主要结果）：用原文中连续的一小句（保留原语言、数字和单位），原文没写就写「未知」；',
    '- method、limits、compute、assumptions（方法、局限/失效边界、算力/硬件、前提假设）：优先摘录原文短句，也可做忠于原文的简明概括（不要引入原文没有的数值）；原文没写就写「未知」；',
    '- relevance（和当前调研目标的关系）：用一句简洁的话说明对本目标的参考价值或差异，不要编造数值。',
    '用 <<<PAPERS_JSON 和 PAPERS_JSON>>> 两行包住数组。', '',
    ...batch.map(b => '【第 ' + b.n + ' 篇】' + (b.p.title || b.p.link) + '（' + (b.p.year || '年份未知') + '，读的是' + b.read.depth + '）\n' + b.read.text)].join('\n');
}

// Reads and notes the papers, a few per AI run. ai(prompt) -> text. onRead(done, total) as it goes.
async function study({ goal, papers, read, ai, onRead = () => {}, onSource = () => {}, signal = null }) {
  const { fold } = require('./paper-sources');
  // Whole numbers only: "8" is not backed by "2018" or "0.85" in the original.
  const numbersIn = (text) => String(text || '').match(/(?<![\d.])\d+(?:\.\d+)?(?![\d.]*\d)/g) || [];
  const hasNewNumber = (text, allowed) => {
    const known = new Set(numbersIn(allowed));
    const spelled = String(text || '').match(/[零〇一二两三四五六七八九十百千万亿]+\s*(?:块|张|卡|台|小时|天|倍|个百分点|[％%])|百分之[零〇一二两三四五六七八九十百千万亿点]+/g) || [];
    return numbersIn(text).some(n => !known.has(n)) || spelled.some(w => !String(allowed || '').includes(w));
  };
  const notes = new Array(papers.length);
  let readCount = 0;
  const items = papers.map((p, i) => ({ p, i }));
  const batches = [];
  for (let i = 0; i < items.length; i += BATCH) batches.push(items.slice(i, i + BATCH));
  let next = 0;
  async function worker() {
    while (next < batches.length) {
      signal?.throwIfAborted();
      const batch = batches[next++];
      const readable = [];
      const opened = await Promise.all(batch.map(it => readOne(it.p, read)));
      for (const [k, it] of batch.entries()) {
        const r = opened[k];
        onSource(it.p, r);
        if (r.text) readable.push({ ...it, n: readable.length + 1, read: r });
        else {
          const s = { ...summary(it.p), depth: '未读到', ...(r.unread ? { unread: r.unread } : {}) };
          notes[it.i] = { ...s, evidence: surveySources.gradeEvidence(s) };
        }
      }
      if (readable.length) {
        let parsed = [];
        try {
          const out = String(await ai(notePrompt(goal, readable)) || '');
          const m = out.match(/<<<PAPERS_JSON\s*([\s\S]+?)\s*PAPERS_JSON>>>/);
          parsed = m ? JSON.parse(m[1]) : [];
        } catch (error) { if (signal?.aborted) throw error; }
        for (const it of readable) {
          const v = (Array.isArray(parsed) ? parsed : []).find(x => Number(x?.n) === it.n) || {};
          const original = clean(it.read.text, TEXT_PER_PAPER);
          const foldedOriginal = fold(original).text;
          const fields = {};
          // Quantitative fields (data, result) must match the original text (modulo typesetting/PDF hyphens) so numbers can never be invented.
          for (const key of ['data', 'result']) {
            const quote = typeof v[key] === 'string' ? clean(v[key], 600) : '';
            const fq = fold(quote).text;
            fields[key] = fq.length >= 4 && foldedOriginal.includes(fq) ? quote : '未知';
          }
          // Descriptive fields allow either verbatim quotes or faithful summaries that introduce no numbers absent from the original.
          for (const key of ['method', 'limits', 'compute', 'assumptions']) {
            const val = typeof v[key] === 'string' ? clean(v[key], 600) : '';
            const fv = fold(val).text;
            if (fv.length >= 4 && foldedOriginal.includes(fv)) fields[key] = val;
            else if (val.length >= 4 && !hasNewNumber(val, original)) fields[key] = val;
            else fields[key] = '未知';
          }
          // Relevance connects the paper to the user's goal, so it cannot be a verbatim quote of the paper; only guard against unbacked numbers.
          const rel = typeof v.relevance === 'string' ? clean(v.relevance, 300) : '';
          fields.relevance = rel.length >= 4 && !hasNewNumber(rel, original + ' ' + goal) ? rel : '未知';
          const at = fields.result === '未知' ? 0 : Math.max(0, original.indexOf(fields.result));
          const excerpt = original.slice(Math.max(0, at - 120), at + Math.max(360, fields.result.length + 120));
          const entry = { ...summary(it.p), depth: it.read.depth, ...fields, excerpt, ...(it.read.unread ? { unread: it.read.unread } : {}) };
          notes[it.i] = { ...entry, evidence: surveySources.gradeEvidence(entry) };
        }
      }
      readCount += readable.length;
      onRead(readCount, papers.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker));
  return notes;
}
function studyInPasses(args) {
  return require('./research-reading').readInPasses({ ...args, study, summary });
}
function summary(p) {
  return { title: clean(p.title, 300), authors: p.authors || '', year: p.year || null, venue: p.venue || '', cites: p.cites || 0,
    retracted: Boolean(p.retracted), foundational: Boolean(p.foundational),
    link: p.doi ? 'https://doi.org/' + p.doi : p.link || (p.arxiv ? 'https://arxiv.org/abs/' + p.arxiv : ''), found: p.found || [], report: Boolean(p.report) };
}

// The notes as a Markdown table (the reading room) and as compact lines (for the AI that judges).
function table(notes) {
  const cell = v => String(v == null || v === '' ? '未知' : v).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  return ['| # | 标题 | 年份 | 证据级 | 出处 | 读了 | 方法 | 结果 | 局限 | 和目标的关系 | 链接 |', '|---|---|---|---|---|---|---|---|---|---|---|',
    ...notes.map((n, i) => '| ' + [i + 1, n.title, n.year, (n.evidence || surveySources.gradeEvidence(n)).tier, n.venue || n.found.join('、'), n.depth, n.method, n.result, n.limits, n.relevance, n.link].map(cell).join(' | ') + ' |')].join('\n');
}
function lines(notes) {
  return notes.map((n, i) => '[' + (i + 1) + '] (' + (n.evidence || surveySources.gradeEvidence(n)).tier + ') ' + n.title + '（' + (n.year || '?') + '，' + (n.venue || n.found.join('/')) + '，读了' + n.depth + (n.retracted ? '，⚠已撤稿' : '') + '）' + n.link
    + require('./research-reading').readingText(n)
    + (n.depth === '未读到' ? '' : '\n  方法：' + n.method + '\n  数据：' + n.data + '\n  结果：' + n.result + '\n  局限：' + n.limits
      + (n.compute && n.compute !== '未知' ? '\n  算力/硬件：' + n.compute : '')
      + (n.assumptions && n.assumptions !== '未知' ? '\n  前提假设：' + n.assumptions : '')
      + (n.excerpt ? '\n  可核对原文：' + n.excerpt : '')
      + (n.checked?.length ? '\n  补查全文：' + n.checked.join(' … ') : '')
      + '\n  关系：' + n.relevance)).join('\n');
}

// ---- the research lead's verdict and the critic's check -------------------------------------------------------------------
const VERDICTS = Object.freeze({ worth: '值得做', pivot: '换个角度再做', drop: '不值得做' });
function verdictPrompt(goal, notes, report = '', extra = {}) {
  const platformBlock = extra.platformResult ? surveySources.formatPlatformFindings(extra.platformResult, { paperCount: notes.filter(n => !n.retracted && n.depth !== '未读到').length }).slice(0, 8000) : '';
  const topic = extra.platformResult?.topic;
  // A detector or recogniser to build: the person needs a way to make it, not only a literature verdict.
  const buildable = ['applied', 'engineering', 'hybrid'].includes(topic?.kind);
  const critiques = Array.isArray(extra.openReviewCritiques) && extra.openReviewCritiques.length
    ? 'OpenReview 真实审稿意见与缺点摘录：\n' + extra.openReviewCritiques.slice(0, 6).map(c => '- [' + (c.rating || '审稿') + '] ' + c.weaknesses + ' ' + c.link).join('\n')
    : '';
  const localEnv = extra.projectContext ? '用户本地项目与硬件约束（可行性必须满足）：\n' + String(extra.projectContext).slice(0, 2000) : '';
  return [require('./research-guidance').METHODS, '你是这个课题的研究负责人。开工前先摸清学术、开源实现与真实工程社区的现状，判断还值不值得做。',
    '调研目标：' + goal, '',
    ...(topic ? ['课题类型：' + (topic.label || topic.kind) + '。可参考的来源：' + (topic.needs || []).join('、') + '。论文只是其中一类，哪些来源真正相关由你判断，不因某一类没找到就否定课题。', ''] : []),
    ...(localEnv ? [localEnv, ''] : []),
    '下面是刚读过的相关论文摘录（已标出证据等级 L1–L4、读了全文还是摘要）：',
    '前序多路检索与阅读已将主要论文、开源项目与趋势整理在下方材料中；请优先直接基于这些材料完成判断，仅在发现关键信息缺口或存疑事实（如许可证、关键基准数值）时再少量定向核查，不必把方向全网重搜一遍。',
    lines(notes), '',
    ...(platformBlock ? [platformBlock, ''] : []),
    ...(critiques ? [critiques, ''] : []),
    ...(extra.trend?.length ? ['方向热度（OpenAlex 逐年发文数，只作参考，不代表重要或不重要）：', require('./topic-value').trendText(extra.trend), ''] : []),
    ...(report ? ['另有一份深度研究报告（只作参考，结论以可复核的一手论文和源码为准）：', String(report).slice(0, 12000), ''] : []),
    '请写：',
    '1. landscape：领域与工程现状，900 字以内。主流学术路线、活跃开源实现/模型/数据集、评测口径差异与最新进展（带数字和 [编号]）。',
    '2. done：这个目标里已经被别人做过、做好了或已有成熟开源轮子的部分（每条带 [编号] 或仓库名）。',
    '3. gaps：还空着、现有方案失效边界/反例、或结论相互矛盾的地方（每条带 [编号] 或说明判断依据）。',
    '实测量值必须在对应的原文出现，紧随 [编号]；请区分目标值与他人实测。4. verdict：worth（值得做，有明确空白或能明显做得更好）、pivot（原样做意义不大，但换个角度值得，写清楚换成什么）、drop（已经被做透了或做不成）。',
    '5. reason：一两句理由；suggestion：pivot 时写新的角度，其余可空。',
    ...(buildable ? ['6. route：怎么把它做出来，每条一句：可复用的代码或数据、需要验证的假设和下一步实验。只把实际找到的仓库/模型/数据集写成已有资源，并带 [编号] 或链接；没查到的说明后续由哪个 AI 补查或怎样实测，不把搜资料交给用户。'] : []),
    '没读到的论文和已撤稿文献不能当正向证据；如果存在 GPL/AGPL 等许可证或硬件算力瓶颈请明确指出。证据不够就直说，不要凑。',
    require('./research-method').SURVEY_PROMPT,
    require('./research-framing').FRAMING_PROMPT,
    require('./topic-value').VALUE_PROMPT,
    '用 <<<FIELD_JSON 和 FIELD_JSON>>> 两行包住 JSON {landscape,done:[],gaps:[],verdict,reason,suggestion' + (buildable ? ',route:[]' : '') + '}。'].join('\n');
}
function parseVerdict(text, { notes = [], items = [], queries = [] } = {}) {
  const m = String(text || '').match(/<<<FIELD_JSON\s*([\s\S]+?)\s*FIELD_JSON>>>/);
  if (!m) throw new Error('研究负责人没有交回领域现状，可从这一步重试');
  let v;
  try { v = JSON.parse(m[1]); } catch { throw new Error('研究负责人交回的判断不是完整的 JSON，可从这一步重试'); }
  if (!VERDICTS[v.verdict] || !clean(v.landscape) || !clean(v.reason)) throw new Error('领域现状不完整，可从这一步重试');
  const list = a => (Array.isArray(a) ? a : []).map(x => clean(x, 400)).filter(Boolean).slice(0, 12);
  return { landscape: clean(v.landscape, 4000), done: list(v.done), gaps: list(v.gaps), route: list(v.route).slice(0, 6), verdict: v.verdict, reason: clean(v.reason, 600), suggestion: clean(v.suggestion, 600),
    ...(v.value == null ? {} : (val => (val ? { value: val } : {}))(require('./topic-value').parseValue(v.value, notes, items))),
    ...(v.method == null ? {} : { method: require('./research-method').survey(v.method, notes, items) }),
    ...(v.framing == null ? {} : (f => (f ? { framing: f } : {}))(require('./research-framing').fromAI(v.framing, queries))) };
}
// Check reported experimental quantities against the cited original, including the unit. Goals and proposals
// have their own source (the person's question); a target is not a measured result.
// Conditions a measurement holds for. A source that names one only to deny it ("未验证真机") does not support it.
const SCOPES = [
  ['实机', /实机|真机|实物|实体机器人|真实机器人|real[- ](?:robot|world|hardware)|physical (?:robot|hardware)|on hardware|hardware experiment/i],
  ['仿真', /仿真|模拟环境|simulat/i],
  ['湿滑地面', /湿地|湿滑|湿润|积水|wet|slippery/i],
  ['干燥地面', /干燥|干地|dry (?:ground|floor|surface)/i],
  ['户外', /户外|室外|野外|outdoor/i],
  ['室内', /室内|indoor/i],
];
const NEGATED = /(?:未|没有|尚未|并未|无|不含|不包括|\bnot\b|\bnor\b|without|never|\bno\b)[^。；;,.，!?！？\n]{0,10}$/i;
const PENDING = /^[^。；;,.，!?！？\n]{0,12}?(?:待验证|待测|未验证|尚未验证|有待|还没测|to be (?:tested|verified)|untested|unverified)/i;
// Is the condition really stated (not denied, and in a claim not left "to be tested")?
function scopeIn(text, re, claim = false) {
  const g = new RegExp(re.source, 'gi');
  for (const m of String(text || '').matchAll(g)) {
    if (NEGATED.test(String(text).slice(Math.max(0, m.index - 14), m.index))) continue;
    if (claim && PENDING.test(String(text).slice(m.index + m[0].length))) continue;
    return true;
  }
  return false;
}
// Said about the goal, not as a result: what the person wants, or what nobody has reached yet.
const WISH = /用户|任务|要求|希望|想要|需要|要(?:缩短|降低|减少|提高|提升|压|达)|再(?:缩短|降低|减少|提高|提升)|差距|还差|距离?目标|离目标/;
const UNREACHED = /(?:没有|尚无|暂无|未有|未见|没见)[^，,]{0,6}(?:论文|研究(?!者|人员)|工作|文献|方法|报道|人)|无人|尚未|还没|未能|没能|未达/;
const OBSERVED = /实测|已测|测得|测量结果|结果表明|已经?(?:达到|做到|实现)|(?:做|达|降|缩短|压)到了|observed|measured|achieved/i;
const UNITS = new Map([
  ['m/s', /米\s*[／/]\s*秒|m\s*\/\s*s\b|met(?:er|re)s? per second\b/gi],
  ['cm/s', /厘米\s*[／/]\s*秒|cm\s*\/\s*s\b|centimet(?:er|re)s? per second\b/gi],
  ['m', /米(?!\s*[／/])|met(?:er|re)s?\b(?! per second)|m\b(?!\s*\/)/gi],
  ['cm', /厘米(?!\s*[／/])|centimet(?:er|re)s?\b(?! per second)|cm\b(?!\s*\/)/gi], ['mm', /毫米(?!\s*[／/])|millimet(?:er|re)s?\b|mm\b(?!\s*\/)/gi],
  ['s', /秒|seconds?\b|s\b/gi], ['%', /%|％|percent\b/gi],
  ['episode', /回合|episodes?\b/gi], ['trial', /次(?:试验|实验)|trials?\b/gi], ['step', /步|steps?\b/gi],
]);
function quantities(text) {
  const found = [];
  // The number must immediately precede its unit; never match the end of a different number or identifier.
  for (const [unit, words] of UNITS) {
    const re = new RegExp('(?<![\\w.+−-])([+−-]?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\s*(?:' + words.source + ')', 'gi');
    for (const match of String(text).matchAll(re)) found.push({ key: Number(match[1].replace('−','-')) + ' ' + unit, number: match[1], unit, text: match[0], index: match.index });
  }
  return found;
}
// Every figure that its source does not back, each with where it stands: field (and i in a list), the clause, the value, the papers and
// pages the clause cites. `checked` on a paper or page holds what measurement-fix.js later found in its full text.
function measurementIssues(judged, notes, goal, items = []) {
  const issues = [];
  const paperTexts = notes.map(n => !n.retracted && (n.excerpt || n.checked?.length) ? [n.excerpt, n.data, n.result, n.limits, n.method, ...(n.checked || [])].join('\n') : '');
  const paperValues = paperTexts.map(t => new Set(t ? quantities(t).map(v => v.key) : []));
  const pageText = i => [i.abstract, ...(i.checked || [])].filter(Boolean).join('\n');
  const target = new Set(quantities(goal).map(v => v.key));
  const said = [{ field: 'landscape', line: judged.landscape }, ...(judged.done || []).map((line, i) => ({ field: 'done', i, line })),
    ...(judged.gaps || []).map((line, i) => ({ field: 'gaps', i, line })), { field: 'reason', line: judged.reason }, { field: 'suggestion', line: judged.suggestion }];
  for (const { field, i: at, line } of said) {
    for (const piece of String(line || '').matchAll(/[^。；;!?！？\n]+/g)) {
      const clause = piece[0];
      const refs = [...clause.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1]) - 1);
      const named = items.filter(i => (i.link && clause.includes(i.link)) || (i.title && clause.includes(i.title)));
      const cited = refs.length || named.length;
      const web = (cited ? named : items).filter(i => !i.retracted && pageText(i));
      for (const value of quantities(clause)) {
        // A goal can supply a planned value or a task constraint, never a reported observation.
        const part = clause.slice(0, value.index).split(/[，,]/).at(-1) + clause.slice(value.index).split(/[，,]/)[0];
        const proposed = /目标|门槛|拟测|计划|建议|拟设|target|threshold|propos|aim to/i.test(part);
        const unreached = UNREACHED.test(part);
        const observed = !unreached && OBSERVED.test(part);
        if (!observed && proposed && (field === 'suggestion' || target.has(value.key))) continue;
        // The goal's own number, in a sentence that claims no result for it. Beside a citation it must also read as the wish.
        if (!observed && target.has(value.key) && (!cited || unreached || WISH.test(part))) continue;
        // Even an uncited measurement needs a matching non-retracted source with the right conditions.
        const holders = (cited ? refs : [...paperValues.keys()]).filter(i => paperValues[i]?.has(value.key))
          .map(i => paperTexts[i]).concat(web.map(pageText).filter(t => quantities(t).some(v => v.key === value.key)));
        const where = { field, ...(at === undefined ? {} : { i: at }), start: piece.index, clause, value, refs, named };
        if (holders.length) {
          const wider = SCOPES.filter(([, re]) => scopeIn(clause, re, true) && !holders.some(t => scopeIn(t, re))).map(([name]) => name);
          if (wider.length) issues.push({ ...where, wider, message: '调研判断把「' + value.text + '」写成了「' + wider.join('、') + '」条件下的实测，但出处只在别的条件下测得。请保留出处的原始条件，把「'
            + wider.join('、') + '」写成待验证' });
          continue;
        }
        issues.push({ ...where, message: '调研判断中的「' + value.text + '」在对应出处未找到可核对的实测值，请补充出处或修正结论' });
      }
    }
  }
  return issues;
}
function checkMeasurements(judged, notes, goal, items = []) {
  return measurementIssues(judged, notes, goal, items)[0]?.message || '';
}
function critiquePrompt(goal, notes, judged, extra = {}) {
  const extraCounter = extra.counterFindings ? '\n独立反证检索补充结果（请重点对照是否推翻主判断）：\n' + String(extra.counterFindings).slice(0, 4000) : '';
  return [require('./research-guidance').METHODS, '请独立核对研究负责人对这个方向的判断。逐条看引用的 [编号] 是否真的支持那句话，有没有断章取义、评测口径不可比、漏掉反例/开源替代品或更新的工作，「值不值得做」的结论是否站得住。',
    '调研目标：' + goal, '', '论文摘录：', lines(notes), surveySources.formatPlatformFindings(extra.platformResult).slice(0, 8000), extraCounter, '', '研究负责人的判断：', JSON.stringify(judged), '',
    '请优先基于上方已收集的论文摘录、平台线索和反证材料逐条核对主判断；需要进一步补查的缺口直接写进 missingQueries 交由软件定向补搜，不必自行把整个方向全网重搜一遍。',
    '只把会改变当前判断且仍值得查的缺口写进 missingQueries：agree 写 false 时软件会按它补查再请你核对，写 true 时不再补查，只作为待后续核实的问题留给用户；缺口足以动摇主判断就写 false。已查但未找到的结果允许标未知或交由实验验证，不要强迫补齐所有维度。',
    require('./topic-value').CRITIC_VALUE_PROMPT,
    '用 <<<CRITIQUE_JSON 和 CRITIQUE_JSON>>> 两行包住 JSON {agree:true或false,note:"具体意见，不同意时说清楚哪条有问题、漏了哪些流派或反例、你会怎么判断",missingQueries:["可选：建议补搜的检索词"],value:{novelty:{score,reason},significance:{score,reason},feasibility:{score,reason},scoop:{score,reason}}}。'].join('\n');
}
function parseCritique(text) {
  const m = String(text || '').match(/<<<CRITIQUE_JSON\s*([\s\S]+?)\s*CRITIQUE_JSON>>>/);
  try {
    const v = m ? JSON.parse(m[1]) : null;
    if (v && typeof v.agree === 'boolean' && clean(v.note)) {
      const missingQueries = Array.isArray(v.missingQueries) ? v.missingQueries.map(x => clean(x, 100)).filter(Boolean).slice(0, 4) : [];
      const value = require('./topic-value').criticValue(v.value);
      return { agree: v.agree, note: clean(v.note, 800), ...(missingQueries.length ? { missingQueries } : {}), ...(value ? { value } : {}) };
    }
  } catch { /* below */ }
  return { agree: null, note: '点评没有给出明确结论' };
}
function landscapeMarkdown(goal, j, critic, notes, { found = 0, down = [], downDetails = [], queries = [], platformResult = null, quality = null, deadLinks = [], aiSearch = [], inquiry = null, valueField = null } = {}) {
  const read = notes.filter(n => n.depth === '全文').length, abs = notes.filter(n => n.depth === '摘要').length;
  const { unreadCounts, unreadWords } = require('./public-document');
  const whyNot = unreadWords(unreadCounts(notes));
  const downText = downDetails.length
    ? downDetails.map(d => d.name + '（' + d.label + '）').join('、')
    : down.join('、');
  const qualityBlock = quality
    ? ['## 调研质量自检', '',
      '- 来源覆盖参考：**' + quality.score + ' / 100**（不代表结论正确，也不是开工门槛）；覆盖维度：' + (quality.kinds.join('、') || '无') + '；论文全文阅读率：' + quality.fullTextRatio + '%',
      '- 证据分级分布：L1=' + quality.tiers.L1 + '，L2=' + quality.tiers.L2 + '，L3=' + quality.tiers.L3 + '，L4=' + quality.tiers.L4,
      ...(quality.warnings.length ? quality.warnings.map(w => '- 提示：' + w) : ['- 来源统计未发现额外提示，结论仍以原文核对和独立点评为准。']),
      ...(deadLinks.length ? ['- ⚠ 深度研究报告中有 ' + deadLinks.length + ' 条链接不可达（已过滤）：' + deadLinks.slice(0, 5).join('、')] : []),
      '']
    : [];
  const platformMd = platformResult ? surveySources.formatPlatformFindings(platformResult, { paperCount: notes.filter(n => !n.retracted && n.depth !== '未读到').length }) : '';
  const route = Array.isArray(j.route) ? j.route : [];
  return ['# 领域现状：' + clean(goal, 80), '',
    '**结论：' + VERDICTS[j.verdict] + '**。' + j.reason + (j.suggestion ? '\n\n建议的新角度：' + j.suggestion : ''), '',
    ...(critic ? ['点评（' + critic.by + '）：' + (critic.agree === true ? '同意' : critic.agree === false ? '不同意' : '没有明确结论') + '。' + critic.note, ''] : []),
    ...(valueField ? [require('./topic-value').valueMarkdown(valueField)] : []),
    ...(j.method ? [require('./research-method').surveyText(j.method), ''] : []),
    ...(inquiry ? ['## 自主查证过程', '', ...inquiry.history.map((h, i) => (i + 1) + '. ' + h.plan.reason + '；新材料 ' + h.added + ' 条。来源：' + [...h.plan.indexes, ...h.plan.platforms, ...(h.plan.webQueries.length ? ['AI 联网搜索'] : [])].join('、')),
      ...(inquiry.reason ? ['收束原因：' + inquiry.reason] : []), '',
      ...(inquiry.open?.length ? ['## ' + require('./research-guidance').LATER, '', ...inquiry.open.map(q => '- ' + q), ''] : [])] : []),
    ...qualityBlock,
    '## 现在做到哪一步', '', j.landscape, '',
    '## 已经被做过的', '', ...(j.done.length ? j.done.map(x => '- ' + x) : ['- （没有列出）']), '',
    '## 还空着的', '', ...(j.gaps.length ? j.gaps.map(x => '- ' + x) : ['- （没有列出）']), '',
    ...(route.length ? ['## 怎么做出来（代码、模型、数据集）', '', ...route.map(x => '- ' + x), ''] : []),
    ...(platformMd ? [platformMd] : []),
    '## 读过的论文', '', '检索词：' + queries.join('；') + '。各库共找到 ' + found + ' 篇，实际读到 ' + (read + abs) + ' 篇：全文 ' + read + ' 篇，只有摘要 ' + abs + ' 篇，没读到 ' + (notes.length - read - abs) + ' 篇。'
      + (whyNot ? '没读到原文的：' + whyNot + '。' : '')
      + (downText ? '这次连不上：' + downText + '。' : '') + (aiSearch.length ? aiWebSearch.summaryLine(aiSearch) : ''), '', table(notes), '',
    ...notes.filter(n => n.reading).flatMap(n => ['### ' + n.title, require('./research-reading').readingText(n), ''])].join('\n');
}
// What the comparison step reads: the field in short, including verified repos/benchmarks/warnings so options build on real evidence.
function forPrompt(field) {
  if (!field?.landscape) return '';
  const repos = Array.isArray(field.repos) && field.repos.length
    ? '\n已查到的开源仓库/模型：' + field.repos.slice(0, 6).map(r => r.title + ' (' + r.link + (r.license ? ', ' + r.license : '') + ')').join('；')
    : '';
  const warns = Array.isArray(field.quality?.warnings) && field.quality.warnings.length
    ? '\n调研预警：' + field.quality.warnings.join('；')
    : '';
  return '\n\n【开工前的领域现状（已读 ' + (field.read ?? field.papers ?? 0) + ' 篇最新论文）】\n结论：' + VERDICTS[field.verdict] + '。' + field.reason
    + (field.suggestion ? '\n新角度：' + field.suggestion : '') + (field.answer === 'go' ? '\n用户看过这个结论，已经决定' + (field.verdict === 'pivot' && field.suggestion ? '按新角度做' : '接着做') + '，不用再征求同意。' : '') + '\n现状：' + field.landscape + '\n已被做过：' + field.done.join('；')
    + '\n空白：' + field.gaps.join('；') + (Array.isArray(field.route) && field.route.length ? '\n实现路线：' + field.route.join('；') : '') + repos + warns
    + (field.value?.contribution ? '\n拟新增的贡献：' + field.value.contribution : '')
    + ((field.collision?.rows || []).some(r => r.relation !== 'different') ? '\n撞车检查发现相近工作：' + field.collision.rows.filter(r => r.relation !== 'different').slice(0, 4).map(r => r.title + '（' + ({ same: '已做过', overlap: '部分重叠', unknown: '未判断' })[r.relation] + '）').join('；') : '')
    + (field.inquiry?.open?.length ? '\n' + require('./research-guidance').LATER + '（点评建议过、这次没有再查，软件会附在报告后面，不要当成已证实）：' + field.inquiry.open.join('；') : '')
    + '\n' + require('./research-method').surveyText(field.method)
    + '\n比较方案时围绕空白与真实开源/工程条件，不要重复别人已经做好的部分。【领域现状完】';
}

function queryPrompt(goal) {
  return ['为下面的调研目标写 5 个互补的英文学术与工程检索词组，用来在论文库、GitHub、Hugging Face 和技术社区找相关资料。每个 3 到 8 个词，分别覆盖：1) 核心问题与指标 2) 主流算法/经典方法 3) 开源实现/基准测试 4) 局限/失败案例/反例（如 limitations / failure / critique） 5) 应用场景或替代路线。',
    '只输出可公开的学术关键词，不带项目内部代号、人名、路径或原始需求句。目标：' + goal, '只返回 JSON 数组，用 <<<QUERIES_JSON 和 QUERIES_JSON>>> 两行包住。'].join('\n');
}
function counterQueryPrompt(goal) {
  return ['为下面的调研目标写 2 个专门用于找“反例、失败案例、局限性、无法复现或更强替代方案”的英文检索词组（包含 limitations / failure / critique / benchmark 等角度）。',
    '只输出可公开的学术关键词，不带项目内部代号、人名、路径或原始需求句。目标：' + goal, '只返回 JSON 数组，用 <<<QUERIES_JSON 和 QUERIES_JSON>>> 两行包住。'].join('\n');
}
function queriesFrom(text) {
  const raw = String(text || '').trim();
  const marked = raw.match(/<<<QUERIES_JSON\s*([\s\S]+?)\s*QUERIES_JSON>>>/);
  const fenced = raw.match(/^\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}$/i);
  let list = [];
  try { list = JSON.parse(marked?.[1] ?? fenced?.[1] ?? raw); } catch { /* ordinary prose is not a list of queries */ }
  const { scrubText } = require('./redaction');
  return [...new Set((Array.isArray(list) ? list : []).filter(q => typeof q === 'string')
    .filter(q => !/[\\/@]/.test(q) && scrubText(q)?.redactions.length === 0)
    .map(q => clean(q, 120)).filter(q => /[a-z]/i.test(q)))].slice(0, 6);
}

module.exports = { relevantFirst, VERDICTS, verdictPrompt, parseVerdict, critiquePrompt, parseCritique, landscapeMarkdown, forPrompt, scholarPage, fromScholar, indexesFor, KEY_IDS, KEYED, find, study, studyInPasses, readOne, checkMeasurements, measurementIssues, quantities, merge, rank, fromReport, webSourcesFromReport, verifyReportLinks, table, lines, queryPrompt, counterQueryPrompt, queriesFrom, abstractFrom, arxivId, doiOf,
  INDEXES, INDEX_NAMES, SITES, YEARS, FIRST_BATCH, CLASSIC_MIN_CITES };
