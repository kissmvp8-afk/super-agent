// 一轮的成绩（2026-12-22 做，12-23 用户「貌似有点复杂了」「能用图的尽量不用文字」后减到一个数字和一条线）。数由 src/round-card.js 给，这里只画。
//   RoundCard.node(card)      a round's own leaf: its number, a disc per target, and one line from the baseline to the target with this
//                             round on it. Colour says better or worse than the baseline, a dashed line that it cannot be told yet.
//                             .rc-slot after it is the caller's (what waits for you).
//   RoundCard.detail(card)    folded under it: every metric on a scale where further right is better, every seed a dot, what changed,
//                             what was bet, what is next
//   RoundCard.play(node)      draws either of them in
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; };
  const num = n => (typeof n !== 'number' ? String(n) : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(3))));
  const TONE = { better: '确实比基线好', worse: '确实比基线差', unsure: '和基线还分不出高下', rerun: '换种子重跑', ablation: '消融', first: '基线' };
  const BET = { supported: ['yes', '猜中了'], contradicted: ['no', '猜错了'], inconclusive: ['maybe', '还说不准'] };
  const nameOf = l => (l.kind === 'this' ? '这一轮' : l.n === 0 ? '基线' : '第 ' + l.n + ' 轮');
  const spread = l => l.dots.length > 1 && l.dots.some(d => d.value !== l.dots[0].value);

  // the scale all lanes of one metric share: 0–100, right is better
  function scaleOf(values, { op, target }, room = .1) {
    const all = values.concat(typeof target === 'number' ? [target] : []);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (lo === hi) { const d = Math.abs(lo) * .2 || 1; lo -= d; hi += d; }
    const pad = (hi - lo) * room; lo -= pad; hi += pad;
    const flip = op === '<=';
    const x = v => +((flip ? hi - v : v - lo) / (hi - lo) * 100).toFixed(2);
    return { x, goal: typeof target === 'number' ? x(target) : null };
  }
  const valuesOf = lanes => lanes.flatMap(l => [l.value, ...l.dots.map(d => d.value)]);

  function track(lane, scale, m, { from = null } = {}) {
    const t = el('span', 'rc-track'), at = (node, v) => { node.style.left = scale.x(v) + '%'; return node; };
    if (scale.goal !== null) { const z = el('span', 'rc-zone'); z.style.left = Math.max(0, scale.goal) + '%'; t.append(z); }
    if (from !== null && from !== lane.value) {   // how far this round moved from the one it is measured against
      const a = scale.x(from), b = scale.x(lane.value), g = el('span', 'rc-gain' + (b < a ? ' back' : ''));
      g.style.left = Math.min(a, b) + '%'; g.style.width = Math.abs(b - a) + '%';
      t.append(g);
    }
    if (spread(lane)) {
      const xs = lane.dots.map(d => scale.x(d.value)), band = el('span', 'rc-band');
      band.style.left = Math.min(...xs) + '%'; band.style.width = Math.max(...xs) - Math.min(...xs) + '%';
      t.append(band, ...lane.dots.map(d => at(el('i', 'rc-dot'), d.value)));
    }
    t.append(at(el('span', 'rc-mean' + (spread(lane) ? '' : ' alone')), lane.value));
    return t;
  }
  // the pointer on a track reads the nearest seed's own number where the round's number stood
  function reading(row, lane, scale, out, unit) {
    if (!spread(lane)) return;
    const dots = [...row.querySelectorAll('.rc-dot')], t = row.querySelector('.rc-track'), rest = out.textContent;
    const off = () => { out.textContent = rest; out.classList.remove('is-seed'); dots.forEach(d => d.classList.remove('on')); };
    t.addEventListener('pointermove', e => {
      const box = t.getBoundingClientRect(), x = (e.clientX - box.left) / box.width * 100;
      let i = 0;
      lane.dots.forEach((d, k) => { if (Math.abs(scale.x(d.value) - x) < Math.abs(scale.x(lane.dots[i].value) - x)) i = k; });
      dots.forEach((d, k) => d.classList.toggle('on', k === i));
      out.textContent = num(lane.dots[i].value) + unit; out.classList.add('is-seed');
      out.title = '种子 ' + lane.dots[i].seed;
    });
    t.addEventListener('pointerleave', off);
  }
  const say = (l, m) => nameOf(l) + (l.kind === 'best' ? '（此前最好的一轮）' : '') + ' ' + num(l.value) + (m.unit ? ' ' + m.unit : '')
    + (l.dots.length ? '，' + l.dots.length + ' 个种子从 ' + num(Math.min(...l.dots.map(d => d.value))) + ' 到 ' + num(Math.max(...l.dots.map(d => d.value))) : '');
  const goalWords = m => '目标 ' + (m.op === '<=' ? '≤ ' : '≥ ') + num(m.target) + (m.unit ? ' ' + m.unit : '');

  function goalTag(m, scale) {
    const g = el('span', 'rc-goal' + (scale.goal > 72 ? ' left' : ''), goalWords(m));
    g.style.left = Math.max(0, scale.goal) + '%';
    return g;
  }
  function figure(m, main) {
    const scale = scaleOf(valuesOf(m.lanes), m), box = el('div', 'rc-metric' + (main ? ' is-main' : ''));
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', m.label + '：' + m.lanes.map(l => say(l, m)).join('；') + (typeof m.target === 'number' ? '；' + goalWords(m) : ''));
    const head = el('div', 'rc-axis'), rail = el('span', 'rc-rail');
    head.append(el('b', 'rc-label', m.label), rail);
    if (scale.goal !== null) rail.append(goalTag(m, scale));
    box.append(head);
    const before = m.lanes.filter(l => l.kind !== 'this').at(-1), mine = m.lanes.find(l => l.kind === 'this').value;
    const met = typeof m.target === 'number' && (m.op === '<=' ? mine <= m.target : mine >= m.target);
    // only the main metric was tested against the baseline and takes the round's colour; another one says whether it met its target or fell back
    if (!main) box.classList.add(met ? 'is-met' : before && scale.x(mine) < scale.x(before.value) ? 'is-back' : 'is-plain');
    for (const l of m.lanes) {
      const row = el('div', 'rc-lane k-' + l.kind), out = el('span', 'rc-value', num(l.value) + (m.unit ? ' ' + m.unit : ''));
      const name = el('span', 'rc-name', nameOf(l));
      if (l.kind === 'best' && main) name.append(el('small', '', '此前最好'));   // best by the main metric, so not said on the others
      row.append(name, track(l, scale, m, { from: l.kind === 'this' && before ? before.value : null }), out);
      if (l.kind === 'this') row.classList.toggle('is-pass', met);
      reading(row, l, scale, out, m.unit ? ' ' + m.unit : '');
      box.append(row);
    }
    return box;
  }

  function chips(changed) {
    const box = el('div', 'rc-chips');
    for (const c of changed) {
      const chip = el('span', 'rc-chip');
      chip.append(el('span', '', c.label));
      if (c.from !== null && c.from !== undefined) chip.append(el('s', '', num(c.from)), el('i', 'rc-to'));
      chip.append(el('b', '', num(c.to) + (c.unit ? ' ' + c.unit : '')));
      box.append(chip);
    }
    return box;
  }

  // the one line of a round. The target's number stands above it and the baseline's below, so the two never meet.
  function path(m) {
    const own = m.lanes.find(l => l.kind === 'this'), base = m.lanes.find(l => l.kind === 'base'), top = m.lanes.find(l => l.kind === 'best');
    const goal = typeof m.target === 'number' ? m.target : null;
    if (!base && goal === null) return null;
    const { x } = scaleOf(m.lanes.map(l => l.value), m, 0), box = el('div', 'rc-path');
    const put = (cls, v, text, title) => { const n = el('span', cls, text); n.style.left = x(v) + '%'; if (title) n.title = title; box.append(n); };
    if (base) {
      const a = x(base.value), b = x(own.value), way = el('span', 'rc-way' + (b < a ? ' back' : ''));
      way.style.left = Math.min(a, b) + '%'; way.style.width = Math.abs(b - a) + '%';
      box.append(way);
      put('rc-from', base.value, null, say(base, m)); put('rc-num is-from', base.value, num(base.value));
    }
    if (top) put('rc-before', top.value, null, say(top, m));
    if (goal !== null) { put('rc-to-reach', goal, null, goalWords(m)); put('rc-num is-goal', goal, (m.op === '<=' ? '≤ ' : '≥ ') + num(goal)); }
    put('rc-here', own.value, null, say(own, m));
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', m.label + '：' + m.lanes.map(l => say(l, m)).join('；') + (goal !== null ? '；' + goalWords(m) : ''));
    return box;
  }
  function node(card) {
    const box = el('section', 'rc k-' + card.tone), main = card.metrics[0], own = main.lanes.find(l => l.kind === 'this');
    const top = el('div', 'rc-top'), big = el('div', 'rc-big');
    big.append(el('b', '', num(own.value)), el('span', '', main.unit || ''));
    big.title = main.label + (TONE[card.tone] ? ' · ' + TONE[card.tone] : '');
    top.append(big);
    if (card.total > 1) {
      const pips = el('span', 'rc-pips'), words = card.passed + ' / ' + card.total + ' 项达标';
      for (let i = 0; i < card.total; i++) pips.append(el('i', i < card.passed ? 'on' : ''));
      pips.title = words; pips.setAttribute('role', 'img'); pips.setAttribute('aria-label', words);
      top.append(pips);
    }
    const line = path(main);
    box.append(top, ...(line ? [line] : []), el('div', 'rc-slot'));
    return box;
  }

  // next: false when the choice of the next round is already asked on the same leaf
  function detail(card, { next = true } = {}) {
    const box = el('div', 'rc rc-detail k-' + card.tone);
    box.append(...card.metrics.map((m, i) => figure(m, i === 0)));
    const flow = el('div', 'rc-flow');
    const part = (title, cls, ...kids) => { const p = el('div', 'rc-part ' + cls); p.append(el('div', 'rc-part-name', title), ...kids); flow.append(p); };
    if (card.changed.length) part(card.from === 0 ? '比基线改了' : '比第 ' + card.from + ' 轮改了', 'k-changed', chips(card.changed));
    if (card.bets.length) part('开跑前猜的', 'k-bets', ...card.bets.map(b => {
      const [mark, word] = BET[b.status] || ['wait', '还没判断'], line = el('div', 'rc-bet is-' + mark);
      line.append(el('i', 'rc-bet-mark'), el('span', '', b.claim), el('em', '', word));
      if (b.reason) line.title = b.reason;
      return line;
    }));
    if (next && card.next) { const n = el('p', 'rc-next', card.next.title); if (card.next.what) n.title = card.next.what; part(card.next.n ? '接着做了第 ' + card.next.n + ' 轮' : '建议接着', 'k-next', n); }
    if (flow.childElementCount) box.append(flow);
    return box;
  }

  function play(box) {
    const M = window.Motion;
    box?.figures?.play(M ? M.ms('base') : 0);   // 这一轮的图（result-figures.js）跟着这一折一起长出来
    if (!box || !M || M.calm()) return;
    const way = box.querySelector('.rc-way'), here = box.querySelector('.rc-here');
    if (way) M.animate(way, [{ transform: 'scaleX(0)' }, { transform: 'none' }], { duration: 'draw', delay: 'base', easing: 'out', fill: 'backwards' });
    if (here) M.animate(here, [{ transform: 'scale(0)' }, { transform: 'none' }], { duration: 'slow', delay: M.ms('base') + (way ? M.ms('draw', .7) : 0), easing: 'spring', fill: 'backwards' });
    box.querySelectorAll('.rc-lane').forEach((row, i) => {
      const delay = M.ms('base') + i * M.ms('stagger', 2);
      const go = (n, frames, extra = 0, easing = 'out') => n && M.animate(n, frames, { duration: 'draw', delay: delay + extra, easing, fill: 'backwards' });
      go(row.querySelector('.rc-gain'), [{ clipPath: row.querySelector('.rc-gain.back') ? 'inset(-6px 0 -6px 100%)' : 'inset(-6px 100% -6px 0)' }, { clipPath: 'inset(-6px 0 -6px 0)' }]);
      go(row.querySelector('.rc-band'), [{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
      go(row.querySelector('.rc-mean'), [{ transform: 'scaleY(0)' }, { transform: 'none' }], M.ms('fast'), 'spring');
      row.querySelectorAll('.rc-dot').forEach((d, k) => go(d, [{ transform: 'scale(0)' }, { transform: 'none' }], M.ms('fast') + k * M.ms('stagger'), 'spring'));
    });
  }

  const api = { node, detail, play, scaleOf };
  if (typeof window !== 'undefined') window.RoundCard = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
