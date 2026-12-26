'use strict';
// How an AI program reaches the person's servers (server-tools.js) during one run: it starts a tiny MCP server (server-mcp.js, run with
// the app's own Node), which passes each call to this loopback-only endpoint. Every run has its own random token; the token says which
// project, which piece of work and whether it may act or only look, so a program cannot reach further than its own run, and it ends
// with the run. Claude, Codex and OpenCode (DeepSeek, 智谱) take one extra MCP server for one run; Kimi, Grok and Antigravity only read
// theirs from settings files, so they are not given it.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const MAX_BODY = 256 * 1024;
const CALL_MS = 40 * 60 * 1000;   // the longest one call may take (a hand-over to the operator, a question to the person)
const PROVIDERS = Object.freeze(['deepseek', 'glm', 'claude', 'codex']);
const OPENCODE = new Set(['deepseek', 'glm']);
const NAME = 'servers';

class ServerBridge {
  // tools(run): the tool list of this run; act(run, tool, args): what a call answers ({text} or throws)
  constructor({ tools, act, dir, node = process.execPath }) {
    Object.assign(this, { tools, act, dir, node });
    this.runs = new Map();   // token -> run
    this.server = null; this.port = null; this.starting = null;
  }
  start() {
    return (this.starting ||= (async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      this.script = path.join(this.dir, 'server-mcp.js');   // outside app.asar, so plain Node can read it
      fs.writeFileSync(this.script, fs.readFileSync(path.join(__dirname, 'server-mcp.js'), 'utf8'), { mode: 0o600 });
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.requestTimeout = 0;
      await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(0, '127.0.0.1', resolve); });
      this.port = this.server.address().port;
    })().catch(error => { this.starting = null; throw error; }));
  }
  stop() { this.server?.close(); this.server?.closeAllConnections?.(); this.server = null; this.port = null; this.starting = null; this.runs.clear(); }

  // Let one run in: { spec, close() }.
  async open(run) {
    await this.start();
    const token = crypto.randomBytes(24).toString('hex');
    this.runs.set(token, run);
    return { close: () => this.runs.delete(token),
      spec: { lookup: Boolean(run.lookup), node: this.node, script: this.script, act: run.access === 'act', only: run.operator === true, note: run.note || '',
        tools: this.tools(run).map(t => t.name),
        env: { ELECTRON_RUN_AS_NODE: '1', SUPER_AGENT_SERVERS: '127.0.0.1:' + this.port, SUPER_AGENT_SERVERS_TOKEN: token } } };
  }

  handle(req, res) {
    const done = (code, body) => { if (res.destroyed) return; res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    const run = this.runs.get(String(req.headers['x-token'] || ''));
    if (req.method !== 'POST' || !run || !['/tools', '/act'].includes(req.url)) return done(403, { error: 'forbidden' });
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; if (body.length > MAX_BODY) req.destroy(); });
    req.on('end', async () => {
      if (run.signal?.aborted || this.runs.get(req.headers['x-token']) !== run) return done(403, { error: 'forbidden' });
      if (req.url === '/tools') return done(200, { tools: this.tools(run) });
      let input;
      try { input = JSON.parse(body); } catch { return done(400, { error: 'bad json' }); }
      if (!input || !this.tools(run).some(t => t.name === input.tool)) return done(200, { error: '没有这个工具' });
      try { done(200, await this.act(run, input.tool, input.args && typeof input.args === 'object' ? input.args : {})); }
      catch (error) { done(200, { error: String(error && error.message || error).slice(0, 2000) }); }
    });
  }
}

const canUse = id => PROVIDERS.includes(id);
const toml = s => JSON.stringify(String(s));

// What one run of this program needs: { front: switches after its first word (Codex) or before all (none), config: Claude's MCP file,
// allow: Claude's allowed tools, env: more environment }. null: this program cannot take it.
function wiring(id, spec, env = process.env) {
  if (!spec || !canUse(id)) return null;
  if (id === 'claude') {
    return { config: JSON.stringify({ mcpServers: { [NAME]: { command: spec.node, args: [spec.script], env: spec.env, alwaysLoad: true } } }),   // there from the first word, not behind a tool search
     
      allow: spec.tools.map(t => 'mcp__' + NAME + '__' + t), env: { MCP_TOOL_TIMEOUT: String(CALL_MS) } };
  }
  if (id === 'codex') {   // see browser-bridge.js: without these approvals `codex exec` refuses the tools before they reach the app
    const key = 'mcp_servers.' + NAME + '.';
    return { front: Object.entries({ command: toml(spec.node), args: '[' + toml(spec.script) + ']',
      env: '{' + Object.entries(spec.env).map(([k, v]) => k + '=' + toml(v)).join(',') + '}', required: 'true',
      enabled_tools: '[' + spec.tools.map(toml).join(',') + ']', default_tools_approval_mode: '"approve"',
      startup_timeout_sec: '30', tool_timeout_sec: String(CALL_MS / 1000) }).flatMap(([k, v]) => ['-c', key + k + '=' + v]) };
  }
  // OpenCode: a config of its own for this run, on top of the person's (checked with opencode 1.19.6). Its own shell may not go round the
  // app to a server; the operator (server-tools.js) has no shell at all, only the server tools.
  let base = {};
  try { base = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}') || {}; } catch { /* not ours to mend */ }
  const own = Object.fromEntries(['ssh', 'scp', 'sftp', 'rsync'].flatMap(p => [[p + ' *', 'deny'], ['* ' + p + ' *', 'deny'], ['*/' + p + ' *', 'deny']]));
  const permission = spec.lookup ? { '*': 'deny', ...Object.fromEntries(spec.tools.map(t => [NAME + '_' + t, 'allow'])) }
    : spec.only ? { bash: 'deny', edit: 'deny', webfetch: 'deny', task: 'deny' } : { bash: { '*': 'allow', ...own } };
  return { env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...base, permission: { ...(!spec.lookup && typeof base.permission === 'object' ? base.permission : {}), ...permission },
    mcp: { ...base.mcp, [NAME]: { type: 'local', command: [spec.node, spec.script], environment: spec.env, enabled: true, timeout: CALL_MS } } }) } };
}

// Claude's MCP settings go through a file only this user can read, never through the command line or the work copy.
function configFile(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-mcp-'));
  const file = path.join(dir, 'servers.json');
  fs.writeFileSync(file, text, { mode: 0o600 });
  return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

module.exports = { ServerBridge, wiring, configFile, canUse, PROVIDERS, OPENCODE, CALL_MS };
