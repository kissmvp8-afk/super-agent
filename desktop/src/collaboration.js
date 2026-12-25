'use strict';

// Extra detail for the desktop board only. No logs, prompts, commands, approval details or raw measurements.
const { floorSteps } = require('./floor-steps');
const { results } = require('./research-feedback');
const { documentOperations } = require('./document-operations');
const { jobFor } = require('./floor-office');
const { clause, headline } = require('./text-cut');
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

function collaboration(f, raw, view, cells, key, now, context = {}) {
  const s = raw.research, d = raw.document;
  const plan = f.state === 'shell' ? null : floorSteps({ ...context, template: f.template, routine: f.routine,
    rooms: [raw], key: key && key + '\nroom:' + raw.id, now });
  const calls = (view.activity || []).map(a => ({
    provider: a.provider, model: a.model, startedAt: a.startedAt,
    task: String(documentOperations[a.step] || a.name || jobFor(f.template, a.kind || a.step) || '执行任务').slice(0, 96),
  }));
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
  const claims = require('./claim-links').claimLinks(d?.paper);
  // The card's name is this floor's goal alone, cut where a sentence or clause ends (17th run: it ran on into the project card's words).
  const title = clause(headline(raw.text), 60);
  return { title, claims, plan, calls, work, waiting, review, search, gather, order, debate, waitingSlot: Boolean(s?.waitingSlot && s.status !== 'stopped'), checks: checks(s, d), ratings: results(s, cells) };
}

module.exports = { collaboration };
