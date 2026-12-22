'use strict';
// Dark mode is black (2026-12-22 用户：「dark模式的背景颜色改为黑色吧」「不要用蓝色」): the page is #000 on the computer and the phone,
// and nothing in dark mode is blue, small things included (用户在卡片上选了「全部换掉」): not a colour written for dark mode, and not a
// fixed colour in the scripts (an AI's colour, a pixel drawing), which goes through a variable that tokens.css turns warm at night.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const read = name => fs.readFileSync(path.join(SRC, name), 'utf8');
const sheets = ['renderer', 'mobile'].flatMap(dir => fs.readdirSync(path.join(SRC, dir)).filter(f => f.endsWith('.css')).map(f => dir + '/' + f));

/** The bodies of the sheet's dark-mode blocks. */
function darkBlocks(css) {
  const out = [];
  for (const m of css.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{/g)) {
    let depth = 1, i = m.index + m[0].length;
    const from = i;
    for (; depth && i < css.length; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
    out.push(css.slice(from, i - 1));
  }
  return out;
}
function colours(css) {
  return [...css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*(\d+)[, ]+(\d+)[, ]+(\d+)/gi)].map(m => {
    const hex = m[1] && (m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1]);
    return { text: m[0], rgb: hex ? [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)) : [m[2], m[3], m[4]].map(Number) };
  });
}
const blue = ({ rgb: [r, g, b] }) => b >= g && b > r + 2;

test('the page is black in dark mode, on the computer and on the phone', () => {
  for (const file of ['renderer/tokens.css', 'mobile/style.css']) assert.match(darkBlocks(read(file))[0], /--bg: #000000;/, file);
  assert.match(read('mobile/index.html'), /content="#000000" media="\(prefers-color-scheme: dark\)"/);
  assert.match(read('main.js'), /shouldUseDarkColors \? '#000000'/);
});

test('no colour written for dark mode is blue', () => {
  assert.ok(['#121722', '#0a84ff', '#5e5ce6'].every(c => blue(colours(c)[0])) && !blue(colours('#141414')[0]));   // the old ones would be caught
  const found = sheets.flatMap(file => darkBlocks(read(file)).flatMap(colours).filter(blue).map(c => file + ' ' + c.text));
  assert.deepEqual(found, []);
});

test('the blues of the AIs and the pixel drawings have a night colour', () => {
  const night = darkBlocks(read('renderer/tokens.css'))[0];
  for (const file of ['app.js', 'building.js', 'floors.js', 'office.js', 'mascots.js', 'building.css', 'water.css'].map(f => 'renderer/' + f)) {
    const text = read(file);
    for (const [, name] of text.matchAll(/var\((--(?:ai|art)-[\w-]+), #/g)) assert.ok(night.includes(name + ':'), file + ' ' + name);
    if (file.endsWith('.js')) assert.deepEqual(colours(text.replace(/var\(--[\w-]+, #\w+\)/g, '')).filter(blue).map(c => c.text), [], file);
  }
});

test('the box you write a design pin in follows the page, not the browser\'s white', () => {
  const rule = read('renderer/stage.css').match(/\.dw-pin-editor textarea \{([^}]*)\}/)[1];
  assert.match(rule, /background: var\(--bg\)/);
  assert.match(rule, /color: var\(--text\)/);
});
