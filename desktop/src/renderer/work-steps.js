'use strict';
// 总管的工作步骤（2026-12-18 用户：「聊天时的AI助手工作时有提示吗？就像GPT一样展现出来工作步骤」，选了「改成步骤清单」）。
// 总管想答案时，电脑一路报它在做什么（doing.js：正在理解你的意思 → 正在查资料：… → 正在汇总各栋楼的进度）。原来只有一行在变，
// 做过的就没了；现在每一步做完打个勾留成一行，下一步接在下面，正在做的那一步在最底下呼吸。答完收成一行「用了 N 步 · 12 秒」，
// 点开还能回看。电脑首页（doing-line.js）和手机聊天（mobile/app.js）共用这一份。
//
//   WorkSteps.record(start?)         -> { add(words, at?), steps(), list(at?) }   记下每一步（同一句不重复记）
//   WorkSteps.trail(steps)           -> <ol>  做完的几步（不含正在做的最后一步），每一行一个勾
//   WorkSteps.grow(ol, words)        -> 往清单里加一行做完的，带入场动效
//   WorkSteps.fold({ steps, ms })    -> 答完以后的一行，点开是全部步骤（null：没有步骤）
//   WorkSteps.done(words)            -> 做完的说法：「正在查资料：x」→「查资料：x」
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WorkSteps = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const MAX = 24;
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = (name, k = 1) => (typeof window !== 'undefined' && window.Motion ? window.Motion.ms(name, k) : 320 * k);
  const ease = name => (typeof window !== 'undefined' && window.Motion ? window.Motion.ease(name) : 'ease');
  const done = w => String(w || '').trim().replace(/^正在/, '').replace(/[…。.]+$/, '') || String(w || '').trim();
  const seconds = s => (s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : ''));

  function record(start = Date.now()) {
    const list = [];
    return {
      add(words, at = Date.now()) {
        const w = String(words || '').trim().slice(0, 120);
        if (!w || (list.length && list[list.length - 1].w === w)) return false;
        list.push({ w, at: Math.max(0, at - start) });
        if (list.length > MAX) list.splice(1, 1);   // keep the first step and the latest ones
        return true;
      },
      steps: () => list.map(s => ({ ...s })),
      // what is kept with the answer: every step and how long the whole took
      list: (at = Date.now()) => {
        const total = Math.max(0, at - start);
        const items = list.map((it, idx) => {
          const nextAt = idx + 1 < list.length ? list[idx + 1].at : total;
          return { w: it.w, ms: Math.max(0, nextAt - it.at) };
        });
        return { steps: list.map(s => s.w), items, ms: total };
      },
    };
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  const durWords = ms => (ms >= 1000 ? seconds(Math.round(ms / 1000)) : ms > 0 ? '<1 秒' : '');
  const row = (words, stepMs = null) => {
    const li = el('li', 'ws-step');
    li.append(el('span', 'ws-tick'), el('span', 'ws-words', done(words)));
    if (Number.isFinite(stepMs) && stepMs > 0) li.append(el('span', 'ws-dur', durWords(stepMs)));
    return li;
  };

  function trail(steps) {
    const ol = el('ol', 'ws-trail');
    for (const s of (steps || []).slice(0, -1)) ol.append(row(typeof s === 'string' ? s : s.w));
    return ol;
  }
  function grow(ol, words) {
    if (!ol) return;
    const li = row(words);
    ol.append(li);
    if (calm() || !li.animate) return;
    li.animate([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }], { duration: ms('base'), easing: ease('out') });
    li.querySelector('.ws-tick').animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1.15)', opacity: 1, offset: .6 }, { transform: 'none', opacity: 1 }],
      { duration: ms('slow'), easing: ease('out') });
  }

  // after the answer: 「用了 3 步 · 12 秒 ›」; a tap unfolds the steps (and folds them again)
  function fold(work) {
    const steps = Array.isArray(work?.steps) ? work.steps.filter(s => typeof s === 'string' && s) : [];
    if (!steps.length) return null;
    const box = el('div', 'ws-fold');
    const head = el('button', 'ws-head');
    head.type = 'button';
    head.setAttribute('aria-expanded', 'false');
    const secs = Math.round((Number(work.ms) || 0) / 1000);
    head.append(el('span', 'ws-done-mark'), el('span', null, '用了 ' + steps.length + ' 步' + (secs >= 1 ? ' · ' + seconds(secs) : '')), el('span', 'ws-chev'));
    const ol = el('ol', 'ws-trail');
    const items = Array.isArray(work?.items) ? work.items : null;
    for (let i = 0; i < steps.length; i++) ol.append(row(steps[i], items && items[i] ? items[i].ms : null));
    ol.hidden = true;
    head.addEventListener('click', () => {
      const open = ol.hidden;
      head.setAttribute('aria-expanded', String(open));
      box.classList.toggle('is-open', open);
      if (open) {
        ol.hidden = false;
        if (!calm() && ol.animate) {
          const h = ol.scrollHeight;
          ol.animate([{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }], { duration: ms('slow'), easing: ease('out') });
          [...ol.children].forEach((li, i) => li.animate([{ opacity: 0, transform: 'translateY(-3px)' }, { opacity: 1, transform: 'none' }],
            { duration: ms('base'), delay: Math.min(i, 8) * 30, easing: ease('out'), fill: 'backwards' }));
        }
      } else if (calm() || !ol.animate) ol.hidden = true;
      else ol.animate([{ height: ol.scrollHeight + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: ms('exit'), easing: ease('in') }).finished
        .then(() => { if (head.getAttribute('aria-expanded') === 'false') ol.hidden = true; }, () => {});
    });
    box.append(head, ol);
    return box;
  }

  return { record, trail, grow, fold, done, seconds, MAX };
});
