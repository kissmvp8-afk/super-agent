'use strict';
// 额度和花费的「河流」图（2026-12-22 用户选的「甲 · 河流」）：左边各家 AI 还剩多少，流向右边花在哪些需求上，再加上没做完的活还要用多少。
//   build(input) -> { ais, items, moves, pinned }   一次算清三件事：剩多少、谁花得最多、够不够做完
// 同一份结果既给页面画（renderer/quota-river.js，电脑和手机共用），也决定派活：不够做完的后几步由 moves 改派给还宽裕的一家
// （main.js pickJob），用户指定过人选的只进 pinned，由主进程出卡片问。
//
// 花费按官方价折成钱（costs.js rateOf，约 ¥）：订阅不是真扣钱，真花的单独给 cash。
// 要用多少额度只信实测（quota-value.js 每分钟用掉几个点，同一家的别的型号按价折算）加上同类活平时要几分钟，都要满 3 次；
// 说不出的不猜，那条需求标 unsure，也不会因此换人。

const costs = require('./costs');

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const MIN_RUNS = 3;
const MAX_ITEMS = 5;
const RECENT_DAYS = 7;
const SLACK = 0.5;   // readings are whole points: less than half a point over is not "not enough"

const round1 = n => Math.round(n * 10) / 10;
const money = n => Math.round(n * 100) / 100;
const median = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// a branch of a forked research round counts for its main line (usage.js forRequest)
const rootOf = id => /^(.+)-r\d+c\d+$/.exec(id)?.[1] || id;

// How long a window lasts, from the label quota.js gives it.
function lengthOf(label) {
  const parts = String(label).split(' · ');
  for (const t of [parts.at(-1), parts[0]]) {
    if (t === '本周') return 7 * DAY;
    if (t === '本月') return 30 * DAY;
    const m = /^(\d+) (小时|天|分钟)$/.exec(t);
    if (m) return Number(m[1]) * { 小时: HOUR, 天: DAY, 分钟: MINUTE }[m[2]];
  }
  return null;
}

// The windows this app's own work draws on: Antigravity's pools for other vendors' models and Claude's paid extra are not among them.
function windowsOf(reading, now) {
  if (reading?.status !== 'ok' || !Array.isArray(reading.windows)) return [];
  const own = reading.windows.some(w => /^gemini models$|^gemini$/i.test(w.group || ''));
  return reading.windows.filter(w => Number.isFinite(w.usedPercent) && !(w.resetsAt && w.resetsAt <= now) && !w.label.startsWith('额外用量')
    && (!own || /^gemini models$|^gemini$/i.test(w.group || '')));
}
// 「本周 · Opus」 is only drawn on by Opus.
function covers(w, model) {
  const m = !w.group && /^本周 · (.+)$/.exec(w.label);
  return !m || String(model || '').toLowerCase().includes(m[1].toLowerCase().split(/[\s-]/)[0]);
}

// input:
//   now, runs (usage.js), usage (quota-value.js QuotaUsage), rounds (how many rounds a module takes here on average)
//   budget: { spent, reserved, limit } of this month
//   ais: [{ id, name, reading, canTake, writes, checks }]   in the order they are preferred; writes / checks: the model it would use
//   requests: [{ id, title, project, name, folder, running, finished, parallel, jobs, units }]
//     jobs   what is still to do, in order: [{ module, name, role: 'write' | 'review', provider, model, fixed }]
//     units  a floor that hands out no steps ahead (writing, research): { done, total }: what is left costs what the done part did
function build({ now = Date.now(), runs = [], usage = null, rounds = 1, budget = null, ais = [], requests = [], max = MAX_ITEMS } = {}) {
  const month = new Date(now), monthStart = new Date(month.getFullYear(), month.getMonth(), 1).getTime();
  const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime();
  const metered = id => costs.billingOf(id) === 'metered';
  const yuanOf = r => (Number(r.ms) || 0) / MINUTE * costs.rateOf(r.provider, r.model);

  // points of one window a minute of this AI and model takes: measured, else from its other models by price; null when unknown
  const pace = new Map();
  function perMinute(id, model, label) {
    const key = JSON.stringify([id, model ?? null, label]);
    if (!pace.has(key)) {
      const own = usage?.perMinute(id, model ?? null, label);
      let value = own ? own.value : null;
      if (value === null && usage) {
        const per = usage.measured(label).filter(m => m.provider === id).map(m => m.perMinute.value / costs.rateOf(id, m.model));
        if (per.length) value = median(per) * costs.rateOf(id, model);
      }
      pace.set(key, value);
    }
    return pace.get(key);
  }
  const usual = new Map();
  function minutesOf(id, model, role) {
    const key = JSON.stringify([id, model ?? null, role]);
    if (!usual.has(key)) {
      const same = runs.filter(r => r.ok && r.provider === id && r.mode === role && r.ms > 0);
      const exact = same.filter(r => (r.model ?? null) === (model ?? null));
      const list = exact.length >= MIN_RUNS ? exact : same;
      usual.set(key, list.length >= MIN_RUNS ? median(list.map(r => r.ms)) / MINUTE : null);
    }
    return usual.get(key);
  }

  // ---- 左边：每家的水箱 ----
  const tanks = new Map(ais.map(a => {
    const base = { id: a.id, name: a.name, ai: a, kind: 'unknown', windows: [] };
    if (metered(a.id)) {
      const limit = budget?.limit > 0 ? budget.limit : null;
      const spent = (budget?.spent || 0) + (budget?.reserved || 0);
      return [a.id, { ...base, kind: 'metered', limit,
        windows: limit ? [{ label: '本月', start: monthStart, resetsAt: monthEnd, left: Math.max(0, 100 - spent / limit * 100), perMinute: model => costs.rateOf(a.id, model) / limit * 100, covers: () => true }] : [] }];
    }
    const windows = windowsOf(a.reading, now).map(w => {
      const length = lengthOf(w.label);
      return { label: w.label, resetsAt: w.resetsAt || null, start: w.resetsAt && length ? w.resetsAt - length : now - RECENT_DAYS * DAY,
        left: 100 - w.usedPercent, perMinute: model => perMinute(a.id, model, w.label), covers: model => covers(w, model) };
    });
    return [a.id, { ...base, kind: windows.length ? 'quota' : 'unknown', message: a.reading?.status !== 'ok' ? a.reading?.message || null : null, windows }];
  }));
  for (const t of tanks.values()) for (const w of t.windows) Object.assign(w, { room: w.left, need: new Map(), short: new Map() });
  // two pay-as-you-go AIs share one monthly limit
  const purse = [...tanks.values()].filter(t => t.limit).map(t => t.windows[0]);
  const take = (w, points) => { for (const x of purse.includes(w) ? purse : [w]) x.room -= points; };

  // ---- 还要用多少，不够的后几步改派谁 ----
  const moves = [], pinned = [];
  const put = (map, key, n) => map.set(key, (map.get(key) || 0) + n);
  // the points a job takes from each window it will meet before that window comes back; null when it cannot be said
  function costOf(tank, job, minutes, startsAt) {
    if (!tank || minutes === null) return null;
    if (tank.kind === 'metered' && !tank.windows.length) return [];   // no limit set: it always fits
    if (!tank.windows.length) return null;
    const out = [];
    for (const w of tank.windows) {
      if (!w.covers(job.model) || (w.resetsAt && startsAt >= w.resetsAt)) continue;
      const per = w.perMinute(job.model);
      if (per === null) return null;
      out.push([w, per * minutes]);
    }
    return out;
  }
  const fits = list => list.every(([w, n]) => n <= w.room + SLACK);
  const views = new Map();
  for (const req of [...requests].sort((a, b) => Boolean(b.running) - Boolean(a.running))) {
    const view = { unsure: 0, planned: 0, short: 0, moved: 0, needs: new Map() };
    views.set(req.id, view);
    if (req.finished) continue;
    let elapsed = 0;
    const seats = new Map();   // module -> { write, review }: who really does each side, once moved
    if (req.units && req.units.total > 0 && req.units.done >= req.units.total) continue;
    const jobs = req.jobs ? req.jobs.map(j => ({ ...j, times: Math.max(1, rounds) })) : unitJobs(req, runs);
    if (!jobs) { view.unsure = 1; continue; }
    for (const j of jobs) if (j.module !== undefined) seats.set(j.module, { ...seats.get(j.module), [j.role]: j.provider, ...(j.partner ? { [j.role === 'write' ? 'review' : 'write']: j.partner } : {}) });
    for (const job of jobs) {
      view.planned += 1;
      const minutes = job.minutes ?? minutesOf(job.provider, job.model, job.role);
      const all = minutes === null ? null : minutes * (job.times || 1);
      const startsAt = now + elapsed * MINUTE / Math.max(1, req.parallel || 1);
      elapsed += all || 0;
      const tank = tanks.get(job.provider), cost = costOf(tank, job, all, startsAt);
      if (!cost) { view.unsure += 1; continue; }
      const book = (id, list, minutesUsed, model) => {
        for (const [w, n] of list) { take(w, n); put(w.need, req.id, n); }
        put(view.needs, id, minutesUsed * costs.rateOf(id, model));
      };
      if (fits(cost)) { book(job.provider, cost, all, job.model); continue; }
      // it would run dry: the first other AI with room for it, never the one on the other side of the same module; plans before paid money
      let other = null;
      if (job.module !== undefined) {
        const partner = seats.get(job.module)?.[job.role === 'write' ? 'review' : 'write'];
        const others = ais.filter(a => a.canTake && a.id !== job.provider && a.id !== partner);
        for (const a of [...others.filter(x => !metered(x.id)), ...others.filter(x => metered(x.id))]) {
          const model = (job.role === 'write' ? a.writes : a.checks)?.(job.level) ?? null;
          const min = minutesOf(a.id, model, job.role), used = min === null ? null : min * (job.times || 1);
          const list = costOf(tanks.get(a.id), { model }, used, startsAt);
          if (list && fits(list)) { other = { to: a.id, model, list, used }; break; }
        }
      }
      const change = other && { request: req.id, folder: req.folder, title: req.title, module: job.module, name: job.name, role: job.role, from: job.provider, to: other.to, model: other.model,
        resetsAt: cost.find(([w, n]) => n > w.room + SLACK)[0].resetsAt };
      if (other && !job.fixed) {
        book(other.to, other.list, other.used, other.model);
        seats.get(job.module)[job.role] = other.to;
        moves.push(change);
        view.moved += 1;
        continue;
      }
      if (other) pinned.push(change);
      view.short += 1;
      for (const [w, n] of cost) {
        const got = Math.max(0, Math.min(n, w.room));
        if (got) { take(w, got); put(w.need, req.id, got); }
        if (n - got > SLACK) put(w.short, req.id, n - got);
      }
      put(view.needs, job.provider, all * costs.rateOf(job.provider, job.model));
    }
  }

  // ---- 右边：花在哪 ----
  const known = new Map(requests.map(r => [r.id, { req: r, yuan: 0, cash: 0, last: 0, by: new Map() }]));
  const loose = { yuan: 0, cash: 0, by: new Map() };
  for (const r of runs) {
    const y = yuanOf(r), id = typeof r.request === 'string' ? rootOf(r.request) : null, hit = id && known.get(id);
    if (!hit && r.at < now - RECENT_DAYS * DAY) continue;   // talks and requests no longer there: this week's only
    const to = hit || loose;
    to.yuan += y;
    if (metered(r.provider)) to.cash += y;
    if (hit) hit.last = Math.max(hit.last, r.at);
    put(to.by, r.provider, y);
  }
  const wants = id => { const v = views.get(id); return v ? v.short + v.moved : 0; };
  const shown = [...known.values()].filter(x => x.yuan > 0 && (!x.req.finished || x.last >= now - RECENT_DAYS * DAY) || wants(x.req.id))
    .sort((a, b) => b.yuan - a.yuan);
  const head = shown.slice(0, max);
  for (const x of shown.slice(max)) if (views.get(x.req.id)?.short) head.splice(head.findLastIndex(h => !wants(h.req.id)), 1, x);   // what will not be finished is never folded away
  head.sort((a, b) => b.yuan - a.yuan);
  const inHead = new Set(head.map(x => x.req.id));
  const rest = { count: 0, yuan: loose.yuan, cash: loose.cash, by: new Map(loose.by) };
  for (const x of shown) if (!inHead.has(x.req.id)) {
    rest.count += 1; rest.yuan += x.yuan; rest.cash += x.cash;
    for (const [id, y] of x.by) put(rest.by, id, y);
  }
  const REST = '';
  const keyOf = r => { const id = typeof r.request === 'string' ? rootOf(r.request) : null; return id && inHead.has(id) ? id : REST; };
  const items = head.map(x => {
    const v = views.get(x.req.id);
    const state = x.req.finished || !v.planned && !v.unsure ? 'done' : v.short ? 'short' : v.unsure ? 'unsure' : v.moved ? 'moved' : 'enough';
    return { id: x.req.id, title: x.req.title, project: x.req.project, name: x.req.name, running: Boolean(x.req.running), state, yuan: money(x.yuan), cash: money(x.cash),
      by: sorted(x.by), needs: sorted(v.needs) };
  });
  if (rest.yuan >= 0.01) items.push({ id: null, count: rest.count, state: 'rest', yuan: money(rest.yuan), cash: money(rest.cash), by: sorted(rest.by), needs: [] });

  // ---- 每家画哪个窗口、用掉的里面各需求占多少 ----
  const out = [...tanks.values()].map(t => {
    // the window that will not do, else the one with the least left after what is lined up
    const w = [...t.windows].sort((a, b) => sum(b.short) - sum(a.short) || a.room - b.room)[0] || null;
    const mine = runs.filter(r => r.provider === t.id && r.at >= (w ? w.start : now - RECENT_DAYS * DAY));
    const uses = new Map();
    let measured = true;
    for (const r of mine) {
      const per = w ? w.perMinute(r.model) : null;
      if (per === null) measured = false;
    }
    for (const r of mine) if (!w || w.covers(r.model)) put(uses, keyOf(r), measured ? w.perMinute(r.model) * r.ms / MINUTE : yuanOf(r));
    const total = sum(uses), used = w ? 100 - w.left : 100;
    // measured use is a share of the window; what is over it (or cannot be measured) is spread over the part that is gone
    const k = total > 0 ? (measured && total <= used ? 1 : used / total) : 0;
    const need = w ? [...w.need].filter(([id]) => inHead.has(id)) : [];
    const short = w ? [...w.short].filter(([id]) => inHead.has(id)) : [];
    return { id: t.id, name: t.name, kind: t.kind, ...(t.message ? { message: t.message } : {}),
      left: w ? round1(w.left) : null, label: w?.label || null, resetsAt: w?.resetsAt || null,
      ...(t.kind === 'metered' ? { spent: money(sum(new Map(runs.filter(r => r.provider === t.id && r.at >= monthStart).map((r, i) => [i, yuanOf(r)])))), limit: t.limit } : {}),
      uses: [...uses].map(([id, n]) => ({ item: id || null, points: round1(n * k) })).filter(u => u.points > 0),
      other: w && measured && total <= used ? round1(used - total) : w && !total ? round1(used) : null,   // used outside this app; null: cannot be told apart
      need: need.map(([item, n]) => ({ item, points: round1(n) })), short: short.map(([item, n]) => ({ item, points: round1(n) })) };
  }).filter(t => t.kind === 'quota' || t.uses.length || t.need.length || t.spent > 0);
  return { at: now, ais: out, items, moves, pinned };
}
const sum = map => [...map.values()].reduce((a, b) => a + b, 0);
const sorted = map => [...map].map(([ai, yuan]) => ({ ai, yuan: money(yuan) })).filter(x => x.yuan > 0).sort((a, b) => b.yuan - a.yuan);

// A floor that hands out no steps ahead: each AI's time on it so far, for the share still to do. null when there is nothing to go by.
function unitJobs(req, runs) {
  const { done, total } = req.units || {};
  if (!(done > 0) || !(total > done)) return null;
  const by = new Map();
  let n = 0;
  for (const r of runs) {
    if (typeof r.request !== 'string' || rootOf(r.request) !== req.id) continue;
    n += 1;
    const key = JSON.stringify([r.provider, r.model ?? null]);
    by.set(key, (by.get(key) || 0) + r.ms / MINUTE);
  }
  if (n < MIN_RUNS) return null;
  return [...by].map(([key, minutes]) => { const [provider, model] = JSON.parse(key); return { provider, model, role: 'write', minutes: minutes / done * (total - done) }; });
}

// What a request's modules still need, from the work ledger (work.state): a waiting one is written and checked, a written one is checked.
// fixedOf(index, role): the person chose this one.
function jobsOf(state, fixedOf = () => false) {
  const out = [];
  for (const m of state?.modules || []) {
    const write = m.rescuer?.provider ? m.rescuer : m.dispatch?.write, review = m.rescue_reviewer?.provider ? m.rescue_reviewer : m.dispatch?.review;
    // a module already written: the AI that really wrote it, which may be another than the one planned
    const wrote = m.state === 'reviewing' ? (m.steps || []).findLast(s => s.kind === 'write' && s.outcome === 'ok')?.provider : null;
    for (const [role, who, partner] of [['write', write, review], ['review', review, wrote ? { provider: wrote } : write]]) {
      if (!who?.provider || !(m.state === 'waiting' || (m.state === 'reviewing' && role === 'review'))) continue;
      out.push({ module: m.index, name: m.name, level: m.level || 'normal', role, provider: who.provider, model: who.model ?? null, partner: partner?.provider || null, fixed: Boolean(m.roles?.[role]) || fixedOf(m.index, role) });
    }
  }
  return out;
}

// One sentence for the home page's and the phone's answer to 「额度还够吗」.
function words(map) {
  const nameOf = id => map.ais.find(a => a.id === id)?.name || id;
  const short = map.items.filter(i => i.state === 'short'), moved = [...new Set(map.moves.map(m => nameOf(m.from) + ' 换 ' + nameOf(m.to)))];
  const top = map.items.find(i => i.id);
  const first = short.length ? '「' + short.map(i => i.title).join('」「') + '」的额度不够做完。'
    : moved.length ? '够做完：不够的那几步已经改派（' + moved.join('，') + '）。'
    : map.items.some(i => i.state === 'enough') ? (map.items.some(i => i.state === 'unsure') ? '算得出的都够做完，还有几件估不准。' : '额度够把手上的都做完。')
    : map.items.some(i => i.state === 'unsure') ? '手上的活还估不准要用多少，先看各家剩多少。' : '眼下没有在做的活。';
  const left = map.ais.filter(a => a.left !== null && a.kind === 'quota').map(a => a.name + ' 剩 ' + Math.round(a.left) + '%');
  return [first, left.length ? left.join('，') + '。' : '', top ? '花得最多的是「' + top.title + '」，约 ¥' + top.yuan + '。' : ''].filter(Boolean).join('\n');
}

module.exports = { build, jobsOf, words, lengthOf, MAX_ITEMS };
