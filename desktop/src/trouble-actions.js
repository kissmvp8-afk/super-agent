'use strict';
// 「出错先自己修」接线：各层卡住时报到 trouble-desk.js，约好的时间到了照原来的办法重试；页面和手机从这里点那一个按钮。
// 卡没卡住只看各层自己的账（研究层 research.js、报告 documents.js、模块 work.state）；大纲没写成账上不记，记在 trouble-desk 里。
const path = require('node:path');
const Friendly = require('./renderer/friendly');
const { TroubleDesk } = require('./trouble-desk');
const { mendable, left } = require('./mender');
const { plainWords } = require('./plain-words');
const { STEP_WORDS } = require('./research');
const templates = require('./templates');
const { documentFacts, researchFacts, hidePaths: keepLinks } = require('./stop-reasons');
const { prepareHandoff, withHandoff, createCheckpointManager, driftWords } = require('./core/handoff-bridge');

const hidePaths = t => String(t || '').replace(/(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+([^\s\\/]+)/g, '$1');

// providers() -> [{id, name}] every AI; connected() -> [{id}] what can work now; quotas() -> {id: reading}; building() -> floor-actions;
// call(folder, method, params); permitted(folder, request); goOn(request, folder); planning(request) -> being planned now;
// mender: mender.js, null = 不让 AI 修; runOutline(...); send(channel, payload); projects() -> every project folder; openStorage() -> the system's own storage page
function register({ handle, dir, providers, connected, quotas, building, call, permitted, goOn, planning, runOutline, send, tellPhone, projectInfo, projects, openStorage, mender = null, loginRestored, halts = null, held = () => false, goAhead = () => {} }) {
  // 停住了马上在聊天里说一声 (halt-notes.js): the same line follows it from the stop to the moment it goes on
  function tellRoom(rec) {
    if (!halts) return;
    const gone = !desk.get(rec.type, rec.request, rec.module), d = gone ? null : desk.view(rec);
    halts.trouble(rec, { gone, held: gone && held(rec.request), quiet: !gone && d.quiet, head: d?.head, step: gone ? '' : stepName(rec) });
  }
  function stepName({ type, request, extra }) {
    const b = building();
    if (type === 'outline') return '拟大纲';
    if (type === 'module') return extra?.name || '模块';
    if (type === 'research') {
      const r = b.research.peek(request)?.rounds?.at(-1);
      return STEP_WORDS[r ? (r.step === 'stuck' ? r.stuckAt : r.step) : 'roadmap'] || '实验';
    }
    const d = b.documents.peek(request);
    if (d?.paper) return '写稿';
    if (d?.field?.status === 'failed') return '读最新论文';
    try { return templates.step(templates.load(d.template), d.step).name; } catch { return '报告'; }
  }
  const desk = new TroubleDesk(path.join(dir, 'troubles.json'), {
    diagnose: (message, ctx) => Friendly.diagnose(message, { providers: providers(), quota: quotas(), ...ctx }),
    say: (rec, text) => send('trouble:news', { text, request: rec.request, folder: rec.folder }),
    mends: rec => {
      const out = rec.cause === 'check' ? [] : rec.avoided || [];   // one that was signed out a moment ago is not somebody who could take over
      const others = connected().filter(a => a.id !== rec.provider && !out.includes(a.id)).length;
      return mender && !rec.extra?.paidRun && mendable({ ...rec, others }) ? left(rec) : 0;
    },
    plan: rec => mender.plan(rec, evidence(rec)),
    changed: rec => {
      tellRoom(rec);
      keepPoint(rec);
      if (!desk.get(rec.type, rec.request, rec.module)) mender?.done(rec.key);   // got through, or stopped by the person
      send('trouble:changed', { request: rec.request, folder: rec.folder, troubles: desk.views() });
      send('floors:changed', { folder: rec.folder, request: rec.request });
      tellPhone('requests', rec.request);
    },
    retry,
  }, process.env.SUPER_AGENT_TROUBLE_WAITS ? { waits: process.env.SUPER_AGENT_TROUBLE_WAITS.split(',').map(Number) } : {});   // tests do not wait minutes

  // Stuck and waiting, for the time arranged or for the person: where the project stood goes into <userData>/checkpoints.sqlite, so that
  // going on (also after the app was closed) knows whether the code has moved since (core/handoff-bridge.js). Never holds anything up.
  const points = createCheckpointManager({ dir });
  function keepPoint(rec) {
    if (!desk.get(rec.type, rec.request, rec.module)) points.cancel(rec.key, '这件事过去了');
    else if (!rec.running) points.suspend({ key: rec.key, request: rec.request, module: rec.module ?? null, waitKind: rec.cause, summary: rec.message, folder: rec.folder });
  }

  const other = (...busy) => {
    const p = connected().find(a => !busy.includes(a.id));
    return p ? { id: p.id, name: providers().find(x => x.id === p.id)?.name || p.id } : null;
  };

  // ---- what is stuck now, from the floors' own ledgers -> what desk.seen takes, or null
  function researchTrouble(state) {
    if (!state || state.ask?.kind !== 'stuck' || state.status !== 'waiting') return null;
    const b = building(), r = state.rounds?.at(-1), machine = state.machine ? b.machineStore.get(state.machine) : null;
    const step = r?.step === 'stuck' ? r.stuckAt : r?.step;
    return { type: 'research', folder: state.folder, request: state.request, message: hidePaths(state.ask.words), machine: machine?.name || null,
      provider: (step === 'review' ? r?.review?.by : r?.change?.by) || null, checker: r?.review?.by || null,
      step: step || null, place: r ? 'r' + r.n : 'roadmap',
      // a crashed run went back to the AI by itself already (research.js _recoverToChange)
      spent: step === 'run' ? Math.min(r.fixes || 0, 2) : 0, extra: machine?.paid && step === 'run' ? { paidRun: true } : null,
      // a paid run was agreed to once: running it over again is the person's to say, unless its job is still there to go back to
      may: !(machine?.paid && step === 'run' && !r?.run?.job) };
  }
  function documentTrouble(d) {
    if (!d || d.status !== 'waiting' || !d.error || d.waitingForTicket || d.deep?.status === 'waiting') return null;
    const audit = d.paper?.finalEval;
    if (audit?.pending && audit.rows.some(r => r.id === audit.pending && r.index === d.paper.index && !r.human)) return null;
    return { type: 'document', folder: d.folder, request: d.request, message: hidePaths(d.error), provider: (d.badAnswer && d.returned?.at(-1)?.by) || d.author || null, place: d.step || null,
      extra: d.badAnswer ? { badAnswer: true } : null };
  }
  function moduleTroubles(folder, request, w) {
    return (w?.modules || []).flatMap((m, i) => {
      if (m.state !== 'failed') return [];
      const last = [...(m.steps || [])].reverse().find(s => s.outcome === 'failed'), writer = (m.rescuer || m.dispatch?.write)?.provider || null;
      const checker = m.dispatch?.review?.provider || null;
      return [{ type: 'module', folder, request, module: Number.isInteger(m.index) ? m.index : i, message: hidePaths(m.reason), provider: last?.provider || writer,
        checker, rounds: m.round || null, extra: { name: String(m.name || '').slice(0, 40) },
        // for the one who takes it over; not kept with the trouble. rewrite: retry sends it to the writer anyway (local_work.py retry)
        brief: { goal: [m.name, m.what].filter(Boolean).join('：'), files: m.files, rewrite: Boolean(m.problems?.length || !m.commit) }, spent: /AI 连续 \d+ 次/.test(String(m.reason)) ? 1 : 0, other: other(writer, checker, last?.provider) || other(writer, last?.provider), may: Boolean(w.grant?.active || permitted(folder, request)) }];
    });
  }
  async function moduleNow(folder, request, module) {
    const w = await call(folder, 'work.state', { request }).catch(() => null);
    return moduleTroubles(folder, request, w).find(t => module === null || t.module === module) || null;
  }

  async function probe(folder, request, module = null) {
    const b = building(), floor = b.floors.floorOf(folder, request);
    if (module === null) {
      const state = b.research.peek(request), d = b.documents.peek(request);
      if (floor?.template === 'research' && state?.folder === folder) return researchTrouble(state);
      if (['survey', 'writing'].includes(floor?.template) && d?.folder === folder) return documentTrouble(d);
      const kept = desk.get('outline', request);
      if (kept && !planning(request)) {
        const o = await call(folder, 'outline.state', { request }).catch(() => null);
        return o && !o.approval && (kept.extra?.kind === 'revise' || !o.latest) ? kept : null;
      }
    }
    return moduleNow(folder, request, module);
  }

  // what the AI that looks into it is shown besides the message, and whose writing it was
  function evidence({ type, folder, request, extra }) {
    // The answer itself was the trouble: what could not be read or looked up along the way has nothing to do with it (2026-12-25 实测:
    // shown both, the AI asked the person to unblock web pages and to bring a server back).
    if (extra?.badAnswer) return {};
    const b = building(), tickets = () => (b.tickets?.all(folder) || []).filter(t => t.source === request);
    const known = lines => keepLinks(lines.map(x => '- ' + x).join('\n')).slice(0, 5000);
    if (type === 'research') {
      const s = b.research.peek(request), r = s?.rounds?.at(-1), step = r?.step === 'stuck' ? r.stuckAt : r?.step;
      return { log: r?.run?.tail || r?.failureHistory?.at(-1)?.tail || '', facts: known(researchFacts(s, tickets())), author: (step === 'analyze' ? r?.conclusion?.by : r?.change?.by) || null };
    }
    if (type === 'document') {
      const d = b.documents.peek(request), c = d?.paper?.sections.find(x => x.feedback && !x.body);
      return { log: c?.feedback || d?.feedback || '', facts: known(documentFacts(d, tickets())), author: c?.author || d?.author || null };
    }
    return {};
  }

  // ---- mended by an AI (mender.js): the floor does the step again with what is to be put right. Nothing here starts what the person
  // has not agreed to: a changed run on a paid machine is asked about as always, a module goes on only under its approval (goOn).
  async function mendResearch(b, request, plan, rec) {
    const state = b.research.get(request), r = state.rounds.at(-1), loop = b.research.loop || {};
    const fixes = r?.fixes || 0, at = r?.step === 'stuck' ? r.stuckAt : r?.step;
    let problems = null;
    if (plan.takeover && at === 'review') { r.stuckAt = 'change'; problems = [...(r.review?.problems || [rec.message]), ...(plan.note ? [plan.note] : [])]; }
    else if (!plan.takeover && at === 'run' && plan.code) { r.stuckAt = 'change'; problems = [rec.message, plan.note]; }
    await b.research.retry(request, null);
    if (problems) { r.problems = problems; r.approvedRun = null; }
    if (r?.step === 'change') r.fixes = fixes;                                            // repaired as often as it was: no second helping
    if (plan.takeover && r?.step === 'change') r.returns = (loop.review_returns || 3) - 1;   // written over once, checked once
    if (plan.takeover && r?.step === 'analyze') r.critiques = loop.critique_returns || 2;
    b.research.save(state);
    mender.prepare(rec, problems ? { ...plan, note: '' } : plan, { step: r?.step || 'roadmap', round: r ? r.n : null });
    if (problems && !plan.takeover) mender.aim(rec, 'change');
    b.research.resume(request);
  }
  function mendDocument(b, request, plan, rec) {
    const d = b.documents.get(request);
    if (plan.takeover) {
      if (d.paper) { for (const c of d.paper.sections) if (c.feedback && !c.body) c.attempt = 2; } else d.drafts = 2;
      b.documents.save(d);
    }
    mender.prepare(rec, plan, { step: d.paper ? null : d.step });
  }
  async function mendModule(folder, request, module, plan, rec, { brief, woke }) {
    // its own ledger says who wrote it, so another AI is handed the module instead of being put in quietly
    const write = !mender.last(rec)?.key.endsWith(':check');
    const to = plan.avoid.length && write ? other(...plan.avoid, rec.checker) || other(...plan.avoid) : null;
    mender.prepare(rec, { ...plan, avoid: [] }, { step: 'module:' + module });
    await call(folder, 'work.retry', { request, module, note: to ? await handoffNote(rec, to, null, { brief, woke }) : null, by: 'ai', ...(to ? { handoff: { provider: to.id, model: null } } : {}) });
    await goOn(request, folder);
  }

  // What goes along in the ledger when another AI takes a module over: the words there were, then a short capsule (500 characters is all
  // the ledger takes). Without a capsule (an excerpt that tries to give orders) just those words.
  async function handoffNote(rec, to, note, { brief, woke }) {
    const capsule = await prepareHandoff({ goal: brief?.goal || rec.extra?.name, open: [rec.message], files: brief?.files, folder: rec.folder,
      ...(woke ? { baseCommit: woke.currentCommit } : {}), targetProvider: to.id, reason: '上一家没做成', extra: { taskId: rec.request, fromProvider: rec.provider, lessons: rec.tried } });
    return withHandoff(note, capsule);
  }

  // The project moved while this waited: the step that goes on is told (mender.js guide), or the person when nobody can be.
  const tellPerson = (rec, words) => send('trouble:news', { text: words, request: rec.request, folder: rec.folder });
  function tellMoved(rec, words, step, round = null) {
    if (!mender) return tellPerson(rec, words);
    mender.prepare(rec, { note: words, avoid: [] }, { step, round });
    if (step) mender.aim(rec, step);
  }

  // ---- trying again: the way each floor already does it
  async function retry(rec, { note = null, kind = null, plan = null }) {
    const b = building(), { folder, request, module } = rec;
    const now = await probe(folder, request, module);
    if (!now || now.type !== rec.type) return false;
    if (!kind && held(request)) return false;   // said to stop (held-work.js): only the person starts it again
    if (!kind && now.may === false) throw new Error('要你点一下才能接着做');   // kind: the person pressed the button
    if (!plan) mender?.done(rec.key);
    const woke = await points.wake({ key: rec.key, folder }), moved = driftWords(woke);   // null: nothing kept, or it cannot be read
    if (!kind && held(request)) return false;   // said to stop while that was looked up
    if (plan && moved) plan = { ...plan, note: [plan.note, moved].filter(Boolean).join('\n') };
    if (plan && rec.type === 'research') await mendResearch(b, request, plan, rec);
    else if (plan && rec.type === 'module') await mendModule(folder, request, module, plan, rec, { brief: now.brief, woke });
    else if (rec.type === 'research') {
      const state = b.research.get(request), r = state.rounds.at(-1);
      // too big for the machine, a package missing: running the same thing again fails the same way, the AI changes it first
      if (note && r?.step === 'stuck') r.stuckAt = 'change';
      await b.research.retry(request, note ? { note } : null);
      if (note && r) { r.problems = [note]; r.approvedRun = null; b.research.save(state); }
      if (moved) tellMoved(rec, moved, r?.step || 'roadmap', r ? r.n : null);
      b.research.resume(request);
    } else if (rec.type === 'document') {
      if (plan) mendDocument(b, request, plan, rec);
      else if (moved) { const d = b.documents.get(request); tellMoved(rec, moved, d.paper ? null : d.step); }
      await b.documentAction({ folder, name: path.basename(folder) }, request, 'start', null);
    } else if (rec.type === 'module') {
      const handoff = rec.other && ['check', 'quota'].includes(kind) ? { provider: rec.other.id, model: null } : null;
      // a note sends a module back to be written over: one that only waits for its check is not given one, the person is told instead
      const said = moved && (handoff || note || now.brief.rewrite) ? [note, moved].filter(Boolean).join('\n') : note;
      if (moved && said === note) tellPerson(rec, moved);
      await call(folder, 'work.retry', { request, module, note: handoff ? await handoffNote(rec, rec.other, said, { brief: now.brief, woke }) : said, ...(handoff ? { handoff } : {}) });
      await goOn(request, folder);
    } else {
      const x = rec.extra || {};
      if (plan) mender.prepare(rec, plan, { step: x.kind || 'draft' });
      else if (moved) tellMoved(rec, moved, x.kind || 'draft');
      runOutline(request, x.kind || 'draft', x.note, x.who, folder, x.userWords).catch(() => {});   // failing again is reported by the planner
    }
    return true;
  }

  const report = t => desk.quiet(desk.seen(t));   // true: being mended, nobody needs to be told

  const api = {
    desk,
    views: () => desk.views(),
    // what is wrong with this request (or one module of it), for whoever draws it; the part that needs the person goes first
    of(request, module = null) {
      const all = desk.list(request).filter(r => module === null || r.module === module);
      const rec = all.find(r => !desk.quiet(r)) || all[0];
      return rec ? desk.view(rec) : null;
    },
    research(state) {
      if (!state) return false;
      const t = researchTrouble(state);
      if (t) return report(t);
      const kept = desk.get('research', state.request);
      if (kept?.running && !kept.diagnosing && kept.place !== (state.rounds?.length ? 'r' + state.rounds.at(-1).n : 'roadmap')) halts?.passed(state.request);
      desk.clear('research', state.request, null, ['done', 'stopped'].includes(state.status) || Boolean(state.ask));
      return false;
    },
    document(d) {
      const t = documentTrouble(d);
      if (t) return report(t);
      const kept = desk.get('document', d.request);
      if (kept?.running && !kept.diagnosing && kept.place !== (d.step || null)) halts?.passed(d.request);
      desk.clear('document', d.request, null, d.status === 'done' || d.status === 'waiting');
      return false;
    },
    async work(folder, request) {
      if (!folder) return false;
      const w = await call(folder, 'work.state', { request }).catch(() => null);
      if (!w) return false;
      const stuck = moduleTroubles(folder, request, w);
      for (const rec of desk.list(request)) {
        if (rec.type !== 'module' || stuck.some(t => t.module === rec.module)) continue;
        desk.clear('module', request, rec.module, ['accepting', 'done'].includes(w.modules?.[rec.module]?.state) || Boolean(w.finished));
      }
      const quiet = stuck.map(report);
      return quiet.length > 0 && quiet.every(Boolean);
    },
    outline: ({ folder, request, provider, error, ...extra }) => report({ type: 'outline', folder, request, provider, message: hidePaths(plainWords(error?.message || error)), extra }),
    outlineDone: request => desk.clear('outline', request, null, true),
    // the one button
    async fix(folder, request, module = null, options = {}) {
      const t = await probe(folder, request, module);
      if (!t) { for (const r of desk.list(request)) if (module === null || r.module === module) desk.drop(r); throw new Error('这件事已经处理好了'); }
      goAhead(request);
      const rec = desk.get(t.type, request, t.module ?? null) || desk.seen({ ...t, may: false });
      return { ok: true, later: await desk.fix(rec, options) === 'later' };
    },
    cancel(request, module = null) { for (const r of desk.list(request)) if (module === null || r.module === module) desk.cancel(r); },
    // what was already stuck when the app started (an older version, or closed in between)
    async start(listProjects) {
      desk.resume();
      for (const p of await listProjects().catch(() => [])) {
        for (const item of p.archived ? [] : p.items || []) {
          if (item.attention?.failed) await api.work(p.folder, item.id).catch(() => {});
          const t = item.attention?.failed ? null : await probe(p.folder, item.id).catch(() => null);
          if (t && t.type !== 'outline') report(t);
        }
      }
    },
  };

  const inProject = folder => {
    if (folder && projects().includes(folder)) return folder;
    if (folder) throw new Error('refused');
    const open = projectInfo()?.folder;
    if (!open) throw new Error('请先选择一个项目文件夹');
    return open;
  };
  const okModule = m => m === null || m === undefined || (Number.isInteger(m) && m >= 0);
  handle('trouble:fix', (request, module = null, folder = null, here = false) => {
    if (typeof request !== 'string' || !okModule(module)) throw new Error('refused');
    return api.fix(inProject(folder), request, module ?? null, { here: here === true });
  });
  handle('trouble:cancel', (request, module = null) => {
    if (typeof request !== 'string' || !okModule(module)) throw new Error('refused');
    api.cancel(request, module ?? null);
    return true;
  });
  handle('trouble:storage', () => openStorage());
  handle('trouble:solved', (cause, provider = null) => {
    if (!['login', 'install', 'github', 'disk', 'model', 'budget'].includes(cause) || (provider !== null && typeof provider !== 'string')) throw new Error('refused');
    if (cause === 'login' && provider) loginRestored?.(provider);
    return desk.solved(cause, provider);
  });
  return api;
}

module.exports = { register, hidePaths };
