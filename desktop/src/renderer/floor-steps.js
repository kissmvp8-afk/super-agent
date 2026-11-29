'use strict';
// The step checklist in a floor's conversation (the computer's chat with a floor picked, and the phone's floor page): what the floor
// is doing now, one quiet line per step. Done steps are ticked and struck through, the step being done turns, steps to come are a
// dashed ring; a step waiting for the user has the accent ring, a stuck one the warning ring. The list comes from the computer
// (floor-steps.js: floor.steps); the project 总管's conversation never shows one.
//
//   const view = FloorSteps.mount(host)   ->  view.update(steps | null, key)   (key: which floor, so another floor redraws fresh)
// Lines are updated in place, so a step that finishes eases into its done look instead of the list being rebuilt.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FloorSteps = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const WORDS = { done: '已完成', doing: '正在做', wait: '等你处理', stuck: '卡住了', todo: '还没开始' };
  const NS = 'http://www.w3.org/2000/svg';
  const folded = new Set();   // floors whose list the user folded to one line, for this window's life

  function mark(state) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('fs-mark');
    const add = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); svg.append(n); };
    if (state === 'done') { add('circle', { cx: 8, cy: 8, r: 7, class: 'fs-fill' }); add('path', { d: 'M5 8.2l2 2 4-4.2', class: 'fs-tick' }); }
    else if (state === 'doing') { add('circle', { cx: 8, cy: 8, r: 6, class: 'fs-track' }); add('path', { d: 'M8 2a6 6 0 0 1 6 6', class: 'fs-arc' }); }
    else if (state === 'wait') { add('circle', { cx: 8, cy: 8, r: 6, class: 'fs-ring' }); add('circle', { cx: 8, cy: 8, r: 2.2, class: 'fs-dot' }); }
    else if (state === 'stuck') { add('circle', { cx: 8, cy: 8, r: 6, class: 'fs-ring' }); add('path', { d: 'M8 5v3.6M8 10.8v.2', class: 'fs-bang' }); }
    else add('circle', { cx: 8, cy: 8, r: 6, class: 'fs-dash' });
    return svg;
  }

  function mount(host) {
    const box = document.createElement('section');
    box.className = 'fsteps';
    box.setAttribute('aria-label', '这一层的步骤');
    box.hidden = true;
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'fsteps-head';
    const title = document.createElement('span');
    title.className = 'fsteps-title';
    const count = document.createElement('span');
    count.className = 'fsteps-count';
    head.append(title, count);
    const list = document.createElement('ol');
    list.className = 'fsteps-list';
    box.append(head, list);
    host.append(box);
    let key = null, sig = '';

    head.addEventListener('click', () => {
      if (!key) return;
      if (folded.has(key)) folded.delete(key); else folded.add(key);
      paintFold();
    });
    function paintFold() {
      const fold = folded.has(key);
      box.classList.toggle('folded', fold);
      head.setAttribute('aria-expanded', String(!fold));
      head.title = fold ? '展开全部步骤' : '只看当前这一步';
    }

    function update(data, nextKey) {
      const steps = data && Array.isArray(data.steps) ? data.steps.filter(s => s && typeof s.name === 'string') : [];
      if (!steps.length) { box.hidden = true; key = nextKey || null; sig = ''; return; }
      const stamp = JSON.stringify([nextKey, data.title, steps]);
      if (stamp === sig) return;
      sig = stamp;
      const fresh = nextKey !== key;
      key = nextKey;
      box.hidden = false;
      title.textContent = data.title || '这一层的步骤';
      const done = steps.filter(s => s.state === 'done').length;
      count.textContent = done + ' / ' + steps.length;
      if (fresh) list.replaceChildren();
      // the step to keep in view when folded: the first one not done (or the last)
      const now = Math.max(0, steps.findIndex(s => s.state !== 'done'));
      steps.forEach((s, i) => {
        let li = list.children[i];
        if (!li) { li = document.createElement('li'); list.append(li); }
        const state = WORDS[s.state] ? s.state : 'todo';
        if (li.dataset.state !== state) { li.dataset.state = state; li.replaceChildren(mark(state), Object.assign(document.createElement('span'), { className: 'fs-name' })); }
        li.className = 'fs-step ' + state + (i === now ? ' now' : '');
        li.querySelector('.fs-name').textContent = s.name;
        li.setAttribute('aria-label', s.name + '：' + WORDS[state]);
        if (state === 'doing' || state === 'wait' || state === 'stuck') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      while (list.children.length > steps.length) list.lastElementChild.remove();
      paintFold();
    }
    return { el: box, update };
  }

  return { mount };
});
