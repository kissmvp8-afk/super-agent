'use strict';
// The phone link (docs/mobile.md): the phone is a remote control for this computer. The AIs keep running here; the phone sends a
// request in plain words, follows the progress, confirms an outline, accepts or redoes a module and stops the work.
//
// A small HTTP server on the local network serves the phone's page (src/mobile/) and a narrow JSON API. Rules:
//   * pairing: the computer shows a QR code with a one-time code (5 minutes, one use). The phone trades it for its own token;
//     only the token's SHA-256 is kept (phones.json). Every API call needs the token. A phone can be forgotten on the computer.
//   * only the local network: callers outside private / link-local addresses are refused, and the Host header must be an IP
//     address (no DNS rebinding through a name).
//   * only a fixed list of actions, each argument checked here and again by the app (actions passed in by main.js).
//     Nothing that cannot be undone (putting the result into the project folder) is on the list.
//   * the phone sees a slim view of each state (no file paths, no code, no keys).
//   * live updates go to the phone as server-sent events on a fetch stream (the token stays in a header).
// Phase 1 is plain HTTP on the local network; anyone on the same Wi-Fi who can read the traffic could see a token. docs/mobile.md.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const PAGE_DIR = path.join(__dirname, 'mobile');
const PAGE_FILES = Object.freeze({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
});
const PAIR_MINUTES = 5;
const MAX_BODY = 16 * 1024;
const MAX_PHONES = 8;
const MAX_STREAMS = 16;
const MAX_TEXT = 4000;
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; "
    + "manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

const sha = text => crypto.createHash('sha256').update(text).digest('hex');
const token = bytes => crypto.randomBytes(bytes).toString('base64url');

// ---- who may call -----------------------------------------------------------------------------------------------------------

function isLocalAddress(address) {
  if (typeof address !== 'string') return false;
  let a = address.toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return x === 10 || x === 127 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31) || (x === 169 && y === 254);
  }
  return a === '::1' || /^fe[89ab][0-9a-f]:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a);
}

function isAddressHost(host) {
  if (typeof host !== 'string' || host.length > 64) return false;
  return /^\d{1,3}(\.\d{1,3}){3}(:\d{1,5})?$/.test(host) || /^\[[0-9a-fA-F:]+\](:\d{1,5})?$/.test(host);
}

// The computer's address on the local network, for the QR code: the first private IPv4 address of a real interface.
function lanAddress(interfaces = os.networkInterfaces()) {
  for (const list of Object.values(interfaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal && isLocalAddress(item.address) && !item.address.startsWith('169.254.')) return item.address;
    }
  }
  return null;
}

// ---- what the phone sees ------------------------------------------------------------------------------------------------------

const MODULE_TONE = { waiting: 'todo', reviewing: 'todo', accepting: 'wait', done: 'done', failed: 'need' };

function requestView(item) {
  const work = item.work || null;
  const outline = item.outline || { versions: 0, approved: false };
  let stage = 'planning', words = '还在规划';
  if (work && work.applied) [stage, words] = ['applied', '已放进项目文件夹'];
  else if (work && work.finished) [stage, words] = ['finished', '全部做完了'];
  else if (work) [stage, words] = ['working', '做了 ' + work.done + ' / ' + work.total + ' 个模块'];
  else if (outline.approved) [stage, words] = ['approved', '大纲已确认'];
  else if (outline.versions > 0) [stage, words] = ['outline', '大纲等你确认'];
  return { id: String(item.id), text: String(item.text || '').slice(0, 2000), stage, words, done: work ? work.done : 0, total: work ? work.total : 0 };
}

const who = d => (d && typeof d.provider === 'string' ? { provider: d.provider, model: typeof d.model === 'string' ? d.model : null } : null);
const parts = list => (list || []).slice(0, 20).map(p => ({ name: String(p.name || ''), what: String(p.what || '') }));

function outlineView(state) {
  if (!state || !state.latest) return null;
  const o = state.latest.outline || {};
  return {
    version: state.latest.version, approved: Boolean(state.approval), running: Boolean(state.running), goal: String(o.goal || ''),
    modules: (o.modules || []).map((m, i) => ({
      index: i, name: String(m.name || ''), what: String(m.what || ''),
      criteria: (m.criteria || []).map(c => String(c.text || '')),
      who: { write: who(m.dispatch && m.dispatch.write), review: who(m.dispatch && m.dispatch.review) },
      parts: parts(m.parts), reuse: (m.reuse || []).slice(0, 10).map(r => String(r.name || '')).filter(Boolean),
    })),
    questions: (o.questions || []).map(q => String(typeof q === 'string' ? q : (q && q.text) || '')).filter(Boolean).slice(0, 10),
  };
}

function workView(state) {
  if (!state) return null;
  return {
    goal: String(state.goal || ''), finished: Boolean(state.finished), applied: Boolean(state.applied),
    active: Boolean(state.grant && state.grant.active), expiresAt: state.grant ? state.grant.expires_at : null,
    live: Boolean(state.live), other: Boolean(state.other),
    modules: (state.modules || []).map(m => ({
      index: m.index, name: String(m.name || ''), what: String(m.what || ''), state: m.state, tone: MODULE_TONE[m.state] || 'todo',
      words: String(m.plain || ''), working: Boolean(m.working), reason: m.reason ? String(m.reason) : null,
      problems: (m.problems || []).map(p => String(typeof p === 'string' ? p : (p && (p.text || p.problem)) || '')).filter(Boolean).slice(0, 10),
      criteria: (m.criteria || []).map(c => ({ index: c.index, text: String(c.text || ''), result: c.result === undefined ? null : c.result,
        decidedBy: c.decided_by || null })),
      who: { write: who(m.dispatch && m.dispatch.write), review: who(m.dispatch && m.dispatch.review) }, round: m.round || 0,
      parts: parts(m.planned),
      steps: (m.steps || []).slice(-12).map(st => ({ kind: st.kind === 'review' ? 'review' : st.extra || 'write', role: st.role ? String(st.role) : null,
        provider: typeof st.provider === 'string' ? st.provider : null, model: typeof st.model === 'string' ? st.model : null,
        outcome: st.outcome || null, summary: st.summary ? String(st.summary).slice(0, 400) : null,
        at: st.finished_at || st.started_at || null })),
    })),
  };
}

// ---- the server ---------------------------------------------------------------------------------------------------------------

class PhoneLinkError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

class PhoneLink {
  // actions: { appState, listRequests, submitRequest, outlineState, startWords, approveOutline, workState, startWork, stopWork,
  //   decide, retry, reviseOutline }, each async. startWords(request) gives the same explanation the computer's start dialog shows
  //   ({ title, detail }); the phone shows it in its own confirm sheet before approveOutline / startWork. The user chose
  //   (2026-11-24) that the phone may approve the start too; allowStart: false turns that off.
  constructor({ dataDir, actions, allowStart = true, now = () => Date.now(), interfaces } = {}) {
    if (!dataDir || !actions) throw new Error('dataDir and actions are required');
    this.file = path.join(dataDir, 'phones.json');
    this.actions = actions;
    this.allowStart = allowStart === true;
    this.now = now;
    this.interfaces = interfaces;
    this.pairCode = null;            // { hash, expires }
    this.streams = new Set();
    this.submitted = new Map();      // phone-made id -> the stored request (a draft sent again after the computer was away)
    this.failures = 0;
    this.server = null;
    this.phones = this._load();
  }

  _load() {
    try {
      const list = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(list) ? list.filter(p => p && typeof p.id === 'string' && /^[0-9a-f]{64}$/.test(p.hash)).slice(0, MAX_PHONES) : [];
    } catch {
      return [];
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.phones, null, 1), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  async start(port = 0, host = '0.0.0.0') {
    if (this.server) return this.address();
    this.server = http.createServer((req, res) => this._serve(req, res).catch(error => this._fail(res, error)));
    this.server.headersTimeout = 10000;
    this.server.requestTimeout = 15000;
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => { this.server.off('error', reject); resolve(); });
    });
    return this.address();
  }

  address() {
    if (!this.server) return null;
    return { port: this.server.address().port, host: lanAddress(this.interfaces) };
  }

  async stop() {
    for (const s of this.streams) s.end();
    this.streams.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise(resolve => server.close(() => resolve()));
  }

  // A new one-time code and the address the QR code carries. An earlier code stops working.
  pairing() {
    const at = this.address();
    if (!at) throw new Error('phone link is not running');
    if (!at.host) throw new PhoneLinkError(503, '这台电脑没有连上 Wi-Fi 或局域网');
    const code = token(16);
    this.failures = 0;
    this.pairCode = { hash: sha(code), expires: this.now() + PAIR_MINUTES * 60000 };
    return { url: 'http://' + at.host + ':' + at.port + '/#pair=' + code, expiresAt: this.pairCode.expires };
  }

  devices() {
    return this.phones.map(p => ({ id: p.id, name: p.name, pairedAt: p.pairedAt, lastSeen: p.lastSeen || null }));
  }

  forget(id) {
    const before = this.phones.length;
    this.phones = this.phones.filter(p => p.id !== id);
    if (this.phones.length !== before) {
      this._save();
      for (const s of [...this.streams]) if (s.phone === id) { s.end(); this.streams.delete(s); }
    }
    return before !== this.phones.length;
  }

  // Something changed on the computer (work:event, outline:progress, a new request): tell every phone to refresh what it shows.
  notify(kind, request = null) {
    const line = 'data: ' + JSON.stringify({ kind: String(kind), request: request === null ? null : String(request), at: this.now() }) + '\n\n';
    for (const s of this.streams) s.write(line);
  }

  _fail(res, error) {
    if (res.headersSent) return res.end();
    const status = error instanceof PhoneLinkError ? error.status : 500;
    const message = error instanceof PhoneLinkError ? error.message
      : (error && typeof error.message === 'string' && /[一-鿿]/.test(error.message) ? error.message.slice(0, 300) : '电脑上出了点问题，请稍后再试');
    this._json(res, status === 500 ? 409 : status, { error: message });
  }

  _json(res, status, body) {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  async _body(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new PhoneLinkError(415, '请求格式不对');
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new PhoneLinkError(413, '内容太长了');
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      throw new PhoneLinkError(400, '请求格式不对');
    }
  }

  _phone(req) {
    const header = req.headers.authorization || '';
    const match = header.match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
    const hash = match ? sha(match[1]) : null;
    const phone = hash && this.phones.find(p => crypto.timingSafeEqual(Buffer.from(p.hash), Buffer.from(hash)));
    if (!phone) throw new PhoneLinkError(401, '这台手机还没连上电脑，请在电脑上点「用手机连接」再扫一次');
    phone.lastSeen = this.now();
    return phone;
  }

  async _serve(req, res) {
    if (!isLocalAddress(req.socket.remoteAddress) || !isAddressHost(req.headers.host)) {
      res.writeHead(403, SECURITY_HEADERS);
      return res.end();
    }
    const url = new URL(req.url, 'http://local');
    if (req.method === 'GET' && PAGE_FILES[url.pathname]) {
      const [file, type] = PAGE_FILES[url.pathname];
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type });
      return res.end(fs.readFileSync(path.join(PAGE_DIR, file)));
    }
    if (!url.pathname.startsWith('/api/')) {
      res.writeHead(404, SECURITY_HEADERS);
      return res.end();
    }
    if (url.pathname === '/api/pair' && req.method === 'POST') return this._json(res, 200, this._pair(await this._body(req)));
    const phone = this._phone(req);
    if (url.pathname === '/api/events' && req.method === 'GET') return this._stream(req, res, phone);
    if (req.method !== 'POST') throw new PhoneLinkError(405, '不支持的操作');
    const body = await this._body(req);
    const result = await this._act(url.pathname.slice(5), body);
    return this._json(res, 200, result === undefined ? null : result);
  }

  _pair(body) {
    const code = typeof body.code === 'string' ? body.code : '';
    const fresh = this.pairCode && this.now() < this.pairCode.expires;
    if (this.failures >= 20) throw new PhoneLinkError(429, '试得太多了，请在电脑上重新点「用手机连接」');
    if (!fresh || !code || sha(code) !== this.pairCode.hash) {
      this.failures += 1;
      throw new PhoneLinkError(403, '这个二维码已经用过或过期了，请在电脑上重新点「用手机连接」');
    }
    this.pairCode = null;   // one use
    this.failures = 0;
    const secret = token(32);
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 40) : '手机';
    const phone = { id: token(9), name, hash: sha(secret), pairedAt: this.now() };
    this.phones = [...this.phones, phone].slice(-MAX_PHONES);
    this._save();
    return { token: secret, phone: phone.id, name };
  }

  _stream(req, res, phone) {
    if (this.streams.size >= MAX_STREAMS) throw new PhoneLinkError(429, '连着的手机太多了');
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
    res.write(': hello\n\n');
    res.phone = phone.id;
    this.streams.add(res);
    const beat = setInterval(() => res.write(': beat\n\n'), 20000);
    req.on('close', () => { clearInterval(beat); this.streams.delete(res); });
  }

  async _act(name, b) {
    const a = this.actions;
    const request = () => {
      if (typeof b.request !== 'string' || !b.request || b.request.length > 200) throw new PhoneLinkError(400, '请求格式不对');
      return b.request;
    };
    const index = key => {
      if (!Number.isInteger(b[key]) || b[key] < 0 || b[key] > 100) throw new PhoneLinkError(400, '请求格式不对');
      return b[key];
    };
    switch (name) {
      case 'state': {
        const s = await a.appState();
        return { project: s.project ? s.project.name : null, working: s.working ? { request: String(s.working.request) } : null,
          allowStart: this.allowStart };
      }
      case 'requests':
        return (await a.listRequests()).map(requestView).reverse();
      case 'submit': {
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (!text) throw new PhoneLinkError(400, '请先写下你想做什么');
        if (text.length > MAX_TEXT) throw new PhoneLinkError(400, '内容太长了（最多 ' + MAX_TEXT + ' 个字），请分几次发');
        const draft = typeof b.draft === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(b.draft) ? b.draft : null;
        if (draft && this.submitted.has(draft)) return this.submitted.get(draft);
        const view = requestView(await a.submitRequest(text));
        if (draft) {
          this.submitted.set(draft, view);
          if (this.submitted.size > 200) this.submitted.delete(this.submitted.keys().next().value);
        }
        this.notify('requests', view.id);
        return view;
      }
      case 'outline':
        return outlineView(await a.outlineState(request()));
      case 'work':
        return workView(await a.workState(request()));
      case 'start-words': {   // what the confirm sheet says, the same words as the computer's dialog
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        const w = await a.startWords(request());
        return { title: String(w.title || '').slice(0, 200), detail: String(w.detail || '').slice(0, 4000) };
      }
      case 'approve':   // confirming the outline starts the work: the phone's own confirm sheet stands in for the native dialog
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        return a.approveOutline(request(), { version: index('version') });
      case 'start':
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        return a.startWork(request());
      case 'revise': {   // "想改哪里" in plain words: the planning AI revises the outline (nothing starts)
        const note = typeof b.note === 'string' ? b.note.trim() : '';
        if (!note) throw new PhoneLinkError(400, '请说一句想改哪里');
        if (note.length > 2000) throw new PhoneLinkError(400, '补充的话太长了（最多 2000 个字）');
        const id = request();
        a.reviseOutline(id, note).then(() => this.notify('outline', id), () => this.notify('outline', id));
        this.notify('outline', id);
        return { revising: true };
      }
      case 'stop':
        return a.stopWork(request());
      case 'decide': {
        if (typeof b.passed !== 'boolean') throw new PhoneLinkError(400, '请求格式不对');
        const reason = typeof b.reason === 'string' ? b.reason.slice(0, 1000) : null;
        if (!b.passed && !(reason && reason.trim())) throw new PhoneLinkError(400, '请说一句哪里不对');
        return workView(await a.decide(request(), index('module'), index('criterion'), b.passed, reason));
      }
      case 'retry':
        return workView(await a.retry(request(), index('module'), typeof b.note === 'string' ? b.note.slice(0, 1000) : ''));
      default:
        throw new PhoneLinkError(404, '不支持的操作');
    }
  }
}

module.exports = { PhoneLink, PhoneLinkError, isLocalAddress, isAddressHost, lanAddress, requestView, outlineView, workView, PAIR_MINUTES };
