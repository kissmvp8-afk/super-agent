'use strict';
const { safeInventoryPath } = require('./project-assets');
const { words } = require('./research-rooms');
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
async function search(query, limit, fetcher = fetch) {
  const databases = /药|临床|细胞|medic|health|clinical|biolog/i.test(query)
    ? [searchPMC, searchArxiv]
    : [searchArxiv, searchPMC];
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
    /^\[\[[^\[\]\r\n]+\.(?:md|txt|pdf)\]\]$/i.test(address) &&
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
  if (url.hostname === 'doi.org' && /^\/10\.\d{4,9}\/[a-z\d._;()/:+-]+$/i.test(url.pathname))
    return { url: url.href, doi: true };
  if (url.hostname === 'arxiv.org' && /^\/(?:pdf|abs)\/[\w./-]+$/.test(url.pathname))
    return { url: url.href, download: url.href.replace('/abs/', '/pdf/') };
  if (url.hostname === 'www.ebi.ac.uk' && /^\/europepmc\/webservices\/rest\/PMC\d+\/fullTextXML$/.test(url.pathname))
    return { url: url.href, download: url.href };
  throw Error('请提供开放获取原文，或把有权限的文献放进项目资料室');
}
async function perform({
  folder,
  t,
  vault,
  offices,
  read = readOfficial,
  lookup = search,
  allow,
  offline = false,
  persist = () => {},
}) {
  if (offline && (!t.order.sources.length || t.order.sources.some((s) => !openSource(s).local)))
    throw Error('离线时无法下载新文献，已保留这张单子');
  const sources = t.order.sources.length
    ? t.order.sources.map(openSource)
    : await lookup(t.order.search, t.order.limit);
  if (!sources.length) throw Error('没有找到符合单子范围的开放全文，请拍板方补充检索词');
  const notes = (t.papers ??= []);
  if (vault && !(await allow())) throw Error('等你批准将本单的文献和摘录写入 Obsidian');
  for (const record of sources) {
    if (notes.some((p) => p.link === record.url)) continue;
    const s = record.doi ? await openDoi(record) : record;
    const doc = s.local
      ? {
          text: (await require('./paper-sources').resolveSources({ sources: [s.url] }, [folder, vault], null)).S1 || '',
        }
      : await read(s.download, 0, true);
    const original = typeof doc === 'string' ? doc : doc.text;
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
    if (!original.trim()) throw Error('未能从开放原文取得内容');
    const raw = await offices.call(
      t.runner,
      '只按原文和单子摘录，不作科研决策。给 JSON {title,authors,year,method,data,result,relevance,trust}，不清楚的标未知。用处：' +
        t.why +
        '\n' +
        original,
      folder,
      t.source,
      '整理开放文献',
      undefined, 'draft',
    );
    const v = JSON.parse(raw.trim());
    if (!['method', 'data', 'result', 'relevance', 'trust'].every((k) => words(v[k]))) throw Error('文献摘录不完整');
    notes.push({
      ...(fullText ? { fullText } : {}),
      title: s.title || words(v.title),
      authors: s.authors || words(v.authors),
      year: s.year || words(v.year),
      source: s.local ? '项目资料室' : new URL(s.url).hostname,
      link: s.url,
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
  return notes.map((p) => p.title + ' ' + p.link + ' ' + p.result).join('\n');
}
module.exports = { perform, search, openSource, openDoi };
