'use strict';
// The phone's page (docs/mobile.md). 2026-12-18 用户：「手机端我们要求尽可能的轻量化，留两个功能就行了。第一个就是白板，第二个就是交流功能」:
//
//   聊天 — one conversation with the 小区总管 about every project. Asked how things stand, it answers with the same numbers as the
//          computer, drawn (renderer/report-blocks.js: a ring per project, a strip per floor, what waits for you, what was spent);
//          told something to change, it hands it to that project's 总管 (which gives it to a floor) and says to whom it went.
//          What waits for your yes comes as cards with the options, what each leads to and the recommended one; what the computer
//          waits on right now (chat-ask.js) sits over the box.
//   白板 — one project as a tree (tree.js: a floor is a bough, a step a leaf on it, a swarm twigs from one point), one project at a time, swiped left and
//          right; the projects waiting for you first. A floor opens into its step tree.
//
// No framework, no build step. The token and the last thing seen stay in this browser (localStorage), so with the computer away
// the page still shows the last progress; an answer given meanwhile waits here and is sent when the computer is back.
(() => {
  const $ = id => document.getElementById(id);
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('sa.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('sa.' + key, JSON.stringify(value)); } catch { /* private mode: fine */ } },
    drop(key) { try { localStorage.removeItem('sa.' + key); } catch { /* ignore */ } },
  };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; };
  const button = (cls, text, onClick) => { const b = el('button', cls, text); b.type = 'button'; if (onClick) b.addEventListener('click', onClick); return b; };

  // times and curves: the page's motion tokens (renderer/motion.js reads them from style.css)
  const SHEET_EASE = Motion.ease('out');
  const MORPH_MS = Motion.ms('base', 1.15);
  const EASE_OUT = Motion.ease('out');
  const EASE_IN = Motion.ease('in');
  const SPRING = Motion.ease('spring');   // lands with a hint of overshoot (a press let go, a sheet springing back)
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => reducedMotion.matches;

  let token = store.get('token', null);
  let member = store.get('role', 'owner') === 'member';
  const intake = el('main', 'member-intake');
  intake.hidden = true;
  document.body.append(intake);
  let online = null;
  let state = store.get('state', null);             // { allowStart, asks, ... }
  let projects = store.get('projects', []);         // [{ id, name, total, done, waiting, working, brief }]
  let district = store.get('district', { items: [], cards: [] });
  let seenAt = store.get('seenAt', null);
  let tab = store.get('tab', 'chat');
  let refreshSeq = 0;

  // ---- talking to the computer -------------------------------------------------------------------------------------------

  class Away extends Error {}
  class Kept extends Error {}   // an answer given while the computer could not be reached: kept here and sent when it is back
  // Reading again is harmless: a read that failed is tried once more a moment later before the page calls the computer away.
  const READS = new Set(['state', 'projects', 'board', 'experiment', 'experiment-image', 'works', 'work-shot', 'work-open', 'outline', 'push-key', 'start-words']);
  // What may wait on this phone while the computer is away: answers to what was asked and the like. Never what spends money or
  // cannot be taken back (开工, 合并): those need the computer there when they are given.
  const KEEPABLE = new Set(['answer', 'review-choice', 'ticket-decide', 'expert-draft', 'field-verdict', 'paper-left', 'research-pivot', 'research-joint',
    'research-stop', 'attention-seen', 'redo-synthesis', 'paper-confirm']);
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
        if (keep && token && KEEPABLE.has(name)) { keepForLater(name, body); throw new Kept('电脑暂时连不上，已经记下，连上后自动发送'); }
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
    if (yes && store.get('outbox', []).length) sendKept();
  }
  function markOnline(yes) {
    if (online === yes) return;
    online = yes;
    const link = $('link');
    link.classList.toggle('on', yes);
    link.classList.toggle('off', !yes);
    link.querySelector('span').textContent = yes ? '已连上电脑' : awayWords();
    if (yes) sendKept(); else drawKept();
    drawIsle();   // the capsule stands where this light is: away, the light comes back
  }
  function awayWords() {
    if (!seenAt) return '电脑不在线';
    const minutes = Math.round((Date.now() - seenAt) / 60000);
    return '电脑不在线 · ' + (minutes < 1 ? '刚才' : minutes < 60 ? minutes + ' 分钟前' : Math.round(minutes / 60) + ' 小时前') + '的进度';
  }

  // ---- the outbox: answers given while the computer was away (KEEPABLE), sent in order once it answers --------------------
  function keepForLater(name, body) {
    const kept = store.get('outbox', []).filter(k => Date.now() - k.at < 24 * 3600 * 1000);
    const same = k => k.name === name && JSON.stringify({ ...k.body, approve: 0, side: 0, go: 0, keep: 0, choice: 0, reason: 0 })
      === JSON.stringify({ ...body, approve: 0, side: 0, go: 0, keep: 0, choice: 0, reason: 0 });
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
          if (error instanceof Away) return;
          refused++;   // things moved on meanwhile (answered on the computer, a newer round)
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
    if (online === false) $('link').querySelector('span').textContent = awayWords() + (n ? ' · ' + n + ' 个操作等电脑上线后发送' : '');
  }
  function forgetToken() {
    token = null;
    intake.hidden = true;
    intake.replaceChildren();
    store.drop('token');
    showPair();
  }

  // ---- pairing, and one QR code for every address -------------------------------------------------------------------------
  // The computer says where it can be reached (state.addresses, the best first: its fixed public address, then Tailscale, then home
  // Wi-Fi). When the best one is not where this page is, the page checks it answers and moves over with a one-time code.
  const shell = window.SuperAgentShell;   // the Android app (android/)
  const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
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
    if (moving || best === here || (standalone() && !shell) || ask.value.trim() || thinking) return;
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
  // From the home screen (an iPhone's 「添加到主屏幕」) the page has storage of its own, so the token Safari got is not here, and the
  // camera cannot open a link into it: the person types the short code shown under the QR code instead (2026-12-23).
  const PAIR_WORDS = '在电脑上的 Super Agent 里打开「设置 → 手机」，再用手机相机扫一下那里的二维码。';
  const HOME_WORDS = '从主屏幕打开时扫码进不来。在电脑上的 Super Agent 里打开「设置 → 手机」，把二维码下面的配对码输进来。';
  function showPair() {
    show('pair');
    $('pair-words').textContent = standalone() ? HOME_WORDS : PAIR_WORDS;
    $('pair').classList.toggle('home', standalone());
    $('pair-code-label').textContent = standalone() ? '配对码' : '扫不了码？输入电脑上二维码下面的配对码';
  }
  $('pair-code').addEventListener('submit', event => {
    event.preventDefault();
    const typed = $('pair-code-input').value.trim();
    if (!typed) { $('pair-code-input').focus(); return; }
    $('pair-code-input').blur();
    pairWith('pair', typed, { typed: true });
  });
  async function pairWith(kind, code, { typed = false } = {}) {
    if (!typed) history.replaceState(null, '', location.pathname);   // the code is used once; keep it out of the address bar
    show('pair');
    $('pair').classList.add('busy');
    $('pair-code-go').disabled = true;
    $('pair-words').textContent = kind === 'resume' ? '正在换到电脑的固定网址…' : '正在连接你的电脑…';
    try {
      const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android 手机' : '手机';
      const result = await api(kind, kind === 'resume' ? { code } : { code, name }, { keep: false });
      member = result.role === 'member';
      if (member) {
        // A shared browser must not show a previous owner's cached board or replay their outbox.
        for (const key of Object.keys(localStorage)) if (key.startsWith('sa.')) localStorage.removeItem(key);
      }
      store.set('role', result.role || 'owner');
      token = result.token;
      store.set('token', token);
      $('pair-code-input').value = '';
      if (kind === 'pair') toast('连上了');
      start();
    } catch (error) {
      $('pair-words').textContent = error.message;
      if (typed) $('pair-code-input').select();
    } finally {
      $('pair').classList.remove('busy');
      $('pair-code-go').disabled = false;
    }
  }

  // ---- the two tabs ----------------------------------------------------------------------------------------------------------
  function show(view) {
    $('pair').hidden = view !== 'pair';
    $('app').hidden = view !== 'app';
  }
  // 聊天 | 白板 | 作品, left to right. One round button beside the box goes between 聊天 and 白板 (from 作品, back to the one you came
  // from), the other opens 作品; the panes slide.
  const PANES = { chat: 'chat-view', board: 'board-view', works: 'works-view' }, ORDER = Object.keys(PANES);
  let last = 'chat';   // the page 作品 was opened from
  function setTab(next, { quiet = false } = {}) {
    const was = tab;
    tab = next;
    if (tab === 'works' && was !== 'works') last = was;
    store.set('tab', tab);
    const app = $('app');
    app.dataset.tab = tab;
    drawIsle();
    const other = tab === 'works' ? last : tab === 'chat' ? 'board' : 'chat';
    for (const name of ['chat', 'board']) $('tab-' + name).inert = name !== other;   // the round button shows the page to go to
    $('tab-works').setAttribute('aria-pressed', String(tab === 'works'));
    ask.placeholder = tab === 'board' && boardProject() ? '跟「' + boardProject().name + '」的总管说' : tab === 'works' ? '想改哪件，直接说' : '问进度，或说想改哪里';
    const into = $(PANES[tab]);
    if (tab === 'works') works.load();
    if (tab === 'chat' && was !== tab) { chatLine.open('phone'); requestAnimationFrame(() => { if (tab === 'chat') drawChat(); }); }
    if (was === tab || quiet || calm()) {
      for (const id of Object.values(PANES)) $(id).hidden = id !== PANES[tab];
      if (tab === 'board') drawBoard();
      return;
    }
    const out = $(PANES[was]);
    into.hidden = false;
    if (tab === 'board') drawBoard();
    const dir = ORDER.indexOf(tab) > ORDER.indexOf(was) ? 1 : -1;
    for (const id of Object.values(PANES)) { for (const a of $(id).getAnimations()) a.cancel(); if ($(id) !== into && $(id) !== out) $(id).hidden = true; }
    // the page that goes is out of the way before the one that comes can be read: the two are never read through each other
    into.animate([{ transform: 'translate3d(' + dir * 12 + '%, 0, 0)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: Motion.ms('slow'), delay: Motion.ms('stagger', 2), easing: EASE_OUT, fill: 'backwards' });
    const leave = out.animate([{ transform: 'none', opacity: 1 }, { transform: 'translate3d(' + -dir * 6 + '%, 0, 0)', opacity: 0 }], { duration: Motion.ms('fast'), easing: EASE_OUT });
    leave.onfinish = () => { if (PANES[tab] !== out.id) out.hidden = true; };
  }
  for (const name of ORDER) $('tab-' + name).addEventListener('click', () => { if (tab !== name) setTab(name); });
  const works = window.PhoneWorks.mount({ api, store, toast: text => toast(text), away: error => error instanceof Away, el, button, calm });

  // ---- refresh -------------------------------------------------------------------------------------------------------------
  async function drawIntake() {
    const active = token;
    try {
      const { tasks } = await api('state');
      if (!active || token !== active || !member) return;
      intake.replaceChildren(el('h2', '', '实测录入'), button('link', '刷新', drawIntake), button('link', '退出', forgetToken));
      if (!tasks.length) intake.append(el('p', '', '当前没有等待录入的实测。'));
      for (const { label, project, request, round, keys } of tasks) {
        const ref = { project, request, round };
        const card = el('section');
        card.append(el('h3', '', label + ' · ' + request + ' · 第 ' + round + ' 轮'),
          el('p', '', '每个指标可填多个数，用逗号或空格分隔。请先上传附件，再提交本轮。'));
        const fields = keys.map(key => {
          const field = el('label', '', key);
          const input = el('textarea');
          field.append(input);
          card.append(field);
          return [key, input];
        });
        const file = el('input');
        file.type = 'file';
        file.accept = 'image/png,image/jpeg,application/pdf';
        const upload = button('link', '上传到隔离区（最多 5 MB）', async () => {
          const item = file.files[0];
          if (!item || item.size > 5 * 1024 * 1024) return toast('请选择 5 MB 以内的 PNG、JPEG 或 PDF');
          upload.disabled = true;
          try {
            const data = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.onerror = () => reject(new Error('读取附件失败'));
              reader.readAsDataURL(item);
            });
            await api('member-upload', { ...ref, data, mediaType: item.type });
            file.value = '';
            toast('已隔离保存');
          } catch (error) { toast(error.message); }
          finally { upload.disabled = false; }
        });
        const save = button('primary', '提交本轮实测', async () => {
          save.disabled = true;
          try {
            await api('manual', { ...ref, values: Object.fromEntries(fields.map(([k, input]) => [k, input.value])) });
            toast('已提交');
            await drawIntake();
          } catch (error) { toast(error.message); }
          finally { save.disabled = false; }
        });
        card.append(file, upload, save);
        intake.append(card);
      }
    } catch (error) { toast(error.message); }
  }

  async function refresh() {
    if (member) return; // preserve partially entered measurements across background refreshes
    const seq = ++refreshSeq;
    try {
      const [s, list] = await Promise.all([api('state'), api('projects', { district: true })]);
      if (seq !== refreshSeq) return;
      state = s;
      projects = list.projects || [];
      district = list.district || { items: [], cards: [] };
      seenAt = Date.now(); isleLoaded = true;
      for (const [k, v] of [['state', state], ['projects', projects], ['district', district], ['seenAt', seenAt]]) store.set(k, v);
      addresses(s.addresses);
    } catch (error) {
      if (!(error instanceof Away)) toast(error.message);
    }
    drawAsks({ told: true });
    drawDecideLine();
    drawIsle();
    drawNotify();
    if (decideOpen) drawDecide();
    drawBoardPager();
    if (tab === 'board' || document.querySelector('#chat .an-b-steps')) loadBoard();
    drawChat();   // the 并行过程卡 grow with the work
    refreshChatBoards();
    if (tab === 'works' && !works.opened) works.load();
    window.AnswerView?.refresh();
  }

  // ---- 聊天: the 小区总管 ----------------------------------------------------------------------------------------------------
  // Ask how any project stands, or say what to change; it answers from every project at once, or hands the words to that project's
  // 总管. The conversation stays on this phone (the last 40 turns); 「+」 starts a new one.
  const ask = $('ask');
  let chat = store.get('assistant', []);
  let thinking = false;
  let launch = null;   // where the words you are sending are on screen, until the next drawing of the chat flies them up (sendFlight)
  // 过程卡 (renderer/run-card.js): only in an answer, when the AI that answers thinks it helps (roles/answers.md). Over: folded once you have
  // said something after it.
  const runPinned = new Map();
  // m: the answer it is drawn in, when an answer reports it (:::steps); one task has one card open, the newest (the same as on the computer)
  function runActions(run, key, p, floor, m = null) {
    const said = Math.max(0, ...chat.filter(x => x.role === 'me').map(x => window.TalkBreak.timeOf(x) || 0)), when = m ? window.TalkBreak.timeOf(m) : 0;
    const pin = runPinned.get(key), act = (what, body) => api(what, { project: p.id, request: run.request, ...body }).then(refresh, error => toast(error.message));
    if (m && window.RunCard.told(run.request, m.id, when)) setTimeout(() => { drawChat(); window.AnswerView.refresh(); });
    const stale = Boolean(m) && window.RunCard.newest(run.request) !== m.id;
    return { isFolded: pin === undefined ? stale || (said > when && window.RunCard.folded(run, said)) : !pin,
      fold: yes => { runPinned.set(key, !yes); drawChat(); window.AnswerView.refresh(); }, stop: () => act('run-stop'), go: () => act('run-go'), drop: lane => act('run-drop', { lane }),
      ask: () => { ask.value = '接着「' + p.name + '」刚才的' + run.title + '，'; grow(); ask.focus(); }, read: () => openBoardAt(p.id, floor),
      near: () => { const v = $('chat-view'); return v.scrollHeight - v.scrollTop - v.clientHeight < 160; }, follow: () => { const v = $('chat-view'); v.scrollTop = v.scrollHeight; } };
  }
  const drawnTurns = new Map();   // turn id -> its node, so a redraw keeps what is already on the page (and its pictures still)
  function saveChat() { chat = chat.slice(-40); store.set('assistant', chat); }
  // 「新消息」线 (renderer/new-line.js): above the first answer that came while you were on another page or away; the chat opens at it
  const chatLine = window.NewLine.make({ scroller: $('chat-view'), showing: () => tab === 'chat' && !$('chat-view').hidden });
  chatLine.open('phone');
  function drawChat() {
    const on = chat.length > 0 || thinking;
    if (on && !$('chat-empty').hidden) Motion.leave($('chat-empty'));   // the first words: the greeting fades where it stood
    $('chat-empty').hidden = on;
    const hour = new Date().getHours();
    $('hello').textContent = hour < 5 ? '夜深了' : hour < 11 ? '早上好' : hour < 13 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
    $('new-chat').hidden = !on;
    const opens = window.TalkBreak.walker();   // a thin wavy line with the time above each new conversation (talk-break.js)
    const nodes = [];
    const keep = new Set(), opened = drawnTurns.size > 0;   // the first drawing is all old talk: none of it was just said
    const newFrom = chatLine.plan(chat.map(m => ({ at: window.TalkBreak.timeOf(m), mine: m.role === 'me' })));
    for (const [i, m] of chat.entries()) {
      const at = opens(m);
      if (i === newFrom) nodes.push(chatLine.node('div', at));
      else if (at) { const t = document.createElement('div'); t.innerHTML = window.TalkBreak.html(at); nodes.push(...t.childNodes); }
      const key = m.id + '|' + (m.choices || []).length + '|' + Boolean(m.founded);
      let n = drawnTurns.get(key);
      if (!n) { n = chatTurn(m, opened); drawnTurns.set(key, n); }
      keep.add(key);
      nodes.push(n);
    }
    for (const k of [...drawnTurns.keys()]) if (!keep.has(k)) drawnTurns.delete(k);
    let doingNode = null;
    if (thinking) { doingNode = doingTurn(); nodes.push(doingNode); }
    const list = $('chat'), view = $('chat-view');
    const before = list.childElementCount, oldTop = view.scrollTop, atEnd = view.scrollHeight - oldTop - view.clientHeight < 160;
    const stood = new Map([...list.children].filter(n => n.dataset.id).map(n => [n.dataset.id, n.getBoundingClientRect().top])), wasLast = list.lastElementChild?.dataset.id;
    window.AnswerView.swap(list, nodes);
    const newLast = list.lastElementChild?.dataset.id !== wasLast;   // an answer in the place of 「正在…」, a card that ended: as many as before, but another one at the end
    const sent = list.querySelector('[data-fresh="me"]');
    if (sent) {   // what you just said: it flies up out of the box into its place (sendFlight)
      delete sent.dataset.fresh;
      chatLine.release();
      if (!calm() && launch) { sendFlight(sent, launch, oldTop, doingNode); launch = null; return; }
      view.scrollTo({ top: view.scrollHeight, behavior: 'instant' });
      return;
    }
    launch = null;
    glide(list, stood);
    if (!on) return;
    if (list.childElementCount === before && !(newLast && atEnd) && !chatLine.pinned()) return chatLine.look();
    requestAnimationFrame(() => {
      // an answer drawn as pictures is read from its top (the question just above it); anything else from the bottom
      const last = list.lastElementChild;
      const top = last && last.querySelector('.rb') && !thinking ? Math.max(0, last.offsetTop - parseFloat(getComputedStyle(view).paddingTop)) : view.scrollHeight;
      view.scrollTo({ top: chatLine.pinned() ? chatLine.rest() : top, behavior: calm() ? 'instant' : 'smooth' });
      chatLine.look();
    });
  }
  // what changed its place slides there (a 并行过程卡 that is over goes down to where it ended, the talk below it moves up)
  function glide(list, stood) {
    if (calm() || document.hidden) return;
    const moved = [...list.children].filter(n => stood.has(n.dataset.id)).map(n => [n, stood.get(n.dataset.id) - n.getBoundingClientRect().top]);
    for (const [n, dy] of moved) if (Math.abs(dy) > 1) n.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: Motion.ms('slow'), easing: EASE_OUT });
  }
  // 发出去的那一下（2026-12-19 用户：「消息发出时的动效一定要做好」）。像 iMessage：你打的字不是消失再在上面出现，而是同一句话从输入框里
  // 升起来，一路长出暖棕色的气泡，落到对话的最底下，带一点弹性停住；前面的对话同时被它顶上去（同一条弹簧，一起动）；总管的灰卡片
  // 晚一拍从下面浮出来，说明它接住了。只动 transform、opacity 和颜色（愚公动效规则：只动 transform 与 opacity，入场减速、可被打断）。
  // from: where the words were on screen (the box's text, or the suggestion you tapped)
  function sendFlight(turn, from, oldTop, doingNode) {
    const view = $('chat-view'), b = turn.querySelector('.me');
    view.scrollTop = view.scrollHeight;
    const shift = view.scrollTop - oldTop;
    const ms = Motion.ms('slow', 1.5);
    if (shift > 0) for (const n of $('chat').children) {   // the conversation is pushed up by the new line, on the same spring
      if (n === turn || n === doingNode) continue;
      n.animate([{ transform: 'translateY(' + shift + 'px)' }, { transform: 'none' }], { duration: ms, easing: SPRING });
    }
    const to = b.getBoundingClientRect(), cs = getComputedStyle(b);
    const pad = parseFloat(cs.paddingLeft) || 18;
    const dx = Math.round(from.x - pad - to.left), dy = Math.round(from.y + from.h / 2 - (to.top + to.height / 2));
    b.style.position = 'relative'; b.style.zIndex = '6';   // over the box while it leaves it
    const flight = b.animate([
      { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(.98)', backgroundColor: 'transparent', color: from.color, boxShadow: '0 0 0 0 transparent' },
      { backgroundColor: cs.backgroundColor, color: cs.color, offset: .32 },
      { transform: 'none', backgroundColor: cs.backgroundColor, color: cs.color },
    ], { duration: ms, easing: SPRING });
    flight.finished.then(() => { b.style.position = b.style.zIndex = ''; }, () => { b.style.position = b.style.zIndex = ''; });
    if (doingNode) doingNode.animate([{ opacity: 0, transform: 'translateY(16px) scale(.96)' }, { opacity: 1, transform: 'none' }],
      { duration: Motion.ms('slow', 1.2), delay: Math.round(ms * .45), easing: SPRING, fill: 'backwards' });
    // the send button: pressed in, the arrow shoots up and comes back as the button goes quiet
    const arrow = $('send').querySelector('svg');
    arrow.animate([{ transform: 'none', opacity: 1 }, { transform: 'translateY(-14px)', opacity: 0, offset: .4 }, { transform: 'translateY(10px)', opacity: 0, offset: .41 }, { transform: 'none', opacity: 1 }],
      { duration: Motion.ms('slow', 1.3), easing: EASE_OUT });
  }
  function launchFrom(node, padLeft) {
    const r = node.getBoundingClientRect(), cs = getComputedStyle(node);
    launch = { x: r.left + (padLeft ?? (parseFloat(cs.paddingLeft) || 0)), y: r.top, h: r.height, color: cs.color };
  }
  function chatTurn(m, fresh) {
    const grown = Boolean(window.AnswerView.get('chat:drafting')?.source);   // it was written on the page: it is already there
    const turn = el('div', 'turn');
    turn.dataset.id = m.id;
    if (m.role === 'me') { turn.append(el('div', 'me', m.text)); if (m.files?.length) turn.append(el('div', 'me-files', '附件：' + m.files.join('、'))); if (fresh) turn.dataset.fresh = 'me'; return turn; }
    if (m.forwarded) turn.append(handedLine(m.forwarded));   // 已发送给谁：在你那句话和回答之间
    const ai = el('div', 'ai');
    if (m.from) ai.append(el('div', 'from', '「' + m.from + '」的总管'));
    else if (m.by) ai.append(el('div', 'from', '小区总管 · ' + m.by));
    const worked = window.WorkSteps.fold(m.work);   // 用了几步、多久，点开回看
    if (worked) ai.append(worked);
    for (const a of m.across || []) ai.append(askedLine(a));   // 那个项目替你去问了谁（ask-across.js）
    // 有图的时候先看图（2026-12-17 用户：「不要文字，我要图」）：只留第一句，其余收在「文字版」里，点开才有
    const lines = String(m.text || '').split(/\n+/).filter(Boolean), pictured = Array.isArray(m.blocks) && m.blocks.length > 0 && lines.length > 1;
    if (pictured) ai.append(el('p', null, lines[0])); else ai.append(answerIn(m, fresh));
    if (pictured) {
      const more = button('textver', '文字版', () => {
        const rest = el('div', 'textver-body');
        for (const line of lines.slice(1)) rest.append(el('p', null, line));
        more.replaceWith(rest);
        if (!calm()) rest.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: MORPH_MS, easing: EASE_OUT });
      });
      ai.append(more);
    }
    if (m.seed) ai.append(seedCard(m));
    turn.append(ai);
    if (Array.isArray(m.blocks) && m.blocks.length) {
      const pics = window.ReportBlocks.render(m.blocks, { onOpen: openFromReport, rows: true });
      if (pics) turn.append(fresh ? pics : window.ReportBlocks.still(pics));
    }
    const links = (m.links || []).filter(l => l.project);
    if (links.length && !(m.blocks || []).length) {
      const row = el('div', 'golinks');
      for (const l of links.slice(0, 6)) {
        const b = button('golink', '', () => openFromReport({ project: l.project, floor: l.floor || null, request: l.request || null }));
        b.append(el('span', 'gn', l.floorName ? l.name + ' · ' + l.floorName : l.name), el('span', 'gw', l.text ? l.text + ' · ' + l.words : l.words));
        row.append(b);
      }
      turn.append(row);
    }
    if ((m.choices || []).length) {   // 认不准是哪个项目：几个选项，点一个就交给那个项目的总管
      const picks = el('div', 'picks');
      for (const c of m.choices) picks.append(button('pick', c.name, () => { m.choices = []; saveChat(); askAssistant(c.ask || m.asked, c.project, false, m.files || null); }));
      turn.append(picks);
    }
    if (fresh && !calm() && !grown) bubbleIn(turn);
    return turn;
  }
  function messageProjectId(m) {
    return m?.forwarded?.project || (m?.from && projects.find(p => p.name === m.from)?.id) || null;
  }
  function mobileFloorSteps(ref, m) {
    const hasRef = Boolean(ref && (ref.floor || ref.request));
    const projectId = messageProjectId(m);
    const targetFloor = ref?.floor || (!hasRef ? m?.forwarded?.floor || null : null);
    const targetReq = ref?.request || null;
    if (!targetFloor && !targetReq) return null;
    // the task's own card came with the list of projects: nothing more to ask the computer for
    if (targetReq) for (const p of projects) {
      if (projectId && p.id !== projectId) continue;
      for (const f of p.brief?.floors || []) { const run = (f.rooms || []).find(r => r.id === targetReq)?.run; if (run) return { request: targetReq, steps: [{ name: run.title }], run, project: p, floor: f.id }; }
    }
    let pools = [];
    if (projectId) {
      if (boardData[projectId]?.floors) pools = [boardData[projectId].floors];
    } else if (targetReq) {
      pools = Object.values(boardData || {}).map(d => d?.floors).filter(Boolean);
    } else {
      const cur = boardProject();
      if (cur && boardData[cur.id]?.floors) pools = [boardData[cur.id].floors];
    }
    for (const floors of pools) {
      let fl = null;
      if (targetFloor) fl = floors.find(x => x && x.id === targetFloor) || null;
      if (!fl && targetReq) fl = floors.find(x => x?.steps?.request === targetReq) || null;
      if (!fl || !fl.steps || !Array.isArray(fl.steps.steps) || !fl.steps.steps.length) continue;
      if (targetReq && fl.steps.request && fl.steps.request !== targetReq) continue;
      const project = projects.find(p => boardData[p.id]?.floors === floors) || null;
      return { ...fl.steps, run: (project && (fl.rooms || []).find(r => r.id === fl.steps.request)?.run) || null, project, floor: fl.id };
    }
    return null;
  }
  async function loadBoardFor(pid) {
    if (!pid) return;
    try {
      const data = await api('board', { project: pid });
      const sig = JSON.stringify(data), was = JSON.stringify(boardData[pid] || null);
      boardData = { ...boardData, [pid]: data };
      store.set('boardData', Object.fromEntries(Object.entries(boardData).slice(-8)));
      if (sig !== was) {
        if (tab === 'board' && boardProject()?.id === pid) drawBoard();
        window.AnswerView?.refresh();
      }
    } catch { /* non-blocking background refresh for chat cards */ }
  }
  function refreshChatBoards() {
    if (!document.querySelector('#chat .an-b-steps')) return;
    const cur = boardProject()?.id || null;
    const ids = new Set();
    for (const m of chat) {
      if (!m || m.role === 'me') continue;
      if (!/:::\s*steps\b/.test(String(m.body || m.text || ''))) continue;
      const pid = messageProjectId(m);
      if (pid && pid !== cur) ids.add(pid);
    }
    for (const pid of [...ids].slice(-3)) loadBoardFor(pid);
  }
  // 边写边长的回答（answer-view.js，和电脑同一份）：写的时候长在灰卡片里，写完就地变成这条回答；旧的回答一次画好
  function answerIn(m, fresh) {
    const V = window.AnswerView, key = 'chat:' + m.id, source = m.body || m.text;
    let here = null;   // where the steps just read stand
    const ctx = {
      ...V.talk(m, { grew: followChat, said: () => chat.slice(chat.indexOf(m) + 1).filter(x => x.role === 'me').map(x => x.text),
        say: text => { if (thinking) { m.own = null; toast('还在回答上一句，稍等一下'); if (!ask.value.trim()) { ask.value = text; grow(); } return; } askAssistant(text, m.from && m.forwarded ? m.forwarded.project : null, true); },
        draft: text => { ask.value = text; grow(); ask.focus(); } }),
      floorSteps: ref => (here = mobileFloorSteps(ref, m)),
      runCard: (run, key) => runActions(run, key, here.project, here.floor, m),
    };
    if (fresh && V.get('chat:drafting') && m === chat.at(-1)) V.rename('chat:drafting', key);
    if (fresh && !V.get(key)) V.open(key, ctx).write(source, true); else V.show(key, source, ctx);
    return V.slot(key);
  }
  function followChat() { const v = $('chat-view'); if (v.scrollHeight - v.scrollTop - v.clientHeight < 160) v.scrollTop = chatLine.rest(); }
  // 已发送给 记账小工具 · 1 楼 · 开发层 ›（2026-12-19 用户照截图要的）：纸飞机、项目名加粗，点一下去那个项目的白板（那一层）
  const PLANE = 'M21 3 10.2 13.8M21 3l-6.6 18-4.2-7.2L3 9.6z', CHEV = 'm9 6 6 6-6 6';
  function icon(d, cls) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d); svg.append(path);
    return svg;
  }
  function handedLine(f) {
    const b = button('handed', '', () => openBoardAt(f.project, f.floor || null));
    b.append(icon(PLANE), el('span', null, '已发送给'), el('b', null, f.name + (f.floorName ? ' · ' + f.floorName : '')), icon(CHEV, 'chev'));
    return b;
  }
  function askedLine(a) {
    const b = button('handed', '', () => openBoardAt(a.project, null));
    b.append(icon(PLANE), el('span', null, '已问'), el('b', null, a.name + (a.floor ? ' · ' + a.floor : '')), icon(CHEV, 'chev'));
    return b;
  }
  // a new line: yours grows out of the box you typed it in (from its bottom right corner, like iMessage), the answer rises in
  // the answer: it takes the place of the grey 「正在…」 card and settles in from just below it
  function bubbleIn(turn) {
    requestAnimationFrame(() => {
      for (const n of turn.children) n.style.transformOrigin = '0 0';
      turn.animate([{ opacity: 0, transform: 'translateY(12px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: Motion.ms('slow', 1.2), easing: SPRING });
    });
  }
  // the seed of a new project (the computer's first page has the same card): what it is, and the one decision
  function seedCard(m) {
    const box = el('div', 'seed');
    const head = el('div', 'sh');
    head.append(el('b', null, m.seed.name), el('span', null, m.founded ? '已建成项目' : '灵感'));
    box.append(head);
    if (m.seed.core) box.append(el('p', null, m.seed.core));
    if (!m.founded) box.append(button('found', m.card?.action || '建成项目', async e => {
      const b = e.currentTarget;
      if (b.disabled) return;
      b.disabled = true;
      try {
        const res = m.card ? await api('ideas', { action: 'confirm', ref: { id: m.card.id, version: m.card.version }, repo: null }) : await api('assistant-found', { seed: m.seed, repo: null });
        for (const x of chat) if (x === m || (m.card && x.card?.id === m.card.id)) {
          x.founded = true;
          x.text = AnswerParts.settled(x.text);
          if (x.body) x.body = AnswerParts.settled(x.body);
        }
        chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), text: '建好了：「' + res.name + '」。原话和资料已交给项目总管，由它整理具体项目卡。', at: Date.now() });
        saveChat(); drawChat(); refresh();
      } catch (error) { b.disabled = false; toast(error.message); }
    }));
    return box;
  }

  // 「总管正在做什么」 while it works out its answer (the computer's doing.js sends what it is doing now, and its words as they come)
  let doingNow = null, doingClock = null;
  const doingTime = () => { const s = doingNow ? Math.floor((Date.now() - doingNow.start) / 1000) : 0; return s < 4 ? '' : s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : ''); };
  function doingTurn() {
    const d = doingNow || { words: '正在理解你的意思', who: '' };
    const turn = el('div', 'turn');
    turn.dataset.id = 'thinking';
    const box = el('div', 'doing' + (d.draft ? ' drafting' : ''));
    box.append(el('div', 'from doing-from', '小区总管' + (d.who ? ' · ' + d.who : '')));
    const draft = el('div', 'doing-draft');
    draft.hidden = !d.draft;
    draft.append(window.AnswerView.slot('chat:drafting'));
    const row = el('div', 'doing-row');
    row.setAttribute('role', 'status');
    const words = el('span', 'doing-words');
    words.append(el('span', 'doing-now', d.words));
    row.append(el('span', 'doing-dot'), words, el('span', 'doing-time', doingTime()));
    const trail = window.WorkSteps.trail(doingNow ? doingNow.rec.steps() : []);
    trail.classList.add('live');
    box.append(draft, trail, row);
    turn.append(box);
    return turn;
  }
  function doingStart() {
    $('app').classList.add('working');
    doingNow = { words: '正在理解你的意思', who: '', start: Date.now() };
    doingNow.rec = window.WorkSteps.record(doingNow.start);   // 每一步做完打勾留着（work-steps.js，2026-12-18 用户选「改成步骤清单」）
    doingNow.rec.add(doingNow.words, doingNow.start);
    window.AnswerView.drop('chat:drafting');
    clearInterval(doingClock);
    doingClock = setInterval(() => { for (const t of document.querySelectorAll('.doing-time')) t.textContent = doingTime(); }, 1000);
  }
  function doingEnd() { $('app').classList.remove('working'); doingNow = null; clearInterval(doingClock); doingClock = null; }
  function doingSet(m) {
    if (!doingNow) return;
    if (typeof m.draft === 'string' && m.draft && m.draft !== doingNow.draft) {
      const first = !doingNow.draft;
      doingNow.draft = m.draft;
      window.AnswerView.open('chat:drafting', { grew: followChat }).write(m.draft);
      if (first) drawChat();
    }
    const words = typeof m.words === 'string' && m.words.trim() ? m.words.trim().slice(0, 40) : doingNow.words;
    if (typeof m.who === 'string' && m.who && m.who !== doingNow.who) {
      doingNow.who = m.who.slice(0, 20);
      for (const f of document.querySelectorAll('.doing-from')) f.textContent = '小区总管 · ' + doingNow.who;
    }
    if (words === doingNow.words) return;
    if (doingNow.rec.add(words)) for (const t of document.querySelectorAll('.ws-trail.live')) window.WorkSteps.grow(t, doingNow.words);
    doingNow.words = words;
    for (const box of document.querySelectorAll('.doing-words')) {
      const fresh = el('span', 'doing-now', words);
      if (calm()) { box.replaceChildren(fresh); continue; }
      for (const o of box.children) o.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }],
        { duration: Motion.ms('fast'), easing: EASE_IN, fill: 'forwards' }).finished.then(() => o.remove(), () => o.remove());
      box.append(fresh);
      fresh.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: Motion.ms('base'), delay: 60, easing: EASE_OUT, fill: 'backwards' });
    }
  }

  // project: the board's project when said from the 白板 (or the one picked after 「放进哪个项目？」): straight to its 总管
  // files: what was picked with it (chat-attachments.js), or the computer's handle of files it already has
  async function askAssistant(text, project = null, said = false, files = null) {
    if (thinking || !text) return;
    const picked = Array.isArray(files) && files.length ? files : null;
    if (!project || said || tab === 'board') chat.push({ role: 'me', id: 'm' + Date.now().toString(36), text, at: Date.now(), ...(picked ? { files: picked.map(f => f.name) } : {}) });
    if (!$('notify').hidden) { store.set('notifyAsked', true); drawNotify(); }   // seen once: from now on it is the bell in the bar
    thinking = true;
    doingStart();
    saveChat();
    drawChat();
    try {
      const history = chat.slice(0, -1).slice(-30).map(m => ({ role: m.role, text: m.text, idea: Boolean(m.idea) }));
      const card = chat.at(-2)?.card;
      const res = await api('assistant', { ...(project ? { text, project } : { text, history, ref: card && { id: card.id, version: card.version } }),
        ...(files ? { files: picked ? picked.map(f => (f.video ? { name: f.name, video: f.video } : { name: f.name, dataUrl: f.dataUrl })) : files } : {}) });
      chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), at: Date.now(), text: res.reply, body: res.body || null, guessed: res.guessed || [], ways: res.ways || null, from: res.from || null, by: res.by || null, idea: Boolean(res.idea),
        card: res.card || null, files: res.files || null, seed: res.seed || null, links: res.links || [], choices: res.choices || [], blocks: res.blocks || [], forwarded: res.forwarded || null, across: res.across || null, asked: text,
        work: doingNow ? doingNow.rec.list() : null });
      if (res.forwarded || res.made) refresh();
    } catch (error) {
      chat.push({ role: 'ai', id: 'a' + Date.now().toString(36), at: Date.now(), text: error instanceof Away ? '电脑不在线，等它上线再问我。' : error.message });
      if (picked) {   // not sent: the files and the words go back in the box for another try
        askFiles.restore(picked);
        if (!ask.value.trim() && text !== FILES_ONLY) { ask.value = text; grow(); }
      }
    }
    thinking = false;
    doingEnd();
    saveChat();
    drawChat();
    if (document.querySelector('#chat .an-b-steps')) refreshChatBoards();
  }
  // a tap on the report: a project or a floor opens its 白板 (the floor's step tree); a thing that waits for you opens its card
  function openFromReport({ project, floor = null, request = null }) {
    const card = (district.cards || []).find(c => c.project === project && ((request && c.request === request) || (!request && floor && cardFloor(c) === floor)));
    if (card) return openDecide(card.id);
    openBoardAt(project, floor);
  }
  const cardFloor = c => (district.items || []).find(i => i.id === c.id)?.floor || null;

  $('new-chat').addEventListener('click', () => {
    chat = []; drawnTurns.clear(); saveChat(); drawChat();
    if (tab !== 'chat') setTab('chat');
  });
  $('chat-empty').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) { if (!thinking) launchFrom(b); askAssistant(b.dataset.say); } });

  // the box: 聊天 asks the 小区总管; on the 白板 the words go to the project on show
  function sendBox() {
    const files = askFiles.items(), text = ask.value.trim() || (files.length ? FILES_ONLY : '');
    if (!text || thinking || askFiles.reading()) return;
    launchFrom(ask, 0);
    ask.value = '';
    askFiles.clear();
    grow();
    const p = tab === 'board' ? boardProject() : null;
    if (tab !== 'chat') setTab('chat');
    askAssistant(text, p ? p.id : null, false, files.length ? files : null);
  }
  const FILES_ONLY = '请看看这些附件，里面是什么内容？';   // what is asked when only files are sent
  var askFiles = null;   // var: grow may run before the line below
  function showPicture(src, name) {
    const box = el('div', 'shot'), img = document.createElement('img');
    img.src = src; img.alt = name;
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', name); box.tabIndex = -1;
    const close = () => { if (calm()) return box.remove(); box.animate([{ opacity: 1 }, { opacity: 0 }], { duration: Motion.ms('fast'), easing: EASE_IN }).finished.then(() => box.remove(), () => box.remove()); };
    box.addEventListener('click', close);
    box.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    box.append(img); document.body.append(box); box.focus();
    if (!calm()) { box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: Motion.ms('base') }); img.animate([{ scale: .92 }, { scale: 1 }], { duration: Motion.ms('slow'), easing: SPRING }); }
  }
  askFiles = window.ChatAttachments.bind({ form: $('composer'), strip: $('ask-files'), input: ask, picker: $('ask-picker'), add: $('ask-add'),
    changed: () => grow(), error: toast, preview: showPicture });
  function grow() {
    ask.style.height = 'auto';
    ask.style.height = Math.min(ask.scrollHeight, 140) + 'px';
    const files = askFiles?.items().length > 0, reading = Boolean(askFiles?.reading());
    $('send').disabled = (!ask.value.trim() && !files) || reading || thinking;
    $('app').classList.toggle('writing', Boolean(ask.value) || files || reading);   // the round button beside the box makes room while there are words in it
  }
  ask.addEventListener('input', grow);
  ask.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) { e.preventDefault(); sendBox(); } });
  $('composer').addEventListener('submit', e => { e.preventDefault(); sendBox(); });

  // ---- 等你拿主意: the cards (pending-cards.js homeCards: options, what each leads to, the recommended one and why) ----------
  // 等你拿主意：顶栏一枚带数字的印章（2026-12-18 用户选「收进顶栏的小图标」）；数字变多时轻轻跳一下
  let sealCount = 0;
  function drawDecideLine() {
    const n = (district.cards || []).length;
    const seal = $('decide-seal');
    seal.hidden = !n;
    seal.setAttribute('aria-label', n ? '有 ' + n + ' 件事等你拿主意' : '');
    if (n) seal.querySelector('.seal-n').textContent = String(n);
    if (n > sealCount && !calm()) {   // a new one: the round button arrives (or its count jumps), the badge pops after it
      if (!sealCount) seal.animate([{ scale: .5, opacity: 0 }, { scale: 1, opacity: 1 }], { duration: Motion.ms('slow'), easing: SPRING });
      seal.querySelector('.seal-n').animate([{ scale: .3 }, { scale: 1.25, offset: .55 }, { scale: 1 }], { duration: Motion.ms('slow'), delay: sealCount ? 0 : 120, easing: EASE_OUT, fill: 'backwards' });
    }
    sealCount = n;
  }
  $('decide-seal').addEventListener('click', () => openDecide(null));
  $('link').addEventListener('click', () => toast($('link').querySelector('span').textContent));   // the orb: its colour says it, a tap says it in words
  let decideOpen = false, decideFocus = null;
  const answering = new Map();   // card id -> { choice, reason } while a reason is being written
  function openDecide(id) {
    decideFocus = id;
    decideOpen = true;
    drawDecide();
    sheetIn($('decide'));
    if (id) requestAnimationFrame(() => $('decide-body').querySelector('[data-card="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: 'start', behavior: calm() ? 'instant' : 'smooth' }));
  }
  function closeDecide(speed = 0) { decideOpen = false; answering.clear(); sheetOut($('decide'), speed); }
  function drawDecide() {
    const cards = district.cards || [];
    const body = $('decide-body');
    const draw = () => body.replaceChildren(...(cards.length ? cards.map(decisionCard) : [el('p', 'decide-none', '都处理完了，没有等你的事。')]));
    // one of them is settled while the sheet is up: the rest move up into its place, and the sheet's edge comes down with them
    const sheet = $('decide');
    if (sheet.hidden) { draw(); return; }
    const settle = () => Motion.list(body, '.dcard', draw, { keyOf: n => n.dataset.card });
    if (sheet.scrollTop > 0) settle(); else Motion.size(sheet, settle);
  }
  // 出错图上的那一个按钮：电脑照它自己的办法重试
  async function mend(t, project) {
    const done = await api('trouble-fix', { project, request: t.request, ...(Number.isInteger(t.module) ? { module: t.module } : {}) });
    setTimeout(refresh, 1200);
    return done?.later ? 'later' : 'done';
  }
  if (window.BoardDetail) { window.BoardDetail.phone = true; window.BoardDetail.onMend = t => { const at = boardProject(); return at && state.allowStart ? mend(t, at.id) : Promise.reject(new Error('请在电脑上重试')); }; }
  function decisionCard(c) {
    const card = el('article', 'dcard' + (c.id === decideFocus ? ' is-focus' : ''));
    card.dataset.card = c.id;
    card.append(el('div', 'dcard-where', [c.projectName, c.where].filter(Boolean).join(' · ')), el('h3', 'dcard-q', c.question));
    if (c.detail) {
      const more = button('dcard-more', '看完整内容', () => { more.replaceWith(el('div', 'dcard-detail', c.detail)); });
      card.append(more);
    }
    if (c.trouble) {   // 出错：断在哪的图，一个按钮；要登录、安装的回电脑上做
      const t = c.trouble;
      card.querySelector('.dcard-q').remove();
      card.append(TroubleFigure.card({ t, small: true, onGo: t.remote && state.allowStart ? () => mend(t, c.project) : null }));
      if (!t.remote || !state.allowStart) card.append(el('p', 'dcard-why', '在电脑上点「' + t.go + '」，弄好会自动接着做'));
      return card;
    }
    const opts = el('div', 'dcard-opts');
    c.options.forEach((o, i) => {
      const b = button('dopt' + (i === c.recommended ? ' is-rec' : ''), '', () => chooseOption(c, i, card));
      b.append(el('span', 'dopt-l', o.label), el('span', 'dopt-c', o.consequence));
      if (i === c.recommended) b.append(el('span', 'dopt-rec', '推荐'));
      opts.append(b);
    });
    card.append(opts);
    if (c.why) card.append(el('p', 'dcard-why', (c.recommended === null ? '' : '为什么推荐：') + c.why));
    const asking = answering.get(c.id);
    if (asking) {   // 没照推荐：说一句为什么（电脑那边要这一句才收）
      const area = el('textarea', 'dcard-reason');
      area.rows = 2; area.maxLength = 1000; area.placeholder = '说一句为什么不照推荐（哪里不对）';
      area.value = asking.reason || '';
      area.addEventListener('input', () => { asking.reason = area.value; });
      const go = button('primary', '确定', () => { if (area.value.trim()) answerCard(c, asking.choice, area.value.trim(), card); else area.focus(); });
      const row = el('div', 'dcard-reason-row');
      row.append(area, go);
      card.append(row);
      requestAnimationFrame(() => area.focus());
    }
    return card;
  }
  async function chooseOption(c, i, card) {
    const a = c.options[i]?.act;
    if (!a) return;
    if (a.do === 'answer' && a.why) { answering.set(c.id, { choice: i, reason: '' }); return drawDecide(); }
    if (a.do === 'answer') return answerCard(c, i, null, card);
    if (a.do === 'board') {
      const live = (district.items || []).find(x => x.id === c.id);
      if (!live) { toast('这件事已经变了'); return refresh(); }
      return settle(card, () => decideOnBoard(live, a.value));
    }
    if (a.do === 'choose') return settle(card, () => chooseRound(c, i));
    if (['apply', 'rent', 'pay', 'limit'].includes(a.do)) {   // done on the computer; 放进项目 then asks once more, on a card here
      return settle(card, () => api('card-act', { project: c.project, request: c.request, act: a }, { keep: false }), r => (r.how === 'asked' ? '电脑列好了要改的文件，再点一次就放' : r.words));
    }
    // 'open': what the computer's page would open
    if (c.kind === 'outline' && c.request) return startFlow(c);
    if (c.kind === 'merge' && c.request) return mergeFlow(c);
    closeDecide();
    toast('这件要在电脑上看，或者直接跟我说你的决定');
    openBoardAt(c.project, cardFloor(c));
  }
  // 研究等你选下一轮: the card's options are this round's conclusion in the same order. The choice is bound to the round as it is now,
  // and only given when that still has the way that was tapped.
  async function chooseRound(c, i) {
    const at = { project: c.project, request: c.request };
    const room = await api('research', at, { keep: false });
    const way = room.kind === 'choose' ? room.options[i] : null, label = c.options[i].label;
    if (!way || !(way.title.trim() === label || (label.endsWith('…') && way.title.trim().startsWith(label.slice(0, -1))))) {
      await refresh();
      throw new Error('这一轮已经变了，请看最新的卡片');
    }
    await api('research-choice', { ...at, version: room.version, option: i }, { keep: false });
  }
  async function answerCard(c, i, reason, card) {
    const a = c.options[i].act;
    await settle(card, () => api('answer', { project: c.project, request: c.request, card: a.card, choice: a.choice, ...(reason ? { reason } : {}) }));
    answering.delete(c.id);
  }
  // the card folds away with a tick once the computer has it (Face ID 式的确认：勾画出来再收起)
  async function settle(card, fn, said = () => '') {
    card.classList.add('is-busy');
    try {
      const words = said(await fn());
      card.classList.remove('is-busy');
      card.classList.add('is-done');
      card.append(el('div', 'dcard-tick'));
      if (!calm()) await card.animate([{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'scale(.98)', offset: .6 }, { opacity: 0, transform: 'scale(.96) translateY(-8px)' }],
        { duration: Motion.ms('slow'), easing: EASE_OUT, delay: Motion.ms('base'), fill: 'forwards' }).finished.catch(() => {});
      toast(words || '记下了，按你选的做');
    } catch (error) {
      card.classList.remove('is-busy');
      toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
      if (!(error instanceof Kept)) return;
    }
    await refresh();
    if (!(district.cards || []).length) closeDecide();
  }
  // the same answers as the computer's board (公告栏上直接拍板)
  async function decideOnBoard(it, value) {
    if (it.kind === 'pivot') return api('research-pivot', { project: it.project, request: it.request, pivot: it.pivot, approve: value });
    if (it.kind === 'paper-proof') return api('paper-confirm', { project: it.project, request: it.request, identity: it.identity });
    if (it.kind === 'expert-draft') return api('expert-draft', { draft: it.draft, keep: Boolean(value) });
    if (it.kind === 'patrol' && value === 'stop') return api('research-stop', { project: it.project, request: it.request });
    if (it.kind === 'ticket') return api('ticket-decide', { project: it.project, floor: it.floor, ticket: it.ticket, ...value });
    if (it.kind === 'field-verdict') return api('field-verdict', { project: it.project, request: it.request, ...(it.requests ? { requests: it.requests } : {}), go: value });
    if (it.kind === 'paper-left') return api('paper-left', { project: it.project, request: it.request, go: value });
    if (it.kind === 'joint-plan') return api('research-joint', { project: it.project, floor: it.floor, joint: it.joint, approve: value });
    if (it.kind === 'synthesis') return api('redo-synthesis', { project: it.project, floor: it.floor });
    if (it.kind === 'reopen') throw new Error('重开这一层请在电脑上确认');
    return api('review-choice', { project: it.project, request: it.request, item: it.item, side: value });
  }
  // 开工, as on the computer: the same explanation and the same choice of how far the approval reaches
  async function startFlow(c) {
    let words, outline;
    try {
      [words, outline] = await Promise.all([api('start-words', { project: c.project, request: c.request }), api('outline', { project: c.project, request: c.request })]);
    } catch (error) { return toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message); }
    let scope = null;
    if (words.covered) {
      const answer = await confirmSheet({ title: words.title, words: words.detail + '\n\n在你之前批准的范围里，确认后直接开工。', yes: '确认，按这一版开工', no: '再看看' });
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
    try { await api('approve', { project: c.project, request: c.request, version: outline?.version, scope }, { keep: false }); toast('开工了'); }
    catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message); }
    refresh();
  }
  async function mergeFlow(c) {
    try {
      const target = { project: c.project, request: c.request };
      const pr = (await api('work', target, { keep: false }))?.github?.pr;
      if (!pr?.targetDigest || pr.state !== 'open') throw new Error('无法核对合并请求的版本，请刷新后重新查看');
      const answer = await confirmSheet({ title: (pr.degradedReview ? '【同厂商降级盲审】' : '') + '合并这次改动？', words: c.question + '\n合并请求 #' + pr.number + '（版本 ' + pr.head.slice(0, 12) +
        '）\n\n合并会改动 GitHub 上的主线，合并后电脑上同步。', yes: '合并', no: '先不' });
      if (!answer.ok) return;
      const r = await api('merge', { ...target, number: pr.number, targetDigest: pr.targetDigest }, { keep: false });
      toast(r.merged ? '合并好了' : r.words || '没能合并');
    } catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message); }
    refresh();
  }

  // ---- 白板: one project's tree at a time, left and right for the others ----------------------------------------------------
  // The order: waiting for you, then working, then the rest (archived and unreachable folders left out).
  let boardAt = store.get('boardAt', null);   // the project on show (its id)
  let boardData = store.get('boardData', {});   // project id -> what 'board' gave last (shown at once, then refreshed)
  let board = null;
  const boardList = () => projects.filter(p => !p.archived && !p.brief?.folderMissing)
    .map((p, i) => [p, i]).sort((a, b) => ((b[0].waiting > 0) - (a[0].waiting > 0)) || ((b[0].working > 0) - (a[0].working > 0)) || a[1] - b[1]).map(([p]) => p);
  const boardProject = () => { const list = boardList(); return list.find(p => p.id === boardAt) || list[0] || null; };
  function drawBoardPager() {
    const list = boardList(), p = boardProject();
    $('board-name').textContent = p ? p.name : '还没有项目';
    const dots = $('board-dots');
    dots.replaceChildren(...list.map(x => {
      const d = button('pdot' + (x === p ? ' is-on' : '') + (x.waiting ? ' is-wait' : x.working ? ' is-doing' : ''), '', () => goBoard(x.id));
      d.setAttribute('role', 'tab');
      d.setAttribute('aria-label', x.name);
      d.setAttribute('aria-selected', String(x === p));
      return d;
    }));
    $('board-prev').disabled = !p || list.indexOf(p) <= 0;
    $('board-next').disabled = !p || list.indexOf(p) >= list.length - 1;
  }
  function drawBoard() {
    drawBoardPager();
    const p = boardProject();
    if (!board) board = window.PhoneTree.mount($('board-host'), { topOf: floor => lab.card(boardProject()?.id, floor), onWait: floor => { const at = boardProject(); if (at) openFromReport({ project: at.id, floor }); } });
    const data = p && boardData[p.id];
    const has = Boolean(data && (data.floors || []).some(f => f.steps));
    $('board-empty').hidden = has;
    $('board-host').hidden = !has;
    if (!p) $('board-empty').textContent = '电脑上还没有项目。';
    else if (!data) $('board-empty').textContent = '正在读「' + p.name + '」…';
    else if (!has) $('board-empty').textContent = '「' + p.name + '」还没有开始干活，开工后每一层每一步都会画在这里。';
    if (p && data && board) {
      board.update(p.id, { floors: data.floors, root: data.root || { name: p.name } });
    }
    if (p) loadBoard();
  }
  let boardSeq = 0;
  async function loadBoard() {
    const p = boardProject();
    if (!p) return;
    const seq = ++boardSeq;
    try {
      const data = await api('board', { project: p.id });
      if (seq !== boardSeq) return;
      const sig = JSON.stringify(data), was = JSON.stringify(boardData[p.id] || null);
      boardData = { ...boardData, [p.id]: data };
      store.set('boardData', Object.fromEntries(Object.entries(boardData).slice(-8)));
      if (sig !== was) {
        if (tab === 'board' && boardProject() === p) drawBoard();
        window.AnswerView?.refresh();
      }
    } catch (error) {
      if (!(error instanceof Away) && seq === boardSeq) toast(error.message);
    }
  }
  // another project: the tree slides out the way the finger went, the next one slides in after it
  function goBoard(id, dir = 0, speed = 0) {
    const list = boardList(), from = boardProject();
    if (!from || from.id === id) return;
    if (!dir) dir = list.findIndex(p => p.id === id) > list.indexOf(from) ? 1 : -1;
    boardAt = id;
    store.set('boardAt', boardAt);
    if (tab === 'board') ask.placeholder = '跟「' + boardProject().name + '」的总管说';
    const host = $('board-stage');
    if (calm()) { drawBoard(); return; }
    // from wherever the finger left it (a swipe), at the speed it was going
    const was = host.style.transform || 'none', fast = speed > .3;
    host.style.transform = '';
    for (const a of host.getAnimations()) a.cancel();
    host.animate([{ transform: was, opacity: 1 }, { transform: 'translate3d(' + -dir * 40 + '%, 0, 0)', opacity: 0 }],
      { duration: fast ? Motion.ms('fast') : Motion.ms('exit'), easing: fast ? EASE_OUT : EASE_IN, fill: 'forwards' })
      .onfinish = () => {
        drawBoard();
        for (const a of host.getAnimations()) a.cancel();
        host.animate([{ transform: 'translate3d(' + dir * 40 + '%, 0, 0)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: Motion.ms('slow'), easing: SPRING });
      };
    $('board-name').animate([{ opacity: 0, transform: 'translateX(' + dir * 16 + 'px)' }, { opacity: 1, transform: 'none' }], { duration: Motion.ms('slow'), easing: EASE_OUT });
  }
  const stepBoard = (dir, speed = 0) => { const list = boardList(), at = list.indexOf(boardProject()), next = list[at + dir]; if (next) goBoard(next.id, dir, speed); return Boolean(next); };
  $('board-prev').addEventListener('click', () => stepBoard(-1));
  $('board-next').addEventListener('click', () => stepBoard(1));
  // 左右滑换项目：树只上下滑，所以整块白板（和顶上的项目名）横着划就换。白板跟着手指走（1:1），没有下一个项目时越拉越沉；
  // 松手看速度和距离：够了就换，不够就弹回原位。步骤树开着时不换（它自己的分段签要横着划）
  let swipe = null;
  function swipeStart(e) {
    const t = e.touches[0];
    if (e.touches.length !== 1 || board?.open) { swipe = null; return; }
    swipe = { x: t.clientX, y: t.clientY, on: false, dx: 0, v: tracker() };
    swipe.v.add(t.clientX);
  }
  function swipeMove(e) {
    if (!swipe) return;
    const t = e.touches[0], dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    if (!swipe.on && Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 10) { swipe = null; return; }
    if (!swipe.on && Math.abs(dx) > 10) { swipe.on = true; swipe.x = t.clientX; for (const a of $('board-stage').getAnimations()) a.cancel(); }
    if (!swipe.on) return;
    e.stopPropagation();
    swipe.dx = t.clientX - swipe.x;
    swipe.v.add(t.clientX);
    if (calm()) return;
    const list = boardList(), at = list.indexOf(boardProject()), more = list[at + (swipe.dx < 0 ? 1 : -1)];
    const shown = more ? swipe.dx : rubber(swipe.dx, 60);
    $('board-stage').style.transform = 'translate3d(' + shown + 'px, 0, 0)';
    $('board-stage').style.opacity = more ? String(1 - Math.min(.5, Math.abs(shown) / innerWidth)) : '';
  }
  function swipeEnd() {
    const s = swipe;
    swipe = null;
    if (!s?.on) return;
    const host = $('board-stage'), speed = s.v.speed(), dir = (Math.abs(speed) > .35 ? speed : s.dx) < 0 ? 1 : -1;
    host.style.opacity = '';
    if ((Math.abs(s.dx) > innerWidth * .28 || Math.abs(speed) > .35) && Math.sign(-s.dx) === dir && stepBoard(dir, Math.abs(speed))) return;
    const from = host.style.transform;
    host.style.transform = '';
    if (from && !calm()) host.animate([{ transform: from }, { transform: 'none' }], { duration: Motion.ms('slow'), easing: SPRING });
  }
  $('pager').addEventListener('touchstart', swipeStart, { passive: true });
  $('board-stage').addEventListener('touchstart', swipeStart, { passive: true, capture: true });
  for (const n of [$('pager'), $('board-stage')]) {
    n.addEventListener('touchmove', swipeMove, { passive: true, capture: true });
    n.addEventListener('touchend', swipeEnd, { passive: true });
    n.addEventListener('touchcancel', swipeEnd, { passive: true });
  }
  function openBoardAt(project, floor) {
    if (project && boardList().some(p => p.id === project)) { boardAt = project; store.set('boardAt', boardAt); }
    setTab('board');
    if (!floor) return;
    // the floor's step tree, once the tree of that project is drawn
    const open = (n = 0) => { if (board?.openFloor?.(floor)) return; if (n < 20) setTimeout(() => open(n + 1), 150); };
    setTimeout(open, Motion.ms('slow'));
  }

  // ---- sheets from the bottom ----------------------------------------------------------------------------------------------
  // 苹果原生的样子（2026-12-18 用户「手机端的动效加上，可以看看 yugong，还有 GitHub」）：卡片从底下升起时，后面的页面往后退一点
  // （缩小、圆角，像 iOS 的卡片式弹层，也是 GitHub 上 vaul 抽屉的做法）；往下拖时卡片 1:1 跟手、后面的页面跟着回来，松手按速度
  // 决定关掉还是弹回（愚公《动效品味工程》手势一节：跟手零缓动、松手看速度、越界有阻尼）。
  let sheetsUp = 0;
  const back = p => {   // how far the page behind has stepped back: 1 = all the way (a sheet is up), 0 = not at all
    const app = $('app');
    if (calm()) return;
    app.style.scale = String(1 - .06 * p);
    app.style.borderRadius = Math.round(14 * p) + 'px';
    $('veil').style.opacity = String(p);
  };
  function backTo(p, ms, easing) {   // the page behind, animated from where it is now
    const app = $('app');
    if (calm()) return;
    const from = getComputedStyle(app), veil = $('veil');
    const now = { scale: from.scale === 'none' ? '1' : from.scale, borderRadius: from.borderRadius };
    const vNow = getComputedStyle(veil).opacity;
    back(p);
    app.animate([now, { scale: app.style.scale, borderRadius: app.style.borderRadius }], { duration: ms, easing });
    veil.animate([{ opacity: vNow }, { opacity: String(p) }], { duration: ms, easing });
  }
  function sheetIn(sheet) {
    const veil = $('veil'), leaving = sheet.dataset.leaving === '1', was = !sheet.hidden && !leaving;
    const from = leaving ? getComputedStyle(sheet).transform : 'translate3d(0, 100%, 0)';   // asked for again on its way down: it turns round where it is
    delete sheet.dataset.leaving;
    sheetsUp += was ? 0 : 1;
    if (!leaving) for (const a of veil.getAnimations()) a.cancel();
    for (const a of sheet.getAnimations()) a.cancel();
    veil.hidden = sheet.hidden = false;
    document.documentElement.classList.add('sheet-up');
    if (was || calm()) return;
    if (!leaving) veil.style.opacity = '0';
    backTo(1, Motion.ms('slow', 1.15), SHEET_EASE);
    sheet.animate([{ transform: from }, { transform: 'translate3d(0, 0, 0)' }], { duration: Motion.ms('slow', 1.15), easing: SHEET_EASE });
  }
  // speed: px/ms the finger was going when it let go (a flick closes quicker)
  function sheetOut(sheet, speed = 0) {
    if (sheet.hidden || sheet.dataset.leaving) return;
    sheetsUp = Math.max(0, sheetsUp - 1);
    const veil = $('veil'), last = sheetsUp === 0;
    const hide = () => {
      delete sheet.dataset.leaving;
      sheet.hidden = true; sheet.style.transform = '';
      if (last && sheetsUp === 0) { veil.hidden = true; veil.style.opacity = ''; document.documentElement.classList.remove('sheet-up'); const app = $('app'); app.style.scale = app.style.borderRadius = ''; }
    };
    if (calm()) return hide();
    const from = getComputedStyle(sheet).transform, left = sheet.offsetHeight - (new DOMMatrix(from === 'none' ? undefined : from).m42 || 0);
    const ms = Math.max(Motion.ms('fast'), Math.min(Motion.ms('exit'), speed > .3 ? left / speed : Motion.ms('exit')));
    sheet.dataset.leaving = '1';
    if (last) backTo(0, ms, EASE_OUT);
    sheet.animate([{ transform: from === 'none' ? 'translate3d(0, 0, 0)' : from }, { transform: 'translate3d(0, 100%, 0)' }], { duration: ms, easing: speed > .3 ? EASE_OUT : EASE_IN, fill: 'forwards' })
      .onfinish = () => { hide(); for (const a of sheet.getAnimations()) a.cancel(); };
  }
  // the speed of a finger over the last ~100ms, px/ms
  function tracker() {
    const pts = [];
    return {
      add(v, t = performance.now()) { pts.push([v, t]); while (pts.length > 2 && t - pts[0][1] > 100) pts.shift(); },
      speed() { if (pts.length < 2) return 0; const [a, ta] = pts[0], [b, tb] = pts[pts.length - 1]; return tb > ta ? (b - a) / (tb - ta) : 0; },
    };
  }
  // past the end the finger still moves it, less and less (iOS rubber band)
  const rubber = (d, lim) => Math.sign(d) * lim * (1 - 1 / (Math.abs(d) / lim * .55 + 1));
  const buzz = () => { try { navigator.vibrate?.(8); } catch { /* not on this phone */ } };   // Android only; iOS has none for pages
  const lab = window.PhoneLab.mount($('lab-sheet'), { api, toast, sheetIn, sheetOut });   // 一层实验的曲线和图
  let confirmDone = null;
  $('veil').addEventListener('click', () => { if (!$('confirm').hidden) confirmDone?.({ ok: false }); else if (decideOpen) closeDecide(); else if (!$('isle-sheet').hidden) closeIsle(); else if (!$('lab-sheet').hidden) lab.close(); });
  // pull a sheet down to close it: by its grab bar, or anywhere on it once it is scrolled to the top
  for (const sheet of [$('decide'), $('confirm'), $('isle-sheet'), $('lab-sheet')]) {
    let drag = null;
    const close = speed => { if (sheet === $('confirm')) confirmDone?.({ ok: false }, speed); else if (sheet === $('isle-sheet')) closeIsle(speed); else if (sheet === $('lab-sheet')) lab.close(speed); else closeDecide(speed); };
    sheet.addEventListener('touchstart', e => {
      if (e.touches.length !== 1 || calm()) return;
      const onGrab = e.target.closest('.sheet-grab');
      if (!onGrab && sheet.scrollTop > 0) return;
      for (const a of sheet.getAnimations()) a.cancel();
      drag = { y0: e.touches[0].clientY, dy: 0, on: Boolean(onGrab), v: tracker(), past: false };
      drag.v.add(drag.y0);
    }, { passive: true });
    sheet.addEventListener('touchmove', e => {
      if (!drag) return;
      const y = e.touches[0].clientY, dy = y - drag.y0;
      if (!drag.on) { if (dy > 6 && sheet.scrollTop <= 0) { drag.on = true; drag.y0 = y; } else { if (dy < -6) drag = null; return; } }
      drag.dy = y - drag.y0;
      drag.v.add(y);
      const shown = drag.dy >= 0 ? drag.dy : rubber(drag.dy, 40);
      sheet.style.transform = 'translate3d(0, ' + shown + 'px, 0)';
      if (sheetsUp === 1) back(Math.max(0, 1 - Math.max(0, shown) / sheet.offsetHeight));
      const past = drag.dy > sheet.offsetHeight * .35;
      if (past !== drag.past) { drag.past = past; if (past) buzz(); }
    }, { passive: true });
    const end = () => {
      if (!drag) return;
      const { dy, on } = drag, speed = drag.v.speed();
      drag = null;
      if (!on) return;
      if ((dy > sheet.offsetHeight * .35 && speed > -.2) || speed > .55) return close(Math.max(0, speed));
      // not far or fast enough: it springs back up
      const from = sheet.style.transform;
      sheet.style.transform = '';
      sheet.animate([{ transform: from || 'none' }, { transform: 'translate3d(0, 0, 0)' }], { duration: Motion.ms('slow'), easing: SPRING });
      if (sheetsUp === 1) backTo(1, Motion.ms('slow'), SPRING);
    };
    sheet.addEventListener('touchend', end, { passive: true });
    sheet.addEventListener('touchcancel', end, { passive: true });
  }
  // choices: [{ value, label }] shows one button each (the first stands out) in place of the single yes
  function confirmSheet({ title, words, yes, no = '先不了', choices = null }) {
    return new Promise(resolve => {
      $('confirm-title').textContent = title;
      $('confirm-words').textContent = words || '';
      $('confirm-yes').textContent = yes || '';
      $('confirm-yes').hidden = Boolean(choices);
      $('confirm-no').textContent = no;
      $('confirm-choices').replaceChildren(...(choices || []).map((c, i) => button(i === 0 ? 'primary' : 'secondary', c.label, () => done({ ok: true, value: c.value }))));
      const done = (answer, speed = 0) => {
        confirmDone = null;
        sheetOut($('confirm'), speed);
        $('confirm-yes').onclick = $('confirm-no').onclick = null;
        resolve(answer);
      };
      confirmDone = done;
      $('confirm-yes').onclick = () => done({ ok: true });
      $('confirm-no').onclick = () => done({ ok: false });
      sheetIn($('confirm'));
    });
  }

  // ---- 对话框里的权限请求 (chat-ask.js): what the computer waits for your yes on, as a card above the box ------------------
  // The same card as on the computer. Red lines (deleting, rolling back, risky changes) are answered here too (2026-12-26 用户「红线手机上也要能点」).
  let askOwn = null;   // 都不对 was pressed: the person's own words so far
  let askShownAt = 0, askOpen = false, askBusy = false, askTicks = new Set(), askAlways = false;
  function drawAsks({ told = false } = {}) {   // told: news from the computer, not a tap here
    const asks = Array.isArray(state?.asks) ? state.asks : [];
    let dock = $('ask-dock');
    if (!dock) {
      dock = el('section', 'ask-dock');
      dock.id = 'ask-dock';
      dock.setAttribute('aria-live', 'assertive');
      document.querySelector('.bottom').prepend(dock);
    }
    const it = asks[0];
    const had = dock.hidden ? null : dock.firstElementChild, same = Boolean(it) && dock.dataset.id === it.id;
    if (!it) {
      if (had && !calm()) {   // answered: it sinks back into the box. Measured from below, where the box stands
        const low = dock.parentElement.clientHeight - dock.offsetTop - dock.offsetHeight, copy = Motion.leave(dock, { duration: 'exit' });
        if (copy) { Object.assign(copy.style, { top: 'auto', bottom: low + 'px' }); Motion.animate(copy, [{ transform: 'none' }, { transform: 'translateY(8px) scale(.985)' }], { duration: 'exit', easing: 'in', fill: 'forwards' }); }
      }
      dock.hidden = true; dock.replaceChildren(); return;
    }
    dock.hidden = false;
    if (dock.dataset.id !== it.id) { askShownAt = Date.now(); askOpen = Boolean(it.example); askOwn = null; askBusy = false; askAlways = false; askTicks = new Set((it.share?.items || []).flatMap((x, i) => (x.held ? [] : [i]))); }
    if (told && askOwn !== null && dock.dataset.id === it.id && dock.contains(document.activeElement)) return;   // they are writing: the line under their fingers stays
    dock.dataset.id = it.id;
    dock.dataset.level = it.level;
    const red = it.level === 'red';
    const card = el('article', 'ask-card');
    const head = el('header', 'ask-head');
    head.append(el('i', 'ask-seal'), el('span', 'ask-kicker', it.share ? '分享到愚公' : red ? '红线 · 点了就算' : '电脑在等你点头'));
    if (asks.length > 1) head.append(el('span', 'ask-more', '还有 ' + (asks.length - 1) + ' 件'));
    card.append(head, el('h3', 'ask-title', it.message));
    if (it.share) card.append(window.ShareCard.list(it.share, askTicks, { open: askOpen, always: askAlways, onAlways: on => { askAlways = on; }, onTick: () => window.ShareCard.refresh(card.querySelector('.ask-btn.is-main'), it.buttons[it.buttons.findIndex((_, i) => i !== it.cancelId)], it.share, askTicks) }),
      button('ask-unfold', askOpen ? '收起内容' : '看看内容', () => { askOpen = !askOpen; drawAsks(); }));
    else if (it.detail) {   // two lines of it, and the rest on a tap
      const more = el('div', 'ask-about' + (askOpen ? ' is-open' : ''));
      const fold = button('ask-unfold', askOpen ? '收起' : '细节', () => { askOpen = !askOpen; drawAsks(); });
      fold.setAttribute('aria-expanded', String(askOpen));
      more.append(el('div', 'ask-detail', askOpen ? it.detail : it.detail.replace(/\s*\n\s*/g, ' ')), fold);
      card.append(more);
    }
    if (state.allowStart) {
      const row = el('div', 'ask-actions');
      const order = [it.cancelId, ...it.buttons.map((_, i) => i).filter(i => i !== it.cancelId)];
      const answer = async (i, more = {}) => {
        if (askBusy || Date.now() - askShownAt < 600) return;   // a tap already on its way when the card came up is not an answer to it
        askBusy = true; drawAsks();
        try { await api('ask-answer', { id: it.id, index: i, ...more }, { keep: false }); state.asks = asks.filter(q => q.id !== it.id); }
        catch (error) { toast(error.message); }
        askBusy = false; drawAsks();
      };
      if (askOwn !== null) {   // 都不对: the buttons give way to the person's own words, as on the computer
        const say = el('textarea', 'dcard-reason'), go = button('ask-btn is-main', '按我写的做', () => answer(it.free, { said: askOwn }));
        say.rows = 2; say.maxLength = 500; say.placeholder = '用一句话说说应该怎样'; say.value = askOwn; say.setAttribute('aria-label', say.placeholder);
        go.disabled = askBusy || !askOwn.trim();
        say.addEventListener('input', () => { askOwn = say.value; go.disabled = !askOwn.trim(); });
        const back = button('ask-btn is-quiet', '返回', () => { askOwn = null; drawAsks(); });
        back.disabled = say.disabled = askBusy;
        card.append(el('div', 'ask-actions'));
        card.lastChild.append(say);
        row.append(back, go);
      } else for (const i of order) {
        // a question with choices of its own (lead-tools.js): the recommended one is the main one, as on the computer
        const main = Number.isInteger(it.free) && it.defaultId !== it.cancelId && it.buttons[it.defaultId] ? it.defaultId : order[1];
        const b = button('ask-btn' + (i === main || order.length === 1 ? ' is-main' : i === it.cancelId ? ' is-quiet' : ''), it.share && i === order[1] ? window.ShareCard.go(it.buttons[i], it.share, askTicks) : it.buttons[i], () => {
          if (i !== it.free) return answer(i, it.share ? { picked: [...askTicks], always: askAlways } : {});
          askOwn = ''; drawAsks(); $('ask-dock').querySelector('textarea')?.focus();
        });
        b.disabled = askBusy || Boolean(it.share && i === order[1] && !askTicks.size);
        // three or more answers: 不做 stands small in the corner of the card, so the others fit on one line (2026-12-22 用户：「这个太大了，克制一点」)
        if (i === it.cancelId && order.length > 2) { b.classList.add('is-corner'); head.append(b); } else row.append(b);
      }
      card.append(row);
    } else card.append(el('div', 'ask-note', '这台手机没有开工权限，请到电脑上点。'));
    if (!had || !same) { dock.replaceChildren(card); return; }
    card.classList.add('is-same');   // the same question drawn again: it does not rise a second time, only its top edge moves
    Motion.size(had, () => dock.replaceChildren(card), () => card);
  }

  // ---- 灵动岛（2026-12-22 用户「电脑上灵动岛有的，手机上也要有」）-------------------------------------------------------------
  // 顶栏正中一颗墨色胶囊，和电脑那颗（renderer/isle.js）同一套：
  //   平时    正在做的活画成一张小图加一个数（IsleFigure，和电脑同一份画法），两件并行时右边分出一颗小圆
  //   等你    一颗陶土色小点和件数；新来一件时胶囊说出它的问题，点一下翻到那张决定卡片（就地选）
  //   有话说  这页的短提示（toast）从这里说一句，几句一起来就排队；放不下的、有弹层盖着时仍在底部说全
  //   点开    每个项目一行：进度环、在做什么、小图、等你几件；点一行去它的白板
  // 白板页顶上是项目名，胶囊让位，那时的提示仍在底部说。
  // var, not const: setTab and refresh can draw it before this line has run (they are called while the page starts)
  var isle = $('isle'), isleSayQ = [], isleSaying = null, isleSayTimer = null, isleCardsSeen = null, isleLoaded = false;
  const isleHere = () => tab === 'chat' && !$('app').hidden && online !== false;
  function isleItems() { return window.IsleFigure ? IsleFigure.pick(projects) : []; }
  function drawIsle() {
    if (!isle || !isleSayQ) return;
    const cards = district.cards || [];
    // a new 等你 says its question once (not the ones there when the page opened)
    const ids = new Set(cards.map(c => c.id));
    // the seen set is moved on first: isleSay draws the capsule again, and must not find the same card new once more
    const seen = isleCardsSeen;
    if (isleLoaded) isleCardsSeen = ids;
    if (seen) for (const c of cards) if (!seen.has(c.id)) isleSay(c.question || c.projectName, { card: c.id, wait: true });
    const items = isleItems(), live = isle.querySelector('.isle-live');
    live.replaceChildren();
    if (items[0]) {
      const fig = IsleFigure.draw(items[0].live, 'small'), { n, unit } = IsleFigure.number(items[0].live) || {};
      const num = el('span', 'isle-num', n);
      if (unit) num.append(el('i', '', unit));
      if (fig) live.append(fig);
      live.append(num);
      if (items[1]) live.append(el('span', 'isle-two'));   // a second piece of work going on
    }
    live.hidden = !items.length;
    isle.classList.toggle('saying', Boolean(isleSaying));
    isle.classList.toggle('is-wait', Boolean(isleSaying?.wait));
    isle.hidden = !isleHere() || !(items.length || isleSaying);   // how many wait is on the round button at the right (drawDecideLine)
    isle.setAttribute('aria-label', isleSaying ? isleSaying.text : (items[0] ? items[0].project + ' 在做' : '灵动岛') + '。点开看每个项目');
    if (!$('isle-sheet').hidden) drawIsleSheet();
  }
  function isleSay(text, extra = {}) {
    if (!text) return;
    if (isleSayQ.length >= 6) isleSayQ.shift();
    isleSayQ.push({ text: String(text).slice(0, 80), ...extra });
    if (!isleSaying) isleNext();
  }
  // The capsule says something else: its black goes to the new width on a spring, the old words fade where they stood, the new ones come up in it,
  // and the light beside it moves over. The page is laid out once.
  const ink = isle && window.Motion ? Motion.spring('open', v => [[isle.querySelector('.isle-ink'), { width: v.w + 'px' }]]) : null;
  function isleTurn(change) {
    if (!ink || calm() || isle.hidden || !isle.offsetWidth) { change(); return; }
    const w = isle.offsetWidth, old = isle.cloneNode(true);
    old.querySelector('.isle-ink').remove();
    Object.assign(old.style, { left: isle.offsetLeft + 'px', top: isle.offsetTop + 'px', width: w + 'px' });
    Motion.flow([$('link')], change, { axis: 'x' });
    if (isle.hidden || !isle.offsetWidth) return;
    old.removeAttribute('id');
    old.classList.add('is-ghost');
    old.setAttribute('aria-hidden', 'true');
    old.inert = true;
    isle.after(old);
    Motion.animate(old, [{ opacity: 1 }, { opacity: 0 }], { duration: 'press', easing: 'out', fill: 'forwards' }).finished.then(() => old.remove(), () => old.remove());
    for (const n of isle.querySelectorAll('.isle-live, .isle-say')) Motion.animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', delay: 'stagger', easing: 'out', fill: 'backwards' });
    ink.to({ w: isle.offsetWidth }, ink.moving ? {} : { start: { w } });
  }
  function isleNext() {
    clearTimeout(isleSayTimer);
    isleSaying = isleSayQ.shift() || null;
    isleTurn(() => {
      isle.querySelector('.isle-say').textContent = isleSaying ? isleSaying.text : '';
      drawIsle();
    });
    if (!isleSaying) return;
    // several waiting: each says itself a little quicker
    const ms = Math.min(9000, Math.max(2600, isleSaying.text.length * 110)) * (isleSayQ.length ? .6 : 1) * (isleSaying.wait ? 1.6 : 1);
    isleSayTimer = setTimeout(isleNext, ms);
  }
  isle?.addEventListener('click', () => {
    const said = isleSaying;
    if (said?.card) { isleSayQ.length = 0; isleNext(); openDecide(said.card); return; }
    if (said) { isleNext(); if (!isleItems().length) return; }
    openIsle();
  });
  function openIsle() { drawIsleSheet(); sheetIn($('isle-sheet')); }
  function closeIsle(speed = 0) { sheetOut($('isle-sheet'), speed); }
  function drawIsleSheet() {
    const body = $('isle-body'), items = isleItems(), rows = [];
    for (const p of projects.filter(p => !p.archived)) {
      const total = p.total || 0, done = p.done || 0, item = items.find(i => i.project === p.name);
      const working = (p.brief?.floors || []).flatMap(f => (f.rooms || []).filter(r => r.running || r.retrying || r.fetching).map(r => ({ f, r })));
      const tone = p.waiting ? 'ask' : total && done >= total ? 'done' : '';
      const line = el('div', 'isle-line'), row = button('isle-row' + (p.waiting ? ' k-ask' : working.length ? ' k-work' : ''), '', () => { closeIsle(); openBoardAt(p.id); });
      const words = el('span', 'isle-row-words');
      words.append(el('b', '', p.name), el('small', '', working[0] ? (working[0].f.name + ' · ' + (working[0].r.words || '在做')) : total ? '做完 ' + done + ' / ' + total : '还没开始'));
      row.append(IsleFigure.ring(total ? done / total : 0, total ? String(done) : '', tone), words);
      const fig = item ? IsleFigure.draw(item.live, 'wide') : null;
      if (fig) { const box = el('span', 'isle-row-fig'); box.append(fig); row.append(box); }
      line.append(row);
      if (p.waiting) {   // 「等你 N」直接翻到这个项目的决定卡；没有能在手机上翻的卡（只能回电脑办的）还是进白板
        const card = (district.cards || []).find(c => c.project === p.id);
        const tail = button('isle-row-tail', '等你 ' + p.waiting, () => { closeIsle(); if (card) openDecide(card.id); else openBoardAt(p.id); });
        tail.setAttribute('aria-label', p.name + '：' + p.waiting + ' 件事等你，' + (card ? '翻到决定卡' : '打开白板'));
        line.append(tail);
      }
      rows.push(line);
    }
    if (!rows.length) rows.push(el('p', 'decide-none', '还没有项目。'));
    body.replaceChildren(...rows);
  }

  // whether the capsule can say these words whole (its width in style.css, less its padding); a sheet's veil lies over the capsule
  function isleFits(text) {
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = '500 13px ' + getComputedStyle(isle).fontFamily;
    return pen.measureText(text).width <= Math.max(120, window.innerWidth - 224) - 30;
  }
  let toastTimer = null;
  function toast(text) {
    if (isle && isleSayQ && isleHere() && $('veil').hidden && isleFits(text)) { isleSay(text); return; }   // 灵动岛: the page's notes are said from the capsule, as on the computer
    const n = $('toast'), foot = document.querySelector('.bottom');
    // just above whatever stands at the bottom now, so it never lies on a project's name or the last thing said
    if (foot) n.style.setProperty('--toast-b', Math.max(24, window.innerHeight - foot.getBoundingClientRect().top + 10) + 'px');
    n.textContent = text;
    n.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => n.classList.remove('show'), Math.min(9000, Math.max(2400, String(text).length * 110)));
  }

  // ---- notifications: when something waits for you, the phone says so even with this page closed (the computer sends it) ----
  // Only over the https address (在外面也能用); on an iPhone only once the page is on the home screen (iOS 16.4 and later). The
  // Android app shows them itself (Web Push does not reach a WebView): it asks the computer every so often (inbox).
  const pushable = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const appleTab = () => /iPhone|iPad/.test(navigator.userAgent) && window.isSecureContext && !standalone();
  const appNotify = () => Boolean(shell && typeof shell.notifyOn === 'function');
  const appNotifying = () => { try { return Boolean(shell.notifying()); } catch { return false; } };
  let notifyOn = store.get('notifyOn', false);
  function drawNotify() {
    const n = $('notify');
    let words = null;
    if (appNotify()) { if (!appNotifying()) words = ['有事等你时通知我', '要你拿主意、做完了，都会提醒你']; }
    else if (pushable() && Notification.permission !== 'denied' && !(notifyOn && Notification.permission === 'granted')) words = ['有事等你时通知我', '要你拿主意、做完了，都会提醒你'];
    else if (appleTab() && !pushable()) words = ['想收到通知？', '点 Safari 下方的分享，选「添加到主屏幕」，再从主屏幕打开'];
    // 只在第一次问一下（聊天里一张小卡），之后收成顶栏的铃铛
    const asked = store.get('notifyAsked', false);
    n.hidden = !words || asked;
    const bell = $('notify-bell'), wasHidden = bell.hidden;
    bell.hidden = !words || !asked || (!appNotify() && !pushable());
    // the banner folds into the bell: the bell rings once as it takes its place
    if (wasHidden && !bell.hidden && !calm()) bell.querySelector('svg')?.animate([{ rotate: '0deg' }, { rotate: '16deg' }, { rotate: '-12deg' }, { rotate: '7deg' }, { rotate: '-3deg' }, { rotate: '0deg' }],
      { duration: Motion.ms('slow', 1.6), easing: EASE_OUT });
    n.disabled = !appNotify() && !pushable();
    if (words) { const b = el('span', 'body'); b.append(el('b', null, words[0]), el('span', null, words[1])); n.replaceChildren(el('span', 'bell'), b); }
  }
  $('notify').addEventListener('click', () => { store.set('notifyAsked', true); turnOnNotify(); });
  $('notify-bell').addEventListener('click', turnOnNotify);
  async function turnOnNotify() {
    if (appNotify()) {
      try { const { seq } = await api('inbox-on', { on: true }, { keep: false }); shell.notifyOn(location.origin, token, seq); toast('通知开好了'); }
      catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message || '没能开通知'); }
      return drawNotify();
    }
    if (!pushable()) return;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      if (await Notification.requestPermission() !== 'granted') { drawNotify(); return; }
      const { key } = await api('push-key');
      const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), ch => ch.charCodeAt(0));
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: raw });
      const res = await api('push-subscribe', { subscription: sub.toJSON() });
      notifyOn = Boolean(res && res.on);
      store.set('notifyOn', notifyOn);
      if (!notifyOn) toast('没能开通知，请再试一次');
    } catch (error) { toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message || '没能开通知'); }
    drawNotify();
  }
  // the computer may have forgotten this phone's address (it was paired again): give it once more, quietly
  async function keepNotify() {
    if (appNotify()) {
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
  // a tapped notification: what waits for you opens as its card; anything else opens that project's 白板
  function openLink(hash) {
    const m = String(hash || '').match(/#open=([0-9a-f]{16}):([A-Za-z0-9_.:-]{1,200})$/);
    if (!m) return false;
    history.replaceState(null, '', location.pathname);
    refresh().then(() => openFromReport({ project: m[1], request: m[2] }));
    return true;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', event => {
    if (event.data && typeof event.data.open === 'string') openLink(new URL(event.data.open, location.href).hash);
  });

  // ---- live updates --------------------------------------------------------------------------------------------------------
  // A fetch stream of server-sent events (the token goes in a header, which EventSource cannot do). Any event: refresh.
  let pending = null;
  function soon() { clearTimeout(pending); pending = setTimeout(refresh, 250); }
  let wakeListen = null;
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
          let other = false;   // 「总管正在做什么」 comes on the same stream but changes only that line
          for (const p of parts) {
            if (!p.startsWith('data:')) continue;
            let m = null;
            try { m = JSON.parse(p.slice(5)); } catch { m = null; }
            if (m?.kind === 'doing') doingSet(m);
            else if (m?.kind === 'words') window.RunCard.hear(m);
            else if (m?.kind === 'trace') window.RunCard.trace(m.request, m.series);
            else other = true;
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
  const again = () => { if (!token || document.hidden) return; wakeListen?.(); refresh(); };
  window.addEventListener('online', again);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) again(); });
  setInterval(() => { if (token && !document.hidden) refresh(); }, 30000);

  function start(link = '') {
    intake.hidden = !member;
    if (member) {
      show('member');
      intake.replaceChildren(button('link', '重新加载实测', drawIntake), button('link', '退出', forgetToken));
      return drawIntake();
    }
    show('app');
    setTab(PANES[tab] ? tab : 'chat', { quiet: true });
    drawChat();
    drawAsks({ told: true });
    drawDecideLine();
    drawNotify();
    grow();
    if (!openLink(link)) refresh();
    listen();
    keepNotify();
  }

  const code = (location.hash.match(/^#pair=([A-Za-z0-9_-]{10,60})$/) || [])[1];
  const hand = (location.hash.match(/^#hand=([A-Za-z0-9_-]{10,60})$/) || [])[1];
  if (code) pairWith('pair', code);
  else if (hand) pairWith('resume', hand);
  else if (token) start(location.hash);
  else showPair();
})();
