'use strict';

// Extra detail for the desktop board only. No logs, prompts, commands, approval details or raw measurements.
const { floorSteps } = require('./floor-steps');
const { results } = require('./research-feedback');
const { documentOperations } = require('./document-operations');
const { jobFor } = require('./floor-office');
const { clause, headline } = require('./text-cut');
const { scrubText, privateFile } = require('./redaction');
const { hidePaths } = require('./stop-reasons');
const { claimLinks, evidenceIndex } = require('./claim-links');
const { wordOf: toolWord } = require('./tool-words');
const { STEP_WORDS } = require('./research');
const { measured } = require('./research-fork');
const { primaryMetric } = require('./research-report');

const HOME_PATH_RE = /~\/[^\s"'`<>()（）]+/g;
const ABS_SYS_PATH_RE = /(?:\bfile:\/\/\/?|(?<![\w/])\/(?:Users|home|root|private|mnt|Volumes|tmp|var|etc|opt|srv|media|workspace|scratch|data)\/|[A-Za-z]:\\)[^\s"'`<>()（）]+/gi;
// A name, then ':' or '=', then a value written in letters and digits. Only talking about tokens or passwords (「每个 token 的成本」「密码重置」「token = 4096」) hides nothing.
const INLINE_SECRET_RE = /(?:(?:password|passwd|pwd|密码)\s*[:=：]\s*["']?|(?:token|api[_-]?key|access[_-]?key|secret)\s*[:=：]\s*["']?(?![\d.,]+(?![\w-])))[!-~]{4,}|\bbearer\s+[\w.~+/-]{16,}/gi;
const REMOTE_HOST_RE = /\b(?:[\w.-]+@)?(?:[a-z0-9-]+\.)+(?:local|internal|lan|corp|autodl\.com|seetacloud\.com)\b(?::\d+)?/gi;

const MAX_LANES = 7;   // the main line and the six a /swarm 6 may open
const MAX_STREAM = 40;

function makeScrubber(forbid = []) {
  const literals = [...new Set(forbid.filter(v => typeof v === 'string' && v.trim().length >= 3).map(v => v.trim()))]
    .sort((a, b) => b.length - a.length);
  const forbidRe = literals.length
    ? new RegExp(literals.map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|'), 'gi')
    : null;
  return function scrub(value, max = 160) {
    if (value == null) return '';
    let s = String(value);
    if (!s.trim()) return '';
    if (forbidRe) s = s.replace(forbidRe, '[已隐藏]');
    s = s.replace(HOME_PATH_RE, match => {
      const base = match.split('/').filter(Boolean).at(-1) || '';
      return base && !privateFile(base) ? base : '[本地路径]';
    });
    s = s.replace(ABS_SYS_PATH_RE, match => {
      const clean = match.replace(/^file:\/\//i, '').replace(/\\/g, '/');
      const base = clean.split('/').filter(Boolean).at(-1) || '';
      return base && !privateFile(base) ? base : '[本地路径]';
    });
    s = hidePaths(s);
    s = s.replace(REMOTE_HOST_RE, '[远程主机]');
    s = s.replace(INLINE_SECRET_RE, '[已隐藏]');
    const clean = scrubText(s);
    s = (clean ? clean.text : '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const chars = Array.from(s);
    return chars.length > max ? chars.slice(0, Math.max(1, max - 1)).join('') + '…' : s;
  };
}

function safeFilePath(entry, forbid = []) {
  const rawPath = typeof entry === 'string' ? entry : entry?.path;
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const norm = rawPath.trim().replace(/\\/g, '/');
  const lowered = norm.toLowerCase();
  for (const term of forbid) {
    if (typeof term === 'string' && term.trim().length >= 3 && lowered.includes(term.trim().toLowerCase())) return null;
  }
  const hasAbsPrefix = /^(?:file:\/|\/|~\/|[a-z]:\/|\/\/)/i.test(norm)
    || /^(?:users|home|desktop|documents|downloads|onedrive|桌面|文档|下载)\//i.test(norm)
    || norm.split('/').includes('..');
  let out = hasAbsPrefix ? (norm.replace(/^file:\/+/i, '').split('/').filter(Boolean).at(-1) || '') : norm;
  if (!out || privateFile(out) || out.split('/').some(seg => privateFile(seg))) return null;
  const res = scrubText(out);
  if (!res || res.redactions.length) return null;
  out = res.text.trim().slice(0, 80);
  if (!out) return null;
  const item = { path: out };
  if (entry && typeof entry === 'object') {
    if (Number.isFinite(entry.added)) item.added = Math.max(0, Math.round(entry.added));
    if (Number.isFinite(entry.removed)) item.removed = Math.max(0, Math.round(entry.removed));
  }
  return item;
}

function collectForbid(s, machine) {
  return [
    s?.roadmap?.train,
    s?.roadmap?.eval,
    s?.roadmap?.compliance?.ethics?.approvalNumber,
    machine?.host,   // not its name: a machine called 「GPU」 would blank that word everywhere
    ...(Array.isArray(s?.evidenceReview?.questions) ? s.evidenceReview.questions : []),
  ].filter(v => typeof v === 'string' && v.trim().length >= 3);
}
const { lookingUp } = require('./research-evidence');

function checks(s, d) {
  const items = [];
  const add = (name, detail, warn = false) => items.push({ name, detail, warn });
  if (d?.framing) add('选题框架', ({ completed: '已记录', skipped: '已跳过' })[d.framing.status] || '草稿');
  if (d?.field) {
    const f = d.field;
    if (f.offline) add('文献', '离线，未检索', true);
    else if (f.read != null) add('文献', '已读 ' + f.read + ' 篇' + (f.fulltext != null ? '，其中全文 ' + f.fulltext + ' 篇' : ''), !f.read);
    if (f.critic?.agree === false) add('方向', '点评有异议，查看调研结论', true);
  }
  if (d?.paper?.sections?.length) {
    const chapters = d.paper.sections;
    const n = chapters.filter(c => c.proofIdentity).length;
    add('正文核查', n + ' / ' + chapters.length + ' 章有核查记录');
    for (const c of chapters) if (!c.proofIdentity && ['REVIEW', 'BLOCK'].includes(c.proof?.decision))
      add(c.title, c.proof.decision === 'BLOCK' ? '证据不足，需修订' : '待人工核对', true);
  }
  if (!s?.roadmap) return items;
  const audit = s.designAudit || {}, pre = s.preregistration;
  if (s.roadmap.compliance) {
    try {
      const gate = require('./research-compliance').validateCompliance(s.roadmap.compliance);
      if (gate.needsApproval) add('伦理审批', gate.ok ? '已登记正式批件' : '开跑前需补齐正式批件', !gate.ok);
      if (gate.licenseWarnings.length) add('许可', gate.licenseWarnings.length + ' 项需核对再分发或商用条件', true);
    } catch { add('立项合规', '声明不完整，需核对', true); }
  }
  const power = audit.power;
  add('样本量与功效', power?.status === 'completed' ? (power.source === 'ai' ? 'AI 已估算，需核对假设' : '已计算')
    : power?.status === 'skipped' ? '已跳过' : '未记录，按研究设计判断是否需要');
  const mock = audit.mockReview?.status;
  add('立项预审', ({ completed: '有预审记录', skipped: '已跳过', unavailable: '未完成，可在研究页重试' })[mock] || '暂无记录', mock === 'unavailable');
  const timing = pre?.timing;
  add('预注册草稿', timing === 'before-recorded-outcomes' ? '结果前已冻结在本机' :
    timing === 'outcomes-already-available' ? '已有结果后才保存' :
    audit.preregistration?.status === 'skipped' ? '已跳过' : audit.preregistration?.status === 'unavailable' ? '自动冻结失败' : '暂无时间记录',
    Boolean(s.confirmed && timing !== 'before-recorded-outcomes'));
  const r = s.rounds?.at(-1);
  if (r?.data) {
    if (s.roadmap.collection !== 'manual') {
      const status = r.data.splits?.status;
      add('本轮数据划分', ({ overlap: '报告的清单有重叠', disjoint: '报告的清单未发现重叠', incomplete: '清单不全' })[status] || '未提供清单，无法核对', status !== 'disjoint');
    }
    if (r.data.controls?.ok === false) add('本轮对照', '未通过，不能用作有效证据', true);
    if (Number.isInteger(r.sameAs)) add('重复测量', '与第 ' + r.sameAs + ' 轮相同，不能算独立复现', true);
    const hypotheses = r.method?.design?.hypotheses || [];
    if (r.conclusion && hypotheses.length) {
      const answered = new Set((r.conclusion.outcomes || []).map(o => o.hypothesis));
      const missing = hypotheses.filter(h => !answered.has(h.id)).length;
      add('事前假设', missing ? missing + ' / ' + hypotheses.length + ' 条还没有对应解释' : '每条都有对应解释', missing > 0);
    }
    if (r.critique) add('结论复核', r.critique.verdict === 'ok' ? '通过' : '需修改', r.critique.verdict !== 'ok');
  }
  if (s.status === 'done') add('复现快照', s.repro?.sha256 ? '已保存，导出后可验算' : '暂无记录', !s.repro?.sha256);
  return items;
}

// 联网检索之后走到哪一步（documents.js 的 field.stage）：几路都交回了才核验去重，再读原文、判断、查有没有人做过。
// 还在搜就是等汇总；软件重开、你说过停下，都不能画成还在跑。
const AFTER = ['find', 'read', 'judge', 'collision'];
function gathering(d) {
  const f = d?.field || d?.fieldStopped;
  if (!f?.searchTeam?.length) return {};
  const live = Boolean(d.field) && f.status === 'running' && (!d.status || d.status === 'running');
  const ended = !d.field || ['running', 'stopped'].includes(f.status) ? 'cancelled' : f.status === 'failed' ? 'failed' : f.status === 'asked' ? 'wait' : 'done';
  const search = f.searchTeam.map(b => (b.status === 'working' && !live ? { ...b, status: ended === 'cancelled' ? 'cancelled' : 'failed' } : b));
  const over = ['done', 'wait'].includes(ended) && !live;
  const stage = over ? null : AFTER.includes(f.stage) ? f.stage : 'find';
  const status = !live ? ended : stage === 'find' && search.some(b => b.status === 'working') ? 'waiting' : 'working';
  return { search, gather: { status, stage, at: over ? AFTER.length : AFTER.indexOf(stage),
    ...(Number.isFinite(f.read) ? { read: f.read } : {}), ...(Number.isFinite(f.total) ? { total: f.total } : {}) } };
}

function callLane(a) {
  if (Number.isInteger(a?.module)) return 'module:' + a.module;
  const modPart = /^module:(\d+)/.exec(a?.part || '');
  if (modPart) return 'module:' + Number(modPart[1]);
  const chapPart = /^chapter:(\d+)/.exec(a?.part || '') || /^(\d+)-(review|draft|split)/.exec(a?.step || '');
  if (chapPart) return 'chapter:' + Number(chapPart[1]);
  const fork = /-r(\d+)c(\d+)$/.exec(a?.request || '');
  if (fork) return 'fork:r' + Number(fork[1]) + 'c' + Number(fork[2]);
  if (Number.isInteger(a?.seat)) return a.seat === -1 ? 'editor' : 'seat:' + a.seat;
  if ((a?.step === 'search' || a?.kind === 'search') && a?.provider) {
    return 'search:' + String(a.provider).toLowerCase().replace(/[^a-z0-9_-]/g, '');
  }
  return 'main';
}

function historyLane(row) {
  if (typeof row?.lane === 'string' && row.lane) return row.lane;
  const name = String(row?.name || '');
  const fork = /第\s*(\d+)\s*轮\s*·\s*分支\s*(\d+)/.exec(name);
  if (fork) return 'fork:r' + Number(fork[1]) + 'c' + Math.max(0, Number(fork[2]) - 1);
  const mod = /模块\s*(\d+)/.exec(name);
  if (mod) return 'module:' + Math.max(0, Number(mod[1]) - 1);
  const chap = /第\s*(\d+)\s*章/.exec(name);
  if (chap) return 'chapter:' + Math.max(0, Number(chap[1]) - 1);
  const seed = /种子\s*(\d+)/.exec(name);
  if (seed) return 'seed:' + Number(seed[1]);
  if (name.includes('责编')) return 'editor';
  const seat = /席位\s*(\d+)/.exec(name);
  if (seat) return 'seat:' + Math.max(0, Number(seat[1]) - 1);
  if (row?.machine) return 'seed:0';
  return 'main';
}

function runLaneKey(l, roundNo) {
  const id = String(l?.id || '');
  let m;
  if ((m = /^m(\d+)$/.exec(id))) return 'module:' + Number(m[1]);
  if ((m = /^c(\d+)$/.exec(id))) return 'chapter:' + Number(m[1]);
  if ((m = /^k(\d+)$/.exec(id))) return 'fork:r' + (Number.isInteger(roundNo) ? roundNo : 0) + 'c' + Number(m[1]);
  if ((m = /^n(\d+)$/.exec(id))) return 'seed:' + Number(m[1]);
  if ((m = /^ai:(.+)$/.exec(id))) return 'search:' + m[1].toLowerCase().replace(/\s+/g, '-');
  if (['papers', 'sites', 'read'].includes(id)) return 'search:' + id;
  return 'main';
}

function swarmLaneKey(l, roundNo) {
  const id = String(l?.id || '');
  let m;
  if ((m = /^(?:module|mod):(\d+)/.exec(id)) || (m = /^m(\d+)$/.exec(id))) return 'module:' + Number(m[1]);
  if ((m = /^(?:chapter|chap):(\d+)/.exec(id)) || (m = /^c(\d+)$/.exec(id))) return 'chapter:' + Number(m[1]);
  if ((m = /^fork:r(\d+)c(\d+)$/.exec(id))) return id;
  if ((m = /^fork:(\d+)$/.exec(id))) return 'fork:r' + (Number.isInteger(roundNo) ? roundNo : 0) + 'c' + Number(m[1]);
  if ((m = /^seed:(\d+)$/.exec(id))) return 'seed:' + Number(m[1]);
  return 'main';
}

function normalizeStatus(st) {
  if (st === 'working' || st === 'busy' || st === 'doing' || st === 'running') return 'working';
  if (st === 'failed' || st === 'stuck' || st === 'bad' || st === 'cancelled' || st === 'dropped') return 'failed';
  if (st === 'wait' || st === 'waiting' || st === 'ask' || st === 'asked' || st === 'accepting') return 'wait';
  if (st === 'done' || st === 'returned' || st === 'ok') return 'done';
  return 'queued';
}

function stableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function assignColorSlots(parallelLanes) {
  const taken = new Set();
  const slotOf = new Map();
  const sorted = [...parallelLanes].sort((a, b) => a.id.localeCompare(b.id));
  for (const lane of sorted) {
    let slot = (stableHash(lane.id) % 5) + 1;
    for (let i = 0; i < 5 && taken.has(slot); i++) slot = (slot % 5) + 1;
    taken.add(slot);
    slotOf.set(lane.id, slot);
  }
  return slotOf;
}

function laneKindOf(id) {
  if (id === 'main') return 'main';
  if (id.startsWith('module:')) return 'module';
  if (id.startsWith('chapter:')) return 'chapter';
  if (id.startsWith('fork:')) return 'fork';
  if (id.startsWith('seat:') || id === 'editor') return 'review';
  if (id.startsWith('search:')) return 'search';
  if (id.startsWith('seed:')) return 'seed';
  if (id.startsWith('ticket:')) return 'ticket';
  return 'main';
}

function defaultLaneLabel(id) {
  let m;
  if (id === 'main') return '主线';
  if (id === 'editor') return '责编';
  if ((m = /^module:(\d+)$/.exec(id))) return '模块 ' + (Number(m[1]) + 1);
  if ((m = /^chapter:(\d+)$/.exec(id))) return '第 ' + (Number(m[1]) + 1) + ' 章';
  if ((m = /^fork:r(\d+)c(\d+)$/.exec(id))) return '第 ' + m[1] + ' 轮 · 方案 ' + (Number(m[2]) + 1);
  if ((m = /^seat:(\d+)$/.exec(id))) return '审稿 ' + (Number(m[1]) + 1);
  if ((m = /^seed:(\d+)$/.exec(id))) return '种子 ' + m[1];
  if (id === 'search:papers') return '查论文库';
  if (id === 'search:sites') return '查网站';
  if (id === 'search:read') return '读论文';
  if ((m = /^search:(.+)$/.exec(id))) return '检索 · ' + m[1];
  if (id.startsWith('ticket:')) return '跨层递单';
  return '主线';
}

const effortField = effort => (typeof effort === 'string' && effort.trim() ? { effort: effort.slice(0, 24) } : {});
const actorOf = a => (a?.provider ? { provider: a.provider, ...(a.model ? { model: a.model } : {}), ...effortField(a.effort) } : null);

// Where one of several lanes is, as the steps its own record can show: { name, state: 'done' | 'doing' | 'todo' | 'failed' }.
const walkTo = (names, at, now) => names.map((name, i) => ({ name, state: i < at ? 'done' : i === at ? now : 'todo' }));
const FORK_STAGES = ['change', 'review', 'run', 'analyze', 'critique'];
function forkSteps(c, status) {
  const names = FORK_STAGES.map(k => STEP_WORDS[k]);
  if (c.done) return walkTo(names, names.length);
  // a branch that stopped keeps the step it stopped at (research-fork.js snapshot), else the last one it was seen to begin
  const at = Math.max(FORK_STAGES.indexOf(c.step), c.step && c.step !== 'stuck' ? -1 : FORK_STAGES.indexOf(c.log?.at(-1)?.step));
  return at < 0 ? walkTo(names, 0, 'todo') : walkTo(names, at, status === 'failed' ? 'failed' : status === 'working' ? 'doing' : 'todo');
}
function moduleSteps(m, call) {
  const names = ['写代码', '复核', '验收'];
  if (m.state === 'done') return walkTo(names, 3);
  if (m.state === 'accepting') return walkTo(names, 2, 'doing');
  if (m.state === 'failed') return walkTo(names, m.log?.at(-1)?.kind === 'review' ? 1 : 0, 'failed');
  return walkTo(names, m.state === 'reviewing' ? 1 : 0, call ? 'doing' : 'todo');
}
function chapterSteps(c, status) {
  const names = ['起草', '核稿'];
  if (status === 'done') return walkTo(names, 2);
  if (status === 'working') return walkTo(names, c.runInfo?.phase === 'review' ? 1 : 0, 'doing');
  if (status === 'failed' || status === 'wait') return walkTo(names, 1, status === 'failed' ? 'failed' : 'doing');
  return walkTo(names, c.body ? 1 : 0, 'todo');
}
// Who checks it, when that was written down
const checkerOf = (run, verdict) => (run?.provider ? { provider: run.provider, ...(run.model ? { model: run.model } : {}), ...effortField(run.effort), ...(verdict ? { verdict } : {}) } : null);
const LANE_FACTS = ['step', 'steps', 'summary', 'action', 'metric', 'chosen', 'best', 'factor', 'checker'];

function buildLanes({ raw, view, s, d, r, plan, calls, review, search, tickets, history, workingCount, waiting, waitingSlot, scrub }) {
  const byId = new Map();
  const STATUS_RANK = { working: 5, failed: 4, wait: 3, queued: 2, done: 1 };
  const roundNo = r?.n ?? 0;
  const metric = s ? primaryMetric(s) : null;

  const touch = (id, patch = {}, live = false) => {
    if (!id || id === 'main') return;
    const prev = byId.get(id) || {
      id,
      label: defaultLaneLabel(id),
      kind: laneKindOf(id),
      status: 'queued',
      lastAt: 0,
      hasPending: false,
    };
    if (patch.label) prev.label = scrub(patch.label, 28) || prev.label;
    if ((patch.provider && prev.provider && patch.provider !== prev.provider) || (patch.model && prev.model && patch.model !== prev.model)) delete prev.effort;
    if (patch.provider) prev.provider = patch.provider;
    if (patch.model) prev.model = patch.model;
    Object.assign(prev, effortField(patch.effort));
    for (const k of LANE_FACTS) if (patch[k]) prev[k] = typeof patch[k] === 'string' ? scrub(patch[k], 120) : patch[k];
    if (patch.canDrop) {
      prev.canDrop = true;
      if (patch.dropKey) prev.dropKey = patch.dropKey;
    }
    if (patch.hasPending) prev.hasPending = true;
    if (Number.isFinite(patch.lastAt) && patch.lastAt > prev.lastAt) prev.lastAt = patch.lastAt;
    if (patch.status) {
      const next = normalizeStatus(patch.status);
      // Live authoritative sources override historical status; otherwise higher priority wins.
      if (live) {
        if (!prev._live || (STATUS_RANK[next] || 0) >= (STATUS_RANK[prev.status] || 0)) {
          prev.status = next;
          prev._live = true;
        }
      } else if (!prev._live && (STATUS_RANK[next] || 0) > (STATUS_RANK[prev.status] || 0)) {
        prev.status = next;
      }
    }
    byId.set(id, prev);
  };

  // Historical lanes first (lowest authority)
  for (const h of history || []) {
    const lid = historyLane(h);
    if (lid === 'main') continue;
    touch(lid, {
      provider: h.provider || undefined,
      model: h.model || undefined,
      effort: h.effort,
      status: h.status,
      lastAt: h.end || h.start || h.queued || 0,
    }, false);
  }

  // Structural/current sources (live authority)
  if (Array.isArray(view?.modules) && view.modules.length > 1) {
    for (const m of view.modules) {
      touch('module:' + m.index, {
        label: m.name || ('模块 ' + (m.index + 1)),
        provider: m.writer || undefined,
        model: m.write_run?.model || undefined,
        effort: m.write_run?.effort,
        status: m.state === 'done' ? 'done' : m.state === 'failed' ? 'failed' : m.state === 'accepting' ? 'wait' : m.state === 'reviewing' ? 'working' : 'queued',
        steps: moduleSteps(m, calls.some(c => c.lane === 'module:' + m.index)),
        summary: m.wrote || m.what,
        checker: checkerOf(m.check_run || { provider: m.reviewer }, { ok: '通过', changes: '退回修改' }[m.checked?.outcome]),
      }, true);
    }
  }
  if (Array.isArray(d?.paper?.sections) && d.paper.sections.length > 1) {
    const activeSet = new Set(Array.isArray(d.paper.active) && raw.running ? d.paper.active : []);
    for (const [i, c] of d.paper.sections.entries()) {
      const st = activeSet.has(i) ? 'working' : (c.proofIdentity || d.status === 'done') ? 'done'
        : c.proof?.decision === 'REVIEW' ? 'wait' : c.proof?.decision === 'BLOCK' ? 'failed' : 'queued';
      touch('chapter:' + i, {
        label: c.title || ('第 ' + (i + 1) + ' 章'),
        provider: c.runInfo?.provider || c.reviewer || c.author || undefined,
        model: c.runInfo?.model || c.checkerModel || c.authorModel || undefined,
        effort: c.runInfo?.effort || c.effort,
        status: st,
        steps: chapterSteps(c, st),
        checker: checkerOf({ provider: c.reviewer || c.checker, model: c.checkerModel }, { ALLOW: '通过', REVIEW: '待人工核对', BLOCK: '证据不足' }[c.proof?.decision]),
      }, true);
    }
  }
  if (Array.isArray(r?.fork?.children) && r.fork.children.length > 1) {
    for (const [i, c] of r.fork.children.entries()) {
      const st = c.failed ? 'failed' : c.done ? 'done' : c.queued || r.step === 'fork' && !raw.running ? 'queued' : r.step === 'fork' ? 'working' : 'done';
      touch('fork:r' + roundNo + 'c' + i, {
        label: c.title || ('方案 ' + (i + 1)),
        provider: c.provider || c.who || undefined,
        model: c.model || undefined,
        effort: c.effort,
        status: st,
        lastAt: c.endedAt || c.log?.at(-1)?.at || 0,
        step: c.step,
        steps: forkSteps(c, st),
        summary: c.change?.summary || c.plan?.what,
        metric: measured(c, metric),
        chosen: Boolean(c.chosen), best: Boolean(c.best), factor: c.factor,
        checker: ['review', 'critique'].includes(c.step) && st === 'working' ? checkerOf(c) : null,
      }, true);
    }
  }
  if (Array.isArray(r?.run?.batch) && r.run.batch.length > 1) {
    for (const [i, it] of r.run.batch.entries()) {
      const seedKey = 'seed:' + (Number.isInteger(it.seed) ? it.seed : i);
      const st = it.failed ? 'failed' : (it.data || it.ok) ? 'done' : (it.job || (it.startedAt != null && s?.status === 'running')) ? 'working' : 'queued';
      touch(seedKey, {
        label: '种子 ' + (Number.isInteger(it.seed) ? it.seed : i),
        status: st,
        lastAt: it.endedAt || it.startedAt || 0,
        metric: measured({ metrics: it.data?.metrics }, metric),
      }, true);
    }
  }
  if (Array.isArray(search) && search.length) {
    const liveSearch = Boolean(d?.field) && d.field.status === 'running' && (!d.status || d.status === 'running');
    for (const b of search) {
      const rawName = String(b.name || b.provider || '').trim();
      if (!rawName) continue;
      const lid = 'search:' + rawName.toLowerCase().replace(/\s+/g, '-');
      const busy = liveSearch && b.status === 'working';
      touch(lid, {
        label: b.angle || b.name || b.provider,
        provider: b.provider || undefined,
        effort: b.effort,
        status: b.status,
        canDrop: busy,
        dropKey: busy ? 'ai:' + rawName : undefined,
        lastAt: b.startedAt ? b.startedAt + (b.elapsed || 0) : 0,
        model: b.model || undefined,
        summary: Number.isFinite(b.count) ? '交回 ' + b.count + ' 条线索' : b.queries?.join('、'),
      }, true);
    }
  }
  if (review?.branches?.length) {
    for (const [i, b] of review.branches.entries()) {
      touch('seat:' + i, {
        label: b.name || ('审稿 ' + (i + 1)),
        provider: b.provider || undefined,
        model: b.model || undefined,
        effort: b.effort,
        status: b.status,
        summary: b.summary || (Number.isFinite(b.count) ? '提了 ' + b.count + ' 条意见' : b.focus),
      }, true);
    }
    if (review.editor) {
      touch('editor', {
        label: '责编',
        provider: review.editor.provider || undefined,
        model: review.editor.model || undefined,
        effort: review.editor.effort,
        status: review.editor.status,
      }, true);
    }
  }
  if (raw.run && !raw.run.serial && Array.isArray(raw.run.lanes)) {
    for (const l of raw.run.lanes) {
      const lid = runLaneKey(l, roundNo);
      if (lid === 'main') continue;
      touch(lid, {
        label: l.title,
        provider: l.ai || undefined,
        effort: l.effort,
        status: l.state,
        canDrop: Boolean(l.canDrop && l.state === 'busy'),
        dropKey: l.canDrop && l.state === 'busy' ? l.id : undefined,
        lastAt: l.endedAt || l.startedAt || 0,
      }, true);
    }
  }
  if (Array.isArray(plan?.swarmView?.lanes)) {
    for (const l of plan.swarmView.lanes) {
      const lid = swarmLaneKey(l, roundNo);
      if (lid === 'main') continue;
      // The swarm view's effort is a display label and may come from the model or difficulty.
      touch(lid, {
        label: l.title || l.label,
        provider: l.provider || undefined,
        model: l.model || undefined,
        status: l.state,
      }, true);
    }
  }
  for (const c of calls) {
    if (c.lane && c.lane !== 'main') {
      touch(c.lane, {
        provider: c.provider || undefined,
        model: c.model || undefined,
        effort: c.effort,
        action: c.liveAction,
        status: 'working',
        lastAt: c.updatedAt || c.startedAt || 0,
      }, true);
    }
  }
  for (const t of tickets) {
    if (t?.id && t.needsUser) touch('ticket:' + t.id, { status: 'wait', hasPending: true, lastAt: t.at || 0 }, true);
  }

  // Pick the parallel lanes to show: working > pending/wait/failed > queued > done; what is there now before what only the history knows
  const candidates = [...byId.values()].sort((a, b) => {
    const score = x => (x.status === 'working' ? 50 : x.hasPending ? 40 : x.status === 'failed' ? 35 : x.status === 'wait' ? 30 : x.status === 'queued' ? 20 : 10);
    if (score(b) !== score(a)) return score(b) - score(a);
    if (Boolean(b._live) !== Boolean(a._live)) return b._live ? 1 : -1;
    if (b.lastAt !== a.lastAt) return b.lastAt - a.lastAt;
    return a.id.localeCompare(b.id);
  }).slice(0, MAX_LANES - 1);

  const slotOf = assignColorSlots(candidates);
  const parallelOut = candidates.map(l => ({
    id: l.id,
    label: l.label,
    kind: l.kind,
    ...(l.provider ? { provider: l.provider } : {}),
    ...(l.model ? { model: l.model } : {}),
    ...effortField(l.effort),
    status: l.status,
    colorSlot: slotOf.get(l.id),
    ...Object.fromEntries(LANE_FACTS.filter(k => l[k]).map(k => [k, l[k]])),
    ...(l._live ? {} : { past: true }),   // of an earlier round or run: nothing the task keeps now names it
    ...(l.canDrop ? { canDrop: true, ...(l.dropKey ? { dropKey: l.dropKey } : {}) } : {}),
  }));

  // Compute 'main' trunk status
  const mainCall = calls.find(c => c.lane === 'main');
  const need = (raw.needs?.length ? raw.needs : [raw.need]).find(n => n && !Number.isInteger(n.module));
  const anyParallelWorking = parallelOut.some(l => l.status === 'working');
  const mainStatus = mainCall || (workingCount > 0 && !anyParallelWorking) ? 'working'
    : ['failed', 'stuck'].includes(need?.kind) ? 'failed'
    : need || waiting || waitingSlot ? 'wait'
    : raw.done || (plan?.steps?.length && plan.steps.every(st => st.state === 'done')) ? 'done'
    : 'queued';

  const mainLane = {
    id: 'main',
    label: '主线',
    kind: 'main',
    ...(mainCall?.provider ? { provider: mainCall.provider } : {}),
    ...(mainCall?.model ? { model: mainCall.model } : {}),
    ...effortField(mainCall?.effort),
    status: mainStatus,
    colorSlot: 0,
  };

  return [mainLane, ...parallelOut];
}

function computeWorkingCount({ raw, s, d, r, calls, search, review, plan, context }) {
  if (raw.paused && !raw.running) return 0;
  const workingLanes = new Set();
  const callsByLane = new Map();
  const roundNo = r?.n ?? 0;

  for (const c of calls) {
    const lane = c.lane || 'main';
    workingLanes.add(lane);
    callsByLane.set(lane, (callsByLane.get(lane) || 0) + 1);
  }
  const liveSearch = Boolean(d?.field) && d.field.status === 'running' && (!d.status || d.status === 'running');
  if (liveSearch && Array.isArray(search)) {
    for (const [i, b] of search.entries()) {
      if (b.status === 'working') {
        const key = String(b.name || b.provider || i).toLowerCase().replace(/\s+/g, '-');
        workingLanes.add('search:' + key);
      }
    }
  }
  if (review?.branches?.length) {
    for (const [i, b] of review.branches.entries()) {
      if (b.status === 'working') workingLanes.add('seat:' + i);
    }
    if (review.editor?.status === 'working') workingLanes.add('editor');
  }
  if (raw.run && Array.isArray(raw.run.lanes)) {
    for (const l of raw.run.lanes) {
      if (l.state !== 'busy') continue;
      if (raw.run.serial && workingLanes.size > 0) continue;
      workingLanes.add(runLaneKey(l, roundNo));
    }
  }
  if (Array.isArray(plan?.swarmView?.lanes)) {
    for (const l of plan.swarmView.lanes) {
      if (l.state === 'doing') workingLanes.add(swarmLaneKey(l, roundNo));
    }
  }
  // Running training slots (multi-seed or single GPU slot)
  const runActive = Boolean(s?.status === 'running' && r?.step === 'run' && r.run && !r.run.endedAt && !r.run.stopped);
  if (runActive && Array.isArray(r.run.batch) && r.run.batch.length) {
    let added = 0;
    for (const [idx, it] of r.run.batch.entries()) {
      if (!it.failed && !it.data && !it.ok && (it.job || it.startedAt != null)) {
        workingLanes.add('seed:' + (Number.isInteger(it.seed) ? it.seed : idx));
        added++;
      }
    }
    if (!added) workingLanes.add('seed:0');
  } else if (runActive || context?.hasRunningSlot || raw.slot) {
    workingLanes.add('seed:0');
  }

  let total = 0;
  for (const lane of workingLanes) {
    total += Math.max(1, callsByLane.get(lane) || 0);
  }
  if (total === 0 && raw.running && !raw.done && !raw.paused) return 1;
  return total;
}

function summarizeTools(actions) {
  if (!Array.isArray(actions) || !actions.length) return [];
  const counts = new Map();
  for (const a of actions) {
    if (!a?.name) continue;
    const label = toolWord(a.name);
    counts.set(label, (counts.get(label) || 0) + (Number(a.count) || 1));
  }
  return [...counts.entries()].slice(0, 6).map(([label, count]) => ({ label, count }));
}

function formatScores(scores) {
  if (!scores || typeof scores !== 'object') return [];
  const list = Array.isArray(scores) ? scores : Object.entries(scores).map(([k, v]) => ({ label: k, value: v }));
  return list.slice(0, 4).map(item => {
    const label = String(item.label || item.name || item.key || '').slice(0, 20);
    const val = item.score ?? item.value;
    if (!label || val == null) return null;
    const num = Number(val);
    return {
      label,
      value: Number.isFinite(num) ? String(num) : String(val).slice(0, 20),
      tone: Number.isFinite(num) ? (num >= 4 ? 'ok' : num >= 3 ? 'warn' : 'bad') : undefined,
    };
  }).filter(Boolean);
}

function buildStream({ raw, view, d, r, plan, calls, review, search, order, debate, tickets, history, laneSet, now, scrub, forbid }) {
  const events = [];
  const seen = new Set();
  const roundNo = r?.n ?? 0;
  const resolveLane = lane => (lane && laneSet.has(lane) ? lane : 'main');
  const push = ev => {
    if (!ev || !ev.id || seen.has(ev.id)) return;
    seen.add(ev.id);
    ev.lane = resolveLane(ev.lane);
    events.push(ev);
  };

  // Track working (lane, provider) pairs and machine training lanes already represented by history
  const workingHistKeys = new Set();
  const machineHistLanes = new Set();

  // 1. Board history rows (AI runs + training runs from withTraining)
  for (const [idx, h] of (history || []).entries()) {
    const lane = historyLane(h);
    const at = h.end || h.actions?.at(-1)?.at || h.start || h.queued || 0;
    const elapsedMs = Number.isFinite(h.start) && Number.isFinite(h.end) && h.end >= h.start
      ? h.end - h.start
      : (h.status === 'working' && Number.isFinite(h.start) && Number.isFinite(now) ? Math.max(0, now - h.start) : null);
    const tools = summarizeTools(h.actions);
    let kind, badge, state;
    if (h.machine) {
      machineHistLanes.add(lane);
      kind = h.status === 'failed' ? 'fail' : 'train';
      badge = h.status === 'working' ? '进行中' : h.status === 'returned' ? '已通过' : h.status === 'queued' ? '已开始' : ['failed', 'cancelled'].includes(h.status) ? '受阻' : '已推进';
      state = h.status === 'working' ? 'working' : h.status === 'returned' ? 'done' : h.status === 'queued' ? 'queued' : ['failed', 'cancelled'].includes(h.status) ? 'failed' : 'done';
    } else {
      if (h.status === 'working') {
        kind = 'working'; badge = '进行中'; state = 'working';
        workingHistKeys.add(resolveLane(lane) + '|' + (h.provider || ''));
      } else if (h.status === 'queued') {
        kind = 'start'; badge = '已开始'; state = 'queued';
      } else if (h.status === 'returned') {
        kind = 'return'; badge = '已交回'; state = 'done';
      } else if (h.status === 'failed' || h.status === 'cancelled') {
        kind = 'fail'; badge = '受阻'; state = 'failed';
      } else {
        kind = 'return'; badge = '已推进'; state = 'done';
      }
    }
    const detail = (elapsedMs != null || tools.length || h.more) ? {
      ...(elapsedMs != null ? { elapsedMs } : {}),
      ...(tools.length ? { tools } : {}),
      ...(h.more ? { summary: '另有 ' + h.more + ' 次工具调用' } : {}),
    } : null;
    push({
      id: h.id ? 'hist:' + h.id : 'hist:' + (h.machine ? 'train:' : 'row:') + lane + ':' + (h.queued || idx) + ':' + idx,
      at,
      lane,
      kind,
      badge,
      state,
      actor: h.machine ? { machine: true } : actorOf(h),
      title: scrub(h.name || '模型调用', 80),
      ...(h.machine ? { subtitle: '训练机' } : {}),
      detail,
    });
  }

  // 2. Live calls (when not already covered by a working history row)
  for (const [idx, c] of calls.entries()) {
    const key = resolveLane(c.lane) + '|' + (c.provider || '');
    if (workingHistKeys.has(key) && !c.liveAction) continue;
    const elapsedMs = Number.isFinite(c.startedAt) && Number.isFinite(now) ? Math.max(0, now - c.startedAt) : null;
    const baseId = 'call:' + (c.lane || 'main') + ':' + (c.provider || 'ai') + ':' + (c.startedAt || idx);
    const id = seen.has(baseId) ? baseId + ':' + idx : baseId;
    push({
      id,
      at: c.updatedAt || c.startedAt || now || 0,
      lane: c.lane || 'main',
      kind: 'working',
      badge: '进行中',
      state: 'working',
      actor: actorOf(c),
      title: scrub(c.task || '执行中', 80),
      ...(c.liveAction ? { subtitle: c.liveAction } : {}),
      detail: (c.liveAction || elapsedMs != null) ? {
        ...(c.liveAction ? { action: c.liveAction } : {}),
        ...(elapsedMs != null ? { elapsedMs } : {}),
      } : null,
    });
  }

  // 3. plan.steps[].live (including trail sub-steps & judgment basis!) + step outputs
  for (const [sIdx, st] of (plan?.steps || []).entries()) {
    const lane = st.part && /^(?:module|chapter):\d+$/.test(st.part) ? st.part : 'main';
    const stepKey = st.part || ('s' + sIdx);
    const lv = st.live || null;
    if (lv?.trail?.length) {
      for (const [tIdx, t] of lv.trail.entries()) {
        if (t.state === 'todo') continue;
        const isCheck = ['critic', 'collision', 'gate'].includes(t.id);
        const basis = scrub(t.basis || '', 240);
        const metrics = formatScores(t.scores);
        push({
          id: 'trail:' + stepKey + ':' + (t.id || tIdx),
          at: (lv.updatedAt || st.observedAt || st.since || now || 0) - (lv.trail.length - 1 - tIdx),
          lane,
          kind: t.state === 'doing' || isCheck ? 'judge' : 'return',
          badge: t.state === 'doing' ? (isCheck ? '核查中' : '进行中') : '已推进',
          state: t.state === 'doing' ? 'working' : 'done',
          actor: actorOf(st.run),
          title: scrub(t.label || lv.step || st.name, 80),
          subtitle: scrub(st.name, 48),
          detail: (basis || metrics.length) ? {
            ...(basis ? { basis } : {}),
            ...(metrics.length ? { metrics } : {}),
          } : null,
        });
      }
    } else if (lv && (lv.basis || lv.action || lv.step)) {
      const basis = scrub(lv.basis || '', 240);
      const action = scrub(lv.action || '', 80);
      push({
        id: 'live:' + stepKey,
        at: lv.updatedAt || st.observedAt || st.since || now || 0,
        lane,
        kind: st.state === 'stuck' ? 'fail' : st.state === 'doing' ? (basis ? 'judge' : 'working') : st.state === 'wait' ? 'judge' : 'return',
        badge: st.state === 'doing' ? '进行中' : st.state === 'wait' ? '核查中' : st.state === 'stuck' ? '受阻' : '已推进',
        state: st.state === 'doing' ? 'working' : st.state === 'wait' ? 'wait' : st.state === 'stuck' ? 'failed' : 'done',
        actor: actorOf(st.run),
        title: scrub(lv.step || st.name, 80),
        ...(action ? { subtitle: action } : lv.who ? { subtitle: scrub(lv.who, 32) } : {}),
        detail: (basis || action) ? {
          ...(basis ? { basis } : {}),
          ...(action ? { action } : {}),
        } : null,
      });
    } else if (st.output) {
      const isReview = /审|挑毛病|复核/.test(st.output.label || '');
      const isSendBack = /退回/.test(st.output.detail || '');
      const isPass = /通过/.test(st.output.detail || '');
      push({
        id: 'step:' + stepKey,
        at: st.observedAt || st.since || 0,
        lane,
        kind: isReview ? (isSendBack ? 'sendback' : 'accept') : 'return',
        badge: isSendBack ? '已退回' : isPass ? '已通过' : '已交回',
        state: 'done',
        actor: actorOf(st.output),
        title: scrub(st.name, 80),
        detail: st.output.detail ? { summary: scrub(st.output.detail, 200) } : null,
      });
    }
  }

  // 4. Module write/check/send-back cycles (view.modules[].log) and chapter cycles (d.paper.sections[].log)
  let emittedRunCycles = false;
  for (const m of Array.isArray(view?.modules) ? view.modules : []) {
    if (!Array.isArray(m.log) || !m.log.length) continue;
    emittedRunCycles = true;
    const modFiles = (Array.isArray(m.files) ? m.files : []).map(fp => safeFilePath(fp, forbid)).filter(Boolean).slice(0, 8);
    const modProblems = (Array.isArray(m.problems) ? m.problems : []).map(p => scrub(p, 160)).filter(Boolean).slice(0, 4);
    for (const [eIdx, entry] of m.log.slice(-6).entries()) {
      const atMs = entry.at ? (entry.at > 1e11 ? entry.at : Math.round(entry.at * 1000)) : 0;
      const endMs = entry.end ? (entry.end > 1e11 ? entry.end : Math.round(entry.end * 1000)) : null;
      const isWrite = entry.kind === 'write';
      const active = !endMs && raw.running;
      const summary = scrub(entry.said || '', 200);
      const elapsedMs = endMs && atMs && endMs >= atMs ? endMs - atMs : null;
      push({
        id: 'mod:' + m.index + ':' + entry.kind + ':' + (entry.round || 1) + ':' + (atMs || eIdx),
        at: endMs || atMs || 0,
        lane: 'module:' + m.index,
        kind: active ? 'working' : isWrite ? (entry.outcome === 'ok' ? 'return' : 'fail')
          : entry.outcome === 'ok' ? 'accept' : entry.outcome === 'changes' ? 'sendback' : 'fail',
        badge: active ? (isWrite ? '进行中' : '核查中') : isWrite ? (entry.outcome === 'ok' ? '已交回' : '受阻')
          : entry.outcome === 'ok' ? '已通过' : entry.outcome === 'changes' ? '已退回' : '受阻',
        state: active ? 'working' : entry.outcome === 'ok' ? 'done' : entry.outcome === 'changes' ? 'wait' : 'failed',
        actor: actorOf({ provider: entry.ai, effort: entry.effort }),
        title: (isWrite ? '编写「' : '复核「') + scrub(m.name || ('模块 ' + (m.index + 1)), 36) + '」',
        ...(entry.round > 1 ? { subtitle: '第 ' + entry.round + ' 轮' } : {}),
        detail: (summary || (isWrite && modFiles.length) || (!isWrite && modProblems.length) || elapsedMs != null) ? {
          ...(summary ? { summary } : {}),
          ...(isWrite && modFiles.length ? { files: modFiles } : {}),
          ...(!isWrite && modProblems.length ? { problems: modProblems } : {}),
          ...(elapsedMs != null ? { elapsedMs } : {}),
        } : null,
      });
    }
  }

  for (const [cIdx, c] of (Array.isArray(d?.paper?.sections) ? d.paper.sections : []).entries()) {
    if (!Array.isArray(c?.log) || !c.log.length) continue;
    emittedRunCycles = true;
    for (const [eIdx, entry] of c.log.slice(-6).entries()) {
      const isReview = entry.phase === 'review';
      const active = !entry.end && raw.running;
      const note = scrub(entry.note || '', 200);
      const elapsedMs = entry.end && entry.at && entry.end >= entry.at ? entry.end - entry.at : null;
      push({
        id: 'chap:' + cIdx + ':' + (entry.phase || 'draft') + ':' + (entry.at || eIdx),
        at: entry.end || entry.at || 0,
        lane: 'chapter:' + cIdx,
        kind: active ? 'working' : isReview ? (entry.ok ? 'accept' : entry.cut ? 'fail' : 'sendback') : (entry.ok ? 'return' : 'fail'),
        badge: active ? (isReview ? '核查中' : '进行中') : isReview ? (entry.ok ? '已通过' : entry.cut ? '受阻' : '已退回') : (entry.ok ? '已交回' : '受阻'),
        state: active ? 'working' : entry.ok ? 'done' : entry.cut ? 'failed' : 'wait',
        actor: actorOf({ provider: entry.ai, effort: entry.effort }),
        title: (isReview ? '核稿「' : '起草「') + scrub(c.title || ('第 ' + (cIdx + 1) + ' 章'), 36) + '」',
        detail: (note || elapsedMs != null) ? {
          ...(note ? { summary: note } : {}),
          ...(elapsedMs != null ? { elapsedMs } : {}),
        } : null,
      });
    }
  }

  // 5. raw.run.lanes (parallel run-lanes.js cards: survey / trials / seeds / build / writing when logs weren't emitted directly)
  if (raw.run && !raw.run.serial && Array.isArray(raw.run.lanes) && !emittedRunCycles) {
    for (const l of raw.run.lanes) {
      const lane = runLaneKey(l, roundNo);
      const isSeed = lane.startsWith('seed:');
      if (isSeed && machineHistLanes.has(lane)) continue;
      const lastStep = Array.isArray(l.steps) ? l.steps.at(-1) : null;
      const summary = scrub(l.end || lastStep?.text || '', 200);
      const elapsedMs = l.startedAt && l.endedAt && l.endedAt >= l.startedAt ? l.endedAt - l.startedAt : null;
      const st = normalizeStatus(l.state);
      push({
        id: 'run:' + (raw.run.key || 'cur') + ':' + l.id,
        at: l.endedAt || l.startedAt || raw.run.endedAt || raw.run.startedAt || 0,
        lane,
        kind: isSeed ? (st === 'failed' ? 'fail' : 'train') : st === 'working' ? 'working' : st === 'failed' ? 'fail' : st === 'queued' ? 'start' : 'return',
        badge: st === 'working' ? '进行中' : st === 'failed' ? '受阻' : st === 'wait' ? '核查中' : st === 'queued' ? '已开始' : '已交回',
        state: st,
        actor: isSeed ? { machine: true } : actorOf({ provider: l.ai, effort: l.effort }),
        title: scrub(l.title || defaultLaneLabel(lane), 80),
        detail: (summary || elapsedMs != null) ? {
          ...(summary ? { summary } : {}),
          ...(elapsedMs != null ? { elapsedMs } : {}),
        } : null,
      });
    }
  }

  // 6. Review swarm branches + editor
  if (review?.branches?.length) {
    for (const [i, b] of review.branches.entries()) {
      const st = normalizeStatus(b.status);
      const summary = scrub(b.summary || '', 200);
      push({
        id: 'review:seat:' + i,
        at: st === 'working' ? (now || 0) : 0,
        lane: 'seat:' + i,
        kind: st === 'working' ? 'judge' : st === 'failed' ? 'fail' : st === 'queued' ? 'start' : 'return',
        badge: st === 'working' ? '核查中' : st === 'failed' ? '受阻' : st === 'queued' ? '已开始' : '已交回',
        state: st,
        actor: actorOf(b),
        title: '专家审稿 · ' + scrub(b.name || ('席位 ' + (i + 1)), 36),
        detail: summary ? { summary } : null,
      });
    }
    if (review.editor && (review.editor.status !== 'waiting' || Number.isFinite(review.editor.count))) {
      const st = normalizeStatus(review.editor.status);
      push({
        id: 'review:editor',
        at: st === 'working' ? (now || 0) : 0,
        lane: 'editor',
        kind: st === 'working' ? 'judge' : 'handoff',
        badge: st === 'working' ? '核查中' : st === 'done' ? '已通过' : '已推进',
        state: st,
        actor: actorOf(review.editor),
        title: '责编汇总审稿意见',
        detail: Number.isFinite(review.editor.count) ? { summary: '共汇总 ' + review.editor.count + ' 条意见' } : null,
      });
    }
  }

  // 7. Search team branches (when not already covered by raw.run)
  if (Array.isArray(search) && search.length) {
    for (const [i, b] of search.entries()) {
      const rawName = String(b.name || b.provider || i).trim();
      const lane = 'search:' + rawName.toLowerCase().replace(/\s+/g, '-');
      if (raw.run && !raw.run.serial && (raw.run.lanes || []).some(l => runLaneKey(l, roundNo) === lane)) continue;
      const st = normalizeStatus(b.status);
      const errText = scrub(b.error || '', 160);
      const metrics = Number.isFinite(b.count) ? [{ label: '找到线索', value: b.count + ' 条', tone: b.count > 0 ? 'ok' : 'warn' }] : [];
      push({
        id: 'search:' + rawName.toLowerCase().replace(/\s+/g, '-'),
        at: b.startedAt ? b.startedAt + (Number.isFinite(b.elapsed) ? b.elapsed : 0) : (st === 'working' ? (now || 0) : 0),
        lane,
        kind: st === 'working' ? 'tool' : st === 'failed' ? 'fail' : 'return',
        badge: st === 'working' ? '进行中' : st === 'failed' ? '受阻' : '已交回',
        state: st,
        actor: actorOf(b),
        title: '联网检索 · ' + scrub(b.angle || b.name || b.provider || '资料', 40),
        detail: (metrics.length || errText || Number.isFinite(b.elapsed)) ? {
          ...(metrics.length ? { metrics } : {}),
          ...(errText ? { summary: errText } : {}),
          ...(Number.isFinite(b.elapsed) ? { elapsedMs: b.elapsed } : {}),
        } : null,
      });
    }
  }

  // 8. Floor execution orders
  if (order?.steps?.length) {
    for (const [idx, step] of order.steps.entries()) {
      const result = scrub(step.result || '', 160);
      push({
        id: 'order:' + idx,
        at: 0,
        lane: 'main',
        kind: step.done ? 'handoff' : 'working',
        badge: step.done ? '已推进' : '进行中',
        state: step.done ? 'done' : 'working',
        actor: order.runner ? { provider: order.runner } : (order.planner ? { provider: order.planner } : null),
        title: scrub(step.action || '执行单步骤', 80),
        detail: result ? { summary: result } : null,
      });
    }
  }

  // 9. Roadmap debate items
  if (debate?.items?.length) {
    for (const [idx, item] of debate.items.entries()) {
      const settled = item.stance === 'ok' || item.reply === 'accept';
      const basis = scrub(item.reason || '', 200);
      const summary = scrub(item.replyReason || '', 200);
      push({
        id: 'debate:' + idx,
        at: 0,
        lane: 'main',
        kind: 'judge',
        badge: settled ? '已通过' : '核查中',
        state: settled ? 'done' : 'wait',
        actor: debate.critic ? { provider: debate.critic } : null,
        title: '会审要点 · ' + scrub(item.point || '', 60),
        detail: (basis || summary) ? { ...(basis ? { basis } : {}), ...(summary ? { summary } : {}) } : null,
      });
    }
  }

  // 10. Floor cross-floor tickets
  for (const t of (tickets || []).slice(-6)) {
    if (!t?.id) continue;
    const lane = 'ticket:' + t.id;
    const st = t.status === 'done' ? 'done' : t.status === 'declined' ? 'failed' : ['running', 'accepted'].includes(t.status) ? 'working' : 'wait';
    const summary = scrub(t.result || t.decision || '', 200);
    const basis = scrub(t.why || '', 200);
    push({
      id: 'ticket:' + t.id,
      at: Number.isFinite(t.at) ? t.at : 0,
      lane,
      kind: t.status === 'declined' ? 'fail' : t.needsUser ? 'judge' : 'handoff',
      badge: t.status === 'done' ? '已通过' : t.status === 'declined' ? '已退回' : ['running', 'accepted'].includes(t.status) ? '进行中' : t.needsUser ? '核查中' : '已开始',
      state: st,
      actor: null,
      title: '跨层递单 · ' + scrub(t.text || '协助请求', 60),
      ...(basis ? { subtitle: scrub(basis, 60) } : {}),
      detail: (summary || basis) ? { ...(summary ? { summary } : {}), ...(basis ? { basis } : {}) } : null,
    });
  }

  // Newest first; active working rows without explicit timestamp float to top (now)
  const sortAt = e => (e.at > 0 ? e.at : (e.state === 'working' && Number.isFinite(now) ? now : 0));
  events.sort((a, b) => {
    const da = sortAt(a), db = sortAt(b);
    if (db !== da) return db - da;
    if ((b.state === 'working') !== (a.state === 'working')) return b.state === 'working' ? 1 : -1;
    return a.id.localeCompare(b.id);
  });

  return events.slice(0, MAX_STREAM);
}

function collaboration(f, raw, view, cells, key, now, context = {}) {
  const s = raw.research, d = raw.document;
  const effectiveNow = Number.isFinite(now) ? now : Date.now();
  const machine = s?.machine && typeof context.machineOf === 'function' ? context.machineOf(s.machine) : null;
  const forbid = collectForbid(s, machine);
  const scrub = makeScrubber(forbid);

  const plan = f.state === 'shell' ? null : floorSteps({ ...context, template: f.template, routine: f.routine,
    rooms: [raw], key: key && key + '\nroom:' + raw.id, now });

  const calls = (view?.activity || []).map(a => {
    const liveAction = a.liveAction ? scrub(a.liveAction, 80) : '';
    const updatedAt = Number.isFinite(a.updatedAt) ? a.updatedAt : (Number.isFinite(a.lastActivity) ? a.lastActivity : undefined);
    const kind = (a.kind || a.step) ? String(a.kind || a.step).slice(0, 32) : undefined;
    return {
      provider: a.provider,
      model: a.model,
      startedAt: a.startedAt,
      task: scrub(documentOperations[a.step] || a.name || jobFor(f.template, a.kind || a.step) || '执行任务', 96),
      lane: callLane(a),
      ...(liveAction ? { liveAction } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...effortField(a.effort),
      ...(kind ? { kind } : {}),
    };
  });

  const r = s?.rounds?.at(-1);
  const work = [];
  function add(label, by, model, detail, effort) {
    if (by && by !== 'app') work.push({ label, provider: by, model, detail: String(detail || '').slice(0, 160), ...effortField(effort) });
  }
  if (s) {
    add('定路线图', s.roadmap?.by, s.roadmap?.model, s.roadmap?.goal, s.roadmap?.effort);
    add('改配置', r?.change?.by, r?.change?.model, r?.change?.summary, r?.change?.effort);
    add('审改动', r?.review?.by, r?.review?.model, r?.review?.verdict === 'ok' ? '通过' : '退回修改', r?.review?.effort);
    add('写结论', r?.conclusion?.by, r?.conclusion?.model, r?.conclusion?.text, r?.conclusion?.effort);
    add('挑毛病', r?.critique?.by, r?.critique?.model, r?.critique?.verdict === 'ok' ? '通过' : '退回修改', r?.critique?.effort);
  } else if (d) {
    const c = d.paper?.sections?.[Math.min(d.paper.index, d.paper.sections.length - 1)] || d;
    const reviewer = c.reviewer || c.checker, run = c.runInfo;
    add('起草', c.author, c.authorModel, c.title, run?.phase === 'draft' && run.provider === c.author ? run.effort : reviewer ? undefined : c.effort);
    add('复核', reviewer, c.checkerModel, c.title, run?.phase === 'review' && run.provider === reviewer ? run.effort : c.author ? undefined : c.effort);
  }
  // Put a completed action next to the corresponding step. A previous returned draft must not claim a retry.
  for (const step of plan?.steps || []) {
    const i = work.findIndex(a => a.label === step.name);
    if (step.state === 'done' && i >= 0) {
      const [output] = work.splice(i, 1), run = step.run;
      if (!output.effort && run?.provider === output.provider && (!output.model || run.model === output.model)) Object.assign(output, effortField(run.effort));
      step.output = output;
    }
  }
  const last = Object.values(f.orders || {}).findLast(o => o.request === raw.id && o.steps?.length);
  const order = last && { planner: last.by?.provider, runner: last.runner?.provider, status: last.status,
    steps: last.steps.map(x => ({ action: String(x.action).slice(0, 160), result: String(x.result).slice(0, 120), done: x.done === true })) };
  const panel = d?.paper?.mockReview;
  const review = panel?.swarm && { ...panel.swarm, status: panel.status,
    branches: panel.swarm.branches.map(({ effort, ...b }) => ({ ...b, ...effortField(effort), summary: panel.panel?.find(x => x.name === b.name)?.summary })) };
  const { search, gather } = gathering(d);
  const meeting = s?.roadmap?.review;
  const debate = meeting?.items?.length ? { planner: meeting.planner, critic: meeting.critic, self: meeting.selfReview,
    items: meeting.items.map(x => ({ point: x.point, stance: x.stance, reply: x.reply, reason: x.reason, replyReason: x.replyReason })) } : null;
  const waiting = lookingUp(s) ? '等待文献回单，收到后核对证据'
    : s?.ask?.kind === 'transfer' ? '等待补单交付，再继续实验'
    : d?.waitingForTicket ? '等待其他楼层回单' : '';
  const claims = claimLinks(d?.paper);
  const evidence = d?.paper ? evidenceIndex(d.paper, claims) : null;
  const waitingSlot = Boolean(s?.waitingSlot && s.status !== 'stopped');

  const tickets = Array.isArray(context.tickets) ? context.tickets : (Array.isArray(f.tickets) ? f.tickets : []);
  const history = Array.isArray(context.history) ? context.history : (Array.isArray(raw.history) ? raw.history : []);

  const workingCount = computeWorkingCount({ raw, s, d, r, calls, search, review, plan, context });
  const lanes = buildLanes({ raw, view, s, d, r, plan, calls, review, search, tickets, history, workingCount, waiting, waitingSlot, scrub });
  const laneSet = new Set(lanes.map(l => l.id));
  const stream = buildStream({ raw, view, d, r, plan, calls, review, search, order, debate, tickets, history, laneSet, now: effectiveNow, scrub, forbid });

  // The card's name is this floor's goal alone, cut where a sentence or clause ends (17th run: it ran on into the project card's words).
  const title = clause(headline(raw.text), 60);
  return {
    title, claims, evidence, plan, calls, work, history, waiting, review, search, gather, order, debate, waitingSlot,
    checks: checks(s, d), ratings: results(s, cells),
    workingCount, lanes, stream,
  };
}

module.exports = { collaboration, scrubber: makeScrubber };
