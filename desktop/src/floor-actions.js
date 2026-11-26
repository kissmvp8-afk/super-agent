'use strict';
// The page's actions for the floors of a building and for research floors (docs/desktop-floors-research.md). Kept out of main.js:
// main.js passes what it already has (its handle(), the backend, settings, the AI runner) and calls register() once.
//
//   floors:list           the building of the open project: its floors from the ground up, each with its requests and, for a
//                         research request, how it stands
//   floors:add            加高: shell floors on top ([{template, name?, goal}])
//   floors:activate/remove/rename/move
//   research:*            one research request: view, confirm the roadmap, start/stop, choose the next round, agree to a paid run,
//                         retry a stuck step, end the floor here
//   machines:*            the training machines (machine.js)
// A request submitted with a floor goes on that floor; one without, that reads like an experiment (训练、调参、奖励……) while the
// project has no research floor yet, gets one made for it (the page offers to undo that).

const fs = require('node:fs');
const path = require('node:path');

const { FloorStore, FloorError, TEMPLATES } = require('./floors');
const { Research, ResearchError } = require('./research');
const { Machines, MachineStore, MachineError } = require('./machine');
const { Workspace } = require('./workspace');
const obsidian = require('./obsidian');
const floorMail = require('./floor-mail');

const RESEARCHY = /训练|实验|调参|超参|奖励函数|奖励曲线|reward|收敛|强化学习|\bRL\b|仿真|isaac|\bppo\b|消融|ablation|sim2real|策略网络/i;
const looksLikeResearch = text => RESEARCHY.test(String(text || ''));

function plain(error) {
  if (error instanceof FloorError || error instanceof ResearchError || error instanceof MachineError) return new Error(error.message);
  return error;
}

function register({ handle, dataDir, projectInfo, backend, settings, runAI, secretOf, agents, critic, send, notify, budget, planRequest = () => {}, briefFor = () => '', onBusy = () => {} }) {
  const floors = new FloorStore(path.join(dataDir, 'floors.json'));
  const machineStore = new MachineStore(path.join(dataDir, 'machines.json'));
  const machines = new Machines();
  const workRoot = path.join(dataDir, 'research-work');

  const vaultOf = folder => {
    const vault = settings.notesVault(folder);
    return vault && fs.existsSync(vault) ? vault : null;
  };
  const who = () => {
    const have = agents().map(a => a.id);
    const plan = settings.roles.plan;
    const maker = plan && have.includes(plan) ? plan : have[0] || null;
    return { maker, checker: maker ? critic(maker) : null };
  };

  // The floor's 看板 in Obsidian follows its progress (at most every 15 seconds).
  const boards = new Map();
  function board(request) {
    if (boards.has(request)) return;
    boards.set(request, setTimeout(() => {
      boards.delete(request);
      try {
        const state = research.get(request);
        const vault = state && vaultOf(state.folder);
        if (!vault) return;
        const f = floors.floorOf(state.folder, request);
        obsidian.writeBoard(vault, { project: path.basename(state.folder), title: (f && f.name ? f.name + ' · ' : '') + state.goal.slice(0, 30), state,
          running: research.running(request) });
      } catch { /* the notes are a convenience */ }
    }, 15000));
  }

  const manager = {
    context: (folder, req) => floorMail.instructions(floors, folder, req),
    deliver: (folder, req, messages) => floorMail.deliver({ floors, folder, request: req, messages, reopen,
      brief: (folder, f) => [f.goal, briefFor(folder, f)].filter(Boolean).join('\n') }),
  };
  const research = new Research({
    manager,
    dir: path.join(dataDir, 'research'),
    pollMs: Number(process.env.SUPER_AGENT_RESEARCH_POLL_MS) > 0 ? Number(process.env.SUPER_AGENT_RESEARCH_POLL_MS) : 20000,
    runAI: (id, prompt, options) => runAI(id, prompt, { ...options, secret: secretOf(id) }),
    who,
    workspaceFor: request => Workspace.for(workRoot, request),
    discard: dir => Workspace.discard(dir),
    machines, machineStore, budget,
    onEvent: (kind, payload) => {
      if (kind === 'research:output') send('research:output', payload);
      else send('research:changed', payload);
      board(payload.request);
      if (kind === 'research:ask') {
        const state = research.get(payload.request);
        notify(state && state.folder, '研究层等你', payload.ask && payload.ask.words);
      }
      if (kind === 'research:done') {
        const state = research.get(payload.request);
        notify(state && state.folder, '研究层做完了', '全部指标达标，或你决定到这里为止');
      }
      onBusy();
    },
    notes: async (request, round, state) => {
      const vault = vaultOf(state.folder);
      if (!vault) return;
      const f = floors.floorOf(state.folder, request);
      obsidian.writeExperiment(vault, { project: path.basename(state.folder), title: (f && f.name ? f.name + ' · ' : '') + state.goal.slice(0, 30), round, state });
    },
    finished: async (request, pkg, text) => {
      const state = research.get(request);
      const f = state && floors.floorOf(state.folder, request);
      if (!f) return;
      floors.finish(state.folder, f.id, pkg, text);
      const vault = vaultOf(state.folder);
      if (vault) obsidian.writePackage(vault, { project: path.basename(state.folder), floor: f.name, text, pkg });
      send('floors:changed', { folder: state.folder });
    },
    remind: (title, body) => notify(null, title, body),
  });

  // An app that was closed (or a computer that slept) while a floor ran: a training still running on its machine is picked up
  // again (断点续跑); an AI step that was cut off waits to be started again.
  try {
    for (const name of fs.existsSync(research.dir) ? fs.readdirSync(research.dir) : []) {
      if (!name.endsWith('.json')) continue;
      const state = research.get(name.slice(0, -5));
      if (!state || state.status !== 'running') continue;
      const last = state.rounds[state.rounds.length - 1];
      if (last && last.step === 'run' && last.run && last.run.job) research.start(state.request);
      else { state.status = 'stopped'; research.save(state); }
    }
  } catch { /* nothing to recover */ }

  const project = () => {
    const p = projectInfo();
    if (!p) throw new Error('请先选择一个项目文件夹');
    return p;
  };
  const requestIds = async folder => (await backend().request('request.list', { folder, all: true })).map(r => r.id);
  const guard = fn => async (...args) => { try { return await fn(...args); } catch (error) { throw plain(error); } };
  const id = value => { if (typeof value !== 'string' || !value || value.length > 80) throw new Error('refused'); return value; };

  function summary(request) {
    const v = research.view(request);
    if (!v) return null;
    const last = v.rounds[v.rounds.length - 1];
    return { status: v.status, running: v.running, ask: v.ask, rounds: v.rounds.filter(r => r.verdict).length, best: v.best,
      step: last ? last.step : v.roadmap ? null : 'roadmap', passed: Boolean(last && last.passed) };
  }

  handle('floors:list', guard(async () => {
    const p = projectInfo();
    if (!p) return { floors: [], templates: TEMPLATES };
    const list = floors.list(p.folder, await requestIds(p.folder));
    return { templates: TEMPLATES, floors: list.map(f => ({ ...f, research: f.template === 'research' ? Object.fromEntries(f.requests.map(r => [r, summary(r)])) : null })) };
  }));
  handle('floors:add', guard(async items => {
    const p = project();
    const made = floors.add(p.folder, items, { requestIds: await requestIds(p.folder) });
    send('floors:changed', { folder: p.folder });
    return made;
  }));
  handle('floors:activate', guard(async floor => { const p = project(); floors.activate(p.folder, id(floor)); send('floors:changed', { folder: p.folder }); }));
  handle('floors:remove', guard(async floor => { const p = project(); floors.remove(p.folder, id(floor)); send('floors:changed', { folder: p.folder }); }));
  handle('floors:rename', guard(async (floor, patch) => { const p = project(); floors.rename(p.folder, id(floor), patch || {}); send('floors:changed', { folder: p.folder }); }));
  handle('floors:room', guard(async floor => floors.room(project().folder, typeof floor === 'string' ? floor : null)));
  handle('floors:dismiss-relay', guard(async floor => {
    const p = project();
    floors.dismissRelay(p.folder, id(floor));
    send('floors:changed', { folder: p.folder });
  }));
  // Downstairs Escalation (跨层电梯补单): enforce paid-machine red line automatically on research floors.
  const making = new Map();
  function materialize(folder, floor, ticket) {
    if (making.has(ticket.id)) return making.get(ticket.id);
    const action = (async () => {
      const [item] = await backend().request('request.submit_suggestions', {
        folder, message_id: 'floor:' + ticket.id, suggestions: [{ index: 0, text: ticket.note }],
      });
      await placed(folder, item, floor);
      const target = floors.floor(folder, floor);
      const stored = target.followups.find(t => t.id === ticket.id);
      stored.request = item.id;
      floors.save();
      if (target.template === 'build') planRequest(folder, item.id);
      send('floors:changed', { folder, request: item.id });
      return item.id;
    })().finally(() => making.delete(ticket.id));
    making.set(ticket.id, action);
    return action;
  }
  async function reopen(folder, floor, opts = {}) {
    const target = floors.floor(folder, id(floor));
    const paidMachine = target.template === 'research' && target.requests.some(req => {
      const st = research.get(req);
      return st?.machine && machineStore.get(st.machine)?.paid;
    });
    const res = floors.requestReopen(folder, target.id, { fromFloorId: opts.fromFloor || null, note: opts.note,
      paid: paidMachine || opts.paid === true || /租机|租用|付费/.test(opts.note),
      large: opts.large === true || /重写|推倒重来|全面改动|整体重构/.test(opts.note) });
    if (res.reopened) await materialize(folder, target.id, res.followup);
    else notify(folder, '下楼补单等你确认', res.ticket.reason);
    send('floors:changed', { folder });
    return res;
  }
  handle('floors:reopen', guard((floor, opts) => reopen(project().folder, floor, opts)));
  handle('floors:resolve-reopen', guard(async (floor, approve = true) => {
    const { folder } = project();
    const res = floors.resolveReopen(folder, id(floor), approve === true);
    if (res.reopened) await materialize(folder, floor, res.followup);
    send('floors:changed', { folder });
    return res;
  }));
  // The ticket precedes the backend insert. Its stable identifier recovers either side of a restart.
  for (const [folder, project] of Object.entries(floors.data.projects)) {
    for (const f of project.floors) for (const t of f.followups || []) {
      if (!t.request && fs.existsSync(folder)) materialize(folder, f.id, t).catch(e => notify(folder, '补充需求等待恢复', e.message));
    }
  }
  // Move a request to another floor (undo the automatic choice): a research request moved off a research floor keeps its state,
  // which is simply no longer shown.
  handle('floors:move', guard(async (request, floor) => {
    const p = project();
    floors.assign(p.folder, id(floor), id(request), { requestIds: await requestIds(p.folder) });
    const f = floors.floor(p.folder, floor);
    if (f.template === 'research') research.create(request, p.folder, (await backend().request('request.list', { folder: p.folder })).find(r => r.id === request).text);
    send('floors:changed', { folder: p.folder });
    return { floor: f.id, template: f.template };
  }));

  // After main.js stored a new request: put it on its floor. Returns {floor, template, auto}.
  async function placed(folder, item, floorId) {
    // The virtual ground floor already contains every unassigned build request.
    if (floorId === 'f-default') return { floor: floorId, template: 'build', auto: false };
    const ids = await requestIds(folder);
    let floor = null, auto = false;
    if (floorId) floor = floors.floor(folder, id(floorId));
    else if (looksLikeResearch(item.text)) {
      const all = floors.list(folder, ids);
      floor = all.find(f => f.template === 'research' && f.state !== 'done' && !f.virtual) || null;
      if (!floor) {
        const [made] = floors.add(folder, [{ template: 'research', goal: String(item.text).slice(0, 120) }], { requestIds: ids.filter(r => r !== item.id) });
        floor = floors.floor(folder, made);
      }
      auto = true;
    }
    if (!floor) return { floor: null, template: 'build', auto: false };
    floors.assign(folder, floor.id, item.id, { requestIds: ids.filter(r => r !== item.id) });
    if (floor.template === 'research') {
      const state = research.create(item.id, folder, item.text);
      const stairs = floors.stairs(folder, floor.id);
      if (stairs && !state.stairs) { state.stairs = '下面几层交上来的：\n' + stairs; research.save(state); }
      if (who().maker) research.start(item.id);   // the roadmap is drafted at once; nothing runs on a machine before the user confirms
    }
    send('floors:changed', { folder });
    return { floor: floor.id, template: floor.template, auto };
  }

  const req = request => { id(request); return request; };
  handle('research:view', guard(async request => research.view(req(request))));
  handle('research:confirm', guard(async (request, patch) => { research.confirm(req(request), patch || {}); research.start(request); return research.view(request); }));
  handle('research:start', guard(async request => { research.start(req(request)); return research.view(request); }));
  handle('research:stop', guard(async request => { research.stop(req(request)); return research.view(request); }));
  handle('research:choose', guard(async (request, pick) => { research.choose(req(request), pick); research.start(request); return research.view(request); }));
  handle('research:approve-run', guard(async (request, version) => { research.approveRun(req(request), version); research.start(request); return research.view(request); }));
  handle('research:retry', guard(async request => { research.retry(req(request)); research.start(request); return research.view(request); }));
  handle('research:end', guard(async request => { await research.end(req(request)); return research.view(request); }));

  handle('machines:list', guard(async () => machineStore.list()));
  handle('machines:save', guard(async input => machineStore.put(input)));
  handle('machines:remove', guard(async mid => { machineStore.remove(id(mid)); return machineStore.list(); }));
  handle('machines:check', guard(async (mid, request) => {
    const m = machineStore.get(id(mid));
    if (!m) throw new Error('找不到这台训练机');
    const ws = typeof request === 'string' ? Workspace.for(workRoot, request) : null;
    return machines.check(m, { workCopy: ws && ws.exists() ? ws.files : null });
  }));

  return { floors, research, machines, manager, placed, busy: () => research.actives.size > 0, looksLikeResearch };
}

module.exports = { register, looksLikeResearch };
