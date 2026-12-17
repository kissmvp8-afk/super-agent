'use strict';
// 步骤树（2026-12-17 用户：「研究层做到哪一步了？我不要你苍白的写一句话，画一个树状图也好、框图也罢，重点是清晰地看到已经做了什么，
// 正在做什么，谁来做，由哪个模型做，用了什么思考强度，根据这一步的结果下一步计划做什么」）。
//
// 一层的步骤（floor-steps.js 的 steps）画成一条流程：一步一张卡，按做事的顺序一张接一张，放不下就折到下一行，线连着走。
//   每张卡：状态环（做完实心打勾 · 在做转圈 · 等你亮红 · 卡住 · 还没做虚线）、这一步叫什么、
//           谁做（头像）+ 哪个模型（胶囊）+ 思考强度（四根柱）、查它的那位（小头像）、
//           结果（指标条对门槛 / 验收几条过了 / 一句话）、用时、审出的问题数；
//   一步分成几路（同一轮几个方案、一章几个小节）：卡里一路一行，最好的那路金色；
//   下一步的几个方向（研究层写完结论给的方案）：最后一张卡后面分叉出几张虚线卡，推荐的那张酒红；
//   开发层模块互相等（大纲里的 after）：卡下面一条虚线弧，从它等的模块连过来。
// 只画 floor-steps.js 给的东西，不猜：没记下模型或强度的一步就不画那一格。
//
//   StepFlow.render(floor, { onStep(step, index) }) -> HTMLElement  （.sf；挂到页面上以后自己量位置、画连线，窗口变宽变窄会重画）
//   StepFlow.runBadge(run, { small }) -> HTMLElement                 （头像 + 模型 + 强度，白板卡片和详情也用）
//   StepFlow.effortLevel('high') -> 3                                  （纯函数，node 里可测）
(function () {
  const EFFORT = { low: [1, '低'], medium: [2, '中'], high: [3, '高'], xhigh: [4, '很高'], max: [4, '最高'] };
  const effortLevel = e => (EFFORT[e] ? EFFORT[e][0] : 0);
  const effortWord = e => (EFFORT[e] ? EFFORT[e][1] : '');
  const FACE = { Claude: 'Cl', Codex: 'Cx', Gemini: 'Ge', Grok: 'Gr', GLM: 'GL', Kimi: 'Ki', DeepSeek: 'DS', MiniMax: 'MM' };
  // 「claude-opus-5-5」「gpt-5.5-codex」「gemini-4-neon-high」→ a short name that fits a chip
  function shortModel(m) {
    const s = String(m || '').trim();
    if (!s) return '';
    const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?/i.exec(s);
    if (claude) return claude[1][0].toUpperCase() + claude[1].slice(1) + ' ' + claude[2] + (claude[3] ? '.' + claude[3] : '');
    if (/^(opus|sonnet|haiku)$/i.test(s)) return s[0].toUpperCase() + s.slice(1).toLowerCase();
    return s.replace(/^models\//, '').replace(/-(?:low|medium|high|xhigh)$/, '').slice(0, 22);
  }
  const STATE = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const tookWords = ms => (ms >= 3600000 ? Math.round(ms / 360000) / 10 + ' 小时' : ms >= 60000 ? Math.round(ms / 60000) + ' 分' : ms > 0 ? '<1 分' : '');

  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = { effortLevel, effortWord, shortModel }; return; }

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svg(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }

  // 头像 · 模型 · 强度 —— one run of an AI
  function runBadge(run, { small = false, role = '' } = {}) {
    const box = el('span', 'sf-run' + (small ? ' is-small' : ''));
    if (!run) return box;
    const face = el('span', 'sf-face', FACE[run.ai] || String(run.ai || '?').slice(0, 2));
    face.dataset.ai = run.ai || '';
    box.append(face);
    if (role) box.append(el('span', 'sf-role', role));
    const model = shortModel(run.model) || (small ? '' : run.ai);
    if (model) box.append(el('span', 'sf-model', model));
    const lv = effortLevel(run.effort);
    if (lv) {
      const bars = el('span', 'sf-effort');
      bars.dataset.level = String(lv);
      for (let i = 1; i <= 4; i++) bars.append(el('i', i <= lv ? 'on' : ''));
      if (!small) bars.append(el('small', null, effortWord(run.effort)));
      box.append(bars);
    }
    if (run.up) box.append(el('span', 'sf-up', '↑'));
    box.title = [run.ai, run.model, run.effort ? '思考强度 ' + effortWord(run.effort) : '', run.up ? '没过一次，换了更强的' : ''].filter(Boolean).join(' · ');
    return box;
  }

  function ringOf(state) {
    const s = svg('svg', { class: 'sf-ring', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.append(svg('circle', { class: 'sf-ring-track', cx: 12, cy: 12, r: 9.5 }));
    if (state === 'done') s.append(svg('circle', { class: 'sf-ring-fill', cx: 12, cy: 12, r: 9.5 }), svg('path', { class: 'sf-ring-tick', d: 'M7.6 12.2l3 3 5.8-6.2' }));
    else if (state === 'doing') s.append(svg('circle', { class: 'sf-ring-spin', cx: 12, cy: 12, r: 9.5, pathLength: 100 }));
    else if (state === 'wait' || state === 'stuck') s.append(svg('circle', { class: 'sf-ring-fill', cx: 12, cy: 12, r: 9.5 }), svg('path', { class: 'sf-ring-bang', d: state === 'wait' ? 'M12 7v6M12 16.4v.2' : 'M8.5 8.5l7 7M15.5 8.5l-7 7' }));
    return s;
  }

  // 结果：指标条对门槛（bars）/ 验收几条过了（ratio）/ 方案几张（options）/ 一句话
  function resultOf(st) {
    const facts = Array.isArray(st.facts) ? st.facts : [];
    const bars = facts.find(f => f?.data?.kind === 'bars');
    if (bars) {
      const t = bars.data.items[0], box = el('div', 'sf-result is-bar' + (t.pass ? ' pass' : ''));
      const top = Math.max(Math.abs(t.value), Math.abs(t.target ?? 0)) * 1.15 || 1;
      const track = el('span', 'sf-bar');
      const fill = el('i', 'sf-bar-fill'); fill.style.setProperty('--p', String(Math.min(1, Math.abs(t.value) / top)));
      track.append(fill);
      if (t.target != null) { const mark = el('i', 'sf-bar-target'); mark.style.setProperty('--p', String(Math.min(1, Math.abs(t.target) / top))); track.append(mark); }
      const n = bars.data.items.length, passed = bars.data.items.filter(x => x.pass).length;
      box.append(el('span', 'sf-result-v', t.label + ' ' + (+Number(t.value).toPrecision(3))), el('span', 'sf-result-n', passed + '/' + n + ' 达标'), track);
      return box;
    }
    const ratio = facts.find(f => f?.data?.kind === 'ratio');
    if (ratio && ratio.data.of) {
      const box = el('div', 'sf-result is-ratio'), dots = el('span', 'sf-dots');
      for (let i = 0; i < Math.min(ratio.data.of, 12); i++) dots.append(el('i', ratio.data.n != null && i < ratio.data.n ? 'on' : ''));
      box.append(dots, el('span', 'sf-result-n', (ratio.data.n != null ? ratio.data.n + '/' : '') + ratio.data.of + ' 条标准'));
      return box;
    }
    const bad = facts.find(f => f?.data?.kind === 'list' && f.data.bad);
    if (bad) { const box = el('div', 'sf-result is-bad'); box.append(el('span', 'sf-warn', '⚠ ' + bad.data.items.length), el('span', 'sf-result-v', bad.k + ' · ' + bad.data.items[0])); return box; }
    const first = facts.find(f => f && f.v);
    return first ? el('div', 'sf-result is-text', first.v) : null;
  }

  // one card per step
  function card(st, i, onStep) {
    const state = STATE[st.state] ? st.state : 'todo';
    const b = el('button', 'sf-card s-' + state + (st.swarm ? ' is-lane' : ''));
    b.type = 'button';
    b.dataset.i = String(i);
    if (st.part) b.dataset.part = st.part;
    b.style.setProperty('--k', String(i));
    const head = el('div', 'sf-head');
    head.append(ringOf(state), el('span', 'sf-name', st.name));
    if (st.swarm) head.append(el('span', 'sf-lane', '⬢' + st.swarm));
    b.append(head);
    const who = el('div', 'sf-who');
    if (st.run) who.append(runBadge(st.run));
    else if (st.who) who.append(el('span', 'sf-who-words', st.who));
    if (st.check) who.append(runBadge(st.check, { small: true, role: '查' }));
    if (st.tag) who.append(el('span', 'sf-tag', st.tag));
    if (who.childElementCount) b.append(who);
    if (state === 'doing' && st.progressLabel) b.append(el('div', 'sf-now', st.progressLabel));
    if (Array.isArray(st.tree) && st.tree.length) {   // the ways one step was split: one line each, the best in gold
      const ways = el('div', 'sf-ways');
      for (const x of st.tree.slice(0, 5)) {
        const w = el('div', 'sf-way s-' + (STATE[x.state] ? x.state : 'todo') + (x.best ? ' best' : ''));
        w.append(el('i'), el('span', 'sf-way-name', x.label), el('span', 'sf-way-v', x.detail || ''));
        ways.append(w);
      }
      if (st.tree.length > 5) ways.append(el('div', 'sf-way more', '还有 ' + (st.tree.length - 5) + ' 路'));
      b.append(ways);
    }
    const res = resultOf(st);
    if (res) b.append(res);
    const time = st.state === 'done' ? tookWords(st.took ?? st.spent) : st.since ? '从 ' + new Date(st.since).toTimeString().slice(0, 5) : '';
    if (time) b.append(el('div', 'sf-time', (st.state === 'done' ? '用了 ' : '') + time));
    b.setAttribute('aria-label', st.name + '，' + STATE[state] + (st.run ? '，' + st.run.ai + (st.run.model ? ' ' + st.run.model : '') + (st.run.effort ? '，思考强度' + effortWord(st.run.effort) : '') : ''));
    if (typeof onStep === 'function') b.addEventListener('click', () => onStep(st, i));
    return b;
  }

  function nextCards(list) {
    const box = el('div', 'sf-next');
    box.append(el('p', 'sf-next-h', '下 一 步 的 方 向'));
    for (const o of list) {
      const c = el('div', 'sf-card s-plan' + (o.rec ? ' is-rec' : ''));
      const head = el('div', 'sf-head');
      head.append(ringOf('plan'), el('span', 'sf-name', o.title));
      if (o.rec) head.append(el('span', 'sf-rec', '推荐'));
      c.append(head);
      if (o.what) c.append(el('div', 'sf-result is-text', o.what));
      box.append(c);
    }
    return box;
  }

  // the lines between the cards, measured once they are on the page: card to card along a row, down and back at a turn,
  // the fork into the next options, and the dashed arcs of modules that wait for another
  function wire(root) {
    const lay = root.querySelector('.sf-lay'), old = root.querySelector('.sf-wires');
    if (!lay || !lay.isConnected) return;
    const base = lay.getBoundingClientRect();
    if (!base.width) return;
    const box = c => { const r = c.getBoundingClientRect(); return { l: r.left - base.left, t: r.top - base.top, r: r.right - base.left, b: r.bottom - base.top, h: r.height }; };
    const cards = [...lay.querySelectorAll(':scope > .sf-card')];
    const s = svg('svg', { class: 'sf-wires', width: base.width, height: base.height, 'aria-hidden': 'true' });
    const path = (d, cls) => s.append(svg('path', { d, class: cls }));
    for (let i = 1; i < cards.length; i++) {
      const a = box(cards[i - 1]), b = box(cards[i]), st = cards[i - 1].classList.contains('s-done') ? 'done' : 'todo';
      const cls = 'sf-wire ' + (cards[i].classList.contains('s-doing') || cards[i].classList.contains('s-wait') ? 'to-now ' : '') + st;
      if (Math.abs(a.t - b.t) < 4) path('M' + a.r + ' ' + (a.t + 22) + ' H' + b.l, cls);
      else {   // a turn: down from the end of the row, back along the gap, into the next card's top
        const gy = (a.b + b.t) / 2, ax = (a.l + a.r) / 2, bx = (b.l + b.r) / 2;
        path('M' + ax + ' ' + a.b + ' V' + (gy - 8) + ' Q' + ax + ' ' + gy + ' ' + (ax - 8) + ' ' + gy + ' H' + (bx + 8) + ' Q' + bx + ' ' + gy + ' ' + bx + ' ' + (gy + 8) + ' V' + b.t, cls);
      }
    }
    const next = lay.querySelector(':scope > .sf-next');
    if (next && cards.length) {
      const a = box(cards[cards.length - 1]);
      for (const c of next.querySelectorAll('.sf-card')) {
        // from the bottom of the last card down into the top of each option, one smooth S each
        const b = box(c), ax = (a.l + a.r) / 2, bx = (b.l + b.r) / 2, my = (a.b + b.t) / 2;
        path('M' + ax + ' ' + a.b + ' C' + ax + ' ' + my + ' ' + bx + ' ' + my + ' ' + bx + ' ' + b.t, 'sf-wire plan' + (c.classList.contains('is-rec') ? ' rec' : ''));
      }
    }
    const byPart = new Map(cards.filter(c => c.dataset.part).map(c => [c.dataset.part, c]));
    for (const c of cards) for (const p of (c.dataset.after || '').split(' ').filter(Boolean)) {
      const from = byPart.get(p);
      if (!from || from === c.previousElementSibling) continue;   // the card just before is already joined by the line along the row
      const a = box(from), b = box(c), ax = (a.l + a.r) / 2 + 10, bx = (b.l + b.r) / 2 - 10, dip = Math.max(a.b, b.b) + 14;
      path('M' + ax + ' ' + a.b + ' C' + ax + ' ' + dip + ' ' + bx + ' ' + dip + ' ' + bx + ' ' + b.b, 'sf-wire dep');
      s.append(svg('circle', { class: 'sf-dep-end', cx: bx, cy: b.b + 2, r: 2.6 }));
    }
    if (old) old.replaceWith(s); else lay.prepend(s);
  }

  function render(floor, { onStep = null } = {}) {
    const st = floor?.steps || {};
    const steps = Array.isArray(st.steps) ? st.steps : [];
    const root = el('div', 'sf t-' + (floor?.template || 'build'));
    // the numbers at the top: how many done, on now, waiting for you, still to come; the AIs on it with their models
    const count = s => steps.filter(x => x.state === s).length;
    const tally = el('div', 'sf-tally');
    for (const [n, word, cls] of [[count('done'), '做完', 'done'], [count('doing'), '在做', 'doing'], [count('wait') + count('stuck'), '等你', 'wait'], [count('todo'), '还要做', 'todo']]) {
      const t = el('span', 'sf-tally-n ' + cls);
      t.append(el('b', null, String(n)), el('small', null, word));
      tally.append(t);
    }
    const crew = new Map();
    for (const x of steps) for (const r of [x.run, x.check]) if (r?.ai) crew.set(r.ai + '|' + (r.model || ''), r);
    if (crew.size) { const c = el('span', 'sf-crew'); for (const r of [...crew.values()].slice(0, 5)) c.append(runBadge({ ...r, effort: null, up: false }, { small: true })); tally.append(c); }
    root.append(tally);
    // what the floor is after (研究层: 目标 · 假设 · 门槛), one short line each
    const about = (Array.isArray(st.about) ? st.about : []).filter(a => a && a.k && a.v).slice(0, 4);
    if (about.length) { const box = el('div', 'sf-about'); for (const a of about) { const r = el('span', 'sf-about-i'); r.append(el('b', null, a.k), el('span', null, a.v)); r.title = a.full || a.v; box.append(r); } root.append(box); }
    const lay = el('div', 'sf-lay');
    // the rounds before this one (研究层, floor-steps.js past): one small done card each, the line runs through them into this round
    for (const r of Array.isArray(st.past) ? st.past : []) {
      const fake = { name: '第 ' + r.n + ' 轮' + (r.title ? ' · ' + r.title : ''), state: 'done',
        facts: r.label ? [{ k: r.label, v: String(r.value), data: { kind: 'bars', items: [{ label: r.label, value: r.value, target: r.target, pass: r.pass }] } }] : [] };
      const c = card(fake, -1, null);
      c.classList.add('is-past');
      c.disabled = true;
      lay.append(c);
    }
    steps.forEach((x, i) => {
      const c = card(x, i, onStep);
      if (Array.isArray(x.after) && x.after.length) c.dataset.after = x.after.join(' ');
      lay.append(c);
    });
    const last = steps[steps.length - 1];
    if (last && Array.isArray(last.next) && last.next.length) lay.append(nextCards(last.next));
    root.append(lay);
    const legend = el('div', 'sf-legend');
    for (const [cls, word] of [['done', '做完'], ['doing', '在做'], ['wait', '等你'], ['plan', '计划']]) { const l = el('span', 'sf-legend-i ' + cls); l.append(ringOf(cls), el('span', null, word)); legend.append(l); }
    const bars = el('span', 'sf-legend-i'); bars.append(runBadge({ ai: 'Claude', effort: 'high' }, { small: true }), el('span', null, '头像=谁做 · 柱=思考强度'));
    legend.append(bars);
    root.append(legend);
    // draw the lines once on the page, again whenever the width changes the rows
    let raf = 0;
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => wire(root)); };
    if (typeof ResizeObserver === 'function') new ResizeObserver(again).observe(lay);
    requestAnimationFrame(again);
    return root;
  }

  window.StepFlow = { render, runBadge, effortLevel, effortWord, shortModel };
})();
