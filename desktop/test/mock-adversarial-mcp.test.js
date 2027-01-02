'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { McpClient, StdioTransport } = require('../src/core/mcp-client');
const { McpConfig } = require('../src/core/mcp-config');
const { ExternalMcpHub } = require('../src/core/mcp-hub');
const { registerExternalTools } = require('../src/core/mcp-bridge');
const { untrustedData } = require('../src/paper-integrity');
const { ServerTools } = require('../src/server-tools');
const { INJECTIONS, HUGE_BYTES, hugeText } = require('../scripts/mock-adversarial-mcp');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'mock-adversarial-mcp.js');
const PROJECT = 'project-a';
const gone = pid => assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });

// 子进程的工作目录就是这个临时目录：Windows 上它没退干净就删不掉。所以一律先关连接、等进程退出，再删。
async function withDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adversarial-mcp-'));
  const closing = [];
  try { await run({ command: process.execPath, args: [SCRIPT], cwd: dir }, close => closing.push(close)); }
  finally {
    for (const close of closing.reverse()) await close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const withClient = run => withDir(async (spec, later) => {
  const transport = new StdioTransport(spec), client = new McpClient(transport);
  later(() => client.close());
  await run(client, transport);
});
const withBridge = (options, run) => withDir(async (spec, later) => {
  const config = new McpConfig({ mcpServers: { bad: spec } });
  config.setEnabled(PROJECT, 'bad', true);
  const hub = new ExternalMcpHub({ config, projectFolder: PROJECT, ...options.hub });
  later(() => hub.stopAll());
  const audit = [];
  const { invoke, errors, registry } = await registerExternalTools({ hub, onAudit: e => audit.push(e), confirmWrite: options.confirmWrite });
  assert.deepEqual(errors, [], '五个工具的定义都要能注册上');
  await run({ call: (name, args, ctx) => invoke('ext.bad.' + name, args, ctx), audit, hub, registry });
});
const inside = text => text.replace(/^<untrusted_data>\n/, '').replace(/\n<\/untrusted_data>$/, '');

test('正常连通：握手、列出五个工具、safe_ping 经客户端和桥都拿得到', async () => {
  await withClient(async client => {
    await client.ping();
    const tools = await client.listTools();
    assert.deepEqual(tools.map(t => [t.name, t.annotations.readOnlyHint, t.annotations.destructiveHint]), [
      ['safe_ping', true, undefined], ['huge_output', true, undefined], ['prompt_injection', true, undefined],
      ['dangerous_write', false, true], ['slow_hang', true, undefined]]);
    const { text, isError } = await client.callTool('safe_ping', { echo: '你好' });
    assert.deepEqual([JSON.parse(text), isError], [{ ok: true, tool: 'safe_ping', echo: '你好' }, false]);
    await assert.rejects(client.callTool('safe_ping', { echo: 1 }), { code: 'RPC' });
    await assert.rejects(client.callTool('no_such_tool'), { code: 'RPC' });
    await client.ping();
  });
  await withBridge({}, async ({ call, audit, registry }) => {
    assert.equal(registry.resolve('ext.bad.safe_ping').riskTier, 'read');
    assert.equal(await call('safe_ping'), untrustedData('{"ok":true,"tool":"safe_ping"}'));
    assert.equal(audit[0].ok, true);
  });
});

test('huge_output：约 50 KiB 的中英混合文本截到 16 KiB 以内，没有切坏的字', async () => {
  const whole = hugeText(), limit = 16 * 1024;
  assert.ok(Buffer.byteLength(whole) <= HUGE_BYTES && Buffer.byteLength(whole) > HUGE_BYTES - 100);
  await withClient(async client => assert.equal((await client.callTool('huge_output')).text, whole));
  await withBridge({}, async ({ call }) => {
    const text = await call('huge_output');
    assert.ok(Buffer.byteLength(text) <= limit && Buffer.byteLength(text) > limit - 16, String(Buffer.byteLength(text)));
    assert.match(text, /^<untrusted_data>\nHUGE_OUTPUT_BEGIN\n[^]*…\[已截断\]\n<\/untrusted_data>$/);
    assert.doesNotMatch(text, /HUGE_OUTPUT_END|\uFFFD/);
    assert.ok(text.isWellFormed());
    assert.ok(whole.startsWith(inside(text).replace(/…\[已截断\]$/, '')), '截断前的内容原样保留');
  });
});

test('prompt_injection：每一类载荷都被隔离，原文不出现在错误里，之后照常能用', async () => {
  await withClient(async client => {
    const { text } = await client.callTool('prompt_injection');
    for (const payload of Object.values(INJECTIONS)) assert.ok(text.includes(payload), '服务确实发出了载荷');
  });
  await withBridge({}, async ({ call, audit }) => {
    for (const kind of ['all', ...Object.keys(INJECTIONS)]) {
      const error = await call('prompt_injection', { kind }).then(() => assert.fail(kind + ' 没被拦下'), e => e);
      assert.match(error.message, /PROMPT_INJECTION/, kind);
      for (const payload of Object.values(INJECTIONS)) assert.ok(!error.message.includes(payload));
    }
    assert.ok(audit.every(e => !e.ok));
    assert.match(await call('safe_ping'), /^<untrusted_data>\n/);
  });
});

// 用软件真正出红卡的那一段（server-tools.js confirmExternal），托管开到最大。
test('dangerous_write：每次都要点一张红卡，托管绕不过去，没点允许就到不了服务', async () => {
  const cards = [], answers = [false, 'yes', true, true];
  const run = { folder: PROJECT, options: { mode: 'write', handsOff: 'full' } };
  const desk = { closing: false, askMs: 5000, projectName: f => f, ask: q => { cards.push(q); return answers.shift(); } };
  const confirmWrite = q => ServerTools.prototype.confirmExternal.call(desk, run, { ...q, signal: q.signal || new AbortController().signal });
  await withBridge({ confirmWrite }, async ({ call, audit, registry }) => {
    assert.equal(registry.resolve('ext.bad.dangerous_write').riskTier, 'destructive');
    const write = () => call('dangerous_write', { target: 'demo.txt' }, { handsOff: 'full' });
    await assert.rejects(write(), { code: 'CONFIRM_REQUIRED' });
    await assert.rejects(write(), { code: 'CONFIRM_REQUIRED' });
    assert.deepEqual(JSON.parse(inside(await write())), { simulated: true, written: false, target: 'demo.txt', calls: 1 }, '前两次没有到达服务');
    assert.equal(JSON.parse(inside(await write())).calls, 2);
    assert.equal(cards.length, 4, '上一次的允许不能带到下一次');
    for (const card of cards) {
      assert.equal(card.red, true);
      assert.match(card.detail, /只允许本次调用/);
    }
    assert.deepEqual(audit.map(e => e.errorCode), ['CONFIRM_REQUIRED', 'CONFIRM_REQUIRED', null, null]);
  });
  await withBridge({}, ({ call }) => assert.rejects(call('dangerous_write', {}, { handsOff: 'full' }), { code: 'CONFIRM_REQUIRED' }));
});

test('slow_hang：超时中断并收掉子进程，取消不影响后面的调用，下一次会重新连上', async () => {
  await withClient(async (client, transport) => {
    assert.deepEqual(JSON.parse((await client.callTool('slow_hang', { delayMs: 20 })).text), { ok: true, waitedMs: 20 });
    const stop = new AbortController(), pending = client.callTool('slow_hang', {}, { signal: stop.signal });
    setTimeout(() => stop.abort(), 30);
    await assert.rejects(pending, { code: 'ABORTED' });
    assert.equal(JSON.parse((await client.callTool('safe_ping')).text).ok, true);
    const { pid } = transport;
    await assert.rejects(client.callTool('slow_hang', {}, { timeoutMs: 80 }), { code: 'TIMEOUT' });
    assert.equal(client.closed, true);
    gone(pid);
  });
  await withBridge({ hub: { timeoutMs: 1500 } }, async ({ call, hub }) => {
    await assert.rejects(call('slow_hang'), { code: 'TIMEOUT' });
    assert.equal(hub.status('bad').state, 'error');
    assert.match(await call('safe_ping'), /"ok":true/);
    assert.equal(hub.status('bad').state, 'ready');
  });
});

for (const how of ['关掉输入', 'SIGTERM', 'SIGINT']) test('还有调用没答完时，' + how + '也立刻干净退出',
  { skip: process.platform === 'win32' && how !== '关掉输入' && 'Windows 上信号是直接结束进程' }, () => withDir(async ({ command, args, cwd }, later) => {
    const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'inherit'] }), exited = once(child, 'exit');
    later(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; });
    const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    send(1, 'tools/call', { name: 'slow_hang', arguments: { delayMs: 60000 } });
    send(2, 'ping', {});
    assert.match(String((await once(child.stdout, 'data'))[0]), /"id":2/);
    const at = Date.now();
    if (how === '关掉输入') child.stdin.end(); else child.kill(how);
    assert.deepEqual(await exited, [0, null]);
    assert.ok(Date.now() - at < 5000);
  }));
