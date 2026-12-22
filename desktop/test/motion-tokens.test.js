'use strict';
// One motion language (2026-12-11): the times and curves live in tokens.css (the phone page carries the same values), scripts read
// them through renderer/motion.js, and the stylesheets do not write their own milliseconds and curves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');
const motionVars = css => {
  const out = {};
  for (const m of css.matchAll(/(--(?:ease[\w-]*|motion-[\w-]+|stagger)):\s*([^;]+);/g)) if (!(m[1] in out)) out[m[1]] = m[2].trim();
  return out;
};

test('the phone page moves on the same times and curves as the computer', () => {
  const desk = motionVars(read('renderer/tokens.css')), phone = motionVars(read('mobile/style.css'));
  for (const name of ['--ease', '--ease-out', '--ease-in', '--ease-flow', '--ease-spring', '--motion-press', '--motion-fast', '--motion-base',
    '--motion-slow', '--motion-exit', '--motion-tide', '--stagger']) {
    assert.ok(desk[name], name + ' on the computer');
    assert.equal(phone[name], desk[name], name + ' differs on the phone');
  }
});

test('leaving is quicker than arriving, and arrivals glide instead of snapping', () => {
  const v = motionVars(read('renderer/tokens.css'));
  const ms = name => parseFloat(v[name]) * (/ms$/.test(v[name]) ? 1 : 1000);
  assert.ok(ms('--motion-press') < ms('--motion-fast') && ms('--motion-fast') < ms('--motion-base') && ms('--motion-base') < ms('--motion-slow'));
  const ratio = ms('--motion-slow') / ms('--motion-exit');
  assert.ok(ratio >= 1.3 && ratio <= 1.7, 'arrive : leave = ' + ratio.toFixed(2));
  assert.ok(ms('--motion-slow') <= 400, 'a page or drawer arrives within 400ms');
  // how far an arrival has got after a fifth of its time: the old curve was at 75% (it read as a snap)
  const [x1, y1, x2, y2] = v['--ease-out'].match(/[\d.]+/g).map(Number);
  let lo = 0, hi = 1, s = 0;
  for (let i = 0; i < 60; i++) { s = (lo + hi) / 2; const x = 3 * (1 - s) ** 2 * s * x1 + 3 * (1 - s) * s * s * x2 + s ** 3; if (x < .2) lo = s; else hi = s; }
  const y = 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s * s * y2 + s ** 3;
  assert.ok(y < .6, 'ease-out is ' + Math.round(y * 100) + '% done after a fifth of its time');
});

test('stylesheets take their times and curves from the tokens', () => {
  const dirs = ['renderer', 'mobile'];
  const bad = [];
  for (const dir of dirs) for (const file of fs.readdirSync(path.join(SRC, dir)).filter(f => f.endsWith('.css'))) {
    if (file === 'tokens.css') continue;
    const lines = read(dir + '/' + file).split('\n');
    lines.forEach((line, i) => {
      if (/^\s*--/.test(line) && file === 'style.css' && dir === 'mobile') return;   // the phone page's own token block
      // a written-out time followed by a written-out curve, outside a var(..., fallback)
      const bare = line.replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, '');
      if (/\b\d*\.?\d+m?s\s+(cubic-bezier\(|ease\b|ease-in\b|ease-out\b|ease-in-out\b)/.test(bare)) bad.push(dir + '/' + file + ':' + (i + 1));
    });
  }
  assert.deepEqual(bad, []);
});

test('motion.js reads the tokens and falls back to the same defaults', () => {
  const props = { '--motion-slow': ' 400ms', '--motion-tide': '2.4s', '--ease-out': 'cubic-bezier(.33, 1, .68, 1)', '--stagger': '40ms' };
  const window = {};
  const context = { window, document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: n => props[n] || '' }),
    matchMedia: q => ({ matches: q.includes('reduce') && context.calm, addEventListener() {} }), CSS: { supports: () => true }, calm: false };
  require('node:vm').runInNewContext(read('renderer/motion.js'), context);
  const M = window.Motion;
  assert.equal(M.ms('slow'), 400);
  assert.equal(M.ms('slow', 1.1), 440);
  assert.equal(M.ms('tide'), 2400);
  assert.equal(M.ms('stagger'), 40);
  assert.equal(M.ms('base'), 280, 'missing token: the default');
  assert.equal(M.ease('out'), 'cubic-bezier(.33, 1, .68, 1)');
  assert.equal(M.ease('in'), 'cubic-bezier(.4, 0, .8, .4)', 'missing token: the default');
  assert.equal(M.ease('cubic-bezier(0, 0, 1, 1)'), 'cubic-bezier(0, 0, 1, 1)');
  let asked = null;
  const el = { animate: (frames, o) => (asked = o) };
  M.animate(el, [], { duration: 'slow', delay: 'stagger', easing: 'out' });
  assert.deepEqual({ ...asked }, { duration: 400, delay: 40, easing: 'cubic-bezier(.33, 1, .68, 1)' });
  context.calm = true;
  asked = null;
  assert.equal(M.animate(el, [], { duration: 'slow' }), null, 'nothing moves when the system asks for less motion');
  assert.equal(asked, null);
});

test('both pages load motion.js before the scripts that use it, and the phone may fetch it', () => {
  for (const page of ['renderer/index.html', 'mobile/index.html']) {
    const html = read(page);
    const at = html.indexOf('<script src="motion.js">');
    assert.ok(at > 0, page);
    const users = page.startsWith('mobile') ? ['report-blocks.js', 'tower.js', 'app.js'] : ['building.js', 'neighborhood.js', 'app.js'];   // 手机只剩白板和聊天（2026-12-18）
    for (const user of users) assert.ok(html.indexOf('<script src="' + user + '">') > at, user + ' after motion.js in ' + page);
  }
  assert.match(read('phone.js'), /'\.\.\/renderer\/motion\.js'/);
  // the phone's sheet, card unfold and request page ask motion.js for their times instead of writing them out
  assert.doesNotMatch(read('renderer/app.js'), /cubic-bezier\(\.16, 1, \.3, 1\)/, 'renderer/app.js writes its own curve');
  for (const name of ['SHEET_EASE = Motion.ease', 'MORPH_MS = Motion.ms', 'EASE_OUT = Motion.ease']) assert.ok(read('mobile/app.js').includes(name), name);
});

test('with reduced motion the stylesheets switch every animation and transition off', () => {
  for (const file of ['renderer/motion.css', 'mobile/style.css']) {
    assert.match(read(file), /prefers-reduced-motion: reduce\)\s*\{\s*\*, \*::before, \*::after[^{]*\{\s*animation: none !important; transition: none !important;/, file);
  }
});
