'use strict';
// 设置 → 服务器 的 IPC（servers:*）：列出、加一台、看看连不连得上、收回某个项目的许可、停掉后台任务、移除。机器本身仍存在 machine.js 的 MachineStore
// 里，研究层选的「训练机」和这里是同一份；软件用它们做事的规矩在 server-tools.js。
const { hosts } = require('./ssh-setup');

function register({ handle, tools, store, machines, setup, listHosts = hosts, removeMachine, confirm }) {
  const text = (v, max) => { if (typeof v !== 'string' || !v || v.length > max) throw new Error('refused'); return v; };
  const view = () => {
    const known = tools.usable();
    return { machines: known.map(m => ({ id: m.id, name: m.name, host: m.host, port: m.port, os: m.os, folder: m.folder, paid: m.paid, price: m.price ?? null, maxHours: m.maxHours ?? null, platform: m.platform, key: m.key === true,
      busy: m.slots.filter(s => s.busy).length, slots: m.slots.length, gpus: (m.gpus?.length ? m.gpus : store.discovered?.get(m.id) || []).map(g => g.name) })),
      hosts: listHosts().filter(h => !known.some(m => m.host === h.host)), ...tools.view() };
  };
  handle('servers:list', async () => view());
  // host as in the person's terminal; password: this once. { ok, view } or { ok: false, words, needs }
  handle('servers:add', async (input = {}) => {
    const host = text(input.host, 253).trim().replace(/^ssh\s+/, '');
    const inline = host.match(/^(?:-p\s*(\d+)\s+)?(\S+?)(?:\s+-p\s*(\d+))?$/);   // 「ssh -p 2222 root@1.2.3.4」 pasted as the provider shows it
    if (!inline) throw new Error('地址写成 用户名@地址，比如 root@123.45.6.7');
    const where = { host: inline[2], port: input.port || inline[1] || inline[3] || null };
    const seen = await setup.connect({ ...where, password: input.password || null });
    if (!seen.ok) return { ok: false, words: seen.words, needs: seen.needs || null };
    const known = tools.usable().find(m => m.host === where.host && String(m.port || '') === String(where.port || ''));
    if (known) { const { slots, queue, power, ...plain } = known; store.put({ ...plain, key: seen.key }); }
    else {
      const folder = typeof input.folder === 'string' && input.folder.trim() ? input.folder.trim() : seen.home.replace(/\/+$/, '') + '/super-agent';
      const taken = new Set(store.list().map(m => m.name)), base = (typeof input.name === 'string' && input.name.trim() || where.host.replace(/^.*@/, '')).slice(0, 26);
      let name = base; for (let i = 2; taken.has(name); i++) name = base + ' ' + i;
      const m = store.put({ name, kind: 'ssh', host: where.host, port: where.port, os: seen.os, folder, paid: input.paid === true, price: input.price, maxHours: input.maxHours, key: seen.key });
      const made = await machines.exec('ssh', [...require('./machine').sshArgs(m), m.host, m.os === 'windows' ? 'if not exist "' + folder.replace(/\//g, '\\') + '" mkdir "' + folder.replace(/\//g, '\\') + '"' : "mkdir -p '" + folder.replace(/'/g, "'\\''") + "'"]);
      if (made.code !== 0) { store.remove(m.id); throw new Error('连上了，但没能用这个文件夹：' + folder); }
      await machines.probe(m).catch(() => {});   // what cards it has, for the page
    }
    return { ok: true, view: view() };
  });
  handle('servers:check', async id => { const m = store.get(text(id, 80)); if (!m) throw new Error('找不到这台服务器'); const r = await machines.probe(m).catch(e => ({ ok: false, words: e.message })); return { ok: r.ok, words: r.words, needs: !r.ok && /输密码/.test(r.words) ? 'password' : null, view: view() }; });
  handle('servers:revoke', async ({ folder, machine } = {}) => { tools.revoke(text(folder, 2000), text(machine, 80)); return view(); });
  handle('servers:stop-job', async id => { const j = tools.data.jobs.find(x => x.id === text(id, 40)); if (j) await tools.stopJob(j); return view(); });
  handle('servers:remove', async id => {
    const m = store.get(text(id, 80));
    if (!m) return view();
    if (tools.view().jobs.some(j => j.machine === m.id)) throw new Error('这台服务器上还有后台任务，请先停掉');
    if (!await confirm('移除服务器「' + m.name + '」？', '服务器上的文件不动。' + (m.key ? '软件会顺手把自己的钥匙从服务器上拿掉。' : ''))) return view();
    await removeMachine(m.id);
    tools.forget(m.id);
    if (m.key && !tools.usable().some(x => x.host === m.host && x.port === m.port)) await setup.uninstall(m);
    return view();
  });
}
module.exports = { register };
