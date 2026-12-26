'use strict';
// 一条需求的临时设定（2026-12-14 用户：/ 命令「全做吧」）：/model 换个模型、/effort 让某一环多想点或少想点、/plan 只出方案不自动开工。
// 平时软件按环节自动定模型和强度（costs.js、providers.js），这里只记用户对某一条需求的插手，跑 AI 时由 main.js runAI 套上去。
//   · 环节（STAGES）：规划、精读（调研层读论文）、写代码、检查、实验、挑毛病、写稿、审稿、看成品（开发层整件做完后的成品检查；
//     没单独说时跟着「检查」）。大纲页的转轮（stage-dials.js）改的也是这里：定大纲、看成品，和各环的思考强度。
//   · /effort 不写环节：只管这条需求最费脑的那一环（开发 = 写代码，研究 = 实验，写作 / 调研 = 写稿）。
//   · /model 不写环节（或写「全部」）：管这条需求除「检查」「挑毛病」「审稿」以外的环节，这几环要另一家 AI 把关，不跟着换；
//     写了环节（「/model 写代码 opus」，命令块里先选环节再选模型）就只换那一环，检查、审稿也可以单独换。独立复核排除的作者 AI
//     （options.exclude）不会被 /model 换回来。写 reset 清掉设定（「/model reset」「/effort 检查 reset」「/model 模块2 reset」）。
//   · 具体步骤（PARTS，2026-12-15 用户：「不能选 swarm 或 model 的时候全局应用到该代码上面，要细分到某一个步骤」）：
//     开发层的某个模块（「/model 模块2 opus」只换模块 2 的编写，「模块2 检查 sol」只换它的检查）、论文的某一章（「第3章」起草、
//     「第3章 检查」核稿）、研究层每轮的某一步（改配置、审改动、写结论、挑毛病、定路线图）。具体步骤 > 环节 > 整条需求。
// 记在 <userData>/request-tuning.json；纯函数（parseModel / parseEffort / stageOfRun / partOfRun / overrideFor）不读写文件，方便测试。
const fs = require('node:fs');
const path = require('node:path');
const { models: MODELS } = require('./catalog-loader').catalog;
const { writeStateJson } = require('./state-json');

const STAGES = Object.freeze([
  { id: 'plan', word: '规划' }, { id: 'read', word: '精读' }, { id: 'code', word: '写代码' },
  { id: 'check', word: '检查' }, { id: 'experiment', word: '实验' }, { id: 'critique', word: '挑毛病' },
  { id: 'draft', word: '写稿' }, { id: 'review', word: '审稿' }, { id: 'final', word: '看成品' },
]);
const INDEPENDENT_STAGES = Object.freeze(['check', 'critique', 'review', 'final']);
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
  ['final', /^(?:看成品|成品|成品检查|验成品|final)$/i],
];
const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh']);
const EFFORT_ALIASES = [
  ['low', /^(?:low|低|少想点?|快)$/i], ['medium', /^(?:medium|med|中)$/i], ['high', /^(?:high|高|多想点?)$/i],
  ['xhigh', /^(?:xhigh|x-high|max|极高|最高|拉满)$/i],
];
const RESET_RE = /^(?:reset|clear|auto|default|重置|恢复默认|取消|清除)$/i;
// The stage that takes the most thought on each kind of floor: what /effort means without a stage named.
const HARDEST = Object.freeze({ build: 'code', research: 'experiment', writing: 'draft', survey: 'draft', ops: 'code' });
const MAX_ENTRIES = 2000;

// ---- 具体步骤 -------------------------------------------------------------------------------------------------------------------------
// key: 'module:<0 起的序号>[:check]'、'chapter:<0 起的序号>[:check]'、'step:<研究步骤>'。说法：「模块2」「M2」「第3章」「改配置」…
// The words (「模块2」「第3章」「改配置」「检查」) are read by slash-commands.js, which the page's command picker shares.
const { RESEARCH_STEPS, partWord, SIDE_CHECK, SIDE_WRITE } = require('./slash-commands');
const partKey = (p, check = false) => (!p ? null : p.kind === 'step' ? 'step:' + p.step : p.kind + ':' + p.index + (check ? ':check' : ''));
// 「模块 2」「模块 2 的检查」「第 3 章」「第 3 章的核稿」「改配置」: what a key reads as.
function partName(key) {
  const m = /^(module|chapter):(\d+)(:check)?$/.exec(String(key || ''));
  if (m) return (m[1] === 'module' ? '模块 ' + (Number(m[2]) + 1) : '第 ' + (Number(m[2]) + 1) + ' 章') + (m[3] ? (m[1] === 'module' ? '的检查' : '的核稿') : '');
  const s = /^step:(\w+)$/.exec(String(key || ''));
  return s && RESEARCH_STEPS[s[1]] ? '「' + RESEARCH_STEPS[s[1]] + '」这一步' : '';
}
const validPart = key => Boolean(partName(key));
// The words before the model or level: [part word, side word?] → { part: key | null, used: words consumed }.
function readPart(w) {
  const p = partWord(w[0]);
  if (!p) return { part: null, used: 0 };
  if (p.kind !== 'step' && w[1] && SIDE_CHECK.test(w[1])) return { part: partKey(p, true), used: 2 };
  if (p.kind !== 'step' && w[1] && SIDE_WRITE.test(w[1])) return { part: partKey(p), used: 2 };
  return { part: partKey(p), used: 1 };
}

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
  const at = readPart(w);
  if (at.part) {
    const raw = w[at.used] || '';
    if (RESET_RE.test(raw)) return { stage: null, part: at.part, reset: true, text: rest(args, at.used + 1) };
    const level = effortOf(raw);
    if (!level) return { error: '在' + partName(at.part) + '后面写思考强度：low、medium、high 或 xhigh（写 reset 恢复默认），比如「/effort 模块2 high」。' };
    return { stage: null, part: at.part, effort: level, text: rest(args, at.used + 1) };
  }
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
  if (/^deepseek|^flash$/.test(w)) {
    const { normal, options } = MODELS.deepseek;
    const [model, label] = options.find(([id]) => id === w || id === 'deepseek/' + w)
      || options.find(([id]) => id === (w === 'flash' ? MODELS.deepseek.light : normal));
    return { provider: 'deepseek', model, label: 'DeepSeek ' + label };
  }
  if (/^(?:zhipuai\/)?glm/.test(w)) {
    if (/flash/.test(w)) return { provider: 'glm', model: 'zhipuai/glm-5.3-flash', label: 'GLM-5.3 Flash' };
    if (/5\.3/.test(w)) return { provider: 'glm', model: 'zhipuai/glm-5.3', label: 'GLM-5.3' };
    return { provider: 'glm', model: 'zhipuai/glm-5.4', label: 'GLM-5.4' };
  }
  if (/^kimi/.test(w)) return { provider: 'kimi', model: null, label: 'Kimi' };
  if (/^(?:api|direct|openai-compat)$/.test(w)) return { provider: 'openai-compat', model: null, label: 'API 直连' };
  if (/^grok/.test(w)) return { provider: 'grok', model: null, label: 'Grok' };
  return null;
}

// 「/model opus 把登录页做完」「/model 写代码 opus」「/model 全部 sol」「/model reset」: { model?, reset?, stage | null, text } or { error }.
function parseModel(args) {
  const w = words(args);
  const at = readPart(w);
  if (at.part) {
    const word = w[at.used];
    if (word && RESET_RE.test(word)) return { stage: null, part: at.part, reset: true, text: rest(args, at.used + 1) };
    const model = word ? resolveModel(word) : null;
    if (!model) return { error: (word ? '不认识「' + word + '」这个模型。' : '') + '在' + partName(at.part) + '后面写模型名，比如「/model 模块2 opus」「/model 第3章 neon」「/model 改配置 sol」。' };
    return { model, stage: null, part: at.part, text: rest(args, at.used + 1) };
  }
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
  if (template === 'research') return 'experiment';
  if (template === 'writing' || template === 'survey') return 'draft';
  return null;
}

// Which part a run is: what the caller said (worker: the module), else from the step it records (paper-work: 「3-draft」, research).
function partOfRun({ part = null, step = null, template = null } = {}) {
  if (part && validPart(part)) return part;
  const m = /^(\d{1,3})-(draft|review)$/.exec(String(step || ''));
  if (m) return 'chapter:' + Number(m[1]) + (m[2] === 'review' ? ':check' : '');
  if (template === 'research' && RESEARCH_STEPS[step]) return 'step:' + step;
  return null;
}

// What to change in one run of this stage (and part): { provider?, model?, effort? } (empty when nothing was asked for it).
// The part said for this very step wins, then the stage, then the whole request.
function overrideFor(entry, stage, part = null) {
  if (!entry || (!stage && !part)) return {};
  const out = {};
  const mine = part ? entry.parts?.[part] : null;
  if (mine?.model) { out.provider = mine.model.provider; out.model = mine.model.model; }
  if (EFFORTS.includes(mine?.effort)) out.effort = mine.effort;
  if (!stage) return out;
  // the look at the finished product follows what was said for checking, unless it was given an AI of its own
  const said = map => map?.[stage] || (stage === 'final' ? map?.check : undefined);
  const own = out.provider ? null : said(entry.models);   // 「/model 写代码 opus」: this stage only, check/critique/review included when named
  if (own) { out.provider = own.provider; out.model = own.model; }
  else if (!out.provider && entry.model && !INDEPENDENT_STAGES.includes(stage)) { out.provider = entry.model.provider; out.model = entry.model.model; }
  const level = said(entry.effort);
  if (!out.effort && EFFORTS.includes(level)) out.effort = level;
  return out;
}

// One AI run of a tuned request: the provider, model and effort it really goes with. canUse(provider): connected and not resting;
// presetFor(provider, level): the app's preset model for a provider named without a model (/model claude). A resumed session stays
// with its own program, and an independent review step never overrides back to an excluded author provider.
function tuneRun({ id, options = {}, entry, template = null, canUse = () => true, presetFor = () => null }) {
  if (!entry) return { id, options };
  const stage = stageOfRun({ stage: options.stage, step: options.activity?.step, template })
    || (options.mode === 'write' ? 'code' : options.mode === 'review' ? 'check' : null);
  const part = partOfRun({ part: options.part, step: options.activity?.step, template });
  const want = overrideFor(entry, stage, part);
  const out = { ...options };
  const asList = v => (Array.isArray(v) ? v : v instanceof Set ? [...v] : []);
  const excluded = [...asList(options.excludeProviders), ...asList(options.exclude)];
  if (want.provider && !options.resume && !excluded.includes(want.provider) && (want.provider === id || canUse(want.provider))) {
    id = want.provider;
    if (want.model) { out.model = want.model; delete out.level; }   // the model asked for stands; a level would pick the preset again
    else out.model = presetFor(id, ['light', 'normal', 'hard'].includes(options.level) ? options.level : 'normal');
  }
  if (want.effort) out.effort = want.effort;
  return { id, options: out, stage, part };
}

// The outline's drums (stage-dials.js) write who writes and checks a module into the outline itself. What /model said earlier would
// still win when the work runs, so it is taken out of the way: the patches for TuningStore.set. picks: [{ index, role, job: { provider,
// model, label } }]; every: the pick is for all modules. A module still under a wider /model gets its pick said for that module.
function settle(entry, picks, { every = false } = {}) {
  if (!entry) return [];
  const out = [];
  const gone = new Set();
  if (every) for (const role of new Set(picks.map(p => p.role))) {
    const stage = role === 'write' ? 'code' : 'check';
    if (entry.models?.[stage]) { out.push({ clearModel: true, stage }); gone.add(stage); }
  }
  for (const { index, role, job } of picks) {
    const stage = role === 'write' ? 'code' : 'check';
    const part = partKey({ kind: 'module', index }, role !== 'write');
    if ((entry.models?.[stage] && !gone.has(stage)) || (role === 'write' && entry.model)) out.push({ part, model: job });
    else if (entry.parts?.[part]?.model) out.push({ part, clearModel: true });
  }
  return out;
}

// The tag on the request: 「写代码 · high」「Claude Opus」「只出方案」.
function label(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.planOnly) parts.push('只出方案');
  if (entry.model) parts.push(entry.model.label);
  for (const s of STAGES) if (entry.models?.[s.id]) parts.push(s.word + ' · ' + entry.models[s.id].label);
  for (const s of STAGES) if (entry.effort?.[s.id]) parts.push(s.word + ' · ' + entry.effort[s.id]);
  for (const [key, p] of sortedParts(entry)) parts.push(partName(key).replace(/^「(.*)」这一步$/, '$1') + ' · ' + partTag(p));
  return parts.join('，');
}
const partTag = p => [p.model?.label, p.effort].filter(Boolean).join(' · ');
const sortedParts = entry => Object.entries(entry?.parts || {}).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
// key -> the short tag drawn on that step's line in the floor's checklist (floor-steps.js): 「Claude Opus · high」.
function partTags(entry) {
  const out = {};
  for (const [key, p] of sortedParts(entry)) { const t = partTag(p); if (t) out[key] = t; }
  return out;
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
  // patch.follow: { side: 'write' | 'review', model | null }: the AI turned to for every module at once (the outline's drums), kept only so
  // that a module the AI adds later is given to it as well; it changes no run by itself.
  // patch: { model?, stage?, part?, effort?: { stage, level }, planOnly?, clearModel?, clearEffort? }; merged into what this request
  // already has. With a part (「模块2」), the model or level (or the reset) goes to that step only; a reset with neither stage nor part
  // clears every model (or level) of the request, the steps' included.
  set(id, patch, at = Date.now()) {
    if (typeof id !== 'string' || !id || !patch) return null;
    const now = { ...(this.items[id] || {}), at };
    const dropPart = field => {
      const all = { ...(now.parts || {}) };
      for (const key of patch.part ? [patch.part] : Object.keys(all)) {
        if (!all[key]) continue;
        const one = { ...all[key] };
        delete one[field];
        if (one.model || one.effort) all[key] = one; else delete all[key];
      }
      now.parts = all;
    };
    if (patch.part && validPart(patch.part) && (patch.clearModel || patch.clearEffort)) {
      if (patch.clearModel) dropPart('model');
      if (patch.clearEffort) dropPart('effort');
    } else if (patch.part && validPart(patch.part)) {
      const was = now.parts?.[patch.part] || {};
      const mine = { ...was, ...(patch.model ? { model: patch.model } : {}),
        ...(patch.effort && EFFORTS.includes(patch.effort.level) ? { effort: patch.effort.level } : {}) };
      now.parts = { ...(now.parts || {}), [patch.part]: mine };
    }
    const forPart = Boolean(patch.part && validPart(patch.part));
    if (patch.clearModel && !forPart) {
      if (patch.stage && STAGE_WORD[patch.stage]) {
        if (now.models) { now.models = { ...now.models }; delete now.models[patch.stage]; }
      } else {
        delete now.model;
        delete now.models;
        dropPart('model');
      }
    }
    if (patch.clearEffort && !forPart) {
      if (patch.stage && STAGE_WORD[patch.stage]) {
        if (now.effort) { now.effort = { ...now.effort }; delete now.effort[patch.stage]; }
      } else {
        delete now.effort;
        dropPart('effort');
      }
    }
    if (forPart) { /* done above */ }
    else if (patch.model && patch.stage && STAGE_WORD[patch.stage]) now.models = { ...(now.models || {}), [patch.stage]: patch.model };
    else if (patch.model) now.model = patch.model;
    if (!forPart && patch.effort && STAGE_WORD[patch.effort.stage] && EFFORTS.includes(patch.effort.level)) now.effort = { ...(now.effort || {}), [patch.effort.stage]: patch.effort.level };
    if (patch.follow && ['write', 'review'].includes(patch.follow.side)) now.follow = { ...(now.follow || {}), [patch.follow.side]: patch.follow.model };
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
  const parts = {};
  for (const [k, p] of Object.entries(v.parts || {}).slice(0, 60)) {
    if (!validPart(k) || !p || typeof p !== 'object') continue;
    const one = { ...(modelOf(p.model) ? { model: modelOf(p.model) } : {}), ...(EFFORTS.includes(p.effort) ? { effort: p.effort } : {}) };
    if (one.model || one.effort) parts[k] = one;
  }
  if (Object.keys(parts).length) out.parts = parts;
  if (v.planOnly === true) out.planOnly = true;
  const follow = {};
  for (const side of ['write', 'review']) if (modelOf(v.follow?.[side])) follow[side] = modelOf(v.follow[side]);
  if (Object.keys(follow).length) out.follow = follow;
  return out.model || out.models || out.effort || out.parts || out.planOnly || out.follow ? out : null;
}

module.exports = { STAGES, STAGE_WORD, INDEPENDENT_STAGES, EFFORTS, HARDEST, RESEARCH_STEPS, TuningStore, parseEffort, parseModel, resolveModel, stageOfRun,
  partOfRun, partWord, partKey, partName, overrideFor, tuneRun, settle, label, partTags };
