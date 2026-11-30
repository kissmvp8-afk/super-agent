'use strict';

// Automatic rate-limit / quota relay for long-running research, survey, and paper workflows.
// Guarantees:
//   1. Never breaks writer/reviewer independence (excluded providers are strictly skipped).
//   2. Never overrides user cancellation (AbortError immediately stops).
//   3. Never silently crosses monthly budget cap or switches to unapproved metered providers.

const QUOTA_ERR = /额度用完|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota|overloaded/i;

function isRateOrQuotaError(error) {
  if (!error) return false;
  if (error.aborted || error.name === 'AbortError') return false;
  return QUOTA_ERR.test(String(error.message || error));
}

// An AI whose program is not on this computer or cannot start (installed half way): another one takes over too, the same way.
const UNUSABLE_ERR = /程序没装完整|没有找到 .+ 的程序|没能启动 .+ 的程序/;
function isUnusableError(error) {
  if (!error || error.aborted || error.name === 'AbortError') return false;
  // providerUnavailable: the only model the user allows for it was turned down (planner.run: DeepSeek without V4.1 Flash)
  return Boolean(error.broken) || Boolean(error.providerUnavailable) || UNUSABLE_ERR.test(String(error.message || error));
}

function pickRelayProvider({ failed, exclude = [], candidates = [], allow = () => true }) {
  const blocked = new Set([failed, ...exclude].filter(Boolean));
  for (const entry of candidates) {
    const id = entry && typeof entry === 'object' ? entry.id : entry;   // an AI may be listed as { id, name }
    if (typeof id !== 'string' || !id || blocked.has(id)) continue;
    if (allow(id)) return id;
  }
  return null;
}

// note(from, to): an extra word on the hand-over (light work moved up to a stronger model because no fast one could take it).
async function runWithRelay({ provider, exclude = [], candidates = [], allow = () => true, run, onRelay = () => {}, signal = null, note = null }) {
  const tried = new Set();
  let current = provider;
  let relayedFrom = null;

  for (;;) {
    tried.add(current);
    try {
      const result = await run(current);
      return {
        result,
        provider: current,
        relayed: relayedFrom ? { from: relayedFrom, to: current } : null,
      };
    } catch (error) {
      if (signal?.aborted || !(isRateOrQuotaError(error) || isUnusableError(error))) throw error;
      const next = pickRelayProvider({
        failed: current,
        exclude: [...exclude, ...tried],
        candidates,
        allow,
      });
      if (!next) throw error;
      if (!relayedFrom) relayedFrom = current;
      const extra = typeof note === 'function' ? note(current, next) : '';
      onRelay({ from: current, to: next, reason: (String(error.message || error).slice(0, 120) + (extra ? '；' + extra : '')).slice(0, 160),
        ...(typeof error.detail === 'string' && error.detail ? { detail: error.detail.slice(0, 400) } : {}) });
      current = next;
    }
  }
}

module.exports = { QUOTA_ERR, UNUSABLE_ERR, isRateOrQuotaError, isUnusableError, pickRelayProvider, runWithRelay };
