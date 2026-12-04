'use strict';
// Google Scholar 限速与冷却 (2026-12-04): Scholar has no API, so the 调研层 reads its result pages in the 浏览器小窗 (main.js
// searchScholar). Opening many result pages in a row gets this computer's network flagged as "automated queries" and then Google
// blocks the person's own browsing in that window too. So:
//   * a page at most every MIN_GAP_MS (plus a random wait), and at most HOUR_PAGES pages in any hour;
//   * once Google shows its robot check, no automatic Scholar search for a cooldown (6 hours, doubling on each block in a row,
//     at most 48 hours), remembered across restarts. The other paper libraries carry on meanwhile;
//   * the person seeing the block page by hand counts as a block too, so the app stops adding to it.
// isGoogleBlock(url, title) tells a Google "sorry" page from a normal one (the bar uses it to explain and offer a way out).

const fs = require('node:fs');
const path = require('node:path');

const MIN_GAP_MS = 25 * 1000;
const JITTER_MS = 20 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const HOUR_PAGES = 8;
const COOL_MS = 6 * HOUR_MS;
const COOL_MAX_MS = 48 * HOUR_MS;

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

function hoursText(ms) {
  const h = Math.max(1, Math.ceil(ms / HOUR_MS));
  return h + ' 小时';
}

class ScholarGuard {
  constructor({ file = null, now = () => Date.now(), random = Math.random } = {}) {
    this.file = file; this.now = now; this.random = random;
    this.state = { until: 0, strikes: 0, pages: [], last: 0 };
    if (file) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.state = {
          until: Number(raw.until) || 0, strikes: Number(raw.strikes) || 0, last: Number(raw.last) || 0,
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
    if (this.state.until > t) {
      return { ok: false, cooling: true, until: this.state.until,
        reason: 'Google Scholar 之前把这台电脑当成自动访问拦了，' + hoursText(this.state.until - t) + '内不再自动查，先用其他论文库' };
    }
    const recent = this.state.pages.filter(p => t - p < HOUR_MS);
    if (recent.length >= HOUR_PAGES) {
      return { ok: false, reason: '这一小时已自动查了 ' + recent.length + ' 页 Google Scholar，为免被拦先用其他论文库' };
    }
    return { ok: true };
  }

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

  // A page came back with results: the run of blocks is over.
  answered() {
    if (!this.state.strikes) return;
    this.state.strikes = 0;
    this.save();
  }

  // Google showed its robot check (to the app, or to the person by hand).
  blocked() {
    const t = this.now();
    if (this.state.until > t) return this.state.until;     // the same block seen again: no extra strike
    this.state.strikes = Math.min(10, (this.state.strikes || 0) + 1);
    this.state.until = t + Math.min(COOL_MAX_MS, COOL_MS * 2 ** (this.state.strikes - 1));
    this.save();
    return this.state.until;
  }
}

module.exports = { ScholarGuard, isGoogleBlock, isGoogleHost, MIN_GAP_MS, JITTER_MS, HOUR_PAGES, COOL_MS, COOL_MAX_MS };
