'use strict';
// Small pieces about a floor's steps that several pages use. The step list itself is drawn on the 白板 (workflow-pane.js, artifacts-pane.js); the
// checklist that stood in the 现场 panel went with it (2026-12-23 用户选「只留白板」).
//
//   FloorSteps.swarmBadge(view)                        「蜂群 2/3路」
//   FloorSteps.swarmCard(view, { name, request, onSet })   one swarm that still runs: 「− N路 +」「单路」 (onSet(request, n)), why it runs
//                                                      fewer lanes than asked, what it has cost; at the top of the 步骤树. How many
//                                                      lanes run is on the swarm's own frame there (step-flow.js), so not said twice
//   FloorSteps.jump(request, box)                      brings a request in the conversation into view; false when it is not drawn there
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FloorSteps = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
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

  function swarmBadge(sv) {
    if (!sv) return '';
    if (sv.status === 'active') return '蜂群 ' + sv.active + '/' + sv.limit + '路';
    if (sv.status === 'done') return '蜂群完成';
    if (sv.status === 'unsupported') return '蜂群 ×' + sv.asked + '（顺序）';
    return '蜂群 ×' + sv.limit;
  }
  // request: the swarm's request, for 「− N路 +」 and 「单路」 (onSet → swarm:set, main.js setRequestSwarm).
  function swarmCard(sv, { name = '', request = null, onSet = null } = {}) {
    if (!sv || typeof sv !== 'object') return null;
    const status = ['active', 'armed', 'done', 'idle', 'unsupported'].includes(sv.status) ? sv.status : 'armed';
    if (status === 'done') return null;
    const box = document.createElement('div');
    box.className = 'fsteps-swarm s-' + status;
    const top = document.createElement('div');
    top.className = 'fs-swarm-head';
    const left = document.createElement('span');
    left.className = 'fs-swarm-scope';
    const dot = document.createElement('span');
    dot.className = 'fs-swarm-dot';
    dot.setAttribute('aria-hidden', 'true');
    left.append(dot, document.createTextNode(name || '蜂群'));
    const right = document.createElement('span');
    right.className = 'fs-swarm-right';
    if (request && onSet && status !== 'unsupported') {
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
          onSet(request, n);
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

    if (sv.capReason) {
      const cap = document.createElement('span');
      cap.className = 'fs-swarm-cap';
      cap.textContent = sv.capReason;
      left.append(cap);
    }

    const parts = [top];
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
    box.replaceChildren(...parts);
    return box;
  }

  return { swarmBadge, swarmCard, jump };
});
