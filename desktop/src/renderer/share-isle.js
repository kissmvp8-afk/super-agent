'use strict';
// 分享到愚公的卡片从灵动岛里长出来（2026-12-22 用户：「电脑上做成灵动岛展开的形式」）。内容和手机上是同一份（share-card.js）；
// 主进程那头还是 chat-ask.js 的一条问题：一次性 id、只认真人刚点的那一下。
//   · 准备好了自己展开；点旁边、点「稍后」或一阵子没人理就收回胶囊，留一颗「分享 N 件」，点它再展开，不算回答；
//   · 点「分享」收回胶囊，说「正在交给愚公」，交上去了说一声并放礼花（party.js）；
//   · 页面开着模态窗口（专家公寓）时，胶囊搬进去、浮在最上层，窗口关了再搬回来。
(function () {
  const api = window.superAgent;
  const isle = document.getElementById('isle'), box = document.getElementById('isle-share'), chip = document.getElementById('isle-share-chip');
  if (!api || !isle || !box || !window.ShareCard) return;
  const FOLD_MS = 20000;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  let items = [], shown = null, ticks = new Set(), always = false, unfolded = false, busy = false, error = '', timer = 0;
  const isOpen = () => !box.hidden;

  function draw() {
    const it = shown;
    const card = el('div', 'isle-card');
    const head = el('div', 'isle-card-head'), words = el('div', 'isle-card-words');
    words.append(el('h3', '', it.message), el('p', '', '分享到愚公' + (items.length > 1 ? ' · 还有 ' + (items.length - 1) + ' 张' : '')));
    const later = el('button', 'isle-later', '稍后');
    later.type = 'button';
    later.addEventListener('click', fold);
    head.append(words, later);
    const main = it.buttons.findIndex((_, i) => i !== it.cancelId);
    const go = el('button', 'isle-go', window.ShareCard.go(it.buttons[main], it.share, ticks));
    go.type = 'button';
    go.disabled = busy || !ticks.size;
    go.addEventListener('click', () => choose(main));
    const list = window.ShareCard.list(it.share, ticks, { open: unfolded, always, onAlways: on => { always = on; },
      onTick: () => window.ShareCard.refresh(go, it.buttons[main], it.share, ticks) });
    const see = el('button', 'isle-whole', unfolded ? '收起内容' : '看看内容');
    see.type = 'button';
    see.setAttribute('aria-expanded', String(unfolded));
    see.addEventListener('click', () => { unfolded = !unfolded; window.Isle.morph(box, draw); });
    const no = el('button', 'isle-whole', it.buttons[it.cancelId]);
    no.type = 'button';
    no.disabled = busy;
    no.addEventListener('click', () => choose(it.cancelId));
    const row = el('div', 'isle-share-actions');
    row.append(no, see, go);
    const wrong = el('p', 'isle-card-error', error);
    wrong.setAttribute('role', 'alert');
    card.append(head, list, row, wrong);
    box.replaceChildren(card);
  }

  function open() {
    if (!shown || isOpen()) return;
    window.dispatchEvent(new Event('isle-share-open'));   // whatever else is open in the capsule folds first
    settle();
    window.Settle?.anew(box);
    draw();
    chip.hidden = true;
    window.Isle.openAsk(isle);
    window.Isle.sync(isle);
    box.hidden = false;
    rest();
  }
  function fold() {
    clearTimeout(timer);
    if (!isOpen()) return;
    box.hidden = true;
    window.Isle.closeAsk(isle);
    mark();
  }
  // nobody turns to it: it goes back into the capsule; while the person is in another program the time does not run
  function rest() {
    clearTimeout(timer);
    timer = setTimeout(() => (busy || !document.hasFocus() || box.matches(':hover, :focus-within') ? rest() : fold()), FOLD_MS);
  }
  function mark() {
    const n = shown ? shown.share.items.filter(i => !i.held).length : 0;
    window.Isle.morph(isle, () => {
      chip.hidden = !shown || isOpen();
      chip.textContent = '分享 ' + n + ' 件';
      window.Isle.sync(isle);
    });
    window.dispatchEvent(new Event('isle-share-rest'));   // the capsule on the desktop follows
  }

  async function choose(index) {
    if (busy || !shown) return;
    const it = shown, yes = index !== it.cancelId;
    busy = true;
    error = '';
    for (const b of box.querySelectorAll('.isle-share-actions button')) b.disabled = true;
    try {
      await api.askAnswer(it.id, index, yes ? [...ticks] : null, yes && always);
      if (yes) window.Isle.say(isle, { text: '正在交给愚公', tone: 'send', ms: 30000 });   // until what became of it is said
    } catch (e) {
      error = String(e?.message || e).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
      busy = false;
      if (shown === it) draw();
      return;
    }
    busy = false;
  }

  function take(list) {
    items = list;
    if (shown && items.some(i => i.id === shown.id)) return;
    const next = items[0] || null;
    if (isOpen()) { shown = null; fold(); }
    shown = next;
    if (!next) { mark(); return; }
    ticks = new Set(next.share.items.flatMap((x, i) => (x.held ? [] : [i])));
    always = false; unfolded = false; error = ''; busy = false;
    setTimeout(() => { if (shown === next) open(); }, window.Motion?.ms('exit') ?? 260);
  }

  // A modal window makes everything outside it unreachable: the capsule moves in, onto the top layer, and back out when it closes.
  function settle() {
    const modal = [...document.querySelectorAll('dialog[open]')].filter(d => d.matches(':modal')).at(-1) || null;
    const host = modal && shown ? modal : document.body;
    if (isle.parentNode === host) return;
    if (isle.matches(':popover-open')) isle.hidePopover();
    host.append(isle);
    if (host === modal) { isle.setAttribute('popover', 'manual'); isle.showPopover(); } else isle.removeAttribute('popover');
  }
  for (const type of ['toggle', 'close']) document.addEventListener(type, e => { if (e.target instanceof HTMLDialogElement) settle(); }, true);

  chip.addEventListener('click', open);
  document.addEventListener('pointerdown', event => { if (isOpen() && !event.target.closest('#isle-share')) fold(); });
  document.addEventListener('keydown', event => { if (isOpen() && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); fold(); } }, true);
  api.onShareNews?.(news => {
    window.Isle.say(isle, { text: news.text, tone: news.tone, keep: true, onOpen: news.url ? () => api.openLink(news.url) : null,
      onShow: news.party ? () => window.Party?.burst(isle) : null });
  });

  window.ShareIsle = { take, fold, isOpen };
})();
