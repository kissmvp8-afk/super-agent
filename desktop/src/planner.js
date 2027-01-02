'use strict';
// Runs the chosen AI's own program non-interactively (docs/desktop-planning-design.md). Three modes:
//   plan    write or check an outline, in a NEW EMPTY temporary folder (never the project folder), read only;
//   write   develop one module, in the app's work copy of the project (workspace.js), never the user's own folder;
//   review  check one fixed version, in a throwaway copy of exactly that version, read only where the program supports it.
//
// Safety by construction:
//   * the command line is constant per provider and mode (MODES below); the user's words never appear in it: the prompt goes in
//     through standard input or a file in the working folder; the few instruction arguments are Chinese without spaces, so even
//     Windows' cmd.exe cannot split or misread them; the only variable part is a model name, checked against MODEL (letters, digits
//     and . _ : / - only) and, for an API-key provider, required to be that provider's own model;
//   * only this provider's API key is in its environment (providers.childEnv), output is bounded, the run has a time limit and can
//     be cancelled, and the task file (or, in plan mode, the whole temporary folder) is removed afterwards.

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('./providers');
const codexLive = require('./codex-live');
const acpLive = require('./acp-live');
const { mcpArgs } = require('./browser-bridge');
const serverBridge = require('./server-bridge');
const { resolveProgram } = require('./shell-env');
const { CLAUDE_EFFORT } = require('./model-info');
const { webAccess } = require('./web-access');

class PlannerError extends Error {}

function stoppedError(message, aborted = false) {
  return Object.assign(new PlannerError(message), { aborted });
}

const PROMPT_FILE = 'request.md';
const TASK_FILE = '.super-agent-task.md';   // write and review: a hidden name that cannot clash with a project's own request.md
const READ_FILE = '请阅读当前文件夹中的request.md，严格按照其中的要求作答，只输出要求的内容。';
const READ_ATTACHED = '请严格按照附件request.md中的要求作答，只输出要求的内容。';
const WRITE_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求完成工作，最后按要求汇报。';
const WRITE_ATTACHED = '请按照附件.super-agent-task.md中的要求完成工作，最后按要求汇报。';
const CHECK_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求检查，不要修改任何文件，只输出要求的内容。';
// Antigravity answering without a person (-p): any command it wants to run is turned down and the run stops with no answer, so it is
// told not to run shell commands or modify files; read-only web search remains allowed when the prompt asks for online research.
const NO_COMMANDS = '不要运行任何命令或终端操作，也不要修改文件；若题目要求联网检索可直接使用只读网页搜索，否则直接根据文件内容和已有知识作答。';
const CHECK_ATTACHED = '请按照附件.super-agent-task.md中的要求检查，不要修改任何文件，只输出要求的内容。';

// Claude prints its answer as a stream of JSON events, so the app can show its progress as before and read how many tokens the run
// used (the last event). The answer itself is the same text as without these switches.
const CLAUDE_STREAM = Object.freeze(['--output-format', 'stream-json', '--verbose']);

// OpenCode (DeepSeek, GLM): the message goes before -f. -f takes several files, so a message after it is read as a second file and
// OpenCode stops at once with "File not found" (what made every DeepSeek run fail in 0.3 seconds).
const HEADLESS = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'plan', '-p', READ_FILE + NO_COMMANDS], input: 'file' },
  kimi: { args: ['-p', READ_FILE], input: 'file' },
  grok: { args: ['--prompt-file', PROMPT_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', providers.MODELS.deepseek.normal, READ_ATTACHED, '-f', PROMPT_FILE], input: 'file' },
  glm: { args: ['run', '-m', providers.MODELS.glm.hard, READ_ATTACHED, '-f', PROMPT_FILE], input: 'file' },
});

// Claude writing code may run the project's own tests, and only those: in -p with acceptEdits every command is turned down, so a
// change was handed in untested (2026-11-30: 「新加的检查我没能跑」). Codex runs commands inside its workspace sandbox already.
// Added only where the program is started without a shell (macOS, Linux): these rules have spaces, which cmd.exe would split.
const CLAUDE_TEST_COMMANDS = Object.freeze(['Bash(npm test)', 'Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npm run lint:*)',
  'Bash(npm run typecheck:*)', 'Bash(npm run build:*)', 'Bash(pnpm test:*)', 'Bash(yarn test:*)', 'Bash(node --test:*)',
  'Bash(npx tsc --noEmit:*)', 'Bash(npx vitest run:*)', 'Bash(npx jest:*)', 'Bash(pytest:*)',
  'Bash(python -m pytest:*)', 'Bash(python3 -m pytest:*)', 'Bash(python -m unittest:*)', 'Bash(python3 -m unittest:*)',
  'Bash(uv run pytest:*)', 'Bash(go test:*)', 'Bash(cargo test:*)', 'Bash(cargo check:*)']);

// Writing a module: allowed to change files in the working folder (each program's own "accept edits" mode); Codex additionally
// confines the commands it runs to that folder with its sandbox. Nothing here allows bypassing every permission check.
const WRITE = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'acceptEdits'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'accept-edits', '-p', WRITE_FILE], input: 'file' },
  kimi: { args: ['-y', '-p', WRITE_FILE], input: 'file' },
  grok: { args: ['--prompt-file', TASK_FILE, '--permission-mode', 'acceptEdits'], input: 'file' },
  deepseek: { args: ['run', '-m', providers.MODELS.deepseek.normal, WRITE_ATTACHED, '-f', TASK_FILE], input: 'file' },
  glm: { args: ['run', '-m', providers.MODELS.glm.hard, WRITE_ATTACHED, '-f', TASK_FILE], input: 'file' },
});

// Checking a version: read-only modes where the program has one; it always runs on a throwaway copy, so even a program without a
// read-only mode cannot change the work copy or the project.
const REVIEW = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'plan', '-p', CHECK_FILE + NO_COMMANDS], input: 'file' },
  kimi: { args: ['-p', CHECK_FILE], input: 'file' },
  grok: { args: ['--prompt-file', TASK_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', providers.MODELS.deepseek.normal, CHECK_ATTACHED, '-f', TASK_FILE], input: 'file' },
  glm: { args: ['run', '-m', providers.MODELS.glm.hard, CHECK_ATTACHED, '-f', TASK_FILE], input: 'file' },
});

// Codex without its own tools. code_mode_host is left out here: its current models reach every MCP tool through it.
const CODEX_BARE = Object.freeze([...['shell_tool','unified_exec','apps','plugins','view_image','image_generation','multi_agent'].flatMap(feature => ['--disable',feature]), '-c', 'web_search="disabled"']);
// For memory maintenance the input is text, with no project, shell, plugins or model tools.
const TEXT = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'], input: 'stdin' },
  codex: { args: ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only',
    ...CODEX_BARE, '--disable', 'code_mode_host', '-'], input: 'stdin' },
  kimi: { args: ['--print', '--agent-file', 'agent.yaml'], input: 'stdin' },
});
// The 调研层's AI web search (ai-web-search.js): read-only like plan mode, in a new empty folder, with each program's own web search
// turned on. Claude may use WebSearch only (Anthropic's search backend), not WebFetch, which would fetch pages from this computer;
// Codex's hosted web_search is set to live; Antigravity and Kimi search on their own in their plan/print modes, Grok in its plan mode;
// OpenCode (DeepSeek, GLM) gets its search switched on by runOnce (web-access.js).
const SEARCH = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'plan', '--allowedTools', ...webAccess('claude', { fetch: false }).allow], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', ...webAccess('codex').front, '-'], input: 'stdin' },
  antigravity: HEADLESS.antigravity,
  kimi: HEADLESS.kimi,
  grok: { args: [...HEADLESS.grok.args, ...webAccess('grok', { fetch: false }).args], input: 'file' },
  deepseek: HEADLESS.deepseek,
  glm: HEADLESS.glm,
});
const MODES = Object.freeze({ plan: HEADLESS, write: WRITE, review: REVIEW, text: TEXT, search: SEARCH });
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

const { SESSION_ID, RESUME_MISSING, canResume, codexSession } = require('./session-ids');
const OPENCODE_PREFIX = Object.freeze({ deepseek: 'deepseek/', glm: 'zhipuai/' });

// How hard the program is asked to think on this run, and how: { requested, sent, how } where how is 'flag' (a command-line switch),
// 'model-id' (Antigravity: the level is part of the model id), 'alias' (Claude's own default for sonnet / opus, model-info.js),
// 'inherit' (nothing sent: the program's own setting decides, not known here) or 'unsupported' (this program cannot be told per run).
const ANTIGRAVITY_LEVEL = /^(gemini-[0-9][a-z0-9.]*-[a-z]+)-(low|medium|high|xhigh)$/;
function effortOf(id, model = null, effort = null) {
  id = providers.canonical(id);
  const requested = providers.EFFORTS.includes(effort) ? effort : null;
  if (id === 'claude') {
    if (model === 'haiku') return { requested, sent: null, how: requested ? 'unsupported' : 'inherit' };
    if (requested) return { requested, sent: requested, how: 'flag' };
    const alias = model ? CLAUDE_EFFORT[model] : null;
    return { requested: null, sent: alias || null, how: alias ? 'alias' : 'inherit' };
  }
  if (id === 'codex') return requested ? { requested, sent: requested, how: 'flag' } : { requested: null, sent: null, how: 'inherit' };
  if (id === 'antigravity') {
    const m = typeof model === 'string' && model.match(ANTIGRAVITY_LEVEL);
    if (!m) return { requested, sent: null, how: requested ? 'unsupported' : 'inherit' };
    return { requested, sent: requested || m[2], how: 'model-id' };
  }
  return { requested, sent: null, how: requested ? 'unsupported' : 'inherit' };
}

// The model actually sent for this effort: Antigravity's level lives in the id (gemini-4-neon-high -> gemini-4-neon-xhigh).
function modelWithEffort(id, model, effort) {
  if (providers.canonical(id) !== 'antigravity' || !providers.EFFORTS.includes(effort) || typeof model !== 'string') return model;
  const m = model.match(ANTIGRAVITY_LEVEL);
  return m ? m[1] + '-' + effort : model;
}

// The constant command line with the chosen model (null: the program's own default) and, where the program takes one, the reasoning
// effort for this run. Throws for a model that is not allowed (providers.modelAllowed).
// resume: the session to go on with (write mode, Claude and Codex only: canResume), else null.
function argsFor(id, mode, model = null, effort = null, resume = null) {
  id = providers.canonical(id);
  const table = MODES[mode];
  const spec = table && table[id];
  if (!spec) return null;
  if (effort !== null && effort !== undefined && !providers.EFFORTS.includes(effort)) throw new PlannerError('思考强度只能是 ' + providers.EFFORTS.join(' / '));
  if (resume !== null && resume !== undefined) {
    if (!canResume(id, mode)) throw new PlannerError('这一家不能接着上一轮的会话');
    if (typeof resume !== 'string' || !SESSION_ID.test(resume)) throw new PlannerError('会话编号不对');
  }
  const args = [...spec.args];
  // Codex: every switch stays before `resume` (its sandbox, model and effort apply to the resumed run), the prompt still from stdin.
  if (resume && id === 'codex') args.splice(args.length - 1, 1, 'resume', resume, '-');
  else if (resume && id === 'claude') args.push('--resume', resume);
  const codexEffort = id === 'codex' && effort ? ['-c', 'model_reasoning_effort="' + effort + '"'] : [];
  if (model === null || model === undefined) {
    if (OPENCODE_PREFIX[id]) {
      const preset = args[args.indexOf('-m') + 1];
      if (!providers.modelAllowed(id, preset)) throw Object.assign(new PlannerError('这个模型不在允许范围内'), { forbidden: true });
    }
    if (id === 'claude' && effort) return ['--effort', effort, ...args];
    if (codexEffort.length) return [args[0], ...codexEffort, ...args.slice(1)];
    return args;
  }
  if (typeof model !== 'string' || !MODEL.test(model)) throw new PlannerError('模型名称只能用字母、数字和 . _ : / -，不能有空格');
  if (!providers.modelAllowed(id, model)) {
    throw Object.assign(new PlannerError(providers.provider(id).name + ' 只允许用 ' + providers.ALLOWED_MODELS[id].join('、') + '，不能用「' + model + '」'), { forbidden: true });
  }
  if (OPENCODE_PREFIX[id]) {
    if (!model.startsWith(OPENCODE_PREFIX[id])) throw new PlannerError('这一家的模型名称要以 ' + OPENCODE_PREFIX[id] + ' 开头');
    args[args.indexOf('-m') + 1] = model;
    return args;
  }
  if (id === 'claude') {   // the app also sets how hard Claude thinks: this run's effort, else model-info.js's default for the alias
    const sent = effortOf(id, model, effort).sent;
    return ['--model', model, ...(sent ? ['--effort', sent] : []), ...args];
  }
  if (id === 'codex') return [args[0], '-m', model, ...codexEffort, ...args.slice(1)];
  if (id === 'antigravity') return ['--model', modelWithEffort(id, model, effort), ...args];
  return ['-m', model, ...args];   // kimi, grok
}

const MAX_OUTPUT = 2 * 1024 * 1024;    // what the AI says
const MAX_EVENTS = 64 * 1024 * 1024;   // the raw event stream around it: every token, thought and tool result comes wrapped in JSON
const TOO_LONG = 'AI 返回的内容太长了';
const SEND_TAIL = 120 * 1024;   // what goes to the backend: the end of the output, where the marked answer is
const TIMEOUT_MS = 15 * 60 * 1000;
const WRITE_TIMEOUT_MS = 45 * 60 * 1000;
const timeoutFor = (mode, timeout) => timeout || (mode === 'write' ? WRITE_TIMEOUT_MS : TIMEOUT_MS);

// Told to an AI that writes code: past the limit it is stopped and this round's changes are thrown away.
const writeTimeNote = () => '\n\n时间：这一步最多 ' + Math.round(WRITE_TIMEOUT_MS / 60000) + ' 分钟，到点会被停下，没交回的改动全部作废。'
  + '先做出能跑通的完整版本，有时间再打磨；没来得及做的如实写进汇报，按时交回。';

// Cuts an event stream into lines. One event is one line, and a tool result with a whole file in it is a long one: a line that opens
// like an event may be as long as the event stream itself, any other line is words and has the limit of words. over(): a line that
// never ends went past its limit. A piece without a line break is only put aside, so a long line is not searched again with each piece.
function lineCutter() {
  let pending = '', event = null, over = false;
  return {
    push(chunk) {
      if (over) return [];
      pending += chunk;
      let lines = [];
      if (chunk.includes('\n')) { lines = pending.split('\n'); pending = lines.pop(); event = null; }
      if (pending.length > MAX_OUTPUT) {
        event ??= pending.trimStart()[0] === '{';
        if (!event || pending.length > MAX_EVENTS) { over = true; pending = ''; }
      }
      return lines;
    },
    rest() { const last = pending; pending = ''; return last; },
    over: () => over,
  };
}

// Claude's event stream (CLAUDE_STREAM) turned back into text: what it says along the way (for the progress view), its final answer
// and the tokens of the run. A line that is not one of its events is kept as plain text, so an older program still works.
// onStep (optional) hears what Claude is doing as it goes: { kind: 'tool', name, input } for a tool call, { kind: 'think' } and
// { kind: 'text' } when it is thinking or writing again (doing.js turns these into the coordinator's 「正在…」 line).
// onDelta (optional) hears each piece of text as Claude writes it (--include-partial-messages, asked for with run's onText): what a
// coordinator says shows while it is still being written (reply-draft.js).
function claudeStream(onStep = null, onDelta = null) {
  const step = event => { if (onStep) try { onStep(event); } catch { /* only a label */ } };
  const cutter = lineCutter();
  let result = null, usage = null, failed = false, session = null;
  const line = text => {
    const trimmed = text.trim();
    if (!trimmed) return '';
    let event = null;
    if (trimmed[0] === '{') try { event = JSON.parse(trimmed); } catch { event = null; }
    if (!event || typeof event.type !== 'string') return text + '\n';
    if (typeof event.session_id === 'string' && SESSION_ID.test(event.session_id)) session = event.session_id;
    if (event.type === 'stream_event') {
      const inner = event.event;
      if (onDelta && inner?.type === 'content_block_delta' && inner.delta?.type === 'text_delta' && typeof inner.delta.text === 'string')
        try { onDelta(inner.delta.text); } catch { /* only a preview */ }
      return '';
    }
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const part of event.message.content) {
        if (part?.type === 'tool_use' && typeof part.name === 'string') step({ kind: 'tool', name: part.name, input: part.input && typeof part.input === 'object' ? part.input : {} });
        else if (part?.type === 'thinking') step({ kind: 'think' });
        else if (part?.type === 'text') step({ kind: 'text' });
      }
      return event.message.content.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text + '\n'
        : part?.type === 'tool_use' && typeof part.name === 'string' ? '（' + part.name + '）\n' : '').join('');
    }
    if (event.type === 'result') {
      if (typeof event.result === 'string') result = event.result;
      if (event.usage && typeof event.usage === 'object') usage = event.usage;
      failed = event.is_error === true;
    }
    return '';
  };
  return {
    push: chunk => cutter.push(chunk).map(line).join(''),
    end() {
      const rest = line(cutter.rest());
      return { rest, result, failed, tokens: tokensOf(usage), session };
    },
    over: cutter.over,
  };
}

// Tokens of one run as {input, output, cached} (input includes what was read from the program's cache), or null when unknown.
function tokensOf(usage) {
  if (!usage) return null;
  const n = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const cached = n(usage.cache_read_input_tokens);
  const input = n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + cached;
  const output = n(usage.output_tokens);
  return input || output ? { input, output, cached } : null;
}

// Codex turn.completed usage ({ input_tokens, cached_input_tokens, output_tokens }): input_tokens already includes cached_input_tokens.
function codexTokensOf(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const n = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const cached = n(usage.cached_input_tokens);
  const input = Math.max(n(usage.input_tokens), cached);
  const output = n(usage.output_tokens);
  return input || output ? { input, output, cached } : null;
}

// Codex's JSONL event stream (`codex exec --json`) turned back into text, live tool/thinking steps, final answer, tokens and session.
// Any line that is not a Codex JSON event passes straight through as plain text, so stand-in scripts and older Codex versions still work.
const CODEX_STREAM_EVENTS = Object.freeze(new Set([
  'thread.started', 'turn.started', 'turn.completed', 'turn.failed',
  'item.started', 'item.updated', 'item.completed', 'error',
]));

function codexItemText(item) {
  if (typeof item?.text === 'string') return item.text;
  if (Array.isArray(item?.content)) {
    const parts = item.content.map(p => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean);
    if (parts.length) return parts.join('\n');
  }
  return null;
}

function codexStream(onStep = null, onDelta = null) {
  const step = event => { if (onStep) try { onStep(event); } catch { /* only a label */ } };
  const emitDelta = text => { if (onDelta && text) try { onDelta(text); } catch { /* only a preview */ } };
  const cutter = lineCutter();
  let result = null, tokens = null, failed = false, error = null, session = null;
  let sawEvent = false, sawPlain = false;
  const seenItems = new Map();
  const sentText = new Map();

  const claimItem = (key, detail) => {
    if (!key) return 'first';
    const prev = seenItems.get(key);
    if (prev === undefined) { seenItems.set(key, detail); return 'first'; }
    if (prev === '' && detail) { seenItems.set(key, detail); return 'update'; }
    return null;
  };

  const line = (text, isEnd = false) => {
    const trimmed = text.trim();
    if (!trimmed) return isEnd ? text : (sawEvent ? '' : text + '\n');
    let event = null;
    if (trimmed[0] === '{') try { event = JSON.parse(trimmed); } catch { event = null; }
    const isCodexEvent = Boolean(
      event && typeof event === 'object' && typeof event.type === 'string' && CODEX_STREAM_EVENTS.has(event.type)
      && (event.type !== 'error' || typeof event.message === 'string' || (event.error && typeof event.error === 'object') || sawEvent)
      && (!event.type.startsWith('item.') || (event.item && typeof event.item === 'object' && typeof event.item.type === 'string'))
    );
    if (!isCodexEvent) {
      sawPlain = true;
      return isEnd ? text : text + '\n';
    }
    sawEvent = true;
    if (event.type === 'thread.started') {
      const tid = typeof event.thread_id === 'string' ? event.thread_id : (typeof event.session_id === 'string' ? event.session_id : null);
      if (tid && SESSION_ID.test(tid)) session = tid;
      return '';
    }
    if (event.type === 'item.started' || event.type === 'item.updated' || event.type === 'item.completed') {
      const item = event.item;
      const key = typeof item.id === 'string' && item.id ? item.id : null;
      if (item.type === 'reasoning') {
        if (claimItem(key, 'think')) step({ kind: 'think' });
        return '';
      }
      if (item.type === 'web_search') {
        const query = typeof item.query === 'string' && item.query ? item.query
          : (typeof item.action?.query === 'string' ? item.action.query : '');
        const claim = claimItem(key, query);
        if (claim) {
          step({ kind: 'tool', name: 'WebSearch', input: { query } });
          return claim === 'first' ? '（WebSearch）\n' : '';
        }
        return '';
      }
      if (item.type === 'command_execution') {
        const command = typeof item.command === 'string' ? item.command : '';
        const claim = claimItem(key, command);
        if (claim) {
          step({ kind: 'tool', name: 'Bash', input: { command } });
          return claim === 'first' ? '（Bash）\n' : '';
        }
        return '';
      }
      if (item.type === 'file_change') {
        const filePath = Array.isArray(item.changes) && typeof item.changes[0]?.path === 'string' ? item.changes[0].path : '';
        const claim = claimItem(key, filePath);
        if (claim) {
          step({ kind: 'tool', name: 'Edit', input: { path: filePath } });
          return claim === 'first' ? '（Edit）\n' : '';
        }
        return '';
      }
      if (item.type === 'mcp_tool_call') {
        const toolName = item.server ? 'mcp__' + item.server + '__' + (item.tool || '') : (item.tool || 'mcp');
        let input = {};
        if (item.arguments && typeof item.arguments === 'object') input = item.arguments;
        else if (typeof item.arguments === 'string') {
          try { const parsed = JSON.parse(item.arguments); if (parsed && typeof parsed === 'object') input = parsed; } catch { /* ignore */ }
        }
        const claim = claimItem(key, toolName);
        if (claim) {
          step({ kind: 'tool', name: toolName, input });
          return claim === 'first' ? '（' + toolName + '）\n' : '';
        }
        return '';
      }
      if (item.type === 'todo_list') {
        const claim = claimItem(key, 'todo');
        if (claim) {
          step({ kind: 'tool', name: 'TodoWrite', input: {} });
          return claim === 'first' ? '（TodoWrite）\n' : '';
        }
        return '';
      }
      if (item.type === 'agent_message') {
        if (claimItem(key, 'text')) step({ kind: 'text' });
        const textKey = key || '__anon_agent_message__';
        const deltaStr = typeof event.delta === 'string' ? event.delta : (typeof item.delta === 'string' ? item.delta : null);
        const fullText = codexItemText(item);
        if (deltaStr) {
          emitDelta(deltaStr);
          sentText.set(textKey, (sentText.get(textKey) || '') + deltaStr);
        } else if (fullText !== null) {
          const prev = sentText.get(textKey) || '';
          if (fullText && fullText.startsWith(prev)) {
            const diff = fullText.slice(prev.length);
            if (diff) emitDelta(diff);
            sentText.set(textKey, fullText);
          } else if (fullText && fullText !== prev) {
            emitDelta(fullText);
            sentText.set(textKey, fullText);
          }
        }
        if (event.type === 'item.completed') {
          const finalText = fullText !== null ? fullText : (sentText.get(textKey) ?? null);
          if (!key) sentText.delete(textKey);
          if (finalText !== null) {
            if (result === null) result = finalText;
            else if (finalText) result = result ? result + '\n' + finalText : finalText;
            return finalText ? finalText + '\n' : '';
          }
        }
        return '';
      }
      return '';
    }
    if (event.type === 'turn.completed') {
      failed = false;
      error = null;
      const t = codexTokensOf(event.usage);
      if (t) {
        tokens = tokens
          ? { input: tokens.input + t.input, output: tokens.output + t.output, cached: tokens.cached + t.cached }
          : t;
      }
      return '';
    }
    if (event.type === 'turn.failed' || event.type === 'error') {
      failed = true;
      const msg = typeof event.error?.message === 'string' ? event.error.message
        : typeof event.error === 'string' ? event.error
        : typeof event.message === 'string' ? event.message : '';
      if (msg) error = msg;
      return '';
    }
    return '';
  };

  return {
    push: chunk => cutter.push(chunk).map(l => line(l, false)).join(''),
    end() {
      const last = cutter.rest(), rest = last ? line(last, true) : '';
      return { rest, result, failed, error, tokens, session, sawEvent, sawPlain };
    },
    sawEvent: () => sawEvent,
    over: cutter.over,
  };
}

// Codex prints the run's total at the end ("tokens used 12,345"); only the total is known.
function codexTokens(text) {
  const all = [...String(text || '').matchAll(/tokens used\D{0,4}([\d,]+)/gi)];
  const total = all.length ? Number(all.at(-1)[1].replace(/,/g, '')) : NaN;
  return Number.isFinite(total) && total > 0 ? { total } : null;
}

// Stop a program and whatever it started. One SIGTERM to its group is not enough (2026-12-25, macOS CI): a child that is just being
// forked can miss it, and a program may ignore it; either would go on working after 「停下」. So the group is told once more when the
// program itself is gone, and whatever is still there after KILL_MS is ended for good.
const KILL_MS = 5000;
function killTree(child, platform, grace = KILL_MS) {
  if (platform === 'win32') {
    try { execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); }
    catch { try { child.kill(); } catch { /* gone */ } }
    return;
  }
  const tell = signal => { try { process.kill(-child.pid, signal); return true; } catch { return false; } };   // false: nobody left
  if (!tell('SIGTERM')) try { child.kill(); } catch { /* gone */ }
  if (child.exitCode === null && child.signalCode === null) child.once('exit', () => tell('SIGTERM'));
  setTimeout(() => tell('SIGKILL'), grace).unref();
}

// Why a program ended badly, in plain words, when its own output says so (the page turns these into one sentence and a "帮我解决"
// button: renderer/friendly.js). Quota first: a used-up quota is often reported with an HTTP status that looks like a sign-in problem.
const QUOTA_SIGNS = /usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota/i;
const LOGIN_SIGNS = /not logged in|log ?in again|please (run )?\/?log ?in|login required|unauthori[sz]ed|\b401\b|invalid api key|authentication (failed|error|required)|token (has )?expired/i;
const NET_SIGNS = /\b(?:ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b|fetch failed|getaddrinfo|network is unreachable|could not resolve host/i;   // this computer's own network
const OFFLINE_SIGNS = /service (?:temporarily )?unavailable|bad gateway|gateway timeout|connection (?:refused|reset|failed)|ECONN(?:REFUSED|RESET)|EAI_AGAIN|ENETUNREACH|\b(?:502|503|504)\b/i;
// The program itself is not all there (an install or update cut off half way): it dies the moment it starts, before doing anything.
// Read only from what it printed first and only when it printed little else, so an error from the AI's own work (a test it ran that
// misses a module) is never taken for it.
const BROKEN_SIGNS = /Missing optional dependency|Reinstall (?:Codex|Claude)|cannot execute binary file|bad CPU type in executable|exec format error|Killed: 9|code signature|Library not loaded|dyld(?:\[\d+\])?: |placeholder.*(?:native|binary)|native binary (?:is )?(?:missing|not found)/i;
const BROKEN_WORDS = ' 的程序没装完整，打不开了（多半是上次安装或更新被打断）';
function brokenRun({ code, signal, said, received }) {
  if (code === 0) return false;
  if (received > 4000) return false;   // it ran and talked: whatever went wrong came later
  if (signal === 'SIGKILL' || signal === 'SIGSEGV' || signal === 'SIGBUS' || signal === 'SIGILL') return true;   // stopped by the system at once
  return BROKEN_SIGNS.test(said);
}
// The model the app asked for is not one this program or account knows (a wrong model id, or one the account may not use).
const MODEL_SIGNS = /model_not_found|ProviderModelNotFound|issue with the selected model|may not exist or you may not have access|model\b.{0,60}?(?:is not supported|not supported when|is not available|not available|does not exist|not found)|unknown model|invalid model|unsupported model/i;
const MODEL_WORDS = ' 用不了指定的模型，这个模型不可用（模型名不对，或账号用不了它）';
// What the program itself said when it failed, as the last few lines, so a person (and the 换人 note) sees the real reason and not
// only our summary (2026-11-29: DeepSeek through OpenCode failed in 0.3 s, before any message, and only "没有正常完成" was kept).
// Keys and tokens are blanked; colour codes and our own paths are dropped.
function rawDetail(text) {
  const plain = String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  const lines = plain.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const tail = lines.slice(-6).join(' | ').slice(-400);
  const scrubbed = tail && require('./redaction').scrubText(tail);
  return scrubbed ? scrubbed.text.replace(/(?:\/Users|\/home)\/[^\s/|]+/g, '~') : '';
}

function failureWords(name, said, { broken = false } = {}) {
  if (broken) return name + BROKEN_WORDS;
  if (MODEL_SIGNS.test(said)) return name + MODEL_WORDS + '，请在「AI 助手」里换一个模型';
  if (QUOTA_SIGNS.test(said)) return name + ' 的额度用完了';
  if (LOGIN_SIGNS.test(said)) return name + ' 需要重新登录';
  if (NET_SIGNS.test(said)) return name + ' 连不上，网络好像断了';
  if (OFFLINE_SIGNS.test(said)) return name + ' 的服务暂时连不上';
  return name + ' 没有正常完成（可能需要重新登录，或额度用完了）';
}

// Antigravity's own notice (stderr) when a step wanted somebody to press 「允许」 and nobody could: -p turns it down, ends with exit code 0
// and often hands back nothing (2026-12-24 实测: every search on the user's Mac). Any version's wording: "... auto-denied".
const DENIED_SIGNS = /headless mode cannot prompt for|auto-denied/i;
const deniedWords = (name, mode) => name + (mode === 'search' ? ' 要联网搜索时' : ' 有一步') + '需要人点「允许」，后台没人能点，被它自己拦下了';

// Run once. Returns {output, tail} (tail: what to hand to the backend). PlannerError with a plain message otherwise; `aborted` is
// true on it when the run was cancelled (signal), so the caller can tell a stop from a failure.
// The last resort: a model the program turned down is not asked for again for 6 hours (2026-12-05, was a week: an account upgraded meanwhile gets its model back the same day), and the program's own default model is used
// meanwhile, said in one sentence (main.js). The person's choice comes back by itself after that. Kept in a small file when the app gives one.
const MODEL_RETRY_MS = 6 * 3600 * 1000;
const turnedDown = { file: null, data: {} };
function rememberModelsIn(file) {
  turnedDown.file = file;
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); turnedDown.data = v && typeof v === 'object' ? v : {}; } catch { turnedDown.data = {}; }
}
function modelTurnedDown(id, model, now = Date.now()) {
  const at = turnedDown.data[id + ' ' + model];
  return Number.isFinite(at) && now - at < MODEL_RETRY_MS;
}
function noteTurnedDown(id, model, now = Date.now()) {
  turnedDown.data[id + ' ' + model] = now;
  if (turnedDown.file) { try { fs.writeFileSync(turnedDown.file, JSON.stringify(turnedDown.data)); } catch { /* kept in memory */ } }
}

// Runs once; when the account turns the chosen model down, once more with the program's own default model (no -m), and says so
// (onModelFallback, and modelFallback on the result) so the work goes on instead of stopping on a message about signing in.
// The app is closing: every program started here ends now, whatever it started included, and no new one begins. Resolves once they are
// really gone; one that ignores being told is ended for good after `grace`. (On Unix each runs in its own group, so without this it
// would outlive the app and go on spending quota with nobody left to read its answer.)
const leaving = new AbortController();
const programs = new Set();
const note = child => { programs.add(child); child.once('close', () => programs.delete(child)); return child; };
const groupLives = child => {
  if (!child.pid) return false;
  if (process.platform === 'win32') return child.exitCode === null && child.signalCode === null;
  try { process.kill(-child.pid, 0); return true; } catch { return false; }
};
const running = () => programs.size > 0;
async function leave({ grace = 2500, most = 5000 } = {}) {
  const all = [...programs];
  leaving.abort();
  const began = Date.now();
  let forced = false;
  for (;;) {
    const left = all.filter(groupLives);
    const waited = Date.now() - began;
    if (!left.length || waited > most) return left.length;
    if (!forced && waited > grace) {
      forced = true;
      for (const child of left) try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    await new Promise(done => setTimeout(done, 50));
  }
}

function run(id, prompt, options = {}) {
  return runHere(id, prompt, { ...options, signal: options.signal ? AbortSignal.any([options.signal, leaving.signal]) : leaving.signal });
}
async function runHere(id, prompt, options) {
  const canon = providers.canonical(id);
  if (canon === 'openai-compat') {
    return require('./transports/http-agent-loop').runHttp(prompt, {
      ...options, timeout: timeoutFor(options.mode, options.timeout),
      effortRecord: effortOf(canon, options.model, options.effort),
    });
  }
  const model = options.model;
  // A provider with an allowlist must never fall back to the CLI's unrestricted default.
  const limited = Boolean(providers.ALLOWED_MODELS[canon]);
  if (limited) {
    const sent = model || providers.ALLOWED_MODELS[canon][0];
    const outOfModels = () => Object.assign(new PlannerError(providers.provider(canon).name + ' 的账号现在用不了 ' + sent
      + '，这次不用它'), { modelUnavailable: true, providerUnavailable: true });
    if (modelTurnedDown(canon, sent)) throw outOfModels();
    try {
      return await runOnce(id, prompt, options);
    } catch (error) {
      if (!error || !error.modelUnavailable || options.signal?.aborted) throw error;
      noteTurnedDown(canon, sent);
      throw outOfModels();
    }
  }
  const fallback = async () => {
    if (options.blindReview && (options.flowRepair || options.blindReview.mode === 'degraded'))
      throw new PlannerError('盲审型号不可用，不能切换到默认型号');
    options.onModelFallback?.({ provider: canon, model });
    const result = await runOnce(id, prompt, { ...options, model: null });
    return { ...result, modelFallback: { provider: canon, from: model } };
  };
  if (model && modelTurnedDown(canon, model)) return fallback();
  try {
    return await runOnce(id, prompt, options);
  } catch (error) {
    if (!model || !error || !error.modelUnavailable || options.signal?.aborted) throw error;
    noteTurnedDown(canon, model);
    return fallback();
  }
}

// When spawning a .cmd/.bat shim via cmd.exe (shell: true on Windows), arguments containing =, comma, quotes, braces, or spaces
// must be wrapped in double quotes with internal quotes escaped so cmd.exe does not split or strip them before reaching the binary.
function winShellArg(arg) {
  const s = String(arg);
  if (/^[A-Za-z0-9_./:\\-]+$/.test(s)) return s;
  return '"' + s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

// One chat answer, word by word, from a program that keeps a conversation open on stdin and stdout: Codex (codex-live.js), or one that
// speaks ACP (acp-live.js). null: it did not get as far as taking the question, ask it the usual one-shot way.
const LIVE = Object.freeze({ codex: { args: codexLive.ARGS, session: codexLive.session, helloMs: codexLive.HELLO_MS },
  ...Object.fromEntries(Object.entries(acpLive.PROGRAMS).map(([id, args]) => [id, { args, session: acpLive.session, helloMs: 8000 }])) });
const OPEN_MS = 20000;           // it speaks the protocol, but the conversation is still not open (OpenCode reading its model list)
const REST_MS = 30000;           // it said something and then nothing at all for this long, not even that it is done: that was the answer
const notLive = new Set();       // programs that turned out not to speak it, while the app runs
const notCodexJson = new Set();  // codex binaries that turned out not to accept `exec --json`, while the app runs
const CODEX_NO_JSON = /(?:unexpected argument|unknown (?:option|flag|argument)|unrecognized (?:option|flag|argument)|invalid (?:option|flag)|not (?:defined|recognized|supported)).{0,40}--?json|--?json.{0,40}(?:not (?:recognized|supported|defined|valid)|unknown|unexpected|unrecognized|invalid)/i;
function liveChat({ id, where, dir, childEnv, platform, prompt, model, effort, limit, silence, signal, onText, onStep, onExecuted, onProgress, rest = REST_MS, more = null }) {
  return new Promise((resolve, reject) => {
    const child = note(spawn(where.file, [...LIVE[id].args, ...(more || [])], { cwd: dir, env: { ...childEnv, PWD: dir }, shell: where.shell, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32' }));
    const name = providers.provider(id).name;
    let errors = '', quiet = null, still = null, finished = false;
    const timers = [];
    const over = (settle, value) => {
      if (finished) return;
      finished = true;
      timers.forEach(clearTimeout); clearTimeout(quiet); clearTimeout(still);
      signal?.removeEventListener('abort', abort);
      if (child.pid) killTree(child, platform);       // it stays open for more questions; this one is answered
      settle(value);
    };
    const stop = (message, aborted = false, more = {}) => over(reject, Object.assign(stoppedError(message, aborted), { provider: id }, more));
    const abort = () => stop('已取消', true);
    const usual = () => { if (!talk.retry) notLive.add(id + ' ' + where.file); over(resolve, null); };
    const done = () => {
      const end = talk.end();
      if (!talk.started) { usual(); return; }
      if (end.over && !end.failed && end.answer.length > MAX_OUTPUT) { stop(TOO_LONG); return; }
      if (end.over && !end.failed && end.answer.trim()) { over(resolve, end); return; }
      if (id !== 'codex' && end.over && !end.failed) { over(resolve, null); return; }   // it stopped without a word: ask once more, the usual way
      const said = end.failed || errors;
      over(reject, Object.assign(new PlannerError(said ? failureWords(name, said) : name + ' 结束了，但什么都没有交回'), { provider: id },
        rawDetail(said) ? { detail: rawDetail(said) } : {}, MODEL_SIGNS.test(said) ? { modelUnavailable: true } : said ? {} : { noReport: true }));
    };
    const talk = LIVE[id].session({ send: line => { if (child.stdin.writable) child.stdin.write(line); }, prompt, model, effort, cwd: dir, onStep, onDone: done,
      onText: text => { clearTimeout(quiet); try { onText(text); } catch { /* only a preview */ } } });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let received = 0, kept = 0;   // all it printed, and the words in it
    child.stdout.on('data', chunk => {
      if (finished) return;
      if ((received += chunk.length) > MAX_EVENTS) { stop(TOO_LONG); return; }
      if (!talk.heard && !/^\s*(\{|$)/.test(chunk)) { usual(); return; }   // it prints words: not this protocol
      const text = talk.push(chunk);
      kept += text.length;
      // the pieces and the finished answer are the same words, and a program may send only one of them: the longer of the two counts
      if (Math.max(kept, talk.end().answer.length) > MAX_OUTPUT) { stop(TOO_LONG); return; }
      if (text) onProgress(text);
      clearTimeout(still);
      if (!finished && talk.resting) still = setTimeout(() => over(resolve, talk.end()), rest);
    });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.on('error', usual);
    child.on('close', done);
    if (onExecuted) child.once('spawn', onExecuted);
    timers.push(setTimeout(() => { if (!talk.heard) usual(); }, LIVE[id].helloMs));
    timers.push(setTimeout(() => { if (!talk.started) usual(); }, OPEN_MS));
    timers.push(setTimeout(() => stop('AI 太久没有完成（超过 ' + Math.round(limit / 60000) + ' 分钟），已停止', false, { timedOut: true }), limit));
    if (silence && silence < limit) quiet = setTimeout(() => stop('AI 太久没有回答，已停止', false, { timedOut: true }), silence);
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    talk.start();
  });
}

async function runOnce(id, prompt, { mode = 'plan', cwd = null, model = null, secret = null, env = process.env, platform = process.platform,
  timeout = null, onProgress = () => {}, onStep = null, onExecuted = null, signal = null, stageRefs = null, effort = null, browser = null, servers = null,
  resume = null, onText = null, onWords = null, silence = null, rest = undefined, web = false } = {}) {
  id = providers.canonical(id);
  const spec = MODES[mode] && MODES[mode][id];
  if (!spec) throw new PlannerError(mode === 'plan' ? '这一家暂时不能用来做规划，请在“AI 助手”里换一家' : mode === 'search' ? '这一家没有自带的联网搜索' : '这一家暂时不能用来写代码或检查');
  // 沿用纯文字模式关闭内置命令及用户工具，只装这一轮的只读工具。带附件时保留原来的读附件能力。
  const lookupText = servers?.lookup && !stageRefs && TEXT[id];
  let args = argsFor(id, lookupText ? 'text' : mode, model, effort, resume);
  if (lookupText && id === 'claude') args.splice(args.indexOf('--mcp-config'), 2);
  if (lookupText && id === 'codex') args.splice(args.indexOf('code_mode_host') - 1, 2);
  // onText: what the program writes (stdout only), as it writes it. Claude is asked for its text piece by piece for that.
  // onWords: the same for a step of the work (live-words.js); its answer still comes from the program's usual run, but for ChatGPT, which
  // writes piece by piece only through its app-server.
  const hear = onText || onWords, live = typeof hear === 'function';
  if (live && id === 'claude' && args.includes('--verbose')) args.splice(args.indexOf('--verbose') + 1, 0, '--include-partial-messages');
  const sentEffort = effortOf(id, model, effort);
  // The 浏览器小窗 (browser-bridge.js): one more MCP server for this run, only in write mode and only for a program that takes it.
  const browserArgs = mode === 'write' ? mcpArgs(id, browser) : null;
  if (browser && mode === 'write' && !browserArgs) throw new PlannerError(providers.provider(id).name + ' 暂时不能操作浏览器小窗');
  if (browserArgs) {
    const expanded = id === 'claude' ? browserArgs.flatMap(a => (a === 'mcp__browser' ? ['mcp__browser', 'mcp__browser__*'] : [a])) : browserArgs;
    args = id === 'codex' ? [args[0], ...expanded, ...args.slice(1)] : [...expanded, ...args];
  }
  // The person's own servers (server-bridge.js): one more MCP server for this run, for a program that takes one; the others go without.
  const wired = servers && !browserArgs && (mode !== 'text' || servers.lookup) && mode !== 'search' ? serverBridge.wiring(id, servers, env) : null;
  if (wired && servers.act && mode === 'plan' && id === 'claude') args[args.indexOf('--permission-mode') + 1] = 'default';   // plan mode keeps it from acting; its folder is empty and nothing else is allowed
  if (wired?.front) args = [args[0], ...wired.front, ...args.slice(1)];
  // web: this read-only run may look things up online and open pages (web-access.js); search mode carries its switches itself
  const online = web && mode === 'plan' ? webAccess(id) : mode === 'search' ? { env: webAccess(id, { fetch: false }).env } : {};
  if (online.front) args = [args[0], ...online.front, ...args.slice(1)];
  if (online.args) args = [...args, ...online.args];
  if (typeof prompt !== 'string' || !prompt) throw new PlannerError('没有要发给 AI 的内容');
  const isolated = mode === 'plan' || mode === 'text' || mode === 'search';
  if (!isolated && (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) throw new PlannerError('工作文件夹不对');
  const checkCancelled = () => { if (signal?.aborted) throw stoppedError('已取消', true); };
  checkCancelled();
  const where = await resolveProgram(providers.commandOf(id), { platform, env });
  checkCancelled();
  if (!where) throw new PlannerError('没有找到 ' + providers.provider(id).name + ' 的程序，请先在“AI 助手”里安装');
  if (id === 'claude' && (mode === 'write' || mode === 'review') && !where.shell && !browserArgs) args = [...args, '--allowedTools', ...CLAUDE_TEST_COMMANDS, ...(wired?.allow || [])];   // last: the option takes several values
  else if (wired?.allow || online.allow) args = [...args, '--allowedTools', ...(wired?.allow || []), ...(online.allow || [])];
  const childEnv = { ...providers.childEnv(id, secret, env), PATH: where.path || env.PATH || '', ...(browserArgs && id === 'claude' ? { MCP_TOOL_TIMEOUT: '1000000' } : {}), ...(wired?.env || {}) };
  if (online.env) Object.assign(childEnv, online.env(childEnv));
  const dir = isolated ? fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-plan-')) : cwd;
  const file = path.join(dir, mode === 'plan' || mode === 'search' ? PROMPT_FILE : TASK_FILE);
  const limit = timeoutFor(mode, timeout);
  let stagingPrompt = false;
  let mcpConfigFile = null, serversFile = null, hooksBack = null;
  try {
    // not while writing: that folder is the work copy, and what is in it goes to the project
    if (id === 'antigravity' && mode !== 'write') hooksBack = require('./agy-hooks').quietOrca(dir, childEnv);
    if (wired?.config) {
      serversFile = serverBridge.configFile(wired.config);
      args = ['--mcp-config', serversFile.file, ...args];
    }
    if (where.shell && platform === 'win32') {
      const idx = args.indexOf('--mcp-config');
      if (idx >= 0 && typeof args[idx + 1] === 'string' && args[idx + 1].trim().startsWith('{')) {
        mcpConfigFile = path.join(dir, '.super-agent-mcp-' + process.pid + '-' + Date.now() + '.json');
        fs.writeFileSync(mcpConfigFile, args[idx + 1], { mode: 0o600 });
        args = [...args.slice(0, idx + 1), mcpConfigFile, ...args.slice(idx + 2)];
      }
      args = args.map(winShellArg);
    }
    let finalPrompt = prompt + (wired ? servers.note : '');
    if (typeof stageRefs === 'function') {
      const add = stageRefs(dir);
      checkCancelled();
      if (typeof add === 'string' && add) finalPrompt += add;
    }
    if (mode !== 'text') {
      stagingPrompt = true;
      fs.writeFileSync(file, finalPrompt, { mode: 0o600 });
    }
    if (mode === 'text' && id === 'kimi') {
      fs.writeFileSync(path.join(dir,'agent.yaml'), 'version: 1\nagent:\n  name: cleaner\n  system_prompt_path: ./system.md\n  tools: []\n  subagents: {}\n');
      fs.writeFileSync(path.join(dir,'system.md'), '只整理输入的文字，按要求返回结果。');
    }
    if (live && LIVE[id] && (onText || id === 'codex') && mode === 'plan' && !resume && !notLive.has(id + ' ' + where.file)) {
      let more = [...(online.front || []), ...(wired?.front || [])];
      if (lookupText && id === 'codex') more = [...CODEX_BARE, ...codexLive.withoutOwn(childEnv), ...more];
      if (where.shell && platform === 'win32') more = more.map(winShellArg);
      const said = await liveChat({ id, where, dir, childEnv, platform, prompt: id === 'antigravity' ? finalPrompt + '\n\n' + NO_COMMANDS : finalPrompt,
        model: OPENCODE_PREFIX[id] ? args[args.indexOf('-m') + 1] : modelWithEffort(id, model, effort), effort: sentEffort.sent, limit, silence, signal, onText: hear, onStep, onExecuted, onProgress, rest, more });
      if (said) return { output: said.answer, tail: said.answer.slice(-SEND_TAIL), model: modelWithEffort(id, model, effort) ?? null, effort: sentEffort,
        tokens: said.tokens, promptChars: finalPrompt.length, session: null, resumed: false };
    }
    const wantCodexJson = id === 'codex' && typeof onStep === 'function' && mode !== 'text' && !notCodexJson.has(where.file);
    let executedNotified = false;
    const notifyExecuted = () => { if (!executedNotified && onExecuted) { executedNotified = true; onExecuted(); } };
    const RETRY_NO_JSON = Symbol('retry-no-json');
    const spawnOnce = useCodexJson => new Promise((resolvePromise, reject) => {
      const runArgs = useCodexJson ? [args[0], '--json', ...args.slice(1)] : args;
      // Its own process group (Unix), so stopping it also stops whatever it started (a test run, a dev server).
      // PWD follows the folder the program runs in (2026-12-01: OpenCode finds -f files and its project through $PWD, not the real working
      // folder; the app's own PWD is elsewhere, so every DeepSeek run stopped at once with "File not found: request.md").
      const child = note(spawn(where.file, runArgs, {
        cwd: dir, env: { ...childEnv, PWD: dir }, shell: where.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32',
      }));
      let output = '';
      let received = 0;    // what the program printed, before turning Claude/Codex events back into text (MAX_EVENTS)
      let kept = 0;        // the text in it (MAX_OUTPUT)
      let errors = '';     // the end of what it said on stderr: why it failed, when it says so
      let errorsHead = ''; // the start of it: a program that cannot start says why first
      let finished = false;
      const timer = setTimeout(() => stop('AI 太久没有完成（超过 ' + Math.round(limit / 60000) + ' 分钟），已停止', false, { timedOut: true }), limit);
      // silence: a chat answer that has not begun by then is given up on, one that is being written may take its whole time
      let quiet = silence && silence < limit ? setTimeout(() => stop('AI 太久没有回答，已停止', false, { timedOut: true }), silence) : null;
      const speak = text => { clearTimeout(quiet); quiet = null; hear(text); };
      const stream = id === 'claude' ? claudeStream(onStep, live ? t => speak(t) : null)
        : useCodexJson ? codexStream(onStep, live ? t => speak(t) : null) : null;
      const abort = () => stop('已取消', true);
      if (signal?.aborted) { abort(); return; }
      signal?.addEventListener('abort', abort, { once: true });
      function finish() {
        if (finished) return false;
        finished = true;
        clearTimeout(timer); clearTimeout(quiet);
        signal?.removeEventListener('abort', abort);
        return true;
      }
      function stop(message, aborted = false, more = {}) {
        if (!finish()) return;
        if (child.pid) killTree(child, platform);
        reject(Object.assign(stoppedError(message, aborted), { provider: id }, more));
      }
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (finished) return;
        const text = stream ? stream.push(chunk) : chunk;
        // The events carry every token on its own and the whole output of every tool: that is not the answer, so only the text counts as it
        received += chunk.length;
        kept += text.length;
        if (kept > MAX_OUTPUT || received > MAX_EVENTS || stream?.over()) { stop(TOO_LONG); return; }
        output += text;
        if (text) onProgress(text);
        if (live && (!stream || (useCodexJson && !stream.sawEvent())) && text) try { speak(text); } catch { /* only a preview */ }
      });
      child.stderr.on('data', chunk => {
        if (finished) return;
        errors = (errors + chunk).slice(-4000);
        if (errorsHead.length < 2000) errorsHead = (errorsHead + chunk).slice(0, 2000);
        onProgress(chunk);
      });
      child.stdin.on('error', () => {});   // a program that does not read its input must not crash the app
      if (onExecuted) child.once('spawn', notifyExecuted);
      child.on('error', () => stop('没能启动 ' + providers.provider(id).name + ' 的程序'));
      child.on('close', (code, signal) => {
        if (!finish()) return;
        let tokens = null, session = null, streamEnd = null;
        if (stream) {
          streamEnd = stream.end();
          output += streamEnd.rest;
          if (streamEnd.rest) {
            onProgress(streamEnd.rest);
            if (live && useCodexJson && !streamEnd.sawEvent) try { speak(streamEnd.rest); } catch { /* only a preview */ }
          }
          tokens = streamEnd.tokens;
          session = streamEnd.session;
          if (streamEnd.result !== null) output = code !== 0 || streamEnd.failed ? output + streamEnd.result : streamEnd.result;
          else if (useCodexJson && streamEnd.sawEvent && !streamEnd.sawPlain && code === 0 && !streamEnd.failed) output = '';
        }
        if (id === 'codex') {
          if (!tokens) tokens = codexTokens(output.slice(-4000) + '\n' + errors);
          if (!session) session = codexSession(errorsHead) || codexSession(errors);
        }
        if (!canResume(id, mode)) session = null;   // only a writer's session is ever gone on with
        if (useCodexJson && code !== 0 && received <= 4000 && !streamEnd?.sawEvent && CODEX_NO_JSON.test(errors + '\n' + output.slice(0, 1000))) {
          notCodexJson.add(where.file);
          resolvePromise(RETRY_NO_JSON);
          return;
        }
        const streamFailed = Boolean(useCodexJson && streamEnd?.failed);
        if (code !== 0 || streamFailed) {
          const streamErr = streamEnd?.error || '';
          const said = [output.slice(-600), streamErr, errors].filter(Boolean).join('\n');
          // asked to go on with a session the program does not have: said at once, before any work (the caller starts afresh)
          if (resume && received <= 4000 && RESUME_MISSING.test(errorsHead + '\n' + said)) {
            reject(Object.assign(new PlannerError(providers.provider(id).name + ' 找不到上一轮的会话'), { provider: id, resumeMissing: true }));
            return;
          }
          const broken = code !== 0 && brokenRun({ code, signal, said: errorsHead + '\n' + output.slice(0, 2000), received: received + errors.length });
          const modelUnavailable = !broken && received <= 4000 && MODEL_SIGNS.test(said);
          const detail = rawDetail(streamErr || errors || output.slice(-1200));
          reject(Object.assign(new PlannerError(failureWords(providers.provider(id).name, said, { broken })),
            { provider: id, ...(detail ? { detail } : {}) },
            broken ? { broken: true } : {}, modelUnavailable ? { modelUnavailable: true } : {}));
          return;
        }
        // The final answer can come only at the very end, in the event that closes the run
        if (output.length > MAX_OUTPUT) {
          reject(Object.assign(stoppedError(TOO_LONG), { provider: id }));
          return;
        }
        // Ended "successfully" with nothing to hand back (2026-11-30: Antigravity -p wanted to run a command, the call was turned down
        // and it stopped without a word, exit code 0): not an answer. Writing may end quietly after changing files, so it is left alone.
        if (mode !== 'write' && !output.trim()) {
          const detail = rawDetail(errors), name = providers.provider(id).name;
          const denied = DENIED_SIGNS.test(errors);
          reject(Object.assign(new PlannerError(denied ? deniedWords(name, mode) : name + ' 结束了，但什么都没有交回'),
            { provider: id, noReport: true, ...(denied ? { denied } : {}), ...(detail ? { detail } : {}) }));
          return;
        }
        resolvePromise({ output, tail: output.slice(-SEND_TAIL), model: modelWithEffort(id, model, effort) ?? null, effort: sentEffort, tokens,
          promptChars: finalPrompt.length, session, resumed: Boolean(resume), ...(DENIED_SIGNS.test(errors) && id === 'antigravity' ? { denied: deniedWords(providers.provider(id).name, mode) } : {}) });
      });
      if (spec.input === 'stdin') child.stdin.end(finalPrompt);
      else child.stdin.end();
    });
    checkCancelled();
    const first = await spawnOnce(wantCodexJson);
    if (first === RETRY_NO_JSON) {
      checkCancelled();
      return await spawnOnce(false);
    }
    return first;
  } finally {
    hooksBack?.();
    serversFile?.remove();
    if (mcpConfigFile) try { fs.rmSync(mcpConfigFile, { force: true }); } catch { /* gone */ }
    if (isolated) fs.rmSync(dir, { recursive: true, force: true });
    else if (stagingPrompt) fs.rmSync(file, { force: true });
  }
}

module.exports = { CLAUDE_TEST_COMMANDS, winShellArg, rawDetail, rememberModelsIn, modelTurnedDown, MODEL_SIGNS, brokenRun, BROKEN_WORDS, claudeStream, codexStream, tokensOf, codexTokens, failureWords, HEADLESS, WRITE, REVIEW, SEARCH, MODES, MODEL, PROMPT_FILE, TASK_FILE, argsFor, effortOf, modelWithEffort, timeoutFor, writeTimeNote, killTree, run, running, leave, resolve: resolveProgram, PlannerError };
