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

const GPU_QUERY_LINE = 'if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null | sed \'s/^/GPU /\'; fi';

// 只读「在跑项目」扫描：显卡计算进程（nvidia-smi compute-apps 的真实显存占用）+ ps CPU 占用前 12 名，
// 逐个从 /proc/<pid>/cwd 与 cmdline 取工作目录和命令行；不杀进程、不改文件，几十毫秒内跑完。
// 项目阶段只回传「最后一条匹配阶段关键字的日志行」，单行截到 180 字符、最多 6 个进程：
// 1) 不撑爆 machines.exec 的 8000 字符 tail 上限（避免截掉前面的 CPU/内存/GPU 读数）；
// 2) /proc/<pid>/fd/1 只在 [ -f ]（普通文件）时用 tail -c 读末尾 16KB——管道、tty、socket 一律跳过，
//    绝不阻塞也不偷走管道里的输出。
const STAGE_GREP_RE = '当前阶段|训练阶段|阶段名称|当前任务|stage[ _:#-]|phase[ :#=_-]|subtask[ :#=-]|curriculum|task[:：=]';
// 每行最多留 n 个字节；正好切在一个汉字中间时把那半个字去掉，不然这一行会被当成别的编码读成乱码。
const SHORT_FN = 'short() { LC_ALL=C awk -v n="$1" \'{ if (length($0) > n) { $0 = substr($0, 1, n); sub(/[\\300-\\377][\\200-\\277]*$/, "") } print }\'; }';
const LINUX_PROCS = [
  'if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-compute-apps=pid,used_memory --format=csv,noheader,nounits 2>/dev/null | head -n 16 | while IFS= read -r gl; do gpid=$(echo "$gl" | cut -d, -f1 | tr -dc "0-9"); gmem=$(echo "$gl" | cut -d, -f2 | tr -dc "0-9."); [ -n "$gpid" ] || continue; gcwd=$(readlink "/proc/$gpid/cwd" 2>/dev/null || true); gcmd=$(tr "\\000\\r\\n" "   " < "/proc/$gpid/cmdline" 2>/dev/null | short 140); echo "GPROC $gpid $gmem $gcwd|$gcmd"; done; fi',
  'ps -eo pid=,pcpu=,args= --sort=-pcpu 2>/dev/null | head -n 12 | while read -r ppid pcpu prest; do [ -n "$ppid" ] || continue; pcwd=$(readlink "/proc/$ppid/cwd" 2>/dev/null || true); pcmd=$(tr "\\000\\r\\n" "   " < "/proc/$ppid/cmdline" 2>/dev/null | short 140); echo "PPROC $ppid $pcpu $pcwd|$pcmd"; done',
  '{ if command -v nvidia-smi >/dev/null 2>&1; then nvidia-smi --query-compute-apps=pid --format=csv,noheader,nounits 2>/dev/null | head -n 6 | cut -d, -f1; fi; ps -eo pid=,pcpu= --sort=-pcpu 2>/dev/null | head -n 10 | awk \'$2>=5{print $1}\'; } 2>/dev/null | tr -dc "0-9\\n" | awk \'NF && $1>1 && !s[$1]++\' | head -n 6 | while read -r spid; do',
  '  [ -n "$spid" ] || continue',
  '  scmd=$(tr "\\000\\r\\n" "   " < "/proc/$spid/cmdline" 2>/dev/null || true)',
  '  case "$scmd" in *query-compute-apps*|*PSTG*) continue;; esac',
  '  scwd=$(readlink "/proc/$spid/cwd" 2>/dev/null || true)',
  '  slf=$(readlink "/proc/$spid/fd/1" 2>/dev/null || true)',
  '  if [ -z "$slf" ] || [ ! -f "$slf" ]; then slf=""; if [ -n "$scwd" ] && [ -d "$scwd" ]; then slf=$(ls -t "$scwd"/*.log "$scwd"/log.txt "$scwd"/logs/*.log 2>/dev/null | head -n 1); fi; fi',
  '  if [ -n "$slf" ] && [ -f "$slf" ]; then sline=$(tail -c 16384 "$slf" 2>/dev/null | grep -aEi "' + STAGE_GREP_RE + '" | tail -n 1 | tr -d "\\r\\n" | short 180); [ -n "$sline" ] && echo "PSTG $spid $slf|$sline"; fi',
  'done',
].join('\n');
// macOS 没有 /proc，ps 也不认 --sort（「-o a=,b=」还会被它读成一列的标题）：排序交给 sort，工作目录和标准输出文件一次 lsof 问齐。
// 同样只在输出是普通文件时才读末尾 16KB。lsof 在 /usr/sbin，从图标启动的软件不一定带着这个目录；路径里的中文要 UTF-8 才不会被转义。
const BSD_PROCS = [
  'PATH="$PATH:/usr/sbin"',
  'top=$(LC_ALL=C ps -A -o pid= -o pcpu= 2>/dev/null | LC_ALL=C sort -k2 -rn | awk \'$2>=1\' | head -n 12)',
  'ids=$(printf "%s\\n" "$top" | awk \'NF{printf "%s%s", (n++ ? "," : ""), $1}\')',
  'open=$(LC_ALL=en_US.UTF-8 lsof -nP -a -d cwd,1 -p "$ids" -Ffn 2>/dev/null)',
  'opened() { printf "%s\\n" "$open" | awk -v p="p$1" -v w="f$2" \'/^p/{on=($0==p)} /^f/{f=$0} /^n/&&on&&f==w&&!hit{print substr($0,2); hit=1}\'; }',
  'printf "%s\\n" "$top" | { n=0; while read -r ppid pcpu; do',
  '  [ -n "$ppid" ] || continue',
  '  pfull=$(LC_ALL=en_US.UTF-8 ps -ww -p "$ppid" -o command= 2>/dev/null | tr "\\r\\n" "  ")',
  '  [ -n "$pfull" ] || continue',
  '  pcwd=$(opened "$ppid" cwd)',
  '  printf "PPROC %s %s %s|%s\\n" "$ppid" "$pcpu" "$pcwd" "$(printf "%s" "$pfull" | short 140)"',
  '  case "$pfull" in *PSTG*) continue;; esac',
  '  [ "${pcpu%%.*}" -ge 5 ] 2>/dev/null && [ "$ppid" -gt 1 ] && [ "$n" -lt 6 ] || continue',
  '  n=$((n + 1))',
  '  slf=$(opened "$ppid" 1)',
  '  if [ -z "$slf" ] || [ ! -f "$slf" ]; then slf=""; if [ -n "$pcwd" ] && [ -d "$pcwd" ]; then slf=$(ls -t "$pcwd"/*.log "$pcwd"/log.txt "$pcwd"/logs/*.log 2>/dev/null | head -n 1); fi; fi',
  '  if [ -n "$slf" ] && [ -f "$slf" ]; then sline=$(tail -c 16384 "$slf" 2>/dev/null | grep -aEi "' + STAGE_GREP_RE + '" | tail -n 1 | tr -d "\\r\\n" | short 180); [ -n "$sline" ] && printf "PSTG %s %s|%s\\n" "$ppid" "$slf" "$sline"; fi',
  'done; }',
].join('\n');
const PROC_SCAN_SCRIPT = ['echo "PROC_MARK 1"', SHORT_FN, 'if [ -r /proc/self/cmdline ]; then', LINUX_PROCS, 'else', BSD_PROCS, 'fi', 'true'].join('\n');

// Linux/Unix 远端只读探针：0.35 秒间隔读两次整机 CPU jiffies，加内存、负载均值、显卡和在跑项目，不装任何东西。
const UNIX_PROBE_SCRIPT = [
  'echo "CORES $(getconf _NPROCESSORS_ONLN 2>/dev/null || nproc 2>/dev/null || echo 1)"',
  'echo "LOAD $(awk \'{print $1, $2, $3}\' /proc/loadavg 2>/dev/null)"',
  'echo "MEM $(awk \'/^MemTotal:/{t=$2}/^MemAvailable:/{a=$2}END{print (t?t:0), (a==""?t:a)}\' /proc/meminfo 2>/dev/null)"',
  'echo "CPU_A $(awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8,$9; exit}\' /proc/stat 2>/dev/null)"',
  'sleep 0.35',
  'echo "CPU_B $(awk \'/^cpu /{print $2,$3,$4,$5,$6,$7,$8,$9; exit}\' /proc/stat 2>/dev/null)"',
  GPU_QUERY_LINE,
  PROC_SCAN_SCRIPT,
].join('\n');

const WIN_PROBE_SCRIPT = [
  '$c = Get-CimInstance Win32_Processor',
  '$o = Get-CimInstance Win32_OperatingSystem',
  '"CORES " + [int](($c | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum)',
  '"CPU " + [int](($c | Measure-Object -Property LoadPercentage -Average).Average)',
  '"MEM " + [int64]$o.TotalVisibleMemorySize + " " + [int64]$o.FreePhysicalMemory',
  'Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 6 | ForEach-Object { "WPROC " + $_.Id + " " + $_.ProcessName }',
].join('; ');
// 本机是 Windows 时的「在跑项目」：隔半秒读两次各进程累计用掉的 CPU 秒数，算出和 ps 一样的单核口径百分比，再取前 12 名的命令行。
// 反斜杠换成斜杠，下面认项目名的代码只认一种路径。Windows 不告诉别人一个进程的工作目录，这里就空着，阶段名只能来自命令行。
const WIN_PROCS = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$was = @{}; $clock = [Diagnostics.Stopwatch]::StartNew()',
  'Get-Process -ErrorAction SilentlyContinue | ForEach-Object { if ($_.Id -gt 4 -and $null -ne $_.CPU) { $was[$_.Id] = $_.CPU } }',
  'Start-Sleep -Milliseconds 500',
  '$s = $clock.Elapsed.TotalSeconds',
  '$top = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne $PID -and $was.ContainsKey($_.Id) -and $null -ne $_.CPU } | ForEach-Object { [pscustomobject]@{ Id = $_.Id; Name = $_.ProcessName; Pct = 100 * ($_.CPU - $was[$_.Id]) / $s } } | Where-Object { $_.Pct -ge 1 } | Sort-Object Pct -Descending | Select-Object -First 12)',
  '"PROC_MARK 1"',
  'if ($top.Count) { $lines = @{}; Get-CimInstance Win32_Process -Filter (($top | ForEach-Object { "ProcessId=" + $_.Id }) -join " OR ") -ErrorAction SilentlyContinue | ForEach-Object { $lines[[int]$_.ProcessId] = $_.CommandLine }',
  'foreach ($p in $top) { $c = [string]$lines[$p.Id]; if (-not $c) { $c = $p.Name }; $c = ($c -replace "[\\r\\n]", " ").Replace("\\", "/"); if ($c.Length -gt 200) { $c = $c.Substring(0, 200) }; "PPROC " + $p.Id + " " + $p.Pct.ToString("0.0", [Globalization.CultureInfo]::InvariantCulture) + " |" + $c } }',
].join('; ');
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
  const out = { cores: null, load1: null, load5: null, load15: null, memTotalKb: null, memAvailKb: null, cpu: null, gpus: [], procProbed: false, rawProcs: [], procLogs: [] };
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
    else if (line === 'PROC_MARK 1') out.procProbed = true;
    else if ((m = line.match(/^GPROC\s+(\d+)\s+([\d.]+)\s+([^|]*)\|([\s\S]*)$/))) {
      out.procProbed = true;
      out.rawProcs.push({ pid: Number(m[1]), kind: 'gpu', gpuMemMiB: Number(m[2]), cwd: m[3].trim(), cmd: m[4].trim(), cpu: null });
    } else if ((m = line.match(/^PPROC\s+(\d+)\s+([\d.]+)\s+([^|]*)\|([\s\S]*)$/))) {
      out.procProbed = true;
      out.rawProcs.push({ pid: Number(m[1]), kind: 'cpu', cpu: Number(m[2]), cwd: m[3].trim(), cmd: m[4].trim(), gpuMemMiB: 0 });
    } else if ((m = line.match(/^PSTG\s+(\d+)\s+([^|]*)\|([\s\S]*)$/))) {
      out.procLogs.push({ pid: Number(m[1]), file: m[2].trim(), line: m[3].trim() });
    } else if ((m = line.match(/^WPROC\s+(\d+)\s+(\S+)/))) {
      out.procProbed = true;
      out.rawProcs.push({ pid: Number(m[1]), kind: 'win', name: m[2], cmd: m[2], cwd: '', cpu: null, gpuMemMiB: 0 });
    } else if (line.startsWith('GPU ')) { const g = parseGpuLine(line); if (g) out.gpus.push(g); }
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

// macOS 会拿空闲内存当文件缓存，os.freemem() 只剩一点点，照着画永远接近 100%。
// 按「活动监视器」的口径算已用：应用内存（匿名页减可清除页）+ 联动内存 + 被压缩的内存；返回还能用的 KB。
function vmStatAvailKb(text, totalKb) {
  const page = Number(String(text || '').match(/page size of (\d+) bytes/)?.[1]);
  const pages = name => Number(String(text || '').match(new RegExp('^"?' + name + '"?:\\s+(\\d+)', 'm'))?.[1]);
  const used = pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor');
  if (!page || !Number.isFinite(used)) return null;
  return clamp(Math.round(totalKb - (used * page) / 1024), 0, totalKb);
}

// 本机「在跑项目」：Linux 每次都扫；macOS 的 lsof、Windows 的 PowerShell 比较重，隔几秒扫一次，扫得慢也不拖住 CPU 和内存的读数。
function localProcs(machines, platform = process.platform) {
  const win = platform === 'win32', every = win ? 10000 : platform === 'darwin' ? 4000 : 0;
  const cmd = win ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', WIN_PROCS]] : ['sh', ['-c', PROC_SCAN_SCRIPT]];
  let text = '', next = 0, running = null;
  return async () => {
    if (!running && Date.now() >= next) {
      running = machines.exec(...cmd, { signal: AbortSignal.timeout(win ? 15000 : platform === 'darwin' ? 6000 : 2500) })
        .then(r => { text = r.code === 0 ? String(r.tail || '') : ''; }, () => { text = ''; /* 扫不到就没有这一栏 */ })
        .then(() => { running = null; next = Date.now() + every; });
    }
    if (running) await Promise.race([running, new Promise(r => setTimeout(r, every ? 700 : 2600).unref())]);
    return text;
  };
}

// ---- 把真实进程归纳成「在跑项目」 ----------------------------------------------------------------------------------
const NOISE_PROC = /^(ps|awk|sed|grep|tr|cut|head|tail|sort|readlink|sleep|sshd|systemd|login|dbus-daemon|cron|crond|rsyslogd|kthreadd|kworker.*|rcu_.*|migration.*|supervisord|envd)$/i;
const GENERIC_DIRS = new Set(['bin', 'lib', 'lib64', 'dist', 'src', 'scripts', 'build', 'tools', 'examples', 'app', 'apps', 'code', 'work', 'node_modules', '.venv', 'venv', 'env']);
const GENERIC_STEMS = new Set(['main', 'train', 'run', 'app', 'server', 'serve', 'serving', 'inference', 'infer', 'eval', 'demo', 'start', 'cli', 'index', 'worker', '__main__']);
const GENERIC_ROOTS = /^\/(root|home\/[^/]+|Users\/[^/]+|tmp|var\/tmp|usr|usr\/local\/bin|etc|opt|var|dev|run|workspace)?$/;

function cleanSeg(seg) {
  return String(seg || '').trim().replace(/^\.+/, '').slice(0, 48);
}

function dirNameOf(cwd) {
  const parts = String(cwd || '').replace(/\/+$/, '').split('/').filter(Boolean);
  while (parts.length && GENERIC_DIRS.has(parts[parts.length - 1])) parts.pop();
  const last = parts[parts.length - 1] || '';
  return cleanSeg(last);
}

function tokenizeCmd(cmd) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|[^\s]+/g;
  let m;
  while ((m = re.exec(String(cmd || ''))) !== null) out.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[0]));
  return out;
}

// 解析 --key value、--key=value、Hydra key=value / +key=value 三种常见写法
function cmdFlagMap(cmd) {
  const toks = tokenizeCmd(cmd), map = new Map();
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.startsWith('-') || t.startsWith('+')) {
      let keyRaw = t.replace(/^[+-]+/, ''), val;
      const eq = keyRaw.indexOf('=');
      if (eq >= 0) { val = keyRaw.slice(eq + 1); keyRaw = keyRaw.slice(0, eq); }
      else if (i + 1 < toks.length && !toks[i + 1].startsWith('-')) val = toks[i + 1];
      if (keyRaw) map.set(keyRaw.toLowerCase().replace(/-/g, '_'), val);
    } else {
      const eq = t.indexOf('=');
      if (eq > 0 && !t.slice(0, eq).includes('/')) map.set(t.slice(0, eq).toLowerCase().replace(/-/g, '_'), t.slice(eq + 1));
    }
  }
  return map;
}

function flagValue(flags, keys) {
  for (const k of keys) {
    const v = flags.get(k);
    if (v != null && String(v).trim() !== '') return { value: String(v).trim(), flag: k };
  }
  return null;
}

function prettyProjectName(name) {
  const s = String(name || '').trim();
  const m = s.match(/^([A-Za-z0-9]+)[_-](?:train|training)$/i);
  if (m) return m[1] + '训练';
  return s;
}

// 从一条真实进程的 cwd 和 cmdline 猜项目名：优先 --project、具体模块名/项目目录，避开 train.py 这种泛名硬套。
function projectNameOf(p) {
  if (p.kind === 'win') return cleanSeg(String(p.name || '').replace(/\.exe$/i, '')) || ('进程 ' + p.pid);
  const cmd = p.cmd || '';
  const toks = tokenizeCmd(cmd);
  const flags = cmdFlagMap(cmd);
  const cwdName = dirNameOf(p.cwd);

  const projFlag = flagValue(flags, ['project', 'project_name', 'proj', 'proj_name']);
  if (projFlag) {
    const pn = cleanSeg(projFlag.value);
    if (pn && !/^(default|none|null|test)$/i.test(pn)) return prettyProjectName(pn);
  }
  // python -m pkg.module -> 取包名
  const mi = toks.indexOf('-m');
  if (mi >= 0 && toks[mi + 1]) {
    const pkg = cleanSeg(toks[mi + 1].split('.')[0]);
    if (pkg && !GENERIC_DIRS.has(pkg)) return prettyProjectName(pkg);
  }
  // 常见推理/训练入口直接给名字
  if (/\bvllm\b/.test(cmd)) return 'vllm 推理';
  if (/\bollama\b/.test(cmd)) return 'ollama';
  if (/jupyter/.test(cmd)) return 'jupyter';
  if (/comfyui/i.test(cmd) || /comfyui/i.test(p.cwd || '')) return 'ComfyUI';

  // 脚本路径：xxx.py / xxx.js / xxx.sh / xxx.jar / 可执行文件
  const scriptTok = toks.find(t => /\/[^/\s]+\.(py|js|mjs|sh|jar|ts)$/.test(t) || /^[^-][^\s]*\.(py|sh|jar)$/.test(t));
  let dirCand = cwdName && !GENERIC_ROOTS.test(p.cwd || '') ? cwdName : '';
  if (!dirCand && scriptTok) {
    const sp = scriptTok.split('/');
    if (sp.length > 2) {
      const parent = sp[sp.length - 2];
      if (parent && !GENERIC_DIRS.has(parent)) dirCand = cleanSeg(parent);
    }
  }
  if (scriptTok) {
    const base = scriptTok.split('/').pop();
    const stem = cleanSeg(base.replace(/\.(py|js|mjs|sh|jar|ts)$/, ''));
    if (stem && !GENERIC_STEMS.has(stem) && stem !== dirCand) return prettyProjectName(stem);
  }
  if (dirCand) return prettyProjectName(dirCand);

  // 目录与脚本都是泛名时，用 --task 的项目前缀兜底（如 --task tita_brake_speed -> tita）
  const taskFlag = flagValue(flags, ['task', 'task_name']);
  if (taskFlag) {
    const first = cleanStageValue(taskFlag.value).split(/[_\-\s:]/)[0];
    if (first && first.length >= 2 && !GENERIC_STEMS.has(first.toLowerCase())) return prettyProjectName(first);
  }

  // 可执行文件名兜底
  const execTok = toks.find(t => !t.startsWith('-')) || toks[0] || '';
  const eBase = cleanSeg(execTok.split('/').pop().replace(/\.(py|js|sh|exe)$/i, ''));
  if (GENERIC_DIRS.has(eBase) || !eBase) return cwdName || ('PID ' + p.pid);
  if (execTok.includes('/bin/')) {
    const up = execTok.split('/bin/')[0].split('/').pop();
    if (up && !GENERIC_DIRS.has(up) && !/python|node|nvm|conda|miniconda/.test(up)) return prettyProjectName(cleanSeg(up));
  }
  if ((eBase === 'node' || eBase === 'python' || eBase === 'python3') && toks[1]) {
    const arg = toks[1].split('/').pop().replace(/\.(js|py)$/, '');
    if (arg) return prettyProjectName(cleanSeg(arg));
  }
  return cwdName || eBase || ('PID ' + p.pid);
}

// ---- 当前阶段（阶段名称）提取：训练日志最新阶段行 > --stage/--phase > --task > 脚本线索 -------------------------
const STAGE_TOKEN_ZH = {
  train: '训练', training: '训练', pretrain: '预训练', pretraining: '预训练',
  finetune: '微调', finetuning: '微调', sft: '微调', lora: 'LoRA', rl: '强化学习', warmup: '预热',
  brake: '刹车', braking: '刹车', speed: '速度', velocity: '速度', vel: '速度',
  track: '跟踪', tracking: '跟踪', stand: '站立', standing: '站立', walk: '行走', walking: '行走',
  gait: '步态', locomotion: '移动', run: '奔跑', running: '奔跑', jump: '跳跃', jumping: '跳跃',
  turn: '转向', turning: '转向', climb: '攀爬', climbing: '攀爬', stair: '楼梯', stairs: '楼梯',
  slope: '斜坡', rough: '崎岖', terrain: '地形', flat: '平地', recover: '恢复', recovery: '恢复',
  fall: '跌倒', falling: '跌倒', balance: '平衡', push: '抗推', disturb: '抗扰', squat: '下蹲',
};
const STAGE_BAD_WORDS = /^(?:\d+(?:\.\d+)?|true|false|none|null|default|auto|base|running|started|start|done|completed|success|train|training|epoch|step|loss|dev|prod|production|test|local)$/i;

function cleanStageValue(val) {
  let s = String(val == null ? '' : val).trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!s) return '';
  if (/[/\\]/.test(s)) s = s.split(/[/\\]/).filter(Boolean).pop() || '';
  s = s.replace(/\.(yaml|yml|json|toml|py|sh|cfg|ini|ckpt|pt)$/i, '');
  s = s.split('->')[0].split(' → ')[0].split(/[|,;，；]/)[0].split(/\s*={2,}\s*/)[0]
    .split(/\s+(?:epoch|step|iter(?:ation)?|lr|loss)\s*[:=]/i)[0];
  s = s.replace(/\s*[\(（][^\(（\)）]*$/, '').replace(/\s+#.*$/, '').replace(/\s*=\s*$/, '').trim();
  return s.slice(0, 44);
}

function isPlausibleStage(s) {
  if (!s) return false;
  if (s.length < 2 && !/[一-龥]/.test(s)) return false;
  if (STAGE_BAD_WORDS.test(s)) return false;
  if (/^[-=.:]/.test(s)) return false;
  return true;
}

function stageFromCmd(cmd) {
  const flags = cmdFlagMap(cmd);
  const st = flagValue(flags, ['stage', 'stage_name', 'phase', 'phase_name']);
  if (st) {
    const raw = cleanStageValue(st.value);
    if (isPlausibleStage(raw)) return { raw, source: '启动参数 --' + st.flag.replace(/_/g, '-') };
  }
  const tk = flagValue(flags, ['task', 'task_name', 'subtask', 'scenario', 'skill', 'motion']);
  if (tk) {
    const raw = cleanStageValue(tk.value);
    if (isPlausibleStage(raw)) return { raw, source: '启动参数 --' + tk.flag.replace(/_/g, '-') };
  }
  // 位置参数子命令：python train.py brake_speed
  const toks = tokenizeCmd(cmd);
  const si = toks.findIndex(t => /\.(py|js|sh)$/.test(t));
  if (si >= 0 && toks[si + 1] && !toks[si + 1].startsWith('-')) {
    const cand = cleanStageValue(toks[si + 1]);
    const parts = cand.toLowerCase().split(/[_\-\s]+/);
    if (isPlausibleStage(cand) && parts.some(p => STAGE_TOKEN_ZH[p] && !['train', 'training', 'lora'].includes(p))) {
      return { raw: cand, source: '启动位置参数' };
    }
  }
  return null;
}

const STAGE_LOG_PATTERNS = [
  /(?:当前阶段|训练阶段|阶段名称|当前任务|当前技能)\s*[:：=]\s*([^|\n]+)/,
  /(?:stage|phase)\s*#?\s*\d+\s*[-:：]\s*([^|\n]+)/i,
  /(?:stage|phase)\s*[:：=#]\s*([^|\n]+)/i,
  /\[(?:stage|phase|curriculum)\]\s*[:：-]?\s*([^|\n\]]+)/i,
  /(?:subtask|curriculum(?:_stage)?|task_name|task)\s*[:：=]\s*([^|\n]+)/i,
  /(?:进入|切换到|开始训练|开始执行)\s*(?:新)?(?:阶段|任务)\s*[:：]?\s*([^|\n]+)/,
];

function stageFromLogLine(line) {
  const text = String(line || '');
  for (const re of STAGE_LOG_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const raw = cleanStageValue(m[1]);
    if (isPlausibleStage(raw)) return raw;
  }
  // 兜底：行内形如 [brake_speed] 或含具体阶段词元的标识
  const toks = text.match(/[a-zA-Z][a-zA-Z0-9_-]{2,32}/g) || [];
  for (const t of toks) {
    if (STAGE_BAD_WORDS.test(t) || /^(?:stage|phase|task|info|warn|error|debug|epoch|step|loss|iter|iteration|rate|time|date)$/i.test(t)) continue;
    const parts = t.toLowerCase().split(/[_-]+/);
    if (parts.some(p => STAGE_TOKEN_ZH[p] && !['train', 'training', 'lora'].includes(p))) return t;
  }
  return null;
}

function stripProjectStagePrefix(raw, projectName) {
  const base = String(projectName || '').replace(/训练$/, '');
  const prefixes = new Set([base.toLowerCase(), base.split(/[_\-\s]/)[0].toLowerCase()].filter(x => x.length >= 2));
  const m = String(raw).match(/^([A-Za-z0-9]+)[_-](.+)$/);
  if (m && prefixes.has(m[1].toLowerCase()) && !STAGE_TOKEN_ZH[m[1].toLowerCase()]) return m[2];
  return raw;
}

function stageLabelFor(rawStage, isTraining) {
  const raw = String(rawStage || '').trim();
  if (!raw) return '';
  if (/[一-龥]/.test(raw)) return raw.slice(0, 28);   // 中文阶段名（如「训练刹车速度」）原样展示
  const toks = raw.toLowerCase().split(/[_\-\s]+/).filter(Boolean);
  if (toks.length && toks.every(t => STAGE_TOKEN_ZH[t])) {
    const zh = toks.map(t => STAGE_TOKEN_ZH[t]).join('').replace(/训练训练/g, '训练').replace(/速度速度/g, '速度');
    if (/^(训练|预训练|微调)/.test(zh)) return zh;
    return isTraining ? ('训练' + zh) : zh;
  }
  return raw.slice(0, 28);   // 未收录的专名保留原始标识，不硬翻
}

function projectStageOf(p, name, logEntry) {
  const cmd = p.cmd || '';
  const isTraining = !/\bvllm\b|api_server|ollama|jupyter/i.test(cmd) &&
    /train|finetune|sft|pretrain|\brl\b|legged|isaac|stage|task|brake|locomot/i.test(cmd + ' ' + (p.cwd || '') + ' ' + name);
  if (logEntry && logEntry.line) {
    const raw = stageFromLogLine(logEntry.line);
    if (raw) {
      const s = stripProjectStagePrefix(raw, name);
      return { stage: stageLabelFor(s, isTraining), stageRaw: raw, stageTag: '阶段', stageSource: '训练日志最新阶段行', prio: 4,
        stageTip: '来源：训练日志最新阶段行\n日志文件：' + (logEntry.file || '(未知文件)') + '\n原始日志行：' + logEntry.line.slice(0, 160) };
    }
  }
  const fromCmd = stageFromCmd(cmd);
  if (fromCmd) {
    const s = stripProjectStagePrefix(fromCmd.raw, name);
    return { stage: stageLabelFor(s, isTraining), stageRaw: fromCmd.raw, stageTag: '阶段', stageSource: fromCmd.source,
      prio: fromCmd.source.includes('--task') ? 2 : 3, stageTip: '来源：' + fromCmd.source + '\n原始阶段标识：' + fromCmd.raw };
  }
  // 推理服务展示正在服务的模型名，便于区分同一 vllm 跑的是哪个模型
  if (!isTraining) {
    const mv = flagValue(cmdFlagMap(cmd), ['model', 'model_name', 'served_model_name']);
    if (mv) {
      const m = cleanStageValue(mv.value);
      if (m && isPlausibleStage(m)) return { stage: m, stageRaw: m, stageTag: '模型', stageSource: '启动参数 --model',
        stageTip: '来源：启动参数 --model', prio: 2 };
    }
  }
  return { stage: '', stageRaw: '', stageTag: '阶段', stageSource: '', stageTip: '', prio: 0 };
}

// rawProcs 合并 GPROC（同 pid 占显存）与 PPROC（同 pid CPU 占用），再按「项目 + 当前阶段」聚合；同时并入 Super Agent 自己的后台任务。
function buildProjects(rawProcs, agentJobs, procProbed, procLogs) {
  const byPid = new Map();
  for (const p of rawProcs || []) {
    if (!Number.isInteger(p.pid) || p.pid <= 1) continue;
    const cmd = p.cmd || '';
    if (cmd.includes('GPROC ') || cmd.includes('PPROC ') || cmd.includes('query-compute-apps=pid') || cmd.includes('PSTG ')) continue; // 探针自身子进程
    const firstWord = (cmd.split(/\s+/)[0] || '').split('/').pop();
    if (NOISE_PROC.test(firstWord) || NOISE_PROC.test(p.name || '')) continue;
    const prev = byPid.get(p.pid) || { pid: p.pid, kind: p.kind, cpu: null, gpuMemMiB: 0, cwd: p.cwd || '', cmd: cmd || p.name || '' };
    if (p.kind === 'gpu') prev.gpuMemMiB = Math.max(prev.gpuMemMiB, Number(p.gpuMemMiB) || 0);
    if (p.cpu != null) prev.cpu = Math.max(prev.cpu ?? 0, Number(p.cpu));
    if (p.cwd && !prev.cwd) prev.cwd = p.cwd;
    if (!prev.cmd && p.cmd) prev.cmd = p.cmd;
    byPid.set(p.pid, prev);
  }

  const logsByPid = new Map();
  for (const l of procLogs || []) if (l && Number.isInteger(l.pid) && l.line) logsByPid.set(l.pid, l);

  const groups = new Map();
  const entries = [];
  for (const p of byPid.values()) {
    const isGpu = p.gpuMemMiB > 0 || p.kind === 'gpu';
    if (!isGpu && p.kind !== 'win' && !(p.cpu >= 5)) continue;
    const name = projectNameOf(p);
    if (!name) continue;
    entries.push({ p, isGpu, name, st: projectStageOf(p, name, logsByPid.get(p.pid)) });
  }
  const addToGroup = (g, item) => {
    const { p, isGpu } = item;
    g.count++;
    if (isGpu) { g.gpuCount++; g.gpuMemMiB += p.gpuMemMiB || 0; }
    if (p.cpu != null) g.cpu = Math.max(g.cpu ?? 0, p.cpu);
    if (p.cwd) g.cwds.add(p.cwd);
    if (p.cmd && g.cmds.length < 2) g.cmds.push(p.cmd.replace(/\s+/g, ' ').trim().slice(0, 120));
  };
  // 两遍分组：先按各进程自己的日志阶段（prio 4）建组，再让只有启动参数或无阶段信息的同项目进程归入已有日志组。
  // rank0 推进了日志阶段后，worker 不会拿着启动时的旧 --stage 拆出一行过时的阶段；
  // 而两个进程各自日志明确写着不同阶段时（prio 4 且阶段名不同）仍分成两行。
  const ordered = [...entries.filter(e => e.st.prio === 4), ...entries.filter(e => e.st.prio !== 4)];
  for (const item of ordered) {
    const { name, st } = item;
    let gk = name + '\u0000' + st.stage;
    if (st.prio !== 4) {
      for (const cand of groups.values()) {
        if (cand.name === name && cand.prio === 4) { gk = cand.gk; break; }
      }
    }
    let g = groups.get(gk);
    if (!g) { g = { gk, name, ...st, count: 0, gpuCount: 0, gpuMemMiB: 0, cpu: null, isWin: item.p.kind === 'win', cmds: [], cwds: new Set() }; groups.set(gk, g); }
    addToGroup(g, item);
  }

  const activeJobs = agentJobs || [];
  // 匹配本软件任务到已识别的项目（按项目名或项目目录名匹配），匹配不上单独列一行，绝不漏掉本软件任务
  const findGroup = name => {
    for (const g of groups.values()) if (g.name === name) return g;
    return null;
  };
  const matchJob = j => {
    const folderBase = j.folder ? prettyProjectName(dirNameOf(String(j.folder).replace(/\\/g, '/'))) : '';
    return (j.project && (findGroup(j.project) || findGroup(prettyProjectName(j.project)))) || (folderBase && findGroup(folderBase)) || null;
  };
  const claimedJobs = new Set();
  for (const j of activeJobs) {
    const hit = matchJob(j);
    if (hit) { hit.fromAgent = true; hit.jobState = j.state; claimedJobs.add(j); }
  }
  for (const j of activeJobs) {
    if (claimedJobs.has(j)) continue;
    groups.set('__job__' + (j.name || ''), {
      name: j.project || j.name || '本软件任务', stage: '', stageRaw: '', stageTag: '阶段', stageSource: '', stageTip: '',
      count: 0, gpuCount: 0, gpuMemMiB: 0, cpu: null, isWin: false,
      fromAgent: true, jobState: j.state, isJobOnly: true, jobName: j.name, cmds: [], cwds: new Set(),
    });
  }

  const out = [...groups.values()].map(g => {
    const tag = g.fromAgent ? 'agent' : (g.gpuCount > 0 ? 'gpu' : (g.isWin ? 'app' : 'cpu'));
    const metric = g.gpuCount > 0 && g.gpuMemMiB > 0 ? { kind: 'vram', value: Math.round((g.gpuMemMiB / 1024) * 10) / 10 }
      : g.cpu != null ? { kind: 'cpu', value: Math.round(g.cpu) }
      : g.isWin ? { kind: 'procs', value: g.count }
      : { kind: 'state', value: g.jobState === 'queued' ? '排队中' : '运行中' };
    const tip = [
      (g.fromAgent ? `本软件后台任务：${g.jobName || g.name}（${g.jobState === 'queued' ? '排队中' : '运行中'}）\n` : '') +
        (g.cmds.length ? '命令：' + g.cmds.join('\n      ') + '\n' : ''),
      g.stage ? `${g.stageTag}：${g.stage}${g.stageRaw && g.stageRaw !== g.stage ? '（原始：' + g.stageRaw + '）' : ''}\n${g.stageTip}\n` : '',
      g.cwds.size ? '目录：' + [...g.cwds].slice(0, 2).join('，') + '\n' : '',
      g.count ? `关联进程 ${g.count} 个${g.gpuCount ? `，其中 ${g.gpuCount} 个占用显卡` : ''}` : '',
      metric.kind === 'cpu' ? '\nCPU% 为 ps 单进程口径（100% = 跑满 1 核）' : '',
    ].filter(Boolean).join('').trim();
    return {
      name: g.name, stage: g.stage || '', stageRaw: g.stageRaw || '', stageTag: g.stageTag || '阶段',
      tag, count: g.count, gpuCount: g.gpuCount, metric, tip,
    };
  });

  // 排序：GPU 项目优先（占显存多的在前），再按 CPU% 排
  out.sort((a, b) => {
    if ((b.gpuCount > 0) !== (a.gpuCount > 0)) return b.gpuCount > 0 ? 1 : -1;
    if (b.gpuCount > 0 && a.gpuCount > 0) {
      const av = a.metric.kind === 'vram' ? a.metric.value : 0, bv = b.metric.kind === 'vram' ? b.metric.value : 0;
      if (bv !== av) return bv - av;
    }
    return (b.metric.kind === 'cpu' ? b.metric.value : 0) - (a.metric.kind === 'cpu' ? a.metric.value : 0);
  });
  return { projects: out.slice(0, 8), projectTotal: out.length, procProbed: Boolean(procProbed) };
}

async function probeLocal(machines, procs = machines && localProcs(machines)) {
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
  let gpus = [], procText = '';
  if (machines) {
    await Promise.all([
      (async () => {
        try {
          const r = await machines.exec('nvidia-smi', GPU_ARGS, { signal: AbortSignal.timeout(2500) });
          if (r.code === 0) gpus = String(r.tail || '').split('\n').map(l => l.trim() && parseGpuLine('GPU ' + l.trim())).filter(Boolean);
        } catch { /* no NVIDIA GPU or no driver on this machine */ }
      })(),
      (async () => { procText = await procs(); })(),
      (async () => {
        if (process.platform !== 'darwin') return;
        try {
          const r = await machines.exec('vm_stat', [], { signal: AbortSignal.timeout(2500) });
          mem.memAvailKb = (r.code === 0 ? vmStatAvailKb(r.tail, mem.memTotalKb) : null) ?? mem.memAvailKb;
        } catch { /* os.freemem() 顶着 */ }
      })(),
    ]);
  }
  const p = parseProbe([
    'CORES ' + cores,
    `LOAD ${load[0].toFixed(2)} ${load[1].toFixed(2)} ${load[2].toFixed(2)}`,
    `MEM ${mem.memTotalKb} ${mem.memAvailKb}`,
    `CPU ${total > 0 ? clamp(Math.round((1 - idle / total) * 100), 0, 100) : 0}`,
    ...gpus.map(g => `GPU ${g.index}, ${g.name}, ${g.util}, ${g.memUsedMiB}, ${g.memTotalMiB}`),
    procText,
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
    const procs = machines && !localProbe ? localProcs(machines) : null;
    this.localProbe = localProbe || (() => probeLocal(machines, procs));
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
    const entryJobs = entry => toolsJobs.filter(j => j.machine === entry.id || (entry.kind === 'local' && j.machine === entry.machine?.id));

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
        const pj = buildProjects(raw.rawProcs, entryJobs(entry), raw.procProbed, raw.procLogs);
        sample = { cpu, memPct, memUsedGiB: raw.memUsedGiB, memTotalGiB: raw.memTotalGiB, vramPct, load1: raw.load1, load5: raw.load5, load15: raw.load15,
          cores: raw.cores, hasGpu, avgGpu, slots, totalSlots: slots.length, activeCount, ledgerBusy, projects: pj.projects, projectTotal: pj.projectTotal, procProbed: pj.procProbed,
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
        projects: last?.projects || [], projectTotal: last?.projectTotal ?? (last?.projects?.length || 0), procProbed: Boolean(last?.procProbed), projectsFresh: Boolean(sample),
        queueTotal: queueJobs, slotsLedger: { busy: last?.ledgerBusy ?? 0, total: entry.machine?.slots?.length || 0 },
      };
    }));
    return { target: safeTarget, at, machineIds: allEntries.map(e => e.id), machines: cards };
  }
}

module.exports = { ServerLoadMonitor, parseProbe, remoteCommand, LOCAL_ID, cpuDeltaPct, buildProjects, projectNameOf, stageFromCmd, stageFromLogLine, stageLabelFor, probeLocal, localProcs, vmStatAvailKb, SHORT_FN, UNIX_PROBE_SCRIPT, PROC_SCAN_SCRIPT, BSD_PROCS, WIN_PROCS, HISTORY_MAX };
