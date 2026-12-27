'use strict';
const { isDeepStrictEqual } = require('node:util');
const { clause } = require('./text-cut');
// 全链路经验自动积累与闭环复用引擎 (2026-12-03):
// Automatically distills concrete, verified, secret-scrubbed lessons from real failure→recovery loops across:
//   1. Development modules (checker objections or preflight lines that came back in two or more rounds, then fixed);
//   2. Scientific research rounds (OOM/CUDA/NaN/env recovery, verified breakthroughs, negative-result dead ends);
//   3. Survey & paper reviews (evidence/citation/comparison objections resolved in later revisions).
// Zero extra AI tokens by default (deterministic distillers), with semantic near-duplicate merging and relevance-ranked retrieval.

const { scrubText, blockingKinds } = require('./redaction');

const CATEGORIES = Object.freeze(['env', 'test', 'build', 'research', 'paper', 'review', 'user']);
const CATEGORY_LABEL = Object.freeze({
  env: '环境',
  test: '测试',
  build: '构建',
  research: '实验',
  paper: '论文',
  review: '复核',
  user: '用户要求',
});

const STOP = new Set([
  '一个', '可以', '需要', '进行', '实现', '支持', '添加', '修改', '优化', '使用', '模块', '功能', '页面',
  '问题', '已经', '通过', '继续', '检查', '提示', '处理', '要求', '当前', '没有', '不能', '应该', '注意',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'have', 'been', 'will', 'not', 'are', 'was',
]);

// Generic low-signal remarks that should never pollute project memory.
const GENERIC_NOISE = /^(?:请)?(?:继续完善|再改一下|修改|有问题|未通过|重做|不通过|需要修改|格式不对|待完善|检查|please fix|try again|needs work)[。．.!！\s]*$/i;

const ENV_RE = /\b(?:cuda|oom|out of memory|gpu|vram|cudnn|nccl|pip|conda|venv|virtualenv|torch|pytorch|slurm|docker|node_modules|npm|pnpm|yarn|enoent|eacces|eaddrinuse|timeout|proxy|ssl|tls|cert|utf-?8|bom|sqlite|postgres|redis|electron|pty)\b|显存|内存溢出|环境|依赖|缺少模块|端口占用|超时|代理|编码|乱码|权限不足/i;
const TEST_RE = /\b(?:pytest|unittest|jest|vitest|mocha|assert(?:ion)?|test(?:s)?|spec|probe|fixture|mock)\b|自动测试|单测|单元测试|断言|试玩|微实验探针|验收/i;
const BUILD_RE = /\b(?:tsc|typescript|syntaxerror|referenceerror|typeerror|eslint|webpack|vite|rollup|esbuild|cargo|go vet|py_compile|json\.parse|import|export|esm|commonjs|circular)\b|语法错误|类型错误|合并冲突|冲突标记|编译|打包|循环依赖/i;
const RESEARCH_RE = /\b(?:baseline|seed|epoch|batch[_ ]?size|lr|learning rate|nan|inf|loss|grad|gradient|checkpoint|ablation|overfit|underfit|metric|reward|hyperparam|eval|validation)\b|基线|随机种子|梯度|学习率|批次|收敛|发散|过拟合|消融|指标|奖励函数|实验|训练|复现/i;
const PAPER_RE = /\b(?:bibtex|latex|citation|cite|arxiv|doi|openreview|table|figure|caption|abstract|rebuttal|appendix)\b|论文|引用|出处|文献|原文|图表|审稿|反驳|匿名|对照依据/i;
// Strict transferable technical patterns for cross-building sharing (excludes broad words like 超时/环境/依赖/timeout).
const PORTABLE_TECH_RE = /\b(?:cuda|oom|out of memory|vram|cudnn|nccl|pytorch|torch|slurm|pytest|typescript|tsc|utf-?8|bom|sqlite|electron|node-pty|bibtex|latex|openreview|gradient|checkpoint|batch[_ ]?size|circular)\b|显存溢出|梯度累积|循环依赖|编码乱码|随机种子/i;
// One-off typo errors that should only enter memory if repeated across >= 2 rounds.
const ONE_OFF_TYPO_RE = /有语法错误|合并冲突标记|是空的，像是没写完|JSON 文件 .+ 格式有语法错误/;
const PREFLIGHT_RE = /自动体检未通过|自动测试（|有语法错误|合并冲突标记|微实验探针|类型检查|自动打开网页试跑|项目硬门禁拦截/;

// An object pasted into a lesson by mistake shows as "[object Object]" (2026-12-15 第八次实测: 「…每次更新（[object Object]）」).
const OBJECT_TEXT = /\s*[（(]?\[object Object\][）)]?/g;
// (9th CartPole run) a strategy on a lesson card stopped mid-clause: shortened at a sentence or clause end (text-cut.js)
function cleanLine(text, limit = 160) {
  return clause(String(text || '')
    .replace(OBJECT_TEXT, '')
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim(), limit);
}

function scrubPrivatePaths(text) {
  return String(text || '')
    .replace(/(?:\/Users|\/home)\/[^/\s"'`]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\\s"'`]+/g, '~');
}

function tokenize(text) {
  const raw = String(text || '').toLowerCase();
  const out = new Set();
  for (const m of raw.matchAll(/[a-z0-9_.-]{2,}/g)) {
    const tok = m[0].replace(/^[.-]+|[.-]+$/g, '');
    if (tok.length >= 2 && !STOP.has(tok) && !/^\d+$/.test(tok)) out.add(tok);
  }
  for (const m of raw.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seg = m[0];
    if (seg.length <= 4 && !STOP.has(seg)) out.add(seg);
    for (let i = 0; i + 2 <= seg.length; i++) {
      const bi = seg.slice(i, i + 2);
      if (!STOP.has(bi)) out.add(bi);
    }
  }
  return out;
}

// Only retrieval expands compound names. Keep the stricter tokenizer for
// learned-lesson deduplication: similar variable names can have different fixes.
function taskTerms(text) {
  const terms = tokenize(text);
  if (/[a-z0-9][_.-][a-z0-9]/i.test(text)) {
    for (const term of tokenize(text.replace(/[_.-]/g, ' '))) terms.add(term);
  }
  return terms;
}

// Keep literal searches for a common word, but don't fill a specific
// request's context just because two records both say "experiment" or "data".
const GENERIC_TERMS = new Set(['实验', '数据', '记录', '项目', '任务', '报告']);
function queryTerms(text) {
  const terms = taskTerms(text);
  if (terms.size > 1 && [...terms].some(t => !GENERIC_TERMS.has(t))) {
    for (const word of GENERIC_TERMS) terms.delete(word);
  }
  return terms;
}

// Cover distinct terms and experiment IDs in rank order before including a
// second result for any of them. Pins/history are bounded only by the caller.
// Count a match only after fitting its excerpt (or the entire verified fix).
function selectForTask(ranked, { limit, chars }, materialize) {
  const coverage = new Map(), selected = new Map();
  for (const depth of [1, 2]) {
    for (const candidate of ranked) {
      if (selected.size >= limit || chars <= 0) return [...selected.values()];
      if (selected.has(candidate)) continue;
      const { matches } = candidate;
      if (matches && !matches.some(key => (coverage.get(key) || 0) < depth)) continue;
      const item = materialize(candidate, chars);
      if (!item || item.text.length > chars) continue;
      selected.set(candidate, item);
      chars -= item.text.length;
      if (matches) for (const key of matches) coverage.set(key, (coverage.get(key) || 0) + 1);
    }
  }
  return [...selected.values()];
}

// Treat explicit identifiers as constraints, never infer one from a measurement.
// A comparison mentioning several seeds may match any of the listed values.
function identifiers(text) {
  const ids = new Map();
  function add(label, value) {
    if (!ids.has(label)) ids.set(label, new Set());
    ids.get(label).add(value);
  }
  for (const [, value] of text.matchAll(/(?<![\d.])(\d+)\s*号/g)) add('号', value);
  for (const [, value, unit] of text.matchAll(/第\s*(\d+)\s*(轮|组|批|章|节)/g)) add(unit, value);
  for (const [, label, value] of text.matchAll(/(随机种子|种子|编号|\bseed|\bfold|\brun)(?:\s*[=:：#为是])?\s*(\d+)(?!\d|\.\d)/gi))
    add(label.includes('种子') ? 'seed' : label.toLowerCase(), value);
  return ids;
}

// Keep separate coverage for a seed and a round even when their numbers
// coincide. Return the first matching number for the excerpt, null on conflict.
function matchingId(wanted, actual, matches) {
  let hit = '';
  for (const [key, values] of wanted) {
    const have = actual.get(key);
    if (!have) continue;
    const before = matches.length;
    for (const n of values) {
      if (!have.has(n)) continue;
      matches.push(key + ':' + n);
      hit ||= n;
    }
    if (matches.length === before) return null;
  }
  return hit;
}

function jaccard(aTokens, bTokens) {
  if (!aTokens.size || !bTokens.size) return 0;
  let inter = 0;
  for (const t of aTokens) if (bTokens.has(t)) inter += 1;
  return inter / (aTokens.size + bTokens.size - inter);
}

function isNearDuplicate(textA, textB, threshold = 0.62) {
  const a = cleanLine(textA, 200).toLowerCase();
  const b = cleanLine(textB, 200).toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  // Token overlap ignores numbers. Never pool verification counts across runs.
  if (!isDeepStrictEqual(identifiers(a), identifiers(b))) return false;
  if (a.length >= 14 && b.length >= 14 && (a.includes(b) || b.includes(a))) return true;
  return jaccard(tokenize(a), tokenize(b)) >= threshold;
}

function classifyLesson(text, hintCategory = null) {
  const portable = hintCategory !== 'user' && PORTABLE_TECH_RE.test(text);
  if (hintCategory && CATEGORIES.includes(hintCategory)) {
    return { category: hintCategory, portable };
  }
  if (ENV_RE.test(text)) return { category: 'env', portable };
  if (RESEARCH_RE.test(text)) return { category: 'research', portable };
  if (PAPER_RE.test(text)) return { category: 'paper', portable };
  if (TEST_RE.test(text)) return { category: 'test', portable };
  if (BUILD_RE.test(text)) return { category: 'build', portable };
  return { category: 'review', portable: false };
}

// Scrub secrets & private paths, validate signal density, and normalize into a compact lesson record.
function sanitizeLesson(input, defaults = {}) {
  const rawObj = typeof input === 'string' ? { text: input } : (input && typeof input === 'object' ? input : null);
  if (!rawObj) return null;
  const trigger = cleanLine(scrubPrivatePaths(rawObj.trigger || ''), 90);
  const fix = cleanLine(scrubPrivatePaths(rawObj.fix || ''), 90);
  let text = cleanLine(scrubPrivatePaths(rawObj.text || (trigger && fix ? trigger + ' → ' + fix : trigger || fix)), 150);
  if (!text || text.length < 6 || GENERIC_NOISE.test(text)) return null;

  const scrubbed = scrubText(text);
  if (!scrubbed || scrubbed.count > 0 || blockingKinds(text).length || blockingKinds(scrubbed.text).length) return null;
  text = cleanLine(scrubbed.text, 150);
  if (!text || text.length < 6) return null;

  const cleanTrigger = trigger ? cleanLine(scrubText(trigger)?.text || '', 90) : '';
  const cleanFix = fix ? cleanLine(scrubText(fix)?.text || '', 90) : '';
  const auto = classifyLesson(text + ' ' + cleanTrigger + ' ' + cleanFix, rawObj.category || defaults.category || null);
  const source = cleanLine(rawObj.source || defaults.source || 'verified', 32) || 'verified';
  const mod = cleanLine(rawObj.module || defaults.module || '', 48);
  const portable = typeof rawObj.portable === 'boolean' ? rawObj.portable : (typeof defaults.portable === 'boolean' ? defaults.portable : auto.portable);

  return {
    text,
    source,
    category: auto.category,
    ...(cleanTrigger ? { trigger: cleanTrigger } : {}),
    ...(cleanFix ? { fix: cleanFix } : {}),
    ...(mod ? { module: mod } : {}),
    portable,
  };
}

// Extract high-signal problem lines from preflight or review summaries.
function extractSignalLines(summary) {
  const raw = String(summary || '');
  const lines = raw.split(/\r?\n/).map(l => cleanLine(l.replace(/^[-*•\d.)、\s]+/, ''), 140)).filter(Boolean);
  const out = [];
  for (const line of lines) {
    if (line.length < 6 || GENERIC_NOISE.test(line)) continue;
    if (/^（相同体检报错已连续出现/.test(line)) continue;
    // Strip the local_work.py banner header ("自动体检未通过（已直接退回修改，未消耗检查 AI 额度）：") so concrete error lines stand out.
    const body = line.replace(/^自动体检未通过(?:（[^）]*）)?[:：]?\s*/, '').trim();
    if (body.length >= 6 && !GENERIC_NOISE.test(body)) out.push(body);
  }
  return out;
}

// 1. Development module distiller: runs after a module reaches accepting/done.
// A lesson is a problem — a checker's objection, or a concrete line of the zero-token preflight report — that came back in at
// least two rounds and was then fixed. A one-off slip is not a lesson, and every lesson takes a place in later prompts of this
// project. The user's own rejection reasons are not repeated here: rememberFeedback (main.js) already keeps them.
function extractFromModuleSteps(mod) {
  if (!mod || !Array.isArray(mod.steps) || !mod.steps.length) return [];
  const name = cleanLine(mod.name || '模块', 32);
  const lessons = [];
  const push = item => {
    const s = sanitizeLesson(item, { module: name });
    if (s && !lessons.some(x => isNearDuplicate(x.text, s.text))) lessons.push(s);
  };
  const seen = new Map();
  for (const s of mod.steps) {
    if (s.outcome !== 'changes') continue;
    const summary = String(s.summary || '');
    const preflight = PREFLIGHT_RE.test(summary);
    for (const line of extractSignalLines(summary).slice(0, preflight ? 2 : 1)) {
      if (preflight && ONE_OFF_TYPO_RE.test(line)) continue;
      const key = line.replace(/\s+/g, '').toLowerCase().slice(0, 60);
      if (key.length < 6) continue;
      const entry = seen.get(key) || { line, preflight, rounds: new Set() };
      entry.rounds.add(Number(s.round) || 1);
      seen.set(key, entry);
    }
  }
  for (const { line, preflight, rounds } of seen.values()) {
    if (rounds.size < 2) continue;
    push(preflight ? {
      text: `「${name}」体检反复拦截：${line.slice(0, 95)}（后续已修复通过）`,
      trigger: line.slice(0, 85),
      fix: `在「${name}」返工修复并通过自动体检`,
      source: 'preflight-fixed',
    } : {
      text: `「${name}」曾踩坑：${line.slice(0, 95)}`,
      trigger: line.slice(0, 85),
      fix: '多轮返工修复后通过复核',
      source: 'verified',
    });
  }
  return lessons.slice(0, 4);
}

// 2. Scientific research round distiller: runs when a round reaches `decided`.
// Captures:
//   - Failure -> Recovery lessons (OOM / CUDA / NaN / missing dep / crash fixed within the round);
//   - Verified breakthroughs (passed thresholds or statistically significant gain vs baseline);
//   - Negative-result / dead-end lessons (regressed vs baseline or repeated failure) so future rounds don't waste GPU hours.
function extractFromResearchRound(state, round) {
  if (!state || !round) return [];
  const lessons = [];
  const push = item => {
    const s = sanitizeLesson(item, { module: cleanLine(round.title || ('第 ' + round.n + ' 轮'), 36) });
    if (s && !lessons.some(x => isNearDuplicate(x.text, s.text))) lessons.push(s);
  };

  const plan = typeof round.plan === 'object' && round.plan ? round.plan.title || round.plan.what : round.plan;
  const changeSummary = cleanLine(round.change?.summary || plan || round.title || '', 75);

  // (a) Failure -> Recovery within this round
  const failures = Array.isArray(round.failureHistory) ? round.failureHistory : [];
  if (failures.length && round.run?.ok && round.data?.metrics && Object.keys(round.data.metrics).length) {
    const lastFail = failures[failures.length - 1];
    const failHint = extractFailureSignature(lastFail.why, lastFail.tail);
    if (failHint) {
      const text = changeSummary
        ? `实验排障：遇「${failHint}」→ 通过「${changeSummary}」修复并恢复运行`
        : `实验排障：遇「${failHint}」后已自动修复并恢复训练`;
      push({
        text,
        trigger: failHint,
        fix: changeSummary || '修复报错后恢复训练',
        category: ENV_RE.test(failHint) ? 'env' : 'research',
        source: 'research-recovery',
        portable: PORTABLE_TECH_RE.test(failHint + ' ' + changeSummary),
      });
    }
  }

  // (b) Verified winning breakthrough (round > 0, passed or significant improvement vs baseline)
  if (Number(round.n) > 0 && changeSummary) {
    const cmpValues = round.baselineComparison ? Object.values(round.baselineComparison) : [];
    const sigBetter = cmpValues.some(c => c && c.direction === 'better' && c.significant);
    const allBetter = cmpValues.length > 0 && cmpValues.every(c => c && c.direction === 'better');
    const regressed = cmpValues.some(c => c && c.direction === 'worse' && (c.significant || Math.abs(Number(c.deltaPct) || 0) >= 5));
    if (round.passed || sigBetter) {
      // round.significance is protocol.plainComparison's { tone, words }: only a clear gain earns its own badge.
      const sig = round.significance;
      const badge = typeof sig === 'string' && sig.trim() ? `（${cleanLine(sig, 40)}）`
        : sig?.tone === 'better' ? '（比第 0 轮显著更好）' : '（实测达标）';
      push({
        text: `有效实验策略：${changeSummary}${badge}`,
        trigger: cleanLine(round.title || state.goal || '实验优化', 60),
        fix: changeSummary,
        category: 'research',
        source: 'research-win',
        portable: PORTABLE_TECH_RE.test(changeSummary),
      });
    } else if (regressed && !allBetter) {
      // (c) Negative result / dead end: avoid retrying ineffective directions
      push({
        text: `实验负结果（避坑）：「${cleanLine(round.title || changeSummary, 60)}」相比基线指标退化，勿重复同类改动`,
        trigger: cleanLine(round.title || changeSummary, 70),
        fix: '该方向相对基线退化，后续应换方向或调整约束',
        category: 'research',
        source: 'research-deadend',
        portable: false,
      });
    }
  }

  // (d) Repeated critique / expert gate problems resolved before deciding
  if (Array.isArray(round.expertTrials) && round.expertTrials.length && round.passed) {
    const prob = cleanLine(round.expertTrials[0]?.problems?.[0] || '', 80);
    if (prob.length >= 6) {
      push({
        text: `实验评审避坑：曾因「${prob}」退回补测，后续实验方案需提前覆盖`,
        trigger: prob,
        fix: '补做评估后通过复核',
        category: 'research',
        source: 'research-critique',
        portable: PORTABLE_TECH_RE.test(prob),
      });
    }
  }

  return lessons.slice(0, 3);
}

function extractFailureSignature(why, tail) {
  const combined = String(tail || '') + '\n' + String(why || '');
  const specific = [
    [/CUDA out of memory[^\n]{0,60}/i, 'CUDA 显存溢出（OOM）'],
    [/OutOfMemoryError[^\n]{0,60}/i, '内存/显存溢出（OOM）'],
    [/ModuleNotFoundError:\s*No module named ['"]?([A-Za-z0-9_.-]+)['"]?/i, m => `缺少 Python 依赖 ${m[1]}`],
    [/ImportError:\s*([^\n]{6,70})/i, m => `Python 导入错误：${cleanLine(m[1], 60)}`],
    [/FileNotFoundError:\s*([^\n]{6,70})/i, m => `文件路径缺失：${cleanLine(scrubPrivatePaths(m[1]), 60)}`],
    [/(?:loss|grad|metric)\s*(?:is|=|:)\s*(?:nan|inf)\b|nan detected|梯度爆炸/i, '训练出现 NaN/Inf 发散'],
    [/RuntimeError:\s*([^\n]{6,75})/i, m => `RuntimeError：${cleanLine(m[1], 65)}`],
    [/ValueError:\s*([^\n]{6,75})/i, m => `ValueError：${cleanLine(m[1], 65)}`],
  ];
  for (const [re, fmt] of specific) {
    const m = combined.match(re);
    if (m) return typeof fmt === 'function' ? fmt(m) : fmt;
  }
  return cleanLine(scrubPrivatePaths(why || ''), 80);
}

// 3. Survey / Paper document review distiller: runs when a revised draft finally passes review.
function extractFromDocumentReview(doc) {
  if (!doc || !Array.isArray(doc.reviewHistory) || !doc.reviewHistory.length) return [];
  const category = doc.paper ? 'paper' : 'review';
  const label = doc.paper ? '论文写作' : '调研对比';
  const lessons = [];
  for (const item of doc.reviewHistory.slice(-3)) {
    const note = cleanLine(item?.note || '', 100);
    if (!note || note.length < 8 || GENERIC_NOISE.test(note)) continue;
    const s = sanitizeLesson({
      text: `${label}复核避坑：${note}（改稿后已通过）`,
      trigger: note.slice(0, 85),
      fix: '后续初稿提前自查此项',
      category,
      source: doc.paper ? 'paper-review' : 'survey-review',
    });
    if (s && !lessons.some(x => isNearDuplicate(x.text, s.text))) lessons.push(s);
  }
  return lessons.slice(0, 2);
}

// Relevance-ranked retrieval: token overlap + category affinity + module match + verification count + recency.
function rankLessons(list, { query = '', category = null, moduleName = '', limit, chars = 750, now = Date.now() } = {}) {
  if (!Array.isArray(list) || !list.length) return [];
  const task = [query, moduleName].filter(Boolean).join(' ');
  const qTokens = queryTerms(task);
  const wanted = identifiers(task);
  const modLower = cleanLine(moduleName, 48).toLowerCase();
  const hasTask = Boolean(task.trim());

  const scored = [];
  for (const item of list) {
    const hay = [item.text, item.trigger, item.fix, item.module].filter(Boolean).join(' ');
    const matches = [];
    const id = wanted.size ? matchingId(wanted, identifiers(hay), matches) : '';
    if (id === null) continue;
    const tTokens = taskTerms(hay);
    let overlap = id ? 5 : 0;
    for (const tok of qTokens) {
      if (!tTokens.has(tok)) continue;
      matches.push(tok);
      overlap += /^[a-z0-9_.-]+$/.test(tok) ? 2.5 : (tok.length >= 3 ? 2 : 1.2);
    }
    const catBonus = category && item.category === category ? 2.5 : 0;
    const modBonus = modLower && item.module && item.module.toLowerCase() === modLower ? 3 : 0;
    if (modBonus && !matches.includes(modLower)) matches.push(modLower);
    // Category, recency and verification affect rank, never create a task match.
    if (hasTask ? !matches.length : category && !catBonus) continue;
    const count = Math.max(1, Number(item.count) || 1);
    const verifyBonus = Math.min(4, Math.log2(count + 1) * 1.8);
    const ageDays = Math.max(0, (now - (Number(item.at) || 0)) / (24 * 3600 * 1000));
    const recency = Math.max(0, 1.5 * Math.exp(-ageDays / 30));
    const score = overlap + catBonus + modBonus + verifyBonus + recency;
    scored.push({ item, score, matches: hasTask ? matches : null });
  }

  scored.sort((a, b) => b.score - a.score || (b.item.at || 0) - (a.item.at || 0));
  return selectForTask(scored, { limit: limit ?? (hasTask ? list.length : 5), chars }, s => s.item);
}

function formatForPrompt(lessons, { heading = '本项目自动积累的已验证经验（开工前请先避开这些坑）' } = {}) {
  if (!Array.isArray(lessons) || !lessons.length) return '';
  const lines = lessons.map(g => {
    const label = CATEGORY_LABEL[g.category] || '经验';
    const badge = (Number(g.count) || 1) > 1 ? `${label}·已验证×${g.count}` : label;
    return `- [${badge}] ${g.text}`;
  });
  return `\n\n【${heading}】\n${lines.join('\n')}`;
}

module.exports = {
  CATEGORIES,
  CATEGORY_LABEL,
  tokenize,
  taskTerms, queryTerms, identifiers, matchingId, selectForTask,
  jaccard,
  isNearDuplicate,
  classifyLesson,
  sanitizeLesson,
  extractFromModuleSteps,
  extractFromResearchRound,
  extractFromDocumentReview,
  extractFailureSignature,
  rankLessons,
  formatForPrompt,
  OBJECT_TEXT,
};
