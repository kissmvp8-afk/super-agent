// The AIs' little pixel figures, our own drawings in a simple pixel style, each with its own character:
//   Claude — a blocky critter, calm and careful: it types at its keyboard, stops to think, sips tea, stretches.
//   ChatGPT (Codex) — a quick little terminal robot with a screen for a face: it types fast, chats away, zooms about.
//   Gemini (Antigravity) — twins (Gemini is the twins), one blue and one purple, who see and read: one snaps a picture
//     while the other reads, they hop in turn, high-five, and circle round each other like a constellation.
//   DeepSeek — a whale; Kimi — a moon child; Grok — an owl; GLM — a panda (see below).
// Each has a front view (the AI 助手 cards: a calm look, a blink, a wave) and a working routine (the progress tree; Claude
// is seen from the side there, at its keyboard). Each picture is 24×18 pixels; a routine lasts 12 s and is played frame by
// frame. It follows the wall clock, so redrawing the page every few seconds never restarts it. With "reduce motion" the
// first frame stays still. Everything here is constant markup; nothing from outside goes into it.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const W = 24, H = 18, LOOP = 12000;
  const CLASS = { B: 'px-b', D: 'px-d', E: 'px-e', K: 'px-k', k: 'px-kl', W: 'px-w', S: 'px-s', Y: 'px-y', G: 'px-g', R: 'px-r', L: 'px-l',
    w: 'px-white', P: 'px-p', Q: 'px-pd', g: 'px-glow', F: 'px-face', V: 'px-vest', N: 'px-denim', C: 'px-coral', T: 'px-teal', M: 'px-slate' };
  // layers: [x, y, rows]; later layers paint over earlier ones; '.' is empty
  const CELLS = new Array(W * H);
  function draw(layers) {
    CELLS.fill(undefined);
    for (const [x0, y0, rows] of layers) {
      for (let y = Math.max(0, -y0); y < rows.length && y + y0 < H; y++) {
        const row = rows[y], start = (y + y0) * W + x0;
        for (let x = Math.max(0, -x0); x < row.length && x + x0 < W; x++) {
          if (row[x] !== '.') CELLS[start + x] = row[x];
        }
      }
    }
    const paths = {};
    for (let y = 0; y < H; y++) {
      const rowOffset = y * W;
      for (let x = 0; x < W;) {
        const start = x, ink = CELLS[rowOffset + x++];
        while (x < W && CELLS[rowOffset + x] === ink) x++;
        if (ink) (paths[ink] ??= []).push('M' + start + ' ' + y + 'H' + x + 'v1H' + start + 'z');
      }
    }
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
  const claudeSide = () => ({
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
  });
  // the front view
  const claudeFront = (eyes, arms) => draw([
    [6, 5, ['DBBBBBBBBBBB', ...(eyes === 'shut' ? ['DBBBBBBBBBBB', 'DBBEBBBBEBBB'] : ['DBBEBBBBEBBB', 'DBBEBBBBEBBB']),
      'DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBBBBBBBBBB', 'DBBBBBBBBBBB']],
    [6, 12, ['.B.B...B.B..', '.B.B...B.B..']],
    [4, 8, ['BB', 'BB']], ...arms,
  ]);
  const claude = {
    side: claudeSide,
    front: () => ({
      idle: claudeFront('open', [[18, 8, ['BB', 'BB']]]),
      frames: {
        ahead: claudeFront('open', [[18, 8, ['BB', 'BB']]]),
        blink: claudeFront('shut', [[18, 8, ['BB', 'BB']]]),
        wave1: claudeFront('open', [[18, 3, ['.B', '.B', '.B', '.B', '.B', 'BB']]]),
        wave2: claudeFront('open', [[18, 3, ['B.', 'B.', '.B', '.B', '.B', 'BB']]]),
      },
      timeline: frontTimeline,
    }),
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
    side: () => ({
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
    }),
    front: () => ({
      idle: robot(),
      frames: { ahead: robot(), blink: robot({ face: 'blink' }), wave1: robot({ face: 'happy', arms: 'wave1' }), wave2: robot({ face: 'happy', arms: 'wave2' }) },
      timeline: frontTimeline,
    }),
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
    side: () => ({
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
    }),
    front: () => ({
      idle: twins(A(3, 9), Bt(13, 9)),
      frames: {
        ahead: twins(A(3, 9), Bt(13, 9)),
        blink: twins(A(3, 9, { eyes: 'shut' }), Bt(13, 9, { eyes: 'shut' })),
        wave1: twins(A(3, 9, { eyes: 'happy', armL: 'up' }), Bt(13, 9, { eyes: 'happy', armR: 'up' })),
        wave2: twins(A(3, 8, { eyes: 'happy', armL: 'up' }), Bt(13, 8, { eyes: 'happy', armR: 'up' })),
      },
      timeline: frontTimeline,
    }),
  };

  // ---- four more, so every AI is told apart at a glance (2026-11-25) ------------------------------------------------------
  //   DeepSeek — a small whale from the deep sea: it types with its fins, blows a spout while it thinks, dives and comes back up.
  //   Kimi — a moon child with a crescent on its head: it reads a long scroll (a long memory), nods off, and the moon glows.
  //   Grok — an owl who sees things through: it types, turns its head right round, blinks big eyes, flaps.
  //   GLM — a panda with a notebook: it writes, nibbles bamboo, rolls over, writes again.
  // Each is built from its body plus a pose; the same front routine (look, blink, wave) as the others.
  const kbd = [[16, 15, ['kKkKkKkK', 'KKKKKKKK']]];
  function figureOf(build) {
    return pose => draw(build(pose || {}));
  }

  // DeepSeek: a whale, side on, facing right
  const whale = figureOf(({ eye = 'open', fin = 'down', dy = 0, spout = 0, extra = [] }) => {
    const body = ['......BBBBBBB.....', '...BBBBBBBBBBBB...', '.BBBBBBBBBBBBBBBB.', 'BBBBBBBBBBBBBBBBBB', 'BBLLLLLLLLLLLLLLBB',
      '.BBLLLLLLLLLLLLB..', '...BBBBBBBBBBB....'];
    const EYE = { open: [[16, 9]], shut: [[15, 9], [16, 9]], happy: [[15, 9], [17, 9]] };
    const FIN = { down: [[10, 13, ['DD', '.D']]], up: [[10, 10, ['.D', 'DD']]], mid: [[11, 12, ['DDD']]] };
    const SPOUT = [[], [[14, 4, ['L']], [14, 5, ['L']]], [[13, 2, ['L.L']], [12, 3, ['L.L.L']], [14, 4, ['L']], [14, 5, ['L']]]];
    return shift([
      [0, 6, ['D..', 'DD.', '.DD', '..D']],   // the tail's flukes
      [2, 7, body],
      ...EYE[eye].map(([x, y]) => [x, y, ['E']]),
      ...FIN[fin], ...SPOUT[spout],
    ], 0, dy).concat(extra);
  });
  const bubbles = a => (a ? [[21, 4, ['L']], [22, 1, ['L']]] : [[22, 3, ['L']], [20, 0, ['L']]]);
  const deepseek = {
    side: () => ({
      idle: whale(),
      frames: {
        typeA: whale({ fin: 'mid', extra: kbd }), typeB: whale({ fin: 'down', extra: kbd }),
        spout1: whale({ eye: 'shut', spout: 1 }), spout2: whale({ eye: 'shut', spout: 2 }),
        dive1: whale({ dy: 3, eye: 'happy', extra: bubbles(true) }), dive2: whale({ dy: 4, eye: 'happy', extra: bubbles(false) }),
        up: whale({ dy: -1, eye: 'happy', fin: 'up' }), blink: whale({ eye: 'shut' }),
      },
      timeline: [
        ...repeat([['typeA', 200], ['typeB', 200]], 10),
        ...repeat([['spout1', 400], ['spout2', 400]], 3), ['blink', 200],
        ...repeat([['dive1', 300], ['dive2', 300]], 4), ['up', 400],
        ...repeat([['typeA', 200], ['typeB', 200]], 5), ['blink', 150], ['typeB', 450],
      ],
    }),
    front: () => ({
      idle: whale(),
      frames: { ahead: whale(), blink: whale({ eye: 'shut' }), wave1: whale({ eye: 'happy', fin: 'up' }), wave2: whale({ eye: 'happy', fin: 'mid', spout: 1 }) },
      timeline: frontTimeline,
    }),
  };

  // Kimi: a round moon child with a crescent on its head
  const moonKid = figureOf(({ eyes = 'open', arms = 'down', dy = 0, glow = false, extra = [] }) => {
    const head = ['..BBBBBB..', '.BBBBBBBB.', 'BBWWWWWWBB', 'BWWWWWWWWB', 'BWWWWWWWWB', 'BBWWWWWWBB', '.BBBBBBBB.'];
    const EY = { open: [[9, 7], [12, 7]], shut: [[8, 8], [9, 8], [12, 8], [13, 8]], happy: [[8, 7], [9, 6], [12, 6], [13, 7]] };
    const ARMS = { down: [[6, 12, ['D', 'D']], [15, 12, ['D', 'D']]], read: [[6, 11, ['DD']], [14, 11, ['DD']]],
      up: [[6, 8, ['D', 'D', 'D']], [15, 8, ['D', 'D', 'D']]], wave: [[6, 12, ['D', 'D']], [15, 7, ['D', 'D', 'D', 'D']]] };
    return shift([
      [9, 0, glow ? ['.YY', 'YY.', 'YY.', '.YY'] : ['.Y.', 'Y..', 'Y..', '.Y.']],   // the crescent
      [6, 3, head], ...EY[eyes].map(([x, y]) => [x, y, ['E']]),
      [7, 10, ['.DDDDDD.', 'DDDDDDDD', 'DDDDDDDD', '.DD..DD.']], ...ARMS[arms],
    ], 0, dy).concat(extra);
  });
  const scroll = n => [[3, 12, ['WWWWWWWWWWWWWWWWWW'.slice(0, 18), 'WkWkkWkWkkWkWkkWkW'.slice(0, 18)]], [3 + n, 14, ['S']]];
  const zz = a => (a ? [[18, 2, ['SSS', '.S.', 'SSS']]] : [[19, 0, ['SS', 'S.', 'SS']], [17, 4, ['S']]]);
  const kimi = {
    side: () => ({
      idle: moonKid(),
      frames: {
        read1: moonKid({ arms: 'read', eyes: 'shut', extra: scroll(2) }), read2: moonKid({ arms: 'read', extra: scroll(8) }),
        read3: moonKid({ arms: 'read', extra: scroll(14) }),
        doze1: moonKid({ eyes: 'shut', dy: 1, extra: zz(true) }), doze2: moonKid({ eyes: 'shut', dy: 1, extra: zz(false) }),
        glow1: moonKid({ eyes: 'happy', arms: 'up', glow: true }), glow2: moonKid({ eyes: 'happy', glow: false }),
        blink: moonKid({ eyes: 'shut' }),
      },
      timeline: [
        ...repeat([['read1', 350], ['read2', 350], ['read3', 350]], 5), ['blink', 150],
        ...repeat([['doze1', 500], ['doze2', 500]], 3),
        ...repeat([['glow1', 300], ['glow2', 300]], 3),
        ...repeat([['read1', 350], ['read2', 350], ['read3', 350]], 1), ['blink', 150], ['read2', 600],
      ],
    }),
    front: () => ({
      idle: moonKid(),
      frames: { ahead: moonKid(), blink: moonKid({ eyes: 'shut' }), wave1: moonKid({ eyes: 'happy', arms: 'wave' }), wave2: moonKid({ eyes: 'happy', arms: 'up', glow: true }) },
      timeline: frontTimeline,
    }),
  };

  // Grok: an owl, big round eyes, ear tufts
  const owl = figureOf(({ eyes = 'open', look = 0, wings = 'down', dy = 0, extra = [] }) => {
    const body = ['B......B', 'BB....BB', 'BBBBBBBB', 'BBBBBBBB', 'BBBBBBBB', 'BBLLLLBB', 'BLLLLLLB', 'BLLLLLLB', 'BBLLLLBB', '.BBBBBB.'];
    const EYES = {
      open: [[8, 3, ['WW.WW', 'WE.WE']]], left: [[8, 3, ['WW.WW', 'EW.EW']]], shut: [[8, 3, ['...', 'EE.EE'].map(r => r.padEnd(5, '.'))]],
      big: [[8, 2, ['WW.WW', 'WE.WE', 'WW.WW']]], back: [[8, 3, ['BB.BB', 'BB.BB']]],
    };
    const WINGS = { down: [[6, 5, ['D', 'D', 'D', 'D']], [15, 5, ['D', 'D', 'D', 'D']]], type: [[6, 7, ['DD']], [14, 7, ['DD']]],
      up: [[4, 3, ['DD', '.D', '.D']], [15, 3, ['DD', 'D.', 'D.']]], flap: [[4, 6, ['DDD']], [15, 6, ['DDD']]] };
    return shift([
      [7, 1, body], ...EYES[eyes === 'open' && look ? 'left' : eyes], [11, 5, ['Y']], ...WINGS[wings],
      [9, 11, ['Y..Y']],
    ], 0, dy + 3).concat(extra);
  });
  const grok = {
    side: () => ({
      idle: owl(),
      frames: {
        typeA: owl({ wings: 'type', extra: kbd }), typeB: owl({ wings: 'down', extra: kbd }),
        turn1: owl({ look: 1 }), turn2: owl({ eyes: 'back' }), turn3: owl({ look: 1 }),
        big: owl({ eyes: 'big' }), blink: owl({ eyes: 'shut' }),
        flapA: owl({ wings: 'up', dy: -2 }), flapB: owl({ wings: 'flap', dy: -1 }),
      },
      timeline: [
        ...repeat([['typeA', 180], ['typeB', 180]], 10),
        ['turn1', 400], ['turn2', 600], ['turn3', 400], ['big', 800], ['blink', 200], ['big', 400],
        ...repeat([['flapA', 200], ['flapB', 200]], 6),
        ...repeat([['typeA', 180], ['typeB', 180]], 5), ['blink', 200], ['typeB', 1200],
      ],
    }),
    front: () => ({
      idle: owl(),
      frames: { ahead: owl(), blink: owl({ eyes: 'shut' }), wave1: owl({ eyes: 'big', wings: 'up' }), wave2: owl({ eyes: 'big', wings: 'flap' }) },
      timeline: frontTimeline,
    }),
  };

  // GLM: a panda (black and cream, the AI's colour on its notebook and scarf)
  const panda = figureOf(({ eyes = 'open', arms = 'down', dy = 0, roll = false, extra = [] }) => {
    if (roll) return [[5, 9, ['..EESSSSEE..', '.SWWWWWWWWS.', 'SWWWWWWWWWWS', 'SWWEWWWWEWWS', '.SWWWWWWWWS.', '..EE....EE..']]].concat(extra);
    const EY = { open: [[9, 5, ['EE..EE', 'Ew..wE']]], shut: [[9, 5, ['......', 'EE..EE']]], happy: [[9, 5, ['.E..E.', 'E.EE.E'].map(r => r)]] };
    const ARMS = { down: [[7, 10, ['E', 'E']], [16, 10, ['E', 'E']]], write: [[7, 11, ['EE']], [15, 11, ['EE']]],
      eat: [[7, 8, ['E', 'E', 'E']], [16, 10, ['E', 'E']]], up: [[7, 7, ['E', 'E', 'E']], [16, 7, ['E', 'E', 'E']]],
      wave: [[7, 10, ['E', 'E']], [16, 6, ['E', 'E', 'E', 'E']]] };
    return shift([
      [7, 2, ['EE......EE', 'EESSSSSSEE', 'SWWWWWWWWS', 'SWWWWWWWWS', 'SWWWWWWWWS', 'SWWWEEWWWS', '.SWWWWWWS.']],
      ...EY[eyes],
      [8, 9, ['BBBBBBBB']], [8, 10, ['SWWWWWWS', 'SWWWWWWS', 'SWWWWWWS', '.EE..EE.']], ...ARMS[arms],
    ], 0, dy).concat(extra);
  });
  const notebook = a => [[3, 14, ['BBBBBBB', 'BWWWWWB'.replace(a ? 'WW' : 'xx', 'kW')]], [a ? 6 : 8, 13, ['k']]];
  const bamboo = a => [[5, a ? 5 : 6, ['g', 'G', 'g', 'G', 'g']], [4, a ? 5 : 6, ['G']]];
  const glm = {
    side: () => ({
      idle: panda(),
      frames: {
        writeA: panda({ arms: 'write', extra: notebook(true) }), writeB: panda({ arms: 'write', eyes: 'shut', extra: notebook(false) }),
        eatA: panda({ arms: 'eat', extra: bamboo(true) }), eatB: panda({ arms: 'eat', eyes: 'happy', extra: bamboo(false) }),
        roll1: panda({ roll: true }), roll2: panda({ eyes: 'happy', arms: 'up', dy: -1 }),
        blink: panda({ eyes: 'shut' }),
      },
      timeline: [
        ...repeat([['writeA', 300], ['writeB', 300]], 7),
        ...repeat([['eatA', 400], ['eatB', 400]], 3), ['blink', 200],
        ['roll1', 600], ['roll2', 600], ['roll1', 600], ['roll2', 600],
        ...repeat([['writeA', 300], ['writeB', 300]], 2), ['blink', 200], ['writeA', 1400],
      ],
    }),
    front: () => ({
      idle: panda(),
      frames: { ahead: panda(), blink: panda({ eyes: 'shut' }), wave1: panda({ eyes: 'happy', arms: 'wave' }), wave2: panda({ eyes: 'happy', arms: 'up' }) },
      timeline: frontTimeline,
    }),
  };

  const FIGURES = { claude, codex, antigravity: gemini, deepseek, kimi, grok, glm };
  const builtFigures = new Map();
  function figureFor(provider, view) {
    const build = FIGURES[provider] && FIGURES[provider][view];
    if (!build) return null;
    const key = provider + ':' + view;
    let built = builtFigures.get(key);
    if (!built) {
      built = build();
      const total = built.timeline.reduce((n, [, ms]) => n + ms, 0);
      if (total !== LOOP) throw new Error('mascot ' + provider + ' ' + view + ' routine is ' + total + ' ms, not ' + LOOP);
      builtFigures.set(key, built);
    }
    return built;
  }
  // When each frame shows, as opacity keyframes over the loop (on at its start, off at its end).
  const keyframeCache = new WeakMap();
  function keyframesFor(timeline, key) {
    let byKey = keyframeCache.get(timeline);
    if (!byKey) {
      byKey = new Map();
      keyframeCache.set(timeline, byKey);
    }
    let frames = byKey.get(key);
    if (frames) return frames;
    frames = [{ offset: 0, opacity: 0 }];
    let t = 0;
    for (const [k, ms] of timeline) {
      if (k === key) frames.push({ offset: t / LOOP, opacity: 0 }, { offset: t / LOOP, opacity: 1 },
        { offset: (t + ms) / LOOP, opacity: 1 }, { offset: (t + ms) / LOOP, opacity: 0 });
      t += ms;
    }
    frames.push({ offset: 1, opacity: 0 });
    byKey.set(key, frames);
    return frames;
  }

  const calm = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // view: 'side' (at work, in the progress tree) or 'front' (the AI 助手 cards)
  function picture(provider, view = 'side') {
    const f = figureFor(provider, view);
    return f ? figureSvg(f, f.timeline, 'mascot-' + provider + ' view-' + view) : null;
  }

  function figureSvg(f, timeline, classes) {
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    pic.setAttribute('class', 'bird-pic mascot pixel ' + classes);
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    const keys = Object.keys(f.frames);
    pic.innerHTML = '<g class="idle">' + f.idle + '</g><g class="frames">'
      + keys.map(k => '<g class="frame" data-frame="' + k + '" opacity="0">' + f.frames[k] + '</g>').join('') + '</g>';
    const groups = [...pic.querySelectorAll('.frame')];
    if (calm()) {
      groups.find(g => g.dataset.frame === timeline[0][0]).setAttribute('opacity', '1');
    } else {
      const now = Date.now() % LOOP;
      for (const g of groups) {
        const animation = g.animate(keyframesFor(timeline, g.dataset.frame), { duration: LOOP, iterations: Infinity, easing: 'linear' });
        animation.currentTime = now;
      }
    }
    return pic;
  }

  // Stationary street sprites use the same pixel grid as the office team.
  const streetArt = {
    guard: ['...KKKK....','..BBBBBK...','.BBBBYBBK..','..KKKKKKKK.','...SSSSK...','...SKSSK...','....SSS....','..BBBBBB...','.BBBYWBBS..','.SBBBBBBS..','..KKYYKK...','...BB.BB...','...KK.KK...','..KKK.KKK..'],
    cleaner: ['...GGGG..........','..GGGYGG.........','..KKKKKK.........','...SSSSK.........','...SKSSK.........','....SSS..........','..GGGWG..........','.SGGGWGS.KK......','..GWWWWG..K......','..WWWWWW..GYYYYG.','...BB.BB..GWWWWG.','...BB.BB..GGGGGG.','..KKK.KKK..K..K..','...........K..K..'],
    board: ['..KKKKKKKKKKKK..','.BBBBBBBBBBBBBB.','KKKKKKKKKKKKKKKK','.BYYYYYYYYYYYYB.','.BYWWWWWYWWWWYB.','.BYWKKWWYWWKWYB.','.BYWWWWWYWKKWYB.','.BYYWWWYYWWWWYB.','.BYYYYYYYYYYYYB.','.KKKKKKKKKKKKKK.','...BK......BK...','...BK......BK...','...KK......KK...'],
    flag: ['.KK............','.KRRRRRRRRRRRR.','.KRRRRRRRRRRR..','.KRRRRRRRRRR...','.KRRRRRRRRRRR..','.KRRRRRRRRRRRR.','.KK............','.KK............','.KK............','.KK............','KKKK...........'],
  };
  const streetColors = { K:'#403c37', B:'var(--art-coat, #53637a)', G:'#688775', Y:'#d3ad72', W:'#f6ecd9', S:'#d7ae89', R:'#a45b42' };
  const streetPaths = new Map();
  function street(kind) {
    const rows = streetArt[kind], svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + Math.max(...rows.map(row => row.length)) + ' ' + rows.length);
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('shape-rendering', 'crispEdges');
    let paths = streetPaths.get(kind);
    if (!paths) {
      paths = {};
      for (let y = 0; y < rows.length; y++) {
        const row = rows[y];
        for (let x = 0; x < row.length;) {
          const start = x, ink = row[x++];
          while (x < row.length && row[x] === ink) x++;
          if (ink !== '.') (paths[ink] ??= []).push('M' + start + ' ' + y + 'H' + x + 'v1H' + start + 'z');
        }
      }
      paths = Object.entries(paths).map(([ink, cells]) => [streetColors[ink], cells.join('')]);
      streetPaths.set(kind, paths);
    }
    for (const [fill, d] of paths) {
      const shape = document.createElementNS(SVG,'path');
      shape.style.fill = fill; shape.setAttribute('d', d); svg.append(shape);
    }
    return svg;
  }
  // Construction worker on shell (unbuilt) floors: uses the assigned AI's own pixel figure wearing a yellow safety hat + hammer.
  const hardHat = (x, y, wide = true) => wide
    ? [[x + 1, y, ['YYYYY']], [x, y + 1, ['YYYYwYY']], [x, y + 2, ['YYYYYYYYY']]]
    : [[x + 1, y, ['YYYY']], [x, y + 1, ['YYwYY']], [x, y + 2, ['YYYYYY']]];
  const hammer = (x, y, down = false) => down
    ? [[x, y + 2, ['kkk']], [x + 1, y, ['R']], [x + 1, y + 1, ['R']], [x + 2, y + 3, ['Y.Y']]]
    : [[x - 1, y, ['kkk']], [x, y + 1, ['R']], [x, y + 2, ['R']], [x, y + 3, ['R']]];
  const blueprint = (x, y) => [[x, y, ['WWWW', 'WLLW', 'WWWW']]];

  function workerSpec(id) {
    if (id === 'codex') {
      return {
        idle: robot({ face: 'prompt', dy: 2, arms: 'down', extra: [...hardHat(7, 1), ...hammer(19, 7, false)] }),
        frames: {
          hammerA: robot({ face: 'prompt', dy: 2, arms: 'typeB', extra: [...hardHat(7, 1), ...hammer(19, 6, false)] }),
          hammerB: robot({ face: 'promptOff', dy: 2, legs: 'b', arms: 'typeA', extra: [...hardHat(7, 1), ...hammer(19, 9, true)] }),
          check: robot({ face: 'open', dy: 2, arms: 'down', extra: [...hardHat(7, 1), ...blueprint(18, 8)] }),
          blink: robot({ face: 'blink', dy: 2, arms: 'down', extra: [...hardHat(7, 1), ...blueprint(18, 8)] }),
        },
      };
    }
    if (id === 'antigravity') {
      const twinExtra = (down, plan) => [
        ...hardHat(3, 6, false), ...hardHat(13, 6, false),
        ...(plan ? blueprint(19, 9) : hammer(20, down ? 9 : 6, down)),
      ];
      return {
        idle: twins(A(3, 9, { armR: 'mid' }), Bt(13, 9, { armL: 'mid' }), twinExtra(false, false)),
        frames: {
          hammerA: twins(A(3, 9, { armL: 'up' }), Bt(13, 9, { armR: 'up' }), twinExtra(false, false)),
          hammerB: twins(A(3, 9, { eyes: 'happy', armR: 'up' }), Bt(13, 9, { eyes: 'happy', armL: 'up' }), twinExtra(true, false)),
          check: twins(A(3, 9, { armL: 'mid' }), Bt(13, 9, { armR: 'mid' }), twinExtra(false, true)),
          blink: twins(A(3, 9, { eyes: 'shut' }), Bt(13, 9, { eyes: 'shut' }), twinExtra(false, true)),
        },
      };
    }
    if (id === 'deepseek') {
      return {
        idle: whale({ dy: 1, extra: [...hardHat(9, 4), ...hammer(19, 7, false)] }),
        frames: {
          hammerA: whale({ dy: 1, fin: 'up', extra: [...hardHat(9, 4), ...hammer(19, 6, false)] }),
          hammerB: whale({ dy: 2, fin: 'down', eye: 'happy', extra: [...hardHat(9, 5), ...hammer(19, 9, true)] }),
          check: whale({ dy: 1, fin: 'mid', extra: [...hardHat(9, 4), ...blueprint(19, 9)] }),
          blink: whale({ dy: 1, eye: 'shut', extra: [...hardHat(9, 4), ...blueprint(19, 9)] }),
        },
      };
    }
    if (id === 'kimi') {
      return {
        idle: moonKid({ dy: 1, arms: 'down', extra: [...hardHat(6, 1), ...hammer(18, 7, false)] }),
        frames: {
          hammerA: moonKid({ dy: 1, arms: 'read', extra: [...hardHat(6, 1), ...hammer(18, 6, false)] }),
          hammerB: moonKid({ dy: 2, arms: 'down', eyes: 'happy', extra: [...hardHat(6, 2), ...hammer(18, 9, true)] }),
          check: moonKid({ dy: 1, arms: 'read', glow: true, extra: [...hardHat(6, 1), ...blueprint(17, 9)] }),
          blink: moonKid({ dy: 1, eyes: 'shut', extra: [...hardHat(6, 1), ...blueprint(17, 9)] }),
        },
      };
    }
    if (id === 'grok') {
      return {
        idle: owl({ wings: 'down', extra: [...hardHat(6, 1), ...hammer(18, 7, false)] }),
        frames: {
          hammerA: owl({ wings: 'up', extra: [...hardHat(6, 1), ...hammer(18, 6, false)] }),
          hammerB: owl({ wings: 'flap', dy: 1, extra: [...hardHat(6, 2), ...hammer(18, 9, true)] }),
          check: owl({ eyes: 'big', extra: [...hardHat(6, 1), ...blueprint(17, 9)] }),
          blink: owl({ eyes: 'shut', extra: [...hardHat(6, 1), ...blueprint(17, 9)] }),
        },
      };
    }
    if (id === 'glm') {
      return {
        idle: panda({ dy: 1, arms: 'down', extra: [...hardHat(7, 0), ...hammer(18, 7, false)] }),
        frames: {
          hammerA: panda({ dy: 1, arms: 'write', extra: [...hardHat(7, 0), ...hammer(18, 6, false)] }),
          hammerB: panda({ dy: 2, arms: 'down', eyes: 'happy', extra: [...hardHat(7, 1), ...hammer(18, 9, true)] }),
          check: panda({ dy: 1, arms: 'write', extra: [...hardHat(7, 0), ...blueprint(18, 9)] }),
          blink: panda({ dy: 1, eyes: 'shut', extra: [...hardHat(7, 0), ...blueprint(18, 9)] }),
        },
      };
    }
    // claude (default)
    return {
      idle: critter({ extra: [...hardHat(5, 3), ...hammer(17, 7, false)] }),
      frames: {
        hammerA: critter({ extra: [...hardHat(5, 3), ...hammer(17, 6, false), ...armUp] }),
        hammerB: critter({ legs: 'b', eyes: 'happy', extra: [...hardHat(5, 3), ...hammer(17, 9, true), ...px([15, 9], [16, 10])] }),
        check: critter({ eyes: 'up', extra: [...hardHat(5, 3), ...blueprint(16, 9)] }),
        blink: critter({ eyes: 'shut', extra: [...hardHat(5, 3), ...blueprint(16, 9)] }),
      },
    };
  }
  const builderTimeline = [
    ...repeat([['hammerA', 300], ['hammerB', 300]], 10),
    ['check', 1800], ['blink', 200], ['check', 1000],
    ...repeat([['hammerA', 300], ['hammerB', 300]], 5),
  ];

  const workers = new Map();
  function worker(provider = 'claude') {
    const id = FIGURES[provider] ? provider : 'claude';
    if (!workers.has(id)) workers.set(id, workerSpec(id));
    return figureSvg(workers.get(id), builderTimeline, 'mascot-worker mascot-' + id);
  }

  // Scenario role pixel sprite: preserves our established AI mascot figures (claude/codex/antigravity/deepseek/kimi/grok/glm)
  // while tagging the sprite with its functional role class for multi-scenario floors.
  const ROLE_KINDS = new Set(['designer', 'dev', 'tester', 'security', 'writer', 'surveyor', 'ops', 'planner', 'researcher']);
  function role(kind = 'dev', working = true, provider = 'claude') {
    const id = FIGURES[provider] ? provider : 'claude';
    const roleKind = ROLE_KINDS.has(kind) ? kind : 'dev';
    const pic = picture(id, working ? 'side' : 'front') || picture('claude', 'front');
    pic.setAttribute('class', 'bird-pic mascot pixel mascot-' + id + ' mascot-role mascot-role-' + roleKind);
    return pic;
  }

  window.Mascots = Object.freeze({ picture, street, worker, role });
})();
