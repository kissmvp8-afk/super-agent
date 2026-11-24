'use strict';
// The AIs' little pixel figures (our own drawings, in a simple pixel style): a blocky critter for Claude, a round dot for
// ChatGPT (Codex), a four-pointed star for Gemini (Antigravity). Each is a 24×18 pixel picture. While one works it plays a
// 12-second routine frame by frame, like a little pixel cartoon:
//   Claude types on a keyboard, thinks (a bubble of dots), sips tea, stretches, types again;
//   the dot looks around through a magnifier, ticks a clipboard, cheers;
//   the star reads a book, waves a wand, spins.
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

  // ---- Claude: the critter -------------------------------------------------------------------------------------------
  const cEyes = {
    open: ['DBBEBBBBEBBB', 'DBBEBBBBEBBB', 'DBBBBBBBBBBB'],
    up: ['DBBBEBBBBEBB', 'DBBBEBBBBEBB', 'DBBBBBBBBBBB'],
    shut: ['DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBEBBBBEBBB'],
  };
  const critter = (eyes, dy = 0, extra = []) => draw([
    [6, 5 + dy, ['DBBBBBBBBBBB', ...cEyes[eyes], 'DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBBBBBBBBBB']],
    [6, 12 + dy, ['.B.B...B.B..', '.B.B...B.B..']],
    ...extra.map(([x, y, rows]) => [x, y + dy, rows]),
  ]);
  const armsDown = [[4, 8, ['BB', 'BB']], [18, 8, ['BB', 'BB']]];
  const keyboard = [3, 14, ['KkKkKkKkKkKkKkKkKK', 'KKKKKKKKKKKKKKKKKK']];
  const bubble = n => [[17, 4, ['S']], [18, 3, ['S']], [16, 0, ['.SSSSSS.', 'S......S', '.SSSSSS.']],
    ...[18, 20, 22].slice(0, n).map(x => [x, 1, ['E']])];
  const cup = [[18, 7, ['.B', 'BB']], [19, 2, ['SSSS.', 'SWWSS', 'SWWS.S', 'SWWSS', 'SSSS.']]];
  const claude = {
    idle: critter('open', 0, armsDown),
    frames: {
      typeA: critter('open', 0, [keyboard, [4, 8, ['BB', '.B', '.B', '.B', '.B', '.B']], [18, 8, ['BB', 'B.', 'B.', 'B.', 'B.']]]),
      typeB: critter('open', 0, [keyboard, [4, 8, ['BB', '.B', '.B', '.B', '.B']], [18, 8, ['BB', 'B.', 'B.', 'B.', 'B.', 'B.']]]),
      blink: critter('shut', 0, [keyboard, [4, 8, ['BB', '.B', '.B', '.B', '.B', '.B']], [18, 8, ['BB', 'B.', 'B.', 'B.', 'B.', 'B.']]]),
      think1: critter('up', 0, [...armsDown, ...bubble(1)]),
      think2: critter('up', 0, [...armsDown, ...bubble(2)]),
      think3: critter('up', 0, [...armsDown, ...bubble(3)]),
      sipA: critter('shut', 0, [[4, 8, ['BB', 'BB']], ...cup, [20, 0, ['.S', 'S.']]]),
      sipB: critter('shut', 0, [[4, 8, ['BB', 'BB']], ...cup, [20, 0, ['S.', '.S']]]),
      stretch: critter('open', 0, [[4, 2, ['.B', '.B', '.B', '.B', '.B', 'BB']], [18, 2, ['B.', 'B.', 'B.', 'B.', 'B.', 'BB']]]),
      hop: critter('shut', -1, [[4, 2, ['.B', '.B', '.B', '.B', '.B', 'BB']], [18, 2, ['B.', 'B.', 'B.', 'B.', 'B.', 'BB']]]),
    },
    timeline: [
      ...repeat([['typeA', 300], ['typeB', 300]], 6), ['blink', 150], ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 450],
      ...repeat([['think1', 300], ['think2', 300], ['think3', 300]], 2),
      ...repeat([['sipA', 500], ['sipB', 500]], 2),
      ...repeat([['stretch', 300], ['hop', 300]], 2),
      ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 400],
    ],
  };

  // ---- ChatGPT: the dot ----------------------------------------------------------------------------------------------
  const blob = ['...BBBBB...', '..BBBBBBB..', '.BLBBBBBBB.', 'BLLBBBBBBBB', 'BBBBBBBBBBB', 'BBBBBBBBBBB', 'BBBBBBBBBBB',
    'BBBBBBBBBBB', '.BBBBBBBBB.', '..BBBBBBB..', '...BBBBB...'];
  const dotEyes = {
    ahead: [[9, 8, ['ww', 'wE']], [13, 8, ['ww', 'Ew']]],
    right: [[9, 8, ['ww', 'wE']], [13, 8, ['ww', 'wE']]],
    left: [[9, 8, ['ww', 'Ew']], [13, 8, ['ww', 'Ew']]],
    shut: [[9, 9, ['EE']], [13, 9, ['EE']]],
    happy: [[8, 8, ['.E.', 'E.E']], [13, 8, ['.E.', 'E.E']], [10, 11, ['E..E', '.EE.']]],
  };
  const dot = (eyes, dy = 0, extra = []) => draw([
    [9, 15, ['DDD.DDD']],
    [7, 4 + dy, blob],
    ...dotEyes[eyes].map(([x, y, rows]) => [x, y + dy, rows]),
    ...extra,
  ]);
  const glass = x => [[x, 6, ['.KKK.', 'K...K', 'K...K', 'K...K', '.KKK.']], ...(x > 10 ? [[x + 4, 11, ['K']], [x + 5, 12, ['K']]] : [[x, 11, ['K']], [x - 1, 12, ['K']]])];
  const board = n => [[0, 7, ['..RR..', 'WWWWWW', 'W.....', 'WWWWWW', 'W.....', 'WWWWWW', 'W.....', 'WWWWWW']],
    [1, 9, ['kkk']], [1, 11, ['kkk']], [1, 13, ['kkk']],
    ...[9, 11, 13].slice(0, n).map(y => [4, y - 1, ['.G', 'G.']])];
  const codex = {
    idle: dot('ahead'),
    frames: {
      scanR: dot('right', 0, glass(17)),
      scanL: dot('left', 0, glass(1)),
      clip0: dot('left', 0, board(0)),
      clip1: dot('left', 0, board(1)),
      clip2: dot('left', 0, board(2)),
      clip3: dot('left', 0, board(3)),
      happyUp: dot('happy', -2),
      happyDown: dot('happy', 0),
      ahead: dot('ahead'),
      blink: dot('shut'),
    },
    timeline: [
      ...repeat([['scanR', 600], ['scanL', 600]], 4),
      ['clip0', 400], ['clip1', 500], ['clip2', 500], ['clip3', 900],
      ...repeat([['happyUp', 250], ['happyDown', 350]], 3),
      ['ahead', 900], ['blink', 150], ['ahead', 850],
      ['scanR', 600], ['scanL', 600],
    ],
  };

  // ---- Gemini: the star ----------------------------------------------------------------------------------------------
  const starShape = ['.......B.......', '.......B.......', '......BBB......', '......BBB......', '.....BLBBB.....', '....BLBBBBB....',
    '..BBBBBBBBBBB..', 'BBBBBBBBBBBBBBB', '..BBBBBBBBBBB..', '....BBBBBBB....', '.....BBBBB.....', '......BBB......',
    '......BBB......', '.......B.......', '.......B.......'];
  const crossShape = ['.B...........B.', '..BB.......BB..', '..BBB.....BBB..', '...BBBB.BBBB...', '....BBBBBBB....', '....BBBBBBB....',
    '.....BBBBB.....', '....BBBBBBB....', '.....BBBBB.....', '....BBBBBBB....', '....BBBBBBB....', '...BBBB.BBBB...',
    '..BBB.....BBB..', '..BB.......BB..', '.B...........B.'];
  const starFace = {
    ahead: [[9, 7, ['E...E', 'E...E']], [10, 10, ['E.E', '.E.']]],
    down: [[9, 8, ['E...E', 'E...E']], [10, 11, ['EEE']]],
    happy: [[8, 7, ['.E...E.', 'E.E.E.E']], [10, 10, ['E.E', '.E.']]],
  };
  const star = (face, dx = 0, shape = starShape, extra = []) => draw([
    [4 + dx, 1, shape],
    ...starFace[face].map(([x, y, rows]) => [x + dx, y, rows]),
    ...extra,
  ]);
  const book = [[5, 13, ['WWWWWSWWWWW', 'WkkkWSWkkkW', 'WWWWWSWWWWW']]];
  const wand = sparks => [[16, 13, ['R']], [17, 12, ['R']], [18, 11, ['R']], [19, 10, ['R']], [19, 7, ['.Y.', 'YYY', '.Y.']],
    ...(sparks ? [[23, 6, ['Y']], [22, 4, ['Y']], [18, 5, ['Y']]] : [[23, 9, ['Y']], [21, 5, ['Y']]])];
  const twinkles = a => (a ? [[1, 2, ['.Y.', 'YYY', '.Y.']], [21, 13, ['Y']]] : [[2, 3, ['Y']], [20, 12, ['.Y.', 'YYY', '.Y.']]]);
  const antigravity = {
    idle: star('ahead'),
    frames: {
      readL: star('down', -1, starShape, book),
      readR: star('down', 1, starShape, book),
      wandA: star('happy', -2, starShape, wand(true)),
      wandB: star('happy', -2, starShape, wand(false)),
      spinA: star('ahead', 0, starShape, twinkles(true)),
      spinB: draw([[4, 1, crossShape], [9, 8, ['E...E']], ...twinkles(false)]),
      ahead: star('ahead'),
    },
    timeline: [
      ...repeat([['readL', 600], ['readR', 600]], 4),
      ...repeat([['wandA', 400], ['wandB', 400]], 3),
      ...repeat([['spinA', 300], ['spinB', 300]], 3),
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
