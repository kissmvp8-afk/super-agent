'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pictureOf } = require('../src/preview');

test('a hidden window that never gives its picture fails in time, so the caller can try again', async () => {
  await assert.rejects(pictureOf({ webContents: { capturePage: () => new Promise(() => {}) } }, 20), /截图超时/);
  assert.equal(await pictureOf({ webContents: { capturePage: async () => 'png' } }, 20), 'png');
});
