'use strict';
// (2026-12-11) 装饰：让界面不再是一片白。每个项目有一块自己的「门牌」，图案由名字算出来，所以同一个项目
// 永远是同一块：窗格、条纹、拱门、水纹、圆点、屋顶六种图案，配四种颜色之一（--pool-1..4，深色模式跟着变）。
// 只画形状，不放字；状态点仍是原来那颗，叠在门牌右下角。纯 SVG，不依赖外部文件，符合 CSP。手机端用同一份（tileHTML）。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const MOTIFS = ['windows', 'stripes', 'arches', 'waves', 'dots', 'roofs'];

  // FNV-1a：同一个名字永远得到同一个数
  function hash(text) {
    let h = 2166136261;
    for (const ch of String(text || '')) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  const motif = name => MOTIFS[hash(name) % MOTIFS.length];
  const pool = name => 1 + ((hash(name) >>> 5) % 4);

  // 每种图案画在 24×24 的格子里：[标签, 属性]；第三项为 true 的是描边，其余是填充
  function shapes(kind, h) {
    const out = [];
    const flip = (h >>> 9) & 1;
    if (kind === 'windows') {
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
        const lit = ((h >>> (r * 3 + c)) & 3) !== 0;
        out.push(['rect', { x: 4 + c * 6, y: 4 + r * 6, width: 4, height: 4, rx: 1, opacity: lit ? 1 : 0.35 }]);
      }
    } else if (kind === 'stripes') {
      for (let i = -24; i < 24; i += 6) out.push(['path', { d: flip ? `M${i} 24L${i + 24} 0` : `M${i} 0L${i + 24} 24`, 'stroke-width': 2.4 }, true]);
    } else if (kind === 'arches') {
      for (let c = 0; c < 3; c++) out.push(['path', { d: `M${3 + c * 6.5} 21V12a2.75 2.75 0 0 1 5.5 0v9`, 'stroke-width': 1.8 }, true]);
      out.push(['path', { d: 'M2 21.5h20', 'stroke-width': 1.6 }, true]);
    } else if (kind === 'waves') {
      for (let y = 6; y < 24; y += 5.5) out.push(['path', { d: `M0 ${y}q3 -3 6 0t6 0t6 0t6 0`, 'stroke-width': 1.7 }, true]);
    } else if (kind === 'dots') {
      for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
        out.push(['circle', { cx: 4 + c * 5.3 + (r % 2) * (flip ? 2.6 : 0), cy: 4 + r * 5.3, r: 1.35 }]);
      }
    } else {
      // roofs：一排高低不同的房子
      const tall = [(h >>> 3) % 3, (h >>> 5) % 3, (h >>> 7) % 3];
      tall.forEach((t, c) => {
        const x = 2 + c * 7, top = 9 - t * 2.5;
        out.push(['path', { d: `M${x} 22V${top + 3}l3.5 -3.5l3.5 3.5V22z` }]);
      });
    }
    return out;
  }

  // 一块门牌：<svg class="deco-tile pool-N" data-motif="…">；颜色走 currentColor，由 CSS 的 pool 类决定
  function tile(name) {
    const h = hash(name);
    const kind = motif(name);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'deco-tile pool-' + pool(name));
    svg.setAttribute('aria-hidden', 'true');
    svg.dataset.motif = kind;
    for (const [tag, attrs, stroked] of shapes(kind, h)) {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      if (stroked) { node.setAttribute('fill', 'none'); node.setAttribute('stroke', 'currentColor'); node.setAttribute('stroke-linecap', 'round'); }
      else node.setAttribute('fill', 'currentColor');
      svg.append(node);
    }
    return svg;
  }

  // 同一块门牌的 HTML 字符串，给用字符串拼页面的手机端用（mobile/app.js）
  function tileHTML(name) {
    const kind = motif(name);
    const parts = shapes(kind, hash(name)).map(([tag, attrs, stroked]) => '<' + tag
      + Object.entries(attrs).map(([k, v]) => ' ' + k + '="' + v + '"').join('')
      + (stroked ? ' fill="none" stroke="currentColor" stroke-linecap="round"' : ' fill="currentColor"') + '/>').join('');
    return '<svg class="deco-tile pool-' + pool(name) + '" viewBox="0 0 24 24" aria-hidden="true" data-motif="' + kind + '">' + parts + '</svg>';
  }

  const api = { hash, motif, pool, shapes, tile, tileHTML, MOTIFS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Decor = api;
})();
