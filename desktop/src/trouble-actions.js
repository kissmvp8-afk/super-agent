'use strict';
// 「出错先自己修」接线：各层卡住时报到 trouble-desk.js，约好的时间到了照原来的办法重试；页面和手机从这里点那一个按钮。
// 卡没卡住只看各层自己的账（研究层 research.js、报告 documents.js、模块 work.state）；大纲没写成账上不记，记在 trouble-desk 里。
const path = require('node:path');
const Friendly = require('./renderer/friendly');
const { TroubleDesk } = require('./trouble-desk');
const { plainWords } = require('./plain-words');

const hidePaths = t => String(t || '').replace(/(?:[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+([^\s\\/]+)/g, '$1');

// providers() -> [{id, name}] every AI; connected() -> [{id}] what can work now; quotas() -> {id: reading}; building() -> floor-actions;
// call(folder, method, params); permitted(folder, request); goOn(request, folder); planning(request) -> being planned now;
// runOutline(...); send(channel, payload); projects() -> every project folder; openStorage() -> the system's own storage page
function register({ handle, dir, providers, connected, quotas, building, call, permitted, goOn, planning, runOutline, send, tellPhone, projectInfo, projects, openStorage }) {
  const desk = new TroubleDesk(path.join(dir, 'troubles.json'), {
    diagnose: (message, ctx) => Friendly.diagnose(message, { providers: providers(), quota: quotas(), ...ctx }),
    say: (rec, text) => send('trouble:news', { text, request: rec.request, folder: rec.folder }),
    changed: rec => {
      send('trouble:changed', { request: rec.request, folder: rec.folder, troubles: desk.views() });
      send('floors:changed', { folder: rec.folder, request: rec.request });
      tellPhone('requests', rec.request);
    },
    retry,
  }, process.env.SUPER_AGENT_TROUBLE_WAITS ? { waits: process.env.SUPER_AGENT_TROUBLE_WAITS.split(',').map(Number) } : {});   // tests do not wait minutes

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
      // a paid run was agreed to once: running it over again is the person's to say, unless its job is still there to go back to
      may: !(machine?.paid && step === 'run' && !r?.run?.job) };
  }
  function documentTrouble(d) {
    if (!d || d.status !== 'waiting' || !d.error || d.waitingForTicket || d.deep?.status === 'waiting') return null;
    return { type: 'document', folder: d.folder, request: d.request, message: hidePaths(d.error), provider: d.author || null };
  }
  function moduleTroubles(folder, request, w) {
    return (w?.modules || []).flatMap((m, i) => {
      if (m.state !== 'failed') return [];
      const last = [...(m.steps || [])].reverse().find(s => s.outcome === 'failed'), writer = (m.rescuer || m.dispatch?.write)?.provider || null;
      const checker = m.dispatch?.review?.provider || null;
      return [{ type: 'module', folder, request, module: Number.isInteger(m.index) ? m.index : i, message: hidePaths(m.reason), provider: last?.provider || writer,
        checker, rounds: m.round || null, other: other(writer, checker, last?.provider) || other(writer, last?.provider), may: Boolean(w.grant?.active || permitted(folder, request)) }];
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

  // ---- trying again: the way each floor already does it
  async function retry(rec, { note = null, kind = null }) {
    const b = building(), { folder, request, module } = rec;
    const now = await probe(folder, request, module);
    if (!now || now.type !== rec.type) return false;
    if (!kind && !now.may && rec.type !== 'outline') throw new Error('要你点一下才能接着做');   // kind: the person pressed the button
    if (rec.type === 'research') {
      const state = b.research.get(request), r = state.rounds.at(-1);
      // too big for the machine, a package missing: running the same thing again fails the same way, the AI changes it first
      if (note && r?.step === 'stuck') r.stuckAt = 'change';
      await b.research.retry(request, note ? { note } : null);
      if (note && r) { r.problems = [note]; r.approvedRun = null; b.research.save(state); }
      b.research.resume(request);
    } else if (rec.type === 'document') {
      await b.documentAction({ folder, name: path.basename(folder) }, request, 'start', null);
    } else if (rec.type === 'module') {
      const handoff = rec.other && ['check', 'quota'].includes(kind) ? { provider: rec.other.id, model: null } : null;
      await call(folder, 'work.retry', { request, module, note, ...(handoff ? { handoff } : {}) });
      await goOn(request, folder);
    } else {
      const x = rec.extra || {};
      runOutline(request, x.kind || 'draft', x.note, x.who, folder, x.decisions, x.userWords).catch(() => {});   // failing again is reported by the planner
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
      desk.clear('research', state.request, null, ['done', 'stopped'].includes(state.status) || Boolean(state.ask));
      return false;
    },
    document(d) {
      const t = documentTrouble(d);
      if (t) return report(t);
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
    return desk.solved(cause, provider);
  });
  return api;
}

module.exports = { register, hidePaths };
