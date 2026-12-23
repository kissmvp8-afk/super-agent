'use strict';
// 额度和花费的河流图（quota-map.js 算、quota-plan.js 提前换人、renderer/quota-river.js 摆）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { build, jobsOf, words, lengthOf } = require('../src/quota-map');
const { QuotaPlan, requestsOf } = require('../src/quota-plan');
const { QuotaUsage } = require('../src/quota-value');
const costs = require('../src/costs');
const River = require('../src/renderer/quota-river');
const { cleanBlocks } = require('../src/district-blocks');
const { askAssistant } = require('../src/phone');

const NOW = new Date(2026, 11, 22, 12).getTime(), MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const reading = (left, extra = {}) => ({ status: 'ok', windows: [{ label: '本周', usedPercent: 100 - left, resetsAt: NOW + 3 * DAY, ...extra }] });
const ran = (provider, model, mode, minutes, more = {}) => ({ provider, model, mode, ok: true, ms: minutes * MIN, at: NOW - DAY, request: 'old', ...more });
// what each minute takes of the week: codex 1 point, claude 0.5, antigravity 0.2
function usageOf(rows) {
  const u = new QuotaUsage(null);
  u.list = rows.flatMap(([provider, model, per]) => [1, 2, 3].map(() => ({ provider, model, effort: null, mode: 'write', label: '本周', used: per * 10, minutes: 10, at: NOW - DAY })));
  return u;
}
const usage = usageOf([['codex', 'sol', 1], ['claude', 'opus', .5], ['antigravity', 'neon', .2]]);
const past = [...['codex sol', 'claude opus', 'antigravity neon'].flatMap(x => { const [p, m] = x.split(' '); return [ran(p, m, 'write', 10), ran(p, m, 'write', 10), ran(p, m, 'write', 10), ran(p, m, 'review', 4), ran(p, m, 'review', 4), ran(p, m, 'review', 4)]; })];
const ai = (id, name, left, model, more = {}) => ({ id, name, reading: left === null ? null : reading(left), canTake: true, writes: () => model, checks: () => model, ...more });
const three = (codex, claude = 80, gemini = 80) => [ai('codex', 'Codex', codex, 'sol'), ai('claude', 'Claude', claude, 'opus'), ai('antigravity', 'Gemini', gemini, 'neon')];
const job = (module, role, provider, model, more = {}) => ({ module, name: '模块' + module, level: 'normal', role, provider, model, fixed: false, ...more });
const req = (id, jobs, more = {}) => ({ id, title: id, project: 'p', name: '项目', folder: '/p', finished: false, running: true, jobs, ...more });
const at = (map, id) => map.items.find(i => i.id === id);

test('够做完的：要用的点数按实测算，水箱里给它留出来', () => {
  const map = build({ now: NOW, runs: past, usage, ais: three(50), requests: [req('a', [job(0, 'write', 'codex', 'sol'), job(0, 'review', 'claude', 'opus')])] });
  // nothing spent on it yet: it is not on the right side, but nothing moves either
  assert.deepEqual([map.moves.length, map.pinned.length], [0, 0]);
  const spent = build({ now: NOW, runs: [...past, ran('codex', 'sol', 'write', 10, { request: 'a' })], usage, ais: three(50), requests: [req('a', [job(0, 'write', 'codex', 'sol'), job(0, 'review', 'claude', 'opus')])] });
  assert.equal(at(spent, 'a').state, 'enough');
  assert.deepEqual(spent.ais.find(a => a.id === 'codex').need, [{ item: 'a', points: 10 }]);
  assert.deepEqual(spent.ais.find(a => a.id === 'claude').need, [{ item: 'a', points: 2 }]);
});

test('不够做完：后面几步改派给还宽裕的，写和查不落在同一家', () => {
  const jobs = [0, 1, 2].flatMap(m => [job(m, 'write', 'codex', 'sol'), job(m, 'review', 'claude', 'opus')]);
  const map = build({ now: NOW, runs: past, usage, ais: three(15), requests: [req('a', jobs)] });
  assert.deepEqual(map.moves.map(m => [m.module, m.role, m.from, m.to, m.model]), [[1, 'write', 'codex', 'antigravity', 'neon'], [2, 'write', 'codex', 'antigravity', 'neon']]);
  assert.equal(at(map, 'a').state, 'moved');
  assert.match(words(map), /已经改派（Codex 换 Gemini）/);
});

test('没有能接的就如实说不够，指定过人选的不自动换', () => {
  const jobs = [0, 1].map(m => job(m, 'write', 'codex', 'sol'));
  const alone = build({ now: NOW, runs: past, usage, ais: [three(12)[0]], requests: [req('a', jobs)] });
  assert.equal(at(alone, 'a').state, 'short');
  assert.deepEqual(alone.ais[0].short, [{ item: 'a', points: 8 }]);
  assert.match(words(alone), /额度不够做完/);
  const named = build({ now: NOW, runs: past, usage, ais: three(12), requests: [req('a', jobs.map(j => ({ ...j, fixed: true })))] });
  assert.equal(named.moves.length, 0);
  assert.deepEqual(named.pinned.map(p => [p.module, p.from, p.to]), [[1, 'codex', 'claude']]);
});

test('记录不满 3 次就说估不准，不换人', () => {
  const jobs = [0, 1, 2].map(m => job(m, 'write', 'codex', 'sol'));
  const map = build({ now: NOW, runs: past.slice(0, 2).map(r => ({ ...r, request: 'a' })), usage: usageOf([]), ais: three(5), requests: [req('a', jobs)] });
  assert.equal(at(map, 'a').state, 'unsure');
  assert.equal(map.moves.length, 0);
});

test('窗口恢复以后才轮到的活不算在它头上；按量付费只在上限里接', () => {
  const soon = [{ ...ai('codex', 'Codex', null, 'sol'), reading: reading(12, { resetsAt: NOW + 5 * MIN }) }];
  const jobs = [0, 1, 2].map(m => job(m, 'write', 'codex', 'sol'));
  assert.equal(at(build({ now: NOW, runs: past.map(r => ({ ...r, request: 'a' })), usage, ais: soon, requests: [req('a', jobs)] }), 'a').state, 'enough');
  const paid = [three(5)[0], ai('deepseek', 'DeepSeek', null, 'flash')];
  const runs = [...past, ...[1, 2, 3].map(() => ran('deepseek', 'flash', 'write', 10))];
  const one = [job(0, 'write', 'codex', 'sol')], per = costs.rateOf('deepseek', 'flash') * 10;
  assert.equal(build({ now: NOW, runs, usage, budget: { spent: 0, reserved: 0, limit: per * 3 }, ais: paid, requests: [req('a', one)] }).moves.length, 1);
  assert.equal(build({ now: NOW, runs, usage, budget: { spent: per * 2.5, reserved: 0, limit: per * 3 }, ais: paid, requests: [req('a', one)] }).moves.length, 0);
});

test('花费折成钱：分叉的几路算进主线，真花的单列，第六名以后合成一条', () => {
  const runs = [1, 2, 3, 4, 5, 6, 7].flatMap(n => [ran('codex', 'sol', 'write', n * 10, { request: 'r' + n })]);
  runs.push(ran('claude', 'opus', 'write', 10, { request: 'r1-r2c1' }), ran('deepseek', 'flash', 'write', 10, { request: 'r7' }), ran('claude', 'opus', 'chat', 3, { request: undefined }));
  const map = build({ now: NOW, runs, usage, ais: three(50), requests: [1, 2, 3, 4, 5, 6, 7].map(n => req('r' + n, [], { finished: true })) });
  assert.equal(map.items.length, 6);
  assert.equal(map.items[0].id, 'r7');
  assert.equal(map.items[0].cash, Math.round(costs.rateOf('deepseek', 'flash') * 1000) / 100);
  assert.deepEqual([map.items[5].id, map.items[5].count], [null, 2]);
  const total = runs.reduce((n, r) => n + r.ms / MIN * costs.rateOf(r.provider, r.model), 0);
  assert.ok(Math.abs(map.items.reduce((n, i) => n + i.yuan, 0) - total) < .1);
  const solo = build({ now: NOW, runs, usage, ais: three(50), requests: [req('r1', [], { finished: true })] });
  assert.equal(solo.items.find(i => i.id === 'r1').by.some(b => b.ai === 'claude'), true);
});

test('水箱里用掉的分给各需求，多出来的是别处用的；读不到的如实空着', () => {
  const map = build({ now: NOW, runs: [ran('codex', 'sol', 'write', 20, { request: 'a' })], usage, ais: [...three(50), ai('kimi', 'Kimi', null, null)], requests: [req('a', [])] });
  const codex = map.ais.find(a => a.id === 'codex');
  assert.deepEqual([codex.uses, codex.other, codex.left], [[{ item: 'a', points: 20 }], 30, 50]);
  assert.equal(map.ais.some(a => a.id === 'kimi'), false);
  const kimi = build({ now: NOW, runs: [ran('kimi', null, 'write', 20, { request: 'a' })], usage, ais: [ai('kimi', 'Kimi', null, null)], requests: [req('a', [])] }).ais[0];
  assert.deepEqual([kimi.left, kimi.kind], [null, 'unknown']);
});

test('窗口多长、哪些窗口算数', () => {
  assert.deepEqual(['5 小时', '本周', '本月', '本周 · Opus', 'Gemini Models · 本周', '3 天', '奇怪的'].map(lengthOf), [5 * HOUR, 7 * DAY, 30 * DAY, 7 * DAY, 7 * DAY, 3 * DAY, null]);
  const gemini = { ...ai('antigravity', 'Gemini', null, 'neon'), reading: { status: 'ok', windows: [
    { label: 'Gemini Models · 本周', group: 'Gemini Models', usedPercent: 20 }, { label: 'Claude and GPT models · 本周', group: 'Claude and GPT models', usedPercent: 99 }] } };
  assert.equal(build({ now: NOW, runs: [], ais: [gemini], requests: [] }).ais[0].left, 80);
});

test('工作账本里还没做完的模块变成要做的步骤', () => {
  const d = { write: { provider: 'codex', model: 'sol' }, review: { provider: 'claude', model: 'opus' } };
  const jobs = jobsOf({ modules: [{ index: 0, name: 'a', state: 'done', dispatch: d }, { index: 1, name: 'b', state: 'waiting', dispatch: d, roles: { write: '架构师' } },
    { index: 2, name: 'c', state: 'reviewing', dispatch: d, steps: [{ kind: 'write', outcome: 'ok', provider: 'antigravity' }] }] }, (i, role) => i === 1 && role === 'review');
  assert.deepEqual(jobs.map(j => [j.module, j.role, j.provider, j.partner, j.fixed]), [[1, 'write', 'codex', 'claude', true], [1, 'review', 'claude', 'codex', true], [2, 'review', 'claude', 'antigravity', false]]);
});

function plan(more = {}) {
  const said = [], released = [];
  const p = new QuotaPlan({ now: () => NOW, runs: () => past, usage: () => usage, rounds: () => 1, budget: () => null, ais: () => three(12), nameOf: id => ({ codex: 'Codex', claude: 'Claude', antigravity: 'Gemini' })[id],
    requests: async () => [req('月报', [0, 1].map(m => job(m, 'write', 'codex', 'sol', { partner: 'claude' })))], ask: async () => 0, say: w => said.push(w), release: x => released.push(x), ...more });
  return { p, said, released };
}
test('轮到那一步时换过来，一条需求只说一句', async () => {
  const { p, said } = plan();
  assert.equal(p.swapFor('月报', 1, 'write', 'codex'), null);
  await p.refresh();
  assert.equal(p.swapFor('月报', 0, 'write', 'codex'), null);
  const m = p.swapFor('月报', 1, 'write', 'codex');
  assert.equal(m.to, 'antigravity');
  assert.equal(p.swapFor('月报', 1, 'write', 'codex', ['antigravity']), null);
  p.tell(m); p.tell(m);
  assert.deepEqual(said, ['Codex 的额度不够做完「月报」，后面改由 Gemini 接']);
  p.now = () => NOW + HOUR;
  assert.equal(p.swapFor('月报', 1, 'write', 'codex'), null, '旧的安排不再算数');
});
test('指定过人选的问一次，答应了才换；算的时候出错不挡开工', async () => {
  let asked = 0;
  const fixed = async () => [req('月报', [0, 1, 2].map(m => job(m, 'write', 'codex', 'sol', { fixed: true })))];
  const { p, released } = plan({ requests: fixed, ask: async q => { asked += 1; assert.match(q.message, /你指定的 Codex 额度不够做完「月报」/); return 0; } });
  await p.refresh(); await p.refresh(); await new Promise(setImmediate);
  assert.equal(asked, 1);
  assert.deepEqual(released.map(r => r.module), [1, 2]);
  const no = plan({ requests: fixed, ask: async () => 1 });
  await no.p.refresh(); await new Promise(setImmediate);
  assert.equal(no.released.length, 0);
  assert.equal(await plan({ requests: async () => { throw new Error('x'); } }).p.refresh(), null);
});

test('各项目的需求：开发层读账本，别的层看步骤', async () => {
  const projects = [{ id: 'p1', name: '记账', folder: '/a', items: [{ id: 'b', text: '做月度报表\n细节', work: { applied: false } }, { id: 'w', text: '写综述' }, { id: 'd', text: '好了', work: { applied: true } }],
    brief: { floors: [{ rooms: [{ id: 'w', running: true }], steps: { request: 'w', steps: [{ state: 'done' }, { state: 'doing' }, { state: 'todo' }] } }] } }, { archived: true, items: [{ id: 'z' }] }];
  const list = await requestsOf(projects, { stateOf: async () => ({ modules: [{ index: 0, name: 'm', state: 'waiting', dispatch: { write: { provider: 'codex', model: 'sol' }, review: { provider: 'claude', model: null } } }] }),
    fixedOf: (id, i, role) => (role === 'write' ? { provider: 'claude', model: 'opus' } : null) });
  const by = Object.fromEntries(list.map(r => [r.id, r]));
  assert.deepEqual(Object.keys(by).sort(), ['b', 'd', 'w']);
  assert.equal(by.b.title, '做月度报表');
  assert.deepEqual(by.b.jobs.map(j => [j.role, j.provider, j.model, j.fixed]), [['write', 'claude', 'opus', true], ['review', 'claude', null, false]]);
  assert.deepEqual([by.w.units, by.w.running, by.d.finished], [{ done: 1, total: 3 }, true, true]);
});

test('河道的摆放：电脑和手机的宽度里不重叠、不出界', () => {
  const runs = [...past, ...['a', 'b', 'c'].flatMap((id, n) => [ran('codex', 'sol', 'write', 30 - n * 9, { request: id }), ran('claude', 'opus', 'review', 8, { request: id })])];
  const map = build({ now: NOW, runs, usage, ais: [three(12)[0], ai('kimi', 'Kimi', null, null)], requests: ['a', 'b', 'c'].map(id => req(id, [job(0, 'write', 'codex', 'sol')])) });
  for (const width of [340, 860]) {
    const L = River.layout(map, width);
    for (const list of [L.tanks, L.rows]) list.forEach((x, i) => { assert.ok(x.y >= 0 && x.y + x.h <= L.height); if (i) assert.ok(x.y >= list[i - 1].y + list[i - 1].h); });
    for (const b of L.blocks) assert.ok(b.x >= 0 && b.x + b.w <= width && b.h > 0 && b.y + b.h <= L.height + 1, JSON.stringify(b));
    assert.ok(L.flows.every(f => !/NaN|undefined/.test(f.d)));
    assert.ok(L.dry.length > 0);
  }
  assert.equal(River.when(NOW + HOUR, NOW), '今天 13:00');
  assert.equal(River.when(NOW + DAY, NOW), '明天 12:00');
  assert.match(River.stateWords(map, map.items.find(i => i.state === 'short')), /Codex 差 \d+%/);
});

test('手机上问「额度还够吗」直接给图，不带文件夹路径', async () => {
  const a = { quotaReport: async () => ({ reply: '够', links: [], choices: [], blocks: [] }), guideIdea: async () => ({ reply: '闲聊', choices: [] }), listProjects: async () => [] };
  for (const q of ['额度还够吗？', '还剩多少额度', '哪个需求花得最多', '看看额度']) assert.equal((await askAssistant(a, { text: q })).reply, '够', q);
  for (const q of ['帮我做一个额度提醒功能', '我想做个记账小程序']) assert.equal((await askAssistant(a, { text: q })).reply, '闲聊', q);
  const map = build({ now: NOW, runs: past, usage, ais: three(12), requests: [req('a', [0, 1].map(m => job(m, 'write', 'codex', 'sol')), { folder: '/secret/path' })] });
  const [b] = cleanBlocks([{ type: 'quota', map }]);
  assert.equal(JSON.stringify(b).includes('/secret'), false);
  assert.deepEqual(b.map.items.map(i => i.id), map.items.map(i => i.id));
});
