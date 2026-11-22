'use strict';
// The app's own small settings file (in the app's user-data folder, never in a project): the chosen project folder and which
// assistants the user said they finished signing in to. No credential is ever written here.

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = Object.freeze({ project: null, connected: {} });
const IDS = new Set(['claude', 'codex', 'gemini']);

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

  connected(id) { return this.value.connected[id] === true; }

  setConnected(id, yes) {
    if (!IDS.has(id)) throw new Error('unknown assistant');
    this.value.connected[id] = yes === true;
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
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const project = typeof raw.project === 'string' && path.isAbsolute(raw.project) ? raw.project : null;
    const connected = {};
    for (const id of IDS) connected[id] = raw.connected && raw.connected[id] === true;
    return { project, connected };
  } catch {
    return { project: DEFAULTS.project, connected: {} };
  }
}

module.exports = { Settings };
