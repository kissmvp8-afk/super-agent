'use strict';
const { writeStateJson } = require('./state-json');
// What the user has approved, and what the app may therefore do without asking again (docs/desktop-flow.md, 授权).
//
//   start approvals   one per "开工" the user confirmed in a native dialog, for the scope they picked there:
//                       hours    2 hours (the app asks again after that, as before);
//                       request  until this request is finished;
//                       project  every request of this project folder for 7 days;
//                       routine  例行授权: the requests one routine floor opens by itself at its time (routine-work.js), until the
//                                person revokes it or the routine's words change. Only ever delivered as a pull request.
//                     Within a request or project approval, continuing after a stop (or after the app was closed) asks nothing.
//   habits            every native question the app asks is recorded (category, project, yes or no; never the request's words or the
//                     AI's). A category that may be learned, approved LEARN_AFTER times in a row in the same project, becomes a rule:
//                     next time the app goes ahead and says so. A "no" resets the count and ends that rule. A rule unused for
//                     RULE_IDLE_DAYS ends by itself.
//   red lines         RED categories are asked every single time: no rule, no scope and no habit ever covers them.
//   quota throttle    a provider whose quota is below half runs one step at a time (main.js); the user may lift that until the quota
//                     window resets. Kept here so it lasts across restarts.
//
// Only the main process writes this file, and only after a native dialog the person answered (or a revocation, which only ever takes
// permission away). The page reads it through list() and may revoke; it can never add.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const HOURS_MS = 2 * HOUR;
const PROJECT_MS = 7 * DAY;
const LEARN_AFTER = 3;
const RULE_IDLE_DAYS = 30;
const LOG_MAX = 200;

// Always asked, every time (the user's own list, 2026-11-23).
const RED = Object.freeze({
  delete: '删除文件',
  outside: '写入项目以外的位置',
  paid: '联网付费（花钱、买东西、付费接口）',
  secrets: '碰账号和密钥',
  irreversible: '合并、发布这类撤不回的动作',
});

// Asked until the user's habit is clear, then allowed by itself.
const LEARNABLE = Object.freeze({
  apply: '把做好的东西放进项目文件夹（只新增和修改，原文件先备份）',
  deps: 'AI 在工作副本里安装依赖、下载免费的包',
  network: 'AI 在工作副本里联网查资料、下载文件',
  commands: 'AI 在工作副本里运行其他命令',
});

const KINDS = Object.freeze({ hours: '先做 2 小时', request: '这条需求做完为止', project: '这个项目 7 天内',
  routine: '例行任务（到点开工，只开合并请求）' });

function redline(name) { return Object.hasOwn(RED, name); }
function remoteAllowed(name) { return Object.hasOwn(LEARNABLE, name) && !redline(name); }

function category(name) {
  if (!Object.prototype.hasOwnProperty.call(RED, name) && !Object.prototype.hasOwnProperty.call(LEARNABLE, name)) {
    throw new Error('unknown category');
  }
  return name;
}

const id = prefix => prefix + '-' + crypto.randomBytes(8).toString('hex');
const isText = (v, max = 1000) => typeof v === 'string' && v.length > 0 && v.length <= max;

class PermitStore {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.data = this.read();
  }

  read() {
    const empty = { permits: [], rules: [], streaks: {}, log: [], lifts: {}, resume: [] };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!raw || typeof raw !== 'object') return empty;
      return {
        permits: Array.isArray(raw.permits) ? raw.permits.filter(p => p && KINDS[p.kind] && isText(p.folder) && isText(p.id, 40)) : [],
        rules: Array.isArray(raw.rules) ? raw.rules.filter(r => r && LEARNABLE[r.category] && isText(r.id, 40)) : [],
        streaks: raw.streaks && typeof raw.streaks === 'object' ? raw.streaks : {},
        log: Array.isArray(raw.log) ? raw.log.slice(-LOG_MAX) : [],
        lifts: raw.lifts && typeof raw.lifts === 'object' ? raw.lifts : {},
        resume: Array.isArray(raw.resume) ? raw.resume : [],
      };
    } catch {
      return empty;
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, this.data, 1);
  }

  // ---- start approvals --------------------------------------------------------------------------------------------------------
  live(p, now = this.now()) {
    return !p.endedAt && (p.until === null || p.until > now);
  }

  // A new approval the user just confirmed. Returns it ({id, kind, folder, request, createdAt, until}); until is null for "until the
  // request is finished".
  grant(kind, folder, request) {
    if (!KINDS[kind] || kind === 'routine' || !isText(folder) || !isText(request, 200)) throw new Error('refused');
    const now = this.now();
    const permit = { id: id('p'), kind, folder, request: kind === 'project' ? null : request, firstRequest: request, createdAt: now,
      until: kind === 'hours' ? now + HOURS_MS : kind === 'project' ? now + PROJECT_MS : null, endedAt: null, endReason: null };
    this.data.permits.push(permit);
    this.data.permits = this.data.permits.filter(p => this.live(p, now) || now - (p.endedAt || p.until || now) < 30 * DAY).slice(-100);
    this.note({ category: 'start', folder, request, decision: 'approved', words: '开工：' + KINDS[kind] });
    this.save();
    return permit;
  }

  // The approval that lets this request go on without asking: its own "until finished", or its project's 7 days. The 2-hour kind
  // never does (it was "ask me again").
  covering(folder, request) {
    const now = this.now();
    return this.data.permits.find(p => this.live(p, now) && ((p.kind === 'request' && p.request === request && p.folder === folder)
      || (p.kind === 'project' && p.folder === folder)
      || (p.kind === 'routine' && p.folder === folder && Array.isArray(p.requests) && p.requests.includes(request)))) || null;
  }

  // 例行授权: the person approved, in a native dialog, what one routine floor may start by itself (task: routine-work.taskKey of its
  // words). A new one for the same floor replaces the old one.
  grantRoutine(folder, floor, task, goal) {
    if (!isText(folder) || !isText(floor, 100) || !isText(task, 100)) throw new Error('refused');
    const now = this.now();
    for (const p of this.data.permits) {
      if (p.kind === 'routine' && p.folder === folder && p.floor === floor && !p.endedAt) { p.endedAt = now; p.endReason = 'replaced'; }
    }
    const permit = { id: id('p'), kind: 'routine', folder, request: null, firstRequest: null, floor, task,
      goal: String(goal || '').slice(0, 200), requests: [], createdAt: now, until: null, endedAt: null, endReason: null };
    this.data.permits.push(permit);
    this.note({ category: 'start', folder, request: null, decision: 'approved', words: '例行授权：' + permit.goal });
    this.save();
    return permit;
  }

  routineFor(folder, floor) {
    const now = this.now();
    return this.data.permits.find(p => p.kind === 'routine' && p.folder === folder && p.floor === floor && this.live(p, now)) || null;
  }

  // A request the routine opened under its approval: continuing it later asks nothing either.
  adopt(permitId, request) {
    const p = this.data.permits.find(x => x.id === permitId && x.kind === 'routine');
    if (!p || !this.live(p) || !isText(request, 200)) throw new Error('refused');
    p.requests = [...(Array.isArray(p.requests) ? p.requests : []), request].slice(-50);
    this.note({ category: 'start', folder: p.folder, request, decision: 'auto', words: '例行任务按时开工（在例行授权范围内）' });
    this.save();
    return p;
  }

  // What the work ledger is told for a grant under this approval (its SCOPES have no 'routine': one routine request lasts until it is
  // finished, like 'request').
  static ledger(permit, now = Date.now()) {
    if (permit.kind === 'project') return { scope: 'project', seconds: PermitStore.seconds(permit, now) };
    return { scope: permit.kind === 'routine' ? 'request' : permit.kind };
  }

  // How many seconds the work ledger's grant may last under this approval (the ledger caps it again).
  static seconds(permit, now = Date.now()) {
    if (permit.kind === 'project') return Math.max(60, Math.floor((permit.until - now) / 1000));
    return null;
  }

  // The request is finished: its "until finished" approval ends with it.
  finished(request) {
    let changed = false;
    for (const p of this.data.permits) {
      if (p.kind === 'request' && p.request === request && !p.endedAt) { p.endedAt = this.now(); p.endReason = 'finished'; changed = true; }
    }
    if (changed) this.save();
  }

  // Taking an approval back (the page may do this). Returns the permit, so the caller can stop what it covered.
  revoke(permitId) {
    const p = this.data.permits.find(x => x.id === permitId);
    if (!p || p.endedAt) return null;
    p.endedAt = this.now();
    p.endReason = 'revoked';
    this.note({ category: 'start', folder: p.folder, request: p.request, decision: 'revoked', words: '撤销批准：' + KINDS[p.kind] });
    this.save();
    return p;
  }

  // ---- habits -----------------------------------------------------------------------------------------------------------------
  streakKey(cat, folder) { return cat + '|' + folder; }

  liveRules(now = this.now()) {
    const before = this.data.rules.length;
    this.data.rules = this.data.rules.filter(r => now - (r.lastUsedAt || r.createdAt) < RULE_IDLE_DAYS * DAY);
    if (this.data.rules.length !== before) this.save();
    return this.data.rules;
  }

  // 'ask' or the rule that lets it go ahead. A red line is always 'ask'.
  decide(cat, folder) {
    category(cat);
    if (RED[cat]) return { ask: true, red: true };
    const rule = this.liveRules().find(r => r.category === cat && (r.folder === null || r.folder === folder));
    return rule ? { ask: false, rule } : { ask: true, red: false };
  }

  // The app went ahead under a rule: counted and logged.
  used(rule, folder, request, words) {
    const r = this.data.rules.find(x => x.id === rule.id);
    if (r) { r.lastUsedAt = this.now(); r.uses = (r.uses || 0) + 1; }
    this.note({ category: rule.category, folder, request, decision: 'auto', words });
    this.save();
  }

  // The user answered a native question. Returns {learned: the new rule} when this made a habit clear.
  record(cat, folder, request, approved, words, via = 'page') {
    if (via === 'phone' || via === 'feishu') {
      category(cat);
      if ((via === 'feishu' && !remoteAllowed(cat)) || !isText(folder)) throw new Error('请在电脑或手机上确认');
      // A remote answer covers only this prompt. It cannot create a standing permission.
      this.note({ category: cat, folder, request, decision: approved ? 'approved' : 'denied', words, via });
      this.save();
      return { learned: null };
    }
    category(cat);
    if (!isText(folder)) throw new Error('refused');
    const key = this.streakKey(cat, folder);
    let learned = null;
    if (RED[cat]) {
      this.note({ category: cat, folder, request, decision: approved ? 'approved' : 'denied', words });
    } else if (approved) {
      const count = (this.data.streaks[key] || 0) + 1;
      this.data.streaks[key] = count;
      if (count >= LEARN_AFTER && !this.liveRules().some(r => r.category === cat && (r.folder === null || r.folder === folder))) {
        learned = { id: id('r'), category: cat, folder, source: 'learned', createdAt: this.now(), lastUsedAt: null, uses: 0 };
        this.data.rules.push(learned);
      }
      this.note({ category: cat, folder, request, decision: 'approved', words });
    } else {
      delete this.data.streaks[key];
      this.data.rules = this.data.rules.filter(r => !(r.category === cat && r.folder === folder));
      this.note({ category: cat, folder, request, decision: 'denied', words });
    }
    this.save();
    return { learned };
  }

  // A rule for every project (the main process asks the person first, in a native dialog).
  widen(ruleId) {
    const r = this.data.rules.find(x => x.id === ruleId);
    if (!r) return null;
    r.folder = null;
    this.note({ category: r.category, folder: null, request: null, decision: 'approved', words: '规则改为所有项目：' + LEARNABLE[r.category] });
    this.save();
    return r;
  }

  revokeRule(ruleId) {
    const r = this.data.rules.find(x => x.id === ruleId);
    if (!r) return null;
    this.data.rules = this.data.rules.filter(x => x.id !== ruleId);
    for (const key of Object.keys(this.data.streaks)) if (key.startsWith(r.category + '|') && (r.folder === null || key.endsWith('|' + r.folder))) delete this.data.streaks[key];
    this.note({ category: r.category, folder: r.folder, request: null, decision: 'revoked', words: '撤销自动放行：' + LEARNABLE[r.category] });
    this.save();
    return r;
  }

  // ---- the quota throttle --------------------------------------------------------------------------------------------------------
  lifted(provider) {
    const until = this.data.lifts[provider];
    return typeof until === 'number' && until > this.now();
  }

  lift(provider, until) {
    if (!isText(provider, 40) || typeof until !== 'number' || !Number.isFinite(until)) throw new Error('refused');
    this.data.lifts[provider] = Math.min(until, this.now() + 7 * DAY);
    this.note({ category: 'throttle', folder: null, request: null, decision: 'approved', words: '解除限流：' + provider });
    this.save();
  }

  unlift(provider) {
    if (!(provider in this.data.lifts)) return;
    delete this.data.lifts[provider];
    this.note({ category: 'throttle', folder: null, request: null, decision: 'revoked', words: '恢复限流：' + provider });
    this.save();
  }

  // ---- going on after a restart ------------------------------------------------------------------------------------------------
  resumeLater(list) {
    this.data.resume = (Array.isArray(list) ? list : []).filter(r => r && isText(r.folder) && isText(r.request, 200)).slice(0, 20);
    this.save();
  }

  takeResume() {
    const list = Array.isArray(this.data.resume) ? this.data.resume : [];
    if (list.length) { this.data.resume = []; this.save(); }
    return list;
  }

  // ---- the record -----------------------------------------------------------------------------------------------------------
  note({ category: cat, folder, request, decision, words, via }) {
    this.data.log.push({ at: this.now(), ...(via ? { via } : {}), category: cat, folder: folder || null, request: request || null, decision,
      words: String(words || '').slice(0, 200) });
    if (this.data.log.length > LOG_MAX) this.data.log = this.data.log.slice(-LOG_MAX);
  }

  // Everything the "授权记录" page shows.
  list() {
    const now = this.now();
    return {
      permits: this.data.permits.filter(p => this.live(p, now)).map(p => ({ ...p, words: KINDS[p.kind] })).reverse(),
      rules: this.liveRules(now).map(r => ({ ...r, words: LEARNABLE[r.category] })),
      red: Object.entries(RED).map(([key, words]) => ({ category: key, words })),
      learnable: Object.entries(LEARNABLE).map(([key, words]) => ({
        category: key, words, streaks: Object.entries(this.data.streaks).filter(([k]) => k.startsWith(key + '|')).length,
        count: Math.max(0, ...Object.entries(this.data.streaks).filter(([k]) => k.startsWith(key + '|')).map(([, n]) => n)) })),
      log: [...this.data.log].reverse(),
      lifts: Object.entries(this.data.lifts).filter(([, until]) => until > now).map(([provider, until]) => ({ provider, until })),
      learnAfter: LEARN_AFTER,
    };
  }
}

module.exports = { redline, remoteAllowed, PermitStore, RED, LEARNABLE, KINDS, LEARN_AFTER, RULE_IDLE_DAYS, HOURS_MS, PROJECT_MS };
