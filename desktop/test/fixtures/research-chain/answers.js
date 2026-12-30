'use strict';
// Offline responses belong to this table, not to provider-specific branches in fake-ai.js.
// The source/token pairs are a contract with the real prompts. Dynamic handlers only
// substitute request-specific IDs, rubric scales, or small fixture files.
const SOURCE = '固定初速度可以比较制动效果。提高力矩受设备限制。因果识别尚待验证。结论仅适用于合成场景。';
const ANSWERS = [
  {
    marker: 'MEND_JSON',
    heads: ['一个自动干活的软件有一步没做成。'],
    source: 'mender.js',
    token: '<<<MEND_JSON',
    value: {
      why: '缺少支持结论的证据',
      how: '换个查证方向',
      fix: '只用已核对的来源，缺证据的说法列为待实验验证。',
      code: true,
      person: false,
    },
  },
  {
    marker: 'PANEL_CRITIC_JSON',
    heads: ['只读会审。', '现在只有一家 AI。假如你是挑毛病的人'],
    source: 'planning-review.js',
    token: '只输出 <<<PANEL_CRITIC_JSON',
    value: {
      items: [
        {
          point: '验收办法',
          stance: 'agree',
          reason: '每项都有可检查的标准',
          topic: 'detail',
        },
      ],
    },
  },
  {
    marker: 'PANEL_REPLY_JSON',
    heads: ['对下面的会审意见逐条拍板'],
    source: 'planning-review.js',
    token: '只输出 <<<PANEL_REPLY_JSON',
    value: { replies: [{ n: 1, reply: 'adopt', replyReason: '已核对' }] },
  },
  {
    marker: 'SURVEY_PLAN_JSON',
    source: 'research-guidance.js',
    token: '只返回 <<<SURVEY_PLAN_JSON',
    value: {
      action: 'search',
      reason: '核对机器人制动的公开基线',
      kind: 'academic',
      queries: ['robot braking'],
      counterQueries: [],
      webQueries: [],
      platformQueries: { code: [], model: [], dataset: [], pitfall: [] },
      indexes: ['openalex'],
      platforms: [],
      since: 2020,
      limit: 3,
      snowball: false,
    },
  },
  {
    marker: 'QUERIES_JSON',
    source: 'field-papers.js',
    token: '用 <<<QUERIES_JSON',
    value: ['robot braking'],
  },
  {
    marker: 'READING_JSON',
    heads: ['先做第一遍鸟瞰'],
    source: 'research-reading.js',
    token: '返回 <<<READING_JSON',
    value: [1, 2, 3].map((n) => ({
      n,
      action: 'read',
      reason: '直接回答机器人制动问题的合成资料',
    })),
  },
  {
    marker: 'PAPERS_JSON',
    heads: ['下面是几篇论文的内容'],
    source: 'field-papers.js',
    token: '用 <<<PAPERS_JSON',
    value: [1, 2, 3].map((n) => ({
      n,
      title: 'Synthetic robot braking ' + n,
      year: 2025,
      method: 'fixed initial speed',
      data: 'synthetic trajectories',
      result: 'fixed initial speed permits comparison',
      limits: 'simulation only',
      relevance: 'robot braking',
    })),
  },
  {
    marker: 'FIELD_JSON',
    source: 'field-papers.js',
    token: '用 <<<FIELD_JSON',
    handler: 'field',
  },
  {
    marker: 'CRITIQUE_JSON',
    source: 'field-papers.js',
    token: '用 <<<CRITIQUE_JSON',
    handler: 'critique',
  },
  {
    marker: 'DOCUMENT_JSON',
    source: 'documents.js',
    token: '用 <<<DOCUMENT_JSON',
    handler: 'document',
  },
  {
    marker: 'OFFICE_ORDER_JSON',
    heads: ['你是本层拍板方。'],
    source: 'floor-orders.js',
    token: '只返回 <<<OFFICE_ORDER_JSON',
    value: {
      steps: [{ action: '按已经批准的计划核对合成记录', result: '本轮记录或本章' }],
      files: ['rewards.py', 'super_agent_eval.py'],
    },
  },
  {
    marker: 'ROADMAP_JSON',
    source: 'research.js',
    token: "'<<<ROADMAP_JSON",
    handler: 'roadmap',
  },
  {
    marker: 'RESULT_JSON',
    source: 'research.js',
    token: "'<<<RESULT_JSON",
    handler: 'change',
  },
  {
    marker: 'REVIEW_JSON',
    source: 'research.js',
    token: "'<<<REVIEW_JSON",
    value: { verdict: 'ok', problems: [] },
  },
  {
    marker: 'CONCLUSION_JSON',
    source: 'research.js',
    token: "'<<<CONCLUSION_JSON",
    value: {
      conclusion: '逐种子记录已保存，比较基线与改进方法。',
      options: [{ title: '调整制动系数', what: '仅调整制动系数，保留评估与种子。' }],
      recommended: 0,
    },
  },
  {
    marker: 'CHAPTER_JSON',
    heads: ['论文分章写作 · '],
    source: 'paper-work.js',
    token: '用 <<<CHAPTER_JSON',
    handler: 'chapter',
  },
  {
    marker: 'FIGURE_JSON',
    heads: ['论文方法流程图 · 画'],
    source: 'paper-method-figure.js',
    token: '<<<FIGURE_JSON',
    value: {
      caption: '合成制动记录的对照流程',
      nodes: [
        { id: 'log', label: '合成制动记录', kind: 'input' },
        { id: 'fix', label: '固定初速度', kind: 'ours' },
        { id: 'score', label: '制动距离评估', kind: 'output' },
      ],
      edges: [
        { from: 'log', to: 'fix' },
        { from: 'fix', to: 'score' },
      ],
    },
  },
  {
    marker: 'FIGURE_CHECK',
    heads: ['论文方法流程图 · 核对'],
    source: 'paper-method-figure.js',
    token: '<<<FIGURE_CHECK',
    value: { pass: true, note: '部件和流向与代码一致' },
  },
  {
    marker: 'LAYOUT_JSON',
    heads: ['论文排版检查'],
    source: 'paper-layout.js',
    token: '<<<LAYOUT_JSON',
    handler: 'layout',
  },
  {
    marker: 'claim-verdict',
    source: 'paper-mock-review.js',
    token: '仅根据给出的原文判定单条论断',
    plain: true,
    value: { verdict: 'supported' },
  },
  {
    marker: 'SEAT_REVIEW_JSON',
    heads: ['你是期刊投稿前模拟审稿专家团里的'],
    source: 'paper-mock-review.js',
    token: '用 <<<SEAT_REVIEW_JSON',
    handler: 'seat',
  },
  {
    marker: 'PAPER_REVIEW_JSON',
    heads: ['你是这次投稿前模拟审稿的责任编辑'],
    source: 'paper-mock-review.js',
    token: '用 <<<PAPER_REVIEW_JSON',
    handler: 'editor',
  },
  {
    marker: 'IDEA_JSON',
    source: 'idea-guide.js',
    token: "'<<<IDEA_JSON",
    legacy: true,
  },
  {
    marker: 'OUTLINE_JSON',
    source: 'ipc/work-outline-ipc.js',
    token: "'<<<OUTLINE_JSON",
    legacy: true,
  },
  {
    marker: 'COORD_JSON',
    source: 'coordinator.js',
    token: "'<<<COORD_JSON",
    value: { action: 'answer', reply: '请查看当前研究记录。' },
  },
  {
    marker: 'heard-first',
    source: 'heard-first.js',
    token: '，只回复 do；',
    plain: true,
    value: 'do',
  },
  {
    marker: 'align',
    source: 'align.js',
    token: '请判断它会不会影响下面这些还没做完的事',
    plain: true,
    value: { affected: [] },
  },
  {
    marker: 'directions',
    source: 'research-offices.js',
    token: '只做科研方向设计',
    plain: true,
    handler: 'directions',
  },
  {
    marker: 'plan-review',
    source: 'research-mock-review.js',
    token: '立项前模拟二号审稿人',
    plain: true,
    handler: 'planReview',
  },
  {
    marker: 'ticket-plan',
    source: 'floor-tickets.js',
    token: '你是收单层的拍板方',
    plain: true,
    value: {
      status: 'accept',
      reason: '复用本项目的合成制动资料',
      steps: ['核对制动周报的原文'],
      sources: ['[[制动周报.md]]'],
      search: 'robot braking',
      alternative: 'robot stopping',
      limit: 1,
      minimum: 1,
      paid: false,
      answer: '固定初速度可以比较制动效果。提高力矩受设备限制。',
    },
  },
];

function identify(input) {
  // Material can mention an opening delimiter, or even quote a complete report.
  // Tasks which put material after their output instruction have a fixed header;
  // validate their complete protocol without letting the material choose a task.
  const protocols = [...input.matchAll(/<<<([A-Z][A-Z0-9_]*)\b(?:(?!<<<)[\s\S])*?\1>>>/g)].map((m) => m[1])
    .filter((name) => !['ASK_FLOOR', 'PROJECT_QUERY'].includes(name));   // asking another floor (floor-ask.js) or looking something up (coordinator-lookup.js) is optional, never the task itself
  const headed = ANSWERS.find((answer) => answer.heads?.some((head) => input.trimStart().startsWith(head)));
  if (headed) return protocols.includes(headed.marker) ? headed : null;
  const marker = protocols.at(-1);
  if (marker) return ANSWERS.find((answer) => answer.marker === marker) || null;
  if (/<<<[A-Z]/.test(input)) return null;
  return ANSWERS.find((answer) => answer.plain && input.includes(answer.token)) || null;
}
function isReview(input, marker, write) {
  if (write) return false;
  if (marker === 'CHAPTER_JSON') return input.trimStart().startsWith('论文分章写作 · 独立复核');
  if (marker === 'DOCUMENT_JSON') return /独立检查|核对引用/.test(input);
  return ['claim-verdict', 'CRITIQUE_JSON', 'REVIEW_JSON', 'SEAT_REVIEW_JSON', 'PAPER_REVIEW_JSON', 'plan-review'].includes(marker);
}
module.exports = { ANSWERS, SOURCE, identify, isReview };
