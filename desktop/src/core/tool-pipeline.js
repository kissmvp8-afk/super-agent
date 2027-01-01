'use strict';
// In-process tools and their protocol adapters share these guards. The bridge owns transport and authentication.
const { assertReference, untrustedData } = require('../paper-integrity');

const CORE_SCHEMA_BUDGET = 8 * 1024;
const MCP_FIELDS = new Set(['name', 'description', 'inputSchema', 'annotations']);
const identifier = s => typeof s === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(s);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const types = {
  object, array: Array.isArray, integer: Number.isInteger, number: Number.isFinite,
  string: v => typeof v === 'string', boolean: v => typeof v === 'boolean', null: v => v === null,
};

class ToolError extends Error {
  constructor(code, message) { super(message); Object.defineProperty(this, 'code', { value: code }); }
}

// Only the deterministic subset used here. A field with no type (e.g. a number or a choice) is unconstrained.
function checkSchema(schema) {
  if (!object(schema)) throw new TypeError('inputSchema 必须是对象');
  const { type, properties = {}, required = [], items } = schema;
  if (type !== undefined && (typeof type !== 'string' || !Object.hasOwn(types, type))) throw new TypeError('inputSchema 类型无效');
  if (!object(properties) || !Array.isArray(required) || new Set(required).size !== required.length ||
      required.some(key => typeof key !== 'string' || !Object.hasOwn(properties, key))) throw new TypeError('inputSchema 的 properties 或 required 无效');
  for (const child of Object.values(properties)) checkSchema(child);
  if (items !== undefined) checkSchema(items);
}

class ToolRegistry {
  #tools = [];
  #byName = new Map();

  register(spec) {
    const { name, aliases = [], group = '', summary = spec.description || '', riskTier = 'read',
      maxCallsPerStep = null, quotaGroup = name, untrustedOutput = false, maxOutputBytes = null } = spec;
    if (!Array.isArray(aliases) || ![name, ...aliases, quotaGroup, riskTier].every(identifier)) throw new TypeError('工具名、别名或分组无效');
    if (typeof group !== 'string' || typeof summary !== 'string') throw new TypeError('工具分组和摘要必须是字符串');
    const keys = [name, ...aliases];
    if (new Set(keys).size !== keys.length || keys.some(key => this.#byName.has(key))) throw new Error('工具名或别名重复：' + name);
    if (typeof spec.handler !== 'function') throw new TypeError('工具缺少 handler');
    if (spec.inputSchema?.type !== 'object') throw new TypeError('工具需要 object 类型的 inputSchema');
    checkSchema(spec.inputSchema);
    if ([maxCallsPerStep, maxOutputBytes].some(n => n !== null && (!Number.isSafeInteger(n) || n < 0))) throw new TypeError('工具上限无效');
    // Preserve the original field order on the wire. Never expose a handler or a policy as part of the Schema.
    const definition = structuredClone(Object.fromEntries(Object.entries(spec).filter(([key]) => MCP_FIELDS.has(key))));
    const entry = Object.freeze({ ...spec, aliases: [...aliases], group, summary: summary.replace(/\s+/g, ' ').trim().slice(0, 100),
      riskTier, maxCallsPerStep, quotaGroup, untrustedOutput, maxOutputBytes, definition });
    this.#tools.push(entry);
    for (const key of keys) this.#byName.set(key, entry);
    return this;
  }

  resolve(name) {
    const entry = this.#byName.get(name);
    if (!entry) throw new ToolError('UNKNOWN_TOOL', '没有这个工具');
    return entry;
  }

  catalog() { return this.#tools.map(({ name, group, summary, riskTier }) => ({ name, group, summary, riskTier })); }
  searchCatalog(query, limit = 10) {
    const q = String(query ?? '').trim().toLowerCase();
    return this.catalog().filter(({ name, group, summary }) =>
      [name, group, summary, ...this.resolve(name).aliases].some(s => s.toLowerCase().includes(q))).slice(0, Math.max(0, limit));
  }
  definition(name) { return structuredClone(this.resolve(name).definition); }
  definitions(names = this.#tools.filter(t => !t.deferred).map(t => t.name)) { return names.map(name => this.definition(name)); }
  schemaBytes(names) { return Buffer.byteLength(JSON.stringify(this.definitions(names))); }
  assertBudget(names, limit = CORE_SCHEMA_BUDGET) {
    const bytes = this.schemaBytes(names);
    if (bytes > limit) throw new ToolError('SCHEMA_BUDGET', '工具 Schema 超出预算（' + bytes + ' / ' + limit + ' 字节）');
    return bytes;
  }
}

function resolveAlias(call, next) {
  call.spec = call.registry.resolve(call.tool);
  return next();
}

function validate(value, { type, required = [], properties = {}, items }, field = '参数') {
  if (type && !types[type](value)) throw new ToolError('INVALID_INPUT', field + ' 应为 ' + type);
  if (object(value)) {
    for (const key of required) if (!Object.hasOwn(value, key)) throw new ToolError('INVALID_INPUT', '缺少必填参数：' + key);
    for (const [key, child] of Object.entries(properties)) if (Object.hasOwn(value, key)) validate(value[key], child, field + '.' + key);
  }
  if (items && Array.isArray(value)) value.forEach((item, i) => validate(item, items, field + '[' + i + ']'));
}

function validateInput(call, next) {
  // A domain parser validates and returns the input the handler needs (including legacy coercions and error messages).
  const { spec, args, ctx } = call;
  if (spec.parseInput) call.args = spec.parseInput(args, ctx);
  else validate(args, spec.definition.inputSchema);
  return next();
}

function takeQuota(used, { quotaGroup, maxCallsPerStep, limitMessage }) {
  const count = Object.hasOwn(used, quotaGroup) ? used[quotaGroup] : 0;
  if (count >= maxCallsPerStep) throw new ToolError('RATE_LIMIT', limitMessage || '这一步的工具调用次数用完了');
  Object.defineProperty(used, quotaGroup, { value: count + 1, writable: true, enumerable: true, configurable: true });
}

function rateLimitGuard(call, next) {
  const { spec, ctx } = call;
  if (spec.maxCallsPerStep !== null) {
    const take = () => takeQuota(ctx.used || call.counters, spec);
    // A human question is chargeable only when it actually opens a new card.
    if (spec.deferQuota) call.ctx = { ...ctx, takeQuota: take };
    else take();
  }
  return next();
}

function scopeGuard({ spec, ctx }, next) {
  if (spec.riskTier !== 'read' && ctx.scopeFolder && ctx.folder && ctx.scopeFolder !== ctx.folder)
    throw new ToolError('SCOPE_MISMATCH', spec.scopeMessage || '不能写入别的项目');
  return next();
}

// Only application code can add a fixed introduction outside the untrusted data. A JSON object with the same fields cannot.
class Reference {
  constructor(text, prefix) { this.text = text; this.prefix = prefix; }
}

function protectOutput(spec, value) {
  if (spec.untrustedOutput) {
    if (value === null && spec.emptyMessage) value = spec.emptyMessage;
    else if (value instanceof Reference) value = value.prefix + untrustedData(value.text);
    else {
      if (typeof value !== 'string') assertReference(value);   // check raw fields before JSON escapes control characters
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      value = untrustedData(text); // scan the complete input, including any tail we later discard
      if (spec.truncateOutput && spec.maxOutputBytes != null && Buffer.byteLength(value) > spec.maxOutputBytes) {
        const marker = '…[已截断]';
        const room = spec.maxOutputBytes - Buffer.byteLength(untrustedData(marker));
        if (room >= 0) {
          const bytes = Buffer.from(text);
          let end = room;
          while (end && (bytes[end] & 0xc0) === 0x80) end--;
          value = untrustedData(bytes.toString('utf8', 0, end) + marker);
        }
      }
    }
  }
  if (spec.maxOutputBytes != null && Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value)) > spec.maxOutputBytes)
    throw new ToolError('OUTPUT_TOO_LARGE', spec.outputMessage || '工具返回的内容超过大小上限');
  return value;
}

async function untrustedWrap(call, next) {
  Object.freeze(call);   // extensions cannot switch the resolved tool after its guards have run
  return protectOutput(call.spec, await next());
}

// Audit last, on unwind, including rejection by any earlier guard. Unknown names and arbitrary error codes can contain private data.
async function auditMiddleware(call, next, onAudit) {
  const at = Date.now();
  let errorCode = null;
  try { return await next(); }
  catch (error) { errorCode = error instanceof ToolError ? error.code : 'TOOL_ERROR'; throw error; }
  finally {
    const { spec } = call;
    try {
      await onAudit?.({ tool: spec ? call.tool : null, resolvedName: spec?.name ?? null, riskTier: spec?.riskTier ?? null,
        ok: errorCode === null, errorCode, ms: Date.now() - at, at });
    } catch { /* an audit sink cannot change the outcome of a tool */ }
  }
}

// Extensions run inside the guards, in order: (call, next) => result. A handler receives (args, ctx).
// Share ctx.used or a step object across calls. With no context, one pipeline represents one step.
function createPipeline({ registry, middlewares = [], onAudit }) {
  const chain = [resolveAlias, validateInput, rateLimitGuard, scopeGuard, untrustedWrap, ...middlewares];
  const counts = new WeakMap(), defaultStep = {};
  function invoke(tool, args = {}, ctx = defaultStep) {
    const step = object(ctx.step) ? ctx.step : ctx;
    if (!counts.has(step)) counts.set(step, Object.create(null));
    const call = { registry, tool, args, ctx, counters: counts.get(step) };
    let last = -1;
    async function dispatch(i) {
      if (i <= last) throw new Error('不能重复调用 next');
      last = i;
      if (i === chain.length) return call.spec.handler(call.args, call.ctx);
      return chain[i](call, () => dispatch(i + 1));
    }
    return auditMiddleware(call, () => dispatch(0), onAudit);
  }
  return { registry, invoke };
}

class ToolAdapter {
  constructor(options) { this.pipeline = options.pipeline || createPipeline(options); }
  toMcpList(names) { return this.pipeline.registry.definitions(names); }
  invoke(name, args, ctx) { return this.pipeline.invoke(name, args, ctx); }

  // No process.argv, stdio, shell or transport. Both entry points invoke the very same step.
  async dispatchCli(argv, ctx) {
    if (!Array.isArray(argv) || !argv.every(s => typeof s === 'string')) return { error: '无效的工具命令' };
    const [tool, command, name, flag, json] = argv;
    if (tool !== 'tool') return { error: '无效的工具命令' };
    try {
      if (command === 'list' && argv.length === 2) return { tools: this.toMcpList() };
      if (command === 'schema' && argv.length === 3) return { tool: this.pipeline.registry.definition(name) };
      if (command === 'call' && (argv.length === 3 || (argv.length === 5 && flag === '--json'))) {
        let args = {};
        try { if (flag) args = JSON.parse(json); } catch { return { error: '工具参数不是有效的 JSON' }; }
        const result = await this.invoke(name, args, ctx);
        try { return { result: JSON.parse(JSON.stringify(result ?? null)) }; }
        catch { return { error: '工具返回的内容不是有效的 JSON' }; }
      }
      return { error: '无效的工具命令' };
    } catch (error) { return { error: String(error?.message ?? error) }; }
  }
}

module.exports = { ToolError, ToolRegistry, createPipeline, ToolAdapter, CORE_SCHEMA_BUDGET, takeQuota, protectOutput, Reference };
