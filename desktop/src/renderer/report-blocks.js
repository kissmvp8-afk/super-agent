'use strict';
// 图文汇报（2026-12-18 用户：小区总管汇报进度「不能只汇报文字，它应该是汇报一个图文并茂」，参考 OpenUI 的做法：一套定好的组件，
// 回答只能用这些组件拼）。电脑首页的小区总管和手机聊天共用这一份画法。数字全部来自主进程 district-blocks.js（从需求账本、楼层步骤、
// 待你处理看板、花费账数出来，和那段话同一处），这里只照着画，不算、不改。
//
//   const node = ReportBlocks.render(blocks, { onOpen, rows })   // onOpen({ project, floor?, request? })：点项目卡、某一层或某件等你的事
//   rows（手机，2026-12-22 用户选「一行一个项目」）：几个项目收成一张清单，一行一个，等你的那个先展开，点一行展开它的各层
//
// 图块：stats（一排大数字）、project（进度环 + 每层一条步骤条，正在做的那步和谁在做）、needs（等你拿主意）、spend（本月花费条）、quota（额度和花费的河流图）。
// 苹果风（和白板蜂群、步骤树一样）：系统字、系统色；进场时环画出来、条从左边长出来、数字落定，减少动态效果时直接出现。
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReportBlocks = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const NS = 'http://www.w3.org/2000/svg';
  const STATE_WORDS = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const EFFORT = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
  const yuan = n => '¥' + (Number(n) || 0).toFixed(2);

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }
  function svg(tag, attrs) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
    return n;
  }
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = (name, k = 1) => (typeof window !== 'undefined' && window.Motion ? window.Motion.ms(name, k) : { fast: 160, base: 260, slow: 420, stagger: 40 }[name] * k);
  const ease = () => (typeof window !== 'undefined' && window.Motion ? window.Motion.ease('out') : 'cubic-bezier(.2, .8, .2, 1)');

  // 进度环：做完的一段绿，在做的一段蓝（没做完的那截），中间写 做完/总数
  function ring(done, total, working, { size = 46 } = {}) {
    const r = size / 2 - 4, c = 2 * Math.PI * r;
    const box = el('span', 'rb-ring');
    const s = svg('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, 'aria-hidden': 'true' });
    s.append(svg('circle', { class: 'rb-ring-track', cx: size / 2, cy: size / 2, r }));
    const part = (from, len, cls) => {
      if (len <= 0) return null;
      const a = svg('circle', { class: cls, cx: size / 2, cy: size / 2, r, 'stroke-dasharray': (len * c).toFixed(2) + ' ' + c.toFixed(2),
        'stroke-dashoffset': (-from * c).toFixed(2), transform: 'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')' });
      s.append(a);
      return a;
    };
    const t = Math.max(1, total);
    const d = Math.min(done, total) / t, w = Math.min(working, Math.max(0, total - done)) / t;
    const arcs = [part(0, d, 'rb-ring-done'), part(d, w, 'rb-ring-doing')].filter(Boolean);
    box.append(s, el('span', 'rb-ring-n', total ? done + '/' + total : '–'));
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', total ? '需求 ' + total + ' 条，做完 ' + done + ' 条' + (working ? '，' + working + ' 条在做' : '') : '还没有需求');
    box._arcs = arcs.map(a => ({ a, len: Number(a.getAttribute('stroke-dasharray').split(' ')[0]), c }));
    return box;
  }

  function stats(b) {
    const row = el('div', 'rb-stats');
    for (const i of b.items || []) {
      const tile = el('div', 'rb-stat' + (i.tone ? ' is-' + i.tone : ''));
      tile.dataset.key = i.key || '';
      const n = el('div', 'rb-stat-n');
      const val = Number(i.value);
      if (Number.isFinite(val)) {
        n.dataset.to = String(val);
        if (i.unit === '¥') n.dataset.unit = '¥';
        if (Number.isFinite(i.of)) n.dataset.of = String(i.of);
      }
      if (i.unit === '¥') n.textContent = yuan(i.value);
      else { n.textContent = String(i.value); if (Number.isFinite(i.of)) n.append(el('small', null, '/' + i.of)); }
      tile.append(n, el('div', 'rb-stat-l', i.label));
      row.append(tile);
    }
    return row;
  }

  function who(w) {
    if (!w || !w.ai) return null;
    const b = el('span', 'rb-who');
    b.append(el('b', null, w.ai));
    if (w.model) b.append(el('span', null, w.model));
    if (w.effort) b.append(el('span', 'rb-effort', EFFORT[w.effort] || w.effort));
    return b;
  }

  function project(b, onOpen, row = null) {   // row: { open } as one line of a list; the line itself folds and unfolds
    const card = el('section', 'rb-project' + (b.waiting ? ' is-wait' : b.working ? ' is-doing' : b.total && b.done >= b.total ? ' is-done' : ''));
    card.dataset.project = b.id || '';
    const headRow = el('div', 'rb-phead-row');
    const head = el('button', 'rb-phead');
    head.type = 'button';
    if (!row) head.title = '看「' + b.name + '」的白板';
    const words = el('span', 'rb-pwords');
    words.append(el('span', 'rb-pname', b.name));
    if (b.goal) words.append(el('span', 'rb-pgoal', b.goal));
    const tags = el('span', 'rb-tags');
    if (b.unavailable) tags.append(el('span', 'rb-tag', '暂时读不到'));
    if (b.missing) tags.append(el('span', 'rb-tag', '文件夹没接上'));
    if (b.waiting) tags.append(el('span', 'rb-tag is-wait', b.waiting + ' 件等你'));
    if (b.working) tags.append(el('span', 'rb-tag is-doing', b.working + ' 条在做'));
    if (b.spent) tags.append(el('span', 'rb-tag', yuan(b.spent)));
    if (tags.childElementCount) words.append(tags);
    head.append(ring(b.done, b.total, b.working, row ? { size: 34 } : {}), words);
    headRow.append(head);
    const hasFloors = (b.floors || []).length > 0;
    const folds = row && hasFloors;
    head.addEventListener('click', () => {
      if (!folds) return onOpen?.({ project: b.id });
      head.setAttribute('aria-expanded', String(!card.classList.toggle('is-collapsed')));
    });
    if (folds) {
      card.classList.toggle('is-collapsed', !row.open);
      head.setAttribute('aria-expanded', String(Boolean(row.open)));
      head.append(el('i', 'rb-chev'));
    } else if (hasFloors) {
      const fold = el('button', 'rb-fold-btn', '▾');
      fold.type = 'button';
      fold.setAttribute('aria-expanded', 'true');
      fold.setAttribute('aria-label', '收起或展开楼层进度');
      fold.title = '收起楼层进度';
      fold.addEventListener('click', e => {
        e.stopPropagation();
        const collapsed = card.classList.toggle('is-collapsed');
        fold.setAttribute('aria-expanded', String(!collapsed));
        fold.title = collapsed ? '展开楼层进度' : '收起楼层进度';
      });
      headRow.append(fold);
    }
    card.append(headRow);
    if (hasFloors) {
      const wrap = el('div', 'rb-floors-wrap');
      const list = el('ol', 'rb-floors');
      for (const f of b.floors) {
        const li = el('li', 'rb-floor is-' + f.tone);
        const go = el('button', 'rb-frow');
        go.type = 'button';
        go.dataset.floor = f.id || '';
        go.title = (f.level ? f.level + 'F ' : '') + f.name + '：' + (STATE_WORDS[f.tone] || '');
        go.append(el('span', 'rb-dot'), el('span', 'rb-fname', (f.level ? f.level + 'F ' : '') + f.name));
        // 一步一格：做完绿、在做蓝（会呼吸）、等你橙、卡住红、没做灰
        const strip = el('span', 'rb-strip');
        strip.setAttribute('role', 'img');
        const n = s => (f.steps || []).filter(x => x === s).length;
        strip.setAttribute('aria-label', (f.steps || []).length ? (f.steps.length + (f.more || 0)) + ' 步，做完 ' + n('done') + ' 步' + (n('doing') ? '，在做 ' + n('doing') : '') + (n('wait') ? '，等你 ' + n('wait') : '') + (n('stuck') ? '，卡住 ' + n('stuck') : '') : '还没有步骤');
        for (const s of f.steps || []) strip.append(el('i', 'rb-seg is-' + s));
        if (f.more) strip.append(el('em', null, '+' + f.more));
        if (!(f.steps || []).length) strip.append(el('i', 'rb-seg is-empty'));
        go.append(strip);
        li.append(go);
        if (f.now) {
          const now = el('div', 'rb-now is-' + (f.nowState || 'doing'));
          now.append(el('span', 'rb-now-k', f.retrying ? '重试中' : STATE_WORDS[f.nowState] || '在做'), el('span', 'rb-now-t', f.now));
          const w = who(f.who);
          if (w) now.append(w);
          li.append(now);
        }
        go.addEventListener('click', () => onOpen?.({ project: b.id, floor: f.id }));
        list.append(li);
      }
      if (b.moreFloors) list.append(el('li', 'rb-more', '还有 ' + b.moreFloors + ' 层'));
      if (folds) {
        const li = el('li'), go = el('button', 'rb-go', '看白板');
        go.type = 'button';
        go.addEventListener('click', () => onOpen?.({ project: b.id }));
        li.append(go); list.append(li);
      }
      wrap.append(list);
      card.append(wrap);
    }
    return card;
  }

  function needs(b, onOpen) {
    const box = el('section', 'rb-needs');
    box.append(el('div', 'rb-h', '等你拿主意'));
    const list = el('ul', 'rb-need-list');
    for (const i of b.items || []) {
      const li = el('li');
      const go = el('button', 'rb-need');
      go.type = 'button';
      go.append(el('span', 'rb-diamond'), el('span', 'rb-need-t', i.label), el('span', 'rb-need-m', [i.name, i.floorName].filter(Boolean).join(' · ')));
      go.addEventListener('click', () => onOpen?.({ project: i.project, floor: i.floor || null, request: i.request || null }));
      li.append(go);
      list.append(li);
    }
    if (b.more) list.append(el('li', 'rb-more', '还有 ' + b.more + ' 件'));
    box.append(list);
    return box;
  }

  function spend(b, onOpen) {
    const box = el('section', 'rb-spend');
    const h = el('div', 'rb-h', '本月花费');
    h.append(el('b', null, yuan(b.total)));
    box.append(h);
    const total = Number(b.total) || (b.items || []).reduce((s, x) => s + (Number(x.value) || 0), 0);
    const max = Math.max(...(b.items || []).map(i => i.value), 0.01);
    for (const i of b.items || []) {
      const row = el('button', 'rb-bar');
      row.type = 'button';
      const pct = total > 0 ? Math.round(100 * (Number(i.value) || 0) / total) : 0;
      row.title = i.name + '：' + yuan(i.value) + '（占 ' + pct + '%）';
      const fill = el('span', 'rb-bar-fill');
      fill.dataset.k = String(Math.max(0.02, i.value / max));
      const track = el('span', 'rb-bar-track');
      track.append(fill);
      const val = el('span', 'rb-bar-v', yuan(i.value));
      val.append(el('em', 'rb-bar-pct', pct + '%'));
      row.append(el('span', 'rb-bar-name', i.name), track, val);
      row.addEventListener('click', () => onOpen?.({ project: i.project }));
      box.append(row);
    }
    return box;
  }

  // 额度和花费的河流图（quota-river.js）；进场它自己画
  function river(b, onOpen, onAi) {
    const box = el('section', 'rb-river');
    const pic = typeof window !== 'undefined' && window.QuotaRiver?.render(b.map, { onOpen, onAi });
    if (!pic) return null;
    box.append(pic);
    return box;
  }

  function countUp(node, elN) {
    const to = Number(elN.dataset.to);
    if (!Number.isFinite(to) || to === 0) return;
    const unit = elN.dataset.unit;
    const ofVal = elN.dataset.of;
    const dur = ms('slow', 1.4);
    const t0 = performance.now();
    const draw = v => {
      if (unit === '¥') elN.textContent = yuan(v);
      else {
        elN.textContent = String(Math.round(v));
        if (ofVal !== undefined) elN.append(el('small', null, '/' + ofVal));
      }
    };
    const tick = now => {
      if (!node.isConnected) return;
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      draw(to * e);
      if (k < 1) requestAnimationFrame(tick);
      else draw(to);
    };
    requestAnimationFrame(tick);
  }

  // 进场：卡片一张张浮上来，环画出来，数字滚动落定，步骤格和花费条从左长出来
  function play(node) {
    for (const f of node.querySelectorAll('.rb-bar-fill')) f.style.transform = 'scaleX(' + f.dataset.k + ')';
    if (calm() || !node.animate) return;
    const e = ease();
    [...node.children].forEach((c, i) => c.animate([{ opacity: 0, transform: 'translateY(10px) scale(.985)' }, { opacity: 1, transform: 'none' }],
      { duration: ms('slow'), delay: i * ms('stagger', 1.5), easing: e, fill: 'backwards' }));
    for (const n of node.querySelectorAll('.rb-stat-n[data-to]')) countUp(node, n);
    for (const r of node.querySelectorAll('.rb-ring')) (r._arcs || []).forEach(({ a, len, c }, i) => a.animate([{ strokeDasharray: '0 ' + c }, { strokeDasharray: len + ' ' + c }],
      { duration: ms('slow', 1.6), delay: ms('base') + i * ms('slow', .8), easing: e, fill: 'backwards' }));
    node.querySelectorAll('.rb-strip').forEach((s, i) => [...s.children].forEach((g, j) => g.animate([{ transform: 'scaleX(0)', opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: ms('base'), delay: ms('base') + i * ms('stagger') + j * 18, easing: e, fill: 'backwards' })));
    for (const f of node.querySelectorAll('.rb-bar-fill')) f.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(' + f.dataset.k + ')' }],
      { duration: ms('slow', 1.4), delay: ms('slow'), easing: e, fill: 'backwards' });
  }

  function render(blocks, { onOpen = null, onAi = null, rows = false } = {}) {
    const node = el('div', 'rb');
    const projects = (Array.isArray(blocks) ? blocks : []).filter(b => b.type === 'project');
    const list = rows && projects.length > 1 ? el('div', 'rb-list') : null;
    const open = list && (projects.find(b => b.waiting) || projects.find(b => b.working));
    for (const b of Array.isArray(blocks) ? blocks : []) {
      if (list && b.type === 'project') { if (!list.parentNode) node.append(list); list.append(project(b, onOpen, { open: b === open })); continue; }
      const part = b.type === 'stats' ? stats(b) : b.type === 'project' ? project(b, onOpen) : b.type === 'needs' ? needs(b, onOpen) : b.type === 'spend' ? spend(b, onOpen)
        : b.type === 'quota' ? river(b, onOpen, onAi) : null;
      if (part) node.append(part);
    }
    if (!node.childElementCount) return null;
    // drawn once it is on the page (the bars need their width)
    requestAnimationFrame(() => {
      if (node.dataset.played) return;
      node.dataset.played = '1';
      if (node.isConnected) play(node); else still(node);
    });
    return node;
  }
  // a turn drawn again (the chat redraws): no entrance, straight to the end state
  function still(node) {
    if (!node) return node;
    node.dataset.played = '1';
    for (const q of node.querySelectorAll('.qr')) q.classList.remove('is-coming');
    for (const f of node.querySelectorAll('.rb-bar-fill')) f.style.transform = 'scaleX(' + f.dataset.k + ')';
    return node;
  }

  return { render, still, ring };
});
