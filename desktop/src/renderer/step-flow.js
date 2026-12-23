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
// 图上能直接读出来的就不再配字（2026-12-17 用户）：没有图例、没有「下一步的方向」标题、数字旁不写「做完/在做」，靠环的样子认；
// 字留给 title / aria-label，读屏和悬停还在。样式是苹果风（step-flow.css）。
//   StepFlow.runBadge(run, { small }) -> HTMLElement                 （头像 + 模型 + 强度，白板卡片和详情也用）
//   StepFlow.effortLevel('high') -> 3                                  （纯函数，node 里可测）
(function () {
  const EFFORT = { low: [1, '低'], medium: [2, '中'], high: [3, '高'], xhigh: [4, '很高'], max: [4, '最高'] };
  const effortLevel = e => (EFFORT[e] ? EFFORT[e][0] : 0);
  const effortWord = e => (EFFORT[e] ? EFFORT[e][1] : '');
  // 「claude-opus-5-6」「gpt-5.5-codex」「gemini-4-neon-high」→ a short name that fits a chip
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
  // how long a step has waited for you / been stuck, from `since` (floor-steps.js); '' when unknown
  function waitedWords(st, now = Date.now()) {
    if (!st || (st.state !== 'wait' && st.state !== 'stuck')) return '';
    const since = Number(st.since);
    if (!Number.isFinite(since) || since <= 0) return '';
    return tookWords(Math.max(1, now - since));
  }

  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = { effortLevel, effortWord, shortModel, waitedWords }; return; }

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svg(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) { if (k === 'style') e.style.cssText = attrs[k]; else e.setAttribute(k, attrs[k]); } return e; }   // style: the phone page's CSP refuses the attribute

  // 头像 · 模型 · 强度 —— one run of an AI
  // key / live / writer: see ai-face.js (who sits here, are they at it right now, whose work is being checked)
  function runBadge(run, { small = false, role = '', key = '', live = false, writer = '' } = {}) {
    const box = el('span', 'sf-run' + (small ? ' is-small' : ''));
    if (!run) return box;
    box.append(window.AiFace.fill(el('span', 'sf-face'), run.ai, { check: Boolean(role), key, live, writer }));
    if (role) { box.classList.add('is-check'); box.append(glass()); }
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
    box.title = [role ? '查它的：' + run.ai : run.ai, run.model, run.effort ? '思考强度 ' + effortWord(run.effort) : '', run.up ? '没过一次，换了更强的' : ''].filter(Boolean).join(' · ');
    return box;
  }

  // the two of a step: who does it, and who checks it. While it is on now, the light goes round the one at work: the checker when the last
  // round of the back-and-forth is still being checked, the writer otherwise. `key` names the step's place on the page.
  function stepBadges(st, key, { small = false } = {}) {
    const rounds = Array.isArray(st.loop?.rounds) ? st.loop.rounds : [], checking = Boolean(st.check) && rounds[rounds.length - 1] === 'doing', on = st.state === 'doing';
    return [st.run && runBadge(st.run, { small, key, live: on && !checking }),
      st.check && runBadge(st.check, { small: true, role: '查', key, live: on && checking, writer: st.run?.ai })].filter(Boolean);
  }

  function glass() {   // a magnifier: the one who checks a step
    const s = svg('svg', { class: 'sf-glass', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    s.append(svg('circle', { cx: 7, cy: 7, r: 4.2 }), svg('path', { d: 'M10.2 10.2l3.3 3.3' }));
    return s;
  }
  function clock() {
    const s = svg('svg', { class: 'sf-clock', viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    s.append(svg('circle', { cx: 8, cy: 8, r: 6 }), svg('path', { d: 'M8 4.8V8l2.2 1.4' }));
    return s;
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
  function resultOf(st, skipLiveFacts = false) {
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
      box.append(el('span', 'sf-result-v', t.label + ' ' + (+Number(t.value).toPrecision(3))), ...(n > 1 ? [el('span', 'sf-result-n', passed + '/' + n)] : [el('span', 'sf-result-n' + (t.pass ? ' ok' : ''), t.pass ? '✓' : '')]), track);
      box.title = bars.data.items.map(x => x.label + ' ' + x.value + (x.target != null ? '（门槛 ' + x.target + '）' : '') + (x.pass ? ' 达标' : '')).join('；');
      return box;
    }
    const ratio = facts.find(f => f?.data?.kind === 'ratio');
    if (ratio && ratio.data.of) {
      const box = el('div', 'sf-result is-ratio'), dots = el('span', 'sf-dots');
      for (let i = 0; i < Math.min(ratio.data.of, 12); i++) dots.append(el('i', ratio.data.n != null && i < ratio.data.n ? 'on' : ''));
      box.append(dots, el('span', 'sf-result-n', (ratio.data.n != null ? ratio.data.n + '/' : '') + ratio.data.of));
      box.title = ratio.data.of + ' 条标准' + (ratio.data.n != null ? '，过了 ' + ratio.data.n + ' 条' : '');
      return box;
    }
    const bad = facts.find(f => f?.data?.kind === 'list' && f.data.bad);
    if (bad) { const box = el('div', 'sf-result is-bad'); box.append(el('span', 'sf-warn', String(bad.data.items.length)), el('span', 'sf-result-v', bad.data.items[0])); box.title = bad.k + '：' + bad.data.items.join('；'); return box; }
    const LIVE_FACT_KEYS = new Set(['当前子步', '判断依据', '查证依据']);
    const first = facts.find(f => f && f.v && (!skipLiveFacts || !LIVE_FACT_KEYS.has(f.k)));
    return first ? el('div', 'sf-result is-text', first.v) : null;
  }

  // 蜂群（2026-12-17 用户：「蜂群去哪了」「重点是可视化」）：
  //   /swarm 分出去的几路（连着的 lane 步）：在步骤树里收成一个「蜂群」框，几路上下并排，从左边一根线分出去、右边并回来；
  //   框顶是 ⬢、一路一颗珠（蓝 = 在跑，绿 = 做完）、在跑 / 共几路，和这群的分工头像（协 / 执 / 检）。
  const ROLE = { coordinator: '协', worker: '执', checker: '检' };
  function swarmHead(floor, lanes) {
    const st = floor?.steps || {};
    const live = Boolean(st.swarmLive), [on, cap] = Array.isArray(st.swarmRun) ? st.swarmRun : [0, 0];
    const running = live ? (cap ? on : lanes.filter(x => x.state === 'doing').length) : 0;
    const head = el('div', 'sf-swarm-head');
    const pips = el('span', 'sf-swarm-pips');
    lanes.slice(0, 8).forEach((x, i) => pips.append(el('i', x.state === 'done' ? 'ok' : live && (x.state === 'doing' || i < running) ? 'on' : '')));
    const allDone = lanes.every(x => x.state === 'done');
    head.append(el('span', 'sf-swarm-glyph', '⬢'), pips, el('b', null, allDone ? '✓' : running + '/' + (cap || lanes.length)));
    const crew = (Array.isArray(st.team?.members) ? st.team.members : []).filter(m => m && ROLE[m.role]).slice(0, 7);
    if (crew.length) {
      const row = el('span', 'sf-swarm-crew');
      for (const m of crew) { const a = el('span', 'sf-av r-' + m.role + ' st-' + (m.state || 'todo'), ROLE[m.role]); a.title = [m.name, m.who, m.task].filter(Boolean).join(' · '); row.append(a); }
      head.append(row);
    }
    head.title = '蜂群' + (st.swarmScope ? ' · ' + st.swarmScope : '') + ' · ' + (allDone ? '做完' : live ? running + ' / ' + (cap || lanes.length) + ' 路在跑' : lanes.length + ' 路');
    head.setAttribute('aria-label', head.title);
    return { head, live: live && running > 0, done: allDone };
  }
  // consecutive lane steps → one group: [[step, i] | {lanes: [[step, i]...]}]
  function grouped(steps) {
    const out = [];
    steps.forEach((x, i) => {
      if (x && x.lane > 0) { const last = out[out.length - 1]; if (last && last.lanes) last.lanes.push([x, i]); else out.push({ lanes: [[x, i]] }); }
      else out.push([x, i]);
    });
    return out.map(g => (g.lanes && g.lanes.length < 2 ? g.lanes[0] : g));
  }
  const toneOf = list => (list.some(x => x.state === 'stuck') ? 'stuck' : list.some(x => x.state === 'wait') ? 'wait' : list.some(x => x.state === 'doing') ? 'doing' : list.every(x => x.state === 'done') ? 'done' : 'todo');

  // 决定史：这一轮结论给的几个方向，一个方向一颗小胶囊；你选的那颗实心、带名字，推荐的那颗外面一圈；自己出的主意另起一颗
  function pickRow(p) {
    const row = el('div', 'sf-pick');
    p.options.forEach((o, i) => {
      const on = i === p.chosen;
      const b = el('span', 'sf-pick-i' + (on ? ' on' : '') + (on && p.rec >= 0 && i !== p.rec ? ' off' : '') + (i === p.rec ? ' rec' : ''), on ? o : '');
      b.title = (on ? '你选了：' : '') + o + (i === p.rec ? '（推荐）' : '');
      row.append(b);
    });
    if (p.own) { const b = el('span', 'sf-pick-i on own', p.own); b.title = '你自己的主意：' + p.own; row.append(b); }
    row.setAttribute('aria-label', '这一轮的决定：' + (p.chosen >= 0 ? p.options[p.chosen] : p.own || '') + (p.chosen === p.rec ? '（照推荐）' : ''));
    return row;
  }
  // 等你多久：等你的那一步，状态环外面再一圈，一天走满；时长在 title 里
  function waitRing(since) {
    const h = Math.max(0, (Date.now() - since) / 3600000), share = Math.min(1, h / 24);
    const s = svg('svg', { class: 'sf-waited', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.append(svg('circle', { class: 'sf-waited-track', cx: 12, cy: 12, r: 10 }), svg('circle', { class: 'sf-waited-fill', cx: 12, cy: 12, r: 10, pathLength: 100, style: '--w:' + (share * 100).toFixed(1) }));
    const box = el('span', 'sf-waited-box');
    box.append(s);
    box.title = '等你 ' + (h >= 1 ? Math.round(h) + ' 小时' : Math.max(1, Math.round(h * 60)) + ' 分钟');
    return box;
  }

  // 复核往返（2026-12-18）：写的 ⇄ 查的两张脸，中间上下两道弧（递过去、退回来），一轮一颗珠：橙 = 退回、绿 = 过了、蓝 = 正在查；
  // 正在查时一颗光点沿上弧过去、沿下弧回来。几轮、每次退回的原因在悬停里
  function loopOf(lp) {
    const rounds = (Array.isArray(lp.rounds) ? lp.rounds : []).slice(-8);
    if (rounds.length < 2) return null;
    const box = el('div', 'sf-loop' + (rounds[rounds.length - 1] === 'doing' ? ' live' : ''));
    const face = (ai, check) => window.AiFace.fill(el('span', 'sf-face is-tiny'), ai, { check });
    const arcs = svg('svg', { class: 'sf-loop-arcs', viewBox: '0 0 56 20', 'aria-hidden': 'true' });
    arcs.append(svg('path', { class: 'sf-loop-go', d: 'M4 8 Q28 -2 52 8' }), svg('path', { class: 'sf-loop-back', d: 'M52 12 Q28 22 4 12' }),
      svg('path', { class: 'sf-loop-tip', d: 'M48 5 L52 8 L48 10' }), svg('path', { class: 'sf-loop-tip back', d: 'M8 10 L4 12 L8 15' }));
    if (box.classList.contains('live')) arcs.append(svg('circle', { class: 'sf-loop-dot', r: 2.2 }));
    const beads = el('span', 'sf-loop-beads');
    rounds.forEach((r, i) => { const d = el('i', 'b-' + (['back', 'ok', 'doing'].includes(r) ? r : 'back')); d.style.setProperty('--i', String(i)); beads.append(d); });
    box.append(face(lp.writer), arcs, face(lp.checker, true), beads);
    const backs = rounds.filter(r => r === 'back').length;
    box.title = [(lp.writer || '写的') + ' ⇄ ' + (lp.checker || '查的') + ' · ' + rounds.length + ' 轮' + (backs ? '，退回 ' + backs + ' 次' : ''), ...(Array.isArray(lp.notes) ? lp.notes : [])].join('\n');
    box.setAttribute('aria-label', box.title.replace(/\n/g, '；'));
    return box;
  }

  // one card per step
  function card(st, i, onStep, place = '') {
    const state = STATE[st.state] ? st.state : 'todo';
    const b = el('button', 'sf-card s-' + state + (st.lane > 0 ? ' is-lane' : ''));
    b.type = 'button';
    b.dataset.i = String(i);
    if (st.part) b.dataset.part = st.part;
    b.style.setProperty('--k', String(i));
    const head = el('div', 'sf-head');
    head.append(ringOf(state), el('span', 'sf-name', st.name));
    if ((state === 'wait' || state === 'stuck') && Number.isFinite(st.since)) head.append(waitRing(st.since));
    b.append(head);
    const who = el('div', 'sf-who');
    if (!st.run && st.who) who.append(el('span', 'sf-who-words', st.who));
    who.append(...stepBadges(st, place && place + '|' + i + '|' + (st.part || st.name)));
    if (st.tag) who.append(el('span', 'sf-tag', st.tag));
    if (who.childElementCount) b.append(who);
    if (st.loop) { const lp = loopOf(st.loop); if (lp) b.append(lp); }
    const lv = st.live && typeof st.live === 'object' ? st.live : null;
    const isActive = state === 'doing' || state === 'wait' || state === 'stuck';
    const liveStep = isActive ? (typeof lv?.step === 'string' && lv.step.trim() ? lv.step.trim() : (typeof st.progressLabel === 'string' ? st.progressLabel.trim() : '')) : '';
    const liveBasis = typeof lv?.basis === 'string' ? lv.basis.trim() : '';
    const liveAction = isActive && typeof lv?.action === 'string' && lv.action.trim() && lv.action.trim() !== liveStep ? lv.action.trim() : '';
    const liveTrail = Array.isArray(lv?.trail) ? lv.trail.filter(x => x && x.label) : [];
    const showLive = Boolean(isActive ? (liveStep || liveBasis || liveAction || liveTrail.length) : (state === 'done' && (liveBasis || liveTrail.length)));
    if (showLive) {
      const box = el('div', 'sf-live' + (state === 'done' ? ' is-done' : ''));
      if (liveStep) {
        const nowLine = el('div', 'sf-now');
        nowLine.append(el('span', 'sf-now-dot'), el('span', 'sf-now-text', liveStep));
        nowLine.title = liveStep;
        box.append(nowLine);
      }
      if (liveAction) box.append(el('div', 'sf-live-action', liveAction));
      if (liveBasis) box.append(el('div', 'sf-live-basis', liveBasis));
      if (liveTrail.length) {
        const tr = el('div', 'sf-live-trail');
        for (const item of liveTrail) {
          const s = ['done', 'doing', 'todo'].includes(item.state) ? item.state : 'todo';
          const row = el('div', 'sf-live-sub s-' + s);
          const body = el('div', 'sf-live-sub-body');
          body.append(el('span', 'sf-live-sub-label', item.label + (item.who ? ' · ' + item.who : '')));
          if (item.basis) body.append(el('span', 'sf-live-sub-basis', item.basis));
          row.append(el('i'), body);
          tr.append(row);
        }
        box.append(tr);
      }
      b.append(box);
    }
    if (Array.isArray(st.tree) && st.tree.length) {   // the ways one step was split: one line each, the best in gold
      const ways = el('div', 'sf-ways');
      for (const x of st.tree.slice(0, 5)) {
        const w = el('div', 'sf-way s-' + (STATE[x.state] ? x.state : 'todo') + (x.best ? ' best' : ''));
        w.append(el('i'), el('span', 'sf-way-name', x.label), el('span', 'sf-way-v', x.detail || ''));
        ways.append(w);
      }
      if (st.tree.length > 5) ways.append(el('div', 'sf-way more', '+' + (st.tree.length - 5)));
      b.append(ways);
    }
    const res = resultOf(st, showLive);
    if (res) b.append(res);
    const waited = waitedWords(st);   // 等你 / 卡住: how long it has sat, in the state's colour
    const time = st.state === 'done' ? tookWords(st.took ?? st.spent) : waited || (st.since ? new Date(st.since).toTimeString().slice(0, 5) + ' 起' : '');
    if (time) { const t = el('div', 'sf-time' + (waited ? ' s-' + state : '')); t.append(clock(), el('span', null, time)); if (waited) t.title = (state === 'stuck' ? '卡住了 ' : '等你 ') + waited; b.append(t); }
    b.setAttribute('aria-label', st.name + '，' + STATE[state] + (st.run ? '，' + st.run.ai + (st.run.model ? ' ' + st.run.model : '') + (st.run.effort ? '，思考强度' + effortWord(st.run.effort) : '') : ''));
    if (typeof onStep === 'function') b.addEventListener('click', () => onStep(st, i));
    return b;
  }

  function nextCards(list) {
    const box = el('div', 'sf-next');
    for (const o of list) {
      const c = el('div', 'sf-card s-plan' + (o.rec ? ' is-rec' : ''));
      const head = el('div', 'sf-head');
      head.append(ringOf('plan'), el('span', 'sf-name', o.title));
      if (o.rec) { head.append(el('span', 'sf-rec', '★')); c.title = '推荐'; }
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
    // layout positions (offsets up to the layout), so the cards' arrival animation and the 白板's zoom do not bend the lines
    const box = c => {
      let l = 0, t = 0;
      for (let n = c; n && n !== lay; n = n.offsetParent) { l += n.offsetLeft; t += n.offsetTop; if (n.offsetParent && !lay.contains(n.offsetParent) && n.offsetParent !== lay) break; }
      return { l, t, r: l + c.offsetWidth, b: t + c.offsetHeight, h: c.offsetHeight };
    };
    const cards = [...lay.querySelectorAll(':scope > .sf-card, :scope > .sf-swarm')];
    const s = svg('svg', { class: 'sf-wires', width: lay.offsetWidth, height: lay.offsetHeight, 'aria-hidden': 'true' });
    const path = (d, cls) => s.append(svg('path', { d, class: cls }));
    // a swarm: the line from the step before splits to every lane, and the lanes join again into the step after (on one row);
    // where the swarm starts or ends a row, the ordinary turn line goes into or out of its frame instead
    const fanned = new Set();
    cards.forEach((g, gi) => {
      if (!g.classList.contains('sf-swarm')) return;
      const o = box(g), live = g.classList.contains('live');
      const prev = cards[gi - 1], next = cards[gi + 1];
      const pa = prev && box(prev), nb = next && box(next);
      const inRow = pa && Math.abs(pa.t - o.t) < 4, outRow = nb && Math.abs(nb.t - o.t) < 4;
      if (inRow) fanned.add(gi); if (outRow) fanned.add(gi + 1);
      for (const c of g.querySelectorAll('.sf-swarm-lanes > .sf-card')) {
        const b = box(c), y = b.t + 22, on = c.classList.contains('s-doing'), done = c.classList.contains('s-done');
        if (inRow) {
          const y0 = pa.t + 22, k = (b.l - pa.r) / 2;
          path('M' + pa.r + ' ' + y0 + ' C' + (pa.r + k) + ' ' + y0 + ' ' + (b.l - k) + ' ' + y + ' ' + b.l + ' ' + y,
            'sf-wire lane ' + (on ? 'lane-on' + (live ? ' live' : '') : prev.classList.contains('s-done') ? 'done' : 'todo'));
        }
        if (outRow) {
          const y1 = nb.t + 22, k = (nb.l - b.r) / 2;
          path('M' + b.r + ' ' + y + ' C' + (b.r + k) + ' ' + y + ' ' + (nb.l - k) + ' ' + y1 + ' ' + nb.l + ' ' + y1, 'sf-wire lane ' + (done ? 'done' : 'todo'));
        }
      }
    });
    for (let i = 1; i < cards.length; i++) {
      const a = box(cards[i - 1]), b = box(cards[i]), st = cards[i - 1].classList.contains('s-done') ? 'done' : 'todo';
      if (fanned.has(i)) continue;   // a swarm's fan already joins these two
      const cls = 'sf-wire ' + (cards[i].classList.contains('s-doing') || cards[i].classList.contains('s-wait') ? 'to-now ' : '') + st;
      if (Math.abs(a.t - b.t) < 4) path('M' + a.r + ' ' + (a.t + 22) + ' H' + b.l, cls);
      else {   // a turn: down from the end of the row, back along the gap, into the next card's top
        const rowBottom = Math.max(a.b, ...cards.map(box).filter(x => Math.abs(x.t - a.t) < 4).map(x => x.b));   // below the tallest card of the row, not through it
        const gy = (rowBottom + b.t) / 2, ax = (a.l + a.r) / 2, bx = (b.l + b.r) / 2;
        if (Math.abs(ax - bx) < 18) path('M' + ax + ' ' + a.b + ' V' + b.t, cls);   // one card right under the other (a narrow page): straight down
        else path('M' + ax + ' ' + a.b + ' V' + (gy - 8) + ' Q' + ax + ' ' + gy + ' ' + (ax - 8) + ' ' + gy + ' H' + (bx + 8) + ' Q' + bx + ' ' + gy + ' ' + bx + ' ' + (gy + 8) + ' V' + b.t, cls);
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
    const all = [...lay.querySelectorAll('.sf-card')];
    const byPart = new Map(all.filter(c => c.dataset.part).map(c => [c.dataset.part, c]));
    for (const c of all) for (const p of (c.dataset.after || '').split(' ').filter(Boolean)) {
      const from = byPart.get(p);
      if (!from || from === c.previousElementSibling) continue;   // the card just before is already joined by the line along the row
      const a = box(from), b = box(c), ax = (a.l + a.r) / 2 + 10, bx = (b.l + b.r) / 2 - 10, dip = Math.max(a.b, b.b) + 14;
      path('M' + ax + ' ' + a.b + ' C' + ax + ' ' + dip + ' ' + bx + ' ' + dip + ' ' + bx + ' ' + b.b, 'sf-wire dep');
      s.append(svg('circle', { class: 'sf-dep-end', cx: bx, cy: b.b + 2, r: 2.6 }));
    }
    if (old) old.replaceWith(s); else lay.prepend(s);
  }

  // the numbers at the top: done, on now, waiting for you, still to come, each beside its own ring; then the AIs on it
  // 花费环（2026-12-18）：像「活动」圆环，一家 AI 一段，长短按它用的 token（程序没报 token 的按次数）；圈里是总数，悬停逐家看
  const kTok = n => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));
  const minutes = ms => (ms >= 3600000 ? (ms / 3600000).toFixed(1) + ' 小时' : Math.max(1, Math.round(ms / 60000)) + ' 分钟');
  function costRing(cost, { size = 'small' } = {}) {
    if (!cost || !cost.runs) return null;
    const by = Array.isArray(cost.by) && cost.by.length ? cost.by : [{ ai: '', runs: cost.runs, tokens: cost.tokens }];
    const byTok = cost.tokens > 0, total = by.reduce((a, b) => a + (byTok ? b.tokens : b.runs), 0) || 1;
    const box = el('span', 'sf-cost is-' + size);
    const s = svg('svg', { class: 'sf-cost-ring', viewBox: '0 0 36 36', 'aria-hidden': 'true' });
    s.append(svg('circle', { class: 'sf-cost-track', cx: 18, cy: 18, r: 15 }));
    let at = 0;
    const gap = by.length > 1 ? 2.5 : 0;
    by.forEach((b, i) => {
      const share = ((byTok ? b.tokens : b.runs) / total) * 100;
      if (share <= 0) return;
      const len = Math.max(0.5, share - gap);
      s.append(svg('circle', { class: 'sf-cost-seg', cx: 18, cy: 18, r: 15, pathLength: 100, 'data-ai': b.ai || '',
        style: '--len:' + len.toFixed(2) + ';--at:' + (-at).toFixed(2) + ';--i:' + i }));
      at += share;
    });
    box.append(s, el('b', 'sf-cost-n', byTok ? kTok(cost.tokens) : cost.runs + ' 次'));
    box.title = ['花费 · ' + cost.runs + ' 次' + (cost.tokens ? ' · ' + kTok(cost.tokens) + ' token' : '') + (cost.ms ? ' · ' + minutes(cost.ms) : ''),
      ...by.filter(b => b.ai).map(b => b.ai + '：' + b.runs + ' 次' + (b.tokens ? ' · ' + kTok(b.tokens) : ''))].join('\n');
    box.setAttribute('aria-label', box.title.replace(/\n/g, '；'));
    return box;
  }

  function tallyOf(steps, { crewMax = 5 } = {}) {
    const count = s => steps.filter(x => x.state === s).length;
    const tally = el('div', 'sf-tally');
    for (const [n, word, cls] of [[count('done'), '做完', 'done'], [count('doing'), '在做', 'doing'], [count('wait') + count('stuck'), '等你', 'wait'], [count('todo'), '还要做', 'todo']]) {
      const t = el('span', 'sf-tally-n s-' + cls + (n ? '' : ' is-zero'));
      t.append(ringOf(cls), el('b', null, String(n)));
      t.title = word + ' ' + n;
      t.setAttribute('aria-label', word + ' ' + n);
      tally.append(t);
    }
    const crew = new Map();
    for (const x of steps) for (const r of [x.run, x.check]) if (r?.ai) { const k = r.ai + '|' + shortModel(r.model); crew.set(k, { r, n: (crew.get(k)?.n || 0) + 1 }); }
    if (crew.size) {
      const c = el('span', 'sf-crew');
      for (const { r, n } of [...crew.values()].sort((a, b) => b.n - a.n).slice(0, crewMax)) {
        const one = runBadge({ ...r, effort: null, up: false }, { small: true });
        one.append(el('span', 'sf-crew-n', '×' + n));
        one.title += ' · ' + n + ' 步';
        c.append(one);
      }
      tally.append(c);
    }
    return tally;
  }

  function render(floor, { onStep = null } = {}) {
    const st = floor?.steps || {};
    const steps = Array.isArray(st.steps) ? st.steps : [];
    const root = el('div', 'sf t-' + (floor?.template || 'build'));
    // the numbers at the top: how many done, on now, waiting for you, still to come; the AIs on it with their models
    const tally = tallyOf(steps);
    const ring = costRing(st.cost, { size: 'big' });
    if (ring) tally.append(ring);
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
      if (r.pick) c.append(pickRow(r.pick));
      c.disabled = true;
      lay.append(c);
    }
    // 决定账本：开发层这一步你拍过的板（验收卡），按 part 挂在那张卡底下，和研究层每轮的方向胶囊同一个样子
    const picks = new Map();
    for (const d of Array.isArray(st.decisions) ? st.decisions : []) if (d && d.part && Array.isArray(d.options)) { if (!picks.has(d.part)) picks.set(d.part, []); picks.get(d.part).push(d); }
    const one = (x, i) => {
      const c = card(x, i, onStep, 'flow|' + (floor?.id || ''));
      for (const d of (x.part && picks.get(x.part)) || []) { const row = pickRow(d); if (d.q) row.title = d.q; c.append(row); }
      if (Array.isArray(x.after) && x.after.length) c.dataset.after = x.after.join(' ');
      return c;
    };
    for (const g of grouped(steps)) {
      if (!g.lanes) { lay.append(one(g[0], g[1])); continue; }
      const lanes = g.lanes.map(([x]) => x), { head, live, done } = swarmHead(floor, lanes);
      const box = el('div', 'sf-swarm s-' + toneOf(lanes) + (live ? ' live' : '') + (done ? ' is-done' : ''));
      box.style.setProperty('--k', String(g.lanes[0][1]));
      const col = el('div', 'sf-swarm-lanes');
      for (const [x, i] of g.lanes) col.append(one(x, i));
      box.append(head, col);
      lay.append(box);
    }
    const last = steps[steps.length - 1];
    if (last && Array.isArray(last.next) && last.next.length) lay.append(nextCards(last.next));
    root.append(lay);
    // draw the lines once on the page, again whenever the width changes the rows
    let raf = 0;
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => wire(root)); };
    if (typeof ResizeObserver === 'function') new ResizeObserver(again).observe(lay);
    requestAnimationFrame(again);
    return root;
  }

  window.StepFlow = { render, runBadge, stepBadges, effortLevel, effortWord, shortModel, costRing };
})();
