'use strict';
// The floors of a project's building (docs/desktop-floors-research.md): each floor is one template's stretch of the work (build,
// research, ...). The project assistant decides how many floors and what each is for; only the floor being worked on is planned in
// detail, the ones above are shells (a name, a template, a one-line goal). When a floor is done its conclusions go up the stairs
// (handoff) to the floors above, whose planning reads them.
//
// What goes up the stairs is a 交接包 (handoff package) whose shape the floor's template fixes (research: the best round's change,
// numbers and curves, the paths that did not work; survey: the chosen direction, why, what was dropped, sources; writing: the final
// text and where its data came from), plus a short text of it for the planning prompts. Packages are kept in the building's 资料室
// (reading room): room(folder, id) gives the packages of the finished floors below a floor; main.js also writes them into the
// project's Obsidian vault when it has one. Floors working side by side only read the reading room (and the floor list), they never
// wake each other's AIs; anything between floors goes through the building's manager (the project assistant).
//
// Stored under <userData>/floors.json, never in the user's project folder. A project without floors has one build floor holding all
// its requests, so it looks exactly as before.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class FloorError extends Error {}

const TEMPLATES = Object.freeze({
  build: { name: '造东西', floor: '开发层', engine: 'build', ready: true },
  research: { name: '研究实验', floor: '研究层', engine: 'research', ready: true },
  survey: { name: '调研决策', floor: '调研层', engine: 'survey', ready: true },
  writing: { name: '写作', floor: '写作层', engine: 'writing', ready: true },
  ops: { name: '例行运营', floor: '运营层', engine: null, ready: false },
});
const BUILDING_PRESETS = Object.freeze({
  research_topic: Object.freeze({
    id: 'research_topic',
    name: '研究课题',
    summary: '1 楼调研层 → 2 楼研究层 → 3 楼写作层，从调研、实验到论文一栋楼做完',
    floors: Object.freeze([
      Object.freeze({ template: 'survey', name: '调研层' }),
      Object.freeze({ template: 'research', name: '研究层' }),
      Object.freeze({ template: 'writing', name: '写作层' }),
    ]),
  }),
});
const STATES = ['shell', 'active', 'done'];
const MAX_FLOORS = 12;
const LIMITS = { name: 30, goal: 300, request: 1200, handoff: 4000, package: 60000 };

function clean(text, limit, what, { allowEmpty = false } = {}) {
  if (typeof text !== 'string') throw new FloorError(what + '必须是文字');
  const value = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim();
  if (!value && !allowEmpty) throw new FloorError(what + '不能是空的');
  if (value.length > limit) throw new FloorError(what + '太长了（最多 ' + limit + ' 个字）');
  return value;
}

function template(id) {
  if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(TEMPLATES, id)) throw new FloorError('没有这种楼层模板');
  return id;
}

const newId = () => 'f-' + crypto.randomBytes(6).toString('hex');

class FloorStore {
  constructor(file) {
    this.file = file;   // packages are kept inside it (the reading room of every building)
    this.data = { projects: {} };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.projects && typeof raw.projects === 'object') this.data = raw;
    } catch { /* no file yet, or unreadable: start empty */ }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  _project(folder, create = false) {
    if (typeof folder !== 'string' || !folder) throw new FloorError('请先选择一个项目');
    let p = this.data.projects[folder];
    if (!p && create) p = this.data.projects[folder] = { floors: [] };
    return p || null;
  }

  // The floors from the ground up. requestIds: the project's requests; those on no floor are on the first build floor (made on the fly
  // for a project that has none, and not saved until something changes).
  list(folder, requestIds = []) {
    const p = this._project(folder);
    let floors = p ? p.floors.map(f => ({ ...f, requests: [...f.requests] })) : [];
    const placed = new Set(floors.flatMap(f => f.requests));
    const loose = requestIds.map(String).filter(id => !placed.has(id));
    if (loose.length || !floors.length) {
      let home = floors.find(f => f.template === 'build' && f.state !== 'done') || floors.find(f => f.template === 'build');
      if (!home) {
        home = { id: 'f-default', name: TEMPLATES.build.floor, template: 'build', goal: '', state: loose.length ? 'active' : 'shell',
          requests: [], handoff: '', createdAt: 0, virtual: true };
        floors = [home, ...floors];
      }
      home.requests.push(...loose);
    }
    return floors.map((f, i) => ({ ...f, level: i + 1, templateName: TEMPLATES[f.template].name, ready: TEMPLATES[f.template].ready }));
  }

  floor(folder, id) {
    const p = this._project(folder);
    const f = p && p.floors.find(x => x.id === id);
    if (!f) throw new FloorError('这一层找不到了');
    return f;
  }

  // Materialise the default floor before changing a project that had none, so its requests stay on the ground floor.
  _materialise(folder, requestIds) {
    const p = this._project(folder, true);
    if (!p.floors.length && requestIds.length) {
      p.floors.push({ id: newId(), name: TEMPLATES.build.floor, template: 'build', goal: '', state: 'active', requests: requestIds.map(String),
        handoff: '', createdAt: Date.now() });
    }
    return p;
  }

  // Add floors on top (加高) or inserted between existing floors (after / at): [{name?, template, goal}].
  // The first floor of a building with nothing active starts active (unless awaiting topic confirmation).
  add(folder, items, { requestIds = [], after = null, at = null } = {}) {
    if (!Array.isArray(items) || !items.length) throw new FloorError('至少要有一层');
    const p = this._materialise(folder, requestIds);
    if (p.floors.length + items.length > MAX_FLOORS) throw new FloorError('一栋楼最多 ' + MAX_FLOORS + ' 层');
    const made = items.map(item => {
      if (!item || typeof item !== 'object') throw new FloorError('楼层写得不对');
      const t = template(item.template);
      return { id: newId(), name: clean(item.name || TEMPLATES[t].floor, LIMITS.name, '楼层名称'), template: t,
        goal: clean(item.goal || '', LIMITS.goal, '这一层的目标', { allowEmpty: true }), state: 'shell', requests: [], handoff: '',
        createdAt: Date.now() };
    });
    if (typeof after === 'string' && after) {
      const idx = p.floors.findIndex(f => f.id === after);
      if (idx < 0) throw new FloorError('找不到要插在后面的楼层');
      p.floors.splice(idx + 1, 0, ...made);
    } else if (Number.isInteger(at)) {
      if (at < 0 || at > p.floors.length) throw new FloorError('插层的位置不对');
      p.floors.splice(at, 0, ...made);
    } else {
      p.floors.push(...made);
    }
    if (!p.topicPending && !p.floors.some(f => f.state === 'active')) {
      const first = p.floors.find(f => f.state === 'shell');
      if (first) first.state = 'active';
    }
    this.save();
    return made.map(f => f.id);
  }

  topicPending(folder) {
    const p = this._project(folder);
    return (p && p.topicPending) || null;
  }

  // Create (or replace an unconfirmed) one-click Research Topic three-floor blueprint on an empty project.
  setTopicDraft(folder, goal, items, { requestIds = [] } = {}) {
    if (!Array.isArray(items) || !items.length) throw new FloorError('至少要有一层');
    if (requestIds.length) throw new FloorError('这个项目已经有需求了，可以直接用「加高一层」');
    const p = this._project(folder, true);
    if (p.floors.length && !p.topicPending) throw new FloorError('这栋楼已经盖好楼层了，可以用「加高一层」调整');
    if (p.floors.some(f => f.requests.length || f.state !== 'shell')) throw new FloorError('已有楼层开工，不能覆盖整栋楼');
    const cleanGoal = clean(goal, LIMITS.request, '课题目标');
    const made = items.map(item => {
      if (!item || typeof item !== 'object') throw new FloorError('楼层写得不对');
      const t = template(item.template);
      return {
        id: newId(),
        name: clean(item.name || TEMPLATES[t].floor, LIMITS.name, '楼层名称'),
        template: t,
        goal: clean(item.goal || '', LIMITS.goal, '这一层的目标', { allowEmpty: true }),
        queuedRequest: clean(item.request || item.goal || cleanGoal, LIMITS.request, '这一层的第一条需求'),
        autoStart: false,
        state: 'shell',
        requests: [],
        handoff: '',
        createdAt: Date.now(),
      };
    });
    p.floors = made;
    p.topicPending = { preset: 'research_topic', goal: cleanGoal, createdAt: Date.now() };
    this.save();
    return made.map(f => ({ ...f, requests: [] }));
  }

  // User glanced at the 3 floors and their first requests and confirmed: activate 1F and arm 2F/3F for automatic relay.
  confirmTopic(folder, overrides = {}) {
    const p = this._project(folder);
    if (!p || !p.topicPending || !p.floors.length) throw new FloorError('没有待确认的研究课题方案');
    const edits = overrides && typeof overrides === 'object' ? overrides : {};
    for (const f of p.floors) {
      if (typeof edits[f.id] === 'string' && edits[f.id].trim()) {
        f.queuedRequest = clean(edits[f.id], LIMITS.request, f.name + '的第一条需求');
      }
    }
    const first = p.floors[0];
    const firstRequest = first.queuedRequest || first.goal || p.topicPending.goal;
    if (!firstRequest) throw new FloorError('第一层还没有需求内容');
    p.topicPending = null;
    first.state = 'active';
    first.autoStart = true;
    for (const f of p.floors.slice(1)) {
      if (f.queuedRequest) f.autoStart = true;
    }
    this.save();
    return { firstFloorId: first.id, firstRequest, floors: p.floors.map(f => f.id) };
  }

  // Discard an unconfirmed one-click blueprint cleanly, returning the empty project to its default state.
  cancelTopic(folder) {
    const p = this._project(folder);
    if (!p || !p.topicPending) return false;
    if (p.floors.some(f => f.requests.length)) throw new FloorError('已经有楼层开工，不能撤销整栋楼');
    p.floors = [];
    p.topicPending = null;
    this.save();
    return true;
  }

  // Put a request on a floor (a new requirement typed while that floor is open).
  assign(folder, floorId, requestId, { requestIds = [] } = {}) {
    const p = this._materialise(folder, requestIds);
    const f = p.floors.find(x => x.id === floorId);
    if (!f) throw new FloorError('这一层找不到了');
    for (const other of p.floors) other.requests = other.requests.filter(r => r !== String(requestId));
    f.requests.push(String(requestId));
    if (f.state === 'shell') f.state = 'active';
    if (f.relayDraft) f.relayDraft = null;
    if (f.queuedRequest) f.queuedRequest = null;
    if (f.autoStart) f.autoStart = false;
    this.save();
  }

  floorOf(folder, requestId) {
    const p = this._project(folder);
    return (p && p.floors.find(f => f.requests.includes(String(requestId)))) || null;
  }

  // Start working on a shell floor (its manager plans it now); several floors may be active at once.
  activate(folder, id) {
    const f = this.floor(folder, id);
    if (f.state === 'done') throw new FloorError('这一层已经做完了');
    f.state = 'active';
    this.save();
    return f;
  }

  // The floor is done: its handoff package goes up the stairs (into the reading room); the next shell floor becomes active
  // and receives a Just-in-Time relay draft combining its goal with the downstairs handoff (楼梯口自动破壳).
  // pkg: the template's package (an object) or null; text: a short plain text of it for the planning of the floors above.
  finish(folder, id, pkg = null, text = '') {
    const p = this._project(folder);
    const f = this.floor(folder, id);
    if (typeof pkg === 'string' && !text) { text = pkg; pkg = null; }
    if (pkg !== null && (typeof pkg !== 'object' || JSON.stringify(pkg).length > LIMITS.package)) throw new FloorError('这一层的交接包太大了');
    f.state = 'done';
    f.package = pkg ? JSON.parse(JSON.stringify(pkg)) : null;
    f.handoff = clean(String(text || '').slice(0, LIMITS.handoff), LIMITS.handoff, '这一层的结论', { allowEmpty: true });
    f.doneAt = Date.now();
    const next = p.floors.slice(p.floors.indexOf(f) + 1).find(x => x.state === 'shell');
    if (next && !p.floors.some(x => x.state === 'active')) {
      next.state = 'active';
      if (!next.requests.length && !(next.autoStart && next.queuedRequest) && (next.goal || f.handoff)) {
        next.relayDraft = {
          fromFloorId: f.id,
          fromFloorName: f.name,
          summary: f.handoff.slice(0, 240),
          prompt: [
            next.goal || ('基于「' + f.name + '」的成果继续推进「' + next.name + '」'),
            f.handoff ? '参考下层「' + f.name + '」交接结论：' + f.handoff.slice(0, 600) : '',
          ].filter(Boolean).join('\n'),
          createdAt: Date.now(),
        };
      }
    }
    this.save();
    return next ? next.id : null;
  }

  dismissRelay(folder, id) {
    const f = this.floor(folder, id);
    if (f.relayDraft) { f.relayDraft = null; this.save(); }
    return f;
  }

  // Downstairs Escalation (跨层电梯补单): an upper floor asks a finished lower floor for a targeted supplement.
  // Small, free supplements auto-reopen at most MAX_AUTO_REOPENS (2) times; anything paid, large, or beyond the cap
  // parks as a pending approval ticket so the human confirms with one click.
  requestReopen(folder, targetId, { fromFloorId = null, note, paid = false, large = false } = {}) {
    const p = this._project(folder);
    const target = this.floor(folder, targetId);
    if (target.state !== 'done' && !target.followups?.length) throw new FloorError('这一层还在进行中，可以直接继续补充');
    const cleanNote = clean(note, 400, '补充说明');
    let fromFloorName = '上层';
    if (fromFloorId) {
      const from = p.floors.find(x => x.id === fromFloorId);
      if (!from) throw new FloorError('找不到派单的楼层');
      if (p.floors.indexOf(from) <= p.floors.indexOf(target)) throw new FloorError('只能由上层向下层派单补充');
      fromFloorName = from.name;
    }
    const queued = [target.pendingReopen, ...(target.reopenQueue || [])].find(t =>
      t && t.fromFloorId === fromFloorId && t.note === cleanNote && t.paid === Boolean(paid) && t.large === Boolean(large));
    if (queued) return { reopened: false, needsApproval: true, duplicate: true, floor: target.id, ticket: queued };
    const reopens = Number(target.reopens) || 0;
    const ticket = {
      id: 're-' + crypto.randomBytes(5).toString('hex'),
      fromFloorId: fromFloorId || null,
      fromFloorName,
      note: cleanNote,
      at: Date.now(),
    };
    if (!paid && !large && reopens < MAX_AUTO_REOPENS) {
      target.state = 'active';
      target.reopens = reopens + 1;
      target.followups = [...(Array.isArray(target.followups) ? target.followups : []), { ...ticket, auto: true }];
      this.save();
      return { reopened: true, needsApproval: false, floor: target.id, reopens: target.reopens, followup: ticket };
    }
    const reason = paid ? '下层涉及付费训练机，需要你单独确认'
      : large ? '这次下楼补单改动较大，需要你确认'
      : '这一层已自动补充过 ' + MAX_AUTO_REOPENS + ' 次，再次重开需你确认';
    const waiting = { ...ticket, reason, paid: Boolean(paid), large: Boolean(large) };
    if (target.pendingReopen) (target.reopenQueue ??= []).push(waiting);
    else target.pendingReopen = waiting;
    this.save();
    return { reopened: false, needsApproval: true, floor: target.id, ticket: waiting };
  }

  resolveReopen(folder, targetId, approve = true, ticketId = null) {
    const target = this.floor(folder, targetId);
    const ticket = target.pendingReopen;
    if (!ticket) throw new FloorError('这一层没有待确认的重开请求');
    if (ticketId && ticket.id !== ticketId) throw new FloorError('这条补单已处理，请查看下一条');
    target.pendingReopen = target.reopenQueue?.shift() || null;
    if (approve) {
      target.state = 'active';
      target.reopens = (Number(target.reopens) || 0) + 1;
      target.followups = [...(Array.isArray(target.followups) ? target.followups : []), { ...ticket, auto: false }];
      this.save();
      return { reopened: true, floor: target.id, followup: ticket };
    }
    this.save();
    return { reopened: false, floor: target.id };
  }

  // What the floors below this one handed up, for its planning: plain text, the nearest floor last.
  stairs(folder, id) {
    const p = this._project(folder);
    if (!p) return '';
    const at = p.floors.findIndex(f => f.id === id);
    const below = (at < 0 ? p.floors : p.floors.slice(0, at)).filter(f => f.state === 'done' && f.handoff);
    return below.map(f => '【' + f.name + '（' + TEMPLATES[f.template].name + '）的结论】\n' + f.handoff).join('\n\n');
  }

  // The reading room as seen from a floor: the packages of the finished floors below it (all finished floors for an unknown id).
  room(folder, id) {
    const p = this._project(folder);
    if (!p) return [];
    const at = p.floors.findIndex(f => f.id === id);
    return (at < 0 ? p.floors : p.floors.slice(0, at)).filter(f => f.state === 'done' && (f.package || f.handoff))
      .map(f => ({ floor: f.id, name: f.name, template: f.template, doneAt: f.doneAt || null, text: f.handoff, package: f.package || null }));
  }

  rename(folder, id, { name, goal } = {}) {
    const f = this.floor(folder, id);
    if (name !== undefined) f.name = clean(name, LIMITS.name, '楼层名称');
    if (goal !== undefined) f.goal = clean(goal, LIMITS.goal, '这一层的目标', { allowEmpty: true });
    this.save();
    return f;
  }

  // Remove a shell floor nobody worked on yet.
  remove(folder, id) {
    const p = this._project(folder);
    const f = this.floor(folder, id);
    if (f.state !== 'shell' || f.requests.length) throw new FloorError('只能拆掉还没开工的毛坯层');
    p.floors = p.floors.filter(x => x !== f);
    if (!p.floors.length) p.topicPending = null;
    this.save();
  }
}

const MAX_AUTO_REOPENS = 2;

module.exports = { FloorStore, FloorError, TEMPLATES, BUILDING_PRESETS, STATES, MAX_FLOORS, MAX_AUTO_REOPENS };
