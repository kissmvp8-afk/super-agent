'use strict';
// Measurements that no training command produces: questionnaires, wet-lab readouts and measurements taken by hand. A research room
// whose roadmap says collection: 'manual' has no train/eval commands; each round waits for the person to enter one batch of data
// (a pasted or chosen CSV/TSV table, or numbers typed per metric). This file turns that batch into the same round data the machine
// path produces (metrics, replicates per independent unit), so the app's own threshold judgement, the statistics in the critique,
// the paper's {{F}} facts and the repro archive all read it unchanged.
//
// Every batch gets a record id (M- plus the first 8 hex of its SHA-256): the paper cites that id next to each number, and the
// raw table is kept byte for byte in the app data folder (<request>.records/<id>.csv), never in the user's project.
//
//   parseTable(text)                       -> { header, rows }          (CSV or TSV, quotes, BOM; throws RecordError)
//   fromValues(values, thresholds)         -> CSV text for numbers typed per metric
//   summarize(table, thresholds)           -> { data, columns, ignored, units, groups }
//   build({ text, kind, note, file, ... }) -> { record, data, raw }
//   words(record)                          -> one line for prompts and the log

const crypto = require('node:crypto');
const protocol = require('./research-protocol');

class RecordError extends Error {}

const KINDS = { survey: '问卷', wetlab: '湿实验', manual: '人工测量', field: '现场观测' };
const LIMITS = { bytes: 2 * 1024 * 1024, rows: 5000, columns: 40, note: 400 };
const ID_HEADER = /^(id|no|编号|序号|样本|样本编号|样品|样品编号|受试者|被试|被试编号|subject|subject_?id|participant|participant_?id|sample|sample_?id|entity|entity_?id|unit)$/i;
const GROUP_HEADER = /^(group|组|组别|分组|condition|arm|处理|处理组)$/i;
const KEY = /^[A-Za-z][A-Za-z0-9_.\-/]{0,59}$/;

function clean(value, limit) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, limit);
}

// RFC 4180 style: quoted cells may hold the delimiter, quotes ("") and line breaks. The delimiter is a tab when the header has one,
// else a comma (a full-width comma counts as a comma: tables typed in Chinese input methods use it).
function parseTable(text) {
  if (typeof text !== 'string' || !text.trim()) throw new RecordError('没有收到数据');
  if (Buffer.byteLength(text) > LIMITS.bytes) throw new RecordError('表格太大了，一次最多 2 MB，请分批录入');
  const body = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const firstLine = body.slice(0, body.indexOf('\n') < 0 ? body.length : body.indexOf('\n'));
  const tab = firstLine.includes('\t');
  const isDelimiter = ch => tab ? ch === '\t' : ch === ',' || ch === '，';
  const rows = [];
  let row = [], cell = '', quoted = false, wasQuoted = false;
  const endCell = () => { row.push(wasQuoted ? cell : cell.trim()); cell = ''; wasQuoted = false; };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"' && !cell.trim()) { quoted = true; wasQuoted = true; cell = ''; }
    else if (isDelimiter(ch)) endCell();
    else if (ch === '\n') {
      endCell();
      if (row.some(c => c !== '')) rows.push(row);
      row = [];
      if (rows.length > LIMITS.rows + 1) throw new RecordError('一次最多录入 ' + LIMITS.rows + ' 行，请分批录入');
    } else cell += ch;
  }
  if (quoted) throw new RecordError('表格里有没配对的引号');
  endCell();
  if (row.some(c => c !== '')) rows.push(row);
  if (rows.length < 2) throw new RecordError('表格至少要有一行表头和一行数据');
  const header = rows[0].map(h => clean(h, 60));
  if (header.length > LIMITS.columns) throw new RecordError('一次最多 ' + LIMITS.columns + ' 列');
  if (header.some(h => !h)) throw new RecordError('表头有空的列名');
  if (new Set(header.map(h => h.toLowerCase())).size !== header.length) throw new RecordError('表头有重复的列名');
  return { header, rows: rows.slice(1).map(r => header.map((_, i) => r[i] ?? '')) };
}

// Numbers typed per metric (one value per sample, in order): sample i of every metric is the same unit.
function fromValues(values, thresholds) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new RecordError('没有收到数据');
  const columns = [];
  for (const t of thresholds) {
    const raw = values[t.key];
    if (raw == null || String(raw).trim() === '') continue;
    const list = String(raw).split(/[\s,，;；、]+/).filter(Boolean);
    if (list.length > LIMITS.rows) throw new RecordError('一次最多录入 ' + LIMITS.rows + ' 个数');
    columns.push([t.key, list]);
  }
  if (!columns.length) throw new RecordError('请至少填一个指标的实测数');
  const n = Math.max(...columns.map(([, list]) => list.length));
  const lines = [['id', ...columns.map(([k]) => k)].join(',')];
  for (let i = 0; i < n; i++) lines.push([String(i + 1), ...columns.map(([, list]) => list[i] ?? '')].join(','));
  return lines.join('\n') + '\n';
}

function number(cell) {
  const s = String(cell).trim().replace(/[−－]/g, '-');
  if (!s || /^(na|n\/a|nan|null|-|—|\?|？|\.|缺失|无)$/i.test(s)) return null;   // ? and . : the missing marks of UCI and SAS/Stata tables
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?%?$/.test(s)) return undefined;
  const v = Number(s.replace(/%$/, ''));
  return Number.isFinite(v) ? v : undefined;
}

function spread(values) {
  const n = values.length, mean = values.reduce((a, b) => a + b, 0) / n;
  const sd = n > 1 ? Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  return { n, mean, sd };
}

// Which column is which: the unit's id, its group, then each threshold by key or by its label (people write 「满意度」, not
// satisfaction). Other numeric columns with a plain key are kept as extra metrics; the rest are listed as ignored.
function summarize(table, thresholds) {
  const lower = h => h.toLowerCase();
  const idAt = table.header.findIndex(h => ID_HEADER.test(h));
  const groupAt = table.header.findIndex(h => GROUP_HEADER.test(h));
  const columns = [], ignored = [];
  table.header.forEach((h, i) => {
    if (i === idAt || i === groupAt) return;
    const t = thresholds.find(t => lower(t.key) === lower(h) || (t.label && t.label === h) || (t.label && t.unit && h === t.label + '（' + t.unit + '）'));
    if (t) columns.push({ at: i, key: t.key, header: h });
    else if (KEY.test(h)) columns.push({ at: i, key: h, header: h });
    else ignored.push(h);
  });
  if (new Set(columns.map(c => c.key)).size !== columns.length) throw new RecordError('有两列对应同一个指标');
  const missingKeys = thresholds.filter(t => !columns.some(c => c.key === t.key));
  if (missingKeys.length === thresholds.length) {
    throw new RecordError('表格里找不到要判断的指标列。列名请写指标名（' + thresholds.map(t => t.label || t.key).join('、') + '）或它的英文 key');
  }
  const samples = [], groups = new Map();
  let blanks = 0;
  table.rows.forEach((row, r) => {
    const entityId = idAt >= 0 && clean(row[idAt], 80) ? clean(row[idAt], 80) : 'row-' + (r + 1);
    const group = groupAt >= 0 ? clean(row[groupAt], 40) : '';
    const sample = { entityId };
    for (const c of columns) {
      const v = number(row[c.at]);
      if (v === undefined) throw new RecordError('第 ' + (r + 2) + ' 行「' + c.header + '」不是数字：' + clean(row[c.at], 30));
      if (v === null) { blanks++; continue; }
      sample[c.key] = v;
    }
    samples.push(sample);
    if (group) {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(sample);
    }
  });
  const metrics = {}, replicates = {};
  for (const c of columns) {
    const summary = protocol.aggregateReplicates(samples, c.key);
    if (!summary.independentN) continue;
    replicates[c.key] = summary;
    metrics[c.key] = summary.mean;
  }
  for (const t of thresholds) if (columns.some(c => c.key === t.key) && !Number.isFinite(metrics[t.key])) {
    throw new RecordError('「' + (t.label || t.key) + '」这一列没有可用的数字');
  }
  const data = { metrics, curves: {}, replicates, mode: 'manual' };
  // Group means and, for two groups, the Welch comparison of the second against the first (the reference the person listed first).
  if (groups.size >= 2) {
    if (groups.size > 12) throw new RecordError('分组太多了（最多 12 组）');
    const byGroup = {};
    for (const [name, rows] of groups) {
      byGroup[name] = {};
      for (const c of columns) {
        const values = protocol.aggregateReplicates(rows, c.key).values;
        if (values.length) byGroup[name][c.key] = { ...spread(values), values };
      }
    }
    data.groups = byGroup;
    const [reference, other] = [...groups.keys()];
    const ids = new Set(groups.get(reference).map(row => row.entityId));
    if (groups.size === 2 && groups.get(other).some(row => ids.has(row.entityId))) {
      data.groupWarning = '两组有相同编号。请确认是同一对象的配对测量，还是不同对象重复使用了编号。当前仅展示各组描述统计，暂不做独立样本检验。';
    } else if (groups.size === 2) {
      const byKey = {};
      for (const c of columns) {
        const a = byGroup[reference][c.key]?.values, b = byGroup[other][c.key]?.values;
        if (a?.length && b?.length) byKey[c.key] = protocol.compareAgainstBaseline(a, b,
          { lowerIsBetter: thresholds.find(t => t.key === c.key)?.op === '<=' });
      }
      if (Object.keys(byKey).length) data.groupComparison = { reference, other, byKey };
    }
  }
  const units = new Set(samples.map(s => s.entityId)).size;
  return { data, columns: columns.map(c => c.key), ignored, units, rows: table.rows.length, blanks,
    missing: missingKeys.map(t => t.key) };
}

function build({ text = null, values = null, kind = 'manual', note = '', file = null, thresholds = [], round = 0, request = '', now = Date.now() } = {}) {
  if (!Object.hasOwn(KINDS, kind)) throw new RecordError('请选这批数据是问卷、湿实验、人工测量还是现场观测');
  if (!Array.isArray(thresholds) || !thresholds.length) throw new RecordError('路线图还没有指标门槛');
  const raw = text != null && String(text).trim() ? String(text) : fromValues(values, thresholds);
  const summary = summarize(parseTable(raw), thresholds);
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex');
  const id = 'M-' + crypto.createHash('sha256').update([request, round, sha256].join('\n')).digest('hex').slice(0, 8);
  const record = {
    id, kind, sha256, rows: summary.rows, units: summary.units, columns: summary.columns,
    ...(summary.missing.length ? { missing: summary.missing } : {}),
    ...(summary.ignored.length ? { ignored: summary.ignored } : {}),
    ...(summary.blanks ? { blanks: summary.blanks } : {}),
    ...(summary.data.groups ? { groups: Object.keys(summary.data.groups) } : {}),
    ...(file ? { file: clean(String(file).split(/[\\/]/).pop(), 120) } : {}),
    ...(clean(note, LIMITS.note) ? { note: clean(note, LIMITS.note) } : {}),
    recordedAt: now, by: 'user',
  };
  return { record, data: summary.data, raw };
}

function words(record) {
  if (!record) return '';
  return '用户录入了实测记录 ' + record.id + '（' + (KINDS[record.kind] || '实测') + '，' + record.units + ' 个独立样本'
    + (record.groups ? '，分 ' + record.groups.join(' / ') + ' 组' : '') + (record.missing?.length ? '，本批没有测 ' + record.missing.join('、') : '')
    + '）' + (record.note ? '：' + record.note : '');
}

// The lines the analyst and the critic read besides the threshold verdict: group means and the two-group comparison.
function groupLines(data, thresholds = []) {
  if (!data?.groups) return '';
  const label = k => thresholds.find(t => t.key === k)?.label || k;
  const fmt = n => n == null ? '—' : String(Number(n.toPrecision(4)));
  const lines = Object.entries(data.groups).map(([g, byKey]) => g + ' 组：' + Object.entries(byKey)
    .map(([k, s]) => label(k) + ' 均值 ' + fmt(s.mean) + (s.sd != null ? '（SD ' + fmt(s.sd) + '）' : '') + '，n=' + s.n).join('；'));
  if (data.groupWarning) lines.push(data.groupWarning);
  const cmp = data.groupComparison;
  if (cmp) for (const [k, c] of Object.entries(cmp.byKey)) {
    lines.push(cmp.other + ' 对 ' + cmp.reference + ' 的' + label(k) + '：差值 ' + fmt(c.delta) + (Number.isFinite(c.pValue) ? '，Welch p=' + fmt(c.pValue) : '')
      + (Number.isFinite(c.cohenD) ? '，Cohen d=' + fmt(c.cohenD) : '') + '（' + c.verdict + '）');
  }
  return lines.join('\n');
}

// One sample per independent unit, so the critique's statistics and the comparison with round 0 count people or specimens,
// not one batch mean.
function unitTrials(r) {
  const out = [];
  for (const [key, summary] of Object.entries(r?.data?.replicates || {})) {
    (summary.values || []).forEach((v, i) => { (out[i] ??= { seed: i, metrics: {} }).metrics[key] = v; });
  }
  return out.filter(Boolean);
}

module.exports = { KINDS, LIMITS, RecordError, parseTable, fromValues, summarize, build, words, groupLines, unitTrials };
