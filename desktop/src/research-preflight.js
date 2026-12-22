'use strict';
// Deterministic, zero-token preflight checks for the research floor:
//   1. checkSnapshot(): catches syntax errors and merge conflict markers in changed files BEFORE starting GPU/SSH/paid runs.
//   2. validateMetricsContract(): validates parsed super_agent_metrics.json against confirmed thresholds, protocol, seed, and
//      fixed-budget comparison requirements so contract bugs route into structured auto-recovery instead of silent stuck/missing runs.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const TEXT_EXTS = new Set(['.py', '.js', '.mjs', '.cjs', '.ts', '.json', '.yaml', '.yml', '.sh']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs']);
const CONFLICT_RE = /^(?:<{7}(?: |\r?$)|={7}\r?$|>{7}(?: |\r?$))/m;
const MAX_CHECK_BYTES = 1024 * 1024;
const SYNTAX_TIMEOUT_MS = 10000;

async function runCheck(cmd, args, cwd) {
  try {
    await execFileAsync(cmd, args, { cwd, timeout: SYNTAX_TIMEOUT_MS, maxBuffer: 512 * 1024, windowsHide: true });
    return { ok: true };
  } catch (err) {
    if (err.code === 'ENOENT') return { ok: true, skipped: true };
    const detail = String(err.stderr || err.stdout || err.message || '').trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 240);
    return { ok: false, detail };
  }
}

// Inspect only files modified/added in this round's commit snapshot. Zero false positives on untouched repo files.
async function checkSnapshot(snapDir, changedFiles = [], { python = process.env.SUPER_AGENT_PYTHON || 'python3', node = process.execPath } = {}) {
  const problems = [];
  if (!snapDir || !Array.isArray(changedFiles) || !changedFiles.length) return { ok: true, problems };
  const pyFiles = [];
  for (const entry of changedFiles) {
    if (!entry || entry.status === 'D' || typeof entry.path !== 'string') continue;
    const rel = entry.path;
    const ext = path.extname(rel).toLowerCase();
    if (!TEXT_EXTS.has(ext)) continue;
    const full = path.join(snapDir, ...rel.split('/'));
    let stat;
    try { stat = fs.lstatSync(full); } catch { continue; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_CHECK_BYTES) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (CONFLICT_RE.test(text)) {
      problems.push('文件 ' + rel + ' 包含未解决的合并冲突标记（<<<<<<< / ======= / >>>>>>>），请先清理');
      continue;
    }
    if (ext === '.json') {
      try { JSON.parse(text); } catch (err) {
        problems.push('JSON 文件 ' + rel + ' 语法无效：' + String(err.message || err).slice(0, 160));
      }
    } else if (JS_EXTS.has(ext)) {
      const res = await runCheck(node, ['--check', full], snapDir);
      if (!res.ok) problems.push('脚本 ' + rel + ' 存在 JS 语法错误：' + res.detail);
    } else if (ext === '.py') {
      pyFiles.push({ rel, full });
    }
  }
  if (pyFiles.length) {
    // Compile all changed Python files in one interpreter invocation to keep preflight fast.
    const checkScript = 'import py_compile, sys\nfor p in sys.argv[1:]:\n py_compile.compile(p, doraise=True)\n';
    const batch = await runCheck(python, ['-B', '-c', checkScript, ...pyFiles.map(f => f.full)], snapDir);
    if (!batch.ok) {
      for (const { rel, full } of pyFiles) {
        const one = await runCheck(python, ['-B', '-c', checkScript, full], snapDir);
        if (!one.ok) problems.push('脚本 ' + rel + ' 存在 Python 语法错误：' + one.detail);
      }
      if (!problems.length) problems.push('Python 语法预检未通过：' + batch.detail);
    }
  }
  return { ok: problems.length === 0, problems };
}

// Validate parsed super_agent_metrics.json against confirmed thresholds, protocol, seed, and fixed-budget rules.
// Scientific failures (metrics missing target or protocol status === 'below') are valid measurements and NEVER contract errors.
function validateMetricsContract(data, {
  thresholds = [],
  protocol = null,
  coverage = null,
  completeCoverage = false,
  expectedSeed = null,
  allowDeclared = false,
  optimization = null,
  expectedBudget = null,
} = {}) {
  const issues = [];
  const metrics = data?.metrics && typeof data.metrics === 'object' ? data.metrics : {};
  const metricKeys = Object.keys(metrics);
  const controls = require('./research-protocol').checkControls(data?.controls);
  if (!controls.ok) issues.push({ code: 'control-failed', message: '阳性或阴性对照未通过，整批实测无效：' + controls.failed.join('、') });

  // 1. Confirmed protocol checks (tita-braking-v1 or groups)
  if (protocol) {
    if (!Array.isArray(data?.trials) || data.trials.length === 0) {
      issues.push({
        code: 'missing-protocol-trials',
        message: '已确认固定评测协议，但 super_agent_metrics.json 未输出 trials 逐例数据，无法按协议核对。',
      });
    } else if (coverage && coverage.planned > 0) {
      const validMeasured = (coverage.counts?.passed || 0) + (coverage.counts?.below || 0);
      if (completeCoverage && validMeasured > 0 && validMeasured < coverage.planned)
        issues.push({ code: 'incomplete-protocol-trials', message: '与 A0 比较须完成全部计划病例，当前实测 ' + validMeasured + '/' + coverage.planned });
      if (validMeasured === 0) {
        const reasons = [...new Set((coverage.rows || []).map(row => row.reason).filter(Boolean))].slice(0, 3);
        const unexpected = coverage.unexpected?.length ? '；另有 ' + coverage.unexpected.length + ' 条计划外条目' : '';
        issues.push({
          code: 'malformed-protocol-trials',
          message: '已确认协议的 trials 全部未能形成有效实测（0/' + coverage.planned + '）'
            + (reasons.length ? '：' + reasons.join('；') : '') + unexpected + '。请检查评估脚本输出的 trials 字段与协议是否一致。',
        });
      }
    }
  }

  // 2. Confirmed threshold keys check (skipped if a valid protocol measurement already covers this run)
  const hasProtocolMeasurement = Boolean(protocol && coverage && ((coverage.counts?.passed || 0) + (coverage.counts?.below || 0)) > 0);
  if (Array.isArray(thresholds) && thresholds.length > 0 && !hasProtocolMeasurement) {
    const present = thresholds.filter(t => Number.isFinite(metrics[t.key]));
    if (present.length === 0) {
      const expected = thresholds.map(t => t.key).join('、');
      const actual = metricKeys.length ? metricKeys.slice(0, 8).join('、') : '无';
      issues.push({
        code: 'missing-thresholds',
        message: '评估结果缺少已确认的全部门槛指标（期望：' + expected + '；实际输出：' + actual + '），请检查评估脚本写入 super_agent_metrics.json 的 metrics 键名。',
      });
    } else if (present.length < thresholds.length) {
      // A metric the script never wrote is not a result below target: without this the round reads as 未达标 and the next
      // round changes the method to chase a number that is simply missing.
      const missing = thresholds.filter(t => !Number.isFinite(metrics[t.key])).map(t => t.key).join('、');
      issues.push({
        code: 'missing-some-thresholds',
        message: '评估结果缺少门槛指标 ' + missing + '（已输出：' + present.map(t => t.key).join('、') + '），请让评估脚本把它们写入 super_agent_metrics.json 的 metrics。',
      });
    }
  }

  // 3. Fixed-budget comparison contract (PR #240 research-comparison)
  if (optimization) {
    if (!Number.isFinite(metrics[optimization.key])) {
      issues.push({
        code: 'missing-objective',
        message: '固定训练量比较要求在 metrics 中输出目标指标 "' + optimization.key + '"，当前缺失或非有限数值。',
      });
    }
    const actualBudget = metrics[optimization.budgetKey];
    if (!Number.isFinite(actualBudget)) {
      issues.push({
        code: 'missing-budget',
        message: '固定训练量比较要求在 metrics 中上报实测训练量 "' + optimization.budgetKey + '"'
          + (expectedBudget != null ? '（期望 ' + expectedBudget + '）' : '') + '，当前缺失。',
      });
    } else if (expectedBudget != null && actualBudget !== expectedBudget) {
      issues.push({
        code: 'budget-mismatch',
        message: '实测训练量 "' + optimization.budgetKey + '" 为 ' + actualBudget + '，与本轮约定的 ' + expectedBudget + ' 不一致。',
      });
    }
  }

  // 4. Independent seed echo contract when SUPER_AGENT_SEED was explicitly assigned
  // A run that trained several seeds itself (seedRuns) answers for the assigned one when that seed is among them.
  const reportedSeeds = Array.isArray(data?.seedRuns) && data.seedRuns.length ? data.seedRuns.map(s => s.seed)
    // A list of seeds beside one summed-up number keeps the measurement valid (nobody pays for the training twice), but it is
    // never credited as independent seeds: Research._accept marks the run seedIgnored.
    : [data?.seed, ...(allowDeclared && Array.isArray(data?.seedsDeclared) ? data.seedsDeclared : [])];
  if (Number.isInteger(expectedSeed) && !reportedSeeds.includes(expectedSeed)) {
    issues.push({
      code: 'seed-mismatch',
      message: '本轮指定随机种子 SUPER_AGENT_SEED=' + expectedSeed + '，但评估结果报告的 seed 为 '
        + (reportedSeeds.filter(x => x != null).join('、') || '空') + '。请让训练与评估脚本读取 SUPER_AGENT_SEED 并写入 super_agent_metrics.json 的 seed 字段。',
    });
  }

  return { ok: issues.length === 0, issues };
}

function formatContractProblems(issues) {
  return '评估结果未满足已确认的实验契约：\n' + issues.map(i => '- ' + i.message).join('\n');
}

module.exports = { checkSnapshot, validateMetricsContract, formatContractProblems };
