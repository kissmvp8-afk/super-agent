'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.OutlineWorkView = factory;
})(globalThis, { mount: function mount(services) {
  const { floorOf, renderMain, renderDocument, openResearch, ui, $, show, api, troubleCard, plainError, el, refresh,
    professionalOffer, nameOf, renderOutlineRefs, adopted, effortOf, modelLabel, extraOf, roleTask, whoLabel, roleAi,
    aiWords, STEP_NAMES, renderHeader, writerLabel, scoreKind, reducedMotion, openShot, showToast, button,
    openProjectFolder, costBlock, PERMIT_LEARN_AFTER, weakBlock, renderAttention, renderDelivery, renderWorkTeam,
    strengthsOf, autoCritics, reviewDrafts, retryDrafts, messageList, glide, shares, shareInto, shareStatus, room,
    openTerminal, tweakFace, projectsSoon, boardFull, loadFloors, turning, teamChanged, renderIsle, riverChanged,
    teamSoon, isleOpeners, toggleIsle, autopilotNotice, shortAi, remembered, remember, partList, ico, showTrouble,
    openHelpers, autoGrow, afterMotion } = services;

  // ---- the outline (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const CHECKS = { auto: '自动检查', screenshot: '截图给你看', person: '需要你亲自试' };

  let openOutlineSeq = 0;
  async function openOutline(item, startDraft = false, planningOnly = false) {
    const floor = planningOnly ? null : floorOf.get(item.id);
    services.documentOpen = null;
    if (floor?.template === 'survey' || floor?.template === 'writing') {
      ++openOutlineSeq; services.current = item; services.researchOpen = false; services.researchView?.close(); services.documentOpen = item.id;
      renderMain(); return renderDocument();
    }
    if (floor && floor.template === 'research') return openResearch(item, floor);
    services.researchOpen = false;
    if (services.researchView) services.researchView.close();
    const seq = ++openOutlineSeq;
    services.current = item;
    services.outlineState = null;
    services.editingCard = null;
    services.workState = null;
    services.selected = null;
    services.userChose = false;
    services.boardPick = null;
    services.showAllOpinions = false;
    services.workLogBuffer = '';
    services.outlineLogBuffer = '';
    ui.outlineLog.hidden = true;
    ui.outlineLogToggle.setAttribute('aria-expanded', 'false');
    ui.outlineLogToggle.textContent = '查看原始过程';
    ui.outlineRunningText.textContent = '正在读取规划状态';
    ui.workLog.textContent = '';
    ui.outlineRequest.textContent = item.text;
    $('outline-title').textContent = requestTitle(item.text);
    requestBook.reset();
    stageDials.render(item.id, null);
    show($('outline-top'), false);
    ui.outline.classList.add('is-loading');
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    ui.outlineMeta.textContent = '正在读取大纲…';
    for (const section of [ui.outlineEmpty, ui.outlineRunning, ui.outlineBody, ui.techBox, ui.outlineApproved, ui.workStatus, ui.outlineBar]) {
      show(section, false);
    }
    renderMain();
    const s = await loadOutline();
    if (seq !== openOutlineSeq) return;
    if (startDraft && services.current === item && s && !s.latest && !s.approval && !s.running && plannerConnected(s)) {
      await startPlanning();
    }
  }

  async function loadOutline() {
    const item = services.current;
    if (!item) return;
    try {
      const s = await api.outlineState(item.id);
      const work = s.approval ? await api.workState(item.id) : null;
      if (services.current !== item) return;
      services.outlineState = s;
      services.agentList = s.agents || [];
      services.workState = work;
      $('request-book').hidden = false;
      renderOutline();
      const t = services.troubleOf(item.id);
      if (t?.type === 'outline' && !s.running) ui.outlineError.replaceChildren(troubleCard(t.head, { request: item.id }));   // it failed while nobody looked
      else if (!t || s.running) ui.outlineError.querySelector('.trouble')?.remove();
      return s;
    } catch (error) {
      if (services.current === item) {
        if (!services.outlineState) { ui.outlineMeta.textContent = ''; $('request-book').hidden = true; }
        ui.outlineError.textContent = plainError(error);
      }
    }
  }

  function plannerConnected(s) {
    return s.agents.some(agent => agent.id === s.planner);
  }

  function clone(value) { return JSON.parse(JSON.stringify(value)); }

  // 大纲的会审记录：规划出方案，点评（默认 Gemini）逐条提意见，规划逐条回复；关键分歧在这里或公告栏二选一
  function renderOutlineReview(latest) {
    const review = latest && (latest.review || latest.outline?.review);
    let box = $('outline-review');
    if (!review || !window.ResearchCharts) { if (box) box.hidden = true; return; }
    if (!box) { box = el('details', 'rs-cycle-more outline-review'); box.id = 'outline-review'; ui.outlineMeta.after(box); }
    const stamp = JSON.stringify([services.current.id, latest.version, review]);
    box.hidden = false;
    if (box.dataset.stamp === stamp) return;
    box.dataset.stamp = stamp;
    const id = services.current.id;
    const body = window.ResearchCharts.review(review, { onChoice: api.reviewChoice ? async (item, side) => {
      try { await api.reviewChoice({ request: id, item, side }); await refresh(); } catch (error) { ui.error.textContent = plainError(error); }
    } : null });
    box.replaceChildren(el('summary', '', '会审记录 · ' + review.items.length + ' 条意见'), ...(body ? [body] : []));
  }
  function renderOutline() {
    const s = services.outlineState;
    professionalOffer('professional-offer-outline', s.invitation && !s.approval);
    const latest = s.latest;
    const approved = Boolean(s.approval);
    const plannerName = nameOf(s.planner) || '负责规划的 AI';
    show(ui.outlineRunning, s.running);
    renderPlanningProgress(s.running && s.progress);
    show(ui.outlineEmpty, !latest && !s.running);
    const connected = plannerConnected(s);
    ui.outlineEmptyText.textContent = connected ? plannerName + ' 会把你的需求拆成模块，并列出每个模块的验收标准。'
      : s.planner ? '请先连接负责规划的 ' + plannerName + '。' : '先选择并连接一个负责规划的 AI 助手。';
    ui.outlineStart.textContent = connected ? '开始规划' : '设置规划助手';
    if (ui.outlineFast) {
      ui.outlineFast.disabled = !(services.agentList && services.agentList.length);
      ui.outlineFast.hidden = s.professionalMode;
    }
    const inputs = $('professional-draft');
    inputs.hidden = !s.professionalMode || Boolean(latest);
    if (inputs.dataset.request !== services.current.id) {
      inputs.dataset.request = services.current.id; inputs.open = false;
      inputs.querySelector('div').replaceChildren();
    }
    if (!inputs.hidden && !inputs.querySelector('textarea')) {
      for (const [key, name] of Object.entries(window.ProfessionalView.fields)) {
        const label = el('label', 'tag', name), input = el('textarea');
        input.dataset.field = key; input.maxLength = 20000; input.placeholder = '留给 AI 拟定';
        label.append(input); inputs.querySelector('div').append(label);
      }
    }
    renderOutlineRefs((services.workState && services.workState.attachments) || s.attachments || []);
    ui.outlineMeta.textContent = latest
      ? '第 ' + latest.version + ' 版 · ' + (latest.author === 'ai' ? '由 ' + nameOf(latest.provider) + ' 整理' : '你修改的') +
        (approved ? ' · 已确认' : ' · 你可以直接改任何一处')
      : '';
    renderOutlineReview(latest);
    show(ui.outlineApproved, approved && !services.workState);
    if (approved) ui.outlineApproved.textContent = '✓ 第 ' + s.approval.version + ' 版大纲已确认。之后的开发和验收都按这一版来。';
    show(ui.outlineBar, Boolean(latest) && !approved && !s.running);
    if (latest && services.adoptedVersion !== latest.version) { adopted.clear(); services.adoptedVersion = latest.version; }
    // (2026-12-02) no 挑毛病 button: say it in the box below (「请 Gemini 挑毛病」), the one button under it does what the words say
    renderAdopted();
    show(ui.workStatus, Boolean(services.workState));
    if (services.workState) renderWork(); else renderOffice();
    show(ui.outlineBody, true);
    const opened = services.boardPick !== null && latest && latest.outline.modules[services.boardPick];
    // a module the app added during the work is on the drums, not in the confirmed outline: no card of its own here
    const turning = opened || (services.boardPick !== null && latest && s.dials ? s.dials.modules[services.boardPick] : null);
    stageDials.render(services.current.id, latest && s.dials, { pick: turning ? turning.folder : null,
      locked: s.running || services.editingCard !== null || services.editingWho !== null, maker: latest && latest.author === 'ai' ? latest.provider : null });
    const cards = latest ? outlineCards(latest, approved, s.critiques || (s.critique ? [s.critique] : [])) : [];
    // The cards rise in once per version; after that a change (adopting a suggestion, opening a card) redraws them in place, still.
    const shown = services.current.id + '|' + (latest ? latest.version : 0);
    ui.outlineBody.classList.toggle('settled', ui.outlineBody.dataset.shown === shown);
    ui.outlineBody.dataset.shown = shown;
    // the goal and what came with it above the drums, the modules and the questions below them
    const top = $('outline-top');
    top.classList.toggle('settled', ui.outlineBody.classList.contains('settled'));
    top.replaceChildren(...cards.filter(c => c.dataset.place === 'top'));
    show(top, top.childElementCount > 0);
    ui.outlineBody.replaceChildren(...cards.filter(c => c.dataset.place !== 'top'));
    renderTech(latest);
    if (approved && !services.workState) {   // confirmed, but the work never started (for example: nobody was arranged to write code yet)
      const again = el('button', 'primary small', '开工');
      again.addEventListener('click', () => act(() => api.continueWork(services.current.id)));
      ui.outlineApproved.append(' ', again);
    }
    turnBook();
  }

  // Who does a module: shown on its card; "改" changes it (a new version of the outline, like any other change).
  // The role a module has for a step: its copy in the outline, or (not saved into the outline yet) the user's own.
  function roleName(o, id) {
    if (!id) return null;
    const role = (o.roles || []).find(r => r.id === id) || services.state.customRoles.find(r => r.id === id);
    return role ? role.name : '已删除的角色';
  }

  function roleWords(o, m, kind) {
    const name = roleName(o, m.roles && m.roles[kind]);
    return name ? '（按角色「' + name + '」）' : '';
  }

  // Who does it, drawn (module-figure.js): the writer, the ring of the difficulty score (super_agent/local_score.py), the checker, then
  // the extra roles. The same in words is the group's label, for screen readers.
  const ringsShown = new Map();   // request|folder -> the score last drawn, so the ring draws itself only when it is new
  function whoLine(m, index, approved, o) {
    const row = el('div', 'who-does');
    const change = () => { services.editingWho = index; renderOutline(); };
    if (!m.dispatch) {
      row.append(el('span', 'vague', '还没分配由谁来做'));
      if (!approved) { const assign = link('分配', change); assign.classList.add('who-change'); row.append(' ', assign); }
      return row;
    }
    const face = (job, words, name, effort) => ({ ai: FACE_NAMES[job.provider] || job.provider, words, effort: effort ?? effortOf(words),
      name: name || (modelLabel(job.provider, job.model).split(' · ')[0].replace(/^GPT-[\d.]+ /, '')).replace(/（.*$/, '') });
    const by = { write: doneBy(m, 'write'), review: doneBy(m, 'review') };
    const says = { write: by.write.words + roleWords(o, m, 'write') + ' 写', review: by.review.words + roleWords(o, m, 'review') + ' 检查' };
    const extras = [];
    for (const id of (m.roles && m.roles.extra) || []) {
      const role = (o.roles || []).find(r => r.id === id) || services.state.customRoles.find(r => r.id === id);
      const job = m.dispatch.extra && m.dispatch.extra[id];
      if (!role) continue;
      const act = extraOf(role) === 'act';
      extras.push({ ...face(job || m.dispatch.review, '「' + role.name + '」' + (roleTask(role, extraOf(role)) || (act ? '补充' : '也检查')) + (job ? '（' + whoLabel(job) + '）' : ''), role.name),
        effort: 0, kind: act ? 'write' : 'check' });
    }
    let action = null;   // which AI does it is turned on the drums above; here only whose requirements it follows
    if (!approved && [...(o.roles || []), ...services.state.customRoles].some(r => r.steps.includes('write') || r.steps.includes('review') || extraOf(r))) {
      action = el('button', 'mf-change who-change');
      action.type = 'button';
      action.title = '选角色';
      action.setAttribute('aria-label', '选角色');
      action.append(window.ModuleFigure.icon('write'));
      action.addEventListener('click', change);
    }
    const key = services.current.id + '|' + (m.folder || index), drawn = JSON.stringify([m.score, m.difficulty]);
    const fresh = ringsShown.get(key) !== drawn;
    ringsShown.set(key, drawn);
    row.append(window.ModuleFigure.row({ writer: { ...face(by.write.job, says.write, null, by.write.effort), proof: proofOf(m, 'write', by.write.job) }, checker: { ...face(by.review.job, says.review, null, by.review.effort), proof: proofOf(m, 'review', by.review.job) }, extras,
      score: m.score || null, level: m.difficulty, action, fresh, label: '由谁来做：' + says.write + '，' + says.review + extras.map(x => '，＋' + x.words).join(''),
      onLevel: approved ? null : value => {
        const next = clone(o), score = next.modules[index].score;
        if (value) score.set = value; else delete score.set;
        saveOutline(next);
      } }));
    const missing = [by.write.job, by.review.job].filter(j => !services.agentList.some(a => a.id === j.provider));
    if (missing.length && !approved) row.append(el('span', 'vague', nameOf(missing[0].provider) + ' 还没连接'));
    return row;
  }

  function whoForm(o, index) {
    const m = o.modules[index];
    const box = el('div', 'who-form');
    const unassigned = !(m.dispatch && m.dispatch.write && m.dispatch.review);   // no AI yet: the drums (stage-dials.js) are not there either
    const options = [];
    for (const a of services.agentList) for (const model of a.models) options.push({ value: a.id + '|' + (model.model || ''), text: a.name + '（' + model.label + '）' });
    const pick = (label, current) => {
      const select = document.createElement('select');
      for (const o2 of options) select.append(new Option(o2.text, o2.value, false, current && o2.value === current.provider + '|' + (current.model || '')));
      const wrap = el('label', 'model-pick');
      wrap.append(el('span', 'sub', label), select);
      return { wrap, select };
    };
    const write = pick('写代码', m.dispatch && m.dispatch.write);
    const review = pick('检查', m.dispatch && m.dispatch.review);
    const read = select => { const [provider, model] = select.value.split('|'); return { provider, model: model || null }; };
    // A role for each step (optional): the outline's copies and the user's own roles meant for that step. A role that fixes its AI
    // sets that step's AI (and the AI can then not be changed by hand).
    const known = [...(o.roles || [])];
    for (const r of services.state.customRoles) if (!known.some(k => k.id === r.id)) known.push(r);
    const rolePick = (kind, ai) => {
      const select = document.createElement('select');
      select.append(new Option('不用角色', ''));
      for (const r of known.filter(r => r.steps.includes(kind))) {
        const fixed = roleAi(r, kind);
        select.append(new Option(r.name + (roleTask(r, kind) ? ' · ' + roleTask(r, kind) : '') + (fixed ? '（固定由 ' + aiWords(fixed) + ' 做）' : ''), r.id, false,
          Boolean(m.roles && m.roles[kind] === r.id)));
      }
      const sync = () => {
        const role = known.find(r => r.id === select.value);
        const fixed = role && roleAi(role, kind);
        ai.disabled = Boolean(fixed);
        if (fixed) {
          const value = fixed.provider + '|' + (fixed.model || '');
          if (![...ai.options].some(x => x.value === value)) ai.append(new Option(aiWords(fixed), value));
          ai.value = value;
        }
      };
      select.addEventListener('change', sync);
      sync();
      const wrap = el('label', 'model-pick');
      wrap.append(el('span', 'sub', (kind === 'write' ? '写代码' : '检查') + '的角色'), select);
      return { wrap, select };
    };
    const writeRole = rolePick('write', write.select);
    const reviewRole = rolePick('review', review.select);
    // The extra jobs (team members beyond the three): ticked ones work on this module, each with its own AI.
    const extraRows = known.filter(r => extraOf(r)).map(r => {
      const kind = extraOf(r), fixed = roleAi(r, kind);
      const tick = document.createElement('input');
      tick.type = 'checkbox';
      tick.checked = Boolean(m.roles && (m.roles.extra || []).includes(r.id));
      const ai = document.createElement('select');
      for (const o2 of options) ai.append(new Option(o2.text, o2.value));
      const current = (m.dispatch && m.dispatch.extra && m.dispatch.extra[r.id]) || fixed || (m.dispatch && (kind === 'act' ? m.dispatch.write : m.dispatch.review));
      if (current) {
        const value = current.provider + '|' + (current.model || '');
        if (![...ai.options].some(x => x.value === value)) ai.append(new Option(aiWords(current), value));
        ai.value = value;
      }
      ai.disabled = Boolean(fixed);
      const wrap = el('label', 'extra-pick');
      wrap.append(tick, el('span', null, '「' + r.name + '」' + (roleTask(r, kind) || STEP_NAMES[kind])), ai);
      return { role: r, tick, ai, wrap };
    });
    const save = el('button', 'primary small', '保存');
    save.addEventListener('click', () => {
      const next = clone(o);
      const roles = { write: writeRole.select.value || null, review: reviewRole.select.value || null };
      const aiOf = (kind, select) => { const role = known.find(r => r.id === roles[kind]); return (role && roleAi(role, kind)) || (unassigned ? read(select) : m.dispatch[kind]); };
      next.modules[index].dispatch = { write: aiOf('write', write.select), review: aiOf('review', review.select) };
      const extras = extraRows.filter(x => x.tick.checked);
      if (extras.length > 3) { ui.outlineError.textContent = '每个模块最多 3 个新岗位'; return; }
      if (extras.length) {
        roles.extra = extras.map(x => x.role.id);
        next.modules[index].dispatch.extra = Object.fromEntries(extras.map(x => [x.role.id, read(x.ai)]));
      }
      if (roles.write || roles.review || extras.length) next.modules[index].roles = roles;
      else delete next.modules[index].roles;
      services.editingWho = null;
      saveOutline(next);
    });
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { services.editingWho = null; renderOutline(); });
    const actions = el('div', 'actions');
    actions.append(cancel, save);
    box.append(...(unassigned ? [write.wrap, review.wrap] : []), ...(known.some(r => r.steps.includes('write') || r.steps.includes('review')) ? [writeRole.wrap, reviewRole.wrap] : []),
      ...(extraRows.length ? [el('div', 'sub extra-title', '新岗位（勾上的会参与这个模块）'), ...extraRows.map(x => x.wrap)] : []), actions);
    if (!options.length) box.replaceChildren(el('div', 'vague', '还没有连接任何 AI，请先在“AI 助手”里连接'));
    return box;
  }

  // The technical details (for the AIs): folded away, shown only on request, read only.
  function renderTech(latest) {
    const o = latest && latest.outline;
    const has = Boolean(o) && (o.technical || o.modules.some(m => m.tech));
    show(ui.techBox, has);
    if (!has) return;
    show(ui.techBody, services.showTech);
    ui.techToggle.textContent = services.showTech ? '收起技术细节' : '查看技术细节（给 AI 看的，一般不用看）';
    const parts = [];
    if (o.technical) parts.push(el('div', 'tag', '整个项目'), el('pre', 'tech-text', o.technical));
    o.modules.forEach((m, i) => { if (m.tech) parts.push(el('div', 'tag', '模块 ' + (i + 1) + '：' + m.name), el('pre', 'tech-text', m.tech)); });
    ui.techBody.replaceChildren(...parts);
  }
  ui.techToggle.addEventListener('click', () => { services.showTech = !services.showTech; renderTech(services.outlineState.latest); });

  // ---- the work: tree, status, module details (super_agent/local_work.py) --------------------------------------------------------
  const STEP_WORDS = {
    write: { ok: '写好了', changes: '没过自动检查，退回修改', failed: '没完成', stopped: '停下了，这一步的改动没有保留', null: '正在写……' },
    review: { ok: '检查通过', changes: '发现问题，退回修改', recheck: '前后说法不一，请它再核对一遍', failed: '没完成', stopped: '停下了', null: '正在检查……' },
  };

  const clock = t => new Date(t * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  const dayTime = ms => new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  async function act(fn) {
    ui.outlineError.textContent = '';
    try { await fn(); } catch (error) { ui.outlineError.textContent = plainError(error); }
    await loadOutline();
    await refreshHeader();
  }

  async function refreshHeader() {
    services.state = await api.state();
    renderHeader();
  }

  function flushWorkLog() {
    services.workLogRaf = 0;
    if (ui.workLog.hidden) return;
    if (ui.workLog.textContent !== services.workLogBuffer) {
      ui.workLog.textContent = services.workLogBuffer;
      ui.workLog.scrollTop = ui.workLog.scrollHeight;
    }
  }
  function flushOutlineLog() {
    services.outlineLogRaf = 0;
    if (ui.outlineLog.hidden) return;
    if (ui.outlineLog.textContent !== services.outlineLogBuffer) {
      ui.outlineLog.textContent = services.outlineLogBuffer;
      ui.outlineLog.scrollTop = ui.outlineLog.scrollHeight;
    }
  }

  let elapsedTimer = null;
  function syncElapsedTimer() {
    const runs = services.workState && services.workState.live ? (services.workState.runs || (services.workState.running ? [services.workState.running] : [])) : [];
    const earliest = runs.map(r => r.started_at).filter(t => typeof t === 'number').sort((a, b) => a - b)[0];
    const tick = () => {
      const pill = $('work-elapsed');
      if (!pill || typeof earliest !== 'number') return;
      const words = window.Activity ? window.Activity.elapsedWords(Math.max(0, Date.now() / 1000 - earliest)) : '';
      if (words) pill.textContent = '已用 ' + words;
    };
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    if (typeof earliest === 'number') {
      tick();
      elapsedTimer = setInterval(tick, 1000);
    }
  }

  // ---- 折页: the request as a folding book (fold-book.js) ------------------------------------------------------------------------
  // The first sentence of what was asked names the page; the whole of it is on the 需求 leaf.
  function requestTitle(text) {
    const line = String(text || '').split('\n').map(x => x.trim()).find(Boolean) || '';
    const first = line.split(/[。！？!?；;]/)[0];
    return first.length > 34 ? first.slice(0, 33) + '…' : first;
  }
  const requestBook = window.FoldBook.mount($('request-book'), { onTurn: key => { if (key === 'done' || key === 'check' || key === 'work') placeStatus(); } });
  const bookSeals = new Map();   // request|seal -> is it on the paper; only one that comes while you watch is pressed in front of you
  function placeSeal(key, kind, on) {
    const id = services.current.id + '|' + kind, before = bookSeals.get(id), fresh = on && before === false;
    bookSeals.set(id, on);
    const slot = requestBook.page(key).querySelector('.leaf-stamp'), stands = Boolean(slot.firstChild);
    if (on !== stands || slot.dataset.request !== services.current.id) { slot.dataset.request = services.current.id; slot.replaceChildren(...(on ? [window.Seal.make(kind, { pressed: fresh })] : [])); }
    return fresh;
  }
  // which leaf the work itself is on
  function naturalLeaf(w) {
    if (!w) return 'plan';
    if (w.applied || w.finished) return 'done';
    if (w.modules.some(m => m.state === 'accepting' || m.state === 'failed')) return 'check';
    if (w.modules.every(m => m.done) && (w.decisions || []).some(c => c.going)) return 'check';
    return 'work';
  }
  // what is going on and its one button stand on the leaf the work is on
  function placeStatus() {
    if (!services.workState) return;
    const w = services.workState, page = requestBook.page(naturalLeaf(w)), head = page.querySelector('.leaf-head');
    // delivered with nothing left to decide: opening it comes first, where it went is the small print at the end
    const last = w.applied && w.github?.pr?.state !== 'open';
    if (last ? page.lastElementChild !== ui.workStatus : head.nextElementSibling !== ui.workStatus) { if (last) page.append(ui.workStatus); else head.after(ui.workStatus); }
  }
  function turnBook() {
    const s = services.outlineState, w = services.workState, latest = s && s.latest;
    if (!services.current || !s) return;
    placeStatus();
    const outline = latest && latest.outline, approved = Boolean(s.approval);
    const waits = w ? w.modules.filter(m => m.state === 'accepting' || m.state === 'failed').length + (w.decisions || []).filter(c => c.going).length : 0;
    const passed = Boolean(w) && !waits && w.modules.length > 0 && w.modules.every(m => m.done);
    const signed = placeSeal('plan', 'nuo', approved), checked = placeSeal('check', 'yan', passed), built = placeSeal('done', 'cheng', Boolean(w && w.applied));
    requestBook.set('ask', { words: '' });
    requestBook.set('plan', { seal: approved ? 'nuo' : null, words: outline ? outline.modules.length + ' 块' : s.running ? '在想' : '', ask: Boolean(latest) && !approved && !s.running });
    requestBook.set('work', { off: !w, beads: w ? w.modules.map(moduleKind) : null, words: w ? w.modules.filter(m => m.done).length + ' / ' + w.modules.length : '' });
    requestBook.set('check', { off: !w || (!waits && !passed), seal: passed ? 'yan' : null, words: waits ? waits + ' 件' : '', ask: waits > 0 });
    requestBook.set('done', { off: !w || !(w.applied || w.finished), seal: w && w.applied ? 'cheng' : null, ask: Boolean(w && w.finished && !w.applied) });
    const first = !requestBook.open || ui.outline.classList.contains('is-loading');
    requestBook.natural(naturalLeaf(w), { pause: !first && (signed || checked || built) ? 1300 : 0 });
    if (first) requestAnimationFrame(() => requestAnimationFrame(() => ui.outline.classList.remove('is-loading')));
    const crew = [...new Set((w ? w.modules : (outline && outline.modules) || []).flatMap(m => (m.dispatch ? [m.dispatch.write?.provider, m.dispatch.review?.provider] : [])).filter(Boolean))];
    $('outline-faces').replaceChildren(...crew.slice(0, 5).map(aiFace));
  }
  const FACE_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini', gemini: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM', minimax: 'MiniMax' };
  const aiFace = provider => window.AiFace.fill(el('span', 'sf-face'), provider);
  // 大纲页的转轮 (stage-dials.js): who does each stage, and, a module picked, who does that one
  const stageDials = window.StageDials.mount($('outline-dials'), { face: aiFace,
    proof: (folder, side, job) => { const m = services.outlineState?.latest?.outline.modules.find(x => x.folder === folder); return m ? proofOf(m, side, job) : null; },
    send: (request, ops) => api.turnOutline(request, ops),
    saved: () => loadOutline(),
    failed: error => { ui.outlineError.textContent = plainError(error); },
    picked: folder => {
      const at = (services.outlineState.dials || services.outlineState.latest.outline).modules.findIndex(m => m.folder === folder);
      services.boardPick = at < 0 ? null : at;
      renderOutline();
    },
    changed: () => { if (services.current && services.outlineState && services.outlineState.latest) renderOutline(); },
    redo: () => runPlanner('draft') });
  // who really does a module now: the drums know /model, /effort and a turn that is still being saved; without them, the outline
  function doneBy(m, side) {
    const now = stageDials.view()?.modules.find(x => x.folder === m.folder)?.[side];
    const job = now ? { provider: now.provider, model: now.model } : m.dispatch[side];
    const said = side === 'write' && !now ? writerLabel(m) : whoLabel(job);
    const word = now && { low: '低', medium: '中', high: '高', xhigh: '很高' }[now.effort];
    return { job, words: word ? said.replace(/思考强度 [^）· ]+/, '思考强度 ' + word) : said, effort: word ? effortOf('思考强度 ' + word) : effortOf(said) };
  }
  // moved here by how the AIs did in the person's own projects (track-record.js): said with the numbers, while that AI still does it
  function proofOf(m, side, job) {
    const move = services.outlineState?.moved?.[m.folder]?.[side];
    if (!move || move.to.provider !== job.provider || (move.to.model ?? null) !== (job.model ?? null)) return null;
    return window.ModuleFigure.proof(move, scoreKind(m.score_kind), nameOf(move.from.provider).replace(/（.*$/, ''));
  }
  const workLanes = window.WorkLanes.mount($('work-lanes'), { face: aiFace, onPick: index => pickModule(services.selected === index ? null : index) });
  // a module picked on a lane, in the office or in a list: its details open right under its lane, or, when it waits for you, on 验收
  function pickModule(index) {
    services.selected = index;
    services.userChose = true;
    renderWork();
    if (index === null) return;
    const m = services.workState.modules[index];
    const waits = m.state === 'accepting' || m.state === 'failed';
    requestBook.turn(waits ? 'check' : 'work', { user: true });
    requestAnimationFrame(() => (waits ? ui.detail : workLanes.row(index))?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' }));
  }
  // 成品: what it looks like, from the trial run's own screenshot
  function renderDoneShot(w) {
    const box = $('done-shot'), arts = Object.entries(w.artifacts || {}).filter(([, a]) => a && a.desktop && !a.blank);
    const src = (w.applied || w.finished) && arts.length ? arts.at(-1)[1].desktop : null;
    show(box, Boolean(src));
    if (!src || box.dataset.src === src) return;
    box.dataset.src = src;
    const b = el('button', 'done-shot-open'), img = el('img');
    b.type = 'button'; b.title = '点开放大'; img.src = src; img.alt = '做好的样子';
    b.append(img);
    b.addEventListener('click', () => openShot(src, '做好的样子'));
    box.replaceChildren(b);
  }

  // 过程回放 (request-scroll.js): the small scroll under the finished work, read again only when the ledger moved
  let storySeen = '';
  async function renderScroll(w) {
    const box = $('done-scroll'), flow = $('done-flow'), ready = Boolean((w.applied || w.finished) && !w.live), id = services.current.id;
    if (!ready) { show(box, false); show(flow, false); storySeen = ''; return; }
    const sig = [id, w.finished, w.applied, (w.tweaks || []).length, w.modules.map(m => m.steps?.[0]?.step ?? m.round).join()].join('|');
    if (sig === storySeen) return;
    storySeen = sig;
    try {
      const [story, stats] = await Promise.all([api.readStory(id), api.readFlow(id).catch(() => null)]);
      if (storySeen !== sig || services.current?.id !== id) return;
      show(box, Boolean(story));
      flow.textContent = stats?.words || '';
      if (stats?.canExport) flow.append(' ', button('导出流程报告', 'secondary small', async () => {
        try {
          const { saved } = await api.exportFlow(id);
          if (saved) showToast('流程报告已存为 ' + saved);
        } catch (error) { showToast(plainError(error)); }
      }));
      show(flow, Boolean(stats?.words));
      if (story) await window.RequestScroll.thumb(box, { story, title: requestTitle(services.current.text), onOpen: from => openScroll(id, requestTitle(services.requestsById.get(id)?.text || services.current?.text), { story, from }) });
    } catch { storySeen = ''; show(box, false); show(flow, false); }   // the finished work stays usable without its picture
  }
  async function openScroll(id, title, { story = null, from = null, play = false } = {}) {
    try {
      story ||= await api.readStory(id);
      const opened = story && await window.RequestScroll.open({ story, title, from, play, say: showToast, save: (kind, data) => api.saveStory(kind, data, title) });
      if (!opened) showToast('这条还没开工，没有可以回放的');
    } catch (error) { showToast(plainError(error)); }
  }
  // 「回放一下」「回放一下登录页」: the one named, else the one on the page, else the newest that was worked on
  function replayRequest(which) {
    const all = [...services.requestsById.values()].filter(r => r.work), newest = [...all].sort((a, b) => (b.work.started_at || 0) - (a.work.started_at || 0));
    const pick = which ? newest.find(r => String(r.text || '').includes(which)) : (services.current && !ui.outline.hidden && all.find(r => r.id === services.current.id)) || newest.find(r => r.work.applied) || newest[0];
    if (!pick) { showToast(which ? '没找到开工过的「' + which + '」' : '还没有开工过的需求可以回放'); return; }
    openScroll(pick.id, requestTitle(pick.text), { play: true });
  }

  function renderWork() {
    const w = services.workState;
    if (services.selected === null && !services.userChose) {
      const needs = w.modules.find(m => m.state === 'accepting' || m.state === 'failed');
      if (needs) services.selected = needs.index;
    }
    const done = w.modules.filter(m => m.done).length;
    const status = [];
    let main = null;
    const runs = w.runs || (w.running ? [w.running] : []);
    if (w.live) {
      const goal = el('div', 'goal', w.live.stopping ? '正在停下……' : w.live.final ? '都合在一起了，正在检查整个成品（第 ' + w.live.final.round + ' 轮，最多两轮）'
        : runs.length ? '正在做' : '正在准备……');
      const earliest = runs.map(r => r.started_at).filter(t => typeof t === 'number').sort((a, b) => a - b)[0];
      if (typeof earliest === 'number' && window.Activity) {
        const pill = el('span', 'elapsed-pill', '已用 ' + window.Activity.elapsedWords(Math.max(0, Date.now() / 1000 - earliest)));
        pill.id = 'work-elapsed';
        goal.append(pill);
      }
      status.push(goal);
      if (!w.live.stopping) main = button('停下', 'secondary', () => act(() => api.stopWork(services.current.id)));
    } else if (w.github && (w.finished || w.applied) && githubStatus(w, status)) {
      main = githubMain(w);
    } else if (w.applied) {
      status.push(el('div', 'goal', '✓ 全部完成，已经放进你的项目文件夹（' + w.applied_files.length + ' 个文件）。'));
      if (services.applyNote) status.push(el('div', 'note', services.applyNote));
      main = button('打开项目文件夹', 'secondary', () => openProjectFolder(services.state.project.folder, services.current.id, 'project', ui.outlineError));
    } else if (w.finished) {
      const tweak = (w.tweaks || []).find(t => !t.applied);
      status.push(el('div', 'goal', tweak ? '✓ 改好了：“' + tweak.text + '”' : '✓ 全部 ' + w.modules.length + ' 个模块都验收通过了。'),
        el('div', 'note', tweak ? '改动现在在软件自己的工作副本里，可以先在沙盒里试玩，满意再放进你的项目文件夹。'
          : '做好的东西现在在软件自己的工作副本里，可以先在沙盒里打开试试；放进项目文件夹前会列出改动的文件，再问你一次。'),
        link('打开做好的文件（工作副本）', () => openProjectFolder(services.state.project.folder, services.current.id, 'work', ui.outlineError)));
      const pBar = previewBar(services.current.id, null, null, w.previewOpener);
      if (pBar) status.push(pBar);
      const spent = costBlock(w);
      if (spent) status.push(spent);
      main = button('放进我的项目文件夹', 'primary', () => act(async () => {
        const result = await api.applyWork(services.current.id);
        if (result.applied) {
          services.workLogBuffer = '';
          ui.workLog.textContent = '';
          services.applyNote = result.auto ? '这次按你的习惯自动放行，没有再问你（可以在「设置 → 点头」里撤销）。'
            : result.learned ? '你已经连续 ' + PERMIT_LEARN_AFTER + ' 次同意「' + result.learned + '」，这个项目以后自动放行。不想这样可以在「设置 → 点头」里撤销。' : '';
        }
      }));
    } else {
      const waiting = w.modules.find(m => m.state === 'accepting');
      const blocked = w.modules.find(m => m.state === 'failed');
      const going = (w.decisions || []).filter(c => c.going);
      const confirm = !waiting && !blocked && going.length && w.modules.every(m => m.done);
      const ended = w.grant.ended === 'expired' ? '2 小时到了，已停下。' : w.grant.ended ? '已停下。' : '';
      status.push(el('div', 'goal', waiting ? '模块 ' + (waiting.index + 1) + '「' + waiting.name + '」等你验收。'
        : blocked ? '模块 ' + (blocked.index + 1) + '「' + blocked.name + '」需要你看一下。'
          : confirm ? '都做完了。有 ' + going.length + ' 个决定是按推荐先做的，确认后就能放进项目。'
            : ended + '已完成 ' + done + ' / ' + w.modules.length + ' 个模块。'));
      if (confirm) main = button('都按推荐', 'primary', () => act(() => api.answerRecommended(services.current.id)));
      else if (!waiting && !blocked) main = button('继续做', 'primary', () => act(() => api.continueWork(services.current.id)));
    }
    if (w.finished && !w.applied && w.degraded_review) status.unshift(el('strong', 'delivery-goal', window.Friendly.reviewNotice(w)));
    const weak = w.finished && !w.applied && !w.live ? weakBlock(w) : null;   // once applied it is on the delivery card
    if (weak) status.splice(Math.min(2, status.length), 0, weak);
    const row = el('div', 'status-row');
    const words = el('div', 'status-words');
    if (naturalLeaf(w) === 'work') {
      const percent = el('div', 'work-percent', (w.modules.length ? Math.round(done * 100 / w.modules.length) : 0) + '%');
      percent.setAttribute('role', 'progressbar'); percent.setAttribute('aria-label', '进度');
      percent.setAttribute('aria-valuemin', '0'); percent.setAttribute('aria-valuemax', String(w.modules.length)); percent.setAttribute('aria-valuenow', String(done));
      row.append(percent);
    }
    words.append(...status);
    row.append(words);
    if (main) row.append(main);
    if (w.live) row.append(link(ui.workLog.hidden ? '查看过程' : '收起过程', () => {
      ui.workLog.hidden = !ui.workLog.hidden;
      if (!ui.workLog.hidden) flushWorkLog();
      renderWork();
    }));
    const scope = scopeWords(w) + (w.others ? ' · 另外还有 ' + w.others + ' 条需求在同时做' : '');
    const progressNote = el('div', 'note work-scope', scope.replace(/^ · /, ''));
    if (w.defer_person && !w.finished) {
      const pill = el('span', 'defer-pill');
      pill.append(document.createTextNode('省心托管中 · 途中免打断 '), link('改为逐项验收', () => act(() => api.setDeferPerson(services.current.id, false, false))));
      progressNote.append(pill);
    }
    ui.workStatus.replaceChildren(row, ...(progressNote.childNodes.length && progressNote.textContent ? [progressNote] : []));
    workLanes.update(services.current.id, w, { selected: services.selected, elapsed: run => (run && typeof run.started_at === 'number' && window.Activity ? window.Activity.elapsedWords(Math.max(0, Date.now() / 1000 - run.started_at)) : '') });
    renderDoneShot(w);
    renderScroll(w);
    syncElapsedTimer();
    renderAttention();
    renderDelivery(w);
    renderDecisions();
    renderWorkTeam();
    renderOffice();
    renderDetail();
    turnBook();
  }

  // A project on GitHub: the finished work goes up as a pull request by itself; 「合并」 is the one step that is the user's.
  // Fills status and returns true when it has something to say (else the usual words are shown).
  const prFeedbackViews = new Map();
  function reviewFeedback(w) {
    const host = el('div'), request = services.current.id, key = request + ':' + w.github.pr.head;
    let entry = prFeedbackViews.get(key);
    if (!entry || entry.until < Date.now()) {
      entry = { until:Date.now()+60000, result:api.githubFeedback(request) };
      prFeedbackViews.set(key,entry);
    }
    entry.result.then(view => {
      if (!view) return;
      if (view.wait) host.append(el('div','note',view.wait));
      for (const item of view.items) {
        const row=el('div','actions'), pick=document.createElement('select');
        row.append(el('span','note',(item.kind === 'check' ? '检查未通过 · ' : '审查意见 · ')+item.text+
          (item.path ? '（'+item.path+(item.line ? ' 第 '+item.line+' 行' : '')+'）' : '')));
        if (item.blocked) { host.append(row); continue; }
        if (item.module === null) {
          pick.setAttribute('aria-label','交给哪个模块'); pick.add(new Option('选负责的模块',''));
          w.modules.forEach(m=>pick.add(new Option(m.name,m.index))); row.append(pick);
        }
        const module=w.modules.find(m=>m.index===item.module);
        const send=button(module ? '交回「'+module.name+'」修改' : '交回修改','secondary small',()=>act(async()=>{
          send.disabled=true;
          try { await api.githubReturnFeedback(request,item.key,module ? module.index : Number(pick.value)); }
          finally { prFeedbackViews.delete(key); }
        }));
        if (!module) { send.disabled=!pick.value; pick.onchange=()=>{send.disabled=!pick.value;}; }
        row.append(send); host.append(row);
      }
    }).catch(()=>host.append(el('div','note','暂时读不到 GitHub 的检查和意见')));
    return host;
  }

  function githubStatus(w, status) {
    const pr = w.github.pr;
    const repo = w.github.link.owner + '/' + w.github.link.repo;
    const files = pr && pr.files ? pr.files.length : 0;
    if (w.github.delivering) {
      status.push(el('div', 'goal', '✓ 全部做好了，正在放到 GitHub 上……'), el('div', 'note', '会在 ' + repo + ' 上开一个合并请求，主分支先不动。'));
    } else if (pr && pr.state === 'open' && w.applied) {
      status.push(el('div', 'goal', '✓ 全部做好了，已在 GitHub 上开好合并请求 #' + pr.number + '（' + files + ' 个文件）。'),
        el('div', 'note', '看一眼改动，没问题就点「合并」；合并后电脑上的项目文件夹也会跟着更新。'),
        link('在 GitHub 上看改动', () => api.githubOpen(services.current.id).catch(() => {})));
      status.push(reviewFeedback(w));
      const pBar = previewBar(services.current.id, null, null, w.previewOpener);
      if (pBar) status.push(pBar);
    } else if (pr && pr.state === 'merged' && w.applied) {
      status.push(el('div', 'goal', '✓ 已合并进 GitHub 上的「' + w.github.link.branch + '」。'),
        el('div', 'note', pr.synced === false ? (pr.syncWords || '电脑上的项目文件夹没能自动更新。') : '电脑上的项目文件夹也更新好了。'),
        link('在 GitHub 上看', () => api.githubOpen(services.current.id).catch(() => {})));
    } else if (pr && pr.state === 'empty' && w.applied) {
      status.push(el('div', 'goal', '✓ 全部做好了。这次没有需要放到 GitHub 上的改动。'));
    } else if (pr && pr.state === 'closed') {
      status.push(el('div', 'goal', 'GitHub 上的合并请求 #' + pr.number + ' 被关掉了，改动没有合并。'),
        el('div', 'note', '想要的话可以重新提交一次。'));
    } else if (w.finished && !w.applied) {
      status.push(el('div', 'goal', '✓ 全部 ' + w.modules.length + ' 个模块都验收通过了。'),
        el('div', 'note', pr && pr.error ? '放到 GitHub 上没有成功：' + pr.error : '还没放到 GitHub 上。'));
    } else return false;
    if (pr && pr.left && pr.left.length) {
      status.push(el('div', 'note', '有 ' + pr.left.length + ' 个文件留在电脑上没上传：' + pr.left.slice(0, 3).map(l => l.path + '（' + l.why + '）').join('、')));
    }
    return true;
  }
  function githubMain(w) {
    const pr = w.github.pr;
    if (w.github.delivering) return null;
    if (pr && pr.state === 'open' && w.applied) {
      return button('合并', 'primary', () => act(async () => { await api.githubMerge(services.current.id); }));
    }
    if (pr && pr.state === 'merged' && w.applied) {
      return button('打开项目文件夹', 'secondary', () => openProjectFolder(services.state.project.folder, services.current.id, 'project', ui.outlineError));
    }
    if ((w.finished && !w.applied) || (pr && pr.state === 'closed')) {
      return button(pr && (pr.error || pr.state === 'closed') ? '再提交一次' : '提交到 GitHub', 'primary', () => act(async () => { await api.githubDeliver(services.current.id); }));
    }
    return null;
  }

  // How far the approval behind this work reaches (the scope the user picked when starting it).
  function scopeWords(w) {
    if (w.permit) {
      if (w.permit.kind === 'project') return ' · 已批准：这个项目到 ' + dayTime(w.permit.until) + '，期间不再问';
      if (w.permit.kind === 'request') return ' · 已批准：这条需求做完为止';
    }
    if (w.grant.active && w.grant.expires_at) return ' · 这次批准到 ' + clock(w.grant.expires_at);
    return '';
  }

  // 决定卡片 that went on as recommended (docs/desktop-decision-cards.md): the work did not stop for them; each option says what
  // happens, the recommended one is marked, and any other option first asks one sentence of why. What is typed stays across redraws.
  // One at a time, like turning over a hand of cards: the picture of it on the left, the question and its ways out on the right; answered,
  // it is stamped 检讫 and the next one slides in. The pips above go back and forth.
  const cardDrafts = new Map();
  let cardAt = 0, cardStamped = null;
  function goingCard(c, at, all) {
    const request = services.current.id, key = request + '|' + c.number;
    const box = el('div', 'decision-card going check-card');
    const art = services.workState.artifacts && services.workState.artifacts[String(c.module)];
    if (art && !art.blank && (art.desktop || art.mobile)) {
      const src = art.desktop || art.mobile, shot = el('button', 'check-shot'), img = el('img');
      shot.type = 'button'; shot.title = '点开放大'; img.src = src; img.alt = '「' + (services.workState.modules[c.module]?.name || '') + '」的样子';
      shot.append(img); shot.addEventListener('click', () => openShot(src, img.alt)); box.append(shot);
      box.classList.add('has-shot');
    }
    const side = el('div', 'check-side');
    if (all > 1) {
      const pips = el('div', 'check-pips');
      for (let i = 0; i < all; i++) {
        const pip = el('button', 'check-pip' + (i === at ? ' on' : ''));
        pip.type = 'button'; pip.setAttribute('aria-label', '第 ' + (i + 1) + ' 件，共 ' + all + ' 件'); if (i === at) pip.setAttribute('aria-current', 'true');
        pip.addEventListener('click', () => { cardAt = i; renderDecisions(); });
        pips.append(pip);
      }
      side.append(pips);
    }
    side.append(el('div', 'question', c.question), el('div', 'evidence', c.why));
    const answer = async (choice, text, row) => {
      await api.answerDecision(request, c.number, choice, text);
      cardDrafts.delete(key);
      row.classList.add('is-chosen');
      if (choice === 0 && !reducedMotion() && services.current?.id === request && box.isConnected) {
        const mark = window.Seal.make('yan', { pressed: true });
        mark.classList.add('check-mark'); box.append(mark);
        cardStamped = key;   // a redraw while the seal is still wet waits for it
        await new Promise(done => setTimeout(done, 1050));
        cardStamped = null;
      }
    };
    const draft = cardDrafts.get(key);
    c.options.forEach((o, i) => {
      const best = i === c.recommended, row = el('div', 'check-option' + (best ? ' recommended' : ''));
      const pick = el('button', 'check-pick');
      pick.type = 'button';
      const name = el('b', null, o.label);
      if (best) name.append(el('i', null, '推荐'));
      pick.append(name, el('span', 'consequence', o.consequence));
      pick.addEventListener('click', () => {
        if (i === 0) return act(() => answer(0, null, row));
        const text = (cardDrafts.get(key)?.text || '').trim();
        if (cardDrafts.get(key)?.choice !== i || !text) { cardDrafts.set(key, { choice: i, text: cardDrafts.get(key)?.text || '' }); renderDecisions(); ui.decisions.querySelector('.check-why input')?.focus(); return; }
        act(() => answer(i, text, row));
      });
      row.append(pick);
      if (draft && draft.choice === i) {
        const line = el('div', 'check-why'), why = document.createElement('input');
        why.placeholder = '哪里不行？说一句就好';
        why.maxLength = 500;
        why.value = draft.text;
        why.dataset.draftKey = 'card:' + key;
        why.setAttribute('aria-label', '哪里不行');
        const send = button('退回去改', 'primary small', () => pick.click(), !draft.text.trim());
        why.addEventListener('input', () => { draft.text = why.value; send.disabled = !why.value.trim(); });
        why.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) send.click(); });
        line.append(why, send);
        row.append(line);
      }
      side.append(row);
    });
    box.append(side);
    return box;
  }

  // What waits for the user, besides the module shown below: the cards one at a time, then each module that waits as one line.
  function renderDecisions() {
    if (cardStamped) return;
    const waiting = services.workState.modules.filter(m => (m.state === 'accepting' || m.state === 'failed') && m.index !== services.selected);
    const allAccepting = services.workState.modules.filter(m => m.state === 'accepting');
    const going = (services.workState.decisions || []).filter(c => c.going);
    show(ui.decisions, waiting.length > 0 || going.length > 0);
    if (!waiting.length && !going.length) { ui.decisions.replaceChildren(); return; }
    cardAt = Math.max(0, Math.min(cardAt, going.length - 1));
    const head = el('div', 'decisions-head');
    head.append(el('div', 'note', going.length ? '先按推荐做下去了，还没放进项目，随时可以改' : '还有 ' + waiting.length + ' 处等你决定'));
    const all = !waiting.length && !allAccepting.length && services.workState.modules.every(m => m.done);   // then the page's own button says it
    if (going.length >= 2 && !all) head.append(button('都按推荐（' + going.length + ' 个）', 'secondary small', () => act(() => api.answerRecommended(services.current.id))));
    if (allAccepting.length >= 2) {
      head.append(button('全部待验收一键通过（' + allAccepting.length + ' 个模块）', 'primary small', () => act(() => api.decideAll(services.current.id, null))));
    }
    const shown = going.length ? services.current.id + '|' + going[cardAt].number : '';
    const card = going.length ? goingCard(going[cardAt], cardAt, going.length) : null;
    if (card && ui.decisions.dataset.card !== shown) card.classList.add('is-in');   // a new card slides in; the same one redrawn stays put
    ui.decisions.dataset.card = shown;
    const typing = document.activeElement?.closest?.('.check-why') ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    ui.decisions.replaceChildren(...(all ? [] : [head]), ...(card ? [card] : []), ...waiting.map(m => {
      const b = el('button', 'decision-link ' + m.state);
      b.append(el('span', 'name', '模块 ' + (m.index + 1) + '「' + m.name + '」'), el('span', 'what', m.state === 'accepting' ? '等你验收' : '需要你看一下'));
      b.addEventListener('click', () => pickModule(m.index));
      return b;
    }));
    const why = typing && ui.decisions.querySelector('.check-why input');
    if (why) { why.focus({ preventScroll: true }); why.setSelectionRange(...typing); }
  }

  // ---- the right panel: the progress tree, with the AIs at work drawn as birds on the module they work on ----------------------
  const moduleKind = m => m.done ? 'done' : m.state === 'accepting' ? 'accepting' : m.state === 'failed' ? 'failed' : m.working ? 'working' : 'todo';
  const AI_COLOURS = { claude: '#d97757', codex: '#10a37f', antigravity: 'var(--ai-antigravity, #4285f4)', deepseek: 'var(--ai-deepseek, #7c5cff)', kimi: 'var(--ai-kimi, #5b6b8a)', grok: '#5a554e', glm: 'var(--ai-glm, #2e6fd8)' };
  const SVG = 'http://www.w3.org/2000/svg';
  // Every AI is drawn as a little pixel figure that acts out a routine while it works (mascots.js).
  const mascotPicture = provider => window.Mascots.picture(provider);
  // ---- the meeting room while the request is planned (building.js): the planning AI, the critics, the experts, the project assistant ----
  // While the request is being planned it is one meeting room (on the planning card); once the work starts, the building sits on the
  // request's page under the status. A click on a room opens that module below; a click on someone says what they do.
  const officeHost = el('div', 'office-host');
  let meetingRoom = null;
  function officeExperts() {
    const outlineRoles = (services.outlineState && services.outlineState.latest && services.outlineState.latest.outline && services.outlineState.latest.outline.roles) || [];
    return [...new Set(outlineRoles.map(r => r.name).concat((services.floorsData.lobby || [])).filter(Boolean))];
  }
  function officeInfo(f) {
    const head = el('div', 'office-pop-head'), pop = el('div', 'office-pop');
    head.append(el('span', 'name', f.name), link('关上', () => meetingRoom.unpick()));
    const role = f.expert && [...(services.outlineState?.latest?.outline?.roles || []), ...(services.state.customRoles || [])].find(x => x.name === f.name);
    pop.append(head, el('div', 'member-duty', role && role.summary ? '负责：' + role.summary : f.text));
    if (strengthsOf(f.provider)) pop.append(el('div', 'note office-pop-strengths', '擅长：' + strengthsOf(f.provider)));
    return [pop];
  }
  function renderOffice() {
    const s = services.outlineState;
    const planningNow = Boolean(services.current && s && s.running && !services.workState && (s.progress?.kind !== 'critique' && (s.progress || /规划|整理|细化/.test(ui.outlineRunningText.textContent))));
    if (!planningNow || !window.Building) { officeHost.remove(); return; }
    meetingRoom ||= window.Building.mount(officeHost, { picture: mascotPicture, info: officeInfo });
    if (officeHost.parentNode !== ui.outlineRunning) ui.outlineRunning.append(officeHost);
    meetingRoom.update({ planner: s.planner, critics: autoCritics(s.planner), experts: officeExperts(), assistant: services.projectHub?.coordinatorJob?.provider });
  }

  // When a module waits for the user, the card shows only what to do: the pending checks, each with how to try it and two buttons.
  // Everything else (who does it, folders, every check, the parts, the history) folds into 「更多细节」, which stays open once opened.
  let moreOpen = false;
  function criteriaList(m, only) {
    const crit = el('ul', 'crit accept');
    const request = services.current.id;
    // Several criteria waiting at once: reasons are collected per criterion and sent back together, in one round for the AI.
    const pending = m.state === 'accepting' ? m.criteria.filter(c => c.result === 'pending') : [];
    const batch = pending.length > 1;
    const step = m.steps.length ? m.steps[m.steps.length - 1].step_no : null;
    const key = request + '|' + m.index;
    let draft = reviewDrafts.get(key);
    if (!pending.length || !draft || draft.step !== step) { reviewDrafts.delete(key); draft = null; }
    if (pending.length && !draft) reviewDrafts.set(key, draft = { step, notes: new Map() });
    let footer = null;
    const sendAll = () => act(async () => {
      const decisions = pending.filter(c => (draft.notes.get(c.index) || '').trim())
        .map(c => ({ criterion: c.index, passed: false, reason: draft.notes.get(c.index) }));
      await api.submitFeedback(request, m.index, step, decisions);
      reviewDrafts.delete(key);
    });
    const refreshFooter = () => {
      if (!footer) return;
      const n = [...draft.notes.values()].filter(v => v.trim()).length;
      footer.replaceChildren(n
        ? button('一起提交 ' + n + ' 条修改意见', 'primary', sendAll)
        : button('确认这 ' + pending.length + ' 项都通过', 'secondary', () => act(async () => {
          await api.submitFeedback(request, m.index, step, pending.map(c => ({ criterion: c.index, passed: true })));
          reviewDrafts.delete(key);
        })));
    };
    for (const c of m.criteria) {
      if (only && !only(c)) continue;
      const li = el('li');
      li.dataset.criterion = String(c.index);
      li.append(el('span', null, c.index + '. ' + c.text), el('span', 'how', CHECKS[c.check]));
      if (c.result === 'pass') {
        li.append(el('span', 'result pass', c.decided_by === 'user' ? '✓ 你验收通过' : '✓ 通过'));
        if (c.evidence && c.decided_by === 'ai') li.append(el('div', 'evidence', '检查的 AI：' + c.evidence));
      } else if (c.result === 'fail') {
        li.append(el('span', 'result fail', '✗ 你说不行：' + (c.reason || '')));
      } else if (c.result === 'pending') {
        li.append(el('span', 'result wait', '等你验收'));
        if (c.evidence) li.append(el('div', 'evidence', '怎么试：' + c.evidence));
        // 通过 is one click; 不通过 first opens a box for the reason, the second click sends it (with several waiting: all reasons at once).
        // What is typed stays across redraws (the draft, per version), as does an opened box.
        const why = document.createElement('input');
        why.placeholder = '哪里不行？说一句就好';
        why.maxLength = 500;
        why.setAttribute('aria-label', '验收标准 ' + c.index + ' 哪里不行');
        why.dataset.draftKey = 'why:' + key + '|' + c.index;
        why.value = (draft && draft.notes.get(c.index)) || '';
        why.hidden = !(draft && draft.notes.has(c.index));
        if (draft) why.addEventListener('input', () => { draft.notes.set(c.index, why.value); refreshFooter(); });
        const row = el('div', 'decide');
        const no = button('不通过', 'secondary', () => {
          if (why.hidden) { why.hidden = false; if (draft) draft.notes.set(c.index, why.value); why.focus(); return; }
          if (draft && why.value.trim()) sendAll();
          else act(() => api.decide(request, m.index, c.index, false, why.value));   // says what is missing
        });
        why.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) no.click(); });
        row.append(button('通过', 'primary', () => act(() => api.decide(request, m.index, c.index, true))), no, why);
        li.append(row);
      } else {
        li.append(el('span', 'result none', '还没检查'));
      }
      crit.append(li);
    }
    if (!batch || !crit.querySelector('.decide')) return crit;
    const box = el('div', 'crit-box');
    footer = el('div', 'decide batch');
    refreshFooter();
    box.append(crit, footer);
    return box;
  }

  function handoffChoices() {
    const out = [];
    if (services.agentList && services.agentList.length) {
      for (const a of services.agentList) {
        for (const mod of a.models || [{ model: null, label: '默认模型' }]) {
          out.push({ provider: a.id, model: mod.model, label: a.name + ' · ' + (mod.label || (mod.model === null ? '默认模型' : mod.model)) });
        }
      }
      return out;
    }
    for (const p of (services.state.providers || []).filter(x => x.chosen && x.ready)) {
      out.push({ provider: p.id, model: null, label: p.name + ' · 默认模型' });
    }
    return out;
  }

  // 开工后换人: who does this module from its next step on, when it is no longer who it was handed to, and the way to the drums
  function turnedLine(m) {
    if (m.done || !services.outlineState?.dials || services.outlineState.dials.over) return [];
    const now = services.outlineState.dials.modules[m.index], line = el('div', 'who-does');
    if (now && ['write', 'review'].some(s => now[s].provider !== m.dispatch[s].provider || now[s].model !== (m.dispatch[s].model ?? null))) {
      line.append('从下一步起：' + whoLabel(now.write) + ' 写，' + whoLabel(now.review) + ' 检查 ');
    }
    line.append(link('换人', () => { services.boardPick = m.index; renderOutline(); requestBook.turn('plan', { user: true }); }));
    return [line];
  }

  function renderDetail() {
    const m = services.selected === null ? null : services.workState.modules[services.selected];
    show(ui.detail, Boolean(m));
    if (!m) return;
    const request = services.current.id;
    const hadFocus = document.activeElement && ui.detail.contains(document.activeElement)
      ? { key: document.activeElement.dataset && document.activeElement.dataset.draftKey,
        start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
    const deciding = m.state === 'accepting' || m.state === 'failed';
    ui.detail.classList.toggle('decision', deciding);
    const lane = workLanes.row(m.index);
    if (deciding ? ui.detail.previousElementSibling !== ui.decisions : lane && ui.detail.previousElementSibling !== lane) (deciding ? ui.decisions : lane).after(ui.detail);
    const parts = [];
    if (deciding) parts.push(el('div', 'decision-banner', m.state === 'accepting' ? '需要你决定：验收这个模块' : '需要你决定：这个模块没做成'));
    const asked = m.state === 'accepting' && (services.workState.decisions || []).find(c => c.module === m.index && c.status === 'waiting');
    if (asked) parts.push(el('div', 'note decision-hint', '推荐「' + asked.options[asked.recommended].label + '」：' + asked.why));
    parts.push(el('h3', null, '模块 ' + (m.index + 1) + '：' + m.name), el('div', 'text', m.what));
    const facts = [
      ...(m.added ? [el('div', 'note', '大纲漏了它，' + (m.added.by ? '做「' + m.added.by + '」时' : '看整个成品时') + '发现后自己补上的：' + m.added.why)] : []),
      el('div', 'who-does', (m.added ? '补上时' : '开工时') + '分给：' + writerLabel(m) + (m.roles && m.roles.write ? '（按角色「' + m.roles.write + '」）' : '') +
        ' 写，' + whoLabel(m.dispatch.review) + (m.roles && m.roles.review ? '（按角色「' + m.roles.review + '」）' : '') + ' 检查'),
      ...turnedLine(m),
      ...(m.folder ? [el('div', 'folder', '文件夹：modules/' + m.folder + '/')] : []),
      ...(m.after && m.after.length ? [el('div', 'after', '要等「' + m.after.join('」「') + '」先做完')] : []),
      ...(!m.done && m.waiting_for && m.waiting_for.length ? [el('div', 'note', '现在在等「' + m.waiting_for.join('」「') + '」做完，做完后自动接着做。')] : []),
      ...(m.extras && m.extras.length ? [el('div', 'who-does', '新岗位：' + m.extras.map(x => '「' + x.name + '」' + (x.kind === 'act' ? '补充' : '也检查') +
        '（' + whoLabel(x) + '）').join('，'))] : []),
      ...(m.rescuer && m.failovers > 0 && !m.rescues ? [el('div', 'who-does rescue-line', '原 AI 连续出错，已自动切换由 ' + whoLabel(m.rescuer) + ' 接管（未打扰你）')]
        : m.rescuer ? [el('div', 'who-does rescue-line', '检查连着几轮没过，' + (m.rescuer.provider === m.dispatch.write.provider ? '让 ' + nameOf(m.rescuer.provider) + ' 换个思路重做'
          : '换 ' + whoLabel(m.rescuer) + ' 换个思路来修') + '（第 ' + Math.min(m.rescues, 2) + ' / 2 次）')] : []),
      ...(m.rescue_reviewer ? [el('div', 'who-does rescue-line', '原检查 AI 连续出错，已自动切换由 ' + whoLabel(m.rescue_reviewer) + ' 检查（未打扰你）')] : []),
      ...(m.tweak ? [el('div', 'who-does', '你说：“' + m.tweak + '”，' + nameOf((m.rescuer || m.dispatch.write).provider) + ' 正在照这句话改')] : []),
      el('div', 'note', '现在：' + (m.stage || (m.working ? '正在做' : m.plain)) + (m.round > 1 ? ' · 第 ' + m.round + ' 轮' : ''))];
    let retry = null;
    if (m.state === 'failed') {
      retry = el('div', 'form');
      const request = services.current.id;
      const rKey = request + '|' + m.index;
      const savedRetry = retryDrafts.get(rKey) || { note: '', handoff: '' };
      const note = document.createElement('textarea');
      note.rows = 2;
      note.value = savedRetry.note;
      note.dataset.draftKey = 'retry:' + rKey;
      const asking = Boolean(m.rescues) && /换思路修了/.test(m.reason || '');
      note.placeholder = asking ? (m.question ? '在这里回答一句，比如“可以”或“不行，要……”' : '说说你想要它怎么做（不说也行）') : '想对写代码的 AI 补充点什么？（可以不填）';
      note.addEventListener('input', () => { retryDrafts.set(rKey, { ...savedRetry, note: note.value, handoff: handoffSelect ? handoffSelect.value : '' }); });
      const choices = handoffChoices();
      let handoffSelect = null;
      let handoffRow = null;
      if (choices.length > 1) {
        handoffRow = el('label', 'handoff-row');
        handoffSelect = document.createElement('select');
        handoffSelect.setAttribute('aria-label', '改派给别的 AI 接手');
        const curWriter = m.rescuer || m.dispatch.write;
        handoffSelect.append(new Option('保持原 AI（' + whoLabel(curWriter) + '）', ''));
        for (const ch of choices) {
          handoffSelect.append(new Option('改派给：' + ch.label, JSON.stringify({ provider: ch.provider, model: ch.model })));
        }
        if ([...handoffSelect.options].some(o => o.value === savedRetry.handoff)) handoffSelect.value = savedRetry.handoff;
        handoffSelect.addEventListener('change', () => { retryDrafts.set(rKey, { note: note.value, handoff: handoffSelect.value }); });
        handoffRow.append(el('span', null, '接手 AI：'), handoffSelect);
      }
      const last = [...m.steps].reverse().find(st => st.outcome === 'failed');
      const moreFields = [...(asking ? [] : [note]), ...(handoffRow ? [handoffRow] : [])];   // under 「···」, unless it asked something
      if (asking) note.className = 'trouble-answer';
      const card = troubleCard(m.reason || '这一步没做成', {
        provider: last ? last.provider : m.dispatch.write.provider, request, module: m.index, always: true,
        field: asking ? note : null, more: moreFields, own: () => Boolean(note.value.trim() || handoffSelect?.value),
        retry: async () => {
          const pickedHandoff = handoffSelect && handoffSelect.value ? JSON.parse(handoffSelect.value) : null;
          retryDrafts.delete(rKey);
          await api.retryModule(request, m.index, note.value, pickedHandoff);
          if (pickedHandoff) showToast('已改派给 ' + nameOf(pickedHandoff.provider) + ' 接手');
          if (services.current && services.current.id === request) { await loadOutline(); await refreshHeader(); }
        },
      });
      retry.append(card);
    }
    const dev = developmentDetails(m);
    let steps = null;
    if (m.steps.length) {
      steps = el('ol', 'steps');
      for (const st of m.steps) {
        const li = el('li');
        const ran = st.provider === 'claude' && { low: '低', medium: '中', high: '高', xhigh: '很高' }[st.effort];   // what it was really told
        const who = nameOf(st.provider) + ' · ' + (ran ? modelLabel(st.provider, st.model).replace(/思考强度 .+$/, '思考强度 ' + ran) : modelLabel(st.provider, st.model));
        const doing = st.role ? '「' + st.role + '」' + (st.extra === 'act' ? '补充' : '检查') : st.kind === 'write' ? '写代码' : '检查';
        const filesNote = st.file_count ? ' · 改了 ' + st.file_count + ' 个文件' : '';
        li.append(el('span', 'when', clock(st.started_at)), el('span', null, '第 ' + st.round + ' 轮 · ' + doing +
          '（' + who + '）：' + STEP_WORDS[st.kind][String(st.outcome)] + filesNote));
        if (st.summary) li.append(el('div', 'evidence', st.summary));
        steps.append(li);
      }
    }
    const art = artifactBox(m);
    const modPreview = m.commit && !services.workState.applied ? previewBar(services.current.id, m.index, null, null, { compact: true }) : null;
    const race = arenaBox(m);
    if (m.professional) parts.push(window.ProfessionalView.report(m.professional, {
      part: 'module', index: m.index, openPr: () => api.githubOpen(request), read: (...args) => api.reportDiff(request, ...args),
    }));
    const cex = counterexampleBox(m);
    if (deciding) {
      if (art) parts.push(art);
      if (cex) parts.push(cex);
      if (modPreview) parts.push(modPreview);
      if (race) parts.push(race);
      if (retry) parts.push(retry);
      const pending = m.criteria.filter(c => c.result === 'pending');
      if (pending.length) {
        const bar = el('div', 'batch-bar');   // passing several at once is under the list (criteriaList), with their reasons
        bar.append(button('剩余全部交给 AI 托管做完', 'secondary small', () => act(async () => {
          await api.setDeferPerson(services.current.id, true, true);
          showToast('已交给 AI 托管做完剩余模块，全部做好后统一试看');
        })));
        parts.push(bar, criteriaList(m, c => c.result === 'pending'));
      }
      const passed = m.criteria.filter(c => c.result === 'pass').length;
      if (passed) parts.push(el('div', 'passed-note', '✓ 另外 ' + passed + ' 条已经检查通过'));
      const more = document.createElement('details');
      more.className = 'more';
      more.open = moreOpen;
      more.addEventListener('toggle', () => { moreOpen = more.open; });
      more.append(el('summary', null, '更多细节'), ...facts, el('div', 'tag', '验收标准'), criteriaList(m, c => c.result !== 'pending'), dev,
        ...(steps ? [el('div', 'tag', '过程'), steps] : []));
      parts.push(more);
    } else {
      const talk = (services.workState.messages || []).some(x => x.from === m.index || x.to === m.index);
      parts.push(...facts, ...(art ? [art] : []), ...(cex ? [cex] : []), ...(modPreview ? [modPreview] : []), ...(race ? [race] : []), dev, el('div', 'tag', '验收标准'), criteriaList(m),
        ...(talk ? [el('div', 'tag', '和别的模块的消息'), messageList(services.workState.messages, m.index)] : []),
        ...(steps ? [el('div', 'tag', '过程'), steps] : []));
    }
    if (m.done) parts.push(shareBox(m));
    ui.detail.replaceChildren(...parts);
    if (hadFocus && hadFocus.key) {
      const next = ui.detail.querySelector('[data-draft-key="' + hadFocus.key + '"]');
      if (next && !next.hidden) {
        next.focus();
        if (typeof hadFocus.start === 'number' && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(hadFocus.start, hadFocus.end); } catch { /* ignore */ }
        }
      }
    }
  }

  // Development details: what the module consists of (as the writing AI reported it, each part with its file and lines; a click
  // opens the code), or, before it is written, what it is planned to consist of.
  function diffStatsOf(m) {
    let added = 0, removed = 0;
    const raw = m.professional?.diff || '';
    if (raw) {
      for (const line of String(raw).split('\n')) {
        if (line.startsWith('+++') || line.startsWith('---')) continue;
        if (line.startsWith('+')) added++;
        else if (line.startsWith('-')) removed++;
      }
    } else if (Array.isArray(m.parts)) {
      for (const p of m.parts) {
        const s = Number(p.start) || 0, e = Number(p.end) || s;
        if (e >= s && e > 0) added += (e - s + 1);
      }
    }
    return { added, removed };
  }
  function developmentDetails(m) {
    const box = el('div', 'dev');
    if (m.parts && m.parts.length) {
      box.append(el('div', 'tag', m.done ? '功能组成（点开看代码）' : '功能组成（最近写好的版本，点开看代码）'));
      const card = el('div', 'diff-summary-card');
      const files = new Set(m.parts.map(p => p.file).filter(Boolean));
      const fileCount = files.size || m.parts.length;
      const stats = diffStatsOf(m);
      const head = el('div', 'diff-card-head');
      const title = el('span', 'diff-card-title');
      if (window.Icon) title.append(window.Icon('file-diff'));
      title.append(document.createTextNode(fileCount + ' 个文件改动'));
      const counts = el('span', 'diff-card-counts');
      if (stats.added) counts.append(el('span', 'diff-stat-add', '+' + stats.added));
      if (stats.removed) counts.append(el('span', 'diff-stat-del', '-' + stats.removed));
      head.append(title, counts);
      const list = el('ul', 'parts');
      for (const p of m.parts) {
        const li = el('li');
        const open = el('button', 'part');
        open.append(el('span', 'part-name', p.name), el('span', 'part-what', p.what), el('span', 'part-where', p.file + ' · 第 ' + p.start + '–' + p.end + ' 行'));
        open.addEventListener('click', () => openCode(m, p));
        li.append(open);
        list.append(li);
      }
      card.append(head, list);
      box.append(card);
    } else if (m.planned && m.planned.length && !(m.exports && m.exports.length)) {
      box.append(el('div', 'tag', '计划的组成（还没写）'));
      const list = el('ul', 'parts planned');
      for (const p of m.planned) {
        const li = el('li');
        li.append(el('span', 'part-name', p.name), el('span', 'part-what', p.what));
        list.append(li);
      }
      box.append(list);
    }
    if (m.exports && m.exports.length) {   // read by the app from the real code (desktop/src/exports.js), not the AI's own account
      box.append(el('div', 'tag', '真实接口（软件从代码里读出来的，别的模块照这个对接）'));
      const list = el('ul', 'parts exports');
      for (const e of m.exports) {
        const li = el('li');
        const open = el('button', 'part');
        open.append(el('span', 'part-name', e.signature || e.name), el('span', 'part-what', EXPORT_WORDS[e.kind] || e.kind),
          el('span', 'part-where', e.file + ' · 第 ' + e.line + ' 行'));
        open.addEventListener('click', () => openCode(m, { name: e.name, what: EXPORT_WORDS[e.kind] || e.kind, file: e.file, start: e.line, end: e.line }));
        li.append(open);
        list.append(li);
      }
      box.append(list);
    }
    return box;
  }
  const EXPORT_WORDS = { function: '函数', class: '类', const: '常量', type: '类型', interface: '接口类型', route: '网络接口', component: '界面组件',
    variable: '导出项', method: '方法', struct: '数据结构', enum: '枚举' };

  // ---- the code view (code-viewer.js): read only, line numbers, simple colouring, the part's lines marked; or what changed ----
  const { code, openCode } = window.createCodeViewer({
    $, el, show, glide, api, plainError, showToast,
    getCurrentId: () => services.current.id,
  });

  // Sharing an accepted module with every user (share-offers.js): desensitized and written up in the background, one card, one click.
  const SHARE_STATE = { merged: '愚公已收录，大家都能用了', closed: '愚公没有收录这一件', rejected: '愚公要求补充说明，软件会自动补', ready: '格式通过了，等愚公审核' };
  function shareBox(m) {
    const lib = m.library, st = shares.get(m.index);
    if (lib && lib.shared) {
      const box = el('div', 'share');
      box.dataset.state = lib.shared.state || 'checking';
      box.append(el('div', 'note', SHARE_STATE[lib.shared.state] || '已交给愚公，等待审核'), link('看看这份分享', () => api.openLink(lib.shared.url)));
      return box;
    }
    const send = () => shareInto(shares, m.index, () => api.shareModule(services.current.id, m.index), renderDetail);
    if (st) return shareStatus(st, () => { shares.delete(m.index); renderDetail(); }, send);
    const box = el('div', 'share');
    box.append(el('div', 'tag', lib ? '这个模块已经存进你的模块库（只在这台电脑上），以后的需求可以直接复用。' : '模块库'),
      button('分享到愚公', 'secondary', send));
    return box;
  }

  async function openGithub(thenRefresh = false) {
    if (thenRefresh) services.githubLoginWatch = true;
    room.open('helpers');
    await openTerminal({ id: 'github', name: 'GitHub', method: 'login' }, 'connect');
    ui.tip.textContent = '在下面的窗口里按提示登录 GitHub（会打开浏览器）。登录好了关掉这个窗口就行。';
    show(ui.done, false);
  }

  const previewView = new Map();   // key -> launch view for sandbox preview
  api.onLaunchChanged(message => {
    if (message.view) services.launchView.set(message.request, message.view);
    else services.launchView.delete(message.request);
    if (services.current && message.request === services.current.id && services.workState && services.workState.applied) renderWork();
  });
  api.onPreviewChanged(message => {
    if (message.view) previewView.set(message.key, message.view);
    else previewView.delete(message.key);
    if (services.current && services.workState && (message.key === services.current.id || message.key.startsWith(services.current.id + ':'))) renderWork();
  });
  api.onArenaChanged(async message => {
    if (services.current && message.request === services.current.id && services.workState) {
      services.workState = await api.workState(services.current.id).catch(() => services.workState);
      renderWork();
    }
  });

  // ---- 沙盒先试玩 (Sculptor Pairing) + 自动截图制品 (Antigravity) + 双 AI 赛马比选 (Cursor 2.0) --------------------------------
  function previewKeyOf(request, moduleIdx, tag) {
    if (!Number.isInteger(moduleIdx)) return request;
    return tag ? request + ':' + moduleIdx + '-' + tag : request + ':' + moduleIdx;
  }

  function previewBar(request, moduleIdx, tag, opener, { compact = false } = {}) {
    if (!Number.isInteger(moduleIdx) && !opener) return null;
    const key = previewKeyOf(request, moduleIdx, tag);
    const live = previewView.get(key) || (opener && opener.running) || null;
    const box = el('div', 'preview-bar');
    const label = live && live.state === 'starting' ? '正在沙盒里启动……'
      : live && live.state === 'running' ? '再次打开沙盒预览'
        : compact ? '先在沙盒里试玩' : '先在沙盒里打开试试' + (opener && opener.words ? '（' + opener.words + '）' : '');
    const go = button(label, 'secondary small', async () => {
      go.disabled = true;
      ui.outlineError.textContent = '';
      try {
        const view = await api.previewLaunch(request, moduleIdx, tag);
        if (view) previewView.set(key, view);
      } catch (error) { ui.outlineError.textContent = plainError(error); }
      renderWork();
    }, Boolean(live && live.state === 'starting'));
    box.append(go);
    if (live && live.state === 'running' && live.url) {
      box.append(el('span', 'note', '沙盒预览已运行：'), link(live.url, () => api.previewLaunch(request, moduleIdx, tag).catch(() => {})),
        link('停下预览', async () => { await api.previewStop(request, moduleIdx, tag); previewView.delete(key); renderWork(); }));
    } else if (live && live.state === 'ended' && live.log) {
      box.append(el('span', 'note', '沙盒预览已停止'));
    } else if (!compact) {
      box.append(el('span', 'note', '在隔离副本里直接试玩，不会改动你的项目文件夹'));
    }
    if (Number.isInteger(moduleIdx) && !tag) {
      box.append(link('刷新截图', async () => {
        ui.outlineError.textContent = '';
        try {
          const r = await api.previewCapture(request, moduleIdx);
          if (r && r.artifacts && services.workState) services.workState.artifacts = r.artifacts;
          if (!r || !r.captured) ui.outlineError.textContent = '这个模块没有可直接截图的静态网页入口';
          renderWork();
        } catch (error) { ui.outlineError.textContent = plainError(error); }
      }));
    }
    return box;
  }

  function counterexampleBox(m) {
    const found = services.workState?.counterexamples?.[String(m.index)]?.found || [];
    if (!found.length) return null;
    const box = el('div', 'artifact-box');
    box.append(el('div', 'tag', '验收反例'));
    for (const item of found) {
      const detail = document.createElement('details');
      detail.open = true;
      detail.append(el('summary', null, window.TrialSteps.counterexample(item)),
        el('div', 'note', item.words || ''),
        button('撤销误报', 'link', () => act(async () => {
          await api.revokeCounterexample(services.current.id, m.index, item.id);
          loadOutline();
        })));
      box.append(detail);
    }
    return box;
  }

  function artifactBox(m) {
    const art = services.workState && services.workState.artifacts && services.workState.artifacts[String(m.index)];
    if (!art || (!art.desktop && !art.mobile && !(art.errors && art.errors.length))) return null;
    const box = el('div', 'artifact-box');
    const head = el('div', 'artifact-head');
    const hasErr = Boolean((art.errors && art.errors.length) || art.blank);
    head.append(
      el('span', 'tag', '真实界面截图（自动试跑留证）'),
      el('span', 'artifact-badge ' + (hasErr ? 'warn' : 'ok'),
        art.blank ? '⚠ 页面为空白' : hasErr ? '⚠ 发现 ' + art.errors.length + ' 条页面报错' : '✓ 自动试跑无报错'),
      el('span', 'note', art.entry || '')
    );
    box.append(head);
    for (const trial of art.trials || []) {
      const detail = document.createElement('details');
      detail.append(el('summary', null, (trial.passed ? '试玩通过 · ' : '试玩遇到问题 · ') + trial.text),
        el('div', 'note', trial.steps.join(' → ') + (trial.error ? '。' + trial.error : '')));
      box.append(detail);
    }
    if (art.desktop || art.mobile) {
      const shots = el('div', 'artifact-shots');
      const addFig = (src, caption, view) => {
        const fig = el('figure', 'artifact-figure');
        const img = document.createElement('img');
        img.src = src;
        img.alt = caption;
        img.addEventListener('click', () => openShot(src, '模块 ' + (m.index + 1) + '「' + m.name + '」· ' + caption));
        fig.append(img, el('figcaption', null, caption + '（点开放大）'));
        const pending = m.state === 'done' && services.workState.finished ? [{index:0,text:'修改这一版'}] : m.criteria.filter(c => c.result === 'pending');
        if (pending.length && ['accepting','done'].includes(m.state) && art.points?.[view]?.length && art.commit && m.commit?.startsWith(art.commit)) {
          const request = services.current.id, step = m.steps.at(-1).step_no;
          fig.append(button('点出要改的地方', 'link', () => window.pointFeedback({
            src, anchors:art.points[view], criteria:pending, view,
            send:points => api.pointFeedback(request, m.index, step, art.at, points),
            onDone:() => { if (services.current?.id === request) loadOutline(); },
          })));
        }
        shots.append(fig);
      };
      if (art.desktop) addFig(art.desktop, '电脑宽屏 (1280×800)', 'desktop');
      if (art.mobile) addFig(art.mobile, '手机窄屏 (390×844)', 'mobile');
      box.append(shots);
    }
    if (art.errors && art.errors.length) {
      const det = document.createElement('details');
      det.className = 'trouble-raw';
      det.append(el('summary', null, '查看页面报错详情'), el('div', 'trouble-raw-text', art.errors.join('\n')));
      box.append(det);
    }
    return box;
  }

  function arenaBox(m) {
    if (!services.workState || services.workState.applied) return null;
    const race = services.workState.arenas && services.workState.arenas[String(m.index)];
    const writers = services.agentList.filter(a => !m.dispatch || a.id !== m.dispatch.review.provider);   // the checker never writes a version
    const canStart = !m.done && writers.length >= 2 && !services.workState.live && (!race || race.status !== 'running');
    if (!race && !canStart) return null;
    const box = el('div', 'arena-box');
    const head = el('div', 'arena-head');
    head.append(el('div', 'tag', '双 AI 赛马比选（各做一版，挑你最顺眼的）'));
    if (canStart) {
      head.append(button(race ? '重新比选一次' : '让两家 AI 各做一版让我挑', 'secondary small', async () => {
        ui.outlineError.textContent = '';
        try {
          const r = await api.arenaStart(services.current.id, m.index);
          if (r && r.started) { services.workState = await api.workState(services.current.id); renderWork(); }
        } catch (error) { ui.outlineError.textContent = plainError(error); }
      }));
    }
    box.append(head);
    if (!race) {
      box.append(el('div', 'note', '界面设计或关键功能不确定哪家做得更好时，可以让两家已连接的 AI 同时在独立沙盒里各出一版对比挑选。'));
      return box;
    }
    const grid = el('div', 'arena-grid');
    for (const c of race.candidates || []) {
      const card = el('div', 'arena-card' + (race.picked === c.tag ? ' picked' : ''));
      const chead = el('div', 'arena-card-head');
      chead.append(tweakFace(c.provider), el('strong', null, '方案 ' + c.tag.toUpperCase() + ' · ' + c.name));
      if (race.picked === c.tag) chead.append(el('span', 'artifact-badge ok', '✓ 已采用'));
      else if (c.status === 'running') chead.append(el('span', 'note', '正在制作……'));
      else if (c.status === 'failed') chead.append(el('span', 'artifact-badge warn', '未完成'));
      else if (c.gateOk === true) chead.append(el('span', 'artifact-badge ok', '✓ 自动体检通过'));
      else if (c.gateOk === false) chead.append(el('span', 'artifact-badge warn', '⚠ 体检发现问题'));
      card.append(chead);
      const shot = services.workState.artifacts && services.workState.artifacts[String(m.index) + '-' + c.tag];
      if (shot && shot.desktop) {
        const img = document.createElement('img');
        img.className = 'arena-shot';
        img.src = shot.desktop;
        img.alt = '方案 ' + c.tag.toUpperCase() + ' 截图';
        img.addEventListener('click', () => openShot(shot.desktop, '方案 ' + c.tag.toUpperCase() + '（' + c.name + '）'));
        card.append(img);
      }
      if (c.summary) card.append(el('div', 'text', c.summary));
      if (c.error) card.append(el('div', 'error', c.error));
      if (c.files && c.files.length) card.append(el('div', 'note', '改动 ' + c.files.length + ' 个文件'));
      if (c.status === 'ready') {
        const actions = el('div', 'arena-actions');
        actions.append(button('先试玩这版', 'secondary small', async () => {
          try { await api.previewLaunch(services.current.id, m.index, c.tag); } catch (error) { ui.outlineError.textContent = plainError(error); }
        }));
        if (race.picked !== c.tag) {
          actions.append(button('就用这版', 'primary small', () => act(() => api.arenaAdopt(services.current.id, m.index, c.tag))));
        }
        card.append(actions);
      }
      grid.append(card);
    }
    box.append(grid);
    return box;
  }

  // Single-flight coalesced sync for work events: prevents overlapping IPC + DOM rebuild storms when parallel modules tick rapidly.
  let workSyncBusy = false;
  let workSyncQueued = null;
  async function drainWorkSync() {
    if (workSyncBusy) return;
    workSyncBusy = true;
    try {
      while (workSyncQueued) {
        const batch = workSyncQueued;
        workSyncQueued = null;
        if (batch.error && services.current && batch.request === services.current.id) ui.outlineError.textContent = batch.error;
        if (services.current && batch.request === services.current.id && services.outlineState && services.outlineState.approval) {
          try {
            services.workState = await api.workState(services.current.id);
            // the drums follow the work: a module finished, or one the app added (outline-gaps.js)
            const lines = services.outlineState.dials?.modules;
            if (lines && (lines.length !== services.workState.modules.length || lines.some((m, i) => m.done !== services.workState.modules[i].done))) {
              const fresh = await api.outlineState(batch.request);
              if (services.current?.id === batch.request) services.outlineState = { ...services.outlineState, dials: fresh.dials };
            }
            // A module that needs the user is always opened; otherwise only what the user picked in the tree.
            const needs = services.workState.modules.find(m => m.state === 'accepting' || m.state === 'failed');
            if (batch.paused && needs) { services.selected = needs.index; services.userChose = false; }
            else if (!services.userChose) services.selected = needs ? needs.index : null;
            if (services.current?.id === batch.request) renderOutline();   // the person may have left this page meanwhile
          } catch (error) { ui.outlineError.textContent = plainError(error); }
        }
        await refreshHeader();
        if (batch.reloadProjects) projectsSoon();
      }
    } finally {
      workSyncBusy = false;
    }
  }

  let floorsTimer = null, floorsBy = 0;
  // the floors are reloaded with the project in front; also under a request's page while the floating 白板 is up (it draws them)
  // several changes close together are one reload, but a floor that changes all the time still gets one every second and a half
  const floorsSoon = () => { const now = Date.now(), wait = Math.max(400, turning()); clearTimeout(floorsTimer); floorsBy ||= now + Math.max(1500, wait); floorsTimer = setTimeout(() => {
    floorsBy = 0;
    if (!services.atHome && services.state.project && (!services.current || (boardFull && !boardFull.hidden))) loadFloors();
    projectsSoon();
  }, Math.max(turning(), Math.min(wait, floorsBy - now), 0)); };
  if (api.onFloorsChanged) api.onFloorsChanged(message => {
    teamChanged(message);
    floorsSoon(); if (services.documentOpen && message?.request === services.documentOpen) renderDocument();
  });
  if (api.onResearchChanged) api.onResearchChanged(message => {
    teamChanged(message);
    if (services.researchOpen && services.researchView && message && message.request === services.researchView.request) services.researchView.refresh();
    services.stageView?.refresh('lab');
    floorsSoon();
  });
  if (api.onWorkWords) api.onWorkWords(message => window.RunCard.hear(message));
  if (api.onResearchOutput) api.onResearchOutput(message => {
    // the capsule's line grows as the training prints
    const live = window.IsleFigure.training(message?.live?.series);
    if (live && !window.RunCard.trace(message.request, message.live.series)) floorsSoon();   // its curve is not on a card yet
    if (live) for (const p of services.projectsCache) for (const f of p.brief?.floors || []) for (const r of f.rooms || []) if (r.id === message.request) { r.live = { ...live, label: r.live?.label || live.label }; renderIsle(); }
    if (services.researchOpen && services.researchView && message && message.request === services.researchView.request) services.researchView.output(message.chunk, message.live);
  });

  api.onWorkEvent(message => {
    if (message.kind !== 'progress') riverChanged();
    if (message.kind === 'progress') {
      if (services.current && message.request === services.current.id) {
        services.workLogBuffer = (services.workLogBuffer + message.text).slice(-20000);
        if (!ui.workLog.hidden && !services.workLogRaf) services.workLogRaf = requestAnimationFrame(flushWorkLog);
      }
      return;
    }
    const prev = workSyncQueued || { request: message.request, paused: false, reloadProjects: false, error: null };
    floorsSoon();
    teamSoon();
    if (message.kind === 'error') prev.error = message.message;
    if (message.kind === 'paused') prev.paused = true;
    if (message.kind !== 'step') prev.reloadProjects = true;
    if (services.current && message.request === services.current.id) prev.request = message.request;
    workSyncQueued = prev;
    drainWorkSync();
  });
  api.onWorkClosing(() => { show(ui.workClosing, true); showToast('正在做完手上这一步，做完就关'); });
  // the figure in the capsule opens the island: every project and where it stands
  for (const b of isleOpeners) b?.addEventListener('click', event => toggleIsle(event, b));

  // The outline, kept light: the goal, the whiteboard (which is the list of modules), the one module picked on it, the questions,
  // and the other AIs' suggestions in one list.
  function professionalOutline(o, approved) {
    const card = el('section', 'card');
    card.setAttribute('aria-label', '专业约束');
    const view = window.ProfessionalView;
    const model = o.professional;
    if (!model) {
      card.append(el('p', null, '这版大纲还没有专业约束。'), button('让 AI 补齐四栏', 'secondary small', () => runPlanner('revise')));
      return card;
    }
    const edit = services.editingCard === 'professional' && !approved;
    if (!approved && !edit) card.append(editLink(() => { services.editingCard = 'professional'; renderOutline(); }));
    const inputs = {};
    for (const [key, name] of Object.entries(view.fields)) {
      const label = el('label', 'tag', name + ' · ' + view.label(model[key].source, approved));
      if (edit) {
        const input = el('textarea');
        input.value = model[key].text;
        input.maxLength = 20000;
        input.setAttribute('aria-label', name);
        inputs[key] = input;
        label.append(input);
      } else label.append(el('p', 'evidence', model[key].text));
      card.append(label);
    }
    if (edit) card.append(formButtons(() => {
      const next = clone(o);
      for (const [key, input] of Object.entries(inputs)) {
        if (!input.value.trim()) { input.focus(); ui.outlineError.textContent = '请写下决定，或保留 AI 的建议。'; return; }
        if (input.value.trim() !== model[key].text) next.professional[key] = { text: input.value.trim(), source: 'user' };
      }
      return saveOutline(next);
    }));
    return card;
  }

  function outlineCards(latest, approved, critiques) {
    const o = latest.outline;
    const vague = new Set((latest.vague || []).map(([m, c]) => m + '\u0000' + c));
    const cards = [];
    const autoSummary = services.current && !approved ? autopilotNotice.get(services.current.id) : null;
    if (autoSummary) {
      const banner = el('div', 'autopilot-banner');
      const left = el('div');
      left.append(el('b', null, '省心托管已打磨好大纲'), document.createTextNode('：' + autoSummary + '。确认无误直接点下方「开工」即可（仍可修改任何一项）。'));
      banner.append(left);
      cards.push(banner);
    }
    cards.push(services.editingCard === 'goal' ? goalForm(o) : (() => {
      const card = el('div', 'card');
      if (!approved) card.append(editLink(() => { services.editingCard = 'goal'; renderOutline(); }));
      card.append(el('div', 'tag', '一句话目标'), el('div', 'goal', o.goal));
      return card;
    })());
    if (services.outlineState.professionalMode) cards.push(professionalOutline(o, approved));
    for (const card of cards) card.dataset.place = 'top';
    if (services.boardPick !== null && services.boardPick >= Math.max(o.modules.length, services.outlineState.dials?.modules.length || 0)) services.boardPick = null;
    const big = scaleCard(o, approved);
    if (big) cards.push(big);
    if (o.modules.length) cards.push(whiteboard(o, latest, approved));
    const grown = grownCard(o, approved);
    if (grown) cards.push(grown);
    const suggested = suggestedCard(o, approved);
    if (suggested) cards.push(suggested);
    if (services.editingCard === 'new') cards.push(moduleForm(o, o.modules.length));
    else if (typeof services.editingCard === 'number') cards.push(moduleForm(o, services.editingCard));
    else if (services.boardPick !== null && o.modules[services.boardPick]) cards.push(moduleCard(o, services.boardPick, approved, vague));
    const unanswered = o.questions.filter(q => q.answer === null && q.options && q.options.length);
    if (!approved && unanswered.length >= 2) {
      const qBar = el('div', 'batch-bar');
      qBar.append(el('span', 'note', '有 ' + unanswered.length + ' 个问题待选，想省时间可以直接按推荐默认填好：'),
        button('按推荐选项一键全选', 'secondary small', () => {
          const next = clone(o);
          for (const q of next.questions) if (q.answer === null && q.options && q.options.length) q.answer = q.options[0];
          saveOutline(next);
        }));
      cards.push(qBar);
    }
    o.questions.forEach((q, index) => cards.push(questionCard(o, q, index, approved)));
    const opinions = opinionsCard(latest, critiques, approved);
    if (opinions) cards.push(opinions);
    return cards;
  }

  // A big project (outline_plans.scale_advice: two or more signals, two or more areas): the page suggests that each area be designed
  // in more detail by the AI that will write it. Nothing runs until the user agrees; "不用" is remembered for this request.
  const SIGNAL_WORDS = { ui: '有界面', api: '有接口', db: '有数据库', sensitive: '涉及登录、付款或个人信息', existing: '改的是已有的大项目' };
  function scaleAdvice(o) {
    const size = o.scale || {};
    const reasons = (size.signals || []).map(x => SIGNAL_WORDS[x]);
    if (o.modules.length > 6) reasons.unshift('模块有 ' + o.modules.length + ' 个');
    return reasons.length >= 2 && (size.areas || []).length >= 2 ? reasons : [];
  }
  function scaleCard(o, approved) {
    const reasons = scaleAdvice(o);
    if (!reasons.length) return null;
    const areas = o.scale.areas, refined = o.scale.refined || [];
    const writer = a => { const m = o.modules.find(x => x.folder === a.folders[0]); return m && m.dispatch ? m.dispatch.write : null; };
    const card = el('div', 'card scale');
    const asked = 'scale.no.' + services.current.id;
    if (refined.length === areas.length) {
      card.append(el('div', 'tag', '各部分已经细化过设计'), el('div', 'note', areas.map(a => a.name + '（' + (writer(a) ? shortAi(writer(a)) : '') + '，' + a.folders.length + ' 个模块）').join('、')
        + '的负责人各自补全了接口、数据和页面状态，展开模块看“组成部分”和技术细节。'));
      return card;
    }
    if (approved || remembered(asked, false)) return null;
    card.append(el('div', 'tag', '这个项目比较大'),
      el('div', 'scale-why', reasons.join(' · ')),
      el('div', 'note', '建议让各部分的负责人先各自细化设计，再开工：'));
    const list = el('div', 'scale-areas');
    for (const a of areas) {
      const job = writer(a);
      const row = el('div', 'scale-area' + (refined.includes(a.name) ? ' done' : ''));
      row.dataset.area = a.name;
      if (job) {
        const f = el('span', 'part-face');
        window.AiFace.fill(f, job.provider);
        row.append(f);
      }
      row.append(el('span', 'name', a.name), el('span', 'note', (job ? shortAi(job) + ' 负责，' : '') + a.folders.length + ' 个模块' + (refined.includes(a.name) ? '，已细化' : '')));
      list.append(row);
    }
    const todo = areas.filter(a => !refined.includes(a.name));
    const actions = el('div', 'actions');
    actions.append(link('不用，直接按大纲做', () => { remember(asked, true); renderOutline(); }),
      button('同意，各自细化', 'primary small', () => runRefine(todo.map(a => a.name)), services.outlineState.running));
    card.append(list, el('div', 'note', '每个部分多用 1 次 AI，细化完你再看一遍大纲、确认开工。'), actions);
    return card;
  }

  async function runRefine(names) {
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    services.outlineState = { ...services.outlineState, running: true };
    ui.outlineRunningText.textContent = '正在请' + names.join('、') + '的负责人细化设计……';
    renderOutline();
    const results = await Promise.allSettled(names.map(name => api.runPlanner(services.current.id, 'refine', '', name)));
    const failed = results.map((r, i) => r.status === 'rejected' ? names[i] + '：' + plainError(r.reason) : null).filter(Boolean);
    await loadOutline();
    if (failed.length) ui.outlineError.textContent = failed.join('；');
  }

  // The roles the planning AI made for this request (not in the user's team), and the team's rules this outline follows. A made role
  // can be kept in the team with one click, or (before the outline is confirmed) not used this time.
  const aiMade = (o, r) => !(services.state.customRoles || []).some(x => x.id === r.id || x.name === r.name);
  function grownCard(o, approved) {
    const made = (o.roles || []).filter(r => aiMade(o, r));
    const rules = o.rules || [];
    if (!made.length && !rules.length) return null;
    const card = el('div', 'card grown');
    if (made.length) {
      card.append(el('div', 'tag', '规划 AI 为这次需求新建了 ' + made.length + ' 个角色'));
      for (const r of made) {
        const where = o.modules.map((m, i) => (m.roles && (m.roles.write === r.id || m.roles.review === r.id || (m.roles.extra || []).includes(r.id))) ? '模块 ' + (i + 1) : null).filter(Boolean);
        const row = el('div', 'grown-role');
        row.dataset.role = r.id;
        const words = el('div', 'who');
        words.append(el('span', 'name', r.name), el('span', 'ai-made', 'AI 建'),
          el('div', 'sub', r.summary + (where.length ? '（用在' + where.join('、') + '）' : '')), ...(r.parts ? [partList(r)] : []));
        if (!r.parts) words.insertBefore(el('span', 'pill role-step', r.steps.map(step => STEP_NAMES[step]).join(' + ')), words.children[1]);
        const actions = el('div', 'actions');
        actions.append(button('留在团队', 'secondary small', () => keepGrown(r)));
        if (!approved) actions.append(link('这次不用', () => saveOutline(withoutRole(o, r.id))));
        row.append(words, actions);
        card.append(row);
      }
      card.append(el('div', 'note', '留在团队后以后的需求也能用；这次不用，那一步就按内置要求做。'));
    }
    if (rules.length) {
      const line = el('div', 'team-rule-line');
      line.append(el('span', 'tag', '这次照团队规矩做'), ...rules.map(r => el('span', 'rule-chip', r)));
      card.append(line);
    }
    return card;
  }

  // Public roles the planning AI found in the library and suggests (2026-12-19, the user: 先问我). Nothing is used until the user
  // clicks 采用: the role joins the team, and the outline is tidied once so the planning AI puts it on the step it suggested.
  function suggestedCard(o, approved) {
    const list = approved ? [] : (o.suggested_roles || []).filter(r => !(services.state.customRoles || []).some(x => x.id === r.id));
    if (!list.length) return null;
    const card = el('div', 'card grown suggested-roles');
    card.append(el('div', 'tag', '规划 AI 在公共库里找到 ' + list.length + ' 个可能用得上的角色'));
    for (const r of list) {
      const row = el('div', 'grown-role');
      row.dataset.suggested = r.id;
      const words = el('div', 'who');
      words.append(el('span', 'name', r.name), el('span', 'pill role-step', STEP_NAMES[r.for_step] || r.for_step), el('span', 'ai-made', '公共库'),
        el('div', 'sub', r.why));
      const actions = el('div', 'actions');
      actions.append(button('采用', 'secondary small', () => adoptSuggested(r)), link('不用', () => saveOutline(withoutSuggestion(o, r.id))));
      row.append(words, actions);
      card.append(row);
    }
    card.append(el('div', 'note', '采用后它加进你的团队，规划 AI 会把大纲整理一遍，让它做这一步；以后的需求也能用。不采用就照现在的分工。'));
    return card;
  }

  async function adoptSuggested(r) {
    let adopted = false;
    await act(async () => { await api.adoptRole(r.id); adopted = true; });
    if (adopted) await runPlanner('revise');
  }

  function withoutSuggestion(o, id) {
    const next = clone(o);
    next.suggested_roles = (next.suggested_roles || []).filter(r => r.id !== id);
    if (!next.suggested_roles.length) delete next.suggested_roles;
    return next;
  }

  async function keepGrown(r) {
    await act(async () => {
      const result = await api.saveRole({ name: r.name, summary: r.summary, steps: r.steps, prompt: r.prompt, ai: r.ai, parts: r.parts || null }, null);
      services.state = result.state;
    });
  }

  function withoutRole(o, id) {
    const next = clone(o);
    for (const m of next.modules) {
      if (!m.roles) continue;
      for (const kind of ['write', 'review']) if (m.roles[kind] === id) m.roles[kind] = null;
      if (m.roles.extra) m.roles.extra = m.roles.extra.filter(x => x !== id);
      if (m.dispatch && m.dispatch.extra) delete m.dispatch.extra[id];
    }
    next.roles = (next.roles || []).filter(r => r.id !== id);
    return next;
  }

  // One module, as boardPick on the whiteboard: what it does, how it counts as done, who does it. No folder names or order
  // (the whiteboard shows the order; the folder is in the technical details).
  function moduleCard(o, index, approved, vague) {
    const m = o.modules[index];
    const card = el('div', 'card module');
    card.dataset.index = String(index);
    const head = el('div', 'module-top');
    const title = el('h3', 'module-head');
    title.append(el('span', 'mf-module-no', '模块 ' + (index + 1) + '：'), m.name);
    head.append(title);
    // (2026-12-02) no 收起 here (click the module on the board again); 改 stays: it edits the card's own words, no AI involved
    if (!approved) head.append(editLink(() => { services.editingCard = index; renderOutline(); }));
    const body = el('div', 'module-body');
    body.append(el('div', 'text', m.what));
    const list = el('ul', 'crit');
    for (const c of m.criteria) {
      const li = el('li');
      li.append(el('span', null, c.text), window.ModuleFigure.check(c.check, CHECKS[c.check]));
      if (c.trial) {
        const detail = el('details');
        detail.append(el('summary', 'note', '开工后怎么试玩'), el('div', 'note', c.trial.map(window.TrialSteps.describe).join(' → ')));
        li.append(detail);
      }
      if (vague.has(m.name + '\u0000' + c.text)) li.append(el('span', 'vague', '这条不好检查，建议写得更具体'));
      list.append(li);
    }
    list.setAttribute('aria-label', '怎么算做好了');
    body.append(list);
    for (const r of m.reuse || []) {
      body.append(el('div', 'reuse', '复用现成模块：' + r.name + '（' + (r.source === 'local' ? '你的模块库' : '公共模块库') + '）—— ' + r.why));
    }
    for (const l of m.lessons || []) body.append(el('div', 'reuse lesson', '参考公共经验：' + l.name + ' —— ' + l.why));
    body.append(services.editingWho === index ? whoForm(o, index) : whoLine(m, index, approved, o));
    card.append(head, body);
    return card;
  }

  // ---- the whiteboard: every module a card, a line from each module to the ones that wait for it --------------------------------
  // Columns left to right by how many modules come before (a module with nothing before it is in the first column; modules in the
  // same column are done at the same time); a click opens that module's full card below.
  const BOARD = { w: 180, h: 84, gapX: 52, gapY: 18, pad: 14 };
  function whiteboard(o, latest, approved) {
    const byFolder = new Map(o.modules.map((m, i) => [m.folder, i]));
    const before = o.modules.map(m => (m.after || []).map(f => byFolder.get(f)).filter(i => i !== undefined));
    const depth = [];
    const depthOf = (i, seen = new Set()) => {
      if (depth[i] !== undefined) return depth[i];
      if (seen.has(i)) return 0;
      seen.add(i);
      depth[i] = before[i].length ? 1 + Math.max(...before[i].map(j => depthOf(j, seen))) : 0;
      return depth[i];
    };
    o.modules.forEach((_, i) => depthOf(i));
    const columns = [];
    o.modules.forEach((_, i) => { (columns[depth[i]] = columns[depth[i]] || []).push(i); });
    // as many columns as there are, side by side on the page: the cards give way before the page has to be scrolled
    const room = (ui.outlineBody.clientWidth || 600) - 4 - BOARD.pad * 2;
    const gapX = columns.length > 3 ? 34 : BOARD.gapX;
    const wide = Math.round(Math.max(112, Math.min(BOARD.w, (room - (columns.length - 1) * gapX) / columns.length)));
    const pos = [];
    columns.forEach((col, c) => col.forEach((i, r) => { pos[i] = { x: BOARD.pad + c * (wide + gapX), y: BOARD.pad + r * (BOARD.h + BOARD.gapY) }; }));
    const width = BOARD.pad * 2 + columns.length * wide + (columns.length - 1) * gapX;
    const height = BOARD.pad * 2 + Math.max(...columns.map(c => c.length)) * (BOARD.h + BOARD.gapY) - BOARD.gapY;
    const wrap = el('div', 'card board-card');
    const top = el('div', 'board-top');
    top.append(el('div', 'tag', o.modules.length + ' 个模块' + (columns.length > 1 ? '，顺着箭头做，同一列的同时做' : '，同时做') ));
    // (2026-12-02) no 「＋ 加模块」: say 「加个模块：……」 in the box below and the planner rewrites the outline with it
    wrap.append(top);
    const unclear = new Map();
    for (const [name] of latest.vague || []) unclear.set(name, (unclear.get(name) || 0) + 1);
    const board = el('div', 'board');
    board.style.width = width + 'px';
    board.style.height = height + 'px';
    const lines = document.createElementNS(SVG, 'svg');
    lines.setAttribute('class', 'board-lines');
    lines.setAttribute('width', String(width));
    lines.setAttribute('height', String(height));
    lines.setAttribute('aria-hidden', 'true');
    const defs = document.createElementNS(SVG, 'defs');
    const marker = document.createElementNS(SVG, 'marker');
    for (const [k, v] of Object.entries({ id: 'board-arrow', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' })) marker.setAttribute(k, v);
    const tip = document.createElementNS(SVG, 'path');
    tip.setAttribute('d', 'M0,0 L10,5 L0,10 z');
    tip.setAttribute('class', 'board-arrow');
    marker.append(tip);
    defs.append(marker);
    lines.append(defs);
    o.modules.forEach((_, i) => before[i].forEach(j => {
      const a = pos[j], b = pos[i];
      const x1 = a.x + wide, y1 = a.y + BOARD.h / 2, x2 = b.x - 2, y2 = b.y + BOARD.h / 2;
      const path = document.createElementNS(SVG, 'path');
      const mid = (x1 + x2) / 2;
      path.setAttribute('d', `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`);
      path.setAttribute('class', 'board-line');
      path.setAttribute('marker-end', 'url(#board-arrow)');
      path.dataset.from = String(j);
      path.dataset.to = String(i);
      path.style.setProperty('--delay', (depth[i] * 140 + 60) + 'ms');
      lines.append(path);
    }));
    board.append(lines);
    o.modules.forEach((m, i) => {
      const node = el('button', 'board-node' + (services.boardPick === i ? ' picked' : ''));
      node.dataset.index = String(i);
      node.setAttribute('aria-pressed', String(services.boardPick === i));
      node.style.left = pos[i].x + 'px';
      node.style.top = pos[i].y + 'px';
      node.style.width = wide + 'px';
      node.style.height = BOARD.h + 'px';
      node.style.setProperty('--delay', (depth[i] * 140 + i * 30) + 'ms');
      const who = el('span', 'board-who', m.dispatch ? undefined : '还没分配');
      if (m.dispatch) {
        const by = [doneBy(m, 'write'), doneBy(m, 'review')];
        who.append(...by.map(b => aiFace(b.job.provider)));
        who.setAttribute('aria-label', by[0].words + ' 写，' + by[1].words + ' 检查');
      }
      node.append(el('span', 'board-num', '模块 ' + (i + 1)), el('span', 'board-name', m.name), who);
      if (unclear.get(m.name)) {
        const flag = el('span', 'board-flag', '!');
        flag.title = unclear.get(m.name) + ' 条标准不好检查';
        node.append(flag);
      }
      node.title = m.what;
      node.addEventListener('click', () => {
        services.boardPick = services.boardPick === i ? null : i;
        services.editingCard = null;
        renderOutline();
        const card = ui.outlineBody.querySelector('.card.module[data-index="' + i + '"]');
        if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      board.append(node);
    });
    const scroller = el('div', 'board-scroll');
    scroller.append(board);
    wrap.append(scroller);
    return wrap;
  }

  // ---- second opinions: pick the AIs, adopt their suggestions one by one or all at once ---------------------------------------------
  const suggestionWords = s => '「' + s.about + '」' + s.problem + ' 建议：' + s.suggestion;
  const shortName = id => nameOf(id).replace(/（.*）/, '');
  const OPINIONS_SHOWN = 4;

  // Every AI's suggestions in one list: each line what to change (the problem below it, quieter) and who said it; a tap on the
  // circle adopts it. "全部采纳并让 AI 改好" does everything in one click. Long lists show the first few.
  function opinionsCard(latest, critiques, approved) {
    const rows = [];
    for (const c of critiques) c.suggestions.forEach((sg, i) => rows.push({ provider: c.provider, sg, key: latest.version + '|' + c.provider + '|' + i }));
    if (!critiques.length) return null;
    const card = el('div', 'card critique opinions');
    const head = el('div', 'critique-head');
    const who = critiques.map(c => shortName(c.provider) + ' ' + c.suggestions.length).join('、');
    head.append(el('div', 'tag', rows.length ? '其他 AI 的意见 · ' + rows.length + ' 条（' + who + '）' : '其他 AI 看过了：' + critiques.map(c => shortName(c.provider)).join('、') + '，没发现问题'));
    if (!approved && rows.length) {
      const all = rows.every(r => adopted.has(r.key));
      head.append(button(all ? '全不选' : '全选', 'link', () => {
        for (const r of rows) { if (all) adopted.delete(r.key); else adopted.set(r.key, suggestionWords(r.sg)); }
        renderOutline();
      }));
      head.append(button('全部采纳并让 AI 改好', 'primary small', () => {
        for (const r of rows) adopted.set(r.key, suggestionWords(r.sg));
        runPlanner('revise');
      }));
    }
    card.append(head);
    const list = el('ol', 'opinion-list');
    rows.forEach((r, n) => {
      const taken = adopted.has(r.key);
      const li = el('li', 'suggestion' + (taken ? ' taken' : '') + (!services.showAllOpinions && n >= OPINIONS_SHOWN ? ' extra' : ''));
      li.dataset.provider = r.provider;
      if (!approved) {
        const pick = button(taken ? '已采纳' : '采纳', 'adopt', () => {
          if (adopted.has(r.key)) adopted.delete(r.key); else adopted.set(r.key, suggestionWords(r.sg));
          renderOutline();
        });
        pick.setAttribute('aria-pressed', String(taken));
        li.append(pick);
      }
      const words = el('div', 'opinion-words');
      const line = el('div', 'opinion-main');
      line.append(el('span', 'opinion-about', r.sg.about), document.createTextNode(r.sg.suggestion));
      const from = el('span', 'opinion-from', shortName(r.provider));
      from.style.setProperty('--bird', AI_COLOURS[r.provider] || 'var(--muted)');
      words.append(line, el('div', 'opinion-why', r.sg.problem));
      li.append(words, from);
      list.append(li);
    });
    card.append(list);
    if (rows.length > OPINIONS_SHOWN) {
      card.append(button(services.showAllOpinions ? '收起' : '再看 ' + (rows.length - OPINIONS_SHOWN) + ' 条', 'link opinion-more', () => { services.showAllOpinions = !services.showAllOpinions; renderOutline(); }));
    }
    return card;
  }

  // What the "整理" button says: how many suggestions go with the note.
  function renderAdopted() {
    // (2026-12-01) only there when there is something to rewrite with: an adopted suggestion or words in the box
    const critics = noteCritics();
    ui.outlineRevise.textContent = critics ? '请 ' + critics.map(id => nameOf(id).replace(/（.*）/, '')).join('、') + ' 挑毛病'
      : adopted.size ? '按采纳的 ' + adopted.size + ' 条建议重写' : '按这个改';
    show(ui.outlineRevise, adopted.size > 0 || Boolean(ui.outlineNote.value.trim()));
  }

  function revisionNote() {
    const own = ui.outlineNote.value.trim();
    if (!adopted.size) return ui.outlineNote.value;
    return ['请按下面这些采纳的建议修改大纲：', ...[...adopted.values()].map((w, i) => (i + 1) + '. ' + w), ...(own ? ['', '另外：' + own] : [])].join('\n');
  }

  // Who gives a second opinion by default: every connected AI except the one that wrote the outline (or, with only one AI, that one).
  function defaultCritics() {
    if (autoCritics(services.outlineState.planner).length) return autoCritics(services.outlineState.planner);
    const others = services.agentList.map(a => a.id).filter(id => id !== services.outlineState.planner);
    return others.length ? others : services.outlineState.reviewer ? [services.outlineState.reviewer] : [];
  }

  async function runCritics(ids) {
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    services.outlineState = { ...services.outlineState, running: true };
    ui.outlineRunningText.textContent = '正在请 ' + ids.map(nameOf).join('、') + ' 挑毛病……';
    renderOutline();
    const results = await Promise.allSettled(ids.map(id => api.runPlanner(services.current.id, 'critique', '', id)));
    const failed = results.map((r, i) => r.status === 'rejected' ? nameOf(ids[i]) + '：' + plainError(r.reason) : null).filter(Boolean);
    await loadOutline();
    if (failed.length) ui.outlineError.textContent = failed.join('；');
  }

  function link(text, onClick) {
    const b = el('button', 'link', text);
    b.addEventListener('click', onClick);
    return b;
  }
  // the × on a chip: an icon, with its spoken name saying what pressing it does
  function undoX(label, onClick) {
    const b = link('', onClick);
    b.classList.add('chip-x');
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(ico('x', '×'));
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
      const before = services.outlineState.latest;
      await stageDials.flush();   // a turn of the drums still being saved goes first, and this edit keeps it
      if (services.outlineState.latest.version !== before.version) for (const m of outline.modules) {
        const was = before.outline.modules.find(x => x.folder === m.folder), now = services.outlineState.latest.outline.modules.find(x => x.folder === m.folder);
        if (was && now && JSON.stringify(was.dispatch) === JSON.stringify(m.dispatch)) m.dispatch = clone(now.dispatch);
      }
      await api.editOutline(services.current.id, outline, services.outlineState.latest.version);
      services.editingCard = null;
      await loadOutline();
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
  }

  function formButtons(onSave, extra = []) {
    const row = el('div', 'actions');
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { services.editingCard = null; renderOutline(); });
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
    const m = isNew ? { name: '', what: '', criteria: [{ text: '', check: 'auto' }], level: 'normal' } : clone(o.modules[index]);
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
    const readCriterion = new Map();
    const addRow = c => {
      const row = el('div', 'row');
      const text = document.createElement('input');
      text.value = c.text;
      text.placeholder = '怎么算做好了，例如：打开页面能看到本月总支出';
      const check = document.createElement('select');
      for (const [value, label] of Object.entries(CHECKS)) check.append(new Option(label, value, false, c.check === value));
      const remove = link('删除', () => row.remove());
      row.append(text, check, remove);
      let keepTrial;
      if (c.trial) {
        const label = el('label', 'note');
        keepTrial = document.createElement('input');
        keepTrial.type = 'checkbox';
        keepTrial.checked = true;
        label.append(keepTrial, '保留试玩步骤');
        row.append(label);
      }
      readCriterion.set(row, () => ({
        text: text.value, check: check.value, ...(keepTrial?.checked ? { trial: c.trial } : {}),
      }));
      rows.append(row);
    };
    m.criteria.forEach(addRow);
    const extra = isNew ? [] : [link('删除这个模块', () => {
      const next = clone(o);
      const [gone] = next.modules.splice(index, 1);
      if (gone.folder) {   // nobody waits for a module that is no longer there
        for (const other of next.modules) {
          if (!other.after) continue;
          other.after = other.after.filter(f => f !== gone.folder);
          if (!other.after.length) delete other.after;
        }
      }
      saveOutline(next);
    })];
    card.append(el('div', 'tag', isNew ? '新模块' : '模块 ' + (index + 1)), name, what, el('div', 'tag', '怎么算做好了'), rows,
      link('＋ 加一条标准', () => addRow({ text: '', check: 'auto' })),
      formButtons(() => {
        const next = clone(o);
        const edited = {
          name: name.value, what: what.value,
          criteria: [...rows.children].map(row => readCriterion.get(row)()),
          ...(m.folder ? { folder: m.folder } : {}), ...(m.after && m.after.length ? { after: m.after } : {}),
        };
        if (isNew) next.modules.push(edited); else next.modules[index] = edited;
        saveOutline(next);
      }, extra));
    return card;
  }

  function questionCard(o, q, index, approved) {
    const card = el('div', 'card question');
    card.dataset.index = String(index);
    card.append(el('div', 'mf-ask', q.text), window.ModuleFigure.options({ options: q.options, icons: q.icons, answer: q.answer, locked: approved,
      onChoose: answer => { const next = clone(o); next.questions[index].answer = answer; saveOutline(next); } }));
    return card;
  }

  function draftDecisions() {
    if (!services.outlineState?.professionalMode || services.outlineState.latest) return undefined;
    return Object.fromEntries([...$('professional-draft').querySelectorAll('textarea')].filter(input => input.value.trim())
      .map(input => [input.dataset.field, input.value.trim()]));
  }
  async function runPlanner(kind) {
    if (!services.current || !services.outlineState || services.outlineState.running) return;
    const request = services.current.id;
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    services.outlineState = { ...services.outlineState, running: true };
    ui.outlineRunningText.textContent = kind === 'critique' ? '正在请 ' + nameOf(services.outlineState.reviewer) + ' 挑毛病……'
      : '正在启动规划';
    renderOutline();
    try {
      await api.runPlanner(request, kind, kind === 'revise' ? revisionNote() : '', null, draftDecisions(), ui.outlineNote.value.trim());
      if (services.current && services.current.id === request && kind === 'revise') { ui.outlineNote.value = ''; adopted.clear(); }
    } catch (error) {
      if (!services.current || services.current.id !== request) return;   // the user went on to another request meanwhile
      if (error && /已取消/.test(plainError(error))) { await loadOutline(); return; }
      await loadOutline();
      showTrouble(ui.outlineError, plainError(error), plannerHelp(kind));
      return;
    }
    if (!services.current || services.current.id !== request) return;
    await loadOutline();
    // the 点评席: each new version is looked at right away by the AIs the user seated there
    const bench = (kind === 'draft' || kind === 'revise') ? autoCritics(services.outlineState.planner) : [];
    if (bench.length) await runCritics(bench);
  }

  // What starts by itself when a request is opened for the first time: a small change the coordinator sent to 小改动快车道 is written
  // once and checked once (the usual start approval still applies); everything else is planned as before.
  async function startPlanning() {
    if (services.outlineState && services.outlineState.lane === 'fast' && !services.outlineState.professionalMode) {
      const request = services.current && services.current.id;
      try {
        const res = await api.fastStart(request);
        if (res && res.approved) { ui.outlineError.textContent = ''; showToast('这是个小改动：不拟大纲，直接由一家写、另一家查'); }
        if (services.current && services.current.id === request) await loadOutline();
        return;
      } catch (error) {
        if (!services.current || services.current.id !== request) return;
        ui.outlineError.textContent = plainError(error);
        return;
      }
    }
    return services.state.autopilot ? runAutopilotPlan() : runPlanner('draft');
  }

  async function runAutopilotPlan() {
    if (!services.current) return;
    const reqId = services.current.id;
    const stillHere = () => Boolean(services.current && services.current.id === reqId);
    const stepsDone = [];
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    services.outlineLogBuffer = '';
    const markBusy = text => {
      services.outlineState = { ...services.outlineState, running: true };
      ui.outlineRunningText.textContent = text;
      renderOutline();
    };
    try {
      // 1. Draft outline
      markBusy('省心托管（1/4）：正在生成大纲……');
      const draftRes = await api.runPlanner(reqId, 'draft', '', null, draftDecisions());
      if (!stillHere()) return;
      stepsDone.push(draftRes && draftRes.switchedTo ? '自动切至 ' + nameOf(draftRes.switchedTo) + ' 生成大纲' : '生成大纲');
      await loadOutline();
      if (!stillHere() || !services.outlineState || !services.outlineState.latest || services.outlineState.approval) return;

      // 2. Cross-AI critique (all other connected AIs, in parallel)
      // the AIs the user seated on the 点评席; with nobody seated, the one usual second opinion (not every connected AI: quota)
      const bench = autoCritics(services.outlineState.planner);
      const critics = bench.length ? bench : [services.outlineState.reviewer].filter(id => id && id !== services.outlineState.planner);
      if (critics.length) {
        markBusy('省心托管（2/4）：正在请 ' + critics.map(nameOf).join('、') + ' 交叉挑毛病……');
        await Promise.allSettled(critics.map(id => api.runPlanner(reqId, 'critique', '', id)));
        if (!stillHere()) return;
        await loadOutline();
        if (!stillHere() || !services.outlineState || !services.outlineState.latest || services.outlineState.approval) return;
      }

      // 3. Auto-adopt all suggestions & fix vague criteria in one revision pass
      const latestCritiques = (services.outlineState.critiques || []).filter(c => c.version === services.outlineState.latest.version);
      const suggestions = [];
      for (const c of latestCritiques) for (const sg of c.suggestions || []) suggestions.push(suggestionWords(sg));
      const vagueCount = (services.outlineState.latest.vague || []).length;
      if (suggestions.length || vagueCount) {
        markBusy('省心托管（3/4）：正在自动采纳建议并打磨大纲……');
        const noteLines = [];
        if (suggestions.length) {
          noteLines.push('请按下面这些采纳的建议修改大纲：', ...suggestions.map((w, i) => (i + 1) + '. ' + w));
        }
        if (vagueCount) {
          noteLines.push('另外：请把不好检查的模糊验收标准改写成具体、能用 auto 自动测试检查的标准，减少开发途中打断用户。');
        }
        const revRes = await api.runPlanner(reqId, 'revise', noteLines.join('\n'), null, null, null);
        if (!stillHere()) return;
        stepsDone.push(suggestions.length ? '自动采纳 ' + suggestions.length + ' 条建议修订' : '细化模糊验收标准');
        if (revRes && revRes.switchedTo) stepsDone.push('切至 ' + nameOf(revRes.switchedTo));
        await loadOutline();
        if (!stillHere() || !services.outlineState || !services.outlineState.latest || services.outlineState.approval) return;
      }

      // 4. Auto-refine big-project areas in parallel
      const o = services.outlineState.latest.outline;
      const areas = scaleAdvice(o).length ? (o.scale && o.scale.areas || []) : [];
      const refined = (o.scale && o.scale.refined) || [];
      const todoAreas = areas.filter(a => !refined.includes(a.name)).map(a => a.name);
      if (todoAreas.length) {
        markBusy('省心托管（4/4）：正在请 ' + todoAreas.join('、') + ' 负责人细化设计……');
        await Promise.allSettled(todoAreas.map(name => api.runPlanner(reqId, 'refine', '', name)));
        if (!stillHere()) return;
        stepsDone.push('细化 ' + todoAreas.join('、') + ' 设计');
        await loadOutline();
        if (!stillHere() || !services.outlineState || !services.outlineState.latest || services.outlineState.approval) return;
      }

      // 5. Auto-fill any remaining unanswered questions with the first (recommended) option so user can approve in 1 click
      const finalOutline = services.outlineState.latest.outline;
      const openQs = (finalOutline.questions || []).filter(q => q.answer === null && q.options && q.options.length);
      if (openQs.length) {
        const next = clone(finalOutline);
        for (const q of next.questions) if (q.answer === null && q.options && q.options.length) q.answer = q.options[0];
        await api.editOutline(reqId, next, services.outlineState.latest.version);
        if (!stillHere()) return;
        stepsDone.push('按推荐预填 ' + openQs.length + ' 个默认项');
        await loadOutline();
      }
      autopilotNotice.set(reqId, stepsDone.join(' → '));
      renderOutline();
      if (services.state.handsOff === 'full') {   // inside the project's 7-day approval it starts by itself; otherwise 开工 asks once
        const started = await api.autoStartOutline(reqId).catch(() => null);
        if (!stillHere()) return;
        if (started && started.approved) {
          await loadOutline();
          showToast('大纲打磨好了，已在这个项目的授权内直接开工。做完会停下来给你看一眼');
          return;
        }
        showToast('大纲打磨好了。点「开工」时选「这个项目 7 天内」，以后就能直接开工');
        return;
      }
      showToast('省心托管已打磨好大纲，确认无误点「开工」即可');
    } catch (error) {
      if (error && /已取消/.test(plainError(error))) { await loadOutline(); return; }
      await loadOutline();
      showTrouble(ui.outlineError, plainError(error), plannerHelp('draft'));
    }
  }

  const plannerHelp = kind => {
    const request = services.current.id;
    return { request, provider: services.outlineState?.planner, retry: async () => { if (services.current && services.current.id === request) await runPlanner(kind); } };
  };

  function renderPlanningProgress(progress) {
    window.PlanningDisplay.outline($('outline-progress'), progress);
    if (progress) ui.outlineRunningText.textContent = progress.label;
  }
  setInterval(() => {
    if (!document.hidden && services.current && !ui.outlineRunning.hidden)
      window.PlanningDisplay.clocks();
  }, 1000);
  let planSaid = '';
  api.onPlannerProgress(message => {
    const { request, text, ended, project } = message;
    if (project && services.state.project?.id !== project) return;
    if (!services.current) {   // the outline's own step on its 过程卡; the words it prints meanwhile change nothing there
      const now = request + (ended ? '' : message.label);
      if (now !== planSaid) { planSaid = now; floorsSoon(); }
      return;
    }
    if (request !== services.current.id) return;
    if (text) {
      services.outlineLogBuffer = (services.outlineLogBuffer + text).slice(-20000);
      if (!ui.outlineLog.hidden && !services.outlineLogRaf) services.outlineLogRaf = requestAnimationFrame(flushOutlineLog);
    }
    if (ended && !message.progress) {
      renderPlanningProgress(null);
      loadOutline();
    } else if (services.outlineState && (message.phase || message.progress)) {
      const progress = ended ? message.progress : message;
      services.outlineState = { ...services.outlineState, running: true, progress };
      show(ui.outlineRunning, true);
      renderPlanningProgress(progress);
    }
  });
  ui.outlineStart.addEventListener('click', () => !plannerConnected(services.outlineState) ? openHelpers()
    : services.state.autopilot ? runAutopilotPlan() : runPlanner('draft'));
  if (ui.outlineFast) ui.outlineFast.addEventListener('click', () => act(async () => {
    const res = await api.fastStart(services.current.id);
    if (res && res.approved) ui.outlineError.textContent = '';
  }));
  // 「请 Gemini 挑毛病」「找几家 AI 审一下」 in the outline box: the critics it names (or the usual ones), not a rewrite
  const CRITIQUE_WORDS = /挑毛病|挑挑毛病|找毛病|点评|审一下|审一审|看看有什么问题|提提意见|评审/;
  function noteCritics() {
    const words = ui.outlineNote ? ui.outlineNote.value.trim() : '';
    if (!words || words.length > 40 || !CRITIQUE_WORDS.test(words) || !services.outlineState?.reviewer) return null;
    const ids = services.agentList.map(a => a.id);
    const named = ids.filter(id => { const n = nameOf(id).replace(/（.*）/, ''); return words.toLowerCase().includes(id.toLowerCase()) || (n && words.includes(n)); });
    if (named.length) return named;
    return /几家|多家|大家|都/.test(words) && ids.length > 1 ? ids.slice(0, 3) : defaultCritics();
  }
  function outlineGo() {
    const critics = noteCritics();
    if (critics) { ui.outlineNote.value = ''; renderAdopted(); runCritics(critics); }
    else runPlanner('revise');
  }
  ui.outlineRevise.addEventListener('click', outlineGo);
  ui.outlineNote.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !ui.outlineRevise.hidden) { event.preventDefault(); outlineGo(); }
  });
  ui.outlineCancel.addEventListener('click', () => api.cancelPlanner(services.current.id));
  ui.outlineLogToggle.addEventListener('click', () => {
    ui.outlineLog.hidden = !ui.outlineLog.hidden;
    if (!ui.outlineLog.hidden) flushOutlineLog();
    ui.outlineLogToggle.setAttribute('aria-expanded', String(!ui.outlineLog.hidden));
    ui.outlineLogToggle.textContent = ui.outlineLog.hidden ? '查看原始过程' : '收起过程';
  });
  ui.outlineNote.addEventListener('input', () => { autoGrow(ui.outlineNote, 160); renderAdopted(); });
  ui.outlineApprove.addEventListener('click', async () => {
    ui.outlineError.textContent = '';
    try {
      await stageDials.flush();
      await api.approveOutline(services.current.id, services.outlineState.latest.version);
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
    await loadOutline();
    await refreshHeader();
  });
  ui.outlineBack.addEventListener('click', async () => {
    openOutlineSeq++;
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    services.current = null;
    renderMain();
    await afterMotion(ui.outline, 220);
    if (!services.current) await refresh();
  });

  return { loadOutline, openOutline, link, openGithub, runAutopilotPlan, runPlanner, replayRequest,
    get openOutlineSeq() { return openOutlineSeq; }, set openOutlineSeq(value) { openOutlineSeq = value; }, clone,
    AI_COLOURS, mascotPicture, pickModule, clock, renderOutline, STEP_WORDS, dayTime, refreshHeader, code,
    requestTitle, act, renderWork, startPlanning, undoX };
} });
