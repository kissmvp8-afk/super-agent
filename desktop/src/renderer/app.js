'use strict';
// The page. Plain words, few buttons. Everything the user typed is shown with textContent only, never as HTML. A pasted API key goes
// straight to the app (saveKey) and is cleared from the page; the page never receives a key back.
(() => {
  const api = window.superAgent;
  const $ = id => document.getElementById(id);
  const ui = {
    welcome: $('welcome'), chat: $('chat'), project: $('project-button'), choose: $('choose-project'),
    helpersButton: $('helpers-button'), dots: $('helpers-dots'), helpers: $('helpers'), helpersClose: $('helpers-close'),
    connectHint: $('connect-hint'), connectNow: $('connect-now'), note: $('status-note'), messages: $('messages'), empty: $('empty'),
    composer: $('composer'), input: $('input'), send: $('send'), error: $('error'),
    choices: $('provider-choices'), saveChoices: $('providers-save'), summary: $('choices-summary'), summaryText: $('choices-text'),
    editChoices: $('choices-edit'), editor: $('choices-editor'), connectStep: $('connect-step'), rolesStep: $('roles-step'),
    npmMissing: $('npm-missing'), list: $('helper-list'), roleList: $('role-list'),
    box: $('terminal-box'), tip: $('terminal-tip'), screen: $('terminal'), done: $('terminal-done'), closeTerminal: $('terminal-close'),
  };
  let state = { project: null, providers: [], roles: [], recommendation: {}, keychain: false };
  let detected = null;
  let picked = new Set();
  let editing = false;
  let term = null, fit = null, terminalId = null, terminalFor = null;

  const show = (el, yes) => { el.hidden = !yes; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const plainError = error => String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const chosen = () => state.providers.filter(p => p.chosen);
  const nameOf = id => (state.providers.find(p => p.id === id) || {}).name || '';

  // ---- header and main ------------------------------------------------------------------------------------------------------
  function renderHeader() {
    show(ui.project, Boolean(state.project));
    if (state.project) {
      ui.project.textContent = '项目：' + state.project.name + '（换一个）';
      ui.project.title = state.project.folder;
    }
    ui.dots.replaceChildren(...state.roles.map(r => {
      const p = state.providers.find(x => x.id === r.provider);
      const on = Boolean(p && p.ready);
      const dot = el('span', on ? 'dot-on' : 'dot-off', '●');
      dot.title = r.name + '：' + (p ? p.name + (on ? '（已连接）' : '（还没连接）') : '还没安排');
      return dot;
    }));
    show(ui.connectHint, Boolean(state.project) && !state.providers.some(p => p.chosen && p.ready));
  }

  function renderMain() {
    show(ui.welcome, !state.project);
    show(ui.chat, Boolean(state.project));
  }

  function renderMessages(items) {
    ui.messages.replaceChildren(...items.map(item => {
      const li = el('li', 'message');
      li.append(el('div', 'text', item.text), el('div', 'state', item.plain));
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
        ui.error.textContent = plainError(error);
      }
    }
  }

  // ---- ① which AI services ---------------------------------------------------------------------------------------------------
  function renderChoices() {
    const have = chosen();
    const open = editing || have.length === 0;
    show(ui.editor, open);
    show(ui.summary, !open);
    ui.summaryText.textContent = '你有：' + have.map(p => p.name).join('、');
    ui.choices.replaceChildren(...state.providers.map(p => {
      const label = el('label', 'choice' + (picked.has(p.id) ? ' on' : ''));
      label.dataset.id = p.id;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = picked.has(p.id);
      box.addEventListener('change', () => {
        if (box.checked) picked.add(p.id); else picked.delete(p.id);
        label.classList.toggle('on', box.checked);
        ui.saveChoices.disabled = sameAsSaved();
      });
      const text = el('div');
      text.append(el('div', 'name', p.name), el('div', 'account', p.account));
      label.append(box, text);
      return label;
    }));
    ui.saveChoices.disabled = sameAsSaved();
  }

  function sameAsSaved() {
    const saved = chosen().map(p => p.id);
    return saved.length === picked.size && saved.every(id => picked.has(id));
  }

  ui.editChoices.addEventListener('click', () => { editing = true; renderChoices(); });
  ui.saveChoices.addEventListener('click', async () => {
    state = await api.chooseProviders([...picked]);
    editing = false;
    renderAll();
    detected = await api.detectProviders();
    renderHelpers();
  });

  // ---- ② connect -------------------------------------------------------------------------------------------------------------
  function statusOf(p) {
    const d = detected && detected.providers.find(x => x.id === p.id);
    if (!d) return { text: '检查中…', cls: 'off' };
    if (!d.installed) return { text: '未安装', cls: 'off', installed: false };
    if (!p.ready) return { text: p.method === 'apikey' ? '待填写 Key' : '待登录', cls: 'wait', installed: true };
    return { text: '已连接', cls: 'ok', installed: true };
  }

  function button(label, cls, onClick, disabled = false) {
    const b = el('button', cls + ' small', label);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderHelpers() {
    const list = chosen();
    show(ui.connectStep, list.length > 0);
    show(ui.npmMissing, Boolean(detected) && !detected.npm && detected.providers.some(d => !d.installed));
    ui.list.replaceChildren(...list.map(p => {
      const s = statusOf(p);
      const li = el('li', 'helper');
      li.dataset.id = p.id;
      const d = detected && detected.providers.find(x => x.id === p.id);
      if (d && d.version) { li.dataset.version = d.version; li.title = p.name + ' ' + d.version; }
      const who = el('div', 'who');
      who.append(el('div', 'name', p.name), el('div', 'sub', p.method === 'apikey' ? 'API Key · 用 OpenCode 打开' : '账号登录'));
      if (p.note) who.append(el('div', 'note', p.note));
      const actions = el('div', 'actions');
      if (s.installed === false) {
        actions.append(button(p.method === 'apikey' ? '安装 OpenCode' : '安装', 'primary', () => openTerminal(p, 'install'), detected && !detected.npm));
      } else if (s.installed && p.method === 'login') {
        actions.append(button(p.ready ? '重新登录' : '连接', p.ready ? 'secondary' : 'primary', () => openTerminal(p, 'connect')));
      } else if (s.installed && p.method === 'apikey') {
        if (p.ready) {
          actions.append(button('打开', 'primary', () => openTerminal(p, 'connect')),
            button('删除 Key', 'secondary', async () => { state = await api.removeKey(p.id); renderAll(); }));
        } else {
          actions.append(button('填写 Key', 'primary', () => showKeyRow(li, p), !state.keychain));
        }
      }
      li.append(who, el('span', 'pill ' + s.cls, s.text), actions);
      if (s.installed && p.method === 'apikey' && !p.ready && !state.keychain) {
        li.append(el('div', 'note', '这台电脑没有可用的系统钥匙串，不能安全保存 Key。'));
      }
      return li;
    }));
  }

  function showKeyRow(li, p) {
    if (li.querySelector('.key-row')) return;
    const row = el('div', 'key-row');
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = '粘贴 ' + p.name + ' 的 API Key';
    const message = el('div', 'note');
    const save = button('保存', 'primary', async () => {
      try {
        state = await api.saveKey(p.id, input.value);
        input.value = '';
        renderAll();
      } catch (error) {
        input.value = '';
        message.textContent = plainError(error);
      }
    });
    row.append(input, save);
    li.append(row, message);
    input.focus();
  }

  // ---- ③ who does which job --------------------------------------------------------------------------------------------------
  function renderRoles() {
    const list = chosen();
    show(ui.rolesStep, list.length > 0);
    ui.roleList.replaceChildren(...state.roles.map(r => {
      const li = el('li', 'role');
      li.dataset.role = r.id;
      const rec = state.recommendation[r.id];
      const select = document.createElement('select');
      select.append(new Option('先不安排', ''));
      for (const p of list) {
        const option = new Option(p.name + (rec && rec.provider === p.id ? '（推荐）' : ''), p.id);
        option.selected = r.provider === p.id;
        select.append(option);
      }
      select.addEventListener('change', async () => {
        state = await api.setRole(r.id, select.value || null);
        renderAll();
      });
      li.append(el('span', 'label', r.name), select, el('span', 'why', rec ? (rec.provider ? '推荐 ' + nameOf(rec.provider) + '：' : '') + rec.reason : ''));
      return li;
    }));
  }

  function renderAll() {
    renderHeader();
    renderChoices();
    renderHelpers();
    renderRoles();
  }

  async function openHelpers() {
    show(ui.helpers, true);
    state = await api.state();
    picked = new Set(chosen().map(p => p.id));
    detected = null;
    renderAll();
    if (chosen().length) {
      detected = await api.detectProviders();
      renderHelpers();
    }
  }

  // ---- terminal --------------------------------------------------------------------------------------------------------------
  async function openTerminal(p, kind) {
    await closeTerminal();
    show(ui.box, true);
    ui.tip.textContent = kind === 'install'
      ? '正在安装，下面会显示安装过程。装好后这个窗口会提示结束。'
      : p.method === 'apikey'
        ? '这是通用编程助手 OpenCode，已经用你保存的 ' + p.name + ' Key 打开。第一次用时可以在里面选模型。'
        : '在下面的窗口里按提示登录 ' + p.name + '（可能会打开浏览器）。登录好了，点“我已登录好了”。';
    show(ui.done, kind === 'connect' && p.method === 'login');
    term = new window.Terminal({ cursorBlink: true, fontSize: 13, theme: { background: '#111111' } });
    fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open(ui.screen);
    ui.box.scrollIntoView({ block: 'end' });
    fit.fit();
    terminalFor = { provider: p, kind };
    try {
      terminalId = await api.openTerminal(p.id, kind, term.cols, term.rows);
    } catch (error) {
      term.write(plainError(error) + '\r\n');
      return;
    }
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
      detected = await api.detectProviders();
      renderHelpers();
    }
  });
  window.addEventListener('resize', () => { if (fit) fit.fit(); });

  ui.done.addEventListener('click', async () => {
    if (!terminalFor) return;
    state = await api.setConnected(terminalFor.provider.id, true);
    await closeTerminal();
    renderAll();
  });
  ui.closeTerminal.addEventListener('click', closeTerminal);
  ui.helpersButton.addEventListener('click', openHelpers);
  ui.connectNow.addEventListener('click', openHelpers);
  ui.helpersClose.addEventListener('click', async () => { await closeTerminal(); show(ui.helpers, false); await refresh(); });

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
