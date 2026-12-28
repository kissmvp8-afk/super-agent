'use strict';
// A local, two-ring navigation menu. No command is run while hovering or dragging;
// only releasing on an action, clicking it, or pressing Enter/Space commits it.
(function (root) {
  const SIZE = 440, CENTER = SIZE / 2, INNER = [76, 139], OUTER = [147, 207];
  const NS = 'http://www.w3.org/2000/svg';
  const norm = a => ((a % 360) + 360) % 360;
  const delta = (a, b) => norm(a - b + 180) - 180;
  const point = (r, angle) => {
    const a = angle * Math.PI / 180;
    return [CENTER + r * Math.sin(a), CENTER - r * Math.cos(a)];
  };
  const polar = (x, y) => ({ r: Math.hypot(x - CENTER, y - CENTER), a: norm(Math.atan2(x - CENTER, CENTER - y) * 180 / Math.PI) });
  const groupAngle = (i, count) => i * 360 / count;
  // Children fan out around their parent; the parent stays fixed as the fan opens.
  function childrenAngles(index, count, length) {
    const step = 32;
    return Array.from({ length }, (_, i) => groupAngle(index, count) + (i - (length - 1) / 2) * step);
  }
  function hit(x, y, count, active, length) {
    const { r, a } = polar(x, y);
    if (r <= INNER[0] - 4) return { kind: 'center' };
    if (r >= INNER[0] && r <= INNER[1]) {
      const i = Math.round(a / (360 / count)) % count;
      if (Math.abs(delta(a, groupAngle(i, count))) <= 180 / count - 1.5) return { kind: 'group', index: i };
    }
    if (active >= 0 && r >= OUTER[0] && r <= OUTER[1]) {
      const i = childrenAngles(active, count, length).findIndex(b => Math.abs(delta(a, b)) <= 14.5);
      if (i >= 0) return { kind: 'action', index: i };
    }
    return { kind: 'none' };
  }
  function arc(radii, angle, half) {
    const [inner, outer] = radii;
    const [a, b, c, d] = [point(outer, angle - half), point(outer, angle + half), point(inner, angle + half), point(inner, angle - half)];
    return 'M ' + a + ' A ' + outer + ' ' + outer + ' 0 0 1 ' + b + ' L ' + c + ' A ' + inner + ' ' + inner + ' 0 0 0 ' + d + ' Z';
  }
  function svg(tag, attrs = {}, text) {
    const n = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) n.setAttribute(key, value);
    if (text != null) n.textContent = text;
    return n;
  }
  const ICONS = {
    search: 'M15.5 15.5L21 21M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z',
    projects: 'M3 7h7l2 2h9v11H3zM3 7V4h6l2 3h10v2',
    floors: 'M3 8l9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5',
    works: 'M4 4h16v16H4zM8 12l3 3 5-6',
    memory: 'M6 3h12a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 7h8M8 11h8M8 15h5',
    models: 'M4 20V11M12 20V4M20 20V8',
    tools: 'M14 6l4-3 3 3-3 4-4-1-8 11-3-3 11-8z',
    settings: 'M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.7 2.7M15.7 15.7l2.7 2.7M5.6 18.4l2.7-2.7M15.7 8.3l2.7-2.7M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z',
  };
  function mount({ dialog, trigger, buildGroups, closeOthers = () => {}, beforeRun = () => {} }) {
    const stage = dialog.querySelector('.radial-stage');
    const status = dialog.querySelector('.radial-status');
    let groups = [], active = -1, selected = -1, drag = null;
    let innerLayer, outerLayer, centerLabel, centerHint;
    function makeButton(name, activate) {
      const node = svg('g', { role: 'button', tabindex: '0', 'aria-label': name });
      node.addEventListener('click', activate);
      node.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); event.stopPropagation();
          activate();
        }
      });
      node.classList.add('radial-wedge');
      return node;
    }
    function wedge(node, radii, angle, half, label, note) {
      const [x, y] = point((radii[0] + radii[1]) / 2, angle);
      node.append(svg('path', { d: arc(radii, angle, half), class: 'radial-sector' }));
      if (note) node.append(svg('path', { d: ICONS[note], transform: 'translate(' + (x - 9) + ' ' + (y - 18) + ') scale(.75)', class: 'radial-symbol' }));
      node.append(svg('text', { x, y: y + (note ? 12 : 0), class: 'radial-label' }, label));
    }
    function highlight(index) {
      if (selected === index) return;
      selected = index;
      [...outerLayer.children].forEach((n, i) => n.classList.toggle('on', i === index));
      status.textContent = index < 0 ? (groups[active]?.label || '选择分类') : groups[active].actions[index].label;
    }
    function choose(index, focus = false) {
      if (index === active) {
        if (focus) outerLayer.firstElementChild?.focus();
        return;
      }
      active = index; selected = -1;
      [...innerLayer.children].forEach((n, i) => {
        n.classList.toggle('on', i === index);
        n.setAttribute('aria-expanded', String(i === index));
      });
      outerLayer.replaceChildren();
      centerLabel.textContent = groups[index]?.label || '去哪里？';
      centerHint.textContent = index < 0 ? '按住向外拖动' : '继续向外选择';
      status.textContent = groups[index]?.label || '选择分类';
      if (index < 0) return;
      const actions = groups[index].actions;
      childrenAngles(index, groups.length, actions.length).forEach((angle, i) => {
        const item = actions[i];
        const node = makeButton(groups[index].label + '：' + item.label, () => run(index, i));
        node.dataset.action = String(i);
        wedge(node, OUTER, angle, 14.5, item.label);
        outerLayer.append(node);
      });
      if (focus) outerLayer.firstElementChild?.focus();
    }
    function draw() {
      stage.replaceChildren();
      const ticks = svg('g', { class: 'radial-ticks', 'aria-hidden': 'true' });
      for (let i = 0; i < 90; i++) {
        const [x1, y1] = point(i % 5 ? 212 : 210, i * 4);
        const [x2, y2] = point(216, i * 4);
        ticks.append(svg('line', { x1, y1, x2, y2 }));
      }
      stage.append(ticks);
      innerLayer = svg('g'); outerLayer = svg('g');
      const center = makeButton('关闭环形菜单', () => { if (!drag) close(); });
      center.dataset.center = 'true';
      center.classList.add('radial-center');
      center.append(svg('circle', { cx: CENTER, cy: CENTER, r: INNER[0] - 4 }));
      centerLabel = svg('text', { x: CENTER, y: CENTER - 8, class: 'radial-center-title' }, '去哪里？');
      centerHint = svg('text', { x: CENTER, y: CENTER + 17, class: 'radial-center-hint' }, '按住向外拖动');
      center.append(centerLabel, centerHint);
      groups.forEach((group, index) => {
        const node = makeButton(group.label, () => choose(index, true));
        node.dataset.group = String(index);
        node.setAttribute('aria-expanded', 'false');
        wedge(node, INNER, groupAngle(index, groups.length), 180 / groups.length - 1.5, group.label, group.symbol);
        innerLayer.append(node);
      });
      stage.append(innerLayer, outerLayer, center);
    }
    function locate(event) {
      const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(stage.getScreenCTM().inverse());
      return hit(p.x, p.y, groups.length, active, groups[active]?.actions.length || 0);
    }
    function update(event) {
      const dest = locate(event);
      if (dest.kind === 'group') choose(dest.index);
      else if (dest.kind === 'center' && drag !== null) choose(-1);
      highlight(dest.kind === 'action' ? dest.index : -1);
      return dest;
    }
    function releasePointer() {
      const id = drag; drag = null;
      if (id !== null && stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
    function run(group, index) {
      const item = groups[group]?.actions[index];
      if (!item || !dialog.open) return;
      close();
      beforeRun();
      item.run();
    }
    function open() {
      if (dialog.open) return;
      closeOthers();
      groups = buildGroups().filter(g => g.actions.length);
      if (!groups.length) return;
      active = -1; selected = -1;
      status.textContent = '选择分类';
      draw();
      dialog.showModal();
      trigger.setAttribute('aria-expanded', 'true');
      stage.querySelector('[data-center]').focus({ preventScroll: true });
    }
    function close() {
      releasePointer();
      if (dialog.open) dialog.close();
      trigger.setAttribute('aria-expanded', 'false');
    }
    trigger.addEventListener('click', open);
    dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
    dialog.querySelector('.radial-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    });
    window.addEventListener('blur', close);
    stage.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || locate(event).kind !== 'center') return;
      event.preventDefault();
      drag = event.pointerId;
      stage.setPointerCapture(drag);
    });
    stage.addEventListener('pointermove', event => {
      if (drag === event.pointerId || (drag === null && event.pointerType === 'mouse' && event.buttons === 0)) update(event);
    });
    stage.addEventListener('pointerup', event => {
      if (drag !== event.pointerId) return;
      const dest = update(event);
      releasePointer();
      if (dest.kind === 'action') run(active, dest.index);
      else if (dest.kind !== 'group') close();
    });
    stage.addEventListener('pointercancel', event => { if (drag === event.pointerId) close(); });
    stage.addEventListener('lostpointercapture', event => { if (drag === event.pointerId) close(); });
    return { open, close, isOpen: () => dialog.open };
  }
  const api = { mount, hit, point, childrenAngles, SIZE, CENTER, INNER, OUTER };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RadialMenu = api;
})(typeof window === 'object' ? window : globalThis);
