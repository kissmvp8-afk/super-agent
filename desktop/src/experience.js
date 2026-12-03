'use strict';
// 全链路经验自动积累与闭环复用引擎 (2026-12-03):
// Automatically distills concrete, verified, secret-scrubbed lessons from real failure→recovery loops across:
//   1. Development modules (preflight catches, multi-round review fixes, rescue/failover recoveries, user rejection fixes);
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

function cleanLine(text, limit = 160) {
  return String(text || '')
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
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
  if (a.length >= 14 && b.length >= 14 && (a.includes(b) || b.includes(a))) return true;
  return jaccard(tokenize(a), tokenize(b)) >= threshold;
}

function classifyLesson(text, hintCategory = null) {
  if (hintCategory && CATEGORIES.includes(hintCategory)) {
    const portable = hintCategory !== 'user' && (ENV_RE.test(text) || BUILD_RE.test(text) || TEST_RE.test(text) || RESEARCH_RE.test(text) || PAPER_RE.test(text));
    return { category: hintCategory, portable };
  }
  if (ENV_RE.test(text)) return { category: 'env', portable: true };
  if (RESEARCH_RE.test(text)) return { category: 'research', portable: true };
  if (PAPER_RE.test(text)) return { category: 'paper', portable: true };
  if (TEST_RE.test(text)) return { category: 'test', portable: true };
  if (BUILD_RE.test(text)) return { category: 'build', portable: true };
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
// Captures:
//   - Preflight failures that were actually fixed on a later round (even in 1 rework round!);
//   - Review objections repeated across >= 2 rounds OR resolved via rescue/failover;
//   - User acceptance rejection feedback that was fixed and subsequently passed.
function extractFromModuleSteps(mod) {
  if (!mod || !Array.isArray(mod.steps) || !mod.steps.length) return [];
  const name = cleanLine(mod.name || '模块', 32);
  const steps = mod.steps;
  const lessons = [];
  const push = item => {
    const s = sanitizeLesson(item, { module: name });
    if (s && !lessons.some(x => isNearDuplicate(x.text, s.text))) lessons.push(s);
  };

  // (a) Preflight catches resolved in later rounds
  const preflightRounds = new Map();
  for (const s of steps) {
    if (s.outcome !== 'changes') continue;
    const summary = String(s.summary || '');
    const isPreflight = /自动体检未通过|自动测试（|有语法错误|合并冲突标记|微实验探针|类型检查|自动打开网页试跑/.test(summary);
    if (!isPreflight) continue;
    const lines = extractSignalLines(summary);
    for (const line of lines.slice(0, 2)) {
      const key = line.toLowerCase().slice(0, 60);
      if (!preflightRounds.has(key)) preflightRounds.set(key, { line, round: Number(s.round) || 1 });
    }
  }
  for (const { line } of preflightRounds.values()) {
    push({
      text: `「${name}」体检曾拦截：${line.slice(0, 95)}（后续已修复通过）`,
      trigger: line.slice(0, 85),
      fix: `在「${name}」返工修复并通过自动体检`,
      source: 'preflight-fixed',
    });
  }

  // (b) Repeated review objections across >= 2 distinct rounds, OR rescued/failover recovery
  const seenReview = new Map();
  for (const s of steps) {
    if (s.outcome !== 'changes') continue;
    const summary = String(s.summary || '');
    if (/^自动体检未通过/.test(summary.trim())) continue;
    const line = extractSignalLines(summary)[0] || '';
    if (!line) continue;
    const key = line.replace(/\s+/g, '').toLowerCase().slice(0, 60);
    if (key.length < 6) continue;
    const entry = seenReview.get(key) || { line, rounds: new Set(), userFeedback: false, rescued: false };
    entry.rounds.add(Number(s.round) || 1);
    if (s.rescue || s.failover || s.helper) entry.rescued = true;
    if (s.kind === 'user' || s.source === 'user' || /^用户(?:验收|退回|反馈)/.test(line)) entry.userFeedback = true;
    seenReview.set(key, entry);
  }
  for (const { line, rounds, userFeedback, rescued } of seenReview.values()) {
    if (userFeedback) {
      push({
        text: `「${name}」用户退回要求：${line.slice(0, 95)}`,
        trigger: line.slice(0, 85),
        fix: '按用户验收要求修正并通过',
        category: 'user',
        source: 'user-fixed',
        portable: false,
      });
    } else if (rounds.size >= 2 || (rescued && (ENV_RE.test(line) || TEST_RE.test(line) || BUILD_RE.test(line)))) {
      push({
        text: `「${name}」曾踩坑：${line.slice(0, 95)}`,
        trigger: line.slice(0, 85),
        fix: rescued ? '换思路/接力修复后通过验收' : '多轮返工修复后通过复核',
        source: rescued && rounds.size < 2 ? 'rescue-fixed' : 'verified',
      });
    }
  }

  // (c) Explicit user acceptance rejection note on module state (if present and module later passed)
  if (Array.isArray(mod.userRejections)) {
    for (const note of mod.userRejections.slice(-2)) {
      const cleaned = cleanLine(note, 100);
      if (cleaned.length >= 6 && !GENERIC_NOISE.test(cleaned)) {
        push({
          text: `「${name}」用户要求：${cleaned}`,
          trigger: cleaned.slice(0, 85),
          fix: '返工满足用户要求',
          category: 'user',
          source: 'user-fixed',
          portable: false,
        });
      }
    }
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

  const changeSummary = cleanLine(round.change?.summary || round.plan || round.title || '', 75);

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
        portable: true,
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
      const badge = round.significance ? `（${cleanLine(round.significance, 40)}）` : '（实测达标）';
      push({
        text: `有效实验策略：${changeSummary}${badge}`,
        trigger: cleanLine(round.title || state.goal || '实验优化', 60),
        fix: changeSummary,
        category: 'research',
        source: 'research-win',
        portable: true,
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
        portable: true,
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

// Optional best-effort lightweight AI distillation: refines noisy multi-round context into crisp trigger -> fix rules.
// Falls back immediately to deterministic `fallbackLessons` on any error or invalid output.
async function distillWithAI({ runAI, context, fallbackLessons = [], category = 'review' } = {}) {
  if (typeof runAI !== 'function' || !context) return fallbackLessons;
  try {
    const prompt = [
      '请根据下面一次“失败后修复并通过”的真实记录，提炼 1~2 条简短、可复用、具体的项目避坑经验。',
      '要求：每条不超过 80 字，写清「遇到什么坑 → 怎么避开/修复」，不要写空话，不要包含密钥或个人路径。',
      '只输出 JSON 数组，如：[{"trigger":"...","fix":"...","portable":true}]',
      '',
      String(context).slice(0, 2400),
    ].join('\n');
    const res = await runAI(prompt);
    const raw = String(res?.output || res || '');
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return fallbackLessons;
    const parsed = JSON.parse(m[0]);
    if (!Array.isArray(parsed)) return fallbackLessons;
    const refined = parsed
      .map(item => sanitizeLesson({ ...item, category, source: 'ai-distilled' }))
      .filter(Boolean)
      .slice(0, 2);
    return refined.length ? refined : fallbackLessons;
  } catch {
    return fallbackLessons;
  }
}

// Relevance-ranked retrieval: token overlap + category affinity + module match + verification count + recency.
function rankLessons(list, { query = '', category = null, moduleName = '', limit = 5, now = Date.now() } = {}) {
  if (!Array.isArray(list) || !list.length) return [];
  const qTokens = tokenize([query, moduleName].filter(Boolean).join(' '));
  const modLower = cleanLine(moduleName, 48).toLowerCase();
  const hasQuery = qTokens.size > 0 || Boolean(category) || Boolean(modLower);

  const scored = list.map(item => {
    const hay = [item.text, item.trigger, item.fix, item.module].filter(Boolean).join(' ');
    const tTokens = tokenize(hay);
    let overlap = 0;
    for (const tok of qTokens) {
      if (tTokens.has(tok)) overlap += /^[a-z0-9_.-]+$/.test(tok) ? 2.5 : (tok.length >= 3 ? 2 : 1.2);
    }
    const catBonus = category && item.category === category ? 2.5 : 0;
    const modBonus = modLower && item.module && item.module.toLowerCase() === modLower ? 3 : 0;
    const count = Math.max(1, Number(item.count) || 1);
    const verifyBonus = Math.min(4, Math.log2(count + 1) * 1.8);
    const pinnedBonus = item.pinned ? 4 : 0;
    const ageDays = Math.max(0, (now - (Number(item.at) || 0)) / (24 * 3600 * 1000));
    const recency = Math.max(0, 1.5 * Math.exp(-ageDays / 30));
    const relevance = overlap + catBonus + modBonus;
    const score = relevance + verifyBonus + pinnedBonus + recency;
    return { item, score, relevance, count };
  });

  scored.sort((a, b) => b.score - a.score || (b.item.at || 0) - (a.item.at || 0));

  if (!hasQuery) return scored.slice(0, limit).map(s => s.item);

  // Prefer matched lessons first; backfill with high-confidence / pinned lessons so unrelated one-offs stay quiet.
  const matched = scored.filter(s => s.relevance > 0);
  const backfill = scored.filter(s => s.relevance === 0 && (s.item.pinned || s.count >= 2 || s.item.category === 'env'));
  return [...matched, ...backfill].slice(0, limit).map(s => s.item);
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
  jaccard,
  isNearDuplicate,
  classifyLesson,
  sanitizeLesson,
  extractFromModuleSteps,
  extractFromResearchRound,
  extractFromDocumentReview,
  extractFailureSignature,
  distillWithAI,
  rankLessons,
  formatForPrompt,
};
