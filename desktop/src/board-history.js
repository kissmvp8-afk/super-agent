'use strict';
// Keep the dispatched attempts, including the ones still waiting when the program stopped.
// Never store an AI's arguments, output, file names, command lines or error details here.
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { writeStateJson } = require('./state-json');
const key = (folder, request) => createHash('sha256').update(JSON.stringify([folder, request])).digest('hex');
const kinds = { roadmap: '研究路线图', change: '调整实验代码', review: '复核代码', analyze: '结果分析', critique: '复核结论',
  'mock-review': '立项预审', 'paper-review': '专家审稿', draft: '起草', check: '核查', search: '文献检索', plan: '规划', write: '编写', text: '整理' };
const tools = /^(?:agent|task|web_?search|search|fetch|webfetch|read|grep|glob|bash|shell|exec|write|edit|multiedit|todowrite)$/i;
const expires = 60 * 86400000;

class History {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.rows = [];
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.rows = rows.filter(r => r.queued >= now() - expires);
      for (const r of this.rows) if (!r.end) r.status = 'unknown';
    } catch (e) { if (e.code !== 'ENOENT') this.unavailable = true; }
  }
  save() {
    if (this.unavailable) return;
    try { writeStateJson(this.file, this.rows); }
    catch { this.unavailable = true; }
  }
  begin({ folder, root, request, step, part, mode, provider, model, seat, round, attempt }) {
    if (!folder || !root) return null;
    const now = this.now();
    const branch = /-r(\d+)c(\d+)$/.exec(request || '');
    const chapter = /^(\d+)-(review|draft|split)/.exec(step || '');
    const moduleNo = /^module:(\d+)/.exec(part || '');
    const label = moduleNo ? '模块 ' + (+moduleNo[1] + 1) + (mode === 'review' ? ' · 复核' : ' · 编写')
      : chapter ? '第 ' + (+chapter[1] + 1) + ' 章 · ' + ({ draft: '起草', review: '复核', split: '拆分' })[chapter[2]]
      : Object.hasOwn(kinds, step) ? kinds[step] : kinds[mode] || '模型调用';
    const row = { key: key(folder, root), id: randomUUID(), queued: now, provider, model: model || null,
      name: [branch ? '第 ' + branch[1] + ' 轮 · 分支 ' + (+branch[2] + 1) : Number.isInteger(round) ? '第 ' + round + ' 轮' : '',
        label, Number.isInteger(seat) ? seat === -1 ? '责编' : '席位 ' + (seat + 1) : '',
        Number.isInteger(attempt) && attempt > 1 ? '第 ' + attempt + ' 次' : ''].filter(Boolean).join(' · '),
      kind: ({ roadmap: 'research', change: 'coder', analyze: 'analysis' })[step] || null, status: 'queued', actions: [] };
    this.rows = this.rows.filter(r => r.queued >= now - expires).slice(-4999);
    this.rows.push(row);
    this.save();
    return {
      start: () => { row.start = this.now(); row.status = 'working'; this.save(); },
      tool: event => {
        if (event?.kind !== 'tool') return;
        const name = tools.test(event.name) ? event.name.toLowerCase() : 'other';
        const prev = row.actions.at(-1);
        if (prev?.name === name) prev.count++;
        else if (row.actions.length < 100) row.actions.push({ name, at: this.now(), count: 1 });
        else row.more = (row.more || 0) + 1;
      },
      finish: (status, actual) => {
        row.end = this.now();
        row.status = status;
        if (actual !== undefined) row.model = actual;
        this.save();
      },
    };
  }
  forRoom(folder, request) {
    const id = key(folder, request);
    return this.rows.filter(x => x.key === id && x.queued >= this.now() - expires).map(({ key, ...r }) => r);
  }
}
// Project only timestamps and seed labels from the research ledger. No machine credentials or commands.
function withTraining(history, research, now = Date.now()) {
  if (!research) return history;
  const runs = [];
  for (const round of research.rounds || []) {
    const run = round.run;
    if (!Number.isFinite(run?.startedAt) || run.startedAt < now - expires) continue;
    for (const it of run.batch || [run]) {
      const start = it.startedAt;
      const name = '第 ' + round.n + ' 轮 · ' + (Number.isInteger(it.seed) ? '种子 ' + it.seed : '训练');
      const finished = run.batch ? it.data || it.failed : it.endedAt;
      const status = run.stopped && !it.data && !it.failed ? 'cancelled'
        : finished ? it.failed || it.ok === false ? 'failed' : it.ok === true || it.data ? 'returned' : 'unknown'
        : research.status !== 'running' ? 'unknown' : start == null ? 'queued' : 'working';
      const end = status === 'cancelled' ? run.stopped : finished ? it.endedAt ?? (Number.isFinite(start) && Number.isFinite(it.elapsedMs) ? start + it.elapsedMs : null) : run.stopped;
      runs.push({ name, machine: true, queued: run.startedAt, start, end, status, actions: [] });
    }
  }
  return [...history, ...runs].sort((a, b) => a.queued - b.queued);
}
module.exports = { History, withTraining };
