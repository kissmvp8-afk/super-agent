'use strict';
// AI 联网检索 (2026-12-04, the person's ask): the 调研层 also searches the web through the search each AI program carries itself,
// beside the paper indexes (field-papers.js), the code/data platforms (survey-sources.js) and Deep Research (deep-research.js).
//   Claude Code  WebSearch only (Anthropic's search backend; WebFetch, which fetches pages from this computer, is not allowed)
//   Codex        web_search = "live" (a hosted OpenAI tool, outside the read-only sandbox)
//   Antigravity  Google Search grounding
//   Kimi         its own WebSearch tool (Moonshot's search service)
//   Grok         its own web_search tool
// DeepSeek and 智谱 (OpenCode) have no search of their own: OpenCode's goes to Exa's public service, and they are paid by use. They only
// stand in when none of the others can work (enginesFor).
// None of them needs the 浏览器小窗, and none sends a search engine request from the person's own address, so Google Scholar's
// robot check never sees them. Each angle of the plan is searched by one of them, side by side (without angles: each installed one once), on its light model (gathering
// information is light work). planner.js 'search' mode holds their command lines.
// What they hand back is a list of leads, not evidence: papers go into field-papers.find (merged with the indexes by DOI / arXiv id
// / title, then read like any other paper), the other links go to the platform findings marked as found by an AI. Links that do not
// open are dropped. A program that fails or answers nothing is noted and skipped; the survey never waits on one.

const { doiOf } = require('./source-link');

const ENGINE_IDS = Object.freeze(['claude', 'codex', 'antigravity', 'kimi', 'grok']);
const STAND_INS = Object.freeze(['deepseek', 'glm']);
function enginesFor(usable) {
  const own = ENGINE_IDS.filter(usable);
  return own.length ? own : STAND_INS.filter(usable).slice(0, 1);
}
const NAMES = Object.freeze({ claude: 'Claude 联网搜索', codex: 'ChatGPT（Codex）联网搜索', antigravity: 'Antigravity（Google 搜索）', kimi: 'Kimi 联网搜索', grok: 'Grok 联网搜索',
  deepseek: 'DeepSeek 联网搜索', glm: '智谱联网搜索' });
const KINDS = Object.freeze(['paper', 'code', 'dataset', 'model', 'official_doc', 'benchmark', 'community']);
const TIMEOUT = 8 * 60 * 1000;
const PER_ENGINE = 20;
const CHECK_LINKS = 40;
// 按角度分几路 (2026-12-23, the user; after google-gemini/demolab's deep-research): each angle of the question is one AI's, with a number
// of searches it may use. Once most are back, the ones still out get LAGGARD more and are then put down.
const SEARCHES = 6;
const LAGGARD = 45 * 1000;

const clean = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
function arxivId(url) { const m = String(url || '').match(/arxiv\.org\/(?:abs|pdf|html)\/([\w.-]+?\d)(?:v\d+)?(?:\.pdf)?(?:[?#]|$)/i); return m ? m[1] : null; }

// sites: libraries this computer could not reach ([{ name, site }]); the AI is sent to those for papers.
// angle: this AI's part of the question ({ title, others: [the titles the other AIs have] }).
function searchPrompt(goal, queries = [], sites = [], angle = null) {
  const qs = [...new Set((queries || []).map(q => clean(q, 160)).filter(Boolean))].slice(0, 6);
  return [
    '请用你自带的联网搜索工具，为下面的调研课题找一手资料线索。',
    require('./research-guidance').METHODS,
    '',
    '课题：',
    clean(goal, 1500),
    '',
    ...(angle ? ['你只负责一个角度：' + clean(angle.title, 80) + '。' + (angle.others.length ? '别的角度有人同时在查，不用管：' + angle.others.map(x => clean(x, 80)).join('、') + '。' : ''), ''] : []),
    ...(qs.length ? ['可以从这些检索词入手（也可以自己补充）：', ...qs.map(q => '- ' + q), ''] : []),
    ...(sites.length ? ['这次只找论文，而且专门到下面这些网站找（可以用 site: 限定；某个网站搜不到就换下一个）：', ...sites.map(s => '- ' + s.name + '：' + s.site), ''] : []),
    '按问题选来源和年份：可以是近期论文或经典研究、开源代码、数据、官方文档、注册和监管记录、标准草案、失败复盘。优先追原始出处；不必每类都找，也不限定近三年。地方性问题可用当地语言检索。',
    '',
    '要求：',
    '- 只列你这次搜索结果里真实出现的网址，不要凭记忆写，不要编造标题或网址。',
    '- 论文尽量给 arXiv 或 DOI 页面的网址。',
    '- 不要运行命令，不要读写本地文件，只用联网搜索。',
    '- 最多搜 ' + SEARCHES + ' 次。查够了就提前交；到了次数还没查全，也把已经查实的交回来，不要空着手。',
    '- 最多 ' + PER_ENGINE + ' 条。',
    '',
    '只输出下面格式的结果：<<<SOURCES 和 SOURCES>>> 两行之间放一个 JSON 数组，每项是',
    '{"title": "标题", "url": "https://…", "year": 2025, "kind": "paper|code|dataset|model|official_doc|benchmark|community", "summary": "一两句：它做了什么、关键结果或局限"}',
    '',
    '<<<SOURCES',
    '[]',
    'SOURCES>>>',
  ].join('\n');
}

function kindOf(raw, url) {
  const k = String(raw || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (arxivId(url) || /doi\.org\//i.test(url)) return 'paper';
  if (/github\.com|gitlab\.com/i.test(url) && k !== 'dataset') return 'code';
  if (/huggingface\.co\/datasets\//i.test(url)) return 'dataset';
  if (/huggingface\.co\//i.test(url)) return 'model';
  return KINDS.includes(k) ? k : 'community';
}

// The program's answer turned into leads: http(s) links only, one per link, at most PER_ENGINE.
function parseSources(output) {
  const raw = String(output || '');
  const blocks = [...raw.matchAll(/<<<SOURCES\s*([\s\S]*?)\s*SOURCES>>>/g)].map(m => m[1]);
  const candidates = blocks.length ? blocks.reverse() : [raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1)];
  let list = [];
  for (const text of candidates) {
    const body = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (!body.startsWith('[')) continue;
    try { const parsed = JSON.parse(body); if (Array.isArray(parsed) && parsed.length) { list = parsed; break; } } catch { /* next */ }
  }
  const seen = new Set(), out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    let url;
    try {
      const u = new URL(String(item.url || item.link || '').trim());
      if (!/^https?:$/.test(u.protocol) || u.username || u.password) continue;
      url = u.href;
    } catch { continue; }
    const key = url.split('#')[0].replace(/\/$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const year = Number(item.year);
    out.push({ title: clean(item.title, 300), url, year: Number.isInteger(year) && year > 1900 && year < 2100 ? year : null,
      kind: kindOf(item.kind, url), summary: clean(item.summary || item.snippet, 600) });
    if (out.length >= PER_ENGINE) break;
  }
  return out;
}

// A lead as field-papers' paper.
function toPaper(lead) {
  const ax = arxivId(lead.url);
  // The AI's summary is not the paper's abstract. Only an index record or the fetched original may fill that evidence slot.
  return { title: lead.title, year: lead.year, cites: 0, authors: '', abstract: '', doi: ax ? null : doiOf(lead.url), arxiv: ax,
    link: ax ? 'https://arxiv.org/abs/' + ax : lead.url, pdf: ax ? 'https://arxiv.org/pdf/' + ax : (/\.pdf($|\?)/i.test(lead.url) ? lead.url : null), venue: '' };
}

// A lead as a platform finding (survey-sources.js shape). report: an AI's pointer, not the primary material itself.
function toItem(lead, by, gradeEvidence = () => null) {
  let host = '';
  try { host = new URL(lead.url).host.toLowerCase(); } catch { /* checked in parseSources */ }
  const kind = lead.kind === 'benchmark' ? 'official_doc' : lead.kind;
  const item = { kind, source: NAMES[by] || by, title: lead.title || clean(host + new URL(lead.url).pathname, 200), link: lead.url, venue: host,
    abstract: lead.summary, year: lead.year, report: true, aiFound: by };
  return { ...item, evidence: gradeEvidence(item) };
}

// Every engine at once. engines: [{ id, run(prompt, signal, name of this one) -> { output } }]; check(urls) -> { live, dead } (optional).
// cutoff: an AbortSignal after which the engines still searching are stopped and noted; what the others found is kept.
// dropOf(id): an AbortSignal for one engine the person set aside (「先放下」): that one stops, the others go on.
// Returns { groups: [{ from, items: papers }], items: platform findings, tried: [{ by, name, count, error }] }.
async function search({ goal, queries = [], engines = [], signal = null, check = null, gradeEvidence = () => null, onEngine = () => {}, cutoff = null, sites = [], angles = null, laggard = LAGGARD, dropOf = () => null }) {
  const able = engines.filter(e => e && NAMES[e.id] && typeof e.run === 'function');
  // One run per angle, dealt round the engines; without angles every engine searches the whole question.
  const jobs = able.length && !sites.length && angles?.length > 1
    ? angles.map((a, i) => ({ ...able[i % able.length], part: a.title, queries: a.queries, prompt: searchPrompt(goal, a.queries, [], { title: a.title, others: angles.filter(b => b !== a).map(b => b.title) }) }))
    : able.map(e => ({ ...e, queries, prompt: searchPrompt(goal, queries, sites) }));
  const slow = new AbortController();
  let back = 0, timer = null;
  const tried = [];
  const results = await Promise.all(jobs.map(async e => {
    const who = { by: e.id, name: NAMES[e.id] + (e.part ? ' · ' + e.part : ''), ...(e.part ? { angle: e.part } : {}) };
    const drop = dropOf(who.name);
    onEngine({ ...who, state: 'start', queries: e.queries });
    try {
      const out = await e.run(e.prompt, AbortSignal.any([signal, cutoff, slow.signal, drop].filter(Boolean)), who.name);
      const leads = parseSources(out?.output ?? out?.tail ?? '');
      if (!leads.length && out?.denied) throw new Error(out.denied);   // it answered, but its search had been turned down
      tried.push({ ...who, count: leads.length, ...(leads.length ? {} : { error: '没有交回可用的网址' }) });
      onEngine({ ...who, state: 'done', count: leads.length, leads: leads.map(l => ({ title: l.title, url: l.url, year: l.year, kind: l.kind, summary: l.summary.slice(0, 240) })), model: out?.actualModel || out?.model || null });
      return { by: e.id, leads };
    } catch (error) {
      if (signal?.aborted || (error?.name === 'AbortError' && !cutoff?.aborted && !slow.signal.aborted && !drop?.aborted)) throw error;
      const late = cutoff?.aborted || slow.signal.aborted;
      const reason = drop?.aborted ? '你先放下了这一路' : late ? '太久没有返回，没再等' : clean(error?.message || error, 160);
      tried.push({ ...who, count: 0, error: reason });
      onEngine({ ...who, state: 'failed', error: reason, ...(drop?.aborted || late ? { dropped: true } : {}) });
      return { by: e.id, leads: [] };
    } finally {
      back += 1;
      if (e.part && !timer && back < jobs.length && back >= Math.ceil(jobs.length * 0.6)) timer = setTimeout(() => slow.abort(), laggard);
    }
  })).finally(() => clearTimeout(timer));
  signal?.throwIfAborted();
  // Links that do not open are dropped (a search result an AI misremembered). arXiv / DOI papers are left to field-papers' reading.
  let dead = new Set();
  if (typeof check === 'function') {
    const urls = [...new Set(results.flatMap(r => r.leads).filter(l => l.kind !== 'paper' || !(arxivId(l.url) || /doi\.org\//i.test(l.url))).map(l => l.url))].slice(0, CHECK_LINKS);
    if (urls.length) {
      try { dead = new Set((await check(urls))?.dead || []); } catch { dead = new Set(); }
    }
  }
  signal?.throwIfAborted();
  const groups = [], items = [], seen = new Set();
  for (const { by, leads } of results) {
    const alive = leads.filter(l => !dead.has(l.url));
    const papers = alive.filter(l => l.kind === 'paper').map(toPaper).filter(p => p.title || p.arxiv || p.doi);
    if (papers.length) groups.push({ from: NAMES[by], items: papers });
    for (const lead of alive.filter(l => l.kind !== 'paper')) {
      const key = lead.url.split('#')[0].replace(/\/$/, '').toLowerCase();
      const existing = seen.has(key) ? items.find(i => i.link.split('#')[0].replace(/\/$/, '').toLowerCase() === key) : null;
      if (existing) { existing.foundBy = [...new Set([...(existing.foundBy || [existing.aiFound]), by])]; continue; }
      seen.add(key);
      items.push(toItem(lead, by, gradeEvidence));
    }
  }
  return { groups, items, tried, dropped: dead.size };
}

// The sources a task page was handed (floor-actions.js): only these may be opened in the browser from it (role-actions.js link:open), never
// an address the page itself makes up. Public sites only: an address an AI found is not let near this computer or the local network.
const offeredLinks = new Set();
function openable(url) {
  try {
    const u = new URL(String(url));
    return /^https?:$/.test(u.protocol) && !u.username && !u.password && /\.[a-z][a-z0-9-]*\.?$/i.test(u.hostname) && !/\.(?:local|localhost|internal|lan|home|arpa)\.?$/i.test(u.hostname);
  } catch { return false; }
}
const offer = urls => { for (const url of urls) if (openable(url)) offeredLinks.add(String(url)); };
const offered = url => offeredLinks.has(url);

// One line for the report: who searched and what each found.
function summaryLine(tried = []) {
  if (!tried.length) return '';
  const ok = tried.filter(t => t.count > 0).map(t => t.name + ' ' + t.count + ' 条');
  const bad = tried.filter(t => !t.count).map(t => t.name + (t.error ? '（' + t.error + '）' : ''));
  return 'AI 自带联网检索：' + (ok.length ? ok.join('、') : '都没交回结果') + (bad.length && ok.length ? '；没做成：' + bad.join('、') : bad.length ? '（' + bad.join('、') + '）' : '') + '。';
}

module.exports = { ENGINE_IDS, enginesFor, NAMES, TIMEOUT, PER_ENGINE, SEARCHES, LAGGARD, searchPrompt, parseSources, toPaper, toItem, search, offer, offered, summaryLine };
