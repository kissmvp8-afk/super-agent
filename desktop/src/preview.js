'use strict';
const { writeStateJson } = require('./state-json');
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
const { inWindow } = require('./browser-trials');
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
const previewOrigins = new WeakMap();
function allowsNavigation(contents, url) {
  try { return new URL(url).origin === previewOrigins.get(contents); } catch { return false; }
}
const SETTLE_MS = 600;
const SHOT_TIMEOUT_MS = 5000;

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
      resolve({ url: 'http://127.0.0.1:' + port, port, close: () => new Promise(r => { server.close(() => r()); server.closeAllConnections(); }) });   // a connection its window left open would hold it for good
    });
  });
}

// Capture screenshots and runtime health using Electron's offscreen BrowserWindow (isolated partition, external hosts blocked).
// A hidden window on a busy computer may never answer: without a limit, whoever waits for the picture waits for good.
async function pictureOf(win, limit = SHOT_TIMEOUT_MS) {
  let timer;
  try {
    return await Promise.race([win.webContents.capturePage(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('截图超时')), limit); })]);
  } finally { clearTimeout(timer); }
}
async function captureWithElectron(folder, entry, { BrowserWindow, session }, exercise = null) {
  const srv = await startStaticServer(folder);
  const partition = 'sa-preview-' + crypto.randomBytes(6).toString('hex');
  const ses = session.fromPartition(partition, { cache: false });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.webRequest.onBeforeRequest((details, callback) => {
    try {
      const u = new URL(details.url);
      const allowed = (u.protocol === 'http:' && u.hostname === '127.0.0.1' && Number(u.port) === srv.port) || u.protocol === 'data:' || u.protocol === 'blob:';
      callback({ cancel: !allowed });
    } catch {
      callback({ cancel: true });
    }
  });
  const win = new BrowserWindow({
    show: false, width: DESKTOP_SIZE.width, height: DESKTOP_SIZE.height, backgroundColor: '#ffffff',
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false },
  });
  previewOrigins.set(win.webContents, srv.url);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ses.on('will-download', event => event.preventDefault());
  win.webContents.on('will-navigate', (event, url) => {
    if (!allowsNavigation(win.webContents, event.url || url)) event.preventDefault();
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 3 && message && errors.length < 10) errors.push(String(message).slice(0, 260));
  });
  win.webContents.on('render-process-gone', () => errors.push('页面渲染进程意外崩溃'));
  try {
    const target = srv.url + '/' + entry.split('/').map(encodeURIComponent).join('/');
    await Promise.race([
      win.loadURL(target),
      new Promise((_, reject) => setTimeout(() => reject(new Error('页面加载超时')), LOAD_TIMEOUT_MS)),
    ]);
    if (exercise) {
      await exercise(win, ses, target);
      await ses.clearStorageData();
      await win.loadURL(target);
    }
    await new Promise(r => setTimeout(r, SETTLE_MS));
    const probe = await win.webContents.executeJavaScript(`(() => {
      const body = document.body;
      if (!body) return { blank: true, title: '' };
      const text = (body.innerText || '').trim();
      const visual = body.querySelectorAll('canvas, svg, img, video, input, button, table').length;
      return { blank: text.length === 0 && visual === 0, title: String(document.title || '').slice(0, 120) };
    })()`).catch(() => ({ blank: false, title: '' }));
    const measure = () => win.webContents.executeJavaScriptInIsolatedWorld(999, [
      { code: '(' + require('./preview-points').measure.toString() + ')()' },
    ]).catch(() => []);
    const desktopPoints = await measure();
    const desktopPng = (await pictureOf(win)).toPNG();
    win.setContentSize(MOBILE_SIZE.width, MOBILE_SIZE.height);
    await new Promise(r => setTimeout(r, 300));
    const mobilePoints = await measure();
    const mobilePng = (await pictureOf(win)).toPNG();
    return { captured: true, entry, title: probe.title, blank: Boolean(probe.blank), errors, desktopPng, mobilePng, points: { desktop: desktopPoints, mobile: mobilePoints } };
  } catch (error) {
    return { captured: true, entry, title: '', blank: false, errors: errors.length ? errors : [String(error.message || error).slice(0, 200)], desktopPng: null, mobilePng: null };
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await ses.clearStorageData().catch(() => {});
    await srv.close();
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
    writeStateJson(this.metaFile(request), data, 2);
  }

  // Capture web preview for a module (or candidate tag) and save PNGs + report on disk.
  async capture(request, moduleIdx, folder, files = [], { tag = 'main', commit = '', trials = [], simulateExternal = false } = {}) {
    const entry = detectHtmlEntry(folder, files);
    if (!entry) return { captured: false };
    let res = null;
    let results = [];
    if (typeof this.captureImpl === 'function') {
      res = await this.captureImpl(folder, entry, trials);
    } else if (this.electron && this.electron.BrowserWindow && this.electron.session) {
      res = await captureWithElectron(folder, entry, this.electron, trials.length ? async (win, ses, target) => {
        results = await inWindow(trials, win, ses, target, { simulateExternal });
      } : null);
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
      captured: true, entry: res.entry || entry, title: res.title || '', blank: Boolean(res.blank),
      errors: Array.isArray(res.errors) ? res.errors.slice(0, 10) : [],
      ...(res.points ? { points: res.points } : {}),
      desktopFile, mobileFile, commit: String(commit || '').slice(0, 12), at: stamp,
    };
    if (res.trials?.length) record.trials = res.trials;
    else if (results.length) record.trials = results;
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
        ...(rec.trials?.length ? { trials: rec.trials } : {}),
        at: rec.at, commit: rec.commit || '',
        ...(rec.points ? { points: rec.points } : {}),
        desktop: toData(rec.desktopFile), mobile: toData(rec.mobileFile),
      };
    }
    return out;
  }

  // One picture of a module ('mobile' or 'desktop') as a data URI, or null (the phone fetches them one at a time, phone.js).
  image(request, key, which) {
    const rec = this.readAll(request)[String(key)];
    const name = rec && rec.captured ? (which === 'mobile' ? rec.mobileFile : which === 'desktop' ? rec.desktopFile : null) : null;
    if (!name || !/^[a-zA-Z0-9._-]+\.png$/.test(name)) return null;
    try {
      const buf = fs.readFileSync(path.join(this.dirFor(request), name));
      return buf.length > 4 * 1024 * 1024 ? null : 'data:image/png;base64,' + buf.toString('base64');
    } catch { return null; }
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

module.exports = { ArtifactStore, detectHtmlEntry, startStaticServer, captureWithElectron, pictureOf, allowsNavigation };
