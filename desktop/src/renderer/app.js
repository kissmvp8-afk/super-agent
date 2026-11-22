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
    outline: $('outline'), outlineBack: $('outline-back'), outlineMeta: $('outline-meta'), outlineRequest: $('outline-request'),
    outlineEmpty: $('outline-empty'), outlineEmptyText: $('outline-empty-text'), outlineStart: $('outline-start'),
    outlineRunning: $('outline-running'), outlineRunningText: $('outline-running-text'), outlineLog: $('outline-log'),
    outlineLogToggle: $('outline-log-toggle'), outlineCancel: $('outline-cancel'), outlineError: $('outline-error'),
    outlineBody: $('outline-body'), outlineApproved: $('outline-approved'), outlineBar: $('outline-bar'), outlineNote: $('outline-note'),
    outlineCritique: $('outline-critique'), outlineRevise: $('outline-revise'), outlineApprove: $('outline-approve'),
  };
  let state = { project: null, providers: [], roles: [], recommendation: {}, keychain: false };
  let detected = null;
  let picked = new Set();
  let editing = false;
  let term = null, fit = null, terminalId = null, terminalFor = null;
  let current = null;        // the request whose outline is open
  let outlineState = null;   // what the app last said about it
  let editingCard = null;    // which outline card is being edited: 'goal', a module index, or 'new'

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
    show(ui.chat, Boolean(state.project) && !current);
    show(ui.outline, Boolean(state.project) && Boolean(current));
  }

  function renderMessages(items) {
    ui.messages.replaceChildren(...items.map(item => {
      const li = el('li', 'message');
      li.dataset.id = item.id;
      const o = item.outline || { versions: 0, approved: false };
      const label = o.approved ? '大纲已确认（第 ' + o.versions + ' 版）' : o.versions ? '查看大纲（第 ' + o.versions + ' 版）' : '开始规划';
      const planRow = el('div', 'plan');
      const button = el('button', o.versions ? 'secondary small' : 'primary small', label);
      button.addEventListener('click', () => openOutline(item));
      planRow.append(button);
      li.append(el('div', 'text', item.text), el('div', 'state', item.plain), planRow);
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

  // ---- the outline (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const CHECKS = { auto: '自动检查', screenshot: '截图给你看', person: '需要你亲自试' };

  async function openOutline(item) {
    current = item;
    editingCard = null;
    ui.outlineRequest.textContent = item.text;
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    renderMain();
    await loadOutline();
  }

  async function loadOutline() {
    if (!current) return;
    try {
      outlineState = await api.outlineState(current.id);
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
      return;
    }
    renderOutline();
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  function renderOutline() {
    const s = outlineState;
    const latest = s.latest;
    const approved = Boolean(s.approval);
    const plannerName = nameOf(s.planner) || '负责规划的 AI';
    show(ui.outlineRunning, s.running);
    show(ui.outlineEmpty, !latest && !s.running);
    ui.outlineEmptyText.textContent = s.planner
      ? '还没有大纲。点下面的按钮，' + plannerName + ' 会根据你的需求写一份：拆成模块，写清每个模块“怎么算做好了”。'
      : '还没有大纲。请先在“AI 助手 → 分工”里安排谁来做规划。';
    ui.outlineStart.disabled = !s.planner;
    ui.outlineMeta.textContent = latest
      ? '大纲 · 第 ' + latest.version + ' 版 · ' + (latest.author === 'ai' ? '由 ' + nameOf(latest.provider) + ' 整理' : '你修改的') +
        (approved ? ' · 已确认' : ' · 你可以直接改任何一处')
      : '';
    show(ui.outlineApproved, approved);
    if (approved) ui.outlineApproved.textContent = '✓ 第 ' + s.approval.version + ' 版大纲已确认。之后的开发和验收都按这一版来。自动开发这一步还在做，做好后会按这一版执行。';
    show(ui.outlineBar, Boolean(latest) && !approved && !s.running);
    const reviewerName = nameOf(s.reviewer);
    show(ui.outlineCritique, Boolean(s.reviewer));
    ui.outlineCritique.textContent = '请 ' + (reviewerName || '') + ' 挑毛病（可选）';
    ui.outlineBody.replaceChildren(...(latest ? outlineCards(latest, approved, s.critique) : []));
  }

  function outlineCards(latest, approved, critique) {
    const o = latest.outline;
    const vague = new Set((latest.vague || []).map(([m, c]) => m + '\u0000' + c));
    const cards = [];
    cards.push(editingCard === 'goal' ? goalForm(o) : (() => {
      const card = el('div', 'card');
      if (!approved) card.append(editLink(() => { editingCard = 'goal'; renderOutline(); }));
      card.append(el('div', 'tag', '一句话目标'), el('div', 'goal', o.goal));
      return card;
    })());
    o.modules.forEach((m, index) => {
      if (editingCard === index) { cards.push(moduleForm(o, index)); return; }
      const card = el('div', 'card module');
      card.dataset.index = String(index);
      if (!approved) card.append(editLink(() => { editingCard = index; renderOutline(); }));
      card.append(el('h3', null, '模块 ' + (index + 1) + '：' + m.name), el('div', 'text', m.what), el('div', 'tag', '怎么算做好了'));
      const list = el('ul', 'crit');
      for (const c of m.criteria) {
        const li = el('li');
        li.append(el('span', null, c.text), el('span', 'how', CHECKS[c.check]));
        if (vague.has(m.name + '\u0000' + c.text)) li.append(el('span', 'vague', '这条不好检查，建议写得更具体'));
        list.append(li);
      }
      card.append(list);
      cards.push(card);
    });
    if (editingCard === 'new') cards.push(moduleForm(o, o.modules.length));
    else if (!approved) {
      const add = el('div', 'card');
      add.append(link('＋ 加一个模块', () => { editingCard = 'new'; renderOutline(); }));
      cards.push(add);
    }
    o.questions.forEach((q, index) => cards.push(questionCard(o, q, index, approved)));
    if (critique && critique.suggestions) {
      const card = el('div', 'card critique');
      card.append(el('div', 'tag', nameOf(critique.provider) + ' 挑的毛病（采纳哪些由你决定：直接在上面改，或写在补充里让 AI 再整理）'));
      if (!critique.suggestions.length) card.append(el('div', null, '没有发现问题。'));
      for (const s of critique.suggestions) {
        const p = el('p', 'suggestion');
        p.append(el('b', null, s.about + '：'), document.createTextNode(s.problem + ' 建议：' + s.suggestion));
        card.append(p);
      }
      cards.push(card);
    }
    return cards;
  }

  function link(text, onClick) {
    const b = el('button', 'link', text);
    b.addEventListener('click', onClick);
    return b;
  }

  function editLink(onClick) {
    const b = link('改', onClick);
    b.classList.add('edit-link');
    return b;
  }

  async function saveOutline(outline) {
    ui.outlineError.textContent = '';
    try {
      await api.editOutline(current.id, outline);
      editingCard = null;
      await loadOutline();
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
  }

  function formButtons(onSave, extra = []) {
    const row = el('div', 'actions');
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { editingCard = null; renderOutline(); });
    const save = el('button', 'primary small', '保存');
    save.addEventListener('click', onSave);
    row.append(...extra, cancel, save);
    return row;
  }

  function goalForm(o) {
    const card = el('div', 'card form');
    const input = document.createElement('textarea');
    input.rows = 2;
    input.value = o.goal;
    card.append(el('div', 'tag', '一句话目标'), input, formButtons(() => { const next = clone(o); next.goal = input.value; saveOutline(next); }));
    return card;
  }

  function moduleForm(o, index) {
    const isNew = index >= o.modules.length;
    const m = isNew ? { name: '', what: '', criteria: [{ text: '', check: 'auto' }] } : clone(o.modules[index]);
    const card = el('div', 'card form');
    card.dataset.editing = isNew ? 'new' : String(index);
    const name = document.createElement('input');
    name.value = m.name;
    name.placeholder = '模块名称，例如：记一笔账';
    const what = document.createElement('textarea');
    what.rows = 2;
    what.value = m.what;
    what.placeholder = '这个模块做什么';
    const rows = el('div', 'form');
    const addRow = c => {
      const row = el('div', 'row');
      const text = document.createElement('input');
      text.value = c.text;
      text.placeholder = '怎么算做好了，例如：打开页面能看到本月总支出';
      const check = document.createElement('select');
      for (const [value, label] of Object.entries(CHECKS)) check.append(new Option(label, value, false, c.check === value));
      const remove = link('删除', () => row.remove());
      row.append(text, check, remove);
      rows.append(row);
    };
    m.criteria.forEach(addRow);
    const extra = isNew ? [] : [link('删除这个模块', () => {
      const next = clone(o);
      next.modules.splice(index, 1);
      saveOutline(next);
    })];
    card.append(el('div', 'tag', isNew ? '新模块' : '模块 ' + (index + 1)), name, what, el('div', 'tag', '怎么算做好了'), rows,
      link('＋ 加一条标准', () => addRow({ text: '', check: 'auto' })),
      formButtons(() => {
        const next = clone(o);
        const edited = {
          name: name.value, what: what.value,
          criteria: [...rows.querySelectorAll('.row')].map(r => ({ text: r.querySelector('input').value, check: r.querySelector('select').value })),
        };
        if (isNew) next.modules.push(edited); else next.modules[index] = edited;
        saveOutline(next);
      }, extra));
    return card;
  }

  function questionCard(o, q, index, approved) {
    const card = el('div', 'card question');
    card.dataset.index = String(index);
    card.append(el('div', 'tag', '需要你拿主意'), el('div', null, q.text));
    const opts = el('div', 'opts');
    const choose = answer => { const next = clone(o); next.questions[index].answer = answer; saveOutline(next); };
    for (const option of q.options) {
      const b = el('button', 'opt' + (q.answer === option ? ' on' : ''), option);
      b.disabled = approved;
      b.addEventListener('click', () => choose(option));
      opts.append(b);
    }
    card.append(opts);
    if (!approved) {
      const own = el('div', 'row');
      const input = document.createElement('input');
      input.placeholder = '都不合适？自己写';
      if (q.answer && !q.options.includes(q.answer)) input.value = q.answer;
      own.append(input, link('用这个回答', () => { if (input.value.trim()) choose(input.value); }));
      const form = el('div', 'form');
      form.append(own);
      card.append(form);
    } else if (q.answer) {
      card.append(el('div', 'tag', '你的回答：' + q.answer));
    }
    return card;
  }

  async function runPlanner(kind) {
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    outlineState = { ...outlineState, running: true };
    ui.outlineRunningText.textContent = kind === 'critique' ? '正在请 ' + nameOf(outlineState.reviewer) + ' 挑毛病……'
      : '正在规划……通常需要一到几分钟。';
    renderOutline();
    try {
      await api.runPlanner(current.id, kind, kind === 'revise' ? ui.outlineNote.value : '');
      if (kind === 'revise') ui.outlineNote.value = '';
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
    await loadOutline();
  }

  api.onPlannerProgress(({ request, text }) => {
    if (!current || request !== current.id) return;
    ui.outlineLog.textContent = (ui.outlineLog.textContent + text).slice(-20000);
    ui.outlineLog.scrollTop = ui.outlineLog.scrollHeight;
  });
  ui.outlineStart.addEventListener('click', () => runPlanner('draft'));
  ui.outlineRevise.addEventListener('click', () => runPlanner('revise'));
  ui.outlineCritique.addEventListener('click', () => runPlanner('critique'));
  ui.outlineCancel.addEventListener('click', () => api.cancelPlanner(current.id));
  ui.outlineLogToggle.addEventListener('click', () => {
    ui.outlineLog.hidden = !ui.outlineLog.hidden;
    ui.outlineLogToggle.textContent = ui.outlineLog.hidden ? '查看过程' : '收起过程';
  });
  ui.outlineApprove.addEventListener('click', async () => {
    ui.outlineError.textContent = '';
    try {
      await api.approveOutline(current.id);
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
    await loadOutline();
  });
  ui.outlineBack.addEventListener('click', async () => {
    current = null;
    renderMain();
    await refresh();
  });

  // ---- project and requests ---------------------------------------------------------------------------------------------------
  async function chooseProject() {
    current = null;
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
