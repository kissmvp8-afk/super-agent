'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readSSE } = require('../src/transports/sse');
const { configOf, keySlot } = require('../src/transports/http-transport');
const { MAX_TURNS } = require('../src/transports/http-agent-loop');
const { Settings } = require('../src/settings');
const { MonthlyBudget } = require('../src/budget');
const { Usage } = require('../src/usage');
const { tokenCost, weeklyBill } = require('../src/costs');
const { isRateOrQuotaError, isUnusableError } = require('../src/provider-relay');
const planner = require('../src/planner');
const providers = require('../src/providers');

const id = 'openai-compat', model = 'demo-1', secret = 'fake-local-secret';
const prices = { input: 1000, output: 2000, cached: 500, cacheWrite: 1500 };
const config = protocol => ({ protocol, model, prices });
const run = (fetcher, options = {}) => planner.run(id, '工作', { secret, model, http: config('chat'), fetcher, ...options });
function dir(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-http-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}
function events(...items) {
  return new Response(items.map(item => 'data: ' + (typeof item === 'string' ? item : JSON.stringify(item)) + '\n\n').join(''));
}
const chatUsage = { prompt_tokens: 100, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 20 } };
const chatText = (text = '完成', usage = chatUsage) => events({ choices: [{ delta: { content: text }, finish_reason: 'stop' }] },
  { choices: [], usage }, '[DONE]');
function chatTools(...inputs) {
  const tool_calls = inputs.map(([name, input], index) => ({
    index, id: 'tc' + index, type: 'function', function: { name, arguments: JSON.stringify(input) },
  }));
  return events({ choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }], usage: chatUsage }, '[DONE]');
}

test('SSE decodes byte splits, CRLF, comments, events, multiline data and enforces a cap', async () => {
  async function* bytes() {
    for (const byte of Buffer.from(':hi\r\nevent: hello\r\ndata: 你好\r\ndata: 2\r\rdata: tail')) yield Uint8Array.of(byte);
  }
  assert.deepEqual(await Array.fromAsync(readSSE(bytes())), [{ event: 'hello', data: '你好\n2' }, { event: 'message', data: 'tail' }]);
  await assert.rejects(Array.fromAsync(readSSE(bytes(), { maxBytes: 4 })), /过大/);
});

test('direct API has no install or launch, survives reload and only stores validated public fields', async t => {
  const file = path.join(dir(t), 'settings.json');
  const settings = new Settings(file);
  settings.setDirectApi({ ...config('chat'), secret, headers: { authorization: secret }, baseUrl: 'https://example.com/v1/' });
  settings.setAvailable([id]);
  settings.setRole('plan', id);
  const saved = new Settings(file);
  assert.equal(saved.roles.plan, id);
  assert.deepEqual(saved.directApi, { ...config('chat'), baseUrl: 'https://example.com/v1' });
  assert.ok(!fs.readFileSync(file, 'utf8').includes(secret));
  assert.notEqual(keySlot(saved.directApi), keySlot(configOf(config('chat'))));
  assert.notEqual(keySlot(configOf(config('responses'))), keySlot(configOf(config('chat'))));
  for (const baseUrl of ['http://example.org', 'https://example.org?key=a', 'https://a:b@example.org', 'file:///tmp']) {
    assert.throws(() => configOf({ ...config('chat'), baseUrl }));
  }
  for (const patch of [{ protocol: 'constructor' }, { model: 'bad id' }, { prices: { input: 2 } }])
    assert.throws(() => configOf({ ...config('chat'), ...patch }));
  assert.equal((await providers.detect(id)).path, null);
  assert.equal(providers.needsNpm(id), false);
  assert.throws(() => providers.launch(id, 'connect'));
  assert.throws(() => providers.installOf(id));
  const rec = providers.recommend([id]);
  assert.deepEqual([rec.plan.provider, rec.write.provider, rec.review.provider, rec.ui.provider], [id, id, id, null]);
});

const arg = { path: 'sample.txt' };
const args = JSON.stringify(arg);
const fixtures = {
  chat: {
    suffix: '/chat/completions', header: 'authorization',
    first: () => events({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'read_file', arguments: args.slice(0, 6) } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] }, finish_reason: 'tool_calls' }] },
      { usage: chatUsage }, '[DONE]'),
    last: () => chatText(), result: b => b.messages.at(-1).content,
  },
  responses: {
    suffix: '/responses', header: 'authorization',
    first: () => events({ type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'x', name: 'read_file' } },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: args },
      { type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 20 } } } }),
    last: () => events({ type: 'response.output_text.delta', delta: '完成' }, { type: 'response.completed',
      response: { usage: { input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 20 } } } }),
    result: b => b.input.at(-1).output,
  },
  anthropic: {
    suffix: '/messages', header: 'x-api-key',
    first: () => events({ type: 'message_start', message: { usage: { input_tokens: 70, cache_read_input_tokens: 20, cache_creation_input_tokens: 10, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { id: 'x', type: 'tool_use', name: 'read_file', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: args } },
      { type: 'message_delta', usage: { output_tokens: 50 } }, { type: 'message_stop' }),
    last: () => events({ type: 'content_block_delta', delta: { type: 'text_delta', text: '完成' } },
      { type: 'message_delta', usage: { input_tokens: 80, cache_read_input_tokens: 20, output_tokens: 50 } }, { type: 'message_stop' }),
    result: b => b.messages.at(-1).content[0].content,
  },
  gemini: {
    suffix: '/models/demo-1:streamGenerateContent?alt=sse', header: 'x-goog-api-key',
    first: () => events({ candidates: [{ content: { parts: [{ thoughtSignature: 'signed', functionCall: { id: 'x', name: 'read_file', args: arg } }] },
      finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 42, thoughtsTokenCount: 8 } }),
    last: () => events({ candidates: [{ content: { parts: [{ text: '完成' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 100, cachedContentTokenCount: 20, candidatesTokenCount: 50 } }),
    result: b => b.contents.at(-1).parts[0].functionResponse.response.result,
  },
};
for (const [protocol, f] of Object.entries(fixtures)) test(protocol + ' streams tool results, text and cumulative usage', async t => {
  const cwd = dir(t), requests = [], chunks = [];
  fs.writeFileSync(path.join(cwd, arg.path), '读到的内容');
  const r = await run(async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    return requests.length === 1 ? f.first() : f.last();
  }, { http: config(protocol), mode: 'review', cwd, onText: s => chunks.push(s) });
  const [first, second] = requests;
  assert.ok(first.url.endsWith(f.suffix));
  assert.equal(first.init.headers[f.header], f.header === 'authorization' ? 'Bearer ' + secret : secret);
  assert.equal(first.init.redirect, 'error');
  assert.equal(first.init.credentials, 'omit');
  assert.ok(!(first.url + first.init.body).includes(secret));
  assert.ok(!first.init.body.includes('write_file'));
  assert.equal(f.result(second.body), '读到的内容');
  assert.ok(second.init.body.includes('"x"'));
  if (protocol === 'gemini') assert.ok(second.init.body.includes('signed'));
  assert.equal(r.tail, '完成');
  assert.deepEqual(chunks, ['完成']);
  assert.deepEqual(r.tokens, { input: 200, output: 100, cached: 40, cacheWrite: protocol === 'anthropic' ? 10 : 0, total: 300 });
  assert.equal(tokenCost(r.tokens, prices), protocol === 'anthropic' ? 0.385 : 0.38);
});

test('staged new files and unique edits become visible to tools before publication', async t => {
  const cwd = dir(t), file = path.join(cwd, 'sub/new.txt'), calls = [];
  const output = await run(async (_, { body }) => {
    calls.push(JSON.parse(body));
    if (calls.length === 1) return chatTools(['write_file', { path: 'sub/new.txt', content: 'hello' }],
      ['edit_file', { path: 'sub/new.txt', oldText: 'hello', newText: 'world' }],
      ['list_files', { path: 'sub' }], ['read_file', { path: 'sub/new.txt' }]);
    calls.push(fs.existsSync(file));
    return chatText();
  }, { mode: 'write', cwd });
  assert.equal(calls[0].tools.length, 4);
  assert.deepEqual(calls[1].messages.slice(-2).map(m => m.content), ['new.txt', 'world']);
  assert.equal(calls[2], false);
  assert.equal(fs.readFileSync(file, 'utf8'), 'world');
  assert.equal(output.tokens.total, 300);
});

test('rejects traversal, private and linked files, malformed edits, shell and unauthorized writes', async t => {
  const cwd = dir(t), file = path.join(cwd, 'one.txt');
  fs.writeFileSync(file, 'abc abc');
  fs.writeFileSync(path.join(cwd, 'auth.txt'), 'password="secret-string"');
  fs.writeFileSync(path.join(cwd, 'large.txt'), 'X'.repeat(65537));
  const bad = ['../foo', 'C:\\out', '/etc/passwd', '.env', '.git/config', 'x/../test', 'auth.txt', 'large.txt'];
  if (process.platform !== 'win32') {
    fs.symlinkSync(os.tmpdir(), path.join(cwd, 'linked'));
    fs.linkSync(file, path.join(cwd, 'alias'));
    bad.push('linked/x', 'alias');
  }
  // told no and nothing more: no content comes back, nothing is written, and the run goes on
  for (const name of bad) for (const call of [['write_file', { path: name, content: 'no' }], ['read_file', { path: name }], ['edit_file', { path: name, oldText: 'abc', newText: 'no' }]]) {
    const sent = [];
    const r = await run(async (_, { body }) => { sent.push(JSON.parse(body)); return sent.length > 1 ? chatText() : chatTools(call); }, { cwd, mode: 'write' });
    assert.equal(r.output, '完成');
    assert.match(sent[1].messages.at(-1).content, /^没有做成：/, name);
    assert.ok(!/secret-string|XXXX/.test(JSON.stringify(sent[1].messages)), name);
  }
  assert.equal(fs.existsSync(path.join(cwd, '..', 'foo')), false);
  if (process.platform !== 'win32') fs.unlinkSync(path.join(cwd, 'alias'));
  const checks = [
    ['write', 'shell', { command: 'echo hi' }], ['review', 'write_file', { path: 'x', content: 'x' }],
    ['plan', 'read_file', { path: 'one.txt' }], ['text', 'list_files', { path: '.' }],
  ];
  for (const [mode, name, input] of checks) {
    let count = 0;
    await assert.rejects(run(async () => count++ ? chatText() : chatTools([name, input]), { cwd, mode }));
    assert.equal(count, 1);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'abc abc');
});

test('a slip of the model comes back to it as the result, and the work goes on', async t => {
  const cwd = dir(t), sent = [];
  fs.writeFileSync(path.join(cwd, 'one.js'), 'let a = 1;\nlet b = 1;\n');
  const slips = [['read_file', { path: 'gone.js' }], ['edit_file', { path: 'one.js', oldText: '= 1', newText: '= 2' }],
    ['write_file', { path: 'one.js', content: 'x' }], ['edit_file', { path: 'gone.js', oldText: 'a', newText: 'b' }]];
  const r = await run(async (_, { body }) => {
    sent.push(JSON.parse(body));
    if (sent.length === 1) return chatTools(...slips, ['list_files', { path: './' }]);
    if (sent.length === 2) return chatTools(['edit_file', { path: './one.js', oldText: 'a = 1', newText: 'a = 2' }]);
    return chatText();
  }, { cwd, mode: 'write' });
  assert.equal(r.output, '完成');
  assert.deepEqual(sent[1].messages.slice(-5).map(m => m.content.startsWith('没有做成：')), [true, true, true, true, false]);
  assert.equal(sent[1].messages.at(-1).content, 'one.js');
  assert.equal(sent[2].messages.at(-1).content, 'OK');
  assert.equal(fs.readFileSync(path.join(cwd, 'one.js'), 'utf8'), 'let a = 2;\nlet b = 1;\n');
});

for (const [protocol, f] of Object.entries(fixtures)) test(protocol + ' says a failed tool call failed', async t => {
  let second = null, n = 0;
  await run(async (_, { body }) => { if (n++) second = JSON.parse(body); return n === 1 ? f.first() : f.last(); }, { http: config(protocol), mode: 'review', cwd: dir(t) });
  if (protocol === 'anthropic') assert.equal(second.messages.at(-1).content[0].is_error, true);
  if (protocol === 'gemini') assert.match(second.contents.at(-1).parts[0].functionResponse.response.error, /^没有做成：/);
  else assert.match(f.result(second), /^没有做成：/);
});

test('running out of rounds, room or credit hands the work to another AI', async t => {
  const cwd = dir(t);
  const cases = [[async () => chatTools(['list_files', { path: '.' }]), {}], [async () => events({ choices: [{ delta: { content: 'x' }, finish_reason: 'length' }] }), {}],
    [async () => new Response('', { status: 402 }), {}], [async () => new Response('', { status: 400 }), {}], [async () => chatText(), { prompt: 'x'.repeat(300 * 1024) }]];
  for (const [fetcher, { prompt }] of cases) await assert.rejects(planner.run(id, prompt || '工作', { secret, model, http: config('chat'), fetcher, cwd, mode: 'write' }), e => isUnusableError(e));
});

test('aborts, stream failures and bounded tool loops never publish staged writes', async t => {
  const cwd = dir(t);
  for (const reason of ['cancel', 'truncated', 'incomplete', 'loop', 'bad']) {
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(run(async () => {
      if (!calls++) return chatTools(['write_file', { path: 'new.txt', content: 'work' }]);
      if (reason === 'loop') return chatTools(['list_files', { path: '.' }]);
      if (reason === 'cancel') controller.abort();
      if (reason === 'bad') return events('not-json');
      return events({ choices: [{ delta: { content: 'partial' }, finish_reason: reason === 'truncated' ? 'length' : null }] });
    }, { cwd, mode: 'write', signal: controller.signal }), e => {
      if (reason === 'cancel') assert.ok(e.aborted);
      assert.ok(e.tokens.total >= 150);
      return true;
    });
    assert.equal(calls, reason === 'loop' ? MAX_TURNS : 2);
    assert.equal(fs.existsSync(path.join(cwd, 'new.txt')), false);
  }
});

test('redacts upstream failures and exposes only retry classification to relay', async () => {
  for (const status of [401, 429, 503]) await assert.rejects(run(async () => new Response(secret, { status })), e => {
    assert.equal(isRateOrQuotaError(e), status === 429);
    assert.equal(isUnusableError(e), status !== 429);
    assert.ok(!e.message.includes(secret));
    return true;
  });
  await assert.rejects(run(async () => { throw Error(secret); }), e => !e.message.includes(secret));
  await assert.rejects(run(null, { mode: 'search' }), /不支持/);
  await assert.rejects(run(null, { model: 'stale' }), /不一致/);
  await assert.rejects(run(null, { signal: AbortSignal.abort() }), e => e.aborted);
});

test('metered calls reserve before execution, settle on actual usage once, and survive restart', async t => {
  const cwd = dir(t), file = path.join(cwd, 'budget.json'), log = path.join(cwd, 'usage.json');
  const usage = new Usage(log), budget = new MonthlyBudget(file, { runs: () => usage.runs });
  budget.setLimit(1);
  const invoke = fetcher => budget.runAI(id, 'work', { model, http: config('chat'), secret, fetcher },
    { name: 'API', timeout: 60000, run: planner.run, usage });
  let started = false;
  const pending = invoke(async () => { started = true; return chatText(); });
  const approval = budget.view().pending[0];
  assert.ok(approval.amount > 1);
  assert.equal(started, false);
  budget.answer(approval.id, true, approval.version);
  assert.equal(budget.view().reserved, approval.amount);
  await pending;
  assert.equal(budget.view().reserved, 0);
  assert.equal(budget.view().spent, 0.19);
  budget.setLimit(null);
  await assert.rejects(invoke(async () => events({ choices: [{ finish_reason: 'length' }], usage: chatUsage })));
  const runs = new Usage(log).runs;
  assert.deepEqual(runs.map(r => [r.ok, r.tokenCost]), [[true, 0.19], [false, 0.19]]);
  assert.equal(weeklyBill(runs).spent, 0.38);
  assert.equal(usage.summary()[id].week.tokenCost, 0.38);
  assert.equal(new MonthlyBudget(file, { runs: () => runs }).view().spent, 0.38);
  assert.ok(!fs.readFileSync(log, 'utf8').includes(secret));
});

test('missing prices or incomplete usage fall back to time estimates, explicit zero rates are preserved', async () => {
  const result = await run(async () => chatText('ok', { prompt_tokens: 3 }));
  assert.equal(result.tokens.partial, true);
  assert.equal(tokenCost(result.tokens, prices), null);
  assert.equal(tokenCost({ input: 42, output: 1 }, null), null);
  assert.equal(tokenCost({ input: 42, output: 1 }, { input: 0, output: 0 }), 0);
  assert.equal((await run(async () => chatText('ok', null))).tokens, null);
});
