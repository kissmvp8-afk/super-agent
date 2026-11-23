'use strict';
// Works through an approved outline, module by module (docs/desktop-planning-design.md, steps 5-6). The rules live in the backend's
// work ledger (super_agent/local_work.py): before every step the worker asks it what to do, and a step can only BEGIN under the
// user's live start approval, and each step goes to the provider and model its module was dispatched to when the work was handed
// out (recorded in the ledger; the worker never chooses one). The worker only runs what the ledger hands out:
//   write   the writing AI in the work copy (workspace.js); afterwards the work copy is recorded as a version;
//   review  the checking AI on a throwaway copy of exactly that version; it judges every acceptance criterion with evidence.
// Stop ends the approval in the ledger: the step that is running finishes, nothing new begins. kill() also cancels the running
// program; its half-done changes are thrown away (the work copy goes back to the last recorded version) and the step counts for
// nothing. One request at a time.

const { PlannerError } = require('./planner');
const { Workspace } = require('./workspace');

const STOPPING_ACTIONS = new Set(['finished', 'stopped', 'wait_person', 'blocked', 'busy']);

class Worker {
  // call(method, params): the backend (params get the project folder added by the caller); run: planner.run; workRoot: where work
  // copies live; secretOf(id); reuse(ids): the checked packages of reused modules (library.js); onEvent(kind, payload);
  // askAgain(): the native "another 2 hours?" question (true to continue).
  constructor({ call, run, workRoot, secretOf, reuse = async () => [], onEvent = () => {}, askAgain = async () => false,
    workspaceOptions = {} }) {
    Object.assign(this, { call, run, workRoot, secretOf, reuse, onEvent, askAgain, workspaceOptions });
    this.active = null;   // {request, controller, stopping, done: Promise}
  }

  busy() { return Boolean(this.active); }

  current() { return this.active && { request: this.active.request, stopping: this.active.stopping }; }

  workspace(request) { return Workspace.for(this.workRoot, request, this.workspaceOptions); }

  // Steps a previous run of the app began but could not finish count for nothing; the work copy goes back to the last version.
  async recover(request) {
    if (this.active && this.active.request === request) return;
    const { abandoned } = await this.call('work.abandon', { request });
    const ws = this.workspace(request);
    if (abandoned && ws.exists()) await ws.reset();
  }

  // Begin working (the caller already has the user's approval and called work.start). Returns at once; the loop runs on.
  begin(project, request) {
    if (this.active) throw new Error(this.active.request === request ? '这条需求正在做' : '另一条需求正在做，请等它停下');
    const active = { request, controller: new AbortController(), stopping: false };
    this.active = active;
    active.done = this.loop(project, active).catch(async error => {
      await this.call('work.stop', { request, reason: 'stopped' }).catch(() => {});   // nothing can go on; the approval ends
      this.onEvent('error', { request, message: error.message || String(error) });
    }).finally(() => {
      this.active = null;
      this.onEvent('changed', { request, running: false });
    });
    this.onEvent('changed', { request, running: true });
    return active.done;
  }

  async stop(request, reason = 'stopped') {
    const result = await this.call('work.stop', { request, reason });
    if (this.active && this.active.request === request) {
      this.active.stopping = true;
      this.onEvent('changed', { request, running: true, stopping: true });
    }
    return result;
  }

  // Stop now: end the approval and cancel the running program (its unfinished changes are discarded).
  async kill(request, reason = 'closed') {
    await this.stop(request, reason);
    if (this.active && this.active.request === request) this.active.controller.abort();
  }

  async wait() { if (this.active) await this.active.done; }

  async loop(project, active) {
    const { request } = active;
    await this.recover(request);
    const ws = this.workspace(request);
    await ws.create(project);
    for (;;) {
      const step = await this.call('work.next', { request });
      this.onEvent('changed', { request, running: true, stopping: active.stopping });
      if (step.action === 'ask_again') {
        if (active.stopping || !(await this.askAgain(request))) return;
        await this.call('work.start', { request });
        continue;
      }
      if (STOPPING_ACTIONS.has(step.action)) {
        this.onEvent('paused', { request, action: step.action });
        return;
      }
      await this.perform(ws, active, step);
      if (active.controller.signal.aborted) return;
    }
  }

  async perform(ws, active, step) {
    const { request } = active;
    let snapshot = null;
    const report = (outcome, extra = {}) => this.call('work.finish', { request, step: step.step, outcome, ...extra });
    try {
      const options = {
        mode: step.action, model: step.model, secret: this.secretOf(step.provider), signal: active.controller.signal,
        onProgress: text => this.onEvent('progress', { request, module: step.module, kind: step.action, text: String(text).slice(-4000) }),
      };
      let before = null;
      if (step.action === 'write') {
        options.cwd = ws.files;
        before = await ws.head();
        ws.placeReuse(step.reuse && step.reuse.length ? await this.reuse(step.reuse) : []);   // read-only reference, never recorded
      } else {
        snapshot = await ws.snapshot(step.commit);
        options.cwd = snapshot;
      }
      const result = await this.run(step.provider, step.prompt, options);
      if (step.action === 'write') {
        const commit = await ws.commit('模块 ' + (step.module + 1) + '：' + step.name + '（第 ' + step.round + ' 轮）');
        const files = (await ws.changesBetween(before, commit)).files.map(f => f.path);   // the ledger checks they stay in the module's folder
        await report('ok', { output: result.tail, commit, files });
      } else {
        await report('ok', { output: result.tail });
      }
    } catch (error) {
      if (step.action === 'write') await ws.reset().catch(() => {});
      if (error instanceof PlannerError && error.aborted) await report('stopped');
      else await report('failed', { message: error instanceof Error ? error.message : String(error) });
    } finally {
      if (snapshot) Workspace.discard(snapshot);
    }
  }
}

module.exports = { Worker };
