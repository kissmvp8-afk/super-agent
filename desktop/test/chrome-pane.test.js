'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  ChromePane,
  findSystemChrome,
  buildCleanArgs,
  buildCdpArgs,
} = require('../src/chrome-pane');

function makeFakeProc() {
  const proc = new EventEmitter();
  proc.exitCode = null;
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.exitCode = 0;
    queueMicrotask(() => proc.emit('exit', 0, null));
  };
  return proc;
}

function makeFakeWebSocketClass(handlers) {
  return class FakeWebSocket extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit('open');
      });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      const reply = handlers(msg);
      queueMicrotask(() => {
        if (this.readyState !== 1) return;
        this.emit('message', JSON.stringify({ id: msg.id, result: reply }));
        if (msg.method === 'Page.navigate') {
          this.emit('message', JSON.stringify({ method: 'Page.loadEventFired', params: {} }));
        }
      });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit('close');
    }
  };
}

test('findSystemChrome discovers real Chrome/Edge per platform and honors SUPER_AGENT_CHROME', () => {
  const mac = findSystemChrome({
    platform: 'darwin',
    env: {},
    exists: p => p === '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  assert.equal(mac?.name, 'Google Chrome');

  const win = findSystemChrome({
    platform: 'win32',
    env: { PROGRAMFILES: 'C:\\Program Files', 'PROGRAMFILES(X86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
    exists: p => p.endsWith('msedge.exe'),
  });
  assert.equal(win?.name, 'Microsoft Edge');

  const custom = findSystemChrome({
    platform: 'linux',
    env: { SUPER_AGENT_CHROME: '/opt/my-chrome' },
    exists: p => p === '/opt/my-chrome',
  });
  assert.equal(custom?.path, '/opt/my-chrome');

  assert.equal(findSystemChrome({ platform: 'linux', env: {}, exists: () => false }), null);
});

test('buildCleanArgs has zero debugging/automation flags; buildCdpArgs binds loopback 127.0.0.1 without --enable-automation', () => {
  const clean = buildCleanArgs('/tmp/sa-profile', 'https://gemini.google.com/app');
  assert.ok(clean.includes('--user-data-dir=/tmp/sa-profile'));
  assert.ok(clean.includes('https://gemini.google.com/app'));
  assert.ok(!clean.some(a => /remote-debugging|enable-automation|headless/i.test(a)));

  const cdp = buildCdpArgs('/tmp/sa-profile', 9333, 'about:blank');
  assert.ok(cdp.includes('--user-data-dir=/tmp/sa-profile'));
  assert.ok(cdp.includes('--remote-debugging-port=9333'));
  assert.ok(cdp.includes('--remote-debugging-address=127.0.0.1'));
  assert.ok(!cdp.some(a => /enable-automation|headless/i.test(a)));
});

test('ChromePane enforces password/risky-click redlines and runs clean zero-debug Google Sign-In flow on the same isolated profile', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-chrome-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const profileDir = path.join(dir, 'chrome-profile');
  const downloads = path.join(dir, 'downloads');

  const spawns = [];
  let currentUrl = 'https://accounts.google.com/v3/signin';
  let pageState = { url: currentUrl, title: '登录 - Google', text: 'Sign in', controls: [{ n: 1, tag: 'input', label: '密码' }] };
  let findResult = { label: '密码', secret: true, editable: true, x: 10, y: 10, w: 100, h: 30 };

  const FakeWS = makeFakeWebSocketClass((msg) => {
    if (msg.method === 'Page.navigate') {
      currentUrl = msg.params.url;
      pageState = { ...pageState, url: currentUrl };
      return {};
    }
    if (msg.method === 'Runtime.evaluate') {
      const expr = msg.params.expression || '';
      if (expr.includes('pageRead') || expr.includes('walkRoots')) return { result: { value: pageState } };
      if (expr.includes('data-sa-n')) return { result: { value: findResult } };
      if (expr.includes('location.href')) return { result: { value: currentUrl } };
      return { result: { value: { ok: true } } };
    }
    if (msg.method === 'Page.captureScreenshot') return { data: 'ZmFrZQ==' };
    return {};
  });

  const dialogReplies = [1, 0, 0]; // 1) refuse risky click; 2) choose clean Chrome login; 3) click "登录好了，继续"
  const dialogCalls = [];
  const pane = new ChromePane({
    profileDir,
    downloads,
    chrome: { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
    electron: {
      dialog: {
        showMessageBox: async (opts) => {
          dialogCalls.push(opts);
          const response = dialogReplies.shift();
          // Simulate the user closing the clean sign-in Chrome window right before clicking "登录好了，继续"
          if (opts.message.includes('请在打开的 Chrome 中完成 Google 登录') && pane.cleanProc) {
            pane.cleanProc.kill();
            currentUrl = 'https://gemini.google.com/app';
            pageState = { url: currentUrl, title: 'Gemini', text: 'Deep Research ready', controls: [] };
          }
          return { response };
        },
      },
    },
    spawn: (cmd, args) => {
      const proc = makeFakeProc();
      spawns.push({ cmd, args, proc });
      return proc;
    },
    fetch: async () => ({
      ok: true,
      json: async () => [{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9444/devtools/page/1' }],
    }),
    WebSocketImpl: FakeWS,
    freePort: async () => 9444,
  });

  // 1. Open Gemini -> redirected to accounts.google.com -> readNow marks googleLogin: true with guidance
  const opened = await pane.act('open', { url: 'https://accounts.google.com/v3/signin' });
  assert.equal(opened.googleLogin, true);
  assert.match(opened.hint, /纯净 Chrome/);
  assert.equal(spawns.length, 1);
  assert.ok(spawns[0].args.includes('--remote-debugging-address=127.0.0.1'));

  // 2. Password field is strictly blocked
  const pw = await pane.act('fill', { n: 1, text: 'secret123' });
  assert.match(pw.error, /密码/);

  // 3. Risky button requires native dialog confirmation; refusing blocks the click
  findResult = { label: '立即付款', secret: false, editable: false, x: 50, y: 50, w: 80, h: 30 };
  const risky = await pane.act('click', { n: 2 });
  assert.equal(risky.refused, true);
  assert.match(dialogCalls[0].message, /付款/);

  // 4. ask_user on Google login launches Clean Sign-In Chrome (ZERO debug flags!) on the SAME isolated profile, then reconnects CDP
  const signedIn = await pane.act('ask_user', { question: '请先登录 Google 账号' });
  assert.equal(spawns.length, 3, '1) initial CDP Chrome, 2) clean zero-debug Chrome for login, 3) reconnected CDP Chrome');
  assert.ok(!spawns[1].args.some(a => /remote-debugging|enable-automation/i.test(a)), 'clean login Chrome must have zero debug/automation flags');
  assert.ok(spawns[1].args.includes('--user-data-dir=' + profileDir), 'clean login must use the exact same isolated profile');
  assert.ok(spawns[2].args.includes('--user-data-dir=' + profileDir), 'reconnected CDP must reuse the signed-in profile');
  assert.equal(signedIn.page.url, 'https://gemini.google.com/app');

  await pane.close();
});

test('ChromePane on macOS quits the sign-in Chrome itself (closing the window does not quit Chrome there) before reconnecting', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-chrome-mac-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spawns = [];
  const FakeWS = makeFakeWebSocketClass((msg) => {
    if (msg.method === 'Runtime.evaluate') {
      const expr = msg.params.expression || '';
      if (expr.includes('location.href')) return { result: { value: 'https://gemini.google.com/app' } };
      return { result: { value: { url: 'https://gemini.google.com/app', title: 'Gemini', text: 'ok', controls: [] } } };
    }
    return {};
  });
  const pane = new ChromePane({
    profileDir: path.join(dir, 'profile'),
    chrome: { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'Google Chrome' },
    platform: 'darwin',
    electron: { dialog: { showMessageBox: async () => ({ response: 0 }) } },
    spawn: (cmd, args) => { const proc = makeFakeProc(); spawns.push({ args, proc }); return proc; },
    fetch: async () => ({ ok: true, json: async () => [{ type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9555/devtools/page/1' }] }),
    WebSocketImpl: FakeWS,
    freePort: async () => 9555,
  });
  pane.waitCleanClosed = (orig => async ms => orig.call(pane, Math.min(ms, 50)))(pane.waitCleanClosed);
  await pane.launchCleanSignIn();
  await assert.rejects(() => pane.ensureConnected(), /Command\+Q/);
  await pane.quitClean();
  const out = await pane.promptUser('请登录 Google', { needsGoogleLogin: true });
  assert.ok(spawns.some(s => s.proc.killed && !s.args.some(a => /remote-debugging/.test(a))), 'sign-in Chrome was quit by us');
  assert.equal(out.reply, '用户已在纯净 Chrome 完成登录');
  await pane.close();
});
