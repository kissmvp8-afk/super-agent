'use strict';
// 出错的「断线」图（2026-12-23 用户：「出错时一张图说清原因，一键重试」，四题都选了第一项）：
//   一头是你的电脑，一头是要用的 AI 或训练机，断在哪一段就画在哪一段；下面一句话、一个按钮。别的（补充几句、到此为止、原始信息）收进「···」。
//   软件自己在修的时候，一颗光点一趟趟去试那个断口；接上了，线当场连起来、那一头亮回来。
// 原因和按钮上的字来自 friendly.js 的 diagnose（电脑主进程、页面、手机同一份）；这里只管画。电脑和手机共用，所以不写 style 属性（手机页的 CSP 不许）。
//
//   TroubleFigure.figure(t)   -> <svg>      t: { cause, who, whoName, other, machine, rounds, note }
//   TroubleFigure.card(spec)  -> <div>      spec: { t, head, go, onGo, more: [节点], heal: { at, words }, onCancel, small }
//   TroubleFigure.mend(card, 位置?)  接上了：在原地放一张会自己收走的「接上了」（页面这时多半已经重画）
//   TroubleFigure.CAUSES      画得出的原因
(root => {
  const CAUSES = ['net', 'busy', 'timeout', 'machine', 'quota', 'login', 'install', 'model', 'mem', 'deps', 'disk', 'github', 'backend', 'budget', 'check', 'ask', 'wait', 'other'];
  // where the line is broken: between the computer and the net, on the way, or at the far end
  const placeOf = cause => (cause === 'net' ? 'near' : ['quota', 'mem', 'install', 'busy', 'timeout', 'deps', 'budget', 'model'].includes(cause) ? 'end' : 'way');
  const drawn = cause => (CAUSES.includes(cause) ? cause : 'other');
  if (typeof document === 'undefined') { module.exports = { CAUSES, placeOf, drawn }; return; }

  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  function s(tag, attrs, ...kids) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); e.append(...kids.filter(Boolean)); return e; }
  const g = (cls, x, y, ...kids) => s('g', { class: cls, transform: 'translate(' + x + ' ' + y + ')' }, ...kids);
  const p = (cls, d) => s('path', { class: cls, d });
  const label = (x, t, y = 116) => { const n = s('text', { class: 'tf-label', x, y }); n.textContent = String(t || '').slice(0, 16); return n; };
  const Y = 58, NEAR = 60, FAR = 460;

  const laptop = x => g('tf-near', x, Y, s('rect', { class: 'tf-i', x: -27, y: -24, width: 54, height: 36, rx: 4 }), p('tf-i', 'M-36 12H36L31 20H-31Z'), p('tf-n', 'M-6 16H6'));
  const server = x => g('tf-far', x, Y + 2, ...[-26, -8, 10].flatMap(y => [s('rect', { class: 'tf-i', x: -30, y, width: 60, height: 16, rx: 3 }), p('tf-n', 'M-2 ' + (y + 8) + 'H20'),
    s('circle', { class: 'tf-lamp', cx: -20, cy: y + 8, r: 2.8 })]));
  function face(who, x, cls = 'tf-far', r = 32) {
    const pic = root.AiFace?.svg(who);
    if (!pic) return g(cls, x, Y, s('circle', { class: 'tf-i', r }), p('tf-n', 'M-10 4h20M-10 -6h20'));
    for (const [k, v] of Object.entries({ x: x - r, y: Y - r, width: 2 * r, height: 2 * r })) pic.setAttribute(k, v);
    return s('g', { class: cls }, pic);
  }
  const halo = r => s('circle', { class: 'tf-halo', r });
  const cross = x => g('tf-cut', x, Y, halo(27), p('tf-n tf-bad tf-thick', 'M-8 -8l16 16M8 -8l-16 16'));
  const line = (a, b, cls = '') => p('tf-line ' + cls, 'M' + a + ' ' + Y + 'H' + b);
  const BADGE = {   // what stands in the break
    login: () => [p('tf-n tf-bad', 'M-8 -5V-11a8 8 0 0 1 16 0V-5'), s('rect', { class: 'tf-i tf-bad', x: -12, y: -5, width: 24, height: 18, rx: 3 }), p('tf-n tf-bad', 'M0 3v3')],
    busy: () => [s('circle', { class: 'tf-n tf-bad', r: 12 }), p('tf-n tf-bad', 'M0 -7V0l5 3')],
    model: () => [p('tf-n tf-bad tf-thick', 'M-5 -6a5.5 5.5 0 1 1 7.5 5c-2 1-2.5 2-2.5 4M0 9.5v.2')],
    budget: () => [s('circle', { class: 'tf-n tf-bad', r: 12 }), p('tf-n tf-bad', 'M-5 -6l5 6 5-6M0 0v7M-5 1h10M-5 4.5h10')],
    deps: () => [s('rect', { class: 'tf-n tf-bad', x: -11, y: -11, width: 22, height: 22, rx: 3, 'stroke-dasharray': '4 4' }), p('tf-n tf-bad', 'M0 -5v10M-5 0h10')],
  };
  BADGE.timeout = BADGE.busy;
  const badge = (cause, x) => (BADGE[cause] ? g('tf-cut', x, Y, halo(28), ...BADGE[cause]()) : cross(x));

  // the way from the computer to what it needs, broken at `cut`; .tf-gap is the piece that joins it again
  function way(cause, end, t, { near = laptop(NEAR), from = 106, to = 414 } = {}) {
    const cut = { near: 158, way: 270, end: 356 }[placeOf(cause)];
    return [near, line(from, cut - 34), line(cut + 34, to, 'tf-off'), s('path', { class: 'tf-line tf-gap', d: 'M' + (cut - 34) + ' ' + Y + 'H' + to, pathLength: 100 }),
      badge(cause, cut), s('circle', { class: 'tf-pulse is-' + placeOf(cause), cx: from, cy: Y, r: 5 }), end];
  }
  const DRAW = {
    net: t => [...way('net', face(t.who, FAR), t), g('tf-far', 270, Y, s('circle', { class: 'tf-i', r: 23 }), p('tf-n', 'M-23 0H23M0 -23C-13 -9 -13 9 0 23M0 -23C13 -9 13 9 0 23'))],
    machine: t => [...way('machine', server(FAR), t), label(NEAR, '电脑'), label(FAR, t.machine || '训练机')],
    quota: t => [laptop(NEAR), line(106, 398), s('circle', { class: 'tf-track', cx: FAR, cy: Y, r: 41 }), s('path', { class: 'tf-empty', d: 'M' + FAR + ' ' + (Y - 41) + 'a41 41 0 0 1 5 .3' }),
      face(t.who, FAR, 'tf-far', 29), s('circle', { class: 'tf-pulse is-full', cx: 106, cy: Y, r: 5 }), t.note ? label(FAR, t.note, 126) : null],
    install: t => [laptop(NEAR), line(106, 410, 'tf-off tf-dash'), g('', FAR, Y, s('circle', { class: 'tf-n tf-bad', r: 33, 'stroke-dasharray': '5 6' }), p('tf-n tf-bad', 'M0 -15v24M-10 0l10 10 10-10M-13 18h26')), label(FAR, t.whoName || '')],
    mem: t => [laptop(NEAR), line(106, 398), s('rect', { class: 'tf-i', x: 424, y: 24, width: 72, height: 70, rx: 5 }), ...[0, 1, 2, 3].map(i => s('rect', { class: 'tf-bar', x: 431, y: 78 - i * 14, width: 58, height: 10, rx: 2 })),
      s('rect', { class: 'tf-over', x: 431, y: 9, width: 58, height: 10, rx: 2 }), s('rect', { class: 'tf-over', x: 440, y: -6, width: 58, height: 10, rx: 2, transform: 'rotate(7 469 0)' }),
      s('circle', { class: 'tf-pulse is-full', cx: 106, cy: Y, r: 5 }), label(FAR, t.machine || '训练机')],
    disk: () => [g('', 260, Y, p('tf-i', 'M-46 -30V34C-46 48 46 48 46 34V-30'), p('tf-over tf-soft', 'M-44 -22V34C-44 45 44 45 44 34V-22C44 -11 -44 -11 -44 -22Z'), s('ellipse', { class: 'tf-i', cx: 0, cy: -30, rx: 46, ry: 13 }), s('ellipse', { class: 'tf-over tf-soft', cx: 0, cy: -28, rx: 40, ry: 8 }))],
    check: t => { const n = Math.min(Math.max(Number(t.rounds) || 3, 1), 7), step = 22;
      return [face(t.who, 130, ''), face(t.other || 'checker', 390, ''), p('tf-line', 'M172 42C220 16 300 16 348 42'), p('tf-line tf-badline', 'M348 74C300 100 220 100 172 74M172 74l12 -1M172 74l6 11'),
        ...Array.from({ length: n }, (_, i) => s('circle', { class: 'tf-bead', cx: 260 + (i - (n - 1) / 2) * step, cy: Y, r: 5.5 }))]; },
    ask: t => [face(t.who, 200, ''), p('tf-i tf-bad', 'M262 30H352a10 10 0 0 1 10 10V76a10 10 0 0 1 -10 10H280L262 98V40'), g('', 312, Y, ...BADGE.model())],
    wait: () => [180, 340].flatMap(x => [g('', x, Y, s('rect', { class: 'tf-i', x: -30, y: -24, width: 60, height: 48, rx: 6 }), p('tf-n', 'M-16 -6h32M-16 6h20'))]).concat(p('tf-line tf-badline', 'M214 44C240 26 280 26 306 44M306 44l-12 -2M306 44l-5 -11M306 74C280 92 240 92 214 74M214 74l12 2M214 74l5 11')),
    github: t => [...way('github', g('tf-far', FAR, Y, s('circle', { class: 'tf-i', r: 32 }), p('tf-n', 'M-10 -8V10M-10 4C-10 -2 10 4 10 -7'), ...[[-10, -13], [-10, 15], [10, -12]].map(([cx, cy]) => s('circle', { class: 'tf-i', cx, cy, r: 4.5 }))), t), label(FAR, 'GitHub')],
    backend: () => way('backend', g('tf-far', FAR, Y, s('circle', { class: 'tf-i', r: 32 }), s('circle', { class: 'tf-n', r: 10 }), p('tf-n', 'M0 -20v7M0 13v7M-20 0h7M13 0h7M-14 -14l5 5M9 9l5 5M14 -14l-5 5M-9 9l-5 5')), {}),
    deps: t => [...way('deps', server(FAR), t), label(FAR, t.machine || '训练机')],
  };
  for (const c of ['login', 'busy', 'timeout', 'model', 'budget', 'other']) DRAW[c] = t => way(c, face(t.who, FAR), t);

  function figure(t = {}) {
    const cause = drawn(t.cause);
    const svg = s('svg', { class: 'tf', viewBox: '0 -14 520 146', role: 'img', 'data-cause': cause }, ...DRAW[cause](t).filter(Boolean));
    svg.setAttribute('aria-label', t.head || '出错了');
    return svg;
  }

  function card({ t, head = t.head, go = t.go, onGo = null, more = [], heal = null, onCancel = null, field = null, small = false }) {
    const box = el('div', 'trouble' + (small ? ' is-small' : '') + (heal ? ' is-trying' : ''));
    box.dataset.cause = drawn(t.cause);
    const words = el('p', 'trouble-say', head);
    box.append(figure(t), words);
    if (t.advice && !heal) box.append(el('p', 'trouble-tip', t.advice));   // what was tried by itself, and what it needs
    if (field) box.append(field);
    if (heal) {
      const row = el('div', 'trouble-row');
      row.append(el('span', 'trouble-plan', heal.words));
      if (onCancel) { const b = el('button', 'link', '不等了'); b.type = 'button'; b.addEventListener('click', onCancel); row.append(b); }
      box.append(row);
    }
    if (onGo && !(heal && heal.only)) {
      const b = el('button', heal ? 'secondary trouble-go' : 'primary trouble-go', heal ? '现在就试' : go);
      b.type = 'button';
      b.addEventListener('click', async () => {
        if (box.classList.contains('is-busy')) return;
        b.disabled = true;
        box.classList.add('is-busy', 'is-trying');
        words.textContent = '正在处理……';
        const at = box.getBoundingClientRect(), since = Date.now();   // the page may have drawn itself anew by the time it is done
        try {
          const done = await onGo(b);
          if (done === 'later') { words.textContent = '弄好了会自动接着做'; box.classList.remove('is-trying'); }
          else if (box.isConnected) mend(box);
          else if (Date.now() - since < 5000) mend(box, at);
        } catch (error) {
          words.textContent = '还是没成：' + String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 80);
          b.disabled = false;
          box.classList.remove('is-busy', 'is-trying');
        }
      });
      box.append(b);
    }
    const extra = more.filter(Boolean);
    if (extra.length) {
      const d = el('details', 'trouble-raw'), sum = el('summary', null, '···');
      sum.setAttribute('aria-label', '更多');
      sum.title = '更多';
      d.append(sum, ...extra);
      box.append(d);
    }
    return box;
  }

  // The page redraws as soon as the work goes on, so the joined line plays on a copy laid over the same place, which then goes.
  function mend(box, at = box.getBoundingClientRect(), words = '接上了') {
    const copy = box.cloneNode(true);
    if (!at.width) return;
    copy.classList.remove('is-trying', 'is-busy');
    copy.classList.add('is-mended');
    copy.querySelector('.trouble-raw')?.remove();
    copy.querySelector('.trouble-say').textContent = words;
    copy.inert = true;
    Object.assign(copy.style, { left: at.left + 'px', top: at.top + 'px', width: at.width + 'px', height: at.height + 'px' });
    document.body.append(copy);
    const M = root.Motion, calm = M?.calm?.(), gone = () => copy.remove();
    setTimeout(() => {
      if (calm || !copy.animate) return gone();
      copy.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px) scale(.98)' }], { duration: M ? M.ms('exit') : 260, easing: 'ease-in', fill: 'forwards' }).finished.then(gone, gone);
    }, calm ? 700 : 1500);
  }

  root.TroubleFigure = { figure, card, mend, CAUSES, placeOf, drawn };
})(typeof window === 'undefined' ? globalThis : window);
