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
      if (raw && typeof raw.items === 'object') for (const [id, v] of Object.entries(raw.items)) if (valid(v?.n)) this.items[id] = { n: v.n, at: v.at || 0, since: v.since || v.at || 0 };
    } catch { /* first run */ }
  }
  // n for this request, or null when it was not asked to swarm
  get(id) { return typeof id === 'string' && this.items[id] ? this.items[id].n : null; }
  // when /swarm was first turned on for this request (a later /swarm N changes N, not when the swarm's cost is counted from)
  since(id) { return typeof id === 'string' && this.items[id] ? this.items[id].since || this.items[id].at || 0 : 0; }
  set(id, n, at = Date.now()) {
    if (typeof id !== 'string' || !id || !valid(n)) return;
    this.items[id] = { n, at, since: this.items[id]?.since || this.items[id]?.at || at };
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

// Which requests a /swarm sentence is about, from what the sentence did:
//   created  the requests it made                      → those
//   reply    the assistant's answer: a supplement to one request → that one; a 「新开还是补充」 question → wait for the answer (pending)
//   floorOpen  said to a floor without making anything: that floor's open requests → the one, if there is only one
// { ids, pending, why }: why says, when nothing gets it, what to do instead.
function pick({ created = [], reply = null, floorOpen = null } = {}) {
  if (created.length) return { ids: created, pending: null, why: null };
  if (reply?.kind === 'supplement' && reply.requestId) return { ids: [reply.requestId], pending: null, why: null };
  if (reply?.kind === 'route-ask' && reply.routeAsk?.message) return { ids: [], pending: reply.routeAsk.message, why: null };
  if (Array.isArray(floorOpen)) {
    if (floorOpen.length === 1) return { ids: floorOpen, pending: null, why: null };
    return { ids: [], pending: null, why: floorOpen.length ? '这一层有 ' + floorOpen.length + ' 条没做完的需求，不知道是哪一条。请用「/swarm N 要做的事」新开一条，或在那条需求里说'
      : '这一层现在没有要做的事。请用「/swarm N 要做的事」写上要做什么' };
  }
  return { ids: [], pending: null, why: '这句话没有新开或补充哪件事。请用「/swarm N 要做的事」写上要做什么' };
}

// What the assistant says back, so /swarm is never silent: which request, how many at once, and what limits it.
function words({ titles = [], n, note = null, cap = null, why = null }) {
  if (!titles.length) return '没有记下 /swarm：' + (why || '找不到对应的需求');
  const at = Number.isInteger(cap) && cap >= 1 && cap < n ? cap : n;
  const name = titles.length === 1 ? '「' + titles[0] + '」' : titles.length + ' 件事';
  return '好，' + name + '分 ' + at + ' 路同时做（写作分章、研究多种子和多方案、开发多模块）'
    + (note && at === n ? '。' + note : '') + (at < n ? '。项目设了同时最多 ' + cap + ' 件，按 ' + cap + ' 路' : '') + '。说「/swarm off」改回一件一件做';
}

// 「/swarm off」: the requests that go back to one thing at a time. Said to a floor: that floor's; else every open one of the project.
function offTargets(store, open, floorOpen = null) {
  return (Array.isArray(floorOpen) ? floorOpen : open).filter(id => store.get(id));
}

module.exports = { SwarmStore, pick, words, offTargets, MAX };
