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

  function swarmBadge(sv) {
    if (!sv) return '';
    if (sv.status === 'active') return '蜂群 ' + sv.active + '/' + sv.limit + '路';
    if (sv.status === 'done') return '蜂群完成';
    if (sv.status === 'unsupported') return '蜂群 ×' + sv.asked + '（顺序）';
    return '蜂群 ×' + sv.limit;
  }
  function swarmStat(sv) {
    if (!sv) return '';
    if (sv.status === 'active') return sv.active + ' / ' + sv.limit + ' 路并行';
    if (sv.status === 'done') return '已完成';
    if (sv.status === 'unsupported') return '顺序执行';
    return sv.limit + ' 路待命';
  }
  function laneTagText(lane) {
    if (!lane || typeof lane !== 'object') return '';
    const head = [lane.difficulty, lane.modelLabel].filter(Boolean).join('·');
    return [head, lane.effort].filter(Boolean).join(' ');
  }
  function laneFullModel(lane) {
    if (!lane || typeof lane !== 'object') return '';
    if (lane.model && lane.modelLabel && lane.model !== lane.modelLabel) return lane.modelLabel + '（' + lane.model + '）';
    return lane.model || lane.modelLabel || '';
  }
  function laneNoteParts(lane) {
    if (!lane || typeof lane !== 'object') return [];
    const parts = [];
    const fullModel = laneFullModel(lane);
    if (fullModel) parts.push('模型 ' + fullModel);
    if (lane.effort) parts.push('思考强度 ' + lane.effort);
    if (lane.difficulty) parts.push('难度 ' + lane.difficulty);
    if (lane.escalated) parts.push('↑升级');
    if (lane.spread) parts.push('⇄分流');
    if (lane.reason) parts.push(lane.reason);
    return parts;
  }
  const laneKeyOf = (lane, idx) => String(lane.label || '') + '#' + idx;

  function renderSwarm(box, sv, { request = null, hostBox = box, selectedLane = null, onSelectLane = null } = {}) {
    if (!sv || typeof sv !== 'object') { box.hidden = true; box.replaceChildren(); return; }
    box.hidden = false;
    const status = ['active', 'armed', 'done', 'idle', 'unsupported'].includes(sv.status) ? sv.status : 'armed';
    box.className = 'fsteps-swarm s-' + status;
    const top = document.createElement('div');
    top.className = 'fs-swarm-head';
    const left = document.createElement('span');
    left.className = 'fs-swarm-scope';
    const dot = document.createElement('span');
    dot.className = 'fs-swarm-dot';
    dot.setAttribute('aria-hidden', 'true');
    left.append(dot, document.createTextNode('蜂群 · ' + (sv.scope || '并行')));
    const right = document.createElement('span');
    right.className = 'fs-swarm-right';
    const stat = document.createElement('span');
    stat.className = 'fs-swarm-stat';
    stat.textContent = swarmStat(sv);
    right.append(stat);

    if (request && status !== 'done' && status !== 'unsupported') {
      const cur = Math.max(2, Math.min(6, Number(sv.asked) || Number(sv.limit) || 3));
      const ctrl = document.createElement('span');
      ctrl.className = 'fs-swarm-ctrl';
      ctrl.setAttribute('role', 'group');
      ctrl.setAttribute('aria-label', '调整并行路数');
      const emit = (event, n) => {
        event.stopPropagation();
        hostBox.dispatchEvent(new CustomEvent('floor-steps:swarm-set', {
          detail: { request, n },
          bubbles: true,
          cancelable: true,
        }));
      };
      const minus = document.createElement('button');
      minus.type = 'button';
      minus.className = 'fs-swarm-btn is-step';
      minus.textContent = '−';
      minus.disabled = cur <= 2;
      minus.setAttribute('aria-label', '减少一路并行');
      minus.title = cur <= 2 ? '最少 2 路并行' : '改为 ' + (cur - 1) + ' 路并行';
      minus.addEventListener('click', e => emit(e, cur - 1));

      const num = document.createElement('span');
      num.className = 'fs-swarm-num';
      num.textContent = cur + '路';

      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'fs-swarm-btn is-step';
      plus.textContent = '+';
      plus.disabled = cur >= 6;
      plus.setAttribute('aria-label', '增加一路并行');
      plus.title = cur >= 6 ? '最多 6 路并行' : '改为 ' + (cur + 1) + ' 路并行';
      plus.addEventListener('click', e => emit(e, cur + 1));

      const off = document.createElement('button');
      off.type = 'button';
      off.className = 'fs-swarm-btn is-off';
      off.textContent = '单路';
      off.setAttribute('aria-label', '关闭并行，改回单路');
      off.title = '关闭并行，改回单路';
      off.addEventListener('click', e => emit(e, 0));

      ctrl.append(minus, num, plus, off);
      right.append(ctrl);
    }
    top.append(left, right);

    const sub = document.createElement('p');
    sub.className = 'fs-swarm-sub';
    sub.textContent = sv.summary || '';
    if (sv.capReason) {
      const cap = document.createElement('span');
      cap.className = 'fs-swarm-cap';
      cap.textContent = ' · ' + sv.capReason;
      sub.append(cap);
    }

    const parts = [top];
    if (sub.textContent) parts.push(sub);

    const adjs = Array.isArray(sv.adjustments) ? sv.adjustments.filter(a => a && typeof a.text === 'string' && a.text.trim()) : [];
    if (adjs.length) {
      const adjWrap = document.createElement('div');
      adjWrap.className = 'fs-swarm-adjs';
      adjWrap.setAttribute('role', 'note');
      adjWrap.setAttribute('aria-label', '调度与限流说明');
      for (const a of adjs.slice(0, 4)) {
        const kind = ['quota', 'cap', 'slot', 'budget', 'fallback'].includes(a.kind) ? a.kind : 'cap';
        const line = document.createElement('p');
        line.className = 'fs-swarm-adj k-' + kind;
        line.textContent = a.text;
        adjWrap.append(line);
      }
      parts.push(adjWrap);
    }

    const costItems = Array.isArray(sv.cost?.items) ? sv.cost.items.filter(x => x && typeof x.text === 'string') : [];
    if (costItems.length) {
      const bar = document.createElement('div');
      bar.className = 'fs-swarm-cost';
      bar.setAttribute('aria-label', '本次蜂群额度消耗');
      for (const it of costItems) {
        const chip = document.createElement('span');
        chip.className = 'fs-cost-chip k-' + (it.kind || 'runs') + (it.low ? ' is-low' : '');
        chip.textContent = it.text;
        if (it.tip) chip.title = it.tip;
        bar.append(chip);
      }
      parts.push(bar);
    }
    const lanes = Array.isArray(sv.lanes) ? sv.lanes.filter(l => l && typeof l.label === 'string') : [];
    if (lanes.length) {
      const grid = document.createElement('ul');
      grid.className = 'fs-lanes';
      grid.setAttribute('aria-label', '蜂群各路状态');
      let openLane = null;
      lanes.forEach((lane, idx) => {
        const st = WORDS[lane.state] ? lane.state : 'todo';
        const item = document.createElement('li');
        item.className = 'fs-lane st-' + st;
        const topRow = document.createElement('div');
        topRow.className = 'fs-lane-top';
        const lDot = document.createElement('span');
        lDot.className = 'fs-lane-dot';
        lDot.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'fs-lane-name';
        name.textContent = lane.label;
        topRow.append(lDot, name);
        const tagText = laneTagText(lane);
        if (tagText) {
          const tag = document.createElement('span');
          tag.className = 'fs-lane-tag';
          tag.textContent = tagText;
          topRow.append(tag);
        }
        item.append(topRow);

        if (lane.detail || lane.escalated || lane.spread) {
          const subRow = document.createElement('div');
          subRow.className = 'fs-lane-sub';
          if (lane.detail) {
            const detail = document.createElement('span');
            detail.className = 'fs-lane-detail';
            detail.textContent = lane.detail;
            subRow.append(detail);
          }
          if (lane.escalated) {
            const up = document.createElement('span');
            up.className = 'fs-lane-mark is-up';
            up.textContent = '↑升级';
            subRow.append(up);
          }
          if (lane.spread) {
            const sp = document.createElement('span');
            sp.className = 'fs-lane-mark is-spread';
            sp.textContent = '⇄分流';
            subRow.append(sp);
          }
          item.append(subRow);
        }

        const noteParts = laneNoteParts(lane);
        const tip = [lane.label + (lane.detail ? '（' + lane.detail + '）' : ''), ...noteParts].filter(Boolean).join(' · ');
        item.title = tip;
        item.setAttribute('aria-label', tip || (lane.label + '：' + (lane.detail || WORDS[st])));

        if (noteParts.length && typeof onSelectLane === 'function') {
          const id = laneKeyOf(lane, idx);
          const isOpen = selectedLane === id;
          if (isOpen) openLane = lane;
          item.classList.add('has-note');
          if (isOpen) item.classList.add('is-open');
          item.tabIndex = 0;
          item.setAttribute('role', 'button');
          item.setAttribute('aria-expanded', String(isOpen));
          const toggle = event => {
            if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
            if (event.type === 'keydown') event.preventDefault();
            event.stopPropagation();
            onSelectLane(isOpen ? null : id);
          };
          item.addEventListener('click', toggle);
          item.addEventListener('keydown', toggle);
        }
        grid.append(item);
      });
      parts.push(grid);

      if (openLane) {
        const note = document.createElement('div');
        note.className = 'fs-lane-note';
        note.setAttribute('role', 'region');
        note.setAttribute('aria-label', '轨道选型注脚');
        const nHead = document.createElement('div');
        nHead.className = 'fs-lane-note-head';
        const nTitle = document.createElement('b');
        nTitle.textContent = openLane.label + (openLane.detail ? ' · ' + openLane.detail : '');
        nHead.append(nTitle);
        if (openLane.escalated) {
          const up = document.createElement('span');
          up.className = 'fs-lane-mark is-up';
          up.textContent = '↑升级';
          nHead.append(up);
        }
        if (openLane.spread) {
          const sp = document.createElement('span');
          sp.className = 'fs-lane-mark is-spread';
          sp.textContent = '⇄分流';
          nHead.append(sp);
        }
        note.append(nHead);

        const metaBits = [];
        const fullModel = laneFullModel(openLane);
        if (fullModel) metaBits.push('模型：' + fullModel);
        if (openLane.effort) metaBits.push('思考强度：' + openLane.effort);
        if (openLane.difficulty) metaBits.push('难度：' + openLane.difficulty);
        if (metaBits.length) {
          const nMeta = document.createElement('p');
          nMeta.className = 'fs-lane-note-meta';
          nMeta.textContent = metaBits.join(' · ');
          note.append(nMeta);
        }
        if (openLane.reason) {
          const nReason = document.createElement('p');
          nReason.className = 'fs-lane-note-reason';
          nReason.textContent = openLane.reason;
          note.append(nReason);
        }
        parts.push(note);
      }
    }
    box.replaceChildren(...parts);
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
    const swarmPill = document.createElement('span');
    swarmPill.className = 'fsteps-swarm-pill';
    swarmPill.hidden = true;
    const changed = document.createElement('span');
    changed.className = 'fsteps-changed';
    changed.textContent = '规划有更新';
    changed.hidden = true;
    const count = document.createElement('span');
    count.className = 'fsteps-count';
    head.append(title, swarmPill, changed, count);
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
    const swarmBox = document.createElement('div');
    swarmBox.className = 'fsteps-swarm';
    swarmBox.hidden = true;
    const list = document.createElement('ol');
    list.className = 'fsteps-list';
    box.append(head, leadLine, swarmBox, list);
    host.append(box);
    let key = null, sig = '', request = null, shown = [], timer = null, selectedLane = null, lastSv = null;

    function paintSwarm() {
      renderSwarm(swarmBox, lastSv, {
        request,
        hostBox: box,
        selectedLane,
        onSelectLane: nextId => { selectedLane = nextId; paintSwarm(); },
      });
    }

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
      if (!steps.length) { box.hidden = true; key = nextKey || null; sig = ''; shown = []; selectedLane = null; lastSv = null; tick(); return; }
      const sv = data.swarmView || (Number.isInteger(data.swarm) && data.swarm >= 2
        ? { asked: data.swarm, limit: data.swarm, active: 0, status: 'armed', scope: '子代理并行', summary: data.swarm + ' 路已开启', lanes: [] } : null);
      const nextReq = typeof data.request === 'string' ? data.request : null;
      const stamp = JSON.stringify([nextKey, nextReq, data.title, data.floor || '', data.tuning || '', sv || null, steps]);
      if (stamp === sig) return;
      sig = stamp;
      const fresh = nextKey !== key;
      key = nextKey;
      if (fresh) selectedLane = null;
      request = nextReq;
      lastSv = sv;
      box.hidden = false;
      title.textContent = data.title || '这一层的步骤';
      // which floor these steps are: the card sits under the whole building, so the row just above it may be another floor
      // (2026-12-15 第八次实测: the 写作层's steps read as if under 「2F 研究层」)
      if (typeof data.floor === 'string' && data.floor) {
        const tag = document.createElement('span');
        tag.className = 'fsteps-floor';
        tag.textContent = data.floor;
        title.prepend(tag, ' ');
      }
      // /model /effort /plan 的临时设定：标题后一枚小签「写代码 · high」（request-tuning.js label）
      if (typeof data.tuning === 'string' && data.tuning) {
        const tag = document.createElement('span');
        tag.className = 'fsteps-tune';
        tag.textContent = data.tuning;
        tag.title = '这条需求的临时设定（/model、/effort、/plan）';
        title.append(' ', tag);
      }
      if (sv) {
        swarmPill.hidden = false;
        swarmPill.textContent = swarmBadge(sv);
        swarmPill.className = 'fsteps-swarm-pill s-' + (sv.status || 'armed');
        const adjSummary = Array.isArray(sv.adjustments) && sv.adjustments.length
          ? ' · ' + sv.adjustments.map(a => a && a.text).filter(Boolean).join('；') : '';
        swarmPill.title = (sv.scope ? sv.scope + '：' : '') + (sv.summary || '') + adjSummary;
      } else {
        swarmPill.hidden = true;
      }
      paintSwarm();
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

  return { mount, swarmBadge, swarmStat, laneTagText };
});
