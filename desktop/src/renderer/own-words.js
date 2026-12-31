'use strict';
// 「以上都不满意，我自己说」（2026-12-30 用户：尽量给选择题，都不满意时点一下、原地手写）：选项底下一颗安静的按钮，点开在原地换成一行输入，
// Enter 发送、Esc 取消。聊天室的决定卡片（room.js card）和回答里的岔路（answer-blocks.js fork）共用，电脑和手机同一份。
//
//   const row = OwnWords.make({ send(text), onOpen(), onClose() })   row.el 放进卡片；row.open 正在写；row.close() 收回去；row.disable(yes)
//   OwnWords.keep(id, spec)      会被整张重画的卡片用：正在写的那一行按 id 留着，卡片里只放一个占位，
//   OwnWords.place(host, old, put)   由 AnswerView.swap 原样挪过去，写了一半的字、焦点和输入法都不动
(function () {
  const LABEL = '以上都不满意，我自己说', HINT = '用一句话说说你想怎样', MAX = 2000;
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (cls, text) => { const b = make('button', cls, text); b.type = 'button'; return b; };

  function row(spec) {
    const el = make('div', 'own-words'), start = button('own-words-open', LABEL), line = make('div', 'own-words-line');
    const input = make('input'), go = button('own-words-go', '发送'), back = button('own-words-back', '取消');
    input.type = 'text'; input.maxLength = MAX; input.placeholder = HINT; input.enterKeyHint = 'send';
    input.setAttribute('aria-label', HINT);
    line.append(input, go, back);
    line.hidden = true;
    go.disabled = true;
    el.append(start, line);
    const api = { el, spec, open: false, close, disable: yes => { start.disabled = yes; } };
    function close(focus = false) {
      if (!api.open) return;
      api.open = false;
      input.value = ''; go.disabled = true;
      line.hidden = true; start.hidden = false;
      api.spec.onClose?.();
      if (focus) start.focus({ preventScroll: true });
    }
    function send() {
      const text = input.value.trim();
      if (!text || !api.open) return;
      close();
      api.spec.send(text);
    }
    start.addEventListener('click', () => {
      api.open = true;
      start.hidden = true; line.hidden = false;
      api.spec.onOpen?.();
      input.focus({ preventScroll: true });
      line.scrollIntoView?.({ block: 'nearest' });
    });
    input.addEventListener('input', () => { go.disabled = !input.value.trim(); });
    input.addEventListener('keydown', e => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;   // Enter and Esc of an input method pick a word
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Enter') send(); else close(true);
    });
    go.addEventListener('click', send);
    back.addEventListener('click', () => close(true));
    return api;
  }

  const writing = new Map();   // card id -> the row being written in
  function keep(id, spec) {
    const now = id && writing.get(id);
    // opened again after 取消 without a redraw in between, it is still the one being written in
    const kept = made => ({ ...spec, onOpen: () => { if (id) writing.set(id, made); }, onClose: () => writing.delete(id) });
    if (now) {
      now.spec = kept(now);
      if (!now.el.isConnected) return now.el;
      const slot = make('div', 'own-words-slot');
      slot.dataset.own = id;
      return slot;
    }
    const made = row({ ...spec });
    made.spec = kept(made);
    if (id) made.el.dataset.ownOf = id;
    return made.el;
  }
  const drop = id => { writing.get(id)?.close(); };
  function place(host, old, put) {
    for (const slot of host.querySelectorAll('.own-words-slot')) {
      if (old.some(o => o.contains(slot))) continue;
      const now = writing.get(slot.dataset.own);
      if (now && now.el.parentNode !== slot) put(slot, now.el);
    }
    // the quiet button of a card that is drawn again (Esc just gave it the focus): the new one takes the focus over
    const at = document.activeElement?.closest?.('.own-words[data-own-of]');
    if (!at || !old.some(o => o.contains(at)) || !document.activeElement.matches('.own-words-open')) return;
    const next = [...host.querySelectorAll('.own-words[data-own-of]')].find(n => n.dataset.ownOf === at.dataset.ownOf && !old.some(o => o.contains(n)));
    next?.querySelector('.own-words-open').focus({ preventScroll: true });
  }

  const api = { make: row, keep, drop, place, LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.OwnWords = api;
})();
