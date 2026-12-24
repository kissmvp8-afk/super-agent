'use strict';
// 大纲页的「转轮」（2026-12-22 用户：「不能直接的去调控哪一阶段用什么模型」；三版样张里选了转轮，先只做开发层）：
// 定大纲、写、查、看成品四个阶段各由哪个模型来做、想多深。页面是 renderer/stage-dials.js，这里算它要看的数，并把拨动落到真正生效的地方：
//   · 写、查：记在大纲每个模块的 dispatch 里（开工确认里列的也是它；模块卡上的铅笔只选角色，2026-12-23），以前说过的 /model 让路（request-tuning.js settle）。
//     开工以后大纲不再变（确认过的就是它），拨动改记成那个模块自己的 /model，从下一步生效；做完的模块不动。
//     开工后软件自己补上的模块（outline-gaps.js）不在确认过的大纲里，只在账本里：grown() 把它们接在后面，一样能换人。
//   · 定大纲、看成品，和每一环的思考强度：记在这条需求的临时设定里（request-tuning.js），和 /model、/effort 是同一份。
// view() 和 apply() 不读写任何东西，register() 里才接上后端。推荐 = AI 自己派的活（后端 outline.state 的 recommended）。
const providers = require('./providers');
const costs = require('./costs');
const customRoles = require('./custom-roles');
const tuning = require('./request-tuning');
const { outlineChanges, stageRole, ModelChoices } = require('./model-choices');

const SIDES = Object.freeze({ write: 'code', review: 'check' });
const FIT = Object.freeze({ plan: 'plan', write: 'write', review: 'review', final: 'ui' });   // 看成品 is judged by the public table for looking at pages
const MAX_OPS = 200;

const sameJob = (a, b) => Boolean(a && b) && a.provider === b.provider && (a.model ?? null) === (b.model ?? null);
const jobOf = j => ({ provider: j.provider, model: j.model ?? null });
const shortLabel = (label, name) => String(label || '').replace(/（.*$/, '').replace(/^(?:GPT|Gemini)[- ][\d.]+ /, '').replace(/^默认模型$/, '') || name;
const reasonOf = (role, id) => (providers.REASONS[role]?.[id] || '').split(/[；;，]/)[0];
const tunable = job => providers.workEffort(job.provider, job.model, 'review', 'hard') !== null;
const roleFixed = (outline, module, side) => {
  const role = (outline.roles || []).find(r => r.id === module.roles?.[side]);
  return role && customRoles.roleAi(role, side) ? role.name : null;
};

// One model a drum can stop on, with what the page says about it: how well it fits each stage (the public table), one reason, its price.
function row(agent, model, table, last) {
  const name = agent.name.replace(/（.*$/, '');
  const fit = {}, why = {};
  for (const [stage, role] of Object.entries(FIT)) {
    fit[stage] = Math.max(5, Math.min(100, Math.round(0.9 * (table[role]?.[agent.id] ?? 0) + 8 + (last ? 0 : -5))));
    why[stage] = reasonOf(role, agent.id);
  }
  return { provider: agent.id, model: model.model ?? null, label: shortLabel(model.label, name), fit, why,
    rate: costs.rateOf(agent.id, model.model ?? null), tunable: tunable({ provider: agent.id, model: model.model ?? null }) };
}

// The confirmed outline with the modules the app added during the work after it, in the ledger's own order (so 「模块 5」 is the same one).
function grown(outline, work) {
  const more = (work?.modules || []).slice(outline.modules.length).filter(m => m.added);
  return more.length ? { ...outline, modules: [...outline.modules, ...more.map(m => ({ folder: m.folder, name: m.name, difficulty: m.level, added: true,
    dispatch: { write: jobOf(m.dispatch.write), review: jobOf(m.dispatch.review) } }))] } : outline;
}

// deps: agents (connected, with their models), entry (this request's /model and /effort), plan (the job the app would plan with),
// work (work.state once it was started: a finished module is not turned any more), tiers (difficulty.js modelTiers), effortOf(provider, model, 'write' | 'review', level), table (model-choices.js), presetOf(provider).
function view(state, { agents = [], entry = null, plan = null, work = null, tiers = {}, effortOf = () => null, presetOf = () => null, table = new ModelChoices(null).table() } = {}) {
  const confirmed = state.latest?.outline;
  if (!confirmed?.modules?.length) return null;
  const outline = grown(confirmed, work);
  if (outline.modules.some(m => !m.dispatch?.write || !m.dispatch?.review)) return null;
  const rows = agents.flatMap(a => a.models.map((m, i) => row(a, m, table, i === a.models.length - 1)));
  const listed = job => {   // a model /model named that no list offers (haiku, luna) still has to be on its drum
    if (!rows.some(r => sameJob(r, job))) {
      let name = job.provider;
      try { name = providers.provider(job.provider).name; } catch { /* an AI the app no longer knows */ }
      rows.push({ ...row({ id: job.provider, name }, { model: job.model, label: job.label || job.model }, table, false), away: !agents.some(a => a.id === job.provider) });
    }
    return jobOf(job);
  };
  const said = (stage, part, planned) => {
    const want = tuning.overrideFor(entry, stage, part);
    const job = want.provider ? { provider: want.provider, model: want.model ?? presetOf(want.provider) } : planned;
    return { job: job && listed(job), effort: want.effort || null };
  };
  const modules = outline.modules.map((m, index) => {
    const level = m.difficulty || m.level || 'normal';
    const best = { ...(m.added ? m.dispatch : state.recommended?.[m.folder] || {}) };   // one the app added was handed out by the app
    // the difficulty may have changed since the AI handed it out: the model follows it within the same AI (local_score.py follow_models)
    const models = best.write && tiers[best.write.provider];
    if (models && models[level] !== undefined && Object.values(models).includes(best.write.model)) best.write = { ...best.write, model: models[level] };
    const out = { folder: m.folder, name: m.name, level, points: m.score?.points ?? null, done: Boolean(work?.modules?.[index]?.done), added: m.added === true || (state.added || []).includes(m.folder) };
    for (const [side, stage] of Object.entries(SIDES)) {
      const { job, effort } = said(stage, tuning.partKey({ kind: 'module', index }, side !== 'write'), m.dispatch[side]);
      out[side] = { ...job, effort: tunable(job) ? effort || effortOf(job.provider, job.model, side, level) : null, best: best[side] ? listed(best[side]) : null,
        fixed: roleFixed(outline, m, side) };
    }
    return out;
  });
  const whole = stage => {
    const { job, effort } = said(stage, null, stage === 'plan' ? plan : null);
    return { job, effort: effort || (stage === 'final' ? 'high' : null), best: stage === 'plan' && plan ? listed(plan) : null };
  };
  // the finished product is only looked at when there is something to put together or to see (local_work.py _final_step)
  const looked = confirmed.modules.length > 1 || (outline.scale?.signals || []).includes('ui');
  return { rows, modules, started: Boolean(state.approval), over: Boolean(state.approval) && modules.every(m => m.done), plan: whole('plan'), final: looked ? whole('final') : null };
}

// What the person turned, one after another, put into the outline and into this request's settings: { outline, patches, chosen }.
// done: folders of the finished modules when the work was started (the outline is frozen then: only settings change), else null.
// chosen: the jobs they picked themselves, for model-choices.js (not the checker the page moved out of the way, not 「按推荐」).
function apply(outline, entry, ops, { recommended = {}, done = null, labelOf = job => job.model || job.provider } = {}) {
  const next = JSON.parse(JSON.stringify(outline));
  delete next.review;   // view metadata, never part of an edit
  const at = new Map(next.modules.map((m, i) => [m.folder, i]));
  const patches = [], chosen = [], efforts = [];
  // patches build on each other; a store that never touches the disk keeps the entry as it will be
  const sketch = new tuning.TuningStore(null);
  sketch.save = () => {};
  if (entry) sketch.items.now = entry;
  const patch = p => { patches.push(p); sketch.set('now', p); };
  const put = (jobs, every, whole = false) => {   // whole: every module to its own recommended AI, no one AI to follow
    const picks = [];
    if (every) for (const side of Object.keys(SIDES)) {   // one AI for the whole stage: modules added later follow it
      const mine = jobs.filter(j => j.side === side && !j.moved);
      if (!mine.length) continue;
      const one = !whole && mine.every(j => sameJob(j.job, mine[0].job)) ? mine[0].job : null;
      if (one || sketch.get('now')?.follow?.[side]) patch({ follow: { side, model: one && { ...jobOf(one), label: labelOf(one) } } });
    }
    for (const { folder, side, job, moved } of jobs) {
      const index = at.get(folder);
      if (index === undefined || done?.has(folder) || roleFixed(next, next.modules[index], side)) continue;
      next.modules[index].dispatch[side] = jobOf(job);
      picks.push({ index, role: side, job: { ...jobOf(job), label: labelOf(job) } });
      if (!moved && !sameJob(job, recommended[folder]?.[side])) chosen.push(folder + ' ' + side);
    }
    if (done) for (const p of picks) patch({ part: tuning.partKey({ kind: 'module', index: p.index }, p.role !== 'write'), model: p.job });
    else for (const p of tuning.settle(sketch.get('now'), picks, { every })) patch(p);
  };
  for (const op of ops) {
    if (op.kind === 'jobs') put(op.jobs, op.every === true, op.auto === true);
    else if (op.kind === 'stage') patch(op.job ? { stage: op.stage, model: { ...jobOf(op.job), label: labelOf(op.job) } } : { stage: op.stage, clearModel: true });
    else if (op.kind === 'effort') {
      const stage = op.stage, index = op.folder ? at.get(op.folder) : null;
      if (index === undefined) continue;
      efforts.push({ role: stageRole(stage), level: op.level });
      if (index !== null) patch({ part: tuning.partKey({ kind: 'module', index }, stage === 'check'), effort: { level: op.level } });
      else {
        for (const key of Object.keys(sketch.get('now')?.parts || {})) if (stage === 'code' ? /^module:\d+$/.test(key) : stage === 'check' && /^module:\d+:check$/.test(key)) patch({ part: key, clearEffort: true });
        patch({ effort: { stage, level: op.level } });
      }
    } else if (op.kind === 'reset') {
      if (sketch.get('now')) { patch({ clearModel: true }); patch({ clearEffort: true }); }
      put(op.jobs, true, true);
      chosen.length = efforts.length = 0;
    }
  }
  return { outline: next, patches, chosen, efforts };
}

// Only what a drum can say gets through: known stages, sides and levels, and jobs the connected AIs offer.
function clean(ops, offered) {
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) throw new Error('refused');
  const job = j => {
    const known = j && offered.find(r => sameJob(r, j));
    if (!known) throw new Error('这个 AI 还没连接');
    return jobOf(known);
  };
  const jobs = list => (Array.isArray(list) ? list : []).slice(0, 400).filter(p => typeof p?.folder === 'string' && Object.hasOwn(SIDES, p.side))
    .map(p => ({ folder: p.folder, side: p.side, job: job(p.job), moved: p.moved === true }));
  return ops.map(op => {
    if (op?.kind === 'jobs') return { kind: 'jobs', every: op.every === true, auto: op.auto === true, jobs: jobs(op.jobs) };
    if (op?.kind === 'reset') return { kind: 'reset', jobs: jobs(op.jobs) };
    if (op?.kind === 'stage' && ['plan', 'final'].includes(op.stage)) return { kind: 'stage', stage: op.stage, job: op.job ? job(op.job) : null };
    if (op?.kind === 'effort' && ['plan', 'code', 'check', 'final'].includes(op.stage) && providers.EFFORTS.includes(op.level)) {
      return { kind: 'effort', stage: op.stage, folder: typeof op.folder === 'string' && ['code', 'check'].includes(op.stage) ? op.folder : null, level: op.level };
    }
    throw new Error('refused');
  });
}

// The modules' own settings (「/effort 模块2 high」) are kept by number: after the AI rewrites the outline they follow their module.
function renumber(entry, before, after) {
  const out = [];
  if (!entry?.parts || !before || !after) return out;
  const to = new Map(after.modules.map((m, i) => [m.folder, i]));
  const moves = Object.entries(entry.parts).map(([key, value]) => ({ key, value, m: /^module:(\d+)(:check)?$/.exec(key) })).filter(x => x.m)
    .map(x => ({ ...x, index: to.get(before.modules[Number(x.m[1])]?.folder) })).filter(x => x.index !== Number(x.m[1]));
  for (const { key } of moves) out.push({ part: key, clearModel: true }, { part: key, clearEffort: true });
  for (const { value, m, index } of moves) if (index !== undefined) {
    out.push({ part: tuning.partKey({ kind: 'module', index }, Boolean(m[2])), ...(value.model ? { model: value.model } : {}), ...(value.effort ? { effort: { level: value.effort } } : {}) });
  }
  return out;
}

// A module that has no AI from before (new in this version) goes to the one the person turned the whole stage to; its checker is of
// another family. score: the app's own choice for it (costs.recommend), changed in place; choices: the jobs that can be given out now.
function follow(score, module, entry, choices) {
  const want = entry?.follow;
  if (!want) return score;
  const free = side => !module.fixed_dispatch?.includes(side) && !(module.fixed_dispatch === undefined && module.roles?.[side]);
  const has = job => job && choices.some(c => sameJob(c, job));
  const now = side => score[side] || module.dispatch?.[side];
  if (free('write') && has(want.write)) score.write = jobOf(want.write);
  if (free('review') && has(want.review) && now('write')?.provider !== want.review.provider) score.review = jobOf(want.review);
  if (score.write && free('review') && now('review')?.provider === score.write.provider) {
    const order = providers.RANKING.review;
    const next = choices.filter(c => c.provider !== score.write.provider).sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider))[0];
    if (next) score.review = jobOf(next);
  }
  return score;
}

// deps: handle, state(folder, request), edit(folder, request, outline, version), folder(), rowsOf(state, folder, request) -> view,
// entry(request), tune(request, patch), record(change).
function register({ handle, folder, state, edit, look, entry, tune, record }) {
  const turns = new Map();   // request -> the change being written: they build on each other's version
  async function turn(request, raw) {
    const project = folder();
    const now = await state(project, request);
    if (!now.latest) throw new Error('还没有大纲');
    const shown = await look(now, project, request);
    if (!shown) throw new Error('还没有大纲');
    if (shown.over) throw new Error('这条需求已经做完了');
    const ops = clean(raw, shown.rows.filter(r => !r.away));
    const recommended = Object.fromEntries(shown.modules.map(m => [m.folder, { write: m.write.best, review: m.review.best }]));
    const outline = grown(now.latest.outline, { modules: shown.modules.map(m => ({ ...m, dispatch: { write: m.write, review: m.review } })) });
    const done = apply(outline, entry(request), ops, { recommended, done: shown.started ? new Set(shown.modules.filter(m => m.done).map(m => m.folder)) : null,
      labelOf: job => shown.rows.find(r => sameJob(r, job))?.label || job.model || providers.provider(job.provider).name });
    const changes = outlineChanges(outline, done.outline);
    if (changes.length && !shown.started) await edit(project, request, done.outline, now.latest.version);
    for (const patch of done.patches) tune(request, patch);
    // one turn of a drum is one choice, however many modules it moved (model-choices.js)
    const told = new Set();
    for (const m of done.outline.modules) for (const side of Object.keys(SIDES)) {
      if (!done.chosen.includes(m.folder + ' ' + side)) continue;
      const change = outlineChanges({ modules: outline.modules.filter(x => x.folder === m.folder) }, { modules: [m] }).find(c => c.role === side);
      const key = change && JSON.stringify([change.role, change.kind, change.to]);
      if (key && !told.has(key)) { told.add(key); record(change); }
    }
    for (const op of ops) if (op.kind === 'stage' && op.job && stageRole(op.stage)) record({ role: stageRole(op.stage), to: op.job, source: 'outline' });
    for (const e of done.efforts) if (e.role) record({ role: e.role, effort: e.level, source: 'effort' });
    return true;
  }
  handle('outline:dial', async (request, ops) => {
    if (typeof request !== 'string') throw new Error('refused');
    const before = turns.get(request) || Promise.resolve();
    const mine = before.catch(() => {}).then(() => turn(request, ops));
    turns.set(request, mine);
    try { return await mine; } finally { if (turns.get(request) === mine) turns.delete(request); }
  });
}

module.exports = { view, grown, apply, clean, renumber, follow, register, shortLabel };
