'use strict';
// Which model, at which thinking strength, drives a figure in 整栋楼 (the hover card, 2026-12-05: the user asked for 思考强度 too).
// One line such as 「Claude（Sonnet · 思考强度 中）」. The strength is what is really sent for that model (planner.effortOf): a level
// asked for this run (effort), else the one the work's level asks for (level), else what the model id or alias carries; Codex left
// alone uses its own settings (codex: modelInfo.codexDefaults()). Models that take no strength say so instead of guessing.

const providers = require('./providers');
const planner = require('./planner');
const { effortWords } = require('./model-info');

// the short names the building already shows under each figure (renderer/floors.js AI_NAMES)
const SHORT = Object.freeze({ claude: 'Claude', codex: 'ChatGPT', antigravity: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM' });
const NO_DIAL = Object.freeze({ deepseek: '不分档', glm: '不分档', kimi: '不分档', grok: '不分档' });
const ANTIGRAVITY = /^gemini-([0-9][a-z0-9.]*)-([a-z]+)-(?:low|medium|high|xhigh)$/;
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

function modelLabel(provider, model) {
  if (!model) return provider === 'codex' ? null : '它自己的默认模型';
  const preset = providers.MODELS[provider];
  const option = preset && preset.options.find(([value]) => value === model);
  if (option) return option[1].replace(/（.*）$/, '').replace(/ (?:High|Extra)$/, '');
  const g = provider === 'antigravity' && ANTIGRAVITY.exec(model);
  if (g) return 'Gemini ' + g[1] + ' ' + cap(g[2]);
  if (provider === 'claude' && /^(haiku|sonnet|opus)$/.test(model)) return cap(model);
  return model;
}

function strengthOf(provider, model, { effort = null, level = null, codex = null } = {}) {
  let wanted = providers.EFFORTS.includes(effort) ? effort : null;
  if (!wanted && level) { try { wanted = providers.effortFor(provider, level, model); } catch { wanted = null; } }
  const sent = planner.effortOf(provider, model, wanted);
  if (sent.sent) return effortWords(sent.sent);
  if (provider === 'claude' && model === 'haiku') return '不可调';   // Haiku takes no --effort
  if (provider === 'codex') return effortWords(codex?.effort) || '按 Codex 自己的设置';
  return NO_DIAL[provider] || '按它自己的默认';
}

function driveWords(provider, model, options = {}) {
  provider = providers.canonical(provider);
  const name = SHORT[provider] || providers.provider(provider).name;
  const label = modelLabel(provider, model) || modelLabel(provider, options.codex?.model) || 'Codex 自己的默认模型';
  return name + '（' + label + ' · 思考强度 ' + strengthOf(provider, model, options) + '）';
}

module.exports = { driveWords, modelLabel, strengthOf };
