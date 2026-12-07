'use strict';

const DISTRICT = 'district-guide',
  PROJECT = 'project-guide',
  PLANNER = 'outline-planner';
const fields = {
  who: '给谁用',
  problem: '要解决什么',
  success: '怎么算成功',
  first: '第一版先做',
  skip: '第一版先不做',
};
const must = (text, rule) => ({ level: 'must', text, rule });
const guideChecks = [
  must('讲清给谁用、要解决什么问题', 'audience'),
  must('有一两条能验证的成功标准', 'success'),
  must('列出第一版做什么、先不做什么', 'scope'),
  { level: 'advice', text: '建议楼层和合适的专家', rule: 'team' },
];
const seeds = [
  {
    id: DISTRICT,
    name: '小区总管',
    templates: ['district'],
    triggers: ['电脑和手机首页；想试、想做的事进灵感箱，闲聊和问进度不建卡'],
    knowledge: [
      { text: '做工具往往还差给谁用，做研究往往还差怎么算成功。先从一件能验证的小事开始。', source: '起步' },
    ],
    checks: [
      must('知道用户想做什么，把原话和已有线索交给项目总管', 'idea-goal'),
      { level: 'advice', text: '只引导灵感和确认建项目；具体项目卡由项目总管整理', rule: 'handoff' },
    ],
  },
  {
    id: PROJECT,
    name: '项目总管',
    templates: ['project'],
    triggers: ['项目对话；未成型的念头放进本楼灵感角，明确的操作照常办理'],
    checks: guideChecks,
  },
  {
    id: PLANNER,
    name: '规划',
    templates: ['planning'],
    triggers: ['需求提交后拟大纲和复核'],
    checks: [
      must('每个模块都有能检查的验收标准', 'criteria'),
      must('各模块分工不重叠', 'distinct'),
      must('卡片上的成功标准都落在模块验收里', 'coverage'),
    ],
  },
];

// The shared note may only contribute conversational preferences to another building.
const sharedSetting = '场合：总管对话 · 说「你定吧」时先给可改的建议，少问一轮 · 用于：所有项目';
function conversationTaste(text) {
  if (/^(?:那就|这些|这次|剩下的都|都)?你(?:来)?(?:定|决定)(?:吧|就好)?[。！!\s]*$/.test(text)) return sharedSetting;
  if (/我(?:更)?喜欢|以后|今后|请先|习惯/.test(text)) {
    const order = /先猜再问|先猜.{0,6}再问/.test(text)
      ? '先说出猜测，再问我'
      : /先问.{0,6}再猜/.test(text)
        ? '先问我，再作猜测'
        : null;
    if (order) return '场合：总管对话（提问顺序） · ' + order + ' · 用于：所有项目';
    if (/先看样子|先定范围/.test(text))
      return (
        '场合：总管对话（定范围） · ' +
        (/先看样子/.test(text) ? '先看样子再定细节' : '先定范围再看样子') +
        ' · 用于：所有项目'
      );
  }
  return null;
}
function guidance(experts, id, projectName, shared = false) {
  const p = experts.get(id);
  if (p.problem) throw new Error(p.problem);
  const tastes = p.tasteEntries
    .filter((entry) => {
      if (shared || id === DISTRICT) return entry.scene.startsWith('总管对话') && entry.projects.includes('所有项目');
      return entry.projects.includes(projectName) || entry.projects.includes('所有项目');
    })
    .map(require('./expert-tastes').format);
  return {
    id,
    name: p.name,
    when: p.triggers,
    knowledge: p.knowledge.map((k) => k.text),
    tastes,
    // Old managed notes may still carry the former shared checklist. Keep handwritten additions; move only the known
    // built-in project-card requirements out of the district's remit without rewriting the person's notes.
    checks: id === DISTRICT ? p.checks.filter(c => !['audience', 'success', 'scope', 'team'].includes(c.rule)) : p.checks,
    ...(p.ideas?.grown ? { 已引导的项目: { 总数: p.ideas.grown, 研究类: p.ideas.researchProjects || 0 } } : {}),
  };
}

function historyText(stats) {
  if (!stats) return '';
  return (
    '\n引导过 ' +
    stats.total +
    ' 个想法，已长成 ' +
    stats.grown +
    ' 个，已归档 ' +
    stats.archived +
    ' 个，灵感箱里还有 ' +
    stats.open +
    ' 个。' +
    (stats.outcomes || [])
      .map(
        (x) =>
          '\n' +
          { open: '在聊', planting: '正在交接', grown: '已长成', archived: '已归档' }[x.status] +
          '：[[' +
          x.file.slice(0, -3) +
          '|' +
          x.title +
          ']]',
      )
      .join('') +
    (stats.corrections.length ? '\n' + stats.corrections.map((x) => '猜测修正：' + x).join('\n') : '')
  );
}
module.exports = {
  DISTRICT,
  PROJECT,
  PLANNER,
  fields,
  seeds,
  sharedSetting,
  conversationTaste,
  guidance,
  historyText,
};
