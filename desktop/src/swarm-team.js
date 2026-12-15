'use strict';
// 蜂群分工（2026-12-15 用户：「在使用蜂群的时候会创建哪些角色呢？比如 coordinator……就像反重力的蜂群」「这个协调者听从于这一层本身」）。
// /swarm N 开了几路，就把这几路排成一支小队，层是上级：
//   协调者  一位，听这一层的：按层定的路数（/swarm N、只并行哪一步、项目同时上限）分活，盯着各路，卡住的改单跑或重派，
//           做完收拢（研究按门槛挑最好的方案接回主线、多种子合并分析、分章合成全文、模块按依赖派下一个），交回这一层。
//           它是层自己的调度规则，不另外调 AI（不多花 token）；层说 /swarm off、换路数、只并行某一步，它照办。
//   执行者  每一路一位：写代码的模块、起草的章节、在试的方案（改配置、跑训练、写结论）、在跑的复现种子。
//   检查者  查别人的活，和写的不是同一家 AI：模块复核、章节核稿、研究的审改动和挑毛病；全文/结论之后还有审稿专家团、专家验收。
// 只读 swarm-view.js 算好的 lanes（每路带 role / who），不调 AI，电脑（现场、白板）和手机共用这份数据。
const ROLE = Object.freeze({ coordinator: '协调者', worker: '执行者', checker: '检查者' });
const MAX_MEMBERS = 12;

// What the coordinator gathers at the end, and who checks, on each kind of floor.
const GATHER = {
  modules: '按依赖派下一个模块，全部写完交回本层验收',
  chapters: '各章定稿后合成全文，交回本层',
  forks: '各方案做完按门槛挑最好的一个，接回主线',
  seeds: '各种子跑完合并成一次分析，交回本层',
};
const CHECKS = {
  modules: '每个模块写完由另一家 AI 复核',
  chapters: '每章由另一家 AI 核稿，全文再过审稿专家团',
  forks: '审改动、挑毛病，结论再过专家验收',
  seeds: '合并后的结论由挑毛病和专家验收把关',
};
const KIND_OF_SCOPE = { 开发多模块: 'modules', 论文分章: 'chapters', 多方案分叉: 'forks', 研究多方案: 'forks', 多种子复现: 'seeds', 研究多种子: 'seeds' };
function kindOf(sv, template) {
  if (KIND_OF_SCOPE[sv.scope]) return KIND_OF_SCOPE[sv.scope];
  return template === 'writing' ? 'chapters' : template === 'research' ? 'forks' : 'modules';
}

// What the coordinator is doing now, in one line.
function coordinatorDoing(sv, kind) {
  if (sv.status === 'done') return '已收拢，交回本层' + (sv.summary && /采用/.test(sv.summary) ? '：' + sv.summary.replace(/^分叉已完成，?/, '') : '');
  if (sv.status === 'active') {
    const waiting = (sv.lanes || []).filter(l => l.state === 'todo' && l.label !== '空闲槽位').length;   // an idle slot is not a lane waiting
    return '分了 ' + sv.active + ' 路，盯着进度' + (waiting ? '，' + waiting + ' 路排队' : '') + '；' + GATHER[kind];
  }
  return '待命：层开工后按 ' + sv.limit + ' 路分活';
}

// The team of one floor's swarm, or null when nothing goes side by side there (/swarm not set, or this floor does it in order).
// { lead: { says }, members: [{ role, title, name, who, task, doing, state }] }; members[0] is the coordinator.
function team(sv, template = null) {
  if (!sv || typeof sv !== 'object' || sv.status === 'unsupported' || !Number.isInteger(sv.limit) || (sv.limit < 2 && !(sv.lanes || []).length)) return null;
  const kind = kindOf(sv, template);
  const says = [sv.asked + ' 路', sv.only ? '只并行「' + sv.scope + '」' : '', sv.capReason || ''].filter(Boolean).join(' · ');
  const members = [{ role: 'coordinator', title: ROLE.coordinator, name: ROLE.coordinator, who: '本层调度', task: '听本层的：' + says,
    doing: coordinatorDoing(sv, kind), state: sv.status === 'done' ? 'done' : sv.status === 'active' ? 'doing' : 'todo' }];
  const lanes = (Array.isArray(sv.lanes) ? sv.lanes : []).filter(l => l && l.label);
  let w = 0, c = 0;
  for (const l of lanes) {
    const role = l.role === 'checker' ? 'checker' : 'worker';
    const name = ROLE[role] + ' ' + (role === 'checker' ? ++c : ++w);
    const doing = String(l.detail || '').replace(l.who ? ' · ' + l.who : /$^/, '');   // 「写代码 · Claude」: the AI is said once, in who
    members.push({ role, title: ROLE[role], name, who: l.who || '', task: l.label, doing, state: l.state || 'todo' });
  }
  // nothing handed out yet: the lanes the floor allows stand by
  if (!lanes.length && sv.status !== 'done') {
    for (let i = 0; i < Math.min(sv.limit, MAX_MEMBERS - 2); i++) members.push({ role: 'worker', title: ROLE.worker, name: ROLE.worker + ' ' + (i + 1), who: '', task: '待命', doing: '等协调者分活', state: 'todo' });
  }
  // there is always someone who checks: the checking lanes, or the standing check of this kind of floor
  if (!members.some(m => m.role === 'checker')) {
    members.push({ role: 'checker', title: ROLE.checker, name: ROLE.checker, who: '另一家 AI', task: CHECKS[kind], doing: sv.status === 'done' ? '查完了' : '等有活可查', state: sv.status === 'done' ? 'done' : 'todo' });
  }
  return { lead: { says }, members: members.slice(0, MAX_MEMBERS) };
}

// 「协 执 执 检」: one glyph per member for small avatars.
const GLYPH = { coordinator: '协', worker: '执', checker: '检' };

module.exports = { team, ROLE, GLYPH, GATHER, CHECKS };
