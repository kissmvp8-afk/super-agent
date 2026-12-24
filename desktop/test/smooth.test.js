'use strict';
// What keeps the page's motion smooth (2026-12-23). The browser keeps one shared list of what a :has() rule may change: a single rule
// ending in 「> *」 makes every line added anywhere in the window restyle all of it, in the middle of whatever is moving.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const RENDERER = path.join(__dirname, '..', 'src', 'renderer');
const { addUsualFolders } = require('../src/shell-env');

// split on a separator that is not inside brackets
function parts(text, sep) {
  const out = ['']; let depth = 0;
  for (const c of text) {
    if ('(['.includes(c)) depth++;
    if (')]'.includes(c)) depth--;
    if (!depth && sep.test(c)) out.push(''); else out[out.length - 1] += c;
  }
  return out.map(s => s.trim()).filter(Boolean);
}
const named = compound => /[.#][\w-]|^[a-z]|\[/i.test(compound.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')) || /:is\(\s*[.#\w]/.test(compound);
// the selectors where :has() decides about something further on that has no name of its own
function loose(css) {
  const bad = [];
  for (const [, prelude] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
    if (prelude.trim().startsWith('@') || !prelude.includes(':has(')) continue;
    for (const one of parts(prelude, /,/)) {
      const steps = parts(one, /[\s>+~]/);
      if (steps.slice(0, -1).some(s => s.includes(':has(')) && !named(steps.at(-1))) bad.push(one);
    }
  }
  return bad;
}

test('no :has() rule reaches just anything', () => {
  assert.deepEqual(loose('#a:has(> b:not([hidden])) > * { x: y }'), ['#a:has(> b:not([hidden])) > *']);
  assert.deepEqual(loose('.a:has(.b) :is(.c, #d), .a:has(.b) .c::before, .a:has(.b) { x: y } .a > * { x: y }'), []);
  for (const f of fs.readdirSync(RENDERER).filter(f => f.endsWith('.css'))) assert.deepEqual(loose(fs.readFileSync(path.join(RENDERER, f), 'utf8')), [], f);
});

test('no colour everything inherits comes and goes with the page shown', () => {
  const css = fs.readFileSync(path.join(RENDERER, 'chat-surface.css'), 'utf8');
  const rule = css.match(/\.shell > main:has\([^{]*\{([^}]*)\}/);
  assert.ok(rule);
  assert.ok(!/--[\w-]+\s*:/.test(rule[1]));
});

test('the usual install folders are there before the login shell has answered', { skip: process.platform === 'win32' }, t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usual-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const env = { PATH: '/usr/bin:/bin' };
  addUsualFolders({ env, home });
  const list = env.PATH.split(':');
  assert.ok(list.includes(bin) && list.includes('/usr/bin'));
  addUsualFolders({ env, home });
  assert.equal(env.PATH, list.join(':'), 'asked twice, nothing doubles');
});

test('a running clock is not a change to animate; a new number or word still is', () => {
  const window = {};
  new Function('window', fs.readFileSync(path.join(RENDERER, 'redraw.js'), 'utf8'))(window);
  const { ticked } = window.Settle;
  for (const [was, now] of [['12 秒', '13 秒'], ['59 秒', '1 分'], ['1 分 59 秒', '2 分'], ['2 分', '2 分 1 秒'], ['1分59秒', '2分'], ['59 分 59 秒', '1 小时'], ['已用 9 秒', '已用 10 秒'],
    ['已耗时 00:09 · 最近输出 2 秒前', '已耗时 00:10 · 最近输出 3 秒前']]) assert.equal(ticked(was, now), true, was + ' → ' + now);
  for (const [was, now] of [['12', '13'], ['1.2 万', '1.3 万'], ['72 分', '75 分'], ['13 秒', '好了'], ['正在做', '1 秒'], ['写 12 秒', '查 1 秒'], ['—', '0 秒']]) assert.equal(ticked(was, now), false, was + ' → ' + now);
});
