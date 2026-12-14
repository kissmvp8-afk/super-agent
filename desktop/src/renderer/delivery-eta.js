'use strict';
// 项目栏的「预计交付」（2026-12-13，出发大屏式项目栏的右边那格）。只用账本里已经记下的时间：做完的事各用了多久，没做完的事做到哪了。
//   pace(rooms)       -> 一个项目的「步速」：做完的几件各用了多久（按层的类型分），没做完的几件开始了多久、做到几成。只有数字，手机也拿得到。
//   history(paces)    -> 所有项目做完的事放在一起：这个项目自己没做完过某一类时，借别的项目同类的用时。
//   estimate(pace, history, now) -> null | { at, basis, paused }：at 是预计做完的时刻；basis 是拿几件做完的事估的；paused 表示有事在等你，
//                       等你的那段时间算不进去（从你回复起再算）。没做完过任何一件同类的事就不估（宁可不写，也不瞎猜）。
// 各层按楼层顺序一层接一层做；同一层里正在跑的几件一起跑（取最长的），排着队的一件接一件。

(function (root) {
  const HOUR = 3600e3, MIN = 60e3;
  const num = v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const TEMPLATES = new Set(['build', 'research', 'survey', 'writing', 'ops']);
  const kindOf = t => (TEMPLATES.has(t) ? t : 'build');

  // 一间房（一条需求）在账本里的起止：开始、做完、做到几成（0–1，不知道就是 null）
  function pace(rooms) {
    const done = [], open = [];
    for (const r of rooms || []) {
      if (!r) continue;
      const t = kindOf(r.template), start = num(r.startedAt), end = num(r.doneAt);
      if (r.done) {
        // 半分钟以内做完的多半是导入或重放，算进来会把别的估得太乐观；超过 60 天的多半是放着没管
        if (start && end && end - start >= 30e3 && end - start <= 60 * 24 * HOUR) done.push({ t, ms: end - start });
        continue;
      }
      const p = typeof r.progress === 'number' && Number.isFinite(r.progress) ? Math.max(0, Math.min(1, r.progress)) : null;
      open.push({ t, level: Number(r.level) || 0, startedAt: start, progress: p, running: Boolean(r.running), need: Boolean(r.need) });
    }
    return { done, open };
  }

  function median(list) {
    if (!list.length) return null;
    const s = [...list].sort((a, b) => a - b), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function history(paces) {
    const out = {};
    for (const p of paces || []) for (const d of (p && p.done) || []) (out[d.t] ||= []).push(d.ms);
    return out;
  }

  function estimate(p, others = {}, now = Date.now()) {
    if (!p || !p.open || !p.open.length) return null;
    const own = {};
    for (const d of p.done || []) (own[d.t] ||= []).push(d.ms);
    // 每类事典型用多久：先看自己项目；没有就看所有项目的同类；都没有就不估
    const typical = t => median(own[t] || []) ?? median(others[t] || []);
    const basisOf = t => (own[t] || []).length || (others[t] || []).length;
    const levels = new Map();
    let basis = 0;
    for (const r of p.open) {
      const usual = typical(r.t);
      const elapsed = r.startedAt ? Math.max(0, now - r.startedAt) : 0;
      let left;
      // 已经做了几成（开发层的模块数、研究层约定的轮数）：照它自己的速度算剩下的，比别的事的平均用时准
      if (r.startedAt && r.progress && r.progress >= 0.1 && elapsed >= 5 * MIN) left = elapsed / r.progress - elapsed;
      else if (usual) left = usual - elapsed;
      else return null;
      basis = Math.max(basis, usual ? basisOf(r.t) : 1);
      // 比平常慢了：不说「马上」，至少再留一成或 10 分钟
      left = Math.max(left, (usual || elapsed) * 0.1, 10 * MIN);
      const lv = levels.get(r.level) || { running: 0, queued: 0 };
      if (r.running || r.startedAt) lv.running = Math.max(lv.running, left); else lv.queued += left;
      levels.set(r.level, lv);
    }
    let total = 0;
    for (const lv of levels.values()) total += lv.running + lv.queued;
    return { at: Math.round(now + total), basis, paused: p.open.some(r => r.need) };
  }

  // 在项目栏上怎么说：「40 分钟后」「今天 18:00」「明天下午」「周三」「12月20日」（都是本地时间）
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function when(at, now = Date.now()) {
    const left = at - now;
    if (left < 55 * MIN) return Math.max(10, Math.round(left / MIN / 10) * 10) + ' 分钟后';
    const a = new Date(at), n = new Date(now);
    const day = d => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((day(a) - day(n)) / (24 * HOUR));
    const h = a.getHours();
    const part = h < 6 ? '凌晨' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
    if (days === 0) return left < 6 * HOUR ? '今天 ' + String(h).padStart(2, '0') + ':' + String(a.getMinutes() < 30 ? 0 : 30).padStart(2, '0') : '今天' + part;
    if (days === 1) return '明天' + part;
    if (days === 2) return '后天' + part;
    if (days < 7) return WEEK[a.getDay()];
    return (a.getMonth() + 1) + '月' + a.getDate() + '日';
  }
  // 还要多久：「约 40 分钟」「约 3 小时」「约 2 天」
  function span(ms) {
    if (ms < 55 * MIN) return '约 ' + Math.max(10, Math.round(ms / MIN / 10) * 10) + ' 分钟';
    if (ms < 36 * HOUR) return '约 ' + Math.max(1, Math.round(ms / HOUR)) + ' 小时';
    return '约 ' + Math.round(ms / 24 / HOUR) + ' 天';
  }
  // 项目栏右下角那格：平时是「预计 周三」；有事在等你时，时刻说不准，改说「你回复后约 3 小时」。title 是悬停时那句怎么估的。
  function label(eta, now = Date.now()) {
    if (!eta || !num(eta.at)) return null;
    const left = Math.max(0, eta.at - now);
    const at = when(eta.at, now), lead = /^\d/.test(at) ? '预计 ' : '预计';
    const text = eta.paused ? '回复后' + span(left) : lead + at;
    const title = (eta.paused ? '你回复后，大约还要' + span(left).slice(1) : lead + at + '做完') + '。按已经做完的 ' + (eta.basis || 1)
      + ' 件同类的事的用时估算' + (eta.paused ? '，等你的时间没算进去' : '') + '。';
    return { text, title };
  }

  const api = { pace, history, estimate, when, span, label, median };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DeliveryEta = api;
})(globalThis);
