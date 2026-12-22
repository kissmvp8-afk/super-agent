// 一轮的成绩单和逐轮一览（2026-12-22，用户「每轮实验成果的展示看看能不能再优化」）。数由 src/round-card.js 给，这里只画。
// One way of drawing for both: a track per round where further right is always better (a lower-is-better metric is turned round), the part that meets
// the target tinted, every seed its own dot, their spread a pale band, the round's number a bar. Two bands that lie over each other
// are what 「还分不清是不是运气」 looks like.
//   RoundCard.node(card, { next })             a round's own leaf: the verdict, its tracks, what changed / what was bet / what is next;
//                                              .rc-slot, after the main metric, is the caller's
//   RoundCard.ladder(rounds, { onPick })       成绩: every round one under the other on the same scale, a row opens its leaf
//   RoundCard.play(node)                       draws it in (when its leaf opens)
//   RoundCard.chips(changed, max), RoundCard.tone(tone)  also on the chat's report card
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; };
  const num = n => (typeof n !== 'number' ? String(n) : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(3))));
  const TONE = { better: '确实比基线好', worse: '确实比基线差', unsure: '和基线还分不出高下', rerun: '换种子重跑', ablation: '消融', first: '基线' };
  const BET = { supported: ['yes', '猜中了'], contradicted: ['no', '猜错了'], inconclusive: ['maybe', '还说不准'] };
  const nameOf = l => (l.kind === 'this' ? '这一轮' : l.n === 0 ? '基线' : '第 ' + l.n + ' 轮');
  const spread = l => l.dots.length > 1 && l.dots.some(d => d.value !== l.dots[0].value);

  // the scale all lanes of one metric share: 0–100, right is better
  function scaleOf(values, { op, target }) {
    const all = values.concat(typeof target === 'number' ? [target] : []);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (lo === hi) { const d = Math.abs(lo) * .2 || 1; lo -= d; hi += d; }
    const pad = (hi - lo) * .1; lo -= pad; hi += pad;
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

  function chips(changed, max = 8) {
    const box = el('div', 'rc-chips');
    for (const c of changed.slice(0, max)) {
      const chip = el('span', 'rc-chip');
      chip.append(el('span', '', c.label));
      if (c.from !== null && c.from !== undefined) chip.append(el('s', '', num(c.from)), el('i', 'rc-to'));
      chip.append(el('b', '', num(c.to) + (c.unit ? ' ' + c.unit : '')));
      box.append(chip);
    }
    if (changed.length > max) box.append(el('span', 'rc-chip more', '+' + (changed.length - max)));
    return box;
  }
  function tone(kind) {
    return TONE[kind] ? el('span', 'rc-tone k-' + kind, TONE[kind]) : null;
  }

  // next: false when the choice of the next round is already asked on the same leaf
  function node(card, { next = true } = {}) {
    const box = el('section', 'rc k-' + card.tone), main = card.metrics[0], own = main.lanes.find(l => l.kind === 'this');
    const top = el('div', 'rc-top'), big = el('div', 'rc-big');
    big.append(el('b', '', num(own.value)), el('span', '', main.unit || ''));
    const words = el('div', 'rc-words'), t = tone(card.tone), row = el('div', 'rc-tags');
    if (t) row.append(t);
    if (card.total) {
      const pips = el('span', 'rc-pips');
      for (let i = 0; i < card.total; i++) pips.append(el('i', i < card.passed ? 'on' : ''));
      pips.append(el('span', '', card.passed + ' / ' + card.total + ' 项达标'));
      row.append(pips);
    }
    words.append(row);
    if (card.said) words.append(el('p', 'rc-said', card.said));
    top.append(big, words);
    // the slot: what waits for you comes after the result it is about, before the finer points
    box.append(top, figure(main, true), el('div', 'rc-slot'), ...card.metrics.slice(1).map(m => figure(m, false)));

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

  function ladder(rounds, { onPick = () => {} } = {}) {
    const rows = rounds.filter(r => r.card);
    if (rows.length < 2) return null;
    // the metric every round is judged by; a round measured without it has no row
    const key = rows.at(-1).card.metrics[0].key;
    const list = rows.map(r => { const m = r.card.metrics.find(x => x.key === key); return m && { r, m, lane: m.lanes.find(l => l.kind === 'this') }; }).filter(Boolean);
    if (list.length < 2) return null;
    const m = list[0].m, scale = scaleOf(valuesOf(list.map(x => x.lane)), m), box = el('section', 'rc rc-ladder');
    const head = el('div', 'rc-axis'), rail = el('span', 'rc-rail');
    head.append(el('b', 'rc-label', m.label), rail);
    if (scale.goal !== null) rail.append(goalTag(m, scale));
    box.append(head);
    for (const { r, lane } of list) {
      const off = ['rerun', 'ablation'].includes(r.card.tone);
      const row = el('button', 'rc-lane k-this' + (r.card.best ? ' is-best' : '') + (off ? ' is-off' : ''));
      row.type = 'button';
      const name = el('span', 'rc-name', r.n === 0 ? '基线' : r.title);
      name.append(el('small', '', r.n === 0 ? '第 0 轮' : '第 ' + r.n + ' 轮' + (off ? ' · ' + TONE[r.card.tone] : '')));
      const out = el('span', 'rc-value', num(lane.value) + (m.unit ? ' ' + m.unit : ''));
      row.append(name, track(lane, scale, m), out);
      row.setAttribute('aria-label', '第 ' + r.n + ' 轮「' + r.title + '」' + num(lane.value) + (m.unit || '') + (r.card.best ? '，目前最好' : '') + '，打开这一轮');
      if (r.card.changed.length) row.title = r.card.changed.map(c => c.label + ' ' + (c.from ?? '无') + ' → ' + c.to).join('\n');
      row.addEventListener('click', () => onPick(r.n));
      reading(row, lane, scale, out, m.unit ? ' ' + m.unit : '');
      box.append(row);
    }
    return box;
  }

  function play(box) {
    const M = window.Motion;
    if (!box || !M || M.calm()) return;
    box.querySelectorAll('.rc-lane').forEach((row, i) => {
      const delay = M.ms('base') + i * M.ms('stagger', 2);
      const go = (n, frames, extra = 0, easing = 'out') => n && M.animate(n, frames, { duration: 'draw', delay: delay + extra, easing, fill: 'backwards' });
      go(row.querySelector('.rc-gain'), [{ clipPath: row.querySelector('.rc-gain.back') ? 'inset(-6px 0 -6px 100%)' : 'inset(-6px 100% -6px 0)' }, { clipPath: 'inset(-6px 0 -6px 0)' }]);
      go(row.querySelector('.rc-band'), [{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
      go(row.querySelector('.rc-mean'), [{ transform: 'scaleY(0)' }, { transform: 'none' }], M.ms('fast'), 'spring');
      row.querySelectorAll('.rc-dot').forEach((d, k) => go(d, [{ transform: 'scale(0)' }, { transform: 'none' }], M.ms('fast') + k * M.ms('stagger'), 'spring'));
    });
  }

  const api = { node, ladder, play, chips, tone, scaleOf };
  if (typeof window !== 'undefined') window.RoundCard = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
