'use strict';
// 工作流面板（UI-3，2026-12-30）：左边三列拓扑（Lead → Agents → Tools），右边检查器；「证据链」在同一个容器里复用 swarm-figures.js 的
// 论断反查。只画真实状态：floors:list(true) 每条任务的 collaboration（lanes、history、evidence）、训练机、GitHub 连接。没有记录就不画，不猜。
//
//   const pane = WorkflowPane.mount(host, { nameOf, onSelectNode, onOpen, onOpenEvidence, controls });
//   pane.update({ project, floors, machines, github, now })   重画，同样的内容不动
//   pane.selectNode(id, { silent })   选中一个节点（也收 { floor, request, lane }）；silent 不回调
//   pane.selected                      当前节点的定位信息 { id, role, kind, floor, template, request, lane, module, chapter, round, seed, stepKey }
//   pane.showEvidence(on, { request })  切「拓扑 / 证据链」
//   pane.destroy()
// 不碰 localStorage，不找页面上的固定元素，挂在哪都行（悬浮窗现在用，UI-4 三框工作台直接挂）。
(() => {
  const WORD = { working: '执行中', wait: '待确认', stuck: '受阻', done: '已完成', paused: '已暂停', pending: '等回单', todo: '待开始' };
  const ORDER = { wait: 0, stuck: 1, working: 2, pending: 3, paused: 4, todo: 5, done: 6 };
  const HOUR = 3600000;
  const words = () => (typeof window !== 'undefined' && window.ToolWords ? window.ToolWords : require('../tool-words')).wordOf;
  const taskOf = () => (typeof window !== 'undefined' && window.Collaboration ? window.Collaboration : require('./collaboration')).task;
  const WEB = new Set(['联网检索', '搜索', '读网页']), LOCAL = new Set(['读文件', '改代码', '批量改代码', '写文件', '跑命令', '搜代码', '找文件']);
  const stateOf = s => ({ working: 'working', doing: 'working', wait: 'wait', stuck: 'stuck', failed: 'stuck', done: 'done', returned: 'done', paused: 'paused', pending: 'pending' })[s] || 'todo';
  const TICKET = { asked: '已提出', accepted: '已接单', running: '办理中' };

  // 「module:2」「fork:r3c1」「seat:0」 → where that is, for the pane beside it (artifacts-pane.js focusTarget)
  function placeOf(lane) {
    const m = /^(module|chapter|seed):(\d+)$/.exec(lane || '');
    if (m) return { [m[1]]: Number(m[2]), stepKey: lane };
    const fork = /^fork:r(\d+)c(\d+)$/.exec(lane || '');
    if (fork) return { round: Number(fork[1]), stepKey: 'fork:' + fork[2] };
    return {};
  }
  const targetOf = n => (n ? { id: n.id, role: n.role, kind: n.kind, floor: n.floor || null, template: n.template || null, request: n.request || null, lane: n.lane || null, ...placeOf(n.lane) } : null);

  // One task (a floor's room) as the people on it: a lane each when it runs in lanes, else who wrote and who checked it.
  function agentsOf(item) {
    const { f, room, data, calls } = item, base = { role: 'agent', floor: f.id, floorName: f.name, template: f.template || 'build', request: room.id, task: item.title };
    const lanes = (data.lanes || []).filter(l => l.id !== 'main');
    const main = (data.lanes || []).find(l => l.id === 'main');
    const history = data.history || [];
    const matches = (record, actor) => record?.provider && record.provider === actor.provider && (!record.model || !actor.model || record.model === actor.model);
    const effortFor = (laneId, actor, { call, lane, work } = {}) => call?.effort || (matches(lane, actor) && lane.effort)
      || (matches(work, actor) && work.effort) || history.findLast(h => (h.lane || 'main') === laneId && matches(h, actor))?.effort;
    // the reviewers reading right now, each a seat of its own
    const seats = data.review?.status === 'running' ? (data.review.branches || []).flatMap((b, i) => {
      const lane = 'seat:' + i;
      if (lanes.some(l => l.id === lane)) return [];
      const call = calls.find(c => c.lane === lane), provider = call?.provider || b.provider || null, model = call?.model || b.model || null;
      return [{ ...base, id: room.id + '|' + lane, lane, kind: 'check', name: b.name, provider, model,
        effort: effortFor(lane, { provider, model }, { call, lane: b }), state: call ? 'working' : stateOf(b.status), summary: b.focus || item.summary }];
    }) : [];
    if (lanes.length || seats.length) {
      const out = lanes.map(l => {
        const call = calls.find(c => c.lane === l.id), last = (data.stream || []).find(e => e.lane === l.id);
        const provider = call?.provider || l.provider || null, model = call?.model || l.model || null;
        const output = item.steps.find(s => s.part === l.id)?.output;
        return { ...base, id: room.id + '|' + l.id, lane: l.id, kind: l.kind, name: l.label, provider, model,
          effort: effortFor(l.id, { provider, model }, { call, lane: l, work: output }),
          state: call ? 'working' : stateOf(l.status), summary: call?.liveAction || call?.task || last?.title || item.summary };
      }).concat(seats);
      // somebody at work on the task itself, in none of its lanes
      const loose = calls.find(c => !out.some(a => a.lane === c.lane) && !seats.some(s => s.provider === c.provider && s.state === 'working'));
      if (loose) {
        const lane = loose.lane || 'main';
        const effort = effortFor(lane, loose, { call: loose, lane: lane === 'main' ? main : null, work: lane === 'main' ? (data.work || []).find(w => matches(w, loose)) : null });
        out.push({ ...base, id: room.id + '|main', lane: 'main', kind: 'floor', name: f.name, provider: loose.provider || null, model: loose.model || null,
          effort, state: 'working', summary: loose.liveAction || loose.task || item.summary });
      }
      return out;
    }
    const work = (data.work || []).filter((w, i, all) => w.provider && all.findIndex(x => x.label === w.label) === i).slice(0, 4);
    if (work.length > 1) return work.map(w => {
      const call = calls.find(c => matches(c, w));
      return { ...base, id: room.id + '|work:' + w.label, lane: 'main', kind: /复核|检查|审|核/.test(w.label) ? 'check' : 'work', name: f.name + ' · ' + w.label,
        provider: w.provider, model: call?.model || w.model || null, effort: effortFor('main', w, { call, lane: main, work: w }),
        state: call ? 'working' : stateOf(item.state), summary: call?.task || w.detail || item.summary };
    });
    const call = calls[0], hist = history.findLast(h => h.provider), one = call || (main?.provider && main) || work[0] || hist || (room.team || []).find(t => t.job !== '规划') || {};
    const effort = effortFor(one.lane || 'main', one, { call, lane: main, work: work[0] });
    return [{ ...base, id: room.id + '|main', lane: 'main', kind: 'floor', name: f.name, provider: one.provider || null, model: one.model || null, effort, state: stateOf(item.state), summary: item.summary }];
  }

  // The three columns and who calls whom. Counts are calls and tool uses the app itself logged (board-history.js, 60 days).
  function topology(snap = {}) {
    const floors = (snap.floors || []).filter(f => f && (!f.virtual || f.rooms?.length)), now = snap.now || Date.now();
    const items = floors.flatMap(f => (f.rooms || []).map(r => taskOf()(f, r)));
    const agents = [], edges = [], tools = new Map();
    const tool = (id, kind, name, sub, extra = {}) => { if (!tools.has(id)) tools.set(id, { id: 'tool:' + id, role: 'tool', kind, name, sub, state: 'idle', ...extra }); return tools.get(id); };
    const link = (from, to, count = null, note = '') => {
      const e = edges.find(x => x.from === from && x.to === to);
      if (e) { if (count != null) e.count = (e.count || 0) + count; } else edges.push({ from, to, count, ...(note ? { note } : {}) });
    };
    const rows = [], calls = [];
    const wordOf = words();
    for (const item of items) {
      const mine = agentsOf(item), history = item.data.history || [];
      agents.push(...mine);
      rows.push(...history);
      calls.push(...item.calls);
      const byLane = h => (mine.length === 1 ? mine[0] : mine.find(a => a.lane === h.lane && a.lane !== 'main') || mine.find(a => a.lane === 'main' && a.provider === h.provider));
      for (const a of mine) link('lead', a.id, history.filter(h => byLane(h) === a).length);
      for (const h of history) {
        const a = byLane(h);
        for (const act of a ? h.actions || [] : []) {
          const w = wordOf(act.name), n = act.count || 1;
          if (WEB.has(w)) link(a.id, tool('web', 'web', '联网资料', '检索与读网页').id, n);
          else if (LOCAL.has(w)) link(a.id, tool('files', 'files', '项目文件与命令', '工作副本里').id, n);
        }
      }
      const sources = (item.data.evidence?.entries || []).filter(e => e.kind === 'source').length, read = (item.data.checks || []).find(c => c.name === '文献');
      if (sources || (read && !read.warn)) {
        const t = tool('papers', 'papers', '论文库', read?.detail || '');
        if (sources) t.sub = '引用 ' + sources + ' 条出处';
        for (const a of mine.filter(a => a.kind !== 'check')) link(a.id, t.id, null, sources ? '引用 ' + sources + ' 条' : read.detail);
      }
      const pr = snap.prs?.[item.room.id];
      if (pr?.number) for (const a of mine) link(a.id, 'tool:github', null, 'PR #' + pr.number);
    }
    if (snap.github?.link || edges.some(e => e.to === 'tool:github')) tool('github', 'github', 'GitHub', snap.github?.link ? [snap.github.link.repo, snap.github.link.branch].filter(Boolean).join(' · ') : '已连接');
    for (const m of snap.machines || []) {
      const slots = m.slots || [], busy = slots.filter(s => s.busy), t = tool('machine:' + m.id, 'machine', m.name, [m.gpus?.[0]?.name || (m.kind === 'ssh' ? '服务器' : '训练机'), slots.length && busy.length + '/' + slots.length + ' 在用'].filter(Boolean).join(' · '),
        { state: busy.length ? 'working' : 'idle' });
      for (const s of busy) {
        const mine = agents.filter(a => a.request === s.busy.request);
        const at = mine.filter(a => a.state === 'working');
        for (const a of (at.length ? at : mine)) link(a.id, t.id, null, '正在用');
      }
    }
    for (const f of floors) {
      const names = (f.experts || []).filter(Boolean);
      if (!names.length || !(f.rooms || []).length) continue;
      const t = tool('experts', 'experts', '愚公专家', '');
      t.experts = [...new Set([...(t.experts || []), ...names])];
      t.sub = t.experts.length + ' 位在场';
      for (const a of agents.filter(a => a.floor === f.id)) link(a.id, t.id, null, names.length + ' 位');
    }
    // what a tool is doing right now is what its callers are
    for (const t of tools.values()) if (t.kind === 'web' || t.kind === 'files')
      if (calls.some(c => typeof c.liveAction === 'string' && [...(t.kind === 'web' ? WEB : LOCAL)].some(w => c.liveAction.includes(w)))) t.state = 'working';
    agents.sort((a, b) => ORDER[a.state] - ORDER[b.state]);
    const recordedPlan = rows.findLast(h => /规划|大纲|拆分/.test(h.name || '') && h.provider);
    const planned = recordedPlan || items.flatMap(i => i.room.team || []).find(t => t.job === '规划' && t.provider) || {};
    const active = agents.filter(a => a.state === 'working').length;
    const lead = { id: 'lead', role: 'lead', kind: 'lead', name: '项目总管', provider: planned.provider || null, model: planned.model || null, effort: recordedPlan?.effort,
      state: agents.some(a => a.state === 'wait') ? 'wait' : active ? 'working' : agents.length && agents.every(a => a.state === 'done') ? 'done' : 'idle',
      summary: '把需求拆开，派给各层，并把结果收回来。' };
    const handoffs = floors.flatMap(f => (f.tickets || []).filter(t => TICKET[t.status] || t.needsUser)).filter((t, i, all) => all.findIndex(x => x.id === t.id) === i)
      .map(t => ({ from: t.from, to: t.to, text: t.text || '', state: t.needsUser ? '等你点头' : TICKET[t.status] }));
    return { lead, agents, tools: [...tools.values()], edges, handoffs, active, floors, items,
      perHour: rows.filter(h => (h.start || h.queued) >= now - HOUR).length,
      waiting: agents.filter(a => a.state === 'wait' || a.state === 'stuck').length,
      evidence: items.filter(i => i.data.claims?.length || i.data.evidence?.entries?.length) };
  }
  // One node's lines in the inspector: who calls it, what it calls, and the slips between floors
  function connections(t, id) {
    const all = [t.lead, ...t.agents, ...t.tools], by = new Map(all.map(n => [n.id, n])), said = e => (e.count ? e.count + ' 次' : e.note || '');
    const node = by.get(id), out = [];
    for (const e of t.edges) {
      if (e.to === id && by.has(e.from)) out.push({ way: 'by', id: e.from, name: by.get(e.from).name, words: said(e) });
      if (e.from === id && by.has(e.to)) out.push({ way: 'to', id: e.to, name: by.get(e.to).name, words: said(e) });
    }
    const floorName = f => t.floors.find(x => x.id === f)?.name || '其他层';
    if (node?.floor) for (const h of t.handoffs) if (h.from === node.floor || h.to === node.floor)
      out.push({ way: h.from === node.floor ? 'ask' : 'asked', id: null, name: floorName(h.from === node.floor ? h.to : h.from), words: h.state, text: h.text });
    return out;
  }

  const ROW = 60;
  // Rows of a column, centred against the tallest one
  const topOf = (i, n, rows) => ((rows - n) / 2 + i) * ROW;
  // A long list of agents scrolls; the lead and the tools stay beside its first rows, where they are seen without scrolling
  const FEW = 4, rowsOf = (n, rows) => Math.max(n, Math.min(rows, FEW));

  if (typeof module !== 'undefined' && module.exports) module.exports = { topology, connections, placeOf, targetOf, topOf, WORD, mount: (...a) => mount(...a) };
  if (typeof window !== 'undefined') window.WorkflowPane = { mount, topology, connections, targetOf };

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function svg(tag, attrs) { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }
  const GLYPH = {
    lead: 'M12 4v5M5 20v-4a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v4M12 9v11', web: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    files: 'M4 6h16v12H4zM8 10l2.5 2L8 14M12.5 14H16', papers: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h6M9 16h6', machine: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
    github: 'M7 5a2 2 0 1 0 0 .01M7 7v10M7 19a2 2 0 1 0 0 .01M17 7a2 2 0 1 0 0 .01M17 9c0 4-10 2-10 6', experts: 'M12 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM5 20c.6-4 3.4-6 7-6s6.4 2 7 6',
    agent: 'M5 8h14v11H5zM12 4v4M9 13v1.5M15 13v1.5',
  };
  function face(n, nameOf) {
    const box = el('span', 'wp-icon');
    if (n.provider && typeof window !== 'undefined' && window.AiFace?.fill) { box.className = 'wp-icon is-ai sf-face'; window.AiFace.fill(box, n.provider); box.setAttribute('aria-hidden', 'true'); return box; }
    const s = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.append(svg('path', { d: GLYPH[n.kind] || GLYPH.agent }));
    box.append(s);
    return box;
  }

  function mount(host, { nameOf = p => p, onSelectNode, onOpen, onOpenEvidence, controls } = {}) {
    let snap = null, topo = null, picked = null, mode = 'map', seen = '', evidenceRequest = null, showDone = false, figures = null;
    const root = el('section', 'wp-pane');
    root.setAttribute('aria-label', '工作流');
    const head = el('header', 'wp-head'), body = el('div', 'wp-body');
    root.append(head, body);
    host.replaceChildren(root);
    const providerOf = n => n.provider && (nameOf(n.provider) || n.provider);
    const fallbackOf = n => n.role === 'lead' ? '规划与分派' : '还没派人';
    const subOf = n => n.role === 'tool' ? n.sub : [providerOf(n), n.model].filter(Boolean).join(' · ') || fallbackOf(n);
    const nodeOf = id => [topo.lead, ...topo.agents, ...topo.tools].find(n => n.id === id) || null;
    const shownAgents = () => { const open = topo.agents.filter(a => a.state !== 'done'); return showDone || !open.length ? topo.agents : topo.agents.filter(a => a.state !== 'done' || a.id === picked); };

    function button(cls, text, click, pressed) {
      const b = el('button', cls, text);
      b.type = 'button';
      if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
      b.addEventListener('click', click);
      return b;
    }
    function drawHead() {
      const icon = face({ kind: 'lead' }, nameOf), title = el('div', 'wp-title');
      title.append(el('b', '', snap.project?.name || '这个项目'), el('small', '', topo.agents.length + ' 个执行员 · ' + topo.tools.length + ' 个工具'));
      const right = el('div', 'wp-right');
      const rate = el('span', 'wp-rate', topo.active + ' 个在跑 · 近 1 小时 ' + topo.perHour + ' 次调用');
      right.append(rate);
      if (topo.evidence.length) {
        const seg = el('div', 'wp-switch');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '看拓扑还是证据链');
        seg.append(button('', '拓扑', () => showEvidence(false), mode === 'map'), button('', '证据链', () => showEvidence(true), mode === 'evidence'));
        right.append(seg);
      }
      const at = head.contains(document.activeElement);
      head.replaceChildren(icon, title, right);
      if (at) right.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    function card(n, i, count, rows) {
      const model = window.StepFlow?.shortModel(n.model), effort = window.StepFlow?.effortWord(n.effort);
      const b = button('wp-node is-' + n.role + ' s-' + n.state + (model ? ' has-model' : '') + (n.id === picked ? ' is-on' : ''), null, () => select(n.id), n.id === picked);
      b.dataset.id = n.id;
      b.style.translate = '0 ' + topOf(i, count, rows) + 'px';   // a node that moves up the list glides there, and its lines with it
      const text = el('span', 'wp-node-text'), meta = el('span', 'wp-node-meta');
      meta.append(el('small', 'wp-node-model', n.role === 'tool' ? n.sub : model || providerOf(n) || fallbackOf(n)));
      if (effort) meta.append(el('small', 'wp-node-effort', '· 强度' + effort));
      text.append(el('b', '', n.name), meta);
      b.append(face(n, nameOf), text);
      if (n.state !== 'idle') { const dot = el('i', 'wp-dot'); dot.title = WORD[n.state]; b.append(dot); }
      const label = [n.name, subOf(n), effort && '思考强度 ' + effort].filter(Boolean).join(' · ');
      b.setAttribute('aria-label', [label, WORD[n.state]].filter(Boolean).join('，'));
      b.title = label;
      return b;
    }
    function drawMap() {
      const agents = shownAgents(), rows = Math.max(1, agents.length, topo.tools.length), h = rows * ROW;
      const left = el('div', 'wp-map'), names = el('div', 'wp-names'), field = el('div', 'wp-field');
      for (const [word, n] of [['Lead', 1], ['Agents', topo.agents.length], ['Tools', topo.tools.length]]) { const t = el('span', '', word); t.append(el('i', '', String(n))); names.append(t); }
      field.style.height = h + 'px';
      const wires = svg('svg', { class: 'wp-wires', viewBox: '0 0 100 ' + h, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
      const mid = new Map([['lead', topOf(0, 1, rowsOf(1, rows)) + ROW / 2 - 4], ...agents.map((a, i) => [a.id, topOf(i, agents.length, rows) + ROW / 2 - 4]), ...topo.tools.map((t, i) => [t.id, topOf(i, topo.tools.length, rowsOf(topo.tools.length, rows)) + ROW / 2 - 4])]);
      for (const e of [...topo.edges].sort((a, b) => (a.from === picked || a.to === picked) - (b.from === picked || b.to === picked))) {
        if (!mid.has(e.from) || !mid.has(e.to)) continue;
        const x1 = e.from === 'lead' ? 26 : 63, x2 = e.from === 'lead' ? 37 : 74, m = (x1 + x2) / 2, y1 = mid.get(e.from), y2 = mid.get(e.to);
        const p = svg('path', { d: 'M' + x1 + ' ' + y1 + ' C' + m + ' ' + y1 + ' ' + m + ' ' + y2 + ' ' + x2 + ' ' + y2, class: 'wp-wire' + (e.from === picked || e.to === picked ? ' is-on' : ''), 'vector-effect': 'non-scaling-stroke' });
        p.dataset.id = e.from + ' ' + e.to;   // the same line in the next drawing, not the next one in the list
        wires.append(p);
      }
      const cols = [[topo.lead], agents, topo.tools].map(list => { const c = el('div', 'wp-col'); c.append(...list.map((n, i) => card(n, i, list.length, list === agents ? rows : rowsOf(list.length, rows)))); return c; });
      field.append(wires, ...cols);
      left.append(names, field);
      if (!topo.agents.length) left.append(el('p', 'wp-empty', '还没有派出去的活。给某一层分配任务后，这里会显示谁在做、用了什么。'));
      const done = topo.agents.length - agents.length;
      if (done || showDone) left.append(button('wp-more', showDone ? '收起已完成的' : '已完成 ' + done + ' 个', () => { showDone = !showDone; draw(); }));
      return left;
    }
    function drawInspector() {
      const n = nodeOf(picked) || topo.lead, box = el('aside', 'wp-side');
      box.setAttribute('aria-label', '节点详情');
      const top = el('div', 'wp-side-top'), text = el('div', 'wp-title');
      text.append(el('b', '', n.name), el('small', '', [{ lead: '总管', agent: 'Agent', tool: '工具' }[n.role], subOf(n)].filter(Boolean).join(' · ')));
      const level = window.StepFlow?.effortLevel(n.effort);
      if (level) {
        const effort = el('small', 'wp-side-effort'), bars = el('span', 'wp-effort-bars');
        bars.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 4; i++) bars.append(el('i', i < level ? 'is-on' : ''));
        effort.append(bars, '思考强度 ' + window.StepFlow.effortWord(n.effort));
        text.append(effort);
      }
      const pill = el('span', 'wp-pill s-' + n.state);
      pill.append(el('i', 'wp-dot'), WORD[n.state] || '空闲');
      top.append(face(n, nameOf), text, pill);
      box.append(top);
      if (n.task && n.task !== n.name) box.append(el('p', 'wp-task', n.floorName + ' · ' + n.task));
      const say = n.summary || (n.role === 'tool' ? (n.experts ? n.experts.join('、') : n.state === 'working' ? '正在被使用。' : '已接入，眼下没人在用。') : '');
      if (say) box.append(el('p', 'wp-say', say));
      if (n.request && onOpen) box.append(button('wp-open', n.state === 'wait' || n.state === 'stuck' ? '去处理' : '打开任务', () => onOpen(targetOf(n))));
      const extra = controls?.(n);
      if (extra) box.append(...[].concat(extra).filter(Boolean));
      const lines = connections(topo, n.id);
      box.append(el('h4', '', 'Connections'));
      if (!lines.length) box.append(el('p', 'wp-say', '还没有调用记录。'));
      for (const c of lines.slice(0, 14)) {
        const row = c.id ? button('wp-link', null, () => select(c.id)) : el('div', 'wp-link');
        row.append(el('span', 'wp-way', { by: '被调用', to: '调用', ask: '请', asked: '受' }[c.way]), el('b', '', c.name + (c.way === 'asked' ? ' 委托' : c.way === 'ask' ? ' 办' : '')), el('span', 'wp-num', c.words));
        if (c.text) row.title = c.text;
        box.append(row);
      }
      if (lines.length > 14) box.append(el('p', 'wp-say', '另有 ' + (lines.length - 14) + ' 条'));
      return box;
    }
    function drawEvidence() {
      const list = topo.evidence, item = list.find(i => i.room.id === evidenceRequest) || list[0];
      if (!item) { mode = 'map'; drawHead(); drawBody(); return; }
      let box = body.querySelector('.wp-claims');
      if (!box) {
        figures?.stop?.();
        figures = window.SwarmFigures.create({ who: a => [a.provider && (nameOf(a.provider) || a.provider), a.model].filter(Boolean).join(' · '), open: id => (onOpenEvidence || onOpen)?.({ request: id }), tabs: ['claims'] });
        box = el('div', 'wp-claims');
        const pickBar = el('div', 'wp-claims-pick'), slot = el('div', 'co-record sw-ground');
        box.append(pickBar, slot);
        body.replaceChildren(box);
      }
      const [bar, slot] = box.children;
      bar.hidden = list.length < 2;
      bar.replaceChildren(...(list.length < 2 ? [] : list.map(i => button('', i.title, () => { evidenceRequest = i.room.id; drawEvidence(); }, i === item))));
      figures.show(slot, item, topo.floors);
    }
    function drawBody() {
      if (mode === 'evidence') return drawEvidence();
      figures?.stop?.(); figures = null;
      const field = body.querySelector('.wp-map'), y = field?.scrollTop || 0, side = body.querySelector('.wp-side')?.scrollTop || 0;
      const at = body.contains(document.activeElement) ? document.activeElement?.dataset?.id : null;
      body.replaceChildren(drawMap(), drawInspector());
      if (y) body.querySelector('.wp-map').scrollTop = y;
      if (side) body.querySelector('.wp-side').scrollTop = side;
      if (at) [...body.querySelectorAll('.wp-node')].find(b => b.dataset.id === at)?.focus({ preventScroll: true });
    }
    function draw() {
      if (!topo) return;
      if (root.dataset.mode && root.dataset.mode !== mode) {   // 拓扑 ↔ 证据链: the old one fades over the new one, laid out as it was
        const old = window.Motion?.leave(body);
        if (old) old.style.display = root.dataset.mode === 'map' ? 'grid' : 'block';
      }
      root.dataset.mode = mode; drawHead(); drawBody();
    }
    // id: a node's own, or { floor, request, lane } for the first agent that fits (what another pane knows)
    function select(id, { silent = false } = {}) {
      if (id && typeof id === 'object') id = topo?.agents.find(a => ['floor', 'request', 'lane'].every(k => id[k] == null || a[k] === id[k]))?.id;
      if (!topo || !nodeOf(id)) return false;
      picked = id;
      if (mode === 'evidence') mode = 'map';
      draw();
      if (!silent) onSelectNode?.(targetOf(nodeOf(id)));
      return true;
    }
    function showEvidence(on = true, { request = null } = {}) {
      if (!topo || (on && !topo.evidence.length)) return false;
      if (request) evidenceRequest = request; else if (on && !evidenceRequest) evidenceRequest = nodeOf(picked)?.request || null;
      mode = on ? 'evidence' : 'map';
      draw();
      return true;
    }
    return {
      update(next) {
        snap = next || {};
        topo = topology(snap);
        // nobody picked yet, or the one picked is gone: the one that waits for you, else the one at work
        if (!nodeOf(picked)) picked = (topo.agents[0] || topo.lead).id;
        if (mode === 'evidence' && !topo.evidence.length) mode = 'map';
        const sign = JSON.stringify([snap.project?.name, topo.lead, topo.agents, topo.tools, topo.edges, topo.handoffs, topo.perHour, mode === 'evidence' && topo.evidence.map(i => [i.data.claims, i.data.evidence])]);
        if (sign !== seen) { seen = sign; draw(); }
      },
      selectNode: select, showEvidence,
      get selected() { return topo ? targetOf(nodeOf(picked)) : null; },
      get mode() { return mode; },
      focus() { [...body.querySelectorAll('.wp-node')].find(b => b.dataset.id === picked)?.focus({ preventScroll: true }); },
      destroy() { figures?.stop?.(); figures = null; root.remove(); topo = null; seen = ''; },
    };
  }
})();
