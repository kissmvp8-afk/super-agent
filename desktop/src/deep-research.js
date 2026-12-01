'use strict';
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

const POLL_MS = 45 * 1000;
const FIRST_LOOK_MS = 4 * 60 * 1000;       // Deep Research never finishes sooner; reading earlier only sees the plan
const LONGEST_MS = 65 * 60 * 1000;         // Google stops a research at 60 minutes
const STILL = 3;                           // this many readings in a row with the same text: the report is written
const MIN_REPORT = 1500;                   // fewer new characters than this is not a report
const REPORT_LIMIT = 30000;                // what goes into the floor's prompt
const STARTED = /【汇报】\s*已开始/;
// Gemini's page while it is still working (Chinese and English interface).
const WORKING = /正在研究|研究中…|正在浏览|正在分析|正在思考|Researching|Browsing|Analy[sz]ing results|Thinking…/i;

function startPrompt(question) {
  return [
    '请在浏览器小窗里用 Gemini 的 Deep Research（深度研究）帮用户研究一个问题。用户已开通 Gemini 会员，这是他自己的功能。',
    '',
    '要研究的问题：',
    question,
    '',
    '步骤：',
    '1. 直接用 browser_open 打开 https://gemini.google.com/app 。要登录 Google 的话，用 browser_ask_user 请用户自己在小窗里登录，好了再继续。',
    '2. 用 browser_read 读页面，找到新对话入口和输入框旁边的「工具」或「+」，用 browser_click 选中「Deep Research」（深度研究）。找不到就重新 browser_read 再找，不要用普通对话代替。',
    '3. 用 browser_fill 把上面的问题原样填进输入框，再用 browser_click 点「发送」。',
    '4. Gemini 会先给出一份研究计划。反复用 browser_read 读页面直到看到「开始研究」（Start research）按钮，用 browser_click 点它。不要修改计划。',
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
    '请用联网搜索调研下面的问题，写一份给后续 AI 参考的调研简报。',
    '',
    '问题：',
    question,
    '',
    '要求：',
    '- 多搜几个角度（现有做法、代表性论文或项目、各自优缺点、最新进展、反例）。',
    '- 每条要点后面写出处网址。只写你真的打开过的网页，没查到就说缺口，不要编。',
    '- 不要运行命令，不要改任何文件。',
    '- 用中文，2000 字以内。',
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
  if (!last.every(t => t === last[0])) return false;
  if (WORKING.test(last[0].slice(-4000))) return false;
  return last[0].length - String(startedText || '').length >= MIN_REPORT;
}

// The page as the report: its text, and the outside links it cites (Google's own pages are left out).
function reportFrom(page) {
  const text = String(page?.text || '').trim();
  const links = [...new Set((page?.links || []).filter(u => /^https?:\/\//.test(u) && !/(^|\.)(google|gstatic|googleusercontent|youtube)\.com\//.test(u.replace(/^https?:\/\//, '').split(/[?#]/)[0] + '/')))].slice(0, 80);
  return { text, links };
}

function asMarkdown(question, result, now = Date.now()) {
  const by = result.by === 'gemini' ? 'Gemini Deep Research（你的 Gemini 会员，经浏览器小窗）' : 'Antigravity 联网搜索（Deep Research 用不了时的替代）';
  return ['# 深度研究：' + String(question).split('\n')[0].slice(0, 80), '',
    '- 来源：' + by, '- 时间：' + new Date(now).toISOString().slice(0, 16).replace('T', ' '), ...(result.url ? ['- 原对话：' + result.url] : []), '',
    result.text, '', ...(result.links?.length ? ['## 报告里引用的网页', '', ...result.links.map(u => '- ' + u), ''] : [])].join('\n');
}

// What goes into the floor's prompt.
function forPrompt(result) {
  if (!result?.text) return '';
  const head = result.by === 'gemini' ? 'Gemini Deep Research 的调研报告' : '联网调研简报';
  const links = result.links?.length ? '\n报告引用的网页：\n' + result.links.slice(0, 40).join('\n') : '';
  return '\n\n【' + head + '，供参考】\n只引用其中你能确认的出处；报告和你的判断不一致时，以能复核的证据为准。\n'
    + result.text.slice(0, REPORT_LIMIT) + links + '\n【报告完】';
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason || new Error('已停止'));
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason || new Error('已停止')); }, { once: true });
});

// 1. Gemini Deep Research in the 浏览器小窗.
//    drive(prompt, signal) -> { report }: one run of the browser chain (main.js); read() -> { text, url } | { error };
//    take() -> { text, links, url }: the whole page with its links; say(words): the line on the window's bar.
async function viaGemini({ question, drive, read, take, say = () => {}, signal = null, now = Date.now, sleep = wait }) {
  const { report } = await drive(startPrompt(question), signal);
  if (!STARTED.test('【汇报】' + String(report || '').replace(/^【汇报】/, ''))) throw new Error(String(report || '没能开始 Deep Research').replace(/^没开始[:：]?\s*/, '').slice(0, 200) || '没能开始 Deep Research');
  say('Gemini 在深度研究，一般要 10 到 20 分钟，好了会自动取回报告');
  const began = now();
  const first = await read();
  const startedText = String(first?.text || '');
  const readings = [];
  let misses = 0;
  await sleep(FIRST_LOOK_MS, signal);
  while (now() - began < LONGEST_MS) {
    const page = await read().catch(error => ({ error: error.message }));
    if (page?.error || typeof page?.text !== 'string') {
      if (++misses >= 3) throw new Error('读不到 Gemini 的页面（小窗可能被关掉了）');
    } else {
      misses = 0;
      readings.push(page.text);
      if (readings.length > STILL) readings.shift();
      if (settled(readings, startedText)) break;
    }
    await sleep(POLL_MS, signal);
  }
  if (!settled(readings, startedText)) throw new Error('Deep Research 一个小时还没写完');
  const page = await take();
  const out = reportFrom(page);
  if (out.text.length < MIN_REPORT) throw new Error('没有取到报告内容');
  return { by: 'gemini', text: out.text, links: out.links, url: page?.url || '' };
}

// 2. Antigravity searches the web. run(prompt, signal) -> { output }.
async function viaAgy({ question, run, signal = null }) {
  const result = await run(agyPrompt(question), signal);
  const match = String(result?.output || '').match(/<<<BRIEF\s*([\s\S]+?)\s*BRIEF>>>/);
  const text = match ? match[1].trim() : '';
  if (text.length < 300) throw new Error('联网调研没有交回简报');
  const links = [...new Set(text.match(/https?:\/\/[^\s)）\]】>，。、"']+/g) || [])].slice(0, 80);
  return { by: 'antigravity', text, links, url: '' };
}

// One research, with the fallbacks. gemini / agy: the two ways (null when that way cannot be tried at all).
// Returns { by, text, links, url, tried: [{ by, error }] } or { by: null, tried } when neither worked.
async function research({ question, gemini, agy, signal = null, onStage = () => {} }) {
  const tried = [];
  for (const [by, fn] of [['gemini', gemini], ['antigravity', agy]]) {
    if (!fn) continue;
    onStage(by);
    try { return { ...(await fn(question, signal)), tried }; }
    catch (error) {
      if (signal?.aborted) throw error;
      tried.push({ by, error: String(error?.message || error).slice(0, 200) });
    }
  }
  return { by: null, text: '', links: [], url: '', tried };
}

module.exports = { research, viaGemini, viaAgy, questionFor, settled, reportFrom, asMarkdown, forPrompt, startPrompt, agyPrompt,
  POLL_MS, FIRST_LOOK_MS, LONGEST_MS, MIN_REPORT, WORKING };
