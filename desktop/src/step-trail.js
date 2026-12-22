'use strict';
// 每步的时间（2026-12-22，过程回放）：the research, survey and writing rooms note when they went from one step to the next, so the 长卷
// (renderer/request-scroll.js) can be drawn for them later; a development request has its times in the work ledger already.
// Written where the room saves itself, only when the step really changed. A step's name, its round and the time, nothing else.
//   note(state, now)   state.trail: [{ at, step, round?, status? }], the newest KEEP
const KEEP = 600;

function note(state, now = Date.now()) {
  const round = Array.isArray(state.rounds) ? state.rounds.at(-1) : null;
  const step = String((round && state.status !== 'done' ? round.step : null) || state.step || state.status || '');
  if (!step) return state;
  const row = { at: now, step, ...(Number.isInteger(round?.n) ? { round: round.n } : {}), ...(state.status ? { status: String(state.status) } : {}) };
  const last = Array.isArray(state.trail) ? state.trail.at(-1) : null;
  if (last && last.step === row.step && last.round === row.round && last.status === row.status) return state;
  state.trail = [...(state.trail || []), row].slice(-KEEP);
  return state;
}

module.exports = { note, KEEP };
