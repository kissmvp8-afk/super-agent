'use strict';
// 灵动岛（2026-12-13 起；2026-12-22 用户选定：平时画实况、就地选、提示全部从这里说、切走时跟到桌面顶上）：顶栏正中一颗墨色胶囊。
//   平时    show(root, items)：正在做的活画成一张小图加一个数，两件并行时右边分出一颗小圆；只画眼前没画着的（isle-figure.js pick）
//   有话说  say(root, …)：全软件的提示都在这里说一句，几句一起来就排队；learned 是 Memory「记下了」，能当场撤掉
//   等你定  ask(root, card, …)：从胶囊里长出一张小卡，点一下就定，收回成一个勾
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
    const parts = root.querySelectorAll(':scope > .chip, :scope > .isle-live, :scope > .attention-wrap > .chip, :scope > .hands-wrap');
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
  function wait(root, ms) {
    clearTimeout(timer);
    timer = setTimeout(() => (root.querySelector('.isle-flash').matches(':hover, :focus-within') ? wait(root, HURRY_MS) : next(root)), ms);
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
      if (now) {
        flash.dataset.tone = now.tone || 'note';
        words.textContent = now.text;
        words.disabled = !now.onOpen;
        words.onclick = now.onOpen ? () => { const go = now?.onOpen; next(root); go?.(); } : null;
        const icon = icons[now.tone];
        pulse.classList.toggle('is-icon', Boolean(icon));
        pulse.replaceChildren();
        if (icon) pulse.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path pathLength="1" d="' + icon + '"/></svg>';
        if (now.action) { undo.textContent = now.action.label; undo.disabled = false; undo.onclick = async event => { const m = now; await m.action.run(event); if (now === m) next(root); }; }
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
  const flash = (root, text, onOpen) => say(root, { text, tone: 'ask', keep: true, onOpen });
  // Memory (2026-12-22): something was remembered without a question; one tap takes it back
  function learned(root, text, takeBack) {
    const m = { text, tone: 'learned', keep: true, action: { label: '撤掉', run: async () => {
      const undo = root.querySelector('.isle-undo');
      undo.disabled = true;
      let done = false;
      try { done = await takeBack(); } catch { /* said below */ }
      queue.unshift({ text: done ? '撤掉了' : '没能撤掉，可以去 Memory 里忘掉', tone: done ? 'ok' : 'warn' });
      next(root);
    } } };
    say(root, m);
  }

  // ---- 等你定 ----
  // card: pending-cards.js. onPick(i) resolves to 'done' | 'reason' | 'open' or throws; only 'done' draws the tick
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
    const row = el('div', 'isle-opts');
    row.style.setProperty('--n', Math.min(3, card.options.length));
    const error = el('p', 'isle-card-error');
    error.setAttribute('role', 'alert');
    card.options.forEach((o, i) => {
      const b = el('button', 'isle-opt' + (i === card.recommended ? ' rec' : ''));
      b.type = 'button';
      const name = el('b', '', o.label);
      if (i === card.recommended) name.append(el('em', '', '推荐'));
      b.append(name, el('small', '', o.consequence));
      b.addEventListener('click', async () => {
        if (row.classList.contains('busy')) return;
        row.classList.add('busy');
        b.classList.add('on');
        error.textContent = '';
        try { if (await onPick(i) !== 'done') { row.classList.remove('busy'); b.classList.remove('on'); } }
        catch (e) { row.classList.remove('busy'); b.classList.remove('on'); error.textContent = String(e?.message || e || '没能记下，请再试一次').replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''); }
      });
      row.append(b);
    });
    box.append(row);
    if (card.recommended !== null && card.why) box.append(el('p', 'isle-why', card.why));
    if (onOpen) { const go = el('button', 'isle-whole', '看全部'); go.type = 'button'; go.addEventListener('click', onOpen); box.append(go); }
    box.append(error);
    return box;
  }

  // the card goes back into the capsule; what the capsule itself shows returns once the card is out of the way
  let folding = 0;
  function openAsk(root) { clearTimeout(folding); root.classList.add('has-ask'); }
  function closeAsk(root) { clearTimeout(folding); folding = setTimeout(() => { root.classList.remove('has-ask'); sync(root); }, window.Motion?.ms('exit') ?? 200); }

  // ---- 点开 ----
  // a section of the open sheet: a small heading, then one row per thing. row: { label, sub, kind ('work' | 'ask' | 'done' | 'todo' | 'idle'),
  // stopping, tail (a few words at the right), here, share (0..1) + floor for the ring, live for the figure, onOpen }
  function section(box, title, rows) {
    if (!box) return;
    const sheet = box.closest('.attention-pop');   // redrawn while it is open: the rows are already there, so they do not come in again
    box.classList.toggle('still', Boolean(sheet && !sheet.hidden && !box.hidden && box.children.length));
    box.hidden = !rows.length;
    const sig = rows.length && rows.every(r => r.id) ? JSON.stringify(rows) : '';
    if (sig && box._sig === sig && box.children.length) return;   // asked again, nothing new: the rows stay
    box._sig = sig;
    box.replaceChildren(...(rows.length ? [el('div', 'isle-sec', title)] : []), ...rows.map(r => {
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
      return b;
    }));
  }
  // what was told to stop and has not ended yet: the one thing about running work that no figure shows
  const working = (box, rows) => section(box, '正在停下', rows);
  // every project with where it stands, the one open now first
  const projects = (box, rows) => section(box, '全部项目', rows);

  const api = { sync, show, say, flash, learned, askCard, openAsk, closeAsk, section, working, projects, morph, FLASH_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Isle = api;
})();
