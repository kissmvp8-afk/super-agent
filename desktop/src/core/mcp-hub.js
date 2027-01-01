'use strict';
const { isDeepStrictEqual } = require('node:util');
const { McpClient, StdioTransport, HttpTransport, McpError } = require('./mcp-client');
const { lessonText } = require('../redaction');

function failure(error) {
  return error instanceof McpError
    ? { code: error.code, message: lessonText(error.message) }
    : { code: 'MCP_FAILED', message: '外部 MCP 连接或调用失败' };
}

// One pool per project. A connection (including its HTTP session) never crosses a project boundary.
class ExternalMcpHub {
  #config;
  #folder;
  #resolve;
  #options;
  #pool = new Map();
  #stopped = false;

  constructor({ config, projectFolder, resolveSecret, startupTimeoutMs = 15000, timeoutMs = 60000 }) {
    this.#config = config;
    this.#folder = projectFolder;
    this.#resolve = resolveSecret;
    this.#options = { startupTimeoutMs, timeoutMs };
  }

  get projectFolder() { return this.#folder; }

  status(name) {
    const entry = this.#pool.get(name);
    if (this.#stopped) return { state: 'stopped' };
    if (!entry) return { state: 'idle' };
    if (entry.state === 'ready' && entry.client.closed) {
      entry.state = 'error';
      entry.error = failure(new McpError('CLOSED'));
    }
    return entry.error ? { state: entry.state, error: { ...entry.error } } : { state: entry.state };
  }

  #enabled(name) {
    return !this.#stopped && this.#config.enabledFor(this.#folder).includes(name);
  }

  async #open(name, entry) {
    // A slow keychain must not hold up catalog() or spawn after stopAll().
    const opening = this.#config.connect(this.#folder, name, this.#resolve, options => {
      if (entry.state !== 'idle' || !this.#enabled(name)) throw new McpError('CLOSED');
      const transport = options.url ? new HttpTransport(options) : new StdioTransport(options);
      entry.client = new McpClient(transport, this.#options);
      return entry.client.initialize();
    });
    let timer;
    try {
      await Promise.race([opening, entry.cancelled, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new McpError('TIMEOUT')), this.#options.startupTimeoutMs);
      })]);
      if (entry.state !== 'idle') throw new McpError('CLOSED');
      entry.state = 'ready';
    } finally { clearTimeout(timer); }
  }

  async #run(name, action) {
    if (!this.#enabled(name)) return { error: failure() };
    let entry = this.#pool.get(name);
    if (!entry || this.status(name).state === 'error') {
      entry = { state: 'idle' };
      entry.cancelled = new Promise(resolve => { entry.cancel = resolve; });
      this.#pool.set(name, entry);
      entry.start = this.#open(name, entry);
    }
    try {
      await entry.start;
      if (entry.state !== 'ready' || !this.#enabled(name)) throw new McpError('CLOSED');
      const result = await action(entry);
      if (entry.state !== 'ready' || !this.#enabled(name)) throw new McpError('CLOSED');
      return result;
    } catch (error) {
      const safe = failure(error);
      if (entry.state !== 'stopped' && safe.code !== 'ABORTED' && safe.code !== 'RPC') {
        entry.error = safe;
        entry.state = 'error';
        await entry.client?.close();
      }
      return { error: safe };
    }
  }

  async #directory(name, entry, refresh = false) {
    if (refresh || !entry.tools) {
      entry.listing ||= entry.client.listTools().then(tools => {
        const allowed = tools.filter(tool => this.#config.allows(this.#folder, name, tool?.name));
        if (new Set(allowed.map(t => t.name)).size !== allowed.length) throw new McpError('PROTOCOL');
        entry.tools = new Map(allowed.map(t => [t.name, t]));
      }).finally(() => { entry.listing = null; });
    }
    await entry.listing;
    return entry.tools;
  }

  listTools(name, { refresh = false } = {}) {
    return this.#run(name, async entry => {
      const tools = await this.#directory(name, entry, refresh);
      return { tools: structuredClone([...tools.values()]) };
    });
  }

  async catalog({ includeServer = () => true, ...options } = {}) {
    return Promise.all(this.#config.enabledFor(this.#folder).filter(includeServer).map(async server =>
      ({ server, ...await this.listTools(server, options) })));
  }

  async callTool(server, name, args, { expectedTool, ...options } = {}) {
    if (!this.#config.allows(this.#folder, server, name)) return { error: failure() };
    return this.#run(server, async entry => {
      const tools = await this.#directory(server, entry);
      const current = tools.get(name);
      // Refuse an old read-only binding after a refresh or restart changed the tool contract.
      if (!current || (expectedTool && !isDeepStrictEqual(current, expectedTool)) ||
          !this.#config.allows(this.#folder, server, name)) return { error: failure() };
      return entry.client.callTool(name, args, options);
    });
  }

  async #stop(entry) {
    entry.state = 'stopped';
    delete entry.error;
    entry.cancel();
    await entry.client?.close();
  }

  async stop(name) {
    const entry = this.#pool.get(name);
    if (entry) {
      await this.#stop(entry);
      if (this.#pool.get(name) === entry) this.#pool.delete(name);
    }
  }

  async restart(name) {
    await this.stop(name);
    return this.listTools(name);
  }

  async stopAll() {
    this.#stopped = true;
    await Promise.all([...this.#pool.values()].map(entry => this.#stop(entry)));
    this.#pool.clear();
  }
}

module.exports = { ExternalMcpHub };
