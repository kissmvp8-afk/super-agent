'use strict';
// 聊天室随项目类型换风格（2026-12-12 用户：「把 UI 设计得符合项目主题，例如探究性、设计型什么的」「允许华丽一点，不能太过单调」）。
// 四种：探究型 → 实验记录本（lab）、设计型 → 工作室（studio）、开发型 → 蓝图（workshop）、写作型 → 手稿（press）；都不像就保持原样。
// 软件按项目名、各层的目标和有哪几类层自动判断；聊天室头部可以手动换，按项目记在 localStorage `room.theme.<文件夹>`。
// 这里只管判断、记住和头部那一小块（风格按钮 + 每种风格自己的装饰画）；样子全在 room-themes.css，作用范围是 .shell[data-room-theme]
// 下的 main 和「现场」，首页不受影响（app.js 回首页时去掉这个属性）。
(function () {
  const THEMES = [
    { id: 'lab', name: '实验记录本', kind: '探究型' },
    { id: 'studio', name: '工作室', kind: '设计型' },
    { id: 'workshop', name: '蓝图', kind: '开发型' },
    { id: 'press', name: '手稿', kind: '写作型' },
  ];
  const PLAIN = { id: 'plain', name: '原样', kind: '不换风格' };
  const byId = id => THEMES.find(t => t.id === id) || (id === 'plain' ? PLAIN : null);

  // Words that say what kind of project this is. A research project often says 「实验设计」 and a design project 「用户研究」, so no
  // single word decides: the project's own name and goal count three times as much as what the floors are doing, and which floors
  // the building has counts too (a 研究/调研 floor is a strong sign of 探究型). The most-said kind wins; nothing said → plain.
  const WORDS = {
    lab: /论文|研究|实验|调研|探究|假设|课题|数据分析|文献|综述|验证|测量|训练|对照/g,
    studio: /设计|界面|\b(?:ui|ux|logo|figma)\b|品牌|海报|视觉|标志|插画|原型|配色|排版|包装|动效/gi,
    workshop: /开发|代码|程序|\b(?:app|api|cli|bot)\b|应用|网站|网页|工具|脚本|插件|接口|后端|前端|小程序|游戏|机器人|自动化/gi,
    press: /小说|散文|故事|剧本|写作|文章|文案|书稿|稿子|诗|公众号|专栏|演讲稿/g,
  };
  const ORDER = ['lab', 'studio', 'workshop', 'press'];

  // { name, goal, floors } → 'lab' | 'studio' | 'workshop' | 'press' | ''
  function themeOf(project) {
    const floors = ((project && project.floors) || []).filter(f => f && !f.virtual);
    const own = [project && project.name, project && project.goal].filter(Boolean).join(' ');
    const theirs = floors.map(f => f.goal || '').join(' ');
    const score = {};
    for (const id of ORDER) score[id] = 3 * (own.match(WORDS[id]) || []).length + (theirs.match(WORDS[id]) || []).length;
    const has = t => floors.some(f => f.template === t);
    if (has('research') || has('survey')) score.lab += 4;
    if (has('writing')) score.press += 2;
    if (has('build')) score.workshop += 2;
    let best = '', top = 0;
    for (const id of ORDER) if (score[id] > top) { best = id; top = score[id]; }
    return best;
  }

  const key = folder => 'room.theme.' + (folder || '');
  function choice(folder) {
    try { const v = localStorage.getItem(key(folder)); return v && (byId(v) || v === 'auto') ? v : 'auto'; } catch { return 'auto'; }
  }
  function choose(folder, id) {
    try { if (!id || id === 'auto') localStorage.removeItem(key(folder)); else localStorage.setItem(key(folder), id); } catch { /* private mode */ }
  }
  // what this project wears now: the hand-picked one, else the guess ('' = the plain room)
  function resolve(folder, project) {
    const c = choice(folder);
    if (c === 'plain') return '';
    return c === 'auto' ? themeOf(project) : c;
  }

  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  // Each style's own small drawing in the room's head, drawn once when the room opens (room-themes.css animates it):
  //   lab      a measured curve settling towards its target line, with the readings on it
  //   studio   a fan of colour swatches
  //   workshop a ruler with a cursor running along it
  //   press    a pen flourish
  function motif(theme) {
    const box = el('span', 'room-motif m-' + theme);
    box.setAttribute('aria-hidden', 'true');
    if (theme === 'lab') {
      const s = svg('svg', { viewBox: '0 0 240 44', preserveAspectRatio: 'none' });
      s.append(svg('line', { class: 'mt-target', x1: 0, y1: 30, x2: 240, y2: 30, pathLength: 100 }));
      const pts = [[0, 6], [26, 14], [52, 21], [78, 26], [104, 31], [130, 28], [156, 31], [182, 29.5], [208, 30.4], [240, 30]];
      s.append(svg('path', { class: 'mt-curve', pathLength: 100,
        d: 'M' + pts.map(p => p.join(' ')).join(' L') }));
      pts.slice(1, -1).forEach((p, i) => { const c = svg('circle', { class: 'mt-dot', cx: p[0], cy: p[1], r: 2.2 }); c.style.setProperty('--i', i); s.append(c); });
      box.append(s);
    } else if (theme === 'studio') {
      ['--sw-1', '--sw-2', '--sw-3', '--sw-4', '--sw-5'].forEach((v, i) => {
        const chip = el('i', 'mt-swatch');
        chip.style.setProperty('--sw', 'var(' + v + ')');
        chip.style.setProperty('--i', i);
        box.append(chip);
      });
    } else if (theme === 'workshop') {
      const s = svg('svg', { viewBox: '0 0 240 14', preserveAspectRatio: 'none' });
      for (let x = 0; x <= 240; x += 6) s.append(svg('line', { class: x % 60 ? (x % 30 ? 'mt-tick' : 'mt-tick mid') : 'mt-tick big', x1: x, y1: 0, x2: x, y2: x % 60 ? (x % 30 ? 4 : 7) : 11 }));
      box.append(s, el('i', 'mt-cursor'));
    } else if (theme === 'press') {
      const s = svg('svg', { viewBox: '0 0 200 28' });
      s.append(svg('path', { class: 'mt-flourish', pathLength: 100,
        d: 'M4 18 C 30 18, 40 6, 62 10 S 88 24, 100 14 S 118 4, 132 12 S 164 22, 196 14' }));
      s.append(svg('path', { class: 'mt-flourish mt-loop', pathLength: 100, d: 'M100 14 c -6 -8, 8 -12, 6 -2 s -12 6, -6 -12' }));
      box.append(s);
    }
    return box;
  }

  // The conversation's first page, in the style's own words: a lab notebook's label, a studio's mood board, a blueprint's title
  // block, a manuscript's title page. It only says what is true: the project, what it is for, since when, how many entries, which floors.
  // info: { name, goal, floors, count, since (ms) }
  function cover(theme, info) {
    const t = byId(theme);
    if (!t || theme === 'plain') return null;
    const floors = (info.floors || []).filter(f => f && !f.virtual);
    const d = info.since ? new Date(info.since) : new Date();
    const date = d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
    const iso = d.getFullYear() + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0');
    const goal = String(info.goal || '').trim();
    const box = el('div', 'room-cover c-' + theme);
    box.setAttribute('aria-label', t.name + '：' + (info.name || ''));
    const row = (k, v) => { const r = el('div', 'rc-row'); r.append(el('span', 'rc-k', k), el('span', 'rc-v', v)); return r; };
    if (theme === 'lab') {
      box.append(el('div', 'rc-tag', t.name), el('div', 'rc-title', info.name || ''));
      const grid = el('div', 'rc-rows');
      if (goal) grid.append(row('课题', goal));
      grid.append(row('开始', iso), row('记录', (info.count || 0) + ' 条'), row('分层', floors.map(f => f.level + 'F ' + f.name).join('　') || '—'));
      box.append(grid, motif('lab'));
    } else if (theme === 'studio') {
      box.append(el('div', 'rc-title', info.name || ''));
      if (goal) box.append(el('div', 'rc-goal', goal));
      const board = el('div', 'rc-swatches');
      [['--sw-1', '珊瑚'], ['--sw-2', '暖黄'], ['--sw-3', '薄荷'], ['--sw-4', '天蓝'], ['--sw-5', '紫罗兰']].forEach(([v, n], i) => {
        const c = el('span', 'rc-swatch'); c.style.setProperty('--sw', 'var(' + v + ')'); c.style.setProperty('--i', i);
        c.append(el('i'), el('span', null, n)); board.append(c);
      });
      box.append(board);
    } else if (theme === 'workshop') {
      box.append(el('div', 'rc-title', info.name || ''));
      const block = el('div', 'rc-block');
      block.append(row('图号', 'SA-' + String(info.count || 0).padStart(3, '0')), row('日期', iso), row('层', floors.length + ' 层'), row('比例', '1 : 1'));
      if (goal) box.append(el('div', 'rc-goal', goal));
      box.append(block);
    } else if (theme === 'press') {
      box.append(el('div', 'rc-tag', '— ' + t.name + ' —'), el('div', 'rc-title', info.name || ''));
      if (goal) box.append(el('div', 'rc-goal', goal));
      box.append(motif('press'), el('div', 'rc-date', '始于 ' + date + ' · 共 ' + (info.count || 0) + ' 段'));
    }
    return box;
  }

  // The style button in the head: 「实验记录本」 with a small swatch; a tap opens the four styles (and 自动 / 原样).
  // onPick(id, button) — the caller redraws; the button is where the new style spreads from.
  let openMenu = null;
  function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', onKey, true); } }
  function outside(e) { if (openMenu && !openMenu.contains(e.target) && !e.target.closest?.('.room-style')) closeMenu(); }
  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } }
  function button(folder, project, onPick) {
    const now = resolve(folder, project);
    const picked = choice(folder);
    const t = byId(now) || PLAIN;
    const b = el('button', 'room-style');
    b.type = 'button';
    b.setAttribute('aria-haspopup', 'menu');
    b.title = '聊天室风格：' + t.name + (picked === 'auto' ? '（自动）' : '');
    b.setAttribute('aria-label', b.title);
    b.append(el('i', 'room-style-chip s-' + (now || 'plain')), el('span', 'room-style-name', t.name));
    b.addEventListener('click', e => {
      e.stopPropagation();
      if (openMenu) { closeMenu(); return; }
      const guess = byId(themeOf(project)) || PLAIN;
      const menu = el('div', 'room-style-menu');
      menu.setAttribute('role', 'menu');
      menu.append(el('div', 'room-style-head', '按项目类型换风格'));
      const row = (id, name, note) => {
        const on = id === picked;
        const r = el('button', 'room-style-item' + (on ? ' on' : ''));
        r.type = 'button';
        r.setAttribute('role', 'menuitemradio');
        r.setAttribute('aria-checked', String(on));
        r.append(el('i', 'room-style-chip s-' + (id === 'auto' ? (themeOf(project) || 'plain') : id)), el('b', null, name), el('span', null, note));
        r.addEventListener('click', ev => { ev.stopPropagation(); closeMenu(); choose(folder, id); onPick(id, b); });
        return r;
      };
      menu.append(row('auto', '自动', '看着像' + guess.kind + '：' + guess.name));
      for (const x of THEMES) menu.append(row(x.id, x.name, x.kind));
      menu.append(row('plain', PLAIN.name, PLAIN.kind));
      const head = b.closest('.room-head');
      if (head) { menu.style.left = (b.getBoundingClientRect().left - head.getBoundingClientRect().left) + 'px'; head.append(menu); } else b.after(menu);
      openMenu = menu;
      document.addEventListener('pointerdown', outside, true);
      document.addEventListener('keydown', onKey, true);
      menu.querySelector('.on')?.focus();
    });
    return b;
  }

  // Put the style on the page. With `from` (the button just tapped) the new style spreads out from it as a circle, when the
  // browser can and motion is welcome; otherwise it simply changes.
  function apply(theme, from, also) {
    const shell = document.querySelector('.shell');
    if (!shell) return;
    const now = shell.dataset.roomTheme || '';
    const set = () => { if (theme) shell.dataset.roomTheme = theme; else delete shell.dataset.roomTheme; also?.(); };
    if (now === (theme || '')) { also?.(); return; }
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!from || calm || typeof document.startViewTransition !== 'function') { set(); return; }
    const r = from.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.documentElement.style.setProperty('--style-x', x + 'px');
    document.documentElement.style.setProperty('--style-y', y + 'px');
    document.documentElement.style.setProperty('--style-r', far + 'px');
    document.documentElement.classList.add('room-restyling');
    const vt = document.startViewTransition(set);
    vt.finished.finally(() => document.documentElement.classList.remove('room-restyling'));
  }

  const api = { THEMES, themeOf, choice, choose, resolve, motif, cover, button, apply, closeMenu };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.RoomTheme = api;
})();
