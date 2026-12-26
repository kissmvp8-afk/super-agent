'use strict';
// 「新消息」线（2026-12-26 用户看 Claude App 的「New」线问「这个 new 我们有吗」，选「加线，打开就停在线上」）：
// 上次看到哪儿记在本机，之后来的第一条上面画一条线；打开聊天时停在这条线，不直接滚到最底下。
// 首页、项目聊天室、手机聊天共用这一份。你自己说的话、「幕后」不算新消息。
//
// 算「看过」：聊天正摆在眼前（窗口在最前面）而且滚到了底。看过之后线先留着，下次打开才没有。
// 用法（每处聊天一个）：
//   const line = NewLine.make({ scroller, showing, end });
//   line.open(scope);                    打开这段对话时（切项目、回首页）
//   const from = line.plan(items);       每次重画先算：items 照画的顺序 [{ at, to?, mine?, quiet? }]，返回线画在第几条上面（-1 没有）
//   line.node(tag, breakAt)              那条线；同一处正好要写时间时，时间并进来，不画两条
//   line.pinned() / line.rest()          还停在线上吗；该滚到哪儿（停着时最多滚到线，否则就是底）
//   line.look()                          摆好位置以后：到底了就算看过；没动过时页面大小变了，仍停在线上（没有线就停在底）
//   line.release()                       用户自己发话、点了「回到底部」或跳去别处：不再停在线上
(function () {
  const KEY = 'chat.seen', KEEP = 200, NEAR = 140;
  const SETTLE = 4000;   // just opened: what is still being read in was there before the person came, it did not arrive in front of them

  // 纯逻辑，单测用。store: { get(): {scope: ms}, set(obj) }
  function marks(store) {
    const visits = new Map();   // scope -> { from, since, line }
    const seenOf = scope => { const n = Number(store.get()[scope]); return n > 0 ? n : null; };
    function seen(scope, at) {
      if (!(at > (seenOf(scope) || 0))) return;
      const { [scope]: old, ...rest } = store.get();
      store.set(Object.fromEntries([...Object.entries(rest), [scope, at]].slice(-KEEP)));
    }
    function open(scope, now = Date.now()) { visits.set(scope, { from: seenOf(scope), since: now, line: false }); }
    // focused: the conversation is in front of the person; atEnd: and they are at its end
    function plan(scope, items, { focused, atEnd, now = Date.now() }) {
      if (!visits.has(scope)) open(scope, now);
      const v = visits.get(scope), latest = Math.max(0, ...items.map(x => x.to || x.at || 0));
      if (seenOf(scope) === null) seen(scope, latest || now);   // the first time here: all of it is old
      const mark = seenOf(scope);
      if (v.from === null) v.from = mark;
      const newest = Math.max(0, ...items.filter(x => !x.mine && !x.quiet).map(x => x.at || 0));
      if (newest > mark) {
        if (!focused) v.from = mark;   // came while they were away: the line goes above the first of these
        else if (!v.line && now - v.since > SETTLE) v.from = atEnd ? newest : mark;   // came in front of them: no line, unless they are reading further up
      }
      const index = items.findIndex(x => !x.mine && !x.quiet && x.at > v.from);
      v.line = index >= 0;
      return { index, latest, from: v.from };
    }
    return { open, plan, seen };
  }

  // one record for every conversation on the page, read once
  let kept = null;
  const shelf = storage => ({
    get: () => { if (!kept) try { kept = JSON.parse(storage.getItem(KEY)) || {}; } catch { kept = {}; } return kept; },
    set: next => { kept = next; try { storage.setItem(KEY, JSON.stringify(next)); } catch { /* only a convenience */ } },
  });

  function make({ scroller, showing, end = null, storage = window.localStorage }) {
    const book = marks(shelf(storage));
    let scope = null, latest = 0, hold = false, foot = false, placed = null, drawn = '', next = '';
    const bottom = () => (end ? end() : scroller.scrollHeight - scroller.clientHeight);
    const focused = () => !document.hidden && document.hasFocus() && showing();
    const mark = () => scroller.querySelector('.talk-new');
    // opened at the end, with no line, and not moved since: that is the end, also in the moment before the page follows its new size
    const footed = () => hold && foot && !mark();
    const atEnd = () => footed() || bottom() - scroller.scrollTop < NEAR;
    // from where it belongs, not from where talk-in.js is sliding it
    function topOf(n) {
      let top = 0, p = n;
      while (p && p !== scroller && scroller.contains(p)) { top += p.offsetTop; p = p.offsetParent; }
      return p === scroller ? top : top - scroller.offsetTop;
    }
    const pinned = () => hold && Boolean(mark());
    function open(name) { scope = name; latest = 0; hold = true; foot = false; drawn = ''; book.open(name); }
    function plan(items) {
      const on = focused(), was = atEnd();
      const got = book.plan(scope, items, { focused: on, atEnd: was });
      latest = got.latest;
      next = got.index < 0 ? '' : scope + '|' + got.from;
      if (!on && was && next && next !== drawn) hold = true;   // it came while they were away: they come back to the line, not past it
      if (!next) drawn = '';
      return got.index;
    }
    function node(tag = 'div', breakAt = 0) {
      const n = document.createElement(tag), word = document.createElement('span');
      n.className = 'talk-break talk-new' + (next === drawn ? '' : ' fresh');   // it draws itself once, not at every redraw
      drawn = next;
      n.setAttribute('role', 'separator');
      word.textContent = '新消息' + (breakAt ? ' · ' + window.TalkBreak.label(breakAt) : '');
      n.append(word);
      return n;
    }
    // the line near the top, with a little of what was read before it still showing
    function rest() {
      const n = hold && mark(), top = n ? Math.max(0, Math.min(bottom(), topOf(n) - Math.min(72, scroller.clientHeight * .12))) : bottom();
      placed = { top, there: false, tall: scroller.scrollHeight, high: scroller.clientHeight };
      return top;
    }
    // the page is still settling (it was hidden, a picture or a font came in, the box below grew, the window changed its size): it stays
    // at the line, or at the end when there is none
    const sizes = new ResizeObserver(() => { if ((pinned() || footed()) && scroller.clientHeight) { scroller.scrollTop = rest(); look(); } });
    function settle() {
      sizes.disconnect();
      if (hold && !mark() && scroller.clientHeight && atEnd()) foot = true;
      if (!pinned() && !footed()) return;
      const said = (mark() || scroller.querySelector('[data-id]'))?.parentElement;
      for (const n of new Set([scroller, ...scroller.children, ...(said?.children || [])])) sizes.observe(n);
    }
    function look() { if (scope && latest && focused() && atEnd()) book.seen(scope, latest); }
    const release = () => { hold = false; foot = false; sizes.disconnect(); };
    for (const type of ['wheel', 'touchmove', 'pointerdown']) scroller.addEventListener(type, release, { passive: true });
    document.addEventListener('keydown', e => {
      if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(e.key) && !e.target.closest?.('input, textarea, [contenteditable]')) release();
    });
    // moved from there by anything else (the scroll bar, Tab to a button further down, a jump): they are elsewhere now. A page that only
    // changed its size did not move by itself.
    scroller.addEventListener('scroll', () => {
      if (placed && (pinned() || footed())) {
        if (Math.abs(scroller.scrollTop - placed.top) < 3) placed.there = true;
        else if (placed.there && placed.tall === scroller.scrollHeight && placed.high === scroller.clientHeight) release();
      }
      look();
    }, { passive: true });
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return { open, plan, node, pinned, rest, look: () => { settle(); look(); }, release };
  }

  const api = { SETTLE, marks, make };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.NewLine = api;
})();
