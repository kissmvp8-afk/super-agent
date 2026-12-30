'use strict';
const cloud = require('./cloud-drivers');
const { assetPath, safeInventoryPath } = require('./project-assets');
const { writeStateJson } = require('./state-json');
// 训练机 (docs/desktop-floors-research.md "训练机"): where a research floor's training runs. Two kinds:
//   local  this computer: the commands run in a folder here (empty folder = the floor's own work copy);
//   ssh    another computer reached with `ssh -o BatchMode=yes` (a Tailscale machine name works too), with the user's own SSH key:
//          a server that wants a password gets the app's own key once (ssh-setup.js); the password itself is never stored. The other computer may be Linux/macOS or Windows (OpenSSH server).
// WebShell pages cannot be driven automatically and are not supported.
//
// The two commands (train, eval) are what the user confirmed on the floor's roadmap; they run exactly as written, the AI cannot
// change them. Only the files this round changed are sent (scp), into the machine's folder. After eval the metrics file
// (super_agent_metrics.json) is brought back. One training at a time per machine. A machine marked paid (a rented cloud server)
// is asked about before every round (research.js) with its price and cap, and the user is reminded to shut it down afterwards.
//
// A run is a background job on the machine (断点续跑): the app writes a small script into <folder>/.super-agent-run/<token>/ and
// starts it detached (Linux/macOS: setsid/nohup; Windows: a one-off scheduled task), then only looks at it now and then (status:
// which commands ended with which exit code, the end of the log). The computer may sleep or the app restart meanwhile: the job goes
// on, and the app picks it up again by its token. Stopping ends the job's processes.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class MachineError extends Error {}

// kill(pid, 0) succeeds until the parent reaps a Linux zombie. The command in
// /proc/<pid>/stat can itself contain spaces and parentheses.
function localProcessState(pid, platform) {
  try { process.kill(pid, 0); }
  catch (error) { return error.code === 'ESRCH' ? 'GONE' : error.code === 'EPERM' ? 'ALIVE' : 'UNKNOWN'; }
  if (platform === 'linux') {
    try {
      const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
      if (stat.slice(stat.lastIndexOf(')') + 1).startsWith(' Z ')) return 'GONE';
    } catch { /* an unreadable procfs does not prove exit */ }
  }
  return 'ALIVE';
}

// A Windows machine is spoken to in PowerShell through one opaque argument (nothing for cmd to trip over). What the script says comes back as
// UTF-8 whatever the machine's own code page is, errors included; `$raw = bytes` in the script is handed over untouched.
function powershell(script) {
  const all = '$ProgressPreference="SilentlyContinue"; $raw=$null; $text=(. { try {' + script + '\n} catch { $_.Exception.Message } } 2>&1 | Out-String -Width 200); $o=[Console]::OpenStandardOutput(); $b=(New-Object Text.UTF8Encoding $false).GetBytes($text); $o.Write($b,0,$b.Length); if ($raw) { $o.Write($raw,0,$raw.Length) }; $o.Flush()';
  return 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + Buffer.from(all, 'utf16le').toString('base64');
}
// Over ssh, PowerShell now and then ends without having said a word, or the connection is cut while it speaks. Only for what may safely run
// twice: either is asked once more.
async function heard(ask) {
  const r = await ask();
  const cut = r.code === 255 && /connection reset|connection closed|broken pipe/i.test(r.tail);
  return cut || (r.code !== 255 && !r.tail.trim()) ? ask() : r;
}
// PowerShell: the last bytes of a file that may still be written to, from a line's beginning, into $raw (decoded here, not there: see decodeText).
const readTail = (file, bytes) => '$f=[IO.File]::Open(' + file + ",'Open','Read','ReadWrite'); try { $n=[Math]::Min($f.Length," + bytes + '); $cut=$n -lt $f.Length; [void]$f.Seek(-$n,2); $raw=New-Object byte[] $n; $n=$f.Read($raw,0,$n) } finally { $f.Close() }; '
  + 'if ($cut) { $i=[Array]::IndexOf($raw,[byte]10); if ($i -ge 0 -and $i+1 -lt $n) { $raw=[byte[]]$raw[($i+1)..($n-1)] } }';
// Program output: UTF-8, and line by line GB18030 where it is not (a Chinese Windows' own programs write in GBK).
const utf8 = new TextDecoder('utf-8', { fatal: true }), gbk = new TextDecoder('gb18030', { fatal: true });
function decodeText(buffer) {
  try { return utf8.decode(buffer); } catch { /* line by line */ }
  const out = [];
  for (let at = 0; at < buffer.length;) {
    const nl = buffer.indexOf(10, at), end = nl < 0 ? buffer.length : nl + 1, line = buffer.subarray(at, end);
    try { out.push(utf8.decode(line)); } catch { try { out.push(gbk.decode(line)); } catch { out.push(line.toString('utf8')); } }
    at = end;
  }
  return out.join('');
}
// A command as one argument of `cmd /s /c` inside a batch file: every sign the outer cmd would act on is held back, the inner one sees it as written.
// Run this way (not `call`), the output of every part of `a && b` is in the log, and an `activate` script comes back to what follows it.
const inBatch = command => 'cmd /s /c ^"' + command.replace(/[\^&|<>()"!]/g, '^$&').replace(/%/g, '%%') + '^"';

const METRICS_FILE = 'super_agent_metrics.json';
// 每轮取回的留痕文件（scripts 写在任务文件夹里）
const ARTIFACTS = ['train.log', 'eval.log', 'env.txt', 'datasets.txt'];
const ARTIFACT_BYTES = 8 * 1024 * 1024;
const DATASET_KB = 20 * 1024 * 1024;   // 超过 20 GB 的数据集不算校验值
// 路线图里登记的数据集：项目里的相对路径，只许常见字符，不许 .. 和绝对路径（它们会被拼进训练机上的命令）
function datasetPaths(list) {
  return (Array.isArray(list) ? list : []).filter(p => typeof p === 'string').map(p => p.trim().replace(/\\/g, '/'))
    .filter(p => /^[A-Za-z0-9_][A-Za-z0-9_.\-\/ ]{0,199}$/.test(p) && !p.split('/').includes('..')).slice(0, 8);
}
// Linux/macOS：训练前记下 Python、库版本、显卡、CUDA 和系统，再给登记的数据集算校验值。每一步失败都不影响训练。
function shellSnapshot(dir, sets, q) {
  const env = dir + '/env.txt';
  const lines = ['{ echo "## python"; (python3 -V || python -V) 2>&1; echo "## packages"; (python3 -m pip freeze 2>/dev/null || python -m pip freeze 2>/dev/null) | head -n 500;'
    + ' echo "## gpu"; nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader 2>/dev/null; echo "## cuda"; nvcc --version 2>/dev/null | tail -n 2;'
    + ' echo "## os"; uname -srm; } > ' + env + ' 2>&1 || true'];
  if (!sets.length) return lines;
  // Mac 上没有 sha256sum 时用 shasum，两种工具的输出格式一样。文件夹按「相对路径 + 内容」合成一个值，和它放在哪台机器的哪个位置无关；
  // 隔离目录里没有的，到 SUPER_AGENT_PROJECT_ROOT（训练脚本找原地数据用的位置）再找一次；太大的只记名字，不拖慢开跑（租的机器按时间收钱）。
  lines.push('SA_SUM="sha256sum"; command -v sha256sum >/dev/null 2>&1 || SA_SUM="shasum -a 256"');
  const list = dir + '/datasets.txt';
  for (const p of sets) lines.push('SA_SET=' + q(p) + '; [ -e "$SA_SET" ] || { [ -n "$SUPER_AGENT_PROJECT_ROOT" ] && SA_SET="$SUPER_AGENT_PROJECT_ROOT"/' + q(p) + '; }',
    'if [ ! -e "$SA_SET" ]; then echo ' + q('missing  ' + p) + ' >> ' + list
    + '; elif [ "$(du -skL "$SA_SET" 2>/dev/null | cut -f1)" -gt ' + DATASET_KB + ' ] 2>/dev/null; then echo ' + q('large  ' + p) + ' >> ' + list
    + '; elif [ -d "$SA_SET" ]; then printf "%s  %s\\n" "$( (cd "$SA_SET" && find . -type f -exec $SA_SUM {} + | LC_ALL=C sort -k 2) 2>/dev/null | $SA_SUM | cut -d" " -f1)" ' + q(p + '/') + ' >> ' + list
    + '; else printf "%s  %s\\n" "$($SA_SUM < "$SA_SET" | cut -d" " -f1)" ' + q(p) + ' >> ' + list + '; fi 2>/dev/null || true');
  return lines;
}
function windowsSnapshot(d, sets) {
  const env = '"' + d + '\\env.txt"';
  const lines = ['(echo ## python& python -V& echo ## packages& python -m pip freeze& echo ## gpu& nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader& echo ## cuda& nvcc --version& echo ## os& ver) > ' + env + ' 2>&1'];
  for (const p of sets) {
    const win = p.replace(/\//g, '\\');
    lines.push('powershell -NoProfile -NonInteractive -Command "$n=\'' + win + '\'; $p=$n; if (-not (Test-Path -LiteralPath $p) -and $env:SUPER_AGENT_PROJECT_ROOT) { $p=Join-Path $env:SUPER_AGENT_PROJECT_ROOT $n }; '
      + 'if (-not (Test-Path -LiteralPath $p)) { \'missing  \' + $n } elseif ((Get-ChildItem -LiteralPath $p -Recurse -File | Measure-Object Length -Sum).Sum / 1KB -gt ' + DATASET_KB + ') { \'large  \' + $n } '
      + 'elseif (Test-Path -LiteralPath $p -PathType Container) { $h=(Get-ChildItem -LiteralPath $p -Recurse -File | Sort-Object FullName | Get-FileHash -Algorithm SHA256 | ForEach-Object Hash) -join \'\'; $s=[Security.Cryptography.SHA256]::Create(); ([BitConverter]::ToString($s.ComputeHash([Text.Encoding]::ASCII.GetBytes($h))) -replace \'-\',\'\').ToLower() + \'  \' + $n + \'\\\' } '
      + 'else { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower() + \'  \' + $n }" >> "' + d + '\\datasets.txt" 2>nul');
  }
  return lines;
}
// 文件超过上限时只留末尾，开头写明截掉了多少。size 是原文件大小，sha256 是留在本机那份的校验值。
function keepTail(file, original = null) {
  let data = fs.readFileSync(file);
  const size = original ?? data.length;
  const truncated = size > ARTIFACT_BYTES;
  if (truncated) {
    data = Buffer.concat([Buffer.from('[前面 ' + (size - ARTIFACT_BYTES) + ' 字节太长，只保留末尾]\n'), data.subarray(Math.max(0, data.length - ARTIFACT_BYTES))]);
    fs.writeFileSync(file, data);
  }
  const sha256 = require('node:crypto').createHash('sha256').update(data).digest('hex');
  return { size, sha256, ...(truncated ? { truncated: true } : {}) };
}
// env.txt 读成几项摘要：Python 版本、库的数量和几个关键库、显卡、CUDA
function envSummary(text) {
  const part = name => (String(text || '').split('## ' + name)[1] || '').split(/\n## /)[0].trim();
  const packages = part('packages').split(/\r?\n/).filter(l => /^[A-Za-z0-9_.\-]+(==|@| @ )/.test(l.trim()));
  // 只取 名字==版本 的关键库；「名字 @ file:///…」这类带本机路径的行不进摘要
  const key = packages.map(l => l.trim()).filter(l => /^(torch|torchvision|tensorflow|jax|jaxlib|numpy|gymnasium|gym|stable[-_]baselines3|transformers|scikit[-_]learn|isaaclab|mujoco|pandas|scipy)==[\w.+-]+$/i.test(l)).slice(0, 12);
  return { python: part('python').split(/\r?\n/)[0]?.slice(0, 80) || null, packages: packages.length, key: key.map(l => l.slice(0, 80)),
    gpu: part('gpu').split(/\r?\n/).filter(Boolean).slice(0, 4).map(l => l.trim().slice(0, 120)),
    cuda: (part('cuda').match(/release\s+([\d.]+)/) || [])[1] || null, os: part('os').split(/\r?\n/)[0]?.slice(0, 160) || null };
}
function datasetSummary(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 8).map(l => {
    const m = l.match(/^([a-f0-9]{64}|missing|large)\s+\*?(.+)$/i);
    const word = m && m[1].length < 64 ? m[1].toLowerCase() : null;
    return m ? { path: m[2].slice(0, 200), sha256: word ? null : m[1].toLowerCase(), ...(word ? { [word]: true } : {}) } : null;
  }).filter(Boolean);
}
const JOB_DIR = '.super-agent-run';
const ps1 = lines => Buffer.from('\ufeff' + lines.join('\r\n'));   // with its mark, or Windows PowerShell reads a Chinese folder name wrong
// Windows: the job as a scheduled task of its own, so it outlives the connection. S4U runs whether or not the person is logged in there (needs an
// administrator account); else it runs in their open session. On battery too, without the scheduler's three-day limit and low priority. It says
// STARTED only once the job itself has begun; if it never does, it is marked so that it cannot begin later unseen.
const SCHEDULER = "$s = New-Object -ComObject Schedule.Service; $s.Connect(); $root = $s.GetFolder('\\'); ";   // not the cmdlets: those need WMI, which an ordinary account may not use over ssh
function beginTask(token, folder, dir, paid) {
  return ["$ErrorActionPreference = 'Stop'", "$ProgressPreference = 'SilentlyContinue'", "$name = 'SuperAgent-" + token + "'", "$dir = '" + dir + "'", "$why = ''", 'try {', '  ' + SCHEDULER,
    '  $task = $s.NewTask(0)', '  $task.Settings.DisallowStartIfOnBatteries = $false', '  $task.Settings.StopIfGoingOnBatteries = $false', "  $task.Settings.ExecutionTimeLimit = 'PT0S'", '  $task.Settings.Priority = 5',
    '  $action = $task.Actions.Create(0)', "  $action.WorkingDirectory = '" + folder + "'",
    paid ? "  $action.Path = 'powershell.exe'; $action.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"' + $dir + '\\lease.ps1\"'"
      : "  $action.Path = 'cmd.exe'; $action.Arguments = '/s /c \"\"' + $dir + '\\run.cmd\"\"'",
    '  foreach ($logon in 2, 3) {   # S4U, then the open session', '    try {',
    '      $made = $root.RegisterTaskDefinition($name, $task, 6, [Security.Principal.WindowsIdentity]::GetCurrent().Name, $null, $logon)', '      [void]$made.Run($null)',
    "      for ($i = 0; $i -lt 40; $i++) { if (Test-Path -LiteralPath \"$dir\\running\") { 'STARTED'; exit 0 }; Start-Sleep -Milliseconds 250 }",
    '    } catch { $why = $_.Exception.Message }', '  }', '  New-Item -Type File "$dir\\cancelled" -Force | Out-Null', '  $root.DeleteTask($name, 0)', '} catch { if (!$why) { $why = $_.Exception.Message } }',
    "'NOT_STARTED ' + $why", 'exit 1', ''];
}
const HOST = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,252}$/;   // user@host or a host alias; never starts with "-" (an ssh option)
const MAX_TAIL = 8000;
const MAX_METRICS_BYTES = 64 * 1024 * 1024;   // a finished run is not thrown away for logging every step; curves are thinned below
const MAX_POINTS = 240;   // points kept per curve (enough for a chart; long runs are thinned evenly)

function clean(text, limit, what, { allowEmpty = false } = {}) {
  if (text === undefined || text === null) text = '';
  if (typeof text !== 'string') throw new MachineError(what + '必须是文字');
  const value = text.trim();
  if (!value && !allowEmpty) throw new MachineError(what + '不能是空的');
  if (value.length > limit) throw new MachineError(what + '太长了');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new MachineError(what + '里不能有换行或控制字符');
  return value;
}

// One machine as the user set it up: { id, name, kind, host, port, os, folder, paid }.
function normalize(input) {
  if (!input || typeof input !== 'object') throw new MachineError('训练机写得不对');
  const kind = input.kind === 'ssh' ? 'ssh' : input.kind === 'local' ? 'local' : null;
  if (!kind) throw new MachineError('训练机只能是「这台电脑」或「用 SSH 连的电脑」');
  const name = clean(input.name, 30, '训练机的名字');
  const out = { id: typeof input.id === 'string' && /^m-[0-9a-f]{12}$/.test(input.id) ? input.id : 'm-' + crypto.randomBytes(6).toString('hex'),
    name, kind, host: null, port: null, os: null, folder: '', paid: input.paid === true };
  if (kind === 'ssh') {
    const host = clean(input.host, 253, '地址');
    if (!HOST.test(host)) throw new MachineError('地址只能写成 用户名@机器名 或 机器名（Tailscale 的机器名也行）');
    out.host = host;
    if (input.port !== undefined && input.port !== null && input.port !== '') {
      const port = Number(input.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MachineError('端口不对');
      out.port = port;
    }
    if (input.key === true) out.key = true;
    out.os = input.os === 'windows' ? 'windows' : 'unix';
    out.folder = clean(input.folder, 400, '训练项目在那台电脑上的文件夹');
  } else {
    out.os = process.platform === 'win32' ? 'windows' : 'unix';
    out.folder = clean(input.folder, 400, '文件夹', { allowEmpty: true });
    if (out.folder && !path.isAbsolute(out.folder)) throw new MachineError('文件夹要写完整路径');
  }
  if (out.os === 'windows' && /["'%^&|<>!]/.test(out.folder)) throw new MachineError('文件夹路径里不能有 " \' % ^ & | < > ! 这些符号');
  if (out.paid) {   // a rented machine: its price (yuan an hour, may be unknown) and the cap after which a run is stopped
    const price = input.price === undefined || input.price === null || input.price === '' ? null : Number(input.price);
    if (price !== null && (!Number.isFinite(price) || price < 0 || price > 10000)) throw new MachineError('每小时的价格不对');
    const cap = Number(input.maxHours === undefined || input.maxHours === '' ? 8 : input.maxHours);
    if (!Number.isFinite(cap) || cap <= 0 || cap > 240) throw new MachineError('一轮最多跑几小时要在 0～240 之间');
    out.price = price;
    out.maxHours = cap;
  }
  out.platform = cloud.managed(input) ? input.platform : input.platform === 'slurm' ? 'slurm' : 'none';
  if (cloud.managed(out)) {
    if (kind !== 'ssh' || !out.paid) throw new MachineError('云平台需要付费 SSH 实例');
    try { cloud.driver(input); } catch (e) { throw new MachineError(e.message); }
    out.instance = input.instance;
  }
  if (out.platform === 'slurm') {
    if (kind !== 'ssh' || out.os === 'windows') throw new MachineError('Slurm 集群需要使用 Linux/Unix SSH 连接');
    const safeOpt = (v, re, msg) => {
      if (v === undefined || v === null || v === '') return null;
      const s = clean(String(v), 60, msg);
      if (!re.test(s)) throw new MachineError(msg + '格式不对');
      return s;
    };
    out.slurm = {
      partition: safeOpt(input.slurm?.partition ?? input.slurmPartition, /^[A-Za-z0-9._-]+$/, 'Slurm 分区'),
      gpus: safeOpt(input.slurm?.gpus ?? input.slurmGpus, /^[A-Za-z0-9:_-]+$/, 'Slurm GPU 申请'),
      time: safeOpt(input.slurm?.time ?? input.slurmTime, /^(?:\d+-)?\d{1,2}:\d{2}(?::\d{2})?$/, 'Slurm 时长上限'),
      account: safeOpt(input.slurm?.account ?? input.slurmAccount, /^[A-Za-z0-9._-]+$/, 'Slurm 账户'),
    };
  }
  if (input.autoEarlyStop === true) out.autoEarlyStop = true;
  out.idleMinutes=input.idleMinutes??10;
  if(!Number.isInteger(out.idleMinutes) || out.idleMinutes<1 || out.idleMinutes>1440) throw new MachineError('自动关机等待时间应为 1 到 1440 分钟');
  if(input.machineHours!=null) {if(!Number.isFinite(input.machineHours)||input.machineHours<=0)throw new MachineError('整机时长上限无效');out.machineHours=input.machineHours;}
  return out;
}

// The command line run on the machine, in its folder: the user's command exactly as confirmed, after a cd into the folder.
function remoteLine(machine, command) {
  const folder = machine.folder;
  if (machine.os === 'windows') return 'cd /d "' + folder.replace(/\//g, '\\') + '" && ' + command;
  return "cd '" + folder.replace(/'/g, "'\\''") + "' && " + command;
}

// The key the app made for servers the person logged in to with a password once (ssh-setup.js); a machine marked `key` is reached with it.
let ownKey = null;
function useKey(file) { ownKey = file; }
const keyArgs = machine => (machine.key && ownKey ? ['-i', ownKey] : []);
function sshArgs(machine) {
  const args = ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6', '-o', 'ConnectTimeout=20', ...keyArgs(machine)];
  if (machine.port) args.push('-p', String(machine.port));
  return args;
}
function scpArgs(machine) {
  const args = ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', ...keyArgs(machine)];
  if (machine.port) args.push('-P', String(machine.port));
  return args;
}
// A path on the machine for scp: forward slashes (Windows' OpenSSH takes C:/x/y).
function remotePath(machine, rel) {
  const base = machine.folder.replace(/\\/g, '/').replace(/\/+$/, '');
  return machine.host + ':' + (rel ? base + '/' + rel : base);
}

function safeRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 400) throw new MachineError('文件路径不对');
  const parts = rel.split('/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || parts.some(p => !p || p === '.' || p === '..' || /[\u0000-\u001f\\:*?"<>|]/.test(p))) {
    throw new MachineError('文件路径不对：' + rel.slice(0, 80));
  }
  return parts;
}

// Thin a curve to at most MAX_POINTS points, keeping the first and the last.
function thin(points) {
  if (points.length <= MAX_POINTS) return points;
  const out = [];
  const step = (points.length - 1) / (MAX_POINTS - 1);
  for (let i = 0; i < MAX_POINTS; i++) out.push(points[Math.round(i * step)]);
  return out;
}

// How the experiment was set up, as the evaluation script itself states it: {key: value} or {key: {value, label, unit}}. The
// paper cites these numbers ({{F}} 设定 facts) in its method section — features, folds, trees, alpha, versions — instead of
// writing them by hand, which the evidence gate refuses. A number or a short text; anything else is dropped.
const SETTINGS_MAX = 30;
function readSettings(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const plain = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f{}\[\]$\\]|https?:/i.test(v) ? v.trim() : null;
  const out = {};
  for (const [k, entry] of Object.entries(raw).slice(0, SETTINGS_MAX)) {
    if (!/^[A-Za-z][A-Za-z0-9_.\-]{0,59}$/.test(k)) continue;
    const e = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : { value: entry };
    const value = typeof e.value === 'number' ? (Number.isFinite(e.value) ? e.value : null) : plain(e.value, 60);
    if (value == null) continue;
    out[k] = { value, ...(plain(e.label, 40) ? { label: plain(e.label, 40) } : {}), ...(plain(e.unit, 12) ? { unit: plain(e.unit, 12) } : {}) };
  }
  return Object.keys(out).length ? out : null;
}
// What the evaluation script calls each metric, for readers of the paper: {key: {label, unit}}, only for metrics it reported.
function readLabels(raw, metrics) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const plain = (v, max) => typeof v === 'string' && v.trim() && v.length <= max && !/[\u0000-\u001f\u007f{}\[\]$\\]|https?:/i.test(v) ? v.trim() : null;
  const out = {};
  for (const [k, entry] of Object.entries(raw).slice(0, 60)) {
    if (!Object.hasOwn(metrics, k)) continue;
    const e = typeof entry === 'string' ? { label: entry } : entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
    const label = plain(e.label, 40);
    if (label) out[k] = { label, ...(plain(e.unit, 12) ? { unit: plain(e.unit, 12) } : {}) };
  }
  return Object.keys(out).length ? out : null;
}

// The metrics file the evaluation script writes: {"metrics": {key: number}, "curves": {name: [[step, value, optionalUnixMs], ...]}}. Anything else
// in it is dropped; numbers only.
function readMetrics(text) {
  let raw;
  // Python writes a diverged value as NaN, which JSON has no word for: it becomes "no number" (never passes), not a lost run
  const plain = String(text).replace(/^\uFEFF/, '').replace(/([[:,]\s*)(?:NaN|-?Infinity)(?=\s*[,\]}])/g, '$1null');
  try { raw = JSON.parse(plain); } catch { throw new MachineError(METRICS_FILE + ' 不是正确的 JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MachineError(METRICS_FILE + ' 的格式不对');
  const key = k => typeof k === 'string' && /^[A-Za-z0-9_.\-/]{1,60}$/.test(k);
  const metrics = {};
  for (const [k, v] of Object.entries(raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {}).slice(0, 60)) {
    if (key(k) && typeof v === 'number' && Number.isFinite(v)) metrics[k] = v;
  }
  const curves = {}, curveTimes = {}, curveSeeds = {};
  const seedCurves = require('./curve-seeds');
  for (const [k, written] of Object.entries(raw.curves && typeof raw.curves === 'object' ? raw.curves : {}).slice(0, 12)) {
    const v = seedCurves.onlySeed(written) || written;
    // one list per seed ({"0": [[step, value], ...], "1": [...]}): kept per seed, and their mean as the curve
    const bySeed = key(k) ? seedCurves.perSeed(v) : null;
    if (bySeed) { curveSeeds[k] = bySeed; curves[k] = seedCurves.meanCurve(bySeed); continue; }
    if (!key(k) || !Array.isArray(v)) continue;
    const points = thin(v.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
    if (!points.length) continue;
    // Preserve the two-number scientific series used by evidence checks and paper figures.
    curves[k] = points.map(([x, y]) => [x, y]);
    const times = points.map(([, , at]) => Number.isSafeInteger(at) && at >= 1e12 && at < 1e13 ? at : null);
    if (times.some(Boolean)) curveTimes[k] = times;
  }
  const replicates = {};
  const samples = raw.replicates ?? raw.samples ?? raw.trials;
  if (Array.isArray(samples) && samples.some(row => row && (row.entityId ?? row.subjectId ?? row.biologicalReplicate) != null)) {
    const keys = new Set(samples.flatMap(row => Object.keys(row?.metrics || row || {}))
      .filter(k => key(k) && !['entityId', 'biologicalReplicate', 'subjectId', 'seed'].includes(k)));
    for (const k of [...keys].slice(0, 60)) {
      const summary = require('./research-protocol').aggregateReplicates(samples, k);
      if (summary.independentN) {
        replicates[k] = summary;
        metrics[k] = summary.mean;
      }
    }
  }
  // One run that trains several seeds itself writes a row per seed: {"runs": [{"seed": 0, "metrics": {...}}, ...]} (also under seeds,
  // replicates or samples when the rows name no entity). Each row is one independent seed (2026-12-11 实测: 5 seeds in one run
  // were counted as 0 seeds). A threshold key missing at the top level takes the mean over the seeds.
  const seedRuns = [];
  const entityRows = Array.isArray(samples) && samples.some(row => row && (row.entityId ?? row.subjectId ?? row.biologicalReplicate) != null);
  const perSeed = raw.runs ?? raw.seeds ?? (entityRows ? null : raw.replicates ?? raw.samples);
  if (Array.isArray(perSeed)) {
    // A row may also name its group ({"group": "tuned", "seed": 0, ...}): the same seed in two groups is one seed with both groups'
    // numbers, each under "<group>_<metric>" (3rd CartPole run: five seeds per group, the second group's rows were dropped).
    const bySeed = new Map();
    for (const row of perSeed.slice(0, 160)) {
      if (!row || typeof row !== 'object' || !Number.isSafeInteger(row.seed)) continue;
      const group = typeof row.group === 'string' && /^[A-Za-z0-9_.-]{1,30}$/.test(row.group) ? row.group : null;
      if (!group && bySeed.has(row.seed)) continue;
      const source = row.metrics && typeof row.metrics === 'object' ? row.metrics : row;
      const m = bySeed.get(row.seed) || {};
      for (const [k, v] of Object.entries(source).slice(0, 60)) {
        if (k === 'seed' || !key(k) || typeof v !== 'number' || !Number.isFinite(v)) continue;
        const name = group && !k.startsWith(group + '_') ? group + '_' + k : k;
        if (key(name) && !(name in m)) m[name] = v;
      }
      if (Object.keys(m).length && bySeed.size < 40) bySeed.set(row.seed, m);
      // a row's own training curves ({"seed": 0, "curves": {"train_return": [[step, value], ...]}}), under "<group>_<name>" like its numbers
      if (row.curves && typeof row.curves === 'object' && !Array.isArray(row.curves))
        for (const [ck, cv] of Object.entries(row.curves).slice(0, 12)) {
          const name = group && !ck.startsWith(group + '_') ? group + '_' + ck : ck, pts = seedCurves.clean(cv);
          if (!key(name) || !pts.length || (!curveSeeds[name] && Object.keys(curveSeeds).length >= 12)) continue;
          const slot = (curveSeeds[name] ??= {});
          if (Object.keys(slot).length < seedCurves.MAX_SEEDS && !slot[row.seed]) slot[row.seed] = pts;
        }
    }
    for (const [name, bySeed] of Object.entries(curveSeeds)) {
      if (Object.keys(bySeed).length < 2) { if (!curves[name]) curves[name] = Object.values(bySeed)[0]; delete curveSeeds[name]; continue; }
      if (!curves[name]) curves[name] = seedCurves.meanCurve(bySeed);
    }
    for (const [seed, m] of bySeed) seedRuns.push({ seed, metrics: m });
    for (const k of new Set(seedRuns.flatMap(r => Object.keys(r.metrics)))) {
      const values = seedRuns.map(r => r.metrics[k]).filter(Number.isFinite);
      if (!(k in metrics) && values.length === seedRuns.length) metrics[k] = values.reduce((a, b) => a + b, 0) / values.length;
    }
  }
  // The seeds a script lists ("seeds": [...], or in settings, also as {"value": [...]} like every other setting).
  const seedList = v => Array.isArray(v) && v.length && v.every(Number.isSafeInteger) ? v : null;
  const listed = [raw.seeds, raw.seed_list, raw.settings?.seeds, raw.settings?.seeds?.value].map(seedList).find(Boolean);
  // Per-seed numbers as tables (3rd CartPole run): "per_seed_eval_mean": {"default": {"42": 498.2, ...}, "tuned": {...}}, or a group's
  // list in the order of the listed seeds, or one table with no groups. Each becomes one row per seed, under "<group>_<metric>".
  if (seedRuns.length < 2) {
    const tables = [raw, raw.metrics].flatMap(o => o && typeof o === 'object' && !Array.isArray(o)
      ? Object.entries(o).filter(([k, v]) => /^per_seed_[A-Za-z0-9_.-]{1,50}$/.test(k) && v && typeof v === 'object') : []).slice(0, 12);
    const bySeed = new Map();
    const seedOf = s => { const n = Number(String(s).replace(/^seed[_-]?/i, '')); return Number.isSafeInteger(n) ? n : null; };
    // a list entry may itself name its seed: [{"seed": 42, "value": 498.2}] (also "mean", or the metric's own name)
    const entry = (v, metric) => v && typeof v === 'object' && !Array.isArray(v) ? [seedOf(v.seed), [v.value, v.mean, v[metric], v.eval_mean, v.return].find(x => typeof x === 'number')] : null;
    const pairs = (t, metric) => Array.isArray(t)
      ? (t.length && t.every(v => entry(v, metric)?.[0] != null) ? t.map(v => entry(v, metric)) : listed && t.length === listed.length ? t.map((v, i) => [listed[i], v]) : [])
      : Object.entries(t).map(([s, v]) => [seedOf(s), v]);
    for (const [name, table] of tables) {
      const metric = name.slice('per_seed_'.length);
      const flat = Array.isArray(table) || Object.values(table).every(v => typeof v === 'number');
      for (const [group, t] of flat ? [[null, table]] : Object.entries(table).slice(0, 12)) {
        if (!t || typeof t !== 'object' || (group !== null && !/^[A-Za-z0-9_.-]{1,30}$/.test(group))) continue;
        const k = group ? group + '_' + metric : metric;
        if (!key(k)) continue;
        for (const [seed, v] of pairs(t, metric)) {
          if (seed === null || typeof v !== 'number' || !Number.isFinite(v)) continue;
          if (!bySeed.has(seed)) { if (bySeed.size >= 40) continue; bySeed.set(seed, {}); }
          bySeed.get(seed)[k] = v;
        }
      }
    }
    if (bySeed.size >= 2) {
      seedRuns.length = 0;
      for (const [seed, m] of [...bySeed].sort((a, b) => a[0] - b[0])) seedRuns.push({ seed, metrics: m });
      for (const k of new Set(seedRuns.flatMap(r => Object.keys(r.metrics)))) {
        const values = seedRuns.map(r => r.metrics[k]).filter(Number.isFinite);
        if (!(k in metrics) && values.length === seedRuns.length) metrics[k] = values.reduce((a, b) => a + b, 0) / values.length;
      }
    }
  }
  if (!Object.keys(metrics).length && !Object.keys(curves).length && !Array.isArray(raw.trials)) throw new MachineError(METRICS_FILE + ' 里没有指标数据');
  const seed = Number.isFinite(raw.seed) ? raw.seed : null;   // kept for the round's record, when the script says it
  // Numbers already summed up over several seeds ({"seeds": [0,1,2,3,4], "metrics": {"default_min_seed_return": ...}}): the seeds
  // still count as independent runs even though their own values were not written (3rd CartPole run: five seeds per group read
  // as one, and the statistics asked for more seeds).
  const seedsDeclared = listed && seedRuns.length < 2 ? [...new Set(listed)].slice(0, 40) : [];
  const assets = {};
  for (const [key, suffix] of [['checkpoint', /\.(pt|pth|ckpt|safetensors|onnx)$/i], ['config', /\.(ya?ml|toml|json)$/i]]) {
    if (typeof raw[key] === 'string' && safeInventoryPath(raw[key]) && suffix.test(raw[key])) assets[key] = raw[key];
  }
  const settings = readSettings(raw.settings);
  // a metric the script did not name gets a readable name when every part of its key is a known word (metric-names.js)
  const named = readLabels(raw.labels, metrics) || {};
  for (const k of Object.keys(metrics)) if (!named[k]) { const label = require('./metric-names').readableName(k); if (label) named[k] = { label }; }
  const labels = Object.keys(named).length ? named : null;
  const figures = require('./research-figures').read(raw.figures);   // 曲线以外的图（比高低、对错、参数……），写错的那张不要
  const precision = Object.fromEntries(Object.keys(metrics).filter(k => Number.isFinite(raw.precision?.[k]) && raw.precision[k] > 0).map(k => [k,raw.precision[k]]));
  return { metrics, curves, ...(Object.keys(curveTimes).length ? { curveTimes } : {}), ...(Object.keys(curveSeeds).length ? { curveSeeds } : {}), seed, ...assets, ...(settings ? { settings } : {}), ...(labels ? { labels } : {}),
    ...(Object.hasOwn(raw, 'controls') ? { controls: raw.controls } : {}),
    ...(Object.keys(replicates).length ? { replicates } : {}), ...(seedRuns.length > 1 ? { seedRuns } : {}), ...(figures.length ? { figures } : {}),
    ...(seedsDeclared.length > 1 ? { seedsDeclared } : {}),
    ...(raw.splits == null ? {} : { splits: require('./research-method').splitAudit(raw.splits) }),
    ...(Object.keys(precision).length ? {precision} : {}), ...(['D','S'].includes(raw.mode) ? {mode:raw.mode} : {}), ...(Array.isArray(raw.trials) ? {trials:raw.trials.slice(0,160)} : {}) };
}

class MachineStore {
  constructor(file) {
    this.file = file;
    this.items = []; this.runtime={}; this.devices={}; this.ledger=new (require('./training-slots').SlotLedger)(this);
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.runtime=raw.runtime || {}; this.devices=raw.devices || {};
      if (Array.isArray(raw.machines)) this.items = raw.machines.map(m => { try { return normalize(m); } catch { return null; } }).filter(Boolean);
    } catch { /* none yet */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, { machines: this.items, runtime:this.runtime, devices:this.devices }, 1);
  }
  list() { return this.items.map(m => this.get(m.id)); }
  get(id) { const m = this.items.find(x => x.id === id); return m ? this.ledger.view({...m,...this.devices[id],...(cloud.managed(m)?{tokenSaved:this.savedToken?.(id,m)===true}:{})}) : null; }
  put(input) {
    const m = normalize(input);
    const at = this.items.findIndex(x => x.id === m.id);
    if (at >= 0) this.items[at] = m; else this.items.push(m);
    if (this.items.length > 20) throw new MachineError('训练机最多 20 台');
    this.save();
    return { ...m };
  }
  setSlots(id,slots) {
    const m=this.get(id);if(!m)throw Error('找不到训练机');
    if(m.queue.length || m.slots.some(s=>s.busy)) throw Error('请等这台机器上的实验结束后再改槽位');
    const gpus=this.discovered?.get(id) || this.devices[id]?.gpus;
    if(!gpus)throw Error('请先检查训练机的显卡');
    this.devices[id]={gpus,slots:require('./training-slots').configure(gpus,slots)};this.save();return this.get(id);
  }
  remove(id) { this.items = this.items.filter(x => x.id !== id); delete this.devices[id]; this.save(); }
}

// Runs programs; injectable so tests need no ssh. spawnFn(file, args, options) -> ChildProcess-like.
class Machines {
  constructor({ spawnFn = spawn, platform = process.platform, store } = {}) {
    this.store=store;
    this.spawnFn = spawnFn;
    this.platform = platform;
    this.busy = new Map();   // machine id -> request id running on it
    this.children = new Set();
    this.leaving = false;
  }

  // The app is closing. From here on nothing is answered any more, so whoever is watching a training keeps its books as they are and the
  // next start picks them up; the programs started here end. What was started in the background on a server goes on there.
  leave() {
    this.leaving = true;
    for (const child of this.children) this._end(child);
  }
  _end(child) {
    try { if (this.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { try { child.kill(); } catch { /* gone */ } }
  }
  _whileOpen(value) { return this.leaving ? new Promise(() => {}) : value; }

  // Ends a training on this computer for good: told to stop, then forced.
  async endLocal(machine, job, { grace = 2500 } = {}) {
    let pid = job.pid;
    try { pid = Number(fs.readFileSync(path.join(job.folder, ...job.dir.split('/'), 'pid'), 'utf8')) || pid; } catch { /* it had not written it yet */ }
    if (machine.os === 'windows') {
      fs.writeFileSync(path.join(job.folder, ...job.dir.split('/'), 'cancelled'), '');
      if (pid) await new Promise(done => this.spawnFn('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' }).once('close', done).once('error', done));
      return;
    }
    await this._cancel(machine, job);
    if (!(pid > 1)) return;
    const lives = () => { try { process.kill(-pid, 0); return true; } catch { return false; } };
    for (const end = Date.now() + grace; lives() && Date.now() < end;) await new Promise(done => setTimeout(done, 50));
    if (lives()) try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
  }

  // Run one program; resolves {code, tail}; rejects only when it could not start or was cancelled.
  exec(file, args, { cwd, shell = false, signal = null, onOutput = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnFn(file, args, { cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: this.platform !== 'win32' });
      } catch (error) { reject(new MachineError('没能启动：' + error.message)); return; }
      this.children.add(child);
      let kept = Buffer.alloc(0), cut = false;
      const add = chunk => {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        kept = Buffer.concat([kept, b]);
        if (kept.length > MAX_TAIL * 4) { kept = kept.subarray(-MAX_TAIL * 4); cut = true; }
        onOutput(String(chunk));
      };
      const tail = () => {
        let from = 0;
        while (cut && from < 3 && (kept[from] & 0xc0) === 0x80) from++;   // not from the middle of a character
        return decodeText(kept.subarray(from)).slice(-MAX_TAIL);
      };
      if (child.stdout) child.stdout.on('data', add);
      if (child.stderr) child.stderr.on('data', add);
      let done = false;
      const abort = () => {
        if (!done) this._end(child);
      };
      if (signal) { if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }
      child.on('error', error => { this.children.delete(child); if (done || this.leaving) return; done = true; reject(new MachineError(error.code === 'ENOENT' ? '这台电脑上没有找到 ' + file + '（要先装好 OpenSSH）' : error.message)); });
      child.on('close', code => {
        this.children.delete(child);
        if (done || this.leaving) return;
        done = true;
        if (signal && signal.aborted) { const e = new MachineError('已停止'); e.aborted = true; reject(e); return; }
        resolve({ code: code === null ? -1 : code, tail: tail() });
      });
    });
  }

  // ---- background jobs (断点续跑) ------------------------------------------------------------------------------------------
  // The scripts of one job: train, then (only if it ended well) eval; each writes its exit code; at the end a "done" mark. The last
  // round's metrics file is removed first, so a run that writes none is noticed.
  scripts(machine, token, commands, folder, { seed = null, datasets = [] } = {}) {
    if (!/^[a-z0-9-]{6,60}$/.test(token)) throw new MachineError('任务编号不对');
    const dir = JOB_DIR + '/' + token;
    const sets = datasetPaths(datasets);
    const validSeed = Number.isInteger(seed) && seed >= 0 && seed <= 2147483647 ? seed : null;
    if (machine.os === 'windows') {
      const win = folder.replace(/\//g, '\\');
      const d = '.super-agent-run\\' + token;
      const lines = ['@echo off', 'chcp 65001 >nul', 'cd /d "' + win + '" || exit /b 1', 'if exist "' + d + '\\cancelled" exit /b', 'mkdir "' + d + '\\running" 2>nul || exit /b 0',
        'call :job 9> "' + d + '\\alive"', 'exit /b', ':job',   // held open for as long as anything of the job runs: how status tells
        'if exist ' + METRICS_FILE + ' del /q ' + METRICS_FILE];
      lines.push('set "PYTHONIOENCODING=utf-8"');   // a progress bar or an emoji must not end a training on a Chinese Windows
      if(machine.sourceFolder)lines.push('set "SUPER_AGENT_PROJECT_ROOT='+machine.sourceFolder+'"');
      if (validSeed !== null) lines.push('set "SUPER_AGENT_SEED=' + validSeed + '"');
      for(const [key,value] of Object.entries(require('./training-slots').environment(machine.assigned,machine.gpus || []))) lines.push('set "'+key+'='+value+'"');
      lines.push(...windowsSnapshot(d, sets));
      for (const c of commands) {
        lines.push(inBatch(c.command) + ' > "' + d + '\\' + c.name + '.log" 2>&1', 'set c=%errorlevel%', '> "' + d + '\\' + c.name + '.exit" echo %c%',
          ...(machine.assigned?.gpu!=null?['findstr /i /l /c:"CUDA out of memory" /c:"OutOfMemoryError" "'+d+'\\'+c.name+'.log" >nul && (echo '+c.name+'> "'+d+'\\oom" & goto end)']:[]),
          'if not "%c%"=="0" goto end');
      }
      lines.push(':end', machine.paid ? 'exit /b' : 'echo done> "' + d + '\\done"', '');
      const status = ["Set-Location -LiteralPath '" + win + '\\' + d + "'",
        "foreach ($n in " + commands.map(c => "'" + c.name + "'").join(',') + ") { if (Test-Path \"$n.exit\") { 'EXIT ' + $n + ' ' + (Get-Content \"$n.exit\" -Raw).Trim() } }",
        "if (Test-Path expired) { 'EXPIRED' }", "if (Test-Path elapsed) { 'ELAPSED ' + (Get-Content elapsed -Raw).Trim() }",
        "if (Test-Path done) { 'DONE' }", "if (Test-Path oom) { 'OOM ' + (Get-Content oom -Raw).Trim() }",
        "foreach ($n in " + [...commands].reverse().map(c => "'" + c.name + "'").join(',') + ") { if (Test-Path \"$n.log\") { '---LOG'; " + readTail('(Resolve-Path "$n.log").ProviderPath', 6000) + "; break } }", ''];
      const files = [{ path: dir + '/run.cmd', data: Buffer.from(lines.join('\r\n')) }, { path: dir + '/status.ps1', data: ps1(status) }];
      if (machine.kind === 'ssh') files.push({ path: dir + '/begin.ps1', data: ps1(beginTask(token, win, win + '\\' + d, machine.paid)) });
      if (machine.paid) {
        const lease = [
          "$ErrorActionPreference = 'Stop'",
          "Set-Location -LiteralPath '" + win + "'",
          "$job = '" + d + "'",
          "if (Test-Path \"$job\\done\") { exit }",
          'try { New-Item -Type Directory "$job\\lease" -ErrorAction Stop | Out-Null } catch { exit }',
          '$clock = [Diagnostics.Stopwatch]::StartNew()',
          'try {',
          "  $process = Start-Process cmd.exe -ArgumentList '/d /c " + d + "\\run.cmd' -PassThru -WindowStyle Hidden",
          '  if (!$process.WaitForExit(' + Math.ceil(machine.maxHours * 3600000) + ')) {',
          '    taskkill /T /F /PID $process.Id | Out-Null',
          '    New-Item -Type File "$job\\expired" -Force | Out-Null',
          '  }',
          '} finally {',
          '  $clock.ElapsedMilliseconds | Set-Content "$job\\elapsed"',
          '  New-Item -Type File "$job\\done" -Force | Out-Null',
          '}', '',
        ];
        files.push({ path: dir + '/lease.ps1', data: ps1(lease) });
      }
      return { dir, files };
    }
    const q = v => "'" + v.replace(/'/g, "'\\''") + "'";
    const lines = ['#!/bin/sh', 'cd ' + q(folder) + ' || exit 1', 'echo $$ > ' + dir + '/pid', '[ ! -f ' + dir + '/cancelled ] || exit 0', 'rm -f ' + METRICS_FILE];
    if(machine.sourceFolder)lines.push('export SUPER_AGENT_PROJECT_ROOT='+q(machine.sourceFolder));
    if (validSeed !== null) lines.push('export SUPER_AGENT_SEED=' + q(String(validSeed)));
    for(const [key,value] of Object.entries(require('./training-slots').environment(machine.assigned,machine.gpus || []))) lines.push('export '+key+'='+q(value));
    lines.push(...shellSnapshot(dir, sets, q));
    for (const c of commands) {
      lines.push('( ' + c.command + ' ) > ' + dir + '/' + c.name + '.log 2>&1', 'c=$?', 'echo $c > ' + dir + '/' + c.name + '.exit',
        ...(machine.assigned?.gpu!=null?['if LC_ALL=C grep -Eiq "CUDA out of memory|OutOfMemoryError" '+dir+'/'+c.name+'.log; then echo '+c.name+' > '+dir+'/oom; '+(machine.paid?'':'echo done > '+dir+'/done; ')+'exit 0; fi']:[]),
        'if [ $c -ne 0 ]; then ' + (machine.paid ? '' : 'echo done > ' + dir + '/done; ') + 'exit 0; fi');
    }
    lines.push(machine.paid ? 'exit 0' : 'echo done > ' + dir + '/done', '');
    const status = ['cd ' + q(folder + '/' + dir) + ' || exit 0', 'for n in ' + commands.map(c => c.name).join(' ') + '; do [ -f $n.exit ] && echo "EXIT $n $(cat $n.exit)"; done',
      '[ -f oom ] && echo "OOM $(cat oom)"', '[ -f expired ] && echo EXPIRED', '[ -f lease-error ] && echo LEASE_ERROR', '[ -f elapsed ] && echo "ELAPSED $(cat elapsed)"', '[ -f done ] && echo DONE', 'for n in ' + [...commands].reverse().map(c => c.name).join(' ') + '; do if [ -f $n.log ]; then echo ---LOG; tail -n 40 $n.log | tail -c 4000; break; fi; done', 'exit 0', ''];
    const files = [{ path: dir + '/run.sh', data: Buffer.from(lines.join('\n')) }, { path: dir + '/status.sh', data: Buffer.from(status.join('\n')) }];
    if (machine.paid) {
      const lease = ['#!/bin/sh', 'cd ' + q(folder) + ' || exit 1', 'mkdir ' + dir + '/lease 2>/dev/null || exit 0',
        'if command -v python3 >/dev/null 2>&1; then python=python3; else python=python; fi',
        '"$python" ' + dir + '/training-lease.py ' + (machine.maxHours * 3600) + ' 2>' + dir + '/lease.log',
        'if [ ! -f ' + dir + '/done ]; then echo error > ' + dir + '/lease-error; echo done > ' + dir + '/done; fi', ''];
      files.push({ path: dir + '/lease.sh', data: Buffer.from(lease.join('\n')) },
        { path: dir + '/training-lease.py', data: fs.readFileSync(path.join(__dirname, 'training-lease.py')) });
    }
    return { dir, files };
  }

  // Start a job: commands [{name: 'train'|'eval', command}] as the user confirmed them. Returns the job {token, folder}.
  async start(machine, options) {
    await this._whileOpen();
    return this._whileOpen(await this._start(machine, options));
  }
  async _start(machine, { token, commands, workCopy, signal, seed = null, datasets = [] } = {}) {
    signal?.throwIfAborted();
    for (const c of commands) if (typeof c.command !== 'string' || !c.command.trim() || /[\r\n]/.test(c.command)) throw new MachineError('还没有确认要跑的命令，或命令里有换行');
    if (machine.kind === 'local') {
      const folder = machine.folder || workCopy;
      if (!folder || !fs.existsSync(folder)) throw new MachineError('训练文件夹不存在：' + folder);
      const { dir, files } = this.scripts(machine, token, commands, folder, { seed, datasets });
      for (const f of files) { const t = path.join(folder, ...f.path.split('/')); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, f.data, { mode: 0o700 }); }
      const script = path.join(folder, ...dir.split('/'), machine.os === 'windows' ? (machine.paid ? 'lease.ps1' : 'run.cmd') : (machine.paid ? 'lease.sh' : 'run.sh'));
      const child = machine.os === 'windows'
        ? this.spawnFn(machine.paid ? 'powershell.exe' : 'cmd.exe', machine.paid ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script] : ['/d', '/c', script], { cwd: folder, detached: true, stdio: 'ignore', windowsHide: true })
        : this.spawnFn('sh', [script], { cwd: folder, detached: true, stdio: 'ignore' });
      if (child && child.unref) child.unref();
      if (child && child.on) child.on('error', () => {});
      return { token, folder, dir, pid: child && child.pid ? child.pid : null };
    }
    const { dir, files } = this.scripts(machine, token, commands, machine.folder, { seed, datasets });
    if (machine.platform === 'slurm') {
      const innerScript = dir + (machine.paid ? '/lease.sh' : '/run.sh');
      files.push({ path: dir + '/submit.slurm', data: Buffer.from(buildSlurmScript(machine, dir, innerScript, token)) });
    }
    await this.send(machine, files, { signal });
    signal?.throwIfAborted();
    // From this point an interrupted SSH call may already have started the job.
    // Cancelling the upload above, in contrast, cannot have launched anything.
    const launch = async (line, retry = false) => {
      const go = () => this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, line)], { signal });
      let result;
      try { result = retry ? await heard(go) : await go(); }
      catch (error) {
        if (signal?.aborted) throw Object.assign(new MachineError('启动回执丢失，请核对训练机'), { unreachable: true, aborted: true });
        throw error;
      }
      if (result.code === 255) throw Object.assign(new MachineError('启动回执丢失，请核对训练机'), { unreachable: true });
      return result;
    };
    if (machine.platform === 'slurm') {
      const r = await launch('sbatch --parsable ' + dir + '/submit.slurm');
      const slurmId = String(r.tail || '').trim().split(';')[0].trim();
      if (r.code !== 0 || !/^\d+$/.test(slurmId)) throw new MachineError('Slurm 队列提交失败：' + sshWords(r.tail));
      return { token, folder: machine.folder, dir, slurmId };
    }
    const script = dir + (machine.paid ? '/lease.sh' : '/run.sh');
    const begin = machine.os === 'windows'
      ? 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .super-agent-run\\' + token + '\\begin.ps1'
      // the braces keep `cd … &&` out of the background part: a shell left holding the connection would make this wait until the job ends
      : '{ (if command -v setsid >/dev/null 2>&1; then exec setsid nohup sh ' + script + '; else exec nohup sh ' + script + '; fi) >/dev/null 2>&1 </dev/null & }';
    const r = await launch(begin, machine.os === 'windows');   // a second begin.ps1 finds the job running and leaves it be
    if (/^NOT_STARTED/m.test(r.tail)) throw new MachineError('这台 Windows 没让后台任务开跑：请在那台电脑上登录这个账号（锁屏可以），或换成管理员账号再试。' + (r.tail.match(/^NOT_STARTED (.*)$/m)?.[1] || '').trim().slice(0, 200));
    if (r.code !== 0) throw new MachineError('没能在训练机上开跑：' + sshWords(r.tail) + (r.tail.trim() ? '' : '（退出码 ' + r.code + '）'));
    return { token, folder: machine.folder, dir };
  }

  // How a job stands: {done, alive, gone, exits: {name: code}, tail}.
  async status(machine, job, options) {
    await this._whileOpen();
    return this._whileOpen(await this._status(machine, job, options));
  }
  async _status(machine, job, { signal } = {}) {
    let text;
    if (machine.kind === 'local') {
      const d = path.join(job.folder, ...job.dir.split('/'));
      const lines = [];
      for (const n of ['train', 'eval']) { const f = path.join(d, n + '.exit'); if (fs.existsSync(f)) lines.push('EXIT ' + n + ' ' + fs.readFileSync(f, 'utf8').trim()); }
      if (fs.existsSync(path.join(d, 'done'))) lines.push('DONE');
      if (fs.existsSync(path.join(d, 'expired'))) lines.push('EXPIRED');
      if (fs.existsSync(path.join(d,'oom'))) lines.push('OOM '+fs.readFileSync(path.join(d,'oom'),'utf8').trim());
      if (fs.existsSync(path.join(d, 'lease-error'))) lines.push('LEASE_ERROR');
      if (fs.existsSync(path.join(d, 'elapsed'))) lines.push('ELAPSED ' + fs.readFileSync(path.join(d, 'elapsed'), 'utf8').trim());
      if (Number.isInteger(job.pid) && job.pid > 1) lines.push(localProcessState(job.pid, this.platform));
      for (const n of ['eval', 'train']) {
        const f = path.join(d, n + '.log');
        if (!fs.existsSync(f)) continue;
        const fd = fs.openSync(f, 'r');
        try {
          const size = fs.fstatSync(fd).size, buf = Buffer.alloc(Math.min(size, MAX_TAIL));
          const bytes = fs.readSync(fd, buf, 0, buf.length, Math.max(0, size - buf.length));
          lines.push('---LOG', buf.toString('utf8', 0, bytes));
        } finally { fs.closeSync(fd); }
        break;
      }
      text = lines.join('\n');
    } else {
      const slurmCheck = machine.platform === 'slurm' && /^\d+$/.test(String(job.slurmId || ''))
        ? 'sq=$(squeue -h -j ' + job.slurmId + ' -o %T 2>/dev/null | head -n 1); if [ -n "$sq" ]; then echo "SLURM $sq"; echo ALIVE; fi; '
        : '';
      const look = machine.os === 'windows'
        ? // not running any more: its done mark tells whether it finished; without one it was cut off (a restart). A finished job's task is taken away.
          powershell("$d='.super-agent-run\\" + job.token + "'; if (Test-Path \"$d\\alive\") { try { [IO.File]::Open((Resolve-Path \"$d\\alive\").ProviderPath,'Open','ReadWrite','None').Close(); 'GONE' } catch { 'ALIVE' } }; "
          + "if (Test-Path \"$d\\done\") { try { " + SCHEDULER + "$root.DeleteTask('SuperAgent-" + job.token + "', 0) } catch {} }; . \"$d\\status.ps1\"")
        : slurmCheck + 'p=$(cat ' + job.dir + '/pid 2>/dev/null); if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then echo ALIVE; ' + (slurmCheck ? '' : 'elif [ -n "$p" ] && LC_ALL=C kill -0 "$p" 2>&1 | grep -qi "no such process"; then echo GONE; ') + 'fi; sh ' + job.dir + '/status.sh';
      const ask = () => this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, look)], { signal });
      const r = machine.os === 'windows' ? await heard(ask) : await ask();
      if (r.code !== 0) { const e = new MachineError('暂时连不上训练机：' + sshWords(r.tail)); e.unreachable = true; throw e; }
      text = r.tail;
    }
    const at = text.search(/^---LOG\r?$/m);
    const header = at < 0 ? text : text.slice(0, at);
    const exits = {};
    for (const m of header.matchAll(/^EXIT (train|eval) (-?\d+)\s*$/gm)) exits[m[1]] = Number(m[2]);
    const elapsed = header.match(/^ELAPSED (\d+)\s*$/m);
    const oom = header.match(/^OOM (train|eval)\s*$/m)?.[1];
    const slurmState = parseSlurmState(header.match(/^SLURM (\S+)\s*$/m)?.[1] || '');
    const done = /^DONE\s*$/m.test(header), alive = /^ALIVE\s*$/m.test(header);
    // gone: the job's own process is known and no longer running, yet it never wrote done. A restart or crash killed it.
    return { ...(oom ? {oom} : {}), ...(slurmState ? { slurmState } : {}), ...(!done && !alive && /^GONE\s*$/m.test(header) ? { gone: true } : {}), done, alive, expired: /^EXPIRED\s*$/m.test(header), leaseError: /^LEASE_ERROR\s*$/m.test(header),
      elapsedMs: elapsed ? Number(elapsed[1]) : null, exits, tail: at >= 0 ? text.slice(at + 6).replace(/^\r?\n/, '').slice(-MAX_TAIL) : '' };
  }

  // Stop a job's processes (the user pressed 停, or a paid run went past its cap).
  async cancel(machine, job) {
    try {
      if (machine.kind === 'local') await this.endLocal(machine, job);
      else await this._cancel(machine, job);
    } catch { return 'stop_unknown'; }
    // Send only once. Recheck the same token while the process exits, with one
    // shared deadline so slow SSH probes cannot each consume a full timeout.
    const signal = AbortSignal.timeout(2000);
    for (const delay of [0, 50, 100, 200, 350]) {
      if (delay) await new Promise(done => setTimeout(done, delay));
      if (signal.aborted) break;
      try {
        const status = await this._status(machine, job, { signal });
        if (!status.unverifiable && status.status !== 'unverifiable' && (status.done || status.gone)) return 'cancelled';
      } catch { /* transient loss of contact is not proof of exit */ }
    }
    return 'stop_unknown';
  }

  async _cancel(machine, job) {
    if (machine.kind === 'local') {
      const dir = path.join(job.folder, ...job.dir.split('/'));
      if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'cancelled'), '');
      if (machine.os === 'windows') {
        if (job.pid) await this.exec('taskkill', ['/T', '/F', '/PID', String(job.pid)]).catch(() => {});
        return;
      }
      try { const pid = Number(fs.readFileSync(path.join(job.folder, ...job.dir.split('/'), 'pid'), 'utf8')); if (pid > 1) { try { process.kill(-pid, 'SIGTERM'); } catch { process.kill(pid, 'SIGTERM'); } } } catch { /* gone */ }
      return;
    }
    const slurmCancel = machine.platform === 'slurm' && /^\d+$/.test(String(job.slurmId || ''))
      ? 'scancel ' + job.slurmId + ' 2>/dev/null; '
      : '';
    const end = machine.os === 'windows'
      ? // the whole tree by hand: ending a task leaves the programs its script started
        powershell("New-Item -Type File '.super-agent-run\\" + job.token + "\\cancelled' -Force -ErrorAction SilentlyContinue | Out-Null; Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*" + job.token + "\\run.cmd*' -or $_.CommandLine -like '*" + job.token + "\\lease.ps1*' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }; "
          + "try { " + SCHEDULER + "$root.GetTask('SuperAgent-" + job.token + "').Stop(0); $root.DeleteTask('SuperAgent-" + job.token + "', 0) } catch {}")
      : slurmCancel + 'touch ' + job.dir + '/cancelled; p=$(cat ' + job.dir + '/pid 2>/dev/null); [ -n "$p" ] && (kill -TERM -- -$p 2>/dev/null || (pkill -TERM -P $p; kill -TERM $p)); true';
    const result = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, end)]);
    if (result.code !== 0) throw new MachineError('无法确认服务器上的进程是否已停止');
  }

  // Can we reach it, and is disk / GPU / Python ready before spending time or rental fees? {ok, words, health}
  async check(machine, { workCopy } = {}) {
    const parseHealth = (text, paid) => {
      const health = { diskFreeGb: null, gpu: null, python: null, warnings: [] };
      const diskM = String(text || '').match(/^DISK_KB=(\d+)/m);
      if (diskM) {
        health.diskFreeGb = Number((Number(diskM[1]) / (1024 * 1024)).toFixed(1));
        if (health.diskFreeGb < 5) health.warnings.push('磁盘剩余仅 ' + health.diskFreeGb + ' GB，训练可能写满空间');
      }
      const gpuM = String(text || '').match(/^GPU=([^,\r\n]+),\s*(\d+),\s*(\d+)(?:,\s*(\d+))?/m);
      if (gpuM) {
        const freeGb = Number((Number(gpuM[2]) / 1024).toFixed(1));
        const totalGb = Number((Number(gpuM[3]) / 1024).toFixed(1));
        health.gpu = { name: gpuM[1].trim(), freeGb, totalGb, util: gpuM[4] ? Number(gpuM[4]) : null };
        if (freeGb < 1) health.warnings.push('显卡空闲显存不足 1 GB（' + freeGb + '/' + totalGb + ' GB），可能有其他任务占卡');
      }
      const pyM = String(text || '').match(/^PYTHON=(.+)$/m);
      if (pyM) {
        const py = pyM[1].trim();
        if (py === 'NONE') {
          health.python = null;
          if (paid) health.warnings.push('未检测到 Python 3，付费租机定时保护需要 Python 3');
        } else {
          health.python = py;
        }
      }
      return health;
    };
    const summarize = (base, health) => {
      const parts = [base];
      if (health.gpu) parts.push('显卡 ' + health.gpu.name + '（空闲 ' + health.gpu.freeGb + '/' + health.gpu.totalGb + ' GB）');
      if (health.diskFreeGb !== null) parts.push('磁盘剩余 ' + health.diskFreeGb + ' GB');
      if (health.python) parts.push(health.python);
      if (health.warnings.length) parts.push('注意：' + health.warnings.join('；'));
      return parts.join(' · ');
    };
    if (machine.kind === 'local') {
      const cwd = machine.folder || workCopy;
      if (!cwd || !fs.existsSync(cwd)) return { ok: false, words: '文件夹不存在：' + cwd };
      const health = { diskFreeGb: null, gpu: null, python: null, warnings: [] };
      try {
        const st = fs.statfsSync(cwd);
        health.diskFreeGb = Number(((st.bavail * st.bsize) / (1024 ** 3)).toFixed(1));
        if (health.diskFreeGb < 5) health.warnings.push('磁盘剩余仅 ' + health.diskFreeGb + ' GB，训练可能写满空间');
      } catch { /* statfs unavailable */ }
      return { ok: true, words: summarize('这台电脑，文件夹找到了', health), health };
    }
    try {
      const probe = machine.os === 'windows'
        ? 'echo ok & powershell -NoProfile -NonInteractive -Command "try { $d=(Get-PSDrive -Name ((Get-Location).Drive.Name)); \'DISK_KB=\' + [math]::Floor($d.Free/1KB) } catch {}; try { $g=nvidia-smi --query-gpu=name,memory.free,memory.total,utilization.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1; if($g){ \'GPU=\' + $g } } catch {}; try { $p=(python --version 2>&1 | Select-Object -First 1); if($p){ \'PYTHON=\' + $p } else { \'PYTHON=NONE\' } } catch { \'PYTHON=NONE\' }"'
        : 'echo ok; df -Pk . 2>/dev/null | awk \'NR==2{print "DISK_KB="$4}\'; command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi --query-gpu=name,memory.free,memory.total,utilization.gpu --format=csv,noheader,nounits 2>/dev/null | head -n 1 | sed \'s/^/GPU=/\'; if command -v python3 >/dev/null 2>&1; then printf "PYTHON=%s\\n" "$(python3 --version 2>&1 | head -n 1)"; else echo PYTHON=NONE; fi';
      const r = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, probe)]);
      if (r.code === 0 && /\bok\b/.test(r.tail)) {
        const health = parseHealth(r.tail, machine.paid);
        return { ok: true, words: summarize('连上了，文件夹也在', health), health };
      }
      return { ok: false, words: sshWords(r.tail) };
    } catch (error) { return { ok: false, words: error.message }; }
  }

  async reference(machine, original, rel, signal) {
    if(typeof rel!=='string')throw new MachineError('请确认权重和配置的位置');
    const remote=rel.replace(/\\/g,'/');
    if(!safeInventoryPath(machine.kind==='local'?remote:remote.replace(/^(?:[A-Za-z]:)?\//,'')))throw new MachineError('请确认权重和配置的位置');
    if(machine.kind==='local') {
      // Check each component under the selected root. Windows can spell the same real path two different ways.
      let file;
      try { file = require('./vault-files').locate(path.resolve(original), remote.split('/')); }
      catch { throw new MachineError('在原位置找不到普通文件：' + rel); }
      const stat = fs.lstatSync(file, { throwIfNoEntry:false });
      if (!stat?.isFile()) throw new MachineError('在原位置找不到文件：' + rel);
      if(assetPath(remote) && stat.size<1024 && fs.readFileSync(file,'utf8').startsWith('version https://git-lfs.github.com/spec/')) throw new MachineError('原位置只有 Git LFS 指针，请选择已有实际权重的文件夹');
      if(/[\x00-\x1f]/.test(file) || /[\x24\x60%!"^&|<>();{}]/.test(file)) throw new MachineError('本机命令不能安全引用此位置');
      return process.platform==='win32'?'"'+file+'"':"'"+file.replace(/'/g,"'\\''")+"'";
    }
    if(!/^(?:[A-Za-z]:)?[\p{L}\p{N}_. /-]+$/u.test(remote)) throw new MachineError('远端权重路径不能安全引用，请重新核对');
    const windows=machine.os==='windows';
    const quoted=windows?'"'+remote.replace(/\//g,'\\')+'"':"'"+remote+"'";
    let check;
    if(windows){
      const probe="$f=Get-Item -LiteralPath '"+remote+"' -ErrorAction SilentlyContinue; if($f -and !$f.PSIsContainer -and ($f.Length -gt 1024 -or !(Get-Content -LiteralPath $f.FullName -TotalCount 1 -ErrorAction SilentlyContinue | Select-String -SimpleMatch 'version https://git-lfs.github.com/spec/'))) { 'FOUND' }";
      check='powershell -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(probe,'utf16le').toString('base64');
    }else check='test -f '+quoted+' && ! head -c 64 '+quoted+' | grep -q "^version https://git-lfs.github.com/spec/" && echo FOUND';
    const result=await this.exec('ssh',[...sshArgs(machine),machine.host,remoteLine(machine,check)],{signal});
    if(result.code!==0 || !/^FOUND\s*$/m.test(result.tail)) throw new MachineError('在所选训练机上找不到 '+rel+'，尚未开始训练');
    return quoted;
  }

  // Send the changed files: [{path, data: Buffer}] into the machine's folder.
  async send(machine, files, { workCopy, signal } = {}) {
    if (!files.length) return;
    if (machine.kind === 'local') {
      const root = machine.folder || workCopy;
      if (root === workCopy) return;   // the commands run in the work copy itself: nothing to send
      for (const f of files) {
        const target = path.join(root, ...safeRel(f.path));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, f.data,{mode:f.mode??0o600});
      }
      return;
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-send-'));
    try {
      const dirs = new Set();
      for (const f of files) {
        const parts = safeRel(f.path);
        fs.mkdirSync(path.join(stage, ...parts.slice(0, -1)), { recursive: true });
        fs.writeFileSync(path.join(stage, ...parts), f.data,{mode:f.mode??0o600});
        if (parts.length > 1) dirs.add(parts.slice(0, -1).join('/'));
      }
      if (dirs.size) {
        const make = machine.os === 'windows'
          ? [...dirs].map(d => 'if not exist "' + d.replace(/\//g, '\\') + '" mkdir "' + d.replace(/\//g, '\\') + '"').join(' & ')
          : 'mkdir -p ' + [...dirs].map(d => "'" + d.replace(/'/g, "'\\''") + "'").join(' ');
        const r = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, make)], { signal });
        if (r.code !== 0) throw new MachineError('没能在训练机上建文件夹：' + sshWords(r.tail));
      }
      for (const f of files) {
        const r = await this.exec('scp', [...scpArgs(machine), path.join(stage, ...safeRel(f.path)), remotePath(machine, f.path)], { signal });
        if (r.code !== 0) throw new MachineError('没能把 ' + f.path + ' 传到训练机：' + sshWords(r.tail));
      }
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  // Bring back the metrics file and read it.
  async metrics(machine, { workCopy, signal } = {}) {
    if (machine.kind === 'local') {
      const file = path.join(machine.folder || workCopy, METRICS_FILE);
      if (!fs.existsSync(file)) throw new MachineError('评估跑完了，但没找到 ' + METRICS_FILE);
      if (fs.statSync(file).size > MAX_METRICS_BYTES) throw new MachineError(METRICS_FILE + ' 太大了（超过 ' + MAX_METRICS_BYTES / 1024 / 1024 + ' MB），请让评估脚本少记一些逐步数据');
      return readMetrics(fs.readFileSync(file, 'utf8'));
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-fetch-'));
    try {
      const local = path.join(stage, METRICS_FILE);
      const r = await this.exec('scp', [...scpArgs(machine), remotePath(machine, METRICS_FILE), local], { signal });
      if (r.code !== 0 || !fs.existsSync(local)) throw new MachineError('没能从训练机取回 ' + METRICS_FILE + '：' + sshWords(r.tail));
      if (fs.statSync(local).size > MAX_METRICS_BYTES) throw new MachineError(METRICS_FILE + ' 太大了（超过 ' + MAX_METRICS_BYTES / 1024 / 1024 + ' MB），请让评估脚本少记一些逐步数据');
      return readMetrics(fs.readFileSync(local, 'utf8'));
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  // 一张样例图（research-figures.js）：评估脚本写在项目里的 PNG/JPG。取不到、太大或是链接都算没有，不影响这一轮。
  async picture(machine, rel, max, { workCopy, signal } = {}) {
    const parts = safeRel(rel);
    if (machine.kind === 'local') {
      try {
        const file = require('./vault-files').locate(machine.folder || workCopy, parts), st = fs.statSync(file);
        return st.isFile() && st.size <= max ? fs.readFileSync(file) : null;
      } catch { return null; }
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-fetch-'));
    try {
      const local = path.join(stage, 'picture');
      const r = await this.exec('scp', [...scpArgs(machine), remotePath(machine, rel), local], { signal });
      return r.code === 0 && fs.existsSync(local) && fs.statSync(local).size <= max ? fs.readFileSync(local) : null;
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  // 留痕（2026-12-22）：一次运行结束后把完整的训练/评估日志、环境快照和数据集校验值取回本机。每个文件最多 ARTIFACT_BYTES，
  // 超出的只留末尾并注明。取不回的文件照实记为缺失，不影响这一轮。
  async artifacts(machine, job, target, { signal } = {}) {
    if (!job?.dir) return [];
    fs.mkdirSync(target, { recursive: true });
    const out = [];
    for (const name of ARTIFACTS) {
      signal?.throwIfAborted();
      const local = path.join(target, name);
      try {
        if (machine.kind === 'local') {
          const from = path.join(job.folder, ...job.dir.split('/'), name);
          if (!fs.existsSync(from)) { out.push({ name, missing: true }); continue; }
          const size = fs.statSync(from).size;
          if (size > ARTIFACT_BYTES) {
            // 本机的大日志不整份复制，只读末尾
            const fd = fs.openSync(from, 'r');
            try { const buf = Buffer.alloc(ARTIFACT_BYTES); fs.readSync(fd, buf, 0, ARTIFACT_BYTES, size - ARTIFACT_BYTES); fs.writeFileSync(local, buf); }
            finally { fs.closeSync(fd); }
            out.push({ name, ...keepTail(local, size) });
            continue;
          }
          fs.copyFileSync(from, local);
        } else {
          const remote = machine.os === 'windows' ? '.super-agent-run/' + job.token + '/' + name : job.dir + '/' + name;
          const r = await this.exec('scp', [...scpArgs(machine), remotePath(machine, remote), local], { signal });
          if (r.code !== 0 || !fs.existsSync(local)) { out.push({ name, missing: true }); continue; }
        }
        out.push({ name, ...keepTail(local) });
      } catch (error) {
        if (signal?.aborted) throw error;
        out.push({ name, missing: true });
      }
    }
    return out;
  }

  async inspectModel(machine,rel) {
    require('./model-files').checkpoint(rel);
    if(machine.kind==='local') {
      const target=require('./vault-files').locate(machine.folder,rel.split('/'));
      if(!fs.statSync(target).isFile()) throw Error('训练机上没有这个模型文件');
      return require('./model-files').digest(target);
    }
    // Fixed program, no path interpolation. Reject links outside the approved training folder.
    const program="import os,sys,hashlib,json,base64;from pathlib import Path;p=Path(base64.b64decode(sys.argv[1]).decode());a=Path.cwd()/p;assert a.resolve()==a and a.is_file();h=hashlib.sha256();f=a.open('rb');\nfor b in iter(lambda:f.read(1048576),b''):h.update(b)\nprint(json.dumps(dict(size=a.stat().st_size,sha256=h.hexdigest())))";
    const script=Buffer.from(program).toString('base64'),arg=Buffer.from(rel).toString('base64');
    const cmd=(machine.os==='windows'?'python':'python3')+' -c "import base64;exec(base64.b64decode(\''+script+'\'))" '+arg;
    const raw=await this.exec('ssh',[...sshArgs(machine),machine.host,remoteLine(machine,cmd)]);
    if(raw.code)throw Error('训练机没有可安全读取的模型，或缺少 Python');
    const result=JSON.parse(raw.tail.trim());
    if(!Number.isSafeInteger(result.size)||result.size<1 || !/^[a-f0-9]{64}$/.test(result.sha256))throw Error('训练机没有返回模型大小和校验值');
    return result;
  }
  async copyModel(machine,rel,target) {
    require('./model-files').checkpoint(rel);
    if(machine.kind==='local') return fs.promises.copyFile(require('./vault-files').locate(machine.folder,rel.split('/')),target,fs.constants.COPYFILE_EXCL);
    const raw=await this.exec('scp',[...scpArgs(machine),remotePath(machine,rel),target]);
    if(raw.code)throw Error('未能从训练机取回这个模型，请检查 SSH 连接');
  }
  gpuCommand(machine,args) {
    if(machine.kind==='local')return this.exec('nvidia-smi',args);
    // All arguments are constants or validated numeric profile IDs.
    return this.exec('ssh',[...sshArgs(machine),machine.host,'nvidia-smi '+args.join(' ')]);
  }
  async partitions(machine,slots,confirm){
    const requested=slots.filter(s=>s?.migProfile!=null);
    if(!requested.length)return slots;
    const gpu=requested[0].gpu,info=this.store.discovered?.get(machine.id)?.find(g=>g.index===gpu);
    if(!info?.mig || !Number.isInteger(gpu) || requested.some(s=>s.gpu!==gpu || !Number.isInteger(s.migProfile)) ||
      info.devices?.length || machine.queue.length || machine.slots.some(s=>s.busy))throw Error('只能在当前空闲且未分区的一张 MIG 显卡上新建分区');
    if(info.mode!=='enabled')throw Error('请先在训练机启用 MIG，再检查显卡；已有训练和分区不会被重置');
    const profiles=await this.gpuCommand(machine,['mig','-i',String(gpu),'-lgip']);
    const available=new Map();
    for(const line of profiles.tail.split(/\r?\n/)){
      const m=line.match(/\bMIG\s+(\S+)\s+(\d+)\s+(\d+)\s*\/\s*\d+/);
      if(m)available.set(+m[2],{name:m[1],count:+m[3]});
    }
    for(const s of requested){const p=available.get(s.migProfile);if(!p || --p.count<0)throw Error('这张卡没有足够的所选 MIG 分区规格');}
    const owners=await this.gpuCommand(machine,['-i',String(gpu),'--query-compute-apps=pid','--format=csv,noheader']);
    if(owners.code || owners.tail.trim())throw Error('显卡还有其他进程或无法确认空闲，暂时不能分区');
    if(!await confirm('在训练机上新建这些 MIG 分区？',machine.name+' · GPU '+gpu+' · '+requested.map(s=>available.get(s.migProfile).name).join('、')))throw Error('已取消硬件分区');
    const create=await this.gpuCommand(machine,['mig','-i',String(gpu),'-cgi',requested.map(s=>s.migProfile).join(','),'-C']);
    const checked=await this.probe(machine,machine.folder);
    const parts=[...(checked.gpus?.find(g=>g.index===gpu)?.partitions || [])];
    if(create.code || parts.length!==requested.length)throw Error('请在训练机确认 MIG 分区和管理员权限，再检查设备号');
    return slots.map(s=>{if(s.migProfile==null)return s;
      const pos=parts.findIndex(p=>p.profile===available.get(s.migProfile).name);
      if(pos<0)throw Error('实际 MIG 分区规格与选择不一致，请直接选择检测到的设备号');
      return {gpu,mem:null,mig:parts.splice(pos,1)[0].id};});
  }
  async probe(machine,workCopy) {
    const check=await this.check(machine,{workCopy});if(!check.ok)return check;
    const run=args=>this.gpuCommand(machine,args);
    try {
      const [csv,all,mode]=await Promise.all([run(['--query-gpu=name,memory.total','--format=csv']),run(['-L']),run(['--query-gpu=mig.mode.current','--format=csv,noheader'])]);
      const gpus=require('./training-slots').inventory(csv.tail,all.tail);
      const modes=mode.tail.trim().split(/\r?\n/);
      for(const g of gpus) if(/^(?:enabled|disabled)$/i.test(modes[g.index]||'')){g.mig=true;g.mode=modes[g.index].toLowerCase();}
      if(gpus.length){(this.store.discovered??=new Map()).set(machine.id,gpus);return {...check,gpus,suggestedSlots:gpus.map(g=>({gpu:g.index,mem:null,mig:null}))};}
    } catch { /* CPU-only machines still work. */ }
    return check;
  }
  async isolate(machine, ws, commit, token, signal, dedicated = false) {
    if (!dedicated && (!machine.assigned || machine.assigned.gpu === null)) return machine;
    if(!/^[a-z0-9-]{6,60}$/.test(token))throw Error('训练任务编号不对');
    const base=machine.folder || ws.files;
    const rel=JOB_DIR+'/'+token+'/work';
    const folder=base.replace(/[\\/]$/,'')+'/'+rel;
    if(machine.kind==='local') fs.mkdirSync(require('./vault-files').locate(base,rel.split('/')),{recursive:true});
    else {
      const setup="from pathlib import Path;import sys;p=Path.cwd();\nfor name in sys.argv[1].split('/'):\n p=p/name;assert not p.is_symlink() and p.resolve()==p;p.mkdir(mode=448,exist_ok=True)";
      const mkdir=(machine.os==='windows'?'python':'python3')+' -c "import base64;exec(base64.b64decode(\''+Buffer.from(setup).toString('base64')+'\'))" '+rel;
      const out=await this.exec('ssh',[...sshArgs(machine),machine.host,remoteLine(machine,mkdir)],{signal});
      if(out.code) throw Error('不能为这个槽位创建独立的训练目录');
    }
    const dest={...machine,sourceFolder:base,folder};
    const tree=await ws.git(['ls-tree','-r','-z',commit]);
    const files=[];let bytes=0;
    for(const row of tree.split('\0').filter(Boolean)) {
      const at=row.indexOf('\t'),p=row.slice(at+1);
      if(!/^100(?:644|755) blob /.test(row) || assetPath(p) || !safeInventoryPath(p))continue;
      const data=await ws.blob(commit,p);files.push({path:p,data,mode:row.startsWith('100755')?0o755:0o644});bytes+=data.length;
      if(bytes>=8*1024*1024 || files.length>=48){await this.send(dest,files.splice(0),{workCopy:ws.files,signal});bytes=0;}
    }
    await this.send(dest,files,{workCopy:ws.files,signal});
    return dest;
  }
  async cleanupIsolated(machine, token, signal) {
    if (!machine?.sourceFolder || typeof token !== 'string' || !/^[a-z0-9-]{6,60}$/.test(token)) return;
    const rel = JOB_DIR + '/' + token + '/work';
    try {
      if (machine.kind === 'local') {
        const target = require('./vault-files').locate(machine.sourceFolder, rel.split('/'));
        fs.rmSync(target, { recursive: true, force: true });
      } else {
        const clean = "from pathlib import Path;import shutil,sys;p=Path.cwd()\nfor name in sys.argv[1].split('/'):\n p=p/name;assert not p.is_symlink()\nif p.exists(): shutil.rmtree(p)";
        const cmd = (machine.os === 'windows' ? 'python' : 'python3') + ' -c "import base64;exec(base64.b64decode(\'' + Buffer.from(clean).toString('base64') + '\'))" ' + rel;
        await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, cmd)], { signal });
      }
    } catch { /* best-effort cleanup of superseded isolated worktree */ }
  }
  claim(machine, request, direction='', folder) {
    if(this.store) return Boolean(this.store.ledger.claim(machine,request,direction,folder));
    const holder = this.busy.get(machine.id);
    if (holder && holder !== request) return false;
    this.busy.set(machine.id, request);
    return true;
  }
  release(machine, request, elapsed) { if(this.store) return this.store.ledger.release(machine,request,elapsed); if (this.busy.get(machine.id) === request) this.busy.delete(machine.id); }
}

// What an ssh failure means, in plain words.
function sshWords(tail) {
  const t = String(tail || '');
  if (/Permission denied/i.test(t)) return '登录被拒绝：到「设置 → 服务器」点「输密码重新连」，输一次密码就能装好钥匙';
  if (/Could not resolve hostname|Name or service not known/i.test(t)) return '找不到这台机器：检查地址，或者 Tailscale 有没有连上';
  if (/Connection timed out|Operation timed out|No route to host/i.test(t)) return '连不上训练机：它可能关机了或不在网络里';
  if (/Host key verification failed/i.test(t)) return '还没信任过这台机器：先在终端里手动 ssh 连一次，确认它的指纹';
  if (/Connection refused/i.test(t)) return '训练机没有开 SSH 服务';
  return t.trim().split('\n').slice(-3).join(' ').slice(0, 300) || '出错了';
}

// Pure Slurm sbatch script generator and squeue state parser for HPC / university GPU clusters.
function buildSlurmScript(machine, dir, innerScript, token) {
  const s = machine.slurm || {};
  const lines = [
    '#!/bin/sh',
    '#SBATCH --job-name=sa-' + String(token || 'run').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32),
    '#SBATCH --output=' + dir + '/slurm.out',
    '#SBATCH --error=' + dir + '/slurm.err',
  ];
  if (s.partition) lines.push('#SBATCH --partition=' + s.partition);
  if (s.gpus) lines.push('#SBATCH --gres=gpu:' + s.gpus);
  if (s.time) lines.push('#SBATCH --time=' + s.time);
  if (s.account) lines.push('#SBATCH --account=' + s.account);
  lines.push('exec sh ' + innerScript, '');
  return lines.join('\n');
}

function parseSlurmState(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return null;
  if (/^(PENDING|PD|CONFIGURING|CF)$/.test(s)) return 'pending';
  if (/^(RUNNING|R|COMPLETING|CG)$/.test(s)) return 'running';
  if (/^(COMPLETED|CD)$/.test(s)) return 'completed';
  if (/^(CANCELLED|CA|TIMEOUT|TO|FAILED|F|OUT_OF_MEMORY|OOM|NODE_FAIL|NF)$/.test(s)) return 'failed';
  return s.toLowerCase();
}

module.exports = { useKey, sshArgs, scpArgs, powershell, heard, readTail, decodeText, inBatch, Machines, MachineStore, MachineError, normalize, remoteLine, readMetrics, sshWords, buildSlurmScript, parseSlurmState, METRICS_FILE, JOB_DIR,
  ARTIFACTS, ARTIFACT_BYTES, datasetPaths, envSummary, datasetSummary };
