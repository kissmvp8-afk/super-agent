'use strict';
const fs = require('node:fs');
const { validateHeaderName, validateHeaderValue } = require('node:http');
const { writeStateJson } = require('../state-json');

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const string = v => typeof v === 'string' && !v.includes('\0');
const label = v => string(v) && v.trim().length > 0;
const toolName = v => string(v) && /^[a-zA-Z0-9_.-]{1,128}$/.test(v);

function check(ok) {
  if (!ok) throw new TypeError('外部 MCP 配置无效');
}

function parse(input) {
  try { return typeof input === 'string' ? JSON.parse(input) : structuredClone(input); }
  catch { throw new TypeError('外部 MCP JSON 无效'); }
}

function settings(raw, http) {
  check(record(raw));
  const seen = new Set();
  for (const [key, value] of Object.entries(raw)) {
    check(string(value));
    if (value.startsWith('secret:')) check(/^secret:[\w.-]{1,128}$/.test(value));
    if (http) {
      try { validateHeaderName(key); validateHeaderValue(key, value); }
      catch { check(false); }
      const lower = key.toLowerCase();
      check(!seen.has(lower) && !/^(host|connection|content-length|transfer-encoding|accept|content-type|mcp-session-id|mcp-protocol-version)$/.test(lower));
      seen.add(lower);
    } else check(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key));
  }
  return raw;
}

function server(raw) {
  check(record(raw));
  const { command, args = [], env = {}, cwd, url, headers = {}, allowTools, denyTools = [] } = raw;
  for (const list of [allowTools, denyTools]) check(list === undefined || (Array.isArray(list) && list.every(toolName)));
  const policy = { allowTools, denyTools };
  if (url !== undefined) {
    check(command === undefined && raw.args === undefined && raw.env === undefined && cwd === undefined && label(url));
    check(raw.type === undefined || raw.type === 'http');
    let parsed;
    try { parsed = new URL(url); } catch { check(false); }
    check(['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.hash);
    return { ...policy, url, headers: settings(headers, true) };
  }
  check(raw.type === undefined || raw.type === 'stdio');
  check(label(command) && Array.isArray(args) && args.every(string) && (cwd === undefined || label(cwd)) && raw.headers === undefined);
  return { ...policy, command, args, env: settings(env, false), cwd };
}

// Import never grants access. Only load() restores the application's own project selections.
class McpConfig {
  #servers = new Map();
  #projects = new Map();

  constructor(input) {
    const data = parse(input);
    check(record(data) && record(data.mcpServers));
    for (const [name, raw] of Object.entries(data.mcpServers)) {
      check(/^[a-z0-9_-]{1,32}$/.test(name));
      this.#servers.set(name, server(raw));
    }
  }

  static load(file) {
    const data = parse(fs.readFileSync(file, 'utf8'));
    const config = new McpConfig(data);
    check(record(data.projects));
    for (const [folder, names] of Object.entries(data.projects)) {
      check(Array.isArray(names));
      for (const name of names) config.setEnabled(folder, name, true);
    }
    return config;
  }

  save(file) {
    writeStateJson(file, { mcpServers: Object.fromEntries(this.#servers),
      projects: Object.fromEntries(Array.from(this.#projects, ([folder, names]) => [folder, [...names]])) }, 2);
  }

  // Server specs are immutable. Tests and edits get private copies of the grants.
  copy() {
    const next = new McpConfig({ mcpServers: {} });
    next.#servers = new Map(this.#servers);
    next.#projects = structuredClone(this.#projects);
    return next;
  }

  // Keep the live object shared by the hubs, publishing only after the atomic save succeeds.
  update(file, edit) {
    const next = this.copy();
    edit(next);
    next.save(file);
    this.#servers = next.#servers;
    this.#projects = next.#projects;
  }

  merge(imported) {
    for (const [name, spec] of imported.#servers) {
      this.remove(name); // A replacement command must never inherit the old command's grants.
      this.#servers.set(name, spec);
    }
  }

  remove(name) {
    this.#servers.delete(name);
    for (const names of this.#projects.values()) names.delete(name);
  }

  usingSecret(key) {
    return [...this.#servers].filter(([, spec]) =>
      Object.values(spec.env || spec.headers).includes('secret:' + key)).map(([name]) => name);
  }

  catalog() {
    return Array.from(this.#servers, ([name, spec]) => ({ name, type: spec.url ? 'http' : 'stdio' }));
  }

  setEnabled(folder, name, enabled) {
    check(label(folder) && this.#servers.has(name) && typeof enabled === 'boolean');
    if (!this.#projects.has(folder)) this.#projects.set(folder, new Set());
    const names = this.#projects.get(folder);
    if (enabled) names.add(name);
    else names.delete(name);
  }

  enabledFor(folder) { return [...(this.#projects.get(folder) || [])]; }

  allows(folder, name, tool) {
    const spec = this.#servers.get(name);
    return !!this.#projects.get(folder)?.has(name) && toolName(tool) &&
      (!spec.allowTools || spec.allowTools.includes(tool)) && !spec.denyTools.includes(tool);
  }

  // Main-process only. Resolve once per connection, never mutate the stored snapshot.
  async connect(folder, name, resolveSecret, createTransport) {
    const spec = this.#servers.get(name);
    check(this.#projects.get(folder)?.has(name));
    const field = spec.url ? 'headers' : 'env';
    const options = structuredClone(spec);
    for (const [key, value] of Object.entries(options[field])) {
      if (!value.startsWith('secret:')) continue;
      try {
        const resolved = await resolveSecret(value.slice(7));
        check(label(resolved));
        if (spec.url) validateHeaderValue(key, resolved);
        options[field][key] = resolved;
      } catch { throw new Error('无法读取外部 MCP 密钥'); }
    }
    check(this.#projects.get(folder)?.has(name));
    return createTransport(options);
  }
}

module.exports = { McpConfig };
