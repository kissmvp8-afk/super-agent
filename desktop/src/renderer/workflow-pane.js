'use strict';
// 工作流面板（UI-3，2026-12-30；2026-12-31 起是横向分层分叉流程图）：左边流程图，右边检查器；「证据链」在同一个容器里复用 swarm-figures.js 的
// 论断反查。从左往右：项目总管 → 一件任务一组 → 用到的工具。
//   几路同时做的（/swarm 的几个方向、几个模块、几章、几位审稿人、几路检索、几个种子）：任务头分叉成一路一张卡，再汇拢到一个节点；
//   一件一件做的：一张宽卡，步骤是卡上的一排小圆点加眼下这一步，完整步骤在检查器里；还没派人的收成一行小卡；平行世界（parallel-worlds.js）：从项目总管单独分出来的一组。
// 只画真实状态：floors:list(true) 每条任务的 collaboration（lanes、work、history、evidence）、它的步骤、训练机、GitHub 连接、worlds。没有记录就不画，不猜。
//
//   const pane = WorkflowPane.mount(host, { nameOf, onSelectNode, onOpen, onOpenEvidence, onOpenWorld, controls });
//   pane.update({ project, floors, machines, github, prs, worlds, now })   重画，同样的内容不动
//   pane.selectNode(id, { silent })   选中一个节点（也收 { floor, request, lane }）；silent 不回调
//   pane.selected                      当前节点的定位信息 { id, role, kind, floor, template, request, lane, module, chapter, round, seed, stepKey }
//   pane.showEvidence(on, { request })  切「流程 / 证据链」
//   pane.destroy()
// 检查器由顶栏「详情」开关：挂在三框上框（#ws-workflow 里）默认收着，点总管、工具、平行世界（下面没有对应任务的）自动展开，Esc 收起；别处默认开着。
// 画布（2027-01-02）：卡片按真实像素排好，再整张缩放（0.35 到 1.6）。按住空白处拖，滚轮和双指照常滑，Ctrl/Cmd + 滚轮或双指捏合围着光标缩放。
// 顶栏「适配」让整张图落进眼前，「全览」把面板铺满所在的主区，Esc 收起。没手动缩放过时自己缩到左右不被切掉（人多时再小一点，最多到 0.7），先看等你的、在跑的那一张。
// 执行员多于 8 个时，等你的、卡住的、在跑的那几路排在本组最前，几路全部交回的分叉默认收成一行，点一下展开或收起，这次打开期间一直记得。
// 不碰 localStorage，不找页面上的固定元素，挂在哪都行（悬浮窗和三框的上框都挂它）。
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
  const targetOf = n => (n ? { id: n.id, role: n.role, kind: n.kind, floor: n.floor || null, template: n.template || null, request: n.request || null, lane: n.lane || null, ...placeOf(n.lane), ...(n.stepKey ? { stepKey: n.stepKey } : {}) } : null);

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
          state: call ? 'working' : stateOf(l.status), summary: call?.liveAction || call?.task || last?.title || item.summary,
          steps: l.steps, metric: l.metric, action: call?.liveAction || l.action, change: l.summary, chosen: l.chosen, best: l.best, factor: l.factor, checker: l.checker, past: l.past };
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

  // ---- a task as a group of the flow ------------------------------------------------------------------------------------------------
  // How each kind of side-by-side work is headed and where it comes together again (the same words as swarm-team.js GATHER)
  const FANS = {
    fork: { word: n => (n ? '第 ' + n + ' 轮' : '基线'), gather: '按门槛择优', says: '各方案做完，按门槛挑最好的一个，接回主线。', loses: true },
    module: { word: () => '分模块', gather: '联调验收', says: '模块按依赖一个接一个派，全部写完交回本层验收。' },
    chapter: { word: () => '分章', gather: '合成全文', says: '各章定稿后合成全文，交回本层。' },
    review: { word: () => '审稿席位', gather: '责编汇总', says: '审稿人的意见由责任编辑汇总。', loses: true },
    search: { word: () => '多路检索', gather: '汇总核验', says: '几路交回以后核验去重，再读原文、下判断。', loses: true },
    seed: { word: () => '多种子', gather: '合并分析', says: '各种子跑完，合并成一次分析。', loses: true },
  };
  const STAGE = { find: '核验去重', read: '读原文', judge: '下判断', collision: '查有没有人做过' };
  const familyOf = a => {
    const fork = /^fork:r(\d+)c/.exec(a.lane || '');
    if (fork) return 'fork:' + fork[1];
    const kind = /^(?:seat:|editor$)/.test(a.lane || '') ? 'review' : /^(module|chapter|search|seed):/.exec(a.lane || '')?.[1];
    return kind || null;
  };
  const worst = list => [...list].sort((a, b) => ORDER[a.state] - ORDER[b.state])[0]?.state || 'todo';
  // the steps of a survey or a paper are named otherwise than the runs written down for them
  const SAME = { 起草: /起草|比较方案|重写/, 复核: /复核|核稿/ };
  function stepsOf(item) {
    const { room, data, steps } = item, work = data.work || [], call = item.calls[0], base = { role: 'step', kind: 'step', floor: item.f.id, floorName: item.f.name, template: item.f.template || 'build', request: room.id, task: item.title };
    const runOf = name => work.find(w => w.label === name) || work.find(w => SAME[w.label]?.test(name));
    // the roadmap was drawn before the first round: it is on record, but no longer among the steps of this round
    const first = !steps.some(s => s.name === '定路线图') && work.find(w => w.label === '定路线图');
    const all = [...(first ? [{ name: first.label, state: 'done', output: first }] : []), ...steps], seen = new Map();
    return all.map(s => {
      const key = s.part || s.name, n = seen.get(key) || 0, state = stateOf(s.state);
      seen.set(key, n + 1);
      const who = s.run?.provider ? s.run : s.output?.provider ? s.output : state === 'working' && call?.provider ? call : state !== 'todo' && runOf(s.name) || {};
      return { ...base, id: room.id + '|step:' + key + (n ? '#' + n : ''), name: s.name, lane: /^(?:module|chapter|seed|fork):/.test(s.part || '') ? s.part : 'main', stepKey: s.part || null, state,
        provider: who.provider || null, model: who.model || null, effort: who.effort, summary: s.progressLabel && s.progressLabel !== s.name ? s.progressLabel : s.output?.detail || '',
        facts: (s.facts || []).slice(0, 4).map(f => ({ k: f.k, v: f.v })), checker: s.check };
    });
  }
  // One task → its groups: { id, kind, state, head, members, gather } for what goes side by side, { id, kind: 'line', state, main, steps }
  // for what goes one after another. `home`: an agent with no card of its own (an earlier round's lane, one of several hands on one
  // line) → the card that stands for it.
  function groupsOf(item, mine, home) {
    const { f, room, data } = item, base = { floor: f.id, floorName: f.name, template: f.template || 'build', request: room.id, task: item.title, lane: 'main' };
    const families = new Map();
    for (const a of mine) { const k = !a.past && familyOf(a); if (k) families.set(k, [...(families.get(k) || []), a]); }
    const fans = [...families].map(([key, all]) => ({ key, kind: key.split(':')[0], members: all.filter(a => a.lane !== 'editor').sort((a, b) => (a.lane < b.lane ? -1 : 1)), editor: all.find(a => a.lane === 'editor') }));
    let loose = mine.find(a => a.id === room.id + '|main'), groups;
    if (fans.some(g => g.members.length > 1)) {
      groups = fans.filter(g => g.members.length).map(({ key, kind, members, editor }) => {
        const words = FANS[kind], over = members.every(m => m.state === 'done' || (words.loses && m.state === 'stuck')), taken = members.find(m => m.chosen);
        const back = members.filter(m => m.state === 'done').length, going = data.gather && kind === 'search' ? data.gather : null;
        const state = going ? ({ waiting: 'todo', working: 'working', wait: 'wait', done: 'done', failed: 'stuck', cancelled: 'paused' })[going.status] || 'todo'
          : !over ? 'todo' : taken || room.done ? 'done' : item.state === 'done' ? 'todo' : stateOf(item.state);
        const gather = editor ? Object.assign(editor, { title: words.gather, joins: true })
          : { ...base, id: room.id + '|gather:' + key, role: 'gather', kind: 'gather', name: words.gather, state,
            sub: taken ? '采用「' + taken.name + '」' : going?.status === 'working' && STAGE[going.stage] || back + ' / ' + members.length + ' 路交回', summary: words.says };
        return { id: room.id + '|' + key, kind, members, gather, title: f.name + ' · ' + words.word(Number(key.split(':')[1])), state: over && gather.state === 'done' ? 'done' : worst([...members, gather]) };
      });
      // somebody at work on the task itself stands at its head
      const at = groups.find(g => g.state !== 'done') || groups[0];
      for (const g of groups) {
        const { title, ...rest } = g;
        g.head = loose && g === at ? Object.assign(loose, { title, heads: true })
          : { ...base, id: g.id + '|head', role: 'head', kind: 'head', name: title, state: rest.state, sub: item.title, summary: item.summary };
      }
      loose = at.head;
      if (loose.state !== 'done') at.state = worst([at, loose]);
    } else {
      const one = mine.filter(a => !a.past && a.lane !== 'main' && !/^ticket:/.test(a.lane));
      let main = one.find(a => a.state === 'working') || loose || one[0];
      if (!main) {
        const hand = mine.find(a => a.state === 'working') || mine.findLast(a => a.provider && !a.past) || {};
        main = { ...base, id: room.id + '|main', role: 'agent', kind: 'floor', name: f.name, provider: hand.provider || null, model: hand.model || null, effort: hand.effort,
          state: mine.some(a => a.state === 'wait') ? 'wait' : stateOf(item.state), summary: item.summary };
      }
      const steps = stepsOf(item);
      main.steps = steps.map(s => ({ name: s.name, state: { working: 'doing', stuck: 'failed', wait: 'wait', done: 'done' }[s.state] || 'todo' }));
      groups = [{ id: room.id, kind: 'line', state: main.state, main, steps }];
      loose = main;
    }
    const drawn = new Set(groups.flatMap(nodesIn).map(n => n.id));
    for (const a of mine) if (!drawn.has(a.id)) home[a.id] = loose.id;
    return groups;
  }
  const nodesIn = g => [g.head, g.main, ...(g.members || []), ...(g.steps || []), g.gather].filter(Boolean);

  // Who is there, who calls whom, and the groups the flow is drawn from. Counts are calls and tool uses the app itself logged (board-history.js, 60 days).
  function topology(snap = {}) {
    const floors = (snap.floors || []).filter(f => f && (!f.virtual || f.rooms?.length)), now = snap.now || Date.now();
    const items = floors.flatMap(f => (f.rooms || []).map(r => taskOf()(f, r)));
    const agents = [], edges = [], tools = new Map();
    const tool = (id, kind, name, sub, extra = {}) => { if (!tools.has(id)) tools.set(id, { id: 'tool:' + id, role: 'tool', kind, name, sub, state: 'idle', ...extra }); return tools.get(id); };
    const link = (from, to, count = null, note = '') => {
      const e = edges.find(x => x.from === from && x.to === to);
      if (e) { if (count != null) e.count = (e.count || 0) + count; } else edges.push({ from, to, count, ...(note ? { note } : {}) });
    };
    const rows = [], calls = [], groups = [], home = {};
    const wordOf = words();
    for (const item of items) {
      const mine = agentsOf(item), history = item.data.history || [];
      agents.push(...mine);
      const taskGroups = groupsOf(item, mine, home);
      groups.push(...taskGroups);
      rows.push(...history);
      calls.push(...item.calls);
      const byLane = h => (mine.length === 1 ? mine[0] : mine.find(a => a.lane === h.lane && a.lane !== 'main') || mine.find(a => a.lane === 'main' && a.provider === h.provider));
      for (const a of mine) link('lead', a.id, history.filter(h => byLane(h) === a).length);
      for (const h of history) {
        const a = byLane(h);
        for (const act of h.actions || []) {
          const n = act.count || 1;
          if (/^mcp:[a-z0-9_-]{1,32}$/.test(act.name)) {
            const t = tool(act.name, 'mcp', 'MCP · ' + act.name.slice(4), '', { count: 0, summary: '本项目的外部工具调用记录，含未成功的调用。' });
            t.count += n;
            t.sub = '调用 ' + t.count + ' 次';
            // A historical lane may have folded back into the task by now.
            link((a || taskGroups[0].main || taskGroups[0].head).id, t.id, n);
            continue;
          }
          if (!a) continue;
          const w = wordOf(act.name);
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
    groups.sort((a, b) => ORDER[a.state] - ORDER[b.state] || back(a) - back(b));   // of two that go on, the one with somebody still out comes first
    const worlds = (snap.worlds || []).map(w => ({ id: 'world:' + w.id, role: 'world', kind: 'world', name: w.title, state: 'idle', sub: w.decision?.q ? '来自「' + w.decision.q + '」' : '', detail: w.detail || '',
      decision: w.decision, updatedAt: w.updatedAt, world: w.id, summary: '从一次旧决定分出来的私有副本，不影响主线。' }));
    if (worlds.length) groups.push({ id: 'worlds', kind: 'worlds', state: 'idle', members: worlds,
      head: { id: 'worlds', role: 'head', kind: 'head', name: '平行世界', state: 'idle', sub: worlds.length + ' 条分支', summary: '从旧决定分叉出来另试的几份副本，在 Memory 里编辑、比较、挑着合回。' } });
    const recordedPlan = rows.findLast(h => /规划|大纲|拆分/.test(h.name || '') && h.provider);
    const planned = recordedPlan || items.flatMap(i => i.room.team || []).find(t => t.job === '规划' && t.provider) || {};
    const active = agents.filter(a => a.state === 'working').length;
    const lead = { id: 'lead', role: 'lead', kind: 'lead', name: '项目总管', provider: planned.provider || null, model: planned.model || null, effort: recordedPlan?.effort,
      state: agents.some(a => a.state === 'wait') ? 'wait' : active ? 'working' : agents.length && agents.every(a => a.state === 'done') ? 'done' : 'idle',
      summary: '把需求拆开，派给各层，并把结果收回来。' };
    const handoffs = floors.flatMap(f => (f.tickets || []).filter(t => TICKET[t.status] || t.needsUser)).filter((t, i, all) => all.findIndex(x => x.id === t.id) === i)
      .map(t => ({ from: t.from, to: t.to, text: t.text || '', state: t.needsUser ? '等你点头' : TICKET[t.status] }));
    return { lead, agents, tools: [...tools.values()], edges, handoffs, active, floors, items, groups, worlds, home,
      perHour: rows.filter(h => (h.start || h.queued) >= now - HOUR).length,
      waiting: agents.filter(a => a.state === 'wait' || a.state === 'stuck').length,
      evidence: items.filter(i => i.data.claims?.length || i.data.evidence?.entries?.length) };
  }
  const nodesOf = t => [...new Map([t.lead, ...t.agents, ...t.groups.flatMap(nodesIn), ...t.tools].map(n => [n.id, n])).values()];
  // One node's lines in the inspector: who calls it, what it calls, where its way goes on, and the slips between floors
  function connections(t, id) {
    const by = new Map(nodesOf(t).map(n => [n.id, n])), at = x => t.home[x] || x, node = by.get(id), out = [];
    const add = (way, other, e = {}) => {
      if (!by.has(other)) return;
      let line = out.find(l => l.way === way && l.id === other);
      if (!line) out.push(line = { way, id: other, name: by.get(other).title || by.get(other).name, count: 0, note: '' });
      line.count += e.count || 0; line.note ||= e.note || '';
    };
    const g = t.groups.find(x => nodesIn(x).some(n => n.id === id));
    const mine = new Set(g && (id === g.gather?.id || id === g.head?.id) ? g.members.map(m => m.id) : []);
    if (g && id === g.head?.id) { add('by', 'lead'); for (const m of g.members) add('split', m.id); }
    for (const e of t.edges) {
      if (at(e.to) === id) add('by', at(e.from), e);
      if (at(e.from) === id || (id === g?.gather?.id && mine.has(at(e.from)))) add('to', at(e.to), e);
    }
    if (g?.gather) { if (id === g.gather.id) for (const m of g.members) add('from', m.id); else if (g.members.some(m => m.id === id)) add('join', g.gather.id); }
    if (g?.kind === 'line' && g.steps.some(s => s.id === id)) add('by', g.main.id);
    for (const l of out) l.words = l.count ? l.count + ' 次' : l.note;
    const floorName = f => t.floors.find(x => x.id === f)?.name || '其他层';
    if (node?.floor && node.role !== 'step') for (const h of t.handoffs) if (h.from === node.floor || h.to === node.floor)
      out.push({ way: h.from === node.floor ? 'ask' : 'asked', id: null, name: floorName(h.from === node.floor ? h.to : h.from), words: h.state, text: h.text });
    return out;
  }

  // what a direction or a task is on now: 「跑训练 · mAP 0.742」「写结论 · 受阻」
  const nowOf = n => { const step = n.steps?.find(s => s.state === 'doing' || s.state === 'failed' || s.state === 'wait'), halt = { failed: WORD.stuck, wait: WORD.wait }[step?.state];
    return [step?.name, halt, n.metric || (halt ? '' : n.action) || (step ? '' : n.change)].filter(Boolean).join(' · '); };
  // every way of it is back: it can be one line. Told apart by what the person last chose for it, else by how many are on the map
  const back = g => Boolean(g.members?.length > 1 && g.kind !== 'worlds' && g.members.every(m => m.state === 'done'));
  const CROWD = 8, FOLDS = new Map();   // group id → folded, as chosen; kept while the page is open, whichever project is looked at in between
  function folding(t, groups) {
    const many = t.agents.length > CROWD, rest = m => !['wait', 'stuck', 'working'].includes(m.state);
    return groups.map(g => {
      // in a crowd, the ways that wait for you, are stuck or still run stand before the others of their group
      if (many && g.members && g.kind !== 'worlds') g = { ...g, members: [...g.members].sort((a, b) => rest(a) - rest(b) || (rest(a) ? 0 : ORDER[a.state] - ORDER[b.state])) };
      if (!back(g) || !(many || FOLDS.has(g.id))) return g;
      const folded = FOLDS.get(g.id) ?? many;
      return { ...g, folded, fold: { id: g.id + '|fold', role: 'fold', kind: 'fold', group: g.id, name: g.members.length + ' 路已交回', sub: '· 点击' + (folded ? '展开' : '收起'), state: 'done' } };
    });
  }
  // nobody has been given it yet: one short line is enough
  const idle = g => g.kind === 'line' && g.main.state === 'todo' && !g.main.provider && g.steps.every(s => s.state === 'todo');

  // ---- where each card stands, in real px. The columns: lead, then head → directions → gather or one wide card a task, then tools ----------
  const WIDE = { lead: [148, 200], head: [148, 200], way: [280, 310], fold: [176, 264], main: [264, 340], idle: [176, 264], gather: [132, 200], tool: [148, 200] };
  const WAY = 64, CARD = 54, IDLE = 44, TOOL = 46, GAP = 8, BETWEEN = 14, VIEW = 236, WIRE = [44, 56];
  // `need(node)`: the px its words take, `room`: the px there is. A column is as wide as its words ask, within its bounds; what is left over goes to
  // the directions and the gaps first, and where there is too little the cards keep their width: the map is zoomed or panned instead.
  // `sight`: the height the lead, the tools and the two ends of a tall group are centred in, so that its top can be read by itself.
  // → { width, height, at: Map(id → { x, y, w, h }), wires: [{ from, to, of }], gap }. `of`: the nodes a wire belongs to
  function layout(t, groups, { room = 0, need = () => 0, sight = VIEW } = {}) {
    const at = new Map(), wires = [], put = (id, x, y, w, h) => at.set(id, { x, y, w, h });
    const size = (kind, nodes) => (nodes.length ? Math.round(Math.min(WIDE[kind][1], Math.max(WIDE[kind][0], ...nodes.map(need)))) : 0);
    const uses = new Map();   // drawn node → the tools it uses
    for (const e of t.edges) if (e.to.startsWith('tool:')) { const from = t.home[e.from] || e.from; uses.set(from, (uses.get(from) || new Set()).add(e.to)); }
    const wire = (from, to, ...of) => wires.push({ from, to, of: new Set([from, to, ...of]) });
    const fans = groups.filter(g => g.members), lines = groups.filter(g => !g.members), joins = fans.map(g => g.gather).filter(Boolean);
    const w = { lead: size('lead', [t.lead]), head: size('head', fans.map(g => g.head)), way: size('way', fans.flatMap(g => (g.folded ? [] : g.members))), gather: size('gather', joins),
      main: size('main', lines.filter(g => !idle(g)).map(g => g.main)), idle: size('idle', lines.filter(idle).map(g => g.main)), tool: size('tool', t.tools) };
    const open = w.way > 0;
    w.way = Math.max(w.way, size('fold', fans.map(g => g.fold).filter(Boolean)));   // all of them folded: the column is only as wide as that line
    const fanGaps = joins.length ? 2 : 1, spans = gap => Math.max(w.main, w.idle, fans.length && w.head + w.way + w.gather + fanGaps * gap);
    const total = gap => w.lead + (groups.length ? gap + spans(gap) : 0) + (w.tool && gap + w.tool);
    const spare = Math.max(0, Math.floor(room - total(WIRE[0])));
    if (open) w.way = Math.min(WIDE.way[1], w.way + spare); else if (w.main) w.main = Math.min(WIDE.main[1], w.main + spare);
    let gap = WIRE[1];
    while (gap > WIRE[0] && total(gap) > room) gap--;
    const x1 = w.lead + gap, x2 = x1 + w.head + gap, x3 = x2 + w.way + gap, x4 = x1 + spans(gap) + gap;
    let y = 0;
    for (const g of groups) {
      let out, tall;
      if (g.members) {
        const one = g.members.some(m => (m.role === 'world' ? m.detail : m.steps?.length || nowOf(m))) ? WAY : CARD;
        const top = g.fold ? IDLE + GAP : 0, ids = g.members.map(m => m.id);
        tall = g.folded ? CARD : top + g.members.length * (one + GAP) - GAP;
        const mid = y + (Math.min(tall, sight) - CARD) / 2;
        wire('lead', g.head.id);
        put(g.head.id, x1, mid, w.head, CARD);
        if (g.fold) put(g.fold.id, x2, g.folded ? mid + (CARD - IDLE) / 2 : y, w.way, IDLE);
        if (g.folded) { wire(g.head.id, g.fold.id, ...ids); if (g.gather) wire(g.fold.id, g.gather.id, ...ids, ...ids.flatMap(id => [...(uses.get(id) || [])])); }
        else g.members.forEach((m, i) => { put(m.id, x2, y + top + i * (one + GAP), w.way, one); wire(g.head.id, m.id); if (g.gather) wire(m.id, g.gather.id, ...(uses.get(m.id) || [])); });
        if (g.gather) { put(g.gather.id, x3, mid, w.gather, CARD); out = g.gather.id; }
      } else {
        const small = idle(g);
        tall = small ? IDLE : g.steps.length ? WAY : CARD;
        wire('lead', g.main.id);
        put(out = g.main.id, x1, y, small ? w.idle : w.main, tall);
      }
      const users = nodesIn(g).filter(n => uses.has(n.id));
      for (const tool of new Set(users.flatMap(n => [...uses.get(n.id)]))) if (out) {
        const by = users.filter(n => uses.get(n.id).has(tool));
        wire(out, tool, ...by.map(n => n.id), ...(g.folded && by.some(n => g.members.includes(n)) ? [g.fold.id] : []));
      }
      y += tall + BETWEEN;
    }
    // the lead and the tools stay beside what is seen without scrolling; in a whole view, in the middle of it all
    const flow = Math.max(0, y - BETWEEN), many = t.tools.length * (TOOL + GAP) - GAP, height = Math.max(flow, many, CARD), mid = Math.min(height, sight);
    put('lead', 0, (mid - CARD) / 2, w.lead, CARD);
    t.tools.forEach((n, i) => put(n.id, x4, Math.max(0, (mid - many) / 2) + i * (TOOL + GAP), w.tool, TOOL));
    return { width: Math.max(...[...at.values()].map(p => p.x + p.w)), height, at, gap, wires: wires.filter(e => at.has(e.from) && at.has(e.to)) };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { topology, connections, placeOf, targetOf, layout, folding, WORD, mount: (...a) => mount(...a) };
  if (typeof window !== 'undefined') window.WorkflowPane = { mount, topology, connections, targetOf };

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function svg(tag, attrs) { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }
  const GLYPH = {
    lead: 'M12 4v5M5 20v-4a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v4M12 9v11', web: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    files: 'M4 6h16v12H4zM8 10l2.5 2L8 14M12.5 14H16', papers: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h6M9 16h6', machine: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
    github: 'M7 5a2 2 0 1 0 0 .01M7 7v10M7 19a2 2 0 1 0 0 .01M17 7a2 2 0 1 0 0 .01M17 9c0 4-10 2-10 6', experts: 'M12 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM5 20c.6-4 3.4-6 7-6s6.4 2 7 6',
    mcp: 'M9 3v5m6-5v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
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

  const MIN = .35, MAX = 1.6, READ = .7, SIDE = 16, TOP = 4, KEEP = 60, STACK = 620;   // READ: a crowd starts this small where it is taller than the map, still to be read. KEEP: px of the flow that stay in sight however far it is pushed. STACK: as in the stylesheet
  function mount(host, { nameOf = p => p, onSelectNode, onOpen, onOpenEvidence, onOpenWorld, controls } = {}) {
    let snap = null, topo = null, picked = null, mode = 'map', seen = '', evidenceRequest = null, showDone = false, figures = null, side = null, framed = null, plan = null;
    // The view of the map. zoom: 'auto' = no wider than the map, 'all' = the whole flow in it, 'own' = as the person set it. loose: pushed or zoomed
    // by hand, so there is room to push it past its edges. was: where to stand in the next drawing when the map itself can not tell.
    let zoom = 'auto', loose = false, scale = 1, sight = VIEW, at = { ox: SIDE, oy: TOP }, fresh = true, was = null, over = false, kept = null;
    const map = el('div', 'wp-map'), stage = el('div', 'wp-stage'), field = el('div', 'wp-field');
    stage.append(field);
    map.append(stage);
    const root = el('section', 'wp-pane');
    root.setAttribute('aria-label', '工作流');
    const head = el('header', 'wp-head'), body = el('div', 'wp-body');
    root.append(head, body);
    host.replaceChildren(root);
    const providerOf = n => n.provider && (nameOf(n.provider) || n.provider);
    const fallbackOf = n => n.role === 'lead' ? '规划与分派' : n.role === 'step' ? '' : '还没派人';
    const subOf = n => ['tool', 'head', 'gather', 'world'].includes(n.role) ? n.sub : [providerOf(n), n.model].filter(Boolean).join(' · ') || fallbackOf(n);
    const nodeOf = id => nodesOf(topo).find(n => n.id === id) || null;
    const cardOf = id => topo.home[id] || id;
    // the card a pick lights: a step has none of its own, its task's card stands for it
    const standOf = id => topo.groups.find(g => g.main && g.steps.some(s => s.id === id))?.main.id || folding(topo, topo.groups).find(g => g.folded && g.members.some(m => m.id === id))?.fold.id || id;
    // the inspector: null follows the place (put away in the 三框's upper frame, where the pane below already says it), else what you chose
    const sideOn = () => side ?? !framed;
    const place = () => { const now = Boolean(root.closest?.('#ws-workflow')); if (now === framed) return false; framed = now; side = null; zoom = 'auto'; loose = false; sight = VIEW; fresh = true; was = kept = null; over = false; root.classList.remove('is-over'); return true; };
    const shownGroups = () => { const going = topo.groups.filter(g => g.kind !== 'worlds' && g.state !== 'done');
      return folding(topo, showDone || !going.length ? topo.groups : topo.groups.filter(g => g.state !== 'done' || nodesIn(g).some(n => n.id === picked))); };
    function turnSide(on) { side = on; draw(); reveal(); }

    function button(cls, text, click, pressed) {
      const b = el('button', cls, text);
      b.type = 'button';
      if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
      b.addEventListener('click', click);
      return b;
    }
    // ---- the view of the map ----
    const stacked = () => root.clientWidth > 0 && root.clientWidth <= STACK;
    const clamp = (n, least, most) => Math.min(most, Math.max(least, n));
    // the point of the flow under (px, py) of the map, and where the flow's own corner is seen
    const pointAt = (px = 0, py = 0) => ({ x: ((map.scrollLeft || 0) + px - at.ox) / scale, y: ((map.scrollTop || 0) + py - at.oy) / scale, px, py });
    const corner = () => ({ x: at.ox - (map.scrollLeft || 0), y: at.oy - (map.scrollTop || 0), s: scale });
    const footRoom = () => (body.querySelector('.wp-foot') ? 36 : 12);
    // Zoom and room to push as the view asks, then that point of the flow back where it was seen
    function pose(point) {
      const vw = map.clientWidth || 0, vh = map.clientHeight || 0, { width, height } = plan, foot = footRoom();
      if (vw && zoom !== 'own') {
        const wide = (vw - 2 * SIDE) / width, tall = (vh - TOP - foot) / height;
        // the whole flow is the whole flow: with very many on it that may take less than the hand can zoom to
        scale = zoom === 'all' ? clamp(Math.min(wide, tall), .05, 1) : clamp(Math.min(wide, topo.agents.length > CROWD ? Math.max(READ, tall) : 1), MIN, 1);
      }
      const w = width * scale, h = height * scale;
      const sw = loose ? w + 2 * Math.max(SIDE, vw - KEEP) : Math.max(vw, w + 2 * SIDE), sh = loose ? h + 2 * Math.max(TOP, vh - KEEP) : Math.max(vh, h + TOP + foot);
      at = { ox: (sw - w) / 2, oy: loose ? (sh - h) / 2 : zoom === 'all' ? TOP + (sh - TOP - foot - h) / 2 : TOP };
      for (const [k, v] of [['--sw', sw + 'px'], ['--sh', sh + 'px']]) stage.style.setProperty(k, v);
      for (const [k, v] of [['--ox', at.ox + 'px'], ['--oy', at.oy + 'px'], ['--s', String(scale)]]) field.style.setProperty(k, v);
      if (point) { map.scrollLeft = point.x * scale + at.ox - point.px; map.scrollTop = point.y * scale + at.oy - point.py; }
      const says = head.querySelector('.wp-pct');
      if (says) says.textContent = Math.round(scale * 100) + '%';
    }
    // from how it was seen to how it stands now
    function glide(from) {
      const to = corner();
      window.Motion?.animate(field, [{ transform: 'translate(' + (from.x - to.x) + 'px, ' + (from.y - to.y) + 'px) scale(' + from.s + ')' }, { transform: 'translate(0, 0) scale(' + to.s + ')' }], { duration: 'base', easing: 'out' });
    }
    function zoomTo(next, px = (map.clientWidth || 0) / 2, py = (map.clientHeight || 0) / 2) {
      const point = pointAt(px, py);
      scale = clamp(next, Math.min(MIN, scale), MAX);
      zoom = 'own'; loose = true;
      pose(point);
    }
    const byButton = next => { const from = corner(); zoomTo(next()); glide(from); };
    function fitAll() {
      const from = corner();
      zoom = 'all'; loose = false; sight = Infinity;
      drawBody();
      glide(from);
    }
    // 全览: the pane over the whole main area it stands in, and back to the view there was
    function turnOver(on) {
      if (on === over) return;
      if (on) { kept = { zoom, loose, scale, sight, picked, point: pointAt() }; zoom = 'all'; loose = false; sight = Infinity; }
      else { ({ zoom, loose, scale, sight } = kept); was = kept.point; }
      const moved = !on && kept.picked !== picked;
      over = on;
      if (!on) kept = null;
      root.classList.toggle('is-over', on);
      if (!root.clientWidth) return;   // put away with the page it stood on: drawn when it is back
      draw();
      if (moved) reveal();
      if (on) head.querySelector('.wp-over')?.focus({ preventScroll: true });
    }
    // what is opened from here stands in the main area too
    const leaving = go => (go ? x => { turnOver(false); return go(x); } : go);
    onOpen = leaving(onOpen); onOpenEvidence = leaving(onOpenEvidence); onOpenWorld = leaving(onOpenWorld);
    function turnFold(fold) {
      const y = () => corner().y + (plan.at.get(fold.id)?.y || 0) * scale, before = y();
      FOLDS.set(fold.group, !topo.groups.some(g => g.id === fold.group && folding(topo, [g])[0].folded));
      drawBody();
      if (zoom !== 'all') map.scrollTop = (map.scrollTop || 0) + y() - before;   // the line pressed stays under the pointer
    }
    body.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey) || mode !== 'map' || stacked() || !map.contains(e.target)) return;   // a plain wheel scrolls the map by itself
      e.preventDefault();
      const r = map.getBoundingClientRect();
      zoomTo(scale * Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -25, 25) * .01), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    // Pressed on the ground between the cards, the flow follows the pointer. The map stays the same element over a redraw, so news does not let go of it.
    map.addEventListener('pointerdown', e => {
      if (e.button !== 0 || stacked() || e.target.closest('button')) return;
      const on = ev => { const r = map.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; };
      const point = pointAt(...on(e));
      let moved = false;
      map.setPointerCapture?.(e.pointerId);
      map.classList.add('is-held');
      const drag = ev => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return;
        moved = loose = true;
        const [px, py] = on(ev);
        pose({ ...point, px, py });
      };
      const up = () => {
        map.classList.remove('is-held');
        for (const [t, f] of [['pointermove', drag], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', up]]) map.removeEventListener(t, f);
      };
      for (const [t, f] of [['pointermove', drag], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', up]]) map.addEventListener(t, f);
    });

    function drawHead() {
      const icon = face({ kind: 'lead' }, nameOf), title = el('div', 'wp-title');
      title.append(el('b', '', snap.project?.name || '这个项目'), el('small', '', topo.agents.length + ' 个执行员 · ' + topo.tools.length + ' 个工具' + (topo.worlds.length ? ' · ' + topo.worlds.length + ' 个平行世界' : '')));
      const right = el('div', 'wp-right');
      const rate = el('span', 'wp-rate', topo.active + ' 个在跑 · 近 1 小时 ' + topo.perHour + ' 次调用');
      right.append(rate);
      const tool = (cls, text, says, click) => { const b = button(cls, text, click); b.title = says; b.setAttribute('aria-label', says); return b; };
      if (mode === 'map') {
        const zooms = el('div', 'wp-zoom');
        zooms.setAttribute('role', 'group');
        zooms.setAttribute('aria-label', '画布缩放');
        zooms.append(tool('wp-fit', '适配', '适配，让整张流程图落进眼前', fitAll), tool('wp-out', '−', '缩小', () => byButton(() => scale / 1.25)),
          tool('wp-pct', Math.round(scale * 100) + '%', '回到 100%', () => byButton(() => 1)), tool('wp-in', '+', '放大', () => byButton(() => scale * 1.25)));
        right.append(zooms);
      }
      if (mode === 'map' || over) right.append(tool('wp-over', over ? '收起全览' : '全览', over ? '收起全览，按 Esc 也行' : '全览，铺满主区细看整张流程图', () => turnOver(!over)));
      if (mode === 'map') {
        const more = button('wp-detail', '详情', () => turnSide(!sideOn()), sideOn());
        more.title = sideOn() ? '收起右侧详情' : '展开右侧详情';
        right.append(more);
      }
      if (topo.evidence.length) {
        const seg = el('div', 'wp-switch');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', '看流程还是证据链');
        seg.append(button('', '流程', () => showEvidence(false), mode === 'map'), button('', '证据链', () => showEvidence(true), mode === 'evidence'));
        right.append(seg);
      }
      const held = head.contains(document.activeElement) && (['wp-detail', 'wp-fit', 'wp-out', 'wp-pct', 'wp-in', 'wp-over'].find(c => document.activeElement.classList.contains(c)) || '');
      const at = held ? '.' + held : held === '' && '.wp-switch [aria-pressed="true"]';
      head.replaceChildren(icon, title, right);
      if (at) right.querySelector(at)?.focus({ preventScroll: true });
    }
    const stepWord = { done: '做完了', doing: '在做', failed: '没做成', wait: '等你确认', todo: '还没做' };
    function track(steps) {
      const box = el('span', 'wp-track' + (steps.length > 7 ? ' is-tight' : ''));
      box.setAttribute('aria-hidden', 'true');
      for (const s of steps) { const dot = el('i', 'is-' + s.state); dot.title = s.name + '，' + stepWord[s.state]; box.append(dot); }
      return box;
    }
    // the words on a card, for the card and for how wide its column has to be
    function wordsOf(n) {
      const plain = ['tool', 'head', 'gather', 'world'].includes(n.role), model = plain ? '' : window.StepFlow?.shortModel(n.model), effort = plain ? '' : window.StepFlow?.effortWord(n.effort);
      const way = n.role === 'agent' && !n.heads && !n.joins;
      return { name: n.title || n.name, sub: plain ? n.sub : model || providerOf(n) || fallbackOf(n), effort, now: way ? nowOf(n) : '', steps: way && n.steps?.length ? n.steps : null, faced: ['lead', 'agent', 'tool'].includes(n.role) };
    }
    const long = (text, px) => [...String(text || '')].reduce((sum, c) => sum + (c > '\u2e7f' ? 1 : .62), 0) * px;
    function need(n) {
      const { name, sub, effort, now, steps, faced } = wordsOf(n), dots = steps ? steps.length * (steps.length > 7 ? 9 : 13) + (now ? 5 : 0) : 0;
      const small = n.role === 'agent' && !n.provider && n.state === 'todo';
      const lines = small ? [long(name, 13) + 6 + long(sub, 11)] : [long(name, 13) + (n.chosen || n.best ? 36 : 0), ['head', 'gather'].includes(n.role) ? 0 : long(sub + (effort ? ' · 强度' + effort : ''), 11), dots + long(n.role === 'world' ? n.detail : now, 11)];
      return Math.max(...lines) + (faced ? 32 : 0) + (n.role === 'gather' || n.joins ? 30 : 19) + (n.state === 'idle' ? 0 : 14);
    }
    const planned = groups => layout(topo, groups, { need, room: (root.clientWidth || 0) - (sideOn() ? Math.max(212, (root.clientWidth || 0) * .26) : 0) - 44, sight });
    // the ways of a group that are all back, as one line that opens and shuts them
    function foldCard(g) {
      const n = g.fold, b = button('wp-node is-fold is-idle s-done d2' + (n.id === standOf(picked) ? ' is-on' : ''), null, () => turnFold(n)), text = el('span', 'wp-node-text'), top = el('span', 'wp-node-name'), meta = el('span', 'wp-node-meta');
      b.dataset.id = n.id;
      b.setAttribute('aria-expanded', String(!g.folded));
      top.append(el('b', '', n.name));
      meta.append(el('small', '', n.sub));
      text.append(top, meta);
      b.append(text, el('i', 'wp-dot'));
      b.title = g.members.map(m => m.name).join('\n');
      return b;
    }
    function card(n, depth, small) {
      const { name, sub, effort, now, steps, faced } = wordsOf(n), on = n.id === standOf(picked);
      const b = button('wp-node is-' + n.role + (n.heads ? ' is-head' : n.joins ? ' is-gather' : '') + ' s-' + n.state + ' d' + depth + (small ? ' is-idle' : '') + (on ? ' is-on' : ''), null, () => select(n.id), on);
      b.dataset.id = n.id;
      const text = el('span', 'wp-node-text'), top = el('span', 'wp-node-name'), meta = el('span', 'wp-node-meta');
      top.append(el('b', '', name));
      if (n.chosen || n.best) top.append(el('em', 'wp-badge', n.chosen ? '采用' : '最佳'));
      if (sub) meta.append(el('small', 'wp-node-model', sub));
      if (effort) meta.append(el('small', 'wp-node-effort', '· 强度' + effort));
      text.append(top);
      if (meta.firstChild) text.append(meta);
      if (n.role === 'world' && n.detail) text.append(el('small', 'wp-node-now', n.detail));
      if (!small && (now || steps)) {
        const line = el('span', 'wp-node-line');
        if (steps) line.append(track(steps));
        if (now) line.append(el('small', 'wp-node-now', now));
        text.append(line);
      }
      if (faced) b.append(face(n, nameOf));
      b.append(text);
      if (n.state !== 'idle') { const dot = el('i', 'wp-dot'); dot.title = WORD[n.state]; b.append(dot); }
      const label = [name, subOf(n), effort && '思考强度 ' + effort].filter(Boolean).join(' · ');
      b.setAttribute('aria-label', [label, n.chosen ? '已采用' : n.best ? '眼下最好' : '', now, WORD[n.state]].filter(Boolean).join('，'));
      b.title = [label, now].filter(Boolean).join('\n');
      return b;
    }
    // the cards and lines anew in the same map; returns what stands at its foot
    function drawMap() {
      const groups = shownGroups(), lit = standOf(picked), cards = [];
      plan = planned(groups);
      field.style.setProperty('--w', plan.width + 'px');
      field.style.setProperty('--h', plan.height + 'px');
      const wires = svg('svg', { class: 'wp-wires', viewBox: '0 0 ' + plan.width + ' ' + plan.height, 'aria-hidden': 'true' });
      for (const e of [...plan.wires].sort((a, b) => a.of.has(lit) - b.of.has(lit))) {
        const a = plan.at.get(e.from), b = plan.at.get(e.to), x1 = a.x + a.w, x2 = b.x, bend = Math.max(x1, x2 - plan.gap), m = (bend + x2) / 2, y1 = a.y + a.h / 2, y2 = b.y + b.h / 2;
        const p = svg('path', { d: 'M' + x1 + ' ' + y1 + (bend > x1 ? ' H' + bend : '') + ' C' + m + ' ' + y1 + ' ' + m + ' ' + y2 + ' ' + x2 + ' ' + y2, class: 'wp-wire' + (e.of.has(lit) ? ' is-on' : '') });
        p.dataset.id = e.from + ' ' + e.to;   // the same line in the next drawing, not the next one in the list
        wires.append(p);
      }
      cards.push(wires);
      const place = (node, id) => { const p = plan.at.get(id); for (const [k, v] of [['--x', p.x + 'px'], ['--w', p.w + 'px'], ['--y', p.y + 'px'], ['--h', p.h + 'px']]) node.style.setProperty(k, v); cards.push(node); };   // a node that moves glides there, and its lines with it
      // in the order it is read, so a narrow pane can simply stack it
      place(card(topo.lead, 0), 'lead');
      for (const g of groups) {
        if (g.members) {
          place(card(g.head, 1), g.head.id);
          if (g.fold) place(foldCard(g), g.fold.id);
          for (const m of g.folded ? [] : g.members) place(card(m, 2), m.id);
          if (g.gather) place(card(g.gather, 1), g.gather.id);
        } else place(card(g.main, 1, idle(g)), g.main.id);
      }
      for (const t of topo.tools) place(card(t, 0), t.id);
      field.replaceChildren(...cards);
      const foot = el('div', 'wp-foot');
      if (!topo.agents.length) foot.append(el('p', 'wp-empty', '还没有派出去的活。给某一层分配任务后，这里会显示谁在做、用了什么。'));
      const done = topo.groups.length - groups.length;
      if (done || showDone) foot.append(button('wp-more', showDone ? '收起已完成的' : '已完成 ' + done + ' 件', () => { showDone = !showDone; draw(); }));
      return foot.firstChild ? foot : null;
    }
    const whoOf = r => [providerOf(r), r.model, r.effort && window.StepFlow?.effortWord(r.effort) && '强度' + window.StepFlow.effortWord(r.effort)].filter(Boolean).join(' · ');
    // the steps of what is picked, one line each; those of a task done in order can be picked themselves
    function stepList(n) {
      const line = topo.groups.find(g => g.main === n), steps = line ? line.steps : n.steps;
      if (!steps?.length) return null;
      const list = el('ol', 'wp-steps');
      for (const s of steps) {
        const row = el('li', 's-' + stateOf(s.state)), body = line ? button('wp-step-line', null, () => select(s.id)) : el('span', 'wp-step-line');
        body.append(el('i', 'wp-dot'), el('b', '', s.name), el('small', '', line ? whoOf(s) : stepWord[s.state]));
        row.append(body);
        list.append(row);
      }
      return list;
    }
    function drawInspector() {
      const n = nodeOf(picked) || topo.lead, box = el('aside', 'wp-side');
      box.setAttribute('aria-label', '节点详情');
      const top = el('div', 'wp-side-top'), text = el('div', 'wp-title');
      text.append(el('b', '', n.title || n.name), el('small', '', [{ lead: '总管', agent: 'Agent', tool: '工具', head: '任务', gather: '汇拢', step: '步骤', world: '平行世界' }[n.role], n.role === 'world' ? '' : subOf(n)].filter(Boolean).join(' · ')));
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
      top.append(face(n, nameOf), text, ...(n.role === 'world' ? [] : [pill]));
      box.append(top);
      if (n.task && n.task !== n.name) box.append(el('p', 'wp-task', n.floorName + ' · ' + n.task));
      const say = n.summary || (n.role === 'tool' ? (n.experts ? n.experts.join('、') : n.state === 'working' ? '正在被使用。' : '已接入，眼下没人在用。') : '');
      if (say) box.append(el('p', 'wp-say', say));
      const facts = el('dl', 'wp-facts'), fact = (k, v) => { if (v) facts.append(el('dt', '', k), el('dd', '', v)); };
      if (n.role === 'agent') { fact('改动', n.change !== say && n.change); fact('指标', n.metric); fact('影响因素', n.factor); fact('去留', n.chosen ? '已采用' : n.best ? '这个因素里最好的' : ''); }
      if (n.role === 'world') { fact('来自决定', n.decision?.q); fact('里面有', n.detail); fact('最近改动', Number.isFinite(n.updatedAt) && new Date(n.updatedAt).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })); }
      for (const f of n.facts || []) fact(f.k, f.v);
      if (n.checker?.provider) fact('检查', [whoOf(n.checker), n.checker.verdict].filter(Boolean).join(' · '));
      const steps = stepList(n);
      if (steps) box.append(steps);
      if (facts.firstChild) box.append(facts);
      if (n.role === 'world' && onOpenWorld) box.append(button('wp-open', '去 Memory 打开', () => onOpenWorld({ id: n.world, at: n.decision?.at })));
      if (n.request && onOpen) box.append(button('wp-open', n.state === 'wait' || n.state === 'stuck' ? '去处理' : '打开任务', () => onOpen(targetOf(n))));
      const extra = n.request || n.role === 'lead' ? controls?.(n) : null;   // a tool or a 平行世界 has no task to steer
      if (extra) box.append(...[].concat(extra).filter(Boolean));
      const lines = connections(topo, n.id);
      box.append(el('h4', '', '上下游'));
      if (!lines.length) box.append(el('p', 'wp-say', '还没有调用记录。'));
      for (const c of lines.slice(0, 14)) {
        const row = c.id ? button('wp-link', null, () => select(c.id)) : el('div', 'wp-link');
        row.append(el('span', 'wp-way', { by: '被调用', to: '调用', split: '分给', join: '汇入', from: '来自', ask: '请', asked: '受' }[c.way]), el('b', '', c.name + (c.way === 'asked' ? ' 委托' : c.way === 'ask' ? ' 办' : '')), el('span', 'wp-num', c.words));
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
        if (map.parentNode === body) was = pointAt();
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
      const had = body.querySelector('.wp-side'), here = map.parentNode === body, down = had?.scrollTop || 0, point = was || pointAt();
      const at = body.contains(document.activeElement) ? document.activeElement?.dataset?.id : null;
      was = null;
      const foot = drawMap();
      if (here) for (const n of [...body.children]) { if (n !== map) n.remove(); } else body.replaceChildren(map);
      body.append(...[foot, sideOn() && drawInspector()].filter(Boolean));
      pose(point);
      // 详情 comes in from the edge it stands at, while the cards make room for it (their own glide, workflow-pane.css); put away, they take the room back
      if (here && !had && sideOn()) window.Motion?.animate(body.querySelector('.wp-side'), [{ opacity: 0, translate: '14px 0' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' });
      if (down && sideOn()) body.querySelector('.wp-side').scrollTop = down;
      if (at) [...body.querySelectorAll('.wp-node')].find(b => b.dataset.id === at)?.focus({ preventScroll: true });
      if (fresh && map.clientHeight) { fresh = false; reveal(true); }   // seen for the first time: the one that waits for you, else one at work
    }
    function draw() {
      if (!topo) return;
      if (root.dataset.mode && root.dataset.mode !== mode) {   // 流程 ↔ 证据链: the old one fades over the new one, laid out as it was
        const old = window.Motion?.leave(body);
        if (old) old.style.display = root.dataset.mode === 'map' ? 'grid' : 'block';
      }
      root.dataset.mode = mode; root.dataset.side = sideOn() ? 'on' : 'off'; drawHead(); drawBody();
    }
    // the picked card comes into sight; `middle`: in the middle of the height, where it was out of it
    function reveal(middle = false) {
      const p = plan?.at.get(standOf(picked)), vw = map.clientWidth, vh = map.clientHeight;
      if (!p || !vw || stacked() || mode !== 'map') return;
      const from = corner(), x = from.x + p.x * scale, y = from.y + p.y * scale, w = p.w * scale, h = p.h * scale, foot = footRoom();
      if (x < 0) map.scrollLeft += x - SIDE; else if (x + w > vw) map.scrollLeft += x + w - vw + SIDE;
      const off = y < 0 ? y - TOP : y + h > vh - foot ? y + h - vh + foot : 0;
      if (off) map.scrollTop += middle ? y + h / 2 - vh / 2 : off;
    }
    // moved to the other place, or given another size
    function fit() {
      if (!topo) return;
      if (!root.clientWidth) return turnOver(false);
      if (place()) return draw();
      if (mode !== 'map') return;
      if (was || fresh || planned(shownGroups()).width !== plan?.width) drawBody(); else pose(pointAt());
    }
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    watch?.observe(root);
    // Esc puts the inspector away where it is a drawer; in the floating 白板 Esc is that window's own
    // 全览 goes first, before the window it may stand in hears of it
    function escapeOver(e) {
      if (e.key !== 'Escape' || e.isComposing || !over || !root.isConnected || !(e.target === document.body || root.offsetParent?.contains(e.target) || root.contains(e.target))) return;
      e.preventDefault(); e.stopPropagation();
      turnOver(false);
    }
    document.addEventListener('keydown', escapeOver, true);
    function escape(e) {
      if (e.key !== 'Escape' || e.defaultPrevented || !framed || !sideOn() || mode !== 'map' || !root.isConnected || !(root.contains(e.target) || e.target === document.body)) return;
      e.preventDefault(); e.stopPropagation();
      turnSide(false);
    }
    document.addEventListener('keydown', escape);
    // id: a node's own, or { floor, request, lane } for the first agent that fits (what another pane knows)
    function select(id, { silent = false } = {}) {
      if (id && typeof id === 'object') id = topo?.agents.find(a => ['floor', 'request', 'lane'].every(k => id[k] == null || a[k] === id[k]))?.id;
      if (topo) id = cardOf(id);
      if (!topo || !nodeOf(id)) return false;
      picked = id;
      if (mode === 'evidence') mode = 'map';
      if (!silent && !sideOn() && !nodeOf(id).request) side = true;   // the lead, a tool, 平行世界: nothing below speaks of these
      draw();
      reveal();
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
        picked = cardOf(picked);
        if (!nodeOf(picked)) picked = cardOf((topo.agents[0] || topo.lead).id);
        if (mode === 'evidence' && !topo.evidence.length) mode = 'map';
        const sign = JSON.stringify([snap.project?.name, topo.lead, topo.groups, topo.agents, topo.tools, topo.edges, topo.handoffs, topo.perHour, mode === 'evidence' && topo.evidence.map(i => [i.data.claims, i.data.evidence])]);
        if (place() || sign !== seen) { seen = sign; draw(); }
      },
      selectNode: select, showEvidence,
      get selected() { return topo ? targetOf(nodeOf(picked)) : null; },
      get mode() { return mode; },
      focus() { [...body.querySelectorAll('.wp-node')].find(b => b.dataset.id === standOf(picked))?.focus({ preventScroll: true }); },
      destroy() { figures?.stop?.(); figures = null; watch?.disconnect(); document.removeEventListener('keydown', escape); document.removeEventListener('keydown', escapeOver, true); root.remove(); topo = null; seen = ''; },
    };
  }
})();
