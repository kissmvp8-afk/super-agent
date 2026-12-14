'use strict';
// The step checklist in a floor's conversation (the computer's chat with a floor picked, and the phone's floor page): one sentence of
// what comes first or what the floor is on now, then the whole plan, one quiet line per step. Done steps are ticked and struck through, the step being done turns, steps to come are a
// dashed ring; a step waiting for the user has the accent ring, a stuck one the warning ring. The list comes from the computer
// (floor-steps.js: floor.steps); the project 总管's conversation never shows one.
//
//   const view = FloorSteps.mount(host)   ->  view.update(steps | null, key)   (key: which floor, so another floor redraws fresh)
// Lines are updated in place, so a step that finishes eases into its done look instead of the list being rebuilt.
// (2026-12-03) Each line also says how long: the step being done or waiting counts up live, a finished one keeps what it took. Steps
// the plan gained lately carry a small 新加 and the head says the plan changed. A click on a step brings its request into view.
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FloorSteps = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const WORDS = { done: '已完成', doing: '正在做', wait: '等你处理', stuck: '卡住了', todo: '还没开始' };
  const NS = 'http://www.w3.org/2000/svg';
  const folded = new Set();   // floors whose list the user folded to one line, for this window's life
  // how long, in a few words: under a minute is 刚开始 / 不到 1 分钟
  function span(ms) {
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) return '';
    if (m < 60) return m + ' 分钟';
    const h = Math.floor(m / 60), d = Math.floor(h / 24);
    return d >= 1 ? d + ' 天' + (h % 24 ? ' ' + (h % 24) + ' 小时' : '') : h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
  }
  function timeWords(s, now) {
    if (s.state === 'done') return typeof s.took === 'number' ? (span(s.took) ? '用了 ' + span(s.took) : '不到 1 分钟') : '';
    if (typeof s.since !== 'number') return '';
    const t = span(now - s.since);
    if (s.state === 'doing') return t ? '已 ' + t : '刚开始';
    if (s.state === 'wait') return t ? '等了 ' + t : '刚到你这';
    if (s.state === 'stuck') return t ? '停了 ' + t : '';
    return '';
  }
  // the request a step belongs to, wherever the conversation drew it (the computer: li.message, the phone: .turn), outside the list
  function jump(request, box) {
    if (!request) return false;
    const sel = '[data-id="' + (window.CSS && CSS.escape ? CSS.escape(request) : String(request).replace(/"/g, '\\"')) + '"]';
    const target = [...document.querySelectorAll(sel)].find(n => !box.contains(n));
    if (!target) return false;
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    target.classList.remove('fs-flash');
    void target.offsetWidth;
    target.classList.add('fs-flash');
    setTimeout(() => target.classList.remove('fs-flash'), 1800);
    return true;
  }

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
    const changed = document.createElement('span');
    changed.className = 'fsteps-changed';
    changed.textContent = '规划有更新';
    changed.hidden = true;
    const count = document.createElement('span');
    count.className = 'fsteps-count';
    head.append(title, changed, count);
    const leadLine = document.createElement('p');
    leadLine.className = 'fsteps-lead';
    const leadText = document.createElement('span');
    // a step waiting for the user or stuck gets a way to act right in the list (2026-12-11 实测: after a restart the floor said
    // 卡住了 with nothing to press)
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'link fsteps-go';
    go.textContent = '去处理';
    go.hidden = true;
    go.addEventListener('click', () => { if (request && !jump(request, box)) open(); });
    leadLine.append(leadText, go);
    const list = document.createElement('ol');
    list.className = 'fsteps-list';
    box.append(head, leadLine, list);
    host.append(box);
    let key = null, sig = '', request = null, shown = [], timer = null;

    // the times count up while something is under way; nothing ticks while the list is hidden or all is still
    function paintTimes() {
      const now = Date.now();
      shown.forEach((s, i) => { const t = list.children[i]?.querySelector('.fs-time'); if (t) t.textContent = timeWords(s, now); });
    }
    function tick() {
      const live = !box.hidden && shown.some(s => typeof s.since === 'number');
      if (live && !timer) timer = setInterval(() => { if (!box.isConnected) { clearInterval(timer); timer = null; return; } paintTimes(); }, 30000);
      if (!live && timer) { clearInterval(timer); timer = null; }
    }
    function pick(event) {
      const li = event.target.closest && event.target.closest('.fs-step');
      if (!li || !list.contains(li) || !request) return;
      if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
      if (event.type === 'keydown') event.preventDefault();
      if (!jump(request, box)) open();
    }
    // The request is not drawn in the conversation (a restart, an older request): open it where it can be dealt with instead.
    // The page that mounted the list decides how (app.js opens the request's own view; the phone has none and keeps the title hint).
    function open() {
      const handled = !box.dispatchEvent(new CustomEvent('floor-steps:open', { detail: { request }, bubbles: true, cancelable: true }));
      if (!handled) list.title = '这条需求在上面的对话里没有显示';
    }
    list.addEventListener('click', pick);
    list.addEventListener('keydown', pick);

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
      if (!steps.length) { box.hidden = true; key = nextKey || null; sig = ''; shown = []; tick(); return; }
      const stamp = JSON.stringify([nextKey, data.title, data.tuning || '', steps]);
      if (stamp === sig) return;
      sig = stamp;
      const fresh = nextKey !== key;
      key = nextKey;
      box.hidden = false;
      title.textContent = data.title || '这一层的步骤';
      // /model /effort /plan 的临时设定：标题后一枚小签「写代码 · high」（request-tuning.js label）
      if (typeof data.tuning === 'string' && data.tuning) {
        const tag = document.createElement('span');
        tag.className = 'fsteps-tune';
        tag.textContent = data.tuning;
        tag.title = '这条需求的临时设定（/model、/effort、/plan）';
        title.append(' ', tag);
      }
      request = typeof data.request === 'string' ? data.request : null;
      leadText.textContent = typeof data.lead === 'string' ? data.lead : '';
      leadLine.hidden = !leadText.textContent;
      go.hidden = !request || !steps.some(s => s.state === 'stuck' || s.state === 'wait');
      changed.hidden = !data.changed;
      shown = steps;
      const done = steps.filter(s => s.state === 'done').length;
      count.textContent = done + ' / ' + steps.length;
      if (fresh) list.replaceChildren();
      // the step to keep in view when folded: the first one not done (or the last)
      const now = Math.max(0, steps.findIndex(s => s.state !== 'done'));
      steps.forEach((s, i) => {
        let li = list.children[i];
        if (!li) { li = document.createElement('li'); list.append(li); }
        const state = WORDS[s.state] ? s.state : 'todo';
        if (li.dataset.state !== state) {
          li.dataset.state = state;
          const name = Object.assign(document.createElement('span'), { className: 'fs-name' });
          name.append(Object.assign(document.createElement('span'), { className: 'fs-text' }), Object.assign(document.createElement('span'), { className: 'fs-new', textContent: '新加' }));
          li.replaceChildren(mark(state), name, Object.assign(document.createElement('span'), { className: 'fs-time' }));
        }
        li.className = 'fs-step ' + state + (i === now ? ' now' : '') + (s.fresh ? ' fresh' : '') + (request ? ' can-jump' : '');
        li.querySelector('.fs-text').textContent = s.name;
        const when = timeWords(s, Date.now());
        li.querySelector('.fs-time').textContent = when;
        li.setAttribute('aria-label', s.name + '：' + WORDS[state] + (when ? '，' + when : '') + (s.fresh ? '，新加的步骤' : ''));
        if (request) { li.tabIndex = 0; li.title = '点一下看这条需求'; } else { li.removeAttribute('tabindex'); li.removeAttribute('title'); }
        if (state === 'doing' || state === 'wait' || state === 'stuck') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      while (list.children.length > steps.length) list.lastElementChild.remove();
      paintFold();
      tick();
    }
    return { el: box, update };
  }

  return { mount };
});
