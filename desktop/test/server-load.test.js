'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ServerLoadMonitor, parseProbe, remoteCommand, cpuDeltaPct, buildProjects, projectNameOf, stageFromCmd, stageFromLogLine, stageLabelFor, localProcs, probeLocal, vmStatAvailKb, SHORT_FN, PROC_SCAN_SCRIPT, BSD_PROCS, WIN_PROCS, LOCAL_ID } = require('../src/server-load');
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

const Stage = require('../src/renderer/server-load-canvas.js');

test('values chase the newest reading by time step: no overshoot, no step back, same result at any frame rate', () => {
  const run = (fps, seconds, from, to, k = 5) => { let v = from; for (let i = 0; i < fps * seconds; i++) v = Stage.damp(v, to, 1 / fps, k); return v; };
  let v = 40;
  for (let i = 0; i < 120; i++) {
    const next = Stage.damp(v, 85, 1 / 60, 5);
    assert.ok(next >= v && next <= 85, 'rises towards the target and never past it: ' + next);
    v = next;
  }
  assert.ok(Math.abs(v - 85) < 0.1, 'there within two seconds: ' + v);
  const turned = Stage.damp(v, 20, 1 / 60, 5);
  assert.ok(turned < v && v - turned < 8, 'a new target is taken up from where the value is, without a jump');
  assert.ok(Math.abs(run(60, 0.5, 0, 100) - run(144, 0.5, 0, 100)) < 0.5, 'a 60 Hz and a 144 Hz screen see the same movement');
  assert.equal(Stage.damp(50, 80, 0, 5), 50, 'no time, no movement');
  assert.equal(require('../src/renderer/server-load.js').mixHex('#000000', '#ffffff', 0.5), 'rgb(128, 128, 128)');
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

test('the flow is bound to load: nothing at 0%, thin when low, dense and fast when high', () => {
  assert.equal(Stage.emitRate(0), 0);
  assert.ok(Stage.emitRate(10) > 0 && Stage.emitRate(10) < 5, 'sparse at low load: ' + Stage.emitRate(10));
  assert.ok(Stage.emitRate(95) > Stage.emitRate(30) * 2);
  assert.ok(Stage.flowSpeed(90) > Stage.flowSpeed(20) * 1.5);
  assert.deepEqual(Stage.cubicAt([0, 0], [10, 20], [20, 20], [30, 0], 0), [0, 0]);
  assert.deepEqual(Stage.cubicAt([0, 0], [10, 20], [20, 20], [30, 0], 1), [30, 0]);
});

test('the history between two samples is real time, and a stretch without samples stays empty', () => {
  const hist = [{ at: 1000, demand: 20, capacity: 60 }, { at: 3000, demand: 40, capacity: 70 }, { at: 30000, demand: 90, capacity: 70 }];
  assert.deepEqual(Stage.historyAt(hist, 2000), { d: 30, c: 60 });
  assert.deepEqual(Stage.historyAt(hist, 3000), { d: 40, c: 70 }, 'a sample is shown as it was read');
  assert.equal(Stage.historyAt(hist, 15000), null, '27 seconds without a sample is a gap, not a line drawn across it');
  assert.equal(Stage.historyAt(hist, 500), null);
  assert.equal(Stage.historyAt(hist, 31000), null);
  assert.equal(Stage.historyAt([], 1), null);
});

// 一张假画布：只记下画了多少块，画面逻辑照跑
function fakeCanvas() {
  const ctx = new Proxy({ rects: 0 }, { get: (t, k) => (k in t ? t[k] : k === 'fillRect' ? () => { t.rects++; } : k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
  return { style: {}, width: 0, height: 0, ctx, getContext: () => ctx };
}
function stageOf(card, calm = false) {
  let n = 0;
  const canvas = fakeCanvas(), scene = Stage.create(canvas, { random: () => ((n = (n * 16807 + 11) % 2147483647) / 2147483647), makeCanvas: () => fakeCanvas() });
  scene.resize(380, 2);
  const nums = { demand: card.demand, target: 60 };
  let now = 1e6;
  scene.update(card, calm); scene.settle(nums);
  const run = s => { for (let i = 0; i < s * 60; i++) { now += 1000 / 60; scene.step(1 / 60, now, nums); scene.draw(now); } return scene.stats(); };
  return { scene, canvas, run, set: next => { nums.demand = next.demand; scene.update(next, calm); } };
}
const slotsAt = (...utils) => utils.map((util, i) => ({ id: 'g' + i, util, active: util >= 10 }));

test('one canvas: particles only on busy slots, faster and denser with load, and they light the slot they reach', () => {
  const low = stageOf({ ok: true, slots: slotsAt(20, 0), history: [], demand: 10 }), high = stageOf({ ok: true, slots: slotsAt(95, 0), history: [], demand: 48 });
  const a = low.run(4), b = high.run(4);
  assert.equal(low.canvas.width, 760, 'drawn at the pixel density of the screen');
  assert.ok(a.emitted > 0 && b.emitted > a.emitted * 2, `${b.emitted} > ${a.emitted}`);
  assert.ok(b.travelled > a.travelled * 2);
  assert.ok(b.arrived > 0 && b.slots[0].pulse > 0 && b.slots[1].pulse === 0, 'only the slot that is fed lights up');
  assert.ok(b.slots[0].lit > 50 && b.slots[1].lit === 0, 'the pod is lit as high as the reading');
  const idle = stageOf({ ok: true, slots: slotsAt(0, 0), history: [], demand: 0 }).run(3);
  assert.equal(idle.emitted, 0, 'no load, no flow');
  high.set({ ok: true, slots: slotsAt(0, 0), history: [], demand: 0 });
  high.run(4);
  const after = high.run(1);
  assert.equal(after.alive, 0, 'the flow is cut off once the load is gone');
});

test('pods gather when a slot appears or the machine is back, scatter when it goes or the line drops; readings freeze meanwhile', () => {
  const s = stageOf({ ok: true, slots: slotsAt(40, 50), history: [], demand: 45 });
  let st = s.run(0.2);
  assert.equal(st.gathered, 2); assert.ok(st.debris > 60, 'blue pixels on their way: ' + st.debris);
  st = s.run(2);
  assert.ok(st.debris === 0 && st.slots.every(x => x.formed));
  s.set({ ok: false, slots: slotsAt(40, 50), history: [], demand: 0 });
  const columns = st.columns, off = s.run(0.2);
  assert.equal(off.scattered, 2); assert.ok(off.debris > 0);
  const emitted = off.emitted, still = s.run(3);
  assert.equal(still.emitted, emitted, 'nothing flows to a machine that cannot be reached');
  assert.ok(still.columns <= columns + 1, 'and the chart takes no column for time that was not read');
  s.set({ ok: true, slots: slotsAt(40, 50), history: [], demand: 45 });
  assert.equal(s.run(0.1).gathered, 4);
  s.set({ ok: true, slots: slotsAt(40), history: [], demand: 40 });
  assert.equal(s.run(0.1).scattered, 3);
  assert.equal(s.run(2).slots.length, 1);
});

test('with motion turned off the canvas is one still picture of the real readings', () => {
  const s = stageOf({ ok: true, slots: slotsAt(75, 25), history: [], demand: 50 }, true);
  s.scene.draw(1e6);
  const st = s.scene.stats();
  assert.deepEqual([st.still, st.alive, st.debris, st.frames], [true, 0, 0, 1]);
  assert.deepEqual(st.slots.map(x => [x.u, x.lit, x.formed]), [[75, 45, true], [25, 15, true]]);
  assert.ok(s.canvas.ctx.rects > 200);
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

// Linux 走 /proc 那一支；macOS 走 ps + lsof 那一支。后一支在装了 lsof 的 Linux 上也跑得通，两边都验一次。
const hasLsof = process.platform !== 'win32' && ['/usr/bin/lsof', '/usr/sbin/lsof'].some(f => fs.existsSync(f));
for (const [name, script, skip] of [
  ['this system', PROC_SCAN_SCRIPT, process.platform === 'win32' && 'no POSIX shell on Windows'],
  ['the macOS way', 'echo "PROC_MARK 1"\n' + SHORT_FN + '\n' + BSD_PROCS, !hasLsof && 'no lsof here'],
]) test(`real process scan (${name}) reads the stage from a real child's log file and never reads a pipe`, { skip }, async () => {
  const { spawn, execFile } = require('node:child_process');
  const { once } = require('node:events');
  const { promisify } = require('node:util');
  const execFileP = promisify(execFile);
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sl-real-stage-')));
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
    // ps 的 CPU 占用要跑一会儿才升上来（macOS 更慢），等到它认出来为止
    let p, r, tita;
    for (const until = Date.now() + 15000; !tita?.stage && Date.now() < until;) {
      await new Promise(r => setTimeout(r, 600));
      const { stdout } = await execFileP('sh', ['-c', script], { timeout: 8000, maxBuffer: 64 * 1024 });
      p = parseProbe(stdout);
      assert.equal(p.procProbed, true);
      assert.ok(Buffer.byteLength(stdout, 'utf8') < 7500, 'probe output stays under machines.exec 8000-char tail budget: ' + Buffer.byteLength(stdout));
      assert.ok(!p.procLogs.some(l => l.pid === b.pid), 'pipe-backed fd/1 (or non-log pipe) must not be tailed for process B');
      r = buildProjects(p.rawProcs, [], p.procProbed, p.procLogs);
      tita = r.projects.find(x => x.name === 'tita训练');
    }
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

test('a line cut to length never ends in half a character', { skip: process.platform === 'win32' && 'no POSIX shell on Windows' }, () => {
  const { execFileSync } = require('node:child_process');
  const cut = (text, n) => execFileSync('sh', ['-c', SHORT_FN + '\nprintf "%s\\n" "$1" | short ' + n, 'sh', text]);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(cut('当前阶段：训练刹车速度', 20)).trim(), '当前阶段：训');
  assert.equal(cut('short', 20).toString().trim(), 'short');
  assert.equal(cut('训练', 6).toString().trim(), '训练', 'a line that fits is left alone');
});

test('Windows: processes come from PowerShell with CPU share and command line, and name the project', () => {
  assert.doesNotMatch(WIN_PROCS, /Stop-Process|Remove-Item|Set-|taskkill/i);
  const p = parseProbe(['PROC_MARK 1', 'PPROC 4120 187.5 |"C:/Python312/python.exe" D:/work/tita_train/train.py --stage brake_speed', 'PPROC 900 2.0 |C:/Windows/explorer.exe'].join('\r\n'));
  const r = buildProjects(p.rawProcs, [], p.procProbed, p.procLogs);
  assert.deepEqual(r.projects.map(x => [x.name, x.stage, x.metric]), [['tita训练', '训练刹车速度', { kind: 'cpu', value: 188 }]]);
});

test('Windows: the real PowerShell scan finds a real busy child', { skip: process.platform !== 'win32' && 'needs Windows' }, async () => {
  const { spawn } = require('node:child_process');
  const { Machines } = require('../src/machine');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sl-win-')));
  const dir = path.join(tmp, 'tita_train');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'train.js'), 'for (;;) Math.sqrt(Math.random());');
  const child = spawn(process.execPath, [path.join(dir, 'train.js'), '--stage', 'brake_speed'], { stdio: 'ignore' });
  const machines = Object.create(Machines.prototype);
  Object.assign(machines, { spawnFn: spawn, children: new Set(), platform: 'win32', leaving: false });
  try {
    const r = await machines.exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_PROCS], { signal: AbortSignal.timeout(60000) });
    assert.equal(r.code, 0, r.tail);
    const p = parseProbe(r.tail), hit = buildProjects(p.rawProcs, [], p.procProbed, p.procLogs).projects.find(x => x.name === 'tita训练');
    assert.ok(hit, r.tail);
    assert.equal(hit.stage, '训练刹车速度');
    assert.ok(hit.metric.kind === 'cpu' && hit.metric.value > 20, JSON.stringify(hit.metric));
  } finally {
    const gone = new Promise(done => child.once('exit', done));
    child.kill('SIGKILL'); await gone;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('the heavier scans on macOS and Windows run now and then and never hold up the readings', async () => {
  for (const [platform, file] of [['linux', 'sh'], ['darwin', 'sh'], ['win32', 'powershell']]) {
    const calls = [];
    let finish;
    const scan = localProcs({ exec: f => { calls.push(f); return new Promise(done => { finish = () => done({ code: 0, tail: 'PROC_MARK 1' }); }); } }, platform);
    const first = scan();
    if (platform !== 'linux') assert.equal(await first, '', platform + ': a slow first scan does not keep the page waiting');
    finish(); await new Promise(r => setTimeout(r, 5));
    if (platform === 'linux') assert.equal(await first, 'PROC_MARK 1');
    else assert.equal(await scan(), 'PROC_MARK 1', platform + ': the last result is shown again');
    assert.deepEqual(calls, [file]);
  }
  const broken = localProcs({ exec: () => Promise.reject(new Error('no such program')) }, 'win32');
  assert.equal(await broken(), '');
});

test('macOS memory in use is counted as Activity Monitor does, not as "everything but the free pages"', () => {
  const text = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:                               4000.', 'Pages active:                           300000.',
    'Pages inactive:                         290000.', 'Pages wired down:                       100000.', 'Pages purgeable:                         10000.', '"Translation faults":                 123456.',
    'Anonymous pages:                        310000.', 'Pages stored in compressor:             200000.', 'Pages occupied by compressor:            50000.'].join('\n');
  const total = 16 * 1048576;
  assert.equal(vmStatAvailKb(text, total), total - (310000 - 10000 + 100000 + 50000) * 16);
  assert.equal(vmStatAvailKb('something else', total), null);
});

test('this computer gives real readings on every system', async () => {
  const { spawn } = require('node:child_process');
  const { Machines } = require('../src/machine');
  const machines = Object.create(Machines.prototype);
  Object.assign(machines, { spawnFn: spawn, children: new Set(), platform: process.platform, leaving: false });
  const scan = localProcs(machines);
  let p;
  for (const until = Date.now() + 60000; !p?.procProbed && Date.now() < until;) p = await probeLocal(machines, scan);
  assert.ok(p.cores >= 1 && p.cpu >= 0 && p.cpu <= 100 && p.memTotalGiB > 0.5);
  assert.ok(p.memPct > 0 && p.memPct < 100, 'memory in use: ' + p.memPct);
  assert.equal(p.procProbed, true, 'running programs can be read here');
});
