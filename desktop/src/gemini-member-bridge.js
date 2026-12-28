'use strict';
// A paired desktop browser can exchange one Gemini research question and its report.
// The private ledger is owned by the Electron main instance. No project files or credentials are exposed over HTTP.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } = require('node:crypto');
const { writeStateJson } = require('./state-json');
const { blockingKinds } = require('./redaction');
const { memberReport, MEMBER_REPORT_LIMIT } = require('./deep-research');

const HOST = '127.0.0.1';
const PORT = 19483;
const EXTENSION = /^chrome-extension:\/\/[a-p]{32}$/;
const THREAD = /^https:\/\/gemini\.google\.com\/(?:u\/(?:0|[1-9][0-9]{0,7})\/)?app\/[a-zA-Z0-9_-]{1,160}$/;
const ACTIVE = new Set(['claimed', 'prepared', 'started']);
const TERMINAL = new Set(['done', 'blocked', 'skipped']);
const hash = value => createHash('sha256').update(value).digest('hex');
const problem = (status, message) => Object.assign(new Error(message), { status });

function words(value, max) {
  return typeof value === 'string' && value.trim() && value.length <= max &&
    value.isWellFormed() && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(value);
}
function sensitive(value) {
  if (blockingKinds(value).length) return true;
  for (const [raw] of value.matchAll(/https?:\/\/[^\s（）<>\[\]"'，。；、]+/gi)) {
    try {
      const link = new URL(raw);
      if (link.username || link.password || [link.searchParams, new URLSearchParams(link.hash.slice(1))]
        .some(params => [...params.keys()].some(key => /password|passwd|token|signature|secret|api.?key|credential/i.test(key)))) return true;
    } catch { /* plain prose need not contain a valid URL */ }
  }
  return false;
}
function keys(body, allowed) {
  if (!body || Object.getPrototypeOf(body) !== Object.prototype ||
      Object.keys(body).some(key => !allowed.includes(key))) throw problem(400, '请求格式不对');
}
function summary(job) {
  if (!job) return null;
  return { id: job.id, mode: job.mode, phase: job.phase, status: job.phase,
    ...(job.generation && { generation: job.generation }), ...(job.url && { url: job.url }),
    ...(job.reason && { reason: job.reason }), ...(job.skippedFrom && { skippedFrom: job.skippedFrom }) };
}
function reportData(body) {
  if (body.links !== undefined && (!Array.isArray(body.links) || body.links.length > 80 ||
      body.links.some(link => !words(link, 2048) || !/^https?:\/\/[^\s]+$/i.test(link) || sensitive(link)))) {
    throw problem(400, '引用链接格式不对');
  }
  if (!words(body.text, MEMBER_REPORT_LIMIT) || sensitive(body.text)) throw problem(400, '报告正文格式不对');
  const result = memberReport(body.text, body.links);
  return { text: body.text, links: result.links };
}

function validSnapshot(state) {
  if (state?.version !== 1 || !Array.isArray(state.jobs)) return false;
  if (state.pairing !== null && !(EXTENSION.test(state.pairing?.origin) && /^[a-f0-9]{64}$/.test(state.pairing?.hash))) return false;
  const ids = new Set(), targets = new Set();
  let active = false;
  for (const job of state.jobs) {
    if (!job || !words(job.id, 100) || !words(job.folder, 8192) || !words(job.request, 256) ||
        !['normal', 'deep'].includes(job.mode) || !/^[a-f0-9]{64}$/.test(job.fingerprint) ||
        !['queued', 'claimed', 'prepared', 'started', 'blocked', 'report', 'done', 'skipped'].includes(job.phase) ||
        (job.generation !== undefined && !words(job.generation, 128)) || (job.url && !THREAD.test(job.url)) ||
        (['started', 'report', 'done'].includes(job.phase) && !job.url) ||
        (!['done', 'skipped'].includes(job.phase) && (!words(job.question, 8000) || hash(job.mode + '\0' + job.question) !== job.fingerprint)) ||
        (job.phase === 'report' && (!words(job.report?.text, MEMBER_REPORT_LIMIT) || !Array.isArray(job.report.links))) ||
        (job.phase === 'blocked' && !ACTIVE.has(job.blockedFrom))) return false;
    if (ACTIVE.has(job.phase)) {
      if (active) return false;
      active = true;
    }
    const target = JSON.stringify([job.folder, job.request]);
    if (ids.has(job.id) || targets.has(target)) return false;
    ids.add(job.id);
    targets.add(target);
  }
  return true;
}

function syncPath(name, flags) {
  const fd = fs.openSync(name, flags);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

class GeminiMemberBridge {
  constructor({ dir, port = PORT, now = Date.now, onReport = () => false, onChange = () => {}, beforeNext = () => true, onClient = () => {} }) {
    this.file = path.join(dir, 'gemini-member-bridge.json');
    this.port = port;
    this.now = now;
    this.onReport = onReport;
    this.onChange = onChange;
    this.beforeNext = beforeNext;
    this.onClient = onClient;   // (port) the paired browser is on the other end of this local connection right now
    this.tokenCode = null;
    this.lastSeen = null;
    this.delivery = new Map();
    this.server = null;
    this.opening = null;
    this.unavailable = '';
    this.state = { version: 1, pairing: null, jobs: [] };
    let fileExisted = false;
    try {
      const stat = fs.lstatSync(this.file);
      fileExisted = true;
      if (!stat.isFile()) throw new Error();
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!validSnapshot(saved)) throw new Error();
      this.state = saved;
    } catch (error) {
      if (fileExisted || error.code !== 'ENOENT') this.unavailable = '会员连接记录无法读取。请先核对浏览器里已提交的研究，可手动带回报告';
    }
  }

  _ready() {
    if (this.unavailable) throw problem(503, this.unavailable);
  }
  _save(state) {
    this._ready();
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, state);
    // Flush the published snapshot before granting permission to submit. All later snapshots carry the same receipt.
    try {
      syncPath(this.file, 'r+');
      if (process.platform !== 'win32') syncPath(path.dirname(this.file), 'r');
    } catch {
      this.unavailable = '会员连接记录未能安全保存，请先核对浏览器里的研究';
      throw problem(503, this.unavailable);
    }
    this.state = state;
    try { this.onChange(); } catch { /* rendering must not invalidate a durable receipt */ }
  }
  _update(job, changes) {
    const updated = { ...job, ...changes };
    this._save({ ...this.state, jobs: this.state.jobs.map(old => old.id === job.id ? updated : old) });
    return updated;
  }
  _find(folder, request) {
    return this.state.jobs.find(job => job.folder === folder && job.request === request);
  }
  job(folder, request) { return summary(this._find(folder, request)); }

  pending() {
    return this.state.jobs.filter(job => !['done', 'skipped'].includes(job.phase))
      .map(job => ({ ...summary(job), folder: job.folder, request: job.request, question: job.question }));
  }

  enqueue({ folder, request, question, mode = 'deep', generation }) {
    this._ready();
    if (!words(folder, 8192) || !words(request, 256) || !['normal', 'deep'].includes(mode) || !words(question, 8000) ||
        (generation !== undefined && !words(generation, 128)) || sensitive(question))
      throw problem(400, '研究问题格式不对或含有凭证');
    const old = this._find(folder, request);
    const fingerprint = hash(mode + '\0' + question);
    if (old?.fingerprint === fingerprint && old.generation === generation) return summary(old);
    if (old && !TERMINAL.has(old.phase)) throw problem(409, '这份调研已有任务');
    const job = { id: randomUUID(), folder, request, question, mode, generation, fingerprint, phase: 'queued' };
    this._save({ ...this.state, jobs: this.state.jobs.filter(item => item !== old).concat(job) });
    return summary(job);
  }
  skip(folder, request) {
    const old = this._find(folder, request);
    if (!old || ['done', 'skipped'].includes(old.phase)) return summary(old);
    return summary(this._update(old, { phase: 'skipped', skippedFrom: old.phase, report: undefined, question: undefined }));
  }

  _resume(job, from, question) {
    // Only the first acknowledged 'prepared' permits an external submission. After it, inspect the original thread.
    let phase;
    if (from === 'claimed' || from === 'queued') phase = 'queued';
    else if (job.url && ['prepared', 'started', 'report'].includes(from)) phase = from === 'prepared' ? 'prepared' : 'started';
    else throw problem(409, '上次可能已经提交，请先核对浏览器里的研究，或手动带回报告');
    if (ACTIVE.has(phase) && this.state.jobs.some(other => ACTIVE.has(other.phase)))
      throw problem(409, '请等当前浏览器任务完成再续接');
    return summary(this._update(job, { phase, question, url: phase === 'queued' ? undefined : job.url, blockedFrom: undefined, skippedFrom: undefined, reason: undefined }));
  }
  retry(folder, request) {
    const job = this._find(folder, request);
    if (!job || job.phase !== 'blocked') throw problem(409, '这份任务没有等待重试');
    return this._resume(job, job.blockedFrom, job.question);
  }
  restoreSkipped(folder, request, question, mode = 'deep') {
    const job = this._find(folder, request);
    if (!job || job.phase !== 'skipped' || job.mode !== mode || !words(question, 8000) ||
        job.fingerprint !== hash(mode + '\0' + question)) throw problem(409, '这份调研已经变更');
    return this._resume(job, job.skippedFrom === 'blocked' ? job.blockedFrom : job.skippedFrom, question);
  }
  // Where the paired browser is installed (paired-browser.js), so it can be opened again. Goes with the pairing.
  get browser() { return this.state.pairing?.browser || null; }
  rememberBrowser(browser) {
    if (this.unavailable || !this.state.pairing || !words(browser, 1024) || browser === this.browser) return;
    this._save({ ...this.state, pairing: { ...this.state.pairing, browser } });
  }
  disconnect() {
    this.tokenCode = null;
    this.lastSeen = null;
    if (this.state.pairing) this._save({ ...this.state, pairing: null });
    return this.status();
  }
  pairing() {
    this._ready();
    // Viewing the code repeatedly does not extend its life or refill its guess budget.
    if (!this.tokenCode || this.tokenCode.expiresAt <= this.now()) {
      this.tokenCode = { code: String(randomInt(100000, 1000000)), expiresAt: this.now() + 5 * 60000, left: 5 };
    }
    return { code: this.tokenCode.code, expiresAt: this.tokenCode.expiresAt };
  }
  status() {
    return { listening: Boolean(this.server?.listening), port: this.server?.address()?.port ?? this.port,
      paired: !this.unavailable && Boolean(this.state.pairing), lastSeen: this.lastSeen,
      ...(this.unavailable && { available: false, error: this.unavailable }) };
  }
  _pair(body, origin) {
    keys(body, ['code']);
    const code = this.tokenCode;
    if (!code || code.expiresAt <= this.now() || !code.left) throw problem(403, '配对码无效或已过期');
    code.left--;
    if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || body.code !== code.code)
      throw problem(403, '配对码无效或已过期');
    const token = randomBytes(32).toString('hex');
    this._save({ ...this.state, pairing: { origin, hash: hash(token) } });
    this.tokenCode = null;
    this.lastSeen = this.now();
    return { token };
  }
  _authorized(tokenHeader, origin) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(tokenHeader || '')?.[1];
    const paired = this.state.pairing;
    if (!token || !paired || paired.origin !== origin ||
        !timingSafeEqual(Buffer.from(hash(token), 'hex'), Buffer.from(paired.hash, 'hex'))) {
      throw problem(401, '请先在桌面端配对这个浏览器扩展');
    }
    this.lastSeen = this.now();
  }
  _eligible(item) {
    try {
      return this.beforeNext({ ...summary(item), folder: item.folder, request: item.request, question: item.question }) === true &&
        this._find(item.folder, item.request) === item;
    } catch { return false; }
  }
  _next() {
    void this.retryReports().catch(() => {});
    let job = this.state.jobs.find(item => ACTIVE.has(item.phase));
    let phase;
    if (job) {
      if (!this._eligible(job)) return { job: null };
      // Polling may span several browser-tab loads. Only the first successful 'prepared' receipt grants permission to send.
      phase = job.phase === 'claimed' ? 'queued' : job.phase;
    } else {
      job = this.state.jobs.find(item => item.phase === 'queued' && this._eligible(item));
      if (!job) return { job: null };
      job = this._update(job, { phase: 'claimed' });
      phase = 'queued';
    }
    return { job: { id: job.id, question: job.question, mode: job.mode, phase, ...(job.url && { url: job.url }) } };
  }
  _event(body) {
    const accepted = { prepared: ['claimed'], started: ['prepared'], report: ['started'], blocked: [...ACTIVE] };
    const allowed = { prepared: ['url'], started: ['url'], report: ['url', 'text', 'links'], blocked: ['url', 'reason'] };
    if (typeof body.type !== 'string' || !Object.hasOwn(allowed, body.type)) throw problem(400, '回执类型不对');
    keys(body, ['id', 'type', ...allowed[body.type]]);
    const job = this.state.jobs.find(item => item.id === body.id);
    if (!job || !accepted[body.type].includes(job.phase)) throw problem(409, '任务已经处理或回执顺序不对');
    if (body.type === 'prepared' && !this._eligible(job)) throw problem(409, '这份调研目前暂停');
    if (body.url !== undefined && (typeof body.url !== 'string' || !THREAD.test(body.url) || (job.url && job.url !== body.url)))
      throw problem(400, '请使用这次研究的 Gemini 对话');
    if (body.url && this.state.jobs.some(other => other.id !== job.id && other.url === body.url))
      throw problem(409, '这段 Gemini 对话已经交给另一份研究');
    const url = body.url || job.url;
    if (['started', 'report'].includes(body.type) && !body.url) throw problem(400, '缺少本次研究的对话地址');
    if (body.type === 'report') {
      const report = reportData(body);
      if (body.text.trim().replace(/\s+/g, ' ') === job.question.trim().replace(/\s+/g, ' ')) throw problem(400, '收到的是问题，还没有研究结果');
      this._update(job, { phase: 'report', report, url });
      void this._deliver(job.id).catch(() => {}); // retryable from the durable receipt if the document is not yet waiting
    } else if (body.type === 'blocked') {
      if (!words(body.reason, 400) || sensitive(body.reason)) throw problem(400, '请提供简短的受阻原因');
      this._update(job, { phase: 'blocked', blockedFrom: job.phase, reason: body.reason, url });
    } else {
      this._update(job, { phase: body.type, url });
    }
    return { ok: true };
  }

  // true means the document durably recorded this id, including a replay of its previous success.
  // false or a thrown error leaves the original validated report here until the document is ready.
  _deliver(id) {
    if (this.delivery.has(id)) return this.delivery.get(id);
    const pending = Promise.resolve().then(async () => {
      const job = this.state.jobs.find(item => item.id === id);
      if (job?.phase !== 'report') return;
      const ok = await this.onReport({ id, folder: job.folder, request: job.request, question: job.question, mode: job.mode, ...(job.generation && { generation: job.generation }), url: job.url, ...job.report });
      const current = this.state.jobs.find(item => item.id === id);
      if (ok === true && current?.phase === 'report') this._update(current, { phase: 'done', question: undefined, report: undefined });
    }).finally(() => this.delivery.delete(id));
    this.delivery.set(id, pending);
    return pending;
  }
  retryReports() {
    if (this.unavailable) return Promise.resolve([]);
    return Promise.allSettled(this.state.jobs.filter(job => job.phase === 'report').map(job => this._deliver(job.id)));
  }

  start() {
    if (this.unavailable) return Promise.reject(problem(503, this.unavailable));
    if (this.opening) return this.opening;
    if (this.server?.listening) return Promise.resolve(this.status());
    const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, (req, res) => {
      this._handle(req, res).catch(error => {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: error.status ? error.message : '本机连接暂时不可用' }));
        }
      });
    });
    this.server = server;
    this.opening = new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, HOST, () => {
        server.removeListener('error', reject);
        void this.retryReports();
        resolve(this.status());
      });
    }).finally(() => { this.opening = null; });
    return this.opening;
  }
  async close() {
    if (this.opening) await this.opening.catch(() => {});
    const server = this.server;
    this.server = null;
    if (server?.listening) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    await Promise.allSettled(this.delivery.values());
  }
  async _handle(req, res) {
    this._ready();
    res.setHeader('Cache-Control', 'no-store');
    const port = req.socket.localPort;
    if (req.socket.remoteAddress !== HOST || req.headers.host !== HOST + ':' + port) throw problem(403, '仅限本机连接');
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !EXTENSION.test(origin)) throw problem(403, '仅限浏览器扩展');
    if (!['/v1/pair', '/v1/next', '/v1/event'].includes(req.url)) throw problem(404, '接口不存在');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' });
      res.end();
      return;
    }
    if (req.method !== 'POST') throw problem(405, '只接受 POST');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] || '')) throw problem(415, '需要 JSON');
    if (req.url !== '/v1/pair') this._authorized(req.headers.authorization, origin);
    const limit = req.url === '/v1/event' ? 1024 * 1024 : 1024;
    if (Number(req.headers['content-length']) > limit) throw problem(413, '请求太大');
    let bytes = 0;
    const chunks = [];
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > limit) throw problem(413, '请求太大');
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { throw problem(400, '请求格式不对'); }
    if (!body || Object.getPrototypeOf(body) !== Object.prototype) throw problem(400, '请求格式不对');
    let result;
    const client = req.socket.remotePort;
    if (req.url === '/v1/pair') result = this._pair(body, origin);
    else {
      // Re-pairing during an outstanding request revokes its previous authorization.
      this._authorized(req.headers.authorization, origin);
      if (req.url === '/v1/event') result = this._event(body);
      else { keys(body, []); result = this._next(); }
    }
    try { this.onClient(client); } catch { /* knowing which browser it is never holds up the exchange */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
  }
}

module.exports = { GeminiMemberBridge };
