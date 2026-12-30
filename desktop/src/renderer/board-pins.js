'use strict';
// 钉到白板（2026-12-11 起，UI-3 单独成文件）：聊天里点 📌 的那条按项目文件夹记在 localStorage，白板悬浮窗底部一排列出来，点一下回到聊天里那一条。
// 存的格式和旧白板一样（'side.board.<文件夹>'，再早的 'board.<文件夹>' 只读一次），以前钉的都还在。纯函数在 test/board.test.js 里测。
(() => {
  const MAX = 40;
  const keyOf = folder => 'side.board.' + (folder || '');
  const parse = s => { try { const v = JSON.parse(s || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };
  function raw(store, folder) {
    try { return parse(store?.getItem(keyOf(folder)) ?? store?.getItem('board.' + (folder || ''))); } catch { return {}; }
  }
  const load = (store, folder) => { const v = raw(store, folder); return Array.isArray(v.pins) ? v.pins.filter(p => p && typeof p.id === 'string').slice(-MAX) : []; };
  function save(store, folder, pins) {
    try { store?.setItem(keyOf(folder), JSON.stringify({ ...raw(store, folder), pins: pins.slice(-MAX) })); } catch { /* only a convenience */ }
  }
  // the same message pinned twice stays one card, with its newest words
  function pin(pins, item) {
    const clean = { id: String(item.id), kind: item.kind || 'note', title: String(item.title || '').slice(0, 60), text: String(item.text || '').slice(0, 600), tone: item.tone || '', ref: item.ref || null, at: item.at || Date.now() };
    return [...pins.filter(p => p.id !== clean.id), clean].slice(-MAX);
  }
  const unpin = (pins, id) => pins.filter(p => p.id !== id);

  function mount(host, { store, onOpen, onChange } = {}) {
    let folder = null, pins = [];
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    function draw() {
      host.hidden = !pins.length;
      host.replaceChildren(...[...pins].reverse().map(p => {
        const card = el('div', 'wb-pin'), open = el('button', 'wb-pin-open'), off = window.IconButton('x', '从白板取下', () => set(unpin(pins, p.id)), 'wb-pin-off');
        open.type = 'button';
        open.title = p.text;
        open.append(el('b', '', p.title || '钉住的一条'), el('span', '', p.text));
        open.addEventListener('click', () => onOpen?.(p));
        card.dataset.id = p.id;
        card.append(open, off);
        return card;
      }));
    }
    function set(next) { pins = next; save(store, folder, pins); draw(); onChange?.(); }
    return {
      update(next) { if (next === folder) return; folder = next; pins = load(store, folder); draw(); },
      pin(item) { set(pin(pins, item)); },
      has: id => pins.some(p => p.id === id),
      get pins() { return pins; },
    };
  }
  const api = { load, save, pin, unpin, keyOf, mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.BoardPins = api;
})();
