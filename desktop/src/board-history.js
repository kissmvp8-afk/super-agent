'use strict';
// Keep the dispatched attempts, including the ones still waiting when the program stopped.
// Never store an AI's arguments, output, file names, command lines or error details here.
const fs = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { writeStateJson } = require('./state-json');
const key = (folder, request) => createHash('sha256').update(JSON.stringify([folder, request])).digest('hex');
const kinds = { roadmap: '研究路线图', change: '调整实验代码', review: '复核代码', analyze: '结果分析', critique: '复核结论',
  'mock-review': '立项预审', 'paper-review': '专家审稿', draft: '起草', check: '核查', search: '文献检索', plan: '规划', write: '编写', text: '整理',
  read: '读资料', algorithm: '设计算法', pivot: '会审研究方向', revise: '修改大纲', refine: '细化大纲', split: '拆分', layout: '检查排版',
  'field-critic': '点评领域现状', 'field-collision': '撞车检查', 'claim-check': '核对文献依据', recheck: '再审一遍代码',
  'method-figure-draft': '画方法流程图', 'method-figure-check': '核对流程图' };
// Many different jobs share the steps 'plan', 'read', 'review' and 'draft'. What each one does is told by the name its caller gives it.
// Only these fixed names are kept: other names carry chapter titles or the person's own words.
const named = new Set(['筛选资料', '读资料', '精读核心论文', '安排查证路线', '判断值不值得做', '撞车检查', '判断新资料是否影响研究', '更新跟进检索词',
  '拟定大纲', '审查大纲', '大纲会审', '拆模块会审', '实验路线图会审', '准备本层执行单', '处理办公室提醒', '本层补查文献', '审批跨层递单',
  '整理开放文献', '核对文献结论', '联合研究方案', '确定算法实现', '跨方向综合', '比较方案', '独立复核', '起草定稿', '核稿']);
// The run mode 'plan' only means read-only: it says nothing about the work, so it never becomes 规划 by itself.
const modes = { write: kinds.write, review: '复核', search: kinds.search, text: kinds.text };
const tools = /^(?:agent|task|web_?search|search|fetch|webfetch|read|grep|glob|bash|shell|exec|write|edit|multiedit|todowrite)$/i;
const KNOWN_PROVIDERS = new Set(['claude', 'codex', 'antigravity', 'gemini', 'kimi', 'grok', 'deepseek', 'glm']);
const expires = 60 * 86400000;

// Enum/index-only track identifier for the multi-lane collaboration stream. Never carries user text, paths or secrets.
function laneOf({ request, step, part, mode, provider, seat } = {}) {
  const branch = /-r(\d+)c(\d+)$/.exec(request || '');
  if (branch) return 'fork:r' + Number(branch[1]) + 'c' + Number(branch[2]);
  const moduleNo = /^module:(\d+)/.exec(part || '');
  if (moduleNo) return 'module:' + Number(moduleNo[1]);
  const chapter = /^(\d+)-(review|draft|split)/.exec(step || '') || /^chapter:(\d+)/.exec(part || '');
  if (chapter) return 'chapter:' + Number(chapter[1]);
  if (Number.isInteger(seat)) return seat === -1 ? 'editor' : 'seat:' + seat;
  if (mode === 'search' || step === 'search') {
    const p = String(provider || '').toLowerCase();
    if (KNOWN_PROVIDERS.has(p)) return 'search:' + p;
  }
  return 'main';
}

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
  begin({ folder, root, request, step, name, part, mode, provider, model, effort, seat, round, attempt }) {
    if (!folder || !root) return null;
    const now = this.now();
    const branch = /-r(\d+)c(\d+)$/.exec(request || '');
    const chapter = /^(\d+)-(review|draft|split)/.exec(step || '');
    const moduleNo = /^module:(\d+)/.exec(part || '');
    const label = moduleNo ? '模块 ' + (+moduleNo[1] + 1) + (mode === 'review' ? ' · 复核' : ' · 编写')
      : chapter ? '第 ' + (+chapter[1] + 1) + ' 章 · ' + ({ draft: '起草', review: '复核', split: '拆分' })[chapter[2]]
      : named.has(name) ? name : Object.hasOwn(kinds, step) ? kinds[step] : modes[mode] || '模型调用';
    const row = { key: key(folder, root), id: randomUUID(), queued: now, provider, model: model || null,
      ...(/^(?:low|medium|high|xhigh|max)$/.test(effort) ? { effort } : {}),
      lane: laneOf({ request, step, part, mode, provider, seat }),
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
      // Only F2's resolved audit event can add a server. Never trust a provider's streamed tool name.
      mcp: event => {
        const match = /^ext\.([a-z0-9_-]{1,32})\.[a-zA-Z0-9_.-]+$/.exec(event?.resolvedName);
        if (!match) return;
        // Count once per server in this attempt, including calls after the regular action log fills up.
        const name = 'mcp:' + match[1], previous = row.actions.find(action => action.name === name);
        if (previous) previous.count++;
        else row.actions.push({ name, at: this.now(), count: 1 });
        this.save();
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
    for (const [idx, it] of (run.batch || [run]).entries()) {
      const start = it.startedAt;
      const name = '第 ' + round.n + ' 轮 · ' + (Number.isInteger(it.seed) ? '种子 ' + it.seed : '训练');
      const lane = 'seed:' + (Number.isInteger(it.seed) ? it.seed : idx);
      const finished = run.batch ? it.data || it.failed : it.endedAt;
      const status = run.stopped && !it.data && !it.failed ? 'cancelled'
        : finished ? it.failed || it.ok === false ? 'failed' : it.ok === true || it.data ? 'returned' : 'unknown'
        : research.status !== 'running' ? 'unknown' : start == null ? 'queued' : 'working';
      const end = status === 'cancelled' ? run.stopped : finished ? it.endedAt ?? (Number.isFinite(start) && Number.isFinite(it.elapsedMs) ? start + it.elapsedMs : null) : run.stopped;
      runs.push({ name, lane, machine: true, queued: run.startedAt, start, end, status, actions: [] });
    }
  }
  return [...history, ...runs].sort((a, b) => a.queued - b.queued);
}
module.exports = { History, withTraining, laneOf };
