'use strict';
const { writeStateJson } = require('./state-json');
// 手机灵动岛（2026-12-22 用户：「iOS 的网页也能联动灵动岛？」「尽量不要付费的」）：用免费的 PushWard App（App Store）把一件活走到哪一段
// 放到 iPhone 的灵动岛和锁屏上，不用苹果开发者账号。电脑只调 PushWard 的接口（API，写死），两个请求：
//   POST  /activities          {slug, name, ...}            开一条（新开的是 ended 状态）
//   PATCH /activities/{slug}   {state: ongoing|ended, content} 开始、换段、结束（content 用 steps 模板）
// 2026-12-22 用户「电脑上灵动岛有的，手机上也要有」：电脑灵动岛平时画的那张小图手机上也画——研究的实时曲线用 timeline 模板
// （每推一次添一个点，连成曲线），开发的模块格子用 gauge（做了几个 / 共几个），写作的章条用 gauge（百分比）；没在画图的时候
// （规划、做完）用 steps 模板画几段。等你时变橙色，说的是简报里那句「等你…」，研究等你选下一轮时再说推荐哪条。
// 免费档每月 250 次实时活动更新、同时最多 5 条，所以分两种推：大变化（换段、等你 / 不等你、做完、停下、换了图）稳住 SETTLE_MS
// 就推；图上的数变了（曲线添点、多做完一个模块）每条至少隔 REFRESH_MS，而且按这个月过了多少天匀着用，用超了就只推大变化。
// 这个月快用完就先停，下个月自动恢复。
// 默认关；用户在设置里贴 PushWard 的 Key（存系统钥匙串，secrets.js）再打开。推不出去只记一句错，绝不影响干活。
// 发出去的只有：项目名、任务的头 40 个字、这一段的名字和一句话（等你时是简报里那句「等你…」和推荐的那条的标题）、
// 小图上的数（研究的指标名和数值、模块数、写作百分比）。没有命令、文件、地址。
//   register({ handle, settings, secrets, file, projects, fetch, now, setTimer }) -> { soon(), check(), status() }
const crypto = require('node:crypto');
const fs = require('node:fs');

const API = 'https://api.pushward.app';
const SECRET_ID = 'pushward';
const MAX_LIVE = 5;               // PushWard 免费档同时最多 5 条
const DEFAULT_LIMIT = 250;        // 免费档每月实时活动更新次数（/auth/me 报了就用它报的）
const RESERVE = 6;                // 留几次给收尾（ended），新的开始和换段先停
const SOON_MS = 8000;             // 一阵变化只看一次
const SETTLE_MS = 15000;          // 新样子要稳住这么久才推
const RETRY_MS = 5 * 60 * 1000;   // 网络不通时隔多久再试
const REFRESH_MS = 30 * 60 * 1000; // 图上的数（曲线的点、模块数）每条至多半小时推一次
const TIMEOUT_MS = 15000;
const IDLE_MS = 10 * 60 * 1000;   // 不在干活也不等人这么久，就收掉，把名额让给别的活
const HOLD_MS = 60 * 60 * 1000;   // PushWard 不收某一条时，那一条隔多久再试（别的照推）
const TTL = { ended_ttl: 3600, stale_ttl: 8 * 3600, dismissal_ttl: 1800 };   // 秒：结束后 1 小时删、8 小时没动静自动结束、结束后锁屏留 30 分钟
const COLOR = { run: 'indigo', wait: 'orange', done: 'green', stop: '#8E8E93' };   // PushWard 的颜色名里没有灰，写色值
const ICON = { run: 'sparkles', wait: 'hand.raised.fill', done: 'checkmark.circle.fill', stop: 'pause.circle.fill' };

const cut = (t, n) => Array.from(String(t ?? '').replace(/\s+/g, ' ').trim()).slice(0, n).join('');
const slugOf = (folder, request) => 'sa-' + crypto.createHash('sha256').update(String(folder) + '\n' + String(request)).digest('hex').slice(0, 20);
const monthOf = ms => { const d = new Date(ms); return d.getFullYear() * 100 + d.getMonth() + 1; };

// 电脑灵动岛那张小图（isle-live.js 的 room.live）在手机上要的几个数
const num = v => typeof v === 'number' && Number.isFinite(v);
const round3 = v => Math.round(v * 1000) / 1000;
function figureOf(live) {
  if (!live || typeof live !== 'object') return null;
  if (live.kind === 'curve' && Array.isArray(live.points) && num(live.points.at(-1)))
    return { kind: 'curve', value: round3(live.points.at(-1)), label: cut(live.label || '主指标', 16) || '主指标', unit: cut(live.unit || '', 8) };
  if (live.kind === 'cells' && Number.isInteger(live.total) && live.total > 0)
    return { kind: 'cells', value: Math.min(live.done || 0, live.total), max: live.total };
  if (live.kind === 'bars' && Array.isArray(live.parts) && live.parts.length)
    return { kind: 'bars', value: Math.round(live.parts.reduce((a, b) => a + (num(b) ? b : 0), 0) / live.parts.length * 100), max: 100 };
  return null;
}

// 一个任务此刻在灵动岛上的样子（不发网络；测试和设置页预览都用它）
function liveOf(room) {
  const phase = room?.phase;
  if (!phase || !Number.isInteger(phase.step) || !Number.isInteger(phase.total) || phase.total < 1) return null;
  const done = phase.step >= phase.total;
  const stopped = !done && phase.stopped === true;
  const tone = done ? 'done' : stopped ? 'stop' : room.need ? 'wait' : 'run';
  const words = tone === 'wait' ? (room.need.words || '等你拿主意') : phase.label;
  const fork = tone === 'wait' && room.need.fork;   // 研究等你选下一轮：电脑上就地选的那几条，推荐的那条说出来
  const pick = fork && Number.isInteger(fork.recommended) ? fork.options?.[fork.recommended] : null;
  return { tone, step: Math.min(phase.step, phase.total), total: phase.total, labels: (phase.labels || []).map(l => cut(l, 8)), state: cut(words, 60), done, stopped,
    figure: done || stopped ? null : figureOf(room.live), ...(pick?.title ? { advice: cut('推荐：' + pick.title, 40) } : {}) };
}

// 各模板用到的字段（换模板时把上一个模板的字段清掉：merge-patch 里 null 就是删）
const FIELDS = ['progress', 'subtitle', 'current_step', 'total_steps', 'step_labels', 'value', 'min_value', 'max_value', 'unit', 'smoothing', 'primary_series'];
function contentOf(projectName, room, live) {
  const subtitle = live.advice || cut([cut(projectName, 16), cut(room.text, 24)].filter(Boolean).join(' · '), 44);
  const base = { state: live.state, icon: ICON[live.tone], accent_color: COLOR[live.tone] };
  const f = live.figure;
  let own;
  if (f?.kind === 'curve') own = { template: 'timeline', value: { [f.label]: f.value }, unit: f.unit, smoothing: true, primary_series: f.label, subtitle };
  else if (f) own = { template: 'gauge', value: f.value, min_value: 0, max_value: f.max, unit: f.kind === 'cells' ? '个模块' : '%', subtitle };
  else own = { template: 'steps', progress: live.done ? 1 : round3((live.step - 0.5) / live.total), subtitle, current_step: live.step, total_steps: live.total, step_labels: live.labels };
  const out = { ...base, ...own };
  for (const k of FIELDS) if (!(k in out)) out[k] = null;
  return out;
}

// 曲线换了指标：merge-patch 会把上一个指标的数留在 value 里，写成 null 才删掉
function replacing(content, before) {
  const old = before?.value, value = content.value;
  if (!old || typeof old !== 'object' || !value || typeof value !== 'object') return content;
  const gone = Object.keys(old).filter(k => !(k in value));
  return gone.length ? { ...content, value: { ...Object.fromEntries(gone.map(k => [k, null])), ...value } } : content;
}

const nameOf = (projectName, room) => cut(room.text, 40) || cut(projectName, 40) || 'Super Agent';
// 大变化（要推）和图上的数（隔一阵才推）分开记
const fingerprint = live => JSON.stringify([live.step, live.tone, live.state, live.figure?.kind || 'steps', live.advice || '']);
const figureMark = live => JSON.stringify(live.figure ? [live.figure.value, live.figure.max ?? null, live.figure.label ?? null] : null);

// 每个项目简报里的每一件活（main.js 的 listProjects({ allRooms: true })）
function roomsOf(projects) {
  const out = [], skipped = new Set();
  for (const p of Array.isArray(projects) ? projects : []) {
    if (!p || typeof p.folder !== 'string') continue;
    if (p.archived || !p.brief || p.brief.unavailable) { skipped.add(p.folder); continue; }
    for (const f of p.brief.floors || []) for (const r of f.rooms || []) {
      const live = liveOf(r);
      if (live) out.push({ slug: slugOf(p.folder, r.id), folder: p.folder, project: p.name || '', room: r, live });
    }
  }
  return { rooms: out, skipped };
}

class PushWardError extends Error {
  constructor(message, { status = 0, retryAt = 0 } = {}) { super(message); this.status = status; this.retryAt = retryAt; }
}

function create({ settings, secrets, file, projects, fetch, now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms) }) {
  let data = load();
  let timer = null, running = false, again = false;

  function load() {
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (v && typeof v === 'object') return { tracked: v.tracked && typeof v.tracked === 'object' ? v.tracked : {}, month: v.month || 0, used: Number(v.used) || 0,
        limit: Number(v.limit) || DEFAULT_LIMIT, pausedUntil: Number(v.pausedUntil) || 0, badKey: v.badKey === true, lastError: v.lastError || null, lastSentAt: Number(v.lastSentAt) || 0 };
    } catch { /* no file yet */ }
    return { tracked: {}, month: 0, used: 0, limit: DEFAULT_LIMIT, pausedUntil: 0, badKey: false, lastError: null, lastSentAt: 0 };
  }
  function save() { try { writeStateJson(file, data); } catch { /* the next change writes it again */ } }
  const pending = new Map();   // slug -> { fp, since }
  const held = new Map();      // slug -> 到什么时候再试：PushWard 不收这一条
  // 手机上真还亮着的：8 小时没推过的，PushWard 自己已经收掉了，不占名额
  const lit = t => Boolean(t) && now() - (t.at || 0) < TTL.stale_ttl * 1000;
  const litCount = () => Object.values(data.tracked).filter(lit).length;

  const keyOf = () => { try { return secrets.has(SECRET_ID) ? secrets.get(SECRET_ID) : null; } catch { return null; } };
  const enabled = () => settings.pushward === true && secrets.has(SECRET_ID) && !data.badKey;
  function rollMonth() {
    const m = monthOf(now());
    if (data.month !== m) { data.month = m; data.used = 0; if (data.pausedUntil && data.pausedUntil < now()) data.pausedUntil = 0; }
  }
  const left = () => { rollMonth(); return data.limit - data.used; };
  // 图上的数推不推：这个月按天匀着用（过了几成的日子，最多用几成的次数，再多给 10 次），留出 RESERVE 的三倍给大变化和收尾
  function paced() {
    const d = new Date(now()), days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const part = (d.getDate() - 1 + (d.getHours() * 60 + d.getMinutes()) / 1440) / days;
    return left() > RESERVE * 3 && data.used < data.limit * part + 10;
  }

  async function call(method, path, body, key = keyOf()) {
    if (!key) throw new PushWardError('还没填 PushWard 的 Key');
    let res;
    try {
      res = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + key, Accept: 'application/json',
        ...(body ? { 'Content-Type': method === 'PATCH' ? 'application/merge-patch+json' : 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new PushWardError('连不上 PushWard，等网络好了会再试', { retryAt: now() + RETRY_MS });
    }
    let json = null;
    try { json = await res.json(); } catch { /* an empty answer */ }
    if (res.ok) return json || {};
    if (res.status === 401 || res.status === 403) throw new PushWardError('PushWard 不认这个 Key，请在 PushWard App 里重新复制一个', { status: res.status });
    if (res.status === 429) {
      const reset = Date.parse(json?.reset_at || json?.quota_resets_at || '') || 0;
      const after = Number(res.headers?.get?.('retry-after')) || 0;
      const retryAt = reset || (after ? now() + after * 1000 : now() + 3600 * 1000);
      throw new PushWardError(json?.code === 'quota.exceeded' || reset ? '这个月 PushWard 的免费次数用完了，下个月自动恢复' : 'PushWard 说请求太快了，过一会儿再推', { status: 429, retryAt });
    }
    throw new PushWardError('PushWard 回了错误（' + res.status + '）', { status: res.status, retryAt: now() + RETRY_MS });
  }

  function failed(error) {
    data.lastError = { text: cut(error.message, 120), at: now() };
    if (error.status === 401 || error.status === 403) data.badKey = true;
    if (error.status === 429) { data.pausedUntil = error.retryAt; if (/免费次数/.test(error.message)) data.used = Math.max(data.used, data.limit); }
    else if (error.retryAt) data.pausedUntil = error.retryAt;
  }

  // 推一次：没开过的先开（POST 不算次数），再 PATCH（算一次）
  async function push(slug, name, live, content, ended) {
    const t = data.tracked[slug];
    const open = () => call('POST', '/activities', { slug, name, priority: live.tone === 'wait' ? 8 : 5, ...TTL });
    const send = body => call('PATCH', '/activities/' + slug, { state: ended ? 'ended' : 'ongoing', content: body });
    if (!t) await open();
    try { await send(replacing(content, t?.content)); } catch (error) {
      if (error.status !== 404 || !t) throw error;
      if (ended) return;   // 那边早就删了，没什么可收的
      await open();        // 那边删了（太久没动静，或在手机上删的），活还在：重新开一条
      await send(content);
    }
    rollMonth();
    data.used += 1;
    data.lastSentAt = now();
    data.lastError = null;
  }

  async function check() {
    if (!enabled()) return;
    if (data.pausedUntil > now()) return;
    data.pausedUntil = 0;
    let list;
    try { list = await projects(); } catch { return; }   // could not read the projects now: the next change looks again
    const { rooms, skipped } = roomsOf(list);
    const seen = new Set(rooms.map(r => r.slug));
    let settling = false;
    try {
      // 1) 不见了的（任务删了、项目移走了）收掉；这一轮读不到的项目不动
      for (const [slug, t] of Object.entries(data.tracked)) {
        if (seen.has(slug) || skipped.has(t.folder)) continue;
        if (left() > 0) await call('PATCH', '/activities/' + slug, { state: 'ended', content: { ...t.content, state: '已不在 Super Agent 里', accent_color: COLOR.stop, icon: ICON.stop } })
          .then(() => { data.used += 1; data.lastSentAt = now(); }).catch(() => {});
        delete data.tracked[slug];
      }
      // 停在那里、不干活也不等人的：过一阵收掉，把名额让出来；再动起来会重新开
      for (const r of rooms) {
        const t = data.tracked[r.slug];
        if (!t || r.live.done || r.live.stopped) continue;
        if (r.room.running || r.room.need) { delete t.idleAt; continue; }
        t.idleAt ||= now();
        if (now() - t.idleAt < IDLE_MS) continue;
        if (lit(t) && left() > 0) await call('PATCH', '/activities/' + r.slug, { state: 'ended', content: { ...t.content, state: '先停在这里', accent_color: COLOR.stop, icon: ICON.stop } })
          .then(() => { data.used += 1; data.lastSentAt = now(); }).catch(() => {});
        delete data.tracked[r.slug];
        pending.delete(r.slug);
      }
      // 2) 换了样子的推一次
      for (const r of rooms) {
        const t = data.tracked[r.slug];
        const ending = r.live.done || r.live.stopped;
        if (!t) {
          if (ending || !(r.room.running || r.room.need)) continue;   // 没开过的只为在干活或在等你的开
        } else if (ending && !lit(t)) { delete data.tracked[r.slug]; pending.delete(r.slug); continue; }   // 手机上早没有了，不用花一次去收
        if (!lit(t) && litCount() >= MAX_LIVE) continue;
        if (held.get(r.slug) > now()) continue;
        const fp = fingerprint(r.live), mark = figureMark(r.live);
        if (t && t.fp === fp) {   // 没有大变化：图上的数变了，隔够了、这个月匀得过来才推
          pending.delete(r.slug);
          if (t.mark === mark || now() - (t.markAt || 0) < REFRESH_MS || !paced()) continue;
        } else {
          const p = pending.get(r.slug);
          if (!p || p.fp !== fp) { pending.set(r.slug, { fp, since: now() }); settling = true; continue; }
          if (now() - p.since < SETTLE_MS) { settling = true; continue; }
          if (left() <= (ending ? 0 : RESERVE)) { data.lastError = { text: '这个月的免费次数快用完了，先停推送，下个月自动恢复', at: now() }; continue; }
        }
        const content = contentOf(r.project, r.room, r.live);
        try { await push(r.slug, nameOf(r.project, r.room), r.live, content, ending); } catch (error) {
          // 只是这一条不行（格式不收、找不到、冲突）：记一句，隔一阵再试它，别的照推；Key、次数、网络和对方服务器的错才整个停
          if (!(error instanceof PushWardError) || ![400, 404, 409, 422].includes(error.status)) throw error;
          data.lastError = { text: cut(error.message, 120), at: now() };
          held.set(r.slug, now() + HOLD_MS);
          continue;
        }
        pending.delete(r.slug); held.delete(r.slug);
        if (ending) delete data.tracked[r.slug];
        else { data.tracked[r.slug] = { fp, mark, markAt: now(), folder: r.folder, content, at: now() }; }
      }
    } catch (error) {
      if (error instanceof PushWardError) failed(error); else data.lastError = { text: '推送出错了', at: now() };
    } finally {
      save();
    }
    if (settling) soon(SETTLE_MS + 1000);
  }

  function soon(ms = SOON_MS) {
    if (timer || !enabled()) return;
    timer = setTimer(async () => {
      timer = null;
      if (running) { again = true; return; }
      running = true;
      try { await check(); } catch { /* never breaks the work */ } finally {
        running = false;
        if (again) { again = false; soon(); }
      }
    }, ms);
    timer?.unref?.();
  }

  // 关掉或换 Key 前，把还亮着的收掉（不然要等 PushWard 自己 8 小时后收）
  async function endAll(words) {
    const key = keyOf();
    for (const [slug, t] of Object.entries(data.tracked)) {
      if (key && !data.badKey) await call('PATCH', '/activities/' + slug, { state: 'ended', content: { ...t.content, state: words, accent_color: COLOR.stop, icon: ICON.stop } }, key)
        .then(() => { rollMonth(); data.used += 1; }).catch(() => {});
      delete data.tracked[slug];
    }
    pending.clear(); held.clear();
    save();
  }

  function status() {
    rollMonth();
    let keychain = true;
    try { keychain = secrets.available(); } catch { keychain = false; }
    return { on: settings.pushward === true, hasKey: secrets.has(SECRET_ID), keychain, badKey: data.badKey, used: data.used, limit: data.limit,
      live: litCount(), maxLive: MAX_LIVE, lastSentAt: data.lastSentAt || null,
      pausedUntil: data.pausedUntil > now() ? data.pausedUntil : null, lastError: data.lastError };
  }

  return {
    soon, check, status, endAll,
    async setOn(on) {
      if (on === true && !secrets.has(SECRET_ID)) throw new Error('先贴上 PushWard 的 Key 再打开');
      if (on !== true && settings.pushward === true) await endAll('Super Agent 已关掉灵动岛推送');
      settings.setPushward(on === true);
      if (on === true) soon(1000);
      return status();
    },
    async setKey(key) {
      if (typeof key !== 'string' || !key.trim()) throw new Error('请粘贴 PushWard 的 Key');
      await endAll('Super Agent 换了 Key');
      secrets.set(SECRET_ID, key);   // SecretError says what is wrong with it
      data.badKey = false; data.lastError = null; data.pausedUntil = 0;
      save();
      return status();
    },
    async removeKey() {
      await endAll('Super Agent 已关掉灵动岛推送');
      secrets.remove(SECRET_ID);
      settings.setPushward(false);
      data.badKey = false; data.lastError = null;
      save();
      return status();
    },
    // 「测试连接」：只读账户和本月用量（GET /auth/me），不占实时活动次数
    async test() {
      const me = await call('GET', '/auth/me').catch(error => { failed(error); save(); throw new Error(error.message); });
      const used = Number(me.live_activity_updates_used), limit = Number(me.live_activity_updates_limit);
      rollMonth();
      if (Number.isFinite(used)) data.used = used;
      data.limit = Number.isFinite(limit) && limit > 0 ? limit : (me.live_activity_updates_limit === undefined ? 100000 : data.limit);
      data.badKey = false; data.lastError = null;
      save();
      return { ...status(), resetsAt: typeof me.quota_resets_at === 'string' ? me.quota_resets_at : null };
    },
    // 「在手机上试一下」：开一条样子和真的一样的，过 20 秒收掉（占 2 次）
    async demo() {
      if (left() <= RESERVE) throw new Error('这个月的免费次数快用完了，先不试了');
      const slug = 'sa-demo', room = { text: '试一下：灵动岛进度', phase: { step: 2, total: 4, labels: ['规划', '开发', '验收', '完成'], label: '在写代码' },
        live: { kind: 'cells', done: 3, total: 8, doing: 1 } };
      const live = liveOf(room), content = contentOf('Super Agent', room, live);
      try {
        await call('POST', '/activities', { slug, name: '试一下：灵动岛进度', priority: 5, ...TTL });
        await call('PATCH', '/activities/' + slug, { state: 'ongoing', content });
        data.used += 1; data.lastSentAt = now(); data.lastError = null;
      } catch (error) { failed(error); save(); throw new Error(error.message); }
      save();
      setTimer(() => {
        const done = liveOf({ ...room, phase: { ...room.phase, step: 4, label: '试好了，可以关掉了' } });
        call('PATCH', '/activities/' + slug, { state: 'ended', content: contentOf('Super Agent', room, done) })
          .then(() => { data.used += 1; save(); }).catch(() => {});
      }, 20000)?.unref?.();
      return status();
    },
  };
}

function register({ handle, ...options }) {
  const pw = create(options);
  handle('pushward:status', () => pw.status());
  handle('pushward:on', on => pw.setOn(on === true));
  handle('pushward:set-key', key => pw.setKey(key));
  handle('pushward:remove-key', () => pw.removeKey());
  handle('pushward:test', () => pw.test());
  handle('pushward:demo', () => pw.demo());
  return pw;
}

module.exports = { register, create, liveOf, contentOf, figureOf, roomsOf, slugOf, fingerprint, API, SECRET_ID, MAX_LIVE, SETTLE_MS, REFRESH_MS, IDLE_MS, HOLD_MS };
