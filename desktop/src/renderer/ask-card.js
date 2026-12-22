'use strict';
// 对话框里的权限请求（chat-ask.js 的页面这一半，2026-12-16）：要你点头的事落在聊天框正上方的一张卡片里，像 Antigravity / Gemini。
// 一句话写要做什么，细节默认收起，按钮就地回答。几件一起来时一次只摆一件，角上写「还有 N 件」。
// 卡片贴着输入框（项目聊天室的，或首页小区总管的）；输入框不在眼前（比如正在看大纲），就停在窗口底部正中。
// 页面只能回答主进程正在等的那一问，而且主进程只认紧跟真人点击/按键的回答（这里的 click() 没用）。

(function () {
  const api = window.superAgent;
  if (!api || typeof api.onAsks !== 'function') return;

  const LEVEL_WORDS = { red: '红线 · 每次都问', ask: '请你定夺', info: '告诉你一声' };
  let items = [];
  let shownId = null;
  let open = false;     // the detail unfolded
  let busy = false;
  let error = '';
  let ticks = new Set();   // a share card (share-offers.js): which of its things go
  let raf = 0;

  const dock = document.createElement('section');
  dock.id = 'ask-dock';
  dock.className = 'ask-dock';
  dock.hidden = true;
  dock.setAttribute('aria-live', 'assertive');
  dock.setAttribute('aria-label', '等你点头的事');
  document.body.append(dock);

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  // the detail's first lines stay visible; the rest unfolds
  const SHORT_LINES = 2;
  function detailNode(text) {
    const lines = String(text || '').split('\n');
    const long = lines.length > SHORT_LINES || text.length > 140;
    const box = el('div', 'ask-detail' + (long && !open ? ' is-short' : ''));
    box.textContent = long && !open ? text.replace(/\n{2,}/g, '\n') : text;
    return { box, long };
  }

  function render() {
    const it = items[0];
    if (!it) {
      if (!dock.hidden) {
        dock.classList.add('is-leaving');
        setTimeout(() => { if (!items.length) { dock.hidden = true; dock.classList.remove('is-leaving'); dock.replaceChildren(); } }, 260);
      }
      shownId = null;
      stopPlacing();
      return;
    }
    const fresh = it.id !== shownId;
    if (fresh) { open = false; error = ''; busy = false; ticks = new Set((it.share?.items || []).flatMap((x, i) => (x.held ? [] : [i]))); }
    shownId = it.id;
    dock.hidden = false;
    dock.classList.remove('is-leaving');
    dock.dataset.level = it.level;

    const card = el('article', 'ask-card' + (fresh ? ' is-fresh' : ''));
    card.dataset.id = it.id;
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-label', it.message);

    const head = el('header', 'ask-head');
    head.append(el('span', 'ask-seal', it.share ? '享' : it.level === 'red' ? '红' : '准'), el('span', 'ask-kicker', it.share ? '分享到愚公' : LEVEL_WORDS[it.level] || LEVEL_WORDS.ask));
    if (items.length > 1) head.append(el('span', 'ask-more', '还有 ' + (items.length - 1) + ' 件'));
    card.append(head);

    card.append(el('h3', 'ask-title', it.message));
    if (it.share) card.append(window.ShareCard.list(it.share, ticks, { open, onTick: () => window.ShareCard.refresh(card.querySelector('.ask-btn.is-main'), it.buttons[it.buttons.findIndex((_, i) => i !== it.cancelId)], it.share, ticks) }));
    else if (it.detail) {
      const { box, long } = detailNode(it.detail);
      card.append(box);
      if (long) {
        const more = el('button', 'ask-unfold link', open ? '收起细节' : '展开细节');
        more.type = 'button';
        more.setAttribute('aria-expanded', String(open));
        more.addEventListener('click', () => { open = !open; render(); });
        card.append(more);
      }
    }

    const row = el('div', 'ask-actions');
    // the way out sits on the left and quiet; the first other choice is the main one
    const order = [it.cancelId, ...it.buttons.map((_, i) => i).filter(i => i !== it.cancelId)];
    const main = order[1] ?? -1;
    for (const i of order) {
      if (it.share && i === main) {
        const see = el('button', 'ask-btn', open ? '收起内容' : '看看内容');
        see.type = 'button';
        see.setAttribute('aria-expanded', String(open));
        see.addEventListener('click', () => { open = !open; render(); });
        row.append(see);
      }
      const b = el('button', 'ask-btn' + (order.length === 1 || i === main ? ' is-main' : i === it.cancelId ? ' is-quiet' : ''), it.share && i === main ? window.ShareCard.go(it.buttons[i], it.share, ticks) : it.buttons[i]);
      b.type = 'button';
      b.dataset.index = String(i);
      b.disabled = busy || Boolean(it.share && i === main && !ticks.size);
      b.addEventListener('click', () => choose(it, i, b));
      row.append(b);
    }
    card.append(row);
    if (error) card.append(el('div', 'ask-error', error));
    dock.replaceChildren(card);
    startPlacing();
  }

  async function choose(it, index, button) {
    if (busy) return;
    busy = true;
    error = '';
    for (const b of dock.querySelectorAll('.ask-btn')) b.disabled = true;
    button.classList.add('is-picked');
    try {
      await api.askAnswer(it.id, index, it.share ? [...ticks] : null);
      dock.querySelector('.ask-card')?.classList.add('is-done');
    } catch (e) {
      busy = false;
      error = String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      render();
    }
  }

  // where the card stands: on top of the chat box when it is on screen, else at the bottom of the window
  // A modal window of the page (专家公寓) makes everything outside it unreachable: the card moves in, onto the top layer, and back out.
  function settle() {
    const modal = [...document.querySelectorAll('dialog[open]')].filter(d => d.matches(':modal')).at(-1) || null;
    const host = modal || document.body;
    if (dock.parentNode === host) return;
    if (dock.matches(':popover-open')) dock.hidePopover();
    host.append(dock);
    if (modal) { dock.setAttribute('popover', 'manual'); dock.showPopover(); } else dock.removeAttribute('popover');
  }
  function place() {
    raf = 0;
    if (dock.hidden) return;
    settle();
    // the project's chat box, or the home page's (小区总管)
    const box = ['composer', 'assistant-form'].map(id => document.getElementById(id)).find(n => n && n.offsetParent !== null && !dock.hasAttribute('popover'));
    const r = box ? box.getBoundingClientRect() : null;
    if (r && r.width > 200 && r.bottom > 0 && r.top < window.innerHeight) {
      dock.style.left = Math.round(r.left) + 'px';
      dock.style.width = Math.round(r.width) + 'px';
      dock.style.bottom = Math.round(window.innerHeight - r.top + 8) + 'px';
      dock.classList.remove('is-floating');
    } else {
      const w = Math.min(640, window.innerWidth * 0.92);
      dock.style.left = Math.round((window.innerWidth - w) / 2) + 'px';
      dock.style.width = Math.round(w) + 'px';
      dock.style.bottom = '24px';
      dock.classList.add('is-floating');
    }
    raf = requestAnimationFrame(place);
  }
  function startPlacing() { if (!raf) place(); }
  function stopPlacing() { if (raf) cancelAnimationFrame(raf); raf = 0; }

  function take(list) {
    items = Array.isArray(list) ? list.slice() : [];
    if (shownId && !items.some(i => i.id === shownId)) busy = false;
    render();
  }

  api.onAsks(take);
  api.askReady().then(take, () => {});
})();
