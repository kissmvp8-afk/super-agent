'use strict';
// The page. Plain words, few buttons. Everything the user typed is shown with textContent only, never as HTML. A pasted API key goes
// straight to the app (saveKey) and is cleared from the page; the page never receives a key back.
(() => {
  const api = window.superAgent;
  // 模型排行榜（leaderboard.js）：顶栏按钮打开
  document.getElementById('rank-open')?.addEventListener('click', e => window.Leaderboard?.open(api, e.currentTarget));
  const $ = id => document.getElementById(id);
  const ui = {
    home: $('home'), homeHero: $('home-hero'), homeNudge: $('home-nudge'), chat: $('chat'), pageTitle: $('page-title'), navHome: $('nav-home'),
    handsWrap: $('hands-wrap'),
    settings: $('settings'), settingsButton: $('settings-button'), settingsClose: $('settings-close'), dots: $('helpers-dots'), helpers: $('helpers'),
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
    criticPicker: $('critic-picker'), criticChange: $('critic-change'),
    outlineCritique: $('outline-critique'), outlineRevise: $('outline-revise'), outlineApprove: $('outline-approve'),
    working: $('working-chip'),
    workClosing: $('work-closing'), workStatus: $('work-status'), workLog: $('work-log'), tree: $('tree'),
    detail: $('module-detail'),
    techBox: $('tech-box'), techToggle: $('tech-toggle'), techBody: $('tech-body'),
    teamCard: $('team-card'), workTeam: $('work-team'), habitChat: $('habit-chat'), habitWork: $('habit-work'),
    customStarters: $('custom-role-starters'), starterRoles: $('starter-roles'), customStep: $('custom-roles-step'), teamFlow: $('team-flow'), roleDetail: $('role-detail'), customActions: $('custom-role-actions'),
    customForm: $('custom-role-form'), customNew: $('custom-role-new'), customError: $('custom-role-error'), customPublic: $('custom-role-public'),
    publicRoles: $('public-roles'), teamImport: $('team-import'), teamBox: $('team-box'),
    projectsChoose: $('projects-choose'), projectsList: $('projects-list'), projectsEmpty: $('projects-empty'), projectsError: $('projects-error'),
    projectsSearch: $('projects-search'),
    sideLeft: $('side-left'), leftToggle: $('left-toggle'), leftClose: $('left-close'),
    floorNote: $('floor-note'), emptyQuick: $('empty-quick'),
    decisions: $('decisions'),
    permitsButton: $('permits-button'), permits: $('permits'), permitsError: $('permits-error'),
    permitsBody: $('permits-body'),
    delivery: $('delivery'), memoryLine: $('memory-line'),
    composerRefs: $('composer-refs'), refPicker: $('ref-picker'), refAdd: $('ref-add'),
    outlineRefs: $('outline-refs'), outlineFast: $('outline-fast'),
    shotModal: $('shot-modal'), shotTitle: $('shot-title'), shotImg: $('shot-img'), shotClose: $('shot-close'),
    phoneButton: $('phone-button'), phone: $('phone'), phoneQr: $('phone-qr'), phoneQrNote: $('phone-qr-note'), phoneCode: $('phone-code'), phoneCodeRow: $('phone-code-row'),
    phoneRemote: $('phone-remote'), phoneRemoteNote: $('phone-remote-note'), phoneRemoteGo: $('phone-remote-go'),
    phoneQrAgain: $('phone-qr-again'), phoneError: $('phone-error'), phoneList: $('phone-list'), phoneNone: $('phone-none'),
    projectOverview: $('project-overview'), projectHub: $('project-hub'), floorNav: $('floor-nav'), chatScroll: $('chat-scroll'), scrollBottom: $('scroll-bottom'),
    attentionButton: $('attention-button'), attentionPop: $('attention-pop'), attentionSub: $('attention-sub'), attentionList: $('attention-list'),
    autopilotButton: $('autopilot-button'), handsMenu: $('hands-menu'), handsLabel: $('hands-label'),
    paletteButton: $('palette-button'), palette: $('palette'), paletteInput: $('palette-input'), paletteClose: $('palette-close'), paletteList: $('palette-list'),
  };
  // The projects panel on the left and the building architecture panel on the right can both fold away (remembered locally).
  const remembered = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; } };
  const remember = (key, yes) => { try { localStorage.setItem(key, yes ? '1' : '0'); } catch { /* only a convenience */ } };
  const rememberedText = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch { return fallback; } };
  const rememberText = (key, value) => { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } };
  let leftOpen = remembered('side.left', true);
  // Second opinions: which AIs to ask (several at once), and the suggestions the user adopted (sent with the next revision).
  let pickingCritics = false;
  let criticChoice = null;   // Set of AI ids, or null for "the suggested one"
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
  // Where the person is (2026-11-26): the first page (a conversation with the project assistant) or a project. The app opens on
  // the first page; going into a project, or to one of its requests, leaves it.
  let atHome = true;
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
        } else await api.reviewChoice({ project: it.project, request: it.request, item: it.item, side: value });
      } catch (error) { ui.error.textContent = plainError(error); throw error; }
      await refresh();
  }
  const neighborhood = window.Neighborhood.mount($('neighborhood'), { onIdeas:()=>openIdeas(null), onVisit(p, f) {
    const room = (f?.roomCount ?? f?.rooms.length) === 1 ? f.rooms[0] : null;
    goTo(p.id, room?.id, f?.id);
  }, onItem: openAttention, onSeen: ids => { markSeen(ids); settleSeen(); },
    onRename: api.setDistrictName ? name => api.setDistrictName(name) : null,   // 小区改名：存在电脑上，手机同步
    // 公告栏上直接拍板（研究回头、会审分歧、专家草稿、失联训练止损）；答完条目由电脑撤下
    onDecide: api.researchPivot && api.reviewChoice ? decideOnBoard : null });
  // The home page is the city (home-sky.js): the skyline of every project and the deck of what waits for you, one card each with
  // the recommended answer (pending-cards.js homeCards, in projects:list). It draws whatever the district draws, so it rides on
  // neighborhood.update.
  const homeSky = window.HomeSky ? window.HomeSky.mount(ui.homeHero, {
    onVisit(p, f) { const room = (f?.roomCount ?? f?.rooms?.length) === 1 ? f.rooms[0] : null; goTo(p.folder || p.id, room?.id, f?.id); },
    onDecide: decideHome,
    onLater: c => { if (district.items.some(x => x.id === c.id)) markSeen([c.id]); },
  }) : null;
  var skyMissed = null;   // what the skyline was not told while another page was in front
  if (homeSky) {
    // 2026-12-17: the 3D district (「小区 · N 栋楼」) is no longer offered on the desktop — it drew the skyline a second time. It stays
    // mounted, hidden, because neighborhood.update is what feeds the skyline; the phone still shows it.
    $('neighborhood').hidden = true;
    homeSky.tools.append($('home-ideas'), ui.homeNudge);
    const drawCity = neighborhood.update;
    // away from the first page the skyline is not redrawn (it cost every page change a few frames); goHome draws what it missed
    neighborhood.update = (list, snap) => {
      drawCity(list, snap);
      const args = { projects: list, cards: snap?.cards || [] };
      if (atHome || !state.project) { skyMissed = null; homeSky.update(args); } else skyMissed = args;
    };
  }
  // A card answered on the home deck: the same three ways as the cards in the 总管's conversation (chooseNeed).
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
    if (asks) { await goTo(asks.folder, asks.request); return 'open'; }
    if (!did) throw new Error(words || '没能接上，请再试一次');
    if (words) showToast({ text: words, tone: 'warn' });   // one of several did not
    return 'done';
  }
  const CARD_ACTS = new Set(['start', 'apply', 'merge', 'rent', 'road', 'ethics', 'pay', 'limit', 'idea', 'proof', 'fetch', 'say']);   // card-actions.js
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
  if (api.onDistrictName) api.onDistrictName(name => { district = { ...district, name }; neighborhood.update(projectsCache, district); });
  let projectsCache = [];
  let projectsLoaded = false;
  let projectsSig = '';
  let messagesSig = '', checklistFolder = null;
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
    const level = handsOf();
    ui.autopilotButton.classList.toggle('on', level.id !== 'watch');
    if (ui.handsLabel) ui.handsLabel.textContent = level.name;
  }
  function closeHands() {
    if (!ui.handsMenu || ui.handsMenu.hidden) return;
    ui.handsMenu.hidden = true;
    ui.autopilotButton.setAttribute('aria-expanded', 'false');
  }
  async function setHands(level) {
    closeHands();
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
  if (ui.autopilotButton && ui.handsMenu) {
    ui.autopilotButton.addEventListener('click', event => {
      event.stopPropagation();
      if (!ui.handsMenu.hidden) { closeHands(); return; }
      const now = handsOf().id;
      ui.handsMenu.replaceChildren(...HANDS.map(h => {
        const b = el('button', 'hands-item' + (h.id === now ? ' on' : ''));
        b.type = 'button';
        b.setAttribute('role', 'menuitemradio');
        b.setAttribute('aria-checked', String(h.id === now));
        b.dataset.level = h.id;
        b.append(el('b', null, h.name), el('span', null, h.words));
        b.addEventListener('click', () => setHands(h.id));
        return b;
      }), el('div', 'hands-foot', '删文件、写到项目外、花钱联网、碰账号密钥：哪一档都会先问你。'));
      ui.handsMenu.hidden = false;
      ui.autopilotButton.setAttribute('aria-expanded', 'true');
    });
    document.addEventListener('pointerdown', event => {
      if (!event.target.closest('.hands-wrap')) closeHands();
    });
  }

  // ---- header and main ------------------------------------------------------------------------------------------------------
  function renderHeader() {
    show($('direct-start'), !chosen().some(p => p.ready));
    renderAutopilot();
    renderHabits();
    renderMemory();
    renderTeamCard();
    const home = atHome || !state.project;
    ui.pageTitle.textContent = home ? '首页' : state.project.name;
    ui.pageTitle.title = home ? '' : state.project.folder;
    markPages();
    ui.dots.replaceChildren(...state.roles.map(r => {
      const p = state.providers.find(x => x.id === r.provider);
      const on = Boolean(p && p.ready);
      const dot = el('span', on ? 'dot-on' : 'dot-off', '●');
      dot.title = r.name + '：' + (p ? p.name + (on ? '（已连接）' : '（还没连接）') : '还没安排');
      return dot;
    }));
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
  function isleProjects() {
    const here = state.project?.folder || null;
    const order = { ask: 0, work: 1, todo: 2, done: 3, idle: 4 };
    return projectsCache.filter(p => !p.archived).map(p => {
      const st = projectStanding(p), route = p.brief?.floors?.length ? projectRoute(p) : null, working = p.brief?.working || 0;
      const rooms = (p.brief?.floors || []).flatMap(f => (f.rooms || []).filter(r => r.live).map(r => ({ f, r })));
      const best = rooms.find(x => x.r.running) || rooms[0];
      const at = best?.f || (p.brief?.floors || []).find(f => f.name && route?.where.startsWith(f.name));
      return { id: p.folder, label: p.name, kind: st.kind, here: p.folder === here, rank: order[st.kind] ?? 5,
        sub: [route?.where || st.words, st.kind === 'work' && projectEta(p)?.text].filter(Boolean).join(' · '),
        share: st.kind === 'done' ? 1 : route?.progress || 0, floor: at?.level ? at.level + 'F' : '', live: best?.r.live || null,
        tail: st.waits ? '等你 ' + st.waits : working > 1 ? working + ' 件' : '',
        onOpen: () => { closeAttention(); if (p.folder !== here || atHome) goTo(p.folder); } };
    }).sort((a, b) => a.rank - b.rank || Number(b.here) - Number(a.here)).slice(0, 12);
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
  function renderIsle() {
    const root = $('isle');
    if (!root || !window.Isle) return;
    // 2026-12-17: the capsule does not say 「正在做…」 in words — the left panel and the skyline already show who is at work.
    const stopping = isleStopping();
    show(ui.working, stopping.length > 0);
    if (stopping.length) {
      ui.working.textContent = stopping.length === 1 ? '正在停下：' + stopping[0].label.slice(0, 16) : '正在停下 ' + stopping.length + ' 件';
      ui.working.title = stopping.map(r => r.label + (r.sub ? '（' + r.sub + '）' : '')).join('\n');
    }
    // the open project's own work is drawn beside the chat, on its request page or on its experiment page
    const drawn = !atHome && state.project && (stageOn || current) ? state.project.folder : null;
    window.Isle.show(root, window.IsleFigure.pick(projectsCache, { shown: drawn }));
    const halted = heldWorks();
    window.Isle.held(root, halted.map(({ request, name, project }) => ({ id: request, name, project })), { onGo: goOnHeld, onOpen: event => toggleIsle(event, event.currentTarget) });
    window.Isle.paused($('isle-paused'), halted.map(x => ({ id: x.request, label: x.name, sub: x.project, kind: 'todo',
      go: { label: '继续', run: async () => { const how = await goOnWith([x]); if (how === 'open') closeAttention(); return how; } },
      onOpen: () => { closeAttention(); goTo(x.folder, x.request); } })));
    if (isleAsk?.startsWith('held:') && isleAsk !== window.Isle.heldCard(halted)?.id) closeIsleAsk();
    window.Isle.working($('isle-working'), stopping);
    const projects = projectsCache.length ? isleProjects() : [];
    $('isle-project-list').hidden = !projects.length;
    window.Isle.projects($('isle-projects'), projects);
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
    // The hand holds at most seven cards. A newly dealt card starts at zero opacity.
    const dealt = atHome && document.querySelector('.home:not(.talking) .hs-deck [data-card="' + CSS.escape(it.id) + '"]');
    if (dealt && dealt.checkVisibility()) return;
    if (it.kind === 'choice' && !atHome && document.hasFocus() && it.project === projectsCache.find(p => p.folder === state.project?.folder)?.cityId) return;   // the question itself just appeared in the conversation in front
    const c = isleCard(it.id), inView = atHome || it.project === projectsCache.find(p => p.folder === state.project?.folder)?.cityId;
    if (c && !c.trouble && !inView && document.hasFocus() && !isleAsk && !window.ShareIsle?.isOpen() && ui.attentionPop.hidden) { openIsleAsk(c, { brief: true }); return; }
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
      why: c.why || c.trouble?.advice || '', recommended: c.recommended, opens: c.kind === 'held' || c.options.some(o => o.act?.do === 'open'), detail: c.detail || '', options: c.options.map(o => ({ label: o.label, consequence: o.consequence, reasons: o.reasons || [] })), live: c.kind === 'choose' ? liveOf(c.request) : null });
    const fresh = cards.find(x => !deskLater.has(x.id)), c = fresh || [...deskLater].map(id => cards.find(x => x.id === id)).find(Boolean) || null, which = window.Isle.heldCard(halted);
    const view = { items: window.IsleFigure.urgent(projectsCache, state.project?.folder).slice(0, 4), waits: district.items.length, seen: district.items.every(it => it.seen), rest: isleRest(),
      held: { items: halted.slice(0, 20).map(({ request, name, project }) => ({ id: request, name, project })), card: which && forDesk(which) },
      card: c && { ...forDesk(c), later: !fresh } };
    const sig = JSON.stringify(view);
    if (sig === deskSig) return;
    deskSig = sig;
    api.isleDesk(view);
  }
  api.onIsleAct?.(async ({ token, act, id, option, reason }) => {
    const which = window.Isle.heldCard(heldWorks()), c = which?.id === id ? which : (district.cards || []).find(x => x.id === id);
    let answer = { how: 'open' };
    try {
      if (act === 'later') { if (id !== which?.id) { deskLater.delete(id); deskLater.add(id); } answer = { how: 'done' }; tellDesk(); }
      else if (act === 'go-on') {
        const one = heldWorks().find(x => x.request === id);
        if (!one) throw new Error('这件已经接上了，或者不在做了');
        answer = { how: await goOnWith([one]) };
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

  let projectFiles = null, homeFiles = null;
  function renderMain() {
    projectFiles?.render();
    renderTeamCard();
    const home = atHome || !state.project;
    glide(ui.home, home);
    glide(ui.chat, !home && !current);
    glide(ui.outline, !home && Boolean(current) && !researchOpen && !documentOpen);
    glide($('document-page'), !home && Boolean(current) && Boolean(documentOpen));
    glide($('research-page'), !home && Boolean(current) && researchOpen);
    show(ui.handsWrap, !home);
    renderIsle();
    ui.navHome.classList.toggle('on', home);
    if (home) ui.navHome.setAttribute('aria-current', 'page'); else ui.navHome.removeAttribute('aria-current');
    ui.pageTitle.textContent = home ? '首页' : state.project.name;
    markPages();
    show(helperUi.clear, home && talk.length > 0);
    renderNudge();
    syncStage();
    renderSides();
  }

  // ---- the project's main area (stage.js, 2026-12-12) --------------------------------------------------------------------------
  // In a project the chat room keeps the middle and a side panel on its right shows what matters most in its kind of work (the 白板,
  // experiment curves, the manuscript, the design wall; 2026-12-16 用户：对话框占大头、主区和白板合成侧栏). Only in a window wide
  // enough for both, and only when there is something to draw.
  // var, not let: renderMain runs before the lines below on start-up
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
        // 白板导图 as the main area's first view (2026-12-15 用户：「白板应该放在最显眼的位置」): its own map-only board, fed like the full one
        // (while it is over the whole window it stays there: closing it puts it back into this body)
        drawMap: body => { const host = stageMapHost(); if (boardFull && !boardFull.hidden) boardHome = body; else if (host.parentNode !== body) body.replaceChildren(host); renderBoard(); },
        onLayout: on => {
          if (on === stageOn) return;
          stageOn = on;
          placeDesignEntry();
          document.querySelector('.shell > main').classList.toggle('staged', on);
          renderSides();
        },
      });
    }
    if (!$('stage').querySelector(':scope > .stage-resizer')) sideResizer($('stage'));
    const on = !atHome && Boolean(state.project) && !current && stageRoom.matches;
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
        stageBoard?.fit();
      };
      grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('dblclick', () => { apply(0); try { localStorage.removeItem(KEY); } catch { /* private mode */ } stageBoard?.fit(); });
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
    if (stageRoom.matches && designData.length) { stageView.choose('design'); return; }
    const dialog = el('dialog', 'dw-full-dialog'), host = el('div', 'dw-body');
    dialog.append(button('关闭', 'secondary', () => dialog.close()), host);
    document.body.append(dialog);dialog.showModal();
    const folder=state.project.folder;
    const ctx=designContext();
    ctx.changed=async()=>{if(state.project?.folder!==folder)return;await loadProjectHub();if (state.project?.folder===folder && dialog.open) window.DesignWall.draw(host,ctx,designData,designFocus);};
    window.DesignWall.draw(host,ctx,designData,ref);dialog.addEventListener('close',()=>{host._dwClean?.();dialog.remove();},{once:true});
  }
  $('design-entry')?.addEventListener('click', () => openDesign());


  // In a narrow window the projects panel would squeeze the page to a strip: there it slides over the page instead, only when
  // asked for, and goes away again when the user turns back to the page (a click beside it, Esc, or going to a project).
  const narrow = window.matchMedia('(max-width: 999px)');
  // Between the two, three full columns would squeeze the chat: while something stands on its right, the projects panel folds to a
  // spine (numerals and dots) and opens over the page under the pointer or the keyboard (motion.css .slim).
  const middling = window.matchMedia('(min-width: 1000px) and (max-width: 1279px)');
  let leftOver = false;
  const leftShown = () => (narrow.matches ? leftOver : leftOpen);
  function renderSides() {
    const left = leftShown();
    const changed = ui.sideLeft.classList.contains('over') !== narrow.matches || ui.leftToggle.getAttribute('aria-expanded') !== String(left);
    glide(ui.sideLeft, left);
    ui.sideLeft.classList.toggle('over', narrow.matches);
    ui.leftClose.hidden = !narrow.matches;
    ui.sideLeft.classList.toggle('slim', middling.matches && stageOn);
    ui.leftToggle.setAttribute('aria-expanded', String(left));
    if (changed) $('isle-project-list').open = narrow.matches || !left;
    renderEmptyQuick();
  }
  const toggleLeft = () => {
    if (narrow.matches) {
      leftOver = !leftOver;
    } else {
      leftOpen = !leftOpen;
      remember('side.left', leftOpen);
    }
    renderSides();
    if (leftShown()) {
      if (projectsLoaded) afterMotion(ui.sideLeft, 380).then(() => { if (leftShown()) loadProjects(); });
      else loadProjects();
    }
  };
  const closeOver = () => {
    if (!narrow.matches || !leftOver) return;
    leftOver = false;
    renderSides();
  };
  narrow.addEventListener('change', () => { leftOver = false; renderSides(); if (leftShown()) loadProjects(); });
  middling.addEventListener('change', () => renderSides());
  document.querySelector('.shell > main').addEventListener('pointerdown', closeOver);
  // the spine opened under the pointer: once something in it is chosen it folds back off the page, and opens again on the next visit
  ui.sideLeft.addEventListener('click', e => { if (e.detail && e.target.closest('.project-open, .nav-item')) ui.sideLeft.classList.add('tucked'); });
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
      (row || $('cleaner-frequency')).scrollIntoView({ block: 'center' });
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
      if (Number.isInteger(it.module)) jumpToModule(it.module);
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
    neighborhood.update(projectsCache, district);
  }

  const isleOpeners = [ui.working, $('isle-live'), $('isle-more')];
  function closeAttention() {
    if (!ui.attentionPop || ui.attentionPop.hidden) return;
    glide(ui.attentionPop, false);
    if (ui.attentionButton) ui.attentionButton.setAttribute('aria-expanded', 'false');
    for (const b of isleOpeners) b?.setAttribute('aria-expanded', 'false');
    settleSeen();
  }

  function renderAttention() {
    if (!ui.attentionButton || !ui.attentionPop) return;
    const items = collectAttention();
    show(ui.attentionButton, items.length > 0);
    renderIsle();
    if (isleAsk && !isleAsk.startsWith('held:') && !items.some(it => it.id === isleAsk)) {   // answered, here or somewhere else
      const wrong = window.Isle.wrongOf($('isle-ask'));
      closeIsleAsk();
      if (wrong) window.Isle.say($('isle'), wrong);
    }
    // nothing waits: the sheet can still be opened from the figure, with only the projects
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
    // all seen, only decisions left: the button stays, quieter, so it no longer looks like something new
    ui.attentionButton.textContent = '待你处理 ' + items.length;
    ui.attentionButton.classList.toggle('all-seen', fresh === 0);
    ui.attentionSub.textContent = items.length + ' 项' + (fresh && fresh < items.length ? '，' + fresh + ' 项新的' : '');
    const sig = JSON.stringify([items, items.map(it => quickOf(isleCard(it.id))?.label || Boolean(isleCard(it.id)))]);
    if (ui.attentionList._sig === sig && ui.attentionList.childElementCount) return;   // read again, nothing new: the rows stay
    ui.attentionList._sig = sig;
    ui.attentionList.replaceChildren(...items.map(it => {
      const li = el('li');
      const b = el('button', 'attention-item ' + it.kind + (it.seen ? ' seen' : ''));
      b.type = 'button';
      b.dataset.entry = it.id;
      const title = el('span', 'attention-title', it.label);
      if (it.seen && !it.notice) title.append(el('span', 'attention-seen', '已看过，等你决定'));
      b.append(title, el('span', 'attention-meta', [it.projectName, it.floorName, it.text].filter(Boolean).join(' · ')));
      // what can be settled here opens as the island's card, not on its page; one whose choices already stand in the row still goes there
      const here = window.Neighborhood.decidable?.(it) && api.researchPivot, card = here ? null : isleCard(it.id), quick = quickOf(card);
      b.addEventListener('click', () => {
        const c = card && isleCard(it.id);
        markSeen([it.id]); closeAttention();
        if (c) openIsleAsk(c); else openAttention(it);
      });
      li.append(b);
      if (quick) li.append(window.Isle.goButton(quick.label, () => pickCard(isleCard(it.id) || card, quick.i), it.label));
      if (here) li.append(window.Neighborhood.decisionRow(it, decideOnBoard));
      return li;
    }));
  }

  // 「待你处理」 and 「正在做」 both open the same sheet (the island growing); a second tap on either closes it
  function toggleIsle(event, from) {
    event.stopPropagation();
    if (!ui.attentionPop.hidden) { closeAttention(); return; }
    closeIsleAsk();
    $('isle-project-list').open = narrow.matches || !leftShown();
    glide(ui.attentionPop, true);
    from.setAttribute('aria-expanded', 'true');
    renderAttention();
    markSeen(collectAttention().map(it => it.id));
    if (window.Isle) window.Isle.sync($('isle'));
  }
  if (ui.attentionButton) {
    ui.attentionButton.addEventListener('click', event => toggleIsle(event, ui.attentionButton));
    document.addEventListener('pointerdown', event => {
      if (!ui.attentionPop.hidden && !event.target.closest('.attention-wrap, #working-chip, #isle-live, #isle-more, #isle-held')) closeAttention();
    });
  }

  // ---- the left panel: every project folder and its requests; yellow = not finished yet, green = finished ---------------------
  const day = t => new Date(t * 1000).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

  async function openProjectFolder(folder, request, which, errorBox = ui.projectsError) {
    errorBox.textContent = '';
    try { await api.openFinished(folder, request, which); } catch (error) { errorBox.textContent = plainError(error); }
  }

  // ---- the first page: the project assistant (the same answers as the phone's first page: phone.js askAssistant) ------------------
  // A passing idea is talked through (the idea assistant asks one or two things at a time) until it is a seed: who it is for, the
  // one thing at its heart, what waits, how big. 「建成项目」 makes it a project (a new folder under 文稿/Super Agent 项目, the seed
  // as its first request) and goes there; how it is built is planned in the project. "各个项目怎么样了？" is answered at once from
  // every project, each with a line that goes straight there; a word that names a project goes to that project's coordinator.
  // The last exchanges stay on this computer; 「新的对话」 starts again.
  const helperUi = { thread: $('assistant-thread'), form: $('assistant-form'), input: $('assistant-input'), send: $('assistant-send'),
    clear: $('assistant-clear'), hints: $('assistant-hints') };
  let talk = (() => { try { return JSON.parse(localStorage.getItem('assistant.talk') || '[]'); } catch { return []; } })();
  let thinking = false;
  let founding = false;
  // While the 小区总管 works: what it is doing now (doing-line.js), told by the computer as it goes (doing.js).
  let homeDoing = null, homeDoingLi = null, doingGrows = null;
  function homeDoingTurn() {
    if (!homeDoingLi || !homeDoingLi.contains(homeDoing.el)) {
      homeDoingLi = el('li', 'assistant-turn ai thinking');
      homeDoingLi.dataset.id = 'thinking';   // its own bubble: it unfolds like a reply (talk-in.js)
      homeDoingLi.append(homeDoing.el);
      // it gains lines while it works, with nothing else redrawn: someone at the end of the talk stays at the end
      doingGrows?.disconnect();
      doingGrows = new ResizeObserver(followHome);
      doingGrows.observe(homeDoingLi);
    }
    return homeDoingLi;
  }
  // 小区总管一开始处理（电脑发来第一条「正在…」），你刚发的那句就从一个灰勾变成两个蓝勾（read-ticks.js）
  function markHomeSeen() {
    for (const m of talk) if (m.role === 'me' && m.seen === false && m.id === homeAsking) {
      m.seen = true;
      keepTalk();
      window.ReadTicks?.mark(helperUi.thread.querySelector('li[data-id="' + CSS.escape(m.id) + '"] .read-tick'), true);
    }
  }
  let homeAsking = null;
  api.onAssistantDoing?.(now => {
    homeDoing?.set(now); markHomeSeen();
    // what it is saying grows above the line, pictures and all (answer-view.js), and becomes the answer itself when it is done
    if (!homeDoing || typeof now?.draft !== 'string' || !now.draft) return;
    const li = homeDoingTurn(), V = window.AnswerView;
    if (!V.get('home:drafting')) { const from = li.querySelector('.doing-from'); from.after(V.open('home:drafting', { grew: followHome }).el); }
    V.get('home:drafting').write(now.draft);
  });
  // Where the talk ends, from where its bubbles belong: while they slide into place (talk-in.js) scrollHeight is far larger, and
  // someone at the end looked scrolled up, so a line that grew just then was left below the edge (macOS CI, 51 px, twice).
  function homeEnd() {
    const list = helperUi.thread, last = list.lastElementChild;
    if (!last) return 0;
    return Math.max(0, last.offsetTop + last.offsetHeight + (parseFloat(getComputedStyle(list).paddingBottom) || 0) - list.clientHeight);
  }
  const atHomeEnd = () => homeEnd() - helperUi.thread.scrollTop < 140;
  // 「新消息」线 (new-line.js): above the first thing said since the person last looked; the page opens at it
  const homeLine = window.NewLine.make({ scroller: helperUi.thread, showing: () => (atHome || !state.project) && helperUi.thread.offsetParent !== null, end: homeEnd });
  homeLine.open('home');
  function followHome() { if (atHomeEnd()) helperUi.thread.scrollTop = homeLine.rest(); }
  const homeMet = new Set(talk.map(m => m.id));   // answers here before: drawn at once; one that just came whole is written out
  function homeAnswer(m) {
    const V = window.AnswerView, key = 'home:' + m.id, source = m.body || m.text;
    const project = m.from && m.forwarded ? projectsCache.find(x => x.cityId === m.forwarded.project)?.folder || null : null;
    const ctx = V.talk(m, { grew: followHome,
      said: () => talk.slice(talk.indexOf(m) + 1).filter(x => x.role === 'me').map(x => x.text).concat(homeQueue ? homeQueue.waiting().map(e => e.item.text) : []),
      say: text => homeQueue.push({ text, folder: project, files: null, at: Date.now(), said: true }),
      draft: text => { helperUi.input.value = text; helperUi.input.dispatchEvent(new Event('input')); helperUi.input.focus(); } });
    if (V.get('home:drafting') && !homeMet.has(m.id) && m === talk.at(-1)) V.rename('home:drafting', key);
    const fresh = !homeMet.has(m.id) && !V.get(key);
    homeMet.add(m.id);
    if (fresh) V.open(key, ctx).write(source, true); else V.show(key, source, ctx);
    return V.slot(key);
  }
  const keepTalk = () => { talk = talk.slice(-30); try { localStorage.setItem('assistant.talk', JSON.stringify(talk)); } catch { /* not kept */ } };
  let resumedIdea = null, projectIdea = null;
  function openIdeas(scope, selected = null) {
    window.IdeaBox({scope,selected,call:(action,scope,ref,options)=>api.ideaCard(action,scope,ref && {id:ref.id,version:ref.version},options),
      planted:async result=>{ await goTo(result.folder,result.request); },
      resume:c=>{
        if (scope) { projectIdea = c; ui.input.placeholder = c.reply; ui.input.focus(); }
        else {
          resumedIdea = c;
          talk.push({role:'ai',id:'resume-' + Date.now(),text:c.reply,idea:true,card:c,seed:c.seed});
          keepTalk(); drawTalk(); helperUi.input.focus();
        }
      }});
  }
  // 灵感箱从这颗胶囊的位置平滑铺开：位置、大小、圆角一段连续过渡（和手机同一种）
  function unfold(source, open) {
    const from = source.getBoundingClientRect();
    open();
    const all = document.querySelectorAll('dialog[open]'), d = all[all.length - 1];
    if (!d || reducedMotion() || !d.animate || !from.width) return;
    for (const a of d.getAnimations()) a.cancel();
    d.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => {   // 先排好版画一帧，再开始动，第一帧不卡
      d.style.opacity = '';
      const to = d.getBoundingClientRect(), r = from.height / 2;
      d.animate([
        { clipPath: 'inset(' + (from.top - to.top) + 'px ' + (to.right - from.right) + 'px ' + (to.bottom - from.bottom) + 'px ' + (from.left - to.left) + 'px round ' + r + 'px)' },
        { clipPath: 'inset(0px 0px 0px 0px round 22px)' },
      ], { duration: Motion.ms('slow', 1.1), easing: Motion.ease('out') });
      [...d.children].forEach((c, i) => c.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
        { duration: Motion.ms('base'), delay: Motion.ms('fast') + Math.min(i, 4) * Motion.ms('stagger'), easing: Motion.ease('out'), fill: 'backwards' }));
      try { d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Motion.ms('slow'), easing: Motion.ease('out'), pseudoElement: '::backdrop' }); } catch { /* no backdrop animation */ }
    }));
  }
  $('home-ideas').onclick = ()=>unfold($('home-ideas'), ()=>openIdeas(null));
  // 灵感箱上写着有几个想法在聊
  let ideasAsked = 0;
  async function ideaCount() {
    if (Date.now() - ideasAsked < 4000) return;
    ideasAsked = Date.now();
    try {
      const n = (await api.ideaCard('list', null)).filter(c => c.status === 'open' || c.status === 'planting').length;
      $('home-ideas').querySelector('em').textContent = n ? n + ' 个在聊' : '';
    } catch { /* later */ }
  }
  function seedCard(m) {
    const card = el('div', 'seed-card' + (m.founded ? ' founded' : ''));
    const head = el('div', 'seed-head');
    head.append(el('span', 'seed-name', m.seed.name), el('span', 'seed-tag', m.founded ? '已建成项目' : '灵感'));
    const rows = el('dl', 'seed-rows');
    // Older cached seeds may contain detailed fields; only the project coordinator displays a full project card.
    if (m.seed.core) rows.append(el('dt', null, '想做什么'), el('dd', null, m.seed.core));
    card.append(head, rows);
    const act = el('div', 'seed-actions');
    if (m.founded) {
      act.append(button('打开项目', 'secondary small', () => goTo(m.founded.folder, m.founded.request)));
    } else {
      const repo = !m.card?.scope && !m.card?.action?.startsWith('加') ? repoRow(m) : null;
      if (repo) card.append(repo);
      if (m.topic) {
        for (const [i,t] of m.topic.tasks.entries()) card.append(el('p','note',(i+1)+' 楼 · '+t.name+'　'+t.text));
        card.append(window.FloorsView.paperOptions(m.topic));
      }
      const topic = button(m.topic?'返回普通项目':'研究课题','link',async()=>{
        try {
          m.topic=m.topic?null:{...await api.researchTopic('preview',{goal:m.seed.core}),chapters:'摘要、引言、相关工作、方法、实验、结论',format:'article'};
          drawTalk();
        } catch(err) { showToast(plainError(err)); }
      });
      topic.disabled=founding;
      const make = button(founding ? '正在建…' : m.card ? m.card.action : m.topic?'确认建课题并开始调研':'建成项目', 'primary small', () => foundSeed(m));
      make.disabled = founding;
      act.append(make, ...(m.card ? [] : [topic]), button('再聊聊', 'secondary small', () => { helperUi.input.focus(); }),
        el('span', 'seed-note', m.card && !m.card.action.startsWith('加') ? '建在文稿的「Super Agent 项目」文件夹' : '建好后，具体怎么做在项目里和你规划'));
    }
    card.append(act);
    return card;
  }
  // 「在 GitHub 上建个私有仓库放代码？」: asked once on the seed card. Ticked (the user's last answer, yes at first) once signed in;
  // the English name the assistant suggested can be changed. From then on the work goes to GitHub as pull requests by itself.
  let ghView = null;
  const loadGithub = async () => { try { ghView = await api.githubView(); } catch { ghView = null; } };
  function repoRow(m) {
    if (!ghView) return null;
    const row = el('div', 'seed-repo');
    if (!ghView.login) {
      row.append(el('span', 'seed-repo-words', '代码也放到 GitHub 上？'),
        link(ghView.installed ? '登录 GitHub' : '登录 GitHub（会先装好 GitHub 的小程序）', () => openGithub(true)));
      return row;
    }
    if (!m.repo) m.repo = { on: m.card ? false : ghView.repoDefault !== false, name: m.seed.repo || '' };
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.checked = m.repo.on;
    tick.id = 'seed-repo-' + m.id;
    const words = el('label', 'seed-repo-words', '在 GitHub 上建个私有仓库放代码');
    words.htmlFor = tick.id;
    const name = document.createElement('input');
    name.className = 'seed-repo-name';
    name.value = m.repo.name;
    name.placeholder = 'my-project';
    name.maxLength = 40;
    name.spellcheck = false;
    name.setAttribute('aria-label', '仓库名');
    name.disabled = !m.repo.on;
    tick.addEventListener('change', () => { m.repo.on = tick.checked; name.disabled = !tick.checked; keepTalk(); });
    name.addEventListener('input', () => { m.repo.name = name.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'); keepTalk(); });
    row.append(tick, words, el('span', 'seed-repo-owner', ghView.login + ' /'), name);
    return row;
  }
  function drawTalk() {
    const queued = homeQueue ? homeQueue.waiting() : [];
    const before = window.TalkIn?.snap(helperUi.thread);
    const scrollTop = helperUi.thread.scrollTop;
    const mine = Boolean(helperUi.thread.childElementCount) && (talk.some(m => m.role === 'me' && !before?.has(m.id)) || queued.some(e => !before?.has(e.id)));
    if (mine) homeLine.release();   // they said something: the page goes with their words
    const follow = atHomeEnd() || mine;
    const on = talk.length > 0 || thinking || queued.length > 0;
    show(helperUi.clear, (atHome || !state.project) && talk.length > 0);
    show(helperUi.hints, !on);
    if ($('repo-take')) show($('repo-take'), !on);
    if (ui.home.classList.contains('talking') !== on) { ui.home.classList.toggle('talking', on); homeSky?.place(); }
    const opens = window.TalkBreak.walker();   // a thin wavy line with the time above each new conversation (talk-break.js)
    const newFrom = homeLine.plan(talk.map(m => ({ at: window.TalkBreak.timeOf(m), mine: m.role === 'me' })));
    window.AnswerView.swap(helperUi.thread, [...talk.flatMap((m, i) => {
      const at = opens(m), li = talkTurn(m);
      return i === newFrom ? [homeLine.node('li', at), li] : at ? [window.TalkBreak.node(at, 'li'), li] : [li];
    }),
      ...(thinking && homeDoing ? [homeDoingTurn()] : []), ...queued.map(queuedTurn)]);
    // One scroll and one animation; an incoming reply leaves someone reading older messages in place.
    if (follow || homeLine.pinned()) helperUi.thread.scrollTo({ top: homeLine.rest(), behavior: window.TalkIn || reducedMotion() ? 'instant' : 'smooth' });
    else helperUi.thread.scrollTop = scrollTop;
    homeLine.look();
    window.TalkIn?.play(helperUi.thread, before, 'home');
  }
  function talkTurn(m) {   // one thing said on the home page
      const li = el('li', 'assistant-turn ' + (m.role === 'me' ? 'me' : 'ai'));
      li.dataset.id = m.id;
      if (m.role === 'me') {
        const words = el('div', 'assistant-words', m.text);
        if (window.ReadTicks) words.append(window.ReadTicks.node(m.seen));
        li.append(words);
        if (m.files?.length) li.append(el('div', 'note', '附件：' + m.files.join('、')));
        return li;
      }
      if (m.from) li.append(el('div', 'assistant-from', '「' + m.from + '」的总管'));
      else if (m.by) li.append(el('div', 'assistant-from', '小区总管 · ' + m.by));
      const worked = window.WorkSteps?.fold(m.work);   // 用了几步、多久，点开回看（work-steps.js）
      if (worked) li.append(worked);
      // 有图的时候先看图（2026-12-17 用户：「不要文字，我要图」）：只留第一句，其余收在「文字版」里
      const lines = String(m.text || '').split(/\n+/).filter(Boolean), pictured = m.blocks?.length > 0 && window.ReportBlocks && lines.length > 1;
      if (pictured) li.append(el('div', 'assistant-words', lines[0]));
      else { const words = el('div', 'assistant-words'); words.append(homeAnswer(m)); li.append(words); }
      if (pictured) {
        const more = el('button', 'assistant-textver', '文字版');
        more.type = 'button';
        more.addEventListener('click', () => {
          const rest = el('div', 'assistant-words assistant-textver-body', lines.slice(1).join('\n'));
          more.replaceWith(rest);
          if (!reducedMotion()) rest.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: window.Motion.ms('base'), easing: window.Motion.ease('out') });
        });
        li.append(more);
      }
      // 转给了哪个项目总管（2026-12-18 用户：手机/首页说一句「程序改得不对」，认准了直接交给那个项目的总管）
      if (m.forwarded?.name) {
        const f = projectsCache.find(x => x.cityId === m.forwarded.project);
        const tag = el('button', 'assistant-handed', '已交给「' + m.forwarded.name + '」的总管' + (m.forwarded.floorName ? ' · ' + m.forwarded.floorName : ''));
        tag.type = 'button';
        tag.disabled = !f;
        if (f) tag.addEventListener('click', () => goTo(f.folder, null));
        li.append(tag);
      }
      // 图文汇报（district-blocks.js 从项目记录数出来的图块，电脑首页和手机聊天共用 report-blocks.js）
      const blocks = m.blocks?.length && window.ReportBlocks?.render(m.blocks, { onAi: openCosts, onOpen: ({ project, request, floor }) => {
        const f = projectsCache.find(x => x.cityId === project);
        if (f) goTo(f.folder, request || null, floor || null);
      } });
      if (blocks) li.append(blocks);
      if (m.seed) li.append(seedCard(m));
      if (m.card && !m.founded) li.append(button('查看灵感卡','link',()=>openIdeas(null,m.card)));
      if (m.links && m.links.length && !blocks) {
        const links = el('div', 'assistant-links');
        for (const l of m.links) {
          const b = el('button', 'assistant-link');
          b.type = 'button';
          b.append(el('span', 'assistant-link-name', l.floorName ? l.name + ' · ' + l.floorName : l.name), el('span', 'assistant-link-words', l.text ? l.text + ' · ' + l.words : l.words));
          b.addEventListener('click', () => goTo(l.folder, l.request || null, l.floor));
          links.append(b);
        }
        li.append(links);
      }
      if (m.choices && m.choices.length) {
        const picks = el('div', 'assistant-picks');
        for (const c of m.choices) {
          const b = el('button', 'chip', c.name);
          b.type = 'button';
          b.addEventListener('click', async () => {
            m.choices = []; keepTalk(); drawTalk();
            askHelper(c.ask || m.asked, c.folder, m.attachmentKey || null);
          });
          picks.append(b);
        }
        li.append(picks);
      }
      return li;
  }
  // 插话（2026-12-05，用户）：小区总管还在想的时候接着说，话不丢：先排在思考行下面，答完上一句按顺序接着问（talk-queue.js）
  // var, not const: drawTalk may run before this line on start-up, and then there is simply nothing queued yet
  // files: what was dropped or picked with this sentence (chat-attachments.js) travels with it through the queue
  var homeQueue = window.TalkQueue.make(({ text, folder, files, at, said }, id) => askHelperNow(text, folder, files, id, at, said), () => drawTalk());
  function askHelper(text, folder = null, files = null) {
    if (!text) return;
    homeQueue.push({ text, folder, files, at: Date.now() });
  }
  const FILES_ONLY_QUESTION = '请看看这些附件，里面是什么内容？';   // what is asked when only files are sent
  const filesNote = files => Array.isArray(files) && files.length ? '（附 ' + files.length + ' 个文件）' : '';
  function queuedTurn(e) {   // said while the 总管 was still thinking: waits its turn, can be taken back
    const li = el('li', 'assistant-turn me queued');
    li.dataset.id = e.id;
    const words = el('div', 'assistant-words', e.item.text + filesNote(e.item.files));
    if (window.ReadTicks) words.append(window.ReadTicks.node(false));   // waiting: one grey tick (read-ticks.js)
    li.append(words);
    const row = el('div', 'talk-queued-note');
    row.append(el('span', null, '等总管说完就接着处理'), link('撤回', () => {
      const back = homeQueue.drop(e.id);
      if (back && !helperUi.input.value.trim()) { helperUi.input.value = back.text; helperUi.input.dispatchEvent(new Event('input')); helperUi.input.focus(); }
      if (back && Array.isArray(back.files)) homeFiles?.restore(back.files);
    }));
    li.append(row);
    return li;
  }
  async function askHelperNow(text, folder = null, files = null, id = 'm' + crypto.randomUUID(), at = Date.now(), said = false) {
    const history = talk.map(m => ({ role: m.role, text: m.text, idea: Boolean(m.idea) }));
    homeAsking = null;
    if (!folder || said) { homeAsking = id; talk.push({ role: 'me', id, at, text, seen: false, files: Array.isArray(files) ? files.map(f => f.name) : [] }); }
    thinking = true;
    window.AnswerView.drop('home:drafting');
    homeDoing = window.DoingLine.make({ label: '小区总管', showDraft: false });
    keepTalk();
    drawTalk();
    try {
      const c = resumedIdea || talk.at(-2)?.card;
      const res = await api.askAssistant(text, folder, history,c && {id:c.id,version:c.version}, files);
      resumedIdea = null;
      markHomeSeen();
      talk.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: res.reply, body: res.body || null, guessed: res.guessed || [], ways: res.ways || null, from: res.from || null, by: res.by || null, idea: Boolean(res.idea),
        card:res.card || null, seed: res.seed || null, links: res.links || [], choices: res.choices || [], asked: text, attachmentKey: res.attachmentKey || null,
        blocks: Array.isArray(res.blocks) ? res.blocks : [], forwarded: res.forwarded || null, work: homeDoing?.work?.() || null });
      if ((res.links || []).some(l => l.request)) refresh();
    } catch (error) {
      talk.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: plainError(error), links: [], choices: [] });
      // not sent: the words (unless the person is already typing something else) and the files go back for another try
      if (!folder && !helperUi.input.value.trim() && text !== FILES_ONLY_QUESTION) { helperUi.input.value = text; helperUi.input.dispatchEvent(new Event('input')); }
      if (Array.isArray(files) && files.length) homeFiles?.restore(files);
    }
    thinking = false;
    homeDoing?.stop();
    homeDoing = null;
    keepTalk();
    drawTalk();
  }
  async function foundSeed(m) {
    if (founding) return;
    founding = true;
    drawTalk();
    try {
      const wantRepo = ghView && ghView.login && m.repo && m.repo.on;
      const made = m.card ? await api.ideaCard('confirm',null,{id:m.card.id,version:m.card.version},{repo:wantRepo ? m.repo.name : null}) : await api.foundProject(m.seed, wantRepo ? m.repo.name.replace(/^-+|-+$/g, '') : null, m.topic ? {format:m.topic.format,chapters:m.topic.chapters.split(/[、,，\n]/)} : null);
      // every answer about this idea is settled at once: an earlier one would still offer to build it
      for (const x of talk) if (x === m || (m.card && x.card?.id === m.card.id)) {
        x.founded = { folder: made.folder, request: made.request };
        x.text = window.AnswerParts.settled(x.text);
        if (x.body) x.body = window.AnswerParts.settled(x.body);
      }
      const where = made.github ? '代码放在 GitHub 的 ' + made.github.owner + '/' + made.github.repo + '（私有）。以后每做好一件事，我会开一个合并请求，你看一眼点「合并」就行。'
        : made.githubError || '';
      talk.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: '建好了：「' + made.name + '」。' + where + '原话和资料已交给项目总管，接下来由它整理具体项目卡。', links: [], choices: [] });
      founding = false;
      keepTalk();
      drawTalk();
      await goTo(made.folder, (m.topic || m.card?.research) ? null : made.request);
      if(!made.request || m.topic || m.card?.research) return;
      if (outlineState && outlineState.planner && !outlineState.latest && !outlineState.running && state.providers.some(p => p.chosen && p.ready)) {
        await (state.autopilot ? runAutopilotPlan() : runPlanner('draft'));
      }
    } catch (error) {
      founding = false;
      talk.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: plainError(error), links: [], choices: [] });
      keepTalk();
      drawTalk();
    }
  }
  const updateHomeSend = () => { helperUi.send.disabled = homeFiles?.reading() || (!helperUi.input.value.trim() && !homeFiles?.items().length); };
  homeFiles = window.ChatAttachments.bind({ form: helperUi.form, dropZone: $('home'), strip: $('assistant-refs'), input: helperUi.input,
    picker: $('assistant-file-picker'), add: $('assistant-file-add'), changed: updateHomeSend,
    error: showToast, preview: openShot });
  helperUi.input.addEventListener('input', () => { updateHomeSend(); autoGrow(helperUi.input, 200); });
  enterSends(helperUi.input, () => helperUi.form.requestSubmit());
  helperUi.form.addEventListener('submit', event => {
    event.preventDefault();
    if (homeFiles.reading()) return;
    const value = helperUi.input.value, files = homeFiles.items();
    if (!value.trim() && !files.length) return;
    // 插话: the box is cleared at once; the sentence (with its files) waits its turn if the 总管 is still thinking
    helperUi.input.value = '';
    homeFiles.clear();
    helperUi.input.dispatchEvent(new Event('input'));
    askHelper(value.trim() || FILES_ONLY_QUESTION, null, files.length ? files : null);
  });
  helperUi.hints.addEventListener('click', event => {
    const b = event.target.closest('.assistant-hint');
    if (!b) return;
    if (b.dataset.say) {   // 「我有个点子」 starts the sentence; the person finishes it
      helperUi.input.value = b.dataset.say;
      helperUi.input.dispatchEvent(new Event('input'));
      helperUi.input.focus();
      helperUi.input.setSelectionRange(b.dataset.say.length, b.dataset.say.length);
    } else askHelper(b.textContent);
  });
  helperUi.clear.addEventListener('click', () => { homeFiles.clear(); resumedIdea = null; for (const m of talk) window.AnswerView.drop('home:' + m.id); talk = []; keepTalk(); drawTalk(); helperUi.input.focus(); });
  drawTalk();
  loadGithub().then(drawTalk);

  // ---- 项目放在 GitHub 上 (github.js) -------------------------------------------------------------------------------------------
  // On the project page, one quiet line: the repository it is in (click: GitHub's page), or 「放到 GitHub 上」 with the name to use.
  // On the first page, 「接手 GitHub 上已有的仓库」 lists the user's repositories; one picked is downloaded and opened as a project.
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
  async function openRepoPicker() {
    const box = repoUi.picker;
    if (!box.hidden) { show(box, false); return; }
    await loadGithub();
    show(box, true);
    if (!ghView || !ghView.login) {
      box.replaceChildren(el('div', 'note', '先登录 GitHub，就能看到你的仓库。'), button('登录 GitHub', 'secondary small', () => openGithub(true)));
      return;
    }
    box.replaceChildren(el('div', 'note', '正在读你的仓库……'));
    try { repoList = await api.githubRepos(); } catch (error) { box.replaceChildren(el('div', 'error', plainError(error))); return; }
    drawRepoPicker('');
  }
  function drawRepoPicker(query) {
    const box = repoUi.picker;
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
          await goTo(made.folder);
        } catch (error) { box.replaceChildren(el('div', 'error', plainError(error))); }
      });
      li.append(b);
      list.append(li);
    }
    if (!shown.length) list.append(el('li', 'note', repoList && repoList.length ? '没有找到' : '你的 GitHub 上还没有仓库'));
    find.addEventListener('input', () => { drawRepoPicker(find.value); const f = box.querySelector('.repo-find'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); });
    box.replaceChildren(find, list);
  }
  if (repoUi.take) repoUi.take.addEventListener('click', () => openRepoPicker());
  async function githubLoggedIn() {
    if (!githubLoginWatch) return;
    githubLoginWatch = false;
    await loadGithub();
    drawTalk();
    if (!repoUi.picker.hidden) { show(repoUi.picker, false); openRepoPicker(); }
    await loadRepoStrip();
    renderProjectHub();
    await mendAfter('github');
  }

  // Under the question, one quiet line: an AI to connect first, else what waits for the person.
  function renderNudge() {
    const ready = state.providers.some(p => p.chosen && p.ready);
    let words = '', go = null;
    if (!ready && state.checkingAI) words = '正在看你连了哪些 AI…';
    else if (!ready) { words = '先连上一个 AI，我才能陪你聊 · 去连接'; go = openHelpers; }
    else {
      // only what needs the person: who is at work is already the skyline's lit windows and the left panel (2026-12-17)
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

  // The first page, from the left panel.
  function goHome() {
    keepProject();
    atHome = true;
    current = null;
    closePages();
    closeOver(); room.close();
    renderMain();
    renderHeader();
    homeLine.open('home');
    drawTalk();
    renderRepoStrip();
    if (skyMissed) { const missed = skyMissed; skyMissed = null; homeSky.update(missed); }
    loadProjects({ after: pageTurn() });
    helperUi.input.focus({ preventScroll: true });
  }
  ui.navHome.addEventListener('click', goHome);

  // Memory (memory-page.js): a page over the main area. While it is open the left panel and the title say so; going anywhere else closes it.
  // 作品 (works-page.js) is the other one like it; opening either closes the other.
  const overPages = [{ nav: $('nav-memory'), page: window.MemoryPage, name: 'Memory' }, { nav: $('nav-works'), page: window.WorksPage, name: '作品' }];
  function closePages() { for (const p of overPages) p.page.close(); }
  function markPages() {
    for (const { nav, page, name } of overPages) {
      const on = page.isOpen();
      nav.classList.toggle('on', on);
      if (on) nav.setAttribute('aria-current', 'page'); else nav.removeAttribute('aria-current');
      if (!on) continue;
      ui.navHome.classList.remove('on');
      ui.navHome.removeAttribute('aria-current');
      ui.pageTitle.textContent = name;
      ui.pageTitle.title = '';
    }
  }
  const turned = page => () => {
    if (page.isOpen()) { room.close(); for (const p of overPages) if (p.page !== page) p.page.close(); }
    renderMain();
  };
  window.MemoryPage.mount({ api, root: $('memory-page'), opener: $('nav-memory'), onToggle: turned(window.MemoryPage) });
  window.WorksPage.mount({ api, root: $('works-page'), opener: $('nav-works'), onToggle: turned(window.WorksPage), toast: showToast, plain: plainError, enterSends,
    goTo: (folder, request) => goTo(folder, request), github: () => { closePages(); openGithub(true); } });
  document.addEventListener('click', event => {
    if (event.target.closest?.('#projects-list button, #attention-pop button, #palette button')) closePages();
  }, true);
  // something new was remembered without a question: the capsule says it once, and one tap takes it back
  api.onMemoryLearned(({ id, words }) => {
    window.MemoryPage.refresh();
    window.Isle.learned($('isle'), words, async () => {
      if (!await api.memoryUndo(id)) return false;
      window.MemoryPage.refresh();
      state = await api.state();
      renderMemory();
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
    if (!project || !lastItems || itemsFolder !== project.folder || floorsFolder !== project.folder || projectHub?.folder !== project.folder) return;
    lastSeen.delete(project.folder);
    lastSeen.set(project.folder, { project, items: lastItems, floors: floorsData, hub: projectHub, threads: backstage.folder === project.folder ? backstage.threads : [] });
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
  async function goTo(folder, request, floor = null) {
    closePages();
    ui.projectsError.textContent = '';
    keepProject();
    try {
      if (!state.project || state.project.folder !== folder) await api.switchProject(folder);
      // the @ typed for the last project's floor does not carry over
      if (!floor && window.Room.parse(ui.input.value, floorsData.floors).mention) ui.input.value = window.Room.address(ui.input.value, null, floorsData.floors);
      selectedFloor = floor;
      if (!floor) { hubOpen = true; hubTab = 'chat'; lastHubKey = ''; }
      atHome = false;
      current = null;
      closeOver(); room.close();
      const shown = !request && showLastSeen(folder);
      if (projectsCache.length) renderProjects(projectsCache.map(p => ({ ...p, current: p.folder === folder })));   // the left panel turns with the page
      await refresh({ after: shown ? pageTurn() : null });
      const found = request && requestsById.get(request);
      if (found) await openOutline(found);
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
    return { kind, waits, words };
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
  const folded = new Set((rememberedText('projects.folded', '') || '').split(',').filter(Boolean));
  function renderProjects(projects, force = false) {
    projectsCache = projects || [];
    neighborhood.update(projectsCache, district);
    ideaCount();
    projectsLoaded = true;
    // The search box only appears once there are enough projects to need it; with a few, the panel stays plain.
    const many = projectsCache.length > SEARCH_FROM;
    if (ui.projectsSearch) {
      ui.projectsSearch.closest('.projects-tools').hidden = !many;
      if (!many && projectQuery) { projectQuery = ''; ui.projectsSearch.value = ''; }
    }
    renderAttention();
    if (atHome || !state.project) renderNudge();
    const q = projectQuery.trim().toLowerCase();
    const sig = String(atHome) + '|' + q + '|' + JSON.stringify(projectsCache.map(p => [p.folder, p.name, p.current, p.error || '', projectStanding(p), projectRoute(p), projectEta(p)])) + '|' + JSON.stringify([removedShown, removedProjects.map(p => [p.folder, p.missing])]);
    if (!force && sig === projectsSig) return;
    projectsSig = sig;
    const rows = [];
    // (2026-12-01) like a Mac sidebar: the projects fall into 等你处理 / 在做 / 其他, each a section that folds; headings only show when
    // there is more than one kind, so a short list stays one plain list
    const GROUPS = [['ask', '等你处理'], ['work', '在做'], ['rest', '其他']];
    const groupOf = p => { const k = projectStanding(p).kind; return k === 'ask' ? 'ask' : k === 'work' ? 'work' : 'rest'; };
    const shown = projectsCache.filter(p => !q || p.name.toLowerCase().includes(q) || p.folder.toLowerCase().includes(q));
    const grouped = new Set(shown.map(groupOf)).size > 1;
    const ordered = grouped ? GROUPS.flatMap(([g]) => shown.filter(p => groupOf(p) === g)) : shown;
    let lastGroup = null;
    for (const p of ordered) {
      const g = groupOf(p);
      if (grouped && g !== lastGroup) {
        lastGroup = g;
        const n = ordered.filter(x => groupOf(x) === g).length;
        const head = el('li', 'project-group');
        const fold = el('button', 'project-group-head');
        fold.type = 'button';
        const closed = folded.has(g);
        fold.setAttribute('aria-expanded', String(!closed));
        fold.append(el('span', null, GROUPS.find(x => x[0] === g)[1] + ' · ' + n), el('span', 'project-group-chev', '›'));
        fold.addEventListener('click', () => {
          if (folded.has(g)) folded.delete(g); else folded.add(g);
          rememberText('projects.folded', [...folded].join(','));
          renderProjects(projectsCache, true);
        });
        head.append(fold);
        rows.push(head);
      }
      if (grouped && folded.has(g) && !(p.current && !atHome)) continue;
      const st = projectStanding(p);
      const li = el('li', 'project-row' + (p.current && !atHome ? ' on' : ''));
      li.dataset.folder = p.folder;
      const open = el('button', 'project-open');
      open.type = 'button';
      open.disabled = Boolean(p.brief?.folderMissing);
      open.title = p.folder + '\n' + st.words;
      if (p.current && !atHome) open.setAttribute('aria-current', 'page');
      const dot = el('span', 'project-dot ' + st.kind);
      dot.setAttribute('aria-hidden', 'true');
      const top = el('span', 'project-top');
      top.append(dot, el('span', 'project-name', p.name));
      if (st.waits) top.append(el('span', 'project-count', String(st.waits)));
      // (2026-12-14) working is shown by three little bars rising and falling in turn instead of the words; the words stay for screen readers
      else if (st.kind === 'work') {
        const busy = el('span', 'project-state work project-busy');
        busy.setAttribute('role', 'img'); busy.setAttribute('aria-label', '在干活'); busy.title = '在干活';
        for (let i = 0; i < 3; i++) busy.append(el('i'));
        top.append(busy);
      } else if (st.kind === 'done') top.append(el('span', 'project-state done', '已交付'));
      open.append(top);
      // (2026-12-13, 出发大屏) under the name, the project's line: one stop per floor, the travelled part coloured, the stop being
      // worked on breathing; and one quiet line saying where it is
      const route = projectRoute(p);
      if (route.stops.length) {
        const line = el('span', 'project-route');
        line.setAttribute('aria-hidden', 'true');
        open.style.setProperty('--route-c', route.color);   // the line and the 预计 tag share it
        const fill = el('span', 'project-route-fill');
        fill.style.width = Math.round(route.progress * 100) + '%';
        line.append(el('span', 'project-route-rail'), fill, ...route.stops.map((stop, i) => {
          const n = el('span', 'project-stop ' + stop.state + ' t-' + stop.template);
          n.style.left = (route.stops.length === 1 ? Math.round(route.progress * 100) : i / (route.stops.length - 1) * 100) + '%';
          n.title = stop.name;
          return n;
        }));
        const sub = el('span', 'project-sub');
        const right = el('span', 'project-sub-right');
        if (route.total) right.append(el('span', 'project-sub-count', route.done + ' / ' + route.total));
        const eta = projectEta(p);
        if (eta) {
          const at = el('span', 'project-eta' + (p.brief.eta.paused ? ' paused' : ''), eta.text);
          at.title = eta.title;
          right.append(at);
          open.title += '\n' + eta.title;
        }
        sub.append(el('span', 'project-sub-where', route.where), right);
        open.append(line, sub);
        li.classList.add('has-route');
      }
      open.setAttribute('aria-label', p.name + '，' + st.words);
      open.addEventListener('click', () => goTo(p.folder));
      li.append(open);
      if (!top.querySelector('.project-state, .project-count')) li.classList.add('bare');
      window.ProjectShelf.dress(li, p, { remove: (folder, stop) => api.removeProject(folder, stop) });
      if (p.error) li.append(el('span', 'error', p.error));
      rows.push(li);
    }
    const listed = rows.length;
    if (removedProjects.length && !q) rows.push(...window.ProjectShelf.section(removedProjects, { open: removedShown, restore: putBack,
      toggle: () => { removedShown = !removedShown; renderProjects(projectsCache, true); ui.projectsList.querySelector('.shelf-group .project-group-head')?.focus({ preventScroll: true }); } }));
    ui.projectsList.replaceChildren(...rows);
    if (projectsCache.length === 0) {
      ui.projectsEmpty.textContent = '还没有项目。在首页说说你的想法，聊清楚了我帮你建一个。';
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
    if (here) goHome();
    if (state.project?.folder === what.folder) await refresh();
    await loadProjects();
    lastSeen.delete(what.folder);   // goHome kept a copy of the page it left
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
  async function loadProjects({ after = null } = {}) {
    const seq = ++projectRead;
    try {
      const result = await api.listProjects(true);
      if (after) await after;
      if (seq !== projectRead) return;
      district = result.district;
      removedProjects = result.removed || [];
      if (projectHub?.messages?.some(x => x.needs)) renderProjectHub();   // a card answered elsewhere folds
      renderProjects(result.projects); ui.projectsError.textContent = ''; window.WorksPage.refresh(); teamView?.refresh();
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

  const seenMessages = new Set();   // only a message that is new rises in; redrawing the list must not replay it (no flicker)
  function renderMessages(items) {
    // (2026-12-11) what is said to a floor is in the project's one chat room now (renderProjectHub), not under its requests
    const sig = JSON.stringify([items.map(i => [i.id, i.text, i.plain, i.outline, i.work, (floorOf.get(i.id) || {}).research ? floorOf.get(i.id).research[i.id] : null])]);
    if (sig === messagesSig) return;
    messagesSig = sig;
    const checklist = $('request-list');
    checklist.hidden = !items.length;
    if (checklistFolder !== state.project?.folder) checklist.open = false;
    checklistFolder = state.project?.folder;
    checklist.querySelector('summary').textContent = '需求清单 · ' + items.length;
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
      const fl = floorOf.get(item.id);
      const rs = fl && fl.template === 'research' && fl.research ? fl.research[item.id] : null;
      if (fl?.seed === item.id && fl.state === 'shell') {
        planRow.append(el('span', 'note', '下层交付后自动开始'));
        li.append(el('div', 'text', item.text), el('div', 'state', fl.name), planRow); return li;
      }
      if (fl?.template === 'survey' || fl?.template === 'writing') {
        const go = el('button', 'secondary small', '查看' + fl.templateName);
        go.addEventListener('click', () => openOutline(item)); planRow.append(go);
        li.append(el('div', 'text', item.text), el('div', 'state', fl.name), planRow); return li;
      }
      if (rs) {   // a research request: how its experiments stand, not an outline
        const rsLabel = rs.status === 'done' ? '做完了，看实验 ✓' : rs.ask ? '等你：' + (rs.ask.kind === 'roadmap' ? (rs.ethics === 'judging' ? '马上问你要不要批件' : rs.ethics ? '说一下数据来源和批件' : '确认路线图') : rs.ask.kind === 'paid' ? '同意开跑' : rs.ask.kind === 'choose' ? '选下一轮' : '看一下')
          : rs.running ? (rs.step === 'run' ? '训练在跑 · 查看' : '在做 · 查看') : rs.rounds ? '做了 ' + rs.rounds + ' 轮 · 查看' : '查看';
        const rb = el('button', (rs.ask ? 'primary small' : 'secondary small') + (rs.status === 'done' ? ' finished' : ''), rsLabel);
        rb.addEventListener('click', () => openOutline(item));
        planRow.append(rb);
        li.append(el('div', 'text', item.text), el('div', 'state', fl.name + ' · 研究实验'), planRow);
        return li;
      }
      const button = el('button', (o.versions ? 'secondary small' : 'primary small') + (w && w.finished ? ' finished' : ''), label);
      button.addEventListener('click', () => openOutline(item, !item.planning && !w && !o.versions && !o.approved));
      planRow.append(button);
      if (w && w.finished) {   // what was made, where it is: the project folder, and the work copy it was made in
        planRow.append(link('打开项目文件夹', () => openProjectFolder(state.project.folder, item.id, 'project', ui.error)),
          link('打开做好的文件（工作副本）', () => openProjectFolder(state.project.folder, item.id, 'work', ui.error)));
      }
      li.append(el('div', 'text', item.text), el('div', 'state', item.plain), planRow);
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
    openBoard();
    requestAnimationFrame(() => stageBoard?.openFloor(id));
  }

  // The floors of the open project; with more than one floor, the requests shown are those of the picked floor.
  var roomRefreshSeq = 0;
  async function loadFloors({ hub = false } = {}) {
    const folder = state.project?.folder;
    const seq = roomRefreshSeq = (roomRefreshSeq || 0) + 1;
    let result, room, nextHub;
    try {
      [result, room, nextHub] = folder ? await Promise.all([api.listFloors(), api.roomPage?.(folder, { limit: 60 }).catch(() => null),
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
    if (room && projectHub?.folder === folder && (room.version || 0) >= (projectHub.room?.version || 0)) projectHub.room = room;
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
    const now = JSON.stringify([folder, selectedFloor, state, stageItems, floorsData, projectHub], (k, v) => (k === 'since' || k === 'changed' ? undefined : v)), same = now === seenDrawn;
    seenDrawn = seenNow ? now : null;
    if (same) return;
    renderFloors();   // the conversation too
    if (!state.project) renderProjectHub();   // no project: only takes it away
    renderProfessionalSettings();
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
    if (!id) { hubOpen = true; hubTab = 'chat'; }
    renderFloors();
    messagesSig = null;
    if (lastItems) renderMessages(floorItems(lastItems));
  }
  // 2026-12-17: the room has no head any more — the top bar already names the project, and who is in the room is the row of @
  // chips over the box (room.js chips, which also carry the 等你 dot and a running swarm's count).
  function renderFloorNav() {
    const nav = ui.floorNav;
    if (!nav) return;
    show(nav, false);
    nav.replaceChildren();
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
    if (ui.emptyQuick) { ui.emptyQuick.replaceChildren(); show(ui.emptyQuick, false); }
    const box = $('say-ideas');
    if (!box) return;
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
  // ---- 白板（2026-12-11 用户：做一个入口，一点开可以自由放大；2026-12-23「只留白板」，现场侧栏已去掉）：右下角圆按钮点开（board.js） ----
  // (2026-12-16 用户：「主区和白板是不是重复了」) one 白板: the side panel's lanes with the pinned cards under them. 「铺满」 lifts that
  // same board over the whole window and puts it back when it closes.
  let boardHome = null;
  const boardFull = $('board-full');
  // (2026-12-17 用户：「白板……可以不做成侧栏，做成一个悬浮窗一类的，点击就会浮现，当然需要一个动画过渡」) the 白板 floats: a round button
  // (#board-fab) brings it up as a window over the chat, growing out of the button on a spring (a circle opening out of it, the
  // window settling from a little smaller); a second click, Esc or its × takes it back into the button, quicker. Its bar drags it.
  const boardFab = $('board-fab');
  function fabSet(open) { if (boardFab) { boardFab.classList.toggle('is-open', open); boardFab.setAttribute('aria-expanded', String(open)); } }
  function morph(open) {
    const from = boardEntry()?.getBoundingClientRect(), box = boardFull.getBoundingClientRect();
    if (!from || !from.width || window.Motion?.calm()) return null;
    const x = Math.round(from.left + from.width / 2 - box.left), y = Math.round(from.top + from.height / 2 - box.top);
    const r0 = 'circle(' + Math.round(from.width / 2) + 'px at ' + x + 'px ' + y + 'px)', r1 = 'circle(' + Math.round(Math.hypot(box.width, box.height) + 40) + 'px at ' + x + 'px ' + y + 'px)';
    boardFull.style.transformOrigin = x + 'px ' + y + 'px';
    const frames = [{ clipPath: r0, transform: 'scale(.86)', opacity: 0.4 }, { clipPath: r1, transform: 'scale(1)', opacity: 1 }];
    return boardFull.animate(open ? frames : frames.slice().reverse(), open
      ? { duration: window.Motion?.ms('slow', 1.35) || 540, easing: 'cubic-bezier(.2, 1.12, .32, 1)' }
      : { duration: window.Motion?.ms('exit', 1.1) || 280, easing: window.Motion?.ease('in') || 'ease-in' });
  }
  function openBoard() {
    if (!boardFull || !state.project) return;
    if (!boardFull.hidden) { stageBoard?.focus(); return; }
    const host = stageMapHost();
    if (host.parentNode !== $('board-slot')) { boardHome = host.parentNode; $('board-slot').replaceChildren(host); }
    boardFull.hidden = false;
    fabSet(true);
    setBoardMode(false);
    renderBoard();
    // (15th CartPole run) minutes after the writing floor delivered, the board still read 「17 / 20 步做完」 until a chat line reloaded
    // the floors: a change that came while a request's page was open (or from home) was never loaded. Opening the board loads them again.
    if (!atHome) void loadFloors();
    requestAnimationFrame(() => stageBoard?.fit());
    morph(true);
    stageBoard?.focus();
  }
  let teamView, teamFolder, showTeam = false, teamTimer, teamSeq = 0, teamBusy = 0, teamAgain = false;
  function setBoardMode(team) {
    showTeam = team;
    $('board-team').setAttribute('aria-pressed', String(team));
    const look = stageBoard?.look || boardLook();
    $('board-notes').setAttribute('aria-pressed', String(!team && look !== 'web'));
    $('board-web').setAttribute('aria-pressed', String(!team && look === 'web'));
    $('board-slot').hidden = team;
    $('board-collaboration').hidden = !team;
    $('board-hint').textContent = team ? '点任务查看步骤、分工和交接' : '';
    boardFull.classList.toggle('show-team', team);
    if (team) void loadTeam();
    else { teamView?.stop(); teamSeq++; }
  }
  $('board-team')?.addEventListener('click', () => setBoardMode(true));
  // 剖面 or 蛛网 (2026-12-22): two drawings of the same floors, the last one picked is kept
  const boardLook = () => { try { return localStorage.getItem('board.look') === 'web' ? 'web' : 'tower'; } catch { return 'tower'; } };
  function setBoardLook(look) {
    try { localStorage.setItem('board.look', look); } catch { /* private mode */ }
    const turned = showTeam && stageBoard?.look !== look;   // drawn while it could not be seen: fitted once it can (your own zoom stays)
    stageBoard?.setLook(look);
    setBoardMode(false);
    if (turned) requestAnimationFrame(() => stageBoard?.fit());
  }
  $('board-notes')?.addEventListener('click', () => setBoardLook('tower'));
  $('board-web')?.addEventListener('click', () => setBoardLook('web'));
  // What waits for the person on one task of the 蜂群协作 board: the same cards as the home page and the island (pending-cards.js), answered the same way
  function teamCards(floor, request) {
    const city = projectsCache.find(p => p.folder === state.project?.folder)?.cityId;
    if (!city) return [];
    const mine = (district.here || []).filter(c => {
      if (c.project !== city) return false;
      const it = district.items.find(x => x.id === c.id);
      return c.request ? c.request === request || it?.requests?.includes(request) : Boolean(it?.floor) && it.floor === floor;
    });
    const stopped = heldWorks().filter(x => x.request === request).map(x => ({ id: 'held:' + request, kind: 'held', request, project: city, question: '这件停着，要接着做吗？', where: x.name,
      options: [{ label: '继续', consequence: '从停下的地方接着做。', act: { do: 'go-on' } }], recommended: 0, why: '' }));
    return [...mine, ...stopped];
  }
  async function pickTeamCard(c, i, reason) {
    const how = await decideHome(c, i, reason);
    if (how === 'open') closeBoard();
    return how;
  }
  async function loadTeam() {
    const folder = state.project?.folder, seq = ++teamSeq;
    if (!folder || !showTeam) return;
    const host = $('board-collaboration');
    if (teamFolder !== folder) {
      teamView?.stop();
      teamFolder = folder;
      teamView = null;
      host.replaceChildren(el('p', 'co-meta', '正在读取任务分工…'));
    }
    if (!teamView) teamView = window.Collaboration.mount(host, {
      nameOf, samples: api.modelSamples, open: id => { closeBoard(); void openById(id); },
      cards: teamCards, onPick: pickTeamCard, notify: showToast,
      onDrop: async (request, lane) => { await api.dropLane(request, lane); await loadTeam(); },
      rate: async (request, key, vote) => {
        try { await api.rateResearch(request, key, vote); }
        catch (error) { showToast(plainError(error)); }
        await loadTeam();
      },
    });
    teamBusy++;
    try {
      const result = await api.listFloors(true);
      if (seq !== teamSeq || folder !== state.project?.folder) return;
      teamView.update(folder, result.floors, backstage.folder === folder ? backstage.threads : [], state.personalRouting);
      $('board-hint').textContent = '点任务查看步骤、分工和交接';
    } catch (error) {
      if (seq === teamSeq) $('board-hint').textContent = '未能刷新，点「蜂群协作」重试';
    } finally {
      teamBusy--;
      if (!teamBusy && teamAgain) { teamAgain = false; teamSoon(); }
    }
  }
  // What changed while a reading is under way is read right after it. A second reading beside it would throw the first one away, and
  // with changes coming faster than a reading takes, none was ever shown (2026-12-24).
  function teamSoon() {
    if (!showTeam || boardFull.hidden || teamTimer) return;
    if (teamBusy) { teamAgain = true; return; }
    teamTimer = setTimeout(() => { teamTimer = null; if (!boardFull.hidden) void loadTeam(); }, 250);
  }
  // 「board:changed」 says an AI was sent out or came back; a floor's own step (a search lane handed in, reading, judging) comes as
  // 「floors:changed」 or 「research:changed」, a module's as a work event
  const teamChanged = message => { if (!message?.folder || message.folder === state.project?.folder) teamSoon(); };
  api.onBoardChanged?.(teamChanged);
  function closeBoard() {
    if (!boardFull || boardFull.hidden) return;
    showTeam = false;
    teamView?.stop();
    teamSeq++;
    fabSet(false);
    const done = () => {
      boardFull.hidden = true;
      stageBoard?.shut();
      // back into the side panel, if it still shows the 白板 (else it waits there until the 白板 tab draws it again)
      const host = stageMapNode;
      if (host && boardHome?.isConnected && boardHome.classList.contains('map-body')) { boardHome.replaceChildren(host); requestAnimationFrame(() => stageBoard?.fit()); }
      else host?.remove();
      boardHome = null;
      renderBoard();
      boardEntry()?.focus({ preventScroll: true });
    };
    const a = morph(false);
    if (a) a.onfinish = done; else done();
  }
  if (boardFab) window.BoardDock?.mount({ button: boardFab, beside: $('rank-open'), boxes: [$('assistant-form'), $('composer')], watch: [$('home'), $('chat')] });
  boardFab?.addEventListener('click', () => (boardFull && !boardFull.hidden ? closeBoard() : openBoard()));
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
  $('board-in')?.addEventListener('click', () => stageBoard?.zoomBy(1.2));
  $('board-out')?.addEventListener('click', () => stageBoard?.zoomBy(1 / 1.2));
  $('board-zoom')?.addEventListener('click', () => stageBoard?.zoomTo(1));
  $('board-fit')?.addEventListener('click', () => stageBoard?.fit());
  boardFull?.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); closeBoard(); } });
  // the side panel's 白板 (stage.js 'map' view): the one board, moved into the panel when that view is up
  let stageBoard = null, stageMapNode = null;
  function stageMapHost() {
    if (!stageMapNode) {
      stageMapNode = el('div', 'stage-map');
      // a small dock in the map's corner: smaller, larger, all of it, the whole window (with the pinned cards)
      const dock = el('div', 'stage-map-dock');
      for (const [word, label, go] of [['−', '缩小', () => stageBoard?.zoomBy(1 / 1.2)], ['＋', '放大', () => stageBoard?.zoomBy(1.2)],
        ['全部看见', '全部看见', () => stageBoard?.fit()], ['铺满', '铺满窗口，还能摆钉上来的卡片', openBoard]]) {
        const b = el('button', 'stage-map-act', word);
        b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
        if (go === openBoard) { b.id = 'stage-map-full'; const n = el('span', 'side-tab-count'); n.id = 'stage-map-count'; n.hidden = true; b.append(n); }
        b.addEventListener('click', go);
        dock.append(b);
      }
      stageMapNode.append(dock);
      stageBoard = window.Board.mount(stageMapNode, { mapOnly: true, withPins: true, web: true, look: boardLook(), onRequest: showRequest, onSwarm: setSwarmCount,
        onZoom: z => { const b = $('board-zoom'); if (b) b.textContent = Math.round(z * 100) + '%'; },
        // a pinned card's 「在聊天里看」: the board (if over the window) closes and the chat scrolls to the message
        onOpen: item => {
          closeBoard();
          const n = item.ref && ui.projectHub.querySelector('[data-id="' + CSS.escape(item.ref) + '"]');
          if (!n) { showToast('聊天里已经找不到这一条了'); return; }
          n.scrollIntoView({ block: 'center', behavior: window.Motion?.calm() ? 'auto' : 'smooth' });
          n.classList.remove('room-flash'); void n.offsetWidth; n.classList.add('room-flash');
        },
        // 详情「给这一步换模型」: the chat box gets 「@层 /model 模块2 」 and the command picker goes on from there
        onCommand: text => { closeBoard(); ui.input.value = text; ui.input.focus(); ui.input.setSelectionRange(text.length, text.length); ui.input.dispatchEvent(new Event('input', { bubbles: true })); } });
    }
    return stageMapNode;
  }
  // a step's request in the chat (the 白板 详情「在聊天里看」, what a click on the old step checklist did); not drawn there: its own view
  function showRequest(request) {
    if (stageMapNode && boardFull && !boardFull.hidden) closeBoard();
    if (ui.messages.querySelector('[data-id="' + CSS.escape(request) + '"]')) $('request-list').open = true;
    if (!window.FloorSteps?.jump?.(request, stageMapNode || document.createElement('div'))) void openById(request);
  }
  // where the full-window 白板 opens from and pinned cards fly to: the round button, or the main area's 「铺满」
  const boardEntry = () => { const f = $('board-fab'); if (f && !f.hidden && f.getClientRects().length) return f; const m = $('stage-map-full'); return m && m.isConnected && m.offsetParent ? m : null; };
  // what the board is fed: one copy for the computer and the phone (renderer/board-feed.js)
  function boardFloors() {
    const floors = (floorsData.floors || []).filter(f => !f.virtual);
    return { floors, live: window.BoardFeed.live(floors, { tone: floorNavTone, swarmBadge: sv => window.FloorSteps?.swarmBadge?.(sv) || '', token: f => window.Room?.floorToken?.(f) || '' }) };
  }
  function renderBoard() {
    if ((!state.project || (showTeam && teamFolder !== state.project.folder)) && boardFull && !boardFull.hidden) { showTeam = false; teamView?.stop(); teamSeq++; fabSet(false); boardFull.hidden = true; stageMapNode?.remove(); boardHome = null; }
    if (boardFab && !state.project) boardFab.hidden = true;
    if (!window.Board || !state.project) return;
    stageMapHost();
    // each floor's step list (floor-steps.js), modules / chapters / research steps, their tags and the swarm
    stageBoard.update(state.project.folder, { floors: boardFloors().live, root: { name: state.project.name || '', ...(Array.isArray(floorsData.asked) && floorsData.asked.length ? { decisions: floorsData.asked } : {}) } });
    if (boardFab) boardFab.hidden = !boardFloors().live.some(f => f.steps);   // the round button: once some floor has steps to draw
    for (const count of [$('stage-map-count'), $('board-fab-count')]) if (count) { const n = stageBoard.pins.length; count.hidden = !n; count.textContent = String(n); }
  }
  // 钉到白板: a small card flies from the message to the 白板 tab and lands there
  function pinToBoard(node, item) {
    if (!stageBoard) renderBoard();
    if (!stageBoard) return;
    stageBoard.pin(item);
    renderBoard();
    const tab = boardEntry(), from = node.getBoundingClientRect(), to = tab?.getBoundingClientRect();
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
      const on = Boolean(stageBoard?.has('msg:' + node.dataset.id));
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
    projectFiles?.render();
    const slot = $('floors-slot');
    renderFloorNav();
    if (!window.FloorsView || !state.project) { show(slot, false); renderSides(); return; }
    floorNote = ui.floorNote;
    if (!floorsView) {
      floorsView = window.FloorsView.mount(slot, {
        onInventory: async(action,input)=>{const result=await api.takeover(action,input);if(action==='confirm') await loadFloors();return result;},
        onTopic: async (action, input) => { const result = await api.researchTopic(action, input); if (action === 'confirm') { selectedFloor = result.floors[0]; await loadFloors(); await refresh(); } return result; },
        onShown: () => requestAnimationFrame(() => slot.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' })),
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
    renderTeamCard();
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
  const ticketWords = { asked: '已递出', accepted: '在办', running: '在办', working: '在办', waiting: '在等', done: '办完了', declined: '没接' };
  const floorAnswered = new Map();   // a floor's card answered here: which option, until the floor's own data moves on
  var roomHistory;
  function roomHistoryFor() {
    const folder = state.project?.folder;
    if (!roomHistory || roomHistory.folder !== folder) roomHistory = { folder, entries: [], before: null, hasMore: false, loaded: false, busy: false, version: 0, refreshTried: null, refreshing: false, error: '' };
    return roomHistory;
  }
  function refreshRoomHistory(h) {
    const version = projectHub?.room?.version;
    if (!api.roomPage || !h.loaded || !h.entries.length || h.busy || h.refreshing || !Number.isSafeInteger(version) || h.version === version || h.refreshTried === version) return;
    h.refreshing = true; h.refreshTried = version;
    const valid = () => h === roomHistory && h.folder === state.project?.folder && version === projectHub?.room?.version && !h.busy;
    window.RoomRecords.refresh(h.entries, options => api.roomPage(h.folder, options), valid).then(rows => {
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
    if (projectHub?.folder !== state.project?.folder) return [];
    const h = roomHistoryFor();
    refreshRoomHistory(h);
    return window.RoomRecords.merge(h.entries, projectHub?.room?.entries);
  }
  async function loadOlderRoom() {
    const h = roomHistoryFor(), folder = h.folder;
    if (!folder || h.busy || !api.roomPage) return;
    const before = h.loaded ? h.before : projectHub?.room?.before;
    if (!before) return;
    if (h.entries.length >= window.RoomRecords.LIMIT - 200) { h.error = '这一页消息已经很多了，请重新打开项目再查看近期对话'; renderProjectHub(); return; }
    h.busy = true; h.error = ''; renderProjectHub();
    const height = ui.chatScroll.scrollHeight, top = ui.chatScroll.scrollTop;
    try {
      const page = await api.roomPage(folder, { before, limit: 100 });
      if (h !== roomHistory || folder !== state.project?.folder) return;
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
    line.append(el('span', 'room-bs-tag', t.kind === 'ask' ? '互问' : '幕后'), el('span', 'room-bs-floor t-' + (f.template || 'build'), f.level ? f.level + 'F' : f.name),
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
  function roundReportCard(m, f) {
    const rep = m.report, now = rep.points.at(-1), unit = rep.metric?.unit;
    const card = el('div', 'rep-card round t-' + (f.template || 'research') + (rep.tone ? ' k-' + rep.tone : ''));
    const head = el('div', 'rep-head');
    head.append(el('em', null, String(Number(now.value.toPrecision(4))) + (unit ? ' ' + unit : '')), el('span', null, (rep.round ? '第 ' + rep.round + ' 轮' : '基线') + ' · ' + (rep.metric?.label || '主指标')));
    card.append(head);
    const viz = window.Room.spark?.(rep, m.id, text => addChatDraft(text, f, card));
    if (viz) card.append(viz);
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
    if (projectDraft && projectDraft.floor === f.id && projectDraft.folder === state.project.folder && window.AnswerView.get('drafting@side')) list.append(projectDraftBubble('@side'));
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
    const said = Math.max(0, ...[...roomRecords(), ...(projectHub?.messages || [])].filter(x => x.role === 'user').map(x => window.TalkBreak.timeOf(x) || 0));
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
      box.append(el('span', 'room-handoff-tag', '层间递单 · 不用你管'),
        el('span', 'room-handoff-text', (from ? window.Room.floorLabel(from) + ' → ' : '') + window.Room.floorLabel(f) + '：' + String(t.text || '').split('\n')[0]),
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
      if (window.Neighborhood?.decisionRow) box.append(window.Neighborhood.decisionRow(it, decideOnBoard));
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
      else if (a.do === 'team') { teamFolded = false; remember('team.folded', false); renderTeamCard(); ui.teamCard.scrollIntoView?.({ block: 'nearest' }); }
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
    card.append(row('每月花钱上限', money, el('span', 'note', '元，按量付费的 AI 和租机器才算')));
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
      if (amount && !(Number(amount) >= 0)) { hubError = '花钱上限请填数字，或者留空'; renderProjectHub(); return; }
      actingOn.add(m.id); hubError = ''; renderProjectHub();
      try {
        const r = await api.assistantPrep(m.id, { paper: pick.paper, floors: [...pick.floors], hands: pick.hands, dispatch: pick.dispatch, budget: amount ? Number(amount) : null, github: pick.github && Boolean(ghProject?.login) });
        if (r?.state) state = r.state;
        prepDrafts.delete(m.id);
        renderAutopilot(); await loadFloors(); await loadRepoStrip?.(); await refresh();
      } catch (error) { hubError = plainError(error); }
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
          if (t.needsUser && window.Neighborhood?.decisionRow) {
            const item = { kind: 'ticket', project: curCity, floor: t.to, ticket: t.id, needsDetail: Boolean(t.needsDetail), needsMaterial: Boolean(t.needsMaterial) };
            row.append(window.Neighborhood.decisionRow(item, async (it, value) => {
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
          const sum = el('summary');
          const badgeText = needsReview ? '等你核对' : c.reviewer ? '已复核' : c.body ? '待独立复核' : '待写作';
          const badgeCls = needsReview ? 'doc-badge warn' : c.reviewer ? 'doc-badge ok' : 'doc-badge';
          sum.append(el('span', 'doc-section-title', c.title), el('span', badgeCls, badgeText));
          row.append(sum);
          const body = el('div', 'doc-section-body');
          if (c.existing && !c.body) body.append(el('p', 'note', '接手前已有初稿 · ' + c.existing.path));
          if (c.body) body.append(el('p', 'document-text', spellFacts(c.body, d.paper.evidence, c.factStyle)));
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
        const files = [];
        const wrap = d.error ? el('section', 'card') : el('details', 'doc-revise');
        if (d.error) wrap.append(el('div', 'tag', '补充资料后重跑'));
        else wrap.append(el('summary', '', '补充资料或提意见重做这一版'));
        const bodyBox = el('div', 'material-supply');
        const noteTa = el('textarea');
        noteTa.rows = 2;
        noteTa.maxLength = 2000;
        noteTa.placeholder = '输入需要参考的出处链接、补充背景或修改要求……';
        noteTa.setAttribute('aria-label', '给当前文档补充资料或要求');
        const chipsRow = el('div', 'material-files');
        const submitBtn = docAct(d.status === 'done' ? '带着新资料重做' : '带着补充继续这一步', 'secondary', 'supply', () => ({ note: noteTa.value, files: [...files] }));
        submitBtn.disabled = true;
        const syncDocSupply = () => { submitBtn.disabled = docBusy || (!noteTa.value.trim() && !files.length); };
        const drawDocChips = () => {
          chipsRow.replaceChildren(...files.map((rel, i) => {
            const chip = el('span', 'material-chip', rel);
            const del = button('', 'chip-x', () => { files.splice(i, 1); drawDocChips(); syncDocSupply(); });
            del.append(ico('x', '×'));
            del.setAttribute('aria-label', '移除 ' + rel);
            chip.append(del);
            return chip;
          }));
        };
        noteTa.addEventListener('input', syncDocSupply);
        const sActs = el('div', 'doc-actions');
        if (api.importFloorMaterial) {
          sActs.append(button('导入本地资料（PDF/文档/数据）', 'link', async () => {
            try {
              const res = await api.importFloorMaterial();
              if (res?.note) showToast(res.note);
              if (res && !res.canceled && res.relPath && !files.includes(res.relPath)) {
                files.push(res.relPath);
                drawDocChips();
                syncDocSupply();
              }
            } catch (e) { showToast(plainError(e)); }
          }));
        }
        sActs.append(submitBtn);
        bodyBox.append(noteTa, chipsRow, sActs);
        wrap.append(bodyBox);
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
    ++openOutlineSeq;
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

  // ---- ① which AI services ---------------------------------------------------------------------------------------------------
  function renderChoices() {
    const have = chosen();
    const open = editing || have.length === 0;
    show(ui.editor, open);
    show(ui.summary, !open);
    ui.summaryText.textContent = '你有：' + have.map(p => p.name).join('、');
    ui.choices.replaceChildren(...state.providers.map(p => {
      const checked = providerEdits.get(p.id) ?? p.chosen;
      const label = el('label', 'choice' + (checked ? ' on' : ''));
      label.dataset.id = p.id;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.addEventListener('change', () => {
        editing = true;
        providerEdits.set(p.id, box.checked);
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
    return state.providers.every(p => !providerEdits.has(p.id) || providerEdits.get(p.id) === p.chosen);
  }

  ui.editChoices.addEventListener('click', () => { editing = true; renderChoices(); });
  ui.saveChoices.addEventListener('click', async () => {
    await loadingProviderChoices;   // include saved choices even if the user clicks before the opening IPC reply
    const selected = state.providers.filter(p => providerEdits.get(p.id) ?? p.chosen).map(p => p.id);
    state = await api.chooseProviders(selected);
    providerEdits.clear();
    editing = false;
    renderAll();
    await lookForPrograms();
    state = await api.state();   // a default job whose program turned out missing has moved to the next recommendation
    renderAll();
  });

  // Looks for the programs of the chosen services. Two looks can overlap (the drawer opening, then a choice saved), and the earlier
  // one may answer last with a list that lacks the service just added: only the latest look counts. null: a newer one is on its way.
  let looks = 0;
  async function lookForPrograms() {
    const look = ++looks, found = await api.detectProviders();
    if (look !== looks) return null;
    detected = found;
    return found;
  }

  // ---- ② connect -------------------------------------------------------------------------------------------------------------
  const directPanel = $('direct-api');
  const directProtocol = $('direct-protocol');
  const directKey = $('direct-key');
  const directPrices = ['input', 'output', 'cached', 'cacheWrite'];
  function directHints() {
    const [url, model] = {
      chat: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
      responses: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
      anthropic: ['https://api.anthropic.com/v1', 'claude-sonnet-4-6'],
      gemini: ['https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash'],
    }[directProtocol.value];
    $('direct-url').placeholder = url;
    $('direct-model').placeholder = model;
  }
  directProtocol.addEventListener('change', () => {
    directKey.value = $('direct-url').value = $('direct-model').value = '';
    for (const key of directPrices) $('direct-' + key).value = '';
    directHints();
  });
  directPanel.addEventListener('toggle', () => {
    directKey.value = '';
    if (!directPanel.open) return;
    const saved = state.directApi;
    directProtocol.value = saved?.protocol || 'responses';
    $('direct-url').value = saved?.baseUrl || '';
    $('direct-model').value = saved?.model || '';
    for (const key of directPrices) $('direct-' + key).value = saved?.prices?.[key] ?? '';
    directHints();
    $('direct-message').textContent = state.keychain ? '' : '系统钥匙串不可用，无法安全保存 Key。';
    $('direct-form').querySelector('button').disabled = !state.keychain;
  });
  function configureDirect() {
    directPanel.open = true;
    directPanel.scrollIntoView({ block: 'nearest' });
    directProtocol.focus();
  }
  $('direct-start').addEventListener('click', () => { openHelpers(); configureDirect(); });
  $('direct-form').addEventListener('submit', async event => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button');
    const config = { protocol: directProtocol.value, baseUrl: $('direct-url').value.trim(), model: $('direct-model').value.trim() };
    const prices = {};
    for (const key of directPrices) {
      const field = $('direct-' + key);
      if (field.value !== '') prices[key] = field.valueAsNumber;
    }
    if (Object.keys(prices).length) config.prices = prices;
    submit.disabled = true;
    try {
      const saving = api.saveKey('openai-compat', directKey.value, config);
      directKey.value = '';
      state = await saving;
      directPanel.open = false;
      providerEdits.delete('openai-compat');
      if (!providerEdits.size) editing = false;
      renderAll();
      showToast('已启用 API 直连，首次调用时验证 Key');
    } catch (error) { $('direct-message').textContent = plainError(error); }
    finally { directKey.value = ''; submit.disabled = !state.keychain; }
  });

  function statusOf(p) {
    if (p.method === 'http') return { installed: true, text: p.ready ? '已配置' : '待填写 Key', cls: p.ready ? 'ok' : 'wait' };
    const d = detected && detected.providers.find(x => x.id === p.id);
    if (!d) return { text: '检查中…', cls: 'off' };
    const u = updating.get(p.id);
    if (u && u.status === 'queued') return { text: '排队中', cls: 'wait', installed: d.installed, busy: true };
    if (u && u.status === 'running') return { text: { install: '安装中', reinstall: '重装中' }[u.kind] || '更新中', cls: 'wait', installed: d.installed, busy: true };
    // Signed in (its quota reads) but the program was not found: it is on this computer somewhere the app did not look, so say that
    // instead of "未安装" next to a live quota.
    const q = liveQuota.get(p.id);
    if (!d.installed && p.ready && q && q.status === 'ok') return { text: '没找到程序', cls: 'wait', installed: false, missing: true };
    if (!d.installed) return { text: '未安装', cls: 'off', installed: false };
    // There, but it cannot start (an install or update cut off half way): the one thing to do is put it back.
    if (d.broken) return { text: '打不开', cls: 'wait', installed: true, broken: true };
    if (d.outdated) return { text: '版本过旧', cls: 'wait', installed: true, outdated: true };
    if (!p.ready) return { text: p.method === 'apikey' ? '待填写 Key' : '待登录', cls: 'wait', installed: true };
    return { text: '已连接', cls: 'ok', installed: true };
  }

  function button(label, cls, onClick, disabled = false) {
    const b = el('button', cls + ' small', label);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  // ---- what is left of each subscription (quota.js in the main process) ----------------------------------------------------------
  const LIVE_QUOTA = new Set(['claude', 'codex', 'antigravity']);
  const liveQuota = new Map();      // provider → last result
  const quotaLoading = new Set();

  function resetText(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return '今天 ' + hm + ' 恢复';
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return '明天 ' + hm + ' 恢复';
    if (ms - now.getTime() < 6 * 24 * 3600 * 1000) return '周' + '日一二三四五六'[d.getDay()] + ' ' + hm + ' 恢复';
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日恢复';
  }

  function quotaView(q) {
    const box = el('div', 'meters');
    if (q.status !== 'ok') { box.append(el('div', 'note', q.message || '暂时读不到剩余额度')); return box; }
    if (q.plan) box.append(el('div', 'meters-plan', '套餐：' + q.plan));
    const pools = [...new Set(q.windows.map(w => w.group).filter(Boolean))];   // same colours as the circles of the ring
    for (const w of byGroupThenLength(q.windows)) {
      const left = 100 - w.usedPercent;
      const row = el('div', 'meter' + levelOf(left));
      const head = el('div', 'meter-head');
      const label = el('span', 'meter-label', w.label);
      label.title = w.label;   // a long Antigravity pool name is cut short; the whole name shows on hover
      const at = pools.indexOf(w.group);
      if (at >= 0 && at < 4) label.prepend(el('span', 'pool-key pool-' + (at + 1)));
      head.append(label, el('span', 'meter-left', '剩 ' + left + '%'));
      const bar = el('div', 'meter-bar');
      const fill = el('span', 'meter-fill');
      fill.style.width = left + '%';
      bar.append(fill);
      row.append(head, bar);
      if (w.resetsAt) row.append(el('div', 'meter-reset', resetText(w.resetsAt)));
      box.append(row);
    }
    return box;
  }

  function levelOf(left) { return left <= 10 ? ' low' : left <= 30 ? ' mid' : ''; }

  async function loadQuota(id, force) {
    if (quotaLoading.has(id)) return;
    quotaLoading.add(id);
    const place = () => $('cost-providers').querySelector('[data-id="' + id + '"] .meters');
    if (force && place()) place().replaceWith(el('div', 'meters note', '正在读取剩余额度……'));
    let q;
    try { q = await api.liveQuota(id, force); } catch (error) { q = { status: 'error', message: plainError(error) }; }
    quotaLoading.delete(id);
    if (!q) return;
    liveQuota.set(id, q);
    const shown = place();
    if (shown) shown.replaceWith(quotaView(q));
    else if (q.status === 'ok') renderHelpers();   // a program not found but signed in: its card now says so (statusOf)
    renderRings();
  }

  // ---- the rings under the message box: one per connected AI with a quota, showing its tightest window ------------------------
  const RING_R = 9;
  const RING_C = 2 * Math.PI * RING_R;
  const RING_SVG_NS = 'http://www.w3.org/2000/svg';

  function ringSvg(tag, attrs) {
    const e = document.createElementNS(RING_SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  }

  function ringProviders() {
    return (state && state.providers || []).filter(p => p.ready && LIVE_QUOTA.has(p.id));
  }

  // One ring per AI; an AI whose quota comes in separate pools (Antigravity: one per group of models) gets one ring per pool.
  function ringsOf(p, q) {
    const short = p.name.replace(/（.*）$/, '');
    if (q.status !== 'ok' || !q.windows.length) return [{ id: p.id, name: short, who: short, windows: [], message: q.message }];
    const groups = new Map();
    for (const w of q.windows) {
      const key = w.group || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }
    if (groups.size === 1 && groups.has('')) return [{ id: p.id, name: short, who: short, windows: q.windows }];
    // Separate pools: one ring with a circle of its own colour per pool, inside one another.
    const pools = [...groups].map(([group, windows]) => ({ name: group || short, windows }));
    return [{ id: p.id, name: short, who: short, windows: q.windows, pools }];
  }

  function tightest(windows) { return windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)); }

  // 5 hours first, then the week, then anything longer or per model (the order the user reads them in).
  function lengthRank(label) {
    const tail = label.split(' · ').pop();
    if (tail === '5 小时') return 0;
    if (label === '本周' || tail === '本周') return label.startsWith('本周 · ') ? 2 : 1;
    return label.startsWith('本周 · ') ? 2 : 3;
  }
  function byGroupThenLength(windows) {
    const groups = [...new Set(windows.map(w => w.group || ''))];
    return groups.flatMap(g => byLength(windows.filter(w => (w.group || '') === g)));
  }
  function byLength(windows) { return windows.map((w, i) => [w, i]).sort((a, b) => lengthRank(a[0].label) - lengthRank(b[0].label) || a[1] - b[1]).map(x => x[0]); }

  function ringView(r) {
    const ring = el('button', 'ring');
    ring.type = 'button';
    ring.dataset.id = r.id;
    if (r.pool) ring.dataset.pool = r.pool;
    const pic = ringSvg('svg', { viewBox: '0 0 24 24', width: r.pools ? 24 : 22, height: r.pools ? 24 : 22, 'aria-hidden': 'true' });
    pic.append(ringSvg('circle', { cx: 12, cy: 12, r: RING_R, class: 'ring-track' }));
    const keys = [];
    let text;
    // The details on hover are drawn here (a system tooltip cannot be coloured): each line in the colour of its circle.
    const tip = el('span', 'ring-tip');
    tip.setAttribute('role', 'tooltip');
    const tipLine = (w, cls, label = w.label) => el('span', 'tip-line ' + cls,
      label + '：剩 ' + (100 - w.usedPercent) + '%' + (w.resetsAt ? '，' + resetText(w.resetsAt) : ''));
    if (r.pools) {
      pic.replaceChildren();
      const step = 8 / Math.max(1, r.pools.length);
      tip.append(el('span', 'tip-head', r.who + ' 剩余额度 · 每圈一个额度池，从外到内'));
      r.pools.slice(0, 4).forEach((pool, i) => {
        const radius = 10 - i * Math.max(2.6, step);
        const c = 2 * Math.PI * radius;
        const left = 100 - tightest(pool.windows).usedPercent;
        pic.append(ringSvg('circle', { cx: 12, cy: 12, r: radius.toFixed(2), class: 'ring-track pool' }),
          ringSvg('circle', { cx: 12, cy: 12, r: radius.toFixed(2), class: 'ring-fill pool pool-' + (i + 1), transform: 'rotate(-90 12 12)',
            'stroke-dasharray': c.toFixed(2), 'stroke-dashoffset': (c * (1 - left / 100)).toFixed(2) }));
        const key = el('span', 'pool-key pool-' + (i + 1));
        key.dataset.pool = pool.name;
        keys.push(key);
        const head = el('span', 'tip-pool pool-text-' + (i + 1));
        head.append(el('span', 'pool-key pool-' + (i + 1)), document.createTextNode(['外圈', '第二圈', '第三圈', '内圈'][i] + ' · ' + pool.name));
        tip.append(head, ...byLength(pool.windows).map(w => tipLine(w, 'pool-text-' + (i + 1),
          w.label.startsWith(pool.name + ' · ') ? w.label.slice(pool.name.length + 3) : w.label)));
      });
      const tight = tightest(r.windows);
      const left = 100 - tight.usedPercent;
      ring.className = 'ring pools' + levelOf(left);
      text = left + '%';
      ring.setAttribute('aria-label', r.who + ' 剩余额度：' + r.pools.map(pool => pool.name + ' ' + (100 - tightest(pool.windows).usedPercent) + '%').join('，'));
    } else if (r.windows.length) {
      const tight = tightest(r.windows);
      const left = 100 - tight.usedPercent;
      ring.className = 'ring' + levelOf(left);
      pic.append(ringSvg('circle', { cx: 12, cy: 12, r: RING_R, class: 'ring-fill', transform: 'rotate(-90 12 12)',
        'stroke-dasharray': RING_C.toFixed(2), 'stroke-dashoffset': (RING_C * (1 - left / 100)).toFixed(2) }));
      text = left + '%';
      // One circle: each line in the colour its own ring would have (green, yellow when under 30%, red under 10%).
      tip.append(el('span', 'tip-head', r.who + ' 剩余额度'), ...byLength(r.windows).map(w => tipLine(w, 'lvl' + (levelOf(100 - w.usedPercent) || ' ok'))));
      ring.setAttribute('aria-label', r.who + ' 剩余额度 ' + left + '%（' + tight.label + '）');
    } else {
      ring.className = 'ring off';
      text = '—';
      tip.append(el('span', 'tip-head', r.who), el('span', 'tip-line', r.message || '暂时读不到剩余额度'));
      ring.setAttribute('aria-label', r.who + ' 剩余额度读不到');
    }
    tip.append(el('span', 'tip-foot', '点一下看够不够做完'));
    ring.append(pic, el('span', 'ring-name', r.name), ...(keys.length ? [el('span', 'pool-keys')] : []), el('span', 'ring-text', text), tip);
    if (keys.length) ring.querySelector('.pool-keys').append(...keys);
    ring.addEventListener('click', () => openCosts());
    return ring;
  }

  function renderRings() {
    const shown = ringProviders().filter(p => liveQuota.has(p.id));
    show(ui.rings, shown.length > 0);
    ui.rings.replaceChildren(...shown.flatMap(p => ringsOf(p, liveQuota.get(p.id)).map(ringView)));
  }

  // Read each connected AI's quota (the app keeps it 5 minutes; a failed read waits for "刷新额度"), then draw the rings.
  async function refreshRings() {
    await Promise.all(ringProviders().map(async p => {
      try {
        const q = await api.liveQuota(p.id, false);
        if (q) liveQuota.set(p.id, q);
      } catch { /* the drawer shows why */ }
    }));
    renderRings();
  }

  // The AI's own mark (ai-face.js) sits in the corner of its card; it turns over once when the pointer comes to the card.
  const factsOpen = new Set();   // the AI 助手 cards whose 「详情」 the user opened: kept open across redraws
  function helperFace(p) {
    const face = el('span', 'helper-face');
    return window.AiFace.fill(face, p.id);
  }
  ui.list.addEventListener('pointerover', event => { const li = event.target.closest && event.target.closest('.helper'); if (li) li.querySelector('.helper-face')?.classList.add('active'); });
  ui.list.addEventListener('pointerout', event => {
    const li = event.target.closest && event.target.closest('.helper');
    if (li && !li.contains(event.relatedTarget)) li.querySelector('.helper-face')?.classList.remove('active');
  });
  // How much of it is left, as a ring with the figure in it (the tightest window, the same reading as the rings by the input box).
  // An AI whose quota cannot be read, or that is not connected yet, keeps an empty ring. Tapping it unfolds the card.
  function helperDial(p) {
    const q = p.ready ? liveQuota.get(p.id) : null, ok = q && q.status === 'ok' && q.windows.length;
    const tight = ok ? tightest(q.windows) : null, left = ok ? 100 - tight.usedPercent : null;
    const dial = el('button', 'helper-dial' + (ok ? levelOf(left) : ' off'));
    dial.type = 'button';
    dial.setAttribute('aria-label', p.name + (ok ? '，还剩 ' + left + '%（' + tight.label + '）' : '') + '，看详情');
    const pic = ringSvg('svg', { viewBox: '0 0 104 104', 'aria-hidden': 'true' }), C = 2 * Math.PI * 46;
    pic.append(ringSvg('circle', { cx: 52, cy: 52, r: 46, class: 'hd-track' }));
    if (ok) pic.append(ringSvg('circle', { cx: 52, cy: 52, r: 46, class: 'hd-left', transform: 'rotate(-90 52 52)', 'stroke-dasharray': C.toFixed(1),
      style: '--len:' + C.toFixed(1) + ';--to:' + (C * (1 - left / 100)).toFixed(1) }));
    dial.append(pic);
    if (ok) { const n = el('span', 'hd-num', String(left)); n.append(el('small', '', tight.label.split(' · ').pop() + ' 剩 %')); dial.append(n); }
    dial.append(helperFace(p));
    dial.addEventListener('click', () => { const d = dial.closest('.helper').querySelector('.helper-facts'); if (d) d.open = !d.open; });
    return dial;
  }
  function renderProviderCosts(list) {
    const rows = [];
    for (const p of list) {
      const row = el('div', 'cost-part');
      row.dataset.id = p.id;
      const actions = el('div', 'row');
      const used = state.usage?.[p.id];
      if (p.method === 'http') {
        const week = used?.week;
        if (week?.runs) {
          const totals = ['最近 7 天 ' + week.runs + ' 次'];
          if (week.counted) totals.push('已记录 ' + tokenWords(week.tokens));
          if (week.tokenCost != null) totals.push('按量核算 ¥' + Number(week.tokenCost.toFixed(8)));
          if (week.estimatedRuns) totals.push('另有 ' + week.estimatedRuns + ' 次按时长估算');
          row.append(el('div', 'usage', totals.join(' · ')));
        }
      } else if (used) {
        const top = Object.entries(used.models).sort((a, b) => b[1] - a[1]).map(([m, n]) => m + ' ' + n + ' 次').join('、');
        row.append(el('div', 'usage', '软件用它：今天 ' + used.today.runs + ' 次 · 最近 7 天 ' + used.week.runs + ' 次（' +
          used.week.minutes + ' 分钟' + (top ? '；' + top : '') + '）· 最近 30 天 ' + used.month.runs + ' 次' +
          (used.week.counted ? ' · 最近 7 天记到 ' + used.week.counted + ' 次的 token：共 ' + tokenWords(used.week.tokens) : '')));
      }
      const s = statusOf(p);
      // While the program is missing or being installed, a failed quota read (an expired sign-in) is not shown: it would contradict
      // the "安装中" next to it, and signing in again needs the program anyway.
      const quotaShown = s.installed !== false || (liveQuota.get(p.id) && liveQuota.get(p.id).status === 'ok');
      if (p.ready && LIVE_QUOTA.has(p.id)) {
        if (!liveQuota.has(p.id)) loadQuota(p.id, false);
        if (quotaShown) {
          row.append(liveQuota.has(p.id) ? quotaView(liveQuota.get(p.id)) : el('div', 'meters note', '正在读取剩余额度……'));
          actions.append(button('刷新额度', 'secondary', () => loadQuota(p.id, true)));
        }
      } else if (p.ready && p.method !== 'http') {
        actions.append(button('查看额度', 'secondary', async () => {
          const shown = row.querySelector('.quota');
          if (shown) { shown.remove(); return; }
          const box = el('pre', 'quota', '正在读取……');
          row.append(box);
          try {
            const q = await api.checkQuota(p.id);
            if (q.inSession) { box.remove(); await openTerminal(p, 'connect'); ui.tip.textContent = q.inSession; show(ui.done, false); return; }
            box.textContent = q.what + '：\n' + (q.text ? q.text.trim() || '（没有内容）' : q.error);
          } catch (error) { box.textContent = plainError(error); }
        }));
      }
      if (!row.childElementCount && !actions.childElementCount) continue;
      actions.prepend(el('b', '', p.name));
      row.prepend(actions);
      rows.push(row);
    }
    const box = $('cost-providers');
    box.hidden = !rows.length;
    box.replaceChildren(...rows);
  }

  function renderHelpers() {
    const list = chosen();
    show(ui.connectStep, list.length > 0);
    const npmFor = id => { const p = state.providers.find(x => x.id === id); return !p || p.needsNpm !== false; };
    show(ui.npmMissing, Boolean(detected) && !detected.npm && detected.providers.some(d => (!d.installed || d.outdated) && npmFor(d.id)));
    renderUpdateAll(list);
    renderProviderCosts(list);
    ui.list.replaceChildren(...list.map(p => {
      const s = statusOf(p);
      const li = el('li', 'helper' + (p.ready ? ' ready' : ''));
      li.dataset.id = p.id;
      li.append(helperDial(p));
      const d = detected && detected.providers.find(x => x.id === p.id);
      if (d && d.version) { li.dataset.version = d.version; li.title = p.name + ' ' + d.version; }
      const blocked = Boolean(detected) && !detected.npm && p.needsNpm !== false;
      const who = el('div', 'who');
      if (p.method === 'http') {
        const actions = el('div', 'actions');
        actions.append(button(p.ready ? '修改配置' : '配置', p.ready ? 'secondary' : 'primary', configureDirect));
        if (p.ready) actions.append(button('删除 Key', 'secondary', async () => {
          state = await api.removeKey(p.id);
          renderAll();
        }));
        who.append(el('div', 'name', p.name), el('div', 'sub', state.directApi?.model || '无需安装程序'));
        li.append(who, el('span', 'pill ' + s.cls, s.text), actions);
        return li;
      }
      who.append(el('div', 'name', p.name), el('div', 'sub', p.method === 'apikey' ? 'API Key · 用 OpenCode 打开' : '账号登录'));
      // One line in colour, only when there is something to do (a newer version, an old copy to remove); everything else
      // (the installed version, why this program, which copy is in use) folds into 「详情」.
      const facts = [];
      if (p.note) facts.push(p.note);
      if (s.broken && !s.busy) {
        who.append(el('div', 'note', '装是装了，但打不开：' + (d.interrupted ? '上次更新被打断了，' : d.broken !== 'failed' ? '多半是上次安装或更新被打断了，' : '') +
          '程序没装完整。点「重装」修好它，账号和设置都不会丢'));
        if (d.path) facts.push('打不开的是 ' + d.path);
      }
      if (d && d.installed && d.version) {
        facts.push('已装版本 ' + d.version + (d.outdated && d.latest ? '，最新 ' + d.latest : d.latest ? '（已是最新）' : ''));
        if (d.leftovers && d.leftovers.length) {
          const mb = Math.round(d.leftovers.reduce((n, b) => n + b.bytes, 0) / 1024 / 1024);
          who.append(el('div', 'note', '有更新时留下的旧版本备份（' + mb + ' MB），确认新版本能用后可以删掉'));
        }
        if (d.removable && d.removable.length) {
          who.append(el('div', 'note', '电脑上有一份旧的，可以删掉'));
          facts.push('比较旧的那份：' + d.removable.join('、'));
        } else if (d.outdated && !updating.has(p.id)) {
          who.append(el('div', 'note', d.latest ? '有新版本 ' + d.latest : '有新版本'));
          if (d.path) facts.push('正在用的是 ' + d.path + '；如果更新后还是旧版本，可能电脑里还有别的旧版本');
        }
      }
      if (facts.length) {
        const more = el('details', 'more helper-facts');
        more.open = factsOpen.has(p.id);
        more.addEventListener('toggle', () => { if (more.open) factsOpen.add(p.id); else factsOpen.delete(p.id); });
        more.append(el('summary', null, '详情'), ...facts.map(f => el('div', 'fact', f)));
        who.append(more);
      }
      const actions = el('div', 'actions');
      if (s.busy) {
        actions.append(button('取消', 'secondary', () => api.cancelUpdate(p.id)));
      } else if (s.missing) {
        who.append(el('div', 'note', '能读到它的登录和额度，说明电脑上装过，但软件没找到它在哪。点「重新查找」，还不行再点「安装」'));
        actions.append(button('重新查找', 'primary', async () => { await lookForPrograms(); renderHelpers(); }),
          button('安装', 'secondary', () => startUpdates([p.id]), blocked));
      } else if (s.installed === false) {
        actions.append(button(p.method === 'apikey' ? '安装 OpenCode' : '安装', 'primary', () => startUpdates([p.id]), blocked));
      } else if (s.broken) {
        actions.append(button('重装', 'primary', () => startUpdates([p.id]), blocked));
      } else if (s.outdated) {
        actions.append(button('更新', 'primary', () => startUpdates([p.id]), blocked));
      }
      if (d && ((d.removable && d.removable.length) || (d.leftovers && d.leftovers.length))) {
        actions.append(button(d.removable && d.removable.length ? '删除旧的那份' : '删除旧版本备份', 'primary', async () => {
          const result = await api.removeOldCopy(p.id);
          if (result.message) ui.tip.textContent = result.message;
          await lookForPrograms();
          renderHelpers();
        }));
      }
      // Already the newest: no Update button. Only when the newest version could not be looked up (offline) is it offered anyway.
      if (s.installed && !s.busy && !s.outdated && !s.broken && p.method === 'login' && !(d && d.latest)) {
        actions.append(button('更新', 'secondary', () => startUpdates([p.id]), blocked));
      }
      if (s.broken) {
        // nothing to sign in to until it starts again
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
      if (updating.has(p.id)) li.append(updateTrack(updating.get(p.id)));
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
    // Who plans goes by the kind of project (software: the planning default below, Claude when connected; research topics: the research
    // lead, GPT's Astra by default); a missing or exhausted one is replaced automatically (research-roles.js). Only the defaults are here.
    const row = (id, label, current, options, onChange, why) => {
      const li = el('li', 'role');
      li.dataset.role = id;
      const select = document.createElement('select');
      for (const [value, text] of options) {
        const option = new Option(text, value);
        option.selected = current === value;
        select.append(option);
      }
      select.addEventListener('change', async () => { state = await onChange(select.value); renderAll(); });
      li.append(el('span', 'label', label), select, el('span', 'why', why));
      return li;
    };
    const plan = state.roles.find(r => r.id === 'plan');
    const rec = state.recommendation.plan;
    const research = state.research || { provider: 'codex', model: 'gpt-6.3-astra' };
    const astraWords = model => String(model || 'gpt-6.3-astra').replace(/^gpt-/, 'GPT-').replace(/-([a-z])/g, (_, c) => '-' + c.toUpperCase());
    const researchName = id => nameOf(id) + (id !== 'codex' ? '' : state.researchModelTurnedDown && research.provider === 'codex'
      ? ' · 默认模型（账号用不了 ' + astraWords(research.model) + '）' : ' · ' + astraWords(research.provider === 'codex' ? research.model : null));
    ui.roleList.replaceChildren(
      row('plan', '软件开发', plan && plan.provider || '', [...(plan && plan.provider ? [] : [['', '还没选']]), ...list.map(p => [p.id, p.name + (rec && rec.provider === p.id ? '（推荐）' : '')])],
        value => api.setRole('plan', value || null), rec && rec.provider ? '推荐 ' + nameOf(rec.provider) + '：' + rec.reason : ''),
      row('research', '研究课题', state.personalRouting ? '' : research.provider,
        [['', '按我的评价自动分配'], ...[...new Set([research.provider, ...list.map(p => p.id)])].map(id => [id, researchName(id)])],
        value => api.setRole('research', value ? { provider: value, model: value === 'codex' ? 'gpt-6.3-astra' : null } : null),
        state.personalRouting ? '按白板上的同类评价选人。样本不足时沿用原分工。' : '定方向、排实验、要不要回头'));
  }

  // ---- 派活: one dial (省钱 / 均衡 / 质量优先) and the weekly bill (costs.js in the main process) ------------------------------------
  const DIAL_WORDS = {
    save: '简单的活优先用便宜的模型。容易返工的活，也会考虑换更稳的模型。',
    balanced: '简单的活优先省钱，难活和检查优先选更可靠的模型。',
    quality: '优先保证决策和复核质量，研究执行员仍优先用轻量模型。预计超过月度上限时会先问你。',
  };
  let pendingMode = null;
  ui.dial.addEventListener('change', async ({ target }) => {
    const saving = pendingMode !== null;
    pendingMode = target.value;
    ui.dialWords.textContent = DIAL_WORDS[pendingMode];
    if (saving) return;
    while (pendingMode !== null) {
      const mode = pendingMode;
      try { state.dispatchMode = (await api.setDispatchMode(mode)).dispatchMode; }
      catch { showToast('派活偏好没能保存，请再试一次'); }
      if (pendingMode === mode) pendingMode = null;
    }
    renderCost();
  });
  const yuan = n => (n >= 100 ? Math.round(n) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
  function renderBudget() {
    const v = state.budget;
    if (!v) return;
    const input = $('budget-limit');
    if (input.dataset.saved !== String(v.limit)) {
      input.value = v.limit ?? '';
      input.dataset.saved = String(v.limit);
    }
    renderSpendGauge(v);
    $('budget-total').textContent = v.error || [v.reserved ? '运行中最多还会用 ¥' + v.reserved : '', v.reached ? '已到上限' : ''].filter(Boolean).join(' · ');
    $('budget-pending').replaceChildren(...v.pending.map(p => {
      const box = el('div', 'bill'); box.dataset.id = p.id;
      box.append(el('strong', '', p.label), el('p', '', '本次估算上限 ¥' + p.amount + '。' + p.words));
      const answer = async allow => {
        try { state.budget = await api.answerBudget(p.id, allow, p.version); }
        catch (e) { showToast(plainError(e)); }
        renderBudget(); renderAttention();
      };
      box.append(button(p.words ? '仅本次允许超支' : '批准这一次', 'primary', () => answer(true)),
        button('取消这次调用', 'link', () => answer(false)));
      return box;
    }));
  }
  // This month's spend: the number, a bar up to the cap with the part it will reach by the month's end at this pace drawn lighter
  // behind it, and that pace in a few words.
  function renderSpendGauge(v) {
    const box = $('spend-gauge');
    if (!v || v.error || typeof v.spent !== 'number') { box.hidden = true; return; }
    box.hidden = false;
    const now = new Date(), days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(), today = Math.max(1, now.getDate());
    const pace = v.spent / today * days;
    const cap = v.limit > 0 ? v.limit : Math.max(pace, v.spent, 1) * 1.25;
    const share = x => (Math.max(0, Math.min(1, x / cap)) * 100).toFixed(1) + '%';
    const over = v.reached || (v.limit > 0 && pace > v.limit);
    const say = el('p', 'sg-say');
    say.append(el('span', '', v.limit === null ? '不设上限' : '上限 ¥' + v.limit),
      el('span', over ? 'over' : '', v.reached ? '到上限了，再花会先问你' : today < 3 ? '月初刚开始' : '照这样月底约 ¥' + yuan(pace)));
    const bar = el('div', 'sg-bar' + (over ? ' over' : ''));
    const later = el('i', 'sg-pace'), spent = el('i', 'sg-spent');
    later.style.setProperty('--w', share(pace)); spent.style.setProperty('--w', share(v.spent));
    bar.append(later, spent);
    box.replaceChildren(el('strong', 'sg-num', '¥' + yuan(v.spent)), say, bar);
  }
  $('budget-form').addEventListener('submit', async e => {
    e.preventDefault();
    const value = $('budget-limit').value;
    try {
      state.budget = await api.setBudget(value === '' ? null : Number(value));
      renderBudget(); renderAttention(); showToast('月度预算已保存');
    } catch (err) { showToast(plainError(err)); }
  });
  api.onPatrolChanged((_items,v) => {
    if (v.revised) loadProjects();
    else { district = {...district,patrolAt:v.at}; neighborhood.update(projectsCache,district); }
    teamChanged();
  });
  api.onBudgetWarning(words => window.Isle.say($('isle'), { text: words, tone: 'coin', keep: true, onOpen: openCosts }));
  const budgetNeeds = v => JSON.stringify([v?.error,v?.reached,v?.pending]);
  let lastBudgetNotice;
  api.onBudgetChanged(v => {
    const needs = budgetNeeds(v);
    state.budget = v; renderBudget(); riverChanged();
    if (needs !== lastBudgetNotice) { lastBudgetNotice = needs; loadProjects(); teamChanged(); }
  });
  function renderCleaning() {
    const v = state.cleaner;
    if (!v) return;
    $('cleaner-frequency').value = v.frequency;
    $('cleaner-audits').replaceChildren(...v.pending.map(p => {
      const row = el('div','bill'); row.dataset.id = p.id;
      row.append(el('p','',p.name + ' · ' + p.reason),button('保留原文，处理完毕','link', async () => {
        try { state.cleaner = await api.cleaning('keep',p.id); renderCleaning(); await loadProjects(); }
        catch (error) { showToast(plainError(error)); }
      }));
      return row;
    }));
  }
  $('cleaner-frequency').onchange = async e => {
    try { state.cleaner = await api.cleaning('frequency',e.target.value); } catch(error) { showToast(plainError(error)); }
    renderCleaning();
  };
  // 调研层读论文的设置（floor-actions.js papers:settings）
  const PAPER_KEYS = { core: ['CORE', '开放全文最多'], ieee: ['IEEE Xplore', '电子、机器人方向'], springer: ['Springer Nature', 'Springer 旗下期刊'],
    github: ['GitHub', '查代码不限流；不填就用已登录的 GitHub 账号'], patentsview: ['PatentsView', '查美国专利'] };
  const docMemberPanel = el('div');
  const memberSettingsPanel = $('papers-member-help');
  let memberStatus = null, memberPairing = null, copiedPairing = false;
  let memberPoll = null, memberReading = false, memberBusy = false, memberGeneration = 0;

  function renderMemberPanel(box) {
    const paired = memberStatus?.paired === true;
    const valid = memberPairing && memberPairing.expiresAt > Date.now();
    const key = JSON.stringify([paired, memberStatus?.listening, valid && memberPairing.expiresAt, Boolean(memberPairing), copiedPairing, memberBusy]);
    if (box.dataset.memberView === key) return;
    box.dataset.memberView = key;
    const inSettings = box === memberSettingsPanel;
    const row = el('div', 'doc-actions');
    const nodes = [];
    if (paired) {
      nodes.push(el('p', 'muted', memberStatus.listening
        ? '浏览器扩展已配对。保持已登录 Gemini 的浏览器打开，报告会自动送回。'
        : '浏览器扩展已配对，电脑端的连接服务还未就绪。'));
      if (inSettings) row.append(button('断开扩展连接', 'link', () => memberAction('member-disconnect'), memberBusy));
    } else {
      if (inSettings) nodes.push(el('p', 'muted', '连接一次常用浏览器，标准和深入调研会自动使用已登录的 Gemini 会员。'));
      if (valid) {
        const steps = el('ol', 'note');
        for (const step of [
          '在已登录 Gemini 的 Chrome 打开 chrome://extensions，或在 Edge 打开 edge://extensions，启用“开发者模式”。',
          '选择“加载已解压的扩展程序”，选下方按钮打开的文件夹。',
          '从浏览器的扩展菜单打开“Super Agent · Gemini 研究助手”，输入下方配对码。',
        ]) steps.append(el('li', '', step));
        const code = el('strong', '', memberPairing.code);
        code.setAttribute('aria-label', '六位配对码 ' + memberPairing.code);
        const line = el('p');
        line.append('配对码 ', code, ' · ', new Date(memberPairing.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), ' 到期');
        nodes.push(steps, line);
        row.append(button('打开扩展文件夹', 'secondary', () => memberAction('member-folder'), memberBusy),
          button(copiedPairing ? '已复制配对码' : '复制配对码', 'link', async () => {
            const value = memberPairing?.code;
            if (!value) return;
            try {
              // The sandbox denies background clipboard access. This click copies the visible selection.
              window.getSelection().selectAllChildren(code);
              if (!document.execCommand('copy')) await navigator.clipboard.writeText(value);
              if (value === memberPairing?.code) { copiedPairing = true; drawMemberConnection(); }
            } catch { showToast('已选中配对码，请用系统的“复制”。'); }
          }, memberBusy));
      } else {
        if (memberPairing) nodes.push(el('p', 'note', '配对码已过期。'));
        row.append(button(memberPairing ? '获取新的配对码' : '连接浏览器扩展', 'secondary', () => memberAction('member-pair'), memberBusy));
      }
    }
    if (row.childElementCount) nodes.push(row);
    box.replaceChildren(...nodes);
  }
  function drawMemberConnection() {
    renderMemberPanel(memberSettingsPanel);
    if (docMemberPanel.isConnected) renderMemberPanel(docMemberPanel);
    clearTimeout(memberPoll);
    const visible = !document.hidden && [memberSettingsPanel, docMemberPanel].some(box => !box.hidden && box.getClientRects().length);
    if (visible && memberPairing?.expiresAt > Date.now()) memberPoll = setTimeout(refreshMemberConnection, 2000);
  }
  function receiveMemberView(view) {
    if (!view?.member) return;
    const justPaired = view.member.paired && !memberStatus?.paired;
    if (memberStatus && memberStatus.paired !== view.member.paired) ++memberGeneration;
    memberStatus = view.member;
    if (memberStatus.paired) { memberPairing = null; copiedPairing = false; }
    else if (view.pairing) { memberPairing = view.pairing; copiedPairing = false; }
    drawMemberConnection();
    if (justPaired && documentOpen && docMemberPanel.isConnected) renderDocument();
  }
  async function refreshMemberConnection() {
    if (memberReading || memberBusy || document.hidden) return;
    memberReading = true;
    const version = memberGeneration;
    try {
      const view = await api.papers('view');
      if (version === memberGeneration) receiveMemberView(view);
    } catch { /* An outstanding pairing is checked again while its code is visible. */ }
    finally { memberReading = false; drawMemberConnection(); }
  }
  async function memberAction(action) {
    if (memberBusy) return;
    ++memberGeneration;
    memberBusy = true;
    drawMemberConnection();
    try {
      const view = await api.papers(action);
      if (action === 'member-disconnect') { memberPairing = null; copiedPairing = false; }
      receiveMemberView(view);
    } catch (error) { showToast(plainError(error)); }
    finally { memberBusy = false; drawMemberConnection(); }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && memberPairing && [memberSettingsPanel, docMemberPanel].some(box => box.getClientRects().length))
      refreshMemberConnection();
    else drawMemberConnection();
  });
  function renderPapers(v, memberCurrent) {
    if (!v) return;
    $('papers-depth').value = v.depth || 'standard';
    $('papers-engine').value = v.engine || 'gemini-member';
    $('papers-engine-label').hidden = v.depth === 'quick';
    memberSettingsPanel.hidden = v.depth === 'quick' || $('papers-engine').value !== 'gemini-member';
    if (memberCurrent) receiveMemberView(v);
    const count = $('papers-count');
    count.replaceChildren(...v.counts.map(n => new Option(String(n), String(n))));
    count.value = String(v.count);
    $('papers-scholar').checked = v.scholar;
    $('papers-scholar-stopped').hidden = !v.scholarStopped;
    $('papers-scholar-stopped').textContent = v.scholarStopped ? '自动查 Google Scholar 已停用：' + v.scholarStopped + '。重新勾选上面这项即可恢复。' : '';
    $('papers-keys').replaceChildren(...Object.entries(PAPER_KEYS).filter(([id]) => !v.academic || id !== 'ieee').map(([id, [name, note]]) => {
      const row = el('div', 'row');
      if (v.keys[id]) row.append(el('span', '', name + '：已填钥匙'), button('删除钥匙', 'link', () => papersDo('key-remove', id)));
      else {
        const input = el('input'); input.type = 'password'; input.placeholder = name + ' 的钥匙（' + note + '）'; input.autocomplete = 'off';
        input.setAttribute('aria-label', name + ' 的钥匙');
        row.append(input, button('保存', 'link', () => { if (input.value.trim()) papersDo('key-save', id, input.value); }, !v.keychain));
      }
      return row;
    }));
    if (v.academic) window.ResearchDesign?.keys($('papers-keys'),v.academic,api,()=>papersDo('view'),v.keychain);
    if (Array.isArray(v.connectivity)) {
      $('papers-connectivity').replaceChildren(...v.connectivity.map(c => el('div', '', (c.ok ? '✓ ' : '✗ ') + c.name + ' · ' + (c.ok ? c.ms + 'ms' : (c.diagnosis?.label || '不可达')))));
    }
  }
  async function papersDo(action, value, key) {
    const version = memberGeneration;
    try {
      const view = await api.papers(action, value, key);
      renderPapers(view, version === memberGeneration && !memberBusy);
    } catch (error) { showToast(plainError(error)); }
  }
  $('papers-settings').addEventListener('toggle', () => { if ($('papers-settings').open) papersDo('view'); });
  $('papers-depth').onchange = e => papersDo('depth', e.target.value);
  $('papers-engine').onchange = e => papersDo('engine', e.target.value);
  $('papers-count').onchange = e => papersDo('count', Number(e.target.value));
  $('papers-scholar').onchange = e => papersDo('scholar', e.target.checked);
  if ($('papers-diagnose')) $('papers-diagnose').onclick = async () => {
    $('papers-connectivity').textContent = '正在检测各调研数据源连通性…';
    await papersDo('diagnose');
  };
  api.onCleaningChanged(v => { state.cleaner = v; renderCleaning(); loadProjects(); });
  function professionalOffer(id, pending) {
    const box = $(id);
    box.hidden = !pending;
    if (!pending) { box.replaceChildren(); return; }
    box.replaceChildren(el('span', null, '想自己定架构和接口、看详细的测试和改动吗？'),
      button('打开专业模式', 'link', () => setProfessional(null, true)),
      button('保持现在这样', 'link', () => setProfessional(null, false)));
  }
  async function setProfessional(floor, value) {
    try {
      state = await api.setProfessional(state.project.folder, floor, value);
      professionalOffer('professional-offer-chat', state.professional.pending);
      if (current) {
        await loadOutline();
        if (outlineState?.professionalMode && outlineState.latest && !outlineState.latest.outline.professional && !outlineState.running)
          await runPlanner('revise');
      }
    } catch (error) { showToast(plainError(error)); }
    renderProfessionalSettings();
  }
  function renderProfessionalSettings() {
    const box = $('professional-settings');
    box.hidden = !state.project;
    if (!state.project) return;
    const config = state.professional || {};
    const enabled = $('professional-enabled');
    enabled.checked = config.enabled === true;
    enabled.onchange = () => setProfessional(null, enabled.checked);
    const rows = (floorsData?.floors || []).map(f => {
      const label = el('label', 'row', f.name + ' ');
      const select = el('select');
      for (const [value, words] of [['inherit', '跟随项目'], ['on', '打开'], ['off', '关闭']]) select.add(new Option(words, value));
      const override = config.floors?.[f.id];
      select.value = override === undefined ? 'inherit' : override ? 'on' : 'off';
      select.onchange = () => setProfessional(f.id, select.value === 'inherit' ? null : select.value === 'on');
      label.append(select);
      return label;
    });
    $('professional-floors').replaceChildren(...rows);
  }
  function renderCost() {
    renderProfessionalSettings();
    renderCleaning();
    show(ui.costStep, true);
    renderBudget();
    const mode = pendingMode || state.dispatchMode || 'balanced';
    for (const radio of ui.dial.querySelectorAll('input')) radio.checked = radio.value === mode;
    ui.dialWords.textContent = DIAL_WORDS[mode];
    // 派活默认按公共评分表；你改过的那几类任务，按你的选择加权（model-choices.js）
    const choices = state.modelChoices || [];
    show($('dispatch-choices'), choices.length > 0);
    $('dispatch-choices').replaceChildren(...choices.slice(0, 6).map(c => el('li', '', c.words)));
    const bill = state.bill;
    if (!bill || !bill.runs) {
      ui.bill.replaceChildren(el('div', 'bill-empty muted', '近 7 天还没有派过活。'));
      return;
    }
    const rows = [el('div', 'bill-head', '这周')];
    const money = el('div', 'bill-row');
    money.append(el('span', 'bill-label', '花了'), el('span', 'bill-value', bill.spent > 0 ? '约 ¥' + yuan(bill.spent) : '¥0'),
      el('span', 'bill-note', bill.subscriptions.length ? '另用了订阅额度：' + bill.subscriptions.map(s => s.name + ' ' + s.runs + ' 次').join('、') : '按量付费的部分'));
    rows.push(money);
    if (bill.saved > 0) {
      const saved = el('div', 'bill-row');
      saved.append(el('span', 'bill-label', '省了'), el('span', 'bill-value ok', '约 ¥' + yuan(bill.saved)), el('span', 'bill-note', '比全部交给最贵的模型'));
      rows.push(saved);
    }
    if (bill.best) {
      const best = el('div', 'bill-row');
      best.append(el('span', 'bill-label', '最稳'), el('span', 'bill-value', bill.best.name),
        el('span', 'bill-note', bill.best.modules + ' 个模块，' + bill.best.firstPass + '% 一次过审'));
      rows.push(best);
    }
    const kinds = (state.usageKinds || []).filter(k => k.counted);
    if (kinds.length) {
      const spent = el('details', 'bill-details');
      spent.append(el('summary', '', '这周哪类活最费 token'));
      for (const k of kinds) spent.append(el('p', '', k.kind + '：' + k.runs + ' 次，记到 ' + k.counted + ' 次共 ' + tokenWords(k.tokens) +
        '，平均每次 ' + tokenWords(Math.round(k.tokens / k.counted))));
      spent.append(el('p', 'muted', 'Claude 和 Codex 会报告每次用了多少 token，其他几家的程序暂时不报告，所以没算进来。'));
      rows.push(spent);
    }
    ui.bill.replaceChildren(...rows);
  }

  const scoreKind = kind => ({ ui: '界面', test: '测试', data: '数据', docs: '文档', chore: '杂活', logic: '功能', chapter: '论文章节', draft: '文稿',
    research: '实验方案', algorithm: '算法方案', execution: '照单执行', 'config-review': '实验改动', 'result-review': '实验结论' }[kind] || kind);
  function tokenWords(n) {
    return n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万 token' : n + ' token';
  }

  function renderAll() {
    renderHeader();
    renderChoices();
    renderHelpers();
    renderCost();
    renderRoles();
    renderCustomRoles();
    if (state.project && !atHome && floorsView) renderFloors();
    // the home line under the question follows the AI list too: connecting one in the drawer (key saved, login done, picked)
    // only re-renders the drawer and the header, and 「先连上一个 AI」 stayed after the 3rd CartPole run had connected one
    if (atHome || !state.project) renderNudge();
    helpersDrawerSig = drawerSig();
  }

  // ---- ④ your team: the user's own roles (desktop/src/custom-roles.js, docs/desktop-roles.md) -------------------------------------
  // One picture of how a module goes (做规划 → 写代码 → 写完后补充 → 检查代码 → 再查一遍), with the user's roles as chips on the
  // jobs they are for. Without any role the two built-in jobs are still there, with the built-in requirements. One way in (导入角色…),
  // and one way to say where a role goes (the same row of job chips when importing, writing or changing a role).
  const STEP_NAMES = { plan: '规划', write: '执行', review: '复核', act: '做完后补充', check: '再查一遍' };
  const FLOW = ['plan', 'write', 'act', 'review', 'check'];
  const STEP_HINTS = { act: '执行后补充，可以改动这个模块的文件', check: '只读检查，有问题时说明需要改哪里' };
  let team = null;      // importing: {text} while writing, {busy}, or {drafts, by} to confirm
  let openRole = null;  // the role whose card is open under the picture

  function aiWords(job) {
    return job ? nameOf(job.provider) + '（' + (job.model === null ? '默认模型' : job.model) + '）' : '由做规划的 AI 分配';
  }
  // A role may be split among several AIs (custom-roles.js parts): who does one of its steps, and what that step is about.
  const roleAi = (r, step) => (r.parts && r.parts[step] && r.parts[step].ai) || r.ai || null;
  const roleTask = (r, step) => (r.parts && r.parts[step] && r.parts[step].task) || '';
  const extraOf = r => r.steps.find(s => STEP_HINTS[s]) || null;
  // the short name people know: ChatGPT for ChatGPT（Codex）, Gemini for Antigravity（Gemini）
  const shortAi = job => job.provider === 'antigravity' ? 'Gemini' : (nameOf(job.provider) || job.provider).replace(/（.*）/, '');
  const gapOf = (r, step) => (state.teamGaps || []).some(g => g.role === r.name && g.steps.includes(step));
  // The role's jobs, one line each: 做规划 · 设计前端 · Claude.
  function partList(r) {
    const list = el('div', 'role-parts');
    for (const step of r.steps) {
      const job = roleAi(r, step), task = roleTask(r, step);
      const row = el('div', 'role-part');
      row.dataset.step = step;
      const face = el('span', 'part-face');
      if (job) window.AiFace.fill(face, job.provider);
      row.append(face, el('span', 'pill role-step', STEP_NAMES[step]), el('span', 'part-task', task || r.summary),
        el('span', 'part-who' + (gapOf(r, step) ? ' gap' : ''), !job ? '自动安排' : gapOf(r, step) ? shortAi(job) + ' 没连上，先自动安排' : shortAi(job)));
      list.append(row);
    }
    return list;
  }

  // The job chips: any together, except 写完后补充 and 再查一遍 (a role does at most one of the two).
  function stepPicker(steps, onChange) {
    const row = el('div', 'step-pick');
    row.setAttribute('role', 'group');
    const draw = () => {
      for (const chip of row.children) chip.setAttribute('aria-pressed', String(steps.includes(chip.dataset.step)));
    };
    for (const step of FLOW) {
      const chip = el('button', 'step-chip' + (STEP_HINTS[step] ? ' extra' : ''), STEP_NAMES[step]);
      chip.type = 'button';
      chip.dataset.step = step;
      if (STEP_HINTS[step]) chip.title = STEP_HINTS[step];
      chip.addEventListener('click', () => {
        const on = steps.includes(step);
        const next = on ? steps.filter(s => s !== step) : STEP_HINTS[step] ? steps.filter(s => !STEP_HINTS[s]).concat(step) : steps.concat(step);
        steps.splice(0, steps.length, ...FLOW.filter(s => next.includes(s)));
        draw();
        onChange(steps);
      });
      row.append(chip);
    }
    draw();
    return row;
  }

  function renderCustomRoles() {
    show(ui.customStep, chosen().length > 0);
    const roles = state.customRoles;
    if (openRole && !roles.some(r => r.id === openRole)) openRole = null;
    ui.teamFlow.replaceChildren(...FLOW.filter(step => !STEP_HINTS[step] || roles.some(r => r.steps.includes(step))).map((step, i) => {
      const station = el('div', 'station' + (STEP_HINTS[step] ? ' extra' : ''));
      station.dataset.step = step;
      if (i) station.append(el('span', 'flow-arrow', '→'));
      const body = el('div', 'station-body');
      body.append(el('div', 'station-name', STEP_NAMES[step]));
      const here = roles.filter(r => r.steps.includes(step));
      if (!here.length) body.append(el('div', 'station-default', step === 'plan' ? 'AI 自己判断' : '内置要求'));
      for (const r of here) {
        const used = step === 'plan' && state.planRole === r.id;
        const chip = el('button', 'role-chip' + (openRole === r.id ? ' open' : '') + (step === 'plan' && !used ? ' idle' : ''), r.name);
        chip.type = 'button';
        chip.dataset.role = r.id;
        chip.setAttribute('aria-expanded', String(openRole === r.id));
        if (used) chip.append(el('span', 'chip-mark', '在用'));
        chip.addEventListener('click', () => { openRole = openRole === r.id ? null : r.id; roleDraft = null; renderCustomRoles(); });
        body.append(chip);
      }
      station.append(body);
      return station;
    }));
    const role = roles.find(r => r.id === openRole);
    const card = Boolean(role) && !roleDraft && !team;   // one thing open at a time
    show(ui.roleDetail, card);
    ui.roleDetail.replaceChildren(...(card ? [roleCard(role)] : []));
    show(ui.customForm, Boolean(roleDraft));
    ui.customForm.replaceChildren(...(roleDraft ? [roleForm(roleDraft.draft, roleDraft.replaces)] : []));
    show(ui.teamBox, Boolean(team));
    if (team) ui.teamBox.replaceChildren(...teamParts());
    show(ui.customActions, !team && !roleDraft);
    show(ui.starterRoles, drawerStarters);
    if (drawerStarters) {
      ui.starterRoles.replaceChildren(el('div', 'tag', '常用角色（加进来以后就是你自己的，可以改）'), ...(state.starters || []).map(r => {
        const row = el('div', 'public-role');
        row.dataset.role = r.id;
        const text = el('div', 'who');
        text.append(el('span', 'name', r.name), ...(r.parts ? [el('div', 'sub', r.summary), partList(r)]
          : [...r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step])), el('div', 'sub', r.summary)]));
        row.append(text, r.mine ? el('span', 'note', '已在你的团队里') : button('加进团队', 'secondary small', () => addStarter(r)));
        return row;
      }), link('收起', () => { drawerStarters = false; renderCustomRoles(); }));
    }
    show(ui.publicRoles, Boolean(publicRoles));
    if (publicRoles) ui.publicRoles.replaceChildren(...publicRoleList());
  }

  // One role, opened from its chip: what it is, and what can be done with it.
  function roleCard(r) {
    const card = el('div', 'custom-role');
    card.dataset.role = r.id;
    const head = el('div', 'custom-role-head');
    head.append(el('span', 'name', r.name), ...(r.parts ? [] : r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step]))));
    const prompt = document.createElement('details');
    prompt.append(el('summary', null, '看看要求'), el('pre', 'tech-text', r.prompt));
    card.append(head, el('div', 'sub', r.summary));
    if (r.steps.includes('plan')) {
      const used = state.planRole === r.id;
      const row = el('div', 'plan-use');
      row.append(el('span', 'note', used ? '规划时按它的要求来做。' : '现在规划时没用它。'),
        link(used ? '规划时不用它' : '规划时用它', () => customAction(async () => { state = await api.setPlanRole(used ? null : r.id); })));
      card.append(row);
    }
    if (r.parts) card.append(partList(r));
    else if (r.ai) card.append(el('div', 'note', '固定由 ' + aiWords(r.ai) + ' 来做'));
    const actions = el('div', 'actions');
    actions.append(link('改', () => { roleDraft = { draft: clone(r), replaces: r.id }; renderCustomRoles(); }),
      link('导出', () => customAction(() => api.exportRole(r.id))),
      link('分享', () => shareRole(r.id)),
      link('删除', () => customAction(async () => { state = await api.removeRole(r.id); })));
    card.append(prompt, actions);
    if (roleShares.has(r.id)) card.append(roleShareBox(r.id));
    return card;
  }

  // ---- the team as a picture, outside the drawer --------------------------------------------------------------------------------
  // What each job does when no role is given (the app's built-in requirements), in the user's words.
  const BUILT_IN = { plan: '把需求拆成模块，写清每个模块怎么算做好', write: '按大纲写这个模块', review: '逐条对照验收标准检查，有问题就退回重写' };
  let teamFolded = remembered('team.folded', true);   // one line; 「看看团队」 said to the assistant opens it (2026-12-02: no 看看 button)

  // The main conversation: who is on the team and what each one is for, along the way a module goes. Shown once the user has a role.
  let teamCardSig = '';
  // Each duty and the seat jobs (floor-office.js) that fill it. On the research floor astra plans the experiments, Claude decides
  // the algorithm and code (2026-11-27, the user), the runner prepares them and another AI reviews.
  const FLOOR_DUTIES = {
    research: [['规划实验', ['规划']], ['算法设计', ['算法']], ['做实验', ['实验']], ['复核结果', ['点评', '检查']]],
    survey: [['确定调研方向', ['规划']], ['做调研', ['调研']], ['复核出处和结论', ['点评', '检查']]],
    writing: [['确定写作大纲', ['规划']], ['写论文', ['写论文']], ['复核引用和数据', ['点评', '检查']]],
    build: [['规划', ['规划']], ['执行', ['写']], ['复核', ['点评', '检查']]],
  };
  function teamFloors() {
    const floors = floorsData.floors || [], current = pickedFloor();
    if (current) return current.template === 'build' ? [] : [current];
    return floors.some(f => f.template !== 'build') ? floors : [];
  }
  function floorTeamWords(f) {
    const team = (f.rooms || []).flatMap(room => room.team || []);
    return (FLOOR_DUTIES[f.template] || FLOOR_DUTIES.build).map(([job, jobs]) => {
      const people = new Set(team.filter(t => jobs.includes(t.job)).map(shortAi));
      return [job, [...people].join('、')].filter(Boolean).join(' ');
    }).join(' · ');
  }
  function teamLine(roles) {
    const floors = state.project && !atHome ? teamFloors() : [];
    if (floors.length) return floors.length === 1 ? floorTeamWords(floors[0]) : floors.map(f => f.name).join(' → ');
    const who = [['plan', '规划'], ['write', '执行'], ['review', '复核']].map(([id, words]) => {
      const ai = setAi(id);
      return ai ? words + ' ' + shortAi({ provider: ai }) : null;
    }).filter(Boolean);
    const mine = roles.length ? ['角色 ' + roles.map(r => r.name).slice(0, 3).join('、') + (roles.length > 3 ? ' 等 ' + roles.length + ' 个' : '')] : [];
    return [...who, ...mine].join(' · ') || '规划 → 执行 → 复核';
  }
  function renderTeamCard() {
    const roles = state.customRoles || [];
    const rules = state.rules || [];
    show(ui.teamCard, Boolean(state.project));
    if (!state.project) { teamCardSig = ''; return; }
    const sig = JSON.stringify([
      state.project.folder, teamFolded, startersOpen, state.planRole, state.critics, state.rules, state.teamGaps, state.research,
      selectedFloor, (floorsData.floors || []).map(f => [f.id, f.name, f.template, (f.rooms || []).map(r => r.team)]),
      state.planningNow, state.critiquingNow, state.working, state.roles,
      (offices.get('chat') || {}).picked || null,
      (state.providers || []).map(p => [p.id, p.chosen, p.ready]),
      roles.map(r => [r.id, r.name, r.steps, r.ai, r.parts]),
    ]);
    if (sig === teamCardSig && ui.teamCard.childElementCount) return;
    teamCardSig = sig;
    const head = el('div', 'team-card-head');
    const openFold = () => { teamFolded = !teamFolded; remember('team.folded', teamFolded); renderTeamCard(); };
    // (2026-12-02) the one quiet line has no 「看看」 button: say 「看看团队」 to the assistant to open it
    if (teamFolded) {
      ui.teamCard.classList.add('folded');
      head.append(el('span', 'team-card-title', '你的团队'), el('span', 'note', teamLine(roles)));
      ui.teamCard.replaceChildren(head);
      return;
    }
    const floors = teamFloors(), customized = roles.length || rules.length;
    ui.teamCard.classList.remove('folded');
    head.append(el('span', 'team-card-title', '你的团队'));
    if (!floors.length) head.append(el('span', 'note', customized ? '规划定下目标，执行按大纲做，复核逐项检查'
      : '团队会自动分工。你也可以给某个岗位加上自己的要求。'));
    if (customized) head.append(link('管理', () => openHelpers().then(() => ui.customStep.scrollIntoView({ block: 'start', behavior: 'smooth' }))));
    else head.append(link(startersOpen ? '收起' : '挑几个常用的', () => { startersOpen = !startersOpen; renderTeamCard(); }));
    head.append(link('收拢', openFold));
    const parts = [head];
    if (!customized && startersOpen) parts.push(starterChips());
    if (floors.length) {
      for (const f of floors) {
        const line = el('div', 'team-rule-line');
        line.append(link(f.name, () => openFloorBoard(f.id)), el('span', 'note', floorTeamWords(f)));
        parts.push(line);
      }
      const floor = pickedFloor() || floors.find(f => f.template === 'research') || floors[0];
      const planner = floor.gate || (['research', 'survey'].includes(floor.template) ? state.research?.provider : setAi('plan'));
      parts.push(criticLine(planner));
    } else {
      const activity = chatActivity(), rooms = officeRooms(roles, activity), planner = rooms[0].planner;
      parts.push(officeView('chat', rooms, activity.working));
      if (customized) parts.push(el('div', 'office-legend', (planner?.name || '规划 AI') + ' 拆分模块、定验收标准。'
        + '大纲确认后，各模块按分工执行和复核。点小人可以看它负责什么。'));
      parts.push(criticLine(planner?.provider));
    }
    for (const g of state.teamGaps || []) parts.push(el('div', 'team-gap', g.text));
    if (rules.length) {
      const list = el('div', 'team-rule-line');
      list.append(el('span', 'map-step', '团队规矩（每个岗位都照做）'), ...rules.map(r => el('span', 'rule-chip', r)));
      parts.push(list);
    }
    ui.teamCard.replaceChildren(...parts);
  }

  // What the AIs are doing now, in any request: the steps running (by job) and whether a request is being planned.
  function chatActivity() {
    const working = [];
    for (const a of state.working || []) {
      const item = requestsById.get(a.request);
      for (const st of a.steps || []) working.push({ step: st.kind, provider: st.provider, key: a.request + ':' + st.module,
        text: '正在' + (st.kind === 'write' ? '写' : '检查') + '模块 ' + (st.module + 1) + (item ? '（' + item.text.slice(0, 16) + '）' : '') });
    }
    return { working, planning: (state.planningNow || []).length > 0, critiquing: (state.critiquingNow || []).map(c => c.provider) };
  }

  // ---- the 点评席 ------------------------------------------------------------------------------------------------------------------
  // In a room the lead AI does the job (it walks, asks, writes); AIs on the 点评席 look at what it made and say what they would change.
  // The planning room's 点评席: connected AIs the user seated there, never the planning AI itself.
  const autoCritics = planner => (state.critics || []).filter(id => id !== planner && state.providers.some(p => p.id === id && p.chosen && p.ready));
  function criticLine(planner) {
    const line = el('div', 'critic-line');
    const others = state.providers.filter(p => p.chosen && p.ready && p.id !== planner);
    line.append(el('span', 'map-step', '规划室点评席'));
    if (!others.length) {
      line.append(el('span', 'note', '连接第二家 AI 后，就能安排独立点评。'));
      return line;
    }
    const seated = new Set(autoCritics(planner));
    for (const p of others) {
      const chip = el('button', 'critic-chip' + (seated.has(p.id) ? ' on' : ''), (seated.has(p.id) ? '✓ ' : '＋ ') + shortAi({ provider: p.id }));
      chip.type = 'button';
      chip.dataset.id = p.id;
      chip.setAttribute('aria-pressed', String(seated.has(p.id)));
      chip.addEventListener('click', async () => {
        const next = new Set(state.critics || []);
        if (next.has(p.id)) next.delete(p.id); else next.add(p.id);
        try { state = await api.setCritics([...next]); } catch (error) { ui.error.textContent = plainError(error); }
        renderTeamCard();
      });
      line.append(chip);
    }
    line.append(el('span', 'note', seated.size ? '优先请选中的 AI 点评。' : '自动安排点评，也可以点选你信任的 AI。'));
    return line;
  }

  // ---- the office (office.js) -----------------------------------------------------------------------------------------------------
  // Each room is an office with its own name; the job it is for goes beside the name.
  const ROOM_NAMES = { plan: '规划室', write: '开发室', act: '补充工坊', review: '检查室', check: '复查室' };
  // Who does a job by default: the AI set for planning, writing or checking; the extra jobs (补充, 复查) go to another AI than the one
  // that writes (a second pair of eyes), the checking AI when it is another, else any other connected one.
  const setAi = id => { const r = (state.roles || []).find(x => x.id === id); return r && r.provider ? r.provider : null; };
  const defaultAi = step => {
    if (step !== 'act' && step !== 'check') return setAi({ plan: 'plan', write: 'write', review: 'review' }[step]);
    const writer = setAi('write'), checker = setAi('review');
    if (checker && checker !== writer) return checker;
    const other = state.providers.find(p => p.chosen && p.ready && p.id !== writer);
    return other ? other.id : writer || checker;
  };
  const strengthsOf = id => ((state.providers || []).find(p => p.id === id) || {}).strengths || '';
  // The rooms of the user's team: the planning room (the experts, the planning AI) and a room for each job that has someone in it.
  // activity: {working: [{step, provider, role?, text}], planning, marks: [{step, role?, provider, state, text}]}
  function officeRooms(roles, activity = {}) {
    const planRole = roles.find(r => r.id === state.planRole && r.steps.includes('plan'));
    const planFixed = planRole && roleAi(planRole, 'plan') && !gapOf(planRole, 'plan') ? roleAi(planRole, 'plan').provider : null;
    const plannerId = planFixed || defaultAi('plan');
    const rooms = [{ step: 'plan', name: ROOM_NAMES.plan, job: '做规划', walking: Boolean(activity.planning),
      figures: roles.filter(r => r.steps.includes('plan')).map(r => ({ key: r.id + ':plan', kind: 'person', name: r.name,
        duty: roleTask(r, 'plan') || r.summary, who: r.id === state.planRole ? '规划时给规划 AI 提要求' : '在团队里，现在规划时没用它' })),
      planner: plannerId ? { key: 'planner', kind: 'ai', provider: plannerId, name: shortAi({ provider: plannerId }),
        colour: AI_COLOURS[plannerId], duty: '写整份大纲：拆模块（前端、后端都在里面）、定验收标准、给每个模块派 AI 和角色',
        who: shortAi({ provider: plannerId }) + ' 担任' + (planRole ? '，照「' + planRole.name + '」的要求' : ''),
        state: activity.planning ? 'working' : null, recent: activity.planning ? '正在写大纲，边写边想要问你的问题' : '' } : null,
      // the 点评席: the AIs that give a second opinion on each outline (one room may have a lead and reviewers; docs/desktop-roles.md)
      critics: autoCritics(plannerId).map(provider => ({ key: 'critic:' + provider, kind: 'ai', seat: 'critic', provider,
        name: shortAi({ provider }), colour: AI_COLOURS[provider],
        duty: '点评：' + shortAi({ provider: plannerId }) + ' 每写完一版大纲，它马上看一遍，挑出问题和建议，你在大纲页一条条决定采不采纳',
        who: shortAi({ provider }) + ' 坐点评席（在团队卡片下面可以换人）',
        state: (activity.critiquing || []).includes(provider) ? 'working' : null,
        recent: (activity.critiquing || []).includes(provider) ? '正在给大纲挑毛病' : '' })) }];
    for (const step of FLOW.filter(x => x !== 'plan' && (!STEP_HINTS[x] || roles.some(r => r.steps.includes(x))))) {
      // the experts (roles) sit at desks; the room's AIs are drawn once each, however many experts they work for
      const here = roles.filter(r => r.steps.includes(step)).map(r => {
        const fixed = roleAi(r, step), gap = gapOf(r, step), provider = (fixed && !gap ? fixed.provider : null) || defaultAi(step);
        return { key: r.id + ':' + step, kind: 'person', provider, role: r.name, name: r.name,
          duty: roleTask(r, step) || r.summary,
          who: fixed ? (gap ? shortAi(fixed) + ' 还没连上，先由 ' + shortAi({ provider }) + ' 做' : shortAi(fixed) + ' 担任')
            : '规划时分给合适的 AI' + (provider ? '（平时是 ' + shortAi({ provider }) + '）' : '') };
      });
      const providers = [...new Set(here.map(f => f.provider).filter(Boolean))];
      if (!providers.length && defaultAi(step)) providers.push(defaultAi(step));
      const ais = providers.map(provider => {
        const mine = here.filter(f => f.provider === provider);
        return { key: step + ':' + provider, kind: 'ai', provider, name: shortAi({ provider }), colour: AI_COLOURS[provider],
          duty: mine.length ? '在' + ROOM_NAMES[step] + '按' + mine.map(f => '「' + f.name + '」').join('、') + '的要求' + STEP_NAMES[step]
            : '按内置要求' + STEP_NAMES[step] + '：' + (BUILT_IN[step] || ''),
          who: shortAi({ provider }) + (mine.length ? ' 担任' : ' 担任（可以按模块换）')
            + ((step === 'act' || step === 'check') && provider !== defaultAi('write') ? '；和写代码的不是同一家，换一双眼睛' : '') };
      });
      rooms.push({ step, name: ROOM_NAMES[step], job: STEP_NAMES[step], extra: Boolean(STEP_HINTS[step]), figures: here, ais });
    }
    // what is happening, drawn on the figures: the one doing it types; waiting for the user, a "!"; sent back, a red card
    // the state goes on the room's AI (it does the work); what happened is also noted on the expert it worked for
    const note = (f, text) => { f.recent = (f.recent ? f.recent.split('；') : []).concat(text).slice(-3).join('；'); };   // the last three things
    const place = (mark, state) => {   // a "!" or red card also remembers its module, so a click can open it
      const room = rooms.find(r => r.step === mark.step);
      if (!room || room.step === 'plan') return;
      const ai = room.ais.find(x => x.provider === mark.provider) || room.ais[0];
      const expert = mark.role && room.figures.find(x => x.role === mark.role);
      if (expert) note(expert, mark.text);
      if (!ai) return;
      if (state && (!ai.state || state === 'working' || (state === 'alert' && ai.state === 'red'))) {
        ai.state = state;
        if (mark.module !== undefined && state !== 'working') ai.module = mark.module;
      }
      note(ai, mark.text);
    };
    for (const m of activity.marks || []) place(m, m.state);
    for (const w of activity.working || []) place(w, 'working');
    return rooms;
  }

  // One office per place (the conversation, a request's page), kept while nothing changed, so a redraw never restarts what moves;
  // a module that went on to another room sends a paper plane there.
  const offices = new Map();   // place -> {key, node, picked, at: Map(module key -> room)}
  // hooks (a request's page): pick(figure or null) after a click, more(figure) the popover's extra lines.
  function officeView(place, rooms, moving, hooks = {}) {
    const seen = offices.get(place) || { key: '', node: null, picked: null, at: new Map() };
    const key = JSON.stringify([rooms, seen.picked, hooks.key || '']);
    const everyone = r => r.figures.concat(r.ais || [], r.planner ? [r.planner] : [], r.critics || []);
    const redraw = () => { seen.key = ''; place === 'chat' ? renderTeamCard() : renderWorkTeam(); };
    if (seen.key !== key || !seen.node) {
      const wrap = el('div', 'office-wrap');
      wrap.append(window.Office.render({ rooms, picked: seen.picked, picture: mascotPicture,
        onPick: k => {
          seen.picked = seen.picked === k ? null : k;
          if (hooks.pick) hooks.pick(seen.picked && rooms.flatMap(everyone).find(x => x.key === seen.picked) || null);
          redraw();
        } }));
      const f = seen.picked && rooms.flatMap(everyone).find(x => x.key === seen.picked);
      if (f) {
        const pop = el('div', 'office-pop');
        const head = el('div', 'office-pop-head');
        const where = rooms.find(r => everyone(r).includes(f)) || {};
        head.append(el('span', 'name', f.name), el('span', 'note', (where.name || '') + (where.job ? ' · ' + where.job : '')),
          link('关上', () => { seen.picked = null; if (hooks.pick) hooks.pick(null); redraw(); }));
        pop.append(head, el('div', 'member-duty', '负责：' + (f.duty || '')), el('div', 'note', '由谁来做：' + (f.who || '')),
          ...(f.kind === 'ai' && strengthsOf(f.provider) ? [el('div', 'note office-pop-strengths', '擅长：' + strengthsOf(f.provider))] : []),
          el('div', 'note', '最近：' + (f.recent || '没在做事')), ...(hooks.more ? hooks.more(f) : []));
        wrap.append(pop);
      } else if (seen.picked) { seen.picked = null; if (hooks.pick) hooks.pick(null); }
      seen.node = wrap;
      seen.key = key;
    }
    const next = new Map((moving || []).map(m => [m.key, m.step]));
    const office = seen.node.querySelector('.office');
    for (const [k, step] of next) {
      const before = seen.at.get(k);
      if (before && before !== step) requestAnimationFrame(() => window.Office.fly(office, before, step));
    }
    seen.at = next;
    offices.set(place, seen);
    return seen.node;
  }

  // A few common roles to start from: one click adds one to the team (it is then the user's own to change).
  let startersOpen = false;
  function starterChips() {
    const row = el('div', 'starter-chips');
    for (const r of state.starters || []) {
      const chip = el('button', 'starter-chip' + (r.mine ? ' mine' : ''), (r.mine ? '✓ ' : '＋ ') + r.name);
      chip.type = 'button';
      chip.dataset.role = r.id;
      const jobs = r.steps.map(step => STEP_NAMES[step] + (roleAi(r, step) ? '（' + shortAi(roleAi(r, step)) + '）' : '')).join(' + ');
      chip.title = jobs + '：' + r.summary;
      chip.disabled = r.mine;
      chip.append(el('span', 'starter-what', jobs + ' · ' + r.summary));
      chip.addEventListener('click', () => addStarter(r));
      row.append(chip);
    }
    return row;
  }

  async function addStarter(r) {
    try {
      const result = await api.saveRole({ name: r.name, summary: r.summary, steps: r.steps, prompt: r.prompt, ai: null, parts: r.parts || null }, null);
      state = result.state;
    } catch (error) { ui.error.textContent = plainError(error); }
    renderAll();
    renderHeader();
  }

  // ---- habits: something the user asked for again and again becomes a team rule with one click (desktop/src/habits.js) -----------
  function renderHabits() {
    const h = state.habit;
    for (const box of [ui.habitChat, ui.habitWork]) {
      show(box, Boolean(h));
      if (!h) { box.replaceChildren(); delete box.dataset.key; continue; }
      if (box.dataset.key === h.key) continue;   // keep what the user is typing
      box.dataset.key = h.key;
      const input = document.createElement('input');
      input.maxLength = 200;
      input.value = h.text;
      input.setAttribute('aria-label', '要记下的规矩');
      const message = el('div', 'error');
      const run = fn => async () => {
        try { state = await fn(); } catch (error) { message.textContent = plainError(error); return; }
        renderHeader();
        renderAll();
      };
      const row = el('div', 'actions');
      row.append(button('不用', 'secondary small', run(() => api.dismissHabit(h.key))),
        button('记进团队规矩', 'primary small', run(() => api.keepRule(input.value, h.key))));
      box.replaceChildren(el('div', 'habit-title', '你已经 ' + h.times + ' 次提到类似的要求'),
        el('div', 'habit-said', h.said.map(t => '“' + t + '”').join('  ')),
        el('div', 'note', '记进团队规矩，以后新的大纲里每个岗位都照这个做（可以先改改字）：'), input, row, message);
    }
  }

  // A request's page: who told whom what between modules.
  function renderWorkTeam() {
    const w = workState;
    const hasMessages = (w.messages || []).length > 0;
    const canSteer = !w.applied && (w.modules || []).length > 0;
    if (!hasMessages && !canSteer && !(w.contracts || []).length) { show(ui.workTeam, false); ui.workTeam.replaceChildren(); return; }
    const parts = [...((w.contracts || []).length ? [contractList(w)] : []), messageList(w.messages || [], null, canSteer ? w : null)];
    const hadFocus = document.activeElement && ui.workTeam.contains(document.activeElement)
      ? { key: document.activeElement.dataset && document.activeElement.dataset.draftKey,
        start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
    show(ui.workTeam, true);
    ui.workTeam.replaceChildren(...parts);
    if (hadFocus && hadFocus.key) {
      const next = ui.workTeam.querySelector('[data-draft-key="' + hadFocus.key + '"]');
      if (next) {
        next.focus();
        if (typeof hadFocus.start === 'number' && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(hadFocus.start, hadFocus.end); } catch { /* ignore */ }
        }
      }
    }
  }

  function jumpToModule(idx) {
    if (!workState || !workState.modules[idx]) return;
    pickModule(idx);
  }

  // Who told whom what (super_agent/local_work.py, work_messages): each message goes through the work ledger, which checks it, keeps
  // it and hands it to the other module's writer the next time it works. only: a module index, to list only what it sent or got.
  // 接口约定 (outline `contracts`, as their owners changed them since): what one module offers the others, fixed before they start.
  function contractList(w) {
    const box = el('div', 'talk contracts');
    const head = el('div', 'talk-head');
    head.append(el('div', 'tag', '接口约定'), el('span', 'note', '开工前定好，只有提供它的模块能改，改了会通知用到它的模块'));
    const names = Object.fromEntries((w.modules || []).filter(m => m.folder).map(m => [m.folder, m.name]));
    const list = el('ul', 'contract-list');
    for (const c of w.contracts) {
      const li = el('li', 'contract-item' + (c.version > 1 ? ' changed' : ''));
      const top = el('div', 'contract-top');
      top.append(el('span', 'contract-name', c.name), el('span', 'contract-version', '第 ' + c.version + ' 版'),
        el('span', 'contract-who', (names[c.owner] || c.owner) + ' 提供 → ' + c.users.map(u => names[u] || u).join('、')));
      const details = document.createElement('details');
      details.append(el('summary', null, c.version > 1 && c.why ? '改过：' + c.why : '看约定内容'), el('pre', 'contract-text', c.text));
      li.append(top, details);
      list.append(li);
    }
    box.append(head, list);
    return box;
  }

  const MESSAGE_WORDS = { inbox: '还没读', reopened: x => '「' + x.to_name + '」本来已经做好，为这条消息又改了一轮',
    over: x => '「' + x.to_name + '」被叫回改的次数到上限了，没再让它改，请你看一下' };
  let messagesOpen = false;
  const ROLE_WORDS = { review: ' 的检查员', check: ' 的检查岗位', contract: '（接口约定）' };
  function messageList(messages, only, steerWork = null) {
    const mine = only === null ? messages : messages.filter(x => x.from === only || x.to === only);
    const box = el('div', 'talk');
    if (only === null) {
      const head = el('div', 'talk-head');
      head.append(el('div', 'tag', '模块之间的消息'),
        el('span', 'note', mine.length ? mine.length + ' 条 · 经中台转交，对方正在干活就马上收到' : '经中台转交，对方正在干活就马上收到；你也可以中途给模块留句话'));
      if (current && workState && (workState.modules || []).length) {
        const title = String(current.title || current.text || workState.goal || '').slice(0, 40);
        const notes = async mode => {
          try {
            const done = await api.syncNotes(current.id, title, mode);
            if (done && done.vault) showToast('已同步 ' + done.count + ' 篇笔记到 ' + done.dir + '，之后每一步做完会自动更新');
            else if (done) showToast('不再自动同步，已写的笔记都还在');
            workState = await api.workState(current.id);
            renderWorkTeam();
          } catch (error) { showToast(plainError(error)); }
        };
        const syncBox = el('span', 'notes-sync');
        if (workState.notesVault) {
          syncBox.title = '同步到 ' + workState.notesVault + '：每一步做完自动更新；你在笔记「我的笔记」里写的不会被覆盖';
          syncBox.append(el('span', 'notes-on', '● 已同步到 Obsidian'), link('改位置', () => notes('again')), link('停止同步', () => notes('off')));
        } else {
          syncBox.append(link('同步到 Obsidian', () => notes('sync')));
          syncBox.title = '把模块、真实接口、接口约定和消息写成 Obsidian 笔记，之后自动跟着项目更新，方便以后接手维护';
        }
        head.append(syncBox);
      }
      box.append(head);
    }
    if (mine.length) {
      const list = el('ol', 'talk-list');
      const shown = only === null && !messagesOpen ? mine.slice(-4) : mine;
      const whoNode = (idx, label) => {
        if (typeof idx === 'number' && idx >= 0 && workState && workState.modules[idx]) {
          const b = el('button', 'talk-who-btn', label);
          b.type = 'button';
          b.title = '查看模块「' + label + '」';
          b.addEventListener('click', () => jumpToModule(idx));
          return b;
        }
        return el('span', 'talk-who', label);
      };
      for (const x of shown) {
        const li = el('li', 'talk-item' + (x.from < 0 ? ' from-user' : '') + (x.effect === 'over' ? ' over' : x.read ? ' read' : ''));
        li.dataset.id = String(x.number);
        const route = el('div', 'talk-route');
        route.append(whoNode(x.from, x.from_name + (ROLE_WORDS[x.role] || '')), el('span', 'talk-arrow', '→'), whoNode(x.to, x.to_name),
          ...(x.reply_to ? [el('span', 'talk-reply-to', '回复 #' + x.reply_to)] : []), el('span', 'talk-when', '#' + x.number + ' · ' + clock(x.sent_at)));
        const st = x.to < 0 ? '给你的回复' : x.effect === 'over' ? MESSAGE_WORDS.over(x) : x.read ? '已读' + (x.effect === 'reopened' ? ' · ' + MESSAGE_WORDS.reopened(x) : '')
          : x.effect === 'reopened' ? MESSAGE_WORDS.reopened(x) : x.seen ? '对方正在干活，已经看到' : MESSAGE_WORDS.inbox;
        const stateRow = el('div', 'talk-state', st);
        if (steerWork && current && x.from >= 0) {
          const answer = el('button', 'talk-answer', '回复');
          answer.type = 'button';
          answer.addEventListener('click', () => {
            talkDraft.reply = x.number;
            talkDraft.to = String(x.from);
            renderWorkTeam();
            const box = ui.workTeam.querySelector('[data-draft-key="talk-input"]');
            if (box) box.focus();
          });
          stateRow.append(answer);
        }
        li.append(route, el('div', 'talk-text', x.text), stateRow);
        list.append(li);
      }
      box.append(list);
      if (only === null && mine.length > 4) {
        box.append(link(messagesOpen ? '只看最近 4 条' : '看全部 ' + mine.length + ' 条', () => { messagesOpen = !messagesOpen; renderWorkTeam(); }));
      }
    }
    if (only === null && steerWork && current) {
      const form = el('form', 'talk-compose');
      const target = document.createElement('select');
      target.setAttribute('aria-label', '发给哪个模块');
      const unfinished = steerWork.modules.filter(m => !m.done);
      if (unfinished.length) target.append(new Option('发给：所有未完成模块', 'all'));
      for (const m of steerWork.modules) {
        target.append(new Option('发给：模块 ' + (m.index + 1) + ' ' + m.name + (m.done ? '（已完成）' : ''), String(m.index)));
      }
      if ([...target.options].some(o => o.value === talkDraft.to)) target.value = talkDraft.to;
      else if (target.options.length) { target.value = target.options[0].value; talkDraft.to = target.value; }
      target.addEventListener('change', () => { talkDraft.to = target.value; });
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 300;
      input.placeholder = talkDraft.reply ? '回复 #' + talkDraft.reply + '…' : '中途给模块补充一句（经中台转交，对方正在干活就马上收到）…';
      input.value = talkDraft.text;
      input.dataset.draftKey = 'talk-input';
      input.addEventListener('input', () => { talkDraft.text = input.value; sendBtn.disabled = !input.value.trim(); err.textContent = ''; });
      const sendBtn = el('button', 'secondary small', '转告模块');
      sendBtn.type = 'submit';
      sendBtn.disabled = !input.value.trim();
      const err = el('span', 'error');
      err.setAttribute('role', 'alert');
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text || !current) return;
        sendBtn.disabled = true;
        err.textContent = '';
        const to = target.value === 'all' ? null : Number(target.value);
        try {
          const sent = await api.sendModuleMessage(current.id, to, text, talkDraft.reply);
          talkDraft.text = '';
          talkDraft.reply = null;
          workState = await api.workState(current.id);
          renderOutline();
          // 一条需求只做一件事：超出这条需求的话没有转告模块，交给了项目总管另开（request-scope.js）
          const off = sent && sent.spunOff;
          if (off) showToast(off.proposed ? '这句不属于这条需求，没有转告模块；已放进项目总管的建议清单，勾上就另开一条'
            : '这句不属于这条需求，没有转告模块；项目总管已另开一条新需求' + (off.created?.title ? '「' + off.created.title + '」' : ''));
          else showToast(to === null ? '已转告所有未完成模块' : '已转告模块「' + workState.modules[to].name + '」');
        } catch (error) {
          err.textContent = plainError(error);
          sendBtn.disabled = false;
        }
      });
      const controls = el('div', 'talk-compose-row');
      if (talkDraft.reply) {
        const chip = el('button', 'talk-reply-chip', '回复 #' + talkDraft.reply + ' ×');
        chip.type = 'button';
        chip.title = '不回复了，改成新消息';
        chip.addEventListener('click', () => { talkDraft.reply = null; renderWorkTeam(); });
        controls.append(chip);
      }
      controls.append(target, sendBtn);
      form.append(input, controls, err);
      box.append(form);
    }
    return box;
  }

  function stepOutcome(st) {
    const words = STEP_WORDS[st.kind === 'write' ? 'write' : 'review'];
    return words[String(st.outcome)] || '做完了';
  }

  // ---- importing: pasted text or files; role files are read directly, anything else the planning AI sorts into jobs -------------
  function teamParts() {
    if (team.busy) return [el('div', 'note', '正在请做规划的 AI 读你的提示词，放到合适的岗位上……通常一两分钟。')];
    if (!team.drafts) {
      const text = document.createElement('textarea');
      text.rows = 7;
      text.maxLength = 200000;
      text.placeholder = '把你给 AI 写的提示词粘贴在这里，一段或一整套都行。也可以直接选文件。';
      text.value = team.text || '';
      const run = async pasted => {
        team = { busy: true };
        renderCustomRoles();
        try {
          const result = await api.importTeam(pasted);
          team = result ? { drafts: result.roles.map(d => ({ ...d, steps: [...d.steps] })), by: result.by } : { text: pasted || '' };
          if (team.drafts && !team.drafts.length) { team = { text: pasted || '' }; ui.customError.textContent = '没有从里面读出角色。'; }
        } catch (error) { team = { text: pasted || '' }; ui.customError.textContent = plainError(error); }
        renderCustomRoles();
      };
      const go = button('整理', 'primary small', () => run(text.value), !text.value.trim());
      text.addEventListener('input', () => { team.text = text.value; go.disabled = !text.value.trim(); });
      const row = el('div', 'actions');
      row.append(button('取消', 'secondary small', () => { team = null; ui.customError.textContent = ''; renderCustomRoles(); }),
        button('选择文件…', 'secondary small', () => run(null)), go);
      return [el('div', 'tag', '导入角色'), text, row];
    }
    const count = () => team.drafts.filter(d => d.steps.length).length;
    const save = button('', 'primary small', () => customAction(async () => {
      for (const d of team.drafts.filter(x => x.steps.length && !x.saved)) {
        const result = await api.saveRole({ name: d.name, summary: d.summary, prompt: d.prompt, steps: d.steps, ai: d.ai || null, parts: d.parts || null }, null);
        state = result.state;
        d.saved = true;
      }
      team = null;
    }));
    const label = () => {
      const n = count();
      save.textContent = n ? '保存 ' + n + ' 个角色' : '一个都不要';
      save.disabled = !n;
    };
    label();
    const n = team.drafts.length;
    const out = [el('div', 'tag', (team.by ? team.by + ' 整理出 ' : '读出了 ') + n + ' 个角色，看看岗位放得对不对')];
    team.drafts.forEach((d, i) => {
      const box = el('div', 'team-draft' + (d.steps.length ? '' : ' skipped'));
      box.dataset.index = String(i);
      const head = el('div', 'team-head');
      head.append(el('span', 'name', d.name), el('span', 'sub', d.summary));
      const pick = stepPicker(d.steps, steps => { box.classList.toggle('skipped', !steps.length); label(); });
      const prompt = document.createElement('textarea');
      prompt.rows = 5;
      prompt.maxLength = 4000;
      prompt.value = d.prompt;
      prompt.addEventListener('input', () => { d.prompt = prompt.value; });
      const details = document.createElement('details');
      details.append(el('summary', null, '看看要求' + (d.why ? '，为什么放在这里' : '')), ...(d.why ? [el('div', 'note', d.why)] : []), prompt);
      box.append(head, pick, details);
      out.push(box);
    });
    const row = el('div', 'actions');
    row.append(el('span', 'muted', '不想要的，把岗位都点掉就行。'),
      button('取消', 'secondary small', () => { team = null; renderCustomRoles(); }), save);
    out.push(row);
    return out;
  }

  // 分享到愚公 (share-offers.js): made ready in the background, then the card above the chat box asks once.
  async function shareRole(id) {
    await shareInto(roleShares, id, () => api.shareRole(id), renderCustomRoles);
  }
  async function shareInto(map, key, send, redraw) {
    map.set(key, { busy: true });
    redraw();
    try {
      const result = await send();
      if (result.url || result.held) map.set(key, result); else map.delete(key);   // 这次不了: back to the button
    } catch (error) { map.set(key, { error: plainError(error) }); }
    redraw();
  }
  function shareStatus(st, close, again) {
    const box = el('div', 'share');
    if (st.busy) box.append(el('div', 'note', '正在去掉隐私、写好说明，好了会出一张卡请你点一下'));
    else if (st.url) box.append(el('div', 'note', '已交给愚公，收录了告诉你'), link('看看这份分享', () => api.openLink(st.url)));
    else {
      box.append(el('div', 'error', st.held ? '先没有分享：' + st.held : st.error));
      if (/登录 GitHub/.test(st.error || '')) box.append(button('登录 GitHub', 'secondary small', () => openGithub()));
      box.append(link('再试一次', again), link('关闭', close));
    }
    return box;
  }
  function roleShareBox(id) {
    return shareStatus(roleShares.get(id), () => { roleShares.delete(id); renderCustomRoles(); }, () => shareRole(id));
  }

  function submissionNotes(info) {
    const details = document.createElement('details');
    details.append(el('summary', null, 'AI 填写的分享说明（会一起公开）'),
      el('div', 'note', '提交类型：' + ({ module: '模块', role: '角色 / 专家', lesson: '经验' })[info.type]),
      el('pre', 'tech-text', '解决了什么问题：\n' + info.problem + '\n\n怎么复现解决过程：\n' + info.reproduction));
    return details;
  }
  async function loadPublicLibrary() {
    const [directory, feedback] = await Promise.allSettled([api.publicLibrary(), api.publicShares()]);
    if (directory.status === 'rejected') throw directory.reason;
    return { ...directory.value, feedback };
  }

  // The roles other people shared: add one to yours (it is then yours to change; it never fixes an AI).
  function publicRoleList() {
    const out = [el('div', 'tag', '公共库里的角色（别人分享的，仓库主人审核过）')];
    if (publicRoles.error) out.push(el('div', 'vague', publicRoles.error + '（显示的是上次下载的）'));
    if (!publicRoles.roles.length) out.push(el('div', 'muted', '公共库里还没有角色。'));
    for (const r of publicRoles.roles) {
      const row = el('div', 'public-role');
      row.dataset.role = r.id;
      const text = el('div', 'who');
      text.append(el('span', 'name', r.name), ...r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step])), el('div', 'sub', r.summary));
      row.append(text, r.mine ? el('span', 'note', '已在你的团队里')
        : button('加到我的团队', 'secondary small', () => customAction(async () => {
          state = await api.adoptRole(r.id);
          publicRoles = await loadPublicLibrary();
        })));
      out.push(row);
    }
    out.push(el('div', 'tag', '公共模块'));
    if (!publicRoles.modules.length) out.push(el('div', 'muted', '还没有收录模块。'));
    for (const entry of publicRoles.modules) out.push(el('div', 'note', entry.name + ' · ' + entry.summary));
    out.push(el('div', 'muted', '相关模块会在规划时供 AI 参考。'));
    out.push(el('div', 'tag', '公共经验'));
    if (!publicRoles.lessons.length) out.push(el('div', 'muted', '还没有收录经验。'));
    for (const entry of publicRoles.lessons) {
      const row = el('div', 'public-role');
      row.append(el('div', 'name', entry.name), el('div', 'sub', entry.summary), button('阅读', 'secondary small', async () => {
        try {
          const lesson = await api.publicLesson(entry.id);
          row.replaceChildren(el('div', 'name', entry.name), el('pre', 'tech-text', lesson.text), submissionNotes(lesson.submission));
        } catch (error) { showToast(plainError(error)); }
      }));
      out.push(row);
    }
    out.push(el('div', 'tag', '我的分享与反馈'));
    if (publicRoles.feedback.status === 'rejected') out.push(el('div', 'error', '分享反馈没读到：' + plainError(publicRoles.feedback.reason)));
    else {
      if (!publicRoles.feedback.value.length) out.push(el('div', 'muted', '还没有提交过分享。'));
      for (const entry of publicRoles.feedback.value) {
        const row = el('div', 'public-role');
        row.append(el('div', 'note', entry.message), link('查看合并请求', () => api.openLink(entry.url)));
        if (entry.repair) row.append(submissionNotes(entry.repair), button('补齐并重新提交', 'secondary small', () => customAction(async () => {
          await api.retryShare(entry.url);
          publicRoles = await loadPublicLibrary();
        })));
        out.push(row);
      }
    }
    out.push(button('刷新目录与反馈', 'secondary small', () => customAction(async () => { publicRoles = await loadPublicLibrary(); })));
    out.push(link('收起', () => { publicRoles = null; renderCustomRoles(); }));
    return out;
  }

  async function customAction(fn) {
    ui.customError.textContent = '';
    try {
      await fn();
      renderAll();
    } catch (error) {
      ui.customError.textContent = plainError(error);
    }
  }

  // Writing or changing one role: a name, the jobs, the requirements. The one-line description and a fixed AI are optional.
  function roleForm(draft, replaces) {
    const box = el('div', 'role-form');
    const field = (label, control) => { const wrap = el('label', 'model-pick'); wrap.append(el('span', 'sub', label), control); return wrap; };
    const name = document.createElement('input');
    name.maxLength = 60;
    name.value = draft.name || '';
    name.placeholder = '例如：前端设计师';
    const steps = [...(draft.steps || [])];
    const prompt = document.createElement('textarea');
    prompt.rows = 7;
    prompt.maxLength = 4000;
    prompt.value = draft.prompt || '';
    prompt.placeholder = '你的要求，比如：\n页面要符合无障碍标准（WCAG AA）；\n按钮文字至少 16px；\n配色只用品牌色和灰色。';
    const summary = document.createElement('input');
    summary.maxLength = 300;
    summary.value = draft.summary || '';
    summary.placeholder = '不写就用要求的第一句';
    // 分工: each job of the role can go to its own AI (自动 = the planning AI chooses), with a few words on what that job is about.
    const split = {};
    for (const step of steps) split[step] = { task: roleTask(draft, step), ai: roleAi(draft, step) };
    const aiChoices = agentList.length ? agentList : chosen().map(p => ({ id: p.id, name: p.name, models: [{ model: null, label: '默认模型' }] }));
    const partsBox = el('div', 'part-rows');
    const drawParts = () => {
      partsBox.replaceChildren(...steps.map(step => {
        const part = split[step] || (split[step] = { task: '', ai: null });
        const row = el('div', 'part-row');
        row.dataset.step = step;
        const who = document.createElement('select');
        who.setAttribute('aria-label', STEP_NAMES[step] + '由谁来做');
        who.append(new Option('自动安排', ''));
        for (const a of aiChoices) for (const m of a.models) who.append(new Option(a.name.replace(/（.*）/, '') + (m.model ? '（' + m.label + '）' : ''), a.id + '|' + (m.model || '')));
        if (part.ai) {
          const value = part.ai.provider + '|' + (part.ai.model || '');
          if (![...who.options].some(o => o.value === value)) who.append(new Option(aiWords(part.ai), value));
          who.value = value;
        }
        who.addEventListener('change', () => {
          const [provider, model] = who.value ? who.value.split('|') : [];
          part.ai = provider ? { provider, model: model || null } : null;
        });
        const task = document.createElement('input');
        task.maxLength = 80;
        task.value = part.task;
        task.placeholder = '负责什么（可不写），例如：审核前端';
        task.setAttribute('aria-label', STEP_NAMES[step] + '负责什么');
        task.addEventListener('input', () => { part.task = task.value; });
        row.append(el('span', 'pill role-step', STEP_NAMES[step]), task, who);
        return row;
      }));
    };
    drawParts();
    const more = document.createElement('details');
    more.className = 'more';
    more.append(el('summary', null, '更多设置'), field('一句话说明（做规划的 AI 看这句来挑角色）', summary));
    const read = () => {
      const parts = {};
      for (const step of steps) if (split[step]) parts[step] = { task: split[step].task, ai: split[step].ai };
      return { name: name.value, summary: summary.value, prompt: prompt.value, steps, ai: null, parts };
    };
    const save = el('button', 'primary small', '保存');
    save.addEventListener('click', () => customAction(async () => {
      const result = await api.saveRole(read(), replaces);
      state = result.state;
      roleDraft = null;
      openRole = result.saved.id;
    }));
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { roleDraft = null; ui.customError.textContent = ''; renderCustomRoles(); });
    const actions = el('div', 'actions');
    actions.append(cancel, save);
    const jobs = el('div', 'model-pick');
    jobs.append(el('span', 'sub', '放在哪个岗位'), stepPicker(steps, drawParts));
    const crew = el('div', 'model-pick');
    crew.append(el('span', 'sub', '分工（每个岗位可以交给不同的 AI，不选就自动安排）'), partsBox);
    box.append(field('名称', name), jobs, crew, field('要求', prompt), more, actions);
    return box;
  }

  ui.customNew.addEventListener('click', () => {
    roleDraft = { draft: { name: '', summary: '', steps: ['write'], prompt: '', ai: null }, replaces: null };
    publicRoles = null;
    renderCustomRoles();
  });
  ui.teamImport.addEventListener('click', () => { team = { text: '' }; roleDraft = null; ui.customError.textContent = ''; renderCustomRoles(); });
  let drawerStarters = false;
  ui.customStarters.addEventListener('click', () => { drawerStarters = !drawerStarters; renderCustomRoles(); });
  ui.customPublic.addEventListener('click', () => customAction(async () => { publicRoles = await loadPublicLibrary(); }));

  // ---- who does a module ---------------------------------------------------------------------------------------------------
  // The model and how hard it thinks, as the app knows it (model-info.js): "Opus · 思考强度 高"; Codex's default is named.
  function modelLabel(providerId, model) {
    const agent = agentList.find(a => a.id === providerId);
    const option = agent && agent.models.find(m => m.model === (model === undefined ? null : model));
    if (option && option.detail) return option.detail;
    if (model === null || model === undefined) return '默认模型';
    return option ? option.label.replace(/（.*）$/, '') : model;
  }

  // who writes a module: an ordinary one Claude thinks about at medium (providers.workEffort), unless 质量优先 is on
  function writerLabel(m) {
    const job = m.dispatch.write, said = whoLabel(job);
    return job.provider === 'claude' && job.model !== 'haiku' && (m.difficulty || m.level) !== 'hard' && state.dispatchMode !== 'quality' ? said.replace('思考强度 高', '思考强度 中') : said;
  }
  const effortOf = words => ({ 低: 1, 中: 2, 高: 3, 很高: 4, 最高: 4 })[(/思考强度 ([^）· ]+)/.exec(words) || [])[1]] || 0;
  function whoLabel(job) { return nameOf(job.provider) + '（' + modelLabel(job.provider, job.model) + '）'; }

  let helpersOpenSeq = 0;
  let helpersDrawerSig = '';
  function drawerSig() {
    return JSON.stringify([
      editing, detected, [...updating.entries()],
      (state.providers || []).map(p => [p.id, p.chosen, p.ready]),
      state.roles, state.recommendation, state.keychain, state.usage, state.budget,
      state.customRoles, state.planRole, state.rules, state.teamGaps,
    ]);
  }
  function renderDrawer(force = false) {
    const sig = drawerSig();
    if (!force && sig === helpersDrawerSig && ui.list.childElementCount) return;
    helpersDrawerSig = sig;
    renderChoices();
    renderHelpers();
    renderRoles();
    renderCustomRoles();
  }
  async function loadHelpers() {
    const seq = ++helpersOpenSeq;
    const discardDraft = providerEdits.size > 0;
    providerEdits.clear();
    renderDrawer(discardDraft);
    loadingProviderChoices = api.state().then(fresh => {
      if (seq === helpersOpenSeq && !ui.settings.hidden) state = fresh;
    });
    const [, updateList] = await Promise.all([loadingProviderChoices, api.listUpdates(), afterMotion(ui.settings, 360)]);
    if (seq !== helpersOpenSeq || ui.settings.hidden) return;
    updating.clear();
    for (const u of updateList) updating.set(u.id, u);
    renderDrawer();
    if (chosen().length) {
      const before = JSON.stringify(detected), found = await lookForPrograms();
      if (!found || seq !== helpersOpenSeq || ui.settings.hidden) return;
      if (JSON.stringify(found) !== before) {
        helpersDrawerSig = '';
        renderHelpers();
      }
    }
  }


  // 花销：the river picture first (quota-river.js), from the quota rings, the island and the budget warning
  async function openCosts() {
    await openSettings();
    room.go('cost-step');
  }
  // Read again when the page opens and when something it shows changed while it is open; the rivers flow into their new shape.
  let river = null, riverSeq = 0, riverSoon = 0;
  const readRiver = () => api.quotaMap().catch(() => null);
  async function loadRiver(reading = readRiver()) {
    const box = $('quota-river'), seq = ++riverSeq;
    const map = await reading;
    if (seq !== riverSeq || !map) return;
    if (river?.isConnected && window.QuotaRiver.update(river, map)) return;
    river = window.QuotaRiver.render(map, {
      onOpen: ({ project, request }) => { const p = projectsCache.find(x => x.cityId === project); if (p) { room.close(); goTo(p.folder, request); } },
      onAi: () => room.go('helpers'),
    });
    box.replaceChildren(river || el('p', 'muted', '接上 AI、做过活以后，这里会画出各家还剩多少额度、花在了哪。'));
  }
  function riverChanged() {
    clearTimeout(riverSoon);
    if (room.isOpen && river) riverSoon = setTimeout(() => { if (room.isOpen) loadRiver(); }, 1500);
  }
  async function openHelpers() {
    room.open('helpers');   // opening the page loads every part (openRoom); asked for again, this part is read afresh
    await (roomLoading || loadHelpers());
  }

  // ---- updating several AI programs at once (updates.js in the main process) -----------------------------------------------------
  // Each install or update runs on its own, three at a time; its row shows the step it is at, a bar, and how it ended. The raw output
  // is folded under "看过程".
  const updating = new Map();   // provider id -> { status, kind, from, to, step, percent, text, slow, tail }

  async function startUpdates(ids) {
    await closeTerminal();
    applyUpdates(await api.startUpdates(ids));
  }

  function updateTrack(u) {
    const box = el('div', 'update-track is-' + u.status + (u.slow ? ' is-slow' : ''));
    box.dataset.status = u.status;
    const head = el('div', 'track-head');
    head.append(el('span', 'track-text', trackText(u)));
    if (u.from && u.to && u.status !== 'done') head.append(el('span', 'track-versions', u.from + ' → ' + u.to));
    const bar = el('div', 'track-bar');
    const fill = el('div', 'track-fill');
    fill.style.width = Math.max(0, Math.min(100, u.percent || 0)) + '%';
    bar.append(fill);
    box.append(head);
    if (u.status !== 'cancelled') box.append(bar);
    const foot = el('div', 'track-foot');
    if (u.tail && u.tail.length) {
      const log = document.createElement('details');
      log.className = 'track-log';
      log.open = openLogs.has(u.id);
      log.addEventListener('toggle', () => { if (log.open) openLogs.add(u.id); else openLogs.delete(u.id); });
      const pre = el('pre', '', u.tail.join('\n'));
      log.append(el('summary', '', '看过程'), pre);
      requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
      foot.append(log);
    }
    if (foot.childNodes.length) box.append(foot);
    return box;
  }
  const openLogs = new Set();
  const trackText = u => (u.status === 'done' ? '✓ ' : u.status === 'failed' ? '✗ ' : '') + (u.text || '');

  // The line above the list: one button for every update there is, then how the batch is going, then how it ended.
  function renderUpdateAll(list) {
    const items = list.map(p => updating.get(p.id)).filter(Boolean);
    const going = items.filter(u => u.status === 'queued' || u.status === 'running');
    const blocked = Boolean(detected) && !detected.npm;
    const old = detected ? list.filter(p => { const s = statusOf(p); return s.outdated && !s.busy && !(blocked && p.needsNpm !== false); }) : [];
    const broken = detected ? list.filter(p => { const s = statusOf(p); return s.broken && !s.busy && !(blocked && p.needsNpm !== false); }) : [];
    const box = ui.updateAll;
    if (going.length) {
      const running = going.filter(u => u.status === 'running').length;
      const waiting = going.length - running;
      const done = items.filter(u => u.status === 'done').length;
      box.replaceChildren(el('span', 'update-all-text', '正在更新 ' + running + ' 个' + (waiting ? '，还有 ' + waiting + ' 个在排队' : '') +
        (done ? '，已好 ' + done + ' 个' : '') + '。关掉这个面板没关系，但先别退出软件，不然程序可能只装一半、打不开。'));
    } else if (items.length) {
      const done = items.filter(u => u.status === 'done').length;
      const failed = items.filter(u => u.status === 'failed').length;
      const text = failed ? (done ? done + ' 个更新好了，' : '') + failed + ' 个没成功，原因写在下面。' : (items.length > 1 ? '全部 ' + done + ' 个都更新好了。' : '更新好了。');
      const again = items.filter(u => u.status === 'failed').map(u => u.id);
      box.replaceChildren(el('span', 'update-all-text', text));
      if (again.length > 1) box.append(button('全部重试', 'secondary', () => startUpdates(again)));
      box.append(button('知道了', 'link', async () => applyUpdates(await api.clearUpdates())));
      box.classList.toggle('bad', failed > 0);
    } else if (broken.length) {
      box.replaceChildren(el('span', 'update-all-text', broken.map(p => p.name).join('、') + ' 打不开了：程序没装完整，多半是上次更新被打断。'),
        button(broken.length > 1 ? '全部重装' : '一键重装', 'primary', () => startUpdates(broken.map(p => p.id))));
      box.classList.add('bad');
    } else if (old.length >= 2) {
      box.replaceChildren(el('span', 'update-all-text', old.length + ' 个 AI 有新版本：' + old.map(p => p.name).join('、')),
        button('全部更新', 'primary', () => startUpdates(old.map(p => p.id))));
    } else {
      box.replaceChildren();
    }
    if ((!items.length && !broken.length) || going.length) box.classList.remove('bad');
    show(box, box.childNodes.length > 0);
  }

  // A change from the main process: a step or a percentage is drawn in place (nothing re-plays); when one ends, the programs are
  // looked for again and the list is drawn anew.
  let redetecting = null;
  function applyUpdates(list) {
    const before = new Map(updating);
    updating.clear();
    for (const u of list) updating.set(u.id, u);
    const ended = list.some(u => ['done', 'failed', 'cancelled'].includes(u.status) && (!before.get(u.id) || before.get(u.id).status !== u.status));
    const shape = u => u ? u.status + '|' + Boolean(u.tail && u.tail.length) : '';
    const sameShape = list.length === before.size && list.every(u => shape(before.get(u.id)) === shape(u));
    if (ended) {
      if (!redetecting) redetecting = lookForPrograms().finally(() => { redetecting = null; renderHelpers(); });
      return;
    }
    if (!sameShape || ui.settings.hidden) { if (!ui.settings.hidden) renderHelpers(); return; }
    for (const u of list) patchTrack(u);
    renderUpdateAll(chosen());
  }

  function patchTrack(u) {
    const row = ui.list.querySelector('.helper[data-id="' + u.id + '"]');
    const old = row && row.querySelector('.update-track');
    if (!old) return;
    old.classList.toggle('is-slow', Boolean(u.slow));
    old.querySelector('.track-text').textContent = trackText(u);
    const fill = old.querySelector('.track-fill');
    if (fill) fill.style.width = Math.max(0, Math.min(100, u.percent || 0)) + '%';
    const versions = old.querySelector('.track-versions');
    if (!versions && u.from && u.to) old.querySelector('.track-head').append(el('span', 'track-versions', u.from + ' → ' + u.to));
    const pre = old.querySelector('.track-log pre');
    if (pre && u.tail) { pre.textContent = u.tail.join('\n'); pre.scrollTop = pre.scrollHeight; }
  }
  api.onUpdates(applyUpdates);
  api.onOpenHelpers(() => { closeOver(); openHelpers(); });
  // A run found an AI whose program cannot start: its card says so (and work goes to another AI meanwhile).
  // One changed because the quota will not last (quota-plan.js) opens the picture that shows it.
  api.onAiNotice((words, open, tone) => window.Isle.say($('isle'), { text: words, tone: tone || 'swap', keep: true, ...(open === 'quota' ? { onOpen: openCosts } : {}) }));
  api.onProvidersBroken(async () => {
    state = await api.state();
    renderHeader();
    if (atHome || !state.project) renderNudge();
    if (!ui.settings.hidden) { await lookForPrograms(); renderHelpers(); }
  });   // the app asked at start to put a broken AI program back

  // ---- terminal --------------------------------------------------------------------------------------------------------------
  async function openTerminal(p, kind) {
    await closeTerminal();
    show(ui.box, true);
    ui.tip.textContent = kind === 'install' || kind === 'update'
      ? (kind === 'update' ? '正在更新到最新版本' : '正在安装') + '，下面会显示过程。完成后这个窗口会提示结束。'
      : p.method === 'apikey'
        ? '这是通用编程助手 OpenCode，已经用你保存的 ' + p.name + ' Key 打开。第一次用时可以在里面选模型。'
        : '在下面的窗口里按提示登录 ' + p.name + '（可能会打开浏览器）。登录好了，点“我已登录好了”。';
    show(ui.done, kind === 'connect' && p.method === 'login');
    show(ui.progress, false);
    show(ui.bar, false);
    ui.closeTerminal.textContent = kind === 'install' || kind === 'update' ? '取消' : '关闭这个窗口';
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
    const was = terminalFor;
    if (terminalId !== null) await api.closeTerminal(terminalId);
    terminalId = null;
    terminalFor = null;
    if (term) term.dispose();
    term = null;
    show(ui.progress, false);
    show(ui.bar, false);
    show(ui.box, false);
    if (githubLoginWatch) githubLoggedIn();
    if (was && was.kind === 'connect' && (was.provider.id === 'claude' || was.provider.id === 'codex')) {
      state = await api.state();
      renderAll();
    }
    if (was && was.kind === 'connect' && was.provider.id !== 'github') await mendAfter('login');
  }

  api.onTerminalData(({ id, data }) => { if (id === terminalId && term) term.write(data); });
  // How far an install or update has come, and a warning when it is slow or still (progress.js).
  api.onTerminalProgress(({ id, level, text, percent }) => {
    if (id !== terminalId) return;
    ui.progress.textContent = text;
    ui.progress.className = level === 'ok' || level === 'done' ? 'muted' : 'warning';
    show(ui.progress, true);
    // A bar that fills when the total is known; otherwise a moving one (a <progress> without a value).
    if (level === 'done') ui.bar.value = 100;
    else if (typeof percent === 'number') ui.bar.value = percent;
    else ui.bar.removeAttribute('value');
    ui.bar.dataset.level = level;
    show(ui.bar, true);
  });
  api.onTerminalExit(async ({ id }) => {
    const exitedFor = terminalFor;
    if (exitedFor && exitedFor.provider.id === 'github') githubLoggedIn();
    if (id !== terminalId || !term) return;
    terminalId = null;
    term.write('\r\n\x1b[90m（这个窗口里的程序已经结束了，可以关闭）\x1b[0m\r\n');
    if (exitedFor && (exitedFor.kind === 'install' || exitedFor.kind === 'update')) {
      await lookForPrograms();
      renderHelpers();
      await mendAfter('install');
    } else if (exitedFor && exitedFor.kind === 'connect' && (exitedFor.provider.id === 'claude' || exitedFor.provider.id === 'codex')) {
      state = await api.state();
      renderHelpers();
      renderHeader();
      refreshRings();
    }
  });
  let fitRaf = 0;
  window.addEventListener('resize', () => {
    if (!fit || fitRaf) return;
    fitRaf = requestAnimationFrame(() => { fitRaf = 0; if (fit) fit.fit(); });
  });

  ui.done.addEventListener('click', async () => {
    if (!terminalFor) return;
    state = await api.setConnected(terminalFor.provider.id, true);
    await closeTerminal();
    renderAll();
  });
  ui.closeTerminal.addEventListener('click', closeTerminal);
  ui.connectNow.addEventListener('click', openHelpers);

  // ---- 设置：一间控制室 (control-room.js): AI 助手, 派活和花钱, 授权, 手机, notes and the rest on one page over the main area -------
  let roomLoading = null;   // what the page is reading as it opens; what comes on top of that waits for it
  const room = window.ControlRoom.mount({
    root: ui.settings, opener: ui.settingsButton, over: document.querySelector('.shell > main'),
    onOpen() {
      closePages();
      roomLoading = Promise.all([loadSettings(), loadHelpers(), loadPermits()]).finally(() => { roomLoading = null; });
      river = null;
      const reading = readRiver();
      room.whenSeen('cost-step', () => loadRiver(reading));   // read right away, poured in when it comes into view
      room.whenSeen('servers-step', servers.load);
      room.whenSeen('phone', loadPhone);   // a code to scan is good for 5 minutes: it is made when it comes into view
    },
    async onClose() {
      directPanel.open = false;
      directKey.value = '';
      helpersOpenSeq++;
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
  ui.settingsButton.addEventListener('click', () => { closeOver(); if (room.isOpen) room.close(); else openSettings(); });
  ui.settingsClose.addEventListener('click', () => room.close());

  // ---- 授权记录 & 用手机连接 (permits-drawer.js, phone-drawer.js) ---------------------------------------------------------------
  const { loadPermits } = window.createPermitsDrawer({
    ui, api, el, button, plainError,
    dayTime: ms => dayTime(ms),   // dayTime is defined further down: looked up when used, not here
    getRequest: id => requestsById.get(id),
    refreshHeader, showToast,
  });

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
      items.push({ cat: '需求', label: it.text, hint: state.project.name, keywords: it.text, run: () => openOutline(it) });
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
    items.push(
      { cat: '操作', label: leftShown() ? '收起项目栏' : '展开项目栏', hint: '⌘B', keywords: 'sidebar left projects', run: () => toggleLeft() },
      { cat: '操作', label: '打开 AI 助手', hint: '', keywords: 'ai helpers providers roles', run: () => openHelpers() },
      { cat: '操作', label: '打开设置', hint: '⌘,', keywords: 'settings preferences budget dispatch 设置 花钱 派活 预算 专业模式', run: () => openSettings() },
      { cat: '操作', label: '打开专家公寓', hint: '', keywords: 'expert office apartment 专家 公寓 规范', run: () => openExperts('all') },
      { cat: '操作', label: '浏览器小窗', hint: '', keywords: 'browser preview window 浏览器 小窗 网页', run: () => { closeOver(); window.superAgent.openBrowser(); } },
      { cat: '操作', label: '打开授权记录', hint: '', keywords: 'permits rules throttle', run: () => openPermits() },
      { cat: '操作', label: '用手机连接', hint: '', keywords: 'phone qr mobile', run: () => openPhone() },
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
    if (event.key === 'Escape') {
      if (inTerminal) return;
      if (ui.shotModal && !ui.shotModal.hidden) { ui.shotModal.hidden = true; return; }
      if (ui.palette && !ui.palette.hidden) { closePalette(); return; }
      if (isleAsk) { closeIsleAsk(); return; }
      if (ui.attentionPop && !ui.attentionPop.hidden) { closeAttention(); return; }
      if (ui.handsMenu && !ui.handsMenu.hidden) { closeHands(); return; }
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

  // ---- the outline (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const CHECKS = { auto: '自动检查', screenshot: '截图给你看', person: '需要你亲自试' };

  let openOutlineSeq = 0;
  async function openOutline(item, startDraft = false, planningOnly = false) {
    const floor = planningOnly ? null : floorOf.get(item.id);
    documentOpen = null;
    if (floor?.template === 'survey' || floor?.template === 'writing') {
      ++openOutlineSeq; current = item; researchOpen = false; researchView?.close(); documentOpen = item.id;
      renderMain(); return renderDocument();
    }
    if (floor && floor.template === 'research') return openResearch(item, floor);
    researchOpen = false;
    if (researchView) researchView.close();
    const seq = ++openOutlineSeq;
    current = item;
    outlineState = null;
    editingCard = null;
    workState = null;
    selected = null;
    userChose = false;
    boardPick = null;
    showAllOpinions = false;
    workLogBuffer = '';
    outlineLogBuffer = '';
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
    if (startDraft && current === item && s && !s.latest && !s.approval && !s.running && plannerConnected(s)) {
      await startPlanning();
    }
  }

  async function loadOutline() {
    const item = current;
    if (!item) return;
    try {
      const s = await api.outlineState(item.id);
      const work = s.approval ? await api.workState(item.id) : null;
      if (current !== item) return;
      outlineState = s;
      agentList = s.agents || [];
      workState = work;
      $('request-book').hidden = false;
      renderOutline();
      const t = troubleOf(item.id);
      if (t?.type === 'outline' && !s.running) ui.outlineError.replaceChildren(troubleCard(t.head, { request: item.id }));   // it failed while nobody looked
      else if (!t || s.running) ui.outlineError.querySelector('.trouble')?.remove();
      return s;
    } catch (error) {
      if (current === item) {
        if (!outlineState) { ui.outlineMeta.textContent = ''; $('request-book').hidden = true; }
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
    const stamp = JSON.stringify([current.id, latest.version, review]);
    box.hidden = false;
    if (box.dataset.stamp === stamp) return;
    box.dataset.stamp = stamp;
    const id = current.id;
    const body = window.ResearchCharts.review(review, { onChoice: api.reviewChoice ? async (item, side) => {
      try { await api.reviewChoice({ request: id, item, side }); await refresh(); } catch (error) { ui.error.textContent = plainError(error); }
    } : null });
    box.replaceChildren(el('summary', '', '会审记录 · ' + review.items.length + ' 条意见'), ...(body ? [body] : []));
  }
  function renderOutline() {
    const s = outlineState;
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
      ui.outlineFast.disabled = !(agentList && agentList.length);
      ui.outlineFast.hidden = s.professionalMode;
    }
    const inputs = $('professional-draft');
    inputs.hidden = !s.professionalMode || Boolean(latest);
    if (inputs.dataset.request !== current.id) {
      inputs.dataset.request = current.id; inputs.open = false;
      inputs.querySelector('div').replaceChildren();
    }
    if (!inputs.hidden && !inputs.querySelector('textarea')) {
      for (const [key, name] of Object.entries(window.ProfessionalView.fields)) {
        const label = el('label', 'tag', name), input = el('textarea');
        input.dataset.field = key; input.maxLength = 20000; input.placeholder = '留给 AI 拟定';
        label.append(input); inputs.querySelector('div').append(label);
      }
    }
    renderOutlineRefs((workState && workState.attachments) || s.attachments || []);
    ui.outlineMeta.textContent = latest
      ? '第 ' + latest.version + ' 版 · ' + (latest.author === 'ai' ? '由 ' + nameOf(latest.provider) + ' 整理' : '你修改的') +
        (approved ? ' · 已确认' : ' · 你可以直接改任何一处')
      : '';
    renderOutlineReview(latest);
    show(ui.outlineApproved, approved && !workState);
    if (approved) ui.outlineApproved.textContent = '✓ 第 ' + s.approval.version + ' 版大纲已确认。之后的开发和验收都按这一版来。';
    show(ui.outlineBar, Boolean(latest) && !approved && !s.running);
    if (latest && adoptedVersion !== latest.version) { adopted.clear(); adoptedVersion = latest.version; }
    // (2026-12-02) no 挑毛病 button: say it in the box below (「请 Gemini 挑毛病」), the one button under it does what the words say
    show(ui.outlineCritique, false);
    show(ui.criticChange, false);   // (2026-12-01) one button: with several AIs it opens the picker, defaults ticked
    ui.outlineCritique.textContent = agentList.length > 1 ? '请 AI 挑毛病（可选）'
      : '请 ' + defaultCritics().map(id => nameOf(id).replace(/（.*）/, '')).join('、') + ' 挑毛病（可选）';
    renderCriticPicker();
    renderAdopted();
    show(ui.workStatus, Boolean(workState));
    if (workState) renderWork(); else renderOffice();
    show(ui.outlineBody, true);
    const opened = boardPick !== null && latest && latest.outline.modules[boardPick];
    // a module the app added during the work is on the drums, not in the confirmed outline: no card of its own here
    const turning = opened || (boardPick !== null && latest && s.dials ? s.dials.modules[boardPick] : null);
    stageDials.render(current.id, latest && s.dials, { pick: turning ? turning.folder : null,
      locked: s.running || editingCard !== null || editingWho !== null, maker: latest && latest.author === 'ai' ? latest.provider : null });
    const cards = latest ? outlineCards(latest, approved, s.critiques || (s.critique ? [s.critique] : [])) : [];
    // The cards rise in once per version; after that a change (adopting a suggestion, opening a card) redraws them in place, still.
    const shown = current.id + '|' + (latest ? latest.version : 0);
    ui.outlineBody.classList.toggle('settled', ui.outlineBody.dataset.shown === shown);
    ui.outlineBody.dataset.shown = shown;
    // the goal and what came with it above the drums, the modules and the questions below them
    const top = $('outline-top');
    top.classList.toggle('settled', ui.outlineBody.classList.contains('settled'));
    top.replaceChildren(...cards.filter(c => c.dataset.place === 'top'));
    show(top, top.childElementCount > 0);
    ui.outlineBody.replaceChildren(...cards.filter(c => c.dataset.place !== 'top'));
    renderTech(latest);
    if (approved && !workState) {   // confirmed, but the work never started (for example: nobody was arranged to write code yet)
      const again = el('button', 'primary small', '开工');
      again.addEventListener('click', () => act(() => api.continueWork(current.id)));
      ui.outlineApproved.append(' ', again);
    }
    turnBook();
  }

  // Who does a module: shown on its card; "改" changes it (a new version of the outline, like any other change).
  // The role a module has for a step: its copy in the outline, or (not saved into the outline yet) the user's own.
  function roleName(o, id) {
    if (!id) return null;
    const role = (o.roles || []).find(r => r.id === id) || state.customRoles.find(r => r.id === id);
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
    const change = () => { editingWho = index; renderOutline(); };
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
      const role = (o.roles || []).find(r => r.id === id) || state.customRoles.find(r => r.id === id);
      const job = m.dispatch.extra && m.dispatch.extra[id];
      if (!role) continue;
      const act = extraOf(role) === 'act';
      extras.push({ ...face(job || m.dispatch.review, '「' + role.name + '」' + (roleTask(role, extraOf(role)) || (act ? '补充' : '也检查')) + (job ? '（' + whoLabel(job) + '）' : ''), role.name),
        effort: 0, kind: act ? 'write' : 'check' });
    }
    let action = null;   // which AI does it is turned on the drums above; here only whose requirements it follows
    if (!approved && [...(o.roles || []), ...state.customRoles].some(r => r.steps.includes('write') || r.steps.includes('review') || extraOf(r))) {
      action = el('button', 'mf-change who-change');
      action.type = 'button';
      action.title = '选角色';
      action.setAttribute('aria-label', '选角色');
      action.append(window.ModuleFigure.icon('write'));
      action.addEventListener('click', change);
    }
    const key = current.id + '|' + (m.folder || index), drawn = JSON.stringify([m.score, m.difficulty]);
    const fresh = ringsShown.get(key) !== drawn;
    ringsShown.set(key, drawn);
    row.append(window.ModuleFigure.row({ writer: { ...face(by.write.job, says.write, null, by.write.effort), proof: proofOf(m, 'write', by.write.job) }, checker: { ...face(by.review.job, says.review, null, by.review.effort), proof: proofOf(m, 'review', by.review.job) }, extras,
      score: m.score || null, level: m.difficulty, action, fresh, label: '由谁来做：' + says.write + '，' + says.review + extras.map(x => '，＋' + x.words).join(''),
      onLevel: approved ? null : value => {
        const next = clone(o), score = next.modules[index].score;
        if (value) score.set = value; else delete score.set;
        saveOutline(next);
      } }));
    const missing = [by.write.job, by.review.job].filter(j => !agentList.some(a => a.id === j.provider));
    if (missing.length && !approved) row.append(el('span', 'vague', nameOf(missing[0].provider) + ' 还没连接'));
    return row;
  }

  function whoForm(o, index) {
    const m = o.modules[index];
    const box = el('div', 'who-form');
    const unassigned = !(m.dispatch && m.dispatch.write && m.dispatch.review);   // no AI yet: the drums (stage-dials.js) are not there either
    const options = [];
    for (const a of agentList) for (const model of a.models) options.push({ value: a.id + '|' + (model.model || ''), text: a.name + '（' + model.label + '）' });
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
    for (const r of state.customRoles) if (!known.some(k => k.id === r.id)) known.push(r);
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
      editingWho = null;
      saveOutline(next);
    });
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { editingWho = null; renderOutline(); });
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
    show(ui.techBody, showTech);
    ui.techToggle.textContent = showTech ? '收起技术细节' : '查看技术细节（给 AI 看的，一般不用看）';
    const parts = [];
    if (o.technical) parts.push(el('div', 'tag', '整个项目'), el('pre', 'tech-text', o.technical));
    o.modules.forEach((m, i) => { if (m.tech) parts.push(el('div', 'tag', '模块 ' + (i + 1) + '：' + m.name), el('pre', 'tech-text', m.tech)); });
    ui.techBody.replaceChildren(...parts);
  }
  ui.techToggle.addEventListener('click', () => { showTech = !showTech; renderTech(outlineState.latest); });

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
    state = await api.state();
    renderHeader();
  }

  function flushWorkLog() {
    workLogRaf = 0;
    if (ui.workLog.hidden) return;
    if (ui.workLog.textContent !== workLogBuffer) {
      ui.workLog.textContent = workLogBuffer;
      ui.workLog.scrollTop = ui.workLog.scrollHeight;
    }
  }
  function flushOutlineLog() {
    outlineLogRaf = 0;
    if (ui.outlineLog.hidden) return;
    if (ui.outlineLog.textContent !== outlineLogBuffer) {
      ui.outlineLog.textContent = outlineLogBuffer;
      ui.outlineLog.scrollTop = ui.outlineLog.scrollHeight;
    }
  }

  let elapsedTimer = null;
  function syncElapsedTimer() {
    const runs = workState && workState.live ? (workState.runs || (workState.running ? [workState.running] : [])) : [];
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
    const id = current.id + '|' + kind, before = bookSeals.get(id), fresh = on && before === false;
    bookSeals.set(id, on);
    const slot = requestBook.page(key).querySelector('.leaf-stamp'), stands = Boolean(slot.firstChild);
    if (on !== stands || slot.dataset.request !== current.id) { slot.dataset.request = current.id; slot.replaceChildren(...(on ? [window.Seal.make(kind, { pressed: fresh })] : [])); }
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
    if (!workState) return;
    const w = workState, page = requestBook.page(naturalLeaf(w)), head = page.querySelector('.leaf-head');
    // delivered with nothing left to decide: opening it comes first, where it went is the small print at the end
    const last = w.applied && w.github?.pr?.state !== 'open';
    if (last ? page.lastElementChild !== ui.workStatus : head.nextElementSibling !== ui.workStatus) { if (last) page.append(ui.workStatus); else head.after(ui.workStatus); }
  }
  function turnBook() {
    const s = outlineState, w = workState, latest = s && s.latest;
    if (!current || !s) return;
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
    proof: (folder, side, job) => { const m = outlineState?.latest?.outline.modules.find(x => x.folder === folder); return m ? proofOf(m, side, job) : null; },
    send: (request, ops) => api.turnOutline(request, ops),
    saved: () => loadOutline(),
    failed: error => { ui.outlineError.textContent = plainError(error); },
    picked: folder => {
      const at = (outlineState.dials || outlineState.latest.outline).modules.findIndex(m => m.folder === folder);
      boardPick = at < 0 ? null : at;
      renderOutline();
    },
    changed: () => { if (current && outlineState && outlineState.latest) renderOutline(); },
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
    const move = outlineState?.moved?.[m.folder]?.[side];
    if (!move || move.to.provider !== job.provider || (move.to.model ?? null) !== (job.model ?? null)) return null;
    return window.ModuleFigure.proof(move, scoreKind(m.score_kind), nameOf(move.from.provider).replace(/（.*$/, ''));
  }
  const workLanes = window.WorkLanes.mount($('work-lanes'), { face: aiFace, onPick: index => pickModule(selected === index ? null : index) });
  // a module picked on a lane, in the office or in a list: its details open right under its lane, or, when it waits for you, on 验收
  function pickModule(index) {
    selected = index;
    userChose = true;
    renderWork();
    if (index === null) return;
    const m = workState.modules[index];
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
    const box = $('done-scroll'), ready = Boolean((w.applied || w.finished) && !w.live), id = current.id;
    if (!ready) { show(box, false); storySeen = ''; return; }
    const sig = [id, w.finished, w.applied, (w.tweaks || []).length, w.modules.map(m => m.steps?.[0]?.step ?? m.round).join()].join('|');
    if (sig === storySeen) return;
    storySeen = sig;
    try {
      const story = await api.readStory(id);
      if (storySeen !== sig || current?.id !== id) return;
      show(box, Boolean(story));
      if (story) await window.RequestScroll.thumb(box, { story, title: requestTitle(current.text), onOpen: from => openScroll(id, requestTitle(requestsById.get(id)?.text || current?.text), { story, from }) });
    } catch { storySeen = ''; show(box, false); }   // the finished work stays usable without its picture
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
    const all = [...requestsById.values()].filter(r => r.work), newest = [...all].sort((a, b) => (b.work.started_at || 0) - (a.work.started_at || 0));
    const pick = which ? newest.find(r => String(r.text || '').includes(which)) : (current && !ui.outline.hidden && all.find(r => r.id === current.id)) || newest.find(r => r.work.applied) || newest[0];
    if (!pick) { showToast(which ? '没找到开工过的「' + which + '」' : '还没有开工过的需求可以回放'); return; }
    openScroll(pick.id, requestTitle(pick.text), { play: true });
  }

  function renderWork() {
    const w = workState;
    if (selected === null && !userChose) {
      const needs = w.modules.find(m => m.state === 'accepting' || m.state === 'failed');
      if (needs) selected = needs.index;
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
      if (!w.live.stopping) main = button('停下', 'secondary', () => act(() => api.stopWork(current.id)));
    } else if (w.github && (w.finished || w.applied) && githubStatus(w, status)) {
      main = githubMain(w);
    } else if (w.applied) {
      status.push(el('div', 'goal', '✓ 全部完成，已经放进你的项目文件夹（' + w.applied_files.length + ' 个文件）。'));
      if (applyNote) status.push(el('div', 'note', applyNote));
      main = button('打开项目文件夹', 'secondary', () => openProjectFolder(state.project.folder, current.id, 'project', ui.outlineError));
    } else if (w.finished) {
      const tweak = (w.tweaks || []).find(t => !t.applied);
      status.push(el('div', 'goal', tweak ? '✓ 改好了：“' + tweak.text + '”' : '✓ 全部 ' + w.modules.length + ' 个模块都验收通过了。'),
        el('div', 'note', tweak ? '改动现在在软件自己的工作副本里，可以先在沙盒里试玩，满意再放进你的项目文件夹。'
          : '做好的东西现在在软件自己的工作副本里，可以先在沙盒里打开试试；放进项目文件夹前会列出改动的文件，再问你一次。'),
        link('打开做好的文件（工作副本）', () => openProjectFolder(state.project.folder, current.id, 'work', ui.outlineError)));
      const pBar = previewBar(current.id, null, null, w.previewOpener);
      if (pBar) status.push(pBar);
      const spent = costBlock(w);
      if (spent) status.push(spent);
      main = button('放进我的项目文件夹', 'primary', () => act(async () => {
        const result = await api.applyWork(current.id);
        if (result.applied) {
          workLogBuffer = '';
          ui.workLog.textContent = '';
          applyNote = result.auto ? '这次按你的习惯自动放行，没有再问你（可以在「授权记录」里撤销）。'
            : result.learned ? '你已经连续 ' + PERMIT_LEARN_AFTER + ' 次同意「' + result.learned + '」，这个项目以后自动放行。不想这样可以在「授权记录」里撤销。' : '';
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
      if (confirm) main = button('都按推荐', 'primary', () => act(() => api.answerRecommended(current.id)));
      else if (!waiting && !blocked) main = button('继续做', 'primary', () => act(() => api.continueWork(current.id)));
    }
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
      pill.append(document.createTextNode('省心托管中 · 途中免打断 '), link('改为逐项验收', () => act(() => api.setDeferPerson(current.id, false, false))));
      progressNote.append(pill);
    }
    ui.workStatus.replaceChildren(row, ...(progressNote.childNodes.length && progressNote.textContent ? [progressNote] : []));
    workLanes.update(current.id, w, { selected, elapsed: run => (run && typeof run.started_at === 'number' && window.Activity ? window.Activity.elapsedWords(Math.max(0, Date.now() / 1000 - run.started_at)) : '') });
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
    const host = el('div'), request = current.id, key = request + ':' + w.github.pr.head;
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
        link('在 GitHub 上看改动', () => api.githubOpen(current.id).catch(() => {})));
      status.push(reviewFeedback(w));
      const pBar = previewBar(current.id, null, null, w.previewOpener);
      if (pBar) status.push(pBar);
    } else if (pr && pr.state === 'merged' && w.applied) {
      status.push(el('div', 'goal', '✓ 已合并进 GitHub 上的「' + w.github.link.branch + '」。'),
        el('div', 'note', pr.synced === false ? (pr.syncWords || '电脑上的项目文件夹没能自动更新。') : '电脑上的项目文件夹也更新好了。'),
        link('在 GitHub 上看', () => api.githubOpen(current.id).catch(() => {})));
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
      return button('合并', 'primary', () => act(async () => { await api.githubMerge(current.id); }));
    }
    if (pr && pr.state === 'merged' && w.applied) {
      return button('打开项目文件夹', 'secondary', () => openProjectFolder(state.project.folder, current.id, 'project', ui.outlineError));
    }
    if ((w.finished && !w.applied) || (pr && pr.state === 'closed')) {
      return button(pr && (pr.error || pr.state === 'closed') ? '再提交一次' : '提交到 GitHub', 'primary', () => act(async () => { await api.githubDeliver(current.id); }));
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
    const request = current.id, key = request + '|' + c.number;
    const box = el('div', 'decision-card going check-card');
    const art = workState.artifacts && workState.artifacts[String(c.module)];
    if (art && !art.blank && (art.desktop || art.mobile)) {
      const src = art.desktop || art.mobile, shot = el('button', 'check-shot'), img = el('img');
      shot.type = 'button'; shot.title = '点开放大'; img.src = src; img.alt = '「' + (workState.modules[c.module]?.name || '') + '」的样子';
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
      if (choice === 0 && !reducedMotion() && current?.id === request && box.isConnected) {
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
    const waiting = workState.modules.filter(m => (m.state === 'accepting' || m.state === 'failed') && m.index !== selected);
    const allAccepting = workState.modules.filter(m => m.state === 'accepting');
    const going = (workState.decisions || []).filter(c => c.going);
    show(ui.decisions, waiting.length > 0 || going.length > 0);
    if (!waiting.length && !going.length) { ui.decisions.replaceChildren(); return; }
    cardAt = Math.max(0, Math.min(cardAt, going.length - 1));
    const head = el('div', 'decisions-head');
    head.append(el('div', 'note', going.length ? '先按推荐做下去了，还没放进项目，随时可以改' : '还有 ' + waiting.length + ' 处等你决定'));
    const all = !waiting.length && !allAccepting.length && workState.modules.every(m => m.done);   // then the page's own button says it
    if (going.length >= 2 && !all) head.append(button('都按推荐（' + going.length + ' 个）', 'secondary small', () => act(() => api.answerRecommended(current.id))));
    if (allAccepting.length >= 2) {
      head.append(button('全部待验收一键通过（' + allAccepting.length + ' 个模块）', 'primary small', () => act(() => api.decideAll(current.id, null))));
    }
    const shown = going.length ? current.id + '|' + going[cardAt].number : '';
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
  function birdPicture() {
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 32 24');
    pic.setAttribute('class', 'bird-pic');
    pic.setAttribute('aria-hidden', 'true');
    const add = (tag, attrs) => {
      const e = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      pic.append(e);
      return e;
    };
    add('polygon', { points: '9,15 2,11 4,18', class: 'bird-body' });
    add('ellipse', { cx: '15', cy: '15', rx: '8', ry: '5.5', class: 'bird-body' });
    add('circle', { cx: '22.5', cy: '10.5', r: '4', class: 'bird-body' });
    add('polygon', { points: '26,9.5 31,11 26,12.5', class: 'bird-beak' });
    add('circle', { cx: '23.5', cy: '9.6', r: '0.9', class: 'bird-eye' });
    add('path', { d: 'M12 14 Q8 3 18 5 Q17 10 15 14 Z', class: 'bird-wing' });
    add('line', { x1: '13', y1: '20', x2: '12', y2: '23.5', class: 'bird-leg' });
    add('line', { x1: '17', y1: '20', x2: '18', y2: '23.5', class: 'bird-leg' });
    return pic;
  }
  // Claude, ChatGPT (Codex) and Antigravity (Gemini) are drawn as little pixel figures that act out a routine while they work
  // (mascots.js); the other AIs keep the bird.
  const mascotPicture = provider => window.Mascots.picture(provider);
  // ---- the meeting room while the request is planned (building.js): the planning AI, the critics, the experts, the project assistant ----
  // While the request is being planned it is one meeting room (on the planning card); once the work starts, the building sits on the
  // request's page under the status. A click on a room opens that module below; a click on someone says what they do.
  const officeHost = el('div', 'office-host');
  let meetingRoom = null;
  function officeExperts() {
    const outlineRoles = (outlineState && outlineState.latest && outlineState.latest.outline && outlineState.latest.outline.roles) || [];
    return [...new Set(outlineRoles.map(r => r.name).concat((floorsData.lobby || [])).filter(Boolean))];
  }
  function officeInfo(f) {
    const head = el('div', 'office-pop-head'), pop = el('div', 'office-pop');
    head.append(el('span', 'name', f.name), link('关上', () => meetingRoom.unpick()));
    const role = f.expert && [...(outlineState?.latest?.outline?.roles || []), ...(state.customRoles || [])].find(x => x.name === f.name);
    pop.append(head, el('div', 'member-duty', role && role.summary ? '负责：' + role.summary : f.text));
    if (strengthsOf(f.provider)) pop.append(el('div', 'note office-pop-strengths', '擅长：' + strengthsOf(f.provider)));
    return [pop];
  }
  function renderOffice() {
    const s = outlineState;
    const planningNow = Boolean(current && s && s.running && !workState && (s.progress?.kind !== 'critique' && (s.progress || /规划|整理|细化/.test(ui.outlineRunningText.textContent))));
    if (!planningNow || !window.Building) { officeHost.remove(); return; }
    meetingRoom ||= window.Building.mount(officeHost, { picture: mascotPicture, info: officeInfo });
    if (officeHost.parentNode !== ui.outlineRunning) ui.outlineRunning.append(officeHost);
    meetingRoom.update({ planner: s.planner, critics: autoCritics(s.planner), experts: officeExperts(), assistant: projectHub?.coordinatorJob?.provider });
  }

  // When a module waits for the user, the card shows only what to do: the pending checks, each with how to try it and two buttons.
  // Everything else (who does it, folders, every check, the parts, the history) folds into 「更多细节」, which stays open once opened.
  let moreOpen = false;
  function criteriaList(m, only) {
    const crit = el('ul', 'crit accept');
    const request = current.id;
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
    if (agentList && agentList.length) {
      for (const a of agentList) {
        for (const mod of a.models || [{ model: null, label: '默认模型' }]) {
          out.push({ provider: a.id, model: mod.model, label: a.name + ' · ' + (mod.label || (mod.model === null ? '默认模型' : mod.model)) });
        }
      }
      return out;
    }
    for (const p of (state.providers || []).filter(x => x.chosen && x.ready)) {
      out.push({ provider: p.id, model: null, label: p.name + ' · 默认模型' });
    }
    return out;
  }

  // 开工后换人: who does this module from its next step on, when it is no longer who it was handed to, and the way to the drums
  function turnedLine(m) {
    if (m.done || !outlineState?.dials || outlineState.dials.over) return [];
    const now = outlineState.dials.modules[m.index], line = el('div', 'who-does');
    if (now && ['write', 'review'].some(s => now[s].provider !== m.dispatch[s].provider || now[s].model !== (m.dispatch[s].model ?? null))) {
      line.append('从下一步起：' + whoLabel(now.write) + ' 写，' + whoLabel(now.review) + ' 检查 ');
    }
    line.append(link('换人', () => { boardPick = m.index; renderOutline(); requestBook.turn('plan', { user: true }); }));
    return [line];
  }

  function renderDetail() {
    const m = selected === null ? null : workState.modules[selected];
    show(ui.detail, Boolean(m));
    if (!m) return;
    const request = current.id;
    const hadFocus = document.activeElement && ui.detail.contains(document.activeElement)
      ? { key: document.activeElement.dataset && document.activeElement.dataset.draftKey,
        start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
    const deciding = m.state === 'accepting' || m.state === 'failed';
    ui.detail.classList.toggle('decision', deciding);
    const lane = workLanes.row(m.index);
    if (deciding ? ui.detail.previousElementSibling !== ui.decisions : lane && ui.detail.previousElementSibling !== lane) (deciding ? ui.decisions : lane).after(ui.detail);
    const parts = [];
    if (deciding) parts.push(el('div', 'decision-banner', m.state === 'accepting' ? '需要你决定：验收这个模块' : '需要你决定：这个模块没做成'));
    const asked = m.state === 'accepting' && (workState.decisions || []).find(c => c.module === m.index && c.status === 'waiting');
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
      const request = current.id;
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
          if (current && current.id === request) { await loadOutline(); await refreshHeader(); }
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
    const modPreview = m.commit && !workState.applied ? previewBar(current.id, m.index, null, null, { compact: true }) : null;
    const race = arenaBox(m);
    if (m.professional) parts.push(window.ProfessionalView.report(m.professional, {
      part: 'module', index: m.index, openPr: () => api.githubOpen(request), read: (...args) => api.reportDiff(request, ...args),
    }));
    if (deciding) {
      if (art) parts.push(art);
      if (modPreview) parts.push(modPreview);
      if (race) parts.push(race);
      if (retry) parts.push(retry);
      const pending = m.criteria.filter(c => c.result === 'pending');
      if (pending.length) {
        const bar = el('div', 'batch-bar');   // passing several at once is under the list (criteriaList), with their reasons
        bar.append(button('剩余全部交给 AI 托管做完', 'secondary small', () => act(async () => {
          await api.setDeferPerson(current.id, true, true);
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
      const talk = (workState.messages || []).some(x => x.from === m.index || x.to === m.index);
      parts.push(...facts, ...(art ? [art] : []), ...(modPreview ? [modPreview] : []), ...(race ? [race] : []), dev, el('div', 'tag', '验收标准'), criteriaList(m),
        ...(talk ? [el('div', 'tag', '和别的模块的消息'), messageList(workState.messages, m.index)] : []),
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
  function developmentDetails(m) {
    const box = el('div', 'dev');
    if (m.parts && m.parts.length) {
      box.append(el('div', 'tag', m.done ? '功能组成（点开看代码）' : '功能组成（最近写好的版本，点开看代码）'));
      const list = el('ul', 'parts');
      for (const p of m.parts) {
        const li = el('li');
        const open = el('button', 'part');
        open.append(el('span', 'part-name', p.name), el('span', 'part-what', p.what), el('span', 'part-where', p.file + ' · 第 ' + p.start + '–' + p.end + ' 行'));
        open.addEventListener('click', () => openCode(m, p));
        li.append(open);
        list.append(li);
      }
      box.append(list);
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
    getCurrentId: () => current.id,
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
    const send = () => shareInto(shares, m.index, () => api.shareModule(current.id, m.index), renderDetail);
    if (st) return shareStatus(st, () => { shares.delete(m.index); renderDetail(); }, send);
    const box = el('div', 'share');
    box.append(el('div', 'tag', lib ? '这个模块已经存进你的模块库（只在这台电脑上），以后的需求可以直接复用。' : '模块库'),
      button('分享到愚公', 'secondary', send));
    return box;
  }

  async function openGithub(thenRefresh = false) {
    if (thenRefresh) githubLoginWatch = true;
    room.open('helpers');
    await openTerminal({ id: 'github', name: 'GitHub', method: 'login' }, 'connect');
    ui.tip.textContent = '在下面的窗口里按提示登录 GitHub（会打开浏览器）。登录好了关掉这个窗口就行。';
    show(ui.done, false);
  }

  const previewView = new Map();   // key -> launch view for sandbox preview
  api.onLaunchChanged(message => {
    if (message.view) launchView.set(message.request, message.view);
    else launchView.delete(message.request);
    if (current && message.request === current.id && workState && workState.applied) renderWork();
  });
  api.onPreviewChanged(message => {
    if (message.view) previewView.set(message.key, message.view);
    else previewView.delete(message.key);
    if (current && workState && (message.key === current.id || message.key.startsWith(current.id + ':'))) renderWork();
  });
  api.onArenaChanged(async message => {
    if (current && message.request === current.id && workState) {
      workState = await api.workState(current.id).catch(() => workState);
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
          if (r && r.artifacts && workState) workState.artifacts = r.artifacts;
          if (!r || !r.captured) ui.outlineError.textContent = '这个模块没有可直接截图的静态网页入口';
          renderWork();
        } catch (error) { ui.outlineError.textContent = plainError(error); }
      }));
    }
    return box;
  }

  function artifactBox(m) {
    const art = workState && workState.artifacts && workState.artifacts[String(m.index)];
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
        const pending = m.state === 'done' && workState.finished ? [{index:0,text:'修改这一版'}] : m.criteria.filter(c => c.result === 'pending');
        if (pending.length && ['accepting','done'].includes(m.state) && art.points?.[view]?.length && art.commit && m.commit?.startsWith(art.commit)) {
          const request = current.id, step = m.steps.at(-1).step_no;
          fig.append(button('点出要改的地方', 'link', () => window.pointFeedback({
            src, anchors:art.points[view], criteria:pending, view,
            send:points => api.pointFeedback(request, m.index, step, art.at, points),
            onDone:() => { if (current?.id === request) loadOutline(); },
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
    if (!workState || workState.applied) return null;
    const race = workState.arenas && workState.arenas[String(m.index)];
    const writers = agentList.filter(a => !m.dispatch || a.id !== m.dispatch.review.provider);   // the checker never writes a version
    const canStart = !m.done && writers.length >= 2 && !workState.live && (!race || race.status !== 'running');
    if (!race && !canStart) return null;
    const box = el('div', 'arena-box');
    const head = el('div', 'arena-head');
    head.append(el('div', 'tag', '双 AI 赛马比选（各做一版，挑你最顺眼的）'));
    if (canStart) {
      head.append(button(race ? '重新比选一次' : '让两家 AI 各做一版让我挑', 'secondary small', async () => {
        ui.outlineError.textContent = '';
        try {
          const r = await api.arenaStart(current.id, m.index);
          if (r && r.started) { workState = await api.workState(current.id); renderWork(); }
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
      const shot = workState.artifacts && workState.artifacts[String(m.index) + '-' + c.tag];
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
          try { await api.previewLaunch(current.id, m.index, c.tag); } catch (error) { ui.outlineError.textContent = plainError(error); }
        }));
        if (race.picked !== c.tag) {
          actions.append(button('就用这版', 'primary small', () => act(() => api.arenaAdopt(current.id, m.index, c.tag))));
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
        if (batch.error && current && batch.request === current.id) ui.outlineError.textContent = batch.error;
        if (current && batch.request === current.id && outlineState && outlineState.approval) {
          try {
            workState = await api.workState(current.id);
            // the drums follow the work: a module finished, or one the app added (outline-gaps.js)
            const lines = outlineState.dials?.modules;
            if (lines && (lines.length !== workState.modules.length || lines.some((m, i) => m.done !== workState.modules[i].done))) {
              const fresh = await api.outlineState(batch.request);
              if (current?.id === batch.request) outlineState = { ...outlineState, dials: fresh.dials };
            }
            // A module that needs the user is always opened; otherwise only what the user picked in the tree.
            const needs = workState.modules.find(m => m.state === 'accepting' || m.state === 'failed');
            if (batch.paused && needs) { selected = needs.index; userChose = false; }
            else if (!userChose) selected = needs ? needs.index : null;
            if (current?.id === batch.request) renderOutline();   // the person may have left this page meanwhile
          } catch (error) { ui.outlineError.textContent = plainError(error); }
        }
        await refreshHeader();
        if (batch.reloadProjects) projectsSoon();
      }
    } finally {
      workSyncBusy = false;
    }
  }

  let floorsTimer = null;
  // the floors are reloaded with the project in front; also under a request's page while the floating 白板 is up (it draws them)
  const floorsSoon = () => { clearTimeout(floorsTimer); floorsTimer = setTimeout(() => {
    if (!atHome && state.project && (!current || (boardFull && !boardFull.hidden))) loadFloors();
    projectsSoon();
  }, Math.max(400, turning())); };
  if (api.onFloorsChanged) api.onFloorsChanged(message => {
    teamChanged(message);
    floorsSoon(); if (documentOpen && message?.request === documentOpen) renderDocument();
  });
  if (api.onResearchChanged) api.onResearchChanged(message => {
    teamChanged(message);
    if (researchOpen && researchView && message && message.request === researchView.request) researchView.refresh();
    stageView?.refresh('lab');
    floorsSoon();
  });
  if (api.onResearchOutput) api.onResearchOutput(message => {
    // the capsule's line grows as the training prints
    const live = window.IsleFigure.training(message?.live?.series);
    if (live) for (const p of projectsCache) for (const f of p.brief?.floors || []) for (const r of f.rooms || []) if (r.id === message.request) { r.live = { ...live, label: r.live?.label || live.label }; renderIsle(); }
    if (researchOpen && researchView && message && message.request === researchView.request) researchView.output(message.chunk, message.live);
  });

  api.onWorkEvent(message => {
    if (message.kind !== 'progress') riverChanged();
    if (message.kind === 'progress') {
      if (current && message.request === current.id) {
        workLogBuffer = (workLogBuffer + message.text).slice(-20000);
        if (!ui.workLog.hidden && !workLogRaf) workLogRaf = requestAnimationFrame(flushWorkLog);
      }
      return;
    }
    const prev = workSyncQueued || { request: message.request, paused: false, reloadProjects: false, error: null };
    floorsSoon();
    teamSoon();
    if (message.kind === 'error') prev.error = message.message;
    if (message.kind === 'paused') prev.paused = true;
    if (message.kind !== 'step') prev.reloadProjects = true;
    if (current && message.request === current.id) prev.request = message.request;
    workSyncQueued = prev;
    drainWorkSync();
  });
  api.onWorkClosing(() => show(ui.workClosing, true));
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
    const edit = editingCard === 'professional' && !approved;
    if (!approved && !edit) card.append(editLink(() => { editingCard = 'professional'; renderOutline(); }));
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
    const autoSummary = current && !approved ? autopilotNotice.get(current.id) : null;
    if (autoSummary) {
      const banner = el('div', 'autopilot-banner');
      const left = el('div');
      left.append(el('b', null, '省心托管已打磨好大纲'), document.createTextNode('：' + autoSummary + '。确认无误直接点下方「开工」即可（仍可修改任何一项）。'));
      banner.append(left);
      cards.push(banner);
    }
    cards.push(editingCard === 'goal' ? goalForm(o) : (() => {
      const card = el('div', 'card');
      if (!approved) card.append(editLink(() => { editingCard = 'goal'; renderOutline(); }));
      card.append(el('div', 'tag', '一句话目标'), el('div', 'goal', o.goal));
      return card;
    })());
    if (outlineState.professionalMode) cards.push(professionalOutline(o, approved));
    for (const card of cards) card.dataset.place = 'top';
    if (boardPick !== null && boardPick >= Math.max(o.modules.length, outlineState.dials?.modules.length || 0)) boardPick = null;
    const big = scaleCard(o, approved);
    if (big) cards.push(big);
    if (o.modules.length) cards.push(whiteboard(o, latest, approved));
    const grown = grownCard(o, approved);
    if (grown) cards.push(grown);
    const suggested = suggestedCard(o, approved);
    if (suggested) cards.push(suggested);
    if (editingCard === 'new') cards.push(moduleForm(o, o.modules.length));
    else if (typeof editingCard === 'number') cards.push(moduleForm(o, editingCard));
    else if (boardPick !== null && o.modules[boardPick]) cards.push(moduleCard(o, boardPick, approved, vague));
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
    const asked = 'scale.no.' + current.id;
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
      button('同意，各自细化', 'primary small', () => runRefine(todo.map(a => a.name)), outlineState.running));
    card.append(list, el('div', 'note', '每个部分多用 1 次 AI，细化完你再看一遍大纲、确认开工。'), actions);
    return card;
  }

  async function runRefine(names) {
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    outlineState = { ...outlineState, running: true };
    ui.outlineRunningText.textContent = '正在请' + names.join('、') + '的负责人细化设计……';
    renderOutline();
    const results = await Promise.allSettled(names.map(name => api.runPlanner(current.id, 'refine', '', name)));
    const failed = results.map((r, i) => r.status === 'rejected' ? names[i] + '：' + plainError(r.reason) : null).filter(Boolean);
    await loadOutline();
    if (failed.length) ui.outlineError.textContent = failed.join('；');
  }

  // The roles the planning AI made for this request (not in the user's team), and the team's rules this outline follows. A made role
  // can be kept in the team with one click, or (before the outline is confirmed) not used this time.
  const aiMade = (o, r) => !(state.customRoles || []).some(x => x.id === r.id || x.name === r.name);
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
    const list = approved ? [] : (o.suggested_roles || []).filter(r => !(state.customRoles || []).some(x => x.id === r.id));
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
      state = result.state;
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
    if (!approved) head.append(editLink(() => { editingCard = index; renderOutline(); }));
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
    body.append(editingWho === index ? whoForm(o, index) : whoLine(m, index, approved, o));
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
      const node = el('button', 'board-node' + (boardPick === i ? ' picked' : ''));
      node.dataset.index = String(i);
      node.setAttribute('aria-pressed', String(boardPick === i));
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
        boardPick = boardPick === i ? null : i;
        editingCard = null;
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
      const li = el('li', 'suggestion' + (taken ? ' taken' : '') + (!showAllOpinions && n >= OPINIONS_SHOWN ? ' extra' : ''));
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
      card.append(button(showAllOpinions ? '收起' : '再看 ' + (rows.length - OPINIONS_SHOWN) + ' 条', 'link opinion-more', () => { showAllOpinions = !showAllOpinions; renderOutline(); }));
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

  function renderCriticPicker() {
    show(ui.criticPicker, pickingCritics);
    if (!pickingCritics) { ui.criticPicker.replaceChildren(); return; }
    if (!criticChoice) criticChoice = new Set(defaultCritics());
    const boxes = agentList.map(a => {
      const label = el('label', 'critic-choice' + (criticChoice.has(a.id) ? ' on' : ''));
      label.dataset.id = a.id;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = criticChoice.has(a.id);
      box.addEventListener('change', () => { if (box.checked) criticChoice.add(a.id); else criticChoice.delete(a.id); renderCriticPicker(); });
      label.append(box, el('span', null, a.name + (a.id === outlineState.planner ? '（写大纲的）' : '')));
      return label;
    });
    const go = button('开始挑毛病（' + criticChoice.size + ' 家）', 'primary small', () => runCritics([...criticChoice]));
    go.disabled = criticChoice.size === 0;
    const row = el('div', 'critic-row');
    row.append(...boxes);
    const actions = el('div', 'actions');
    actions.append(button('取消', 'secondary small', () => { pickingCritics = false; renderOutline(); }), go);
    ui.criticPicker.replaceChildren(el('div', 'tag', '请哪些 AI 挑毛病？可以选几家，它们同时看，各自列出建议'), row, actions);
  }

  // Who gives a second opinion by default: every connected AI except the one that wrote the outline (or, with only one AI, that one).
  function defaultCritics() {
    if (criticChoice && criticChoice.size) return [...criticChoice];
    if (autoCritics(outlineState.planner).length) return autoCritics(outlineState.planner);
    const others = agentList.map(a => a.id).filter(id => id !== outlineState.planner);
    return others.length ? others : outlineState.reviewer ? [outlineState.reviewer] : [];
  }

  async function runCritics(ids) {
    pickingCritics = false;
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    outlineState = { ...outlineState, running: true };
    ui.outlineRunningText.textContent = '正在请 ' + ids.map(nameOf).join('、') + ' 挑毛病……';
    renderOutline();
    const results = await Promise.allSettled(ids.map(id => api.runPlanner(current.id, 'critique', '', id)));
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
      const before = outlineState.latest;
      await stageDials.flush();   // a turn of the drums still being saved goes first, and this edit keeps it
      if (outlineState.latest.version !== before.version) for (const m of outline.modules) {
        const was = before.outline.modules.find(x => x.folder === m.folder), now = outlineState.latest.outline.modules.find(x => x.folder === m.folder);
        if (was && now && JSON.stringify(was.dispatch) === JSON.stringify(m.dispatch)) m.dispatch = clone(now.dispatch);
      }
      await api.editOutline(current.id, outline, outlineState.latest.version);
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
    if (!outlineState?.professionalMode || outlineState.latest) return undefined;
    return Object.fromEntries([...$('professional-draft').querySelectorAll('textarea')].filter(input => input.value.trim())
      .map(input => [input.dataset.field, input.value.trim()]));
  }
  async function runPlanner(kind) {
    if (!current || !outlineState || outlineState.running) return;
    const request = current.id;
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    outlineState = { ...outlineState, running: true };
    ui.outlineRunningText.textContent = kind === 'critique' ? '正在请 ' + nameOf(outlineState.reviewer) + ' 挑毛病……'
      : '正在启动规划';
    renderOutline();
    try {
      await api.runPlanner(request, kind, kind === 'revise' ? revisionNote() : '', null, draftDecisions(), ui.outlineNote.value.trim());
      if (current && current.id === request && kind === 'revise') { ui.outlineNote.value = ''; adopted.clear(); }
    } catch (error) {
      if (!current || current.id !== request) return;   // the user went on to another request meanwhile
      if (error && /已取消/.test(plainError(error))) { await loadOutline(); return; }
      await loadOutline();
      showTrouble(ui.outlineError, plainError(error), plannerHelp(kind));
      return;
    }
    if (!current || current.id !== request) return;
    await loadOutline();
    // the 点评席: each new version is looked at right away by the AIs the user seated there
    const bench = (kind === 'draft' || kind === 'revise') ? autoCritics(outlineState.planner) : [];
    if (bench.length) await runCritics(bench);
  }

  // What starts by itself when a request is opened for the first time: a small change the coordinator sent to 小改动快车道 is written
  // once and checked once (the usual start approval still applies); everything else is planned as before.
  async function startPlanning() {
    if (outlineState && outlineState.lane === 'fast' && !outlineState.professionalMode) {
      const request = current && current.id;
      try {
        const res = await api.fastStart(request);
        if (res && res.approved) { ui.outlineError.textContent = ''; showToast('这是个小改动：不拟大纲，直接由一家写、另一家查'); }
        if (current && current.id === request) await loadOutline();
        return;
      } catch (error) {
        if (!current || current.id !== request) return;
        ui.outlineError.textContent = plainError(error);
        return;
      }
    }
    return state.autopilot ? runAutopilotPlan() : runPlanner('draft');
  }

  async function runAutopilotPlan() {
    if (!current) return;
    const reqId = current.id;
    const stillHere = () => Boolean(current && current.id === reqId);
    const stepsDone = [];
    ui.outlineError.textContent = '';
    ui.outlineLog.textContent = '';
    outlineLogBuffer = '';
    const markBusy = text => {
      outlineState = { ...outlineState, running: true };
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
      if (!stillHere() || !outlineState || !outlineState.latest || outlineState.approval) return;

      // 2. Cross-AI critique (all other connected AIs, in parallel)
      // the AIs the user seated on the 点评席; with nobody seated, the one usual second opinion (not every connected AI: quota)
      const bench = autoCritics(outlineState.planner);
      const critics = bench.length ? bench : [outlineState.reviewer].filter(id => id && id !== outlineState.planner);
      if (critics.length) {
        markBusy('省心托管（2/4）：正在请 ' + critics.map(nameOf).join('、') + ' 交叉挑毛病……');
        await Promise.allSettled(critics.map(id => api.runPlanner(reqId, 'critique', '', id)));
        if (!stillHere()) return;
        await loadOutline();
        if (!stillHere() || !outlineState || !outlineState.latest || outlineState.approval) return;
      }

      // 3. Auto-adopt all suggestions & fix vague criteria in one revision pass
      const latestCritiques = (outlineState.critiques || []).filter(c => c.version === outlineState.latest.version);
      const suggestions = [];
      for (const c of latestCritiques) for (const sg of c.suggestions || []) suggestions.push(suggestionWords(sg));
      const vagueCount = (outlineState.latest.vague || []).length;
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
        if (!stillHere() || !outlineState || !outlineState.latest || outlineState.approval) return;
      }

      // 4. Auto-refine big-project areas in parallel
      const o = outlineState.latest.outline;
      const areas = scaleAdvice(o).length ? (o.scale && o.scale.areas || []) : [];
      const refined = (o.scale && o.scale.refined) || [];
      const todoAreas = areas.filter(a => !refined.includes(a.name)).map(a => a.name);
      if (todoAreas.length) {
        markBusy('省心托管（4/4）：正在请 ' + todoAreas.join('、') + ' 负责人细化设计……');
        await Promise.allSettled(todoAreas.map(name => api.runPlanner(reqId, 'refine', '', name)));
        if (!stillHere()) return;
        stepsDone.push('细化 ' + todoAreas.join('、') + ' 设计');
        await loadOutline();
        if (!stillHere() || !outlineState || !outlineState.latest || outlineState.approval) return;
      }

      // 5. Auto-fill any remaining unanswered questions with the first (recommended) option so user can approve in 1 click
      const finalOutline = outlineState.latest.outline;
      const openQs = (finalOutline.questions || []).filter(q => q.answer === null && q.options && q.options.length);
      if (openQs.length) {
        const next = clone(finalOutline);
        for (const q of next.questions) if (q.answer === null && q.options && q.options.length) q.answer = q.options[0];
        await api.editOutline(reqId, next, outlineState.latest.version);
        if (!stillHere()) return;
        stepsDone.push('按推荐预填 ' + openQs.length + ' 个默认项');
        await loadOutline();
      }
      autopilotNotice.set(reqId, stepsDone.join(' → '));
      renderOutline();
      if (state.handsOff === 'full') {   // inside the project's 7-day approval it starts by itself; otherwise 开工 asks once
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
    const request = current.id;
    return { request, provider: outlineState?.planner, retry: async () => { if (current && current.id === request) await runPlanner(kind); } };
  };

  function renderPlanningProgress(progress) {
    window.PlanningDisplay.outline($('outline-progress'), progress);
    if (progress) ui.outlineRunningText.textContent = progress.label;
  }
  setInterval(() => {
    if (!document.hidden && current && !ui.outlineRunning.hidden)
      window.PlanningDisplay.clocks();
  }, 1000);
  let planSaid = '';
  api.onPlannerProgress(message => {
    const { request, text, ended, project } = message;
    if (project && state.project?.id !== project) return;
    if (!current) {   // the outline's own step on its 过程卡; the words it prints meanwhile change nothing there
      const now = request + (ended ? '' : message.label);
      if (now !== planSaid) { planSaid = now; floorsSoon(); }
      return;
    }
    if (request !== current.id) return;
    if (text) {
      outlineLogBuffer = (outlineLogBuffer + text).slice(-20000);
      if (!ui.outlineLog.hidden && !outlineLogRaf) outlineLogRaf = requestAnimationFrame(flushOutlineLog);
    }
    if (ended && !message.progress) {
      renderPlanningProgress(null);
      loadOutline();
    } else if (outlineState && (message.phase || message.progress)) {
      const progress = ended ? message.progress : message;
      outlineState = { ...outlineState, running: true, progress };
      show(ui.outlineRunning, true);
      renderPlanningProgress(progress);
    }
  });
  ui.outlineStart.addEventListener('click', () => !plannerConnected(outlineState) ? openHelpers()
    : state.autopilot ? runAutopilotPlan() : runPlanner('draft'));
  if (ui.outlineFast) ui.outlineFast.addEventListener('click', () => act(async () => {
    const res = await api.fastStart(current.id);
    if (res && res.approved) ui.outlineError.textContent = '';
  }));
  // 「请 Gemini 挑毛病」「找几家 AI 审一下」 in the outline box: the critics it names (or the usual ones), not a rewrite
  const CRITIQUE_WORDS = /挑毛病|挑挑毛病|找毛病|点评|审一下|审一审|看看有什么问题|提提意见|评审/;
  function noteCritics() {
    const words = ui.outlineNote ? ui.outlineNote.value.trim() : '';
    if (!words || words.length > 40 || !CRITIQUE_WORDS.test(words) || !outlineState?.reviewer) return null;
    const ids = agentList.map(a => a.id);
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
  ui.outlineCritique.addEventListener('click', () => {
    if (agentList.length > 1) { pickingCritics = true; renderOutline(); } else runCritics(defaultCritics());
  });
  ui.criticChange.addEventListener('click', () => { pickingCritics = true; renderOutline(); });
  ui.outlineCancel.addEventListener('click', () => api.cancelPlanner(current.id));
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
      await api.approveOutline(current.id, outlineState.latest.version);
    } catch (error) {
      ui.outlineError.textContent = plainError(error);
    }
    await loadOutline();
    await refreshHeader();
  });
  ui.outlineBack.addEventListener('click', async () => {
    openOutlineSeq++;
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
    current = null;
    renderMain();
    await afterMotion(ui.outline, 220);
    if (!current) await refresh();
  });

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
    for (const b of backups.slice(0, 8)) {
      const li = el('li');
      li.append(el('span', null, dayTime(b.at) + ' · ' + b.label + '（' + b.fileCount + ' 个文件）'));
      if (b.rolledBackAt) li.append(el('span', 'note', '已退回'));
      else li.append(link('退回这版之前', () => act(() => api.rollbackWork(current.id, b.id))));
      backupList.append(li);
    }
    more.append(el('summary', null, '改了什么、怎么试' + (tweaks.length ? ' · 后来改过 ' + tweaks.length + ' 次' : '') + (backups.length ? ' · 可退回版本 ' + backups.length + ' 个' : '')),
      el('div', 'tag', '改了什么'), changed,
      ...(tries.children.length ? [el('div', 'tag', '怎么试'), tries] : []),
      ...(tweaks.length ? [el('div', 'tag', '后来一句话改的'), history] : []),
      ...(backups.length ? [el('div', 'tag', '版本记录（可随时退回）'), backupList] : []),
      el('div', 'delivery-paths', w.applied_files.join('\n')),
      el('div', 'note', '每次放进项目前软件都会记下快照，随时可以一键退回。'));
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

  // 经验证的项目避坑账本: what this project learned the hard way; one click forgets one, or shares it. What the user likes is on the
  // Memory page (memory-page.js) only.
  function renderMemory() {
    if (!ui.memoryLine) return;
    const gotchas = state.gotchas || [];
    show(ui.memoryLine, gotchas.length > 0);
    ui.memoryLine.replaceChildren(...(gotchas.length ? [el('span', 'memory-title', '本项目避坑'), ...gotchas.slice(0, 4).map(g => {
        const chip = el('span', 'memory-chip gotcha-chip');
        const x = el('button', 'memory-x');
        x.append(ico('x', '×'));
        x.type = 'button';
        x.title = '删掉这条避坑经验';
        x.setAttribute('aria-label', '删掉「' + g.text + '」');
        x.addEventListener('click', async () => {
          try { state = await api.forgetGotcha(g.text); renderMemory(); } catch (error) { ui.error.textContent = plainError(error); }
        });
        chip.append(el('span', null, g.text), x);
        const send = button('分享', 'link', async () => {
          send.disabled = true;
          showToast('正在去掉隐私、写好说明，好了会出一张卡请你点一下');
          try { const r = await api.shareLesson(g.text); if (r.held) showToast('先没有分享：' + r.held); }
          catch (e) { showToast(plainError(e)); }
          send.disabled = false;
        });
        chip.append(send);
        return chip;
      }), el('span', 'note memory-note', '后续规划和开发会自动参考，点 × 随时忘掉')] : []));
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
  ui.projectsChoose.addEventListener('click', chooseProject);

  const composerPlaceholder = ui.input.placeholder;
  let projectDoing = null;
  // 项目总管边写边显示（2026-12-11）：它对你说的话一开始写，对话末尾就出现它的气泡，一个字一个字打出来；答完换成正式的那条
  // 2026-12-22：话里的图块（answer-view.js）也边写边长；直接问某一层时，这个气泡是那一层的。
  let projectDraft = null;   // { folder, floor, text }
  function projectDraftBubble(place = '') {
    const f = projectDraft.floor && (floorsData.floors || []).find(x => x.id === projectDraft.floor);
    const box = el('div', 'hub-msg drafting has-ava ' + (f ? 'floor' : 'coordinator'));
    box.dataset.id = 'drafting';
    const head = el('div', 'hub-msg-head');
    head.append(f ? floorTag(f) : el('span', null, '项目总管'));
    const text = el('div', 'hub-msg-text');
    text.append(window.AnswerView.slot('drafting' + place));
    box.append(window.Room.avatar(f || null), head, text);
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
    const chosen = () => {
      if (Number.isInteger(m.choiceAnswered)) return m.choiceAnswered;
      if (choicesSent.has(m.id)) return choicesSent.get(m.id);
      const said = saidAfter(m, floor), at = ways.findIndex(w => said.includes(w));
      return at < 0 ? null : at;
    };
    return { guessed: m.guessed || [], grew: followAnswer, chosen,
      choose: i => { if (chosen() !== null || !ways[i]) return; if (!f && m.choice) choicesSent.set(m.id, i); push(ways[i], !f && m.choice ? m.id : null); },
      say: text => push(text),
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
    const key = 'msg:' + m.id + place, source = m.body || m.text, V = window.AnswerView;
    const draft = V.get('drafting' + place);
    if (!V.get(key) && draft && projectDraft && (projectDraft.floor || null) === (f ? f.id : null) && (window.TalkBreak.timeOf(m) || 0) > projectDraft.at
      && source.replace(/\s/g, '').includes(projectDraft.text.trim().slice(0, 24).replace(/\s/g, ''))) {
      V.rename('drafting' + place, key);
      if (!place) setTimeout(() => { if (!V.get('drafting')) projectDraft = null; });
    }
    const met = answersMet.has(key), recent = Date.now() - (window.TalkBreak.timeOf(m) || 0) < 15000;
    answersMet.add(key);
    if (!V.get(key) && !m.body) return null;
    if (!V.get(key) && !met && recent && !place && lastHubKey.startsWith(state.project?.folder + ':')) V.open(key, answerContext(m, f)).write(source, true);
    else V.show(key, source, answerContext(m, f));
    return V.slot(key);
  }
  api.onCoordinatorDoing?.(now => {
    if (!projectDoing || !now || now.folder !== state.project?.folder) return;
    projectDoing.set(now);
    if (typeof now.draft === 'string' && now.draft) {
      const fresh = !projectDraft;
      if (fresh) { dropDraft(); projectDraft = { folder: now.folder, floor: projectQueue?.current()?.floor || null, text: '', at: Date.now() - 1000 }; answerFollow = true; }
      projectDraft.text = now.draft;
      writeDraft();
      if (fresh) { renderProjectHub(); scrollChatScroll(true); }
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
  // 临时气泡；选了某层时画在输入框上方），排在后面的标「等总管说完」，上一句答完按顺序接着发（talk-queue.js）。
  // var, not const: renderProjectHub may run before this line on start-up, and then there is simply nothing queued yet
  var projectQueue = window.TalkQueue.make(sendToCoordinator, () => { renderComposerQueue(); renderProjectHub(); });
  ui.composer.addEventListener('submit', event => {
    event.preventDefault();
    if (projectFiles.reading() || !state.project) return;
    const value = ui.input.value, files = projectFiles.items(), draftKey = projectFiles.key();
    // (2026-12-11) a leading @ says who this goes to: a floor (floor-talk.js) or, with none, the project 总管
    const to = window.Room.parse(value, floorsData.floors);
    const command = window.SlashCommands?.read(to.text)?.command;
    if (command?.kind === 'panel') { runPanelCommand(command.name); return; }
    if (!to.text && !files.length) return;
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
  function saidAlready(item) {
    if (item.answered) return true;
    if (!item.sentAt) return false;
    const plain = t => String(t || '').replace(/\s/g, ''), typed = plain(item.text);
    const said = item.floor ? roomFloorEntries().filter(e => e.floor.id === item.floor && e.said).map(e => e.said) : roomRecords().filter(x => x.to === null);
    return said.some(m => m.role === 'user' && (window.TalkBreak.timeOf(m) || 0) >= item.sentAt
      && (/^[/／]/.test(typed) || plain(m.text).includes(typed)));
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
        if (back && !ui.input.value.trim()) { ui.input.value = back.text; ui.input.dispatchEvent(new Event('input')); ui.input.focus(); }
        if (back?.files?.length) projectFiles.restore(back.files, back.draftKey);
      }));
      box.append(row);
    }
    return box;
  }
  function pendingCoordinatorBubbles() {   // the one being answered, then the ones waiting — only this project's
    if (!projectQueue) return [];
    const folder = state.project?.folder;
    const entry = projectQueue.currentEntry(), now = entry?.item;
    return [...(now && now.folder === folder && !saidAlready(now) ? [pendingCoordinatorBubble(entry, false)] : []),
      ...(projectDraft && projectDraft.folder === folder ? [projectDraftBubble()] : []),
      ...projectQueue.waiting().filter(e => e.item.folder === folder).map(e => pendingCoordinatorBubble(e, true))];
  }
  function renderComposerQueue() {   // with a floor picked the 总管's conversation is hidden: show them above the box instead
    let box = $('composer-queue');
    if (!box) {
      box = el('div', 'composer-queue');
      box.id = 'composer-queue';
      box.setAttribute('aria-label', '还没回的话');
      ui.composer.prepend(box);
    }
    const bubbles = [];   // (2026-12-11) one chat room: what is waiting shows in the room itself, whoever it went to
    const before = window.TalkIn?.snap(box);
    const scope = 'queue:' + (state.project?.folder || '') + ':' + (selectedFloor || '');
    if (!box.children.length) window.TalkIn?.freshIds(scope, []);
    box.hidden = !bubbles.length;
    box.replaceChildren(...bubbles);
    if (bubbles.some(n => !before?.has(n.dataset.id))) scrollChatScroll(true);
    window.TalkIn?.play(box, before, scope);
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
  function choiceCard(m) {
    const c = m.choice;
    const chosen = Number.isInteger(m.choiceAnswered) ? m.choiceAnswered : (choicesSent.has(m.id) ? choicesSent.get(m.id) : null);
    return window.Room.card({ id: 'choice:' + m.id, question: c.question, why: c.why, options: c.options,
      recommended: Number.isInteger(c.recommended) ? c.recommended : null, chosen, busy: !state.project,
      onChoose: i => {
        if (chosen !== null || !state.project || !c.options[i]) return;
        choicesSent.set(m.id, i);
        renderProjectHub();
        scrollChatScroll(true);
        projectQueue.push({ text: c.options[i].say, files: [], draftKey: null, floor: null, folder: state.project.folder, choiceOf: m.id });
      } });
  }
  async function sendToCoordinator(item) {
    const { text, files, draftKey, floor, folder } = item;
    if (state.project?.folder !== folder) {   // the project was switched while this waited: give the words back, send nothing
      if (!ui.input.value.trim()) { ui.input.value = text; ui.input.dispatchEvent(new Event('input')); }
      if (files?.length) projectFiles.restore(files, draftKey);
      return;
    }
    item.sentAt = Date.now();
    let sent = null;
    // The one input box is the project coordinator: a new request is written down at once; a setting, a question about progress,
    // a list of things or a follow-up on earlier work gets its answer in the coordinator's conversation above.
    // A quick answer needs no line; one that takes a moment says what the project's 总管 is doing now (doing.js).
    const doingBox = $('composer-doing');
    projectDoing = window.DoingLine.make({ showDraft: false });
    doingBox.replaceChildren(projectDoing.el);
    const thinking = setTimeout(() => { ui.error.textContent = ''; doingBox.hidden = false; }, 400);
    try {
      const c = projectIdea?.scope === projectsCache.find(p=>p.folder === state.project?.folder)?.cityId ? projectIdea : null;
      const res = await api.sendCoordinator(text, files?.length ? files : null, floor,c && {id:c.id,version:c.version});
      const said = res.floorReply || res.reply;   // the answer itself takes the typed bubble's place, however it was worded in the end
      if (projectDraft && said?.id && !window.AnswerView.get('msg:' + said.id)) for (const p of ['', '@side']) window.AnswerView.rename('drafting' + p, 'msg:' + said.id + p);
      dropDraft();
      item.answered = true;   // the conversation now has these words itself: no stand-in bubble any more
      projectIdea = null;
      sent = res.created || null;
      if (res.state) state = res.state;
      if (res.hub) projectHub = res.hub;
      if (!sent && !res.floorReply) { hubOpen = true; hubTab = 'chat'; }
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
      if (item.choiceOf) { choicesSent.delete(item.choiceOf); renderProjectHub(); }   // the card can be pressed again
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
      projectDoing?.stop();
      projectDoing = null;
      if (projectDraft) { dropDraft(); renderProjectHub(); }
      doingBox.hidden = true;
      doingBox.replaceChildren();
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

  // ---- Phase 1: Project Overview (attention buckets) & Project Coordinator Hub (standing brief, bounded memory, pacing) ----
  let projectHub = null;
  let overviewBucket = null;   // null = pills only (compact), or 'waiting' | 'review' | 'working' | 'done' | 'archived'
  let hubOpen = true;
  let hubTab = 'chat';         // 'chat' | 'brief'
  let hubError = '';
  let hubNote = '';
  let lastHubKey = '', roomLast = '';
  const uncheckedSuggestions = new Set();   // preserve the person's choices when a background report redraws the hub
  const submittingSuggestions = new Set();

  function nearChatBottom(scroller) { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140; }

  function syncScrollBottom() {
    const btn = ui.scrollBottom;
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (!btn || !scroller) return;
    const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const overflowing = scroller.scrollHeight - scroller.clientHeight > 80;
    show(btn, overflowing && gap > 140 && !atHome && Boolean(state.project));
  }
  {
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (scroller) scroller.addEventListener('scroll', syncScrollBottom, { passive: true });
    window.addEventListener('resize', syncScrollBottom, { passive: true });
    if (ui.scrollBottom) {
      ui.scrollBottom.addEventListener('click', () => {
        scrollChatScroll(false);
        if (!narrow.matches && ui.input) ui.input.focus();
      });
    }
  }

  // 「新消息」线 (new-line.js): above the first thing said here since the person last looked; the room opens at it
  // var: renderProjectHub may run before this line on start-up
  var roomLine = window.NewLine.make({ scroller: ui.chatScroll,
    showing: () => !atHome && hubTab === 'chat' && ui.projectHub.offsetParent !== null });
  // atLine: the room itself moves on, so it stops at that line while the person has not moved; without it (they sent something, they
  // pressed 回到底部) it goes all the way
  function scrollChatScroll(instant = false, atLine = false) {
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (!scroller) return;
    if (!atLine) roomLine.release();
    const top = atLine ? roomLine.rest() : scroller.scrollHeight;
    if (instant || reducedMotion()) scroller.scrollTop = top;
    else scroller.scrollTo({ top, behavior: 'smooth' });
    requestAnimationFrame(syncScrollBottom);
  }

  function syncChatEmpty() {
    const items = lastItems ? floorItems(lastItems) : [];
    const msgs = (projectHub && projectHub.messages) || [];
    // the first words on their way (waiting for the 总管) already make the room not empty: the box glides down at once (chat-paper.css)
    const folder = state.project?.folder;
    const sending = Boolean(projectQueue && (projectQueue.currentEntry()?.item?.folder === folder || projectQueue.waiting().some(e => e.item.folder === folder)));
    const hasHub = Boolean(state.project && projectHub && (msgs.length || sending || roomFloorEntries().length || (hubOpen && hubTab === 'brief')));
    show(ui.empty, items.length === 0 && !selectedFloor && !hasHub);
    requestAnimationFrame(syncScrollBottom);
  }

  const shortTitle = text => { const t = Array.from(String(text || '').trim().split(/\r?\n/)[0]); return t.length ? (t.length > 12 ? t.slice(0, 11).join('') + '…' : t.join('')) : '这条任务'; };
  async function openById(requestId, planningOnly = false) {
    const folder = state.project?.folder;
    if (!requestsById.has(requestId)) await refresh();
    const item = requestsById.get(requestId);
    if (item && folder === state.project?.folder) return openOutline(item, false, planningOnly === true);
  }

  async function loadProjectHub() {
    loadRepoStrip();
    if (!state.project || !api.projectHub) {
      projectHub = null;
      renderProjectOverview();
      renderProjectHub();
      return;
    }
    try {
      const folder = state.project.folder;
      const hub = await api.projectHub();
      if (folder !== state.project?.folder || hub && hub.folder !== folder) return;
      if (takeHub(folder, hub)) syncStage();
      renderProjectOverview();
      renderProjectHub();
    } catch { /* non-blocking */ }
  }
  // the conversation just read becomes the one shown; true when the main area has to look again (its designs changed)
  function takeHub(folder, hub) {
    projectHub = hub;
    const nextDesigns = Array.isArray(hub?.designs) ? hub.designs : [], nextIssue = hub?.designError || null;
    const designChanged = designFolder !== folder || JSON.stringify(nextDesigns) !== JSON.stringify(designData) || nextIssue !== designIssue;
    const hadDesign = designData.length > 0;
    designFolder = folder; designData = nextDesigns; designIssue = nextIssue;
    // An unrelated chat refresh must not invalidate a curve/manuscript fetch already in flight.
    professionalOffer('professional-offer-chat', projectHub?.professional?.pending);
    return designChanged && Boolean(hadDesign || designData.length || designIssue || /设计|海报|标志|画册|界面/.test(state.project?.name || ''));
  }

  // What waits for the person is in one place, 待你处理 in the header; here only the project button's dot.
  function renderProjectOverview() {
    if (ui.projectOverview) { show(ui.projectOverview, false); ui.projectOverview.replaceChildren(); }
  }

  // Only what the person set by saying it in the input box, each with × to undo; nothing to set here by hand.
  function pacingChips(hub) {
    const chips = el('div', 'hub-chips');
    const p = hub.pacing || {};
    if (p.maxParallel) {
      const c = el('span', 'hub-chip', '最多同时做 ' + p.maxParallel + ' 个');
      c.append(undoX('不再限制', () => updatePacing({ maxParallel: null })));
      chips.append(c);
    }
    if (p.notifyMode === 'quiet') {
      const c = el('span', 'hub-chip', '不弹提醒');
      c.append(undoX('恢复提醒', () => updatePacing({ notifyMode: 'action_only' })));
      chips.append(c);
    }
    if (p.proposeFirst) {
      const c = el('span', 'hub-chip', '先列建议再开工');
      c.append(undoX('不用先列建议', () => updatePacing({ proposeFirst: false })));
      chips.append(c);
    }
    // 「这条先放 3 天」: each request set aside, with the day it comes back; × brings it back now.
    for (const s of hub.snoozes || []) {
      const d = new Date(s.until);
      const title = Array.from(s.title || '').length > 14 ? Array.from(s.title).slice(0, 13).join('') + '…' : (s.title || '一条需求');
      const c = el('span', 'hub-chip', '先放着：「' + title + '」· ' + (d.getMonth() + 1) + '月' + d.getDate() + '日提醒');
      if (api.unsnoozeRequest) c.append(undoX('现在就拿回来', () => unsnooze(s.id)));
      chips.append(c);
    }
    return chips;
  }

  async function unsnooze(id) {
    hubError = '';
    hubNote = '';
    try {
      projectHub = await api.unsnoozeRequest(id);
      hubNote = '拿回来了。';
      renderProjectOverview();
      renderProjectHub();
    } catch (error) {
      hubError = plainError(error);
      renderProjectHub();
    }
  }

  async function updatePacing(patch) {
    hubError = '';
    hubNote = '';
    try {
      projectHub = await api.saveProjectPacing(patch);
      hubNote = '改好了。';
      renderProjectOverview();
      renderProjectHub();
    } catch (error) {
      hubError = plainError(error);
      renderProjectHub();
    }
  }

  // The requests this coordinator message opened (one it wrote down, or the suggestions you ticked), each with where it stands now.
  function threadStateOf(id) {
    const item = requestsById.get(id);
    if ((state.working || []).some(w => String(w.request) === String(id)) || item?.planning) return 'live';
    const w = item?.work, o = item?.outline;
    if (w && (w.applied || w.finished)) return 'done';
    if ((w && w.defer_person) || (o && o.versions && !o.approved)) return 'ask';
    return 'idle';
  }
  function openedThreads(m) {
    const rows = [];
    const add = (id, title, index) => { if (id && !rows.some(r => r.id === String(id))) rows.push({ id: String(id), title: requestsById.get(id)?.text || title, state: threadStateOf(id), index }); };
    if (m.kind === 'created' && m.route?.requestId) add(m.route.requestId, m.route.title);
    (Array.isArray(m.suggestions) ? m.suggestions : []).forEach((s, i) => { if (s.launched && s.requestId) add(s.requestId, s.title || s.text, i); });
    return rows;
  }

  // 待你处理 as cards under the assistant's words (pending-cards.js): one question, each option with what it does, the recommended one
  // marked. A card whose entry has left 待你处理 (answered here, on the board or on the phone) folds to one line. An option that needs a
  // sentence of why first opens a box for it, like the cards on the request page.
  const needsAnswered = new Map(), needDrafts = new Map(), needsBusy = new Set(), needOpen = new Set();
  function needsCards(m) {
    const list = el('div', 'needs-cards');
    for (const c of m.needs) list.append(needCard(c));
    return list;
  }
  // One 待你处理 card (pending-cards.js), drawn as a decision card (room.js): options one per line with what happens, the
  // recommended one marked with its reason, one tap decides, and once decided the chosen line keeps its tick (2026-12-11 用户).
  function needCard(c) {
    const live = district.items.find(x => x.id === c.id);
    const answer = needsAnswered.get(c.id);
    const doneText = answer ? null : (district.ids && !live ? '已处理' : null);
    if (c.trouble && live?.trouble && !answer) {   // 出错：断在哪的图，一个按钮
      const box = el('div', 'decision-card need room-card');
      box.dataset.need = c.id;
      box.append(...(c.where ? [el('div', 'tag', c.where)] : []), window.TroubleFigure.card({ t: live.trouble, small: true, onGo: () => mendNow(live.trouble, { folder: folderOfCard(live) }),
        more: [link('去看看', () => { markSeen([live.id]); openAttention(live); })] }));
      return box;
    }
    // 卡片上只放一两句；原文（论文评估的理由、递单的一串要求……）点开看（2026-12-04 用户：太长显示不全又点不开）
    let more = null;
    if (c.detail && !answer && !doneText) {
      more = document.createElement('details');
      more.className = 'more need-detail';
      if (needOpen.has(c.id)) more.open = true;
      more.addEventListener('toggle', () => { if (more.open) needOpen.add(c.id); else needOpen.delete(c.id); });
      more.append(el('summary', '', '看完整内容'), el('div', 'need-detail-body', c.detail));
    }
    const draft = needDrafts.get(c.id);
    let draftNode = null;
    if (draft) {
      draftNode = el('div', 'decision-draft');
      const why = document.createElement('input');
      why.placeholder = '哪里不行？说一句就好，再点一次这个选项就退回';
      why.maxLength = 500;
      why.value = draft.text;
      why.dataset.draftKey = 'need:' + c.id;
      why.setAttribute('aria-label', '哪里不行');
      why.addEventListener('input', () => { draft.text = why.value; });
      draftNode.append(why);
    }
    return window.Room.card({ id: c.id, tag: c.where, question: c.question, why: c.why, options: c.options,
      recommended: Number.isInteger(c.recommended) ? c.recommended : null, chosen: answer ? answer.choice : null, doneText,
      busy: needsBusy.has(c.id), more, draft: draft ? { choice: draft.choice, node: draftNode } : null, onChoose: i => chooseNeed(c, i) });
  }
  async function chooseNeed(c, i) {
    const o = c.options[i], a = o.act, live = district.items.find(x => x.id === c.id);
    if (needsBusy.has(c.id)) return;
    if (a.do === 'open' || a.do === 'fix') {   // fix: only once its picture is gone, there is nothing left to press
      if (live) { markSeen([live.id]); await openAttention(live); }
      else if (c.request) openById(c.request);
      return;
    }
    let reason = null;
    if (a.do === 'answer' && a.why) {
      const draft = needDrafts.get(c.id);
      if (!draft || draft.choice !== i || !draft.text.trim()) {
        needDrafts.set(c.id, { choice: i, text: draft?.text || '' });
        renderProjectHub();
        document.querySelector('[data-draft-key="need:' + CSS.escape(c.id) + '"]')?.focus();
        return;
      }
      reason = draft.text.trim();
    }
    needsBusy.add(c.id); hubError = ''; renderProjectHub();
    try {
      if (a.do === 'answer') await api.answerDecision(c.request, a.card, a.choice, reason);
      else if (!live) throw new Error('这件事已经变了，打开「待你处理」看看现在的样子');
      else if (a.do === 'go-on') { if (await goOnWith([{ request: c.request, folder: folderOfCard(live) }]) === 'open') return; }
      else await decideOnBoard(live, a.value);
      needsAnswered.set(c.id, { choice: i, label: o.label });
      needDrafts.delete(c.id);
      await refresh();
      await loadProjects();
    } catch (error) { hubError = plainError(error); }
    finally { needsBusy.delete(c.id); renderProjectHub(); }
  }

  const routingChoices = new Set();   // route-ask cards being answered
  let githubPublishing = false;
  const actingOn = new Set();
  ui.projectHub.addEventListener('click', async event => {
    const b=event.target.closest('[data-project-intake]');
    if (!b || b.disabled) return;
    const c=projectHub?.messages.find(m=>m.projectCard?.id===b.dataset.projectIntake)?.projectCard;
    if (!c) return;
    b.disabled=true;
    const folder=projectHub.folder;
    try {
      const made=await api.ideaCard(b.dataset.intakeAction,c.scope,{id:c.id,version:Number(b.dataset.version)});
      if (state.project?.folder!==folder && state.project?.folder!==made.folder) return;
      if (made.folder && made.project !== c.scope) await goTo(made.folder,null);
      else if (made.request) {
        await goTo(folder,made.request);
        if (!c.research && outlineState?.planner && !outlineState.latest && !outlineState.running && state.providers.some(p=>p.chosen && p.ready))
          await (state.autopilot ? runAutopilotPlan() : runPlanner('draft'));
      }
      else await refresh();
    } catch(error) { if(state.project?.folder===folder) {hubError=plainError(error);renderProjectHub();} }
    finally { b.disabled=false; }
  });
  function renderCoordinatorMessage(m) {
    const box = el('div', 'hub-msg ' + m.role + (m.role === 'user' ? '' : ' has-ava'));
    box.dataset.id = m.id;
    const who = m.role === 'user' ? '你' : m.role === 'report' ? '进展简报' : '项目总管';
    const head = el('div', 'hub-msg-head');
    head.append(el('span', null, who));
    if (m.role !== 'user' && window.Room) box.append(window.Room.avatar(null));
    // the requests it names in 「」 are blue pills; the ones it just opened hang under its words (thread-links.js)
    const threads = window.ThreadLinks;
    // a card pushed on its own (card-push.js) says its question in words too, for the phone and the notification; here the card
    // right under it already says it, so the words keep only their first clause (2026-12-11 减负)
    const words = Array.isArray(m.needs) && m.needs.length && /^新来.{0,8}等你处理：/.test(m.text || '') ? m.text.split('：')[0] + '。' : m.text;
    // (2026-12-13) a progress report is a card: its first sentence, in plain words, is the headline; the rest sits under it
    const cut = m.role === 'report' ? String(words || '').search(/[。！？!?]/) : -1;
    const lead = cut > 0 && cut < 80 && String(words).slice(cut + 1).trim() ? String(words).slice(0, cut + 1) : '';
    const body = lead ? String(words).slice(lead.length).trim() : words;
    const written = m.role === 'coordinator' && !lead ? answerNode(m, null) : null;
    const said = written ? el('div', 'hub-msg-text') : threads && m.role !== 'user' ? threads.textNode(body, [...requestsById.values()], openById) : el('div', 'hub-msg-text', body);
    if (written) said.append(written);
    if (m.halt) { box.append(head, window.HaltLine.node(m.id, m.halt)); return box; }
    // 「已问某项目」：在答案上面，点它就去那个项目（ask-across.js）
    const asked = (Array.isArray(m.across) ? m.across : []).map(a => {
      const at = projectsCache.find(p => p.cityId === a.project), tag = el('button', 'asked-across', '已问「' + a.name + '」的总管' + (a.floor ? ' · 看的是' + a.floor : ''));
      tag.type = 'button';
      tag.disabled = !at;
      tag.title = at ? '打开「' + a.name + '」' : '这个项目不在列表里了';
      tag.addEventListener('click', () => goTo(at.folder, null));
      return tag;
    });
    if (lead) { const card = el('div', 'rep-card'); card.append(el('div', 'rep-head', lead), said); box.append(head, card); }
    else box.append(head, ...asked, said);
    // 你说的话右下角一个小勾：记进项目对话的都已经交到项目总管手里，是两个蓝勾（read-ticks.js）
    if (m.role === 'user' && window.ReadTicks) box.lastChild.append(window.ReadTicks.node(m.seen));
    const opened = threads && m.role === 'coordinator' ? openedThreads(m) : [];
    if (opened.length) box.append(threads.listNode(opened, openById));
    if (m.projectCard && window.ProjectCard) {
      const card=el('div');card.innerHTML=window.ProjectCard.html(m.projectCard);box.append(card);
    }

    window.DesignWall?.chat(box, m, designContext());

    // 项目总管拿不准这句话是补进没做完的需求还是另起一条：问一句，两个按钮
    if (m.kind === 'route-ask' && m.routeAsk) {
      const title = m.routeAsk.title || '那条需求';
      if (m.routeAnswered === 'add' || m.routeAnswered === 'new') {
        box.append(el('div', 'note route-done', m.routeAnswered === 'add' ? '已补进「' + title + '」' : '已另起一条新需求'));
      } else if (!m.routeAnswered && api.routeChoice) {
        const folder = projectHub.folder, row = el('div', 'hub-suggest-actions');
        const choose = choice => async () => {
          if (routingChoices.has(m.id)) return;
          routingChoices.add(m.id); hubError = ''; renderProjectHub();
          try { await api.routeChoice({ message: m.routeAsk.message, choice }); if (state.project?.folder === folder) await refresh(); }
          catch (error) { if (state.project?.folder === folder) hubError = plainError(error); }
          finally { routingChoices.delete(m.id); if (state.project?.folder === folder) renderProjectHub(); }
        };
        const busy = routingChoices.has(m.id);
        row.append(button('补进「' + title + '」', 'primary', choose('add'), busy), button('另起新需求', 'secondary', choose('new'), busy));
        box.append(row);
      }
    }
    // 「放到 GitHub 上」 said to the assistant: the yes is this button (it builds a private repository and uploads the folder)
    if (m.kind === 'github-offer' && m.githubOffer) {
      if (ghProject?.link) box.append(el('div', 'note route-done', '已放到 GitHub 上：' + ghProject.link.owner + '/' + ghProject.link.repo));
      else if (api.githubPublish) {
        const row = el('div', 'hub-suggest-actions');
        if (!ghProject?.login) row.append(button('先登录 GitHub', 'secondary', () => openGithub(true)));
        row.append(button(githubPublishing ? '正在建…' : '建私有仓库并上传', 'primary', async () => {
          githubPublishing = true; hubError = ''; renderProjectHub();
          try {
            const made = await api.githubPublish(m.githubOffer.name);
            await loadRepoStrip();
            showToast('已放到 GitHub 上' + (made.left && made.left.length ? '，有 ' + made.left.length + ' 个像密钥的文件留在电脑上没上传' : ''));
          } catch (error) { hubError = plainError(error); }
          finally { githubPublishing = false; renderProjectHub(); }
        }, githubPublishing || !ghProject?.login));
        box.append(row);
      }
    }
    // The assistant's offer (拆楼, 托管调高, which floor to add): its button is the user's yes; once done only the words stay.
    if (m.action && (m.action.confirm || m.action.do === 'choose')) {
      if (m.action.done) box.append(el('div', 'note route-done', m.action.done));
      else if (api.assistantAct) {
        const row = el('div', 'hub-suggest-actions'), busy = actingOn.has(m.id);
        const go = pick => async () => {
          if (actingOn.has(m.id)) return;
          actingOn.add(m.id); hubError = ''; renderProjectHub();
          try { const r = await api.assistantAct(m.id, pick); if (r?.state) state = r.state; renderAutopilot(); await loadFloors(); await refresh(); }
          catch (error) { hubError = plainError(error); }
          finally { actingOn.delete(m.id); renderProjectHub(); }
        };
        if (m.action.do === 'choose') (m.action.choices || []).forEach((c, i) => row.append(button(c.label || '这个', i ? 'secondary' : 'primary', go(i), busy)));
        else row.append(button(m.action.label || '确认', 'primary', go(null), busy));
        box.append(row);
      }
    }
    // 开工前准备: one card, every choice guessed and filled in, one button (2026-12-02)
    if (m.kind === 'prep' && m.prep) {
      if (m.prep.done) box.append(el('div', 'note route-done', m.prep.done));
      else if (api.assistantPrep) box.append(prepCard(m));
    }
    if (m.route?.landed) box.append(landedChip(m.route));
    else if (m.route && m.route.requestId && !(opened.length && m.kind === 'created')) {
      const row = el('div', 'hub-suggest-actions');
      row.append(button(m.kind === 'route' ? '打开原任务处理' : '打开这条任务', 'secondary', () => openById(m.route.requestId)));
      box.append(row);
    } else if (m.role === 'report' && Array.isArray(m.links) && m.links.length) {
      // 直达: one button per request the report talks about (a summary of the time away can name several)
      const row = el('div', 'hub-suggest-actions');
      const many = m.links.length > 1;
      for (const link of m.links) row.append(button(many ? (link.label || '查看') + ' · ' + shortTitle(requestsById.get(link.requestId)?.text) : (link.label || '查看这条任务'), 'secondary', () => openById(link.requestId)));
      box.append(row);
    } else if (m.role === 'report' && m.requestId) {
      const row = el('div', 'hub-suggest-actions');
      row.append(button('查看这条任务', 'secondary', () => openById(m.requestId)));
      box.append(row);
    }

    if (Array.isArray(m.needs) && m.needs.length) box.append(needsCards(m));
    // 总管觉得值得记住的一句：一个「记住」按钮，不用打字（2026-12-11，原来要回一句「记住：……」）
    if (m.role === 'coordinator' && m.memoryOffer) {
      if (m.memoryKept) box.append(el('div', 'note route-done', '已记住：' + m.memoryOffer));
      else if (api.rememberOffer) {
        const row = el('div', 'hub-memory-offer');
        row.append(el('span', 'hub-memory-offer-text', '要我记住这条吗：' + m.memoryOffer));
        row.append(button('记住', 'secondary', async () => {
          hubError = '';
          try { await api.rememberOffer(m.id); await refresh(); }
          catch (error) { hubError = plainError(error); renderProjectHub(); }
        }));
        box.append(row);
      }
    }
    // 总管出的选择题（coordinator-choice.js，2026-12-18 用户：选择题而不是填空题）：一张决定卡片，点一个选项就替你说出来
    if (m.role === 'coordinator' && m.choice && Array.isArray(m.choice.options) && m.choice.options.length && !/^\s*:::\s*fork/m.test(m.body || '')) box.append(choiceCard(m));

    if (Array.isArray(m.suggestions) && m.suggestions.length) {
      const folder = projectHub.folder;
      const card = JSON.stringify([folder, m.id]);
      const submitting = submittingSuggestions.has(card);
      const list = el('div', 'hub-suggest-list');
      const boxes = [];
      m.suggestions.forEach((s, idx) => {
        if (opened.some(t => t.index === idx)) return;   // already opened: it hangs under the words above instead
        const label = el('label', 'hub-suggest-item' + (s.launched ? ' launched' : ''));
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        const key = JSON.stringify([folder, m.id, idx]);
        // 写代码时发现的范围外的事（scope-propose）默认不勾，人勾了才另开；其余建议默认全勾。这个集合记的是人改过的勾。
        const optIn = m.kind === 'scope-propose';
        if (s.launched) uncheckedSuggestions.delete(key);
        cb.checked = !s.launched && (optIn ? uncheckedSuggestions.has(key) : !uncheckedSuggestions.has(key));
        cb.disabled = Boolean(s.launched || submitting);
        cb.addEventListener('change', () => {
          if (cb.checked === optIn) uncheckedSuggestions.add(key);
          else uncheckedSuggestions.delete(key);
        });
        boxes.push({ idx, cb });
        const meta = el('div', 'hub-suggest-meta');
        const floorName = { survey: '调研层', research: '研究层', writing: '写作层', build: '开发层' }[s.floor] || '';
        meta.append(el('strong', null, s.title + (s.launched ? '（已创建）' : '') + (s.mode === 'fast' ? ' · 快车道' : ' · 规划') + (floorName ? ' · ' + floorName : '')),
          el('span', 'note', s.reason || s.text));
        label.append(cb, meta);
        list.append(label);
      });
      if (list.children.length) box.append(list);
      const hasPending = m.suggestions.some(s => !s.launched);
      if (hasPending) {
        const actions = el('div', 'hub-suggest-actions');
        actions.append(button(submitting ? '正在创建…' : '一键创建已选任务', 'primary', async () => {
          if (submittingSuggestions.has(card)) return;
          const pickedIdx = boxes.filter(b => b.cb.checked && !b.cb.disabled).map(b => b.idx);
          if (!pickedIdx.length) { hubError = '请先勾选至少一条建议任务'; renderProjectHub(); return; }
          submittingSuggestions.add(card);
          hubError = '';
          hubNote = '';
          renderProjectHub();
          try {
            const res = await api.launchSuggestions(m.id, pickedIdx, false);
            if (state.project?.folder !== folder) return;
            projectHub = res.hub;
            hubNote = res.created.length ? '已创建 ' + res.created.length + ' 条任务。' : '所选任务已创建。';
            await refresh();
          } catch (error) {
            if (state.project?.folder === folder) hubError = plainError(error);
          } finally {
            submittingSuggestions.delete(card);
            if (state.project?.folder === folder) renderProjectHub();
          }
        }, submitting));
        box.append(actions);
      }
    }
    return box;
  }

  // Under each thing the 总管 or a floor said (2026-12-16, like Claude / ChatGPT): 复制 · 钉到白板 · 单聊 (a floor's words), each
  // an icon with its name on hover (2026-12-24), quiet until you point at the message. The pin keeps its own class (.room-pin), the e2e and the board rely on it.
  // its words, without the time stamp; an answer with blocks as the plain words it also has
  const saidIn = node => (node.querySelector('.answer-slot') && roomRecords().find(x => x.id === node.dataset.id)?.text)
    || (node.querySelector('.hub-msg-text')?.textContent || '').replace(/\d{2}:\d{2}$/, '');
  function messageActs(node, item) {
    const row = el('div', 'msg-acts');
    const COPY = '复制这段话';
    let back = 0;
    // 复制 turns into a tick (or a cross) for a moment, then back
    const say = (state, label) => {
      copy.classList.toggle('done', state === 'done'); copy.classList.toggle('failed', state === 'failed');
      copy.title = label; copy.setAttribute('aria-label', label);
    };
    const copy = window.IconButton('copy', COPY, async e => {
      e.stopPropagation();
      const words = node.querySelector('.decision-card .question')?.textContent
        || saidIn(node);
      try { await navigator.clipboard.writeText(words.trim()); say('done', '已复制'); }
      catch { say('failed', '没能复制'); }
      clearTimeout(back);
      back = setTimeout(() => say('', COPY), 1600);
    }, 'msg-act msg-copy');
    copy.append(window.Icon('check', 'is-ok'), window.Icon('x', 'is-no'));
    row.append(copy, pinButton(node, item));
    const face = node.querySelector(':scope > .room-ava-btn');
    if (face) {
      row.append(window.IconButton('chat', face.title, e => { e.stopPropagation(); face.click(); }, 'msg-act msg-talk'));
    }
    return row;
  }

  function renderProjectHub() {
    if (!ui.projectHub || window.ResearchCharts.afterDrag(ui.projectHub, renderProjectHub)) return;
    const msgs = (projectHub && projectHub.messages) || [];
    // Full-height conversation with the Project Assistant directly above the composer; hidden only when empty (on chat tab)
    // or while talking directly to a picked floor.
    renderComposerQueue();
    const pend = pendingCoordinatorBubbles();   // said but not answered yet (插话)
    const floorSaid = state.project && projectHub && !atHome ? roomFloorEntries() : [];
    if (projectHub && !msgs.length && !pend.length && !floorSaid.length) window.TalkIn?.freshIds('hub:' + projectHub.folder, []);
    if (!state.project || !projectHub || (!msgs.length && !pend.length && !floorSaid.length && (!hubOpen || hubTab === 'chat'))) {
      show(ui.projectHub, false);
      ui.projectHub.replaceChildren();
      syncChatEmpty();
      return;
    }
    show(ui.projectHub, true);
    syncChatEmpty();
    if (!hubOpen) {
      ui.projectHub.className = 'project-hub compact';
      const last = msgs[msgs.length - 1];
      const left = el('div', 'hub-title-row');
      left.append(el('span', 'hub-title', '聊天室'), el('span', 'note', last ? last.text.slice(0, 40) : ''));
      ui.projectHub.replaceChildren(left, button('展开', 'secondary', () => { hubOpen = true; renderProjectHub(); }));
      return;
    }

    ui.projectHub.className = 'project-hub' + (hubTab === 'brief' ? ' in-brief' : '');
    // (2026-12-17) one quiet menu instead of two rows of tabs: how much of the room to show (全部 / 精简 / 只看结果, room-fold.js) and the
    // 项目简报 page. Closed, it is a single word at the right — the mode, or 「回到对话」 on the 简报 page.
    const head = el('div', 'hub-head');
    const tabChanged = hubTabShown !== undefined && hubTabShown !== hubTab;
    hubTabShown = hubTab;
    const view = document.createElement('details');
    view.className = 'hub-view';
    const summary = document.createElement('summary');
    const modeWord = window.RoomFold ? window.RoomFold.LABELS[roomFoldMode] : '对话';
    summary.textContent = hubTab === 'brief' ? '项目简报' : modeWord;
    if (hubWordShown !== undefined && hubWordShown !== summary.textContent) summary.classList.add('swap');   // the word itself changes: it slides in
    hubWordShown = summary.textContent;
    summary.title = '聊天室显示多少，或者看项目简报';
    const menu = el('div', 'hub-view-menu');
    menu.setAttribute('role', 'menu');
    const pick = (cls, label, on, tip, run) => {
      const b = el('button', cls + (on ? ' on' : ''), label);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(on));
      if (tip) b.title = tip;
      b.addEventListener('click', () => closeView(run));
      menu.append(b);
      return b;
    };
    if (window.RoomFold) for (const id of window.RoomFold.MODES) {
      pick('room-fold-mode', window.RoomFold.LABELS[id], hubTab === 'chat' && roomFoldMode === id,
        { all: '各层的每一句、递单和幕后都摆出来', brief: '各层的过程折成一行，只留它最后一句', result: '只看你、总管、等你定的事和各层的结论' }[id],
        () => { roomFoldMode = id; hubTab = 'chat'; hubError = ''; hubNote = ''; try { localStorage.setItem('room.fold', id); } catch { /* only a convenience */ } renderProjectHub(); });
    }
    else pick('hub-tab', '对话', hubTab === 'chat', '', () => { hubTab = 'chat'; renderProjectHub(); }).dataset.tab = 'chat';
    menu.append(el('span', 'hub-view-sep'));
    pick('hub-tab', '项目简报', hubTab === 'brief', '目标、约束和这个项目定下的事', () => { hubTab = 'brief'; hubError = ''; hubNote = ''; renderProjectHub(); }).dataset.tab = 'brief';
    // closing plays the menu out (shrinks back toward the word) before the choice redraws the room
    // whether it is open is said at the click, not when the animation or the later toggle event is through: a redraw in between
    // would bring the menu back the way it was (2026-12-22)
    function closeView(then) {
      hubViewOpen = false;
      const a = window.Motion?.animate(menu, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: .96, translate: '0 -3px' }], { duration: 'exit', easing: 'in' });
      const done = () => { view.open = false; then?.(); };
      if (a) a.finished.then(done, done); else done();
    }
    summary.addEventListener('click', e => { if (view.open) { e.preventDefault(); closeView(); } else hubViewOpen = true; });
    view._close = closeView;   // a tap anywhere else closes it (one listener for the page, below)
    view.addEventListener('keydown', e => { if (e.key === 'Escape' && view.open) { e.stopPropagation(); closeView(); summary.focus(); } });
    // the room redraws often (new words, live progress): an open menu stays open across a redraw, without playing its entrance again
    if (hubViewOpen) { view.open = true; view.classList.add('kept'); }
    view.addEventListener('toggle', () => { if (!view.open) view.classList.remove('kept'); });
    view.append(summary, menu);
    head.append(view);
    if (hubTab === 'brief') {
      const back = button('回到对话', 'hub-tab hub-back', () => { hubTab = 'chat'; hubError = ''; hubNote = ''; renderProjectHub(); });
      back.dataset.tab = 'chat';
      head.prepend(back);
    }

    const nodes = [head, pacingChips(projectHub)];
    if (hubError) nodes.push(el('div', 'error', hubError));
    if (hubNote) nodes.push(el('div', 'note', hubNote));

    if (hubTab === 'chat') {
      const oldStream = ui.projectHub.querySelector('.hub-stream');
      const before = window.TalkIn?.snap([ui.messages, oldStream]);   // where each bubble stood (talk-in.js)
      const scrollTop = ui.chatScroll.scrollTop, follow = nearChatBottom(ui.chatScroll);
      if (!lastHubKey.startsWith(projectHub.folder + ':')) roomLine.open('room:' + projectHub.folder);
      const stream = el('div', 'hub-stream');
      const history = roomHistoryFor();
      if (history.loaded ? history.hasMore : projectHub.room?.hasMore) {
        const more = button(history.busy ? '正在读取更早的消息…' : '加载更早的消息', 'secondary room-load-earlier', loadOlderRoom);
        more.disabled = history.busy; stream.append(more);
      }
      if (history.error || projectHub.room?.error) stream.append(el('div', 'note', history.error || projectHub.room.error));
      if (!msgs.length && !pend.length && !floorSaid.length) {
        stream.append(el('div', 'note', '在下面的输入框里说就行：新需求会直接记下；问进度、列一串待办，项目总管会在这里回你。句首打 @ 可以直接交给某一层。'));
      } else {
        // the 总管's words and every floor's, in the order they were said (2026-12-11: one chat room)
        const room = [...roomRecords().filter(m => m.to === null).map(m => ({ at: window.TalkBreak.timeOf(m), seq: m.seq, key: m.id, coord: m })), ...floorSaid]
          .map((e, i) => ({ ...e, i })).sort((a, b) => (a.at || 0) - (b.at || 0) || (a.seq || 0) - (b.seq || 0) || a.i - b.i);
        const opens = window.TalkBreak.walker();   // each new conversation starts under a thin wavy line with its time
        // (2026-12-11, like the chat apps people use every day) the same speaker saying several things in a row is one group:
        // face and name on the first, the rest tuck under it; a new speaker, a card or a few minutes' pause starts a new group
        let last = null;
        const shown = window.RoomFold ? window.RoomFold.fold(room, roomFoldMode) : room;
        const newFrom = roomLine.plan(shown.map(e => (e.fold ? { at: e.fold.from, to: e.fold.to, quiet: !e.fold.said && !e.fold.handoffs }
          : { at: e.coord ? e.at : window.TalkBreak.timeOf(e), mine: (e.coord || e.said)?.role === 'user', quiet: Boolean(e.backstage) })));
        const lineAbove = (i, at) => {   // the 「新消息」 line, the time of a new conversation, or both in one
          if (i !== newFrom && !at) return;
          stream.append(i === newFrom ? roomLine.node('div', at) : window.TalkBreak.node(at));
          last = null;
        };
        // 主线瘦身（room-fold.js，2026-12-16 参考 t3code）：同一层连着说的过程话、递单、幕后折成一行，它最后那句留着
        for (const [i, e] of shown.entries()) {
          if (e.fold) {
            lineAbove(i, opens({ at: e.fold.from }));
            stream.append(roomFoldNode(e.fold)); last = null; continue;
          }
          lineAbove(i, opens(e.coord || { at: e.at }));
          const node = e.coord ? renderCoordinatorMessage(e.coord) : roomFloorNode(e);
          const who = e.coord ? (e.coord.role === 'user' ? 'user' : e.coord.role === 'coordinator' ? 'coord' : null)
            : e.said ? (e.said.role === 'user' ? 'user' : 'floor:' + e.floor.id) : null;
          const when = e.coord ? window.TalkBreak.timeOf(e.coord) : e.at;
          const plain = who && !node.querySelector('.decision-card, .hub-suggest, .city-decide, .project-card');
          if (plain && last && last.who === who && when && last.when && when - last.when < 5 * 60e3) node.classList.add('cont');
          if (plain && when) {
            const t = new Date(when), stamp = el('span', 'room-time', String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'));
            node.querySelector('.hub-msg-text')?.append(stamp);
          }
          last = plain ? { who, when } : null;
          // what the 总管 or a floor said, and a card waiting on you, can be pinned to the 白板
          if (node.classList.contains('has-ava') && node.dataset.id) {
            node.append(messageActs(node, () => {
              const q = node.querySelector('.decision-card .question');
              const text = q ? q.textContent : saidIn(node);
              const name = node.querySelector('.room-name')?.textContent || node.querySelector('.hub-msg-head span')?.textContent || '';
              return { id: 'msg:' + node.dataset.id, ref: node.dataset.id, kind: q ? 'decision' : 'note', title: q ? name + ' · 等你定' : name, text,
                tone: e.floor ? 't-' + (e.floor.template || 'build') : '' };
            }));
          }
          stream.append(node);
        }
        roomLast = room.length ? room[room.length - 1].key + ':' + (room[room.length - 1].ticket?.status || '') : '';
        stream.append(...pend);
      }
      if (tabChanged) stream.classList.add('tab-in');
      nodes.push(stream);
      window.AnswerView.swap(ui.projectHub, nodes);
      if (roomSide) renderRoomSide();
      const hubKey = projectHub.folder + ':' + roomLast + ':' + pend.length;
      const folder = projectHub.folder;
      if (hubKey !== lastHubKey) {
        const isFirst = !lastHubKey || !lastHubKey.startsWith(folder + ':');
        lastHubKey = hubKey;
        const sent = pend.some(n => !before?.has(n.dataset.id));
        if (sent && !isFirst) roomLine.release();
        if (isFirst || follow || sent || roomLine.pinned()) scrollChatScroll(isFirst || Boolean(window.TalkIn), true);
        else ui.chatScroll.scrollTop = scrollTop;
      } else ui.chatScroll.scrollTop = roomLine.pinned() ? roomLine.rest() : scrollTop;
      roomLine.look();
      // Finish the redraw before the next paint; a delayed frame could scroll a different project or flash an unanimated bubble.
      window.TalkIn?.play(stream, before, 'hub:' + folder, [ui.messages], ui.chatScroll);
      const focusedDesignMessage = window.DesignWall?.focusTarget(designJump, folder, performance.now());
      if (focusedDesignMessage) {
        const target = stream.querySelector('[data-id="' + CSS.escape(focusedDesignMessage) + '"]');
        target?.classList.add('dw-highlight');
        roomLine.release();
        target?.scrollIntoView({block: 'center'});
      }
      return;
    }

    if (hubTab === 'brief') {
      const box = el('div', 'hub-form' + (tabChanged ? ' tab-in' : ''));
      const goalIn = document.createElement('input');
      goalIn.value = projectHub.brief.goal || '';
      goalIn.maxLength = 300;
      goalIn.placeholder = '一句话说说这个项目要做成什么样（以后每个需求都会带上）';
      const verifyIn = document.createElement('input');
      verifyIn.value = projectHub.brief.verify || '';
      verifyIn.maxLength = 1000;
      verifyIn.placeholder = '比如：每次交工前把测试跑一遍，确保没有报错';
      const redIn = document.createElement('textarea');
      redIn.rows = 2;
      redIn.value = projectHub.brief.redlines || '';
      redIn.maxLength = 3000;
      redIn.placeholder = '比如：缺密钥或缺文件时先停下说明缺什么，不要自己编';
      const briefSave = button('保存', 'primary', async () => {
        hubError = '';
        hubNote = '';
        try {
          projectHub = await api.saveProjectBrief({
            goal: goalIn.value, verify: verifyIn.value, redlines: redIn.value, extra: projectHub.brief.extra || '',
          });
          hubNote = '存好了，以后的规划和开发都会照着做。';
          renderProjectHub();
        } catch (error) { hubError = plainError(error); renderProjectHub(); }
      });

      const mem = projectHub.memory || { index: '', lines: 0, bytes: 0, maxLines: 200, maxBytes: 25600, topics: [] };
      const nearLimit = mem.lines >= 160 || mem.bytes >= 20000;
      const meter = el('div', 'hub-meter' + (nearLimit ? ' warn' : ''),
        `项目记忆（已用 ${mem.lines} / ${mem.maxLines} 行，写满会自动把旧的收起来）`);
      const memIn = document.createElement('textarea');
      memIn.rows = 4;
      memIn.value = mem.index || '';
      memIn.placeholder = '- 这个项目定下来的事，比如：金额一律按分存';
      const memSave = button('保存记忆', 'secondary', async () => {
        hubError = '';
        hubNote = '';
        try {
          const res = await api.saveProjectMemory({ index: memIn.value, revision: mem.revision });
          projectHub = res;
          hubNote = res.compacted ? '写满了，旧的已经自动收起来。' : '存好了。';
          renderProjectHub();
        } catch (error) { hubError = plainError(error); renderProjectHub(); }
      });

      const field = (labelText, control) => {
        const f = el('label', 'hub-field');
        f.append(el('span', null, labelText), control);
        return f;
      };
      box.append(
        field('项目目标', goalIn),
        field('交工前要自己检查什么', verifyIn),
        field('缺东西时怎么办', redIn),
        el('div', 'hub-suggest-actions'),
        meter,
        memIn,
        el('div', 'hub-suggest-actions'),
      );
      box.querySelectorAll('.hub-suggest-actions')[0].append(briefSave);
      box.querySelectorAll('.hub-suggest-actions')[1].append(memSave, link('查找与管理记忆', () => window.MemoryPage.open('project')));

      if (mem.topics && mem.topics.length) {
        const topicsBox = el('div', 'hub-topics');
        topicsBox.append(el('span', 'note', '收起来的旧记忆（用到时会自动带上，共 ' + mem.topics.length + ' 条）：'));
        for (const t of mem.topics) {
          const row = el('div', 'hub-topic-row');
          row.append(el('span', null, t.title), link('删除', async () => {
            try { projectHub = await api.saveProjectMemory({ removeTopicId: t.id, revision: mem.revision }); renderProjectHub(); }
            catch (error) { hubError = plainError(error); renderProjectHub(); }
          }));
          topicsBox.append(row);
        }
        box.append(topicsBox);
      }
      nodes.push(box);
      ui.projectHub.replaceChildren(...nodes);
      return;
    }

  }

  if (api.onCoordinatorChanged) {
    api.onCoordinatorChanged((message) => {
      projectsSoon();   // a project card written or filled in, a question the 总管 asked: what waits on the first page and in the capsule changes
      if (message?.folder && state.project?.folder && message.folder !== state.project.folder) return;
      loadProjectHub();
    });
  }

  refresh().catch(error => { ui.error.textContent = plainError(error); });
  setInterval(() => { refreshRings(); }, 5 * 60 * 1000);   // the app reads again once its 5-minute copy is old
})();
