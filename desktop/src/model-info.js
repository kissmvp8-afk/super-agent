'use strict';
// What model, and how hard it thinks, each AI really uses: shown wherever the app says who does a module ("由谁来做").
//   * Claude Code: the app picks both (--model and --effort, planner.js), so they are known exactly;
//   * Codex: the app leaves the model to Codex itself, so it is read from Codex's own settings (<CODEX_HOME>/config.toml: model,
//     model_reasoning_effort), else from the last session Codex recorded (<CODEX_HOME>/sessions/**/rollout-*.jsonl: its
//     turn_context names the model and effort it ran with); when neither says, the words say so plainly;
//   * the others: their own default, as their own settings say.
// Only files on this computer are read, never sent anywhere; nothing is written.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EFFORT_WORDS = Object.freeze({ minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' });
// How hard Claude thinks when a run names no effort of its own: high for both (2026-12-14, the user agreed: Sonnet medium -> high
// scores 31 -> 41 on Artificial Analysis' index; planning and checking spend few tokens, writing code is never done at low). The
// main work flow names it anyway (providers.workEffort).
const CLAUDE_EFFORT = Object.freeze({ sonnet: 'high', opus: 'high' });

const effortWords = effort => (effort && EFFORT_WORDS[effort]) || effort || null;

function codexHome(env = process.env, home = os.homedir()) {
  return env.CODEX_HOME || path.join(home, '.codex');
}

// model and model_reasoning_effort at the top level of config.toml (before any [section]).
function codexConfig(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break;
    const m = /^\s*(model|model_reasoning_effort)\s*=\s*["']([^"']{1,80})["']/.exec(line);
    if (m) out[m[1] === 'model' ? 'model' : 'effort'] = m[2];
  }
  return out;
}

// The model and effort of the last turn in a Codex session record.
function codexRollout(text) {
  let found = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.includes('"turn_context"')) continue;
    try {
      const v = JSON.parse(line);
      const p = v && v.type === 'turn_context' && v.payload;
      if (p && typeof p.model === 'string') {
        const effort = p.effort || p.reasoning_effort || (p.reasoning && p.reasoning.effort);
        found = { model: p.model.slice(0, 80), effort: typeof effort === 'string' ? effort.slice(0, 20) : null };
      }
    } catch { /* not a record line */ }
  }
  return found;
}

// The newest rollout file: sessions/<year>/<month>/<day>/rollout-*.jsonl, newest names last.
function newestRollout(sessions) {
  let dir = sessions;
  for (let depth = 0; depth < 3; depth++) {
    let names;
    try { names = fs.readdirSync(dir).filter(n => /^\d+$/.test(n)).sort(); } catch { return null; }
    if (!names.length) return null;
    dir = path.join(dir, names[names.length - 1]);
  }
  let files;
  try { files = fs.readdirSync(dir).filter(n => /^rollout-.*\.jsonl$/.test(n)).sort(); } catch { return null; }
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

function readTail(file, bytes = 256 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8');
  } finally { fs.closeSync(fd); }
}

// What Codex runs with when the app does not name a model: {model, effort} (either may be null).
function codexDefaults({ env = process.env, home = os.homedir() } = {}) {
  const root = codexHome(env, home);
  let conf = {};
  try { conf = codexConfig(fs.readFileSync(path.join(root, 'config.toml'), 'utf8')); } catch { /* no settings file */ }
  let last = {};
  if (!conf.model || !conf.effort) {
    try { const file = newestRollout(path.join(root, 'sessions')); if (file) last = codexRollout(readTail(file)); } catch { /* none yet */ }
  }
  return { model: conf.model || last.model || null, effort: conf.effort || last.effort || null };
}

// The words for one AI and model: "Opus · 思考强度 高", "gpt-5.5 · 思考强度 中", or a plain sentence when it cannot be known.
function describe(provider, model, { label = null, codex = null } = {}) {
  const name = label || model;
  if (provider === 'claude' && model) {
    const effort = effortWords(CLAUDE_EFFORT[model]);
    return name + (effort ? ' · 思考强度 ' + effort : '');
  }
  if (provider === 'codex' && !model) {
    const d = codex || {};
    if (!d.model) return 'Codex 自己的默认模型（用过一次后这里会显示具体名字）';
    return d.model + ' · 思考强度 ' + (effortWords(d.effort) || '按 Codex 默认');
  }
  if (!model) return '它自己的默认模型（以它的设置为准）';
  return name;
}

module.exports = { EFFORT_WORDS, CLAUDE_EFFORT, effortWords, codexConfig, codexRollout, newestRollout, codexDefaults, describe };
