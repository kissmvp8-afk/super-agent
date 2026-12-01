'use strict';
const { assetPath, largeProjectFile, safeInventoryPath } = require('./project-assets');
const fs = require('node:fs');
const path = require('node:path');
const { words } = require('./research-rooms');
const { locate } = require('./vault-files');
function validate(raw, filesNeeded) {
  if (!Array.isArray(raw?.steps) || !raw.steps.length || raw.steps.length > 12) throw Error('执行单缺少具体步骤');
  const steps = raw.steps.map((s) => {
    const action = words(s?.action),
      result = words(s?.result);
    if (!action || !result) throw Error('每一步要写清做什么、结果放在哪');
    return { action, result, done: false };
  });
  const files = [...new Set(raw.files || [])];
  if (files.length > 30 || files.some((p) => !safeInventoryPath(p) || assetPath(p)) || (filesNeeded && !files.length))
    throw Error('请列出这次允许改的项目文件');
  return { steps, files };
}
class FloorOrders {
  constructor({ floors, offices, changed }) {
    Object.assign(this, { floors, offices, changed });
    this.work = new Map();
  }
  async prepare(s, key, kind, details, { filesNeeded = false, signal } = {}) {
    const f = this.floors.floorOf(s.folder, s.request);
    if (!f) throw Error('找不到执行单所在的楼层');
    const orders = (f.orders ??= {});
    if (orders[key]?.steps) return orders[key];
    const prompt =
      '你是本层拍板方。只根据已确认的任务、资料和反馈写有限的执行单。代码怎么写和算法选择由你定；不要增添新实验、改变训练命令或预算。材料不足时列出缺什么。每步说清动作和结果的位置。' +
      (filesNeeded ? 'files 必须逐一列出允许改的相对文件名。' : '只写稿，不改项目文件。') +
      '\n只返回 <<<OFFICE_ORDER_JSON\n{"steps":[{"action":"具体动作","result":"交付位置"}],"files":[]}\nOFFICE_ORDER_JSON>>>\n' +
      details;
    // An answer that is not a usable order goes to the next lead once (offices.draft check); only then does the floor stop.
    const read = (text) => {
      const match = text.match(/<<<OFFICE_ORDER_JSON\s*([\s\S]*?)\s*OFFICE_ORDER_JSON>>>/);
      let raw;
      try { raw = JSON.parse(match ? match[1] : text.trim()); } catch { throw Error('没有交回执行单，只回了一段话'); }
      return validate(raw, filesNeeded);
    };
    let text, job;
    try {
      ({ text, job } = await this.offices.draft(kind, prompt, s.folder, s.request, '准备本层执行单', signal, { check: read }));
    } catch (e) {
      if (!e?.unusableAnswer) throw e;
      orders[key] = { key, request: s.request, status: 'waiting', problem: words(e.message) };
      this.floors.save();
      throw Error(e.message);
    }
    orders[key] = { ...read(text), request: s.request, key, by: job, runner: this.offices.job('runner'), status: 'ready' };
    this.floors.save();
    return orders[key];
  }
  async run(s, order, fn) {
    const f = this.floors.floorOf(s.folder, s.request);
    return this.exclusive(s.folder, f.id, async () => {
      // The runner is chosen again for every run (2026-11-30: an order prepared on 11-29 kept DeepSeek without its level, so when
      // DeepSeek failed the step went to Claude instead of the fast, cheap one): the roles and who can work now may have changed.
      try { order.runner = this.offices.job('runner'); } catch { /* none free now: the one chosen before stays */ }
      order.status = 'working';
      delete order.problem;
      f.runnerOrder = order.key;
      this.floors.save();
      this.changed(s.folder);
      try {
        const result = await fn(
          order.runner,
          '\n只按下列执行单逐项完成。没列明的事情留给拍板方：' + JSON.stringify(order.steps),
        );
        order.status = 'done';
        for (const step of order.steps) step.done = true;
        return result;
      } catch (e) {
        order.status = 'waiting';
        order.problem = words(e.message);
        throw e;
      } finally {
        delete f.runnerOrder;
        this.floors.save();
        this.changed(s.folder);
      }
    });
  }
  exclusive(folder, floor, fn) {
    const lock = folder + '\0' + floor;
    const before = this.work.get(lock) || Promise.resolve();
    const job = before
      .catch(() => {})
      .then(fn)
      .finally(() => {
        if (this.work.get(lock) === job) this.work.delete(lock);
      });
    this.work.set(lock, job);
    return job;
  }
}
// The runner can edit its disposable snapshot. Only explicitly ordered regular files can
// cross back into the private work copy. Deletions never cross this boundary.
async function applyFiles(snapshot, working, allowed, reported) {
  if (Array.isArray(reported) && reported.some((p) => !allowed.includes(p)))
    throw Error('执行员报告了单子以外的改动，已退回拍板方');
  const writes = [];
  for (const rel of allowed) {
    const parts = rel.split('/'),
      src = locate(snapshot, parts),
      dest = locate(working, parts);
    if (!fs.existsSync(src)) {
      if (fs.existsSync(dest)) throw Error('执行单不能删除文件');
      continue;
    }
    const stat = fs.statSync(src);
    if (!stat.isFile() || largeProjectFile(stat.size)) throw Error('执行单只能交付普通项目文本文件');
    const data = fs.readFileSync(src);
    if (data.includes(0)) throw Error('执行单不接受二进制项目改动');
    if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(data))
      writes.push({ dest, data, mode: stat.mode & 0o777 });
  }
  for (const w of writes) {
    fs.mkdirSync(path.dirname(w.dest), { recursive: true });
    fs.writeFileSync(w.dest, w.data, { mode: w.mode });
  }
}
module.exports = { FloorOrders, validate, applyFiles };
