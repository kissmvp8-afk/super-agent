'use strict';
// The page. Plain words, few buttons. Everything the user typed is shown with textContent only, never as HTML. A pasted API key goes
// straight to the app (saveKey) and is cleared from the page; the page never receives a key back.
(() => {
  const api = window.superAgent;
  // 模型排行榜（leaderboard.js）：顶栏按钮打开
  const openRanking = page => window.Leaderboard.open(api, document.getElementById('rank-open'), { page, nameOf: id => nameOf(id), onReset: () => { room.close(); window.MemoryPage.open('personal', '.mem-who'); } });
  document.getElementById('rank-open')?.addEventListener('click', () => openRanking());
  const $ = id => document.getElementById(id);
  const ui = {
    home: $('home'), homeNudge: $('home-nudge'), chat: $('chat'), pageTitle: $('page-title'), navHome: $('nav-home'),
    handsWrap: $('hands-wrap'),
    settings: $('settings'), settingsButton: $('settings-button'), settingsClose: $('settings-close'), helpers: $('helpers'),
    connectHint: $('connect-hint'), connectNow: $('connect-now'), note: $('status-note'), messages: $('messages'), empty: $('empty'),
    composer: $('composer'), rings: $('quota-rings'), input: $('input'), send: $('send'), error: $('error'),
    choices: $('provider-choices'), saveChoices: $('providers-save'), summary: $('choices-summary'), summaryText: $('choices-text'),
    editChoices: $('choices-edit'), editor: $('choices-editor'), connectStep: $('connect-step'), rolesStep: $('roles-step'),
    costStep: $('cost-step'), dial: $('dispatch-dial'), dialWords: $('dispatch-words'), bill: $('weekly-bill'),
    npmMissing: $('npm-missing'), updateAll: $('update-all'), list: $('helper-list'), roleList: $('role-list'),
    box: $('terminal-box'), tip: $('terminal-tip'), progress: $('terminal-progress'), bar: $('terminal-bar'), screen: $('terminal'), done: $('terminal-done'), closeTerminal: $('terminal-close'),
    outline: $('outline'), outlineBack: $('outline-back'), outlineMeta: $('outline-meta'), outlineRequest: $('outline-request'),
    outlineEmpty: $('outline-empty'), outlineEmptyText: $('outline-empty-text'), outlineStart: $('outline-start'),
    outlineRunning: $('outline-running'), outlineRunningText: $('outline-running-text'), outlineLog: $('outline-log'),
    outlineLogToggle: $('outline-log-toggle'), outlineCancel: $('outline-cancel'), outlineError: $('outline-error'),
    outlineBody: $('outline-body'), outlineApproved: $('outline-approved'), outlineBar: $('outline-bar'), outlineNote: $('outline-note'),
    outlineRevise: $('outline-revise'), outlineApprove: $('outline-approve'),
    working: $('working-chip'),
    workClosing: $('work-closing'), workStatus: $('work-status'), workLog: $('work-log'),
    detail: $('module-detail'),
    techBox: $('tech-box'), techToggle: $('tech-toggle'), techBody: $('tech-body'),
    workTeam: $('work-team'), habitChat: $('habit-chat'), habitWork: $('habit-work'),
    customStarters: $('custom-role-starters'), starterRoles: $('starter-roles'), customStep: $('custom-roles-step'), teamFlow: $('team-flow'), roleDetail: $('role-detail'), customActions: $('custom-role-actions'),
    customForm: $('custom-role-form'), customNew: $('custom-role-new'), customError: $('custom-role-error'), customPublic: $('custom-role-public'),
    publicRoles: $('public-roles'), teamImport: $('team-import'), teamBox: $('team-box'),
    projectsChoose: $('projects-choose'), projectsList: $('projects-list'), projectsEmpty: $('projects-empty'), projectsError: $('projects-error'),
    projectsSearch: $('projects-search'),
    sideLeft: $('side-left'), leftToggle: $('left-toggle'), leftClose: $('left-close'),
    floorNote: $('floor-note'),
    decisions: $('decisions'),
    permits: $('permits'), permitsError: $('permits-error'),
    permitsBody: $('permits-body'),
    delivery: $('delivery'),
    composerRefs: $('composer-refs'), refPicker: $('ref-picker'), refAdd: $('ref-add'),
    outlineRefs: $('outline-refs'), outlineFast: $('outline-fast'),
    shotModal: $('shot-modal'), shotTitle: $('shot-title'), shotImg: $('shot-img'), shotClose: $('shot-close'),
    phone: $('phone'), phoneQr: $('phone-qr'), phoneQrNote: $('phone-qr-note'), phoneCode: $('phone-code'), phoneCodeRow: $('phone-code-row'),
    phoneRemote: $('phone-remote'), phoneRemoteNote: $('phone-remote-note'), phoneRemoteGo: $('phone-remote-go'),
    phoneQrAgain: $('phone-qr-again'), phoneError: $('phone-error'), phoneList: $('phone-list'), phoneNone: $('phone-none'),
    projectHub: $('project-hub'), chatScroll: $('chat-scroll'), scrollBottom: $('scroll-bottom'),
    attentionButton: $('attention-button'), attentionPop: $('attention-pop'), attentionSub: $('attention-sub'), attentionList: $('attention-list'),
    autopilotButton: $('autopilot-button'), handsLabel: $('hands-label'),
    palette: $('palette'), paletteInput: $('palette-input'), paletteClose: $('palette-close'), paletteList: $('palette-list'),
  };
  // The projects panel on the left and the building architecture panel on the right can both fold away (remembered locally).
  const remembered = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; } };
  const remember = (key, yes) => { try { localStorage.setItem(key, yes ? '1' : '0'); } catch { /* only a convenience */ } };
  const rememberedText = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; } };
  const rememberText = (key, value) => { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } };
  let leftOpen = remembered('side.left', true);
  // Second opinions: the suggestions the user adopted (sent with the next revision).
  const adopted = new Map(); // 'version|provider|index' -> the suggestion's words
  let adoptedVersion = null;
  let state = { project: null, autopilot: false, handsOff: 'watch', providers: [], roles: [], recommendation: {}, keychain: false, customRoles: [], planRole: null, starters: [], rules: [], habit: null };
  let roleDraft = null;      // the role being written or changed in ④: {draft, replaces}
  const roleShares = new Map();   // role id -> {busy} | {preview} | {error} | {url}: sharing a role
  let publicRoles = null;    // the roles other people shared (public library), when the user asked to see them
  let detected = null;
  const providerEdits = new Map();   // only the boxes the user touched in this drawer
  let loadingProviderChoices = Promise.resolve();
  let editing = false;
  let term = null, fit = null, terminalId = null, terminalFor = null;
  let current = null;        // the request whose outline is open
  let outlineState = null;   // what the app last said about it
  let editingCard = null;    // which outline card is being edited: 'goal', a module index, or 'new'
  let workState = null;
  let applyNote = '';        // after putting the work in the project folder: whether a learned habit let it through, or a habit was just learned
  const PERMIT_LEARN_AFTER = 3;      // the work on the open request (after its outline is approved)
  const reviewDrafts = new Map();   // reasons typed for several pending criteria of one version, kept across redraws until sent
  let selected = null;       // the module whose details are shown under the tree
  let userChose = false;     // the user clicked a module: stop following the work
  let requestsById = new Map();
  let agentList = [];        // the AIs the user has connected, with their models (for labels and for changing who does a module)
  let editingWho = null;     // the module whose "由谁来做" is being changed
  let showTech = false;
  let boardPick = null;        // the module open under the whiteboard (one at a time), or null
  let showAllOpinions = false;   // the other AIs' suggestions: the first few, or all
  const shares = new Map();  // module index -> the desensitized preview being reviewed, or the result of sharing
  // Where the person is (UI-2): desktop launches straight into the last active project; empty welcome guide shows only when no project exists.
  let atHome = false;
  // "帮我解决": retries the app arranged for later (a used-up quota), by what they retry: key -> {timer, at}.

  // Workbench comfort & smoothness state: cached projects, filter/search, draft preservation, streaming log buffers, toast, theme.
  // 公告栏和「待你处理」上直接拍板（研究回头、会审分歧、专家草稿、失联训练止损、递单、联合训练、重开一层）；答完条目由电脑撤下
  async function decideOnBoard(it, value) {
      try {
        if (it.kind === 'pivot') await api.researchPivot({ project: it.project, request: it.request, pivot: it.pivot, approve: value });
        else if (it.kind === 'choose') { if (value.end) await api.researchEnd(it.request); else await api.researchChoose(it.request, value.pick); }
        else if (it.kind === 'field-verdict') await api.fieldVerdict({ project: it.project, request: it.request, ...(it.requests ? { requests: it.requests } : {}), go: value });
        else if (it.kind === 'paper-left') await api.paperLeft({ project: it.project, request: it.request, go: value });
        else if (it.kind === 'expert-draft') await api.experts(value ? 'keep' : 'discard', { id: it.draft });
        else if (it.kind === 'patrol' && value === 'stop' && it.request) await api.researchStop(it.request);
        else if (it.kind === 'ticket') {
          const res = await api.ticketDecide({ project: it.project, floor: it.floor, ticket: it.ticket, ...value });
          showToast(!value.approve ? '好，这张递单不做了' : res?.needsConfirmation ? '补充好了，执行员拟好步骤后再请你确认一次' : '好，交给这一层去做');
        } else if (it.kind === 'joint-plan') await api.researchJoint({ project: it.project, floor: it.floor, joint: it.joint, approve: value });
        else if (it.kind === 'synthesis') { const r = await api.redoSynthesis({ project: it.project, floor: it.floor }); showToast(r?.ok ? '综合写好了，已交给上一层' : '综合还没写成，稍后可以再试'); }
        else if (it.kind === 'reopen') {
          const p = projectsCache.find(x => x.cityId === it.project);
          if (p && p.folder !== state.project?.folder) await goTo(p.folder, null, it.floor);
          await api.resolveFloorReopen(it.floor, value, it.ticket);
          await loadFloors();
        } else if (it.kind === 'gemini-member-report') {   // 「跳过会员报告，继续查论文」 on a card in the 总管's conversation (card-actions.js)
          const r = await api.cardAct({ project: it.project, request: it.request, act: { do: 'member-skip' } });
          if (r.words) showToast({ text: r.words, tone: 'ok' });
        } else await api.reviewChoice({ project: it.project, request: it.request, item: it.item, side: value });
      } catch (error) { ui.error.textContent = plainError(error); throw error; }
      await refresh();
  }
  // A card answered on the island/attention/board: the same three ways as the cards in the 总管's conversation (chooseNeed).
  const folderOfCard = it => projectsCache.find(p => p.cityId === it.project)?.folder || null;
  // 「继续」 (stop-work.js resume), in whichever project each of them is. What must be agreed to first asks above its own chat: go there.
  async function goOnWith(list) {
    let did = false, asks = null, words = '';
    for (const x of list) {
      try {
        const r = await api.goOnRequest(x.request, x.folder);
        if (r.asks) asks ||= x; else if (r.did) did = true;
        if (!r.did) words = r.text;
      } catch (error) { words = plainError(error); }
    }
    await loadProjects();
    if (asks) { await goTo(asks.folder, asks.request, null, { page: true }); return 'open'; }
    if (!did) throw new Error(words || '没能接上，请再试一次');
    if (words) showToast({ text: words, tone: 'warn' });   // one of several did not
    return 'done';
  }
  const CARD_ACTS = new Set(['start', 'apply', 'merge', 'rent', 'road', 'ethics', 'pay', 'limit', 'idea', 'proof', 'fetch', 'say', 'member-skip']);   // card-actions.js
  async function decideHome(c, i, reason) {
    const o = c.options[i], a = o?.act, live = district.items.find(x => x.id === c.id);
    if (!a || a.do === 'open') {
      if (live) { markSeen([live.id]); await openAttention(live); }
      else if (c.request) openById(c.request);
      return 'open';
    }
    if (a.do === 'fix') {
      if (!live?.trouble) throw new Error('这件事已经处理好了');
      const how = await mendNow(live.trouble, { folder: folderOfCard(live) });
      await loadProjects();
      return how === 'later' ? 'open' : 'done';
    }
    if (a.do === 'go-on') return goOnWith(a.list || [{ request: c.request, folder: folderOfCard(c) }]);
    if (a.do === 'answer' && a.why && !reason) return 'reason';
    if (a.do === 'answer' || CARD_ACTS.has(a.do)) {   // done in the project the card belongs to, wherever the person is
      let r;
      try { r = await api.cardAct({ project: c.project || null, request: c.request || null, act: a, reason: reason || null }); }
      catch (error) { projectsSoon(); throw error; }   // part of it may have been done
      if (r.words) window.Isle.say($('isle'), { text: r.words, tone: 'ok' });
      await refresh();
      await loadProjects();
      return r.how;
    }
    if (!live) throw new Error('这件事已经变了，打开「待你处理」看看现在的样子');
    await decideOnBoard(live, a.value);
    return 'done';   // decideOnBoard refreshes by itself
  }
  let projectsCache = [];
  let projectsLoaded = false;
  let projectsSig = '';
  let messagesSig = '', checklistFolder = null, waitingHere = new Set();
  let projectQuery = '';
  const SEARCH_FROM = 6;     // more projects than this: the projects panel shows its search box
  const retryDrafts = new Map();   // 'req|mod' -> { note, handoff }
  const talkDraft = { to: 'all', text: '', reply: null };
  let workLogBuffer = '';
  let outlineLogBuffer = '';
  let workLogRaf = 0;
  let outlineLogRaf = 0;
  const autopilotNotice = new Map();   // request id -> plain summary of what autopilot auto-polished

  const show = (el, yes) => { el.hidden = !yes; };
  // ---- the building (floors.js) and research floors (research.js) -----------------------------------------------------------
  let floorsData = { floors: [], templates: {} };
  let floorsFolder = null, itemsFolder = null;   // whose floors and requests those are
  let selectedFloor = null;          // the floor the user picked: the requests below and the input box are about it
  const floorOf = new Map();         // request id -> its floor
  let documentOpen = null;
  let researchOpen = false;          // the open request is on a research floor: its page is research.js
  let floorsView = null, researchView = null, floorNote = null;
  // Pages, side panels, drawers and the code view arrive and leave by themselves: motion.css gives each a way in and a way out
  // (CSS transitions on [hidden], so showing it again halfway through simply turns it round). Kept as a name for the places
  // that mean "this one moves".
  const glide = (node, yes) => { node.hidden = !yes; };
  // A change that gives the big frames of the page another place (the list pane folded away, 聚焦 to 三框, the side panel coming): the page is laid
  // out once, at its end, and every frame that was there before glides over from where it stood. Turned round halfway it goes on from there.
  const frames = () => [ui.home, ui.chat, ui.outline, $('document-page'), $('research-page'), $('stage'), $('ws-workflow'), $('ws-artifacts')].filter(n => n && !n.hidden);
  const inScene = change => { if (window.Motion) window.Motion.flow(frames, change, { by: 'foot' }); else change(); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  // (2026-12-11) a line icon from icons.js; the old typed glyph only if that script is missing
  const ico = (name, glyph) => (window.Icon ? window.Icon(name) : document.createTextNode(glyph));
  const plainError = error => String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const chosen = () => state.providers.filter(p => p.chosen);
  const nameOf = id => (state.providers.find(p => p.id === id) || {}).name || '';
  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const afterMotion = (node, ms = 360) => reducedMotion() ? Promise.resolve() : new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); node.removeEventListener('transitionend', onEnd); resolve(); };
    const onEnd = e => { if (e.target === node) finish(); };
    const timer = setTimeout(finish, ms);
    node.addEventListener('transitionend', onEnd);
  });
  function showToast(message) {
    window.Isle.say($('isle'), message);   // everything the app says is said by the island (2026-12-22), one at a time
  }
  // Enter sends, Shift+Enter is a new line. While an input method (拼音、日文…) is still composing, Enter only commits the
  // characters: isComposing covers most cases, keyCode 229 covers WebKit/Chromium on macOS, where the committing Enter's keydown
  // can arrive with isComposing already false.
  function enterSends(ta, submit) {
    let composing = false;
    ta.addEventListener('compositionstart', () => { composing = true; });
    ta.addEventListener('compositionend', () => { setTimeout(() => { composing = false; }, 0); });
    ta.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
      if (event.isComposing || composing || event.keyCode === 229) return;
      event.preventDefault();
      submit();
    });
  }

  function autoGrow(ta, maxHeight = 160) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(maxHeight, Math.max(ta.scrollHeight, 26)) + 'px';
    ta.style.overflowY = ta.scrollHeight > maxHeight ? 'auto' : 'hidden';   // no stray scroll arrows on a one-line box
  }


  // 要你管多少: one switch, three levels (settings.js HANDS_OFF). The red lines are asked at every level, and every level stops once
  // at the end before anything goes into the project folder.
  const HANDS = [
    { id: 'watch', name: '我盯着', words: '大纲你来确认，截图和要你亲自试的标准你来验收。' },
    { id: 'easy', name: '省心托管', words: 'AI 自己打磨大纲、自己验收，中途不打扰你；做完停一次给你看。' },
    { id: 'full', name: '全交给 AI', words: '在省心托管之上，打磨好的大纲在这个项目的 7 天授权内直接开工。' },
  ];
  const handsOf = () => HANDS.find(h => h.id === (state && state.handsOff)) || HANDS[0];
  function renderAutopilot() {
    if (!ui.autopilotButton) return;
    // 我盯着 is how it is unless the person said otherwise, so the island says nothing of it (2027-01-01)
    const level = handsOf(), said = level.id !== 'watch' && !atHome;
    const change = () => { show(ui.handsWrap, said); ui.autopilotButton.classList.toggle('on', level.id !== 'watch'); if (said) ui.handsLabel.textContent = level.name; };
    if (ui.handsWrap.hidden === said || (said && ui.handsLabel.textContent !== level.name)) inIsle(() => { change(); window.Isle?.sync($('isle')); }); else change();
  }
  async function setHands(level) {
    if (level === handsOf().id) return;
    try {
      state = await api.setHandsOff(level);
      renderAutopilot();
      tellDesk();
      if (level !== 'watch' && current && workState && !workState.finished && !workState.defer_person) {
        await api.setDeferPerson(current.id, true, false);
        await loadOutline();
      }
      showToast('已切换到「' + handsOf().name + '」：' + handsOf().words);
    } catch (error) {
      showToast(plainError(error));
    }
  }

  // ---- header and main ------------------------------------------------------------------------------------------------------
  function renderHeader() {
    show($('direct-start'), !chosen().some(p => p.ready));
    renderAutopilot();
    renderHabits();
    markPages();
    show(ui.connectHint, Boolean(state.project) && !state.providers.some(p => p.chosen && p.ready));
    renderAttention();
  }
  // 灵动岛 (isle.js, isle-figure.js): the capsule draws the work that is going on and not already drawn in front of the person; opened,
  // the sheet lists what waits for them and every project with where it stands.
  function isleStopping() {
    return (state.working || []).filter(a => a.stopping).map(a => {
      const item = requestsById.get(a.request);
      return { label: item ? item.text.slice(0, 30) : '一条需求', sub: state.project?.name || '', stopping: true,
        onOpen: () => { closeAttention(); if (item) openOutline(item); } };
    });
  }
  // what the person told to stop, the open project's first: 「继续」 is one tap away in the capsule
  function heldWorks() {
    const here = state.project?.folder || null;
    return projectsCache.filter(p => !p.archived && !p.error).flatMap(p => (p.brief?.floors || []).flatMap(f => (f.rooms || []).filter(r => r.paused && !r.running && !r.need)
      .map(r => ({ request: r.id, folder: p.folder, project: p.name, name: heldName(r.text) || f.name })))).sort((a, b) => Number(b.folder === here) - Number(a.folder === here));
  }
  const heldName = text => { const s = Array.from(String(text || '').split(/\r?\n/)[0].trim()); return s.length > 12 ? s.slice(0, 12).join('') + '…' : s.join(''); };
  async function goOnHeld() {
    const list = heldWorks(), card = window.Isle.heldCard(list);
    if (card) { openIsleAsk(card); return 'open'; }
    if (!list.length) return 'open';
    const how = await goOnWith(list);
    if (how === 'done') window.Isle.say($('isle'), { text: '接着做了：' + list[0].name, tone: 'ok' });
    return how;
  }
  let sheetAlone = false;   // opened for the only thing there is: one paused or one stopping piece of work, which then has its row too
  function renderIsle() {
    const root = $('isle');
    if (!root || !window.Isle) return;
    // 2026-12-17: the capsule does not say 「正在做…」 in words — the left panel and the skyline already show who is at work.
    const stopping = isleStopping();
    const halting = !stopping.length ? ui.working.textContent : stopping.length === 1 ? '正在停下：' + stopping[0].label.slice(0, 16) : '正在停下 ' + stopping.length + ' 件';
    if (ui.working.hidden !== !stopping.length || ui.working.textContent !== halting) inIsle(() => { show(ui.working, stopping.length > 0); ui.working.textContent = halting; window.Isle.sync(root); });
    if (stopping.length) {
      ui.working.title = stopping.map(r => r.label + (r.sub ? '（' + r.sub + '）' : '')).join('\n');
    }
    // the open project's own work is drawn beside the chat, on its request page or on its experiment page
    const drawn = !atHome && state.project && (stageOn || current) ? state.project.folder : null;
    window.Isle.show(root, window.IsleFigure.pick(projectsCache, { shown: drawn }));
    const halted = heldWorks();
    window.Isle.held(root, halted.map(({ request, name, project }) => ({ id: request, name, project })), { onGo: goOnHeld, onOpen: event => toggleIsle(event, event.currentTarget) });
    window.Isle.paused($('isle-paused'), halted.map(x => ({ id: x.request, label: x.name, sub: x.project, kind: 'todo',
      go: { label: '继续', run: async () => { const how = await goOnWith([x]); if (how === 'open') closeAttention(); return how; } },
      onOpen: () => { closeAttention(); goTo(x.folder, x.request); } })), sheetAlone);
    if (isleAsk?.startsWith('held:') && isleAsk !== window.Isle.heldCard(halted)?.id) closeIsleAsk();
    window.Isle.working($('isle-working'), stopping, sheetAlone);
    // the last thing on the open sheet was dealt with: it does not stay open with nothing on it
    if (!ui.attentionPop.hidden && !isleOpening && !collectAttention().length && !halted.length && !stopping.length) closeAttention();
    window.Isle.sync(root);
    tellDesk();
  }

  // 等你定 (2026-12-22): the capsule grows into the card of one thing that waits, and one tap settles it. Only what a tap can settle
  // here: starting work, putting it in the project, paying and the red lines keep their own confirmation (chat-ask.js).
  let isleAsk = null, isleAskTimer = 0;
  const settles = c => Boolean(c && c.options.some(o => o.act && o.act.do !== 'open'));
  // going on is one tap, without the card: the recommended way of what broke or stopped halfway
  const quickOf = c => { const o = c?.options[c.recommended]; return ['fix', 'go-on'].includes(o?.act?.do) ? { label: o.label, i: c.recommended } : null; };
  const isleCard = id => (district.cards || []).find(c => c.id === id && settles(c)) || null;
  const liveOf = request => { for (const p of projectsCache) for (const f of p.brief?.floors || []) for (const r of f.rooms || []) if (r.id === request) return r.live || null; return null; };
  function closeIsleAsk() {
    clearTimeout(isleAskTimer);
    if (!isleAsk) return;
    isleAsk = null;
    glide($('isle-ask'), false);
    window.Isle.closeAsk($('isle'));
  }
  async function pickCard(c, i, reason = null) {   // reason: which of the option's own reasons
    const how = await decideHome(c, i, Number.isInteger(reason) ? c.options[i].reasons?.[reason] : null);
    if (how === 'reason') {   // not the recommended one: it asks why, in its own place
      const live = district.items.find(x => x.id === c.id);
      if (live) await openAttention(live); else if (c.request) openById(c.request);
    }
    return how;
  }
  window.addEventListener('isle-share-open', () => { closeAttention(); closeIsleAsk(); });
  function openIsleAsk(c, { brief = false, error = '' } = {}) {
    closeAttention();
    window.ShareIsle?.fold();
    isleAsk = c.id;
    const box = $('isle-ask'), it = district.items.find(x => x.id === c.id);
    if (box.hidden) window.Settle.anew(box);
    box.replaceChildren(window.Isle.askCard({ ...c, why: c.why || c.trouble?.advice || '' }, { live: c.kind === 'choose' ? liveOf(c.request) : null,
      onLater: () => { markSeen([c.id]); closeIsleAsk(); },
      onOpen: it ? () => { markSeen([c.id]); closeIsleAsk(); openAttention(it); } : null,
      onPick: async (i, reason) => {
        clearTimeout(isleAskTimer);
        const how = await pickCard(c, i, reason);
        closeIsleAsk();
        if (how === 'done') window.Isle.say($('isle'), { text: c.options[i].label, tone: 'ok' });
        return how;
      } }));
    if (error) box.querySelector('.isle-card-error').textContent = error;
    window.Isle.sync($('isle'));
    window.Isle.openAsk($('isle'));
    glide(box, true);
    // it came by itself: it folds back when nobody turns to it, and 待你处理 keeps it
    const fold = () => { isleAskTimer = setTimeout(() => (box.matches(':hover, :focus-within') ? fold() : closeIsleAsk()), 14000); };
    clearTimeout(isleAskTimer);
    if (brief) fold();
  }
  document.addEventListener('pointerdown', event => { if (isleAsk && !event.target.closest('#isle-ask')) closeIsleAsk(); });
  // Something new waits: another project's opens as a card at once; the one in front of the person already shows its own card
  // (the home deck, the chat room), so the capsule only says it.
  // What broke somewhere else is only said too: it can wait, and its picture opens with a tap instead of covering what is being read.
  async function goQuick(id) {
    const c = isleCard(id), quick = quickOf(c);
    if (!quick) return;   // settled meanwhile
    try { if (await pickCard(c, quick.i) === 'done') window.Isle.say($('isle'), { text: '接着做了', tone: 'ok' }); }
    catch (error) { openIsleAsk(isleCard(id) || c, { error: plainError(error) }); }
  }
  function isleNews(it) {
    if (it.kind === 'choice' && !atHome && document.hasFocus() && it.project === projectsCache.find(p => p.folder === state.project?.folder)?.cityId) return;   // the question itself just appeared in the conversation in front
    const c = isleCard(it.id), inView = atHome || it.project === projectsCache.find(p => p.folder === state.project?.folder)?.cityId;
    if (c && !c.trouble && !quickOf(c) && !inView && document.hasFocus() && !isleAsk && !window.ShareIsle?.isOpen() && ui.attentionPop.hidden) { openIsleAsk(c, { brief: true }); return; }
    window.Isle.flash($('isle'), [it.projectName, it.label].filter(Boolean).join(' · '),
      () => { if (isleCard(it.id)) openIsleAsk(isleCard(it.id)); else { markSeen([it.id]); openAttention(it); } },
      c && (quickOf(c) ? { label: quickOf(c).label, run: () => goQuick(it.id) } : { label: '现在选', run: () => { if (isleCard(it.id)) openIsleAsk(isleCard(it.id)); } }));
  }
  // The same capsule on the desktop while the person is in another program (desk-isle.js): it draws what this page tells it.
  const deskOn = $('desk-isle-on');
  api.isleDeskOn?.().then(on => { deskOn.checked = on !== false; }).catch(() => {});
  deskOn?.addEventListener('change', async () => { try { deskOn.checked = await api.isleDeskOn(deskOn.checked); } catch (error) { showToast(plainError(error)); } });
  // 手机灵动岛 (pushward.js): a PushWard key in the keychain, then the switch; the key itself never comes back to this page
  const pw = { on: $('pushward-on'), keyRow: $('pushward-key-row'), key: $('pushward-key'), actions: $('pushward-actions'), note: $('pushward-note') };
  const pwTime = ms => new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  function pwShow(st, said = '') {
    if (!pw.on || !st) return;
    pw.on.checked = st.on === true;
    pw.on.disabled = !st.hasKey;
    pw.keyRow.hidden = st.hasKey;
    pw.actions.hidden = !st.hasKey;
    const lines = [];
    if (said) lines.push(said);
    if (!st.keychain && !st.hasKey) lines.push('这台电脑没有可用的系统钥匙串，没法安全保存 Key。');
    else if (!st.hasKey) lines.push('在 iPhone 上装 PushWard（App Store 免费），打开后新建一个集成 Key（Integration key），复制过来贴上。会发到 PushWard 的有：项目名、任务的头 40 个字、进度那句话和推荐的选项、小图上的数（研究的指标名和数值、模块数、写作百分比）。');
    else if (st.badKey) lines.push('PushWard 不认这个 Key，请换一个。');
    else {
      lines.push('本月已推 ' + st.used + ' / ' + st.limit + ' 次' + (st.on ? '，正在亮着 ' + st.live + ' 条（最多 ' + st.maxLive + ' 条）' : '') + '。');
      if (st.lastSentAt) lines.push('上次推送 ' + pwTime(st.lastSentAt) + '。');
      if (st.pausedUntil) lines.push('暂停到 ' + pwTime(st.pausedUntil) + '。');
    }
    if (st.lastError?.text && !said) lines.push(st.lastError.text);
    pw.note.textContent = lines.join(' ');
  }
  const pwRun = async (job, said) => { try { pwShow(await job(), said || ''); } catch (error) { pw.note.textContent = plainError(error); } };
  if (pw.on && api.pushwardStatus) {
    api.pushwardStatus().then(st => pwShow(st)).catch(() => {});
    pw.on.addEventListener('change', () => pwRun(() => api.pushwardOn(pw.on.checked), pw.on.checked ? '已打开：任务换一段时会推到手机。' : '已关掉，手机上亮着的已经收掉。'));
    $('pushward-save').addEventListener('click', async () => {
      const key = pw.key.value; pw.key.value = '';
      await pwRun(() => api.pushwardSetKey(key), 'Key 存好了。点「测试连接」看看，再打开上面的开关。');
    });
    pw.key.addEventListener('keydown', e => { if (e.key === 'Enter') $('pushward-save').click(); });
    $('pushward-test').addEventListener('click', async () => {
      pw.note.textContent = '正在连 PushWard……';
      try { const st = await api.pushwardTest(); pwShow(st, '连上了。本月实时活动更新已用 ' + st.used + ' / ' + st.limit + ' 次。'); } catch (error) { pw.note.textContent = plainError(error); }
    });
    $('pushward-demo').addEventListener('click', () => pwRun(() => api.pushwardDemo(), '发了一条试的，看看手机灵动岛；20 秒后自动收掉（占 2 次）。'));
    $('pushward-change').addEventListener('click', () => { pw.keyRow.hidden = false; pw.key.focus(); });
    $('pushward-remove').addEventListener('click', () => pwRun(() => api.pushwardRemoveKey(), 'Key 删掉了，推送也关了。'));
  }
  const devTools = $('dev-tools-on');
  api.devTools?.().then(on => { devTools.checked = on === true; }).catch(() => {});
  devTools?.addEventListener('change', async () => { const on = devTools.checked; try { devTools.checked = await api.devTools(on); } catch (error) { devTools.checked = !on; showToast(plainError(error)); } });
  const shareAuto = $('share-auto-on');
  api.shareAuto?.().then(on => { shareAuto.checked = on === true; }).catch(() => {});
  api.onShareAuto?.(on => { shareAuto.checked = on === true; });
  shareAuto?.addEventListener('change', async () => { const on = shareAuto.checked; try { shareAuto.checked = await api.shareAuto(on); } catch (error) { shareAuto.checked = !on; showToast(plainError(error)); } });
  api.onPhonePaired?.(name => showToast({ text: `${name} 连上了`, tone: 'ok' }));
  // what the capsule in the app says when nothing is going on and nothing waits: the one on the desktop then says the same
  function isleRest() {
    if (!ui.working.hidden) return ui.working.textContent;
    const share = $('isle-share-chip');
    if (share && !share.hidden) return share.textContent;
    if (window.ShareIsle?.isOpen()) return '分享到愚公';
    return ui.handsWrap && !ui.handsWrap.hidden ? '托管 · ' + handsOf().name : '';
  }
  window.addEventListener('isle-share-rest', () => tellDesk());
  let deskSig = '';
  const deskLater = new Set();
  function tellDesk() {
    if (!api.isleDesk) return;
    // put off with 「稍后」: it does not come out by itself again, a tap on 待你处理 unfolds it, the one put off longest first
    const cards = (district.cards || []).filter(settles), halted = heldWorks(), forDesk = c => ({ id: c.id, question: c.question, where: c.where, projectName: c.projectName,
      why: c.why || c.trouble?.advice || '', recommended: c.recommended, opens: c.options.some(o => o.act?.do === 'open'), detail: c.detail || '', options: c.options.map(o => ({ label: o.label, consequence: o.consequence, reasons: o.reasons || [] })), live: c.kind === 'choose' ? liveOf(c.request) : null });
    const fresh = cards.find(x => !deskLater.has(x.id)), c = fresh || [...deskLater].map(id => cards.find(x => x.id === id)).find(Boolean) || null;
    const view = { items: window.IsleFigure.urgent(projectsCache, state.project?.folder).slice(0, 4), waits: district.items.length, seen: district.items.every(it => it.seen), rest: isleRest(),
      held: { items: halted.map(({ request, name, project }) => ({ id: request, name, project })) },
      card: c && { ...forDesk(c), later: !fresh } };
    const sig = JSON.stringify(view);
    if (sig === deskSig) return;
    deskSig = sig;
    api.isleDesk(view);
  }
  api.onIsleAct?.(async ({ token, act, id, option, reason }) => {
    const c = (district.cards || []).find(x => x.id === id);
    let answer = { how: 'open' };
    try {
      if (act === 'later') { deskLater.delete(id); deskLater.add(id); answer = { how: 'done' }; tellDesk(); }
      else if (act === 'go-on') {
        const one = heldWorks().find(x => x.request === id);
        if (!one) throw new Error('这件已经接上了，或者不在做了');
        answer = { how: await goOnWith([one]) };
      }
      else if (act === 'go-on-all') {
        const all = heldWorks();
        if (!all.length) throw new Error('都已经接上了，或者不在做了');
        answer = { how: await goOnWith(all) };
      }
      else if (act === 'pick') {
        if (!c || !c.options[option]) throw new Error('这件事已经变了，打开软件看看现在的样子');
        answer = { how: await pickCard(c, option, reason) };
      } else if (c) { const it = district.items.find(x => x.id === id); if (it) await openAttention(it); }
      else goHome();
    } catch (error) { answer = { how: 'error', words: plainError(error) }; }
    api.isleActed(token, answer);
  });

  let isleFresh = null;   // how many unseen things waited last time: one more flares the capsule

  let projectFiles = null;
  function renderMain() {
    projectFiles?.render();
    const home = !state.project;
    atHome = home;
    glide(ui.home, home);
    glide(ui.chat, !home && !current);
    glide(ui.outline, !home && Boolean(current) && !researchOpen && !documentOpen);
    glide($('document-page'), !home && Boolean(current) && Boolean(documentOpen));
    glide($('research-page'), !home && Boolean(current) && researchOpen);
    renderAutopilot();
    renderIsle();
    markPages();
    renderNudge();
    syncThree();
    syncStage();
    renderSides();
    renderRecents();
  }

  // ---- 三框工作台 (three-pane.js, 2026-12-30 UI-4) ---------------------------------------------------------------------------------
  // The same two panes as the floating 白板, moved into the main area over and beside the chat; the chat itself never moves.
  // var, not let: renderMain runs before the lines below on start-up
  var threeView = null, threeOn = false, threeSeen = false, threeFolder = null, threeTask = null;   // threeTask: the request the panes stand on
  const usesThree = () => Boolean(threeView?.on && state.project && !atHome);
  function syncThree() {
    if (!window.ThreePane) return;
    threeView ||= window.ThreePane.mount({ main: document.querySelector('.shell > main'), switcher: $('view-mode-switch'), scroller: ui.chatScroll, toast: showToast, onChange: turnThree });
    if (state.project && threeFolder !== state.project.folder) { threeFolder = state.project.folder; threeTask = null; teamPick = null; }
    const on = usesThree(), shown = on && !current;
    if (on !== threeOn) {
      threeOn = on;
      if (on && !boardFull.hidden) shutBoard();
      // back to 聚焦: what stands in the two frames goes with them, and is put away once they are gone
      if (on || window.Motion.calm()) placePanes(); else setTimeout(placePanes, window.Motion.ms('exit'));
      renderBoard();
    }
    threeView.show(shown);
    if ($('ask-done').dataset.folder !== state.project?.folder) $('ask-done').hidden = true;
    // what changed while a request's page stood in front of the panes was not read: it is now
    const back = shown && !threeSeen, elsewhere = shown && teamFolder !== state.project.folder;
    threeSeen = shown;
    renderRoomHead();
    if (back || elsewhere) void loadTeam();
  }
  // 聚焦 ↔ 三框: the chat goes over to its other place as one thing. Its lines break anew there, so it comes up again on the way.
  function turnThree() {
    const was = threeSeen;
    inScene(() => renderMain());
    if (was !== threeSeen && !ui.chat.hidden) window.Motion.animate(ui.chat, [{ opacity: threeSeen ? .4 : 0 }, { opacity: 1 }], { duration: 'base', delay: threeSeen ? 0 : 'stagger', easing: 'out', fill: 'backwards' });
  }
  // where the two panes stand now: in the main area, or in the floating 白板. They are moved, not made again: what is chosen, unfolded and read stays.
  const paneHost = name => $((threeOn ? 'ws-' : 'board-') + name);
  function placePanes() {
    for (const name of ['workflow', 'artifacts']) {
      const from = $((threeOn ? 'board-' : 'ws-') + name);
      if (from.firstChild) paneHost(name).replaceChildren(...from.childNodes);
    }
    if (threeOn) $('room-pins').append($('board-pins')); else boardFull.append($('board-pins'));
  }
  // 「聚焦 | 三框」 is there while the chat of a project is: not on the welcome page, a request's page, or under a page that covers it
  function renderViewMode() { show($('view-mode-switch'), Boolean(state.project) && !atHome && !current && !room.isOpen && !overPages.some(p => p.page.isOpen())); }
  function renderRoomHead() {
    if (!threeOn) return;
    const floor = selectedFloor && (floorsData.floors || []).find(f => f.id === selectedFloor);
    const topo = teamFolder === state.project.folder ? window.WorkflowPane.topology({ floors: teamFloors }) : null;
    let team = [...new Set([topo?.lead, ...(topo?.agents || [])].map(n => n?.provider).filter(Boolean))];
    if (!team.length) team = state.providers.filter(p => p.chosen && p.ready).map(p => p.id);
    const sign = JSON.stringify([state.project.name, floor?.name, team]);
    if ($('room-head').dataset.sign === sign) return;
    $('room-head').dataset.sign = sign;
    $('room-head-name').textContent = state.project.name + (floor ? ' · ' + floor.name : '');
    $('room-head-sub').textContent = team.length ? team.length + ' 位 AI 助手与你' : '还没有连接 AI 助手';
    $('room-faces').replaceChildren(...team.slice(0, 6).map(id => { const f = el('span', 'room-face'); f.title = nameOf(id); window.AiFace.fill(f, id); return f; }));
  }
  // A request chosen from the breadcrumb, the list, ⌘K or the island: in 三框 the panes turn to it; in 聚焦 its page opens.
  async function goTask(request, module = null) {
    if (!usesThree()) return openById(request);
    closePages(); room.close();
    leavePage();
    threeTask = request;
    teamPick = { request, module };
    takePick();
    renderMain();
    renderHeader();
    await loadTeam();
  }
  function leavePage() { current = null; outlineState = null; documentOpen = false; researchOpen = false; }
  // the panes on what was asked for, as soon as they know of it
  function takePick() {
    if (!teamPick || !workflow || teamFolder !== state.project?.folder) return false;
    const pick = teamPick;
    const onMap = workflow.selectNode({ floor: pick.floor, request: pick.request });
    const below = artifacts.focusTarget(onMap && !Number.isInteger(pick.module) ? { ...workflow.selected } : pick);
    if (onMap || below) teamPick = null;
    return onMap || below;
  }
  document.addEventListener('ask-answered', e => {
    const box = $('ask-done');
    box.firstElementChild.textContent = e.detail.word + ' · ' + e.detail.message;
    box.dataset.folder = state.project?.folder || '';
    box.hidden = false;
  });

  // ---- the project's main area (stage.js, 2026-12-12) --------------------------------------------------------------------------
  // In a project the chat room keeps the middle and a side panel on its right shows what matters most in its kind of work (the 白板,
  // experiment curves, the manuscript, the design wall; 2026-12-16 用户：对话框占大头、主区和白板合成侧栏). Only in a window wide
  // enough for both, and only when there is something to draw.
  // var, not let: renderMain runs before the lines below on start-up
  // where the talk and the stage were last seen side by side: measured by the browser when they change, so leaving costs no layout
  var unstaging = 0;
  const stood = new Map(), standing = new ResizeObserver(() => { if (stageOn && !ui.chat.hidden) for (const n of [ui.chat, $('stage')]) stood.set(n, [n.offsetLeft, n.offsetWidth]); });
  var stageView = null, stageItems = [], stageOn = false, designData = [], designFolder = null, designFocus = null, designIssue = null, designJump = null;
  var roomOpen = false;
  var stageRoom = window.matchMedia('(min-width: 1100px)');
  function syncStage() {
    const inRoom = !atHome && Boolean(state.project) && !current;
    if (inRoom && !roomOpen) window.Room?.growAgain(document);   // the report cards' small curves grow each time the room is opened
    roomOpen = inRoom;
    if (!window.Stage || !$('stage')) return;
    if (!stageView) {
      stageView = window.Stage.mount($('stage'), {
        api, reopenHost: ui.chat, addDraft: addChatDraft,
        designContext, designFocus: () => designFocus,
        open: id => openById(id),
        toast: e => showToast(typeof e === 'string' ? e : plainError(e)),
        say: (floorId, words) => {
          const f = floorId && (floorsData.floors || []).find(x => x.id === floorId);
          ui.input.value = window.Room.address(words, f || null, floorsData.floors || []);
          ui.input.dispatchEvent(new Event('input'));
          ui.input.focus();
          ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
        },
        scene: inScene,
        onLayout: on => {
          if (on === stageOn) return;
          stageOn = on;
          placeDesignEntry();
          const main = document.querySelector('.shell > main'), both = [ui.chat, $('stage')];
          const mine = ++unstaging;
          for (const n of both) n.classList.remove('was-aside');
          if (on || !ui.chat.hidden || !stood.size || window.Motion.calm()) main.classList.toggle('staged', on);
          else {   // another page comes: the talk and the stage fade side by side, as they stood
            for (const n of both) { const [x, w] = stood.get(n); n.style.setProperty('--was-x', x + 'px'); n.style.setProperty('--was-w', w + 'px'); n.classList.add('was-aside'); }
            Promise.allSettled(both.flatMap(n => n.getAnimations()).map(a => a.finished)).then(() => { if (mine === unstaging) { main.classList.remove('staged'); for (const n of both) n.classList.remove('was-aside'); } });
          }
          if (on) for (const n of both) standing.observe(n); else standing.disconnect();
          renderSides();
        },
      });
    }
    if (!$('stage').querySelector(':scope > .stage-resizer')) sideResizer($('stage'));
    const on = !atHome && Boolean(state.project) && !current && stageRoom.matches && !usesThree();
    stageView.update(on ? { folder: state.project.folder, floors: floorsData.floors || [], items: stageItems, designs: designFolder === state.project.folder ? designData : [],
      designHint: Boolean(designFolder === state.project.folder && designIssue) || /设计|海报|标志|画册|界面/.test(state.project.name || '') } : null);
    placeDesignEntry();
  }
  // no main area (a window too narrow for it): 设计稿 opens from the chat's top line, only while there is a design to see
  function placeDesignEntry() {
    $('design-entry').hidden = stageOn || !(state.project && designFolder === state.project.folder && designData.length);
  }
  stageRoom.addEventListener('change', () => syncStage());
  // the side panel's left edge drags it wider or narrower (2026-12-16 用户：侧栏要大一点); a double click goes back to the default
  function sideResizer(stage) {
    const main = document.querySelector('.shell > main'), KEY = 'stage.side.w';
    const grip = el('div', 'stage-resizer');
    grip.setAttribute('aria-hidden', 'true'); grip.title = '左右拖动调整侧栏宽度，双击还原';
    const apply = w => { if (w) main.style.setProperty('--stage-side', w + 'px'); else main.style.removeProperty('--stage-side'); };
    const fit = w => Math.round(Math.max(360, Math.min(w, main.clientWidth - 480)));
    try { const w = Number(localStorage.getItem(KEY)); if (w >= 360) apply(w); } catch { /* private mode */ }
    grip.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture?.(e.pointerId);
      grip.classList.add('is-dragging'); main.classList.add('is-resizing-side');
      const right = main.getBoundingClientRect().right;
      let w = 0;
      const move = ev => { w = fit(right - ev.clientX); apply(w); };
      const up = () => {
        grip.classList.remove('is-dragging'); main.classList.remove('is-resizing-side');
        grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up);
        if (w) try { localStorage.setItem(KEY, String(w)); } catch { /* private mode */ }
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { apply(0); try { localStorage.removeItem(KEY); } catch { /* private mode */ } });
    stage.append(grip);
  }
  function designContext() {
    const folder = state.project?.folder;
    return {api, folder, designs: designFolder === folder ? designData : [], issue: designFolder === folder ? designIssue : null,
      valid: () => state.project?.folder === folder,
      floorTemplate: id => (floorsData?.floors || []).find(f => f.id === id)?.template,
      error: e => { if (state.project?.folder === folder) showToast(plainError(e)); },
      changed: async () => { if (state.project?.folder === folder) await loadProjectHub(); },
      jump: id => {
        if (!id || state.project?.folder !== folder) return;
        const node = ui.projectHub.querySelector('[data-id="' + CSS.escape(id) + '"]');
        if (!node) { showToast('这句已不在最近的对话里，图钉上的文字仍保留着。'); return; }
        designJump = {folder, id, until: performance.now() + window.Motion.ms('slow', 3)};
        roomLine.release();
        node.scrollIntoView({block: 'center'});node.classList.remove('dw-highlight');void node.offsetWidth;node.classList.add('dw-highlight');
      }, open: ref => { if (state.project?.folder === folder) openDesign(ref); },
    };
  }
  function openDesign(ref = null) {
    if (!state.project) return;
    designFocus = ref;syncStage();
    if (stageRoom.matches && !usesThree() && designData.length) { stageView.choose('design'); return; }
    const dialog = el('dialog', 'dw-full-dialog'), host = el('div', 'dw-body');
    dialog.append(button('关闭', 'secondary', () => dialog.close()), host);
    document.body.append(dialog);dialog.showModal();
    const folder=state.project.folder;
    const ctx=designContext();
    ctx.changed=async()=>{if(state.project?.folder!==folder)return;await loadProjectHub();if (state.project?.folder===folder && dialog.open) window.DesignWall.draw(host,ctx,designData,designFocus);};
    window.DesignWall.draw(host,ctx,designData,ref);dialog.addEventListener('close',()=>{host._dwClean?.();window.Motion.gone(dialog);},{once:true});
  }
  $('design-entry')?.addEventListener('click', () => openDesign());


  // In a narrow window the projects panel would squeeze the page to a strip: there it slides over the page instead, only when
  // asked for, and goes away again when the user turns back to the page (a click beside it, Esc, or going to a project).
  const narrow = window.matchMedia('(max-width: 999px)');
  // Between the two, three full columns would squeeze the chat: while something stands on its right, the list pane folds down to
  // the 48px icon rail and opens over the page under the pointer or the keyboard (side-rail.css .slim).
  const middling = window.matchMedia('(min-width: 1000px) and (max-width: 1279px)');
  let leftOver = false;
  let slimPinned = false;
  // 三框 under 1440 is as short of room, whether the list pane is kept open or not
  const isSlim = () => !narrow.matches && ((usesThree() && threeView.tight) || (middling.matches && stageOn && leftOpen));
  const leftShown = () => (narrow.matches ? leftOver : (isSlim() ? slimPinned : leftOpen));
  function renderSides() {
    const slim = isSlim();
    if (!slim) slimPinned = false;
    const left = leftShown();
    if (narrow.matches) {
      ui.sideLeft.classList.remove('rail-only', 'slim', 'pinned');
      glide(ui.sideLeft, left);
    } else {
      glide(ui.sideLeft, true);
      ui.sideLeft.classList.toggle('rail-only', !leftOpen && !slim);
      ui.sideLeft.classList.toggle('slim', slim);
      ui.sideLeft.classList.toggle('pinned', slim && slimPinned);
    }
    ui.sideLeft.classList.toggle('over', narrow.matches);
    ui.leftClose.hidden = !narrow.matches;
    ui.leftToggle.setAttribute('aria-expanded', String(left));
    renderEmptyQuick();
  }
  const toggleLeft = () => {
    if (narrow.matches) {
      leftOver = !leftOver;
    } else if (isSlim()) {
      slimPinned = !slimPinned;
      ui.sideLeft.classList.remove('tucked');
    } else {
      leftOpen = !leftOpen;
      remember('side.left', leftOpen);
    }
    inScene(renderSides);
    if (leftShown()) {
      if (projectsLoaded) afterMotion(ui.sideLeft, 380).then(() => { if (leftShown()) loadProjects(); });
      else loadProjects();
    }
  };
  const closeOver = () => {
    if (narrow.matches && leftOver) { leftOver = false; renderSides(); return; }
    if (slimPinned) { slimPinned = false; renderSides(); }
  };
  narrow.addEventListener('change', () => { leftOver = false; slimPinned = false; renderSides(); if (leftShown()) loadProjects(); });
  middling.addEventListener('change', () => { slimPinned = false; renderSides(); });
  document.querySelector('.shell > main').addEventListener('pointerdown', closeOver);
  // the slim list pane opened under the pointer or toggle: once something in it is chosen it folds back to the icon rail
  ui.sideLeft.addEventListener('click', e => {
    if (e.detail && e.target.closest('.project-open, .recent-item, .side-shortcut, .rail-btn')) {
      if (slimPinned) { slimPinned = false; renderSides(); }
      ui.sideLeft.classList.add('tucked');
    }
  });
  ui.sideLeft.addEventListener('pointerleave', () => ui.sideLeft.classList.remove('tucked'));
  ui.sideLeft.addEventListener('keydown', () => ui.sideLeft.classList.remove('tucked'));
  ui.leftToggle.addEventListener('click', toggleLeft);
  ui.leftClose.addEventListener('click', toggleLeft);
  // ---- cross-project attention queue: everything waiting for user acceptance, blocked, or ready to apply ----------------------
  let district = { items: [] };
  function collectAttention() { return district.items; }

  async function openAttention(it) {
    const p = projectsCache.find(p => p.cityId === it.project);
    if (it.patrol === 'disk') {
      try { await api.openPatrolDisk(it.id); } catch(error) { showToast(plainError(error)); }
    } else if (it.kind === 'audit') {
      await openSettings();
      const row = [...$('cleaner-audits').children].find(el => el.dataset.id === it.audit);
      (row || $('notes-step')).scrollIntoView({ block: 'center' });
      row?.querySelector('button')?.focus({ preventScroll: true });
    } else if (it.kind === 'budget') {
      await openSettings();
      const row = [...$('budget-pending').children].find(el => el.dataset.id === it.payment);
      (row || $('budget-form')).scrollIntoView({ block: 'center' });
    } else if (!p) {
      await openHelpers();
      const row = [...$('budget-pending').children].find(el => el.dataset.id === it.payment);
      const helper = [...document.querySelectorAll('.helper[data-id]')].find(b => b.dataset.id === it.provider);
      if (helper) { const facts = helper.querySelector('details'); if (facts) facts.open = true; }
      (row || helper || $(it.kind === 'patrol' ? 'connect-step' : 'budget-form')).scrollIntoView({ block: 'center' });
    } else {
      await goTo(p.folder, it.request, it.floor);
      if (Number.isInteger(it.module)) { if (usesThree() && it.request) await goTask(it.request, it.module); else jumpToModule(it.module); }
      if (it.kind === 'project-card') {
        const card = [...ui.projectHub.querySelectorAll('.project-intake')].at(-1);
        if (card) roomLine.release();
        card?.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'instant' : 'smooth' });
        if (card) window.Motion.animate(card, [{ scale: 1 }, { scale: 1.015 }, { scale: 1 }], { duration: 'slow', easing: 'out' });
      }
      if (it.kind === 'reopen') {
        floorsView?.openTicket(it.ticket)?.querySelector('button')?.focus();
      }
    }
  }

  // Looking at the list counts as seeing it: notices then leave (when the list closes, not under the pointer), decisions stay as
  // 已看过 until they are made (attention.js).
  let seenPending = null;
  function markSeen(ids) {
    ids = ids.filter(id => { const it = district.items.find(x => x.id === id); return it && !it.seen; });
    if (!ids.length) return;
    for (const it of district.items) if (ids.includes(it.id)) it.seen = true;
    seenPending = api.attentionSeen(ids).catch(() => null);
  }
  async function settleSeen() {
    const waiting = seenPending;
    seenPending = null;
    const fresh = waiting && await waiting;
    district = fresh ? { ...district, ...fresh } : { ...district, items: district.items.filter(it => !(it.notice && it.seen)) };
    renderAttention();
  }

  // these get their press in outline-work-view.js. The bell has its own below: listed here too, every press opened the sheet and closed it again
  // at once (2027-01-02, 「点击无反应」)
  const isleOpeners = [ui.working, $('isle-live'), $('isle-more')], railBell = $('rail-bell');
  function bellOpen(yes) {
    railBell?.classList.toggle('on', yes);
    railBell?.setAttribute('aria-expanded', String(yes));
  }
  function closeAttention() {
    if (!ui.attentionPop || ui.attentionPop.hidden) return;
    glide(ui.attentionPop, false);
    if (ui.attentionButton) ui.attentionButton.setAttribute('aria-expanded', 'false');
    for (const b of isleOpeners) b?.setAttribute('aria-expanded', 'false');
    bellOpen(false);
    sheetAlone = false;
    settleSeen();
    window.Isle?.sync($('isle'));
  }

  let isleOpening = false;
  const inIsle = change => (window.Isle ? window.Isle.morph($('isle'), change) : change());
  function renderAttention() {
    if (!ui.attentionButton || !ui.attentionPop) return;
    const items = collectAttention();
    const bellDot = $('rail-bell-dot');
    if (bellDot) {
      const freshCount = items.filter(it => !it.seen).length;
      bellDot.hidden = items.length === 0;
      bellDot.classList.toggle('urgent', freshCount > 0);
    }
    const waits = items.length ? '待你处理 ' + items.length : ui.attentionButton.textContent, unseen = items.some(it => !it.seen);
    if (ui.attentionButton.hidden !== !items.length || ui.attentionButton.textContent !== waits) inIsle(() => {
      show(ui.attentionButton, items.length > 0);
      ui.attentionButton.textContent = waits;
      window.Isle?.sync($('isle'));
    });
    // all seen, only decisions left: the button stays, quieter, so it no longer looks like something new
    ui.attentionButton.classList.toggle('all-seen', !unseen);
    renderIsle();
    if (isleAsk && !isleAsk.startsWith('held:') && !items.some(it => it.id === isleAsk)) {   // answered, here or somewhere else
      const wrong = window.Isle.wrongOf($('isle-ask'));
      closeIsleAsk();
      if (wrong) window.Isle.say($('isle'), wrong);
    }
    show(ui.attentionPop.querySelector('.attention-head'), items.length > 0);
    show(ui.attentionList, items.length > 0);
    if (!items.length) {
      if (performance.now() > 5000) isleFresh = 0;
      ui.attentionList.replaceChildren();
      return;
    }
    const fresh = items.filter(it => !it.seen).length;
    if (isleFresh !== null && fresh > isleFresh && performance.now() > 5000) {   // not in the first seconds after opening the app
      const it = items.find(x => !x.seen);
      if (it) isleNews(it);
    }
    if (isleFresh !== null || performance.now() > 5000 || items.length) isleFresh = fresh;
    ui.attentionSub.textContent = items.length + ' 项' + (fresh && fresh < items.length ? '，' + fresh + ' 项新的' : '');
    const sig = JSON.stringify([items, items.map(it => quickOf(isleCard(it.id))?.label || Boolean(isleCard(it.id)))]);
    if (ui.attentionList._sig === sig && ui.attentionList.childElementCount) return;   // read again, nothing new: the rows stay
    ui.attentionList._sig = sig;
    // a row that is already in front of the person does not come in again; the others make room for a new one
    const there = isleOpening || !ui.attentionPop.offsetWidth ? [] : [...ui.attentionList.querySelectorAll('[data-entry]')].map(n => n.dataset.entry);
    const drawn = items.map(it => {
      const li = el('li', there.includes(it.id) ? 'still' : '');
      const b = el('button', 'attention-item ' + it.kind + (it.seen ? ' seen' : ''));
      b.type = 'button';
      b.dataset.entry = it.id;
      const title = el('span', 'attention-title', it.label);
      if (it.seen && !it.notice) title.append(el('span', 'attention-seen', '已看过，等你决定'));
      b.append(title, el('span', 'attention-meta', [it.projectName, it.floorName, it.text].filter(Boolean).join(' · ')));
      // what can be settled here opens as the island's card, not on its page; one whose choices already stand in the row still goes there
      const here = window.DecisionRow.decidable(it) && api.researchPivot, card = here ? null : isleCard(it.id), quick = quickOf(card);
      b.addEventListener('click', () => {
        const c = card && isleCard(it.id);
        markSeen([it.id]); closeAttention();
        if (c) openIsleAsk(c); else openAttention(it);
      });
      li.append(b);
      if (quick) li.append(window.Isle.goButton(quick.label, () => pickCard(isleCard(it.id) || card, quick.i), it.label));
      if (here) li.append(window.DecisionRow.decisionRow(it, decideOnBoard));
      return li;
    });
    const draw = () => ui.attentionList.replaceChildren(...drawn);
    const entry = n => n.dataset.entry || n.querySelector('[data-entry]')?.dataset.entry;
    // the open list: what was dealt with fades where it stood, the rest closes up (motion.js list)
    if (there.length && window.Motion) window.Motion.list(ui.attentionList, ':scope > li', draw, { keyOf: entry, also: () => ui.attentionPop.querySelectorAll('.isle-working > *, .isle-card > *') }); else draw();
  }

  // 「待你处理」 and 「正在做」 both open the same sheet (the island growing); a second tap on either closes it
  function toggleIsle(event, from) {
    event.stopPropagation();
    if (!ui.attentionPop.hidden) { closeAttention(); return; }
    closeIsleAsk();
    const halted = heldWorks().length, stopping = isleStopping().length;
    sheetAlone = !collectAttention().length && halted + stopping > 0 && halted < 2 && stopping < 2;
    glide(ui.attentionPop, true);
    from?.setAttribute('aria-expanded', 'true');
    bellOpen(true);
    for (const li of ui.attentionList.querySelectorAll('.still')) li.classList.remove('still');
    isleOpening = true;
    window.Settle.anew(ui.attentionPop);
    renderAttention();
    isleOpening = false;
    markSeen(collectAttention().map(it => it.id));
    if (window.Isle) window.Isle.sync($('isle'));
  }
  if (ui.attentionButton) {
    ui.attentionButton.addEventListener('click', event => toggleIsle(event, ui.attentionButton));
    railBell?.addEventListener('click', event => {
      closeOver();
      const hasSheet = collectAttention().length > 0 || heldWorks().length > 0 || isleStopping().length > 0;
      if (!hasSheet && ui.attentionPop.hidden) { showToast('现在没有待你处理的事项'); return; }
      toggleIsle(event, railBell);
    });
    document.addEventListener('pointerdown', event => {
      if (!ui.attentionPop.hidden && !event.target.closest('.attention-wrap, #working-chip, #isle-live, #isle-more, #isle-held, #rail-bell')) closeAttention();
    });
  }

  // ---- the left panel: every project folder and its requests; yellow = not finished yet, green = finished ---------------------
  const day = t => new Date(t * 1000).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

  async function openProjectFolder(folder, request, which, errorBox = ui.projectsError) {
    errorBox.textContent = '';
    try { await api.openFinished(folder, request, which); } catch (error) { errorBox.textContent = plainError(error); }
  }

  // ---- 附件公用文案 & 项目灵感卡（项目总管聊天共用）----------------------------------------------------------------------------
  const FILES_ONLY_QUESTION = '请看看这些附件，里面是什么内容？';   // what is asked when only files are sent
  const filesNote = files => Array.isArray(files) && files.length ? '（附 ' + files.length + ' 个文件）' : '';
  let projectIdea = null;
  function openIdeas(scope, selected = null) {
    if (!scope) return;
    window.IdeaBox({ scope, selected, call: (action, s, ref, options) => api.ideaCard(action, s, ref && { id: ref.id, version: ref.version }, options),
      planted: async result => { await goTo(result.folder, result.request, null, { page: true }); },
      resume: c => { projectIdea = c; ui.input.placeholder = c.reply; ui.input.focus(); } });
  }

  // ---- GitHub 账号视图 & 项目仓库 -----------------------------------------------------------------------------------------------
  let ghView = null;
  const loadGithub = async () => { try { ghView = await api.githubView(); } catch { ghView = null; } };
  loadGithub();

  const repoUi = { strip: $('repo-strip'), take: $('repo-take'), picker: $('repo-picker') };
  let ghProject = null;
  let githubLoginWatch = false;
  async function loadRepoStrip() {
    try { ghProject = state.project ? await api.githubProject() : null; } catch { ghProject = null; }
    renderRepoStrip();
  }
  function renderRepoStrip() {
    const box = repoUi.strip;
    if (!box) return;
    if (!state.project || !ghProject || atHome) { show(box, false); return; }
    const nodes = [];
    if (ghProject.link) {
      const pill = el('button', 'repo-pill');
      pill.type = 'button';
      pill.append(el('span', 'repo-mark', 'GitHub'), el('span', 'repo-name', ghProject.link.owner + '/' + ghProject.link.repo),
        ...(ghProject.link.private ? [el('span', 'repo-private', '私有')] : []));
      pill.addEventListener('click', () => api.githubOpen(null).catch(() => {}));
      pill.title = '做好的改动会开成合并请求，你点「合并」才放进去';
      nodes.push(pill);
    } else {   // (2026-12-01) no 「放到 GitHub 上」 button: say it to the project assistant, its reply carries the button
      show(box, false);
      return;
    }
    box.replaceChildren(...nodes);
    show(box, true);
  }
  let repoList = null;
  async function openRepoPicker(box = repoUi.picker, onPicked = null) {
    if (!box) return;
    if (!box.hidden) { show(box, false); return; }
    await loadGithub();
    show(box, true);
    if (!ghView || !ghView.login) {
      box.replaceChildren(el('div', 'note', '先登录 GitHub，就能看到你的仓库。'), button('登录 GitHub', 'secondary small', () => openGithub(true)));
      return;
    }
    box.replaceChildren(el('div', 'note', '正在读你的仓库……'));
    try { repoList = await api.githubRepos(); } catch (error) { box.replaceChildren(el('div', 'error', plainError(error))); return; }
    drawRepoPicker('', box, onPicked);
  }
  function drawRepoPicker(query, box = repoUi.picker, onPicked = null) {
    if (!box) return;
    const find = document.createElement('input');
    find.type = 'search';
    find.className = 'repo-find';
    find.placeholder = '搜索仓库…';
    find.value = query;
    const list = el('ol', 'repo-list');
    const q = query.trim().toLowerCase();
    const shown = (repoList || []).filter(r => !q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)).slice(0, 8);
    for (const r of shown) {
      const li = el('li');
      const b = el('button', 'repo-row');
      b.type = 'button';
      b.append(el('span', 'repo-name', r.fullName), ...(r.private ? [el('span', 'repo-private', '私有')] : []),
        el('span', 'repo-desc', r.description || ''));
      b.addEventListener('click', async () => {
        box.replaceChildren(el('div', 'note', '正在把「' + r.repo + '」下载到「文稿/Super Agent 项目」……'));
        try {
          const made = await api.githubTake(r.fullName);
          show(box, false);
          onPicked?.();
          await goTo(made.folder);
        } catch (error) { box.replaceChildren(el('div', 'error', plainError(error))); }
      });
      li.append(b);
      list.append(li);
    }
    if (!shown.length) list.append(el('li', 'note', repoList && repoList.length ? '没有找到' : '你的 GitHub 上还没有仓库'));
    find.addEventListener('input', () => {
      drawRepoPicker(find.value, box, onPicked);
      const f = box.querySelector('.repo-find');
      f?.focus();
      f?.setSelectionRange(f.value.length, f.value.length);
    });
    box.replaceChildren(find, list);
  }
  if (repoUi.take) repoUi.take.addEventListener('click', () => openRepoPicker(repoUi.picker));
  async function githubLoggedIn() {
    if (!githubLoginWatch) return;
    githubLoginWatch = false;
    await loadGithub();
    if (repoUi.picker && !repoUi.picker.hidden) { show(repoUi.picker, false); openRepoPicker(repoUi.picker); }
    const dlgPicker = $('proj-dialog-repo-picker');
    if (dlgPicker && !dlgPicker.hidden) { show(dlgPicker, false); openRepoPicker(dlgPicker, () => closeProjectDialog()); }
    await loadRepoStrip();
    renderProjectHub();
    await mendAfter('github');
  }

  // ---- 顶栏两段极简面包屑下拉（项目名 ▾ / 当前任务名 ▾）------------------------------------------------------------------------
  const crumbUi = { projectMenu: $('crumb-project-menu'), taskMenu: $('crumb-task-menu') };
  let openCrumb = null;   // 'project' | 'task' | null
  let crumbSig = '';
  const crumbLabel = text => String(text || '').replace(/\s+/g, ' ').trim();
  function projectTasks() {
    const fromState = [...requestsById.values()];
    if (fromState.length) return fromState;
    const cached = projectsCache.find(p => p.folder === state.project?.folder);
    return Array.isArray(cached?.items) ? cached.items.map(t => ({ ...t, id: t.id || t.request })) : [];
  }
  function closeCrumbMenus(restoreFocus = false) {
    if (!openCrumb) return;
    const which = openCrumb;
    openCrumb = null;
    for (const key of ['project', 'task']) {
      const menu = key === 'project' ? crumbUi.projectMenu : crumbUi.taskMenu;
      const btn = $(key === 'project' ? 'crumb-project' : 'crumb-task');
      if (menu) menu.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
    if (restoreFocus) $(which === 'project' ? 'crumb-project' : 'crumb-task')?.focus({ preventScroll: true });
  }
  function positionCrumbMenu(trigger, menu) {
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 24);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    menu.style.left = left + 'px';
    menu.style.top = (rect.bottom + 6) + 'px';
  }
  function focusCrumbItem(menu, index) {
    const items = [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
    if (!items.length) return;
    const next = ((index % items.length) + items.length) % items.length;
    items[next].focus();
  }
  function bindCrumbMenuKeys(menu) {
    if (!menu) return;
    menu.addEventListener('keydown', event => {
      if (menu.hidden) return;
      const items = [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      const idx = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') { event.preventDefault(); focusCrumbItem(menu, idx < 0 ? 0 : idx + 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); focusCrumbItem(menu, idx < 0 ? items.length - 1 : idx - 1); }
      else if (event.key === 'Home') { event.preventDefault(); focusCrumbItem(menu, 0); }
      else if (event.key === 'End') { event.preventDefault(); focusCrumbItem(menu, items.length - 1); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCrumbMenus(true); }
      else if (event.key === 'Tab') { closeCrumbMenus(false); }
    });
  }
  bindCrumbMenuKeys(crumbUi.projectMenu);
  bindCrumbMenuKeys(crumbUi.taskMenu);

  function fillProjectCrumbMenu() {
    const menu = crumbUi.projectMenu;
    if (!menu) return;
    const nodes = [];
    const list = (projectsCache.length ? projectsCache
      : (state.project ? [{ folder: state.project.folder, name: state.project.name, current: true, items: projectTasks() }] : [])).filter(p => !p.archived);
    for (const p of list) {
      const active = p.folder === state.project?.folder;
      const st = projectStanding(p);
      const count = st.waits || projectRoute(p).total || (p.items || []).length;
      const item = el('button', 'crumb-item' + (active ? ' is-current' : ''));
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.dataset.folder = p.folder;
      item.disabled = Boolean(p.brief?.folderMissing);
      const dot = el('span', 'crumb-item-dot ' + st.kind);
      dot.setAttribute('aria-hidden', 'true');
      item.append(dot, el('span', 'crumb-item-name', p.name));
      if (count > 0) item.append(el('span', 'crumb-item-count', String(count)));
      if (active) item.append(window.Icon('check', 'crumb-item-check'));
      item.addEventListener('click', () => {
        closeCrumbMenus(false);
        if (!active) goTo(p.folder);
      });
      nodes.push(item);
    }
    if (!nodes.length) nodes.push(el('div', 'crumb-menu-empty', '还没有项目'));
    nodes.push(el('hr', 'crumb-menu-sep'));
    const add = el('button', 'crumb-item crumb-menu-action');
    add.type = 'button';
    add.setAttribute('role', 'menuitem');
    add.tabIndex = -1;
    add.append(window.Icon('plus'), el('span', 'crumb-item-name', '新建或打开项目…'));
    add.addEventListener('click', () => { closeCrumbMenus(false); openProjectDialog(); });
    nodes.push(add);
    menu.replaceChildren(...nodes);
  }

  function startNewTaskInProject() {
    closeCrumbMenus(false);
    closePages();
    closeOver();
    room.close();
    if (!state.project) { openProjectDialog(); return; }
    if (current || documentOpen || researchOpen) {
      current = null;
      outlineState = null;
      documentOpen = false;
      researchOpen = false;
      renderMain();
      renderHeader();
    }
    ui.input?.focus({ preventScroll: true });
  }

  const shownTask = () => current?.id || (usesThree() && threeTask) || null;
  function fillTaskCrumbMenu() {
    const menu = crumbUi.taskMenu;
    if (!menu) return;
    const tasks = projectTasks().slice().reverse();
    const nodes = [];
    for (const t of tasks) {
      const active = shownTask() === t.id;
      const item = el('button', 'crumb-item' + (active ? ' is-current' : ''));
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.tabIndex = -1;
      item.dataset.request = t.id;
      item.append(el('span', 'crumb-item-name', crumbLabel(t.text) || '未命名任务'));
      if (active) item.append(window.Icon('check', 'crumb-item-check'));
      item.addEventListener('click', () => {
        closeCrumbMenus(false);
        closePages();
        goTask(t.id);
      });
      nodes.push(item);
    }
    if (!nodes.length) nodes.push(el('div', 'crumb-menu-empty', '当前项目还没有任务'));
    nodes.push(el('hr', 'crumb-menu-sep'));
    const add = el('button', 'crumb-item crumb-menu-action');
    add.type = 'button';
    add.setAttribute('role', 'menuitem');
    add.tabIndex = -1;
    add.append(window.Icon('plus'), el('span', 'crumb-item-name', '新建任务'));
    add.addEventListener('click', startNewTaskInProject);
    nodes.push(add);
    menu.replaceChildren(...nodes);
  }

  function openCrumbMenu(which, focusFirst = false) {
    const trigger = $(which === 'project' ? 'crumb-project' : 'crumb-task');
    const menu = which === 'project' ? crumbUi.projectMenu : crumbUi.taskMenu;
    if (!trigger || !menu) return;
    if (openCrumb === which) { closeCrumbMenus(false); return; }
    closeCrumbMenus(false);
    closeAttention();
    if (which === 'project') fillProjectCrumbMenu(); else fillTaskCrumbMenu();
    openCrumb = which;
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    positionCrumbMenu(trigger, menu);
    if (focusFirst) {
      const currentItem = menu.querySelector('.crumb-item.is-current:not(:disabled)');
      if (currentItem) currentItem.focus(); else focusCrumbItem(menu, 0);
    }
  }

  function makeCrumbButton({ id, label, title, controls, isTask = false, which }) {
    const btn = el('button', 'crumb-btn' + (isTask ? ' is-task' : ''));
    btn.id = id;
    btn.type = 'button';
    btn.title = title || label;
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', String(openCrumb === which));
    btn.setAttribute('aria-controls', controls);
    btn.append(el('span', 'crumb-btn-label', label), window.Icon('chevron-down'));
    btn.addEventListener('click', event => { event.stopPropagation(); openCrumbMenu(which, false); });
    btn.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        openCrumbMenu(which, true);
        if (event.key === 'ArrowUp') {
          const menu = which === 'project' ? crumbUi.projectMenu : crumbUi.taskMenu;
          focusCrumbItem(menu, -1);
        }
      } else if (event.key === 'Escape' && openCrumb === which) {
        event.preventDefault();
        closeCrumbMenus(true);
      }
    });
    return btn;
  }

  function renderBreadcrumb(overName = '') {
    if (overName) {
      closeCrumbMenus(false);
      const sig = 'over|' + overName;
      if (crumbSig !== sig) {
        crumbSig = sig;
        ui.pageTitle.textContent = overName;
        ui.pageTitle.title = '';
      }
      return;
    }
    if (!state.project || atHome) {
      closeCrumbMenus(false);
      const sig = 'empty|工作台';
      if (crumbSig !== sig) {
        crumbSig = sig;
        ui.pageTitle.textContent = '工作台';
        ui.pageTitle.title = '';
      }
      return;
    }
    const tasks = projectTasks();
    const activeTask = tasks.find(t => t.id === shownTask()) || (tasks.length ? tasks[tasks.length - 1] : null);
    const taskTitle = activeTask ? crumbLabel(activeTask.text) : '';
    const sig = 'proj|' + state.project.folder + '|' + state.project.name + '|' + (activeTask?.id || '') + '|' + taskTitle + '|' + tasks.length;
    if (crumbSig === sig) {
      if (openCrumb === 'project') fillProjectCrumbMenu();
      else if (openCrumb === 'task') fillTaskCrumbMenu();
      return;
    }
    crumbSig = sig;
    const nodes = [makeCrumbButton({
      id: 'crumb-project', label: state.project.name, title: state.project.folder,
      controls: 'crumb-project-menu', which: 'project',
    })];
    if (taskTitle) {
      nodes.push(el('span', 'crumb-sep', '/'), makeCrumbButton({
        id: 'crumb-task', label: taskTitle, title: taskTitle,
        controls: 'crumb-task-menu', isTask: true, which: 'task',
      }));
    } else if (openCrumb === 'task') {
      closeCrumbMenus(false);
    }
    ui.pageTitle.replaceChildren(...nodes);
    ui.pageTitle.title = state.project.folder;
  }

  document.addEventListener('pointerdown', event => {
    if (openCrumb && !event.target.closest?.('.crumb-nav')) closeCrumbMenus(false);
  });
  window.addEventListener('resize', () => {
    if (!openCrumb) return;
    const trigger = $(openCrumb === 'project' ? 'crumb-project' : 'crumb-task');
    const menu = openCrumb === 'project' ? crumbUi.projectMenu : crumbUi.taskMenu;
    positionCrumbMenu(trigger, menu);
  });

  // ---- 一步新建 / 打开项目原生 <dialog> & 无项目欢迎引导 ------------------------------------------------------------------------
  const projDialogUi = {
    dialog: $('project-new-dialog'),
    close: $('proj-dialog-close'),
    form: $('proj-create-form'),
    name: $('proj-create-name'),
    core: $('proj-create-core'),
    error: $('proj-dialog-error'),
    submit: $('proj-create-submit'),
    open: $('proj-dialog-open'),
    repo: $('proj-dialog-repo'),
    repoPicker: $('proj-dialog-repo-picker'),
  };
  let foundingProject = false;
  function closeProjectDialog() {
    if (projDialogUi.dialog?.open) projDialogUi.dialog.close();
  }
  function openProjectDialog({ mode = 'create' } = {}) {
    if (!projDialogUi.dialog) { chooseProject(); return; }
    closeCrumbMenus(false);
    closeAttention();
    closeOver();
    if (projDialogUi.error) projDialogUi.error.textContent = '';
    if (projDialogUi.submit) { projDialogUi.submit.disabled = false; projDialogUi.submit.textContent = '创建并进入'; }
    if (projDialogUi.repoPicker) show(projDialogUi.repoPicker, false);
    if (!projDialogUi.dialog.open) {
      if (projDialogUi.name) projDialogUi.name.value = '';
      if (projDialogUi.core) projDialogUi.core.value = '';
      projDialogUi.dialog.showModal();
    }
    if (mode === 'repo') {
      openRepoPicker(projDialogUi.repoPicker, () => closeProjectDialog());
    } else {
      projDialogUi.name?.focus();
    }
  }
  projDialogUi.close?.addEventListener('click', closeProjectDialog);
  // Backdrop click light-dismiss fallback when closedby="any" is unsupported
  projDialogUi.dialog?.addEventListener('click', event => {
    if (event.target !== projDialogUi.dialog) return;
    const rect = projDialogUi.dialog.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) closeProjectDialog();
  });
  projDialogUi.open?.addEventListener('click', async () => {
    closeProjectDialog();
    await chooseProject();
  });
  projDialogUi.repo?.addEventListener('click', () => openRepoPicker(projDialogUi.repoPicker, () => closeProjectDialog()));
  projDialogUi.form?.addEventListener('submit', async event => {
    event.preventDefault();
    if (foundingProject) return;
    const name = (projDialogUi.name?.value || '').trim();
    const core = (projDialogUi.core?.value || '').trim();
    if (!name) {
      if (projDialogUi.error) projDialogUi.error.textContent = '先填一个项目名称';
      projDialogUi.name?.focus();
      return;
    }
    foundingProject = true;
    if (projDialogUi.error) projDialogUi.error.textContent = '';
    if (projDialogUi.submit) { projDialogUi.submit.disabled = true; projDialogUi.submit.textContent = '正在创建…'; }
    try {
      const made = await api.foundProject({ name, core: core || name });
      closeProjectDialog();
      closePages();
      await goTo(made.folder, null);
      ui.input?.focus({ preventScroll: true });
    } catch (error) {
      if (projDialogUi.error) projDialogUi.error.textContent = plainError(error);
    } finally {
      foundingProject = false;
      if (projDialogUi.submit) { projDialogUi.submit.disabled = false; projDialogUi.submit.textContent = '创建并进入'; }
    }
  });
  $('welcome-new-project')?.addEventListener('click', () => openProjectDialog());
  $('welcome-open-folder')?.addEventListener('click', () => chooseProject());

  // Under the empty-state welcome heading: an AI to connect first, else what waits for the person.
  function renderNudge() {
    if (!ui.homeNudge) return;
    const ready = state.providers.some(p => p.chosen && p.ready);
    let words = '', go = null;
    if (!ready && state.checkingAI) words = '正在看你连了哪些 AI…';
    else if (!ready) { words = '连上一个 AI 就能开始干活'; go = openHelpers; }
    else {
      const waits = collectAttention();
      if (waits.length) {
        const first = waits[0];
        words = '「' + first.projectName + '」' + first.label + (waits.length > 1 ? '，还有 ' + (waits.length - 1) + ' 件' : '') + ' ›';
        go = () => openAttention(first);
      }
    }
    ui.homeNudge.textContent = words;
    ui.homeNudge.onclick = go;
    show(ui.homeNudge, Boolean(words));
  }

  // 左轨「工作台」：关闭作品/Memory/负载/设置浮页，回到当前项目主区（无项目时回到极简开始引导）。
  function goHome() {
    closeCrumbMenus(false);
    closePages();
    closeOver();
    room.close();
    atHome = !state.project;
    if (state.project && (current || documentOpen || researchOpen)) {
      current = null;
      outlineState = null;
      documentOpen = false;
      researchOpen = false;
    }
    renderMain();
    renderHeader();
    renderRepoStrip();
    loadProjects({ after: pageTurn() });
    if (state.project) ui.input?.focus({ preventScroll: true });
  }
  ui.navHome.addEventListener('click', goHome);
  $('rail-search')?.addEventListener('click', () => { closeCrumbMenus(false); closeOver(); openPalette(); });
  $('side-experts')?.addEventListener('click', () => { closeCrumbMenus(false); closeOver(); openExperts('all'); });

  // Memory (memory-page.js): a page over the main area. While it is open the left panel and the title say so; going anywhere else closes it.
  // 作品 (works-page.js) is the other one like it; opening either closes the other.
  const overPages = [{ nav: $('nav-memory'), page: window.MemoryPage, name: 'Memory' }, { nav: $('nav-works'), page: window.WorksPage, name: '作品' },
    { nav: $('side-load'), page: window.ServerLoadPage, name: '服务器负载' }];
  function closePages() { for (const p of overPages) p.page.close(); }
  function markPages() {
    let activeName = '';
    for (const { nav, page, name } of overPages) {
      const on = page.isOpen();
      nav.classList.toggle('on', on);
      if (on) nav.setAttribute('aria-current', 'page'); else nav.removeAttribute('aria-current');
      if (!on) continue;
      activeName = name;
    }
    const workspaceOn = !activeName;
    ui.navHome.classList.toggle('on', workspaceOn);
    if (workspaceOn) ui.navHome.setAttribute('aria-current', 'page'); else ui.navHome.removeAttribute('aria-current');
    renderBreadcrumb(activeName);
    renderViewMode();
    const paneTitle = $('side-pane-title');
    const head = $('side-pane-head'), rename = () => { paneTitle.textContent = activeName; head.classList.toggle('is-named', Boolean(activeName)); };
    if (head.classList.contains('is-named') === Boolean(activeName)) rename();
    else window.Motion.flow(() => [...$('side-pane').children].filter(n => n.offsetHeight && n !== head), rename, { axis: 'y' });   // the list makes room, or closes up
  }
  const turned = page => () => {
    if (page.isOpen()) { room.close(); for (const p of overPages) if (p.page !== page) p.page.close(); }
    renderMain();
  };
  window.MemoryPage.mount({ api, root: $('memory-page'), opener: $('nav-memory'), onToggle: turned(window.MemoryPage), toast: showToast });
  window.WorksPage.mount({ api, root: $('works-page'), opener: $('nav-works'), onToggle: turned(window.WorksPage), toast: showToast, plain: plainError, enterSends,
    goTo: (folder, request) => goTo(folder, request), github: () => { closePages(); openGithub(true); } });
  window.ServerLoadPage.mount({ api, root: $('load-page'), onToggle: () => {
    $('side-load').setAttribute('aria-expanded', String(window.ServerLoadPage.isOpen()));
    turned(window.ServerLoadPage)();
  }, onOpenServers: () => openPart('servers-step') });
  const toggleLoadPage = () => { closeOver(); if (window.ServerLoadPage.isOpen()) window.ServerLoadPage.close(); else window.ServerLoadPage.open(); };
  $('side-load').addEventListener('click', toggleLoadPage);
  document.addEventListener('click', event => {
    if (event.target.closest?.('#projects-list button, #recents-list button, #attention-pop button, #palette button')) closePages();
  }, true);
  // something new was remembered without a question: the capsule says it once, and one tap takes it back
  api.onMemoryLearned(({ id, words }) => {
    window.MemoryPage.refresh();
    window.Isle.learned($('isle'), words, async () => {
      if (!await api.memoryUndo(id)) return false;
      window.MemoryPage.refresh();
      state = await api.state();
      return true;
    });
  });

  // A page change is one still redraw, then motion with nothing heavy in between (2026-12-23 用户：动效的流畅性): what was read
  // meanwhile is drawn when the pages have settled.
  let turnEnds = 0;
  function pageTurn() {
    const wait = window.Motion.calm() ? 0 : window.Motion.ms('slow') + window.Motion.ms('exit', .45);
    turnEnds = performance.now() + wait;
    return new Promise(resolve => setTimeout(resolve, wait));
  }
  const turning = () => Math.max(0, turnEnds - performance.now());

  // What each project looked like when it was last left: shown at once on coming back, and replaced by what is read then.
  const lastSeen = new Map();
  const KEEP_PROJECTS = 12;
  function keepProject() {
    const project = state?.project;
    if (!project || !lastItems || itemsFolder !== project.folder || floorsFolder !== project.folder || projectHubView.projectHub?.folder !== project.folder) return;
    lastSeen.delete(project.folder);
    lastSeen.set(project.folder, { project, items: lastItems, floors: floorsData, hub: projectHubView.projectHub, threads: backstage.folder === project.folder ? backstage.threads : [] });
    if (lastSeen.size > KEEP_PROJECTS) lastSeen.delete(lastSeen.keys().next().value);
  }
  let seenNow = false, seenDrawn = null;
  function showLastSeen(folder) {
    const seen = lastSeen.get(folder);
    if (!seen) return false;
    state = { ...state, project: seen.project };
    requestsById = new Map(seen.items.map(i => [i.id, i]));
    stageItems = seen.items; lastItems = seen.items; itemsFolder = folder;
    backstage.seq++;
    backstage.folder = folder; backstage.threads = seen.threads; backstage.open = new Set();
    backstage.sig = JSON.stringify(seen.threads.map(t => [t.id, t.lines.length, t.at, t.state]));
    renderMain();
    renderHeader();
    seenNow = true;
    try { takeFloors(folder, seen.floors, null, seen.hub); } finally { seenNow = false; }
    renderMessages(floorItems(seen.items));
    return true;
  }

  // Go to a project (and, given one, to one of its requests).
  async function goTo(folder, request, floor = null, { page = false } = {}) {
    closeCrumbMenus(false);
    closePages();
    ui.projectsError.textContent = '';
    keepProject();
    try {
      if (!state.project || state.project.folder !== folder) await api.switchProject(folder);
      // the @ typed for the last project's floor does not carry over
      if (!floor && window.Room.parse(ui.input.value, floorsData.floors).mention) ui.input.value = window.Room.address(ui.input.value, null, floorsData.floors);
      selectedFloor = floor;
      if (!floor) { projectHubView.hubOpen = true; projectHubView.hubTab = 'chat'; projectHubView.lastHubKey = ''; }
      atHome = false;
      current = null;
      closeOver(); room.close();
      const shown = !request && showLastSeen(folder);
      if (projectsCache.length) renderProjects(projectsCache.map(p => ({ ...p, current: p.folder === folder })));   // the left panel turns with the page
      await refresh({ after: shown ? pageTurn() : null });
      const found = request && requestsById.get(request);
      if (found) await (page ? openOutline(found) : goTask(found.id));
    } catch (error) { ui.projectsError.textContent = plainError(error); }
  }

  // The left panel only finds the way (2026-11-26): every project in one line, a dot for how it stands (waits for you, being made,
  // all done) and how many things wait for you. What a project holds is in the project.
  function projectStanding(p) {
    if (p.archived) return { kind: 'idle', waits: 0, words: '已归档' };
    if (p.brief?.folderMissing) return { kind: 'idle', waits: 0, words: '文件夹暂未连接' };
    const items = p.items || [];
    const waits = p.brief?.waiting || 0;
    const kind = waits ? 'ask' : (p.brief?.working || p.brief?.retrying || p.brief?.fetching || items.some(i => i.running)) ? 'work' : items.length && items.every(i => i.finished) ? 'done'
      : items.some(i => !i.finished) ? 'todo' : 'idle';
    const words = { ask: waits + ' 件等你处理', work: p.brief?.working || items.some(i => i.running) ? '正在做' : p.brief?.retrying ? '自己在重试' : '在等资料', done: '都做完了', todo: items.filter(i => !i.finished).length + ' 条还没做完', idle: '还没有需求' }[kind];
    // the ring at the end of its row (doing-ring.js): what turns is being worked on; what stands still says why
    const rooms = (p.brief?.floors || []).flatMap(f => f.rooms || []);
    const ring = kind === 'ask' ? (rooms.some(r => ['stuck', 'failed', 'fatal'].includes(r.need?.kind)) ? 'trouble' : null)
      : kind === 'work' ? (words === '自己在重试' ? 'retry' : words === '在等资料' ? 'wait' : 'work') : rooms.some(r => r.paused) ? 'paused' : null;
    return { kind, waits, words, ring };
  }
  // a project's floors as stops on a line (2026-12-13, the left panel as a departure board): done, being worked on / waiting for you,
  // or not reached yet; the colour is the floor the project is on now; where = that floor and what it is doing
  const ROUTE_COLOR = { survey: 'var(--wait)', research: 'var(--accent)', writing: 'var(--pool-1)', build: 'var(--pool-3)', ops: 'var(--pool-4)' };
  function projectRoute(p) {
    // (6th CartPole run) the empty placeholder floor of a project with nothing in it read 「开发层 · 还没开始」 before the project card was confirmed
    const floors = [...(p.brief?.floors || [])].filter(f => f && !(f.virtual && !(f.rooms || []).length)).sort((a, b) => (a.level || 0) - (b.level || 0));
    const stops = floors.map(f => {
      const rooms = f.rooms || [];
      const need = rooms.some(r => r.need), running = rooms.some(r => r.running || r.retrying || r.fetching);
      const state = f.state === 'done' || (rooms.length && rooms.every(r => r.done)) ? 'done' : need ? 'ask' : running ? 'now' : rooms.some(r => r.done) ? 'now' : 'todo';
      return { name: (f.level ? f.level + 'F ' : '') + f.name, template: f.template || 'build', state, rooms, floor: f };
    });
    const at = stops.find(x => x.state === 'ask') || stops.find(x => x.state === 'now') || [...stops].reverse().find(x => x.state === 'done') || stops[0];
    const total = stops.reduce((n, x) => n + x.rooms.length, 0), done = stops.reduce((n, x) => n + x.rooms.filter(r => r.done).length, 0);
    const reached = at ? stops.indexOf(at) : 0;
    const progress = !stops.length ? 0 : stops.every(x => x.state === 'done') ? 1
      : stops.length === 1 ? (total ? done / total : 0) : (reached + (at && at.rooms.length ? at.rooms.filter(r => r.done).length / at.rooms.length : 0)) / (stops.length - 1);
    const words = !at ? '' : at.state === 'done' ? '交付了' : at.state === 'ask' ? '等你' : at.rooms.filter(r => r.running).length > 1 ? at.rooms.filter(r => r.running).length + ' 件在跑' : at.rooms.some(r => r.running) ? '在干活' : window.BoardFeed.standing(at.floor) || '还没开始';
    return { stops: stops.map(({ name, template, state }) => ({ name, template, state })), color: ROUTE_COLOR[at?.template] || 'var(--ink-soft)',
      progress: Math.max(0, Math.min(1, progress)), where: at ? at.floor.name + ' · ' + words : '', total, done };
  }
  // 预计交付 (2026-12-13): main.js works it out from how long finished work took (renderer/delivery-eta.js); nothing when there is
  // nothing to go on, or nothing left to do
  function projectEta(p) {
    if (p.archived || p.brief?.complete || !p.brief?.eta || !window.DeliveryEta) return null;
    return window.DeliveryEta.label(p.brief.eta);
  }
  let removedProjects = [], removedShown = false;   // taken off the list (project-shelf.js), folded away under it
  let recentsExpanded = false, recentsSig = '';
  const RECENTS_LIMIT = 5;
  function collectRecents() {
    const out = [], seen = new Set();
    const push = (id, text, folder, projectName) => {
      if (!id || !folder || seen.has(id)) return;
      seen.add(id);
      const label = String(text || '').split(/\r?\n/)[0].trim();
      if (!label) return;
      out.push({ id, text: label, folder, projectName });
    };
    if (state.project) {
      for (const it of [...requestsById.values()].reverse()) push(it.id, it.title || it.text, state.project.folder, state.project.name);
    }
    for (const p of projectsCache) {
      if (p.archived) continue;
      for (const it of [...(p.items || [])].reverse()) push(it.request || it.id, it.title || it.text, p.folder, p.name);
    }
    return out;
  }
  function renderRecents(force = false) {
    const sec = $('side-recents'), list = $('recents-list'), more = $('recents-more');
    if (!sec || !list || !more) return;
    const all = collectRecents();
    const activeId = (!atHome && shownTask()) || '';
    const sig = activeId + '|' + recentsExpanded + '|' + JSON.stringify(all.map(x => [x.id, x.text, x.folder]));
    if (!force && sig === recentsSig) return;
    recentsSig = sig;
    sec.hidden = all.length === 0;
    if (!all.length) { list.replaceChildren(); more.hidden = true; return; }
    const shown = recentsExpanded ? all : all.slice(0, RECENTS_LIMIT);
    list.replaceChildren(...shown.map(item => {
      const li = el('li');
      const btn = el('button', 'recent-item' + (item.id === activeId ? ' on' : ''));
      btn.type = 'button';
      if (item.id === activeId) btn.setAttribute('aria-current', 'page');
      btn.title = item.projectName ? item.projectName + ' / ' + item.text : item.text;
      btn.append(el('span', 'recent-text', item.text));
      btn.addEventListener('click', () => goTo(item.folder, item.id));
      li.append(btn);
      return li;
    }));
    const hasMore = all.length > RECENTS_LIMIT;
    more.hidden = !hasMore;
    more.setAttribute('aria-expanded', String(recentsExpanded));
    const label = more.querySelector('span');
    if (label) label.textContent = recentsExpanded ? '收起' : '展开更多';
  }
  $('recents-more')?.addEventListener('click', () => { recentsExpanded = !recentsExpanded; renderRecents(true); });

  function renderProjects(projects, force = false) {
    projectsCache = projects || [];
    projectsLoaded = true;
    // The search box only appears once there are enough projects to need it; with a few, the panel stays plain.
    const many = projectsCache.length > SEARCH_FROM;
    if (ui.projectsSearch) {
      ui.projectsSearch.closest('.projects-tools').hidden = !many;
      if (!many && projectQuery) { projectQuery = ''; ui.projectsSearch.value = ''; }
    }
    renderAttention();
    if (atHome || !state.project) renderNudge();
    if (openCrumb === 'project') fillProjectCrumbMenu();
    const q = projectQuery.trim().toLowerCase();
    const sig = String(atHome) + '|' + q + '|' + JSON.stringify(projectsCache.map(p => [p.folder, p.name, p.current, p.error || '', (p.items || []).length, projectStanding(p), projectRoute(p)])) + '|' + JSON.stringify([removedShown, removedProjects.map(p => [p.folder, p.missing])]);
    if (!force && sig === projectsSig) { renderRecents(); return; }
    projectsSig = sig;
    const rows = [];
    const shown = projectsCache.filter(p => !q || p.name.toLowerCase().includes(q) || p.folder.toLowerCase().includes(q));
    for (const p of shown) {
      const st = projectStanding(p);
      const li = el('li', 'project-row' + (p.current && !atHome ? ' on' : ''));
      li.dataset.folder = p.folder;
      const open = el('button', 'project-open');
      open.type = 'button';
      open.disabled = Boolean(p.brief?.folderMissing);
      if (p.current && !atHome) open.setAttribute('aria-current', 'page');
      const folderIcon = window.Icon('folder', 'project-folder-ico');
      const dot = el('span', 'project-dot ' + st.kind);
      dot.setAttribute('aria-hidden', 'true');
      const top = el('span', 'project-top');
      top.append(folderIcon, dot, el('span', 'project-name', p.name));
      let doingWords = st.words;
      const route = projectRoute(p);
      const count = st.waits || route.total || (p.items || []).length;
      const says = () => {
        open.title = [p.folder, route.where, doingWords].filter(Boolean).join('\n');
        open.setAttribute('aria-label', p.name + '，' + doingWords);
      };
      if (st.ring) {
        const ring = window.DoingRing.make({ folder: p.folder, state: st.ring, onWords: words => { doingWords = st.kind === 'work' ? words : st.words + '，' + words; says(); } });
        ring.classList.add('project-state');
        if (st.kind === 'work') ring.classList.add('work', 'project-busy');
        top.append(ring);
      }
      if (st.waits) top.append(el('span', 'project-count', String(st.waits)));
      else if (count > 0 && !st.ring) top.append(el('span', 'project-num', String(count)));
      open.append(top);
      says();
      open.addEventListener('click', () => goTo(p.folder));
      li.append(open);
      if (!top.querySelector('.project-state, .project-count, .project-num')) li.classList.add('bare');
      window.ProjectShelf.dress(li, p, { remove: (folder, stop) => api.removeProject(folder, stop) });
      if (p.error) li.append(el('span', 'error', p.error));
      rows.push(li);
    }
    const listed = rows.length;
    if (removedProjects.length && !q) rows.push(...window.ProjectShelf.section(removedProjects, { open: removedShown, restore: putBack,
      toggle: () => { removedShown = !removedShown; renderProjects(projectsCache, true); ui.projectsList.querySelector('.shelf-group .project-group-head')?.focus({ preventScroll: true }); } }));
    ui.projectsList.replaceChildren(...rows);
    renderRecents();
    if (projectsCache.length === 0) {
      ui.projectsEmpty.textContent = '还没有项目。点上方「+」新建或打开文件夹。';
      show(ui.projectsEmpty, true);
    } else if (listed === 0) {
      ui.projectsEmpty.textContent = '没有匹配的项目，换个关键词试试。';
      show(ui.projectsEmpty, true);
    } else {
      show(ui.projectsEmpty, false);
    }
  }

  // 从列表移除、放回来 (project-shelf.js): whichever way it was done (the menu, a sentence, the phone, a hand-over), the same news arrives here
  const rowOf = folder => [...ui.projectsList.querySelectorAll('.project-row')].find(li => li.dataset.folder === folder);
  async function putBack(folder) {
    try { await api.restoreProject(folder); return true; }
    catch (error) { showToast({ text: plainError(error), tone: 'warn' }); await loadProjects(); return false; }
  }
  window.ProjectShelf.archive = async (folder, redact) => {
    try {
      const { saved, omitted } = await api.exportProject(folder, redact);
      if (saved) showToast({ text: '归档已存为 ' + saved + (omitted ? '，有 ' + omitted + ' 项没收进去，原因在里面的 README' : ''), tone: 'ok' });
    } catch (error) { showToast({ text: plainError(error), tone: 'warn' }); }
  };
  api.onProjectShelf?.(async what => {
    if (what.kind === 'restored') {
      await loadProjects();
      window.ProjectShelf.arrive(rowOf(what.folder));
      showToast({ text: '「' + what.name + '」放回来了', tone: 'ok' });
      return;
    }
    lastSeen.delete(what.folder);
    showToast({ text: what.why === 'moved' ? '「' + what.name + '」转走了，空项目收进「已移除」' : '「' + what.name + '」已移除' + (what.stopped ? '，手里的活停了' : ''), tone: 'ok', keep: true,
      action: { label: '撤销', run: async event => { event.currentTarget.disabled = true; await putBack(what.folder); } } });
    const here = !atHome && state.project?.folder === what.folder;
    await window.ProjectShelf.leave(rowOf(what.folder));
    if (here) {
      current = null;
      outlineState = null;
      documentOpen = false;
      researchOpen = false;
    }
    if (here || state.project?.folder === what.folder) await refresh();
    await loadProjects();
    if (here && !state.project) {
      const next = projectsCache.find(p => !p.brief?.folderMissing);
      if (next) await goTo(next.folder);
      else goHome();
    }
    lastSeen.delete(what.folder);
  });

  if (ui.projectsSearch) {
    ui.projectsSearch.addEventListener('input', () => {
      projectQuery = ui.projectsSearch.value;
      renderProjects(projectsCache, true);
    });
    ui.projectsSearch.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !ui.projectsSearch.value) return;
      event.preventDefault();
      event.stopPropagation();
      ui.projectsSearch.value = '';
      projectQuery = '';
      renderProjects(projectsCache, true);
    });
  }
  let projectRead = 0;
  let initialAutoOpened = false;
  async function loadProjects({ after = null } = {}) {
    const seq = ++projectRead;
    try {
      const result = await api.listProjects(true);
      if (after) await after;
      if (seq !== projectRead) return;
      district = result.district;
      removedProjects = result.removed || [];
      if (projectHubView.projectHub?.messages?.some(x => x.needs)) renderProjectHub();   // a card answered elsewhere folds
      renderProjects(result.projects); ui.projectsError.textContent = ''; window.WorksPage.refresh();
      if (!initialAutoOpened && !state.project && projectsCache.length) {
        const first = projectsCache.find(p => !p.brief?.folderMissing);
        if (first) { initialAutoOpened = true; goTo(first.folder); }
      }
    }
    catch (error) { ui.projectsError.textContent = plainError(error); }
  }

  // While work goes on, every step asks for this: it reads every project, so one read at a time, the next at most a second later.
  let projectsBusy = false, projectsAgain = false;
  function projectsSoon() {
    if (projectsBusy) { projectsAgain = true; return; }
    projectsBusy = true;
    loadProjects().finally(() => setTimeout(() => {
      projectsBusy = false;
      if (projectsAgain) { projectsAgain = false; projectsSoon(); }
    }, 1000));
  }

  // 需求清单: folded, except that a request whose next step is a press in this list (开始规划, a research question) opens it once.
  // Folding it again is the person's choice: only another request that starts waiting opens it anew.
  function waitsHere(item) {
    const f = floorOf.get(item.id), research = f?.research?.[item.id];
    if (f?.template === 'research' && research) return Boolean(research.ask) && research.ethics !== 'judging';
    if (f?.state === 'shell' || f?.template === 'survey' || f?.template === 'writing') return false;
    return !item.planning && !item.work && !item.outline?.versions && !item.outline?.approved;
  }
  function foldRequests(items) {
    const list = $('request-list'), folder = state.project?.folder;
    list.hidden = !items.length;
    list.querySelector('summary').textContent = '需求清单 · ' + items.length;
    if (checklistFolder !== folder) { checklistFolder = folder; waitingHere = new Set(); list.open = false; }
    if (floorsFolder !== folder) return;   // which floor a request is on decides whether it waits here
    const now = new Set(items.filter(waitsHere).map(i => i.id));
    if ([...now].some(id => !waitingHere.has(id))) list.open = true;
    waitingHere = now;
  }
  const seenMessages = new Set();   // only a message that is new rises in; redrawing the list must not replay it (no flicker)
  function renderMessages(items) {
    // (2026-12-11) what is said to a floor is in the project's one chat room now (renderProjectHub), not under its requests
    const sig = JSON.stringify([items.map(i => [i.id, i.text, i.plain, i.outline, i.work, (floorOf.get(i.id) || {}).research ? floorOf.get(i.id).research[i.id] : null])]);
    foldRequests(items);
    if (sig === messagesSig) return;
    messagesSig = sig;
    const firstDraw = seenMessages.size === 0;
    let arrived = false;
    const hubStream = () => ui.projectHub?.querySelector('.hub-stream');
    const before = window.TalkIn?.snap([ui.messages, hubStream()]);   // where each one stood (talk-in.js)
    const scrollTop = ui.chatScroll.scrollTop, follow = nearChatBottom(ui.chatScroll);
    ui.messages.replaceChildren(...items.map(item => {
      if (!seenMessages.has(item.id)) arrived = true;
      const li = el('li', 'message' + (seenMessages.has(item.id) ? '' : ' fresh'));
      if (!seenMessages.has(item.id)) li.style.setProperty('--k', Math.min(8, seenMessages.size ? 0 : ui.messages.childElementCount + items.indexOf(item)));
      seenMessages.add(item.id);
      li.dataset.id = item.id;
      const o = item.outline || { versions: 0, approved: false };
      const w = item.work;
      const pr = item.pr;
      const label = w ? (pr && pr.state === 'open' && w.applied ? '在 GitHub 上等你合并' : pr && pr.state === 'merged' && w.applied ? '已完成，已合并 ✓'
        : w.applied ? '已完成，已放进项目 ✓' : w.finished ? '已完成 ✓ 查看' : '进度 ' + w.done + ' / ' + w.total)
        : item.planning ? '查看规划进度' : o.approved ? '大纲已确认（第 ' + o.versions + ' 版）'
        : o.versions ? '查看大纲（第 ' + o.versions + ' 版）' : '开始规划';
      const planRow = el('div', 'plan');
      const stateRow = words => { const at = el('div', 'state', words); if (state.project) at.prepend(window.DoingRing.make({ folder: state.project.folder, request: item.id })); return at; };
      const fl = floorOf.get(item.id);
      const rs = fl && fl.template === 'research' && fl.research ? fl.research[item.id] : null;
      if (fl?.seed === item.id && fl.state === 'shell') {
        planRow.append(el('span', 'note', '下层交付后自动开始'));
        li.append(el('div', 'text', item.text), el('div', 'state', fl.name), planRow); return li;
      }
      if (fl?.template === 'survey' || fl?.template === 'writing') {
        const go = el('button', 'secondary small', '查看' + fl.templateName);
        go.addEventListener('click', () => openOutline(item)); planRow.append(go);
        li.append(el('div', 'text', item.text), stateRow(fl.name), planRow); return li;
      }
      if (rs) {   // a research request: how its experiments stand, not an outline
        const rsLabel = rs.status === 'done' ? '做完了，看实验 ✓' : rs.ask ? '等你：' + (rs.ask.kind === 'roadmap' ? (rs.ethics === 'judging' ? '马上问你要不要批件' : rs.ethics ? '说一下数据来源和批件' : '确认路线图') : rs.ask.kind === 'paid' ? '同意开跑' : rs.ask.kind === 'choose' ? '选下一轮' : '看一下')
          : rs.running ? (rs.step === 'run' ? '训练在跑 · 查看' : '在做 · 查看') : rs.rounds ? '做了 ' + rs.rounds + ' 轮 · 查看' : '查看';
        const rb = el('button', (rs.ask ? 'primary small' : 'secondary small') + (rs.status === 'done' ? ' finished' : ''), rsLabel);
        rb.addEventListener('click', () => openOutline(item));
        planRow.append(rb);
        li.append(el('div', 'text', item.text), stateRow(fl.name + ' · 研究实验'), planRow);
        return li;
      }
      const button = el('button', (o.versions ? 'secondary small' : 'primary small') + (w && w.finished ? ' finished' : ''), label);
      button.addEventListener('click', () => openOutline(item, !item.planning && !w && !o.versions && !o.approved));
      planRow.append(button);
      if (w && w.finished) {   // what was made, where it is: the project folder, and the work copy it was made in
        planRow.append(link('打开项目文件夹', () => openProjectFolder(state.project.folder, item.id, 'project', ui.error)),
          link('打开做好的文件（工作副本）', () => openProjectFolder(state.project.folder, item.id, 'work', ui.error)));
      }
      li.append(el('div', 'text', item.text), stateRow(item.plain), planRow);
      return li;
    }));
    syncChatEmpty();
    // A new message is brought into view (gliding, unless the system asks for less motion); a redraw leaves the reader where
    // they were, even when they scrolled up to read an older one.
    if (firstDraw) scrollChatScroll(true, true);
    else if (arrived && follow) scrollChatScroll(Boolean(window.TalkIn), true);
    else ui.chatScroll.scrollTop = scrollTop;
    window.TalkIn?.play(ui.messages, before, 'chat:' + (state.project?.folder || '') + ':' + (selectedFloor || ''), [hubStream()], ui.chatScroll);
  }

  // 「看看研究层办公室」 and the team card's floor names: who works on that floor is on the board
  function openFloorBoard(id) {
    teamPick = { floor: id };
    if (boardFull.hidden) openBoard(); else void loadTeam();   // 三框: openBoard only turns to the panes
  }

  // The floors of the open project; with more than one floor, the requests shown are those of the picked floor.
  var roomRefreshSeq = 0;
  async function loadFloors({ hub = false } = {}) {
    const folder = state.project?.folder;
    const seq = roomRefreshSeq = (roomRefreshSeq || 0) + 1;
    let result, room, nextHub;
    try {
      [result, room, nextHub] = folder ? await Promise.all([api.listFloors(), api.roomPage?.(folder, { limit: 60 }).then(page => (page?.stale ? null : page)).catch(() => null),
        hub ? api.projectHub?.().catch(() => null) : null]) : [];
    } catch { /* the project may have closed */ }
    if (folder !== state.project?.folder || seq !== roomRefreshSeq) return false;
    if (nextHub?.folder !== folder) nextHub = null;
    takeFloors(folder, result, room, nextHub);
    loadBackstage();
    return Boolean(nextHub);
  }
  // the floors, and the conversation read with them, drawn as one
  function takeFloors(folder, result, room, hub) {
    if (hub) takeHub(folder, hub);
    if (room && projectHubView.projectHub?.folder === folder && (room.version || 0) >= (projectHubView.projectHub.room?.version || 0)) projectHubView.projectHub.room = room;
    floorsData = result || { floors: [], templates: {} }; floorsFolder = folder || null;
    floorOf.clear();
    for (const f of floorsData.floors) for (const r of f.requests) floorOf.set(r, f);
    if (selectedFloor && !floorsData.floors.some(f => f.id === selectedFloor)) selectedFloor = null;
    // a floor opened from elsewhere (a card, 「去研究层」, a new topic): its @ goes at the start of the box, so the next sentence goes there
    const focused = selectedFloor && floorsData.floors.find(f => f.id === selectedFloor);
    if (focused && window.Room.parse(ui.input.value, floorsData.floors).floor !== focused.id) {
      ui.input.value = window.Room.address(ui.input.value, focused, floorsData.floors);
      ui.input.dispatchEvent(new Event('input'));
    }
    // filling in behind what was last seen of the project: nothing new came, so what is on screen (and moving in) stays as it is
    const now = JSON.stringify([folder, selectedFloor, state, stageItems, floorsData, projectHubView.projectHub], (k, v) => (k === 'since' || k === 'changed' ? undefined : v)), same = now === seenDrawn;
    seenDrawn = seenNow ? now : null;
    if (same) return;
    renderFloors();   // the conversation too
    if (!state.project) renderProjectHub();   // no project: only takes it away
    renderMentionChips();
    syncStage();
    if (researchOpen) researchView?.peers();
    stageView?.refresh();
    window.AnswerView?.refresh();
  }
  function floorNavTone(f) {
    return window.BoardFeed.tone(f);   // one rule for the board, the chips and the @ list: a floor whose step stopped waits for you there too
  }
  // (2026-12-11) Picking a floor in the building (or 「去研究层」) puts its @ at the start of the box; the @ in the box is what the
  // next sentence goes to, and the floor it names is the one shown (its requests, its step checklist). × or deleting the @ goes back
  // to the project 总管.
  function selectFloor(id) {
    const f = id && floorsData.floors.find(x => x.id === id);
    const next = window.Room.address(ui.input.value, f || null, floorsData.floors);
    if (next !== ui.input.value) { ui.input.value = next; updateProjectSend(); autoGrow(ui.input, 160); }
    focusFloor(id);
    renderMentionChips();
  }
  function focusFloor(id) {
    selectedFloor = id;
    if (!id) { projectHubView.hubOpen = true; projectHubView.hubTab = 'chat'; }
    renderFloors();
    messagesSig = null;
    if (lastItems) renderMessages(floorItems(lastItems));
  }
  // (2026-12-02) no quick buttons under the empty page: the assistant offers one or two things worth saying now, above the box.
  // A chip ending in 「：」 only starts the sentence; any other is sent as if typed.
  function sayIdeas() {
    if (!state.project || atHome || current || selectedFloor) return [];
    const floors = floorsData.floors || [];
    const ideas = [];
    if (!state.providers.some(p => p.chosen && p.ready)) ideas.push('连接 AI');
    if (floorsData.inventory && !floorsData.inventory.confirmed) ideas.push('接手已有进度');
    const asking = floors.find(f => f.template === 'research' && f.research && Object.values(f.research).some(x => x && x.ask));
    if (asking) ideas.push(asking.name + '在等我决定什么？');
    if ((state.working || []).length) ideas.push('现在做到哪了？');
    const next = floors.find(f => !f.virtual && f.state === 'active' && !f.requests.length);
    if (next) ideas.push('去' + next.name);
    if (floors.length === 1 && floors[0].virtual && !floors[0].requests.length) ideas.push('研究课题：');
    return [...new Set(ideas)].slice(0, 2);
  }
  function renderEmptyQuick() {
    const box = $('say-ideas');
    if (!box || (state.project && !atHome && current)) return;   // a request's page is in front: the chat behind it, on its way out, keeps its shape
    const ideas = ui.input && ui.input.value.trim() ? [] : sayIdeas();
    show(box, ideas.length > 0);
    if (box.dataset.sig === ideas.join('|')) return;
    box.dataset.sig = ideas.join('|');
    box.replaceChildren(...ideas.map(words => {
      const b = el('button', 'say-idea', words);
      b.type = 'button';
      b.title = /：$/.test(words) ? '接着说完这句话' : '直接这样说';
      b.addEventListener('click', () => {
        ui.input.value = words;
        ui.send.disabled = false;
        if (/：$/.test(words)) { ui.input.focus(); renderEmptyQuick(); }
        else ui.composer.requestSubmit();
      });
      return b;
    }));
  }
  // ---- 白板（右下角圆按钮点开的悬浮窗）：上面是工作流面板（workflow-pane.js），下面是成果与执行面板（artifacts-pane.js），两块联动 ----
  // (2026-12-17 用户：「做成一个悬浮窗一类的，点击就会浮现，当然需要一个动画过渡」) a round button (#board-fab) brings it up as a window over the
  // chat, growing out of the button; a second click, Esc or its × takes it back, quicker. Its bar drags it.
  // (2026-12-30 UI-3) 剖面、蛛网、蜂群协作 three drawings of the same work became these two panes; UI-4 mounts the same two in its frames.
  const boardFull = $('board-full'), boardFab = $('board-fab');
  // where the 白板 opens from and pinned cards fly to: the round button
  const boardEntry = () => (boardFab && !boardFab.hidden && boardFab.getClientRects().length ? boardFab : null);
  function fabSet(open) { if (boardFab) { boardFab.classList.toggle('is-open', open); boardFab.setAttribute('aria-expanded', String(open)); } }
  // it comes up from the button's corner and goes back towards it: one spring, so a second click on the way turns it round where it is
  let boardWay = null, boardClosing = false;
  const boardLook = v => [[boardFull, { transform: 'scale(' + (.92 + .08 * v.p / 100) + ')', opacity: Math.max(0, Math.min(1, v.p / 70)) }]];
  function morph(open) {
    const from = boardEntry()?.getBoundingClientRect();
    if (!from || !from.width || !window.Motion || window.Motion.calm()) return null;
    boardFull.style.transformOrigin = Math.round(from.left + from.width / 2 - boardFull.offsetLeft) + 'px ' + Math.round(from.top + from.height / 2 - boardFull.offsetTop) + 'px';
    const moving = boardWay?.moving;
    boardWay ||= window.Motion.spring('move', boardLook);
    return boardWay.to({ p: open ? 100 : 0 }, { as: open ? 'move' : 'close', ...(moving ? {} : { start: { p: open ? 0 : 100 } }) });
  }
  function openBoard() {
    if (!boardFull || !state.project) return;
    if (usesThree()) {   // already in the main area
      closePages(); room.close();
      if (current) { leavePage(); renderMain(); renderHeader(); } else void loadTeam();
      workflow?.focus();
      return;
    }
    if (!boardFull.hidden) { if (boardClosing) { boardClosing = false; fabSet(true); morph(true); } workflow?.focus(); return; }
    if (teamFolder !== state.project.folder) teamFolder = null;   // another project's panes are put up anew, not a reason to shut
    placePanes();
    boardFull.hidden = false;
    fabSet(true);
    renderBoard();
    teamLink = null;
    void loadTeam();
    // a change that came while a request's page was open (or from home) was never loaded: opening the board loads the floors again
    if (!atHome) void loadFloors();
    morph(true);
    boardFull.focus({ preventScroll: true });
  }
  function closeBoard() {
    if (!boardFull || boardFull.hidden || boardClosing) return;
    const done = () => { if (a && !boardClosing) return; shutBoard(); boardEntry()?.focus({ preventScroll: true }); };
    fabSet(false);
    const a = morph(false);
    boardClosing = Boolean(a);
    if (a) a.onfinish = done; else done();
  }
  function shutBoard() { boardClosing = false; teamSeq++; artifacts?.stop(); fabSet(false); boardFull.hidden = true; }

  let workflow = null, artifacts = null, teamFolder = null, teamFloors = [], teamLink = null, teamTimer = null, teamSeq = 0, teamBusy = 0, teamAgain = false, teamPick = null;
  function mountPanes() {
    placePanes();   // two panes on their way out of the 三框 are not what a new project finds in its 白板
    workflow?.destroy(); artifacts?.destroy();
    artifacts = window.ArtifactsPane.mount(paneHost('artifacts'), {
      nameOf, plainError, notify: showToast, onOpen: leaveBoardFor, token: f => window.Room.floorToken(f),
      load: (kind, id) => ({ work: api.workState, document: api.floorDocument, research: api.researchView, story: api.readStory, flow: api.readFlow })[kind](id),
      // 「给这一步换模型」: the chat box gets 「@层 /model 模块2 」 and the command picker goes on from there
      onCommand: text => { closeBoard(); ui.input.value = text; ui.input.focus(); ui.input.setSelectionRange(text.length, text.length); ui.input.dispatchEvent(new Event('input', { bubbles: true })); },
      openCode: (id, m, p) => outlineWorkView.openCode(m, p, id),
      preview: (id, module) => api.previewLaunch(id, module),
      revoke: (id, module, found) => api.revokeCounterexample(id, module, found),
      exportFlow: async id => { const { saved } = await api.exportFlow(id); if (saved) showToast('流程报告已存为 ' + saved); },
      document: (id, action, input) => api.floorDocument(id, action, input),
      explore: (id, version) => api.researchChoose(id, { exploration: version }),
      replay: (id, title, options) => outlineWorkView.openScroll(id, title, options),
      spell: spellFacts, needsReview: docNeedsReview,
      rate: async (id, key, vote) => { await api.rateResearch(id, key, vote); await loadTeam(); },
      onDrop: async (id, lane) => { await api.dropLane(id, lane); await loadTeam(); },
    });
    workflow = window.WorkflowPane.mount(paneHost('workflow'), {
      nameOf, onSelectNode: target => { teamPick = null; artifacts.focusTarget(target); standOn(target.request); }, onOpen: target => leaveBoardFor(target.request), onOpenEvidence: ({ request }) => leaveBoardFor(request),
      onOpenWorld: ({ at }) => { closeBoard(); void window.MemoryPage.open('personal', '.mem-calls', { folder: state.project.folder, at }); },
      // 「− N路 +」 and 「单路」 for a swarm that still runs
      controls: node => {
        if (node.id === 'lead') return window.ArtifactsPane.decisions(floorsData.asked);   // 请你定夺 answered in the chat
        const plan = node.request && teamFloors.find(f => f.id === node.floor)?.steps;
        return plan?.request === node.request && plan.swarmView ? window.FloorSteps.swarmCard(plan.swarmView, { name: plan.title || '', request: node.request, onSet: setSwarmCount }) : null;
      },
    });
  }
  function leaveBoardFor(request) { closeBoard(); if (request) void openById(request); }
  // the request the panes stand on is the one the breadcrumb and the list name
  function standOn(request) {
    if (!request || request === threeTask) return;
    threeTask = request;
    if (usesThree()) { markPages(); renderRecents(); }
  }
  const teamOpen = () => threeSeen || !boardFull.hidden;
  async function loadTeam() {
    const folder = state.project?.folder, seq = ++teamSeq;
    if (!folder || !teamOpen()) return;
    const fresh = teamFolder !== folder;
    if (fresh) { teamFolder = folder; teamLink = null; mountPanes(); }
    teamBusy++;
    try {
      teamLink ||= api.githubProject().catch(() => null);
      const [result, machines, github] = await Promise.all([api.listFloors(true), api.listMachines().catch(() => []), teamLink]);
      if (seq !== teamSeq || folder !== state.project?.folder) return;
      teamFloors = result.floors;
      const prs = Object.fromEntries([...requestsById.values()].filter(r => r.pr).map(r => [r.id, r.pr]));
      workflow.update({ project: { name: state.project.name }, floors: teamFloors, machines: machines || [], github, prs, worlds: result.worlds || [] });
      artifacts.update({ floors: teamFloors, prs, threads: backstage.folder === folder ? backstage.threads : [], automatic: state.personalRouting });
      if (!takePick() && fresh) artifacts.focusTarget(workflow.selected);
      if (!threeTask) standOn(workflow.selected?.request || artifacts.request);
      renderRoomHead();
      $('board-hint').textContent = '';
    } catch (error) {
      if (seq === teamSeq) $('board-hint').textContent = '未能刷新：' + plainError(error);
    } finally {
      teamBusy--;
      if (!teamBusy && teamAgain) { teamAgain = false; teamSoon(); }
    }
  }
  // What changed while a reading is under way is read right after it. A second reading beside it would throw the first one away, and
  // with changes coming faster than a reading takes, none was ever shown (2026-12-24).
  function teamSoon() {
    if (!teamOpen() || teamTimer) return;
    if (teamBusy) { teamAgain = true; return; }
    teamTimer = setTimeout(() => { teamTimer = null; void loadTeam(); }, 250);
  }
  // 「board:changed」 says an AI was sent out or came back; a floor's own step (a search lane handed in, reading, judging) comes as
  // 「floors:changed」 or 「research:changed」, a module's as a work event
  const teamChanged = message => { if (!message?.folder || message.folder === state.project?.folder) teamSoon(); };
  api.onBoardChanged?.(teamChanged);
  api.onWorkEvent?.(m => { if (m.kind === 'progress') artifacts?.output(m.request, m.text, { module: m.module }); });
  api.onResearchOutput?.(m => { if (m?.chunk) artifacts?.output(m.request, m.chunk, { replace: true }); });
  api.onAiDoing?.(window.DoingRing.hear);
  api.aiDoing?.().then(list => list?.forEach(window.DoingRing.hear), () => {});   // a page that opens while something is being done
  if (boardFab) window.BoardDock?.mount({ button: boardFab, beside: $('view-tools'),
    boxes: [$('composer'), ui.outline, $('document-page'), $('research-page'), $('memory-page'), $('load-page'), $('works-page'), ui.settings],   // a page that fills the main area reaches the corner too
    watch: [$('home'), $('chat')] });
  boardFab?.addEventListener('click', () => (boardFull && !boardFull.hidden && !boardClosing ? closeBoard() : openBoard()));
  // drag the window by its bar (not by its buttons); it stays inside the window
  boardFull?.querySelector('.wb-bar')?.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const r = boardFull.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top, bar = e.currentTarget;
    bar.setPointerCapture?.(e.pointerId);
    boardFull.classList.add('is-moving');
    const move = ev => {
      const x = Math.min(innerWidth - 80, Math.max(80 - r.width, ev.clientX - dx)), y = Math.min(innerHeight - 48, Math.max(8, ev.clientY - dy));
      Object.assign(boardFull.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
    };
    const up = () => { boardFull.classList.remove('is-moving'); bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
  $('board-close')?.addEventListener('click', closeBoard);
  boardFull?.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); closeBoard(); } });
  // the button that was pressed may have been drawn anew: the key then comes from the page itself
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented && e.target === document.body && boardFull && !boardFull.hidden) closeBoard(); });
  // the cards pinned from the chat, in a row under the panes (board-pins.js); a click goes back to that message
  let boardPins = null;
  function pinsRow() {
    boardPins ||= window.BoardPins.mount($('board-pins'), { store: localStorage, onChange: renderBoard, onOpen: item => {
      closeBoard();
      const n = item.ref && ui.projectHub.querySelector('[data-id="' + CSS.escape(item.ref) + '"]');
      if (!n) { showToast('聊天里已经找不到这一条了'); return; }
      n.scrollIntoView({ block: 'center', behavior: window.Motion?.calm() ? 'auto' : 'smooth' });
      n.classList.remove('room-flash'); void n.offsetWidth; n.classList.add('room-flash');
    } });
    return boardPins;
  }
  function renderBoard() {
    if (!boardFull) return;
    if (!boardFull.hidden && (!state.project || (teamFolder && teamFolder !== state.project.folder))) shutBoard();
    if (!state.project) { if (boardFab) boardFab.hidden = true; return; }
    pinsRow().update(state.project.folder);
    if (boardFab) boardFab.hidden = threeOn || !(floorsData.floors || []).some(f => !f.virtual && f.steps);   // the round button: once some floor has steps
    const count = $('board-fab-count'), pinned = boardPins.pins.length;
    if (count) { count.hidden = !pinned; count.textContent = String(pinned); }
  }
  // 钉到白板: a small card flies from the message to the 白板 button and lands there
  function pinToBoard(node, item) {
    pinsRow().pin(item);
    const tab = threeOn ? $('board-pins') : boardEntry(), from = node.getBoundingClientRect(), to = tab?.getBoundingClientRect();
    if (tab && to && to.width && !window.Motion?.calm()) {
      const ghost = el('div', 'pin-ghost', item.text.slice(0, 40));
      ghost.style.left = from.left + 'px'; ghost.style.top = from.top + 'px'; ghost.style.width = Math.min(from.width, 260) + 'px';
      document.body.append(ghost);
      const dx = to.left + to.width / 2 - (from.left + Math.min(from.width, 260) / 2), dy = to.top + to.height / 2 - (from.top + 20);
      const run = ghost.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: 'translate(' + dx * .55 + 'px,' + (dy * .55 - 40) + 'px) scale(.6)', opacity: .9, offset: .55 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.12)', opacity: 0 }],
        { duration: window.Motion?.ms('slow', 1.6) || 640, easing: window.Motion?.ease('') || 'ease' });
      run.onfinish = () => { ghost.remove(); tab.classList.remove('got-pin'); void tab.offsetWidth; tab.classList.add('got-pin'); };
    } else tab?.classList.add('got-pin');
  }
  function pinButton(node, item) {
    const b = window.IconButton('pin', '钉到白板', e => { e.stopPropagation(); pinToBoard(node, item()); mark(); }, 'room-pin msg-act');
    // filled and upright while the card is on the 白板; asked again as you come near, because it can be taken down over there
    function mark() {
      const on = Boolean(boardPins?.has('msg:' + node.dataset.id));
      b.classList.toggle('done', on);
      b.title = on ? '已钉在白板上' : '钉到白板';
      b.setAttribute('aria-label', b.title);
    }
    mark();
    node.addEventListener('pointerenter', mark);
    b.addEventListener('focus', mark);
    return b;
  }
  function renderFloors() {
    renderRoomHead();
    projectFiles?.render();
    const slot = $('floors-slot');
    if (!window.FloorsView || !state.project) { show(slot, false); renderSides(); return; }
    floorNote = ui.floorNote;
    if (!floorsView) {
      floorsView = window.FloorsView.mount(slot, {
        onInventory: async(action,input)=>{const result=await api.takeover(action,input);if(action==='confirm') await loadFloors();return result;},
        onTopic: async (action, input) => { const result = await api.researchTopic(action, input); if (action === 'confirm') { selectedFloor = result.floors[0]; await loadFloors(); await refresh(); } return result; },
        // Off the 「新消息」 line first (new-line.js), or the room pulls the form back out of view; a form taller than the room starts at its top.
        onShown: () => requestAnimationFrame(() => {
          roomLine.release();
          slot.scrollIntoView({ block: slot.offsetHeight > ui.chatScroll.clientHeight ? 'start' : 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
        }),
        onUseRelay: async f => {
          if (!f || !f.relayDraft || !f.relayDraft.prompt) return;
          try {
            selectedFloor = f.id;
            await api.submitRequest(f.relayDraft.prompt, null, f.id);
            await Promise.all([loadFloors(), refresh()]);
          } catch (error) { ui.error.textContent = plainError(error); }
        },
        onDismissRelay: async id => {
          try { if (api.dismissFloorRelay) await api.dismissFloorRelay(id); await loadFloors(); }
          catch (error) { ui.error.textContent = plainError(error); }
        },
        onResolveReopen: async (id, approve, ticket) => {
          try { if (api.resolveFloorReopen) await api.resolveFloorReopen(id, approve, ticket); await loadFloors(); }
          catch (error) { ui.error.textContent = plainError(error); }
        },
      });
    }
    floorsView.update({ folder: state.project.folder, inventory: floorsData.inventory, floors: floorsData.floors, selected: selectedFloor });
    renderBoard();
    teamSoon();
    renderSides();
    const f = selectedFloor && floorsData.floors.find(x => x.id === selectedFloor);
    const base = ui.input.dataset.base || (ui.input.dataset.base = ui.input.placeholder);
    ui.input.placeholder = f ? '直接和「' + f.name + '」说：要做什么、问进度都行' : base;   // short enough to fit; examples live in the empty page
    $('chat').classList.toggle('on-floor', Boolean(f));
    renderProjectHub();
    if (lastItems) renderMessages(floorItems(lastItems));
  }
  // The picked floor's own conversation (floor-talk.js on the computer): what was said to it and its answers, under its requests;
  // a 递单 or joint plan waiting for you is answered right here. Above the box, the floor's step checklist (floor-steps.js).
  // Nothing of this shows without a floor picked: that is the project 总管's conversation.
  const pickedFloor = () => {
    const f = selectedFloor && floorsData.floors.find(x => x.id === selectedFloor);
    return f || null;
  };
  // 「− N路 +」 and 「单路」 on a swarm card in the 步骤树: main.js swarm:set → setRequestSwarm
  let swarmSetting = false;
  async function setSwarmCount(request, n) {
    if (!request || !api.setSwarm || swarmSetting) return;
    swarmSetting = true;
    try {
      await api.setSwarm(request, n);
      await loadFloors();
    } catch (error) {
      if (ui.error) ui.error.textContent = plainError(error);
    } finally {
      swarmSetting = false;
    }
  }
  // (2026-12-11) The project's one chat room: what the project 总管 said, what every floor said (floor-talk.js), a 递单 or joint plan
  // waiting for you as a decision card, and the 递单 floors settled between themselves as one quiet line (层之间自己解决：看得见，不打扰你).
  const ticketWords = { asked: '已递出', accepted: '进行中', running: '进行中', working: '进行中', waiting: '在等', done: '已完成', declined: '没接' };
  const floorAnswered = new Map();   // a floor's card answered here: which option, until the floor's own data moves on
  var roomHistory;
  function roomHistoryFor() {
    const folder = state.project?.folder;
    if (!roomHistory || roomHistory.folder !== folder) roomHistory = { folder, entries: [], before: null, hasMore: false, loaded: false, busy: false, version: 0, refreshTried: null, refreshing: false, error: '' };
    return roomHistory;
  }
  function refreshRoomHistory(h) {
    const version = projectHubView.projectHub?.room?.version;
    if (!api.roomPage || !h.loaded || !h.entries.length || h.busy || h.refreshing || !Number.isSafeInteger(version) || h.version === version || h.refreshTried === version) return;
    h.refreshing = true; h.refreshTried = version;
    let stale = false;   // the project was left while it was asked: nothing was read
    const valid = () => !stale && h === roomHistory && h.folder === state.project?.folder && version === projectHubView.projectHub?.room?.version && !h.busy;
    window.RoomRecords.refresh(h.entries, options => api.roomPage(h.folder, options).then(page => { stale ||= Boolean(page?.stale); return page; }), valid).then(rows => {
      if (!rows || !valid()) return;
      h.entries = rows; h.version = version; h.error = '';
    }).catch(() => {
      if (valid()) h.error = '旧消息的最新状态暂时读不到，请重新打开项目再试';
    }).finally(() => {
      h.refreshing = false;
      if (h === roomHistory && h.folder === state.project?.folder) renderProjectHub();
    });
  }
  function roomRecords() {
    if (projectHubView.projectHub?.folder !== state.project?.folder) return [];
    const h = roomHistoryFor();
    refreshRoomHistory(h);
    return window.RoomRecords.merge(h.entries, projectHubView.projectHub?.room?.entries);
  }
  async function loadOlderRoom() {
    const h = roomHistoryFor(), folder = h.folder;
    if (!folder || h.busy || !api.roomPage) return;
    const before = h.loaded ? h.before : projectHubView.projectHub?.room?.before;
    if (!before) return;
    if (h.entries.length >= window.RoomRecords.LIMIT - 200) { h.error = '这一页消息已经很多了，请重新打开项目再查看近期对话'; renderProjectHub(); return; }
    h.busy = true; h.error = ''; renderProjectHub();
    const height = ui.chatScroll.scrollHeight, top = ui.chatScroll.scrollTop;
    try {
      const page = await api.roomPage(folder, { before, limit: 100 });
      if (page.stale || h !== roomHistory || folder !== state.project?.folder) return;
      h.entries = window.RoomRecords.merge(page.entries, roomRecords());
      h.before = page.before; h.hasMore = page.hasMore; h.loaded = true;
      h.version = 0; h.refreshTried = null;
      window.TalkIn?.freshIds('hub:' + folder, page.entries.map(m => m.id));
    } catch { if (h === roomHistory) h.error = '更早的消息暂时读不到，点一下再试'; }
    finally {
      h.busy = false;
      if (h === roomHistory && folder === state.project?.folder) {
        renderProjectHub();
        ui.chatScroll.scrollTop = top + ui.chatScroll.scrollHeight - height;
      }
    }
  }
  function roomFloorEntries() {
    const out = roomRecords().map(m => window.RoomRecords.floorEntry(m, floorsData.floors)).filter(Boolean);
    // 幕后 (2026-12-12): what floors, AIs and experts said among themselves, one quiet line each
    for (const t of backstage.threads) {
      const f = (floorsData.floors || []).find(x => x.id === t.floor);
      if (f) out.push({ at: t.at || 0, key: 'bs:' + t.id, floor: f, backstage: t });
    }
    return out;
  }
  // var: renderProjectHub may run before this line on start-up
  var backstage = { folder: null, threads: [], open: new Set(), seq: 0 };
  async function loadBackstage() {
    const folder = state.project?.folder;
    if (!folder || !api.backstage) return;
    const seq = ++backstage.seq;
    let threads = [];
    try { threads = await api.backstage() || []; } catch { return; }
    if (seq !== backstage.seq || folder !== state.project?.folder) return;
    if (backstage.folder !== folder) backstage.open = new Set();
    const sig = JSON.stringify(threads.map(t => [t.id, t.lines.length, t.at, t.state]));
    const same = backstage.folder === folder && sig === backstage.sig;
    backstage.folder = folder; backstage.threads = threads; backstage.sig = sig;
    if (!same) { renderProjectHub(); teamSoon(); }
  }
  // 「谁 ─── 谁」 and what about, for the 三框 chat; in 聚焦 the one-line form beside it shows (three-pane.css)
  function handLine(from, to, note) {
    const box = el('span', 'hand'), ends = el('span', 'hand-ends');
    ends.append(el('b', '', from), el('i'), el('b', '', to));
    box.append(ends, el('small', '', note));
    return box;
  }
  // one faint line: who talked to whom and how much; a click unfolds what they said, in small quiet bubbles
  function backstageNode(e) {
    const t = e.backstage, f = e.floor, open = backstage.open.has(t.id);
    const box = el('div', 'room-backstage k-' + t.kind + (open ? ' open' : ''));
    box.dataset.id = e.key;
    const line = el('button', 'room-bs-line');
    line.type = 'button';
    line.setAttribute('aria-expanded', String(open));
    line.title = window.Room.floorLabel(f) + ' · ' + t.title;
    const what = { lines: '聊了 ' + t.lines.length + ' 句', checks: '复核意见', panel: '审稿意见', modules: '互相留言 ' + t.lines.length + ' 条', ask: t.state }[t.kind] || t.lines.length + ' 条';
    const said = t.lines.find(l => l.to);
    line.append(handLine(said?.who || t.lines[0]?.who || '幕后', said?.to || f.name, t.title + ' · ' + what), el('span', 'room-bs-tag', t.kind === 'ask' ? '互问' : '幕后'), el('span', 'room-bs-floor t-' + (f.template || 'build'), f.level ? f.level + 'F' : f.name),
      el('span', 'room-bs-title', t.title), el('span', 'room-bs-count', what), el('span', 'room-bs-chev'));
    line.addEventListener('click', () => {
      const was = backstage.open.has(t.id);
      if (was) backstage.open.delete(t.id); else backstage.open.add(t.id);
      const fresh = backstageNode(e);
      box.replaceWith(fresh);
      const body = fresh.querySelector('.room-bs-body');
      if (body && !was) window.Motion?.animate(body, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 'base', easing: 'out' });
    });
    box.append(line);
    if (open) {
      const body = el('div', 'room-bs-body');
      for (const l of t.lines) {
        const row = el('div', 'room-bs-said');
        const head = el('div', 'room-bs-who');
        head.append(el('b', '', l.who), ...(l.to ? [el('span', '', '→ ' + l.to)] : []), ...(l.tone ? [el('em', '', l.tone)] : []));
        row.append(head, el('p', '', l.text));
        body.append(row);
      }
      box.append(body);
    }
    return box;
  }
  // who said it: the floor's face on the left (Room.avatar), its name and which AI on the line above the words
  const floorTag = (f, extra) => {
    const tag = el('span', 'room-floor t-' + (f.template || 'build'));
    tag.append(el('span', 'room-level', f.level ? f.level + 'F' : '层'), el('b', 'room-name', f.name), ...(extra ? [el('span', 'room-who', extra)] : []));
    return tag;
  };
  // (2026-12-13) a research round's report. (2026-12-23 用户「能用图的尽量不用文字」) which round, its number (coloured by how it stands to the
  // baseline) and the small curve; the words are behind 看全文, the round itself behind 看这一轮
  var reportsOpen = new Set();
  // 实测图览（2027-01-02）：这一轮的图直接摆在汇报卡里。数画成小图（result-figures.js），样例图是一排等高的缩略图，点开看大图。
  // 聊天室常常整块重画，取到的图连同尺寸记着，重画时当场摆回，不再取一遍；取不到的安静地不显示。
  var reportShots = new Map();   // request + id -> 取的路上是 Promise，取到是 { src, w, h }，取不到是 null
  function reportShot(request, id) {
    const key = request + '\n' + id;
    if (!reportShots.has(key)) {
      if (reportShots.size >= 60) reportShots.delete(reportShots.keys().next().value);
      const load = async () => {
        const img = new Image();
        img.src = await api.researchFigureImage(request, id);
        await img.decode();
        return { src: img.src, w: img.naturalWidth, h: img.naturalHeight };
      };
      reportShots.set(key, load().catch(() => null).then(got => { if (reportShots.has(key)) reportShots.set(key, got); return got; }));
    }
    return reportShots.get(key);
  }
  function reportFigures(rep, card) {
    const box = el('div', 'rep-figs'), charts = el('div', 'rep-charts'), shots = el('div', 'rep-shots');
    const name = (rep.round ? '第 ' + rep.round + ' 轮' : '基线');
    // 格子多的图高一点，字才不会叠在一起
    const tall = f => Math.max(132, Math.min(262, f.kind === 'bars' ? 22 + 30 * f.items.length : f.kind === 'matrix' ? 26 + 18 * f.labels.length : f.kind === 'replay' ? 48 + 36 * f.tracks.length : 0));
    for (const f of rep.figures.filter(f => f.kind !== 'images')) {
      const cell = el('div', 'rep-chart');
      try {
        cell.style.setProperty('--tall', tall(f) + 'px');
        cell.append(el('div', 'rep-chart-name', f.title || window.ResultFigures.NAME[f.kind]));
        window.ResultFigures.mount(cell, { figures: [f] });   // 不叫 play()：重画时直接是画好的样子，不从头再长一遍
        charts.append(cell);
      } catch { /* 画不出的那张不显示，汇报照常 */ }
    }
    const waiting = [];
    for (const { id, title } of rep.figures.filter(f => f.kind === 'images').flatMap(f => f.items.map(i => ({ id: i.id, title: i.label || f.title || '样例' }))).slice(0, 3)) {
      const b = el('button', 'rep-shot');
      b.type = 'button'; b.hidden = true; b.title = '点开看大图';
      b.setAttribute('aria-label', '看大图：' + name + '，' + title);
      shots.append(b);
      const show = got => {
        if (!got) return;
        const img = el('img');
        img.alt = ''; img.decoding = 'sync'; img.width = got.w; img.height = got.h; img.src = got.src;
        b.append(img, el('span', null, title));
        b.addEventListener('click', () => { openShot(got.src, name + ' · ' + title); ui.shotClose?.focus(); });   // Esc 先关大图，不是它后面的面板
        b.hidden = box.hidden = false;
      };
      const had = reportShots.get(rep.request + '\n' + id);
      if (had === null || had?.src) show(had);
      else waiting.push(() => Promise.resolve(reportShot(rep.request, id)).then(got => { show(got); if (got) window.Motion?.animate(b, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' }); }));
    }
    box.hidden = !charts.children.length && ![...shots.children].some(b => !b.hidden);
    box.append(el('div', 'rep-figs-name', '实测图览'), ...(charts.children.length ? [charts] : []), ...(shots.children.length ? [shots] : []));
    // 看得到这张卡时才去取图
    if (waiting.length) new IntersectionObserver((seen, eye) => {
      if (!seen.some(e => e.isIntersecting)) return;
      eye.disconnect();
      for (const go of waiting) go();
    }, { rootMargin: '240px', scrollMargin: '240px' }).observe(card);
    return box;
  }
  function roundReportCard(m, f) {
    const rep = m.report, now = rep.points.at(-1), unit = rep.metric?.unit;
    const card = el('div', 'rep-card round t-' + (f.template || 'research') + (rep.tone ? ' k-' + rep.tone : ''));
    const head = el('div', 'rep-head');
    head.append(el('em', null, String(Number(now.value.toPrecision(4))) + (unit ? ' ' + unit : '')), el('span', null, (rep.round ? '第 ' + rep.round + ' 轮' : '基线') + ' · ' + (rep.metric?.label || '主指标')));
    card.append(head);
    const viz = window.Room.spark?.(rep, m.id, text => addChatDraft(text, f, card));
    if (viz) card.append(viz);
    if (rep.figures?.length) card.append(reportFigures(rep, card));
    const words = el('div', 'hub-msg-text', String(m.text || '')), row = el('div', 'rep-act');
    words.hidden = !reportsOpen.has(m.id);
    const more = button(words.hidden ? '看全文' : '收起', 'link', () => {
      words.hidden = !words.hidden;
      if (words.hidden) reportsOpen.delete(m.id); else reportsOpen.add(m.id);
      more.textContent = words.hidden ? '看全文' : '收起';
      if (!words.hidden) window.Motion?.animate(words, [{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: 'base', easing: 'out' });
    });
    row.append(more);
    if (rep.request && requestsById.has(rep.request)) row.append(button('看这一轮', 'secondary', () => openById(rep.request)));
    card.append(words, row);
    return card;
  }
  var hubTabShown, hubWordShown, hubViewOpen = false;   // what the room's menu showed last time: a change plays the swap (2026-12-17)
  document.addEventListener('pointerdown', e => {
    const open = document.querySelector('#project-hub .hub-view[open]');
    if (open && !open.contains(e.target)) open._close?.();
  }, true);
  // 主线瘦身：主线放多少（全部 / 精简 / 只看结果），记在本机
  var roomFoldMode = (() => { try { const v = localStorage.getItem('room.fold'); return ['all', 'brief', 'result'].includes(v) ? v : 'brief'; } catch { return 'brief'; } })();
  var roomFoldOpen = new Set();
  // 折起来的一段：「2F 研究层 · 干了 12 分钟 · 4 句 · 幕后 1 段」，点开就地展开那几句
  function roomFoldNode(f) {
    const open = roomFoldOpen.has(f.key);
    const box = el('div', 'room-fold' + (open ? ' open' : ''));
    box.dataset.id = f.key;
    const line = el('button', 'room-fold-line');
    line.type = 'button';
    line.setAttribute('aria-expanded', String(open));
    line.append(el('span', 'room-fold-floor t-' + (f.floor.template || 'build'), window.Room.floorLabel(f.floor)),
      el('span', 'room-fold-what', window.RoomFold.words(f)), el('span', 'room-bs-chev'));
    const talk = el('button', 'room-fold-talk', '单聊');
    talk.type = 'button';
    talk.title = '在右边打开' + window.Room.floorLabel(f.floor) + '的对话，直接跟这一层说';
    talk.addEventListener('click', () => openRoomSide(f.floor.id));
    line.addEventListener('click', () => {
      if (roomFoldOpen.has(f.key)) roomFoldOpen.delete(f.key); else roomFoldOpen.add(f.key);
      renderProjectHub();
    });
    box.append(line, talk);
    if (open) {
      const body = el('div', 'room-fold-body');
      for (const e of f.entries) body.append(roomFloorNode(e));
      box.append(body);
    }
    return box;
  }
  // 单聊侧栏（2026-12-16，参考 t3code 的子智能体侧栏、Claude Code 团队的成员面板）：点一层的头像或折叠行的「单聊」，
  // 聊天室上面滑出这一层自己的对话：它说过的每一句、递单、幕后，和你对它说的话，不折叠；底下一个输入框，说的话直接交给这一层。
  // 主线照旧（你对它说的话主线里也留一行，什么都不会丢）。Esc 或「← 聊天室」回去。
  var roomSide = null, roomSideFolder = null;   // the floor id the side panel shows, and whose project it is
  function sideAvatar(f) {
    const a = window.Room.avatar(f);
    const b = el('button', 'room-ava-btn');
    b.type = 'button';
    b.title = '跟' + window.Room.floorLabel(f) + '单聊';
    b.setAttribute('aria-label', b.title);
    b.append(a);
    b.addEventListener('click', () => openRoomSide(f.id));
    return b;
  }
  function openRoomSide(id) {
    roomSide = id; roomSideFolder = state.project?.folder || null;
    renderRoomSide();
    $('room-side')?.querySelector('textarea')?.focus();
  }
  function closeRoomSide() {
    roomSide = null;
    renderRoomSide();
  }
  function renderRoomSide() {
    let side = $('room-side');
    if (window.ResearchCharts.afterDrag(side, renderRoomSide)) return;
    const f = roomSide && state.project && state.project.folder === roomSideFolder && (floorsData.floors || []).find(x => x.id === roomSide);
    if (!f) { if (side) { side.hidden = true; side.replaceChildren(); } roomSide = null; return; }
    if (!side) {
      side = el('aside', 'room-side');
      side.id = 'room-side';
      side.setAttribute('role', 'dialog');
      side.setAttribute('aria-modal', 'false');
      side.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeRoomSide(); } });
      $('chat')?.append(side);
    }
    side.setAttribute('aria-label', '跟' + window.Room.floorLabel(f) + '单聊');
    const keepDraft = side.querySelector('textarea')?.value || '';
    const head = el('div', 'room-side-head');
    const back = el('button', 'room-side-back', '← 聊天室');
    back.type = 'button';
    back.addEventListener('click', closeRoomSide);
    const who = el('div', 'room-side-who');
    who.append(window.Room.avatar(f), el('b', null, window.Room.floorLabel(f)));
    const sv = f.swarm && f.swarm.status === 'active' ? f.swarm : null;
    const busy = (f.steps?.steps || []).filter(st => st.state === 'doing').length;
    head.append(back, who, el('span', 'room-side-note', sv ? '蜂群 ' + sv.active + ' / ' + sv.limit + ' 路在跑' : busy ? busy + ' 步在做' : ''));
    const list = el('div', 'room-side-list');
    const mine = roomFloorEntries().filter(e => e.floor && e.floor.id === f.id).sort((a, b) => (a.at || 0) - (b.at || 0) || (a.seq || 0) - (b.seq || 0));
    if (!mine.length) list.append(el('p', 'note', '这一层还没说过话。在下面跟它说，它会在这里回你。'));
    for (const e of mine) list.append(roomFloorNode(e, '@side'));
    const waiting = projectQueue ? [projectQueue.currentEntry(), ...projectQueue.waiting()].filter(x => x && !saidAlready(x.item) && x.item.floor === f.id && x.item.folder === state.project.folder) : [];
    for (const w of waiting) list.append(pendingCoordinatorBubble(w, w !== projectQueue.currentEntry()));
    if (answering(state.project.folder, f.id) && (!projectDraft || window.AnswerView.get('drafting@side'))) list.append(answeringBubble('@side'));
    const form = el('form', 'room-side-form');
    const input = el('textarea');
    input.rows = 1;
    input.placeholder = '跟' + f.name + '说…';
    input.setAttribute('aria-label', input.placeholder);
    input.value = keepDraft;
    const go = el('button', 'room-side-send', '发送');
    go.type = 'submit';
    form.append(input, go);
    form.addEventListener('submit', e => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || !state.project) return;
      input.value = '';
      projectQueue.push({ text, files: null, draftKey: null, floor: f.id, folder: state.project.folder });
      renderRoomSide();
    });
    enterSends(input, () => form.requestSubmit());
    window.AnswerView.swap(side, [head, list, form]);
    side.hidden = false;
    list.scrollTop = list.scrollHeight;
  }
  // 过程卡（run-card.js）只在回答里：放不放由回答的 AI 判断（roles/answers.md）。做完以后你又说了别的，它自己折成一行；点开过的不再折
  const runPinned = new Map();   // key -> 你点开（true）还是折起（false）的
  // m: the answer it is drawn in (:::steps); none while that answer is still being written. One task has one card open: the newest report of it.
  function runFold(run, key, m, id) {
    const pin = runPinned.get(key), when = m ? window.TalkBreak.timeOf(m) : 0;
    const said = Math.max(0, ...[...roomRecords(), ...(projectHubView.projectHub?.messages || [])].filter(x => x.role === 'user').map(x => window.TalkBreak.timeOf(x) || 0));
    if (m && window.RunCard.told(id, m.id, when)) setTimeout(() => { if (state.project) renderProjectHub(); window.AnswerView.refresh(); });   // the one before folds
    const stale = Boolean(m) && window.RunCard.newest(id) !== m.id;
    return { isFolded: pin === undefined ? stale || (said > when && window.RunCard.folded(run, said)) : !pin,
      fold: yes => { runPinned.set(key, !yes); renderProjectHub(); window.AnswerView.refresh(); } };
  }
  function runActions(run, key, f, m = null) {
    const id = run.request;
    const act = async fn => { try { await fn(); await loadFloors(); } catch (error) { showToast(plainError(error)); } };
    return { ...runFold(run, key, m, id), stop: () => act(() => api.haltRequest(id)), go: () => act(() => api.goOnRequest(id)), drop: lane => act(() => api.dropLane(id, lane)),
      ask: () => addChatDraft('接着刚才的' + run.title + '，', f, null), read: () => openById(id), near: () => nearChatBottom(ui.chatScroll), follow: () => scrollChatScroll(true, true) };
  }
  // 你这句补进了哪一层的哪条任务（main.js landedAt）：点一下打开那条任务
  function landedChip(to) {
    const b = button('', 'landed', () => openById(to.requestId));
    b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 2.5v5a3 3 0 0 0 3 3h7M10 7.5l3 3-3 3"/></svg>';
    b.append(el('b', null, '补进了' + (to.floor ? ' ' + to.floor : '')), el('span', null, '「' + shortTitle(requestsById.get(to.requestId)?.text || to.title) + '」'));
    b.title = '打开这条任务';
    return b;
  }
  function roomFloorNode(e, spot = '') {
    const f = e.floor;
    if (e.backstage) return backstageNode(e);
    if (e.said) {
      const m = e.said;
      if (m.role === 'user') {   // what you said to this floor: your bubble, with the @ it went to
        const box = el('div', 'hub-msg user to-floor');
        box.dataset.id = m.id;
        const text = el('div', 'hub-msg-text');
        text.append(el('span', 'room-at t-' + (f.template || 'build'), window.Room.floorToken(f)), document.createTextNode(' ' + m.text));
        box.append(text);
        window.DesignWall?.chat(box, m, designContext());
        return box;
      }
      const box = el('div', 'hub-msg floor has-ava');
      box.dataset.id = m.id;
      const head = el('div', 'hub-msg-head');
      head.append(floorTag(f, m.who));
      box.append(sideAvatar(f), head);
      if (m.report) box.append(roundReportCard(m, f));
      else if (m.halt) box.append(window.HaltLine.node(m.id, m.halt));
      else {
        const written = answerNode(m, f, spot), text = el('div', 'hub-msg-text', written ? undefined : m.text);
        if (written) text.append(written);
        box.append(text);
      }
      if (m.landed) box.append(landedChip(m.landed));
      window.DesignWall?.chat(box, m, designContext());
      return box;
    }
    if (e.handoff) {   // a 递单 between floors: you see it, it does not ask you
      const t = e.handoff, from = (floorsData.floors || []).find(x => x.id === t.from);
      const box = el('div', 'room-handoff');
      box.dataset.id = e.key;
      const about = String(t.text || '').split('\n')[0];
      const ends = (from ? window.Room.floorLabel(from) : '另一层') + ' → ' + window.Room.floorLabel(f);
      box.title = ends + '：' + String(t.text || '');
      box.append(handLine(from ? window.Room.floorLabel(from) : '另一层', window.Room.floorLabel(f), [about, ticketWords[t.status]].filter(Boolean).join(' · ')), el('span', 'room-handoff-tag', '层间递单 · 不用你管'),
        el('span', 'room-handoff-text', ends + '：' + about),
        el('span', 'room-handoff-state', ticketWords[t.status] || ''));
      return box;
    }
    // a 递单 or a joint plan waiting for you: the floor asks, in a decision card
    const project = projectsCache.find(p => p.folder === state.project?.folder);
    const place = { project: project ? project.cityId : undefined, floor: f.id };
    const box = el('div', 'hub-msg floor asks has-ava');
    box.dataset.id = e.key;
    const head = el('div', 'hub-msg-head');
    head.append(floorTag(f), el('span', 'room-at-you', '@你'));
    box.append(window.Room.avatar(f), head);
    const t = e.ticket;
    const it = t ? { kind: 'ticket', ...place, ticket: t.id, needsDetail: Boolean(t.needsDetail), needsMaterial: Boolean(t.needsMaterial) }
      : { kind: 'joint-plan', ...place, joint: e.joint.id };
    if (t && (t.needsDetail || t.needsMaterial)) {   // these need a sentence or a file first: the row with its input box
      box.append(el('div', 'hub-msg-text', (t.needsMaterial ? '文献递单等你补资料：' : '递单等你补一句：') + t.text));
      if (t.needsMaterial && t.decision) box.append(el('p', 'note', t.decision));
      box.append(window.DecisionRow.decisionRow(it, decideOnBoard));
      return box;
    }
    const from = t && (floorsData.floors || []).find(x => x.id === t.from);
    const options = t
      ? [{ label: '同意，去做', consequence: '交给' + f.name + '按这张递单去做，做完结果递回' + (from ? from.name : '上一层') + '。', value: { approve: true } },
        { label: '不做', consequence: '递单退回，两层都照原计划继续。', value: { approve: false } }]
      : [{ label: '同意联合训练', consequence: '几间办公室按这份方案一起训练，共用一套设置和对照。', value: true },
        { label: '先不', consequence: '各自照原计划训练，方案留着以后再说。', value: false }];
    const answered = floorAnswered.get(e.key);
    box.append(window.Room.card({ id: e.key, tag: t ? (from ? from.name + ' 递来的单' : '递单') : '联合训练方案',
      question: t ? t.text : '几间办公室一起训练？', why: (t ? t.why : e.joint.why) || '', options, recommended: 0,
      chosen: answered ? answered.choice : null, busy: answered === 'busy',
      onChoose: async i => {
        floorAnswered.set(e.key, 'busy'); renderProjectHub();
        try { await decideOnBoard(it, options[i].value); floorAnswered.set(e.key, { choice: i }); }
        catch { floorAnswered.delete(e.key); }
        await loadFloors();
      } }));
    return box;
  }
  let lastItems = null;
  const floorItems = items => {
    const f = selectedFloor && floorsData.floors.length > 1 && floorsData.floors.find(x => x.id === selectedFloor);
    return f ? items.filter(i => f.requests.includes(i.id)) : items;
  };
  // A request that read like an experiment went to a research floor by itself: say so, with a way back.
  // What the assistant said it would open (2026-12-02: these used to be buttons on the page).
  async function runAssistantAction(a, reply) {
    try {
      if (a.do === 'floor') { selectFloor(a.floor || null); if (reply?.text) showToast(reply.text); }
      else if (a.do === 'building') { if (a.show === false) closeBoard(); else openBoard(); }
      else if (a.do === 'inventory') await floorsView?.openInventory();
      else if (a.do === 'topic') floorsView?.openTopic(a.goal || '');
      else if (a.do === 'experts') await openExperts();
      else if (a.do === 'office' && a.floor) openFloorBoard(a.floor);
      else if (a.do === 'settings') await openSettings();
      else if (a.do === 'team') await openTeam();
      else if (a.do === 'helpers') await openHelpers();
      else if (a.do === 'replay') replayRequest(a.goal || '');
      else if (a.do === 'export-brief') {
        const all = floorsData.floors || [];
        const f = all.find(x => x.template === 'research' && x.requests.length) || all.find(x => /^(?:survey|writing)$/.test(x.template) && x.requests.length);
        if (!f) { showToast('还没有研究层的进展可以导出'); return; }
        await api.floorDocument(f.requests[0], 'export-brief');
        showToast('研究进展页已导出');
      }
    } catch (error) { showToast(plainError(error)); }
  }

  const prepDrafts = new Map();   // message id -> the choices on the card, kept while background updates redraw it
  function prepCard(m) {
    const p = m.prep;
    const pick = prepDrafts.get(m.id) || { floors: new Set(p.floors.filter(f => f.on).map(f => f.template)), hands: p.hands, dispatch: p.dispatch,
      budget: p.budget === null ? '' : String(p.budget), github: Boolean(p.github), paper: p.paper || 'none' };
    prepDrafts.set(m.id, pick);
    const card = el('div', 'prep-card');
    const row = (label, ...control) => { const r = el('div', 'prep-row'); r.append(el('span', 'prep-label', label), ...control); return r; };
    if (p.floors.length) {
      const list = el('div', 'prep-floors');
      for (const f of p.floors) {
        const l = el('label', 'prep-check'), cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = pick.floors.has(f.template);
        cb.addEventListener('change', () => { if (cb.checked) pick.floors.add(f.template); else pick.floors.delete(f.template); });
        l.append(cb, el('b', null, f.name), el('span', 'note', f.why));
        list.append(l);
      }
      card.append(row('要盖的楼层', list));
    }
    const select = (options, value, onChange) => {
      const s = document.createElement('select');
      for (const [v, t] of options) s.append(new Option(t, v, false, v === value));
      s.addEventListener('change', () => onChange(s.value));
      return s;
    };
    if (p.paper) {
      const formats = window.FloorsView?.paperFormats || {};
      const opts = [['none', '先不写'], ...['article', 'ieee', 'ral', 'tro', 'icra', 'iros', 'acm', 'neurips', 'icml', 'iclr', 'cvpr', 'lncs', 'markdown'].map(v => [v, '写，' + (formats[v] || v)])];
      card.append(row('写成论文', select(opts, pick.paper, v => { pick.paper = v; }), el('span', 'note', '要写的话加一层写作层，用研究层的实验证据按章节写')));
    }
    card.append(row('托管', select(HANDS.map(h => [h.id, h.name]), pick.hands, v => { pick.hands = v; })));
    card.append(row('派活', select([['save', '省钱'], ['balanced', '均衡'], ['quality', '质量优先']], pick.dispatch, v => { pick.dispatch = v; })));
    const money = document.createElement('input');
    money.type = 'number'; money.min = '0'; money.step = '1'; money.placeholder = '不设上限'; money.value = pick.budget;
    money.setAttribute('aria-label', '每月最多花多少元');
    money.addEventListener('input', () => { pick.budget = money.value; });
    card.append(row('每月花钱上限', money, el('span', 'note', '单位是元，只算按量付费的 AI 和租的机器')));
    if (typeof p.github === 'boolean') {
      const l = el('label', 'prep-check'), cb = document.createElement('input');
      cb.type = 'checkbox'; cb.checked = pick.github;
      cb.addEventListener('change', () => { pick.github = cb.checked; });
      l.append(cb, el('span', null, '在我的 GitHub 上建私有仓库并上传' + (ghProject?.login ? '' : '（要先登录 GitHub）')));
      card.append(row('GitHub', l));
    }
    const busy = actingOn.has(m.id);
    const go = button(busy ? '正在准备…' : '就这样', 'primary', async () => {
      if (actingOn.has(m.id)) return;
      const amount = String(pick.budget).trim();
      if (amount && !(Number(amount) >= 0)) { projectHubView.hubError = '花钱上限请填数字，或者留空'; renderProjectHub(); return; }
      actingOn.add(m.id); projectHubView.hubError = ''; renderProjectHub();
      try {
        const r = await api.assistantPrep(m.id, { paper: pick.paper, floors: [...pick.floors], hands: pick.hands, dispatch: pick.dispatch, budget: amount ? Number(amount) : null, github: pick.github && Boolean(ghProject?.login) });
        if (r?.state) state = r.state;
        prepDrafts.delete(m.id);
        renderAutopilot(); await loadFloors(); await loadRepoStrip?.(); await refresh();
      } catch (error) { projectHubView.hubError = plainError(error); }
      finally { actingOn.delete(m.id); renderProjectHub(); }
    }, busy);
    const bar = el('div', 'hub-suggest-actions');
    bar.append(go, el('span', 'note', '删文件、花钱联网、碰密钥：哪一档都会先问你。'));
    card.append(bar);
    return card;
  }

  function tellPlaced(item) {
    const place = item && item.place;
    if (!floorNote || !place || !place.auto) return;
    const f = floorsData.floors.find(x => x.id === place.floor);
    const home = floorsData.floors.find(x => x.template === 'build');
    // (2026-12-02) the building adds the floor itself when the ask needs it, and says why in one sentence
    const what = { research: '像是要做实验', survey: '像是要先调研', writing: '像是要写成文' }[place.template] || '更适合这一层';
    const name = f ? f.name : '那一层';
    floorNote.replaceChildren(el('span', '', place.added
      ? '我加了一层「' + place.added.name + '」：' + place.added.why + '。'
      : '这句话' + what + '，放进了「' + name + '」。'));
    if (home) floorNote.append(link('放回「' + home.name + '」', async () => {
      try { await api.moveToFloor(item.id, home.id); } catch (error) { ui.error.textContent = plainError(error); }
      floorNote.hidden = true;
      await refresh();
    }));
    floorNote.hidden = false;
  }

  function openExperts(tab = 'lobby') { return window.ExpertOffice.open(api.expertOffice,tab,()=>loadFloors()); }
  $('expert-apartment').onclick = () => openExperts('all');

  function disclosureCard(doc, action) {
    const p = doc.paper, info = p.aiDisclosure || {}, options = doc.disclosureOptions;
    const card = el('details', 'card doc-revise');
    card.append(el('summary', '', 'AI 合规台账与声明'));
    card.open = Boolean(info.blockingViolations?.length);
    const field = (parent, name, input) => {
      input.setAttribute('aria-label', name);
      const label = el('label', 'fl-field');
      label.append(el('span', '', name), input);
      parent.append(label);
      return input;
    };
    const textField = (parent, name, value = '') => {
      const input = el('input');
      input.value = value;
      return field(parent, name, input);
    };
    const checkbox = (parent, name, checked) => {
      const input = el('input');
      input.type = 'checkbox';
      input.checked = !!checked;
      return field(parent, name, input);
    };
    const select = (parent, name, choices, value) => {
      const input = el('select');
      for (const [key, title] of choices) input.add(new Option(title, key));
      input.value = value || '';
      return field(parent, name, input);
    };
    const place = { ai_statement: 'AI 声明', acknowledgments: '致谢', methods: '方法', figure_caption: '图注',
      submission_form: '投稿表', checklist: '投稿清单' };
    const names = options.categories;
    const venue = select(card, '目标刊会', [['', '随论文模板'], ...options.venues], info.venueId);
    card.append(action('保存目标刊会', 'link', 'ai-disclosure-update', () => ({ venueId: venue.value })));
    for (const violation of info.blockingViolations || []) card.append(el('p', 'error', '禁止导出 · ' + names[violation.category][0] + ' · ' + (violation.note || '原始观测图禁止使用生成式 AI')));
    for (const warning of info.warnings || []) card.append(el('p', 'note', warning));
    if (info.placements?.length) card.append(el('p', 'note', '披露位置 · ' + info.placements.map(id => place[id] || id).join('、')));
    const status = { allowed: '允许', restricted: '受限', forbidden: '禁止', unselected: '未选刊会' };
    const categories = Object.entries(names).map(([id, name]) => [id, name[0]]);
    function manualForm(parent, entry = {}) {
      const form = el('details', 'doc-revise');
      form.append(el('summary', '', entry.id ? '编辑外部工具记录' : '补录外部工具'));
      const tool = textField(form, '工具名称', entry.tool);
      const version = textField(form, '版本', entry.version);
      const vendor = textField(form, '提供方', entry.vendor);
      const dates = textField(form, '使用日期或区间', entry.dateRange);
      const category = select(form, '用途', categories, entry.category || 'writing_rewrite');
      const affected = textField(form, '涉及章节或环节（逗号分隔）', (entry.affected || []).join('、'));
      const summary = textField(form, '用途摘要', entry.summary);
      form.append(action('保存记录', 'secondary', 'ai-disclosure-update', () => ({ replaceId: entry.id,
        entry: { tool: tool.value, version: version.value, vendor: vendor.value, dateRange: dates.value,
          category: category.value, affected: affected.value.split(/[,，、]/).map(s => s.trim()).filter(Boolean), summary: summary.value } })));
      parent.append(form);
    }
    for (const entry of info.ledger || []) {
      const row = el('details', 'doc-section');
      row.append(el('summary', '', entry.tool + ' · ' + names[entry.category][0] + ' · ' + status[entry.status]));
      row.append(el('p', 'note', [entry.vendor, entry.version, entry.dateRange, entry.affected.join('、'), entry.summary, entry.note].filter(Boolean).join(' · ')));
      const verified = checkbox(row, '作者已核验此用途', entry.humanVerification);
      const verification = textField(row, '核验说明', entry.humanVerification);
      const privacy = checkbox(row, '已确认该条目的隐私信息', entry.privacyConfirmed);
      row.append(action('保存核验', 'link', 'ai-disclosure-update', () => ({ confirmation: { id: entry.id, verificationKey: entry.verificationKey,
        humanVerification: verified.checked ? verification.value.trim() || '作者已核验该项用途和对应输出' : '', privacyConfirmed: privacy.checked } })));
      if (entry.source === 'manual') {
        manualForm(row, entry);
        row.append(action('移除记录', 'link', 'ai-disclosure-update', { removeId: entry.id }));
      }
      card.append(row);
    }
    manualForm(card);
    for (const [index, fig] of (p.evidence?.customFigures || p.customFigures || []).entries()) {
      const row = el('details', 'doc-section');
      row.append(el('summary', '', '图 ' + (index + 1) + ' · ' + (fig.caption || fig.name || '自定义图')));
      if (!fig.assetKind) row.append(el('p', 'note', '旧图暂按程序数据图处理，请补标图像类型。'));
      const kind = select(row, '图像类型', [['data_plot', '程序数据图'], ['raw_observation', '原始观测图'], ['conceptual_diagram', '概念示意图']], fig.assetKind || 'data_plot');
      const ai = checkbox(row, '使用过生成式 AI', fig.aiAssisted);
      const tool = textField(row, '图像使用的 AI 工具', fig.aiTool);
      row.append(action('保存图像标注', 'link', 'figure-meta-update', () => ({ index, assetKind: kind.value, aiAssisted: ai.checked, aiTool: tool.value })));
      card.append(row);
    }
    if (info.statements?.zh) {
      const preview = el('details', 'doc-revise');
      preview.append(el('summary', '', '预览中英声明'), el('p', 'document-text', info.statements.zh), el('p', 'document-text', info.statements.en));
      card.append(preview);
    }
    if (doc.status === 'done' && p.bundle) card.append(action('按当前台账重建稿件', 'secondary', 'retry-pdf'));
    return card;
  }

  let docBusy = false;
  // A floor goal carries the project hand-off below its first line; the page shows the question, not that block.
  // A sentence as the person reads it: {{F}} spelled out as the paper prints it, [[S]] as [S]; a fact the evidence lacks stays visible.
  // (11th CartPole run) a chapter written for value-only markers prints each {{F}} as its value (paper.js factValue).
  function spellFacts(text, ev, style) {
    const value = id => ev?.values?.[id] ?? (/为\s*([^为]+)$/.exec(String(ev?.prose?.[id] ?? ev?.facts?.[id] ?? '').replace(/（实测记录[^）]*）\s*$/, '')) || [])[1]?.trim();
    return String(text || '').replace(/\{\{(F\d+)\}\}/g, (m, id) => (style === 'value' && value(id)) || (ev?.prose?.[id] ?? ev?.facts?.[id] ?? m)).replace(/\[\[(S\d+)\]\]/g, '[$1]');
  }
  function docTitle(d) {
    if (d.paper?.title) return d.paper.title;
    const line = String(d.goal || '').split(/\r?\n/).map(l => l.trim()).find(Boolean) || '';
    const quoted = d.paper ? line.match(/「([^」]{2,120})」/) : null;
    return quoted ? quoted[1] : line;
  }
  // A chapter the person already signed off keeps its REVIEW verdict (the sign-off covers exactly those sentences), so it is no
  // longer waiting for them; before this every finished chapter still read 等你核对.
  function docNeedsReview(c) {
    const decision = c.proof?.decision;
    if (!decision || decision === 'ALLOW') return false;
    if (decision !== 'REVIEW' || !c.signoff) return true;
    return !c.proof.results.filter(r => r.decision === 'REVIEW').every(r => (c.signoff.clauses || []).includes(r.text));
  }
  let docSupply = {};   // what is being written in the 补充资料 box of the open report: it stays when the page is drawn again
  async function renderDocument(action = 'view', input) {
    const id = documentOpen;
    if (!id) return;
    const isAct = action !== 'view';
    if (isAct && docBusy) return;
    if (isAct) docBusy = true;
    try {
      const d = await api.floorDocument(id, action, input);
      if (documentOpen !== id) return;
      const box = $('document-page');
      const shell = el('div', 'doc-shell');
      const head = el('div', 'outline-head');
      head.append(
        button('← 返回项目', 'link', () => { documentOpen = null; current = null; renderMain(); refresh(); }),
        el('span', 'note', d.paper ? '写作层 · 论文写作' : d.template === 'survey' ? '调研层 · 调研报告' : '写作层 · 楼层报告'),
      );
      const memberReport = d.deep?.by === 'gemini-member' && d.deep.status === 'waiting';
      const memberState = memberReport && (d.deep.memberState || 'blocked');
      const statusText = memberReport ? ({
        running: d.deep.reason || 'Gemini 会员研究助手正在处理这份课题。报告送回后会自动继续。',
        connect: '首次使用需要连接常用浏览器。连接后，这份课题会自动继续。',
        blocked: d.deep.reason || '还没收到这份会员报告，可以先核对上次的进度。',
      }[memberState])
        : d.status === 'setup' ? '确认目录后开始分章写作'
        : d.status === 'queued' ? '等下层交付后自动开工'
        : d.status === 'done' ? '已完成独立复核'
        : d.waitingForTicket ? ((d.waitingTickets || []).some(t => t.needsUser) ? '在等资料，下面有一张单子要你定' : '在等要用的资料或实验，拿到就自动接着做，不用你动手')
        : d.error || (d.step === 'review' ? '另一家 AI 正在复核' : '正在整理资料');
      const hero = el('section', 'card doc-hero');
      const trouble = !memberReport && d.error && !['setup', 'queued', 'done'].includes(d.status)
        ? troubleCard(d.error, { request: id, retry: () => renderDocument('start') }) : null;
      hero.append(el('h2', '', docTitle(d)), trouble || el('p', d.error ? 'error' : 'muted', statusText));
      if (d.paper && Array.isArray(d.paper.sections) && d.paper.sections.length) {
        const total = d.paper.sections.length;
        const doneCount = d.paper.sections.filter(c => c.reviewer).length;
        const needCount = d.paper.sections.filter(docNeedsReview).length;
        const prog = el('div', 'doc-progress');
        const meta = el('div', 'doc-progress-meta');
        meta.append(
          el('span', '', '已复核 ' + doneCount + ' / ' + total + ' 章' + (needCount ? ' · ' + needCount + ' 章等你核对' : '')),
          el('span', '', Math.round((doneCount / total) * 100) + '%'),
        );
        const bar = el('div', 'doc-progress-bar');
        const fill = el('div', 'doc-progress-fill');
        fill.style.width = Math.round((doneCount / total) * 100) + '%';
        bar.append(fill);
        prog.append(meta, bar);
        hero.append(prog);
      }
      shell.append(head, hero);
      if (d.template === 'survey' && api.surveyFramingOptions && window.ResearchDesign) {
        shell.append(await window.ResearchDesign.survey(d,api,()=>renderDocument('view')));
        if (documentOpen !== id) return;
      }

      if (Array.isArray(d.waitingTickets) && d.waitingTickets.length) {
        const tCard = el('section', 'card doc-tickets');
        tCard.append(el('div', 'tag', '跨层待办 · 等这一步所需资料'));
        const curCity = projectsCache.find(p => p.folder === state.project?.folder)?.cityId;
        for (const t of d.waitingTickets) {
          const row = el('div', 'doc-ticket-row');
          row.append(el('p', 'text', (t.toName ? '交给「' + t.toName + '」：' : '') + t.text));
          if (t.decision) row.append(el('p', 'note', t.decision));
          if (t.needsUser) {
            const item = { kind: 'ticket', project: curCity, floor: t.to, ticket: t.id, needsDetail: Boolean(t.needsDetail), needsMaterial: Boolean(t.needsMaterial) };
            row.append(window.DecisionRow.decisionRow(item, async (it, value) => {
              await decideOnBoard(it, value);
              await renderDocument('view');
            }));
          }
          tCard.append(row);
        }
        shell.append(tCard);
      }

      const docAct = (label, cls, actName, getInput) => {
        const b = button(label, cls, async () => {
          if (docBusy) return;
          b.disabled = true;
          try { await renderDocument(actName, typeof getInput === 'function' ? getInput() : getInput); }
          catch (error) { showToast(error.message || String(error)); }
          finally { b.disabled = false; }
        });
        return b;
      };

      if (memberReport) {
        const card = el('section', 'card');
        if (memberState === 'connect') {
          card.append(docMemberPanel, docAct('这次仅检索论文', 'link', 'member-skip'));
          renderMemberPanel(docMemberPanel);
        } else if (memberState === 'blocked') {
          const actions = el('div', 'doc-actions');
          actions.append(docAct('核对上次进度并继续', 'primary', 'member-retry'), docAct('跳过会员报告，继续查论文', 'link', 'member-skip'));
          const manual = el('details', 'doc-revise');
          manual.append(el('summary', '', '已有这份报告？'),
            el('p', 'note', '在 Gemini 中复制这份课题的完整报告和引用链接，再从剪贴板导入。'),
            docAct('从剪贴板导入这份报告', 'secondary', 'member-import'));
          card.append(actions, manual);
        }
        const question = el('details', 'doc-revise');
        question.append(el('summary', '', '查看交给 Gemini 的课题'), el('p', 'document-text', d.deep.question));
        card.append(question);
        shell.append(card);
      }

      if (d.status === 'setup') {
        const setup = el('section', 'card doc-setup');
        const chLabel = el('label', 'fl-field');
        chLabel.append(el('span', '', '论文章节（每行一章，可按需要删改）'));
        const chapters = el('textarea');
        chapters.rows = Math.max(5, d.paper.chapters.length);
        chapters.value = d.paper.chapters.join('\n');
        chapters.setAttribute('aria-label', '论文章节，每行一章');
        chLabel.append(chapters);
        const fmtLabel = el('label', 'fl-field');
        fmtLabel.append(el('span', '', '排版模板'));
        const format = el('select');
        format.setAttribute('aria-label', '论文模板');
        for (const [value, label] of Object.entries(window.FloorsView.paperFormats)) format.add(new Option(label, value));
        format.value = d.paper.format;
        fmtLabel.append(format);
        const bar = el('div', 'doc-actions');
        const identity = { anonymous: Boolean(d.paper.anonymous), authorNames: d.paper.authorNames, institutions: d.paper.institutions };
        const manLabel = el('label', 'fl-check');
        const manCheck = el('input'); manCheck.type = 'checkbox'; manCheck.checked = Boolean(d.paper.includeManifest);
        manLabel.append(manCheck, el('span', '', '导出时附带 SHA-256 证据复现清单（evidence-manifest.json）'));
        bar.append(docAct('按这个目录写作', 'primary', 'configure', () => ({ chapters: chapters.value.split(/\n/), format: format.value, includeManifest: manCheck.checked, ...identity })));
        setup.append(chLabel, fmtLabel, window.FloorsView.identityOptions(identity), manLabel, bar);
        shell.append(setup);
      }

      if (d.template === 'survey') {
        const actions = el('div', 'doc-actions');
        actions.append(button('导入 Zotero 书目 (.bib)', 'secondary', async () => {
          try {
            const result = await api.importFloorMaterial({ bibtex: true });
            if (!result.canceled) showToast('已保存到资料室，识别 ' + result.count + ' 条文献。下次检索时读取。');
          } catch (error) { showToast(plainError(error)); }
        }));
        if (d.field?.snapshotFile) actions.append(docAct('导出检索书目 (.bib)', 'secondary', 'export-bibtex'));
        shell.append(actions);
      }
      if (d.exportedDocx) showToast('已导出 Word 文稿 ' + d.exportedDocx);
      if (d.exportedOverleaf) showToast('已生成 Overleaf 兼容包 ' + d.exportedOverleaf);
      if (d.exportedBibtex) showToast('已导出 Zotero 书目 ' + d.exportedBibtex);
      if (d.exportedZip) showToast('已打包投稿文件 ' + d.exportedZip);
      if (d.exportedReproZip) showToast('已导出可复现归档包 ' + d.exportedReproZip);
      if (d.paper) {
        if (d.reportingOptions) shell.append(window.PaperReporting.reporting(d,docAct));
        if (d.submissionOptions) shell.append(window.PaperSubmission.panel(d, docAct));
        if (d.disclosureOptions) shell.append(disclosureCard(d, docAct));
        if (d.paper.preflight?.checklist?.length) {
          const pf = d.paper.preflight;
          const pfCard = el('section', 'card doc-preflight');
          pfCard.append(el('div', 'tag', '投稿前体检' + (pf.ok ? ' · 都过了' : ' · 有 ' + pf.checklist.filter(x => !x.ok).length + ' 项要看')));
          pfCard.append(el('p', 'note', (pf.bodyPages ? 'PDF 正文 ' + pf.bodyPages + ' 页' : '估计正文约 ' + pf.estimatedPages + ' 页') + (pf.pageLimit ? '（这个会议一般限 ' + pf.pageLimit + ' 页）' : '')));
          const cut = d.paper.trimmed, sources = d.paper.cites?.added || [];
          if (cut?.format === d.paper.format && cut.to && cut.to < cut.from) pfCard.append(el('p', 'note', '超页自动精简 · 从 ' + cut.from + ' 页减到 ' + cut.to + ' 页，改了「' + cut.sections.join('」「') + '」。'));
          if (sources.length) pfCard.append(el('p', 'note', '自动补上出处 · ' + sources.map(x => x.name).join('、') + '。'));
          for (const it of pf.checklist) pfCard.append(el('p', 'note', (it.ok ? '✓ ' : '✗ ') + it.item));
          for (const w of pf.warnings || []) pfCard.append(el('p', 'note', '提醒：' + w));
          shell.append(pfCard);
        }
        if (d.paper.numericAudit && d.paper.numericAudit.ok === false && d.paper.numericAudit.issues?.length) {
          const warnCard = el('section', 'card doc-audit-warn');
          warnCard.append(el('div', 'tag', '数值一致性核查提醒（' + d.paper.numericAudit.issues.length + ' 处）'));
          for (const it of d.paper.numericAudit.issues.slice(0, 6)) warnCard.append(el('p', 'note', '⚠ ' + it.message));
          shell.append(warnCard);
        }
        const secWrap = el('div', 'doc-sections');
        for (const [idx, c] of d.paper.sections.entries()) {
          const needsReview = docNeedsReview(c);
          const row = el('details', 'doc-section' + (needsReview ? ' needs-review' : ''));
          row.dataset.id = 'part-' + idx;   // the same chapter when the page is drawn anew, reviewed or not
          const sum = el('summary');
          const badgeText = needsReview ? '等你核对' : c.reviewer ? '已复核' : c.body ? '待独立复核' : '待写作';
          const badgeCls = needsReview ? 'doc-badge warn' : c.reviewer ? 'doc-badge ok' : 'doc-badge';
          sum.append(el('span', 'doc-section-title', c.title), el('span', badgeCls, badgeText));
          row.append(sum);
          const body = el('div', 'doc-section-body');
          if (c.existing && !c.body) body.append(el('p', 'note', '接手前已有初稿 · ' + c.existing.path));
          if (c.body) body.append(el('p', 'document-text', spellFacts(c.body, d.paper.evidence, c.factStyle)));
          const sample = window.ArtifactsPane.sampleBox(d, idx, docAct);   // 封存前抽检
          if (sample) { row.open = true; body.append(sample); }
          if (needsReview) {
            row.open = true;
            const proof = el('div', 'doc-proof');
            for (const issue of c.proof.results.filter(r => r.decision !== 'ALLOW')) {
              proof.append(el('p', 'doc-proof-issue',
                (issue.relation === 'contradicted' ? '实测有反例' : issue.decision === 'BLOCK' ? '格式或审核未通过' : '材料还不够') + ' · ' + issue.reason + ' ' + spellFacts(issue.text, d.paper.evidence)));
            }
            const tLabel = el('label', 'fl-field');
            const title = el('input'); title.value = d.paper.title || ''; title.placeholder = docTitle(d); title.setAttribute('aria-label', '论文标题');
            tLabel.append(el('span', '', '论文标题'), title);
            const eLabel = el('label', 'fl-field');
            const edit = el('textarea'); edit.rows = 6; edit.value = c.body; edit.setAttribute('aria-label', '核对后的正文');
            eLabel.append(el('span', '', '核对后的正文'), edit);
            proof.append(tLabel, eLabel);
            const captions = el('textarea'); captions.rows = 2; captions.value = (c.captions || []).join('\n'); captions.setAttribute('aria-label', '本章图注，每行一条');
            if (c.captions?.length) {
              const capLabel = el('label', 'fl-field');
              capLabel.append(el('span', '', '图注（每行一条）'), captions);
              proof.append(capLabel);
            }
            // Only the chapter the writing stopped at can be signed off: the main process checks that one chapter, so a button on any
            // other chapter could only fail (a real run, 2026-12-11, showed six such buttons and five of them did nothing).
            const signable = c.proof.decision === 'REVIEW' && d.status === 'waiting' && idx === d.paper.index;
            if (signable) {
              proof.append(el('p', 'note', '这些句子软件没法自己核实。你看过觉得没问题，可以直接放行；也可以改好再核对。'));
            } else if (c.proof.decision === 'REVIEW') {
              proof.append(el('p', 'note', d.status === 'waiting' ? '前面的章节核对完，写到这一章时再来确认这几句。' : '写作暂停在这一章时，再来确认这几句。'));
            }
            const pActs = el('div', 'doc-actions');
            if (signable) pActs.append(docAct('这几句我看过，没问题', 'primary', 'confirm-evidence', () => (typeof c.proof.identity === 'string' ? { identity: c.proof.identity } : {})));
            pActs.append(docAct('用修订稿重新核对', 'secondary', 'correct-evidence', () => ({ body: edit.value, title: title.value, captions: captions.value.split('\n').filter(Boolean) })));
            proof.append(pActs);
            body.append(proof);
          }
          if (c.reviewer) body.append(el('small', 'note', nameOf(c.author) + ' 起草 · ' + nameOf(c.reviewer) + ' 复核' + (c.relayed ? '（中途自动换过人）' : '')));
          if (c.sourceChecks?.length) {
            const checks = el('div', 'doc-checks');
            for (const check of c.sourceChecks) checks.append(el('p', 'note', check.id + ' · ' + check.evidence));
            body.append(checks);
          }
          if (!needsReview && c.body && d.status !== 'running') {
            const rev = el('details', 'doc-revise');
            rev.append(el('summary', '', '提意见重写这一章'));
            const revBox = el('div', 'doc-revise-body');
            const note = el('textarea');
            note.rows = 2;
            note.maxLength = 8000;
            note.placeholder = '例如：把这一章精简三分之一，补上控制频率和实验环境说明';
            note.setAttribute('aria-label', '修改「' + c.title + '」的意见');
            const revActs = el('div', 'doc-actions');
            revActs.append(docAct('只重写并复核这一章', 'secondary', 'revise-section', () => ({ index: idx, note: note.value })));
            revBox.append(note, revActs);
            rev.append(revBox);
            body.append(rev);
          }
          row.append(body);
          secWrap.append(row);
        }
        shell.append(secWrap);
        const left = d.paper.mockLeft;
        if (left && d.status === 'done') {
          const lCard = el('section', 'card doc-left');
          lCard.append(el('div', 'tag', '等你决定'), el('p', '', '专家团又审了 ' + (left.round - 1) + ' 次，还有 ' + left.comments.length + ' 条严重意见没改好：'));
          const lList = el('ol', 'doc-left-list');
          for (const c of left.comments) lList.append(el('li', '', (c.section ? '「' + c.section + '」' : '') + c.comment));
          const lActs = el('div', 'doc-actions');
          lActs.append(docAct('按这些意见再改一轮（推荐）', 'primary', 'paper-left', { revise: true }), docAct('就这样，不改了', 'secondary', 'paper-left', { revise: false }));
          lCard.append(lList, lActs);
          shell.append(lCard);
        }
        const bundle = d.paper.bundle;
        if (bundle) {
          const bCard = el('section', 'card doc-bundle');
          bCard.append(el('div', 'tag', '论文成品'));
          if (['paper-local', 'later'].includes(d.syncDecision)) bCard.append(el('p', 'note', '论文已保存在这台电脑，需要时可以同步到自己的笔记库。'));
          // results that came back after delivery and were written in on their own (paper-followup.js)
          // a mock review's own entry (floor-actions.js) names no chapter: only the replies written into one are listed here
          const followed = (d.paper.followLog || []).filter(x => x.section).slice(-3).map(x => x.kind === 'ablation'
            ? '消融结果已自动写入「' + x.section + '」' : '审稿意见 ' + x.item + ' 的回单已自动写入「' + x.section + '」');
          if (followed.length) bCard.append(el('p', 'note', followed.join('；') + (d.status === 'done' ? '。' : '，正在重写并复核。')));
          if (d.syncDecision === 'experts-local') bCard.append(el('p', 'note', '论文已同步。专家经验库重新连接后，可在公寓里同步卡片。'));
          const bActs = el('div', 'doc-actions');
          // While a chapter is being rewritten the exports check the new text, which is not finished: they could only fail. The
          // delivered version stays readable (a real run, 2026-12-11, had three export buttons fail with nothing on screen).
          const revising = d.status !== 'done';
          if (bundle.pdf) bActs.append(docAct(revising ? '预览上一版 PDF' : '预览 PDF', 'primary', 'pdf'));
          bActs.append(docAct(revising ? '打开上一版论文文件' : '打开论文文件', 'secondary', 'files'));
          if (!revising) {
            bActs.append(docAct('导出 Word (.docx)', 'secondary', 'export-docx'));
            if (bundle.files?.includes('main.tex')) bActs.append(docAct('导出 Overleaf 兼容包', 'secondary', 'export-overleaf'));
            if (bundle.files?.includes('main.bbl')) bActs.append(docAct('导出引用书目 (.bib)', 'secondary', 'export-bibtex'));
            bActs.append(docAct('导出投稿 ZIP', 'secondary', 'export-zip'));
            bActs.append(docAct(d.paper.anonymous ? '导出匿名可复现包' : '导出可复现归档包', 'secondary', 'export-repro-zip'));
            if (bundle.reason) bActs.append(docAct('重新生成 PDF', 'link', 'retry-pdf'));
          }
          bCard.append(bActs);
          if (revising) bCard.append(el('p', 'note', '论文正在修订。改完的章节都复核通过后，才能导出压缩包、可复现包和重新生成 PDF。'));
          if (d.status === 'done') {
            const fmtRow = el('div', 'doc-reformat');
            const fmtSel = el('select');
            fmtSel.setAttribute('aria-label', '切换论文排版模板');
            for (const [value, label] of Object.entries(window.FloorsView.paperFormats)) fmtSel.add(new Option(label, value));
            fmtSel.value = d.paper.format || 'article';
            const identity = { anonymous: Boolean(d.paper.anonymous), authorNames: d.paper.authorNames, institutions: d.paper.institutions };
            const manToggle = el('label', 'fl-check');
            const manBox = el('input'); manBox.type = 'checkbox'; manBox.checked = Boolean(d.paper.includeManifest);
            manToggle.append(manBox, el('span', '', '附 SHA-256 证据清单'));
            fmtRow.append(el('span', 'note', '免重跑切换模板：'), fmtSel, window.FloorsView.identityOptions(identity), manToggle, docAct('切换模板重编', 'link', 'reformat', () => ({ format: fmtSel.value, includeManifest: manBox.checked, ...identity })));
            bCard.append(fmtRow);

          }
          if (bundle.reason) bCard.append(el('p', 'note', bundle.reason));
          // what the PDF check put right by itself, and what is left for the person (paper-layout.js)
          const checked = d.paper.layoutCheck, figure = d.paper.methodFigure;
          if (checked?.revision === bundle.revision && checked.pdf) {
            const line = [checked.pages ? nameOf(checked.by) + ' 看过全部 ' + checked.pages + ' 页' : checked.why || '', checked.fixed.length ? '自动修好：' + checked.fixed.join('、') : ''].filter(Boolean).join('。');
            if (line) bCard.append(el('p', 'note', '排版检查 · ' + line + '。'));
          }
          if (checked?.revision === bundle.revision && checked.left.length) {
            const list = el('ul', 'rs-advice');
            for (const x of checked.left) list.append(el('li', '', x));
            bCard.append(el('p', 'note', '排版上还有这些没能自动修好：'), list);
          }
          if (figure?.status === 'done') bCard.append(el('p', 'note', '方法流程图 · ' + nameOf(figure.by) + ' 画，' + nameOf(figure.checker) + ' 对着代码核对过，在「' + figure.chapter + '」一章。'));
          else if (figure?.note) bCard.append(el('p', 'note', '这篇没有放方法流程图：' + figure.note));
          shell.append(bCard);
        }
      }

      if (d.handoff && !d.paper) {
        const bodyCard = el('section', 'card');
        bodyCard.append(el('div', 'document-text', d.handoff));
        if (d.reviewer) bodyCard.append(el('p', 'note', nameOf(d.author) + ' 起草 · ' + nameOf(d.reviewer) + ' 复核 · ' + d.feedback));
        shell.append(bodyCard);
      } else if (d.reviewer) {
        shell.append(el('p', 'note', nameOf(d.author) + ' 起草 · ' + nameOf(d.reviewer) + ' 复核 · ' + d.feedback));
      }
      const relays = (d.relays || []).filter(r => !d.runStartedAt || r.at >= d.runStartedAt);   // older runs' hand-overs are history
      if (relays.length) {
        const lastRelay = relays.at(-1);
        const who = id => nameOf(id) || '另一家 AI';
        shell.append(el('p', 'note', '自动换人 · ' + lastRelay.step + '：' + who(lastRelay.from) + ' 这次用不了' +
          (lastRelay.reason ? '（' + lastRelay.reason + '）' : '') + '，已改由 ' + who(lastRelay.to) + ' 接着做（共换了 ' + relays.length + ' 次）'));
        if (lastRelay.detail) shell.append(el('p', 'note relay-detail', who(lastRelay.from) + ' 自己报的错：' + lastRelay.detail));
      }
      if (d.advice?.length) {
        const adv = el('section', 'card');
        for (const advice of d.advice) adv.append(el('p', 'note', '交付建议 · ' + advice));
        shell.append(adv);
      }
      if (d.userNotes?.length) {
        const supplied = el('details', 'rs-cmds');
        supplied.append(el('summary', '', '已补充的资料与说明（' + d.userNotes.length + ' 条）'));
        for (const entry of [...d.userNotes].reverse()) {
          const text = [entry.note, entry.files?.length ? '资料：' + entry.files.join('、') : ''].filter(Boolean).join(' · ');
          if (text) supplied.append(el('p', 'note', text));
        }
        shell.append(supplied);
      }
      const canSupplyDoc = !memberReport && ((d.error && !['setup', 'queued', 'done'].includes(d.status))
        || (!d.paper && ['waiting', 'idle', 'done'].includes(d.status) && !d.waitingForTicket));
      if (canSupplyDoc) {
        const draft = docSupply.id === id ? docSupply.draft : (docSupply = { id, draft: { note: '', files: [] } }).draft;
        const wrap = d.error ? el('section', 'card') : el('details', 'doc-revise');
        if (d.error) wrap.append(el('div', 'tag', '补充资料后重跑'));
        else { wrap.append(el('summary', '', '补充资料或提意见重做这一版')); wrap.open = !window.MaterialSupply.empty(draft); }
        const submit = docAct(d.status === 'done' ? '带着新资料重做' : '带着补充继续这一步', 'secondary', 'supply', () => { docSupply = {}; return { note: draft.note, files: [...draft.files] }; });
        wrap.append(window.MaterialSupply.box({ api, el, button, draft, placeholder: '输入需要参考的出处链接、补充背景或修改要求……', label: '给当前文档补充资料或要求',
          busy: () => docBusy, submit, onNote: showToast, onError: e => showToast(plainError(e)) }));
        shell.append(wrap);
      }
      const foot = el('div', 'doc-actions');
      if (['waiting', 'idle'].includes(d.status) && !d.waitingForTicket && !memberReport) foot.append(docAct('继续这一步', 'primary', 'start'));
      if (d.status === 'done') foot.append(docAct(d.vault ? '同步到 Obsidian' : '存到我的 Obsidian', 'link', 'sync'));
      if (foot.childElementCount) shell.append(foot);

      box.replaceChildren(shell);
      if (memberState === 'connect') refreshMemberConnection();
    } catch (e) {
      showToast(plainError(e));
      // A toast is gone in under three seconds. A refused action (an export while a chapter is being rewritten, a sign-off that
      // came too late) also stays written at the top of the page until the next action.
      const shell = isAct && documentOpen === id ? $('document-page')?.querySelector('.doc-shell') : null;
      if (shell) {
        let note = shell.querySelector('.doc-act-error');
        if (!note) { note = el('p', 'error doc-act-error'); note.setAttribute('role', 'alert'); shell.prepend(note); }
        note.textContent = plainError(e);
      }
    }
    finally { if (isAct) docBusy = false; }
  }
  // the directions of one research floor, for the switch on its page: what is being worked on as the board has it, and the finished ones
  function researchPeers(request) {
    const f = floorOf.get(request), rooms = (f?.rooms || []).filter(r => requestsById.has(r.id)), lines = new Map((f?.lines || []).map(l => [l.request, l]));
    return rooms.map(r => ({ request: r.id, title: r.direction || lines.get(r.id)?.title || String(r.text || '').split(/[\n。！？；]/)[0].slice(0, 24) || '这个方向',
      state: r.done ? 'done' : lines.get(r.id)?.state || (r.need ? 'wait' : r.running ? 'doing' : r.paused ? 'paused' : 'todo'), words: lines.get(r.id)?.words || r.words || '', ...(r.score ? { score: r.score } : {}) }));
  }
  async function openResearch(item, floor) {
    ++outlineWorkView.openOutlineSeq;
    current = item;
    researchOpen = true;
    if (!researchView && window.ResearchView) {
      researchView = window.ResearchView.mount($('research-page'), { api, nameOf, trouble: troubleCard, peersOf: researchPeers, onPeer: request => { const it = requestsById.get(request); if (it) openOutline(it); }, onBack: async () => {
        current = null; researchOpen = false; researchView.close(); renderMain(); await refresh();
      } });
    }
    renderMain();
    await researchView.open({ ...item, floorName: floor.name });
  }

  // after: a page change still on its way; what is read meanwhile is drawn once it has settled (pageTurn)
  // Two readings can overlap (the one at start-up, then a sentence just sent), and the earlier may answer last with a list that lacks
  // the request just made: once a later reading is drawn, an earlier one draws nothing.
  let readings = 0, readingDrawn = 0;
  async function refresh({ after = null } = {}) {
    const reading = ++readings;
    const next = await api.state();
    let items = null;
    if (next.project) {
      try { items = await api.listRequests(); } catch (error) { ui.error.textContent = plainError(error); }
    }
    if (after) { await after; if (next.project?.folder !== state.project?.folder) return; }   // gone on to another project meanwhile
    if (reading < readingDrawn) return;
    readingDrawn = reading;
    state = next;
    atHome = !state.project;
    let hubTaken = false;
    renderMain();
    refreshRings();
    if (state.project && items) {
      try {
        requestsById = new Map(items.map(i => [i.id, i]));
        stageItems = items;
        renderHeader();
        hubTaken = await loadFloors({ hub: true });
        if (reading !== readingDrawn) return;
        lastItems = items; itemsFolder = state.project?.folder || null;
        items = floorItems(items);
        renderMessages(items);
        // how work goes, said once: only while the project has its first request (2026-12-01: the line sat there forever)
        ui.note.textContent = !lastItems.some(i => i.outline?.approved || i.work) ? (await api.status()).plain : '';   // gone once a plan is approved
        show(ui.note, Boolean(ui.note.textContent));
        ui.note.title = ui.note.textContent;
      } catch (error) {
        ui.error.textContent = plainError(error);
      }
    }
    renderHeader();
    // the open project first: the backend answers one question at a time, and the list asks about every project
    if (hubTaken) loadRepoStrip(); else loadProjectHub();
    loadProjects();
  }

  const helpersDrawer = window.HelpersDrawer.mount({
    chosen, get editing() { return editing; }, set editing(value) { editing = value; }, show, ui,
    get state() { return state; }, set state(value) { state = value; }, providerEdits, el,
    get loadingProviderChoices() { return loadingProviderChoices; },
    set loadingProviderChoices(value) { loadingProviderChoices = value; }, api, get detected() { return detected; },
    set detected(value) { detected = value; }, $, showToast, plainError, nameOf, renderAttention, loadProjects,
    get projectsCache() { return projectsCache; }, teamChanged, get documentOpen() { return documentOpen; },
    renderDocument, get current() { return current; }, get loadOutline() { return loadOutline; },
    get outlineState() { return outlineState; }, get runPlanner() { return runPlanner; },
    get floorsData() { return floorsData; }, renderHeader, get atHome() { return atHome; },
    get floorsView() { return floorsView; }, renderFloors, renderNudge, get roleDraft() { return roleDraft; },
    set roleDraft(value) { roleDraft = value; }, get link() { return link; },
    get publicRoles() { return publicRoles; }, set publicRoles(value) { publicRoles = value; },
    get clone() { return clone; }, roleShares, remembered, pickedFloor,
    get selectedFloor() { return selectedFloor; }, remember, openFloorBoard,
    get requestsById() { return requestsById; }, get AI_COLOURS() { return AI_COLOURS; },
    get mascotPicture() { return mascotPicture; }, get workState() { return workState; },
    set workState(value) { workState = value; }, get pickModule() { return pickModule; },
    get clock() { return clock; }, talkDraft, get renderOutline() { return renderOutline; },
    get STEP_WORDS() { return STEP_WORDS; }, get openGithub() { return openGithub; },
    get agentList() { return agentList; }, afterMotion, openSettings, get room() { return room; }, goTo,
    get roomLoading() { return roomLoading; }, closeOver, openRanking, openPart, get term() { return term; },
    set term(value) { term = value; }, get fit() { return fit; }, set fit(value) { fit = value; },
    get terminalFor() { return terminalFor; }, set terminalFor(value) { terminalFor = value; },
    get terminalId() { return terminalId; }, set terminalId(value) { terminalId = value; },
    get githubLoginWatch() { return githubLoginWatch; }, githubLoggedIn, mendAfter
  });
  const { renderHabits, button, openHelpers, openTeam, jumpToModule, openCosts,
    docMemberPanel, renderMemberPanel, refreshMemberConnection, refreshRings, loadHelpers, readRiver, loadRiver,
    directPanel, directKey, closeTerminal, papersDo, renderCost, renderRoles, effortOf,
    modelLabel, extraOf, roleTask, whoLabel, roleAi, aiWords, STEP_NAMES, writerLabel, scoreKind, renderWorkTeam,
    strengthsOf, autoCritics, messageList, shareInto, shareStatus, openTerminal, riverChanged, shortAi, partList,
    liveQuota, LIVE_QUOTA, renderRings, startUpdates } = helpersDrawer;
  // ---- 设置：一间控制室 (control-room.js): AI 助手, 派活和花钱, 授权, 手机, notes and the rest on one page over the main area -------
  let roomLoading = null;   // what the page is reading as it opens; what comes on top of that waits for it
  const room = window.ControlRoom.mount({
    root: ui.settings, opener: ui.settingsButton, over: document.querySelector('.shell > main'),
    onOpen() {
      closePages();
      renderViewMode();
      roomLoading = Promise.all([loadSettings(), loadHelpers(), loadPermits()]).finally(() => { roomLoading = null; });
      helpersDrawer.river = null;
      const reading = readRiver();
      room.whenSeen('cost-step', () => loadRiver(reading));   // read right away, poured in when it comes into view
      room.whenSeen('servers-step', servers.load);
      room.whenSeen('mcp-step', mcp.load);
      room.whenSeen('phone', loadPhone);   // a code to scan is good for 5 minutes: it is made when it comes into view
    },
    async onClose() {
      renderViewMode();
      mcp.clear();
      directPanel.open = false;
      directKey.value = '';
      helpersDrawer.helpersOpenSeq++;
      stopPhone();
      await Promise.all([closeTerminal(), afterMotion(ui.settings, 220)]);
      state = await api.state();
      renderHeader();
      refreshRings();
      await mendAfter('model', 'budget');
    },
  });
  async function loadSettings() {
    if ($('papers-settings').open) papersDo('view');
    try { state = await api.state(); } catch {}
    renderCost();
    renderRoles();
  }
  async function openSettings() {
    room.open();
    if (roomLoading) await roomLoading;
  }
  const openPermits = () => room.open('permits'), openPhone = () => room.open('phone');
  async function openPart(id) { await openSettings(); room.go(id); }
  ui.settingsButton.addEventListener('click', () => { closeOver(); if (room.isOpen) room.close(); else openSettings(); });
  ui.settingsClose.addEventListener('click', () => room.close());

  // ---- 设置 → 点头、手机 (permits-drawer.js, phone-drawer.js) ---------------------------------------------------------------
  const { loadPermits } = window.createPermitsDrawer({
    ui, api, el, button, plainError,
    dayTime: ms => dayTime(ms),   // dayTime is defined further down: looked up when used, not here
    getRequest: id => requestsById.get(id),
    refreshHeader: (...args) => refreshHeader(...args), showToast,
  });

  const mcp = window.createMcpSettings({ api, el, button });
  const servers = window.createServersPanel({ body: document.getElementById('servers-body'), api, el, button, plainError });

  const { loadPhone, stopPhone } = window.createPhoneDrawer({
    ui, api, plainError,
    onPhoneSync: async message => {
      if (current && message.request === current.id) await loadOutline();
      await refresh();
    },
  });
  document.getElementById('browser-button').addEventListener('click', () => { room.close(); window.superAgent.openBrowser(); });

  // ---- Global Quick Switcher (Cmd/Ctrl + K, quick-palette.js) & keyboard shortcuts --------------------------------------------
  function buildPaletteItems() {
    const items = [];
    if (current && workState) {
      for (const m of workState.modules || []) {
        items.push({
          cat: '模块', label: '模块 ' + (m.index + 1) + '：' + m.name,
          hint: m.working ? '正在做' : m.plain,
          keywords: m.name + ' ' + (m.folder || '') + ' ' + m.what,
          run: () => jumpToModule(m.index),
        });
      }
      items.push({ cat: '导航', label: '返回对话', hint: '←', keywords: 'back chat conversation', run: () => ui.outlineBack.click() });
    }
    const seenReq = new Set();
    for (const p of projectsCache) {
      items.push({
        cat: '项目', label: '项目「' + p.name + '」', hint: p.current ? '当前' : '切换',
        keywords: p.name + ' ' + p.folder,
        run: () => goTo(p.folder),
      });
      for (const it of [...(p.items || [])].reverse()) {
        if (seenReq.has(it.request)) continue;
        seenReq.add(it.request);
        items.push({
          cat: it.finished ? '已完成' : '需求', label: it.text,
          hint: p.name + (it.failed ? ' · 需处理' : it.accepting ? ' · 待验收' : it.started ? ' · ' + it.done + '/' + it.total : ''),
          keywords: it.text + ' ' + p.name,
          run: () => goTo(p.folder, it.request),
        });
      }
    }
    for (const it of requestsById.values()) {
      if (seenReq.has(it.id) || !state.project) continue;
      items.push({ cat: '需求', label: it.text, hint: state.project.name, keywords: it.text, run: () => goTask(it.id) });
    }
    if (!atHome && state.project && !current && (floorsData.floors || []).length) {
      items.push(
        { cat: '楼层', label: '打开白板', hint: '', keywords: 'board building tower floor 白板 整栋楼 楼层 蜂群', run: () => openBoard() },
        { cat: '楼层', label: '切回项目助手', hint: !selectedFloor ? '现在' : '', keywords: 'project chief assistant floor 项目助手 切回', run: () => selectFloor(null) },
        ...(floorsData.floors || []).map(f => ({
          cat: '楼层',
          label: '切到 ' + f.level + 'F ' + f.name,
          hint: selectedFloor === f.id ? '现在' : '',
          keywords: 'floor ' + f.level + 'f ' + (f.name || '') + ' ' + (f.goal || '') + ' 楼层 切到',
          run: () => selectFloor(f.id),
        })),
      );
    }
    // the pages first, by the names they have on screen; then each part of 设置. All global jumps consolidate into Cmd/Ctrl+K.
    const page = (label, keywords, run) => ({ cat: '页面', label, hint: '', keywords, run });
    const part = (label, id, keywords, run = () => openPart(id)) => ({ cat: '设置', label, hint: '', keywords: 'settings 设置 ' + keywords, run });
    const waitsCount = collectAttention().length;
    items.push(
      { cat: '通知', label: waitsCount ? '待你处理（' + waitsCount + ' 项）' : '待你处理', hint: '', keywords: 'attention notifications bell waits 待办 通知 待你处理',
        run: () => { if (!waitsCount) showToast('现在没有待你处理的事项'); else toggleIsle(new Event('palette'), $('rail-bell') || ui.attentionButton); } },
      page('作品', 'works artifacts 作品 成品 交付', () => window.WorksPage.open()),
      page('Memory', 'memory 记忆 项目记忆 偏好 习惯 避坑 规矩', () => window.MemoryPage.open()),
      page('模型排行榜', 'ranking leaderboard models 排行榜 模型 思考强度', () => openRanking()),
      page('研究实测', 'samples 模型体验 排行榜 满意率 耗时 同伴', () => openRanking('field')),
      page('服务器负载', 'server load cpu gpu workload monitor 负载 显卡 占用 工作负载 监控', () => window.ServerLoadPage.open()),
      { ...part('打开设置', null, 'preferences ⌘,', () => openSettings()), hint: '⌘,' },
      part('AI 班底', 'helpers', 'ai helpers providers AI 助手 登录 连接', () => openHelpers()),
      part('花销', 'cost-step', 'budget dispatch spending 花钱 派活 预算 额度 账单'),
      part('点头', 'permits', 'permits rules throttle 授权记录 要不要你点头 批准 权限', () => openPermits()),
      part('手机', 'phone', 'phone qr mobile 用手机连接 配对 二维码', () => openPhone()),
      part('服务器', 'servers-step', 'server ssh machine gpu 训练机 机器'),
      part('外部 MCP', 'mcp-step', 'mcpServers stdio http 工具 密钥'),
      part('笔记', 'notes-step', 'notes papers 笔记和论文 文献 钥匙 连通性'),
      part('团队', 'custom-roles-step', 'team roles 角色 岗位 专家公寓', () => openTeam()),
      part('安全与验证', 'safety-verification', 'blind review counterexample dev tools 盲审 异构 反例 开发插件 高级', async () => {
        await openSettings();
        const adv = document.querySelector('.settings-advanced');
        if (adv) adv.open = true;
        $('safety-verification')?.scrollIntoView({ block: 'center' });
      }),
      { cat: '操作', label: '新建或打开项目', hint: '', keywords: 'new open project folder github 新建 打开 项目 仓库', run: () => openProjectDialog() },
      { cat: '操作', label: leftShown() ? '收起列表栏' : '展开列表栏', hint: '⌘B', keywords: 'sidebar left projects 侧栏 项目栏', run: () => toggleLeft() },
      ...(state.project && !atHome && !current ? [{ cat: '操作', label: threeView?.on ? '切到聚焦模式' : '切到三框工作台', hint: '⌘\\', keywords: 'three pane focus workspace view 三框 聚焦 工作台 视图', run: () => threeView?.toggle() }] : []),
      { cat: '操作', label: '打开专家公寓', hint: '', keywords: 'expert office apartment 专家 公寓 规范', run: () => openExperts('all') },
      { cat: '操作', label: '浏览器小窗', hint: '', keywords: 'browser preview window 浏览器 小窗 网页', run: () => { closeOver(); window.superAgent.openBrowser(); } },
      ...HANDS.map(h => ({ cat: '托管', label: '切到「' + h.name + '」', hint: h.id === handsOf().id ? '现在' : '',
        keywords: 'autopilot handsfree auto 省心 托管 免打扰 盯着 全交给 ' + h.name, run: () => setHands(h.id) })),
    );
    return items;
  }

  const { openPalette, closePalette } = window.createQuickPalette({
    ui, el, glide, closeAttention,
    buildItems: buildPaletteItems,
    ensureProjects: done => { if (!projectsLoaded) loadProjects().then(done); },
  });

  const isTyping = target => Boolean(target && (target.matches && target.matches('input, textarea, select') || target.isContentEditable || (target.closest && target.closest('.terminal'))));
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    const inTerminal = Boolean(event.target && event.target.closest && event.target.closest('.terminal'));
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k' && !inTerminal) {
      event.preventDefault();
      if (ui.palette && !ui.palette.hidden) closePalette(); else openPalette();
      return;
    }
    // also while writing: the draft stays where it is
    if (mod && !event.altKey && !event.shiftKey && (event.key === '\\' || event.code === 'Backslash') && !inTerminal) {
      if ($('view-mode-switch').hidden) return;
      event.preventDefault();
      threeView?.toggle();
      return;
    }
    if (event.key === 'Escape') {
      if (inTerminal) return;
      if (openCrumb) { closeCrumbMenus(true); return; }
      if (ui.shotModal && !ui.shotModal.hidden) { ui.shotModal.hidden = true; return; }
      if (ui.palette && !ui.palette.hidden) { closePalette(); return; }
      if (isleAsk) { closeIsleAsk(); return; }
      if (ui.attentionPop && !ui.attentionPop.hidden) { closeAttention(); return; }
      if (!code.view.hidden) { code.close.click(); return; }
      if (room.isOpen) { room.close(); return; }
      if (narrow.matches && leftOver) { closeOver(); return; }
      if (window.WorksPage.back()) return;
      closePages();
      return;
    }
    if (isTyping(event.target)) return;
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'b') { event.preventDefault(); toggleLeft(); return; }
    if (mod && !event.altKey && !event.shiftKey && event.key === ',') {
      event.preventDefault();
      if (room.isOpen) room.close(); else openSettings();
      return;
    }
    if (event.altKey && !mod && current && workState && workState.modules.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const total = workState.modules.length;
      const next = selected === null ? 0 : (selected + (event.key === 'ArrowDown' ? 1 : -1) + total) % total;
      jumpToModule(next);
    }
  });
  if (ui.shotClose) ui.shotClose.addEventListener('click', () => { ui.shotModal.hidden = true; });
  if (ui.shotModal) ui.shotModal.addEventListener('click', event => { if (event.target === ui.shotModal) ui.shotModal.hidden = true; });
  function openShot(src, title) {
    if (!ui.shotModal || !src) return;
    ui.shotImg.src = src;
    ui.shotTitle.textContent = title || '界面截图预览';
    ui.shotModal.hidden = false;
  }

  // Clicking a background OS notification brings the user straight to that project and request.
  if (api.onNotifyOpen) {
    api.onNotifyOpen(({ folder, request }) => {
      closePalette();
      closeAttention();
      if (folder) goTo(folder, request);
      else if (request && requestsById.has(request)) openOutline(requestsById.get(request));
    });
  }

  const outlineWorkView = window.OutlineWorkView.mount({
    floorOf, get documentOpen() { return documentOpen; }, set documentOpen(value) { documentOpen = value; },
    get current() { return current; }, set current(value) { current = value; },
    get researchOpen() { return researchOpen; }, set researchOpen(value) { researchOpen = value; },
    get researchView() { return researchView; }, renderMain, renderDocument, openResearch,
    get outlineState() { return outlineState; }, set outlineState(value) { outlineState = value; },
    get editingCard() { return editingCard; }, set editingCard(value) { editingCard = value; },
    get workState() { return workState; }, set workState(value) { workState = value; },
    get selected() { return selected; }, set selected(value) { selected = value; },
    get userChose() { return userChose; }, set userChose(value) { userChose = value; },
    get boardPick() { return boardPick; }, set boardPick(value) { boardPick = value; },
    get showAllOpinions() { return showAllOpinions; }, set showAllOpinions(value) { showAllOpinions = value; },
    get workLogBuffer() { return workLogBuffer; }, set workLogBuffer(value) { workLogBuffer = value; },
    get outlineLogBuffer() { return outlineLogBuffer; }, set outlineLogBuffer(value) { outlineLogBuffer = value; },
    ui, $, show, api, get agentList() { return agentList; }, set agentList(value) { agentList = value; },
    get troubleOf() { return troubleOf; }, troubleCard, plainError, el, refresh, nameOf,
    renderOutlineRefs, get adoptedVersion() { return adoptedVersion; },
    set adoptedVersion(value) { adoptedVersion = value; }, adopted, get editingWho() { return editingWho; },
    set editingWho(value) { editingWho = value; }, get state() { return state; },
    set state(value) { state = value; }, effortOf, modelLabel, extraOf, roleTask, whoLabel, roleAi, aiWords,
    STEP_NAMES, get showTech() { return showTech; }, set showTech(value) { showTech = value; }, renderHeader,
    get workLogRaf() { return workLogRaf; }, set workLogRaf(value) { workLogRaf = value; },
    get outlineLogRaf() { return outlineLogRaf; }, set outlineLogRaf(value) { outlineLogRaf = value; }, writerLabel,
    scoreKind, reducedMotion, openShot, get requestsById() { return requestsById; }, showToast, button,
    get applyNote() { return applyNote; }, set applyNote(value) { applyNote = value; }, openProjectFolder, costBlock,
    PERMIT_LEARN_AFTER, weakBlock, renderAttention, renderDelivery, renderWorkTeam,
    get floorsData() { return floorsData; }, strengthsOf, autoCritics,
    get projectHub() { return projectHubView.projectHub; }, reviewDrafts, retryDrafts, messageList, glide, shares,
    shareInto, shareStatus, get githubLoginWatch() { return githubLoginWatch; },
    set githubLoginWatch(value) { githubLoginWatch = value; }, room, openTerminal,
    get launchView() { return launchView; }, tweakFace, projectsSoon, get atHome() { return atHome; }, boardFull,
    loadFloors, turning, teamChanged, get stageView() { return stageView; },
    get projectsCache() { return projectsCache; }, renderIsle, riverChanged, teamSoon, isleOpeners, toggleIsle,
    autopilotNotice, shortAi, remembered, remember, partList, ico, showTrouble, openHelpers, autoGrow, afterMotion
  });
  const { loadOutline, openOutline, link, openGithub, runAutopilotPlan, runPlanner, replayRequest, clone, AI_COLOURS,
    mascotPicture, pickModule, clock, renderOutline, STEP_WORDS, dayTime, refreshHeader, code, requestTitle, act,
    renderWork, startPlanning, undoX } = outlineWorkView;
  // ---- when something goes wrong: a picture of where it broke, one sentence, one button (trouble-figure.js; friendly.js says what
  // it is, the computer's own tries and what the button sets going are in trouble-actions.js) ----------------------------------------
  // ctx: {request, module, folder, provider, retry, own, field, more, always, small}. retry: the page's own way, used where the computer
  // keeps no record of it, or while own() says the person added something to send along. Messages that are not about something the
  // picture can show stay as they are, unless `always`.
  const troubleOf = (request, module = null) => (state?.troubles || []).find(t => t.request === request && (module === null || t.module === module)) || null;

  function showTrouble(box, message, ctx) {
    const card = troubleCard(message, ctx);
    box.replaceChildren(card || document.createTextNode(message));
  }

  function troubleCard(message, ctx) {
    const kept = ctx.request ? troubleOf(ctx.request, ctx.module ?? null) : null;
    const d = window.Friendly.diagnose(message, { providers: state.providers, quota: Object.fromEntries(liveQuota), provider: ctx.provider });
    if (!kept && !d.known && !ctx.always) return null;
    const t = kept || { ...d, who: d.provider, whoName: d.name, other: null, machine: null };
    const raw = el('div', 'trouble-raw-text', message);
    const at = kept?.at && window.Friendly.backWords(kept.at);
    return window.TroubleFigure.card({ t, small: ctx.small, field: ctx.field,
      heal: kept?.mending ? { words: 'AI 正在诊断和修复', only: true } : kept?.running ? { words: '正在再试', only: true } : at ? { words: at + ' 自动再试' } : null,
      onCancel: at ? () => api.troubleCancel(kept.request, kept.module) : null,
      onGo: d.kind === 'none' ? null : () => mendNow(t, ctx), more: [...(ctx.more || []), raw] });
  }

  // The button. What needs the person's hands (signing in, installing, clearing the disk) opens the right place, and the work goes on
  // by itself once that is done: mendAfter() is called where each of those ends.
  let mending = null;   // { cause, provider, go }
  async function mendNow(t, ctx = {}) {
    const folder = ctx.folder || state.project?.folder || null;   // the person may be in another project by the time it is done
    const again = here => (ctx.retry && (!t.request || ctx.own?.()) ? ctx.retry() : api.troubleFix(t.request, t.module, folder, here));
    const p = state.providers.find(x => x.id === t.who);
    const wait = () => { mending = { cause: t.cause, provider: t.who, go: () => again(true) }; return 'later'; };
    if (t.kind === 'install' || t.kind === 'login' || t.kind === 'unsure') {
      if (t.kind === 'unsure' && p && LIVE_QUOTA.has(p.id)) {   // look at the quota first: used up -> it goes on when that is back
        const q = await api.liveQuota(p.id, true).catch(() => null);
        if (q) { liveQuota.set(p.id, q); renderRings(); }
        if (window.Friendly.quotaBack(q)) { await again(true); return 'later'; }
      }
      await openHelpers();
      if (p) await openTerminal(p, t.kind === 'install' ? 'install' : 'connect');
      return wait();
    }
    if (t.kind === 'reinstall') {   // put it back in the AI 助手 page, where the progress shows
      await openHelpers();
      if (p) await startUpdates([p.id]);
      return wait();
    }
    if (t.kind === 'model') { await openHelpers(); return wait(); }
    if (t.kind === 'budget') { await openSettings(); room.go('cost-step'); return wait(); }
    if (t.kind === 'github') { await openGithub(true); return wait(); }
    if (t.kind === 'disk') { await api.troubleStorage(); return wait(); }
    const done = await again(false);
    return done?.later ? 'later' : 'done';
  }
  async function mendAfter(...causes) {
    const m = mending;
    if (!m || !causes.includes(m.cause)) return;
    mending = null;
    try {
      await m.go();
      await api.troubleSolved(m.cause, m.provider);   // whatever else stopped on the same thing
      showToast('弄好了，接着做');
    } catch (error) { showToast(plainError(error)); }
  }
  window.addEventListener('focus', () => mendAfter('disk'));   // back from the system's storage page

  if (api.onTroubles) api.onTroubles(message => {
    if (state) state.troubles = message.troubles;
    teamChanged(message);
    if (!current || current.id !== message.request) return;
    if (researchOpen) researchView?.refresh();
    else if (!documentOpen) loadOutline();
  });
  if (window.BoardDetail) window.BoardDetail.onMend = t => mendNow(t);
  if (api.onTroubleNews) api.onTroubleNews(news => showToast(news.text));

  // ---- after the work is in the project folder: open it, change it with one sentence, what it cost, what changed --------------------
  let tweakDraft = { request: null, text: '', module: null, picked: false };   // 说一句话就能改: what the user is typing, and the module
  let launchView = new Map();   // request -> the program opened from the card (launch.js view)

  // 交付时说出薄弱处: at most three lines (the ledger's `weak`); null when there is nothing to say
  function weakBlock(w) {
    if (!(w.weak || []).length) return null;
    const box = el('section', 'delivery-weak'), list = el('ul');
    for (const text of w.weak) list.append(el('li', null, text));
    box.append(el('h4', null, '还弱的、没能核实的'), list);
    return box;
  }

  function renderDelivery(w) {
    show(ui.delivery, Boolean(w.applied));
    if (!w.applied) return;
    const goal = w.goal || current.text;
    const sum = window.Friendly.delivery(w.applied_files, w.modules);
    const lastTweak = (w.tweaks || []).filter(t => t.applied).slice(-1)[0];
    const parts = [el('h3', null, lastTweak && lastTweak.applied > (Date.now() / 1000) - 3600 ? '改好了，可以用了' : '做好了，可以用了')];
    if (w.degraded_review) parts.push(el('strong', 'delivery-goal', window.Friendly.reviewNotice(w)));
    if (requestTitle(goal) !== requestTitle(current.text)) parts.push(el('div', 'delivery-goal', goal));
    parts.push(openRow(w, sum));
    const weak = weakBlock(w);
    if (weak) parts.push(weak);
    parts.push(tweakBox(w));
    const backups = w.backups || [];
    const latestBackup = backups.find(b => !b.rolledBackAt);
    if (latestBackup) {
      const rb = el('div', 'rollback-bar');
      rb.append(
        button('退回上一版', 'secondary small', () => act(async () => {
          const r = await api.rollbackWork(current.id, latestBackup.id);
          if (r && r.rolledBack) applyNote = '已退回到「' + r.label + '」之前的版本。';
        })),
        el('span', 'note', '不满意刚才的「' + latestBackup.label + '」？一键恢复原文件，不会覆盖你手动改过的文件')
      );
      parts.push(rb);
    }
    const spent = costBlock(w);
    if (spent) parts.push(spent);
    const changed = el('ul', 'delivery-list');
    for (const m of sum.modules) {
      const li = el('li');
      li.append((() => { const s = el('span', 'delivery-check'); s.append(ico('check', '✓')); return s; })(), el('span', 'delivery-name', m.name), el('span', 'delivery-what', m.what || ''),
        ...(m.files ? [el('span', 'delivery-files', m.files + ' 个文件')] : []));
      changed.append(li);
    }
    if (sum.others) changed.append(el('li', 'delivery-others', '另外还有 ' + sum.others + ' 个公共文件（比如入口页面、说明）'));
    const tries = el('ol', 'delivery-tries');
    for (const t of sum.tries) tries.append(el('li', null, t));
    const more = document.createElement('details');
    more.className = 'delivery-more';
    const tweaks = (w.tweaks || []).filter(t => t.applied);
    const history = el('ul', 'delivery-list tweak-history');
    for (const t of tweaks.slice(-5)) {
      const li = el('li');
      li.append((() => { const s = el('span', 'delivery-check'); s.append(ico('check', '✓')); return s; })(), el('span', 'delivery-name', '“' + t.text + '”'),
        el('span', 'delivery-what', w.modules[t.module] ? '「' + w.modules[t.module].name + '」' : ''), el('span', 'delivery-files', t.files.length + ' 个文件'));
      history.append(li);
    }
    const backupList = el('ul', 'backup-list');
    const earlier = backups.slice(0, 8).filter(b => b !== latestBackup);   // the newest has its button above
    for (const b of earlier) {
      const li = el('li');
      li.append(el('span', null, dayTime(b.at) + ' · ' + b.label + '（' + b.fileCount + ' 个文件）'));
      if (b.rolledBackAt) li.append(el('span', 'note', '已退回'));
      else li.append(link('退回这版之前', () => act(() => api.rollbackWork(current.id, b.id))));
      backupList.append(li);
    }
    more.append(el('summary', null, '改了什么、怎么试' + (tweaks.length ? ' · 后来改过 ' + tweaks.length + ' 次' : '') + (earlier.length ? ' · 更早的版本 ' + earlier.length + ' 个' : '')),
      el('div', 'tag', '改了什么'), changed,
      ...(tries.children.length ? [el('div', 'tag', '怎么试'), tries] : []),
      ...(tweaks.length ? [el('div', 'tag', '后来一句话改的'), history] : []),
      ...(earlier.length ? [el('div', 'tag', '更早的版本'), backupList] : []),
      el('div', 'delivery-paths', w.applied_files.join('\n')));
    parts.push(more);
    ui.delivery.replaceChildren(...parts);
  }

  // 做完能直接用: one button that opens it (a web page in the browser; a program is started and its address opened), and the file the
  // app put in the project folder to double-click next time.
  function openRow(w, sum) {
    const o = w.opener;
    const row = el('div', 'open-row');
    const request = current.id;
    const live = launchView.get(request) || (o && o.running) || null;
    if (o) {
      const label = live && live.state === 'starting' ? '正在打开……' : live && live.state === 'running' ? '再打开一次' : '打开' + (o.words || '');
      const go = button(label, 'primary big', async () => {
        go.disabled = true;
        try {
          const view = await api.launchFinished(request);
          if (view) launchView.set(request, view);
        } catch (error) { ui.outlineError.textContent = plainError(error); }
        renderWork();
      }, Boolean(live && live.state === 'starting'));
      row.append(go);
      const words = el('div', 'open-words');
      if (live && live.state === 'running' && live.url) {
        words.append(el('div', null, '已经在浏览器里打开：'), link(live.url, () => api.launchFinished(request).catch(() => {})),
          el('span', 'note', ' · '), link('停下', async () => { await api.stopLaunch(request); launchView.delete(request); renderWork(); }));
      } else if (live && live.state === 'starting') {
        words.append(el('div', null, o.kind === 'node' ? '第一次打开要先装好需要的东西，可能要几分钟，好了会自动打开浏览器。' : '正在打开，好了会自动打开浏览器。'));
      } else if (live && live.state === 'ended' && live.log && o.kind !== 'page') {
        const raw = document.createElement('details');
        raw.className = 'trouble-raw';
        raw.append(el('summary', null, '没能打开，看看它说了什么'), el('div', 'trouble-raw-text', live.log.slice(-1200)));
        words.append(raw);
      } else {
        words.append(el('div', null, o.how || ''));
      }
      if (o.launcher) words.append(el('div', 'note', '以后不开这个软件，也可以双击项目文件夹里的「' + o.launcher + '」。'));
      row.append(words);
    } else if (sum.open) {
      const file = sum.open;
      row.append(button('打开看看', 'primary big', async () => {
        try { await api.tryFinished(state.project.folder, request, file); } catch (error) { ui.outlineError.textContent = plainError(error); }
      }), el('div', 'open-words', sum.openWords));
    } else {
      row.append(button('打开项目文件夹', 'secondary', () => openProjectFolder(state.project.folder, request, 'project', ui.outlineError)),
        el('div', 'open-words', '这次做的东西没有可以直接打开的页面，新放进去的文件都在项目文件夹里。'));
    }
    return row;
  }

  // 说一句话就能改: the sentence, and who it goes to (the module found from the words; the user can pick another).
  function tweakBox(w) {
    const request = current.id;
    if (tweakDraft.request !== request) tweakDraft = { request, text: '', module: null, picked: false };
    const box = el('form', 'tweak');
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 4000;
    input.placeholder = '哪里不满意？说一句就行，比如“按钮再大一点”';
    input.value = tweakDraft.text;
    input.setAttribute('aria-label', '说一句要改的地方');
    const send = button('去改', 'primary', null, !tweakDraft.text.trim());
    send.type = 'submit';
    const who = el('div', 'tweak-who');
    const done = w.modules.filter(m => m.done);
    const draw = () => {
      who.replaceChildren();
      if (!tweakDraft.text.trim() || !done.length) return;
      if (!tweakDraft.picked) {
        const found = window.Friendly.locate(tweakDraft.text, done);
        tweakDraft.module = found ? found.index : done[0].index;
      }
      const m = w.modules[tweakDraft.module];
      const writer = m.rescuer || m.dispatch.write;
      const pick = document.createElement('select');
      pick.setAttribute('aria-label', '改哪一部分');
      for (const x of done) {
        const option = el('option', null, x.name);
        option.value = String(x.index);
        option.selected = x.index === tweakDraft.module;
        pick.append(option);
      }
      pick.addEventListener('change', () => { tweakDraft.module = Number(pick.value); tweakDraft.picked = true; draw(); });
      who.append(el('span', null, '交给 '), tweakFace(writer.provider), el('span', 'tweak-name', nameOf(writer.provider)), el('span', null, ' 改'), pick,
        el('span', 'note', '只改这一处，别的不动'));
    };
    input.addEventListener('input', () => { tweakDraft.text = input.value; send.disabled = !input.value.trim(); draw(); });
    box.addEventListener('submit', async event => {
      event.preventDefault();
      if (!tweakDraft.text.trim() || tweakDraft.module === null) return;
      send.disabled = true;
      send.textContent = '正在交给它……';
      try {
        const result = await api.tweak(request, tweakDraft.module, tweakDraft.text);
        if (result && result.started) tweakDraft = { request, text: '', module: null, picked: false };
      } catch (error) { ui.outlineError.textContent = plainError(error); }
      await loadOutline();
      await refreshHeader();
    });
    const line = el('div', 'tweak-line');
    line.append(input, send);
    box.append(line, who);
    draw();
    return box;
  }

  // A small face of the AI (ai-face.js).
  // (not helperFace: that name is the AI 助手 card's figure; a second function of the same name replaced it and broke those cards)
  function tweakFace(provider) {
    const face = el('span', 'tweak-face');
    if (provider) window.AiFace.fill(face, provider);
    return face;
  }

  // 花了多少: each AI, what it did for this request, and how much of its quota went (when the app could read it before and now).
  function costBlock(w) {
    const names = Object.fromEntries((state.providers || []).map(p => [p.id, p.name]));
    const now = Object.fromEntries([...liveQuota.entries()]);
    const rows = window.Friendly.cost(w.spent, names, w.quotaStart || {}, now);
    if (!rows.length) return null;
    const box = el('div', 'cost');
    box.append(el('div', 'tag', '这次花了多少'));
    const list = el('ul', 'cost-list');
    for (const r of rows) {
      const li = el('li');
      li.append(tweakFace(r.provider), el('span', 'cost-name', r.name), el('span', 'cost-words', r.words),
        el('span', 'cost-quota', r.quota || ''));
      list.append(li);
    }
    box.append(list);
    return box;
  }

  // ---- Files and photos: one bounded draft per project/floor conversation -------------------
  const updateProjectSend = () => { ui.send.disabled = projectFiles?.reading()
    || (!window.Room.parse(ui.input.value, floorsData.floors).text && !projectFiles?.items().length); };
  projectFiles = window.ChatAttachments.bind({ form: ui.composer, dropZone: ui.chat, strip: ui.composerRefs, input: ui.input,
    picker: ui.refPicker, add: ui.refAdd, key: () => (state.project?.folder || '') + '\0' + (selectedFloor || ''),
    changed: updateProjectSend, error: words => { ui.error.textContent = words; }, preview: openShot });

  function renderOutlineRefs(list) {
    if (!ui.outlineRefs) return;
    const items = Array.isArray(list) ? list : [];
    show(ui.outlineRefs, items.length > 0 || Boolean(current));
    const nodes = items.map(item => window.ChatAttachments.tile(item, async () => {
      const request = current.id;
      try {
        const next = await api.removeAttachment(request, item.id);
        if (current?.id !== request) return;
        if (outlineState) outlineState.attachments = next;
        if (workState) workState.attachments = next;
        renderOutlineRefs(next);
      } catch (error) { ui.outlineError.textContent = plainError(error); }
    }, openShot));
    if (current && items.length < 4) {
      const add = button('＋ 补充文件或图片', 'link ref-add', () => {
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.accept = window.AttachmentTypes.accept;
        picker.multiple = true;
        picker.addEventListener('change', async () => {
          try {
            const request = current.id;
            const imgs = await window.ChatAttachments.read(Array.from(picker.files));
            if (items.length + imgs.length > 4) throw new Error('一次最多保留 4 个附件，请先移除多余的附件');
            if (!imgs.length) return;
            const next = await api.addAttachments(request, imgs);
            if (current?.id !== request) return;
            if (outlineState) outlineState.attachments = next;
            if (workState) workState.attachments = next;
            renderOutlineRefs(next);
          } catch (error) { ui.outlineError.textContent = plainError(error); }
        });
        picker.click();
      });
      add.type = 'button';
      nodes.push(add);
    }
    ui.outlineRefs.replaceChildren(...nodes);
  }

  // ---- project and requests ---------------------------------------------------------------------------------------------------
  // An existing folder made a project: chosen in the system's dialog, then opened.
  async function chooseProject() {
    const before = state.project && state.project.folder;
    const chosen = await api.chooseProject();
    if (chosen && chosen.folder !== before) { atHome = false; current = null; }
    else if (chosen && !atHome) current = null;
    await refresh();
  }
  ui.projectsChoose.addEventListener('click', () => openProjectDialog());

  const composerPlaceholder = ui.input.placeholder;
  // 在想的时候（2027-01-02，用户：「把总管思考过程从输入框移回聊天室消息流」）：对话末尾一个气泡，做完的每一步打勾带用时，正在做的那步在最下面
  // （doing-line.js）；开口说话以后，同一个气泡里步骤收成「用了 N 步 · X 秒」，话接着写。输入框里只剩「停」。
  let projectDoing = null;   // { folder, item, lines: place -> DoingLine, shown, thought, answer }
  const workOf = new Map();   // message id -> the steps behind that answer (WorkSteps.record), kept on this computer
  try { for (const [id, work] of JSON.parse(localStorage.getItem('chat.work') || '[]')) workOf.set(id, work); } catch { /* only how an old answer was reached */ }
  const workFolds = new Map();   // answer key -> { work, el }: the same element across redraws, so an open one stays open
  function workFold(key, work) {
    if (!work) return null;
    if (workFolds.get(key)?.work !== work) workFolds.set(key, { work, el: window.WorkSteps.fold(work) });
    return workFolds.get(key).el;
  }
  // what it took until it began to speak; the whole when more steps came after that
  function workNow() {
    const all = projectDoing.lines.get('').work(), { thought } = projectDoing;
    return thought && thought.steps.length >= all.steps.length ? thought : all;
  }
  // The answer is in the conversation under this id (null: there is none): it takes the bubble's place, and its steps and words with it.
  function answerArrived(id) {
    const now = projectDoing;
    if (!now || now.answer === (id || true)) return;
    if (typeof now.answer === 'string') workOf.delete(now.answer);   // it was another one after all
    now.answer = id || true;
    if (id && now.shown) {
      const work = workNow();
      for (const p of ['', '@side']) {
        if (workFolds.has('drafting' + p)) workFolds.set('msg:' + id + p, workFolds.get('drafting' + p));
        workFolds.delete('drafting' + p);
      }
      workOf.set(id, work);
      while (workOf.size > 60) { const old = workOf.keys().next().value; workOf.delete(old); for (const p of ['', '@side']) workFolds.delete('msg:' + old + p); }
      try { localStorage.setItem('chat.work', JSON.stringify([...workOf])); } catch { /* only a convenience */ }
      window.TalkIn?.freshIds('hub:' + now.folder, [id]);   // it stands where the bubble stood: no entrance of its own
    }
    if (projectDraft && id && !window.AnswerView.get('msg:' + id)) for (const p of ['', '@side']) window.AnswerView.rename('drafting' + p, 'msg:' + id + p);
    dropDraft();
  }
  // Is an answer being worked out here that the conversation does not have yet? floor: only when that floor is the one asked.
  function answering(folder, floor) {
    const now = projectDoing;
    return Boolean(now && now.shown && !now.answer && now.folder === folder && (floor === undefined || (now.item.floor || null) === floor));
  }
  // 项目总管边写边显示（2026-12-11）：它对你说的话一开始写，对话末尾就出现它的气泡，一个字一个字打出来；答完换成正式的那条
  // 2026-12-22：话里的图块（answer-view.js）也边写边长；直接问某一层时，这个气泡是那一层的。
  let projectDraft = null;   // { folder, floor, text }
  function answeringBubble(place = '') {   // the steps while it thinks, the words once it speaks
    const f = projectDoing.item.floor && (floorsData.floors || []).find(x => x.id === projectDoing.item.floor);
    const box = el('div', 'hub-msg drafting has-ava ' + (f ? 'floor' : 'coordinator'));
    box.dataset.id = 'drafting:' + projectDoing.start;
    const head = el('div', 'hub-msg-head');
    head.append(f ? floorTag(f) : el('span', null, '项目总管'));
    box.append(window.Room.avatar(f || null), head);
    if (!projectDraft) {
      box.classList.add('thinking');
      box.append(projectDoing.lines.get(place).el);
      return box;
    }
    const text = el('div', 'hub-msg-text'), fold = workFold('drafting' + place, projectDoing.thought);
    text.append(...(fold ? [fold] : []), window.AnswerView.slot('drafting' + place));
    box.append(text);
    return box;
  }
  function liveFloorSteps(ref, fallbackFloorId = null, msgRequest = null) {
    const floors = Array.isArray(floorsData?.floors) ? floorsData.floors : [];
    const hasRef = Boolean(ref && (ref.floor || ref.request));
    // the request it names, also when its floor is showing the steps of another one that goes on next to it
    const own = ref?.request && floors.flatMap(x => x?.rooms || []).find(r => r.id === ref.request && r.run);
    if (own) return { run: own.run };
    let fl = null;
    if (ref?.floor) fl = floors.find(x => x && x.id === ref.floor) || null;
    if (!fl && ref?.request) fl = floors.find(x => x?.steps?.request === ref.request) || null;
    if (!fl && !hasRef && fallbackFloorId) fl = floors.find(x => x && x.id === fallbackFloorId) || null;
    if (!fl || !fl.steps || !Array.isArray(fl.steps.steps) || !fl.steps.steps.length) return null;
    if (ref?.request && fl.steps.request && fl.steps.request !== ref.request) return null;
    if (!hasRef && msgRequest && fl.steps.request && fl.steps.request !== msgRequest) return null;
    return { ...fl.steps, run: (fl.rooms || []).find(r => r.id === fl.steps.request)?.run || null };
  }
  function writeDraft() {
    for (const place of roomSide && roomSide === projectDraft.floor ? ['', '@side'] : ['']) {
      window.AnswerView.open('drafting' + place, { grew: followAnswer, series: seriesOf, floorSteps: ref => liveFloorSteps(ref, projectDraft?.floor || null, null) }).write(projectDraft.text);
    }
  }
  function dropDraft() {
    projectDraft = null;
    for (const place of ['', '@side']) window.AnswerView.drop('drafting' + place);
  }
  // The room follows an answer as it grows, until the person scrolls up to read; back at the end it follows again.
  let answerFollow = true, answerTop = 0;
  function followAnswer(node) {
    const list = node.closest('.room-side-list') || (node.closest('.hub-stream') && (ui.chatScroll || $('chat-scroll')));
    if (list && (list === ui.chatScroll ? answerFollow : list.scrollHeight - list.scrollTop - list.clientHeight < 160)) list.scrollTop = list === ui.chatScroll ? roomLine.rest() : list.scrollHeight;
  }
  ui.chatScroll?.addEventListener('scroll', () => {
    const s = ui.chatScroll, gap = s.scrollHeight - s.scrollTop - s.clientHeight;
    if (gap < 40) answerFollow = true; else if (s.scrollTop < answerTop - 2) answerFollow = false;
    answerTop = s.scrollTop;
  }, { passive: true });
  // What the person said after this message, to the same one it came from (floor id, or null for the 总管): a way picked, a list ticked.
  function saidAfter(m, floor) {
    const at = window.TalkBreak.timeOf(m) || 0, folder = state.project?.folder;
    const done = floor ? roomFloorEntries().filter(e => e.floor.id === floor && e.said).map(e => e.said) : roomRecords().filter(x => x.to === null);
    const queued = projectQueue ? [projectQueue.currentEntry(), ...projectQueue.waiting()].filter(e => e && e.item.folder === folder && (e.item.floor || null) === floor).map(e => e.item.text) : [];
    return [...done.filter(x => x.role === 'user' && (window.TalkBreak.timeOf(x) || 0) >= at).map(x => x.text), ...queued];
  }
  // the real rounds of one experiment, for a curve written as `名字 | @需求编号`
  async function seriesOf(id) {
    const v = await api.researchView(id).catch(() => null), s = v?.mainSeries;
    return s ? { points: s.points, goal: s.goal, unit: s.unit, running: Boolean(v.running) } : null;
  }
  function answerContext(m, f) {
    const floor = f ? f.id : null;
    const ways = (window.AnswerParts.choice(m.body || '')?.options || []).map((o, i) => {
      const kept = m.choice?.options?.[i];
      return kept && o.label.startsWith(kept.label.replace(/…$/, '')) ? kept.say : !f && o.say ? o.say : '我选「' + o.label + '」';
    });
    const push = (text, choiceOf) => {
      if (!state.project) return;
      projectQueue.push({ text, files: [], draftKey: null, floor, folder: state.project.folder, ...(choiceOf ? { choiceOf } : {}) });
      scrollChatScroll(true);
    };
    const own = () => ownSaid.get(m.id) || null;
    const chosen = () => {
      if (own()) return null;
      if (Number.isInteger(m.choiceAnswered)) return m.choiceAnswered;
      if (choicesSent.has(m.id)) return choicesSent.get(m.id);
      const said = saidAfter(m, floor), at = ways.findIndex(w => said.includes(w));
      return at < 0 ? null : at;
    };
    return { guessed: m.guessed || [], grew: followAnswer, chosen,
      choose: i => { if (chosen() !== null || !ways[i]) return; if (!f && m.choice) choicesSent.set(m.id, i); push(ways[i], !f && m.choice ? m.id : null); },
      say: text => push(text),
      own, reply: text => { if (chosen() === null && !own() && state.project) replyInOwnWords(m.id, text, floor); },
      draft: text => addChatDraft(text, f || null, document.activeElement),
      picked: lead => saidAfter(m, floor).find(t => t.startsWith(lead))?.slice(lead.length) ?? null,
      pills: node => window.ThreadLinks?.pillsIn(node, [...requestsById.values()], openById),
      series: seriesOf,
      floorSteps: ref => liveFloorSteps(ref, floor, m?.request || null),
      planCard: (run, key, request, level) => runFold(run, key, m, request || m.request || JSON.stringify(['plan', state.project?.folder, level || floor, run.title])),
      runCard: (run, key) => runActions(run, key, floorOf.get(run.request) || f || null, m) };
  }
  const answersMet = new Set();   // answers already on the page: one that came whole a moment ago is written out, once
  // The words of one answer. The bubble it was being written in hands its view over, so nothing on it starts again.
  function answerNode(m, f, place = '') {
    const key = 'msg:' + m.id + place, source = m.body || m.text, V = window.AnswerView, fold = workFold(key, workOf.get(m.id));
    const met = answersMet.has(key), recent = Date.now() - (window.TalkBreak.timeOf(m) || 0) < 15000;
    answersMet.add(key);
    if (!V.get(key) && !m.body && !fold) return null;
    if (!V.get(key) && !met && recent && !place && projectHubView.lastHubKey.startsWith(state.project?.folder + ':')) V.open(key, answerContext(m, f)).write(source, true);
    else V.show(key, source, answerContext(m, f));
    if (!fold) return V.slot(key);
    const both = document.createDocumentFragment();
    both.append(fold, V.slot(key));
    return both;
  }
  api.onCoordinatorDoing?.(now => {
    if (!projectDoing || !now || now.folder !== projectDoing.folder || projectDoing.answer) return;
    for (const line of projectDoing.lines.values()) { line.set(now); followAnswer(line.el); }
    if (now.folder !== state.project?.folder) return;
    if (typeof now.draft === 'string' && now.draft) {
      const fresh = !projectDraft;
      if (fresh) {
        dropDraft();
        projectDraft = { folder: now.folder, floor: projectDoing.item.floor || null, text: '' };
        projectDoing.thought = projectDoing.lines.get('').work();
      }
      projectDraft.text = now.draft;
      writeDraft();
      if (fresh && projectDoing.shown) { renderProjectHub(); if (answerFollow) scrollChatScroll(true); }
      else if (fresh) showDoing();
    }
    const asking = projectQueue?.current();   // the 总管 has taken up what is being sent: its tick turns blue (read-ticks.js)
    if (asking && !asking.seen) {
      asking.seen = true;
      const id = projectQueue.currentEntry()?.id;
      if (id) window.ReadTicks?.mark(document.querySelector('.hub-msg.user.pending[data-id="' + CSS.escape(id) + '"] .read-tick'), true);
    }
  });
  ui.input.addEventListener('input', () => {
    updateProjectSend(); ui.error.textContent = ''; autoGrow(ui.input, 160); renderEmptyQuick();
    // the floor the leading @ names is the one shown; no @ is the whole project (2026-12-11: one chat room)
    const to = window.Room.parse(ui.input.value, floorsData.floors).floor;
    if (state.project && !atHome && (to || null) !== (selectedFloor || null)) focusFloor(to);
  });
  // 打 @ 弹出整栋楼：项目总管和各层，带着各层现在的样子（room.js）
  const floorWord = f => window.BoardFeed.word(f, floorNavTone(f));
  // 往下是别的项目：选一个就是去问那边的总管（ask-across.js）
  window.Room.picker(ui.input, { list: () => [...window.Room.targets(floorsData.floors, floorWord), ...window.Room.projectTargets(projectsCache, state.project?.folder)], anchor: ui.composer });
  // 打 / 弹出命令块（2026-12-14，room.js slashPicker；命令表 slash-commands.js）：/swarm、/topic、/floor 留在框里等你接着写；
  // 换成一句话的命令（/team …）选了就发给总管；/board 直接打开白板
  // 命令后面逐级弹选项（/model 环节 → 模型、/stop 哪一层 …，slash-commands.js next）；选到带 send 的那一项就发
  window.Room.slashPicker(ui.input, { anchor: ui.composer,
    floors: () => window.Room.targets(floorsData.floors, floorWord).filter(t => t.id).map(t => ({ token: t.token, label: t.label, note: t.note, template: t.template,
      parts: (floorsData.floors || []).find(f => f.id === t.id)?.steps?.parts || [],
      swarms: ((floorsData.floors || []).find(f => f.id === t.id)?.steps?.swarms || []).map(x => ({ title: x.title || '', n: x.view?.asked || 0, scope: x.view?.scope || '' })) })),   // 模块、章节、研究步骤：/model 模块2
    activeFloor: () => {
      const id = state.project ? window.Room.parse(ui.input.value, floorsData.floors).floor : null;
      return (id && floorsData.floors.find(f => f.id === id)?.template) || null;
    },
    available: () => state.available || null,
    onPick: c => {
      if (c.kind === 'panel') { runPanelCommand(c.name); return; }
      if (c.kind !== 'say') return;   // 其余命令留在框里，下面接着弹它的选项，或等你接着写
      ui.input.value = '/' + c.name;
      ui.input.dispatchEvent(new Event('input'));
      if (!ui.send.disabled) ui.composer.requestSubmit();
    },
    onOption: () => { if (!ui.send.disabled) ui.composer.requestSubmit(); } });
  function runPanelCommand(name) {
    ui.input.value = ui.input.value.replace(/(?:^|\s)[/／][A-Za-z]+[\s\S]*$/, '').trim();
    ui.input.dispatchEvent(new Event('input'));
    if (name === 'board') openBoard();
    // /pin：聊天室里最近一条总管或楼层说的话（带 📌 的那条）钉到白板，和点它的 📌 一样
    if (name === 'pin') {
      const last = [...document.querySelectorAll('#project-hub .hub-stream .room-pin')].at(-1);
      if (last) last.click(); else showToast('聊天室里还没有能钉的回答');
    }
  }
  // @ 快捷签：输入框上方一排，亮着的跟着句首的 @ 走（room.js chips）
  function renderMentionChips() {
    // floorNavTone, not floorWord: this may run from loadFloors before the const above is reached on start-up
    const word = f => window.BoardFeed.word(f, floorNavTone(f));
    window.Room.chips($('mention-chips'), { list: () => window.Room.targets(floorsData.floors, word),
      active: state.project ? window.Room.parse(ui.input.value, floorsData.floors).floor : null,
      onPick: id => { selectFloor(id); ui.input.focus(); ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length); } });
  }
  ui.input.addEventListener('input', renderMentionChips);
  // (2026-12-03, user) Enter sends, as in every chat app; Shift+Enter starts a new line. Ctrl/⌘+Enter still sends.
  enterSends(ui.input, () => { if (!ui.send.disabled) ui.composer.requestSubmit(); });
  // 插话（2026-12-05，用户）：项目总管还在想的时候接着说，话不丢。按下发送就清空输入框、把这句画进对话（hub-stream 末尾的
  // 临时气泡），排在后面的标「等总管说完」，上一句答完按顺序接着发（talk-queue.js）。
  // var, not const: renderProjectHub may run before this line on start-up, and then there is simply nothing queued yet
  var projectQueue = window.TalkQueue.make(sendToCoordinator, () => renderProjectHub());
  ui.composer.addEventListener('submit', event => {
    event.preventDefault();
    if (projectFiles.reading() || !state.project) return;
    const value = ui.input.value, files = projectFiles.items(), draftKey = projectFiles.key();
    // (2026-12-11) a leading @ says who this goes to: a floor (floor-talk.js) or, with none, the project 总管
    const to = window.Room.parse(value, floorsData.floors);
    const command = window.SlashCommands?.read(to.text)?.command;
    if (command?.kind === 'panel') { runPanelCommand(command.name); return; }
    if (!to.text && !files.length) return;
    $('ask-done').hidden = true;   // answered and gone past
    const text = to.text || FILES_ONLY_QUESTION;
    const toFloor = to.floor && floorsData.floors.find(f => f.id === to.floor);
    ui.input.value = toFloor ? window.Room.floorToken(toFloor) + ' ' : '';   // the next sentence goes to the same place
    ui.input.style.height = '';
    ui.input.dispatchEvent(new Event('input'));
    projectFiles.clear(draftKey);
    scrollChatScroll(true);   // their own send follows the conversation, even if they were reading history
    projectQueue.push({ text, files, draftKey, floor: toFloor ? toFloor.id : null, folder: state.project.folder });
  });
  // The conversation can be read again after the words are written down and before the answer comes back: from then on it has
  // them itself, and the stand-in bubble would show the same sentence twice. A picked option is kept with its question around it
  // (coordinator-choice.js words), a / command as the sentence it stands for (slash-commands.js expand).
  function saidAlready(item) { return Boolean(item.answered || saidWith(item)); }
  // What was said from that sentence on, by the person and the one they asked; null while the conversation does not have it.
  function saidWith(item) {
    if (!item.sentAt) return null;
    const plain = t => String(t || '').replace(/\s/g, ''), typed = plain(item.text);
    const said = item.floor ? roomFloorEntries().filter(e => e.floor.id === item.floor && e.said).map(e => e.said) : roomRecords().filter(x => x.to === null);
    const at = said.findIndex(m => m.role === 'user' && (window.TalkBreak.timeOf(m) || 0) >= item.sentAt
      && (/^[/／]/.test(typed) || plain(m.text).includes(typed)));
    return at < 0 ? null : said.slice(at);
  }
  function pendingCoordinatorBubble(entry, queued) {   // what the person said that the 总管 has not answered yet
    const box = el('div', 'hub-msg user pending' + (queued ? ' queued' : ''));
    box.dataset.id = entry.id;
    const words = el('div', 'hub-msg-text');
    const toFloor = entry.item.floor && floorsData.floors.find(f => f.id === entry.item.floor);
    if (toFloor) words.append(el('span', 'room-at t-' + (toFloor.template || 'build'), window.Room.floorToken(toFloor)), document.createTextNode(' '));
    words.append(document.createTextNode(entry.item.text + filesNote(entry.item.files)));
    if (window.ReadTicks) words.append(window.ReadTicks.node(queued ? false : Boolean(entry.item.seen)));
    box.append(words);
    if (queued) {
      const row = el('div', 'talk-queued-note');
      row.append(el('span', null, '等上一句答完就接着处理'), link('撤回', () => {
        const back = projectQueue.drop(entry.id);
        if (back) reopenCard(back);
        if (back && !ui.input.value.trim()) { ui.input.value = back.text; ui.input.dispatchEvent(new Event('input')); ui.input.focus(); }
        if (back?.files?.length) projectFiles.restore(back.files, back.draftKey);
      }));
      box.append(row);
    }
    return box;
  }
  const NOTICES = new Set(['note', 'align', 'module-added', 'share', 'swarm', 'snooze', 'snooze-due', 'needs', 'prep']);   // put in on their own, never an answer being waited for
  function pendingCoordinatorBubbles() {   // the one being answered, then the ones waiting — only this project's
    if (!projectQueue) return [];
    const folder = state.project?.folder;
    const entry = projectQueue.currentEntry(), now = entry?.item;
    // the room was read again before the send came back: the answer in it takes the bubble's place at once (a card or a
    // notice the 总管 put in meanwhile is not it)
    if (answering(folder)) {
      const reply = (saidWith(projectDoing.item) || []).filter(m => ['coordinator', 'floor'].includes(m.role) && !NOTICES.has(m.kind) && !m.halt && !m.report).at(-1);
      if (reply) answerArrived(reply.id);
    }
    return [...(now && now.folder === folder && !saidAlready(now) ? [pendingCoordinatorBubble(entry, false)] : []),
      ...(answering(folder) ? [answeringBubble()] : []),
      ...projectQueue.waiting().filter(e => e.item.folder === folder).map(e => pendingCoordinatorBubble(e, true))];
  }
  // An option pressed on the 总管's choice card: said to the 总管 as if typed (no @: it answers the 总管's own question).
  const choicesSent = new Map();   // message id -> option pressed, until the conversation shows the tick itself
  function addChatDraft(text, floor, origin) {
    const side = origin?.closest('#room-side')?.querySelector('textarea');
    const target = side || ui.input;
    if (!side && floor && !target.value.trim()) target.value = window.Room.floorToken(floor) + ' ';
    target.value += (target.value.trim() && !/\s$/.test(target.value) ? '\n' : '') + text;
    target.dispatchEvent(new Event('input'));
    target.focus();
    target.setSelectionRange(target.value.length, target.value.length);
  }
  // 「以上都不满意，我自己说」 (own-words.js): sent like anything typed, to the one who asked; the card remembers it was answered that way.
  const ownSaid = new Map();   // message id -> the person's own words
  try { for (const [id, text] of JSON.parse(localStorage.getItem('chat.own') || '[]')) ownSaid.set(id, text); } catch { /* only which old cards are settled */ }
  function keepOwn(id, text) {
    ownSaid.delete(id);
    if (text) ownSaid.set(id, text);
    while (ownSaid.size > 200) ownSaid.delete(ownSaid.keys().next().value);
    try { localStorage.setItem('chat.own', JSON.stringify([...ownSaid])); } catch { /* only a convenience */ }
  }
  function replyInOwnWords(id, text, floor) {
    keepOwn(id, text);
    projectQueue.push({ text, files: [], draftKey: null, floor, folder: state.project.folder, ownOf: id });
    renderProjectHub();
    scrollChatScroll(true);
  }
  // The words were not sent after all: the card they answered can be answered again.
  function reopenCard(item) {
    if (item.choiceOf) choicesSent.delete(item.choiceOf);
    if (item.ownOf) keepOwn(item.ownOf, null);
    if (item.choiceOf || item.ownOf) { renderProjectHub(); window.AnswerView.refresh(); }
  }
  function choiceCard(m) {
    const c = m.choice, own = ownSaid.get(m.id) || null;
    const chosen = own ? null : Number.isInteger(m.choiceAnswered) ? m.choiceAnswered : (choicesSent.has(m.id) ? choicesSent.get(m.id) : null);
    return window.Room.card({ id: 'choice:' + m.id, question: c.question, why: c.why, options: c.options,
      recommended: Number.isInteger(c.recommended) ? c.recommended : null, chosen, busy: !state.project, ...(own ? { doneText: '已回复 · ' + own } : {}),
      onCustom: text => { if (chosen === null && !own && state.project) replyInOwnWords(m.id, text, null); },
      onChoose: i => {
        if (chosen !== null || own || !state.project || !c.options[i]) return;
        choicesSent.set(m.id, i);
        renderProjectHub();
        scrollChatScroll(true);
        projectQueue.push({ text: c.options[i].say, files: [], draftKey: null, floor: null, folder: state.project.folder, choiceOf: m.id });
      } });
  }
  function showDoing() {
    if (!projectDoing || projectDoing.shown || projectDoing.answer) return;
    projectDoing.shown = true;
    answerFollow = true;
    if (projectDoing.folder !== state.project?.folder) return;
    projectHubView.hubOpen = true;
    if (!projectDoing.item.floor) projectHubView.hubTab = 'chat';
    renderProjectHub();
  }
  async function sendToCoordinator(item) {
    const { text, files, draftKey, floor, folder } = item;
    if (state.project?.folder !== folder) {   // the project was switched while this waited: give the words back, send nothing
      reopenCard(item);
      if (!ui.input.value.trim()) { ui.input.value = text; ui.input.dispatchEvent(new Event('input')); }
      if (files?.length) projectFiles.restore(files, draftKey);
      return;
    }
    item.sentAt = Date.now();
    let sent = null;
    // The one input box is the project coordinator: a new request is written down at once; a setting, a question about progress,
    // a list of things or a follow-up on earlier work gets its answer in the coordinator's conversation above.
    // A quick answer needs no bubble; one that takes a moment shows its steps in the conversation (answeringBubble, doing.js).
    // #composer-doing stays empty: shown or hidden, it only tells the box that 停 has something to stop (chat-paper.js).
    const doingBox = $('composer-doing'), start = Date.now();
    projectDoing = { folder, item, start, shown: false, thought: null, answer: null,
      lines: new Map((floor ? ['', '@side'] : ['']).map(p => [p, window.DoingLine.make({ start, showDraft: false })])) };
    const thinking = setTimeout(() => { ui.error.textContent = ''; doingBox.hidden = false; showDoing(); }, 400);
    try {
      const c = projectIdea?.scope === projectsCache.find(p=>p.folder === state.project?.folder)?.cityId ? projectIdea : null;
      const res = await api.sendCoordinator(text, files?.length ? files : null, floor,c && {id:c.id,version:c.version}, item.ownOf || null);
      const said = res.floorReply || res.reply;   // the answer itself takes the typed bubble's place, however it was worded in the end
      answerArrived(said?.id || null);
      item.answered = true;   // the conversation now has these words itself: no stand-in bubble any more
      projectIdea = null;
      sent = res.created || null;
      if (res.state) state = res.state;
      if (res.hub) projectHubView.projectHub = res.hub;
      if (!sent && !res.floorReply) { projectHubView.hubOpen = true; projectHubView.hubTab = 'chat'; }
      // the assistant's answer to a sentence that used to be a button sits in the project conversation: show that one
      if (res.action && selectedFloor) { selectFloor(null); messagesSig = null; }
      if (res.floorReply || (sent && selectedFloor) || res.action || res.swarm) await loadFloors();
      await refresh();
      renderProjectHub();
      if (sent) tellPlaced(sent);
      projectsSoon();   // the answer may end with a question to pick from: the capsule has it too
      if (res.action?.auto) runAssistantAction(res.action, res.reply);
    } catch (error) {
      // not sent: the words go back into the box (unless the person is already typing something else) with what went wrong
      reopenCard(item);
      if (!ui.input.value.trim()) {
        if (text !== FILES_ONLY_QUESTION) ui.input.value = text;
        ui.input.dispatchEvent(new Event('input'));
      }
      if (files?.length) projectFiles.restore(files, draftKey);   // the files too, into the draft they came from
      // 停 by the input box (chat-paper.js): not a failure, just say the words are back
      ui.error.textContent = /^(已停下|已取消)/.test(plainError(error)) ? '已停下，刚才的话放回输入框了' : plainError(error);
      return;
    } finally {
      clearTimeout(thinking);
      const left = answering(folder);   // no answer came: the bubble goes
      for (const line of projectDoing.lines.values()) line.stop();
      projectDoing = null;
      dropDraft();
      for (const p of ['', '@side']) workFolds.delete('drafting' + p);
      if (left) renderProjectHub();
      doingBox.hidden = true;
      ui.input.placeholder = composerPlaceholder;
    }
    if (state.autopilot && sent && state.providers.some(p => p.chosen && p.ready)) {
      const item = requestsById.get(sent.id);
      if (item) {
        await openOutline(item);
        if (outlineState && outlineState.planner && !outlineState.latest && !outlineState.running) await startPlanning();
      }
    }
  }

  const projectHubView = window.ProjectHubView.mount({
    ui, $, show, get atHome() { return atHome; }, get state() { return state; }, set state(value) { state = value; },
    narrow, reducedMotion, get lastItems() { return lastItems; }, floorItems,
    get projectQueue() { return projectQueue; }, roomFloorEntries, get selectedFloor() { return selectedFloor; },
    get requestsById() { return requestsById; }, refresh, openOutline, loadRepoStrip, api, syncStage,
    get designFolder() { return designFolder; }, set designFolder(value) { designFolder = value; },
    get designData() { return designData; }, set designData(value) { designData = value; },
    get designIssue() { return designIssue; }, set designIssue(value) { designIssue = value; },
    el, undoX, plainError, get district() { return district; }, mendNow, folderOfCard, link, markSeen, openAttention,
    goOnWith, decideOnBoard, loadProjects, goTo, get outlineState() { return outlineState; }, runAutopilotPlan,
    runPlanner, answerNode, get projectsCache() { return projectsCache; }, designContext, button,
    get ghProject() { return ghProject; }, openGithub, showToast, renderAutopilot, loadFloors, prepCard, landedChip,
    choiceCard, roomRecords, pinButton, pendingCoordinatorBubbles,
    get hubTabShown() { return hubTabShown; }, set hubTabShown(value) { hubTabShown = value; },
    get roomFoldMode() { return roomFoldMode; }, set roomFoldMode(value) { roomFoldMode = value; },
    get hubWordShown() { return hubWordShown; }, set hubWordShown(value) { hubWordShown = value; },
    get hubViewOpen() { return hubViewOpen; }, set hubViewOpen(value) { hubViewOpen = value; }, roomHistoryFor,
    loadOlderRoom, roomFoldNode, roomFloorNode, get roomSide() { return roomSide; }, renderRoomSide,
    get designJump() { return designJump; }, projectsSoon
  });
  const { openById, loadProjectHub, roomLine, renderProjectHub, nearChatBottom, syncChatEmpty, scrollChatScroll, takeHub,
    shortTitle, actingOn } = projectHubView;
  refresh().catch(error => { ui.error.textContent = plainError(error); });
  setInterval(() => { refreshRings(); }, 5 * 60 * 1000);   // the app reads again once its 5-minute copy is old
})();
