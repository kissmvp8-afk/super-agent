'use strict';
// 「加一台机器」只有这一张表（2026-12-26）：设置 → 服务器（servers.js）和研究路线图的训练机（research.js）共用，存的也是同一份（machine.js 的 MachineStore）。
//   两种机器：用 SSH 连的（钥匙、或输一次密码由软件装好钥匙），就是这台电脑。
//   SSH 的当场试连：连上才存，系统是 Windows 还是 Linux 由那边自己说；连不上时可以先存下（要自己选系统、写文件夹），以后再连。
//   租来的（每小时多少钱、一次最多几小时、AutoDL / RunPod / Vast.ai 用完自动关机）、学校的排队集群（Slurm）、训练跑崩自动停，两处一样。
// 平台令牌存进系统钥匙串（machines:token，主进程会先问一次）。密码只交给主进程用这一次（servers:add → ssh-setup.js），交出去的同时就从表里清空，不留在页面、也不进草稿。
//   MachineForm.create({ api, el, button, plainError, kinds, hosts, from, open, onDone({ id, known, view }), onCancel }) → form
//   MachineForm.chips({ el, hosts, words, onPick(host, chip) }) → 你电脑 SSH 配置（~/.ssh/config）里已经有的，一台一颗
//   MachineForm.away(node, then)  拿走一块时先折起来
window.MachineForm = (() => {
  const CLOUDS = [['none', '手动开关机'], ['autodl', 'AutoDL Pro'], ['runpod', 'RunPod'], ['vastai', 'Vast.ai']];
  const KINDS = [['ssh', '用 SSH 连的电脑或云服务器'], ['local', '就是这台电脑']];

  function away(node, then) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return then();
    const a = node.animate([{ height: node.offsetHeight + 'px', opacity: 1 }, { height: 0, opacity: 0, paddingBlock: 0, marginBlock: 0 }], { duration: 240, easing: 'cubic-bezier(.3,0,.2,1)' });
    node.style.overflow = 'hidden';
    a.onfinish = then; a.oncancel = then;
  }

  function chips({ el, hosts, words = '你电脑上连过的', onPick }) {
    if (!hosts?.length) return null;
    const list = el('div', 'sv-hosts');
    list.append(el('small', '', words));
    for (const h of hosts) {
      const chip = el('button', 'sv-chip add', h.host);
      chip.type = 'button';
      if (h.address) chip.title = (h.user ? h.user + '@' : '') + h.address;
      chip.addEventListener('click', () => onPick(h, chip));
      list.append(chip);
    }
    return list;
  }

  function create({ api, el, button, plainError, kinds = ['ssh', 'local'], hosts = null, from = {}, open = false, onDone, onCancel }) {
    const f = el('form', 'sv-form machine-form');
    const plain = (...a) => { const b = button(...a); b.type = 'button'; return b; };   // in a form a button sends it unless it says otherwise
    const field = (label, name, type, hint, cls = '') => {
      const wrap = el('label', 'sv-field ' + cls), i = el('input');
      Object.assign(i, { name, type, placeholder: hint, autocomplete: type === 'password' ? 'off' : 'on', spellcheck: false });
      wrap.append(el('span', '', label), i);
      return wrap;
    };
    const choice = (label, name, options, cls = '') => {
      const wrap = el('label', 'sv-field ' + cls), s = el('select');
      s.name = name;
      for (const [value, words] of options) { const o = el('option', '', words); o.value = value; s.append(o); }
      wrap.append(el('span', '', label), s);
      return wrap;
    };
    const row = (...nodes) => { const r = el('div', 'sv-row'); r.append(...nodes); return r; };
    // a switch, and what belongs to it unrolling under it
    const turn = (words, name, ...inside) => {
      const line = el('label', 'sv-paid'), box = el('input');
      Object.assign(box, { type: 'checkbox', name });
      box.setAttribute('role', 'switch');
      line.append(el('span', '', words), box);
      if (!inside.length) return { line, box, fold: null };
      const fold = el('div', 'sv-fold'), body = el('div', 'sv-money');
      body.append(...inside);
      fold.append(body);
      const set = () => { fold.classList.toggle('open', box.checked); body.inert = !box.checked; };
      box.addEventListener('change', set);
      set();
      return { line, box, fold };
    };

    const kind = choice('怎么连', 'kind', KINDS.filter(([k]) => kinds.includes(k)));
    const known = el('div', 'mf-hosts');
    const first = row(field('地址', 'host', 'text', 'root@123.45.6.7'), field('端口', 'port', 'text', '22', 'short'), field('密码', 'password', 'password', '有钥匙就空着'));
    const once = el('p', 'muted', '密码只用这一次：软件拿它装好自己的钥匙，以后不用再输，也不保存。');
    const place = row(field('名字', 'name', 'text', '不填就用地址'), field('文件夹', 'folder', 'text', ''));
    const paid = turn('租来的，按时间花钱', 'paid', field('每小时多少元', 'price', 'number', '2.5'), field('一次最多几小时', 'maxHours', 'number', '8'),
      choice('自动启停', 'platform', CLOUDS), field('实例编号', 'instance', 'text', '已有实例的 ID'), field('平台令牌', 'cloudKey', 'password', '保存到系统钥匙串'));
    paid.fold.querySelectorAll('input[type="number"]').forEach(i => { i.min = 0; i.step = 'any'; });
    const slurm = turn('学校或单位的集群，任务要排队（Slurm，用 sbatch 提交的那种）', 'slurm', field('分区（可空）', 'slurmPartition', 'text', '比如 gpu'), field('显卡', 'slurmGpus', 'text', '比如 1 或 a100:1'),
      field('最长运行时间', 'slurmTime', 'text', '比如 12:00:00'), field('计费账户（可空）', 'slurmAccount', 'text', '比如 lab-zhang'));
    const early = turn('训练明显跑崩了（出现 NaN、显存爆掉、成绩连续一分钟崩盘）就自动停', 'autoEarlyStop');
    paid.box.addEventListener('change', () => { if (paid.box.checked) early.box.checked = true; });
    const more = el('details', 'mf-more');
    more.open = open;
    more.append(el('summary', '', '名字、文件夹、排队集群'), place, slurm.line, slurm.fold, early.line);
    const say = el('p', 'sv-say');
    say.setAttribute('role', 'status');
    // not reached now: it can still be put down, then the person says what the program could not ask
    const later = el('div', 'mf-later');
    later.hidden = true;
    later.append(choice('那台是什么系统', 'os', [['unix', 'Linux / macOS'], ['windows', 'Windows']], 'short'), plain('先存下，以后再连', 'secondary small', keep));
    const go = el('button', 'primary');
    go.type = 'submit';
    const bar = el('div', 'sv-go');
    bar.append(go, plain('取消', 'link', () => onCancel(f)));

    const e = f.elements, v = name => e[name]?.value.trim() || null;
    const local = () => e.kind.value === 'local';
    const goWords = () => (from.again ? '重新连' : local() ? '用这台电脑' : '连上');
    if (from.again) f.append(first, once, say, bar);
    else f.append(...(kinds.length > 1 ? [kind] : []), known, first, once, paid.line, paid.fold, more, say, later, bar);
    if (kinds.length < 2 || from.again) { kind.hidden = true; f.append(kind); }

    // 就是这台电脑: nothing is rented and there is no SSH, so neither is asked (2026-12-11 实测)
    function shape() {
      const here = local();
      for (const n of [known, first, once, paid.line, paid.fold, slurm.line, slurm.fold]) n.hidden = here;
      e.name.placeholder = here ? '这台电脑' : '不填就用地址';
      e.folder.placeholder = here ? '完整路径，空着就在软件的工作副本里跑' : '训练项目在那台上的文件夹，空着就新建一个';
      if (here) { later.hidden = true; more.open = true; }
      say.textContent = '';
      go.textContent = goWords();
    }
    e.kind.addEventListener('change', shape);
    const cloud = () => !local() && paid.box.checked && e.platform.value !== 'none';
    if (!from.again) {
      const connection = () => { for (const n of [e.instance, e.cloudKey]) { n.value = ''; n.closest('label').hidden = e.platform.value === 'none'; } };
      e.platform.addEventListener('change', connection);
      connection();
    }
    shape();
    if (hosts) Promise.resolve(hosts).then(list => {
      const c = chips({ el, hosts: list, onPick: h => { e.host.value = h.host; e.port.value = ''; e.host.focus(); } });
      if (c) known.replaceChildren(c);
    }).catch(() => {});
    e.host.title = 'Tailscale 的机器名也行，比如 me@gpu-box';
    if (from.host) e.host.value = from.host;
    if (from.port) e.port.value = from.port;
    if (from.words) say.textContent = from.words;
    if (from.again) { e.host.readOnly = true; e.port.readOnly = true; }

    const common = () => ({ name: v('name'), folder: v('folder'), autoEarlyStop: early.box.checked });
    const remote = () => ({ host: v('host'), port: v('port'), ...common(), paid: paid.box.checked, ...(v('price') ? { price: v('price') } : {}), ...(v('maxHours') ? { maxHours: v('maxHours') } : {}),
      ...rented(),
      ...(slurm.box.checked ? { slurm: { partition: v('slurmPartition'), gpus: v('slurmGpus'), time: v('slurmTime'), account: v('slurmAccount') } } : {}) });
    const rented = () => (cloud() ? { platform: e.platform.value, instance: v('instance') } : {});
    // a managed cloud machine needs its platform's token; what is missing is said before anything is connected
    function cloudGap() {
      if (!cloud()) return false;
      if (slurm.box.checked) bad('云平台的机器不用排队，请关掉 Slurm');
      else if (!v('instance')) { bad('请填实例编号'); e.instance.focus(); }
      else if (!v('cloudKey')) { bad('请填平台令牌'); e.cloudKey.focus(); }
      else return false;
      return true;
    }
    async function finish(got) {
      if (cloud()) {
        const token = v('cloudKey');
        e.cloudKey.value = '';
        const kept = await busy('在存令牌…', async () => ({ ok: (await api.setMachineToken({ machine: got.id, token })).saved, words: '已添加机器，未保存令牌。再填一次令牌就能重存' }));
        if (!kept.ok) { savedId = got.id; bad(kept.words); return; }
      }
      onDone(got, f);
    }
    let savedId = null;   // the machine is in, only its token is not: trying again keeps to that machine
    function bad(words) { say.textContent = words; say.classList.add('bad'); }
    async function busy(words, work) {
      f.classList.add('is-busy'); go.disabled = true; go.textContent = words; say.textContent = ''; say.classList.remove('bad');
      try { return await work(); } catch (error) { return { ok: false, words: plainError(error) }; } finally { f.classList.remove('is-busy'); go.disabled = false; go.textContent = goWords(); }
    }
    async function keep() {
      if (cloudGap()) return;
      if (savedId) { await finish({ id: savedId, known: true, view: null }); return; }
      if (!v('host')) { e.host.focus(); return; }
      if (!v('folder')) { more.open = true; bad('先存下要写清文件夹：训练项目在那台电脑上的哪里'); e.folder.focus(); return; }
      const { host, slurm: queue, ...rest } = remote();
      const got = await busy('在存…', async () => ({ ok: true, ...await api.saveMachine({ ...rest, kind: 'ssh', host, os: queue ? 'unix' : e.os.value, name: rest.name || host.replace(/^.*@/, '').slice(0, 30), ...(queue ? { platform: 'slurm', slurm: queue } : {}) }) }));
      if (!got.ok) bad(got.words); else await finish({ id: got.id, known: false, view: null });
    }
    f.addEventListener('submit', async event => {
      event.preventDefault();
      if (local()) {
        const mine = common();
        const got = await busy('在存…', async () => ({ ok: true, ...await api.saveMachine({ ...mine, name: mine.name || '这台电脑', kind: 'local' }) }));
        if (!got.ok) bad(got.words); else onDone({ id: got.id, known: false, view: null }, f);
        return;
      }
      if (!v('host')) { e.host.focus(); return; }
      if (cloudGap()) return;
      if (savedId) { await finish({ id: savedId, known: true, view: null }); return; }
      const secret = e.password.value;
      e.password.value = '';
      const got = await busy('在连…', () => api.addServer({ ...(from.again ? { host: v('host'), port: v('port') } : remote()), password: secret || null }));
      if (got.ok) { await finish(got); return; }
      bad(got.words);
      later.hidden = Boolean(from.again);
      if (got.needs === 'password') e.password.focus();
    });
    return f;
  }

  return { create, chips, away };
})();
