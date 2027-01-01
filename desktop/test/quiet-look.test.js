'use strict';
// 克制、自然（2027-01，用户：「整个页面看起来克制自然而不像 ai 粗制滥造」）: what was taken off the page stays off it. One hairline, one face for
// the words, no washes, no coloured bar down the side of a card, no glow, and in one place at most one thing that keeps moving.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'src', 'renderer');
const read = f => fs.readFileSync(path.join(DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// home-sky.css is not loaded; fonts.css and tokens.css are where the faces are named
const sheets = fs.readdirSync(DIR).filter(f => f.endsWith('.css') && !['home-sky.css', 'fonts.css'].includes(f));
const rules = f => [...read(f).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body, at: f + ' ' + sel.trim().replace(/\s+/g, ' ').slice(0, 80) }));
const all = sheets.flatMap(rules);

test('the Song face is for what is set as a book: the paper, the covers of the works, the samples in Memory', () => {
  const on = all.filter(r => /(?:^|[;\s])font(?:-family)?:[^;]*(?:--font-serif|--serif)/.test(r.body) && !/^(tokens|style|pages)\.css/.test(r.at));
  assert.deepEqual(on.filter(r => !/\.pap-sheet|\.mem-(sample|paper)|\.is-(shot|scroll|paper|book|curve)/.test(r.sel)).map(r => r.at), []);
});

test('no title is spaced out letter by letter', () => {
  const wide = all.filter(r => { const v = r.body.match(/letter-spacing:\s*(\.?\d[\d.]*)(em|px)/); return v && parseFloat(v[1]) > 0; });
  assert.deepEqual(wide.filter(r => !/\.pap-sheet|\.mem-paper|\.is-book|\.phone-code/.test(r.sel)).map(r => r.at), []);
});

test('a card has one hairline round it, not a coloured bar down its side', () => {
  const bars = all.filter(r => /border-left:\s*[2-9][\d.]*px solid|box-shadow:[^;]*inset [2-9]px 0 0/.test(r.body));
  assert.deepEqual(bars.filter(r => !/\.code-line|\.an-due|\.sl-proj-stage/.test(r.sel)).map(r => r.at), []);   // a marked line of code, the cursor on a curve, the dark load card
});

test('the page has no washes and cards have no shadow: only what floats over it does', () => {
  const css = read('tokens.css');
  for (const m of css.matchAll(/--accent-grad:\s*([^;]+);/g)) assert.match(m[1], /^linear-gradient\((var\(--[\w-]+\)), \1\)$/, 'one colour all the way');
  for (const name of ['--shadow-1', '--rim']) for (const m of css.matchAll(new RegExp(name + ':\\s*([^;]+);', 'g'))) assert.match(m[1], /^0 0 transparent$/);
  assert.match(fs.readFileSync(path.join(DIR, 'chat-surface.css'), 'utf8'), /--chat-backdrop:\s*none/);
});

test('words that wait do not shimmer beside a sign that already moves', () => {
  const shine = all.filter(r => /background-clip:\s*text/.test(r.body));
  assert.deepEqual(shine.filter(r => !/\.drafting > \.hub-msg-text:empty/.test(r.sel)).map(r => r.at), []);   // the empty bubble has nothing else
});
