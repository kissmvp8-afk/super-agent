'use strict';
const https = require('node:https');
const { json } = require('node:stream/consumers');
const BASE = 'https://api.autodl.com/api/v1/dev/instance/pro/';
class MachinePlatform {
  constructor({
    store,
    machines,
    keys,
    protectedModels,
    notify,
    request = https.request,
    offline = () => false,
    now = Date.now,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  }) {
    Object.assign(this, { store, machines, keys, protectedModels, notify, request, offline, now, wait });
    this.locks = new Map();
  }
  async api(machine, action) {
    if (this.offline()) throw Error('当前处于离线模式');
    const key = this.keys?.get('autodl-' + machine.id);
    if (!key) throw Error('请在 AutoDL 网页手动开关机，或在电脑上保存这台 Pro 实例的开发者令牌');
    const get = ['snapshot', 'status'].includes(action);
    if (!get && !['power_on', 'power_off'].includes(action)) throw Error('不支持此平台动作');
    const payload = { instance_uuid: machine.instance };
    if (action === 'power_on') payload.payload = 'gpu';
    // AutoDL Pro documents a JSON body even for GET status and snapshot. Fetch rejects GET bodies.
    const body = JSON.stringify(payload);
    const options = {
      method: get ? 'GET' : 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      signal: AbortSignal.timeout(15000),
    };
    const res = await new Promise((resolve, reject) => {
      const req = this.request(new URL(action, BASE), options, resolve);
      req.once('error', reject);
      req.end(body);
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.destroy();
      throw Error('AutoDL 接口不可用，请在 AutoDL 控制台手动检查开关机');
    }
    const answer = await json(res);
    if (answer.code !== 'Success') throw Error('AutoDL 未确认操作，请在 AutoDL 控制台手动检查');
    return answer.data;
  }
  serial(id, fn) {
    const before = this.locks.get(id) || Promise.resolve();
    const next = before
      .catch(() => {})
      .then(fn)
      .finally(() => {
        if (this.locks.get(id) === next) this.locks.delete(id);
      });
    this.locks.set(id, next);
    return next;
  }
  start(machine, signal) {
    return this.serial(machine.id, async () => {
      const d = this.store.ledger.data(machine);
      // Reaching here requires the caller to have consumed a current, single-round rental approval.
      try {
        d.intent = true;
        this.store.save();
        if ((await this.api(machine, 'status')) !== 'running') {
          await this.api(machine, 'power_on');
          d.power = 'starting';
          this.store.save();
        }
        for (let i = 0; i < 40; i++) {
          signal?.throwIfAborted();
          if ((await this.api(machine, 'status')) === 'running') {
            const snap = await this.api(machine, 'snapshot');
            if (
              typeof snap?.proxy_host === 'string' &&
              /^(?:[a-z0-9-]+\.)+(?:autodl\.com|seetacloud\.com)$/i.test(snap.proxy_host) &&
              Number.isInteger(+snap.ssh_port) &&
              +snap.ssh_port > 0 &&
              +snap.ssh_port <= 65535
            ) {
              const username = machine.host.includes('@') ? machine.host.split('@')[0] + '@' : '';
              const endpoint = { host: username + snap.proxy_host, port: +snap.ssh_port };
              this.store.put({ ...machine, ...endpoint });
              Object.assign(machine, endpoint);
            }
            if ((await this.machines.check(machine, {})).ok) {
              d.power = 'on';
              d.startedAt ??= this.now();
              this.store.save();
              return machine;
            }
          }
          await this.wait(3000);
        }
        throw Error('训练机启动后 SSH 仍未连上，请到 AutoDL 控制台查看');
      } catch (e) {
        if (signal?.aborted || this.offline()) throw e;
        if ((await this.machines.check(machine, {})).ok) {
          d.power = 'on';
          this.store.save();
          return machine;
        }
        d.power = 'unknown';
        this.store.save();
        this.notify(null, '请检查 AutoDL 训练机', machine.name + ' 的 SSH 尚未连上，请在控制台核对计费状态。');
        throw Error('请在 AutoDL 控制台手动开机，等 SSH 连上后再继续这一轮');
      }
    });
  }
  off(machine, manual = false) {
    return this.serial(machine.id, async () => {
      const d = this.store.ledger.data(machine);
      if (d.active.length || d.queue.length) throw Error('还有槽位在跑或排队');
      if (!manual && (d.power !== 'on' || !d.idleSince || this.now() - d.idleSince < machine.idleMinutes * 60000))
        return;
      if (!(await this.protectedModels(machine.id))) throw Error('模型尚未取回，已保留训练机开机');
      // Another direction may have joined the queue while the transfer was in flight.
      if (d.active.length || d.queue.length) return;
      d.power = 'stopping';
      this.store.save();
      try {
        await this.api(machine, 'power_off');
        d.power = 'off';
        d.intent = false;
        delete d.startedAt;
        delete d.hoursNotified;
        this.store.save();
      } catch (e) {
        d.power = 'unknown';
        this.store.save();
        throw e;
      }
    });
  }
  async tick() {
    for (const m of this.store.list().filter((m) => m.platform === 'autodl')) {
      const d = this.store.ledger.data(m);
      if (d.intent && d.power === 'unknown') {
        try {
          const status = await this.api(m, 'status');
          if (status === 'running') d.power = 'on';
          else if (status === 'shutdown') {
            d.power = 'off';
            d.intent = false;
          }
          this.store.save();
        } catch {
          /* manual status remains visible */
        }
      }
      if (m.machineHours && d.startedAt && !d.hoursNotified && this.now() - d.startedAt >= m.machineHours * 3600000) {
        d.hoursNotified = true;
        this.store.save();
        this.notify(null, '训练机已到整机时长上限', m.name);
      }
      if (d.power === 'on' && !d.active.length && !d.queue.length) await this.off(m).catch(() => {});
    }
  }
}
module.exports = { MachinePlatform };
