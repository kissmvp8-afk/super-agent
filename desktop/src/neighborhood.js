'use strict';

// A project's public brief is derived from its ledgers. A phone never needs a machine address,
// a training command, an approval record or an experiment's raw log to draw the neighborhood.
const { createHash } = require('node:crypto');
const { rentalQuote, STEP_WORDS } = require('./research');
const { lessonText } = require('./redaction');
const { clause, plain } = require('./text-cut');
const { memberReportState, memberReportNeed, pivotNeeds, splitNeeds, projectId } = require('./attention');
const { occupants, roomState } = require('./floor-office');
const { waitingSection, spelled } = require('./paper-proof');
const { floorLines, scoreOf } = require('./floor-lines');
const { floorSteps } = require('./floor-steps');
const { swarmView } = require('./swarm-view');
const intents = require('./assistant-intents');
const { projectBlock, needsBlock } = require('./district-blocks');
const deliveryEta = require('./renderer/delivery-eta');
const { roomLive, forkOf } = require('./isle-live');
const { phaseOf } = require('./live-phase');
const runLanes = require('./run-lanes');
const { lookingUp } = require('./research-evidence');
const { view: ethicsAsk } = require('./research-ethics');
const RESEARCH_NEEDS = {
  roadmap: '实验路线图等你确认', choose: '等你选下一轮方案',
  paid: '这轮训练要花钱，等你单独批准', stuck: '实验遇到了问题，等你查看', collect: '等你录入这一轮的实测数据',
};
function researchRoom(item, state, running, mending = null, ethics = null) {
  const round = state && state.rounds.at(-1);
  const kind = state && state.ask && state.ask.kind;
  const done = state?.status === 'done';
  const decisions = [...pivotNeeds(state?.pivot),...(!state?.confirmed?splitNeeds(state?.roadmap?.review):[])];
  let need = decisions[0] || (kind === 'stuck' && mending ? null : Object.hasOwn(RESEARCH_NEEDS, kind) ? { kind, words: RESEARCH_NEEDS[kind], round: round?.n ?? null, ...(kind === 'choose' && forkOf(state) ? { fork: forkOf(state) } : {}) } : null);
  // 数据从哪来、要不要伦理批件：问在路线图前头；AI 在判断的那一会儿不算等你
  if (need?.kind === 'roadmap' && ethics) {
    if (ethics.step === 'judging') need = null;
    else need = { ...need, words: ethics.step === 'source' ? '开跑前想问你：数据从哪来' : ethics.step === 'waiting' ? '等你的伦理批件' : '要不要伦理批件，等你定', ethics };
  }
  const fetching = !running && !need && lookingUp(state);
  const words = need?.words || (ethics?.step === 'judging' ? ethics.question : '') || (kind === 'stuck' && mending ? mending : fetching ? '在等要用的资料，拿到就接着做' : done ? '实验已结束' : state?.status === 'stopped' ? '实验已暂停' : round ? (round.n ? '第 ' + round.n + ' 轮' : '基线') + ' · ' + (STEP_WORDS[round.step] || '准备下一步')
    : running ? '在准备实验路线图' : '等待开始实验');
  return { id: item.id, text: item.text.slice(0, 120), words, need, ...(decisions.length > 1 ? { needs: decisions } : {}), running, done, ...(fetching ? { fetching: true } : {}) };
}

function buildingBrief({ floors, views, goal, research, document, running, researchRunning = running, officeExperts, board = null, at = 0, unavailable = false, now = Date.now(), track = null, saidOf = () => [], maxParallel = null, machineOf = null, throttled = null, adjustments = null, heldOf = () => false, troubleOf = () => null, planningOf = () => null, ethicsOf = ethicsAsk }) {
  const byId = new Map(views.map(v => [v.id, v]));
  // being mended by the app itself (trouble-desk.js): nothing waits for the person yet, only a few words of what is going on
  const mending = (id, module = null) => { const t = troubleOf(id, module); return t?.quiet ? t.head + (t.mending ? '，AI 在修' : '，我在自己再试') : null; };
  let lastActivity = at;
  const timing = [];   // when each request started and finished, for 预计交付 (renderer/delivery-eta.js)
  const levels = floors.map(f => {
    lastActivity = Math.max(lastActivity, f.doneAt || f.createdAt || 0);
    let gate = null;
    const planners = new Map();
    if (officeExperts && ['survey', 'writing', 'research'].includes(f.template)) {
      for (const order of Object.values(f.orders || {})) {
        if (order?.by?.provider) planners.set(order.request, order.by.provider);
      }
    }
    const raw = [];   // what the floor's step checklist is built from (floor-steps.js)
    const office = (room, view, record) => {
      if (!officeExperts) return [room];
      const staff = occupants(f.template, view, record, planners.get(room.id));
      if (staff.gate) gate = staff.gate;
      return [{ ...room, state: roomState(room, view), ...(staff.team.length ? { team: staff.team } : {}) }];
    };
    const rooms = f.requests.flatMap(id => {
      const v = byId.get(id);
      if (!v) return [];
      if (f.template === 'research') {
        const state = research(id);
        lastActivity = Math.max(lastActivity, state?.updatedAt || 0);
        const isRunning = researchRunning(id);
        raw.push({ id, text: v.text, research: state, running: isRunning });
        const room = researchRoom(v, state, isRunning, mending(id), state ? ethicsOf(state) : null);
        const phase = phaseOf({ template: 'research', research: state });
        const score = scoreOf(state);
        if (score) room.score = score;   // 几个方向放在一起比（floor-lines.js、研究页的对照图）
        if (f.roomMeta?.[id]?.direction) room.direction = f.roomMeta[id].direction;
        if (phase) room.phase = phase;   // 灵动岛推到手机的那几段 (live-phase.js, pushward.js)
        // a roadmap that fixed how many rounds to compare says how far along it is
        const planned = Number(state?.roadmap?.optimization?.rounds) || 0;
        const decided = (state?.rounds || []).filter(r => r.step === 'decided' && !r.ablationId).length;
        timing.push({ level: f.level, template: 'research', startedAt: state?.startedAt || state?.createdAt, doneAt: state?.doneAt,
          done: room.done, running: isRunning, need: Boolean(room.need), progress: planned > 1 ? decided / planned : null });
        return office(room, v, state);
      }
      if (f.template === 'survey' || f.template === 'writing') {
        const d = document?.(id), done = d?.status === 'done';
        lastActivity = Math.max(lastActivity, d?.updatedAt || 0);
        const sec = waitingSection(d);
        const member = memberReportState(d);
        const working = d?.status === 'running' || member === 'running';
        const fetching = Boolean(d?.status === 'waiting' && d.waitingForTicket);   // looking something up or waiting for another floor: goes on by itself, nothing here for the person
        raw.push({ id, text: v.text, document: d, running: working });
        const need = sec ? {
          kind: 'paper-proof',
          words: '论文「' + sec.title + '」有几句需要你核对放行',
          chapter: sec.title,
          identity: sec.proof.identity,
          issues: (sec.proof.results || []).filter(r => r.decision !== 'ALLOW').slice(0, 4)
            .map(r => (r.reason ? r.reason + '：' : '') + spelled(r.text, d.paper?.evidence).slice(0, 140)),
        } : d?.field?.status === 'asked' ? {
          kind: 'field-verdict',
          words: d.field.thin ? '一篇论文都没读到，「' + ({ worth: '值得做', pivot: '换个角度', drop: '不值得做' }[d.field.verdict] || '判断') + '」只是推测，证据不足，要继续吗' : '读完 ' + (d.field.read ?? d.field.papers ?? 0) + ' 篇最新论文，' + ({ worth: (d.field.critic?.agree === false ? '点评对方向有不同意见' : d.field.valueGate?.pass === false ? '选题价值评估没过' : '还缺独立点评'), pivot: '建议换个角度再做', drop: '觉得这个方向不值得做' }[d.field.verdict] || '需要你决定') + '，要继续吗',
          text: [d.field.reason, d.field.suggestion && '新角度：' + d.field.suggestion, d.field.critic?.agree === false && '点评：' + d.field.critic.note,
            d.field.valueGate?.pass === false && '价值评估：' + d.field.valueGate.reasons.join('；')].filter(Boolean).join(' ').slice(0, 400),
          verdict: d.field.verdict,
          // for one card per floor when several surveys there ask at once (attention.js mergeFieldVerdicts)
          papers: d.field.read ?? d.field.papers ?? 0,
          brief: String(d.field.suggestion || d.field.reason || '').split(/[。！？\r\n]/, 1)[0].slice(0, 120),
          // the card shows one line of each; the whole of it opens under 「看完整内容」 (pending-cards.js)
          reason: String(d.field.reason || '').slice(0, 1200),
          suggestion: String(d.field.suggestion || '').slice(0, 1200),
          ...(d.field.critic?.agree === false && d.field.critic.note ? { criticNote: String(d.field.critic.note).slice(0, 600) } : {}),
          ...(d.field.valueGate?.pass === false ? { valueNote: d.field.valueGate.reasons.join('；').slice(0, 800) } : {}),
        } : member ? memberReportNeed(member) : done && d.paper?.mockLeft ? {
          kind: 'paper-left',
          words: '论文又审了 ' + (d.paper.mockLeft.round - 1) + ' 次，还有 ' + d.paper.mockLeft.comments.length + ' 条严重意见，再改一轮还是就这样',
          text: d.paper.mockLeft.comments.map(c => c.comment).join('；').slice(0, 400),
        } : d?.status === 'waiting' && !fetching && !mending(id) ? { kind: 'stuck', words: (d.paper ? '论文' : '报告') + '停在半路了，要你点一下「继续这一步」', go: '继续这一步',
          text: '点了就从停下的地方接着做，不用准备别的' } : null;
        const summary = done ? clause(plain(lessonText(d.handoff)), 240) : '';   // links out first, then cut at a sentence end
        timing.push({ level: f.level, template: f.template, startedAt: d?.createdAt, doneAt: d?.doneAt, done, running: working, need: Boolean(need) });
        const fieldWords = d?.field?.status === 'running'
          ? (d.field.live?.step
            ? (['judge', 'collision'].includes(d.field.stage) || d.field.followupPhase ? '判断值不值得做 · ' : '读最新论文 · ') + d.field.live.step
            : ['judge', 'collision'].includes(d.field.stage) || d.field.followupPhase ? '正在判断值不值得做' : '正在读最新论文')
          : null;
        return office({ id, text: v.text.slice(0, 120), words: need?.words || (d?.status === 'waiting' && mending(id)) || (fetching && '在等要用的资料，拿到就接着做') || (done ? '已交付' : member === 'running' ? (d.deep.reason || 'Gemini 正在调研，完成后自动接着做') : fieldWords || (d?.step === 'review' ? '正在独立复核' : d ? '正在准备报告' : '等待开始')),
          need, running: working, done, summary, ...(fetching && !need ? { fetching: true } : {}), ...((ph => (ph ? { phase: ph } : {}))(phaseOf({ template: f.template, document: d }))) }, v, d);
      }
      lastActivity = Math.max(lastActivity, v.at || 0);
      raw.push({ id, text: v.text, view: v, running: running(id) });
      timing.push({ level: f.level, template: f.template || 'build', startedAt: v.startedAt, doneAt: v.finishedAt, done: v.stage === 'applied' || v.stage === 'finished' || v.stage === 'merge',
        running: running(id), need: Boolean(v.need), progress: v.total ? v.done / v.total : null });
      if (v.need?.kind === 'failed' && mending(id, v.need.module ?? null)) Object.assign(v, { need: null, words: mending(id, v.need.module ?? null) });
      return office({ id, text: v.text.slice(0, 120), words: v.words, need: v.need, running: running(id), done: v.stage === 'applied',
        ...((ph => (ph ? { phase: ph } : {}))(phaseOf({ template: f.template, view: v }))) }, v);
    });
    const state = f.state === 'done' || (rooms.length && rooms.every(r => r.done)) ? 'done' : f.state;
    rooms.forEach((r, i) => { if (raw[i]) Object.assign(raw[i], { need: r.need, done: r.done }); });
    // said to stop (held-work.js): it says so, and only a training that is let run to its end still counts as going on
    rooms.forEach((r, i) => {
      if (r.done || !heldOf(r.id)) return;
      Object.assign(r, { paused: true, words: r.running ? '跑完这次训练就停' : '已暂停，说「继续」接着做' });
      if (raw[i]) raw[i].paused = !r.running;
    });
    // stopped a moment ago and being tried again by the app itself (trouble-desk.js): neither 「在做」 nor 「还没开始」
    rooms.forEach(r => { if (!r.done && !r.need && !r.running && !r.paused && troubleOf(r.id)?.quiet) r.retrying = true; });
    // 灵动岛的微缩实况 (isle-live.js): only what is going on or waiting is drawn
    rooms.forEach((r, i) => {
      const live = raw[i] && (r.running || r.need) ? roomLive({ template: f.template, ...raw[i] }) : null;
      if (live) r.live = live;
    });
    for (const r of raw) {
      const v = byId.get(r.id);
      if (v?.swarm) r.swarm = v.swarm;   // /swarm N (swarm.js)
      if (v?.swarmScope) r.swarmScope = v.swarmScope;   // 「/swarm 3 分章」: that step only
      if (v?.tuningParts && Object.keys(v.tuningParts).length) r.tuningParts = v.tuningParts;   // 「/model 模块2 opus」: drawn on that step's line
      if (v?.swarmUsage) r.swarmUsage = v.swarmUsage;
      if (v?.swarmAdjustments) r.swarmAdjustments = v.swarmAdjustments;
      if (v?.swarmThrottled !== undefined) r.swarmThrottled = v.swarmThrottled;
      if (v?.adjustments) r.adjustments = v.adjustments;
      if (v?.throttled !== undefined) r.throttled = v.throttled;
      if (v?.tuning) r.tuning = v.tuning;   // /model /effort /plan (request-tuning.js)
      if (v?.workerSteps?.length) r.workerSteps = v.workerSteps;
      if (v?.activity?.length) r.activity = v.activity;
    }
    const steps = f.state === 'shell' ? null : floorSteps({ template: f.template, routine: f.routine, rooms: raw,
      maxParallel, machineOf, throttled, adjustments, troubleOf, ...(track ? { key: track + '\n' + f.id, now } : {}) });
    // 过程卡 (run-lanes.js): every request that has begun has one, whether done several ways at once or a step at a time. The page shows it
    // where an answer reports the request (:::steps, roles/answers.md). Of the finished ones only the last few: one folded line anyway.
    const listedOf = i => (steps?.request === rooms[i].id ? steps : floorSteps({ template: f.template, rooms: [raw[i]], maxParallel, machineOf, troubleOf, ...(track ? { key: track + '\n' + f.id + '\n' + rooms[i].id, now } : {}) }));
    // 同时做着几件：每一件都给白板（floor-lines.js），不只是在看的那一件
    const lines = f.state === 'shell' || f.template === 'ops' ? [] : floorLines({ template: f.template, rooms, raw, stepsOf: listedOf, nameOf: id => f.roomMeta?.[id]?.direction || '' });
    const recent = new Set(rooms.filter(r => r.done).slice(-6).map(r => r.id));
    rooms.forEach((r, i) => {
      const own = raw[i], v = byId.get(r.id);
      if (!own || f.state === 'shell') return;
      const listed = () => listedOf(i);
      const on = { running: Boolean(own.running), held: Boolean(heldOf(r.id)) }, d = own.document, s = own.research, planning = planningOf(r.id);
      const runs = r.done && !recent.has(r.id) ? runLanes.of(f.template, own, on) : runLanes.card(f.template, { ...own, need: r.need, done: r.done, retrying: r.retrying, fetching: r.fetching, summary: r.summary, planning, tokens: v?.spentAI?.tokens || 0,
        startedAt: d ? d.createdAt : s ? s.createdAt : v?.outlinedAt || planning?.startedAt || v?.startedAt,
        endedAt: d ? (r.done && d.doneAt) || d.updatedAt : s ? (r.done && s.doneAt) || s.updatedAt : v?.finishedAt || v?.at }, listed, on);
      if (runs.length) r.run = runLanes.speak(runs.at(-1), on.running || r.need ? saidOf(r.id) : []);
    });
    if (board) {
      rooms.forEach((room, i) => {
        const enrichedRaw = { ...raw[i], ...(room.run ? { run: room.run } : {}), ...(room.needs ? { needs: room.needs } : {}) };
        room.collaboration = board(f, enrichedRaw, byId.get(room.id), track, now, { maxParallel, machineOf, throttled, adjustments, troubleOf });
      });
    }
    let floorSwarm = steps?.swarmView ? { ...steps.swarmView, request: steps.request } : null;
    if (!floorSwarm && f.state !== 'shell') {
      const swRoom = raw.find(r => r.swarm && r.running) || raw.find(r => r.swarm && !r.done) || raw.find(r => r.swarm);
      if (swRoom) {
        const machine = f.template === 'research' && swRoom.research?.machine && typeof machineOf === 'function'
          ? machineOf(swRoom.research.machine) : null;
        const mergedAdj = [
          ...(Array.isArray(adjustments) ? adjustments : []),
          ...(Array.isArray(swRoom.swarmAdjustments) ? swRoom.swarmAdjustments : []),
          ...(Array.isArray(swRoom.adjustments) ? swRoom.adjustments : []),
        ];
        const sv = swarmView({
          template: f.template, swarm: swRoom.swarm, maxParallel, view: swRoom.view,
          workerSteps: swRoom.workerSteps || [], document: swRoom.document,
          research: swRoom.research, machine, running: swRoom.running,
          usage: swRoom.swarmUsage || null,
          throttled: swRoom.swarmThrottled ?? swRoom.throttled ?? throttled,
          adjustments: mergedAdj.length ? mergedAdj : null,
        });
        if (sv) floorSwarm = { ...sv, request: swRoom.id };
      }
    }
    return { id: f.id, level: f.level, name: f.name, template: f.template, ready: f.ready, goal: f.goal, ...(f.virtual ? { virtual: true } : {}), handoff: (f.handoff || '').slice(0, 200),
      ...(officeExperts ? { experts: officeExperts(f.requests).slice(0, 12), ...(gate ? { gate } : {}) } : {}),
      ...(f.pendingReopen ? { reopenTickets: [f.pendingReopen,...(f.reopenQueue || [])].map(t => ({ id:t.id, note:String(t.note).slice(0,160) })) } : {}), ...(steps ? { steps } : {}), ...(lines.length ? { lines } : {}), ...(floorSwarm ? { swarm: floorSwarm } : {}), ...(f.chat?.length ? { chat: f.chat.slice(-20) } : {}), ...(f.synthesisPending ? { synthesisPending: f.synthesisPending } : {}), state, rooms };
  });
  const rooms = levels.flatMap(f => f.rooms);
  const waiting = rooms.filter(r => r.need).length;
  const working = rooms.filter(r => r.running).length;
  const retrying = rooms.filter(r => r.retrying).length, fetching = rooms.filter(r => r.fetching).length;
  const complete = levels.length > 0 && levels.every(f => f.state === 'done');
  const dim = !working && !waiting && !retrying && !fetching && lastActivity > 0 && now - lastActivity > 30 * 86400000;
  return { goal: (goal || '').slice(0, 180), floors: levels, total: rooms.length, done: rooms.filter(r => r.done).length,
    waiting, working, ...(retrying ? { retrying } : {}), ...(fetching ? { fetching } : {}), complete, dim, unavailable, pace: deliveryEta.pace(timing) };
}

// The skyline needs the floor count and all live decisions. Older rooms are loaded when that floor opens.
function districtBrief(brief) {
  const { pace, ...rest } = brief;
  return { ...rest, floors: rest.floors.map(({ chat, lines, ...f }) => {
    const active = f.rooms.filter(room => room.need || room.running || room.retrying || room.fetching || room.paused);
    return { ...f, roomCount: f.rooms.length, rooms: (active.length ? active : f.rooms.slice(0, 1)) };
  }) };
}

// Did the person ask about one floor (「研究层怎么样了」「2楼卡在哪」, a floor's own name)? { asked, floor }: asked is false when no floor is
// named (the whole project is meant); floor is null when one is named but this project has none.
const FLOOR_REF = /(?:调研|写作|研究|运营|运维|开发)\s*[层楼]/;
function floorScope(text, floors) {
  const words = String(text || '');
  const asked = Boolean(words) && (floors.some(f => f.name && words.includes(f.name)) || intents.levelOf(words) || FLOOR_REF.test(words));
  return { asked: Boolean(asked), floor: asked ? intents.floorIn(words, floors) : null };
}

// The supervisor only reports what the project's own floors say. Its links lead back to that decision.
// `ask` is the person's words: naming a floor narrows the answer to that floor (every project that has one, when no project is named).
function briefAnswer(projects, named, ask = '') {
  const lines = [], waiting = [], others = [], cards = [];
  let total = 0, done = 0, working = 0, unknown = 0, scopedTo = null, anyFloor = false, asked = false;
  for (const p of projects) {
    const b = p.brief;
    if (b.unavailable) { unknown++; lines.push('「' + p.name + '」的进度暂时读不到。'); continue; }
    const sc = floorScope(ask, b.floors);
    if (sc.asked) asked = true;
    if (sc.asked && !sc.floor) { if (named) lines.push('「' + p.name + '」里还没有你说的那一层。'); continue; }
    const floors = sc.asked ? [sc.floor] : b.floors;
    if (sc.asked) { anyFloor = true; scopedTo = sc.floor.level + ' 楼 · ' + sc.floor.name; }
    cards.push(projectBlock({ ...p, id: p.id || projectId(p.folder) }, { floors: sc.asked ? [sc.floor] : null }));   // 图文汇报：这个项目（或问到的那一层）画成一张卡
    const rooms = floors.flatMap(f => f.rooms);
    const waitNow = sc.asked ? rooms.filter(r => r.need).length : b.waiting;
    total += sc.asked ? rooms.length : b.total;
    done += sc.asked ? rooms.filter(r => r.done).length : b.done;
    working += sc.asked ? rooms.filter(r => r.running).length : b.working;
    if (named && b.goal && !sc.asked) lines.push(b.goal);
    const otherCount = others.length;
    for (const f of floors) {
      const prefix = f.level + ' 楼 · ' + f.name;
      const link = { project: p.id, name: p.name, floor: f.id, floorName: prefix };
      for (const r of f.rooms.filter(r => r.need)) waiting.push({ ...link, request: r.id, text: r.text, words: r.need.words });
      if (named || (!waitNow && (f.rooms.some(r => r.running) || f.handoff))) {
        const live = f.rooms.find(r => r.running);
        const words = f.handoff || live?.words || f.rooms.find(r => r.need)?.need.words || (f.state === 'done' ? '已完成' : f.state === 'shell' ? '待开工' : f.rooms[0]?.words || '等待开始');
        if (named) lines.push(prefix + '：' + words + (f.goal && !f.handoff ? '。目标是' + f.goal : ''));
        if (!f.rooms.some(r => r.need)) others.push({ ...link, request: live?.id || null, text: '', words });
      }
    }
    if (!named && !sc.asked && !b.waiting && others.length === otherCount) {
      const f = b.floors.find(f => f.state === 'active') || b.floors.at(-1);
      others.push({ project: p.id, name: p.name, floor: f?.id || null, request: null, text: b.goal,
        words: b.complete ? '已交付' : f?.rooms[0]?.words || '待开工' });
    }
  }
  if (unknown === projects.length) return { kind: 'summary', reply: lines.join('\n'), links: [] };
  if (asked && !anyFloor) return { kind: 'summary', reply: lines.length ? lines.join('\n') : '没有找到你说的那一层。', links: [] };
  const summary = (named ? '「' + projects[0].name + '」' : projects.length + ' 个项目，') + (scopedTo ? scopedTo + ' ：' : '') + (unknown ? '已读到的 ' : '') + total + ' 条需求里已交付 ' + done + ' 条。'
    + (working ? '有 ' + working + ' 条正在做。' : '') + (waiting.length ? '有 ' + waiting.length + ' 件事等你看一眼。' : unknown ? '' : scopedTo ? '这一层目前没有要你处理的事。' : '目前没有要你处理的事。');
  const needs = needsBlock(waiting.map(w => ({ ...w, projectName: w.name, label: w.words + (w.text ? ' · ' + w.text : '') })));
  return { kind: 'summary', reply: [summary, ...lines].join('\n'), links: [...waiting, ...others], blocks: [...cards, ...(needs ? [needs] : [])] };
}
function experimentCharts(state) {
  const thresholds = state.roadmap?.thresholds || [];
  const done = state.rounds.filter(r => Array.isArray(r.verdict));
  if (!done.length) return null;
  const keys = new Set(thresholds.map(t => t.key));
  // Keep the same two curves and last four traces the desktop draws. No commands, logs or machine settings leave the computer.
  const names = [...new Set(done.flatMap(r => Object.keys(r.data?.curves || {})))].filter(k => /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,59}$/.test(k) && !k.includes('..')).slice(0, 2);
  const rounds = done.map(r => ({ n: r.n, title: r.title || '',
    verdict: r.verdict.filter(v => keys.has(v.key) && Number.isFinite(v.value)).map(({ key, value }) => ({ key, value })) }));
  for (const name of names) {
    const indexes = done.map((r, i) => r.data?.curves?.[name]?.length ? i : -1).filter(i => i >= 0).slice(-4);
    for (const i of indexes) {
      const row = rounds[i];
      row.data ??= { curves: {} };
      row.data.curves[name] = done[i].data.curves[name];
    }
  }
  const labels = require('./metric-names').curveLabels(done);
  return { thresholds: thresholds.map(({ key, label, op, target, unit }) => ({ key, label, op, target, unit })), rounds,
    curveLabels: Object.fromEntries(names.filter(k => labels[k]).map(k => [k, labels[k]])) };
}

function experimentCard(state, machine, budget) {
  const round = state.rounds.at(-1), kind = state.ask?.kind || null;
  const options = kind === 'choose' ? (round?.conclusion?.options || []).map(o => ({ title: o.title, what: o.what, ...(o.stop ? { stop: true } : {}) })) : [];
  const rental = kind === 'paid' ? rentalQuote(state, machine, budget) : null;
  const quote = rental?.words || '';
  // why a round is stuck, in the computer's words, with any file path cut to its last name (the phone never sees a path)
  const stuck = kind === 'stuck' ? String(state.ask?.words || '').replace(/(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+([^\s\\/]+)/g, '$1').slice(0, 300) : '';
  const card = { round: round?.n ?? null, title: round?.title || '', goal: state.goal, ...(stuck ? { stuck } : {}),
    conclusion: round?.conclusion?.text || '', kind, status: state.status, options, quote,
    recommended: round?.conclusion?.recommended ?? null };
  // Bind the person's answer to exactly the options or rental terms displayed, including which machine will run them.
  const terms = kind === 'paid' ? [machine, state.roadmap?.train, state.roadmap?.eval, rental?.version] : null;
  card.version = createHash('sha256').update(JSON.stringify([state.request, card, terms])).digest('hex');
  card.charts = experimentCharts(state);
  const method = require('./research-method').methodology(state);
  const scrub = value => require('./redaction').lessonText(value);
  card.methodology = { ...method, deviations: scrub(method.deviations), surprises: scrub(method.surprises),
    outcomes: method.outcomes.map(o => ({ hypothesis: scrub(o.hypothesis), status: o.status, reason: scrub(o.reason) })),
    contractIssues: method.contractIssues.map(i => ({ code: i.code, message: scrub(i.message) })),
    ...(method.ablation ? { ablation: { completed: method.ablation.completed, total: method.ablation.total, missing: method.ablation.missing } } : {}) };
  // The engine keeps transfer/approval bookkeeping separately from these public cycle records.
  if (Array.isArray(state.cycles)) card.cycles = state.cycles;
  if (state.pivot) card.pivot = state.pivot;
  if (round?.step === 'run' && round?.run?.live && state.status !== 'done') {
    const { latest, series, alert, updatedAt } = round.run.live;
    card.live = { phase: round.run.phase || '训练', latest: latest || {}, series: series || {}, alert: alert || null, updatedAt: updatedAt || null };
  }
  return card;
}
function answerExperiment(engine, folder, request, version, option) {
  const state = engine.get(request);
  if (!state || state.folder !== folder) throw new Error('这个项目里找不到这轮实验');
  const card = experimentCard(state, state.machine && engine.machineStore.get(state.machine), engine.budget);
  if (version !== card.version) throw new Error('实验已更新，请看一下最新的一轮');
  if (option === 'end' || (card.kind === 'choose' && Number.isInteger(option) && card.options[option]?.stop)) {
    return engine.end(request);
  }
  if (option === 'pay' && card.kind === 'paid' && card.quote) engine.approveRun(request, rentalQuote(state, engine.machineStore.get(state.machine), engine.budget).version);
  else if (card.kind === 'choose' && Number.isInteger(option) && card.options[option]) engine.choose(request, option);
  // the person's own idea for the next round, as the computer's 「按我说的试」
  else if (card.kind === 'choose' && typeof option?.own === 'string' && option.own.trim()) engine.choose(request, { title: '你的方案', what: option.own.trim() });
  // stuck: run the step again, with what the person added (the computer's 「再试一次」/「带着补充再试」; no files from a phone)
  else if (card.kind === 'stuck' && typeof option?.retry === 'string') {
    const pending = engine.retry(request, option.retry.trim() ? { note: option.retry.trim() } : null);
    if (pending?.then) return pending.then(() => engine.resume(request));
  }
  else throw new Error('这轮实验现在没有这个选项');
  engine.resume(request);
}
module.exports = { buildingBrief, districtBrief, briefAnswer, floorScope, experimentCard, answerExperiment };
