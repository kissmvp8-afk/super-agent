'use strict';
// 让一次只读运行能联网查资料、打开网页（planner.js 的 plan 模式带 web: true 时，调研和各种独立复核用）。每家缺的不一样，
// 2026-12-25 用真程序逐家试过（冒充模型返回工具调用，看放不放行）：
//   Claude 2.1.358       plan 模式下 WebSearch、WebFetch 都要人点头，后台没人能点；写进 --allowedTools 才放行。命令在 plan 模式下交给它自己判断，
//                        可能放行，这里直接收掉
//   Codex 0.180.0        默认只查缓存（web_search 不是 live），改成 live
//   Grok 1.0.116         能搜，读网页的工具默认关着；打开后还要放行，不放行整轮直接结束。plan 模式下它仍能跑命令，这里一并收掉
//   OpenCode 1.19.6      （DeepSeek、智谱）能读网页，搜索要 OPENCODE_ENABLE_EXA 才有（检索词发给 Exa 的公开服务，不用密钥）；命令和改文件一并关掉
//   Kimi 2.9.1           搜索和读网页本来就放行，不用加
//   Antigravity 1.6.4    能搜；没有读网页的工具，改权限也不会有
// 只放行联网这两样：写文件、执行命令都不因此多出来。

const GROK_COMMANDS = Object.freeze(['run_terminal_command', 'monitor', 'scheduler_create', 'spawn_subagent', 'workflow']);
const OPENCODE = new Set(['deepseek', 'glm']);

// fetch: may it also open pages (the search mode only collects links, ai-web-search.js). Returns { front: switches after the program's
// first word (Codex), allow: Claude's allowed tools, args: switches at the end, env(current): more environment }, each only when needed.
function webAccess(id, { fetch = true } = {}) {
  if (id === 'claude') return { args: ['--disallowedTools', 'Bash'], allow: ['WebSearch', ...(fetch ? ['WebFetch'] : [])] };
  if (id === 'codex') return { front: ['-c', 'web_search="live"'] };
  if (id === 'grok') return { args: [...(fetch ? ['--allow', 'WebFetch'] : []), ...GROK_COMMANDS.flatMap(t => ['--disallowed-tools', t])],
    ...(fetch ? { env: () => ({ GROK_WEB_FETCH: '1' }) } : {}) };
  if (OPENCODE.has(id)) return { env: current => ({ OPENCODE_ENABLE_EXA: '1', OPENCODE_CONFIG_CONTENT: openCodeConfig(current.OPENCODE_CONFIG_CONTENT) }) };
  return {};
}

// On top of what this run already has (the person's own, server-bridge.js).
function openCodeConfig(text) {
  let base = {};
  try { base = JSON.parse(text || '{}') || {}; } catch { /* not ours to mend */ }
  const permission = typeof base.permission === 'object' && base.permission ? base.permission : {};
  return JSON.stringify({ ...base, permission: { ...permission, websearch: 'allow', webfetch: 'allow', bash: 'deny', edit: 'deny', task: 'deny' } });
}

// Said to an AI whose answer rests on sources, so that it uses what it was given.
const NOTE = '\n需要时可以用你自带的联网搜索和读网页工具补查或核对出处（没有哪样就不用哪样），检索词只写可以公开的词，不带项目里的私人信息；引用的网址必须是这次真的查到或打开过的。不要运行命令，不要改文件。';

module.exports = { webAccess, NOTE };
