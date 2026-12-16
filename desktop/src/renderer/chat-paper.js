'use strict';
// 聊天框（2026-12-16，用户：「聊天框还是有点廉价」，看过 Claude / ChatGPT / Gemini / Perplexity / t3code 后选了「书页」加「空聊天室」）：
// the input box is a letter (chat-paper.css). This file only keeps its few states in step, it never sends anything itself:
//   · .has-text while there are words in the box (the send seal turns from grey to the accent)
//   · .busy while the project's 总管 works out an answer (#composer-doing shows, app.js sendToCoordinator): 停 appears in the
//     send button's place when the box is empty; with words in it the seal stays, so you can still add a sentence (插话)
//   · 停 asks the computer to stop that answer (coordinator:stop); app.js puts the words back in the box when the answer ends
//   · 「@ 层」「/ 命令」 put @ or / at the start of the sentence, which opens the same pickers as typing it (room.js)
//   · in an empty room the three examples fill the box
(() => {
  const $ = id => document.getElementById(id);
  const form = $('composer'), input = $('input'), doing = $('composer-doing'), stop = $('stop');
  if (!form || !input) return;
  const typed = () => form.classList.toggle('has-text', input.value.trim().length > 0);
  const busy = () => {
    const on = Boolean(doing && !doing.hidden);
    form.classList.toggle('busy', on);
    if (stop) { stop.hidden = !on; if (!on) stop.disabled = false; }
  };
  input.addEventListener('input', typed);
  // app.js sets the value without an input event in a few places (a sentence put back, a floor picked): check now and then too
  input.addEventListener('focus', typed);
  new MutationObserver(typed).observe(input, { attributes: true, attributeFilter: ['value', 'style'] });
  if (doing) new MutationObserver(busy).observe(doing, { attributes: true, attributeFilter: ['hidden'] });
  typed(); busy();

  stop?.addEventListener('click', async () => {
    stop.disabled = true;
    try { await window.superAgent?.stopCoordinator?.(); } catch { stop.disabled = false; }
  });

  const put = (text, caret = text.length) => {
    input.focus();
    input.value = text;
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  form.querySelectorAll('.composer-tool[data-insert]').forEach(b => b.addEventListener('click', () => {
    const mark = b.dataset.insert, now = input.value;
    // @ and / only mean something at the start of a sentence: put the mark there, keep what was already written after it
    if (now.startsWith(mark)) { input.focus(); return; }
    put(mark + (now ? ' ' + now : ''), 1);
  }));
  document.querySelectorAll('#empty .empty-say').forEach(b => b.addEventListener('click', () => put(b.dataset.say || b.textContent)));
})();
