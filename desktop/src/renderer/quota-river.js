'use strict';
// 额度和花费的「河流」图（2026-12-22 用户在三版样张里选了「甲 · 河流」）：左边一家 AI 一只水箱，还剩多少看水位；流到右边，每条需求多厚就花了
// 多少钱（按官方价折算，约 ¥）。斜纹是没做完的活还要用的，断掉的红虚线是不够的那一截。数都是主进程 quota-map.js 算好的，这里只画。
// 电脑花销页、首页小区总管的回答、手机聊天三处共用，窄了自己收紧。
//
//   const node = QuotaRiver.render(map, { onOpen({ project, request }), onAi(id), still })
//   QuotaRiver.update(node, map)     数变了：河道从原来的样子流到新的样子，不重新进场
// 鼠标停在（手指点一下）一家 AI 或一条需求上，只亮和它有关的几道，下面一行说清楚；再点进去。
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QuotaRiver = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const NS = 'http://www.w3.org/2000/svg';
  const AIS = ['claude', 'codex', 'antigravity', 'deepseek', 'kimi', 'grok', 'glm', 'minimax'];
  const REST = '';
  const keyOf = item => item || REST;
  const yuan = n => '¥' + (n >= 100 ? Math.round(n) : n >= 10 ? n.toFixed(1).replace(/\.0$/, '') : n.toFixed(2).replace(/0$/, '').replace(/\.0$/, ''));
  const pct = n => (n < 1 && n > 0 ? '不到 1' : Math.round(n)) + '%';
  let serial = 0;

  // ---- 摆放：全是数，不碰页面（test/quota-river.test.js） ----
  // -> { width, height, tanks: [{ id, y, h, parts }], rows: [{ key, y, h }], flows: [{ key, ai, item, kind, d }] }
  function layout(map, width) {
    const narrow = width < 560;
    const g = narrow ? { left: 58, tank: 16, right: 118, node: 12, unit: .84, gap: 22, rowGap: 14, minRow: 38 }
      : { left: 150, tank: 26, right: Math.min(300, width * .34), node: 22, unit: 1.02, gap: 26, rowGap: 22, minRow: 42 };
    const x0 = g.left, x1 = x0 + g.tank, x2 = width - g.right, x3 = x2 + g.node;
    const tanks = [];
    let y = 6;
    for (const a of map.ais) {
      const h = (a.left === null ? 56 : 100) * g.unit;
      tanks.push({ id: a.id, ai: a, y, h, k: h / 100 });
      y += h + g.gap;
    }
    const leftH = Math.max(0, y - g.gap);
    const items = map.items;
    const moneyOf = i => i.yuan + i.needs.reduce((n, x) => n + x.yuan, 0);
    const all = items.reduce((n, i) => n + moneyOf(i), 0);
    const spare = Math.max(leftH, items.length * (g.minRow + g.rowGap)) - items.length * g.rowGap;
    // one scale for every row; a row too thin for its two lines of words keeps them and leaves the scale alone
    const scale = all > 0 ? Math.min(narrow ? 40 : 60, spare * .92 / all) : 0;
    const rows = [];
    y = 6;
    for (const i of items) {
      const spent = i.yuan * scale, need = i.needs.reduce((n, x) => n + x.yuan, 0) * scale;
      const h = Math.max(g.minRow, spent + need + (need ? 4 : 0));
      rows.push({ key: keyOf(i.id), item: i, y, h, spent, need, cs: 0, cn: 0 });
      y += h + g.rowGap;
    }
    const rightH = Math.max(0, y - g.rowGap), height = Math.max(leftH, rightH) + 10;
    const down = (list, h) => { const d = Math.max(0, (height - 10 - h) / 2); for (const x of list) x.y += d; };
    down(tanks, leftH); down(rows, rightH);
    const byKey = new Map(rows.map(r => [r.key, r]));
    const flows = [], blocks = [], dry = [];
    const r1 = n => Math.round(n * 10) / 10;
    const ribbon = (ya, ha, yb, hb) => {
      const m = r1((x1 + x2) / 2);
      return `M${x1} ${r1(ya)}C${m} ${r1(ya)} ${m} ${r1(yb)} ${r1(x2)} ${r1(yb)}L${r1(x2)} ${r1(yb + hb)}C${m} ${r1(yb + hb)} ${m} ${r1(ya + ha)} ${x1} ${r1(ya + ha)}Z`;
    };
    const middle = (ya, ha, yb, hb) => { const m = r1((x1 + x2) / 2); return `M${x1} ${r1(ya + ha / 2)}C${m} ${r1(ya + ha / 2)} ${m} ${r1(yb + hb / 2)} ${r1(x2)} ${r1(yb + hb / 2)}`; };
    const block = (key, ai, item, kind, x, w, by, bh) => { if (bh > .2) blocks.push({ key, ai, item, kind, x, y: r1(by), w, h: r1(bh) }); };
    for (const t of tanks) {
      const a = t.ai, find = (list, key) => (list || []).find(u => keyOf(u.item) === key);
      let c = t.y;
      if (a.other > 0) { block('o ' + t.id, t.id, null, 'other', x0, g.tank, c, a.other * t.k); c += a.other * t.k; }
      const level = t.y + (a.left === null ? 100 : 100 - a.left) * t.k;   // where what is left begins
      let n = level;
      for (const row of rows) {
        const by = row.item.by.find(x => x.ai === t.id);
        if (by) {
          const u = find(a.uses, row.key), hb = Math.max(1, by.yuan * scale), yb = row.y + row.cs;
          const ha = u ? Math.min(u.points * t.k, Math.max(0, level - c)) : 0;
          // spent before this window began: only a thread, from the top of the tank
          flows.push({ key: 's ' + t.id + ' ' + row.key, ai: t.id, item: row.key, kind: ha > .2 ? 'spent' : 'past', d: ha > .2 ? ribbon(c, ha, yb, hb) : ribbon(t.y, 1.5, yb, hb) });
          block('u ' + t.id + ' ' + row.key, t.id, row.key, 'spent', x0, g.tank, c, ha);
          block('n ' + t.id + ' ' + row.key, t.id, row.key, 'spent', r1(x2), g.node, yb, hb);
          c += ha; row.cs += by.yuan * scale;
        }
        const need = row.item.needs.find(x => x.ai === t.id);
        if (need) {
          const has = find(a.need, row.key)?.points || 0, miss = find(a.short, row.key)?.points || 0;
          const hb = Math.max(1.5, need.yuan * scale), yb = row.y + row.spent + 4 + row.cn;
          const good = has + miss > 0 ? hb * has / (has + miss) : hb;
          const ha = a.left === null ? 2 : Math.min(has * t.k, Math.max(0, t.y + t.h - n));
          if (good > .2) {
            const from = a.left === null ? t.y + t.h - 2 : n;
            flows.push({ key: 'w ' + t.id + ' ' + row.key, ai: t.id, item: row.key, kind: 'need', d: ribbon(from, Math.max(1, ha), yb, good), line: middle(from, Math.max(1, ha), yb, good), running: row.item.running });
            if (a.left !== null) block('v ' + t.id + ' ' + row.key, t.id, row.key, 'need', x0, g.tank, n, ha);
            block('m ' + t.id + ' ' + row.key, t.id, row.key, 'need', r1(x2), g.node, yb, good);
          }
          if (hb - good > .2) {
            block('x ' + t.id + ' ' + row.key, t.id, row.key, 'short', r1(x2), g.node, yb + good, Math.max(3, hb - good));
            const by2 = r1(t.y + t.h + 3);
            dry.push({ key: 'd ' + t.id + ' ' + row.key, ai: t.id, item: row.key, d: `M${x1} ${by2}C${r1(x1 + (x2 - x1) * .3)} ${by2} ${r1(x1 + (x2 - x1) * .25)} ${r1(yb + good + 2)} ${r1(x1 + (x2 - x1) * .55)} ${r1((by2 + yb + good) / 2)}` });
          }
          n += a.left === null ? 0 : ha; row.cn += hb;
        }
      }
      t.level = r1(level);
    }
    return { width, height: Math.ceil(height), narrow, x0, x1, x2: r1(x2), x3: r1(x3), tankW: g.tank, tanks, rows, flows, blocks, dry, byKey };
  }

  // 「今天 21:40」「明天 06:00」「周四 09:00」「1 月 1 日」
  function when(at, now = Date.now()) {
    if (!at) return '';
    const d = new Date(at), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const n = Math.round((day(d) - day(new Date(now))) / 86400000), t = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return n <= 0 ? '今天 ' + t : n === 1 ? '明天 ' + t : n < 7 ? '周' + '日一二三四五六'[d.getDay()] + ' ' + t : (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }

  const nameIn = (map, id) => map.ais.find(a => a.id === id)?.name || id;
  function stateWords(map, i, narrow = false) {
    if (i.state === 'rest') return '';
    if (i.state === 'short') {
      const worst = map.ais.map(a => ({ a, n: (a.short || []).filter(s => s.item === i.id).reduce((x, s) => x + s.points, 0) })).sort((x, y) => y.n - x.n)[0];
      return worst?.n ? (narrow ? '' : worst.a.name + ' ') + '差 ' + pct(worst.n) : '不够做完';
    }
    if (i.state === 'moved') {
      const m = map.moves.find(x => x.request === i.id);
      return m && narrow ? '已换人' : m ? '已换 ' + nameIn(map, m.to) + ' 接' : '够做完';
    }
    return { enough: '够做完', unsure: '还估不准', done: '做完了' }[i.state] || '';
  }
  function aiLine(a, now) {
    const need = (a.need || []).reduce((n, x) => n + x.points, 0), short = (a.short || []).reduce((n, x) => n + x.points, 0);
    if (a.kind === 'metered') return [a.name + ' 按量付费', '本月 ' + yuan(a.spent || 0) + (a.limit ? ' / 上限 ' + yuan(a.limit) : ''), need ? '手上的活还要约 ' + pct(need) : ''].filter(Boolean).join(' · ');
    if (a.left === null) return a.name + ' 的剩余额度读不到，只画花掉的';
    return [a.name + ' ' + (a.label || '') + '剩 ' + pct(a.left), a.resetsAt ? when(a.resetsAt, now) + ' 恢复' : '', need + short ? '手上的活还要约 ' + pct(need + short) : '', short ? '差 ' + pct(short) : '',
      a.other > 0 ? '别处用掉 ' + pct(a.other) : ''].filter(Boolean).join(' · ');
  }
  function itemLine(map, i) {
    return [i.id ? '「' + i.title + '」' : (i.count ? '其余 ' + i.count + ' 件和聊天' : '聊天和其他'), '约 ' + yuan(i.yuan) + (i.cash > 0 ? '（真花 ' + yuan(i.cash) + '）' : i.yuan > 0 ? '（都在订阅里）' : ''),
      i.by.slice(0, 3).map(x => nameIn(map, x.ai) + ' ' + yuan(x.yuan)).join('、'), i.needs.length ? '做完还要约 ' + yuan(i.needs.reduce((n, x) => n + x.yuan, 0)) : ''].filter(Boolean).join(' · ');
  }

  // ---- 画 ----
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const svg = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v)); return n; };
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const colour = id => 'q-' + (AIS.includes(id) ? id : 'else');

  // Keyed children: what stays keeps its element (so its shape can flow into the new one), what is gone fades.
  function sync(parent, list, make, paint) {
    const old = new Map([...parent.children].filter(n => !n.dataset.gone).map(n => [n.dataset.key, n]));
    for (const x of list) {
      let n = old.get(x.key);
      if (n) old.delete(x.key); else { n = make(x); n.dataset.key = x.key; parent.append(n); }
      n.dataset.ai = x.ai || ''; n.dataset.item = x.item ?? '-';
      paint(n, x);
    }
    for (const n of old.values()) {
      n.dataset.gone = '1'; n.classList.add('is-gone');
      if (calm()) n.remove(); else setTimeout(() => n.remove(), 420);
    }
  }
  const shape = (n, d) => { n.setAttribute('d', d); n.style.d = 'path("' + d + '")'; };

  function paint(node) {
    const { map, opts, parts } = node.river, width = Math.max(300, Math.round(parts.stage.clientWidth || node.river.width || 760));
    node.river.width = width;
    const L = layout(map, width), id = node.river.id;
    node.classList.toggle('is-narrow', L.narrow);
    parts.stage.style.height = L.height + 'px';
    parts.pic.setAttribute('viewBox', '0 0 ' + width + ' ' + L.height);
    parts.pic.setAttribute('width', width); parts.pic.setAttribute('height', L.height);
    sync(parts.tanks, L.tanks.map(t => ({ key: t.id, ai: t.id, t })), () => { const g = svg('g'); g.append(svg('rect', { class: 'qr-tank' }), svg('rect', { class: 'qr-water' })); return g; }, (g, { t }) => {
      g.setAttribute('class', colour(t.id) + (t.ai.left === null ? ' is-blind' : ''));
      const box = (r, y, h) => { r.setAttribute('x', L.x0); r.setAttribute('width', L.tankW); r.setAttribute('rx', 4); r.style.y = y + 'px'; r.style.height = Math.max(0, h) + 'px'; r.setAttribute('y', y); r.setAttribute('height', Math.max(0, h)); };
      box(g.children[0], t.y, t.h);
      box(g.children[1], t.level, t.ai.left === null ? 0 : t.y + t.h - t.level);
    });
    sync(parts.flows, L.flows, () => svg('path'), (n, f) => { n.setAttribute('class', 'qr-flow is-' + f.kind + ' ' + colour(f.ai)); shape(n, f.d); n.style.fill = f.kind === 'need' ? 'url(#' + id + '-' + colour(f.ai) + ')' : ''; });
    sync(parts.streams, L.flows.filter(f => f.running), () => svg('path'), (n, f) => { n.setAttribute('class', 'qr-stream ' + colour(f.ai)); shape(n, f.line); });
    sync(parts.dry, L.dry, () => svg('path'), (n, f) => { n.setAttribute('class', 'qr-dry'); shape(n, f.d); });
    sync(parts.blocks, L.blocks, () => svg('rect'), (n, b) => {
      n.setAttribute('class', 'qr-block is-' + b.kind + ' ' + colour(b.ai));
      for (const k of ['x', 'width', 'y', 'height']) { const v = { x: b.x, width: b.w, y: b.y, height: b.h }[k]; n.setAttribute(k, v); n.style[k] = v + 'px'; }
      n.style.fill = b.kind === 'need' ? 'url(#' + id + '-' + colour(b.ai) + ')' : '';
    });
    sync(parts.left, L.tanks.map(t => ({ key: t.id, ai: t.id, t })), ({ t }) => {
      const b = el('button', 'qr-ai'); b.type = 'button';
      const face = el('span', 'qr-face');
      if (window.AiFace) window.AiFace.fill(face, t.id, {});
      b.append(face, el('span', 'qr-name'), el('strong', 'qr-left'), el('small', 'qr-reset'));
      b.addEventListener('click', e => press(node, b, e, () => opts.onAi?.(t.id)));
      return b;
    }, (b, { t }) => {
      const a = t.ai, [, name, left, reset] = b.children;
      b.style.top = Math.round(t.y) + 'px'; b.style.width = L.x0 - 8 + 'px'; b.style.minHeight = Math.round(t.h) + 'px';
      name.textContent = a.name;
      left.textContent = a.kind === 'metered' ? yuan(a.spent || 0) : a.left === null ? '—' : pct(a.left);
      left.classList.toggle('is-low', a.left !== null && a.left < 10 || (a.short || []).length > 0);
      reset.textContent = a.kind === 'metered' ? (a.limit ? '上限 ' + yuan(a.limit) : '按量付费') : a.left === null ? '读不到' : a.resetsAt ? when(a.resetsAt, map.at) + ' 恢复' : '';
      b.setAttribute('aria-label', aiLine(a, map.at));
    });
    sync(parts.right, L.rows.map(r => ({ key: r.key || 'rest', item: r.key, r })), ({ r }) => {
      const b = el('button', 'qr-item'); b.type = 'button';
      b.append(el('span', 'qr-title'), el('strong', 'qr-yuan'), el('small', 'qr-from'), el('small', 'qr-state'));
      b.addEventListener('click', e => press(node, b, e, () => { const i = b.item; if (i.id) opts.onOpen?.({ project: i.project, request: i.id }); }));
      return b;
    }, (b, { r }) => {
      const i = b.item = r.item, [title, y, from, state] = b.children;
      b.className = 'qr-item is-' + i.state + (i.running ? ' is-running' : '');
      b.style.top = Math.round(r.y) + 'px'; b.style.left = L.x3 + 6 + 'px'; b.style.minHeight = Math.round(r.h) + 'px';
      title.textContent = i.id ? i.title : i.count ? '其余 ' + i.count + ' 件' : '聊天和其他';
      y.textContent = yuan(i.yuan);
      from.textContent = [i.id ? i.name || '' : i.count ? '和聊天' : '', i.cash > 0 ? '真花 ' + yuan(i.cash) : ''].filter(Boolean).join(' · ');
      state.textContent = stateWords(map, i, L.narrow);
      b.setAttribute('aria-label', itemLine(map, i) + ' · ' + stateWords(map, i));
    });
    light(node, null);
  }

  // Only what belongs to the one under the pointer stays lit, with one line about it.
  function light(node, b) {
    const { map, parts } = node.river;
    const ai = b?.classList.contains('qr-ai') ? b.dataset.ai : null, item = b?.classList.contains('qr-item') ? b.dataset.item : null;
    node.classList.toggle('is-lit', Boolean(b));
    node.river.lit = b || null;
    const mine = n => (ai !== null ? n.dataset.ai === ai : n.dataset.item === item);
    const things = [...parts.flows.children, ...parts.streams.children, ...parts.dry.children, ...parts.blocks.children];
    const ais = new Set(), items = new Set();
    for (const n of things) { const on = Boolean(b) && mine(n); n.classList.toggle('is-on', on); if (on) { ais.add(n.dataset.ai); items.add(n.dataset.item); } }
    for (const n of parts.left.children) n.classList.toggle('is-on', n === b || Boolean(b) && item !== null && ais.has(n.dataset.ai));
    for (const n of parts.right.children) n.classList.toggle('is-on', n === b || Boolean(b) && ai !== null && items.has(n.dataset.item));
    parts.say.textContent = ai !== null ? aiLine(map.ais.find(a => a.id === ai), map.at) : item !== null ? itemLine(map, b.item) : '';
    parts.foot.classList.toggle('is-saying', Boolean(b));
  }
  // A finger has no hover: its first tap lights the one it is on, the second goes there.
  function press(node, b, e, go) {
    if (e.pointerType === 'touch' && !node.river.ready) { node.river.ready = b; light(node, b); return; }
    if (e.pointerType === 'touch' && node.river.ready !== b) { node.river.ready = b; light(node, b); return; }
    go();
  }

  function render(map, opts = {}) {
    if (!map || !Array.isArray(map.ais) || !map.ais.length) return null;
    const id = 'qr' + (++serial), node = el('div', 'qr');
    const stage = el('div', 'qr-stage'), pic = svg('svg', { class: 'qr-pic', 'aria-hidden': 'true' }), defs = svg('defs');
    for (const c of [...AIS, 'else'].map(colour)) {
      const p = svg('pattern', { id: id + '-' + c, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)', class: c });
      p.append(svg('rect', { width: 6, height: 6, class: 'qr-hatch-bg' }), svg('rect', { width: 2, height: 6, class: 'qr-hatch' }));
      defs.append(p);
    }
    const layer = cls => svg('g', { class: cls });
    const river = layer('qr-river'), flows = layer('qr-flows'), streams = layer('qr-streams'), dry = layer('qr-drys'), tanks = layer('qr-tanks'), blocks = layer('qr-blocks');
    river.append(flows, streams, dry);
    pic.append(defs, river, tanks, blocks);
    const left = el('div', 'qr-side'), right = el('div', 'qr-side');
    stage.append(pic, left, right);
    const foot = el('div', 'qr-foot'), say = el('p', 'qr-say'), key = el('p', 'qr-key');
    for (const [k, w] of [['spent', '花掉的'], ['need', '还要用的'], ['short', '不够的'], ['other', '别处用的']]) { const s = el('span', '', w); s.prepend(el('i', 'is-' + k)); key.append(s); }
    say.setAttribute('role', 'status');
    foot.append(key, say);
    node.append(stage, foot);
    node.river = { id, map, opts, lit: null, parts: { stage, pic, flows, streams, dry, tanks, blocks, left, right, foot, say } };
    const over = e => { const b = e.target.closest?.('.qr-ai, .qr-item'); if (b !== node.river.lit && e.pointerType !== 'touch') light(node, b); };
    stage.addEventListener('pointerover', over);
    stage.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') light(node, null); });
    stage.addEventListener('focusin', e => { if (e.target.matches?.(':focus-visible')) light(node, e.target.closest('.qr-ai, .qr-item')); });
    stage.addEventListener('focusout', () => { if (!node.river.ready) light(node, null); });
    node.addEventListener('click', e => { if (!e.target.closest('.qr-ai, .qr-item')) { node.river.ready = null; light(node, null); } });
    if (!opts.still && !calm()) node.classList.add('is-coming');
    // drawn once it has its width, and again when that changes
    new ResizeObserver(() => { const w = Math.round(stage.clientWidth); if (w && w !== node.river.drawn) { node.river.drawn = w; paint(node); if (node.classList.contains('is-coming')) setTimeout(() => node.classList.remove('is-coming'), 2000); } }).observe(stage);
    return node;
  }
  function update(node, map) {
    if (!node?.river || !map?.ais?.length) return false;
    node.river.map = map;
    if (node.river.drawn) paint(node);
    return true;
  }

  return { render, update, layout, when, stateWords, aiLine, itemLine };
});
