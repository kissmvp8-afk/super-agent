'use strict';
const https = require('node:https');
const cloud = require('./cloud-drivers');
class MachinePlatform {
  constructor({
    store,
    machines,
    keys,
    protectedModels,
    notify,
    request = https.request, fetcher = fetch,
    offline = () => false,
    now = Date.now,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  }) {
    Object.assign(this, { store, machines, keys, protectedModels, notify, request, fetcher, offline, now, wait });
    this.locks = new Map();
  }
  async api(machine, action) {
    if (this.offline()) throw Error('当前处于离线模式');
    return cloud.invoke(machine, action, this);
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
  _recordPower(d, on) {
    d.power = on ? 'on' : 'off';
    d.intent = on;
    if (on) d.startedAt ??= this.now();
    else {
      delete d.startedAt;
      delete d.hoursNotified;
    }
    this.store.save();
  }
  start(machine, signal) {
    return this.serial(machine.id, async () => {
      signal?.throwIfAborted();
      const d = this.store.ledger.data(machine);
      // Reaching here requires the caller to have consumed a current, single-round rental approval.
      try {
        const status = await this.api(machine, 'status');
        signal?.throwIfAborted();
        if (status === 'shutdown') {
          // A restart must still be able to reconcile the machine if the caller leaves during power_on.
          d.intent = true;
          d.power = 'starting';
          this.store.save();
          await this.api(machine, 'power_on');
        } else if (status === 'running') this._recordPower(d, true);
        else throw Error('请等待实例状态稳定');
        for (let i = 0; i < 40; i++) {
          signal?.throwIfAborted();
          if ((await this.api(machine, 'status')) === 'running') {
            const snap = await this.api(machine, 'snapshot');
            signal?.throwIfAborted();
            if (snap?.proxy_host == null || snap?.ssh_port == null) { await this.wait(3000); continue; }
            const endpoint = cloud.endpoint(machine, snap);
            this.store.put({ ...machine, ...endpoint });
            Object.assign(machine, endpoint);
            if ((await this.machines.check(machine, {})).ok) {
              signal?.throwIfAborted();
              this._recordPower(d, true);
              return machine;
            }
          }
          await this.wait(3000);
        }
        throw Error('训练机启动后 SSH 仍未连上，请到 云平台控制台查看');
      } catch (e) {
        if (signal?.aborted || this.offline()) throw e;
        if (!e.unsafeEndpoint && cloud.driver(machine).request && (await this.machines.check(machine, {})).ok) {
          signal?.throwIfAborted();
          this._recordPower(d, true);
          return machine;
        }
        signal?.throwIfAborted();
        d.intent = true;
        d.power = 'unknown';
        this.store.save();
        this.notify?.(null, '请检查 云平台训练机', machine.name + ' 的 SSH 尚未连上，请在控制台核对计费状态。');
        throw Error('请在 云平台控制台手动开机，等 SSH 连上后再继续这一轮');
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
        this._recordPower(d, false);
      } catch (e) {
        d.power = 'unknown';
        this.store.save();
        throw e;
      }
    });
  }
  async tick() {
    for (const m of this.store.list().filter(cloud.managed)) {
      const d = this.store.ledger.data(m);
      const transition = d.power === 'starting' || d.power === 'stopping';
      if (!this.locks.has(m.id) && (transition || (d.intent && d.power === 'unknown'))) {
        try {
          await this.serial(m.id, async () => {
            const status = await this.api(m, 'status');
            if (status === 'running' || status === 'shutdown') this._recordPower(d, status === 'running');
          });
        } catch {
          /* manual status remains visible */
        }
      }
      if (m.machineHours && d.startedAt && !d.hoursNotified && this.now() - d.startedAt >= m.machineHours * 3600000) {
        d.hoursNotified = true;
        this.store.save();
        this.notify?.(null, '训练机已到整机时长上限', m.name);
      }
      if (d.power === 'on' && !d.active.length && !d.queue.length) await this.off(m).catch(() => {});
    }
  }
}
module.exports = { MachinePlatform };
