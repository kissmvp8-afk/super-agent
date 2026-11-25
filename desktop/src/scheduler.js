'use strict';
// Project-level Scheduled Routine Tasks (#24):
// Runs safe, bounded background checks (health_check / dependency_audit / coordinator_prompt) on a user-chosen cadence
// (`hourly`, `6h`, `daily`, `weekly`, or `manual`), posts concise summaries into the Project Coordinator stream, and
// alerts the user only when something fails or needs attention. Never executes arbitrary shell commands.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_TASKS_PER_PROJECT = 10;
const CADENCES = Object.freeze({
  manual: { label: '仅手动运行', ms: null },
  hourly: { label: '每小时', ms: 60 * 60 * 1000 },
  '6h': { label: '每 6 小时', ms: 6 * 60 * 60 * 1000 },
  daily: { label: '每天', ms: 24 * 60 * 60 * 1000 },
  weekly: { label: '每周', ms: 7 * 24 * 60 * 60 * 1000 },
});
const KINDS = Object.freeze({
  health_check: '项目健康体检（语法 + 自动测试）',
  dependency_audit: '项目结构与依赖巡检',
  coordinator_prompt: '总管定期巡检简报',
});

class ScheduleError extends Error {}

function clean(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function nextRunAt(cadence, fromMs) {
  const spec = CADENCES[cadence];
  return spec && spec.ms ? fromMs + spec.ms : null;
}

class ScheduleStore {
  constructor(file, { now = () => Date.now(), executor = null, onChanged = () => {} } = {}) {
    this.file = file;
    this.now = now;
    this.executor = executor;
    this.onChanged = onChanged;
    this.tasks = load(file);    // { [folder]: Task[] }
    this.running = new Set();   // taskId currently executing
    this.timer = null;
  }

  list(folder) {
    if (!folder || typeof folder !== 'string') return [];
    const list = this.tasks[folder];
    return Array.isArray(list)
      ? list.map(t => ({ ...t, running: this.running.has(t.id), cadenceLabel: (CADENCES[t.cadence] || CADENCES.manual).label, kindLabel: KINDS[t.kind] || t.kind }))
      : [];
  }

  add(folder, { name, kind = 'health_check', cadence = 'daily', prompt = '' } = {}) {
    if (!folder || typeof folder !== 'string') throw new ScheduleError('请先选择项目文件夹');
    if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) throw new ScheduleError('不支持的巡检类型');
    if (!Object.prototype.hasOwnProperty.call(CADENCES, cadence)) throw new ScheduleError('不支持的频率');
    const cleanName = clean(name || KINDS[kind], 60);
    if (!cleanName) throw new ScheduleError('请给定时任务起个名字');
    const cleanPrompt = clean(prompt, 500);
    if (kind === 'coordinator_prompt' && !cleanPrompt) throw new ScheduleError('请填写巡检时要让项目总管检查什么');
    const list = Array.isArray(this.tasks[folder]) ? this.tasks[folder] : [];
    if (list.length >= MAX_TASKS_PER_PROJECT) throw new ScheduleError('每个项目最多建 ' + MAX_TASKS_PER_PROJECT + ' 个定时任务');
    const t = this.now();
    const task = {
      id: 'sch-' + crypto.randomBytes(6).toString('hex'),
      folder,
      name: cleanName,
      kind,
      cadence,
      prompt: cleanPrompt,
      enabled: true,
      createdAt: t,
      lastRunAt: null,
      lastStatus: null,    // 'ok' | 'warn' | 'failed'
      lastSummary: '',
      nextRunAt: nextRunAt(cadence, t),
    };
    this.tasks[folder] = [task, ...list];
    this.save();
    this.onChanged(folder);
    return task;
  }

  toggle(folder, id, enabled) {
    const list = Array.isArray(this.tasks[folder]) ? this.tasks[folder] : [];
    const task = list.find(t => t.id === id);
    if (!task) throw new ScheduleError('找不到这个定时任务');
    task.enabled = typeof enabled === 'boolean' ? enabled : !task.enabled;
    task.nextRunAt = task.enabled ? nextRunAt(task.cadence, this.now()) : null;
    this.save();
    this.onChanged(folder);
    return task;
  }

  remove(folder, id) {
    const list = Array.isArray(this.tasks[folder]) ? this.tasks[folder] : [];
    const next = list.filter(t => t.id !== id);
    if (next.length === list.length) throw new ScheduleError('找不到这个定时任务');
    if (next.length) this.tasks[folder] = next;
    else delete this.tasks[folder];
    this.save();
    this.onChanged(folder);
    return true;
  }

  async runNow(folder, id) {
    const list = Array.isArray(this.tasks[folder]) ? this.tasks[folder] : [];
    const task = list.find(t => t.id === id);
    if (!task) throw new ScheduleError('找不到这个定时任务');
    if (this.running.has(task.id)) throw new ScheduleError('这个巡检任务正在运行中');
    if (typeof this.executor !== 'function') throw new ScheduleError('巡检执行器还没准备好');
    this.running.add(task.id);
    this.onChanged(folder);
    const started = this.now();
    try {
      const res = await this.executor(task);
      task.lastRunAt = started;
      task.lastStatus = res && ['ok', 'warn', 'failed'].includes(res.status) ? res.status : 'ok';
      task.lastSummary = clean((res && res.summary) || '巡检已完成', 260);
      task.nextRunAt = task.enabled ? nextRunAt(task.cadence, this.now()) : null;
      this.save();
      return { task: { ...task }, result: res };
    } catch (error) {
      task.lastRunAt = started;
      task.lastStatus = 'failed';
      task.lastSummary = clean(error && error.message || String(error), 260);
      task.nextRunAt = task.enabled ? nextRunAt(task.cadence, this.now()) : null;
      this.save();
      return { task: { ...task }, result: { status: 'failed', summary: task.lastSummary } };
    } finally {
      this.running.delete(task.id);
      this.onChanged(folder);
    }
  }

  // Run any due enabled tasks across known projects (deterministic for tests, 60s interval in production).
  async tick() {
    const t = this.now();
    const due = [];
    for (const [folder, list] of Object.entries(this.tasks)) {
      if (!fs.existsSync(folder)) continue;
      for (const task of list || []) {
        if (!task.enabled || task.cadence === 'manual' || this.running.has(task.id)) continue;
        if (typeof task.nextRunAt === 'number' && task.nextRunAt <= t) due.push({ folder, id: task.id });
      }
    }
    const ran = [];
    for (const d of due.slice(0, 3)) {
      try { ran.push(await this.runNow(d.folder, d.id)); } catch { /* isolated */ }
    }
    return ran;
  }

  start(intervalMs = 60 * 1000) {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch(() => {}); }, intervalMs);
    if (this.timer.unref) this.timer.unref();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify(this.tasks, null, 2), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* best-effort */ }
  }
}

function load(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    for (const [folder, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      const kept = list
        .filter(t => t && typeof t.id === 'string' && Object.prototype.hasOwnProperty.call(KINDS, t.kind) && Object.prototype.hasOwnProperty.call(CADENCES, t.cadence))
        .map(t => ({
          id: t.id,
          folder,
          name: clean(t.name || KINDS[t.kind], 60),
          kind: t.kind,
          cadence: t.cadence,
          prompt: clean(t.prompt || '', 500),
          enabled: t.enabled !== false,
          createdAt: Number(t.createdAt) || 0,
          lastRunAt: Number(t.lastRunAt) || null,
          lastStatus: ['ok', 'warn', 'failed'].includes(t.lastStatus) ? t.lastStatus : null,
          lastSummary: clean(t.lastSummary || '', 260),
          nextRunAt: typeof t.nextRunAt === 'number' ? t.nextRunAt : null,
        }))
        .slice(0, MAX_TASKS_PER_PROJECT);
      if (kept.length) out[folder] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

module.exports = { ScheduleStore, ScheduleError, CADENCES, KINDS, MAX_TASKS_PER_PROJECT, nextRunAt };
