'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { McpConfig } = require('./mcp-config');
const { ExternalMcpHub } = require('./mcp-hub');
const { registerExternalTools } = require('./mcp-bridge');
const { protectOutput, ToolError } = require('./tool-pipeline');
const { SecretError } = require('../secrets');

const PREFIX = 'mcp:';
const secretName = name => typeof name === 'string' && /^[\w.-]{1,128}$/.test(name);
const invalid = '外部 MCP 配置无效，请检查 mcpServers、名称和连接参数。';

// The only projection out of the main process is the status below, and for a test one short masked line
// on why the server did not start (mcp-client.js). Even failed imports, keychain exceptions and failed
// handshakes must not reach the IPC diagnostics logger.
class McpRuntime {
  #file;
  #config;
  #isProject;
  #secrets;
  #projects = new Map();
  #tests = new Set();
  #counts = new Map();
  #closing = false;
  #stopping = new Set();

  constructor({ userData, secrets, isProject = () => true }) {
    this.#file = path.join(userData, 'external-mcp.json');
    this.#secrets = secrets;
    this.#isProject = isProject;
    try {
      const config = McpConfig.load(this.#file);
      if (process.platform !== 'win32' && (fs.statSync(this.#file).mode & 0o777) !== 0o600) fs.chmodSync(this.#file, 0o600);
      this.#config = config;
    } catch (error) {
      if (error.code === 'ENOENT') this.#config = new McpConfig({ mcpServers: {} });
      // Leave a corrupt or unreadable file untouched. Only external tools are unavailable.
    }
  }

  #hub(config, folder) {
    return new ExternalMcpHub({ config, projectFolder: folder, resolveSecret: key => this.#secrets.get(PREFIX + key) });
  }

  #status(folder) {
    const enabled = this.#config.enabledFor(folder);
    const hub = this.#projects.get(folder)?.hub;
    return {
      servers: this.#config.catalog().map(({ name, type }) => ({
        name, type, enabledForCurrentProject: enabled.includes(name),
        hubState: hub?.status(name).state || 'idle', toolCount: this.#counts.get(name) ?? null,
      })),
      secrets: this.#secrets.names(PREFIX).filter(secretName),
    };
  }

  // A probe gets its own grant and session, even when the project has the server switched off.
  async #test(name, folder) {
    const config = this.#config.copy();
    config.setEnabled(folder, name, true);
    const probe = { name, hub: this.#hub(config, folder) };
    this.#tests.add(probe);
    try {
      const { tools, error } = await probe.hub.listTools(name);
      if (error) return { error: error.message };
      this.#counts.set(name, tools.length);
      return { toolCount: tools.length };
    } finally {
      await probe.hub.stopAll();
      this.#tests.delete(probe);
    }
  }

  #track(work) {
    this.#stopping.add(work);
    return work.finally(() => this.#stopping.delete(work));
  }

  #invalidate(names, folder) {
    const stops = [];
    for (const [key, project] of this.#projects) {
      if (folder && key !== folder) continue;
      for (const name of names) {
        const grant = project.grants.get(name);
        if (!grant) continue;
        grant.abort();
        project.grants.delete(name);
        stops.push(project.hub.stop(name));
      }
    }
    for (const test of this.#tests) {
      if (names.includes(test.name) && (!folder || test.hub.projectFolder === folder)) stops.push(test.hub.stopAll());
    }
    if (!folder) for (const name of names) this.#counts.delete(name);
    return this.#track(Promise.all(stops));
  }

  async handle(action, payload = {}, folder = null) {
    if (this.#closing) return { error: '软件正在退出。' };
    if (!this.#config) return { error: '无法读取 external-mcp.json，原文件已保留。请检查或修复文件后重启软件。' };
    try {
      const { name, enabled } = payload;
      if (action === 'status') return this.#status(folder);
      if (action === 'import') {
        let imported;
        try { imported = new McpConfig(payload.json); }
        catch { return { error: invalid }; }
        const names = imported.catalog().map(s => s.name);
        if (!names.length) return { error: '请至少填写一个 MCP 服务。' };
        this.#config.update(this.#file, next => next.merge(imported));
        await this.#invalidate(names);
      } else if (action === 'setSecret' || action === 'removeSecret') {
        if (!secretName(name)) return { error: '密钥名限 1 到 128 个字母、数字、点、短横线或下划线。' };
        if (action === 'setSecret') this.#secrets.set(PREFIX + name, payload.value);
        else this.#secrets.remove(PREFIX + name);
        await this.#invalidate(this.#config.usingSecret(name));
      } else {
        if (!this.#config.catalog().some(s => s.name === name)) return { error: '找不到这个 MCP 服务。' };
        if (action === 'test') return await this.#test(name, folder || 'probe');
        if (action === 'toggle') {
          if (!folder || typeof enabled !== 'boolean') return { error: '请先选择当前项目。' };
          this.#config.update(this.#file, next => next.setEnabled(folder, name, enabled));
          if (!enabled) await this.#invalidate([name], folder);
        } else if (action === 'remove') {
          this.#config.update(this.#file, next => next.remove(name));
          await this.#invalidate([name]);
        } else return { error: '未知的 MCP 操作。' };
      }
      return { ok: true };
    } catch (error) {
      return { error: error instanceof SecretError ? error.message : '外部 MCP 操作失败，请检查配置文件和钥匙串。' };
    }
  }

  enabled(folder) {
    return !this.#closing && !!folder && !!this.#config?.enabledFor(folder).length && this.#isProject(folder);
  }

  // One deferred F2 registry per run. Listing the two bridge tools never starts a process.
  forRun(folder, { confirmWrite, onAudit, signal }) {
    if (!this.enabled(folder)) return null;
    if (!this.#projects.has(folder)) this.#projects.set(folder, { hub: this.#hub(this.#config, folder), grants: new Map() });
    const { hub, grants } = this.#projects.get(folder);
    // Revoking and re-enabling a server cannot revive an old run or a pending approval.
    const signals = new Map();
    for (const name of this.#config.enabledFor(folder)) {
      if (!grants.has(name)) grants.set(name, new AbortController());
      const grant = grants.get(name).signal;
      signals.set(name, signal ? AbortSignal.any([grant, signal]) : grant);
    }
    const valid = server => signals.get(server)?.aborted === false;
    let pipeline;
    return async (tool, { query, name, args }, ctx = {}) => {
      if (signal?.aborted) throw new ToolError('ABORTED', '外部 MCP 请求已取消');
      if (tool === 'ext_mcp_search' && [ctx.folder, ctx.scopeFolder, ctx.projectFolder].some(f => f != null && f !== folder))
        throw new ToolError('SCOPE_MISMATCH', '外部 MCP 仅限当前项目');
      const { registry, invoke } = await (pipeline ||= registerExternalTools({ hub, onAudit, confirmWrite, includeServer: valid }));
      if (tool === 'ext_mcp_search' && name === undefined) {
        if (query !== undefined && typeof query !== 'string') throw new ToolError('INVALID_INPUT', 'query 应为字符串');
        return protectOutput({ untrustedOutput: true }, registry.searchCatalog(query).filter(t => valid(t.name.split('.')[1])));
      }
      const server = typeof name === 'string' && name.split('.')[1];
      if (!valid(server)) throw new ToolError('UNKNOWN_TOOL', '没有这个工具或连接已停用');
      if (tool === 'ext_mcp_search') return protectOutput({ untrustedOutput: true }, registry.definition(name));
      if (tool !== 'ext_mcp_call' || args === undefined) throw new ToolError('INVALID_INPUT', '请提供 name 和 args');
      try { return await invoke(name, args, { ...ctx, signal: signals.get(server) }); }
      catch (error) {
        // Why a server did not start quotes its stderr. That is for the person in the settings, never for an AI.
        if (error.code === 'CLOSED') throw new ToolError('CLOSED', '外部 MCP 已断开');
        throw error;
      }
    };
  }

  get active() { return Boolean(this.#projects.size || this.#tests.size || this.#stopping.size); }

  async stopProject(folder) {
    const project = this.#projects.get(folder);
    this.#projects.delete(folder);
    if (project) for (const grant of project.grants.values()) grant.abort();
    const stops = [...this.#tests].filter(t => t.hub.projectFolder === folder).map(t => t.hub.stopAll());
    if (project) stops.push(project.hub.stopAll());
    await this.#track(Promise.all(stops));
  }

  async stopAll() {
    this.#closing = true;
    await Promise.all([
      ...this.#stopping,
      ...[...this.#projects.keys()].map(folder => this.stopProject(folder)),
      ...[...this.#tests].map(t => t.hub.stopAll()),
    ]);
  }
}

module.exports = { McpRuntime };
