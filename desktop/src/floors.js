'use strict';
const { writeStateJson } = require('./state-json');
const { RoomLog, eventEntries } = require('./room-log');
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
const designChat = require('./design-chat');
const answerParts = require('./renderer/answer-parts');

class FloorError extends Error {}

const TEMPLATES = Object.freeze({
  build: { name: '造东西', floor: '开发层', engine: 'build', ready: true },
  research: { name: '研究实验', floor: '研究层', engine: 'research', ready: true },
  survey: { name: '调研决策', floor: '调研层', engine: 'survey', ready: true },
  writing: { name: '写作', floor: '写作层', engine: 'writing', ready: true },
  ops: { name: '例行运营', floor: '运营层', engine: 'ops', ready: true },
});
const STATES = ['shell', 'active', 'done'];
const MAX_FLOORS = 12;
const MAX_FLOOR_REQUESTS = 2000;
// The 楼梯口 draft an empty floor offers to start with: its goal and the floor below's handoff (opening lines).
function relay(f, next) {
  return {
    fromFloorId: f.id,
    fromFloorName: f.name,
    summary: f.handoff.slice(0, 240),
    prompt: [
      next.goal || ('基于「' + f.name + '」的成果继续推进「' + next.name + '」'),
      f.handoff ? '参考下层「' + f.name + '」交接结论：' + f.handoff : '',
    ].filter(Boolean).join('\n'),
    createdAt: Date.now(),
  };
}
const LIMITS = { name: 30, goal: 3000, handoff: 20000, package: 60000, document: 400000 };   // document: a survey's or an article's own text, whatever its length

// The app's own label for a floor or a note between floors: cut to fit rather than refused (the request itself keeps every word).
const short = (text, limit) => { const v = typeof text === 'string' ? text.trim() : ''; return v.length > limit ? v.slice(0, limit - 1) + '…' : v; };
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
    this.data = { projects: Object.create(null) };
    this.roomLog = new RoomLog(path.dirname(file), { floorFile: file });
    this.legacyChats = new Map();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.projects && typeof raw.projects === 'object' && !Array.isArray(raw.projects)) {
        this.data = { ...raw, projects: Object.create(null) };
        for (const [folder, p] of Object.entries(raw.projects)) {
          if (!p || typeof p !== 'object' || Array.isArray(p) || !Array.isArray(p.floors)) continue;
          this.data.projects[folder] = { ...p, floors: p.floors.slice(0, MAX_FLOORS).filter(f => f && typeof f.id === 'string' && f.id.length <= 120)
            .map(f => ({ ...f, template: Object.hasOwn(TEMPLATES, f.template) ? f.template : 'build',
              requests: (Array.isArray(f.requests) ? f.requests : []).filter(id => typeof id === 'string' && id.length <= 120).slice(0, MAX_FLOOR_REQUESTS),
              name: typeof f.name === 'string' ? f.name.slice(0, 30) : '楼层', goal: typeof f.goal === 'string' ? f.goal.slice(0, 300) : '',
              handoff: typeof f.handoff === 'string' ? f.handoff.slice(0, LIMITS.handoff) : '' })) };
        }
      }
    } catch { /* no file yet, or unreadable: start empty */ }
    for (const [folder, p] of Object.entries(this.data.projects)) for (const f of p.floors || [])
      if (Array.isArray(f.chat)) this.legacyChats.set(folder + '\0' + f.id, structuredClone(f.chat));
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.roomLog.preserveLegacy();
    // Events are append-once references. Re-saving a ticket's live business state
    // cannot move its position in the room or replace its original timestamp.
    for (const [folder, p] of Object.entries(this.data.projects))
      for (const event of eventEntries(p)) this.roomLog.append(folder, event);
    const projects = Object.fromEntries(Object.entries(this.data.projects).map(([folder, p]) => [folder, {
      ...p, floors: (p.floors || []).map(f => ({ ...f,
        ...(this.legacyChats.has(folder + '\0' + f.id) ? { chat: this.legacyChats.get(folder + '\0' + f.id) } : { chat: [] }) })),
    }]));
    writeStateJson(this.file, { ...this.data, projects }, 1);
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
    const loose = requestIds.map(String).filter(id => !placed.has(id) && !p?.retired?.includes(id));
    if (loose.length || !floors.length) {
      let home = floors.find(f => f.template === 'build' && f.state !== 'done') || floors.find(f => f.template === 'build');
      if (!home) {
        home = { id: 'f-default', name: TEMPLATES.build.floor, template: 'build', goal: '', state: loose.length ? 'active' : 'shell',
          requests: [], handoff: '', createdAt: 0, virtual: true };
        floors = [home, ...floors];
      }
      home.requests.push(...loose);
    }
    return floors.map((f, i) => ({ ...f, chat: this.roomLog.recent(folder, { to: 'floor:' + f.id, limit: 60 }).filter(m => !['ticket', 'joint'].includes(m.kind)),
      level: i + 1, templateName: TEMPLATES[f.template].name, ready: TEMPLATES[f.template].ready }));
  }

  floor(folder, id) {
    const p = this._project(folder);
    const f = p && p.floors.find(x => x.id === id);
    if (!f) throw new FloorError('这一层找不到了');
    f.chat = this.roomLog.recent(folder, { to: 'floor:' + id, limit: 60 }).filter(m => !['ticket', 'joint'].includes(m.kind));
    return f;
  }

  // Materialise the default floor before changing a project that had none, so its requests stay on the ground floor.
  _materialise(folder, requestIds) {
    const p = this._project(folder, true);
    if (p.topic?.phase==='creating') throw new FloorError('正在登记研究课题，请稍候');
    if (!p.floors.length && requestIds.length) {
      p.floors.push({ id: newId(), name: TEMPLATES.build.floor, template: 'build', goal: '', state: 'active', requests: requestIds.map(String),
        handoff: '', createdAt: Date.now() });
    }
    return p;
  }

  // Add floors on top (加高): [{name?, template, goal}]. The first floor of a building with nothing active starts active.
  add(folder, items, { requestIds = [], before = null } = {}) {
    if (!Array.isArray(items) || !items.length) throw new FloorError('至少要有一层');
    const p = this._materialise(folder, requestIds);
    if (p.floors.length + items.length > MAX_FLOORS) throw new FloorError('一栋楼最多 ' + MAX_FLOORS + ' 层');
    const made = items.map(item => {
      if (!item || typeof item !== 'object') throw new FloorError('楼层写得不对');
      const t = template(item.template);
      let routine;
      if (t === 'ops') {
        const goal = clean(short(item.goal, LIMITS.goal), LIMITS.goal, '定期要做的事');
        routine = { enabled:true, schedule:require('./routines').schedule(goal, item.schedule), status:'scheduled', reports:[] };
      }
      return { ...(routine ? {routine} : {}), id: newId(), name: clean(short(item.name, LIMITS.name) || TEMPLATES[t].floor, LIMITS.name, '楼层名称'), template: t,
        goal: clean(short(item.goal, LIMITS.goal), LIMITS.goal, '这一层的目标', { allowEmpty: true }), ...(item.idea ? {idea:item.idea} : {}), state: routine ? 'active' : 'shell', requests: [], handoff: '',
        createdAt: Date.now() };
    });
    const at = before ? p.floors.findIndex(f => f.id === before && f.state === 'shell') : p.floors.length;
    if (at < 0) throw new FloorError('请选择还没有开工的楼层作为插入位置');
    p.floors.splice(at, 0, ...made);
    if (!p.floors.some(f => f.state === 'active')) {
      const first = p.floors.find(f => f.state === 'shell');
      if (first) first.state = 'active';
    }
    this.save();
    return made.map(f => f.id);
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
    if (f.early) throw new FloorError('初步结论还在核对，等上一层正式交付再交付这一层');
    if (typeof pkg === 'string' && !text) { text = pkg; pkg = null; }
    if (pkg !== null && (typeof pkg !== 'object' || JSON.stringify(pkg).length > (['survey', 'writing'].includes(f.template) ? LIMITS.document : LIMITS.package))) throw new FloorError('这一层的交接包太大了');
    f.state = 'done';
    f.package = pkg ? JSON.parse(JSON.stringify(pkg)) : null;
    f.handoff = clean(String(text || '').slice(0, LIMITS.handoff), LIMITS.handoff, '这一层的结论', { allowEmpty: true });
    f.doneAt = Date.now();
    const next = p.floors.slice(p.floors.indexOf(f) + 1).find(x => x.state === 'shell');
    const otherActive = p.floors.some(x => x.state === 'active' && x.template !== 'ops');
    const seededReady = Boolean(next?.seed && f.seed && !p.floors.slice(0, p.floors.indexOf(next)).some(x => x.seed && x.state !== 'done'));
    if (next && (!otherActive || seededReady)) {
      next.state = 'active';
      if (!next.requests.length && (next.goal || f.handoff)) {
        next.relayDraft = relay(f, next);
      }
    }
    // A floor delivered again (reopened, 补测, 重做综合): drafts made from its earlier handoff that nobody used follow the new one.
    for (const x of p.floors) if (x !== f && x.relayDraft?.fromFloorId === f.id && !x.requests.length) x.relayDraft = relay(f, x);
    this.save();
    return next?.state === 'active' ? next.id : null;
  }

  // The floor's own scope in the shared room (floor-talk.js); chat is a read-only
  // compatibility projection. New words are never mirrored into floors.json.
  // A design event already published to this floor's scope (design-actions.js), found by its operation's message id.
  pendingDesign(folder, op) {
    return designChat.operation(op) ? this.roomLog.find(folder, designChat.messageId('fc', op)) || undefined : undefined;
  }

  say(folder, id, entry) {
    const original = designChat.original(folder, entry);
    if (original) return original;
    this.floor(folder, id);
    const op = designChat.operation(entry.designOperation);
    const known = op && this.pendingDesign(folder, op);
    if (known) return known;
    const msg = { id: op ? designChat.messageId('fc', op) : 'fc-' + crypto.randomBytes(6).toString('hex'), role: entry.role === 'user' ? 'user' : 'floor',
      text: String(entry.text || '').slice(0, entry.role === 'user' ? 20000 : 4000), at: Date.now(),
      ...(require('./design-archive').ref(entry.design) ? {design: require('./design-archive').ref(entry.design), kind: String(entry.kind || '').slice(0, 32)} : {}),
      ...(typeof entry.dedupeKey === 'string' ? {dedupeKey: entry.dedupeKey.slice(0, 120)} : {}),
      ...(typeof entry.attachmentKey === 'string' && /^chat-[0-9a-f-]{36}$/.test(entry.attachmentKey) ? {attachmentKey: entry.attachmentKey} : {}),
      ...(entry.who ? { who: String(entry.who).slice(0, 40) } : {}), ...(entry.request ? { request: String(entry.request).slice(0, 80) } : {}) };
    if (msg.role === 'floor') {   // the words with their blocks (renderer/answer-parts.js), and the way picked on one of them
      Object.assign(msg, answerParts.keep(entry.body) || {});
      if (msg.body && Array.isArray(entry.guessed) && entry.guessed.length) msg.guessed = entry.guessed.filter(Number.isInteger).slice(0, 20);
    }
    // a research round's report card (research-report.js): the small curve and a few numbers under the words
    if (msg.role === 'floor' && entry.halt) msg.halt = entry.halt;       // 停住了说一声 (halt-notes.js)
    if (msg.role === 'floor' && entry.landed) msg.landed = entry.landed;   // which request a sentence was added to
    const report = entry.report && require('./research-report').cleanReport(entry.report);
    const figures = report ? require('./research-figures').forChat(entry.report.figures) : [];
    if (report) msg.report = { ...report, ...(figures.length ? { figures } : {}) };
    return this.roomLog.append(folder, { ...msg, from: msg.role === 'user' ? 'user' : 'floor:' + id, to: 'floor:' + id });
  }

  dismissRelay(folder, id) {
    const f = this.floor(folder, id);
    if (f.relayDraft) { f.relayDraft = null; this.save(); }
    return f;
  }

  // Downstairs Escalation (跨层电梯补单): an upper floor asks a finished lower floor for a targeted supplement.
  // Small, free supplements auto-reopen at most MAX_AUTO_REOPENS (2) times; anything paid, large, or beyond the cap
  // parks as a pending approval ticket so the human confirms with one click.
  requestReopen(folder, targetId, { fromFloorId = null, note, paid = false, large = false, originPivot = null } = {}) {
    const p = this._project(folder);
    const target = this.floor(folder, targetId);
    if (target.state !== 'done' && !target.followups?.length) throw new FloorError('这一层还在进行中，可以直接继续补充');
    const cleanNote = clean(short(note, LIMITS.handoff), LIMITS.handoff, '补充说明');
    let fromFloorName = '上层';
    if (fromFloorId) {
      const from = p.floors.find(x => x.id === fromFloorId);
      if (!from) throw new FloorError('找不到派单的楼层');
      if (p.floors.indexOf(from) <= p.floors.indexOf(target)) throw new FloorError('只能由上层向下层派单补充');
      fromFloorName = from.name;
    }
    const samePivot = t => t?.originPivot?.request === originPivot?.request && t?.originPivot?.id === originPivot?.id;
    const opened = originPivot && target.followups?.find(samePivot);
    if (opened) return { reopened: true, duplicate: true, needsApproval: false, floor: target.id, followup: opened };
    if (originPivot && target.declinedPivots?.some(samePivot)) return { reopened: false, declined: true, floor: target.id };
    const queued = [target.pendingReopen, ...(target.reopenQueue || [])].find(t =>
      t && samePivot(t) && (originPivot || (t.fromFloorId === fromFloorId && t.note === cleanNote &&
        t.paid === Boolean(paid) && t.large === Boolean(large))));
    if (queued) return { reopened: false, needsApproval: true, duplicate: true, floor: target.id, ticket: queued };
    const reopens = Number(target.reopens) || 0;
    const ticket = {
      id: 're-' + crypto.randomBytes(5).toString('hex'),
      fromFloorId: fromFloorId || null,
      fromFloorName,
      ...(originPivot ? { originPivot } : {}),
      note: cleanNote,
      at: Date.now(),
    };
    // A human already read and approved this exact pivot question. Paid-machine tickets keep their own approval.
    if (!paid && (originPivot || (!large && reopens < MAX_AUTO_REOPENS))) {
      target.state = 'active';
      target.reopens = reopens + 1;
      target.followups = [...(Array.isArray(target.followups) ? target.followups : []), { ...ticket, auto: !originPivot }];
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
    const pending = [target.pendingReopen,...(target.reopenQueue || [])].filter(Boolean);
    if (!pending.length) throw new FloorError('这一层没有待确认的重开请求');
    const index = ticketId ? pending.findIndex(t => t.id === ticketId) : 0;
    if (index < 0) throw new FloorError('这条补单已处理，请查看下一条');
    const [ticket] = pending.splice(index,1);
    target.pendingReopen = pending.shift() || null;
    target.reopenQueue = pending;
    if (approve) {
      target.state = 'active';
      target.reopens = (Number(target.reopens) || 0) + 1;
      target.followups = [...(Array.isArray(target.followups) ? target.followups : []), { ...ticket, auto: false }];
      this.save();
      return { reopened: true, floor: target.id, followup: ticket };
    }
    if (ticket.originPivot) (target.declinedPivots ??= []).push({ originPivot: ticket.originPivot });
    // its number stays known, so that asking by it is told it was declined rather than answered from something else
    target.declinedTickets = [...(target.declinedTickets || []), { id: ticket.id }].slice(-40);
    this.save();
    return { reopened: false, floor: target.id, ...(ticket.originPivot ? { originPivot: ticket.originPivot } : {}) };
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
    if (f.state !== 'shell' || f.requests.some(r => r !== f.seed) || f.dispatched) throw new FloorError('只能拆掉还没开工的毛坯层');
    if (f.seed) (p.retired ??= []).push(f.seed);
    p.floors = p.floors.filter(x => x !== f);
    this.save();
  }
}

const MAX_AUTO_REOPENS = 2;

module.exports = { LIMITS, FloorStore, FloorError, TEMPLATES, STATES, MAX_FLOORS, MAX_AUTO_REOPENS };
