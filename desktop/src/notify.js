'use strict';
// Calm OS notifications when the app is in the background (inspired by modern multi-agent workbenches:
// tell the person when AI finishes, needs acceptance, or gets blocked — never while they are already looking).

const COOLDOWN_MS = 8000;

function messageFor(kind, info = {}) {
  const label = info.name ? '「' + String(info.name).slice(0, 28) + '」' : '';
  if (kind === 'outline_ready') return { title: 'Super Agent', body: (label ? label + '的' : '') + '大纲已自动打磨完毕，回来确认即可开工' };
  if (kind === 'outline') return { title: 'Super Agent', body: (label ? label + '的' : '') + '大纲写好了，回来确认后就能开工' };
  if (kind === 'critique') {
    if (info.quiet) return null;
    return { title: 'Super Agent', body: (label ? label + '的' : '') + '挑毛病有结果了，回来看看建议' };
  }
  if (kind === 'paused') {
    if (info.action === 'finished') return { title: 'Super Agent', body: (label || '所有模块') + '全部做好了，回来看一眼，满意就一键放进项目文件夹' };
    if (info.action === 'wait_person' && info.decisions > 0)   // 决定卡片: all done, some of it on a recommendation not yet confirmed
      return { title: 'Super Agent', body: (label || '所有模块') + '都做好了，有 ' + info.decisions + ' 个决定是按推荐先做的，确认后就能放进项目' };
    if (info.action === 'wait_person') return { title: 'Super Agent', body: '有模块等你验收，回来看一眼' };
    if (info.action === 'blocked') {
      const reason = info.reason ? '：' + String(info.reason).slice(0, 60) : '';
      return { title: 'Super Agent', body: '有模块卡住了需要你处理' + reason };
    }
    if (info.action === 'ask_again') return { title: 'Super Agent', body: '批准时间到了，回来确认是否继续' };
    return null;
  }
  if (kind === 'error') {
    const reason = info.reason ? '：' + String(info.reason).slice(0, 80) : '';
    return { title: 'Super Agent', body: '开发暂停了' + reason };
  }
  return null;
}

class Notifier {
  constructor({ Notification, isFocused = () => false, onOpen = () => {}, now = () => Date.now(), cooldownMs = COOLDOWN_MS } = {}) {
    this.Notification = Notification || null;
    this.isFocused = isFocused;
    this.onOpen = onOpen;
    this.now = now;
    this.cooldownMs = cooldownMs;
    this.recent = new Map();
  }

  supported() {
    if (!this.Notification) return false;
    if (typeof this.Notification.isSupported === 'function') {
      try { return Boolean(this.Notification.isSupported()); } catch { return false; }
    }
    return true;
  }

  tell(kind, info = {}) {
    if (this.isFocused()) return false;
    if (!this.supported()) return false;
    const msg = messageFor(kind, info);
    if (!msg) return false;
    const key = [info.request || '', kind, info.action || ''].join('|');
    const t = this.now();
    const last = this.recent.get(key);
    if (last !== undefined && t - last < this.cooldownMs) return false;
    this.recent.set(key, t);
    if (this.recent.size > 100) {
      for (const [k, at] of this.recent) if (t - at >= this.cooldownMs) this.recent.delete(k);
    }
    try {
      const n = new this.Notification({ title: msg.title, body: msg.body, silent: false });
      if (typeof n.on === 'function') {
        n.on('click', () => {
          try { this.onOpen({ folder: info.folder || null, request: info.request || null }); } catch { /* ignore */ }
        });
      }
      if (typeof n.show === 'function') n.show();
      return true;
    } catch {
      return false;
    }
  }
}

module.exports = { Notifier, messageFor, COOLDOWN_MS };
