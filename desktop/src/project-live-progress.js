'use strict';

// Keep project chat and the phone on the same projection. A floor name, chapter title,
// experiment title, streamed text or prompt can contain private material; none is needed here.
const { STEP_WORDS } = require('./research');
const safeId = (s) => typeof s === 'string' && /^[\w-]{1,100}$/.test(s);
const currentStates = new Set(['doing', 'wait', 'stuck']);
const levels = { survey: '调研层', research: '研究层', writing: '写作层' };
const stages = [
  '深度研究',
  '连接 Gemini 会员浏览器扩展',
  'Gemini 会员调研',
  '读最新论文',
  '判断值不值得做',
  '比较方案',
  '独立复核',
  '交给上一层',
  '起草定稿',
  '核稿',
  '汇总成稿',
  '你确认路线图',
  '定下一轮',
  ...Object.values(STEP_WORDS),
];
const documentOperations = {
  'correct-evidence': '证据与图表核查',
  'confirm-evidence': '证据与图表核查',
  'figure-meta-update': '证据与图表核查',
  'ai-disclosure-update': 'AI 披露检查',
  'checklist-evaluate': '报告清单检查',
  'checklist-update': '报告清单检查',
  'checklist-export': '导出报告清单',
  'export-zip': '导出归档',
  'export-repro-zip': '导出可复现归档',
};
const PRIVATE_RE = /(?<![A-Za-z0-9_./-])\/(?!\/)(?:[A-Za-z0-9_.-]+\/)+[^\s"'`)）]*|~\/[^\s"'`)）]+|[A-Za-z]:\\[^\s"'`]+|\\\\[^\s"'`]+|\S+@\S+\.\S+|-----BEGIN|```|\b(?:api[_-]?key|token|secret|password)\s*[:=]/i;
function safeLiveText(value, max, forbid = []) {
  const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!s || PRIVATE_RE.test(s)) return '';
  for (const raw of forbid) {
    const token = String(raw || '').trim();
    if (token.length >= 2 && s.includes(token)) return '';
  }
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function liveProgress(plans, floors, activities = []) {
  const rows = plans
    .filter((p) => safeId(p.request))
    .map((p) => ({
      template: 'planning',
      request: p.request,
      floor: null,
      name: p.label,
      providerName: p.providerName,
      state: 'doing',
      stepIndex: p.stepIndex,
      stepTotal: p.stepTotal,
      since: p.startedAt,
    }));
  for (const f of floors) {
    if (!Object.hasOwn(levels, f.template) || !safeId(f.id)) continue;
    const steps = f.steps?.steps || [];
    const index = steps.findIndex((step) => currentStates.has(step.state));
    const current = steps[index];
    const request = f.steps?.request;
    const activityRows = activities.filter(
      (a) => f.rooms?.some((room) => room.id === a.request) && safeId(a.request)
    );
    for (const a of activityRows) {
      const name = a.step === 'mock-review' ? '独立红队预审（Mock Review）' : a.step === 'paper-review' ? '专家团整篇审稿' : documentOperations[a.step];
      if (!name) continue;
      rows.push({
        template: f.template,
        floor: f.id,
        request: a.request,
        name,
        state: 'doing',
        stepIndex: 1,
        stepTotal: 1,
        since: a.startedAt,
      });
    }
    if (
      !current ||
      !safeId(request) ||
      f.state === 'done' ||
      f.rooms?.some((room) => room.id === request && room.done)
    )
      continue;
    const stageMatch = stages.find((label) => current.name.startsWith(label));
    let name = current.progressLabel || stageMatch;
    if (current.live && stageMatch && current.progressLabel && current.progressLabel === current.live.step) {
      name = stageMatch;
    }
    if (!name) name = levels[f.template] + '任务';
    const quotedTitles = [...String(current.name || '').matchAll(/[写试]「([^」]+)」/g)].map((m) => m[1]);
    const roundTitle =
      f.template === 'research' && typeof f.steps?.title === 'string' && f.steps.title.includes(' · ')
        ? f.steps.title.split(' · ').slice(1).join(' · ')
        : '';
    const forbid = [f.name, ...quotedTitles, roundTitle].filter(Boolean);
    const substep = current.live?.step ? safeLiveText(current.live.step, 60, forbid) : '';
    const basis = current.live?.basis ? safeLiveText(current.live.basis, 160, forbid) : '';
    rows.push({
      template: f.template,
      floor: f.id,
      request,
      name,
      state: current.state,
      stepIndex: index + 1,
      stepTotal: steps.length,
      since: current.since ?? null,
      ...(current.since == null && current.observedAt != null ? { observedAt: current.observedAt } : {}),
      ...(substep && substep !== name ? { substep } : {}),
      ...(basis ? { basis } : {}),
    });
  }
  return rows;
}

module.exports = { liveProgress, documentOperations };
