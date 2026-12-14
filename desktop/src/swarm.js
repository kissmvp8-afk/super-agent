'use strict';
// 哪些需求用了 /swarm（slash-commands.js）、几路同时干。不在这里的需求各层一件一件做：写作一章一章写（paper-work.js）、
// 研究复现一个种子一个种子跑（research-seed-batch.js）、开发一次一个模块（worker.js）。记在 <userData>/swarm.json。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const MAX = 6;
const MAX_ENTRIES = 2000;

class SwarmStore {
  constructor(file) {
    this.file = file;
    this.items = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw.items === 'object') for (const [id, v] of Object.entries(raw.items)) if (valid(v?.n)) this.items[id] = { n: v.n, at: v.at || 0 };
    } catch { /* first run */ }
  }
  // n for this request, or null when it was not asked to swarm
  get(id) { return typeof id === 'string' && this.items[id] ? this.items[id].n : null; }
  set(id, n, at = Date.now()) {
    if (typeof id !== 'string' || !id || !valid(n)) return;
    this.items[id] = { n, at };
    const ids = Object.keys(this.items);
    if (ids.length > MAX_ENTRIES) for (const old of ids.sort((a, b) => this.items[a].at - this.items[b].at).slice(0, ids.length - MAX_ENTRIES)) delete this.items[old];
    this.save();
  }
  forget(id) { if (this.items[id]) { delete this.items[id]; this.save(); } }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, { items: this.items });
  }
}
const valid = n => Number.isInteger(n) && n >= 2 && n <= MAX;

// The requests a /swarm sentence is about: the ones it created; else, when it went to a floor, that floor's open ones.
function targets(before, after, floorOpen = []) {
  const had = new Set(before);
  const created = after.filter(id => !had.has(id));
  return created.length ? created : floorOpen;
}

module.exports = { SwarmStore, targets, MAX };
