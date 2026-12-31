'use strict';
// LedgerPort 的方法均返回 Promise。listRequests(folder, options?)，其余方法
// (folder, requestId, params?)。params 保留 worker 用的字段名，request 由端口填写。
const assert = require('node:assert/strict');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const request = value => object(value) && text(value.id);
const state = value => object(value) && Array.isArray(value.modules) && typeof value.finished === 'boolean'
  && typeof value.applied === 'boolean';
const stepId = n => Number.isSafeInteger(n) && n > 0;
const next = value => object(value) && text(value.action)
  && (!['write', 'review'].includes(value.action) || stepId(value.step));
const optionalState = value => value === null || state(value);

function check(ok, field) {
  if (!ok) throw new TypeError('LedgerPort 参数或返回值无效: ' + field);
}

// 两个适配器共用输入和响应边界。只检查调用方依赖的最小形状，不重写结果或捕获后端错误。
function createPort(callIn) {
  check(typeof callIn === 'function', 'callIn');
  async function invoke(folder, command, payload, valid) {
    check(text(folder), 'folder');
    const result = await callIn(folder, command, payload);
    check(valid(result), command + ' result');
    return result;
  }

  function scoped(command, valid, validate = () => {}) {
    return async (folder, requestId, params = {}) => {
      check(text(requestId), 'requestId');
      check(object(params) && !('folder' in params) && !('request' in params), 'params');
      validate(params);
      return invoke(folder, command, { ...params, request: requestId }, valid);
    };
  }

  return {
    async listRequests(folder, options = {}) {
      check(object(options) && !('folder' in options), 'options');
      return invoke(folder, 'request.list', options, rows => Array.isArray(rows) && rows.every(request));
    },
    getRequest: scoped('request.get', request),
    getState: scoped('work.state', optionalState),
    nextStep: scoped('work.next', next),
    recordStep: scoped('work.finish', r => object(r) && stepId(r.step) && text(r.outcome), p => {
      check(stepId(p.step), 'step');
      check(['ok', 'failed', 'stopped'].includes(p.outcome), 'outcome');
    }),
    // proposeDelivery 供 Workspace.propose 的 readReview 读快照，此时可能还没有摘要。
    // 摘要只校验格式并原样透传。签发、比对、审批和写盘始终归 Workspace / 主进程。
    // Python 没有 work.propose，work.applied 只在写回后登记文件。
    proposeDelivery: scoped('work.state', optionalState, p => {
      if ('targetDigest' in p) check(text(p.targetDigest), 'targetDigest');
    }),
    applyDelivery: scoped('work.applied', state, p => {
      check(text(p.targetDigest), 'targetDigest');
      check(Array.isArray(p.files) && p.files.every(text), 'files');
    }),
    flowStats: scoped('work.flow_stats', r => r === null || (object(r) && Number.isInteger(r.steps) && Number.isFinite(r.started))),
    stopRequest: scoped('work.stop', r => object(r) && typeof r.stopped === 'boolean' && typeof r.running === 'boolean', p => {
      check(p.reason === undefined || ['stopped', 'closed'].includes(p.reason), 'reason');
    }),
  };
}

function createPythonLedgerAdapter({ callIn }) {
  return createPort(callIn);
}

// seed: [{ folder, request: { id, text, ... }, state, steps, stats }]。state: null 表示未开工。
// steps 是预排的 write/review 队列，不在这里复刻调度、审批或 AI 报告解析。
function createMemoryLedgerAdapter(seed = []) {
  const projects = new Map();
  for (const row of structuredClone(seed)) {
    const { folder, request: item, steps = [], stats = {} } = row;
    check(text(folder) && request(item) && Array.isArray(steps), 'seed');
    if (!projects.has(folder)) projects.set(folder, new Map());
    const project = projects.get(folder);
    check(!project.has(item.id), 'duplicate requestId');
    check(steps.every(s => next(s) && ['write', 'review'].includes(s.action)), 'seed.steps');
    check(new Set(steps.map(s => s.step)).size === steps.length, 'duplicate step');
    const work = row.state === null ? null : {
      modules: [], finished: false, applied: false, applied_files: [], runs: [], running: null,
      grant: { active: !row.state?.finished, ended: null }, ...row.state,
    };
    const now = Date.now() / 1000;
    project.set(item.id, { item, work, steps, stats: work && {
      started: now, steps: 0, finished: work.finished ? now : null, applied: work.applied ? now : null, ...stats,
    } });
  }

  function run(folder, command, p) {
    const project = projects.get(folder);
    if (command === 'request.list') {
      const rows = Array.from(project?.values() || [], ({ item, work, stats }) => ({
        ...item, work: work && { finished: work.finished, applied: work.applied, started_at: stats.started,
          finished_at: stats.finished, applied_at: stats.applied },
      }));
      return p.all === true ? rows : rows.slice(-100);
    }
    const row = project?.get(p.request);
    if (!row) throw new Error('找不到这条需求');
    const { item, work, steps, stats } = row;
    if (command === 'request.get') return item;
    if (command === 'work.state') return work;
    if (command === 'work.flow_stats') return stats;
    if (!work) throw new Error('需求尚未开工');

    const now = Date.now() / 1000;
    switch (command) {
      case 'work.next': {
        if (work.finished) return { action: 'finished' };
        const busy = { action: 'busy', steps: work.runs.map(r => r.step) };
        if (!work.grant.active) return work.running ? busy : { action: 'stopped' };
        if (!steps.length && !work.running) {
          if (row.blocked) return { action: 'blocked', module: row.blocked.module };
          work.finished = true;
          work.grant = { active: false, ended: 'finished' };
          stats.finished = now;
          return { action: 'finished' };
        }
        const index = steps.findIndex(s => !p.skip?.includes(s.provider) && !work.runs.some(r => r.module === s.module));
        if (index < 0) return busy;
        const [step] = steps.splice(index, 1);
        work.runs.push({ step: step.step, kind: step.action, module: step.module, provider: step.provider, model: step.model });
        work.running = work.runs[0];
        return step;
      }
      case 'work.finish': {
        const index = work.runs.findIndex(r => r.step === p.step);
        if (index < 0) throw new Error('步骤未开始或已结束');
        const [run] = work.runs.splice(index, 1);
        // 未排入重试时，失败或被取消的最后一步不能把需求推进到可交付状态。
        if (p.outcome !== 'ok' && !steps.some(s => s.module === run.module)) row.blocked = run;
        work.running = work.runs[0] || null;
        stats.steps++;
        return { step: p.step, outcome: p.outcome, summary: p.message || p.output || '' };
      }
      case 'work.applied':
        if (!work.finished || work.applied || work.running) throw new Error('需求未完成或已交付');
        work.applied = true;
        work.applied_files = [...new Set([...work.applied_files, ...p.files])];
        stats.applied = now;
        return work;
      case 'work.stop': {
        const stopped = work.grant.active;
        if (stopped) work.grant = { active: false, ended: p.reason || 'stopped' };
        return { stopped, running: !!work.running };
      }
      default: throw new Error('未知账本命令: ' + command);
    }
  }

  return createPort((folder, command, payload) => structuredClone(run(folder, command, payload)));
}

// 自检会消耗专用夹具，只在隔离测试库运行：
// await assertLedgerContract(createMemoryLedgerAdapter(ledgerContractSeed()))
// 其他后端按同样顺序准备未开工、已授权、已完成的需求，把目录和三个实际 ID 作为第二个参数传入。
const fixture = { folder: 'ledger-contract-fixture', pending: 'pending', active: 'active', ready: 'ready' };
function ledgerContractSeed() {
  const { folder, pending, active, ready } = fixture;
  return [
    { folder, request: { id: pending }, state: null },
    { folder, request: { id: active }, steps: [{ action: 'write', step: 1, module: 0 }] },
    { folder, request: { id: ready }, state: { finished: true } },
  ];
}

async function assertLedgerContract(port, { folder, pending, active, ready } = fixture) {
  for (const name of Object.keys(createPort(() => {}))) assert.equal(typeof port[name], 'function', name);
  await assert.rejects(port.listRequests(' '), /folder/);
  await assert.rejects(port.getState(folder, ''), /requestId/);
  const rows = await port.listRequests(folder, { all: true });
  assert.deepEqual(rows.map(r => r.id), [pending, active, ready]);
  assert.equal((await port.getRequest(folder, pending)).id, pending);
  assert.equal(await port.getState(folder, pending), null);
  assert.equal(await port.flowStats(folder, pending), null);
  await assert.rejects(port.getState(folder + '-other', active));

  const step = await port.nextStep(folder, active);
  assert.equal(step.action, 'write');
  assert.equal((await port.getState(folder, active)).running.step, step.step);
  assert.deepEqual(await port.stopRequest(folder, active), { stopped: true, running: true });
  const receipt = { step: step.step, outcome: 'stopped' };
  assert.equal((await port.recordStep(folder, active, receipt)).outcome, 'stopped');
  await assert.rejects(port.recordStep(folder, active, receipt));
  assert.equal((await port.nextStep(folder, active)).action, 'stopped');
  assert.equal((await port.flowStats(folder, active)).steps, 1);

  assert.equal((await port.proposeDelivery(folder, ready)).finished, true);
  const delivery = { targetDigest: 'fixture-digest', files: ['result.txt'] };
  await assert.rejects(port.applyDelivery(folder, ready, { ...delivery, targetDigest: ' ' }), /targetDigest/);
  assert.equal((await port.applyDelivery(folder, ready, delivery)).applied, true);
  assert.deepEqual((await port.getState(folder, ready)).applied_files, delivery.files);
  await assert.rejects(port.applyDelivery(folder, ready, delivery));
  return true;
}

module.exports = { createPythonLedgerAdapter, createMemoryLedgerAdapter, assertLedgerContract, ledgerContractSeed };
