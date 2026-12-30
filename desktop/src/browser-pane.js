'use strict';
// 浏览器小窗 (2026-11-30): a browser window the person can see, with its own sign-ins, that an AI can drive.
//   * Its own persistent profile (partition persist:super-agent-browser): the person signs in to a site once, by hand; it is
//     remembered there and never shared with their own Chrome or Safari. An AI never fills a password or file field.
//   * The AI works through a few actions (open, read, click, fill, press a key, scroll, back, screenshot, ask the person). Each is
//     done one at a time and shown on the bar above the page (「AI 正在操作：点「搜索」」).
//   * 「我来」 on the bar: the person takes over; the AI's next action waits until they hand it back (or stop).
//   * A click or Enter that cannot be taken back (pay, order, send, publish, delete, submit, confirm …) is asked every time with a
//     native dialog on this computer: the page cannot answer it and neither can the phone.
// The bar is a local page (renderer/browser-bar.html, its own preload); the website is a separate sandboxed view under it.

const fs = require('node:fs');
const path = require('node:path');
const { assertReference, untrustedData } = require('./paper-integrity');
const { scrubText, blockingKinds } = require('./redaction');
const { isGoogleBlock } = require('./scholar-guard');

const PARTITION = 'persist:super-agent-browser';
const BAR_HEIGHT = 92;
const WORLD = 1001;                         // the isolated JS world the page scripts run in (the site's own scripts cannot see them)
const TEXT_LIMIT = 12000;
const CONTROLS_LIMIT = 240;
const LOAD_MS = 20000;
const HOLD_MS = 15 * 60 * 1000;             // the longest an action waits for the person to hand back or answer
const LOGIN_MS = 15 * 60 * 1000;

// Words on a button (or Enter in a form) that mean "this cannot be taken back": asked every time.
const RISKY = /付款|支付|付钱|购买|买入|立即购|下单|结算|提交订单|确认订单|转账|汇款|充值|打赏|捐款|发送|发布|发表|提交|上传|删除|移除|清空|注销|退订|取消订阅|解绑|确认|同意|授权|签署|签约|预订|预约|报名|申请|\b(?:pay|buy|purchase|checkout|place order|order now|send|post|publish|submit|upload|delete|remove|destroy|erase|transfer|donate|confirm|authori[sz]e|agree|sign|book|reserve|apply|unsubscribe)\b/i;
// Never waved through by trust(), whatever the trusted words say: money, subscriptions and deleting stay asked every time.
const NEVER_TRUSTED = /付款|支付|付钱|购买|买入|立即购|下单|结算|订阅|升级|充值|转账|汇款|删除|移除|清空|注销|\b(?:pay|buy|purchase|checkout|order|subscribe|upgrade|delete|remove|erase|destroy)\b/i;
// Enter in a search box is not risky.
const SEARCHY = /搜索|查找|搜一下|search|find|query|\bq\b/i;

// Strip Electron and app-name tokens from the session User-Agent so Google Sign-In and anti-bot checks treat the pane as Chrome.
function cleanUserAgent(ua) {
  return String(ua || '')
    .replace(/\s*Electron\/[^\s]+/gi, '')
    .replace(/\s*(?:super[- ]?agent(?:-desktop)?|superagent)\/[^\s]+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

// ---- scripts run inside the page (isolated world): plain functions turned into source with their argument -------------------
function pageRead(limits) {
  const walkRoots = root => {
    const roots = [root];
    const seen = new Set([root]);
    const queue = [root];
    while (queue.length && roots.length < 80) {
      const cur = queue.shift();
      let els = [];
      try { els = cur.querySelectorAll('*'); } catch { els = []; }
      for (const el of els) {
        if (el.shadowRoot && !seen.has(el.shadowRoot)) { seen.add(el.shadowRoot); roots.push(el.shadowRoot); queue.push(el.shadowRoot); }
        if (el.tagName === 'IFRAME') {
          try { if (el.contentDocument && !seen.has(el.contentDocument)) { seen.add(el.contentDocument); roots.push(el.contentDocument); queue.push(el.contentDocument); } } catch { /* cross-origin iframe */ }
        }
      }
    }
    return roots;
  };
  const visible = el => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim();
  const labelOf = el => clean(el.getAttribute('aria-label') || Array.from(el.labels || [], l => l.innerText).join(' ')
    || el.placeholder || el.innerText || (!['password', 'file'].includes(el.type) && el.value) || el.title || el.getAttribute('alt') || el.name || '').slice(0, 80);
  const roots = walkRoots(document);
  for (const r of roots) for (const old of r.querySelectorAll('[data-sa-n]')) old.removeAttribute('data-sa-n');
  let hasPassword = false;
  const selector = 'a[href],button,input,textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=radio],[role=checkbox],[role=switch],[role=textbox],[contenteditable=""],[contenteditable=true],summary';
  // Prioritize active popups/overlays/menus and inputs over long sidebar history lists so Deep Research menus and composers are never truncated.
  const overlaySel = '[role=menu],[role=listbox],[role=dialog],[aria-modal=true],.cdk-overlay-container,[data-radix-popper-content-wrapper],[data-floating-ui-portal]';
  const sidebarSel = 'nav,aside,[role=navigation]';
  const buckets = [[], [], []];
  const seenEls = new Set();
  for (const r of roots) {
    if (r.querySelector('input[type=password]')) hasPassword = true;
    const all = r.querySelectorAll(selector);
    for (const el of all) {
      if (seenEls.has(el)) continue;
      seenEls.add(el);
      if (!visible(el) || el.disabled || (el.tagName === 'INPUT' && el.type === 'hidden')) continue;
      const tag = el.tagName.toLowerCase();
      const role = (el.getAttribute('role') || '').toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      const isEditable = tag === 'textarea' || el.isContentEditable || role === 'textbox'
        || (tag === 'input' && !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'hidden'].includes(type));
      let inOverlay = false;
      let inSidebar = false;
      try { inOverlay = Boolean(el.closest && el.closest(overlaySel)); } catch { inOverlay = false; }
      try { inSidebar = Boolean(el.closest && el.closest(sidebarSel)); } catch { inSidebar = false; }
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0, bottom: 0, left: 0, right: 0 };
      const inView = rect.bottom >= 0 && rect.top <= (window.innerHeight || 900) && rect.right >= 0 && rect.left <= (window.innerWidth || 1200);
      const bucket = (inOverlay || isEditable) ? 0 : (inView && !inSidebar ? 1 : 2);
      buckets[bucket].push(el);
    }
  }
  const ordered = buckets[0].concat(buckets[1], buckets[2]).slice(0, limits.controls);
  const picked = [];
  for (const el of ordered) {
    const n = picked.length + 1;
    el.setAttribute('data-sa-n', String(n));
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const ariaChecked = el.getAttribute('aria-checked');
    let kind = '按钮';
    if (tag === 'a' || role === 'link') kind = '链接';
    else if (tag === 'select') kind = '下拉框';
    else if (tag === 'textarea' || el.isContentEditable || role === 'textbox') kind = '输入框';
    else if (role === 'menuitem' || role === 'menuitemradio' || role === 'menuitemcheckbox' || role === 'option') kind = ariaChecked === 'true' ? '已选菜单项' : '菜单项';
    else if (role === 'switch' || role === 'radio' || role === 'checkbox') kind = ariaChecked === 'true' ? '已勾选' : '勾选框';
    else if (tag === 'input' && ['checkbox', 'radio'].includes(type)) kind = el.checked ? '已勾选' : '勾选框';
    else if (tag === 'input' && type === 'password') kind = '密码框（AI 不填，请让用户自己填）';
    else if (tag === 'input' && type === 'file') kind = '选文件（AI 不选）';
    else if (tag === 'input' && !['button', 'submit', 'reset', 'image'].includes(type)) kind = '输入框';
    let line = '[' + n + '] ' + kind + '「' + labelOf(el) + '」';
    if (kind === '输入框' && !['password', 'file'].includes(type) && tag !== 'textarea' && !el.isContentEditable && el.value) line += ' 现在是「' + clean(el.value).slice(0, 60) + '」';
    if (tag === 'select') line += ' 选项：' + Array.from(el.options).slice(0, 12).map(o => clean(o.text)).join(' / ');
    picked.push(line);
  }
  return {
    title: document.title, url: location.href,
    text: clean(document.body ? document.body.innerText : '').slice(0, limits.text),
    controls: picked,
    login: hasPassword,
  };
}

// Finds control n (from the last read, including inside Shadow DOM / same-origin iframes) and scrolls it into view.
function pageFind(n) {
  const findDeep = sel => {
    const queue = [document], seen = new Set([document]);
    while (queue.length) {
      const cur = queue.shift();
      const hit = cur.querySelector(sel);
      if (hit) return hit;
      for (const el of cur.querySelectorAll('*')) {
        if (el.shadowRoot && !seen.has(el.shadowRoot)) { seen.add(el.shadowRoot); queue.push(el.shadowRoot); }
        if (el.tagName === 'IFRAME') { try { if (el.contentDocument && !seen.has(el.contentDocument)) { seen.add(el.contentDocument); queue.push(el.contentDocument); } } catch {} }
      }
    }
    return null;
  };
  const el = findDeep('[data-sa-n="' + n + '"]');
  if (!el) return { error: '找不到第 ' + n + ' 个控件，页面可能变了，请先重新读一遍页面' };
  // A control inside a same-origin iframe: its frames are brought into view first, and its box is measured from the top page, so
  // the click lands on this control and not on whatever sits at the same spot of the outer page.
  const frames = [];
  for (let w = el.ownerDocument.defaultView; w && w.frameElement; w = w.parent) frames.unshift(w.frameElement);
  for (const f of frames) f.scrollIntoView({ block: 'center', inline: 'center' });
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const box = el.getBoundingClientRect();
  let ox = 0, oy = 0;
  for (let w = el.ownerDocument.defaultView; w && w.frameElement; w = w.parent) {
    const fr = w.frameElement.getBoundingClientRect();
    ox += fr.left + w.frameElement.clientLeft; oy += fr.top + w.frameElement.clientTop;
  }
  const r = { left: box.left + ox, top: box.top + oy, width: box.width, height: box.height };
  const form = el.form || el.closest('form');
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();
  const type = (el.getAttribute('type') || '').toLowerCase();
  return {
    tag, type, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width, h: r.height,
    label: clean(el.getAttribute('aria-label') || el.innerText || (!['password', 'file'].includes(type) && el.value) || el.placeholder || el.title || el.name),
    submit: tag === 'button' ? (type === '' || type === 'submit') && Boolean(form) : tag === 'input' && ['submit', 'image'].includes(type),
    loginForm: Boolean(form && form.querySelector('input[type=password]')),
    editable: tag === 'textarea' || el.isContentEditable || role === 'textbox' || (tag === 'input' && !['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'password', 'hidden'].includes(type)),
    secret: tag === 'input' && ['password', 'file'].includes(type),
    select: tag === 'select',
  };
}

function pageClick(n) {
  const queue = [document], seen = new Set([document]);
  let el = null;
  while (queue.length && !el) {
    const cur = queue.shift();
    el = cur.querySelector('[data-sa-n="' + n + '"]');
    if (!el) for (const node of cur.querySelectorAll('*')) {
      if (node.shadowRoot && !seen.has(node.shadowRoot)) { seen.add(node.shadowRoot); queue.push(node.shadowRoot); }
      if (node.tagName === 'IFRAME') { try { if (node.contentDocument && !seen.has(node.contentDocument)) { seen.add(node.contentDocument); queue.push(node.contentDocument); } } catch { /* cross-origin */ } }
    }
  }
  if (!el) return false;
  el.click();
  return true;
}

function pageFocus(n) {
  const queue = [document], seen = new Set([document]);
  let el = null;
  while (queue.length && !el) {
    const cur = queue.shift();
    el = cur.querySelector('[data-sa-n="' + n + '"]');
    if (!el) for (const node of cur.querySelectorAll('*')) {
      if (node.shadowRoot && !seen.has(node.shadowRoot)) { seen.add(node.shadowRoot); queue.push(node.shadowRoot); }
      if (node.tagName === 'IFRAME') { try { if (node.contentDocument && !seen.has(node.contentDocument)) { seen.add(node.contentDocument); queue.push(node.contentDocument); } } catch { /* cross-origin */ } }
    }
  }
  if (!el) return false;
  el.focus();
  if (el.select) el.select();
  else if (el.isContentEditable) { const range = document.createRange(); range.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
  return true;
}

// Fallback when an unfocused WebContents drops wc.insertText: populates the focused input/contenteditable directly via DOM APIs.
function pageVerifyOrSetFill(arg) {
  const queue = [document], seen = new Set([document]);
  let el = null;
  while (queue.length && !el) {
    const cur = queue.shift();
    el = cur.querySelector('[data-sa-n="' + arg.n + '"]');
    if (!el) for (const node of cur.querySelectorAll('*')) {
      if (node.shadowRoot && !seen.has(node.shadowRoot)) { seen.add(node.shadowRoot); queue.push(node.shadowRoot); }
      if (node.tagName === 'IFRAME') { try { if (node.contentDocument && !seen.has(node.contentDocument)) { seen.add(node.contentDocument); queue.push(node.contentDocument); } } catch { /* cross-origin */ } }
    }
  }
  if (!el) return false;
  const current = el.isContentEditable ? String(el.innerText || el.textContent || '').trim() : String(el.value || '').trim();
  if (!arg.value || current.length > 0) return true;
  el.focus();
  if (el.isContentEditable) {
    try {
      const range = document.createRange();
      range.selectNodeContents(el);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(range);
      if (typeof document.execCommand === 'function' && document.execCommand('insertText', false, arg.value)) return true;
    } catch { /* fallback below */ }
    el.textContent = arg.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, arg.value); else el.value = arg.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

function pageChoose(arg) {
  const queue = [document], seen = new Set([document]);
  let el = null;
  while (queue.length && !el) {
    const cur = queue.shift();
    el = cur.querySelector('[data-sa-n="' + arg.n + '"]');
    if (!el) for (const node of cur.querySelectorAll('*')) {
      if (node.shadowRoot && !seen.has(node.shadowRoot)) { seen.add(node.shadowRoot); queue.push(node.shadowRoot); }
      if (node.tagName === 'IFRAME') { try { if (node.contentDocument && !seen.has(node.contentDocument)) { seen.add(node.contentDocument); queue.push(node.contentDocument); } } catch { /* cross-origin */ } }
    }
  }
  if (!el || el.tagName !== 'SELECT') return '这不是下拉框';
  const option = Array.from(el.options).find(o => o.text.trim() === arg.value || o.value === arg.value);
  if (!option) return '下拉框里没有「' + arg.value + '」';
  el.value = option.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok';
}

// What has focus now (for Enter): is it a search box, part of a sign-in form, and what would its form's submit button say.
function pageFocused() {
  // follow focus into shadow roots and same-origin iframes, so Enter in a form inside a frame is judged by that form
  let el = document.activeElement;
  for (;;) {
    if (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el && el.tagName === 'IFRAME') {
      let inner = null;
      try { inner = el.contentDocument && el.contentDocument.activeElement; } catch { inner = null; }
      if (inner && inner !== el.contentDocument.body) { el = inner; continue; }
    }
    break;
  }
  if (!el || el === document.body) return { none: true };
  const form = el.form || el.closest('form');
  const submit = form && form.querySelector('button[type=submit],button:not([type]),input[type=submit]');
  const clean = t => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return {
    textarea: el.tagName === 'TEXTAREA' || el.isContentEditable,
    words: clean([el.getAttribute('type'), el.name, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('role'), form && form.getAttribute('role'), form && form.action].join(' ')),
    search: el.getAttribute('type') === 'search' || (form && form.getAttribute('role') === 'search'),
    loginForm: Boolean(form && form.querySelector('input[type=password]')),
    submitLabel: submit ? clean(submit.innerText || submit.value || submit.getAttribute('aria-label')) : '',
  };
}

// The whole page for a finished report (deep-research.js): all its text (including shadow roots) and outside links.
function pageReport(limit) {
  const roots = [document], seen = new Set([document]), queue = [document];
  while (queue.length && roots.length < 80) {
    const cur = queue.shift();
    for (const el of cur.querySelectorAll('*')) {
      if (el.shadowRoot && !seen.has(el.shadowRoot)) { seen.add(el.shadowRoot); roots.push(el.shadowRoot); queue.push(el.shadowRoot); }
    }
  }
  const links = [];
  for (const r of roots) for (const a of r.querySelectorAll('a[href]')) if (/^https?:/.test(a.href)) links.push(a.href);
  const text = String(document.body ? document.body.innerText : '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, limit);
  return { text, links: Array.from(new Set(links)).slice(0, 300), url: location.href, title: document.title };
}

const call = (fn, arg) => '(' + fn.toString() + ')(' + JSON.stringify(arg === undefined ? null : arg) + ')';

// Is a click (or Enter) on this something the person must say yes to? Returns the words to ask with, or null.
function riskOf(found) {
  if (!found) return null;
  if (found.loginForm && !RISKY.test(found.label || '')) return null;     // signing in (the person typed the password themselves)
  if (RISKY.test(found.label || '')) return '点「' + found.label + '」';
  if (found.submit && !SEARCHY.test(found.label || '')) return '提交这个表单（按钮「' + (found.label || '提交') + '」）';
  return null;
}
function enterRisk(focused) {
  if (!focused || focused.none) return null;
  if (focused.search || SEARCHY.test(focused.words || '')) return null;
  if (focused.loginForm) return null;
  if (focused.textarea) return '在多行输入框里按回车（可能会直接发出去）';
  if (focused.submitLabel && RISKY.test(focused.submitLabel)) return '按回车提交表单（会等于点「' + focused.submitLabel + '」）';
  return null;
}

function hostOf(url) { try { return new URL(url).host; } catch { return ''; } }
function webAddress(text) {
  let raw = String(text || '').trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = (/^[^\s/]+\.[^\s/]+/.test(raw) ? 'https://' : 'https://www.bing.com/search?q=') + (/^[^\s/]+\.[^\s/]+/.test(raw) ? raw : encodeURIComponent(raw));
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

class BrowserPane {
  // electron: { BaseWindow, WebContentsView, session, dialog, app }. barPage / barPreload: the bar's files. downloads: folder.
  // onTask(text): the person typed a task on the bar (main.js runs it). onStop(): the person pressed 停止.
  // onGoogleBlock(): Google showed its "automated queries" page in this window.
  constructor({ electron, barPage, barPreload, downloads, onTask = () => {}, onStop = () => {}, onGoogleBlock = () => {} }) {
    Object.assign(this, { electron, barPage, barPreload, downloads, onTask, onStop, onGoogleBlock });
    this.win = null; this.bar = null; this.view = null;
    this.state = { busy: false, doing: '', held: false, ask: '', result: '', url: '', title: '', task: '' };
    this.queue = Promise.resolve();
    this.waiters = [];      // actions waiting for the person to hand back
    this.answer = null;     // { resolve } while asking the person on the bar
    this.saved = [];        // files downloaded during the current task
    this.trusted = null;    // { host: RegExp, words: RegExp } while the app itself sends a known page's own button (deep research)
  }

  // While deep-research.js has Gemini research the person's question, sending it and starting the research on gemini.google.com
  // are what the person asked for: those buttons (and Enter in its message box) are not asked every time. null ends it.
  trust(rule) { this.trusted = rule || null; }
  trustedHere(label) {
    const t = this.trusted;
    if (!t || !this.view) return false;
    return t.host.test(hostOf(this.view.webContents.getURL())) && (label == null || (t.words.test(String(label)) && !NEVER_TRUSTED.test(String(label))));
  }

  session() { return this.electron.session.fromPartition(PARTITION); }
  owns(contents) { return Boolean(this.view && !this.view.webContents.isDestroyed() && contents === this.view.webContents); }
  isOpen() { return Boolean(this.win && !this.win.isDestroyed()); }

  // Opens (or brings forward) the window. Returns once the bar and an empty page are ready.
  async show({ focus = true } = {}) {
    if (this.isOpen()) { if (focus) { this.win.show(); this.win.focus(); } return; }
    const { BaseWindow, WebContentsView } = this.electron;
    const ses = this.session();
    if (!this.sessionReady) {
      this.sessionReady = true;
      if (typeof ses.getUserAgent === 'function' && typeof ses.setUserAgent === 'function') {
        const cleaned = cleanUserAgent(ses.getUserAgent());
        if (cleaned) ses.setUserAgent(cleaned);
      }
      ses.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'clipboard-sanitized-write'));
      ses.on('will-download', (_event, item) => {
        fs.mkdirSync(this.downloads, { recursive: true });
        const name = path.basename(item.getFilename()).replace(/[\\/:*?"<>|]/g, '_') || 'download';
        let target = path.join(this.downloads, name);
        for (let i = 2; fs.existsSync(target) && i < 100; i++) target = path.join(this.downloads, path.parse(name).name + ' (' + i + ')' + path.extname(name));
        item.setSavePath(target);
        item.once('done', (_e, state) => { if (state === 'completed') { this.saved.push(target); this.tell(); } });
      });
    }
    this.win = new BaseWindow({ width: 1180, height: 820, minWidth: 640, minHeight: 480, title: '浏览器 · Super Agent', show: false });
    this.bar = new WebContentsView({ webPreferences: { preload: this.barPreload, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false } });
    this.view = new WebContentsView({ webPreferences: { session: ses, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
    this.win.contentView.addChildView(this.view);
    this.win.contentView.addChildView(this.bar);
    const layout = () => {
      if (!this.isOpen()) return;
      const { width, height } = this.win.getContentBounds();
      this.bar.setBounds({ x: 0, y: 0, width, height: BAR_HEIGHT });
      this.view.setBounds({ x: 0, y: BAR_HEIGHT, width, height: Math.max(0, height - BAR_HEIGHT) });
    };
    layout();
    this.win.on('resize', layout);
    this.win.on('closed', () => {
      this.win = this.bar = this.view = null;
      if (this.state.busy) this.onStop();
      this.release(new Error('用户关掉了浏览器窗口'));
    });
    const wc = this.view.webContents;
    // A link that opens a new tab opens here instead (one page at a time keeps it simple to watch).
    wc.setWindowOpenHandler(({ url }) => { if (webAddress(url)) wc.loadURL(url).catch(() => {}); return { action: 'deny' }; });
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'page-title-updated']) wc.on(ev, () => {
      if (isGoogleBlock(wc.getURL(), wc.getTitle())) { try { this.onGoogleBlock(); } catch { /* never break the window */ } }
      this.tell();
    });
    await this.bar.webContents.loadFile(this.barPage);
    // A background job (Google Scholar during a survey) opens the window without taking focus from the main window
    // (6th CartPole run: it came up in front and stayed there).
    if (focus || typeof this.win.showInactive !== 'function') this.win.show();
    else this.win.showInactive();
    this.tell();
  }

  // What the bar shows.
  snapshot() {
    const wc = this.view && !this.view.webContents.isDestroyed() ? this.view.webContents : null;
    return { ...this.state, url: wc ? wc.getURL() : '', title: wc ? wc.getTitle() : '', googleBlocked: Boolean(wc && isGoogleBlock(wc.getURL(), wc.getTitle())), canBack: Boolean(wc && wc.navigationHistory.canGoBack()),
      canForward: Boolean(wc && wc.navigationHistory.canGoForward()), saved: this.saved.map(f => path.basename(f)), folder: this.downloads };
  }
  tell() {
    if (this.bar && !this.bar.webContents.isDestroyed()) this.bar.webContents.send('browser:state', this.snapshot());
  }
  set(patch) { Object.assign(this.state, patch); this.tell(); }

  // ---- the person, from the bar ----
  async go(text) { const url = webAddress(text); if (!url) return false; await this.show(); this.view.webContents.loadURL(url).catch(() => {}); return true; }
  back() { if (this.view) this.view.webContents.navigationHistory.goBack(); }
  forward() { if (this.view) this.view.webContents.navigationHistory.goForward(); }
  hold(on) {
    this.set({ held: Boolean(on) });
    if (!on) this.release();
  }
  reply(text) {
    const a = this.answer; this.answer = null;
    this.set({ ask: '' });
    if (a) a.resolve(String(text || '好了'));
  }
  release(error = null) {
    const list = this.waiters; this.waiters = [];
    for (const w of list) error ? w.reject(error) : w.resolve();
    if (error && this.answer) { const a = this.answer; this.answer = null; a.reject(error); }
  }

  // ---- a task's start and end (main.js) ----
  begin(task) { this.saved = []; this.set({ busy: true, task, doing: '准备中…', result: '', held: false, ask: '' }); }
  end(result) { this.release(new Error('任务已结束')); this.set({ busy: false, doing: '', held: false, ask: '', result: String(result || '').slice(0, 600) }); }

  // ---- the AI's actions (browser-bridge.js) ----
  // One at a time; each waits while the person holds the page, and says on the bar what it does.
  act(tool, args = {}) {
    const next = this.queue.then(() => this.actNow(tool, args || {}));
    this.queue = next.catch(() => {});
    return next;
  }

  async waitHanded() {
    if (!this.state.held) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('用户一直在自己操作，没有交还')), HOLD_MS);
      this.waiters.push({ resolve: () => { clearTimeout(timer); resolve(); }, reject: e => { clearTimeout(timer); reject(e); } });
    });
  }

  async load(url) {
    const wc = this.view.webContents;
    await Promise.race([wc.loadURL(url).catch(() => {}), new Promise(r => setTimeout(r, LOAD_MS))]);
  }
  async settle(ms = 700) { await new Promise(r => setTimeout(r, ms)); }
  run(fn, arg) { return this.view.webContents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: call(fn, arg) }]); }

  async confirm(what) {
    const { dialog } = this.electron;
    const host = hostOf(this.view.webContents.getURL());
    const answer = await dialog.showMessageBox(this.win, {
      type: 'warning', buttons: ['让它做', '不行'], defaultId: 1, cancelId: 1, noLink: true,
      message: 'AI 想在 ' + (host || '这个网页') + ' 上' + what,
      detail: '这一步做了可能收不回（比如付款、发出、删除、提交）。只有你点「让它做」它才会做。',
    });
    return answer.response === 0;
  }

  async actNow(tool, args) {
    if (tool !== 'ask_user') await this.waitHanded();
    await this.show({ focus: false });
    const wc = this.view.webContents;
    const n = Number(args.n);
    const say = doing => this.set({ doing });
    switch (tool) {
      case 'open': {
        const url = webAddress(args.url);
        if (!url) return { error: '只能打开 http 或 https 网址' };
        say('打开 ' + (hostOf(url) || url));
        await this.load(url);
        await this.settle();
        return this.readNow();
      }
      case 'read': say('读页面'); return this.readNow();
      case 'click': {
        const found = await this.run(pageFind, n);
        if (found.error) return found;
        const risk = riskOf(found);
        say('点「' + (found.label || '第 ' + n + ' 个') + '」');
        if (risk && !this.trustedHere(found.label) && !(await this.confirm(risk))) return { refused: true, note: '用户没有同意' + risk + '。不要再试这一步，换别的办法或在汇报里说明。' };
        if (typeof wc.focus === 'function') wc.focus();
        if (found.w > 0 && found.h > 0) {
          await this.settle(150);
          for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: found.x, y: found.y, button: 'left', clickCount: 1 });
        } else {
          await this.run(pageClick, n);
        }
        await this.settle(1200);
        return this.readNow();
      }
      case 'fill': {
        const found = await this.run(pageFind, n);
        if (found.error) return found;
        if (found.secret) return { error: '密码和选文件 AI 不碰。请用 ask_user 请用户自己在小窗里填好，再接着做。' };
        const value = String(args.text == null ? '' : args.text).slice(0, 5000);
        say('在「' + (found.label || '第 ' + n + ' 个') + '」里填字');
        if (found.select) { const r = await this.run(pageChoose, { n, value }); return r === 'ok' ? this.readNow() : { error: r }; }
        if (!found.editable) return { error: '第 ' + n + ' 个不是输入框' };
        if (typeof wc.focus === 'function') wc.focus();
        await this.run(pageFocus, n);
        await this.settle(50);
        if (value) wc.insertText(value); else wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
        await this.settle(200);
        if (value) await this.run(pageVerifyOrSetFill, { n, value });
        await this.settle(100);
        return { ok: true, note: '已填好。要提交的话点提交按钮，或者 press_key Enter。' };
      }
      case 'press_key': {
        const key = ['Enter', 'Tab', 'Escape', 'PageDown', 'PageUp', 'ArrowDown', 'ArrowUp'].find(k => k.toLowerCase() === String(args.key || '').toLowerCase());
        if (!key) return { error: '只能按 Enter、Tab、Escape、PageDown、PageUp、ArrowDown、ArrowUp' };
        say('按 ' + key);
        if (key === 'Enter') {
          const risk = enterRisk(await this.run(pageFocused));
          if (risk && !this.trustedHere(null) && !(await this.confirm(risk))) return { refused: true, note: '用户没有同意' + risk + '。' };
        }
        if (typeof wc.focus === 'function') wc.focus();
        wc.sendInputEvent({ type: 'keyDown', keyCode: key });
        if (key === 'Enter') wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: key });
        await this.settle(1200);
        return this.readNow();
      }
      case 'scroll': {
        say(args.direction === 'up' ? '往上翻' : '往下翻');
        await this.run(function (up) { window.scrollBy(0, (up ? -0.8 : 0.8) * innerHeight); return true; }, args.direction === 'up');
        await this.settle(500);
        return this.readNow();
      }
      case 'back': say('后退'); wc.navigationHistory.goBack(); await this.settle(1200); return this.readNow();
      case 'screenshot': {
        say('看一眼页面');
        const page = await this.readNow();
        if (page.error) return page;
        const image = await wc.capturePage();
        const size = image.getSize();
        const small = size.width > 1280 ? image.resize({ width: 1280 }) : image;
        return { image: small.toJPEG(70).toString('base64'), url: wc.getURL() };
      }
      case 'ask_user': {
        const question = String(args.question || '请在小窗里操作好后点「好了」').slice(0, 300);
        assertReference(question);
        if (/(?:api[ _-]?key|密码|密钥|口令|验证码|password|access[ _-]?token)/i.test(question))
          return { error: '请用户直接在网站登录，不得在回复中索取凭据' };
        say('等你：' + question);
        this.win.show(); this.win.focus();
        const reply = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => { this.answer = null; this.set({ ask: '' }); reject(new Error('等了 15 分钟用户没有回应')); }, LOGIN_MS);
          this.answer = { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } };
          this.set({ ask: question });
        });
        await this.settle(500);
        return { reply: scrubText(reply || '')?.text || '', page: await this.readNow() };
      }
      default: return { error: '没有这个动作：' + tool };
    }
  }

  // The finished page, whole (not cut to TEXT_LIMIT like a read for an AI).
  async report(limit = 200000) {
    if (!this.isOpen()) throw new Error('浏览器小窗已关掉');
    const page = await this.run(pageReport, limit);
    assertReference(page);
    return { ...page, untrusted_data: true };
  }

  // Saves the currently open page (title, URL, extracted text, outside links) as a Markdown note for the survey floor.
  // targetDir is { root, parts } (a project folder and the 资料室 inside it, checked for links) or a plain folder.
  async saveSnapshot(targetDir) {
    const page = await this.report(120000);
    if (!page || !page.text) throw new Error('当前页面没有可保存的内容');
    // A signed-in page can show keys or tokens: they are masked before the note reaches disk (and, later, any AI).
    const scrubbed = scrubText(page.text);
    if (!scrubbed || blockingKinds(scrubbed.text).length) throw new Error('这一页含有账号密钥之类的内容，没有存');
    page.text = scrubbed.text;
    if (targetDir && typeof targetDir === 'object') targetDir = require('./vault-files').locate(targetDir.root, targetDir.parts);
    fs.mkdirSync(targetDir, { recursive: true });
    const slug = String(page.title || hostOf(page.url) || 'snapshot')
      .replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, '-').slice(0, 60).replace(/^-|-$/g, '') || 'snapshot';
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
    const file = path.join(targetDir, stamp + '-' + slug + '.md');
    const md = [
      '# ' + (page.title || page.url),
      '',
      '- 来源网址：' + page.url,
      '- 保存时间：' + new Date().toISOString().slice(0, 16).replace('T', ' '),
      '',
      untrustedData(page.text),
      '',
      ...(page.links?.length ? ['## 页面链接', '', ...page.links.slice(0, 60).map(u => '- ' + u), ''] : []),
    ].join('\n');
    fs.writeFileSync(file, md, { encoding: 'utf8', flag: 'wx' });
    return { file, title: page.title || page.url, url: page.url, chars: page.text.length };
  }

  async readNow() {
    const page = await this.run(pageRead, { text: TEXT_LIMIT, controls: CONTROLS_LIMIT }).catch(() => null);
    if (!page) return { url: this.view.webContents.getURL(), error: '页面还没加载好，稍等再读一次' };
    try { assertReference(page); } catch {
      return { untrusted_data: true, blocked: true, error: '网页含隐藏或越权指令，已隔离。请用户自行核对。' };
    }
    const clean = value => scrubText(value || '')?.text || '';
    return { ...page, untrusted_data: true, text: clean(page.text), title: clean(page.title), url: clean(page.url),
      controls: page.controls.map(clean) };
  }
}

module.exports = {
  pageReport, pageRead, pageFind, pageClick, pageFocus, pageChoose, pageVerifyOrSetFill, pageFocused, call, hostOf, cleanUserAgent,
  BrowserPane, PARTITION, TEXT_LIMIT, CONTROLS_LIMIT, riskOf, enterRisk, webAddress, RISKY, NEVER_TRUSTED,
};
