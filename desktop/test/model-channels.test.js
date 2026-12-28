'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate: turn } = require('node:timers/promises');
const { ModelChannels, replicaPorts, replicaConfig } = require('../src/model-channels');
const { SwarmRouter } = require('../src/swarm-router');
const { trial } = require('./benchmark-channels');
const { Gate } = require('../src/quit-work');
const job = (provider, more = {}) => ({ provider, request: 'r', folder: '/project', limits: () => ({ width: 6 }), ...more });

test('real runner distributes each task exactly once across three loopback endpoints and keeps credentials isolated', async () => {
  const distributed = await trial({ count: 6, latency: 50 });
  assert.deepEqual([distributed.endpoints, distributed.peak, distributed.calls, distributed.tokens], [3, 3, 6, 720]);
  const single = await trial({ count: 4, replicas: 0, latency: 5 });
  assert.equal(single.peak, 1);
  const tight = await trial({ count: 4, pressure: true, latency: 5 });
  assert.equal(tight.peak, 1);
  const capped = await trial({ count: 4, projectCap: 2, latency: 30 });
  assert.equal(capped.peak, 2);
  const off = await trial({ count: 3, width: 1, latency: 5 });
  assert.equal(off.endpoints, 1);
});

test('only an explicit, matching, local deployment can add ports and never change host, price or protocol', () => {
  const primary = { baseUrl: 'http://127.0.0.1:9100/v1', protocol: 'chat', model: 'demo-1' };
  const setting = JSON.stringify({ ...primary, ports: [9100, 9101, 9101, 0, '9102', 9103, -2, 70000] });
  assert.deepEqual(replicaPorts(primary, setting), [9101, 9103]);
  assert.deepEqual(replicaConfig(primary, 9101), { ...primary, baseUrl: 'http://127.0.0.1:9101/v1' });
  assert.deepEqual(replicaPorts({ ...primary, protocol: 'responses' }, setting), []);
  assert.deepEqual(replicaPorts({ ...primary, model: 'other' }, setting), []);
  assert.deepEqual(replicaPorts({ ...primary, baseUrl: 'http://127.0.0.1:9102/v1' }, setting), []);
  for (const baseUrl of ['https://api.example.org/v1', 'https://127.0.0.1.example.org/v1']) {
    const remote = { ...primary, baseUrl };
    assert.deepEqual(replicaPorts(remote, JSON.stringify({ ...remote, ports: [8888] })), []);
  }
  assert.deepEqual(replicaPorts(primary, '{'), []);
  assert.deepEqual(replicaPorts(primary), []);
});

test('provider capacity grows on successful demand, backs off on rate limits and resets after idle', async () => {
  let now = 0;
  const pool = new ModelChannels({ now: () => now });
  const gates = Array.from({ length: 6 }, () => Promise.withResolvers());
  const starts = [];
  const work = gates.map((gate, i) => pool.run(job('claude'), () => { starts.push(i); return gate.promise; }));
  await turn();
  assert.deepEqual(starts, [0, 1]);
  gates[0].resolve();
  await turn();
  assert.equal(pool.capacity('claude'), 3);
  assert.deepEqual(starts, [0, 1, 2, 3]);
  const observed = assert.rejects(work[1], /429/);
  gates[1].reject(Object.assign(Error('429'), { status: 429 }));
  await observed;
  assert.equal(pool.capacity('claude'), 1);
  assert.equal(pool.capacity('codex'), 2);
  gates[2].resolve();
  await turn();
  assert.deepEqual(starts, [0, 1, 2, 3]);
  gates[3].resolve();
  await turn();
  assert.equal(starts.at(-1), 4);
  gates[4].resolve();
  gates[5].resolve();
  await Promise.allSettled(work);
  assert.equal(pool.capacity('claude'), 1);
  assert.equal(pool.running.size, 0);
  now += 31_000;
  assert.equal(pool.capacity('claude'), 2);
});

test('a saturated provider does not stall another and queued cancellation cannot run or consume a slot', async () => {
  const pool = new ModelChannels(), cancel = new AbortController();
  const release = Promise.withResolvers();
  const busy = pool.run(job('kimi'), () => release.promise);
  const queued = pool.run(job('kimi', { signal: cancel.signal }), () => assert.fail('cancelled job started'));
  assert.equal(await pool.run(job('codex'), () => 'ok'), 'ok');
  cancel.abort();
  await assert.rejects(queued, { aborted: true });
  assert.equal(pool.queue.length, 0);
  assert.equal(pool.running.size, 1);
  release.resolve();
  await busy;
  assert.equal(pool.running.size, 0);
  assert.equal(pool.capacity('kimi'), 1);
});

test('width and project cap apply across models and branches, and a raised limit wakes pending tasks', async () => {
  const pool = new ModelChannels();
  const gate = Promise.withResolvers(), starts = [];
  const limits = { width: 1, projectCap: 2 };
  const run = (provider, request, folder) => pool.run(job(provider, { request, folder, limits: () => limits }), async () => {
    starts.push(provider);
    await gate.promise;
  });
  const tasks = [run('claude', 'root', 'a'), run('codex', 'root', 'a'), run('glm', 'other', 'a'),
    run('deepseek', 'another', 'a'), run('kimi', 'new', 'b')];
  await turn();
  assert.deepEqual(starts, ['claude', 'glm', 'kimi']);
  limits.width = 2;
  limits.projectCap = 3;
  pool.drain();
  await turn();
  assert.equal(starts.at(-1), 'codex');
  gate.resolve();
  await Promise.all(tasks);
  assert.equal(starts.at(-1), 'deepseek');
  assert.equal(pool.queue.length, 0);
});

test('a failed port rests, work is not replayed, and a queued job can use a different origin port', async () => {
  const pool = new ModelChannels();
  const options = job('openai-compat', { replicas: [9010, 9011] });
  const started = [];
  await assert.rejects(pool.run(options, port => { started.push(port); throw Error('offline'); }), /offline/);
  await pool.run(options, port => { started.push(port); });
  assert.deepEqual(started, [0, 9010]);
});

test('early dispatch leases distribute a burst before execution, without charging for idle paid helpers', () => {
  const router = new SwarmRouter();
  const pick = (lease, extra = {}) => router.pick({ preferred: 'claude', role: 'write', level: 'hard',
    available: ['claude', 'codex', 'deepseek'], spread: true, lease, ...extra });
  const a = {}, b = {}, c = {};
  assert.equal(pick(a).provider, 'claude');
  assert.equal(pick(b).provider, 'codex');
  assert.equal(pick(c, { exclude: ['codex'] }).provider, 'claude');
  assert.equal(pick({}, { spread: false }).provider, 'claude');
  assert.equal(router.activeProviders().size, 0);
  for (const lease of [a, b, c]) lease.release();
  assert.equal(router.assigned.size, 0);
});

test('a blocked branch can be stopped before live output, key access, reservation and usage accounting', async t => {
  const { create } = require('../src/core/ai-runner');
  const id = 'openai-compat', sent = [], router = new SwarmRouter(), release = Promise.withResolvers();
  const liveWords = require('../src/live-words').create();
  const released = t.mock.method(router, 'release');
  const http = { protocol: 'chat', baseUrl: 'http://127.0.0.1:9700/v1', model: 'demo-1' };
  let keys = 0;
  const runner = create({
    providers: require('../src/providers'), planner: require('../src/planner'), keySlot: require('../src/transports/http-transport').keySlot,
    swarmRouter: router, liveWords, quitGate: new Gate(), settings: { directApi: http, available: [id] }, ready: () => true, tuningOf: () => null,
    secrets: { get: () => { keys++; return 'fixture'; } }, send() {}, doing: { signal: () => null, watchRun: () => null },
    swarmFor: req => req === 'parent' ? 3 : null,
    swarmResources: () => ({ available: ['claude', 'codex', id], held: [], quotas: {}, budgetRatio: 0.9 }),
    budget: { runAI: async (_, prompt) => { sent.push(prompt); await release.promise; return { output: 'ok' }; } },
  });
  const call = i => runner.runAI(id, 'task-' + i, { request: 'parent-r2c' + i, folder: '/project' });
  const first = call(0), queued = call(1);
  await turn();
  assert.deepEqual(sent, ['task-0']);
  assert.equal(keys, 1);
  assert.equal(runner.requestRuns.size, 2);
  assert.deepEqual(liveWords.of('parent').map(run => run.part), ['kid:0']);
  const stop = [...runner.requestRuns].at(-1);
  assert.equal(stop.request, 'parent');
  stop.controller.abort();
  await assert.rejects(queued, { aborted: true });
  assert.equal(released.mock.callCount(), 0);
  assert.deepEqual(liveWords.of('parent').map(run => run.part), ['kid:0']);
  release.resolve();
  await first;
  assert.deepEqual(liveWords.of('parent'), []);
  assert.equal(released.mock.callCount(), 1);
  assert.equal(keys, 1);
  assert.equal(sent.length, 1);
  assert.equal(runner.requestRuns.size, 0);
  assert.equal(router.channels.queue.length, 0);
  assert.equal(router.activeProviders().size, 0);
});

test('pending admission rechecks quota when another call completes and releases after a synchronous failure', async () => {
  const pool = new ModelChannels(), gate = Promise.withResolvers();
  let tight = true;
  const options = job('claude', { limits: () => ({ width: 3, constrained: tight }) });
  const first = pool.run(options, () => gate.promise);
  const second = pool.run(options, () => { throw Error('fixture failure'); });
  const third = pool.run(options, () => 'third');
  assert.equal(pool.running.size, 1);
  tight = false;
  const error = assert.rejects(second, /fixture failure/);
  gate.resolve();
  await Promise.all([first, error]);
  assert.equal(await third, 'third');
  assert.equal(pool.running.size, 0);
  assert.equal(pool.queue.length, 0);
});

test('chapter context, original attachments and library all reach the selected provider together', async () => {
  const { create } = require('../src/core/ai-runner');
  const runner = create({
    providers: require('../src/providers'), planner: require('../src/planner'), swarmRouter: new SwarmRouter(), quitGate: new Gate(),
    settings: { available: ['codex'] }, tuningOf: () => null, send() {}, swarmFor: () => null,
    doing: { signal: () => null, watchRun: () => null },
    libraryShelf: { forRun: () => true },
    libraryTexts: { ready: async () => {}, stageRun: dir => 'library@' + dir },
    budget: { runAI: async (id, prompt, options) => ({ output: options.stageRefs('tmp') }) },
  });
  const result = await runner.runAI('codex', 'write', { mode: 'plan', request: 'r',
    stageRefs: dir => 'attachment@' + dir + ' ',
    stageContext: (dir, id) => id + '-chapters@' + dir + ' ',
  });
  assert.equal(result.output, 'attachment@tmp codex-chapters@tmp library@tmp');
});
