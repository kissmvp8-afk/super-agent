'use strict';

// A vote belongs to a specific delivered result. The renderer only sends its opaque key.
// Re-read the current record on submit so a refresh, relay or new round can't move the vote.
const { createHash } = require('node:crypto');
const { PROVIDERS } = require('./providers');
const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const labels = { research: '路线图', coder: '实验代码', analysis: '结果分析' };

function results(state, cells) {
  if (!state || !cells?.available) return [];
  const r = state.rounds?.at(-1);
  const reasons = { research: state.roadmapRouting, coder: r?.changeRouting, analysis: r?.analysisRouting };
  const entries = [
    ['research', state.roadmap, state.roadmap?.goal && [state.roadmap.goal, state.roadmap.thresholds, state.roadmap.train, state.roadmap.eval]],
    ['coder', r?.change, r?.change?.commit],
    ['analysis', r?.conclusion, r?.conclusion?.text],
  ];
  return entries.flatMap(([kind, record, content]) => {
    if (!content || !PROVIDERS.some(p => p.id === record.by)) return [];
    const provider = record.by, model = record.model || null;
    const key = hash([state.folder, state.request, kind, kind === 'research' ? null : r.n, provider, model, content]);
    const cell = { kind: 'rating-' + kind, role: 'plan', difficulty: 'normal', provider, model };
    const counts = cells.counts(cell, 'accepted');
    const review = kind === 'coder' ? r.review : kind === 'analysis' ? r.critique : null;
    const first = review?.by && review.by !== 'app' && review.by !== provider ?
      ({ ok: 'success', changes: 'failure' })[review.verdict] || 'unknown' : 'unknown';
    return [{ kind, first, label: labels[kind], provider, model, key, reason: reasons[kind], vote: cells.rating(key),
      positive: counts.success, total: counts.success + counts.failure }];
  });
}

function rate(state, cells, key, vote) {
  if (!['success', 'failure', 'unknown'].includes(vote)) throw Error('请选择评价或撤回');
  const result = results(state, cells).find(item => item.key === key);
  if (!result) throw Error('成果已经更新或成绩暂不可用，请刷新后重试');
  cells.setRating(result, vote);
  if (!cells.available) throw Error('本机评价保存失败');
}

// Deliberate feedback is separate from automatic acceptance. Compare like tasks and models only.
// Unknown and withdrawn votes don't count. Leave the existing dispatch in charge on ties.
function preference(kind, candidates, cells) {
  if (!cells?.available || !Object.hasOwn(labels, kind) || candidates.length < 2) return null;
  const ranked = candidates.map(job => {
    const { success, failure } = cells.counts({ kind: 'rating-' + kind, role: 'plan', difficulty: 'normal',
      provider: job.provider, model: job.model }, 'accepted');
    const total = success + failure;
    return { job, score: total < 3 ? 0.5 : (success + 1) / (total + 2), total, success };
  }).sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (best.score <= 0.5) {
    const last = ranked.at(-1);
    if (last.score >= 0.5 || best.score !== 0.5 || ranked[1].score === best.score) return null;
    return { ...best.job, reason: '其他可选模型的' + labels[kind] + '评价中，需改进多于满意，试用这款模型' };
  }
  if (best.score === ranked[1].score) return null;
  return { ...best.job, reason: '近 90 天，你对这款模型的' + labels[kind] + '评价中有 ' + best.success + '/' + best.total + ' 次满意' };
}

module.exports = { results, rate, preference };
