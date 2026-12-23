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
// The person's own notes for this floor (「带着补充再试」), newest last, as plain lines.
function userNotes(s) {
  return (s.userNotes || []).map((n) => words(n?.note, 600)).filter(Boolean).slice(-5);
}
// The floor a research state works on. A branch of a round that tries several plans side by side (research-fork.js) is on no floor
// itself: its orders live on its main line's floor (2026-12-15 第八次实测: all three branches stopped on 「找不到执行单所在的楼层」).
function home(s) {
  return s.forkOf?.parent || s.request;
}
class FloorOrders {
  constructor({ floors, offices, changed }) {
    Object.assign(this, { floors, offices, changed });
    this.work = new Map();
  }
  async prepare(s, key, kind, details, { filesNeeded = false, signal, runnerKind = 'runner' } = {}) {
    const f = this.floors.floorOf(s.folder, home(s));
    if (!f) throw Error('找不到执行单所在的楼层');
    const orders = (f.orders ??= {});
    // What the person added with 「带着补充再试」 belongs to this order too (2026-12-11 实测: the note reached the code step
    // but not the order, so the order kept refusing). A new note makes a new order instead of reusing the one written before it.
    const notes = userNotes(s);
    if (notes.length) key += '-notes' + s.userNotes.length;
    if (orders[key]?.steps) { orders[key].runnerKind = runnerKind; return orders[key]; }
    const prompt =
      '你是本层拍板方。只根据已确认的任务、资料和反馈写有限的执行单。代码怎么写和算法选择由你定；不要增添新实验或预算。' +
      '已确认的训练命令和评估命令由软件原样执行：方案要换随机种子、改超参数或步数时，在代码或配置文件里实现（训练脚本可读取环境变量 SUPER_AGENT_SEED）。' +
      '确实只能改命令、或必须由用户先决定时，不写步骤，只返回 {"blocked":"一句话说明卡在哪、需要用户做什么"}。材料不足时列出缺什么。每步说清动作和结果的位置。' +
      (filesNeeded ? 'files 必须逐一列出允许改的相对文件名。' : '只写稿，不改项目文件。') +
      '\n只返回 <<<OFFICE_ORDER_JSON\n{"steps":[{"action":"具体动作","result":"交付位置"}],"files":[]}\nOFFICE_ORDER_JSON>>>\n' +
      details +
      (notes.length ? '\n用户的补充说明（优先照此处理，和上面冲突时以用户为准）：\n' + notes.map((n) => '- ' + n).join('\n') : '');
    // An answer that is not a usable order goes to the next lead once (offices.draft check); only then does the floor stop.
    const read = (text) => {
      const match = text.match(/<<<OFFICE_ORDER_JSON\s*([\s\S]*?)\s*OFFICE_ORDER_JSON>>>/);
      let raw;
      try { raw = JSON.parse(match ? match[1] : text.trim()); } catch { throw Error('没有交回执行单，只回了一段话'); }
      if (words(raw?.blocked) && !raw?.steps?.length) return { blocked: words(raw.blocked).slice(0, 300) };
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
    const order = read(text);
    if (order.blocked) {
      // The lead says the confirmed task cannot be done as it stands: that is the person's call, not another AI's.
      const problem = '拍板方说这一步按现在的设定做不了：' + order.blocked + '。可以在下面写补充说明（比如允许在代码里改种子或参数）后点「带着补充再试」。';
      orders[key] = { key, request: s.request, status: 'waiting', problem, by: job };
      this.floors.save();
      throw Error(problem);
    }
    // runnerKind 'coder': the research floor's code change is carried out on a normal model, never a light one (research-roles.js).
    orders[key] = { ...order, request: s.request, key, by: job, runnerKind, runner: this.offices.job(runnerKind), status: 'ready' };
    this.floors.save();
    return orders[key];
  }
  // 按难度 (2026-12-23, the user): a hard piece of work goes to one strong AI from thinking to doing, with no order written for a cheaper
  // one to copy; a simple one goes straight to the cheaper AI, whose task is already plain. Both are checked by another AI as before.
  // kind: whose seat does it ('research', 'algorithm': a strong model; 'coder', 'runner': a cheaper one); job: somebody already chosen.
  direct(s, key, kind, job = null) {
    const f = this.floors.floorOf(s.folder, home(s));
    if (!f) throw Error('找不到执行单所在的楼层');
    const runner = job || this.offices.job(kind);
    const order = { steps: [], files: null, whole: true, request: s.request, key, by: runner, runnerKind: kind, runner, status: 'ready' };
    (f.orders ??= {})[key] = order;
    this.floors.save();
    return order;
  }
  async run(s, order, fn, options = {}) {
    const f = this.floors.floorOf(s.folder, home(s));
    if (!f) throw Error('找不到执行单所在的楼层');
    const override = options && typeof options === 'object'
      ? (options.jobOverride !== undefined ? options.jobOverride : (options.provider ? options : null))
      : null;
    // Branches each change their own work copy, so they run side by side; the floor's runner (f.runnerOrder) stays the main line's.
    const branch = Boolean(s.forkOf);
    const lockKey = branch ? f.id + '\0' + s.request : f.id + ':' + (order.key || s.request);
    return this.exclusive(s.folder, lockKey, async () => {
      // Respect explicit jobOverride (chapter/branch difficulty & effort routing); otherwise choose the runner fresh for this run.
      if (override && override.provider) {
        order.runner = { ...override };
      } else {
        // The runner is chosen again for every run (2026-11-30: an order prepared on 11-29 kept DeepSeek without its level, so when
        // DeepSeek failed the step went to Claude instead of the fast, cheap one): the roles and who can work now may have changed.
        try { order.runner = this.offices.job(order.runnerKind || 'runner'); } catch { /* none free now: the one chosen before stays */ }
      }
      order.status = 'working';
      delete order.problem;
      if (!branch) f.runnerOrder = order.key;
      this.floors.save();
      this.changed(s.folder);
      try {
        const result = await fn(
          order.runner,
          order.whole ? '\n这一步由你从头到尾负责：先想清楚，再直接做完。怎么做你来定，只守住上面的目标、验收和已确认的范围。'
            : '\n按下列执行单完成；细节和单子没写到的小事由你判断，方向性的改动写进汇报：' + JSON.stringify(order.steps),
        );
        order.status = 'done';
        for (const step of order.steps) step.done = true;
        return result;
      } catch (e) {
        order.status = 'waiting';
        order.problem = words(e.message);
        throw e;
      } finally {
        if (!branch && f.runnerOrder === order.key) delete f.runnerOrder;
        this.floors.save();
        this.changed(s.folder);
      }
    });
  }
  // A branch that is done with leaves no orders behind on its main line's floor (a failed one would show as the floor's waiting runner).
  drop(s) {
    if (!s?.forkOf) return;
    const f = this.floors.floorOf(s.folder, home(s));
    if (!f?.orders) return;
    let gone = false;
    for (const [key, o] of Object.entries(f.orders)) if (o?.request === s.request) { delete f.orders[key]; gone = true; }
    if (gone) this.floors.save();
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
// What an AI working without an order changed or added in its snapshot, as the files applyFiles may carry back. Left out: what the
// app put there itself (skip), installed packages, caches, data and anything that is not a plain project text file.
function changedFiles(snapshot, working, { skip = [], most = 200 } = {}) {
  const out = [], left = new Set(skip);
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink() || left.has(at) || !safeInventoryPath(at) || assetPath(at)) continue;
      if (e.isDirectory()) {
        if (!/^(?:node_modules|venv|__pycache__|super_agent_figures)$/.test(e.name)) walk(path.join(dir, e.name), at);
        continue;
      }
      if (!e.isFile() || at === 'super_agent_metrics.json') continue;
      const src = path.join(dir, e.name), dest = locate(working, at.split('/'));
      if (largeProjectFile(fs.statSync(src).size)) continue;
      const data = fs.readFileSync(src);
      if (data.includes(0) || (fs.existsSync(dest) && fs.readFileSync(dest).equals(data))) continue;
      out.push(at);
    }
  };
  walk(snapshot, '');
  if (out.length > most) throw Error('这一步改了 ' + out.length + ' 个文件，超出一轮实验该有的范围，请收窄');
  return out;
}
module.exports = { FloorOrders, validate, applyFiles, changedFiles };
