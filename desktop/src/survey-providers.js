'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const { providers } = require('./data/academic-apis-spec.json');
const { cleanText, cleanRecord } = require('./research-design-export');
const { classifyFetchError } = require('./survey-sources');
const specs = new Map(providers.map((p) => [p.id, p]));
const keyIds = {
  'wos-clarivate': 'academic-wos',
  'scopus-elsevier': 'academic-scopus',
  'ieee-xplore': 'academic-ieee',
  'pubmed-ncbi': 'academic-ncbi',
  'semantic-scholar': 'academic-s2',
};
const aliases = { 'semantic-scholar': 'semanticscholar', 'ieee-xplore': 'ieee', 'pubmed-ncbi': 'pubmed' };
const byAlias = new Map(providers.map((p) => [aliases[p.id] || p.id, p.id]));
const count = (x) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);
const first = (v) => (Array.isArray(v) ? v[0] : v);
function listStatus(secrets) {
  return providers.map((p) => {
    const keyConfigured =
      !!keyIds[p.id] && !!(secrets?.has(keyIds[p.id]) || (p.id === 'ieee-xplore' && secrets?.has('papers-ieee')));
    return {
      ...p,
      keySupported: !!keyIds[p.id],
      keyConfigured,
      enabled: !p.keyRequired || keyConfigured,
      ...(p.id === 'scopus-elsevier'
        ? { institutionTokenConfigured: !!secrets?.has('academic-scopus-insttoken') }
        : {}),
    };
  });
}
class ProviderError extends Error {}
function diagnostic(id, status, kind) {
  const d = kind
    ? {
        kind,
        label: {
          missing_key: '请先在论文库设置中配置钥匙',
          keychain_locked: '系统钥匙串暂不可用，可解锁或使用免费数据源',
          invalid_response: '返回数据格式无效',
          network: '网络请求未完成',
          unsupported: '此来源不支持该查询',
        }[kind],
      }
    : classifyFetchError(null, status);
  const error = new ProviderError(specs.get(id).name + ' · ' + d.label + (status ? '（HTTP ' + status + '）' : ''));
  return Object.assign(error, {
    code: d.kind,
    diagnosis: d,
    stopIndex:
      d.kind === 'keychain_locked' ||
      d.kind === 'missing_key' ||
      status === 401 ||
      status === 403 ||
      status === 429,
    status,
  });
}
function csvRows(text) {
  const rows = [];
  let row = [],
    cell = '',
    quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === ',' && !quoted) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' && !quoted) {
      row.push(cell.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell.replace(/\r$/, ''));
    rows.push(row);
  }
  const header = rows.shift() || [];
  if (!header.includes('OriginalPaperDOI')) throw Error('缺少撤稿数据表头');
  return rows.map((cells) => Object.fromEntries(header.map((k, i) => [k, cells[i] || ''])));
}
function normalized(p, id, keys) {
  const safe = (s) => {
    let value = String(s ?? '');
    for (const key of keys.filter(Boolean)) {
      for (const literal of [key, encodeURIComponent(key), new URLSearchParams({ k: key }).toString().slice(2)])
        value = value.replaceAll(literal, '[REDACTED]');
    }
    return cleanText(value);
  };
  const url = (v) => {
    try {
      const u = new URL(safe(v));
      if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return '';
      for (const k of [...u.searchParams.keys()]) if (/token|api.?key|insttoken/i.test(k)) u.searchParams.delete(k);
      return safe(u.href);
    } catch {
      return '';
    }
  };
  const doi =
    safe(p.doi)
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
      .toLowerCase() || null;
  const authors = Array.isArray(p.authors) ? p.authors : String(p.authors || '').split('、');
  return {
    title: safe(p.title),
    authors: authors.filter(Boolean).map(safe),
    year: count(p.year),
    venue: safe(p.venue),
    doi,
    url: url(p.link || p.url) || (doi ? url('https://doi.org/' + doi) : ''),
    citations: specs.get(id).supports.citations ? count(p.citations ?? p.cites) : null,
    retracted: typeof p.retracted === 'boolean' ? p.retracted : null,
    sourceProvider: id,
    abstract: safe(p.abstract),
    pdf: url(p.pdf) || null,
    arxiv: p.arxiv ? safe(p.arxiv) : null,
  };
}
function crossrefWork(w) {
  return {
    title: first(w.title),
    authors: (w.author || []).map((a) => a.name || [a.given, a.family].filter(Boolean).join(' ')),
    year: (w.published || w.issued)?.['date-parts']?.[0]?.[0],
    venue: first(w['container-title']),
    doi: w.DOI,
    link: w.URL,
    cites: w['is-referenced-by-count'],
    abstract: String(w.abstract || '').replace(/<[^>]+>/g, ' '),
    pdf: w.link?.find((l) => l['content-type'] === 'application/pdf')?.URL,
  };
}
class AcademicProviderRegistry {
  constructor({
    secrets = null,
    fetchImpl = fetch,
    now = Date.now,
    sleep = (ms, signal) => delay(ms, undefined, { signal }),
  } = {}) {
    Object.assign(this, { secrets, fetchImpl, now, sleep });
    this.queues = new Map();
    this.next = new Map();
    this.blocked = new Map();
    this.watch = null;
  }
  listStatus(secrets = this.secrets) {
    return listStatus(secrets);
  }
  // Used in the main process when queries, a historic log or free-text design are about to leave their source.
  // Taking a snapshot keeps keychain reads out of the per-paper loop.
  scrubber({ forExport = false } = {}) {
    const privateTerms = [];
    for (const slot of [...Object.values(keyIds), 'academic-scopus-insttoken', 'papers-ieee']) {
      if (!this.secrets?.has?.(slot)) continue;
      let key;
      try {
        key = this.secrets.get(slot);
      } catch {
        if (forExport) throw Error('系统钥匙串暂不可用，解锁后可核对并导出文稿');
        continue;
      }
      if (key) privateTerms.push(key, encodeURIComponent(key), new URLSearchParams({ k: key }).toString().slice(2));
    }
    return (value) => cleanRecord(value, { extraSensitive: privateTerms });
  }
  setKey(id, value, { institution = false } = {}) {
    const slot = institution && id === 'scopus-elsevier' ? 'academic-scopus-insttoken' : !institution && keyIds[id];
    if (!slot || !Object.hasOwn(keyIds, id) || !this.secrets) throw Error('此来源没有可用的钥匙串槽位');
    this.secrets.set(slot, value);
    return this.listStatus();
  }
  removeKey(id, { institution = false } = {}) {
    const slot = institution && id === 'scopus-elsevier' ? 'academic-scopus-insttoken' : !institution && keyIds[id];
    if (!slot || !Object.hasOwn(keyIds, id) || !this.secrets) throw Error('无效的凭据类型');
    this.secrets.remove(slot);
    if (id === 'ieee-xplore') this.secrets.remove('papers-ieee');
    return this.listStatus();
  }
  context(id, opts) {
    const p = specs.get(id);
    if (!p) throw Error('未知学术数据源');
    const vault = opts.secrets || this.secrets;
    let key, inst;
    try {
      key = keyIds[id] && (vault?.get(keyIds[id]) || (id === 'ieee-xplore' ? vault?.get('papers-ieee') : null));
      inst = id === 'scopus-elsevier' && key ? vault?.get('academic-scopus-insttoken') : null;
    } catch {
      if (p.keyRequired) throw diagnostic(id, null, 'keychain_locked');
      key = null;
    }
    if (p.keyRequired && !key) throw diagnostic(id, null, 'missing_key');
    const fetchImpl = opts.fetchImpl || this.fetchImpl,
      signal = opts.signal;
    const fetcher = async (address, init = {}) => {
      const u = new URL(address),
        headers = new Headers(init.headers || {});
      if (u.origin !== new URL(p.baseUrl).origin) throw diagnostic(id, null, 'network');
      headers.set('User-Agent', 'Super-Agent academic search');
      headers.set('Accept', headers.get('Accept') || '*/*');
      if (opts.trace) {
        const publicParams = {};
        for (const [k, v] of u.searchParams)
          if (
            [
              'q',
              'query',
              'query.bibliographic',
              'search',
              'search_query',
              'querytext',
              'term',
              'filter',
              'year',
              'from',
              'mindate',
              'maxdate',
              'start_year',
              'date',
              'db',
              'retmax',
              'max_results',
              'rows',
              'count',
              'per-page',
              'pageSize',
              'limit',
              'max_records',
              'rows',
              'page',
              'start',
              'id',
              'retmode',
              'datetype',
              'sort',
              'sortBy',
              'fields',
              'doi',
              'issn',
            ].includes(k)
          )
            publicParams[k] = normalized({ title: v }, id, [key, inst]).title;
        opts.trace.requests.push({
          resource: normalized({ title: decodeURI(u.pathname) }, id, [key, inst]).title,
          params: publicParams,
        });
      }
      if (key) {
        const name = p.authHeaderOrParam.match(/^[a-z_-]+/i)[0];
        if (['ieee-xplore', 'pubmed-ncbi'].includes(id)) u.searchParams.set(name, key);
        else headers.set(name, key);
        if (inst) headers.set('X-ELS-Insttoken', inst);
      }
      const signals = [signal, init.signal, AbortSignal.timeout(20000)].filter(Boolean),
        active = AbortSignal.any(signals);
      const perform = async () => {
        try {
          active.throwIfAborted();
          if ((this.blocked.get(id) || 0) > this.now()) throw diagnostic(id, 429);
          const wait = (this.next.get(id) || 0) - this.now();
          if (wait > 0) await this.sleep(wait, active);
          active.throwIfAborted();
          const rps = (key && p.rateLimit.keyRps) || p.rateLimit.freeRps;
          if (rps) this.next.set(id, this.now() + 1000 / rps);
          const res = await fetchImpl(u.href, {
            ...init,
            headers: Object.fromEntries(headers),
            redirect: key ? 'error' : 'follow',
            signal: active,
          });
          const h = (name) => res.headers?.get?.(name);
          const interval = /^([\d.]+)s?$/i.exec(h('x-rate-limit-interval') || ''),
            limit = Number(h('x-rate-limit-limit'));
          if (interval && limit > 0) this.next.set(id, this.now() + (Number(interval[1]) * 1000) / limit);
          const retry = h('retry-after');
          if (res.status === 429 && retry)
            this.blocked.set(
              id,
              /^\d+(?:\.\d+)?$/.test(retry) ? this.now() + Number(retry) * 1000 : Date.parse(retry)
            );
          const reset = Number(h('x-ratelimit-reset'));
          if (h('x-ratelimit-remaining') === '0' && reset > 0) this.blocked.set(id, reset * 1000);
          if (!res.ok) throw diagnostic(id, res.status);
          return res;
        } catch (e) {
          if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
          if (e instanceof ProviderError) throw e;
          throw diagnostic(id, null, 'network');
        }
      };
      const request = (this.queues.get(id) || Promise.resolve()).then(perform);
      this.queues.set(
        id,
        request.then(
          () => {},
          () => {}
        )
      );
      return request;
    };
    return { p, fetcher, keys: [key, inst] };
  }
  async search(id, query, opts = {}) {
    const trace = { requests: [], totalHits: null };
    const { p, fetcher, keys } = this.context(id, { ...opts, trace });
    const q = String(query || '').trim();
    if (!q) throw Error('请填写检索式');
    if (keys.filter(Boolean).some((key) => q.includes(key))) throw Error('检索式包含访问凭据');
    const n = Math.min(p.maxPageSize ?? Infinity, Math.max(1, Math.trunc(opts.limit || 20))),
      since = opts.since ?? 0;
    if (!Number.isSafeInteger(n) || !Number.isInteger(since) || since < 0 || since > 9999)
      throw Error('检索年份或数量无效');
    const request = async (endpoint, params = {}) => {
      const u = new URL(endpoint);
      for (const [k, v] of Object.entries(params))
        if (v !== null && v !== undefined) u.searchParams.set(k, String(v));
      const data = await (await fetcher(u.href)).json();
      trace.totalHits = count(
        data.meta?.count ??
          data.total ??
          data.total_records ??
          data.metadata?.total ??
          data.message?.['total-results'] ??
          data['search-results']?.['opensearch:totalResults']
      );
      return data;
    };
    let rows;
    try {
      const field = require('./field-papers');
      if (['arxiv', 'doaj', 'openalex', 'semantic-scholar', 'pubmed-ncbi', 'ieee-xplore'].includes(id)) {
        if (id === 'ieee-xplore') {
          const data = await request(p.baseUrl, {
            [opts.doiQuery ? 'doi' : opts.issnQuery ? 'issn' : 'querytext']: q,
            max_records: n,
            start_year: since || null,
          });
          rows = (data.articles || []).map((a) => ({
            title: a.title,
            authors: a.authors?.authors?.map((x) => x.full_name),
            year: a.publication_year,
            venue: a.publication_title,
            doi: a.doi,
            link: a.html_url,
            cites: a.citing_paper_count,
            abstract: a.abstract,
            pdf: /open/i.test(a.access_type || a.accessType || '') ? a.pdf_url : null,
          }));
        } else if (id === 'openalex') {
          const data = await request(p.baseUrl + '/works', {
            search: opts.doiQuery ? null : q,
            filter: opts.doiQuery ? 'doi:' + q : since ? 'from_publication_date:' + since + '-01-01' : null,
            'per-page': n,
          });
          rows = (data.results || []).map((w) => ({
            title: w.display_name || w.title,
            authors: w.authorships?.map((a) => a.author?.display_name),
            year: w.publication_year,
            venue: w.primary_location?.source?.display_name,
            doi: w.doi,
            link: w.doi || w.id,
            cites: w.cited_by_count,
            retracted: w.is_retracted,
            abstract: field.abstractFrom(w.abstract_inverted_index),
            pdf: w.best_oa_location?.pdf_url,
          }));
        } else if (id === 'semantic-scholar') {
          if (opts.doiQuery) {
            const work = await request(p.baseUrl + '/paper/DOI:' + encodeURIComponent(q), {
              fields: 'title,year,authors,abstract,citationCount,openAccessPdf,externalIds,url,venue',
            });
            rows = [
              {
                ...work,
                authors: work.authors?.map((a) => a.name),
                doi: work.externalIds?.DOI,
                cites: work.citationCount,
                link: work.url,
                pdf: work.openAccessPdf?.url,
              },
            ];
          } else {
            const data = await request(p.baseUrl + '/paper/search/bulk', {
              query: q,
              year: since ? since + '-' : null,
              fields: 'title,year,authors,abstract,citationCount,openAccessPdf,externalIds,url,venue',
            });
            rows = (data.data || []).map((w) => ({
              title: w.title,
              authors: w.authors?.map((a) => a.name),
              year: w.year,
              venue: w.venue,
              doi: w.externalIds?.DOI,
              arxiv: w.externalIds?.ArXiv,
              link: w.url,
              cites: w.citationCount,
              abstract: w.abstract,
              pdf: w.openAccessPdf?.url,
            }));
          }
        } else
          rows = await field.INDEXES[aliases[id] || id](q, n, since, fetcher, opts.signal, (value) => {
            trace.totalHits = count(value);
          });
      } else if (id === 'crossref') {
        rows = (
          (
            await request(p.baseUrl + '/works', {
              'query.bibliographic': q,
              rows: n,
              filter: since ? 'from-pub-date:' + since + '-01-01' : null,
            })
          ).message?.items || []
        ).map(crossrefWork);
      } else if (id === 'wos-clarivate') {
        const data = await request(p.baseUrl + '/documents', {
          q: opts.fieldQuery
            ? q
            : 'TS=(' +
              q +
              ')' +
              (since ? ' AND PY=(' + since + '-' + new Date(this.now()).getUTCFullYear() + ')' : ''),
          limit: n,
          page: 1,
        });
        rows = (data.hits || []).map((w) => ({
          title: w.title,
          authors: w.names?.authors?.map((a) => a.displayName),
          year: w.source?.publishYear,
          venue: w.source?.sourceTitle,
          doi: w.identifiers?.doi,
          link: w.links?.record,
          cites: w.citations?.find((c) => c.db === 'WOS')?.count || w.citations?.[0]?.count,
        }));
      } else if (id === 'scopus-elsevier') {
        const data = await request(p.baseUrl, {
          query: opts.fieldQuery ? q : 'TITLE-ABS-KEY(' + q + ')',
          count: n,
          date: since ? since + '-' + new Date(this.now()).getUTCFullYear() : null,
        });
        rows = (data['search-results']?.entry || [])
          .filter((w) => !w.error)
          .map((w) => ({
            title: w['dc:title'],
            authors: w.author?.map((a) => a.authname) || [w['dc:creator']],
            year: w['prism:coverDate']?.slice(0, 4),
            venue: w['prism:publicationName'],
            doi: w['prism:doi'],
            link: w.link?.find((l) => l['@ref'] === 'scopus')?.['@href'],
            cites: w.citedby_count ?? w['citedby-count'],
          }));
      } else if (id === 'retraction-watch') {
        if (!this.watch || this.now() - this.watch.at > 86400000) {
          const csv = await (await fetcher(p.baseUrl)).text();
          this.watch = { at: this.now(), rows: csvRows(csv) };
        }
        const term = q.toLowerCase();
        const matches = this.watch.rows.filter(
          (r) =>
            (r.OriginalPaperDOI.toLowerCase() === term || (r.Title || '').toLowerCase().includes(term)) &&
            (!since || Number(String(r.OriginalPaperDate || '').match(/\b(?:19|20)\d{2}\b/)?.[0]) >= since)
        );
        trace.totalHits = matches.length;
        rows = matches.slice(0, n).map((r) => ({
          title: r.Title,
          authors: String(r.Author || '').split(';'),
          venue: r.Journal,
          doi: r.OriginalPaperDOI,
          year: (r.OriginalPaperDate || '').match(/\b(?:19|20)\d{2}\b/)?.[0],
          retracted: /^retraction$/i.test(r.RetractionNature) ? true : null,
        }));
      }
      const results = rows
        .slice(0, n)
        .map((w) => normalized(w, id, keys))
        .filter((w) => w.title || w.doi);
      Object.defineProperty(results, 'searchDetail', { value: trace });
      return results;
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (opts.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      throw diagnostic(id, null, 'invalid_response');
    }
  }
  async lookupDoi(id, value, opts = {}) {
    const doi = String(value)
      .trim()
      .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
      .toLowerCase();
    if (!/^10\.\d{4,9}\/[^\s]+$/i.test(doi)) throw Error('DOI 格式无效');
    const spec = specs.get(id);
    if (!spec?.supports.doiLookup) throw Error('该来源不支持 DOI 核验');
    if (id === 'crossref') {
      const { p, fetcher, keys } = this.context(id, opts);
      try {
        const w = (await (await fetcher(p.baseUrl + '/works/' + encodeURIComponent(doi))).json()).message;
        return w?.DOI?.toLowerCase() === doi ? normalized(crossrefWork(w), id, keys) : null;
      } catch (e) {
        if (e instanceof ProviderError && e.status === 404) return null;
        if (e instanceof ProviderError) throw e;
        if (opts.signal?.aborted) throw new DOMException('已取消', 'AbortError');
        throw diagnostic(id, null, 'invalid_response');
      }
    }
    const query =
      id === 'wos-clarivate'
        ? 'DO=(' + doi + ')'
        : id === 'scopus-elsevier'
          ? 'DOI(' + doi + ')'
          : id === 'pubmed-ncbi'
            ? doi + '[AID]'
            : id === 'doaj'
              ? 'doi:"' + doi + '"'
              : doi;
    try {
      const rows = await this.search(id, query, { ...opts, fieldQuery: true, doiQuery: true });
      return rows.find((r) => r.doi === doi && r.retracted === true) || rows.find((r) => r.doi === doi) || null;
    } catch (e) {
      if (e instanceof ProviderError && e.status === 404) return null;
      throw e;
    }
  }
  async lookupIssn(id, value, opts = {}) {
    const issn = String(value).trim().toUpperCase();
    if (!/^\d{4}-\d{3}[\dX]$/.test(issn)) throw Error('ISSN 格式无效');
    const { p, fetcher, keys } = this.context(id, opts);
    if (!p.supports.issnLookup) throw diagnostic(id, null, 'unsupported');
    let url;
    if (id === 'doaj') url = p.baseUrl + '/search/journals/' + encodeURIComponent('issn:' + issn);
    if (id === 'openalex') url = p.baseUrl + '/sources/issn:' + issn;
    if (id === 'crossref') url = p.baseUrl + '/journals/' + issn;
    if (id === 'scopus-elsevier') url = new URL('/content/serial/title/issn/' + issn, p.baseUrl).href;
    if (id === 'pubmed-ncbi')
      url =
        p.baseUrl +
        '/esearch.fcgi?' +
        new URLSearchParams({
          db: 'nlmcatalog',
          term: issn + '[ISSN] AND currentlyindexed[All Fields]',
          retmode: 'json',
        });
    try {
      if (url) {
        const data = await (await fetcher(url)).json();
        if (id === 'pubmed-ncbi')
          return {
            issn,
            sourceProvider: id,
            indexed: count(data.esearchresult?.count) !== null ? Number(data.esearchresult.count) > 0 : null,
            catalog: 'MEDLINE',
          };
        if (id === 'scopus-elsevier') {
          const item = data['serial-metadata-response']?.entry?.[0];
          return {
            issn,
            sourceProvider: id,
            title: normalized({ title: item?.['dc:title'] }, id, keys).title || null,
            indexed: /^(active|1)$/i.test(item?.activeStatus)
              ? true
              : /^(inactive|0)$/i.test(item?.activeStatus)
                ? false
                : null,
          };
        }
        const journal =
          id === 'doaj'
            ? data.results
                ?.map((row) => row.bibjson)
                .find((item) =>
                  [item?.pissn, item?.eissn, ...(item?.identifier || []).map((x) => x.id)].includes(issn)
                )
            : id === 'crossref'
              ? data.message
              : data;
        return {
          issn,
          sourceProvider: id,
          title: journal ? normalized({ title: journal.title || journal.display_name }, id, keys).title : null,
          indexed:
            id === 'doaj'
              ? journal
                ? true
                : Array.isArray(data.results) && data.results.length === 0
                  ? false
                  : null
              : null,
        };
      }
      const query =
        id === 'wos-clarivate'
          ? 'IS=(' + issn + ')'
          : id === 'scopus-elsevier'
            ? 'ISSN(' + issn + ')'
            : id === 'pubmed-ncbi'
              ? issn + '[ISSN]'
              : issn;
      const records = await this.search(id, query, { ...opts, fieldQuery: true, issnQuery: true });
      return {
        issn,
        sourceProvider: id,
        records,
        indexed: null,
        note: '检索命中仅作线索，期刊当前收录状态须在该库目录核对',
      };
    } catch (e) {
      if (e instanceof ProviderError && e.status === 404)
        return { issn, sourceProvider: id, title: null, indexed: null };
      if (e instanceof ProviderError) throw e;
      if (opts.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      throw diagnostic(id, null, 'invalid_response');
    }
  }
  async retractionStatus(doi, opts = {}) {
    const hit = await this.lookupDoi('retraction-watch', doi, opts);
    return { doi, sourceProvider: 'retraction-watch', retracted: hit?.retracted ?? null };
  }
  async searchAvailable(ids, query, options = {}) {
    const enabled = new Set(
      this.listStatus(options.secrets)
        .filter((p) => p.enabled)
        .map((p) => p.id)
    );
    const selected = ids.filter((id) => enabled.has(id)),
      result = [];
    const sources = selected.length ? selected : ['openalex', 'crossref'];
    for (const id of sources) {
      try {
        result.push(...(await this.search(id, query, options)));
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (!e.diagnosis) throw e;
      }
    }
    return result;
  }
  indexes() {
    return Object.fromEntries(
      this.listStatus()
        .filter((p) => p.enabled && p.id !== 'retraction-watch')
        .map((p) => [
          aliases[p.id] || p.id,
          async (q, n, from, fetchImpl, signal) => {
            const rows = await this.search(p.id, q, { limit: n, since: from, fetchImpl, signal });
            const results = rows.map((r) => ({
              ...r,
              link: r.url,
              authors: r.authors.join('、'),
              cites: r.citations ?? 0,
            }));
            Object.defineProperty(results, 'searchDetail', { value: rows.searchDetail });
            return results;
          },
        ])
    );
  }
}
module.exports = { AcademicProviderRegistry, listStatus, providers, keyIds, byAlias };
