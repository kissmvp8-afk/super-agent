'use strict';
// 运行轨迹落盘（W1）：把 run-trace.js 脱敏后的 RunTrace v1 按 UTC 日期追加到 <dir>/<YYYY-MM-DD>.jsonl，供 scripts/eval-compare.js 和
// 后台监控读取。只留编号、数字和代号。这里的任何失败都不往外抛，记不下来也不能耽误正事。
const fs = require('node:fs');
const path = require('node:path');
const { projectId } = require('../attention');
const { fromFlowReport, redactTrace, validateTrace, serializeJsonl } = require('./run-trace');

const KEEP_DAYS = 30;
const DAY = 24 * 3600 * 1000;
const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const utcDate = ms => new Date(ms).toISOString().slice(0, 10);

function create({ dir, now = () => Date.now(), keepDays = KEEP_DAYS, enabled = true } = {}) {
  const on = Boolean(enabled && dir);
  const seen = new Set();
  let cleaned = null;   // the UTC date of the last clean-up: once a day is enough

  function clean(today) {
    if (cleaned === today) return;
    cleaned = today;
    const oldest = utcDate(Date.parse(today) - keepDays * DAY);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* none yet */ }
    for (const name of names) {
      const date = FILE.exec(name)?.[1];   // only files this sink names itself
      if (date && date < oldest) try { fs.unlinkSync(path.join(dir, name)); } catch { /* tried again tomorrow */ }
    }
  }

  function write(trace, forbid, finishedAt) {
    const row = redactTrace(trace, forbid);
    validateTrace(row);
    const line = serializeJsonl([row], forbid);
    // Both arms of one frozen task may end at the same moment. Without a finish time only an identical row is a repeat.
    const key = JSON.stringify([row.projectKey, row.taskId, row.arm, finishedAt ?? line]);
    if (seen.has(key)) return false;
    const today = utcDate(now());
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(path.join(dir, today + '.jsonl'), line, { encoding: 'utf8', mode: 0o600 });
    seen.add(key);   // only what is really on disk counts as written
    clean(today);
    return true;
  }

  // Both say whether a new line was written. trace.finishedAt is only the key for repeats and never reaches the file.
  function appendTrace(trace, forbid = []) {
    if (!on) return false;
    try { return write(trace, forbid, trace.finishedAt); } catch { return false; }
  }

  // extra: the meta of fromFlowReport, plus folder (kept as a one-way code) and finishedAt. A run nobody labelled is the product as it
  // ships, so it counts as the baseline.
  function appendFromFlowReport(report, extra = {}) {
    if (!on) return false;
    try {
      const { folder, finishedAt = report.end, ...meta } = extra ?? {};
      const trace = fromFlowReport(report, { projectKey: folder ? projectId(folder) : 'unknown', arm: 'baseline',
        route: report.leadBand ? 'lead' : 'ledger', ...meta });
      return write(trace, meta.forbid, finishedAt);
    } catch { return false; }
  }

  if (on) try { clean(utcDate(now())); } catch { /* a clock that cannot be read */ }
  return { appendFromFlowReport, appendTrace, dir: on ? dir : null, enabled: on };
}

module.exports = { create, KEEP_DAYS };
