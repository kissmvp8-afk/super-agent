'use strict';
// 零 Token 确定性前置门禁 (2026-11-25): runs right after a write step finishes and BEFORE spending quota on the checking AI.
// Inspired by Sculptor Vet, Claude Code lifecycle hooks, and OpenAI Codex verifiable evidence:
//   1. Conflict-marker & empty-code scan on files this step touched;
//   2. Fast syntax checks: JSON.parse (.json), `node --check` (.js/.mjs/.cjs), `python3 -m py_compile` (.py);
//   3. Bounded auto-test run when the project defines a real test script (package.json scripts.test or Python unittest);
//   4. Optional web runtime smoke check (console errors / blank page) passed in via `webCheck`.
// Never modifies project files, never invokes a shell with user text, and never throws out of `run()` — returns a structured verdict:
//   { ok, problems: [plain Chinese], evidence: [short verifiable lines], summary: string, preview: object | null }.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { safeRelative } = require('./workspace');

const CONFLICT_RE = /^(?:<{7}(?: .+)?|={7}|>{7}(?: .+)?)$/m;
const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|html?|css|json)$/i;
const JS_EXT = /\.(?:js|mjs|cjs)$/i;
const TS_EXT = /\.(?:ts|tsx)$/i;
const ALLOWED_EMPTY_RE = /(?:^|\/)(?:__init__\.py|py\.typed|\.gitkeep)$/i;
const MAX_SCAN_BYTES = 2 * 1024 * 1024;
const DEFAULT_TEST_TIMEOUT_MS = 60 * 1000;
const SYNTAX_TIMEOUT_MS = 10 * 1000;
const NO_TEST_PLACEHOLDER = /no test specified/i;

// On Windows (Node 22+/24+ CVE-2024-27980 hardening), execFile() rejects .cmd/.bat shims with EINVAL unless routed via cmd.exe.
// All preflight commands use constant arguments or validated project-internal paths (never raw user text).
// The command line is quoted here and passed verbatim: with `/s /c "<line>"` cmd strips exactly the outer pair of quotes, so a
// quoted path with spaces (C:\Users\John Smith\...) survives. Node's own quoting would put the path's quotes outermost and /s
// would strip those instead. Anything cmd would still expand or split (", %, !, line breaks) is refused rather than guessed at.
const CMD_UNSAFE = /["%!\r\n]/;
function commandSpec(file, args, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(String(file || ''))) {
    const parts = [file, ...args].map(String);
    if (parts.some(a => CMD_UNSAFE.test(a))) return null;
    const quote = a => (a === '' || /[\s&()^|<>,;=]/.test(a) ? '"' + a + '"' : a);
    const comspec = (env && (env.ComSpec || env.COMSPEC)) || 'cmd.exe';
    return { file: comspec, args: ['/d', '/s', '/c', '"' + parts.map(quote).join(' ') + '"'], verbatim: true };
  }
  return { file, args };
}

// The project's own checks running now. When the app closes they end with everything they started (npm, then the test program under it).
const checks = new Set();
async function leave() {
  await Promise.all([...checks].map(async child => {
    if (process.platform === 'win32') { await new Promise(done => execFile('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, done)); return; }
    const table = await new Promise(done => execFile('ps', ['-A', '-o', 'pid=,ppid='], (error, out) => done(error ? '' : String(out))));
    const rows = table.trim().split('\n').map(l => l.trim().split(/\s+/).map(Number)), tree = [child.pid];
    for (const pid of tree) tree.push(...rows.filter(r => r[1] === pid).map(r => r[0]));   // grows while it is walked: children of children too
    for (const pid of tree) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
  }));
}

function runCmd(file, args, { cwd, env, timeout, platform = process.platform }) {
  const spec = commandSpec(file, args, { platform, env });
  if (!spec) return Promise.resolve({ ok: false, code: 1, timedOut: false, missing: true, stdout: '', stderr: '' });
  return new Promise(resolve => {
    const child = execFile(spec.file, spec.args, { cwd, env, timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
      windowsVerbatimArguments: Boolean(spec.verbatim) }, (error, stdout, stderr) => {
      checks.delete(child);
      resolve({
        ok: !error,
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        timedOut: Boolean(error && error.killed),
        // through cmd.exe a missing program is exit code 9009 ("is not recognized"), not ENOENT
        missing: Boolean(error && (error.code === 'ENOENT' || (spec.verbatim && error.code === 9009))),
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
    if (child.pid) checks.add(child);
  });
}

function shortError(text, limit = 600) {
  const clean = String(text || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim();
  if (!clean) return '';
  const lines = clean.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const picked = lines.length > 8
    ? [...lines.slice(0, 2), '…', ...lines.slice(-6)].join(' | ')
    : lines.join(' | ');
  if (picked.length <= limit) return picked;
  const head = Math.max(40, Math.floor(limit * 0.35));
  const tail = Math.max(40, limit - head - 3);
  return picked.slice(0, head) + ' … ' + picked.slice(-tail);
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// Resolve a safe relative path inside `cwd`, refusing symlinks and escapes.
function resolveInside(cwd, rel) {
  const parts = safeRelative(rel);
  if (!parts) return null;
  let cur = cwd;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  try { return fs.lstatSync(cur).isFile() ? cur : null; } catch { return null; }
}

function normalizePython(python, platform = process.platform) {
  if (python && typeof python === 'object' && typeof python.command === 'string') {
    return { file: python.command, pre: Array.isArray(python.args) ? python.args : [] };
  }
  if (typeof python === 'string' && python) return { file: python, pre: [] };
  return { file: platform === 'win32' ? 'py' : 'python3', pre: platform === 'win32' ? ['-3'] : [] };
}

function hasPytestConfig(cwd) {
  if (fs.existsSync(path.join(cwd, 'pytest.ini')) || fs.existsSync(path.join(cwd, 'conftest.py')) || fs.existsSync(path.join(cwd, 'tests', 'conftest.py'))) {
    return true;
  }
  try {
    const pyproj = fs.readFileSync(path.join(cwd, 'pyproject.toml'), 'utf8');
    if (/\[tool\.pytest/i.test(pyproj) || /\bpytest\b/i.test(pyproj)) return true;
  } catch { /* no pyproject */ }
  return false;
}

function hasGoTests(cwd) {
  if (!fs.existsSync(path.join(cwd, 'go.mod'))) return false;
  try {
    return fs.readdirSync(cwd).some(f => /_test\.go$/i.test(f));
  } catch { return false; }
}

// Detect whether the folder has a real automated test command we can run safely (constant args only).
function detectTestRunner(cwd, { platform = process.platform, python = null } = {}) {
  const pkg = readJsonSafe(path.join(cwd, 'package.json'));
  const script = pkg && pkg.scripts && typeof pkg.scripts.test === 'string' ? pkg.scripts.test.trim() : '';
  if (script && !NO_TEST_PLACEHOLDER.test(script)) {
    const hasDeps = !pkg.dependencies && !pkg.devDependencies ? true : fs.existsSync(path.join(cwd, 'node_modules'));
    if (hasDeps) {
      if (fs.existsSync(path.join(cwd, 'pnpm-lock.yaml'))) {
        return { kind: 'pnpm', file: platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args: ['test'], label: 'pnpm test' };
      }
      if (fs.existsSync(path.join(cwd, 'yarn.lock'))) {
        return { kind: 'yarn', file: platform === 'win32' ? 'yarn.cmd' : 'yarn', args: ['test', '--silent'], label: 'yarn test' };
      }
      return { kind: 'npm', file: platform === 'win32' ? 'npm.cmd' : 'npm', args: ['test', '--silent'], label: 'npm test' };
    }
  }
  const hasFiles = (dir, re) => {
    try { return fs.existsSync(dir) && fs.readdirSync(dir).some(f => re.test(f)); } catch { return false; }
  };
  const hasUnittestFiles = hasFiles(path.join(cwd, 'tests'), /^test_.*\.py$/i) || hasFiles(cwd, /^test_.*\.py$/i);
  const hasPytestFiles = hasUnittestFiles || hasFiles(path.join(cwd, 'tests'), /_test\.py$/i) || hasFiles(cwd, /_test\.py$/i);
  // Only recognize *_test.py when pytest is configured; unittest discover defaults to test*.py and exits 5 on 0 tests in Python 3.12+.
  if (hasPytestFiles && hasPytestConfig(cwd)) {
    const py = normalizePython(python, platform);
    return {
      kind: 'pytest',
      file: py.file,
      args: [...py.pre, '-m', 'pytest', '-q'],
      label: 'pytest',
      fallback: hasUnittestFiles
        ? { kind: 'python', file: py.file, args: [...py.pre, '-m', 'unittest', 'discover', '-q'], label: 'python unittest' }
        : null,
    };
  }
  if (hasUnittestFiles) {
    const py = normalizePython(python, platform);
    return { kind: 'python', file: py.file, args: [...py.pre, '-m', 'unittest', 'discover', '-q'], label: 'python unittest' };
  }
  if (hasGoTests(cwd)) {
    return { kind: 'go', file: platform === 'win32' ? 'go.exe' : 'go', args: ['test', './...'], label: 'go test' };
  }
  if (fs.existsSync(path.join(cwd, 'Cargo.toml')) && (fs.existsSync(path.join(cwd, 'tests')) || fs.existsSync(path.join(cwd, 'src')))) {
    return { kind: 'cargo', file: platform === 'win32' ? 'cargo.exe' : 'cargo', args: ['test', '--quiet'], label: 'cargo test' };
  }
  return null;
}

async function run({ cwd, files = [], env = process.env, platform = process.platform, node = process.execPath, python = null,
  runTests = true, trials = [], testTimeout = DEFAULT_TEST_TIMEOUT_MS, webCheck = null, gatesFrom = null, regressions = [] } = {}) {
  trials = [...(trials || []), ...(regressions || [])];
  const problems = [];
  const evidence = [];
  let preview = null;
  let checkedFiles = 0, testsPassed = false;

  if (!cwd || !fs.existsSync(cwd)) return { ok: true, problems, evidence, summary: '', preview: null };

  const uniqueFiles = [...new Set(Array.isArray(files) ? files : [])].slice(0, 200);
  const pyFiles = [];
  let touchedTs = false;
  let touchedGo = false;
  let touchedRs = false;

  for (const rel of uniqueFiles) {
    const full = resolveInside(cwd, rel);
    if (!full) continue;
    const stat = fs.lstatSync(full);
    if (stat.size === 0 && CODE_EXT.test(rel) && !ALLOWED_EMPTY_RE.test(rel)) {
      problems.push('文件 ' + rel + ' 是空的，像是没写完，请补全后再提交');
      continue;
    }
    if (stat.size > MAX_SCAN_BYTES) continue;
    let buf;
    try { buf = fs.readFileSync(full); } catch { continue; }
    if (buf.includes(0)) continue;   // binary file
    const text = buf.toString('utf8');
    if (CONFLICT_RE.test(text)) {
      problems.push('文件 ' + rel + ' 里还留着合并冲突标记（<<<<<<< / ======= / >>>>>>>），请清理并保留正确内容');
      continue;
    }
    if (/\.json$/i.test(rel)) {
      checkedFiles += 1;
      try { JSON.parse(text); } catch (error) {
        problems.push('JSON 文件 ' + rel + ' 格式有语法错误：' + shortError(error.message, 160));
      }
    } else if (JS_EXT.test(rel)) {
      checkedFiles += 1;
      // In the app, process.execPath is the app itself: without ELECTRON_RUN_AS_NODE it would start another copy of the app
      // instead of checking the file (plain Node ignores the variable).
      const r = await runCmd(node, ['--check', full], { cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: SYNTAX_TIMEOUT_MS, platform });
      if (!r.ok && !r.missing) {
        problems.push('脚本 ' + rel + ' 有语法错误：' + shortError(r.stderr || r.stdout));
      }
    } else if (/\.py$/i.test(rel)) {
      checkedFiles += 1;
      pyFiles.push(rel);
    } else if (TS_EXT.test(rel)) {
      checkedFiles += 1;
      touchedTs = true;
    } else if (/\.go$/i.test(rel)) {
      checkedFiles += 1;
      touchedGo = true;
    } else if (/\.rs$/i.test(rel)) {
      checkedFiles += 1;
      touchedRs = true;
    }
  }

  if (pyFiles.length) {
    const py = normalizePython(python, platform);
    for (const rel of pyFiles.slice(0, 40)) {
      const full = resolveInside(cwd, rel);
      if (!full) continue;
      const r = await runCmd(py.file, [...py.pre, '-m', 'py_compile', full], { cwd, env, timeout: SYNTAX_TIMEOUT_MS, platform });
      if (r.missing) break;
      if (!r.ok) problems.push('Python 文件 ' + rel + ' 有语法错误：' + shortError(r.stderr || r.stdout));
    }
  }

  // Multi-language static/type checks (bounded, skipped silently if toolchain is absent; cold-start timeouts only record a note
  // so first-time dependency builds like cargo check never falsely bounce a valid module).
  if (touchedTs && problems.length === 0 && fs.existsSync(path.join(cwd, 'tsconfig.json'))) {
    const tscBin = path.join(cwd, 'node_modules', '.bin', platform === 'win32' ? 'tsc.cmd' : 'tsc');
    if (fs.existsSync(tscBin)) {
      const r = await runCmd(tscBin, ['--noEmit', '--pretty', 'false'], { cwd, env: { ...env, CI: '1' }, timeout: testTimeout, platform });
      if (r.timedOut) evidence.push('TypeScript 类型检查（tsc --noEmit）超时已跳过，交给复核 AI 继续检查');
      else if (!r.ok && !r.missing) problems.push('TypeScript 类型检查未通过：' + shortError(r.stdout || r.stderr, 320));
      else if (r.ok) evidence.push('TypeScript 类型检查（tsc --noEmit）通过');
    }
  }
  if (touchedGo && problems.length === 0 && fs.existsSync(path.join(cwd, 'go.mod'))) {
    const r = await runCmd(platform === 'win32' ? 'go.exe' : 'go', ['vet', './...'], { cwd, env, timeout: testTimeout, platform });
    if (r.timedOut) evidence.push('Go 静态检查（go vet）超时已跳过，交给复核 AI 继续检查');
    else if (!r.ok && !r.missing) problems.push('Go 静态检查未通过：' + shortError(r.stderr || r.stdout, 320));
    else if (r.ok) evidence.push('Go 静态检查（go vet）通过');
  }
  if (touchedRs && problems.length === 0 && fs.existsSync(path.join(cwd, 'Cargo.toml'))) {
    const r = await runCmd(platform === 'win32' ? 'cargo.exe' : 'cargo', ['check', '--quiet'], { cwd, env, timeout: testTimeout, platform });
    if (r.timedOut) evidence.push('Rust 编译检查（cargo check）超时已跳过，交给复核 AI 继续检查');
    else if (!r.ok && !r.missing) problems.push('Rust 编译检查未通过：' + shortError(r.stderr || r.stdout, 320));
    else if (r.ok) evidence.push('Rust 编译检查（cargo check）通过');
  }

  // Project-level declared hard gates (.super-agent/gates.json): strictly whitelisted patterns, required files & npm scripts.
  // They are read from the user's own project folder, never from the work copy: the AI being checked must not write its own gates
  // (and the work copy does not carry .super-agent/ at all).
  const { readProjectGates, globMatch } = require('./context-rules');
  const projectGates = readProjectGates(gatesFrom || cwd);
  const reportGate = (sev, msg) => {
    if (sev === 'warn') evidence.push('软提示：' + msg);
    else problems.push('项目硬门禁拦截：' + msg);
  };
  for (const rf of projectGates.requireFiles) {
    if (!resolveInside(cwd, rf.path)) reportGate(rf.severity, rf.message);
  }
  if (projectGates.forbidPatterns.length) {
    for (const rel of uniqueFiles) {
      const full = resolveInside(cwd, rel);
      if (!full) continue;
      let text = '';
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.size > MAX_SCAN_BYTES) continue;
        const buf = fs.readFileSync(full);
        if (buf.includes(0)) continue;
        text = buf.toString('utf8');
      } catch { continue; }
      for (const fp of projectGates.forbidPatterns) {
        if (fp.glob && !globMatch(fp.glob, rel)) continue;
        try {
          if (new RegExp(fp.pattern).test(text)) reportGate(fp.severity, rel + ' — ' + fp.message);
        } catch { /* invalid regex already filtered */ }
      }
    }
  }

  if (checkedFiles > 0 && problems.length === 0) {
    evidence.push('基础语法和冲突检查通过（检查了 ' + checkedFiles + ' 个代码/配置文件）');
  }

  // Only run automated tests & whitelisted npm gate scripts when syntax and static gates are clean.
  if (runTests && problems.length === 0) {
    let runner = detectTestRunner(cwd, { platform, python });
    if (runner) {
      let r = await runCmd(runner.file, runner.args, { cwd, env: { ...env, CI: '1', FORCE_COLOR: '0' }, timeout: testTimeout, platform });
      // If pytest module is missing in the Python environment, fall back to unittest only when test_*.py exists; otherwise skip cleanly.
      if (runner.kind === 'pytest' && !r.ok && /No module named pytest/i.test(r.stderr || r.stdout)) {
        if (runner.fallback) {
          runner = runner.fallback;
          r = await runCmd(runner.file, runner.args, { cwd, env: { ...env, CI: '1', FORCE_COLOR: '0' }, timeout: testTimeout, platform });
        } else {
          r = { ok: true, missing: true };
        }
      }
      if (r.missing) {
        // environment doesn't have the runner binary: skip quietly
      } else if (r.timedOut) {
        problems.push('自动测试（' + runner.label + '）运行超时（超过 ' + Math.round(testTimeout / 1000) + ' 秒），请检查是否有死循环或未关闭的服务');
      } else if (!r.ok) {
        problems.push('自动测试（' + runner.label + '）没有通过：' + shortError(r.stderr || r.stdout, 1200));
      } else {
        testsPassed = true;
        evidence.push('自动测试（' + runner.label + '）运行通过');
      }
    }
    if (projectGates.npmScripts.length && problems.length === 0) {
      const pkg = readJsonSafe(path.join(cwd, 'package.json'));
      const npmBin = platform === 'win32' ? 'npm.cmd' : 'npm';
      for (const g of projectGates.npmScripts) {
        if (!pkg || !pkg.scripts || typeof pkg.scripts[g.script] !== 'string') continue;
        const r = await runCmd(npmBin, ['run', g.script, '--silent'], { cwd, env: { ...env, CI: '1', FORCE_COLOR: '0' }, timeout: testTimeout, platform });
        if (r.missing) break;
        if (r.timedOut) reportGate(g.severity, g.label + ' 运行超时');
        else if (!r.ok) reportGate(g.severity, g.label + ' 失败：' + shortError(r.stderr || r.stdout, 260));
        else evidence.push('项目硬门禁（' + g.label + '）通过');
      }
    }

    // Micro-Benchmark Probe (开发层微实验探针): user-declared numeric thresholds in <project>/.super-agent/probes.json,
    // evaluated deterministically against super_agent_metrics.json (reusing research floor's numeric verdict semantics).
    if (problems.length === 0) {
      const probes = readProjectProbes(gatesFrom || cwd);
      const pkg = probes.length ? readJsonSafe(path.join(cwd, 'package.json')) : null;
      const npmBin = platform === 'win32' ? 'npm.cmd' : 'npm';
      for (const probe of probes) {
        if (probe.npmScript && pkg && pkg.scripts && typeof pkg.scripts[probe.npmScript] === 'string') {
          const r = await runCmd(npmBin, ['run', probe.npmScript, '--silent'], { cwd, env: { ...env, CI: '1', FORCE_COLOR: '0' }, timeout: testTimeout, platform });
          if (r.timedOut) { problems.push(`微实验探针「${probe.name}」运行超时`); continue; }
          if (!r.ok && !r.missing) { problems.push(`微实验探针「${probe.name}」执行失败：${shortError(r.stderr || r.stdout, 220)}`); continue; }
        }
        const mPath = resolveInside(cwd, probe.metricsFile);
        if (!mPath) continue;
        const metrics = readJsonSafe(mPath);
        if (!metrics || typeof metrics !== 'object') {
          problems.push(`微实验探针「${probe.name}」指标文件 ${probe.metricsFile} 格式无法解析`);
          continue;
        }
        const bag = metrics.metrics && typeof metrics.metrics === 'object' ? metrics.metrics : metrics;
        const passedParts = [];
        for (const t of probe.thresholds) {
          const raw = bag[t.key];
          if (typeof raw !== 'number' || !Number.isFinite(raw)) {
            problems.push(`微实验探针「${probe.name}」缺少数值指标 ${t.label}（${t.key}）`);
            continue;
          }
          const okNum = t.op === '<=' ? raw <= t.target : raw >= t.target;
          const opSym = t.op === '<=' ? '≤' : '≥';
          const unit = t.unit ? ' ' + t.unit : '';
          if (okNum) passedParts.push(`${t.label}=${raw}${unit} (${opSym} ${t.target}${unit})`);
          else problems.push(`微实验探针「${probe.name}」未达标：${t.label} 当前 ${raw}${unit}（要求 ${opSym} ${t.target}${unit}）`);
        }
        if (passedParts.length && problems.length === 0) {
          evidence.push(`微实验探针「${probe.name}」通过：${passedParts.join('，')}`);
        }
      }
    }
  }

  // Optional headless web smoke check & screenshot capture (preview.js).
  if (typeof webCheck === 'function' && problems.length === 0) {
    try {
      preview = await webCheck(cwd, uniqueFiles);
      if (preview && preview.captured) {
        if (preview.errors && preview.errors.length) {
          problems.push('自动打开网页试跑时出现报错：' + preview.errors.slice(0, 3).join('；'));
        } else if (preview.blank) {
          evidence.push('网页已自动离屏打开试跑（无控制台报错，目前页面没有可见文字或元素，截图已保存）');
        } else {
          evidence.push('网页已自动离屏打开试跑，无控制台报错，已自动保存电脑与手机截图');
        }
      }
    } catch {
      // preview failure is non-fatal when no browser runtime exists
    }
  }

  for (const trial of trials || []) {
    const report = preview?.trials?.find(row => row.criterion === trial.criterion);
    const label = '验收 ' + trial.criterion + '「' + trial.text + '」';
    if (!report) {
      problems.push(label + '未能自动试玩，请核对本轮的静态网页入口和试玩步骤');
    } else if (!report.passed) {
      problems.push(label + '试玩未通过：' + report.steps.join(' → ') + '。' + report.error);
    } else {
      evidence.push(label + '实际试玩通过：' + report.steps.join(' → '));
    }
  }
  const ok = problems.length === 0;
  const summary = ok ? evidence.join('；') : problems.join('\n');
  return { ok, testsPassed, problems: problems.slice(0, 8), evidence, summary, preview };
}

function readProjectProbes(projectFolder) {
  if (!projectFolder) return [];
  const file = path.join(projectFolder, '.super-agent', 'probes.json');
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 32 * 1024) return [];
  } catch { return []; }
  const raw = readJsonSafe(file);
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.probes) ? raw.probes : []);
  const out = [];
  for (const p of list.slice(0, 4)) {
    if (!p || typeof p !== 'object') continue;
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 40) : '指标探针';
    const metricsFile = typeof p.metricsFile === 'string' && p.metricsFile.trim() ? p.metricsFile.trim() : 'super_agent_metrics.json';
    const npmScript = typeof p.npmScript === 'string' && /^[A-Za-z0-9:_-]{1,40}$/.test(p.npmScript) ? p.npmScript : null;
    const thresholds = (Array.isArray(p.thresholds) ? p.thresholds : []).slice(0, 6)
      .filter(t => t && typeof t.key === 'string' && t.key.trim() && ['<=', '>='].includes(t.op) && typeof t.target === 'number' && Number.isFinite(t.target))
      .map(t => ({
        key: t.key.trim().slice(0, 40),
        label: typeof t.label === 'string' && t.label.trim() ? t.label.trim().slice(0, 30) : t.key.trim(),
        op: t.op,
        target: t.target,
        unit: typeof t.unit === 'string' ? t.unit.trim().slice(0, 12) : '',
      }));
    if (thresholds.length) out.push({ name, metricsFile, npmScript, thresholds });
  }
  return out;
}

module.exports = { leave, run, detectTestRunner, readProjectProbes, commandSpec, CONFLICT_RE, shortError };
