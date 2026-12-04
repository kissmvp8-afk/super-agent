'use strict';
// 真实 Chrome 驱动 (chrome-pane.js):
// Google blocks `accounts.google.com` sign-in inside Electron's embedded WebContentsView ("This browser or app may not be secure").
// This module drives the user's real installed Chrome/Edge with an isolated `--user-data-dir` (never touching their personal browser
// profile or bookmarks) over loopback-only CDP (`127.0.0.1`) using Node's built-in `fetch` and `WebSocket` (zero extra dependencies).
//
// Two-step clean Google Sign-In flow:
//   1. Clean Sign-In Mode (`launchCleanSignIn`): launches real Chrome with ZERO debugging/automation flags on the isolated profile,
//      so Google Sign-In / Passkey / 2FA succeeds as a 100% genuine Chrome browser.
//   2. CDP Session Mode (`ensureConnected`): reuses the SAME isolated profile (now already signed in) with `--remote-debugging-port`
//      bound strictly to `127.0.0.1` and WITHOUT `--enable-automation`, exposing the same `act(tool, args)` & safety gates as BrowserPane.

const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {
  pageReport, pageRead, pageFind, pageClick, pageFocus, pageChoose, pageVerifyOrSetFill, pageFocused,
  call, hostOf, TEXT_LIMIT, CONTROLS_LIMIT, riskOf, enterRisk, webAddress, NEVER_TRUSTED,
} = require('./browser-pane');

const LOAD_MS = 20000;
const CDP_READY_MS = 15000;
const GOOGLE_LOGIN_RE = /^https:\/\/accounts\.google\.com\//i;
const LOGIN_ASK_RE = /登录|账号|会员|google|sign\s*in|log\s*in/i;

function chromeCandidates(platform = process.platform, env = process.env, home = os.homedir()) {
  const list = [];
  if (env.SUPER_AGENT_CHROME) list.push({ path: env.SUPER_AGENT_CHROME, name: 'Chrome' });
  if (platform === 'darwin') {
    list.push(
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'Google Chrome' },
      { path: path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'), name: 'Google Chrome' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', name: 'Microsoft Edge' },
      { path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', name: 'Brave Browser' },
    );
  } else if (platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    list.push(
      { path: path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      { path: path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      { path: path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      { path: path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
      { path: path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
    );
  } else {
    list.push(
      { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
      { path: '/usr/bin/google-chrome-stable', name: 'Google Chrome' },
      { path: '/usr/bin/microsoft-edge', name: 'Microsoft Edge' },
      { path: '/usr/bin/brave-browser', name: 'Brave Browser' },
    );
  }
  return list;
}

function findSystemChrome({ platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  for (const item of chromeCandidates(platform, env, home)) {
    try {
      if (item.path && exists(item.path)) return item;
    } catch { /* try next */ }
  }
  return null;
}

function freeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function buildCleanArgs(profileDir, url = 'https://gemini.google.com/app') {
  return [
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    webAddress(url) || 'https://gemini.google.com/app',
  ];
}

function buildCdpArgs(profileDir, port, url = 'about:blank') {
  return [
    '--user-data-dir=' + profileDir,
    '--remote-debugging-port=' + port,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1180,820',
    url,
  ];
}

class CdpClient {
  constructor(WebSocketImpl = globalThis.WebSocket) {
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect(wsUrl, timeoutMs = 10000) {
    if (typeof this.WebSocketImpl !== 'function') {
      return Promise.reject(new Error('当前 Node 环境缺少 WebSocket，无法连接 Chrome'));
    }
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocketImpl(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('连接 Chrome 调试通道超时'));
      }, timeoutMs);
      const onOpen = () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve(this);
      };
      const onError = (err) => {
        clearTimeout(timer);
        if (!this.ws) reject(new Error('无法连接 Chrome 调试通道：' + (err?.message || '连接失败')));
      };
      const onMessage = (ev) => {
        let msg;
        try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data || '')); } catch { return; }
        if (msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) entry.reject(new Error(msg.error.message || 'CDP 调用失败'));
          else entry.resolve(msg.result);
        } else if (msg.method && this.listeners.has(msg.method)) {
          for (const fn of [...this.listeners.get(msg.method)]) {
            try { fn(msg.params); } catch { /* ignore */ }
          }
        }
      };
      const onClose = () => {
        this.ws = null;
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Chrome 窗口已关闭'));
        }
        this.pending.clear();
      };
      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError);
        ws.addEventListener('message', onMessage);
        ws.addEventListener('close', onClose);
      } else {
        ws.once('open', onOpen);
        ws.on('error', onError);
        ws.on('message', (data) => onMessage({ data }));
        ws.on('close', onClose);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
  }

  isOpen() { return Boolean(this.ws && this.ws.readyState === 1); }

  send(method, params = {}, timeoutMs = 20000) {
    if (!this.isOpen()) return Promise.reject(new Error('Chrome 窗口未连接'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Chrome 操作超时：' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    try { ws.close(); } catch { /* ignore */ }
  }
}

const KEY_DEFS = Object.freeze({
  Enter: { key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
});

class ChromePane {
  constructor({
    profileDir,
    downloads,
    electron = {},
    chrome = null,
    onStatus = () => {},
    spawn = childProcess.spawn,
    fetch = globalThis.fetch,
    WebSocketImpl = globalThis.WebSocket,
    findChrome = findSystemChrome,
    freePort = freeLoopbackPort,
    platform = process.platform,
  }) {
    this.profileDir = profileDir;
    this.downloads = downloads;
    this.electron = electron;
    this.chrome = chrome;
    this.onStatus = onStatus;
    this.spawn = spawn;
    this.fetch = fetch;
    this.WebSocketImpl = WebSocketImpl;
    this.findChrome = findChrome;
    this.freePort = freePort;
    this.platform = platform;
    this.cdp = null;
    this.proc = null;
    this.cleanProc = null;
    this.port = null;
    this.trusted = null;
    this.lastUrl = '';
    this.queue = Promise.resolve();
    this.state = { busy: false, task: '', doing: '', result: '', held: false, ask: '' };
  }

  resolveChrome() {
    const found = this.chrome || this.findChrome();
    if (!found || !found.path) throw new Error('电脑上没找到 Google Chrome 或 Microsoft Edge，请先安装 Chrome');
    return found;
  }

  ensureProfileDir() {
    fs.mkdirSync(this.profileDir, { recursive: true, mode: 0o700 });
  }

  hasProfileCookies() {
    return [
      path.join(this.profileDir, 'Default', 'Cookies'),
      path.join(this.profileDir, 'Default', 'Network', 'Cookies'),
    ].some((f) => fs.existsSync(f));
  }

  trust(rule) { this.trusted = rule || null; }
  trustedHere(label, url = this.lastUrl) {
    const t = this.trusted;
    if (!t) return false;
    return t.host.test(hostOf(url)) && (label == null || (t.words.test(String(label)) && !NEVER_TRUSTED.test(String(label))));
  }

  isOpen() { return Boolean(this.cdp && this.cdp.isOpen()); }
  set(patch) { Object.assign(this.state, patch); this.onStatus({ ...this.state }); }
  begin(task) { this.set({ busy: true, task, doing: '正在准备真实 Chrome…', result: '', held: false, ask: '' }); }
  end(result) { this.set({ busy: false, doing: '', held: false, ask: '', result: String(result || '').slice(0, 600) }); }
  async settle(ms = 700) { await new Promise(r => setTimeout(r, ms)); }

  // Launches the user's real Chrome with ZERO debugging or automation flags on our isolated profile.
  // Google Sign-In sees a 100% genuine Chrome browser and never shows "This browser or app may not be secure".
  async launchCleanSignIn(url = 'https://gemini.google.com/app') {
    const found = this.resolveChrome();
    await this.close();
    this.ensureProfileDir();
    const args = buildCleanArgs(this.profileDir, url);
    const proc = this.spawn(found.path, args, { stdio: 'ignore', detached: false });
    this.cleanProc = proc;
    proc.once('exit', () => { if (this.cleanProc === proc) this.cleanProc = null; });
    proc.once('error', () => { if (this.cleanProc === proc) this.cleanProc = null; });
    return { launched: true, browserName: found.name, profileDir: this.profileDir };
  }

  async waitCleanClosed(ms = 5000) {
    const proc = this.cleanProc;
    if (!proc || proc.exitCode !== null) return true;
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      proc.once('exit', () => { clearTimeout(timer); resolve(true); });
    });
  }

  // macOS keeps Chrome running after its last window closes, so once the person says they have signed in we quit the sign-in
  // Chrome ourselves (SIGTERM = Chrome's orderly shutdown, which writes the cookies), SIGKILL only if it hangs.
  async quitClean(ms = 5000) {
    const proc = this.cleanProc;
    if (!proc || proc.exitCode !== null) return true;
    try { proc.kill('SIGTERM'); } catch { /* ignore */ }
    if (await this.waitCleanClosed(ms)) return true;
    try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch { /* ignore */ }
    return this.waitCleanClosed(2000);
  }

  async show({ url = 'about:blank' } = {}) {
    await this.ensureConnected({ url });
  }

  async ensureConnected({ url = 'about:blank' } = {}) {
    if (this.isOpen()) return;
    if (this.cleanProc && this.cleanProc.exitCode === null) {
      throw new Error(this.platform === 'darwin'
        ? '请先退出刚才用于登录的 Chrome（在它的窗口里按 Command+Q），再继续'
        : '请先关闭刚才用于登录的 Chrome 窗口，再继续');
    }
    const found = this.resolveChrome();
    this.ensureProfileDir();
    const port = await this.freePort();
    const args = buildCdpArgs(this.profileDir, port, url);
    const proc = this.spawn(found.path, args, { stdio: 'ignore', detached: false });
    this.proc = proc;
    this.port = port;
    let exited = false;
    proc.once('exit', () => {
      exited = true;
      if (this.proc === proc) {
        this.proc = null;
        this.port = null;
        this.cdp?.close();
        this.cdp = null;
      }
    });
    proc.once('error', () => { exited = true; });

    const deadline = Date.now() + CDP_READY_MS;
    let targetWs = null;
    while (Date.now() < deadline && !exited) {
      try {
        const res = await this.fetch(`http://127.0.0.1:${port}/json/list`);
        if (res.ok) {
          const list = await res.json();
          const page = (Array.isArray(list) ? list : []).find(t => t && t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) { targetWs = page.webSocketDebuggerUrl; break; }
        }
      } catch { /* Chrome still starting */ }
      await this.settle(250);
    }
    if (!targetWs) {
      await this.close();
      throw new Error('没能连上真实 Chrome（如果刚开着同一个独立资料夹的 Chrome，请先关掉它再试）');
    }
    const client = new CdpClient(this.WebSocketImpl);
    await client.connect(targetWs);
    this.cdp = client;
    await client.send('Page.enable');
    await client.send('Runtime.enable');
    if (this.downloads) {
      fs.mkdirSync(this.downloads, { recursive: true });
      await client.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: this.downloads }).catch(() => {});
    }
  }

  async close() {
    const cdp = this.cdp;
    this.cdp = null;
    if (cdp) {
      await cdp.send('Browser.close', {}, 2000).catch(() => {});
      cdp.close();
    }
    const proc = this.proc;
    this.proc = null;
    this.port = null;
    if (proc && proc.exitCode === null) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch { /* ignore */ }
          resolve();
        }, 2500);
        proc.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
  }

  async run(fn, arg) {
    if (!this.isOpen()) throw new Error('Chrome 窗口已关闭');
    const res = await this.cdp.send('Runtime.evaluate', {
      expression: call(fn, arg),
      returnByValue: true,
      awaitPromise: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || '页面脚本执行失败');
    }
    return res?.result?.value;
  }

  async currentUrl() {
    try {
      const url = await this.run(() => location.href);
      if (typeof url === 'string') this.lastUrl = url;
      return this.lastUrl;
    } catch {
      return this.lastUrl;
    }
  }

  async load(url) {
    await this.ensureConnected();
    const loaded = new Promise((resolve) => {
      const done = () => { clearTimeout(timer); off(); resolve(); };
      const off = this.cdp.on('Page.loadEventFired', done);
      const timer = setTimeout(done, LOAD_MS);
    });
    await this.cdp.send('Page.navigate', { url });
    await loaded;
    this.lastUrl = await this.currentUrl();
  }

  async confirm(what) {
    const { dialog } = this.electron;
    if (!dialog) return false;
    const host = hostOf(await this.currentUrl());
    const answer = await dialog.showMessageBox({
      type: 'warning', buttons: ['让它做', '不行'], defaultId: 1, cancelId: 1, noLink: true,
      message: 'AI 想在 ' + (host || '这个网页') + ' 上' + what,
      detail: '这一步做了可能收不回（比如付款、发出、删除、提交）。只有你点「让它做」它才会做。',
    });
    return answer.response === 0;
  }

  act(tool, args = {}) {
    const next = this.queue.then(() => this.actNow(tool, args || {}));
    this.queue = next.catch(() => {});
    return next;
  }

  async actNow(tool, args) {
    await this.ensureConnected();
    const n = Number(args.n);
    const say = doing => this.set({ doing });
    switch (tool) {
      case 'open': {
        const url = webAddress(args.url);
        if (!url) return { error: '只能打开 http 或 https 网址' };
        say('打开 ' + (hostOf(url) || url));
        await this.load(url);
        await this.settle();
        return this.readNow();
      }
      case 'read': say('读页面'); return this.readNow();
      case 'click': {
        const found = await this.run(pageFind, n);
        if (found.error) return found;
        const url = await this.currentUrl();
        const risk = riskOf(found);
        say('点「' + (found.label || '第 ' + n + ' 个') + '」');
        if (risk && !this.trustedHere(found.label, url) && !(await this.confirm(risk))) {
          return { refused: true, note: '用户没有同意' + risk + '。不要再试这一步，换别的办法或在汇报里说明。' };
        }
        if (found.w > 0 && found.h > 0) {
          await this.settle(150);
          await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: found.x, y: found.y, button: 'left', clickCount: 1 });
          await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: found.x, y: found.y, button: 'left', clickCount: 1 });
        } else {
          await this.run(pageClick, n);
        }
        await this.settle(1200);
        return this.readNow();
      }
      case 'fill': {
        const found = await this.run(pageFind, n);
        if (found.error) return found;
        if (found.secret) return { error: '密码和选文件 AI 不碰。请用 ask_user 请用户自己在 Chrome 里填好，再接着做。' };
        const value = String(args.text == null ? '' : args.text).slice(0, 5000);
        say('在「' + (found.label || '第 ' + n + ' 个') + '」里填字');
        if (found.select) { const r = await this.run(pageChoose, { n, value }); return r === 'ok' ? this.readNow() : { error: r }; }
        if (!found.editable) return { error: '第 ' + n + ' 个不是输入框' };
        await this.run(pageFocus, n);
        await this.settle(50);
        if (value) await this.cdp.send('Input.insertText', { text: value });
        else await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await this.settle(200);
        if (value) await this.run(pageVerifyOrSetFill, { n, value });
        await this.settle(100);
        return { ok: true, note: '已填好。要提交的话点提交按钮，或者 press_key Enter。' };
      }
      case 'press_key': {
        const keyName = Object.keys(KEY_DEFS).find(k => k.toLowerCase() === String(args.key || '').toLowerCase());
        if (!keyName) return { error: '只能按 Enter、Tab、Escape、PageDown、PageUp、ArrowDown、ArrowUp' };
        say('按 ' + keyName);
        if (keyName === 'Enter') {
          const url = await this.currentUrl();
          const risk = enterRisk(await this.run(pageFocused));
          if (risk && !this.trustedHere(null, url) && !(await this.confirm(risk))) {
            return { refused: true, note: '用户没有同意' + risk + '。' };
          }
        }
        const def = KEY_DEFS[keyName];
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...def });
        if (def.text) await this.cdp.send('Input.dispatchKeyEvent', { type: 'char', text: def.text });
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...def });
        await this.settle(1200);
        return this.readNow();
      }
      case 'scroll': {
        say(args.direction === 'up' ? '往上翻' : '往下翻');
        await this.run(function (up) { window.scrollBy(0, (up ? -0.8 : 0.8) * innerHeight); return true; }, args.direction === 'up');
        await this.settle(500);
        return this.readNow();
      }
      case 'back': {
        say('后退');
        const hist = await this.cdp.send('Page.getNavigationHistory');
        if (hist && hist.currentIndex > 0 && hist.entries?.[hist.currentIndex - 1]) {
          await this.cdp.send('Page.navigateToHistoryEntry', { entryId: hist.entries[hist.currentIndex - 1].id });
        }
        await this.settle(1200);
        return this.readNow();
      }
      case 'screenshot': {
        say('看一眼页面');
        const shot = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
        return { image: shot?.data || '', url: await this.currentUrl() };
      }
      case 'ask_user': {
        const question = String(args.question || '请在 Chrome 里操作好后点「继续」').slice(0, 300);
        const url = await this.currentUrl();
        const needsGoogleLogin = GOOGLE_LOGIN_RE.test(url) || LOGIN_ASK_RE.test(question);
        say('等你：' + question);
        return this.promptUser(question, { needsGoogleLogin, returnUrl: GOOGLE_LOGIN_RE.test(url) ? 'https://gemini.google.com/app' : url });
      }
      default: return { error: '没有这个动作：' + tool };
    }
  }

  async promptUser(question, { needsGoogleLogin = false, returnUrl = 'https://gemini.google.com/app' } = {}) {
    const { dialog } = this.electron;
    if (!dialog) throw new Error('无法弹出用户确认窗口');
    if (needsGoogleLogin) {
      const pick = await dialog.showMessageBox({
        type: 'info',
        buttons: ['用纯净 Chrome 登录（推荐）', '已在窗口操作好了', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
        message: '需要登录 Google 账号',
        detail: question + '\n\n为避免 Google 提示“此浏览器或应用可能不安全”，推荐点「用纯净 Chrome 登录」：会用独立资料夹（不碰你日常 Chrome）打开纯净版真实 Chrome 登录一次并记住。',
      });
      if (pick.response === 2) throw new Error('用户取消了登录');
      if (pick.response === 0) {
        await this.launchCleanSignIn(returnUrl);
        while (true) {
          const done = await dialog.showMessageBox({
            type: 'info',
            buttons: ['登录好了，继续', '取消'],
            defaultId: 0,
            cancelId: 1,
            noLink: true,
            message: '请在打开的 Chrome 中完成 Google 登录',
            detail: '登录成功并看到页面后，请先关闭那个 Chrome 窗口，再点「登录好了，继续」。',
          });
          if (done.response !== 0) throw new Error('用户取消了登录');
          let closed = await this.waitCleanClosed(4000);
          if (!closed && this.platform !== 'win32') closed = await this.quitClean();
          if (closed) break;
        }
        await this.ensureConnected({ url: returnUrl });
        await this.settle(1200);
        return { reply: '用户已在纯净 Chrome 完成登录', page: await this.readNow() };
      }
    } else {
      const done = await dialog.showMessageBox({
        type: 'info',
        buttons: ['好了，继续', '取消'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        message: 'AI 需要你在 Chrome 中操作一步',
        detail: question,
      });
      if (done.response !== 0) throw new Error('用户取消了操作');
    }
    await this.settle(500);
    return { reply: '好了', page: await this.readNow() };
  }

  async report(limit = 200000) {
    if (!this.isOpen()) throw new Error('Chrome 窗口已关掉');
    return this.run(pageReport, limit);
  }

  async readNow() {
    const page = await this.run(pageRead, { text: TEXT_LIMIT, controls: CONTROLS_LIMIT }).catch(() => null);
    const url = page?.url || await this.currentUrl();
    if (!page) return { url, error: '页面还没加载好，稍等再读一次' };
    this.lastUrl = page.url || this.lastUrl;
    if (GOOGLE_LOGIN_RE.test(this.lastUrl)) {
      return { ...page, googleLogin: true, hint: '当前在 Google 登录页，请立刻用 browser_ask_user 引导用户点「用纯净 Chrome 登录（推荐）」完成登录，不要尝试自动填密码。' };
    }
    return page;
  }
}

module.exports = {
  ChromePane,
  CdpClient,
  findSystemChrome,
  chromeCandidates,
  buildCleanArgs,
  buildCdpArgs,
  freeLoopbackPort,
  GOOGLE_LOGIN_RE,
};
