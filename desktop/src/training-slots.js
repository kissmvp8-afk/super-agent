'use strict';
const crypto = require('node:crypto');
const idFor = (s) =>
  'slot-' + crypto.createHash('sha256').update([s.gpu, s.mem, s.mig, s.ordinal].join(':')).digest('hex').slice(0, 10);
function inventory(csv, listing = '') {
  const gpus = [];
  for (const line of csv.split(/\r?\n/)) {
    const m = line.trim().match(/^(.+),\s*(\d+)(?:\s*MiB)?$/i);
    if (m && +m[2] > 0) gpus.push({ index: gpus.length, name: m[1].slice(0, 120), memMB: +m[2], mig: false });
  }
  let gpu;
  for (const line of listing.split(/\r?\n/)) {
    const card = line.match(/^GPU (\d+):/);
    if (card) {
      gpu = gpus[+card[1]];
      continue;
    }
    const part = line.match(/\(UUID:\s*(MIG-[a-zA-Z0-9/-]{8,100})\)/);
    if (gpu && part) {
      gpu.mig = true;
      (gpu.devices ??= []).push(part[1]);
      const profile = line.match(/\bMIG\s+(\S+)\s+Device/i)?.[1];
      if (profile) (gpu.partitions ??= []).push({ id: part[1], profile });
    }
  }
  return gpus;
}
function configure(gpus, input) {
  if (!Array.isArray(input) || !input.length || input.length > 64) throw Error('请选择训练槽位');
  const used = new Map(),
    migs = new Set();
  return input.map((raw) => {
    const card = gpus.find((g) => g.index === raw?.gpu);
    if (!card) throw Error('请选择这台机器检测到的显卡');
    const group = used.get(card.index) || [],
      mem = raw.mem ?? null,
      mig = raw.mig ?? null;
    if ((mig && (!card.devices?.includes(mig) || migs.has(mig))) || group.some((x) => Boolean(x.mig) !== Boolean(mig)))
      throw Error('MIG 设备号无效或重复');
    if (mig) migs.add(mig);
    if (mem !== null && (!Number.isInteger(mem) || mem < 1 || mem > card.memMB)) throw Error('槽位显存超出显卡容量');
    if (
      !mig &&
      (group.length >= 3 ||
        (group.length && (gpus.length !== 1 || mem === null || group.some((x) => x.mem === null))) ||
        group.reduce((n, x) => n + (x.mem || 0), mem || 0) > card.memMB)
    )
      throw Error('显存不能超额，单卡最多三个槽位');
    const slot = { gpu: card.index, mem, mig, ordinal: group.length };
    group.push(slot);
    used.set(card.index, group);
    return { id: idFor(slot), gpu: card.index, mem, mig };
  });
}
function environment(slot, gpus) {
  if (typeof slot?.gpu !== 'number') return {};
  if (!Number.isInteger(slot.gpu) || slot.gpu < 0 || (slot.mig && !/^MIG-[a-zA-Z0-9/-]{8,100}$/.test(slot.mig)))
    throw Error('槽位设备号不对');
  const env = { CUDA_VISIBLE_DEVICES: slot.mig || String(slot.gpu) };
  if (slot.mem != null) {
    const card = gpus.find((g) => g.index === slot.gpu);
    if (!card || !Number.isInteger(slot.mem) || slot.mem <= 0 || slot.mem > card.memMB) throw Error('槽位显存不对');
    env.SUPER_AGENT_GPU_MEM_FRACTION = String(slot.mem / card.memMB);
    // PyTorch's allocator accepts split sizes here. Its hard fraction is set by the training script.
    env.PYTORCH_CUDA_ALLOC_CONF = 'max_split_size_mb:' + Math.max(21, Math.min(128, Math.floor(slot.mem / 4)));
  }
  return env;
}
// Bill overlapping execution in slices bounded by starts and finishes; the per-machine price is charged once.
function shares(rows, start, end) {
  const events = [];
  for (const r of rows) {
    const a = Math.max(start, r.since),
      b = Math.min(end, r.until ?? end);
    if (a < b) events.push({ at: a, start: true, key: r.key }, { at: b, start: false, key: r.key });
  }
  events.sort((a, b) => a.at - b.at);
  const entered = new Map(),
    out = {};
  let previous = start,
    perSlot = 0;
  for (const e of events) {
    if (entered.size) perSlot += (e.at - previous) / entered.size;
    if (e.start) entered.set(e.key, perSlot);
    else {
      out[e.key] = perSlot - entered.get(e.key);
      entered.delete(e.key);
    }
    previous = e.at;
  }
  return out;
}
// How many CPU trainings this computer takes at once: half its cores, at least one, at most six (research-seed-batch.js uses the same).
const MAX_CPU_SLOTS = 6;
function cpuSlots(cpus) {
  return Math.max(1, Math.min(MAX_CPU_SLOTS, Math.floor((Number(cpus) || 1) / 2)));
}
class SlotLedger {
  constructor(store, now = Date.now, cpus = () => require('node:os').cpus().length) {
    this.store = store;
    this.now = now;
    this.cpus = cpus;
  }
  data(m) {
    return ((this.store.runtime ??= {})[m.id] ??= { queue: [], active: [], history: [] });
  }
  // Slots set up by the person win. Otherwise one, except this computer without a graphics card checked: training there runs on the
  // CPU, so half its cores can each take a run (2026-12-15 第八次实测: on a 4-core computer three /swarm plans queued on one slot).
  slots(m) {
    if (m.slots?.length) return m.slots;
    const n = m.kind === 'local' && !m.gpus?.length ? cpuSlots(this.cpus()) : 1;
    return Array.from({ length: n }, (_, i) => ({ id: i ? 'cpu-' + (i + 1) : 'default', gpu: null, mem: null, mig: null }));
  }
  claim(m, req, direction, folder) {
    const data = this.data(m),
      prior = data.active.find((s) => s.request === req);
    if (prior) return prior;
    const joining = !data.queue.some((q) => q.request === req);
    if (joining) data.queue.push({ request: req, direction, folder, since: this.now() });
    const slot = this.slots(m).find((s) => !data.active.some((a) => a.slot === s.id));
    if (!slot || data.queue[0].request !== req) {
      if (joining) this.store.save();
      return null;
    }
    const job = {
      ...data.queue.shift(),
      key: crypto.randomUUID(),
      slot: slot.id,
      since: this.now(),
      rate: m.paid ? m.price : 0,
    };
    data.active.push(job);
    this.store.save();
    return job;
  }
  begin(m, request) {
    const active = this.data(m).active.find((a) => a.request === request);
    if (active && active.began == null) {
      active.began = this.now();
      this.store.save();
    }
  }
  release(m, request, elapsed) {
    const d = this.data(m),
      i = d.active.findIndex((a) => a.request === request);
    d.queue = d.queue.filter((q) => q.request !== request);
    if (i < 0) {
      this.store.save();
      return;
    }
    const [job] = d.active.splice(i, 1),
      until = this.now();
    d.idleSince = until;
    if (job.began != null) {
      d.history.push({
        ...job,
        since: job.began,
        until: Math.min(until, Number.isFinite(elapsed) ? job.began + elapsed : until),
      });
    }
    this.store.save();
    return shares(this.rows(m), job.began ?? until, until)[job.key] || 0;
  }
  rows(m) {
    const d = this.data(m);
    return [...d.history, ...d.active.filter((a) => a.began != null).map((a) => ({ ...a, since: a.began }))];
  }
  totals(m, monthStart) {
    const rows = this.rows(m),
      allocation = shares(rows, monthStart, this.now()),
      totals = new Map();
    for (const a of rows)
      if (allocation[a.key])
        totals.set(a.request, (totals.get(a.request) || 0) + (allocation[a.key] * a.rate) / 3600000);
    return totals;
  }
  spent(m, req, monthStart) {
    return this.totals(m, monthStart).get(req) || 0;
  }
  view(m) {
    const d = this.data(m);
    const visible = ({ request, direction, since }) => ({ request, direction, since });
    return {
      ...m,
      platform: m.platform || 'none',
      power: d.power || 'unknown',
      slots: this.slots(m).map((s) => {
        const a = d.active.find((x) => x.slot === s.id);
        return { ...s, busy: a ? visible(a) : null };
      }),
      queue: d.queue.map(visible),
    };
  }
}
module.exports = { inventory, configure, environment, shares, cpuSlots, MAX_CPU_SLOTS, SlotLedger };
