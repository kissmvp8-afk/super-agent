'use strict';
const cloud = require('./cloud-drivers');
// Swarm 可视化模型（2026-12-14）：把一条启用了 /swarm N 的需求此刻到底并行在哪一步、实际几路在跑、有没有被项目上限或机器槽位
// 压低、每一路子代理正在做什么，整理成电脑和手机的白板、步骤树共用的纯数据。
// 不依赖 DOM，也不调用 AI；只读各层已有的状态账本。
const seedBatch = require('./research-seed-batch');
const providers = require('./providers');
const driveWords = require('./drive-words');
const { primaryMetric } = require('./research-report');
const { result: forkResult } = require('./research-fork');
const { team } = require('./swarm-team');

const SUMMARY_CH = /^(?:摘要|内容提要|abstract|总结|结论|结语|结论与展望|总结与展望|conclusions?|summary)$/i;
const isSummaryChapter = c => SUMMARY_CH.test(String(c?.title || '').trim().replace(/^[一二三四五六七八九十\d]+[、.．\s]*/, ''));
const AI_NAMES = Object.freeze({
  antigravity: 'Gemini',
  gemini: 'Gemini',
  codex: 'Codex',
  claude: 'Claude',
  grok: 'Grok',
  glm: '智谱',
  kimi: 'Kimi',
  minimax: 'MiniMax',
  deepseek: 'DeepSeek',
});
const aiLabel = p => {
  if (!p) return '';
  const raw = String(p).trim();
  const key = raw.toLowerCase();
  if (AI_NAMES[key]) return AI_NAMES[key];
  const canon = providers.canonical(key);
  return AI_NAMES[canon] || raw;
};
const cut = (s, n = 28) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const { clause } = require('./text-cut');   // (10th CartPole run) 「采用「Zoo 组 n_steps 改成 …」」 stopped mid-sentence
const MAX_LANES = 12;

const EFFORT_SHORT = Object.freeze({
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '极高',
  '最低': '极低',
  '极低': '极低',
  '低': '低',
  '中': '中',
  '高': '高',
  '很高': '极高',
  '极高': '极高',
  '最高': '极高',
});
const DIFFICULTY_WORDS = Object.freeze({
  light: '轻', low: '轻', easy: '轻', simple: '轻', '轻': '轻', '轻度': '轻',
  normal: '常规', medium: '常规', mid: '常规', '常规': '常规', '普通': '常规',
  hard: '重', high: '重', heavy: '重', complex: '重', '重': '重', '重度': '重', '难': '重',
});
const FORK_STEP_WORDS = Object.freeze({
  change: '改配置',
  review: '审改动',
  run: '跑训练',
  analyze: '写结论',
  critique: '挑毛病',
  collect: '录实测',
  decided: '已定案',
});
const ADJ_KINDS = new Set(['quota', 'cap', 'slot', 'budget', 'fallback']);

function shortModelLabel(provider, model) {
  if (!model || typeof model !== 'string') return '';
  const m = model.trim();
  if (!m) return '';
  const canon = provider ? providers.canonical(String(provider).toLowerCase()) : '';
  let label = '';
  try { label = driveWords.modelLabel(canon, m) || ''; } catch { label = ''; }
  if (!label || label === '它自己的默认模型') label = m;
  const codex = /\b(?:gpt-[\d.]+-)?(luna|sol|astra)\b/i.exec(label) || /\b(?:gpt-[\d.]+-)?(luna|sol|astra)\b/i.exec(m);
  if (codex) return codex[1].charAt(0).toUpperCase() + codex[1].slice(1).toLowerCase();
  const gem = /^Gemini\s+[\d.]+\s+([A-Za-z0-9]+)/i.exec(label);
  if (gem) return gem[1].charAt(0).toUpperCase() + gem[1].slice(1);
  const claude = /^(?:Claude\s+)?(haiku|sonnet|opus)\b/i.exec(label);
  if (claude) return claude[1].charAt(0).toUpperCase() + claude[1].slice(1).toLowerCase();
  return label.replace(/^(?:zhipuai|deepseek)\//i, '');
}

function effortLabel(provider, model, effort, level) {
  if (effort) {
    const raw = String(effort).trim();
    const mapped = EFFORT_SHORT[raw.toLowerCase()] || EFFORT_SHORT[raw];
    if (mapped) return mapped;
  }
  if (!provider || (!model && !level)) return '';
  const canon = providers.canonical(String(provider).toLowerCase());
  try {
    const s = driveWords.strengthOf(canon, model || null, { level: level || null });
    return EFFORT_SHORT[s] || '';
  } catch {
    return '';
  }
}

function difficultyLabel(difficulty, level) {
  const raw = difficulty || level;
  if (!raw) return '';
  const s = String(raw).trim();
  return DIFFICULTY_WORDS[s.toLowerCase()] || DIFFICULTY_WORDS[s] || '';
}

// Why a chapter went to another AI than planned (provider-relay.js relayed: { from, to, reason } or a sentence).
function relayReason(relayed) {
  if (relayed && typeof relayed === 'object') {
    if (typeof relayed.reason === 'string' && relayed.reason.trim()) return relayed.reason.trim();
    if (relayed.from && relayed.to) return aiLabel(relayed.from) + ' 接力至 ' + aiLabel(relayed.to);
  }
  return typeof relayed === 'string' ? relayed.trim() : '';
}
function laneMeta(src) {
  if (!src || typeof src !== 'object') return {};
  const out = {};
  if (src.provider) out.provider = String(src.provider);
  const model = typeof src.model === 'string' && src.model.trim() ? src.model.trim() : '';
  if (model) out.model = model;
  const ml = typeof src.modelLabel === 'string' && src.modelLabel.trim()
    ? src.modelLabel.trim()
    : shortModelLabel(src.provider, model);
  if (ml) out.modelLabel = ml;
  const eff = effortLabel(src.provider, model, src.effort, src.level);
  if (eff) out.effort = eff;
  const diff = difficultyLabel(src.difficulty, src.level);
  if (diff) out.difficulty = diff;
  if (typeof src.reason === 'string' && src.reason.trim()) out.reason = cut(src.reason, 80);
  if (src.escalated) out.escalated = true;
  if (src.spread || src.relayed || src.spreadFrom) out.spread = true;
  if (src.ref && typeof src.ref === 'object') out.ref = src.ref;
  return out;
}

function normalizeAdjustments(adjustments, throttled) {
  const out = [];
  const seen = new Set();
  const push = (kind, text) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    const k = ADJ_KINDS.has(kind) ? kind : 'cap';
    const key = k + ':' + t;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind: k, text: cut(t, 120) });
  };
  if (Array.isArray(adjustments)) {
    for (const a of adjustments) {
      if (a && typeof a === 'object' && a.text) push(a.kind, a.text);
    }
  }
  const hasQuotaAdj = out.some(a => a.kind === 'quota');
  if (throttled && !hasQuotaAdj) {
    const rawList = Array.isArray(throttled) ? throttled
      : throttled instanceof Set ? [...throttled]
      : Array.isArray(throttled.providers) ? throttled.providers
      : [];
    const plain = [];
    for (const item of rawList) {
      if (typeof item === 'string' && item.trim()) {
        plain.push(aiLabel(item));
      } else if (item && typeof item === 'object') {
        if (item.text || item.reason) {
          push('quota', item.text || item.reason);
        } else if (item.provider) {
          const who = aiLabel(item.provider);
          const left = Number.isFinite(item.left) ? Math.max(0, Math.round(item.left)) : null;
          push('quota', left !== null ? who + ' 额度剩 ' + left + '%，已自动限流为单路并发' : who + ' 额度偏低，已自动限流为单路并发');
        }
      }
    }
    if (plain.length) {
      const uniq = [...new Set(plain)];
      push('quota', uniq.join('、') + ' 额度偏低，已自动限流为单路并发');
    } else if (throttled === true) {
      push('quota', '订阅额度偏低，已自动限流为单路并发');
    }
  }
  return out;
}

function isThrottled(throttled, adjustments) {
  if (throttled === true) return true;
  if (Array.isArray(throttled) && throttled.length > 0) return true;
  if (throttled instanceof Set && throttled.size > 0) return true;
  if (throttled && typeof throttled === 'object' && Array.isArray(throttled.providers) && throttled.providers.length > 0) return true;
  return Array.isArray(adjustments) && adjustments.some(a => a && a.kind === 'quota');
}

function clampCap(asked, maxParallel) {
  const cap = Number(maxParallel);
  if (Number.isInteger(cap) && cap >= 1 && cap < asked) {
    return { limit: cap, capReason: '受项目并行上限，实际最多 ' + cap + ' 路' };
  }
  return { limit: asked, capReason: null };
}

function buildSwarm({ asked, maxParallel, view, workerSteps = [], running = false, throttled = null, adjustments = [] }) {
  const { limit, capReason } = clampCap(asked, maxParallel);
  const total = Number(view?.total) || 0;
  const done = Number(view?.done) || 0;
  const stage = view?.stage || 'planning';
  const scope = '开发多模块';
  const quotaHeld = isThrottled(throttled, adjustments);

  if (stage === 'applied' || stage === 'finished' || stage === 'merge') {
    return {
      asked, limit, active: 0, done, total, status: 'done', scope, capReason,
      summary: total ? '多模块开发已完成（' + done + ' / ' + total + ' 个模块）' : '多模块开发已完成',
      lanes: [],
    };
  }
  if (stage === 'planning' || stage === 'outline' || !view) {
    return {
      asked, limit, active: 0, done: 0, total, status: 'armed', scope, capReason,
      summary: limit + ' 路待命 · 大纲确认开工后，多模块并行写审',
      lanes: [],
    };
  }

  const live = Array.isArray(workerSteps) ? workerSteps.filter(Boolean) : [];
  const lanes = live.slice(0, MAX_LANES).map(s => {
    const kind = s.kind === 'review' ? '复核' : '写代码';
    const who = aiLabel(s.provider);
    return {
      label: cut(s.name || (s.module != null ? '模块 ' + (Number(s.module) + 1) : '模块'), 24),
      state: 'doing',
      detail: who ? kind + ' · ' + who : kind,
      ...laneMeta(s),
      role: s.kind === 'review' ? 'checker' : 'worker',   // swarm-team.js: who checks and who writes
      ...(who ? { who } : {}),
      ...(s.provider ? { provider: String(s.provider) } : {}),
    };
  });
  const active = lanes.length;
  const remaining = Math.max(0, total - done);
  const idleSlots = running && active < limit ? Math.min(limit - active, Math.max(0, remaining - active)) : 0;
  for (let i = 0; i < idleSlots && lanes.length < MAX_LANES; i++) {
    lanes.push({ label: '空闲槽位', state: 'todo', detail: quotaHeld ? '额度限流排队' : '等待依赖就绪', role: 'worker' });
  }

  if (total > 0 && done >= total && !active) {
    return {
      asked, limit, active: 0, done, total, status: 'armed', scope, capReason,
      summary: '模块已全部写完（' + done + '/' + total + '），正在检查验收',
      lanes: [],
    };
  }
  const status = active > 0 ? 'active' : running ? 'armed' : 'idle';
  let summary;
  if (active >= 2) summary = active + ' / ' + limit + ' 路并行中' + (total ? '（已完成 ' + done + '/' + total + ' 个模块）' : '');
  else if (active === 1) summary = remaining > 1
    ? (quotaHeld ? '1 / ' + limit + ' 路在跑（其余模块因额度限流排队）' : '1 / ' + limit + ' 路在跑（其余模块等依赖或合并）')
    : '收尾中 · 1 路在跑' + (total ? '（已完成 ' + done + '/' + total + '）' : '');
  else summary = limit + ' 路待命 · 多模块写代码时自动并行';

  return { asked, limit, active, done, total, status, scope, capReason, summary, lanes };
}

function writingSwarm({ asked, maxParallel, document: d, running = false, throttled = null, adjustments = [] }) {
  const cap = clampCap(asked, maxParallel);
  const { limit: armedLimit, capReason: armedReason } = cap;
  const busy = Boolean(running || d?.status === 'running');
  const quotaHeld = isThrottled(throttled, adjustments);
  if (!d) {
    return {
      asked, limit: armedLimit, active: 0, done: 0, total: 0, status: 'armed', scope: '论文分章', capReason: armedReason,
      summary: armedLimit + ' 路待命 · 论文按章起草与核稿时自动并行',
      lanes: [],
    };
  }
  const p = d.paper;
  if (!p?.sections?.length) {
    return {
      asked, limit: 1, active: 0, done: d.status === 'done' ? 1 : 0, total: 1,
      status: d.status === 'done' ? 'done' : 'unsupported',
      scope: '单篇文稿', capReason: '当前不是分章论文，按顺序起草与核稿',
      summary: d.status === 'done' ? '文稿已完成' : '当前为单篇文稿，不拆多路并行',
      lanes: [],
    };
  }

  const sections = p.sections;
  // The pass under way fixed how many chapters it writes at once when it started (paper-work.js p.parallel): a /swarm sent after that
  // takes effect from the next pass (2026-12-15 第八次实测: the page showed 3 lanes standing by while one chapter was written at a time).
  let limit = cap.limit, capReason = cap.capReason;
  if (busy && Number.isInteger(p.parallel) && p.parallel >= 1 && p.parallel < limit) {
    capReason = '这一轮开写时定的是 ' + p.parallel + ' 路，' + limit + ' 路从下一轮开写起生效';
    limit = p.parallel;
  }
  const activeSet = new Set(busy && Array.isArray(p.active) ? p.active : []);
  const signed = sec => Boolean(sec && sec.reviewer && sec.proofIdentity);
  const lanes = sections.slice(0, MAX_LANES).map((sec, i) => {
    const info = sec?.runInfo && typeof sec.runInfo === 'object' ? sec.runInfo : null;
    const relayed = sec?.relayed;
    let state = 'todo';
    let detail = isSummaryChapter(sec) ? '等前章汇总' : (quotaHeld ? '额度限流排队' : '排队中');
    if (d.status === 'done' || signed(sec)) {
      state = 'done';
      detail = '已定稿';
    } else if (activeSet.has(i) || (busy && !activeSet.size && i === p.index)) {
      state = 'doing';
      const baseAction = info?.phase === 'review' ? '核稿中' : info?.phase === 'draft' ? '起草中' : (sec.body ? '核稿中' : '起草中');
      const who = aiLabel(info?.provider);
      detail = who ? baseAction + ' · ' + who : baseAction;
    } else if (d.status === 'waiting' && i === p.index) {
      const review = sec.proof?.decision === 'REVIEW';
      state = review ? 'wait' : 'stuck';
      detail = review ? '等你核对' : '已停下';
    }
    // 核稿 is the checker's (another AI than the one who wrote the chapter), the rest the writer's
    const checking = state === 'doing' && Boolean(sec.body);
    const who = aiLabel(checking ? sec.reviewer : sec.author);
    return { label: cut(sec.title || ('第 ' + (i + 1) + ' 章'), 22), state, detail, role: checking ? 'checker' : 'worker', ...(who ? { who } : {}),
      ...laneMeta({ ...(info || {}), ...(relayed ? { spread: true } : {}), ...(!info?.reason && relayReason(relayed) ? { reason: relayReason(relayed) } : {}) }) };
  });

  const active = lanes.filter(l => l.state === 'doing').length;
  const done = sections.filter(sec => d.status === 'done' || signed(sec)).length;
  const total = sections.length;
  const status = d.status === 'done' ? 'done' : active > 0 ? 'active' : 'armed';
  let summary;
  if (status === 'done') summary = '论文 ' + total + ' 章已全部定稿';
  else if (active >= 2) summary = active + ' / ' + limit + ' 路分章并行中（已定稿 ' + done + '/' + total + ' 章）';
  else if (active === 1) summary = '1 / ' + limit + ' 路写作中（已定稿 ' + done + '/' + total + ' 章）';
  else summary = limit + ' 路待命 · 分章起草与核稿时并行（已定稿 ' + done + '/' + total + ' 章）';

  return { asked, limit, active, done, total, status, scope: '论文分章', capReason, summary, lanes };
}

// What /swarm does on a research floor (research-fork.js, research-seed-batch.js): both, so the card names both (2026-12-15 第八次实测:
// the card said only 「多种子复现」 while the round was trying three plans side by side).
const ARMED_SCOPE = '多方案分叉 · 多种子复现';
const ARMED_WHEN = '自动续跑有几个候选方案时同时试，方案达标后多个种子同时复现';
function forkCap(machine, n) {
  const slots = machine?.slots?.length || 1;
  if (!machine || machine.platform === 'slurm' || slots >= n) return null;
  return slots <= 1 ? '单槽训练机：AI 改审并行，训练按槽排队' : '训练机 ' + slots + ' 个槽位：AI 改审并行，训练按槽排队';
}
const FORK_STEP = { change: '改配置中', review: '审改动中', run: '训练中', analyze: '写结论中', critique: '挑毛病中' };
function researchSwarm({ asked, research: s, machine = null, running = false }) {
  const paid = Boolean(machine && (machine.paid || cloud.managed(machine)));
  if (!s) {
    return {
      asked, limit: asked, active: 0, done: 0, total: 0, status: 'armed', scope: ARMED_SCOPE, capReason: null,
      summary: asked + ' 路待命 · ' + ARMED_WHEN,
      lanes: [],
    };
  }
  const r = s.rounds?.at(-1);

  // 多候选分叉（兼容 PR #301：round.step === 'fork' 或带 fork.children）
  if (r?.fork?.children?.length) {
    const kids = r.fork.children;
    const isForking = r.step === 'fork';
    // (9th CartPole run) a plan not taken showed only 「2/3 达标」: its main number is what tells how far off it was
    const metric = primaryMetric(s);
    const lanes = kids.slice(0, MAX_LANES).map(c => {
      // a branch waiting for a free lane (/swarm N over the whole tree, research.js _forkWait) is not running yet
      const state = c.done ? 'done' : c.failed ? 'stuck' : isForking && !c.queued ? 'doing' : 'todo';
      const said = c.failed ? '未完成' : c.queued && !c.done ? '排队中' : forkResult(c, metric);
      const detail = c.chosen ? '已采用' + (/\d/.test(said) ? ' · ' + said : '') : said;
      // a plan whose branch is at 审改动 / 挑毛病 is being checked; otherwise it is being made (改配置、跑训练、写结论)
      const checking = state === 'doing' && (c.step === 'review' || c.step === 'critique');
      const who = aiLabel(c.who || c.provider);
      return { label: cut(c.title || '候选方案', 22), state, detail: state === 'doing' && FORK_STEP[c.step] && !c.chosen ? FORK_STEP[c.step] : detail,
        role: checking ? 'checker' : 'worker', ...(who ? { who } : {}), ...(c.factor ? { group: String(c.factor) } : {}), ...(c.best || c.chosen ? { best: true } : {}), ...laneMeta(c) };
    });
    const active = isForking ? lanes.filter(l => l.state === 'doing').length : 0;
    const done = kids.filter(c => c.done).length;
    const chosen = kids.find(c => c.chosen);
    const factors = Array.isArray(r.fork.factors) ? r.fork.factors.length : 0;
    return {
      asked, limit: Math.min(asked, kids.length), active, done, total: kids.length,
      status: isForking ? 'active' : 'done',
      scope: factors ? '按影响因素分叉' : '多方案分叉',
      capReason: forkCap(machine, kids.length),
      summary: isForking
        ? (factors ? factors + ' 个因素、' + kids.length + ' 个方向，' + active + ' 路同时在试（完成 ' + done + ' 个，其余排队）'
          : active + ' / ' + kids.length + ' 个方案同时在试（完成 ' + done + ' 个）')
        : (chosen ? '分叉已完成，采用「' + clause(chosen.title, 40) + '」' : '分叉已完成'),
      lanes,
    };
  }

  // 多种子并行复现（research-seed-batch.js）
  const batch = Array.isArray(r?.run?.batch) && r.run.batch.length ? r.run.batch : null;
  const queuedSeeds = !batch && Array.isArray(r?.batchSeeds) && r.batchSeeds.length >= 2 ? r.batchSeeds : null;
  if (batch || queuedSeeds) {
    const slots = machine?.slots?.length || 1;
    const limit = machine ? seedBatch.capacity(machine, slots, asked) : asked;
    let capReason = null;
    if (machine && limit < asked) {
      if (machine.kind === 'local' && machine.assigned?.gpu == null) capReason = '本机 CPU 核数限制，最多 ' + limit + ' 个同时跑';
      else if (slots <= 1 && machine.platform !== 'slurm') capReason = '单槽训练机逐个跑，跑完合并一次分析';
      else capReason = '训练机 ' + slots + ' 个槽位，最多 ' + limit + ' 个同时跑';
    }
    const items = batch || queuedSeeds.map(seed => ({ seed }));
    const lanes = items.slice(0, MAX_LANES).map(it => {
      const state = it.data ? 'done' : it.failed ? 'stuck' : it.job ? 'doing' : 'todo';
      const detail = it.data ? '已完成' : it.failed ? '失败改单跑' : it.job ? '训练中' : '排队中';
      return { label: '种子 ' + it.seed, state, detail, role: 'worker', ...(machine?.name ? { who: String(machine.name).slice(0, 16) } : {}) };
    });
    const active = lanes.filter(l => l.state === 'doing').length;
    const done = items.filter(it => it.data).length;
    // (11th CartPole run) once the research floor is over, its seeds are no longer 「待命」
    const finished = s.status === 'done' && active === 0 && !running;
    const status = finished ? 'done' : batch && (active > 0 || running || s.status === 'running') ? 'active' : 'armed';
    const summary = finished ? '研究已完成 · ' + done + '/' + items.length + ' 个种子跑完' : active > 0
      ? active + ' / ' + limit + ' 路多种子训练中（完成 ' + done + '/' + items.length + '）'
      : (done === items.length && items.length > 0 ? '多种子已全部跑完，正在合并分析' : '已排好 ' + items.length + ' 个复现种子，准备并行');
    return { asked, limit, active, done, total: items.length, status, scope: '多种子复现', capReason, summary, lanes };
  }

  if (s.status === 'done') {
    return { asked, limit: asked, active: 0, done: 0, total: 0, status: 'done', scope: '多种子复现', capReason: null, summary: '研究已完成', lanes: [] };
  }
  if (paid) {
    return {
      asked, limit: 1, active: 0, done: 0, total: 0, status: 'unsupported', scope: '多种子复现',
      capReason: '租用计费训练机不自动并行，避免多倍计费',
      summary: '当前为计费训练机，按单路依次运行',
      lanes: [],
    };
  }
  return {
    asked, limit: asked, active: 0, done: 0, total: 0, status: 'armed', scope: ARMED_SCOPE, capReason: null,
    summary: asked + ' 路待命 · ' + (!s.confirmed ? '确认路线图后，' : '') + ARMED_WHEN,
    lanes: [],
  };
}

function formatTokens(n) {
  const v = Math.round(Number(n) || 0);
  if (v <= 0) return '';
  if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1) + ' 万 token';
  return v + ' token';
}

function formatCost(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const tokens = Math.max(0, Math.round(Number(usage.tokens) || 0));
  const runs = Math.max(0, Math.round(Number(usage.runs) || 0));
  const input = Math.max(0, Math.round(Number(usage.input) || 0));
  const output = Math.max(0, Math.round(Number(usage.output) || 0));
  const quotas = Array.isArray(usage.quotas) ? usage.quotas.filter(q => q && typeof q.provider === 'string') : [];
  if (!tokens && !runs && !quotas.length) return null;

  const items = [];
  if (tokens > 0) {
    const tip = input || output ? '输入 ' + formatTokens(input) + ' · 输出 ' + formatTokens(output) : '';
    items.push({ kind: 'token', text: '已耗 ' + formatTokens(tokens), ...(tip ? { tip } : {}) });
  }
  for (const q of quotas.slice(0, 3)) {
    const who = aiLabel(q.provider);
    const label = q.label ? ' ' + q.label : '';
    const left = Number.isFinite(q.left) ? Math.max(0, Math.round(q.left)) : null;
    const low = left !== null && left <= 20;
    let text;
    if (typeof q.used === 'number' && q.used > 0) {
      text = who + label + ' -' + q.used + '%' + (left !== null ? '（剩 ' + left + '%）' : '');
    } else if (typeof q.used === 'number' && q.used === 0 && runs > 0) {
      text = who + label + ' 几乎没动' + (left !== null ? '（剩 ' + left + '%）' : '');
    } else if (left !== null) {
      text = who + label + ' 剩 ' + left + '%';
    } else continue;
    items.push({ kind: 'quota', text, ...(low ? { low: true } : {}) });
  }
  if (runs > 0) {
    const mins = Math.round((Number(usage.ms) || 0) / 60000);
    const runText = tokens > 0 || quotas.length
      ? '共 ' + runs + ' 次调用'
      : '已调用 ' + runs + ' 次' + (mins >= 1 ? '（约 ' + mins + ' 分钟）' : '');
    items.push({ kind: 'runs', text: runText });
  }
  if (!items.length) return null;

  const shortParts = [];
  if (tokens > 0) shortParts.push(formatTokens(tokens));
  const firstQuota = items.find(i => i.kind === 'quota');
  if (firstQuota) shortParts.push(firstQuota.text);
  if (!shortParts.length && runs > 0) shortParts.push('已调用 ' + runs + ' 次');

  return {
    tokens,
    runs,
    short: shortParts.join(' · '),
    detail: items.map(i => i.text).join(' · '),
    items,
  };
}

// Compute the Swarm visualization payload for one floor's active request. Returns null when /swarm is not set on it.
// scope: the one step /swarm was said for (swarm.js SCOPES), or null. On a floor without that step nothing goes side by side.
const SCOPE_WORDS = { modules: '开发多模块', chapters: '论文分章', forks: '研究多方案', seeds: '研究多种子' };
const SCOPE_FLOOR = { modules: ['build'], chapters: ['writing', 'survey'], forks: ['research'], seeds: ['research'] };
function swarmView({ template, swarm, maxParallel = null, view = null, workerSteps = [], document = null, research = null, machine = null, running = false, usage = null, scope = null, throttled = null, adjustments = null }) {
  const asked = Number(swarm);
  if (!Number.isInteger(asked) || asked < 2) return null;
  const normalizedAdj = normalizeAdjustments(adjustments, throttled);
  let out;
  const kind = template || 'build';
  if (SCOPE_WORDS[scope] && !SCOPE_FLOOR[scope].includes(kind)) {
    out = { asked, limit: 1, active: 0, done: 0, total: 0, status: 'unsupported', scope: SCOPE_WORDS[scope],
      capReason: '只并行「' + SCOPE_WORDS[scope] + '」，这一层没有这一步', summary: '/swarm 只并行「' + SCOPE_WORDS[scope] + '」，这一层照常一件一件做', lanes: [] };
  } else if (template === 'writing') out = writingSwarm({ asked, maxParallel, document, running, throttled, adjustments: normalizedAdj });
  else if (template === 'research') out = researchSwarm({ asked, research, machine, running });
  else if (template === 'survey' || template === 'ops') {
    out = {
      asked, limit: 1, active: 0, done: 0, total: 0, status: 'unsupported',
      scope: template === 'survey' ? '调研层' : '例行运营',
      capReason: '该层按顺序执行，不拆分多路子代理',
      summary: '/swarm 并行作用于开发多模块、论文分章与研究复现',
      lanes: [],
    };
  } else {
    out = buildSwarm({ asked, maxParallel, view, workerSteps, running, throttled, adjustments: normalizedAdj });
  }
  if (SCOPE_WORDS[scope] && out.status !== 'unsupported') {
    out = { ...out, scope: SCOPE_WORDS[scope], only: true,
      ...(out.status === 'armed' && kind === 'research' ? { summary: out.limit + ' 路待命 · 只并行「' + SCOPE_WORDS[scope] + '」这一步' } : {}) };
  }
  const crew = team(out, kind);   // 协调者 / 执行者 / 检查者（swarm-team.js）
  if (crew) out = { ...out, team: crew };
  const cost = formatCost(usage);
  return {
    ...out,
    ...(normalizedAdj.length ? { adjustments: normalizedAdj } : {}),
    ...(cost ? { cost } : {}),
  };
}

// Compact badge copy for floor headers, folded rows, and mobile peek.
function badgeText(sv) {
  if (!sv) return '';
  if (sv.status === 'active') return '蜂群 ' + sv.active + '/' + sv.limit + '路';
  if (sv.status === 'done') return '蜂群完成';
  if (sv.status === 'unsupported') return '蜂群 ×' + sv.asked + '（顺序）';
  return '蜂群 ×' + sv.limit;
}

module.exports = { swarmView, badgeText, formatTokens, formatCost, aiLabel, shortModelLabel };
