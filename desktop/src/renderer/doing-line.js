'use strict';
// 「总管正在做什么」: what stands in the 总管's bubble while it works out its answer (app.js answeringBubble): the steps done, each with a
// tick and how long it took, and under them one quiet line: a breathing dot, which AI, what it is doing now in plain words (sent by the
// computer: doing.js, as coordinator:doing) and how long this step has been going. A new line slides in softly over the old one; the same
// line is never redrawn, so nothing flickers.
// DoingLine.make({ label, words }) gives { el, set({ words, who, draft }), stop(), work() }; the element is kept and moved, never rebuilt.
// draft: what the 总管 is saying, while it is still writing it (reply-draft.js). It shows above the line and types itself out, a
// little behind the AI, so pieces arriving in bursts still read as one steady hand (2026-12-11).
// Typing pace: the shown text catches up with what has arrived, faster the further behind it is.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DoingLine = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const EASE = 'cubic-bezier(.16, 1, .3, 1)';   // --ease-out
  const SHOW_TIME_AFTER = 1;                     // seconds: a step that has only just begun needs no clock

  function seconds(s) {
    if (s < 60) return s + ' 秒';
    return Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + (s % 60) + ' 秒' : '');
  }

  // typer(box) gives { set(text) }: box shows text as if typed, catching up with what has arrived (faster the further behind it is).
  // set gives false when there is nothing new to show.
  function typer(box) {
    let target = '', shown = 0, frame = null;
    const pace = () => {
      frame = null;
      const left = target.length - shown;
      if (left <= 0) return;
      shown += calm() ? left : Math.max(1, Math.ceil(left / 14));
      box.textContent = target.slice(0, shown);
      frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(pace) : setTimeout(pace, 16);
    };
    return {
      set(text) {
        const t = String(text || '');
        if (!t || t === target) return false;
        if (!t.startsWith(target.slice(0, shown))) shown = 0;   // the AI started over (a second try): type the new words afresh
        target = t;
        if (!frame) pace();
        return true;
      },
      get text() { return target; },
    };
  }

  // showDraft: false where the answer is written somewhere else (the project's 总管: answer-view.js)
  function make({ label = '', words = '正在理解你的意思', start = Date.now(), showDraft = true } = {}) {
    const doc = document;
    const el = doc.createElement('div');
    el.className = 'doing';
    const from = doc.createElement('div');
    from.className = 'doing-from';
    from.textContent = label;
    from.hidden = !label;
    const row = doc.createElement('div');
    row.className = 'doing-row';
    row.setAttribute('role', 'status');
    row.setAttribute('aria-live', 'polite');
    const dot = doc.createElement('span');
    dot.className = 'doing-dot';
    dot.setAttribute('aria-hidden', 'true');
    const box = doc.createElement('span');
    box.className = 'doing-words';
    const now = doc.createElement('span');
    now.className = 'doing-now';
    now.textContent = words;
    box.append(now);
    const time = doc.createElement('span');
    time.className = 'doing-time';
    time.setAttribute('aria-hidden', 'true');   // a clock read out every second says nothing
    // 谁 · 哪个模型 · 思考强度（2026-12-18）: the face, model and effort bars of the AI answering, the same badge as the 步骤树 cards
    const runBox = doc.createElement('span');
    runBox.className = 'doing-run';
    runBox.hidden = true;
    row.append(dot, runBox, box, time);
    let runKey = '';
    function showRun(r) {
      const key = r ? [r.ai, r.model, r.effort].join('|') : '';
      if (key === runKey) return;
      runKey = key;
      const badge = r && r.ai && typeof window !== 'undefined' && window.StepFlow?.runBadge ? window.StepFlow.runBadge({ ai: r.ai, model: r.model, effort: r.effort }, { small: true, live: true, key: 'doing' }) : null;
      runBox.replaceChildren(...(badge ? [badge] : []));
      runBox.hidden = !badge;
      if (badge && !calm() && badge.animate) badge.animate([{ opacity: 0, transform: 'scale(.85)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE });
    }
    const draftBox = doc.createElement('div');
    draftBox.className = 'doing-draft';
    draftBox.hidden = true;
    // 工作步骤（2026-12-18 用户选「改成步骤清单」，work-steps.js）：做完的每一步打勾留在上面，正在做的在这一行
    const steps = typeof window !== 'undefined' && window.WorkSteps ? window.WorkSteps : null;
    const rec = steps ? steps.record(start) : null;
    const trail = steps ? steps.trail([]) : null;
    rec?.add(words, start);
    el.append(from, ...(showDraft ? [draftBox] : []), ...(trail ? [trail] : []), row);
    const typing = typer(draftBox);
    function draft(text) {
      if (!showDraft || !typing.set(text)) return;
      draftBox.hidden = false;
      el.classList.add('drafting');
    }

    let current = words, who = '', stopped = false, since = start;   // since: when the step on now began
    const tick = () => {
      const s = Math.floor((Date.now() - since) / 1000);
      time.textContent = s >= SHOW_TIME_AFTER ? seconds(s) : '';
    };
    const clock = setInterval(tick, 1000);

    function set(next = {}) {
      if (stopped) return;
      if (typeof next.draft === 'string' && next.draft) draft(next.draft);
      if (next.run) showRun(next.run);
      if (next.who && next.who !== who && label) {
        who = next.who;
        from.textContent = label + ' · ' + who;
      }
      const w = typeof next.words === 'string' && next.words.trim() ? next.words.trim() : '';
      if (!w || w === current) return;
      if (rec) {
        const at = Date.now();
        rec.add(w, at);
        steps.grow(trail, current);
        const took = doc.createElement('span');
        took.className = 'ws-dur';
        took.textContent = at - since < 1000 ? '<1 秒' : seconds(Math.round((at - since) / 1000));
        trail.lastChild.append(took);
      }
      since = Date.now();
      tick();
      current = w;
      const fresh = doc.createElement('span');
      fresh.className = 'doing-now';
      fresh.textContent = w;
      const old = [...box.children];
      if (calm() || !fresh.animate || !box.isConnected) { box.replaceChildren(fresh); return; }
      // the old line drifts up and fades as the new one rises in under it: one movement, like a page of water turning
      for (const o of old) {
        o.classList.add('leaving');
        o.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-6px)' }],
          { duration: 200, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' }).finished.then(() => o.remove(), () => o.remove());
      }
      box.append(fresh);
      fresh.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 60, easing: EASE, fill: 'backwards' });
    }
    function stop() { stopped = true; clearInterval(clock); }
    // work(): every step and how long it took, kept with the answer (WorkSteps.fold draws it)
    return { el, set, stop, get words() { return current; }, work: () => (rec ? rec.list() : null) };
  }

  return { make, seconds, typer };
});
