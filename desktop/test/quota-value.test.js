'use strict';
// The quota study of 2026-11-30 built into the app: DeepSeek V4.1 Flash only, Gemini Hydrogen taking over DeepSeek's light work,
// the reasoning effort as its own choice, quota readings that are too old or already reset left out, quota use learnt from the app's
// own runs, and the shadow view of "what this run would push past the next reset" recorded next to each real choice.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const providers = require('../src/providers');
const planner = require('../src/planner');
const costs = require('../src/costs');
const coordinator = require('../src/coordinator');
const { relayOrder } = require('../src/floor-actions');
const { selectJob } = require('../src/research-roles');
const { isUnusableError } = require('../src/provider-relay');
const { QuotaReadings, quotaOf } = require('../src/quota-readings');
const { QuotaUsage, ShadowLog, shadow, words, CORRECTED_AT } = require('../src/quota-value');
const { Cells } = require('../src/score-cells');
const { meteredText } = require('../src/cleaner');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quota-value-'));
const FLASH = 'deepseek/deepseek-flash';

test('DeepSeek is V4.1 Flash only: presets, menus, saved choices, command lines and the direct API', async () => {
  for (const level of providers.LEVELS) assert.equal(providers.modelFor('deepseek', level), FLASH);
  assert.deepEqual(providers.MODELS.deepseek.options.map(o => o[0]), [FLASH]);
  assert.deepEqual(providers.allowedModel('deepseek', 'deepseek/deepseek-v4-pro'), { model: FLASH, replaced: true });
  assert.deepEqual(providers.allowedModel('deepseek', null), { model: FLASH, replaced: false });
  assert.deepEqual(providers.allowedModel('claude', 'opus'), { model: 'opus', replaced: false });
  assert.equal(providers.hasHardModel('deepseek'), false);
  assert.equal(providers.hasHardModel('glm'), true);
  assert.equal(providers.hasHardModel('kimi'), true);   // its own default: unknown, not ruled out

  // every mode's command line names Flash, with no model given too; Pro is refused before anything starts
  for (const mode of ['plan', 'write', 'review']) {
    const args = planner.argsFor('deepseek', mode, null);
    assert.equal(args[args.indexOf('-m') + 1], FLASH);
    assert.equal(planner.argsFor('deepseek', mode, FLASH)[args.indexOf('-m') + 1], FLASH);
    assert.throws(() => planner.argsFor('deepseek', mode, 'deepseek/deepseek-v4-pro'), e => e.forbidden === true);
  }

  // the direct HTTP path (notes tidying) asks DeepSeek's API for 'deepseek-flash' only, and refuses anything else unsent
  const sent = [];
  const realFetch = global.fetch;
  global.fetch = async (url, init) => { sent.push(JSON.parse(init.body).model); return { ok: true, json: async () => ({ choices: [{ message: { content: '好' } }] }) }; };
  try {
    assert.equal((await meteredText('deepseek', '整理', { model: FLASH, secret: 'k', signal: new AbortController().signal, timeout: 1000 })).output, '好');
    await assert.rejects(meteredText('deepseek', '整理', { model: 'deepseek/deepseek-v4-pro', secret: 'k', signal: new AbortController().signal, timeout: 1000 }));
  } finally { global.fetch = realFetch; }
  assert.deepEqual(sent, ['deepseek-flash']);

  // when Flash is turned down DeepSeek is out for now, and that is a reason to hand the work on
  assert.equal(isUnusableError(Object.assign(new Error('DeepSeek 的账号现在用不了'), { providerUnavailable: true })), true);
  assert.equal(isUnusableError(Object.assign(new Error('已取消'), { aborted: true, providerUnavailable: true })), false);
});

test('Gemini Hydrogen takes DeepSeek Flash\'s light work first, on the plan\'s own quota', () => {
  const opts = { modelFor: providers.modelFor };
  assert.deepEqual(costs.pickQuickJob(['claude', 'antigravity', 'glm'], { ...opts, handoffFrom: 'deepseek' }),
    { provider: 'antigravity', model: 'gemini-4-hydrogen-low', handoff: { from: 'deepseek' } });
  // Hydrogen cannot take it (not connected, or over budget): the usual order decides, nothing forced
  assert.equal(costs.pickQuickJob(['claude', 'glm'], { ...opts, handoffFrom: 'deepseek' }).provider, 'claude');
  assert.equal(costs.pickQuickJob(['claude', 'antigravity'], { ...opts, handoffFrom: 'deepseek', feasible: j => j.provider !== 'antigravity' }).provider, 'claude');
  // no hand-over: new work keeps its own order
  assert.equal(costs.pickQuickJob(['deepseek', 'antigravity'], { ...opts, mode: 'save' }).provider, 'deepseek');

  // light work handed over during a run: same level, covered by a paid plan first (Hydrogen, Haiku), then pay-as-you-go
  assert.deepEqual(relayOrder(['glm', 'claude', 'antigravity'], 'light'), ['antigravity', 'claude', 'glm']);
  assert.deepEqual(relayOrder(['glm', 'claude'], 'hard'), ['glm', 'claude']);

  // 执行员: DeepSeek connected but resting -> Hydrogen; hard research never lands on Flash while a strong model is there
  const settings = { roles: {} };
  assert.deepEqual(selectJob('runner', { settings, agents: () => ['deepseek', 'glm', 'antigravity'].map(id => ({ id })), available: id => id !== 'deepseek' }),
    { provider: 'antigravity', model: 'gemini-4-hydrogen-low', level: 'light' });
  const hard = selectJob('algorithm', { settings: { roles: { plan: 'kimi' } }, agents: () => [{ id: 'deepseek' }, { id: 'glm' }] });
  assert.equal(hard.provider, 'glm');
  assert.equal(hard.model, 'zhipuai/glm-5.4');
});

test('the reasoning effort is chosen per run, sent the way each program takes it, and kept apart in the scorecard', () => {
  const codex = planner.argsFor('codex', 'plan', 'gpt-6.2-astra', 'high');
  assert.deepEqual(codex.slice(0, 5), ['exec', '-m', 'gpt-6.2-astra', '-c', 'model_reasoning_effort="high"']);
  assert.notDeepEqual(planner.argsFor('codex', 'plan', 'gpt-6.2-astra', 'low'), codex);   // same model, other effort: other command
  assert.deepEqual(planner.argsFor('codex', 'plan', 'gpt-6.2-astra').slice(0, 3), ['exec', '-m', 'gpt-6.2-astra']);   // none asked: none sent
  assert.deepEqual(planner.argsFor('claude', 'write', 'sonnet', 'high').slice(0, 4), ['--model', 'sonnet', '--effort', 'high']);
  assert.deepEqual(planner.argsFor('claude', 'write', 'sonnet').slice(0, 4), ['--model', 'sonnet', '--effort', 'high']);   // Claude's own default for the alias (model-info.js)
  assert.deepEqual(planner.argsFor('antigravity', 'plan', 'gemini-4-neon-high', 'xhigh').slice(0, 2), ['--model', 'gemini-4-neon-xhigh']);
  assert.throws(() => planner.argsFor('codex', 'plan', null, 'extreme'));

  // what was asked and what was really sent: an unsupported pair is never reported as working
  assert.deepEqual(planner.effortOf('codex', 'gpt-6.2-astra', 'high'), { requested: 'high', sent: 'high', how: 'flag' });
  assert.deepEqual(planner.effortOf('codex', 'gpt-6.2-astra'), { requested: null, sent: null, how: 'inherit' });
  assert.deepEqual(planner.effortOf('claude', 'haiku', 'high'), { requested: 'high', sent: null, how: 'unsupported' });
  assert.deepEqual(planner.effortOf('kimi', null, 'high'), { requested: 'high', sent: null, how: 'unsupported' });
  assert.deepEqual(planner.effortOf('antigravity', 'gemini-4-hydrogen-low', 'medium'), { requested: 'medium', sent: 'medium', how: 'model-id' });
  assert.equal(providers.effortFor('codex', 'hard'), 'high');
  assert.equal(providers.effortFor('claude', 'light', 'haiku'), null);
  assert.equal(providers.effortFor('deepseek', 'hard'), null);   // a higher effort never changes the model DeepSeek may use

  // 8 high-effort successes and 8 low-effort failures of the same model stay apart; a question without an effort sees all 16
  const dir = tmp();
  try {
    const cells = new Cells(path.join(dir, 'cells.json'), () => 1000);
    const modules = (effort, first, n) => Array.from({ length: n }, (_, i) => ({ index: effort + i, folder: effort + i, score_kind: 'research', difficulty: 'hard',
      performance: [{ provider: 'codex', model: 'gpt-6.2-astra', effort, role: 'plan', version: 1, first, accepted: first }] }));
    cells.observe('/p', 'r', [...modules('high', 'success', 8), ...modules('low', 'failure', 8)], () => 'research');
    const cell = { provider: 'codex', model: 'gpt-6.2-astra', role: 'plan', kind: 'research', difficulty: 'hard' };
    assert.deepEqual(cells.counts({ ...cell, effort: 'high' }), { success: 8, failure: 0, pending: 0, unknown: 0 });
    assert.deepEqual(cells.counts({ ...cell, effort: 'low' }), { success: 0, failure: 8, pending: 0, unknown: 0 });
    assert.deepEqual(cells.counts(cell), { success: 8, failure: 8, pending: 0, unknown: 0 });
    // an older row without an effort reads as 'unknown'
    cells.observe('/p', 'old', [{ index: 'x', folder: 'x', score_kind: 'research', difficulty: 'hard',
      performance: [{ provider: 'codex', model: 'gpt-6.2-astra', role: 'plan', version: 1, first: 'success', accepted: 'success' }] }], () => 'research');
    assert.equal(cells.counts({ ...cell, effort: 'unknown' }).success, 1);
    assert.equal(cells.report().find(r => r.effort === 'unknown').first.success, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('quota boundaries; a reading that is old or past its reset is not believed', async () => {
  const urgency = (left, hours) => costs.quotaUrgency({ left, hours });
  assert.equal(urgency(14.99, 100), -2);
  assert.equal(urgency(15, 100), -1);
  assert.equal(urgency(49.99, 10), -1);
  assert.equal(urgency(50, 24), 1);
  assert.equal(urgency(50, 24.01), 0);
  assert.equal(urgency(80, null), 0);

  const H = 3600000, now = 10 * H;
  const reading = { status: 'ok', windows: [
    { label: '5 小时', usedPercent: 95, resetsAt: now - 1 },           // came back already: its 5% left is old news
    { label: '本周', usedPercent: 40, resetsAt: now + 30 * H },
  ] };
  assert.deepEqual(quotaOf(reading, now, now - 1000), { left: 60, hours: 30, label: '本周', at: now - 1000,
    windows: [{ label: '本周', left: 60, hours: 30 }] });
  assert.equal(quotaOf(reading, now, now - 61 * 60000), null);       // read over an hour ago: unknown
  assert.equal(quotaOf(reading, now, now - 59 * 60000).left, 60);
  assert.equal(quotaOf({ status: 'unavailable' }, now), null);

  let t = now, loads = 0;
  const cache = new QuotaReadings(async () => { loads++; return reading; }, () => t);
  await cache.read('claude');
  assert.equal(cache.low('claude'), null);                           // the reset window no longer throttles
  assert.equal(cache.reading('claude').at, now);
  t += 2 * H;
  assert.deepEqual(cache.forRouting(['claude']), {});                // stale: left out of the comparison ...
  await new Promise(r => setImmediate(r));
  assert.equal(loads, 2);                                            // ... and read again in the background
  assert.equal(cache.forRouting(['claude']).claude.left, 60);
});

test('quota use is learnt only from runs that can be told apart; the Astra/Sol correction applies once, to older runs', () => {
  const dir = tmp();
  try {
    let now = Date.UTC(2026, 11, 1);
    const usage = new QuotaUsage(path.join(dir, 'u.json'), { now: () => now });
    const R = (at, used, resetsAt = now + 9e6) => ({ status: 'ok', at, windows: [{ label: '本周', usedPercent: used, resetsAt }] });
    const run = (before, after, how = { model: 'gpt-6.2-astra', effort: 'high', mode: 'plan' }) => {
      const t = usage.begin('codex', before); now += 60000; return usage.end(t, after, how);
    };
    assert.equal(run(R(now - 1000, 10), R(now + 60000, 14)).length, 1);
    assert.equal(run(R(now - 1000, 14), R(now - 2000, 20)).length, 0);                // no newer reading after the run
    assert.equal(run(R(now - 1000, 14), R(now + 60000, 2, now + 1)).length, 0);       // reset in between
    assert.equal(run(null, R(now + 60000, 20)).length, 0);                            // nothing read before
    assert.equal(run(R(now - 16 * 60000, 14), R(now + 60000, 20)).length, 0);         // read too long before
    // two runs of the same AI at once: neither can be told apart
    const a = usage.begin('codex', R(now - 1000, 20)), b = usage.begin('codex', R(now - 1000, 20));
    now += 60000;
    assert.equal(usage.end(a, R(now + 1, 30), { model: 'gpt-6.2-astra', effort: 'high' }).length, 0);
    assert.equal(usage.end(b, R(now + 2, 30), { model: 'gpt-6.2-astra', effort: 'high' }).length, 0);
    assert.equal(usage.estimate({ provider: 'codex', model: 'gpt-6.2-astra', effort: 'high', mode: 'plan' }, '本周'), null);   // 1 run: unknown
    run(R(now - 1000, 30), R(now + 60000, 35));
    run(R(now - 1000, 35), R(now + 60000, 41));
    assert.deepEqual(usage.estimate({ provider: 'codex', model: 'gpt-6.2-astra', effort: 'high', mode: 'plan' }, '本周'), { lo: 4, hi: 7, n: 3 });
    assert.equal(usage.estimate({ provider: 'codex', model: 'gpt-6.2-astra', effort: 'low', mode: 'plan' }, '本周'), null);   // another effort

    // three runs of 10 points recorded before the correction count as 14 (Astra); after it, as they are
    const old = new QuotaUsage(path.join(dir, 'old.json'), { now: () => CORRECTED_AT - 86400000 });
    for (let i = 0; i < 3; i++) { const t = old.begin('codex', R(CORRECTED_AT - 86401000, 10, CORRECTED_AT + 9e8)); old.end(t, R(CORRECTED_AT + 1, 20, CORRECTED_AT + 9e8), { model: 'gpt-6.2-astra', mode: 'plan' }); }
    assert.deepEqual(old.estimate({ provider: 'codex', model: 'gpt-6.2-astra', mode: 'plan' }, '本周'), { lo: 13, hi: 15, n: 3 });
    const sol = new QuotaUsage(path.join(dir, 'new.json'), { now: () => CORRECTED_AT + 1 });
    for (let i = 0; i < 3; i++) { const t = sol.begin('codex', R(CORRECTED_AT, 10, CORRECTED_AT + 9e8)); sol.end(t, R(CORRECTED_AT + 2, 20, CORRECTED_AT + 9e8), { model: 'gpt-6.2-sol', mode: 'plan' }); }
    assert.deepEqual(sol.estimate({ provider: 'codex', model: 'gpt-6.2-sol', mode: 'plan' }, '本周'), { lo: 9, hi: 11, n: 3 });
    // kept on disk
    assert.equal(new QuotaUsage(path.join(dir, 'u.json')).list.length, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shadow view says which lined-up work a run would push past the reset, and says so when it cannot tell', () => {
  const usage = { estimate: (job) => ({ 'gpt-6.2-astra': { lo: 13, hi: 15 }, 'gpt-6.2-sol': { lo: 11, hi: 13 } })[job.model] || null };
  const windowsOf = left => () => [{ label: '本周', left, hours: 2 }];
  const queue = [{ name: '停车失败审计', provider: 'codex', model: 'gpt-6.2-astra' }];
  const candidates = [{ provider: 'codex', model: 'gpt-6.2-astra' }, { provider: 'codex', model: 'gpt-6.2-sol' }];

  // plenty left, nothing else waiting for it: the better model costs nothing later
  const roomy = shadow(candidates, { windowsOf: windowsOf(90), usage, queue });
  assert.deepEqual(roomy.map(v => v.displaced), [{ surely: [], maybe: [] }, { surely: [], maybe: [] }]);
  assert.equal(roomy[0].cash.kind, 'included');
  // tight, with a valuable job lined up: Astra now surely pushes the audit past the reset; Sol only in its worst case
  const tight = shadow(candidates, { windowsOf: windowsOf(25), usage, queue });
  assert.deepEqual(tight[0].displaced, { surely: ['停车失败审计'], maybe: [] });
  assert.deepEqual(tight[1].displaced, { surely: [], maybe: ['停车失败审计'] });
  assert.deepEqual(tight[0].windows, [{ label: '本周', left: 25, use: [13, 15], after: [10, 12] }]);
  assert.match(words(tight[0], 'Codex'), /会挤掉「停车失败审计」/);
  assert.match(words(tight[1], 'Codex'), /可能挤掉「停车失败审计」/);
  // a little more left: Sol is clear, Astra only in its worst case
  const middle = shadow(candidates, { windowsOf: windowsOf(28), usage, queue });
  assert.deepEqual(middle.map(v => v.displaced), [{ surely: [], maybe: ['停车失败审计'] }, { surely: [], maybe: [] }]);
  assert.match(words(middle[1], 'Codex'), /都还够用/);

  // unknown use, no reading: said, not guessed
  assert.equal(shadow([{ provider: 'codex', model: 'gpt-7' }], { windowsOf: windowsOf(50), usage, queue })[0].unknown, '还不知道它跑一次用多少额度');
  assert.equal(shadow(candidates, { windowsOf: () => null, usage, queue })[0].unknown, '没有新鲜的额度读数');
  // pay-as-you-go: money (an estimate, in yuan), no quota
  const metered = shadow([{ provider: 'deepseek', model: FLASH }], { billing: () => 'metered', cashOf: () => 0.123 })[0];
  assert.deepEqual(metered.cash, { amount: 0.12, currency: 'CNY', kind: 'estimate' });
  assert.equal(shadow([{ provider: 'deepseek', model: FLASH }], { billing: () => 'metered' })[0].cash.kind, 'unknown');

  const dir = tmp();
  try {
    const log = new ShadowLog(path.join(dir, 's.jsonl'), { now: () => 5, max: 2 });
    for (let i = 0; i < 3; i++) log.add('quick', { provider: 'claude', model: 'haiku' }, tight, { role: 'quick' });
    const lines = fs.readFileSync(path.join(dir, 's.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[0].chosen, { provider: 'claude', model: 'haiku' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a short request that also asks for a proof, a cause or a data guarantee is not a small change', () => {
  for (const text of ['调整观测器增益的默认值，并证明估计误差的收敛速度', '调整保存按钮，保证两台设备同时编辑时都不会丢失数据',
    '调整保存按钮，保证并发时都不会丢失数据', '把默认值改成 3，并分析为什么会蠕行']) {
    assert.equal(coordinator.smallChange(text), false, text);
    assert.equal(coordinator.fastAllowed(text), false, text);
  }
  for (const text of ['把按钮颜色改成蓝色', '把保存按钮文字改成提交']) assert.equal(coordinator.smallChange(text), true, text);
});
