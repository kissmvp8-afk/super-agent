'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const browserAgent = require('../src/browser-agent');
const floorTalk = require('../src/floor-talk');
const coordinator = require('../src/coordinator');

test('browserAgent.runTask passes handoff context and current page state when switching models', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-browser-handoff-'));
  const seenPrompts = [];
  try {
    const res = await browserAgent.runTask({
      task: '查询最新价格并记录',
      folder: dir,
      usable: () => true,
      browser: {},
      getState: () => ({ url: 'https://example.com/pricing', title: 'Pricing Page' }),
      run: async (provider, prompt) => {
        seenPrompts.push({ provider, prompt });
        if (seenPrompts.length === 1) throw new Error('DOM 点击超时');
        return { output: '【汇报】已查到价格为 $29/月。【/汇报】' };
      },
    });
    assert.equal(seenPrompts.length, 2);
    assert.match(seenPrompts[1].prompt, /【接棒交接（重要）】/);
    assert.match(seenPrompts[1].prompt, /Pricing Page \| https:\/\/example\.com\/pricing/);
    assert.match(seenPrompts[1].prompt, /DOM 点击超时/);
    assert.match(res.report, /\$29\/月/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('browserAgent.reportOf preserves detailed reports up to 1200 characters', () => {
  const longText = 'A'.repeat(900);
  const report = browserAgent.reportOf('【汇报】' + longText + '【/汇报】');
  assert.equal(report.length, 900);
});

test('floorTalk.parseFloorOutput keeps extraSuggestions instead of silently dropping them', () => {
  const out = coordinator.COORD_START + '\n' + JSON.stringify({
    action: 'propose',
    reply: '我整理了两条建议',
    suggestions: [
      { title: '第一条', text: '先补齐单元测试', mode: 'plan', reason: '基础验证' },
      { title: '第二条', text: '再优化日志格式', mode: 'fast', reason: '排查方便' },
    ],
  }) + '\n' + coordinator.COORD_END;
  const parsed = floorTalk.parseFloorOutput(out, []);
  assert.equal(parsed.action, 'create_request');
  assert.equal(parsed.requestText, '先补齐单元测试');
  assert.equal(parsed.extraSuggestions.length, 1);
  assert.equal(parsed.extraSuggestions[0].text, '再优化日志格式');
});
