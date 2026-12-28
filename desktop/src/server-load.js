'use strict';
// 服务器负载监控（servers:load 的主进程这一半）：给 renderer/server-load.js 的「负载」页供数。
// 不模拟、不推算成别的单位：CPU 来自两次采样间隔里的 /proc/stat（本机用 os.cpus()）差值，
// 内存来自 /proc/meminfo（没有 MemAvailable 的用 os.freemem()），显卡来自 nvidia-smi，负载均值来自 /proc/loadavg（本机 os.loadavg()）。
// 历史点、状态灯格、底部事件只在页面打开、前端轮询时才增长；SSH 探测同一时间每台机器最多一个在跑，超时即杀子进程。
const os = require('node:os');
const fs = require('node:fs');
const { sshArgs, sshWords } = require('./machine');
const { cpuSlots } = require('./training-slots');

const LOCAL_ID = 'local-load';
const HISTORY_MAX = 48;     // 槽位条与 Demand/Capacity 曲线的点数（约 1 分钟细粒度历史）
const MIN_SAMPLE_GAP_MS = 1200;
const HEALTH_MAX = 10;      // 右上角 2×5 状态格
const EVENTS_MAX = 12;
const MAX_SLOTS_DRAWN = 8;  // 蓝本卡片一排最多画 8 个实例槽

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const shq = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

// Linux/Unix 远端只读探针：0.35 秒间隔读两次整机 CPU jiffies，加内存、负载均值、显卡，不装任何东西。
const UNIX_PROBE_SCRIPT = [
  'echo "CORES $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo 1)"',
  'echo "LOAD $(awk \'{print $1, $2, $3}\' /proc/loadavg 2>/dev/null)"',
  'echo "MEM $(awk \'/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{print (t?t:0), (a==""?t:a)}\' /proc/meminfo 2>/dev/null)"',
  'echo "CPU_A $(awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8,$9; exit}\' /proc/stat 2>/dev/null)"',
  'sleep 0.35',
  'echo "CPU_B $(awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8,$9; exit}\' /proc/stat 2>/dev/null)"',
  'if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null | sed \'s/^/GPU /\'; fi',
].join('\n');

const WIN_PROBE_SCRIPT = [
  '$c = Get-CimInstance Win32_Processor',
  '$o = Get-CimInstance Win32_OperatingSystem',
  '"CORES " + [int](($c | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum)',
  '"CPU " + [int](($c | Measure-Object -Property LoadPercentage -Average).Average)',
  '"MEM " + [int64]$o.TotalVisibleMemorySize + " " + [int64]$o.FreePhysicalMemory',
].join('; ');
const GPU_QUERY = '--query-gpu=index,name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits';
const GPU_ARGS = ['--query-gpu=index,name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'];

function remoteCommand(m) {
  return m.os === 'windows' ? 'powershell -NoProfile -Command ' + shq(WIN_PROBE_SCRIPT) : 'sh -c ' + shq(UNIX_PROBE_SCRIPT);
}

function parseGpuLine(line) {
  const m = line.match(/^GPU\s+(\d+),\s*([\s\S]*?),\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*$/);
  if (!m) return null;
  const util = clamp(Math.round(Number(m[3])), 0, 100), used = Number(m[4]), total = Number(m[5]);
  return { index: Number(m[1]), name: m[2].trim() || 'GPU', util, memUsedMiB: used, memTotalMiB: total,
    memPct: total > 0 ? clamp(Math.round((used / total) * 100), 0, 100) : null };
}

function parseCpuTimes(line) {
  const nums = line.trim().split(/\s+/).map(Number);
  return nums.length >= 4 && nums.every(Number.isFinite) ? nums : null;
}

// 两次 /proc/stat 的差值：idle 含 iowait，总量只取前 8 项（user..steal，guest 已含在 user 里不重复加）。
function cpuDeltaPct(a, b) {
  if (!a || !b || b.length < 4 || a.length < 4) return null;
  let total = 0;
  for (let i = 0; i < Math.min(8, a.length, b.length); i++) total += Math.max(0, b[i] - a[i]);
  const idle = Math.max(0, b[3] - a[3]) + Math.max(0, (b[4] || 0) - (a[4] || 0));
  if (total <= 0 || idle > total * 1.05) return null;
  return clamp(Math.round((1 - idle / total) * 100), 0, 100);
}

function parseProbe(text) {
  const out = { cores: null, load1: null, load5: null, load15: null, memTotalKb: null, memAvailKb: null, cpu: null, gpus: [] };
  let cpuA = null, cpuB = null;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    let m;
    if ((m = line.match(/^CORES\s+(\d+)$/))) out.cores = Math.max(1, Number(m[1]));
    else if ((m = line.match(/^CPU\s+(\d{1,3})$/))) out.cpu = clamp(Number(m[1]), 0, 100);
    else if ((m = line.match(/^LOAD\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)$/))) { out.load1 = Number(m[1]); out.load5 = Number(m[2]); out.load15 = Number(m[3]); }
    else if ((m = line.match(/^MEM\s+(\d+)\s+(\d+)$/))) { out.memTotalKb = Number(m[1]); out.memAvailKb = Number(m[2]); }
    else if ((m = line.match(/^CPU_A\s+(.+)$/))) cpuA = parseCpuTimes(m[1]);
    else if ((m = line.match(/^CPU_B\s+(.+)$/))) cpuB = parseCpuTimes(m[1]);
    else if (line.startsWith('GPU ')) { const g = parseGpuLine(line); if (g) out.gpus.push(g); }
  }
  if (out.cpu == null && cpuA && cpuB) out.cpu = cpuDeltaPct(cpuA, cpuB);
  out.gpus.sort((a, b) => a.index - b.index);
  if (out.memTotalKb > 0 && out.memAvailKb != null) {
    out.memPct = clamp(Math.round((1 - out.memAvailKb / out.memTotalKb) * 100), 0, 100);
    out.memUsedGiB = (out.memTotalKb - out.memAvailKb) / 1048576;
    out.memTotalGiB = out.memTotalKb / 1048576;
  } else { out.memPct = null; out.memUsedGiB = null; out.memTotalGiB = null; }
  return out;
}

function localMem() {
  try {
    const text = fs.readFileSync('/proc/meminfo', 'utf8');
    const t = Number(text.match(/^MemTotal:\s+(\d+)/m)?.[1]), a = Number(text.match(/^MemAvailable:\s+(\d+)/m)?.[1]);
    if (t > 0 && Number.isFinite(a)) return { memTotalKb: t, memAvailKb: a };
  } catch { /* not Linux */ }
  const t = Math.round(os.totalmem() / 1024), f = Math.round(os.freemem() / 1024);
  return { memTotalKb: t, memAvailKb: f };
}

async function probeLocal(machines) {
  const sample = () => os.cpus().map(c => ({ idle: c.times.idle, total: c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq }));
  const a = sample();
  await new Promise(r => setTimeout(r, 300));
  const b = sample();
  let idle = 0, total = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    total += Math.max(0, b[i].total - a[i].total);
    idle += Math.max(0, b[i].idle - a[i].idle);
  }
  const load = os.loadavg(), mem = localMem(), cores = os.cpus().length || os.availableParallelism?.() || 1;
  let gpus = [];
  if (machines) {
    try {
      const r = await machines.exec('nvidia-smi', GPU_ARGS, { signal: AbortSignal.timeout(2500) });
      if (r.code === 0) gpus = String(r.tail || '').split('\n').map(l => l.trim() && parseGpuLine('GPU ' + l.trim())).filter(Boolean);
    } catch { /* no NVIDIA GPU or no driver on this machine */ }
  }
  const p = parseProbe([
    'CORES ' + cores,
    `LOAD ${load[0].toFixed(2)} ${load[1].toFixed(2)} ${load[2].toFixed(2)}`,
    `MEM ${mem.memTotalKb} ${mem.memAvailKb}`,
    `CPU ${total > 0 ? clamp(Math.round((1 - idle / total) * 100), 0, 100) : 0}`,
    ...gpus.map(g => `GPU ${g.index}, ${g.name}, ${g.util}, ${g.memUsedMiB}, ${g.memTotalMiB}`),
  ].join('\n'));
  return p;
}

function ageWords(ms, now) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 1 ? '刚刚' : s < 60 ? s + ' 秒前' : Math.floor(s / 60) + ' 分钟前';
}

class ServerLoadMonitor {
  constructor({ store, machines, tools, localProbe, sshProbe, now = Date.now }) {
    this.store = store;
    this.machines = machines;
    this.tools = tools;
    this.localProbe = localProbe || (() => probeLocal(machines));
    this.sshProbe = sshProbe || (async m => {
      const r = await this.machines.exec('ssh', [...sshArgs(m), m.host, remoteCommand(m)], { signal: AbortSignal.timeout(9000) });
      if (r.code !== 0) throw new Error(r.code === 255 ? sshWords(r.tail) : (r.tail || '').trim().slice(0, 120) || ('退出码 ' + r.code));
      return parseProbe(r.tail);
    });
    this.now = now;
    this.state = new Map();   // card id -> { history, health, events, overTarget, saturated, wasOk, lastSampleAt, last, seq, okTimes }
    this.inflight = new Map();
  }

  _st(id) {
    let s = this.state.get(id);
    if (!s) { s = { history: [], health: [], events: [], overTarget: false, saturated: false, wasOk: null, lastSampleAt: 0, last: null, seq: 0 }; this.state.set(id, s); }
    return s;
  }

  _pushEvent(s, kind, text, detail, at) {
    s.events.unshift({ id: 'e' + (++s.seq), at, kind, text, detail });
    if (s.events.length > EVENTS_MAX) s.events.length = EVENTS_MAX;
  }

  // 把一次真实探测结果记进历史/灯格/事件（两次轮询太近时不重复记点，只更新实时读数）
  _record(id, ok, sample, target, at) {
    const s = this._st(id);
    const fresh = !s.last || at - s.lastSampleAt >= MIN_SAMPLE_GAP_MS;
    if (s.wasOk === null && ok) this._pushEvent(s, 'info', '开始实时观测', 'CPU ' + sample.cpu + '%', at);
    else if (s.wasOk === false && ok) this._pushEvent(s, 'up', '恢复连接', 'CPU ' + sample.cpu + '%', at);
    else if (ok === false && s.wasOk !== false) this._pushEvent(s, 'hot', '连接中断，读不到负载', '离线', at);
    s.wasOk = ok;

    if (ok) {
      const loadPct = sample.demand;
      const over = sample.cpu != null ? Math.max(sample.cpu, sample.hasGpu ? loadPct : 0) : loadPct;
      const mainMetric = (sample.hasGpu && sample.avgGpu >= (sample.cpu ?? 0) ? 'GPU ' + sample.avgGpu : 'CPU ' + sample.cpu) + '%';
      if (!s.saturated && over >= 92) { s.saturated = true; this._pushEvent(s, 'max', '算力接近满载', mainMetric, at); }
      else if (s.saturated && over <= 84) s.saturated = false;
      if (!s.overTarget && over >= target + 3) { s.overTarget = true; this._pushEvent(s, 'hot', '负载升过目标 ' + target + '%', mainMetric, at); }
      else if (s.overTarget && over <= target - 5) { s.overTarget = false; this._pushEvent(s, 'down', '负载回落到目标内', mainMetric, at); }
      s.last = sample;
      if (fresh) {
        s.lastSampleAt = at;
        s.history.push({ at, demand: Math.round(sample.demand), capacity: target });
        if (s.history.length > HISTORY_MAX) s.history.shift();
      }
      s.health.push(over >= target + 3 ? 'hot' : 'ok');
    } else {
      s.health.push('bad');
    }
    while (s.health.length > HEALTH_MAX) s.health.shift();
  }

  async _runProbe(entry) {
    const key = entry.id;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const task = (async () => {
      if (entry.kind === 'local') return await this.localProbe();
      return await this.sshProbe(entry.machine);
    })();
    this.inflight.set(key, task);
    try { return await task; } finally { if (this.inflight.get(key) === task) this.inflight.delete(key); }
  }

  _entryLocal(localEntry) {
    return { id: LOCAL_ID, kind: 'local', name: (localEntry?.name || '这台电脑'), machine: localEntry || null,
      badge: '本机', hostText: '这台电脑' };
  }

  _entryRemote(m) {
    const gpuCount = (m.gpus || []).length || (m.slots || []).filter(s => s.gpu != null).length;
    return { id: m.id, kind: 'ssh', name: m.name, machine: m, badge: gpuCount ? 'GPU ×' + gpuCount : 'SSH',
      hostText: m.host + (m.port ? ':' + m.port : '') };
  }

  // ids 可选：只探测指定机器（前端按机器各自节奏轮询，本机快、远端慢互不拖住），未传时探测全部。
  // 只被探测的机器才推进它的历史、灯格与事件；只传本机 id 不会给远端机器多刷一次状态格。
  async view({ target, ids } = {}) {
    const tNum = Number(target), safeTarget = Number.isInteger(tNum) && tNum >= 30 && tNum <= 90 ? tNum : 60;
    const want = Array.isArray(ids) ? new Set(ids.filter(x => typeof x === 'string').slice(0, 64)) : null;
    const at = this.now();
    const all = this.store.list();
    const localEntry = all.find(m => m.kind === 'local') || null;
    const allEntries = [this._entryLocal(localEntry), ...all.filter(m => m.kind === 'ssh').map(m => this._entryRemote(m))];
    const entries = allEntries.filter(e => !want || want.has(e.id));
    const toolsJobs = this.tools?.view?.().jobs || [];
    const queueJobs = toolsJobs.filter(j => j.state === 'queued').length;

    const cards = await Promise.all(entries.map(async entry => {
      const st = this._st(entry.id);
      const t0 = this.now();
      let sample = null, error = null;
      try {
        const raw = await this._runProbe(entry);
        const cpu = raw.cpu;
        const memPct = raw.memPct;
        const gpus = raw.gpus || [];
        const hasGpu = gpus.length > 0;
        const avgGpu = hasGpu ? Math.round(gpus.reduce((a, g) => a + g.util, 0) / gpus.length) : null;
        const vramPct = hasGpu && gpus.some(g => g.memPct != null)
          ? Math.round(gpus.filter(g => g.memPct != null).reduce((a, g) => a + g.memPct, 0) / gpus.filter(g => g.memPct != null).length) : null;
        const ledgerBusy = (entry.machine?.slots || []).filter(s => s.busy).length;
        // 槽位：有显卡一卡一槽（画真实 GPU 利用率）；无显卡按 CPU 训练槽位数画，各槽都标整机真实 CPU 占用并写清口径。
        let slots;
        if (hasGpu) slots = gpus.map(g => ({ id: 'g' + g.index, label: 'G' + g.index, kind: 'gpu', util: g.util, memPct: g.memPct, name: g.name, active: g.util >= 10 }));
        else {
          const n = cpuSlots(raw.cores || 1);
          slots = Array.from({ length: n }, (_, i) => ({ id: 'c' + i, label: 'C' + (i + 1), kind: 'cpu', util: cpu, memPct: null, name: 'CPU 槽 ' + (i + 1) + '（整机 CPU 占用）', active: cpu != null && cpu >= 25 }));
        }
        const activeCount = slots.filter(s => s.active).length;
        const demand = hasGpu ? Math.max(avgGpu ?? 0, ledgerBusy > 0 ? Math.min(100, Math.round((ledgerBusy / Math.max(1, slots.length)) * 100)) : 0) : (cpu ?? 0);
        sample = { cpu, memPct, memUsedGiB: raw.memUsedGiB, memTotalGiB: raw.memTotalGiB, vramPct, load1: raw.load1, load5: raw.load5, load15: raw.load15,
          cores: raw.cores, hasGpu, avgGpu, slots, totalSlots: slots.length, activeCount, ledgerBusy,
          demand, gpuUsedText: hasGpu ? gpus.map(g => Math.round(g.memUsedMiB / 1024 * 10) / 10 + '/' + (Math.round(g.memTotalMiB / 1024 * 10) / 10) + 'G').join('，') : null };
        this._record(entry.id, true, sample, safeTarget, at);
      } catch (e) {
        const words = e?.aborted ? '读取超时（已停止等待）' : String(e?.message || '连不上').replace(/\s+/g, ' ').slice(0, 90);
        error = words;
        this._record(entry.id, false, null, safeTarget, at);
      }
      const last = sample || st.last;   // 连不上时展示上一次读数并标明是旧值，不画成 0
      const cap = sample ? safeTarget : 0;
      const history = sample
        ? (st.history.length ? st.history.map(h => ({ ...h })) : [{ at, demand: Math.round(sample.demand), capacity: cap }])
        : st.history.map(h => ({ ...h, capacity: 0 }));
      return {
        id: entry.id, name: entry.name, kind: entry.kind, badge: entry.badge, hostText: entry.hostText,
        ok: Boolean(sample), error, at: sample ? at : (st.lastSampleAt || null), probeMs: sample ? Math.max(1, Math.round(this.now() - t0)) : null,
        cpu: last?.cpu ?? null, cpuFresh: Boolean(sample), memPct: last?.memPct ?? null, memUsedGiB: last?.memUsedGiB ?? null, memTotalGiB: last?.memTotalGiB ?? null,
        vramPct: last?.vramPct ?? null, gpuUsedText: last?.gpuUsedText ?? null, hasGpu: Boolean(last?.hasGpu), avgGpu: last?.avgGpu ?? null,
        load1: last?.load1 ?? null, load5: last?.load5 ?? null, load15: last?.load15 ?? null, cores: last?.cores ?? null,
        slots: sample ? sample.slots : (last?.slots || []), totalSlots: last?.totalSlots ?? 0, activeCount: sample ? sample.activeCount : (last?.activeCount ?? 0),
        ledgerBusy: last?.ledgerBusy ?? 0, demand: sample ? Math.round(sample.demand) : null, capacity: cap, target: safeTarget,
        history, health: st.health.slice(), events: st.events.slice(0, 3).map(ev => ({ ...ev, ago: ageWords(ev.at, this.now()) })),
        jobs: toolsJobs.filter(j => j.machine === entry.id || (entry.kind === 'local' && j.machine === entry.machine?.id)).map(j => ({ name: j.name, state: j.state, project: j.project, startedAt: j.startedAt || null })),
        queueTotal: queueJobs, slotsLedger: { busy: last?.ledgerBusy ?? 0, total: entry.machine?.slots?.length || 0 },
      };
    }));
    return { target: safeTarget, at, machineIds: allEntries.map(e => e.id), machines: cards };
  }
}

module.exports = { ServerLoadMonitor, parseProbe, remoteCommand, LOCAL_ID, cpuDeltaPct, UNIX_PROBE_SCRIPT, HISTORY_MAX };
