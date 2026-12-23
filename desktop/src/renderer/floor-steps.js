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
  // A lane's difficulty, model and thinking level (swarm-view.js laneMeta): 「重·Opus high」.
  function laneTagText(lane) {
    if (!lane || typeof lane !== 'object') return '';
    const head = [lane.difficulty, lane.modelLabel].filter(Boolean).join('·');
    return [head, lane.effort].filter(Boolean).join(' ');
  }
  // 蜂群分工（swarm-team.js）: the floor on top, its 协调者 under it, then one small avatar per member. The lanes below carry the same
  // avatars, so a lane reads as 「执行者 2 在写第 3 章」.
  const GLYPH = { coordinator: '协', worker: '执', checker: '检' };
  const ROLE_WORDS = { coordinator: '协调者', worker: '执行者', checker: '检查者' };
  function renderTeam(team) {
    const members = Array.isArray(team?.members) ? team.members.filter(m => m && GLYPH[m.role]) : [];
    const boss = members.find(m => m.role === 'coordinator');
    if (!boss) return null;
    const box = document.createElement('div');
    box.className = 'fs-team';
    box.setAttribute('aria-label', '蜂群分工：本层 → 协调者 → 执行者和检查者');
    const lead = document.createElement('div');
    lead.className = 'fs-team-lead';
    const chain = document.createElement('span');
    chain.className = 'fs-team-chain';
    const floor = document.createElement('span');
    floor.className = 'fs-team-floor';
    floor.textContent = '本层';
    floor.title = '层是上级：' + (team.lead?.says || '');
    const arrow = document.createElement('span');
    arrow.className = 'fs-team-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '›';
    const av = document.createElement('span');
    av.className = 'fs-av r-coordinator st-' + (boss.state || 'todo');
    av.textContent = GLYPH.coordinator;
    av.setAttribute('aria-hidden', 'true');
    const who = document.createElement('b');
    who.textContent = '协调者';
    chain.append(floor, arrow, av, who);
    const row = document.createElement('span');
    row.className = 'fs-team-row';
    for (const m of members) {
      if (m.role === 'coordinator') continue;
      const a = document.createElement('span');
      a.className = 'fs-av r-' + m.role + ' st-' + (m.state || 'todo');
      a.textContent = GLYPH[m.role];
      a.title = m.name + (m.who ? '（' + m.who + '）' : '') + '：' + [m.task, m.doing].filter(Boolean).join(' · ');
      row.append(a);
    }
    lead.append(chain, row);
    const doing = document.createElement('p');
    doing.className = 'fs-team-doing';
    doing.textContent = boss.doing || '';
    box.append(lead, doing);
    return box;
  }
  // 几个方向各开了蜂群（floor-steps.js swarms）: one card per swarm, each named by its request, the one on hand first; each has its own 协调者.
  function renderSwarms(box, list) {
    box.hidden = false;
    box.className = 'fsteps-swarms';
    box.setAttribute('aria-label', list.length + ' 个蜂群，各有一位协调者');
    box.replaceChildren(...list.map((it, i) => {
      const one = document.createElement('div');
      renderSwarm(one, it.view, '蜂群 ' + (i + 1) + '「' + (it.title || '') + '」' + (it.current ? '（在看的这条）' : ''), it.request || null);
      one.dataset.request = it.request || '';
      return one;
    }));
  }
  // request: the swarm's request, for 「− N路 +」 and 「单路」 (floor-steps:swarm-set → swarm:set, main.js setRequestSwarm).
  function renderSwarm(box, sv, name = '', request = null) {
    if (!sv || typeof sv !== 'object') { box.hidden = true; box.replaceChildren(); return; }
    box.removeAttribute?.('aria-label');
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
    left.append(dot, document.createTextNode((name || '蜂群') + ' · ' + (sv.scope || '并行')));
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
      const button = (text, cls, n, disabled, label, tip) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'fs-swarm-btn ' + cls;
        b.textContent = text;
        b.disabled = disabled;
        b.setAttribute('aria-label', label);
        b.title = tip;
        b.addEventListener('click', e => {
          e.stopPropagation();
          box.dispatchEvent(new CustomEvent('floor-steps:swarm-set', { detail: { request, n }, bubbles: true, cancelable: true }));
        });
        return b;
      };
      const num = document.createElement('span');
      num.className = 'fs-swarm-num';
      num.textContent = cur + '路';
      ctrl.append(button('−', 'is-step', cur - 1, cur <= 2, '减少一路并行', cur <= 2 ? '最少 2 路并行' : '改为 ' + (cur - 1) + ' 路并行'), num,
        button('+', 'is-step', cur + 1, cur >= 6, '增加一路并行', cur >= 6 ? '最多 6 路并行' : '改为 ' + (cur + 1) + ' 路并行'),
        button('单路', 'is-off', 0, false, '关闭并行，改回单路', '关闭并行，改回单路'));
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
    // why it runs fewer lanes or on other AIs than asked (swarm-router.js effectiveParallel / pick)
    const adjs = Array.isArray(sv.adjustments) ? sv.adjustments.filter(a => a && typeof a.text === 'string' && a.text.trim()) : [];
    if (adjs.length) {
      const adjWrap = document.createElement('div');
      adjWrap.className = 'fs-swarm-adjs';
      adjWrap.setAttribute('role', 'note');
      for (const a of adjs.slice(0, 4)) {
        const line = document.createElement('p');
        line.className = 'fs-swarm-adj k-' + (['quota', 'cap', 'slot', 'budget', 'fallback'].includes(a.kind) ? a.kind : 'cap');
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
    const crew = renderTeam(sv.team);
    if (crew) parts.push(crew);
    const lanes = Array.isArray(sv.lanes) ? sv.lanes.filter(l => l && typeof l.label === 'string') : [];
    if (lanes.length) {
      const grid = document.createElement('ul');
      grid.className = 'fs-lanes';
      grid.setAttribute('aria-label', '蜂群各路状态');
      for (const lane of lanes) {
        const st = WORDS[lane.state] ? lane.state : 'todo';
        const item = document.createElement('li');
        item.className = 'fs-lane st-' + st;
        // the lane's member (swarm-team.js): 执 writes / trains, 检 checks; the ring takes the lane's state
        const lDot = document.createElement('span');
        lDot.className = lane.role ? 'fs-av r-' + (lane.role === 'checker' ? 'checker' : 'worker') : 'fs-lane-dot';
        if (lane.role) lDot.textContent = GLYPH[lane.role === 'checker' ? 'checker' : 'worker'];
        lDot.setAttribute('aria-hidden', 'true');
        const main = document.createElement('span');
        main.className = 'fs-lane-main';
        const name = document.createElement('span');
        name.className = 'fs-lane-name';
        name.textContent = lane.label;
        main.append(name);
        if (lane.detail || lane.who) {
          const detail = document.createElement('span');
          detail.className = 'fs-lane-detail';
          detail.textContent = [lane.detail, lane.who && !String(lane.detail || '').includes(lane.who) ? lane.who : ''].filter(Boolean).join(' · ');
          main.append(detail);
        }
        // its difficulty, model and thinking level, and whether it went up a level or to another AI (swarm-router.js)
        const tagText = laneTagText(lane);
        if (tagText) {
          const tag = document.createElement('span');
          tag.className = 'fs-lane-tag';
          tag.textContent = tagText;
          main.append(tag);
        }
        for (const [on, cls, text] of [[lane.escalated, 'is-up', '↑升级'], [lane.spread, 'is-spread', '⇄分流']]) {
          if (!on) continue;
          const mark = document.createElement('span');
          mark.className = 'fs-lane-mark ' + cls;
          mark.textContent = text;
          main.append(mark);
        }
        if (lane.reason) item.title = lane.reason;
        item.append(lDot, main);
        item.setAttribute('aria-label', (lane.role ? ROLE_WORDS[lane.role] + '，' : '') + lane.label + '：' + (lane.detail || WORDS[st]));
        grid.append(item);
      }
      parts.push(grid);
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
      const sv = data.swarmView || (Number.isInteger(data.swarm) && data.swarm >= 2
        ? { asked: data.swarm, limit: data.swarm, active: 0, status: 'armed', scope: '子代理并行', summary: data.swarm + ' 路已开启', lanes: [] } : null);
      const many = Array.isArray(data.swarms) && data.swarms.length > 1 ? data.swarms.filter(x => x && x.view) : null;
      const stamp = JSON.stringify([nextKey, data.request || null, data.title, data.floor || '', data.tuning || '', sv || null, many, steps]);
      if (stamp === sig) return;
      sig = stamp;
      const fresh = nextKey !== key;
      key = nextKey;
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
        swarmPill.textContent = swarmBadge(sv) + (many ? ' · 共 ' + many.length + ' 个蜂群' : '');
        swarmPill.className = 'fsteps-swarm-pill s-' + (sv.status || 'armed');
        swarmPill.title = (sv.scope ? sv.scope + '：' : '') + (sv.summary || '');
      } else {
        swarmPill.hidden = true;
      }
      request = typeof data.request === 'string' ? data.request : null;
      if (many) renderSwarms(swarmBox, many);
      else renderSwarm(swarmBox, sv, '', request);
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
        const nameEl = li.querySelector('.fs-name');
        // 「/model 模块2 opus」这类只给这一步的设定：行尾一枚小签（floor-steps.js 的 tag）
        let tune = li.querySelector('.fs-tune');
        if (typeof s.tag === 'string' && s.tag) {
          if (!tune) { tune = Object.assign(document.createElement('span'), { className: 'fs-tune' }); nameEl.append(tune); }
          tune.textContent = s.tag;
          tune.title = '只给这一步的设定（/model、/effort）';
        } else tune?.remove();
        // 正在做 / 等你 / 卡住的步骤：展示当前子步骤、实时动作、判断依据与子步骤轨迹（不截断）
        const lv = s.live && typeof s.live === 'object' ? s.live : null;
        const isActive = state === 'doing' || state === 'wait' || state === 'stuck';
        const liveStep = isActive ? (typeof lv?.step === 'string' && lv.step.trim() ? lv.step.trim() : (typeof s.progressLabel === 'string' ? s.progressLabel.trim() : '')) : '';
        const liveBasis = isActive && typeof lv?.basis === 'string' ? lv.basis.trim() : '';
        const liveAction = isActive && typeof lv?.action === 'string' && lv.action.trim() && lv.action.trim() !== liveStep ? lv.action.trim() : '';
        const liveWho = isActive && typeof lv?.who === 'string' ? lv.who.trim() : '';
        const liveTrail = isActive && Array.isArray(lv?.trail) ? lv.trail.filter(x => x && x.label) : [];
        let liveBox = li.querySelector('.fs-live');
        if (liveStep || liveBasis || liveAction || liveTrail.length) {
          if (!liveBox) { liveBox = Object.assign(document.createElement('span'), { className: 'fs-live' }); nameEl.append(liveBox); }
          const parts = [];
          if (liveStep || liveWho || liveAction) {
            const headRow = Object.assign(document.createElement('span'), { className: 'fs-live-now' });
            if (liveStep) headRow.append(Object.assign(document.createElement('span'), { className: 'fs-live-step', textContent: liveStep }));
            if (liveWho) headRow.append(Object.assign(document.createElement('span'), { className: 'fs-live-who', textContent: liveWho }));
            if (liveAction) headRow.append(Object.assign(document.createElement('span'), { className: 'fs-live-action', textContent: liveAction }));
            parts.push(headRow);
          }
          if (liveBasis) parts.push(Object.assign(document.createElement('span'), { className: 'fs-live-basis', textContent: liveBasis }));
          if (liveTrail.length) {
            const tr = Object.assign(document.createElement('span'), { className: 'fs-live-trail' });
            for (const item of liveTrail) {
              const st = ['done', 'doing', 'todo'].includes(item.state) ? item.state : 'todo';
              const sub = Object.assign(document.createElement('span'), { className: 'fs-live-sub s-' + st });
              const body = Object.assign(document.createElement('span'), { className: 'fs-live-sub-body' });
              body.append(Object.assign(document.createElement('span'), { className: 'fs-live-sub-label', textContent: item.label + (item.who ? ' · ' + item.who : '') }));
              if (item.basis) body.append(Object.assign(document.createElement('span'), { className: 'fs-live-sub-basis', textContent: item.basis }));
              sub.append(Object.assign(document.createElement('i'), { className: 'fs-live-dot' }), body);
              tr.append(sub);
            }
            parts.push(tr);
          }
          liveBox.replaceChildren(...parts);
        } else liveBox?.remove();
        // 研究层这一步具体做了什么（改了什么、参数、种子、结果）：名字下面一行小字，最多两条，全部在白板导图的详情里
        const LIVE_FACT_KEYS = new Set(['当前子步', '判断依据', '查证依据']);
        const hasLive = Boolean(liveStep || liveBasis || liveAction || liveTrail.length);
        let facts = li.querySelector('.fs-facts');
        const visibleFacts = Array.isArray(s.facts) ? s.facts.filter(f => f && f.v && (!hasLive || !LIVE_FACT_KEYS.has(f.k))) : [];
        const fx = visibleFacts.slice(0, 2);
        if (fx.length) {
          if (!facts) { facts = Object.assign(document.createElement('span'), { className: 'fs-facts' }); nameEl.append(facts); }
          facts.textContent = fx.map(f => f.k + '：' + f.v).join('　');
          facts.title = visibleFacts.map(f => f.k + '：' + (f.full || f.v)).join('\n');
        } else facts?.remove();
        if (liveBox && facts && liveBox.nextSibling !== facts) nameEl.insertBefore(liveBox, facts);
        const when = timeWords(s, Date.now());
        li.querySelector('.fs-time').textContent = when;
        li.setAttribute('aria-label', s.name + '：' + WORDS[state] + (liveStep ? '，' + liveStep : '') + (when ? '，' + when : '') + (s.tag ? '，指定了 ' + s.tag : '') + (s.fresh ? '，新加的步骤' : ''));
        if (request) { li.tabIndex = 0; li.title = '点一下看这条需求'; } else { li.removeAttribute('tabindex'); li.removeAttribute('title'); }
        if (state === 'doing' || state === 'wait' || state === 'stuck') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      });
      while (list.children.length > steps.length) list.lastElementChild.remove();
      paintFold();
      tick();
    }
    return { el: box, update };
  }

  return { mount, swarmBadge, swarmStat, renderTeam, jump, laneTagText };
});
