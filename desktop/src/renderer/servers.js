'use strict';
// 控制室里的「服务器」（2026-12-22）：各层能自己用的那几台。一台一张卡，画成机柜：几张显卡几个槽，有人在用的槽亮着；下面是哪些项目可以用它、
// 正在后台跑什么。电脑的 SSH 配置里已经有的，点一下就加；要密码的，输一次。密码只交给主进程用这一次，这里交完就清空。
//   window.createServersPanel({ body, api, el, button, plainError }) → { load() }

window.createServersPanel = function ({ body, api, el, button, plainError }) {
  let view = null, form = null, open = false, error = '';
  const checks = new Map();   // machine id -> 'busy' | { ok, words, needs }
  const SVG = 'http://www.w3.org/2000/svg';
  const since = at => { const m = Math.max(0, Math.round((Date.now() - at) / 60000)); return m < 60 ? m + ' 分钟' : m < 2880 ? Math.floor(m / 60) + ' 小时' : Math.floor(m / 1440) + ' 天'; };

  // the rack: a shelf for each slot; lit while something runs there
  function rack(m, state) {
    const n = Math.max(2, Math.min(4, m.slots || 1)), svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 40 46'); svg.setAttribute('class', 'sv-rack'); svg.setAttribute('aria-hidden', 'true');
    const add = (tag, attrs, cls) => { const x = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) x.setAttribute(k, v); if (cls) x.setAttribute('class', cls); svg.append(x); };
    add('rect', { x: 3, y: 3, width: 34, height: 40, rx: 5 }, 'case');
    const h = 34 / n;
    for (let i = 0; i < n; i++) {
      const y = 6 + i * h;
      add('rect', { x: 7, y, width: 26, height: h - 2.5, rx: 2 }, 'shelf');
      add('circle', { cx: 28.5, cy: y + (h - 2.5) / 2, r: 1.7 }, 'lamp' + (i < m.busy ? ' busy' : state?.ok ? ' ok' : state?.ok === false ? ' bad' : ''));
      add('path', { d: 'M10.5 ' + (y + (h - 2.5) / 2) + 'h9' }, 'vent');
    }
    return svg;
  }

  const leave = window.MachineForm.away;   // what is taken away folds up first
  async function act(work, node = null) {
    error = '';
    try {
      const next = await work();
      if (next?.machines) { const show = () => { view = next; paint(); }; if (node) leave(node, show); else show(); }
    } catch (e) { error = plainError(e); paint(); }
  }

  async function check(m) {
    checks.set(m.id, 'busy'); paint();
    try { const got = await api.checkServer(m.id); checks.set(m.id, got); if (got.view) view = got.view; } catch (e) { checks.set(m.id, { ok: false, words: plainError(e) }); }
    paint();
  }

  function card(m) {
    const state = checks.get(m.id), box = el('article', 'sv-card'), info = el('div', 'sv-info');
    box.dataset.id = m.id;
    if (state === 'busy') box.classList.add('is-checking');
    const name = el('div', 'sv-name', m.name);
    if (m.paid) name.append(el('i', 'sv-tag', m.price ? '租 ¥' + m.price + '/时' : '租'));
    const gpus = Object.entries((m.gpus || []).reduce((all, g) => ({ ...all, [g]: (all[g] || 0) + 1 }), {})).map(([g, n]) => g.replace(/^NVIDIA (?:GeForce )?/, '') + (n > 1 ? ' ×' + n : ''));
    info.append(name, el('div', 'sv-host', [...(m.kind === 'local' ? ['就是这台电脑，研究层拿它训练'] : m.host === m.name ? [] : [m.host + (m.port ? ':' + m.port : '')]), ...gpus].join(' · ')));
    if (state && state !== 'busy') info.append(el('div', 'sv-state ' + (state.ok ? 'ok' : 'bad'), state.ok ? '连得上' : state.words));
    const tools = el('div', 'sv-tools');
    if (state?.needs === 'password') tools.append(button('输密码重新连', 'secondary small', () => ask({ host: m.host, port: m.port, again: true })));
    tools.append(button(state === 'busy' ? '在试…' : '试连', 'link', () => check(m)), button('移除', 'link sv-off', () => act(() => api.removeServer(m.id))));
    if (state === 'busy') tools.querySelector('.link').disabled = true;
    const head = el('div', 'sv-head');
    head.append(rack(m, state), info, tools);
    box.append(head);

    const jobs = view.jobs.filter(j => j.machine === m.id);
    for (const j of jobs) {
      const row = el('div', 'sv-job' + (j.state === 'queued' ? ' queued' : '')), what = el('span', 'sv-what', j.name);
      const share = j.startedAt && j.hours ? Math.min(1, (Date.now() - j.startedAt) / (j.hours * 3600000)) : 0;
      row.style.setProperty('--share', share);
      what.title = j.project + (j.startedAt ? '，最多 ' + j.hours + ' 小时' : '');
      row.append(el('i', 'sv-bar'), what, el('small', '', j.project + ' · ' + (j.state === 'queued' ? '排队' : j.state === 'stop_unknown' ? '未确认停止，可能仍计费' : j.state === 'unverifiable' ? '无法核实运行状态' : since(j.startedAt))), button('停掉', 'link', () => act(() => api.stopServerJob(j.id), row)));
      box.append(row);
    }
    const grants = view.grants.filter(g => g.machine === m.id);
    if (grants.length) {
      const list = el('div', 'sv-grants');
      list.append(el('small', '', '可以用它的'));
      for (const g of grants) {
        const chip = el('button', 'sv-chip', g.project); chip.type = 'button';
        chip.title = '收回：下次用之前再问你'; chip.setAttribute('aria-label', '不让「' + g.project + '」再用这台');
        chip.append(el('b', '', '×'));
        chip.addEventListener('click', () => act(() => api.revokeServer({ folder: g.folder, machine: g.machine }), chip));
        list.append(chip);
      }
      box.append(list);
    }
    return box;
  }

  // The form keeps what was typed while the rest is painted again. It is the one the research page uses too (machine-form.js).
  function ask(from = {}) {
    open = true;
    form = window.MachineForm.create({ api, el, button, plainError, from, hosts: from.again ? null : view.hosts,
      onCancel: old => leave(old, () => { open = false; form = null; paint(); }),
      onDone: (got, old) => leave(old, async () => {
        if (got.view) return done(got);
        try { done({ ...got, view: await api.listServers() }); } catch (e) { error = plainError(e); open = false; form = null; paint(); }
      }) });
    paint();
    form.elements[from.host ? 'password' : 'host'].focus();
  }
  function done(got) {
    view = got.view; open = false; form = null; error = ''; checks.clear();
    const m = view.machines.find(x => x.id === got.id);
    if (m && m.kind !== 'local' && got.ok) checks.set(m.id, { ok: true });
    paint();
    if (m) body.querySelector('[data-id="' + CSS.escape(m.id) + '"]')?.classList.add('is-new');
  }

  function hostChips() {
    return window.MachineForm.chips({ el, hosts: view.hosts, onPick: async (h, chip) => {
      chip.disabled = true; chip.classList.add('is-busy'); error = '';
      try {
        const got = await api.addServer({ host: h.host });
        if (got.ok) done(got); else if (got.needs === 'password') ask({ host: h.host, words: got.words }); else { error = got.words; paint(); }
      } catch (e) { error = plainError(e); paint(); }
    } });
  }

  function paint() {
    if (!view) return;
    const parts = view.machines.map(card);
    if (!parts.length && !open) parts.push(el('p', 'muted sv-empty', '加一台，各层就能自己上去装环境、跑训练、取回结果。第一次用会先问你，删东西这类每次都问。'));
    if (error) { const e = el('p', 'error', error); e.setAttribute('role', 'alert'); parts.push(e); }
    if (open && form) parts.push(form);
    else {
      const add = button('加一台机器', 'secondary sv-add', () => ask());
      parts.push(...[hostChips(), add].filter(Boolean));
    }
    const typing = form?.contains(document.activeElement) ? document.activeElement : null;
    body.replaceChildren(...parts);
    typing?.focus({ preventScroll: true });
  }

  async function load() {
    try { view = await api.listServers(); error = ''; } catch (e) { error = plainError(e); view ||= { machines: [], hosts: [], jobs: [], grants: [] }; }
    paint();
  }
  api.onServersChanged(() => { if (view && body.offsetParent) load(); });
  return { load };
};
