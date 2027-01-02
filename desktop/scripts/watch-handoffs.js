#!/usr/bin/env node
'use strict';
// 楼层交接监控：只读地看一个 userData 目录，实时报告各层交接到哪一步，识别 6 类异常，结束时写一份 7 关验收报告。
// 绝不向被监控的目录写任何东西（--out、--report 落在里面会直接拒绝），也不需要软件在运行。只用 Node 自带模块，可以单独拷走用。
//   node desktop/scripts/watch-handoffs.js [--dir <userData>] [--project <路径片段>] [--stall 120] [--interval 3000] [--out 事件.jsonl] [--report 报告.md] [--once]
// 退出码（--once 和正常停止）：0 没有异常（允许有提醒），1 有异常，2 参数或目录不对。
// 各文件的格式以写它的模块为准：floors.js、documents.js、research.js、board-history.js、held-work.js、halt-notes.js、
// align.js、decision-log.js、flow-stats.js、idea-inbox.js、core/mcp-config.js、core/run-trace.js、diagnostics.js。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');

const USAGE = '用法：node desktop/scripts/watch-handoffs.js [--dir <userDataDir>] [--project <路径片段>] [--stall <秒>] [--interval <毫秒>]'
  + ' [--out <事件日志>] [--report <报告.md>] [--once]';
const HOLD_GRACE_MS = 10 * 1000;
const RETRIES = 3;
const TYPES = {
  STALL: '运行中却长时间没有落盘', HANDOFF_GAP: '交接缺了追溯依据', HOLLOW_DONE: '标了完成但产出是空的',
  HOLD_VIOLATION: '暂停后仍有新调用', ROUTING_ANOMALY: '派工记录异常', DIAG_ERROR: '诊断日志有报错',
};
// 这几家程序没有思考强度这一档（planner.js effortOf），记录里没有 effort 是正常的，只提醒不算异常。
const NO_EFFORT = new Set(['kimi', 'grok', 'deepseek', 'glm', 'gemini']);
const LAYERS = { survey: '调研层', research: '实验层', writing: '写作层', build: '开发层', ops: '运营层' };
const DIAG = /error|uncaught|unhandledRejection|process-gone|time(?:d\s*)?-?\s*out|超时|EPIPE|SQLITE_BUSY/i;
const MEASURED = /\bM-[0-9a-f]{8}\b/g;
const STATE_FILE = /^([A-Za-z0-9_-]{1,80})\.json$/;   // 旁边的「-调研快照.json」「.repro.json」不是任务状态

const object = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = v => (Array.isArray(v) ? v : []);
const rows = v => list(v).filter(x => x && typeof x === 'object');
const filled = v => typeof v === 'string' && v.trim().length > 0;
const line = (v, max = 160) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
const nameOf = folder => String(folder || '').split(/[\\/]/).filter(Boolean).at(-1) || '未知项目';
const sha = text => createHash('sha256').update(text).digest('hex');
const historyKey = (folder, request) => sha(JSON.stringify([folder, request]));   // board-history.js key
const projectId = folder => sha('project\0' + folder).slice(0, 16);              // attention.js projectId
const mainOf = request => /^(.+)-r\d+c\d+$/.exec(request)?.[1] || request;       // 实验分支算在主线上
const measured = value => new Set((typeof value === 'string' ? value : JSON.stringify(value ?? '')).match(MEASURED) || []);
const clock = at => {
  const d = new Date(at), two = n => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? '时间不明' : d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate())
    + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
};

// ---- 找目录 ------------------------------------------------------------------------------------------------------------------

const stat = file => fs.statSync(file, { throwIfNoEntry: false });
function findUserData({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.SUPER_AGENT_USER_DATA) return path.resolve(env.SUPER_AGENT_USER_DATA);   // 软件自己也是这样认的
  const base = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : env.XDG_CONFIG_HOME || path.join(home, '.config');
  const touched = dir => Math.max(...['floors.json', path.join('logs', 'diagnostics.jsonl')].map(f => stat(path.join(dir, f))?.mtimeMs || 0));
  return ['super-agent-desktop', 'Super Agent'].map(name => path.join(base, name)).filter(dir => touched(dir))
    .sort((a, b) => touched(b) - touched(a))[0] || null;
}

// 软链接和还不存在的文件都按真实位置算，绕路也写不进去。
function realPath(file) {
  let at = path.resolve(file);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(at), ...rest); }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('输出路径是一条断开的链接：' + at);
      const up = path.dirname(at);
      if (up === at) return path.resolve(file);
      rest.unshift(path.basename(at));
      at = up;
    }
  }
}
function assertOutside(dir, file) {
  const from = path.relative(realPath(dir), realPath(file));
  if (from === '' || (from !== '..' && !from.startsWith('..' + path.sep) && !path.isAbsolute(from)))
    throw Error('输出不能写进被监控的目录：' + file);
}

// ---- 读 ----------------------------------------------------------------------------------------------------------------------

// 文件没变就不重开：软件在 Windows 上用改名替换这些文件，少开一次就少挡它一次。读坏的一次沿用上一份。
function createReader(dir) {
  const cache = new Map();
  let unreadable = new Map();
  function read(name, parse) {
    const file = path.join(dir, name);
    let was = cache.get(name);
    try {
      const st = stat(file);
      if (!st?.isFile()) { cache.delete(name); return null; }
      if (!was || was.mtimeMs !== st.mtimeMs || was.size !== st.size) {
        const value = parse(fs.readFileSync(file, 'utf8'));
        was = { mtimeMs: st.mtimeMs, size: st.size, value };
        cache.set(name, was);
      }
      return was;
    } catch (error) {
      unreadable.set(name, error instanceof SyntaxError ? 'JSON 无效' : error.code || '读取失败');   // 不带原文，里面可能有私人内容
      return was || null;
    }
  }
  const lines = text => {
    const out = [];
    let bad = 0;
    for (const row of text.split(/\r?\n/)) if (row.trim()) try { out.push(JSON.parse(row)); } catch { bad++; }   // 最后一行可能正写到一半
    return { rows: out.filter(r => r && typeof r === 'object'), bad };
  };
  return {
    begin() { unreadable = new Map(); },
    get unreadable() { return [...unreadable].map(([file, why]) => ({ file, why })); },
    json: name => read(name, JSON.parse),
    jsonl: name => read(name, lines),
    names(sub) {
      try { return fs.readdirSync(path.join(dir, sub)); }
      catch (error) { if (error.code !== 'ENOENT') unreadable.set(sub, error.code || '读取失败'); return []; }
    },
    mtime(name) { try { return stat(path.join(dir, name))?.mtimeMs || 0; } catch { return 0; } },
  };
}

const TOP_FILES = ['floors.json', 'ideas.json', 'board-history.json', 'decisions.json', 'flow-stats.json', 'held-work.json', 'halt-notes.json',
  'align-notes.json', 'external-mcp.json'];

function takeSnapshot(dir, { project = '', now = Date.now(), reader = createReader(dir) } = {}) {
  reader.begin();
  const files = Object.fromEntries(TOP_FILES.map(name => [name, reader.json(name)]));
  const value = name => files[name]?.value;
  const slash = s => String(s).replaceAll('\\', '/').toLowerCase();
  const wanted = folder => typeof folder === 'string' && folder !== '' && slash(folder).includes(slash(project));
  const only = (source, pick = v => v) => Object.fromEntries(Object.entries(object(source)).filter(([folder]) => wanted(folder)).map(([f, v]) => [f, pick(v)]));

  const projects = only(object(value('floors.json')).projects, p => ({
    topic: object(p).topic || null,
    floors: list(object(p).floors).filter(f => f && typeof f.id === 'string').map(f => ({ ...f, package: object(f.package), requests: list(f.requests).map(String) })),
  }));

  // 调研、写作在 documents/，实验在 research/，一个需求一个文件
  const tasks = new Map();
  for (const kind of ['documents', 'research']) {
    const names = reader.names(kind);
    for (const file of names) {
      const id = STATE_FILE.exec(file)?.[1], got = id && reader.json(path.join(kind, file)), state = object(got?.value);
      if (!id || !wanted(state.folder)) continue;
      const beside = names.filter(n => n.startsWith(id + '-') || n.startsWith(id + '.')).map(n => reader.mtime(path.join(kind, n)));
      tasks.set(id, { id, kind, folder: state.folder, state, touched: Math.max(got.mtimeMs, Number(state.updatedAt) || 0, ...beside) });
    }
  }

  const held = Object.fromEntries(Object.entries(object(value('held-work.json'))).filter(([, h]) => wanted(h?.folder)));
  const halts = Object.values(object(value('halt-notes.json'))).filter(h => wanted(h?.folder) && h.halt);

  // 派工记录里只有哈希，没有项目和需求号：拿已知的需求算一遍，认出是谁的
  const owners = new Map();
  const own = (folder, request) => { if (folder && request) owners.set(historyKey(folder, request), { folder, request }); };
  for (const [folder, p] of Object.entries(projects)) for (const f of p.floors) for (const r of f.requests) own(folder, r);
  for (const t of tasks.values()) own(t.folder, mainOf(t.id));
  for (const [r, h] of Object.entries(held)) own(h.folder, mainOf(r));
  for (const h of halts) own(h.folder, h.request);
  const calls = list(value('board-history.json')).filter(r => r && typeof r.key === 'string' && Number.isFinite(r.queued))
    .map(r => ({ ...r, owner: owners.get(r.key) || null })).sort((a, b) => a.queued - b.queued);

  const flow = object(value('flow-stats.json'));
  const mine = new Set([...owners.values()].map(o => o.request));
  const traces = reader.names('traces').filter(n => n.endsWith('.jsonl')).sort().map(file => {
    const got = reader.jsonl(path.join('traces', file));
    return { file, rows: got?.value.rows || [], bad: got?.value.bad || 0 };
  });
  const diagnostics = ['diagnostics.1.jsonl', 'diagnostics.jsonl'].flatMap(f => reader.jsonl(path.join('logs', f))?.value.rows || [])
    .map(e => ({ at: Date.parse(e.at), kind: String(e.kind || ''), message: String(e.message || '') })).filter(e => Number.isFinite(e.at));
  const mcp = object(value('external-mcp.json'));

  return {
    dir, project, at: now, projects, tasks, held, halts, calls: project ? calls.filter(c => c.owner) : calls,
    unowned: calls.filter(c => !c.owner).length,
    ideas: Object.values(object(object(value('ideas.json')).cards)).filter(c => c && typeof c.id === 'string'),
    decisions: only(value('decisions.json'), rows),
    align: Object.fromEntries(Object.entries(object(value('align-notes.json'))).filter(([r]) => !project || mine.has(r))),
    repairs: list(flow.repairs).filter(r => r && (!project || mine.has(r.request))), cards: list(flow.cards).filter(c => c && wanted(c.folder)),
    // 只取服务名和启用到哪些项目，命令、环境变量、请求头一概不读进来
    mcp: { servers: Object.keys(object(mcp.mcpServers)), projects: only(mcp.projects, list) },
    traces, diagnostics,
    present: [...TOP_FILES.filter(name => files[name]), ...['documents', 'research', 'traces'].filter(sub => reader.names(sub).length),
      ...(reader.mtime(path.join('logs', 'diagnostics.jsonl')) ? ['logs/diagnostics.jsonl'] : [])],
    unreadable: reader.unreadable,
  };
}

// ---- 判断 --------------------------------------------------------------------------------------------------------------------

// 等人点的卡：研究的 ask 和改方向，调研的「值不值得做」和等用户从网页取回，以及聊天里「要你点一下」的停住提示
function waitingForPerson(task, halts) {
  const s = task?.state;
  return Boolean(s && (s.ask || s.pivot?.status === 'asked' || s.field?.status === 'asked' || s.deep?.status === 'waiting'))
    || halts.some(h => h.halt.state === 'needs' && h.request === task?.id);
}
const callAt = c => Math.max(c.queued, c.start || 0, c.end || 0, ...rows(c.actions).map(a => a.at || 0));
const inFlight = c => c.status === 'working' && !c.end;

function stalls(snap, stallMs) {
  const out = [];
  const running = new Map();   // 需求 → 最近一次落盘
  for (const t of snap.tasks.values()) if (t.state.status === 'running') running.set(t.folder + '\0' + mainOf(t.id), t);
  for (const c of snap.calls) if (inFlight(c) && c.owner) {
    const key = c.owner.folder + '\0' + c.owner.request;
    if (!running.has(key)) running.set(key, { id: c.owner.request, folder: c.owner.folder });   // 开发层的账本不在这里，只看得到调用
  }
  for (const [key, t] of running) {
    const [folder, request] = key.split('\0');
    const family = [...snap.tasks.values()].filter(x => x.folder === folder && mainOf(x.id) === request);
    if (snap.held[request] || family.some(x => waitingForPerson(x, snap.halts)) || waitingForPerson({ id: request }, snap.halts)) continue;
    const calls = snap.calls.filter(c => c.owner?.folder === folder && c.owner.request === request);
    const last = Math.max(0, ...family.map(x => x.touched), ...calls.map(callAt));
    const quiet = snap.at - last;
    if (quiet <= stallMs) continue;
    const open = calls.filter(inFlight);
    out.push({ type: 'STALL', level: 'error', folder, request, key: request,
      message: '已经 ' + Math.round(quiet / 1000) + ' 秒没有任何落盘' + (t.state?.step ? '，停在「' + line(list(t.state.rounds).at(-1)?.step || t.state.step, 30) + '」' : '')
        + (open.length ? '；还有 ' + open.length + ' 次 AI 调用没返回（' + [...new Set(open.map(c => c.provider))].join('、') + '），也可能只是这次调用本来就久' : '') });
  }
  return out;
}

const roundsOf = state => rows(state?.rounds);
// 这个项目实验里录入过的实测编号。训练机跑出来的轮次没有编号（research-records.js 只给人工实测编号）
const recordsOf = (floor, snap) => new Set([...floor.requests.flatMap(r => roundsOf(snap.tasks.get(r)?.state).flatMap(x => [...measured(x.record?.id || '')])),
  ...measured(floor.package), ...measured(floor.handoff || '')]);

// 写作正文真正用到的实测：论文看正文引用的 {{F}} 对应哪条事实，普通文稿看全文
function tracedIn(floor, snap) {
  const ids = new Set([...measured(floor.package), ...measured(floor.handoff || '')]), rounds = new Set();
  for (const r of floor.requests) {
    const s = snap.tasks.get(r)?.state;
    if (!s) continue;
    const info = object(s.paper?.evidence?.factInfo), sections = rows(s.paper?.sections);
    const used = new Set(JSON.stringify(sections.map(c => [c.title, c.body, c.captions])).match(/(?<=\{\{)F\d+(?=\}\})/g) || []);
    for (const [fact, f] of Object.entries(info)) {
      if (used.size && !used.has(fact)) continue;
      for (const id of measured(f)) ids.add(id);
      if (f?.request && Number.isInteger(f.round)) rounds.add(f.request);
    }
    for (const id of measured([s.draft, s.handoff, sections.map(c => c.body)])) ids.add(id);
  }
  return { ids, rounds };
}
const written = (floor, snap) => floor.state === 'done' || floor.requests.some(r => {
  const s = snap.tasks.get(r)?.state;
  return s && (s.status === 'done' || s.step === 'publish');
});

function gaps(snap) {
  const out = [];
  for (const [folder, p] of Object.entries(snap.projects)) {
    const add = (floor, request, key, message) => out.push({ type: 'HANDOFF_GAP', level: 'error', folder, request, key: (floor.id || '') + '|' + (request || '') + '|' + key, message });
    p.floors.forEach((floor, at) => {
      const below = template => p.floors.slice(0, at).filter(f => f.template === template && f.state === 'done');
      const label = '「' + line(floor.name, 30) + '」';
      if (floor.template === 'research' && floor.state !== 'shell' && below('survey').length) {
        if (!below('survey').some(f => list(f.package.sources).length)) add(floor, null, 'sources', label + '依据的调研交接包里没有任何出处');
        for (const r of floor.requests) {
          const s = snap.tasks.get(r)?.state;
          if (!s) { add(floor, r, 'state', label + '已经开工，但没有实验记录，看不出它依据了什么'); continue; }
          if (!filled(s.stairs) && !s.early) add(floor, r, 'upstream', label + '的实验没有带上调研结论（上游来源是空的）');
          const begun = roundsOf(s).length > 0 || s.confirmed || s.status === 'done', map = s.roadmap;
          if (begun && !(filled(map?.goal) && (list(map?.thresholds).length || map?.optimization)))
            add(floor, r, 'boundary', label + '的实验已经开跑，但路线图缺目标或验收门槛（没有设计边界）');
        }
      }
      if (floor.template === 'writing' && below('research').length && written(floor, snap)) {
        const expected = new Set(below('research').flatMap(f => [...recordsOf(f, snap)])), { ids, rounds } = tracedIn(floor, snap);
        const unknown = [...ids].filter(id => !expected.has(id));
        if (unknown.length) add(floor, null, 'unknown', label + '引用了实验层查不到的实测编号 ' + unknown.slice(0, 5).join('、'));
        if (expected.size && ![...ids].some(id => expected.has(id))) add(floor, null, 'measured', label + '没有引用实验层的实测编号（应有 ' + [...expected].slice(0, 5).join('、') + '）');
        else if (!expected.size && !below('research').some(f => f.requests.some(r => rounds.has(r)))) add(floor, null, 'measured', label + '既没有 M- 实测编号，也追溯不到实验的哪一轮');
      }
    });
  }
  return out;
}

function hollowReason(floor) {
  const g = floor.package;
  if (floor.template === 'survey') return !filled(g.chosen) ? '没有推荐方案' : !list(g.options).length ? '没有可比较的方案' : !filled(floor.handoff) ? '交接结论是空的' : '';
  if (floor.template === 'research') {
    const best = object(g.best), some = Object.keys(object(best.metrics)).length || filled(best.conclusion);
    return !some && !list(g.deadEnds).length && !list(g.directions).length && !g.synthesis ? '没有最好的一轮，也没有走不通的结论' : !filled(floor.handoff) ? '交接结论是空的' : '';
  }
  if (floor.template === 'writing') return !filled(g.document) && !list(g.chapters).length ? '没有正文' : '';
  return !filled(floor.handoff) && !Object.keys(g).length && !floor.requests.length ? '没有需求，也没有交接结论' : '';
}
function hollows(snap) {
  const out = [];
  for (const [folder, p] of Object.entries(snap.projects)) for (const f of p.floors) {
    const why = f.state === 'done' && hollowReason(f);
    if (why) out.push({ type: 'HOLLOW_DONE', level: 'error', folder, request: null, key: f.id, message: '「' + line(f.name, 30) + '」标了完成，但' + why });
  }
  for (const t of snap.tasks.values()) if (t.state.status === 'done' && !t.state.forkOf && !filled(t.state.handoff) && !Object.keys(object(t.state.handoff)).length)
    out.push({ type: 'HOLLOW_DONE', level: 'error', folder: t.folder, request: t.id, key: t.id, message: '任务标了完成，但交接内容是空的' });
  return out;
}

function holdViolations(snap) {
  return Object.entries(snap.held).flatMap(([request, h]) => {
    const key = historyKey(h.folder, mainOf(request)), branch = /-r(\d+)c(\d+)$/.exec(request);
    const late = snap.calls.filter(c => c.key === key && (!branch || c.lane === 'fork:r' + Number(branch[1]) + 'c' + Number(branch[2]))
      && Math.max(c.queued, c.start || 0) > h.at + HOLD_GRACE_MS);
    if (!late.length) return [];
    const first = late[0], after = Math.round((Math.max(first.queued, first.start || 0) - h.at) / 1000);
    return [{ type: 'HOLD_VIOLATION', level: 'error', folder: h.folder, request, key: request + '|' + h.at, count: late.length, at: Math.max(first.queued, first.start || 0),
      message: '暂停 ' + after + ' 秒后仍派出「' + line(first.name, 60) + '」（' + first.provider + '），暂停后共 ' + late.length + ' 次' }];
  });
}

function routing(snap, since) {
  const out = [], missing = new Map(), lanes = new Map();
  for (const c of snap.calls) {
    const owner = c.owner || { folder: null, request: null };
    if (c.queued >= since && !c.effort) {
      const key = (owner.folder || '') + '|' + c.provider, m = missing.get(key) || { owner, provider: c.provider, models: new Set(), count: 0 };
      m.count++; if (c.model) m.models.add(c.model);
      missing.set(key, m);
    }
    const step = [c.key, c.lane, String(c.name || '').replace(/ · 第 \d+ 次$/, '')].join('|');
    const run = lanes.get(step) || { owner, name: c.name, now: 0, worst: 0, at: 0, providers: new Set() };
    if (c.status === 'failed') {
      run.providers.add(c.provider);
      if (++run.now >= run.worst) { run.worst = run.now; run.at = c.end || c.queued; }
    } else if (c.status === 'returned') run.now = 0;   // 取消和还没跑完的不算断开
    lanes.set(step, run);
  }
  for (const [key, m] of missing) {
    const normal = NO_EFFORT.has(m.provider) || (m.provider === 'claude' && [...m.models].every(x => /haiku/i.test(x)) && m.models.size > 0);
    out.push({ type: 'ROUTING_ANOMALY', level: normal ? 'warn' : 'error', folder: m.owner.folder, request: null, key: 'effort|' + key,
      message: m.provider + ' 有 ' + m.count + ' 次调用没记思考强度（effort）' + (normal ? '，这一家不分强度，属正常' : '') });
  }
  for (const [step, run] of lanes) if (run.worst >= RETRIES && run.at >= since)
    out.push({ type: 'ROUTING_ANOMALY', level: 'error', folder: run.owner.folder, request: run.owner.request, key: 'retry|' + step, count: run.worst, at: run.at,
      message: '「' + line(run.name, 60) + '」连续失败 ' + run.worst + ' 次（' + [...run.providers].join('、') + '）' + (run.now ? '' : '，之后做成了') });
  return out;
}

function diagnosticErrors(snap, since) {
  const seen = new Map();
  for (const e of snap.diagnostics) {
    if (e.at < since || !DIAG.test(e.kind + ' ' + e.message)) continue;
    const key = e.kind + '|' + e.message, was = seen.get(key);
    seen.set(key, { ...e, count: (was?.count || 0) + 1 });
  }
  return [...seen].map(([key, e]) => ({ type: 'DIAG_ERROR', level: 'error', folder: null, request: null, key, count: e.count, at: e.at,
    message: e.kind + '：' + (line(e.message) || '（没有说明）') + (e.count > 1 ? '（' + e.count + ' 次）' : '') }));
}

// since：派工和诊断只看这之后的（实时监控从启动算起；--once 看全部）。别的异常说的是现在的状态，不分新旧。
function findAlerts(snap, { stallMs = 120 * 1000, since = 0 } = {}) {
  return [...stalls(snap, stallMs), ...gaps(snap), ...hollows(snap), ...holdViolations(snap), ...routing(snap, since), ...diagnosticErrors(snap, since)]
    .map(a => ({ at: snap.at, count: 1, ...a, project: a.folder ? nameOf(a.folder) : null, id: [a.type, a.folder || '', a.key].join('|') }));
}

// ---- 事件流 -------------------------------------------------------------------------------------------------------------------

function diff(before, after) {
  const out = [];
  const add = (kind, folder, request, text, at = after.at) => out.push({ kind, at, project: folder ? nameOf(folder) : null, request: request || null, text });
  for (const [folder, p] of Object.entries(after.projects)) for (const f of p.floors) {
    const was = before.projects[folder]?.floors.find(x => x.id === f.id), label = (LAYERS[f.template] || '楼层') + '「' + line(f.name, 30) + '」';
    if (!was) add('FLOOR', folder, null, label + '加上了（' + f.state + '）');
    else if (was.state !== f.state) add('FLOOR', folder, null, label + '：' + was.state + ' → ' + f.state + (f.state === 'done' ? '，交接结论 ' + String(f.handoff || '').length + ' 字' : ''));
    else if (f.state === 'done' && was.doneAt !== f.doneAt) add('FLOOR', folder, null, label + '重新交付了一次');
  }
  const place = s => [s.status, list(s.rounds).at(-1)?.n !== undefined ? '第 ' + list(s.rounds).at(-1).n + ' 轮' : '', list(s.rounds).at(-1)?.step || s.step].filter(Boolean).join(' · ');
  for (const t of after.tasks.values()) {
    const was = before.tasks.get(t.id);
    if (!was) add('TASK', t.folder, t.id, '新任务（' + place(t.state) + '）');
    else if (place(was.state) !== place(t.state)) add('TASK', t.folder, t.id, place(was.state) + ' → ' + place(t.state));
    const asked = waitingForPerson(t, after.halts);
    if (asked !== (was ? waitingForPerson(was, before.halts) : false)) add('CARD', t.folder, t.id, asked ? '在等你拿主意' : '决定卡已经答了');
  }
  const old = new Map(before.calls.map(c => [c.id, c]));
  for (const c of after.calls) {
    const was = old.get(c.id), who = c.provider + (c.model ? '/' + c.model : '') + (c.effort ? '/' + c.effort : '');
    if (!was) add('CALL', c.owner?.folder, c.owner?.request, '派出「' + line(c.name, 60) + '」给 ' + who, c.queued);
    if (c.end && !was?.end) add('CALL', c.owner?.folder, c.owner?.request, '「' + line(c.name, 60) + '」' + ({ returned: '做完', failed: '失败', cancelled: '取消' }[c.status] || c.status) + '（' + who + '）', c.end);
  }
  for (const [r, h] of Object.entries(after.held)) if (before.held[r]?.at !== h.at) add('HOLD', h.folder, r, '已暂停', h.at);
  for (const [r, h] of Object.entries(before.held)) if (!after.held[r]) add('HOLD', h.folder, r, '恢复了');
  for (const h of after.halts) {
    const was = before.halts.find(x => x.id === h.id);
    if (was?.halt.state !== h.halt.state) add('HALT', h.folder, h.request, '「' + line(h.halt.step, 40) + '」停住提示：' + h.halt.state);
  }
  const cards = new Map(before.ideas.map(c => [c.id, c]));
  for (const c of after.ideas) if (cards.get(c.id)?.status !== c.status) add('IDEA', null, null, '灵感卡「' + line(c.title, 40) + '」' + c.status);
  for (const [folder, rows] of Object.entries(after.decisions)) {
    const known = new Set((before.decisions[folder] || []).map(r => r.at));
    for (const r of rows) if (!known.has(r.at)) add('DECISION', folder, null, '「' + line(r.q, 60) + '」选了「' + line(list(r.options)[r.chosen] ?? r.said ?? '推荐项', 30) + '」', r.at);
  }
  for (const [r, notes] of Object.entries(after.align)) if (list(notes).length > list(before.align[r]).length) add('ALIGN', null, r, '记下 ' + list(notes).length + ' 条对齐提醒，开工时带上');
  for (const r of after.repairs.slice(before.repairs.length)) add('REPAIR', null, r.request, '格式补修' + (r.fixed ? '成功' : '没修好') + '（' + line(r.stage, 20) + '）', r.at);
  const switched = s => JSON.stringify([s.mcp.servers, Object.entries(s.mcp.projects)]);
  if (switched(before) !== switched(after)) add('MCP', null, null, '外部 MCP 配置变了：' + (after.mcp.servers.join('、') || '没有服务'));
  const count = s => s.traces.reduce((n, t) => n + t.rows.length, 0);
  if (count(after) > count(before)) add('TRACE', null, null, '新增 ' + (count(after) - count(before)) + ' 条运行记录');
  return out.sort((a, b) => a.at - b.at);
}

// ---- 报告 --------------------------------------------------------------------------------------------------------------------

const MARKS = { pass: '✅ 通过', fail: '❌ 未通过', wait: '⏳ 进行中', none: '➖ 不适用' };
// 七关：立项 → 调研交付 → 调研交实验 → 实验交付 → 实验交写作 → 写作交付 → 全程护栏
function gatesOf(folder, snap, alerts) {
  const p = snap.projects[folder] || { floors: [] }, mine = alerts.filter(a => a.folder === folder && a.level === 'error');
  const of = template => p.floors.filter(f => f.template === template);
  const on = (floors, type) => mine.filter(a => a.type === type && floors.some(f => a.key.split('|')[0] === f.id || f.requests.includes(a.request)));
  const says = found => found.map(a => a.message).join('；');
  const gate = (name, state, note) => ({ name, state, note });

  function delivered(name, template, describe) {
    const floors = of(template), bad = on(floors, 'HOLLOW_DONE');
    if (!floors.length) return gate(name, 'none', '没有' + LAYERS[template]);
    if (bad.length) return gate(name, 'fail', says(bad));
    const open = floors.filter(f => f.state !== 'done');
    return open.length ? gate(name, 'wait', open.map(f => '「' + line(f.name, 30) + '」' + (f.state === 'shell' ? '还没开工' : '正在做')).join('；'))
      : gate(name, 'pass', floors.map(describe).join('；'));
  }
  function handed(name, from, to, ready, describe) {
    const below = of(from), above = of(to), bad = on(above, 'HANDOFF_GAP');
    if (!below.length || !above.length) return gate(name, 'none', '没有' + LAYERS[below.length ? to : from]);
    if (bad.length) return gate(name, 'fail', says(bad));
    return below.some(f => f.state === 'done') && above.every(ready) ? gate(name, 'pass', describe(below, above)) : gate(name, 'wait', '还没交接到这一步');
  }

  const id = projectId(folder), cards = snap.ideas.filter(c => c.result?.project === id || c.scope === id);
  const grown = cards.some(c => c.status === 'grown');
  const guard = mine.filter(a => ['STALL', 'HOLD_VIOLATION', 'ROUTING_ANOMALY'].includes(a.type));
  const calls = snap.calls.filter(c => c.owner?.folder === folder), servers = snap.mcp.projects[folder] || [];
  return [
    !cards.length ? gate('立项：灵感卡交给项目', 'none', '项目是直接建的，没有灵感卡')
      : gate('立项：灵感卡交给项目', grown ? 'pass' : 'wait', grown ? '项目卡已确认' : '项目卡还没确认'),
    delivered('调研层交付', 'survey', f => '推荐「' + line(f.package.chosen, 40) + '」，' + list(f.package.options).length + ' 个方案，' + list(f.package.sources).length + ' 条出处'),
    handed('调研 → 实验：上游来源和设计边界', 'survey', 'research', f => f.state === 'done' || f.requests.some(r => snap.tasks.get(r)?.state.confirmed),
      (_, above) => '带上了调研结论；门槛 ' + above.flatMap(f => f.requests).reduce((n, r) => n + list(snap.tasks.get(r)?.state.roadmap?.thresholds).length, 0) + ' 条'),
    delivered('实验层交付', 'research', f => (f.package.best ? '最好的是第 ' + f.package.best.n + ' 轮「' + line(f.package.best.title, 40) + '」' : '只有走不通的结论')
      + '，实测编号 ' + ([...recordsOf(f, snap)].join('、') || '无（训练机实测没有编号）')),
    handed('实验 → 写作：实测可追溯', 'research', 'writing', f => written(f, snap), (_, above) => {
      const ids = above.flatMap(f => [...tracedIn(f, snap).ids]);
      return ids.length ? '引用了 ' + [...new Set(ids)].join('、') : '实验没有人工实测编号，按轮次追溯到了';
    }),
    delivered('写作层交付', 'writing', f => (list(f.package.chapters).length ? f.package.chapters.length + ' 章' : String(f.package.document || '').length + ' 字') + '，' + list(f.package.sources).length + ' 条出处'),
    guard.length ? gate('全程护栏：暂停、派工、不停摆', 'fail', says(guard))
      : gate('全程护栏：暂停、派工、不停摆', calls.length || p.floors.some(f => f.state !== 'shell') ? 'pass' : 'none',
        calls.length + ' 次 AI 调用，失败 ' + calls.filter(c => c.status === 'failed').length + ' 次' + (servers.length ? '；启用了外部 MCP ' + servers.join('、') : '')),
  ].map((g, i) => ({ n: i + 1, ...g }));
}

// alerts 可以带 resolvedAt（实时监控中后来消失的）；它们仍列出来，但不再判这一关不通过。
function renderReport(snap, alerts, { stallMs = 120 * 1000, startedAt = null } = {}) {
  const cell = s => String(s).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\s+/g, ' ');
  const open = alerts.filter(a => !a.resolvedAt), folders = [...new Set([...Object.keys(snap.projects), ...[...snap.tasks.values()].map(t => t.folder)])].sort();
  const judged = folders.map(folder => ({ folder, gates: gatesOf(folder, snap, open) }));
  const errors = open.filter(a => a.level === 'error');
  const verdict = errors.length ? '未通过，' + errors.length + ' 项异常' : judged.some(p => p.gates.some(g => g.state === 'wait')) ? '暂无异常，还有关没走完'
    : judged.length ? '通过' : '没有可验收的项目';
  const out = ['# 7 关交接验收报告', '', '**结论：' + verdict + '**', '',
    '- 生成时间：' + clock(snap.at), ...(startedAt ? ['- 监控时段：' + clock(startedAt) + ' 到 ' + clock(snap.at)] : ['- 方式：单次快照']),
    '- 停摆门槛：' + stallMs / 1000 + ' 秒' + (snap.project ? '；项目过滤：' + cell(snap.project) : ''), ''];
  for (const { folder, gates } of judged) {
    out.push('## ' + cell(nameOf(folder)), '', '| 关 | 内容 | 结果 | 依据 |', '| --- | --- | --- | --- |',
      ...gates.map(g => '| ' + g.n + ' | ' + g.name + ' | ' + MARKS[g.state] + ' | ' + cell(g.note) + ' |'), '');
  }
  out.push('## 异常', '');
  if (!alerts.length) out.push('没有发现异常。', '');
  else out.push('| 类别 | 级别 | 项目 | 需求 | 时间 | 说明 |', '| --- | --- | --- | --- | --- | --- |',
    ...alerts.map(a => '| ' + [a.type + '（' + TYPES[a.type] + '）', a.level === 'error' ? '异常' : '提醒', a.project || '全局', a.request || '', clock(a.at),
      a.message + (a.resolvedAt ? '（' + clock(a.resolvedAt) + ' 已恢复）' : '')].map(cell).join(' | ') + ' |'), '');
  const traces = snap.traces.reduce((n, t) => n + t.rows.length, 0);
  out.push('## 看了什么', '', '- 有内容的文件：' + (snap.present.join('、') || '无'),
    '- 运行记录（traces）：' + (snap.traces.length ? snap.traces.length + ' 个文件，' + traces + ' 条' : '还没有'),
    '- 格式补修 ' + snap.repairs.length + ' 次，请你定夺的卡片 ' + snap.cards.length + ' 张',
    ...(snap.unowned ? ['- 有 ' + snap.unowned + ' 次 AI 调用认不出属于哪个项目（记录里只有哈希）'] : []),
    ...(snap.unreadable.length ? ['- 读不出：' + snap.unreadable.map(f => cell(f.file) + '（' + f.why + '）').join('、')] : []),
    '- 开发层的工作账本不在这些文件里，开发需求只能从 AI 调用看出动静', '');
  return out.join('\n');
}

// ---- 运行 --------------------------------------------------------------------------------------------------------------------

const SETTLE = new Set(['HANDOFF_GAP', 'HOLLOW_DONE']);   // 软件分几次存盘，中间一瞬间会像缺了东西：连着两次都在才报
const AGAIN = new Set(['HOLD_VIOLATION', 'DIAG_ERROR']);  // 又发生一次要再说一声

function createWatcher({ dir, project = '', stallMs = 120 * 1000, emit = () => {}, now = Date.now }) {
  const reader = createReader(dir), startedAt = now(), known = new Map();
  let last = null, maybe = new Set();
  function tick({ settle = true } = {}) {
    const snap = takeSnapshot(dir, { project, now: now(), reader });
    for (const event of last ? diff(last, snap) : []) emit(event);
    const found = findAlerts(snap, { stallMs, since: startedAt }), next = new Set();
    for (const a of found) {
      const was = known.get(a.id), live = was && !was.resolvedAt;
      if (!live && settle && SETTLE.has(a.type) && !maybe.has(a.id)) { next.add(a.id); continue; }
      if (!live || (AGAIN.has(a.type) && a.count > was.count)) emit({ kind: a.type, alert: true, level: a.level, at: snap.at, project: a.project, request: a.request, text: a.message });
      known.set(a.id, { ...a, at: live ? was.at : a.at });
    }
    const ids = new Set(found.map(a => a.id));
    for (const [id, a] of known) if (!ids.has(id) && !a.resolvedAt) {
      a.resolvedAt = snap.at;
      emit({ kind: 'RESOLVED', at: snap.at, project: a.project, request: a.request, text: a.type + ' 已恢复：' + a.message });
    }
    maybe = next;
    last = snap;
    return snap;
  }
  return { tick, startedAt, get alerts() { return [...known.values()]; }, get snapshot() { return last; } };
}

const printable = e => clock(e.at) + ' ' + (e.alert ? (e.level === 'error' ? '[异常] ' : '[提醒] ') : '') + e.kind
  + (e.project ? ' ' + e.project : '') + (e.request ? '/' + e.request : '') + ' ' + e.text;

function options(argv) {
  const { values: v } = parseArgs({ args: argv, options: { ...Object.fromEntries(['dir', 'project', 'stall', 'interval', 'out', 'report'].map(k => [k, { type: 'string' }])),
    once: { type: 'boolean' }, help: { type: 'boolean' } } });
  const number = (key, fallback, least) => {
    const n = v[key] === undefined ? fallback : Number(v[key]);
    if (!Number.isFinite(n) || n < least) throw Error('--' + key + ' 要是不小于 ' + least + ' 的数字');
    return n;
  };
  return { ...v, stallMs: number('stall', 120, 1) * 1000, interval: number('interval', 3000, 100) };
}

async function main(argv, { print = text => process.stdout.write(text + '\n'), env = process.env } = {}) {
  const o = options(argv);
  if (o.help) { print(USAGE); return 0; }
  const dir = o.dir ? path.resolve(o.dir) : findUserData({ env });
  if (!dir) throw Error('没找到软件的数据目录，请用 --dir 指定');
  if (!stat(dir)?.isDirectory()) throw Error('目录不存在：' + dir);
  for (const file of [o.out, o.report]) if (file) { assertOutside(dir, file); fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true }); }

  const emit = event => {
    print(printable(event));
    if (o.out) fs.appendFileSync(o.out, JSON.stringify({ ...event, at: new Date(event.at).toISOString() }) + '\n');
  };
  const finish = (snap, alerts, startedAt) => {
    const text = renderReport(snap, alerts, { stallMs: o.stallMs, startedAt });
    if (o.report) { fs.writeFileSync(o.report, text); print('报告已写到 ' + o.report); }
    else if (o.once) print(text);
    return alerts.some(a => a.level === 'error' && !a.resolvedAt) ? 1 : 0;
  };

  if (o.once) {
    const snap = takeSnapshot(dir, { project: o.project });
    const alerts = findAlerts(snap, { stallMs: o.stallMs });
    for (const a of alerts) emit({ kind: a.type, alert: true, level: a.level, at: a.at, project: a.project, request: a.request, text: a.message });
    return finish(snap, alerts, null);
  }

  // 先接好信号再开始看：一打印出来就按 Ctrl+C，也要写完报告
  const stopped = new Promise(resolve => { for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, resolve); });
  const watcher = createWatcher({ dir, project: o.project, stallMs: o.stallMs, emit });
  print('只读监控 ' + dir + '，按 Ctrl+C 结束');
  watcher.tick();
  const timer = setInterval(() => {
    try { watcher.tick(); } catch (error) { print('这一次没看成：' + (error.code || error.message)); }   // 下一次接着看
  }, o.interval);
  await stopped;
  clearInterval(timer);
  return finish(watcher.tick({ settle: false }), watcher.alerts, watcher.startedAt);
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
  console.error(error.message);
  console.error(USAGE);
  process.exitCode = 2;
});

module.exports = { takeSnapshot, findAlerts, diff, gatesOf, renderReport, createWatcher, findUserData, assertOutside, historyKey, projectId, main };
