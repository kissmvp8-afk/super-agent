'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { AcademicProviderRegistry, listStatus, providers, keyIds } = require('../src/survey-providers');
const { Secrets } = require('../src/secrets');
const { indexesFor, find } = require('../src/field-papers');
const { exportPrismaSLog } = require('../src/research-framing');
const { register } = require('../src/floor-actions');
const doi = '10.1234/test.article';
const issn = '1234-5679';
const name = 'Study on independent comparisons';
const json = (value, init) => Response.json(value, init);
const specimen = (id) => 'fixture-' + id + '+A9';
const publicWork = {
  DOI: doi,
  title: [name],
  author: [{ given: 'A', family: 'Lee' }],
  published: { 'date-parts': [[2025]] },
  'container-title': ['Journal'],
  'is-referenced-by-count': 4,
};
function env(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academic-registry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const shim = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      const nonce = crypto.randomBytes(12),
        cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
      return Buffer.concat([nonce, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString();
    },
  };
  const file = path.join(dir, 'keys.json'),
    secrets = new Secrets(file, shim, { platform: 'linux' });
  return { dir, file, secrets, shim };
}
function fixture(address) {
  const u = new URL(address);
  if (u.hostname === 'api.openalex.org')
    return u.pathname === '/works'
      ? json({
          meta: { count: 19 },
          results: [
            {
              display_name: name,
              publication_year: 2025,
              doi: 'https://doi.org/' + doi,
              is_retracted: false,
              authorships: [{ author: { display_name: 'A Lee' } }],
            },
          ],
        })
      : json({ display_name: 'Open journal', issn: [issn] });
  if (u.hostname === 'api.crossref.org') {
    if (u.pathname.startsWith('/journals/')) return json({ message: { title: 'Journal', ISSN: [issn] } });
    return json({ message: u.pathname === '/works' ? { 'total-results': 31, items: [publicWork] } : publicWork });
  }
  if (u.hostname === 'api.semanticscholar.org') {
    const work = {
      title: name,
      year: 2025,
      externalIds: { DOI: doi },
      authors: [{ name: 'A Lee' }],
      citationCount: 7,
    };
    return json(u.pathname.endsWith('/bulk') ? { total: 18, data: [work] } : work);
  }
  if (u.hostname === 'doaj.org')
    return u.pathname.includes('/journals/')
      ? json({ total: 1, results: [{ bibjson: { title: 'Open journal', pissn: issn } }] })
      : json({
          total: 21,
          results: [
            {
              bibjson: {
                title: name,
                year: '2025',
                identifier: [{ type: 'doi', id: doi }],
                author: [{ name: 'A Lee' }],
                journal: { title: 'Journal' },
              },
            },
          ],
        });
  if (u.hostname === 'export.arxiv.org')
    return new Response(
      '<feed><opensearch:totalResults>27</opensearch:totalResults><entry><id>https://arxiv.org/abs/2301.12345</id><published>2025-01-01</published><title>' +
        name +
        '</title><arxiv:doi>' +
        doi +
        '</arxiv:doi><author><name>A Lee</name></author></entry></feed>'
    );
  if (u.hostname === 'eutils.ncbi.nlm.nih.gov') {
    if (u.searchParams.get('db') === 'nlmcatalog') return json({ esearchresult: { count: '1', idlist: ['21'] } });
    return u.pathname.endsWith('esearch.fcgi')
      ? json({ esearchresult: { count: '15', idlist: ['21'] } })
      : json({
          result: {
            21: {
              uid: '21',
              title: name,
              pubdate: '2025 Jan',
              authors: [{ name: 'A Lee' }],
              articleids: [{ idtype: 'doi', value: doi }],
              pubtype: ['Retracted Publication'],
            },
          },
        });
  }
  if (u.hostname === 'api.clarivate.com')
    return json({
      metadata: { total: 22 },
      hits: [
        {
          title: name,
          identifiers: { doi },
          source: { publishYear: '2025', sourceTitle: 'Journal' },
          names: { authors: [{ displayName: 'A Lee' }] },
          citations: [{ db: 'WOS', count: 8 }],
        },
      ],
    });
  if (u.hostname === 'api.elsevier.com')
    return u.pathname.includes('/serial/title/')
      ? json({ 'serial-metadata-response': { entry: [{ 'dc:title': 'Journal', activeStatus: 'Inactive' }] } })
      : json({
          'search-results': {
            'opensearch:totalResults': '16',
            entry: [
              {
                'dc:title': name,
                'prism:doi': doi,
                'prism:coverDate': '2025-01-01',
                'dc:creator': 'A Lee',
                'citedby-count': '5',
              },
            ],
          },
        });
  if (u.hostname === 'ieeexploreapi.ieee.org')
    return json({
      total_records: 8,
      articles: [
        {
          title: name,
          doi,
          authors: { authors: [{ full_name: 'A Lee' }] },
          publication_year: 2025,
          citing_paper_count: 2,
        },
      ],
    });
  if (u.hostname === 'api.labs.crossref.org')
    return new Response(
      'Title,OriginalPaperDOI,OriginalPaperDate,RetractionNature,Journal,Author\r\n"Study, on comparisons",' +
        doi +
        ',12/01/2025,Retraction,Journal,A Lee\r\n"Note ""quoted""",10.1234/notice,2024,Expression of concern,Other,A Lee\r\n'
    );
  assert.fail('Unexpected database host');
}
function mockRegistry(secrets, handler = fixture) {
  let now = Date.UTC(2026, 11, 8);
  const requests = [],
    pauses = [];
  const registry = new AcademicProviderRegistry({
    secrets,
    now: () => now,
    sleep: async (ms) => {
      pauses.push(ms);
      now += ms;
    },
    fetchImpl: async (a, init) => {
      const url = new URL(a);
      requests.push({ url, h: new Headers(init.headers), redirect: init.redirect });
      return handler(a, init);
    },
  });
  return {
    registry,
    requests,
    pauses,
    advance: (ms) => {
      now += ms;
    },
  };
}
function enable(registry) {
  for (const id of Object.keys(keyIds)) registry.setKey(id, specimen(id));
  registry.setKey('scopus-elsevier', specimen('institution'), { institution: true });
}
test('十家数据源按封板规则启用，真实 Secrets 只落加密值，页面读取状态不用解密', (t) => {
  const { file, secrets, shim } = env(t),
    { registry } = mockRegistry(secrets);
  const bytes = fs.readFileSync(require.resolve('../src/data/academic-apis-spec.json'));
  assert.equal(
    crypto.createHash('sha256').update(bytes).digest('hex'),
    '984f2789295023fc24822985339c4ff58e1b1a1fd468e5cd3fa9e028fc51229a'
  );
  assert.equal(new Set(providers.map((s) => s.id)).size, 10);
  assert.deepEqual(
    listStatus(secrets)
      .filter((s) => !s.enabled)
      .map((s) => s.id)
      .sort(),
    ['ieee-xplore', 'scopus-elsevier', 'wos-clarivate']
  );
  enable(registry);
  for (const [id, slot] of Object.entries(keyIds)) assert.equal(secrets.get(slot), specimen(id));
  const status = registry.listStatus({
    has: (id) => secrets.has(id),
    get() {
      assert.fail('status decrypted a key');
    },
  });
  assert.equal(status.filter((p) => p.keyConfigured).length, 5);
  assert.ok(status.every((p) => p.enabled));
  for (const id of [...Object.keys(keyIds), 'institution'])
    for (const output of [JSON.stringify(status), fs.readFileSync(file, 'utf8')])
      assert.ok(!output.includes(specimen(id)) && !output.includes(specimen(id).slice(0, 11)));
  const removed = registry
    .removeKey('scopus-elsevier', { institution: true })
    .find((p) => p.id === 'scopus-elsevier');
  assert.equal(removed.institutionTokenConfigured, false);
  assert.equal(removed.keyConfigured, true);
  assert.equal(registry.removeKey('ieee-xplore').find((p) => p.id === 'ieee-xplore').enabled, false);
  const weak = new Secrets(file, { ...shim, getSelectedStorageBackend: () => 'basic_text' }, { platform: 'linux' });
  assert.throws(
    () => new AcademicProviderRegistry({ secrets: weak }).setKey('wos-clarivate', specimen('wos-clarivate')),
    /钥匙串/
  );
});
test('十家适配器归一化结果，凭据仅送到对应端点，真实查询参数与总命中可安全导出', async (t) => {
  const { secrets } = env(t),
    { registry, requests } = mockRegistry(secrets);
  enable(registry);
  const totals = {
    openalex: 19,
    crossref: 31,
    'semantic-scholar': 18,
    arxiv: 27,
    doaj: 21,
    'pubmed-ncbi': 15,
    'wos-clarivate': 22,
    'scopus-elsevier': 16,
    'ieee-xplore': 8,
  };
  for (const p of providers) {
    const index = requests.length,
      q = p.id === 'retraction-watch' ? doi : 'comparisons';
    const rows = await registry.search(p.id, q, { limit: 6, since: 2022 });
    assert.equal(rows.length, 1, p.id);
    const row = rows[0];
    assert.equal(row.doi, doi, p.id);
    assert.equal(row.year, 2025, p.id);
    assert.equal(row.sourceProvider, p.id);
    assert.deepEqual(row.authors, ['A Lee'], p.id);
    if (!p.supports.citations) assert.equal(row.citations, null, p.id);
    if (p.id === 'pubmed-ncbi' || p.id === 'retraction-watch') assert.equal(row.retracted, true);
    if (Object.hasOwn(totals, p.id)) assert.equal(rows.searchDetail.totalHits, totals[p.id], p.id);
    const calls = requests.slice(index);
    assert.equal(calls.length, p.id === 'pubmed-ncbi' ? 2 : 1, p.id);
    const { url } = calls[0];
    if (p.id === 'openalex') assert.equal(url.searchParams.get('filter'), 'from_publication_date:2022-01-01');
    if (p.id === 'crossref') assert.equal(url.searchParams.get('query.bibliographic'), q);
    if (p.id === 'doaj') assert.match(decodeURIComponent(url.pathname), /comparisons AND bibjson.year:>=2022/);
    if (p.id === 'pubmed-ncbi') assert.equal(url.searchParams.get('term'), q);
    if (p.id === 'wos-clarivate') assert.match(url.searchParams.get('q'), /TS=\(comparisons\).*2022/);
    if (p.id === 'scopus-elsevier') assert.equal(url.searchParams.get('query'), 'TITLE-ABS-KEY(comparisons)');
    if (p.id === 'ieee-xplore') assert.equal(url.searchParams.get('querytext'), q);
    const expected = {
      'wos-clarivate': 'x-apikey',
      'scopus-elsevier': 'x-els-apikey',
      'semantic-scholar': 'x-api-key',
    };
    for (const { url, h, redirect } of calls) {
      assert.equal(url.origin, new URL(p.baseUrl).origin);
      if (expected[p.id]) assert.equal(h.get(expected[p.id]), specimen(p.id));
      if (p.id === 'scopus-elsevier') assert.equal(h.get('x-els-insttoken'), specimen('institution'));
      if (p.id === 'ieee-xplore' || p.id === 'pubmed-ncbi')
        assert.equal(url.searchParams.get(p.id === 'ieee-xplore' ? 'apikey' : 'api_key'), specimen(p.id));
      if (keyIds[p.id]) assert.equal(redirect, 'error');
      const sent = decodeURIComponent(url.href) + ' ' + JSON.stringify([...h]);
      for (const id of Object.keys(keyIds).filter((id) => id !== p.id))
        assert.ok(!sent.includes(specimen(id)), p.id);
    }
    assert.doesNotMatch(JSON.stringify(rows.searchDetail), /fixture-|"(?:api_key|apikey|x-els-insttoken)"\s*:/i);
  }
  const logs = [];
  await find({
    queries: ['comparisons'],
    indexes: { ieee: registry.indexes().ieee },
    fetcher: fixture,
    since: 2022,
    onSearch: (e) => logs.push(e),
  });
  const exported = exportPrismaSLog({ prismaSearch: logs });
  assert.equal(logs[0].totalHits, 8);
  assert.equal(logs[0].retrieved, 1);
  assert.doesNotMatch([...exported.values()].join('\n'), /fixture-|apikey=|api_key=/i);
});
test('未配付费 Key 的调研降级到免费索引，NCBI 与 S2 的 Key 可选', async (t) => {
  const { registry, requests } = mockRegistry(env(t).secrets),
    indexes = indexesFor({ academic: registry });
  for (const id of ['wos-clarivate', 'scopus-elsevier', 'ieee']) assert.ok(!indexes[id]);
  assert.ok(indexes.openalex && indexes.pubmed && indexes.semanticscholar);
  await assert.rejects(registry.search('wos-clarivate', 'test'), (e) => e.code === 'missing_key');
  assert.equal(requests.length, 0);
  const rows = await registry.searchAvailable(['wos-clarivate', 'ieee-xplore'], 'test');
  assert.deepEqual(
    rows.map((p) => p.sourceProvider),
    ['openalex', 'crossref']
  );
  await registry.search('pubmed-ncbi', 'test');
  await registry.search('semantic-scholar', 'test');
  assert.ok(requests.every((r) => !r.url.searchParams.has('api_key') && !r.h.has('x-api-key')));
});
test('服务器错误、回显字段及损坏响应体的诊断不包含请求 URL 或 Key', async (t) => {
  const { secrets } = env(t),
    key = specimen('ieee-xplore');
  let mode = '500';
  const { registry } = mockRegistry(secrets, (_url) => {
    if (mode === '500') return new Response('apikey=' + key, { status: 500 });
    if (mode === 'throw') throw Error('remote ' + _url + ' api_key=' + key);
    if (mode === 'invalid') return new Response('bad response ' + key);
    return json({
      articles: [
        {
          title: 'sample ' + key + ' ' + encodeURIComponent(key),
          doi,
          url: 'https://example.org/?api_key=' + key,
          html_url: 'https://example.org/p?apikey=' + encodeURIComponent(key) + '&page=2',
        },
      ],
    });
  });
  registry.setKey('ieee-xplore', key);
  for (mode of ['500', 'throw', 'invalid'])
    await assert.rejects(registry.search('ieee-xplore', 'test'), (e) => {
      assert.doesNotMatch(e.message + ' ' + JSON.stringify(e), /fixture-|https?:|api_?key=/i);
      return !!e.code;
    });
  mode = 'valid';
  const rows = await registry.search('ieee-xplore', 'test');
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /fixture-|api_?key=/i);
  await assert.rejects(registry.search('ieee-xplore', 'text ' + key), /凭据/);
});
test('动态及固定限频、Retry-After 和中止不会向来源持续重试', async (t) => {
  const { secrets } = env(t);
  let mode = 'good';
  const { registry, requests, pauses, advance } = mockRegistry(secrets, (a) => {
    if (mode === 'limited') return new Response('', { status: 429, headers: { 'Retry-After': '4' } });
    if (new URL(a).host === 'api.crossref.org')
      return json(
        { message: { items: [] } },
        { headers: { 'X-Rate-Limit-Interval': '1s', 'X-Rate-Limit-Limit': '4' } }
      );
    return fixture(a);
  });
  await Promise.all([registry.search('openalex', 'a'), registry.search('openalex', 'b')]);
  assert.ok(pauses.includes(100));
  await registry.search('crossref', 'a');
  await registry.search('crossref', 'b');
  assert.ok(pauses.includes(250));
  mode = 'limited';
  await assert.rejects(registry.search('openalex', 'c'), (e) => e.code === 'rate_limited');
  const n = requests.length;
  await assert.rejects(registry.search('openalex', 'd'), (e) => e.code === 'rate_limited');
  assert.equal(requests.length, n);
  mode = 'good';
  advance(4000);
  await registry.search('openalex', 'e');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(registry.search('openalex', 'f', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(requests.length, n + 1);
});
test('DOI 必须精确匹配，撤稿与目录在录状态依来源证据表达', async (t) => {
  const { registry, requests } = mockRegistry(env(t).secrets);
  enable(registry);
  for (const p of providers.filter((p) => p.supports.doiLookup)) {
    assert.equal((await registry.lookupDoi(p.id, 'https://doi.org/' + doi))?.doi, doi, p.id);
    assert.equal(await registry.lookupDoi(p.id, '10.1234/not-listed'), null, p.id);
  }
  assert.equal((await registry.retractionStatus(doi)).retracted, true);
  assert.equal((await registry.retractionStatus('10.1234/notice')).retracted, null);
  assert.equal((await registry.retractionStatus('10.1234/unseen')).retracted, null);
  assert.equal(requests.filter((r) => r.url.host === 'api.labs.crossref.org').length, 1);
  for (const [id, status] of [
    ['doaj', true],
    ['pubmed-ncbi', true],
    ['openalex', null],
    ['crossref', null],
    ['wos-clarivate', null],
    ['scopus-elsevier', false],
    ['ieee-xplore', null],
  ]) {
    assert.equal((await registry.lookupIssn(id, issn)).indexed, status, id);
  }
});
test('桌面 IPC 只返回凭据状态，在当前项目导出匿名预注册和真实的调研日志', async (t) => {
  const { dir, secrets } = env(t),
    handlers = new Map(),
    opened = [];
  let folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const app = register({
    dataDir: dir,
    handle: (k, fn) => handlers.set(k, fn),
    projectInfo: () => ({ folder }),
    credentials: secrets,
    fetcher: fixture,
    openArtifact: async (target) => opened.push(target),
    settings: { roles: {}, projects: [], notesVault: () => null },
    agents: () => [],
    send() {},
    notify() {},
  });
  const call = (k, ...args) => handlers.get(k)(...args);
  const survey = 'review',
    study = 'study';
  const [sf, rf] = app.floors.add(folder, [{ template: 'survey' }, { template: 'research' }]);
  app.floors.assign(folder, sf, survey);
  app.floors.assign(folder, rf, study);
  app.documents.create(folder, survey, 'survey', '调研示例');
  const s = app.research.create(study, folder, '预注册示例');
  s.roadmap = { by: 'claude', goal: s.goal, thresholds: [] };
  app.research.save(s);
  assert.equal((await call('academic-keys:status')).length, 10);
  for (const output of [
    await call('academic-keys:set', 'ieee-xplore', specimen('ieee-xplore')),
    await call('academic-keys:status'),
  ])
    assert.doesNotMatch(JSON.stringify(output), /fixture-/);
  assert.equal(
    (await call('survey:verify-source', survey, { kind: 'doi', provider: 'crossref', value: doi })).doi,
    doi
  );
  const legacy = app.documents.get(survey);
  legacy.prismaSearch = [
    { database: 'ieee', query: 'legacy ' + specimen('ieee-xplore'), status: 'searched', retrieved: 0 },
  ];
  app.documents.save(legacy);
  const privatePlan = app.research.get(study);
  privatePlan.roadmap.notes = '用户输入的凭据 ' + encodeURIComponent(specimen('ieee-xplore'));
  app.research.save(privatePlan);
  await call('survey:framing-update', survey, { status: 'skipped', reason: '探索性检索' });
  await call('survey:export-prisma-s', survey);
  assert.deepEqual(fs.readdirSync(opened[0]).sort(), ['prisma-s-search-log.json', 'prisma-s-search-log.md']);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(opened[0], 'prisma-s-search-log.json'))).framing.reason,
    '探索性检索'
  );
  const v = await call('research:power-calc', study, {
    kind: 'two-sample-mean',
    effectSize: 0.5,
    dropoutRate: 0.1,
  });
  assert.equal(v.methodology.audit.power.result.totalWithDropout, 140);
  const exported = await call('research:export-prereg', study, { anonymous: true });
  assert.deepEqual(exported.files.sort(), ['preregistration-osf.md', 'preregistration.json']);
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(path.join(opened[1], 'preregistration.json')).mode & 0o222, 0);
  assert.ok(JSON.parse(fs.readFileSync(path.join(opened[1], 'preregistration.json'))).anonymous);
  for (const folder of opened)
    for (const file of fs.readdirSync(folder))
      assert.doesNotMatch(fs.readFileSync(path.join(folder, file), 'utf8'), /fixture-ieee/);
  await call('academic-keys:remove', 'ieee-xplore');
  assert.equal((await call('academic-keys:status')).find((p) => p.id === 'ieee-xplore').keyConfigured, false);
  folder = path.join(dir, 'other');
  for (const [key, args] of [
    ['research:export-prereg', [study, {}]],
    ['survey:export-prisma-s', [survey]],
    ['survey:verify-source', [survey, { kind: 'doi', provider: 'crossref', value: doi }]],
  ])
    await assert.rejects(call(key, ...args));
  assert.equal(opened.length, 2);
});
