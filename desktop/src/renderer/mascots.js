// The AIs' little pixel figures, our own drawings in a simple pixel style, each with its own character:
//   Claude — a blocky critter, calm and careful: it types at its keyboard, stops to think, sips tea, stretches.
//   ChatGPT (Codex) — a quick little terminal robot with a screen for a face: it types fast, chats away, zooms about.
//   Gemini (Antigravity) — twins (Gemini is the twins), one blue and one purple, who see and read: one snaps a picture
//     while the other reads, they hop in turn, high-five, and circle round each other like a constellation.
// Each has a front view (the AI 助手 cards: a calm look, a blink, a wave) and a working routine (the progress tree; Claude
// is seen from the side there, at its keyboard). Each picture is 24×18 pixels; a routine lasts 12 s and is played frame by
// frame. It follows the wall clock, so redrawing the page every few seconds never restarts it. With "reduce motion" the
// first frame stays still. Everything here is constant markup; nothing from outside goes into it.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const W = 24, H = 18, LOOP = 12000;
  const CLASS = { B: 'px-b', D: 'px-d', E: 'px-e', K: 'px-k', k: 'px-kl', W: 'px-w', S: 'px-s', Y: 'px-y', G: 'px-g', R: 'px-r', L: 'px-l',
    w: 'px-white', P: 'px-p', Q: 'px-pd', g: 'px-glow' };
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

  const px = (...points) => points.map(([x, y, c = 'B']) => [x, y, [c]]);
  const shift = (layers, dx, dy) => layers.map(([x, y, rows]) => [x + dx, y + dy, rows]);
  function repeat(list, n) { return Array.from({ length: n }, () => list).flat(); }
  // the same calm front routine for every figure: look, blink, wave, look, blink, look
  const frontTimeline = [['ahead', 2000], ['blink', 150], ['ahead', 1850], ...repeat([['wave1', 300], ['wave2', 300]], 3),
    ['ahead', 2000], ['blink', 150], ['ahead', 4050]];

  // ---- Claude: the critter -------------------------------------------------------------------------------------------
  const BODY = ['..DBBBBBBB..', '.DDBBBBBBBB.', '.DDBBBBBBBB.', '.DDBBBBBBBBB', '.DDBBBBBBBB.', '.DDBBBBBBBB.', '.DDBBBBBBBB.'];
  const EYES = {   // [x, y] pixels drawn over the body, relative to its top-left
    open: [[9, 1], [9, 2]], up: [[9, 0], [9, 1]], down: [[9, 2], [9, 3]], shut: [[8, 2], [9, 2]], happy: [[9, 1], [8, 2], [10, 2]],
  };
  const LEGS = { a: ['.D.B..B..B..', '.D.B..B..B..'], b: ['..D.B..B..B.', '..D.B..B..B.'] };
  const X = 3, Y = 6;   // where the body sits
  function critter({ eyes = 'open', legs = 'a', dy = 0, extra = [] } = {}) {
    return draw([
      [X, Y + dy, BODY],
      [X, Y + 7 + dy, LEGS[legs]],
      ...EYES[eyes].map(([x, y]) => [X + x, Y + y + dy, ['E']]),
      ...extra.map(([x, y, rows]) => [x, y + dy, rows]),
    ]);
  }

  // props, seen from the side
  const keyboard = [16, 12, ['....kK', '..kKKK', 'KKKKKK']];
  const bubble = n => [[14, 4, ['S']], [15, 3, ['S']], [15, 0, ['.SSSSSS.', 'S......S', '.SSSSSS.']], ...[17, 19, 21].slice(0, n).map(x => [x, 1, ['E']])];
  const cup = [[16, 3, ['SSSS', 'SWWS', 'SWWSS', 'SSSS']], ...px([15, 8], [16, 7])];
  const steam = a => (a ? [[17, 0, ['.S', 'S.']]] : [[17, 0, ['S.', '.S']]]);
  const armUp = px([15, 9], [15, 8], [16, 7], [16, 6]);

  // Claude: types, thinks, sips tea, stretches and hops, types again
  const claudeSide = {
    idle: critter(),
    frames: {
      typeA: critter({ extra: [keyboard, ...px([15, 9], [16, 10], [17, 11])] }),
      typeB: critter({ legs: 'b', extra: [keyboard, ...px([15, 9], [16, 9], [17, 10])] }),
      blink: critter({ eyes: 'shut', extra: [keyboard, ...px([15, 9], [16, 10], [17, 11])] }),
      think1: critter({ eyes: 'up', extra: [keyboard, ...bubble(1)] }),
      think2: critter({ eyes: 'up', extra: [keyboard, ...bubble(2)] }),
      think3: critter({ eyes: 'up', extra: [keyboard, ...bubble(3)] }),
      sipA: critter({ eyes: 'shut', extra: [keyboard, ...cup, ...steam(true)] }),
      sipB: critter({ eyes: 'shut', extra: [keyboard, ...cup, ...steam(false)] }),
      stretch: critter({ eyes: 'happy', extra: [keyboard, ...armUp] }),
      hop: critter({ eyes: 'happy', legs: 'b', dy: -2, extra: [...armUp] }),
    },
    timeline: [
      ...repeat([['typeA', 300], ['typeB', 300]], 6), ['blink', 150], ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 450],
      ...repeat([['think1', 300], ['think2', 300], ['think3', 300]], 2),
      ...repeat([['sipA', 500], ['sipB', 500]], 2),
      ...repeat([['stretch', 300], ['hop', 300]], 2),
      ...repeat([['typeA', 300], ['typeB', 300]], 2), ['typeA', 400],
    ],
  };
  // the front view
  const claudeFront = (eyes, arms) => draw([
    [6, 5, ['DBBBBBBBBBBB', ...(eyes === 'shut' ? ['DBBBBBBBBBBB', 'DBBEBBBBEBBB'] : ['DBBEBBBBEBBB', 'DBBEBBBBEBBB']),
      'DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBBBBBBBBBB']],
    [6, 12, ['.B.B...B.B..', '.B.B...B.B..']],
    [4, 8, ['BB', 'BB']], ...arms,
  ]);
  const claude = {
    side: claudeSide,
    front: {
      idle: claudeFront('open', [[18, 8, ['BB', 'BB']]]),
      frames: {
        ahead: claudeFront('open', [[18, 8, ['BB', 'BB']]]),
        blink: claudeFront('shut', [[18, 8, ['BB', 'BB']]]),
        wave1: claudeFront('open', [[18, 3, ['.B', '.B', '.B', '.B', '.B', 'BB']]]),
        wave2: claudeFront('open', [[18, 3, ['B.', 'B.', '.B', '.B', '.B', 'BB']]]),
      },
      timeline: frontTimeline,
    },
  };

  // ---- ChatGPT (Codex): the terminal robot ---------------------------------------------------------------------------
  const FACES = {   // on its screen, relative to the screen's top-left (8×4)
    open: ['........', '..g..g..', '..g..g..', '........'],
    blink: ['........', '........', '.gg..gg.', '........'],
    prompt: ['.g......', '..g.....', '.g..ggg.', '........'],
    promptOff: ['.g......', '..g.....', '.g......', '........'],
    talk1: ['........', '..g..g..', '..g..g..', '...gg...'],
    talk2: ['........', '..g..g..', '..g..g..', '..g..g..'],
    happy: ['........', '.g.g.g.g', 'g...g...', '........'],
    zoom: ['........', '...g..g.', '...g..g.', '........'],
  };
  function robot({ face = 'open', legs = 'a', dx = 0, dy = 0, arms = 'down', extra = [] } = {}) {
    const ARMS = {
      down: [[5, 9, ['B', 'B']], [16, 9, ['B', 'B']]],
      typeA: [[5, 9, ['B', 'B', 'B']], [16, 9, ['B', 'B']]],
      typeB: [[5, 9, ['B', 'B']], [16, 9, ['B', 'B', 'B']]],
      up: [[5, 5, ['B', 'B', 'B', 'B']], [16, 5, ['B', 'B', 'B', 'B']]],
      wave1: [[5, 9, ['B', 'B']], [16, 4, ['B', 'B', 'B', 'B', 'B']]],
      wave2: [[5, 9, ['B', 'B']], [17, 4, ['B', 'B']], [16, 6, ['B', 'B', 'B']]],
      run: [[4, 9, ['BB']], [16, 8, ['BB']]],
    };
    const LEGS = { a: [[8, 13, ['D....D', 'D....D']]], b: [[7, 13, ['D......D', '.D....D.']]], c: [[9, 13, ['D..D', 'D..D']]] };
    return draw(shift([
      [11, 0, ['L']], [11, 1, ['D']],
      [6, 2, ['.BBBBBBBBBB.', 'BBKKKKKKKKBB', 'BBKKKKKKKKBB', 'BBKKKKKKKKBB', 'BBKKKKKKKKBB', '.BBBBBBBBBB.']],
      ...FACES[face].map((row, i) => [8, 3 + i, [row.replace(/\./g, '.')]]),
      [7, 8, ['.DBBBBBBD.', '.DBBBBBBD.', '.DBBBBBBD.', '..DDDDDD..'].map(r => r)],
      [10, 9, ['LL']],
      ...LEGS[legs], ...ARMS[arms],
    ], dx, dy).concat(extra));
  }
  const laptop = [[3, 12, ['kKkKkKkKkKkKkKkKkK', 'KKKKKKKKKKKKKKKKKK']]];
  const speech = n => [[17, 0, ['SSSSSSS', 'S.....S', 'S.....S', 'SSSSSSS', '.S.....']], ...[1, 2].slice(0, Math.min(n, 2)).map(i => [18, i, [['EEEE', 'EEE.', 'EE..'][(n + i) % 3]]])];
  const speed = a => (a ? [[0, 5, ['SSS']], [1, 8, ['SS']], [0, 11, ['SSS']]] : [[1, 6, ['SS']], [0, 9, ['SSS']], [1, 12, ['SS']]]);
  const codex = {
    side: {
      idle: robot(),
      frames: {
        typeA: robot({ face: 'prompt', arms: 'typeA', extra: laptop }),
        typeB: robot({ face: 'promptOff', arms: 'typeB', extra: laptop }),
        talk1: robot({ face: 'talk1', extra: speech(1) }),
        talk2: robot({ face: 'talk2', extra: speech(2) }),
        talk3: robot({ face: 'talk1', extra: speech(3) }),
        zoomA: robot({ face: 'zoom', legs: 'b', arms: 'run', dx: 2, extra: speed(true) }),
        zoomB: robot({ face: 'zoom', legs: 'c', arms: 'run', dx: 3, dy: -1, extra: speed(false) }),
        happy: robot({ face: 'happy', arms: 'up' }),
        blink: robot({ face: 'blink', arms: 'up' }),
      },
      timeline: [
        ...repeat([['typeA', 150], ['typeB', 150]], 14),
        ...repeat([['talk1', 300], ['talk2', 300], ['talk3', 300]], 2), ['talk2', 600],
        ...repeat([['zoomA', 150], ['zoomB', 150]], 8),
        ['happy', 600], ['blink', 150], ['happy', 450],
        ...repeat([['typeA', 150], ['typeB', 150]], 6),
      ],
    },
    front: {
      idle: robot(),
      frames: { ahead: robot(), blink: robot({ face: 'blink' }), wave1: robot({ face: 'happy', arms: 'wave1' }), wave2: robot({ face: 'happy', arms: 'wave2' }) },
      timeline: frontTimeline,
    },
  };

  // ---- Gemini (Antigravity): the twins -------------------------------------------------------------------------------
  // one blue (the AI's own colour), one purple; the blue one wears a star
  function twin(x, y, c, { eyes = 'open', armL = 'side', armR = 'side', star = false } = {}) {
    const d = c === 'B' ? 'D' : 'Q';
    const body = ['..ccc..', '.ccccc.', 'ccccccc', 'ccccccc', 'ddccccc', '.dcccc.', '.d...c.'].map(r => r.replace(/c/g, c).replace(/d/g, d));
    const EY = { open: [[2, 2], [4, 2]], shut: [[2, 3], [4, 3]], up: [[2, 1], [4, 1]], happy: [[2, 2], [4, 2], [3, 4]] };
    const ARM = { side: 3, up: 1, mid: 2 };
    return [
      [x, y, body],
      ...EY[eyes].map(([ex, ey]) => [x + ex, y + ey, [eyes === 'happy' && ey === 4 ? 'E' : 'E']]),
      [x - 1, y + ARM[armL], [c]], [x + 7, y + ARM[armR], [c]],
      ...(armL === 'up' ? [[x - 1, y + 2, [c]]] : []), ...(armR === 'up' ? [[x + 7, y + 2, [c]]] : []),
      ...(star ? [[x + 3, y - 2, ['Y']], [x + 2, y - 1, ['.']]] : []),
    ];
  }
  const twins = (a, b, extra = []) => draw([...a, ...b, ...extra]);
  const A = (x, y, o) => twin(x, y, 'B', { star: true, ...o });
  const Bt = (x, y, o) => twin(x, y, 'P', o);
  const camera = flash => [[0, 11, ['KKKK', 'KwgK', 'KKKK']], ...(flash ? [[0, 8, ['Y.Y', '.Y.']]] : [])];
  const pages = [[21, 11, ['SWW', 'SkW', 'SWW']]];
  const gemini = {
    side: {
      idle: twins(A(3, 9), Bt(13, 9)),
      frames: {
        lookA: twins(A(3, 9, { armL: 'mid' }), Bt(13, 9, { eyes: 'shut', armR: 'mid' }), [...camera(false), ...pages]),
        lookB: twins(A(3, 9, { armL: 'mid', eyes: 'shut' }), Bt(13, 9, { eyes: 'open', armR: 'mid' }), [...camera(true), ...pages]),
        hopA: twins(A(3, 7, { eyes: 'happy', armL: 'up', armR: 'up' }), Bt(13, 9)),
        hopB: twins(A(3, 9), Bt(13, 7, { eyes: 'happy', armL: 'up', armR: 'up' })),
        fiveA: twins(A(4, 9, { eyes: 'happy', armR: 'up' }), Bt(12, 9, { eyes: 'happy', armL: 'up' })),
        fiveB: twins(A(4, 9, { eyes: 'happy', armR: 'up' }), Bt(12, 9, { eyes: 'happy', armL: 'up' }), [[10, 5, ['.Y.', 'Y.Y', '.Y.']]]),
        orbit1: twins(A(6, 4, { eyes: 'happy' }), Bt(10, 11, { eyes: 'happy' }), px([2, 3, 'Y'], [21, 14, 'Y'])),
        orbit2: twins(A(13, 9, { eyes: 'happy' }), Bt(3, 9, { eyes: 'happy' }), px([1, 15, 'Y'], [22, 4, 'Y'])),
        orbit3: twins(A(10, 11, { eyes: 'happy' }), Bt(6, 4, { eyes: 'happy' }), px([2, 3, 'Y'], [21, 14, 'Y'])),
        orbit0: twins(A(3, 9, { eyes: 'happy' }), Bt(13, 9, { eyes: 'happy' }), px([1, 15, 'Y'], [22, 4, 'Y'])),
        ahead: twins(A(3, 9), Bt(13, 9)),
      },
      timeline: [
        ...repeat([['lookA', 600], ['lookB', 600]], 4),
        ...repeat([['hopA', 300], ['hopB', 300]], 4),
        ['fiveA', 400], ['fiveB', 400], ['fiveA', 400],
        ...repeat([['orbit1', 300], ['orbit2', 300], ['orbit3', 300], ['orbit0', 300]], 2),
        ['ahead', 1200],
      ],
    },
    front: {
      idle: twins(A(3, 9), Bt(13, 9)),
      frames: {
        ahead: twins(A(3, 9), Bt(13, 9)),
        blink: twins(A(3, 9, { eyes: 'shut' }), Bt(13, 9, { eyes: 'shut' })),
        wave1: twins(A(3, 9, { eyes: 'happy', armL: 'up' }), Bt(13, 9, { eyes: 'happy', armR: 'up' })),
        wave2: twins(A(3, 8, { eyes: 'happy', armL: 'up' }), Bt(13, 8, { eyes: 'happy', armR: 'up' })),
      },
      timeline: frontTimeline,
    },
  };

  const FIGURES = { claude, codex, antigravity: gemini };
  for (const [id, f] of Object.entries(FIGURES)) {
    for (const view of ['side', 'front']) {
      const total = f[view].timeline.reduce((n, [, ms]) => n + ms, 0);
      if (total !== LOOP) throw new Error('mascot ' + id + ' ' + view + ' routine is ' + total + ' ms, not ' + LOOP);
    }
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

  // view: 'side' (at work, in the progress tree) or 'front' (the AI 助手 cards)
  function picture(provider, view = 'side') {
    const f = FIGURES[provider] && FIGURES[provider][view];
    if (!f) return null;
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    pic.setAttribute('class', 'bird-pic mascot pixel mascot-' + provider + ' view-' + view);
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
