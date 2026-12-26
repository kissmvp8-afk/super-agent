'use strict';
// Voluntary local file exchange and independent, read-only community summaries. A new snapshot replaces that installation's old one.
// Imported totals are for comparison only. They never enter Cells or influence unattended dispatch.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { MODELS } = require('./providers');
const { rateOf } = require('./costs');
const { writeStateJson } = require('./state-json');
const DAY = 86400000;
const counts = ['votes', 'positive', 'checks', 'passed', 'runs', 'ms', 'cents'];
const kinds = ['research', 'coder', 'analysis'];
const empty = () => Object.fromEntries(counts.map(k => [k, 0]));
const id = r => JSON.stringify([r.kind, r.provider, r.model || 'default']);
function known(r) {
  const m = MODELS[r.provider];
  return kinds.includes(r.kind) && Object.hasOwn(MODELS, r.provider) && ['default', m.light, m.normal, m.hard, ...(m.options || []).map(x => x[0])].includes(r.model);
}
function local(cells, history, now) {
  const rows = new Map();
  const get = r => {
    if (!rows.has(id(r))) rows.set(id(r), { kind: r.kind, provider: r.provider, model: r.model || 'default', ...empty() });
    return rows.get(id(r));
  };
  for (const v of cells?.rows?.values() || []) {
    const kind = /^rating-(research|coder|analysis)$/.exec(v.kind)?.[1];
    if (!kind || v.at < now - 60 * DAY || !['success', 'failure'].includes(v.accepted)) continue;
    const r = get({ ...v, kind });
    r.votes++;
    if (v.accepted === 'success') r.positive++;
    if (['success', 'failure'].includes(v.first)) {
      r.checks++;
      if (v.first === 'success') r.passed++;
    }
  }
  for (const v of history?.rows || []) {
    if (!kinds.includes(v.kind) || v.start == null || v.end == null || v.start < now - 60 * DAY || v.status === 'cancelled') continue;
    const r = get(v), ms = Math.max(0, v.end - v.start);
    r.runs++;
    r.ms += ms;
    r.cents += Math.round(ms / 600 * rateOf(v.provider, v.model));
  }
  return [...rows.values()];
}
function validated(data, day) {
  const bad = () => { throw Error('请选择近 60 天内导出的有效模型体验文件'); };
  if (data?.format !== 'sa-experience-1' || typeof data.source !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.source)
    || !Number.isInteger(data.day) || data.day > day || day - data.day >= 60 || !Array.isArray(data.rows) || !data.rows.length || data.rows.length > 160) bad();
  const seen = new Set();
  const rows = data.rows.map(r => {
    if (!r || typeof r.provider !== 'string' || typeof r.model !== 'string' || !known(r) || seen.has(id(r))
      || !counts.every(k => Number.isSafeInteger(r[k]) && r[k] >= 0 && r[k] <= 1e12)
      || r.votes < 3 || r.positive > r.votes || r.checks > r.votes || r.passed > r.checks || (!r.runs && (r.ms || r.cents))) bad();
    seen.add(id(r));
    return { provider: r.provider, model: r.model, kind: r.kind, ...Object.fromEntries(counts.map(k => [k, r[k]])) };
  });
  return { format: data.format, source: data.source, day: data.day, rows };
}
class Samples {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.source = randomUUID();
    this.peers = [];
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.source = data.source;
      this.peers = data.peers.filter(p => this.day() - p.day < 60).map(p => validated(p, this.day()));
    } catch (e) { if (e.code !== 'ENOENT') this.unavailable = true; }
  }
  day() { return Math.floor(this.now() / DAY); }
  save(peers) {
    if (this.unavailable) throw Error('本机汇总文件无法读取，请检查数据目录');
    writeStateJson(this.file, { source: this.source, peers });
    this.peers = peers;
  }
  export(rows) {
    const share = rows.filter(r => known(r) && r.votes >= 3);
    if (!share.length) throw Error('同一任务和已知型号至少有 3 条评价才能导出');
    this.save(this.peers);
    return validated({ format: 'sa-experience-1', source: this.source, day: this.day(), rows: share }, this.day());
  }
  import(data) {
    const next = validated(data, this.day());
    if (next.source === this.source) throw Error('本机评价已在图中，无需重复导入');
    const current = this.peers.find(p => p.source === next.source);
    if (current && current.day > next.day) throw Error('已有更新的汇总');
    const peers = this.peers.filter(p => p.source !== next.source && this.day() - p.day < 60);
    if (peers.length >= 100) throw Error('已导入 100 份汇总，请先清除旧记录');
    this.save([...peers, next]);
  }
  compare(mine) {
    const by = new Map(), peers = this.peers.filter(p => this.day() - p.day < 60);
    for (const p of peers) for (const r of p.rows) {
      if (!by.has(id(r))) by.set(id(r), { ...r, ...empty(), sources: 0 });
      const total = by.get(id(r));
      total.sources++;
      for (const k of counts) total[k] += r[k];
    }
    return { mine, others: [...by.values()], count: peers.length };
  }
}
function leaderboard(data, day) {
  if (data?.format !== 'sa-leaderboard-1' || !Number.isInteger(data.day) || data.day > day || day - data.day >= 60 ||
      !Array.isArray(data.rows) || data.rows.length > 160) throw Error('社区榜无效或已过期');
  const rows = data.rows.length ? validated({ ...data, format: 'sa-experience-1', source: '00000000-0000-0000-0000-000000000000' }, day).rows : [];
  for (const [i,row] of rows.entries()) {
    const n = data.rows[i].sources;
    if (!Number.isSafeInteger(n) || n < 3 || row.votes < 3*n) throw Error('社区样本不足');
    row.sources = n;
  }
  return { format: data.format, day:data.day, rows };
}

Samples.prototype.community = async function(inbox, refresh) {
  const file = this.file + '.community';
  if (refresh) {
    const board = leaderboard(await inbox.leaderboard(), this.day());
    writeStateJson(file, board);
    return board.rows;
  }
  try { return leaderboard(JSON.parse(fs.readFileSync(file, 'utf8')), this.day()).rows; }
  catch { return []; }
};
module.exports = { Samples, local, leaderboard };
