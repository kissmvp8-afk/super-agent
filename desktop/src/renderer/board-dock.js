// 白板按钮停在哪（2026-12-23，用户：「软件最小化时那个白板入口和信息发送入口会重叠」，选「收到顶栏」）。
// 平时在右下角；输入框一直伸到按钮那一竖条里时，按钮缩小、滑到顶栏「排行榜」左边，白板也从那里展开；放得下了再滑回右下角。
// 按输入框实际的左右位置判断，不按窗口宽度：左栏、右侧栏收起或展开都会改变输入框伸到哪。样子在 board-float.css。
(() => {
  'use strict';
  const CORNER = 26 + 52, GAP = 8;   // the button's margin and size in the corner (board-float.css), and the least room beside it

  // boxes: the left/right of every box you type in that is on screen
  const needsDock = (boxes, width) => boxes.some(b => b.right > b.left && b.right > width - CORNER - GAP);

  function mount({ button, beside, boxes, watch = [] }) {
    const root = document.documentElement;
    let docked = false, wasShown = false;
    const shown = () => button.getClientRects().length > 0;
    // where a box stands once the page is still: a scene that is gliding there has its transform on it (app.js inScene)
    const stand = n => {
      if (!n.getClientRects().length) return { left: 0, right: 0 };
      let left = 0;
      for (let e = n; e; e = e.offsetParent) left += e.offsetLeft;
      return { left, right: left + n.offsetWidth };
    };

    function place() {
      if (!docked) return;
      const r = beside.getBoundingClientRect();
      button.style.setProperty('--dock-right', Math.round(innerWidth - r.left + 8) + 'px');
      button.style.setProperty('--dock-top', Math.round(r.top + r.height / 2 - 16) + 'px');
    }

    function check() {
      const next = needsDock(boxes.map(stand), innerWidth), stood = wasShown;
      wasShown = shown();
      if (next === docked) { place(); return; }
      const from = stood && wasShown ? button.getBoundingClientRect() : null;   // one that only now comes on screen comes up where it belongs
      docked = next;
      root.classList.toggle('board-docked', docked);
      place();
      if (!from || window.Motion?.calm()) return;
      const to = button.getBoundingClientRect();
      const dx = from.left + from.width / 2 - to.left - to.width / 2, dy = from.top + from.height / 2 - to.top - to.height / 2;
      button.animate([{ transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(' + from.width / to.width + ')' }, { transform: 'none' }],
        { duration: window.Motion?.ms('slow') || 400, easing: window.Motion?.ease('spring') || 'ease-out' });
    }

    // a panel that opens or folds slides the box you type in to its new place after its size has settled, and nothing tells of a move:
    // look on until it has stood still for a while (2026-12-23, 收起右侧栏后按钮又压住发送)
    let timer = 0, last = '', still = 0;
    function settle() {
      check();
      const at = boxes.map(b => Math.round(stand(b).right)).join();
      still = at === last ? still + 1 : 0;
      last = at;
      timer = still < 8 ? setTimeout(settle, 80) : 0;
    }
    const look = () => { still = 0; clearTimeout(timer); settle(); };

    const seen = new ResizeObserver(look);
    for (const n of [...boxes, ...watch, beside]) seen.observe(n);
    addEventListener('resize', look);
    check();
    return { check };
  }

  const api = { mount, needsDock };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined') window.BoardDock = api;
})();
