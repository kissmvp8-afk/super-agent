'use strict';
// 出错先自己修，修不好才出图（2026-12-23 用户在卡片上选的）。
// 一步卡住时（研究层的一轮、调研或写作的一篇、开发的一个模块、一份大纲）各处都报到这里（seen），这里认原因（renderer/friendly.js diagnose）：
//   - 断网、服务太忙、训练机连不上、AI 想太久、后台程序停了：过 1、5、15 分钟各再试一次，三次都不成才出图；
//   - 额度用完：能换一家的，各层自己已经换过了（provider-relay.js、work ledger 的接手），走到这里说明没人能接，等额度恢复那一刻再试；
//   - AI 能修的（回答格式不对、代码跑崩、缺包、显存、几轮没过、一家要登录而别家能接）：让 AI 诊断后带着修法再做，最多三次、每次换办法
//     （mender.js，2026-12-23 用户选的），都不成才出图，写明试过什么；
//   - 别的（硬盘、GitHub、花费上限、付费训练、没人能接的登录）：不自己动，直接出图，等一个按钮。
// 自己在修的（quiet）不进「待你处理」、不发通知；要等很久的（超过两小时）照样出图，写明几点自动接着做。
// 约好的时间存在文件里，软件重开也记得。人点了重试、停下或做完，这条就撤掉（clear）；软件重试前会再看一眼是不是还卡着（deps.retry 回 false）。
//
// deps: { diagnose(message, {provider, machine}) -> friendly 的结果, retry(rec, {note?, plan?}) -> false = 已经不卡了, say(rec, 话), changed(rec),
//         mends(rec) -> 还能让 AI 修几次（0 = 不归它修）, plan(rec) -> mender.js 的修法 }
// seen 的 place：断在哪一轮；同一处再断，修的次数接着算（训练可能一跑几小时，不看隔了多久），换了地方重新算。
// seen 的 may：能不能不问人就再试（没有开工授权的模块、要花钱的训练不行）；other：能接手的另一家 { id, name, model? }。
const fs = require('node:fs');
const { writeStateJson } = require('./state-json');

const WAITS = [60e3, 5 * 60e3, 15 * 60e3];
const QUIET_MS = 2 * 3600e3;      // a wait longer than this is shown, with the time it goes on
const SAME_MS = 2 * 3600e3;       // stuck again within this long of our last try: the same trouble, the tries add up
const KEEP = 300;
const MEND_MS = 1500;             // the floor has put its own books away by then
const LONGEST = 2 ** 31 - 1;
// what the one button can do from anywhere (the phone too); signing in, installing and the like need the computer
const REMOTE = new Set(['retry', 'repair', 'check', 'quota', 'ask']);
const NOTES = { mem: '显存不够：请把每批的量（batch size）调小，必要时用梯度累积或混合精度，再跑一次。', deps: '运行环境里缺少依赖，请把它补进环境准备的命令里，再跑一次：' };

const keyOf = (type, request, module = null) => type + '|' + request + (Number.isInteger(module) ? '|' + module : '');

class TroubleDesk {
  constructor(file, deps, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, waits = WAITS } = {}) {
    Object.assign(this, { file, deps, now, setTimer, clearTimer, waits });
    this.timers = new Map();
    this.data = {};
    try {
      const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (kept && typeof kept === 'object' && !Array.isArray(kept)) for (const [k, r] of Object.entries(kept)) if (r && typeof r.request === 'string' && typeof r.message === 'string') this.data[k] = r;
    } catch { /* none kept yet */ }
    this.cut = new Set(Object.values(this.data).filter(r => r.running));   // the app closed in the middle of these
  }

  save() {
    const all = Object.entries(this.data);
    if (all.length > KEEP) this.data = Object.fromEntries(all.sort((a, b) => b[1].since - a[1].since).slice(0, KEEP));
    writeStateJson(this.file, this.data);
  }

  get(type, request, module = null) { return this.data[keyOf(type, request, module)] || null; }
  list(request) { return Object.values(this.data).filter(r => r.request === request); }

  // Something is stuck, as its own ledger says now. Said again and again while it stays so: only the first time counts.
  seen({ type, folder, request, module = null, message, provider = null, machine = null, checker = null, rounds = null, other = null, may = true, extra = null, place = null, spent = 0 }) {
    const key = keyOf(type, request, module), was = this.data[key], text = String(message || '这一步没做成').slice(0, 1500), now = this.now();
    if (was && (!was.running || was.diagnosing) && was.message === text) return was;
    const d = this.deps.diagnose(text, { provider, machine, alternative: other });
    const again = was && now - (was.triedAt || 0) < SAME_MS, same = was && (was.place ?? null) === place;
    const rec = { key, type, folder, request, module, message: text, provider: provider || null, machine, checker, rounds, other, may, extra, place, spent, cause: d.cause, since: now,
      tried: same ? was.tried || [] : [], avoided: same ? was.avoided || [] : [], advice: same ? was.advice || '' : '', mend: false,
      tries: again ? was.tries : 0, triedAt: again ? was.triedAt : 0, at: null, running: false };
    this.data[key] = rec;
    this.stop(key);
    if (d.heal && rec.tries < this.waits.length && may) this.wait(rec, d.cause === 'quota' && d.back > now ? d.back + 60e3 : now + (d.cause === 'quota' ? 30 * 60e3 : this.waits[rec.tries]));
    else if (may && (this.deps.mends?.(rec) || 0) > 0) { rec.mend = true; this.wait(rec, now + Math.min(MEND_MS, this.waits[0])); }
    this.save();
    if (rec.mend ? !rec.tried.length : rec.at && !rec.tries && this.quiet(rec)) this.deps.say?.(rec, d.head + (rec.mend ? '，我让 AI 看看怎么修' : '，我先自己再试'));
    this.deps.changed?.(rec);
    return rec;
  }

  wait(rec, at) { rec.at = at; this.arm(rec); }
  arm(rec, atLeast = 0) {
    this.stop(rec.key);
    const t = this.setTimer(() => { this.timers.delete(rec.key); if (rec.at > this.now() + 1000) this.arm(rec); else this.go(rec).catch(() => {}); },
      Math.min(Math.max(rec.at - this.now(), atLeast), LONGEST));
    t?.unref?.();
    this.timers.set(rec.key, t);
  }
  stop(key) { const t = this.timers.get(key); if (t !== undefined) this.clearTimer(t); this.timers.delete(key); }

  // the app has started again: what was arranged goes on (what is overdue shortly after, one by one, not all at once). Called a while
  // after the start: what got stuck since then has its own timer or is being tried, and is left alone.
  resume() {
    let i = 0;
    for (const rec of Object.values(this.data)) {
      if (this.cut.has(rec)) { delete this.data[rec.key]; continue; }   // it says so again if it is stuck
      if (rec.at && !this.timers.has(rec.key)) this.arm(rec, 15e3 + 5e3 * i++);
    }
  }

  async go(rec, note = null, kind = null) {
    if (this.data[rec.key] !== rec || rec.running) return false;
    this.stop(rec.key);
    const mend = rec.mend && !kind;   // the person pressing the button goes the usual way
    Object.assign(rec, { at: null, running: true, mend, triedAt: this.now(), ...(mend ? {} : { tries: rec.tries + 1 }) });
    this.save();
    this.deps.changed?.(rec);
    try {
      let plan = null;
      if (mend) {
        rec.diagnosing = true;
        try { plan = await this.deps.plan(rec); } finally { delete rec.diagnosing; }
        if (this.data[rec.key] !== rec) return false;   // it went on, or stuck on something else, meanwhile
        if (plan.why) rec.advice = plan.why;
        if (plan.person) { this.leave(rec); return false; }
        rec.tried = [...(rec.tried || []), plan.how];
        rec.avoided = plan.avoid || [];
        note = plan.note || null;
        this.save();
      }
      const went = await this.deps.retry(rec, { note, kind, plan });
      if (went === false) this.drop(rec);
      return went !== false;
    } catch (error) {
      rec.running = rec.mend = false;   // it could not even begin: say so, and leave it to the person
      if (this.data[rec.key] === rec) { this.save(); this.deps.changed?.(rec); }
      throw error;
    }
  }

  // nothing more the app can do by itself: the picture, with what was tried and what it needs
  leave(rec) {
    Object.assign(rec, { at: null, running: false, mend: false, needs: true });
    this.stop(rec.key); this.save(); this.deps.changed?.(rec);
  }

  // The one button, pressed anywhere. kind is what friendly.diagnose says the button does.
  async fix(rec, { here = false } = {}) {
    const d = this.view(rec);
    if (!d.remote && !here) throw Object.assign(new Error('这一步要在电脑上做：' + d.go), { status: 409 });
    if (rec.cause === 'quota' && !rec.other && !rec.at) {   // nobody else can take it: arranged for the moment it comes back
      const back = this.deps.diagnose(rec.message, { provider: rec.provider }).back;
      rec.tries = 0; rec.may = true;
      this.wait(rec, back > this.now() ? back + 60e3 : this.now() + 30 * 60e3);
      this.save(); this.deps.changed?.(rec);
      return 'later';
    }
    Object.assign(rec, { tries: 0, tried: [], avoided: [], advice: '', needs: false });   // the person asked: the app's own tries start over
    const note = NOTES[rec.cause] ? NOTES[rec.cause] + (rec.cause === 'deps' ? rec.message.slice(0, 200) : '') : null;
    return this.go(rec, note, d.kind);
  }

  // Signed in, installed: everything that waited for that same thing goes on by itself.
  solved(cause, provider = null) {
    const all = Object.values(this.data).filter(r => r.may && !r.running && r.cause === cause && (!provider || r.provider === provider));
    for (const rec of all) { Object.assign(rec, { tries: 0, tried: [], avoided: [], advice: '', mend: false }); this.go(rec).catch(() => {}); }
    return all.length;
  }

  // 「不等了」: the time arranged is dropped, the picture stays with its button
  cancel(rec) {
    if (!rec?.at) return;
    rec.at = null; rec.tries = this.waits.length; rec.mend = false;
    this.stop(rec.key); this.save(); this.deps.changed?.(rec);
  }

  // It is no longer stuck. What our own try set going is remembered while it runs, so that the same trouble again adds up;
  // `done` when it got through.
  clear(type, request, module = null, done = false) {
    const rec = this.get(type, request, module);
    if (rec && (done || !rec.running)) this.drop(rec);
  }
  drop(rec) {
    if (this.data[rec.key] !== rec) return;
    this.stop(rec.key);
    delete this.data[rec.key];
    this.save();
    this.deps.changed?.(rec);
  }

  // being mended without the person: nothing to show or to tell them yet
  quiet(rec) { return Boolean(rec && (rec.running || (rec.at && rec.at - this.now() < QUIET_MS))); }

  // what a page needs to draw it: never a path or an address
  view(rec) {
    const d = this.deps.diagnose(rec.message, { provider: rec.provider, machine: rec.machine, alternative: rec.other });
    return { type: rec.type, request: rec.request, module: rec.module, cause: d.cause, kind: d.kind, head: d.head, go: d.go, note: d.note, who: d.provider, whoName: d.name,
      other: rec.checker, machine: rec.machine, rounds: rec.rounds, at: rec.at, tries: rec.tries, running: rec.running, mending: Boolean(rec.mend && (rec.at || rec.running)),
      advice: rec.mend || rec.running ? '' : [rec.tried?.length ? '自己修了 ' + rec.tried.length + ' 次（' + rec.tried.join('、') + '）' + (rec.needs ? '。' : '，还是没成。') : '', rec.advice || ''].join(''), quiet: this.quiet(rec), remote: REMOTE.has(d.kind) };
  }
  views() { return Object.values(this.data).map(r => this.view(r)); }
}

module.exports = { TroubleDesk, WAITS, QUIET_MS, keyOf };
