'use strict';
// Telling the person when the work needs them or is done (2026-11-24, after T3 Code's notifications): a system notification while
// the window is not in front, and clicking it opens that request. Nothing is shown while the person is looking at the app.
//   * words(event, info): the title and one line for an event, or null when it is not worth a notification;
//   * Notifier: shows them (Electron's Notification, injected), at most one per request and kind every few seconds.
const QUIET_MS = 8000;

function short(text, n = 24) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// event: {kind: 'outline' | 'critique' | 'paused' | 'error', action?, provider?, message?}
// info: {title: the request's words, modules: workState modules or null, ai: provider name or null}
function words(event, info = {}) {
  const title = info.title ? '「' + short(info.title) + '」' : '你的需求';
  const modules = info.modules || [];
  if (event.kind === 'outline') return { title: '大纲写好了', body: title + '的大纲写好了，等你过目。' };
  if (event.kind === 'critique') return { title: (info.ai || '另一个 AI') + ' 挑完毛病了', body: '看看它对' + title + '大纲的意见。' };
  if (event.kind === 'error') return { title: '停下了，需要你看一下', body: title + '：' + short(event.message || '出了点问题', 60) };
  if (event.kind !== 'paused') return null;
  if (event.action === 'finished') {
    return { title: '全部做好了', body: title + '的 ' + (modules.length || '所有') + (modules.length ? ' 个' : '') + '模块都验收通过了，可以放进你的项目文件夹。' };
  }
  if (event.action === 'wait_person') {
    const m = modules.find(x => x.state === 'accepting');
    const bad = modules.find(x => x.state === 'failed');
    if (m) return { title: '做好一块，等你验收', body: '模块 ' + (m.index + 1) + '「' + short(m.name, 16) + '」做好了，点开验收。' };
    if (bad) return { title: '需要你看一下', body: '模块 ' + (bad.index + 1) + '「' + short(bad.name, 16) + '」没做成，点开看看怎么办。' };
    return { title: '等你决定', body: title + '有一步要你拍板。' };
  }
  if (event.action === 'blocked') return { title: '需要你看一下', body: title + '卡住了，点开看看怎么办。' };
  return null;   // stopped: the person stopped it, or the approval ran out (asked again in its own dialog)
}

class Notifier {
  // Notification: Electron's class (isSupported(), new Notification({title, body, silent}), .on('click'), .show());
  // focused(): whether the person is looking at the window; open(request): show the window on that request.
  constructor({ Notification, focused, open, now = () => Date.now() }) {
    Object.assign(this, { Notification, focused, open, now });
    this.last = new Map();
    this.shown = new Set();   // kept alive until clicked or closed (else they can be collected and the click lost)
  }

  tell(request, event, info) {
    if (this.focused()) return false;
    if (!this.Notification || !this.Notification.isSupported()) return false;
    const w = words(event, info);
    if (!w) return false;
    const key = request + '\u0000' + event.kind + '\u0000' + (event.action || '');
    const at = this.now();
    if (this.last.has(key) && at - this.last.get(key) < QUIET_MS) return false;
    this.last.set(key, at);
    const n = new this.Notification({ title: w.title, body: w.body, silent: false });
    this.shown.add(n);
    const done = () => this.shown.delete(n);
    n.on('click', () => { done(); this.open(request); });
    n.on('close', done);
    n.show();
    return true;
  }
}

module.exports = { words, Notifier, QUIET_MS };
