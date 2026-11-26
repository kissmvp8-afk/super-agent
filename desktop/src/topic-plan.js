'use strict';
// One-click "研究课题" (research topic) blueprint planner: turns a single-sentence goal
// (e.g. 「让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文」) into the three starter floors
// (1F 调研层 -> 2F 研究层 -> 3F 写作层) and each floor's first concrete request.
// Uses the connected planning AI when available and falls back deterministically if offline
// or if the AI omits the structured block, so the user never hits a dead end.

const path = require('node:path');

const TOPIC_START = '<<<TOPIC_JSON';
const TOPIC_END = 'TOPIC_JSON>>>';

const RESEARCH_TOPIC_FLOORS = Object.freeze([
  Object.freeze({ template: 'survey', name: '调研层' }),
  Object.freeze({ template: 'research', name: '研究层' }),
  Object.freeze({ template: 'writing', name: '写作层' }),
]);

const TOPIC_HINT = /论文|课题|研究|实验|调研|消融|训练|奖励函数|强化学习|\bRL\b|isaac|sim2real|benchmark/i;
const looksLikeResearchTopic = text => TOPIC_HINT.test(String(text || ''));

function cleanLine(value, max = 300) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

// Derive a short, safe project folder name from a one-sentence goal when the user skips naming it.
function inferTopicName(goal) {
  const raw = cleanLine(String(goal || ''), 80)
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/^(请|帮我|我想|我要|想|让|把|关于|做一个|做个|研究一下|研究)+/, '')
    .split(/[，。！？；,\n]/)[0]
    .trim();
  const short = raw.slice(0, 16).replace(/[\s.]+$/g, '').trim();
  return short.length >= 2 ? short : '研究课题';
}

function fallbackTopicPlan(goal) {
  const full = cleanLine(String(goal || ''), 600);
  const core = full.replace(/[，,]?\s*(并|然后|最后)?\s*(写成|整理成|输出|撰写).*?(论文|报告)[。！!]?$/, '').trim() || full;
  const short = core.slice(0, 48);
  return [
    {
      template: 'survey',
      name: '调研层',
      goal: cleanLine('调研「' + short + '」的可行方案、关键指标与可复核出处', 240),
      request: cleanLine('针对目标「' + full + '」，比较 2～3 种可行方案、关键参数或基准方法及取舍，给出推荐实验方向并列出可复核出处，作为研究层路线图的输入。', 600),
    },
    {
      template: 'research',
      name: '研究层',
      goal: cleanLine('围绕「' + short + '」设定量化门槛并迭代实验直至达标', 240),
      request: cleanLine('基于调研层结论，围绕「' + core + '」拟定实验路线图、指标门槛与评估脚本，跑基线并按轮次调优直至达标。', 600),
    },
    {
      template: 'writing',
      name: '写作层',
      goal: cleanLine('结合调研出处与研究层真实实验记录撰写论文', 240),
      request: cleanLine('围绕目标「' + full + '」，综合调研层出处与研究层真实实验数据及曲线撰写论文初稿，所有数字均须来自实验记录并标明来源。', 600),
    },
  ];
}

function topicPrompt(goal) {
  const cleanGoal = cleanLine(String(goal || ''), 600);
  return [
    '你是 Super Agent 的楼总管，正在帮不懂开发的用户用「研究课题」模板一键建三层楼：',
    '1. 1 楼调研层（survey）：先比较 2～3 种主流方案/方法，选出最适合做实验的方向，整理可复核出处。',
    '2. 2 楼研究层（research）：吃进调研层的结论，设定可量化的指标门槛和实验路线图，跑受控实验直到达标。',
    '3. 3 楼写作层（writing）：吃进调研层的出处和研究层的真实实验数据与曲线，写成论文或技术报告。',
    '用户给的一句话总目标：',
    '<<<目标\n' + cleanGoal + '\n目标>>>',
    '请把这句话拆成这三层各自的一句话层目标（goal）和第一条具体需求（request），用大白话写，让用户扫一眼就能确认开工。',
    '请严格只输出一个 JSON 对象，放在下面两行标记之间：',
    TOPIC_START,
    JSON.stringify({
      floors: [
        { template: 'survey', name: '调研层', goal: '一句话层目标', request: '1 楼调研层的第一条具体需求' },
        { template: 'research', name: '研究层', goal: '一句话层目标', request: '2 楼研究层的第一条具体需求' },
        { template: 'writing', name: '写作层', goal: '一句话层目标', request: '3 楼写作层的第一条具体需求' },
      ],
    }),
    TOPIC_END,
  ].join('\n\n');
}

function parseTopicPlan(output, goal) {
  const base = fallbackTopicPlan(goal);
  const text = String(output || '');
  const s = text.lastIndexOf(TOPIC_START);
  const e = s >= 0 ? text.indexOf(TOPIC_END, s + TOPIC_START.length) : -1;
  if (s < 0 || e < 0) return base;
  let parsed;
  try { parsed = JSON.parse(text.slice(s + TOPIC_START.length, e).trim()); } catch { return base; }
  const list = Array.isArray(parsed && parsed.floors) ? parsed.floors : [];
  if (!list.length) return base;
  return RESEARCH_TOPIC_FLOORS.map((spec, idx) => {
    const found = list.find(item => item && item.template === spec.template) || list[idx] || {};
    const fb = base[idx];
    return {
      template: spec.template,
      name: cleanLine(found.name, 30) || spec.name,
      goal: cleanLine(found.goal, 260) || fb.goal,
      request: cleanLine(found.request, 800) || fb.request,
    };
  });
}

async function planResearchTopic({ goal, folder = '', runAI = null, who = null }) {
  const cleanGoal = cleanLine(String(goal || ''), 600);
  if (!cleanGoal) throw new Error('请先说一句课题目标');
  const maker = typeof who === 'function' ? who()?.maker : null;
  if (maker && typeof runAI === 'function') {
    try {
      const res = await runAI(maker, topicPrompt(cleanGoal), {
        mode: 'plan',
        activity: { folder, request: 'topic-plan', step: 'plan', name: '拆解研究课题' },
        purpose: (folder ? path.basename(folder) + ' · ' : '') + '拆解研究课题三层需求',
      });
      const out = typeof res === 'string' ? res : (res && (res.tail || res.output)) || '';
      return { goal: cleanGoal, floors: parseTopicPlan(out, cleanGoal), by: maker };
    } catch {
      /* AI unavailable or busy: fall back cleanly so the user can still review & edit */
    }
  }
  return { goal: cleanGoal, floors: fallbackTopicPlan(cleanGoal), by: null };
}

module.exports = {
  RESEARCH_TOPIC_FLOORS,
  TOPIC_START,
  TOPIC_END,
  looksLikeResearchTopic,
  inferTopicName,
  fallbackTopicPlan,
  topicPrompt,
  parseTopicPlan,
  planResearchTopic,
};
