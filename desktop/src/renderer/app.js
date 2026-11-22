'use strict';
// The page. Plain words, few buttons. Everything the user typed is shown with textContent only, never as HTML.
(() => {
  const api = window.superAgent;
  const $ = id => document.getElementById(id);
  const ui = {
    welcome: $('welcome'), chat: $('chat'), project: $('project-button'), choose: $('choose-project'),
    helpersButton: $('helpers-button'), dots: $('helpers-dots'), helpers: $('helpers'), helpersClose: $('helpers-close'),
    connectHint: $('connect-hint'), connectNow: $('connect-now'), note: $('status-note'), messages: $('messages'), empty: $('empty'),
    composer: $('composer'), input: $('input'), send: $('send'), error: $('error'),
    npmMissing: $('npm-missing'), list: $('helper-list'), box: $('terminal-box'), tip: $('terminal-tip'), screen: $('terminal'),
    done: $('terminal-done'), closeTerminal: $('terminal-close'),
  };
  let state = { project: null, assistants: [] };
  let detected = null;
  let term = null, fit = null, terminalId = null, terminalFor = null;

  function show(el, yes) { el.hidden = !yes; }

  function renderHeader() {
    show(ui.project, Boolean(state.project));
    if (state.project) {
      ui.project.textContent = '项目：' + state.project.name + '（换一个）';
      ui.project.title = state.project.folder;
    }
    ui.dots.replaceChildren(...state.assistants.map(a => {
      const dot = document.createElement('span');
      dot.textContent = '●';
      dot.className = a.connected ? 'dot-on' : 'dot-off';
      dot.title = a.name + (a.connected ? '：已连接' : '：未连接');
      return dot;
    }));
    show(ui.connectHint, Boolean(state.project) && !state.assistants.some(a => a.connected));
  }

  function renderMain() {
    show(ui.welcome, !state.project);
    show(ui.chat, Boolean(state.project));
  }

  function renderMessages(items) {
    ui.messages.replaceChildren(...items.map(item => {
      const li = document.createElement('li');
      li.className = 'message';
      const text = document.createElement('div');
      text.className = 'text';
      text.textContent = item.text;
      const st = document.createElement('div');
      st.className = 'state';
      st.textContent = item.plain;
      li.append(text, st);
      return li;
    }));
    show(ui.empty, items.length === 0);
    ui.messages.scrollTop = ui.messages.scrollHeight;
  }

  async function refresh() {
    state = await api.state();
    renderHeader();
    renderMain();
    if (state.project) {
      try {
        renderMessages(await api.listRequests());
        ui.note.textContent = (await api.status()).plain;
      } catch (error) {
        ui.error.textContent = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      }
    }
  }

  function plainError(error) {
    return String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  // ---- AI helpers drawer ----------------------------------------------------------------------------------------------------
  function statusOf(a) {
    const d = detected && detected.assistants.find(x => x.id === a.id);
    if (!d) return { text: '检查中…', cls: 'off', action: null };
    if (!d.installed) return { text: '未安装', cls: 'off', action: 'install', label: '安装' };
    if (!a.connected) return { text: '待登录', cls: 'wait', action: 'connect', label: '连接' };
    return { text: '已连接', cls: 'ok', action: 'connect', label: '重新登录', secondary: true };
  }

  function renderHelpers() {
    show(ui.npmMissing, Boolean(detected) && !detected.npm && detected.assistants.some(d => !d.installed));
    ui.list.replaceChildren(...state.assistants.map(a => {
      const s = statusOf(a);
      const li = document.createElement('li');
      li.className = 'helper';
      li.dataset.id = a.id;
      const d = detected && detected.assistants.find(x => x.id === a.id);
      if (d && d.version) { li.dataset.version = d.version; li.title = a.name + ' ' + d.version; }
      const who = document.createElement('div');
      who.className = 'who';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = a.name;
      const role = document.createElement('div');
      role.className = 'role';
      role.textContent = a.role;
      who.append(name, role);
      const pill = document.createElement('span');
      pill.className = 'pill ' + s.cls;
      pill.textContent = s.text;
      li.append(who, pill);
      if (s.action) {
        const button = document.createElement('button');
        button.className = s.secondary ? 'secondary' : 'primary';
        button.textContent = s.label;
        button.disabled = s.action === 'install' && detected && !detected.npm;
        button.addEventListener('click', () => openTerminal(a, s.action));
        li.append(button);
      }
      return li;
    }));
  }

  async function openHelpers() {
    show(ui.helpers, true);
    detected = null;
    renderHelpers();
    detected = await api.detectAssistants();
    renderHelpers();
  }

  async function openTerminal(a, kind) {
    await closeTerminal();
    show(ui.box, true);
    ui.tip.textContent = kind === 'install'
      ? '正在安装 ' + a.name + '，下面会显示安装过程。装好后这个窗口会提示结束。'
      : '在下面的窗口里按提示登录 ' + a.name + '（可能会打开浏览器）。登录好了，点“我已登录好了”。';
    show(ui.done, kind === 'connect');
    term = new window.Terminal({ cursorBlink: true, fontSize: 13, convertEol: false, theme: { background: '#111111' } });
    fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(ui.screen);
    fit.fit();
    terminalFor = { assistant: a, kind };
    terminalId = await api.openTerminal(a.id, kind, term.cols, term.rows);
    term.onData(data => { if (terminalId !== null) api.input(terminalId, data); });
    term.onResize(({ cols, rows }) => { if (terminalId !== null) api.resize(terminalId, cols, rows); });
    term.focus();
  }

  async function closeTerminal() {
    if (terminalId !== null) await api.closeTerminal(terminalId);
    terminalId = null;
    terminalFor = null;
    if (term) term.dispose();
    term = null;
    show(ui.box, false);
  }

  api.onTerminalData(({ id, data }) => { if (id === terminalId && term) term.write(data); });
  api.onTerminalExit(async ({ id }) => {
    if (id !== terminalId || !term) return;
    terminalId = null;
    term.write('\r\n\x1b[90m（这个窗口里的程序已经结束了，可以关闭）\x1b[0m\r\n');
    if (terminalFor && terminalFor.kind === 'install') {
      detected = await api.detectAssistants();
      renderHelpers();
    }
  });
  window.addEventListener('resize', () => { if (fit) fit.fit(); });

  ui.done.addEventListener('click', async () => {
    if (!terminalFor) return;
    await api.setConnected(terminalFor.assistant.id, true);
    await closeTerminal();
    state = await api.state();
    renderHeader();
    renderHelpers();
  });
  ui.closeTerminal.addEventListener('click', closeTerminal);
  ui.helpersButton.addEventListener('click', openHelpers);
  ui.connectNow.addEventListener('click', openHelpers);
  ui.helpersClose.addEventListener('click', async () => { await closeTerminal(); show(ui.helpers, false); });

  // ---- project and requests ---------------------------------------------------------------------------------------------------
  async function chooseProject() {
    await api.chooseProject();
    await refresh();
  }
  ui.choose.addEventListener('click', chooseProject);
  ui.project.addEventListener('click', chooseProject);

  ui.input.addEventListener('input', () => { ui.send.disabled = !ui.input.value.trim(); ui.error.textContent = ''; });
  ui.input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); ui.composer.requestSubmit(); }
  });
  ui.composer.addEventListener('submit', async event => {
    event.preventDefault();
    const text = ui.input.value;
    if (!text.trim()) return;
    ui.send.disabled = true;
    try {
      await api.submitRequest(text);
      ui.input.value = '';
      renderMessages(await api.listRequests());
    } catch (error) {
      ui.error.textContent = plainError(error);
      ui.send.disabled = false;
    }
  });

  refresh().catch(error => { ui.error.textContent = plainError(error); });
})();
