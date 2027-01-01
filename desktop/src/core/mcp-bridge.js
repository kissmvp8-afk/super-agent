'use strict';
const { ToolError, ToolRegistry, createPipeline } = require('./tool-pipeline');
const { assertReference } = require('../paper-integrity');

function tier(annotations) {
  if (annotations?.destructiveHint === true) return 'destructive';
  if (annotations?.destructiveHint !== undefined && annotations.destructiveHint !== false) return 'write';
  return annotations?.readOnlyHint === true ? 'read' : 'write';
}

function externalSpec(hub, server, tool, confirmWrite) {
  const name = 'ext.' + server + '.' + tool.name;
  const riskTier = tier(tool.annotations);
  const description = typeof tool.description === 'string' ? tool.description : '';
  const inputSchema = structuredClone(tool.inputSchema);
  assertReference(description);
  assertReference(JSON.stringify(inputSchema));
  assertReference(inputSchema);
  return {
    name, description, inputSchema, group: 'ext.' + server, riskTier,
    deferred: true, untrustedOutput: true, truncateOutput: true, maxOutputBytes: 16 * 1024,
    async handler(args, ctx = {}) {
      const projectFolder = hub.projectFolder;
      if ([ctx.folder, ctx.scopeFolder, ctx.projectFolder].some(folder => folder != null && folder !== projectFolder))
        throw new ToolError('SCOPE_MISMATCH', '外部 MCP 仅限当前项目');
      // Confirm a snapshot. Even a different F2 pipeline using this registry must enforce the same decision.
      const input = structuredClone(args);
      if (riskTier !== 'read') {
        let approved = false;
        try { approved = await confirmWrite?.({ tool: name, projectFolder, riskTier, signal: ctx.signal, args: structuredClone(input) }); }
        catch { /* fail closed */ }
        if (approved !== true) throw new ToolError('CONFIRM_REQUIRED', '外部 MCP 写操作需要确认');
      }
      if (ctx.signal?.aborted) throw new ToolError('ABORTED', '外部 MCP 请求已取消');
      const result = await hub.callTool(server, tool.name, input, { expectedTool: tool, signal: ctx.signal });
      if (result.error) throw new ToolError(result.error.code, result.error.message);
      if (result.isError) throw new ToolError('MCP_TOOL_ERROR', '外部 MCP 工具执行失败');
      return result.text;
    },
  };
}

// Bind once to a project's step registry. Invalid external definitions never hide healthy siblings.
async function registerExternalTools({ hub, registry = new ToolRegistry(), confirmWrite, onAudit, includeServer }) {
  const errors = [];
  registry.assertBudget();
  for (const { server, tools, error } of await hub.catalog({ includeServer })) {
    if (error) { errors.push({ server, ...error }); continue; }
    for (const tool of tools) {
      try { registry.register(externalSpec(hub, server, tool, confirmWrite)); }
      catch { errors.push({ server, code: 'INVALID_TOOL', message: '外部 MCP 工具定义无效或重复' }); }
    }
  }
  return { ...createPipeline({ registry, onAudit }), errors };
}

module.exports = { registerExternalTools };
