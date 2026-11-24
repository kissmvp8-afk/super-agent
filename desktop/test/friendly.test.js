'use strict';
// Plain words for people who are not developers (src/renderer/friendly.js) and how the planner names a failure (planner.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const friendly = require('../src/renderer/friendly');
const planner = require('../src/planner');

const PROVIDERS = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'ChatGPT（Codex）' }];
const NOW = new Date(2026, 10, 24, 10, 0).getTime();

test('the planner says why a program failed when its own output says so', () => {
  assert.equal(planner.failureWords('Claude', 'API Error: 429 rate limit reached'), 'Claude 的额度用完了');
  assert.equal(planner.failureWords('Claude', "You've hit your usage limit"), 'Claude 的额度用完了');
  assert.equal(planner.failureWords('Claude', 'Invalid API key · Please run /login'), 'Claude 需要重新登录');
  assert.equal(planner.failureWords('Claude', 'something else'), 'Claude 没有正常完成（可能需要重新登录，或额度用完了）');
});

test('diagnose: one sentence and what the button does', () => {
  const d = (message, ctx = {}) => friendly.diagnose(message, { providers: PROVIDERS, now: NOW, ...ctx });
  assert.deepEqual([d('没有找到 Claude 的程序，请先在“AI 助手”里安装').kind, d('没有找到 Claude 的程序').provider], ['install', 'claude']);
  assert.equal(d('Claude 需要重新登录').say, 'Claude 的登录过期了，需要重新登录一下。');
  // used up: wait until it comes back, or let another AI take over (planning)
  const back = NOW + 4.5 * 3600e3;
  const quota = { claude: { status: 'ok', windows: [{ usedPercent: 100, resetsAt: back }, { usedPercent: 20, resetsAt: NOW + 3600e3 }] } };
  const used = d('AI 连续 3 次没能完成这一步：Claude 的额度用完了', { quota });
  assert.equal(used.kind, 'quota');
  assert.equal(used.say, 'Claude 这段时间的额度用完了，今天 14:30 恢复。');
  assert.equal(used.plan, '等今天 14:30 额度恢复后，自动再试一次（软件要开着）。');
  assert.equal(used.back, back);
  assert.equal(d('Claude 的额度用完了', { alternative: { id: 'codex', name: 'ChatGPT（Codex）' } }).plan, '换 ChatGPT（Codex） 来做，马上接着做。');
  // the program ended without saying why: the quota reading decides
  assert.equal(d('Claude 没有正常完成（可能需要重新登录，或额度用完了）').kind, 'unsure');
  assert.equal(d('Claude 没有正常完成（可能需要重新登录，或额度用完了）', { quota }).kind, 'quota');
  // the AI named by the step when the message names none
  assert.equal(d('AI 太久没有完成（超过 30 分钟），已停止', { provider: 'codex' }).provider, 'codex');
  assert.equal(d('检查了 3 轮还有问题：保存以后没有提示').kind, 'retry');
  // not about an AI: shown as it is
  assert.equal(d('补充的话太长了（最多 500 字）').known, false);
});

test('delivery: what changed per module and how to try it', () => {
  const modules = [
    { name: '记一笔账', what: '填日期金额', folder: 'ledger', criteria: [{ text: '能保存', check: 'auto' }],
      steps: [{ kind: 'write', outcome: 'ok', summary: '做了表单\n怎么试：打开 index.html 填一笔' }] },
    { name: '按月看总数', what: '选月份看总数', folder: 'monthly', criteria: [{ text: '页面好看', check: 'screenshot' }], steps: [] },
  ];
  const files = ['modules/ledger/a.js', 'modules/ledger/b.js', 'modules/monthly/c.js', 'index.html', 'pages/index.html', 'README.md'];
  const sum = friendly.delivery(files, modules);
  assert.deepEqual(sum.modules.map(m => m.files), [2, 1]);
  assert.equal(sum.others, 3);
  assert.equal(sum.open, 'index.html');
  assert.deepEqual(sum.tries, ['「记一笔账」打开 index.html 填一笔']);
  // no word from the AI: what a person checks; no page: the README
  const bare = friendly.delivery(['modules/ledger/a.js', 'docs/README.md'], modules.map(m => ({ ...m, steps: [] })));
  assert.deepEqual(bare.tries, ['页面好看']);
  assert.equal(bare.open, 'docs/README.md');
});
