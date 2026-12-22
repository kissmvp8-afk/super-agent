'use strict';
// 灵动岛（2026-12-13，学 Flighty 和 iPhone 的灵动岛）：顶栏正中一颗墨色胶囊，装着「正在做」「待你处理」和托管档位，
// 平时一行；有新的事等你时，它变宽、亮一下、说一句是什么，几秒后收回；点「待你处理」或「正在做」它长成整张清单
// （待你处理 + 所有项目里正在干活的 + 全部项目，2026-12-13 起不只看眼前这个项目）。
// 这里只管胶囊自己：有没有东西可显示、闪一下、画「正在干活」那几行。数据和点击后去哪都由 app.js 给。
(function () {
  const FLASH_MS = 5200;
  let flashTimer = 0;

  // the capsule shows when any of its parts does
  function sync(root) {
    if (!root) return;
    const parts = root.querySelectorAll(':scope > .chip, :scope > .attention-wrap > .chip, :scope > .hands-wrap');
    const any = root.classList.contains('learned') || [...parts].some(n => !n.hidden);
    root.hidden = !any;
    if (any) root.style.setProperty('--isle-w', root.offsetWidth + 'px');   // where the open sheet grows from (isle.css --isle-shut)
    root.classList.toggle('has-wait', [...root.querySelectorAll('#attention-button')].some(n => !n.hidden));
  }

  // something new needs you: the capsule widens and says it for a few seconds
  function flash(root, text) {
    if (!root || !text) return;
    root.classList.remove('learned');
    root.querySelector('.isle-flash-text').textContent = text;
    root.classList.add('flaring');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => root.classList.remove('flaring'), FLASH_MS);
  }

  // Memory (2026-12-22): something was remembered without a question. The capsule says what for a few seconds, in the page's mist
  // colours, with one button that takes it back; it stays while the pointer or the keyboard is on it.
  function learned(root, text, takeBack) {
    if (!root || !text) return;
    const words = root.querySelector('.isle-flash-text'), undo = root.querySelector('.isle-undo');
    const end = () => { root.classList.remove('flaring', 'learned'); undo.hidden = true; sync(root); };
    const wait = ms => {
      clearTimeout(flashTimer);
      flashTimer = setTimeout(() => (root.classList.contains('learned') && root.querySelector('.isle-flash').matches(':hover, :focus-within') ? wait(1500) : end()), ms);
    };
    words.textContent = text;
    undo.hidden = false;
    undo.disabled = false;
    undo.onclick = async () => {
      undo.disabled = true;
      let done = false;
      try { done = await takeBack(); } catch { /* said below */ }
      words.textContent = done ? '撤掉了' : '没能撤掉，可以去 Memory 里忘掉';
      undo.hidden = true;
      clearTimeout(flashTimer);
      flashTimer = setTimeout(end, done ? 1600 : FLASH_MS);
    };
    root.classList.add('flaring', 'learned');
    sync(root);
    wait(FLASH_MS);
  }

  // a section of the open sheet: a small heading, then one row per thing — what, where, and a tap to go there.
  // row: { label, sub, kind ('work' | 'ask' | 'done' | 'todo' | 'idle' | 'stopping'), tail (a few words at the right), here, onOpen }
  function section(box, title, rows) {
    if (!box) return;
    box.hidden = !rows.length;
    const head = document.createElement('div');
    head.className = 'isle-sec';
    head.textContent = title;
    box.replaceChildren(...(rows.length ? [head] : []), ...rows.map(r => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'isle-row k-' + (r.stopping ? 'stopping' : r.kind || 'work') + (r.here ? ' here' : '');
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
      if (r.tail) {
        const tail = document.createElement('span');
        tail.className = 'isle-row-tail';
        tail.textContent = r.tail;
        b.append(tail);
      }
      if (r.onOpen) b.addEventListener('click', r.onOpen);
      return b;
    }));
  }
  // 「正在干活」: everything being worked on, in every project
  const working = (box, rows) => section(box, '正在干活', rows);
  // 「全部项目」 (2026-12-13): every project with where it stands, the one open now first
  const projects = (box, rows) => section(box, '全部项目', rows);

  const api = { sync, flash, learned, section, working, projects, FLASH_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Isle = api;
})();
