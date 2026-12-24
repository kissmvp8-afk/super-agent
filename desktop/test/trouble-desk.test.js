'use strict';
// 出错先自己修，修不好才出图 (trouble-desk.js, trouble-actions.js) and how it shows in 待你处理 (attention.js, pending-cards.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Friendly = require('../src/renderer/friendly');
const { TroubleDesk, WAITS } = require('../src/trouble-desk');
const { register } = require('../src/trouble-actions');
const { districtView, projectId } = require('../src/attention');
const { cleanCards, homeCards } = require('../src/pending-cards');
const { CAUSES } = require('../src/renderer/trouble-figure');

const PROVIDERS = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'ChatGPT（Codex）' }];
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-trouble-'));
const NET = 'read ECONNRESET', LOGIN = 'Claude 的登录过期了：not logged in';

// a clock and timers of its own
function world(file, retry = async () => true, quota = {}) {
  const w = { t: 1e12, timers: new Map(), n: 0, said: [], tried: [] };
  w.options = { now: () => w.t, setTimer: (fn, ms) => { w.timers.set(++w.n, { fn, at: w.t + ms }); return w.n; }, clearTimer: id => w.timers.delete(id) };
  w.desk = new TroubleDesk(file, { diagnose: (m, c) => Friendly.diagnose(m, { providers: PROVIDERS, quota, now: w.t, ...c }), say: (_r, words) => w.said.push(words),
    retry: async (rec, how) => { w.tried.push([rec.key, how.kind]); return retry(rec, how); } }, w.options);
  w.pass = async ms => {
    w.t += ms;
    for (const [id, x] of [...w.timers]) if (x.at <= w.t) { w.timers.delete(id); x.fn(); }
    await new Promise(r => setImmediate(r));
  };
  return w;
}
const stuck = (message, more = {}) => ({ type: 'research', folder: '/p', request: 'r1', message, provider: 'claude', ...more });

test('a broken connection is tried again after 1, 5 and 15 minutes, said once, and drawn only after that', async () => {
  const w = world(path.join(dir(), 't.json'));
  const rec = () => w.desk.get('research', 'r1');
  w.desk.seen(stuck(NET));
  w.desk.seen(stuck(NET));
  assert.equal(w.said.length, 1);
  for (const [i, ms] of WAITS.entries()) {
    assert.equal(w.desk.quiet(rec()), true);
    await w.pass(ms - 1000);
    assert.equal(w.tried.length, i);
    await w.pass(1000);
    assert.equal(w.tried.length, i + 1);
    w.desk.clear('research', 'r1');          // it is going again: what our own try set going is remembered
    w.desk.seen(stuck(NET));                 // and broke again
  }
  assert.equal(w.said.length, 1);
  assert.equal(rec().at, null);
  assert.equal(w.desk.quiet(rec()), false);
  assert.equal(w.desk.view(rec()).go, '再试一次');
});

test('signing in, a paid run and the like wait for the person; what the page gets has no folder', () => {
  const w = world(path.join(dir(), 't.json'));
  const a = w.desk.seen(stuck(LOGIN)), b = w.desk.seen(stuck(NET, { request: 'r2', may: false }));
  assert.equal(w.timers.size, 0);
  assert.equal(w.desk.quiet(a) || w.desk.quiet(b), false);
  const v = w.desk.view(a);
  assert.deepEqual([v.cause, v.go, v.remote, v.who], ['login', '去登录', false, 'claude']);
  assert.equal(JSON.stringify(w.desk.views()).includes('/p'), false);
});

test('a used-up quota goes on a minute after it comes back, also when the app was closed in between', async () => {
  const file = path.join(dir(), 't.json'), back = 1e12 + 5 * 3600e3;
  const quota = { claude: { status: 'ok', windows: [{ usedPercent: 100, resetsAt: back }] } };
  const w = world(file, undefined, quota);
  const rec = w.desk.seen(stuck('Claude 的额度用完了'));
  assert.equal(rec.at, back + 60e3);
  assert.equal(w.desk.quiet(rec), false);    // hours away: shown, with the time
  const again = world(file, undefined, quota);
  again.t = back + 3600e3;
  again.desk.resume();
  await again.pass(20e3);
  assert.deepEqual(again.tried, [['research|r1', null]]);
});

test('the button: starts the count over, refuses from afar what needs the computer, drops what is no longer stuck', async () => {
  const w = world(path.join(dir(), 't.json'), async () => false);
  const login = w.desk.seen(stuck(LOGIN));
  await assert.rejects(w.desk.fix(login), /要在电脑上做/);
  await w.desk.fix(login, { here: true });
  assert.equal(w.desk.get('research', 'r1'), null);
  const mem = w.desk.seen(stuck('CUDA out of memory'));
  let note = null;
  w.desk.deps.retry = async (_rec, how) => { note = how.note; };
  await w.desk.fix(mem);
  assert.match(note, /batch size/);
});

test('signed in: everything that waited for the same AI goes on, a paid run does not', async () => {
  const w = world(path.join(dir(), 't.json'));
  for (const [request, more] of [['a', {}], ['b', {}], ['c', { provider: 'codex', message: 'not logged in' }], ['d', { may: false }]]) w.desk.seen(stuck(LOGIN, { request, ...more }));
  assert.equal(w.desk.solved('login', 'claude'), 2);
  assert.deepEqual(w.tried.map(t => t[0]), ['research|a', 'research|b']);
});

test('a broken or unwritable try is told, not swallowed', async () => {
  const w = world(path.join(dir(), 't.json'), async () => { throw new Error('训练机不见了'); });
  const rec = w.desk.seen(stuck(NET));
  await assert.rejects(w.desk.fix(rec), /训练机不见了/);
  assert.equal(w.desk.quiet(rec), false);
});

// ---- wired to the floors
function wired({ work = null, research = null, permitted = false, machine = null } = {}) {
  const calls = [], handlers = {};
  const api = register({ dir: dir(), handle: (name, fn) => { handlers[name] = fn; }, providers: () => PROVIDERS, connected: () => PROVIDERS, quotas: () => ({}),
    building: () => ({ floors: { floorOf: () => ({ template: research ? 'research' : 'build' }) }, machineStore: { get: () => machine },
      documents: { peek: () => null },
      research: { peek: () => research, get: () => research, save: () => {}, retry: async (id, input) => { calls.push(['retry', input]); research.ask = null; research.status = 'idle'; }, resume: () => calls.push(['resume']) } }),
    call: async (_folder, method, params) => { if (method === 'work.state') return work; calls.push([method, params]); return {}; },
    permitted: () => permitted, goOn: async () => calls.push(['goOn']), planning: () => false, runOutline: async () => {}, send: () => {}, tellPhone: () => {},
    projectInfo: () => ({ folder: '/p' }), projects: () => ['/p'], openStorage: () => {} });
  return { api, calls, handlers };
}
const failed = (reason, grant = true) => ({ grant: { active: grant }, modules: [{ index: 0, state: 'done', steps: [] },
  { index: 1, state: 'failed', reason, round: 5, dispatch: { write: { provider: 'claude' }, review: { provider: 'codex' } }, steps: [] }] });

test('a module: mended quietly while the work is approved, never started without it', async () => {
  const ok = wired({ work: failed(NET) });
  assert.equal(await ok.api.work('/p', 'r1'), true);
  assert.equal(ok.api.of('r1', 1).quiet, true);
  assert.equal(ok.api.of('r1', 0), null);
  const no = wired({ work: failed(NET, false) });
  assert.equal(await no.api.work('/p', 'r1'), false);
  no.api.desk.stop('module|r1|1');
  await no.handlers['trouble:fix']('r1', 1);
  assert.deepEqual(no.calls.map(c => c[0]), ['work.retry', 'goOn']);   // goOn itself starts nothing without an approval
});

test('a module that never passes its check goes to another AI on the button', async () => {
  const w = wired({ work: failed('检查了 5 轮还有问题：按钮点了没反应') });
  await w.api.work('/p', 'r1');
  assert.equal(w.api.of('r1', 1).cause, 'check');
  await w.handlers['trouble:fix']('r1', 1);
  assert.deepEqual(w.calls[0][1].handoff, { provider: 'codex', model: null });
});

test('research: out of memory goes back to the AI and asks for the paid run again; a paid run is never repeated by itself', async () => {
  const research = { folder: '/p', request: 'r1', status: 'waiting', machine: 'm', ask: { kind: 'stuck', words: 'CUDA out of memory' }, rounds: [{ step: 'stuck', stuckAt: 'run', approvedRun: 'v1', change: { by: 'claude' } }] };
  const w = wired({ research, machine: { name: '实验室', paid: true } });
  assert.equal(w.api.research(research), false);
  await w.handlers['trouble:fix']('r1');
  assert.equal(research.rounds[0].approvedRun, null);
  assert.equal(research.rounds[0].stuckAt, 'change');
  const net = { ...research, status: 'waiting', ask: { kind: 'stuck', words: '暂时连不上训练机' }, rounds: [{ step: 'stuck', stuckAt: 'run' }] };
  const p = wired({ research: net, machine: { name: '实验室', paid: true } });
  assert.equal(p.api.research(net), false);
  assert.equal(p.api.of('r1').at, null);
  assert.equal(p.api.of('r1').head, '实验室连不上');
});

test('resume, a while after the start, leaves what got stuck since then alone', async () => {
  const file = path.join(dir(), 't.json');
  const before = world(file, () => new Promise(() => {}));   // closed in the middle of a try
  before.desk.seen(stuck(NET, { request: 'old' }));
  await before.pass(WAITS[0]);
  const w = world(file);
  w.desk.seen(stuck(NET));
  w.desk.seen(stuck(NET, { request: 'r2' }));
  await w.pass(WAITS[0] - 1000);
  w.desk.resume();
  assert.equal(w.desk.get('research', 'old'), null);
  await w.pass(1000);
  assert.deepEqual(w.tried.map(x => x[0]), ['research|r1', 'research|r2'], 'on time, not put off');
  w.desk.resume();
  assert.equal(w.desk.get('research', 'r1').running, true, 'still being tried');
});

test('待你处理: nothing while the app mends it; then one card with the picture and the button', () => {
  const at = (quiet, extra = {}) => ({ type: 'module', request: 'r1', module: 1, cause: 'net', kind: 'retry', head: '网断了', go: '再试一次', remote: true, quiet, ...extra });
  const projects = [{ folder: '/p', name: 'p', brief: { floors: [] }, items: [{ id: 'r1', text: '做网页', work: {}, waitingModules: [{ index: 1, name: '首页', state: 'failed' }] }] }];
  const quiet = districtView(projects, { troubles: [at(true)] });
  assert.equal(quiet.items.length, 0);
  assert.equal(quiet.ids.length, 1);         // kept apart, so it is news when it does come
  const { items } = districtView(projects, { troubles: [at(false)] });
  assert.equal(items[0].project, projectId('/p'));
  const [card] = homeCards(items, projects);
  assert.deepEqual(card.options.map(o => o.act.do), ['fix', 'open']);
  assert.equal(cleanCards([card])[0].trouble.head, '网断了');
  const outline = districtView([{ ...projects[0], items: [{ id: 'r1', text: '做网页' }] }], { troubles: [at(false, { type: 'outline', module: null })] });
  assert.equal(outline.items[0].label, '大纲没写成');
});

test('every cause has a picture, and the two that were misread are not any more', () => {
  const d = m => Friendly.diagnose(m, { providers: PROVIDERS, provider: 'claude' });
  assert.equal(d("ModuleNotFoundError: No module named 'torch'").cause, 'deps');
  assert.equal(d('fatal: Authentication failed for https://github.com/a/b').cause, 'github');
  assert.equal(d('用了 3 层神经网络').cause, 'other');
  for (const m of [NET, LOGIN, 'HTTP 503 Service Unavailable', 'ENOSPC: no space left', 'CUDA out of memory', '后台程序停止了', '本月花钱已到上限', '没有找到 Claude 的程序'])
    assert.ok(CAUSES.includes(d(m).cause) && d(m).cause !== 'other', m);
  assert.equal(Friendly.diagnose('No space left on device', { machine: '实验室' }).kind, 'retry');
});
