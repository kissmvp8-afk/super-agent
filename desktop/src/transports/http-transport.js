'use strict';
const { createHash } = require('node:crypto');
const { readSSE } = require('./sse');

const ENDPOINTS = Object.freeze({
  anthropic: 'https://api.anthropic.com/v1',
  responses: 'https://api.openai.com/v1',
  chat: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
});
const MAX_OUTPUT = 8192, MAX_REQUEST = 256 * 1024;
function configOf(input) {
  const { protocol, model, prices } = input || {};
  if (typeof protocol !== 'string' || !Object.hasOwn(ENDPOINTS, protocol) || typeof model !== 'string' || !/^[A-Za-z0-9][\w.:/-]{0,79}$/.test(model) || model.includes('..') || model === 'null' || Object.hasOwn(Object.prototype, model))
    throw Error('请核对直连协议和模型 ID');
  const raw = input.baseUrl === '' || input.baseUrl == null ? ENDPOINTS[protocol] : input.baseUrl;
  let url;
  try { url = new URL(raw); } catch { throw Error('请填写有效的 API 地址'); }
  if (typeof raw !== 'string' || /[?#\s\\]/.test(raw) || raw.length > 512 || url.username || url.password || url.search || url.hash ||
      !/^\/[\w./~-]*$/.test(url.pathname) || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
    throw Error('API 地址须为 HTTPS 或本机回环地址，不能包含凭据或查询参数');
  const config = { protocol, model, baseUrl: url.origin + url.pathname.replace(/\/+$/, '') };
  if (prices != null) {
    const { input, output, cached = input, cacheWrite = input } = prices;
    if (![input, output, cached, cacheWrite].every(v => Number.isFinite(v) && v >= 0 && v <= 1000000))
      throw Error('请同时填写每百万输入和输出 Token 的价格');
    config.prices = { input, output, cached, cacheWrite };
  }
  return config;
}

// Changing hosts/protocols must never send an existing key to a new destination.
const keySlot = config => 'direct-' + createHash('sha256').update(config.protocol + ':' + config.baseUrl).digest('hex');

function requestFor(config, secret, history, tools) {
  const { protocol, model, baseUrl } = config;
  const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
  const functions = tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  let path, body;
  if (protocol === 'anthropic') {
    path = '/messages';
    headers['x-api-key'] = secret;
    headers['anthropic-version'] = '2023-06-01';
    body = { model, messages: history, max_tokens: MAX_OUTPUT, stream: true };
    if (tools.length) body.tools = functions.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters }));
  } else if (protocol === 'gemini') {
    path = '/models/' + encodeURIComponent(model.replace(/^models\//, '')) + ':streamGenerateContent?alt=sse';
    headers['x-goog-api-key'] = secret;
    body = { contents: history, generationConfig: { maxOutputTokens: MAX_OUTPUT } };
    if (tools.length) body.tools = [{ functionDeclarations: functions }];
  } else {
    headers.authorization = 'Bearer ' + secret;
    if (protocol === 'responses') {
      path = '/responses';
      body = { model, input: history, store: false, stream: true, max_output_tokens: MAX_OUTPUT };
      if (tools.length) {
        body.include = ['reasoning.encrypted_content'];
        body.tools = functions.map(fn => ({ type: 'function', ...fn, strict: false }));
      }
    } else {
      path = '/chat/completions';
      body = { model, messages: history, max_tokens: MAX_OUTPUT, stream: true, stream_options: { include_usage: true } };
      if (tools.length) body.tools = functions.map(fn => ({ type: 'function', function: fn }));
    }
  }
  const payload = JSON.stringify(body);
  if (Buffer.byteLength(payload) > MAX_REQUEST) throw outOfRoom('直连请求超过 256 KiB，请缩小任务或文件范围');
  return { url: baseUrl + path, init: { method: 'POST', credentials: 'omit', redirect: 'error', headers, body: payload } };
}

// Input always includes cache reads and writes. Usage updates in a stream are snapshots, not deltas.
function tokensOf(protocol, u) {
  const valid = x => Number.isSafeInteger(x) && x >= 0;
  const count = x => valid(x) ? x : 0;
  const hasInput = valid(u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount);
  const hasOutput = valid(u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount ?? u.totalTokenCount);
  let input, output, cached, cacheWrite = 0;
  if (protocol === 'anthropic') {
    cached = count(u.cache_read_input_tokens);
    cacheWrite = count(u.cache_creation_input_tokens);
    input = count(u.input_tokens) + cached + cacheWrite;
    output = count(u.output_tokens);
  } else if (protocol === 'gemini') {
    input = count(u.promptTokenCount);
    cached = count(u.cachedContentTokenCount);
    output = count(u.candidatesTokenCount) + count(u.thoughtsTokenCount);
    if (!output && u.totalTokenCount > input) output = count(u.totalTokenCount) - input;
  } else {
    input = count(u.input_tokens ?? u.prompt_tokens);
    output = count(u.output_tokens ?? u.completion_tokens);
    cached = count(u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens);
  }
  if (!hasInput && !hasOutput) return null;
  const partial = !hasInput || !hasOutput || cached + cacheWrite > input;
  return { input, output, cached: Math.min(input, cached), cacheWrite, total: input + output, ...(partial ? { partial } : {}) };
}

// This AI could not finish the work within its limits: another one takes over (provider-relay.js isUnusableError), as after an empty answer.
const outOfRoom = message => Object.assign(Error(message), { noReport: true });

function failure(status) {
  const quota = status === 429;
  const message = quota ? 'API 限流，请稍后重试' : status === 401 || status === 403 ? 'API 身份验证失败，请检查 Key 和访问权限'
    : status ? 'API 请求失败' : 'API 连接中断或响应格式异常';
  return Object.assign(Error(message + (status ? '（HTTP ' + status + '）' : '')), {
    status, rateLimited: quota, providerUnavailable: !status || status >= 500 || [400, 401, 402, 403, 404].includes(status),
  });
}

async function streamTurn(config, { secret, history, tools = [], fetcher = fetch, signal, onText, onExecuted, onUsage }) {
  const { protocol } = config;
  if (typeof secret !== 'string' || !secret.trim() || /\s/.test(secret)) throw Error('请先保存直连 API Key');
  const { url, init } = requestFor(config, secret, history, tools);
  const calls = new Map(), usage = {}, parts = [];
  let text = '', reasoning = '', finished = false, truncated = false, responseItems = [];
  function emit(chunk) {
    if (typeof chunk !== 'string' || !chunk) return;
    text += chunk;
    onText?.(chunk);
  }
  function call(index) {
    if (!calls.has(index)) calls.set(index, { id: '', name: '', args: '' });
    return calls.get(index);
  }
  signal?.throwIfAborted();
  let response;
  try {
    onExecuted?.();
    response = await fetcher(url, { ...init, signal });
  } catch { signal?.throwIfAborted(); throw failure(); }
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => {});
    throw failure(response.status);
  }
  try {
    for await (const frame of readSSE(response.body, { signal })) {
      if (frame.data === '[DONE]') { if (protocol === 'chat') finished = true; break; }
      const e = JSON.parse(frame.data);
      const type = e.type || frame.event;
      if (e.error || type === 'error' || type === 'response.failed') throw failure(['429', 'rate_limit_error', 'rate_limit_exceeded'].includes(String(e.error?.code ?? e.error?.type)) ? 429 : 502);
      if (protocol === 'anthropic') {
        Object.assign(usage, e.message?.usage, e.usage);
        if (type === 'content_block_start') {
          const block = e.content_block;
          if (block.type === 'tool_use') Object.assign(call(e.index), { name: block.name, id: block.id, initial: block.input });
          if (block.type === 'text') emit(block.text);
        }
        if (type === 'content_block_delta') {
          if (e.delta.type === 'text_delta') emit(e.delta.text);
          if (e.delta.type === 'input_json_delta') call(e.index).args += e.delta.partial_json;
        }
        if (['max_tokens', 'refusal', 'model_context_window_exceeded'].includes(e.delta?.stop_reason)) truncated = true;
        if (type === 'message_stop') { finished = true; break; }
      } else if (protocol === 'responses') {
        if (type === 'response.output_text.delta') emit(e.delta);
        if (['response.output_item.added', 'response.output_item.done'].includes(type) && e.item.type === 'function_call')
          Object.assign(call(e.output_index), { id: e.item.call_id, name: e.item.name, args: e.item.arguments || '' });
        if (type === 'response.function_call_arguments.delta') call(e.output_index).args += e.delta;
        if (type === 'response.function_call_arguments.done') call(e.output_index).args = e.arguments;
        if (type === 'response.incomplete') { Object.assign(usage, e.response?.usage); truncated = true; break; }
        if (type === 'response.completed') {
          Object.assign(usage, e.response.usage);
          responseItems = e.response.output || [];
          for (const [i, item] of responseItems.entries()) if (item.type === 'function_call')
            Object.assign(call(i), { name: item.name, id: item.call_id, args: item.arguments });
          if (!text) for (const item of responseItems) for (const part of item.content || []) emit(part.text);
          finished = true;
          break;
        }
      } else if (protocol === 'gemini') {
        Object.assign(usage, e.usageMetadata);
        const c = e.candidates?.[0];
        for (const part of c?.content?.parts || []) {
          parts.push(part);
          if (!part.thought) emit(part.text);
          const fn = part.functionCall;
          if (fn) Object.assign(call(parts.length), { id: fn.id, name: fn.name, initial: fn.args });
        }
        if (c?.finishReason) {
          finished = c.finishReason === 'STOP';
          truncated = !finished;
        }
      } else {
        Object.assign(usage, e.usage);
        const choice = e.choices?.[0], delta = choice?.delta;
        emit(delta?.content);
        reasoning += delta?.reasoning_content || '';
        for (const part of delta?.tool_calls || []) {
          const fn = call(part.index ?? 0);
          if (part.id) fn.id = part.id;
          fn.name += part.function?.name || '';
          fn.args += part.function?.arguments || '';
        }
        if (choice?.finish_reason) {
          finished = ['stop', 'tool_calls'].includes(choice.finish_reason);
          truncated = !finished;
        }
      }
    }
  } catch (error) {
    signal?.throwIfAborted();
    throw error.status ? error : failure();
  } finally { onUsage?.(tokensOf(protocol, usage)); }
  if (truncated) throw outOfRoom('模型输出被截断或拦截，未执行该轮工具');
  if (!finished) throw failure();
  const actions = [...calls.values()].map(fn => {
    let input;
    try { input = fn.args ? JSON.parse(fn.args) : fn.initial; } catch { throw Error('工具参数格式不正确'); }
    if (!fn.name || (!fn.id && protocol !== 'gemini') || !input || Array.isArray(input) || typeof input !== 'object')
      throw Error('工具调用缺少名称、编号或参数');
    return { id: fn.id, name: fn.name, input };
  });
  return { text, actions, parts, reasoning, responseItems };
}
module.exports = { configOf, keySlot, outOfRoom, streamTurn, MAX_OUTPUT, MAX_REQUEST };
