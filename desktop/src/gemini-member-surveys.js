'use strict';
const { GeminiMemberBridge } = require('./gemini-member-bridge');

const waiting = s => s?.template === 'survey' && s.status === 'waiting' &&
  s.deep?.by === 'gemini-member' && s.deep.status === 'waiting';
const CHECK_MS = 60000;
// 2026-12-27：配对过的浏览器没开着时，以前会一直等下去，也不说。现在软件自己打开它，还连不上就换 AI 联网检索（用户选的）。
const QUIET_MS = 75000;         // the extension asks every 30 seconds: two asks missed and the browser is not running
const OPEN_WAIT_MS = 120000;    // how long the browser we opened gets to come back
const WATCH_MS = 15000;         // how often to look while it is quiet
const AWAY = '配对的浏览器没连上，这次改用 AI 联网检索和论文库';
const conflict = () => Object.assign(new Error('这份调研已经变更，请打开当前任务'), { status: 409 });

// Documents owns the survey; the bridge owns delivery to one paired browser. Re-read both
// ledgers at dispatch and receipt time. Neither the renderer nor the extension chooses the project.
class GeminiMemberSurveys {
  constructor({ dir, documents, floors, changed = () => {}, enabled = () => true, port, now = Date.now, browser = null, switched = () => {} }) {
    this.docs = typeof documents === 'function' ? documents : () => documents;
    this.floors = floors;
    this.enabled = enabled;
    this.now = now;
    this.timer = null;
    this.changed = changed;
    this.queued = false;
    this.closed = false;
    this.startError = '';
    this.browser = browser;      // { identify(port), open(place) } (paired-browser.js)
    this.switched = switched;    // (folder, request) went on without the browser
    this.knownBrowser = false;   // looked up once each time the app runs
    this.watch = { at: 0, since: 0, opened: 0 };
    this.bridge = new GeminiMemberBridge({ dir, port, now,
      onChange: () => this._queue(),
      beforeNext: job => {
        const s = this._state(job);
        if (!this._matches(s, job)) return false;
        const next = this._progress(job);
        if (s.deep.memberState !== next.memberState || (s.deep.reason || '') !== (next.reason || '')) this._queue();
        return this.enabled();
      },
      onReport: job => this._deliver(job),
      onClient: port => this._meet(port),
    });
  }

  _state({ folder, request }) {
    if (this.floors.floorOf(folder, request)?.template !== 'survey') return null;
    const s = this.docs().get(request);
    return s?.folder === folder && s.request === request && s.template === 'survey' ? s : null;
  }

  _matches(s, job) {
    return waiting(s) && s.deep.question === job.question && s.deep.job === job.id;
  }

  _progress(job) {
    const status = this.bridge.status();
    if (status.available === false) return { memberState: 'blocked', reason: status.error };
    if (!this.enabled()) return { memberState: 'blocked', reason: '会员调研已暂停。可恢复联网和会员引擎设置，或跳过这次会员报告' };
    if (job?.phase === 'blocked') return { memberState: 'blocked', reason: job.reason || '请核对 Gemini 网页的状态' };
    if (this.startError) return { memberState: 'blocked', reason: this.startError };
    if (!status.paired) return { memberState: 'connect', reason: '请在设置中连接 Gemini 会员浏览器扩展' };
    if (status.lastSeen == null || this.now() - status.lastSeen > QUIET_MS)
      return { memberState: 'running', reason: this.watch.opened ? '正在打开配对的浏览器，连不上就改用 AI 联网检索' : '等配对的浏览器连上' };
    return { memberState: 'running' };
  }

  begin(s, question, mode) {
    const current = this._state(s);
    if (current?.deep?.status !== 'running' || !Number.isFinite(s.deep?.at) || current.deep.at !== s.deep.at) throw conflict();
    if (this.bridge.status().available === false) return { member: true, question, ...this._progress(null) };
    const generation = String(s.deep.at);
    const prior = this.bridge.job(s.folder, s.request);
    if (prior && prior.generation !== generation) this.abandon(s.folder, s.request);
    try {
      const job = this.bridge.enqueue({ folder: s.folder, request: s.request, question, mode, generation });
      return { member: true, question, memberJob: job.id, ...this._progress(job) };
    } catch (error) {
      if (this.bridge.status().available === false) return { member: true, question, ...this._progress(null) };
      throw error;
    }
  }

  _meet(port) {
    if (this.knownBrowser || !this.browser) return;
    this.knownBrowser = true;
    void Promise.resolve(this.browser.identify(port)).then(place => {
      if (place && !this.closed) this.bridge.rememberBrowser(place);
    }).catch(() => {});
  }

  // How the paired browser stands while work waits for it: '' (it answers, or it is too early to tell) → 'opening' → 'gone'.
  // A long gap since the last look means nothing was waiting or the computer slept: that time does not count as silence.
  _browserState() {
    const now = this.now(), status = this.bridge.status(), w = this.watch;
    if (!w.at || now - w.at > 3 * CHECK_MS) { w.since = now; w.opened = 0; }
    w.at = now;
    if (!status.paired || !status.listening || !this.enabled()) { w.since = now; w.opened = 0; return ''; }
    if (status.lastSeen != null && status.lastSeen > w.since) { w.since = status.lastSeen; w.opened = 0; }
    if (now - w.since < QUIET_MS) return '';
    if (!w.opened) {
      w.opened = now;
      void Promise.resolve(this.browser?.open(this.bridge.browser)).catch(() => {});
    }
    return now - w.opened < OPEN_WAIT_MS ? 'opening' : 'gone';
  }

  // Document saves may notify synchronously, including while accepting a receipt; inspect the
  // resulting durable state in a microtask, after both sides have saved their part.
  track(s) {
    if (!s || this.closed) return;
    if (s.deep?.by === 'gemini-member') {
      if (waiting(s)) this._orphan(s);
      this._queue();
    }
  }
  _orphan(s) {
    if (this.floors.floorOf(s.folder, s.request)?.template !== 'survey') return;
    const job = this.bridge.job(s.folder, s.request);
    if (job && job.id === s.deep.job) {
      if (!['done', 'skipped'].includes(job.phase)) return;
      // A request can move to another floor and later return to its archived survey.
      // The bridge verifies the recorded fingerprint and only resumes a safe lane (an unsubmitted
      // question, or observation of the original Gemini thread). It refuses ambiguous submissions.
      if (job.phase === 'skipped' && job.generation === String(s.deep.at)) {
        try { this.bridge.restoreSkipped(s.folder, s.request, s.deep.question, job.mode); return; }
        catch { /* explicit fallback below */ }
      }
    }
    const reason = this.bridge.status().error || '原来的浏览器任务已停止，可在报告页带回原对话的结果或跳过';
    this.docs().memberProgress(s.folder, s.request, 'blocked', reason);
  }
  _queue() {
    if (this.queued || this.closed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.closed) return;
      this._reconcile();
      this.changed();
    });
  }

  _reconcile() {
    const jobs = this.bridge.pending();
    // What the person told to stop neither opens a browser nor goes on by another way; a report already here needs no browser.
    const needs = job => { try { return job.phase !== 'report' && job.phase !== 'blocked' && !this.docs().resting(job.request) && this._matches(this._state(job), job); } catch { return false; } };
    const waitingFor = jobs.filter(needs);
    const browser = waitingFor.length ? this._browserState() : '';
    for (const job of jobs) {
      // A temporarily unreadable document is not evidence that the work was cancelled.
      try {
        const s = this._state(job);
        if (this._matches(s, job)) {
          if (browser === 'gone' && waitingFor.includes(job)) {
            this.docs().memberAway(job.folder, job.request, AWAY);
            this.abandon(job.folder, job.request);
            this.switched(job.folder, job.request);
            continue;
          }
          const { memberState, reason } = this._progress(job);
          this.docs().memberProgress(job.folder, job.request, memberState, reason, job.id);
        } else if (s?.deep?.status === 'running' && String(s.deep.at) === job.generation) {
          // A crash between enqueue and the first document acknowledgement: restore will reuse the generation.
          continue;
        } else if (!(job.phase === 'report' && this._recorded(s, job))) {
          this.abandon(job.folder, job.request);
        }
      } catch { /* retry on the next document/bridge event */ }
    }
    void this.bridge.retryReports().catch(() => {});
    const quiet = waitingFor.length && !(this.now() - this.bridge.status().lastSeen < QUIET_MS);
    if (!this.timer && !this.closed && jobs.length && this.bridge.status().paired) {
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.closed) return;
        if (this.startError) void this.startIfPaired();
        else this.refresh();
      }, quiet ? WATCH_MS : CHECK_MS);
      this.timer.unref();
    }
  }

  _recorded(s, job) {
    return s?.deep?.status === 'done' && s.deep.by === 'gemini-member' && s.deep.source === 'extension' && s.deep.job === job.id;
  }

  _deliver(job) {
    const s = this._state(job);
    if (this._recorded(s, job)) return true;
    if (!this._matches(s, job)) return false;
    this.docs().acceptMemberReport(job.folder, job.request, job.text, { source: 'extension', jobId: job.id, links: job.links });
    return true;
  }

  refresh() { if (!this.closed) this._reconcile(); }
  async startIfPaired() {
    for (const [folder, p] of Object.entries(this.floors.data?.projects || {})) {
      for (const floor of p.floors.filter(f => f.template === 'survey')) {
        for (const request of floor.requests) {
          try {
            const s = this._state({ folder, request });
            if (waiting(s)) this._orphan(s);
          } catch { /* another survey can still reconnect */ }
        }
      }
    }
    this._reconcile();
    if (this.bridge.status().paired) {
      try { await this.bridge.start(); this.startError = ''; }
      catch { this.startError = '本机会员扩展连接暂不可用，请在设置中重新连接'; }
      this._queue();
    }
    return this.status();
  }
  async pair() {
    try { await this.bridge.start(); }
    catch (error) {
      this.startError = this.bridge.status().error || '本机会员扩展连接暂不可用，请在设置中重新连接';
      this._queue();
      throw Object.assign(new Error(this.startError), { status: error.status || 503 });
    }
    this.startError = '';
    this._queue();
    return { ...this.status(), ...this.bridge.pairing() };
  }
  status() { return this.bridge.status(); }
  disconnect() { return this.bridge.disconnect(); }
  abandon(folder, request) {
    return this.bridge.status().available === false ? null : this.bridge.skip(folder, request);
  }
  skip(folder, request) {
    if (!waiting(this._state({ folder, request }))) throw conflict();
    const result = this.docs().skipMemberReport(folder, request);
    this.abandon(folder, request);
    return result;
  }
  async retry(folder, request) {
    const job = this.bridge.job(folder, request), status = this.bridge.status();
    const s = this._state({ folder, request });
    if (!waiting(s)) throw conflict();
    if (!this.enabled()) throw new Error(this._progress(job).reason);
    if (status.available === false) throw new Error(status.error);
    if (status.paired && !status.listening) {
      await this.startIfPaired();
      if (this.startError) throw new Error(this.startError);
    }
    if (!job || s.deep.job !== job.id) throw conflict();
    if (job.phase === 'blocked') this.bridge.retry(folder, request);
    if (job.phase === 'skipped') throw new Error('原来的任务已停止，请在报告页带回原对话的结果或跳过');
    this._queue();
    return this.status();
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    return this.bridge.close();
  }
}

module.exports = { GeminiMemberSurveys };
