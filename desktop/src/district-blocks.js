'use strict';
// 图文汇报的图块（2026-12-18 用户：「让他汇报所有项目目前的进度。注意要精确……不能只汇报文字，它应该是汇报一个图文并茂」，
// 参考 OpenUI：先定好一套组件，回答只能用这些组件拼）。小区总管回答进度时，除了那段话，再附一组图块：
//
//   { type: 'stats',   items: [{ key, label, value, of?, unit?, tone? }] }                 一排大数字（项目、需求做完几条、在做、等你、本月花费）
//   { type: 'project', id, name, goal, done, total, working, waiting, spent?, floors: [...] } 一个项目一张卡：进度环 + 每层一行步骤条
//       floors: [{ id, level, name, template, tone, steps: [state…], now, nowState, who? }]
//   { type: 'needs',   items: [{ project, name, floor, floorName, request, label }] }      等你拿主意的事，点了去那个项目的白板
//   { type: 'spend',   items: [{ project, name, value }], total }                          本月各项目花了多少（只有花了钱才出）
//   { type: 'quota',   map }                                                                额度和花费的河流图（quota-map.js build 的结果）
//
// 精确：每个数字都直接从项目简报（neighborhood.js buildingBrief：需求账本、楼层步骤 floor-steps.js）、待你处理看板
// （attention.js districtView）和花费账（budget.js）数出来，同一份数据也是那段话的来源；没有 AI 参与，AI 也改不了这些数。
// 页面（renderer/report-blocks.js，电脑首页和手机聊天共用）只按这里给的数画，不自己算。

const MAX_PROJECTS = 8, MAX_FLOORS = 8, MAX_STEPS = 24, MAX_NEEDS = 8;
const STEP_STATES = new Set(['done', 'doing', 'wait', 'stuck', 'todo']);
const TONES = new Set(['wait', 'stuck', 'doing', 'done', 'todo']);
const clip = (v, n) => { const a = Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
const count = v => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const money = v => (Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : 0);

// 一层的颜色：卡住 > 等你 > 在做 > 做完 > 还没做（和白板 board.js toneOf 同一个次序）
function floorTone(f, steps) {
  const rooms = Array.isArray(f.rooms) ? f.rooms : [];
  if (steps.includes('stuck')) return 'stuck';
  if (steps.includes('wait') || rooms.some(r => r && r.need)) return 'wait';
  if (steps.includes('doing') || rooms.some(r => r && r.running)) return 'doing';
  if (f.state === 'done' || (steps.length && steps.every(s => s === 'done'))) return 'done';
  return 'todo';
}

function floorRow(f) {
  const list = Array.isArray(f?.steps?.steps) ? f.steps.steps.filter(s => s && typeof s.name === 'string') : [];
  const states = list.slice(0, MAX_STEPS).map(s => (STEP_STATES.has(s.state) ? s.state : 'todo'));
  const live = list.find(s => s.state === 'stuck') || list.find(s => s.state === 'wait') || list.find(s => s.state === 'doing');
  const run = live?.run && typeof live.run.provider === 'string' ? live.run : null;
  return {
    id: String(f.id || ''), level: Number.isInteger(f.level) ? f.level : null, name: clip(f.name, 20), template: clip(f.template || 'build', 12),
    tone: floorTone(f, states), steps: states, ...(list.length > MAX_STEPS ? { more: list.length - MAX_STEPS } : {}),
    now: live ? clip(live.name, 40) : '', nowState: live ? live.state : '', ...(live?.state === 'doing' && live.trouble?.quiet ? { retrying: true } : {}),
    ...(run ? { who: { ai: clip(run.ai || run.provider, 20), ...(run.model ? { model: clip(run.model, 40) } : {}), ...(run.effort ? { effort: clip(run.effort, 12) } : {}) } } : {}),
  };
}

// 一个项目：p 是 listProjects 的一项（brief 带楼层和步骤）；waiting 是看板上这个项目等你的件数（和首页、那段话同一个数）
function projectBlock(p, { waiting = null, spent = null, floors = null } = {}) {
  const b = p.brief || {};
  const shown = (floors || (Array.isArray(b.floors) ? b.floors : [])).filter(f => f && !f.virtual);
  const rows = shown.slice(0, MAX_FLOORS).map(floorRow);
  // 只看一层时（「研究层怎么样了」），需求数也只数这一层
  const rooms = floors ? floors.flatMap(f => (Array.isArray(f.rooms) ? f.rooms : [])) : null;
  const total = rooms ? rooms.length : count(b.total), done = rooms ? rooms.filter(r => r.done).length : count(b.done);
  const working = rooms ? rooms.filter(r => r.running).length : count(b.working);
  const wait = rooms ? rooms.filter(r => r.need).length : waiting === null ? count(b.waiting) : count(waiting);
  return {
    type: 'project', id: String(p.id || ''), name: clip(p.name, 40), goal: clip(b.goal, 80),
    done: Math.min(done, total), total, working, waiting: wait,
    ...(spent !== null && money(spent) ? { spent: money(spent) } : {}),
    ...(b.unavailable ? { unavailable: true } : {}), ...(b.folderMissing ? { missing: true } : {}),
    floors: rows, ...(shown.length > MAX_FLOORS ? { moreFloors: shown.length - MAX_FLOORS } : {}),
  };
}

function statsBlock({ projects, total, done, working, waiting, spent = null }) {
  return { type: 'stats', items: [
    { key: 'projects', label: '项目', value: count(projects) },
    { key: 'done', label: '需求做完', value: Math.min(count(done), count(total)), of: count(total) },
    { key: 'working', label: '正在做', value: count(working), tone: working ? 'doing' : '' },
    { key: 'waiting', label: '等你', value: count(waiting), tone: waiting ? 'wait' : '' },
    ...(spent !== null ? [{ key: 'spent', label: '本月花费', value: money(spent), unit: '¥' }] : []),
  ] };
}

function needsBlock(entries, nameOf = () => '') {
  const items = (entries || []).filter(i => i && i.label).slice(0, MAX_NEEDS).map(i => ({
    project: i.project ? String(i.project) : '', name: clip(i.projectName || nameOf(i.project) || '小区', 40),
    floor: i.floor ? String(i.floor) : '', floorName: clip(i.floorName, 24), request: i.request ? String(i.request) : '', label: clip(i.label, 60),
  }));
  return items.length ? { type: 'needs', items, ...(entries.length > items.length ? { more: entries.length - items.length } : {}) } : null;
}

function spendBlock(projects, spentFor, total = null) {
  const items = projects.map(p => ({ project: String(p.id || ''), name: clip(p.name, 40), value: money(spentFor(p.id)) })).filter(x => x.value > 0)
    .sort((a, b) => b.value - a.value).slice(0, MAX_PROJECTS);
  return items.length ? { type: 'spend', items, total: money(total ?? items.reduce((n, x) => n + x.value, 0)) } : null;
}

// The whole district, or one named project. projects: listProjects({ allRooms: true }) with id; entries: districtView(...).items;
// spentFor(id): this month's spend of a project; spent: the whole month (budget). Gives a list of blocks.
function districtBlocks(projects, { entries = [], spentFor = null, spent = null, named = null } = {}) {
  const list = (projects || []).filter(p => p && p.brief);
  const chosen = named ? list.filter(p => p.id === named) : list;
  const waitOf = id => entries.filter(i => i.project === id).length;
  const blocks = [];
  // 本月花费：有分到各项目的花费就画一张条形图（带总数），一排大数字里不再重复；没有才在大数字里给总数
  const spend = spentFor && !named ? spendBlock(list, spentFor, spent) : null;
  if (!named) {
    blocks.push(statsBlock({ projects: list.length, total: list.reduce((n, p) => n + count(p.brief.total), 0), done: list.reduce((n, p) => n + count(p.brief.done), 0),
      working: list.reduce((n, p) => n + count(p.brief.working), 0), waiting: entries.length, spent: spentFor && !spend ? spent ?? 0 : null }));
  }
  const ordered = [...chosen].sort((a, b) => (waitOf(b.id) > 0) - (waitOf(a.id) > 0) || count(b.brief.working) - count(a.brief.working));
  for (const p of ordered.slice(0, MAX_PROJECTS)) blocks.push(projectBlock(p, { waiting: waitOf(p.id), spent: spentFor ? spentFor(p.id) : null }));
  const needs = needsBlock(named ? entries.filter(i => i.project === named) : entries, id => list.find(p => p.id === id)?.name);
  if (needs) blocks.push(needs);
  if (spend) blocks.push(spend);
  return blocks;
}

// The river picture without the steps it moved or the folders they are in.
function cleanMap(m) {
  const str = (v, n) => (typeof v === 'string' ? clip(v, n) : null), num = v => (Number.isFinite(v) ? v : null);
  const list = (v, n, f) => (Array.isArray(v) ? v : []).slice(0, n).map(f);
  const flow = u => ({ item: str(u.item, 200), points: num(u.points) || 0 }), part = x => ({ ai: str(x.ai, 40), yuan: money(x.yuan) });
  return { at: num(m.at),
    ais: list(m.ais, 12, a => ({ id: str(a.id, 40), name: str(a.name, 40), kind: str(a.kind, 12), left: num(a.left), label: str(a.label, 40), resetsAt: num(a.resetsAt),
      spent: num(a.spent), limit: num(a.limit), other: num(a.other), uses: list(a.uses, 12, flow), need: list(a.need, 12, flow), short: list(a.short, 12, flow) })),
    items: list(m.items, 12, i => ({ id: str(i.id, 200), title: str(i.title, 40), project: str(i.project, 200), name: str(i.name, 40), running: Boolean(i.running), state: str(i.state, 12),
      count: count(i.count), yuan: money(i.yuan), cash: money(i.cash), by: list(i.by, 12, part), needs: list(i.needs, 12, part) })),
    moves: list(m.moves, 40, x => ({ request: str(x.request, 200), from: str(x.from, 40), to: str(x.to, 40) })) };
}

// Only the fields the pages draw, with their lengths (phone.js sends this; the phone never sees a path).
function cleanBlocks(list) {
  if (!Array.isArray(list)) return [];
  const str = (v, n) => clip(typeof v === 'string' ? v : '', n);
  const id = v => (typeof v === 'string' && v.length <= 200 ? v : '');
  return list.slice(0, 16).map(b => {
    if (!b || typeof b !== 'object') return null;
    if (b.type === 'stats') return { type: 'stats', items: (Array.isArray(b.items) ? b.items : []).slice(0, 6).map(i => ({ key: str(i.key, 20), label: str(i.label, 12),
      value: Number.isFinite(i.value) ? i.value : 0, ...(Number.isFinite(i.of) ? { of: i.of } : {}), ...(i.unit ? { unit: str(i.unit, 4) } : {}), ...(TONES.has(i.tone) ? { tone: i.tone } : {}) })) };
    if (b.type === 'project') return { type: 'project', id: id(b.id), name: str(b.name, 40), goal: str(b.goal, 80), done: count(b.done), total: count(b.total),
      working: count(b.working), waiting: count(b.waiting), ...(money(b.spent) ? { spent: money(b.spent) } : {}), ...(b.unavailable ? { unavailable: true } : {}), ...(b.missing ? { missing: true } : {}),
      floors: (Array.isArray(b.floors) ? b.floors : []).slice(0, MAX_FLOORS).map(f => ({ id: id(f.id), level: Number.isInteger(f.level) ? f.level : null, name: str(f.name, 20),
        template: str(f.template, 12), tone: TONES.has(f.tone) ? f.tone : 'todo', steps: (Array.isArray(f.steps) ? f.steps : []).slice(0, MAX_STEPS).map(s => (STEP_STATES.has(s) ? s : 'todo')),
        ...(count(f.more) ? { more: count(f.more) } : {}), now: str(f.now, 40), nowState: STEP_STATES.has(f.nowState) ? f.nowState : '', ...(f.retrying === true ? { retrying: true } : {}),
        ...(f.who && typeof f.who === 'object' ? { who: { ai: str(f.who.ai, 20), ...(f.who.model ? { model: str(f.who.model, 40) } : {}), ...(f.who.effort ? { effort: str(f.who.effort, 12) } : {}) } } : {}) })),
      ...(count(b.moreFloors) ? { moreFloors: count(b.moreFloors) } : {}) };
    if (b.type === 'needs') return { type: 'needs', items: (Array.isArray(b.items) ? b.items : []).slice(0, MAX_NEEDS).map(i => ({ project: id(i.project), name: str(i.name, 40),
      floor: id(i.floor), floorName: str(i.floorName, 24), request: id(i.request), label: str(i.label, 60) })), ...(count(b.more) ? { more: count(b.more) } : {}) };
    if (b.type === 'spend') return { type: 'spend', items: (Array.isArray(b.items) ? b.items : []).slice(0, MAX_PROJECTS).map(i => ({ project: id(i.project), name: str(i.name, 40), value: money(i.value) })),
      total: money(b.total) };
    if (b.type === 'quota') return { type: 'quota', map: cleanMap(b.map || {}) };
    return null;
  }).filter(Boolean);
}

module.exports = { districtBlocks, projectBlock, floorRow, statsBlock, needsBlock, spendBlock, cleanBlocks };
