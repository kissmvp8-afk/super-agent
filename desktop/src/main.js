'use strict';
// Super Agent desktop app, main process (docs/desktop.md). The window is a sandboxed page with no Node access; it can only call the
// handful of actions below, each checked here. Nothing in this app claims a task, writes a control document or sends a message to any
// service. Sign-ins stay with each vendor's program; API keys stay in the system keychain (secrets.js) and only ever go into the
// environment of the one program that needs them. No key is ever returned to the page.

const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const providers = require('./providers');
const { Backend, findPython, repositoryRoot } = require('./backend');
const { Secrets, SecretError } = require('./secrets');
const { Settings } = require('./settings');
const { Terminals } = require('./terminals');

if (process.env.SUPER_AGENT_USER_DATA) app.setPath('userData', process.env.SUPER_AGENT_USER_DATA);   // tests and portable use

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
let window = null;
let backend = null;
let settings = null;
let secrets = null;
let terminals = null;
const terminalOf = new Map();   // provider id -> terminal id (one terminal per provider)

function fromOurPage(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && frame.url === PAGE_URL && event.sender === (window && window.webContents);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromOurPage(event)) throw new Error('refused');
    try {
      return await fn(...args);
    } catch (error) {
      if (error instanceof SecretError) throw new Error(error.message);
      throw error;
    }
  });
}

function projectInfo() {
  const folder = settings.project;
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return null;
  return { folder, name: path.basename(folder) || folder };
}

function ready(id) {
  const p = providers.provider(id);
  return p.method === 'apikey' ? secrets.has(id) : settings.connected(id);
}

function appState() {
  const available = settings.available;
  return {
    project: projectInfo(),
    providers: providers.PROVIDERS.map(p => ({
      id: p.id, name: p.name, vendor: p.vendor, account: p.account, method: p.method, vision: p.vision, note: p.note || null,
      chosen: available.includes(p.id), ready: ready(p.id),
    })),
    roles: providers.ROLES.map(r => ({ id: r.id, name: r.name, provider: settings.roles[r.id] })),
    recommendation: providers.recommend(available),
    keychain: secrets.available(),
  };
}

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function registerActions() {
  handle('app:state', async () => appState());

  handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择项目文件夹', buttonLabel: '用这个文件夹', properties: ['openDirectory', 'createDirectory'],
    });
    if (!result.canceled && result.filePaths.length) settings.setProject(result.filePaths[0]);
    return projectInfo();
  });

  handle('providers:choose', async ids => {
    if (!Array.isArray(ids) || ids.length > providers.PROVIDERS.length || ids.some(id => typeof id !== 'string')) throw new Error('refused');
    ids.forEach(id => providers.provider(id));
    settings.setAvailable(ids);
    const recommended = providers.recommend(settings.available);   // a job with nobody yet gets the recommendation; a choice stays
    for (const r of providers.ROLES) {
      if (!settings.roles[r.id] && recommended[r.id] && recommended[r.id].provider) settings.setRole(r.id, recommended[r.id].provider);
    }
    return appState();
  });

  handle('providers:detect', async () => {
    const chosen = settings.available;
    const [found, npm] = await Promise.all([Promise.all(chosen.map(id => providers.detect(id))), providers.detectNpm()]);
    return { npm, providers: found };
  });

  handle('provider:connected', async (id, yes) => {
    if (providers.provider(id).method !== 'login') throw new Error('refused');
    settings.setConnected(id, yes === true);
    return appState();
  });

  handle('key:save', async (id, key) => {
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    secrets.set(id, key);
    return appState();
  });

  handle('key:remove', async id => {
    if (providers.provider(id).method !== 'apikey') throw new Error('refused');
    secrets.remove(id);
    return appState();
  });

  handle('role:set', async (roleId, providerId) => {
    providers.role(roleId);
    if (providerId !== null) providers.provider(providerId);
    settings.setRole(roleId, providerId);
    return appState();
  });

  handle('terminal:open', async (id, kind, cols, rows) => {
    const p = providers.provider(id);
    if (kind !== 'connect' && kind !== 'install') throw new Error('refused');
    if (!settings.available.includes(id)) throw new Error('refused');
    const secret = kind === 'connect' && p.method === 'apikey' ? secrets.get(id) : null;
    if (kind === 'connect' && p.method === 'apikey' && !secret) throw new Error('请先保存这个服务的 Key');
    const existing = terminalOf.get(id);
    if (existing !== undefined) terminals.close(existing);
    const { file, args, env } = providers.launch(id, kind, { secret });
    const project = projectInfo();
    const terminal = terminals.open({ file, args, cols, rows, cwd: project ? project.folder : app.getPath('home'), env });
    terminalOf.set(id, terminal);
    return terminal;
  });

  handle('terminal:input', async (terminal, data) => terminals.input(terminal, data));
  handle('terminal:resize', async (terminal, cols, rows) => terminals.resize(terminal, cols, rows));
  handle('terminal:close', async terminal => {
    for (const [id, t] of terminalOf) if (t === terminal) terminalOf.delete(id);
    return terminals.close(terminal);
  });

  handle('requests:list', async () => {
    const project = projectInfo();
    if (!project) return [];
    return requireBackend().request('request.list', { folder: project.folder });
  });

  handle('requests:submit', async text => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    if (typeof text !== 'string') throw new Error('请先写下你想做什么');
    return requireBackend().request('request.submit', { folder: project.folder, text });
  });

  handle('status:get', async () => requireBackend().request('status'));
}

function requireBackend() {
  if (!backend) throw new Error('没有找到 Python 3.10 或更新版本，请先安装 Python');
  return backend;
}

function harden() {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
  });
}

function createWindow() {
  window = new BrowserWindow({
    width: 1120, height: 760, minWidth: 820, minHeight: 560, title: 'Super Agent', show: false, backgroundColor: '#f7f7f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, spellcheck: false,
    },
  });
  window.once('ready-to-show', () => window.show());
  window.loadFile(PAGE);
}

app.whenReady().then(() => {
  harden();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'editMenu', label: '编辑' },
  ]));
  settings = new Settings(path.join(app.getPath('userData'), 'settings.json'));
  secrets = new Secrets(path.join(app.getPath('userData'), 'keys.json'), safeStorage);
  const python = findPython();
  backend = python ? new Backend({ python, repository: repositoryRoot(), dataDir: path.join(app.getPath('userData'), 'data') }) : null;
  const pty = require('node-pty');
  terminals = new Terminals(pty, {
    onData: (id, data) => send('terminal:data', { id, data }),
    onExit: (id, code) => {
      for (const [p, t] of terminalOf) if (t === id) terminalOf.delete(p);
      send('terminal:exit', { id, code });
    },
  });
  registerActions();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  if (terminals) terminals.closeAll();
  if (backend) backend.stop();
});
