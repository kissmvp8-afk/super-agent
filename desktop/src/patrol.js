'use strict';

// Evidence only: a quiet model is reported as silent, an unreachable machine as missing a
// heartbeat. Neither implies that training failed. Only the patrol's notification history is saved.
const fs = require('node:fs');
const { createHash } = require('node:crypto');

function findings({ projects, disks, quotas }, { now = Date.now(), quietMs = 15 * 60000, heartbeatMs = 3 * 60000 } = {}) {
  const out = [];
  const add = (key, text, folder = null, request = null, module = null) => out.push({ key, text, folder, request, ...(Number.isInteger(module) ? {module} : {}) });
  for (const project of projects) {
    for (const w of project.steps) {
      if (w.lastActivity && now - w.lastActivity > quietMs) add('step:' + w.request + ':' + w.step,
        '「' + w.name + '」超过 ' + Math.floor(quietMs / 60000) + ' 分钟没有新进展', project.folder, w.request);
    }
    for (const r of project.training) {
      if (r.lastSeen && now - r.lastSeen > heartbeatMs) add('train:' + r.request + ':' + r.job,
        '「' + r.name + '」的训练已超过 ' + Math.floor(heartbeatMs / 60000) + ' 分钟没有心跳', project.folder, r.request);
    }
    for (const c of project.checks) {
      if (c.count >= 2) add('check:' + c.request + ':' + c.module + ':' + createHash('sha256').update(c.signature).digest('hex').slice(0, 16),
        '「' + c.name + '」连续两次未通过同一项检查，请打开模块查看检查记录', project.folder, c.request,c.module);
    }
  }
  for (const d of disks) if (d.total > 0 && d.free < 1024 ** 3 && d.free / d.total < 0.05) {
    add('disk:' + d.device, '项目磁盘只剩 ' + Math.floor(d.free / 1024 ** 2) + ' MB 可用', d.folder);
  }
  for (const q of quotas) if (q.left <= 10 && q.resetsAt > now && q.at >= now - 10 * 60000) {
    add('quota:' + q.id + ':' + q.resetsAt, q.name + ' 的订阅额度只剩 ' + q.left + '%', null);
  }
  return out;
}

class Patrol {
  constructor(file, { read, report, changed, options = {} }) {
    Object.assign(this, { file, read, report, changed, options });
    let saved;
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { saved = {}; }
    const keys = Array.isArray(saved) ? saved : saved?.seen;
    this.seen = new Set(Array.isArray(keys) ? keys : []);
    this.items = Array.isArray(saved?.items) ? saved.items.filter(i => typeof i?.key === 'string' && typeof i.text === 'string') : [];
    this.at = Number.isFinite(saved?.at) ? saved.at : null;
  }

  save() {
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ seen: [...this.seen], items: this.items, at: this.at }), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const items = findings(await this.read(), this.options);
      const keys = new Set(items.map(i => i.key));
      const fresh = items.filter(i => !this.seen.has(i.key));
      const revised = JSON.stringify(items)!==JSON.stringify(this.items);
      this.seen = keys;
      this.items = items;
      this.at = this.options.now ?? Date.now();
      this.save();
      for (const item of fresh) this.report(item);
      this.changed(items,revised);
    } finally { this.checking = false; }
  }
}

module.exports = { findings, Patrol };
