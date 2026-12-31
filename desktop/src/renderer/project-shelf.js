'use strict';
// 左栏里把项目移出列表、放回来 (2026-12-23)，主进程那半是 ../project-shelf.js。
//   ProjectShelf.dress(li, p, { remove, name })   一行项目：右边悬停出现「⋯」，右键也开同一张小菜单
//   ProjectShelf.open(at, p, { remove })           小菜单：从列表移除；它还在干活时菜单原地变成一句问话，点头才停下再移除
//   ProjectShelf.archive = (folder, redact) => …   小菜单第一项「导出项目归档」做的事，由 app.js 给；菜单原地问要哪一种，点了就收起
//   ProjectShelf.section(removed, { open, toggle, restore })   列表最下面折起的「已移除 · N」
//   ProjectShelf.leave(li) / arrive(li)            一行收拢离开 / 展开回来
(function () {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const M = () => window.Motion;
  let menu = null, from = null;

  function close(back = false) {
    if (!menu) return;
    const m = menu, f = from;
    menu = null; from = null;
    f?.setAttribute('aria-expanded', 'false');
    f?.closest('.project-row')?.classList.remove('menu-open');
    m.inert = true;
    const a = M()?.animate(m, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -4px' }], { duration: 'press', easing: 'out', fill: 'forwards' });
    if (a) a.finished.then(() => m.remove(), () => m.remove()); else m.remove();
    if (back) f?.focus({ preventScroll: true });
  }

  function item(cls, title, note, run) {
    const b = el('button', 'shelf-item ' + cls);
    b.type = 'button';
    b.setAttribute('role', 'menuitem');
    b.append(el('span', 'shelf-item-title', title));
    if (note) b.append(el('span', 'shelf-item-note', note));
    b.addEventListener('click', run);
    return b;
  }

  // at: { x, y } of a right click, or null to hang from the row's 「⋯」 button
  function open(button, at, p, { remove }) {
    const again = menu && from === button && !at;
    close();
    if (again) return;
    const m = menu = el('div', 'shelf-menu');
    from = button;
    m.setAttribute('role', 'menu');
    m.setAttribute('aria-label', p.name);
    button.setAttribute('aria-expanded', 'true');
    button.closest('.project-row')?.classList.add('menu-open');
    const error = el('p', 'shelf-error');
    error.setAttribute('role', 'alert');
    async function go(stop) {
      if (m.dataset.busy) return;
      m.dataset.busy = '1'; error.textContent = '';
      m.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try {
        const r = await remove(p.folder, stop);
        if (menu !== m) return;
        if (r?.busy) ask(r.busy); else close();
      } catch (e) {
        if (menu !== m) return;
        error.textContent = String(e?.message || e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');
        m.append(error);
        m.querySelectorAll('button').forEach(b => { b.disabled = false; });
      }
      delete m.dataset.busy;
    }
    // the menu itself becomes the one question: the words, a smaller line under them, and what can be tapped (the last one leaves)
    function turn(title, note, ...answers) {
      const was = m.offsetHeight, words = el('p', 'shelf-ask', title), no = answers.at(-1);
      words.append(el('span', 'shelf-ask-what', note));
      m.replaceChildren(words, ...answers);
      place();
      M()?.animate(m, [{ height: was + 'px' }, { height: m.offsetHeight + 'px' }], { duration: 'base', easing: 'out' });
      for (const [i, n] of [...m.children].entries()) M()?.animate(n, [{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out', delay: i * 40, fill: 'backwards' });
      no.focus({ preventScroll: true });
    }
    const leave = () => item('', '先不了', null, () => close(true));
    // still at work
    const ask = busy => turn('它还在干活', busy.slice(0, 2).join('、') + (busy.length > 2 ? ' 等 ' + busy.length + ' 件' : ''),
      item('go', '停下并移除', '做过的都留着', () => go(true)), leave());
    const pack = redact => () => { close(true); window.ProjectShelf.archive(p.folder, redact); };
    if (window.ProjectShelf.archive) m.append(item('', '导出项目归档', '决定、证据、作品和记忆，断网也能看', () => turn('要哪一种？', '认得出的密钥，两种都会隐藏',
      item('', '原样', '自己留底，本机路径和邮箱都在', pack(false)), item('', '脱敏', '给别人看，路径、邮箱和图片都不带', pack(true)), leave())));
    m.append(item('go', '从列表移除', '文件和 GitHub 仓库都留着', () => go(false)));
    // inside the panel, so that a panel which opens under the pointer (motion.css .slim) stays open while the pointer is in the menu
    const side = button.closest('.side-left') || document.body;
    side.append(m);
    let r = button.getBoundingClientRect();
    function place() {
      if (from?.isConnected) r = from.getBoundingClientRect();   // the list may have been drawn again since: `from` is the button that stands there now
      const w = m.offsetWidth, h = m.offsetHeight;
      const x = at ? at.x : r.right - 4, y = at ? at.y : r.bottom + 4;
      const up = y + h > innerHeight - 8;
      m.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + 'px';
      m.style.top = Math.max(8, up ? (at ? y : r.top - 4) - h : y) + 'px';
      m.style.transformOrigin = (up ? 'bottom' : 'top') + ' left';
    }
    place();
    side.addEventListener('transitionend', function settle(e) {   // opened while the panel was still sliding out
      if (menu !== m) side.removeEventListener('transitionend', settle); else if (e.target === side) place();
    });
    M()?.animate(m, [{ opacity: 0, scale: .97 }, { opacity: 1, scale: 1 }], { duration: 'fast', easing: 'out' });
    m.querySelector('button').focus({ preventScroll: true });
    m.addEventListener('keydown', e => {
      const all = [...m.querySelectorAll('button:not(:disabled)')], i = all.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); all.at((i + (e.key === 'ArrowDown' ? 1 : -1)) % all.length)?.focus(); }
      else if (e.key === 'Tab') close(true);
    });
  }
  document.addEventListener('pointerdown', e => { if (menu && !menu.contains(e.target) && !from?.contains(e.target)) close(); }, true);
  window.addEventListener('resize', () => close());
  window.addEventListener('blur', () => close());

  function dress(li, p, on) {
    const b = el('button', 'project-more');
    b.type = 'button';
    b.title = '更多';
    b.setAttribute('aria-label', p.name + '：更多');
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-expanded', String(Boolean(menu && from?.dataset.folder === p.folder)));
    b.dataset.folder = p.folder;
    for (let i = 0; i < 3; i++) b.append(el('i'));
    if (menu && from?.dataset.folder === p.folder) { from = b; li.classList.add('menu-open'); }   // the list was drawn again under an open menu
    b.addEventListener('click', () => open(b, null, p, on));
    li.addEventListener('contextmenu', e => {
      e.preventDefault();
      open(b, e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : null, p, on);
    });
    li.append(b);
  }

  function section(removed, { open: shown, toggle, restore }) {
    const rows = [];
    const head = el('li', 'project-group shelf-group'), fold = el('button', 'project-group-head');
    fold.type = 'button';
    fold.setAttribute('aria-expanded', String(shown));
    fold.append(el('span', null, '已移除 · ' + removed.length), el('span', 'project-group-chev', '›'));
    fold.addEventListener('click', toggle);
    head.append(fold);
    rows.push(head);
    if (shown) for (const p of removed) {
      const li = el('li', 'shelf-row'), back = el('button', 'shelf-back', '放回');
      li.dataset.removed = p.folder;
      back.type = 'button';
      back.disabled = p.missing;
      back.title = p.missing ? '它的文件夹现在不在，接回后才能放回' : '放回列表，进度和聊天都在';
      back.setAttribute('aria-label', '放回 ' + p.name);
      back.addEventListener('click', () => { back.disabled = true; Promise.resolve(restore(p.folder)).finally(() => { back.disabled = false; }); });
      const name = el('span', 'shelf-name', p.name);
      name.title = p.folder;
      li.append(name, back);
      rows.push(li);
    }
    return rows;
  }

  // resolves when the row has folded away (at once when motion is reduced)
  function leave(li) {
    if (!li) return Promise.resolve();
    li.style.overflow = 'hidden';
    const a = M()?.animate(li, [{ height: li.offsetHeight + 'px', opacity: 1, translate: '0 0' }, { opacity: 0, translate: '-10px 0', offset: .5 }, { height: '0px', opacity: 0, translate: '-10px 0', marginBlock: '0px' }],
      { duration: 'slow', easing: '', fill: 'forwards' });
    return a ? a.finished.then(() => {}, () => {}) : Promise.resolve();
  }
  function arrive(li) {
    if (!li) return;
    li.scrollIntoView({ block: 'nearest' });
    M()?.animate(li, [{ height: '0px', opacity: 0, overflow: 'hidden' }, { height: li.offsetHeight + 'px', opacity: 1, overflow: 'hidden' }], { duration: 'slow', easing: 'out' });
  }
  window.ProjectShelf = { dress, open, close, section, leave, arrive };
})();
