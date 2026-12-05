'use strict';
// 会员扩展任务由 Documents 保存等待状态；网页报告返回（或用户明确跳过）后继续。
// 深度研究 (2026-11-30, the person's choice): before the 调研层 compares options, the question is researched once in depth.
//   1. Gemini Deep Research from the person's own Gemini membership, through the 浏览器小窗 (browser-pane.js): an AI from the
//      browser chain (browser-agent.js) opens gemini.google.com, picks Deep Research, sends the question and starts the research.
//      Google gives the membership's Deep Research no programming interface, so the page is used as the person would use it.
//      While it researches (usually 10–20 minutes) no AI is running: the app only reads the page now and then until it stops
//      changing, then takes the report's text and its links from the page.
//   2. When that cannot be done (no Codex or Claude to drive the page, the window is busy or closed, not signed in, the day's
//      Deep Research is used up, Google changed the page), Antigravity (agy, the person's own Google sign-in) searches the web
//      and writes a shorter brief with sources. Gathering information is light work: agy's fast model (light level).
//   3. When neither works, the floor goes on as before (the comparison is written without the report).
// The report is material for the floor's AIs, not the floor's answer: only its checkable sources may be quoted.

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: waitFor } = require('node:timers/promises');
const { writeStateJson } = require('./state-json');

const POLL_MS = 45 * 1000;
const FIRST_LOOK_MS = 4 * 60 * 1000;       // Deep Research never finishes sooner; reading earlier only sees the plan
const LONGEST_MS = 65 * 60 * 1000;         // Google stops a research at 60 minutes
const STILL = 3;                           // this many readings in a row with the same text: the report is written
const FROZEN_STILL = 6;                    // unchanged for 4.5+ min after a long report grew: finished even if prose mentions "researching"
const MIN_REPORT = 1500;                   // fewer new characters than this is not a report
const REPORT_LIMIT = 30000;                // what goes into the floor's prompt
const STARTED = /【汇报】\s*已开始/;
const URL_WAIT_TRIES = 5;
const URL_WAIT_MS = 2000;
// Gemini's page while it is still working (Chinese and English interface).
const WORKING = /正在研究|研究中…|正在浏览|正在分析|正在思考|Researching|Browsing|Analy[sz]ing results|Thinking…|Searching the web/i;
const JITTER = /\b\d+\s*(?:sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours)\s+ago\b|just now|\d+\s*(?:秒|分钟|小时)前|刚刚/gi;
function normalizeJitter(text) {
  return String(text || '').replace(JITTER, '<time>').replace(/[ \t]+/g, ' ').trim();
}
const DEPTH_TIERS = Object.freeze({
  quick: Object.freeze({ id: 'quick', label: '快速摸底（约 2 分钟）', useDeepResearch: false, paperLimit: 12, snowball: false }),
  standard: Object.freeze({ id: 'standard', label: '标准多平台调研（约 5 分钟）', useDeepResearch: true, paperLimit: 30, snowball: true }),
  deep: Object.freeze({ id: 'deep', label: '深度课题调研（Deep Research + 引文追踪 + 反证）', useDeepResearch: true, paperLimit: 45, snowball: true }),
});
const ENGINES = Object.freeze({
  gemini: Object.freeze({ id: 'gemini', name: 'Gemini Deep Research', url: 'https://gemini.google.com/app', host: /(^|\.)gemini\.google\.com$/ }),
  chatgpt: Object.freeze({ id: 'chatgpt', name: 'ChatGPT Deep Research', url: 'https://chatgpt.com/', host: /(^|\.)chatgpt\.com$/ }),
  perplexity: Object.freeze({ id: 'perplexity', name: 'Perplexity Deep Research', url: 'https://www.perplexity.ai/', host: /(^|\.)perplexity\.ai$/ }),
});

function decomposeQuestion(question) {
  const base = String(question || '').trim();
  if (!base) return '';
  return [
    base,
    '',
    '请从以下三个互补维度深入调研并附上可核验的一手网址（论文、GitHub 仓库、官方文档、基准榜单）：',
    '1. 核心进展与实测指标：近 3 年最新方法及经典奠基 baseline，尽量给出可比对的具体数值和实验条件。',
    '2. 开源工程实现与生态：活跃的 GitHub/GitLab 仓库、Hugging Face 模型/数据集、许可证限制与工程复现门槛。',
    '3. 反例、局限与失败案例：已知的失效边界、社区/审稿指出的缺陷、算力/硬件瓶颈与替代路线。',
  ].join('\n');
}

function startPromptFor(engineId, question) {
  const engine = ENGINES[engineId] || ENGINES.gemini;
  if (engine.id === 'chatgpt') {
    return [
      '请在浏览器小窗里用 ChatGPT 的 Deep Research 功能帮用户研究一个问题。',
      '',
      '要研究的问题：',
      question,
      '',
      '步骤：',
      '1. 直接用 browser_open 打开 https://chatgpt.com/ 。如未登录，用 browser_ask_user 请用户在小窗登录。',
      '2. 用 browser_read 找到 Deep Research 开关并开启（不要用普通对话代替）。',
      '3. 用 browser_fill 填入问题并用 browser_click 发送；若 ChatGPT 追问澄清问题，结合目标简短回复确认后启动研究。',
      '4. 看到开始研究进度条后停下，不要等写完。',
      '最后汇报：开始了就写【汇报】已开始【/汇报】；没开始就写【汇报】没开始：原因【/汇报】。',
    ].join('\n');
  }
  if (engine.id === 'perplexity') {
    return [
      '请在浏览器小窗里用 Perplexity 的 Deep Research 功能帮用户研究一个问题。',
      '',
      '要研究的问题：',
      question,
      '',
      '步骤：',
      '1. 直接用 browser_open 打开 https://www.perplexity.ai/ 。如未登录，用 browser_ask_user 请用户在小窗登录。',
      '2. 用 browser_read 找到模式切换并选中 Deep Research / Research。',
      '3. 用 browser_fill 填入问题并发送；看到开始多步检索研究后停下。',
      '最后汇报：开始了就写【汇报】已开始【/汇报】；没开始就写【汇报】没开始：原因【/汇报】。',
    ].join('\n');
  }
  return startPrompt(question);
}

function startPrompt(question) {
  return [
    '请在浏览器小窗里用 Gemini 的 Deep Research（深度研究）帮用户研究一个问题。用户已开通 Gemini 会员，这是他自己的功能。',
    '',
    '要研究的问题：',
    question,
    '',
    '步骤：',
    '1. 直接用 browser_open 打开 https://gemini.google.com/app 。要登录 Google 或发现当前登录的是非会员账号（看不到 Deep Research / 提示升级），用 browser_ask_user 请用户自己在小窗里登录或切换会员账号，好了再继续。',
    '2. 用 browser_read 读页面，找到新对话入口和输入框旁边的「工具」或「+」，用 browser_click 选中「Deep Research」（深度研究）。找不到就重新 browser_read 再找，不要用普通对话代替。',
    '3. 用 browser_fill 把上面的问题原样填进输入框，再用 browser_click 点「发送」。',
    '4. Gemini 会先给出一份研究计划（或偶尔先问 1 个简短澄清问题）。如果是澄清问题，结合上面的研究目标简短回复确认；看到「开始研究」（Start research）按钮后直接用 browser_click 点它，不要修改计划。',
    '5. 看到它开始研究（页面出现正在研究、正在浏览网站之类的字样）就停下，不要等它写完。',
    '',
    '如果页面说今天的 Deep Research 次数用完了、这个账号用不了 Deep Research，或者你找不到它，就停下说明原因。',
    '只用 browser_ 开头的浏览器工具操作；不要跑命令、不要读本地文件，不要点「分享」「导出」，不要改设置，不要开别的网站。',
    '',
    '最后汇报：开始了就写【汇报】已开始【/汇报】；没开始就写【汇报】没开始：原因【/汇报】。',
  ].join('\n');
}

function agyPrompt(question) {
  return [
    '请用联网搜索对下面的问题做多角度深度调研，写一份结构化的调研简报供后续 AI 核对。',
    '',
    '问题：',
    question,
    '',
    '要求：',
    '- 必须覆盖 4 个板块：1) 主流学术与技术路线（含代表性论文/年份/关键数值）；2) 开源代码实现与工具生态（GitHub 仓库、Hugging Face 模型/数据集、许可证）；3) 工程/社区实测反馈与基准对比；4) 反例、局限性、失败案例与风险缺口。',
    '- 每条要点后面写可核验的出处网址。只写你真的打开过的网页，没查到就说缺口，不要编。',
    '- 不要运行命令，不要改任何文件。',
    '- 用中文，3500 字以内。',
    '',
    '简报放在 <<<BRIEF 和 BRIEF>>> 两行之间。',
  ].join('\n');
}

// The question the research answers: the floor's goal, with what the floors below handed up when there is any.
function questionFor(goal, context = '') {
  const below = String(context || '').trim();
  return (String(goal || '').trim() + (below ? '\n\n已知背景（项目里其他楼层已交付的内容）：\n' + below.slice(0, 2500) : '')).slice(0, 4000);
}

// The page's text grows while Gemini researches and stops once the report is written.
function settled(readings, startedText) {
  if (readings.length < STILL) return false;
  const last = readings.slice(-STILL);
  const norm = last.map(normalizeJitter);
  if (!norm.every(t => t === norm[0])) return false;
  if (last[0].length - String(startedText || '').length < MIN_REPORT) return false;
  // Check live status text only near the bottom of the page; if the report stays byte-frozen for FROZEN_STILL
  // consecutive polls (4.5+ min), treat it as completed even if its own concluding prose mentions "正在研究"/"Researching".
  if (WORKING.test(last[0].slice(-600))) {
    if (readings.length < FROZEN_STILL) return false;
    const frozen = readings.slice(-FROZEN_STILL).map(normalizeJitter);
    if (!frozen.every(t => t === frozen[0])) return false;
  }
  return true;
}

// The page as the report: its text, and the outside links it cites (Google's own pages are left out).
function reportFrom(page) {
  const text = String(page?.text || '').trim();
  const links = [...new Set((page?.links || []).filter(u => /^https?:\/\//.test(u) && !/(^|\.)(google|gstatic|googleusercontent|youtube)\.com\//.test(u.replace(/^https?:\/\//, '').split(/[?#]/)[0] + '/')))].slice(0, 80);
  return { text, links };
}

// A member report provides leads; the research floor checks them independently. Browser reports
// often contain numbered citations whose actual href is present only in the DOM.
const MEMBER_REPORT_LIMIT = 240000;
const REPORT_URL = /https?:\/\/[^\s（）<>\[\]"'，。；、]+/gi;
function memberReport(input, browserLinks = []) {
  const bad = message => Object.assign(new Error(message), { status: 400 });
  if (typeof input !== 'string' || input.length > MEMBER_REPORT_LIMIT)
    throw bad('请提供不超过 24 万字的 Gemini 研究报告正文');
  if (!input.isWellFormed() || /[\0-\x08\x0b\x0c\x0e-\x1f]/.test(input))
    throw bad('请提供可读的报告正文');
  const prose = input.replace(REPORT_URL, '').match(/\p{L}/gu) || [];
  if (prose.length < 20) throw bad('请提供研究报告里的发现或结论，只有链接还不能继续');
  const { blockingKinds } = require('./redaction');
  if (blockingKinds(input).length) throw bad('报告里可能有账号或密钥，请移除后再提交');
  const { linkIn } = require('./source-link');
  const links = new Set();
  function cite(raw, fromText) {
    let url;
    try { url = new URL(linkIn(raw)); } catch { return; }
    if (url.username || url.password || [...url.searchParams.keys()].some(k => /password|passwd|token|signature|secret|api.?key|credential/i.test(k))) {
      if (fromText) throw bad('报告链接里含有登录信息，请换成公开链接');
      return;
    }
    if (url.port || !/^[a-z\d.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
        /\.(?:local|localhost|internal|lan|home|onion)$/i.test(url.hostname)) return;
    url.hash = '';
    if (links.size < 80) links.add(url.href);
  }
  for (const [raw] of input.matchAll(REPORT_URL)) cite(raw, true);
  if (Array.isArray(browserLinks)) {
    for (const raw of browserLinks.slice(0, 100)) {
      if (typeof raw === 'string' && raw.length <= 2048 && /^https?:\/\//i.test(raw)) cite(raw, false);
    }
  }
  return { ...reportFrom({ text: input, links: [...links] }), text: input };
}

function memberBy(source) {
  return source === 'extension' ? 'Gemini Deep Research（会员浏览器扩展）' : 'Gemini Deep Research（用户提供的会员报告）';
}

function asMarkdown(question, result, now = Date.now()) {
  const by = result.by === 'gemini-member' ? memberBy(result.source) : result.by === 'gemini'
    ? 'Gemini Deep Research（你的 Gemini 会员，经浏览器小窗）'
    : result.by === 'chatgpt'
      ? 'ChatGPT Deep Research（经浏览器小窗）'
      : result.by === 'perplexity'
        ? 'Perplexity Deep Research（经浏览器小窗）'
        : 'Antigravity 联网搜索（多角度检索，浏览器 Deep Research 不可用时的替代）';
  return ['# 深度研究：' + String(question).split('\n')[0].slice(0, 80), '',
    '- 来源：' + by, '- 时间：' + new Date(now).toISOString().slice(0, 16).replace('T', ' '), ...(result.url ? ['- 原对话：' + result.url] : []), '',
    result.text, '', ...(result.links?.length ? ['## 报告里引用的网页', '', ...result.links.map(u => '- ' + u), ''] : [])].join('\n');
}

// What goes into the floor's prompt.
function forPrompt(result) {
  if (!result?.text) return '';
  const head = result.by === 'gemini-member' ? memberBy(result.source)
    : result.by === 'gemini' ? 'Gemini Deep Research 的调研报告' : '联网调研简报';
  const links = result.links?.length ? '\n报告引用的网页：\n' + result.links.slice(0, 40).join('\n') : '';
  return '\n\n【' + head + '，供参考】\n只引用其中你能确认的出处；报告和你的判断不一致时，以能复核的证据为准。\n'
    + result.text.slice(0, REPORT_LIMIT) + links + '\n【报告完】';
}

const wait = (ms, signal) => waitFor(ms, undefined, { signal: signal || undefined });

function sessionPath(root, folder, request, engine) {
  if (!folder || !request || !Object.hasOwn(ENGINES, engine)) return null;
  const key = createHash('sha256').update(JSON.stringify([path.resolve(folder), request, engine])).digest('hex');
  return path.join(root, key, 'session.json');
}
function conversation(engine, raw) {
  const route = { gemini: /^\/(?:u\/\d+\/)?app\/[\w-]+\/?$/, chatgpt: /^(?:\/g\/[\w-]+)?\/c\/[\w-]+\/?$/, perplexity: /^\/search\/[^/]+\/?$/ };
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !ENGINES[engine]?.host.test(url.hostname)
      || !route[engine].test(url.pathname)) return null;
    return url.origin + url.pathname.replace(/\/$/, '');
  } catch { return null; }
}
function readSession(sessionFile) {
  if (!sessionFile) return null;
  try {
    const s = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    if (s && Number.isFinite(s.began) && conversation(s.engine, s.url)) return s;
  } catch { /* no active session */ }
  return null;
}
function saveSession(sessionFile, data) {
  if (!sessionFile) return;
  try { fs.mkdirSync(path.dirname(sessionFile), { recursive: true, mode: 0o700 }); writeStateJson(sessionFile, data); } catch { /* ignore */ }
}
function clearSession(sessionFile) {
  if (!sessionFile) return;
  try { fs.rmSync(sessionFile, { force: true }); } catch { /* ignore */ }
}

// 1. Gemini Deep Research in the 浏览器小窗 (supports resuming an in-flight conversation URL across app restarts/sleep).
//    drive(prompt, signal) -> { report }: one run of the browser chain (main.js); read() -> { text, url } | { error };
//    take() -> { text, links, url }: the whole page with its links; say(words): the line on the window's bar.
async function viaGemini({ question, drive, read, take, resumeUrl = null, sessionFile = null, engine = 'gemini', decompose = false, say = () => {}, signal = null, now = Date.now, sleep = wait }) {
  signal?.throwIfAborted();
  const saved = readSession(sessionFile);
  const resume = saved?.engine === engine && saved.question === question && typeof resumeUrl === 'function';
  let began, startedText, expected;
  if (resume) {
    say('正在原对话中取回研究结果…');
    expected = conversation(engine, saved.url);
    await resumeUrl(expected);
    began = saved.began;
    startedText = saved.startedText;
  } else {
    const { report } = await drive(startPromptFor(engine, decompose ? decomposeQuestion(question) : question), signal);
    if (!STARTED.test('【汇报】' + String(report || '').replace(/^【汇报】/, ''))) throw new Error(String(report || '没能开始 Deep Research').replace(/^没开始[:：]?\s*/, '').slice(0, 200) || '没能开始 Deep Research');
    signal?.throwIfAborted();
    let first = null;
    for (let attempt = 0; attempt < URL_WAIT_TRIES; attempt++) {
      first = await read().catch(() => null);
      expected = conversation(engine, first?.url);
      if (expected) break;
      if (attempt + 1 < URL_WAIT_TRIES) await sleep(URL_WAIT_MS, signal);
    }
    if (!expected) throw new Error('读不到刚开始研究的对话地址');
    began = now();
    startedText = String(first.text || '').slice(0, 4000);
    saveSession(sessionFile, { engine, question, url: expected, startedText, began });
    say(ENGINES[engine].name + ' 正在研究，好了会自动取回报告');
  }
  const elapsed = now() - began;
  if (elapsed < FIRST_LOOK_MS) await sleep(FIRST_LOOK_MS - elapsed, signal);
  const readings = [];
  let misses = 0;
  // Even after a long sleep, sample the original conversation before timing out. Never start it twice.
  for (;;) {
    signal?.throwIfAborted();
    const page = await read().catch(() => null);
    signal?.throwIfAborted();
    if (!page || page.error || typeof page.text !== 'string') {
      readings.length = 0;
      if (++misses >= 3) throw new Error('读不到研究页面（小窗可能被关掉了）');
    } else {
      if (conversation(engine, page.url) !== expected) throw new Error('小窗已离开原来的研究对话，已保留原对话地址');
      misses = 0;
      readings.push(page.text);
      if (readings.length > FROZEN_STILL) readings.shift();
      if (settled(readings, startedText)) {
        const result = await take();
        signal?.throwIfAborted();
        if (conversation(engine, result?.url) !== expected) throw new Error('取回报告时已离开原来的研究对话');
        if (normalizeJitter(result.text) === normalizeJitter(page.text)) {
          clearSession(sessionFile);
          return { by: engine, ...reportFrom(result), url: expected };
        }
      }
      if (now() - began >= LONGEST_MS && (WORKING.test(page.text.slice(-600)) || readings.length >= STILL))
        throw new Error('原对话暂时还没有可取回的完整报告');
    }
    await sleep(POLL_MS, signal);
  }
}

function extractBrief(output) {
  const raw = String(output || '').trim();
  const closed = raw.match(/<<<BRIEF\s*([\s\S]+?)\s*BRIEF>>>/);
  if (closed) return closed[1].trim();
  const open = raw.match(/<<<BRIEF\s*([\s\S]+)$/);
  if (open) return open[1].replace(/\s*BRIEF>>>\s*$/, '').trim();
  // Accept substantial structured briefs even when the model omitted <<<BRIEF wrapper tags.
  if (raw.length >= 300 && (/https?:\/\//.test(raw) || /(?:^|\n)#+\s|\n\s*[1-4][.)、]/.test(raw))) {
    return raw.replace(/^```(?:markdown|md)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return '';
}

// 2. Antigravity searches the web. run(prompt, signal) -> { output }.
async function viaAgy({ question, run, signal = null }) {
  const result = await run(agyPrompt(question), signal);
  const text = extractBrief(result?.output);
  if (text.length < 300) throw new Error('联网调研没有交回简报');
  const links = [...new Set(text.match(/https?:\/\/[^\s)）\]】>，。、"']+/g) || [])].slice(0, 80);
  return { by: 'antigravity', text, links, url: '' };
}

// One research, with the fallbacks. gemini / chatgpt / perplexity / agy: each null when unavailable.
// Returns { by, text, links, url, tried: [{ by, error }] } or { by: null, tried } when none worked.
async function research({ question, gemini, chatgpt = null, perplexity = null, agy, signal = null, onStage = () => {} }) {
  const tried = [];
  for (const [by, fn] of [['gemini', gemini], ['chatgpt', chatgpt], ['perplexity', perplexity], ['antigravity', agy]]) {
    signal?.throwIfAborted();
    if (!fn) continue;
    onStage(by);
    try { return { ...(await fn(question, signal)), tried }; }
    catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') throw error;
      tried.push({ by, error: String(error?.message || error).slice(0, 200) });
    }
  }
  return { by: null, text: '', links: [], url: '', tried };
}

module.exports = {
  research, viaGemini, viaAgy, questionFor, decomposeQuestion, settled, reportFrom, asMarkdown, forPrompt,
  startPrompt, startPromptFor, agyPrompt, sessionPath, readSession, saveSession, clearSession,
  conversation, normalizeJitter, extractBrief, memberReport, MEMBER_REPORT_LIMIT,
  ENGINES, DEPTH_TIERS, POLL_MS, FIRST_LOOK_MS, LONGEST_MS, MIN_REPORT, WORKING,
};
