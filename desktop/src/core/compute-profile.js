'use strict';
// ComputeProfile v1：一台执行机的硬件事实（本机或远程），给以后的 1F/2F 感知和 2A 算力分配共用。
// 只陈述事实、给建议，不拦任何决定。目前没有调用方，也不改 machine.js。
// null 一律表示「没观察到」，不是 0，也不是「没有」。容量单位 GB 指 1024³ 字节，和 machine.js 一致。
// accelerator 写 'cpu' 表示没有检测到可用的 GPU 加速（nvidia-smi 不存在、报错或超时都算），不保证机器上真的没有显卡。
// 多张显卡时，vramGb 是其中最大的一张的显存（单卡），张数写进 gpuName，不把显存加在一起。
// machine.js 的旧写法 kind:'ssh'、os:'windows' 可以直接传进来，输出统一成 'remote'、'win32'。

const SCHEMA_VERSION = 1;
const PROBE_TIMEOUT_MS = 1500;
const PROMPT_MAX = 300;
const LOCAL_HOST_ID = 'local';   // 固定写法，不用真实主机名
const GIB = 1024 ** 3;

const KIND = { local: 'local', remote: 'remote', ssh: 'remote' };
const OS = { darwin: 'darwin', linux: 'linux', win32: 'win32', windows: 'win32' };
const ARCH = { aarch64: 'arm64', x86_64: 'x64', amd64: 'x64' };
const ACCELERATOR = { cuda: 'cuda', mps: 'mps', cpu: 'cpu' };
const OS_NAME = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };

function check(ok, field) {
  if (!ok) throw new TypeError('ComputeProfile 字段无效：' + field);
}
function pick(table, value, field) {
  check(typeof value === 'string' && Object.hasOwn(table, value), field);
  return table[value];
}
function attempt(read) {
  try { return read(); } catch { return null; }
}

// 可为空的数字：不是有限数、为负、超出常理都当作没观察到，不从字符串里猜。
function size(value, max, { zero = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) return null;
  const rounded = Math.round(value * 10) / 10;
  return rounded > 0 || zero ? rounded : null;
}
function whole(value, max) {
  return Number.isSafeInteger(value) && value > 0 && value <= max ? value : null;
}

// 探测来的文字会进 AI 的上下文：去掉换行、控制符和看不见的字符，截短。
// 带路径、网址或账号（/ \ @ ~）的不是硬件名，整条不要，免得带出用户名和主机名。
function label(value, max) {
  if (typeof value !== 'string') return null;
  const text = value.toWellFormed().replace(/[\p{C}\p{Z}\uFFFD]+/gu, ' ').trim();
  if (!text || /[\\/@~]/.test(text)) return null;
  return text.slice(0, max).toWellFormed().replace(/\uFFFD$/, '').trim() || null;
}
function pythonVersion(value) {
  if (typeof value !== 'string') return null;
  return value.trim().match(/^(?:Python\s+)?(\d{1,2}\.\d{1,3}(?:\.\d{1,3})?(?:(?:a|b|rc)\d{1,3})?)\+?(?=\s|$)/i)?.[1] ?? null;
}

// kind、os、accelerator、hostId 决定这份画像说的是什么，写错就抛 TypeError，不替它猜一个。
// 其余字段写错只影响那一项，归一成 null。
function normalizeProfile(raw) {
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 'profile');
  check(raw.schemaVersion === undefined || raw.schemaVersion === SCHEMA_VERSION, 'schemaVersion');
  const kind = pick(KIND, raw.kind, 'kind');
  const os = pick(OS, raw.os, 'os');
  const accelerator = pick(ACCELERATOR, raw.accelerator, 'accelerator');
  const hostId = raw.hostId ?? (kind === 'local' ? LOCAL_HOST_ID : undefined);
  check(typeof hostId === 'string' && /^[\w.:-]{1,64}$/.test(hostId), 'hostId');
  const archName = typeof raw.arch === 'string' ? raw.arch.toLowerCase() : '';
  const arch = /^[a-z0-9_]{1,16}$/.test(archName) ? ARCH[archName] ?? archName : null;
  // MPS 只认 Apple 芯片的 Mac，Mac 上也没有 CUDA。
  check(accelerator !== 'mps' || (os === 'darwin' && (arch === 'arm64' || arch === null)), 'accelerator');
  check(accelerator !== 'cuda' || os !== 'darwin', 'accelerator');
  return {
    schemaVersion: SCHEMA_VERSION, hostId, kind, os, arch, accelerator,
    gpuName: label(raw.gpuName, 80),
    vramGb: size(raw.vramGb, 1e5),
    ramGb: size(raw.ramGb, 1e6),
    unifiedMemory: accelerator === 'mps' || raw.unifiedMemory === true,
    cpuCores: whole(raw.cpuCores, 1e5),
    diskFreeGb: size(raw.diskFreeGb, 1e9, { zero: true }),
    python: pythonVersion(raw.python),
    costPerHourCny: typeof raw.costPerHourCny === 'number' && raw.costPerHourCny >= 0 && raw.costPerHourCny <= 1e6
      ? Math.round(raw.costPerHourCny * 100) / 100 : null,
    capturedAt: whole(raw.capturedAt, 8.64e15),   // Unix 毫秒
  };
}

// 只读探测。报错、超时、连回调都不来，一律当作没读到。自己计时，因为卡在驱动里的进程可能杀不掉。
function probe(execFile, file, args) {
  return new Promise(resolve => {
    let child, done = false;
    const finish = text => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(text);
    };
    const timer = setTimeout(() => {
      finish('');
      attempt(() => child.kill('SIGKILL'));
    }, PROBE_TIMEOUT_MS);
    try {
      child = execFile(file, args, { timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 },
        (error, stdout) => finish(error ? '' : String(stdout ?? '')));
    } catch { finish(''); }
  });
}

// 每张卡一行「名称, 显存」。显存可能带单位，也可能是 [N/A]；不像这个样子的行是提示语，不是显卡。
function parseGpus(text) {
  const gpus = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^(.+),\s*(?:(\d+(?:\.\d+)?)\s*(MiB|GiB)?|\[?(?:N\/A|Not Supported|Unknown Error|Insufficient Permissions)\]?)\s*$/i);
    const name = m && label(m[1], 60);
    if (name) gpus.push({ name, vramGb: m[2] ? Number(m[2]) / (/^gib$/i.test(m[3]) ? 1 : 1024) : null });
  }
  if (!gpus.length) return null;
  const best = gpus.reduce((a, b) => (b.vramGb ?? 0) > (a.vramGb ?? 0) ? b : a);
  const same = gpus.every(g => g.name === best.name);
  return { vramGb: best.vramGb, name: best.name + (gpus.length === 1 ? '' : same ? ' ×' + gpus.length : ' 等 ' + gpus.length + ' 张') };
}

// 依赖全部可以注入：execFile 是 child_process 的回调写法。folder 是要看剩余空间的位置，默认用户目录，不写进结果。
// 从不抛错，也不会拒绝。三种系统以外的平台没有对应写法，返回 null。
async function detectLocalProfile({
  execFile = require('node:child_process').execFile, os = require('node:os'), fs = require('node:fs'), folder, now = Date.now,
} = {}) {
  const platform = attempt(() => os.platform());
  if (!Object.hasOwn(OS_NAME, platform ?? '')) return null;
  const arch = attempt(() => os.arch());
  const facts = {
    hostId: LOCAL_HOST_ID, kind: 'local', os: platform, arch, accelerator: 'cpu',
    ramGb: attempt(() => os.totalmem() / GIB),
    cpuCores: attempt(() => os.cpus().length),
    diskFreeGb: attempt(() => {
      const st = fs.statfsSync(folder ?? os.homedir());
      return st.bavail * st.bsize / GIB;
    }),
    capturedAt: attempt(now),
  };
  if (platform === 'darwin') {
    if (arch === 'arm64') {
      facts.accelerator = 'mps';
      const brand = label(await probe(execFile, 'sysctl', ['-n', 'machdep.cpu.brand_string']), 60);
      if (/^Apple /.test(brand ?? '')) facts.gpuName = brand;
    }
  } else {
    const gpu = parseGpus(await probe(execFile, 'nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']));
    if (gpu) Object.assign(facts, { accelerator: 'cuda', gpuName: gpu.name, vramGb: gpu.vramGb });
  }
  return normalizeProfile(facts);
}

// 一行事实，最多 300 个字符。不写 hostId。画像不成立时返回空串，调用方少注入一行，不会因此出错。
function formatForPrompt(profile) {
  const p = attempt(() => normalizeProfile(profile));
  if (!p) return '';
  const facts = [];
  if (p.gpuName) facts.push(p.gpuName);
  if (p.accelerator === 'mps') {
    facts.push('MPS 统一内存' + (p.ramGb === null ? '（大小没读到）' : ' ' + p.ramGb + ' GB'));
  } else {
    if (p.accelerator === 'cuda') {
      if (p.vramGb !== null) facts.push('CUDA 单卡显存 ' + p.vramGb + ' GB');
      else facts.push(p.unifiedMemory ? 'CUDA 与 CPU 共用内存' : 'CUDA 显存没读到');
    }
    if (p.ramGb !== null) facts.push('内存 ' + p.ramGb + ' GB');
    if (p.cpuCores !== null) facts.push('CPU ' + p.cpuCores + ' 核');
  }
  if (p.diskFreeGb !== null) facts.push('可用磁盘 ' + p.diskFreeGb + ' GB');
  if (p.python) facts.push('Python ' + p.python);
  if (p.costPerHourCny !== null) facts.push('每小时 ' + p.costPerHourCny + ' 元');
  if (p.accelerator === 'mps') facts.push('无独立 NVIDIA CUDA 显卡');
  if (p.accelerator === 'cpu') facts.push('没有检测到 NVIDIA CUDA 显卡');
  // 每个字段都有上限，最长约 220 个字符；slice 只防以后加字段时超出。
  return ('执行机：' + (p.kind === 'local' ? '本机' : '远程') + ' ' + OS_NAME[p.os] + ' (' + facts.join(' · ') + ')').slice(0, PROMPT_MAX);
}

// 计划里的数字原样来自 AI，写进理由前去掉浮点尾数。
const tidy = n => Number(n.toPrecision(6));
const RANK = { ok: 0, tight: 1, mismatch: 2 };

// 把计划的估计值和画像对一遍，只出建议。mismatch 是「照现在的写法对不上」，要不要照跑仍由 AI 和用户定。
// ok 必须有依据：该核对的量没给、给错，或机器这边没读到，都算 tight，并说明缺什么。
// plan：{ estimatedVramGb, estimatedMinutes, requiresCuda, datasetGb, maxBudgetCny }。estimatedVramGb 写 0 表示不用显存。
// suggestedPilotMinutes 是短程试跑的分钟数，和 research-comparison.js 的 pilotBudget（训练量）不是一回事。
function estimateFeasibility(profile, plan) {
  const p = attempt(() => normalizeProfile(profile));
  const want = plan && typeof plan === 'object' ? plan : {};
  const reasons = [];
  let level = 'ok', startable = true;
  const note = (to, reason) => {
    if (RANK[to] > RANK[level]) level = to;
    reasons.push(reason);
  };
  const given = (key, name) => {
    const value = want[key];
    if (value === undefined || value === null) return null;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
    note('tight', name + '不是有效的数字，没有用来核对');
    return null;
  };
  const vram = given('estimatedVramGb', '显存估计');
  const minutes = given('estimatedMinutes', '时长估计');
  const dataset = given('datasetGb', '数据集大小');
  const budget = given('maxBudgetCny', '预算上限');

  // 用量对上限：超过是 mismatch，到 warn 这个比例算接近上限。
  const compare = (need, limit, warn, needName, limitName) => {
    const text = needName + '约 ' + tidy(need) + ' GB，' + limitName + ' ' + limit + ' GB';
    if (need > limit) { note('mismatch', text + '，放不下'); return false; }
    if (need >= limit * warn) note('tight', text + '，接近上限');
    else note('ok', text + '，放得下（按总量算，没扣掉别的程序占用）');
    return true;
  };

  if (!p) {
    note('tight', '没有可用的机器画像，显存、磁盘和费用都没法核对');
  } else {
    if (want.requiresCuda === true && p.accelerator !== 'cuda') {
      startable = false;
      note('mismatch', p.accelerator === 'mps'
        ? '脚本只支持 CUDA，这台是 Apple 芯片（MPS），建议改用 MPS 或 CPU 能跑的轻量方案，或换一台 CUDA 机器'
        : '脚本只支持 CUDA，这台没有检测到 CUDA 显卡，建议改用 CPU 能跑的轻量方案，或换一台 CUDA 机器');
    }
    if (vram === null) {
      if (want.estimatedVramGb === undefined || want.estimatedVramGb === null) note('tight', '没有给显存估计，先短跑一次量出实际占用');
    } else if (vram > 0) {
      if (p.accelerator === 'cpu') note('tight', '没有检测到 GPU，只能按 CPU 和内存估，速度可能慢很多');
      // 统一内存要和系统、别的程序分，提早提醒。
      const shared = p.accelerator !== 'cuda' || (p.unifiedMemory && p.vramGb === null);
      const limit = shared ? p.ramGb : p.vramGb;
      const name = !shared ? '单卡显存' : p.accelerator === 'cpu' ? '内存' : '统一内存';
      if (limit === null) note('tight', '没读到这台机器的' + name + '大小，放不放得下还不清楚');
      else compare(vram, limit, shared ? 0.7 : 0.85, p.accelerator === 'cpu' ? '估计内存' : '估计显存', name);
    }
    if (dataset > 0) {
      if (p.diskFreeGb === null) note('tight', '没读到可用磁盘，数据集放不放得下还不清楚');
      else if (dataset > p.diskFreeGb) {
        startable = false;
        note('mismatch', '数据集约 ' + tidy(dataset) + ' GB，可用磁盘 ' + p.diskFreeGb + ' GB，放不下');
      } else if (dataset >= p.diskFreeGb * 0.85) {
        note('tight', '数据集约 ' + tidy(dataset) + ' GB，可用磁盘 ' + p.diskFreeGb + ' GB，接近上限，权重和日志还要占地方');
      } else note('ok', '数据集约 ' + tidy(dataset) + ' GB，可用磁盘 ' + p.diskFreeGb + ' GB，放得下');
    }
    if (budget !== null) {
      if (p.costPerHourCny === null) {
        if (p.kind === 'local') note('ok', '本机没有登记每小时费用，预算没有核对');
        else note('tight', '不知道这台机器每小时多少钱，预算没法核对');
      } else if (p.costPerHourCny > 0) {
        if (minutes === null) note('tight', '没有时长估计，总费用没法核对');
        else {
          const cost = Math.round(p.costPerHourCny * minutes / 60 * 100) / 100;
          const text = '估计花费约 ' + cost + ' 元，预算 ' + tidy(budget) + ' 元';
          if (cost > budget) note('mismatch', text + '，超出了');
          else if (cost >= budget * 0.85 && cost > 0) note('tight', text + '，接近上限');
          else note('ok', text + '，够用');
        }
      }
    }
  }
  if (!reasons.length) reasons.push('计划不用显存，也没有列出别的要核对的量');

  // 起不来的脚本试跑也没用。起得来的，取全程的一成，5 到 30 分钟，并且不超过全程和预算。
  let suggestPilot = startable && level !== 'ok', suggestedPilotMinutes = null;
  if (suggestPilot) {
    const affordable = budget !== null && p?.costPerHourCny > 0 ? Math.floor(budget / p.costPerHourCny * 60) : Infinity;
    if (affordable < 1) {
      suggestPilot = false;
      reasons.push('预算还不够一次一分钟的试跑');
    } else if (minutes > 0) {
      suggestedPilotMinutes = Math.min(Math.max(1, Math.ceil(minutes)), affordable, Math.max(5, Math.min(30, Math.ceil(minutes * 0.1))));
    }
  }
  return { level, reasons, suggestPilot, suggestedPilotMinutes };
}

module.exports = { SCHEMA_VERSION, PROBE_TIMEOUT_MS, PROMPT_MAX, normalizeProfile, detectLocalProfile, formatForPrompt, estimateFeasibility };
