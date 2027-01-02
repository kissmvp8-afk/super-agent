'use strict';
// Kimi、DeepSeek、智谱（OpenCode）、Antigravity 的聊天回答一段段收（2026-12-22）。它们的单次运行要么整段写完才打印（opencode run），
// 要么先读一遍题目文件、打印时还加上自己的排版（kimi -p）。这几个程序都带 ACP（Agent Client Protocol）：在标准输入输出上说
// JSON-RPC，正文一边写一边给（session/update 的 agent_message_chunk），题目直接交过去。只用在聊天那次运行（planner.run 带着
// onText、plan 模式）；没有它的老版本、没接上话、或者没有要的那个模型，planner.run 照旧用单次运行。Grok 的单次运行本来就一段段打印。
//
//   const s = session({ send, prompt, model, cwd, onText, onStep, onDone })
//   s.push(chunk) 返回说出来的正文；s.end() 给最后的正文、token 数、出错的话；s.started 题目已经交给 AI 了；s.retry 会说这种话，下次还可以这样问；
//   s.resting 刚说完一段话，没有在想也没有在用工具（这时长时间没动静就是说完了：OpenCode 偶尔写完不收尾）
const PROGRAMS = Object.freeze({ kimi: ['acp'], deepseek: ['acp'], glm: ['acp'], antigravity: ['acp'] });
const TOOL = { search: 'WebSearch', fetch: 'WebFetch', read: 'Read', execute: 'Bash' };

const tokensOf = u => {
  const n = v => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  return u && (n(u.inputTokens) || n(u.outputTokens)) ? { input: n(u.inputTokens), output: n(u.outputTokens), cached: n(u.cachedReadTokens) } : null;
};
// How this program is told which model to use, or null when it does not offer that one: answering with another model is worse than
// asking the slower way (OpenCode goes on with its own default after turning a name down).
function modelCall(opened, model) {
  const sessionId = opened.sessionId;
  if ((opened.models?.availableModels || []).some(m => m?.modelId === model)) return ['session/set_model', { sessionId, modelId: model }];
  const option = (opened.configOptions || []).find(o => o?.category === 'model' || o?.id === 'model');
  const values = (option?.options || []).flatMap(o => (Array.isArray(o?.options) ? o.options : [o]));   // plain or in groups
  return values.some(o => o?.value === model) ? ['session/set_config_option', { sessionId, configId: option.id, value: model }] : null;
}

function session({ send, prompt, model = null, cwd, version = '0', onText = null, onStep = null, onDone = () => {} }) {
  let id = 0, pending = '', talk = null, answer = '', failed = '', tokens = null, over = false, apart = false;
  let hello, opened, chosen, asked;
  const s = { started: false, heard: false, get retry() { return s.heard; }, resting: false, push, end, start };
  const say = m => send(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const ask = (method, params) => { say({ id: ++id, method, params }); return id; };
  function start() {
    hello = ask('initialize', { protocolVersion: 1, clientInfo: { name: 'super_agent', title: 'Super Agent', version },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  }
  function finish(error = '') { if (over) return; over = true; failed = String(error || ''); onDone(); }
  function question() {
    s.started = true;
    asked = ask('session/prompt', { sessionId: talk, prompt: [{ type: 'text', text: prompt }] });
  }
  function line(text) {
    let m = null;
    try { m = JSON.parse(text); } catch { return ''; }
    if (!m || typeof m !== 'object') return '';
    if (m.method && m.id !== undefined) {          // a chat answer changes nothing and runs nothing: every permission is turned down
      if (m.method === 'session/request_permission') {
        const no = (m.params?.options || []).find(o => o?.kind === 'reject_once');
        say({ id: m.id, result: { outcome: no ? { outcome: 'selected', optionId: no.optionId } : { outcome: 'cancelled' } } });
      } else say({ id: m.id, error: { code: -32601, message: 'not available' } });
      return '';
    }
    if (m.id !== undefined) {
      if (m.error) {
        const more = m.error.data?.details || m.error.data?.message;
        finish([m.error.message, typeof more === 'string' ? more : ''].filter(Boolean).join('：') || 'error');
      } else if (m.id === hello) {
        s.heard = true;
        opened = ask('session/new', { cwd, mcpServers: [] });
      } else if (m.id === opened) {
        talk = m.result?.sessionId;
        if (!talk) { finish('no session'); return ''; }
        const call = model ? modelCall(m.result, model) : null;
        if (model && !call) finish('no such model'); else if (call) chosen = ask(...call); else question();
      } else if (m.id === chosen) question();
      else if (m.id === asked) {
        tokens = tokensOf(m.result?.usage) ?? tokens;
        finish(m.result?.stopReason === 'refusal' ? 'refused' : '');
      }
      return '';
    }
    const u = m.method === 'session/update' && s.started && m.params?.sessionId === talk ? m.params.update : null;
    if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string' && u.content.text) {
      const said = (apart && answer ? '\n' : '') + u.content.text;   // what it says after a tool call is a new paragraph
      apart = false;
      s.resting = true;
      answer += said;
      onText?.(said);
      return said;
    }
    if (u?.sessionUpdate === 'agent_thought_chunk') { s.resting = false; onStep?.({ kind: 'think' }); }
    if (u?.sessionUpdate === 'tool_call') { apart = true; s.resting = false; onStep?.({ kind: 'tool', name: TOOL[u.kind] || String(u.title || ''), input: {} }); }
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

module.exports = { PROGRAMS, modelCall, session };
