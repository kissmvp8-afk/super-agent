'use strict';
// Super Agent desktop app, main process (docs/desktop.md). The window is a sandboxed page with no Node access; it can only call the
// handful of actions below, each checked here. Nothing in this app claims a task, writes a control document, sends a message to any
// service, or reads an assistant's credentials.

const { app, BrowserWindow, Menu, dialog, ipcMain, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const assistants = require('./assistants');
const { Backend, findPython, repositoryRoot } = require('./backend');
const { Settings } = require('./settings');
const { Terminals } = require('./terminals');

if (process.env.SUPER_AGENT_USER_DATA) app.setPath('userData', process.env.SUPER_AGENT_USER_DATA);   // tests and portable use

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
let window = null;
let backend = null;
let settings = null;
let terminals = null;
const terminalOf = new Map();   // assistant id -> terminal id (one terminal per assistant)

function fromOurPage(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && frame.url === PAGE_URL && event.sender === (window && window.webContents);
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromOurPage(event)) throw new Error('refused');
    return fn(...args);
  });
}

function projectInfo() {
  const folder = settings.project;
  if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return null;
  return { folder, name: path.basename(folder) || folder };
}

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function registerActions() {
  handle('app:state', async () => ({
    project: projectInfo(),
    assistants: assistants.ASSISTANTS.map(a => ({ id: a.id, name: a.name, role: a.role, connected: settings.connected(a.id) })),
    backendReady: backend !== null,
  }));

  handle('project:choose', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择项目文件夹', buttonLabel: '用这个文件夹', properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return projectInfo();
    settings.setProject(result.filePaths[0]);
    return projectInfo();
  });

  handle('assistants:detect', async () => {
    const [found, npm] = await Promise.all([Promise.all(assistants.ASSISTANTS.map(a => assistants.detect(a.id))), assistants.detectNpm()]);
    return { npm, assistants: found.map(f => ({ ...f, connected: settings.connected(f.id) })) };
  });

  handle('assistant:connected', async (id, yes) => {
    assistants.assistant(id);
    settings.setConnected(id, yes === true);
    return settings.connected(id);
  });

  handle('terminal:open', async (id, kind, cols, rows) => {
    assistants.assistant(id);
    if (kind !== 'connect' && kind !== 'install') throw new Error('refused');
    const existing = terminalOf.get(id);
    if (existing !== undefined) terminals.close(existing);
    const { file, args } = assistants.launch(id, kind);
    const project = projectInfo();
    const terminal = terminals.open({ file, args, cols, rows, cwd: project ? project.folder : app.getPath('home'), env: process.env });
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
  const python = findPython();
  backend = python ? new Backend({ python, repository: repositoryRoot(), dataDir: path.join(app.getPath('userData'), 'data') }) : null;
  const pty = require('node-pty');
  terminals = new Terminals(pty, {
    onData: (id, data) => send('terminal:data', { id, data }),
    onExit: (id, code) => {
      for (const [a, t] of terminalOf) if (t === id) terminalOf.delete(a);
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

