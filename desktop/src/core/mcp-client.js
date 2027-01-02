'use strict';
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const { lessonText, scrubText } = require('../redaction');
const { addUsualFolders, mergePath, resolveProgram } = require('../shell-env');

const WINDOWS = process.platform === 'win32';
const VERSION = '2025-06-18';
const MAX_BYTES = 4 * 1024 * 1024;
const STDERR_CHARS = 8192;
const LOOKUP_MS = 5000;  // asking the login shell must leave most of the startup time to the server
const SETTLE_MS = 300;   // the exit code and the last of stderr can arrive just after stdout has ended
const messages = {
  TIMEOUT: '外部 MCP 请求超时', CLOSED: '外部 MCP 已断开', ABORTED: '外部 MCP 请求已取消',
  PROTOCOL: '外部 MCP 响应无效', RPC: '外部 MCP 请求失败', HTTP: '外部 MCP HTTP 请求失败',
};
class McpError extends Error {
  constructor(code, message = messages[code]) { super(message); this.code = code; }
}

function response(message, id) {
  if (message?.jsonrpc !== '2.0' || message.id !== id || 'method' in message) throw new McpError('PROTOCOL');
  if (message.error) throw new McpError('RPC'); // never forward remote exception text
  if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) throw new McpError('PROTOCOL');
  return message.result;
}

class Transport {
  #sensitive;
  #longest;
  constructor(values) {
    const sensitive = new Set();
    for (const value of Object.values(values)) {
      if (!value.trim()) continue;
      sensitive.add(value.trim());
      sensitive.add(value.trim().replace(/^(?:Bearer|Basic)\s+/i, ''));
    }
    const sorted = [...sensitive].sort((a, b) => b.length - a.length);
    this.#longest = sorted[0]?.length || 0;
    this.#sensitive = sorted.map(value => {
      // A short flag such as LANG=en should not rewrite identifiers like 'content'.
      if (value.length >= 4) return value;
      const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(?<!\\w)' + literal + '(?!\\w)', 'g');
    });
  }

  mask(text) {
    for (const value of this.#sensitive) text = text.replaceAll(value, '[已隐藏]');
    return text;
  }

  // The end of a longer text. Its first line may start in the middle of a secret or a path, which mask() cannot recognize.
  maskTail(text) { return this.mask(text).slice(this.#longest).replace(/^[^\n]*\n?/, ''); }
}

// Values on the command line that look like credentials. They are hidden from diagnostics only, never from tool results.
const SECRET_NAME = /key|token|secret|passw|pwd|auth|cred|bearer|header|cookie/i;
function secretArgs(args) {
  const found = [];
  args.forEach((arg, i) => {
    const flag = args[i - 1] || '';
    const named = /^-[^=]*$/.test(flag) && SECRET_NAME.test(flag);
    if (named || /^[a-f\d-]{32,}$/i.test(arg) || /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[\w-]{20,}$/.test(arg)) found.push(arg);
    for (const part of [arg, ...arg.split(/[?&]/)]) {
      const [, name, value] = /^([^=:]*)[=:]([^]*)$/.exec(part) || [];
      if (value && (named || SECRET_NAME.test(name))) found.push(value);
    }
  });
  return found;
}

// Written by somebody else's program: one short masked line from the first error on, without the stack.
function summary(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(line => /[\p{L}\p{N}]/u.test(line) && !/^(?:at |Node\.js v|code: |requireStack: )/.test(line));
  const first = lines.findIndex(line => /error|exception|not found|no such|denied|cannot|can't|usage:|失败|错误|找不到/i.test(line));
  return lessonText(lines.slice(first < 0 ? -3 : first).join(' ').replace(/ +/g, ' '), 200);
}

// .cmd and .bat files only run through cmd.exe, and a shim hands its arguments on with %*, which cmd reads a second time.
// Quote for the program first, then escape for both readings, so that no argument can become a command of its own.
function throughCmd(file, args) {
  const escape = text => text.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&');
  const quote = arg => /^[\w./:\\@+=-]+$/.test(arg) ? arg
    : escape(escape('"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'));
  return ['/d', '/s', '/c', '"' + [escape(file), ...args.map(quote)].join(' ') + '"'];
}

class StdioTransport extends Transport {
  #command;
  #cwd;
  #private;          // masks for diagnostics: env values and credentials in args
  #child;
  #started;
  #pending = new Map();
  #stderr = '';
  #cut = false;
  #spawnError;
  #greeted = false;  // it has answered, so it did start
  #failure;
  #exited;
  #closing;
  #closed = false;

  constructor({ command, args = [], env = {}, cwd }) {
    super(env);
    this.#command = command;
    this.#cwd = cwd;
    this.#private = new Transport([...Object.values(env), ...secretArgs(args)]);
    this.#started = this.#start(args, env);
  }

  // Never rejects. A command with a path starts at once, a bare name is looked up first.
  async #start(args, env) {
    try {
      let program = this.#program(env);
      if (program instanceof Promise) program = await program;
      const { file, shell, childEnv } = program;
      if (!this.#closed) this.#spawn(file, args, shell, childEnv);
    } catch (error) {
      this.#spawnError ||= error;
      void this.#lost();
    }
  }

  #program(env) {
    const command = this.#command;
    // Do not inherit API keys, run tokens or NODE_OPTIONS from the desktop process.
    const own = new Set(Object.keys(env).map(key => WINDOWS ? key.toUpperCase() : key));
    const base = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG']
      .filter(key => process.env[key] && !own.has(WINDOWS ? key.toUpperCase() : key)).map(key => [key, process.env[key]]));
    const childEnv = { ...base, ...env };
    const pathKey = WINDOWS && Object.keys(childEnv).find(key => key.toUpperCase() === 'PATH') || 'PATH';
    // A copy to look in: a PATH set for this server stays first and process.env is left alone. The server's own env goes to no lookup.
    const search = { ...process.env };
    for (const key of Object.keys(search)) if (WINDOWS && key.toUpperCase() === 'PATH') delete search[key];
    search.PATH = mergePath(childEnv[pathKey], process.env.PATH);
    if (!WINDOWS) {
      addUsualFolders({ env: search });
      // npx and the like start with "#!/usr/bin/env node", so the child needs these folders as well.
      childEnv.PATH = search.PATH;
    }
    const asIs = { file: command, shell: WINDOWS && /\.(?:cmd|bat)$/i.test(command), childEnv };
    if (/[\\/]/.test(command)) return asIs;
    return resolveProgram(command, { env: search, timeout: LOOKUP_MS }).then(found => {
      if (found) return { ...found, childEnv: { ...childEnv, [pathKey]: mergePath(search.PATH, found.path) } };
      // No Node.js on this computer: the app's own. Without the variable Electron would open a second app window.
      if (command === 'node') return { file: process.execPath, shell: false, childEnv: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' } };
      return asIs;
    });
  }

  #spawn(file, args, shell, env) {
    if (shell && args.some(arg => /[\r\n]/.test(arg))) throw Object.assign(new Error(), { code: 'EINVAL' });
    const options = { cwd: this.#cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true };
    const child = shell
      ? spawn(process.env.ComSpec || 'cmd.exe', throughCmd(file, args), { ...options, windowsVerbatimArguments: true })
      : spawn(file, args, options);
    const disconnect = () => { void this.#lost(); };
    child.on('error', error => {
      if (!child.pid) this.#spawnError ||= error;
      disconnect();
    });
    if (!child.stdout) return; // out of file handles: only the error event follows
    this.#child = child;
    this.#exited = new Promise(resolve => {
      child.once('exit', resolve);
      child.once('close', resolve); // spawn failure has no exit
    });
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on('error', disconnect);
    child.once('exit', disconnect);
    child.stdout.once('end', disconnect);
    child.stderr.setEncoding('utf8').on('data', chunk => {
      const text = this.#stderr + chunk;
      this.#cut ||= text.length > STDERR_CHARS;
      this.#stderr = text.slice(-STDERR_CHARS);
    });
    let buffer = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (this.#closed) return;
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (Buffer.byteLength(line) > MAX_BYTES) return disconnect();
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.jsonrpc === '2.0' && !message.method && this.#pending.has(message.id)) {
          this.#greeted = true;
          this.#pending.get(message.id)(message);
        }
      }
      if (buffer.length > MAX_BYTES) disconnect();
    });
  }

  get closed() { return this.#closed; }
  get pid() { return this.#child?.pid; }

  get diagnostic() {
    const masked = this.#cut ? this.#private.maskTail(this.#stderr) : this.#private.mask(this.#stderr);
    const text = masked.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '') // colours
      .replace(/\r\n?/g, '\n').replace(/[^\P{C}\n]|\ufffd/gu, ' ')
      .replace(/\b(Bearer|Basic)[ \t]+[\w.~+/=-]{6,}/gi, '$1 [已隐藏]');
    return summary(scrubText(text)?.text || ''); // before the lines are joined: a private key spans several
  }

  // Why it never answered, for the person who configured it. Only the command's own name, without its folders.
  #explain() {
    const name = lessonText(this.#private.mask(this.#command.split(/[\\/]/).pop()).replace(/\p{C}/gu, ' '), 80);
    if (this.#spawnError) {
      const { code } = this.#spawnError;
      // Node blames the command when the working folder is missing.
      if (code === 'ENOENT' && this.#cwd && !fs.existsSync(this.#cwd)) return '找不到配置里的工作目录（cwd），请检查路径';
      if (code === 'ENOENT') return '找不到命令 ' + name + '，请确认已安装或在配置中填写绝对路径';
      if (code === 'EACCES') return '没有权限运行命令 ' + name + '，请检查文件权限';
      return '无法启动命令 ' + name + (/^E[A-Z0-9]+$/.test(code) ? '（' + code + '）' : '');
    }
    const { exitCode, signalCode } = this.#child || {};
    if (exitCode == null && !signalCode) return;
    const diagnostic = this.diagnostic;
    return '外部 MCP 启动后退出（' + (signalCode ? '信号 ' + signalCode : '代码 ' + exitCode) + '）' + (diagnostic && '：' + diagnostic);
  }

  #error() { return new McpError('CLOSED', this.#failure); }

  // The connection broke by itself, unlike close().
  async #lost() {
    if (this.#closed) return;
    this.#closed = true;
    const child = this.#child;
    if (!this.#greeted) {
      if (child?.pid) await new Promise(resolve => {
        const timer = setTimeout(resolve, SETTLE_MS);
        child.once('close', () => { clearTimeout(timer); resolve(); });
      });
      if (!this.#closing) this.#failure = this.#explain();
    }
    await this.close();
  }

  async send(message, signal) {
    if (this.closed) {
      await this.close();
      throw this.#error();
    }
    const line = JSON.stringify(message) + '\n';
    return new Promise((resolve, reject) => {
      const key = message.id ?? Symbol('notification');
      const cleanup = () => {
        this.#pending.delete(key);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(new McpError('ABORTED')); };
      const finish = reply => {
        cleanup();
        if (reply) resolve(reply);
        else reject(this.#error());
      };
      signal.addEventListener('abort', abort, { once: true });
      this.#pending.set(key, finish);
      void this.#started.then(() => {
        // Aborted or closed while the command was being looked up. A lost connection settles it in #lost().
        if (this.#closed || !this.#pending.has(key)) return;
        this.#child?.stdin.write(line, error => {
          if (error) void this.#lost();
          else if (message.id === undefined) finish(true);
        });
      });
    });
  }

  close() {
    if (this.#closing) return this.#closing;
    this.#closed = true; // also stops a start that is still looking for its command
    const child = this.#child;
    let timer;
    const stopped = !child ? Promise.resolve() : Promise.all([this.#exited, new Promise(resolve => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return resolve();
      // On Windows the server can be a child of cmd.exe or of a launcher, and killing only the parent would leave it running.
      if (WINDOWS) return execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 3000 },
        () => { child.kill(); resolve(); });
      timer = setTimeout(() => child.kill('SIGKILL'), 500);
      child.kill('SIGTERM');
      resolve();
    })]);
    this.#closing = stopped.then(() => {
      clearTimeout(timer);
      for (const stream of child?.stdio || []) stream?.destroy();
    });
    for (const finish of [...this.#pending.values()]) finish();
    return this.#closing;
  }
}

// Stop at the matching event: a Streamable HTTP server can leave its SSE stream open.
async function readReply(body, sse, id) {
  const decoder = new TextDecoder();
  let buffer = '', size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new McpError('PROTOCOL');
    buffer += decoder.decode(chunk, { stream: true });
    if (!sse) continue;
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
      const event = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary[0].length);
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart());
      if (!data.length) continue;
      const message = JSON.parse(data.join('\n'));
      if (message?.id === id && !message.method) return message;
    }
  }
  if (sse) throw new McpError('CLOSED');
  return JSON.parse(buffer + decoder.decode());
}

class HttpTransport extends Transport {
  #url;
  #headers;
  #session;
  #stop = new AbortController();

  constructor({ url, headers = {} }) {
    super(headers);
    this.#url = url;
    this.#headers = { ...headers };
  }

  get closed() { return this.#stop.signal.aborted; }
  close() { this.#stop.abort(); }

  async send(message, signal) {
    const headers = new Headers(this.#headers);
    headers.set('Accept', 'application/json, text/event-stream');
    headers.set('Content-Type', 'application/json');
    if (message.method !== 'initialize') headers.set('MCP-Protocol-Version', VERSION);
    if (this.#session) headers.set('Mcp-Session-Id', this.#session);
    const res = await fetch(this.#url, { method: 'POST', headers, redirect: 'error',
      body: JSON.stringify(message), signal: AbortSignal.any([signal, this.#stop.signal]) });
    if (!res.ok || message.id === undefined) {
      await res.body?.cancel();
      if (!res.ok) throw new McpError('HTTP');
      return;
    }
    if (message.method === 'initialize') this.#session = res.headers.get('Mcp-Session-Id');
    return readReply(res.body, /^text\/event-stream\b/i.test(res.headers.get('content-type')), message.id);
  }
}

class McpClient {
  #transport;
  #id = 0;
  #startup;
  #timeout;
  #ready;

  constructor(transport, { startupTimeoutMs = 15000, timeoutMs = 60000 } = {}) {
    this.#transport = transport;
    this.#startup = startupTimeoutMs;
    this.#timeout = timeoutMs;
  }

  get closed() { return this.#transport.closed; }
  close() { return this.#transport.close(); }

  async #send(method, params, signal, notify = false) {
    const message = { jsonrpc: '2.0', method, params };
    if (!notify) message.id = ++this.#id;
    try {
      signal.throwIfAborted();
      const reply = await this.#transport.send(message, signal);
      if (!notify) return response(reply, message.id);
    } catch (error) {
      if (signal.aborted) {
        if (signal.reason?.name === 'TimeoutError') {
          await this.close();
          throw new McpError('TIMEOUT');
        }
        throw new McpError('ABORTED');
      }
      if (error instanceof McpError) throw error;
      throw new McpError(this.closed ? 'CLOSED' : 'PROTOCOL');
    }
  }

  initialize() {
    return this.#ready ||= this.#initialize();
  }

  async #initialize() {
    const signal = AbortSignal.timeout(this.#startup);
    try {
      const result = await this.#send('initialize', { protocolVersion: VERSION, capabilities: {},
        clientInfo: { name: 'super-agent', version: '1.0.0' } }, signal);
      if (result.protocolVersion !== VERSION) throw new McpError('PROTOCOL');
      await this.#send('notifications/initialized', {}, signal, true);
    } catch (error) { await this.close(); throw error; }
  }

  #signal({ signal, timeoutMs = this.#timeout } = {}) {
    const deadline = AbortSignal.timeout(timeoutMs);
    return signal ? AbortSignal.any([signal, deadline]) : deadline;
  }

  async ping(options) {
    await this.initialize();
    await this.#send('ping', {}, this.#signal(options));
  }

  async listTools(options) {
    await this.initialize();
    const signal = this.#signal(options);
    const tools = [];
    const cursors = new Set();
    let cursor, bytes = 0;
    do {
      const result = await this.#send('tools/list', cursor ? { cursor } : {}, signal);
      if (!Array.isArray(result.tools)) throw new McpError('PROTOCOL');
      try { bytes += Buffer.byteLength(JSON.stringify(result)); }
      catch { throw new McpError('PROTOCOL'); }
      if (bytes > MAX_BYTES) throw new McpError('PROTOCOL');
      if (tools.length + result.tools.length > 2048) throw new McpError('PROTOCOL');
      for (const tool of result.tools) {
        const clean = this.#clean(tool);
        // Never let redaction remove a destructive hint or silently rename a tool.
        if (clean?.name !== tool?.name) continue;
        if (tool?.annotations?.destructiveHint === true && clean?.annotations?.destructiveHint !== true) continue;
        tools.push(clean);
      }
      cursor = result.nextCursor;
      if (cursor !== undefined) {
        if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || !result.tools.length) throw new McpError('PROTOCOL');
        cursors.add(cursor);
      }
    } while (cursor);
    return tools;
  }

  #clean(value, depth = 0) {
    if (depth > 48) throw new McpError('PROTOCOL');
    if (typeof value === 'string') return this.#transport.mask(value);
    if (Array.isArray(value)) return value.map(item => this.#clean(item, depth + 1));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [this.#transport.mask(key), this.#clean(item, depth + 1)]));
  }

  async callTool(name, args = {}, options) {
    await this.initialize();
    const result = await this.#send('tools/call', { name, arguments: args }, this.#signal(options));
    if (!Array.isArray(result.content)) throw new McpError('PROTOCOL');
    const text = result.content.filter(block => block?.type === 'text' && typeof block.text === 'string')
      .map(block => block.text).join('\n');
    return { text: this.#transport.mask(text), isError: result.isError === true };
  }
}

module.exports = { McpClient, StdioTransport, HttpTransport, McpError };
