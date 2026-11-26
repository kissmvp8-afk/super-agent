'use strict';
window.Neighborhood = (() => {
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const button = (cls, text, fn) => {
    const el = node('button', cls, text); el.type = 'button'; el.addEventListener('click', fn); return el;
  };
  const blockSize = 6;
  function mount(host, { onVisit, onOpen, onDismiss }) {
    const preview = button('city-preview', '', show);
    preview.setAttribute('aria-haspopup', 'dialog');
    const miniature = node('canvas', 'city-mini'), caption = node('span', 'city-caption');
    miniature.setAttribute('aria-hidden', 'true');
    preview.append(miniature, caption); host.append(preview);
    const dialog = node('dialog', 'city-dialog');
    dialog.setAttribute('aria-labelledby', 'city-title');
    const bar = node('header', 'city-bar'), title = node('h2', '', '我的小区'); title.id = 'city-title';
    const close = button('city-close', '收起', () => dismiss());
    bar.append(title, close);
    const scene = node('canvas', 'city-scene'), directory = node('div', 'city-directory');
    scene.setAttribute('aria-hidden', 'true');
    const hint = node('p', 'city-hint');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    function hintText() { hint.textContent = (motion.matches ? '' : '拖动可旋转，') + '点楼顶进项目，点楼层看进度'; }
    motion.addEventListener('change', hintText); hintText();
    const pages = node('nav', 'city-pages'), pageNumber = node('span');
    const prev = button('', '上一组', () => turn(-1)), next = button('', '下一组', () => turn(1));
    pages.setAttribute('aria-label', '小区分页'); pages.append(prev, pageNumber, next);
    dialog.append(bar, scene, hint, pages, directory); document.body.append(dialog);
    const mini = window.CityModel.view(miniature);
    const full = window.CityModel.view(scene, ({ project, floor }) => visit(project, floor));
    let projects = [], page = 0, signature = '', last = new Map(), lights = new Map();
    function visit(p, id) {
      if (p.brief.folderMissing) return;
      const f = id ? p.brief.floors.find(f => f.id === id) : null;
      dismiss(true); onVisit(p, f);
    }
    function turn(step) { page += step; draw(); }
    function show() {
      if (dialog.open) return;
      dialog.showModal(); onOpen?.(); draw(); close.focus({ preventScroll: true });
    }
    function dismiss(navigating = false, fromHistory = false) {
      if (!dialog.open) return;
      dialog.close();
      if (!fromHistory) onDismiss?.(navigating);
    }
    dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss(); });
    dialog.addEventListener('click', e => { if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
    } });
    function draw() {
      const pagesCount = Math.max(1, Math.ceil(projects.length / blockSize));
      page = Math.min(pagesCount - 1, Math.max(0, page));
      const visible = projects.slice(page * blockSize, (page + 1) * blockSize);
      full.update(visible, lights);
      pages.hidden = pagesCount < 2; prev.disabled = page === 0; next.disabled = page >= pagesCount - 1;
      pageNumber.textContent = (page + 1) + ' / ' + pagesCount;
      scene.hidden = hint.hidden = !visible.length;
      // Keep the user's place, open floor lists, and keyboard focus across a background update.
      const expanded = new Set([...directory.querySelectorAll('details[open]')].map(d => d.dataset.project));
      const focused = directory.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const rows = [];
      for (const p of visible) {
        const row = node('section', 'city-address'), b = p.brief;
        const status = b.folderMissing ? '文件夹暂未连接' : b.unavailable ? '进度暂不可用' : b.waiting ? b.waiting + ' 件等你' : b.working ? '正在做' : b.complete ? '已交付' : '';
        const open = button('city-name', '', () => visit(p, null)); open.dataset.key = p.id; open.disabled = Boolean(b.folderMissing);
        open.append(node('strong', '', p.name), node('span', b.waiting ? 'city-wait' : '', status));
        const floors = node('details', 'city-levels'); floors.dataset.project = p.id;
        const summary = node('summary', '', b.floors.length + ' 层'); summary.dataset.key = p.id + '-levels';
        floors.append(summary); floors.open = expanded.has(p.id);
        for (const f of b.floors) {
          const level = button('city-level', '', () => visit(p, f.id)); level.dataset.key = p.id + '/' + f.id; level.disabled = Boolean(b.folderMissing);
          const need = f.rooms.find(r => r.need);
          const words = need?.need.words || (f.state === 'done' ? '已完成' : f.state === 'shell' ? '待开工' : f.rooms.some(r => r.running) ? '正在做' : f.goal);
          level.append(node('span', '', f.level + ' 楼 · ' + f.name), node('small', need ? 'city-wait' : '', words));
          floors.append(level);
        }
        row.append(open, floors); rows.push(row);
      }
      if (!rows.length) rows.push(node('p', 'city-empty', '建好第一个项目，这里就会多一栋楼。'));
      directory.replaceChildren(...rows);
      if (focused) [...directory.querySelectorAll('[data-key]')].find(e => e.dataset.key === focused)?.focus({ preventScroll: true });
    }
    return { show, dismiss, get open() { return dialog.open; }, update(list) {
      const sorted = list.map(p => ({ id: p.id || p.folder, name: p.name, brief: p.brief || {
        floors: [{ id: 'f-default', name: '开发层', level: 1, state: p.total ? 'active' : 'shell', rooms: [] }],
        waiting: p.waiting || 0, working: p.working || 0, complete: false,
      } })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
      const sig = JSON.stringify(sorted); if (sig === signature) return;
      signature = sig; projects = sorted; lights = new Map();
      for (const p of projects) if (last.get(p.id) === false && p.brief.complete) lights.set(p.id, performance.now() + 600);
      last = new Map(projects.map(p => [p.id, p.brief.complete]));
      miniature.hidden = !projects.length;
      const label = projects.length ? '我的小区 · ' + projects.length + ' 栋楼' : '我的小区';
      caption.textContent = label + ' ›'; preview.setAttribute('aria-label', '展开' + label);
      mini.update(projects.slice(0, blockSize), lights);
      if (dialog.open) draw();
    } };
  }
  return { mount };
})();
