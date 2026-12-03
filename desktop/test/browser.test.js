'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

const { riskOf, enterRisk, webAddress } = require('../src/browser-pane');
const { BrowserBridge, mcpArgs, BROWSER_TOOL_NAMES } = require('../src/browser-bridge');
const { TOOLS: MCP_TOOLS } = require('../src/browser-mcp');
const agent = require('../src/browser-agent');
const planner = require('../src/planner');

test('收不回的按钮要问，登录和搜索不问', () => {
  assert.match(riskOf({ label: '提交订单' }), /提交订单/);
  assert.match(riskOf({ label: 'Place order' }), /Place order/);
  assert.match(riskOf({ label: '删除' }), /删除/);
  assert.match(riskOf({ label: '保存', submit: true }), /提交这个表单/);
  assert.equal(riskOf({ label: '登录', submit: true, loginForm: true }), null);
  assert.equal(riskOf({ label: '搜索', submit: true }), null);
  assert.equal(riskOf({ label: '下一页' }), null);
  assert.equal(riskOf({ label: '订单列表' }), null);
  assert.equal(enterRisk({ search: true }), null);
  assert.equal(enterRisk({ words: 'text q 搜索' }), null);
  assert.match(enterRisk({ textarea: true, words: '' }), /多行/);
  assert.match(enterRisk({ words: 'text comment', submitLabel: '发送' }), /发送/);
  assert.equal(enterRisk({ words: 'text name', submitLabel: '下一步' }), null);
});

test('地址栏：网址、裸域名、搜索词；不打开 file: 和 javascript:', () => {
  assert.equal(webAddress('example.com/a'), 'https://example.com/a');
  assert.equal(webAddress('http://localhost:3000/'), 'http://localhost:3000/');
  assert.match(webAddress('天气 北京'), /^https:\/\/www\.bing\.com\/search\?q=/);
  assert.equal(webAddress('file:///etc/passwd'), null);
  assert.equal(webAddress('javascript:alert(1)'), null);
  assert.equal(webAddress(''), null);
});

test('只给 Claude 和 Codex 接浏览器，命令行带上 MCP 服务器与非交互放行配置', () => {
  const spec = { node: '/Apps/Super Agent.app/Contents/MacOS/Super Agent', script: '/u/browser-mcp.js', env: { ELECTRON_RUN_AS_NODE: '1', SUPER_AGENT_BROWSER: '127.0.0.1:5', SUPER_AGENT_BROWSER_TOKEN: 't' } };
  const claude = mcpArgs('claude', spec);
  assert.equal(claude[0], '--mcp-config');
  assert.equal(JSON.parse(claude[1]).mcpServers.browser.command, spec.node);
  assert.deepEqual(claude.slice(2), ['--allowedTools', 'mcp__browser']);
  const codex = mcpArgs('codex', spec);
  assert.ok(codex.includes('mcp_servers.browser.command="/Apps/Super Agent.app/Contents/MacOS/Super Agent"'));
  assert.ok(codex.some(a => a.startsWith('mcp_servers.browser.env={ELECTRON_RUN_AS_NODE="1",')));
  assert.ok(codex.includes('mcp_servers.browser.required=true'));
  assert.ok(codex.includes('mcp_servers.browser.default_tools_approval_mode="approve"'));
  assert.ok(codex.includes('mcp_servers.browser.enabled_tools=' + JSON.stringify(BROWSER_TOOL_NAMES)));
  assert.deepEqual([...BROWSER_TOOL_NAMES].sort(), MCP_TOOLS.map(t => t.name).sort());
  assert.equal(mcpArgs('antigravity', spec), null);
  assert.equal(mcpArgs('claude', null), null);
});

test('派活顺序：Codex Luna → Claude Haiku → Codex Astra，不用 Sol；连不上的跳过', () => {
  assert.deepEqual(agent.CHAIN.map(j => j.provider + ' ' + j.model), ['codex gpt-6-luna', 'claude haiku', 'codex gpt-6.2-astra']);
  assert.ok(!agent.CHAIN.some(j => /sol/.test(j.model)));
  assert.deepEqual(agent.chainFor(id => id === 'claude').map(j => j.model), ['haiku']);
  assert.equal(agent.reportOf('…\n【汇报】已导出 12 条订单。【/汇报】'), '已导出 12 条订单。');
});

test('一家失败按顺序换下一家，任务文件不留在下载文件夹', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-browser-'));
  const calls = [], switches = [];
  const result = await agent.runTask({
    task: '查天气', folder: path.join(folder, 'task'), usable: () => true, browser: { node: 'n', script: 's', env: {} },
    run: async (id, prompt, options) => {
      calls.push(id + ' ' + options.model);
      assert.equal(options.mode, 'write');
      assert.ok(options.browser);
      fs.writeFileSync(path.join(options.cwd, '.super-agent-task.md'), prompt);
      if (calls.length === 1) throw new Error('model not available');
      return { output: '【汇报】晴，25 度。【/汇报】' };
    },
    onSwitch: s => switches.push(s.to.provider),
  });
  assert.deepEqual(calls, ['codex gpt-6-luna', 'claude haiku']);
  assert.deepEqual(switches, ['claude']);
  assert.equal(result.report, '晴，25 度。');
  assert.equal(fs.existsSync(path.join(folder, 'task')), false);   // nothing saved: the empty folder is removed
  await assert.rejects(agent.runTask({ task: 'x', folder, usable: () => false, run: async () => ({}) }), /Codex 或 Claude/);

  const seenPrompts = [];
  const switched = await agent.runTask({
    task: '深度研究', prompt: '请用 browser_open 打开 Gemini', folder: path.join(folder, 'deep'),
    usable: () => true, browser: { node: 'n', script: 's', env: {} },
    run: async (id, prompt) => {
      seenPrompts.push([id, prompt]);
      if (id === 'codex') return { output: '【汇报】没开始：浏览器访问服务不可用，无法打开 Gemini。【/汇报】' };
      return { output: '【汇报】已开始【/汇报】' };
    },
  });
  assert.match(seenPrompts[0][1], /browser_read/);
  assert.equal(switched.job.provider, 'claude');
  assert.equal(switched.report, '已开始');

  const approvalSwitched = await agent.runTask({
    task: '深度研究', prompt: '请用 browser_open 打开 Gemini', folder: path.join(folder, 'approval'),
    usable: () => true, browser: { node: 'n', script: 's', env: {} },
    run: async (id) => {
      if (id === 'codex') return { output: '【汇报】没开始：打开 Gemini 小窗时，浏览器工具提示“需要审批”，但当前审批策略不允许，因此无法继续操作。【/汇报】' };
      return { output: '【汇报】已开始【/汇报】' };
    },
  });
  assert.equal(approvalSwitched.job.provider, 'claude');
  assert.equal(approvalSwitched.report, '已开始');

  // User intentionally declining an irreversible web button should NOT trigger switching to another AI.
  const userDeclinedCalls = [];
  const declined = await agent.runTask({
    task: '提交订单', folder: path.join(folder, 'declined'),
    usable: () => true, browser: { node: 'n', script: 's', env: {} },
    run: async (id) => {
      userDeclinedCalls.push(id);
      return { output: '【汇报】点「提交订单」时用户没有同意，已停止操作。【/汇报】' };
    },
  });
  assert.deepEqual(userDeclinedCalls, ['codex']);

  // A page that itself says "需要审批" is the task's content, not a refused tool: the same AI's report stands.
  const formCalls = [];
  const form = await agent.runTask({
    task: '填请假单', folder: path.join(folder, 'form'),
    usable: () => true, browser: { node: 'n', script: 's', env: {} },
    run: async (id) => { formCalls.push(id); return { output: '【汇报】请假单已填好，页面提示提交后需要审批，提交前请你确认。【/汇报】' }; },
  });
  assert.deepEqual(formCalls, ['codex']);
  assert.match(form.report, /需要审批/);
  assert.match(declined.report, /用户没有同意/);
});

test('不能接浏览器的程序拿到浏览器任务会说清楚', async () => {
  await assert.rejects(planner.run('kimi', 'hi', { mode: 'write', cwd: os.tmpdir(), browser: { node: 'n', script: 's', env: {} } }), /暂时不能操作浏览器小窗/);
});

test('Claude 接浏览器时只带一组 --allowedTools 且放行 mcp__browser__*，不被测试命令覆盖', async t => {
  if (process.platform === 'win32') return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-claude-browser-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'argv.txt');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.1.0"; exit 0; fi
printf '%s\n' "$@" > '${log}'
echo "【汇报】已开始【/汇报】"
`, { mode: 0o755 });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = await planner.run('claude', 'hi', {
    mode: 'write', cwd: dir, model: 'haiku',
    env: { PATH: bin + path.delimiter + process.env.PATH },
    browser: { node: 'n', script: 's', env: { ELECTRON_RUN_AS_NODE: '1' } },
  });
  assert.match(res.output, /已开始/);
  const argv = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(argv.filter(a => a === '--allowedTools').length, 1);
  assert.ok(argv.includes('mcp__browser'));
  assert.ok(argv.includes('mcp__browser__*'));
  assert.ok(!argv.includes('Bash(npm test)'));
});

test('Codex 接浏览器时带上 default_tools_approval_mode=approve、enabled_tools 与 required=true', async t => {
  if (process.platform === 'win32') return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-codex-browser-'));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const log = path.join(dir, 'argv.txt');
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "0.169.0"; exit 0; fi
printf '%s\n' "$@" > '${log}'
echo "【汇报】已开始【/汇报】"
`, { mode: 0o755 });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = await planner.run('codex', 'hi', {
    mode: 'write', cwd: dir, model: 'gpt-6-luna',
    env: { PATH: bin + path.delimiter + process.env.PATH },
    browser: { node: 'n', script: 's', env: { ELECTRON_RUN_AS_NODE: '1' } },
  });
  assert.match(res.output, /已开始/);
  const argv = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(argv[0], 'exec');
  assert.ok(argv.includes('mcp_servers.browser.required=true'));
  assert.ok(argv.includes('mcp_servers.browser.default_tools_approval_mode="approve"'));
  assert.ok(argv.includes('mcp_servers.browser.enabled_tools=' + JSON.stringify(BROWSER_TOOL_NAMES)));
});

test('MCP 服务器经本机端口把动作转给小窗，令牌不对就拒绝', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-bridge-'));
  const seen = [];
  const bridge = new BrowserBridge({ dir, act: async (tool, args) => {
    seen.push([tool, args]);
    if (tool === 'screenshot') return { image: 'AAAA', url: 'https://x.test/' };
    return { url: 'https://x.test/', title: '测试', text: '你好', controls: ['[1] 按钮「搜索」'], login: true };
  } });
  const spec = await bridge.start();
  try {
    const bad = await fetch('http://' + spec.env.SUPER_AGENT_BROWSER + '/act', { method: 'POST', headers: { 'x-token': 'nope' }, body: '{}' });
    assert.equal(bad.status, 403);
    const child = spawn(process.execPath, [spec.script], { env: { ...process.env, ...spec.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const replies = [];
    let buf = '';
    child.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { replies.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
    const send = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    send({ id: 3, method: 'tools/call', params: { name: 'browser_click', arguments: { n: 1 } } });
    send({ id: 4, method: 'tools/call', params: { name: 'browser_screenshot', arguments: {} } });
    for (let i = 0; i < 100 && replies.length < 4; i++) await new Promise(r => setTimeout(r, 30));
    child.stdin.end();
    const byId = Object.fromEntries(replies.map(r => [r.id, r]));
    assert.equal(byId[1].result.serverInfo.name, 'super-agent-browser');
    assert.ok(byId[2].result.tools.some(t => t.name === 'browser_ask_user'));
    for (const tool of byId[2].result.tools) {
      assert.equal(tool.annotations?.destructiveHint, false, tool.name + ' should declare destructiveHint=false');
      assert.equal(tool.annotations?.openWorldHint, false, tool.name + ' should declare openWorldHint=false');
    }
    const readTool = byId[2].result.tools.find(t => t.name === 'browser_read');
    const shotTool = byId[2].result.tools.find(t => t.name === 'browser_screenshot');
    assert.equal(readTool.annotations.readOnlyHint, true);
    assert.equal(shotTool.annotations.readOnlyHint, true);
    assert.match(byId[3].result.content[0].text, /\[1\] 按钮「搜索」/);
    assert.match(byId[3].result.content[0].text, /请用户自己登录/);
    assert.equal(byId[4].result.content[0].type, 'image');
    assert.deepEqual(seen.map(s => s[0]), ['click', 'screenshot']);
  } finally { bridge.stop(); }
});

test('小窗 UA 去除 Electron 与应用名，兼容 Google 登录与反爬校验', () => {
  const { cleanUserAgent } = require('../src/browser-pane');
  const raw = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) super-agent-desktop/0.5.1 Chrome/136.0.0.0 Electron/45.2.3 Safari/537.36';
  const cleaned = cleanUserAgent(raw);
  assert.doesNotMatch(cleaned, /Electron\//i);
  assert.doesNotMatch(cleaned, /super-agent/i);
  assert.match(cleaned, /Chrome\/136\.0\.0\.0 Safari\/537\.36/);
});

test('pageRead 识别 ARIA 菜单项并把弹层与输入框排在侧边栏历史链接之前', () => {
  const vm = require('node:vm');
  const { pageRead, pageClick, pageVerifyOrSetFill } = require('../src/browser-pane');
  function makeEl(tag, opts = {}) {
    const attrs = { ...(opts.attrs || {}) };
    const el = {
      tagName: tag.toUpperCase(),
      innerText: opts.text || '',
      textContent: opts.text || '',
      value: opts.value || '',
      isContentEditable: Boolean(opts.contentEditable),
      disabled: false,
      shadowRoot: opts.shadowRoot || null,
      clicked: false,
      focused: false,
      events: [],
      getAttribute: k => (Object.hasOwn(attrs, k) ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); },
      removeAttribute: k => { delete attrs[k]; },
      getClientRects: () => [{ width: 40, height: 20 }],
      getBoundingClientRect: () => ({ top: 10, bottom: 30, left: 10, right: 50, width: 40, height: 20 }),
      closest: sel => {
        if (opts.inOverlay && sel.includes('cdk-overlay-container')) return {};
        if (opts.inSidebar && sel.includes('nav')) return {};
        return null;
      },
      focus() { this.focused = true; },
      click() { this.clicked = true; },
      dispatchEvent(ev) { this.events.push(ev.type); },
    };
    return el;
  }
  const sidebarLinks = Array.from({ length: 180 }, (_, i) => makeEl('a', { attrs: { href: '/app/' + i }, text: '历史对话 ' + i, inSidebar: true }));
  const composer = makeEl('div', { attrs: { role: 'textbox', 'aria-label': '输入问题' }, contentEditable: true });
  const deepMenu = makeEl('div', { attrs: { role: 'menuitemradio', 'aria-checked': 'false' }, text: 'Deep Research', inOverlay: true });
  const shadowBtn = makeEl('button', { text: '开始研究' });
  const shadowHost = makeEl('div', { shadowRoot: {
    querySelectorAll: sel => (sel === '[data-sa-n]' ? [] : [shadowBtn]),
    querySelector: sel => (sel === `[data-sa-n="${shadowBtn.getAttribute('data-sa-n')}"]` ? shadowBtn : null),
  } });
  const all = [...sidebarLinks, composer, deepMenu, shadowHost];
  const ctx = {
    window: { innerHeight: 900, innerWidth: 1200 },
    location: { href: 'https://gemini.google.com/app' },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block', opacity: '1' }),
    getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
    Event: class { constructor(type) { this.type = type; } },
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    document: {
      title: 'Gemini',
      body: { innerText: 'Gemini' },
      createRange: () => ({ selectNodeContents() {} }),
      querySelectorAll: sel => (sel === '[data-sa-n]' ? [] : all),
      querySelector: sel => all.find(e => sel === `[data-sa-n="${e.getAttribute('data-sa-n')}"]`) || null,
    },
  };
  const page = vm.runInNewContext(`(${pageRead.toString()})({ text: 1000, controls: 20 })`, ctx);
  assert.equal(page.controls.length, 20);
  assert.ok(page.controls.slice(0, 3).some(c => /输入框「输入问题」/.test(c)), 'composer should be prioritized ahead of sidebar');
  assert.ok(page.controls.slice(0, 3).some(c => /菜单项「Deep Research」/.test(c)), 'overlay menuitemradio should be prioritized ahead of sidebar');

  // Shadow DOM click fallback should find and click elements inside shadowRoot.
  const shadowN = Number(shadowBtn.getAttribute('data-sa-n'));
  assert.ok(shadowN > 0);
  assert.equal(vm.runInNewContext(`(${pageClick.toString()})(${shadowN})`, ctx), true);
  assert.equal(shadowBtn.clicked, true);

  // Unfocused fill fallback populates empty contenteditable and dispatches input event.
  const composerN = Number(composer.getAttribute('data-sa-n'));
  assert.equal(vm.runInNewContext(`(${pageVerifyOrSetFill.toString()})(${JSON.stringify({ n: composerN, value: '第一行\n第二行' })})`, ctx), true);
  assert.equal(composer.textContent, '第一行\n第二行');
  assert.ok(composer.events.includes('input'));
});

test('Windows cmd.exe shim 参数转义保护含等号/引号/空格的 MCP 参数', () => {
  assert.equal(planner.winShellArg('exec'), 'exec');
  assert.equal(planner.winShellArg('--skip-git-repo-check'), '--skip-git-repo-check');
  assert.equal(
    planner.winShellArg('mcp_servers.browser.command="C:\\Program Files\\Super Agent\\Super Agent.exe"'),
    '"mcp_servers.browser.command=\\"C:\\Program Files\\Super Agent\\Super Agent.exe\\""',
  );
  assert.equal(
    planner.winShellArg('mcp_servers.browser.default_tools_approval_mode="approve"'),
    '"mcp_servers.browser.default_tools_approval_mode=\\"approve\\""',
  );
});

test('深度研究放行的按钮里，付款/订阅/删除仍然每次都问', () => {
  const { BrowserPane } = require('../src/browser-pane');
  const pane = Object.create(BrowserPane.prototype);
  pane.view = { webContents: { getURL: () => 'https://gemini.google.com/app/abc' } };
  pane.trust({ host: /(^|\.)gemini\.google\.com$/, words: /发送|send|提交|submit|开始|start|确认|confirm|研究|research|继续|continue/i });
  assert.equal(pane.trustedHere('开始研究'), true);
  assert.equal(pane.trustedHere('Send message'), true);
  assert.equal(pane.trustedHere(null), true);
  for (const label of ['确认付款', '确认订阅 Google One', 'Confirm purchase', '升级并继续', 'Delete research', '删除研究']) {
    assert.equal(pane.trustedHere(label), false, label);
  }
  pane.view = { webContents: { getURL: () => 'https://example.com/' } };
  assert.equal(pane.trustedHere('开始研究'), false);
  pane.trust(null);
});
