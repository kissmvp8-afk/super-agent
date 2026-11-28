'use strict';
// Works through approved outlines (docs/desktop-planning-design.md, steps 5-6; docs/desktop-flow.md). The rules live in the backend's
// work ledger (super_agent/local_work.py): the worker asks it what to do, again and again, and runs what it hands out. A step can only
// BEGIN under the user's live start approval, and each step goes to the provider and model its module was dispatched to (recorded in the
// ledger; the worker never chooses one).
//   write   the writing AI in the module's own lane (workspace.js); afterwards the lane is recorded as a version;
//   review  the checking AI on a throwaway copy of exactly that version; it judges every acceptance criterion with evidence;
//   merge   a finished module goes into the main work copy (a conflict goes back to its writer, through the ledger).
// Modules run side by side: the ledger hands out a step for every module that can begin (its prerequisites are done and merged), and
// the worker keeps asking while steps run. Several requests can be worked on at once, each with its own loop and work copy.
// A provider the app holds back (its quota is low: main.js) runs one step at a time across all requests: while it has a step running,
// its modules wait.
// Stop ends a request's approval in the ledger: the steps that are running finish, nothing new begins. kill() also cancels the running
// programs; their half-done changes are thrown away (each lane goes back to its last recorded version) and the steps count for nothing.

const path = require('node:path');
const { splitReport } = require('./floor-mail');
const { SingleFlight } = require('./single-flight');
const { Workspace } = require('./workspace');
const { scanExports } = require('./exports');

const STOPPING_ACTIONS = new Set(['finished', 'stopped', 'wait_person', 'blocked']);
const IDLE_WAIT_MS = 30 * 1000;   // nothing can begin only because a held-back provider is busy elsewhere: look again at the latest then
const TRANSIENT_ERROR = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|\b502\b|\b503\b|\b504\b/i;

class Worker {
  // call(method, params): the backend (params carry the request's project folder); run: planner.run; workRoot: where work copies live;
  // secretOf(id); reuse(ids): the checked packages of reused modules (library.js); onEvent(kind, payload); askAgain(request, folder): the
  // native question when the approval ran out, which starts a new approval itself (true) or not (false); held(): the providers held back
  // now (a Set or array of ids); helpers(): [{provider, model}] the AIs that may take over a module the checks keep failing (出错先自救).
  constructor({ call, run, workRoot, secretOf, reuse = async () => [], onEvent = () => {}, askAgain = async () => false,
    held = () => [], helpers = () => [], helperOrders = null, preflight = null, stageRefs = null, syncIncludes = null,
    placeReviewPreview = null, gotchasFor = null, briefFor = null, layeredContextFor = null,
    broker = null, executionBroker = null, captureRoot = null, importEvidence = null,
    maxParallelFor = null, floorManager = null, onModuleVerified = null, workspaceOptions = {}, retryDelayMs = 1500 }) {
    Object.assign(this, {
      call, run, workRoot, broker, executionBroker, captureRoot, importEvidence, secretOf, reuse, onEvent, askAgain, held, helpers, helperOrders,
      preflight, stageRefs, syncIncludes, placeReviewPreview,
      gotchasFor, briefFor, layeredContextFor, maxParallelFor, floorManager, onModuleVerified, workspaceOptions, retryDelayMs,
    });
    this.actives = new Map();   // request -> {request, folder, controller, stopping, steps: Map(step -> {module, provider, kind}), done}
    this.wakers = new Set();    // loops waiting for any step anywhere to finish
    this.recoveries = new SingleFlight();
    this.gateFingerprints = new Map();   // "request:module" -> { fp, count } for Auto-fix loop dedupe (#21)
  }

  // busy(): is anything being worked on; busy(request): is this request.
  busy(request) { return request === undefined ? this.actives.size > 0 : this.actives.has(request); }

  // current(request): {request, folder, stopping, steps} of that request, or null; current(): every request being worked on.
  current(request) {
    const view = a => ({ request: a.request, folder: a.folder, stopping: a.stopping,
      steps: [...a.steps.entries()].map(([step, s]) => ({ step, ...s })) });
    if (request !== undefined) return this.actives.has(request) ? view(this.actives.get(request)) : null;
    return [...this.actives.values()].map(view);
  }

  // The providers with a step running now, in any request.
  runningProviders() {
    const out = new Set();
    for (const a of this.actives.values()) for (const s of a.steps.values()) out.add(s.provider);
    return out;
  }

  workspace(request) { return Workspace.for(this.workRoot, request, this.workspaceOptions); }

  // Steps a previous run of the app began but could not finish count for nothing; every lane goes back to its last version.
  recover(request, folder) {
    if (this.busy(request)) return this.recoveries.wait(request) || Promise.resolve();
    return this.recoveries.run(request, async () => {
      const { steps } = await this.call('work.interrupted', { folder, request });
      if (!steps.length) return;
      const ws = this.workspace(request);
      if (ws.exists()) {
        await ws.reset();
        await ws.resetLanes();
      }
      await this.call('work.abandon', { folder, request, steps });
    });
  }

  // Begin working on a request (the caller already has the user's approval and called work.start). Returns at once; the loop runs on.
  begin(folder, request) {
    if (this.actives.has(request)) throw new Error('这条需求正在做');
    const recovery = this.recover(request, folder);
    const active = { request, folder, controller: new AbortController(), approvals: new AbortController(), stopping: false, steps: new Map() };
    this.actives.set(request, active);
    active.done = recovery.then(() => this.loop(active)).catch(async error => {
      await this.call('work.stop', { folder, request, reason: 'stopped' }).catch(() => {});   // nothing can go on; the approval ends
      this.onEvent('error', { request, message: error.message || String(error) });
    }).finally(() => {
      this.actives.delete(request);
      this.wake();
      this.onEvent('changed', { request, running: false });
    });
    this.onEvent('changed', { request, running: true });
    return active.done;
  }

  async stop(request, reason = 'stopped', folder = null) {
    const active = this.actives.get(request);
    const result = await this.call('work.stop', { folder: active ? active.folder : folder, request, reason });
    if (active) {
      active.stopping = true;
      active.approvals.abort();
      this.wake();
      this.onEvent('changed', { request, running: true, stopping: true });
    }
    return result;
  }

  async stopAll(reason = 'stopped') {
    await Promise.all([...this.actives.keys()].map(r => this.stop(r, reason).catch(() => {})));
  }

  // Stop now: end the approval and cancel the running programs (their unfinished changes are discarded).
  async kill(request, reason = 'closed') {
    await this.stop(request, reason);
    const active = this.actives.get(request);
    if (active) active.controller.abort();
  }

  async killAll(reason = 'closed') {
    await Promise.all([...this.actives.keys()].map(r => this.kill(r, reason).catch(() => {})));
  }

  async wait(request) {
    if (request !== undefined) {
      const active = this.actives.get(request);
      if (active) await active.done;
      return;
    }
    await Promise.all([...this.actives.values()].map(a => a.done));
  }

  wake() {
    for (const resolve of this.wakers) resolve();
    this.wakers.clear();
  }

  idle(ms = IDLE_WAIT_MS) {
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); this.wakers.delete(done); resolve(); };
      const timer = setTimeout(done, ms);
      this.wakers.add(done);
    });
  }

  // A step is committed by work.next before its reply reaches the desktop. Count that
  // reservation until its provider is known and the real step has been registered.
  async nextStep(active) {
    const { folder, request } = active;
    const peers = [...this.actives.values()];
    const project = peers.filter(a => a.folder === folder);
    const cap = typeof this.maxParallelFor === 'function' ? this.maxParallelFor(folder) : null;
    const held = new Set(this.held() || []);
    const selecting = held.size > 0 && peers.find(a => a.claim);
    const full = Number.isInteger(cap) && cap >= 1 &&
      project.reduce((count, a) => count + a.steps.size + (a.claim ? 1 : 0), 0) >= cap;
    if (selecting || full) {
      const previous = selecting || project.find(a => a.claim);
      await (previous?.claim || this.idle());
      return null;
    }
    const { promise, resolve } = Promise.withResolvers();
    active.claim = promise;
    try {
      const running = this.runningProviders();
      const skip = [...held].filter(provider => running.has(provider));
      const helpers = this.helpers() || [];
      const step = await this.call('work.next', {folder, request, skip, helpers,
        ...(this.helperOrders ? {helper_orders:this.helperOrders(helpers)} : {})});
      if (step.action === 'write' || step.action === 'review') {
        active.steps.set(step.step, {name:step.name, module:step.module, provider:step.provider, kind:step.action});
      } else if (step.action === 'busy' && skip.length) {
        const stillRunning = this.runningProviders();
        if (skip.some(provider => !stillRunning.has(provider))) return null;
      }
      return step;
    } finally {
      delete active.claim;
      resolve();
    }
  }

  async loop(active) {
    const { request, folder } = active;
    const ws = this.workspace(request);
    await ws.create(folder);
    const running = new Map();   // step -> its promise
    for (;;) {
      if (active.controller.signal.aborted && !running.size) return;
      const step = await this.nextStep(active);
      if (!step) continue;
      this.onEvent('changed', { request, running: true, stopping: active.stopping });
      if (step.action === 'merge') {
        await this.merge(ws, active, step);
        continue;
      }
      if (step.action === 'write' || step.action === 'review') {
        const promise = this.perform(ws, active, step).finally(() => {
          running.delete(step.step);
          active.steps.delete(step.step);
          this.wake();
        });
        running.set(step.step, promise);
        continue;
      }
      // nothing new can begin now
      if (running.size) {
        await Promise.race(running.values());
        continue;
      }
      if (step.action === 'busy') {   // only held-back providers that are busy in another request
        if (active.stopping) return;
        await this.idle();
        continue;
      }
      if (step.action === 'ask_again') {
        if (active.stopping || !(await this.askAgain(request, folder))) return;
        continue;
      }
      if (STOPPING_ACTIONS.has(step.action)) {
        this.onEvent('paused', { request, action: step.action });
        return;
      }
      throw new Error('不认识的下一步：' + step.action);
    }
  }

  async merge(ws, active, step) {
    const { request, folder } = active;
    const result = await ws.integrate(step.module, '并入模块 ' + (step.module + 1) + '：' + step.name);
    if (result.commit) await this.call('work.merged', { folder, request, module: step.module, commit: result.commit });
    else await this.call('work.merged', { folder, request, module: step.module, conflict: result.conflict, files: result.files });
    this.onEvent('merged', { request, module: step.module, conflict: Boolean(result.conflict) });
    this.refreshBoards(request).catch(() => {});
  }

  async perform(ws, active, step) {
    const { request, folder } = active;
    let snapshot = null, executed = false;
    const manager = this.floorManager?.();
    const report = async (outcome, extra = {}) => {
      const mail = manager && extra.output ? splitReport(extra.output) : null;
      if (mail && manager.buildReport) mail.clean = manager.buildReport(folder, request, step, mail.clean);
      const done = await this.call('work.finish', { folder, request, step: step.step, outcome, executed, ...extra, ...(mail ? { output: mail.clean } : {}) });
      if (mail?.messages.length && ['ok', 'changes'].includes(done?.outcome)) {
        await manager.deliver(folder, request, mail.messages).catch(e => this.onEvent('error', { request, message: e.message }));
      }
      return done;
    };
    try {
      const options = {
        folder,
        purpose: path.basename(folder) + ' · ' + step.name + (step.action === 'write' ? ' · 编写' : ' · 检查'),
        mode: step.action, model: step.model, secret: this.secretOf(step.provider), signal: active.controller.signal, approvalSignal: active.approvals.signal,
        onExecuted: () => { executed=true; },
        onStart: () => { active.steps.get(step.step).lastActivity = Date.now(); },
        onProgress: meta => {
          active.steps.get(step.step).lastActivity = Date.now();
          const progress = meta && typeof meta === 'object'
            ? { phase: meta.phase, captured_bytes: meta.captured_bytes, truncated: meta.truncated }
            : {};
          this.onEvent('progress', { request, module: step.module, kind: step.action, ...progress });
        },
      };
      let prompt = step.prompt + (manager ? manager.context(folder, request, step.name, step.professional === true) : '');
      let before = null;
      if (step.action === 'write') {
        options.cwd = await ws.lane(step.module);
        await ws.laneRefresh(step.module).catch(() => false);   // other modules' merged work, when it merges cleanly
        await ws.shareDeps(folder, options.cwd, { copy: true });
        if (typeof this.syncIncludes === 'function') this.syncIncludes(ws, folder, options.cwd);
        before = await ws.laneHead(step.module);
        ws.placeReuse(step.reuse && step.reuse.length ? await this.reuse(step.reuse) : [], options.cwd);   // read-only reference, never recorded
        if (step.live) {   // the notice board and inbox, kept up to date while it works (refreshBoards)
          ws.placeBoard(options.cwd, step.live);
          (active.boards || (active.boards = new Map())).set(step.step, options.cwd);
        }
        if (typeof this.stageRefs === 'function') {
          const add = this.stageRefs(request, options.cwd);
          if (typeof add === 'string' && add) prompt += add;
        }
        if (typeof this.layeredContextFor === 'function') {
          const folderMatch = /^这个模块的文件夹：(modules\/[a-z0-9-]+)\/$/m.exec(step.prompt || '');
          const layered = this.layeredContextFor({ folder, query: step.prompt, moduleQuery: step.name, targetPaths: folderMatch ? [folderMatch[1]] : [] });
          if (typeof layered === 'string' && layered) prompt += layered;
        } else {
          if (typeof this.briefFor === 'function') {
            const briefText = this.briefFor(folder, step.prompt);
            if (typeof briefText === 'string' && briefText) prompt += briefText;
          }
          if (typeof this.gotchasFor === 'function') {
            const tips = this.gotchasFor(folder) || [];
            if (tips.length) {
              prompt += '\n\n本项目之前踩过并已验证的避坑经验（写代码时请避开这些坑）：\n' + tips.map(t => '- ' + t).join('\n');
            }
          }
        }
      } else {
        snapshot = await ws.snapshot(step.commit);
        ws.shareDeps(folder, snapshot);
        if (typeof this.syncIncludes === 'function') this.syncIncludes(ws, folder, snapshot);
        if (typeof this.placeReviewPreview === 'function') this.placeReviewPreview(request, step.module, snapshot);
        options.cwd = snapshot;
        if (step.since && step.since !== step.commit) {   // a recheck: show only what changed since the version checked last time
          const diff = await ws.diffText(step.since, step.commit).catch(() => '');
          if (diff.trim()) prompt += '\n\n上一版到这一版的改动（git diff）：\n```diff\n' + diff + '\n```';
        }
      }
      const broker = typeof this.executionBroker === 'function'
        ? this.executionBroker()
        : this.executionBroker !== null && typeof this.executionBroker === 'object'
          ? this.executionBroker
          : this.broker;
      if (!broker || typeof broker.confirm !== 'function' || typeof broker.admit !== 'function' || typeof broker.claim !== 'function')
        throw new Error('缺少执行代理，无法执行');
      const actionId = step.action_id;
      // OPEN: work.next 的 step 字典须由后端补上已注册动作的 action_id（register_action 的返回值），否则每个 pilot 步骤都按失败关闭。
      if (typeof actionId !== 'string' || !actionId) throw new Error('步骤没有绑定已注册的执行动作，无法执行');
      const confirmed = await broker.confirm(actionId);
      if (!confirmed || confirmed.issued !== true) throw new Error('执行未获确认');
      const admitted = await broker.admit(actionId);
      if (!admitted || admitted.admitted !== true) throw new Error('执行未获准入');
      const authority = await broker.claim(actionId);
      // 已核实：budget.js 第 160 行以同一 options 调用 run(id, prompt, options)，main.js runAI 展开透传 options。
      options.broker = broker;
      options.authority = authority;
      options.captureRoot = this.captureRoot;
      options.importEvidence = this.importEvidence;
      const result = await this.run(step.provider, prompt, options);
      const evidence = Object.freeze({
        outcome: result.outcome,
        exit_code: result.exit_code,
        captured_bytes: result.captured_bytes,
        truncated: result.truncated,
        raw_artifact_digest: result.raw_artifact_digest,
        sanitized_artifact_digest: result.sanitized_artifact_digest,
      });
      if (step.action === 'write') {
        const commit = await ws.laneCommit(step.module, '模块 ' + (step.module + 1) + '：' + step.name + '（第 ' + step.round + ' 轮）');
        const files = (await ws.changesBetween(before, commit)).files.map(f => f.path);   // the ledger checks they stay in the module's folder
        let gateExtra = {};
        if (typeof this.preflight === 'function') {
          const gate = await this.preflight({ request, module: step.module, cwd: options.cwd, files, commit, folder }).catch(() => null);
          const fpKey = request + ':' + step.module;
          if (gate) {
            if (!gate.ok && Array.isArray(gate.problems) && gate.problems.length) {
              // Auto-fix failure fingerprint dedupe (#21): stop spinning on identical repeated gate errors after 2 rounds.
              const fp = gate.problems.slice(0, 3).join('|').slice(0, 240);
              const prev = this.gateFingerprints.get(fpKey);
              const count = prev && prev.fp === fp ? prev.count + 1 : 1;
              this.gateFingerprints.set(fpKey, { fp, count, folder, request, module: step.module, name: step.name });
              const problems = count >= 2
                ? [...gate.problems, `（相同体检报错已连续出现 ${count} 轮未消解，请换思路彻底定位根因，切勿重复相同改法）`]
                : gate.problems;
              gateExtra = { gate_problems: problems };
            } else {
              this.gateFingerprints.delete(fpKey);
              if (gate.summary) gateExtra = { gate_evidence: gate.summary };
            }
          }
        }
        // what the module's code really offers, read by the app (not the AI's own account): for the board and the next prompts
        const exports = step.live ? scanExports(options.cwd, { folder: step.folder, files }) : null;
        await report('ok', { commit, files, ...gateExtra, ...(exports ? { exports } : {}), evidence });
      } else {
        // OPEN: review 的 verifyReview 过去读原始输出文本；C1 下原始文本不可用，须改由后端按 sanitized_artifact_digest 取净化件复核（后端 owner 的工作），此处不调 verifyReview。
        const finished = await report('ok', { evidence });
        if (finished && finished.outcome === 'ok' && typeof this.onModuleVerified === 'function') {
          Promise.resolve(this.onModuleVerified({ request, folder, module: step.module })).catch(() => {});
        }
      }
    } catch (error) {
      if (step.action === 'write') await ws.laneReset(step.module).catch(() => {});
      if (error?.aborted) await report('stopped').catch(() => {});
      else await report('failed', { message: error instanceof Error ? error.message : String(error) }).catch(() => {});
    } finally {
      if (snapshot) Workspace.discard(snapshot);
      if (active.boards) active.boards.delete(step.step);
      this.refreshBoards(request).catch(() => {});   // the others' boards and inboxes now show this step
    }
  }

  // Rewrite the notice board and inbox of every writing step of `request` that is running (after a step finished, a module was
  // merged, or the user sent a message), so the AIs see it while they work.
  async refreshBoards(request) {
    const active = this.actives.get(request);
    if (!active || !active.boards || !active.boards.size) return;
    const lives = await this.call('work.live', { folder: active.folder, request });
    const ws = this.workspace(request);
    for (const live of Array.isArray(lives) ? lives : []) {
      const cwd = active.boards.get(live.step);
      if (cwd) { try { ws.placeBoard(cwd, live); } catch { /* the step just ended */ } }
    }
  }
}

module.exports = { Worker, TRANSIENT_ERROR };
