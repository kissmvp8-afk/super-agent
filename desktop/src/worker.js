'use strict';
// Works through approved outlines (docs/desktop-planning-design.md, steps 5-6; docs/desktop-flow.md). The rules live in the backend's
// work ledger (super_agent/local_work.py): the worker asks it what to do, again and again, and runs what it hands out. A step can only
// BEGIN under the user's live start approval, and each step goes to the provider and model its module was dispatched to (recorded in the
// ledger; the worker never chooses one).
//   write   the writing AI in the module's own lane (workspace.js); afterwards the lane is recorded as a version;
//   review  the checking AI on a throwaway copy of exactly that version; it judges every acceptance criterion with evidence;
//   merge   a finished module goes into the main work copy (a conflict goes back to its writer, through the ledger).
//   final   everything is merged: the project's tests run on the whole product, then an AI that took no part looks at it as a picky
//           expert would (成品检查, at most two rounds: the ledger); what it finds goes back to the modules it names.
//   extend  a module the outline forgot (outline-gaps.js): the app adds it with a fitting model, or asks the user first.
// Modules run side by side: the ledger hands out a step for every module that can begin (its prerequisites are done and merged), and
// the worker keeps asking while steps run. Several requests can be worked on at once, each with its own loop and work copy.
// A provider the app holds back (its quota is low: main.js) runs one step at a time across all requests: while it has a step running,
// its modules wait.
// Stop ends a request's approval in the ledger: the steps that are running finish, nothing new begins. kill() also cancels the running
// programs; their half-done changes are thrown away (each lane goes back to its last recorded version) and the steps count for nothing.

const path = require('node:path');
const { splitReport } = require('./floor-mail');
const { SingleFlight } = require('./single-flight');
const { writeTimeNote } = require('./planner');
const { Workspace } = require('./workspace');
const { classifyReview } = require('./risk-classifier');
const { blindReviewer, isRateOrQuotaError } = require('./provider-relay');
const { verifyReview } = require('./professional-report');
const { scanExports } = require('./exports');
const { usable } = require('./answer-repair');
const scope = require('./request-scope');

const STOPPING_ACTIONS = new Set(['finished', 'stopped', 'wait_person', 'blocked']);
const IDLE_WAIT_MS = 30 * 1000;   // nothing can begin only because a held-back provider is busy elsewhere: look again at the latest then
const RATE_LIMIT_ERROR = /\b429\b|rate[\s_-]?limit|too many requests/i;
const TRANSIENT_ERROR = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|\b429\b|\b502\b|\b503\b|\b504\b|rate[\s_-]?limit|too many requests/i;
const LEVEL_DIFFICULTY = Object.freeze({ light: '轻', normal: '常规', hard: '重' });

// The AI programs that can open a picture file themselves; DeepSeek and 智谱 run here as text models.
const SEES_PICTURES = new Set(['claude', 'codex', 'antigravity', 'kimi']);

// A format repair belongs to the exact reviewer that returned the unreadable report.
function checkReviewer(job, result, repair = false) {
  if (!job) return;
  const model = repair || result.actualModel !== undefined ? result.actualModel : result.model;
  const changedProvider = (repair || result.actualProvider !== undefined) && result.actualProvider !== job.provider;
  const changedModel = (repair || model !== undefined) && model !== job.model;
  if (changedProvider || ((repair || job.mode === 'degraded') && (result.modelFallback || changedModel)))
    throw new Error('实际盲审人或型号发生变化，检查结果已作废');
}

class Worker {
  // call(method, params): the backend (params carry the request's project folder); run: planner.run; workRoot: where work copies live;
  // secretOf(id); reuse(ids): the checked packages of reused modules (library.js); onEvent(kind, payload); askAgain(request, folder): the
  // native question when the approval ran out, which starts a new approval itself (true) or not (false); held(): the providers held back
  // now (a Set or array of ids); helpers(): [{provider, model}] the AIs that may take over a module the checks keep failing (出错先自救).
  constructor({ call, run, workRoot, secretOf, reuse = async () => [], onEvent = () => {}, askAgain = async () => false,
    held = () => [], helpers = () => [], helperOrders = null, escalateModel = null, workEffort = null, named = null, pickJob = null, extraRunningProviders = null,
    preflight = null, counterexamples = null, reviewContext = null, stageRefs = null, syncIncludes = null,
    placeReviewPreview = null, gotchasFor = null, briefFor = null, layeredContextFor = null, lessonsFor = null,
    maxParallelFor = null, swarmFor = null, floorManager = null, finalCheck = false, selfLook = false, onModuleVerified = null, onOutOfScope = null, onNewModule = null, onRepair = () => {}, onOutside = () => {}, serverHolds = null, workspaceOptions = {}, retryDelayMs = 1500 }) {
    Object.assign(this, {
      call, run, workRoot, secretOf, reuse, onEvent, askAgain, held, helpers, helperOrders, escalateModel, workEffort, named, pickJob, extraRunningProviders,
      preflight, counterexamples, reviewContext, stageRefs, syncIncludes, placeReviewPreview,
      gotchasFor, briefFor, layeredContextFor, lessonsFor, maxParallelFor, swarmFor, floorManager, finalCheck, selfLook, onModuleVerified, onOutOfScope, onNewModule, onRepair, onOutside, serverHolds, workspaceOptions, retryDelayMs,
    });
    this.outsideRuns = new Map();   // request -> the project's changes being taken into its resting work copy
    this.actives = new Map();   // request -> {request, folder, controller, stopping, steps: Map(step -> {module, provider, kind}), done}
    this.asking = new Map();   // request -> the proposed modules (numbers) the user is being asked about; the other modules go on
    this.wakers = new Set();    // loops waiting for any step anywhere to finish
    this.recoveries = new SingleFlight();
    this.gateFingerprints = new Map();   // "request:module" -> { fp, count } for Auto-fix loop dedupe (#21)
    // The writers' own AI sessions (ai-sessions.js, set by main.js), so the same AI goes on in its session round after round; null: never.
    this.sessions = null;
    this.leadTools = null;   // 开发插件 (lead-tools.js, set by main.js): what a writer may use as it sees fit; null: nothing
  }

  // 界面做完自己看一眼 (2026-12-23, the user; after google-gemini/demolab): the AI that just wrote a page for the first time is shown the
  // app's own pictures of it, at computer and phone width, and may change it once more before the checker sees it. Returns the new commit,
  // or null when there was nothing to look at or change. Its failure costs nothing: the first version stands.
  async lookAtOwn({ ws, step, gate, files, commit, options, provider, session }) {
    if (!this.selfLook || step.role || step.round !== 1 || !gate?.ok || !gate.preview?.captured || typeof this.placeReviewPreview !== 'function') return null;
    if (!SEES_PICTURES.has(provider) || !files.some(f => /\.(?:html?|css|scss|less|jsx|tsx|vue|svelte)$/i.test(f))) return null;
    const { request, signal } = options;
    try {
      const shots = this.placeReviewPreview(request, step.module, options.cwd) || [];
      if (!shots.length) return null;
      this.onEvent('progress', { request, module: step.module, kind: 'write', text: '（正在看自己做的界面截图）\n' });
      const look = '你刚写完模块「' + step.name + '」的界面。软件拍下了它现在的样子：' + shots.join('、') + '。请打开这些图片，像第一次用它的人那样看一遍电脑和手机两版。'
        + '\n有没有文字被切掉或叠在一起、放不下、看不清，手机上挤成一团或点不到，或者看上去还不像一个做完的成品？你觉得该改的，直接在这里改好；只动这个模块自己的界面，功能和验收标准不变。'
        + '\n已经满意就什么都不用改。最后用一句话说你改了什么。';
      const again = { ...options, purpose: options.purpose + ' · 看自己的截图' };
      delete again.resume;
      delete again.onServerWait;
      if (session && this.sessions) again.resume = session;
      const done = await this.run(provider, again.resume ? look : look + '\n\n当时的任务：\n' + step.prompt, again);
      const next = await ws.laneCommit(step.module, '模块 ' + (step.module + 1) + '：' + step.name + '（看过截图再改）');
      if (this.sessions && done?.session) this.sessions.remember(request, step.module, { provider, cwd: options.cwd, id: done.session });
      return (await ws.changesBetween(commit, next)).files.length ? next : null;
    } catch (error) {
      if (signal?.aborted) throw error;
      await ws.laneReset(step.module).catch(() => {});
      this.sessions?.forget(request, step.module);
      return null;
    }
  }

  // busy(): is anything being worked on; busy(request): is this request.
  busy(request) { return request === undefined ? this.actives.size > 0 : this.actives.has(request); }

  // current(request): {request, folder, stopping, steps} of that request, or null; current(): every request being worked on.
  current(request) {
    const view = a => ({ request: a.request, folder: a.folder, stopping: a.stopping, ...(a.final ? { final: { ...a.final } } : {}),
      steps: [...a.steps.entries()].map(([step, s]) => ({ step, ...s })) });
    if (request !== undefined) return this.actives.has(request) ? view(this.actives.get(request)) : null;
    return [...this.actives.values()].map(view);
  }

  // The providers with a step running now, in any request (plus any cross-layer active providers reported by the host).
  runningProviders() {
    const out = new Set();
    for (const a of this.actives.values()) {
      if (a.final?.provider) out.add(a.final.provider);
      for (const s of a.steps.values()) if (s.provider) out.add(s.provider);
    }
    if (typeof this.extraRunningProviders === 'function') {
      const extra = this.extraRunningProviders();
      if (extra) for (const p of extra) if (p) out.add(p);
    }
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
      active.approvals.abort(reason);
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
    if (active) active.controller.abort(reason);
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
    // /swarm N (swarm.js): N modules of this request at once; a request sent without it does one module at a time.
    // (A worker built without swarmFor, as in the tests, keeps the old unlimited default.)
    const asked = typeof this.swarmFor === 'function' ? this.swarmFor(request, 'modules') : undefined;   // 「/swarm 3 分章」 does not reach here
    const own = asked === undefined ? null : Number.isInteger(asked) && asked >= 2 ? asked : 1;
    const full = (Number.isInteger(cap) && cap >= 1 &&
      project.reduce((count, a) => count + a.steps.size + (a.claim ? 1 : 0), 0) >= cap) ||
      (own !== null && active.steps.size + (active.claim ? 1 : 0) >= own);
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
        ...(this.helperOrders ? {helper_orders:this.helperOrders(helpers)} : {}), ...(this.finalCheck ? {final:true} : {}),
        ...(this.onNewModule ? {extend:true, asking:[...(this.asking.get(request) || [])]} : {})});
      if (step.action === 'write' || step.action === 'review') {
        active.steps.set(step.step, {name:step.name, module:step.module, provider:step.provider, model:step.model ?? null, level:step.level ?? null, kind:step.action, startedAt: Date.now()});
      } else if (step.action === 'final') {   // reserved here, so another request sees this provider as busy
        active.final = {round:step.round, provider:step.provider, model:step.model ?? null};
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
    await this.outsideRuns.get(request);   // what changed elsewhere is just being taken in: the work goes on from there
    await ws.create(folder);
    const running = new Map();   // step -> its promise
    try {
      for (;;) {
        if (active.controller.signal.aborted && !running.size) return;
        // the main work copy only changes in this loop, so this is the moment to take in what other requests put into the project
        if (!active.stopping) await this.takeOutside(ws, folder, request).catch(() => {});   // kept for the next turn of the loop
        const step = await this.nextStep(active);
        if (!step) continue;
        this.onEvent('changed', { request, running: true, stopping: active.stopping });
        if (step.action === 'merge') {
          await this.merge(ws, active, step);
          continue;
        }
        if (step.action === 'extend') {
          await this.extend(active, step);
          continue;
        }
        if (step.action === 'final') {
          await this.lookAtWhole(ws, active, step);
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
          // an answer about a proposed module can let something begin before a running step ends
          await Promise.race([...running.values(), ...(this.asking.get(request)?.size ? [this.idle()] : [])]);
          continue;
        }
        if (step.action === 'asking') {   // only the user's answer about a proposed module is left to wait for
          if (active.stopping) return;
          await this.idle();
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
          // noted at the very end: taken in before the work counts as finished (what clashes sends its module back first)
          if (step.action === 'finished' && (await this.takeOutside(ws, folder, request, { last: true }).catch(() => null))?.state === 'conflict') continue;
          this.onEvent('paused', { request, action: step.action, ...(step.decisions ? { decisions: step.decisions } : {}) });
          if (step.action === 'finished') this.recordTrace(folder, request);   // not waited for
          return;
        }
        throw new Error('不认识的下一步：' + step.action);
      }
    } finally {
      if (running.size) {
        active.controller.abort();
        await Promise.allSettled([...running.values()]);
      }
    }
  }

  // 做完就留一行脱敏的运行轨迹（flow-stats.js recordTrace），不用等人点导出。Telemetry: it never delays or fails the work.
  async recordTrace(folder, request) {
    const stats = this.flowStats;
    if (!stats?.enabled || !stats.tracesDir) return;
    try {
      const ledger = await this.call('work.flow_stats', { folder, request });
      const report = ledger?.finished ? stats.report(folder, request, ledger) : null;
      if (report?.runs) stats.recordTrace(report);   // no AI run on record: the numbers would be empty, not zero
    } catch { /* the work itself is done */ }
  }

  // Something else in the project changed (align.js): another request's files, or a newer version of its git. A request at work takes
  // it in at its next step ({state: 'queued'}); one that is resting takes it in now. Resolves what takeOutside() says.
  async takeProject(folder, request, change) {
    const ws = this.workspace(request);
    if (!ws.exists()) return null;   // not begun: its work copy will be made from the project as it is then
    ws.noteOutside(change);
    if (this.actives.has(request)) {
      this.wake();
      return { state: 'queued' };
    }
    const run = (this.outsideRuns.get(request) || Promise.resolve()).then(() => (this.actives.has(request) ? { state: 'queued' }
      : this.takeOutside(ws, folder, request)));
    const settled = run.catch(() => {});
    this.outsideRuns.set(request, settled);
    settled.then(() => { if (this.outsideRuns.get(request) === settled) this.outsideRuns.delete(request); });
    return run;
  }

  // Before a request is delivered: whatever is still noted is taken in first (a resting request only).
  async catchUp(folder, request) {
    await this.outsideRuns.get(request);
    const ws = this.workspace(request);
    if (this.actives.has(request) || !ws.exists() || !ws.outside()) return null;
    return this.takeProject(folder, request, {});
  }

  // Take in what was noted, if anything. The same lines changed on both sides: the finished module that owns the file gets both sides to
  // resolve, as when two modules clash. No finished module for it yet: it stays noted until there is one.
  async takeOutside(ws, folder, request, { last = false } = {}) {
    const noted = ws.outside?.();
    if (!noted) return null;
    const result = await ws.takeIn(folder, noted.files, { since: noted.since });
    if (result.state === 'later') return result;
    if (result.state === 'conflict') {
      const state = await this.call('work.state', { folder, request });
      const busy = new Set([...(this.actives.get(request)?.steps.values() || [])].map(s => s.module));
      const ready = (state?.modules || []).filter(m => m.done && m.merged !== false && !busy.has(m.index));
      const module = (ready.find(m => m.folder && result.files.some(f => f.startsWith('modules/' + m.folder + '/')))
        || ready.findLast(m => (m.files || []).some(f => result.files.includes(f.path || f))) || ready.at(-1));
      if (!module) return { state: 'later' };
      await this.call('work.align', { folder, request, conflict: { module: module.index, commit: result.commit, files: result.files,
        what: noted.what || '项目里新放进来的改动' } });
      await ws.holdConflict(module.index, result);
      result.module = { index: module.index, name: module.name };
    }
    ws.clearOutside();
    this.onOutside({ folder, request, what: noted.what, last, ...result });
    return result;
  }

  // A module the outline forgot. onNewModule says {accept, dispatch, difficulty, kind | reason, told()} at once, or {ask()} when the user
  // decides: that answer may take hours, so the loop goes on without it. No answer (the window closed): asked again at the next start.
  async extend(active, step) {
    const { request, folder } = active;
    const settle = async said => {
      await this.call('work.extend', { folder, request, number: step.number, accept: said.accept,
        ...(said.accept ? { dispatch: said.dispatch, difficulty: said.difficulty, score_kind: said.kind } : { reason: said.reason }) });
      this.onEvent('changed', { request, running: this.actives.has(request) });
      this.refreshBoards(request).catch(() => {});
      await said.told?.();
    };
    const failed = async error => {   // it could not be arranged: whoever waits for it goes on without it
      this.onEvent('error', { request, message: error.message || String(error) });
      await this.call('work.extend', { folder, request, number: step.number, accept: false, reason: '软件没能把它安排进来' }).catch(() => {});
    };
    let said;
    try {
      said = await this.onNewModule({ request, folder, proposal: step });
      if (!said.ask) { await settle(said); return; }
    } catch (error) { await failed(error); return; }
    if (!this.asking.has(request)) this.asking.set(request, new Set());
    const open = this.asking.get(request);
    open.add(step.number);
    Promise.resolve().then(said.ask).then(async answer => {
      if (!answer) return;
      try { await settle(answer); } catch (error) { await failed(error); }
      open.delete(step.number);
    }).catch(error => this.onEvent('error', { request, message: error.message || String(error) })).finally(() => this.wake());
  }

  async merge(ws, active, step) {
    const { request, folder } = active;
    const result = await ws.integrate(step.module, '并入模块 ' + (step.module + 1) + '：' + step.name);
    if (result.commit) await this.call('work.merged', { folder, request, module: step.module, commit: result.commit });
    else await this.call('work.merged', { folder, request, module: step.module, conflict: result.conflict, files: result.files });
    this.onEvent('merged', { request, module: step.module, conflict: Boolean(result.conflict) });
    this.refreshBoards(request).catch(() => {});
  }

  // 成品检查: the project's own tests and a screenshot of the whole product, then a fresh AI on a throwaway copy of it. Whatever goes
  // wrong here is reported as "could not be checked" and never holds up the delivery; a stop counts for nothing.
  async lookAtWhole(ws, active, step) {
    const { request, folder } = active;
    let snapshot = null, answer = null, message = null, gate = null, provider = step.provider, model = step.model ?? null;
    const options = {
      folder, purpose: path.basename(folder) + ' · 成品检查', mode: 'review', library: false, model, secret: this.secretOf(step.provider),
      signal: active.controller.signal, approvalSignal: active.approvals.signal, request, stage: 'final',   // /model 看成品, the outline's fourth drum (request-tuning.js)
      onProgress: text => this.onEvent('progress', { request, module: null, kind: 'final', text: String(text).slice(-4000) }),
    };
    const effort = typeof this.workEffort === 'function' ? this.workEffort(step.provider, model, 'review', 'hard') : null;
    if (effort) options.effort = effort;
    try {
      this.onEvent('changed', { request, running: true, stopping: active.stopping });
      const commit = await ws.head();
      snapshot = await ws.snapshot(commit);
      await ws.shareDeps(folder, snapshot, { copy: true });   // copies: the tests run here and may write into them
      if (typeof this.syncIncludes === 'function') this.syncIncludes(ws, folder, snapshot);
      const files = (await ws.changes()).files.filter(f => f.status !== 'D').map(f => f.path);
      if (typeof this.preflight === 'function') {
        gate = await this.preflight({ request, module: 'final', trials: [], cwd: snapshot, files, commit, folder }).catch(() => null);
      }
      if (gate?.preview?.captured && typeof this.placeReviewPreview === 'function') this.placeReviewPreview(request, 'final', snapshot);
      if (active.controller.signal.aborted || active.stopping) return;
      let prompt = step.prompt + '\n\n真实改动（git diff）：\n' + await ws.diffText(ws.base().commit, commit);
      if (gate && !gate.ok) prompt += '\n\n软件刚在整个成品上跑了自动检查，没有通过。请找出是哪个模块造成的，写进 problems：\n' + String(gate.summary || gate.problems.join('\n')).slice(0, 4000);
      else if (gate?.summary) prompt += '\n\n软件刚在整个成品上跑过自动检查，都通过了，不用重复跑：\n' + String(gate.summary).slice(0, 4000);
      options.cwd = snapshot;
      const result = await this.run(step.provider, prompt, options);
      if (result?.actualProvider) provider = result.actualProvider;   // the AI the person chose for this look, not the one planned
      if (result?.actualModel || result?.model) model = result.actualModel || result.model;
      answer = result.tail;
    } catch (error) {
      if (error?.aborted || active.controller.signal.aborted) return;   // stopped: the next start looks again
      message = error instanceof Error ? error.message : String(error);
    } finally {
      if (snapshot) Workspace.discard(snapshot);
      delete active.final;
      this.wake();
    }
    await this.call('work.final', { folder, request, version: step.version, provider, ...(model ? { model } : {}),
      ...(options.effort ? { effort: options.effort } : {}), ...(answer !== null ? { output: answer } : { message }),
      ...(gate && !gate.ok ? { gate_problems: gate.problems } : {}), ...(this.onNewModule ? { extend: true } : {}) });
    this.onEvent('changed', { request, running: true, stopping: active.stopping });
  }

  // A check whose report cannot be read (one criterion without its judgement, broken JSON) counted as a failed AI and the whole check
  // was made again. Now the same checker, still in front of the same version, puts that one thing right first; the ledger decides
  // either way.
  async readableReview({ request, folder, step, prompt, options, provider }, said) {
    const wrong = async text => (await this.call('work.report_problem', { folder, request, step: step.step, output: text }).catch(() => null))?.problem || null;
    try {
      const { text } = await usable(said, async t => { const problem = await wrong(t); if (problem) throw new Error(problem); }, async words => {
        const { resume, ...rest } = options;
        const fixed = await this.run(provider, words + '\n\n漏判的验收标准请在当前文件夹里真的核对后再补上；核对不了就写 fail，并说明为什么。',
          { ...rest, flowRepair: true });
        checkReviewer(options.blindReview, fixed, true);
        return fixed?.tail || '';
      }, { signal: options.signal, task: prompt, onRepair: fixed => this.onRepair(request, 'check', fixed) });
      return text;
    } catch (error) {
      if (error?.aborted || options.signal?.aborted) throw error;
      return said;
    }
  }

  async perform(ws, active, step) {
    const lease = {};
    const { request, folder } = active;
    let snapshot = null, executed = false;
    const manager = this.floorManager?.();
    let followPrompt = null;   // the shorter prompt when the writer goes on in its own session
    let runProvider = step.provider;
    let effectiveLevel = step.level ?? 'normal';
    let actualModel = step.model ?? null;
    let actualEffort = null, reviewMode = null;
    const report = async (outcome, extra = {}) => {
      const mail = manager && extra.output ? splitReport(extra.output) : null;
      if (mail && manager.buildReport) mail.clean = manager.buildReport(folder, request, step, mail.clean);
      const actual = {
        ...(runProvider && runProvider !== step.provider ? { provider: runProvider } : {}),
        ...(actualModel ? { model: actualModel } : { model_default: true }),
        ...(actualEffort ? { effort: actualEffort } : {}),
        ...(reviewMode ? { review_mode: reviewMode } : {}),
      };
      const done = await this.call('work.finish', { folder, request, step: step.step, outcome, executed, ...(this.onNewModule ? { extend: true } : {}), ...actual, ...extra, ...(mail ? { output: mail.clean } : {}) });
      if (mail?.messages.length && ['ok', 'changes'].includes(done?.outcome)) {
        await manager.deliver(folder, request, mail.messages).catch(e => this.onEvent('error', { request, message: e.message }));
      }
      return done;
    };
    try {
      const fixedDispatch = Boolean(step.role || step.fixed_dispatch || step.fixedDispatch || step.pinned);
      const canPick = typeof this.pickJob === 'function' && (step.action === 'write' || step.action === 'review') && !fixedDispatch;
      const named = !step.role && typeof this.named === 'function' ? this.named({ request, module: step.module, action: step.action }) : null;
      const actualWriter = step.last_writer || active.moduleWriters?.get(step.module) || step.writer || step.author || step.write_provider;
      const reviewing = step.action === 'review';
      const diff = reviewing && ws.reviewDiff ? await ws.reviewDiff(step.commit) : null;
      const context = () => this.reviewContext?.(folder, named?.provider || step.provider, actualWriter) || {
        available: [step.provider, actualWriter, ...(this.helpers() || []).map(h => h.provider)].filter(Boolean),
      };
      const policy = reviewing ? context() : null;
      const risk = reviewing && classifyReview({ ...diff, externalAction: policy.externalAction,
        preflight: step.preflight, alwaysTwo: policy.alwaysTwo || policy.strict || step.professional });
      const baseExclude = [...new Set((reviewing
        ? (risk.requireIndependent ? step.writers?.map(w => w.provider) || [actualWriter] : [])
        : [step.review_provider, step.reviewer].filter(p => p && p !== step.provider && p !== named?.provider)
      ).filter(Boolean))];

      const options = {
        folder, library: !reviewing,
        purpose: path.basename(folder) + ' · ' + step.name + (step.action === 'write' ? ' · 编写' : ' · 检查'),
        mode: step.action, model: step.model, secret: this.secretOf(runProvider), signal: active.controller.signal, approvalSignal: active.approvals.signal,
        request, stage: step.action === 'write' ? 'code' : 'check',   // /model /effort on this request (main.js tunedRun)
        ...(baseExclude.length ? { excludeProviders: baseExclude } : {}),
        // 「/model 模块2 opus」, the outline's drums: this module's own writer or checker (request-tuning.js), not the extra jobs on it
        ...(step.role ? {} : { part: 'module:' + step.module + (step.action === 'write' ? '' : ':check') }),
        serverPart: 'module:' + step.module + ':' + (step.role || step.action),   // whose server tasks and answers these are (server-tools.js scopeOf)
        onExecuted: () => { executed=true; },
        onStart: () => { const cur = active.steps.get(step.step); if (cur) { const now = Date.now(); cur.startedAt ??= now; cur.lastActivity = now; } },
        onServerState: state => {   // put down until a server is done or the person answers: shown on the step
          const cur = active.steps.get(step.step);
          if (!cur) return;
          if (state) cur.waiting = state; else delete cur.waiting;
          this.onEvent('changed', { request, running: true, stopping: active.stopping });
        },
        onProgress: text => {
          const cur = active.steps.get(step.step);
          if (cur) cur.lastActivity = Date.now();
          this.onEvent('progress', { request, module: step.module, kind: step.action, text: String(text).slice(-4000) });
        },
      };

      let difficulty = step.difficulty || LEVEL_DIFFICULTY[effectiveLevel] || '常规';
      let reason = null;
      let escalated = false;
      let spread = false;

      if (canPick) {
        const picked = this.pickJob({ step, active, exclude: baseExclude, lease: named ? null : lease });
        if (picked && typeof picked === 'object' && picked.provider && !baseExclude.includes(picked.provider)) {
          if (picked.provider !== runProvider) {
            runProvider = picked.provider;
            options.secret = this.secretOf(runProvider);
            spread = true;
          }
          if (picked.model !== undefined) options.model = picked.model;
          if (picked.level) effectiveLevel = picked.level;
          if (picked.effort) options.effort = picked.effort;
          if (picked.difficulty) difficulty = picked.difficulty;
          else if (picked.level) difficulty = LEVEL_DIFFICULTY[picked.level] || difficulty;
          if (picked.reason) reason = picked.reason;
          if (picked.spreadFrom) spread = true;
        }
      }

      if (named && !baseExclude.includes(named.provider)) {   // what the person chose for this module wins over the plan and the router
        if (named.provider !== runProvider) { runProvider = named.provider; options.secret = this.secretOf(runProvider); }
        options.model = named.model;
        delete options.effort;
        spread = false;
        reason = '你指定的';
      }

      // All paths (including named, fixed and relayed jobs) pass the same final gate.
      const selectReviewer = (pool, failed = []) => {
        const writer = { provider: actualWriter, model: step.last_writer_model ?? active.writerModels?.get(step.module) };
        const job = blindReviewer({ ...pool, writer, writers: step.writers, preferred: { provider: runProvider, model: options.model },
          requireIndependent: risk.requireIndependent, failed });
        if (job.provider !== runProvider || job.model !== options.model) {
          spread = true;
          delete options.effort;
          reason = job.mode === 'degraded' ? '同厂商降级盲审' : '由独立 AI 盲审';
        }
        reviewMode = job.mode;
        runProvider = job.provider;
        options.blindReview = job;
        options.model = job.model;
        options.secret = this.secretOf(job.provider);
        options.excludeProviders = [...failed, ...(job.mode === 'independent' ? baseExclude : [])];
      };
      if (reviewing) selectReviewer(policy);

      // how hard it thinks (workEffort(provider, model, action, level): providers.workEffort; null sends nothing)
      const baseEffort = (prov, model, lvl = effectiveLevel) =>
        (typeof this.workEffort === 'function' ? this.workEffort(prov, model, step.action, lvl ?? 'normal') : null);
      if (!options.effort) {
        const effort = baseEffort(runProvider, options.model);
        if (effort) options.effort = effort;
      }
      if (step.action === 'write' && typeof this.escalateModel === 'function') {
        // stuck: a thinking level up first, then a stronger model (costs.escalateWrite); an older hook returns only a model
        const prevModel = options.model;
        const prevEffort = options.effort ?? null;
        const upgraded = this.escalateModel({
          provider: runProvider,
          model: options.model,
          effort: options.effort ?? null,
          round: Number(step.round) || 1,
          prompt: step.prompt || '',
          action: step.action,
        });
        const next = upgraded && typeof upgraded === 'object' ? upgraded : { model: upgraded, effort: null };
        if (next.model && next.model !== options.model) {
          options.model = next.model;
          const fresh = baseEffort(runProvider, next.model, 'hard');   // sent back twice: harder than it was scored
          if (fresh) options.effort = fresh; else delete options.effort;
          escalated = true;
        }
        if (next.effort) {
          options.effort = next.effort;
          if (next.effort !== prevEffort) escalated = true;
        }
        if (escalated) {
          const why = options.model !== prevModel ? '卡住升级模型' : '卡住提升思考强度';
          reason = reason ? reason + ' · ' + why : why;
        }
      }

      const syncLiveStep = () => {
        actualModel = options.model ?? null;
        actualEffort = options.effort ?? null;
        if (step.action === 'write') (active.moduleWriters ??= new Map()).set(step.module, runProvider);
        const liveStep = active.steps.get(step.step);
        if (liveStep) {
          liveStep.startedAt ??= Date.now();
          liveStep.provider = runProvider;
          liveStep.model = actualModel;
          liveStep.level = effectiveLevel ?? null;
          liveStep.effort = actualEffort;
          liveStep.difficulty = difficulty || LEVEL_DIFFICULTY[effectiveLevel] || '常规';
          liveStep.reason = reason || null;
          liveStep.escalated = escalated;
          liveStep.spread = spread;
        }
        this.onEvent('changed', { request, running: true, stopping: active.stopping });
      };
      syncLiveStep();

      let prompt = step.prompt + (!reviewing && manager ? manager.context(folder, request, step.name, step.professional === true) : '');
      if (step.action === 'write') prompt += writeTimeNote();
      let before = null;
      // 一条需求只做一件事：发现的别的事不动手，写进「范围外」，由总管合成勾选卡片（request-scope.js）
      if (step.action === 'write' && typeof this.onOutOfScope === 'function') prompt += scope.WRITER_NOTE;
      if (step.action === 'write') {
        options.cwd = await ws.lane(step.module);
        // put down half-way for something running on a server (server-tools.js) when the app closed: what it had done is in the lane already
        const held = this.serverHolds?.held(options) || null;
        if (!held) await ws.laneRefresh(step.module).catch(() => false);   // other modules' merged work, when it merges cleanly
        await ws.shareDeps(folder, options.cwd, { copy: true });
        if (typeof this.syncIncludes === 'function') this.syncIncludes(ws, folder, options.cwd);
        before = held && await ws.changesBetween(held, await ws.laneHead(step.module)).then(() => true, () => false) ? held : await ws.laneHead(step.module);
        if (this.serverHolds) options.onServerWait = async () => {
          await ws.laneCommit(step.module, '模块 ' + (step.module + 1) + '：' + step.name + '（等服务器跑完）');
          this.serverHolds.hold(options, before);
        };
        // 开发插件 (lead-tools.js): tools the writer may use as it sees fit; null while the switch is off
        const lead = step.role ? null : this.leadTools?.forStep({ name: step.name, folder, request, scopeFolder: folder, module: step.module, cwd: options.cwd, check: typeof this.preflight !== 'function' ? null : async () => {
          const { commit, files } = await ws.laneTouched(step.module, before);
          return { files, gate: await this.preflight({ request, module: step.module, trials: [], cwd: options.cwd, files, commit, folder, draft: true }).catch(() => null) };
        }, propose: async () => {
          const state = await this.call('work.state', { folder, request });
          if (!state?.finished) throw new Error('还有模块没做完，不能交付');
          if (state.applied) throw new Error('已经放进项目了');
          return ws.propose(folder);
        } });
        if (lead) {
          options.lead = lead;
          const difficulty = require('./difficulty');
          const band = difficulty.leadBand({ level: effectiveLevel, provider: runProvider, model: options.model, tiers: this.leadTiers?.() });
          if ((Number(step.round) || 1) > 1 || effectiveLevel === 'hard') Object.assign(band, difficulty.downgradeBand(band, (Number(step.round) || 1) > 1 ? 'round' : 'hard'));
          options.leadBand = band.band;
          this.flowStats?.band?.(request, band);
        }
        ws.placeReuse(step.reuse && step.reuse.length ? await this.reuse(step.reuse, folder) : [], options.cwd);   // read-only reference, never recorded
        if (step.live) {   // the notice board and inbox, kept up to date while it works (refreshBoards)
          ws.placeBoard(options.cwd, step.live);
          (active.boards || (active.boards = new Map())).set(step.step, options.cwd);
        }
        // the same AI going on in its own session (ai-sessions.js): the ledger's shorter prompt, without the project context it has
        if (this.sessions && typeof step.followup === 'string' && step.followup) {
          const id = this.sessions.find(request, step.module, { provider: runProvider, cwd: options.cwd });
          if (id) {
            options.resume = id;
            followPrompt = step.followup + (manager ? manager.context(folder, request, step.name, step.professional === true) : '') + writeTimeNote();
          }
        }
        if (typeof this.stageRefs === 'function') {
          const add = this.stageRefs(request, options.cwd, step.prompt, step.module);
          if (typeof add === 'string' && add) { prompt += add; if (followPrompt !== null) followPrompt += add; }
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
        if (diff) prompt += '\n\n相对交付基线的真实改动（git diff）：\n```diff\n' + diff.text + '\n```';
        if (step.since && step.since !== step.commit) {   // a recheck: show only what changed since the version checked last time
          const diff = await ws.diffText(step.since, step.commit).catch(() => '');
          if (diff.trim()) prompt += '\n\n上一版到这一版的改动（git diff）：\n```diff\n' + diff + '\n```';
        }
      }
      // Lessons belong to the writer, never the blind reviewer.
      if (!reviewing && Array.isArray(step.lessons) && step.lessons.length && typeof this.lessonsFor === 'function') {
        const add = await Promise.resolve(this.lessonsFor(step.lessons, folder)).catch(() => '');
        if (typeof add === 'string' && add) prompt += add;
      }
      if (options.resume) this.onEvent('progress', { request, module: step.module, kind: step.action, text: '（接着上一轮的 AI 会话，只发这一轮新的内容）\n' });
      const runOrStartAfresh = async () => {
        if (!options.resume) return this.run(runProvider, prompt, options);
        try {
          return await this.run(runProvider, followPrompt, options);
        } catch (error) {
          if (!error?.resumeMissing || active.controller.signal.aborted) throw error;
          // the program no longer has that session: once more from the beginning, with the whole prompt
          this.sessions.forget(request, step.module);
          delete options.resume;
          await restage();
          return this.run(runProvider, prompt, options);
        }
      };
      const restage = async () => {
        await ws.laneReset(step.module).catch(() => {});
        ws.placeReuse(step.reuse && step.reuse.length ? await this.reuse(step.reuse, folder) : [], options.cwd);
        if (typeof this.syncIncludes === 'function') this.syncIncludes(ws, folder, options.cwd);
        if (typeof this.stageRefs === 'function') this.stageRefs(request, options.cwd, step.prompt, step.module);   // the reset removed the reference images
      };
      const runWithTransientRetry = async () => {
        const maxRetries = 2;
        const rateLimited = new Set();
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await runOrStartAfresh();
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (error?.aborted || active.controller.signal.aborted) throw error;
            if (reviewing && isRateOrQuotaError(error)) {
              rateLimited.add(runProvider);
              selectReviewer(context(), [...rateLimited]);
              options.effort = baseEffort(runProvider, options.model);
              syncLiveStep();
              continue;
            }
            if (attempt >= maxRetries || !TRANSIENT_ERROR.test(msg)) throw error;
            if (step.action === 'write') await restage();
            if (options.resume) {   // the session went on past what was thrown away: start afresh rather than go on with it
              this.sessions.forget(request, step.module);
              delete options.resume;
            }
            let rerouted = false;
            if (!reviewing && canPick && RATE_LIMIT_ERROR.test(msg)) {
              rateLimited.add(runProvider);
              const altExclude = [...new Set([...baseExclude, ...rateLimited])];
              const alt = this.pickJob({ step: { ...step, provider: runProvider, model: options.model, level: effectiveLevel }, active, exclude: altExclude });
              if (alt && typeof alt === 'object' && alt.provider && !altExclude.includes(alt.provider)) {
                const prev = runProvider;
                runProvider = alt.provider;
                options.secret = this.secretOf(runProvider);
                options.excludeProviders = altExclude;
                if (alt.model !== undefined) options.model = alt.model;
                if (alt.level) effectiveLevel = alt.level;
                if (alt.effort) options.effort = alt.effort;
                else {
                  const fresh = baseEffort(runProvider, options.model);
                  if (fresh) options.effort = fresh; else delete options.effort;
                }
                if (alt.difficulty) difficulty = alt.difficulty;
                reason = alt.reason || (prev + ' 限流，分流至 ' + runProvider);
                spread = true;
                rerouted = true;
                syncLiveStep();
              }
            }
            const delay = rerouted ? Math.min(this.retryDelayMs, 200) : (this.retryDelayMs > 0 ? this.retryDelayMs * (attempt + 1) : 0);
            if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
            if (active.controller.signal.aborted) throw error;
          }
        }
      };
      const result = await runWithTransientRetry();
      if (result?.modelFallback || result?.actualModel === null) actualModel = null;
      else if (result?.actualModel || result?.model) actualModel = result.actualModel || result.model;
      if (reviewing) {
        checkReviewer(options.blindReview, result);
        // Pin the actual model (including a resolved catalog name) for any subsequent format-only call.
        options.model = actualModel;
        options.blindReview = { ...options.blindReview, model: actualModel };
      } else {
        runProvider = result?.actualProvider || runProvider;
        (active.moduleWriters ??= new Map()).set(step.module, runProvider);
        (active.writerModels ??= new Map()).set(step.module, actualModel);
      }
      if (step.action === 'write' && typeof this.onOutOfScope === 'function') {
        const found = scope.parseOutOfScope(result.tail);
        if (found.items.length) {
          result.tail = found.clean;
          Promise.resolve(this.onOutOfScope({ request, folder, module: step.module, name: step.name, items: found.items }))
            .catch(e => this.onEvent('error', { request, message: e.message }));
        }
      }
      if (step.action === 'write') {
        let commit = await ws.laneCommit(step.module, '模块 ' + (step.module + 1) + '：' + step.name + '（第 ' + step.round + ' 轮）');
        if (this.sessions) {   // the next round of this module may go on in this session
          if (result?.session) this.sessions.remember(request, step.module, { provider: runProvider, cwd: options.cwd, id: result.session });
          else this.sessions.forget(request, step.module);
        }
        this.serverHolds?.hold(options, null);
        let files = (await ws.changesBetween(before, commit)).files.map(f => f.path);   // the ledger checks they stay in the module's folder
        let gateExtra = {};
        if (typeof this.preflight === 'function') {
          // what the person settled with examples (lead-tools.js) is played back on the page along with the outline's own trials
          const check = () => this.preflight({ request, module: step.module, trials: [...(step.trials || []), ...(this.leadTools?.trialsFor?.(folder, { request, module: step.module }) || [])], cwd: options.cwd, files, commit, folder }).catch(() => null);
          let gate = await check();
          const hunt = async (current) => {
            if (typeof this.counterexamples !== 'function') return current;
            const extra = await this.counterexamples({
              request, module: step.module, cwd: options.cwd, files, commit, folder,
              trials: [...(step.trials || []), ...(this.leadTools?.trialsFor?.(folder, { request, module: step.module }) || [])],
            }).catch(() => null);
            if (!extra || extra.skipped) return current ? { ...current, counterexamples: extra } : current;
            const problems = [...(current?.problems || []), ...(extra.problems || [])].slice(0, 8);
            return {
              ...(current || { ok: true, problems: [], evidence: [], summary: '' }),
              ok: extra.ok !== false && current?.ok !== false,
              problems,
              summary: extra.ok === false ? problems.join('\n') : (current?.summary || ''),
              counterexamples: extra,
            };
          };
          gate = await hunt(gate);
          const looked = await this.lookAtOwn({ ws, step, gate, files, commit, options, provider: runProvider, session: result?.session });
          if (looked) {
            const first = { commit, files, gate };
            commit = looked;
            files = (await ws.changesBetween(before, commit)).files.map(f => f.path);
            gate = await hunt(await check());
            if (!gate?.ok) {   // the second pass broke something the first had right: the first one goes on to the checker
              await ws.laneRewind(step.module, first.commit);
              ({ commit, files } = first);
              gate = await hunt(await check()) || first.gate;
              this.sessions?.forget(request, step.module);
            }
          }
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
              if (gate.summary) gateExtra.gate_evidence = gate.summary;
              if (gate.ok === true) gateExtra.tests_passed = gate.testsPassed === true;
            }
          }
        }
        // what the module's code really offers, read by the app (not the AI's own account): for the board and the next prompts
        const exports = step.live ? scanExports(options.cwd, { folder: step.folder, files }) : null;
        await report('ok', { output: result.tail, commit, files, ...gateExtra, ...(exports ? { exports } : {}) });
      } else {
        const said = await this.readableReview({ request, folder, step, prompt, options, provider: runProvider }, result.tail);
        const output = step.professional && !step.role ? await verifyReview(said, ws, step.commit) : said;
        const finished = await report('ok', { output });
        if (finished && finished.outcome === 'ok' && typeof this.onModuleVerified === 'function') {
          Promise.resolve(this.onModuleVerified({ request, folder, module: step.module })).catch(() => {});
        }
      }
    } catch (error) {
      if (error?.reviewBlocked) {
        await this.stop(request, 'stopped', folder);
        this.onEvent('error', { request, message: error.message });
      }
      if (step.action === 'write') this.sessions?.forget(request, step.module);   // its changes are thrown away: the session no longer matches
      if (step.action === 'write') await ws.laneReset(step.module).catch(() => {});
      if (error?.aborted || error?.reviewBlocked) await report('stopped').catch(() => {});
      else await report('failed', { message: error instanceof Error ? error.message : String(error) }).catch(() => {});
    } finally {
      lease.release?.();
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
