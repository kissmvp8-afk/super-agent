'use strict';
// 哪些需求用了 /swarm（slash-commands.js）、几路同时干。不在这里的需求各层一件一件做：写作一章一章写（paper-work.js）、
// 研究复现一个种子一个种子跑（research-seed-batch.js）、开发一次一个模块（worker.js）。记在 <userData>/swarm.json。
// 可以只并行其中一步（2026-12-15 用户：「要细分到某一个步骤」）：scope 是 modules（开发多模块）/ chapters（分章）/ forks（研究多方案）
// / seeds（研究多种子）之一；不写就是这条需求能并行的那几步都并行。研究层一轮里既能多方案又能多种子，「/swarm 3 多种子」只并行复现。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const MAX = 6;
const SCOPES = Object.freeze({ modules: '开发多模块', chapters: '论文分章', forks: '研究多方案', seeds: '研究多种子' });
// Which kind of floor each scope works on: a scope said on another kind of floor does nothing there (words() says so).
const SCOPE_FLOOR = Object.freeze({ modules: 'build', chapters: 'writing', forks: 'research', seeds: 'research' });
const validScope = s => Object.prototype.hasOwnProperty.call(SCOPES, s);
const MAX_ENTRIES = 2000;

class SwarmStore {
  constructor(file) {
    this.file = file;
    this.items = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw.items === 'object') for (const [id, v] of Object.entries(raw.items)) if (valid(v?.n)) this.items[id] = { n: v.n, at: v.at || 0, since: v.since || v.at || 0, ...(validScope(v.scope) ? { scope: v.scope } : {}), ...(cleanSplits(v.splits) ? { splits: cleanSplits(v.splits) } : {}) };
    } catch { /* first run */ }
  }
  // n for this request, or null when it was not asked to swarm. With a scope (the step asking: 'modules', 'chapters', 'forks',
  // 'seeds'): null too when the swarm was asked for another step only.
  get(id, scope = null) {
    const it = typeof id === 'string' ? this.items[id] : null;
    if (!it) return null;
    return scope && it.scope && it.scope !== scope ? null : it.n;
  }
  // the one step this request's swarm is for, or null (every step that can go side by side)
  scope(id) { return typeof id === 'string' && this.items[id]?.scope ? this.items[id].scope : null; }
  // when /swarm was first turned on for this request (a later /swarm N changes N, not when the swarm's cost is counted from)
  since(id) { return typeof id === 'string' && this.items[id] ? this.items[id].since || this.items[id].at || 0 : 0; }
  set(id, n, at = Date.now(), scope = null) {
    if (typeof id !== 'string' || !id || !valid(n)) return;
    this.items[id] = { n, at, since: this.items[id]?.since || this.items[id]?.at || at, ...(validScope(scope) ? { scope } : {}),
      ...(this.items[id]?.splits ? { splits: this.items[id].splits } : {}) };
    const ids = Object.keys(this.items);
    if (ids.length > MAX_ENTRIES) for (const old of ids.sort((a, b) => this.items[a].at - this.items[b].at).slice(0, ids.length - MAX_ENTRIES)) delete this.items[old];
    this.save();
  }
  // 层层细分（swarm-tree.js）：「/swarm 细分 温度」→ { 温度: 'more' }，「/swarm 不细分 温度」→ { 温度: 'none' }. Only on a request that
  // swarms; the newest word wins, at most MAX_SPLITS words.
  split(id, word, mode) {
    const it = typeof id === 'string' ? this.items[id] : null;
    const w = String(word || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!it || !w || (mode !== 'more' && mode !== 'none')) return false;
    const next = { ...(it.splits || {}) };
    delete next[w];
    next[w] = mode;
    const keys = Object.keys(next);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_SPLITS))) delete next[k];
    it.splits = next;
    this.save();
    return true;
  }
  splits(id) { return typeof id === 'string' && this.items[id]?.splits ? { ...this.items[id].splits } : null; }
  forget(id) { if (this.items[id]) { delete this.items[id]; this.save(); } }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, { items: this.items });
  }
}
const MAX_SPLITS = 24;
function cleanSplits(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [w, m] of Object.entries(v).slice(-MAX_SPLITS)) if (String(w).trim() && String(w).length <= 40 && (m === 'more' || m === 'none')) out[String(w).trim()] = m;
  return Object.keys(out).length ? out : null;
}
const valid = n => Number.isInteger(n) && n >= 2 && n <= MAX;

// Which requests a /swarm sentence is about, from what the sentence did:
//   created  the requests it made                      → those
//   reply    the assistant's answer: a supplement to one request → that one; a 「新开还是补充」 question → wait for the answer (pending)
//   floorOpen  said to a floor without making anything: that floor's open requests → the one, if there is only one
// { ids, pending, why }: why says, when nothing gets it, what to do instead.
function pick({ created = [], reply = null, floorOpen = null } = {}) {
  if (created.length) return { ids: created, pending: null, why: null };
  if ((reply?.kind === 'supplement' || (reply?.kind === 'route' && reply.route?.instruction)) && reply.requestId) return { ids: [reply.requestId], pending: null, why: null };
  if (reply?.kind === 'route-ask' && reply.routeAsk?.message) return { ids: [], pending: reply.routeAsk.message, why: null };
  if (Array.isArray(floorOpen)) {
    if (floorOpen.length === 1) return { ids: floorOpen, pending: null, why: null };
    return { ids: [], pending: null, why: floorOpen.length ? '这一层有 ' + floorOpen.length + ' 条没做完的需求，不知道是哪一条。请用「/swarm N 要做的事」新开一条，或在那条需求里说'
      : '这一层现在没有要做的事。请用「/swarm N 要做的事」写上要做什么' };
  }
  return { ids: [], pending: null, why: '这句话没有新开或补充哪件事。请用「/swarm N 要做的事」写上要做什么' };
}

// What the assistant says back, so /swarm is never silent: which request, how many at once, and what limits it.
// scope: the one step it is for (SCOPES); floors: the kinds of floor the requests are on, to say when that step is not on any of them.
// part: the one chapter / factor said to be split finer (「第三章分头写」); heard: said in plain words, not with /swarm (swarm-intent.js),
// so the way back is said in plain words too.
function words({ titles = [], n, note = null, cap = null, why = null, scope = null, floors = [], part = null, heard = false }) {
  if (!titles.length) return '没有记下 /swarm：' + (why || '找不到对应的需求');
  const at = Number.isInteger(cap) && cap >= 1 && cap < n ? cap : n;
  const name = titles.length === 1 ? '「' + titles[0] + '」' : titles.length + ' 件事';
  const where = validScope(scope) ? '只并行「' + SCOPES[scope] + '」这一步，其余照常一步一步来' : '写作分章、研究多种子和多方案、开发多模块';
  const off = validScope(scope) && floors.length && !floors.includes(SCOPE_FLOOR[scope])
    ? '。不过这' + (titles.length === 1 ? '条' : '几条') + '不在' + { build: '开发层', writing: '写作层', research: '研究层' }[SCOPE_FLOOR[scope]] + '上，用不上这一步，会照常一件一件做' : '';
  const finer = part ? '，「' + String(part).slice(0, 30) + '」再拆细、分头做' : '';
  return '好，' + name + '分 ' + at + ' 路同时做（' + where + finer + '）' + off
    + (note && at === n ? '。' + note : '') + (at < n ? '。项目设了同时最多 ' + cap + ' 件，按 ' + cap + ' 路' : '')
    + (heard ? '。想改回一件一件做，跟我说「蜂群停了吧」就行' : '。说「/swarm off」改回一件一件做');
}

// What the assistant says to 「/swarm 细分 温度」 / 「/swarm 不细分 温度」 heard by `count` swarms.
function splitWords(split, count) {
  const w = '「' + String(split?.word || '').slice(0, 40) + '」';
  if (!count) return '现在没有分路在做的事，' + w + '先不用分。用「/swarm N 要做的事」开一个蜂群，再说要细分哪一支';
  return split.mode === 'none'
    ? '好，' + w + '不再往下分，下一次拆分（下一章、下一轮）起照整块做' + (count > 1 ? '（' + count + ' 个蜂群都照这个来）' : '')
    : '好，' + w + '会单独拆成一支、分得更细，下一次拆分（下一章、下一轮）起生效' + (count > 1 ? '（' + count + ' 个蜂群都照这个来）' : '');
}

// 「/swarm off」: the requests that go back to one thing at a time. Said to a floor: that floor's; else every open one of the project.
function offTargets(store, open, floorOpen = null) {
  return (Array.isArray(floorOpen) ? floorOpen : open).filter(id => store.get(id));
}

// 「/swarm off」 when several swarms are going (2026-12-15 用户：「多个 swarm 时一个 swarm off 该停下哪一个呢」): which ones stop.
// swarms: [{ id, title, floor }] in the order they are listed to the person (each is one request that was sent with /swarm, one
// 实验方向 or one piece of work, with its own 协调者). said: the words after 「/swarm off」.
//   one swarm only                 → that one, whatever was said
//   「全部」「都」「所有」              → every one
//   a number k (「2」「第2个」)         → the k-th of the list
//   words                          → the ones whose title (or floor) holds them, spaces ignored; 「方向A」 finds 「把方向A跑完」
//   nothing, or nothing matches    → none: { ids: [], ask } where ask lists them, numbered, for the person to pick
// A short form of a title for the command picker and the list: the title without spaces, at most 16 characters.
const shortTitle = t => String(t || '').replace(/\s+/g, '').slice(0, 16);
function offPick(swarms, said = '') {
  const list = (Array.isArray(swarms) ? swarms : []).filter(x => x && typeof x.id === 'string');
  const w = String(said || '').replace(/\s+/g, '');
  if (!list.length) return { ids: [], ask: null };
  if (list.length === 1 && !w) return { ids: [list[0].id], ask: null };
  if (/^(?:全部|都|所有|all)$/i.test(w)) return { ids: list.map(x => x.id), ask: null };
  const k = /^第?(\d{1,2})个?$/.exec(w);
  if (k && Number(k[1]) >= 1 && Number(k[1]) <= list.length) return { ids: [list[Number(k[1]) - 1].id], ask: null };
  const hits = w && !k ? list.filter(x => { const t = shortTitle(x.title) + String(x.title || '').replace(/\s+/g, ''); return t.includes(w) || shortTitle(x.title).startsWith(w.slice(0, 16)) || String(x.floor || '').replace(/\s+/g, '').includes(w); }) : [];
  if (hits.length) return { ids: hits.map(x => x.id), ask: null };
  if (list.length === 1) return { ids: [list[0].id], ask: null };
  const lines = list.map((x, i) => (i + 1) + '. ' + (x.floor ? x.floor + '「' : '「') + String(x.title || '').slice(0, 30) + '」' + (x.n ? '，' + x.n + ' 路' : ''));
  return { ids: [], ask: (w ? '没找到「' + String(said).trim() + '」这个蜂群。' : '') + '现在有 ' + list.length + ' 个蜂群在分路做，停哪一个？\n' + lines.join('\n')
    + '\n说「/swarm off 1」按编号停，「/swarm off 」后面接方向的名字也行，「/swarm off 全部」都停' };
}

module.exports = { SwarmStore, SCOPES, SCOPE_FLOOR, pick, words, splitWords, offTargets, offPick, shortTitle, MAX };
