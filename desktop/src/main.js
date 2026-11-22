'use strict';
// Super Agent desktop app, main process (docs/desktop.md). The window is a sandboxed page with no Node access; it can only call the
// handful of actions below, each checked here. Nothing in this app claims a server task, writes a control document or sends a message
// to any service. Work on a project starts only after the person at the computer confirms a native dialog (the page cannot click
// it); it happens in the app's own work copy, and the project folder changes only after a second native confirmation at the end.
// Sign-ins stay with each vendor's program; API keys stay in the system keychain (secrets.js) and only ever go into the environment
// of the one program that needs them. No key is ever returned to the page.

const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const planner = require('./planner');
const providers = require('./providers');
const { Backend, findPython, repositoryRoot } = require('./backend');
const { Secrets, SecretError } = require('./secrets');
const { Settings } = require('./settings');
const { Terminals } = require('./terminals');
const { Worker } = require('./worker');
const { key: workKey } = require('./workspace');

if (process.env.SUPER_AGENT_USER_DATA) app.setPath('userData', process.env.SUPER_AGENT_USER_DATA);   // tests and portable use

const PAGE = path.join(__dirname, 'renderer', 'index.html');
const PAGE_URL = pathToFileURL(PAGE).href;
let window = null;
let backend = null;
let settings = null;
let secrets = null;
let terminals = null;
const terminalOf = new Map();   // provider id -> terminal id (one terminal per provider)
const planning = new Map();     // request id -> AbortController of the planning AI running for it (one at a time per request)
let worker = null;              // the one request being worked on (worker.js)
let closing = false;            // the user closed the app while a step runs: it finishes, then the app quits
let closeNow = false;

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
    models: models(),
    working: worker ? worker.current() : null,
  };
}

function send(channel, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}

function models() {
  const chosen = settings.models;
  const result = {};
  for (const p of providers.PROVIDERS) {
    const preset = providers.MODELS[p.id];
    result[p.id] = { normal: providers.modelFor(p.id, 'normal', chosen), hard: providers.modelFor(p.id, 'hard', chosen),
      options: preset ? preset.options.map(([value, label]) => ({ value, label })) : [],
      recommended: preset ? { normal: preset.normal, hard: preset.hard } : { normal: null, hard: null } };
  }
  return result;
}

function roleProvider(roleId, what) {
  const id = settings.roles[roleId];
  if (!id) throw new Error('请先在“AI 助手 → 分工”里安排谁来' + what);
  if (!ready(id)) throw new Error('请先在“AI 助手”里连接 ' + providers.provider(id).name);
  return id;
}

// Who does each module: decided when the work is handed out (at the start approval), from the module's difficulty and the user's
// settings at that moment, then recorded in the work ledger and never changed (super_agent/local_work.py dispatch_table).
function dispatchFor(outline) {
  const write = roleProvider('write', '写代码');
  const review = roleProvider('review', '检查代码');
  const chosen = settings.models;
  return outline.modules.map(m => {
    const level = m.level === 'hard' ? 'hard' : 'normal';
    return { write: { provider: write, model: providers.modelFor(write, level, chosen) },
      review: { provider: review, model: providers.modelFor(review, level, chosen) } };
  });
}

function whoWords(job) {
  const p = providers.provider(job.provider);
  const preset = providers.MODELS[job.provider];
  const option = preset && preset.options.find(([value]) => value === job.model);
  return p.name + '（' + (job.model === null ? '默认模型' : option ? option[1].replace(/（.*）$/, '') : job.model) + '）';
}

function dispatchWords(outline, table) {
  return outline.modules.map((m, i) => '模块 ' + (i + 1) + ' ' + m.name + '（' + (m.level === 'hard' ? '难' : '普通') + '）：' +
    whoWords(table[i].write) + ' 写，' + whoWords(table[i].review) + ' 检查').join('\n');
}

function secretOf(id) {
  return providers.provider(id).method === 'apikey' ? secrets.get(id) : null;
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

  handle('model:set', async (id, level, model) => {
    providers.provider(id);
    if (level !== 'normal' && level !== 'hard') throw new Error('refused');
    if (model !== null && model !== undefined && typeof model !== 'string') throw new Error('refused');
    settings.setModel(id, level, model === '' ? undefined : model);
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

  // ---- planning (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const backendCall = (method, params) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    return requireBackend().request(method, { folder: project.folder, ...params });
  };

  handle('outline:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const state = await backendCall('outline.state', { request });
    let dispatch = null;   // a preview of who would do each module, shown on the outline before it is confirmed
    try { if (state.latest) dispatch = dispatchFor(state.latest.outline); } catch { dispatch = null; }
    return { ...state, running: planning.has(request), planner: settings.roles.plan, reviewer: settings.roles.review, dispatch };
  });

  handle('outline:run', async (request, kind, note) => {
    if (typeof request !== 'string' || !['draft', 'revise', 'critique'].includes(kind)) throw new Error('refused');
    if (planning.has(request)) throw new Error('这条需求正在规划中，请稍等');
    const id = kind === 'critique' ? roleProvider('review', '挑毛病（检查代码的那家）') : roleProvider('plan', '做规划');
    const ask = await backendCall('outline.prompt', { request, kind, note: typeof note === 'string' ? note : '' });
    const controller = new AbortController();
    planning.set(request, controller);
    try {
      const result = await planner.run(id, ask.prompt, {
        secret: secretOf(id), signal: controller.signal, model: providers.modelFor(id, 'hard', settings.models),
        onProgress: text => send('outline:progress', { request, text: String(text).slice(-4000) }),
      });
      return await backendCall('outline.store', { request, kind, provider: id, output: result.tail, version: ask.version });
    } finally {
      planning.delete(request);
    }
  });

  handle('outline:cancel', async request => {
    const controller = planning.get(request);
    if (controller) controller.abort();
    return Boolean(controller);
  });

  handle('outline:edit', async (request, outline) => {
    if (typeof request !== 'string' || !outline || typeof outline !== 'object') throw new Error('refused');
    return backendCall('outline.edit', { request, outline });
  });

  // The start approval. A native dialog: the page cannot click it, so only the person at the computer can confirm.
  const START_RULES = '一个模块一个模块地做，每个模块按大纲里的标准验收；每个模块由谁、用哪个模型来做，现在就定下，之后不变。\n'
    + '它们在软件自己的工作副本里做，不直接改你的项目文件夹；全部做完后，放进你的项目文件夹前会再问你。\n'
    + '这次批准管这条需求，最多 2 小时，到时再问你；随时可以点“停下”；关掉软件时会做完当前这一步再停。';

  async function begin(request, dispatch) {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    await backendCall('work.start', { request, dispatch });
    worker.begin(project.folder, request);
  }

  handle('outline:approve', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const state = await backendCall('outline.state', { request });
    if (!state.latest) throw new Error('还没有大纲');
    const dispatch = dispatchFor(state.latest.outline);   // who does each module must be arranged before anything is confirmed
    if (worker.busy()) throw new Error('另一条需求正在做，请等它停下');
    const answer = await dialog.showMessageBox(window, {
      type: 'question', buttons: ['确认，按这一版开工', '再看看'], defaultId: 1, cancelId: 1, noLink: true,
      message: '按第 ' + state.latest.version + ' 版大纲开工？',
      detail: '确认后这一版大纲就定下来了，之后的开发和验收都按它来。\n\n' + dispatchWords(state.latest.outline, dispatch) + '\n\n' + START_RULES,
    });
    if (answer.response !== 0) return { approved: false };
    const approval = await backendCall('outline.approve', { request, version: state.latest.version, digest: state.latest.digest });
    await begin(request, dispatch);
    return { approved: true, approval };
  });

  // ---- the work (docs/desktop-planning-design.md steps 5-6; super_agent/local_work.py) ----------------------------------------
  handle('work:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const live = worker.current();
    if (!live || live.request !== request) await worker.recover(request);
    const state = await backendCall('work.state', { request });
    return state && { ...state, live: live && live.request === request ? live : null, other: Boolean(live && live.request !== request) };
  });

  handle('work:start', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const outline = await backendCall('outline.state', { request });
    if (!outline.approval) throw new Error('请先确认大纲');
    const state = await backendCall('work.state', { request });
    // Already handed out: the recorded dispatch stays. Never started: hand it out now, from the confirmed version.
    const dispatch = state ? null : dispatchFor(outline.latest.outline);
    const detail = (state ? '每个模块还是由开工时定下的那家和模型来做。' : dispatchWords(outline.latest.outline, dispatch)) + '\n\n' + START_RULES;
    if (worker.busy()) throw new Error(worker.current().request === request ? '这条需求正在做' : '另一条需求正在做，请等它停下');
    const done = state ? state.modules.filter(m => m.done).length : 0;
    const answer = await dialog.showMessageBox(window, {
      type: 'question', buttons: [state ? '继续做' : '开工', '先不了'], defaultId: 0, cancelId: 1, noLink: true,
      message: state ? '继续做这条需求？（已完成 ' + done + ' / ' + state.modules.length + ' 个模块）' : '按确认的大纲开工？', detail,
    });
    if (answer.response !== 0) return { started: false };
    if (!state || !state.grant.active) await backendCall('work.start', { request, dispatch });
    worker.begin(projectInfo().folder, request);
    return { started: true };
  });

  handle('work:stop', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return worker.stop(request, 'stopped');
  });

  // The user's own acceptance, and "try again": the work goes on by itself while the start approval is still live.
  async function goOn(request) {
    const state = await backendCall('work.state', { request });
    if (state && state.grant.active && !worker.busy() && projectInfo()) worker.begin(projectInfo().folder, request);
    return state;
  }

  handle('work:decide', async (request, module, criterion, passed, reason) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(criterion) || typeof passed !== 'boolean') throw new Error('refused');
    await backendCall('work.decide', { request, module, criterion, passed, reason: typeof reason === 'string' ? reason : null });
    return goOn(request);
  });

  handle('work:retry', async (request, module, note) => {
    if (typeof request !== 'string' || !Number.isInteger(module)) throw new Error('refused');
    await backendCall('work.retry', { request, module, note: typeof note === 'string' && note.trim() ? note : null });
    return goOn(request);
  });

  // Putting the finished work into the project folder: irreversible for the user, so asked separately, listing the files.
  handle('work:apply', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const project = projectInfo();
    const state = await backendCall('work.state', { request });
    if (!project || !state || !state.finished) throw new Error('还有模块没做完');
    if (state.applied) throw new Error('已经放进项目文件夹了');
    const ws = worker.workspace(request);
    const { files } = await ws.changes();
    const words = { A: '新增', M: '修改', D: '删除' };
    const lines = files.slice(0, 15).map(f => words[f.status] + '  ' + f.path);
    const answer = await dialog.showMessageBox(window, {
      type: 'question', buttons: ['放进去', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '把做好的东西放进「' + project.name + '」文件夹？',
      detail: '会改动 ' + files.length + ' 个文件：\n' + lines.join('\n') + (files.length > 15 ? '\n……' : '') +
        '\n\n被替换或删除的原文件会先备份到软件自己的文件夹里。',
    });
    if (answer.response !== 0) return { applied: false };
    const result = await ws.apply(project.folder, path.join(app.getPath('userData'), 'backups', workKey(request)));
    await backendCall('work.applied', { request, files: result.files });
    return { applied: true, files: result.files, backedUp: Boolean(result.backup) };
  });
}

// Closing while a step runs: that step finishes first, then the app quits (the page says so). Closing again asks whether to stop now,
// which throws away the unfinished step's changes.
function holdClose(event) {
  if (closeNow || !worker || !worker.busy()) return false;
  event.preventDefault();
  const { request } = worker.current();
  if (!closing) {
    closing = true;
    worker.stop(request, 'closed').catch(() => {});
    send('work:closing', { request });
    worker.wait().then(() => { closeNow = true; app.quit(); });
  } else {
    dialog.showMessageBox(window, {
      type: 'warning', buttons: ['等它做完这一步', '现在就关'], defaultId: 0, cancelId: 0, noLink: true, message: '现在就关闭吗？',
      detail: '正在做的这一步还没做完。现在关闭的话，这一步的改动不会保留（之前做好的都在），下次打开可以接着做。',
    }).then(answer => { if (answer.response === 1) worker.kill(request, 'closed').catch(() => {}); });
  }
  return true;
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
  window.on('close', event => holdClose(event));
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
  const call = (method, params) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    return requireBackend().request(method, { folder: project.folder, ...params });
  };
  worker = new Worker({
    call, run: planner.run, workRoot: path.join(app.getPath('userData'), 'work'), secretOf,
    onEvent: (kind, payload) => send('work:event', { kind, ...payload }),
    askAgain: async () => (await dialog.showMessageBox(window, {
      type: 'question', buttons: ['继续做 2 小时', '先停下'], defaultId: 0, cancelId: 1, noLink: true,
      message: '已经做了 2 小时，要继续吗？', detail: '继续的话，再做最多 2 小时，到时再问你。随时可以点“停下”。',
    })).response === 0,
  });
  registerActions();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (holdClose(event)) return;
  for (const controller of planning.values()) controller.abort();
  if (terminals) terminals.closeAll();
  if (backend) backend.stop();
});
