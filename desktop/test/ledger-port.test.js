'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createPythonLedgerAdapter, createMemoryLedgerAdapter, assertLedgerContract, ledgerContractSeed,
} = require('../src/core/ledger-port');

const folder = '/work/project', id = 'r1';
const done = { modules: [], finished: true, applied: false };
const delivery = { files: ['index.js'], targetDigest: 'digest-1' };

test('Python 端口逐项映射现有命令，保留参数、额外字段和返回对象', async () => {
  const options = { all: true, modules: true };
  const next = { skip: ['busy'], helpers: [{ provider: 'local' }], final: true, helper_orders: {} };
  const receipt = { step: 2, outcome: 'ok', output: 'done', executed: true, model_default: true, files: [] };
  const cases = [
    ['listRequests', 'request.list', options, [{ id }]],
    ['getRequest', 'request.get', {}, { id, text: 'test' }],
    ['getState', 'work.state', {}, null],
    ['getState', 'work.state', {}, { ...done, weak: ['note'] }],
    ['nextStep', 'work.next', next, { action: 'write', step: 2 }],
    ['recordStep', 'work.finish', receipt, { step: 2, outcome: 'changes', summary: 'retry' }],
    ['proposeDelivery', 'work.state', {}, done],
    ['applyDelivery', 'work.applied', delivery, { ...done, applied: true }],
    ['flowStats', 'work.flow_stats', {}, null],
    ['flowStats', 'work.flow_stats', {}, { started: 10, steps: 2, waits: [] }],
    ['stopRequest', 'work.stop', { reason: 'closed' }, { stopped: true, running: false }],
  ];
  for (const [method, command, params, result] of cases) {
    const calls = [];
    const port = createPythonLedgerAdapter({ callIn: async (...args) => { calls.push(args); return result; } });
    const list = method === 'listRequests';
    const args = list ? [folder, params] : [folder, id, params];
    assert.equal(await port[method](...args), result);
    assert.deepEqual(calls, [[folder, command, list ? params : { request: id, ...params }]]);
    assert.ok(!('request' in params));
  }
});

test('Python 同步异常和异步拒绝原样传出，不重试', async () => {
  const error = Object.assign(new Error('failed'), { code: 'BACKEND', detail: { id } });
  let count = 0;
  const port = createPythonLedgerAdapter({ callIn() {
    if (++count === 1) throw error;
    return Promise.reject(error);
  } });
  await assert.rejects(port.getState(folder, id), e => e === error);
  await assert.rejects(port.nextStep(folder, id), e => e === error);
  assert.equal(count, 2);
});

test('无效参数不进入后端，无效响应不交给调用方', async () => {
  const callIn = test.mock.fn(() => ({}));
  const port = createPythonLedgerAdapter({ callIn });
  await assert.rejects(port.listRequests('  '), /folder/);
  await assert.rejects(port.getState(folder, null), /requestId/);
  await assert.rejects(port.nextStep(folder, id, { request: 'other' }), /params/);
  await assert.rejects(port.recordStep(folder, id, { step: 0, outcome: 'ok' }), /step/);
  await assert.rejects(port.recordStep(folder, id, { step: 1, outcome: 'bad' }), /outcome/);
  await assert.rejects(port.proposeDelivery(folder, id, { targetDigest: ' ' }), /targetDigest/);
  await assert.rejects(port.applyDelivery(folder, id, { files: [] }), /targetDigest/);
  await assert.rejects(port.applyDelivery(folder, id, { ...delivery, files: [''] }), /files/);
  assert.equal(callIn.mock.callCount(), 0);
  for (const method of ['listRequests', 'getState', 'nextStep', 'flowStats', 'stopRequest']) {
    await assert.rejects(method === 'listRequests' ? port[method](folder) : port[method](folder, id), /result/);
  }
});

test('内存账本通过完整契约，自检能发现方法缺失和行为不符', async () => {
  const fixture = () => createMemoryLedgerAdapter(ledgerContractSeed());
  assert.equal(await assertLedgerContract(fixture()), true);
  await assert.rejects(assertLedgerContract({ ...fixture(), nextStep: null }), /nextStep/);
  await assert.rejects(assertLedgerContract({ ...fixture(), stopRequest: async () => ({ stopped: true, running: false }) }),
    { code: 'ERR_ASSERTION' });
});

test('内存账本隔离同号需求与外部引用，派出、回执、交付和统计保持一致', async () => {
  const step = { action: 'write', step: 1, provider: 'local', module: 0 };
  const seed = [{ folder, request: { id }, steps: [step] }, { folder: 'other', request: { id }, state: null }];
  const port = createMemoryLedgerAdapter(seed);
  step.step = 7;
  assert.equal(await port.getState('other', id), null);
  await assert.rejects(port.applyDelivery(folder, id, delivery));
  assert.equal((await port.nextStep(folder, id, { skip: ['local'] })).action, 'busy');
  const issued = await port.nextStep(folder, id);
  assert.equal(issued.step, 1);
  issued.step = 8;
  assert.deepEqual(await port.nextStep(folder, id), { action: 'busy', steps: [1] });
  await port.recordStep(folder, id, { step: 1, outcome: 'ok' });
  assert.equal((await port.nextStep(folder, id)).action, 'finished');
  const applied = await port.applyDelivery(folder, id, delivery);
  applied.applied_files.push('other.js');
  assert.deepEqual((await port.getState(folder, id)).applied_files, delivery.files);
  assert.equal((await port.listRequests(folder))[0].work.applied, true);
  const stats = await port.flowStats(folder, id);
  assert.equal(stats.steps, 1);
  assert.ok(stats.started <= stats.finished && stats.finished <= stats.applied);
  assert.equal(seed[0].steps.length, 1);
});

test('并行步骤中有失败时不能因派发队列耗尽而误报完成', async () => {
  const steps = [0, 1].map(module => ({ action: 'write', module, step: module + 1 }));
  const port = createMemoryLedgerAdapter([{ folder, request: { id }, steps }]);
  await port.nextStep(folder, id);
  await port.nextStep(folder, id);
  await port.recordStep(folder, id, { step: 1, outcome: 'failed' });
  assert.equal((await port.getState(folder, id)).running.step, 2);
  await port.recordStep(folder, id, { step: 2, outcome: 'ok' });
  assert.deepEqual(await port.nextStep(folder, id), { action: 'blocked', module: 0 });
  await assert.rejects(port.applyDelivery(folder, id, delivery));
});
