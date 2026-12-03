'use strict';
// Which runs may go on in an AI's own session, and how a session id looks (同一条需求接着用同一个 AI 会话: ai-sessions.js, planner.js).
const providers = require('./providers');

// Going on in the writer's own session (one module, the same AI, round after round): Claude --resume <id>, Codex exec resume <id>.
// Only writing does this; a check always starts afresh so it stays independent. The session id is the only variable part it adds to
// the command line, so it is checked to be a plain id (a UUID as both programs print it), never anything with spaces or switches.
const RESUMABLE = Object.freeze(new Set(['claude', 'codex']));
const SESSION_ID = /^[0-9A-Fa-f][0-9A-Fa-f-]{7,63}$/;
const canResume = (id, mode) => mode === 'write' && RESUMABLE.has(providers.canonical(id));
// The program could not find the session it was asked to go on with (cleaned up, another computer, another account).
const RESUME_MISSING = /No conversation found|conversation .{0,40}not found|session .{0,60}(?:not found|does not exist)|no (?:saved )?(?:session|rollout|thread) found|(?:could not|couldn't|unable to) (?:find|load|resume) (?:the )?(?:session|rollout|thread)/i;
// Codex prints its session id in the header it writes to stderr ("session id: 0199…"), Claude in every stream event (session_id).
function codexSession(text) {
  const m = String(text || '').match(/session id:\s*([0-9A-Fa-f][0-9A-Fa-f-]{7,63})/i);
  return m ? m[1] : null;
}

module.exports = { RESUMABLE, SESSION_ID, RESUME_MISSING, canResume, codexSession };
