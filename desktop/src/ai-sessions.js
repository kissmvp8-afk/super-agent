'use strict';
// The writer's own AI session for each module (同一条需求接着用同一个 AI 会话): after a writing step that went well, the session id the
// program printed is kept here, keyed by request and module, with the AI and the folder it ran in. The next writing round of that
// module, by the same AI in the same folder, goes on in that session (planner.js: Claude --resume, Codex exec resume) with the
// ledger's shorter prompt (local_work.write_prompt followup), so the request, the outline and what it already read are not sent again.
// Anything else starts afresh: another AI, another folder, a step that failed or was stopped (its half-done changes were thrown away,
// so the session no longer matches the files), or a session older than MAX_AGE_MS. A checker never uses this.

const fs = require('node:fs');
const path = require('node:path');
const { SESSION_ID } = require('./session-ids');
const { writeStateJson } = require('./state-json');

const MAX_AGE_MS = 3 * 24 * 3600 * 1000;   // the programs clean up old sessions themselves; three days covers a request's rounds
const MAX_ENTRIES = 500;

class AiSessions {
  // file: where they are kept between runs of the app (null: in memory only).
  constructor(file = null, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.data = {};
    if (file) {
      try {
        const v = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (v && typeof v === 'object' && !Array.isArray(v)) this.data = v;
      } catch { /* none yet */ }
    }
  }

  static key(request, module) { return String(request) + '#' + String(module); }

  // The session to go on with for this module's next writing step, or null.
  find(request, module, { provider, cwd }) {
    const rec = this.data[AiSessions.key(request, module)];
    if (!rec || typeof rec !== 'object') return null;
    if (rec.provider !== provider || rec.cwd !== cwd || typeof rec.id !== 'string' || !SESSION_ID.test(rec.id)) return null;
    if (!Number.isFinite(rec.at) || this.now() - rec.at > MAX_AGE_MS) { this.forget(request, module); return null; }
    return rec.id;
  }

  remember(request, module, { provider, cwd, id }) {
    if (typeof id !== 'string' || !SESSION_ID.test(id) || !provider || !cwd) return;
    this.data[AiSessions.key(request, module)] = { provider, cwd, id, at: this.now() };
    const keys = Object.keys(this.data);
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => (this.data[a].at || 0) - (this.data[b].at || 0));
      for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete this.data[k];
    }
    this.save();
  }

  forget(request, module) {
    const k = AiSessions.key(request, module);
    if (!(k in this.data)) return;
    delete this.data[k];
    this.save();
  }

  save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeStateJson(this.file, this.data);
    } catch { /* kept in memory */ }
  }
}

module.exports = { AiSessions, MAX_AGE_MS };
