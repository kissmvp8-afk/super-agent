'use strict';
// 装饰层（decor.js / decor.css）：门牌由名字决定且稳定；六种图案都会出现；样式里只有内嵌图，不连外网；动画在减少动态效果下停住。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Decor = require('../src/renderer/decor.js');

const dir = path.join(__dirname, '../src/renderer');
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');

test('the same project name always gets the same tile', () => {
  for (const name of ['记账小工具', 'tita 训练', 'super-agent', '']) {
    assert.equal(Decor.hash(name), Decor.hash(name));
    assert.equal(Decor.motif(name), Decor.motif(name));
    assert.ok(Decor.pool(name) >= 1 && Decor.pool(name) <= 4);
  }
  assert.notEqual(Decor.hash('记账小工具'), Decor.hash('记账小工具2'));
});

test('every motif turns up across ordinary names and draws inside its 24×24 square', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(Decor.motif('项目 ' + i));
  assert.deepEqual([...seen].sort(), [...Decor.MOTIFS].sort());
  for (const kind of Decor.MOTIFS) {
    const parts = Decor.shapes(kind, Decor.hash(kind));
    assert.ok(parts.length > 0, kind);
    for (const [tag, attrs] of parts) {
      assert.ok(['rect', 'path', 'circle'].includes(tag), kind + ' ' + tag);
      for (const k of ['x', 'y', 'cx', 'cy']) if (k in attrs) assert.ok(attrs[k] >= 0 && attrs[k] <= 24, `${kind} ${k}=${attrs[k]}`);
    }
  }
});

test('decor.css draws only with inline pictures and stops its motion when asked to', () => {
  const css = read('decor.css');
  const urls = css.match(/url\([^)]*\)/g) || [];
  assert.ok(urls.length > 0);
  for (const u of urls) assert.match(u, /^url\("data:image\/svg\+xml,/, u.slice(0, 60));
  // the moving picture (the lit windows) has a still one under prefers-reduced-motion
  assert.match(css, /repeatCount(=|%3D)("|%22)indefinite/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('the page loads decor.js before app.js and links decor.css', () => {
  const html = read('index.html');
  const at = f => html.indexOf(`<script src="${f}"></script>`);
  assert.ok(at('decor.js') > 0 && at('decor.js') < at('app.js'));
  assert.ok(html.includes('<link rel="stylesheet" href="decor.css">'));
});
