'use strict';
// 灵动岛（2026-12-13 起；2026-12-22 用户选定：平时画实况、就地选、提示全部从这里说、切走时跟到桌面顶上）：顶栏正中一颗墨色胶囊。
//   平时    show(root, items)：正在做的活画成一张小图加一个数，两件并行时右边分出一颗小圆；只画眼前没画着的（isle-figure.js pick）
//   有话说  say(root, …)：全软件的提示都在这里说一句，几句一起来就排队；learned 是 Memory「记下了」，能当场撤掉
//   等你定  ask(root, card, …)：从胶囊里长出一张小卡，点一下就定，收回成一个勾
//   停着的  held(root, items, …)：你说过停下的那件，胶囊里就有一颗「继续」；goButton 是卡片、清单里共用的那颗
//   点开    projects(box, rows)：每个项目一行：进度环、图、数、等你几件
// 这里只管胶囊自己；数据和点击后去哪由 app.js 给。桌面顶上那颗（desk-isle.js）用的是同一份画法。
(function () {
  const F = () => window.IsleFigure;
  const FLASH_MS = 5200, NOTE_MS = 2600, LONG = 30, HURRY_MS = 1500, MAX_WAITING = 6;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  // the capsule changes size as one object: from the outline it had to the one it has now, on the spring in isle.css
  function morph(root, change) {
    const w = root.offsetWidth, h = root.offsetHeight;
    change();
    const W = root.offsetWidth, H = root.offsetHeight;
    if (!w || !W || (w === W && h === H) || !window.Motion) return;
    const css = getComputedStyle(root);
    root.classList.add('morphing');
    const run = window.Motion.animate(root, [{ width: w + 'px', height: h + 'px' }, { width: W + 'px', height: H + 'px' }],
      { duration: parseFloat(css.getPropertyValue('--isle-open')) || 520, easing: css.getPropertyValue('--isle-spring').trim() || 'out' });
    const end = () => { root.classList.remove('morphing'); root.dispatchEvent(new Event('isle-settled')); };
    if (run) run.finished.then(end, end); else end();
  }

  // where the open sheet grows from (isle.css --isle-shut): the capsule's own width, told by the browser after it has laid the page
  // out. Reading it here made the whole page lay itself out in the middle of every redraw (2026-12-23).
  const watched = new WeakSet();
  function watchWidth(root) {
    if (watched.has(root) || typeof ResizeObserver !== 'function') return;
    watched.add(root);
    const keep = w => { if (w && !root.hidden) root.style.setProperty('--isle-w', Math.round(w) + 'px'); };
    new ResizeObserver(list => { if (!root.classList.contains('morphing')) keep(list.at(-1).borderBoxSize[0].inlineSize); }).observe(root, { box: 'border-box' });
    root.addEventListener('isle-settled', () => keep(root.offsetWidth));
  }

  // the capsule shows when any of its parts does
  function sync(root) {
    if (!root) return;
    watchWidth(root);
    const parts = root.querySelectorAll(':scope > .chip, :scope > .isle-live, :scope > .isle-held, :scope > .attention-wrap > .chip, :scope > .hands-wrap');
    const any = root.classList.contains('flaring') || root.classList.contains('has-ask') || [...parts].some(n => !n.hidden);
    root.hidden = !any;
    root.classList.toggle('has-wait', [...root.querySelectorAll('#attention-button')].some(n => !n.hidden));
  }

  // ---- 平时 ----
  function figure(item) {
    const { n, unit } = F().number(item.live), num = el('span', 'isle-num', n);
    if (unit) num.append(el('i', '', unit));
    return [el('span', 'isle-floor', item.level ? item.level + 'F' : ''), F().draw(item.live), num];
  }
  function show(root, items) {
    const box = root?.querySelector('.isle-live'), more = root?.querySelector('.isle-more');
    if (!box) return;
    const sig = JSON.stringify(items.slice(0, 2).map(i => [i.id, i.live, i.need])) + items.length;
    if (box.dataset.sig === sig) return;
    const same = box.dataset.id === (items[0]?.id || '');
    box.dataset.sig = sig;
    box.dataset.id = items[0]?.id || '';
    morph(root, () => {
      box.hidden = !items.length;
      root.classList.toggle('has-live', items.length > 0);
      if (items.length) {
        box.replaceChildren(...figure(items[0]));
        box.classList.toggle('same', same);   // the same work with a new number: the line does not draw itself again
        const what = [items[0].project, items[0].floorName, items[0].live.label].filter(Boolean).join(' · ');
        box.title = what;
        box.setAttribute('aria-label', (items[0].need ? '等你拿主意：' : '正在做：') + what);
      }
      if (more) {
        more.hidden = items.length < 2;
        if (items.length > 1) {
          more.title = items.length === 2 ? [items[1].project, items[1].floorName].join(' · ') : '还有 ' + (items.length - 1) + (items.some(i => i.need) ? ' 件' : ' 件在做');
          more.setAttribute('aria-label', more.title);
          more.replaceChildren(items.length > 2 ? el('span', '', '+' + (items.length - 1)) : F().ring(share(items[1].live), ''));
        }
      }
      sync(root);
    });
  }
  function share(live) {
    if (live.kind === 'cells') return live.done / live.total;
    if (live.kind === 'bars') return live.parts.reduce((a, b) => a + b, 0) / live.parts.length;
    const [first, last, goal] = [live.points[0], live.points.at(-1), live.target ?? null];   // how much of the way to the goal
    return goal === null || first === goal ? .5 : Math.max(.04, Math.min(1, (last - first) / (goal - first)));
  }

  // ---- 继续 (2026-12-24 用户：「尽量让用户在灵动岛就能选择继续，不用再去找卡片」) ----
  const plain = e => String(e?.message || e || '没成，请再试一次').replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
  // One tap: it turns while the app is at it, then a tick; what went wrong is said by the capsule.
  function goButton(label, run, title = '') {
    const b = el('button', 'isle-go');
    b.type = 'button';
    if (title) { b.title = title; b.setAttribute('aria-label', label + '：' + title); }
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="ig-play" d="M8.5 5.8v12.4L18.5 12z"/><circle class="ig-turn" cx="12" cy="12" r="7.5" pathLength="100"/><path class="ig-tick" pathLength="1" d="M6 12.4l4 4 8-8.6"/></svg>';
    b.append(el('span', '', label));
    b.addEventListener('click', async event => {
      event.stopPropagation();
      if (b.classList.contains('busy') || b.classList.contains('done')) return;
      const root = b.closest('.isle');
      b.classList.add('busy');
      b.setAttribute('aria-busy', 'true');
      try { if (await run() === 'done') b.classList.add('done'); }
      catch (e) { say(root, { text: plain(e), tone: 'warn', keep: true }); }
      b.classList.remove('busy');
      b.removeAttribute('aria-busy');
    });
    return b;
  }
  // items: [{ id, name, project }]. onGo() -> 'done' | 'open'; with several it opens the card that asks which.
  function held(root, items, { onGo, onOpen }) {
    const box = root?.querySelector('.isle-held');
    if (!box) return;
    const sig = JSON.stringify(items);
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    morph(root, () => {
      box.hidden = !items.length;
      if (items.length) {
        const words = items.length === 1 ? items[0].name : items.length + ' 件';
        const whole = items.map(i => [i.project, i.name].filter(Boolean).join(' · ')).join('\n');
        const what = el('button', 'isle-held-name');
        what.type = 'button';
        what.title = '停着：' + whole;
        what.setAttribute('aria-label', what.title);
        what.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6.5v11M15 6.5v11"/></svg>';
        what.append(el('span', '', words));
        what.addEventListener('click', onOpen);
        box.replaceChildren(what, goButton('继续', onGo, whole));
      }
      sync(root);
    });
  }
  // several were stopped: one card, which of them goes on. list: [{ request, folder, name, project }]
  const MAX_HELD = 3;
  function heldCard(list) {
    if (list.length < 2) return null;
    const some = list.slice(0, MAX_HELD);
    return { id: 'held:' + list.length + ':' + some.map(x => x.request).join('+'), kind: 'held', question: '停着 ' + list.length + ' 件，接着做哪件？', where: '', projectName: '', why: '', recommended: null,
      options: [...some.map(x => ({ label: x.name, consequence: x.project, act: { do: 'go-on', list: [x] } })),
        { label: '全部继续', consequence: '都从停下的地方接着做', act: { do: 'go-on', list } }] };
  }

  // ---- 有话说: one at a time; what waits hurries the one on screen along ----
  const queue = [];
  let now = null, timer = 0;
  const icons = {
    send: 'M12 19V5.6M6.8 10.6L12 5.4l5.2 5.2',    ok: 'M6 12.4l4 4 8-8.6', warn: 'M12 6v7.5M12 17.4v.2', swap: 'M5 9h13l-3.4-3.4M19 15H6l3.4 3.4', coin: 'M8 6l4 6 4-6M12 12v6.5M8.6 13h6.8', down: 'M12 5v10.4M7.6 11.4L12 15.8l4.4-4.4M6 19h12',
  };
  function say(root, message) {
    const m = typeof message === 'string' ? { text: message } : { ...message };
    m.text = String(m.text || '').trim();
    if (!root || !m.text) return;
    if (now && now.text === m.text) { wait(root, m.ms || lasts(m)); return; }
    if (queue.some(q => q.text === m.text)) return;
    queue.push(m);
    if (queue.length > MAX_WAITING) queue.splice(queue.findIndex(q => !q.keep), 1);
    if (!now) next(root); else wait(root, Math.max(0, (now.keep ? NOTE_MS : HURRY_MS) - (performance.now() - now.at)));
  }
  const lasts = m => m.keep ? FLASH_MS : Math.min(9000, Math.max(NOTE_MS, m.text.length * 110));   // long enough to read
  // the pointer keeps up what can be pressed or takes reading; a short 「接着做了」 leaves although the pointer still rests where 「继续」 was
  const holds = () => Boolean(now && (now.action || now.onOpen || now.text.length > LONG));
  function wait(root, ms) {
    clearTimeout(timer);
    timer = setTimeout(() => (holds() && root.querySelector('.isle-flash').matches(':hover, :focus-within') ? wait(root, HURRY_MS) : next(root)), ms);
  }
  function next(root) {
    clearTimeout(timer);
    if (queue.length && root.classList.contains('has-ask')) { timer = setTimeout(() => next(root), 120); return; }   // a card stands where the words would: said when it folds
    now = queue.shift() || null;
    const flash = root.querySelector('.isle-flash'), words = flash.querySelector('.isle-flash-text'), undo = flash.querySelector('.isle-undo'), pulse = flash.querySelector('.isle-pulse');
    if (now) root.hidden = false;
    morph(root, () => {
      root.classList.toggle('flaring', Boolean(now));
      root.classList.toggle('learned', now?.tone === 'learned');
      root.classList.toggle('long', Boolean(now) && now.text.length > LONG);
      undo.hidden = !now?.action;
      undo.classList.remove('busy');
      if (now) {
        flash.dataset.tone = now.tone || 'note';
        words.textContent = now.text;
        words.disabled = !now.onOpen;
        words.onclick = now.onOpen ? () => { const go = now?.onOpen; next(root); go?.(); } : null;
        const icon = icons[now.tone];
        pulse.classList.toggle('is-icon', Boolean(icon));
        pulse.replaceChildren();
        if (icon) pulse.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="' + icon + '"/></svg>';
        if (now.action) { undo.textContent = now.action.label; undo.disabled = false; undo.onclick = async event => { const m = now; undo.classList.add('busy'); await m.action.run(event); if (now === m) next(root); }; }
        flash.classList.remove('in');
        void flash.offsetWidth;
        flash.classList.add('in');
      }
      sync(root);
    });
    if (!now) return;
    now.at = performance.now();
    now.onShow?.();
    wait(root, queue.length && !now.keep ? HURRY_MS : now.ms || lasts(now));
  }
  // something new needs you: said a little longer, and a tap goes to it
  // action: what can be settled from here at once, { label, run }
  const flash = (root, text, onOpen, action = null) => say(root, { text, tone: 'ask', keep: true, onOpen, ...(action ? { action } : {}) });
  // Memory (2026-12-22): something was remembered without a question; one tap takes it back
  function learned(root, text, takeBack) {
    async function run() {
      const undo = root.querySelector('.isle-undo');
      undo.disabled = true;
      try {
        const done = await takeBack();
        queue.unshift({ text: done ? '撤掉了' : '这条记录已变动，请到 Memory 查看', tone: done ? 'ok' : 'warn' });
      } catch {
        queue.unshift({ text: '撤掉时出错，请检查写入权限或磁盘空间', tone: 'warn', keep: true, action: { label: '重试撤掉', run } });
      }
      next(root);
    }
    say(root, { text, tone: 'learned', keep: true, action: { label: '撤掉', run } });
  }

  // ---- 等你定 ----
  // card: pending-cards.js (opens: one of its options already leads to its page). onPick(i, reason) resolves to 'done' | 'asked' | 'reason' | 'open' or throws; only 'done' draws the tick.
  // detail: the whole of it, unfolded at once when it is short or the app itself asks (unfolded). An option with reasons asks why with
  // a second row to tap; 「我自己写」 passes no reason, and the app's own page takes it from there.
  function askCard(card, { live = null, onPick, onLater, onOpen }) {
    const box = el('div', 'isle-card');
    const head = el('div', 'isle-card-head'), words = el('div', 'isle-card-words');
    words.append(el('h3', '', card.question), el('p', '', [card.projectName, card.where].filter(Boolean).join(' · ')));
    const later = el('button', 'isle-later', '稍后');
    later.type = 'button';
    later.addEventListener('click', onLater);
    head.append(words, later);
    box.append(head);
    const fork = F().fork(live, card.options.length, card.recommended);
    if (fork) box.append(fork);
    if (card.detail) box.append(detail(card));
    const row = el('div', 'isle-opts');
    row.style.setProperty('--n', card.options.length === 4 ? 2 : Math.min(3, card.options.length));
    const error = el('p', 'isle-card-error');
    error.setAttribute('role', 'alert');
    async function press(within, b, i, reason) {
      if (within.classList.contains('busy')) return;
      within.classList.add('busy');
      b.classList.add('on');
      error.textContent = '';
      try { if (await onPick(i, reason) !== 'done') { within.classList.remove('busy'); b.classList.remove('on'); } }
      catch (e) { within.classList.remove('busy'); b.classList.remove('on'); error.textContent = plain(e); }
    }
    // why: the options turn into reasons to tap, and back
    function askWhy(o, i) {
      if (row.classList.contains('busy')) return;
      const why = el('div', 'isle-reasons'), chips = o.reasons.map((r, n) => {
        const b = el('button', 'isle-reason', r);
        b.type = 'button';
        b.addEventListener('click', () => press(why, b, i, n));
        return b;
      });
      const own = el('button', 'isle-reason own', '我自己写'), back = el('button', 'isle-reason own', '返回');
      own.type = back.type = 'button';
      own.addEventListener('click', () => press(why, own, i));
      back.addEventListener('click', () => { error.textContent = ''; box.classList.remove('asking-why'); why.replaceWith(row); });
      why.append(el('small', '', o.label + '：哪里不行？'), ...chips, own, back);
      box.classList.add('asking-why');
      row.replaceWith(why);
      chips[0].focus({ preventScroll: true });
    }
    card.options.forEach((o, i) => {
      const b = el('button', 'isle-opt' + (i === card.recommended ? ' rec' : '') + (card.red && i < card.options.length - 1 ? ' red' : ''));
      b.type = 'button';
      const name = el('b', '', o.label);
      if (i === card.recommended) name.append(el('em', '', '推荐'));
      b.append(name);
      if (o.consequence) b.append(el('small', '', o.consequence));
      b.addEventListener('click', () => (o.reasons?.length ? askWhy(o, i) : press(row, b, i)));
      row.append(b);
    });
    box.append(row);
    if (card.recommended !== null && card.why) box.append(el('p', 'isle-why', card.why));
    if (onOpen && !card.opens && !card.options.some(o => o.act?.do === 'open')) { const go = el('button', 'isle-whole', '看全部'); go.type = 'button'; go.addEventListener('click', onOpen); box.append(go); }
    box.append(error);
    return box;
  }

  // a card that leaves with something gone wrong on it: the capsule says that
  const wrongOf = box => { const text = box.querySelector('.isle-card-error')?.textContent; return text ? { text, tone: 'warn', keep: true } : null; };
  const SHORT = 90;
  function detail(card) {
    const box = el('div', 'isle-detail'), words = el('div', 'isle-detail-words', card.detail), inner = el('div', 'isle-detail-in');
    inner.append(words);
    words.tabIndex = 0;   // long ones scroll, with the keyboard too
    const always = card.unfolded || (card.detail.length <= SHORT && card.detail.split('\n').length <= 3);
    box.classList.toggle('open', Boolean(always));
    if (!always) {
      const see = el('button', 'isle-whole', '看细节');
      see.type = 'button';
      see.setAttribute('aria-expanded', 'false');
      words.inert = true;
      see.addEventListener('click', () => {
        const on = box.classList.toggle('open');
        words.inert = !on;
        see.textContent = on ? '收起细节' : '看细节';
        see.setAttribute('aria-expanded', String(on));
      });
      box.append(see);
    }
    box.append(inner);
    return box;
  }

  // the card goes back into the capsule; what the capsule itself shows returns once the card is out of the way
  let folding = 0;
  function openAsk(root) { clearTimeout(folding); root.classList.add('has-ask'); }
  function closeAsk(root) { clearTimeout(folding); folding = setTimeout(() => { root.classList.remove('has-ask'); sync(root); }, window.Motion?.ms('exit') ?? 200); }

  // ---- 点开 ----
  // a section of the open sheet: a small heading, then one row per thing. row: { label, sub, kind ('work' | 'ask' | 'done' | 'todo' | 'idle'),
  // stopping, go ({ label, run }, a button beside it), tail (a few words at the right), here, share (0..1) + floor for the ring, live for the figure, onOpen }
  function section(box, title, rows) {
    if (!box) return;
    const sheet = box.closest('.attention-pop');   // redrawn while it is open: the rows are already there, so they do not come in again
    box.classList.toggle('still', Boolean(sheet && !sheet.hidden && !box.hidden && box.children.length));
    box.hidden = !rows.length;
    const sig = rows.length && rows.every(r => r.id) ? JSON.stringify(rows) : '';
    if (sig && box._sig === sig && box.children.length) return;   // asked again, nothing new: the rows stay
    box._sig = sig;
    box.replaceChildren(...(title && rows.length ? [el('div', 'isle-sec', title)] : []), ...rows.map(r => {
      const b = el('button', 'isle-row k-' + (r.stopping ? 'stopping' : r.kind || 'work') + (r.here ? ' here' : ''));
      b.type = 'button';
      const dot = el('span', 'isle-row-dot');
      dot.setAttribute('aria-hidden', 'true');
      const words = el('span', 'isle-row-words');
      words.append(el('b', '', r.label), el('small', '', r.sub || ''));
      b.append(Number.isFinite(r.share) ? F().ring(r.share, r.floor || '', r.kind) : dot, words);
      if (Number.isFinite(r.share)) {
        const fig = el('span', 'isle-row-fig');
        if (r.live) { const { n, unit } = F().number(r.live), num = el('span', 'isle-num', n); if (unit) num.append(el('i', '', unit)); fig.append(F().draw(r.live, 'wide'), num); }
        b.append(fig);
      }
      if (r.tail) b.append(el('span', 'isle-row-tail', r.tail));
      if (r.onOpen) b.addEventListener('click', r.onOpen);
      if (!r.go) return b;
      const line = el('div', 'isle-row-line');
      line.append(b, goButton(r.go.label, r.go.run, r.label));
      return line;
    }));
  }
  // what was told to stop and has not ended yet: the one thing about running work that no figure shows
  const working = (box, rows) => section(box, '正在停下', rows.length > 1 ? rows : []);
  // what was told to stop and waits for 「继续」
  const paused = (box, rows) => section(box, '停着的', rows.length > 1 ? rows : []);
  // every project with where it stands, the one open now first
  const projects = (box, rows) => section(box, '', rows);

  const api = { sync, show, say, flash, learned, held, heldCard, goButton, plain, askCard, wrongOf, openAsk, closeAsk, section, working, paused, projects, morph, FLASH_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Isle = api;
})();
