'use strict';
// 额度够不够做完，提前安排（2026-12-22 用户选的「自动换人，说一句」）：quota-map.js 算出哪几步会把某家的额度用完，这里在开工和每做完一步时
// 重算一遍，记住要改派的几步，轮到那一步时交给 worker.js 的 pickJob（main.js）。
//   · 用户指定过人选的（自定义角色、/model、设置里钉住的岗位）不动，出一张卡片问一次；答应了就按「这条需求这个模块换个模型」记下来。
//   · 按量付费的只在本月上限之内才接。读不到额度、同类记录不满 3 次的，不提前换，照旧由快用完时的避让兜底。
// main.js 给全部接线（deps）；这里不碰文件、不联网，读的都是已经读回来的额度。

const quotaMap = require('./quota-map');

const PLAN_FRESH_MS = 15 * 60 * 1000;   // an older plan no longer says what fits
const AGAIN_MS = 4000;                  // several steps ending together are weighed once

// Every request of every project as quota-map.js reads it. projects: listProjects({ allRooms: true }); stateOf(folder, request): the work
// ledger (work.state); fixedOf(request, index, role): the provider and model the person chose for this step, or null.
async function requestsOf(projects, { stateOf, fixedOf = () => null, parallelOf = () => 1, running = () => false }) {
  const out = [];
  await Promise.all(projects.filter(p => !p.archived).map(async p => {
    const floors = (p.brief?.floors || []).filter(f => !f.virtual);
    const rooms = new Map(floors.flatMap(f => (f.rooms || []).map(r => [r.id, { room: r, floor: f }])));
    await Promise.all((p.items || []).map(async item => {
      const at = rooms.get(item.id), work = item.work;
      const finished = Boolean(work?.applied || work?.finished || at?.room.done);
      const req = { id: item.id, title: titleOf(item.text), project: p.id || null, name: p.name, folder: p.folder, finished,
        running: Boolean(at?.room.running || running(item.id)), parallel: parallelOf(item.id) };
      out.push(req);
      if (finished) return;
      if (work) {
        const state = await stateOf(p.folder, item.id).catch(() => null);
        if (state?.modules) {
          req.jobs = quotaMap.jobsOf(state).map(j => {
            const chosen = fixedOf(item.id, j.module, j.role);
            return chosen ? { ...j, fixed: true, provider: chosen.provider || j.provider, model: chosen.provider ? chosen.model ?? null : j.model } : j;
          });
          return;
        }
      }
      const steps = at && at.floor.steps?.request === item.id ? at.floor.steps.steps : null;
      if (steps?.length) req.units = { done: steps.filter(s => s.state === 'done').length, total: steps.length };
    }));
  }));
  return out;
}
const titleOf = text => { const t = Array.from(String(text || '').split(/\r?\n/)[0].trim()); return t.length > 18 ? t.slice(0, 17).join('') + '…' : t.join('') || '一条需求'; };

class QuotaPlan {
  // A local quote counts training units. A rental must fit the whole seed set in yuan.
  static validationTerms({ allowed, cost, paid }, budget) {
    if (allowed !== true || !Number.isFinite(cost) || cost <= 0) return null;
    if (paid === false) return 'local';
    const terms = paid === true && budget?.terms(cost);
    return terms?.exceeds === false ? terms.key : null;
  }

  // deps: { read?(): Promise, runs(), usage(), rounds(), budget(), ais(), requests(): Promise, ask({ message, detail, buttons }) -> index, say(words), release(change), now? }
  constructor(deps) {
    Object.assign(this, { now: () => Date.now() }, deps);
    this.last = null;
    this.told = new Set();
    this.asked = new Set();
    this.pending = null;
    this.timer = null;
  }

  async view() {
    await this.read?.();
    const requests = await this.requests();
    return quotaMap.build({ now: this.now(), runs: this.runs(), usage: this.usage(), rounds: this.rounds(), budget: this.budget(), ais: this.ais(), requests });
  }

  refresh() {
    this.pending ??= this.view().then(map => {
      this.last = map;
      this.askPinned(map).catch(() => {});
      return map;
    }, () => null).finally(() => { this.pending = null; });
    return this.pending;
  }

  soon() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; this.refresh(); }, AGAIN_MS);
    this.timer.unref?.();
  }

  // The AI this step goes to instead, or null: { to, model, from }.
  swapFor(request, module, role, from, exclude = []) {
    if (!this.last || this.now() - this.last.at > PLAN_FRESH_MS) return null;
    const m = this.last.moves.find(x => x.request === request && x.module === module && x.role === role && x.from === from);
    return m && !exclude.includes(m.to) ? m : null;
  }

  // Said once per request and pair of AIs, when the first step really changes hands.
  tell(move) {
    const key = [move.request, move.from, move.to].join(' ');
    if (this.told.has(key)) return;
    this.told.add(key);
    this.say(this.nameOf(move.from) + ' 的额度不够做完「' + move.title + '」，后面改由 ' + this.nameOf(move.to) + ' 接');
  }

  // The steps the person gave to one AI by name: asked once for each request, AI and window.
  async askPinned(map) {
    const groups = new Map();
    for (const p of map.pinned) {
      const key = [p.request, p.from, p.resetsAt || ''].join(' ');
      if (this.asked.has(key)) continue;
      groups.set(key, [...(groups.get(key) || []), p]);
    }
    await Promise.all([...groups].map(async ([key, list]) => {
      this.asked.add(key);
      const { from, title } = list[0], to = [...new Set(list.map(p => this.nameOf(p.to)))].join('、');
      const steps = list.map(p => p.name + (p.role === 'write' ? '' : '的检查')).join('、');
      const yes = await this.ask({ message: '你指定的 ' + this.nameOf(from) + ' 额度不够做完「' + title + '」，换 ' + to + ' 接吗？',
        detail: '差额度的是：' + steps + '。\n换人只管这几步，别的照旧。不换就继续用 ' + this.nameOf(from) + '，中途用完要等额度恢复。', buttons: ['换 ' + to + ' 接', '不换'] }) === 0;
      if (yes) for (const p of list) this.release(p);
    }));
  }
}

module.exports = { QuotaPlan, requestsOf };
