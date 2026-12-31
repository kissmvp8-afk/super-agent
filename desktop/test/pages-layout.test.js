'use strict';
// 整页的共用版式（pages.css，2026-12-31）：设置的目录和页面同一个次序，整页同一副架子，聚焦和三框不受影响。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '../src/renderer');
const read = name => fs.readFileSync(path.join(DIR, name), 'utf8');
const html = read('index.html');

test('设置：目录怎么排，页面就怎么排，一栏到底', () => {
  const nav = html.slice(html.indexOf('<nav class="cr-nav"'), html.indexOf('<button id="settings-close"'));
  const directory = [...nav.matchAll(/data-to="([\w-]+)"/g)].map(m => m[1]);
  const page = [...html.matchAll(/<section id="([\w-]+)" class="cr-sec"/g)].map(m => m[1]);
  assert.ok(directory.length >= 8);
  assert.deepEqual(page, directory);
  assert.ok(!html.includes('cr-col'));
});

test('作品、Memory、负载用同一副架子，标题只在 pages.css 定一次', () => {
  const pages = read('pages.css');
  for (const v of ['--page-x', '--page-w', '--page-top']) {
    assert.ok(pages.includes(v + ':'), v);
    for (const file of ['works-page.css', 'memory-page.css', 'server-load.css']) assert.ok(read(file).includes('var(' + v + ')'), file + ' ' + v);
  }
  assert.match(pages, /:is\(\.wk-head, \.mem-head, \.sload-head\) h2/);
  for (const [file, head] of [['works-page.css', '.wk-head h2'], ['memory-page.css', '.mem-head h2'], ['server-load.css', '.sload-head h2']]) assert.ok(!read(file).includes(head), file);
});

test('共用版式不碰聚焦和三框，也不进手机', () => {
  const rules = read('pages.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /#chat|\.is-three-pane|\.composer|#ws-|\.wp-pane|\.ap-pane|#board-/);
  assert.ok(!fs.readFileSync(path.join(DIR, '../phone.js'), 'utf8').includes('pages.css'));
});
