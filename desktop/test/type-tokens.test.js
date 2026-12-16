'use strict';
// One type scale, a few corners, one set of icons (2026-12-11, 简洁不简陋): sizes and corners live in tokens.css, the icons in the
// sprite at the top of index.html. The stylesheets do not write their own font sizes or larger corners, so the page cannot drift
// back to twenty-seven sizes and eighteen radii one small rule at a time.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');
const sheets = () => fs.readdirSync(path.join(SRC, 'renderer')).filter(f => f.endsWith('.css') && f !== 'tokens.css');
const stripVars = s => { for (let i = 0; i < 3; i++) s = s.replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, ''); return s; };
// the little city drawing on the home page keeps its own tiny lettering
const DRAWING = /\.city-flag\b/;

test('the type scale is five sizes and a badge size, none under 11px', () => {
  const css = read('renderer/tokens.css');
  const px = name => parseFloat((css.match(new RegExp(name + ':\\s*([\\d.]+)px')) || [])[1]);
  assert.deepEqual(['--fs-2xs', '--fs-xs', '--fs-s', '--fs-m', '--fs-l', '--fs-hero'].map(px), [11, 12, 13, 15, 18, 28]);
});

test('stylesheets take every font size from the tokens', () => {
  const bad = [];
  for (const file of sheets()) read('renderer/' + file).split('\n').forEach((line, i) => {
    if (DRAWING.test(line)) return;
    const bare = stripVars(line);
    if (/font-size:\s*\d*\.?\d+(px|rem)\b/.test(bare) || /font:\s*(bold\s+|\d{3}\s+)?\d*\.?\d+(px|rem)\b/.test(bare) || /font-size:\s*clamp\(/.test(bare))
      bad.push(file + ':' + (i + 1));
  });
  assert.deepEqual(bad, []);
});

test('corners come from the tokens; only bars, ticks and drawings keep a small literal one', () => {
  const bad = [];
  for (const file of sheets()) read('renderer/' + file).split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/border-radius:\s*([^;}]+)/g)) {
      for (const v of stripVars(m[1]).matchAll(/(?<![\w.-])(\d*\.?\d+)px/g)) if (+v[1] > 5 && +v[1] < 999) bad.push(file + ':' + (i + 1) + ' ' + v[0]);
    }
  });
  assert.deepEqual(bad, []);
});

test('the phone page defines every size, corner and shared semantic token the shared drawings use', () => {
  const page = read('mobile/index.html');
  const shared = [...page.matchAll(/href="([\w-]+\.css)"/g)].map(m => m[1]).filter(f => f !== 'style.css');
  const phone = read('mobile/style.css');
  const missing = [];
  for (const file of shared) {
    if (!fs.existsSync(path.join(SRC, 'renderer', file))) continue;
    for (const m of read('renderer/' + file).matchAll(/var\((--(?:fs|r)-[\w-]+|--gold|--font-mono|--glass-strong)\b/g))
      if (!new RegExp(m[1] + ':').test(phone) && !missing.includes(file + ' ' + m[1])) missing.push(file + ' ' + m[1]);
  }
  assert.deepEqual(missing, []);
});

test('icon buttons draw line icons, and every icon asked for is in the sprite', () => {
  const html = read('renderer/index.html').replace(/<!--[\s\S]*?-->/g, '');
  const symbols = new Set([...html.matchAll(/<symbol id="i-([\w-]+)"/g)].map(m => m[1]));
  for (const m of html.matchAll(/<use href="#i-([\w-]+)"/g)) assert.ok(symbols.has(m[1]), 'index.html uses a missing icon: ' + m[1]);
  for (const file of fs.readdirSync(path.join(SRC, 'renderer')).filter(f => f.endsWith('.js'))) {
    for (const m of read('renderer/' + file).matchAll(/\b(?:Icon|ico|IconButton)\('([\w-]+)'/g)) assert.ok(symbols.has(m[1]), file + ' asks for a missing icon: ' + m[1]);
  }
  // a button whose whole label is a typed glyph
  const glyphButtons = [...html.matchAll(/<button\b[^>]*>\s*([☰«»＋↑↓×])\s*<\/button>/g)].map(m => m[0].slice(0, 80));
  assert.deepEqual(glyphButtons, []);
  const icons = read('renderer/icons.js');
  assert.match(icons, /window\.Icon = Icon/);
  assert.ok(html.indexOf('src="icons.js"') > 0 && html.indexOf('src="icons.js"') < html.indexOf('src="app.js"'), 'icons.js loads before app.js');
});
