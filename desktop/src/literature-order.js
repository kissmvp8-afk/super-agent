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
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port)
    throw Error('请选择不带账号信息的开放获取原文');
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
  throw Error('请提供开放获取原文，或把有权限的文献放进项目资料室');
}
// Keep safe identifiers for a catalogue lookup. Never pass an unverified publisher URL to the downloader.
function sourceHint(label) {
  try {
    const url = new URL(linkIn(label));
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !url.port)
      return url.href.slice(0, 800);
  } catch { /* a title can still identify a paper in a catalogue */ }
  if (typeof label === 'string' && !/[:/\\@\[\]]/.test(label)) return words(label, 300);
  return '未识别的指定来源';
}
function requiredSources(order, ticket = {}) {
  if (!order) return undefined;
  const request = [ticket.text, ticket.why].filter(Boolean).join('。');
  // Remove ceilings before reading lower bounds, including 「最多查六篇」.
  const withoutCaps = request.replace(/(?:最多|至多|不超过|顶多|上限|up to|at most)[^。，；、,.!?\n]{0,12}?(?:篇|papers?\b|studies\b|sources?\b)/gi, '');
  const named = [...(order.sources || []), ...(order.unresolved || [])];
  const fallback = named.length ? new Set(named.map(sourceKey)).size : withoutCaps === request ? order.limit : 1;
  const numbers = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,
    one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const chinese = /(?:至少|不少于|查阅|查找|查|找|读|阅读|搜集|收集|比较|核对|需要)\s*([1-9]\d*|[一二两三四五六七八九十])\s*篇/g;
  const english = /\b(?:at least|read|compare|review|find)\s+([1-9]\d*|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:independent\s+)?(?:papers?|studies|sources?)\b/gi;
  const counts = [...withoutCaps.matchAll(chinese), ...withoutCaps.matchAll(english)].map(m => numbers[m[1].toLowerCase()] || Number(m[1]));
  return Math.max(order.minimum || fallback || 0, new Set(named.map(sourceKey)).size, ...counts);
}
// Text for matching a quote, with where each character came from in the original. Only typesetting is folded: quote marks,
// full-width ASCII forms, runs of white space, and a hyphen at a line break inside an English word. Digits, superscripts and the
// characters around a number stay as they are.
function fold(text) {
  const out = [], from = [];
  const quotes = { '“': '"', '”': '"', '„': '"', '「': '"', '」': '"', '『': '"', '』': '"', '‘': "'", '’': "'" };
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (/\s/.test(c)) { if (out.length && out[out.length - 1] !== ' ') { out.push(' '); from.push(i); } continue; }
    if (c === '-' && /[A-Za-z]/.test(text[i - 1] || '')) {
      const m = text.slice(i + 1).match(/^\s*\n\s*|^\s+/);
      if (m && /[a-z]/.test(text[i + 1 + m[0].length] || '')) { i += m[0].length; continue; }
    }
    const code = c.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) c = String.fromCharCode(code - 0xfee0);
    else if (code === 0x3000) c = ' ';
    c = quotes[c] || c;
    if (c === ' ' && out[out.length - 1] === ' ') continue;
    out.push(c); from.push(i);
  }
  while (out[0] === ' ') { out.shift(); from.shift(); }
  while (out[out.length - 1] === ' ') { out.pop(); from.pop(); }
  return { text: out.join(''), from };
}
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
}) {
  const { order } = t;
  const notes = (t.papers ??= []);
  const missing = (message, retryable = false) => Object.assign(Error(message), { needsMaterial:true, retryable });
  if (offline && !order.sources.length)
    throw missing('离线时无法下载新文献，已保留读到的资料', true);
  if (vault && !(await allow())) throw Error('等你批准将本单的文献和摘录写入 Obsidian');
  const seen = new Set(notes.map(p => sourceKey(p.link)));
  const tried = new Set();
  const fingerprints = new Set(notes.map(p => p.fingerprint).filter(Boolean));
  const problems = [];
  let retryable = false;
  function failed(error) {
    problems.push(words(error.message));
    retryable ||= error.retryable === true || /timeout|超时|ECONN|ENET|EAI_AGAIN|暂时不可用|暂时未能访问|fetch failed/i.test([error.code,error.message].join(' '));
  }
  async function extract(record) {
    let s, doc;
    try {
      if (offline && !record.local) throw missing('离线时无法下载新文献，已保留读到的资料', true);
      s = record.doi ? await openDoi(record, fetcher) : record;
      doc = s.local
        ? { text: (await require('./paper-sources').resolveSources({ sources: [s.url] }, [folder, vault], null)).S1 || '' }
        : await read(s.download, 0, true);
    } catch (error) {
      failed(error);
      return;
    }
    const original = scrubText(typeof doc === 'string' ? doc : doc.text)?.text?.trim();
    if (!original) { problems.push('未能从开放原文取得内容'); return; }
    const fingerprint = createHash('sha256').update(original.replace(/\s+/g, ' ')).digest('hex');
    if (fingerprints.has(fingerprint)) return;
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
      '只按原文和单子摘录，不作科研决策。给 JSON {title,authors,year,method,data,result,relevance,trust,quote}，quote 逐字摘录能支持结果或说明局限的一句原文，不清楚的标未知。用处：' +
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
      if (!v || typeof v !== 'object' || !['method', 'data', 'result', 'relevance', 'trust'].every((k) => words(v[k]))) throw Error('文献摘录不完整');
      const quote = flat(v.quote);
      const at = quote.length >= 8 ? flatOriginal.indexOf(quote) : -1;
      if (at < 0) throw Error('摘录的原句在原文里找不到');
      // what is kept is the passage of the original itself, not the reader's copy of it
      const passage = original.slice(folded.from[at], folded.from[at + quote.length - 1] + 1).replace(/\s+/g, ' ').trim();
      return { ...v, quote: passage };
    };
    const ask = (job) => offices.call(job, prompt, folder, t.source, '整理开放文献', undefined, 'draft');
    const others = (skip) => { try { return typeof offices.job === 'function' ? offices.job('runner', skip) : null; } catch { return null; } };
    let v, author = t.runner;
    try {
      v = excerpt(await ask(t.runner));
    } catch (error) {
      // The 执行员 could not run, or handed back no usable excerpt: the next fast, cheap one reads the same text once
      // (2026-12-01 simulation: one failed run declined the whole literature order and sent it back unread).
      if (error?.aborted) throw error;
      const next = others([t.runner?.provider].filter(Boolean));
      let last = error;
      if (next && next.provider !== t.runner?.provider) {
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
      const verify = '你只核对，不补充，不作科研决策。下面是一篇文献的原文和别人写下的结论。逐句判断结论是否被原文直接支持：'
        + '比原文更宽的适用范围、原文没测的条件或情形、更强的说法，都算不支持。只给 JSON {"supported":true 或 false,"kept":"只保留原文直接支持的说法，没有就空","unsupported":"超出原文的部分，没有就空"}。\n结论：'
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
    fingerprints.add(fingerprint);
    notes.push({
      fingerprint,
      ...(fullText ? { fullText } : {}),
      title: s.title || words(v.title),
      authors: s.authors || words(v.authors),
      year: s.year || words(v.year),
      source: s.local ? '项目资料室' : new URL(s.url).hostname,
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
  async function take(records, limit) {
    for (const record of records) {
      if (limit && notes.length >= limit) break;
      const key = sourceKey(record.url);
      const attempt = JSON.stringify([key, record.download || null]);
      if (seen.has(key) || tried.has(attempt)) continue;
      tried.add(attempt);
      const count = notes.length;
      await extract(record);
      if (notes.length > count) seen.add(key);
    }
  }
  const required = requiredSources(order, t);
  const named = [...new Set([...(order.sources || []), ...(order.unresolved || [])])];
  // Old saved orders may contain a link that can no longer be opened. Keep it outstanding.
  const pending = () => named.filter(label => !notes.some(p => [p.link, p.requested].filter(Boolean).some(x => sourceKey(x) === sourceKey(label))));
  const limit = Math.min(10, Number.isInteger(order.limit) && order.limit > 0 ? order.limit : required || 1);
  for (const label of pending()) {
    try { await take([openSource(label)], limit); }
    catch (error) { failed(error); }
  }
  const queries = [...new Set([order.search, order.alternative || (order.search || '').replace(/\s+AND\s+.+$/i, '').replace(/^(\w+(?:[ -]+\w+){2,})\s+\w+$/, '$1')].filter(Boolean))];
  for (const query of queries) {
    if (!pending().length && notes.length >= (named.length ? required : limit)) break;
    if (offline) break;
    for (const catalogue of lookup ? [lookup] : catalogues(query)) {
      const missingNames = pending();
      if (!missingNames.length && notes.length >= (named.length ? required : limit)) break;
      let records;
      try { records = await catalogue(query, limit, fetcher); }
      catch (error) { failed(error); continue; }
      if (missingNames.length) {
        // A different paper cannot discharge a named obligation. Match catalogue identifiers or a full title.
        records = records.flatMap(record => {
          const keys = [record.url, record.download, record.title, ...(record.aliases || [])].filter(Boolean).map(sourceKey);
          const requested = missingNames.find(label => keys.includes(sourceKey(label)));
          return requested ? [{ ...record, requested }] : [];
        });
      }
      await take(records, limit);
    }
  }
  if (pending().length) throw missing('指定的文献仍有原文未能读取：' + pending().slice(0, 4).join('、') + '。' + (problems[0] || '请补充可读原文或检索词'), retryable);
  if (!notes.length) throw missing(problems.length ? '全文或文献库暂时读不到。' + problems[0] : '没有找到符合单子范围的开放全文，请补充检索词', retryable);
  if (required && notes.length < required) throw missing('本单已读 ' + notes.length + ' 篇，尚缺 ' + (required - notes.length) + ' 篇可核对的原文。已保留摘录，可换检索词或补本地资料', retryable);
  return '已读 ' + notes.length + ' 篇' + (order.limit ? '（检索上限 ' + order.limit + ' 篇）' : '') + '。\n'
    + notes.map(p => p.title + ' ' + p.link + ' ' + p.result + (p.gap ? '（缺证据：' + p.gap + '）' : p.checkedBy ? '' : '（未经核对，只能按原句理解）')).join('\n');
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
  return (await readOfficial(source.download || link, 0, true)).text;
}
module.exports = { perform, search, openSource, sourceHint, openDoi, readSurveySource, requiredSources };
