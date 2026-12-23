'use strict';
// 实验留痕（2026-12-22）：训练机上记环境快照和数据集校验值，跑完把完整日志取回本机，trace、Obsidian 和复现包里都能查到。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const m = require('../src/machine');

test('dataset paths are project-relative and cannot break out of the command', () => {
  assert.deepEqual(m.datasetPaths(['data/train.csv', 'data\\val', '../secret', '/etc/passwd', 'a;rm -rf x', 'ok dir/x', 7, '$(id)']),
    ['data/train.csv', 'data/val', 'ok dir/x']);
  assert.equal(m.datasetPaths(Array(20).fill('d')).length, 8);
});

test('the shell job records the environment and hashes registered datasets before training', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-sh-'));
  try {
    fs.mkdirSync(path.join(dir, 'data', 'img'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'train.csv'), 'a,b\n1,2\n');
    fs.writeFileSync(path.join(dir, 'data', 'img', 'x.txt'), 'x');
    const machines = new m.Machines();
    const { dir: job, files } = machines.scripts({ kind: 'local', os: 'linux' }, 'abc123', [{ name: 'train', command: 'echo trained' }, { name: 'eval', command: 'echo evaluated' }],
      dir, { datasets: ['data/train.csv', 'data/img', 'data/none'] });
    const run = files.find(f => f.path.endsWith('run.sh')).data.toString();
    assert.match(run, /env\.txt/);
    assert.ok(run.indexOf('env.txt') < run.indexOf('echo trained'), 'the snapshot comes before training');
    for (const f of files) { const t = path.join(dir, ...f.path.split('/')); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, f.data); }
    execFileSync('sh', [path.join(dir, job, 'run.sh')], { cwd: dir });
    const env = fs.readFileSync(path.join(dir, job, 'env.txt'), 'utf8');
    assert.match(env, /## python[\s\S]*## os/);
    assert.doesNotMatch(env, new RegExp(os.hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b'), 'no host name in the snapshot');
    const sums = m.datasetSummary(fs.readFileSync(path.join(dir, job, 'datasets.txt'), 'utf8'));
    assert.equal(sums.length, 3);
    assert.equal(sums[0].sha256, require('node:crypto').createHash('sha256').update('a,b\n1,2\n').digest('hex'));
    assert.match(sums[1].sha256, /^[a-f0-9]{64}$/);
    assert.equal(sums[1].path, 'data/img/');
    assert.deepEqual(sums[2], { path: 'data/none', sha256: null, missing: true });
    assert.equal(fs.readFileSync(path.join(dir, job, 'train.log'), 'utf8').trim(), 'trained');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Macs without sha256sum have shasum; `xargs -d` does not exist there either, and used to record the checksum of an empty input
test('checksums work without sha256sum, find data kept in the original project folder, and skip what is too large', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-mac-'));
  try {
    const bin = path.join(dir, 'bin'), work = path.join(dir, 'work'), source = path.join(dir, 'source');
    for (const d of [bin, work, path.join(work, 'here', 'sub'), path.join(source, 'there', 'sub')]) fs.mkdirSync(d, { recursive: true });
    for (const tool of ['sh', 'find', 'sort', 'cut', 'du', 'head', 'tail', 'uname', 'cat', 'mkdir', 'rm', 'date', 'grep'])
      try { fs.symlinkSync(execFileSync('sh', ['-c', 'command -v ' + tool]).toString().trim(), path.join(bin, tool)); } catch { /* a shell builtin */ }
    fs.writeFileSync(path.join(bin, 'shasum'), '#!' + process.execPath + '\nconst fs=require("fs"),h=b=>require("crypto").createHash("sha256").update(b).digest("hex");'
      + 'const f=process.argv.slice(4);if(!f.length)console.log(h(fs.readFileSync(0))+"  -");for(const x of f)console.log(h(fs.readFileSync(x))+"  "+x);\n', { mode: 0o755 });
    for (const root of [path.join(work, 'here'), path.join(source, 'there')]) { fs.writeFileSync(path.join(root, 'a b.txt'), '1'); fs.writeFileSync(path.join(root, 'sub', 'c.txt'), '2'); }
    const { dir: job, files } = new m.Machines().scripts({ kind: 'local', os: 'darwin', sourceFolder: source }, 'abc123', [{ name: 'train', command: 'echo ok' }], work, { datasets: ['here', 'there'] });
    for (const f of files) { const t = path.join(work, ...f.path.split('/')); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, f.data); }
    execFileSync(path.join(bin, 'sh'), [path.join(work, job, 'run.sh')], { cwd: work, env: { PATH: bin } });
    const sums = m.datasetSummary(fs.readFileSync(path.join(work, job, 'datasets.txt'), 'utf8'));
    const empty = require('node:crypto').createHash('sha256').update('').digest('hex');
    assert.match(sums[0].sha256, /^[a-f0-9]{64}$/);
    assert.notEqual(sums[0].sha256, empty);
    assert.equal(sums[1].sha256, sums[0].sha256, 'the same files give the same value wherever the folder is');
    assert.deepEqual(m.datasetSummary('large  data/huge\n'), [{ path: 'data/huge', sha256: null, large: true }]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the Windows job writes the same snapshot', () => {
  const { files } = new m.Machines().scripts({ kind: 'ssh', os: 'windows' }, 'abc123', [{ name: 'train', command: 'python train.py' }], 'C:/work', { datasets: ['data/a.csv'] });
  const run = files.find(f => f.path.endsWith('run.cmd')).data.toString();
  assert.match(run, /pip freeze[\s\S]*> ".super-agent-run\\abc123\\env.txt"/);
  assert.match(run, /data\\a\.csv[\s\S]*Get-FileHash[\s\S]*datasets\.txt/);
  assert.ok(run.indexOf('env.txt') < run.indexOf('python train.py'));
});

test('artifacts come back whole up to the limit; longer logs keep their end, missing files are said', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-art-'));
  try {
    const jobDir = path.join(dir, '.super-agent-run', 'tok123');
    fs.mkdirSync(jobDir, { recursive: true });
    const big = Buffer.alloc(m.ARTIFACT_BYTES + 100, 'a'); big.write('END', big.length - 3);
    fs.writeFileSync(path.join(jobDir, 'train.log'), big);
    fs.writeFileSync(path.join(jobDir, 'env.txt'), '## python\nPython 3.11.4\n## packages\ntorch==2.4.0\nnumpy==1.26.4\nmine @ file:///home/me/pkg\n## gpu\nNVIDIA RTX 4090, 550.1, 24564 MiB\n## cuda\nCuda compilation tools, release 12.4, V12.4.99\n## os\nLinux 6.8 x86_64\n');
    const target = path.join(dir, 'back');
    const files = await new m.Machines().artifacts({ kind: 'local' }, { token: 'tok123', folder: dir, dir: '.super-agent-run/tok123' }, target);
    const byName = Object.fromEntries(files.map(f => [f.name, f]));
    assert.equal(byName['train.log'].truncated, true);
    assert.equal(byName['train.log'].size, m.ARTIFACT_BYTES + 100);
    assert.ok(fs.readFileSync(path.join(target, 'train.log'), 'utf8').endsWith('END'));
    assert.ok(fs.readFileSync(path.join(target, 'train.log'), 'utf8').startsWith('[前面 100 字节太长'));
    assert.equal(byName['eval.log'].missing, true);
    assert.equal(byName['datasets.txt'].missing, true);
    const env = m.envSummary(fs.readFileSync(path.join(target, 'env.txt'), 'utf8'));
    assert.deepEqual(env, { python: 'Python 3.11.4', packages: 3, key: ['torch==2.4.0', 'numpy==1.26.4'], gpu: ['NVIDIA RTX 4090, 550.1, 24564 MiB'], cuda: '12.4', os: 'Linux 6.8 x86_64' });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('remote artifacts are fetched with scp from the job folder', async () => {
  const calls = [];
  const machines = new m.Machines();
  machines.exec = async (cmd, args) => { calls.push([cmd, args.at(-2)]); const local = args.at(-1); if (/env\.txt/.test(local)) fs.writeFileSync(local, '## python\nPython 3.12\n'); return { code: /env\.txt/.test(local) ? 0 : 1, tail: '' }; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-scp-'));
  try {
    const files = await machines.artifacts({ kind: 'ssh', host: 'gpu', folder: '/w', os: 'linux' }, { token: 't1', folder: '/w', dir: '.super-agent-run/t1' }, dir);
    assert.equal(calls.length, m.ARTIFACTS.length);
    assert.ok(calls.every(([cmd, from]) => cmd === 'scp' && /\.super-agent-run\/t1\//.test(from)));
    assert.deepEqual(files.map(f => Boolean(f.missing)), [true, true, false, true]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a research round keeps its artifacts in trace, the roadmap registers datasets, and the round note shows them', async () => {
  const { Research, normalizeRoadmap } = require('../src/research');
  const rm = normalizeRoadmap({ goal: 'g', thresholds: [{ key: 'reward', label: 'reward', op: '>=', target: 1 }], train: 'python t.py', eval: 'python e.py', datasets: ['data/a.csv', '../x'] });
  assert.deepEqual(rm.datasets, ['data/a.csv']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-research-'));
  try {
    const research = new Research({ dir, runAI: async () => '', who: () => ({}), workspaceFor: () => null,
      machines: { artifacts: async (machine, job, target) => {
        fs.mkdirSync(target, { recursive: true });
        fs.writeFileSync(path.join(target, 'env.txt'), '## python\nPython 3.10\n## packages\ntorch==2.1.0\n');
        fs.writeFileSync(path.join(target, 'datasets.txt'), 'a'.repeat(64) + '  data/a.csv\n');
        return [{ name: 'train.log', size: 10, sha256: 'b'.repeat(64) }, { name: 'eval.log', missing: true }, { name: 'env.txt', size: 5, sha256: 'c'.repeat(64) }, { name: 'datasets.txt', size: 70, sha256: 'd'.repeat(64) }];
      } }, machineStore: { get: () => null } });
    const state = { request: 'req1', rounds: [] };
    research.save = () => {};
    const r = { n: 1, title: '第一轮', plan: { what: '试' }, trace: { commit: 'abcdef1234567890', commands: { train: 'python t.py', eval: 'python e.py' }, seed: 7, attempts: ['tokA'] },
      executionErrors: [{ attempt: 'tokA', phase: 'train', exit: 1 }] };
    await research._keepArtifacts(state, r, { kind: 'local' }, { token: 'tokA', folder: dir, dir: '.super-agent-run/tokA' }, new AbortController().signal);
    assert.equal(r.trace.artifacts.length, 1);
    assert.equal(r.trace.env.python, 'Python 3.10');
    assert.deepEqual(r.trace.datasets, [{ path: 'data/a.csv', sha256: 'a'.repeat(64) }]);
    assert.ok(fs.existsSync(path.join(dir, 'req1.runs', 'tokA', 'env.txt')));
    const obsidian = require('../src/obsidian');
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-vault-'));
    try {
      obsidian.writeExperiment(vault, { project: 'p', title: 'lab', round: r, state: { rounds: [r], roadmap: rm } });
      const note = fs.readdirSync(vault, { recursive: true }).map(f => path.join(vault, f)).filter(f => f.endsWith('.md') && /第 1 轮/.test(f))[0];
      const text = fs.readFileSync(note, 'utf8');
      assert.match(text, /## 留痕[\s\S]*代码版本：abcdef123456[\s\S]*随机种子：7[\s\S]*Python 3\.10 · torch==2\.1\.0[\s\S]*数据集 data\/a\.csv：SHA-256 aaaaaaaaaaaaaaaa…[\s\S]*运行 tokA（失败：train 退出码 1）：train\.log，eval\.log 没取回/);
    } finally { fs.rmSync(vault, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
