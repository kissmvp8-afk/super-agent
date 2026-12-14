'use strict';
// A task typed on the 浏览器小窗's bar (「让 AI 帮你在网页上做什么」): one AI drives the window through the browser tools
// (browser-bridge.js) until it is done, then says in a few plain sentences what it did.
//
// Who does it (2026-11-30, the person's choice): Codex with GPT-6 Luna first (fast and cheap, can operate web pages); when it cannot,
// the same tier first (Claude Haiku), and only then up to Codex GPT-6.3 Astra (OpenAI's strongest at operating computers, 6.2 until 2026-12-14;
// the person ruled out GPT-6.1 Sol as weaker). Only programs that take an extra MCP server are on the list (Claude, Codex). The model names go
// through model-catalog.js like every run, so a Codex without gpt-6-luna gets the closest model it lists and the person is told.

const fs = require('node:fs');
const path = require('node:path');

const CHAIN = Object.freeze([
  Object.freeze({ provider: 'codex', model: 'gpt-6-luna' }),
  Object.freeze({ provider: 'claude', model: 'haiku' }),
  Object.freeze({ provider: 'codex', model: 'gpt-6.3-astra' }),
]);
const REPORT = /【汇报】([\s\S]*?)(?:【\/汇报】|$)/;
const TIMEOUT_MS = 40 * 60 * 1000;

function promptFor(task, folder) {
  return [
    '你在帮一位不懂技术的用户操作一个浏览器窗口。用户能实时看到这个窗口。',
    '',
    '用户要你做的事：',
    task,
    '',
    '怎么做：',
    '- 只用 browser_ 开头的工具操作浏览器：browser_open 打开网址，browser_read 读页面，browser_click / browser_fill / browser_press_key 操作，看不清时 browser_screenshot。',
    '- 每次操作前先读页面，用读到的 [编号] 指定控件；页面变了就重新读。',
    '- 遇到要登录、输密码、扫码、人机验证、选文件，用 browser_ask_user 用一句大白话请用户自己在窗口里做，做好后再继续。你绝不输入密码。',
    '- 付款、下单、发送、发布、删除、提交这类收不回的按钮会先弹窗问用户；用户不同意就别再试，在汇报里说明。',
    '- 只做用户要的事，不要顺手做别的；不要改电脑上的文件，除非用户要你把内容整理成文件，那就存进当前文件夹（' + folder + '）。网页上下载的文件也会自动存进这个文件夹。',
    '- 做不到就停下，说清楚卡在哪一步。',
    '',
    '最后用两三句大白话汇报结果，放在【汇报】和【/汇报】之间。',
  ].join('\n');
}

function reportOf(output) {
  const text = String(output || '');
  const all = [...text.matchAll(new RegExp(REPORT.source, 'g'))];
  const found = all.length ? all[all.length - 1][1] : text.slice(-1200);
  return found.replace(/\n{3,}/g, '\n\n').trim().slice(0, 1200) || '做完了。';
}

// Who can do it now, in order. usable(provider): connected, installed and not failing just now.
function chainFor(usable) { return CHAIN.filter(job => usable(job.provider)); }

const TOOL_HINT = [
  '操作说明：',
  '- 你已经连上了用户的浏览器小窗（MCP 服务 browser），可用的浏览器工具是以 browser_ 开头的工具（如 mcp__browser__browser_open 或 browser_open、browser_read、browser_click、browser_fill、browser_press_key、browser_screenshot、browser_ask_user）。',
  '- 每次操作前先用 browser_read 读页面，用读到的 [编号] 指定控件；页面变了就重新读。',
].join('\n');
const TOOL_MISSING = /(?:浏览器.{0,12}(?:服务|工具|窗口).{0,10}(?:不可用|没连上|未连接|找不到|没有)|(?:mcp__browser|browser_open).{0,24}(?:不可用|找不到|没有|not available|unavailable|not found))/i;
// Only the tool call itself being refused counts: a page or form saying "需要审批" (a leave request, an expense claim) is the task's
// own content and must not hand the task to another AI to do again.
const TOOL_BLOCKED = /(?:approval[_ ]policy|approval_mode|(?:mcp__browser|browser_[a-z_]+|浏览器.{0,6}工具|MCP.{0,12}工具|\btools?\b).{0,30}(?:需要审批|审批策略|审批模式|被拒绝|被拦截|被禁止|未获(?:得)?(?:批准|授权|审批)|requires approval|not approved|denied|rejected|blocked))/i;

// Runs the task. run(provider, prompt, options): main.js runAI. onSwitch({ from, to, error }): one AI could not, the next takes over.
// prompt: a whole prompt of the app's own (deep-research.js) in place of the person's task.
async function runTask({ task, prompt = null, folder, usable, run, browser, secretOf = () => null, signal = null, onSwitch = () => {}, getState = null }) {
  const jobs = chainFor(usable);
  if (!jobs.length) throw new Error('要操作浏览器，需要先在「AI 助手」里连上 Codex 或 Claude');
  fs.mkdirSync(folder, { recursive: true });
  let last = null;
  const attempts = [];
  const fullPrompt = prompt ? prompt + '\n\n' + TOOL_HINT : promptFor(task, folder);
  try {
    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      let attemptPrompt = fullPrompt;
      if (attempts.length) {
        const snap = typeof getState === 'function' ? (() => { try { return getState(); } catch { return null; } })() : null;
        const where = snap && (snap.url || snap.title) ? `当前窗口停在：${[snap.title, snap.url].filter(Boolean).join(' | ')}` : '';
        attemptPrompt += '\n\n【接棒交接（重要）】\n前面一位助手未能完成，请先调用 browser_read 确认当前页面已经进行到哪一步，避免重复提交或重头再做。\n'
          + (where ? where + '\n' : '')
          + '前任记录：\n' + attempts.map(a => `- ${a.provider}/${a.model}：${a.reason}`).join('\n');
      }
      try {
        const result = await run(job.provider, attemptPrompt, {
          mode: 'write', cwd: folder, model: job.model, secret: secretOf(job.provider), browser, signal, timeout: TIMEOUT_MS, purpose: '浏览器小窗',
        });
        const report = reportOf(result.output);
        if ((TOOL_MISSING.test(report) || TOOL_BLOCKED.test(report)) && jobs[i + 1]) throw new Error(report);
        return { report, job };
      } catch (error) {
        if (signal?.aborted || error?.aborted) throw error;
        last = error;
        attempts.push({ provider: job.provider, model: job.model, reason: String(error && error.message || error).slice(0, 260) });
        if (jobs[i + 1]) onSwitch({ from: job, to: jobs[i + 1], error });
      }
    }
    throw last || new Error('没能完成');
  } finally {
    try { fs.rmSync(path.join(folder, '.super-agent-task.md'), { force: true }); } catch { /* gone */ }
    try { if (!fs.readdirSync(folder).length) fs.rmdirSync(folder); } catch { /* keep it */ }
  }
}

module.exports = { CHAIN, runTask, promptFor, reportOf, chainFor };
