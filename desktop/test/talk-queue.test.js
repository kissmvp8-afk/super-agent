'use strict';
// 插话（renderer/talk-queue.js）：总管还在想时接着说的话排队、一句不丢、按顺序发；还没发的能撤回；出错也继续往下走。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { make } = require('../src/renderer/talk-queue');

const tick = () => new Promise(r => setImmediate(r));

test('后来的话排队，上一句答完按顺序发，一句不丢', async () => {
  const sent = [];
  const gates = [];
  const q = make(item => { sent.push(item); return new Promise(r => gates.push(r)); });
  q.push('a');
  assert.deepStrictEqual(sent, ['a']);
  assert.ok(q.busy());
  q.push('b'); q.push('c');
  assert.deepStrictEqual(q.waiting().map(e => e.item), ['b', 'c']);
  assert.strictEqual(q.current(), 'a');
  gates[0](); await tick();
  assert.deepStrictEqual(sent, ['a', 'b']);
  gates[1](); await tick();
  gates[2](); await tick();
  assert.deepStrictEqual(sent, ['a', 'b', 'c']);
  assert.ok(!q.busy());
  assert.strictEqual(q.waiting().length, 0);
});

test('还没发出去的可以撤回；出错不卡住后面的', async () => {
  const sent = [];
  let changes = 0;
  const q = make(async item => { sent.push(item); await tick(); if (item === 'a') throw new Error('x'); }, () => { changes++; });
  q.push('a');
  const b = q.push('b');
  q.push('c');
  assert.strictEqual(q.drop(b), 'b');
  assert.strictEqual(q.drop(b), null);
  for (let i = 0; i < 6; i++) await tick();
  assert.deepStrictEqual(sent, ['a', 'c']);
  assert.ok(changes > 0);
});

test('排队、开始处理沿用同一个编号，不同队列不会把新消息当作旧气泡', async () => {
  const sent = [], finish = [];
  const q = make((item, id) => { sent.push({ item, id }); return new Promise(r => finish.push(r)); });
  const first = q.push('first'), second = q.push('second');
  assert.deepStrictEqual(q.currentEntry(), { id: first, item: 'first' });
  assert.strictEqual(q.waiting()[0].id, second);
  finish[0](); await tick();
  assert.deepStrictEqual(q.currentEntry(), { id: second, item: 'second' });
  assert.deepStrictEqual(sent.map(x => x.id), [first, second]);
  finish[1](); await tick();
  assert.strictEqual(q.currentEntry(), null);
  const another = make(async () => {});
  assert.notStrictEqual(another.push('first'), first);
  await tick();
});

test('页面载入了 talk-queue.js，两处总管对话都走排队', () => {
  const src = p => fs.readFileSync(path.join(__dirname, '../src/renderer', p), 'utf8');
  assert.match(src('index.html'), /talk-queue\.js/);
  const app = src('app.js');
  assert.match(app, /homeQueue = window\.TalkQueue\.make/);
  assert.match(app, /projectQueue = window\.TalkQueue\.make/);
  assert.doesNotMatch(app, /if \(thinking \|\| !text\) return;/);   // 不再在想的时候直接吞掉
});
