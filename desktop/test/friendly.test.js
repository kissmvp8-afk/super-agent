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

test('a program that cannot start is said to be broken, not a sign-in problem, and another AI takes over', async () => {
  const stack = 'file:///opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js:108\nError: Missing optional dependency @openai/codex-darwin-arm64. Reinstall Codex: npm install -g @openai/codex@latest\n    at findCodexExecutable';
  assert.equal(planner.brokenRun({ code: 1, signal: null, said: stack, received: 0 }), true);
  assert.equal(planner.brokenRun({ code: null, signal: 'SIGKILL', said: '', received: 0 }), true);   // killed by the system at once
  assert.equal(planner.brokenRun({ code: 1, signal: null, said: 'Not logged in · Please run /login', received: 0 }), false);
  assert.equal(planner.brokenRun({ code: 1, signal: null, said: stack, received: 50000 }), false);  // it ran: a later error is the work's
  assert.equal(planner.brokenRun({ code: 0, signal: null, said: stack, received: 0 }), false);
  const words = planner.failureWords('ChatGPT（Codex）', stack, { broken: true });
  assert.equal(words, 'ChatGPT（Codex） 的程序没装完整，打不开了（多半是上次安装或更新被打断）');
  const d = friendly.diagnose(words, { providers: PROVIDERS, now: NOW });
  assert.deepEqual([d.kind, d.provider], ['reinstall', 'codex']);
  assert.match(d.plan, /一键重装/);
  assert.equal(friendly.diagnose('没能启动 Claude 的程序', { providers: PROVIDERS }).kind, 'reinstall');
  // relay: the step goes on with the next AI instead of stopping
  const { runWithRelay } = require('../src/provider-relay');
  const ran = [];
  const out = await runWithRelay({ provider: 'codex', candidates: ['codex', 'claude'], run: async id => {
    ran.push(id);
    if (id === 'codex') throw Object.assign(new planner.PlannerError(words), { broken: true });
    return 'ok';
  } });
  assert.deepEqual([out.result, out.provider, ran], ['ok', 'claude', ['codex', 'claude']]);
  // AIs listed as { id, name } (what agents() gives): the relay hands over the id, never the object
  const relayed = [];
  const byObject = await runWithRelay({ provider: 'deepseek', candidates: [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'codex', name: 'Codex' }],
    run: async id => { if (typeof id !== 'string') throw new Error('unknown provider'); if (id === 'deepseek') throw new Error('DeepSeek 的额度用完了'); return id; },
    onRelay: info => relayed.push(info) });
  assert.deepEqual([byObject.provider, relayed.map(r => [r.from, r.to])], ['codex', [['deepseek', 'codex']]]);
  assert.match(relayed[0].reason, /额度用完/);
  assert.equal(friendly.diagnose('软件不认识这个 AI（unknown provider）', { providers: PROVIDERS }).kind, 'retry');
  assert.equal(require('../src/planning-review').canSubstitute(new Error(words)), true);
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

test('a run of a program that dies at once ends with the broken words', { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-broken-'));
  try {
    fs.writeFileSync(path.join(dir, 'codex'), '#!/bin/sh\necho "Error: Missing optional dependency @openai/codex-darwin-arm64." >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    const env = { PATH: dir + ':/usr/bin:/bin', HOME: dir, SHELL: '/nonexistent' };
    for (const id of ['codex', 'claude']) {
      await assert.rejects(planner.run(id, 'hi', { env }), e => e.broken === true && e.provider === id && /程序没装完整/.test(e.message));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a model the account turns down: the run goes on once with the default model, and the model is skipped for a while', { skip: process.platform === 'win32' }, async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-model-'));
  try {
    const log = path.join(dir, 'argv.log');
    // a Codex whose account has no "astra": asked for it, it fails the way the real one does; without -m it answers
    fs.writeFileSync(path.join(dir, 'codex'), `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in *"-m astra"*) echo "ERROR: {\\"error\\":{\\"message\\":\\"The 'astra' model is not supported when using Codex with a ChatGPT account.\\",\\"code\\":\\"model_not_found\\"}}" >&2; exit 1;; esac
cat > /dev/null; echo "done with the default model"
`, { mode: 0o755 });
    planner.rememberModelsIn(path.join(dir, 'turned-down.json'));
    const env = { PATH: dir + ':/usr/bin:/bin', HOME: dir, SHELL: '/nonexistent' };
    const told = [];
    const first = await planner.run('codex', 'hi', { env, model: 'astra', onModelFallback: info => told.push(info) });
    assert.match(first.output, /done with the default model/);
    assert.deepEqual(first.modelFallback, { provider: 'codex', from: 'astra' });
    assert.equal(first.model, null);
    assert.deepEqual(told, [{ provider: 'codex', model: 'astra' }]);
    assert.equal(planner.modelTurnedDown('codex', 'astra'), true);
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'turned-down.json'), 'utf8'))['codex astra'] > 0);
    await assert.rejects(planner.run('codex', 'check', { env, mode: 'review', model: 'astra', blindReview: { mode: 'degraded' } }),
      /盲审型号不可用/);
    await assert.rejects(planner.run('codex', 'check', { env, mode: 'review', model: 'astra', flowRepair: true, blindReview: { mode: 'independent' } }),
      /盲审型号不可用/);
    // the next run does not ask for it again; a week later it is tried again
    await planner.run('codex', 'hi', { env, model: 'astra' });
    assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n').map(l => /-m astra/.test(l)), [true, false, false]);
    assert.equal(planner.modelTurnedDown('codex', 'astra', Date.now() + 8 * 24 * 3600e3), false);
    // said plainly when it cannot be helped (no model of its own to fall back to), and another AI may take over
    const words = planner.failureWords('ChatGPT（Codex）', "The 'astra' model is not supported when using Codex with a ChatGPT account. model_not_found");
    assert.equal(words, 'ChatGPT（Codex） 用不了指定的模型，这个模型不可用（模型名不对，或账号用不了它），请在「AI 助手」里换一个模型');
    assert.equal(require('../src/planning-review').canSubstitute(new Error(words)), true);
    assert.equal(friendly.diagnose(words, { providers: PROVIDERS }).kind, 'model');
  } finally { planner.rememberModelsIn(path.join(os.tmpdir(), 'sa-nowhere-' + process.pid, 'x.json')); fs.rmSync(dir, { recursive: true, force: true }); }
});
