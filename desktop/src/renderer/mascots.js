'use strict';
// The AIs' little pixel figures (our own drawings, in a simple pixel style): one species of blocky critter seen from the
// side, in each AI's colour; ChatGPT's wears a pale bobble on its antenna, Gemini's a yellow star. Each is a 24×18 pixel
// picture. While one works it plays a 12-second routine frame by frame, like a little pixel cartoon:
//   Claude types on a keyboard, thinks (a bubble of dots), sips tea, stretches and hops, types again;
//   ChatGPT's looks things over through a magnifier, ticks a clipboard, cheers;
//   Gemini's reads a book, waves a wand, hops among twinkles.
// The routine follows the wall clock, so redrawing the page every few seconds never restarts it. With "reduce motion" the
// first frame stays still. Everything here is constant markup; nothing from outside goes into it.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const W = 24, H = 18, LOOP = 12000;
  const CLASS = { B: 'px-b', D: 'px-d', E: 'px-e', K: 'px-k', k: 'px-kl', W: 'px-w', S: 'px-s', Y: 'px-y', G: 'px-g', R: 'px-r', L: 'px-l', w: 'px-white' };

  // layers: [x, y, rows]; later layers paint over earlier ones; '.' is empty
  function draw(layers) {
    const cells = new Map();
    for (const [x0, y0, rows] of layers) {
      rows.forEach((row, y) => [...row].forEach((c, x) => {
        const px = x0 + x, py = y0 + y;
        if (c !== '.' && px >= 0 && px < W && py >= 0 && py < H) cells.set(px + ',' + py, c);
      }));
    }
    const paths = {};
    for (const [key, c] of cells) { const [x, y] = key.split(','); (paths[c] = paths[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z'); }
    return Object.entries(paths).map(([c, d]) => '<path class="' + CLASS[c] + '" d="' + d.join('') + '"/>').join('');
  }

  // ---- one species of little critter, seen from the side, facing right --------------------------------------------------
  // Claude is the plain one; ChatGPT wears a round pale bobble on its antenna, Gemini a yellow star. Colour comes from the
  // AI's own colour (--bird).
  const BODY = ['..DBBBBBBB..', '.DDBBBBBBBB.', '.DDBBBBBBBB.', '.DDBBBBBBBBB', '.DDBBBBBBBB.', '.DDBBBBBBBB.', '.DDBBBBBBBB.'];
  const EYES = {   // [x, y] pixels drawn over the body, relative to its top-left
    open: [[9, 1], [9, 2]], up: [[9, 0], [9, 1]], down: [[9, 2], [9, 3]], shut: [[8, 2], [9, 2]], happy: [[9, 1], [8, 2], [10, 2]],
  };
  const LEGS = { a: ['.D.B..B..B..', '.D.B..B..B..'], b: ['..D.B..B..B.', '..D.B..B..B.'] };
  const HATS = {
    claude: [],
    codex: [[9, -2, ['D', 'D']], [8, -4, ['LL', 'LL']]],
    antigravity: [[9, -2, ['D', 'D']], [8, -5, ['.Y.', 'YYY', '.Y.']]],
  };
  const X = 3, Y = 6;   // where the body sits
  function critter(who, { eyes = 'open', legs = 'a', dy = 0, extra = [] } = {}) {
    return draw([
      [X, Y + dy, BODY],
      [X, Y + 7 + dy, LEGS[legs]],
      ...EYES[eyes].map(([x, y]) => [X + x, Y + y + dy, ['E']]),
      ...HATS[who].map(([x, y, rows]) => [X + x, Y + y + dy, rows]),
      ...extra.map(([x, y, rows]) => [x, y + dy, rows]),
    ]);
  }
  const px = (...points) => points.map(([x, y, c = 'B']) => [x, y, [c]]);

  // props, seen from the side
  const keyboard = [16, 12, ['....kK', '..kKKK', 'KKKKKK']];
  const bubble = n => [[14, 4, ['S']], [15, 3, ['S']], [15, 0, ['.SSSSSS.', 'S......S', '.SSSSSS.']], ...[17, 19, 21].slice(0, n).map(x => [x, 1, ['E']])];
  const cup = [[16, 3, ['SSSS', 'SWWS', 'SWWSS', 'SSSS']], ...px([15, 8], [16, 7])];
  const steam = a => (a ? [[17, 0, ['.S', 'S.']]] : [[17, 0, ['S.', '.S']]]);
  const armUp = px([15, 9], [15, 8], [16, 7], [16, 6]);
  const glass = dy => [[16, 4 + dy, ['.KK.', 'K..K', 'K..K', '.KK.']], ...px([16, 8 + dy, 'K'], [15, 9])];
  const board = n => [[16, 5, ['.RR.', 'WWWW', 'WkkW', 'WWWW', 'WkkW', 'WWWW', 'WkkW', 'WWWW']], ...px([15, 9]),
    ...[7, 9, 11].slice(0, n).map(y => [17, y - 1, ['.G', 'G.']])];
  const book = [[16, 8, ['SWWW', 'SWkW', 'SWkW', 'SWWW']], ...px([15, 10])];
  const wand = a => [...armUp, ...px([17, 5, 'R'], [18, 4, 'R'], [19, 3, 'R']), [19, 0, ['.Y.', 'YYY', '.Y.']],
    ...(a ? px([22, 0, 'Y'], [22, 4, 'Y'], [17, 1, 'Y']) : px([23, 2, 'Y'], [21, 6, 'Y']))];
  const twinkle = a => (a ? [[0, 1, ['.Y.', 'YYY', '.Y.']], ...px([21, 3, 'Y'])] : [...px([1, 2, 'Y']), [20, 2, ['.Y.', 'YYY', '.Y.']]]);

  // Claude: types, thinks, sips tea, stretches and hops, types again
  const claude = {
    idle: critter('claude'),
    frames: {
      typeA: critter('claude', { extra: [keyboard, ...px([15, 9], [16, 10], [17, 11])] }),
      typeB: critter('claude', { legs: 'b', extra: [keyboard, ...px([15, 9], [16, 9], [17, 10])] }),
      blink: critter('claude', { eyes: 'shut', extra: [keyboard, ...px([15, 9], [16, 10], [17, 11])] }),
      think1: critter('claude', { eyes: 'up', extra: [keyboard, ...bubble(1)] }),
      think2: critter('claude', { eyes: 'up', extra: [keyboard, ...bubble(2)] }),
      think3: critter('claude', { eyes: 'up', extra: [keyboard, ...bubble(3)] }),
      sipA: critter('claude', { eyes: 'shut', extra: [keyboard, ...cup, ...steam(true)] }),
      sipB: critter('claude', { eyes: 'shut', extra: [keyboard, ...cup, ...steam(false)] }),
      stretch: critter('claude', { eyes: 'happy', extra: [keyboard, ...armUp] }),
      hop: critter('claude', { eyes: 'happy', legs: 'b', dy: -2, extra: [...armUp] }),
    },
    timeline: [
      ...repeat([['typeA', 300], ['typeB', 300]], 6), ['blink', 150], ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 450],
      ...repeat([['think1', 300], ['think2', 300], ['think3', 300]], 2),
      ...repeat([['sipA', 500], ['sipB', 500]], 2),
      ...repeat([['stretch', 300], ['hop', 300]], 2),
      ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 400],
    ],
  };
  // ChatGPT: looks things over through a magnifier, ticks a clipboard, cheers
  const codex = {
    idle: critter('codex'),
    frames: {
      scanA: critter('codex', { extra: glass(0) }),
      scanB: critter('codex', { eyes: 'down', legs: 'b', extra: glass(3) }),
      clip0: critter('codex', { eyes: 'down', extra: board(0) }),
      clip1: critter('codex', { eyes: 'down', extra: board(1) }),
      clip2: critter('codex', { eyes: 'down', extra: board(2) }),
      clip3: critter('codex', { eyes: 'down', extra: board(3) }),
      cheerUp: critter('codex', { eyes: 'happy', legs: 'b', dy: -2, extra: armUp }),
      cheerDown: critter('codex', { eyes: 'happy', extra: armUp }),
      ahead: critter('codex'),
      blink: critter('codex', { eyes: 'shut' }),
    },
    timeline: [
      ...repeat([['scanA', 600], ['scanB', 600]], 4),
      ['clip0', 400], ['clip1', 500], ['clip2', 500], ['clip3', 900],
      ...repeat([['cheerUp', 250], ['cheerDown', 350]], 3),
      ['ahead', 900], ['blink', 150], ['ahead', 850],
      ['scanA', 600], ['scanB', 600],
    ],
  };
  // Gemini: reads a book, waves a wand, hops among twinkles
  const antigravity = {
    idle: critter('antigravity'),
    frames: {
      readA: critter('antigravity', { eyes: 'down', extra: book }),
      readB: critter('antigravity', { eyes: 'shut', legs: 'b', extra: book }),
      wandA: critter('antigravity', { eyes: 'happy', extra: wand(true) }),
      wandB: critter('antigravity', { eyes: 'happy', legs: 'b', extra: wand(false) }),
      hopA: critter('antigravity', { eyes: 'happy', legs: 'b', dy: -2, extra: twinkle(true) }),
      hopB: critter('antigravity', { eyes: 'open', extra: twinkle(false) }),
      ahead: critter('antigravity'),
    },
    timeline: [
      ...repeat([['readA', 600], ['readB', 600]], 4),
      ...repeat([['wandA', 400], ['wandB', 400]], 3),
      ...repeat([['hopA', 300], ['hopB', 300]], 3),
      ['ahead', 3000],
    ],
  };

  function repeat(list, n) { return Array.from({ length: n }, () => list).flat(); }

  const FIGURES = { claude, codex, antigravity };
  for (const [id, f] of Object.entries(FIGURES)) {
    const total = f.timeline.reduce((n, [, ms]) => n + ms, 0);
    if (total !== LOOP) throw new Error('mascot ' + id + ' routine is ' + total + ' ms, not ' + LOOP);
  }

  // When each frame shows, as opacity keyframes over the loop (on at its start, off at its end).
  function keyframesFor(timeline, key) {
    const frames = [{ offset: 0, opacity: 0 }];
    let t = 0;
    for (const [k, ms] of timeline) {
      if (k === key) frames.push({ offset: t / LOOP, opacity: 0 }, { offset: t / LOOP, opacity: 1 },
        { offset: (t + ms) / LOOP, opacity: 1 }, { offset: (t + ms) / LOOP, opacity: 0 });
      t += ms;
    }
    frames.push({ offset: 1, opacity: 0 });
    return frames;
  }

  const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function picture(provider) {
    const f = FIGURES[provider];
    if (!f) return null;
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    pic.setAttribute('class', 'bird-pic mascot pixel mascot-' + provider);
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    const keys = Object.keys(f.frames);
    pic.innerHTML = '<g class="idle">' + f.idle + '</g><g class="frames">'
      + keys.map(k => '<g class="frame" data-frame="' + k + '" opacity="0">' + f.frames[k] + '</g>').join('') + '</g>';
    const groups = [...pic.querySelectorAll('.frame')];
    if (calm()) {
      groups.find(g => g.dataset.frame === f.timeline[0][0]).setAttribute('opacity', '1');
    } else {
      const now = Date.now() % LOOP;
      for (const g of groups) {
        const animation = g.animate(keyframesFor(f.timeline, g.dataset.frame), { duration: LOOP, iterations: Infinity, easing: 'linear' });
        animation.currentTime = now;
      }
    }
    return pic;
  }

  window.Mascots = Object.freeze({ picture });
})();
