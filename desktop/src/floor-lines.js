'use strict';
// 一层同时做着几件事（研究层的几个方向、开发层的几条需求……）时，每一件都交给白板（2026-12-26，需求单 453）。
// 以前一层只挑一件来画（floor-steps.js 的 current），别的看不见。只做着一件时没有 lines，照旧。
//
//   floorLines({ template, rooms, raw, stepsOf, nameOf }) -> [{ request, title, state, words, count, score?, best?, scale?, steps }] 或 []
//     rooms / raw: 一条需求一项（neighborhood.js）；stepsOf(i): 这一条自己的步骤（floor-steps.js floorSteps 的结果）
//   scoreOf(research) -> { key, label, unit, op, target, best, points: [{ n, v }] } 或 null：一个研究方向的主指标，每一轮一个点
const { primaryMetric, valueOf } = require('./research-report');
const { clause, headline } = require('./text-cut');
const compare = require('./renderer/line-compare');

const MOST = 12, POINTS = 24;

function scoreOf(state) {
  const metric = primaryMetric(state);
  if (!metric || !Array.isArray(state?.rounds)) return null;
  const points = state.rounds.filter(r => r && !r.ablationId && !r.basisChanged && Number.isInteger(r.n)).map(r => ({ n: r.n, v: valueOf(r, metric) })).filter(p => p.v !== null);
  if (!points.length) return null;
  const picked = points.find(p => p.n === state.best), values = points.map(p => p.v);
  return { ...metric, best: picked ? picked.v : metric.op === '>=' ? Math.max(...values) : Math.min(...values), points: points.slice(-POINTS) };
}

function stateOf(room, steps) {
  if (room.need) return room.need.kind === 'stuck' ? 'stuck' : 'wait';
  if (room.paused) return 'paused';
  if (room.running || room.retrying || room.fetching) return 'doing';
  if (steps.some(s => s.state === 'stuck')) return 'stuck';
  if (steps.some(s => s.state === 'wait')) return 'wait';
  return steps.some(s => s.state !== 'todo') ? 'rest' : 'todo';
}
function wordsOf(room, state, steps, research) {
  if (state === 'paused') return '已暂停';
  if (room.fetching) return '在等资料';
  if (room.retrying) return '自己在重试';
  if (state === 'todo') return '还没开始';
  const at = ['wait', 'stuck', 'doing'].map(k => steps.find(s => s.state === k)).find(Boolean) || steps.find(s => s.state !== 'done');
  const round = research?.rounds?.at(-1)?.n;
  return [Number.isInteger(round) ? (round ? '第 ' + round + ' 轮' : '基线') : '', (state === 'wait' ? '等你：' : '') + (at?.name || '')].filter(Boolean).join(' · ');
}

function floorLines({ template, rooms = [], raw = [], stepsOf, nameOf = () => '' }) {
  const open = rooms.map((room, i) => i).filter(i => raw[i] && !rooms[i].done);
  if (open.length < 2) return [];
  const lines = open.slice(0, MOST).flatMap(i => {
    const steps = stepsOf(i);
    if (!steps?.steps?.length) return [];
    const room = rooms[i], state = stateOf(room, steps.steps), score = template === 'research' ? room.score : null;
    return [{ request: room.id, title: nameOf(room.id) || clause(headline(raw[i].text || room.text || ''), 24) || '这件事', state, words: wordsOf(room, state, steps.steps, raw[i].research),
      ...(score ? { score } : {}), steps }];
  });
  if (lines.length < 2) return [];
  for (const group of compare.groups(lines)) {
    const best = compare.leader(group), scale = compare.scale(group);
    for (const x of group) { x.scale = scale; if (x.request === best) x.best = true; }
  }
  return lines;
}

module.exports = { floorLines, scoreOf };
