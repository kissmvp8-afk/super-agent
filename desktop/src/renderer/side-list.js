'use strict';
// 左侧栏的项目目录（2026-12-28，用户在三版里选「甲 目录」）：等你的项目名字最大，下面一句问你的话；在做的次之，行尾是「AI 在干什么」的圈，
// 下面一句它此刻的动作；其余的只留名字，连着排成一段。每层进度平时不出现，鼠标停上去（或键盘走到）才展开。
//
//   SideList.mount(aside, list, { open, dress }) → { draw(views, tail), row(folder) }
//     views  一个项目一份：{ folder, name, kind: ask | work | rest, on, missing, error, line, say, note, ring,
//            floors: [{ name, share, state }], done, total, when }，顺序就是显示的顺序（等你、在做、其余）
//     tail   接在最后的几行（project-shelf.js 的「已移除」）
//   SideList.sum(view)    「做了 2 件，共 5 件，预计后天」
//
// 一个项目从头到尾是同一个元素：换了状态是挪过去、变大变小，不是重画，圈也接着转。选中和悬停各是一块浅底，在各行之间滑（glide）。
(() => {
  const PEEK = 110, UNPEEK = 160;   // how long the pointer rests on a row before it unfolds, and is gone before it folds

  const sum = v => (v.total ? '做了 ' + v.done + ' 件，共 ' + v.total + ' 件' : '') + (v.when ? (v.total ? '，' : '') + v.when : '');
  // the floor a project is on now: the one waiting for you, else the first that is not done
  const at = floors => { const ask = floors.findIndex(f => f.state === 'ask'); return ask >= 0 ? ask : floors.findIndex(f => f.state !== 'done'); };

  if (typeof document === 'undefined') { module.exports = { sum, at }; return; }

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const M = window.Motion;

  // One line of words becomes another: the old one leaves upwards, the new one comes from below
  function roll(box, text) {
    const old = box.lastElementChild;
    if (old?.textContent === text) return;
    const now = el('span', null, text);
    box.replaceChildren(...(old ? [old] : []), now);
    if (!old) return;
    old.style.position = 'absolute';
    const gone = M.animate(old, [{ translate: '0 0', opacity: 1 }, { translate: '0 -80%', opacity: 0 }], { duration: 'exit', easing: 'glide', fill: 'forwards' });
    if (gone) gone.finished.finally(() => old.remove()); else old.remove();
    M.animate(now, [{ translate: '0 80%', opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: 'slow', easing: 'glide' });
  }

  // The name in two parts: folded to a spine (motion.css .slim) only its first character is left standing, where it stood
  function nameOf(name) {
    const n = el('span', 'project-name'), all = [...name];
    n.append(el('span', 'pl-first', all[0] || ''), el('span', 'pl-rest', all.slice(1).join('')));
    return n;
  }

  // A pale ground behind one element, which goes over to the next one. It is followed frame by frame, so it also keeps up with a row
  // that is growing or on its way somewhere else.
  function glide(aside, list, cls, find) {
    const g = el('i', 'pl-glide ' + cls);
    g.setAttribute('aria-hidden', 'true');
    aside.prepend(g);
    let now = null, frame = 0, last = 0, until = 0;
    function goal() {
      const n = find();
      if (!n?.isConnected) return null;
      const a = n.getBoundingClientRect(), b = aside.getBoundingClientRect();
      if (!a.width) return null;
      let top = a.top, bottom = a.bottom;
      if (list.contains(n)) { const c = list.getBoundingClientRect(); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom); }   // scrolled out of sight
      if (bottom - top < 2) return null;
      const spare = n.matches('.k-rest:not(:hover, .menu-open)') ? parseFloat(getComputedStyle(n).getPropertyValue('--pl-spare')) || 0 : 0;   // the place kept for 「⋯」
      return [a.left - b.left, top - b.top, Math.min(a.width - spare, b.right - a.left - 10), bottom - top];
    }
    function step(time) {
      frame = 0;
      const to = goal();
      if (!to) { g.style.opacity = 0; now = null; return; }
      const part = M.calm() || !now ? 1 : 1 - Math.exp(-Math.min(40, time - last || 16) / 62);
      last = time;
      now = now ? now.map((v, i) => v + (to[i] - v) * part) : to;
      g.style.opacity = 1;
      g.style.width = now[2] + 'px';
      g.style.height = now[3] + 'px';
      g.style.transform = 'translate(' + now[0] + 'px,' + now[1] + 'px)';
      if (performance.now() < until || to.some((v, i) => Math.abs(v - now[i]) > .2)) frame = requestAnimationFrame(step);
    }
    return () => {
      until = performance.now() + M.ms('slow', 2);
      if (!frame) { last = performance.now(); frame = requestAnimationFrame(step); }
    };
  }

  function mount(aside, list, { open, dress }) {
    const rows = new Map();   // folder → its row, for as long as the project is on the list
    const gap = el('li', 'pl-gap'), tell = el('li', 'pl-tell');
    for (const n of [gap, tell]) n.setAttribute('aria-hidden', 'true');
    let peeked = null, over = null, wait = 0, drawn = false;

    const chosen = () => aside.querySelector('.side-foot .nav-item.on') || aside.querySelector('.side-head .nav-item.on') || list.querySelector('.project-row.on');
    const goOn = glide(aside, list, 'on', chosen);
    const goOver = glide(aside, list, 'over', () => (over && over !== chosen() ? over : null));
    const go = () => { goOn(); goOver(); };

    function peek(row) {
      if (peeked === row) return;
      peeked?.li.classList.remove('peek');
      peeked = row;
      row?.li.classList.add('peek');
      say();
      go();
    }
    function say() {
      const v = peeked?.view, words = v?.kind === 'rest' ? [v.line, v.total > 1 ? '共 ' + v.total + ' 件' : '', v.when].filter(Boolean).join('，') : '';
      tell.classList.toggle('in', Boolean(words));
      if (words) tell.textContent = words;
    }
    const later = (row, ms) => { clearTimeout(wait); wait = setTimeout(() => peek(row), ms); };
    // what the pointer is on: a project, or one of the words above and under the list
    aside.addEventListener('pointerover', e => {
      const n = e.target.closest('.project-row, .nav-item');
      if (n === over) return;
      over = n;
      goOver();
      const row = n && rows.get(n.dataset.folder);
      later(row || null, row ? PEEK : UNPEEK);
    });
    aside.addEventListener('pointerleave', () => { over = null; goOver(); later(null, UNPEEK); });
    list.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) later(rows.get(e.target.closest('.project-row')?.dataset.folder) || null, PEEK); });
    list.addEventListener('focusout', () => { if (!over) later(null, UNPEEK); });
    list.addEventListener('scroll', go, { passive: true });
    new ResizeObserver(go).observe(aside);
    new ResizeObserver(go).observe(list);
    const seen = new MutationObserver(go);   // 首页, 作品, Memory and 设置 are marked by their own pages
    for (const n of aside.querySelectorAll('.nav-item')) seen.observe(n, { attributes: true, attributeFilter: ['class'] });

    function make(v) {
      const li = el('li'), button = el('button', 'project-open'), top = el('span', 'project-top'), line = el('span', 'pl-line');
      const more = el('span', 'pl-more'), inner = el('span', 'pl-more-in'), bars = el('span', 'pl-floors'), total = el('span', 'pl-sum');
      const name = nameOf(v.name);
      li.dataset.folder = v.folder;
      button.type = 'button';
      top.append(name);
      inner.append(bars, total);
      more.append(inner);
      more.setAttribute('aria-hidden', 'true');
      button.append(top, line, more);
      button.addEventListener('click', () => open(v.folder));
      li.append(button);
      dress(li, v);
      return { li, button, top, name, line, bars, total, ring: null, ringState: null, doing: '', view: v, named: v.name };
    }

    function words(row) {
      const v = row.view, doing = row.doing;
      // at work it is the AI's own step; before any is heard of, where the project is
      roll(row.line, v.kind === 'work' && doing && doing !== '在干活' ? doing : v.line);
      const said = v.kind === 'work' && doing ? doing : v.say + (v.ring && v.kind !== 'work' && doing ? '，' + doing : '');
      row.button.title = [v.folder, said, v.note].filter(Boolean).join('\n');
      row.button.setAttribute('aria-label', v.name + '，' + said);
    }

    function fill(row, v) {
      const { li, button, bars } = row;
      row.view = v;
      for (const k of ['ask', 'work', 'rest']) li.classList.toggle('k-' + k, v.kind === k);
      li.classList.add('project-row');
      li.classList.toggle('on', v.on);
      li.classList.toggle('missing', v.missing);
      button.disabled = v.missing;
      if (v.on) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
      if (row.ringState !== v.ring) {
        const had = row.ring;
        had?.remove();
        row.ringState = v.ring;
        row.doing = '';
        row.ring = v.ring ? window.DoingRing.make({ folder: v.folder, state: v.ring, onWords: said => { row.doing = said; if (row.ring) words(row); } }) : null;
        if (row.ring) {
          row.ring.classList.add('project-ring');
          if (v.kind === 'work') row.ring.classList.add('project-busy');
          row.top.append(row.ring);
          if (drawn) M.animate(row.ring, [{ opacity: 0, scale: .5 }, { opacity: 1, scale: 1 }], { duration: 'slow', easing: 'glide' });
        }
      }
      words(row);
      while (bars.children.length > v.floors.length) bars.lastElementChild.remove();
      const here = at(v.floors);
      v.floors.forEach((f, i) => {
        const bar = bars.children[i] || bars.appendChild(el('span', 'pl-floor'));
        if (!bar.firstChild) bar.append(el('i'), el('span'));
        bar.classList.toggle('at', i === here);
        bar.style.setProperty('--share', f.share);
        bar.style.setProperty('--n', i);
        bar.lastChild.textContent = f.name;
      });
      row.total.textContent = sum(v);
      li.querySelector('.error')?.remove();
      if (v.error) li.append(el('span', 'error', v.error));
    }

    const shape = row => { const r = row.name.getBoundingClientRect(); return { x: r.left, y: r.top, size: parseFloat(getComputedStyle(row.name).fontSize), line: row.line.offsetHeight > 0 }; };

    function draw(views, tail = []) {
      const visible = list.getClientRects().length > 0;
      const was = new Map(visible ? [...rows].filter(([, r]) => r.li.isConnected).map(([k, r]) => [k, shape(r)]) : []);
      const next = [], keep = new Set(views.map(v => v.folder));
      for (const [k, r] of rows) if (!keep.has(k)) { if (peeked === r) peeked = null; rows.delete(k); }
      for (const v of views) {
        let row = rows.get(v.folder);
        if (row && row.named !== v.name) { was.delete(v.folder); row = null; }
        if (!row) rows.set(v.folder, row = make(v));
        fill(row, v);
        next.push(row.li);
      }
      const rest = views.findIndex(v => v.kind === 'rest');
      if (rest > 0) next.splice(rest, 0, gap);
      if (rest >= 0) next.push(tell);
      next.push(...tail);
      // only what is out of place is moved: a node taken out and put back starts its animations again and loses the focus
      const focus = list.contains(document.activeElement) ? document.activeElement : null, wanted = new Set(next);
      for (const n of [...list.children]) if (!wanted.has(n)) n.remove();
      let here = list.firstChild;
      for (const n of next) if (n === here) here = here.nextSibling; else list.insertBefore(n, here);
      if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true });
      say();
      if (visible) arrive(was);
      drawn ||= views.length > 0;
      go();
    }

    // A project that changed its place goes there and changes its size on the way; a new one comes up from a little below
    function arrive(was) {
      let n = 0;
      const now = [...rows].map(([k, r]) => { r.move?.cancel(); r.move = null; return [k, r]; }).map(([k, r]) => [k, r, shape(r)]);
      for (const [k, r, b] of now) {
        const a = was.get(k);
        if (!a) {
          M.animate(r.li, [{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }],
            { duration: M.ms('slow', 1.5), easing: 'glide', delay: drawn ? 0 : Math.min(n++, 12) * M.ms('stagger'), fill: 'backwards' });
          continue;
        }
        const dx = a.x - b.x, dy = a.y - b.y, s = a.size / b.size;
        if (Math.abs(dx) + Math.abs(dy) >= 2 || Math.abs(s - 1) > .02)
          r.move = M.animate(r.li, [{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + s + ')' }, { transform: 'none' }], { duration: M.ms('slow', 1.9), easing: 'glide' });
        if (b.line && !a.line) M.animate(r.line, [{ opacity: 0 }, { opacity: 1 }], { duration: 'slow', delay: M.ms('stagger', 3), fill: 'backwards' });
      }
    }
    return { draw, row: folder => rows.get(folder)?.li || null };
  }
  window.SideList = { mount, sum };
})();
