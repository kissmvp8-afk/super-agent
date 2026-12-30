'use strict';
const { writeStateJson } = require('./state-json');
// The phone link (docs/mobile.md): the phone is a remote control for this computer. The AIs keep running here; the phone sends a
// request in plain words, follows the progress, confirms an outline, accepts or redoes a module and stops the work.
//
// A small HTTP server on the local network serves the phone's page (src/mobile/) and a narrow JSON API. Rules:
//   * pairing: the computer shows a QR code with a one-time code (5 minutes, one use), and beside it the same pairing as a short
//     code to type in where the camera cannot scan (an iPhone's home-screen copy keeps storage apart from Safari). The phone trades it for its own token;
//     only the token's SHA-256 is kept (phones.json). Every API call needs the token. A phone can be forgotten on the computer.
//   * only the local network, or the user's own tailnet (Tailscale, when this computer is on one): other callers are refused, and the Host header must be an IP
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
const zlib = require('node:zlib');
const gzip = require('node:util').promisify(zlib.gzip);
const brotli = require('node:util').promisify(zlib.brotliCompress);
const BROTLI_OPTS = Object.freeze({
  params: {
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    [zlib.constants.BROTLI_PARAM_QUALITY]: 7,
  },
});
const { briefAnswer, districtBrief, floorScope } = require('./neighborhood');
const { cleanBlocks } = require('./district-blocks');
const BoardFeed = require('./renderer/board-feed');
const { homeCards } = require('./pending-cards');
const { statusQueryScope } = require('./coordinator');
const doing = require('./doing');
const ATTACHMENTS = require('./attachment-types');
const { AttachmentError } = require('./attachments');
const works = require('./works-site');
const { Push, checkSubscription } = require('./push');

const PAGE_DIR = path.join(__dirname, 'mobile');
// Only these bundled files are public. The shared drawings have the same URL on either page.
const PAGE_FILES = new Map([
  // 2026-12-18 用户：手机只留白板和聊天两页。只剩聊天（小区总管 + 图文汇报 report-blocks）和白板（tree.js 一棵树 + 步骤树 step-flow）要的文件。
  'index.html', 'app.js', 'style.css', 'manifest.webmanifest', 'icon.svg', 'sw.js',
  'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',   // 主屏幕图标：iPhone 不认 SVG（2026-12-28）
  '../renderer/tokens.css',   // the computer's design tokens: the board's own styles read them; the phone's style.css comes after
  '../renderer/motion.js',   // the shared motion times and curves for scripts (Web Animations), read from the page's tokens
  '../attachment-types.js', '../renderer/video-frames.js', '../renderer/chat-attachments.js',   // 照片、文件、录屏（2026-12-23）：和电脑同一份；录屏在手机上截好画面再传
  '../renderer/chat-surface.css',   // shared, static conversation backdrop; theme/accessibility settings come from each page
  '../renderer/talk-break.js', '../renderer/talk-break.css', '../renderer/new-line.js',   // the wavy line with the time between conversations
  '../renderer/trouble-figure.js', '../renderer/trouble-figure.css',   // 出错的「断线」图
  '../renderer/report-blocks.js', '../renderer/report-blocks.css', '../renderer/quota-river.js', '../renderer/quota-river.css',   // 图文汇报：小区总管的数字画成图（district-blocks.js 算的）
  '../renderer/work-steps.js', '../renderer/work-steps.css',   // 总管的工作步骤：做完一步打勾留一行，答完收成「用了 N 步」
  '../renderer/share-card.js', '../renderer/share-card.css',   // 分享到愚公的卡片：逐件的清单
  '../renderer/own-words.js', '../renderer/answer-parts.js', '../renderer/answer-blocks.js', '../renderer/answer-view.js', '../renderer/answer-view.css', '../renderer/sketch.html',   // 边写边长的回答
  '../renderer/isle-figure.js',   // 灵动岛的小图（2026-12-22 用户「电脑上灵动岛有的，手机上也要有」）：曲线、模块格子、章条、进度环，和电脑同一份画法
  'works.js', '../renderer/work-face.js', '../renderer/work-face.css',   // 作品：做完的东西，点开就能用
  '../renderer/line-compare.js', '../renderer/line-compare.css', '../renderer/board-feed.js',   // 同一层同时做着的几件（2026-12-26）：和电脑同一份
  'tree.js',   // 白板：一个项目一棵树（2026-12-22，代替蛛网；手机不再取 board.js）
  '../renderer/ai-face.js', '../renderer/ai-face.css',   // 各家 AI 的头像
  '../renderer/result-figures.js', '../renderer/result-figures.css', 'lab.js',   // 一层实验的曲线和图（2026-12-23）：和电脑研究页同一份画法
  '../renderer/run-card.js', '../renderer/run-card.css',   // 并行过程卡：分几路同时做的活，聊天里一张卡
  '../renderer/step-flow.js', '../renderer/step-flow.css', '../renderer/board-detail.js', '../renderer/board-detail.css',   // 点开一层的步骤树和一步的详情
].map(file => [file === 'index.html' ? '/' : '/' + path.basename(file), file]));
const BUNDLE_TYPES = Object.freeze({
  '/mobile-kit.css': 'text/css; charset=utf-8',
  '/mobile-kit.js': 'text/javascript; charset=utf-8',
});
const PAGE_TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};
// Derive bundled stylesheets/helper scripts directly from mobile/index.html so disk HTML stays the single source of truth.
function parseMobileBundles(html) {
  const css = [], js = [];
  let insertedCss = false;
  const bundledHtml = html
    .replace(/[ \t]*<link rel="stylesheet" href="([^"]+)">\r?\n?/g, (match, href) => {
      const target = PAGE_FILES.get('/' + href);
      if (!target) return match;
      css.push(target);
      if (insertedCss) return '';
      insertedCss = true;
      return '  <link rel="stylesheet" href="mobile-kit.css">\n';
    })
    .replace(/[ \t]*<script(?:\s+defer)?\s+src="([^"]+)"><\/script>\r?\n?/g, (match, src) => {
      if (src === 'app.js') return '  <script src="mobile-kit.js"></script>\n' + match;
      const target = PAGE_FILES.get('/' + src);
      if (!target) return match;
      js.push(target);
      return '';
    });
  return { html: Buffer.from(bundledHtml, 'utf8'), css, js };
}
// Prefer br, then gzip, when offered. An explicit coding overrides the wildcard, including q=0.
function pageEncoding(header = '') {
  const weights = new Map();
  for (const entry of header.toLowerCase().split(',')) {
    const offer = /^\s*(br|gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(entry);
    if (offer) weights.set(offer[1], offer[2] === undefined ? 1 : Number(offer[2]));
  }
  const star = weights.get('*');
  const br = weights.has('br') ? weights.get('br') : (star ?? 0);
  const gz = weights.has('gzip') ? weights.get('gzip') : (star ?? 0);
  const explicitId = weights.has('identity') ? weights.get('identity') : (star ?? 0);
  const ranked = [['br', br], ['gzip', gz], ['identity', explicitId]]
    .filter(([, q]) => q > 0)
    .sort((a, b) => b[1] - a[1]);
  if (ranked.length) return ranked[0][0];
  return (weights.get('identity') ?? (star === 0 ? 0 : 1)) > 0 ? 'identity' : null;
}
const PAIR_MINUTES = 5;
const MAX_BODY = 16 * 1024;
const MAX_UPLOAD = MAX_BODY + ATTACHMENTS.maxFiles * Math.ceil(ATTACHMENTS.maxBytes / 3 + ATTACHMENTS.maxFrames) * 4 + 64 * 1024;   // a sentence with files (base64)
const BODY_SECONDS = 15, UPLOAD_SECONDS = 300;   // how long a request may take to arrive; photos over a phone's network need longer
const MAX_PHONES = 8;
const MAX_STREAMS = 16;
const FLOOR_TAG = Object.freeze({ survey: '【调研层】', research: '【研究层】', writing: '【写作层】' });
const MAX_SUGGESTIONS = 5;   // coordinator.js and the backend accept up to five tasks on a card
const MAX_TEXT = 4000;
const MAX_SEEN = 3000;
const MAX_ALT = 4;            // a phone's tokens for this computer's other addresses (each address keeps its own in the browser)
const HANDOFF_SECONDS = 120;
const INBOX = 30;             // what was told lately, for the Android app to fetch (it cannot receive Web Push)
const PUSH_DELAY = 4000;   // a change is looked at for notifications this long after it settles
const ASK_WAIT = 20000;    // a permission request (chat-ask.js) still unanswered this long is told: you may be at the computer, about to click it
const HANDS_OFF = Object.freeze(['watch', 'easy', 'full']);   // 我盯着 / 省心托管 / 全交给 AI (settings.js)
const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src blob:; connect-src 'self'; "
    + "frame-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

// What the AI draws itself (renderer/sketch.html) runs in a box of its own: no network, no origin, only inside this page.
const SKETCH_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; "
  + "frame-ancestors 'self'; sandbox allow-scripts";

// A delivered work opened on the phone (works.js) runs in a frame without this page's origin: it cannot read the phone's token or call
// the computer. Its address carries a ticket of its own, because a frame's files are asked for without the token.
const WORK_CSP = "sandbox allow-scripts allow-forms allow-modals; frame-ancestors 'self'";
const WORK_HOURS = 12, MAX_TICKETS = 40;
// Without an origin a page has no localStorage: this stands in for it. What was kept comes in the frame's name, every change goes up
// to the page, which keeps it on this phone (mobile/works.js).
function workStorage() {
  try { void window.localStorage; return; } catch { /* no origin: the stand-in below */ }
  let kept = {};
  try { kept = JSON.parse(window.name) || {}; } catch { /* the first time */ }
  const box = (data, changed) => {
    const has = k => Object.hasOwn(data, k);
    const api = {
      getItem: k => (has(k) ? data[k] : null), key: i => Object.keys(data)[i] ?? null,
      setItem: (k, v) => { data[k] = String(v); changed(); }, removeItem: k => { delete data[k]; changed(); },
      clear: () => { for (const k of Object.keys(data)) delete data[k]; changed(); },
    };
    return new Proxy(api, {
      get: (t, k) => (k === 'length' ? Object.keys(data).length : k in t ? t[k] : data[k]),
      set: (t, k, v) => { t.setItem(k, v); return true; },
      deleteProperty: (t, k) => { t.removeItem(k); return true; },
    });
  };
  const tell = () => { window.name = JSON.stringify(kept); window.parent.postMessage({ saWork: window.name }, '*'); };
  Object.defineProperty(window, 'localStorage', { value: box(kept, tell) });
  Object.defineProperty(window, 'sessionStorage', { value: box({}, () => {}) });
}
const WORK_KEEP = '<script>(' + workStorage + ')()</script>';

const sha = text => crypto.createHash('sha256').update(text).digest('hex');
// a project folder as the phone knows it: a short id, never the path
const { projectId, patrolId, requestNeeds, memberReportState, districtView } = require('./attention');
const { phoneLive, slugOf } = require('./live-rooms');
const PROJECT_ID = /^[0-9a-f]{16}$/;
const token = bytes => crypto.randomBytes(bytes).toString('base64url');
// The short pairing code (2026-12-23): typed in where the camera cannot scan, as on an iPhone's home-screen copy of the page, which
// keeps its own storage apart from Safari's. Eight letters and digits that are not easily mixed up (no 0/O, 1/I/L), 40 bits; it
// lives as long as the QR code, works once, and twenty wrong tries lock pairing until the computer shows a new code.
const SHORT_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const SHORT_LENGTH = 8;
function shortCode() {
  let out = '';
  while (out.length < SHORT_LENGTH) {
    const b = crypto.randomBytes(1)[0];
    if (b < 256 - (256 % SHORT_ALPHABET.length)) out += SHORT_ALPHABET[b % SHORT_ALPHABET.length];   // no modulo bias
  }
  return out;
}
// what a person types, made comparable: case, spaces and dashes do not matter. null: not a short code at all.
function normalShort(text) {
  if (typeof text !== 'string' || text.length > 20) return null;
  const s = text.toUpperCase().replace(/[\s\-·.]/g, '');
  return s.length === SHORT_LENGTH && [...s].every(c => SHORT_ALPHABET.includes(c)) ? s : null;
}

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
// Tailscale (the user's choice for reaching the computer from outside, 2026-11-24): its addresses are 100.64.0.0/10 and
// fd7a:115c:a1e0::/48. They are let in only while this computer has one of them itself, i.e. it is on a tailnet.
function isTailnetAddress(address) {
  if (typeof address !== 'string') return false;
  let a = address.toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
  return /^fd7a:115c:a1e0:/.test(a);
}

function tailnetAddress(interfaces = os.networkInterfaces()) {
  for (const list of Object.values(interfaces)) {
    for (const item of list || []) if (item.family === 'IPv4' && isTailnetAddress(item.address)) return item.address;
  }
  return null;
}

function lanAddress(interfaces = os.networkInterfaces()) {
  for (const list of Object.values(interfaces)) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal && isLocalAddress(item.address) && !item.address.startsWith('169.254.')) return item.address;
    }
  }
  return null;
}

// ---- what the phone sees ------------------------------------------------------------------------------------------------------

const { openCards } = require('./decision-cards');
const MODULE_TONE = { waiting: 'todo', reviewing: 'todo', accepting: 'wait', done: 'done', failed: 'need' };

const needOf = (item, planning) => requestNeeds(item, planning)[0] || null;

// The phone's chat room (2026-12-13): the floors as the room needs them, every list capped and every word cut, so a project with a
// long history cannot make the page heavy. Whatever is not a well-formed record is left out rather than shown broken.
const ROOM_FLOORS = 16, ROOM_CHAT = 30, ROOM_TICKETS = 12, ROOM_THREADS = 40, ROOM_LINES = 12, ROOM_WORDS = 2000;
const roomText = (t, n = ROOM_WORDS) => (typeof t === 'string' ? t.slice(0, n) : '');
const roomId = v => (typeof v === 'string' || typeof v === 'number') && String(v).length <= 120 ? String(v) : null;
const roomAt = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
function roomView(floors, backstage) {
  const list = (Array.isArray(floors) ? floors : []).filter(f => f && roomId(f.id) && typeof f.name === 'string').slice(0, ROOM_FLOORS).map(f => ({
    ...f, name: roomText(f.name, 40),
    chat: (Array.isArray(f.chat) ? f.chat : []).filter(m => m && roomId(m.id) && typeof m.text === 'string' && m.text).slice(-ROOM_CHAT)
      .map(m => ({ id: roomId(m.id), role: m.role === 'user' ? 'user' : 'floor', text: roomText(m.text), at: roomAt(m.at),
        ...(typeof m.who === 'string' && m.who ? { who: m.who.slice(0, 40) } : {}) })),
    tickets: (Array.isArray(f.tickets) ? f.tickets : []).filter(t => t && roomId(t.id) && t.to === f.id && !t.self).slice(-ROOM_TICKETS)
      .map(t => ({ id: roomId(t.id), from: roomId(t.from), to: f.id, text: roomText(t.text, 1000), why: roomText(t.why, 600),
        status: roomText(t.status, 20), at: roomAt(t.at), ...(t.needsUser ? { needsUser: true } : {}),
        ...(t.needsDetail ? { needsDetail: true } : {}), ...(t.needsMaterial ? { needsMaterial: true } : {}) })),
  }));
  const known = new Set(list.map(f => f.id));
  const threads = (Array.isArray(backstage) ? backstage : []).filter(t => t && roomId(t.id) && known.has(t.floor)).slice(-ROOM_THREADS).map(t => ({
    id: roomId(t.id), floor: t.floor, kind: roomText(t.kind, 20), at: roomAt(t.at), title: roomText(t.title, 120),
    lines: (Array.isArray(t.lines) ? t.lines : []).filter(l => l && typeof l.text === 'string').slice(-ROOM_LINES)
      .map(l => ({ who: roomText(l.who, 40), to: roomText(l.to, 40), text: roomText(l.text, 600), at: roomAt(l.at), tone: roomText(l.tone, 20) })),
  }));
  return { floors: list, backstage: threads };
}

function requestView(item, { planning = false, at = 0 } = {}) {
  const work = item.work || null;
  const outline = item.outline || { versions: 0, approved: false };
  let stage = 'planning', words = '还在规划';
  const pr = item.pr || null;
  if (work && work.applied && pr && pr.state === 'open') [stage, words] = ['merge', '在 GitHub 上等你合并'];
  else if (work && work.applied && pr && pr.state === 'merged') [stage, words] = ['applied', '已合并进 GitHub'];
  else if (work && work.applied) [stage, words] = ['applied', '已放进项目文件夹'];
  else if (work && work.finished) [stage, words] = ['finished', '全部做完了'];
  else if (work) [stage, words] = ['working', '做了 ' + work.done + ' / ' + work.total + ' 个模块'];
  else if (outline.approved) [stage, words] = ['approved', '大纲已确认'];
  else if (outline.versions > 0) [stage, words] = ['outline', '大纲等你确认'];
  return { id: String(item.id), text: String(item.text || '').slice(0, 2000), stage, words, done: work ? work.done : 0, total: work ? work.total : 0,
    need: needOf(item, planning), at };
}

const who = d => (d && typeof d.provider === 'string' ? { provider: d.provider, model: typeof d.model === 'string' ? d.model : null } : null);
const parts = list => (list || []).slice(0, 20).map(p => ({ name: String(p.name || ''), what: String(p.what || '') }));

function outlineView(state) {
  const progress = state?.progress;
  // The phone only needs the step, provider and clocks. Free-form model output stays on the computer.
  const safe = progress && { phase: progress.phase, label: progress.label, providerName: progress.providerName,
    stepIndex: progress.stepIndex, stepTotal: progress.stepTotal, startedAt: progress.startedAt,
    phaseStartedAt: progress.phaseStartedAt, lastActivityAt: progress.lastActivityAt, summary: progress.label };
  if (!state?.latest) return safe ? { running: true, version: null, modules: [], questions: [], progress: safe } : null;
  const o = state.latest.outline || {};
  return {
    ...(safe ? { progress: safe } : {}), version: state.latest.version, approved: Boolean(state.approval), running: Boolean(state.running), goal: String(o.goal || ''),
    ...(o.review ? { review: o.review } : {}),
    modules: (o.modules || []).map((m, i) => ({
      index: i, name: String(m.name || ''), what: String(m.what || ''),
      criteria: (m.criteria || []).map(c => String(c.text || '')),
      ...(m.criteria?.some(c => c.trial?.length) ? { trials: m.criteria.filter(c => c.trial?.length).map(c => ({
        criterion: String(c.text || ''), steps: c.trial.map(require('./renderer/trial-steps').describe),
      })) } : {}),
      who: { write: who(m.dispatch && m.dispatch.write), review: who(m.dispatch && m.dispatch.review) },
      parts: parts(m.parts), reuse: (m.reuse || []).slice(0, 10).map(r => String(r.name || '')).filter(Boolean),
    })),
    ...(o.professional ? { professional: o.professional } : {}),
    ...(state.professionalMode && !o.professional ? { needsProfessionalPlan: true } : {}),
    questions: (o.questions || []).map(q => String(typeof q === 'string' ? q : (q && q.text) || '')).filter(Boolean).slice(0, 10),
  };
}

// The pictures the trial run took of a module's page (preview.js), by module: which exist, not the pictures themselves.
function shotsView(records) {
  const out = {};
  for (const [key, r] of Object.entries(records || {})) {
    if (!/^\d{1,3}$/.test(key) || !r || !r.captured || !(r.mobileFile || r.desktopFile)) continue;
    out[key] = { mobile: Boolean(r.mobileFile), desktop: Boolean(r.desktopFile), blank: Boolean(r.blank),
       ...(r.commit && r.points ? { pointable:true } : {}),
      errors: Array.isArray(r.errors) ? r.errors.length : 0, at: Number(r.at) || 0 };
  }
  return out;
}

// Whether 「在 GitHub 上建个私有仓库放代码」 can be offered on the phone's seed card: signed in on the computer, and the last answer.
async function githubAccount(a) {
  if (typeof a.githubView !== 'function') return null;
  const v = await a.githubView().catch(() => null);
  return v && v.login ? { login: String(v.login), repoDefault: v.repoDefault !== false } : null;
}

// A project on GitHub, as the phone sees it: the repository's name and the request's pull request (no folder, no paths beyond the
// changed files' names).
function githubView(g) {
  if (!g || !g.link) return null;
  const pr = g.pr || null;
  const url = u => (typeof u === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(\/pull\/\d+)?$/.test(u) ? u : null);
  return {
    repo: String(g.link.owner) + '/' + String(g.link.repo), branch: String(g.link.branch || 'main'), url: url(g.link.url), delivering: Boolean(g.delivering),
    pr: pr ? { state: ['open', 'merged', 'closed', 'empty', 'none'].includes(pr.state) ? pr.state : 'none', number: Number.isInteger(pr.number) ? pr.number : null,
      ...(pr.degradedReview ? { degradedReview: true } : {}),
      ...(pr.targetDigest ? { targetDigest: pr.targetDigest, head: pr.head } : {}),
      url: url(pr.url), files: (pr.files || []).slice(0, 40).map(f => ({ status: ['A', 'M', 'D'].includes(f.status) ? f.status : 'M', path: String(f.path || '').slice(0, 300) })),
      count: (pr.files || []).length, error: pr.error ? String(pr.error).slice(0, 300) : null, synced: pr.synced !== false } : null,
  };
}

// A survey or writing floor's report as the phone shows it (the computer's report page, mobile/app.js drawReport): where it
// stands, the paper's chapters, the 递单 it waits on, who took over from whom. No file paths: a supplied file is only counted,
// a [[link]] to a file shows its name.
function documentView(d) {
  if (!d || typeof d !== 'object') return null;
  const words = (v, n) => String(v || '').replace(/\[\[([^\]]+)\]\]/g, (_, x) => '「' + path.basename(String(x)) + '」').slice(0, n);
  const facts = d.paper?.evidence?.facts || {};
  const body = text => words(String(text || '').replace(/\{\{(F\d+)\}\}/g, (_, id) => facts[id] ?? id).replace(/\[\[(S\d+)\]\]/g, '[$1]'), 6000);
  const runStart = Number(d.runStartedAt) || 0;
  const relays = (Array.isArray(d.relays) ? d.relays : []).filter(r => r && (!runStart || r.at >= runStart));
  const last = relays.at(-1);
  const member = memberReportState(d);
  return {
    goal: words(d.goal, 300), status: String(d.status || ''), step: String(d.step || ''), error: d.error ? words(d.error, 400) : null,
    waitingForTicket: Boolean(d.waitingForTicket), template: String(d.template || ''),
    ...(member ? { deep: { by: 'gemini-member', status: 'waiting', memberState: member,
      ...(member === 'running' && d.deep.reason ? { waitingForBrowser: true } : {}) } } : {}),
    handoff: d.paper ? '' : words(d.handoff, 12000),
    author: d.author || null, reviewer: d.reviewer || null, feedback: words(d.feedback, 300),
    relay: last ? { step: words(last.step, 40), from: last.from || null, to: last.to || null, reason: words(last.reason, 160), count: relays.length } : null,
    advice: (Array.isArray(d.advice) ? d.advice : []).slice(0, 6).map(a => words(a, 300)),
    notes: (Array.isArray(d.userNotes) ? d.userNotes : []).slice(-6).reverse().map(n => ({ note: words(n.note, 400), files: Array.isArray(n.files) ? n.files.length : 0 })),
    paper: d.paper && Array.isArray(d.paper.sections) ? { title: words(d.paper.title, 200), sections: d.paper.sections.map(c => {
      const full = c.body ? String(c.body).replace(/\{\{(F\d+)\}\}/g, (_, id) => facts[id] ?? id).replace(/\[\[(S\d+)\]\]/g, '[$1]') : '';
      return {
        title: words(c.title, 120), body: full ? body(c.body) : '', ...(full.length > 6000 ? { truncated: true } : {}),
        author: c.author || null, reviewer: c.reviewer || null, relayed: Boolean(c.relayed),
        proof: Boolean(c.proof?.decision && c.proof.decision !== 'ALLOW'),
      };
    }),
    ...(d.paper.mockReview ? { mockReview: { status: String(d.paper.mockReview.status || ''), decision: words(d.paper.mockReview.decision || d.paper.mockReview.editor?.decision || '', 80),
      comments: Array.isArray(d.paper.mockReview.comments) ? d.paper.mockReview.comments.length : 0 } } : {}),
    ...(d.paper.rebuttal ? { rebuttal: { total: (d.paper.rebuttal.items || []).length,
      done: (d.paper.rebuttal.items || []).filter(i => i.status === 'done').length } } : {}),
    } : null,
    ...(d.field ? { field: { stage: String(d.field.stage || ''), verdict: String(d.field.verdict || ''),
      papers: Array.isArray(d.field.notes) ? d.field.notes.length : Number(d.field.papers || 0),
      reason: words(d.field.reason || '', 300) } } : {}),
    tickets: (Array.isArray(d.waitingTickets) ? d.waitingTickets : []).slice(0, 8).map(t => ({
      id: String(t.id), to: String(t.to || ''), toName: words(t.toName, 40), text: words(t.text, 600), decision: words(t.decision, 300),
      ...(t.needsUser ? { needsUser: true } : {}), ...(t.needsDetail ? { needsDetail: true } : {}), ...(t.needsMaterial ? { needsMaterial: true } : {}),
    })),
  };
}

function workView(state, shots = {}) {
  if (!state) return null;
  return {
    goal: String(state.goal || ''), finished: Boolean(state.finished), applied: Boolean(state.applied),
    active: Boolean(state.grant && state.grant.active), expiresAt: state.grant ? state.grant.expires_at : null,
    live: Boolean(state.live), other: false,   // several requests may be worked on at once now
    runs: (state.runs || []).slice(0, 20).map(r => ({ module: r.module, kind: r.kind === 'write' ? 'write' : 'review', provider: typeof r.provider === 'string' ? r.provider : null })),
    messages: (state.messages || []).slice(-50).map(x => ({ number: x.number, from: x.from, to: x.to })),
    assistant: typeof state.assistant === 'string' ? state.assistant : null,   // the gatekeeper: the project assistant's AI
    github: githubView(state.github),
    decisions: openCards(state),   // 决定卡片 still open (docs/desktop-decision-cards.md)
    modules: (state.modules || []).map(m => ({
      index: m.index, name: String(m.name || ''), what: String(m.what || ''), state: m.state, tone: MODULE_TONE[m.state] || 'todo',
      words: String(m.plain || ''), working: Boolean(m.working), reason: m.reason ? String(m.reason) : null,
      problems: (m.problems || []).map(p => String(typeof p === 'string' ? p : (p && (p.text || p.problem)) || '')).filter(Boolean).slice(0, 10),
      criteria: (m.criteria || []).map(c => ({ index: c.index, text: String(c.text || ''), result: c.result === undefined ? null : c.result,
        decidedBy: c.decided_by || null })),
      who: { write: who(m.dispatch && m.dispatch.write), review: who(m.dispatch && m.dispatch.review) }, round: m.round || 0,
      ...(m.professional && Array.isArray(m.professional.files) ? { professional: m.professional } : {}),
      parts: parts(m.planned), shot: shots[String(m.index)] || null,
      // for the office building: who waits for whom, which expert each job follows, the extra jobs
      after: (m.after || []).slice(0, 20).map(String), waiting_for: (m.waiting_for || []).slice(0, 20).map(String),
      roles: { write: m.roles && m.roles.write ? String(m.roles.write) : null, review: m.roles && m.roles.review ? String(m.roles.review) : null },
      extras: (m.extras || []).slice(0, 6).map(x => ({ name: String(x.name || ''), kind: x.kind === 'check' ? 'check' : 'act', provider: typeof x.provider === 'string' ? x.provider : null })),
      steps: (m.steps || []).slice(-12).map(st => ({ kind: st.kind === 'review' ? 'review' : st.extra || 'write', role: st.role ? String(st.role) : null,
        provider: typeof st.provider === 'string' ? st.provider : null, model: typeof st.model === 'string' ? st.model : null,
        outcome: st.outcome || null, summary: st.summary ? String(st.summary).slice(0, 400) : null,
        at: st.finished_at || st.started_at || null })),
    })),
  };
}

// ---- the project assistant (2026-11-26): the first page's box, for every project at once ---------------------------------------
// A word that names a project goes to that project's coordinator (its own AI answer). A question about how things stand, with no
// project named, is answered here from every project's state, at once and without an AI, each line with the way to that project.
// Anything else (something to do) asks which project it is for. projects: [{ id, name, views: [requestView] , working }].
const ASKING = /[？?吗呢]\s*$|进度|做到|怎么样|多少|哪些|几个|几条|什么时候|有没有|还要|完成了|做完|卡住|等我|在做什么|在忙/;
function statusQuestion(text) {
  const q = text.trim().replace(/[？?。！!]+$/, '').replace(/^(请|帮我|请帮我)?(看一下|看看|查一下|汇报一下)?/, '').trim();
  if (statusQueryScope(q)) return true;
  return /^(?:(?:我|我的|现在|各个|各|所有|这个|这些|小区|项目|进度|进展|的|楼层|研究层|调研层|写作层|运营层|开发层|[1-9]\s*[楼层Ff]|目前|最近)\s*)*(?:做到哪(?:一步|里)?了?|怎么样了?|有哪些进展|要我(?:看|处理|确认|决定)的(?:事)?|有什么(?:事)?(?:需要|要|等)我(?:看|处理|确认|决定|拍板)的?|哪些(?:事|项目)?(?:需要|要|等)我(?:看|处理|确认|决定|拍板)?|楼况|交接包|实验结果|几层|卡在哪(?:里|一步)?了?)$/.test(q);
}
// 「额度还够吗」「还剩多少额度」「哪个需求花得最多」; a longer sentence that only mentions the quota is something else.
function quotaQuestion(text) {
  const q = text.trim().replace(/[？?。！!\s]+$/, '');
  return q.length <= 30 && !/帮我(?:做|写|加)|功能|页面/.test(q)
    && (/额度.{0,12}(?:够|剩|多少|怎么样|情况|用完)|(?:够|剩|多少|看看?|查).{0,8}额度/.test(q) || /(?:哪|谁|什么).{0,10}花得?(?:的)?(?:最多|最贵)/.test(q));
}
function assistantRoute(text, projects) {
  const matches = projects.filter(p => p.name && text.includes(p.name)).sort((a, b) => b.name.length - a.name.length);
  const named = matches[0], sameName = named && matches.filter(p => p.name === named.name);
  if (sameName?.length > 1) {
    return { kind: 'select', reply: '有几个项目都叫「' + named.name + '」，你指的是哪一个？',
      choices: sameName.map((p, i) => ({ project: p.id, name: p.name + ' · ' + (p.brief?.goal || (p.current ? '电脑上打开的' : '项目 ' + (i+1))) })) };
  }
  const explicit = statusQuestion(named ? text.replace(named.name, '') : text);
  if (named?.brief && explicit) return { ...briefAnswer([named], true, text), explicit };
  if (named) return { kind: 'project', project: named };
  const instruction = /^(请|帮我|给|做一个|做个|把|加|实现|新增|修改|开发|设计)/.test(text);
  if (!explicit && (!ASKING.test(text) || instruction)) {
    return { kind: 'ask', reply: '这件事要放进哪个项目？点一个，我交给那个项目的总管。', choices: projects.map(p => ({ project: p.id, name: p.name })) };
  }
  if (projects.length && projects.every(p => p.brief)) return { ...briefAnswer(projects, false, text), explicit };
  const links = [];
  let waits = 0, live = 0;
  for (const p of projects) {
    const need = p.views.filter(v => v.need);
    waits += need.length;
    live += p.working || 0;
    for (const v of need) links.push({ project: p.id, request: v.id, name: p.name, words: v.need.words, text: v.text.slice(0, 40) });
    if (!need.length && p.working) links.push({ project: p.id, request: null, name: p.name, words: p.working + ' 条正在做', text: '' });
  }
  const done = projects.reduce((sum, p) => sum + p.views.filter(v => v.stage === 'finished' || v.stage === 'applied').length, 0);
  const total = projects.reduce((sum, p) => sum + p.views.length, 0);
  let reply = projects.length + ' 个项目，' + total + ' 条需求里做完了 ' + done + ' 条。';
  reply += live ? '现在有 ' + live + ' 条正在做。' : '现在没有在做的。';
  reply += waits ? '有 ' + waits + ' 件事等你看一眼：' : '没有要你处理的事，可以放心走开。';
  return { kind: 'summary', reply, links: links.slice(0, 12) };
}

async function projectViews(a, projects, state) {
  projects ??= await a.listProjects();
  state ??= projects.some(p => !p.brief) ? await a.appState() : {};
  const live = Array.isArray(state.working) ? state.working : state.working ? [state.working] : [];
  const working = new Set(live.map(w => String(w.request))), planning = new Set((state.planningNow || []).map(String));
  return projects.map(p => {
    const project = { id: projectId(p.folder), folder: p.folder, name: String(p.name || ''), current: Boolean(p.current), archived: Boolean(p.archived) };
    if (p.brief) return { ...project, brief: p.brief };
    const views = (p.items || []).map(item => requestView(item, { planning: planning.has(String(item.id)) }));
    return { ...project, views, working: views.filter(v => working.has(v.id)).length };
  });
}

// The project assistant's answer, the same on the phone and on the computer (the box above the computer's projects list):
// actions as for PhoneLink (appState, listProjects, sendCoordinator or submitRequest). body: { text, project? | folder? } where a
// project (the phone, by its short id) or a folder (the computer) is the one the user picked after "放进哪个项目？".
// Gives { reply, from?, links: [{ project, folder, request, name, words, text }], choices: [{ project, folder, name }], made? }.
async function askAssistant(a, body, { fail = (status, words) => Object.assign(new Error(words), { status }) } = {}) {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw fail(400, '请先写下你想问什么');
  if (text.length > MAX_TEXT) throw fail(400, '内容太长了（最多 ' + MAX_TEXT + ' 个字），请分几次发');
  // 「把某项目从列表移除」「放回来」 (project-shelf.js): done here, no AI; picked is the project tapped on its own choices
  const shelf = await a.shelf?.(text, body.project ?? body.folder ?? null);
  if (shelf) return shelf;
  doing.say('正在理解你的意思');
  // A fragment or an answer on a card needs expert notes and project names, never every project's live ledger.
  const guide = require('./idea-guide');
  // 额度够不够、谁花得最多 (quota-map.js): read off the picture itself, no AI
  if (a.quotaReport && body.project == null && body.folder == null && quotaQuestion(text)) { doing.say('正在看各家的额度'); return a.quotaReport(); }
  if (a.guideIdea && body.project == null && body.folder == null &&
      !statusQuestion(text) && !/(?:进度|怎么样了|花了多少|牵线|转交|借用|想用.{1,60}(?:成果|资料|数据))/.test(text)) {
    const answer = await a.guideIdea({text,ref:body.ref || null,classify:true,history:body.history});
    if (answer) {
      const choices = await Promise.all(answer.choices.map(async c=>({...c,folder:await a.folderFor?.(c.project)})));
      const sure = surely(answer, text);
      if (sure) {
        const list = await projectViews(a);
        const p = list.find(x => x.id === sure);
        if (p && !p.brief?.folderMissing) return handTo(a, p, text, true);
      }
      return {...answer,choices};
    }
  }
  const buildings = a.districtReport ? await a.listProjects({allRooms:true}) : undefined;
  const list = await projectViews(a,buildings);
  const folderOf = id => (list.find(p => p.id === id) || {}).folder;
  let route;
  const byId = body.project !== undefined && body.project !== null, byFolder = body.folder !== undefined && body.folder !== null;
  if (byId || byFolder) {
    const chosen = list.find(p => (byId ? typeof body.project === 'string' && p.id === body.project : p.folder === body.folder));
    if (!chosen) throw fail(404, '这个项目在电脑上找不到了');
    route = chosen.brief && statusQuestion(text.replace(chosen.name, '')) ? briefAnswer([chosen], true, text) : { kind: 'project', project: chosen };
  } else route = assistantRoute(text, list);
  if (a.guideIdea) {
    const relay = await a.districtInquiry?.(list,text,route.kind === 'project' && (byId || byFolder) ? route.project.folder : null);
    if (relay) return {reply:relay,links:[],choices:[]};
    const money = /(?:花了|花费|开销|账单|支出).{0,8}(?:多少|怎么样|如何|多少钱)|(?:花费|开销|账单|支出)[？?。 ]*$/.test(text);
    if (a.districtReport && money && !guide.intent(text)) {
      const named = list.filter(p=>text.includes(p.name));
      if (named.length <= 1) { doing.say('正在汇总花费'); return a.districtReport(named[0]?.id || null,buildings); }
    }
    const general = /^(?:(?:现在|各个|所有|各栋|项目|楼|小区|都|的)\s*)*(?:怎么样了?|进展如何|花了多少钱|花费多少|有什么要我看的)[？?。 ]*$/.test(text);
    const floorAsk = list.some(p => p.brief?.floors && floorScope(text, p.brief.floors).asked);   // 「研究层怎么样了」: that floor, not every project
    if (a.districtReport && !floorAsk && (general || (route.explicit && !byId && !byFolder && !list.some(p=>text.includes(p.name)))))
      { doing.say('正在汇总各栋楼的进度'); return a.districtReport(null,buildings); }
    if (!byId && !byFolder && !route.explicit && route.kind !== 'select') {
      const answer = await a.guideIdea({text,ref:body.ref || null,classify:true,history:body.history});
      const sure = answer && surely(answer, text), target = sure && list.find(p => p.id === sure);
      if (target && !target.brief?.folderMissing) return handTo(a, target, text, true);
      if (answer) return {...answer,choices:answer.choices.map(c=>({...c,folder:folderOf(c.project)}))};
    }
  }
  // Anything that is not a question about how things stand, and every answer in a conversation about an idea, goes to the idea
  // assistant (an AI): it asks, sums the idea up as a seed, or says which project it belongs to. Without an AI, or when its answer
  // cannot be read, the old way stays: which project is it for?
  const history = (Array.isArray(body.history) ? body.history : []).filter(m => m && (m.role === 'me' || m.role === 'ai') && typeof m.text === 'string')
    .slice(-10).map(m => ({ role: m.role, text: m.text.slice(0, 1000), idea: Boolean(m.idea) }));
  const inIdea = history.length > 0 && history[history.length - 1].idea;
  if (!a.guideIdea && typeof a.ideaTurn === 'function' && !byId && !byFolder && (route.kind === 'ask' || (inIdea && route.kind === 'summary' && !route.explicit && !statusQuestion(text)))) {
    let idea = null;
    try { idea = await a.ideaTurn({ text, history, projects: list.map(p => p.name) }); } catch { idea = null; }
    if (idea) {
      const target = idea.project && list.find(p => p.name === idea.project || idea.project.includes(p.name));
      const out = { reply: idea.reply, idea: true, by: idea.by || null, seed: idea.seed || null, links: [], choices: [] };
      if (target) {
        out.seed = null;
        out.choices = [target, ...list.filter(p => p !== target)].map(p => ({ project: p.id, folder: p.folder, name: p.name }));
      }
      return out;
    }
    if (!list.length) return { reply: '先在「AI 助手」里连上一个 AI，我就能陪你把这个想法聊清楚，再帮你建成项目。', links: [], choices: [] };
  }
  if (route.kind !== 'project') {
    return { reply: route.reply, links: (route.links || []).map(l => ({ ...l, folder: folderOf(l.project) })),
      choices: (route.choices || []).map(c => ({ ...c, folder: folderOf(c.project) })), ...(route.blocks?.length ? { blocks: route.blocks } : {}) };
  }
  const p = route.project;
  if (p.brief?.folderMissing) return { reply: '「' + p.name + '」的文件夹暂未连接，接上后就能继续。', links: [], choices: [] };
  return handTo(a, p, text, false);
}

// 认准了是哪个项目（2026-12-18 用户选「认准了直接转，认不准给选项」）：小区总管的 AI 判断这句话说的是某个已有项目（kind route，只指了一个），
// 又不是要另开新项目，就不再出「放进哪个项目」的按钮，直接交给那个项目的总管，由它再交给具体的层；只有拿不准时才给选项。
const NEW_PROJECT = /新项目|新建|另开|另起|再做一个|开个新|重新做一个|建一个/;
function surely(answer, text) {
  if (!answer || answer.seed || answer.card || !Array.isArray(answer.choices) || answer.choices.length !== 1) return null;
  if (NEW_PROJECT.test(text)) return null;
  return typeof answer.choices[0].project === 'string' ? answer.choices[0].project : null;
}
// The words go to project p's coordinator (it decides which floor does it). auto: the 小区总管 recognised the project by itself, so
// the reply says so (「交给了谁」), with the floor the coordinator put the new request on. forwarded (always, 2026-12-19 用户要截图里那行
// 「已发送给 某项目 ›」): where it went, for that line above the answer.
async function handTo(a, p, text, auto) {
  const told = auto ? '听出来是「' + p.name + '」的事，已交给它的总管' : '';
  const noted = (made, floorName) => ({ reply: (told || '记下了，交给「' + p.name + '」的总管') + (floorName ? '，放在「' + floorName + '」去做。' : '去规划。'),
    made: made.id, choices: [], forwarded: { project: p.id, name: p.name, ...(floorName ? { floorName } : {}), ...(auto ? { auto: true } : {}) },
    links: [{ project: p.id, folder: p.folder, request: made.id, name: p.name, words: made.words, text: made.text.slice(0, 40) }] });
  if (typeof a.sendCoordinator !== 'function') return noted(requestView(await a.submitRequest(text, p.folder)), null);
  doing.say('正在交给「' + p.name + '」的总管');
  const res = await a.sendCoordinator(text, p.folder);
  if (res.created) return noted(requestView(res.created), typeof res.floorName === 'string' ? res.floorName.slice(0, 40) : null);
  const said = String(res.reply || '').slice(0, 1000);
  const body = typeof res.body === 'string' ? res.body : null;
  return { reply: told ? told + '。它说：' + said : said, ...(body ? { body: told ? told + '。它说：\n' + body : body,
    guessed: (res.guessed || []).map(n => (told ? n + 1 : n)) } : {}), ...(res.ways ? { ways: res.ways } : {}), ...(res.across ? { across: res.across } : {}), from: p.name, choices: [], forwarded: { project: p.id, name: p.name, ...(auto ? { auto: true } : {}) },
    links: [{ project: p.id, folder: p.folder, request: null, name: p.name, words: '打开这个项目', text: '' }] };
}

// A seed the person agreed to turn into a project: a new folder (the computer's own place for them), the seed as its first request.
// Gives { folder, project, name, request }.
// repo: the person ticked 「在 GitHub 上建个私有仓库放代码」, with this name ('' = the suggested one); null = no repository.
async function foundProject(a, seed, { repo = null, fail = (status, words) => Object.assign(new Error(words), { status }) } = {}) {
  const { cleanSeed } = require('./coordinator');
  const clean = cleanSeed(seed);
  if (!clean) throw fail(400, '这个雏形还缺名字或最核心的一件事');
  if (typeof a.foundProject !== 'function') throw fail(404, '不支持的操作');
  if (repo !== null && (typeof repo !== 'string' || !/^[A-Za-z0-9._-]{0,100}$/.test(repo))) throw fail(400, '仓库名只能用英文字母、数字和横线');
  const made = await a.foundProject(clean, { repo });
  return { folder: made.folder, project: projectId(made.folder), name: made.name, request: made.request,
    ...(made.intake ? {intake:made.intake} : {}),
    github: made.github ? { url: made.github.url, repo: made.github.owner + '/' + made.github.repo } : null, githubError: made.githubError || null };
}

// ---- the server ---------------------------------------------------------------------------------------------------------------

// The scopes of a start approval, the same three the computer's dialog offers (permits.js, main.js).
const SCOPES = Object.freeze([
  Object.freeze({ kind: 'project', label: '开工（这个项目 7 天内不再问）' }),
  Object.freeze({ kind: 'request', label: '开工（这条需求做完为止）' }),
  Object.freeze({ kind: 'hours', label: '开工（先做 2 小时）' }),
]);

const pick = (value, keys) => Object.fromEntries(keys.map(k => [k, Boolean(value && value[k])]));

// The QR code for the pairing address, as an SVG (qrcode-generator, MIT; made here, nothing goes over the network).
function qrSvg(text) {
  const qrcode = require('qrcode-generator');
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 6, margin: 4, scalable: true });
}

class PhoneLinkError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// What a notification says (2026-12-22 用户：手机上直接拍板): the question itself, then what is recommended and the other ways, so you know
// what you are about to choose before opening it. null: the card has nothing to choose there and then (only 「去看…」).
const cutTo = (text, max) => { const chars = Array.from(String(text || '').replace(/\s+/g, ' ').trim()); return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join(''); };
function cardWords(card, where) {
  if (!card || card.options.length < 2) return null;
  const labels = card.options.map(o => cutTo(o.label, 24)), rec = card.recommended;
  const ways = rec === null ? '可以选：' + labels.join(' / ') : '推荐：' + labels[rec] + '\n也可以：' + labels.filter((_, i) => i !== rec).join(' / ');
  return { title: cutTo(card.question, 60), body: where + '\n' + ways };
}
const PHONE_ACTS = Object.freeze(['apply', 'rent', 'pay', 'limit']);
function askWords(ask, allowed) {
  return { title: cutTo(ask.message, 60), body: allowed ? '电脑在等你点头，点开就能选：' + ask.buttons.map(b => cutTo(b, 24)).join(' / ') : '电脑在等你点头，这件要到电脑上点' };
}

class PhoneLink {
  // actions: { appState, listRequests, submitRequest, outlineState, startWords, approveOutline, workState, startWork, stopWork,
  //   decide, retry, reviseOutline }, each async. startWords(request) gives the same explanation the computer's start dialog shows
  //   ({ title, detail, covered, requestWords }): covered = an approval already covers it (one confirm, no scope to pick); otherwise
  //   the phone asks for the scope with the computer's own choices (SCOPES) and passes it to approveOutline / startWork.
  //   The user chose (2026-11-24) that the phone may approve the start too; allowStart: false turns that off.
  // Optional actions: listMessages(folder) (the project coordinator's conversation), setHandsOff(level), shots(request) /
  //   shot(request, module, which) (the trial run's pictures), muted(folder) (免打扰: no notifications for that project).
  // push: a Push (push.js) or a fake for tests; made on first use otherwise.
  constructor({ dataDir, actions, allowStart = true, now = () => Date.now(), interfaces, push = null, onPaired = null } = {}) {
    if (!dataDir || !actions) throw new Error('dataDir and actions are required');
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'phones.json');
    this.stateFile = path.join(dataDir, 'phone-state.json');
    this.actions = actions;
    this.onPaired = onPaired;       // (name): a phone just scanned its way in
    this.allowStart = allowStart === true;
    this.now = now;
    this.interfaces = interfaces;
    this.pairCode = null;            // { hash, expires }
    this.streams = new Set();
    this.compressedPages = new Map();
    this.submitted = new Map();      // phone-made id -> the stored request (a draft sent again after the computer was away)
    this.failures = 0;
    this.tickets = new Map();        // /w/<ticket>/: a work opened on a phone -> { site, phone, until }
    this.handoffs = new Map();       // one-time codes that carry a paired phone over to another of this computer's addresses
    this.server = null;
    this.pending = null;             // notify(): changes coalesced, at most one push a second
    this.publicUrl = null;           // https://name.tailnet.ts.net while 在外面也能用 is on (tailnet.js): the QR code uses it
    this.phones = this._load();
    this.pusher = push;
    this.pushTimer = null;
    this.askTimer = null;            // when a permission request will have waited long enough to be told
    this.checking = null;
    // seen: request id -> when this computer first saw it (requests carry no time; the phone's conversation is put in order by
    // it). alerted: what the phone has been told about already ("project:request:kind:count"), so each thing is told once.
    const kept = this._loadState();
    this.seen = kept.seen;
    this.alerted = kept.alerted;
    this.legacyAlerts = kept.legacyAlerts === true;
    // the Android app cannot receive Web Push: it asks every so often what was told since (inbox), and shows it itself
    this.inbox = kept.inbox;
  }

  _loadState() {
    try {
      const v = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      const seen = v && v.seen && typeof v.seen === 'object' ? v.seen : {};
      const inbox = Array.isArray(v.inbox) ? v.inbox.filter(m => m && Number.isSafeInteger(m.seq) && typeof m.title === 'string').slice(-INBOX) : [];
      return { seen, inbox, legacyAlerts: Array.isArray(v.alerted) && v.alertVersion !== 2, alerted: Array.isArray(v.alerted) ? new Set(v.alerted.filter(k => typeof k === 'string')) : null };
    } catch {
      return { seen: {}, alerted: null, inbox: [] };
    }
  }

  _saveState() {
    const ids = Object.keys(this.seen);
    if (ids.length > MAX_SEEN) for (const id of ids.slice(0, ids.length - MAX_SEEN)) delete this.seen[id];
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      writeStateJson(this.stateFile, { seen: this.seen, alertVersion: this.legacyAlerts ? 1 : 2, alerted: this.alerted ? [...this.alerted] : null, inbox: this.inbox });
    } catch { /* only the order and the notifications suffer */ }
  }

  // When each request was first seen. The ones there before this was kept at all count as older than any conversation.
  _stamp(ids) {
    const first = Object.keys(this.seen).length === 0;
    let changed = false;
    for (const id of ids) {
      if (!Object.prototype.hasOwnProperty.call(this.seen, id)) { this.seen[id] = first ? 0 : this.now(); changed = true; }
    }
    if (changed) this._saveState();
  }

  _push() {
    if (!this.pusher) this.pusher = new Push({ dir: this.dataDir });
    return this.pusher;
  }

  _load() {
    try {
      const list = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return Array.isArray(list) ? list.filter(p => p && (p.role === undefined || p.role === 'owner' || (p.role === 'member' && Array.isArray(p.projects))) && typeof p.id === 'string' && /^[0-9a-f]{64}$/.test(p.hash)).map(p => ({ ...p,
        ...(Array.isArray(p.alt) ? { alt: p.alt.filter(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)).slice(-MAX_ALT) } : {}) })).slice(0, MAX_PHONES) : [];
    } catch {
      return [];
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, this.phones, 1);
  }

  // Listens on the given port (the same one every time, so a page saved to the phone's home screen keeps working); when that port is
  // taken, on any free port.
  async start(port = 0, host = '0.0.0.0') {
    if (this.server) return this.address();
    const listen = at => new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this._serve(req, res).catch(error => this._fail(res, error)));
      server.headersTimeout = 10000;
      server.requestTimeout = UPLOAD_SECONDS * 1000;   // the longest any request may take; _body holds the ordinary ones to BODY_SECONDS
      server.once('error', reject);
      server.listen(at, host, () => { server.off('error', reject); resolve(server); });
    });
    try {
      this.server = await listen(port);
    } catch (error) {
      if (!port || error.code !== 'EADDRINUSE') throw error;
      this.server = await listen(0);
    }
    this._checkSoon();   // what came to wait while the link was off is told now
    return this.address();
  }

  running() { return Boolean(this.server); }

  // The fixed public address (Tailscale Funnel, tailnet.js) or null. Requests through it come from the Tailscale program on this
  // computer (127.0.0.1) with this exact host name; nothing else changes: every call still needs the pairing code or a token.
  setPublic(url) {
    this.publicUrl = typeof url === 'string' && /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(url) ? url : null;
  }

  address() {
    if (!this.server) return null;
    // the QR code carries the Tailscale address when there is one: it works at home and away alike, so one code is enough
    const tailscale = tailnetAddress(this.interfaces);
    const lan = lanAddress(this.interfaces);
    return { port: this.server.address().port, host: tailscale || lan, via: tailscale ? 'tailscale' : lan ? 'lan' : null, tailscale, lan };
  }

  // Every address a paired phone can reach this computer at, the best first: the fixed public one (works at home and away, and
  // is https, so notifications work), then the Tailscale one, then the home Wi-Fi one. The phone remembers them all and moves
  // over by itself (handoff), so leaving home or the router handing out a new address needs no new QR code.
  addresses() {
    const at = this.address();
    if (!at) return [];
    return [this.publicUrl, at.tailscale && 'http://' + at.tailscale + ':' + at.port, at.lan && 'http://' + at.lan + ':' + at.port].filter(Boolean);
  }

  async stop() {
    clearTimeout(this.pending);
    this.pending = null;
    clearTimeout(this.pushTimer);
    this.pushTimer = null;
    clearTimeout(this.askTimer);
    this.askTimer = null;
    for (const s of this.streams) s.end();
    this.streams.clear();
    this.compressedPages.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise(resolve => server.close(() => resolve()));
  }

  // A new one-time code and the address the QR code carries. An earlier code stops working.
  pairing({ role = 'owner', projects = [] } = {}) {
    if (!['owner', 'member'].includes(role) || (role === 'member' && (!Array.isArray(projects) ||
        !projects.length || projects.length > 20 || !projects.every(id => typeof id === 'string' && PROJECT_ID.test(id)))))
      throw new PhoneLinkError(400, '请选择成员可录入的项目');
    const at = this.address();
    if (!at) throw new Error('phone link is not running');
    if (!at.host && !this.publicUrl) throw new PhoneLinkError(503, '这台电脑没有连上 Wi-Fi 或局域网，也没有打开 Tailscale');
    const code = token(16), short = shortCode();
    this.failures = 0;
    this.pairCode = { role, projects: role === 'member' ? [...new Set(projects)] : [], hash: sha(code), short: sha(short), expires: this.now() + PAIR_MINUTES * 60000 };
    const url = (this.publicUrl ? this.publicUrl : 'http://' + at.host + ':' + at.port) + '/#pair=' + code;
    // short: the same pairing, to type in on the phone (shown as ABCD-2345); either one used ends both
    return { url, svg: qrSvg(url), short: short.slice(0, 4) + '-' + short.slice(4), expiresAt: this.pairCode.expires, via: this.publicUrl ? 'public' : at.via };
  }

  devices() {
    return this.phones.map(p => ({ id: p.id, role: p.role || 'owner', name: p.name, pairedAt: p.pairedAt, lastSeen: p.lastSeen || null }));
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
  // Planning reports progress many times a second: the pushes are coalesced, at most one a second (the phone reloads on each).
  _safeWrite(stream, line) {
    if (!stream || stream.destroyed || stream.writableEnded) { this.streams.delete(stream); return false; }
    try { stream.write(line); return true; }
    catch { this.streams.delete(stream); return false; }
  }

  notify(kind, request = null) {
    if (kind === 'requests' && typeof request === 'string' && request) this._stamp([request]);
    this._checkSoon();
    if (!this.server || !this.streams.size || this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = null;
      const line = 'data: ' + JSON.stringify({ kind: String(kind), request: request === null ? null : String(request), at: this.now() }) + '\n\n';
      for (const s of [...this.streams]) this._safeWrite(s, line);
    }, 1000);
    if (this.pending.unref) this.pending.unref();
  }

  // One phone only, at once (not coalesced, and not a reason to reload): what its coordinator is doing now.
  // (named apart from the push _tell below: the same name made the later one win, so this never reached the phone, 2026-12-18)
  _toPhone(id, message) {
    const line = 'data: ' + JSON.stringify(message) + '\n\n';
    for (const s of [...this.streams]) if (s.phone === id) this._safeWrite(s, line);
  }

  // What the work writes and prints while it runs (live-words.js, a training's numbers): at once, to the owner's phones only
  stream(message) {
    if (!this.server || !this.streams.size) return;
    const line = 'data: ' + JSON.stringify(message) + '\n\n';
    for (const s of [...this.streams]) if (this.phones.find(p => p.id === s.phone && (p.role || 'owner') === 'owner')) this._safeWrite(s, line);
  }

  // ---- notifications on the phone (push.js) ----------------------------------------------------------------------------------
  // After things settle, every project is looked at; what newly waits for the user is told to each phone that turned
  // notifications on. Runs whether or not the phone's page is open, while the phone link is on.

  _checkSoon() {
    if (!this.server || this.pushTimer || !this.phones.some(p => p.push || p.inbox)) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      this.checkNow().catch(() => {});
    }, PUSH_DELAY);
    if (this.pushTimer.unref) this.pushTimer.unref();
  }

  async checkNow() {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      const a = this.actions;
      if (!a.listProjects) return [];
      const s = a.districtInputs ? a.districtInputs() : await a.appState();
      const projects = await a.listProjects({allRooms:true});
      const folders = new Map(projects.map(p => [projectId(p.folder), p.folder]));
      const muted = new Set(projects.filter(p => a.muted?.(p.folder)).map(p => projectId(p.folder)));
      const now = new Set(), fresh = [], previous = this.alerted;
      const oldRooms = new Set();
      if (this.legacyAlerts) for (const key of [...(previous || [])]) {
        if (key.startsWith('patrol:')) previous.add('patrol:' + patrolId(key.slice(7)));
        else if (/^[0-9a-f]{16}:/.test(key)) oldRooms.add(key.slice(0,key.lastIndexOf(':')));
      }
      const view = districtView(projects, s);
      for (const id of view.held || []) now.add(id);   // set aside (request-snooze.js): told by its own reminder, not as news
      for (const it of view.items) {
        if (muted.has(it.project)) continue;
        now.add(it.id);
        if (previous && !previous.has(it.id) && !oldRooms.has([it.project,it.request,it.kind].join(':'))) fresh.push({
          pid: it.project, project: it.projectName, id: it.request, text: it.text || it.label,
          need: { words: it.label }, key: it.project && it.request ? undefined : it.id, card: homeCards([it], projects, { phone: true })[0] || null,
        });
      }
      for (const ask of this._asksWaiting()) {   // 权限请求 (chat-ask.js): the page shows it as a card at once when opened
        const key = 'ask:' + ask.id;
        now.add(key);
        if (previous && !previous.has(key)) fresh.push({ project: '电脑在等你点头', key: 'ask' + ask.id, ask });
      }
      const first = this.alerted === null;   // the very first look only learns what already waits
      this.legacyAlerts = false; this.alerted = now;
      this._saveState();
      if (first || !fresh.length) return [];
      const short = t => (Array.from(t).length > 40 ? Array.from(t).slice(0, 39).join('') + '…' : t);
      // live: the Live Updates (phoneLive) about the same things; an Android 16 phone showing those rings on them instead of adding one
      const liveOf = f => (f.id && folders.has(f.pid) ? slugOf(folders.get(f.pid), f.id) : null);
      const lives = list => { const ids = list.map(liveOf); return ids.every(Boolean) ? { live: ids } : {}; };
      const messages = fresh.length > 3
        ? [{ title: '有 ' + fresh.length + ' 件事等你处理', body: [...new Set(fresh.map(f => f.project))].join('、'), url: '/', tag: 'many', ...lives(fresh) }]
        : fresh.map(f => ({ ...(f.ask ? askWords(f.ask, this.allowStart) : cardWords(f.card, f.project + ' · ' + short(f.text)) || { title: f.need.words, body: f.project + ' · ' + short(f.text) }),
          url: f.pid && f.id ? '/#open=' + f.pid + ':' + f.id : '/', tag: f.key || f.pid + f.id, ...lives([f]) }));
      for (const m of messages) await this._tell(m);
      return messages;
    })();
    try { return await this.checking; } finally { this.checking = null; }
  }

  // The permission requests to tell: those that have waited ASK_WAIT. A younger one is looked at again when it has.
  _asksWaiting() {
    const asks = this.actions.asks?.() || [], age = q => this.now() - (q.at || 0);
    const young = asks.filter(q => age(q) < ASK_WAIT);
    clearTimeout(this.askTimer);
    this.askTimer = null;
    if (young.length && this.server) {
      this.askTimer = setTimeout(() => { this.askTimer = null; this.checkNow().catch(() => {}); }, Math.max(0, Math.min(...young.map(q => ASK_WAIT - age(q)))) + 50);
      this.askTimer.unref?.();
    }
    return asks.filter(q => !young.includes(q));
  }

  // A reminder the app says on its own (「先放几天」 whose day has come, request-snooze.js): { title, body, url, tag } to every phone
  // that turned notifications on, and to the Android app's inbox.
  remind(message) {
    if (!message || typeof message.title !== 'string') return Promise.resolve([]);
    return this._tell({ title: message.title.slice(0, 80), body: String(message.body || '').slice(0, 200), url: String(message.url || '/'), tag: String(message.tag || 'remind') });
  }

  // one message to every phone that turned notifications on; a phone whose subscription is gone is forgotten for this
  async _tell({ live = null, ...message }) {
    let changed = false;
    const results = [];
    if (this.phones.some(p => p.inbox)) {
      const seq = (this.inbox.at(-1)?.seq || 0) + 1;
      this.inbox = [...this.inbox, { seq, at: this.now(), title: String(message.title), body: String(message.body || ''), url: String(message.url || '/'), tag: String(message.tag || ''), ...(live ? { live } : {}) }].slice(-INBOX);
      this._saveState();
    }
    for (const phone of this.phones.filter(p => p.role !== 'member' && p.push)) {
      const result = await this._push().notify(phone.push, message);
      if (result === 'gone') { delete phone.push; changed = true; }
      results.push(result);
    }
    if (changed) this._save();
    return results;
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

  async _body(req, upload = false) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new PhoneLinkError(415, '请求格式不对');
    let size = 0;
    const chunks = [];
    const slow = setTimeout(() => req.destroy(), (upload ? UPLOAD_SECONDS : BODY_SECONDS) * 1000);
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > (upload === "member" ? 7 * 1024 * 1024 : upload ? MAX_UPLOAD : MAX_BODY)) throw new PhoneLinkError(413, upload ? '附件太大了，请分几次发' : '内容太长了');
        chunks.push(chunk);
      }
    } finally { clearTimeout(slow); }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      return value;
    } catch {
      throw new PhoneLinkError(400, '请求格式不对');
    }
  }

  async _askWithFiles(a, b, files) {
    if (typeof a.askWithFiles !== 'function') throw new PhoneLinkError(404, '不支持的操作');
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (!text) throw new PhoneLinkError(400, '请先写下你想问什么');
    if (text.length > MAX_TEXT) throw new PhoneLinkError(400, '内容太长了（最多 ' + MAX_TEXT + ' 个字），请分几次发');
    const history = (Array.isArray(b.history) ? b.history : []).filter(m => m && typeof m.text === 'string').slice(-30)
      .map(m => ({ role: m.role === 'me' ? 'me' : 'ai', text: m.text.slice(0, 1000), idea: Boolean(m.idea) }));
    try { return await a.askWithFiles(text, typeof b.project === 'string' ? b.project : null, history, b.ref, files); } catch (error) {
      if (error instanceof AttachmentError) throw new PhoneLinkError(400, error.message);   // its own words: which file, and why
      throw error;
    }
  }

  _phone(req) {
    const header = req.headers.authorization || '';
    const match = header.match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
    const hash = match ? sha(match[1]) : null;
    const same = h => crypto.timingSafeEqual(Buffer.from(h), Buffer.from(hash));
    const phone = hash && this.phones.find(p => same(p.hash) || (p.alt || []).some(same));
    if (!phone) throw new PhoneLinkError(401, '这台手机还没连上电脑，请在电脑上打开「设置 → 手机」再扫一次');
    phone.lastSeen = this.now();
    return phone;
  }

  async _fileStamp(files) {
    const stats = await Promise.all(files.map(f => fs.promises.stat(f)));
    return stats.map((s, i) => files[i] + ':' + s.size + ':' + s.mtimeMs + ':' + s.ctimeMs).join(';');
  }

  async _mobileManifest() {
    const indexFile = path.join(PAGE_DIR, 'index.html');
    const stamp = await this._fileStamp([indexFile]);
    const key = 'manifest:index.html';
    const cached = this.compressedPages.get(key);
    if (cached && cached.stamp === stamp) return cached.body;
    const body = fs.promises.readFile(indexFile, 'utf8').then(parseMobileBundles);
    this.compressedPages.set(key, { stamp, body });
    try {
      return await body;
    } catch (error) {
      if (this.compressedPages.get(key)?.body === body) this.compressedPages.delete(key);
      throw error;
    }
  }

  async _encodedAsset(key, stamp, loadRaw, encoding) {
    const cacheKey = key + ':' + encoding;
    const cached = this.compressedPages.get(cacheKey);
    if (cached && cached.stamp === stamp) return cached.body;
    // Share in-flight read/compression across concurrent phones; a failed read is evicted so the next request retries.
    const compress = encoding === 'br' ? bytes => brotli(bytes, BROTLI_OPTS)
      : encoding === 'gzip' ? bytes => gzip(bytes)
        : bytes => bytes;
    const body = Promise.resolve().then(loadRaw).then(compress);
    this.compressedPages.set(cacheKey, { stamp, body });
    try {
      return await body;
    } catch (error) {
      if (this.compressedPages.get(cacheKey)?.body === body) this.compressedPages.delete(cacheKey);
      throw error;
    }
  }

  // One file of an opened work.
  _work(req, res, url) {
    const [, ticket, rest] = /^\/w\/([A-Za-z0-9_-]{32})\/(.*)$/.exec(url.pathname) || [];
    const t = ticket && this.tickets.get(ticket);
    const may = t && t.until > this.now() && this.phones.some(p => p.id === t.phone) && (req.method === 'GET' || req.method === 'HEAD');
    const hit = may ? works.find(t.site, '/' + rest) : null;
    const headers = { 'Content-Security-Policy': WORK_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Allow-Origin': '*' };   // the frame has no origin of its own, so its own files look foreign to it
    if (!hit) { res.writeHead(404, headers); return res.end(); }
    let body = hit.data;
    if (/^text\/html/.test(hit.type)) {
      const page = works.rebase(body.toString('utf8'), rest || t.site.entry), head = /<head[^>]*>/i;
      body = Buffer.from(head.test(page) ? page.replace(head, m => m + WORK_KEEP) : page.replace(/^(\s*<!doctype[^>]*>)?/i, m => m + WORK_KEEP));
    }
    res.writeHead(200, { ...headers, 'Content-Type': hit.type, 'Content-Length': body.length });
    return res.end(req.method === 'HEAD' ? undefined : body);
  }
  _ticket(site, phone) {
    for (const [k, t] of this.tickets) if (t.until <= this.now()) this.tickets.delete(k);
    while (this.tickets.size >= MAX_TICKETS) this.tickets.delete(this.tickets.keys().next().value);
    const ticket = token(24);
    this.tickets.set(ticket, { site, phone, until: this.now() + WORK_HOURS * 3600 * 1000 });
    return ticket;
  }

  async _serve(req, res) {
    const from = req.socket.remoteAddress;
    const allowed = isLocalAddress(from) || (isTailnetAddress(from) && Boolean(tailnetAddress(this.interfaces)));
    const publicHost = this.publicUrl && from && isLocalAddress(from) && /^(::ffff:)?127\./.test(from) ? new URL(this.publicUrl).host : null;
    if (!allowed || !(isAddressHost(req.headers.host) || (publicHost && req.headers.host === publicHost))) {
      res.writeHead(403, SECURITY_HEADERS);
      return res.end();
    }
    const url = new URL(req.url, 'http://local');
    const file = PAGE_FILES.get(url.pathname);
    const bundleType = BUNDLE_TYPES[url.pathname];
    if (req.method === 'GET' && (file || bundleType)) {
      const encoding = pageEncoding(req.headers['accept-encoding']);
      const headers = { ...SECURITY_HEADERS, Vary: 'Accept-Encoding' };
      if (!encoding) {
        res.writeHead(406, headers);
        return res.end();
      }
      let body, contentType;
      if (url.pathname === '/') {
        const indexFile = path.join(PAGE_DIR, 'index.html');
        const stamp = await this._fileStamp([indexFile]);
        body = await this._encodedAsset('page:/', stamp, async () => (await this._mobileManifest()).html, encoding);
        contentType = PAGE_TYPES['.html'];
      } else if (bundleType) {
        const manifest = await this._mobileManifest();
        const rels = url.pathname === '/mobile-kit.css' ? manifest.css : manifest.js;
        const filenames = rels.map(rel => path.join(PAGE_DIR, rel));
        const sep = url.pathname === '/mobile-kit.css' ? Buffer.from('\n') : Buffer.from('\n;\n');
        const stamp = await this._fileStamp(filenames);
        body = await this._encodedAsset('bundle:' + url.pathname, stamp, async () => {
          const parts = await Promise.all(filenames.map(f => fs.promises.readFile(f)));
          const out = [];
          for (let i = 0; i < parts.length; i++) {
            if (i > 0) out.push(sep);
            out.push(parts[i]);
          }
          return Buffer.concat(out);
        }, encoding);
        contentType = bundleType;
      } else {
        const filename = path.join(PAGE_DIR, file);
        const stamp = await this._fileStamp([filename]);
        body = encoding === 'identity'
          ? await fs.promises.readFile(filename)
          : await this._encodedAsset('file:' + filename, stamp, () => fs.promises.readFile(filename), encoding);
        contentType = PAGE_TYPES[path.extname(file)];
      }
      if (encoding !== 'identity') headers['Content-Encoding'] = encoding;
      // the page may load this computer's own icon from its other addresses: that is how it checks one answers before moving
      const csp = file === 'index.html' ? { 'Content-Security-Policy': SECURITY_HEADERS['Content-Security-Policy'].replace("img-src 'self' data:",
        ["img-src 'self' data:", ...this.addresses()].join(' ')) } : file?.endsWith('sketch.html') ? { 'Content-Security-Policy': SKETCH_CSP } : {};
      // the icon is the one thing another page may load (that is the check above, from this computer's other addresses)
      const icon = file === 'icon.svg' ? { 'Cross-Origin-Resource-Policy': 'cross-origin' } : {};
      res.writeHead(200, { ...headers, ...csp, ...icon, 'Content-Length': body.length, 'Content-Type': contentType });
      return res.end(body);
    }
    if (url.pathname.startsWith('/w/')) return this._work(req, res, url);
    if (!url.pathname.startsWith('/api/')) {
      res.writeHead(404, SECURITY_HEADERS);
      return res.end();
    }
    if (url.pathname === '/api/pair' && req.method === 'POST') return this._json(res, 200, this._pair(await this._body(req)));
    if (url.pathname === '/api/resume' && req.method === 'POST') return this._json(res, 200, this._resume(await this._body(req)));
    const phone = this._phone(req);
    if (phone.role === 'member' && !['/api/state', '/api/manual', '/api/member-upload', '/api/handoff'].includes(url.pathname)) throw new PhoneLinkError(403, '成员只能录入实测');
    if (url.pathname === '/api/events' && req.method === 'GET') return this._stream(req, res, phone);
    if (req.method !== 'POST') throw new PhoneLinkError(405, '不支持的操作');
    const name = url.pathname.slice(5);
    const body = await this._body(req, name === 'member-upload' ? 'member' : name === 'assistant');
    if (!this.phones.includes(phone)) throw new PhoneLinkError(401, '需要重新连接');
    // Asking a coordinator: while it works, the asking phone hears what it is doing now (doing.js), on its own event stream.
    const result = phone && (name === 'assistant' || name === 'submit')
      ? await doing.track(now => this._toPhone(phone.id, { kind: 'doing', ...now }), () => this._act(name, body, phone))
      : await this._act(name, body, phone);
    return this._json(res, 200, result === undefined ? null : result);
  }

  _pair(body) {
    const code = typeof body.code === 'string' ? body.code : '';
    const fresh = this.pairCode && this.now() < this.pairCode.expires;
    if (this.failures >= 20) throw new PhoneLinkError(429, '试得太多了，请在电脑上重新打开「设置 → 手机」');
    const typed = normalShort(code);   // the short code typed in, or the long one from the QR code
    const right = fresh && code && (typed ? sha(typed) === this.pairCode.short : sha(code) === this.pairCode.hash);
    if (!right) {
      this.failures += 1;
      throw new PhoneLinkError(403, typed
        ? '配对码不对，或者已经过期、用过了。请看电脑上「设置 → 手机」里现在显示的配对码'
        : '这个二维码已经用过或过期了，请在电脑上重新打开「设置 → 手机」');
    }
    const { role, projects } = this.pairCode;
    this.pairCode = null;   // one use
    this.failures = 0;
    const secret = token(32);
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 40) : '手机';
    const phone = { id: token(9), role, projects, name, hash: sha(secret), pairedAt: this.now() };
    this.phones = [...this.phones, phone].slice(-MAX_PHONES);
    this._save();
    try { this.onPaired?.(name); } catch { /* only words on the computer's screen */ }
    return { token: secret, phone: phone.id, role: phone.role || 'owner', name };
  }

  // A paired phone moving to another address of this computer: the page there trades the one-time code (handoff, 2 minutes,
  // one use) for a token of its own. The phone stays one phone; 断开 on the computer forgets it at every address.
  _handoff(phone) {
    const code = token(16), now = this.now();
    for (const [k, v] of this.handoffs) if (v.expires <= now) this.handoffs.delete(k);
    if (this.handoffs.size >= MAX_PHONES * 2) this.handoffs.delete(this.handoffs.keys().next().value);
    this.handoffs.set(sha(code), { phone: phone.id, expires: now + HANDOFF_SECONDS * 1000 });
    return { code };
  }

  _resume(body) {
    const code = typeof body.code === 'string' ? body.code : '';
    if (this.failures >= 20) throw new PhoneLinkError(429, '试得太多了，请在电脑上重新打开「设置 → 手机」');
    const key = code ? sha(code) : '', h = this.handoffs.get(key);
    const phone = h && this.now() < h.expires && this.phones.find(p => p.id === h.phone);
    this.handoffs.delete(key);
    if (!phone) {
      this.failures += 1;
      throw new PhoneLinkError(403, '换网址没成功，请在电脑上打开「设置 → 手机」再扫一次');
    }
    const secret = token(32);
    phone.alt = [...(phone.alt || []), sha(secret)].slice(-MAX_ALT);
    phone.lastSeen = this.now();
    this._save();
    return { token: secret, phone: phone.id, role: phone.role || 'owner', name: phone.name };
  }

  _stream(req, res, phone) {
    if (this.streams.size >= MAX_STREAMS) throw new PhoneLinkError(429, '连着的手机太多了');
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
    res.write(': hello\n\n');
    res.phone = phone.id;
    this.streams.add(res);
    const beat = setInterval(() => { if (!this._safeWrite(res, ': beat\n\n')) clearInterval(beat); }, 20000);
    req.on('close', () => { clearInterval(beat); this.streams.delete(res); });
  }

  async _member(name, b, phone) {
    const a = this.actions;
    const denied = () => { throw new PhoneLinkError(403, '成员只能为获准项目的当前轮次录入实测'); };
    if (!this.phones.includes(phone)) return denied();
    if (name === 'handoff') return this._handoff(phone);
    if (!['state', 'manual', 'member-upload'].includes(name)) return denied();
    const tasks = [];
    for (const project of phone.projects) {
      if (name !== 'state' && project !== b.project) continue;
      const folder = a.folderFor(project);
      if (!folder || projectId(folder) !== project) continue;
      const requests = await a.listRequests(folder);
      if (!this.phones.includes(phone) || a.folderFor(project) !== folder) return denied();
      for (const { id } of requests) {
        if (name !== 'state' && b.request !== id) continue;
        const current = a.memberRound(folder, id);
        if (!current) continue;
        const { round, keys } = current;
        if (name === 'state') {
          tasks.push({ project, label: path.basename(folder), request: id, round, keys });
          continue;
        }
        if (round !== b.round) return denied();
        if (name === 'member-upload') {
          try {
            const file = require('./member-quarantine').attachment(b);
            return await a.memberUpload({ project, actor: phone.id, request: id, round, ...file });
          } catch { throw new PhoneLinkError(400, '附件未保存，请检查格式、大小和隔离区容量'); }
        }
        if (!b.values || typeof b.values !== 'object' || Array.isArray(b.values) ||
            !Object.entries(b.values).every(([key, value]) => keys.includes(key) && typeof value === 'string')) return denied();
        try { a.memberManual(folder, id, round, b.values); }
        catch { throw new PhoneLinkError(400, '请检查指标数值，或刷新当前轮次'); }
        return { recorded: true };
      }
    }
    if (name !== 'state') return denied();
    return { role: 'member', tasks };
  }

  async _act(name, b, phone = null) {
    if (phone?.role === 'member') return this._member(name, b, phone);
    if (phone && phone.role !== undefined && phone.role !== 'owner') throw new PhoneLinkError(403, '设备身份不符');
    const a = this.actions;
    const request = () => {
      if (typeof b.request !== 'string' || !b.request || b.request.length > 200) throw new PhoneLinkError(400, '请求格式不对');
      return b.request;
    };
    const scope = () => {   // null: an approval already covers it (the app checks again and refuses when none does)
      if (b.scope === undefined || b.scope === null) return null;
      if (!SCOPES.some(s => s.kind === b.scope)) throw new PhoneLinkError(400, '请求格式不对');
      return b.scope;
    };
    const index = key => {
      if (!Number.isInteger(b[key]) || b[key] < 0 || b[key] > 100) throw new PhoneLinkError(400, '请求格式不对');
      return b[key];
    };
    // a project the phone picked (by its id), or null for the one open on the computer
    const folderOf = async () => {
      if (b.project === undefined || b.project === null) return null;
      if (typeof b.project !== 'string' || !PROJECT_ID.test(b.project)) throw new PhoneLinkError(400, '请求格式不对');
      const folder = a.folderFor ? await a.folderFor(b.project)
        : (await a.listProjects?.({ withItems: false }))?.find(p => projectId(p.folder) === b.project)?.folder;
      if (!folder) throw new PhoneLinkError(404, '这个项目在电脑上找不到了');
      return folder;
    };
    // A deep link keeps its project even while the desktop switches to another one.
    const scoped = async (action, ...args) => {
      const folder = await folderOf();
      if (!folder) return action(...args);
      // Ledger operations check ownership in Python. These three live outside that ledger.
      if ([a.shot, a.stopWork, a.mergePr].includes(action) && a.ownsRequest && !(await a.ownsRequest(folder, args[0]))) throw new PhoneLinkError(404, '这个项目里找不到这条需求');
      return action(...args, folder);
    };
    switch (name) {
      case 'state': {
        const [s, gh] = await Promise.all([a.appState(), githubAccount(a)]);
        const working = (Array.isArray(s.working) ? s.working : s.working ? [s.working] : []).map(w => String(w.request));
        return { project: s.project ? s.project.name : null, projectId: s.project ? projectId(s.project.folder) : null, working,
          ...(s.patrol?.length ? { patrol: s.patrol.map(i => ({ text: i.text, project: i.folder ? projectId(i.folder) : null })) } : {}),
          ...(s.budget && (s.budget.error || s.budget.reached || s.budget.pending.length) ? { budget: {
            error: s.budget.error || null, reached: s.budget.reached, spent: s.budget.spent, limit: s.budget.limit,
            pending: s.budget.pending.map(p => ({ label: p.label, amount: p.amount, words: p.words })),
          } } : {}),
          ideas: a.ideaCount?.() ?? 0,...(a.machineViews?{machines:a.machineViews()}:{}),
          ...(a.asks ? { asks: a.asks().map(q => ({ id: q.id, ...(q.proposal ? { proposal: q.proposal } : {}), message: q.message, detail: q.detail, buttons: q.buttons, cancelId: q.cancelId, level: q.level,
            ...(q.example ? { example: q.example } : {}), ...(Number.isInteger(q.free) ? { free: q.free, defaultId: q.defaultId } : {}),
            ...(q.share ? { detail: '', share: { foot: q.share.foot, always: q.share.always, items: q.share.items.map(i => ({ ...i, text: i.text.length > 3000 ? i.text.slice(0, 3000) + '\n……（完整内容在电脑上看）' : i.text })) } } : {}) })) } : {}),
          allowStart: this.allowStart, handsOff: HANDS_OFF.includes(s.handsOff) ? s.handsOff : 'watch', canHandsOff: typeof a.setHandsOff === 'function',
          ...(gh ? { github: gh } : {}), addresses: this.addresses() };
      }
      case 'ask-answer': {   // 对话框里的权限请求: a card the computer is waiting on (chat-ask.js), red lines too
        if (typeof b.id !== 'string' || !/^[0-9a-f]{24}$/.test(b.id) || !Number.isInteger(b.index) || b.index < 0 || b.index > 10 || (b.said !== undefined && (typeof b.said !== 'string' || b.said.length > 500))) throw new PhoneLinkError(400, '请求格式不对');
        if (!a.answerAsk) throw new PhoneLinkError(404, '不支持的操作');
        if (!this.allowStart) throw new PhoneLinkError(403, '需要开工权限');
        try { a.answerAsk(b.id, b.index, Array.isArray(b.picked) ? b.picked.slice(0, 10) : null, b.always === true, b.said ?? null); } catch (error) { throw new PhoneLinkError(409, error.message === 'refused' ? '请求格式不对' : error.message); }
        this.notify('asks');
        return { ok: true };
      }
      case 'inbox-on': {   // the Android app turns its own notifications on ({ on: true }) or off for this phone
        if (!phone) throw new PhoneLinkError(401, '需要重新连接');
        if (typeof b.on !== 'boolean') throw new PhoneLinkError(400, '请求格式不对');
        if (b.on) phone.inbox = true; else delete phone.inbox;
        this._save();
        if (b.on && this.alerted === null) this.checkNow().catch(() => {});   // learn what already waits: only new things are told
        return { on: b.on, seq: this.inbox.at(-1)?.seq || 0 };
      }
      case 'inbox': {   // { after }: what was told since that number (the newest last), for the Android app's own notifications
        if (!phone || !phone.inbox) throw new PhoneLinkError(403, '这台手机还没有打开通知');
        const after = Number.isSafeInteger(b.after) && b.after >= 0 ? b.after : 0;
        this._checkSoon();
        return { seq: this.inbox.at(-1)?.seq || 0, messages: this.inbox.filter(m => m.seq > after).slice(-10) };
      }
      case 'live': {   // 安卓灵动岛 (live-rooms.js phoneLive): what each task in progress or waiting looks like now, for the Android app's Live Updates
        if (!phone) throw new PhoneLinkError(401, '需要重新连接');
        if (!a.listProjects) throw new PhoneLinkError(404, '不支持的操作');
        return phoneLive(await a.listProjects({ allRooms: true }) || []);
      }
      case 'handoff': {   // the page is about to move to another of this computer's addresses (addresses(), first is best)
        if (!phone) throw new PhoneLinkError(401, '需要重新连接');
        return this._handoff(phone);
      }
      case 'attention-seen': {   // { ids }: what the phone's board showed; notices leave, decisions stay marked 已看过
        if (!a.attentionSeen) throw new PhoneLinkError(404, '不支持的操作');
        if (!Array.isArray(b.ids) || b.ids.length > 500 || b.ids.some(id => typeof id !== 'string' || id.length > 200)) throw new PhoneLinkError(400, '请求格式不对');
        const view = await a.attentionSeen(b.ids);
        this.notify('district');
        return { items: view.items, unseen: view.unseen };
      }
      case 'district-name': {
        if (!Object.hasOwn(b, 'name')) return { name: a.districtName?.() || '我的小区' };
        if (typeof b.name !== 'string' || Array.from(b.name).length > 60) throw new PhoneLinkError(400, '请求格式不对');
        const name = await a.setDistrictName(b.name);
        this.notify('district');
        return { name };
      }
      case 'projects': {   // the folders by name and a short id only: the phone never sees a path
        const raw = await a.listProjects?.({allRooms:true}) || [];
        const state = a.districtInputs ? a.districtInputs() : await a.appState();
        const district = districtView(raw, state);
        const counts = new Map();
        for (const it of district.items) counts.set(it.project, (counts.get(it.project) || 0) + 1);
        const list = (await projectViews(a, raw, state)).map(({ id, name, current, archived, brief, views, working }) => {
          if (brief) return { id, name, current, archived, total: brief.total, done: brief.done, waiting: counts.get(id) || 0, working: brief.working, brief: { ...districtBrief(brief), waiting:counts.get(id) || 0 } };
          return { id, name, current, archived, total: views.length, done: views.filter(v => v.stage === 'finished' || v.stage === 'applied').length,
            waiting: counts.get(id) || 0, working };
        });
        // 等你拿主意的卡片（和电脑首页同一份 homeCards）：手机聊天里一张张翻
        return b.district ? { projects: list, district: { ...district, cards: homeCards(district.items, raw, { phone: true }) } } : list;
      }
      case 'requests': {
        const folder = await folderOf();
        const [items, s] = await Promise.all([a.listRequests(folder, Boolean(b.floor)), a.appState()]);
        const floors = a.briefFor?.(folder || s.project?.folder, items, Boolean(b.floor))?.floors || [];
        const levels = new Map(floors
          .flatMap(f => f.rooms.map(r => [r.id, { floor: f.id, template: f.template, room: r }])));
        const planning = new Set((s.planningNow || []).map(String));
        this._stamp(items.map(item => String(item.id)));
        const views = items.map(item => {
          const view = requestView(item, { planning: planning.has(String(item.id)), at: this.seen[String(item.id)] || 0 });
          const level = levels.get(view.id);
          if (level) view.floor = level.floor;
          if (level && ['research', 'survey', 'writing'].includes(level.template)) {
            return { ...view, stage: level.template, words: level.room.words, need: level.room.need, done: level.room.done, summary: level.room.summary };
          }
          return view;
        }).reverse();
        if (b.room === true) {   // the project's chat room (mobile/room.js): every floor's words, its 递单 and the 幕后 lines
          let backstage = [];
          try { backstage = a.backstageFor ? await a.backstageFor(folder || s.project?.folder) : []; } catch { /* the room shows without them */ }
          return { items: views, ...roomView(floors, backstage) };
        }
        return b.floor ? { items: views, floor: floors.find(f => f.id === b.floor) || null } : views;
      }
      case 'board': {   // 手机白板（2026-12-18）：一个项目的树，和电脑的白板同一份喂法（renderer/board-feed.js）；只读，不带路径
        if (typeof a.boardFor !== 'function') throw new PhoneLinkError(404, '不支持的操作');
        if (typeof b.project !== 'string') throw new PhoneLinkError(400, '请求格式不对');
        const folder = await folderOf();
        const data = await a.boardFor(folder) || {};
        const name = typeof data.name === 'string' ? data.name.slice(0, 60) : '';
        const decisions = (Array.isArray(data.asked) ? data.asked : []).slice(-40);
        return { project: b.project, name, floors: BoardFeed.live(Array.isArray(data.floors) ? data.floors : []),
          root: { name, ...(decisions.length ? { decisions } : {}) } };
      }
      case 'messages': {   // the project coordinator's side of the conversation: what was asked and its answers (no paths); of the
        // reports only the one summary of the time away (the phone already had a notification for each single one)
        if (!a.listMessages) return [];
        const folder = await folderOf();
        const list = await a.listMessages(folder);
        return (list || []).filter(m => m && (m.role === 'user' || m.role === 'coordinator' || (m.role === 'report' && m.kind === 'digest')) && m.text).slice(-80).map(m => {
          const suggestions = Array.isArray(m.suggestions) ? m.suggestions : [];
          const actionable = a.launchSuggestions && m.role === 'coordinator' && suggestions.length > 0 && suggestions.length <= MAX_SUGGESTIONS
            && suggestions.every(s => s && typeof s.text === 'string' && s.text.trim());
          return {
            id: String(m.id), role: m.role === 'report' ? 'coordinator' : m.role, text: String(m.text).slice(0, 2000), at: Number(m.at) || 0,
            ...(m.ideaRef ? {ideaRef:m.ideaRef} : {}),
            ...(m.projectCard ? {projectCard: Object.fromEntries(['id','version','title','kind','prepared','ready','action','scope','status','missing','seed','redirect'].map(k=>[k,m.projectCard[k]]))} : {}),
            ...(m.routeAsk ? { routeAsk: { message: m.routeAsk.message, request: m.routeAsk.request, title: m.routeAsk.title } } : {}),
            ...(m.routeAnswered ? { routeAnswered: m.routeAnswered } : {}),
            ...(m.role === 'coordinator' && typeof m.memoryOffer === 'string' ? { memoryOffer: m.memoryOffer.slice(0, 200), memoryKept: m.memoryKept === true } : {}),
            // 总管出的选择题（coordinator-choice.js）：手机上同样画成决定卡片，点了就说出那个选项
            ...(m.role === 'coordinator' && m.choice && Array.isArray(m.choice.options) ? { choice: { question: String(m.choice.question || '').slice(0, 120),
              why: String(m.choice.why || '').slice(0, 200), recommended: Number.isInteger(m.choice.recommended) ? m.choice.recommended : null,
              options: m.choice.options.slice(0, 4).map(o => ({ label: String(o.label || '').slice(0, 24), consequence: String(o.consequence || '').slice(0, 140), say: String(o.say || '').slice(0, 160) })) },
              ...(Number.isInteger(m.choiceAnswered) ? { choiceAnswered: m.choiceAnswered } : {}) } : {}),
            kind: typeof m.kind === 'string' ? m.kind.slice(0, 20) : null, request: typeof m.requestId === 'string' ? m.requestId : null,
            // 总管拆出来、标了层的建议，手机上也写明放到哪一层（request-split.js）
            choices: suggestions.slice(0, 8).map(x => { const t = String((x && (x.text || x.title)) || x || '').slice(0, 500); return t && (FLOOR_TAG[x?.floor] || '') + t; }).filter(Boolean),
            ...(actionable ? { createdIndices: suggestions.flatMap((s, i) => s.launched && s.requestId ? [i] : []) } : {}),
          };
        });
      }
      case 'room-page': {
        if (!a.roomPage) throw new PhoneLinkError(404, '不支持的操作');
        let options;
        try { options = require('./room-log').pageOptions({ before: b.before ?? null, limit: b.limit ?? 60, filter: b.filter ?? null }); }
        catch (error) { throw new PhoneLinkError(400, error.message); }
        const page = await a.roomPage(await folderOf(), options);
        // Explicit public projection: private paths / arbitrary historical metadata
        // never leave the computer. Existing messages/floors remain compatible.
        return { before: page.before, hasMore: page.hasMore, version: page.version,
          entries: page.entries.map(m => Object.fromEntries(['id', 'at', 'seq', 'from', 'to', 'kind', 'text', 'role', 'who', 'request', 'requestId', 'ticketId', 'jointId']
            .filter(k => typeof m[k] === 'string' || typeof m[k] === 'number' || m[k] === null).map(k => [k, m[k]]))) };
      }
      case 'remember': {   // 「记住」 under a coordinator reply (project-store.js keepOffer)
        if (!a.rememberOffer) throw new PhoneLinkError(404, '不支持的操作');
        if (typeof b.message !== 'string' || !b.message || b.message.length > 120) throw new PhoneLinkError(400, '请求格式不对');
        return a.rememberOffer(await folderOf(), b.message);
      }
      case 'route-choice': {
        if (!a.routeChoice) throw new PhoneLinkError(404, '不支持的操作');
        if (typeof b.message !== 'string' || !b.message || b.message.length > 120 || !['add', 'new'].includes(b.choice))
          throw new PhoneLinkError(400, '请求格式不对');
        return a.routeChoice(await folderOf(), b.message, b.choice);
      }
      case 'launch-suggestions': {
        if (!a.launchSuggestions) throw new PhoneLinkError(404, '不支持的操作');
        if (!b.project || typeof b.message !== 'string' || !b.message.trim() || b.message.length > 120
          || !Array.isArray(b.indices) || !b.indices.length || b.indices.length > MAX_SUGGESTIONS
          || b.indices.some(i => !Number.isInteger(i) || i < 0 || i >= MAX_SUGGESTIONS)) throw new PhoneLinkError(400, '请选择要创建的建议任务');
        const folder = await folderOf();
        return { created: await a.launchSuggestions(folder, b.message, [...new Set(b.indices)]) };
      }
      case 'ideas': {
        if (typeof a.ideas !== 'function') throw new PhoneLinkError(404,'不支持的操作');
        const scope = b.project ?? null;
        if (scope !== null && (typeof scope !== 'string' || !await a.folderFor(scope))) throw new PhoneLinkError(404,'找不到这个项目');
        if (b.action === 'confirm' && scope && !this.allowStart) throw new PhoneLinkError(403,'交给规划请在电脑上确认');
        const result = await a.ideas(b.action,scope,b.ref,{repo:b.repo});
        if (b.action === 'confirm' || b.action === 'transfer') {
          this.notify('requests',result.request);
          return {project:result.project,name:result.name,request:result.request,githubError:result.githubError || null};
        }
        return result;
      }
      case 'assistant': {   // the first page's box: { text, project? } (project: the one picked after "放进哪个项目？")
        if (!a.listProjects) throw new PhoneLinkError(404, '不支持的操作');
        const files = b.files === undefined || b.files === null ? null : b.files;   // what the phone picked, or the handle of files already here
        const out = files ? await this._askWithFiles(a, b, files)
          : await askAssistant(a, { text: b.text, project: b.project, history: b.history, ref:b.ref }, { fail: (status, words) => new PhoneLinkError(status, words) });
        if (out.made) this.notify('requests', out.made);
        // the phone never sees a folder
        return { reply: out.reply, ...(out.attachmentKey ? { files: out.attachmentKey } : {}), ...(out.body ? { body: out.body, guessed: out.guessed || [] } : {}), ...(out.ways ? { ways: out.ways } : {}), ...(out.from ? { from: out.from } : {}), ...(out.idea ? { idea: true, by: out.by, seed: out.seed, ...(out.card ? {card:out.card} : {}) } : {}),
          links: (out.links || []).map(({ folder, ...l }) => l), choices: (out.choices || []).map(({ folder, ...c }) => c),
          ...(out.blocks?.length ? { blocks: cleanBlocks(out.blocks) } : {}), ...(out.forwarded ? { forwarded: out.forwarded } : {}) };
      }
      case 'assistant-found': {   // { seed }: the person agreed to make the seed a project
        const repo = b.repo === undefined || b.repo === null ? null : b.repo;
        const made = await foundProject(a, b.seed, { repo, fail: (status, words) => new PhoneLinkError(status, words) });
        this.notify('requests', made.request);
        return { project: made.project, name: made.name, request: made.request, github: made.github, githubError: made.githubError };
      }
      case 'hands-off': {   // the computer's one switch, 我盯着 / 省心托管 / 全交给 AI
        if (typeof a.setHandsOff !== 'function') throw new PhoneLinkError(404, '不支持的操作');
        if (!HANDS_OFF.includes(b.level)) throw new PhoneLinkError(400, '请求格式不对');
        await a.setHandsOff(b.level);
        return { handsOff: b.level };
      }
      case 'push-key': {   // what the page needs to turn notifications on, and whether this phone has them on
        return { key: this._push().publicKey, on: Boolean(phone && phone.push) };
      }
      case 'push-subscribe': {   // { subscription } turns them on for this phone (and says so once); { subscription: null } off
        if (!phone) throw new PhoneLinkError(401, '需要重新连接');
        if (b.subscription === null) {
          delete phone.push;
          this._save();
          return { on: false };
        }
        const sub = checkSubscription(b.subscription);
        if (!sub) throw new PhoneLinkError(400, '这个浏览器的通知地址用不了');
        phone.push = sub;
        this._save();
        if (this.alerted === null) this.checkNow().catch(() => {});   // learn what already waits, so only new things are told
        const result = await this._push().notify(sub, { title: '通知开好了', body: '有事等你处理时，会在这里提醒你', url: '/', tag: 'hello' });
        if (result === 'gone') { delete phone.push; this._save(); }
        return { on: result !== 'gone', sent: result === 'sent' };
      }
      case 'submit': {
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (!text) throw new PhoneLinkError(400, '请先写下你想做什么');
        if (text.length > MAX_TEXT) throw new PhoneLinkError(400, '内容太长了（最多 ' + MAX_TEXT + ' 个字），请分几次发');
        const draft = typeof b.draft === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(b.draft) ? b.draft : null;
        if (draft && this.submitted.has(draft)) return this.submitted.get(draft);
        let view;
        if (typeof a.sendCoordinator === 'function') {
          const target = await folderOf();
          if (b.floor != null && (!target || typeof b.floor !== 'string' || b.floor.length > 80)) throw new PhoneLinkError(400, '楼层不对');
          const res = b.ref ? await a.sendCoordinator(text,target,b.floor || null,b.ref) : b.floor ? await a.sendCoordinator(text, target, b.floor) : await a.sendCoordinator(text, target);
          // A question or a setting gets the coordinator's answer, in plain words and without any path; nothing is written down.
          view = res.created ? requestView(res.created) : { reply: String(res.reply || '').slice(0, 1000) };
        } else {
          view = requestView(await a.submitRequest(text, await folderOf()));
        }
        if (draft) {
          this.submitted.set(draft, view);
          if (this.submitted.size > 200) this.submitted.delete(this.submitted.keys().next().value);
        }
        if (view.id) this.notify('requests', view.id);
        return view;
      }
      case 'experiment':   // 一条研究需求的曲线和图（research-figures.js），只读；样例图按记过的名字取
      case 'experiment-image': {
        const folder = await folderOf(), id = request();
        if (!folder || typeof a.experiment !== 'function') throw new PhoneLinkError(404, '找不到这个项目的实验');
        if (name === 'experiment') return a.experiment(folder, id);
        if (typeof b.image !== 'string' || b.image.length > 160) throw new PhoneLinkError(400, '请求格式不对');
        return { src: await a.experimentImage(folder, id, b.image) };
      }
      case 'research':
      case 'research-choice': {
        const folder = await folderOf(), id = request();
        if (!folder || !a.researchRoom) throw new PhoneLinkError(404, '找不到这个项目的实验');
        if (name === 'research-choice') {
          if (!this.allowStart) throw new PhoneLinkError(403, '继续实验请在电脑上确认');
          if (typeof b.version !== 'string' || !/^[a-f0-9]{64}$/.test(b.version)) throw new PhoneLinkError(400, '请选择这一轮的方案');
          const note = typeof b.note === 'string' ? b.note.trim() : '';
          if (note.length > 1200 || (b.option === 'own' && !note)) throw new PhoneLinkError(400, '请写下想怎么试（最多 1200 字）');
          // 「再试一次」 after the round got stuck (a line of material may come with it), 「按我说的试」 or 「到此为止」
          await a.answerResearch(folder, id, b.version, b.option === 'pay' ? 'pay' : b.option === 'end' ? 'end' : b.option === 'retry' ? { retry: note } : b.option === 'own' ? { own: note } : index('option'));
        }
        return a.researchRoom(folder, id);
      }
      case 'trouble-fix': {   // 出错图上的那一个按钮（trouble-actions.js）；要登录、安装的在电脑上做
        if (!this.allowStart) throw new PhoneLinkError(403, '请在电脑上重试');
        const id = request(), module = b.module === undefined || b.module === null ? null : index('module');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || !a.troubleFix) throw new PhoneLinkError(404, '找不到这个项目');
        const done = await a.troubleFix(folder, id, module);
        this.notify('work', id);
        return done;
      }
      case 'paper-left':
      case 'field-verdict': {
        if (typeof b.request !== 'string' || !/^[\w-]{1,120}$/.test(b.request) || typeof b.go !== 'boolean'
          || (b.requests !== undefined && (!Array.isArray(b.requests) || b.requests.length > 20 || !b.requests.every(r => typeof r === 'string' && /^[\w-]{1,120}$/.test(r)))))
          throw new PhoneLinkError(400, '请求格式不对');
        if (b.go && !this.allowStart) throw new PhoneLinkError(403, '需要开工权限');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || !a.officeAction) throw new PhoneLinkError(404, '找不到这个项目');
        return a.officeAction(name, b, folder);
      }
      case 'floor-document': {   // { request, action: view | start | supply | revise-section, note?, index? }
        const act = b.action || 'view';
        if (typeof b.request !== 'string' || !/^[\w-]{1,120}$/.test(b.request) || !['view', 'start', 'supply', 'revise-section'].includes(act)
          || (act !== 'view' && act !== 'start' && (typeof b.note !== 'string' || !b.note.trim() || b.note.length > 1200))
          || (act === 'revise-section' && (!Number.isInteger(b.index) || b.index < 0 || b.index > 200)))
          throw new PhoneLinkError(400, '请求格式不对');
        if (act !== 'view' && !this.allowStart) throw new PhoneLinkError(403, '需要开工权限');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || !a.officeAction) throw new PhoneLinkError(404, '找不到这个项目');
        const input = act === 'supply' ? { note: b.note } : act === 'revise-section' ? { index: b.index, note: b.note } : null;
        const d = await a.officeAction('floor-document', { request: b.request, action: act, input }, folder);
        if (act !== 'view') this.notify('requests', b.request);
        return documentView(d);
      }
      case 'research-joint': case 'stop-joint': case 'ticket-decide': case 'machine-power': case 'fetch-model': case 'redo-synthesis': {
        const fields={'research-joint':['floor','joint'],'stop-joint':['floor','joint'],'ticket-decide':['floor','ticket'],'machine-power':['machine'],'fetch-model':['request'],'redo-synthesis':['floor']}[name];
        if(fields.some(k=>typeof b[k]!=='string' || !/^[\w-]{1,120}$/.test(b[k])) ||
          (['research-joint','ticket-decide'].includes(name) && typeof b.approve!=='boolean') ||
          (name==='machine-power' && typeof b.on!=='boolean') || (name==='fetch-model' && (!Number.isSafeInteger(b.round)||b.round<0)))throw new PhoneLinkError(400,'请求格式不对');
        if(!this.allowStart && (name==='machine-power' || name==='redo-synthesis' || b.approve===true))throw new PhoneLinkError(403,'需要开工权限');
        const folder=await folderOf() || (await a.appState()).project?.folder;
        if(!folder || !a.officeAction)throw new PhoneLinkError(404,'找不到这个项目');
        return a.officeAction(name,b,folder);
      }
      case 'research-pivot':
      case 'review-choice': {
        const id = request(), pivot = name === 'research-pivot';
        const key = pivot ? b.pivot : b.item;
        if (typeof key !== 'string' || !key.trim() || key.length > 200
          || (pivot ? typeof b.approve !== 'boolean' : !['planner', 'critic'].includes(b.side)))
          throw new PhoneLinkError(400, '请求格式不对');
        if (pivot && !this.allowStart) throw new PhoneLinkError(403, '继续实验请在电脑上确认');
        const action = pivot ? a.researchPivot : a.reviewChoice;
        if (!action) throw new PhoneLinkError(404, '不支持的操作');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || (a.ownsRequest && !await a.ownsRequest(folder, id)))
          throw new PhoneLinkError(404, '这个项目里找不到这条需求');
        await action(pivot ? { request: id, pivot: key, approve: b.approve }
          : { request: id, item: key, side: b.side }, folder);
        return { ok: true };
      }
      case 'paper-confirm': {
        if (!this.allowStart) throw new PhoneLinkError(403, '放行论文继续写作请在电脑上确认');
        const id = request();
        const identity = typeof b.identity === 'string' && b.identity.trim() && b.identity.length <= 200 ? b.identity.trim() : '';
        if (!identity) throw new PhoneLinkError(400, '请求格式不对');
        if (!a.confirmPaperEvidence) throw new PhoneLinkError(404, '不支持的操作');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || (a.ownsRequest && !await a.ownsRequest(folder, id))) throw new PhoneLinkError(404, '这个项目里找不到这份论文');
        await a.confirmPaperEvidence(folder, id, identity);
        this.notify('district');
        return { ok: true };
      }
      case 'expert-draft': {
        if (typeof b.draft !== 'string' || !b.draft.trim() || b.draft.length > 120 || typeof b.keep !== 'boolean') {
          throw new PhoneLinkError(400, '请求格式不对');
        }
        if (!a.decideExpertDraft) throw new PhoneLinkError(404, '不支持的操作');
        await a.decideExpertDraft(b.draft.trim(), b.keep);
        this.notify('district');
        return { ok: true };
      }
      case 'research-stop': {
        const id = request();
        if (!a.stopResearch) throw new PhoneLinkError(404, '不支持的操作');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || (a.ownsRequest && !await a.ownsRequest(folder, id))) throw new PhoneLinkError(404, '这个项目里找不到这条实验');
        await a.stopResearch(folder, id);
        this.notify('district');
        this.notify('requests', id);
        return { ok: true };
      }
      case 'run-stop':   // 并行过程卡上的「停下」「接着做」「先放下」：和在聊天里说一句是同一件事
      case 'run-go':
      case 'run-drop': {
        const id = request(), folder = await folderOf() || (await a.appState()).project?.folder;
        if (!a.haltRequest || !folder || (a.ownsRequest && !await a.ownsRequest(folder, id))) throw new PhoneLinkError(404, '这个项目里找不到这件事');
        if (name === 'run-drop') {
          if (typeof b.lane !== 'string' || !b.lane || b.lane.length > 200) throw new PhoneLinkError(400, '请求格式不对');
          await a.dropLane(id, b.lane, folder);
        } else await (name === 'run-stop' ? a.haltRequest : a.goOnRequest)(id, folder);
        this.notify('requests', id);
        return { ok: true };
      }
      case 'outline':
        return outlineView(await scoped(a.outlineState, request()));
      case 'report-diff':
        return scoped(a.reportDiff, request(), b.part, index('index'), b.revision, b.offset);
      case 'work': {
        const id = request();
        const state = await scoped(a.workState, id);
        const shots = a.shots ? await Promise.resolve(a.shots(id)).catch(() => ({})) : {};
        return workView(state, shotsView(shots));
      }
      case 'works': return a.works ? (await a.works()).map(({ versions, runs, phone: _here, ...w }) => w) : [];   // 作品: what the projects delivered
      case 'work-shot':
      case 'work-open':
      case 'work-say': {
        if (!a.workSite) throw new PhoneLinkError(404, '不支持的操作');
        if (typeof b.id !== 'string' || !/^[0-9a-f]{16}$/.test(b.id)) throw new PhoneLinkError(400, '请求格式不对');
        if (name === 'work-shot') return { src: await a.workShot(b.id) };
        if (name === 'work-say') {
          if (typeof b.text !== 'string' || !b.text.trim() || b.text.length > 2000) throw new PhoneLinkError(400, '请说一句想改哪里');
          const said = await a.workSay(b.id, b.text);
          return { created: Boolean(said.created), reply: String(said.reply || '').slice(0, 1000) };
        }
        const { state, site } = await a.workSite(b.id);
        return site ? { state, path: '/w/' + this._ticket(site, phone.id) + '/' + site.entry.split('/').map(encodeURIComponent).join('/') } : { state };
      }
      case 'shot': {   // one picture of a module's page, as the trial run took it (on a phone-sized screen, or a computer's)
        if (!a.shot) throw new PhoneLinkError(404, '不支持的操作');
        if (b.which !== 'mobile' && b.which !== 'desktop') throw new PhoneLinkError(400, '请求格式不对');
        const src = await scoped(a.shot, request(), index('module'), b.which);
        return { src: typeof src === 'string' && src.startsWith('data:image/png;base64,') ? src : null };
      }
      case 'shot-points': {
        const id = request(), module = index('module');
        if (!['desktop', 'mobile'].includes(b.which) || !a.shots) throw new PhoneLinkError(400, '请求格式不对');
        const state = await scoped(a.workState, id);
        const m = state?.modules?.find(item => item.index === module);
        const finished = m?.state === 'done' && state.finished;
        if (finished && !this.allowStart) throw new PhoneLinkError(403, '交付后的修改请在电脑上确认');
        if (!m || (m.state !== 'accepting' && !finished)) throw new PhoneLinkError(409, '验收版本已经更新');
        const rec = (await a.shots(id))[module];
        const step = m.steps?.at(-1)?.step_no;
        if (!rec?.commit || rec.at !== b.at || !m.commit?.startsWith(rec.commit) || !step)
          throw new PhoneLinkError(409, '验收版本已经更新');
        const anchors = (rec.points?.[b.which] || []).map(({ label, tag, rect }) => ({ label, tag, rect }));
        return { step, anchors };
      }
      case 'point-feedback': {
        const id = request(), module = index('module');
        if (!Number.isSafeInteger(b.step) || b.step < 1 || !Array.isArray(b.points) || !a.pointFeedback)
          throw new PhoneLinkError(400, '请求格式不对');
        if (!this.allowStart && (await scoped(a.workState, id))?.modules?.find(m => m.index === module)?.state !== 'accepting')
          throw new PhoneLinkError(403, '交付后的修改请在电脑上确认');
        await scoped(a.pointFeedback, id, module, b.step, b.at, b.points, this.allowStart);
        this.notify('work', id);
        return { ok: true };
      }
      case 'start-words': {   // what the confirm sheet says, the same words as the computer's dialog
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        const w = await scoped(a.startWords, request());
        return { title: String(w.title || '').slice(0, 200), detail: String(w.detail || '').slice(0, 4000), covered: Boolean(w.covered),
          scopes: w.covered ? [] : SCOPES, requestWords: String(w.requestWords || '').slice(0, 2000) };
      }
      case 'approve':   // confirming the outline starts the work: the phone's own confirm sheet stands in for the native dialog
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        return pick(await scoped(a.approveOutline, request(), { version: index('version'), scope: scope() }), ['approved']);
      case 'start':
        if (!this.allowStart) throw new PhoneLinkError(403, '开工请在电脑上确认');
        return pick(await scoped(a.startWork, request(), { scope: scope() }), ['started']);
      case 'revise': {   // "想改哪里" in plain words: the planning AI revises the outline (nothing starts)
        const note = typeof b.note === 'string' ? b.note.trim() : '';
        if (!note) throw new PhoneLinkError(400, '请说一句想改哪里');
        if (note.length > 2000) throw new PhoneLinkError(400, '补充的话太长了（最多 2000 个字）');
        const id = request();
        const folder = await folderOf();
        if (folder && a.ownsRequest && !(await a.ownsRequest(folder, id))) throw new PhoneLinkError(404, '这个项目里找不到这条需求');
        (folder ? a.reviseOutline(id, note, folder) : a.reviseOutline(id, note)).then(() => this.notify('outline', id), () => this.notify('outline', id));
        this.notify('outline', id);
        return { revising: true };
      }
      case 'stop':
        await scoped(a.stopWork, request());
        return { stopping: true };
      case 'decide': {
        if (typeof b.passed !== 'boolean') throw new PhoneLinkError(400, '请求格式不对');
        const reason = typeof b.reason === 'string' ? b.reason.slice(0, 1000) : null;
        if (!b.passed && !(reason && reason.trim())) throw new PhoneLinkError(400, '请说一句哪里不对');
        return workView(await scoped(a.decide, request(), index('module'), index('criterion'), b.passed, reason));
      }
      case 'answer': {   // 决定卡片: an option of a card; any option but the first needs a sentence of why
        if (!Number.isSafeInteger(b.card) || !Number.isInteger(b.choice) || typeof a.answer !== 'function') throw new PhoneLinkError(400, '请求格式不对');
        const reason = typeof b.reason === 'string' ? b.reason.slice(0, 1000) : null;
        if (b.choice !== 0 && !(reason && reason.trim())) throw new PhoneLinkError(400, '请说一句哪里不对');
        return workView(await scoped(a.answer, request(), b.card, b.choice, reason));
      }
      case 'merge': {   // 「合并」 on the phone: its own confirm card asked first (like the start approval)
        if (!this.allowStart) throw new PhoneLinkError(403, '合并请在电脑上确认');
        if (typeof a.mergePr !== 'function') throw new PhoneLinkError(404, '不支持的操作');
        const id = request();
        if (!Number.isSafeInteger(b.number) || typeof b.targetDigest !== 'string' || !/^[a-f0-9]{64}$/.test(b.targetDigest)) throw new PhoneLinkError(400, '请重新查看合并请求');
        const out = await scoped(a.mergePr, id, { number: b.number, targetDigest: b.targetDigest });
        this.notify('work', id);
        return { merged: Boolean(out && out.merged), synced: Boolean(out && out.synced), words: out && out.words ? String(out.words).slice(0, 300) : null };
      }
      case 'card-act': {   // 放进项目、付费、加预算: the option on the card, done by card-actions.js as on the computer
        if (!this.allowStart) throw new PhoneLinkError(403, '需要开工权限');
        if (!a.cardAct) throw new PhoneLinkError(404, '不支持的操作');
        if (!b.act || !PHONE_ACTS.includes(b.act.do)) throw new PhoneLinkError(400, '请求格式不对');
        try { return await a.cardAct({ project: b.project, request: b.request, act: b.act }); }
        catch (error) { throw new PhoneLinkError(409, error.message === 'refused' ? '请求格式不对' : error.message); }
      }
      case 'swarm': {
        if (!this.allowStart) throw new PhoneLinkError(403, '调整并行路数请在电脑上操作');
        if (typeof a.setSwarm !== 'function') throw new PhoneLinkError(404, '不支持的操作');
        const id = request();
        const n = b.n === 'off' || b.n === 0 ? 0 : b.n;
        if (!Number.isInteger(n) || (n !== 0 && (n < 2 || n > 6))) throw new PhoneLinkError(400, '并行路数请选 2 到 6 路，或 0 关闭并行');
        const folder = await folderOf() || (await a.appState()).project?.folder;
        if (!folder || (a.ownsRequest && !(await a.ownsRequest(folder, id)))) throw new PhoneLinkError(404, '这个项目里找不到这条需求');
        const res = await a.setSwarm(folder, id, n);
        this.notify('requests', id);
        return { request: id, n: res && Number.isInteger(res.n) ? res.n : n };
      }
      case 'retry':
        return workView(await scoped(a.retry, request(), index('module'), typeof b.note === 'string' ? b.note.slice(0, 1000) : ''));
      default:
        throw new PhoneLinkError(404, '不支持的操作');
    }
  }
}

module.exports = { PhoneLink, PhoneLinkError, normalShort, SCOPES, HANDS_OFF, qrSvg, documentView, isLocalAddress, isAddressHost, isTailnetAddress, tailnetAddress, lanAddress, requestView, roomView, needOf, assistantRoute, askAssistant, foundProject,
  outlineView, workView, shotsView, projectId, PAIR_MINUTES };
