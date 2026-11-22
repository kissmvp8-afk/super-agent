'use strict';
// The app's own small settings file (in the app's user-data folder, never in a project): the project folder, which AI services the
// user has, which ones they said they signed in to, who does which job, and which model each provider uses for "普通" and "难"
// modules. Never a credential (keys live in secrets.js).

const fs = require('node:fs');
const path = require('node:path');

const PROVIDER_IDS = new Set(['claude', 'codex', 'gemini', 'kimi', 'grok', 'deepseek', 'glm']);
const ROLE_IDS = ['plan', 'write', 'review', 'ui'];
const LEVELS = ['normal', 'hard'];
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const OPENCODE_PREFIX = { deepseek: 'deepseek/', glm: 'zhipuai/' };

// A model choice: null (the program's default) or a checked name; an API-key provider only ever gets its own provider's models.
function checkModel(id, model) {
  if (model === null) return null;
  if (typeof model !== 'string' || !MODEL.test(model)) throw new Error('模型名称只能用字母、数字和 . _ : / -，不能有空格');
  if (OPENCODE_PREFIX[id] && !model.startsWith(OPENCODE_PREFIX[id])) throw new Error('这一家的模型名称要以 ' + OPENCODE_PREFIX[id] + ' 开头');
  return model;
}

class Settings {
  constructor(file) {
    this.file = file;
    this.value = load(file);
  }

  get project() { return this.value.project; }

  setProject(folder) {
    this.value.project = folder;
    this._save();
  }

  get available() { return [...this.value.available]; }

  setAvailable(ids) {
    if (!Array.isArray(ids) || ids.some(id => !PROVIDER_IDS.has(id))) throw new Error('unknown provider');
    this.value.available = [...PROVIDER_IDS].filter(id => ids.includes(id));
    for (const r of ROLE_IDS) if (this.value.roles[r] && !this.value.available.includes(this.value.roles[r])) this.value.roles[r] = null;
    this._save();
  }

  connected(id) { return this.value.connected[id] === true; }

  setConnected(id, yes) {
    if (!PROVIDER_IDS.has(id)) throw new Error('unknown provider');
    this.value.connected[id] = yes === true;
    this._save();
  }

  get roles() { return { ...this.value.roles }; }

  setRole(roleId, providerId) {
    if (!ROLE_IDS.includes(roleId)) throw new Error('unknown role');
    if (providerId !== null && !this.value.available.includes(providerId)) throw new Error('unknown provider');
    this.value.roles[roleId] = providerId;
    this._save();
  }

  get models() { return JSON.parse(JSON.stringify(this.value.models)); }

  // level 'normal' or 'hard'; model: a name, null (the program's default) or undefined (back to the recommended one).
  setModel(id, level, model) {
    if (!PROVIDER_IDS.has(id) || !LEVELS.includes(level)) throw new Error('unknown provider');
    const mine = { ...(this.value.models[id] || {}) };
    if (model === undefined) delete mine[level];
    else mine[level] = checkModel(id, model);
    if (Object.keys(mine).length) this.value.models[id] = mine; else delete this.value.models[id];
    this._save();
  }

  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = this.file + '.new';
    fs.writeFileSync(temporary, JSON.stringify(this.value, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
  }
}

function load(file) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { raw = {}; }
  const project = typeof raw.project === 'string' && path.isAbsolute(raw.project) ? raw.project : null;
  const available = Array.isArray(raw.available) ? [...PROVIDER_IDS].filter(id => raw.available.includes(id)) : [];
  const connected = {};
  for (const id of PROVIDER_IDS) if (raw.connected && raw.connected[id] === true) connected[id] = true;
  const roles = {};
  for (const r of ROLE_IDS) {
    const chosen = raw.roles && raw.roles[r];
    roles[r] = typeof chosen === 'string' && available.includes(chosen) ? chosen : null;
  }
  const models = {};
  for (const id of PROVIDER_IDS) {
    const mine = raw.models && raw.models[id];
    if (!mine || typeof mine !== 'object') continue;
    for (const level of LEVELS) {
      if (!Object.prototype.hasOwnProperty.call(mine, level)) continue;
      try { (models[id] = models[id] || {})[level] = checkModel(id, mine[level]); } catch { /* a bad stored value is dropped */ }
    }
  }
  return { project, available, connected, roles, models };
}

module.exports = { Settings, ROLE_IDS, checkModel };
