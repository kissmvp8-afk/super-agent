'use strict';
// 流程统计（flow-stats.js）：只记数。格式修补和卡片各记一笔，账本的数从真的 Python 后端读回来，拼成成品折下面的一行。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const flowStats = require('../src/flow-stats');
const { usable } = require('../src/answer-repair');
const { register } = require('../src/story-actions');

const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const LEDGER = { started: 1000, finished: 1900, applied: 2000, steps: 6, lost: { format: 1, time: 1, quota: 0, program: 0 }, unreadable: 0, rechecks: 0,
  stops: { user: { format: 0, time: 1, quota: 0, rounds: 0, program: 0 }, ai: { format: 0, time: 0, quota: 0, rounds: 1, program: 0 } },
  asked: { stops: 1, cards: 2, judged: 0 }, first_pass: { passed: 1, modules: 2 }, tweaks: 0 };

test('a repair is counted per request and a card per project while the request was worked on', t => {
  const file = path.join(temp(t), 'deep', 'flow-stats.json');
  let now = 1_500_000;
  const stats = flowStats.create({ file, now: () => now });
  stats.repaired('r1', 'check', true); stats.repaired('r1', 'plan', false); stats.repaired('r2', 'check', true); stats.repaired('', 'check', true);
  stats.card('/p', { message: '要登录训练机吗？秘密' }); stats.card('/p', { category: 'apply', message: '放进去' }); stats.card('/other', { message: 'x' });
  now = 2_500_000; stats.card('/p', { message: '交付以后问的' });
  const got = flowStats.create({ file, now: () => now }).of('/p', 'r1', LEDGER);   // read back from disk
  assert.deepEqual([got.repairs, got.cards], [{ fixed: 1, failed: 1 }, 1]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /秘密|放进去/);   // codes and times only
  assert.equal(stats.of('/p', 'r1', null), null);
  now += (flowStats.KEEP_DAYS + 1) * 86400000;
  stats.repaired('r3', 'check', true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).cards.length, 0, 'old ones go');
});

test('a damaged or unwritable file never stops the work', t => {
  const dir = temp(t), file = path.join(dir, 'flow-stats.json');
  fs.writeFileSync(file, '{"repairs": 3');
  const stats = flowStats.create({ file });
  stats.repaired('r1', 'check', true);
  assert.equal(stats.of('/p', 'r1', { ...LEDGER, applied: null, finished: null }).repairs.fixed, 1);
  fs.writeFileSync(path.join(dir, 'not-a-folder'), '');
  flowStats.create({ file: path.join(dir, 'not-a-folder', 'x.json') }).card('/p', {});
});

test('the line says what was lost to which limit and what the user was asked', () => {
  assert.equal(flowStats.words({ ...LEDGER, repairs: { fixed: 1, failed: 1 }, cards: 1 }),
    '被限制拦下：格式 2 次、超时 1 次、轮数 1 次。停下等你 1 次，请你验收 2 次，这段时间项目里还有 1 张卡片问过你。');
  assert.equal(flowStats.words({ lost: {}, stops: {}, asked: {} }), '没有被限制拦下。没有停下等你。');
  assert.equal(flowStats.words(null), null);
});

test('answer-repair tells whether the one repair helped, and nothing when none was needed', async () => {
  const seen = [], onRepair = ok => seen.push(ok);
  const read = text => { const v = JSON.parse(text); if (!v.a) throw new Error('缺 a'); return v; };
  await usable('{"a":1}', read, async () => assert.fail(), { onRepair });
  await usable('{"b":1}', read, async () => '{"a":1}', { onRepair });
  await assert.rejects(usable('{"b":1}', read, async () => '{"b":2}', { onRepair }));
  await assert.rejects(usable('{"b":1,"verdict":"changes"}', read, async () => '{"a":1,"verdict":"ok"}', { onRepair }));
  assert.deepEqual(seen, [true, false, false]);
});

test('flow:read answers for the project on screen only, and null before the work starts', async t => {
  const routes = {}, stats = flowStats.create({ file: path.join(temp(t), 'f.json') });
  let ledger = LEDGER, at = '/p';
  register({ handle: (name, fn) => { routes[name] = fn; }, dialog: {}, getWindow: () => null, folder: () => at, documents: () => '/', stats,
    call: async (folder, method, params) => { assert.deepEqual([folder, method, params], ['/p', 'work.flow_stats', { request: 'r1' }]); return ledger; } });
  assert.match((await routes['flow:read']('r1')).words, /^被限制拦下：格式 1 次/);
  ledger = null;
  assert.equal(await routes['flow:read']('r1'), null);
  at = null;
  assert.equal(await routes['flow:read']('r1'), null);
  await assert.rejects(routes['flow:read'](7), /refused/);
});
