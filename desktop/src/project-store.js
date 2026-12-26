'use strict';
const { writeStateJson } = require('./state-json');
const { RoomLog, protectedIds } = require('./room-log');
// Ongoing Project Store (Claude Code Projects inspired):
// Keeps per-project standing context, bounded project memory (MEMORY.md <= 200 lines / 25 KB + on-demand topic files),
// conversational orchestration pacing rules, decoupled coordinator model preference, and a rolling coordinator conversation
// with worker summary reports. Settings/summaries remain in projects-coord.json;
// conversations are projections of room-log.js. Legacy message fields stay frozen for downgrade.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const stopWords = require('./stop-words');
const designChat = require('./design-chat');
const answerParts = require('./renderer/answer-parts');

const MAX_BRIEF_CHARS = 16000;
const MAX_MEMORY_LINES = 200;
const MAX_MEMORY_BYTES = 25 * 1024;
const SOFT_MEMORY_LINES = 160;
const MAX_TOPICS = 24;
const MAX_TOPIC_BYTES = 8 * 1024;
const MAX_MESSAGES = 60;
const MAX_HELD = 30;
const MAX_ROLLING_SUMMARY = 1500;
const MAX_PARALLEL_CAP = 6;
const DEFAULT_REDLINES = '如果缺少必要的密钥、接口、文件或依赖，请在第一句话明确说明缺少什么并停下，禁止自己 mock、替代或猜测。';

class ProjectStoreError extends Error {}

function clean(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, limit);
}

function cleanMultiline(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, limit);
}

function lineCount(text) {
  if (!text) return 0;
  return text.split('\n').length;
}

function byteLength(text) {
  return Buffer.byteLength(String(text || ''), 'utf8');
}

function defaultProject() {
  return {
    mode: 'simple',   // 'simple' | 'project'
    upgradedAt: null,
    professional: { enabled: false, asked: false, pending: false, floors: {} },
    brief: { goal: '', verify: '', redlines: '', extra: '' },
    memory: { index: '', topics: [] },
    pacing: {
      maxParallel: null,          // null = unlimited (ledger default), or 1..6
      notifyMode: 'action_only',  // 'action_only' | 'all' | 'quiet'
      proposeFirst: false,        // true = propose checkable suggestions before creating requests
      reportStyle: 'brief',       // 'brief' | 'detailed'
    },
    coordinatorModel: {
      provider: null,             // null = auto-pick best connected provider
      model: null,                // null = fast/normal preset for that provider
      level: 'fast',              // 'fast' | 'normal' | 'hard'
    },
    pastRouteChoices: {},   // original message id -> choice; offline phones can replay a button after chat rolls over
    supplements: {},   // request id -> original messages, retained after the chat log rolls over
    fastLanes: {},     // request id -> true: a small change that goes straight to 小改动快车道 (no outline)
    snoozes: {},       // request id -> { until, at, days, title }: set aside by 「这条先放 3 天」 (request-snooze.js)
    rollingSummary: '',
    held: [],          // reports kept while the person is away; one summary when they are back (report-digest.js)
    cardsPushed: null, // 待你处理 already sent as a card, id -> last seen (card-push.js); null until the project is first looked at
    messages: [],                 // [{ id, role: 'user'|'coordinator'|'report', text, at, kind?, route?, suggestions?, requestId?, dedupeKey? }]
  };
}

function formatBrief(brief) {
  if (!brief || typeof brief !== 'object') return '';
  const sections = [];
  if (brief.goal) sections.push('项目目标：' + brief.goal);
  if (brief.verify) sections.push('完工自检要求：' + brief.verify);
  if (brief.redlines) sections.push('协作与防瞎猜红线：' + brief.redlines);
  if (brief.extra) sections.push('补充规范：\n' + brief.extra);
  return sections.join('\n\n').slice(0, MAX_BRIEF_CHARS);
}

// Enforce Claude Code's 200-line / 25 KB hard bound on the MEMORY.md index.
// When the index exceeds either limit, older lines are automatically archived into a topic entry and replaced with a compact pointer.
function enforceMemoryBounds(index, topics, now = () => Date.now()) {
  let text = cleanMultiline(index || '', MAX_MEMORY_BYTES * 2);
  const list = Array.isArray(topics) ? topics.map(t => ({ ...t })) : [];
  let compacted = false;
  let archivedTopic = null;

  const over = s => lineCount(s) > MAX_MEMORY_LINES || byteLength(s) > MAX_MEMORY_BYTES;
  if (over(text)) {
    compacted = true;
    const lines = text.split('\n');
    const keepCount = Math.min(SOFT_MEMORY_LINES, Math.max(20, Math.floor(lines.length * 0.6)));
    // Keep the most recent tail in the active index; archive the older head into a topic file.
    const archivedLines = lines.slice(0, Math.max(1, lines.length - keepCount));
    const keptLines = lines.slice(lines.length - keepCount);
    const id = 't-' + crypto.randomBytes(4).toString('hex');
    const stamp = new Date(now()).toISOString().slice(0, 10);
    const firstNonEmpty = archivedLines.find(l => l.trim()) || '历史决策归档';
    const title = stamp + ' · ' + clean(firstNonEmpty.replace(/^[-*#\s]+/, ''), 40);
    const content = cleanMultiline(archivedLines.join('\n'), MAX_TOPIC_BYTES);
    archivedTopic = { id, title, content, updatedAt: now() };
    list.unshift(archivedTopic);
    const pointer = `- [归档主题:${id}] ${title}（已自动压缩归档，按需读取）`;
    text = [pointer, ...keptLines].join('\n');
    // Final hard safety trim if single lines were enormous.
    while (over(text) && text.includes('\n')) {
      const parts = text.split('\n');
      parts.splice(1, 1);
      text = parts.join('\n');
    }
    if (byteLength(text) > MAX_MEMORY_BYTES) {
      let buf = Buffer.from(text, 'utf8').subarray(0, MAX_MEMORY_BYTES);
      text = buf.toString('utf8').replace(/\uFFFD+$/, '');
    }
  }
  const boundedTopics = list
    .filter(t => t && typeof t.id === 'string' && typeof t.title === 'string' && typeof t.content === 'string')
    .map(t => ({ id: clean(t.id, 32), title: clean(t.title, 80), content: cleanMultiline(t.content, MAX_TOPIC_BYTES), updatedAt: Number(t.updatedAt) || now() }))
    .slice(0, MAX_TOPICS);

  return { index: text, topics: boundedTopics, compacted, archivedTopic };
}

// Match relevant archived topics on demand for a query/request so we never dump all topics into the prompt.
function matchTopics(topics, query, limit = 2) {
  if (!Array.isArray(topics) || !topics.length || typeof query !== 'string' || !query.trim()) return [];
  const q = query.toLowerCase();
  const tokens = new Set(q.match(/[a-z0-9_-]{3,}/g) || []);
  for (const run of q.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
  }
  if (!tokens.size) return [];
  const scored = topics.map(t => {
    const hay = (t.title + '\n' + t.content).toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += /^[a-z0-9]/.test(tok) ? 2 : 1;
    }
    return { topic: t, score };
  }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || b.topic.updatedAt - a.topic.updatedAt);
  return scored.slice(0, limit).map(x => x.topic);
}

class ProjectStore {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.projects = load(file);
    this.roomLog = new RoomLog(path.dirname(file), { projectFile: file, now });
    this.messageSnapshots = new Map();
    this.legacyMessages = new Map();
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [folder, p] of Object.entries(old || {})) if (Array.isArray(p?.messages)) this.legacyMessages.set(folder, p.messages);
    } catch { /* RoomLog preserves and diagnoses damaged legacy files during migration. */ }
  }

  _ensure(folder, refreshMessages = true) {
    if (typeof folder !== 'string' || !folder.trim() || Object.hasOwn(Object.prototype, folder)) throw new ProjectStoreError('项目文件夹不对');
    if (!this.projects[folder]) this.projects[folder] = defaultProject();
    if (refreshMessages) this._refreshMessages(folder);
    return this.projects[folder];
  }

  _refreshMessages(folder) {
    const p = this.projects[folder];
    const prior = this.messageSnapshots.get(folder);
    // routeQuestion exposes a mutable card to the existing transaction. Do not
    // replace a pending edit while a nested read obtains its original user message.
    if (prior && JSON.stringify(p.messages) !== JSON.stringify(prior)) return;
    const rows = this.roomLog.projection(folder);
    const old = new Map((p.messages || []).map(m => [m.id, m]));
    p.messages = rows.map(row => {
      const obj = old.get(row.id);
      if (!obj) return row;
      for (const key of Object.keys(obj)) if (!(key in row)) delete obj[key];
      return Object.assign(obj, row);
    });
    this.messageSnapshots.set(folder, structuredClone(p.messages));
  }

  professionalMode(folder, floor = null) {
    const mode = this.projects[folder]?.professional;
    return (floor && mode?.floors[floor] !== undefined) ? mode.floors[floor] : mode?.enabled === true;
  }

  setProfessional(folder, enabled, floor = null) {
    const mode = this._ensure(folder).professional;
    if (floor !== null) {
      if (!/^f-[a-z0-9-]{1,80}$/i.test(floor) || (typeof enabled !== 'boolean' && enabled !== null))
        throw new ProjectStoreError('楼层设置不对');
      if (enabled === null) delete mode.floors[floor];
      else mode.floors[floor] = enabled;
    } else {
      if (typeof enabled !== 'boolean') throw new ProjectStoreError('专业模式设置不对');
      mode.enabled = enabled;
      mode.asked = true;
      mode.pending = false;
    }
    this.save();
  }

  offerProfessional(folder, floor, words) {
    const mode = this._ensure(folder).professional;
    if (mode.asked || mode.enabled || Object.hasOwn(mode.floors, floor) ||
        !/数据库表|数据结构|(?:系统|软件|前端|后端|服务|分层|微服务)?架构|(?<!充电)(?<!耳机)(?<!电源)(?<!硬件)接口|\b(?:API|SQL|GraphQL|React|Vue|Django|FastAPI|Spring Boot|Next\.js)\b/i.test(words)) return false;
    mode.asked = true;
    mode.pending = true;
    this.save();
    return true;
  }

  // Read just what the neighborhood needs without copying conversation history or private memory.
  standing(folder) {
    const p = this.projects[folder];
    if (p) { try { this._refreshMessages(folder); } catch { /* one room must not hide the other projects */ } }
    return { goal: p?.brief?.goal || '', at: p?.messages?.at(-1)?.at || p?.upgradedAt || 0 };
  }

  get(folder) {
    if (typeof folder !== 'string' || !folder.trim()) return defaultProject();
    const p = this._ensure(folder, false);
    try { this._refreshMessages(folder); } catch { /* read-only fallback; project:hub.room exposes a local retry message */ }
    const index = p.memory.index || '';
    return {
      mode: p.mode,
      upgradedAt: p.upgradedAt,
      professional: { ...p.professional, floors: { ...p.professional.floors } },
      brief: { ...p.brief },
      briefChars: formatBrief(p.brief).length,
      maxBriefChars: MAX_BRIEF_CHARS,
      memory: {
        index,
        lines: lineCount(index),
        bytes: byteLength(index),
        maxLines: MAX_MEMORY_LINES,
        maxBytes: MAX_MEMORY_BYTES,
        topics: p.memory.topics.map(t => ({ ...t })),
      },
      pacing: { ...p.pacing },
      coordinatorModel: { ...p.coordinatorModel },
      rollingSummary: p.rollingSummary || '',
      messages: p.messages.map(m => ({ ...m })),
      snoozes: Object.entries(p.snoozes || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => a.until - b.until),
    };
  }

  // 「这条先放 3 天」(request-snooze.js): set aside until a time, then told once. Saying it again moves the day.
  snooze(folder, request, { until, days, title = '' }) {
    if (typeof request !== 'string' || !/^[a-z0-9][\w-]{0,79}$/i.test(request) || Object.hasOwn(Object.prototype, request))
      throw new ProjectStoreError('需求编号不对');
    if (!Number.isFinite(until) || until <= this.now()) throw new ProjectStoreError('提醒时间不对');
    const p = this._ensure(folder);
    p.snoozes[request] = { until, at: this.now(), days: Number(days) || null, title: clean(title, 60) };
    this.save();
    return { id: request, ...p.snoozes[request] };
  }

  // Back now (× on the chip, 「取消先放」): the entry it had, or null when it was not set aside.
  unsnooze(folder, request) {
    const p = this.projects[folder];
    const entry = p && Object.hasOwn(p.snoozes, request) ? p.snoozes[request] : null;
    if (!entry) return null;
    delete p.snoozes[request];
    this.save();
    return { id: request, ...entry };
  }

  // Requests of every project still set aside at this time: folder -> [request id] (what 待你处理 leaves out).
  snoozedNow(at = this.now()) {
    const out = {};
    for (const [folder, p] of Object.entries(this.projects)) {
      const ids = Object.entries(p.snoozes || {}).filter(([, s]) => s.until > at).map(([id]) => id);
      if (ids.length) out[folder] = ids;
    }
    return out;
  }

  // The ones whose day has come, taken off so each is told once: [{ folder, id, title, days, at, until }].
  takeDueSnoozes(at = this.now()) {
    const due = [];
    for (const [folder, p] of Object.entries(this.projects)) {
      for (const [id, s] of Object.entries(p.snoozes || {})) {
        if (s.until > at) continue;
        due.push({ folder, id, ...s });
        delete p.snoozes[id];
      }
    }
    if (due.length) this.save();
    return due;
  }

  upgrade(folder, { goal = null, redlines = null } = {}) {
    const p = this._ensure(folder);
    const firstTime = p.mode !== 'project';
    p.mode = 'project';
    if (!p.upgradedAt) p.upgradedAt = this.now();
    if (typeof goal === 'string' && goal.trim()) p.brief.goal = clean(goal, 300);
    if (typeof redlines === 'string' && redlines.trim()) p.brief.redlines = cleanMultiline(redlines, 2000);
    else if (firstTime && !p.brief.redlines) p.brief.redlines = DEFAULT_REDLINES;
    this.save();
    return { upgraded: true, firstTime, state: this.get(folder) };
  }

  setBrief(folder, brief) {
    if (!brief || typeof brief !== 'object') throw new ProjectStoreError('简报格式不对');
    const p = this._ensure(folder);
    const rawTotal = [brief.goal, brief.verify, brief.redlines, brief.extra]
      .filter(v => typeof v === 'string')
      .reduce((n, v) => n + v.trim().length, 0);
    if (rawTotal > MAX_BRIEF_CHARS) throw new ProjectStoreError('项目简报最多 ' + MAX_BRIEF_CHARS + ' 字，当前 ' + rawTotal + ' 字');
    const next = {
      goal: clean(brief.goal || '', 300),
      verify: cleanMultiline(brief.verify || '', 1000),
      redlines: cleanMultiline(brief.redlines || '', 3000),
      extra: cleanMultiline(brief.extra || '', MAX_BRIEF_CHARS),
    };
    const total = formatBrief(next).length;
    p.brief = next;
    if (total > 0 && p.mode !== 'project') {
      p.mode = 'project';
      p.upgradedAt = p.upgradedAt || this.now();
    }
    this.save();
    return this.get(folder);
  }

  saveMemory(folder, { index = undefined, addDecision = null, removeTopicId = null } = {}) {
    const p = this._ensure(folder);
    let nextIndex = index !== undefined ? String(index) : (p.memory.index || '');
    let nextTopics = [...(p.memory.topics || [])];
    let decided = null;
    if (typeof removeTopicId === 'string' && removeTopicId) {
      nextTopics = nextTopics.filter(t => t.id !== removeTopicId);
    }
    if (typeof addDecision === 'string' && addDecision.trim()) {
      const line = '- ' + clean(addDecision, 200);
      const existing = nextIndex ? nextIndex.split('\n') : [];
      if (!existing.includes(line)) { nextIndex = [...existing, line].join('\n'); decided = line.slice(2); }
    }
    const bounded = enforceMemoryBounds(nextIndex, nextTopics, this.now);
    p.memory = { index: bounded.index, topics: bounded.topics };
    this.save();
    if (decided) this.onDecision?.(folder, decided);   // align.js: the work going on hears of it
    return { ...this.get(folder), compacted: bounded.compacted, archivedTopic: bounded.archivedTopic };
  }

  setPacing(folder, patch) {
    if (!patch || typeof patch !== 'object') throw new ProjectStoreError('协作设置不对');
    const p = this._ensure(folder);
    if ('maxParallel' in patch) {
      if (patch.maxParallel === null || patch.maxParallel === '' || patch.maxParallel === 0) {
        p.pacing.maxParallel = null;
      } else {
        const n = Number(patch.maxParallel);
        if (!Number.isInteger(n) || n < 1 || n > MAX_PARALLEL_CAP) {
          throw new ProjectStoreError('同时运行上限请设为 1 到 ' + MAX_PARALLEL_CAP + ' 之间的整数');
        }
        p.pacing.maxParallel = n;
      }
    }
    if ('notifyMode' in patch) {
      if (!['action_only', 'all', 'quiet'].includes(patch.notifyMode)) throw new ProjectStoreError('提醒方式不对');
      p.pacing.notifyMode = patch.notifyMode;
    }
    if ('proposeFirst' in patch) {
      p.pacing.proposeFirst = patch.proposeFirst === true;
    }
    if ('reportStyle' in patch) {
      if (!['brief', 'detailed'].includes(patch.reportStyle)) throw new ProjectStoreError('汇报风格不对');
      p.pacing.reportStyle = patch.reportStyle;
    }
    if ('coordinatorModel' in patch && patch.coordinatorModel && typeof patch.coordinatorModel === 'object') {
      const cm = patch.coordinatorModel;
      const level = ['fast', 'normal', 'hard'].includes(cm.level) ? cm.level : p.coordinatorModel.level;
      const provider = cm.provider === null || cm.provider === '' ? null : clean(String(cm.provider), 32);
      const model = cm.model === null || cm.model === '' ? null : clean(String(cm.model), 80);
      p.coordinatorModel = { provider, model, level };
    }
    this.save();
    return this.get(folder);
  }

  // A design event already published to the coordinator's scope (design-actions.js), found by its operation's message id.
  pendingDesign(folder, op) {
    return designChat.operation(op) ? this.roomLog.find(folder, designChat.messageId('c', op)) || undefined : undefined;
  }

  appendMessage(folder, entry) {
    const original = designChat.original(folder, entry);
    if (original) return original;
    const p = this._ensure(folder);
    const op = designChat.operation(entry.designOperation);
    const known = op && this.pendingDesign(folder, op);
    if (known) return known;
    const text = cleanMultiline(entry.text || '', entry.role === 'user' ? 20000 : 4000);
    if (!text) return null;
    if (entry.dedupeKey && p.messages.some(m => m.dedupeKey === entry.dedupeKey || m.covers?.includes(entry.dedupeKey))) return null;
    const msg = {
      id: op ? designChat.messageId('c', op) : 'c-' + crypto.randomBytes(6).toString('hex'),
      role: ['user', 'coordinator', 'report'].includes(entry.role) ? entry.role : 'coordinator',
      text,
      at: this.now(),
      ...(entry.kind ? { kind: clean(entry.kind, 32) } : {}),
      ...(entry.ideaRef ? {ideaRef:entry.ideaRef} : {}),
      ...(require('./design-archive').ref(entry.design) ? { design: require('./design-archive').ref(entry.design) } : {}),
      ...(typeof entry.attachmentKey === 'string' && /^chat-[0-9a-f-]{36}$/.test(entry.attachmentKey) ? {attachmentKey: entry.attachmentKey} : {}),
      ...(typeof entry.projectCard === 'string' ? {projectCard: clean(entry.projectCard, 120)} : {}),
      ...(entry.requestId ? { requestId: clean(entry.requestId, 80) } : {}),
      ...(entry.route ? { route: entry.route } : {}),
      ...(entry.halt ? { halt: entry.halt } : {}),
      ...(entry.routeAsk ? { routeAsk: entry.routeAsk, routeFloor: entry.routeFloor || null } : {}),
      ...(entry.action ? (a => a ? { action: a } : {})(require('./assistant-intents').cleanAction(entry.action)) : {}),
      ...(entry.prep ? (x => x ? { prep: x } : {})(require('./assistant-intents').cleanPrep(entry.prep)) : {}),
      ...(entry.githubOffer && /^[A-Za-z0-9._-]{1,100}$/.test(String(entry.githubOffer.name || '')) ? { githubOffer: { name: String(entry.githubOffer.name) } } : {}),
      ...(Array.isArray(entry.suggestions) && entry.suggestions.length ? { suggestions: entry.suggestions } : {}),
      ...((n => n.length ? { needs: n } : {})(require('./pending-cards').cleanCards(entry.needs))),
      ...(Array.isArray(entry.tuningApplied) && entry.tuningApplied.length ? { tuningApplied: entry.tuningApplied } : {}),
      ...(typeof entry.memoryOffer === 'string' && clean(entry.memoryOffer, 200) ? { memoryOffer: clean(entry.memoryOffer, 200) } : {}),
      ...(entry.role === 'coordinator' ? (c => c ? { choice: c } : {})(require('./coordinator-choice').clean(entry.choice, { own: true })) : {}),
      ...(entry.role === 'coordinator' ? (a => a.length ? { across: a } : {})(require('./ask-across').cleanAcross(entry.across)) : {}),
      ...(entry.role === 'coordinator' ? answerParts.keep(entry.body) || {} : {}),
      ...(entry.role === 'coordinator' && Array.isArray(entry.guessed) && entry.guessed.length ? { guessed: entry.guessed.filter(Number.isInteger).slice(0, 20) } : {}),
      ...(entry.dedupeKey ? { dedupeKey: clean(entry.dedupeKey, 120) } : {}),
      ...(cleanLinks(entry.links).length ? { links: cleanLinks(entry.links) } : {}),
      ...(Array.isArray(entry.covers) && entry.covers.length ? { covers: entry.covers.slice(0, 30).map(k => clean(String(k), 120)) } : {}),
    };
    // Persist before trimming the prompt projection. With many protected cards,
    // even the newest ordinary line can fall outside its 60-message budget.
    Object.assign(msg, this.roomLog.append(folder, msg));
    p.messages.push(msg);
    // Rolling self-preserving context: compress oldest messages into rollingSummary when exceeding MAX_MESSAGES.
    if (p.messages.length > MAX_MESSAGES) {
      const protectedSet = protectedIds(p.messages);
      const overflow = p.messages.filter(m => !protectedSet.has(m.id)).slice(0, p.messages.length - MAX_MESSAGES);
      for (const m of overflow) {
        if (m.routeAsk && m.routeAnswered) p.pastRouteChoices[m.routeAsk.message] = m.routeAnswered;
      }
      const removed = new Set(overflow.map(m => m.id));
      p.messages = p.messages.filter(m => !removed.has(m.id));
      const snippets = overflow.map(m => {
        const who = m.role === 'user' ? '用户' : m.role === 'report' ? '进展汇报' : '总管';
        return who + '：' + clean(m.text, 80);
      }).join('；');
      const merged = [p.rollingSummary, snippets].filter(Boolean).join(' | ');
      p.rollingSummary = merged.length > MAX_ROLLING_SUMMARY ? '……' + merged.slice(-(MAX_ROLLING_SUMMARY - 2)) : merged;
    }
    this.save(Boolean(op));
    return msg;
  }

  // A report that came while the person was away: kept (one per request and kind, the newest wins) until they are back. A report
  // already said in the conversation is not kept again; a finished request drops what was kept about its waits.
  holdReport(folder, entry) {
    const p = this._ensure(folder);
    const text = cleanMultiline(entry.text || '', 4000);
    if (!text || !entry.kind) return null;
    if (entry.dedupeKey && p.messages.some(m => m.dedupeKey === entry.dedupeKey || m.covers?.includes(entry.dedupeKey))) return null;
    const requestId = entry.requestId ? clean(entry.requestId, 80) : null;
    const item = { kind: clean(entry.kind, 32), text, at: this.now(),
      ...(requestId ? { requestId } : {}),
      ...(entry.label ? { label: clean(entry.label, 20) } : {}),
      ...(entry.dedupeKey ? { dedupeKey: clean(entry.dedupeKey, 120) } : {}) };
    p.held = p.held.filter(h => !(h.requestId === requestId && (h.kind === item.kind || item.kind === 'finished')));
    p.held.push(item);
    if (p.held.length > MAX_HELD) p.held = p.held.slice(-MAX_HELD);
    this.save();
    return item;
  }

  // 待你处理 already sent as a card in this conversation (card-push.js): null when the project was never looked at.
  cardsPushed(folder) {
    const r = this.projects[folder]?.cardsPushed;
    return r ? { ids: { ...r.ids } } : null;
  }

  setCardsPushed(folder, record) {
    const p = this._ensure(folder);
    const clean = require('./card-push').cleanRecord(record);
    if (JSON.stringify(clean) === JSON.stringify(p.cardsPushed)) return;
    p.cardsPushed = clean;
    this.save();
  }

  heldFolders() {
    return Object.keys(this.projects).filter(f => this.projects[f].held?.length);
  }

  // The kept reports, oldest first; they are gone from the store once taken.
  takeHeld(folder) {
    const p = this.projects[folder];
    if (!p || !p.held.length) return [];
    const held = p.held;
    p.held = [];
    this.save();
    return held;
  }

  routeQuestion(folder, message) {
    const p = this.projects[folder];
    if (!p) return null;
    this._refreshMessages(folder);
    const question = p.messages.find(m => m.kind === 'route-ask' && m.routeAsk?.message === message);
    if (question) return question;
    return Object.hasOwn(p.pastRouteChoices, message) ? { routeAnswered: p.pastRouteChoices[message] } : null;
  }

  setSwarmPending(folder, messageId, entry) {
    const p = this.projects[folder];
    if (!p || typeof messageId !== 'string' || !messageId) return null;
    this._refreshMessages(folder);
    const msg = p.messages.find(m => m.kind === 'route-ask' && m.routeAsk?.message === messageId)
      || p.messages.find(m => m.id === messageId);
    if (!msg) return null;
    if (entry === null) {
      if (msg.swarmPending) {
        delete msg.swarmPending;
        this.save();
      }
      return null;
    }
    const n = Number(entry?.n);
    if (!Number.isInteger(n) || n < 2 || n > 6) return null;
    const note = typeof entry?.note === 'string' && entry.note.trim() ? clean(entry.note, 120) : null;
    const at = Number.isFinite(entry?.at) ? entry.at : this.now();
    msg.swarmPending = { n, ...(note ? { note } : {}), at };
    this.save();
    return { ...msg.swarmPending };
  }

  takeSwarmPending(folder, messageIds, { clear = true } = {}) {
    const p = this.projects[folder];
    if (!p) return null;
    this._refreshMessages(folder);
    const ids = new Set((Array.isArray(messageIds) ? messageIds : [messageIds]).filter(x => typeof x === 'string' && x));
    if (!ids.size) return null;
    const msg = p.messages.find(m => m.swarmPending && (ids.has(m.id) || (m.routeAsk?.message && ids.has(m.routeAsk.message))));
    if (!msg) return null;
    const found = { ...msg.swarmPending };
    if (clear) {
      delete msg.swarmPending;
      this.save();
    }
    return found;
  }

  // An offer the assistant made (拆楼, 托管调高, which floor to add) was answered by its button: the button goes, the words stay.
  markAction(folder, messageId, done) {
    const msg = this._ensure(folder).messages.find(m => m.id === messageId && m.action);
    if (!msg) return null;
    msg.action = { ...msg.action, done: clean(String(done || '已办好'), 80) };
    this.save();
    return msg;
  }

  markPrep(folder, messageId, done) {
    const msg = this._ensure(folder).messages.find(m => m.id === messageId && m.prep);
    if (!msg) return null;
    msg.prep = { ...msg.prep, done: clean(String(done || '准备好了'), 200) };
    this.save();
    return msg;
  }

  skipRouteQuestions(folder) {
    const pending = this._ensure(folder).messages.filter(m => m.kind === 'route-ask' && !m.routeAnswered && !m.creatingRequest);
    for (const msg of pending) msg.routeAnswered = 'skipped';
    if (!pending.length) return;
    try { this.save(true); }
    catch (error) { for (const msg of pending) delete msg.routeAnswered; throw error; }
  }

  attachSupplement(folder, request, source) {
    const p = this._ensure(folder);
    const notes = p.supplements[request] ||= [];
    const fresh = !notes.some(n => n.id === source.id) && !stopWords.onlyStop(source.text);   // 「停下」 is done (stop-work.js), never kept as something to build
    if (fresh) notes.push({ id: source.id, text: source.text });
    const ask = this.routeQuestion(folder, source.id);
    if (ask) ask.routeAnswered = 'add';
    try { this.save(true); }
    catch (error) {
      if (fresh) notes.pop();
      if (ask) delete ask.routeAnswered;
      throw error;
    }
  }

  // A request sent to 小改动快车道 when it was written down (main.js laneFor); kept for the last 200 such requests.
  setFastLane(folder, request) {
    if (typeof request !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(request)) return;
    const p = this._ensure(folder);
    p.fastLanes[request] = true;
    const ids = Object.keys(p.fastLanes);
    for (const old of ids.slice(0, Math.max(0, ids.length - 200))) delete p.fastLanes[old];
    try { this.save(true); } catch { delete p.fastLanes[request]; }
  }
  fastLane(folder, request) {
    return this.projects[folder]?.fastLanes?.[request] === true;
  }

  // forAI: goes into a prompt. The work only runs when nobody holds it, so a 「停下」 kept among the notes (2026-12-24: every later run
  // answered 「已暂停」 to it) no longer counts, and the AI is told so.
  supplementContext(folder, request, { forAI = false } = {}) {
    const notes = (this.projects[folder]?.supplements?.[request] || []).filter(n => !stopWords.onlyStop(n.text));
    const text = notes.map(n => n.text).join('\n');
    return notes.length ? '\n\n用户补充：\n' + text + (forAI ? stopWords.goOnNote(text) : '') : '';
  }

  markSuggestionsLaunched(folder, messageId, requests) {
    const p = this._ensure(folder);
    const msg = p.messages.find(m => m.id === messageId);
    if (!msg || !Array.isArray(msg.suggestions)) return [];
    // Overlapping IPC calls may both have read this card before either submission finished.
    const added = requests.filter(({ index }) => {
      const s = msg.suggestions[index];
      return s && !(s.launched && s.requestId);
    });
    for (const { index, id } of added) {
      msg.suggestions[index] = { ...msg.suggestions[index], launched: true, requestId: id };
    }
    if (added.length) this.save();
    return added;
  }

  // 写代码 AI 发现的「范围外」建议（request-scope.js）：同一条需求的合进总管对话里最近那张还没勾完的卡片，同一句不重复；
  // 卡片满了或已全部勾过，另起一张。返回这张卡片（没有新内容时返回 null）。
  addScopeSuggestions(folder, request, title, suggestions, { maxCard = 5, cardText = (t, n) => t + '：' + n } = {}) {
    const p = this._ensure(folder);
    const fresh = (Array.isArray(suggestions) ? suggestions : []).filter(s => s && typeof s.text === 'string' && s.text.trim());
    if (!fresh.length) return null;
    const known = new Set(p.messages.filter(m => m.kind === 'scope-propose' && m.requestId === request)
      .flatMap(m => m.suggestions || []).map(s => s.text.trim().toLowerCase()));
    const adding = fresh.filter(s => {
      const key = s.text.trim().toLowerCase();
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
    if (!adding.length) return null;
    const last = [...p.messages].reverse().find(m => m.kind === 'scope-propose' && m.requestId === request);
    const open = last && last.suggestions.some(s => !s.launched) && last.suggestions.length + adding.length <= maxCard;
    if (open) {
      last.suggestions.push(...adding);
      last.text = cardText(title, last.suggestions.length);
      last.at = this.now();
      p.messages = [...p.messages.filter(m => m !== last), last];   // 有新内容的卡片挪到最下面，人回来一眼看到
      this.save();
      return last;
    }
    return this.appendMessage(folder, { role: 'coordinator', kind: 'scope-propose', requestId: request,
      text: cardText(title, adding.length), suggestions: adding.slice(0, maxCard) });
  }

  // 「记住」pressed under a coordinator reply: what the AI offered to remember (memoryOffer) becomes a project decision, once.
  // Gives the decision kept, or null when there is nothing (left) to keep.
  keepOffer(folder, messageId) {
    const p = this._ensure(folder);
    const m = p.messages.find(x => x.id === messageId && x.role === 'coordinator');
    if (!m || !m.memoryOffer || m.memoryKept) return null;
    this.saveMemory(folder, { addDecision: m.memoryOffer });
    m.memoryKept = true;
    this.save();
    return m.memoryOffer;
  }

  // An option picked on the coordinator's choice card (coordinator-choice.js): the card keeps its tick, once.
  answerChoice(folder, messageId, index) {
    const p = this._ensure(folder);
    const m = p.messages.find(x => x.id === messageId && x.role === 'coordinator');
    if (!m || !m.choice || Number.isInteger(m.choiceAnswered) || !Number.isInteger(index) || !m.choice.options[index]) return false;
    m.choiceAnswered = index;
    this.save();
    return true;
  }

  // Concise lines for local_planner.py preferences injection (each <= 190 chars, total compact).
  planningLines(folder, maxLines = 4) {
    const p = this.projects[folder];
    if (!p) return [];
    const out = [];
    if (p.brief.goal) out.push('项目目标：' + clean(p.brief.goal, 160));
    if (p.brief.verify) out.push('完工自检：' + clean(p.brief.verify, 160));
    if (p.brief.redlines) out.push('项目红线：' + clean(p.brief.redlines, 160));
    if (p.memory.index) {
      const memLine = p.memory.index.split('\n').map(l => l.replace(/^[-*\s]+/, '').trim()).filter(l => l && !l.startsWith('[归档主题:')).slice(-2).join('；');
      if (memLine) out.push('项目决策：' + clean(memLine, 160));
    }
    return out.slice(0, maxLines);
  }

  // Standing brief + matched topic memory for worker.js write steps.
  workerBrief(folder, query = '') {
    const p = this.projects[folder];
    if (!p) return '';
    const parts = [];
    const briefText = formatBrief(p.brief);
    if (briefText) parts.push('项目常驻简报（请严格遵守）：\n' + briefText.slice(0, 3000));
    if (p.memory.index) {
      const tail = p.memory.index.split('\n').slice(-20).join('\n');
      parts.push('项目已拍板决策与记忆（MEMORY.md 摘要）：\n' + tail);
    }
    const matched = matchTopics(p.memory.topics, query, 2);
    if (matched.length) {
      parts.push('按需匹配的历史项目记忆主题：\n' + matched.map(t => `【${t.title}】\n${t.content.slice(0, 800)}`).join('\n\n'));
    }
    return parts.length ? '\n\n' + parts.join('\n\n') : '';
  }

  // Rolling bounded context for the Project Coordinator AI (never overflows context window).
  buildRollingContext(folder, { query = '', overview = null, rules = [], projectFiles = [], gotchas = [], floors = [] } = {}) {
    const p = this.get(folder);
    const sections = [];
    const briefText = formatBrief(p.brief);
    if (briefText) sections.push('【项目常驻简报】\n' + briefText.slice(0, 4000));
    if (p.memory.index) sections.push('【项目记忆索引 MEMORY.md】\n' + p.memory.index);
    const matched = matchTopics(p.memory.topics, query, 2);
    if (matched.length) {
      sections.push('【按需加载的历史记忆主题】\n' + matched.map(t => `- ${t.title}：${t.content.slice(0, 1000)}`).join('\n'));
    }
    const gotchaTexts = (Array.isArray(gotchas) ? gotchas : [])
      .map(g => (typeof g === 'string' ? g : g && g.text ? g.text : ''))
      .map(t => clean(t, 200))
      .filter(Boolean)
      .slice(0, 6);
    if (gotchaTexts.length) {
      sections.push('【本项目已验证避坑经验】\n' + gotchaTexts.map(t => '- ' + t).join('\n'));
    }
    const pacingLines = [
      p.pacing.maxParallel ? `同时运行模块上限：${p.pacing.maxParallel}` : '同时运行模块上限：默认不限',
      '提醒策略：' + ({ action_only: '仅在需要用户介入/出错/有新结论时提醒', all: '关键节点都提醒', quiet: '静默不弹窗' }[p.pacing.notifyMode]),
      '派活策略：' + (p.pacing.proposeFirst ? '先列出建议任务清单，等用户勾选确认后再开工' : '单条清晰任务可直接创建，复杂/多条需求先列建议清单'),
      '汇报风格：' + (p.pacing.reportStyle === 'detailed' ? '详细汇报' : '简短汇报'),
    ];
    if (rules.length) pacingLines.push('团队长期规矩：' + rules.slice(0, 8).join('；'));
    sections.push('【当前协作习惯】\n' + pacingLines.map(l => '- ' + l).join('\n'));

    if (overview && overview.buckets) {
      const b = overview.buckets;
      const fmt = (label, arr) => arr.length
        ? `${label}（${arr.length}）：` + arr.slice(0, 6).map(x => `[${x.id}] ${clean(x.text, 50)}（${x.badge}）`).join('；')
        : null;
      const lines = [
        fmt('等你拍板/卡住', b.waiting || []),
        fmt('做好待验收试玩', b.review || []),
        fmt('后台推进中', b.working || []),
        fmt('已完成', (b.done || []).slice(0, 4)),
      ].filter(Boolean);
      if (lines.length) sections.push('【项目任务总览（只含摘要）】\n' + lines.join('\n'));
    }

    const activeFloors = (Array.isArray(floors) ? floors : [])
      .filter(f => f && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length);
    if (activeFloors.length) {
      const oneLine = (t, n) => clean(String(t == null ? '' : t).replace(/\s+/g, ' '), n);
      const stateWord = st => ({ done: '已完成', doing: '在做', wait: '等用户', stuck: '卡住', todo: '未开始' }[st] || st);
      const rankFloor = f => (f.steps.steps.some(s => ['doing', 'wait', 'stuck'].includes(s.state)) ? 0 : f.state === 'done' ? 2 : 1);
      const sorted = [...activeFloors].sort((a, b) => rankFloor(a) - rankFloor(b)).slice(0, 8);
      const floorLines = sorted.flatMap(f => {
        const list = f.steps.steps;
        const id = oneLine(f.id || '', 80);
        const req = oneLine(f.steps.request || '', 80);
        const tag = id ? `[floor=${id}${req ? ' request=' + req : ''}]` : (req ? `[request=${req}]` : '');
        const name = oneLine(f.name || '楼层', 30);
        const cur = list.find(s => ['doing', 'wait', 'stuck'].includes(s.state))
          || list.find(s => s.state !== 'done')
          || [...list].reverse().find(s => s.live?.basis)
          || list.at(-1);
        const parts = [];
        if (cur) parts.push(`${oneLine(cur.name, 60)}（${stateWord(cur.state)}）`);
        if (cur?.live) {
          const sub = oneLine(cur.live.step || '', 80);
          if (sub) parts.push('当前子步：' + sub);
          const who = oneLine(cur.live.who || cur.who || '', 40);
          if (who) parts.push('负责：' + who);
          const action = oneLine(cur.live.action || '', 80);
          if (action && action !== sub) parts.push('实时动作：' + action);
          const basis = oneLine(cur.live.basis || '', 240);
          if (basis) parts.push(/^依据[：:]/.test(basis) ? basis : '依据：' + basis);
        } else if (cur?.who) {
          const who = oneLine(cur.who, 40);
          if (who) parts.push('负责：' + who);
        }
        const extraDoing = list.filter(s => s !== cur && s.state === 'doing').length;
        if (extraDoing) parts.push(`另有 ${extraDoing} 步并行进行中`);
        // the other tasks of this floor that go on next to it: each has a card of its own
        const beside = (f.rooms || []).filter(r => r.id && r.id !== f.steps.request && (r.running || r.fetching || r.retrying)).slice(0, 4)
          .map(r => `- [floor=${id} request=${oneLine(r.id, 80)}] ${name}里同时在做「${oneLine(r.text, 40)}」：${oneLine(r.words || '在做', 60)}`);
        return [`- ${tag ? tag + ' ' : ''}${name}：${parts.join(' | ')}`, ...beside];
      });
      floorLines.push('提示：某层的真实进度可以画成一张过程卡，放不放由你判断。用 :::steps 汇报某层进度时，标题行请写 `:::steps <标题> floor=<楼层id> request=<任务id>`（照上面对应楼层的 floor 和 request 填写；无 request 时只写 floor），卡片会自动实时更新。');
      sections.push('【各楼层当前步骤与实时判断】\n' + floorLines.join('\n'));
    }

    if (projectFiles.length) {
      sections.push('【项目目录文件概览】\n' + projectFiles.slice(0, 40).join(', '));
    }

    if (p.rollingSummary) {
      sections.push('【更早对话的滚动摘要】\n' + p.rollingSummary);
    }
    // Enough of the recent conversation that the coordinator remembers what it just said and asked (2026-12-11: replies cut at
    // 300 characters made it lose its own last answer and ask again).
    const recent = this.roomLog.recent(folder, { to: null, limit: MAX_MESSAGES });
    const recentChat = recent.filter(m => m.role !== 'report').slice(-20);
    const recentReports = recent.filter(m => m.role === 'report').slice(-8);
    if (recentReports.length) {
      sections.push('【近期工人汇报】\n' + recentReports.map(m => '- ' + clean(m.text, 160)).join('\n'));
    }
    if (recentChat.length) {
      sections.push('【近期项目总管对话】\n' + recentChat.map(m => (m.role === 'user' ? '用户：' + clean(m.text, 500) : '总管：' + clean(m.text, 800))).join('\n'));
    }
    return sections.join('\n\n');
  }

  save(required = true) {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      this.roomLog.preserveLegacy();
      for (const [folder, previous] of this.messageSnapshots) {
        const rows = this.projects[folder]?.messages;
        if (!rows) continue;
        for (const m of rows) if (m.routeAsk && m.routeAnswered)
          this.projects[folder].pastRouteChoices[m.routeAsk.message] = m.routeAnswered;
        this.roomLog.reconcile(folder, rows, previous);
        this.messageSnapshots.set(folder, structuredClone(rows));
      }
      // v1 keeps the exact legacy conversation for downgrade. No new messages are
      // mirrored here. Removal needs an explicitly announced future migration.
      const disk = Object.fromEntries(Object.entries(this.projects).map(([folder, p]) =>
        [folder, { ...p, messages: this.legacyMessages.get(folder) || [] }]));
      writeStateJson(this.file, disk, 2);
    } catch { if (required) throw new ProjectStoreError('这次选择还没能保存，请稍后再试'); }
  }
}

// The 「直达」 buttons under a report: which request each opens and what the button says.
function cleanLinks(links) {
  return (Array.isArray(links) ? links : [])
    .filter(l => l && typeof l.requestId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(l.requestId))
    .slice(0, 8).map(l => ({ requestId: l.requestId, label: clean(l.label || '查看这条任务', 20) }));
}

function load(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { raw = {}; }
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [folder, entry] of Object.entries(raw)) {
    if (typeof folder !== 'string' || !entry || typeof entry !== 'object') continue;
    const base = defaultProject();
    base.mode = entry.mode === 'project' ? 'project' : 'simple';
    base.upgradedAt = Number(entry.upgradedAt) || null;
    if (entry.brief && typeof entry.brief === 'object') {
      base.brief = {
        goal: clean(entry.brief.goal || '', 300),
        verify: cleanMultiline(entry.brief.verify || '', 1000),
        redlines: cleanMultiline(entry.brief.redlines || '', 3000),
        extra: cleanMultiline(entry.brief.extra || '', MAX_BRIEF_CHARS),
      };
    }
    if (entry.memory && typeof entry.memory === 'object') {
      const bounded = enforceMemoryBounds(entry.memory.index || '', entry.memory.topics || []);
      base.memory = { index: bounded.index, topics: bounded.topics };
    }
    if (entry.professional) {
      base.professional.enabled = entry.professional.enabled === true;
      base.professional.asked = entry.professional.asked === true;
      base.professional.pending = entry.professional.pending === true;
      for (const [id, value] of Object.entries(entry.professional.floors || {}))
        if (/^f-[a-z0-9-]{1,80}$/i.test(id) && typeof value === 'boolean') base.professional.floors[id] = value;
    }
    if (entry.pacing && typeof entry.pacing === 'object') {
      const mp = Number(entry.pacing.maxParallel);
      base.pacing.maxParallel = Number.isInteger(mp) && mp >= 1 && mp <= MAX_PARALLEL_CAP ? mp : null;
      if (['action_only', 'all', 'quiet'].includes(entry.pacing.notifyMode)) base.pacing.notifyMode = entry.pacing.notifyMode;
      base.pacing.proposeFirst = entry.pacing.proposeFirst === true;
      if (['brief', 'detailed'].includes(entry.pacing.reportStyle)) base.pacing.reportStyle = entry.pacing.reportStyle;
    }
    if (entry.coordinatorModel && typeof entry.coordinatorModel === 'object') {
      const cm = entry.coordinatorModel;
      base.coordinatorModel = {
        provider: typeof cm.provider === 'string' && cm.provider ? clean(cm.provider, 32) : null,
        model: typeof cm.model === 'string' && cm.model ? clean(cm.model, 80) : null,
        level: ['fast', 'normal', 'hard'].includes(cm.level) ? cm.level : 'fast',
      };
    }
    for (const [id, choice] of Object.entries(entry.pastRouteChoices || {})) {
      if (/^c-[0-9a-f]{12}$/.test(id) && ['add', 'new', 'skipped'].includes(choice)) base.pastRouteChoices[id] = choice;
    }
    if (entry.supplements && typeof entry.supplements === 'object') {
      for (const [id, notes] of Object.entries(entry.supplements)) {
        if (Array.isArray(notes) && /^[a-z0-9-]{1,80}$/i.test(id) && !Object.hasOwn(Object.prototype, id))
          base.supplements[id] = notes.filter(n => n && typeof n.id === 'string' && typeof n.text === 'string');
      }
    }
    for (const [id, on] of Object.entries(entry.fastLanes || {})) {
      if (on === true && /^[a-z0-9-]{1,80}$/i.test(id) && !Object.hasOwn(Object.prototype, id)) base.fastLanes[id] = true;
    }
    for (const [id, sn] of Object.entries(entry.snoozes || {})) {
      if (!sn || !Number.isFinite(sn.until) || !/^[a-z0-9][\w-]{0,79}$/i.test(id) || Object.hasOwn(Object.prototype, id)) continue;
      base.snoozes[id] = { until: sn.until, at: Number(sn.at) || null, days: Number(sn.days) || null, title: clean(sn.title || '', 60) };
    }
    base.rollingSummary = clean(entry.rollingSummary || '', MAX_ROLLING_SUMMARY);
    base.held = (Array.isArray(entry.held) ? entry.held : [])
      .filter(h => h && typeof h.text === 'string' && typeof h.kind === 'string')
      .slice(-MAX_HELD);
    base.cardsPushed = require('./card-push').cleanRecord(entry.cardsPushed);
    base.messages = (Array.isArray(entry.messages) ? entry.messages : [])
      .filter(m => m && typeof m.text === 'string' && typeof m.id === 'string')
      .slice(-MAX_MESSAGES);
    out[folder] = base;
  }
  return out;
}

module.exports = {
  ProjectStore,
  ProjectStoreError,
  enforceMemoryBounds,
  matchTopics,
  formatBrief,
  MAX_BRIEF_CHARS,
  MAX_MEMORY_LINES,
  MAX_MEMORY_BYTES,
  MAX_PARALLEL_CAP,
  DEFAULT_REDLINES,
};
