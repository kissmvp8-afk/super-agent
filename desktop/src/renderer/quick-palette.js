'use strict';
// 全局快速跳转面板（Cmd/Ctrl + K）：搜索项目、需求、模块、楼层与常用操作。

window.createQuickPalette = function ({ ui, el, glide, closeAttention, buildItems, ensureProjects }) {
  let paletteItems = [];
  let paletteIndex = 0;

  function renderPalette() {
    if (!ui.paletteList) return;
    const q = (ui.paletteInput.value || '').trim().toLowerCase();
    const all = buildItems();
    paletteItems = q ? all.filter(it => (it.label + ' ' + it.cat + ' ' + it.hint + ' ' + (it.keywords || '')).toLowerCase().includes(q)) : all;
    paletteIndex = Math.max(0, Math.min(paletteIndex, Math.max(0, paletteItems.length - 1)));
    if (!paletteItems.length) {
      ui.paletteList.replaceChildren(el('li', 'palette-empty', '没有找到匹配的项目、需求或操作'));
      return;
    }
    const visible = paletteItems.slice(0, 60);
    paletteIndex = Math.max(0, Math.min(paletteIndex, visible.length - 1));
    const frag = document.createDocumentFragment();
    visible.forEach((it, idx) => {
      const li = el('li');
      const b = el('button', 'palette-item' + (idx === paletteIndex ? ' on' : ''));
      b.type = 'button';
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(idx === paletteIndex));
      b.append(el('span', 'palette-cat', it.cat), el('span', 'palette-label', it.label));
      if (it.hint) b.append(el('span', 'palette-hint', it.hint));
      b.addEventListener('click', () => { closePalette(); it.run(); });
      b.addEventListener('pointerenter', () => {
        if (paletteIndex === idx) return;
        paletteIndex = idx;
        for (const [n, node] of [...ui.paletteList.querySelectorAll('.palette-item')].entries()) {
          node.classList.toggle('on', n === paletteIndex);
          node.setAttribute('aria-selected', String(n === paletteIndex));
        }
      });
      li.append(b);
      frag.append(li);
    });
    ui.paletteList.replaceChildren(frag);
  }

  // the panel takes the height of what is found on one spring, also while the person goes on typing
  const redraw = () => window.Motion.size(ui.palette.firstElementChild, renderPalette);

  function openPalette() {
    if (!ui.palette) return;
    closeAttention();
    ui.paletteInput.value = '';
    paletteIndex = 0;
    renderPalette();
    glide(ui.palette, true);
    ui.paletteInput.focus();   // at once: whoever types on right after ⌘K must not lose the first letters to what had the focus before
    requestAnimationFrame(() => { if (!ui.palette.hidden && document.activeElement !== ui.paletteInput) ui.paletteInput.focus(); });
    ensureProjects(() => { if (!ui.palette.hidden) redraw(); });
  }

  function closePalette() {
    if (!ui.palette || ui.palette.hidden) return;
    glide(ui.palette, false);
  }

  if (ui.paletteClose) ui.paletteClose.addEventListener('click', closePalette);
  if (ui.palette) ui.palette.addEventListener('click', event => { if (event.target === ui.palette) closePalette(); });
  if (ui.paletteInput) {
    ui.paletteInput.addEventListener('input', () => { paletteIndex = 0; redraw(); });
    ui.paletteInput.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const count = Math.min(paletteItems.length, 60);
        if (count) {
          paletteIndex = (paletteIndex + 1) % count;
          renderPalette();
          ui.paletteList?.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' });
        }
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const count = Math.min(paletteItems.length, 60);
        if (count) {
          paletteIndex = (paletteIndex - 1 + count) % count;
          renderPalette();
          ui.paletteList?.querySelector('.palette-item.on')?.scrollIntoView({ block: 'nearest' });
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const pickedItem = paletteItems[paletteIndex];
        if (pickedItem) { closePalette(); pickedItem.run(); }
      }
    });
  }

  return { openPalette, closePalette, renderPalette };
};
