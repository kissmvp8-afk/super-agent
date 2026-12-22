// 折页（经折装，2026-12-22 用户选的「A 折页」）：一件事从头到尾是一本折子，几折一眼看全：正在看的一折展开，别的收成窄窄一条竖排的折脊，
// 走到哪一折自己翻过去，盖过章的折脊上留着印（seal.js）。需求页五折（需求 / 大纲 / 动工 / 验收 / 成品），研究页一轮一折。
// One generic book: the caller owns what is on the pages, the book only turns them. Pages keep one fixed width while the leaves open and
// close, so nothing on them reflows during a turn; a closed page is out of sight and out of the tab order.
(() => {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const calm = () => (window.Motion ? window.Motion.calm() : window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // where the book stands: the user's own pick holds until the work moves to another leaf; while something is being typed on the open leaf
  // it does not turn by itself, the leaf waiting for the user gets a dot on its spine instead
  function settle({ natural, was, picked, typing }) {
    if (picked && natural === was) return picked;
    if (typing) return null;
    return natural;
  }

  function mount(host, { onTurn = () => {} } = {}) {
    host.classList.add('fold-book');
    const leaves = new Map();   // key -> { node, spine, page, sum, sig }
    let open = null, natural = null, picked = null, later = 0;
    function dress(node) {
      const key = node.dataset.fold, name = node.dataset.name || '';
      const page = node.querySelector(':scope > .leaf-page') || node.appendChild(el('div', 'leaf-page'));
      const spine = el('button', 'leaf-spine');
      spine.type = 'button';
      const sum = el('span', 'leaf-sum');
      spine.append(el('b', 'leaf-name', name), sum);
      spine.setAttribute('aria-label', name);
      spine.setAttribute('aria-expanded', 'false');
      spine.addEventListener('click', () => turn(key, { user: true }));
      node.classList.add('leaf');
      node.prepend(spine);
      page.inert = true;
      const leaf = { node, spine, page, sum, sig: '' };
      leaves.set(key, leaf);
      return leaf;
    }
    for (const node of host.querySelectorAll(':scope > [data-fold]')) dress(node);
    // the page is as wide as the book less the other spines: measured once per size, not once per frame of a turn
    function measure() {
      const spine = parseFloat(getComputedStyle(host).getPropertyValue('--spine')) || 80;
      const count = [...leaves.values()].filter(l => !l.node.hidden).length;
      if (host.clientWidth) host.style.setProperty('--page', Math.max(240, host.clientWidth - spine * Math.max(0, count - 1)) + 'px');
    }
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => requestAnimationFrame(() => { host.classList.add('is-measuring'); measure(); requestAnimationFrame(() => host.classList.remove('is-measuring')); })).observe(host);
    function turn(key, { user = false } = {}) {
      const leaf = leaves.get(key);
      if (!leaf || leaf.node.hidden || leaf.spine.disabled) return;
      clearTimeout(later); later = 0;
      if (user) picked = key;
      if (key === open) return;
      const hadFocus = user && open && document.activeElement === leaf.spine;
      open = key;
      for (const [k, l] of leaves) {
        const on = k === key;
        l.node.classList.toggle('is-open', on);
        l.page.inert = !on;
        l.spine.setAttribute('aria-expanded', String(on));
        l.spine.tabIndex = on ? -1 : 0;
      }
      if (hadFocus) { leaf.page.tabIndex = -1; leaf.page.focus({ preventScroll: true }); }
      onTurn(key, user);
    }
    const typing = () => { const a = document.activeElement, l = leaves.get(open); return Boolean(a && l && l.page.contains(a) && a.matches('textarea, input, select') && (a.value || '').trim()); };
    return {
      page: key => leaves.get(key)?.page || null,
      get open() { return open; },
      turn,
      // where the work itself is; pause: let a seal just pressed be seen before the page turns
      natural(key, { pause = 0 } = {}) {
        const was = natural;
        natural = key;
        const next = settle({ natural: key, was, picked, typing: typing() });
        if (natural !== was) picked = null;
        if (!next || next === open) return;
        clearTimeout(later); later = 0;
        if (pause && open && !calm()) later = setTimeout(() => { later = 0; if (natural === key && !picked) turn(key); }, pause);
        else turn(key);
      },
      reset() { clearTimeout(later); later = 0; natural = null; picked = null; for (const l of leaves.values()) { l.sig = ''; l.page.scrollTop = 0; l.sum.replaceChildren(); } },
      // what a spine says while its leaf is closed: a seal, a bead per part (state words as in moduleKind), one short line; ask: it waits for you
      set(key, { seal = null, pressed = false, beads = null, words = '', ask = false, off = false } = {}) {
        const l = leaves.get(key);
        if (!l) return;
        l.node.classList.toggle('is-off', off);
        l.spine.disabled = off;
        l.node.classList.toggle('is-ask', ask);
        const sig = JSON.stringify([seal, beads, words]);
        if (sig === l.sig) return;
        l.sig = sig;
        const parts = [];
        if (beads && beads.length) {
          const b = el('span', 'leaf-beads');
          for (const kind of beads.slice(0, 9)) b.append(el('i', 'is-' + kind));
          parts.push(b);
        }
        if (words) parts.push(el('span', 'leaf-words', words));
        if (seal && window.Seal) parts.push(window.Seal.make(seal, { pressed }));
        l.sum.replaceChildren(...parts);
        l.spine.setAttribute('aria-label', [l.node.dataset.name, words, seal && window.Seal ? window.Seal.KINDS[seal].say : ''].filter(Boolean).join('，'));
      },
      // a changing set of leaves (研究页：一轮一折): [{ key, name }] in order; a new one unfolds from nothing
      leaves(list) {
        const keep = new Set(list.map(x => x.key));
        for (const [k, l] of leaves) if (!keep.has(k)) { l.node.remove(); leaves.delete(k); if (open === k) open = null; }
        let before = null;
        for (const { key, name } of list) {
          let l = leaves.get(key);
          if (!l) {
            const node = el('section');
            node.dataset.fold = key; node.dataset.name = name;
            l = dress(node);
            if (host.childElementCount && !calm()) { node.classList.add('is-new'); setTimeout(() => node.classList.remove('is-new'), 700); }
          } else if (l.node.dataset.name !== name) { l.node.dataset.name = name; l.spine.querySelector('.leaf-name').textContent = name; l.sig = ''; }
          if (before ? before.nextElementSibling !== l.node : host.firstElementChild !== l.node) { if (before) before.after(l.node); else host.prepend(l.node); }
          before = l.node;
        }
        measure();
      },
      measure,
    };
  }
  const api = { mount, settle };
  if (typeof window !== 'undefined') window.FoldBook = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
