'use strict';

const { RANKING, modelFor } = require('./providers');
const { rateOf } = require('./costs');
const { selectCritic } = require('./planning-review');

const DEFAULT_RESEARCH = Object.freeze({ provider: 'codex', model: 'astra' });

function selectJob(kind, { settings, agents, available = () => true, cells, exclude = [] }) {
  const connected = agents().map((a) => a.id);
  const eligible = RANKING.plan.filter((id) => connected.includes(id) && available(id) && !exclude.includes(id));
  if (!eligible.length) throw new Error('请先连接一位有额度的 AI');
  const research = settings.roles.research || DEFAULT_RESEARCH;
  const plan = { provider: settings.roles.plan || 'claude', model: modelFor(settings.roles.plan || 'claude', 'hard') };
  const runner = kind === 'runner';
  const preferred = runner ? settings.roles.runner : kind === 'research' ? research : plan;
  const fallback = runner ? null : kind === 'research' ? plan : research;
  const job = [preferred, fallback].find((j) => j && eligible.includes(j.provider));
  if (job) return assignment(job);
  const candidates = eligible.map((provider) => {
    const model = modelFor(provider, runner ? 'normal' : 'hard');
    const actingModel = provider === research.provider && !runner ? research.model : model;
    const cell =
      cells?.available === false
        ? null
        : cells?.counts(
            {
              provider,
              model: actingModel,
              role: 'write',
              kind: runner ? 'execution' : kind,
              difficulty: runner ? 'normal' : 'hard',
            },
            runner ? 'first' : 'accepted',
          );
    const enough = cell && cell.success + cell.failure >= 3;
    return {
      provider,
      model: actingModel,
      score: enough ? (cell.success + 1) / (cell.success + cell.failure + 2) : null,
      rate: rateOf(provider, model),
    };
  });
  const qualified = candidates.filter((j) => j.score !== null && (!runner || j.score >= 0.6));
  const pool = qualified.length ? qualified : candidates;
  if (runner) pool.sort((a, b) => a.rate - b.rate || (b.score ?? 0) - (a.score ?? 0));
  else if (qualified.length) pool.sort((a, b) => b.score - a.score);
  return assignment(pool[0]);

  function assignment({ provider, model }) {
    const result = { provider, model };
    if (preferred && provider !== preferred.provider)
      result.substitution = {
        expected: preferred.provider,
        expectedModel: preferred.model,
        actual: provider,
        reason: connected.includes(preferred.provider) ? '原定模型额度或服务暂不可用' : '原定模型未连接',
      };
    return result;
  }
}

function seats(job, { settings, agents, available = () => true, critic }) {
  const eligible = agents()
    .map((a) => a.id)
    .filter(available);
  const selected = selectCritic(job.provider, {
    preferred: settings.critics || [],
    available: eligible,
    fallback: critic,
  });
  return selected || { critic: job.provider, selfReview: true, standIn: false };
}
module.exports = { DEFAULT_RESEARCH, selectJob, seats };
