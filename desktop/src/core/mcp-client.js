'use strict';
const { spawn } = require('node:child_process');
const { lessonText } = require('../redaction');

const VERSION = '2025-06-18';
const MAX_BYTES = 4 * 1024 * 1024;
const messages = {
  TIMEOUT: '外部 MCP 请求超时', CLOSED: '外部 MCP 已断开', ABORTED: '外部 MCP 请求已取消',
  PROTOCOL: '外部 MCP 响应无效', RPC: '外部 MCP 请求失败', HTTP: '外部 MCP HTTP 请求失败',
};
class McpError extends Error {
  constructor(code) { super(messages[code]); this.code = code; }
}

function response(message, id) {
  if (message?.jsonrpc !== '2.0' || message.id !== id || 'method' in message) throw new McpError('PROTOCOL');
  if (message.error) throw new McpError('RPC'); // never forward remote exception text
  if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) throw new McpError('PROTOCOL');
  return message.result;
}

class Transport {
  #sensitive;
  constructor(values) {
    const sensitive = new Set();
    for (const value of Object.values(values)) {
      if (!value.trim()) continue;
      sensitive.add(value.trim());
      sensitive.add(value.trim().replace(/^(?:Bearer|Basic)\s+/i, ''));
    }
    this.#sensitive = [...sensitive].sort((a, b) => b.length - a.length).map(value => {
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
}

class StdioTransport extends Transport {
  #child;
  #pending = new Map();
  #stderr = '';
  #exited;
  #closing;
  #closed = false;

  constructor({ command, args = [], env = {}, cwd }) {
    super(env);
    // Do not inherit API keys, run tokens or NODE_OPTIONS from the desktop process.
    const base = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG']
      .filter(key => process.env[key]).map(key => [key, process.env[key]]));
    let child;
    try { child = spawn(command, args, { cwd, env: { ...base, ...env }, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch { throw new McpError('CLOSED'); }
    this.#child = child;
    this.#exited = new Promise(resolve => {
      child.once('exit', resolve);
      child.once('close', resolve); // spawn failure has no exit
    });
    const disconnect = () => { void this.close(); };
    for (const stream of [child, child.stdin, child.stdout, child.stderr]) stream.on('error', disconnect);
    child.once('exit', disconnect);
    child.stdout.once('end', disconnect);
    child.stderr.setEncoding('utf8').on('data', chunk => { this.#stderr = (this.#stderr + chunk).slice(-4096); });
    let buffer = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (Buffer.byteLength(line) > MAX_BYTES) return disconnect();
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.jsonrpc === '2.0' && !message.method) this.#pending.get(message.id)?.(message);
      }
      if (buffer.length > MAX_BYTES) disconnect();
    });
  }

  get closed() { return this.#closed; }
  get pid() { return this.#child.pid; }
  get diagnostic() { return lessonText(this.mask(this.#stderr)); }

  send(message, signal) {
    if (this.closed) throw new McpError('CLOSED');
    const line = JSON.stringify(message) + '\n';
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        this.#pending.delete(message.id);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(new McpError('ABORTED')); };
      const finish = reply => {
        cleanup();
        if (reply) resolve(reply);
        else reject(new McpError('CLOSED'));
      };
      signal.addEventListener('abort', abort, { once: true });
      if (message.id !== undefined) this.#pending.set(message.id, finish);
      this.#child.stdin.write(line, error => {
        if (error) finish();
        else if (message.id === undefined) finish(true);
      });
    });
  }

  close() {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    for (const finish of this.#pending.values()) finish();
    const child = this.#child;
    this.#closing = this.#exited.finally(() => {
      clearTimeout(timer);
      for (const stream of child.stdio) stream?.destroy();
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 500);
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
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
