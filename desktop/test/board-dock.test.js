'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { needsDock } = require('../src/renderer/board-dock.js');

test('输入框伸到右下角按钮那一竖条里，按钮就收到顶栏', () => {
  assert.equal(needsDock([{ left: 320, right: 1079 }], 1120), true);    // 首页，默认窗口
  assert.equal(needsDock([{ left: 296, right: 1068 }], 1120), true);    // 聊天室，右边没有侧栏
});

test('旁边放得下就留在右下角；没显示的输入框不算', () => {
  assert.equal(needsDock([{ left: 80, right: 738 }], 1120), false);     // 聊天室，右边开着侧栏
  assert.equal(needsDock([{ left: 420, right: 1240 }], 1440), false);
  assert.equal(needsDock([{ left: 0, right: 0 }], 60), false);
  assert.equal(needsDock([], 1120), false);
});
