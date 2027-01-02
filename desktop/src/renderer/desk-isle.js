'use strict';
// 桌面顶上的灵动岛：主窗口告诉它画什么（desk-isle.js），点了什么就交回去。「请你定夺」和等你定的事先是一张小卡，点「稍后」收成「待你处理」，再点一下又长出来。停着的活旁边有一颗「继续」，点它的名字（或「|| N 件」）就地展开全部停着的活，再点收起。
(function () {
  const api = window.deskIsle, root = document.getElementById('isle'), ask = document.getElementById('isle-ask'), chip = document.getElementById('attention-button'), rest = document.getElementById('isle-rest');
  const sheet = document.getElementById('isle-held-sheet'), list = document.getElementById('isle-held-list'), foot = document.getElementById('isle-held-foot');
  const HELD = 'held';   // what `open` says while that list is unfolded; otherwise it is the id of a card
  const { Isle } = window;
  let view = null, open = null, over = false, shrink = 0;
  const folded = new Set();   // put off or just answered: not unfolded by itself again

  // the window is only as tall as what is in it: grown before the card unfolds, and back once it has folded
  async function room(big) {
    clearTimeout(shrink);
    if (big) await api.size('big'); else shrink = setTimeout(() => api.size('small'), 600);
  }
  async function unfold(card) {
    if (open === card.id) return;
    open = card.id;
    ask.replaceChildren(Isle.askCard(card, { live: card.live, onLater: () => { folded.add(card.id); fold(); api.act('later', card.id); }, onOpen: card.ask ? null : () => api.act('open', card.id),
      onPick: async (i, reason = null) => {
        const answer = await api.act('pick', card.id, i, reason);
        if (answer.how === 'error') throw new Error(answer.words);
        folded.add(card.id);
        if (open === card.id) { const up = next(); if (up) unfold(up); else fold(); }   // the question it led to may already stand here
        if (answer.how === 'done') Isle.say(root, { text: card.options[i].label, tone: 'ok' });
        return answer.how;
      } }));
    await room(true);
    if (open !== card.id) return;   // folded, or another one came in front, while the window grew
    Isle.sync(root);
    Isle.openAsk(root);
    sheet.hidden = true;
    ask.hidden = false;
    expanded();
  }
  function fold() {
    if (!open) return;
    open = null;
    ask.hidden = sheet.hidden = true;
    expanded();
    Isle.closeAsk(root);
    room(false);
  }

  // ---- 停着的：全部列出来 (2027-01-02) ----
  const expanded = () => root.querySelector('.isle-held-name')?.setAttribute('aria-expanded', String(!sheet.hidden));
  async function unfoldHeld() {
    if (open) return;   // a card stands there, or it is unfolded already
    open = HELD;
    const app = document.createElement('button');
    app.type = 'button';
    app.className = 'isle-whole';
    app.textContent = '打开软件';
    app.addEventListener('click', () => { fold(); api.act('open'); });
    foot.replaceChildren(Isle.goButton('全部继续', goOnAll), app);
    drawHeld();
    await room(true);
    if (open !== HELD) return;
    sheet.hidden = false;
    expanded();
    Isle.sync(root);
  }
  // folded by the person: a card that came meanwhile has its turn now
  function toggleHeld() {
    if (open !== HELD) return unfoldHeld();
    const up = next();
    return up ? unfold(up) : fold();
  }
  async function goOnOne(item) {
    const answer = await api.act('go-on', item.id);
    if (answer.how === 'error') throw new Error(answer.words);
    return answer.how;
  }
  async function goOnAll() {
    const answer = await api.act('go-on-all');
    if (answer.how === 'error') throw new Error(answer.words);
    return view?.held.items.length ? 'open' : answer.how;   // some could not go on and still stand there: it can be pressed again
  }
  const lines = new Map();   // id -> its row: kept across redraws, so a 「继续」 that is turning goes on turning
  function heldRow(item) {
    const row = document.createElement('div'), words = document.createElement('div'), name = document.createElement('b'), project = document.createElement('small');
    row.className = 'isle-held-row';
    row.dataset.entry = item.id;
    words.className = 'isle-row-words';
    name.textContent = name.title = item.name;
    project.textContent = project.title = item.project;
    words.append(name, project);
    row.append(words, Isle.goButton('继续', () => goOnOne(item), item.name));
    return row;
  }
  function drawHeld() {
    const items = view?.held.items || [], ids = new Set(items.map(i => i.id));
    Isle.settle(sheet, () => {
      for (const [id, { row }] of lines) if (!ids.has(id)) { window.Motion?.leave(row); row.remove(); lines.delete(id); }
      const standing = () => [...list.children].filter(n => !n.classList.contains('is-leaving'));
      items.forEach((item, i) => {
        const sig = JSON.stringify(item), old = lines.get(item.id);
        // renamed, or it went on and is stopped again: drawn anew
        if (!old || old.sig !== sig || old.row.querySelector('.isle-go.done')) { const row = heldRow(item); old?.row.replaceWith(row); lines.set(item.id, { sig, row }); }
        const { row } = lines.get(item.id), there = standing()[i];
        if (there !== row) list.insertBefore(row, there || null);   // a row already in its place is not touched
      });
    });
  }
  // what unfolds by itself: what the app stands still for first, then the card the page put first
  const next = () => view && (view.asks.find(a => !folded.has(a.id)) || (view.card && !view.card.later && !folded.has(view.card.id) ? view.card : null)) || null;
  async function goOn() {
    const { items } = view.held;
    if (items.length > 1) { unfoldHeld(); return 'open'; }
    const how = await goOnOne(items[0]);
    if (how === 'done') Isle.say(root, { text: '接着做了：' + items[0].name, tone: 'ok' });
    return how;
  }
  function draw(now) {
    view = now;
    if (!view) { folded.clear(); fold(); return; }
    const waits = view.waits + view.asks.length, up = next();
    Isle.show(root, view.items);
    Isle.morph(root, () => {
      chip.hidden = !waits;
      chip.textContent = '待你处理 ' + waits;
      chip.classList.toggle('all-seen', view.seen && !view.asks.length);
      rest.hidden = Boolean(view.items.length || waits || view.held.items.length || !view.rest);   // nothing going on: the quiet capsule
      if (!rest.hidden) rest.textContent = view.rest;
      Isle.sync(root);
    });
    Isle.held(root, view.held.items, { onGo: goOn, onOpen: toggleHeld });
    drawHeld();
    expanded();
    // a card being read, or the list of what is stopped, stays while it still holds; only an ask comes in front of it
    const here = open === HELD ? view.held.items.length > 0 : [...view.asks.map(a => a.id), view.card?.id].includes(open);
    if (up && (!here || (up.ask && !open.startsWith('ask:')))) unfold(up);
    else if (open && !here) { const wrong = open === HELD ? null : Isle.wrongOf(ask); fold(); if (wrong) Isle.say(root, wrong); }
    Isle.sync(root);
  }
  for (const b of root.querySelectorAll('.isle-live, .isle-more')) b.addEventListener('click', () => api.act('open'));
  rest.addEventListener('click', () => api.act('back'));
  chip.addEventListener('click', () => { const card = view?.asks[0] || view?.card; if (card) { folded.delete(card.id); unfold(card); } else api.act('open'); });

  // the clear part of the window belongs to what is under it
  addEventListener('mousemove', event => {
    const hit = event.target.closest?.('.isle') !== null && event.target !== document.documentElement;
    if (hit !== over) { over = hit; api.over(hit); }
  });
  document.documentElement.addEventListener('mouseleave', () => { if (over) { over = false; api.over(false); } });
  api.onSay?.(message => Isle.say(root, message));
  api.onView(draw);
  api.ready();
})();
