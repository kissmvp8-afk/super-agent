'use strict';
// 对话分界（2026-12-03）：和小区总管、项目总管、某一层说话时，一次对话和下一次之间一条细波浪线，中间写时间（学 Claude App）。
// 第一句话上面一条；之后隔了 BREAK_GAP 以上再开口，再来一条。电脑和手机共用这一份（手机经 phone.js 同一文件）。
(function () {
  const BREAK_GAP = 30 * 60 * 1000;

  // when a message was said: its `at`; the home page's older messages only have it inside the id ('m'/'a' + base36, 'resume-' + ms)
  function timeOf(m) {
    if (!m) return 0;
    const at = Number(m.at);
    if (at > 0) return at < 1e11 ? at * 1000 : at;
    const id = String(m.id || '');
    let t = 0;
    if (/^[ma][0-9a-z]{7,9}$/.test(id)) t = parseInt(id.slice(1), 36);
    else if (/^resume-\d{12,14}$/.test(id)) t = Number(id.slice(7));
    return t > 1.5e12 && t < 4e12 ? t : 0;
  }

  const pad = n => String(n).padStart(2, '0');
  // 7:36 today, 昨天 7:36, 12月1日 7:36 this year, 2025年12月1日 7:36 before that
  function label(at, now = Date.now()) {
    const d = new Date(at), today = new Date(now);
    const clock = d.getHours() + ':' + pad(d.getMinutes());
    const day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((day(today) - day(d)) / 86400000);
    if (days === 0) return clock;
    if (days === 1) return '昨天 ' + clock;
    const md = (d.getMonth() + 1) + '月' + d.getDate() + '日 ';
    return (d.getFullYear() === today.getFullYear() ? md : d.getFullYear() + '年' + md) + clock;
  }

  // Walks a conversation in order: say(m) gives the time a divider goes above m, or 0. Messages without a time never get one
  // and do not start a new conversation either.
  function walker() {
    let last = 0;
    return m => {
      const at = timeOf(m);
      if (!at) return 0;
      const open = !last || at - last >= BREAK_GAP;
      last = at;
      return open ? at : 0;
    };
  }

  const text = at => label(at);
  function node(at, tag = 'div') {
    const n = document.createElement(tag);
    n.className = 'talk-break';
    n.setAttribute('role', 'separator');
    const s = document.createElement('span');
    s.textContent = text(at);
    n.append(s);
    return n;
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const html = at => '<div class="talk-break" role="separator" data-id="break-' + at + '"><span>' + esc(text(at)) + '</span></div>';

  const api = { BREAK_GAP, timeOf, label, walker, node, html };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TalkBreak = api;
})();
