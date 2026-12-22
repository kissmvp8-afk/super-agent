'use strict';
// 礼花（2026-12-22 用户：「可以加一点礼花动效」）：分享交上去、被愚公收录时，从灵动岛两角放一把纸屑和金箔，约两秒。
// 画在一张不挡点击的画布上，放完就撤；系统要求「减少动态效果」时不放。
(function () {
  const LIFE = 2100, COUNT = 110;
  let live = null;

  function burst(from) {
    if (!from || live || window.Motion?.calm()) return false;
    const r = from.getBoundingClientRect(), css = getComputedStyle(from);
    const ink = name => css.getPropertyValue(name).trim();
    const colors = [ink('--gold'), ink('--isle-gold'), ink('--accent'), ink('--isle-wait'), ink('--isle-ok'), ink('--isle-fg')].filter(Boolean);
    const canvas = document.createElement('canvas'), g = canvas.getContext('2d');
    if (!g || !colors.length) return false;
    const W = window.innerWidth, H = window.innerHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.className = 'party';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.setAttribute('popover', 'manual');   // the top layer: seen over an open window of the page too
    document.body.append(canvas);
    canvas.showPopover?.();
    g.scale(dpr, dpr);
    const rnd = (a, b) => a + Math.random() * (b - a);
    const bits = Array.from({ length: COUNT }, (_, i) => {
      const side = i % 2 ? 1 : -1, angle = rnd(.12, 1.35), speed = rnd(260, 820);   // out to its own side and a little up, then it falls
      return { x: side > 0 ? r.right - 14 : r.left + 14, y: r.bottom - 8, vx: side * Math.cos(angle) * speed, vy: -Math.sin(angle) * speed * .55 + rnd(0, 160),
        kind: i % 5 ? 'paper' : 'foil', w: rnd(4, 8), h: rnd(7, 13), spin: rnd(-9, 9), turn: rnd(0, 6), flip: rnd(5, 12), sway: rnd(0, 6), wait: rnd(0, 140), color: colors[i % colors.length] };
    });
    const start = performance.now();
    let last = start;
    live = canvas;
    const end = () => { canvas.remove(); live = null; };
    function draw(t) {
      const dt = Math.min(.034, (t - last) / 1000), age = t - start;
      last = t;
      if (age > LIFE || !canvas.isConnected) return end();
      g.clearRect(0, 0, W, H);
      for (const b of bits) {
        if (age < b.wait) continue;
        const drag = Math.exp(-2.6 * dt);
        b.vx *= drag; b.vy = b.vy * drag + 620 * dt;
        b.x += (b.vx + Math.sin(age / 180 + b.sway) * 26) * dt; b.y += b.vy * dt;
        b.turn += b.spin * dt;
        g.globalAlpha = Math.min(1, (LIFE - age) / 600);
        g.fillStyle = b.color;
        g.save();
        g.translate(b.x, b.y); g.rotate(b.turn); g.scale(1, Math.cos(age / 1000 * b.flip + b.sway));   // paper turning over as it falls
        if (b.kind === 'foil') { g.rotate(Math.PI / 4); g.fillRect(-b.w / 2, -b.w / 2, b.w, b.w); }
        else g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        g.restore();
      }
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
    return true;
  }
  window.Party = { burst };
})();
