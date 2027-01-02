'use strict';
const { replicaPorts, replicaConfig } = require('../model-channels');
const { effectiveParallel } = require('../swarm-router');
const { billingOf } = require('../costs');
const { prepareHandoff, withHandoff } = require('./handoff-bridge');

function create(services) {
  const { providers, liveQuota, usable, costWords, customRoles, modelInfo, ready, brokenAI, brokenWords, fairShare,
    swarmRouter, quota, coordinator, difficulty, requestTuning, tuningOf, send, resolveProgram, serverBridge,
    feasibleJob, libraryShelf, swarmFor, planner, keySlot, fetcher, doing, costs, throttledProviders } = services;

  // The AIs the planning AI may hand modules to: those the user has and has connected, each with the models it can use (the verified
  // presets; otherwise the program's own default) and what it is good at. The same list checks the AI's answer (local_planner).
  // A model one of the user's roles names (custom-roles.js) is added to that AI's list, so a role with a fixed AI can be followed.
  // An AI whose subscription is all but used up (10% or less of its tightest window left, and the person did not say to keep using it in
  // 授权记录) is not handed new work while at least two others can write and check (2026-11-28: Claude at 2% still got a whole survey
  // floor). With fewer it stays, put last, so a person with one or two AIs still gets work done; the work it has begun finishes.
  // An AI that failed twice in a row is left out of new research, survey and writing work for half an hour (2026-11-29: DeepSeek
  // failed at once every time and was still picked first as the 执行员, then handed over). A run that works clears it.
  const FAILED_TWICE_MS = 30 * 60 * 1000;
  const recentFailures = new Map();   // provider id -> { count, at }
  function noteFailure(id) {
    const id0 = providers.canonical(id), f = recentFailures.get(id0);
    recentFailures.set(id0, { count: (f && Date.now() - f.at < FAILED_TWICE_MS ? f.count : 0) + 1, at: Date.now() });
  }
  function coolingDown(id) {
    const f = recentFailures.get(providers.canonical(id));
    return Boolean(f) && f.count >= 2 && Date.now() - f.at < FAILED_TWICE_MS;
  }
  const NEARLY_OUT = 10;
  function nearlyOut(id) {
    const low = liveQuota.low(id);
    return Boolean(low) && low.left <= NEARLY_OUT && !(services.permits && services.permits.lifted(id));
  }
  // The AIs work is handed to now; connectedAgents() is every connected one (what the page lists, what the person may pick by name).
  // An AI nearly out of quota is left out only while two others can really work now: one resting after two failures in a row
  // (coolingDown) does not count as spare (2026-12-01 review: Codex resting and Gemini at 5% left the writing review with Codex alone).
  function agents(named = []) {
    return workPool(providers.standing(connectedAgents(), { named }), { nearlyOut, coolingDown }).agents;
  }
  function connectedAgents() {
    const connected = providers.PROVIDERS.filter(p => services.settings.available.includes(p.id) && usable(p.id));
    const roles = connected.length && services.roleStore ? services.roleStore.list() : [];
    return connected.map(p => {
      if (p.method === 'http') {
        const { model } = services.settings.directApi;
        return { id: p.id, name: p.name, strengths: costWords(p.id), models: [{ model, label: model.slice(0, 60) }] };
      }
      const models = providers.MODELS[p.id] ? providers.MODELS[p.id].options.map(([model, label]) => ({ model, label }))
        : [{ model: null, label: '默认模型' }];
      for (const r of roles) {
        for (const fixed of r.steps.map(s => customRoles.roleAi(r, s))) {
          if (fixed && fixed.provider === p.id && !models.some(m => m.model === fixed.model) && models.length < 6) {
            models.push({ model: fixed.model, label: fixed.model === null ? '默认模型' : fixed.model + '（角色「' + r.name + '」指定）' });
          }
        }
      }
      return { id: p.id, name: p.name, strengths: (providers.strengths(p.id) + costWords(p.id)).slice(0, 300), models };
    });
  }

  // The same list for the page: each model also says, in words, what it really is and how hard it thinks (model-info.js).
  function agentsShown() {
    return connectedAgents().map(a => {
      const codex = a.id === 'codex' ? codexDefaults() : null;
      return { ...a, models: a.models.map(m => ({ ...m, detail: modelInfo.describe(a.id, m.model, { label: m.label.replace(/（.*）$/, ''), codex }) })) };
    });
  }

  // What Codex runs with by default (its own settings or its last session), read again at most once a minute.
  let codexSeen = { at: 0, value: null };
  function codexDefaults() {
    if (Date.now() - codexSeen.at > 60 * 1000) codexSeen = { at: Date.now(), value: modelInfo.codexDefaults() };
    return codexSeen.value;
  }

  // The roles offered to the planning AI for writing, checking and the extra jobs. A step fixed to an AI that is not connected now is
  // left to the planning AI for this outline (the copy the outline keeps says so); the page shows which (teamGaps).
  const projectRole = (r, folder) => r && folder ? services.catalog.projectRole(r, folder) : r;
  function offeredRoles(folder) {
    return rolesWithTeam(services.roleStore.list().filter(r => r.steps.some(s => s !== 'plan')).map(r => projectRole(r, folder))).map(r => r.role);
  }

  // A role as it can be followed now: {role, gaps: [{step, provider}]}, every step whose AI is not connected handed to the app instead.
  function rolesWithTeam(roles) {
    if (!roles.length) return [];
    const have = new Set(agents(roles.flatMap(r => r.steps.map(s => customRoles.roleAi(r, s)?.provider))).map(a => a.id));
    return roles.map(r => {
      const gaps = [], parts = {};
      for (const step of r.steps) {
        const fixed = customRoles.roleAi(r, step);
        const missing = fixed && !have.has(fixed.provider);
        if (missing) gaps.push({ step, provider: providers.provider(fixed.provider).name });
        parts[step] = { task: customRoles.roleTask(r, step), ai: missing ? null : fixed };
      }
      return { role: gaps.length ? customRoles.normalize({ ...r, ai: null, parts }) : r, gaps };
    });
  }

  // For the page: the user's roles with a step fixed to an AI that is not connected, said in words.
  function teamGaps(roles) {
    return rolesWithTeam(roles).filter(x => x.gaps.length).map(({ role: r, gaps }) => ({
      role: r.name, steps: gaps.map(g => g.step),
      text: '「' + r.name + '」' + gaps.map(g => '“' + (customRoles.roleTask(r, g.step) || customRoles.STEP_WORDS[g.step]) + '”').join('、')
        + '指定了 ' + [...new Set(gaps.map(g => g.provider))].join('、') + '，还没连上：先由软件安排别的 AI 来做，连上后自动换回来',
    }));
  }

  // The role the user chose for planning, if it still exists and is meant for planning.
  function planningRole(folder) {
    const chosen = services.settings && services.roleStore && services.settings.planRole ? services.roleStore.get(services.settings.planRole) : null;
    return chosen && chosen.steps.includes('plan') ? projectRole(chosen, folder) : null;
  }

  // The page sends an outline it changed; a module may now name a role the outline does not carry a copy of yet: the copy is the
  // user's current role (the outline then fixes that wording when it is approved).
  function withRoleCopies(outline, folder) {
    const copies = Array.isArray(outline.roles) ? outline.roles.filter(r => r && typeof r === 'object') : [];
    for (const m of Array.isArray(outline.modules) ? outline.modules : []) {
      const given = m && m.roles && typeof m.roles === 'object' ? m.roles : {};
      for (const id of [given.write, given.review, ...(Array.isArray(given.extra) ? given.extra : [])]) {
        if (typeof id !== 'string' || copies.some(r => r.id === id)) continue;
        const role = services.roleStore.get(id);
        if (role) copies.push(projectRole(role, folder));
      }
    }
    const next = { ...outline };
    if (copies.length) next.roles = copies;
    else delete next.roles;
    return next;
  }

  function roleProvider(roleId, what) {
    const id = services.settings.roles[roleId];
    if (!id) throw new Error('请先在“AI 助手”里安排谁来' + what);
    if (!ready(id)) throw new Error('请先在“AI 助手”里连接 ' + providers.provider(id).name);
    if (brokenAI.has(id)) {   // cannot start: the next connected AI in this role's ranking takes over
      const have = agents().map(a => a.id);
      const next = (providers.RANKING[roleId] || []).find(x => have.includes(x));
      if (!next) throw new Error(brokenWords(id));
      return next;
    }
    return id;
  }

  // The second opinion on an outline: preferably not the AI that wrote it (review ranking), otherwise the planner itself.
  // One that just failed twice in a row (coolingDown) or has nothing left is skipped while another can check (2026-12-01 simulation: with
  // Codex out of quota, every chapter of a paper tried Codex first; research and survey floors already skipped it).
  // What each AI did in the last day, for sharing the next piece out (fair-share.js); null: nothing to go by.
  const workload = () => (services.usage ? fairShare.workOf(services.usage.runs, { inFlight: id => swarmRouter.inFlightOf(id) }) : null);
  function critic(plannerId) {
    const have = agents().map(a => a.id).filter(id => id !== plannerId);
    const fit = have.filter(id => !coolingDown(id) && (liveQuota.low(id)?.left ?? 100) > 0);
    const usual = providers.RANKING.review.find(id => fit.includes(id));
    const work = usual && !services.settings.pinnedRoles.review ? workload() : null;
    if (work) return fairShare.next(usual, fairShare.suited('review', fit), { quotas: liveQuota.forRouting(quota.LIVE), work });
    return usual || providers.RANKING.review.find(id => have.includes(id)) || plannerId;
  }

  // Every module of the outline must be handed out to an AI the user has connected now.
  function checkDispatch(outline) {
    outline.modules.forEach((m, i) => {
      if (!m.dispatch) throw new Error('模块 ' + (i + 1) + '「' + m.name + '」还没分配由谁来做，请点它的“改”分配，或让 AI 再整理一遍');
      for (const job of [m.dispatch.write, m.dispatch.review, ...Object.values(m.dispatch.extra || {})]) {
        if (!services.settings.available.includes(job.provider) || !ready(job.provider)) {
          throw new Error('模块 ' + (i + 1) + '「' + m.name + '」分给了 ' + providers.provider(job.provider).name + '，但它还没连接；请连接它，或改一下分配');
        }
        if (brokenAI.has(job.provider)) throw new Error('模块 ' + (i + 1) + '「' + m.name + '」分给了 ' + brokenWords(job.provider) + '，或改一下分配');
      }
    });
  }

  // The whole library for the planning AI to pick from itself (library-shelf.js, 2026-12-19: no pre-picking, no weights). The public
  // index is refreshed at most once an hour; when it cannot be reached the cached one, or none, is used.
  async function libraryShelfNow() {
    await services.libraryTexts.ready(12000);
    return services.libraryTexts.shelf();
  }
  function publicLesson(id, folder) {
    return services.catalog.getLesson(id, folder);
  }

  async function reusePackages(ids, folder) {
    const out = [];
    for (const id of ids) {
      try {
        const pkg = services.localLibrary.get(id) || await services.catalog.get(id, folder);
        if (pkg) out.push(pkg);
      } catch { /* a module that cannot be checked is not used */ }
    }
    return out;
  }

  function whoWords(job) {
    const p = providers.provider(job.provider);
    const preset = providers.MODELS[job.provider];
    const option = preset && preset.options.find(([value]) => value === job.model);
    const label = option ? option[1].replace(/（.*）$/, '')
      : job.model === coordinator.COORDINATOR_DEFAULT.model ? coordinator.COORDINATOR_DEFAULT.label : coordinator.chatLabel(job.model) || job.model;
    return p.name + '（' + modelInfo.describe(job.provider, job.model, { label, codex: job.provider === 'codex' ? codexDefaults() : null }) + '）';
  }
  // 难度打分公式 (difficulty.js): which model of each AI writes a light, ordinary or hard module.
  const writerTiers = () => difficulty.modelTiers(agents(), providers.modelFor, services.settings.dispatchMode);
  // How hard a module's writer or checker thinks: what the user's own /effort changes point to for this job (model-choices.js), else the
  // default table. The outline's drums (outline-dials.js) show the same.
  const workEffortFor = (id, model, action, level) => (services.modelChoices && services.modelChoices.effortFor(action === 'review' ? 'review' : 'write', id, model))
    || (services.settings.dispatchMode === 'quality' && providers.canonical(id) === 'claude' && model !== 'haiku' ? 'high' : providers.workEffort(id, model, action, level));
  // A module's AI after this request's /model, /effort and the drums, in words; null when nothing was said for it.
  function tunedWords(entry, index, side, job) {
    const want = requestTuning.overrideFor(entry, side === 'write' ? 'code' : 'check', 'module:' + index + (side === 'write' ? '' : ':check'));
    if (!want.provider && !want.effort) return null;
    const now = want.provider ? { provider: want.provider, model: want.model ?? providers.modelFor(want.provider, 'normal') } : job;
    const said = whoWords(now), effort = want.effort || workEffortFor(now.provider, now.model, side, 'normal');
    if (!effort || !providers.workEffort(now.provider, now.model, 'review', 'hard')) return said;
    const word = '思考强度 ' + { low: '低', medium: '中', high: '高', xhigh: '很高' }[effort];
    return /思考强度 [^）· ]+/.test(said) ? said.replace(/思考强度 [^）· ]+/, word) : said.replace(/）$/, ' · ' + word + '）');
  }
  // Who writes a module, with the thinking level it will really be given (providers.workEffort): an ordinary one by Claude at medium.
  function writerWords(m) {
    const job = m.dispatch.write, said = whoWords(job);
    return job.provider === 'claude' && services.settings.dispatchMode !== 'quality' && providers.workEffort('claude', job.model, 'write', m.difficulty || m.level) === 'medium'
      ? said.replace('思考强度 高', '思考强度 中') : said;
  }

  function dispatchWords(outline, request = null) {
    const entry = tuningOf(request);
    const roleOf = (m, kind) => {
      const id = m.roles && m.roles[kind];
      const role = id && (outline.roles || []).find(r => r.id === id);
      return role ? '（按角色「' + role.name + '」）' : '';
    };
    const extras = m => ((m.roles && m.roles.extra) || []).map(id => {
      const role = (outline.roles || []).find(r => r.id === id);
      return role ? '，「' + role.name + '」' + (customRoles.extraStep(role) === 'act' ? '补充' : '也检查') + '（' + whoWords(m.dispatch.extra[id]) + '）' : '';
    }).join('');
    return outline.modules.map((m, i) => '模块 ' + (i + 1) + ' ' + m.name + '：' +
      (tunedWords(entry, i, 'write', m.dispatch.write) || writerWords(m)) + roleOf(m, 'write') + ' 写，' + (tunedWords(entry, i, 'review', m.dispatch.review) || whoWords(m.dispatch.review)) + roleOf(m, 'review') + ' 检查' + extras(m) +
      (m.reuse.length ? '；复用 ' + m.reuse.map(r => r.name).join('、') : '')).join('\n');
  }

  // The account turned the chosen model down (planner.run): the work went on with the program's own default model. Said once per AI
  // and model while the app is open, in one sentence.
  const modelFallbacksTold = new Set();
  function tellModelFallback({ provider, model }) {
    const key = provider + ' ' + model;
    if (modelFallbacksTold.has(key)) return;
    modelFallbacksTold.add(key);
    send('ai:notice', providers.provider(provider).name + ' 的账号用不了「' + model + '」模型，已自动改用它的默认模型接着做。');
  }

  // A saved choice that names a model the user no longer allows (DeepSeek V4 Pro): the run uses the allowed one, said once.
  const modelLimitsTold = new Set();
  function tellModelLimit(id, model) {
    const key = id + ' ' + model;
    if (modelLimitsTold.has(key)) return;
    modelLimitsTold.add(key);
    send('ai:notice', providers.provider(id).name + ' 的「' + model + '」不在允许范围内，已改用「' + providers.ALLOWED_MODELS[id][0] + '」。');
  }

  // The models each program really offers (model-catalog.js): a preset the program does not list is swapped for the closest one it
  // does, said once in one sentence.
  const { ModelCatalog } = require('../model-catalog');
  const modelCatalog = new ModelCatalog({ resolve: resolveProgram, envFor: id => {
    try { return providers.childEnv(id, secretOf(id), process.env); } catch { return { ...process.env }; }
  } });
  const modelSwapsTold = new Set();
  async function realModel(id, model) {
    const picked = await modelCatalog.choose(id, model).catch(() => ({ model, changed: false }));
    if (picked.changed && !modelSwapsTold.has(id + ' ' + model)) {
      modelSwapsTold.add(id + ' ' + model);
      send('ai:notice', providers.provider(id).name + ' 没有「' + model + '」这个模型，已改用' + (picked.model ? '「' + picked.model + '」' : '它的默认模型') + '。');
    }
    return picked.model;
  }

  // Providers that run through the same program (OpenCode: DeepSeek and 智谱), and the signs that the program, not the account, failed.
  function programSiblings(id) {
    const p = providers.provider(id);
    return p.method === 'apikey' ? providers.PROVIDERS.filter(x => x.method === 'apikey' && x.id !== p.id).map(x => x.id) : [];
  }

  // The person's /model and /effort for the request a run belongs to. A model whose AI is not connected, cooling down, or (a resumed
  // session) bound to another program is left alone: the run goes on as planned. What was used is recorded as always (effortRecord).
  function tunedRun(id, options) {
    const asked = options.request || options.activity?.request;
    // a branch of a forked research round (research-fork.js childId: <request>-r<n>c<i>) follows its main line's /model /effort
    const request = tuningOf(asked) ? asked : /^(.+)-r\d+c\d+$/.exec(String(asked || ''))?.[1] || asked;
    const entry = tuningOf(request);
    if (!entry) return { id, options };
    let template = null;
    try { template = services.building?.floors.floorOf(options.folder || options.activity?.folder, request)?.template || null; } catch { /* no floor */ }
    const tuned = requestTuning.tuneRun({ id, options, entry, template,
      canUse: p => (services.settings.available || []).includes(p) && !coolingDown(p),
      presetFor: (p, level) => (providers.MODELS[p] ? providers.modelFor(p, level) : null) });
    if (tuned.id !== id) tuned.options.secret = secretOf(tuned.id);
    return { id: tuned.id, options: tuned.options };
  }

  // Every AI run the app starts goes through here, so it is counted (provider, model, purpose, time; never content).
  const activeOfficeSteps = new Set();
  const requestRuns = new Set();   // every AI run in hand for a request: { folder, request, controller }, so 「停下」 can end it (stop-work.js)
  const swarmStartPushAt = new Map();
  function pushSwarmStart(folder, req) {
    const key = (folder || '') + ':' + (req || '');
    const now = Date.now();
    if (now - (swarmStartPushAt.get(key) || 0) < 1500) return;
    swarmStartPushAt.set(key, now);
    if (swarmStartPushAt.size > 200) swarmStartPushAt.delete(swarmStartPushAt.keys().next().value);
    send('floors:changed', { folder, request: req });
  }
  const activityPushState = new Map();
  const ACTIVITY_PUSH_MS = 700;
  function pushActivityChange(folder, req, immediate = false) {
    if (!folder || !req) return;
    const key = folder + ':' + req;
    let st = activityPushState.get(key);
    const now = Date.now();
    if (immediate) {
      if (st?.timer) clearTimeout(st.timer);
      activityPushState.delete(key);
      send('floors:changed', { folder, request: req });
      return;
    }
    const wait = st ? Math.max(0, st.at + ACTIVITY_PUSH_MS - now) : 0;
    if (!wait) {
      if (st?.timer) clearTimeout(st.timer);
      st = { at: now, timer: null };
      activityPushState.set(key, st);
      if (activityPushState.size > 200) {
        const oldestKey = activityPushState.keys().next().value;
        const oldest = activityPushState.get(oldestKey);
        if (oldest?.timer) clearTimeout(oldest.timer);
        activityPushState.delete(oldestKey);
      }
      send('floors:changed', { folder, request: req });
    } else if (!st.timer) {
      st.timer = setTimeout(() => {
        const cur = activityPushState.get(key);
        if (cur) { cur.timer = null; cur.at = Date.now(); }
        send('floors:changed', { folder, request: req });
      }, wait);
      st.timer.unref?.();
    }
  }
  // Once the app is closing, a step gets no answer any more and none begins (quit-work.js).
  function runAI(id, prompt, options = {}) {
    return services.quitGate.through(options, () => runAIOpen(id, prompt, options));
  }
  async function runAIOpen(id, prompt, options) {
    await services.aiKnown;
    id = providers.canonical(id);
    // /model /effort on this request (request-tuning.js): only the stage it was asked for, only where it can be honoured
    if (!options.blindReview) ({ id, options } = tunedRun(id, options));
    // a step tried again after it failed (mender.js): what to put right goes along, and another AI does it when it is time for one
    const mend = services.mender?.guide(id, options);
    if (options.blindReview) {
      // The worker owns blind dispatch. Only a fixed format hint for this check can be added here.
      if (mend?.reviewFormat) prompt += '\n\n【请照下面的诊断修正后再交】\n本次检查报告未通过格式校验。请按要求的标记和字段逐项给出结论与证据，不能改变判断。';
    } else {
      if (mend?.note) prompt += mend.note;
      // another AI has never seen this step: who had it, what it is for and where the project stands go along (handoff-bridge.js)
      if (mend?.provider && mend.provider !== id) {
        const about = options.activity || {}, folder = options.folder || about.folder;
        const capsule = await prepareHandoff({ goal: options.purpose || about.name, open: [about.name || options.part], folder, targetProvider: mend.provider,
          reason: '上一家没做成这一步', extra: { taskId: options.request || about.request, fromProvider: id, fromModel: options.model } });
        if (capsule.ok) prompt += '\n\n' + capsule.prompt;
      }
      if (mend?.provider) ({ id, options } = { id: mend.provider, options: { ...options, model: mend.model, effort: undefined, resume: undefined, secret: secretOf(mend.provider) } });
    }
    tellStandIn(id, options);
    services.haltNotes?.began(id, options);
    try {
      const result = await runAIServed(id, prompt, options);
      signedOut.delete(id);
      services.haltNotes?.ran(result?.actualProvider || id, options, typeof result === 'string' ? result : result?.tail || result?.output || '');
      services.mender?.ran(options, { provider: result?.actualProvider || id, tail: typeof result === 'string' ? result : result?.output || result?.tail || '' });
      return result;
    } catch (error) {
      if (/需要重新登录/.test(String(error?.message || ''))) signedOut.set(id, { request: options.request || options.activity?.request || null, told: signedOut.get(id)?.told || false });
      services.mender?.ran(options, { provider: id, error });
      if (error && typeof error === 'object') error.actualProvider = id;   // as on a result: who really ran (/model may have changed it)
      throw error;
    }
  }
  // An AI that was signed out and another going on with the same request: said once, until it answers again (2026-12-23).
  const signedOut = new Map();
  // A confirmed sign-in restores this provider even when another one received the retry.
  function loginRestored(provider) {
    const id = providers.canonical(provider);
    if (signedOut.delete(id)) recentFailures.delete(id);
  }
  function tellStandIn(id, options) {
    const request = options.request || options.activity?.request || null;
    for (const [gone, a] of signedOut) {
      if (a.told || !request || a.request !== request || gone === id) continue;
      a.told = true;
      send('ai:notice', providers.provider(gone).name + ' 要重新登录了，这几步先由 ' + providers.provider(id).name + ' 接着做。登录好后会换回来。');
    }
  }
  async function runAIServed(id, prompt, options) {
    if (options.blindReview || !services.serverTools) return runAIOnce(id, prompt, options);
    // work that needs a server goes to an AI that can be given the server tools; a module's AI was already picked that way (pickJob)
    if (options.stage !== 'code' && (options.mode === 'write' || options.stage === 'draft') && !serverBridge.canUse(id) && services.serverTools.wants(options.purpose)) {
      const other = serverAble(options.excludeProviders, options.level || 'hard');
      if (other) ({ id, options } = { id: other.provider, options: { ...options, model: other.model, effort: undefined, secret: secretOf(other.provider) } });
    }
    return services.serverTools.run(id, prompt, options, runAIOnce);
  }
  // An AI that can be given the server tools (server-bridge.js PROVIDERS) and is able to work now.
  function serverAble(exclude = [], level = 'hard') {
    if (!services.serverTools.usable().length) return null;
    const have = new Set(agents().map(a => a.id));
    return ['claude', 'codex', 'glm', 'deepseek'].filter(p => have.has(p) && !(exclude || []).includes(p) && !coolingDown(p))
      .map(p => ({ provider: p, model: providers.modelFor(p, level) })).find(job => feasibleJob(job)) || null;
  }
  // The AI programs that cannot be given them, when `text` asks for a server and another one can.
  function serverless(text, exclude = []) {
    if (!services.serverTools?.usable().length || !services.serverTools.wants(text) || !serverAble(exclude)) return [];
    return agents().map(a => a.id).filter(p => !serverBridge.canUse(p));
  }
  async function runAIOnce(id, prompt, options = {}) {
    const request = options.request || options.activity?.request || null;   // the request this run belongs to (/swarm refresh)
    // a branch of a forked research round (research-fork.js childId: <request>-r<n>c<i>) counts for its main line's /swarm
    const rootReq = options.rootRequest
      || (request && (swarmFor(request) ? request : /^(.+)-r\d+c\d+$/.exec(request)?.[1] || request))
      || null;
    const swFolder = options.folder || options.activity?.folder || null;
    const isSwarmReq = Boolean(rootReq && swarmFor(rootReq));
    const inHand = request ? { folder: swFolder, request: rootReq, controller: new AbortController() } : null;
    if (inHand) {
      const signal = options.signal || doing.signal();
      options = { ...options, signal: AbortSignal.any([inHand.controller.signal, ...(signal ? [signal] : [])]) };
      requestRuns.add(inHand);
    }
    const primary = id === 'openai-compat' ? services.settings.directApi : null;
    let queued;
    const execute = async (port = 0) => {
      queued?.();
      queued = null;
      swarmRouter.acquire(id);
      try {
        return await runOnChannel(id, prompt, options, { request, rootReq, swFolder, isSwarmReq, primary, port });
      } finally { swarmRouter.release(id); }
    };
    try {
      if (!isSwarmReq || services.swarmScope?.(rootReq) === 'seeds') return await execute();
      // Wait before launching a process, opening a connection, reading a key or reserving budget.
      const limits = () => {
        const resources = services.swarmResources();
        const projectCap = swFolder && services.projectStore?.get(swFolder)?.pacing?.maxParallel;
        const width = effectiveParallel({ ...resources, projectCap, asked: swarmFor(rootReq) || 1 }).limit;
        const constrained = resources.held.includes(id) || resources.quotas[id]?.left < 50 ||
          (billingOf(id) === 'metered' && (resources.budgetExceeds || resources.budgetRatio >= 0.85));
        return { width, projectCap, constrained };
      };
      queued = services.flowStats?.timer(rootReq, 'queue');
      return await swarmRouter.channels.run({ provider: id, request: rootReq, folder: swFolder, signal: options.signal,
        limits, replicas: replicaPorts(primary, services.localReplicas) }, execute);
    } finally { queued?.(); if (inHand) requestRuns.delete(inHand); }
  }

  async function runOnChannel(id, prompt, options, { request, rootReq, swFolder, isSwarmReq, primary, port }) {
    // 先查库再动手 (library-shelf.js forRun, 2026-12-22): every step that does or checks work, on every floor, finds the library in its folder
    const library = services.libraryTexts && libraryShelf.forRun(options);
    if (library) await services.libraryTexts.ready();
    // Documents supplies the user's attachments via stageRefs. Chapter context is additive.
    if (library || options.stageContext) {
      const { stageRefs, stageContext, ...run } = options;
      options = { ...run, stageRefs: dir => (stageRefs?.(dir) || '') + (stageContext?.(dir, id) || '') +
        (library ? services.libraryTexts.stageRun(dir, run) : '') };
      if (run.leadBand) options = { ...options, leadBand: run.leadBand };
    }
    const activity = options.activity && { ...options.activity, provider: id, lastActivity: null, liveAction: null, updatedAt: null };
    // Catalog permissions first, then this run's reasoning effort
    // (asked for directly, or from the level of the work), then the closest model the program really offers.
    const allowed = providers.allowedModel(id, options.model ?? null);
    if (allowed.replaced) tellModelLimit(id, options.model);
    if (allowed.model !== (options.model ?? null)) options = { ...options, model: allowed.model };
    const effort = options.effort !== undefined ? options.effort : options.level ? providers.effortFor(id, options.level, options.model ?? null) : null;
    if (effort) options = { ...options, effort, model: planner.modelWithEffort(id, options.model ?? null, effort) };
    if (id === 'openai-compat') {
      const http = services.settings.directApi;
      if (!http || !ready(id) || !services.settings.available.includes(id)) throw Error('请先在 AI 助手里配置 API 直连');
      if (options.model && options.model !== http.model) throw Error('直连模型已变更，请重新选择');
      if (!primary || keySlot(http) !== keySlot(primary) || http.model !== primary.model) throw Error('排队期间直连配置已变更，请重新选择');
      // Keyless local replicas use a fixed placeholder. Never pass the primary credential to another port.
      options = { ...options, http: port ? replicaConfig(http, port) : http, model: http.model,
        secret: port ? 'local-replica' : services.secrets.get(keySlot(http)), fetcher };
    } else if (options.model) options = { ...options, model: await realModel(id, options.model) };
    if (options.blindReview && (options.flowRepair || options.blindReview.mode === 'degraded') &&
        (id !== options.blindReview.provider || (options.model ?? null) !== options.blindReview.model))
      throw new Error('指定的盲审厂商或型号不可用，不能自动替换');
    // No level came with this run (a step another AI company took over, a call that names no difficulty): the usual one for this kind of work
    // is chosen here and really sent, so the record says what ran (2027-01-02: Codex runs were kept with no level at all). A chore that
    // names no stage counts as prose, not as code. A program that takes no level, and Claude's Haiku, stay without one.
    if (!options.effort && !/haiku/i.test(options.model || '') && !planner.effortOf(id, options.model ?? null, null).sent) {
      const usual = providers.effortForTask({ provider: id, model: options.model ?? null, stage: options.stage || (options.mode === 'write' ? 'write' : ''), difficulty: options.level, mode: options.mode });
      if (usual) options = { ...options, effort: usual };
    }
    options = { ...options, effortRecord: planner.effortOf(id, options.model ?? null, options.effort ?? null) };
    if (activity) { activity.model = options.model ?? null; activity.effort = options.effortRecord?.sent ?? null; }   // the office seats say which model works there
    const told = { ...options, onModelFallback: info => { if (activity) activity.model = null; tellModelFallback(info); options.onModelFallback?.(info); } };
    let activityBuf = '';
    let sawActivityStep = false;
    const setActivityAction = action => {
      if (!activity || !action) return;
      const clean = String(action).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!clean || clean === activity.liveAction) return;
      activity.liveAction = clean;
      activity.updatedAt = Date.now();
      if (activity.folder && activity.request) pushActivityChange(activity.folder, activity.request);
    };
    let monitored = activity ? { ...told,
      onStart: () => {
        activity.startedAt = activity.lastActivity = activity.updatedAt = Date.now();
        activeOfficeSteps.add(activity);
        if (activity.request) send('board:changed', { folder: activity.folder });
        if (['mock-review', 'paper-review'].includes(activity.step)) send('floors:changed', { folder: activity.folder, request: activity.request });
        else if (isSwarmReq) pushSwarmStart(swFolder, rootReq);
        else if (activity.folder && activity.request) pushActivityChange(activity.folder, activity.request);
        options.onStart?.();
      },
      onStep: event => {
        activity.lastActivity = Date.now();
        sawActivityStep = true;
        activityBuf = '';
        if (event?.kind === 'tool') {
          const label = doing.fromTool(event.name, event.input);
          if (label) setActivityAction(label);
        } else if (event?.kind === 'think' || event?.kind === 'text') {
          setActivityAction('思考与整理判断中');
        }
        options.onStep?.(event);
      },
      onProgress: chunk => {
        activity.lastActivity = Date.now();
        if (id !== 'claude' && !sawActivityStep) {
          activityBuf += String(chunk || '');
          const lines = activityBuf.split('\n');
          activityBuf = lines.pop().slice(-400);
          for (const l of lines) {
            const w = doing.fromLine(l);
            if (w) setActivityAction(w);
          }
          if (lines.length === 0 && activityBuf.length <= 240) {
            const w = doing.fromLine(activityBuf);
            if (w) setActivityAction(w);
          }
        }
        options.onProgress?.(chunk);
      },
    } : isSwarmReq ? { ...told,
      onStart: () => {
        pushSwarmStart(swFolder, rootReq);
        options.onStart?.();
      },
    } : told;
    // A coordinator answering the person (doing.track): what this run does shows as its 「正在…」 line; 停 ends it (doing.signal).
    const stopSignal = doing.signal();
    if (stopSignal?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true });
    if (stopSignal && !options.signal) monitored = { ...monitored, signal: stopSignal };
    // Only admitted calls publish live words. Queued requests already have a stop handle in runAIOnce.
    const speech = request ? services.liveWords?.begin({ request, root: rootReq, folder: swFolder, part: options.lane || options.part, step: activity?.step, name: activity?.name, provider: id }) : null;
    if (speech) {
      const inner = monitored;
      monitored = { ...inner, onStep: event => { speech.step(event); inner.onStep?.(event); }, onWords: chunk => speech.text(chunk) };
    }
    const watched = doing.watchRun(id);
    if (watched) {
      doing.who(providers.provider(id).name, { model: options.model ?? null, effort: options.effortRecord?.sent ?? options.effort ?? null });
      const inner = monitored;
      monitored = { ...inner,
        onProgress: chunk => { watched.progress(chunk); inner.onProgress?.(chunk); },
        onStep: event => { watched.step(event); inner.onStep?.(event); },
        onText: chunk => { watched.text(chunk); inner.onText?.(chunk); speech?.text(chunk); }, onWords: null,
      };
    }
    // How much of the subscription this run takes (quota-value.js): the reading before, and a fresh one after, when they can be compared.
    const metering = services.quotaUsage && quota.LIVE.includes(id) ? services.quotaUsage.begin(id, liveQuota.reading(id)) : null;
    let ran = false;
    const entry = services.boardHistory?.begin({ folder: swFolder, root: rootReq, request, provider: id, model: options.model, mode: options.mode,
      effort: options.effortRecord?.sent,
      step: activity?.step, name: activity?.name, part: options.part, seat: activity?.seat, round: activity?.round, attempt: activity?.attempt });
    // The bridge lives outside runAIOnce. Bind to this exact attempt, even for parallel lanes and retries.
    if (entry) options.bindMcpAudit?.(event => {
      entry.mcp(event);
      send('board:changed', { folder: swFolder });
    });
    const now = entry && services.aiDoing?.begin({ folder: swFolder, request, root: rootReq, provider: id });   // 左栏那个圈（ai-doing.js）
    if (entry) {
      const inner = monitored;
      monitored = { ...inner, onStart: () => { entry.start(); now?.start(); inner.onStart?.(); },
        onStep: event => { entry.tool(event); now?.step(event); inner.onStep?.(event); },
        onProgress: chunk => { if (id !== 'claude') now?.line(chunk); inner.onProgress?.(chunk); } };
      send('board:changed', { folder: swFolder });
    }
    try {
      const result = await services.budget.runAI(id, prompt, monitored, {
        name: providers.provider(id).name, timeout: planner.timeoutFor(options.mode, options.timeout), run: planner.run, usage: services.usage,
      });
      recentFailures.delete(providers.canonical(id));
      ran = true;
      if (result && typeof result === 'object') {
        result.actualProvider = id;
        result.actualModel = options.model ?? result.model ?? null;
      }
      entry?.finish('returned', activity?.model);
      return result;
    } catch (error) {
      entry?.finish(error?.aborted || monitored.signal?.aborted ? 'cancelled' : 'failed');
      // DeepSeek and 智谱 run through the same OpenCode program: when that program itself is at fault (cannot start, cannot read its
      // task file), the other one is no better off, so it rests with it (2026-12-01 simulation: after 智谱 failed twice, DeepSeek was
      // still tried once on the same broken program before Gemini Hydrogen took over).
      const sharing = programSiblings(id).filter(x => services.settings.available.includes(x));
      const programAtFault = error && !error.aborted && (error.broken || isProgramFault(String(error.message || '') + ' ' + String(error.detail || '')));
      for (const x of error && error.broken ? [id, ...sharing] : []) if (!brokenAI.has(x)) { brokenAI.set(x, 'run'); send('providers:broken', { id: x }); }
      if (error && !error.aborted && !error.resumeMissing) noteFailure(id);   // a session it no longer has is not the program failing
      if (programAtFault) for (const x of sharing) noteFailure(x);
      throw error;
    } finally {
      speech?.end();
      if (activity) activeOfficeSteps.delete(activity);
      if (entry) send('board:changed', { folder: swFolder });
      now?.end();
      if (activity?.folder && activity?.request) {
        pushActivityChange(activity.folder, activity.request, true);
        if (isSwarmReq && rootReq && rootReq !== activity.request) send('floors:changed', { folder: swFolder, request: rootReq });
      } else if (['mock-review', 'paper-review'].includes(activity?.step) || isSwarmReq) {
        send('floors:changed', { folder: swFolder, request: (isSwarmReq ? rootReq : request) || activity?.request });
      }
      if (metering) {
        const how = { model: options.model ?? null, effort: options.effortRecord?.sent ?? null, mode: options.mode || 'plan', ok: ran, finishedAt: Date.now() };
        liveQuota.readFresh(id, 30000).then(() => {
          services.quotaUsage.end(metering, liveQuota.reading(id), how);
          if (isSwarmReq) send('floors:changed', { folder: swFolder, request: rootReq });
        }, () => services.quotaUsage.end(metering, null, how));
      }
    }
  }

  // 影子评分 (quota-value.js): next to each real choice, what every candidate would cost in new money and in quota, and which work already
  // lined up it would push past the next reset. Only recorded; it never changes the choice.
  function dispatchShadow(entry, chosen, candidates, { queue = [], task = null } = {}) {
    if (!services.shadowLog || !services.quotaUsage || !chosen) return null;
    try {
      const quotas = liveQuota.forRouting(quota.LIVE);
      // a run's usual length here: the middle of this AI's finished runs of the same kind (at least 3), else unknown
      const typicalMinutes = (id, mode) => {
        const ms = (services.usage?.runs || []).filter(r => r.ok && r.provider === id && r.mode === mode).map(r => r.ms).sort((a, b) => a - b);
        return ms.length >= 3 ? ms[Math.floor(ms.length / 2)] / 60000 : null;
      };
      const views = require('../quota-value').shadow(candidates, {
        windowsOf: id => quotas[id]?.windows || null, usage: services.quotaUsage, queue, billing: costs.billingOf,
        cashOf: job => { const m = typicalMinutes(job.provider, job.mode || 'plan'); return m === null ? null : costs.rateOf(job.provider, job.model) * m; },
      });
      return services.shadowLog.add(entry, chosen, views, task);
    } catch { return null; }
  }

  // A run that only needs a short answer (one word, one phrase, a small JSON) and no files or tools: the program's text mode where it
  // has one (no tools, no project, no plugins: much less to load each time), otherwise its usual read-only planning mode.
  function lightMode(id) {
    return planner.MODES.text[providers.canonical(id)] ? 'text' : 'plan';
  }
  // Who answers such a short judgment: obeys the dispatch dial, live quotas, and budget feasibility.
  // The catalog may name a preferred replacement for an unavailable provider.
  function quickJob(fallback = null, exclude = []) {
    const held = new Set([...throttledProviders(), ...exclude]);
    const all = agents().map(a => a.id);
    const availableIds = all.filter(id => !held.has(id) && !coolingDown(id));
    const out = all.find(id => !availableIds.includes(id) && costs.pickQuickJob.HANDOFF?.[id]) || null;
    const job = costs.pickQuickJob(availableIds, {
      mode: services.settings ? services.settings.dispatchMode : costs.DEFAULT_MODE,
      quotas: liveQuota.forRouting(quota.LIVE),
      modelFor: providers.modelFor,
      feasible: job => feasibleJob(job, lightMode(job.provider)),
      fallback,
      handoffFrom: exclude.at(-1) || out,
    });
    if (job) dispatchShadow('quick', job, availableIds.map(id => ({ provider: id, model: providers.modelFor(id, 'light'), mode: lightMode(id) })),
      { task: { role: 'quick', level: 'light' } });
    return job;
  }
  // One answer; if the AI cannot give it (out of quota, its program broken, its only allowed model turned down) another takes over once,
  // at the same light level. A stop, or a plain wrong answer, is not handed on.
  async function quickAnswer(prompt, { folder = null, purpose, timeout = 30000, fallback = null } = {}) {
    const { isRateOrQuotaError, isUnusableError } = require('../provider-relay');
    let job = quickJob(fallback);
    if (!job) return null;
    const ask = (j, text = prompt) => runAI(j.provider, text, { mode: lightMode(j.provider), folder, purpose, model: j.model, level: 'light',
      secret: secretOf(j.provider), timeout });
    try {
      return (await ask(job)).tail;
    } catch (error) {
      if (!error || error.aborted || !(isRateOrQuotaError(error) || isUnusableError(error))) throw error;
      const next = quickJob(null, [job.provider]);
      if (!next) throw error;
      // in front: what the answer must look like stays the last thing it reads. A short judgment needs no look at the project's version.
      const capsule = await prepareHandoff({ goal: purpose || '回答下面的问题', baseCommit: null, targetProvider: next.provider,
        reason: isRateOrQuotaError(error) ? '上一家额度用完或被限流' : '上一家现在用不了', extra: { fromProvider: job.provider, fromModel: job.model } });
      const brief = withHandoff(null, capsule);
      return (await ask(next, brief ? brief + '\n\n' + prompt : prompt)).tail;
    }
  }

  const { replyWithRelay, isProgramFault, workPool } = require('../provider-relay');
  // The project coordinator for this folder, skipping an AI resting after two failures in a row (coolingDown) and any listed in exclude.
  // preferFast by default (2026-12-05, the user: 「助手不应该都是便宜模型吗」): when Gemini Hydrogen cannot answer, a routine turn and every
  // side job asked of the assistant (splitting a sentence, the fallback of a quick judgment) stand in with a fast, cheap model, never
  // the planner's ordinary one. Only tier 'deep' (corrections, trade-offs, pictures) reaches a strong model.
  function coordinatorJobFor(folder, exclude = [], { tier = 'fast', preferFast = true, vision = false } = {}) {
    const p = folder && services.projectStore ? services.projectStore.get(folder) : null;
    const all = agents([p?.coordinatorModel?.provider]).filter(a => !exclude.includes(a.id));
    const resting = all.map(a => a.id).filter(coolingDown);
    const preference = p?.coordinatorModel && !exclude.includes(p.coordinatorModel.provider) && !resting.includes(p.coordinatorModel.provider) ? p.coordinatorModel : null;
    return coordinator.pickCoordinatorJob(all, preference, services.settings.roles.plan, { held: [...throttledProviders(), ...resting], tier, preferFast, vision });
  }
  // The quick, cheap AI for a simple question said to a floor (floor-talk.js askFloor): the one a routine 总管 turn gets, whatever AI the
  // person chose for the 总管 seat. null when every connected AI is out of quota or resting: the floor's lead is asked instead.
  function quickFloorJob() {
    const held = [...throttledProviders(), ...agents().map(a => a.id).filter(coolingDown)];
    const job = coordinator.pickCoordinatorJob(agents(), null, services.settings.roles.plan, { held, tier: 'fast', preferFast: true });
    return job && !held.includes(job.provider) ? job : null;
  }
  const standInWords = from => providers.provider(from.provider).name + ' 这次没能回答（' + from.why + '），由 ';

  function secretOf(id) {
    return providers.provider(id).method === 'apikey' ? services.secrets.get(id) : null;
  }

  return { nearlyOut, dispatchShadow, agents, planningRole, teamGaps, quickAnswer, critic, runAI, secretOf, workPool,
    connectedAgents, coolingDown, loginRestored, workload, activeOfficeSteps, writerTiers, workEffortFor, withRoleCopies,
    agentsShown, offeredRoles, libraryShelfNow, checkDispatch, dispatchWords, coordinatorJobFor, replyWithRelay,
    lightMode, roleProvider, reusePackages, requestRuns, standInWords, serverless, quickFloorJob, whoWords,
    publicLesson };
}
module.exports = { create };
