'use strict';
// Unified task difficulty classifier, concurrency/quota guardrail, and multi-provider load-spreading router for swarm execution.
// Pure JavaScript (no Electron, no filesystem/network IO) so it can be unit-tested in isolation and wired across build, writing
// and research layers.

const providers = require('./providers');
const costs = require('./costs');
const { ModelChannels } = require('./model-channels');

const DIFFICULTY_LABEL = Object.freeze({ light: '轻', normal: '常规', hard: '重' });
const difficultyLabel = level => DIFFICULTY_LABEL[level] || '常规';

const SHORT_NAMES = Object.freeze({
  claude: 'Claude',
  codex: 'ChatGPT',
  antigravity: 'Gemini',
  deepseek: 'DeepSeek',
  glm: '智谱',
  kimi: 'Kimi',
  grok: 'Grok',
});
const displayName = id => SHORT_NAMES[providers.canonical(id)] || String(id || '');

// ---- 1. Writing-layer chapter difficulty ---------------------------------------------------------------------------------------
const CHAPTER_HARD_RE = /方法|模型|算法|理论|推导|证明|实验|结果|评估|评测|分析|讨论|消融|核心设计|架构|决策|选型|摘要|结论|\b(?:method|methodology|model|algorithm|theory|proof|experiment|results?|evaluation|analysis|discussion|ablation|core\s*design|architecture|decision|abstract|conclusion)\b/i;
const CHAPTER_LIGHT_RE = /致谢|附录|符号表|术语表|格式|排版|周报|进展|\b(?:acknowledg(?:e)?ments?|appendix|notation|nomenclature|glossary|formatting|weekly)\b/i;

function classifyChapterDifficulty(title, { format = null, isSummary = false, hasNumericFacts = false, attempt = 1 } = {}) {
  const text = String(title || '').trim();
  const att = Number(attempt) || 1;
  if (att >= 2) {
    return { level: 'hard', difficulty: '重', reason: '第 ' + att + ' 稿返工重修，升至重度档位' };
  }
  if (isSummary) {
    return { level: 'hard', difficulty: '重', reason: '摘要/结论汇总章，需统筹全篇论证与数据' };
  }
  const hasHardWord = CHAPTER_HARD_RE.test(text);
  const hasLightWord = CHAPTER_LIGHT_RE.test(text);
  if (hasHardWord && !hasLightWord) {
    return { level: 'hard', difficulty: '重', reason: '核心方法/实验/决策章节，使用重度档位' };
  }
  if (hasLightWord && !/方法|算法|理论|推导|证明|消融|核心设计|决策|选型/.test(text)) {
    return { level: 'light', difficulty: '轻', reason: '致谢/附录/格式或进展类轻章节，使用轻度档位' };
  }
  if (hasHardWord) {
    return { level: 'hard', difficulty: '重', reason: '核心论证章节，使用重度档位' };
  }
  if (hasNumericFacts) {
    return { level: 'hard', difficulty: '重', reason: '含实测数值事实，使用重度档位保障严谨度' };
  }
  if (format === 'weekly' || format === 'brief') {
    return { level: 'light', difficulty: '轻', reason: '周报/简报类轻文档章节，使用轻度档位' };
  }
  return { level: 'normal', difficulty: '常规', reason: '常规背景/引言/相关工作章节，使用常规档位' };
}

// ---- 2. Research-layer task difficulty -----------------------------------------------------------------------------------------
const RESEARCH_CORE_RE = /网络|架构|主干|编码器|解码器|注意力|损失|奖励|算法|评估脚本|评测|重构|核心逻辑|训练循环|采样器|策略头|状态空间|特征工程|重写|\b(?:backbone|architecture|network|loss|reward|algorithm|refactor|rewrite|objective|policy|evaluator)\b/i;
const RESEARCH_TUNE_RE = /学习率|超参|超参数|阈值|权重衰减|温度|步长|步数|迭代|配置|参数微调|调参|种子|\b(?:lr|learning.?rate|batch|epoch|epochs|seed|seeds|hyperparam|threshold|weight.?decay|dropout|warmup|temperature|config|yaml|json|schedule)\b/i;

function planTextOf(plan) {
  if (!plan) return '';
  if (typeof plan === 'string') return plan;
  if (typeof plan === 'object') {
    return [plan.title, plan.what, plan.detail, plan.summary, plan.hypothesis, plan.change]
      .filter(v => typeof v === 'string')
      .join(' ');
  }
  return '';
}

function classifyResearchTask(stepId, { plan = null, diffLines = null, isWinner = undefined, attempt = 1, mode = 'balanced' } = {}) {
  const step = String(stepId || '').trim().toLowerCase();
  const text = planTextOf(plan);
  const att = Number(attempt) || 1;
  const hasCore = RESEARCH_CORE_RE.test(text);
  const hasTune = RESEARCH_TUNE_RE.test(text);

  if (step === 'change' || step === 'code' || step === 'write') {
    if (att >= 2) {
      return { level: 'hard', difficulty: '重', reason: '第 ' + att + ' 次方案修改重试，升至重度档位' };
    }
    if (hasCore) {
      return { level: 'hard', difficulty: '重', reason: '涉及算法/网络/奖励或核心逻辑改动，使用重度档位' };
    }
    if (hasTune) {
      if (mode === 'save') {
        return { level: 'light', difficulty: '轻', reason: '纯超参/配置值微调（省钱档使用轻模型）' };
      }
      return { level: 'normal', difficulty: '常规', reason: '纯超参/配置值微调，使用常规档位' };
    }
    return { level: 'normal', difficulty: '常规', reason: '常规实验代码调整，使用常规档位' };
  }

  if (step === 'review' || step === 'check') {
    if (att >= 2) {
      return { level: 'hard', difficulty: '重', reason: '第 ' + att + ' 轮复核，使用重度档位严格把关' };
    }
    const lines = Number(diffLines);
    if (Number.isFinite(lines) && lines > 0 && lines <= 30 && !hasCore) {
      return { level: 'normal', difficulty: '常规', reason: '小范围改动（' + lines + ' 行且不涉核心逻辑），使用常规档位复核' };
    }
    return { level: 'hard', difficulty: '重', reason: '改动较大或涉及核心逻辑，使用重度档位审查' };
  }

  if (step === 'analyze' || step === 'critique') {
    if (att >= 2) {
      return { level: 'hard', difficulty: '重', reason: '第 ' + att + ' 轮重评，升至重度档位' };
    }
    if (isWinner === false) {
      return { level: 'normal', difficulty: '常规', reason: '非优胜分支初评，使用常规档位节省额度' };
    }
    return {
      level: 'hard',
      difficulty: '重',
      reason: isWinner === true ? '优胜分支结果分析与挑刺，使用重度档位' : '主线结果分析与独立挑刺，使用重度档位',
    };
  }

  return { level: 'hard', difficulty: '重', reason: '研究规划与核心决策，使用重度档位' };
}

// ---- 3. Concurrency & quota/budget guardrail -----------------------------------------------------------------------------------
function toIdSet(list) {
  const out = new Set();
  if (!list) return out;
  const iter = list instanceof Set ? list : (Array.isArray(list) ? list : []);
  for (const item of iter) {
    if (typeof item === 'string' && item) out.add(providers.canonical(item));
  }
  return out;
}

// Re-read resources at dispatch, without changing the stored /swarm preference or local training concurrency.
function guardedSwarm(swarmFor, resources) {
  return (request, scope = null, { planning = false } = {}) => {
    const asked = swarmFor(request, scope);
    // A temporary limit must not remove candidates from a research comparison.
    if (planning && scope === 'forks') return asked;
    if (!asked || !['modules', 'chapters', 'forks'].includes(scope)) return asked;
    return effectiveParallel({ ...resources(), asked }).limit;
  };
}

function effectiveParallel({
  asked = 1,
  projectCap = null,
  activeInProject = 0,
  quotas = {},
  available = [],
  held = [],
  budgetRatio = 0,
  budgetExceeds = false,
} = {}) {
  const want = Math.max(1, Math.floor(Number(asked) || 1));
  let limit = want;
  const adjustments = [];

  const cap = Number.isFinite(projectCap) && projectCap >= 1 ? Math.floor(projectCap) : null;
  const active = Math.max(0, Math.floor(Number(activeInProject) || 0));
  if (cap !== null) {
    if (limit > cap) {
      limit = cap;
      adjustments.push({ kind: 'cap', text: '受项目最大并行上限（' + cap + ' 路）约束，调整为 ' + limit + ' 路' });
    }
    if (active > 0) {
      const room = Math.max(1, cap - active);
      if (limit > room) {
        limit = room;
        adjustments.push({ kind: 'slot', text: '同项目已有 ' + active + ' 路在跑（上限 ' + cap + ' 路），本条缩为 ' + limit + ' 路' });
      }
    }
  }

  const heldSet = toIdSet(held);
  const availIds = [...new Set((Array.isArray(available) ? available : []).filter(Boolean).map(providers.canonical))];
  const quotaKeys = Object.keys(quotas || {}).map(providers.canonical);
  const inspectIds = availIds.length ? availIds : [...new Set([...quotaKeys, ...heldSet])];

  const ratio = Number(budgetRatio) || 0;
  const budgetTight = Boolean(budgetExceeds) || ratio >= 0.85;

  const veryLow = [];
  const low = [];
  const healthy = [];

  for (const id of inspectIds) {
    const q = quotas?.[id] || null;
    const isMetered = costs.billingOf(id) === 'metered';
    if (isMetered) {
      if (!budgetTight) healthy.push(id);
      continue;
    }
    const left = q && Number.isFinite(q.left) ? q.left : null;
    if (left !== null && left < 15) {
      veryLow.push({ id, left });
      low.push({ id, left });
    } else if ((left !== null && left < 50) || heldSet.has(id)) {
      low.push({ id, left });
    } else {
      healthy.push(id);
    }
  }

  if (veryLow.length > 0) {
    const names = veryLow.map(x => displayName(x.id) + '（剩 ' + Math.round(x.left) + '%）').join('、');
    if (healthy.length === 0 && limit > 1) {
      limit = 1;
      adjustments.push({ kind: 'quota', text: names + ' 额度不足 15% 且无健康 AI 可分流，自动缩为单路' });
    } else {
      adjustments.push({ kind: 'quota', text: names + ' 额度不足 15%，将优先避让并分流到其他可用 AI' });
    }
  } else if (low.length > 0 && healthy.length === 0 && limit > 1) {
    const names = low.map(x => displayName(x.id)).join('、');
    limit = 1;
    adjustments.push({ kind: 'quota', text: names + ' 订阅额度低于 50% 且无其他健康 AI 可分流，自动缩为单路' });
  }

  const healthySub = healthy.filter(id => costs.billingOf(id) !== 'metered');
  if (budgetTight && healthySub.length < 2) {
    const shrunk = limit > 1;
    if (shrunk) limit = 1;
    const text = budgetExceeds
      ? '按量付费本月预算已达上限，' + (shrunk ? '自动缩为单路' : '保持单路') + '避免并发审批风暴'
      : '按量付费本月预算已用 ' + Math.round(ratio * 100) + '%（≥85%），' + (shrunk ? '自动缩为单路' : '保持单路');
    adjustments.push({ kind: 'budget', text });
  }

  return { limit, adjustments };
}

// ---- 4. Multi-provider runtime load-spreading router ---------------------------------------------------------------------------
function rankingFor(role) {
  if (role === 'review' || role === 'check' || role === 'critique') return providers.RANKING.review;
  if (role === 'plan' || role === 'analyze') return providers.RANKING.plan;
  if (role === 'ui') return providers.RANKING.ui;
  return providers.RANKING.write;
}

function sameTierFlag(id, model, level) {
  const tier = costs.tierOf(id, model);
  if (level === 'light') return tier === 1 ? 0 : 1;
  if (level === 'hard') return providers.hasHardModel(id) ? 0 : 1;
  return tier <= 2 ? 0 : 1;
}

class SwarmRouter {
  constructor({ modelFor = providers.modelFor } = {}) {
    this.inFlight = new Map();
    this.assigned = new Map();
    this.channels = new ModelChannels();
    this.defaultModelFor = modelFor;
  }

  acquire(provider) {
    const id = providers.canonical(provider);
    if (!id) return 0;
    const next = (this.inFlight.get(id) || 0) + 1;
    this.inFlight.set(id, next);
    return next;
  }

  release(provider) {
    const id = providers.canonical(provider);
    if (!id) return 0;
    const cur = this.inFlight.get(id) || 0;
    if (cur <= 1) {
      this.inFlight.delete(id);
      return 0;
    }
    this.inFlight.set(id, cur - 1);
    return cur - 1;
  }

  inFlightOf(provider) {
    const id = providers.canonical(provider);
    return this.inFlight.get(id) || 0;
  }

  activeProviders() {
    const active = new Set();
    for (const [id, count] of this.inFlight.entries()) {
      if (count > 0) active.add(id);
    }
    return active;
  }

  maxConcurrencyFor(provider, quota = null, { held = false } = {}) {
    const id = providers.canonical(provider);
    if (quota && Number.isFinite(quota.left)) {
      if (quota.left < 15) return 0;
      if (quota.left < 50) return 1;
    }
    if (held) return 1;
    return this.channels.capacity(id);
  }

  // Make simultaneous picks see one another before order preparation, snapshotting or model lookup awaits.
  // The caller owns the lease only until its step finishes, even if no model actually starts.
  pick({ lease, ...options } = {}) {
    lease?.release?.();
    const result = this.#pick(options, Boolean(lease));
    if (result && lease && options.spread) {
      const id = result.provider;
      this.assigned.set(id, (this.assigned.get(id) || 0) + 1);
      lease.release = () => {
        const left = (this.assigned.get(id) || 1) - 1;
        if (left) this.assigned.set(id, left);
        else this.assigned.delete(id);
        delete lease.release;
      };
    }
    return result;
  }

  #pick({
    role = 'write',
    level = 'normal',
    stage = 'write',
    exclude = [],
    preferred = null,
    mode = 'balanced',
    quotas = {},
    available = [],
    coolingDown = new Set(),
    held = new Set(),
    modelFor = this.defaultModelFor,
    feasible = null,
    spread = true,
  }, balance) {
    const normLevel = providers.LEVELS.includes(level) ? level : 'normal';
    const excludeSet = toIdSet(exclude);
    const coolSet = toIdSet(coolingDown);
    const heldSet = toIdSet(held);
    const prefId = typeof preferred === 'string' && preferred ? providers.canonical(preferred) : null;
    const resolveModelFor = typeof modelFor === 'function' ? modelFor : providers.modelFor;

    const pool = [...new Set((Array.isArray(available) ? available : []).filter(Boolean).map(providers.canonical))];
    const allowed = pool.filter(id => !excludeSet.has(id));
    if (!allowed.length) return null;

    const ranking = rankingFor(role);
    const candidates = [];
    for (const id of allowed) {
      let model = null;
      try {
        model = resolveModelFor(id, normLevel);
      } catch {
        continue;
      }
      if (typeof feasible === 'function' && !feasible({ provider: id, model, level: normLevel })) continue;
      const q = quotas?.[id] || null;
      const isCooling = coolSet.has(id);
      const isHeld = heldSet.has(id);
      const maxConc = this.maxConcurrencyFor(id, q, { held: isHeld });
      // Running calls normally belong to the assigned steps. Do not count them twice.
      const inflight = Math.max(this.inFlightOf(id), this.assigned.get(id) || 0);
      const overCap = inflight >= maxConc;
      const left = q && Number.isFinite(q.left) ? q.left : null;
      const urgency = costs.quotaUrgency(q);
      const effRate = costs.effectiveRate(id, model, q);
      const tier = costs.tierOf(id, model);
      const rankIdx = ranking.indexOf(id);
      candidates.push({
        id,
        model,
        q,
        left,
        isCooling,
        isHeld,
        maxConc,
        inflight,
        overCap,
        urgency,
        effRate,
        tier,
        qualified: sameTierFlag(id, model, normLevel),
        rankIdx: rankIdx < 0 ? ranking.length : rankIdx,
      });
    }
    if (!candidates.length) return null;

    const prefCand = prefId ? candidates.find(c => c.id === prefId) : null;
    // Spreading by load is for /swarm only (spread: false elsewhere): ordinary work keeps the AI it was given for its task type and
    // only takes the model and thinking level of its difficulty. A cooling or failing AI is still handled by relay / failover there.
    if (balance && spread && prefCand?.inflight && prefId !== 'openai-compat' && !prefCand.isCooling && !prefCand.overCap) {
      // Try an idle, equally qualified subscription before stacking work on a busy one.
      // This early move must not introduce a paid provider or lower the requested quality tier.
      const idle = candidates.filter(c => !c.inflight && !c.overCap && !c.isCooling && !c.isHeld &&
        (c.left === null || c.left >= 50) && c.qualified <= prefCand.qualified && costs.billingOf(c.id) === 'subscription' &&
        (mode !== 'quality' || c.tier >= prefCand.tier)).sort((a, b) => a.rankIdx - b.rankIdx)[0];
      if (idle) return this.#result(idle, normLevel, stage, mode,
        displayName(prefCand.id) + ' 已有任务，分散至空闲的 ' + displayName(idle.id), prefCand.id);
    }
    if (prefCand && (!spread || (!prefCand.isCooling && !prefCand.overCap))) {
      return this.#result(prefCand, normLevel, stage, mode, difficultyLabel(normLevel) + '度任务，由 ' + displayName(prefCand.id) + ' 执行', null);
    }

    const healthyRank = c => {
      if (!c.isCooling && !c.overCap) return 0;
      if (!c.isCooling && !(c.left !== null && c.left < 15)) return 1;
      if (!c.isCooling) return 2;
      return 3;
    };
    const quotaRank = c => (c.urgency > 0 ? 0 : c.urgency === 0 ? 1 : c.urgency === -1 ? 2 : 3);

    const compare = (a, b) => {
      const hDiff = healthyRank(a) - healthyRank(b);
      if (hDiff !== 0) return hDiff;
      const qDiff = a.qualified - b.qualified;
      if (qDiff !== 0) return qDiff;
      const loadDiff = a.inflight - b.inflight;
      if (loadDiff !== 0) return loadDiff;
      const urgDiff = quotaRank(a) - quotaRank(b);
      if (urgDiff !== 0) return urgDiff;
      if (mode === 'save') {
        const rateDiff = a.effRate - b.effRate;
        if (Math.abs(rateDiff) > 1e-9) return rateDiff;
      } else if (mode === 'quality') {
        const tierDiff = b.tier - a.tier;
        if (tierDiff !== 0) return tierDiff;
      }
      return a.rankIdx - b.rankIdx;
    };

    const sorted = [...candidates].sort(compare);
    const chosen = sorted[0];

    let spreadFrom = null;
    let reason;
    if (prefCand && chosen.id !== prefCand.id) {
      spreadFrom = prefCand.id;
      const fromName = displayName(prefCand.id);
      const toName = displayName(chosen.id);
      if (prefCand.isCooling) {
        reason = fromName + ' 正在冷却，分散至 ' + toName;
      } else if (prefCand.left !== null && prefCand.left < 15) {
        reason = fromName + ' 额度不足 15%（剩 ' + Math.round(prefCand.left) + '%），分散至 ' + toName;
      } else if (prefCand.isHeld || (prefCand.left !== null && prefCand.left < 50)) {
        reason = fromName + ' 额度偏低且并发已满，分散至 ' + toName;
      } else {
        reason = fromName + ' 并发已满（' + prefCand.inflight + '/' + prefCand.maxConc + '），分散至 ' + toName;
      }
    } else if (healthyRank(chosen) > 0) {
      reason = '可用 AI 均满载或低额，兜底由 ' + displayName(chosen.id) + ' 执行';
    } else {
      reason = difficultyLabel(normLevel) + '度任务，分配给 ' + displayName(chosen.id);
    }

    return this.#result(chosen, normLevel, stage, mode, reason, spreadFrom);
  }

  #result(cand, level, stage, mode, reason, spreadFrom) {
    const out = {
      provider: cand.id,
      model: cand.model,
      level,
      effort: providers.effortForTask({ provider: cand.id, model: cand.model, stage, difficulty: level, mode }),
      difficulty: difficultyLabel(level),
      reason,
    };
    if (spreadFrom) out.spreadFrom = spreadFrom;
    return out;
  }
}

module.exports = {
  DIFFICULTY_LABEL,
  difficultyLabel,
  classifyChapterDifficulty,
  classifyResearchTask,
  effectiveParallel,
  guardedSwarm,
  SwarmRouter,
};
