'use strict';
const { safeInventoryPath } = require('./project-assets');
const { words } = require('./research-rooms');
const { sourceKey, linkIn } = require('./research-evidence');
const { scrubText } = require('./redaction');
const { readOfficial } = require('./public-document');
const { write } = require('./vault-files');
const { noteName } = require('./obsidian');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
async function searchPMC(query, limit, fetcher) {
  const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
  url.search = new URLSearchParams({
    query: '(' + query + ') AND OPEN_ACCESS:Y',
    format: 'json',
    pageSize: String(limit),
    resultType: 'core',
  });
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('开放文献库暂时未能访问');
  return (
    (await response.json()).resultList?.result
      ?.filter((p) => /^PMC\d+$/.test(p.pmcid) && p.isOpenAccess === 'Y')
      .map((p) => ({
        title: words(p.title),
        authors: words(p.authorString),
        year: words(p.pubYear, 10),
        url: 'https://europepmc.org/articles/' + p.pmcid,
        download: 'https://www.ebi.ac.uk/europepmc/webservices/rest/' + p.pmcid + '/fullTextXML',
      }))
      .slice(0, limit) || []
  );
}
async function searchArxiv(query, limit, fetcher) {
  const url = new URL('https://export.arxiv.org/api/query');
  url.search = new URLSearchParams({ search_query: 'all:' + query, start: '0', max_results: String(limit) }).toString();
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('arXiv 检索暂时不可用');
  const atom = await response.text();
  if (atom.length > 2 * 1024 * 1024) throw Error('arXiv 返回的目录太长');
  return [...atom.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)].slice(0, limit).flatMap(([, entry]) => {
    const id = entry.match(/<id>https?:\/\/arxiv\.org\/abs\/([\w./-]+)<\/id>/i)?.[1];
    if (!id) return [];
    const title = entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
    const authors = [...entry.matchAll(/<name>([^<]+)<\/name>/gi)].map((m) => m[1]).join('、');
    return [
      {
        ...openSource('https://arxiv.org/abs/' + id),
        title: words(title),
        authors: words(authors),
        year: entry.match(/<published>(\d{4})/)?.[1],
      },
    ];
  });
}
async function searchOpenAlex(query, limit, fetcher) {
  const url = new URL('https://api.openalex.org/works');
  url.search = new URLSearchParams({ search: query, filter: 'is_oa:true', 'per-page': String(limit) }).toString();
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('OpenAlex 检索暂时不可用');
  return ((await response.json()).results || [])
    .map(w => {
      const pdf = w.best_oa_location?.pdf_url || (/\.pdf($|\?)/i.test(w.open_access?.oa_url || '') ? w.open_access.oa_url : null);
      const link = w.doi || w.id || '';
      if (!pdf || !/^https:\/\//i.test(pdf)) return null;
      return {
        title: words(w.display_name || w.title),
        authors: words((w.authorships || []).slice(0, 6).map(a => a.author?.display_name).filter(Boolean).join('、')),
        year: words(String(w.publication_year || ''), 10),
        url: link,
        aliases: (w.locations || []).flatMap(l => [l.landing_page_url, l.pdf_url]).filter(Boolean),
        download: pdf,
      };
    })
    .filter(Boolean)
    .slice(0, limit);
}
async function searchOpenReview(query, limit, fetcher) {
  const url = new URL('https://api2.openreview.net/notes/search');
  url.search = new URLSearchParams({ term: query, limit: String(limit), type: 'terms', content: 'all', source: 'forum' }).toString();
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error('OpenReview 检索暂时不可用');
  const val = v => (v && typeof v === 'object' && 'value' in v ? v.value : v);
  return ((await response.json()).notes || [])
    .filter(note => note.content?.pdf && (note.forum || note.id))
    .map(note => {
      const c = note.content || {};
      const fid = note.forum || note.id;
      const yr = new Date(note.pdate || note.cdate || 0).getFullYear();
      return {
        title: words(val(c.title)),
        authors: words([].concat(val(c.authors) || []).slice(0, 6).join('、')),
        year: yr > 1990 ? String(yr) : '',
        url: 'https://openreview.net/forum?id=' + fid,
        download: 'https://openreview.net/pdf?id=' + fid,
      };
    })
    .filter(p => p.title)
    .slice(0, limit);
}
function catalogues(query) {
  return /药|临床|细胞|medic|health|clinical|biolog/i.test(query)
    ? [searchPMC, searchArxiv, searchOpenAlex, searchOpenReview]
    : [searchArxiv, searchPMC, searchOpenAlex, searchOpenReview];
}
async function search(query, limit, fetcher = fetch) {
  const databases = catalogues(query);
  const papers = [];
  const seen = new Set();
  for (const lookup of databases) {
    try {
      for (const item of await lookup(query, limit - papers.length, fetcher)) {
        const key = String(item.url || item.title || '').toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        papers.push(item);
      }
    } catch (error) {
      if (lookup === databases.at(-1) && !papers.length) throw error;
    }
    if (papers.length >= limit) break;
  }
  return papers.slice(0, limit);
}
// Crossref's registered license and the full-text link must describe the same published version.
async function openDoi(source, fetcher = fetch) {
  const doi = decodeURIComponent(new URL(source.url).pathname.slice(1));
  const response = await fetcher('https://api.crossref.org/works/' + encodeURIComponent(doi), {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw Error('暂时无法核对这篇文献的开放许可');
  const item = (await response.json()).message;
  if (item?.DOI?.toLowerCase() !== doi.toLowerCase()) throw Error('文献 DOI 与许可记录不一致');
  const permitted = new Set(
    (item.license || [])
      .filter((l) => {
        const start = l.start?.timestamp;
        return (
          ['vor', 'am'].includes(l['content-version']) &&
          Number.isFinite(start) &&
          start <= Date.now() &&
          /^https?:\/\/creativecommons\.org\/(?:licenses\/by(?:-sa|-nd|-nc(?:-sa|-nd)?)?|publicdomain\/zero)\/\d\.\d\/?$/i.test(
            l.URL,
          )
        );
      })
      .map((l) => l['content-version']),
  );
  const link = (item.link || []).find(
    (l) => permitted.has(l['content-version']) && l['content-type'] === 'application/pdf' && /^https:\/\//i.test(l.URL),
  );
  if (!link) throw Error('尚未核对到开放许可的全文，请把自己有权阅读的版本放进资料室');
  return {
    ...source,
    download: link.URL,
    title: words(item.title?.[0]),
    authors: words((item.author || []).map((a) => [a.given, a.family].filter(Boolean).join(' ')).join('、')),
    year: String(item.published?.['date-parts']?.[0]?.[0] || '未知'),
  };
}
function openSource(address) {
  // An explicit existing note uses the same bounded, redacted local reader as paper evidence.
  if (
    typeof address === 'string' &&
    /^\[\[[^\[\]\r\n]+\]\]$/.test(address) && require('./paper-sources').LOCAL_TEXT.test(address.slice(2, -2)) &&
    safeInventoryPath(address.slice(2, -2))
  )
    return { url: address, local: true };
  let url;
  try {
    url = new URL(linkIn(address) || address);
  } catch {
    throw Error('文献单需要有效的网址');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    throw Error('请选择不带账号信息的开放获取原文');
  // GitHub before the hash and query checks: a link to lines (#L10-L40) or ?plain=1 is still the same file
  if (/^(?:www\.)?github\.com$|^raw\.githubusercontent\.com$/.test(url.hostname)) return githubSource(url, address);
  if (url.hash) throw Error('请选择不带账号信息的开放获取原文');
  if (url.hostname === 'openreview.net' && /^\/(?:forum|pdf)$/.test(url.pathname)) {
    const id = url.searchParams.get('id');
    const keys = [...url.searchParams.keys()];
    if (keys.length === 1 && keys[0] === 'id' && id && /^[A-Za-z0-9_-]{4,64}$/.test(id)) {
      return { url: 'https://openreview.net/forum?id=' + id, download: 'https://openreview.net/pdf?id=' + id };
    }
    throw Error('请提供有效的 OpenReview 论文链接');
  }
  if (url.search) throw Error('请选择不带账号信息的开放获取原文');
  if (url.hostname === 'aclanthology.org' && /^\/[A-Za-z0-9._-]+\/?$/.test(url.pathname)) {
    const slug = url.pathname.replace(/^\/|\/$/g, '').replace(/\.pdf$/i, '');
    return { url: 'https://aclanthology.org/' + slug + '/', download: 'https://aclanthology.org/' + slug + '.pdf' };
  }
  const pmlr = sourceKey(url.href);
  if (pmlr.startsWith('pmlr:')) {
    const [volume, slug] = pmlr.slice(5).split('/');
    return { url: url.href, download: 'https://proceedings.mlr.press/' + volume + '/' + slug + '/' + slug + '.pdf' };
  }
  const pmc = url.pathname.match(/^\/articles\/(PMC\d+)\/?$/i);
  if (pmc && ['europepmc.org','pmc.ncbi.nlm.nih.gov'].includes(url.hostname))
    return { url: url.href, download: 'https://www.ebi.ac.uk/europepmc/webservices/rest/' + pmc[1].toUpperCase() + '/fullTextXML' };
  if (url.hostname === 'doi.org' && /^\/10\.\d{4,9}\/[a-z\d._;()/:+-]+$/i.test(url.pathname))
    return { url: url.href, doi: true };
  if (url.hostname === 'arxiv.org' && /^\/(?:pdf|abs)\/[\w./-]+$/.test(url.pathname))
    return { url: url.href, download: url.href.replace('/abs/', '/pdf/') };
  if (url.hostname === 'www.ebi.ac.uk' && /^\/europepmc\/webservices\/rest\/PMC\d+\/fullTextXML$/.test(url.pathname))
    return { url: url.href, download: url.href };
  throw Error('这个链接不是能直接读取的公开原文（能读 arXiv、DOI、PubMed Central、OpenReview、ACL、PMLR 和 GitHub 仓库）');
}
// A GitHub link: github-source.js (README, file, issue or pull request, release; a private repository through the person's account).
const { githubSource, readGithub, fileText } = require('./github-source');
// The first of a source's copies that opens. A GitHub repository's README has a few possible names.
async function readFirst(read, s, fetcher = fetch) {
  if (!s.download && s.github) return readGithub(s, { fetcher });
  let last;
  for (const link of [s.download, ...(s.fallbacks || [])]) {
    try {
      const doc = await read(link, 0, true);
      // a GitHub file is read whole (not cut like a paper) and only then narrowed to the lines that matter
      if (s.file && s.github) return { text: fileText(Buffer.isBuffer(doc?.body) ? doc.body.toString('utf8') : doc?.text ?? doc, s) };
      return doc;
    }
    catch (error) { last = error; if (error?.aborted || error?.retryable) break; }
  }
  // GitHub's public copy did not open: a private repository can still open through the account signed in to in the app
  if (s.github && !last?.retryable && (s.readme || s.file)) return readGithub(s, { fetcher });
  throw last;
}
// Keep safe identifiers for a catalogue lookup. Never pass an unverified publisher URL to the downloader.
const UNKNOWN = '未识别的指定来源';
// A page a question names that is no paper: a dataset's home page, a licence, a benchmark's rules. It is read as a page (readOfficial:
// public https only, no private address), its text alone, and no copy is kept. (2026-12-25 实测: only scholarly hosts were opened, so every
// order that named a dataset page came back 「没读到原文」 whatever the page was.) Tried last: an open copy of a paper is better than its
// publisher's page.
const SCHOLARLY = /(?:^|\.)(?:arxiv\.org|doi\.org|europepmc\.org|ncbi\.nlm\.nih\.gov|openreview\.net|aclanthology\.org|github\.com|githubusercontent\.com)$/i;
function pageOf(label) {
  let url;
  try { url = new URL(linkIn(label)); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || SCHOLARLY.test(url.hostname)) return null;
  return { url: url.href, page: true };
}
function sourceHint(label) {
  try {
    const url = new URL(linkIn(label));
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port)
      return url.href.slice(0, 800);
  } catch { /* a title can still identify a paper in a catalogue */ }
  if (typeof label === 'string' && !/[:/\\@\[\]]/.test(label)) return words(label, 300);
  return UNKNOWN;
}
function requiredSources(order, ticket = {}) {
  if (!order) return undefined;
  const request = [ticket.text, ticket.why].filter(Boolean).join('。');
  // Remove ceilings before reading lower bounds, including 「最多查六篇」.
  const withoutCaps = request.replace(/(?:最多|至多|不超过|顶多|上限|up to|at most)[^。，；、,.!?\n]{0,12}?(?:篇|papers?\b|studies\b|sources?\b)/gi, '');
  const named = [...(order.sources || []), ...(order.unresolved || [])];
  // limit is the most to read, not what must be read: with no named source, no stated count and no minimum from the floor's lead,
  // one checkable paper is enough to answer, and the person is not asked for more (2026-12-04, the person's rule).
  const fallback = named.length ? new Set(named.map(sourceKey)).size : 1;
  const numbers = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,
    one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const chinese = /(?:至少|不少于|查阅|查找|查|找|读|阅读|搜集|收集|比较|核对|需要)\s*([1-9]\d*|[一二两三四五六七八九十])\s*篇/g;
  const english = /\b(?:at least|read|compare|review|find)\s+([1-9]\d*|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:independent\s+)?(?:papers?|studies|sources?)\b/gi;
  const counts = [...withoutCaps.matchAll(chinese), ...withoutCaps.matchAll(english)].map(m => numbers[m[1].toLowerCase()] || Number(m[1]));
  return Math.max(order.minimum || fallback || 0, new Set(named.map(sourceKey)).size, ...counts);
}
// 2026-12-04 (the person: 先自己查，现有文献确实不够时才找我要；我们接入了很多科研资料来源，要都用上): the open-full-text
// catalogues above find few papers on a narrow or engineering topic, and the person used to be asked at once. Before anyone is
// asked, every scholarly library the 调研层 itself reads (field-papers.js indexesFor: OpenAlex, Semantic Scholar, DBLP, arXiv,
// Europe PMC, PubMed, DOAJ, OpenReview, Hugging Face Papers, HAL, Zenodo, Crossref, bioRxiv/medRxiv; CORE, IEEE Xplore and
// Springer Nature when the person gave a key; Google Scholar when they turned it on) is searched too, over a longer span of years,
// together with what the floor already holds (its own field study's papers, .bib files in 资料室). A paper with free full text
// in an open archive (arXiv, Europe PMC, OpenReview) is read in full; any other is read from its abstract, marked 摘要, and its
// quote is still checked against that text. No publisher page is ever downloaded from here.
const WIDE_YEARS = 15;
function wideIndexes() {
  return require('./field-papers').indexesFor();
}
function wideRecord(p) {
  let full = null;
  const pmc = String(p.link || '').match(/\/articles\/(PMC\d+)\/?$/i)?.[1];
  try {
    if (p.arxiv) full = openSource('https://arxiv.org/abs/' + p.arxiv);
    else if (pmc) full = openSource('https://europepmc.org/articles/' + pmc);
    else if (/^https:\/\/openreview\.net\/forum\?id=/.test(p.link || '')) full = openSource(p.link);
  } catch { full = null; }
  const url = full?.url || (p.doi ? 'https://doi.org/' + p.doi : /^https:\/\//i.test(p.link || '') ? p.link : null);
  const abstract = require('./survey-sources').sanitizeUntrustedText(words(p.abstract, 3000), 3000).text;
  if (!url || !(full?.download || abstract.length >= 200)) return [];
  return [{
    url,
    ...(full?.download ? { download: full.download } : {}),
    ...(abstract.length >= 200 ? { abstract } : {}),
    title: words(p.title), authors: words(p.authors), year: p.year ? String(p.year) : '',
    aliases: [p.link, p.pdf, p.doi && 'https://doi.org/' + p.doi, p.arxiv && 'https://arxiv.org/abs/' + p.arxiv].filter(Boolean),
  }];
}
async function wideSearch(query, limit, fetcher, indexes, searched, seeds = [], now = new Date()) {
  const fp = require('./field-papers');
  const from = now.getFullYear() - WIDE_YEARS;
  // the libraries are different hosts: asked side by side, each with its own timeout; one that is down is only skipped
  const answers = await Promise.allSettled(Object.entries(indexes).map(async ([id, search]) => {
    const items = (await search(query, Math.max(10, limit * 2), from, fetcher)) || [];
    searched.add(fp.INDEX_NAMES?.[id] || id);
    return { from: id, items: items.filter(p => p?.title) };
  }));
  const groups = answers.filter(a => a.status === 'fulfilled').map(a => a.value);
  if (!groups.length && answers.length && !seeds.length) throw answers[0].reason;
  const held = seeds.length ? [{ from: '本层已有', items: seeds.filter(p => p?.title).map(p => ({ ...p, foundational: true, seed: true })) }] : [];
  return fp.rank(fp.merge([...held, ...groups]), now.getFullYear()).filter(p => !p.retracted).flatMap(wideRecord);
}
const { fold } = require('./paper-sources');
// 几篇论文同时读（2026-12-25，用户「改」）: as many as the 调研层's own reading (field-papers.js PARALLEL).
const READ_TOGETHER = 3;
async function perform({
  folder,
  t,
  vault,
  offices,
  read = readOfficial,
  lookup,
  fetcher = fetch,
  allow,
  offline = false,
  persist = () => {},
  wide,
  seeds = [],
}) {
  const { order } = t;
  const notes = (t.papers ??= []);
  const missing = (message, retryable = false) => Object.assign(Error(message), { needsMaterial:true, retryable });
  if (offline && !order.sources.length && !order.links?.length)
    throw missing('离线时无法下载新文献，已保留读到的资料', true);
  if (vault && !(await allow())) throw Error('等你批准将本单的文献和摘录写入 Obsidian');
  const seen = new Set(notes.map(p => sourceKey(p.link)));
  const tried = new Set();
  const fingerprints = new Set(notes.map(p => p.fingerprint).filter(Boolean));
  const problems = [], why = {};   // why: what kept each named source closed
  let retryable = false;
  function failed(error) {
    problems.push(words(error.message));
    retryable ||= error.retryable === true || /timeout|超时|ECONN|ENET|EAI_AGAIN|暂时不可用|暂时未能访问|fetch failed/i.test([error.code,error.message].join(' '));
  }
  // Papers are read side by side: an excerpt goes where its paper stood in the list, not where it happened to finish.
  async function extract(record, add) {
    let s, doc, abstractOnly = false;
    try {
      if (offline && !record.local) throw missing('离线时无法下载新文献，已保留读到的资料', true);
      if (record.page) {
        s = record;
        const got = await read(record.url);
        doc = { text: typeof got === 'string' ? got : got?.text };
      } else if (record.download || record.doi || record.local || record.github) {
        s = record.doi ? await openDoi(record, fetcher) : record;
        doc = s.local
          ? { text: (await require('./paper-sources').resolveSources({ sources: [s.url] }, [folder, vault], null)).S1 || '' }
          : await readFirst(read, s, fetcher);
      }
    } catch (error) {
      // a paper found in a scholarly index still has its abstract: read that instead of giving the paper up
      if (!record.abstract) { if (record.requested) why[record.requested] = words(error.message, 80); failed(error); return; }
    }
    if (!doc && record.abstract) { s = record; doc = { text: record.abstract }; abstractOnly = true; }
    if (!doc) return;
    const original = scrubText(typeof doc === 'string' ? doc : doc.text)?.text?.trim();
    if (!original) { problems.push('未能从开放原文取得内容'); return; }
    const fingerprint = createHash('sha256').update(original.replace(/\s+/g, ' ')).digest('hex');
    if (fingerprints.has(fingerprint)) return;
    fingerprints.add(fingerprint);   // taken at once: the same text under another link is not read beside it
    let fullText = null;
    if (Buffer.isBuffer(doc.body)) {
      const root = vault || folder,
        parts = vault
          ? ['Super Agent', noteName(path.basename(folder)), '资料室', '全文']
          : ['.super-agent', 'literature'];
      const name = createHash('sha256').update(doc.body).digest('hex') + '.' + doc.extension;
      const target = require('./vault-files').locate(root, [...parts, name]);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (!fs.existsSync(target)) fs.writeFileSync(target, doc.body, { flag: 'wx', mode: 0o600 });
      fullText = [...parts, name].join('/');
    }
    const prompt =
      (abstractOnly ? '下面只有这篇文献的摘要（没有开放全文），只按摘要里写明的内容提炼。' : '') +
      '阅读下面文献原文，围绕单子用途准确提炼要点（不编造数字或未测条件）。给 JSON {title,authors,year,method,data,result,relevance,trust,quote}：quote 必须逐字摘录能支持结果或说明局限的一句原文；其余字段可简明概括，原文未提及的写「未知」。用处：' +
      t.why +
      '\n' +
      original;
    // compared as text, not as typesetting: curly or corner quotes, full-width letters and punctuation, and an English word broken
    // across a line in the PDF ("con- trol") still match the quote copied from it. Numbers are never touched: "2- 5 m" is not "25 m",
    // "10³ N" is not "103 N" (2026-12-01 review: a full NFKC fold and joining any hyphen let changed numbers through).
    const flat = (x) => fold(String(x || '')).text;
    const folded = fold(original), flatOriginal = folded.text;
    const json = (raw) => {
      try { return JSON.parse(String(raw).trim()); } catch {
        const m = String(raw).match(/\{[\s\S]*\}/);
        try { return m && JSON.parse(m[0]); } catch { return null; }
      }
    };
    // A quote that is not in the original is a made-up excerpt: the excerpt does not count, the next 执行员 reads the text again
    // (2026-12-01 review: an invented quote used to be swapped for the opening of the paper and the excerpt kept).
    const excerpt = (raw) => {
      const v = json(raw);
      if (!v || typeof v !== 'object' || !words(v.result)) throw Error('文献摘录不完整');
      const quote = flat(v.quote);
      const at = quote.length >= 8 ? flatOriginal.indexOf(quote) : -1;
      if (at < 0) throw Error('摘录的原句在原文里找不到');
      // what is kept is the passage of the original itself, not the reader's copy of it
      const passage = original.slice(folded.from[at], folded.from[at + quote.length - 1] + 1).replace(/\s+/g, ' ').trim();
      return {
        ...v,
        method: words(v.method) || '未知',
        data: words(v.data) || '未知',
        relevance: words(v.relevance) || '未知',
        trust: words(v.trust) || '未标明',
        quote: passage,
      };
    };
    const ask = (job) => offices.call(job, prompt, folder, t.source, '整理开放文献', undefined, 'draft');
    const others = (skip) => { try { return typeof offices.job === 'function' ? offices.job('runner', skip) : null; } catch { return null; } };
    const runner = t.runner;
    let v, author = runner;
    try {
      v = excerpt(await ask(runner));
    } catch (error) {
      // The 执行员 could not run, or handed back no usable excerpt: the next fast, cheap one reads the same text once
      // (2026-12-01 simulation: one failed run declined the whole literature order and sent it back unread).
      if (error?.aborted) throw error;
      const next = others([runner?.provider].filter(Boolean));
      let last = error;
      if (next && next.provider !== runner?.provider) {
        try { v = excerpt(await ask(next)); t.runner = author = next; last = null; } catch (again) { last = again; }
      }
      if (last) {
        // no reader gave an excerpt that holds against this text: this paper is left out and the others are still read; a service
        // that could not run at all still ends the order as before (it is retried as a whole)
        if (last.aborted || !/文献摘录不完整|原句在原文里找不到/.test(String(last.message))) throw last;
        problems.push((s.title || '一篇文献') + '：执行员没能给出能在原文里核对的摘录，已跳过');
        return;
      }
    }
    // A real quote can still carry a wider conclusion than the paper tested ("controlled start states" written up as "any start
    // state, with pushes too"). Another AI reads the original against the stated result; only what the original supports is kept,
    // the rest is marked 缺证据 so the research lead cannot build on it.
    const scope = await (async () => {
      const verify = '核对下面文献结论是否忠于原文。忠于原意且未改变适用条件或数值的简明概括算支持；'
        + '只有在结论扩大了原文适用范围、捏造了原文未测的条件/场景、把原文的说法变得更强更肯定（如“略有改善”写成“显著提升”），或篡改了数值时，才判 supported:false。'
        + '只给 JSON {"supported":true 或 false,"kept":"原文直接支持的部分，没有就空","unsupported":"真正超出或违背原文的部分，没有就空"}。\n结论：'
        + words(v.result) + '\n执行员引用的原句：' + v.quote + '\n原文：\n' + original;
      const skip = [author?.provider].filter(Boolean);
      for (let i = 0; i < 2; i++) {
        const checker = others(skip);
        if (!checker || skip.includes(checker.provider)) break;
        skip.push(checker.provider);
        let r;
        try { r = json(await offices.call(checker, verify, folder, t.source, '核对文献结论', undefined, 'review')); }
        catch (error) { if (error?.aborted) throw error; continue; }
        if (!r || typeof r.supported !== 'boolean' || typeof r.kept !== 'string' || typeof r.unsupported !== 'string') continue;
        if (r.supported && !words(r.unsupported)) return { by: checker.provider };
        return { by: checker.provider, kept: words(r.kept), gap: words(r.unsupported) || words(v.result) };
      }
      return { unchecked: true };
    })();
    add({
      fingerprint,
      ...(fullText ? { fullText } : {}),
      title: s.title || words(v.title),
      authors: s.authors || words(v.authors),
      year: s.year || words(v.year),
      source: s.local ? '项目资料室' : new URL(s.url).hostname,
      ...(abstractOnly ? { depth: '摘要' } : s.page ? { depth: '网页' } : {}),
      link: s.url,
      ...(s.requested ? { requested: s.requested } : {}),
      excerpt: v.quote.slice(0, 1200),
      method: words(v.method),
      data: words(v.data),
      result: scope.gap ? scope.kept || '原文没有直接支持摘出的结论' : words(v.result),
      ...(scope.gap ? { gap: scope.gap, claimed: words(v.result) } : {}),
      ...(scope.unchecked ? { unchecked: true } : { checkedBy: scope.by }),
      relevance: words(v.relevance),
      trust: words(v.trust),
    });
    if (vault) {
      write(
        vault,
        ['Super Agent', noteName(path.basename(folder)), '资料室', '文献-' + t.id + '.md'],
        [
          '| 标题 | 作者 | 年份 | 出处 | 链接 | 方法 | 数据 | 结果 | 缺证据 | 和课题的关系 | 可信度 | 全文 |',
          '|---|---|---|---|---|---|---|---|---|---|---|---|',
          ...notes.map(
            (p) =>
              '| ' +
              [
                p.title,
                p.authors,
                p.year,
                p.source,
                p.link,
                p.method,
                p.data,
                p.result,
                p.gap || (p.checkedBy ? '无' : '结论未经第二家核对'),
                p.relevance,
                p.trust,
                p.fullText || p.link,
              ]
                .map((v) => String(v || '未知').replace(/\|/g, '\\|'))
                .join(' | ') +
              ' |',
          ),
        ].join('\n'),
        { managed: true },
      );
    }
    persist();
  }
  // Never more under way than there is room for (limit), so reading side by side costs no extra excerpt. A service that cannot run
  // ends the order as before, after the papers already under way are kept; goOn: each one's failure is only noted (named sources).
  async function take(records, limit, { goOn = false } = {}) {
    const queue = records.map((record, at) => ({ record, at, key: sourceKey(record.url) }));
    const from = notes.length, places = [], running = new Map();
    let stopped = null;
    for (;;) {
      while (!stopped && running.size < READ_TOGETHER && !(limit && notes.length + running.size >= limit)) {
        const free = queue.findIndex(q => !running.has(q.key));   // another copy of a paper under way waits for how that one ends
        if (free < 0) break;
        const [{ record, at, key }] = queue.splice(free, 1);
        const attempt = JSON.stringify([key, record.download || null]);
        if (seen.has(key) || tried.has(attempt)) continue;
        tried.add(attempt);
        const add = note => {
          const later = places.findIndex(p => p > at), i = later < 0 ? places.length : later;
          places.splice(i, 0, at);
          notes.splice(from + i, 0, note);
          seen.add(key);
        };
        running.set(key, extract(record, add).catch(error => { if (goOn) failed(error); else stopped ??= { error }; }).finally(() => running.delete(key)));
      }
      if (!running.size) break;
      await Promise.race(running.values());
    }
    if (stopped) throw stopped.error;
  }
  const asked = [...new Set([...(order.sources || []), ...(order.unresolved || [])])];
  // soft: the 调研层 looking something up for itself (floor-tickets.js); there nothing named is an obligation
  const named = order.soft ? [] : asked;
  const required = requiredSources(order.soft ? { ...order, sources: [], unresolved: [] } : order, t);
  // Old saved orders may contain a link that can no longer be opened. Keep it outstanding.
  const pending = () => named.filter(label => !notes.some(p => [p.link, p.requested].filter(Boolean).some(x => sourceKey(x) === sourceKey(label))));
  // links: papers the question mentions. They are read first, but one that does not open is only reported (t.unread): it neither
  // fails the order nor narrows the search to itself, as a named source does.
  const isPaper = (label, p) => [p.link, p.url, p.download, p.title, p.requested, ...(p.aliases || [])].filter(Boolean).some(x => sourceKey(x) === sourceKey(label));
  const links = [...(order.links || []), ...(order.soft ? asked : [])].filter((label, i, all) => label !== UNKNOWN
    && all.findIndex(x => sourceKey(x) === sourceKey(label)) === i && !named.some(x => sourceKey(x) === sourceKey(label)));
  const unread = () => links.filter(label => !notes.some(p => isPaper(label, p)));
  // searches: one per gap when a single lookup asks for several (floor-tickets.js); each gets its share of the papers
  const gaps = [...new Set((order.searches || []).filter(Boolean))];
  const limit = Math.min(10, Math.max(gaps.length, Number.isInteger(order.limit) && order.limit > 0 ? order.limit : required || 1, links.length ? links.length + Math.max(1, gaps.length) : 0));
  await take([...pending(), ...unread()].flatMap(label => {
    try { return [{ ...openSource(label), requested: label }]; }
    catch (error) { if (!pageOf(label)) { why[label] = words(error.message, 80); failed(error); } return []; }
  }), limit, { goOn: true });
  // what the links already took is not counted against the first gap
  const held = links.length ? notes.filter(p => links.some(label => isPaper(label, p))).length : 0;
  const share = i => (gaps.length > 1 && !pending().length ? held + Math.ceil((limit - held) * (i + 1) / gaps.length) : limit);
  const queries = gaps.length > 1 ? gaps : [...new Set([order.search, order.alternative || (order.search || '').replace(/\s+AND\s+.+$/i, '').replace(/^(\w+(?:[ -]+\w+){2,})\s+\w+$/, '$1')].filter(Boolean))];
  const enough = () => !pending().length && notes.length >= (named.length || (order.linksOnly && !unread().length) ? required : limit);
  // A different paper cannot discharge a named obligation. Match catalogue identifiers or a full title; the others are kept aside.
  const aside = [];
  const forNamed = (records) => {
    const missingNames = pending();
    if (!missingNames.length) {
      const wanted = unread();   // another copy of a mentioned paper goes first
      if (!wanted.length) return records;
      const tagged = records.map(record => { const requested = wanted.find(label => isPaper(label, record)); return requested ? { ...record, requested } : record; });
      return [...tagged.filter(r => r.requested), ...tagged.filter(r => !r.requested)];
    }
    return records.flatMap(record => {
      const keys = [record.url, record.download, record.title, ...(record.aliases || [])].filter(Boolean).map(sourceKey);
      const requested = missingNames.find(label => keys.includes(sourceKey(label)));
      if (!requested) aside.push(record);
      return requested ? [{ ...record, requested }] : [];
    });
  };
  const searched = new Set();
  for (const [i, query] of queries.entries()) {
    if (enough() || offline) break;
    for (const catalogue of lookup ? [lookup] : catalogues(query)) {
      if (enough() || (gaps.length > 1 && notes.length >= share(i))) break;
      let records;
      try { records = await catalogue(query, limit, fetcher); }
      catch (error) { failed(error); continue; }
      if (!lookup) searched.add({ searchArxiv: 'arXiv', searchPMC: 'Europe PMC', searchOpenAlex: 'OpenAlex', searchOpenReview: 'OpenReview' }[catalogue.name] || '开放文献库');
      await take(forNamed(records), share(i));
    }
  }
  const indexes = wide !== undefined ? wide : lookup ? null : wideIndexes();
  for (const [i, query] of (indexes && Object.keys(indexes).length ? queries : []).entries()) {
    if (enough() || offline) break;
    if (gaps.length > 1 && notes.length >= share(i)) continue;
    let records;
    try { records = await wideSearch(query, limit, fetcher, indexes, searched, seeds); }
    catch (error) { failed(error); continue; }
    await take(forNamed(records), share(i));
  }
  const pages = offline ? [] : [...pending(), ...unread()].flatMap(label => { const page = pageOf(label); return page ? [{ ...page, requested: label }] : []; });
  if (pages.length) await take(pages, notes.length + pages.length, { goOn: true });
  // what was searched, so the person sees the floor looked for itself before asking
  const searchedNote = queries.length ? '已用「' + queries.join('」「') + '」在' + ([...searched].slice(0, 8).join('、') + (searched.size > 8 ? ' 等 ' + searched.size + ' 个库' : '') || '文献库') + '检索。' : '';
  const firstProblem = problems[0] ? problems[0].replace(/[。.；;\s]+$/, '') : '';
  // A named source that stayed closed does not void the order (2026-12-25, 用户「整张被退回」): a blip gets its one more try a minute
  // later (floor-tickets.js); after that, as many others as were asked for are read in its place, what was read is handed over, and the
  // floor that asked is told which ones are missing. Whether that is enough is for its AI to say.
  const again = retryable && !t.autoRetried;
  if (pending().length && again) throw missing('指定的资料没读到原文：' + pending().slice(0, 4).join('、') + (firstProblem ? '，' + firstProblem : ''), true);
  if (pending().length && !offline) await take(aside, Math.max(1, Math.min(limit, required || 1)));
  const closed = [...pending(), ...unread()].filter(label => label !== UNKNOWN);
  if (closed.length) t.unread = closed; else delete t.unread;
  if (!notes.length) throw missing(pending().length ? '指定的资料没读到原文：' + pending().slice(0, 4).join('、') + (firstProblem ? '，' + firstProblem : '')
    : problems.length && !searched.size ? '文献库暂时连不上，' + firstProblem : searchedNote + '没找到能核对原句的相关文献', retryable);
  const short = required && notes.length < required ? required - notes.length : 0;
  if (short && again) throw missing('读到 ' + notes.length + ' 篇，还差 ' + short + ' 篇能核对的原文。' + searchedNote + '已读的摘录都留着', true);
  const others = pending().length ? notes.filter(p => !named.some(label => isPaper(label, p))).length : 0;
  return '已读 ' + notes.length + ' 篇' + (order.limit ? '（检索上限 ' + order.limit + ' 篇）' : '') + (short ? '，比要的少 ' + short + ' 篇' : '') + '。'
    + (t.unread ? '还没读到原文的' + (pending().length ? '指定资料' : '链接') + '：' + t.unread.slice(0, 3).map(x => x + (why[x] ? '（' + why[x] + '）' : '')).join('、') + (t.unread.length > 3 ? ' 等 ' + t.unread.length + ' 个' : '') + '。' : '')
    + (others ? '其中 ' + others + ' 篇是另外找来的，不是指定的那几份。' : '') + '\n'
    + notes.map(p => p.title + ' ' + p.link + ' ' + p.result + (p.depth === '摘要' ? '（仅据摘要）' : p.depth === '网页' ? '（网页）' : '') + (p.gap ? '（缺证据：' + p.gap + '）' : p.checkedBy ? '' : '（未经核对，只能按原句理解）')).join('\n');
}
async function readSurveySource(label) {
  const link = linkIn(label) || label;   // the source as written may carry words after its link
  let source;
  try { source = openSource(link); }
  catch (error) {
    if (['arxiv.org','doi.org','europepmc.org','pmc.ncbi.nlm.nih.gov'].includes(new URL(link).hostname)) throw error;
    return readOfficial(link);
  }
  if (source.doi) source = await openDoi(source);
  return (await readFirst(readOfficial, source.github ? source : { ...source, download: source.download || link })).text;
}
module.exports = { perform, search, openSource, sourceHint, openDoi, readSurveySource, requiredSources };
