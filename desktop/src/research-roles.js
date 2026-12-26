'use strict';

const { RANKING, modelFor, hasHardModel, effortFor, canonical } = require('./providers');
const fair = require('./fair-share');
const { effectiveRate, tierOf, pickQuickJob } = require('./costs');
const { selectCritic } = require('./planning-review');

// GPT's Astra as Codex knows it. Codex has no model called just "astra": an early version of the app asked for that and every
// research run failed with model_not_found. A bare family name is turned into the newest matching id Codex lists on this computer
// (~/.codex/models_cache.json), else into the id known when this was written. GPT-6.3 Astra came out on 2026-12-11 at the same price
// as 6.2 and is OpenAI's strongest on the leaderboards (the user, 2026-12-14). A research role saved as 6.2 Astra, the default before,
// is moved up to 6.3 when it is read; a Codex that does not list 6.3 yet gets the closest Astra it lists (model-catalog.js).
const ASTRA = 'gpt-6.3-astra';
const DEFAULT_RESEARCH = Object.freeze({ provider: 'codex', model: ASTRA });
const KNOWN_CODEX = Object.freeze({ astra: ASTRA });
const SUPERSEDED_CODEX = Object.freeze({ 'gpt-6.2-astra': ASTRA });

function codexModelsOnDisk({ home = require('node:os').homedir(), fsImpl = require('node:fs') } = {}) {
  try {
    const text = fsImpl.readFileSync(require('node:path').join(home, '.codex', 'models_cache.json'), 'utf8');
    if (text.length > 4 * 1024 * 1024) return [];
    return [...new Set(text.match(/"gpt-[0-9][0-9.]*-[a-z]+"/g) || [])].map(x => x.slice(1, -1));
  } catch { return []; }
}

// 'astra' -> 'gpt-6.3-astra' (the highest version of that family in Codex's list); an old default ('gpt-6.2-astra') becomes the new
// one; anything else already an id is kept as it is.
function codexModel(model, options = {}) {
  if (typeof model === 'string' && SUPERSEDED_CODEX[model]) return SUPERSEDED_CODEX[model];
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

// task: what the seat is wanted for. size: how hard this one task is ('light', 'normal'; anything else is hard). Simple work of the research
// lead or the planner runs on the same AI's cheaper model (2026-12-24, the user: 简单的任务用便宜的，难的才用 Astra); a research model the person
// picked themselves stays.
function selectJob(kind, { settings, agents, available = () => true, cells, quotas = {}, exclude = [], task = null, size = null, work = null }) {
  // whom the person put on this seat, or on the one that stands in for it
  const own = kind === 'runner' || kind === 'execution' || kind === 'coder' ? [settings.roles.runner?.provider]
    : [researchChosen(settings) && settings.roles.research?.provider, settings.pinnedRoles?.plan && settings.roles.plan];
  const connected = agents(own).map((a) => a.id);
  const eligible = RANKING.plan.filter((id) => connected.includes(id) && available(id) && !exclude.includes(id));
  if (!eligible.length) throw new Error('请先连接一位有额度的 AI');
  const research = settings.roles.research || DEFAULT_RESEARCH;
  const plan = { provider: settings.roles.plan || 'claude', model: modelFor(settings.roles.plan || 'claude', 'hard') };
  // 执行员 and routine briefs (execution): light work, fast and cheap first (2026-11-29: the user, "信息搜集…重点是快")
  // coder: the research floor's code change (the experiment itself). Chosen like the 执行员, but never on a light model: the
  // second CartPole run (2026-12-12) had Haiku rewriting the training code. It works on the normal level (Sonnet, Neon High…).
  const coder = kind === 'coder';
  const runner = kind === 'runner' || kind === 'execution' || coder;
  const preferredRunner = settings.roles.runner && coder && settings.roles.runner.model === modelFor(settings.roles.runner.provider, 'light')
    ? { ...settings.roles.runner, model: modelFor(settings.roles.runner.provider, 'normal') } : settings.roles.runner;
  const lead = kind === 'research';
  const small = !runner && ['light', 'normal'].includes(size) && !(lead && researchChosen(settings)) ? size : null;
  const preferred = runner ? preferredRunner : lead ? research : plan;
  const fallback = runner ? null : lead ? plan : research;
  // 执行员 stays on the fast, cheap level in every dial position (the user: 「重点是快」). Research and algorithm work wants a strong
  // model: an AI without one (DeepSeek, V4.1 Flash only) is chosen for it only when no other can.
  const strong = eligible.filter((id) => hasHardModel(id));
  const pickFrom = runner || !strong.length ? eligible : strong;
  const modelOf = provider => provider === research.provider && !runner ? research.model
    : modelFor(provider, coder ? 'normal' : runner ? 'light' : 'hard');
  // Roadmap votes must not choose the survey author or another seat that also uses the research lead.
  const feedback = coder ? 'coder' : lead && task === 'roadmap' ? 'research' : lead && task === 'analyze' ? 'analysis' : null;
  if (settings.personalRouting && feedback && !(coder && preferredRunner)) {
    const pick = require('./research-feedback').preference(feedback,
      pickFrom.map(provider => ({ provider, model: modelOf(provider) })), cells);
    if (pick) return { ...assignment(pick, true), reason: pick.reason };
  }
  const job = [preferred, fallback].find(j => j && eligible.includes(j.provider));
  if (job) {
    // 按剩余额度轮流分 (fair-share.js), unless the person chose who sits here. work: what each AI did lately (null: not known, no sharing)
    // task 'talk': a hard question the person asks a research floor is the research lead's own (2026-12-24, the user), never shared out
    const chosen = runner ? Boolean(preferredRunner) : lead ? task === 'talk' || researchChosen(settings) : settings.pinnedRoles?.plan === true;
    if (!work || chosen) return assignment(job);
    const to = fair.next(job.provider, fair.suited(coder ? 'write' : 'plan', pickFrom), { quotas, work });
    return to === job.provider ? assignment(job) : { ...assignment({ provider: to, model: modelOf(to) }, true), reason: '按剩余额度轮到它' };
  }
  // Preferred handoffs still have to pass the availability and exclusion checks above.
  const heir = runner && connected.filter(id => !eligible.includes(id))
    .map(id => pickQuickJob.HANDOFF[id]).find(id => eligible.includes(id));
  if (heir) return assignment({ provider: heir, model: modelFor(heir, coder ? 'normal' : 'light') });
  const candidates = pickFrom.map((provider, idx) => {
    const actingModel = modelOf(provider);
    const cell =
      cells?.available === false
        ? null
        : cells?.counts(
            {
              provider,
              model: actingModel,
              role: runner ? 'do' : 'plan',
              kind: runner ? 'execution' : kind,
              difficulty: runner ? 'normal' : 'hard',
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
      tier: tierOf(provider, actingModel),
    };
  });
  const qualified = candidates.filter((j) => j.score !== null && (!runner || j.score >= 0.6));
  const pool = qualified.length ? qualified : candidates;
  if (coder && work) {
    pool.sort((a, b) => a.tier - b.tier || a.rate - b.rate || (b.score ?? 0) - (a.score ?? 0) || a.idx - b.idx);
    const to = fair.next(pool[0].provider, fair.suited('write', pool.map(j => j.provider)), { quotas, work });
    return assignment(pool.find(j => j.provider === to) || pool[0]);
  }
  if (runner) pool.sort((a, b) => a.tier - b.tier || a.rate - b.rate || (b.score ?? 0) - (a.score ?? 0) || a.idx - b.idx);
  else if (qualified.length) pool.sort((a, b) => b.score - a.score || a.rate - b.rate || a.idx - b.idx);
  return assignment(pool[0]);

  function assignment({ provider, model }, personal = false) {
    const level = coder ? 'normal' : runner ? 'light' : small || 'hard';
    if (small) model = modelFor(provider, small);
    const effort = effortFor(provider, level, model);   // what runAI asks of the program for this level (main.js), kept with the grade
    const result = { provider, model, level, ...(effort ? { effort } : {}) };
    if (!personal && preferred && provider !== preferred.provider)
      result.substitution = {
        expected: preferred.provider,
        expectedModel: preferred.model,
        actual: provider,
        reason: connected.includes(preferred.provider) ? '原定模型额度或服务暂不可用' : '原定模型未连接',
      };
    return result;
  }
}

// The research lead starts out as Astra without anyone choosing it; only another choice, or one made since 2026-12-23, is the person's.
function researchChosen(settings) {
  if (typeof settings.researchPinned === 'boolean' && settings.researchPinned) return true;
  const now = settings.roles?.research;
  return Boolean(now && (now.provider !== DEFAULT_RESEARCH.provider || now.model !== DEFAULT_RESEARCH.model));
}

function seats(job, { settings, agents, available = () => true, critic, quotas = {}, work = null }) {
  const eligible = agents(settings.critics || [])
    .map((a) => a.id)
    .filter(available);
  const selected = selectCritic(job.provider, {
    preferred: settings.critics || [],
    available: eligible,
    fallback: critic,
  });
  if (selected && work && !(settings.critics || []).length) {
    const to = fair.next(selected.critic, fair.suited('review', eligible).filter(id => id !== canonical(job.provider)), { quotas, work });
    if (to !== selected.critic) return { critic: to, standIn: false };
  }
  return selected || { critic: job.provider, selfReview: true, standIn: false };
}
module.exports = { codexModel, ASTRA, DEFAULT_RESEARCH, selectJob, seats, researchChosen };
