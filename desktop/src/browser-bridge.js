'use strict';
// How an AI program reaches the 浏览器小窗 (browser-pane.js): the program starts a tiny MCP server (browser-mcp.js, run with the
// app's own Node: process.execPath + ELECTRON_RUN_AS_NODE), which passes each tool call to this loopback-only HTTP endpoint with
// a random token. Only Claude and Codex are given it, with their own switches for one extra MCP server (mcpArgs below).

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const MAX_BODY = 64 * 1024;
const TOOLS = new Set(['open', 'read', 'click', 'fill', 'press_key', 'scroll', 'back', 'screenshot', 'ask_user']);
const BROWSER_TOOL_NAMES = Object.freeze([...TOOLS].map(name => 'browser_' + name));
const PROVIDERS = Object.freeze(['codex', 'claude']);

class BrowserBridge {
  // act(tool, args): BrowserPane.act. dir: where the MCP script is written (outside app.asar, so plain Node can read it).
  constructor({ act, dir, node = process.execPath }) {
    Object.assign(this, { act, dir, node });
    this.token = crypto.randomBytes(24).toString('hex');
    this.server = null; this.port = null;
  }

  async start() {
    if (this.port) return this.spec();
    fs.mkdirSync(this.dir, { recursive: true });
    this.script = path.join(this.dir, 'browser-mcp.js');
    fs.writeFileSync(this.script, fs.readFileSync(path.join(__dirname, 'browser-mcp.js'), 'utf8'), { mode: 0o600 });
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve); });
    this.port = this.server.address().port;
    return this.spec();
  }
  stop() { if (this.server) this.server.close(); this.server = null; this.port = null; }

  spec() { return { node: this.node, script: this.script, env: { ELECTRON_RUN_AS_NODE: '1', SUPER_AGENT_BROWSER: '127.0.0.1:' + this.port, SUPER_AGENT_BROWSER_TOKEN: this.token } }; }

  handle(req, res) {
    const done = (code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const given = Buffer.from(String(req.headers['x-token'] || ''));
    const want = Buffer.from(this.token);
    if (req.method !== 'POST' || req.url !== '/act' || given.length !== want.length || !crypto.timingSafeEqual(given, want)) return done(403, { error: 'forbidden' });
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; if (body.length > MAX_BODY) req.destroy(); });
    req.on('end', async () => {
      let input;
      try { input = JSON.parse(body); } catch { return done(400, { error: 'bad json' }); }
      if (!input || !TOOLS.has(input.tool)) return done(400, { error: '没有这个动作' });
      try { done(200, await this.act(input.tool, input.args && typeof input.args === 'object' ? input.args : {})); }
      catch (error) { done(200, { error: String(error && error.message || error).slice(0, 300) }); }
    });
  }
}

// The extra command-line switches that give one run the browser. null: this program is not given it.
function tomlString(s) { return JSON.stringify(String(s)); }
function mcpArgs(id, spec) {
  if (!spec) return null;
  if (id === 'claude') {
    const config = { mcpServers: { browser: { command: spec.node, args: [spec.script], env: spec.env } } };
    return ['--mcp-config', JSON.stringify(config), '--allowedTools', 'mcp__browser'];
  }
  if (id === 'codex') {
    const env = '{' + Object.entries(spec.env).map(([k, v]) => k + '=' + tomlString(v)).join(',') + '}';
    const enabledTools = '[' + BROWSER_TOOL_NAMES.map(tomlString).join(',') + ']';
    // Non-interactive `codex exec` runs with approval_policy="never" and refuses unapproved MCP tools before they reach
    // browser-mcp.js. Pre-approving only our loopback browser tool allowlist mirrors Claude's --allowedTools mcp__browser;
    // BrowserPane.act still enforces all real safety gates (blocking password entry and confirming irreversible clicks).
    // required=true makes Codex wait up to startup_timeout_sec instead of dropping the server after the 1s optional grace window.
    return [
      '-c', 'mcp_servers.browser.command=' + tomlString(spec.node),
      '-c', 'mcp_servers.browser.args=[' + tomlString(spec.script) + ']',
      '-c', 'mcp_servers.browser.env=' + env,
      '-c', 'mcp_servers.browser.required=true',
      '-c', 'mcp_servers.browser.enabled_tools=' + enabledTools,
      '-c', 'mcp_servers.browser.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.browser.startup_timeout_sec=30',
      '-c', 'mcp_servers.browser.tool_timeout_sec=1000',
    ];
  }
  return null;
}

module.exports = { BrowserBridge, mcpArgs, PROVIDERS, TOOLS, BROWSER_TOOL_NAMES };
