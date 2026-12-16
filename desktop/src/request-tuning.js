'use strict';
// 一条需求的临时设定（2026-12-14 用户：/ 命令「全做吧」）：/model 换个模型、/effort 让某一环多想点或少想点、/plan 只出方案不自动开工。
// 平时软件按环节自动定模型和强度（costs.js、providers.js），这里只记用户对某一条需求的插手，跑 AI 时由 main.js runAI 套上去。
//   · 环节（STAGES）就是楼层步骤里看得到的那几个：规划、写代码、检查、实验、写稿、审稿。
//   · /effort 不写环节：只管这条需求最费脑的那一环（开发 = 写代码，研究 = 实验，写作 / 调研 = 写稿）。
//   · /model 不写环节（或写「全部」）：管这条需求除「检查」「审稿」以外的环节，检查和审稿要另一家 AI 把关，不跟着换；
//     写了环节（「/model 写代码 opus」，命令块里先选环节再选模型）就只换那一环，检查、审稿也可以单独换。
// 记在 <userData>/request-tuning.json；纯函数（parseModel / parseEffort / stageOfRun / overrideFor）不读写文件，方便测试。
const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const STAGES = Object.freeze([
  { id: 'plan', word: '规划' }, { id: 'read', word: '精读' }, { id: 'code', word: '写代码' },
  { id: 'check', word: '检查' }, { id: 'experiment', word: '实验' }, { id: 'critique', word: '挑毛病' },
  { id: 'draft', word: '写稿' }, { id: 'review', word: '审稿' },
]);
const INDEPENDENT_STAGES = Object.freeze(['check', 'critique', 'review']);
const STAGE_WORD = Object.freeze(Object.fromEntries(STAGES.map(s => [s.id, s.word])));
const STAGE_ALIASES = [
  ['plan', /^(?:规划|大纲|方案|路线图|plan|roadmap)$/i],
  ['read', /^(?:精读|读文献|文献|调研|检索|read|survey)$/i],
  ['code', /^(?:写代码|编码|开发|代码|code|write)$/i],
  ['check', /^(?:检查|查代码|复核|核对|check|verify)$/i],
  ['experiment', /^(?:实验|训练|研究|分析|experiment|exp)$/i],
  ['critique', /^(?:挑毛病|质疑|批评|critique)$/i],
  ['draft', /^(?:写稿|写作|起草|论文|draft)$/i],
  ['review', /^(?:审稿|评审|预审|返修|review)$/i],
];
const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh']);
const EFFORT_ALIASES = [
  ['low', /^(?:low|低|少想点?|快)$/i], ['medium', /^(?:medium|med|中)$/i], ['high', /^(?:high|高|多想点?)$/i],
  ['xhigh', /^(?:xhigh|x-high|max|极高|最高|拉满)$/i],
];
const RESET_RE = /^(?:reset|clear|auto|default|重置|恢复默认|取消|清除)$/i;
// The stage that takes the most thought on each kind of floor: what /effort means without a stage named.
const HARDEST = Object.freeze({ build: 'code', research: 'experiment', writing: 'draft', survey: 'read', ops: 'code' });
const MAX_ENTRIES = 2000;

const stageOf = word => (STAGE_ALIASES.find(([, re]) => re.test(word)) || [null])[0];
const effortOf = word => (EFFORT_ALIASES.find(([, re]) => re.test(word)) || [null])[0];
const words = args => String(args || '').trim().split(/\s+/).filter(Boolean);
function rest(args, n) {
  const s = String(args || '');
  let i = 0, skipped = 0;
  while (i < s.length && skipped < n) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    while (i < s.length && !/\s/.test(s[i])) i++;
    skipped++;
  }
  while (i < s.length && /[ \t]/.test(s[i])) i++;
  if (s[i] === '\r') i++;
  if (s[i] === '\n') i++;
  return s.slice(i).trimEnd();
}

// 「/effort 写代码 high 把登录做完」「/effort high」「/effort 检查 xhigh」「/effort reset」: { stage | null, effort?, reset?, text } or { error }.
function parseEffort(args) {
  const w = words(args);
  const named = w[0] === '默认' || Boolean(w[0] && stageOf(w[0]));   // 「默认」: the hardest stage, as with no stage
  const stage = w[0] && w[0] !== '默认' ? stageOf(w[0]) : null;
  const raw = (named ? w[1] : w[0]) || '';
  if (RESET_RE.test(raw)) return { stage, reset: true, text: rest(args, named ? 2 : 1) };
  const level = effortOf(raw);
  if (!level) return { error: '思考强度写 low、medium、high 或 xhigh（写 reset 恢复默认），可以在前面加环节，比如「/effort 写代码 high」。环节有：' + STAGES.map(s => s.word).join('、') + '。' };
  return { stage, effort: level, text: rest(args, named ? 2 : 1) };
}

// The model a word names: { provider, model, label } or null. Claude takes its aliases as they are; the others are matched to the
// closest model the program really lists when the run starts (main.js realModel), so a short name like 「sol」 is enough.
function resolveModel(word) {
  const w = String(word || '').trim().toLowerCase();
  if (!w || !/^[a-z0-9][a-z0-9._:/-]{0,79}$/.test(w)) return null;
  let m;
  if ((m = /^(?:claude-)?(opus|sonnet|haiku)(?:[-\d.]*)$/.exec(w))) return { provider: 'claude', model: m[1], label: 'Claude ' + m[1][0].toUpperCase() + m[1].slice(1) };
  if (w === 'claude') return { provider: 'claude', model: null, label: 'Claude' };
  if (/^gemini-/.test(w)) return { provider: 'antigravity', model: w, label: w };
  if (/^(?:gemini|neon|antigravity|agy)$/.test(w)) return { provider: 'antigravity', model: 'gemini-4-neon-high', label: 'Gemini 4 Neon High' };
  if (w === 'hydrogen') return { provider: 'antigravity', model: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen' };
  if (/^(?:codex|gpt|chatgpt|openai)$/.test(w)) return { provider: 'codex', model: null, label: 'ChatGPT（Codex）' };
  if (/^gpt-|^(?:sol|luna|astra)$/.test(w)) return { provider: 'codex', model: w, label: 'Codex ' + w };
  if (/^deepseek|^flash$/.test(w)) return { provider: 'deepseek', model: 'deepseek/deepseek-flash', label: 'DeepSeek V4.1 Flash' };
  if (/^(?:zhipuai\/)?glm/.test(w)) {
    if (/flash/.test(w)) return { provider: 'glm', model: 'zhipuai/glm-5.3-flash', label: 'GLM-5.3 Flash' };
    if (/5\.3/.test(w)) return { provider: 'glm', model: 'zhipuai/glm-5.3', label: 'GLM-5.3' };
    return { provider: 'glm', model: 'zhipuai/glm-5.4', label: 'GLM-5.4' };
  }
  if (/^kimi/.test(w)) return { provider: 'kimi', model: null, label: 'Kimi' };
  if (/^grok/.test(w)) return { provider: 'grok', model: null, label: 'Grok' };
  return null;
}

// 「/model opus 把登录页做完」「/model 写代码 opus」「/model 全部 sol」「/model reset」: { model?, reset?, stage | null, text } or { error }.
function parseModel(args) {
  const w = words(args);
  const named = w[0] === '全部' || Boolean(w[0] && stageOf(w[0]) && !resolveModel(w[0]));
  const stage = named && w[0] !== '全部' ? stageOf(w[0]) : null;
  const word = named ? w[1] : w[0];
  if (word && RESET_RE.test(word)) return { stage, reset: true, text: rest(args, named ? 2 : 1) };
  const model = word ? resolveModel(word) : null;
  if (!model) return { error: (word ? '不认识「' + word + '」这个模型。' : '') + '在 /model 后面写模型名（如 opus、sonnet、sol、neon、deepseek、glm、kimi、grok）或 reset；前面可以加环节，比如「/model 写代码 opus」。' };
  return { model, stage, text: rest(args, named ? 2 : 1) };
}

// Which stage a run is: what the caller said (worker: code / check; planning: plan), else from the step it records and the floor.
function stageOfRun({ stage = null, step = null, template = null } = {}) {
  if (stage && STAGE_WORD[stage]) return stage;
  const s = String(step || '');
  if (s === 'paper-review' || s === 'mock-review' || s === 'rebuttal') return 'review';
  if (s === 'critique') return 'critique';
  if (s === 'review' || s === 'field-critic' || s === 'claim-check' || /^\d+-review$/.test(s)) return 'check';
  if (s === 'roadmap' || s === 'pivot' || s === 'plan') return 'plan';
  if (s === 'read' || s === 'field-read' || s === 'study') return 'read';
  if (s === 'change') return 'code';
  if (template === 'research') return 'experiment';
  if (template === 'writing' || template === 'survey') return 'draft';
  return null;
}

// What to change in one run of this stage: { provider?, model?, effort? } (empty when nothing was asked for this request).
function overrideFor(entry, stage) {
  if (!entry || !stage) return {};
  const out = {};
  const own = entry.models?.[stage];   // 「/model 写代码 opus」: this stage only, check/critique/review included when named
  if (own) { out.provider = own.provider; out.model = own.model; }
  else if (entry.model && !INDEPENDENT_STAGES.includes(stage)) { out.provider = entry.model.provider; out.model = entry.model.model; }
  const level = entry.effort?.[stage];
  if (EFFORTS.includes(level)) out.effort = level;
  return out;
}

// One AI run of a tuned request: the provider, model and effort it really goes with. canUse(provider): connected and not resting;
// presetFor(provider, level): the app's preset model for a provider named without a model (/model claude). A resumed session stays
// with its own program, and an independent review step never overrides back to an excluded author provider.
function tuneRun({ id, options = {}, entry, template = null, canUse = () => true, presetFor = () => null }) {
  if (!entry) return { id, options };
  const stage = stageOfRun({ stage: options.stage, step: options.activity?.step, template })
    || (options.mode === 'write' ? 'code' : options.mode === 'review' ? 'check' : null);
  const want = overrideFor(entry, stage);
  const out = { ...options };
  const excluded = Array.isArray(options.exclude) ? options.exclude : [];
  if (want.provider && !options.resume && !excluded.includes(want.provider) && (want.provider === id || canUse(want.provider))) {
    id = want.provider;
    if (want.model) { out.model = want.model; delete out.level; }   // the model asked for stands; a level would pick the preset again
    else out.model = presetFor(id, ['light', 'normal', 'hard'].includes(options.level) ? options.level : 'normal');
  }
  if (want.effort) out.effort = want.effort;
  return { id, options: out, stage };
}

// The tag on the request: 「写代码 · high」「Claude Opus」「只出方案」.
function label(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.planOnly) parts.push('只出方案');
  if (entry.model) parts.push(entry.model.label);
  for (const s of STAGES) if (entry.models?.[s.id]) parts.push(s.word + ' · ' + entry.models[s.id].label);
  for (const s of STAGES) if (entry.effort?.[s.id]) parts.push(s.word + ' · ' + entry.effort[s.id]);
  return parts.join('，');
}

class TuningStore {
  constructor(file) {
    this.file = file;
    this.items = {};
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw.items === 'object') for (const [id, v] of Object.entries(raw.items)) { const e = clean(v); if (e) this.items[id] = e; }
    } catch { /* first run */ }
  }
  get(id) { return typeof id === 'string' && this.items[id] ? this.items[id] : null; }
  // patch: { model?, effort?: { stage, level }, planOnly?, clearModel?, clearEffort? }; merged into what this request already has.
  set(id, patch, at = Date.now()) {
    if (typeof id !== 'string' || !id || !patch) return null;
    const now = { ...(this.items[id] || {}), at };
    if (patch.clearModel) {
      if (patch.stage && STAGE_WORD[patch.stage]) {
        if (now.models) { now.models = { ...now.models }; delete now.models[patch.stage]; }
      } else {
        delete now.model;
        delete now.models;
      }
    }
    if (patch.clearEffort) {
      if (patch.stage && STAGE_WORD[patch.stage]) {
        if (now.effort) { now.effort = { ...now.effort }; delete now.effort[patch.stage]; }
      } else {
        delete now.effort;
      }
    }
    if (patch.model && patch.stage && STAGE_WORD[patch.stage]) now.models = { ...(now.models || {}), [patch.stage]: patch.model };
    else if (patch.model) now.model = patch.model;
    if (patch.effort && STAGE_WORD[patch.effort.stage] && EFFORTS.includes(patch.effort.level)) now.effort = { ...(now.effort || {}), [patch.effort.stage]: patch.effort.level };
    if (patch.planOnly === true) now.planOnly = true;
    else if (patch.planOnly === false) delete now.planOnly;
    const entry = clean(now);
    if (!entry) {
      if (this.items[id]) { delete this.items[id]; this.save(); }
      return null;
    }
    this.items[id] = entry;
    const ids = Object.keys(this.items);
    if (ids.length > MAX_ENTRIES) for (const old of ids.sort((a, b) => this.items[a].at - this.items[b].at).slice(0, ids.length - MAX_ENTRIES)) delete this.items[old];
    this.save();
    return entry;
  }
  forget(id) { if (this.items[id]) { delete this.items[id]; this.save(); } }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, { items: this.items });
  }
}
function clean(v) {
  if (!v || typeof v !== 'object') return null;
  const out = { at: Number(v.at) || 0 };
  const modelOf = m => (m && typeof m.provider === 'string' && typeof m.label === 'string'
    ? { provider: m.provider, model: typeof m.model === 'string' ? m.model : null, label: m.label.slice(0, 60) } : null);
  if (modelOf(v.model)) out.model = modelOf(v.model);
  const models = {};
  for (const [k, m] of Object.entries(v.models || {})) if (STAGE_WORD[k] && modelOf(m)) models[k] = modelOf(m);
  if (Object.keys(models).length) out.models = models;
  const effort = {};
  for (const [k, lvl] of Object.entries(v.effort || {})) if (STAGE_WORD[k] && EFFORTS.includes(lvl)) effort[k] = lvl;
  if (Object.keys(effort).length) out.effort = effort;
  if (v.planOnly === true) out.planOnly = true;
  return out.model || out.models || out.effort || out.planOnly ? out : null;
}

module.exports = { STAGES, STAGE_WORD, INDEPENDENT_STAGES, EFFORTS, HARDEST, TuningStore, parseEffort, parseModel, resolveModel, stageOfRun, overrideFor, tuneRun, label };
