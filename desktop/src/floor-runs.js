'use strict';

// A floor has one drive per request. start() joins it; resume() asks for another
// pass after it settles. stop() withdraws queued work, and pause() also waits for cleanup.
class FloorRuns {
  heldWork = null;   // held-work.js: what the person said to stop. Nothing starts it again until they say so
  #active = new Map();
  #queued = new Map();

  running(request) {
    return request === undefined ? this.#active.size > 0 : this.#active.has(request);
  }

  // Said to stop and not to go on yet. _rested: a state left saying 'running' by whoever wanted to start it is put right.
  resting(request) {
    return Boolean(this.heldWork?.has(request));
  }

  start(request) {
    const current = this.#active.get(request);
    if (current) return current.done;
    if (this.resting(request)) { this._rested?.(request); return Promise.resolve(); }
    const controller = new AbortController();
    const { promise, resolve } = Promise.withResolvers();
    // Publish the promise before the drive can synchronously notify a listener that calls back in.
    this.#active.set(request, { controller, done: promise });
    const drive = async () => {
      try {
        await this._drive(request, controller.signal);
      } finally {
        this.#active.delete(request);
        this._settled?.(request);
      }
    };
    resolve(drive());
    return promise;
  }

  resume(request, ready) {
    const current = this.#active.get(request);
    if (!current && this.resting(request)) return this.start(request);
    if (!current) return !ready || ready() ? this.start(request) : Promise.resolve();
    const pending = this.#queued.get(request);
    if (pending) {
      pending.checks.push(ready);
      return pending.done;
    }
    const entry = { checks: [ready] };
    const restart = () => {
      if (this.#queued.get(request) !== entry) return;
      this.#queued.delete(request);
      if (this.resting(request)) return this.start(request);
      if (entry.checks.some(check => !check || check())) return this.start(request);
    };
    entry.done = current.done.then(restart, restart);
    this.#queued.set(request, entry);
    return entry.done;
  }

  stop(request) {
    this.#queued.delete(request);
    this.#active.get(request)?.controller.abort();
  }

  async pause(request) {
    const done = this.#active.get(request)?.done;
    this.stop(request);
    await done;
  }
}

module.exports = { FloorRuns };
