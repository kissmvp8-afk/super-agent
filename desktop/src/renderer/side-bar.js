'use strict';
// 左栏 (2026-12-29)：一条窄条管去哪儿，旁边一栏只列当前这一类。用户 12-28 选了「甲 目录」（等你的字最大，写出在等什么；在做的居中；
// 其余只留名字；进度停上去才展开），12-29 看过能点的样板后选「甲加窄条」。样子在 side-bar.css。
//
//   SideBar.mount({ root, panes, onOpenProject, onMore, dress }) → { frame, projects, rowOf }
//     panes          { works | memory | set: 那一页自己的目录节点 }：左栏展开时借到这一栏里，收起时还回那一页，页面上从来不缺目录，也不会有两份
//     onOpenProject  点了一个项目（folder）
//     onMore         窄条上「+n」：把项目列表打开
//     dress          (li, 项目) 给一行加「⋯」和右键菜单 (project-shelf.js)
//   frame({ pane, open, docked })  此刻是哪一类；这一栏开没开；docked = 占自己的位置（否则盖在页面上）
//   projects(views, tail)          画项目。view: { folder, name, kind: 'ask'|'work'|'rest', line, words, title, ring, waits, floors: [{ name, part }], sum, eta, on, off, error, p }
//
// 等你的和在做的不许漏看：列表不在眼前（收起了，或正看着作品、Memory、设置）时，它们站到窄条上；列表一回来就撤下，同一件事不画两遍。
(() => {
  const TITLE = { home: '项目', works: '作品', memory: 'Memory', set: '设置' }, SEAT = { home: 'nav-home', works: 'nav-works', memory: 'nav-memory', set: 'settings-button' };
  const CHIPS = 5, CHIP_H = 46;   // 最多站几个；一格多高（和 side-bar.css 的 .rail-chip 一致）
  // 站得下几个就站几个；站不下时最后一格留给「+n」
  function seatsFor(count, room) {
    const max = Math.max(0, Math.min(CHIPS, room));
    return count <= max ? count : Math.max(0, max - 1);
  }
  const initial = name => ([...String(name || '').trim()][0] || '·').toUpperCase();
  // 做到哪：每层一段，正在做的那层按做完几件填
  const partOf = stop => (stop.state === 'done' ? 1 : stop.state === 'todo' || !stop.rooms?.length ? 0 : stop.rooms.filter(r => r.done).length / stop.rooms.length);

  if (typeof document === 'undefined') { module.exports = { seatsFor, initial, partOf, CHIPS }; return; }

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const go = (n, frames, o) => window.Motion.animate(n, frames, o);

  function mount({ root, panes, onOpenProject, onMore, dress }) {
    const at = sel => root.querySelector(sel);
    const rail = at('.side-rail'), panel = at('.side-panel'), title = at('.side-title'), add = at('#projects-choose'), live = at('.rail-live');
    const home = at('.side-pane[data-pane="home"]'), other = at('.side-pane[data-pane="other"]'), scroller = at('.projects-scroll'), list = at('.projects-list');
    const railGround = el('i', 'side-ground'), ground = el('i', 'side-ground'), tell = el('p', 'side-tell');
    for (const g of [railGround, ground]) g.setAttribute('aria-hidden', 'true');
    tell.setAttribute('aria-hidden', 'true');   // 每一行的 aria-label 里已经有这句
    rail.prepend(railGround); scroller.prepend(ground); scroller.append(tell);
    const homes = new Map();   // 目录节点原来在哪一页的哪个位置
    for (const [pane, node] of Object.entries(panes)) { const mark = document.createComment(pane); node.before(mark); homes.set(pane, { node, mark }); }
    let views = [], now = { pane: 'home', open: true, docked: true }, told = null;
    const listed = () => now.open && shownPane() === 'home';
    const shownPane = () => (now.docked && now.open ? now.pane : 'home');   // 盖在页面上的那一栏只列项目：别的几页各带着自己的目录
    const rowOf = folder => [...list.querySelectorAll('.project-row')].find(li => li.dataset.folder === folder);

    // 浅底滑到选中的那一格；jump：跟着正在长高的那一行走，不另外放动画
    function settle(g, box, target, jump = false) {
      const on = Boolean(target && target.offsetHeight);
      g.classList.toggle('jump', jump || !g.classList.contains('on'));
      g.classList.toggle('on', on);
      if (!on) return;
      const b = box.getBoundingClientRect(), r = target.getBoundingClientRect();
      Object.assign(g.style, { left: r.left - b.left + box.scrollLeft + 'px', top: r.top - b.top + box.scrollTop + 'px', width: r.width + 'px', height: r.height + 'px' });
    }
    const chosen = () => list.querySelector('.project-row.on > .project-open');
    const grown = new ResizeObserver(() => settle(ground, scroller, chosen(), true));

    // ---- 窄条中段：列表不在眼前时，等你的和在做的站在这里 ----
    const chips = new Map();
    function drawChips(from = null) {
      const all = listed() ? [] : [...views.filter(v => v.kind === 'ask'), ...views.filter(v => v.kind === 'work')];
      const n = seatsFor(all.length, Math.floor((live.clientHeight - 9) / CHIP_H)), show = all.slice(0, n), was = new Map([...chips].map(([k, c]) => [k, c.getBoundingClientRect().top]));
      live.classList.toggle('has', all.length > 0);
      for (const [folder, c] of chips) if (!show.some(v => v.folder === folder)) { chips.delete(folder); c.remove(); }
      live.querySelector('.rail-more')?.remove();
      show.forEach((v, i) => {
        let c = chips.get(v.folder);
        const fresh = !c, before = c?.dataset.kind;
        if (fresh) {
          c = el('button', 'rail-chip');
          c.type = 'button';
          c.dataset.chip = v.folder;
          c.append(el('b'));
          c.addEventListener('click', () => onOpenProject(v.folder));
          chips.set(v.folder, c);
        }
        c.dataset.kind = v.kind;
        c.firstChild.textContent = initial(v.name);
        c.title = v.name + '\n' + v.line;
        c.setAttribute('aria-label', v.name + '，' + v.words);
        c.classList.toggle('here', v.on && now.pane === 'home');
        if (live.children[i] !== c) live.insertBefore(c, live.children[i] || null);
        if (fresh) {
          const r = c.getBoundingClientRect(), a = from?.get(v.folder);   // 从它刚才那一行飞过来
          if (a) go(c, [{ opacity: 0, translate: a.x - r.left + 'px ' + (a.y - r.top - 8) + 'px' }, { opacity: 1, offset: .3 }, { opacity: 1, translate: '0 0' }], { duration: 'slow', easing: 'out', delay: i * 40, fill: 'backwards' });
          else go(c, [{ opacity: 0, scale: .5 }, { opacity: 1, scale: 1 }], { duration: 'base', easing: 'out' });
        } else {
          const dy = was.get(v.folder) - c.getBoundingClientRect().top;
          if (Math.abs(dy) > 1) go(c, [{ translate: '0 ' + dy + 'px' }, { translate: '0 0' }], { duration: 'slow', easing: 'out' });
          if (before !== v.kind) go(c.firstChild, [{ scale: .6 }, { scale: 1.14 }, { scale: 1 }], { duration: 'slow', easing: 'out' });
        }
      });
      const rest = all.length - show.length;
      if (rest > 0) {
        const more = el('button', 'rail-more', '+' + rest);
        more.type = 'button';
        more.title = '还有 ' + rest + ' 个项目等你或在做，打开项目列表';
        more.setAttribute('aria-label', more.title);
        more.addEventListener('click', onMore);
        live.append(more);
      }
    }
    new ResizeObserver(() => { drawChips(); settle(railGround, rail, at('#' + SEAT[now.pane]), true); }).observe(live);

    // ---- 项目 ----
    const places = () => new Map([...list.querySelectorAll('.project-row')].filter(li => li.offsetHeight).map(li => {
      const name = li.querySelector('.project-name'), r = name.getBoundingClientRect();
      return [li.dataset.folder, { x: r.left, y: r.top, size: parseFloat(getComputedStyle(name).fontSize) }];
    }));
    // 一句话换成另一句：旧的往上走，新的从下面上来
    function say(line, words) {
      const old = line.lastElementChild;
      if (old?.textContent === words) return;
      const next = el('span', '', words);
      line.replaceChildren(next);
      if (old && line.isConnected) go(next, [{ opacity: 0, translate: '0 70%' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' });
    }
    function row(v) {
      const li = el('li', 'project-row k-' + v.kind + (v.on ? ' on' : '')), open = el('button', 'project-open'), top = el('span', 'project-top'), line = el('span', 'project-line');
      li.dataset.folder = v.folder;
      open.type = 'button';
      open.disabled = Boolean(v.off);
      if (v.on) open.setAttribute('aria-current', 'page');
      top.append(el('span', 'project-name', v.name));
      let doing = v.words;
      const label = () => {
        open.title = [v.folder, doing, v.eta].filter(Boolean).join('\n');
        open.setAttribute('aria-label', v.name + '，' + doing);
      };
      if (v.ring) {   // 谁在做、此刻在做哪一类事 (doing-ring.js)；它说的话就是这一行的话
        const ring = window.DoingRing.make({ folder: v.folder, state: v.ring, onWords: words => {
          doing = v.kind === 'work' ? words : v.words + '，' + words;
          if (v.kind === 'work') { v.line = v.words = words; say(line, words); const c = chips.get(v.folder); if (c) { c.title = v.name + '\n' + words; c.setAttribute('aria-label', v.name + '，' + words); } }
          label();
        } });
        ring.classList.add('project-state');
        if (v.kind === 'work') ring.classList.add('work', 'project-busy');
        top.append(ring);
      }
      if (v.waits > 1) { const n = el('span', 'project-count', String(v.waits)); n.title = v.waits + ' 件等你处理'; top.append(n); }
      open.append(top);
      if (v.kind !== 'rest') {
        if (!line.firstChild) say(line, v.line);
        open.append(line);
        if (v.floors.length) {
          const how = el('span', 'project-how'), box = el('span'), parts = el('span', 'project-parts'), current = v.floors.findIndex(f => f.part < 1);
          v.floors.forEach((f, i) => {
            const part = el('span', 'project-part' + (i === current ? ' at' : ''), f.name), bar = el('i');
            bar.style.setProperty('--part', f.part);
            bar.style.setProperty('--i', i);
            part.prepend(bar);
            parts.append(part);
          });
          box.append(parts, el('span', 'project-sum', v.sum));
          how.append(box);
          open.append(how);
        }
      } else {
        const show = on => () => { told = on ? v.folder : null; tellOf(); };
        li.addEventListener('pointerenter', show(true)); li.addEventListener('pointerleave', show(false));
        open.addEventListener('focus', show(true)); open.addEventListener('blur', show(false));
      }
      label();
      open.addEventListener('click', () => onOpenProject(v.folder));
      li.append(open);
      dress(li, v.p);
      if (v.error) li.append(el('span', 'error', v.error));
      return li;
    }
    function tellOf() {
      const v = told && views.find(x => x.folder === told && x.kind === 'rest');
      if (v) tell.textContent = v.name + '：' + [v.words, v.sum].filter(Boolean).join('，');
      tell.classList.toggle('in', Boolean(v));
    }
    function projects(next, tail = []) {
      const was = places(), first = !views.length, kinds = new Map(views.map(v => [v.folder, v.kind]));
      views = ['ask', 'work', 'rest'].flatMap(k => next.filter(v => v.kind === k));
      list.replaceChildren(...views.map(row), ...tail);
      grown.disconnect();
      const sel = chosen();
      if (sel) grown.observe(sel);
      if (!first && listed()) for (const v of views) {
        const li = rowOf(v.folder), name = li?.querySelector('.project-name'), a = was.get(v.folder);
        if (!name?.offsetHeight) continue;
        if (!a) { if (was.size && !kinds.has(v.folder)) go(li, [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' }); continue; }
        const r = name.getBoundingClientRect(), dx = a.x - r.left, dy = a.y - r.top, k = a.size / parseFloat(getComputedStyle(name).fontSize);
        if (Math.abs(dx) + Math.abs(dy) < 2 && Math.abs(k - 1) < .02) continue;
        li.style.transformOrigin = '0 0';
        go(li, [{ translate: dx + 'px ' + dy + 'px', scale: String(k) }, { translate: '0 0', scale: '1' }], { duration: 'slow', easing: 'out' });
      }
      settle(ground, scroller, sel);
      tellOf();
      drawChips();
    }

    // ---- 哪一类、开没开 ----
    function frame(next) {
      const before = shownPane(), wasListed = listed(), from = wasListed ? places() : null, opened = next.open && !now.open;
      now = next;
      const pane = shownPane();
      root.classList.toggle('floating', !now.docked);
      panel.hidden = !now.open;
      title.textContent = TITLE[pane];
      add.hidden = pane !== 'home';
      home.hidden = pane !== 'home';
      other.hidden = pane === 'home';
      for (const [key, { node, mark }] of homes) {
        const here = key === pane;
        if (here && node.parentNode !== other) other.replaceChildren(node);
        else if (!here && node.parentNode === other) mark.after(node);
      }
      for (const [key, id] of Object.entries(SEAT)) at('#' + id).classList.toggle('here', key === now.pane);
      settle(railGround, rail, at('#' + SEAT[now.pane]));
      if (pane !== before && now.open && !opened) go(pane === 'home' ? home : other, [{ opacity: 0, translate: '-8px 0' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' });
      if (listed() !== wasListed) settle(ground, scroller, chosen());
      drawChips(from);
    }
    return { frame, projects, rowOf, get listed() { return listed(); } };
  }
  window.SideBar = { mount, partOf };
})();
