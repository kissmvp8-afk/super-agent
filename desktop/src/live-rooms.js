'use strict';
// 手机灵动岛共用的一份「这件活此刻在灵动岛上什么样」（2026-12-23 用户选「改现有安卓 App」）：
// iPhone 走 PushWard（pushward.js，电脑去推），安卓走 Super Agent 自己的安卓 App（phone.js 的 `live` 动作，App 来取，
// android/ 的 LiveUpdates.java 发成安卓 16 的实时通知）。哪一段、等不等你、做没做完、图上画什么数，两边都从这里算，
// 所以两部手机上看到的是同一个样子。
//   liveOf(room) -> { tone, step, total, labels, state, done, stopped, figure, advice? } 或 null（不发网络）
//   roomsOf(projects) -> { rooms: [{ slug, folder, project, room, live }], skipped }   每个项目简报里的每一件活
//   phoneLive(projects) -> { items, ended }   给安卓 App 的：在做和等你的每一件，以及做完、停下的（只给 id 和一句话）
// 出去的只有：项目名、任务的头 40 个字、这一段的名字和一句话（等你时是简报里那句「等你…」和推荐的那条的标题）、
// 小图上的数（研究的指标名和数值、模块数、写作百分比）。没有命令、文件、路径、地址。
const crypto = require('node:crypto');

const cut = (t, n) => Array.from(String(t ?? '').replace(/\s+/g, ' ').trim()).slice(0, n).join('');
const slugOf = (folder, request) => 'sa-' + crypto.createHash('sha256').update(String(folder) + '\n' + String(request)).digest('hex').slice(0, 20);
const projectKey = folder => crypto.createHash('sha256').update('project\u0000' + String(folder)).digest('hex').slice(0, 16);   // 同 attention.js 的 projectId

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

// 一个任务此刻在灵动岛上的样子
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

// 每个项目简报里的每一件活（main.js 的 listProjects({ allRooms: true })）；这一轮读不到的项目记在 skipped，别当成活没了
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

// ---- 安卓 App 的实时通知 -------------------------------------------------------------------------------------------------
// 状态栏那颗胶囊（小米超级岛、OPPO 流体云、vivo 原子岛、荣耀胶囊、三星 Now Bar）放得下的只有几个字（安卓的 shortCriticalText，
// 最宽 96dp）：等你时说「等你」，有图时是图上的数，没图时是这一段的名字。小米、OPPO、vivo 的岛只读这几个字，不读计时器。
const COLOR = { run: '#5856D6', wait: '#FF9500', done: '#34C759', stop: '#8E8E93' };
const MAX_ITEMS = 8;      // 一次最多亮几条（锁屏一条一条排着，再多就看不过来了）
const MAX_ENDED = 100;

function shortNumber(v) {
  if (!num(v)) return '';
  const a = Math.abs(v);
  if (a >= 100000) return (v / 1000).toFixed(0) + 'k';
  if (a >= 1000) return String(Math.round(v));
  if (a >= 100) return v.toFixed(1).replace(/\.0$/, '');
  return String(Math.round(v * 1000) / 1000).slice(0, 6);
}

function chipOf(live) {
  if (live.done) return '完成';
  if (live.stopped) return '暂停';
  if (live.tone === 'wait') return '等你';
  const f = live.figure;
  if (f?.kind === 'curve') return cut(shortNumber(f.value) + (f.unit && Array.from(f.unit).length <= 2 ? f.unit : ''), 7);
  if (f?.kind === 'cells') return f.value + '/' + f.max;
  if (f?.kind === 'bars') return f.value + '%';
  return cut(live.labels[live.step - 1] || '', 4) || live.step + '/' + live.total;
}

// 进度条：有格子、章条就按它，没有就按第几段（这一段算走了一半）；曲线没有满格，不画条
function barOf(live) {
  if (live.done) return { max: 100, value: 100 };
  const f = live.figure;
  if (f?.kind === 'curve') return null;
  if (f) return { max: f.max, value: f.value };
  return { max: 100, value: Math.round((live.step - 0.5) / live.total * 100) };
}

function phoneItem(r) {
  const { live, room } = r;
  const pid = projectKey(r.folder);
  const id = String(room.id ?? '');
  const f = live.figure;
  const detail = f?.kind === 'curve' ? cut(f.label + ' ' + shortNumber(f.value) + (f.unit ? ' ' + f.unit : ''), 30) : '';
  return {
    id: r.slug, tone: live.tone, color: COLOR[live.tone], state: live.state,
    project: cut(r.project, 16), task: cut(room.text, 40) || cut(r.project, 40) || 'Super Agent',
    step: live.step, total: live.total, stage: live.labels[live.step - 1] || '', labels: live.labels,
    chip: chipOf(live), bar: barOf(live), ...(detail ? { detail } : {}), ...(live.advice ? { advice: live.advice } : {}),
    // 点一下：等你的打开那张卡片（手机页的 #open=），其余打开手机页
    url: live.tone === 'wait' && /^[A-Za-z0-9_.:-]{1,200}$/.test(id) ? '/#open=' + pid + ':' + id : '/',
  };
}

// 只为正在干活或在等你的活亮一条；停在那里不动的（不干活也不等人）不亮，App 会把它收掉。做完、停下的只给 id 和一句话，
// App 只收自己亮着的那几条（亮过的显示「已交付」半小时后自己消失），没亮过的不理。
function phoneLive(projects) {
  const { rooms } = roomsOf(projects);
  const active = rooms.filter(r => !r.live.done && !r.live.stopped && (r.room.running || r.room.need));
  active.sort((a, b) => (a.live.tone === 'wait' ? 0 : 1) - (b.live.tone === 'wait' ? 0 : 1));
  const ended = rooms.filter(r => r.live.done || r.live.stopped).slice(-MAX_ENDED)
    .map(r => ({ id: r.slug, tone: r.live.tone, color: COLOR[r.live.tone], state: r.live.state, task: cut(r.room.text, 40) || cut(r.project, 40) || 'Super Agent' }));
  // 有项目这一轮读不到简报（不是移走了，是暂时读不到）：App 先别把不见了的当成没了，下一轮再看
  const partial = (Array.isArray(projects) ? projects : []).some(p => p && !p.archived && (!p.brief || p.brief.unavailable));
  return { items: active.slice(0, MAX_ITEMS).map(phoneItem), ended, partial };
}

module.exports = { liveOf, figureOf, roomsOf, slugOf, phoneLive, chipOf, barOf, cut, COLOR, MAX_ITEMS };
