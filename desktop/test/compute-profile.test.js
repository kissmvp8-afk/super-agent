'use strict';
// 全部用注入的假探测，不看跑测试那台机器的真实硬件。

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  PROBE_TIMEOUT_MS, PROMPT_MAX, normalizeProfile, detectLocalProfile, formatForPrompt, estimateFeasibility,
} = require('../src/core/compute-profile');

const GIB = 1024 ** 3;
const NOW = 1_798_000_000_000;
const boom = () => { throw new Error('读不到'); };
const fakeOs = (platform, arch, ramGb, cores) => ({
  platform: () => platform, arch: () => arch, totalmem: () => ramGb * GIB,
  cpus: () => Array(cores).fill({}), homedir: () => '/home/alice', hostname: () => 'alice-workstation',
});
const fakeFs = freeGb => ({ statfsSync: () => ({ bavail: freeGb * 256, bsize: GIB / 256 }) });
// 每个命令给一份输出或一个错误，调用过的命令记在 calls 里。
const fakeExec = (outputs, calls = []) => (file, args, options, done) => {
  calls.push({ file, args, options });
  const out = outputs[file];
  if (typeof out === 'string') done(null, out, '');
  else done(out ?? Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), out?.partial ?? '', '');
  return { kill() {} };
};
const detect = (os, outputs = {}, extra = {}) =>
  detectLocalProfile({ os, fs: fakeFs(120), execFile: fakeExec(outputs, extra.calls), now: () => NOW, ...extra });

const mac = { hostId: 'local', kind: 'local', os: 'darwin', arch: 'arm64', accelerator: 'mps', gpuName: 'Apple M3 Pro', ramGb: 36, diskFreeGb: 120, cpuCores: 12 };
const cuda = { hostId: 'm-0123456789ab', kind: 'remote', os: 'linux', arch: 'x64', accelerator: 'cuda', gpuName: 'NVIDIA RTX 4090', vramGb: 24, ramGb: 64, diskFreeGb: 500, cpuCores: 16, costPerHourCny: 2 };
const plan = { estimatedVramGb: 10, estimatedMinutes: 600, requiresCuda: false, datasetGb: 20, maxBudgetCny: 100 };

test('Apple 芯片的 Mac：MPS、统一内存、芯片名，不去找 nvidia-smi', async () => {
  const calls = [];
  const p = await detect(fakeOs('darwin', 'arm64', 36, 12), { sysctl: 'Apple M3 Pro\n' }, { calls });
  assert.deepEqual(p, {
    schemaVersion: 1, hostId: 'local', kind: 'local', os: 'darwin', arch: 'arm64', accelerator: 'mps', gpuName: 'Apple M3 Pro',
    vramGb: null, ramGb: 36, unifiedMemory: true, cpuCores: 12, diskFreeGb: 120, python: null, costPerHourCny: null, capturedAt: NOW,
  });
  assert.deepEqual(calls.map(c => [c.file, ...c.args]), [['sysctl', '-n', 'machdep.cpu.brand_string']]);
  assert.equal(formatForPrompt(p), '执行机：本机 macOS (Apple M3 Pro · MPS 统一内存 36 GB · 可用磁盘 120 GB · 无独立 NVIDIA CUDA 显卡)');
  // 读到的不是芯片名就不写。
  assert.equal((await detect(fakeOs('darwin', 'arm64', 36, 12), { sysctl: 'unknown oid\n' })).gpuName, null);
});

test('Intel 芯片的 Mac 不算 MPS', async () => {
  const calls = [];
  const p = await detect(fakeOs('darwin', 'x64', 16, 8), { sysctl: 'Intel(R) Core(TM) i7' }, { calls });
  assert.equal(p.accelerator, 'cpu');
  assert.equal(p.unifiedMemory, false);
  assert.equal(p.gpuName, null);
  assert.deepEqual(calls, []);
});

test('Linux 和 Windows 有 NVIDIA 显卡：显存带不带单位都认，多张卡按单卡记', async () => {
  for (const [platform, out, gpuName, vramGb] of [
    ['linux', 'NVIDIA GeForce RTX 4090, 24564\n', 'NVIDIA GeForce RTX 4090', 24],
    ['win32', 'NVIDIA GeForce RTX 4060 Laptop GPU, 8188 MiB\r\n', 'NVIDIA GeForce RTX 4060 Laptop GPU', 8],
    ['linux', 'NVIDIA A100-SXM4-80GB, 81920\n'.repeat(4), 'NVIDIA A100-SXM4-80GB ×4', 80],
    ['linux', 'NVIDIA T400, 2048\nNVIDIA RTX A6000, 49152\n', 'NVIDIA RTX A6000 等 2 张', 48],
    ['linux', 'NVIDIA GH200, [N/A]\n', 'NVIDIA GH200', null],
  ]) {
    const calls = [];
    const p = await detect(fakeOs(platform, 'x64', 64, 16), { 'nvidia-smi': out }, { calls });
    assert.deepEqual([p.os, p.accelerator, p.gpuName, p.vramGb, p.unifiedMemory], [platform, 'cuda', gpuName, vramGb, false]);
    assert.equal(calls[0].options.timeout, PROBE_TIMEOUT_MS);
  }
});

test('没有显卡，或 nvidia-smi 只回了提示语：按 CPU 记，不编显存', async () => {
  for (const out of [undefined, '', 'No devices were found\n', 'NVIDIA-SMI has failed, make sure the driver is running.\n', Object.assign(new Error('中途被结束'), { killed: true, partial: 'NVIDIA RTX 4090, 245' })]) {
    const p = await detect(fakeOs('linux', 'x64', 32, 8), { 'nvidia-smi': out });
    assert.deepEqual([p.accelerator, p.gpuName, p.vramGb, p.ramGb, p.cpuCores], ['cpu', null, null, 32, 8]);
    assert.equal(formatForPrompt(p), '执行机：本机 Linux (内存 32 GB · CPU 8 核 · 可用磁盘 120 GB · 没有检测到 NVIDIA CUDA 显卡)');
  }
});

test('探测命令一直没回音：到 1500 毫秒就放弃并结束它，其余已知项照给', { timeout: 10_000 }, async t => {
  assert.equal(PROBE_TIMEOUT_MS, 1500);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const killed = [];
  const hang = file => ({ kill: signal => { killed.push([file, signal]); } });
  for (const [platform, arch, accelerator] of [['darwin', 'arm64', 'mps'], ['linux', 'x64', 'cpu']]) {
    let settled = false;
    const pending = detect(fakeOs(platform, arch, 36, 12), {}, { execFile: hang }).then(p => { settled = true; return p; });
    t.mock.timers.tick(PROBE_TIMEOUT_MS - 1);
    await new Promise(setImmediate);
    assert.equal(settled, false);
    t.mock.timers.tick(1);
    const p = await pending;
    assert.deepEqual([p.accelerator, p.gpuName, p.ramGb, p.diskFreeGb], [accelerator, null, 36, 120]);
  }
  assert.deepEqual(killed, [['sysctl', 'SIGKILL'], ['nvidia-smi', 'SIGKILL']]);
});

test('每一项读取都报错也不抛，读不到的是 null，不是 0', async () => {
  for (const [platform, arch] of [['darwin', 'arm64'], ['linux', 'x64'], ['win32', 'x64']]) {
    const os = { platform: () => platform, arch: () => arch, totalmem: boom, cpus: boom, homedir: boom };
    const p = await detectLocalProfile({ os, fs: {}, execFile: boom, now: boom });
    assert.deepEqual([p.os, p.ramGb, p.cpuCores, p.diskFreeGb, p.gpuName, p.capturedAt], [platform, null, null, null, null, null]);
    assert.ok(formatForPrompt(p));
  }
  // 没有对应写法的平台，连平台都读不到：返回 null，后面两个函数接得住。
  for (const platform of [() => 'freebsd', () => 'constructor', boom]) {
    const p = await detect({ ...fakeOs('linux', 'x64', 8, 4), platform });
    assert.equal(p, null);
    assert.equal(formatForPrompt(p), '');
    assert.equal(estimateFeasibility(p, plan).level, 'tight');
  }
});

test('归一化：旧写法转成统一写法，结果再归一化一次不变，不改传进来的对象', () => {
  const raw = Object.freeze({ ...cuda, kind: 'ssh', os: 'windows', arch: 'AMD64', python: 'Python 3.11.4', capturedAt: NOW, extra: '不带走' });
  const p = normalizeProfile(raw);
  assert.deepEqual([p.kind, p.os, p.arch, p.python], ['remote', 'win32', 'x64', '3.11.4']);
  assert.equal('extra' in p, false);
  assert.deepEqual(normalizeProfile(JSON.parse(JSON.stringify(p))), p);
  assert.equal(normalizeProfile({ ...mac, hostId: undefined }).hostId, 'local');
});

test('归一化：可为空的字段写错了归成 null，不从字符串里猜数字', () => {
  const numbers = ['vramGb', 'ramGb', 'cpuCores', 'diskFreeGb', 'costPerHourCny', 'capturedAt'];
  for (const bad of [NaN, Infinity, -1, '24', '', null, undefined, true, {}, 1e300]) {
    const p = normalizeProfile({ ...cuda, ...Object.fromEntries(numbers.map(k => [k, bad])) });
    for (const key of numbers) assert.equal(p[key], null, key + ' = ' + String(bad));
  }
  assert.deepEqual([0, 7.5].map(n => normalizeProfile({ ...cuda, cpuCores: n }).cpuCores), [null, null]);
  const zero = normalizeProfile({ ...cuda, vramGb: 0, ramGb: 0, diskFreeGb: 0, costPerHourCny: 0 });
  assert.deepEqual([zero.vramGb, zero.ramGb, zero.diskFreeGb, zero.costPerHourCny], [null, null, 0, 0]);
  for (const bad of [5, '', ' \n\u0000 ', '/usr/bin/nvidia', 'C:\\Users\\alice', 'alice@gpu-01', '~alice']) {
    const p = normalizeProfile({ ...cuda, gpuName: bad, python: bad, arch: bad });
    assert.deepEqual([p.gpuName, p.python, p.arch], [null, null, null], String(bad));
  }
  assert.equal(normalizeProfile({ ...cuda, unifiedMemory: 'yes' }).unifiedMemory, false);
});

test('归一化：决定含义的字段写错就报哪一项，不替它猜', () => {
  for (const [patch, field] of [
    [{ kind: 'cloud' }, 'kind'], [{ kind: 'toString' }, 'kind'], [{ os: 'freebsd' }, 'os'], [{ os: undefined }, 'os'],
    [{ accelerator: 'rocm' }, 'accelerator'], [{ accelerator: undefined }, 'accelerator'], [{ accelerator: 'mps' }, 'accelerator'],
    [{ os: 'darwin' }, 'accelerator'], [{ os: 'darwin', arch: 'x86_64', accelerator: 'mps' }, 'accelerator'],
    [{ hostId: '' }, 'hostId'], [{ hostId: undefined }, 'hostId'], [{ hostId: 'a\nb' }, 'hostId'], [{ schemaVersion: 2 }, 'schemaVersion'],
  ]) assert.throws(() => normalizeProfile({ ...cuda, ...patch }), { name: 'TypeError', message: 'ComputeProfile 字段无效：' + field });
  for (const raw of [null, undefined, [], 'x', 1]) assert.throws(() => normalizeProfile(raw), TypeError);
});

test('摘要：远程 GPU 一行写清，不带机器编号、主机名、用户名和路径', async () => {
  assert.equal(formatForPrompt({ ...cuda, python: 'Python 3.11.4' }),
    '执行机：远程 Linux (NVIDIA RTX 4090 · CUDA 单卡显存 24 GB · 内存 64 GB · CPU 16 核 · 可用磁盘 500 GB · Python 3.11.4 · 每小时 2 元)');
  const local = await detect(fakeOs('linux', 'x64', 64, 16), { 'nvidia-smi': 'NVIDIA RTX 4090, 24564' });
  assert.doesNotMatch(JSON.stringify(local) + formatForPrompt(local) + formatForPrompt(cuda), /alice|workstation|home|0123456789ab/);
  assert.match(formatForPrompt({ ...cuda, vramGb: null }), /CUDA 显存没读到/);
  assert.match(formatForPrompt({ ...mac, ramGb: null }), /统一内存（大小没读到）/);
});

test('摘要：最坏情况也在 300 个字符以内，只有一行，没有控制字符', async () => {
  const nasty = ['N'.repeat(5000), '𝐍'.repeat(5000), 'x' + '𝐍'.repeat(5000), 'RTX\r\n\u2028\u202e\u200b\u001b[31m' + ' 4090'.repeat(999)];
  for (const gpuName of nasty) {
    for (const base of [cuda, { ...cuda, accelerator: 'cpu' }, { ...cuda, vramGb: null, unifiedMemory: true }, { ...mac, kind: 'remote' }]) {
      const line = formatForPrompt({ ...base, gpuName, ramGb: 999999.9, cpuCores: 99999, diskFreeGb: 999999999.9, costPerHourCny: 999999.99, python: '99.999.999rc999',
        ...(base.vramGb ? { vramGb: 99999.9 } : {}) });
      assert.ok(line.length <= PROMPT_MAX && line.length > 100, String(line.length));
      assert.match(line, /^执行机：.*\)$/u);
      assert.doesNotMatch(line, /[\p{C}\u2028\u2029]/u);
      assert.ok(line.isWellFormed());
    }
    const p = await detect(fakeOs('linux', 'x64', 64, 16), { 'nvidia-smi': (gpuName + ', 24564\n').repeat(8) });
    assert.ok(formatForPrompt(p).length <= PROMPT_MAX);
  }
  assert.equal(PROMPT_MAX, 300);
  for (const bad of [null, undefined, {}, 'x']) assert.equal(formatForPrompt(bad), '');
});

test('预检 ok：显存、磁盘、预算都核对过，理由里有数', () => {
  const r = estimateFeasibility(cuda, { ...plan, requiresCuda: true });
  assert.deepEqual([r.level, r.suggestPilot, r.suggestedPilotMinutes], ['ok', false, null]);
  assert.equal(r.reasons.length, 3);
  assert.match(r.reasons.join(), /10 GB.*24 GB.*20 GB.*500 GB.*20 元.*100 元/);
  assert.equal(estimateFeasibility(mac, plan).level, 'ok');
  assert.match(estimateFeasibility(mac, plan).reasons.join(), /统一内存 36 GB.*预算没有核对/);
  assert.equal(estimateFeasibility({ ...cuda, accelerator: 'cpu' }, { estimatedVramGb: 0 }).level, 'ok');
});

test('预检 tight：显存、统一内存、磁盘、预算接近上限，建议先短程试跑', () => {
  for (const [profile, patch, why] of [
    [cuda, { estimatedVramGb: 22 }, /单卡显存 24 GB，接近上限/],
    [mac, { estimatedVramGb: 28 }, /统一内存 36 GB，接近上限/],
    [cuda, { datasetGb: 450 }, /可用磁盘 500 GB，接近上限/],
    [cuda, { maxBudgetCny: 21 }, /预算 21 元，接近上限/],
    [{ ...cuda, accelerator: 'cpu', gpuName: null, vramGb: null }, {}, /没有检测到 GPU/],
  ]) {
    const r = estimateFeasibility(profile, { ...plan, ...patch });
    assert.deepEqual([r.level, r.suggestPilot, r.suggestedPilotMinutes], ['tight', true, 30]);
    assert.match(r.reasons.join('\n'), why);
  }
});

test('预检：不知道的不当成 ok，说明缺的是哪一项', () => {
  for (const [profile, given, why] of [
    [null, plan, /没有可用的机器画像/],
    [cuda, {}, /没有给显存估计/],
    [cuda, undefined, /没有给显存估计/],
    [{ ...cuda, vramGb: null }, plan, /没读到这台机器的单卡显存/],
    [{ ...mac, ramGb: null }, plan, /没读到这台机器的统一内存/],
    [{ ...cuda, diskFreeGb: null }, plan, /没读到可用磁盘/],
    [{ ...cuda, costPerHourCny: null }, plan, /不知道这台机器每小时多少钱/],
    [cuda, { ...plan, estimatedMinutes: undefined }, /没有时长估计/],
    [cuda, { ...plan, estimatedVramGb: '10' }, /显存估计不是有效的数字/],
    [cuda, { ...plan, datasetGb: NaN }, /数据集大小不是有效的数字/],
    [cuda, { ...plan, maxBudgetCny: -5 }, /预算上限不是有效的数字/],
  ]) {
    const r = estimateFeasibility(profile, given);
    assert.equal(r.level, 'tight', String(why));
    assert.equal(r.suggestPilot, true);
    assert.match(r.reasons.join('\n'), why);
  }
});

test('预检 mismatch：只支持 CUDA 的脚本遇到 MPS 或 CPU，提示轻量方案，不建议拿它试跑', () => {
  for (const profile of [mac, { ...cuda, accelerator: 'cpu', gpuName: null, vramGb: null }]) {
    const r = estimateFeasibility(profile, { ...plan, requiresCuda: true });
    assert.deepEqual([r.level, r.suggestPilot, r.suggestedPilotMinutes], ['mismatch', false, null]);
    assert.match(r.reasons[0], /只支持 CUDA.*CPU 能跑的轻量方案/);
  }
  assert.match(estimateFeasibility(mac, { ...plan, requiresCuda: true }).reasons[0], /改用 MPS/);
});

test('预检 mismatch：超出显存、磁盘或预算；起得来的仍可先短跑验证估计', () => {
  const over = patch => estimateFeasibility(cuda, { ...plan, ...patch });
  assert.deepEqual([over({ estimatedVramGb: 40 }).level, over({ estimatedVramGb: 40 }).suggestPilot], ['mismatch', true]);
  assert.deepEqual([over({ datasetGb: 900 }).level, over({ datasetGb: 900 }).suggestPilot], ['mismatch', false]);
  assert.deepEqual([over({ maxBudgetCny: 5 }).level, over({ maxBudgetCny: 5 }).suggestPilot], ['mismatch', true]);
  // 后面合得上的项不会把前面的结论冲淡。
  assert.match(over({ estimatedVramGb: 40 }).reasons.join('\n'), /放不下[^]*放得下/);
});

test('试跑分钟数：取全程一成，5 到 30 分钟，不超过全程和预算；时长未知就不编', () => {
  const pilot = (minutes, budget) => {
    const r = estimateFeasibility(cuda, { estimatedVramGb: 23, estimatedMinutes: minutes, maxBudgetCny: budget });
    return [r.suggestPilot, r.suggestedPilotMinutes];
  };
  assert.deepEqual([6000, 120, 20, 3, 0.4].map(m => pilot(m)[1]), [30, 12, 5, 3, 1]);
  assert.deepEqual(pilot(undefined), [true, null]);
  assert.deepEqual(pilot(6000, 0.5), [true, 15]);
  assert.deepEqual(pilot(6000, 0), [false, null]);
});

test('预检只出建议：任何结果都不写成禁止，也不改传进来的对象', () => {
  const values = [undefined, 0, 22, 1e9, -1, 'x'];
  for (const profile of [null, mac, cuda, { ...cuda, accelerator: 'cpu' }, { ...cuda, vramGb: null, diskFreeGb: null, costPerHourCny: null }]) {
    for (const estimatedVramGb of values) for (const datasetGb of values) for (const maxBudgetCny of values) for (const requiresCuda of [true, false]) {
      const given = Object.freeze({ estimatedVramGb, datasetGb, maxBudgetCny, requiresCuda, estimatedMinutes: 90 });
      const r = estimateFeasibility(profile && Object.freeze({ ...profile }), given);
      assert.deepEqual(Object.keys(r), ['level', 'reasons', 'suggestPilot', 'suggestedPilotMinutes']);
      assert.ok(['ok', 'tight', 'mismatch'].includes(r.level));
      assert.ok(r.reasons.length > 0);
      assert.doesNotMatch(r.reasons.join(), /禁止|不允许|不得|不能运行|必须|拒绝|NaN|undefined|Infinity/);
      assert.equal(r.suggestedPilotMinutes === null || r.suggestPilot, true);
    }
  }
});
