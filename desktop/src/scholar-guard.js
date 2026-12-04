'use strict';
// Google Scholar 限速与冷却 (2026-12-04): Scholar has no API, so the 调研层 reads its result pages in the 浏览器小窗 (main.js
// searchScholar). Opening many result pages in a row gets this computer's network flagged as "automated queries" and then Google
// blocks the person's own browsing in that window too. So:
//   * a page at most every MIN_GAP_MS (plus a random wait), and at most HOUR_PAGES pages in any hour;
//   * at most RUN_PAGES (3) Scholar pages in one 调研 run (limitPerRun); the rest of that run uses the other paper libraries;
//   * (2026-12-04, the person: "scholar只请求三次，失败后就不再请求") once a Scholar page fails — Google's robot check, the cookie
//     page, a page that will not load or read — automatic Scholar search stops for good, remembered across restarts. Only the
//     person turning 「也搜 Google Scholar」 back on in 设置 resumes it (resume());
//   * the person seeing the block page by hand counts as a failure too, so the app stops adding to it.
// isGoogleBlock(url, title) tells a Google "sorry" page from a normal one (the bar uses it to explain and offer a way out).

const fs = require('node:fs');
const path = require('node:path');

const MIN_GAP_MS = 25 * 1000;
const JITTER_MS = 20 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const HOUR_PAGES = 8;
const RUN_PAGES = 3;

function isGoogleHost(host) {
  return /(?:^|\.)google\.[a-z.]+$/i.test(String(host || ''));
}
function isGoogleBlock(url, title = '') {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (!isGoogleHost(u.hostname)) return false;
  if (/^\/sorry(?:\/|$)/i.test(u.pathname)) return true;
  return /^\s*Sorry\.\.\.?\s*$/i.test(String(title || '')) || /^\s*Sorry\b.*automated/i.test(String(title || ''));
}

// One 调研 run's Scholar search: the first RUN_PAGES calls go through, later ones return no papers without opening a page.
function limitPerRun(search, limit = RUN_PAGES) {
  let used = 0;
  return async (...args) => {
    if (used >= limit) return [];
    used++;
    return search(...args);
  };
}

class ScholarGuard {
  constructor({ file = null, now = () => Date.now(), random = Math.random } = {}) {
    this.file = file; this.now = now; this.random = random;
    this.state = { stopped: null, pages: [], last: 0 };
    if (file) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        let stopped = raw.stopped && typeof raw.stopped === 'object'
          ? { at: Number(raw.stopped.at) || 0, reason: String(raw.stopped.reason || '').slice(0, 200) } : null;
        // a cooldown from before 2026-12-04 still running: it was a block, so it is now a stop
        if (!stopped && Number(raw.until) > now()) stopped = { at: now(), reason: 'Google Scholar 把这台电脑当成自动访问拦了' };
        this.state = {
          stopped, last: Number(raw.last) || 0,
          pages: Array.isArray(raw.pages) ? raw.pages.map(Number).filter(Number.isFinite) : [],
        };
      } catch { /* first run or unreadable: start clean */ }
    }
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.state));
    } catch { /* not worth failing a search over */ }
  }

  // Whether an automatic Scholar search may run now. { ok: true } or { ok: false, reason }.
  check() {
    const t = this.now();
    if (this.state.stopped) {
      return { ok: false, stopped: true,
        reason: '自动查 Google Scholar 已停用（' + this.state.stopped.reason + '），改用其他论文库；要恢复请在设置里重新勾选' };
    }
    const recent = this.state.pages.filter(p => t - p < HOUR_MS);
    if (recent.length >= HOUR_PAGES) {
      return { ok: false, reason: '这一小时已自动查了 ' + recent.length + ' 页 Google Scholar，为免被拦先用其他论文库' };
    }
    return { ok: true };
  }

  // Why automatic Scholar search stopped, or null while it may run.
  stoppedReason() { return this.state.stopped ? this.state.stopped.reason : null; }

  // How long to wait before opening the next Scholar page (0 when it may open now).
  waitMs() {
    const gap = MIN_GAP_MS + Math.floor(this.random() * JITTER_MS);
    return Math.max(0, (this.state.last || 0) + gap - this.now());
  }

  // A Scholar page was opened.
  opened() {
    const t = this.now();
    this.state.last = t;
    this.state.pages = [...this.state.pages.filter(p => t - p < HOUR_MS), t];
    this.save();
  }

  // A Scholar page failed (robot check, cookie page, would not load or read): stop automatic Scholar search until resume().
  stop(reason = 'Google Scholar 请求失败') {
    if (this.state.stopped) return;
    this.state.stopped = { at: this.now(), reason: String(reason).slice(0, 200) };
    this.save();
  }

  // Google showed its robot check (to the app, or to the person by hand).
  blocked() { this.stop('Google Scholar 把这台电脑当成自动访问拦了'); }

  // The person turned Scholar search back on in 设置.
  resume() {
    if (!this.state.stopped) return;
    this.state.stopped = null;
    this.save();
  }
}

module.exports = { ScholarGuard, isGoogleBlock, isGoogleHost, limitPerRun, MIN_GAP_MS, JITTER_MS, HOUR_PAGES, RUN_PAGES };
