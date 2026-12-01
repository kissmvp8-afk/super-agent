'use strict';
const { safeInventoryPath } = require('./project-assets');
const { words } = require('./research-rooms');
const { sourceKey } = require('./research-evidence');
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
function catalogues(query) {
  return /药|临床|细胞|medic|health|clinical|biolog/i.test(query) ? [searchPMC, searchArxiv] : [searchArxiv, searchPMC];
}
async function search(query, limit, fetcher = fetch) {
  const databases = catalogues(query);
  const papers = [];
  for (const lookup of databases) {
    try {
      papers.push(...(await lookup(query, limit - papers.length, fetcher)));
    } catch (error) {
      if (lookup === databases.at(-1) && !papers.length) throw error;
    }
    if (papers.length >= limit) break;
  }
  return papers;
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
    url = new URL(address);
  } catch {
    throw Error('文献单需要有效的网址');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port)
    throw Error('请选择不带账号信息的开放获取原文');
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
function requiredSources(order, ticket = {}) {
  if (!order) return undefined;
  const request = [ticket.text, ticket.why].filter(Boolean).join('。');
  // Remove ceilings before reading lower bounds, including 「最多查六篇」.
  const withoutCaps = request.replace(/(?:最多|至多|不超过|顶多|上限|up to|at most)[^。，；、,.!?\n]{0,12}?(?:篇|papers?\b|studies\b|sources?\b)/gi, '');
  const fallback = order.sources?.length ? new Set(order.sources.map(sourceKey)).size : withoutCaps === request ? order.limit : 1;
  const numbers = {一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,
    one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const chinese = /(?:至少|不少于|查阅|查找|查|找|读|阅读|搜集|收集|比较|核对|需要)\s*([1-9]\d*|[一二两三四五六七八九十])\s*篇/g;
  const english = /\b(?:at least|read|compare|review|find)\s+([1-9]\d*|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:independent\s+)?(?:papers?|studies|sources?)\b/gi;
  const counts = [...withoutCaps.matchAll(chinese), ...withoutCaps.matchAll(english)].map(m => numbers[m[1].toLowerCase()] || Number(m[1]));
  return Math.max(order.minimum || fallback || 0, ...counts);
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
      s = record.doi ? await openDoi(record) : record;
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
    const excerpt = (raw) => {
      let v;
      try { v = JSON.parse(String(raw).trim()); } catch {
        const m = String(raw).match(/\{[\s\S]*\}/);
        try { v = m && JSON.parse(m[0]); } catch { v = null; }
      }
      if (!v || !['method', 'data', 'result', 'relevance', 'trust'].every((k) => words(v[k]))) throw Error('文献摘录不完整');
      return v;
    };
    const ask = (job) => offices.call(job, prompt, folder, t.source, '整理开放文献', undefined, 'draft');
    let v;
    try {
      v = excerpt(await ask(t.runner));
    } catch (error) {
      // The 执行员 could not run, or handed back no usable excerpt: the next fast, cheap one reads the same text once
      // (2026-12-01 simulation: one failed run declined the whole literature order and sent it back unread).
      if (error?.aborted) throw error;
      let next = null;
      try { next = typeof offices.job === 'function' ? offices.job('runner', [t.runner?.provider].filter(Boolean)) : null; } catch { next = null; }
      if (!next || next.provider === t.runner?.provider) throw error;
      v = excerpt(await ask(next));
      t.runner = next;
    }
    fingerprints.add(fingerprint);
    notes.push({
      fingerprint,
      ...(fullText ? { fullText } : {}),
      title: s.title || words(v.title),
      authors: s.authors || words(v.authors),
      year: s.year || words(v.year),
      source: s.local ? '项目资料室' : new URL(s.url).hostname,
      link: s.url,
      excerpt: typeof v.quote === 'string' && v.quote.trim().length >= 8 && original.includes(v.quote.trim())
        ? v.quote.trim().slice(0, 1200) : original.slice(0, 1200),
      method: words(v.method),
      data: words(v.data),
      result: words(v.result),
      relevance: words(v.relevance),
      trust: words(v.trust),
    });
    if (vault) {
      write(
        vault,
        ['Super Agent', noteName(path.basename(folder)), '资料室', '文献-' + t.id + '.md'],
        [
          '| 标题 | 作者 | 年份 | 出处 | 链接 | 方法 | 数据 | 结果 | 和课题的关系 | 可信度 | 全文 |',
          '|---|---|---|---|---|---|---|---|---|---|---|',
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
      if (seen.has(key) || tried.has(key)) continue;
      tried.add(key);
      const count = notes.length;
      await extract(record);
      if (notes.length > count) seen.add(key);
    }
  }
  if (order.sources.length) {
    await take(order.sources.map(openSource));
    if (problems.length) throw missing('指定的文献仍有原文未能读取。' + problems[0], retryable);
  } else {
    const queries = [...new Set([order.search, order.alternative || (order.search || '').replace(/\s+AND\s+.+$/i, '').replace(/^(\w+(?:[ -]+\w+){2,})\s+\w+$/, '$1')].filter(Boolean))];
    for (const query of queries) {
      if (notes.length >= order.limit) break;
      for (const catalogue of lookup ? [lookup] : catalogues(query)) {
        if (notes.length >= order.limit) break;
        let records;
        try { records = await catalogue(query, order.limit, fetcher); }
        catch (error) { failed(error); continue; }
        await take(records, order.limit);
      }
    }
    if (!notes.length) throw missing(problems.length ? '全文或文献库暂时读不到。' + problems[0] : '没有找到符合单子范围的开放全文，请补充检索词', retryable);
  }
  const required = requiredSources(order, t);
  if (required && notes.length < required) throw missing('本单已读 ' + notes.length + ' 篇，尚缺 ' + (required - notes.length) + ' 篇可核对的原文。已保留摘录，可换检索词或补本地资料', retryable);
  return '已读 ' + notes.length + ' 篇' + (order.limit ? '（检索上限 ' + order.limit + ' 篇）' : '') + '。\n'
    + notes.map(p => p.title + ' ' + p.link + ' ' + p.result).join('\n');
}
async function readSurveySource(link) {
  let source;
  try { source = openSource(link); }
  catch (error) {
    if (['arxiv.org','doi.org','europepmc.org','pmc.ncbi.nlm.nih.gov'].includes(new URL(link).hostname)) throw error;
    return readOfficial(link);
  }
  if (source.doi) source = await openDoi(source);
  return (await readOfficial(source.download || link, 0, true)).text;
}
module.exports = { perform, search, openSource, openDoi, readSurveySource, requiredSources };
