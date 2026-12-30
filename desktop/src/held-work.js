'use strict';
// 用户说了「停下」的需求（2026-12-23 实测：调研层说了两次停下，AI 答「已暂停」，活还在跑）。记在 <userData>/held-work.json，重开也记得。
//   hold(request, { folder, plan })  停住：递单办完、定时重试、重开软件都不会自己把它叫起来（floor-runs.js、main.js goOn 会先看这里）
//   release(request)                 用户说「继续」或点了按钮：放开
// plan：停下时正在写大纲的，记下那次规划的参数，继续时重写。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

class HeldWork {
  constructor(file, { now = Date.now, changed = () => {} } = {}) {
    Object.assign(this, { file, now, changed, data: {} });
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [id, h] of Object.entries(saved || {})) if (h && typeof h.folder === 'string') this.data[id] = h;
    } catch { /* nothing was held */ }
  }
  has(request) { return typeof request === 'string' && Object.hasOwn(this.data, request); }
  get(request) { return this.has(request) ? this.data[request] : null; }
  list(folder) { return Object.keys(this.data).filter(id => this.data[id].folder === folder); }
  hold(request, { folder, plan = null, cancelTraining = false }) {
    this.data[request] = { folder, at: this.now(), status: 'cancelled', ...(cancelTraining ? { cancelTraining } : {}), ...(plan || this.get(request)?.plan ? { plan: plan || this.data[request].plan } : {}) };
    this._save(folder, request);
  }
  stopped(request, confirmed) {
    const held = this.get(request);
    const status = confirmed ? 'cancelled' : 'stop_unknown';
    if (!held || held.status === status) return;
    held.status = status;
    this._save(held.folder, request);
  }
  release(request) {
    const was = this.get(request);
    if (!was) return null;
    delete this.data[request];
    this._save(was.folder, request);
    return was;
  }
  _save(folder, request) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, this.data);
    this.changed(folder, request);
  }
}

module.exports = { HeldWork };
