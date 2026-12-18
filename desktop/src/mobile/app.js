'use strict';
// The phone's page (docs/mobile.md): a remote control for Super Agent on the user's computer. No framework, no build step.
// It keeps its token and the last thing it saw in this browser (localStorage), so when the computer is away the page still shows
// the last progress, and a request written meanwhile waits here and is sent when the computer is back.
(() => {
  const $ = id => document.getElementById(id);
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('sa.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('sa.' + key, JSON.stringify(value)); } catch { /* private mode: fine */ } },
    drop(key) { try { localStorage.removeItem('sa.' + key); } catch { /* ignore */ } },
  };
  const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const TONE = { planning: 'todo', outline: 'wait', approved: 'todo', working: 'todo', finished: 'done', applied: 'done' };

  let token = store.get('token', null);
  let online = null;
  let state = store.get('state', null);           // { project, working, allowStart }
  let district = store.get('district', { items: [] });
  let refreshSeq = 0;
  let projects = store.get('projects', []);         // [{ id, name, current, total, done, waiting, working }]
  let viewing = null;                             // the project whose requests are shown (its id), null on the project list
  let officeFloor = null;                        // the floor whose office the overview page shows (看这一层的办公室)
  let roomFloors = [];                            // the project's floors as the chat room shows them (phone.js roomView)
  let backstage = [];                             // 幕后: what floors, AIs and experts said among themselves
  let requests = [];
  let messages = [];                              // the project coordinator's conversation: what you asked and its answers
  let asking = null;                              // what you just asked, while its answer is on the way
  let seenAt = store.get('seenAt', null);
  let open = null;                                // the request shown in the detail page
  const known = new Set(requests.map(r => r.id));
  const uncheckedChoices = new Set();
  const creatingChoices = new Set();

  // ---- talking to the computer -------------------------------------------------------------------------------------------

  class Away extends Error {}
  // a decision made while the computer could not be reached: kept on this phone and sent when it answers again (outbox)
  class Kept extends Error {}
  // Reading again is harmless, so a read that failed is tried once more a moment later (a lift, a tunnel, Wi-Fi handing over to
  // mobile data) before the page calls the computer away.
  const READS = new Set(['state', 'projects', 'requests', 'messages', 'research', 'outline', 'work', 'floor-document', 'ideas', 'push-key', 'start-words', 'shot', 'shot-points', 'report-diff']);
  // What may wait on this phone while the computer is away, and be sent when it is back: answers to what was asked, stopping,
  // a 递单, a line of material. Never what spends money or cannot be taken back (开工 approval, 合并, a paid round): those need the
  // computer there at the moment they are given. Answers bound to a version the computer checks are refused there if things moved on.
  const KEEPABLE = new Set(['decide', 'answer', 'retry', 'review-choice', 'ticket-decide', 'expert-draft', 'field-verdict', 'research-pivot', 'research-joint',
    'stop', 'research-stop', 'stop-joint', 'attention-seen', 'redo-synthesis', 'paper-confirm']);
  const keepable = (name, body) => KEEPABLE.has(name) || (name === 'floor-document' && body.action && body.action !== 'view')
    || (name === 'research-choice' && body.option !== 'pay');
  async function api(name, body = {}, { keep = true } = {}) {
    let res;
    const call = () => fetch('/api/' + name, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify(body),
    });
    try {
      res = await call();
    } catch {
      try {
        if (!READS.has(name)) throw new Error('away');
        await new Promise(r => setTimeout(r, 1500));
        res = await call();
      } catch {
        setOnline(false);
        if (keep && token && keepable(name, body)) { keepForLater(name, body); throw new Kept('电脑暂时连不上，已经记下，连上后自动发送'); }
        throw new Away('电脑不在线');
      }
    }
    setOnline(true);
    const data = await res.json().catch(() => null);
    if (res.status === 401 && name !== 'pair' && name !== 'resume') { forgetToken(); throw new Error(data && data.error || '需要重新连接'); }
    if (!res.ok) { const error = new Error(data && data.error || '没能完成，请再试一次'); error.status = res.status; throw error; }
    return data;
  }

  // A short drop (a few seconds) changes nothing on the screen: only when the computer stays away does the page say so.
  let awayTimer = null;
  function setOnline(yes) {
    if (!yes && online !== false) {
      if (!awayTimer) awayTimer = setTimeout(() => { awayTimer = null; markOnline(false); }, online === null ? 0 : 8000);
      return;
    }
    clearTimeout(awayTimer); awayTimer = null;
    markOnline(yes);
    // back after a drop too short to show: what was kept meanwhile goes now
    if (yes && store.get('outbox', []).length) sendKept();
    if (yes && store.get('queue', []).length) sendQueued();
  }
  function markOnline(yes) {
    if (online === yes) return;
    online = yes;
    for (const el of [$('link'), $('link-p'), $('link-s')]) {
      el.classList.toggle('on', yes);
      el.classList.toggle('off', !yes);
      el.querySelector('span').textContent = yes ? '已连上电脑' : awayWords();
    }
    if (!yes) drawKept();
    $('list').querySelectorAll('[data-suggestions]').forEach(updateCreateButton);
    if (yes) { sendQueued(); sendKept(); }
  }

  // ---- the outbox: decisions made while the computer was away (KEEPABLE), sent in order once it answers --------------------
  function keepForLater(name, body) {
    const kept = store.get('outbox', []).filter(k => Date.now() - k.at < 24 * 3600 * 1000);
    // the same question answered twice: the later answer stands
    const same = k => k.name === name && JSON.stringify({ ...k.body, approve: 0, side: 0, go: 0, keep: 0 }) === JSON.stringify({ ...body, approve: 0, side: 0, go: 0, keep: 0 });
    store.set('outbox', [...kept.filter(k => !same(k)), { name, body, at: Date.now() }].slice(-30));
    drawKept();
  }
  let sendingKept = false;
  async function sendKept() {
    if (sendingKept || !token) return;
    sendingKept = true;
    let sent = 0, refused = 0;
    try {
      for (let box = store.get('outbox', []); box.length; box = store.get('outbox', [])) {
        const k = box[0];
        try {
          if (Date.now() - k.at < 24 * 3600 * 1000) { await api(k.name, k.body, { keep: false }); sent++; }
        } catch (error) {
          if (error instanceof Away) return;   // away again: the rest waits
          refused++;                            // things moved on meanwhile (answered on the computer, a newer round)
        }
        store.set('outbox', store.get('outbox', []).slice(1));
      }
    } finally {
      sendingKept = false;
      drawKept();
      if (sent || refused) {
        toast(refused ? '刚才记下的操作：' + sent + ' 个已发送，' + refused + ' 个电脑上已经变了，没再发' : '刚才记下的 ' + sent + ' 个操作已发送');
        refresh();
      }
    }
  }
  function drawKept() {
    const n = store.get('outbox', []).length;
    for (const el of [$('link'), $('link-p'), $('link-s')]) {
      if (online === false) el.querySelector('span').textContent = awayWords() + (n ? ' · ' + n + ' 个操作等电脑上线后发送' : '');
    }
  }

  function awayWords() {
    if (!seenAt) return '电脑不在线';
    const minutes = Math.round((Date.now() - seenAt) / 60000);
    return '电脑不在线 · 显示的是' + (minutes < 1 ? '刚才' : minutes < 60 ? ' ' + minutes + ' 分钟前' : ' ' + Math.round(minutes / 60) + ' 小时前') + '的进度';
  }

  function forgetToken() {
    token = null;
    store.drop('token');
    show('pair');
  }

  // ---- pairing -------------------------------------------------------------------------------------------------------------

  // ---- one QR code, every address: the computer says where it can be reached (state.addresses, the best first: its fixed public
  // address, then Tailscale, then home Wi-Fi). When the best one is not where this page is, the page checks it answers (by loading
  // the computer's icon from there) and moves over with a one-time code; this address keeps its own token as a way back. The
  // Android app is told every address it can fall back on, so it tries the next when one does not answer.
  const shell = window.SuperAgentShell;   // the Android app (android/): standalone() below is a page on an iPhone's home screen
  function reachable(origin, ms = 5000) {
    return new Promise(resolve => {
      const img = new Image(), timer = setTimeout(() => { img.src = ''; resolve(false); }, ms);
      img.onload = () => { clearTimeout(timer); resolve(true); };
      img.onerror = () => { clearTimeout(timer); resolve(false); };
      img.src = origin + '/icon.svg?probe=' + Date.now();
    });
  }
  let moving = false;
  async function addresses(list) {
    if (!Array.isArray(list) || !list.length) return;
    store.set('addresses', list);
    try { if (shell && typeof shell.remember === 'function') shell.remember(location.origin, JSON.stringify(list)); } catch { /* an older app */ }
    const best = list[0], here = location.origin;
    // a page added to an iPhone's home screen stays at its own address (moving would leave the home-screen app)
    if (moving || best === here || (standalone() && !shell) || open || ask.value.trim()) return;
    const tried = store.get('moveTried', {});
    if (Date.now() - (tried[best] || 0) < 6 * 3600 * 1000) return;
    tried[best] = Date.now(); store.set('moveTried', tried);
    moving = true;
    try {
      if (!await reachable(best)) return;
      const { code } = await api('handoff', {}, { keep: false });
      location.replace(best + '/#hand=' + code);
    } catch { /* stay here: this address still works */ } finally { moving = false; }
  }
  async function resume(code) {
    history.replaceState(null, '', location.pathname);
    show('pair');
    $('pair').classList.add('busy');
    $('pair-words').textContent = '正在换到电脑的固定网址…';
    try {
      const result = await api('resume', { code }, { keep: false });
      token = result.token;
      store.set('token', token);
      start();
    } catch (error) {
      $('pair-words').textContent = error.message;
    } finally {
      $('pair').classList.remove('busy');
    }
  }

  async function pair(code) {
    history.replaceState(null, '', location.pathname);   // the code is used once; keep it out of the address bar
    show('pair');
    $('pair').classList.add('busy');
    $('pair-words').textContent = '正在连接你的电脑…';
    try {
      const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android 手机' : '手机';
      const result = await api('pair', { code, name });
      token = result.token;
      store.set('token', token);
      toast('连上了');
      start();
    } catch (error) {
      $('pair-words').textContent = error.message;
    } finally {
      $('pair').classList.remove('busy');
    }
  }

  // ---- the home page: the requests, like the threads of a project ----------------------------------------------------------

  // which way the pages go: into a project the new page comes from the right, back out it comes from the left
  function show(view, way = '') {
    document.documentElement.dataset.way = way;
    $('pair').hidden = view !== 'pair';
    $('start').hidden = view !== 'start';
    $('home').hidden = view !== 'home';
    $('composer').hidden = view !== 'home' && view !== 'start';
    $('composer').classList.toggle('on-start', view === 'start');
    ask.placeholder = view === 'start' ? '问问各个项目做到哪了' : ROOM_PLACEHOLDER;
    if (view !== 'start') drawer(false, true);
    scrolled();
    if (view === 'start') drawStart();
  }

  // the bars know when something has gone under them: a hairline then, and on the projects page the big title moves into the bar
  const root = document.documentElement;
  function scrolled() {
    root.classList.toggle('scrolled', window.scrollY > 4);
  }
  window.addEventListener('scroll', scrolled, { passive: true });
  for (const id of ['detail', 'overview', 'module']) {
    $(id).addEventListener('scroll', event => event.currentTarget.classList.toggle('scrolled', event.currentTarget.scrollTop > 4), { passive: true });
  }

  async function refresh() {
    const seq = ++refreshSeq;
    const at = viewing;
    try {
      const [s, list, said] = await Promise.all([api('state'), at ? api('requests', { project: at, room: true }) : api('projects', { district: true }),
        at ? api('messages', { project: at }) : null]);
      if (seq !== refreshSeq) return;
      state = s;
      seenAt = Date.now();
      drawAsks();
      addresses(s.addresses);
      store.set('state', state);
      store.set('seenAt', seenAt);
      if (!at) { projects = list.projects; district = list.district; store.set('projects', projects); store.set('district', district); }
      else if (viewing === at) {
        takeRoom(list);
        messages = said || [];
        store.set('requests.' + at, requests);
        store.set('room.' + at, { floors: roomFloors, backstage });
        store.set('messages.' + at, messages);
        refreshStage();
      }
    } catch (error) {
      if (!(error instanceof Away)) toast(error.message);
      if (at && /找不到/.test(error.message)) return leaveProject();
    }
    if (viewing) drawHome(); else { drawProjects(); drawStart(); }
    if (open) loadDetail();
  }

  // ---- the first page: every project folder chosen on the computer --------------------------------------------------------

  // (2026-12-01, the user's reference: a phone app's thread list) the projects fall into 等你处理 / 在做 / 其他, each section folding
  // under a quiet heading; a row is a status mark, the name, one line of where it stands and small tags. Headings only show when
  // there is more than one kind, so a short list stays one plain list.
  let foldedGroups = new Set(store.get('projects.folded', []));
  function drawProjects() {
    drawNotify();
    drawNow();
    const groupOf = p => (p.waiting ? 'ask' : p.working ? 'work' : 'rest');
    const GROUPS = [['ask', '等你处理'], ['work', '在做'], ['rest', '其他']];
    const grouped = new Set(projects.map(groupOf)).size > 1;
    const row = p => {
      const missing = p.brief?.folderMissing;
      const g = groupOf(p);
      const mark = '<span class="ring ' + (g === 'ask' ? 'ask' : g === 'work' ? 'turning' : '') + '" aria-hidden="true"></span>';
      const line = p.archived ? '已归档' : missing ? '文件夹暂未连接' : p.total ? (p.done || 0) + ' / ' + p.total + ' 条做完' : '还没有需求';
      const tags = (p.waiting ? '<span class="wait-tag">' + p.waiting + ' 件等你</span>' : '')
        + (p.working ? '<span class="tag">' + p.working + ' 条在做</span>' : '')
        + (p.current ? '<span class="tag">电脑上打开的</span>' : '');
      return '<button class="prow" type="button" ' + (missing ? 'disabled ' : '') + 'data-project="' + esc(p.id) + '">' + mark
        + '<span class="body"><span class="text">' + esc(p.name) + '</span><span class="words">' + esc(line) + '</span>'
        + (tags ? '<span class="tags">' + tags + '</span>' : '') + '</span></button>';
    };
    let html = '';
    if (!grouped) html = projects.map(row).join('');
    else for (const [g, name] of GROUPS) {
      const mine = projects.filter(p => groupOf(p) === g);
      if (!mine.length) continue;
      const closed = foldedGroups.has(g);
      html += '<div class="pgroup' + (closed ? ' closed' : '') + '"><button class="pgroup-head" type="button" data-pgroup="' + g + '" aria-expanded="' + !closed + '">'
        + name + ' · ' + mine.length + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg></button>'
        + (closed ? '' : mine.map(row).join('')) + '</div>';
    }
    paint($('project-list'), html);
    $('projects-empty').hidden = projects.length > 0;
  }

  // one sentence above the projects: what waits for you, or that all is well
  function drawNow() {
    const waiting = [...new Set(district.items.map(i => i.projectName))];
    const n = district.items.length;
    const live = projects.reduce((sum, p) => sum + (p.working || 0), 0);
    const unread = projects.filter(p => p.brief?.unavailable);
    $('now').hidden = !projects.length && !n;
    if ($('now').hidden) return;
    paint($('now'), '<div class="big">' + (n ? '有 <b>' + n + ' 件事</b>等你看一眼' : live ? live + ' 条需求正在做' : unread.length ? '暂时读不到部分项目的进度' : '都安顿好了') + '</div>'
      + '<div class="small">' + esc(n ? waiting.join('、') : live ? '电脑上的 AI 在做，你可以放心走开' : unread.length ? unread.map(p => p.name).join('、') : '想做新东西，点进一个项目说一句就行') + '</div>');
  }

  $('project-list').addEventListener('click', event => {
    const head = event.target.closest('[data-pgroup]');
    if (head) {
      const g = head.dataset.pgroup;
      if (foldedGroups.has(g)) foldedGroups.delete(g); else foldedGroups.add(g);
      store.set('projects.folded', [...foldedGroups]);
      drawProjects();
      return;
    }
    const b = event.target.closest('[data-project]');
    if (b) enterProject(b.dataset.project);
  });

  function enterProject(id, floor = null) {
    const fromDrawer = drawerOpen;   // the drawer's place in the history becomes the project's
    drawer(false, true);
    viewing = id;
    store.set('lastProject', id);
    requests = store.get('requests.' + id, []);
    messages = store.get('messages.' + id, []);
    const kept = store.get('room.' + id, null);
    roomFloors = Array.isArray(kept?.floors) ? kept.floors : [];
    backstage = Array.isArray(kept?.backstage) ? kept.backstage : [];
    stageModel = null; stageFor = null;
    for (const r of requests) known.add(r.id);
    homeFirst = true;
    show('home', 'forward');
    ask.value = '';
    if (floor && floor.id) atFloor(floor.id, floor);   // came for a floor (the city, a link): the box starts with 「@那层」
    else ask.dispatchEvent(new Event('input'));
    drawHome();
    if (fromDrawer) history.replaceState({ project: id }, ''); else history.pushState({ project: id }, '');
    refresh();
  }

  function leaveProject(fromHistory) {
    if (!viewing) return;
    viewing = null;
    officeFloor = null;
    requests = [];
    messages = [];
    roomFloors = []; backstage = [];
    sceneSheet.close(); reader.close(); $('scene').classList.remove('docked'); $('scene').hidden = true; $('scene-peek').hidden = true;
    if (overviewOpen) { overviewOpen = false; $('overview').classList.remove('open'); $('overview').setAttribute('aria-hidden', 'true'); }
    show('start', 'back');
    drawProjects();
    if (!fromHistory) history.back();
    refresh();
  }

  $('to-projects').addEventListener('click', () => leaveProject());

  const isLive = id => Boolean(state && Array.isArray(state.working) && state.working.includes(id));
  function iconOf(r) {
    if (r.need) return r.need.kind === 'failed' ? 'need' : r.need.kind === 'finished' ? 'done' : 'ask';
    if (isLive(r.id)) return 'turning';
    if (r.stage === 'finished' || r.stage === 'applied') return 'done';
    return '';
  }
  // what a request's card says: what it waits for from you first, as on the computer
  function wordsOf(r) {
    if (r.need) return r.need.words + (isLive(r.id) ? ' · 后台仍在运行' : '');
    return isLive(r.id) ? '正在做 · ' + r.words : r.words;
  }

  // ---- the project chat room (2026-12-13: the phone gets the computer's one room + @, laid out for a phone) ----------------
  // One conversation per project, oldest first: what you said, the 总管's answers with the requests it opened, every floor's own
  // words, the 递单 between floors (one quiet line; a card when it waits for you) and the 幕后 lines, in the order they were said.
  // A leading @ in the box says who a sentence goes to (renderer/room.js, the computer's own); the faces at the top and the
  // 现场 drawer follow it. Each turn keeps its id (data-id), so a redraw moves nothing.
  const ROOM_PLACEHOLDER = '想做点什么？句首 @ 可以交给某一层';
  const PR = window.PhoneRoom;
  function takeRoom(list) {   // phone.js 'requests' with room: { items, floors, backstage }; an older computer answers a plain list
    if (Array.isArray(list)) { requests = list; return; }
    requests = Array.isArray(list && list.items) ? list.items : [];
    roomFloors = Array.isArray(list && list.floors) ? list.floors : [];
    backstage = Array.isArray(list && list.backstage) ? list.backstage : [];
  }
  const atNow = () => (window.Room ? window.Room.parse(ask.value, roomFloors).floor : null);
  // put 「@这层」 at the start of the box (null: take the @ off); what was typed after it stays
  function atFloor(id, fallback = null) {
    if (!window.Room) return;
    const f = (id && (roomFloors.find(x => x.id === id) || (fallback && fallback.id === id ? fallback : null))) || null;
    const floors = f && !roomFloors.includes(f) ? [...roomFloors, f] : roomFloors;
    ask.value = window.Room.address(ask.value, f, floors);
    ask.dispatchEvent(new Event('input'));
  }

  function drawHome() {
    const p = projects.find(x => x.id === viewing);
    $('project').textContent = p ? p.name : state && state.projectId === viewing && state.project ? state.project : '项目';
    const at = atNow();
    $('members').hidden = !roomFloors.length;
    if (roomFloors.length) paint($('members'), PR.facesHtml(roomFloors, at));
    const queued = store.get('queue', []).filter(q => q.project === viewing);
    const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    const before = $('list').children.length;
    const byId = new Map(requests.map(r => [r.id, r]));
    const placed = new Set();
    const items = [];
    const when = m => window.TalkBreak.timeOf(m);
    for (const m of messages) {
      const r = m.kind === 'created' && m.request && byId.get(m.request);
      if (r) placed.add(r.id);
      // a request the coordinator just opened hangs under its words, as in the computer's conversation (thread-links.js)
      const hang = r && m.role !== 'user' && window.ThreadLinks;
      items.push({ at: when(m), said: m, who: m.role === 'user' ? 'me' : 'coord', html: hang ? said(m, r) : said(m) + (r ? requestTurn(r, false) : '') });
    }
    for (const r of requests.slice().reverse()) if (!placed.has(r.id)) items.push({ at: when({ at: r.at }), html: requestTurn(r, true) });
    const entries = PR.floorEntries(roomFloors, backstage);
    for (const e of entries) items.push({ at: when({ at: e.at }), said: { at: e.at }, entry: e, who: e.said ? (e.said.role === 'user' ? 'me' : 'floor:' + e.floor.id) : null });
    items.sort((x, y) => (x.at || 0) - (y.at || 0));   // stable: what came together keeps its order
    // the computer may already show what you asked (a live update came first): then only the dots wait under it
    const echoed = asking && (messages.some(m => m.role === 'user' && !asking.known.has(m.id) && m.text === asking.text)
      || roomFloors.some(f => (f.chat || []).some(m => m.role === 'user' && !asking.known.has(m.id) && m.text === asking.text)));
    const opens = window.TalkBreak.walker();   // what was said opens a new conversation after a long pause: a wavy line with its time
    let last = null;
    const html = items.map(x => {
      const open = x.said ? opens(x.said) : 0;
      if (open) last = null;
      // the same floor saying several things in a row is one group: face and name on the first only
      const cont = Boolean(x.entry && x.entry.said && x.who && last && last.who === x.who && x.at - last.at < 5 * 60e3);
      last = x.who ? { who: x.who, at: x.at } : null;
      return (open ? window.TalkBreak.html(open) : '') + (x.entry ? PR.entryHtml(x.entry, { cont }) : x.html);
    }).join('');
    const toWhom = q => { const f = q.floor && roomFloors.find(x => x.id === q.floor); return f ? '<span class="room-at t-' + esc(f.template || 'build') + '">' + esc(window.Room.floorToken(f)) + '</span> ' : ''; };
    paint($('list'), html
      + (asking ? '<div class="turn" data-id="asking">' + (echoed ? '' : '<div class="me">' + toWhom(asking) + esc(asking.text) + '</div>') + doingHtml() + '</div>' : '')
      + queued.map(q => '<div class="turn" data-id="' + esc(q.draft) + '"><div class="me">' + toWhom(q) + esc(q.text) + '</div><div class="event">等电脑上线后发送</div></div>').join(''));
    fillCards(entries);
    fillChoices();
    for (const r of requests) known.add(r.id);
    $('empty').hidden = Boolean(requests.length || messages.length || entries.length || queued.length || asking);
    $('queued').hidden = !queued.length;
    $('queued').textContent = queued.length ? queued.length + ' 句话等电脑上线后自动发送' : '';
    drawStage();
    drawScene();
    if (homeFirst || (atBottom && $('list').children.length > before)) {
      homeFirst = false;
      requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
    }
    drawOverview();
  }
  let homeFirst = false;

  // A 递单 waiting for you: the computer's own decision card (renderer/room.js). One that needs a sentence or a file first gets
  // the board's row with its box. Without the start permission (allowStart), 「同意」 is refused by the computer: the card says so
  // and nothing changes there.
  const ticketAnswers = new Map();   // card key -> 'busy' | { choice } | { kept } | { computer: true }
  function fillCards(entries) {
    for (const slot of $('list').querySelectorAll('[data-card]')) {
      const e = entries.find(x => x.key === slot.dataset.card);
      if (!e || !e.ticket || !window.Room) continue;
      slot.replaceChildren(ticketCard(e));
    }
  }
  function ticketCard(e) {
    const t = e.ticket, f = e.floor, project = viewing;
    const from = roomFloors.find(x => x.id === t.from);
    const it = { kind: 'ticket', project, floor: f.id, ticket: t.id, needsDetail: Boolean(t.needsDetail), needsMaterial: Boolean(t.needsMaterial) };
    if ((t.needsDetail || t.needsMaterial) && window.Neighborhood && window.Neighborhood.decisionRow) {
      const box = document.createElement('div');
      box.className = 'm-ticket-row';
      const words = document.createElement('p');
      words.textContent = (t.needsMaterial ? '文献递单等你补资料：' : '递单等你补一句：') + t.text;
      box.append(words, window.Neighborhood.decisionRow(it, async (x, value) => {
        try { await api('ticket-decide', { project, floor: f.id, ticket: t.id, ...value }); toast(value.approve ? '好，交给这一层去做' : '好，这张递单不做了'); }
        catch (error) { toast(error.status === 403 ? '这一步要在电脑上确认' : error.message); throw error; }
        refresh();
      }));
      return box;
    }
    const options = [{ label: '同意，去做', consequence: '交给' + f.name + '按这张递单去做，做完结果递回' + (from ? from.name : '上一层') + '。', approve: true },
      { label: '不做', consequence: '递单退回，两层都照原计划继续。', approve: false }];
    const answer = ticketAnswers.get(e.key);
    let more = null;
    if (answer && answer.computer) { more = document.createElement('p'); more.className = 'm-computer-only'; more.textContent = '这一步要在电脑上确认：手机没有开工权限，电脑上点「同意」才算数。'; }
    return window.Room.card({ id: e.key, tag: from ? from.name + ' 递来的单' : '递单', question: t.text, why: t.why || '', options, recommended: 0, more,
      chosen: answer && Number.isInteger(answer.choice) ? answer.choice : null, busy: answer === 'busy' || !online,
      doneText: answer && Number.isInteger(answer.kept) ? '已经记下「' + options[answer.kept].label + '」，电脑上线后发送' : '',
      onChoose: async i => {
        if (ticketAnswers.get(e.key) === 'busy') return;   // a second tap while the first is on its way does nothing
        ticketAnswers.set(e.key, 'busy'); fillCards(PR.floorEntries(roomFloors, backstage));
        try {
          await api('ticket-decide', { project, floor: f.id, ticket: t.id, approve: options[i].approve });
          ticketAnswers.set(e.key, { choice: i });
        } catch (error) {
          if (error instanceof Kept) ticketAnswers.set(e.key, { kept: i });
          else if (error.status === 403) ticketAnswers.set(e.key, { computer: true });
          else { ticketAnswers.delete(e.key); toast(error.message); }
        }
        if (viewing === project) { fillCards(PR.floorEntries(roomFloors, backstage)); refresh(); }
      } });
  }

  // tapping a face: 「@这层」 at the start of the box, tapped again: off (the 总管's face takes any @ off)
  function onFace(id) {
    atFloor(id && atNow() !== id ? id : null);
    drawHome();
  }
  $('members').addEventListener('click', event => {
    const b = event.target.closest('[data-face]');
    if (b) onFace(b.dataset.face || null);
  });

  // ---- the stage card: the project's main thing, by its type (renderer/stage.js's pure functions turn the data into it) -------
  let stageModel = null, stageFor = null, stageAt = 0, stageSeq = 0;
  const STAGE_EVERY = 15000;
  async function refreshStage(force = false) {
    const project = viewing;
    const S = window.Stage;
    const pick = S && PR.stageKind(roomFloors, requests);
    if (!project || !pick) { stageModel = null; stageFor = project; if (project) drawStage(); return; }
    const key = project + ':' + pick.kind + ':' + pick.requests.join(',');
    if (!force && stageFor === key && Date.now() - stageAt < STAGE_EVERY) return;
    const seq = ++stageSeq;
    stageAt = Date.now();
    let model = null;
    try {
      if (pick.kind === 'lab') {
        const cards = await Promise.all(pick.requests.map(id => api('research', { project, request: id }).catch(() => null)));
        const name = id => { const r = (pick.floor.rooms || []).find(x => x.id === id); return r ? String(r.direction || r.text || '').slice(0, 24) : ''; };
        const lines = cards.map((c, i) => c && S.labLine(PR.labView(c, pick.requests[i]), name(pick.requests[i]))).filter(Boolean);
        // the run going on now: the experiment card's live training, as a ring that fills with the round's steps
        cards.forEach((c, i) => { const l = lines.find(x => x.id === pick.requests[i]); if (c && c.live && l && !l.live) l.live = { word: c.live.phase || '在跑', progress: 0.5 }; });
        model = lines.some(l => l.points.length || l.live) ? { kind: 'lab', floor: pick.floor, lines } : null;
      } else if (pick.kind === 'build') {
        const states = await Promise.all(pick.requests.map(id => api('work', { project, request: id }).then(w => ({ request: id, label: (requests.find(r => r.id === id) || {}).text || '', state: w }), () => null)));
        const capsules = S.capsules(states.filter(Boolean));
        model = capsules.length ? { kind: 'build', floor: pick.floor, capsules } : null;
      } else if (pick.kind === 'paper') {
        const doc = await api('floor-document', { project, request: pick.requests[0], action: 'view' }).catch(() => null);
        const paper = doc && S.paperModel(doc.paper ? { ...doc, sections: doc.paper.sections } : doc);
        model = paper ? { kind: 'paper', floor: pick.floor, paper } : null;
      }
    } catch { model = null; }   // the card just stays as it was: the chat goes on
    if (seq !== stageSeq || viewing !== project) return;   // the page moved on meanwhile
    stageModel = model; stageFor = key;
    drawStage();
  }
  let stageFolded = new Set(store.get('stage.folded', []));
  function drawStage() {
    const card = $('stage-card');
    card.hidden = !stageModel || !viewing;
    if (card.hidden) return;
    paint(card, PR.stageHtml(stageModel, { folded: stageFolded.has(viewing) }));
  }
  $('stage-card').addEventListener('click', event => {
    const t = event.target;
    const cap = t.closest('.m-cap[data-open]');
    if (cap) return openRequest(cap.dataset.open);
    if (t.closest('[data-stage-fold]')) {
      if (stageFolded.has(viewing)) stageFolded.delete(viewing); else stageFolded.add(viewing);
      store.set('stage.folded', [...stageFolded].slice(-50));
      return drawStage();
    }
    if (t.closest('[data-stage-open]') && stageModel) openReader(PR.stageHtml(stageModel, { big: true }), 1);
  });

  // ---- 现场: the drawer pulled up from the bottom ----------------------------------------------------------------------------
  const sceneSheet = PR.sheet($('scene'), { snaps: [0.5, 0.9], onSnap: () => { $('scene-peek').setAttribute('aria-expanded', 'true'); },
    onClose: () => { $('scene-peek').setAttribute('aria-expanded', 'false'); if (history.state && history.state.sheet === 'scene') { skipPop = true; history.back(); } } });
  const stepViews = new Map();   // floor id -> FloorSteps view in the drawer
  let sceneStruct = '';          // structural key of #scene-body so dynamic updates do not rebuild FloorSteps
  const wide = () => window.matchMedia('(min-width: 820px)').matches;   // a tablet or a phone on its side: the drawer is a column
  function drawScene() {
    const peek = $('scene-peek');
    peek.hidden = !viewing || !roomFloors.length;
    if (peek.hidden) { sceneStruct = ''; return; }
    const at = atNow();
    paint(peek.querySelector('span'), esc(PR.scenePeek(roomFloors, at)));
    peek.classList.toggle('waits', roomFloors.some(f => ['ask', 'stuck'].includes(PR.floorTone(f))));
    if (!sceneSheet.isOpen && !wide() && !$('scene').classList.contains('docked')) return;
    if (wide() && !$('scene').classList.contains('docked')) { $('scene').hidden = false; $('scene').classList.add('open', 'docked'); }
    if (!wide() && $('scene').classList.contains('docked')) { $('scene').classList.remove('open', 'docked'); $('scene').hidden = true; return; }
    $('scene-title').textContent = '现场';
    const body = $('scene-body');
    const nextStruct = (viewing || '') + '|' + PR.sceneStructKey(roomFloors, at);
    if (nextStruct !== sceneStruct || !body.childElementCount) {
      sceneStruct = nextStruct;
      body.innerHTML = PR.sceneHtml(roomFloors, at);
      stepViews.clear();
    } else {
      for (const card of body.querySelectorAll('.sfloor[data-scene-floor]')) {
        const f = roomFloors.find(x => x.id === card.dataset.sceneFloor);
        if (!f) continue;
        const sv = f.swarm || f.steps?.swarmView;
        card.className = 'sfloor t-' + (f.template || 'build') + (sv ? ' has-swarm s-' + (sv.status || 'armed') : '');
        const titleEl = card.querySelector('.sfloor-name b');
        if (titleEl) paint(titleEl, esc(f.name) + PR.swarmTag(f));
        const subEl = card.querySelector('.sfloor-name > span');
        if (subEl) subEl.textContent = PR.sceneCardSub(f);
        const atBtn = card.querySelector('.sfloor-at');
        if (atBtn) atBtn.textContent = at === f.id ? '取消 @' : '@ 它';
        let goalEl = card.querySelector('.sfloor-goal');
        if (f.goal) {
          if (!goalEl) {
            goalEl = document.createElement('p');
            goalEl.className = 'sfloor-goal';
            card.querySelector('.sfloor-head')?.after(goalEl);
          }
          goalEl.textContent = f.goal;
        } else if (goalEl) goalEl.remove();
        const roomsHtml = PR.sceneRoomsHtml(f);
        let roomsEl = card.querySelector('.srooms');
        if (roomsHtml) {
          if (!roomsEl) {
            roomsEl = document.createElement('ul');
            roomsEl.className = 'srooms';
            card.querySelector('.sfloor-office')?.before(roomsEl);
          }
          paint(roomsEl, roomsHtml);
        } else if (roomsEl) roomsEl.remove();
      }
      for (const line of body.querySelectorAll('.sline[data-scene-go]')) {
        const f = roomFloors.find(x => x.id === line.dataset.sceneGo);
        if (!f) continue;
        const titleEl = line.querySelector('.t b');
        if (titleEl) paint(titleEl, esc(f.name) + PR.swarmTag(f));
        const subEl = line.querySelector('.t > span');
        if (subEl) subEl.textContent = PR.sceneLineSub(f);
      }
    }
    if (!window.FloorSteps) return;
    for (const slot of body.querySelectorAll('[data-steps]')) {
      const f = roomFloors.find(x => x.id === slot.dataset.steps);
      if (!f) continue;
      let view = stepViews.get(f.id);
      if (!view) { view = window.FloorSteps.mount(slot); stepViews.set(f.id, view); }
      view.update(f.steps || null, viewing + ':' + f.id);
    }
  }
  function openScene() {
    if (wide()) return;
    sceneSheet.open(0);
    history.pushState({ ...(history.state || {}), sheet: 'scene' }, '');
    drawScene();
  }
  $('scene-peek').addEventListener('click', () => (sceneSheet.isOpen ? sceneSheet.close() : openScene()));
  $('scene-close').addEventListener('click', () => sceneSheet.close());
  // turned on its side (or a window resized): the drawer becomes the right-hand column, or back
  window.matchMedia('(min-width: 820px)').addEventListener('change', () => { if (viewing) drawScene(); });
  // a quick swipe up on the handle opens it too
  { let y0 = null;
    $('scene-peek').addEventListener('pointerdown', e => { y0 = e.clientY; });
    $('scene-peek').addEventListener('pointerup', e => { if (y0 !== null && y0 - e.clientY > 24 && !sceneSheet.isOpen) openScene(); y0 = null; }); }
  $('scene-body').addEventListener('click', event => {
    const t = event.target;
    const face = t.closest('[data-face]');
    if (face) { onFace(face.dataset.face); return; }
    const go = t.closest('[data-scene-go]');
    if (go) { atFloor(go.dataset.sceneGo); drawHome(); $('scene-body').scrollTo({ top: 0, behavior: 'smooth' }); return; }
    const office = t.closest('[data-office]');
    if (office) { officeFloor = roomFloors.find(f => f.id === office.dataset.office) || null; if (officeFloor) { sceneSheet.close(); openFloorOffice(); } return; }
    const row = t.closest('[data-open]');
    if (row) { sceneSheet.close(); openRequest(row.dataset.open); }
  });
  let swarmSetting = false;
  $('scene-body').addEventListener('floor-steps:swarm-set', async event => {
    event.preventDefault();
    const { request, n } = event.detail || {};
    const project = viewing;
    if (!project || !request || !Number.isInteger(n) || n < 0 || swarmSetting) return;
    swarmSetting = true;
    try {
      await api('swarm', { project, request, n }, { keep: false });
      if (viewing === project) {
        toast(n === 0 ? '已关闭并行，改回单路' : '已调整为 ' + n + ' 路并行');
        await refresh();
      }
    } catch (error) {
      if (viewing === project) {
        toast(error && error.status === 403 ? '电脑端当前未开放手机调整并行路数' : (error && error.message || '调整并行路数失败'));
      }
    } finally {
      swarmSetting = false;
    }
  });

  // ---- the reader: a 递单, a 幕后 thread or the stage, whole, on a sheet from the bottom; pull down (or tap outside) to close ---
  const reader = PR.sheet($('reader'), { snaps: [0.6, 0.92], onClose: () => {
    $('sheet-veil').hidden = true;
    if (history.state && history.state.sheet === 'reader') { skipPop = true; history.back(); }
  } });
  function openReader(html, snap = 0) {
    paint($('reader-body'), html);
    $('reader-body').scrollTop = 0;
    $('sheet-veil').hidden = false;
    reader.open(snap);
    history.pushState({ ...(history.state || {}), sheet: 'reader' }, '');
  }
  $('sheet-veil').addEventListener('click', () => reader.close());
  $('list').addEventListener('click', event => {
    const line = event.target.closest('[data-read]');
    if (!line) return;
    const e = PR.floorEntries(roomFloors, backstage).find(x => x.key === line.dataset.read);
    if (e) openReader(PR.readerHtml(e, roomFloors));
  });

  // what you asked, and under it a thin receipt of where it stands (tap it: the request's thread). A request the coordinator wrote
  // down for you has no words of yours right above it: it shows as a card with its own text.
  function requestTurn(r, withWords) {
    if (withWords) {
      const pct = r.total && r.done < r.total ? '<span class="mini"><b data-pct="' + Math.round(r.done / r.total * 100) + '"></b></span>' : '';
      return '<div class="turn" data-id="' + esc(r.id) + '"><div class="me">' + esc(r.text) + '</div>'
        + '<button class="receipt' + (r.need && r.need.kind === 'failed' ? ' is-need' : '') + '" type="button" data-open="' + esc(r.id) + '" aria-label="' + esc(r.text) + '">'
        + '<span class="ring ' + iconOf(r) + '"></span><span class="rw">' + esc(wordsOf(r)) + '</span>' + pct + CHEV + '</button></div>';
    }
    return '<div class="turn" data-id="' + esc(r.id) + '">'
      + '<button class="card tcard" type="button" data-open="' + esc(r.id) + '">'
      + '<span class="ring ' + iconOf(r) + '"></span><span class="body"><div class="text">' + esc(r.text) + '</div>'
      + '<div class="words">' + esc(wordsOf(r)) + '</div>'
      + (r.total ? '<div class="bar"><b data-pct="' + Math.round(r.done / r.total * 100) + '"></b></div>' : '') + '</span>' + CHEV + '</button></div>';
  }

  // one thing said in the project's conversation: yours on the right, the coordinator's as plain text
  // (the requests it names in 「」 are blue pills; opened: the request it just wrote down, hung under its words)
  function said(m, opened) {
    if (m.role === 'user') return '<div class="turn" data-id="' + esc(m.id) + '"><div class="me">' + esc(m.text) + '</div></div>';
    const links = window.ThreadLinks;
    const line = l => (links ? links.textHtml(l, requests) : esc(l));
    const lines = m.text.split(/\n+/).filter(Boolean).map(l => '<p>' + line(l) + '</p>').join('');
    const hung = opened && links ? links.listHtml([{ id: opened.id, title: opened.text, state: threadState(opened) }]) : '';
    return '<div class="turn" data-id="' + esc(m.id) + '"><div class="ai">' + lines + hung + (window.ProjectCard?.html(m.projectCard,{disabled:!online,computerOnly:m.projectCard?.ready && !state?.allowStart}) || '') + suggestionChoices(m) + routeAsk(m) + memoryOffer(m) + (m.choice ? '<div data-choice-slot="' + esc(m.id) + '"></div>' : '') + '</div></div>';
  }
  $('list').addEventListener('click', async event => {
    const b=event.target.closest('[data-project-intake]');
    if (!b || b.disabled) return;
    const project=viewing;
    b.disabled=true;
    try {
      const made=await api('ideas',{action:b.dataset.intakeAction,project,ref:{id:b.dataset.projectIntake,version:Number(b.dataset.version)}});
      if (viewing!==project) return;
      if (made.project && made.project !== project) await enterProject(made.project);
      if (made.request) await openRequest(made.request);
      await refresh();
    } catch(error) { if(viewing===project) toast(error.message); }
    finally { b.disabled=false; }
  });
  const threadState = r => ({ turning: 'live', need: 'ask', ask: 'ask', done: 'done' })[iconOf(r)] || 'idle';

  // 项目总管拿不准一句话是补进没做完的需求，还是另起一条：问一句，两个按钮
  const routing = new Set();
  function routeAsk(m) {
    if (m.kind !== 'route-ask' || !m.routeAsk) return '';
    const title = m.routeAsk.title || '那条需求';
    if (m.routeAnswered === 'add') return '<p class="muted route-done">已补进「' + esc(title) + '」</p>';
    if (m.routeAnswered === 'new') return '<p class="muted route-done">已另起一条新需求</p>';
    if (m.routeAnswered) return '';
    const busy = routing.has(viewing + ':' + m.id) || !online ? ' disabled' : '';
    return '<div class="route-ask" data-route="' + esc(m.id) + '"><button type="button" class="primary" data-route-choice="add"' + busy + '>补进「' + esc(title) + '」</button>'
      + '<button type="button" data-route-choice="new"' + busy + '>另起新需求</button></div>';
  }
  $('list').addEventListener('click', async event => {
    const b = event.target.closest('[data-route-choice]'), box = b && b.closest('[data-route]');
    if (!box || b.disabled) return;
    const project = viewing, key = project + ':' + box.dataset.route;
    const m = messages.find(x => String(x.id) === box.dataset.route);
    if (!m || routing.has(key)) return;
    routing.add(key); drawHome();
    try {
      await api('route-choice', { project, message: m.routeAsk.message, choice: b.dataset.routeChoice });
      if (viewing === project) await refresh();
    } catch (error) { if (viewing === project) toast(error.message); }
    finally { routing.delete(key); if (viewing === project) drawHome(); }
  });

  // 总管觉得值得记住的一句：一个「记住」按钮，不用打字（2026-12-11）
  const remembering = new Set();
  function memoryOffer(m) {
    if (!m.memoryOffer) return '';
    if (m.memoryKept) return '<p class="muted route-done">已记住：' + esc(m.memoryOffer) + '</p>';
    const busy = remembering.has(viewing + ':' + m.id) || !online ? ' disabled' : '';
    return '<div class="route-ask" data-remember="' + esc(m.id) + '"><span class="muted">要我记住这条吗：' + esc(m.memoryOffer) + '</span>'
      + '<button type="button" data-remember-go' + busy + '>记住</button></div>';
  }
  // 总管出的选择题（coordinator-choice.js，2026-12-18 用户：选择题而不是填空题）：电脑上同样的决定卡片，点一个选项就替你说出来
  const choicesSent = new Map();   // project:message -> option pressed, until the conversation shows the tick itself
  function fillChoices() {
    if (!window.Room) return;
    for (const slot of $('list').querySelectorAll('[data-choice-slot]')) {
      const m = messages.find(x => x.id === slot.dataset.choiceSlot);
      if (m && m.choice) slot.replaceChildren(choiceCard(m));
    }
  }
  function choiceCard(m) {
    const c = m.choice, project = viewing, key = project + ':' + m.id;
    const chosen = Number.isInteger(m.choiceAnswered) ? m.choiceAnswered : (choicesSent.has(key) ? choicesSent.get(key) : null);
    return window.Room.card({ id: 'choice:' + m.id, question: c.question, why: c.why, options: c.options,
      recommended: Number.isInteger(c.recommended) ? c.recommended : null, chosen, busy: !online,
      onChoose: i => {
        if (chosen !== null || !online || !c.options[i] || viewing !== project) return;
        choicesSent.set(key, i);
        fillChoices();
        if (atNow()) atFloor(null);   // answers the 总管's own question, not a floor
        ask.value = c.options[i].say;
        ask.dispatchEvent(new Event('input'));
        $('composer').requestSubmit();
      } });
  }
  $('list').addEventListener('click', async event => {
    const b = event.target.closest('[data-remember-go]'), box = b && b.closest('[data-remember]');
    if (!box || b.disabled) return;
    const project = viewing, key = project + ':' + box.dataset.remember;
    if (remembering.has(key)) return;
    remembering.add(key); drawHome();
    try {
      await api('remember', { project, message: box.dataset.remember });
      if (viewing === project) await refresh();
    } catch (error) { if (viewing === project) toast(error.message); }
    finally { remembering.delete(key); if (viewing === project) drawHome(); }
  });

  // 大纲会审里两边说不到一起的那条：你选听谁的
  $('stream').addEventListener('click', event => {
    const b = event.target.closest('[data-review-item]');
    if (!b || !open) return;
    const req = open;
    act(() => requestApi('review-choice', { request: req, item: b.dataset.reviewItem, side: b.dataset.side }), '记下了，按你选的做');
  });

  function suggestionChoices(m) {
    if (!m.choices || !m.choices.length) return '';
    if (!Array.isArray(m.createdIndices)) {
      return '<ul class="said">' + m.choices.map(c => '<li>' + esc(c) + '</li>').join('') + '</ul><p class="muted">可在电脑上选择这些建议。</p>';
    }
    const card = viewing + ':' + m.id;
    const busy = creatingChoices.has(card);
    let selected = 0;
    const rows = m.choices.map((text, i) => {
      const created = m.createdIndices.includes(i);
      // 写代码时发现的范围外的事默认不勾（和电脑上一样）；uncheckedChoices 记的是人改过的勾
      const toggled = uncheckedChoices.has(card + ':' + i);
      const checked = !created && (m.kind === 'scope-propose' ? toggled : !toggled);
      if (checked) selected++;
      return '<label><input type="checkbox" value="' + i + '"' + (checked ? ' checked' : '') + (created || busy ? ' disabled' : '') + '>'
        + '<span>' + esc(text) + (created ? '<small>已创建</small>' : '') + '</span></label>';
    });
    const button = m.createdIndices.length < rows.length ? '<button type="button" class="primary" data-create' + (!online || busy || !selected ? ' disabled' : '')
      + '>' + (busy ? '正在创建…' : '创建所选任务') + '</button>' : '';
    return '<fieldset class="suggestions" data-suggestions="' + esc(m.id) + '"' + (m.kind === 'scope-propose' ? ' data-opt-in' : '') + ' aria-label="建议任务">' + rows.join('') + button + '</fieldset>';
  }

  function updateCreateButton(group) {
    const button = group.querySelector('[data-create]');
    if (button) button.disabled = !online || !group.querySelector('input:checked:enabled');
  }

  $('list').addEventListener('change', event => {
    const group = event.target.closest('[data-suggestions]');
    if (!group) return;
    const key = viewing + ':' + group.dataset.suggestions + ':' + event.target.value;
    if (event.target.checked === group.hasAttribute('data-opt-in')) uncheckedChoices.add(key); else uncheckedChoices.delete(key);
    updateCreateButton(group);
  });

  async function createSuggestions(group) {
    const project = viewing;
    const message = group.dataset.suggestions;
    const card = project + ':' + message;
    const indices = [...group.querySelectorAll('input:checked:enabled')].map(input => Number(input.value));
    if (!online || creatingChoices.has(card) || !indices.length) return;
    creatingChoices.add(card);
    drawHome();
    try {
      const result = await api('launch-suggestions', { project, message, indices });
      if (viewing === project) {
        toast(result.created ? '已创建 ' + result.created + ' 条任务' : '所选任务已创建');
        await refresh();
      }
    } catch (error) {
      if (viewing === project) toast(error.message);
    } finally {
      creatingChoices.delete(card);
      if (viewing === project) drawHome();
    }
  }

  // Draw only what changed: the same drawing again (most refreshes) touches nothing, so nothing moves and nothing is laid out.
  const drawn = new WeakMap();
  function paint(el, html) {
    if (drawn.get(el) === html) return false;
    drawn.set(el, html);
    el.innerHTML = html;
    fill(el);
    return true;
  }

  // progress is a bar scaled from its left edge (a transform: it never moves the layout), set from script since the page's
  // rules allow no inline styles; set at once, so a redraw carries the old value to the new one (settle.js)
  function fill(root) {
    for (const el of root.querySelectorAll('[data-pct]')) el.style.scale = (Number(el.dataset.pct) / 100) + ' 1';
  }

  // ---- the first page: the neighborhood, one quiet line when something waits for you, and the box ----------------------------------

  function visitFloor(p, f, request) {
    enterProject(p.id, f);
    const id = request || ((f?.roomCount ?? f?.rooms.length) === 1 ? f.rooms[0].id : null);
    if (id) openRequest(id);
  }
  const neighborhood = window.Neighborhood.mount($('neighborhood'), {
    onIdeas:()=>openIdeas(null),
    onVisit: visitFloor, phone: true,
    // 看过公告栏：只是告知的事收起，要拍板的标成「已看过」（电脑上记着，电脑和别的手机一起变）
    onSeen: ids => api('attention-seen', { ids }).then(view => { if (view?.items) { district = { ...district, ...view }; store.set('district', district); drawStart(); drawNow(); } }, () => {}),
    canAct: it => Boolean(state?.allowStart) || !['outline','paid','choose','merge','pivot','paper-proof','ticket','joint-plan','field-verdict','synthesis'].includes(it.kind),
    // 公告栏上直接拍板：研究回头、会审分歧、论文放行、专家草稿、失联训练止损
    async onDecide(it, value) {
      try {
        if (it.kind === 'pivot') await api('research-pivot', { project: it.project, request: it.request, pivot: it.pivot, approve: value });
        else if (it.kind === 'paper-proof') await api('paper-confirm', { project: it.project, request: it.request, identity: it.identity });
        else if (it.kind === 'expert-draft') await api('expert-draft', { draft: it.draft, keep: Boolean(value) });
        else if (it.kind === 'patrol' && value === 'stop') await api('research-stop', { project: it.project, request: it.request });
        else if (it.kind === 'ticket') await api('ticket-decide', { project: it.project, floor: it.floor, ticket: it.ticket, ...value });
        else if (it.kind === 'field-verdict') await api('field-verdict', { project: it.project, request: it.request, ...(it.requests ? { requests: it.requests } : {}), go: value });
        else if (it.kind === 'joint-plan') await api('research-joint', { project: it.project, floor: it.floor, joint: it.joint, approve: value });
        else if (it.kind === 'synthesis') {   // 重做综合: from the directions' delivered conclusions, no experiment runs again
          const res = await api('redo-synthesis', { project: it.project, floor: it.floor });
          if (!res?.ok) { toast('综合还没写成，稍后可以再试'); return refresh(); }
        }
        else await api('review-choice', { project: it.project, request: it.request, item: it.item, side: value });
        toast(it.kind === 'pivot' ? (value ? '好，照建议去做' : '好，照原样继续')
          : it.kind === 'paper-proof' ? '已放行，电脑端继续写作'
          : it.kind === 'expert-draft' ? (value ? '已留下这位专家' : '已放弃草稿')
          : it.kind === 'patrol' ? '已发指令停下本轮训练'
          : it.kind === 'ticket' ? (value.approve ? '好，交给这一层去做' : '好，这张递单不做了')
          : it.kind === 'joint-plan' ? (value ? '好，开始联合训练' : '好，先不联合训练')
          : it.kind === 'field-verdict' ? (value ? '好，调研层接着往下做' : '好，这个方向先停下')
          : it.kind === 'synthesis' ? '综合写好了，已交给上一层'
          : '记下了，按你选的做');
      } catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message); throw error; }
      refresh();
    },
    async onItem(it) {
      const p = projects.find(p => p.id === it.project);
      if (!p || (!it.request && !it.floor)) return;
      enterProject(p.id, p.brief?.floors.find(f => f.id === it.floor));
      if (!it.request) return;   // a floor's 递单 or joint plan: its floor's conversation, the buttons are on the board
      await openRequest(it.request);
      if (Number.isInteger(it.module)) openModule(it.module);
    },
    onRename: async name => (await api('district-name', { name })).name,   // 名字存在电脑上，电脑端和其他手机一起变
    onOpen() { if (!history.state?.city) history.pushState({ city: true }, ''); },
    onDismiss(navigating) { if (!navigating && history.state?.city) history.back(); },
  });


  function drawStart() {
    neighborhood.update(projects, district);
    ideaCount();
    const n = district.items.length;
    const live = projects.reduce((sum, p) => sum + (p.working || 0), 0);
    const line = $('nudge');
    line.hidden = !n && !live;
    line.classList.toggle('waits', Boolean(n));
    if (n) paint(line, '<span class="dot"></span>有 ' + n + ' 件事等你看一眼' + CHEV);
    else if (live) paint(line, '<span class="ring turning"></span>电脑上的 AI 正在做 ' + live + ' 条需求');
    drawChat();
  }

  // ---- the project assistant: the first page's box. Ask how any project stands ("记账小工具做到哪了？", "有什么要我看的？");
  // the computer answers from every project at once, or hands a word that names a project to that project's coordinator. The
  // conversation stays on this phone (the last 40 lines); 「+」 starts a new one.
  let chat = store.get('assistant', []);
  let thinking = false;
  function saveChat() { chat = chat.slice(-40); store.set('assistant', chat); }
  let resumedIdea = null, selectedProjectIdea = null;
  function openIdeas(scope, selected = null) {
    window.IdeaBox({scope,selected,call:(action,project,c)=>api('ideas',{action,project,ref:c && {id:c.id,version:c.version}}),
      planted:r=>{enterProject(r.project); if(r.request) openRequest(r.request);},
      resume:c=>{
        if (scope) { selectedProjectIdea = c; ask.placeholder = c.reply; }
        else {
          resumedIdea = c; chat.push({role:'ai',id:'resume-' + Date.now(),text:c.reply,idea:true,card:c,seed:c.seed});
          saveChat();drawChat();
        }
        ask.focus();
      }});
  }
  $('home-ideas').onclick = ()=>unfold($('home-ideas'), ()=>openIdeas(null));
  // 灵感箱上写着有几个想法在聊（电脑在 state 里给 ideas：在聊和交接中的张数；旧版本没有就不写）
  function ideaCount() {
    const n = Number.isInteger(state?.ideas) ? state.ideas : 0;
    $('home-ideas').querySelector('em').textContent = n ? n + ' 个在聊' : '';
  }
  let lastChatTurn = '';
  function drawChat() {
    const on = chat.length > 0 || thinking;
    $('start').classList.toggle('chatting', on);
    $('new-chat').hidden = !on;
    $('new-ghost').hidden = on;
    const opens = window.TalkBreak.walker();   // a thin wavy line with the time above each new conversation (talk-break.js)
    paint($('chat'), chat.map(m => { const at = opens(m); return (at ? window.TalkBreak.html(at) : '') + chatTurn(m); }).join('')
      + (thinking ? '<div class="turn" data-id="thinking">' + doingHtml('小区总管') + '</div>' : ''));
    const turn = (chat.at(-1)?.id || '') + String(thinking);
    const changed = turn !== lastChatTurn; lastChatTurn = turn;
    if (on && changed && !viewing) requestAnimationFrame(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: calm() ? 'instant' : 'smooth' }));
  }
  function chatTurn(m) {   // one thing said to the 小区总管, or its answer
    if (m.role === 'me') return '<div class="turn" data-id="' + esc(m.id) + '"><div class="me">' + esc(m.text) + '</div></div>';
    const lines = String(m.text).split(/\n+/).filter(Boolean).map(l => '<p>' + esc(l) + '</p>').join('');
    const from = m.from ? '<div class="from">「' + esc(m.from) + '」的总管</div>' : m.by ? '<div class="from">小区总管 · ' + esc(m.by) + '</div>' : '';
    // the seed of a project (the computer's first page has the same card): what it is, and the one decision
    const seed = m.seed ? '<div class="seed"><div class="sh"><b>' + esc(m.seed.name) + '</b><span>' + (m.founded ? '已建成项目' : '灵感') + '</span></div><dl>'
      + (m.seed.core ? '<dt>想做什么</dt><dd>' + esc(m.seed.core) + '</dd>' : '')
      + '</dl>' + (m.card?.action === '建成项目' ? '<small>建在电脑文稿的「Super Agent 项目」文件夹</small>' : '') + (m.founded ? '' : (m.card?.action?.startsWith('加') ? '' : repoRow(m)) + '<button class="found" type="button" data-found="' + esc(m.id) + '">' + esc(m.card?.action || '建成项目') + '</button>') + '</div>' : '';
    const links = (m.links || []).map(l => '<button class="golink" type="button" data-goto="' + esc(l.project) + '"' + (l.floor ? ' data-floor="' + esc(l.floor) + '"' : '') + (l.request ? ' data-req="' + esc(l.request) + '"' : '') + '>'
      + '<span class="gn">' + esc(l.floorName ? l.name + ' · ' + l.floorName : l.name) + '</span><span class="gw">' + esc(l.text ? l.text + ' · ' + l.words : l.words) + '</span>' + CHEV + '</button>').join('');
    const choices = (m.choices || []).map(c => '<button class="pick" type="button" data-pick="' + esc(c.project) + '" data-for="' + esc(m.id) + '">' + esc(c.name) + '</button>').join('');
    return '<div class="turn" data-id="' + esc(m.id) + '"><div class="ai">' + from + lines + seed + (m.card ? '<button type="button" data-idea="' + esc(m.card.id) + '">查看灵感卡</button>' : '') + '</div>'
      + (links ? '<div class="golinks">' + links + '</div>' : '') + (choices ? '<div class="picks">' + choices + '</div>' : '') + '</div>';
  }

  // 「在 GitHub 上建个私有仓库放代码？」 (signed in on the computer): ticked as last time; the assistant's English name is used.
  function repoRow(m) {
    const g = state && state.github;
    if (!g) return '';
    if (m.repo === undefined) m.repo = m.card ? false : g.repoDefault !== false;
    return '<label class="seed-repo"><input type="checkbox" data-repo="' + esc(m.id) + '"' + (m.repo ? ' checked' : '') + '>'
      + '<span>在 GitHub 上建个私有仓库放代码</span><em>' + esc(g.login + '/' + (m.seed.repo || '…')) + '</em></label>';
  }
  $('chat').addEventListener('change', event => {
    const box = event.target.closest('input[data-repo]');
    const m = box && chat.find(x => x.id === box.dataset.repo);
    if (m) { m.repo = box.checked; saveChat(); }
  });

  async function askAssistant(text, project = null) {
    if (thinking) return;
    if (!project) chat.push({ role: 'me', id: 'm' + Date.now().toString(36), text });
    thinking = true;
    doingStart();
    saveChat();
    drawChat();
    try {
      const history = chat.slice(0, -1).slice(-30).map(m => ({ role: m.role, text: m.text, idea: Boolean(m.idea) }));
      const card = resumedIdea || chat.at(-2)?.card;
      const res = await api('assistant', project ? { text, project } : { text, history,ref:card && {id:card.id,version:card.version} });
      resumedIdea = null;
      chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: res.reply, from: res.from || null, by: res.by || null, idea: Boolean(res.idea),
        card:res.card || null, seed: res.seed || null, links: res.links || [], choices: res.choices || [], asked: text });
      if (res.links && res.links.some(l => l.request)) refresh();
    } catch (error) {
      chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: error instanceof Away ? '电脑不在线，等它上线再问我。' : error.message, links: [], choices: [] });
    }
    thinking = false;
    doingEnd();
    saveChat();
    drawChat();
  }

  $('chat').addEventListener('click', event => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.dataset.goto) {
      const p = projects.find(x => x.id === b.dataset.goto);
      if (p) visitFloor(p, p.brief?.floors.find(f => f.id === b.dataset.floor), b.dataset.req);
    } else if (b.dataset.idea) { openIdeas(null,{id:b.dataset.idea});
    } else if (b.dataset.found) {   // the seed made a project on the computer; its planning starts there
      const m = chat.find(x => x.id === b.dataset.found);
      if (!m || !m.seed || b.disabled) return;
      b.disabled = true;
      const repo = state && state.github && m.repo !== false ? (m.seed.repo || '') : null;
      (m.card ? api('ideas',{action:'confirm',ref:{id:m.card.id,version:m.card.version},repo}) : api('assistant-found', { seed: m.seed, repo })).then(res => {
        m.founded = true;
        const where = res.github ? '代码放在 GitHub 的 ' + res.github.repo + '（私有），做好的改动会开成合并请求等你点「合并」。' : res.githubError || '';
        chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: '建好了：「' + res.name + '」。' + where + '原话和资料已交给项目总管，由它整理具体项目卡。', links: [], choices: [] });
        saveChat();
        drawChat();
        enterProject(res.project);
        if(res.request) openRequest(res.request);
      }, error => { b.disabled = false; chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: error.message, links: [], choices: [] }); saveChat(); drawChat(); });
    } else if (b.dataset.pick) {
      const m = chat.find(x => x.id === b.dataset.for);
      if (!m || !m.asked) return;
      m.choices = [];   // answered: the choice goes, the project's own answer follows
      askAssistant(m.asked, b.dataset.pick);
    }
  });
  $('new-chat').addEventListener('click', () => { resumedIdea = null; chat = []; saveChat(); drawChat(); window.scrollTo({ top: 0 }); });

  function unfold(source, open) {
    const from = source.getBoundingClientRect();
    open();
    const all = document.querySelectorAll('dialog[open]'), d = all[all.length - 1];
    if (!d || calm() || !d.animate) return;
    for (const a of d.getAnimations()) a.cancel();
    d.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => { d.style.opacity = ''; play(); }));
    function play() {
    const to = d.getBoundingClientRect(), r = from.height / 2;
    const ease = Motion.ease('out');
    // 一段连续的展开：位置、大小、圆角一起从胶囊过渡到卡片，中间不停顿
    d.animate([
      { clipPath: 'inset(' + (from.top - to.top) + 'px ' + (to.right - from.right) + 'px ' + (to.bottom - from.bottom) + 'px ' + (from.left - to.left) + 'px round ' + r + 'px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 22px)' },
    ], { duration: Motion.ms('slow', 1.1), easing: ease });
    [...d.children].forEach((c, i) => c.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: Motion.ms('base'), delay: Motion.ms('fast') + Math.min(i, 4) * Motion.ms('stagger'), easing: ease, fill: 'backwards' }));
    try { d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Motion.ms('slow'), easing: ease, pseudoElement: '::backdrop' }); } catch {}
    }
  }
  $('nudge').addEventListener('click', () => unfold($('nudge'), () => neighborhood.board()));

  // ---- the drawer: every project, from the left; the page stays where it is under a veil -----------------------------------
  let drawerOpen = false;
  function drawer(yes, fromHistory = false) {
    if (yes === drawerOpen) return;
    drawerOpen = yes;
    $('drawer').hidden = !yes;
    $('dveil').hidden = !yes;
    $('menu').setAttribute('aria-expanded', String(yes));
    if (yes) { drawProjects(); $('drawer').scrollTop = 0; history.pushState({ drawer: true }, ''); }
    else if (!fromHistory) { skipPop = true; history.back(); }
  }
  $('menu').addEventListener('click', () => drawer(true));
  $('dveil').addEventListener('click', () => drawer(false));

  // ---- sending a request ---------------------------------------------------------------------------------------------------

  const ask = $('ask');
  let lastAt = null;
  ask.addEventListener('input', () => {
    const words = viewing && window.Room ? window.Room.parse(ask.value, roomFloors).text : ask.value.trim();
    $('send').disabled = !words;   // 「@2F研究层 」 alone is not a sentence yet
    ask.style.height = 'auto';
    ask.style.height = Math.min(ask.scrollHeight, 140) + 'px';
    if (!viewing) return;
    const at = atNow();   // the faces and the 现场 follow the @ as it is typed
    if (at !== lastAt) { lastAt = at; drawHome(); }
  });
  // 句首打 @ 弹出成员（renderer/room.js 的选择器，和电脑同一个）：项目总管和各层，带着各层现在的样子
  if (window.Room) window.Room.picker(ask, { list: () => (viewing ? window.Room.targets(roomFloors, f => PR.TONE_WORDS[PR.floorTone(f)] || '') : []), anchor: $('composer') });
  // 打 / 弹出命令块（和电脑同一张表 slash-commands.js、同一个 room.js slashPicker）。手机没有白板，/board /pin 这类不列；
  // 换成一句话的（/team 这类）选了就发；其余命令接着弹下一级选项（/model 环节 → 模型、/stop 哪一层…），选到带 send 的那项才发
  if (window.Room?.slashPicker && window.SlashCommands) window.Room.slashPicker(ask, { anchor: $('composer'),
    commands: () => (viewing ? {
      GROUPS: window.SlashCommands.GROUPS,
      match: q => window.SlashCommands.offered(q, { panels: false, mobile: true }),
      offered: (q, opts = {}) => window.SlashCommands.offered(q, { ...opts, panels: false, mobile: true }),
      next: window.SlashCommands.next,
    } : null),
    activeFloor: () => {
      const id = viewing ? window.Room.parse(ask.value, roomFloors).floor : null;
      return (id && roomFloors.find(f => f.id === id)?.template) || null;
    },
    floors: () => window.Room.targets(roomFloors, f => PR.TONE_WORDS[PR.floorTone(f)] || '').filter(t => t.id)
      .map(t => ({ token: t.token, label: t.label, note: t.note, template: t.template, parts: (roomFloors || []).find(f => f.id === t.id)?.steps?.parts || [],
      swarms: ((roomFloors || []).find(f => f.id === t.id)?.steps?.swarms || []).map(x => ({ title: x.title || '', n: x.view?.asked || 0, scope: x.view?.scope || '' })) })),
    onPick: c => { if (c.kind === 'say' && !$('send').disabled) $('composer').requestSubmit(); },
    onOption: () => { if (!$('send').disabled) $('composer').requestSubmit(); } });
  $('composer').addEventListener('submit', async event => {
    event.preventDefault();
    const raw = ask.value;
    if (!raw.trim()) return;
    if (!viewing) {   // the first page: the project assistant
      const text = raw.trim();
      ask.value = '';
      ask.dispatchEvent(new Event('input'));
      return askAssistant(text);
    }
    // (2026-12-11 on the computer, 2026-12-13 here) a leading @ says who this goes to: a floor (floor-talk.js) or, with none, the 总管
    const to = window.Room ? window.Room.parse(raw, roomFloors) : { floor: null, text: raw.trim() };
    const text = to.text;
    if (!text) return;
    const toFloor = to.floor && roomFloors.find(f => f.id === to.floor);
    const draft = { draft: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), text, project: viewing, ...(selectedProjectIdea?.scope === viewing ? {ref:{id:selectedProjectIdea.id,version:selectedProjectIdea.version}} : {}), ...(toFloor ? { floor: toFloor.id } : {}) };
    ask.value = toFloor ? window.Room.floorToken(toFloor) + ' ' : '';   // the next sentence goes to the same place, as on the computer
    ask.dispatchEvent(new Event('input'));
    asking = { text, floor: draft.floor || null, known: new Set([...messages, ...roomFloors.flatMap(f => f.chat || [])].map(m => m.id)) };   // your words show at once, and the dots until the answer (or the new request's card) is there
    doingStart();
    drawHome();
    try {
      await api('submit', draft).finally(doingEnd);
      selectedProjectIdea = null;
      if (viewing === draft.project) {
        const [list, said2] = await Promise.all([api('requests', { project: viewing, room: true }), api('messages', { project: viewing })]).catch(() => [null, messages]);
        if (viewing === draft.project) { if (list) takeRoom(list); messages = said2; }
      }
      asking = null;
      drawHome();
      refresh();
    } catch (error) {
      asking = null;
      if (error instanceof Away) {
        store.set('queue', [...store.get('queue', []), draft]);
        toast('电脑不在线，等它上线后自动发送');
        drawHome();
      } else {
        ask.value = raw;   // the @ too
        ask.dispatchEvent(new Event('input'));
        drawHome();
        toast(error.message);
      }
    }
  });

  let sending = false;
  async function sendQueued() {
    if (sending) return;
    sending = true;
    try {
      for (let queue = store.get('queue', []); queue.length; queue = store.get('queue', [])) {
        await api('submit', queue[0]);   // the same draft id is safe to send again: the computer keeps it once
        store.set('queue', store.get('queue', []).slice(1));
      }
    } catch (error) {
      if (!(error instanceof Away)) { toast(error.message); store.set('queue', store.get('queue', []).slice(1)); }
    } finally {
      sending = false;
      drawHome();
    }
  }

  const requestApi = (name, body, project = viewing) => api(name, { ...body, project });
  // ---- one request, laid out like a project thread in the Claude app --------------------------------------------------------
  // Top: back, a pill with the progress (tap it: the module list drops down), and "…". Below: the conversation, with decision
  // cards where the user is needed. At the bottom, a box to say something when there is something to say.

  let detail = { outline: null, work: null };
  let cycleStamp = '';
  let drawnFor = null, chartStamp = '';

  async function openRequest(id, from = null) {
    if (open === id) return;
    stopThreadMotion();
    const fromOverview = overviewOpen;
    open = id;
    detail = store.get('detail.' + viewing + '.' + id, { outline: null, work: null });
    drawnFor = null;
    drawDetail();
    // from its card in the conversation: the card becomes the thread's pill while the page fades in over it (no slide)
    const page = $('detail');
    if (from && !fromOverview && !calm() && from.isConnected) {
      page.classList.add('morphing');
      page.classList.add('open');
      morph(from, $('pill'));
      animateThread(page, [{ opacity: 0 }, { opacity: 1 }], { duration: Motion.ms('base'), easing: EASE_OUT });
      animateThread($('pill'), [{ opacity: 0 }, { opacity: 0, offset: .7 }, { opacity: 1 }], { duration: MORPH_MS });
      requestAnimationFrame(() => requestAnimationFrame(() => page.classList.remove('morphing')));
    }
    $('detail').classList.add('open');
    $('detail').setAttribute('aria-hidden', 'false');
    if (fromOverview) {   // the request takes the overview's place: back from it returns to the project's conversation
      overviewOpen = false;
      $('overview').classList.remove('open');
      $('overview').setAttribute('aria-hidden', 'true');
      history.replaceState({ open: id }, '');
    } else history.pushState({ open: id }, '');
    await loadDetail();
  }

  function closeRequest(fromHistory, morphBack = false) {
    if (!open) return;
    stopThreadMotion();
    togglePlan(false);
    const id = open;
    open = null;
    if (moduleOpen !== null) { moduleOpen = null; $('module').classList.remove('open'); }
    if (overviewOpen) { overviewOpen = false; $('overview').classList.remove('open'); }
    // back with the button: the pill goes back into its card in the conversation, the page fades (a swipe keeps its slide)
    const page = $('detail');
    const card = morphBack && !calm() && [...$('list').querySelectorAll('[data-open]')].find(b => b.dataset.open === id);
    const seen = card && card.getBoundingClientRect();
    if (seen && seen.bottom > 0 && seen.top < window.innerHeight) {
      page.classList.add('morphing');
      morph($('pill'), card);
      const fade = animateThread(page, [{ opacity: 1 }, { opacity: 0 }], { duration: Motion.ms('exit', .75), easing: EASE_IN, fill: 'forwards' });
      fade.onfinish = () => {
        if (open === null) page.classList.remove('open');
        fade.cancel();
        requestAnimationFrame(() => requestAnimationFrame(() => page.classList.remove('morphing')));
      };
    } else page.classList.remove('open');
    $('detail').setAttribute('aria-hidden', 'true');
    $('reply').hidden = true;
    if (!fromHistory) { skipPop = true; history.back(); }   // that back is ours: it must not leave the project too
  }

  async function loadDetail() {
    const id = open, project = viewing;
    if (!id || !project) return;
    const room = requests.find(r => r.id === id);
    const floor = projects.find(p => p.id === project)?.brief?.floors.find(f => f.rooms.some(r => r.id === id));
    if (!room && !floor) return;   // a notification may arrive before the project's requests
    try {
      let next;
      if (room?.stage === 'research' || floor?.template === 'research') next = { research: await requestApi('research', { request: id }, project) };
      else if (['survey', 'writing'].includes(floor?.template || room?.stage)) {
        const summary = room?.summary || floor?.rooms.find(r => r.id === id)?.summary || '';
        // the report itself, as on the computer; a computer on an older version only has the summary
        const doc = await requestApi('floor-document', { request: id }, project).catch(error => { if (error instanceof Away) throw error; return null; });
        next = { report: summary, doc };
      }
      else {
        const [outline, work] = await Promise.all([requestApi('outline', { request: id }, project), requestApi('work', { request: id }, project)]);
        next = { outline, work };
      }
      if (open !== id || viewing !== project) return;
      detail = next;
      store.set('detail.' + project + '.' + id, detail);
    } catch (error) {
      if (!(error instanceof Away)) toast(error.message);
    }
    drawDetail();
  }

  // the steps the pill counts: the work's modules once it started, otherwise the outline's
  function steps() {
    const { outline, work } = detail;
    if (work) return work.modules.map(m => ({ index: m.index, name: m.name, kind: m.working ? 'turning' : m.state === 'done' ? 'done' : m.state === 'failed' ? 'need'
      : m.state === 'accepting' ? 'ask' : '', words: m.working ? '正在做' : m.words, done: m.state === 'done', need: m.state === 'failed' }));
    if (outline) return outline.modules.map(m => ({ index: m.index, name: m.name, kind: '', words: m.criteria.length + ' 条验收标准', done: false, need: false }));
    return [];
  }

  function drawDetail() {
    const r = requests.find(x => x.id === open);
    if (!r) return;
    const experiment = detail.research || r.stage === 'research';
    const report = r.stage === 'survey' || r.stage === 'writing';
    const charts = experiment && detail.research?.charts;
    const method = detail.research?.methodology;
    const signature = charts || method ? JSON.stringify([open, charts, method]) : '';
    if (chartStamp !== signature) {
      chartStamp = signature;
      const panel = charts && window.ResearchCharts.panel(charts.thresholds, charts.rounds, detail.research?.cycles, charts.curveLabels);
      const summary = window.ResearchCharts.methodology(method);
      $('experiment-charts').replaceChildren(...[summary, panel].filter(Boolean));
      $('experiment-charts').hidden = !panel && !summary;
    }
    // 研究循环（大循环、为什么回头、会审记录）；太长时只露最近几个，更早的折起来
    const loopData = experiment && detail.research ? { cycles: detail.research.cycles, pivot: detail.research.pivot } : null;
    const loopStamp = loopData ? JSON.stringify([open, loopData, Boolean(state?.allowStart), online]) : '';
    if (cycleStamp !== loopStamp) {
      cycleStamp = loopStamp;
      const req = open, project = viewing;
      const decide = (name, body, said) => act(async () => { await requestApi(name, { request: req, ...body }, project); }, said);
      const loop = loopData && window.ResearchCharts.cycles(loopData, { compact: true,
        onPivot: state?.allowStart && online ? (pivot, approve) => decide('research-pivot', { pivot, approve }, approve ? '好，照建议去做' : '好，照原样继续') : null,
        onChoice: online ? (item, side) => decide('review-choice', { item, side }, '记下了，按你选的做') : null });
      let box = $('experiment-cycles');
      if (!box) { box = document.createElement('div'); box.id = 'experiment-cycles'; $('experiment-charts').before(box); }
      box.replaceChildren(...(loop ? [loop] : []));
      box.hidden = !loop;
    }
    $('more').hidden = Boolean(experiment || report); $('pill').disabled = Boolean(experiment || report);
    if (report) {
      $('pill-title').textContent = r.stage === 'survey' ? '调研办公室' : '写作办公室';
      $('pill-count').textContent = '';
      $('pill-icon').className = 'ring ' + (r.done ? 'done' : r.need ? 'ask' : '');
      $('reply').hidden = true;
      if (detail.doc) drawReport(r, detail.doc);
      else paint($('stream'), '<div class="turn"><div class="me">' + esc(r.text) + '</div><div class="ai"><p>' + esc(r.words)
        + '</p>' + (detail.report ? '<p>' + esc(detail.report) + '</p>' : '') + '</div></div>');
      return;
    }
    if (experiment) {
      const card = detail.research;
      $('pill-title').textContent = '研究办公室';
      $('pill-count').textContent = card?.round == null ? '' : card.round ? '第 ' + card.round + ' 轮' : '基线';
      $('pill-icon').className = 'ring ' + (card?.kind ? 'ask' : card?.status === 'done' ? 'done' : '');
      $('reply').hidden = true;
      const options = (state?.allowStart ? card?.options || [] : []).map((o, i) => '<button type="button" class="pick' + (o.stop ? ' hush' : '') + '" data-experiment="' + (o.stop ? 'end' : i) + '">'
        + esc(o.title) + (i === card.recommended ? '（推荐）' : '') + '<small>' + esc(o.what) + '</small></button>').join('');
      const pay = card?.quote && state?.allowStart ? '<button type="button" class="pick" data-experiment="pay">查看本轮费用并决定</button>' : '';
      // the computer's 「按我说的试」 and 「再试一次」 (a line of what was missing may go with it)
      const own = card?.kind === 'choose' && state?.allowStart && online ? '<button type="button" class="pick hush" data-experiment="own">按我说的试…</button>' : '';
      const retry = card?.kind === 'stuck' && state?.allowStart && online ? '<button type="button" class="pick" data-experiment="retry">再试一次</button>' : '';
      const desktop = card?.kind === 'roadmap' ? '请在电脑的研究办公室核对训练机、命令和指标门槛。'
        : card?.kind === 'collect' ? '这一轮为线下/问卷/湿实验实测，请在电脑的研究办公室录入本轮实测数据。'
        : card?.kind === 'stuck' ? (retry ? '缺资料或路径不对的话，再试时顺手补一句。完整的训练记录在电脑的研究办公室。' : '请在电脑的研究办公室查看训练记录。')
        : card?.kind === 'paid' && !card.quote ? '请先在电脑上补全这台训练机的报价。' : '';
      const liveBlock = card?.live ? '<div class="rs-live-mobile' + (card.live.alert ? ' alert' : '') + '">'
        + '<div class="rs-live-m-title">训练中 · 实时指标（' + esc(card.live.phase || '训练') + '）</div>'
        + (Object.keys(card.live.latest || {}).length ? '<div class="rs-live-m-pills">'
          + Object.entries(card.live.latest).map(([k, v]) => '<span>' + esc(k) + ' ' + esc(typeof v === 'number' ? Number(v.toPrecision(4)) : v) + '</span>').join('') + '</div>' : '')
        + (card.live.alert ? '<p class="rs-live-m-warn">' + esc(card.live.alert.words) + '</p>' : '')
        + '</div>' : '';
      const stopBtn = (card?.live || card?.status === 'running') && online ? '<button type="button" class="pick" data-experiment="stop">' + (card?.live ? '停下本轮训练止损' : '停下当前步骤') + '</button>' : '';
      paint($('stream'), '<div class="turn"><div class="me">' + esc(card?.goal || r.text) + '</div><div class="ai"><p>' + esc(r.words)
        + '</p>' + [card?.title, card?.conclusion, card?.stuck, desktop].filter(Boolean).map(w => '<p>' + esc(w) + '</p>').join('')
        + liveBlock
        + (card?.reports || []).map(x => '<p>第 ' + Number(x.round) + ' 轮</p>' + window.ProfessionalView.report(x.report, {part:'round', index:x.round}).outerHTML).join('')
        + '</div><div class="picks">' + options + own + pay + retry + stopBtn + '</div></div>');
      return;
    }
    const { outline, work } = detail;
    const list = steps();
    const done = list.filter(s => s.done).length;
    const live = isLive(open) || Boolean(work && work.live);
    const icon = live || (outline && outline.running) || (!outline && !work) ? 'turning' : work && work.finished ? 'done' : '';
    const title = r.text.length > 14 ? r.text.slice(0, 13) + '…' : r.text;
    for (const [i, t, c] of [['pill-icon', 'pill-title', 'pill-count'], ['plan-icon', 'plan-title', 'plan-count']].map(x => x.map($))) {
      i.className = 'ring ' + icon;
      t.textContent = title;
      c.textContent = list.length ? (work ? done + '/' + list.length : list.length + ' 个模块') : '';
    }
    paint($('plan-list'), list.length ? stepRows(list) : '<li><span class="ring turning"></span><span class="t"><div class="n">正在规划</div></span></li>');

    const stream = $('stream');
    const page = $('detail');
    // like a chat: it opens at the latest (the card waiting for the user sits just above the box), and follows something new
    // only while the user is at the bottom; otherwise nothing moves under their finger
    const first = drawnFor !== open;
    const atBottom = page.scrollHeight - page.scrollTop - page.clientHeight < 120;
    const before = stream.children.length;
    drawnFor = open;
    paint(stream, conversation(r));
    composerFor();
    if (first || (atBottom && stream.children.length > before && $('confirm').hidden)) page.scrollTop = page.scrollHeight;
    drawModule();
    drawOverview();
  }

  // ---- a survey or writing floor's report (the computer's report page, slimmed): where it stands, the paper's chapters with
  // what was checked, the 递单 it waits on (decided right here), who took over from whom, and the few things a phone may do:
  // run a step that stopped on an error again, add a line and redo, rewrite one chapter. Files and templates stay on the computer.
  const who = id => ({ ...NAMES, antigravity: 'Gemini', opencode: 'OpenCode' })[id] || id || '';
  function drawReport(r, d) {
    const memberReport = d.deep?.by === 'gemini-member' && d.deep.status === 'waiting';
    const can = Boolean(state?.allowStart) && online && !memberReport;
    const running = d.status === 'running';
    const status = d.status === 'setup' ? '目录定好后开始分章写作（请在电脑上确认目录）'
      : d.status === 'queued' ? '等下层交付后自动开工'
      : d.status === 'done' ? '已完成独立复核'
      : memberReport ? ({
        running: d.deep.waitingForBrowser ? '等待已配对的浏览器，下次打开后会接着做。' : 'Gemini 正在调研，报告完成后自动接着做。',
        connect: '请在电脑上连接 Gemini 会员浏览器扩展，连接一次即可。',
        blocked: 'Gemini 会员调研暂时无法继续，请在电脑上查看原因。',
      }[d.deep.memberState] || '正在等 Gemini 网页会员的调研报告，请在电脑上处理。')
      : d.waitingForTicket ? '正在等其他楼层交来所需的资料或实验'
      : d.error ? '' : d.step === 'review' ? '另一家 AI 正在复核' : '正在整理资料';
    const p = (text, cls = '') => text ? '<p' + (cls ? ' class="' + cls + '"' : '') + '>' + esc(text) + '</p>' : '';
    const failed = d.error && !['setup', 'queued', 'done'].includes(d.status);
    let html = '<div class="turn"><div class="me">' + esc(d.paper?.title || d.goal || r.text) + '</div><div class="ai">' + p(status || (failed ? '这一步出错停下了' : r.words));
    if (failed) html += '<div class="doc-trouble">' + p(d.error) + (can ? '<button type="button" class="pick" data-doc="start">重新试一次</button>' : '') + '</div>';
    if (d.paper?.sections.length) {
      const list = d.paper.sections, checked = list.filter(c => c.reviewer).length, waits = list.filter(c => c.proof).length;
      html += '<div class="doc-progress"><div class="doc-meta"><span>已复核 ' + checked + ' / ' + list.length + ' 章' + (waits ? ' · ' + waits + ' 章等你核对' : '')
        + '</span><span>' + Math.round(checked / list.length * 100) + '%</span></div><div class="bar"><i data-pct="' + Math.round(checked / list.length * 100) + '"></i></div></div>';
      html += '<div class="doc-sections">' + list.map((c, i) => {
        const badge = c.proof ? ['等你核对', 'warn'] : c.reviewer ? ['已复核', 'ok'] : c.body ? ['待复核', ''] : ['待写作', ''];
        return '<details class="doc-section"' + (c.proof ? ' open' : '') + '><summary><span>' + esc(c.title) + '</span><em class="' + badge[1] + '">' + badge[0] + '</em></summary>'
          + (c.body ? '<div class="doc-body">' + c.body.split(/\n+/).filter(Boolean).map(x => '<p>' + esc(x) + '</p>').join('') + '</div>' : '')
          + (c.proof ? p('这一章有句子要你核对，在公告栏里点「这几句我看过」放行；要改正文请在电脑上改。', 'muted') : '')
          + (c.reviewer ? p(who(c.author) + ' 起草 · ' + who(c.reviewer) + ' 复核' + (c.relayed ? '（中途自动换过人）' : ''), 'muted') : '')
          + (can && c.body && !c.proof && !running ? '<button type="button" class="pick hush" data-doc="revise-section" data-doc-index="' + i + '">提意见重写这一章…</button>' : '')
          + '</details>';
      }).join('') + '</div>';
    }
    if (d.handoff) {
      const lines = d.handoff.split(/\n+/).filter(Boolean);
      const para = lines.map(x => '<p>' + esc(x) + '</p>').join('');
      html += lines.length > 8 ? '<div class="doc-body">' + lines.slice(0, 6).map(x => '<p>' + esc(x) + '</p>').join('') + '</div><details class="doc-more"><summary>看完整报告 · ' + lines.length + ' 段</summary><div class="doc-body">' + para + '</div></details>'
        : '<div class="doc-body">' + para + '</div>';
    } else if (!d.paper && r.summary) html += p(r.summary);
    if (d.reviewer) html += p(who(d.author) + ' 起草 · ' + who(d.reviewer) + ' 复核' + (d.feedback ? ' · ' + d.feedback : ''), 'muted');
    if (d.relay) html += p('自动换人 · ' + d.relay.step + '：' + (who(d.relay.from) || '一家 AI') + ' 这次用不了' + (d.relay.reason ? '（' + d.relay.reason + '）' : '')
      + '，已改由 ' + (who(d.relay.to) || '另一家 AI') + ' 接着做' + (d.relay.count > 1 ? '（共换了 ' + d.relay.count + ' 次）' : ''), 'muted');
    for (const a of d.advice || []) html += p('交付建议 · ' + a, 'muted');
    if (d.tickets?.length) html += '<div class="doc-tickets"><div class="hhead">跨层递单 <span>等这一步要的资料或实验</span></div>' + d.tickets.map(t =>
      '<div class="doc-ticket">' + p((t.toName ? '交给「' + t.toName + '」：' : '') + t.text) + p(t.decision, 'muted') + (t.needsUser ? '<div data-ticket-slot="' + esc(t.id) + '"></div>' : '') + '</div>').join('') + '</div>';
    if (d.notes?.length) html += '<details class="doc-more"><summary>已补充的说明 · ' + d.notes.length + ' 条</summary>' + d.notes.map(n => p([n.note, n.files ? n.files + ' 份资料' : ''].filter(Boolean).join(' · '), 'muted')).join('') + '</details>';
    const canSupply = failed || (!d.paper && ['waiting', 'idle', 'done'].includes(d.status) && !d.waitingForTicket);
    html += '</div>' + (can && canSupply ? '<div class="picks"><button type="button" class="pick hush" data-doc="supply">' + (d.status === 'done' ? '补充资料后重做这一版…' : '补充说明后继续…') + '</button></div>' : '') + '</div>';
    paint($('stream'), html);
    // a 递单 waiting for the person: the same buttons as on the board (Neighborhood.decisionRow), only once per drawing
    for (const slot of $('stream').querySelectorAll('[data-ticket-slot]')) {
      if (slot.firstChild || !window.Neighborhood?.decisionRow) continue;
      const t = d.tickets.find(x => x.id === slot.dataset.ticketSlot);
      if (!t) continue;
      if (!can) { slot.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: '这张递单在电脑上确认，或打开开工权限后在这里确认。' })); continue; }
      const request = open, project = viewing;
      slot.append(window.Neighborhood.decisionRow({ kind: 'ticket', project, floor: t.to, ticket: t.id, needsDetail: Boolean(t.needsDetail), needsMaterial: Boolean(t.needsMaterial) },
        async (it, value) => {
          try { await api('ticket-decide', { project, floor: it.floor, ticket: it.ticket, ...value }); toast(value.approve ? '好，交给这一层去做' : '好，这张递单不做了'); }
          catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message); throw error; }
          if (open === request) loadDetail();
        }));
    }
  }

  // ---- the overview: every module of this request by where it stands (needs you, working, not started, done) ---------------

  let overviewOpen = false;
  const shut = new Set();   // groups the user folded

  function openOverview() {
    togglePlan(false);
    overviewOpen = true;
    drawOverview();
    $('overview').classList.add('open');
    $('overview').setAttribute('aria-hidden', 'false');
    $('overview').scrollTop = 0;
    history.pushState({ overview: true }, '');
  }

  let floorMode = false, floorBuilding = null;
  function openFloorOffice() {
    if (!officeFloor || !window.Building) return;
    floorMode = true;
    openOverview();
  }
  function drawFloorOffice() {
    const f = officeFloor;
    if (!f) return;
    $('overview-title').textContent = f.level + ' 楼 · ' + f.name;
    $('overview-office').hidden = true;
    let box = $('floor-office-box');
    if (!box) { box = document.createElement('div'); box.id = 'floor-office-box'; box.className = 'ooffice'; $('overview-office').before(box); }
    box.hidden = false;
    const rooms = f.rooms || [];
    const modules = rooms.map(window.Building.floorModule);
    if (!floorBuilding) floorBuilding = window.Building.mount(box, { zoomable: true, onRoom: index => rooms[index] && openRequest(rooms[index].id) });
    floorBuilding.update(window.Building.model({ modules }, { assistant: f.gate || null, experts: Array.isArray(f.experts) ? f.experts : [] }), { key: 'floor:' + viewing + ':' + f.id });
    const row = r => '<li><button class="orow' + (r.done ? ' is-done' : '') + '" type="button" data-open="' + esc(r.id) + '"><span class="ring ' + (r.done ? 'done' : r.need ? 'ask' : r.running ? 'turning' : '') + '"></span>'
      + '<span class="t"><div class="n"><b>' + esc(r.text) + '</b></div><div class="s">' + esc(r.need ? r.need.words : r.words) + '</div></span></button></li>';
    paint($('overview-body'), '<p class="muted ofhint">一间房是这一层的一条需求，点房间放大，再点进去看它自己的模块办公室。</p><ul class="orows">' + rooms.map(row).join('') + '</ul>');
  }
  function closeOverview(fromHistory) {
    if (!overviewOpen) return;
    overviewOpen = false;
    floorMode = false; const fb = $('floor-office-box'); if (fb) fb.hidden = true;
    $('overview').classList.remove('open');
    $('overview').setAttribute('aria-hidden', 'true');
    if (!fromHistory) { skipPop = true; history.back(); }
  }

  function ago(seconds) {
    const m = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
    return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟' : m < 1440 ? Math.round(m / 60) + ' 小时' : Math.round(m / 1440) + ' 天';
  }

  // the project's overview: every request by where it stands; tap one for its thread
  function floorsHtml() {
    const p = projects.find(x => x.id === viewing), floors = p?.brief?.floors || [];
    if (!floors.length) return '';
    const word = f => {
      const waits = f.rooms.filter(r => r.need).length;
      if (waits) return [waits + ' 件等你', 'need'];
      if (f.rooms.some(r => r.running)) return ['正在做', 'work'];
      if (f.state === 'done') return ['已完成', 'done'];
      if (f.state === 'shell') return ['待开工', ''];
      return [(f.roomCount ?? f.rooms.length) + ' 条需求', ''];
    };
    const rows = floors.slice().sort((a, b) => b.level - a.level).map(f => {
      const [w, tone] = word(f), here = atNow() === f.id;
      return '<button type="button" class="ofloor' + (here ? ' here' : '') + '" data-floor-go="' + esc(f.id) + '"' + (here ? ' aria-current="true"' : '') + '>'
        + '<span class="lv">' + Number(f.level) + 'F</span><span class="t"><b>' + esc(f.name) + '</b><small>' + esc(f.handoff || f.goal || '') + '</small></span>'
        + '<em class="' + tone + '">' + esc(w) + '</em>' + CHEV + '</button>';
    }).join('');
    return '<section class="ofloors" data-id="floors"><div class="hhead">楼层 <span>' + floors.length + ' 层 · 点一层就在聊天室里 @ 它</span></div>' + rows + '</section>';
  }
  function drawRequestsOverview() {
    const row = (r, kind, words, extra = '') => '<li><button class="orow' + extra + '" type="button" data-open="' + esc(r.id) + '">'
      + '<span class="ring ' + kind + '"></span><span class="t"><div class="n"><b>' + esc(r.text) + '</b></div>'
      + '<div class="s">' + esc(words) + '</div></span></button></li>';
    const groups = [['need', '等你处理', []], ['work', '正在做', []], ['done', '已完成', []]];
    const put = (key, html) => groups.find(g => g[0] === key)[2].push(html);
    for (const r of requests) {
      if (r.need) put('need', row(r, iconOf(r), wordsOf(r), r.need.kind === 'failed' ? ' is-need' : ''));
      else if (r.done || r.stage === 'finished' || r.stage === 'applied') put('done', row(r, 'done', r.words, ' is-done'));
      else if (r.stage === 'working' && !isLive(r.id)) put('need', row(r, '', '停下了 · ' + r.words));
      else put('work', row(r, 'turning', isLive(r.id) ? '正在做 · ' + r.words : r.words));
    }
    return floorsHtml() + handsOffHtml() + (groupsHtml(groups) || '<p class="muted">还没有需求。</p>');
  }

  // the computer's one switch: how much the AIs do before they come to you (it holds for every project)
  const HANDS = [
    { id: 'watch', name: '我盯着', words: '大纲你来确认，截图和要你亲自试的标准你来验收。' },
    { id: 'easy', name: '省心托管', words: 'AI 自己打磨大纲、自己验收，中途不打扰你；做完停一次给你看。' },
    { id: 'full', name: '全交给 AI', words: '在省心托管之上，打磨好的大纲在这个项目的 7 天授权内直接开工。' },
  ];
  function handsOffHtml() {
    if (!state || !state.canHandsOff) return '';
    const now = HANDS.find(h => h.id === state.handsOff) || HANDS[0];
    return '<section class="hands" data-id="hands"><div class="hhead">托管 <span>所有项目都按这个来</span></div>'
      + '<div class="seg at-' + HANDS.indexOf(now) + '" role="radiogroup" aria-label="托管">' + HANDS.map(h => '<button type="button" role="radio" aria-checked="' + (h === now) + '" data-hands="' + h.id + '"'
        + (h === now ? ' class="on"' : '') + '>' + h.name + '</button>').join('') + '</div><p class="hwords">' + esc(now.words) + '</p></section>';
  }

  async function setHands(level) {
    if (!state || state.handsOff === level) return;
    const before = state.handsOff;
    state = { ...state, handsOff: level };   // the switch moves under the finger at once; back if the computer says no
    drawOverview();
    try {
      await api('hands-off', { level });
    } catch (error) {
      state = { ...state, handsOff: before };
      drawOverview();
      toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
    }
  }

  function groupsHtml(groups) {
    let html = '';
    for (const [key, title, rows] of groups) {
      if (!rows.length) continue;
      html += '<section class="ogroup' + (shut.has(key) ? ' shut' : '') + '" data-id="' + key + '"><button class="ghead" type="button" data-group="' + key + '">'
        + title + ' · ' + rows.length + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>'
        + '<div class="ofold"><ul class="orows">' + rows.join('') + '</ul></div></section>';
    }
    return html;
  }

  // one request's overview: every module by where it stands (needs you, working, not started, done); tap one for its page
  function drawOverview() {
    if (!overviewOpen) return;
    if (floorMode) return drawFloorOffice();
    $('overview-title').textContent = open ? '这条需求的模块' : '概览';
    if (!open) { $('overview-office').hidden = true; paint($('overview-body'), drawRequestsOverview()); return; }
    const { outline, work } = detail;
    const live = isLive(open) || Boolean(work && work.live);
    let html = live ? '<button class="ostop" type="button" data-act="stop">停下这条需求</button>' : '';
    const row = (m, kind, words, at, extra = '') => '<li><button class="orow' + extra + '" type="button" data-module="' + m.index + '">'
      + '<span class="ring ' + kind + '"></span><span class="t"><div class="n"><b>' + esc(m.name) + '</b>' + (at ? '<time>' + ago(at) + '</time>' : '') + '</div>'
      + '<div class="s">' + esc(words) + '</div></span></button></li>';
    const groups = [['need', '等你处理', []], ['work', '正在做', []], ['todo', '还没开始', []], ['done', '已完成', []]];
    const put = (key, html) => groups.find(g => g[0] === key)[2].push(html);
    if (work) {
      for (const m of work.modules) {
        const last = m.steps[m.steps.length - 1];
        const at = last && last.at;
        if (m.state === 'accepting') put('need', row(m, 'ask', '做好了，等你验收', at));
        else if (m.state === 'failed') put('need', row(m, 'need', m.reason || '遇到了问题', at, ' is-need'));
        else if (m.working) put('work', row(m, 'turning', last && !last.outcome ? (KIND[last.kind] || '正在做') + (aiName(last) ? ' · ' + aiName(last) : '') : '正在做', at));
        else if (m.state === 'done') put('done', row(m, 'done', last && last.summary ? last.summary : '已完成', at, ' is-done'));
        else put('todo', row(m, '', m.round ? m.words : m.what, at));
      }
    } else if (outline) {
      for (const m of outline.modules) put('todo', row(m, '', m.what, null));
    }
    html += groupsHtml(groups);
    if (!groups.some(g => g[2].length)) html += '<p class="muted">大纲出来后，模块会列在这里。</p>';
    paint($('overview-body'), html);
    drawOffice();
  }

  // The request's office building, the same as on the computer (renderer/building.js), scaled to the phone: a room for each module,
  // the experts' room, the project assistant at the gate. A tap on a room zooms into it; there, 「打开这个模块」 opens its page.
  let office = null;
  function drawOffice() {
    const box = $('overview-office');
    const { outline, work } = detail;
    const planning = !work && (!outline || outline.running);
    if (!overviewOpen || !open || !window.Building || !(work && work.modules.length) && !planning) { box.hidden = true; return; }
    box.hidden = false;
    if (!office) office = window.Building.mount(box, { zoomable: true, onRoom: index => openModule(index) });
    office.update(window.Building.model(work, { assistant: work && work.assistant, planning: planning ? { planner: null, critics: [] } : null }), { key: open });
  }

  function conversation(r) {
    const { outline, work } = detail;
    const allow = state && state.allowStart;
    let html = '<div class="me">' + esc(r.text) + '</div>';
    if (outline?.progress && !work) {
      const p = outline.progress;
      html += '<div class="event">' + esc(p.label) + ' · 第 ' + p.stepIndex + '/' + p.stepTotal + ' 步' + (p.providerName ? ' · ' + esc(p.providerName) : '') + '</div>';
      if (outline.version == null) return html + typing();
    }
    if (!outline && !work) return html + '<div class="ai"><p class="muted">电脑上的 AI 正在规划，大纲出来后会显示在这里。</p></div>' + typing();

    if (outline) {
      html += '<div class="ai"><p>大纲出来了' + (outline.version > 1 ? '（第 ' + outline.version + ' 版）' : '') + '，一共 ' + outline.modules.length
        + ' 个模块。</p><p>' + esc(outline.goal) + '</p>' + (work ? '' : '<ul class="mods">' + outline.modules.map(outlineModule).join('') + '</ul>') + '</div>';
      // 会审记录：规划出方案、点评逐条提意见、规划逐条回复；关键分歧在这里二选一
      const rv = outline.review && window.ResearchCharts.review(outline.review, { onChoice: online || null });
      if (rv) html += '<div class="ai"><details class="rs-cycle-more"><summary>会审记录 · ' + outline.review.items.length + ' 条意见</summary>' + rv.outerHTML + '</details></div>';
      if (outline.professional) {
        const view = window.ProfessionalView;
        html += '<div class="ai">' + Object.entries(view.fields).map(([k, label]) => '<p><b>' + label + '</b> · '
          + view.label(outline.professional[k].source, outline.approved) + '<br>' + esc(outline.professional[k].text).replace(/\n/g, '<br>') + '</p>').join('') + '</div>';
      }
      if (outline.needsProfessionalPlan) return html + '<div class="event">请先在电脑上补齐专业大纲，再确认开工。</div>';
      if (outline.questions.length) html += '<div class="ai"><p>还有几件事想跟你确认：</p>' + outline.questions.map(q => '<p>· ' + esc(q) + '</p>').join('') + '</div>';
      if (outline.running) return html + '<div class="event">正在按你说的修改大纲</div>' + typing();
      if (!outline.approved && !work) {
        if (!allow) return html + '<div class="event">在电脑上确认这一版大纲后就会开工</div>';
        return html + card('按第 ' + outline.version + ' 版大纲开工？', '', [
          ['start-outline', '确认，按这一版开工', '开工前选批准范围，随时可以停下', true],
          ['say', '想改一改', '在下面说一句哪里要改', false],
        ]);
      }
      html += card('按第 ' + outline.version + ' 版大纲开工？', '', [['', '确认，按这一版开工', '', true]], true);
    }
    if (!work) return html + typing();

    html += '<div class="event">开始做了</div>';
    const done = work.modules.filter(m => m.state === 'done').length;
    html += '<div class="dcard checklist"><div class="q">进度 ' + done + '/' + work.modules.length + '</div><ol class="steps inline">' + stepRows(steps()) + '</ol></div>';
    for (const c of (work.decisions || []).filter(c => c.going)) html += goingCard(c);
    for (const m of work.modules) {
      if (m.state === 'accepting') html += acceptCard(m, (work.decisions || []).find(c => c.module === m.index && c.status === 'waiting'));
      else if (m.state === 'failed') html += card('「' + m.name + '」遇到了问题', m.reason, [['retry:' + m.index, '再试一次', '也可以在下面补一句提示', true]], false, 'card-m' + m.index);
    }
    const g = work.github;
    if (work.finished && g) {   // a project on GitHub: the change goes up as a pull request by itself; 合并 can be pressed here
      const pr = g.pr;
      const see = pr && pr.url ? ' <a class="ghlink" href="' + esc(pr.url) + '" target="_blank" rel="noopener">在 GitHub 上看改动</a>' : '';
      html += '<div class="ai"><p>' + work.modules.length + ' 个模块全部做完了。</p></div>';
      if (g.delivering) html += '<div class="event">正在放到 GitHub 上……</div>';
      else if (pr && pr.state === 'open' && work.applied) {
        html += allow ? card('GitHub 上开好了合并请求 #' + pr.number, pr.count + ' 个文件改动，看一眼没问题就合并。', [['merge', '合并', '合并进「' + g.branch + '」，电脑上的项目文件夹也会跟着更新', true]])
          : '<div class="event">合并请在电脑上确认</div>';
        if (see) html += '<div class="ai"><p class="muted">' + see + '</p></div>';
      } else if (pr && pr.state === 'merged' && work.applied) {
        html += '<div class="ai"><p>已合并进 GitHub 上的「' + esc(g.branch) + '」。</p><p class="muted">' + (pr.synced ? '电脑上的项目文件夹也更新好了。' : '电脑上的项目文件夹没能自动更新，回到电脑上看一眼。') + see + '</p></div>';
      } else if (work.applied) {
        html += '<div class="ai"><p class="muted">这次没有需要放到 GitHub 上的改动。</p></div>';
      } else {
        html += '<div class="ai"><p class="muted">' + (pr && pr.error ? '放到 GitHub 上没有成功：' + esc(pr.error) + '。' : '还没放到 GitHub 上。') + '请在电脑上点「再提交一次」。</p></div>';
      }
    } else if (work.finished) {
      html += '<div class="ai"><p>' + work.modules.length + ' 个模块全部做完了。</p><p class="muted">'
        + (work.applied ? '已经放进项目文件夹。' : '放进项目文件夹这一步，请在电脑上确认。') + '</p></div>';
    } else if (work.live || isLive(open)) {
      const now = work.modules.find(m => m.working);
      html += '<div class="ai"><p class="muted">做了 ' + done + ' / ' + work.modules.length + ' 个模块' + (now ? '，正在做「' + esc(now.name) + '」' : '') + '。</p></div>' + typing();
    } else if (work.other) {
      html += '<div class="event">电脑正在做另一条需求，等它停下再继续</div>';
    } else if ((work.decisions || []).some(c => c.going) && work.modules.every(m => m.state === 'done')) {
      html += '<div class="event">都做完了，确认上面按推荐先做的决定后，就能放进项目</div>';
    } else if (!work.modules.some(m => m.state === 'accepting' || m.state === 'failed')) {
      html += allow ? card('暂停了，做了 ' + done + ' / ' + work.modules.length + ' 个模块。要接着做吗？', '', [['start-work', '继续做', '随时可以停下', true]])
        : '<div class="event">在电脑上点「继续做」就能接着做</div>';
    }
    return html;
  }

  const typing = () => '<div class="typing" aria-label="正在进行"><i></i><i></i><i></i></div>';
  // 「总管正在做什么」 while a coordinator works out its answer (the computer's doing.js; the computer's page has the same line):
  // a breathing dot, what it is doing now in plain words, and after a few seconds how long it has been.
  let doingNow = null, doingClock = null;
  const doingSecs = () => doingNow ? Math.floor((Date.now() - doingNow.start) / 1000) : 0;
  const doingTime = () => { const s = doingSecs(); return s < 4 ? '' : s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : ''); };
  function doingHtml(label = '') {
    const d = doingNow || { words: '正在理解你的意思', who: '' };
    return '<div class="doing' + (d.draft ? ' drafting' : '') + '">' + (label ? '<div class="from doing-from">' + esc(label + (d.who ? ' · ' + d.who : '')) + '</div>' : '')
      + '<div class="doing-draft"' + (d.draft ? '' : ' hidden') + '>' + esc((d.draft || '').slice(0, d.shown || 0)) + '</div>'
      + '<div class="doing-row" role="status" aria-live="polite"><span class="doing-dot" aria-hidden="true"></span><span class="doing-words"><span class="doing-now">'
      + esc(d.words) + '</span></span><span class="doing-time">' + esc(doingTime()) + '</span></div></div>';
  }
  function doingStart() {
    doingNow = { words: '正在理解你的意思', who: '', start: Date.now() };
    clearInterval(doingClock);
    doingClock = setInterval(() => { for (const t of document.querySelectorAll('.doing-time')) t.textContent = doingTime(); }, 1000);
  }
  function doingEnd() { doingNow = null; clearInterval(doingClock); doingClock = null; }
  // 总管边写边显示（2026-12-11，reply-draft.js）：它正在说的话一个字一个字打出来，落后得越多打得越快
  let draftFrame = null;
  function draftPace() {
    draftFrame = null;
    if (!doingNow || !doingNow.draft) return;
    const left = doingNow.draft.length - (doingNow.shown || 0);
    if (left <= 0) return;
    doingNow.shown = (doingNow.shown || 0) + (calm() ? left : Math.max(1, Math.ceil(left / 14)));
    for (const box of document.querySelectorAll('.doing-draft')) {
      box.hidden = false;
      box.textContent = doingNow.draft.slice(0, doingNow.shown);
      box.parentElement?.classList.add('drafting');
    }
    draftFrame = requestAnimationFrame(draftPace);
  }
  function doingSet(m) {
    if (!doingNow) return;
    if (typeof m.draft === 'string' && m.draft && m.draft !== doingNow.draft) {
      if (!m.draft.startsWith((doingNow.draft || '').slice(0, doingNow.shown || 0))) doingNow.shown = 0;
      doingNow.draft = m.draft.slice(0, 2000);
      if (!draftFrame) draftPace();
    }
    const words = typeof m.words === 'string' && m.words.trim() ? m.words.trim().slice(0, 40) : doingNow.words;
    const who = typeof m.who === 'string' ? m.who.slice(0, 20) : doingNow.who;
    const changed = words !== doingNow.words;
    doingNow.words = words;
    if (who && who !== doingNow.who) {
      doingNow.who = who;
      for (const f of document.querySelectorAll('.doing-from')) f.textContent = '小区总管 · ' + who;
    }
    if (!changed) return;
    for (const box of document.querySelectorAll('.doing-words')) {
      const fresh = document.createElement('span');
      fresh.className = 'doing-now';
      fresh.textContent = words;
      if (calm() || !fresh.animate) { box.replaceChildren(fresh); continue; }
      for (const o of box.children) o.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }],
        { duration: 200, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }).finished.then(() => o.remove(), () => o.remove());
      box.append(fresh);
      fresh.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 60, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'backwards' });
    }
  }
  const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  const TICK = '<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  function card(question, reason, options, decided = false, id = null) {
    return '<div class="dcard' + (decided ? ' decided' : '') + '"' + (id ? ' id="' + id + '"' : '') + '><div class="q">' + esc(question) + '</div>'
      + (reason ? '<div class="reason">' + esc(reason) + '</div>' : '')
      + options.map(([act, label, consequence, main]) => '<button class="opt' + (main ? ' main' : '') + (decided ? ' chosen' : '') + '" type="button" data-act="' + esc(act) + '">'
        + '<span class="l"><div class="b">' + esc(label) + '</div>' + (consequence ? '<div class="c">' + esc(consequence) + '</div>' : '') + '</span>'
        + (decided ? TICK : '') + '</button>').join('') + '</div>';
  }

  // 决定卡片 that went on as recommended: the work did not stop; the person may still pick the other option
  function goingCard(c) {
    return card(c.question, '已按推荐先做了：' + c.why + '。选别的也来得及，东西还没放进项目。',
      c.options.map((o, i) => ['answer:' + c.number + ':' + i, o.label + (i === c.recommended ? '（推荐）' : ''), o.consequence, i === c.recommended]),
      false, 'card-d' + c.number);
  }

  function acceptCard(m, waiting) {
    const rows = m.criteria.map(c => '<div class="crow"><span class="ct">' + esc(c.text) + '</span>'
      + (c.result === true ? '<span class="yes">通过</span>' : c.result === false ? '<span class="no">不对</span>'
        : '<span class="judge"><button class="ok" type="button" data-pass="' + m.index + ':' + c.index + '">通过</button>'
          + '<button type="button" data-fail="' + m.index + ':' + c.index + '">不对</button></span>') + '</div>').join('');
    const hint = waiting ? '<div class="reason">推荐「' + esc(waiting.options[waiting.recommended].label) + '」：' + esc(waiting.why) + '</div>' : '';
    return '<div class="dcard" id="card-m' + m.index + '"><div class="q">「' + esc(m.name) + '」做好了，按这几条验收一下</div>' + hint + rows + '</div>';
  }

  function outlineModule(m) {
    return '<li><button class="head" type="button" data-module="' + m.index + '"><span class="no">' + (m.index + 1) + '</span>'
      + '<span class="name">' + esc(m.name) + '</span>' + CHEV + '</button></li>';
  }

  // the module checklist (the pill's card and the progress card in the conversation): done ones struck through, tap one for its page
  function stepRows(list) {
    return list.map(s => '<li class="' + (s.done ? 'is-done' : '') + (s.need ? ' is-need' : '') + '"><button type="button" data-module="' + s.index + '">'
      + '<span class="ring ' + s.kind + '"></span><span class="t"><div class="n"><span>' + esc(s.name) + '</span></div>'
      + (s.done ? '' : '<div class="s">' + esc(s.words) + '</div>') + '</span>' + CHEV + '</button></li>').join('');
  }

  // ---- one module's page: what it is, how it is checked, who does it, what happened. Read only: decisions stay on the request page.

  const NAMES = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', kimi: 'Kimi', grok: 'Grok', deepseek: 'DeepSeek', glm: 'GLM' };
  const KIND = { write: '写代码', review: '检查', act: '操作', check: '核对' };
  const OUTCOME = { ok: '完成', changes: '要改', failed: '没成功', stopped: '停下了' };
  const aiName = w => w ? (NAMES[w.provider] || w.provider) + (w.model ? ' · ' + w.model : '') : '';
  let moduleOpen = null;
  let skipPop = false;

  function openModule(index) {
    togglePlan(false);
    moduleOpen = index;
    drawModule();
    $('module').classList.add('open');
    $('module').setAttribute('aria-hidden', 'false');
    $('module').scrollTop = 0;
    history.pushState({ module: index }, '');
  }

  function closeModule(fromHistory) {
    if (moduleOpen === null) return;
    moduleOpen = null;
    $('module').classList.remove('open');
    $('module').setAttribute('aria-hidden', 'true');
    if (!fromHistory) { skipPop = true; history.back(); }   // that back is ours: it must not close the request page too
  }

  function drawModule() {
    if (moduleOpen === null) return;
    const { outline, work } = detail;
    const w = work && work.modules.find(m => m.index === moduleOpen);
    const o = outline && outline.modules.find(m => m.index === moduleOpen);
    const m = w || o;
    if (!m) return;
    const total = (work || outline).modules.length;
    const kind = w ? (w.working ? 'turning' : w.state === 'done' ? 'done' : w.state === 'failed' ? 'need' : w.state === 'accepting' ? 'ask' : '') : '';
    $('module-icon').className = 'ring ' + kind;
    $('module-title').textContent = m.name;
    $('module-count').textContent = (moduleOpen + 1) + '/' + total;

    let html = '<h1 class="mtitle' + (w && w.state === 'done' ? ' struck' : '') + '"><span>' + esc(m.name) + '</span></h1>'
      + '<div class="mstate">' + esc(w ? (w.working ? '正在做' : w.words) : '还没开始') + (w && w.round > 1 ? ' · 第 ' + w.round + ' 轮' : '') + '</div>';
    if (w && (w.state === 'accepting' || w.state === 'failed')) {
      html += '<button class="go" type="button" data-go="' + w.index + '">' + (w.state === 'accepting' ? '等你验收，回到主页面处理' : '需要你看一下，回到主页面处理') + CHEV + '</button>';
    }
    if (w?.professional) html += window.ProfessionalView.report(w.professional, {part:'module', index:w.index}).outerHTML;
    if (w && w.reason) html += '<div class="reason">' + esc(w.reason) + '</div>';
    if (w && w.shot) {   // what the trial run saw: a phone-sized screen first, then a computer's; each picture comes when it is fetched
      const sh = w.shot;
      const fig = (which, label) => '<figure class="shot ' + which + '"><div class="frame"><img data-shot="' + w.index + ':' + which + ':' + sh.at + '" alt="' + label + '的样子"></div><figcaption>' + label + '</figcaption></figure>';
      html += '<section><h2>试玩截图</h2><div class="shots">' + (sh.mobile ? fig('mobile', '手机上') : '') + (sh.desktop ? fig('desktop', '电脑上') : '') + '</div>'
        + (sh.blank ? '<p class="muted">截到的是一片空白，可能页面还没做好。</p>' : '')
        + (sh.errors ? '<p class="muted">打开时页面报了 ' + sh.errors + ' 个错误。</p>' : '')
        + '<p class="muted">想亲手试一试，请在电脑上打开。</p></section>';
    }
    html += '<section><h2>做什么</h2><p>' + esc(m.what) + '</p></section>';
    const crit = w ? w.criteria : o.criteria.map(text => ({ text, result: null }));
    html += '<section><h2>怎么算做好了</h2><ul class="clist">' + crit.map(c => '<li class="' + (c.result === true ? 'yes' : c.result === false ? 'no' : '') + '">'
      + '<span class="cm">' + (c.result === true ? '✓' : c.result === false ? '✗' : '') + '</span><span>' + esc(c.text) + '</span></li>').join('') + '</ul></section>';
    if (w && w.problems.length) html += '<section><h2>检查发现的问题</h2><ul class="plist">' + w.problems.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul></section>';
    for (const trial of o?.trials || []) {
      html += '<details><summary>怎么试玩 · ' + esc(trial.criterion) + '</summary><p class="muted">' +
        trial.steps.map(esc).join(' → ') + '</p></details>';
    }
    const people = m.who || {};
    if (people.write || people.review) {
      html += '<section><h2>由谁来做</h2><div class="who">' + (people.write ? '<div><span>写代码</span><b>' + esc(aiName(people.write)) + '</b></div>' : '')
        + (people.review ? '<div><span>检查</span><b>' + esc(aiName(people.review)) + '</b></div>' : '') + '</div></section>';
    }
    if (m.parts && m.parts.length) html += '<section><h2>组成部分</h2><ul class="plist">' + m.parts.map(p => '<li><b>' + esc(p.name) + '</b> ' + esc(p.what) + '</li>').join('') + '</ul></section>';
    if (w && w.steps.length) {
      html += '<section><h2>经过</h2><ol class="steps inline log">' + w.steps.slice().reverse().map(st => '<li class="' + (st.outcome ? 'is-past' : '') + '"><div class="row">'
        + '<span class="ring ' + (st.outcome ? (st.outcome === 'ok' ? 'done' : st.outcome === 'failed' ? 'need' : '') : 'turning') + '"></span>'
        + '<span class="t"><div class="n">' + esc((st.role ? st.role : KIND[st.kind] || st.kind) + ' · ' + aiName(st)) + '</div>'
        + '<div class="s">' + esc(st.outcome ? OUTCOME[st.outcome] || st.outcome : '正在进行') + (st.at ? ' · ' + when(st.at) : '') + '</div>'
        + (st.summary ? '<p>' + esc(st.summary) + '</p>' : '') + '</span></div></li>').join('') + '</ol></section>';
    }
    paint($('module-body'), html);
    showShots();
  }

  // the pictures, fetched one at a time and kept for this visit; the frame holds its shape until a picture is in, so nothing moves
  const shots = new Map();
  function showShots() {
    const req = open;
    for (const img of $('module-body').querySelectorAll('img[data-shot]')) {
      const key = req + ':' + img.dataset.shot;
      if (shots.has(key)) { put(img, shots.get(key)); continue; }
      const [module, which] = img.dataset.shot.split(':');
      shots.set(key, null);
      requestApi('shot', { request: req, module: Number(module), which }).then(res => {
        if (!res || !res.src) { shots.delete(key); return; }
        shots.set(key, res.src);
        if (shots.size > 24) shots.delete(shots.keys().next().value);
        for (const el of $('module-body').querySelectorAll('img[data-shot]')) if (open === req && req + ':' + el.dataset.shot === key) put(el, res.src);
      }, () => shots.delete(key));
    }
    function put(img, src) {
      if (!src || img.src === src) return;
      img.addEventListener('load', () => img.classList.add('in'), { once: true });
      img.src = src;
      const [module, view, stamp] = img.dataset.shot.split(':');
      const m = detail.work?.modules.find(item => item.index === Number(module));
      const finished = m?.state === 'done' && detail.work.finished && state?.allowStart;
      if ((!finished && m?.state !== 'accepting') || !m?.shot?.pointable) return;
      const button = document.createElement('button'); button.textContent='点出要改的地方'; button.type='button';
      button.onclick=async()=>{
        try {
          const at=Number(stamp), data=await requestApi('shot-points',{request:req,module:Number(module),which:view,at});
          window.pointFeedback({ src,anchors:data.anchors,criteria:finished ? [{index:0,text:'修改这一版'}] : m.criteria.filter(c=>c.result==='pending'),view,
            send:points=>requestApi('point-feedback',{request:req,module:Number(module),step:data.step,at,points}),
            onDone:()=>refresh() });
        } catch(e) { button.textContent=e.message; }
      };
      img.closest('figure').append(button);
    }
  }

  function when(seconds) {
    const d = new Date(seconds * 1000);
    const pad = n => String(n).padStart(2, '0');
    return (d.toDateString() === new Date().toDateString() ? '' : (d.getMonth() + 1) + '月' + d.getDate() + '日 ') + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  $('module-back').addEventListener('click', () => closeModule(false));

  // the box at the bottom: there when there is something to say ("想改哪里" before the start, a hint for a module that failed)
  let sayAction = null;
  function composerFor() {
    const { outline, work } = detail;
    const failed = work && work.modules.find(m => m.state === 'failed');
    sayAction = null;
    if (outline && !outline.approved && !outline.running && !work) sayAction = { kind: 'revise', hint: '想改哪里？说一句就行' };
    else if (failed) sayAction = { kind: 'retry', module: failed.index, hint: '给「' + failed.name + '」补一句提示，让它再试一次' };
    $('reply').hidden = !sayAction;
    if (sayAction) $('say').placeholder = sayAction.hint;
  }

  const say = $('say');
  say.addEventListener('input', () => {
    $('say-send').disabled = !say.value.trim();
    say.style.height = 'auto';
    say.style.height = Math.min(say.scrollHeight, 140) + 'px';
  });
  $('reply').addEventListener('submit', async event => {
    event.preventDefault();
    const note = say.value.trim();
    if (!note || !sayAction) return;
    const id = open;
    say.value = '';
    say.dispatchEvent(new Event('input'));
    if (sayAction.kind === 'revise') await act(() => requestApi('revise', { request: id, note }), '收到，正在改大纲');
    else await act(() => requestApi('retry', { request: id, module: sayAction.module, note }), '在重新做了');
  });

  // the progress card that drops down from the pill
  function togglePlan(yes = $('plan').hidden) {
    const plan = $('plan');
    $('pill').setAttribute('aria-expanded', String(yes));
    // the card grows out of the pill (like the Claude app) and goes back into it: style.css moves it between the pill's shape
    // (--from) and its own on [hidden], so tapping again halfway simply turns it round
    plan.style.setProperty('--from', pillShape());
    if (yes) {
      plan.hidden = false;
      addShade(() => togglePlan(false));
    } else if (!plan.hidden) {
      plan.hidden = true;
      dropShade();
    }
  }

  // The pill's shape as a clip of the card, worked out without the card on screen: the card spans the page less 12px a side (at
  // most 620px, centred) and its top is 2px above the pill's (style.css: .plan top and .tbar padding).
  function pillShape() {
    const p = $('pill').getBoundingClientRect();
    const width = Math.min(document.documentElement.clientWidth - 24, 620);
    const left = (document.documentElement.clientWidth - width) / 2;
    const top = p.top - 2;
    const px = n => Math.round(n) + 'px';
    return 'inset(' + px(p.top - top) + ' ' + px(left + width - p.right) + ' calc(100% - ' + px(p.bottom - top) + ') ' + px(p.left - left)
      + ' round ' + px(p.height / 2) + ')';
  }

  let shade = null;
  function addShade(onTap) {
    dropShade();
    shade = document.createElement('div');
    shade.className = 'shade';
    shade.addEventListener('click', onTap);
    $('detail').appendChild(shade);
  }
  function dropShade() {
    if (shade) shade.remove();
    shade = null;
  }

  $('pill').addEventListener('click', () => togglePlan());
  $('plan-close').addEventListener('click', () => togglePlan(false));
  $('more').addEventListener('click', () => openOverview());
  $('overview-back').addEventListener('click', () => closeOverview(false));
  $('home-overview').addEventListener('click', () => openOverview());

  // ---- confirm sheet -------------------------------------------------------------------------------------------------------

  // choices: [{ value, label }] shows one button each (the first stands out) in place of the single yes; the answer carries the value
  let sheets = 0;   // which sheet is showing: a closing one must not hide the next (the scope sheet is followed by another at once)
  const SHEET_EASE = Motion.ease('out');
  function sheetIn() {
    const veil = $('veil'), sheet = $('confirm'), was = !sheet.hidden;
    for (const el of [veil, sheet]) { for (const a of el.getAnimations()) a.cancel(); el.hidden = false; }
    if (was || calm() || !sheet.animate) return;
    // 先在屏幕外排好版、画好一帧，下一帧再开始滑，第一帧不会被排版拖住
    sheet.style.transform = 'translate3d(0, 100%, 0)'; veil.style.opacity = '0';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      sheet.style.transform = ''; veil.style.opacity = '';
      veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Motion.ms('slow'), easing: Motion.ease('out') });
      sheet.animate([{ transform: 'translate3d(0, 100%, 0)' }, { transform: 'translate3d(0, 0, 0)' }], { duration: Motion.ms('slow', 1.15), easing: SHEET_EASE });
    }));
  }
  function sheetOut(mine) {
    const veil = $('veil'), sheet = $('confirm');
    const hide = () => { if (sheets === mine) { veil.hidden = true; sheet.hidden = true; } };
    if (calm() || !sheet.animate) return hide();
    veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: Motion.ms('exit'), easing: Motion.ease('in'), fill: 'forwards' });
    sheet.animate([{ transform: 'translate3d(0, 0, 0)' }, { transform: 'translate3d(0, 100%, 0)' }], { duration: Motion.ms('exit'), easing: Motion.ease('in'), fill: 'forwards' })
      .onfinish = () => { hide(); for (const el of [veil, sheet]) for (const a of el.getAnimations()) a.cancel(); };
  }
  function confirmSheet({ title, words, yes, note, noteOptional = false, no = '先不了', choices = null }) {
    const mine = ++sheets;
    return new Promise(resolve => {
      $('confirm-title').textContent = title;
      $('confirm-words').textContent = words || '';
      $('confirm-yes').textContent = yes || '';
      $('confirm-yes').hidden = Boolean(choices);
      $('confirm-no').textContent = no;
      const box = $('confirm-choices');
      box.replaceChildren(...(choices || []).map((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = i === 0 ? 'primary' : 'secondary';
        b.textContent = c.label;
        b.onclick = () => done({ ok: true, value: c.value });
        return b;
      }));
      const area = $('confirm-note');
      area.hidden = !note;
      area.value = '';
      area.placeholder = note || '';
      sheetIn();
      const done = answer => {
        if (sheets === mine) sheetOut(mine);   // a sheet opened right after this one stays
        $('confirm-yes').onclick = $('confirm-no').onclick = $('veil').onclick = null;
        resolve(answer);
      };
      $('confirm-yes').onclick = () => {
        if (note && !noteOptional && !area.value.trim()) { area.focus(); return; }
        done({ ok: true, note: area.value.trim() });
      };
      $('confirm-no').onclick = $('veil').onclick = () => done({ ok: false });
      if (note) setTimeout(() => area.focus(), 350);
    });
  }

  async function act(fn, success) {
    try {
      await fn();
      if (success) toast(success);
    } catch (error) {
      toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
    }
    refresh();
  }

  // The start, as on the computer: the same explanation, then the same choice of how far the approval reaches (this project for
  // 7 days, until this request is done, or 2 hours), with "until done" explained once more. Already covered: one confirm.
  async function startFlow(kind) {
    const id = open;
    const project = viewing, version = detail.outline?.version;
    let words;
    try {
      words = await requestApi('start-words', { request: id }, project);
      if (id !== open || project !== viewing) return;
    } catch (error) {
      return toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
    }
    let scope = null;
    if (words.covered) {
      const answer = await confirmSheet({ title: words.title, words: words.detail + '\n\n在你之前批准的范围里，确认后直接开工。',
        yes: kind === 'outline' ? '确认，按这一版开工' : '继续做', no: '再看看' });
      if (!answer.ok) return;
    } else {
      for (;;) {
        const answer = await confirmSheet({ title: words.title, words: words.detail, choices: words.scopes.map(s => ({ value: s.kind, label: s.label })) });
        if (!answer.ok) return;
        if (answer.value === 'request' && words.requestWords) {
          const sure = await confirmSheet({ title: '“这条需求做完为止”管什么', words: words.requestWords, yes: '明白了，开工', no: '换一个范围' });
          if (!sure.ok) continue;
        }
        scope = answer.value;
        break;
      }
    }
    if (id !== open || project !== viewing) return;
    if (kind === 'outline') await act(() => requestApi('approve', { request: id, version, scope }, project), '开工了');
    else await act(() => requestApi('start', { request: id, scope }), '接着做了');
  }

  // ---- taps ----------------------------------------------------------------------------------------------------------------

  document.addEventListener('click', async event => {
    const t = event.target.closest('button');
    if (!t) return;
    const d = t.dataset, targetRequest = open, targetProject = viewing;
    if (d.patch) return window.ProfessionalView.nextPart(t, (part, index, revision, offset) =>
      requestApi('report-diff', { request: targetRequest, part, index, revision, offset }, targetProject));
    if (d.experiment !== undefined && detail.research) {
      const card = detail.research, request = open, project = viewing;
      if (d.experiment === 'stop') {
        return act(() => requestApi('research-stop', { request }, project), '已停下本轮训练');
      }
      if (d.experiment === 'own' || d.experiment === 'retry') {
        const own = d.experiment === 'own';
        const answer = await confirmSheet(own
          ? { title: '下一轮按你说的试', words: '写下想试的改法，研究层照这个安排下一轮。', yes: '按我说的试', note: '比如：学习率减半，再加一组不带经验回放的对照' }
          : { title: '再试一次？', words: '卡住的那一步会重新跑。缺资料、数据集路径或依赖说明的话，补在下面（可不填）。', yes: '再试一次', note: '补充说明（可不填）', noteOptional: true });
        if (!answer.ok || open !== request || viewing !== project) return;
        return act(() => requestApi('research-choice', { request, version: card.version, option: d.experiment, note: answer.note || '' }, project),
          own ? '已交给研究层' : '好，重新试这一步');
      }
      if (d.experiment === 'end') {
        const answer = await confirmSheet({ title: '到此为止，结束研究层？', words: '会按当前已有轮次冻结快照并结算这一层。', yes: '够了，结束这一层' });
        if (!answer.ok || open !== request || viewing !== project) return;
        return act(() => requestApi('research-choice', { request, version: card.version, option: 'end' }, project), '已结束这一研究层');
      }
      const option = d.experiment === 'pay' ? 'pay' : Number(d.experiment);
      if (option === 'pay') {
        const answer = await confirmSheet({ title: '同意这轮付费训练？', words: card.quote, yes: '只批准这一轮' });
        if (!answer.ok || open !== request || viewing !== project) return;
      }
      return act(() => requestApi('research-choice', { request, version: card.version, option }, project), '已交给研究层');
    }
    if (d.doc !== undefined && detail.doc) {   // the report page: run the stuck step again, add a line, rewrite one chapter
      const request = open, project = viewing, index = d.docIndex === undefined ? null : Number(d.docIndex);
      const sheet = d.doc === 'start' ? { title: '重新试一次？', words: '出错的这一步会重新做，已经写好的部分不动。', yes: '重新试一次' }
        : d.doc === 'supply' ? { title: '补充后重做', words: '写下要参考的出处、补充背景或修改要求。本地文件请在电脑上导入。', yes: detail.doc.status === 'done' ? '带着补充重做' : '带着补充继续', note: '比如：补上 2025 年之后的论文，标明每条结论的出处' }
        : { title: '重写「' + (detail.doc.paper?.sections[index]?.title || '这一章') + '」', words: '只重写并复核这一章，其他章不动。', yes: '只重写这一章', note: '比如：精简三分之一，补上实验环境说明' };
      const answer = await confirmSheet(sheet);
      if (!answer.ok || open !== request || viewing !== project) return;
      return act(async () => {
        const doc = await requestApi('floor-document', { request, action: d.doc, ...(answer.note ? { note: answer.note } : {}), ...(index === null ? {} : { index }) }, project);
        if (doc && open === request && viewing === project) { detail = { ...detail, doc }; drawDetail(); }
      }, d.doc === 'revise-section' ? '好，这一章重写后会再复核' : '好，接着做了');
    }
    if (d.floorGo !== undefined) {
      // one chat room: a floor is not a page of its own, it is an @ in the box
      const p = projects.find(x => x.id === viewing);
      atFloor(d.floorGo || null, p?.brief?.floors.find(f => f.id === d.floorGo) || null);
      closeOverview(false); drawHome(); ask.focus();
      return;
    }
    if (d.open) return openRequest(d.open, t);
    if (d.hands) return setHands(d.hands);
    if (t.id === 'notify') return turnOnNotify();
    if (d.create !== undefined) return createSuggestions(t.closest('[data-suggestions]'));
    if (d.group) {
      if (shut.has(d.group)) shut.delete(d.group); else shut.add(d.group);
      t.closest('.ogroup').classList.toggle('shut', shut.has(d.group));   // only the fold moves; nothing is drawn again
      return;
    }
    if (d.module !== undefined) return openModule(Number(d.module));
    if (d.go !== undefined) {   // back to the request's page, at the card that needs the user
      if (overviewOpen) {   // came through the overview: both pages close, in one step back
        moduleOpen = null;
        overviewOpen = false;
        for (const id of ['module', 'overview']) { $(id).classList.remove('open'); $(id).setAttribute('aria-hidden', 'true'); }
        skipPop = true;
        history.go(-2);
      } else closeModule(false);
      const target = $('card-m' + d.go);
      if (target) {   // once the page is back: bring the card into view, then let it glow once so the eye finds it
        target.scrollIntoView({ behavior: calm() ? 'instant' : 'smooth', block: 'center' });
        target.classList.remove('here');
        void target.offsetWidth;
        target.classList.add('here');
        target.addEventListener('animationend', () => target.classList.remove('here'), { once: true });
      }
      return;
    }
    if (d.act === 'stop') {
      const answer = await confirmSheet({ title: '停下这条需求？', words: '正在进行的这一步做完就停，不会留下做了一半的东西。之后可以接着做。', yes: '停下' });
      if (answer.ok && open === targetRequest && viewing === targetProject) act(() => requestApi('stop', { request: targetRequest }, targetProject), '会在这一步做完后停下');
      return;
    }
    if (d.act === 'merge') {
      const g = detail && detail.work && detail.work.github;
      const pr = g && g.pr;
      const words = { A: '新增', M: '修改', D: '删除' };
      const answer = await confirmSheet({ title: '合并进 GitHub 上的「' + (g ? g.branch : 'main') + '」？',
        words: (pr ? pr.files.slice(0, 8).map(f => words[f.status] + ' ' + f.path).join('\n') + (pr.count > 8 ? '\n……' : '') + '\n\n' : '')
          + '合并后电脑上的项目文件夹会跟着更新；GitHub 上每一版都留着，以后想退回也可以。', yes: '合并' });
      if (answer.ok && open === targetRequest && viewing === targetProject) act(() => requestApi('merge', { request: targetRequest }, targetProject), '合并好了');
      return;
    }
    if (d.act === 'start-outline') return startFlow('outline');
    if (d.act === 'start-work') return startFlow('work');
    if (d.act === 'say') { say.focus(); return; }
    if (d.act && d.act.startsWith('answer:')) {
      const [card, choice] = d.act.slice(7).split(':').map(Number);
      if (choice === 0) return act(() => requestApi('answer', { request: open, card, choice }), '好，就按这个');
      const answer = await confirmSheet({ title: '哪里不对？', words: '说一句就行，会退回让 AI 照着改。', yes: '退回重做', note: '比如：数字太小看不清' });
      if (answer.ok && open === targetRequest && viewing === targetProject) act(() => requestApi('answer', { request: targetRequest, card, choice, reason: answer.note }, targetProject), '已经退回了');
      return;
    }
    if (d.act && d.act.startsWith('retry:')) return act(() => requestApi('retry', { request: open, module: Number(d.act.slice(6)), note: '' }), '在重新做了');
    if (d.pass || d.fail) {
      const [module, criterion] = (d.pass || d.fail).split(':').map(Number);
      if (d.pass) return act(() => requestApi('decide', { request: open, module, criterion, passed: true }));
      const answer = await confirmSheet({ title: '哪里不对？', words: '说一句就行，会让 AI 照着改。', yes: '让它改', note: '比如：按钮点了没反应' });
      if (answer.ok && open === targetRequest && viewing === targetProject) act(() => requestApi('decide', { request: targetRequest, module, criterion, passed: false, reason: answer.note }, targetProject), '已经告诉它了');
    }
  });
  $('back').addEventListener('click', () => closeRequest(false, true));

  // ---- the card and the pill: a plain shape of the one flies to the other (only opacity and a small fixed box move) ---------
  // times and curves: the page's motion tokens (renderer/motion.js reads them from style.css)
  const MORPH_MS = Motion.ms('base', 1.15);
  const EASE_OUT = Motion.ease('out');
  const EASE_IN = Motion.ease('in');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => reducedMotion.matches;
  const threadAnimations = new Set();
  let ghost = null;
  function animateThread(el, frames, timing) {
    const animation = el.animate(frames, timing);
    threadAnimations.add(animation);
    const forget = () => threadAnimations.delete(animation);
    animation.finished.then(forget, forget);
    return animation;
  }
  function stopThreadMotion() {
    for (const animation of threadAnimations) animation.cancel();
    threadAnimations.clear(); ghost?.remove(); ghost = null;
    $('detail').classList.remove('morphing');
  }
  reducedMotion.addEventListener('change', () => {
    if (calm()) {
      stopThreadMotion();
      $('detail').classList.toggle('open', open !== null);
    }
  });
  function morph(fromEl, toEl) {
    const a = fromEl.getBoundingClientRect(), b = toEl.getBoundingClientRect();
    if (!a.width || !b.width || !b.height) return;
    const shape = document.createElement('div');
    shape.className = 'morph-ghost'; shape.setAttribute('aria-hidden', 'true');
    Object.assign(shape.style, { left: b.left + 'px', top: b.top + 'px', width: b.width + 'px', height: b.height + 'px' });
    document.body.appendChild(shape); ghost = shape;
    // Measure the two endpoints once. Only the compositor moves and resizes the snapshot.
    const from = 'translate(' + (a.left-b.left) + 'px,' + (a.top-b.top) + 'px) scale(' + a.width/b.width + ',' + a.height/b.height + ')';
    const go = animateThread(shape, [{ transform: from, opacity: 1 }, { transform: 'none', opacity: 1, offset: .8 },
      { transform: 'none', opacity: 0 }], { duration: MORPH_MS, easing: EASE_OUT });
    go.onfinish = go.oncancel = () => { shape.remove(); if (ghost === shape) ghost = null; };
  }

  // Only a horizontal edge gesture takes the page. Touch samples coalesce to one visual update per display frame.
  let drag = null, dragFrame = 0;
  const topPage = () => (moduleOpen !== null ? $('module') : overviewOpen ? $('overview') : open ? $('detail') : null);
  document.addEventListener('touchstart', event => {
    const page = topPage(), t = event.touches[0];
    if (drag) { letGo(false); return; }
    if (!page || event.touches.length !== 1 || t.clientX > 24 || !$('confirm').hidden || neighborhood.open) return;
    drag = { page, x: t.clientX, y: t.clientY, dx: 0, last: performance.now(), speed: 0, on: false };
  }, { passive: true });
  document.addEventListener('touchmove', event => {
    if (!drag || event.touches.length !== 1) return;
    const t = event.touches[0], dx = t.clientX - drag.x, dy = t.clientY - drag.y;
    if (!drag.on) {
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) { drag = null; return; }
      if (dx < 8) return;
      stopThreadMotion();
      drag.on = true;
      drag.page.classList.add('dragging');
    }
    const now = performance.now();
    drag.speed = (dx - drag.dx) / Math.max(1, now - drag.last); drag.last = now;
    drag.dx = Math.max(0, dx);
    if (!dragFrame && !calm()) dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      if (drag) drag.page.style.transform = 'translateX(' + drag.dx + 'px)';
    });
  }, { passive: true });
  function letGo(ended) {
    if (!drag) return;
    const { page, dx, last, speed, on } = drag;
    cancelAnimationFrame(dragFrame); dragFrame = 0; drag = null;
    if (!on) return;
    const finish = ended && page === topPage() && (dx > page.clientWidth / 3 || (dx > 24 && performance.now() - last < 90 && speed > .5));
    page.classList.remove('dragging');
    page.style.transform = '';
    if (finish) {
      if (page === $('module')) closeModule(false); else if (page === $('overview')) closeOverview(false); else closeRequest(false);
    } else if (!calm()) {
      animateThread(page, [{ transform: 'translateX(' + dx + 'px)' }, { transform: 'none' }],
        { duration: Motion.ms('base', .75), easing: EASE_OUT });
    }
  }
  document.addEventListener('touchend', () => letGo(true));
  document.addEventListener('touchcancel', () => letGo(false));
  window.addEventListener('popstate', event => {
    if (skipPop) { skipPop = false; return; }
    if (reader.isOpen) { reader.close(); return; }
    if (sceneSheet.isOpen && !wide()) { sceneSheet.close(); return; }
    if (neighborhood.open) neighborhood.dismiss(false, true);
    else if (drawerOpen) drawer(false, true);
    else if (moduleOpen !== null) closeModule(true);
    else if (overviewOpen) closeOverview(true);
    else if (open) closeRequest(true);
    else leaveProject(true);
    if (!viewing && event.state?.city) neighborhood.show();
  });

  // ---- 对话框里的权限请求 (chat-ask.js, 2026-12-16): what the computer waits for your yes on, as a card above the chat box -------
  // The same card as on the computer. Red lines (deleting, rolling back, risky changes) show here but are answered at the computer.
  let askOpen = false, askBusy = false;
  function drawAsks() {
    const asks = Array.isArray(state?.asks) ? state.asks : [];
    let dock = $('ask-dock');
    if (!dock) {
      dock = document.createElement('section');
      dock.id = 'ask-dock';
      dock.className = 'ask-dock';
      dock.setAttribute('aria-live', 'assertive');
      $('composer').insertBefore(dock, $('composer').querySelector('.box'));
    }
    const it = asks[0];
    dock.hidden = !it;
    if (!it) { dock.replaceChildren(); return; }
    if (dock.dataset.id !== it.id) { askOpen = false; askBusy = false; }
    dock.dataset.id = it.id;
    dock.dataset.level = it.level;
    const red = it.level === 'red';
    const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
    const card = node('article', 'ask-card');
    const head = node('header', 'ask-head');
    head.append(node('span', 'ask-seal', red ? '红' : '准'), node('span', 'ask-kicker', red ? '红线 · 请到电脑上点' : '电脑在等你点头'));
    if (asks.length > 1) head.append(node('span', 'ask-more', '还有 ' + (asks.length - 1) + ' 件'));
    card.append(head, node('h3', 'ask-title', it.message));
    if (it.detail) {
      const d = node('div', 'ask-detail' + (askOpen ? '' : ' is-short'), askOpen ? it.detail : it.detail.replace(/\n{2,}/g, '\n'));
      const more = node('button', 'ask-unfold', askOpen ? '收起细节' : '展开细节');
      more.type = 'button';
      more.addEventListener('click', () => { askOpen = !askOpen; drawAsks(); });
      card.append(d, more);
    }
    if (!red && state.allowStart) {
      const row = node('div', 'ask-actions');
      const order = [it.cancelId, ...it.buttons.map((_, i) => i).filter(i => i !== it.cancelId)];
      for (const i of order) {
        const b = node('button', 'ask-btn' + (i === order[1] || order.length === 1 ? ' is-main' : i === it.cancelId ? ' is-quiet' : ''), it.buttons[i]);
        b.type = 'button';
        b.disabled = askBusy;
        b.addEventListener('click', async () => {
          if (askBusy) return;
          askBusy = true; drawAsks();
          try { await api('ask-answer', { id: it.id, index: i }, { keep: false }); state.asks = asks.filter(q => q.id !== it.id); }
          catch (error) { toast(error.message); }
          askBusy = false; drawAsks();
        });
        row.append(b);
      }
      card.append(row);
    } else if (!red) card.append(node('div', 'ask-note', '这台手机没有开工权限，请到电脑上点。'));
    dock.replaceChildren(card);
  }

  let toastTimer = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), Math.min(9000, Math.max(2400, text.length * 110)));   // a longer answer stays longer
  }

  // ---- notifications: when something waits for you, the phone says so even with this page closed (the computer sends it) ----
  // Only over the https address (在外面也能用); on an iPhone only once the page is on the home screen (iOS 16.4 and later).

  const pushable = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const appleTab = () => /iPhone|iPad/.test(navigator.userAgent) && window.isSecureContext && !standalone();
  let notifyOn = store.get('notifyOn', false);

  // The Android app shows notifications itself (Web Push does not reach a WebView): it asks the computer every so often what was
  // told since (inbox), with this address's token. Whether they are on is the app's to say (on every address alike).
  const appNotify = () => Boolean(shell && typeof shell.notifyOn === 'function');
  const appNotifying = () => { try { return Boolean(shell.notifying()); } catch { return false; } };
  function drawNotify() {
    const el = $('notify');
    let words = null;
    if (appNotify()) {
      if (!appNotifying()) words = ['有事等你时通知我', '大纲写好、要你验收、做完了，都会提醒你（手机隔一会儿问一次电脑）'];
      el.hidden = !words; el.disabled = false;
      if (words) paint(el, '<span class="bell" aria-hidden="true"></span><span class="body"><div class="text">' + words[0] + '</div><div class="words">' + words[1] + '</div></span>');
      return;
    }
    if (pushable() && Notification.permission !== 'denied' && !(notifyOn && Notification.permission === 'granted')) words = ['有事等你时通知我', '大纲写好、要你验收、做完了，都会提醒你'];
    else if (appleTab() && !pushable()) words = ['想收到通知？', '点 Safari 下方的分享，选「添加到主屏幕」，再从主屏幕打开'];
    el.hidden = !words;
    el.disabled = !pushable();
    if (words) paint(el, '<span class="bell" aria-hidden="true"></span><span class="body"><div class="text">' + words[0] + '</div><div class="words">' + words[1] + '</div></span>');
  }

  async function turnOnNotify() {
    if (appNotify()) {
      try {
        const { seq } = await api('inbox-on', { on: true }, { keep: false });
        shell.notifyOn(location.origin, token, seq);
        toast('通知开好了');
      } catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message || '没能开通知'); }
      return drawNotify();
    }
    if (!pushable()) return;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      if (await Notification.requestPermission() !== 'granted') { drawNotify(); return; }
      const { key } = await api('push-key');
      const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
      const res = await api('push-subscribe', { subscription: sub.toJSON() });
      notifyOn = Boolean(res && res.on);
      store.set('notifyOn', notifyOn);
      if (!notifyOn) toast('没能开通知，请再试一次');
    } catch (error) {
      toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message || '没能开通知');
    }
    drawNotify();
  }

  // the computer may have forgotten this phone's address (it was paired again): give it once more, quietly
  async function keepNotify() {
    if (appNotify()) {   // this address's token goes to the app too (the page may have moved to another address)
      if (appNotifying()) try { const { seq } = await api('inbox-on', { on: true }, { keep: false }); shell.notifyOn(location.origin, token, seq); } catch { /* later */ }
      return drawNotify();
    }
    if (!pushable() || Notification.permission !== 'granted') return;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      const sub = await reg.pushManager.getSubscription();
      const { on } = await api('push-key');
      notifyOn = on;
      if (!on && sub) notifyOn = Boolean((await api('push-subscribe', { subscription: sub.toJSON() })).on);
      store.set('notifyOn', notifyOn);
    } catch { /* later */ }
    drawNotify();
  }

  // a tapped notification opens the request it is about
  function openLink(hash) {
    const m = String(hash || '').match(/#open=([0-9a-f]{16}):([A-Za-z0-9_.:-]{1,200})$/);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    if (open) closeRequest(true);
    if (viewing !== m[1]) { if (viewing) leaveProject(true); enterProject(m[1]); }
    openRequest(m[2]);
    return true;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', event => {
    if (event.data && typeof event.data.open === 'string') openLink(new URL(event.data.open, location.href).hash);
  });

  // ---- live updates --------------------------------------------------------------------------------------------------------
  // A fetch stream of server-sent events (the token goes in a header, which EventSource cannot do). Any event: refresh.

  let pending = null;
  function soon() {
    clearTimeout(pending);
    pending = setTimeout(refresh, 250);
  }

  async function listen() {
    let wait = 2000;
    for (;;) {
      if (!token) return;
      try {
        const res = await fetch('/api/events', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
        if (res.status === 401) return forgetToken();
        if (!res.ok || !res.body) throw new Error();
        setOnline(true);
        wait = 2000;
        soon();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop();
          // 「总管正在做什么」 comes on the same stream but changes only that line; anything else: reload what is shown
          let other = false;
          for (const p of parts) {
            if (!p.startsWith('data:')) continue;
            let m = null;
            try { m = JSON.parse(p.slice(5)); } catch { m = null; }
            if (m && m.kind === 'doing') doingSet(m); else other = true;
          }
          if (other) soon();
        }
      } catch { /* the computer went away */ }
      setOnline(false);
      await new Promise(r => { wakeListen = r; setTimeout(r, wait); });
      wakeListen = null;
      wait = Math.min(wait * 2, 30000);
    }
  }
  // the phone woke up, or its network came back: try again now instead of after the back-off
  let wakeListen = null;
  const again = () => { if (!token || document.hidden) return; wakeListen?.(); refresh(); };
  window.addEventListener('online', again);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) again(); });
  setInterval(() => { if (token && !document.hidden) refresh(); }, 30000);

  function start(link = '') {
    show('start');
    drawProjects();
    if (!openLink(link)) refresh();
    listen();
    keepNotify();
  }

  const code = (location.hash.match(/^#pair=([A-Za-z0-9_-]{10,60})$/) || [])[1];
  const hand = (location.hash.match(/^#hand=([A-Za-z0-9_-]{10,60})$/) || [])[1];
  if (code) pair(code);
  else if (hand) resume(hand);
  else if (token) start(location.hash);
  else show('pair');
})();
