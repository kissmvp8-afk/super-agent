'use strict';
// Orthographic model. The preview, orbit view and hit test use the same world-space geometry.
// Faces are flat and deliberately untextured, like the rooms in the pixel office.
window.CityModel = (() => {
  const walls = [['#bd8064', '#97654f', '#eac0a0'], ['#9babab', '#748789', '#cfdbcd'],
    ['#baa380', '#988269', '#e1d4ae'], ['#aaa0b3', '#867c94', '#dbccd5']];
  const stone = ['#b3a99b', '#958b80', '#ddd3c1'], green = ['#879d78', '#6b8261', '#b2c19a'];
  const timber = ['#be9b70', '#9e805b', '#dec39a'], light = ['#f6d38c', '#eac077', '#fff1b6'];
  const glass = ['#686d69', '#626660', '#979b8f'], brass = ['#b07349', '#99603f', '#e7ac65'];
  const skin = ['#d49b77', '#b78061', '#efd0aa'], shirt = ['#566b80', '#475a6b', '#8093a0'];
  const roof = ['#907866', '#776656', '#b4a18a'], darkWall = ['#9c9790', '#89837c', '#bbb4a7'];
  function lot(project, index, cols) {
    const x = (index % cols) * 2.85, z = Math.floor(index / cols) * 2.65;
    const blocks = [], floors = project.brief.floors;
    let floor = null;
    function box(dx, y, dz, w, h, d, color, sideX = 0, sideZ = 0) {
      blocks.push({ x: x + dx, y, z: z + dz, w, h, d, color, floor, sideX, sideZ });
    }
    box(0, 0, 0, 2.58, .10, 2.38, stone);
    // Each plot has its own low tree, front path, and raised threshold.
    box(.98, .10, .72, .11, .30, .11, timber);
    box(.98, .32, .72, .36, .25, .36, green);
    box(.98, .55, .72, .24, .12, .24, green);
    box(0, .10, .96, .44, .045, .46, stone);
    box(-.99, .10, -.40, .22, .14, .62, green);
    box(-.99, .24, -.40, .17, .08, .56, green);
    box(0, .10, 0, 1.76, .12, 1.56, roof);
    let hash = 0;
    for (const c of project.name) hash = (hash * 31 + c.codePointAt(0)) >>> 0;
    const wall = project.brief.dim ? darkWall : walls[hash % walls.length];
    let y = .22;
    for (const f of floors) {
      floor = f.id;
      const shell = f.state === 'shell', live = f.rooms.some(r => r.running);
      box(0, y, 0, 1.72, .085, 1.52, shell ? stone : roof);
      if (shell) {
        for (const dx of [-.73, .73]) for (const dz of [-.63, .63]) box(dx, y + .085, dz, .085, .48, .085, timber);
        for (const dz of [-.63, .63]) box(0, y + .32, dz, 1.52, .055, .065, timber);
        for (const dx of [-.73, .73]) box(dx, y + .32, 0, .065, .055, 1.30, timber);
      } else {
        box(0, y + .085, 0, 1.62, .48, 1.42, wall);
        for (const side of [-1, 1]) {
          for (const dx of [-.49, 0, .49]) {
            const door = f.level === 1 && dx === 0 && side > 0;
            box(dx, y + (door ? .09 : .20), side * .728, .28, door ? .35 : .25, .04, live ? light : glass, 0, side);
            box(dx, y + .17, side * .75, .31, .035, .08, stone, 0, side);
          }
          for (const dz of [-.35, .35]) box(side * .82, y + .20, dz, .035, .25, .30, live ? light : glass, side);
          if (f.level === 1 && side > 0) box(0, y + .45, .78, .48, .055, .22, timber, 0, 1);
          if (live) {
            box(-.49, y + .19, side * .76, .14, .13, .045, shirt, 0, side);
            box(-.49, y + .32, side * .76, .10, .10, .045, skin, 0, side);
            box(-.50, y + .40, side * .76, .12, .04, .047, roof, 0, side);
          }
        }
      }
      y += .565;
    }
    floor = null;
    if (floors.at(-1)?.state !== 'shell') {
      box(0, y, 0, 1.77, .10, 1.57, roof);
      box(-.37, y + .10, -.23, .54, .19, .45, stone);
      box(-.37, y + .29, -.23, .62, .07, .53, roof);
      for (const dz of [-.73, .73]) box(0, y + .10, dz, 1.70, .065, .055, stone);
      for (const dx of [-.82, .82]) box(dx, y + .10, 0, .055, .065, 1.42, stone);
      box(.37, y + .1, -.23, .27, .10, .28, glass);
      if (project.brief.complete) box(.40, y + .10, .20, .23, .16, .23, project.brief.dim ? glass : light);
    } else {
      for (const dz of [-.63, .63]) box(0, y, dz, 1.55, .065, .10, timber);
    }
    if (project.brief.waiting) box(.49, y + .08, -.10, .055, .49, .055, brass);
    return { project, x, z, blocks, height: y + (project.brief.waiting ? .95 : .40) };
  }

  function view(canvas, pick) {
    const ctx = canvas.getContext('2d');
    let lots = [], angle = .57, frame = 0, hits = [], drag = null, width = 0, height = 0;
    let velocity = 0, hovered = null;
    let celebrations = new Map();
    const theme = matchMedia('(prefers-color-scheme: dark)');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const repaint = () => { if (!frame && canvas.getClientRects().length) frame = requestAnimationFrame(draw); };
    function hitAt(clientX, clientY) {
      if (!width || !height || !hits.length) return null;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return null;
      const x = (clientX - bounds.left) * width / bounds.width;
      const y = (clientY - bounds.top) * height / bounds.height;
      for (let i = hits.length - 1; i >= 0; i--) {
        const pts = hits[i].points;
        let inside = false;
        for (let j = 0, k = pts.length - 1; j < pts.length; k = j++) {
          const [a, b] = pts[j], [c, d] = pts[k];
          if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
        }
        if (inside) return hits[i].target;
      }
      return null;
    }
    function draw(now) {
      frame = 0;
      width = canvas.clientWidth; height = canvas.clientHeight;
      if (!ctx || !width || !height) return;
      if (!drag && Math.abs(velocity) >= 0.0007 && !reduced.matches) {
        angle += velocity;
        velocity *= 0.86;
        if (Math.abs(velocity) < 0.0007) velocity = 0;
        else repaint();
      } else if (reduced.matches) {
        velocity = 0;
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
      hits = [];
      if (!lots.length) return;
      const dark = theme.matches;
      const c = Math.cos(angle), s = Math.sin(angle);
      const depth = (x, z) => x * s + z * c;
      const project = (x, y, z) => [x * c - z * s, depth(x, z) * .46 - y * .89];
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const l of lots) for (const dx of [-1.50, 1.50]) for (const dz of [-1.37, 1.49]) {
        for (const y of [-.2, l.height]) {
          const [u, v] = project(l.x + dx, y, l.z + dz);
          left = Math.min(left, u); right = Math.max(right, u); top = Math.min(top, v); bottom = Math.max(bottom, v);
        }
      }
      const scale = Math.min((width - 16) / (right - left), (height - 14) / (bottom - top), pick ? 95 : 42);
      const ox = (width - (left + right) * scale) / 2, oy = (height - (top + bottom) * scale) / 2;
      const point = (x, y, z) => { const [u, v] = project(x, y, z); return [ox + u * scale, oy + v * scale]; };
      function poly(points, color, target) {
        ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(...points[0]);
        for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
        ctx.closePath(); ctx.fill();
        if (pick && target) hits.push({ points, target });
      }
      // One continuous street under the plots. Adapts softly to day (warm stone) & night (serene slate).
      const xmax = Math.max(...lots.map(l => l.x)) + 1.44, zmax = Math.max(...lots.map(l => l.z)) + 1.38;
      const ground = (x0, z0, x1, z1, y, color) => poly([point(x0, y, z0), point(x1, y, z0), point(x1, y, z1), point(x0, y, z1)], color);
      const xside = s > 0 ? xmax : -1.44, zside = c > 0 ? zmax : -1.38;
      poly([point(xside, -.17, -1.38), point(xside, -.17, zmax), point(xside, 0, zmax), point(xside, 0, -1.38)], dark ? '#2f2c28' : '#9c9387');
      poly([point(-1.44, -.17, zside), point(xmax, -.17, zside), point(xmax, 0, zside), point(-1.44, 0, zside)], dark ? '#3b3732' : '#b0a798');
      ground(-1.44, -1.38, xmax, zmax, 0, dark ? '#45403a' : '#b8b2a7');
      for (const l of lots) for (const offset of [-.15, 0, .15]) {
        ground(l.x + 1.32, l.z + .65 + offset, l.x + 1.52, l.z + .70 + offset, .005, dark ? '#7d7569' : '#ede6d5');
      }
      const sorted = [...lots].sort((a, b) => depth(a.x - b.x, a.z - b.z));
      let hoverTip = null;
      for (const l of sorted) {
        const blocks = l.blocks.slice().sort((a, b) => a.y - b.y || depth(a.x - b.x, a.z - b.z));
        const isHoverProj = hovered && hovered.project && hovered.project.id === l.project.id;
        for (const b of blocks) {
          if (b.sideX * s < 0 || b.sideZ * c < 0) continue;
          const x0 = b.x - b.w / 2, x1 = b.x + b.w / 2, z0 = b.z - b.d / 2, z1 = b.z + b.d / 2;
          const x = s >= 0 ? x1 : x0, z = c >= 0 ? z1 : z0, y = b.y, h = y + b.h;
          const target = { project: l.project, floor: b.floor };
          poly([point(x0, y, z), point(x1, y, z), point(x1, h, z), point(x0, h, z)], b.color[0], target);
          poly([point(x, y, z0), point(x, y, z1), point(x, h, z1), point(x, h, z0)], b.color[1], target);
          poly([point(x0, h, z0), point(x1, h, z0), point(x1, h, z1), point(x0, h, z1)], b.color[2], target);
          if (isHoverProj && hovered.floor && b.floor === hovered.floor && b.w > 1.4) {
            const wash = dark ? 'rgba(255, 224, 170, .16)' : 'rgba(255, 250, 240, .24)';
            poly([point(x0, y, z), point(x1, y, z), point(x1, h, z), point(x0, h, z)], wash);
            poly([point(x, y, z0), point(x, y, z1), point(x, h, z1), point(x, h, z0)], wash);
          }
          if (dark && b.color === light && b.w < .4) {
            const [wx, wy] = point(b.x, b.y + b.h / 2, b.z);
            ctx.fillStyle = 'rgba(255, 214, 126, .20)';
            ctx.beginPath(); ctx.arc(wx, wy, Math.max(2.5, scale * .15), 0, Math.PI * 2); ctx.fill();
          }
        }
        if (l.project.brief.complete && !l.project.brief.dim) {
          const [lx, ly] = point(l.x + .40, l.blocks.at(-1).y + .24, l.z + .20);
          ctx.fillStyle = dark ? 'rgba(255,214,120,.38)' : 'rgba(255,210,114,.30)';
          ctx.beginPath(); ctx.arc(lx, ly, Math.max(3, scale * .18), 0, Math.PI * 2); ctx.fill();
        }
        const [u, v] = point(.49 + l.x, l.height, l.z - .10);
        if (l.project.brief.waiting) {
          const size = Math.min(19, Math.max(12, scale * .35));
          ctx.fillStyle = '#a55339';
          ctx.beginPath(); ctx.roundRect(u - size / 2, v - size / 2, size, size, 4); ctx.fill();
          ctx.fillStyle = '#fff5df'; ctx.font = 'bold ' + size * .82 + 'px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('!', u, v + size * .29);
          if (pick) hits.push({ points: [[u - size / 2, v - size / 2], [u + size / 2, v - size / 2], [u + size / 2, v + size / 2], [u - size / 2, v + size / 2]], target: { project: l.project, floor: null } });
        }
        if (pick && isHoverProj && !drag) {
          const fl = hovered.floor ? l.project.brief.floors.find(f => f.id === hovered.floor) : null;
          const [hx, hy] = point(l.x, l.height + .12, l.z);
          hoverTip = { x: hx, y: Math.max(16, hy - 8), text: fl ? (fl.level + 'F · ' + fl.name) : l.project.name };
        }
        const until = celebrations.get(l.project.id);
        if (until > now && !reduced.matches) {
          const t = (until - now) / 600;
          ctx.fillStyle = '#e1b769'; ctx.globalAlpha = t;
          for (const dx of [-10, 0, 10]) ctx.fillRect(u + dx, v - 16 * (1 - t) - (dx ? 2 : 6), 3, 3);
          ctx.globalAlpha = 1; repaint();
        }
      }
      if (pick) {
        ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center';
        const labels = [];
        for (const l of sorted.reverse()) {
          const name = Array.from(l.project.name).slice(0, 9).join('');
          const [px, py] = point(l.x, 0, l.z + 1.21);
          const w = ctx.measureText(name).width + 14;
          const x = Math.max(w / 2 + 1, Math.min(width - w / 2 - 1, px));
          let y = Math.min(height - 10, py + 7);
          if (labels.some(r => Math.abs(r.x - x) < (r.w + w) / 2 && Math.abs(r.y - y) < 18)) y -= 19;
          labels.push({ x, y, w });
          const isHot = hovered && hovered.project && hovered.project.id === l.project.id;
          ctx.fillStyle = isHot ? (dark ? '#48413a' : '#fffdf9') : (dark ? '#35312d' : '#f7f4ec');
          ctx.beginPath(); ctx.roundRect(x - w / 2, y - 8, w, 18, 9); ctx.fill();
          if (isHot) {
            ctx.strokeStyle = dark ? 'rgba(217,130,95,.55)' : 'rgba(181,88,58,.45)';
            ctx.lineWidth = 1; ctx.stroke();
          }
          ctx.fillStyle = dark ? '#ede7dc' : '#4a453e'; ctx.fillText(name, x, y + 4.5);
          hits.push({ points: [[x - w / 2, y - 8], [x + w / 2, y - 8], [x + w / 2, y + 10], [x - w / 2, y + 10]], target: { project: l.project, floor: null } });
        }
        if (hoverTip) {
          ctx.font = '500 11.5px system-ui, sans-serif';
          const tw = ctx.measureText(hoverTip.text).width + 16;
          const tx = Math.max(tw / 2 + 4, Math.min(width - tw / 2 - 4, hoverTip.x));
          const ty = hoverTip.y;
          ctx.fillStyle = dark ? 'rgba(38,36,32,.94)' : 'rgba(43,41,38,.90)';
          ctx.beginPath(); ctx.roundRect(tx - tw / 2, ty - 10, tw, 20, 10); ctx.fill();
          ctx.fillStyle = '#fffaf5';
          ctx.fillText(hoverTip.text, tx, ty + 4);
        }
      }
    }
    if (pick) {
      canvas.addEventListener('pointerdown', e => {
        if (!e.isPrimary || e.button !== 0) return;
        velocity = 0;
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, base: angle, moved: false };
        canvas.setPointerCapture(e.pointerId);
      });
      canvas.addEventListener('pointermove', e => {
        if (drag && drag.id === e.pointerId) {
          const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
          const stepX = e.clientX - drag.lastX;
          drag.lastX = e.clientX;
          if (!drag.moved && Math.hypot(dx, dy) <= 6) return;
          drag.moved = true;
          hovered = null;
          if (!reduced.matches) {
            angle = drag.base + dx * .010;
            velocity = Math.max(-0.08, Math.min(0.08, stepX * .009));
            repaint();
          }
          return;
        }
        if (e.pointerType === 'touch') return;
        const next = hitAt(e.clientX, e.clientY);
        const prevKey = hovered ? hovered.project.id + '|' + (hovered.floor || '') : '';
        const nextKey = next ? next.project.id + '|' + (next.floor || '') : '';
        if (prevKey !== nextKey) {
          hovered = next;
          canvas.style.cursor = next ? 'pointer' : 'grab';
          repaint();
        }
      });
      canvas.addEventListener('pointerleave', () => {
        if (hovered) { hovered = null; canvas.style.cursor = 'grab'; repaint(); }
      });
      canvas.addEventListener('pointercancel', () => { drag = null; velocity = 0; });
      canvas.addEventListener('pointerup', e => {
        if (!drag || drag.id !== e.pointerId) return;
        const tap = !drag.moved; drag = null;
        if (!tap) {
          if (Math.abs(velocity) >= 0.002 && !reduced.matches) repaint();
          else velocity = 0;
          return;
        }
        velocity = 0;
        const target = hitAt(e.clientX, e.clientY);
        if (target) pick(target);
      });
    }
    new ResizeObserver(repaint).observe(canvas);
    reduced.addEventListener('change', repaint);
    theme.addEventListener('change', repaint);
    return { update(projects, lights) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(projects.length * 1.4)));
      lots = projects.map((p, i) => lot(p, i, cols)); celebrations = lights; hovered = null; repaint();
    }, repaint };
  }
  return { view };
})();
