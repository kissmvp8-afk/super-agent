'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Gate, make } = require('../src/quit-work');
const { Machines } = require('../src/machine');
const { Research } = require('../src/research');

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));
function setup(items = [], answers = []) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quit-')), 'quit-work.json');
  const log = [], gate = new Gate(), asked = [], state = { items, idle: true };
  const quit = make({ file, gate, work: () => state.items, title: i => '活' + i.request, settleMs: 40, pollMs: 10, buildMs: 100,
    ask: async o => { asked.push(o); return { response: await answers.shift() }; },
    closing: () => log.push('closing'), finishBuild: async () => { log.push('finishBuild'); }, buildDone: async () => {}, killBuild: async () => { log.push('killBuild'); },
    endTrainings: async () => { log.push('trainings'); }, endPrograms: async () => { log.push('programs'); }, idle: () => state.idle, quit: () => log.push('quit') });
  return { quit, gate, log, asked, state, file };
}
const floor = { folder: '/p', request: 'a', kind: 'floor' };

test('nothing in hand: the app just closes; only a chat answer: it ends without asking', async () => {
  const a = setup();
  assert.equal(a.quit.hold(), false);
  const b = setup();
  b.state.idle = false;
  assert.equal(b.quit.hold(), true);
  await tick();
  assert.deepEqual([b.asked.length, b.log.at(-1)], [0, 'quit']);
  assert.equal(b.quit.hold(), false);   // the second pass, from app.quit()
});

test('现在就关: everything ends before the app does, and what was cut off is taken up once', async () => {
  const s = setup([floor, { folder: '/p', request: 'b', kind: 'plan', plan: { kind: 'draft' } }], [0]);
  assert.equal(s.quit.hold(), true);
  await tick();
  assert.match(s.asked[0].detail, /「活a」、「活b」正在做/);
  assert.deepEqual(s.asked[0].buttons, ['现在就关', '做完这一步再关', '先不关']);
  assert.deepEqual(s.log.toSorted(), ['killBuild', 'programs', 'quit', 'trainings']);
  assert.equal(s.log.at(-1), 'quit');
  assert.deepEqual(s.quit.pickUp(), [{ folder: '/p', request: 'a', kind: 'floor' }, { folder: '/p', request: 'b', kind: 'plan', plan: { kind: 'draft' } }]);
  assert.deepEqual(s.quit.pickUp(), []);
});

test('先不关: nothing is touched and it can be asked again', async () => {
  const s = setup([floor], [2, 2]);
  s.quit.hold(); await tick();
  assert.deepEqual([s.log, s.gate.mode, s.quit.state], [[], 'open', 'open']);
  s.quit.hold(); await tick();
  assert.equal(s.asked[1].native, undefined);
});

test('closing again while the card is not answered asks through the system', async () => {
  const s = setup([floor], [new Promise(() => {}), 0]);
  s.quit.hold(); s.quit.hold(); await tick();
  assert.equal(s.asked[1].native, true);
  assert.equal(s.log.at(-1), 'quit');
});

test('做完这一步再关: the step in hand hands over its answer, no new one begins, builds are taken up again', async () => {
  const s = setup([floor, { folder: '/p', request: 'c', kind: 'build' }], [1]);
  let end;
  const step = s.gate.through({ request: 'a' }, () => new Promise(r => { end = r; }));
  s.quit.hold(); await tick(100);
  assert.deepEqual(s.log, ['closing', 'finishBuild']);
  let begun = false;
  void s.gate.through({ request: 'a' }, async () => { begun = true; });
  s.state.items = [floor];   // the build has let go by then
  end('done');
  assert.equal(await step, 'done');
  await tick(150);
  assert.equal(begun, false);
  assert.equal(s.log.at(-1), 'quit');
  assert.deepEqual(s.quit.pickUp().map(i => i.request), ['a', 'c']);
});

test('while it waits, closing again can end it now', async () => {
  const s = setup([floor], [1, 0]);
  void s.gate.through({ request: 'a' }, () => new Promise(() => {}));
  s.quit.hold(); await tick(60);
  s.quit.hold(); await tick(60);
  assert.deepEqual(s.asked[1].buttons, ['现在就关', '接着等']);
  assert.equal(s.log.at(-1), 'quit');
});

test('a server\'s training being watched is nothing to ask about; one on this computer is, and is said', async () => {
  const s = setup([{ ...floor, resting: true, server: true }]);
  assert.equal(s.quit.hold(), false);
  const t = setup([{ ...floor, local: true }, { ...floor, request: 'b', resting: true, server: true }], [2]);
  t.quit.hold(); await tick();
  assert.match(t.asked[0].detail, /这台电脑上的训练会一起停/);
  assert.match(t.asked[0].detail, /服务器上的训练继续跑/);
  assert.doesNotMatch(t.asked[0].detail, /活b/);
});

test('once shut, a floor gets neither an answer nor an error, so its books stay as they are; a build step still closes its own', async () => {
  const gate = new Gate();
  let settled = false;
  let fail; const one = gate.through({ request: 'a' }, () => new Promise((_, r) => { fail = r; }));
  one.then(() => { settled = true; }, () => { settled = true; });
  const build = gate.through({ request: 'c', ends: true }, async () => { await tick(10); throw new Error('已取消'); });
  gate.shut(); fail(new Error('killed'));
  await assert.rejects(build, /已取消/);
  await tick();
  assert.equal(settled, false);
});

test('a training on this computer really ends and its round is run again; one on a server is left alone', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quit-train-'));
  const machines = new Machines();
  const machine = { id: 'm', kind: 'local', name: '这台电脑', folder: dir };
  // it does not listen to being told to stop
  const job = await machines.start(machine, { token: 'floor-1-abc', commands: [{ name: 'train', command: "sh -c 'trap \"\" TERM; while :; do sleep 0.1; done'" }], workCopy: dir });
  await tick(300);
  const group = () => { try { process.kill(-job.pid, 0); return true; } catch { return false; } };
  assert.equal(group(), true);
  const books = { here: { request: 'here', rounds: [{ n: 1, step: 'run', run: { config: machine, job } }] },
    far: { request: 'far', rounds: [{ n: 1, step: 'run', run: { config: { id: 's', kind: 'ssh' }, job: { token: 't' } } }] } };
  const research = Object.assign(Object.create(Research.prototype), { machines, machineStore: { get: () => null }, get: id => books[id], save: () => {} });
  let looked = false;
  machines.leave();
  void machines.status(machine, job).then(() => { looked = true; });
  machines.endLocal = Machines.prototype.endLocal.bind(machines);
  await Promise.all([research.leaveTrainings('here'), research.leaveTrainings('far')]);
  await tick(100);
  assert.equal(group(), false);
  assert.equal(books.here.rounds[0].run.job, null);
  assert.equal(books.far.rounds[0].run.job.token, 't');
  assert.equal(looked, false);
});
