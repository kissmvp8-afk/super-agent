'use strict';
// 研究页顶上：同一层的几个方向（2026-12-26 用户选「切换加一张对照图」）。点名字换到那个方向；成绩是同一个指标的画在一张图里，
// 指标不同的不放在一起（line-compare.js groups）。图能收起，记在 localStorage。只有一个方向时什么都不画。
//
//   ResearchPeers.mount(host, { onPick(request) }) -> { draw(peers, current) }
//     peers: [{ request, title, state, words, score? }]，做完的也在
(function () {
  const KEY = 'research.compare.shut', C = window.LineCompare;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const shut = { get: () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } }, set: v => { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* only a convenience */ } } };
  function mount(host, { onPick }) {
    let drawn = '', lines = '';
    return {
      draw(peers, current) {
        const sig = JSON.stringify([peers, current]);
        if (sig === drawn) return;
        drawn = sig;
        host.hidden = peers.length < 2;
        if (host.hidden) { host.replaceChildren(); lines = ''; return; }
        const held = host.contains(document.activeElement) ? document.activeElement.dataset.request : null;
        const groups = C.groups(peers), group = groups.find(g => g.some(x => x.request === current)) || [...groups].sort((a, b) => b.length - a.length)[0] || null;
        const lead = new Set(groups.map(C.leader));
        const tabs = el('div', 'rp-tabs');
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', '同一层的几个方向');
        for (const p of peers) {
          const b = el('button', 'sf-line-i is-' + p.state + (p.request === current ? ' on' : '') + (lead.has(p.request) ? ' is-lead' : ''));
          b.type = 'button';
          b.dataset.request = b.dataset.id = p.request;   // id: drawn anew it is known as the same one (redraw.js)
          b.setAttribute('role', 'tab');
          b.setAttribute('aria-selected', String(p.request === current));
          b.title = p.title + (p.words ? '\n' + p.words : '');
          b.append(el('i'), el('span', '', p.title));
          if (p.score) { const v = el('b', '', C.worth(p.score)); v.title = p.score.label; b.append(v); }
          b.addEventListener('click', () => { if (p.request !== current) onPick(p.request); });
          tabs.append(b);
        }
        const parts = [tabs], now = JSON.stringify(group?.map(x => [x.request, x.score]) || null);
        if (group) {
          const box = el('div', 'rp-chart' + (shut.get() ? ' is-shut' : '')), inner = el('div');
          if (now !== lines) box.classList.add('is-drawing');   // the lines are drawn in once per change of the numbers, not on every redraw
          inner.append(C.chart(group, current, r => { if (r !== current) onPick(r); }));
          box.append(inner);
          const fold = el('button', 'rp-fold');
          fold.type = 'button';
          const word = () => { const s = box.classList.contains('is-shut'); fold.textContent = s ? '看对照图' : '收起对照图'; fold.setAttribute('aria-expanded', String(!s)); };
          fold.addEventListener('click', () => { shut.set(box.classList.toggle('is-shut')); word(); });
          word();
          parts.push(box, fold);
        }
        lines = now;
        const put = () => host.replaceChildren(...parts);
        if (window.Motion) window.Motion.flow(() => host.querySelectorAll('.sf-line-i'), put, { keyOf: n => n.dataset.request }); else put();   // a mark that comes makes its name wider: the others make room
        if (held) host.querySelector('[data-request="' + CSS.escape(held) + '"]')?.focus({ preventScroll: true });
      },
    };
  }
  window.ResearchPeers = { mount };
})();
