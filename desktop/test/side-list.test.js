'use strict';
// The left panel (side-list.js, 2026-12-28 「甲 目录」): what it says about a project, and that its colours and type stay inside it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { sum, at } = require('../src/renderer/side-list.js');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8');

test('how much is done is one plain sentence, and nothing when there is nothing to count', () => {
  assert.equal(sum({ done: 2, total: 5, when: '预计后天中午' }), '做了 2 件，共 5 件，预计后天中午');
  assert.equal(sum({ done: 0, total: 1, when: '' }), '做了 0 件，共 1 件');
  assert.equal(sum({ done: 0, total: 0, when: '预计周三' }), '预计周三');
  assert.equal(sum({ done: 0, total: 0, when: '' }), '');
});

test('the floor it is on: the one that waits for you, else the first that is not done', () => {
  assert.equal(at([{ state: 'done' }, { state: 'now' }, { state: 'ask' }]), 2);
  assert.equal(at([{ state: 'done' }, { state: 'now' }, { state: 'todo' }]), 1);
  assert.equal(at([{ state: 'done' }]), -1);
  assert.equal(at([]), -1);
});

test('the new colours and typeface are set on the left panel only', () => {
  const css = read('side-list.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/--(?:text|panel|accent|line|gold|soft|muted|font-sans|font-serif):/.test(m[2])) assert.equal(m[1].trim(), '.side-left');
});
