'use strict';

// Extra detail for the desktop board only. No logs, prompts, commands, approval details or raw measurements.
const { floorSteps } = require('./floor-steps');
const { results } = require('./research-feedback');
const { documentOperations } = require('./document-operations');
const { jobFor } = require('./floor-office');
const { clause, headline } = require('./text-cut');
const { scrubText, privateFile } = require('./redaction');
const { hidePaths } = require('./stop-reasons');
const { cardView } = require('./decision-cards');
const { splitNeeds } = require('./attention');
const { pending: pendingOpinion } = require('./planning-review');
const { waitingSection, spelled } = require('./paper-proof');
const { claimLinks } = require('./claim-links');

const ALLOWED_ACTIONS = Object.freeze(new Set([
  'work-answer', 'work-decide-all', 'work-decide', 'work-retry', 'work-go-on', 'work-halt',
  'outline-revise', 'doc-confirm-evidence', 'doc-revise-section', 'doc-supply', 'doc-start',
  'field-verdict', 'paper-left', 'review-choice', 'research-confirm', 'research-choose',
  'research-end', 'research-retry', 'research-pivot', 'research-stop', 'research-joint',
  'research-redo-synthesis', 'ticket-decide', 'floor-reopen', 'drop-lane',
]));

const HOME_PATH_RE = /~\/[^\s"'`<>()（）]+/g;
const ABS_SYS_PATH_RE = /(?:\bfile:\/\/\/?|(?<![\w/])\/(?:Users|home|root|private|mnt|Volumes|tmp|var|etc|opt|srv|media|workspace|scratch|data)\/|[A-Za-z]:\\)[^\s"'`<>()（）]+/gi;
const INLINE_SECRET_RE = /(?:token|password|passwd|pwd|api[_-]?key|access[_-]?key|secret|bearer|密码)\s*[:=\s]\s*[^\s，。；"'`]{4,}/gi;
const REMOTE_HOST_RE = /\b(?:[\w.-]+@)?(?:[a-z0-9-]+\.)+(?:local|internal|lan|corp|autodl\.com|seetacloud\.com)\b(?::\d+)?/gi;
const PAID_TICKET_RE = /预算|超支|付费|租机|租用训练机/;
const PAID_REOPEN_RE = /付费|租机|租用/;

const TOOL_LABELS = {
  read: '读文件', edit: '改代码', write: '写文件', multiedit: '批量改代码',
  bash: '跑命令', shell: '跑命令', exec: '跑命令',
  web_search: '联网检索', websearch: '联网检索', search: '搜索',
  fetch: '读网页', webfetch: '读网页', grep: '搜代码', glob: '找文件',
  agent: '子任务', task: '子任务', todowrite: '更新清单', other: '其他工具',
};

const PRIORITY = {
  paid: 1, failed: 2, stuck: 3,
  decision: 4, accepting: 5, 'paper-proof': 6, 'paper-left': 7,
  'review-split': 8, pivot: 9, 'field-verdict': 10, choose: 11, roadmap: 12, outline: 13,
  ticket: 14, 'joint-plan': 15, reopen: 16, synthesis: 17,
  collect: 18, finished: 19, merge: 20, paused: 21,
};

const MAX_PENDING = 12;
const MAX_LANES = 6;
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
    machine?.host,
    machine?.name,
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

// Strict gate mirroring desktop/src/research.js confirm() so inline roadmap approval never bypasses required checks.
function canQuickApproveRoadmap(s, context = {}, tickets = []) {
  const reasons = [];
  if (!s || !s.roadmap) return { ok: false, reasons: ['路线图尚未生成'] };
  const rm = s.roadmap;
  if (s.evidenceReview) reasons.push('先等补充文献回单并核对路线图');
  const reqId = s.request || null;
  if (context?.waitingTicket || (reqId && (tickets || []).some(t => t.source === reqId && ['asked', 'accepted', 'running'].includes(t.status)))) {
    reasons.push('还有跨层补查递单未返回');
  }
  if (s.pivotTransfer || ['judging', 'asked'].includes(s.pivot?.status)) reasons.push('请先处理当前方向会审');
  if ((rm.review?.items || []).some(pendingOpinion)) reasons.push('请先选定路线图会审中的关键分歧');
  if (rm.compliance !== undefined) {
    try {
      const compliance = require('./research-compliance');
      const gate = compliance.validateCompliance(rm.compliance);
      if (!gate.ok) reasons.push('伦理或合规声明尚未补齐');
      if (!s.confirmed && compliance.cleared(rm.ethicsScreen, gate.compliance).length) {
        reasons.push('需在任务页说明伦理筛查取消理由');
      }
    } catch {
      reasons.push('立项合规声明不完整，需在任务页核对');
    }
  }
  const manual = rm.collection === 'manual';
  if (!rm.optimization && !(Array.isArray(rm.thresholds) && rm.thresholds.length)) {
    reasons.push('请先定一个达标门槛');
  }
  if (rm.optimization && rm.replicationSeeds?.length === 1) {
    reasons.push('固定训练量比较至少需要两个独立种子');
  }
  if (rm.replicationSeeds && rm.replicationSeeds.length !== (rm.targetSeeds || 1)) {
    reasons.push('种子数与指定清单不一致');
  }
  if (!manual) {
    if (!rm.train || !rm.eval) reasons.push('需在任务页补齐训练与评估命令');
    const hasMachine = Boolean(s.machine) && (typeof context.machineOf !== 'function' || Boolean(context.machineOf(s.machine)));
    if (!hasMachine) reasons.push('请先选择可用训练机');
    if (rm.expectsCheckpoint && !rm.checkpoint) reasons.push('需确认训练脚本保存模型的相对路径');
    if (rm.optimization?.pilotBudget && !String(rm.train || '').includes('{budget}')) {
      reasons.push('短程初筛需在训练命令中使用 {budget}');
    }
    if (s.cycleCommandNeeded) reasons.push('需在任务页核对续训权重与配置路径');
    if (s.resume && !s.cycleResume) {
      if (s.resume.n < 0 || !(s.resume.checkpoint || s.resume.remote?.checkpoint)) {
        reasons.push('接手实验缺少权重文件');
      } else if (!String(rm.train || '').includes('{checkpoint}')
        || ((s.resume.config || s.resume.remote?.config) && !String(rm.train || '').includes('{config}'))) {
        reasons.push('需在任务页补齐续训命令的权重/配置引用');
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

function buildPending({ f, raw, view, s, d, r, calls, tickets, floorNames, context, scrub, forbid }) {
  const reqId = raw.id || view?.id || '';
  const floorId = f?.id || '';
  const cards = [];
  const seen = new Set();

  const pushCard = card => {
    if (!card || !card.id || seen.has(card.id)) return;
    // Enforce allowlisted action names on every emitted action.
    const checkAct = a => (!a || ALLOWED_ACTIONS.has(a.action));
    if (!checkAct(card.actions?.primary) || !checkAct(card.actions?.secondary) || !checkAct(card.actions?.sendBack)) return;
    if (Array.isArray(card.actions?.choices) && card.actions.choices.some(c => !checkAct(c))) return;
    seen.add(card.id);
    cards.push(card);
  };

  const modulesByIdx = new Map((Array.isArray(view?.modules) ? view.modules : []).map(m => [m.index, m]));
  const openDecisions = (Array.isArray(view?.decisions) ? view.decisions : []).map(cardView).filter(Boolean);
  const allNeeds = Array.isArray(raw.needs) && raw.needs.length ? raw.needs : (raw.need ? [raw.need] : []);
  const needByKind = kind => allNeeds.find(n => n && n.kind === kind) || null;
  const troubleOf = typeof context.troubleOf === 'function' ? context.troubleOf : () => null;

  const moduleBasis = m => {
    if (!m) return null;
    const text = scrub(m.wrote || m.checked?.summary || m.what || '', 240);
    const files = (Array.isArray(m.files) ? m.files : []).map(fp => safeFilePath(fp, forbid)).filter(Boolean).slice(0, 8);
    const metrics = [];
    if (Number.isFinite(m.criteria) && m.criteria > 0) {
      const done = Math.min(m.passed || 0, m.criteria);
      metrics.push({ label: '验收条款', value: done + '/' + m.criteria, tone: done >= m.criteria ? 'ok' : 'warn' });
    }
    if (Number.isInteger(m.round) && m.round > 1) {
      metrics.push({ label: '轮次', value: '第 ' + m.round + ' 轮' });
    }
    const issues = (Array.isArray(m.problems) ? m.problems : []).map(p => scrub(p, 160)).filter(Boolean).slice(0, 4);
    if (!text && !files.length && !metrics.length && !issues.length) return null;
    return {
      ...(text ? { text } : {}),
      ...(files.length ? { files } : {}),
      ...(metrics.length ? { metrics } : {}),
      ...(issues.length ? { issues } : {}),
    };
  };

  const moduleActor = m => (m?.writer ? { provider: m.writer, ...(m.write_run?.model ? { model: m.write_run.model } : {}) } : null);

  // 1. Build 'decision' cards (going cards that went ahead as recommended)
  for (const c of openDecisions.filter(x => x.going)) {
    const m = modulesByIdx.get(c.module);
    const baseBasis = moduleBasis(m) || {};
    const whyText = scrub(c.why || '', 240);
    const basis = (whyText || Object.keys(baseBasis).length)
      ? { ...baseBasis, ...(whyText ? { text: whyText } : {}) } : null;
    pushCard({
      id: reqId + ':decision:' + c.number,
      kind: 'decision',
      scope: 'room',
      lane: Number.isInteger(c.module) ? 'module:' + c.module : 'main',
      at: view?.at || null,
      actor: moduleActor(m),
      title: scrub(c.question || ('决定卡片 #' + c.number), 100),
      summary: '已按推荐「' + scrub(c.options[c.recommended]?.label || c.options[0]?.label || '', 36) + '」先做了，等你确认',
      checking: null,
      basis,
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: {
          label: '同意：' + scrub(c.options[0]?.label || '按推荐继续', 24),
          action: 'work-answer',
          payload: { request: reqId, card: c.number, choice: 0 },
        },
        secondary: null,
        sendBack: {
          label: '退回并留言',
          placeholder: '说明哪里不行或想怎么改…',
          required: true,
          action: 'work-answer',
          payload: { request: reqId, card: c.number, choice: 1 },
        },
        openFallback: true,
      },
    });
  }
  const decisionNeed = needByKind('decision');
  if (decisionNeed && Number.isSafeInteger(decisionNeed.card) && !seen.has(reqId + ':decision:' + decisionNeed.card)) {
    const opts = Array.isArray(decisionNeed.options) ? decisionNeed.options : [];
    pushCard({
      id: reqId + ':decision:' + decisionNeed.card,
      kind: 'decision',
      scope: 'room',
      lane: Number.isInteger(decisionNeed.module) ? 'module:' + decisionNeed.module : 'main',
      at: view?.at || null,
      actor: null,
      title: scrub(decisionNeed.text || decisionNeed.words || '决定卡片等你确认', 100),
      summary: scrub(decisionNeed.words || '已按推荐先往下做了，等你确认', 160),
      checking: null,
      basis: opts.length ? { issues: opts.slice(0, 4).map(o => scrub((o.label || '') + (o.consequence ? '：' + o.consequence : ''), 140)).filter(Boolean) } : null,
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: {
          label: '同意：' + scrub(opts[0]?.label || '按推荐', 24),
          action: 'work-answer',
          payload: { request: reqId, card: decisionNeed.card, choice: 0 },
        },
        secondary: null,
        sendBack: {
          label: '退回并留言',
          placeholder: '说明哪里不行或想怎么改…',
          required: true,
          action: 'work-answer',
          payload: { request: reqId, card: decisionNeed.card, choice: 1 },
        },
        openFallback: true,
      },
    });
  }

  // 2. Build 'accepting' and 'failed' modules
  const roomDone = Boolean(raw.done || view?.stage === 'applied');
  const waitingList = roomDone ? []
    : (Array.isArray(view?.waitingModules) && view.waitingModules.length
      ? view.waitingModules
      : (Array.isArray(view?.modules) ? view.modules.filter(m => m.state === 'accepting' || m.state === 'failed') : []));
  const handledAccepting = new Set();
  const handledFailed = new Set();

  for (const wm of waitingList) {
    const m = modulesByIdx.get(wm.index) || wm;
    if (wm.state === 'accepting') {
      handledAccepting.add(wm.index);
      const waitCard = openDecisions.find(c => c.module === wm.index && c.status === 'waiting');
      const checking = Number.isFinite(m.criteria) && m.criteria > 0
        ? { done: Math.min(m.passed || 0, m.criteria), total: m.criteria, label: '验收条款 ' + Math.min(m.passed || 0, m.criteria) + '/' + m.criteria }
        : null;
      const basis = moduleBasis(m);
      if (waitCard) {
        pushCard({
          id: reqId + ':accepting:' + wm.index,
          kind: 'accepting',
          scope: 'room',
          lane: 'module:' + wm.index,
          at: view?.at || null,
          actor: moduleActor(m),
          title: '请验收「' + scrub(m.name || ('模块 ' + (wm.index + 1)), 48) + '」',
          summary: scrub(waitCard.question, 160),
          checking,
          basis: waitCard.why ? { ...(basis || {}), text: scrub(waitCard.why, 240) } : basis,
          actions: {
            mode: 'approve-sendback',
            undoable: true,
            primary: { label: '通过：' + scrub(waitCard.options[0]?.label || '同意', 24), action: 'work-answer', payload: { request: reqId, card: waitCard.number, choice: 0 } },
            secondary: null,
            sendBack: { label: '退回并留言', placeholder: '说明哪里需要修改…', required: true, action: 'work-answer', payload: { request: reqId, card: waitCard.number, choice: 1 } },
            openFallback: true,
          },
        });
      } else {
        pushCard({
          id: reqId + ':accepting:' + wm.index,
          kind: 'accepting',
          scope: 'room',
          lane: 'module:' + wm.index,
          at: view?.at || null,
          actor: moduleActor(m),
          title: '请验收「' + scrub(m.name || ('模块 ' + (wm.index + 1)), 48) + '」',
          summary: scrub(m.wrote || '模块已完成自检，等你确认验收或退回修改', 160),
          checking,
          basis,
          actions: {
            mode: 'approve-sendback',
            undoable: true,
            primary: { label: '通过验收', action: 'work-decide-all', payload: { request: reqId, module: wm.index } },
            secondary: null,
            sendBack: { label: '退回并留言', placeholder: '写一句哪里不行，发回重写…', required: true, action: 'work-decide', payload: { request: reqId, module: wm.index, criterion: null, passed: false } },
            openFallback: true,
          },
        });
      }
    } else if (wm.state === 'failed') {
      handledFailed.add(wm.index);
      const trouble = troubleOf(reqId, wm.index);
      if (trouble?.quiet) continue;
      const openOnly = Boolean(trouble && trouble.kind !== 'retry');
      pushCard({
        id: reqId + ':failed:' + wm.index,
        kind: 'failed',
        scope: 'room',
        lane: 'module:' + wm.index,
        at: view?.at || null,
        actor: moduleActor(m),
        title: '模块「' + scrub(m.name || ('模块 ' + (wm.index + 1)), 48) + '」执行受阻',
        summary: scrub(trouble?.head || m.problems?.[0] || m.checked?.summary || '多次复核未通过，可附意见重试或打开查看', 160),
        checking: null,
        basis: moduleBasis(m) || (trouble?.advice ? { text: scrub(trouble.advice, 240) } : null),
        actions: openOnly ? {
          mode: 'open-only',
          undoable: false,
          primary: null,
          secondary: null,
          sendBack: null,
          openFallback: true,
        } : {
          mode: 'approve-sendback',
          undoable: true,
          primary: { label: '直接重试', action: 'work-retry', payload: { request: reqId, module: wm.index } },
          secondary: null,
          sendBack: { label: '带意见重试', placeholder: '告诉 AI 怎么改或避开什么问题…', required: false, action: 'work-retry', payload: { request: reqId, module: wm.index } },
          openFallback: true,
        },
      });
    }
  }

  // Fallback accepting/failed from raw.need when waitingModules wasn't populated (e.g., compact unit fixtures)
  const acceptNeed = needByKind('accepting');
  if (acceptNeed && !handledAccepting.size) {
    const modIdx = Number.isInteger(acceptNeed.module) ? acceptNeed.module : null;
    pushCard({
      id: reqId + ':accepting:' + (modIdx ?? 'all'),
      kind: 'accepting',
      scope: 'room',
      lane: modIdx !== null ? 'module:' + modIdx : 'main',
      at: view?.at || null,
      actor: null,
      title: scrub(acceptNeed.words || '模块做好了，等你验收', 80),
      summary: '核对交付内容后可直接通过，或写下修改意见退回',
      checking: null,
      basis: modIdx !== null ? moduleBasis(modulesByIdx.get(modIdx)) : null,
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: { label: modIdx !== null ? '通过验收' : '全部通过', action: 'work-decide-all', payload: { request: reqId, module: modIdx } },
        secondary: null,
        sendBack: modIdx !== null ? { label: '退回并留言', placeholder: '写一句哪里需要修改…', required: true, action: 'work-decide', payload: { request: reqId, module: modIdx, criterion: null, passed: false } } : null,
        openFallback: true,
      },
    });
  }
  const failNeed = needByKind('failed');
  if (failNeed && !handledFailed.size) {
    const modIdx = Number.isInteger(failNeed.module) ? failNeed.module : null;
    const trouble = troubleOf(reqId, modIdx);
    if (!trouble?.quiet) {
      const canRetry = modIdx !== null && !(trouble && trouble.kind !== 'retry');
      pushCard({
        id: reqId + ':failed:' + (modIdx ?? 'room'),
        kind: 'failed',
        scope: 'room',
        lane: modIdx !== null ? 'module:' + modIdx : 'main',
        at: view?.at || null,
        actor: null,
        title: scrub(failNeed.words || '执行受阻，等你查看', 80),
        summary: scrub(trouble?.head || failNeed.text || '请查看失败原因并决定是否重试', 160),
        checking: null,
        basis: trouble?.advice ? { text: scrub(trouble.advice, 240) } : null,
        actions: canRetry ? {
          mode: 'approve-sendback',
          undoable: true,
          primary: { label: '直接重试', action: 'work-retry', payload: { request: reqId, module: modIdx } },
          secondary: null,
          sendBack: { label: '带意见重试', placeholder: '补充修改方向…', required: false, action: 'work-retry', payload: { request: reqId, module: modIdx } },
          openFallback: true,
        } : {
          mode: 'open-only',
          undoable: false,
          primary: null,
          secondary: null,
          sendBack: null,
          openFallback: true,
        },
      });
    }
  }

  // 3. Writing 'paper-proof'
  const sec = waitingSection(d);
  const proofNeed = needByKind('paper-proof');
  if (sec || proofNeed) {
    const chapIdx = Number.isInteger(proofNeed?.chapterIndex) ? proofNeed.chapterIndex
      : (Number.isInteger(d?.paper?.index) ? d.paper.index : null);
    const identity = proofNeed?.identity || sec?.proof?.identity || '';
    const chapters = d?.paper?.sections || [];
    const checkedChapters = chapters.filter(c => c.proofIdentity).length;
    const rawIssues = Array.isArray(proofNeed?.issues) && proofNeed.issues.length
      ? proofNeed.issues
      : (sec?.proof?.results || []).filter(x => x.decision !== 'ALLOW').slice(0, 4)
        .map(x => (x.relation === 'unsafe'
          ? String(x.reason || '稿件存在安全风险，请核查')
          : (x.reason ? x.reason + '：' : '') + spelled(x.text, d?.paper?.evidence).slice(0, 140)));
    const issues = rawIssues.map(x => scrub(x, 160)).filter(Boolean);
    pushCard({
      id: reqId + ':paper-proof:' + (chapIdx ?? 'cur') + ':' + String(identity).slice(0, 12),
      kind: 'paper-proof',
      scope: 'room',
      lane: chapIdx !== null ? 'chapter:' + chapIdx : 'main',
      at: d?.updatedAt || null,
      actor: sec?.author ? { provider: sec.author, ...(sec.authorModel ? { model: sec.authorModel } : {}) } : null,
      title: '核对「' + scrub(proofNeed?.chapter || sec?.title || '本章节', 48) + '」证据',
      summary: scrub(proofNeed?.words || '这一章有几句表述需要你核对放行，或退回重写', 160),
      checking: chapters.length ? { done: checkedChapters, total: chapters.length, label: '已核查章节 ' + checkedChapters + '/' + chapters.length } : null,
      basis: issues.length ? { issues } : null,
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: { label: '核对放行', action: 'doc-confirm-evidence', payload: { request: reqId, identity } },
        secondary: null,
        sendBack: chapIdx !== null ? {
          label: '退回重写',
          placeholder: '说明这一章需要怎么改（1～1200 字）…',
          required: true,
          action: 'doc-revise-section',
          payload: { request: reqId, index: chapIdx },
        } : null,
        openFallback: true,
      },
    });
  }

  // 4. Writing 'paper-left'
  const leftNeed = needByKind('paper-left');
  if (leftNeed || (d?.status === 'done' && d.paper?.mockLeft)) {
    const ml = d?.paper?.mockLeft;
    const issues = (ml?.comments || []).slice(0, 4).map(c => scrub(c?.comment || c, 160)).filter(Boolean);
    pushCard({
      id: reqId + ':paper-left:' + (ml?.round ?? 'cur'),
      kind: 'paper-left',
      scope: 'room',
      lane: d?.paper?.mockReview?.swarm?.editor ? 'editor' : 'main',
      at: d?.updatedAt || null,
      actor: d?.paper?.mockReview?.swarm?.editor?.provider ? { provider: d.paper.mockReview.swarm.editor.provider } : null,
      title: '专家审稿仍有严重意见',
      summary: scrub(leftNeed?.words || '选择按意见再改一轮，或保持当前版本', 160),
      checking: null,
      basis: issues.length ? { issues } : (leftNeed?.text ? { text: scrub(leftNeed.text, 240) } : null),
      actions: {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '按意见再改一轮', detail: '退回对应章节修改，改完直接交付', recommended: true, action: 'paper-left', payload: { request: reqId, go: true } },
          { label: '就这样，不改了', detail: '保持当前版本，意见留在审稿记录里', recommended: false, action: 'paper-left', payload: { request: reqId, go: false } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 5. Survey 'field-verdict'
  const fvNeed = needByKind('field-verdict');
  if (fvNeed || d?.field?.status === 'asked') {
    const fv = d?.field || {};
    const verdict = fvNeed?.verdict || fv.verdict;
    const reqs = Array.isArray(fvNeed?.requests) && fvNeed.requests.length > 1 ? fvNeed.requests : null;
    const suggestion = scrub(fvNeed?.suggestion || fv.suggestion || '', 240);
    const reason = scrub(fvNeed?.reason || fv.reason || '', 240);
    const pivot = verdict === 'pivot' && Boolean(suggestion);
    const criticNote = scrub(fvNeed?.criticNote || (fv.critic?.agree === false ? fv.critic.note : ''), 180);
    const valueNote = scrub(fvNeed?.valueNote || (fv.valueGate?.pass === false ? (fv.valueGate.reasons || []).join('；') : ''), 180);
    const valueFailed = Boolean(valueNote) && !pivot;
    const metrics = [];
    const readCount = fv.read ?? fvNeed?.papers;
    if (Number.isFinite(readCount)) metrics.push({ label: '已读论文', value: readCount + ' 篇', tone: readCount > 0 ? 'ok' : 'warn' });
    if (Number.isFinite(fv.fulltext)) metrics.push({ label: '全文', value: fv.fulltext + ' 篇', tone: fv.fulltext > 0 ? 'ok' : 'warn' });
    const issues = [criticNote && '点评：' + criticNote, valueNote && '价值评估：' + valueNote].filter(Boolean);
    const basisText = pivot ? '新角度：' + suggestion : reason;
    pushCard({
      id: reqId + ':field-verdict',
      kind: 'field-verdict',
      scope: 'room',
      lane: 'main',
      at: fv.endedAt || d?.updatedAt || null,
      actor: null,
      title: pivot ? '调研建议换个角度继续' : verdict === 'drop' ? '调研认为这个方向不值得做' : '调研方向等你拍板',
      summary: scrub(fvNeed?.words || reason || '读完最新论文后需要你决定是否继续', 160),
      checking: null,
      basis: (basisText || metrics.length || issues.length) ? {
        ...(basisText ? { text: basisText } : {}),
        ...(metrics.length ? { metrics } : {}),
        ...(issues.length ? { issues } : {}),
      } : null,
      actions: {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: pivot ? '按新角度继续' : '继续做', detail: pivot ? '按建议的新角度调整题目后继续' : '按原方向继续推进', recommended: !valueFailed, action: 'field-verdict', payload: { request: reqId, ...(reqs ? { requests: reqs } : {}), go: true } },
          { label: '先不做了', detail: '停下调研，保留已读论文与记录', recommended: false, action: 'field-verdict', payload: { request: reqId, ...(reqs ? { requests: reqs } : {}), go: false } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 6. Debate splits ('review-split') across roadmap / pivot / outline / joint
  const hasWork = Boolean(view?.work || (view?.total > 0) || ['working', 'finished', 'merge', 'applied'].includes(view?.stage));
  const splitSources = [
    ...(!s?.confirmed ? splitNeeds(s?.roadmap?.review) : []),
    ...(['judging', 'asked'].includes(s?.pivot?.status) ? splitNeeds(s?.pivot?.review) : []),
    ...(!hasWork && !view?.outline?.approved ? splitNeeds(view?.outline?.review) : []),
    ...(f?.joint?.status === 'asked' && (!f.joint.rooms || f.joint.rooms.includes(reqId)) ? splitNeeds(f.joint.review) : []),
    ...allNeeds.filter(n => n && n.kind === 'review-split'),
  ];
  for (const sp of splitSources) {
    if (!sp?.item) continue;
    const pName = scrub(sp.plannerBy || '规划', 20);
    const cName = scrub(sp.criticBy || '复核', 20);
    const issues = [
      sp.planner ? pName + '：' + scrub(sp.planner, 140) : '',
      sp.critic ? cName + '：' + scrub(sp.critic, 140) : '',
    ].filter(Boolean);
    pushCard({
      id: reqId + ':review-split:' + sp.item,
      kind: 'review-split',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || view?.at || null,
      actor: null,
      title: '会审分歧：' + scrub(sp.text || '这条意见听谁的', 60),
      summary: '两位 AI 意见不一致，请拍板采纳哪一方',
      checking: null,
      basis: issues.length ? { issues } : null,
      actions: {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '听 ' + pName + ' 的', detail: scrub(sp.planner || '按规划方意见处理', 120), recommended: false, action: 'review-choice', payload: { request: reqId, item: sp.item, side: 'planner' } },
          { label: '听 ' + cName + ' 的', detail: scrub(sp.critic || '按复核方意见处理', 120), recommended: false, action: 'review-choice', payload: { request: reqId, item: sp.item, side: 'critic' } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 7. Research 'pivot'
  const pivotNeed = needByKind('pivot');
  const pivotSplits = splitNeeds(s?.pivot?.review);
  if (pivotNeed || (s?.pivot?.status === 'asked' && !pivotSplits.length)) {
    const pv = s?.pivot;
    const pivotId = pivotNeed?.pivot || pv?.id || 'cur';
    const continueOnly = Boolean(pivotNeed?.continueOnly || (pv && !pv.verdict));
    const reason = scrub(pv?.verdict?.reason || pivotNeed?.text || '', 240);
    pushCard({
      id: reqId + ':pivot:' + pivotId,
      kind: 'pivot',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || null,
      actor: null,
      title: continueOnly ? '会审未给完整建议，是否按原计划继续' : '研究方向会审建议调整',
      summary: scrub(pivotNeed?.text || pv?.words || '请确认下一轮研究方向', 160),
      checking: null,
      basis: reason ? { text: reason } : null,
      actions: {
        mode: 'choices',
        undoable: true,
        choices: continueOnly ? [
          { label: '先照原样继续', detail: '按原来的实验计划继续推进', recommended: true, action: 'research-pivot', payload: { request: reqId, pivot: pivotId, approve: false } },
        ] : [
          { label: '同意回头调整', detail: '按会审建议改方向，下一轮按新计划跑', recommended: true, action: 'research-pivot', payload: { request: reqId, pivot: pivotId, approve: true } },
          { label: '先照原样继续', detail: '不改方向，按原计划接着做', recommended: false, action: 'research-pivot', payload: { request: reqId, pivot: pivotId, approve: false } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 8. Research 'choose'
  const chooseNeed = needByKind('choose');
  if (chooseNeed || s?.ask?.kind === 'choose') {
    const opts = r?.conclusion?.options || chooseNeed?.fork?.options || [];
    const rec = r?.conclusion?.recommended ?? chooseNeed?.fork?.recommended ?? null;
    const metrics = (Array.isArray(r?.verdict) ? r.verdict : []).slice(0, 4).map(v => ({
      label: scrub(v.label || v.key || '指标', 24),
      value: (Number.isFinite(v.value) ? Number(v.value.toPrecision(4)) : scrub(v.value, 20)) + (v.unit ? ' ' + scrub(v.unit, 12) : ''),
      tone: v.pass === true ? 'ok' : v.pass === false ? 'warn' : undefined,
    }));
    const text = scrub(r?.conclusion?.text || '', 240);
    pushCard({
      id: reqId + ':choose:r' + (r?.n ?? chooseNeed?.round ?? 0),
      kind: 'choose',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || null,
      actor: r?.conclusion?.by ? { provider: r.conclusion.by, ...(r.conclusion.model ? { model: r.conclusion.model } : {}) } : null,
      title: '第 ' + (r?.n ?? chooseNeed?.round ?? 0) + ' 轮完成，选下一轮方案',
      summary: scrub(text || chooseNeed?.words || '选择一个方案继续下一轮，或输入你的想法', 160),
      checking: null,
      basis: (text || metrics.length) ? { ...(text ? { text } : {}), ...(metrics.length ? { metrics } : {}) } : null,
      actions: opts.length ? {
        mode: 'choices',
        undoable: true,
        choices: opts.slice(0, 4).map((o, i) => ({
          label: scrub(o.title || ('方案 ' + (i + 1)), 40),
          detail: scrub(o.what || '', 120),
          recommended: rec === i,
          action: o.stop ? 'research-end' : 'research-choose',
          payload: o.stop ? { request: reqId } : { request: reqId, pick: i },
        })),
        sendBack: {
          label: '按我说的试',
          placeholder: '写下下一轮你想试的方向（1～400 字）…',
          required: true,
          action: 'research-choose',
          payload: { request: reqId, title: '你的方案' },
        },
        openFallback: true,
      } : {
        mode: 'open-only',
        undoable: false,
        primary: null,
        secondary: null,
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 9. Research 'roadmap' (strict canQuickApprove gating!)
  const roadmapNeed = needByKind('roadmap');
  if (roadmapNeed || s?.ask?.kind === 'roadmap') {
    const gate = canQuickApproveRoadmap(s, context, tickets);
    const mockRunning = calls.some(c => c.kind === 'mock-review');
    const rm = s?.roadmap;
    const metrics = [];
    if (rm?.thresholds?.length) metrics.push({ label: '指标门槛', value: rm.thresholds.length + ' 条' });
    if (rm?.collection === 'manual') metrics.push({ label: '采集方式', value: '实测录入' });
    else if (s?.machine) metrics.push({ label: '运行环境', value: '已选训练机', tone: 'ok' });
    if (rm?.optimization?.rounds) metrics.push({ label: '对比轮数', value: rm.optimization.rounds + ' 轮' });
    const goalText = scrub(rm?.goal || '', 240);
    pushCard({
      id: reqId + ':roadmap',
      kind: 'roadmap',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || null,
      actor: rm?.by ? { provider: rm.by, ...(rm.model ? { model: rm.model } : {}) } : null,
      title: '实验路线图等你确认',
      summary: scrub(goalText || roadmapNeed?.words || '确认路线图后开始执行实验', 160),
      checking: mockRunning ? { done: 0, total: 1, label: '立项预审运行中' } : null,
      basis: (goalText || metrics.length || gate.reasons.length) ? {
        ...(goalText ? { text: goalText } : {}),
        ...(metrics.length ? { metrics } : {}),
        ...(gate.reasons.length ? { issues: gate.reasons.map(x => scrub(x, 140)) } : {}),
      } : null,
      actions: gate.ok ? {
        mode: 'approve-sendback',
        undoable: true,
        primary: { label: '确认路线图', action: 'research-confirm', payload: { request: reqId, patch: {} } },
        secondary: null,
        sendBack: { label: '退回重写路线图', placeholder: '写下路线图需要怎么调整…', required: true, action: 'research-retry', payload: { request: reqId, regenRoadmap: true } },
        openFallback: true,
      } : {
        mode: 'open-only',
        undoable: false,
        primary: null,
        secondary: null,
        sendBack: !s?.confirmed ? { label: '退回重写路线图', placeholder: '写下路线图需要怎么调整…', required: true, action: 'research-retry', payload: { request: reqId, regenRoadmap: true } } : null,
        openFallback: true,
      },
    });
  }

  // 10. Build 'outline' (approve triggers native dialog -> open-only + optional outline-revise sendBack)
  const outlineNeed = needByKind('outline');
  const outlineReady = Boolean(outlineNeed || (!hasWork && view?.stage === 'outline' && !view?.planningNow)
    || (!hasWork && view?.outline?.versions > 0 && !view.outline.approved && !view?.planningNow));
  const outlineSplits = !hasWork && !view?.outline?.approved ? splitNeeds(view?.outline?.review) : [];
  if (outlineReady && !outlineSplits.length) {
    const metrics = [];
    if (view?.outline?.versions) metrics.push({ label: '大纲版本', value: 'v' + view.outline.versions });
    if (view?.modules?.length) metrics.push({ label: '规划模块', value: view.modules.length + ' 个' });
    pushCard({
      id: reqId + ':outline',
      kind: 'outline',
      scope: 'room',
      lane: 'main',
      at: view?.outlinedAt || view?.at || null,
      actor: null,
      title: '大纲写好了，等你确认开工',
      summary: '开工需要在任务页审阅大纲并在原生确认框中批准，也可直接退回修改',
      checking: null,
      basis: metrics.length ? { metrics } : null,
      actions: {
        mode: 'open-only',
        undoable: false,
        primary: null,
        secondary: null,
        sendBack: { label: '退回改大纲', placeholder: '告诉规划 AI 大纲哪里需要改…', required: true, action: 'outline-revise', payload: { request: reqId } },
        openFallback: true,
      },
    });
  }

  // 11. Strictly open-only money redlines / manual forms / native confirm dialogs: paid, collect, finished, merge
  const paidNeed = needByKind('paid');
  if (paidNeed || s?.ask?.kind === 'paid') {
    pushCard({
      id: reqId + ':paid:r' + (r?.n ?? paidNeed?.round ?? 0),
      kind: 'paid',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || null,
      actor: null,
      title: '本轮训练涉及计费，需单独批准',
      summary: '涉及花钱的操作必须在任务页核对报价与训练机后亲自批准',
      checking: null,
      basis: { issues: ['资金红线操作不支持直接一键通过，请打开任务页核对报价'] },
      actions: { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true },
    });
  }
  const collectNeed = needByKind('collect');
  if (collectNeed || s?.ask?.kind === 'collect') {
    pushCard({
      id: reqId + ':collect:r' + (r?.n ?? collectNeed?.round ?? 0),
      kind: 'collect',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || null,
      actor: null,
      title: '等你录入第 ' + (r?.n ?? collectNeed?.round ?? 0) + ' 轮实测数据',
      summary: '请在任务页填写或导入本轮实测指标表格',
      checking: null,
      basis: null,
      actions: { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true },
    });
  }
  const finishedNeed = needByKind('finished');
  if (finishedNeed || view?.stage === 'finished') {
    pushCard({
      id: reqId + ':finished',
      kind: 'finished',
      scope: 'room',
      lane: 'main',
      at: view?.finishedAt || view?.at || null,
      actor: null,
      title: '全部模块已完成，待放进项目',
      summary: '放进项目目录不可撤销，请在任务页先试跑并在确认框中亲自批准',
      checking: null,
      basis: view?.total ? { metrics: [{ label: '已完成模块', value: (view.done || view.total) + '/' + view.total, tone: 'ok' }] } : null,
      actions: { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true },
    });
  }
  const mergeNeed = needByKind('merge');
  if (mergeNeed || view?.stage === 'merge' || (view?.stage === 'applied' && view?.pr?.state === 'open')) {
    pushCard({
      id: reqId + ':merge',
      kind: 'merge',
      scope: 'room',
      lane: 'main',
      at: view?.at || null,
      actor: null,
      title: 'GitHub 改动等你合并',
      summary: view?.pr?.number ? 'PR #' + view.pr.number + ' 等你在任务页查看 diff 后亲自合并' : '请在任务页查看改动后亲自合并到主线',
      checking: null,
      basis: null,
      actions: { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true },
    });
  }

  // 12. Stuck (research / survey / writing / gemini-member)
  const stuckNeed = needByKind('stuck') || needByKind('gemini-member-connect') || needByKind('gemini-member-report');
  if (stuckNeed || s?.ask?.kind === 'stuck') {
    const trouble = troubleOf(reqId, null);
    if (!trouble?.quiet) {
      const memberOnly = stuckNeed && ['gemini-member-connect', 'gemini-member-report'].includes(stuckNeed.kind);
      const openOnly = Boolean(memberOnly || (trouble && trouble.kind !== 'retry'));
      const reason = scrub(trouble?.advice || s?.ask?.words || d?.error || stuckNeed?.text || '', 240);
      let actions;
      if (openOnly) {
        actions = { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true };
      } else if (s) {
        actions = {
          mode: 'approve-sendback',
          undoable: true,
          primary: { label: '继续重试', action: 'research-retry', payload: { request: reqId } },
          secondary: null,
          sendBack: { label: '补充说明后重试', placeholder: '写一句补充提示或修改要求…', required: false, action: 'research-retry', payload: { request: reqId } },
          openFallback: true,
        };
      } else if (d) {
        actions = {
          mode: 'approve-sendback',
          undoable: true,
          primary: stuckNeed?.go
            ? { label: scrub(stuckNeed.go, 24), action: 'work-go-on', payload: { request: reqId } }
            : { label: '继续重试', action: 'doc-start', payload: { request: reqId } },
          secondary: null,
          sendBack: { label: '补充说明并继续', placeholder: '补充材料要点或修改说明…', required: true, action: 'doc-supply', payload: { request: reqId } },
          openFallback: true,
        };
      } else {
        actions = {
          mode: 'approve-sendback',
          undoable: true,
          primary: { label: '继续这一步', action: 'work-go-on', payload: { request: reqId } },
          secondary: null,
          sendBack: null,
          openFallback: true,
        };
      }
      pushCard({
        id: reqId + ':stuck',
        kind: 'stuck',
        scope: 'room',
        lane: 'main',
        at: s?.updatedAt || d?.updatedAt || null,
        actor: null,
        title: scrub(stuckNeed?.words || (s ? '实验遇到了问题，等你处理' : '停在半路了，等你处理'), 80),
        summary: scrub(s?.ask?.words || d?.error || stuckNeed?.text || '点击继续从停下的地方接着做', 160),
        checking: null,
        basis: reason ? { text: reason } : null,
        actions,
      });
    }
  }

  // 13. Paused (user halted / held work -> 1-click work-go-on resume)
  if ((raw.paused || (s?.status === 'stopped' && !raw.done)) && !raw.done && !raw.running) {
    pushCard({
      id: reqId + ':paused',
      kind: 'paused',
      scope: 'room',
      lane: 'main',
      at: s?.updatedAt || d?.updatedAt || view?.at || null,
      actor: null,
      title: '任务已暂停',
      summary: '点击即可从停下的地方接着做',
      checking: null,
      basis: null,
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: { label: '继续执行', action: 'work-go-on', payload: { request: reqId } },
        secondary: null,
        sendBack: null,
        openFallback: true,
      },
    });
  }

  // 14. Floor-scoped: tickets (t.to === f.id && t.needsUser), joint-plan, reopen, synthesis
  for (const t of tickets || []) {
    if (!t || !t.id || t.to !== floorId || !t.needsUser) continue;
    const fromName = floorNames?.[t.from] ? scrub(floorNames[t.from], 36) : '';
    const summary = scrub(t.why || t.text || '需要本层协助处理跨层递单', 160);
    const basisText = scrub(t.text || '', 240);
    const isPaidTicket = Boolean(t.paid || PAID_TICKET_RE.test(String(t.decision || '') + String(t.text || '')));
    let actions;
    if (t.needsMaterial || isPaidTicket) {
      actions = { mode: 'open-only', undoable: false, primary: null, secondary: null, sendBack: null, openFallback: true };
    } else if (t.needsDetail) {
      actions = {
        mode: 'approve-sendback',
        undoable: true,
        primary: null,
        secondary: { label: '不做', action: 'ticket-decide', payload: { floor: floorId, ticket: t.id, approve: false } },
        sendBack: { label: '补充说明并同意', placeholder: '补一句做到什么程度、结果放哪…', required: true, action: 'ticket-decide', payload: { floor: floorId, ticket: t.id, approve: true } },
        openFallback: true,
      };
    } else {
      actions = {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '同意，去做', detail: '交给本层执行，完成后自动送回来源层', recommended: true, action: 'ticket-decide', payload: { floor: floorId, ticket: t.id, approve: true } },
          { label: '不做', detail: '这张递单作废，来源层按现有材料继续', recommended: false, action: 'ticket-decide', payload: { floor: floorId, ticket: t.id, approve: false } },
        ],
        sendBack: null,
        openFallback: true,
      };
    }
    pushCard({
      id: floorId + ':ticket:' + t.id,
      kind: 'ticket',
      scope: 'floor',
      lane: 'ticket:' + t.id,
      at: Number.isFinite(t.at) ? t.at : null,
      actor: null,
      title: fromName ? '来自「' + fromName + '」的递单' : '跨层递单等你确认',
      summary,
      checking: null,
      basis: (basisText || t.needsMaterial || isPaidTicket) ? {
        ...(basisText ? { text: basisText } : {}),
        ...(t.needsMaterial ? { issues: ['需在任务页补充文献链接或导入本地材料'] } : isPaidTicket ? { issues: ['涉及计费或预算红线，请在任务页亲自确认'] } : {}),
      } : null,
      actions,
    });
  }

  if (f?.joint?.status === 'asked' && !splitNeeds(f.joint.review).length) {
    const why = scrub(f.joint.why || '', 240);
    pushCard({
      id: floorId + ':joint-plan:' + (f.joint.id || 'cur'),
      kind: 'joint-plan',
      scope: 'floor',
      lane: 'main',
      at: Number.isFinite(f.joint.at) ? f.joint.at : null,
      actor: null,
      title: '请确认联合训练方案',
      summary: scrub(why || '几个方向按这份方案一起训练，比分开跑更省机器', 160),
      checking: null,
      basis: why ? { text: why } : null,
      actions: {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '同意联合训练', detail: '几个方向按联合方案一起训练', recommended: true, action: 'research-joint', payload: { floor: floorId, joint: f.joint.id, approve: true } },
          { label: '先不联合', detail: '各方向照旧各做各的', recommended: false, action: 'research-joint', payload: { floor: floorId, joint: f.joint.id, approve: false } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  const reopenList = [];
  if (f?.pendingReopen) reopenList.push(f.pendingReopen);
  if (Array.isArray(f?.reopenQueue)) reopenList.push(...f.reopenQueue);
  if (Array.isArray(f?.reopenTickets)) reopenList.push(...f.reopenTickets);
  for (const rt of reopenList) {
    if (!rt?.id) continue;
    const note = scrub(rt.note || '', 240);
    const isPaidReopen = Boolean(rt.paid === true || PAID_REOPEN_RE.test(String(rt.reason || '')));
    pushCard({
      id: floorId + ':reopen:' + rt.id,
      kind: 'reopen',
      scope: 'floor',
      lane: 'main',
      at: Number.isFinite(rt.at) ? rt.at : null,
      actor: null,
      title: isPaidReopen ? '重开这一层涉及付费训练机，需单独确认' : '请确认是否重开这一层',
      summary: scrub(note || rt.reason || '其他楼层需要本层补充需求', 160),
      checking: null,
      basis: (note || isPaidReopen) ? {
        ...(note ? { text: note } : {}),
        ...(isPaidReopen ? { issues: ['涉及付费训练机（资金红线），请在任务页核对后亲自确认'] } : {}),
      } : null,
      actions: isPaidReopen ? {
        mode: 'open-only',
        undoable: false,
        primary: null,
        secondary: null,
        sendBack: null,
        openFallback: true,
      } : {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '批准重开这一层', detail: '重新打开这一层补做上述需求', recommended: true, action: 'floor-reopen', payload: { floor: floorId, approve: true, ticket: rt.id } },
          { label: '暂不重开', detail: '保持这一层已完成状态', recommended: false, action: 'floor-reopen', payload: { floor: floorId, approve: false, ticket: rt.id } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  if (f?.synthesisPending) {
    const summary = f.synthesisPending === 'stale'
      ? '综合时有新结果进来，可基于最新结论重写，不重跑实验'
      : '各方向结论已交齐，点重做综合即可提交给上一层';
    pushCard({
      id: floorId + ':synthesis',
      kind: 'synthesis',
      scope: 'floor',
      lane: 'main',
      at: null,
      actor: null,
      title: '跨方向综合尚未写成',
      summary,
      checking: null,
      basis: null,
      actions: {
        mode: 'choices',
        undoable: true,
        choices: [
          { label: '重做综合', detail: '用已交的结论重写综合，不重跑实验', recommended: true, action: 'research-redo-synthesis', payload: { floor: floorId } },
        ],
        sendBack: null,
        openFallback: true,
      },
    });
  }

  cards.sort((a, b) => {
    const pa = PRIORITY[a.kind] ?? 99;
    const pb = PRIORITY[b.kind] ?? 99;
    if (pa !== pb) return pa - pb;
    if ((b.at || 0) !== (a.at || 0)) return (b.at || 0) - (a.at || 0);
    return a.id.localeCompare(b.id);
  });
  return cards.slice(0, MAX_PENDING);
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

function buildLanes({ raw, view, s, d, r, plan, calls, review, search, pending, history, workingCount, waiting, waitingSlot, scrub }) {
  const byId = new Map();
  const STATUS_RANK = { working: 5, failed: 4, wait: 3, queued: 2, done: 1 };
  const roundNo = r?.n ?? 0;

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
    if (patch.provider) prev.provider = patch.provider;
    if (patch.model) prev.model = patch.model;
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
        status: m.state === 'done' ? 'done' : m.state === 'failed' ? 'failed' : m.state === 'accepting' ? 'wait' : m.state === 'reviewing' ? 'working' : 'queued',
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
        provider: c.reviewer || c.author || undefined,
        model: c.checkerModel || c.authorModel || undefined,
        status: st,
      }, true);
    }
  }
  if (Array.isArray(r?.fork?.children) && r.fork.children.length > 1) {
    for (const [i, c] of r.fork.children.entries()) {
      const st = c.failed ? 'failed' : c.done ? 'done' : c.queued ? 'queued' : (r.step === 'fork' && raw.running) ? 'working' : 'done';
      touch('fork:r' + roundNo + 'c' + i, {
        label: c.title || ('方案 ' + (i + 1)),
        provider: c.provider || c.who || undefined,
        model: c.model || undefined,
        status: st,
        lastAt: c.endedAt || c.log?.at(-1)?.at || 0,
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
        status: b.status,
        canDrop: busy,
        dropKey: busy ? 'ai:' + rawName : undefined,
        lastAt: b.startedAt ? b.startedAt + (b.elapsed || 0) : 0,
      }, true);
    }
  }
  if (review?.branches?.length) {
    for (const [i, b] of review.branches.entries()) {
      touch('seat:' + i, {
        label: b.name || ('审稿 ' + (i + 1)),
        provider: b.provider || undefined,
        model: b.model || undefined,
        status: b.status,
      }, true);
    }
    if (review.editor) {
      touch('editor', {
        label: '责编',
        provider: review.editor.provider || undefined,
        model: review.editor.model || undefined,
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
        status: 'working',
        lastAt: c.updatedAt || c.startedAt || 0,
      }, true);
    }
  }
  for (const p of pending) {
    if (p.lane && p.lane !== 'main') {
      touch(p.lane, {
        label: p.lane.startsWith('ticket:') ? '跨层递单' : undefined,
        status: p.kind === 'failed' || p.kind === 'stuck' ? 'failed' : 'wait',
        hasPending: true,
        lastAt: p.at || 0,
      }, true);
    }
  }

  // Pick top 5 parallel lanes: working > pending/wait/failed > queued > done
  const candidates = [...byId.values()].sort((a, b) => {
    const score = x => (x.status === 'working' ? 50 : x.hasPending ? 40 : x.status === 'failed' ? 35 : x.status === 'wait' ? 30 : x.status === 'queued' ? 20 : 10);
    if (score(b) !== score(a)) return score(b) - score(a);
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
    status: l.status,
    colorSlot: slotOf.get(l.id),
    ...(l.canDrop ? { canDrop: true, ...(l.dropKey ? { dropKey: l.dropKey } : {}) } : {}),
  }));

  // Compute 'main' trunk status
  const mainCall = calls.find(c => c.lane === 'main');
  const mainPending = pending.find(p => p.lane === 'main');
  const anyParallelWorking = parallelOut.some(l => l.status === 'working');
  const mainStatus = mainCall || (workingCount > 0 && !anyParallelWorking) ? 'working'
    : mainPending && ['failed', 'stuck'].includes(mainPending.kind) ? 'failed'
    : mainPending || waiting || waitingSlot ? 'wait'
    : raw.done || (plan?.steps?.length && plan.steps.every(st => st.state === 'done')) ? 'done'
    : 'queued';

  const mainLane = {
    id: 'main',
    label: '主线',
    kind: 'main',
    ...(mainCall?.provider ? { provider: mainCall.provider } : {}),
    ...(mainCall?.model ? { model: mainCall.model } : {}),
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
    const label = TOOL_LABELS[String(a.name).toLowerCase()] || TOOL_LABELS.other;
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

function buildStream({ raw, view, d, r, plan, calls, review, search, order, debate, tickets, history, pending, laneSet, now, scrub, forbid }) {
  const events = [];
  const seen = new Set();
  const roundNo = r?.n ?? 0;
  const resolveLane = lane => (lane && laneSet.has(lane) ? lane : 'main');
  const pendingByLane = new Map();
  for (const p of pending) {
    const l = resolveLane(p.lane);
    if (!pendingByLane.has(l)) pendingByLane.set(l, p.id);
  }

  const push = ev => {
    if (!ev || !ev.id || seen.has(ev.id)) return;
    seen.add(ev.id);
    ev.lane = resolveLane(ev.lane);
    if (!ev.pendingId && pendingByLane.has(ev.lane) && ['wait', 'failed', 'working'].includes(ev.state)) {
      ev.pendingId = pendingByLane.get(ev.lane);
    }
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
      actor: h.machine ? { machine: true } : (h.provider ? { provider: h.provider, ...(h.model ? { model: h.model } : {}) } : null),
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
      actor: c.provider ? { provider: c.provider, ...(c.model ? { model: c.model } : {}) } : null,
      title: scrub(c.task || '执行中', 80),
      ...(c.liveAction ? { subtitle: c.liveAction } : c.effort ? { subtitle: '强度 ' + c.effort } : {}),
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
          actor: st.run?.provider ? { provider: st.run.provider, ...(st.run.model ? { model: st.run.model } : {}) } : null,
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
        actor: st.run?.provider ? { provider: st.run.provider, ...(st.run.model ? { model: st.run.model } : {}) } : null,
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
        actor: st.output.provider ? { provider: st.output.provider, ...(st.output.model ? { model: st.output.model } : {}) } : null,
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
        actor: entry.ai ? { provider: entry.ai } : null,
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
        actor: entry.ai ? { provider: entry.ai } : null,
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
        actor: isSeed ? { machine: true } : (l.ai ? { provider: l.ai } : null),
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
        actor: b.provider ? { provider: b.provider, ...(b.model ? { model: b.model } : {}) } : null,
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
        actor: review.editor.provider ? { provider: review.editor.provider, ...(review.editor.model ? { model: review.editor.model } : {}) } : null,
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
        actor: b.provider ? { provider: b.provider } : null,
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

// Optional post-fusion helper if a caller attaches boardHistory after calling collaboration().
function enrichStream(collab, history = [], now = Date.now()) {
  if (!collab || !Array.isArray(history) || !history.length) return collab;
  const scrub = makeScrubber([]);
  const existingLanes = Array.isArray(collab.lanes) ? collab.lanes : [{ id: 'main', label: '主线', kind: 'main', status: 'queued', colorSlot: 0 }];
  const laneMap = new Map(existingLanes.map(l => [l.id, l]));
  const parallel = existingLanes.filter(l => l.id !== 'main');
  for (const h of history) {
    const lid = historyLane(h);
    if (lid === 'main' || laneMap.has(lid) || parallel.length >= MAX_LANES - 1) continue;
    const added = {
      id: lid,
      label: defaultLaneLabel(lid),
      kind: laneKindOf(lid),
      ...(h.provider ? { provider: h.provider } : {}),
      ...(h.model ? { model: h.model } : {}),
      status: normalizeStatus(h.status),
      colorSlot: 1,
    };
    parallel.push(added);
    laneMap.set(lid, added);
  }
  const slotOf = assignColorSlots(parallel);
  const lanes = [
    laneMap.get('main') || { id: 'main', label: '主线', kind: 'main', status: 'queued', colorSlot: 0 },
    ...parallel.map(l => ({ ...l, colorSlot: slotOf.get(l.id) })),
  ];
  const laneSet = new Set(lanes.map(l => l.id));
  const existingStream = Array.isArray(collab.stream) ? collab.stream : [];
  const seen = new Set(existingStream.map(e => e.id));
  const addedEvents = [];
  for (const [idx, h] of history.entries()) {
    const lane = historyLane(h);
    const id = h.id ? 'hist:' + h.id : 'hist:' + (h.machine ? 'train:' : 'row:') + lane + ':' + (h.queued || idx) + ':' + idx;
    if (seen.has(id)) continue;
    seen.add(id);
    const at = h.end || h.actions?.at(-1)?.at || h.start || h.queued || 0;
    const elapsedMs = Number.isFinite(h.start) && Number.isFinite(h.end) && h.end >= h.start
      ? h.end - h.start
      : (h.status === 'working' && Number.isFinite(h.start) && Number.isFinite(now) ? Math.max(0, now - h.start) : null);
    const tools = summarizeTools(h.actions);
    const kind = h.machine ? (h.status === 'failed' ? 'fail' : 'train')
      : h.status === 'working' ? 'working' : h.status === 'queued' ? 'start' : ['failed', 'cancelled'].includes(h.status) ? 'fail' : 'return';
    const badge = h.status === 'working' ? '进行中' : h.status === 'queued' ? '已开始'
      : ['failed', 'cancelled'].includes(h.status) ? '受阻' : h.machine && h.status === 'returned' ? '已通过' : '已交回';
    const state = h.status === 'working' ? 'working' : h.status === 'queued' ? 'queued'
      : ['failed', 'cancelled'].includes(h.status) ? 'failed' : 'done';
    addedEvents.push({
      id,
      at,
      lane: laneSet.has(lane) ? lane : 'main',
      kind,
      badge,
      state,
      actor: h.machine ? { machine: true } : (h.provider ? { provider: h.provider, ...(h.model ? { model: h.model } : {}) } : null),
      title: scrub(h.name || '模型调用', 80),
      ...(h.machine ? { subtitle: '训练机' } : {}),
      detail: (elapsedMs != null || tools.length || h.more) ? {
        ...(elapsedMs != null ? { elapsedMs } : {}),
        ...(tools.length ? { tools } : {}),
        ...(h.more ? { summary: '另有 ' + h.more + ' 次工具调用' } : {}),
      } : null,
    });
  }
  const stream = [...existingStream, ...addedEvents]
    .sort((a, b) => ((b.at || 0) - (a.at || 0)) || a.id.localeCompare(b.id))
    .slice(0, MAX_STREAM);
  return { ...collab, lanes, stream };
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
    const effort = a.effort ? String(a.effort).slice(0, 24) : undefined;
    const kind = (a.kind || a.step) ? String(a.kind || a.step).slice(0, 32) : undefined;
    return {
      provider: a.provider,
      model: a.model,
      startedAt: a.startedAt,
      task: scrub(documentOperations[a.step] || a.name || jobFor(f.template, a.kind || a.step) || '执行任务', 96),
      lane: callLane(a),
      ...(liveAction ? { liveAction } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      ...(effort ? { effort } : {}),
      ...(kind ? { kind } : {}),
    };
  });

  const r = s?.rounds?.at(-1);
  const work = [];
  function add(label, by, model, detail) {
    if (by && by !== 'app') work.push({ label, provider: by, model, detail: String(detail || '').slice(0, 160) });
  }
  if (s) {
    add('定路线图', s.roadmap?.by, s.roadmap?.model, s.roadmap?.goal);
    add('改配置', r?.change?.by, r?.change?.model, r?.change?.summary);
    add('审改动', r?.review?.by, r?.review?.model, r?.review?.verdict === 'ok' ? '通过' : '退回修改');
    add('写结论', r?.conclusion?.by, r?.conclusion?.model, r?.conclusion?.text);
    add('挑毛病', r?.critique?.by, r?.critique?.model, r?.critique?.verdict === 'ok' ? '通过' : '退回修改');
  } else if (d) {
    const c = d.paper?.sections?.[Math.min(d.paper.index, d.paper.sections.length - 1)] || d;
    add('起草', c.author, c.authorModel, c.title);
    add('复核', c.reviewer || c.checker, c.checkerModel, c.title);
  }
  // Put a completed action next to the corresponding step. A previous returned draft must not claim a retry.
  for (const step of plan?.steps || []) {
    const i = work.findIndex(a => a.label === step.name);
    if (step.state === 'done' && i >= 0) step.output = work.splice(i, 1)[0];
  }
  const last = Object.values(f.orders || {}).findLast(o => o.request === raw.id && o.steps?.length);
  const order = last && { planner: last.by?.provider, runner: last.runner?.provider, status: last.status,
    steps: last.steps.map(x => ({ action: String(x.action).slice(0, 160), result: String(x.result).slice(0, 120), done: x.done === true })) };
  const panel = d?.paper?.mockReview;
  const review = panel?.swarm && { ...panel.swarm, status: panel.status,
    branches: panel.swarm.branches.map(b => ({ ...b, summary: panel.panel?.find(x => x.name === b.name)?.summary })) };
  const { search, gather } = gathering(d);
  const meeting = s?.roadmap?.review;
  const debate = meeting?.items?.length ? { planner: meeting.planner, critic: meeting.critic, self: meeting.selfReview,
    items: meeting.items.map(x => ({ point: x.point, stance: x.stance, reply: x.reply, reason: x.reason, replyReason: x.replyReason })) } : null;
  const waiting = lookingUp(s) ? '等待文献回单，收到后核对证据'
    : s?.ask?.kind === 'transfer' ? '等待补单交付，再继续实验'
    : d?.waitingForTicket ? '等待其他楼层回单' : '';
  const claims = claimLinks(d?.paper);
  const waitingSlot = Boolean(s?.waitingSlot && s.status !== 'stopped');

  const tickets = Array.isArray(context.tickets) ? context.tickets : (Array.isArray(f.tickets) ? f.tickets : []);
  const history = Array.isArray(context.history) ? context.history : (Array.isArray(raw.history) ? raw.history : []);
  const floorNames = context.floorNames || {};

  const workingCount = computeWorkingCount({ raw, s, d, r, calls, search, review, plan, context });
  const rawPending = buildPending({ f, raw, view, s, d, r, calls, tickets, floorNames, context, scrub, forbid });
  const lanes = buildLanes({ raw, view, s, d, r, plan, calls, review, search, pending: rawPending, history, workingCount, waiting, waitingSlot, scrub });
  const laneSet = new Set(lanes.map(l => l.id));
  const pending = rawPending.map(p => (laneSet.has(p.lane) ? p : { ...p, lane: 'main' }));
  const stream = buildStream({ raw, view, d, r, plan, calls, review, search, order, debate, tickets, history, pending, laneSet, now: effectiveNow, scrub, forbid });

  // The card's name is this floor's goal alone, cut where a sentence or clause ends (17th run: it ran on into the project card's words).
  const title = clause(headline(raw.text), 60);
  return {
    title, claims, plan, calls, work, waiting, review, search, gather, order, debate, waitingSlot,
    checks: checks(s, d), ratings: results(s, cells),
    workingCount, pending, lanes, stream,
  };
}

module.exports = { collaboration, enrichStream, canQuickApproveRoadmap, ALLOWED_ACTIONS };
