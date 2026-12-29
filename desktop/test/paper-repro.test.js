'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const redaction = require('../src/redaction');
const repro = require('../src/paper-repro');
const { Research, judge } = require('../src/research');
const protocol = require('../src/research-protocol');
const paper = require('../src/paper');
const { Workspace } = require('../src/workspace');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const T = [{ key: 'loss', label: '验证损失', op: '<=', target: 0.5, unit: '' }];
const request = 'synthetic-research-17';
const commits = ['a', 'b', 'c', 'd'].map(c => c.repeat(40));
const authors = ['张三'], institutions = ['测试大学'];
function temp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function unzip(buf, dir) {
  const entries = new Map();
  let pos = 0;
  while (buf.readUInt32LE(pos) === 0x04034b50) {
    const length = buf.readUInt32LE(pos + 18), size = buf.readUInt16LE(pos + 26);
    const name = buf.subarray(pos + 30, pos + 30 + size).toString();
    const start = pos + 30 + size + buf.readUInt16LE(pos + 28);
    const bytes = buf.subarray(start, start + length);
    const content = buf.readUInt16LE(pos + 8) === 8 ? inflateRawSync(bytes) : bytes;
    assert.ok(!path.isAbsolute(name) && !name.split('/').includes('..'));
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    entries.set(name, content);
    pos = start + length;
  }
  return entries;
}
function isolated(cwd) {
  return { cwd, encoding: 'utf8', env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), NODE_PATH: '' } };
}
function verify(dir) {
  const result = JSON.parse(execFileSync(process.execPath, ['verify_repro.mjs', '--json'], isolated(dir)));
  assert.deepEqual(Object.keys(result.checks), ['integrity', 'privacy', 'statistics', 'metrics']);
  assert.equal(result.ok, true);
  assert.ok(Object.values(result.checks).every(check => check.ok));
}
function failure(dir, stage, expected) {
  const result = spawnSync(process.execPath, ['verify_repro.mjs', '--json'], isolated(dir));
  assert.equal(result.status, 1, result.stdout + result.stderr);
  const checks = JSON.parse(result.stdout).checks;
  assert.equal(checks[stage].ok, false);
  assert.match(checks[stage].error, expected);
}
function reseal(dir, name) {
  const target = path.join(dir, 'repro-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(target));
  const entry = manifest.files.find(f => f.path === name);
  const bytes = fs.readFileSync(path.join(dir, name));
  Object.assign(entry, { sha256: hash(bytes), bytes: bytes.length });
  fs.writeFileSync(target, JSON.stringify(manifest));
}
function syntheticState(folder) {
  const round = (n, val, avg, extras) => ({ n, title: '实验 ' + n, step: 'decided', change: { commit: commits[n], summary: '合成改动' },
    trace: { commit: commits[n], seed: 17, commands: { train: 'python train.py', eval: 'python eval.py' }, attempts: [request + '-' + n] },
    run: { ok: true, elapsedMs: 60000 }, critique: { verdict: 'ok' },
    data: { metrics: { loss: val, accuracy: n / 2 }, curves: {} }, verdict: judge(T, { loss: avg }), passed: avg <= T[0].target,
    expertTrials: extras.map(([seed, loss, old]) => ({ seed, commit: old ? commits[3] : commits[n], replicated: true, metrics: { loss } })) });
  const rounds = [round(0, 0.75, 0.75, [[1, 0.7], [2, 0.8], [null, 1.5], [1, 0.7]]),
    round(1, 0.40, 0.4, [[1, 0.35], [1, 0.45], [2, 0.4], [3, 2.3, true]])];
  return { request, folder, goal: '合成对照', status: 'done', roadmap: { goal: '合成对照', thresholds: T,
    train: 'python train.py', eval: 'python eval.py' }, rounds, handoff: { best: { n: 1, metrics: rounds[1].data.metrics } } };
}
function document(state, anonymous = false) {
  const floors = { room: () => [{ template: 'research', floor: 'test-floor', name: '合成方向' }], floor: () => ({ requests: [state.request] }) };
  const evidence = paper.evidence(floors, state.folder, 'writing', { get: () => state });
  return { request: 'synthetic-paper-18', goal: '合成研究', folder: state.folder, paper: {
    format: 'markdown', sections: [{ title: '实验', body: '{{F1}}', author: 'a', reviewer: 'b', review: '核对过', sourceChecks: [] }],
    bundle: { revision: 'r7', anonymousVersion: 2 },
    anonymous, authorNames: authors, institutions, evidence } };
}
async function bundle(t, { anonymous = false, legacy = false } = {}) {
  const root = temp(t), state = syntheticState(path.join(root, 'synthetic-folder'));
  const s = document(state, anonymous);
  const snapshot = legacy ? null : await repro.captureResearchRepro({ state });
  if (snapshot) {
    Object.assign(snapshot.winner, { projectHead: commits[2], baseCommit: commits[0] });
    Object.assign(snapshot.codePatch, { status: 'ok', patchText: 'From: 张三 <editor@example.com>\nAuthor: 测试大学\n'
      + 'diff --git a/train.py b/train.py\nindex abc1234..def5678 100644\n--- a/train.py\n+++ b/train.py\n@@ -1 +1 @@\n-x=1\n+x=2 # '
      + [authors[0], institutions[0], state.request, commits[2], state.folder, path.basename(state.folder)].join(' ') + '\n' });
  }
  await require('./paper-export-fixture').approve(s);
  const zip = await repro.exportReproZip(root, s, [{ request, state, snapshot }]);
  const dir = fs.mkdtempSync(path.join(root, 'extract-'));
  const files = unzip(fs.readFileSync(zip.file), dir);
  return { root, dir, files, zip, snapshot, state, s, manifest: JSON.parse(files.get('repro-manifest.json')) };
}

test('归档脱敏保留代码行、缩进和 JSON 结构，硬门禁拒绝残留且不回显值', () => {
  const secrets = ['HF_TOKEN=hf_synthetic_value', 'Bearer synthetic.authorization.token', 'Basic ZmFrZWJhc2ljdG9rZW4=',
    '/Users/alice/secret/data.csv', String.raw`C:\Users\Bob\proj\run.py`, 'ssh -p 2112 synthetic@node.lab', 'ssh root@region.autodl.com'];
  const input = ['def run():', '    data = ' + JSON.stringify({ src: secrets[3], dst: secrets[4] }),
    ...secrets.map(s => '    # ' + s), '-----BEGIN PRIVATE KEY-----', 'SYNTHETIC', '-----END PRIVATE KEY-----', '    return 42', ''].join('\n');
  const clean = redaction.scrubArchiveText(Buffer.from(input));
  assert.equal(clean.text.split('\n').length, input.split('\n').length);
  assert.deepEqual(JSON.parse(clean.text.split('\n')[1].slice(11)), { src: '[LOCAL_PATH]', dst: '[LOCAL_PATH]' });
  assert.match(clean.text, /    return 42\n$/);
  for (const s of [...secrets, 'synthetic.authorization', 'PRIVATE KEY', 'synthetic@', 'region.autodl.com']) assert.ok(!clean.text.includes(s), s);
  assert.match(clean.text, /HF_TOKEN=\[REDACTED\]/);
  assert.match(clean.text, /ssh -p 2112 \[REMOTE_HOST\]/);
  assert.ok(clean.redactions.some(r => r.kind === '环境变量凭据' && r.count === 1));
  assert.equal(redaction.scrubArchiveText(Buffer.from([0xff])), null);
  assert.equal(redaction.scrubArchiveText('x\0'), null);
  const check = data => redaction.assertArchiveClean(new Map([['commands.json', data]]));
  check(clean.text);
  for (const value of [...secrets, 'sk-' + 'x'.repeat(24), '-----BEGIN OPENSSH PRIVATE KEY-----']) {
    assert.throws(() => check(value), e => e.message.includes('安全脱敏门禁') && !e.message.includes(value));
  }
  assert.throws(() => redaction.assertArchiveClean(new Map([['a/.env', 'x']])), /私密文件名/);
  const nested = redaction.scrubArchiveText('HF_TOKEN=synthetic-value\nBearer synthetic.authorization.token',
    { anonymous: true, extraSensitive: ['TOKEN', 'Bearer', 'red'] });
  assert.doesNotMatch(nested.text, /synthetic/);
  check(JSON.stringify({ code: nested.text }));
});

test('真实 Git 工作副本在 _finish 原子冻结获胜补丁，排除私密文件及二进制', async t => {
  const root = temp(t), folder = path.join(root, 'source');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'train.py'), 'value = 1\n');
  const ws = new Workspace(path.join(root, 'ws'));
  await ws.create(folder);
  fs.writeFileSync(path.join(ws.files, 'train.py'), 'value = 2\n');
  fs.writeFileSync(path.join(ws.files, '.env'), 'private-fixture-value');
  fs.writeFileSync(path.join(ws.files, 'model.bin'), Buffer.from([0, 64, 15]));
  fs.writeFileSync(path.join(ws.files, 'opaque.dat'), Buffer.from([120, 0, 30]));
  const head = await ws.commit('synthetic');
  const engine = new Research({ dir: path.join(root, 'state'), workspaceFor: () => ws });
  const state = syntheticState(folder);
  state.rounds[1].change.commit = head;
  fs.writeFileSync(path.join(ws.files, 'train.py'), 'unreviewed = 3\n');
  await ws.commit('later unreviewed commit');
  await engine._finish(state, '合成交付');
  const snapshot = engine.reproSnapshot(request), pointer = engine.get(request).repro;
  assert.deepEqual(Object.keys(pointer).sort(), ['schema', 'file', 'sha256', 'frozenAt', 'winnerRound', 'patchStatus', 'totalRuns', 'totalElapsedMs'].sort());
  assert.equal(pointer.sha256, hash(fs.readFileSync(engine.reproFile(request))));
  assert.equal(pointer.winnerRound, 1);
  assert.equal(snapshot.codePatch.headCommit, head);
  assert.deepEqual(snapshot.codePatch.filesChanged, ['train.py']);
  assert.deepEqual(snapshot.codePatch.droppedPrivateFiles, ['.env']);
  assert.deepEqual(snapshot.codePatch.binaryFiles.sort(), ['model.bin', 'opaque.dat']);
  assert.match(snapshot.codePatch.patchText, /^\+value = 2$/m);
  assert.doesNotMatch(snapshot.codePatch.patchText, /\.env|model.bin|opaque.dat|unreviewed|private-fixture/);
  execFileSync('git', ['apply', '--check', '-'], { cwd: folder, input: snapshot.codePatch.patchText });
  assert.ok(!fs.readFileSync(engine.file(request), 'utf8').includes('diff --git'));
  fs.appendFileSync(engine.reproFile(request), ' ');
  assert.throws(() => engine.reproSnapshot(request), /SHA-256/);
  assert.equal(engine.reproSnapshot('missing'), null);
});

// 2026-12-11 实测：Python 补丁里常见的 "with open(p) as f:" 换行后，序列化成 JSON 会变成 "f:\\n"，被当作 Windows 盘符路径，
// 研究层因此永远交不出去。门禁要看 JSON 解码后的文字，真正的本地路径仍然拦住。
test('Python 补丁里的 "as f:" 换行不会被当成盘符路径，真实路径仍被拦住', async t => {
  const root = temp(t), folder = path.join(root, 'source');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'train.py'), 'value = 1\n');
  const ws = new Workspace(path.join(root, 'ws'));
  await ws.create(folder);
  const code = ['import json', 'with open("runs/manifest.json") as f:', '    manifest = json.load(f)',
    'with open("super_agent_metrics.json", "w") as f:', '    json.dump(manifest, f)', ''].join('\n');
  fs.writeFileSync(path.join(ws.files, 'train.py'), code);
  const head = await ws.commit('synthetic python io');
  const engine = new Research({ dir: path.join(root, 'state'), workspaceFor: () => ws });
  const state = syntheticState(folder);
  state.rounds[1].change.commit = head;
  await engine._finish(state, '合成交付');
  const snapshot = engine.reproSnapshot(request);
  assert.match(snapshot.codePatch.patchText, /^\+with open\("runs\/manifest\.json"\) as f:$/m);
  const files = await repro.buildReproFiles(document(state), [{ state, snapshot }]);
  const dir = path.join(root, 'verify');
  for (const [name, bytes] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), bytes);
  }
  verify(dir);
  const check = value => redaction.assertArchiveClean(new Map([['snapshot.json', JSON.stringify({ patchText: value })]]));
  check(code);
  for (const leak of ['open("/home/alice/data.csv")', String.raw`open("C:\Users\Bob\run.py")`, 'see file:///srv/x'])
    assert.throws(() => check(leak), /本地路径/, leak);
  assert.throws(() => redaction.assertArchiveClean(new Map([['snapshot.json', '{"broken": "/home/alice/x"']])), /本地路径/);
});

test('运行记账覆盖同轮失败、初筛和正式验证，重复读取同一任务不增加耗时', async t => {
  const root = temp(t), state = syntheticState(root);
  const machine = { id: 'sim', kind: 'local', name: 'synthetic-host', host: '10.1.2.3', folder: root, gpuCount: 2, paid: false };
  const r = state.rounds[1];
  Object.assign(r, { run: null, trace: null, step: 'run', fixes: 0, expertTrials: [], comparison: { scope: 'synthetic' } });
  state.roadmap.optimization = { key: 'loss', direction: 'min', budgetKey: 'steps', budget: 10, pilotBudget: 2, rounds: 2, evaluationFiles: ['eval.py'] };
  state.protocol = protocol.confirm({ type: 'groups', groups: ['case'] });
  state.machine = machine.id;
  state.rounds = [r];
  let starts = 0;
  const engine = new Research({ dir: path.join(root, 'state'), workspaceFor: () => ({ exists: () => true,
    base: () => ({ commit: commits[0] }), changesBetween: async () => ({ files: [] }), files: root }),
    machineStore: { get: () => machine }, machines: {
      claim: () => true, release() {}, async send() {}, async start(m, { token }) { starts++; return { token, folder: root, dir: 'run' }; },
      status: async () => ({ done: true, alive: false, tail: '', exits: { train: starts === 1 ? 1 : 0, eval: 0 }, elapsedMs: starts * 1000 }),
      metrics: async () => ({ metrics: { loss: 0.4, steps: starts === 2 ? 2 : 10 }, curves: {}, seed: r.nextSeed ?? 42,
        trials: [{ group: 'case', sampleId: 'synthetic-private-sample', observations: { loss: { type: 'measurement', value: 0.4, unit: '' } } }] }),
    } });
  for (let i = 0; i < 3; i++) {
    r.run = null;
    await engine._run(state, machine, new AbortController().signal);
    if (i === 1) engine._replicate(state);
  }
  // Reconnect to the same finished job before advancing the round.
  await engine._run(state, machine, new AbortController().signal);
  assert.equal(starts, 3);
  r.step = 'decided';
  r.verdict = judge(T, r.data.metrics);
  r.passed = true;
  await engine._finish(state, '结算');
  const snap = engine.reproSnapshot(request);
  assert.deepEqual(snap.environment.computeSummary, { totalRoundsAttempted: 1, acceptedRounds: 1, totalRuns: 3, failedRuns: 1,
    totalElapsedMs: 6000, missingElapsedRuns: 0, estimatedGpuHours: 12000 / 3600000 });
  const serialized = JSON.stringify(snap.environment);
  for (const value of [machine.host, machine.name, root]) assert.ok(!serialized.includes(value));
  assert.equal(snap.trialsRaw[0].comparison.pilot.metrics.steps, 2);
  assert.equal(snap.trialsRaw[0].trials.length, 2);
  assert.ok(!JSON.stringify(snap).includes('synthetic-private-sample'));
  assert.ok(!Object.hasOwn(engine.get(request).rounds[0].data, 'trials'));
  const files = await repro.buildReproFiles(document(state), [{ state, snapshot: snap }]);
  const dir = path.join(root, 'verify');
  for (const [name, bytes] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), bytes);
  }
  verify(dir);
});

test('完整 ZIP 在全新目录运行单文件验算器，精确重算种子统计和 Welch 双侧 p 值', async t => {
  const { zip, dir, manifest } = await bundle(t);
  assert.equal(zip.name, 'repro-r7.zip');
  assert.equal(fs.existsSync(path.join(dir, 'node_modules')), false);
  const sha = fs.readFileSync(path.join(dir, 'verify_repro.mjs'), 'utf8');
  assert.deepEqual([...sha.matchAll(/from '(node:[^']+)'/g)].map(m => m[1]), ['node:fs', 'node:path', 'node:crypto', 'node:url']);
  verify(dir);
  const cmp = manifest.expectedChecks.comparisons['room-1'].loss;
  const expected = protocol.compareAgainstBaseline([0.7, 0.8, 0.75], [0.4, 0.4, 0.4], { lowerIsBetter: true });
  for (const k of Object.keys(cmp)) assert.equal(cmp[k], expected[k], k);
  assert.equal(cmp.nTreatment, 3);
  assert.ok(Math.abs(cmp.pValue - 0.006734) < 1e-5);
});

test('篡改代码、实测、种子或清单摘要时非零退出，重新封装哈希也会被复算拦下', async t => {
  const { dir } = await bundle(t);
  const raw = 'rooms/room-1/trials-raw.json', patch = 'rooms/room-1/code.patch';
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  const rounds = JSON.parse(fs.readFileSync(path.join(dir, raw)));
  rounds[1].metrics.accuracy += 0.1; // not a threshold, so only the paper evidence will catch it
  write(raw, JSON.stringify(rounds));
  failure(dir, 'integrity', /trials-raw\.json/);
  reseal(dir, raw);
  failure(dir, 'metrics', /accuracy/);
  rounds[1].metrics.accuracy -= 0.1;
  rounds[0].expertTrials[0].seed = 999;
  write(raw, JSON.stringify(rounds));
  reseal(dir, raw);
  failure(dir, 'statistics', /verdict|comparisons/);
  fs.appendFileSync(path.join(dir, patch), 'x');
  failure(dir, 'integrity', /code\.patch.*SHA-256/);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'repro-manifest.json')));
  manifest.files[0].sha256 = '0'.repeat(64);
  write('repro-manifest.json', JSON.stringify(manifest));
  failure(dir, 'integrity', /SHA-256/);
});

test('双盲 ZIP 全体成员无姓名、机构、房间号、工程名或 Git 身份，匿名结果仍可复算', async t => {
  const { dir, files, zip, state, manifest } = await bundle(t, { anonymous: true });
  assert.equal(zip.name, 'repro-anonymous-r7.zip');
  for (const [name, bytes] of files) {
    for (const value of [authors[0], institutions[0], state.request, state.folder, path.basename(state.folder), ...commits, 'abc1234', 'def5678'])
      assert.ok(!bytes.includes(Buffer.from(value)), name + ' 泄漏 ' + value);
  }
  assert.equal(manifest.rooms[0].winner.commit, null);
  assert.ok(!Object.hasOwn(manifest.rooms[0].winner, 'projectHead'));
  assert.match(files.get('rooms/room-1/code.patch').toString(), /^index 0000000\.\.0000000/m);
  assert.doesNotMatch(files.get('rooms/room-1/code.patch').toString(), /^(Author|From):/m);
  verify(dir);
});

test('老项目无快照时降级，命令及论文指标仍可离线核对', async t => {
  const { dir, manifest, files } = await bundle(t, { legacy: true });
  assert.equal(manifest.rooms[0].codePatch.status, 'unavailable-legacy');
  assert.equal(files.get('rooms/room-1/code.patch').length, 0);
  assert.equal(JSON.parse(files.get('rooms/room-1/commands.json')).train, 'python train.py');
  verify(dir);
});

test('论文留存数字独立于研究冻结值，落盘前已有分歧也能精确定位', async t => {
  const { root, s, state, snapshot } = await bundle(t);
  s.paper.evidence.experiments[0].rounds[1].metrics.accuracy = 0.75;
  await require('./paper-export-fixture').approve(s);
  const zip = await repro.exportReproZip(root, s, [{ state, snapshot }]);
  const dir = path.join(root, 'stale-paper');
  unzip(fs.readFileSync(zip.file), dir);
  failure(dir, 'metrics', /paper.evidence metrics.winner.metrics.accuracy/);
});

test('三种固定协议逐次复算原始观测，计入失败、缺测、未跑与存活数', async t => {
  const root = temp(t), folder = path.join(root, 'synthetic-project');
  const groups = protocol.confirm({ type: 'groups', groups: ['FixtureAuthor', 'low', 'error', 'missing', 'unrun'] });
  const motion = protocol.confirm({ checkpoints: ['sample-model'], trainingSeed: 7, evaluationSeed: 9,
    windows: [{ kind: 'stop', from: 0, to: 2 }, { kind: 'stop', from: 3, to: 5 }, { kind: 'track', from: 6, to: 9, target: 0 }] });
  const observation = value => ({ loss: { type: 'measurement', value, unit: '' } });
  const samples = Array.from({ length: 600 }, (_, step) => ({ step, vx: 0, vy: 0, wz: 0, sampleId: 'synthetic-sample-marker' }));
  const trial = { checkpoint: 'sample-model', mode: 'D', initial: 1, trainingSeed: 7, evaluationSeed: 9, survived: true, taskPass: true, samples };
  const benchmark = protocol.confirm({ type: 'ml-benchmark-v1', models: ['FixtureAuthor'], datasets: ['FixtureDataset'], evaluationSeeds: [0, 3, 7] });
  const sets = [[groups, [{ group: 'FixtureAuthor', observations: observation(0.2) }, { group: 'low', observations: observation(1) },
    { group: 'error', exitCode: 1 }, { group: 'missing' }]], [motion, [trial, { ...trial, initial: 2, taskPass: false }, { ...trial, initial: 3, exitCode: 2 }]],
    [benchmark, [0, 3].map(evaluationSeed => ({ checkpoint: 'FixtureAuthor', group: 'FixtureDataset', evaluationSeed,
      observations: observation(evaluationSeed ? 0.8 : 0.2) }))]];
  const rooms = [];
  for (const [i, [p, raw]] of sets.entries()) {
    const state = syntheticState(folder);
    state.protocol = p;
    state.request += '-' + i;
    const r = state.rounds[1], attempt = r.trace.attempts[0];
    r.protocol = { id: p.id };
    r.passed = false;
    r.observations = raw.map(tr => ({ ...protocol.measure(p, tr, T), attempt }));
    r.data.splits = { unit: 'subject', train: ['synthetic-subject-marker'], test: ['synthetic-subject-marker'] };
    const snapshot = await repro.captureResearchRepro({ state, readTrials: id => id === attempt ? repro.cleanRawTrials(raw, T, folder) : null });
    rooms.push({ request: state.request, state, snapshot });
  }
  const s = document(rooms[0].state, true);
  s.paper.authorNames = [...s.paper.authorNames, 'FixtureAuthor', 'FixtureDataset'];
  s.paper.evidence = paper.evidence({ room: () => [{ template: 'research', name: '协议实验', floor: 'research' }],
    floor: () => ({ requests: rooms.map(r => r.request) }) }, folder, 'writing', { get: req => rooms.find(r => r.request === req).state });
  await require('./paper-export-fixture').approve(s);
  const zip = await repro.exportReproZip(root, s, rooms);
  const dir = path.join(root, 'verify');
  const entries = unzip(fs.readFileSync(zip.file), dir);
  for (const bytes of entries.values()) assert.doesNotMatch(bytes.toString(), /synthetic-(?:sample|subject)-marker|FixtureAuthor|FixtureDataset/);
  const manifestFile = path.join(dir, 'repro-manifest.json'), manifest = JSON.parse(fs.readFileSync(manifestFile));
  const counts = manifest.expectedChecks.protocol;
  assert.deepEqual(counts['room-1'], { passed: 1, below: 1, error: 1, unrun: 1, missing: 1 });
  assert.deepEqual(counts['room-2'], { passed: 1, below: 1, error: 1, unrun: 17, missing: 0, survived: 2, taskPassed: 1 });
  assert.deepEqual(counts['room-3'], { passed: 1, below: 1, error: 0, unrun: 1, missing: 0 });
  const rawRoom = JSON.parse(entries.get('rooms/room-2/trials-raw.json'));
  assert.equal(rawRoom[1].trials[0].trials[0].samples.length, 600);
  assert.deepEqual(rawRoom[1].splits.overlap, [{ a: 'train', b: 'test', count: 1 }]);
  assert.equal(manifest.computeSummary.totalElapsedMs, 360000);
  verify(dir);
  counts['room-2'].survived = 3;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  failure(dir, 'statistics', /room-2 protocol.survived/);
});

test('硬门禁原子拒绝导出，离线隐私复检能拦截重封哈希的残留', async t => {
  const { root, s, state, zip, dir, snapshot } = await bundle(t);
  const before = hash(fs.readFileSync(zip.file));
  snapshot.codePatch.patchText = '-----BEGIN OPENSSH PRIVATE KEY-----';
  await assert.rejects(repro.exportReproZip(root, s, [{ state, snapshot }]), /安全脱敏门禁/);
  assert.equal(hash(fs.readFileSync(zip.file)), before);
  assert.ok(!fs.readdirSync(path.dirname(zip.file)).some(name => name.endsWith('.tmp')));
  const name = 'rooms/room-1/commands.json';
  fs.writeFileSync(path.join(dir, name), '{"train":"\\u002fhome\\u002fsynthetic\\u002ftrain.py"}');
  reseal(dir, name);
  failure(dir, 'privacy', /commands.json/);
});

test('超过 2 MiB 时只保留完整文件补丁，Git 副本丢失仍能结算与验算', async t => {
  const root = temp(t), folder = path.join(root, 'source');
  fs.mkdirSync(folder);
  const ws = new Workspace(path.join(root, 'ws'));
  await ws.create(folder);
  fs.writeFileSync(path.join(ws.files, 'a.py'), 'v = 1\n');
  fs.writeFileSync(path.join(ws.files, 'b.py'), '# abcdefg\n'.repeat(220000));
  const state = syntheticState(folder);
  state.rounds[1].change.commit = await ws.commit('large synthetic text');
  const snapshot = await repro.captureResearchRepro({ state, ws });
  assert.equal(snapshot.codePatch.status, 'truncated');
  assert.deepEqual(snapshot.codePatch.filesChanged, ['a.py', 'b.py']);
  assert.doesNotMatch(snapshot.codePatch.patchText, /b\.py/);
  execFileSync('git', ['apply', '--check', '-'], { cwd: folder, input: snapshot.codePatch.patchText });
  const s = document(state);
  const files = await repro.buildReproFiles(s, [{ state, snapshot }]);
  assert.match(files.get('README.md'), /2 MiB/);
  fs.rmSync(ws.gitDir, { recursive: true });
  const engine = new Research({ dir: path.join(root, 'state'), workspaceFor: () => ws });
  await engine._finish(state, '合成交付');
  assert.equal(engine.get(state.request).status, 'done');
  assert.equal(engine.reproSnapshot(state.request).codePatch.status, 'no-workspace');
  await require('./paper-export-fixture').approve(s);
  const zip = await repro.exportReproZip(root, s, [{ state, snapshot: engine.reproSnapshot(state.request) }]);
  const dir = path.join(root, 'verify');
  unzip(fs.readFileSync(zip.file), dir);
  verify(dir);
});

test('桌面 IPC 只收集本写作层下方的研究房间，旧匿名稿先重编，Overleaf 独立导出', async t => {
  const root = temp(t), folder = path.join(root, 'synthetic-ipc-project'), handlers = {}, opened = [];
  fs.mkdirSync(folder);
  const app = require('../src/floor-actions').register({ dataDir: root, handle: (name, fn) => { handlers[name] = fn; },
    projectInfo: () => ({ folder }), send() {}, notify() {}, settings: { roles: {}, projects: [], notesVault: () => null },
    agents: () => [], critic: () => null, secretOf: () => null, openArtifact: file => opened.push(file) });
  const [lab, writing, above] = app.floors.add(folder, [{ template: 'research' }, { template: 'writing' }, { template: 'research' }]);
  const state = syntheticState(folder);
  for (const [floor, req] of [[lab, request], [lab, 'synthetic-room-two'], [above, 'synthetic-unrelated']]) {
    app.floors.assign(folder, floor, req);
    app.research.save({ ...state, request: req });
  }
  app.floors.finish(folder, lab, { template: 'research' });
  app.floors.finish(folder, above, { template: 'research' });
  const doc = document(state, true);
  doc.template = 'writing';
  doc.paper.evidence = paper.evidence(app.floors, folder, writing, app.research);
  app.floors.assign(folder, writing, doc.request);
  const dir = path.join(root, 'papers', doc.request, doc.paper.bundle.revision);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), 'anonymous manuscript');
  fs.writeFileSync(path.join(dir, 'research-process.json'), '{"private":true}');
  doc.paper.bundle.files = ['main.tex', 'research-process.json'];
  doc.paper.bundle.anonymousVersion = 1;
  app.documents.save(doc);
  const act = action => handlers['floors:document'](doc.request, action);
  await assert.rejects(act('export-repro-zip'), /重新核对身份/);
  assert.deepEqual(opened, []);
  doc.paper.bundle.anonymousVersion = 2;
  app.documents.save(doc);
  await assert.rejects(act('export-repro-zip'), /封存终评/);
  await require('./paper-export-fixture').approve(doc);
  app.documents.save(doc);
  assert.equal((await act('export-repro-zip')).exportedReproZip, 'repro-anonymous-r7.zip');
  const extracted = path.join(root, 'verify'), entries = unzip(fs.readFileSync(opened[0]), extracted);
  assert.equal(JSON.parse(entries.get('repro-manifest.json')).rooms.length, 2);
  verify(extracted);
  assert.match((await act('export-zip')).exportedZip, /^overleaf-/);
  const files = unzip(fs.readFileSync(opened[1]), path.join(root, 'overleaf'));
  assert.ok(files.has('paper.md') && !files.has('research-process.json'));
});

test('05 offline verifier recomputes a mixed serial and parallel mean from actual seeds', async t => {
  const root = temp(t), state = syntheticState(root);
  const r = state.rounds[1];
  r.expertTrials = [{ commit: commits[1], seed: 1, replicated: true, metrics: { loss: 0.6 } }];
  r.data.seedRuns = [{ seed: 17, metrics: { loss: 0.1 } }, { seed: 18, metrics: { loss: 0.5 } }];
  r.data.metrics.loss = 0.3;
  const s = document(state);
  const snapshot = await repro.captureResearchRepro({ state });
  assert.deepEqual(snapshot.commands.seeds, [1, 17, 18]);
  await require('./paper-export-fixture').approve(s);
  const zip = await repro.exportReproZip(root, s, [{ request, state, snapshot }]);
  const dir = fs.mkdtempSync(path.join(root, 'verify-'));
  unzip(fs.readFileSync(zip.file), dir);
  verify(dir);
  const raw = 'rooms/room-1/trials-raw.json';
  const rows = JSON.parse(fs.readFileSync(path.join(dir, raw)));
  rows[1].seedRuns[0].metrics.loss = 0.9;
  fs.writeFileSync(path.join(dir, raw), JSON.stringify(rows));
  reseal(dir, raw);
  failure(dir, 'statistics', /verdict/);
});
