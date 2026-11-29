'use strict';

const { RANKING, modelFor } = require('./providers');
const { effectiveRate, quotaUrgency } = require('./costs');
const { selectCritic } = require('./planning-review');

// GPT's Astra as Codex knows it. Codex has no model called just "astra": an early version of the app asked for that and every
// research run failed with model_not_found. A bare family name is turned into the newest matching id Codex lists on this computer
// (~/.codex/models_cache.json), else into the id known when this was written.
const ASTRA = 'gpt-6.2-astra';
const DEFAULT_RESEARCH = Object.freeze({ provider: 'codex', model: ASTRA });
const KNOWN_CODEX = Object.freeze({ astra: ASTRA });

function codexModelsOnDisk({ home = require('node:os').homedir(), fsImpl = require('node:fs') } = {}) {
  try {
    const text = fsImpl.readFileSync(require('node:path').join(home, '.codex', 'models_cache.json'), 'utf8');
    if (text.length > 4 * 1024 * 1024) return [];
    return [...new Set(text.match(/"gpt-[0-9][0-9.]*-[a-z]+"/g) || [])].map(x => x.slice(1, -1));
  } catch { return []; }
}

// 'astra' -> 'gpt-6.2-astra' (the highest version of that family in Codex's list); anything already an id is kept as it is.
function codexModel(model, options = {}) {
  if (typeof model !== 'string' || !/^[a-z]+$/.test(model)) return model;
  const family = codexModelsOnDisk(options).filter(id => id.endsWith('-' + model));
  const version = id => id.slice(4, -(model.length + 1)).split('.').map(Number);
  const newest = family.sort((a, b) => {
    const x = version(a), y = version(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
    return 0;
  })[0];
  return newest || KNOWN_CODEX[model] || model;
}

function selectJob(kind, { settings, agents, available = () => true, cells, quotas = {}, exclude = [] }) {
  const connected = agents().map((a) => a.id);
  const eligible = RANKING.plan.filter((id) => connected.includes(id) && available(id) && !exclude.includes(id));
  if (!eligible.length) throw new Error('请先连接一位有额度的 AI');
  const mode = settings.dispatchMode || 'balanced';
  const research = settings.roles.research || DEFAULT_RESEARCH;
  const plan = { provider: settings.roles.plan || 'claude', model: modelFor(settings.roles.plan || 'claude', 'hard') };
  const runner = kind === 'runner';
  const preferred = runner ? settings.roles.runner : kind === 'research' ? research : plan;
  const fallback = runner ? null : kind === 'research' ? plan : research;
  const job = [preferred, fallback].find((j) => j && eligible.includes(j.provider));
  if (job) return assignment(job);
  const runnerLevel = mode === 'quality' ? 'hard' : 'normal';
  const candidates = eligible.map((provider, idx) => {
    const model = modelFor(provider, runner ? runnerLevel : 'hard');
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
              difficulty: runner ? runnerLevel : 'hard',
            },
            runner ? 'first' : 'accepted',
          );
    const enough = cell && cell.success + cell.failure >= 3;
    return {
      provider,
      model: actingModel,
      idx,
      score: enough ? (cell.success + 1) / (cell.success + cell.failure + 2) : null,
      rate: effectiveRate(provider, actingModel, quotas[provider] || null),
      urgency: quotaUrgency(quotas[provider] || null),
    };
  });
  const qualified = candidates.filter((j) => j.score !== null && (!runner || j.score >= 0.6));
  const pool = qualified.length ? qualified : candidates;
  if (runner) {
    if (mode === 'quality') pool.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.rate - b.rate || a.idx - b.idx);
    else pool.sort((a, b) => a.rate - b.rate || (b.score ?? 0) - (a.score ?? 0) || a.idx - b.idx);
  } else if (qualified.length) {
    pool.sort((a, b) => b.score - a.score || a.rate - b.rate || a.idx - b.idx);
  } else {
    pool.sort((a, b) => b.urgency - a.urgency || a.idx - b.idx);
  }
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
module.exports = { codexModel, ASTRA, DEFAULT_RESEARCH, selectJob, seats };
