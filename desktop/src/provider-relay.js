'use strict';

// Automatic rate-limit / quota relay for long-running research, survey, and paper workflows.
// Guarantees:
//   1. Never breaks writer/reviewer independence (excluded providers are strictly skipped).
//   2. Never overrides user cancellation (AbortError immediately stops).
//   3. Never silently crosses monthly budget cap or switches to unapproved metered providers.

const costs = require('./costs');
const providers = require('./providers');
const fairShare = require('./fair-share');
const stopWords = require('./stop-words');
const QUOTA_ERR = /额度用完|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota|overloaded/i;

function isRateOrQuotaError(error) {
  if (!error) return false;
  if (error.aborted || error.name === 'AbortError') return false;
  return error.rateLimited === true || error.status === 429 || QUOTA_ERR.test(String(error.message || error));
}

// An AI whose program is not on this computer or cannot start (installed half way), that handed back no answer, or that ran past its
// time limit: another one takes over too, the same way.
const UNUSABLE_ERR = /程序没装完整|没有找到 .+ 的程序|没能启动 .+ 的程序/;
// Signed out, a model this account cannot use, its service down (planner.js failureWords): another one takes over as well, the person is
// told once (main.js) and the next step asks the usual one again (2026-12-23 用户选「自动换另一家，告诉我一声」). This computer's own
// network being down is not among them: nobody else would get through either.
const AWAY_ERR = /需要重新登录|登录过期|用不了指定的模型|的服务暂时连不上|not logged in|login required|\b401\b|unauthori[sz]ed|model_not_found|service (?:temporarily )?unavailable|bad gateway/i;
function isUnusableError(error) {
  if (!error || error.aborted || error.name === 'AbortError') return false;
  // providerUnavailable: the only model the user allows for it was turned down (planner.run: DeepSeek without V4.1 Flash)
  // noReport: the program ended normally but handed back no marked report (2026-11-30: Antigravity in print mode wanted to run a
  // command, the call was turned down and it stopped with nothing; the step stayed stuck on "没有收到完整报告" every time)
  return (error.status >= 500 && error.status < 600) || Boolean(error.broken) || Boolean(error.providerUnavailable) || Boolean(error.noReport) || Boolean(error.timedOut)
    || UNUSABLE_ERR.test(String(error.message || error)) || AWAY_ERR.test(String(error.message || error));
}

const isAway = error => AWAY_ERR.test(String(error?.message || error || ''));

function pickRelayProvider({ failed, exclude = [], candidates = [], allow = () => true }) {
  const blocked = new Set([failed, ...exclude].filter(Boolean));
  for (const entry of candidates) {
    const id = entry && typeof entry === 'object' ? entry.id : entry;   // an AI may be listed as { id, name }
    if (typeof id !== 'string' || !id || blocked.has(id)) continue;
    if (allow(id)) return id;
  }
  return null;
}

// Apply this *after* named jobs, swarm routing and retries. Unknown quota is not proof of exhaustion.
function blindReviewer({ writer, writers = [writer], preferred, available, reserve = [], quotas = {}, work, failed = [], requireIndependent, strict, alwaysTwo }) {
  const authors = new Set(writers.map(w => providers.canonical(w.provider)));
  const preferredId = providers.canonical(preferred.provider);
  const eligible = list => [...new Set(list.map(providers.canonical))].filter(id =>
    !failed.includes(id) && (quotas[id]?.left == null || quotas[id].left > 0));
  const ids = eligible(available);
  // A low subscription still has quota. Use it before falling back to an author or stopping.
  if (ids.every(id => authors.has(id))) ids.push(...eligible(reserve).filter(id => !ids.length || !authors.has(id)));
  const stop = message => { throw Object.assign(new Error(message), { reviewBlocked: true }); };
  if (!ids.length) stop('没有可用的盲审额度，已暂停，等额度恢复后再继续');
  const others = ids.filter(id => !authors.has(id));
  if (others.length) {
    if (requireIndependent === false && !strict && !alwaysTwo && ids.includes(preferredId) && authors.has(preferredId))
      return { ...preferred, provider: preferredId, mode: 'micro' };
    if (others.includes(preferredId)) return { ...preferred, provider: preferredId, mode: 'independent' };
    const fit = fairShare.suited('review', others);
    const first = fairShare.next(fit[0], fit, { quotas, work: work || {} });
    const provider = pickRelayProvider({ exclude: [...authors], candidates: [first, ...others] });
    return { provider, model: providers.modelFor(provider, 'hard'), mode: 'independent' };
  }
  if (strict || alwaysTwo) stop('严格异构盲审需要第二家有额度的 AI，已暂停');
  if (ids.length !== 1) stop('可用的 AI 都参与了本轮编写，需要独立的盲审人，已暂停');
  const author = ids[0];
  // A different effort setting on the same model does not count as a different model.
  const catalog = providers.MODELS[author];
  const family = m => author === 'antigravity' ? m?.replace(/-(low|medium|high|xhigh)$/, '') : m;
  const used = writers.filter(w => providers.canonical(w.provider) === author).map(w => family(w.model));
  const model = catalog && used.every(Boolean) && [catalog.hard, catalog.normal, catalog.light]
    .find(m => m && !used.includes(family(m)) && providers.modelAllowed(author, m));
  if (!model) stop('仅剩一家 AI，无法确认有不同型号可独立盲审，已暂停');
  return { provider: author, model, mode: 'degraded' };
}

// An AI that answers 「已暂停」 instead of doing the step took an old 「停下」 for a standing order. Another AI reads the same words and
// says the same (2026-12-24: three in a row), so the same one is told once that the person went on; said again, the step stops there.
// run(id, extra): extra goes at the end of the prompt.
// note(from, to): an extra word on the hand-over (light work moved up to a stronger model because no fast one could take it).
async function runWithRelay({ provider, exclude = [], candidates = [], allow = () => true, run, onRelay = () => {}, signal = null, note = null }) {
  const tried = new Set();
  let current = provider;
  let relayedFrom = null, extra = '';

  for (;;) {
    tried.add(current);
    try {
      const result = await run(current, extra);
      return {
        result,
        provider: current,
        relayed: relayedFrom ? { from: relayedFrom, to: current } : null,
      };
    } catch (error) {
      if (signal?.aborted || !(isRateOrQuotaError(error) || isUnusableError(error))) throw error;
      if (error.saidStopped) {
        if (extra) throw new Error(STILL_STOPPED);
        extra = '\n\n' + stopWords.GO_ON;
        continue;
      }
      const next = pickRelayProvider({
        failed: current,
        exclude: [...exclude, ...tried],
        candidates,
        // standing in for one that is signed out never moves the work to an AI that costs extra money
        allow: isAway(error) ? id => costs.billingOf(id) !== 'metered' && allow(id) : allow,
      });
      if (!next) throw error;
      if (!relayedFrom) relayedFrom = current;
      const word = typeof note === 'function' ? note(current, next) : '';
      onRelay({ from: current, to: next, reason: (String(error.message || error).slice(0, 120) + (word ? '；' + word : '')).slice(0, 160),
        ...(typeof error.detail === 'string' && error.detail ? { detail: error.detail.slice(0, 400) } : {}) });
      current = next;
    }
  }
}

// a short answer that only says it stopped, not a long one that failed for another reason
const saysStopped = text => { const t = String(text || '').trim(); return t.length > 0 && t.length <= 600 && stopWords.claimsStopped(t); };
const STILL_STOPPED = 'AI 两次都只回答「已暂停」，没有接着做';

// A run's answer must carry its <<<MARK ... MARK>>> report; otherwise this AI counts as not having done the step, so the next one
// takes over (writer/reviewer independence still holds: runWithRelay skips the excluded ones). Returns the result unchanged.
function requireReport(result, mark, id) {
  let name = id;
  try { name = require('./providers').provider(id).name; } catch { /* an id the app does not list: shown as it is */ }
  const text = String(result?.tail || result?.output || (typeof result === 'string' ? result : ''));
  if (new RegExp('<<<' + mark + '\\s*[\\s\\S]+?\\s*' + mark + '>>>').test(text)) return result;
  const said = text.trim().slice(-300), saidStopped = saysStopped(text);
  throw Object.assign(new Error((name || '这家 AI') + ' 没有交回完整报告'), { noReport: true, ...(saidStopped ? { saidStopped } : {}), ...(said ? { detail: said } : { detail: '它什么都没有输出就结束了' }) });
}

// A reply the person is waiting for (项目总管, 灵感箱, a floor's own conversation). When the AI in that seat cannot answer (out of
// quota, its program broken, it ran too long, it handed back nothing usable), the next one answers this same message once, instead of
// the canned reply (2026-12-01 simulation: Gemini rate-limited, every message got the fallback words while Claude and Codex were free).
// ask(job) -> the parsed answer, or null when it was not usable; next(failedId) -> the stand-in job, or null. Returns
// { job, value, from } (from: who could not answer, with why) or null when nobody could; a stop or a budget question is not handed on.
async function replyWithRelay(first, next, ask) {
  let why = null;
  try {
    const value = await ask(first);
    if (value) return { job: first, value, from: null };
    why = '没有交回能用的回答';
  } catch (error) {
    if (!error || error.aborted || /付费|预算|取消/.test(String(error.message || ''))) throw error;
    why = String(error.message || '没能回答').slice(0, 80);
  }
  let stand = null;
  try { stand = next(first.provider); } catch { stand = null; }
  if (!stand || stand.provider === first.provider) return null;
  try {
    const value = await ask(stand);
    return value ? { job: stand, value, from: { provider: first.provider, why } } : null;
  } catch (error) {
    if (!error || error.aborted || /付费|预算|取消/.test(String(error.message || ''))) throw error;
    return null;
  }
}
// An independent review nobody may skip just because one AI could not give it (2026-12-24 用户「改」: Gemini could not answer the 点评 of a
// survey, and the direction went to the person with no second opinion). Whatever went wrong, the next AI is asked, until one gives an
// answer ask(id, out) accepts or nobody is left; `out` are those not to end up with: `exclude` (who wrote what is reviewed) and those that failed.
// A stop, or the person turning down a payment, is not handed on. Returns { value, provider } or { value: null, error }.
async function reviewWithRelay({ first, exclude = [], candidates = [], allow = () => true, ask, onRelay = () => {}, signal = null }) {
  const out = new Set(exclude.filter(Boolean));
  let away = false;
  for (let current = first; ;) {
    let failure;
    try {
      return { value: await ask(current, [...out]), provider: current };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error?.aborted) return { value: null, error };
      failure = error;
    }
    // /model may have sent it to another AI than the one planned: that is the one that failed, and the planned one is still to be asked
    const failed = failure?.actualProvider && !out.has(failure.actualProvider) ? failure.actualProvider : current;
    out.add(failed);
    away ||= isAway(failure);   // as in runWithRelay: standing in for one that is signed out never costs extra money
    const next = pickRelayProvider({ failed, exclude: [...out], candidates: [first, ...candidates],
      allow: id => id === first || ((!away || costs.billingOf(id) !== 'metered') && allow(id)) });
    if (!next) return { value: null, error: failure };
    onRelay({ from: failed, to: next, reason: String(failure?.message || failure).slice(0, 120) });
    current = next;
  }
}
// Faults of a shared program itself, never of the task: the task file the app hands over not found, the program missing or not
// starting, a command line it does not take. A project file the AI could not find (a missing weight file) is that AI's own failure
// and does not rest the other AIs that share OpenCode (2026-12-01 review).
const PROGRAM_FAULT = /File not found:?\s*\S*(?:\.super-agent-task\.md|request\.md)|Cannot find module|command not found|spawn \S+ ENOENT|unknown (?:command|option|argument)|程序没装完整|没能启动|没有找到 .+ 的程序/i;
const isProgramFault = (text) => PROGRAM_FAULT.test(String(text || ''));
// The AIs work is handed to: one nearly out of quota is left out only while two others can really work now; one resting after two
// failures in a row does not count as spare (2026-12-01 review: Codex resting and Gemini at 5% left the writing review with Codex alone).
function workPool(all, { nearlyOut, coolingDown }) {
  const healthy = all.filter(a => !nearlyOut(a.id) && !coolingDown(a.id)).length;
  return { healthy, agents: healthy >= 2 ? all.filter(a => !nearlyOut(a.id)) : all };
}
module.exports = { blindReviewer, workPool, isProgramFault, replyWithRelay, reviewWithRelay, requireReport, saysStopped, STILL_STOPPED, QUOTA_ERR, UNUSABLE_ERR, AWAY_ERR, isRateOrQuotaError, isUnusableError, pickRelayProvider, runWithRelay };
