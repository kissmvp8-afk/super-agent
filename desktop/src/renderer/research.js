// The page of one research request (docs/desktop-floors-research.md "研究层"): the experiment roadmap and its rounds. What waits for
// the user is on top, in one card (confirm the roadmap, agree to a paid run, pick the next round, a stuck step); below it the
// numbers of every round against the thresholds (one small chart per threshold), the curves of the last rounds laid over each
// other, and the rounds themselves, folded. Everything the AIs or the user wrote is shown with textContent only.
//
//   const view = ResearchView.mount(host, { api, nameOf(provider), onBack() })
//   view.open(request) ; view.refresh() ; view.output(chunk) ; view.close()
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const plainError = error => String(error && error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const num = n => (typeof n !== 'number' ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
  const op = o => (o === '<=' ? '≤' : '≥');
  const ago = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? m + ' 分钟' : Math.floor(m / 60) + ' 小时 ' + (m % 60) + ' 分'; };

  function button(text, cls, onClick) { const b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', onClick); return b; }

  // One threshold across the rounds: a dot per round (filled when it passed), a line through them, the threshold as a dashed line.
  function thresholdChart(t, rounds) {
    const pts = rounds.filter(r => r.verdict).map(r => ({ n: r.n, title: r.title, v: (r.verdict.find(x => x.key === t.key) || {}).value }))
      .filter(p => typeof p.v === 'number');
    const box = el('figure', 'rs-chart');
    const cap = el('figcaption', 'rs-chart-title');
    cap.append(el('b', '', t.label), el('span', 'muted', '　门槛 ' + op(t.op) + ' ' + num(t.target) + (t.unit ? ' ' + t.unit : '')));
    box.append(cap);
    if (!pts.length) { box.append(el('p', 'muted rs-chart-empty', '还没有数据')); return box; }
    const W = 300, H = 120, L = 34, R = 10, T = 10, B = 22;
    const vals = [...pts.map(p => p.v), t.target];
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const n0 = pts[0].n, n1 = Math.max(pts[pts.length - 1].n, n0 + 1);
    const x = n => L + (n - n0) / (n1 - n0) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': t.label + ' 每一轮的数值' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo + pad, hi - pad]) {
      const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab);
    }
    s.append(svg('line', { x1: L, x2: W - R, y1: y(t.target), y2: y(t.target), class: 'rs-target' }));
    if (pts.length > 1) {
      const polyPts = pts.map(p => x(p.n) + ',' + y(p.v)).join(' ');
      const areaPts = `${x(pts[0].n)},${H - B} ${polyPts} ${x(pts[pts.length - 1].n)},${H - B}`;
      s.append(svg('polygon', { points: areaPts, class: 'rs-area', fill: 'var(--rs-s1)' }));
      s.append(svg('polyline', { points: polyPts, class: 'rs-line' }));
    }
    for (const p of pts) {
      const pass = t.op === '<=' ? p.v <= t.target : p.v >= t.target;
      const g = svg('g', { class: 'rs-pt' });
      g.append(svg('circle', { cx: x(p.n), cy: y(p.v), r: 12, class: 'rs-hit' }), svg('circle', { cx: x(p.n), cy: y(p.v), r: 4.5, class: pass ? 'rs-dot pass' : 'rs-dot' }));
      const tip = svg('title'); tip.textContent = '第 ' + p.n + ' 轮「' + p.title + '」：' + num(p.v) + (t.unit ? ' ' + t.unit : '') + (pass ? '，过了' : '，没过');
      g.append(tip);
      const lab = svg('text', { x: x(p.n), y: H - 6, class: 'rs-tick', 'text-anchor': 'middle' }); lab.textContent = String(p.n);
      s.append(g, lab);
    }
    const last = pts[pts.length - 1];   // the latest value, labelled directly
    const lv = svg('text', { x: Math.min(x(last.n) + 7, W - R), y: y(last.v) - 7, class: 'rs-value', 'text-anchor': x(last.n) > W - 50 ? 'end' : 'start' });
    lv.textContent = num(last.v);
    s.append(lv);
    box.append(s);
    return box;
  }

  // One curve (reward...) of the last few rounds over each other: at most four rounds, a fixed colour per round slot.
  function curveChart(name, rounds) {
    const series = rounds.filter(r => r.data && r.data.curves && r.data.curves[name]).slice(-4).map((r, i) => ({ r, i, pts: r.data.curves[name] }));
    if (!series.length) return null;
    const box = el('figure', 'rs-chart rs-curve');
    box.append(el('figcaption', 'rs-chart-title', name));
    const W = 300, H = 140, L = 34, R = 10, T = 10, B = 22;
    const xs = series.flatMap(s => s.pts.map(p => p[0])), ys = series.flatMap(s => s.pts.map(p => p[1]));
    const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
    let lo = Math.min(...ys), hi = Math.max(...ys); if (lo === hi) { lo -= 1; hi += 1; }
    const x = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': name + ' 曲线，最近几轮叠在一起' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo, hi]) { const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab); }
    const end = svg('text', { x: W - R, y: H - 6, class: 'rs-tick', 'text-anchor': 'end' }); end.textContent = num(x1) + ' 步'; s.append(end);
    for (const se of series) {
      const line = svg('polyline', { points: se.pts.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' '), class: 'rs-series s' + (se.i + 1) });
      const tip = svg('title'); tip.textContent = '第 ' + se.r.n + ' 轮：最后 ' + num(se.pts[se.pts.length - 1][1]); line.append(tip);
      s.append(line);
    }
    box.append(s);
    if (series.length > 1) {
      const legend = el('div', 'rs-legend');
      for (const se of series) { const k = el('span', 'rs-key'); k.append(el('i', 'rs-swatch s' + (se.i + 1)), document.createTextNode('第 ' + se.r.n + ' 轮')); legend.append(k); }
      box.append(legend);
    }
    return box;
  }

  function mount(host, { api, nameOf = id => id, onBack = () => {} }) {
    let request = null, item = null, v = null, error = '', openRounds = new Set(), logOpen = false, draft = null, addingMachine = false, busy = false;
    const root = el('div', 'rs');
    host.append(root);

    async function act(fn) {
      if (busy) return;
      busy = true; error = '';
      try { const out = await fn(); if (out && out.request) v = out; } catch (e) { error = plainError(e); }
      busy = false;
      await refresh();
    }

    function status() {
      const line = el('div', 'rs-status');
      const r = v.rounds[v.rounds.length - 1];
      let words;
      if (v.status === 'done') words = '这一层做完了' + (v.best !== null ? '，最好的是第 ' + v.best + ' 轮' : '');
      else if (v.running && !v.roadmap) words = (nameOf(v.who && v.who.maker) || 'AI') + ' 正在看你的训练项目，拟实验路线图……';
      else if (v.running && r) {
        words = '第 ' + r.n + ' 轮「' + r.title + '」· ' + (v.stepWords[r.step] || r.step);
        if (r.step === 'run' && r.run) words += (r.run.phase ? '（' + r.run.phase + '中）' : '') + ' · 在「' + r.run.machine + '」上已跑 ' + ago(Date.now() - r.run.startedAt)
          + (r.run.words ? ' · ' + r.run.words : '');
      } else if (v.running) words = '正在准备……';
      else if (v.ask) words = '等你：' + v.ask.words;
      else words = '停着';
      line.append(el('span', 'rs-dot-live' + (v.running ? ' on' : v.ask ? ' ask' : '')), el('span', '', words));
      if (v.running) line.append(button('停下', 'link', () => act(() => api.researchStop(request))));
      else if (v.status !== 'done' && !v.ask) line.append(button('接着做', 'link', () => act(() => api.researchStart(request))));
      return line;
    }

    function machineForm() {
      const f = el('form', 'rs-machine-form');
      const row = (label, input) => { const l = el('label', 'rs-field'); l.append(el('span', '', label), input); return l; };
      const input = (name, placeholder, value = '') => { const i = el('input'); i.name = name; i.placeholder = placeholder; i.value = value; return i; };
      const kind = el('select'); kind.name = 'kind';
      for (const [k, t] of [['ssh', '用 SSH 连的电脑（自己的 Windows 显卡、租的云服务器，Tailscale 机器名也行）'], ['local', '就是这台电脑']]) { const o = el('option', '', t); o.value = k; kind.append(o); }
      const os = el('select'); os.name = 'os';
      for (const [k, t] of [['windows', 'Windows'], ['unix', 'Linux / macOS']]) { const o = el('option', '', t); o.value = k; os.append(o); }
      const paid = el('input'); paid.type = 'checkbox'; paid.name = 'paid';
      const paidRow = el('label', 'rs-check'); paidRow.append(paid, document.createTextNode(' 这台是租的，要花钱（每轮开跑前都先问你）'));
      const price = input('price', '每小时多少钱（元）'), cap = input('maxHours', '一轮最多跑几小时', '8');
      const money = el('div', 'rs-row'); money.append(row('价格', price), row('上限', cap)); money.hidden = true;
      paid.addEventListener('change', () => { money.hidden = !paid.checked; });
      const sshPart = el('div');
      sshPart.append(row('地址', input('host', '用户名@机器名，比如 me@gpu-pc')), row('系统', os), row('训练项目在那台电脑上的文件夹', input('folder', '比如 C:/Users/me/tita')));
      const localPart = el('div'); localPart.hidden = true;
      localPart.append(row('训练文件夹（空着就在软件的工作副本里跑）', input('localFolder', '完整路径，可不填')));
      kind.addEventListener('change', () => { sshPart.hidden = kind.value !== 'ssh'; localPart.hidden = kind.value === 'ssh'; });
      f.append(row('名字', input('name', '比如 家里的 Windows 显卡')), row('怎么连', kind), sshPart, localPart, paidRow, money,
        el('p', 'note', '软件用你电脑上已经配好的 SSH 钥匙连（不问密码，也不保存密码和钥匙）。网页版终端（WebShell）不能自动操作，不支持。'));
      const save = el('button', 'secondary small', '保存训练机'); save.type = 'submit';
      const cancel = button('取消', 'link', () => { addingMachine = false; render(); });
      const bar = el('div', 'rs-actions'); bar.append(save, cancel);
      f.append(bar);
      f.addEventListener('submit', async e => {
        e.preventDefault();
        const g = n => f.elements[n].value;
        try {
          const m = await api.saveMachine({ name: g('name'), kind: kind.value, host: g('host'), os: os.value, folder: kind.value === 'ssh' ? g('folder') : g('localFolder'),
            paid: paid.checked, price: g('price'), maxHours: g('maxHours') });
          draft.machine = m.id; addingMachine = false; error = '';
          v = await api.researchView(request);
        } catch (err) { error = plainError(err); }
        render();
      });
      return f;
    }

    function roadmapCard() {
      const rm = v.roadmap;
      if (!draft) draft = { thresholds: rm.thresholds.map(t => ({ ...t })), train: rm.train, eval: rm.eval, machine: v.machine || (v.machines[0] && v.machines[0].id) || null, autoRounds: v.autoRounds };
      const card = el('section', 'card rs-ask');
      card.append(el('div', 'tag', '实验路线图 · 等你确认'), el('h3', 'rs-goal', rm.goal || v.goal));
      if (rm.notes) card.append(el('p', 'rs-notes', (nameOf(rm.by) || 'AI') + '：' + rm.notes));
      card.append(el('div', 'rs-label', '指标门槛（软件按数字判过没过）'));
      const table = el('div', 'rs-thresholds');
      draft.thresholds.forEach((t, i) => {
        const row = el('div', 'rs-th');
        const label = el('input', 'rs-th-label'); label.value = t.label; label.setAttribute('aria-label', '指标名称');
        label.addEventListener('input', () => { t.label = label.value; });
        const sel = el('select'); for (const o of ['<=', '>=']) { const x = el('option', '', op(o)); x.value = o; x.selected = t.op === o; sel.append(x); }
        sel.addEventListener('change', () => { t.op = sel.value; });
        const target = el('input', 'rs-th-num'); target.value = String(t.target); target.inputMode = 'decimal'; target.setAttribute('aria-label', '门槛数字');
        target.addEventListener('input', () => { t.target = target.value; });
        const unit = el('span', 'muted', t.unit || '');
        const del = button('×', 'link', () => { draft.thresholds.splice(i, 1); render(); }); del.title = '去掉这条';
        row.append(label, el('code', 'rs-key-name', t.key), sel, target, unit, draft.thresholds.length > 1 ? del : el('span'));
        table.append(row);
      });
      card.append(table);
      const cmds = el('details', 'rs-cmds');
      cmds.append(el('summary', '', '训练和评估命令（之后每轮照这两条原样跑，AI 改不了）'));
      for (const [k, label] of [['train', '训练'], ['eval', '评估']]) {
        const l = el('label', 'rs-field'); const ta = el('textarea', 'mono'); ta.rows = 2; ta.value = draft[k];
        ta.addEventListener('input', () => { draft[k] = ta.value; });
        l.append(el('span', '', label), ta); cmds.append(l);
      }
      card.append(cmds);
      card.append(el('div', 'rs-label', '在哪台训练机上跑'));
      const machines = el('div', 'rs-machines');
      for (const m of v.machines) {
        const b = el('button', 'rs-machine' + (draft.machine === m.id ? ' on' : ''));
        b.type = 'button';
        b.append(el('b', '', m.name), el('span', 'muted', m.kind === 'local' ? (m.folder || '本机 · 在工作副本里跑') : m.host + (m.paid ? ' · 租的' + (m.price !== null && m.price !== undefined ? ' · ¥' + m.price + '/小时' : '') : '')));
        b.addEventListener('click', () => { draft.machine = m.id; render(); });
        machines.append(b);
      }
      if (!addingMachine) machines.append(button('＋ 添加训练机', 'link', () => { addingMachine = true; render(); }));
      card.append(machines);
      if (addingMachine) card.append(machineForm());
      const autoRow = el('label', 'rs-auto');
      const auto = el('input'); auto.type = 'number'; auto.min = '0'; auto.max = '10'; auto.value = String(draft.autoRounds);
      auto.addEventListener('input', () => { draft.autoRounds = auto.value; });
      autoRow.append(document.createTextNode('没达标时，在自己的训练机上按推荐方案自动连跑 '), auto, document.createTextNode(' 轮再停下问你（租的机器每轮都先问）'));
      card.append(autoRow);
      const go = el('button', 'primary', '路线图没问题，开跑');
      go.type = 'button';
      go.disabled = !draft.machine || busy;
      go.addEventListener('click', () => act(() => api.researchConfirm(request, { thresholds: draft.thresholds, train: draft.train, eval: draft.eval,
        machine: draft.machine, autoRounds: Number(draft.autoRounds) })));
      const bar = el('div', 'rs-actions'); bar.append(go);
      card.append(bar);
      return card;
    }

    function chooseCard(r) {
      const card = el('section', 'card rs-ask');
      card.append(el('div', 'tag', '等你选下一轮'), el('p', '', v.ask.words));
      const c = r.conclusion;
      if (c) {
        const opts = el('div', 'rs-options');
        c.options.forEach((o, i) => {
          const b = el('button', 'rs-option' + (i === c.recommended ? ' rec' : ''));
          b.type = 'button';
          b.append(el('b', '', o.title + (i === c.recommended ? '（推荐）' : '')), el('span', '', o.what));
          b.addEventListener('click', () => act(() => api.researchChoose(request, i)));
          opts.append(b);
        });
        card.append(opts);
      }
      const own = el('form', 'rs-own');
      const ta = el('textarea'); ta.rows = 2; ta.placeholder = '或者写下你想试的……';
      const send = el('button', 'secondary small', '按我说的试'); send.type = 'submit';
      own.append(ta, send);
      own.addEventListener('submit', e => { e.preventDefault(); if (ta.value.trim()) act(() => api.researchChoose(request, { title: '你的方案', what: ta.value })); });
      card.append(own, button('够了，这一层到这里为止', 'link', () => act(() => api.researchEnd(request))));
      return card;
    }

    function askCard() {
      const r = v.rounds[v.rounds.length - 1];
      if (v.ask.kind === 'roadmap' && v.roadmap) return roadmapCard();
      if (v.ask.kind === 'choose' && r) return chooseCard(r);
      const card = el('section', 'card rs-ask' + (v.ask.kind === 'stuck' ? ' stuck' : ''));
      card.append(el('div', 'tag', v.ask.kind === 'paid' ? '要花钱，先问你' : '卡住了'), el('p', '', v.ask.words));
      const bar = el('div', 'rs-actions');
      if (v.ask.kind === 'paid') bar.append(el('button', 'primary', '开跑这一轮'), button('先不跑', 'link', () => act(() => api.researchStop(request))));
      else bar.append(el('button', 'primary', '再试一次'));
      bar.firstChild.type = 'button';
      if (v.ask.kind === 'paid' && !v.quote) {
        bar.firstChild.disabled = true;
        const price = el('input'); price.type = 'number'; price.min = '0.01'; price.step = '0.01'; price.placeholder = '每小时多少元'; price.setAttribute('aria-label', '租机每小时单价');
        bar.append(price, button('保存单价', 'link', () => act(() => api.saveMachine({ ...v.machineInfo, price: price.value }))));
      }
      bar.firstChild.addEventListener('click', () => act(() => (v.ask.kind === 'paid' ? api.researchApproveRun(request, v.quote?.version) : api.researchRetry(request))));
      card.append(bar);
      return card;
    }

    function roundCard(r) {
      const open = openRounds.has(r.n);
      const card = el('article', 'rs-round' + (r.n === v.best ? ' best' : '') + (open ? ' open' : ''));
      const head = el('button', 'rs-round-head');
      head.type = 'button';
      head.setAttribute('aria-expanded', String(open));
      head.append(el('span', 'rs-round-n', '第 ' + r.n + ' 轮'), el('span', 'rs-round-title', r.title));
      const marks = el('span', 'rs-round-marks');
      if (r.verdict) for (const t of r.verdict) marks.append(el('span', 'rs-mark' + (t.pass ? ' pass' : ''), (t.pass ? '✓ ' : '✗ ') + t.label + ' ' + num(t.value)));
      else marks.append(el('span', 'muted', v.stepWords[r.step] || r.step));
      if (r.n === v.best) marks.append(el('span', 'rs-best', '目前最好'));
      head.append(marks);
      head.addEventListener('click', () => { if (open) openRounds.delete(r.n); else openRounds.add(r.n); render(); });
      card.append(head);
      if (!open) return card;
      const body = el('div', 'rs-round-body');
      const part = (title, text, who) => { if (!text) return; const p = el('div', 'rs-part'); p.append(el('div', 'rs-label', title + (who ? ' · ' + nameOf(who) : '')), el('p', '', text)); body.append(p); };
      part('这一轮试什么', r.plan.what);
      if (r.change) part('改了什么', r.change.summary, r.change.by);
      if (r.review && r.review.problems.length) part('审改动时提的', r.review.problems.join('；'), r.review.by);
      if (r.conclusion) part('结论', r.conclusion.text, r.conclusion.by);
      if (r.flaws && r.flaws.length) part('被挑出的毛病', r.flaws.join('；'), r.critique && r.critique.by);
      if (r.trace) part('记录', '版本 ' + r.trace.commit.slice(0, 8) + (r.trace.seed !== null && r.trace.seed !== undefined ? ' · 种子 ' + r.trace.seed : '') + ' · 数据在 ' + r.trace.machine.name + '：' + r.trace.metricsFile);
      card.append(body);
      return card;
    }

    function render() {
      if (!v) { root.replaceChildren(el('p', 'muted', '正在读取……')); return; }
      const parts = [];
      const head = el('div', 'outline-head');
      head.append(button('← 返回项目', 'link', onBack), el('span', 'note', (v.floorName || '研究层') + ' · 研究实验'));
      const echo = el('div', 'card request-echo');
      echo.append(el('div', 'tag', '你的目标'), el('div', 'text', item ? item.text : v.goal));
      parts.push(head, echo, status());
      if (error) parts.push(el('div', 'error', error));
      if (v.ask) parts.push(askCard());
      const done = v.rounds.filter(r => r.verdict);
      if (done.length && v.roadmap) {
        const charts = el('section', 'rs-charts');
        for (const t of v.roadmap.thresholds) charts.append(thresholdChart(t, v.rounds));
        const names = [...new Set(done.flatMap(r => Object.keys((r.data && r.data.curves) || {})))].slice(0, 2);
        for (const n of names) { const c = curveChart(n, done); if (c) charts.append(c); }
        parts.push(charts);
      }
      if (v.rounds.length) {
        const list = el('section', 'rs-rounds');
        for (const r of [...v.rounds].reverse()) list.append(roundCard(r));
        parts.push(list);
      }
      const r = v.rounds[v.rounds.length - 1];
      if (r && r.run && r.run.tail) {
        const log = el('details', 'rs-log');
        log.open = logOpen;
        log.addEventListener('toggle', () => { logOpen = log.open; });
        log.append(el('summary', '', '训练机上最后的输出'), el('pre', 'log', r.run.tail));
        parts.push(log);
      }
      if (v.roadmap && !v.ask) {
        const more = el('details', 'rs-cmds');
        more.append(el('summary', '', '路线图'), el('p', '', v.roadmap.goal),
          el('ul', '', ''));
        for (const t of v.roadmap.thresholds) more.lastChild.append(el('li', '', t.label + ' ' + op(t.op) + ' ' + num(t.target) + (t.unit ? ' ' + t.unit : '')));
        more.append(el('pre', 'log', v.roadmap.train + '\n' + v.roadmap.eval));
        parts.push(more);
      }
      root.replaceChildren(...parts);
    }

    async function refresh() {
      if (!request) return;
      const want = request;
      try { const got = await api.researchView(want); if (want !== request) return; v = got; } catch (e) { error = plainError(e); }
      if (v && item) v.floorName = item.floorName;
      render();
    }

    return {
      async open(it) { item = it; request = it.id; v = null; draft = null; error = ''; openRounds = new Set(); addingMachine = false; render(); await refresh(); },
      refresh, close() { request = null; item = null; v = null; },
      get request() { return request; },
    };
  }

  window.ResearchView = { mount, thresholdChart, curveChart };
})();
