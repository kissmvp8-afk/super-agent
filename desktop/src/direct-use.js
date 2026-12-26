'use strict';
// API 直连 in an outline: only where the person put it (2026-12-26, the user: 你点名时才用它). The planning AI is told it exists only when
// the person named it for this outline, and a module it was given beyond that goes back to the AI the ranking would take.
//   of({ agents, words, pinned, jobs, roles, before })   null when nobody named it, else { ids, keep }
//       words   what the person wrote; pinned / jobs   the jobs they fixed; roles   the team's roles; before   the outline being changed
//   keep(modules, scores, { agents, tiers })             scores: what the app decided for each module, changed in place
const providers = require('./providers');
const customRoles = require('./custom-roles');

const ROLES = Object.freeze(['write', 'review']);

function of({ agents = [], words = [], pinned = {}, jobs = {}, roles = [], before = null }) {
  const direct = agents.filter(a => providers.byNameOnly(a.id));
  if (!direct.length || direct.length === agents.length) return null;
  const is = id => direct.some(a => a.id === id);
  const said = require('./coordinator').namedEmployee(words.filter(Boolean).join('\n'), direct);
  const on = role => Boolean(pinned[role] && is(jobs[role]));
  const byRole = roles.some(r => (r.steps || []).some(s => is(customRoles.roleAi(r, s)?.provider)));
  const had = (module, role) => (before?.modules || []).some(m => m.folder === module.folder && is(m.dispatch?.[role]?.provider));
  const kept = (before?.modules || []).some(m => m.dispatch && [m.dispatch.write, m.dispatch.review, ...Object.values(m.dispatch.extra || {})].some(j => is(j?.provider)));
  if (!said && !ROLES.some(on) && !byRole && !kept) return null;
  return {
    ids: direct.map(a => a.id),
    keep(modules, scores, { agents: offered, tiers = {} }) {
      if (said) return;
      modules.forEach((m, i) => {
        const sc = scores[i];
        const now = role => sc?.[role] || m.dispatch?.[role];
        for (const role of ROLES) {
          if (!sc || !is(now(role)?.provider) || on(role) || had(m, role) || (m.fixed_dispatch?.includes(role) ?? m.roles?.[role])) continue;
          const other = now(role === 'write' ? 'review' : 'write')?.provider;
          const to = providers.RANKING[role].map(id => offered.find(a => a.id === id && !is(id) && id !== other)).find(Boolean);
          if (!to) continue;   // nobody else is left to do it
          const wanted = [role === 'write' ? tiers[to.id]?.[sc.difficulty] : undefined, providers.modelFor(to.id, 'normal')];
          const model = wanted.find(x => x !== undefined && to.models.some(o => (o.model ?? null) === (x ?? null)));
          sc[role] = { provider: to.id, model: model === undefined ? to.models[0].model : model };
        }
      });
    },
  };
}

module.exports = { of };
