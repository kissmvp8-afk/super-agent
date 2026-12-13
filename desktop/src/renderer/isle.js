'use strict';
// 灵动岛（2026-12-13，学 Flighty 和 iPhone 的灵动岛）：顶栏正中一颗墨色胶囊，装着「正在做」「待你处理」和托管档位，
// 平时一行；有新的事等你时，它变宽、亮一下、说一句是什么，几秒后收回；点「待你处理」它长成整张清单（待你处理 + 正在干活）。
// 这里只管胶囊自己：有没有东西可显示、闪一下、画「正在干活」那几行。数据和点击后去哪都由 app.js 给。
(function () {
  const FLASH_MS = 5200;
  let flashTimer = 0;

  // the capsule shows when any of its parts does
  function sync(root) {
    if (!root) return;
    const parts = root.querySelectorAll(':scope > .chip, :scope > .attention-wrap > .chip, :scope > .hands-wrap');
    const any = [...parts].some(n => !n.hidden);
    root.hidden = !any;
    if (any) root.style.setProperty('--isle-w', root.offsetWidth + 'px');   // where the open sheet grows from (isle.css --isle-shut)
    root.classList.toggle('has-wait', [...root.querySelectorAll('#attention-button')].some(n => !n.hidden));
  }

  // something new needs you: the capsule widens and says it for a few seconds
  function flash(root, text) {
    if (!root || !text) return;
    root.querySelector('.isle-flash-text').textContent = text;
    root.classList.add('flaring');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => root.classList.remove('flaring'), FLASH_MS);
  }

  // 「正在干活」 rows under the list: what, where, and a tap to go there
  function working(box, rows) {
    if (!box) return;
    box.hidden = !rows.length;
    const head = document.createElement('div');
    head.className = 'isle-sec';
    head.textContent = '正在干活';
    box.replaceChildren(...(rows.length ? [head] : []), ...rows.map(r => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'isle-row' + (r.stopping ? ' stopping' : '');
      const dot = document.createElement('span');
      dot.className = 'isle-row-dot';
      dot.setAttribute('aria-hidden', 'true');
      const words = document.createElement('span');
      words.className = 'isle-row-words';
      const t = document.createElement('b');
      t.textContent = r.label;
      const s = document.createElement('small');
      s.textContent = r.sub || '';
      words.append(t, s);
      b.append(dot, words);
      if (r.onOpen) b.addEventListener('click', r.onOpen);
      return b;
    }));
  }

  const api = { sync, flash, working, FLASH_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Isle = api;
})();
