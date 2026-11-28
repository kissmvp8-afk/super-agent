'use strict';
// The terminals inside the app (docs/desktop.md). Each runs one fixed launch (assistants.launch) in a pseudo-terminal, so the vendor's
// own program can show its sign-in prompts exactly as in a normal terminal. The window only sends keystrokes and sizes to a terminal it
// was given an id for; it can never choose what program runs or where.

const { spawnPty } = require('./private-owner');
const MAX_TERMINALS = 6;
const MAX_INPUT = 64 * 1024;

class Terminals {
  constructor(pty, { onData, onExit } = {}) {
    this.pty = pty;
    this.onData = onData || (() => {});
    this.onExit = onExit || (() => {});
    this.items = new Map();
    this.next = 1;
  }

  open({ file, args, cwd, env, cols = 100, rows = 28, label = '', resource = null }) {
    if (this.items.size >= MAX_TERMINALS) throw new Error('too many terminals');
    const id = this.next++;
    const child = spawnPty(this.pty, file, args, {
      name: 'xterm-256color', cols: clamp(cols, 20, 400), rows: clamp(rows, 5, 200), cwd, env,
    }, resource);
    const item = { id, child, label, alive: true };
    this.items.set(id, item);
    child.onData(data => this.onData(id, data));
    child.onExit(({ exitCode }) => {
      item.alive = false;
      this.items.delete(id);
      this.onExit(id, exitCode);
    });
    return id;
  }

  input(id, data) {
    const item = this.items.get(id);
    if (!item || typeof data !== 'string' || data.length > MAX_INPUT) return false;
    item.child.write(data);
    return true;
  }

  resize(id, cols, rows) {
    const item = this.items.get(id);
    if (!item) return false;
    item.child.resize(clamp(cols, 20, 400), clamp(rows, 5, 200));
    return true;
  }

  close(id) {
    const item = this.items.get(id);
    if (!item) return false;
    this.items.delete(id);
    try { item.child.kill(); } catch { /* already gone */ }
    return true;
  }

  closeAll() {
    for (const id of [...this.items.keys()]) this.close(id);
  }

  count() { return this.items.size; }
}

function clamp(value, low, high) {
  const n = Number.isInteger(value) ? value : low;
  return Math.min(high, Math.max(low, n));
}

module.exports = { Terminals, MAX_TERMINALS, MAX_INPUT };
