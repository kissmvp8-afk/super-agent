'use strict';
// 沙盒离屏截图体检与制品管理 (2026-11-25): inspired by Google Antigravity's Verifiable Artifacts and Cursor's browser self-check.
//   * Serves a static web project strictly on 127.0.0.1 (ephemeral port, read-only, no symlinks, no traversal);
//   * Loads it in an offscreen sandboxed Electron BrowserWindow whose session blocks all external network hosts;
//   * Captures desktop (1280x800) and mobile (390x844) PNG screenshots + JS console/page errors + blank-page check;
//   * Stores artifacts under <userData>/artifacts/<workKey>/ (never inside the user's project folder) and can copy read-only
//     screenshots into `.super-agent-preview/` inside a review snapshot so vision-capable reviewers see the real UI.

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const launch = require('./launch');
const { safeRelative, key: workKey } = require('./workspace');

const MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
});

const DESKTOP_SIZE = Object.freeze({ width: 1280, height: 800 });
const MOBILE_SIZE = Object.freeze({ width: 390, height: 844 });
const LOAD_TIMEOUT_MS = 12000;
const SETTLE_MS = 600;

// Find a static HTML entry page if the folder has one (even when package.json is present, an index.html without a build step can still be checked).
function detectHtmlEntry(folder, files = []) {
  const plan = launch.detect(folder, files);
  if (plan.kind === 'page' && plan.file) return plan.file;
  const pages = [...new Set([...(files || []).filter(f => /\.html?$/i.test(f)), 'index.html'])]
    .filter(f => {
      const parts = safeRelative(f);
      if (!parts) return false;
      try { return fs.lstatSync(path.join(folder, ...parts)).isFile(); } catch { return false; }
    })
    .sort((a, b) => a.split('/').length - b.split('/').length || (/index\.html?$/i.test(b) - /index\.html?$/i.test(a)));
  // Only capture static HTML directly when there is no bundler dev server that rewrites index.html (e.g. Vite module entry src/main.tsx)
  if (!pages.length) return null;
  if (plan.kind === 'node') {
    try {
      const html = fs.readFileSync(path.join(folder, ...pages[0].split('/')), 'utf8');
      if (/src=["']\/?src\/.+\.(?:tsx?|jsx)["']/i.test(html)) return null;
    } catch { return null; }
  }
  return pages[0];
}

// Start a temporary loopback-only static file server for `folder`. Strictly refuses symlinks and path traversal.
function startStaticServer(folder) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
      let pathname;
      try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch { res.writeHead(400); res.end(); return; }
      const rel = pathname.replace(/^\/+/, '') || 'index.html';
      const parts = safeRelative(rel);
      if (!parts) { res.writeHead(403); res.end(); return; }
      let cur = folder;
      for (const part of parts) {
        cur = path.join(cur, part);
        try {
          if (fs.lstatSync(cur).isSymbolicLink()) { res.writeHead(403); res.end(); return; }
        } catch { res.writeHead(404); res.end(); return; }
      }
      let stat;
      try { stat = fs.lstatSync(cur); } catch { res.writeHead(404); res.end(); return; }
      if (stat.isDirectory()) {
        cur = path.join(cur, 'index.html');
        try { stat = fs.lstatSync(cur); } catch { res.writeHead(404); res.end(); return; }
      }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 20 * 1024 * 1024) { res.writeHead(404); res.end(); return; }
      const ext = path.extname(cur).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(cur).on('error', () => res.end()).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: 'http://127.0.0.1:' + port, port, close: () => new Promise(r => server.close(() => r())) });
    });
  });
}

// Capture screenshots and runtime health for any loopback URL using Electron's offscreen BrowserWindow (external hosts blocked).
async function captureUrlWithElectron(targetUrl, allowedPort, entry, { BrowserWindow, session }) {
  const partition = 'sa-preview-' + crypto.randomBytes(6).toString('hex');
  const ses = session.fromPartition(partition, { cache: false });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.webRequest.onBeforeRequest((details, callback) => {
    try {
      const u = new URL(details.url);
      const isLoopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
      const allowed = (u.protocol === 'http:' && isLoopback && Number(u.port || 80) === Number(allowedPort)) || u.protocol === 'data:' || u.protocol === 'blob:';
      callback({ cancel: !allowed });
    } catch {
      callback({ cancel: true });
    }
  });
  const errors = [];
  ses.webRequest.onCompleted(details => {
    if (details.statusCode >= 500 && errors.length < 10) {
      errors.push('接口或页面返回 HTTP ' + details.statusCode + '（' + String(details.url || '').slice(0, 120) + '）');
    }
  });
  const win = new BrowserWindow({
    show: false, width: DESKTOP_SIZE.width, height: DESKTOP_SIZE.height, backgroundColor: '#ffffff',
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false },
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3 && message && errors.length < 10) errors.push(String(message).slice(0, 260));
  });
  win.webContents.on('render-process-gone', () => errors.push('页面渲染进程意外崩溃'));
  try {
    await Promise.race([
      win.loadURL(targetUrl),
      new Promise((_, reject) => setTimeout(() => reject(new Error('页面加载超时')), LOAD_TIMEOUT_MS)),
    ]);
    await new Promise(r => setTimeout(r, SETTLE_MS));
    const probe = await win.webContents.executeJavaScript(`(() => {
      const body = document.body;
      if (!body) return { blank: true, title: '' };
      const text = (body.innerText || '').trim();
      const visual = body.querySelectorAll('canvas, svg, img, video, input, button, table').length;
      return { blank: text.length === 0 && visual === 0, title: String(document.title || '').slice(0, 120) };
    })()`).catch(() => ({ blank: false, title: '' }));
    const desktopPng = (await win.webContents.capturePage()).toPNG();
    win.setContentSize(MOBILE_SIZE.width, MOBILE_SIZE.height);
    await new Promise(r => setTimeout(r, 300));
    const mobilePng = (await win.webContents.capturePage()).toPNG();
    return { captured: true, entry, title: probe.title, blank: Boolean(probe.blank), errors, desktopPng, mobilePng };
  } catch (error) {
    return { captured: true, entry, title: '', blank: false, errors: errors.length ? errors : [String(error.message || error).slice(0, 200)], desktopPng: null, mobilePng: null };
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await ses.clearStorageData().catch(() => {});
  }
}

async function captureWithElectron(folder, entry, electron) {
  const srv = await startStaticServer(folder);
  try {
    const target = srv.url + '/' + entry.split('/').map(encodeURIComponent).join('/');
    return await captureUrlWithElectron(target, srv.port, entry, electron);
  } finally {
    await srv.close();
  }
}

function waitForHttp(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise(resolve => {
    const attempt = () => {
      const req = http.get(url, res => { res.resume(); resolve(true); });
      req.setTimeout(1000, () => { req.destroy(); retry(); });
      req.on('error', () => retry());
    };
    const retry = () => {
      if (Date.now() >= deadline) resolve(false);
      else setTimeout(attempt, 250);
    };
    attempt();
  });
}

// Briefly start a whitelisted launch.json recipe server for smoke verification, then tear it down cleanly.
async function captureRecipeWithElectron(folder, plan, electron, { spawnImpl = require('node:child_process').spawn, platform = process.platform } = {}) {
  if (!plan || !plan.recipe || !plan.recipe.port) return { captured: false };
  const port = plan.recipe.port;
  const healthPath = plan.recipe.healthPath || '/';
  const targetUrl = `http://127.0.0.1:${port}${healthPath}`;
  let cmd, args;
  if (plan.kind === 'node') {
    cmd = platform === 'win32' ? 'npm.cmd' : 'npm';
    args = ['run', plan.script];
  } else if (plan.kind === 'python') {
    cmd = platform === 'win32' ? 'python' : 'python3';
    args = plan.streamlit ? ['-m', 'streamlit', 'run', plan.file, '--server.port', String(port), '--server.headless', 'true'] : [plan.file];
  } else {
    return { captured: false };
  }
  const child = spawnImpl(cmd, args, {
    cwd: folder,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', BROWSER: 'none', CI: '1' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: platform !== 'win32',
  });
  let stderr = '';
  child.stderr.on('data', d => { stderr = (stderr + String(d)).slice(-1000); });
  const stopChild = () => {
    try {
      if (platform !== 'win32') process.kill(-child.pid, 'SIGTERM');
      else child.kill();
    } catch { try { child.kill(); } catch { /* gone */ } }
  };
  try {
    const ready = await waitForHttp(targetUrl, 8000);
    if (!ready) {
      return {
        captured: true,
        entry: plan.recipe.source + ' (' + plan.recipe.name + ')',
        title: '',
        blank: false,
        errors: ['按项目启动配方启动服务超时（端口 ' + port + ' 未就绪）' + (stderr ? '：' + stderr.split('\n').pop() : '')],
        desktopPng: null,
        mobilePng: null,
      };
    }
    return await captureUrlWithElectron(targetUrl, port, plan.recipe.source + ' (' + plan.recipe.name + ')', electron);
  } finally {
    stopChild();
  }
}

class ArtifactStore {
  constructor(root, { captureImpl = null, electron = null } = {}) {
    this.root = root;
    this.captureImpl = captureImpl;
    this.electron = electron;
  }

  dirFor(request) { return path.join(this.root, workKey(request)); }
  metaFile(request) { return path.join(this.dirFor(request), 'artifacts.json'); }

  readAll(request) {
    try { return JSON.parse(fs.readFileSync(this.metaFile(request), 'utf8')) || {}; } catch { return {}; }
  }

  writeAll(request, data) {
    const dir = this.dirFor(request);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = this.metaFile(request) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.metaFile(request));
  }

  // Capture web preview for a module (or candidate tag) and save PNGs + report on disk.
  async capture(request, moduleIdx, folder, files = [], { tag = 'main', commit = '' } = {}) {
    const plan = launch.detect(folder, files);
    const entry = detectHtmlEntry(folder, files);
    const hasRecipeServer = Boolean(plan && plan.recipe && plan.recipe.port && (plan.kind === 'node' || plan.kind === 'python'));
    if (!entry && !hasRecipeServer) return { captured: false };
    let res = null;
    if (typeof this.captureImpl === 'function') {
      res = await this.captureImpl(folder, entry || (plan.recipe && plan.recipe.source) || 'index.html', plan);
    } else if (this.electron && this.electron.BrowserWindow && this.electron.session) {
      res = hasRecipeServer
        ? await captureRecipeWithElectron(folder, plan, this.electron)
        : await captureWithElectron(folder, entry, this.electron);
    } else {
      return { captured: false };
    }
    if (!res || !res.captured) return { captured: false };
    const dir = this.dirFor(request);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keyName = String(moduleIdx) + (tag === 'main' ? '' : '-' + String(tag).replace(/[^a-z0-9_-]/gi, ''));
    const stamp = Date.now();
    let desktopFile = null;
    let mobileFile = null;
    if (res.desktopPng && Buffer.isBuffer(res.desktopPng)) {
      desktopFile = 'm' + keyName + '-desktop.png';
      fs.writeFileSync(path.join(dir, desktopFile), res.desktopPng, { mode: 0o600 });
    }
    if (res.mobilePng && Buffer.isBuffer(res.mobilePng)) {
      mobileFile = 'm' + keyName + '-mobile.png';
      fs.writeFileSync(path.join(dir, mobileFile), res.mobilePng, { mode: 0o600 });
    }
    const record = {
      captured: true, entry: res.entry || entry || (plan.recipe && plan.recipe.source) || '', title: res.title || '', blank: Boolean(res.blank),
      errors: Array.isArray(res.errors) ? res.errors.slice(0, 10) : [],
      desktopFile, mobileFile, commit: String(commit || '').slice(0, 12), at: stamp,
    };
    const all = this.readAll(request);
    all[keyName] = record;
    this.writeAll(request, all);
    return { ...record, desktopPath: desktopFile ? path.join(dir, desktopFile) : null, mobilePath: mobileFile ? path.join(dir, mobileFile) : null };
  }

  // View for renderer: embeds safe data:image/png;base64 URIs (compatible with strict CSP img-src 'self' data:).
  viewFor(request) {
    const all = this.readAll(request);
    const dir = this.dirFor(request);
    const out = {};
    const toData = name => {
      if (!name || !/^[a-zA-Z0-9._-]+\.png$/.test(name)) return null;
      const full = path.join(dir, name);
      try {
        const buf = fs.readFileSync(full);
        if (buf.length > 4 * 1024 * 1024) return null;
        return 'data:image/png;base64,' + buf.toString('base64');
      } catch { return null; }
    };
    for (const [k, rec] of Object.entries(all)) {
      if (!rec || !rec.captured) continue;
      out[k] = {
        entry: rec.entry, title: rec.title || '', blank: Boolean(rec.blank), errors: rec.errors || [],
        at: rec.at, commit: rec.commit || '',
        desktop: toData(rec.desktopFile), mobile: toData(rec.mobileFile),
      };
    }
    return out;
  }

  // Copy a module's latest screenshots into `.super-agent-preview/` inside a review snapshot so vision AIs can inspect the UI.
  placeForReview(request, moduleIdx, targetFolder) {
    const rec = this.readAll(request)[String(moduleIdx)];
    if (!rec || !rec.captured) return [];
    const dir = this.dirFor(request);
    const dest = path.join(targetFolder, '.super-agent-preview');
    const placed = [];
    for (const [label, file] of [['desktop.png', rec.desktopFile], ['mobile.png', rec.mobileFile]]) {
      if (!file) continue;
      const src = path.join(dir, file);
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      fs.copyFileSync(src, path.join(dest, label));
      placed.push('.super-agent-preview/' + label);
    }
    return placed;
  }
}

module.exports = { ArtifactStore, detectHtmlEntry, startStaticServer, captureWithElectron, captureUrlWithElectron, captureRecipeWithElectron };
