'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ServerLoadMonitor, parseProbe, remoteCommand, cpuDeltaPct, buildProjects, projectNameOf, stageFromCmd, stageFromLogLine, stageLabelFor, PROC_SCAN_SCRIPT, LOCAL_ID } = require('../src/server-load');
const { MachineStore } = require('../src/machine');

const sampleProbe = (cpuA, cpuB, extra = '') => [
  'CORES 8', 'LOAD 2.35 1.80 1.20', 'MEM 32768000 16384000', `CPU_A ${cpuA}`, `CPU_B ${cpuB}`,
  'GPU 0, NVIDIA GeForce RTX 4090, 54, 12000, 24564', 'GPU 1, NVIDIA A100, 82, 30000, 40960', extra,
].filter(Boolean).join('\n');

// 两次 cpu 行：user nice system idle iowait irq softirq steal；user+20 nice+0 sys+20 idle+10 => total+50, busy+40 => 80%
const CPU_A = '100 0 100 700 50 10 10 5';
const CPU_B = '120 0 120 710 50 10 10 5';   // deltas: user20 sys20 idle10 -> total50 idle10 => cpu 80%

test('parses /proc/stat delta, loadavg, meminfo and nvidia-smi rows (commas in names included)', () => {
  const p = parseProbe(sampleProbe(CPU_A, CPU_B));
  assert.equal(p.cpu, 80);
  assert.equal(p.cores, 8);
  assert.equal(p.load1, 2.35);
  assert.equal(p.memPct, 50);
  assert.ok(Math.abs(p.memTotalGiB - 31.25) < 1e-6);
  assert.equal(p.gpus.length, 2);
  assert.deepEqual([p.gpus[0].name, p.gpus[0].util, p.gpus[0].memPct], ['NVIDIA GeForce RTX 4090', 54, Math.round(12000 / 24564 * 100)]);
  assert.equal(p.gpus[1].index, 1);

  const comma = parseProbe('CORES 4\nCPU 37\nGPU 0, Some GPU, Special Edition, 42, 1000, 2000\n');
  assert.equal(comma.cpu, 37, 'direct CPU line (Windows fallback) also read');
  assert.equal(comma.gpus[0].name, 'Some GPU, Special Edition');
  assert.equal(comma.gpus[0].util, 42);
  assert.equal(cpuDeltaPct([100, 0, 0, 100], [100, 0, 0, 100]), null, 'zero elapsed jiffies is unknown, not NaN');
  assert.equal(parseProbe('CORES 4\nCPU_A 1 2 3 4\n').cpu, null, 'missing second sample keeps cpu unknown');
});

test('remote probe command is read-only and properly quoted for sh and PowerShell', () => {
  const unix = remoteCommand({ os: 'unix' });
  assert.match(unix, /^sh -c '/);
  assert.ok(unix.includes('CPU_A') && unix.includes('nvidia-smi') && unix.includes('/proc/meminfo'));
  assert.doesNotMatch(unix, /\b(rm|kill|pkill|shutdown|reboot|sudo)\b/);
  const win = remoteCommand({ os: 'windows' });
  assert.match(win, /powershell -NoProfile -Command/);
  assert.ok(win.includes('Win32_Processor'));
});

function fakeStore(list = []) {
  return { list: () => list.map(m => ({ ...m, slots: m.slots || [] })) };
}

function gpuMachine(id, name, gpus) {
  return { id, name, kind: 'ssh', host: 'me@' + name, os: 'unix', slots: gpus.map((g, i) => ({ id: String(i), gpu: i, busy: null })), gpus };
}

test('local machine is always observed once; GPU slots show real per-card utilization; target is validated', async () => {
  const store = fakeStore([gpuMachine('m1', 'gpu-box', [{ name: '4090' }, { name: '4090' }])]);
  const monitor = new ServerLoadMonitor({
    store, machines: null, tools: { view: () => ({ jobs: [{ machine: 'm1', name: '训练任务', state: 'running', project: 'p' }] }) },
    localProbe: async () => parseProbe('CORES 8\nLOAD 1.2 1.0 0.8\nMEM 8000 4000\nCPU 42\n'),
    sshProbe: async m => parseProbe(sampleProbe(CPU_A, CPU_B)),
  });
  const v = await monitor.view({ target: 70 });
  assert.equal(v.target, 70);
  assert.deepEqual(v.machines.map(m => [m.id, m.kind]), [[LOCAL_ID, 'local'], ['m1', 'ssh']]);
  const local = v.machines[0], remote = v.machines[1];
  assert.equal(local.cpu, 42);
  assert.equal(local.slots.length, 4, 'CPU-only card uses CPU training slots');
  assert.ok(local.slots.every(s => s.util === 42), 'CPU slots all say the honest whole-machine CPU figure');
  assert.equal(remote.slots.length, 2);
  assert.deepEqual(remote.slots.map(s => s.util), [54, 82]);
  assert.equal(remote.activeCount, 2, 'both GPUs above 10% count as working');
  assert.equal(remote.demand, 68, 'demand on GPU server follows average GPU utilization');
  assert.equal(remote.hasGpu, true);
  assert.equal(remote.avgGpu, 68, 'card payload exposes explicit GPU average utilization for the primary GPU metric');
  assert.equal(local.hasGpu, false);
  assert.equal(remote.target, 70);
  assert.ok(remote.projects.some(p => p.tag === 'agent' && p.name === 'p'), 'Super Agent active jobs still appear in the running-projects list');

  assert.equal((await monitor.view({ target: 'bad' })).target, 60);
  assert.equal((await monitor.view({ target: 500 })).target, 60);
  assert.equal((await monitor.view({ target: 30 })).target, 30);

  // A store entry of kind local never draws a second local card
  const store2 = fakeStore([{ id: 'loc1', name: '这台电脑', kind: 'local' }]);
  const m2 = new ServerLoadMonitor({ store: store2, machines: null, tools: null, localProbe: async () => parseProbe('CPU 20') });
  const v2 = await m2.view();
  assert.equal(v2.machines.filter(c => c.kind === 'local').length, 1);
  assert.equal(v2.machines.length, 1);
});

test('events come only from real observed transitions; failure shows last known values marked stale', async () => {
  let now = 100000;
  let cpuVal = 30, fail = false;
  const monitor = new ServerLoadMonitor({
    store: fakeStore([]), machines: null, tools: null, now: () => now,
    localProbe: async () => {
      if (fail) throw new Error('Connection timed out with token secret');
      return parseProbe(`CORES 8\nLOAD 0.5 0.4 0.3\nMEM 1000 800\nCPU ${cpuVal}\n`);
    },
  });
  const texts = v => v.machines[0].events.map(e => e.text);
  const v1 = await monitor.view({ target: 60 });
  assert.deepEqual(texts(v1), ['开始实时观测']);

  now += 3000; cpuVal = 85;
  const v2 = await monitor.view({ target: 60 });
  assert.ok(texts(v2).includes('负载升过目标 60%'));
  assert.ok(texts(v2).includes('算力接近满载') === false, '85% is over target but below the 92% saturation line');
  assert.equal(v2.machines[0].health.at(-1), 'hot');

  now += 3000; cpuVal = 40;
  const v3 = await monitor.view({ target: 60 });
  assert.ok(texts(v3).includes('负载回落到目标内'));

  now += 3000; fail = true;
  const v4 = await monitor.view({ target: 60 });
  assert.equal(v4.machines[0].ok, false);
  assert.equal(v4.machines[0].cpuFresh, false);
  assert.equal(v4.machines[0].cpu, 40, 'offline card keeps last reading rather than inventing 0');
  assert.ok(v4.machines[0].error.length <= 90);
  assert.ok(texts(v4).includes('连接中断，读不到负载'));
  assert.ok(v4.machines[0].history.every(h => h.capacity === 0), 'capacity curve drops to zero while unreachable');

  now += 3000; fail = false; cpuVal = 35;
  const v5 = await monitor.view({ target: 60 });
  assert.equal(v5.machines[0].ok, true);
  assert.ok(texts(v5).includes('恢复连接'));
});

test('overlapping polls share one in-flight SSH probe per machine (never stack SSH sessions)', async () => {
  let calls = 0, release;
  const gate = new Promise(r => { release = r; });
  const monitor = new ServerLoadMonitor({
    store: fakeStore([gpuMachine('m1', 'slow', [])]), machines: null, tools: null,
    localProbe: async () => parseProbe('CPU 10'),
    sshProbe: async () => { calls++; await gate; return parseProbe('CPU 25'); },
  });
  const p1 = monitor.view(), p2 = monitor.view();
  // let microtasks start probes before resolving the gate
  await new Promise(r => setTimeout(r, 10));
  assert.equal(calls, 1, 'second overlapping view reuses the same in-flight SSH probe');
  release();
  const [v1, v2] = await Promise.all([p1, p2]);
  assert.equal(v1.machines[1].cpu, 25);
  assert.equal(v2.machines[1].cpu, 25);
});

test('server-actions registers servers:load and forwards the chosen target to the monitor', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-load-ipc-'));
  const calls = {};
  const seen = [];
  require('../src/server-actions').register({
    handle: (name, fn) => { calls[name] = fn; },
    store: new MachineStore(path.join(dir, 'machines.json')),
    tools: { usable: () => [], view: () => ({ jobs: [], grants: [] }), forget() {}, data: { jobs: [] } },
    machines: {}, setup: {}, listHosts: () => [], removeMachine: async () => {}, confirm: async () => true,
    loadMonitor: { view: async input => { seen.push(input); return { target: input.target ?? 60, machines: [] }; } },
  });
  const got = await calls['servers:load']({ target: 75 });
  assert.equal(got.target, 75);
  assert.deepEqual(seen[0], { target: 75, ids: undefined });
  await calls['servers:load']({ target: 60, ids: [LOCAL_ID] });
  assert.deepEqual(seen[1], { target: 60, ids: [LOCAL_ID] }, 'per-machine id list is forwarded');
  await calls['servers:load'](null);
  assert.deepEqual(seen[2], { target: undefined, ids: undefined }, 'non-object payload is ignored safely');
});

test('ids subset probes only requested machines and does not advance others health or history', async () => {
  let localCalls = 0, sshCalls = 0;
  const monitor = new ServerLoadMonitor({
    store: fakeStore([gpuMachine('m1', 'gpu-box', [{ name: '4090' }])]), machines: null, tools: null,
    localProbe: async () => { localCalls++; return parseProbe('CPU 33\nCORES 8'); },
    sshProbe: async () => { sshCalls++; return parseProbe(sampleProbe(CPU_A, CPU_B)); },
  });
  const v1 = await monitor.view({ ids: [LOCAL_ID] });
  assert.deepEqual(v1.machines.map(m => m.id), [LOCAL_ID]);
  assert.equal(localCalls, 1);
  assert.equal(sshCalls, 0, 'polling only local never runs SSH probes');

  await monitor.view({ ids: [LOCAL_ID] });
  const remoteOnly = await monitor.view({ ids: ['m1'] });
  assert.deepEqual(remoteOnly.machines.map(m => m.id), ['m1']);
  assert.equal(localCalls, 2);
  assert.equal(sshCalls, 1);
  const full = await monitor.view();
  assert.equal(full.machines[1].health.length, 2, 'remote health only recorded on the two times it was actually probed');
});

test('renderer motion helpers interpolate smoothly, handle length changes and colors', () => {
  const R = require('../src/renderer/server-load.js');
  assert.equal(R.easeOutCubic(0), 0);
  assert.equal(R.easeOutCubic(1), 1);
  assert.ok(R.easeOutCubic(0.5) > 0.5, 'ease-out covers more ground early');
  assert.ok(R.easeOutCubic(-1) === 0 && R.easeOutCubic(2) === 1, 'progress clamped to 0..1');

  const mid = R.lerpSeries([0, 10], [20, 30], 0.5);
  assert.ok(Math.abs(mid[0] - 10) < 1e-9 && Math.abs(mid[1] - 20) < 1e-9, 'two points meet in the middle');
  const grown = R.lerpSeries([10, 20], [10, 15, 20], 0.5);
  assert.equal(grown.length, 3, 'resamples old series to the new point count without collapsing');
  assert.ok(Math.abs(grown[0] - 10) < 1e-9 && Math.abs(grown[2] - 20) < 1e-9, 'endpoints stay anchored');
  assert.deepEqual(R.lerpSeries([], [4, 5], 0.5), [4, 5], 'first sample appears directly instead of counting from 0');
  assert.equal(R.mixHex('#000000', '#ffffff', 0.5), 'rgb(128, 128, 128)');
});

test('probe reads GPU compute-apps and top CPU processes and folds them into real projects', () => {
  const text = [
    'CORES 16', 'CPU_A ' + CPU_A, 'CPU_B ' + CPU_B, 'PROC_MARK 1',
    'GPROC 201 18432 /root/llm-finetune|python train.py --model a800',
    'GPROC 202 10240 /root/llm-finetune|python train.py --model a800',
    'PPROC 201 186.4 /root/llm-finetune|python train.py --model a800',
    'PPROC 305 64.2 /opt/sd-worker|python /opt/sd-worker/inference_worker.py --port 9000',
    'PPROC 410 1.2 /root|node some-low-cpu-tool.js',
    'PPROC 411 50.0 /|sh -c echo PPROC inside probe',
  ].join('\n');
  const p = parseProbe(text);
  assert.equal(p.procProbed, true);
  assert.equal(p.rawProcs.length, 6);

  const jobs = [{ name: ' nightly-sft ', project: 'llm-finetune', folder: '/root/llm-finetune', state: 'running' }];
  const r = buildProjects(p.rawProcs, jobs, p.procProbed);
  assert.equal(r.projectTotal, 2, 'low-CPU noise and the probe shell itself are excluded');
  const sft = r.projects[0];
  assert.equal(sft.name, 'llm-finetune');
  assert.equal(sft.count, 2, 'same pid from GPU and CPU lists is merged once');
  assert.equal(sft.gpuCount, 2);
  assert.deepEqual(sft.metric, { kind: 'vram', value: Math.round((28672 / 1024) * 10) / 10 });
  assert.equal(sft.tag, 'agent', 'matched Super Agent job tags the project as ours');
  assert.ok(sft.tip.includes('nightly-sft') || sft.tip.includes('train.py'));

  const worker = r.projects.find(x => x.name === 'sd-worker' || x.name === 'inference_worker');
  assert.ok(worker, 'cwd basename used when script stem is specific or parent dir names the project: ' + r.projects.map(x => x.name).join(','));
  assert.equal(worker.tag, 'cpu');
  assert.ok(worker.metric.kind === 'cpu' || worker.metric.kind === 'vram');

  assert.equal(projectNameOf({ cwd: '/tmp', cmd: 'python /opt/jobs/finetune_lora.py --lr 1e-4' }), 'finetune_lora');
  assert.equal(projectNameOf({ cwd: '/srv/myproj', cmd: 'python train.py' }), 'myproj');
});

test('projects stay honest offline: stale projects marked not fresh, never-read offline has empty list', async () => {
  const store = fakeStore([gpuMachine('m1', 'gpu-box', [{ name: '4090' }])]);
  let fail = false;
  const monitor = new ServerLoadMonitor({
    store, machines: null, tools: null,
    localProbe: async () => parseProbe('CORES 8\nCPU 20'),
    sshProbe: async () => {
      if (fail) throw new Error('Connection timed out');
      return parseProbe('CORES 16\nCPU 55\nPROC_MARK 1\nGPROC 77 8192 /srv/infer-bot|python serve.py\n');
    },
  });
  const v1 = await monitor.view();
  assert.equal(v1.machines[1].procProbed, true);
  assert.equal(v1.machines[1].projectsFresh, true);
  assert.equal(v1.machines[1].projects[0].name, 'infer-bot');
  fail = true;
  const v2 = await monitor.view({ ids: ['m1'] });
  assert.equal(v2.machines[0].projectsFresh, false);
  assert.equal(v2.machines[0].projects[0].name, 'infer-bot', 'last known projects kept but marked stale');
  const vLocalOff = await monitor.view({ ids: [LOCAL_ID] });
  assert.equal(vLocalOff.machines[0].projects.length, 0, 'online local stub without process scan does not invent projects');
});

test('critically-damped spring glides continuously without overshoot or backwards jump on retarget', () => {
  const R = require('../src/renderer/server-load.js');
  const st = { x: 40, v: 0 };
  let prev = 40;
  for (let i = 0; i < 120; i++) {   // 1 second of 120Hz integration toward 85
    R.springTick(st, 85, 1 / 120, 9);
    assert.ok(st.x >= prev - 1e-9, 'rising spring never steps backwards');
    assert.ok(st.x <= 85 + 1e-6, 'critically-damped spring never overshoots target');
    prev = st.x;
  }
  assert.ok(Math.abs(st.x - 85) < 0.5, 'converges close to target within a second: ' + st.x);
  // Retarget mid-flight to 20: velocity stays smooth, value turns toward new target without jumping
  const mid = st.x;
  for (let i = 0; i < 180; i++) R.springTick(st, 20, 1 / 120, 9);
  assert.ok(st.x < mid && Math.abs(st.x - 20) < 0.3, 'retargets smoothly to lower target: ' + st.x);

  assert.ok(R.flowSpeed(90) > R.flowSpeed(20), 'flow speed rises with load');
  assert.ok(R.flowSpeed(100) > R.flowSpeed(80) && R.flowSpeed(0) > 0);
});

test('cubic point lies on endpoints, smooth line stays in bounds, and rolling time window scrolls by timestamp', () => {
  const R = require('../src/renderer/server-load.js');
  assert.deepEqual(R.cubicAt([0, 0], [10, 20], [20, 20], [30, 0], 0), [0, 0]);
  assert.deepEqual(R.cubicAt([0, 0], [10, 20], [20, 20], [30, 0], 1), [30, 0]);
  const mid = R.cubicAt([0, 0], [10, 20], [20, 20], [30, 0], 0.5);
  assert.ok(Math.abs(mid[0] - 15) < 1e-9 && Math.abs(mid[1] - 15) < 1e-9);

  // Sharp peak must not overshoot into a fake spike above 100% or below 0%
  const d = R.smoothLineD([{ x: 0, y: 58 }, { x: 100, y: 8 }, { x: 200, y: 58 }], 8, 58);
  const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  for (const y of nums.filter((_, i) => i % 2 === 1)) assert.ok(y >= 7.9 && y <= 58.1, 'curve y stays inside [8,58]: ' + y);

  const now = 100000, win = 60000, w = 380;
  const hist = [
    { at: now - 90000, demand: 10 }, { at: now - 65000, demand: 20 },
    { at: now - 30000, demand: 50 }, { at: now - 10000, demand: 80 }, { at: now, demand: 90 },
  ];
  const pts1 = R.windowDemandSeries(hist, now, win, w, 90);
  const pts2 = R.windowDemandSeries(hist, now + 500, win, w, 90);
  assert.equal(pts1[0].x, 0);
  assert.equal(pts1[pts1.length - 1].x, w);
  const pAt40k1 = pts1.find(p => Math.abs(p.x - ((now - 30000 - (now - win)) / win) * w) < 1e-6);
  const pAt40k2 = pts2.find(p => Math.abs(p.x - ((now - 30000 - (now + 500 - win)) / win) * w) < 1e-6);
  assert.ok(pAt40k1 && pAt40k2, 'sample at now-30s is present at both times');
  assert.ok(Math.abs(pAt40k2.x - (pAt40k1.x - (500 / win) * w)) < 1e-6, 'sample slides left by exact time delta (no index-resample warp)');
  assert.equal(pAt40k1.v, 50, 'historical sample y value is never rewritten while scrolling');
});

test('stage extraction reads Chinese and English log banners and CLI flags without swallowing numbers or models', () => {
  assert.equal(stageFromLogLine('[2026-12-28 18:01:02] [INFO] 当前阶段：训练刹车速度 | epoch 18/60 | step 45210 | loss 0.03'), '训练刹车速度');
  assert.equal(stageFromLogLine('18:00:12 | INFO | === Stage 2: brake_speed_tracking === (lr=1e-4)'), 'brake_speed_tracking');
  assert.equal(stageFromLogLine('[Stage] 训练高速巡航 | epoch 22/60'), '训练高速巡航');
  assert.equal(stageFromLogLine('INFO - curriculum.py:142 - Current stage: brake_speed, lr=0.001'), 'brake_speed');
  assert.equal(stageFromLogLine('task: 0 epoch: 12'), null, 'numeric task index is not a stage name');

  assert.deepEqual(stageFromCmd('python train.py --stage brake_speed --max-iter 500').raw, 'brake_speed');
  assert.equal(stageFromCmd('python train.py --stage=brake_speed --task locomotion').raw, 'brake_speed');
  assert.equal(stageFromCmd('python train.py +task=tita_brake_speed model=Qwen').raw, 'tita_brake_speed');
  assert.equal(stageFromCmd('python train.py brake_speed --lr 1e-4').raw, 'brake_speed');
  assert.equal(stageFromCmd('python server.py --port 8080 --model Qwen2.5'), null, 'port/model values are not stages');

  assert.equal(stageLabelFor('brake_speed', true), '训练刹车速度');
  assert.equal(stageLabelFor('stand', true), '训练站立');
  assert.equal(stageLabelFor('预训练刹车', true), '预训练刹车');
  assert.equal(stageLabelFor('custom_sprint_v3', true), 'custom_sprint_v3', 'unknown proper stage ids are kept verbatim');
});

test('buildProjects merges rank0 log stage with worker --task stage into one row and separates real concurrent stages', () => {
  const procs = [
    { pid: 2101, kind: 'gpu', gpuMemMiB: 18432, cpu: 180, cwd: '/root/tita_train', cmd: 'python train.py --task tita_brake_speed' },
    { pid: 2102, kind: 'gpu', gpuMemMiB: 18200, cpu: 175, cwd: '/root/tita_train', cmd: 'python train.py --task tita_brake_speed' },
    { pid: 2301, kind: 'gpu', gpuMemMiB: 8192, cpu: 90, cwd: '/root/tita_train', cmd: 'python train.py --task tita_jump' },
    { pid: 880, kind: 'gpu', gpuMemMiB: 40960, cpu: 90, cwd: '/opt/vllm-serving', cmd: 'python -m vllm.entrypoints.openai.api_server --model Qwen2.5-72B' },
  ];
  const logs = [
    { pid: 2101, file: '/root/tita_train/train.log', line: '18:02:10 INFO 当前阶段：训练刹车速度 | epoch 18/60' },
    { pid: 2301, file: '/root/tita_train/train.log', line: '18:02:10 INFO [Stage] 训练跳跃落地' },
  ];
  const r = buildProjects(procs, [], true, logs);
  const brake = r.projects.find(x => x.stage === '训练刹车速度');
  assert.ok(brake, JSON.stringify(r.projects));
  assert.equal(brake.name, 'tita训练');
  assert.equal(brake.count, 2, 'log-stage rank0 and --task worker merge into one row');
  assert.equal(brake.gpuCount, 2);
  assert.ok(brake.tip.includes('/root/tita_train/train.log') && brake.tip.includes('训练日志最新阶段行'));
  const jump = r.projects.find(x => x.name === 'tita训练' && x.stage !== '训练刹车速度');
  assert.ok(jump && jump.stage === '训练跳跃落地' && jump.count === 1, 'concurrent different stage gets its own row');
  // worker 只有启动时的旧 --stage，而 rank0 日志已推进到新阶段：worker 归入日志组，不拆出过时阶段行
  const staleWorker = buildProjects([
    procs[0], procs[1],
  ], [], true, [{ pid: 2101, file: '/root/tita_train/train.log', line: '当前阶段：训练高速巡航' }]);
  assert.equal(staleWorker.projects.filter(x => x.name === 'tita训练').length, 1);
  assert.equal(staleWorker.projects[0].stage, '训练高速巡航');
  assert.equal(staleWorker.projects[0].count, 2);

  const vllm = r.projects.find(x => x.name === 'vllm');
  assert.equal(vllm.stageTag, '模型');
  assert.equal(vllm.stage, 'Qwen2.5-72B');
});

test('real Linux PROC_SCAN_SCRIPT extracts stage from real child stdout log file and never reads pipe-backed fd/1', async t => {
  const { spawn, spawnSync, execFile } = require('node:child_process');
  if (process.platform !== 'linux' || !fs.existsSync('/proc/self/cmdline') || !fs.existsSync('/proc/self/cwd') ||
      !fs.existsSync('/proc/self/fd/1') || spawnSync('ps', ['-eo', 'pid=,pcpu=,args=', '--sort=-pcpu'], { stdio: 'ignore' }).status !== 0)
    return t.skip('Requires Linux procfs and ps with --sort=-pcpu');
  const { once } = require('node:events');
  const { promisify } = require('node:util');
  const execFileP = promisify(execFile);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-real-stage-'));
  const projDir = path.join(tmp, 'tita_train');
  fs.mkdirSync(projDir);
  const logFile = path.join(projDir, 'train.log');
  const scriptA = path.join(projDir, 'train.js');
  const scriptB = path.join(tmp, 'busy.js');
  // busy loops keep pcpu >= 5 so both children enter ps top CPU list
  fs.writeFileSync(scriptA, [
    'let x = 0;',
    'setInterval(() => { console.log("[INFO] 当前阶段：训练刹车速度 | epoch 2/20 | step " + (x++)); }, 80);',
    'setInterval(() => { for (let i = 0; i < 3e6; i++) x += Math.sqrt(i); }, 20);',
  ].join('\n'));
  fs.writeFileSync(scriptB, 'let x = 0; setInterval(() => { for (let i = 0; i < 3e6; i++) x += Math.sqrt(i); console.log("tick"); }, 25);');
  const fd = fs.openSync(logFile, 'w');
  const children = [];
  function start(args, options) {
    const child = spawn(process.execPath, args, options);
    children.push({ child, closed: once(child, 'close') });
    return child;
  }
  try {
    start([scriptA, '--task', 'tita_brake_speed'], { cwd: projDir, stdio: ['ignore', fd, 'ignore'] });
    const b = start([scriptB], { cwd: tmp, stdio: ['ignore', 'pipe', 'ignore'] });
    b.stdout.resume();
    await new Promise(r => setTimeout(r, 900));
    const { stdout } = await execFileP('sh', ['-c', PROC_SCAN_SCRIPT], { timeout: 8000, maxBuffer: 64 * 1024 });
    const p = parseProbe(stdout);
    assert.equal(p.procProbed, true);
    assert.ok(Buffer.byteLength(stdout, 'utf8') < 7500, 'probe output stays under machines.exec 8000-char tail budget: ' + Buffer.byteLength(stdout));
    assert.ok(!p.procLogs.some(l => l.pid === b.pid), 'pipe-backed fd/1 (or non-log pipe) must not be tailed for process B');
    const r = buildProjects(p.rawProcs, [], p.procProbed, p.procLogs);
    const tita = r.projects.find(x => x.name === 'tita训练');
    assert.ok(tita, 'real child recognized as tita训练: ' + JSON.stringify(r.projects));
    assert.equal(tita.stage, '训练刹车速度');
    assert.ok(tita.tip.includes(logFile), 'tooltip references the real log file');
  } finally {
    for (const { child } of children) child.kill('SIGKILL');
    await Promise.all(children.map(({ closed }) => closed));
    fs.closeSync(fd);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
