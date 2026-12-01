'use strict';
// The models each AI program really offers on this computer and account, so the app never asks for one by a name the program does
// not know (2026-11-28: Codex was asked for "astra", which is not a model id, and every research run failed as if the sign-in had
// expired; DeepSeek through OpenCode was asked for "deepseek-v4-flash", which OpenCode calls "deepseek-flash"; Gemini 4 Neon needs a
// paid Google plan, Gemini 4 Hydrogen does not).
//
// Each program is asked once for its list (Codex: its own model cache, else `codex debug models`; DeepSeek and 智谱: `opencode models
// <provider>`; Antigravity: `agy models`). A preset that is on the list is used as it is; one that is not is matched to the closest
// one that is (same kind: flash / pro / high / astra ..., newest version first); with no list (an older program, no network, no
// sign-in) the preset is kept and the run itself says plainly if the model is turned down (planner.js). Claude, Kimi and Grok take
// aliases or their own default, so they are not looked up.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { ALLOWED_MODELS: ALLOWED } = require('./providers');
const LIST_MS = 6 * 3600 * 1000;    // a list is asked for again after this long
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;

// What to run for a provider's list, and how to read it. null: not looked up.
const SOURCES = Object.freeze({
  codex: { command: 'codex', args: ['debug', 'models'], read: text => codexIds(text) },
  deepseek: { command: 'opencode', args: ['models', 'deepseek'], read: text => prefixed(text, 'deepseek/') },
  glm: { command: 'opencode', args: ['models', 'zhipuai'], read: text => prefixed(text, 'zhipuai/') },
  antigravity: { command: 'agy', args: ['models'], read: text => agyIds(text) },
});

function codexIds(text) {
  try {
    const data = JSON.parse(text);
    const models = Array.isArray(data) ? data : Array.isArray(data && data.models) ? data.models : [];
    const ids = models.map(m => (typeof m === 'string' ? m : m && m.slug)).filter(id => typeof id === 'string' && ID.test(id));
    if (ids.length) return [...new Set(ids)];
  } catch { /* not JSON: read the ids from the text */ }
  return [...new Set(String(text).match(/\bgpt-[0-9][a-z0-9.-]*\b/g) || [])];
}
const prefixed = (text, prefix) => [...new Set(String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith(prefix) && ID.test(l)))];
const agyIds = text => [...new Set((String(text).match(/\b(?:gemini|claude|gpt)-[a-z0-9][a-z0-9.-]*[a-z0-9]\b/g) || []).filter(id => ID.test(id)))];

// Codex keeps the list it last fetched in ~/.codex/models_cache.json: read that first (no program started, no network).
function codexCache({ env = process.env, home = os.homedir(), fsImpl = fs } = {}) {
  try {
    const file = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'models_cache.json');
    const text = fsImpl.readFileSync(file, 'utf8');
    return text.length < 4 * 1024 * 1024 ? codexIds(text) : [];
  } catch { return []; }
}

// "1.2.10" > "1.2.9": compares the numbers inside two ids, left to right.
function newer(a, b) {
  const x = (a.match(/\d+/g) || []).map(Number), y = (b.match(/\d+/g) || []).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return a.localeCompare(b);
}
const LEVEL_ORDER = ['low', 'medium', 'high', 'xhigh'];
const LEVELED = /^(.+)-(low|medium|high|xhigh)$/;
const words = id => id.split('/').pop().split('-').filter(w => w && !/^\d/.test(w));
// Models that need a paid plan (Gemini Neon); the free ones are never swapped for these.
const PAID = ['neon'];
const paid = id => words(String(id)).some(w => PAID.includes(w));

// The model to use for `wanted`, given the ids the program lists. Returns { model, changed }: the same id when it is listed (or when
// there is no list), else the closest listed one of the same kind (its last word: flash, pro, high, astra ...), sharing most words,
// newest first; else, for an OpenCode provider (which needs some model), any of its models; else null (the program's own default).
function choose(id, wanted, list) {
  // A provider the user limited to certain models (DeepSeek: V4.1 Flash) is never swapped to another one, however close: when its
  // list lacks the allowed model, the run is tried as it is and a refusal hands the work on (planner.run).
  if (ALLOWED[id]) {
    const allowed = ALLOWED[id].includes(wanted) ? wanted : ALLOWED[id][0];
    return { model: allowed, changed: allowed !== wanted, missing: Array.isArray(list) && list.length > 0 && !list.includes(allowed) };
  }
  if (!wanted || !Array.isArray(list) || !list.length || list.includes(wanted)) return { model: wanted, changed: false };
  // An id whose last word is a thinking level (Antigravity: gemini-4-hydrogen-high) keeps its model family first and only then moves
  // to the nearest level, or to the family's id without a level (2026-12-01: Hydrogen High, the free coordinator, was swapped for Neon
  // High, which needs a paid plan, only because both end in "high"). The family is its name words, whatever the version number, so a
  // newer Hydrogen (gemini-4.5-hydrogen-medium) still counts; the same version is preferred, then the newest.
  const leveled = String(wanted).match(LEVELED);
  const free = !paid(wanted);
  if (leveled) {
    const at = LEVEL_ORDER.indexOf(leveled[2]);
    const family = words(leveled[1]).join('-');
    const kin = list.map(m => ({ m, x: String(m).match(LEVELED) }))
      .filter(({ m, x }) => words(x ? x[1] : m).join('-') === family && (words(x ? x[1] : m).length > 0));
    const gap = k => (k.x ? Math.abs(LEVEL_ORDER.indexOf(k.x[2]) - at) : 0.5);
    const base = k => (k.x ? k.x[1] : k.m);
    const near = kin.sort((a, b) => gap(a) - gap(b) || (base(b) === leveled[1]) - (base(a) === leveled[1]) || newer(base(a), base(b))
      || (b.x ? LEVEL_ORDER.indexOf(b.x[2]) : 0) - (a.x ? LEVEL_ORDER.indexOf(a.x[2]) : 0))[0];
    if (near) return { model: near.m, changed: true };
  }
  const want = words(wanted);
  const kind = want[want.length - 1];
  // A free model is never swapped for one that needs a paid plan: with no free one of its kind listed, the preset is kept and the run
  // itself hands the work on if it is turned down.
  const same = list.filter(m => words(m).slice(-1)[0] === kind && (!free || !paid(m)));
  const shared = m => words(m).filter(w => want.includes(w)).length;
  const best = same.sort((a, b) => shared(b) - shared(a) || newer(a, b))[0];
  if (best) return { model: best, changed: true };
  if (free && list.some(paid)) return { model: wanted, changed: false, missing: true };
  if (SOURCES[id] && SOURCES[id].command === 'opencode') return { model: [...list].sort(newer)[0], changed: true };
  return { model: null, changed: true };
}

class ModelCatalog {
  // resolve(command): shell-env.resolveProgram; envFor(id): the environment the program runs with (an API key for OpenCode).
  constructor({ resolve, envFor = () => process.env, now = Date.now, run = null, home = os.homedir() } = {}) {
    Object.assign(this, { resolve, envFor, now, home });
    this.run = run || ((file, args, env) => new Promise(done => {
      execFile(file, args, { env, timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => done(error ? '' : String(stdout || '')));
    }));
    this.lists = new Map();   // provider id -> { at, ids }
    this.asking = new Map();
  }

  // The ids this provider's program lists, or null when unknown.
  async list(id) {
    const source = SOURCES[id];
    if (!source) return null;
    const kept = this.lists.get(id);
    if (kept && this.now() - kept.at < LIST_MS) return kept.ids;
    if (this.asking.has(id)) return this.asking.get(id);
    const ask = (async () => {
      let ids = id === 'codex' ? codexCache({ env: this.envFor(id), home: this.home }) : [];
      if (!ids.length) {
        const where = await this.resolve(source.command, { env: this.envFor(id) }).catch(() => null);
        if (where && !where.shell) ids = source.read(await this.run(where.file, source.args, { ...this.envFor(id), PATH: where.path || '' }));
      }
      const found = ids.length ? ids : null;
      this.lists.set(id, { at: this.now(), ids: found });
      return found;
    })().finally(() => this.asking.delete(id));
    this.asking.set(id, ask);
    return ask;
  }

  async choose(id, wanted) {
    if (ALLOWED[id]) return choose(id, wanted, await this.list(id).catch(() => null));
    if (!wanted || !SOURCES[id]) return { model: wanted, changed: false };
    return choose(id, wanted, await this.list(id).catch(() => null));
  }

  forget(id) { this.lists.delete(id); }
}

module.exports = { ModelCatalog, choose, codexIds, agyIds, prefixed, codexCache, SOURCES };
