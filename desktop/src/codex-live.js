'use strict';
// ChatGPT（Codex）的回答一段段收（2026-12-22）。`codex exec` 写完才打印，聊天时只能整段蹦出来；`codex app-server` 在标准输入输出上
// 说 JSON-RPC，正文一边写一边给（item/agentMessage/delta）。只用在聊天那次运行（planner.run 带着 onText、plan 模式）；
// 老版本的 Codex 没有它、或者没接上话，planner.run 照旧用 exec 再跑这一次。
//
//   const s = session({ send, prompt, model, effort, cwd, onText, onStep, onDone })
//   s.push(chunk) 读程序打印的内容，返回说出来的正文；s.end() 给最后的正文、token 数、出错的话；s.started 这一轮已经交给 AI 了
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ARGS = Object.freeze(['app-server']);
const HELLO_MS = 6000;   // no answer to the first message by then: not a program that speaks this

const tokensOf = u => {
  const t = u && u.total;
  const n = v => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  return t && (n(t.inputTokens) || n(t.outputTokens)) ? { input: n(t.inputTokens), output: n(t.outputTokens), cached: n(t.cachedInputTokens) } : null;
};

// app-server 没有 --ignore-user-config：用户自己配的 MCP 一个个关掉，这一次只用软件给的工具。
function withoutOwn(env) {
  let config = '';
  try { config = fs.readFileSync(path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8'); } catch { return []; }   // 没有设置文件
  const names = new Set([...config.matchAll(/^\s*\[mcp_servers\.("[^"]+"|[\w-]+)/gm)].map(m => m[1]));
  return [...names].flatMap(name => ['-c', 'mcp_servers.' + name + '.enabled=false']);
}

function session({ send, prompt, model = null, effort = null, cwd, version = '0', onText = null, onStep = null, onDone = () => {} }) {
  let id = 0, pending = '', thread = null, answer = '', failed = '', tokens = null, over = false;
  const s = { started: false, heard: false, push, end, start };
  const ask = (method, params) => { send(JSON.stringify({ id: ++id, method, params }) + '\n'); return id; };
  let hello, opened;
  function start() { hello = ask('initialize', { clientInfo: { name: 'super_agent', title: 'Super Agent', version } }); }
  function finish(error = '') { if (over) return; over = true; if (error) failed = String(error); onDone(); }
  function line(text) {
    let m = null;
    try { m = JSON.parse(text); } catch { return ''; }
    if (!m || typeof m !== 'object') return '';
    if (m.method && m.id !== undefined) {          // it asks for something (a command, a permission): a chat answer needs none
      send(JSON.stringify({ id: m.id, error: { code: -32601, message: 'not available' } }) + '\n');
      return '';
    }
    if (m.id !== undefined) {
      if (m.error) { finish(m.error.message || 'error'); return ''; }
      if (m.id === hello) {
        s.heard = true;
        send(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
        opened = ask('thread/start', { cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, ...(model ? { model } : {}) });
      } else if (m.id === opened) {
        thread = m.result?.thread?.id;
        s.started = true;
        ask('turn/start', { threadId: thread, input: [{ type: 'text', text: prompt }], ...(effort ? { effort } : {}) });
      }
      return '';
    }
    const p = m.params || {};
    if (p.threadId && thread && p.threadId !== thread) return '';
    if (m.method === 'item/agentMessage/delta' && typeof p.delta === 'string') { onText?.(p.delta); return p.delta; }
    if (m.method === 'item/started') {
      const t = p.item?.type;
      if (t === 'reasoning') onStep?.({ kind: 'think' });
      else if (t === 'webSearch') onStep?.({ kind: 'tool', name: 'WebSearch', input: { query: p.item.query } });
      else if (t === 'commandExecution') onStep?.({ kind: 'tool', name: 'Bash', input: {} });
    }
    if (m.method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.text === 'string') answer += (answer ? '\n' : '') + p.item.text;
    if (m.method === 'thread/tokenUsage/updated') tokens = tokensOf(p.tokenUsage) ?? tokens;
    if (m.method === 'turn/completed') finish(p.turn?.status === 'failed' ? p.turn.error?.message || 'failed' : p.turn?.status === 'interrupted' ? 'interrupted' : '');
    return '';
  }
  function push(chunk) {
    pending += chunk;
    if (!chunk.includes('\n')) return '';   // 一条长消息分很多块来，不每块都从头找一遍换行
    const lines = pending.split('\n');
    pending = lines.pop();
    return lines.map(l => (l.trim() ? line(l) : '')).join('');
  }
  function end() { return { answer, failed, tokens, over }; }
  return s;
}

module.exports = { withoutOwn, ARGS, HELLO_MS, session };
