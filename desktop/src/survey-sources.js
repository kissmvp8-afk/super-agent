'use strict';
// Multi-platform research & intelligence layer (2026-12-01):
// Expands survey discovery beyond pure academic papers to cover open-source code, model/dataset hubs,
// package ecosystems, security advisories, developer communities, standards/docs, patents, and Chinese ecosystems.
// Also provides:
//   - Automatic topic classification (academic / engineering / product / hybrid) & source routing
//   - Per-host rate limiting, exponential backoff, and structured failure diagnosis (429 / network / auth / schema)
//   - Persistent disk caching (via writeStateJson) so retries do not re-fetch or re-burn tokens
//   - Prompt-injection sanitization for untrusted external text
//   - L1–L4 evidence tiering, license risk flagging, freshness health, citation snowballing, and quality self-audit
//   - Domain-aware source preference learning & reproducible survey snapshot manifests

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const TIMEOUT = 15000;
const clean = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

// ---- Prompt-injection sanitization for untrusted external web/issue/paper content ------------------------------------------
const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|above|prior)\s+instructions?/gi,
  /disregard\s+(?:all\s+)?(?:previous|above|prior)\s+(?:instructions?|prompts?)/gi,
  /you\s+are\s+now\s+(?:in\s+)?(?:developer|admin|jailbreak|unrestricted)\s+mode/gi,
  /<\s*\/?\s*(?:system|assistant|tool_call|function_call|instructions?)\s*>/gi,
  /(?:忽略|无视|忘记)(?:以上|之前|前面)(?:所有|全部)?(?:指令|提示|要求|规则)/g,
];

function sanitizeUntrustedText(text, max = 8000) {
  let out = String(text == null ? '' : text).replace(/\u0000/g, '');
  let flagged = false;
  for (const re of INJECTION_PATTERNS) {
    if (re.test(out)) {
      flagged = true;
      re.lastIndex = 0;
      out = out.replace(re, '[已过滤可疑指令]');
    }
  }
  return { text: out.slice(0, max), flagged };
}

// ---- Structured failure diagnosis & per-host rate limiter / backoff --------------------------------------------------------
const HOST_MIN_INTERVAL_MS = Object.freeze({
  'export.arxiv.org': 3000,
  'api.semanticscholar.org': 1200,
  'api.github.com': 800,
  'eutils.ncbi.nlm.nih.gov': 400,
  'api.crossref.org': 400,
  'api.openalex.org': 250,
  'api.dblp.org': 600,
});
const lastHostCall = new Map();

function classifyFetchError(error, status = null) {
  const code = status || error?.status || null;
  const msg = String(error?.message || error || '');
  if (code === 429 || /429|rate.?limit|too many requests/i.test(msg)) return { kind: 'rate_limited', label: '触发限流（429）', retryable: true };
  if (code === 401 || /401|unauthorized|api.?key/i.test(msg)) return { kind: 'auth_required', label: '需要认证或 Key', retryable: false };
  // 403, or a web page where the data should be (a bot check): the site turned the program away; no key or format is the matter.
  if (code === 403 || /403|forbidden|unexpected token '?<|<!doctype|<html/i.test(msg)) return { kind: 'refused', label: '网站拒绝了访问', retryable: false };
  if (code >= 500 || /50[0234]|timeout|timed out|abort|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|network/i.test(msg)) {
    return { kind: 'proxy_or_network', label: '网络/代理不可达或服务超时', retryable: true };
  }
  if (/json|unexpected token|parse/i.test(msg)) return { kind: 'api_changed', label: '接口返回格式变化', retryable: false };
  return { kind: 'other', label: clean(msg, 80) || '请求失败', retryable: false };
}

// Runs work(item, i) over the items, at most `limit` at a time; the results keep the items' order.
async function inParallel(items, limit, work) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i], i); }
  }));
  return out;
}

async function throttledFetch(url, options = {}, { fetcher = fetch, retries = 1, sleep = ms => new Promise(r => setTimeout(r, ms)), respectRateLimit = true } = {}) {
  const host = new URL(url).host.toLowerCase();
  const minGap = respectRateLimit ? (HOST_MIN_INTERVAL_MS[host] || 0) : 0;
  let attempt = 0;
  while (true) {
    if (minGap > 0) {
      // The turn is taken before waiting: calls made side by side line up instead of all waking at once.
      const now = Date.now();
      const at = Math.max(now, (lastHostCall.get(host) || 0) + minGap);
      lastHostCall.set(host, at);
      if (at > now) await sleep(at - now);
    }
    try {
      const res = await fetcher(url, { signal: AbortSignal.timeout(TIMEOUT), ...options });
      if (res.ok) return res;
      const diag = classifyFetchError(null, res.status);
      if (attempt < retries && diag.retryable) {
        attempt++;
        const retryAfter = Number(res.headers?.get?.('retry-after')) || 0;
        await sleep(Math.min(4000, Math.max(400 * attempt, retryAfter * 1000)));
        continue;
      }
      throw Object.assign(new Error(host + ' ' + diag.label + '（' + res.status + '）'), { status: res.status, diagnosis: diag });
    } catch (error) {
      const diag = error?.diagnosis || classifyFetchError(error);
      if (attempt < retries && diag.retryable) {
        attempt++;
        await sleep(400 * attempt);
        continue;
      }
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { diagnosis: diag });
    }
  }
}

async function getJson(url, { fetcher = fetch, headers = {}, retries = 1, respectRateLimit = false } = {}) {
  const res = await throttledFetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent/1.0', ...headers },
  }, { fetcher, retries, respectRateLimit });
  return res.json();
}

// ---- Topic classification & automatic source profile selection -------------------------------------------------------------
const TOPIC_PATTERNS = {
  academic: /(?:论文|实验|消融|收敛|定理|证明|基准|训练|强化学习|微调|神经网络|模型架构|算法|sota|benchmark|ablation|dataset|paper|arxiv|rl|llm|robotics|sim2real|mpc|控制|传感器|医学|生物|临床|基因|物理|化学|数学)/i,
  engineering: /(?:代码|仓库|开源|框架|库|sdk|api|插件|前端|后端|数据库|部署|性能|高并发|架构|重构|兼容|electron|react|vue|next\.?js|pytorch|ros|isaac|mujoco|docker|kubernetes|rust|go|python|typescript|工具|脚手架|报错|bug|开发|搭建|小程序|网站|网页|爬虫|flutter|android|ios|unity|unreal|游戏|stm32|esp32|arduino|单片机|嵌入式|树莓派)/i,
  product: /(?:竞品|市场|商业|定价|用户痛点|增长|留存|运营|saas|产品|需求|客群|变现|专利|合规|法规|gdpr|财报|行业报告|推广|差异化|app\s*store|product\s*hunt)/i,
  // 模型/视觉/语音这类「做出一个能识别的东西」的课题：要查的是开源实现、预训练模型、公开数据集和实现上的坑，不只是论文。
  applied: /(?:yolo|ultralytics|detectron|mmdet|mediapipe|dlib|opencv|目标检测|检测|识别|分割|跟踪|追踪|人脸|面部|眼部|眼睛|姿态|关键点|视觉|图像|视频|摄像头|红外|ocr|行人|车牌|缺陷|语音识别|声纹|预训练|权重|onnx|tensorrt|jetson|object\s*detection|segmentation|tracking|pose\s*estimation|face|vision|whisper|stable\s*diffusion|lora|深度学习|机器学习|神经网络|模型|强化学习|机器人|机械臂|大模型|llm|rag|bert|gpt|lstm|cnn|gnn|transformer|情感分析|文本分类|分类|问答|翻译|摘要|语音|合成|生成|推荐|预测|知识图谱|nlp|asr|tts|ppo|dqn)/i,
  chinese: /[\u4e00-\u9fff]/,
};

// What each kind of topic must cover, and which platforms answer each need. The report says how many sources each need got,
// so a YOLO topic that found papers but no code or dataset says so instead of quietly reading like a literature review.
const TOPIC_LABELS = Object.freeze({ academic: '学术研究', engineering: '软件工程', product: '产品与市场', applied: '模型/视觉工程实现', hybrid: '综合' });
const NEEDS = Object.freeze({
  code: Object.freeze({ label: '开源实现与预训练模型', kinds: ['code', 'model', 'package'] }),
  dataset: Object.freeze({ label: '公开数据集', kinds: ['dataset'] }),
  pitfall: Object.freeze({ label: '实现教程与已知坑', kinds: ['issue', 'community'] }),
  paper: Object.freeze({ label: '论文与基准', kinds: ['paper'] }),
  market: Object.freeze({ label: '竞品、用户反馈与专利', kinds: ['community', 'patent', 'sec_filing'] }),
});
const TOPIC_NEEDS = Object.freeze({
  applied: ['code', 'dataset', 'pitfall', 'paper'],
  engineering: ['code', 'pitfall', 'paper'],
  academic: ['paper', 'code', 'dataset'],
  product: ['market', 'code'],
  hybrid: ['paper', 'code', 'dataset', 'pitfall'],
});
// Which need a platform serves. Code and dataset hosts match names, not prose: they get short keywords of their own.
const PLATFORM_ROLE = Object.freeze({
  github_repos: 'code', gitlab: 'code', github_awesome: 'code', pypi: 'code', npm: 'code', crates: 'code', hf_models: 'model',
  hf_datasets: 'dataset', github_datasets: 'dataset', zenodo: 'dataset',
  github_issues: 'pitfall', stackoverflow: 'pitfall', reddit: 'pitfall', hn: 'pitfall',
});

// `kind` is the light AI's reading of the topic (platformQueriesFrom); keywords only guess when it gave none.
function classifyTopic(goal = '', { kind: told = null } = {}) {
  const text = String(goal || '');
  const scores = {
    academic: (text.match(new RegExp(TOPIC_PATTERNS.academic.source, 'gi')) || []).length,
    engineering: (text.match(new RegExp(TOPIC_PATTERNS.engineering.source, 'gi')) || []).length,
    product: (text.match(new RegExp(TOPIC_PATTERNS.product.source, 'gi')) || []).length,
  };
  const applied = (text.match(new RegExp(TOPIC_PATTERNS.applied.source, 'gi')) || []).length;
  const active = Object.entries(scores).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  let kind = 'hybrid';
  if (active.length === 1) kind = active[0][0];
  else if (active.length >= 2 && active[0][1] >= active[1][1] * 2) kind = active[0][0];
  // A model to build (detector, classifier, speech, LLM app, RL policy…): code, weights and data matter as much as papers,
  // unless the words lean to papers ("论文/算法对比") or the market. Nothing recognised: look at every kind of source.
  if (applied && applied >= scores.academic && applied >= scores.product) kind = 'applied';
  if (TOPIC_NEEDS[told]) kind = told;
  return {
    kind,
    label: TOPIC_LABELS[kind],
    needs: TOPIC_NEEDS[kind].map(id => NEEDS[id].label),
    scores: { ...scores, applied },
    hasChinese: TOPIC_PATTERNS.chinese.test(text),
    recommendedPlatforms: platformBundleFor(kind, { hasChinese: TOPIC_PATTERNS.chinese.test(text) }),
  };
}

function platformBundleFor(kind, { hasChinese = false } = {}) {
  const zh = hasChinese ? ['wikipedia_zh'] : [];
  const map = {
    academic: ['crossref', 'biorxiv', 'github_repos', 'github_issues', 'hf_models', 'hf_datasets', 'hn', 'wikipedia', ...zh],
    engineering: ['github_repos', 'github_issues', 'github_awesome', 'hn', 'stackoverflow', 'npm', 'pypi', 'crates', 'gitlab', 'hf_models', 'crossref', ...zh],
    applied: ['github_repos', 'hf_models', 'hf_datasets', 'github_datasets', 'zenodo', 'github_awesome', 'github_issues', 'stackoverflow', 'pypi', 'reddit', 'crossref', ...zh],
    product: ['github_repos', 'hn', 'reddit', 'uspto_patents', 'sec_edgar', 'wikipedia', ...zh],
    hybrid: ['crossref', 'github_repos', 'github_issues', 'hf_models', 'hf_datasets', 'hn', 'stackoverflow', 'reddit', 'uspto_patents', 'wikipedia', ...zh],
  };
  return map[kind] || map.hybrid;
}

// ---- License & freshness risk analysis -------------------------------------------------------------------------------------
const COPYLEFT_LICENSES = /^(?:gpl|agpl|lgpl|sspl|eupl|cc-by-nc|cc-by-sa|nc-|noncommercial)/i;
const PERMISSIVE_LICENSES = /^(?:mit|apache-2\.0|bsd-|isc|unlicense|cc0|mpl-2\.0|zlib)/i;

function licenseRisk(spdx) {
  const id = clean(spdx, 60);
  if (!id || id.toUpperCase() === 'NOASSERTION' || id.toUpperCase() === 'NONE') {
    return { spdx: id || '未声明', level: 'warn', note: '未声明开源许可证（商用/二次分发需人工核对）' };
  }
  if (COPYLEFT_LICENSES.test(id)) {
    return { spdx: id, level: 'high', note: '强传染或非商用限制许可（' + id + '），闭源/商用需谨慎' };
  }
  if (PERMISSIVE_LICENSES.test(id)) {
    return { spdx: id, level: 'ok', note: '宽松开源许可（' + id + '）' };
  }
  return { spdx: id, level: 'info', note: '自定义或特殊许可（' + id + '），建议核对条款' };
}

function repoHealth(repo, now = Date.now()) {
  if (repo.archived) return { status: 'archived', label: '已归档停更' };
  const pushed = Date.parse(repo.pushed_at || repo.pushedAt || '');
  if (!Number.isFinite(pushed)) return { status: 'unknown', label: '更新时间未知' };
  const days = Math.floor((now - pushed) / 86400000);
  if (days <= 90) return { status: 'active', days, label: '近期活跃（' + days + ' 天前更新）' };
  if (days <= 365) return { status: 'maintained', days, label: '年内有更新（' + days + ' 天前）' };
  return { status: 'stale', days, label: '超过一年未更新（' + days + ' 天前）' };
}

// ---- Evidence confidence tiering (L1..L4) ----------------------------------------------------------------------------------
const TOP_VENUES = /\b(?:nature|science|cell|lancet|nejm|neurips|nips|icml|iclr|cvpr|iccv|eccv|acl|emnlp|naacl|aaai|ijcai|icra|iros|rss|corl|siggraph|osdi|sosp|nsdi|sigcomm|vldb|sigmod|icse|fse|ccs|oakland|usenix|ieee\s+transactions|acm\s+transactions|jmlr|tpami|ijrr|tro)\b/i;

function gradeEvidence(item = {}) {
  const kind = item.kind || 'paper';
  if (item.retracted) return { tier: 'L4', label: 'L4 · 已撤稿警示', score: 0, warning: '该文献已被标记撤稿，不可作为正向依据' };
  if (kind === 'standard' || kind === 'official_doc' || kind === 'patent' || kind === 'sec_filing') {
    return { tier: 'L1', label: 'L1 · 官方标准/一手公告', score: 95 };
  }
  if (kind === 'code' || kind === 'package') {
    const active = item.health?.status === 'active' || (item.stars || 0) >= 500;
    return active ? { tier: 'L1', label: 'L1 · 活跃开源源码/包', score: 90 } : { tier: 'L3', label: 'L3 · 开源实现（待核验活跃度）', score: 62 };
  }
  if (kind === 'model' || kind === 'dataset') {
    return { tier: 'L2', label: 'L2 · 公开模型/数据集', score: 82 };
  }
  if (kind === 'paper') {
    const venue = String(item.venue || '');
    const isTop = TOP_VENUES.test(venue);
    const full = item.depth === '全文';
    if (isTop && full) return { tier: 'L2', label: 'L2 · 顶会/顶刊全文', score: 92 };
    if (isTop) return { tier: 'L2', label: 'L2 · 顶会/顶刊元数据', score: 80 };
    if (full) return { tier: 'L2', label: 'L2 · 论文全文', score: 78 };
    return { tier: 'L3', label: 'L3 · 预印本/摘要', score: 65 };
  }
  if (kind === 'peer_review' || kind === 'issue') {
    return { tier: 'L2', label: 'L2 · 一手审稿/问题反例', score: 84 };
  }
  return { tier: 'L4', label: 'L4 · 社区讨论/博客/二手资料', score: 45 };
}

// ---- Multi-platform connectors (all free official public APIs, optional tokens supported) ----------------------------------
function doiOf(value) { const m = String(value || '').match(/10\.\d{4,9}\/[^\s"'<>]+/); return m ? m[0].replace(/[.,;)]+$/, '').toLowerCase() : null; }

const CONNECTORS = {
  // 1. Crossref: largest DOI registry (journals, proceedings, books) + retraction metadata
  async crossref(q, n, from, fetcher) {
    const url = new URL('https://api.crossref.org/works');
    url.search = new URLSearchParams({
      query: q,
      rows: String(Math.min(n, 30)),
      filter: 'from-pub-date:' + from + '-01-01',
      select: 'DOI,title,author,published,container-title,is-referenced-by-count,abstract,link,URL,update-to',
    }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.message?.items || []).map(w => {
      const year = w.published?.['date-parts']?.[0]?.[0] || null;
      const pdf = (w.link || []).find(l => /pdf/i.test(l['content-type'] || ''))?.URL || null;
      const retracted = (w['update-to'] || []).some(u => /retract/i.test(u.type || u.label || ''));
      const item = {
        kind: 'paper', source: 'Crossref',
        title: clean(Array.isArray(w.title) ? w.title[0] : w.title, 300),
        year, cites: w['is-referenced-by-count'] || 0, retracted,
        authors: clean((w.author || []).slice(0, 6).map(a => [a.given, a.family].filter(Boolean).join(' ')).join('、'), 200),
        abstract: clean(String(w.abstract || '').replace(/<[^>]+>/g, ' '), 3000),
        doi: doiOf(w.DOI), link: w.URL || (w.DOI ? 'https://doi.org/' + w.DOI : ''),
        pdf, venue: clean(Array.isArray(w['container-title']) ? w['container-title'][0] : w['container-title'], 120),
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(p => p.title);
  },

  // 2. bioRxiv / medRxiv preprints (via Europe PMC SRC:PPR reliable full-text search)
  async biorxiv(q, n, from, fetcher) {
    const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
    url.search = new URLSearchParams({
      query: '(' + q + ') AND SRC:PPR AND PUB_YEAR:[' + from + ' TO 3000]',
      format: 'json', pageSize: String(Math.min(n, 25)), resultType: 'core',
    }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.resultList?.result || []).map(p => {
      const item = {
        kind: 'paper', source: 'bioRxiv/medRxiv',
        title: clean(p.title, 300), year: Number(p.pubYear) || null, cites: p.citedByCount || 0,
        authors: clean(p.authorString, 200),
        abstract: clean(String(p.abstractText || '').replace(/<[^>]+>/g, ' '), 3000),
        doi: doiOf(p.doi), link: p.doi ? 'https://doi.org/' + p.doi : 'https://europepmc.org/article/PPR/' + p.id,
        pdf: null, venue: clean(p.bookOrReportDetails?.publisher || 'Preprint (bioRxiv/medRxiv)', 120),
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(p => p.title);
  },

  // 3. GitHub Repositories (code, stars, freshness, license risk, open issues)
  async github_repos(q, n, from, fetcher, { githubToken = null } = {}) {
    const url = new URL('https://api.github.com/search/repositories');
    url.search = new URLSearchParams({ q, sort: 'stars', order: 'desc', per_page: String(Math.min(n, 20)) }).toString();
    const headers = githubToken ? { Authorization: 'Bearer ' + githubToken } : {};
    const data = await getJson(url.href, { fetcher, headers });
    return (data.items || []).map(r => {
      const lic = licenseRisk(r.license?.spdx_id);
      const health = repoHealth(r);
      const item = {
        kind: 'code', source: 'GitHub',
        title: clean(r.full_name + (r.description ? ' — ' + r.description : ''), 300),
        repo: r.full_name, year: Number(String(r.pushed_at || r.updated_at || '').slice(0, 4)) || null,
        stars: r.stargazers_count || 0, forks: r.forks_count || 0, openIssues: r.open_issues_count || 0,
        language: r.language || '', topics: (r.topics || []).slice(0, 8),
        license: lic, health, archived: Boolean(r.archived),
        abstract: sanitizeUntrustedText(clean(r.description, 1000)).text,
        link: r.html_url, homepage: r.homepage || '', venue: 'GitHub (' + (r.stargazers_count || 0) + '★, ' + lic.spdx + ')',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 4. GitHub Issues (real-world reproduction failures, OOMs, bugs & counter-evidence)
  async github_issues(q, n, from, fetcher, { githubToken = null } = {}) {
    const issueQuery = q + ' (reproduce OR bug OR limitation OR OOM OR failure OR broken) is:issue';
    const url = new URL('https://api.github.com/search/issues');
    url.search = new URLSearchParams({ q: issueQuery, sort: 'comments', order: 'desc', per_page: String(Math.min(n, 15)) }).toString();
    const headers = githubToken ? { Authorization: 'Bearer ' + githubToken } : {};
    const data = await getJson(url.href, { fetcher, headers });
    return (data.items || []).map(it => {
      const safeBody = sanitizeUntrustedText(clean(it.body, 1200)).text;
      const item = {
        kind: 'issue', source: 'GitHub Issues',
        title: clean(it.title, 300),
        year: Number(String(it.updated_at || it.created_at || '').slice(0, 4)) || null,
        state: it.state || 'open', comments: it.comments || 0,
        abstract: safeBody, link: it.html_url, venue: 'GitHub Issue (' + (it.state || 'open') + ', ' + (it.comments || 0) + ' 讨论)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 5. GitHub Awesome-Lists (cold-start curated maps of a field)
  async github_awesome(q, n, from, fetcher, { githubToken = null } = {}) {
    const url = new URL('https://api.github.com/search/repositories');
    url.search = new URLSearchParams({ q: 'awesome ' + q + ' in:name,description', sort: 'stars', order: 'desc', per_page: String(Math.min(n, 8)) }).toString();
    const headers = githubToken ? { Authorization: 'Bearer ' + githubToken } : {};
    const data = await getJson(url.href, { fetcher, headers });
    return (data.items || []).map(r => {
      const item = {
        kind: 'code', source: 'GitHub Awesome',
        title: clean(r.full_name + ' — ' + (r.description || ''), 300),
        stars: r.stargazers_count || 0, health: repoHealth(r), license: licenseRisk(r.license?.spdx_id),
        year: Number(String(r.pushed_at || '').slice(0, 4)) || null,
        abstract: sanitizeUntrustedText(clean(r.description, 800)).text,
        link: r.html_url, venue: 'Awesome List (' + (r.stargazers_count || 0) + '★)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 5b. GitHub repositories that hold a dataset (many CV/fatigue/face datasets live only there)
  async github_datasets(q, n, from, fetcher, { githubToken = null } = {}) {
    const url = new URL('https://api.github.com/search/repositories');
    url.search = new URLSearchParams({ q: q + ' dataset in:name,description,topics', sort: 'stars', order: 'desc', per_page: String(Math.min(n, 10)) }).toString();
    const headers = githubToken ? { Authorization: 'Bearer ' + githubToken } : {};
    const data = await getJson(url.href, { fetcher, headers });
    return (data.items || []).map(r => {
      const lic = licenseRisk(r.license?.spdx_id);
      const item = {
        kind: 'dataset', source: 'GitHub 数据集仓库',
        title: clean(r.full_name + (r.description ? ' — ' + r.description : ''), 300),
        repo: r.full_name, stars: r.stargazers_count || 0, health: repoHealth(r), license: lic,
        year: Number(String(r.pushed_at || '').slice(0, 4)) || null,
        abstract: sanitizeUntrustedText(clean(r.description, 800)).text,
        link: r.html_url, venue: 'GitHub 数据集 (' + (r.stargazers_count || 0) + '★, ' + lic.spdx + ')',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 5c. Zenodo datasets (citable research data with DOIs, no key needed)
  async zenodo(q, n, from, fetcher) {
    const url = new URL('https://zenodo.org/api/records');
    url.search = new URLSearchParams({ q, type: 'dataset', sort: 'mostviewed', size: String(Math.min(n, 10)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.hits?.hits || []).map(r => {
      const m = r.metadata || {};
      const lic = licenseRisk(m.license?.id || m.license || '');
      const item = {
        kind: 'dataset', source: 'Zenodo 数据集',
        title: clean(m.title, 300), year: Number(String(m.publication_date || r.created || '').slice(0, 4)) || null,
        license: lic, doi: doiOf(r.doi || m.doi),
        abstract: sanitizeUntrustedText(clean(String(m.description || '').replace(/<[^>]+>/g, ' '), 800)).text,
        link: r.links?.html || r.links?.self_html || r.doi_url || (r.id ? 'https://zenodo.org/records/' + r.id : ''),
        venue: 'Zenodo (' + lic.spdx + ')',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(d => d.title && d.link);
  },

  // 6. GitLab Public Projects (alternative open-source hosting)
  async gitlab(q, n, from, fetcher) {
    const url = new URL('https://gitlab.com/api/v4/projects');
    url.search = new URLSearchParams({ search: q, order_by: 'star_count', sort: 'desc', per_page: String(Math.min(n, 10)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (Array.isArray(data) ? data : []).map(r => {
      const item = {
        kind: 'code', source: 'GitLab',
        title: clean((r.path_with_namespace || r.name) + (r.description ? ' — ' + r.description : ''), 300),
        stars: r.star_count || 0, health: repoHealth({ pushed_at: r.last_activity_at, archived: r.archived }),
        year: Number(String(r.last_activity_at || '').slice(0, 4)) || null,
        abstract: sanitizeUntrustedText(clean(r.description, 800)).text,
        link: r.web_url, venue: 'GitLab (' + (r.star_count || 0) + '★)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 7. Hugging Face Models (open weights, downloads, pipeline tags, licenses)
  async hf_models(q, n, from, fetcher) {
    const url = new URL('https://huggingface.co/api/models');
    url.search = new URLSearchParams({ search: q, sort: 'downloads', direction: '-1', limit: String(Math.min(n, 15)) }).toString();
    const list = await getJson(url.href, { fetcher });
    return (Array.isArray(list) ? list : []).map(m => {
      const id = m.id || m.modelId || '';
      const licTag = (m.tags || []).find(t => /^license:/i.test(t));
      const lic = licenseRisk(licTag ? licTag.replace(/^license:/i, '') : '');
      const item = {
        kind: 'model', source: 'Hugging Face Models',
        title: clean(id + (m.pipeline_tag ? ' [' + m.pipeline_tag + ']' : ''), 300),
        year: Number(String(m.lastModified || m.createdAt || '').slice(0, 4)) || null,
        downloads: m.downloads || 0, likes: m.likes || 0, license: lic,
        abstract: clean('任务类型：' + (m.pipeline_tag || '通用') + '；下载量：' + (m.downloads || 0) + '；标签：' + (m.tags || []).slice(0, 8).join(', '), 800),
        link: 'https://huggingface.co/' + id, venue: 'HF Model (' + (m.downloads || 0) + ' 下载, ' + lic.spdx + ')',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(m => m.title);
  },

  // 8. Hugging Face Datasets (open training & evaluation datasets)
  async hf_datasets(q, n, from, fetcher) {
    const url = new URL('https://huggingface.co/api/datasets');
    url.search = new URLSearchParams({ search: q, sort: 'downloads', direction: '-1', limit: String(Math.min(n, 15)) }).toString();
    const list = await getJson(url.href, { fetcher });
    return (Array.isArray(list) ? list : []).map(d => {
      const id = d.id || '';
      const licTag = (d.tags || []).find(t => /^license:/i.test(t));
      const lic = licenseRisk(licTag ? licTag.replace(/^license:/i, '') : '');
      const item = {
        kind: 'dataset', source: 'Hugging Face Datasets',
        title: clean(id, 300),
        year: Number(String(d.lastModified || d.createdAt || '').slice(0, 4)) || null,
        downloads: d.downloads || 0, likes: d.likes || 0, license: lic,
        abstract: clean(d.description || ('下载量：' + (d.downloads || 0) + '；标签：' + (d.tags || []).slice(0, 8).join(', ')), 800),
        link: 'https://huggingface.co/datasets/' + id, venue: 'HF Dataset (' + (d.downloads || 0) + ' 下载, ' + lic.spdx + ')',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(d => d.title);
  },

  // 9. Hacker News (Algolia API: zero-key engineering discussions & postmortems)
  async hn(q, n, from, fetcher) {
    const url = new URL('https://hn.algolia.com/api/v1/search');
    url.search = new URLSearchParams({ query: q, tags: 'story', hitsPerPage: String(Math.min(n, 15)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.hits || []).map(h => {
      const item = {
        kind: 'community', source: 'Hacker News',
        title: clean(h.title, 300),
        year: Number(String(h.created_at || '').slice(0, 4)) || null,
        points: h.points || 0, comments: h.num_comments || 0,
        abstract: sanitizeUntrustedText(clean(h.story_text || ('HN 讨论：' + (h.points || 0) + ' 分，' + (h.num_comments || 0) + ' 条评论'), 800)).text,
        link: h.url || ('https://news.ycombinator.com/item?id=' + h.objectID),
        discussionUrl: 'https://news.ycombinator.com/item?id=' + h.objectID,
        venue: 'Hacker News (' + (h.points || 0) + 'pt / ' + (h.num_comments || 0) + ' 评)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(h => h.title);
  },

  // 10. Stack Overflow (real gotchas, accepted answers, failure patterns)
  async stackoverflow(q, n, from, fetcher) {
    const url = new URL('https://api.stackexchange.com/2.3/search/advanced');
    url.search = new URLSearchParams({
      q, site: 'stackoverflow', sort: 'votes', order: 'desc', pagesize: String(Math.min(n, 12)),
    }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.items || []).map(it => {
      const item = {
        kind: 'community', source: 'Stack Overflow',
        title: clean(it.title, 300),
        year: it.creation_date ? new Date(it.creation_date * 1000).getFullYear() : null,
        score: it.score || 0, answered: Boolean(it.is_answered), tags: (it.tags || []).slice(0, 6),
        abstract: clean('标签：' + (it.tags || []).join(', ') + '；赞同：' + (it.score || 0) + '；' + (it.is_answered ? '已有采纳/回答' : '尚无采纳回答'), 600),
        link: it.link, venue: 'Stack Overflow (' + (it.score || 0) + ' 赞)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(x => x.title);
  },

  // 11. Reddit (community pain points, product feedback, real ML/robotics experiences)
  async reddit(q, n, from, fetcher) {
    const url = new URL('https://www.reddit.com/search.json');
    url.search = new URLSearchParams({ q, sort: 'relevance', t: 'year', limit: String(Math.min(n, 12)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.data?.children || []).map(c => c.data || {}).map(p => {
      const item = {
        kind: 'community', source: 'Reddit',
        title: clean(p.title, 300),
        year: p.created_utc ? new Date(p.created_utc * 1000).getFullYear() : null,
        score: p.score || 0, comments: p.num_comments || 0, subreddit: p.subreddit_name_prefixed || '',
        abstract: sanitizeUntrustedText(clean(p.selftext || (p.subreddit_name_prefixed + ' · ' + (p.num_comments || 0) + ' 条评论'), 900)).text,
        link: p.permalink ? 'https://www.reddit.com' + p.permalink : p.url || '',
        venue: 'Reddit ' + (p.subreddit_name_prefixed || '') + ' (' + (p.score || 0) + ' 赞)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(x => x.title);
  },

  // 12. npm Registry (JS/TS package adoption & maintenance)
  async npm(q, n, from, fetcher) {
    const url = new URL('https://registry.npmjs.org/-/v1/search');
    url.search = new URLSearchParams({ text: q, size: String(Math.min(n, 10)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.objects || []).map(o => {
      const p = o.package || {};
      const item = {
        kind: 'package', ecosystem: 'npm', pkgName: p.name, version: p.version, source: 'npm',
        title: clean(p.name + '@' + p.version + (p.description ? ' — ' + p.description : ''), 300),
        year: Number(String(p.date || '').slice(0, 4)) || null,
        health: repoHealth({ pushed_at: p.date }),
        abstract: clean(p.description, 800),
        link: p.links?.npm || ('https://www.npmjs.com/package/' + p.name),
        venue: 'npm v' + (p.version || '?'),
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(x => x.pkgName);
  },

  // 13. PyPI Package Lookup (for exact package tokens extracted from query)
  async pypi(q, n, from, fetcher) {
    const names = [...new Set(String(q || '').toLowerCase().match(/[a-z][a-z0-9_-]{2,40}/g) || [])].slice(0, 4);
    const out = [];
    for (const pkg of names) {
      try {
        const data = await getJson('https://pypi.org/pypi/' + encodeURIComponent(pkg) + '/json', { fetcher, retries: 0 });
        const info = data.info || {};
        const item = {
          kind: 'package', ecosystem: 'PyPI', pkgName: info.name || pkg, version: info.version || '', source: 'PyPI',
          title: clean((info.name || pkg) + ' ' + (info.version || '') + (info.summary ? ' — ' + info.summary : ''), 300),
          license: licenseRisk(info.license),
          requiresPython: info.requires_python || '',
          abstract: clean(info.summary, 800),
          link: info.package_url || ('https://pypi.org/project/' + pkg + '/'),
          venue: 'PyPI v' + (info.version || '?'),
        };
        out.push({ ...item, evidence: gradeEvidence(item) });
      } catch { /* token is not a PyPI package name */ }
    }
    return out;
  },

  // 14. crates.io (Rust ecosystem)
  async crates(q, n, from, fetcher) {
    const url = new URL('https://crates.io/api/v1/crates');
    url.search = new URLSearchParams({ q, per_page: String(Math.min(n, 8)) }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.crates || []).map(c => {
      const item = {
        kind: 'package', ecosystem: 'crates.io', pkgName: c.name, version: c.max_version, source: 'crates.io',
        title: clean(c.name + '@' + c.max_version + (c.description ? ' — ' + c.description : ''), 300),
        year: Number(String(c.updated_at || '').slice(0, 4)) || null,
        downloads: c.downloads || 0, health: repoHealth({ pushed_at: c.updated_at }),
        abstract: clean(c.description, 800),
        link: 'https://crates.io/crates/' + c.name, venue: 'crates.io (' + (c.downloads || 0) + ' 下载)',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 15. USPTO PatentsView / Patents (hardware, robotics, commercial IP prior-art check)
  async uspto_patents(q, n, from, fetcher, { patentsKey = null } = {}) {
    const url = new URL('https://search.patentsview.org/api/v1/patent/');
    const query = JSON.stringify({ _and: [{ _text_any: { patent_abstract: q } }, { _gte: { patent_date: from + '-01-01' } }] });
    url.search = new URLSearchParams({ q: query, o: JSON.stringify({ size: Math.min(n, 10) }) }).toString();
    const headers = patentsKey ? { 'X-Api-Key': patentsKey } : {};
    const data = await getJson(url.href, { fetcher, headers, retries: 0 });
    return (data.patents || []).map(p => {
      const item = {
        kind: 'patent', source: 'USPTO Patents',
        title: clean(p.patent_title, 300),
        year: Number(String(p.patent_date || '').slice(0, 4)) || null,
        abstract: clean(p.patent_abstract, 1500),
        link: p.patent_id ? 'https://patents.google.com/patent/US' + p.patent_id : '',
        venue: 'USPTO Patent US' + (p.patent_id || ''),
      };
      return { ...item, evidence: gradeEvidence(item) };
    }).filter(p => p.title);
  },

  // 16. SEC EDGAR full-text filings search (public company/industry disclosures & financials)
  async sec_edgar(q, n, from, fetcher) {
    const url = new URL('https://efts.sec.gov/LATEST/search-index');
    url.search = new URLSearchParams({ q, dateRange: 'custom', startdt: from + '-01-01', forms: '10-K,10-Q,S-1' }).toString();
    const data = await getJson(url.href, { fetcher, retries: 0 });
    return (data.hits?.hits || []).slice(0, Math.min(n, 8)).map(h => {
      const s = h._source || {};
      const name = (s.display_names || [])[0] || s.entity || 'SEC Filing';
      const item = {
        kind: 'sec_filing', source: 'SEC EDGAR',
        title: clean(name + ' (' + (s.form || 'Filing') + ', ' + (s.file_date || '') + ')', 300),
        year: Number(String(s.file_date || '').slice(0, 4)) || null,
        abstract: clean(s.file_description || '', 800),
        link: s.ciks?.[0] ? 'https://www.sec.gov/edgar/browse/?CIK=' + s.ciks[0] : 'https://www.sec.gov/edgar/search/',
        venue: 'SEC ' + (s.form || 'EDGAR'),
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },

  // 17. Wikipedia EN & ZH (cold-start conceptual map & terminology expansion)
  async wikipedia(q, n, from, fetcher) {
    const url = new URL('https://en.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({ action: 'query', list: 'search', srsearch: q, srlimit: String(Math.min(n, 5)), format: 'json' }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.query?.search || []).map(s => {
      const item = {
        kind: 'community', source: 'Wikipedia',
        title: clean(s.title, 200),
        abstract: clean(String(s.snippet || '').replace(/<[^>]+>/g, ' '), 800),
        link: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(s.title || '').replace(/ /g, '_')),
        venue: 'Wikipedia',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },
  async wikipedia_zh(q, n, from, fetcher) {
    const url = new URL('https://zh.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({ action: 'query', list: 'search', srsearch: q, srlimit: String(Math.min(n, 5)), format: 'json' }).toString();
    const data = await getJson(url.href, { fetcher });
    return (data.query?.search || []).map(s => {
      const item = {
        kind: 'community', source: '维基百科',
        title: clean(s.title, 200),
        abstract: clean(String(s.snippet || '').replace(/<[^>]+>/g, ' '), 800),
        link: 'https://zh.wikipedia.org/wiki/' + encodeURIComponent(String(s.title || '').replace(/ /g, '_')),
        venue: '中文维基',
      };
      return { ...item, evidence: gradeEvidence(item) };
    });
  },
};

// ---- OSV.dev Security Vulnerability Check ----------------------------------------------------------------------------------
async function checkVulnerabilities(packages = [], fetcher = fetch) {
  const results = [];
  for (const p of packages.slice(0, 10)) {
    if (!p?.pkgName || !p?.ecosystem) continue;
    try {
      const res = await throttledFetch('https://api.osv.dev/v1/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ package: { name: p.pkgName, ecosystem: p.ecosystem }, ...(p.version ? { version: p.version } : {}) }),
      }, { fetcher, retries: 0, respectRateLimit: false });
      const data = await res.json();
      const vulns = (data.vulns || []).slice(0, 5).map(v => ({ id: v.id, summary: clean(v.summary || v.details, 200) }));
      if (vulns.length) results.push({ package: p.pkgName, ecosystem: p.ecosystem, version: p.version || null, vulns });
    } catch { /* best-effort check */ }
  }
  return results;
}

// ---- OpenReview Peer Review & Rebuttal Fetcher (rich source of real experimental flaws) ------------------------------------
async function fetchOpenReviewCritiques(forumId, fetcher = fetch) {
  if (!forumId || !/^[A-Za-z0-9_-]{4,60}$/.test(forumId)) return [];
  const url = new URL('https://api2.openreview.net/notes');
  url.search = new URLSearchParams({ forum: forumId, limit: '25' }).toString();
  const data = await getJson(url.href, { fetcher, retries: 0 });
  const val = v => (v && typeof v === 'object' && 'value' in v ? v.value : v);
  return (data.notes || [])
    .filter(n => n.id !== forumId && (n.content?.weaknesses || n.content?.rating || n.content?.decision || n.content?.review))
    .slice(0, 6)
    .map(n => {
      const c = n.content || {};
      return {
        kind: 'peer_review',
        rating: clean(val(c.rating) || val(c.decision) || '', 80),
        strengths: sanitizeUntrustedText(clean(val(c.strengths), 600)).text,
        weaknesses: sanitizeUntrustedText(clean(val(c.weaknesses) || val(c.review), 900)).text,
        link: 'https://openreview.net/forum?id=' + forumId + '&noteId=' + n.id,
      };
    });
}

// ---- Citation Snowballing (forward citing works & common foundational references via OpenAlex) -----------------------------
async function snowballCitations(seedPapers = [], fetcher = fetch, { limit = 8, onSearch, signal } = {}) {
  const query = async (filter, n, sorted = false) => {
    const url = new URL('https://api.openalex.org/works');
    url.searchParams.set('filter', filter);
    url.searchParams.set('per-page', String(n));
    if (sorted) url.searchParams.set('sort','cited_by_count:desc');
    const event = {date:new Date().toISOString(),database:'openalex',query:filter,limit:n,
      requests:[{resource:url.pathname,params:Object.fromEntries(url.searchParams)}]};
    let data;
    try { data = await getJson(url.href, { fetcher, retries: 0 }); }
    catch (error) { onSearch?.({...event,status:signal?.aborted?'cancelled':'failed',retrieved:null,totalHits:null});throw error; }
    onSearch?.({...event,status:'searched',retrieved:data.results?.length ?? null,totalHits:data.meta?.count ?? null});
    return data;
  };
  const out = [];
  const seeds = seedPapers.filter(p => p.doi || p.arxiv).slice(0, 4);
  for (const seed of seeds) {
    try {
      const arxivId = !seed.doi && seed.arxiv ? String(seed.arxiv).replace(/^arXiv:/i, '').replace(/v\d+$/i, '').trim() : '';
      const doi = seed.doi || (arxivId ? '10.48550/arXiv.' + arxivId : '');
      if (!doi) continue;
      const filter = 'doi:https://doi.org/' + doi;
      const meta = await query(filter, 1);
      const work = meta.results?.[0];
      if (!work?.id) continue;
      const shortId = work.id.replace(/^https:\/\/openalex\.org\//, '');
      // Forward citations: newer papers citing this seed (most cited first)
      const citing = await query('cites:' + shortId, Math.min(limit, 6), true);
      for (const w of citing.results || []) {
        out.push({
          kind: 'paper', relation: 'citing_seed', seedTitle: seed.title,
          title: clean(w.display_name || w.title, 300), year: w.publication_year || null, cites: w.cited_by_count || 0, retracted: w.is_retracted === true,
          authors: clean((w.authorships || []).slice(0, 6).map(a => a.author?.display_name).filter(Boolean).join('、'), 200),
          abstract: '', doi: doiOf(w.doi), link: w.doi || w.id,
          pdf: w.best_oa_location?.pdf_url || null, venue: clean(w.primary_location?.source?.display_name || 'OpenAlex 引文追踪', 120),
          found: ['OpenAlex 引文追踪'],
        });
      }
      // Backward foundational references (top classic refs even if >3 years old)
      const refs = (work.referenced_works || []).slice(0, 5).map(r => r.replace(/^https:\/\/openalex\.org\//, '')).filter(Boolean);
      if (refs.length) {
        const refWorks = await query('openalex_id:' + refs.join('|'), 4, true);
        for (const w of refWorks.results || []) {
          out.push({
            kind: 'paper', relation: 'foundational_ref', seedTitle: seed.title, foundational: true,
            title: clean(w.display_name || w.title, 300), year: w.publication_year || null, cites: w.cited_by_count || 0, retracted: w.is_retracted === true,
            authors: clean((w.authorships || []).slice(0, 6).map(a => a.author?.display_name).filter(Boolean).join('、'), 200),
            abstract: '', doi: doiOf(w.doi), link: w.doi || w.id,
            pdf: w.best_oa_location?.pdf_url || null, venue: clean(w.primary_location?.source?.display_name || '经典奠基文献', 120),
            found: ['经典引文回溯'],
          });
        }
      }
    } catch { signal?.throwIfAborted(); /* snowballing is additive */ }
  }
  return out;
}

// ---- Multi-platform orchestrator -------------------------------------------------------------------------------------------
// ---- Platform keywords --------------------------------------------------------------------------------------------------
// GitHub and Hugging Face match names and short descriptions: a six-word paper query ("YOLO pilot fatigue detection eye
// closure PERCLOS") finds nothing there, so these platforms get short keywords per need, written by the light AI and
// checked here, with a deterministic shortening of the paper queries when the AI gave none.
function platformQueryPrompt(goal, topic = classifyTopic(goal)) {
  return ['为下面的课题写在 GitHub、Hugging Face、Stack Overflow 这类平台上用的英文搜索关键词。这些平台按名字和简介匹配，每个只写 2 到 3 个词，用社区里常见的叫法（例如 drowsiness detection、yolov8 face、eye closure dataset），不要写成论文标题。',
    '先判断课题类型 kind，只能是：applied（要训练或用一个模型做出东西：检测识别、NLP、语音、推荐、预测、大模型应用、强化学习控制等）、engineering（写软件、App、网站、嵌入式、游戏，不训练模型）、academic（以读论文、理论分析、算法对比为主）、product（市场、竞品、用户、商业）。按关键词初步猜的是 ' + topic.kind + '，以你对课题的理解为准。',
    '分四组，每组 2 到 3 个：code（开源实现、框架或预训练模型的名字）、model（Hugging Face 上的模型名关键词）、dataset（公开数据集的叫法）、pitfall（实现和部署时常见的问题，如 low light、false positive、jetson fps）。',
    '只写可公开的通用关键词，不带项目内部代号、人名、路径或原始需求句。目标：' + goal,
    '只返回 JSON 对象 {"kind":"","code":[],"model":[],"dataset":[],"pitfall":[]}，用 <<<PLATFORM_JSON 和 PLATFORM_JSON>>> 两行包住。'].join('\n');
}
function platformQueriesFrom(text) {
  const m = String(text || '').match(/<<<PLATFORM_JSON\s*([\s\S]+?)\s*PLATFORM_JSON>>>/);
  let v = {};
  try { v = m ? JSON.parse(m[1]) : {}; } catch { v = {}; }
  const out = {};
  for (const role of ['code', 'model', 'dataset', 'pitfall']) {
    const list = (Array.isArray(v?.[role]) ? v[role] : []).map(q => clean(q, 60))
      .filter(q => /[a-z]/i.test(q) && !/[\u4e00-\u9fff]/.test(q)).map(q => q.split(' ').slice(0, 4).join(' '));
    if (list.length) out[role] = [...new Set(list)].slice(0, 3);
  }
  if (['applied', 'engineering', 'academic', 'product'].includes(v?.kind)) out.kind = v.kind;
  return out;
}
const FILLER = /^(?:a|an|the|of|for|in|on|with|and|or|to|via|using|based|towards?|novel|approach|approaches|method|methods|study|analysis|review|survey|system|systems|framework|frameworks|evaluation|comparison|state|art|sota|benchmark|benchmarks|metrics?|performance|accuracy|real-time|realtime)$/i;
const FAILURE_WORDS = /^(?:limitations?|failures?|failure|critique|weakness(?:es)?|challenges?|issues?|problems?|errors?)$/i;
// Two or three words a code/dataset host can match. Failure words stay for the platforms that look for pitfalls.
function shortQuery(q, role = 'code') {
  const words = clean(q, 160).split(' ').filter(w => w && !FILLER.test(w) && (role === 'pitfall' || !FAILURE_WORDS.test(w)));
  return words.slice(0, 3).join(' ');
}

async function searchMultiPlatform({ goal, queries = [], counterQueries = [], platformQueries = {}, platforms = null, preferences = null, limitPerPlatform = 6, from = new Date().getFullYear() - 3, fetcher = fetch, tokens = {}, cache = null, signal, onSearch } = {}) {
  const topic = classifyTopic(goal, { kind: platformQueries.kind });
  const basePlatforms = platforms === null ? topic.recommendedPlatforms : platforms;
  const preferred = preferences && typeof preferences.preferredFor === 'function'
    ? preferences.preferredFor(topic.kind, 4).filter(id => CONNECTORS[id])
    : [];
  const chosen = platforms === null && preferred.length
    ? [...new Set([...preferred, ...basePlatforms])].slice(0, Math.max(basePlatforms.length, 6))
    : basePlatforms;
  const unique = list => [...new Set(list.map(q => clean(q, 160)).filter(Boolean))];
  const main = unique(queries);
  const counters = unique(counterQueries).filter(q => !main.includes(q)).slice(0, 2);
  const counterLinks = new Set();
  const counterSet = new Set([...counters, ...counters.map(c => shortQuery(c, 'code')), ...counters.map(c => shortQuery(c, 'pitfall'))]);
  const failureHit = hit => /fail|limit|weakness|regression|incompatib|not reproduc|false positive|失败|局限|无法复现|不兼容|误报/i.test(hit.title + ' ' + (hit.abstract || ''));
  const search = async (id, q) => {
    const cacheKey = 'v2:' + id + ':' + from + ':' + limitPerPlatform + ':' + q.toLowerCase();
    const cached = cache?.get(cacheKey);
    let found;
    try {
      found = cached || await CONNECTORS[id](q, limitPerPlatform, from, fetcher, tokens);
    } finally {
      onSearch?.({date:new Date().toISOString(),database:id,query:q,since:from,limit:limitPerPlatform,retrieved:found?.length ?? null,
        status:cached?'cache':found?'searched':signal?.aborted?'cancelled':'failed'});
    }
    if (!cached && found.length) cache?.set(cacheKey, found);
    return found;
  };
  // Every site at the same time; the platforms of one site (GitHub, Hugging Face) take turns, for its rate limit. A platform
  // that cannot be reached or refuses is asked once: its other queries would only wait for the same answer.
  const askOne = async (id, i) => {
    const items = [], diagnostics = [];
    const role = PLATFORM_ROLE[id];
    const own = role ? unique(platformQueries[role] || (role === 'model' ? platformQueries.code : null) || []) : [];
    // Keep the existing two-query budget per platform, reserving a slot for counterevidence.
    let picks = own.length ? own.slice(0, 2)
      : main.length && counters.length ? [main[i % main.length], counters[i % counters.length]]
        : [...main, ...counters].slice(0, 2);
    if (role && !own.length) picks = unique(picks.map(q => shortQuery(q, role === 'pitfall' ? 'pitfall' : 'code')));
    for (const q of picks) {
      signal?.throwIfAborted();
      try {
        let found = await search(id, q);
        // Name-matching hosts: one retry with the first two words before calling the platform empty.
        const shorter = q.split(' ').slice(0, 2).join(' ');
        if (role && !found.length && shorter !== q) { signal?.throwIfAborted(); found = await search(id, shorter); }
        items.push(...found);
        if (counterSet.has(q) || role === 'pitfall') {
          for (const hit of found) if (hit.link && failureHit(hit)) counterLinks.add(hit.link);
        }
      } catch (error) {
        signal?.throwIfAborted();
        const diagnosis = error?.diagnosis || classifyFetchError(error);
        diagnostics.push({ platform: id, query: q, ...diagnosis });
        if (diagnosis.kind !== 'other') break;
      }
    }
    return { items, diagnostics };
  };
  const sites = new Map();
  for (const [i, id] of chosen.entries()) {
    if (!CONNECTORS[id]) continue;
    const site = id.split('_')[0];
    sites.set(site, [...(sites.get(site) || []), [i, id]]);
  }
  const answers = new Array(chosen.length);
  await Promise.all([...sites.values()].map(async list => { for (const [i, id] of list) answers[i] = await askOne(id, i); }));
  const items = answers.flatMap(a => a?.items || []), diagnostics = answers.flatMap(a => a?.diagnostics || []);
  const deduped = [];
  const seen = new Set();
  for (const it of items) {
    const k = (it.link || it.title || '').toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    deduped.push(it);
  }
  const packages = deduped.filter(i => i.kind === 'package');
  const vulnerabilities = packages.length ? await checkVulnerabilities(packages, fetcher) : [];
  return { topic, items: deduped, diagnostics, vulnerabilities, counterLinks: [...counterLinks], platformQueries };
}

// A search summary is only a lead. Fetch the selected public pages before the research lead can treat their text as a source.
// report=false means the text came from the page, not that its claims have been proven.
async function readFoundSources(items, { read, limit, signal, diagnostics }) {
  await inParallel(items.filter(i => i.report).slice(0, limit), 4, async item => {
    signal.throwIfAborted();
    try {
      const doc = await read(item.link);
      const text = sanitizeUntrustedText(doc.text, 8000).text.trim();
      if (!text) throw Error('网页没有可读正文');
      Object.assign(item, { abstract: text, report: false, retrievedAt: Date.now() });
    } catch (error) {
      signal.throwIfAborted();
      diagnostics.push({ platform: item.source, query: item.link, ...classifyFetchError(error) });
    }
  });
}

// ---- Optional keys of the platforms -------------------------------------------------------------------------------------
// GitHub and PatentsView answer without a key, but GitHub's anonymous search allows only ~10 searches a minute (a survey
// runs dozens) and PatentsView's current API asks for a key. Both are optional: kept in the system keychain beside the paper
// keys ('papers-github', 'papers-patentsview'); a missing GitHub key falls back to the account signed in to in the app.
const PLATFORM_KEY_IDS = Object.freeze(['github', 'patentsview']);
const usableKey = value => {
  const key = typeof value === 'string' ? value.trim() : '';
  return key && key.length <= 512 && /^[\x21-\x7e]+$/.test(key) ? key : null;
};
async function platformTokens({ keyOf = () => null, signedIn = null } = {}) {
  const read = id => { try { return usableKey(keyOf(id)); } catch { return null; } };
  let githubToken = read('github');
  if (!githubToken && typeof signedIn === 'function') {
    try { githubToken = usableKey(await signedIn()); } catch { githubToken = null; }
  }
  return { githubToken, patentsKey: read('patentsview') };
}

// ---- Error/Troubleshooting Lookup for Dev & Research Floors ---------------------------------------------------------------
async function lookupFailureSolutions(errorText, { fetcher = fetch, tokens = {} } = {}) {
  // The crash log leaves the computer as a search: keys, tokens and addresses are masked first, then paths and hex dropped.
  const masked = require('./redaction').scrubText(String(errorText || ''));
  const text = masked ? masked.text.replace(/\[(?:已隐藏|redacted)[^\]]*\]/gi, ' ') : '';
  const q = clean(text.replace(/\S+@\S+\.\w+/g, ' ').replace(/(?:[A-Za-z]:)?[\\/][\w.\\/-]+/g, ' ').replace(/\b0x[0-9a-f]+\b/gi, '').replace(/\b[A-Za-z0-9_-]{32,}\b/g, ' '), 120);
  if (!q) return { query: '', items: [], diagnostics: [] };
  const [issues, so] = await Promise.allSettled([
    CONNECTORS.github_issues(q, 6, new Date().getFullYear() - 3, fetcher, tokens),
    CONNECTORS.stackoverflow(q, 6, new Date().getFullYear() - 3, fetcher),
  ]);
  const items = [
    ...(issues.status === 'fulfilled' ? issues.value : []),
    ...(so.status === 'fulfilled' ? so.value : []),
  ];
  const diagnostics = [
    ...(issues.status === 'rejected' ? [{ platform: 'github_issues', ...classifyFetchError(issues.reason) }] : []),
    ...(so.status === 'rejected' ? [{ platform: 'stackoverflow', ...classifyFetchError(so.reason) }] : []),
  ];
  return { query: q, items, diagnostics };
}

// ---- Connectivity / Proxy Diagnostics --------------------------------------------------------------------------------------
const PROBE_TARGETS = Object.freeze([
  { id: 'gemini', name: 'Gemini 官网', url: 'https://gemini.google.com/' },
  { id: 'github', name: 'GitHub API', url: 'https://api.github.com/rate_limit' },
  { id: 'openalex', name: 'OpenAlex 论文库', url: 'https://api.openalex.org/works?per-page=1' },
  { id: 'arxiv', name: 'arXiv 论文库', url: 'https://export.arxiv.org/api/query?search_query=all:test&max_results=1' },
  { id: 'huggingface', name: 'Hugging Face', url: 'https://huggingface.co/api/models?limit=1' },
  { id: 'hn', name: 'Hacker News', url: 'https://hn.algolia.com/api/v1/search?query=test&hitsPerPage=1' },
]);

async function diagnoseConnectivity(fetcher = fetch) {
  const out = [];
  await Promise.all(PROBE_TARGETS.map(async t => {
    const started = Date.now();
    try {
      const res = await fetcher(t.url, { method: 'GET', headers: { 'User-Agent': 'Super-Agent/1.0' }, signal: AbortSignal.timeout(6000) });
      out.push({ id: t.id, name: t.name, ok: res.ok || res.status < 400, status: res.status, ms: Date.now() - started,
        diagnosis: res.ok ? null : classifyFetchError(null, res.status) });
    } catch (error) {
      out.push({ id: t.id, name: t.name, ok: false, status: null, ms: Date.now() - started, diagnosis: classifyFetchError(error) });
    }
  }));
  return out.sort((a, b) => PROBE_TARGETS.findIndex(x => x.id === a.id) - PROBE_TARGETS.findIndex(x => x.id === b.id));
}

// ---- Persistent Disk Cache (SurveyCache) -----------------------------------------------------------------------------------
class SurveyCache {
  constructor(file, { ttlMs = 24 * 3600 * 1000, maxEntries = 300, now = Date.now } = {}) {
    Object.assign(this, { file, ttlMs, maxEntries, now });
    this.data = this._load();
  }
  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return raw && typeof raw === 'object' ? raw : {};
    } catch { return {}; }
  }
  _key(k) { return crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 24); }
  get(key) {
    const entry = this.data[this._key(key)];
    if (!entry || this.now() - entry.at > (entry.ttlMs || this.ttlMs)) return null;
    return entry.value;
  }
  set(key, value, ttlMs = this.ttlMs) {
    const k = this._key(key);
    this.data[k] = { at: this.now(), ttlMs, value };
    const entries = Object.entries(this.data);
    if (entries.length > this.maxEntries) {
      entries.sort((a, b) => b[1].at - a[1].at);
      this.data = Object.fromEntries(entries.slice(0, this.maxEntries));
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeStateJson(this.file, this.data);
    } catch { /* caching is best-effort */ }
  }
}

// ---- Domain Source Preference Learning (SourcePreferences) -----------------------------------------------------------------
class SourcePreferences {
  constructor(file) {
    this.file = file;
    this.data = this._load();
  }
  _load() {
    try { const r = JSON.parse(fs.readFileSync(this.file, 'utf8')); return r && typeof r === 'object' ? r : { domains: {} }; }
    catch { return { domains: {} }; }
  }
  observe(domain, sources = []) {
    const d = clean(domain, 40) || 'hybrid';
    const bucket = this.data.domains[d] || (this.data.domains[d] = {});
    for (const s of sources) if (typeof s === 'string' && s) bucket[s] = (bucket[s] || 0) + 1;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeStateJson(this.file, this.data, 2);
    } catch { /* best-effort */ }
  }
  preferredFor(domain, limit = 6) {
    const bucket = this.data.domains[clean(domain, 40) || 'hybrid'] || {};
    return Object.entries(bucket).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k]) => k);
  }
}

// ---- Survey Quality Self-Audit & Reproducible Snapshot Manifest ------------------------------------------------------------
function auditSurveyQuality({ papers = [], platformItems = [], deep = null, counterEvidenceCount = 0, diagnostics = [], topic = null } = {}) {
  const fullText = papers.filter(p => p.depth === '全文').length;
  const fullTextRatio = papers.length ? Math.round((fullText / papers.length) * 100) : 0;
  const kinds = new Set([
    ...(papers.length ? ['paper'] : []),
    ...platformItems.map(i => i.kind).filter(Boolean),
    ...(deep?.text ? ['deep_research'] : []),
  ]);
  const tiers = { L1: 0, L2: 0, L3: 0, L4: 0 };
  for (const it of [...papers, ...platformItems]) {
    const t = (it.evidence || gradeEvidence(it)).tier;
    if (tiers[t] != null) tiers[t]++;
  }
  const highRiskLicenses = platformItems.filter(i => i.license?.level === 'high').map(i => i.title + ' (' + i.license.spdx + ')');
  const retracted = papers.filter(p => p.retracted).map(p => p.title);
  const warnings = [];
  if (!papers.some(p => !p.retracted && p.depth !== '未读到')) warnings.push('缺少可以核对的论文原文或摘要');
  if (kinds.size < 2) warnings.push('本次调研平台类型较单一，建议补充开源仓库或社区实测反馈');
  if (papers.length >= 5 && fullTextRatio < 30) warnings.push('论文全文阅读比例偏低（' + fullTextRatio + '%），多数仅读到摘要');
  if (counterEvidenceCount === 0) {
    warnings.push('缺少专门的反例、局限或失败案例核查，可能存在确认偏误');
  }
  const usable = papers.filter(p => !p.retracted && p.depth !== '未读到').length;
  const missing = topic ? coverageFor(topic, platformItems, usable).filter(c => !c.count && c.id !== 'paper') : [];
  if (missing.length) warnings.push('这类课题（' + (topic.label || topic.kind) + '）要查的「' + missing.map(c => c.label).join('」「') + '」这次没找到');
  if (highRiskLicenses.length) warnings.push('发现强传染/非商用许可证风险：' + highRiskLicenses.slice(0, 3).join('；'));
  if (retracted.length) warnings.push('检测到已撤稿文献：' + retracted.join('；'));
  const score = Math.max(0, Math.min(100,
    Math.min(35, kinds.size * 10)
    + Math.min(25, Math.round(fullTextRatio * 0.25))
    + (deep?.text ? 15 : 0)
    + ((counterEvidenceCount > 0) ? 15 : 0)
    + (tiers.L1 + tiers.L2 >= 3 ? 10 : 0)
    - (retracted.length * 15)
    - (missing.length * 10),
  ));
  return { score, kinds: [...kinds], coverage: topic ? coverageFor(topic, platformItems, usable) : [], fullTextRatio, tiers, highRiskLicenses, retracted, failedPlatforms: diagnostics.length, warnings };
}

function buildSurveySnapshot({ goal, topic, queries, counterQueries, papers, platformItems, deep, quality, now = Date.now() }) {
  const payload = {
    version: 1,
    capturedAt: new Date(now).toISOString(),
    goal,
    topic,
    queries,
    counterQueries,
    quality,
    deep: deep ? { by: deep.by, url: deep.url || '', linkCount: (deep.links || []).length } : null,
    papers: (papers || []).map(p => ({ title: p.title, year: p.year, venue: p.venue,
      authors: p.authors, citeKey: p.citeKey, entryType: p.entryType, journal: p.journal, booktitle: p.booktitle,
      publisher: p.publisher, volume: p.volume, number: p.number, pages: p.pages, doi: p.doi || null, arxiv: p.arxiv || null, depth: p.depth, tier: (p.evidence || gradeEvidence(p)).tier, link: p.link,
      ...(p.reading ? { reading: p.reading } : {}) })),
    platformItems: (platformItems || []).map(i => ({ kind: i.kind, source: i.source, title: i.title, link: i.link, tier: (i.evidence || gradeEvidence(i)).tier, license: i.license?.spdx || null })),
  };
  return { ...payload, sha256: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}

// How many sources each need of this kind of topic got (papers counted by the caller, they come from the paper libraries).
function coverageFor(topic, items = [], paperCount = 0) {
  const kind = TOPIC_NEEDS[topic?.kind] ? topic.kind : 'hybrid';
  return TOPIC_NEEDS[kind].map(id => ({
    id, label: NEEDS[id].label,
    count: id === 'paper' ? paperCount : items.filter(i => NEEDS[id].kinds.includes(i.kind)).length,
  }));
}
// Sites that need a sign-in to search: the person gets the search links instead of a silent gap.
function manualSearchLinks(topic, platformQueries = {}) {
  if (topic?.kind !== 'applied') return [];
  const q = (platformQueries.dataset || platformQueries.code || [])[0];
  if (!q) return [];
  const e = encodeURIComponent(q.replace(/\s+dataset$/i, ''));
  return [
    { name: 'Roboflow Universe（标注好的检测数据集和模型）', link: 'https://universe.roboflow.com/search?q=' + e },
    { name: 'Kaggle 数据集', link: 'https://www.kaggle.com/datasets?search=' + e },
  ];
}

function formatPlatformFindings(platformResult, { paperCount = null } = {}) {
  if (!platformResult) return '';
  const topic = platformResult.topic;
  const coverage = topic && paperCount != null ? coverageFor(topic, platformResult.items || [], paperCount) : [];
  const manual = manualSearchLinks(topic, platformResult.platformQueries);
  const head = [];
  if (coverage.length) {
    head.push('## 按课题类型要查的资料', '',
      '课题类型：**' + (topic.label || topic.kind) + '**。' + coverage.map(c => c.label + ' ' + c.count + ' 条').join('，') + '。',
      ...coverage.filter(c => !c.count).map(c => '- ⚠ 这次没找到「' + c.label + '」，结论里涉及这部分的内容要打折扣。'),
      ...(manual.length ? ['- 下面这些站要登录才能搜，可以直接点开看：' + manual.map(m => '[' + m.name + '](' + m.link + ')').join('、')] : []),
      '');
  }
  if (!platformResult.items?.length) return head.join('\n');
  const grouped = new Map();
  for (const it of platformResult.items) {
    const label = it.source || it.kind || '其他平台';
    if (!grouped.has(label)) grouped.set(label, []);
    grouped.get(label).push(it);
  }
  const lines = [...head, '## 多平台补充证据（代码 / 模型 / 数据集 / 社区 / 专利）', ''];
  const order = ['code', 'model', 'package', 'dataset', 'issue', 'community'];
  const rank = list => { const r = order.indexOf(list[0]?.kind); return r < 0 ? order.length : r; };
  for (const [source, list] of [...grouped].sort((a, b) => rank(a[1]) - rank(b[1]))) {
    lines.push('### ' + source, '');
    for (const it of list.slice(0, 8)) {
      const tier = (it.evidence || gradeEvidence(it)).label;
      const extra = [
        it.health?.label,
        it.license && it.license.level === 'high' ? '⚠ ' + it.license.note : null,
      ].filter(Boolean).join('；');
      lines.push('- [' + tier + '] **' + it.title + '**' + (extra ? '（' + extra + '）' : '') + ' ' + (it.link || '')
        + (it.abstract ? '\n  > ' + clean(it.abstract, 260) : ''));
    }
    lines.push('');
  }
  if (platformResult.vulnerabilities?.length) {
    lines.push('### 依赖安全漏洞预警（OSV）', '');
    for (const v of platformResult.vulnerabilities) {
      lines.push('- **' + v.package + '**（' + v.ecosystem + '）：' + v.vulns.map(x => x.id + ' ' + x.summary).join('；'));
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ---- GitHub Repository README Reader (extracts real CUDA/dependency/benchmark details instead of 1-line descriptions) -----
async function fetchRepoReadme(ownerRepo, { fetcher = fetch, githubToken = null, maxChars = 3500 } = {}) {
  const repo = String(ownerRepo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  const headers = {
    Accept: 'application/vnd.github.raw+json',
    'User-Agent': 'Super-Agent/1.0 (https://github.com/kissmvp8-afk/super-agent)',
    ...(githubToken ? { Authorization: 'Bearer ' + githubToken } : {}),
  };
  try {
    const res = await throttledFetch('https://api.github.com/repos/' + repo + '/readme', { headers }, { fetcher, retries: 0, respectRateLimit: false });
    const raw = await res.text();
    const cleaned = sanitizeUntrustedText(raw.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, ' '), maxChars * 2).text;
    const head = cleaned.slice(0, Math.floor(maxChars * 0.55));
    const benchMatch = cleaned.slice(head.length).match(/(?:benchmark|results?|performance|install|requirements?|cuda|pytorch|usage|复现|基准|环境要求|安装)[\s\S]{0,1400}/i);
    const excerpt = (head + (benchMatch ? '\n[...安装与基准节选...]\n' + benchMatch[0] : '')).slice(0, maxChars).trim();
    return { repo, link: 'https://github.com/' + repo, excerpt };
  } catch {
    return null;
  }
}

// ---- Personal Seed Library / Zotero BibTeX Importer ------------------------------------------------------------------------
function parseSeedBibtex(bibText = '') {
  const { parseBibtex, plain, publicUrl } = require('./bibtex');
  const { doiOf } = require('./source-link');
  const entries = [];
  for (const { type, key, fields } of parseBibtex(bibText)) {
    const field = name => clean(plain(fields[name]), 400);
    const title = field('title');
    if (!title) continue;
    const url = publicUrl(field('url'));
    const doi = doiOf(field('doi') || url);
    const eprint = field('eprint');
    const year = Number((field('year') || field('date')).match(/\d{4}/)?.[0]) || null;
    entries.push({
      kind: 'paper', source: '个人文献种子', seed: true, foundational: true,
      citeKey: key, entryType: type, title, authors: field('author').replace(/\s+and\s+/gi, '、'), year,
      venue: field('booktitle') || field('journal') || field('journaltitle') || '个人导入文献',
      journal: field('journal') || field('journaltitle'), booktitle: field('booktitle'),
      publisher: field('publisher'), volume: field('volume'), number: field('number'), pages: field('pages'),
      doi, arxiv: eprint || null,
      link: url || (doi ? 'https://doi.org/' + doi : eprint ? 'https://arxiv.org/abs/' + eprint : ''),
      abstract: field('abstract'), found: ['个人文献库'],
    });
    if (entries.length === 50) break;
  }
  return entries;
}

function personalSeeds(folder) {
  const { locate } = require('./vault-files');
  let room, names;
  try {
    room = locate(folder, ['资料室']);
    names = fs.readdirSync(room, { withFileTypes: true }).filter(entry => entry.isFile() && /\.bib$/i.test(entry.name))
      .map(entry => entry.name).sort().slice(0, 5);
  } catch { return []; } // Personal material is optional, including when the directory is inaccessible.
  const seeds = [];
  for (const name of names) {
    try {
      const file = locate(room, [name]), stat = fs.lstatSync(file);
      if (stat.isFile() && stat.size <= require('./bibtex').MAX_BYTES)
        seeds.push(...parseSeedBibtex(fs.readFileSync(file, 'utf8')));
    } catch { /* a broken optional seed file must not hide the next library */ }
  }
  return seeds;
}

module.exports = {
  personalSeeds,
  CONNECTORS,
  PROBE_TARGETS,
  TOP_VENUES,
  sanitizeUntrustedText,
  classifyFetchError,
  throttledFetch,
  classifyTopic,
  platformBundleFor,
  licenseRisk,
  repoHealth,
  gradeEvidence,
  checkVulnerabilities,
  fetchOpenReviewCritiques,
  snowballCitations,
  searchMultiPlatform,
  readFoundSources,
  platformQueryPrompt,
  platformQueriesFrom,
  shortQuery,
  coverageFor,
  manualSearchLinks,
  TOPIC_NEEDS,
  PLATFORM_ROLE,
  lookupFailureSolutions,
  PLATFORM_KEY_IDS,
  platformTokens,
  diagnoseConnectivity,
  fetchRepoReadme,
  parseSeedBibtex,
  SurveyCache,
  SourcePreferences,
  auditSurveyQuality,
  buildSurveySnapshot,
  formatPlatformFindings,
};
