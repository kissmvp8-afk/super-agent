'use strict';
const fs = require('node:fs'),
  path = require('node:path');
const { SOURCE } = require('./answers');
const { venues } = require('../../../src/data/review-rubrics.json');
const marked = (marker, value) => `<<<${marker}\n${JSON.stringify(value)}\n${marker}>>>\n`;
const FIELD = {
  landscape: '固定初速度便于对照合成机器人制动方案 [1]。',
  done: ['已报告合成轨迹 [1]'],
  gaps: ['制动系数的影响需要验证 [1]'],
  verdict: 'worth',
  reason: '现有资料支持进一步对照验证。',
  suggestion: '',
  value: {
    novelty: { score: 4, reason: '已有工作只固定了初速度', nearest: [{ ref: '[1]', diff: '没有比较制动系数' }] },
    significance: { score: 4, reason: '制动距离影响安全', refs: ['[1]'] },
    feasibility: { score: 4, reason: '合成数据即可', refs: ['[2]'] },
    scoop: { score: 4, reason: '近期没看到同类比较', refs: ['[3]'] },
    contribution: '比较不同制动系数在固定初速度下的制动距离',
    collisionQueries: [],
  },
};
const COMMENT = {
  kind: 'writing',
  section: '讨论',
  comment: '请在讨论中说明结论仅适用于合成场景。',
  severity: 'low',
};
const handlers = {
  layout: ({ input }) => ({ seen: Number(/的 (\d+) 页图片/.exec(input)[1]), issues: [] }),
  directions: ({ input }) => ({
    directions: [
      {
        direction: '制动',
        goal: (input.includes('线下采集支线') ? '线下采集支线：' : '') + '比较机器人制动的合成记录',
        shared: [],
      },
    ],
  }),
  field: ({ input }) => ({
    ...FIELD,
    ...(input.includes('换角度支线')
      ? {
          verdict: 'pivot',
          reason: '应先明确合成场景的边界。',
          suggestion: '先固定初速度比较合成记录。',
        }
      : {}),
  }),
  critique: ({ input }) =>
    input.includes('研究负责人的判断')
      ? { agree: true, note: '判断与所读原文相符。', missingQueries: [], value: Object.fromEntries(['novelty', 'significance', 'feasibility', 'scoop'].map(k => [k, { score: 4, reason: '与原文相符' }])) }
      : { verdict: 'ok', problems: [] },
  document: ({ review }) =>
    review
      ? {
          pass: true,
          note: '逐项对过合成资料',
          checks: [
            {
              option: '控制初速度',
              term: '固定初速度',
              source: 'S1',
              quote: SOURCE,
              reason: '统一初态',
            },
            {
              option: '提高力矩',
              term: '提高力矩',
              source: 'S1',
              quote: SOURCE,
              reason: '设备限制',
            },
          ],
        }
      : {
          chosen: '控制初速度',
          options: [
            { title: '控制初速度', tradeoff: '可以比较制动效果' },
            { title: '提高力矩', tradeoff: '设备限制' },
          ],
          reason: '按可核对的资料验证。',
          sources: ['制动周报'],
        },
  roadmap: ({ input }) => ({
    goal: '比较机器人制动的合成记录',
    notes: '合成数据，不涉及人或动物。',
    thresholds: [
      {
        key: 'brake_distance',
        label: '刹车距离',
        op: '<=',
        target: 0.5,
        unit: '米',
      },
    ],
    ...(input.includes('线下采集支线')
      ? {
          collection: 'manual',
          instrument: '录入合成的独立样本读数，每行一个编号。',
        }
      : { train: 'python3 train.py', eval: 'python3 evaluate.py' }),
    ethics: {
      involvesHuman: false,
      involvesAnimal: false,
      involvesSensitivePersonalData: false,
      involvesHighRiskAlgorithm: false,
      why: '只使用离线合成数值。',
    },
    power: { applicable: false, why: '本例只验证固定三颗种子的计算流程。' },
  }),
  change: ({ input }) => {
    fs.writeFileSync('super_agent_eval.py', '# 合成评估入口由 evaluate.py 提供\n');
    if (!input.includes('第 0 轮（基线）')) fs.writeFileSync('rewards.py', 'BRAKE = 2.0\n');
    return { summary: '仅调整制动系数，保留评估脚本。' };
  },
  chapter: ({ input, review, work }) => {
    if (review) {
      const body = input.split('待审正文：')[1]?.split('\n用 <<<CHAPTER_JSON')[0] || '';
      return {
        pass: true,
        note: '论断逐字对应给定资料',
        sourceChecks: [...body.matchAll(/\[\[(S\d+)\]\]/g)].map((m) => ({
          id: m[1],
          supported: true,
          evidence: SOURCE,
        })),
        expertChecks: [],
      };
    }
    const chapter = /本章：([^\n]+)/.exec(input)?.[1];
    const bad = path.join(work, 'bad-claim-written');
    if (chapter === '实验' && !fs.existsSync(bad)) {
      fs.writeFileSync(bad, 'written');
      return { body: '刹车距离为 99 米。[[S1]]' };
    }
    const revised = input.includes('用户修改意见') || input.includes('请在讨论中说明');
    return {
      body:
        chapter === '实验'
          ? '固定初速度可以比较制动效果。[[S1]] {{F1}}。'
          : chapter === '讨论' && revised
            ? '固定初速度可以比较制动效果。[[S1]] 结论仅适用于合成场景。[[S1]]'
            : chapter === '方法'
              ? '因果识别尚待验证。[[S1]]'
              : '固定初速度可以比较制动效果。[[S1]]',
    };
  },
  seat: ({ input }) => {
    const seat = /\{seat:"([a-z]+)"/.exec(input)?.[1];
    return {
      seat,
      recommendation: seat === 'writing' ? 'minor' : 'accept',
      comments: seat === 'writing' ? [COMMENT] : [],
      summary: '已核对本席位负责的内容。',
    };
  },
  editor: (context) => ({
    ...rubric(context.input),
    decision: 'minor',
    comments: [{ ...COMMENT, from: ['writing'] }],
    rulings: [
      {
        issue: COMMENT.comment,
        decision: 'adopt',
        why: '讨论应明确合成场景的适用范围。',
      },
    ],
    summary: '补充适用范围后可交付。',
  }),
  planReview: ({ input }) => {
    const r = rubric(input),
      v = venues.find((x) => x.id === r.venueId);
    return {
      ...r,
      fatalRisks: [1, 2, 3].map((n) => ({
        severity: 'medium',
        title: '合成验证边界 ' + n,
        why: '仅有合成轨迹，需要限定外推。',
        mitigation: '明确合成场景并报告独立种子。',
        rubricReason: v.fatalRejectReasons[0],
      })),
      limitationsCheck: '已列出合成验证的限制。',
    };
  },
};
function rubric(input) {
  const id = /"venueId":"([^"]+)"/.exec(input)?.[1];
  const v = venues.find((v) => v.id === id);
  if (!v) throw Error('夹具未知轨道 ' + id);
  return {
    venueId: id,
    overallScore: v.overallScale.values[0],
    dimensions: v.dimensions.map((d) => ({
      id: d.id,
      score: /^(\d+)-(\d+)$/.test(d.scale) ? Number(d.scale.split('-')[1]) : '良好',
      note: '合成证据与限定范围已列明。',
    })),
    notViolatingOfficialExclusions: true,
  };
}
function respond(answer, context) {
  if (answer.legacy) throw Error('科研六环未提供 ' + answer.marker + ' 的场景夹具');
  const value = answer.handler ? handlers[answer.handler](context) : answer.value;
  return answer.plain || answer.marker === 'OFFICE_ORDER_JSON'
    ? JSON.stringify(value) + '\n'
    : marked(answer.marker, value);
}
module.exports = { respond };
