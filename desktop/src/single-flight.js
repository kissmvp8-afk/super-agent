'use strict';

// Share only an operation that is in flight. Its durable receipt belongs to the caller.
class SingleFlight {
  #pending = new Map();

  wait(key) {
    return this.#pending.get(key);
  }

  run(key, perform) {
    const pending = this.#pending.get(key);
    if (pending) return pending;
    const job = Promise.resolve().then(perform).finally(() => this.#pending.delete(key));
    this.#pending.set(key, job);
    return job;
  }
}

module.exports = { SingleFlight };
