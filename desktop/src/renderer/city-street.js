'use strict';
// Project street furniture through the city's camera. Only the two small buttons move during a walk.
window.CityStreet = (() => {
  function mount(layer, open, settled) {
    const positions = new WeakMap(), sizes = new WeakMap();
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    const flags = new Map(),
      visited = new Set();
    let camera,
      lotKey = '',
      counts = new Map(),
      visible = false,
      enabled = true,
      running = false,
      timer,
      frame;
    // (2026-12-02) the guard and the cleaner only walk the street (a picture, not buttons); what they found is on the notice
    // board and in what the 小区总管 tells you. The board stays a button: it is where things wait for you.
    function sprite(kind, label, action) {
      const b = document.createElement(action ? 'button' : 'span');
      if (action) b.type = 'button';
      else { b.setAttribute('role', 'img'); b.style.pointerEvents = 'none'; }
      b.className = 'city-sprite city-' + kind;
      b.setAttribute('aria-label', label);
      b.title = label;
      b.append(window.Mascots.street(kind));
      if (action) b.addEventListener('click', action);
      layer.append(b);
      return b;
    }
    const board = sprite('board', '小区公告栏', () => open('board'));
    const actors = ['guard', 'cleaner'].map((kind, i) => ({
      el: sprite(kind, i ? '清洁工' : '保安', null),
      interval: (3 + i) * 60000,
      index: 0,
      pos: null,
      route: null,
    }));
    function place(b, x, z, lift = 0) {
      const [px, py] = camera.point(x, lift, z);
      positions.set(b,[px,py]);
      b.style.left = px + 'px';
      b.style.top = py + 'px';
    }
    function coversLabel(x,y,width) {
      return [board,...actors.map(a=>a.el),...flags.values()].some(b=>{
        const pos=positions.get(b); if (!pos) return false;
        if (!sizes.has(b)) sizes.set(b,[b.offsetWidth,b.offsetHeight]);
        const [w,h]=sizes.get(b);
        return Math.abs(x-pos[0]) < width/2+w*.42 && y+10 > pos[1]-h*.8 && y-8 < pos[1]+h*.1;
      });
    }
    function home(i) {
      return i ? [1.1, camera.zmax - 0.16] : [-0.18, camera.zmax - 0.37];
    }
    function layout() {
      if (!camera) return;
      place(board, -1.27, camera.zmax - 0.05);
      actors.forEach((a, i) => place(a.el, ...(a.pos || home(i))));
      for (const lot of camera.lots) {
        const el = flags.get(lot.project.cityId);
        if (el) place(el, lot.x - 0.92, lot.z + 1.14, 0.09);
      }
    }
    function reconcileFlags() {
      const lots = new Map((camera?.lots || []).map((l) => [l.project.cityId, l]));
      for (const [id, b] of flags)
        if (!lots.has(id) || !counts.has(id)) {
          b.remove();
          flags.delete(id);
          visited.delete(id);
        }
      for (const [id, lot] of lots) {
        const n = counts.get(id);
        if (!n) continue;
        let b = flags.get(id);
        if (!b) {
          b = sprite('flag', '', () => open('board', id));
          b.dataset.project = id;
          const number = document.createElement('span');
          b.append(number);
          flags.set(id, b);
        }
        const label = lot.project.name + '，' + n + ' 件待办，打开公告栏';
        b.lastChild.textContent = String(n);
        b.title = label;
        b.setAttribute('aria-label', label);
      }
    }
    function startWalk(a, i, now) {
      const lots = camera.lots;
      const flagged = !i && lots.find((l) => flags.has(l.project.cityId) && !visited.has(l.project.cityId));
      const lot = flagged || lots[a.index % Math.max(1, lots.length)];
      const from = a.pos || home(i);
      const to = lot
        ? [lot.x + (i ? 0.66 : -0.45), lot.z + 1.3]
        : a.index % 2
          ? home(i)
          : [i ? -0.52 : 0.73, camera.zmax - 0.25];
      const lane = lot ? lot.x + 1.43 : to[0];
      a.route = { start: now, stops: [from, [lane, from[1]], [lane, to[1]], to], id: lot?.project.cityId };
      a.el.dataset.walking = 'true';
      a.index++;
      a.due = now + a.interval;
    }
    function schedule() {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (!running || !camera) return;
      // The change event for reduced motion or a hidden page can arrive after a timer is already due: stop here, never take a step.
      if (motion.matches || document.hidden) return activity();
      const now = performance.now();
      for (const [i, a] of actors.entries()) {
        if (!a.route && now >= a.due) startWalk(a, i, now);
        if (!a.route) continue;
        const t = Math.min(1, (now - a.route.start) / 3400),
          seg = Math.min(2, Math.floor(t * 3));
        const x = t * 3 - seg,
          from = a.route.stops[seg],
          to = a.route.stops[seg + 1];
        a.pos = [from[0] + (to[0] - from[0]) * x, from[1] + (to[1] - from[1]) * x];
        place(a.el, ...a.pos, t < 1 ? 0.035 * Math.abs(Math.sin(t * 12 * Math.PI)) : 0);
        if (t === 1) {
          if (!i && flags.has(a.route.id) && !visited.has(a.route.id)) {
            const pole = flags.get(a.route.id).firstChild;
            pole.animate(
              [
                { translate: '0 -3px', rotate: '-7deg' },
                { translate: '0 0', rotate: '0deg' },
              ],
              { duration: 260, easing: 'ease-out' },
            );
            visited.add(a.route.id);
          }
          a.route = null;
          delete a.el.dataset.walking;
          settled?.();
        }
      }
      if (actors.some((a) => a.route)) frame = requestAnimationFrame(schedule);
      else timer = setTimeout(schedule, Math.max(1, Math.min(...actors.map((a) => a.due)) - now));
    }
    function activity() {
      const active = enabled && visible && !motion.matches && !document.hidden;
      if (active === running) return;
      running = active;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (!active) layer.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
      for (const a of actors) {
        a.pos = motion.matches ? null : a.route?.stops.at(-1) || a.pos;
        a.route = null;
        a.due = performance.now() + a.interval;
        delete a.el.dataset.walking;
      }
      layout();
      if (active) schedule();
    }
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      activity();
    }).observe(layer);
    document.addEventListener('visibilitychange', activity);
    motion.addEventListener('change', () => {
      if (motion.matches) {
        actors.forEach((a) => {
          a.pos = null;
        });
        layout();
      }
      activity();
    });
    return {
      camera(value) {
        const previous = camera;
        camera = value;
        if (!previous || previous.lots !== value.lots) {
          const nextKey = value.lots.map((l) => l.project.cityId).join('|');
          if (previous && nextKey === lotKey) {
            layout();
            return coversLabel;
          }
          lotKey = nextKey;
          for (const a of actors) {
            a.pos = null;
            a.route = null;
            delete a.el.dataset.walking;
          }
          reconcileFlags();
        }
        layout();
        if (!previous) schedule();
        return coversLabel;
      },
      activity(on) {
        enabled = on;
        activity();
      },
      update(items, fresh) {
        counts = new Map();
        for (const it of items) if (it.project) counts.set(it.project, (counts.get(it.project) || 0) + 1);
        reconcileFlags();
        layout();
        if (fresh && enabled && visible && !document.hidden && !motion.matches) {
          board.getAnimations().forEach((a) => a.cancel());
          board.animate(
            [
              { filter: 'brightness(1)' },
              { filter: 'brightness(1.35)', offset: 0.4 },
              { filter: 'brightness(1)' },
            ],
            { duration: 650 },
          );
        }
      },
    };
  }
  return { mount };
})();
