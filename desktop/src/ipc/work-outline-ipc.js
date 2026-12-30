'use strict';
function register(services) {
  const directUse = require('../direct-use');
  const pinnedOn = (...jobs) => jobs.filter(r => services.settings.pinnedRoles[r]).map(r => services.settings.roles[r]);
  const { handle, projectInfo, requireBackend, planning, expertTastes, send, appState, tuningOf, coordinator, agents,
    listProjectFilesShallow, attachmentsMod, tellPhone, planningReview, connectedAgents, writerTiers, workEffortFor,
    providers, withRoleCopies, planningProgress, critic, agentsShown, reviewRunner, runAI, secretOf, planningRole,
    offeredRoles, noteWishes, libraryShelfNow, libraryShelf, dispatchPolicy, ideaActions, path, feasibleJob,
    liveQuota, quota, costs, fairShare, workload, coolingDown, dispatchShadow, askHabit, goAhead, askDialog,
    PermitStore, noteQuotaStart, stayAwake, checkDispatch, dispatchWords, nextDiff, trackRecord, githubOf,
    attachReports, fs, launch, app, workKey, openerOf, Workspace, PERMIT_KINDS, stopPressed, decisionCards, ready,
    dialog, NOTES_FOLDER_WORDS, notesStart, importVerifiedLessons, notesTitles, syncNotes } = services;

  handle('requests:list', async () => {
    const project = projectInfo();
    if (!project) return [];
    const items = await requireBackend().request('request.list', { folder: project.folder, all: true });
    return items.filter(item => !services.building?.floors.data.projects[project.folder]?.retired?.includes(item.id)).map(item => ({ ...item,
      text: item.text + services.projectStore.supplementContext(project.folder, item.id), planning: planning.has(item.id), pr: services.prState(item.id) }));
  });

  const floorFor = (folder, request) => services.building.floors.floorOf(folder, request)?.id || 'f-default';
  const modeFor = (folder, request) => services.projectStore.professionalMode(folder, floorFor(folder, request));
  const teamRules = () => services.habitStore.rules.filter(text => /必须|一律|底线/.test(text) || expertTastes.PRINCIPLE.test(text) || !expertTastes.preference(text));

  function offerProfessional(folder, floor, words) {
    if (!services.projectStore.offerProfessional(folder, floor || 'f-default', words)) return;
    send('coordinator:changed', { folder });
  }
  handle('professional:set', async (expectedFolder, floor, value) => {
    const folder = projectInfo()?.folder;
    if (!folder || folder !== expectedFolder) throw new Error('项目已切换，请重新打开设置');
    if (floor !== null && floor !== 'f-default' && !services.building.floors.floor(folder, floor)) throw new Error('楼层已变化');
    services.projectStore.setProfessional(folder, value, floor);
    return appState();
  });
  handle('requests:submit', async (text, images, floor = null) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    if (typeof text !== 'string') throw new Error('请先写下你想做什么');
    if (floor !== null && typeof floor !== 'string') throw new Error('refused');
    offerProfessional(project.folder, floor, text);
    return submitRequest(project.folder, text, images, floor, text, null, 'auto');
  });

  // 小改动快车道 without a click: only for a plain build request in a project that already has files, outside 专业模式, with two AIs
  // connected (one writes, another checks). lane: 'auto' (the words alone decide, no AI), 'fast' or 'plan' (what the coordinator
  // judged; its "fast" still has to pass coordinator.fastAllowed). Anything else, or any doubt, keeps the full planning.
  function laneFor(folder, item, text, lane) {
    if (!lane || lane === 'plan' || tuningOf(item.id)?.planOnly) return 'plan';
    const pilot = services.settings.devTools === true;
    const small = lane === 'fast'
      ? (pilot ? coordinator.mediumAllowed(text) : coordinator.fastAllowed(text))
      : (pilot ? coordinator.mediumChange(text) : coordinator.smallChange(text));
    if (!small || (item.place && item.place.template !== 'build') || modeFor(folder, item.id)) return 'plan';
    const list = agents(pinnedOn('write', 'review'));
    if (list.length < 2 || coordinator.namedEmployee(text, list) || !listProjectFilesShallow(folder, 5).length) return 'plan';
    return 'fast';
  }

  // floor: the floor the user typed it on (or null: it goes on the ground floor, or on a research floor when it reads like an
  // experiment); item.place says where it went. kind: the kind of floor the coordinator's AI judged it needs (request-split.js);
  // it wins over the keywords, and the building gets that floor when it has none.
  async function submitRequest(folder, text, images, floor = null, words = text, sourceMessage = null, lane = null, kind = null) {
    services.building.checkFloor(folder,floor);
    if (images != null) attachmentsMod.validateAttachments(images);
    const item = sourceMessage
      ? (await requireBackend().request('request.submit_suggestions', { folder, message_id: sourceMessage, suggestions: [{ index: 0, text }] }))[0]
      : await requireBackend().request('request.submit', { folder, text });
    if (Array.isArray(images) && images.length && services.attachments) {
      try { services.attachments.save(item.id, images); } catch (error) {
        if (error instanceof attachmentsMod.AttachmentError) throw new Error(error.message);
        throw error;
      }
    }
    if (sourceMessage) services.attachments?.attachFrom(sourceMessage, item.id);
    const placed = sourceMessage && services.building.floors.floorOf(folder, item.id);
    try { item.place = placed ? { floor: placed.id, template: placed.template, auto: !floor } : await services.building.placed(folder, item, floor, words, kind); } catch (error) {
      if (floor) throw error;
      item.place = { floor: null, template: 'build', auto: false };
    }
    services.projectStore.setLeadPilot(folder, item.id, services.settings.devTools === true);
    if (!(Array.isArray(images) && images.length) && laneFor(folder, item, words, lane) === 'fast') {
      services.projectStore.setFastLane(folder, item.id);
      item.lane = 'fast';
    }
    services.memory.noteRequest(text);
    tellPhone('requests', item.id);
    return item;
  }

  handle('attachments:list', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return services.attachments ? services.attachments.list(request) : [];
  });
  handle('attachments:add', async (request, images) => {
    if (typeof request !== 'string' || !Array.isArray(images)) throw new Error('refused');
    try { return services.attachments.save(request, images); } catch (error) {
      if (error instanceof attachmentsMod.AttachmentError) throw new Error(error.message);
      throw error;
    }
  });
  handle('attachments:remove', async (request, id) => {
    if (typeof request !== 'string' || typeof id !== 'string') throw new Error('refused');
    return services.attachments ? services.attachments.remove(request, id) : [];
  });

  handle('status:get', async () => requireBackend().request('status'));

  // ---- planning (docs/desktop-planning-design.md) ---------------------------------------------------------------------------
  const backendCall = (method, params) => {
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    return requireBackend().request(method, { folder: project.folder, ...params });
  };
  const callIn = (folder, method, params) => requireBackend().request(method, { ...params, folder });

  async function outlineFor(folder, request) {
    const state = await callIn(folder, 'outline.state', { request });
    const pro = modeFor(folder, request);
    if (state.latest?.outline.professional && !state.approval && !pro && !state.latest.outline.review?.items.some(planningReview.pending)) {
      const { professional, ...outline } = state.latest.outline;
      await callIn(folder, 'outline.edit', { request, outline, version: state.latest.version, leave_professional: true });
      return { ...(await callIn(folder, 'outline.state', { request })), professionalMode: false };
    }
    return { ...state, invitation: services.projectStore.projects[folder]?.professional.pending === true, professionalMode: state.approval ? Boolean(state.latest?.outline.professional) : pro };
  }
  // 大纲页的转轮 (outline-dials.js): which AI does each stage, and what turning one changes
  const outlineDials = require('../outline-dials');
  const dialsOf = async (state, folder, request) => {
    if ((services.building.floors.floorOf(folder, request)?.template || 'build') !== 'build') return null;
    const work = state.approval ? await callIn(folder, 'work.state', { request }) : null;
    let plan = null;
    try { plan = services.building.offices.peek('algorithm'); } catch { /* nobody can plan now: the drum has nothing to recommend */ }
    return outlineDials.view(state, { agents: connectedAgents(), entry: tuningOf(request), work, plan: plan && { provider: plan.provider, model: plan.model ?? null },
      tiers: services.settings.pinnedRoles.write ? {} : writerTiers(), effortOf: workEffortFor, table: services.modelChoices?.table(),
      presetOf: id => (providers.MODELS[id] ? providers.modelFor(id, 'normal') : null) });
  };
  const editFrom = (folder, request, outline, version) => callIn(folder, 'outline.edit', { request, outline: withRoleCopies(outline, folder), version,
    difficulty_limits: services.settings.difficultyLimits, tiers: services.settings.pinnedRoles.write ? {} : writerTiers() });
  outlineDials.register({ handle, folder: () => projectInfo().folder, state: outlineFor, edit: editFrom, look: dialsOf,
    entry: tuningOf, tune: (request, patch) => services.tuningStore.set(request, patch),
    record: change => { try { services.modelChoices?.record(change); } catch { /* only a preference */ } } });
  handle('outline:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const folder = projectInfo().folder;
    const state = await outlineFor(folder, request);
    const plan = services.settings.roles.plan;
    const planner = plan;
    const progress = planningProgress.snapshot(folder, request);
    const critics = [...planning.keys()].filter(k => planning.get(k).folder === folder && k.startsWith(request + '\u0000')).map(k => k.split('\u0000')[1]);
    return { ...state, running: Boolean(progress), progress, critics, planner, reviewer: plan ? critic(plan) : null,
      agents: agentsShown(), attachments: services.attachments ? services.attachments.list(request) : [], dials: await dialsOf(state, folder, request),
      moved: services.track.why(request, state.latest?.outline),
      lane: services.projectStore.fastLane(folder, request) ? 'fast' : 'plan' };
  });

  async function reviewOutline(folder, request, job, output, context, signal, progress, area = null) {
    const plannerId=job.provider;
    const proposal = await callIn(folder, 'outline.review_input', { request, output });
    const seat = services.building.offices.panel(job,folder);
    const apply = (plan, change) => {
      if (area && !(change?.path?.[0] === 'modules' && ['tech','parts'].includes(change.path[2]))) {
        throw new Error('这条点评不属于当前细化的模块');
      }
      return planningReview.amendOutline(plan, change);
    };
    const result = await planningReview.convene({ planner:plannerId, ...seat, proposal, context, outline:true, arbitrate:services.settings.autopilot,
      onRepair: fixed => services.flowStats?.repaired(request, 'plan', fixed),
      validate: plan => Array.isArray(plan?.modules) && plan.modules.length > 0, apply,
      run: reviewRunner(runAI, progress, plannerId, provider => ({
        folder, signal, secret:secretOf(provider), model:provider===plannerId ? job.model : providers.modelFor(provider,'hard'),
        library:false, activity:{folder,request,step:'review',name:area ? '拆模块会审' : '大纲会审'}, purpose:area ? '拆模块会审' : '大纲会审',
      })),
    });
    return {output:'<<<OUTLINE_JSON\n' + JSON.stringify(result.proposal) + '\nOUTLINE_JSON>>>',
      panel:{review:result.review, changes:result.changes,
        ...(services.settings.critics.includes(result.review.critic) && !services.settings.autopilot ? {suggestions:result.suggestions} : {})}};
  }

  // Refine each area under its own lock. The project planner and an independent critic
  // settle its design before applying just those modules to the newest outline.
  async function refineArea(request, area, folder = projectInfo()?.folder) {
    if (typeof area !== 'string' || !area || area.length > 20) throw new Error('refused');
    if (planning.has(request)) throw new Error('这条需求正在规划中，请稍等');
    const key = request + '\u0000refine:' + area;
    if (planning.has(key)) throw new Error('「' + area + '」正在细化，请稍等');
    const controller = new AbortController();
    controller.folder = folder;
    controller.args = { kind: 'refine', who: area };
    planning.set(key, controller);
    const progress = planningProgress.begin(folder, request, key, 'refine');
    try {
      const state = await callIn(folder, 'outline.state', { request });
      const outline = state?.latest?.outline;
      const part = outline?.scale?.areas.find(a => a.name === area);
      const first = part && outline.modules.find(m => m.folder === part.folders[0]);
      if (!first?.dispatch) throw new Error('这部分还没分配由谁来写');
      const ask = await callIn(folder, 'outline.prompt', { request, kind: 'refine', area });
      const {job,result} = await services.building.offices.withLead('algorithm', job=>runAI(job.provider, ask.prompt, {
        folder, flowRequest: request, purpose: '细化大纲 · ' + area, secret: secretOf(job.provider), signal: controller.signal, model: job.model,
        stageRefs: dir => services.attachments ? services.attachments.stageInto(request, dir) : '',
        onProgress: progress.stage('refine', job.provider),
      }));
      const reviewed = await reviewOutline(folder, request, job, result.tail, '本次细化分区：' + area + '\n' + JSON.stringify({goal:outline.goal, contracts:outline.contracts, area:part}), controller.signal, progress, area);
      progress.stage('store');
      return await callIn(folder, 'outline.store', { request, kind: 'refine', area, provider: job.provider, ...reviewed });
    } finally {
      planning.delete(key);
      progress.finish();
    }
  }

  // Planning runs one at a time per request; second opinions ("挑毛病") can be asked of several AIs at once, each under its own key.
  async function runOutline(request, kind, note, who, folder, decisions, userWords = note) {
    if (typeof request !== 'string' || !['draft', 'revise', 'critique', 'refine'].includes(kind)) throw new Error('refused');
    if (kind === 'refine') return refineArea(request, who, folder || projectInfo()?.folder);
    const busy = planning.has(request) || [...planning.keys()].some(k => k.startsWith(request + '\u0000'));
    if (kind !== 'critique' && busy) throw new Error('这条需求正在规划中，请稍等');
    if (kind === 'critique' && planning.has(request)) throw new Error('这条需求正在规划中，请稍等');
    if (kind === 'critique' && who !== undefined && who !== null && !connectedAgents().some(a => a.id === who)) throw new Error('这个 AI 还没连接');
    const planRole = kind === 'critique' ? null : planningRole(folder);
    const leadership=services.building.offices.job('algorithm');
    const planId=leadership.provider;
    const id = kind === 'critique' ? (who || critic(planId)) : planId;
    const key = kind === 'critique' ? request + '\u0000' + id : request;
    if (planning.has(key)) throw new Error(providers.provider(id).name + ' 正在挑毛病，请稍等');
    let named = null;
    const lists = { agents: agents(), candidates: [], roles: offeredRoles(folder), rules: teamRules() };
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    lists.professional = modeFor(project.folder, request);
    if (lists.professional && decisions && kind === 'draft') lists.decisions = decisions;
    if (kind === 'revise' && userWords !== null && typeof note === 'string') noteWishes(note, request);
    if (!lists.agents.length) throw new Error('请先在“AI 助手”里连接至少一个 AI');
    const controller = new AbortController();
    controller.folder = project.folder;
    controller.args = { kind, note, who, decisions, userWords };   // written again as asked after 「停下」 and 「继续」
    planning.set(key, controller);   // taken before the preparation, so a second click cannot start a second planner
    const progress = planningProgress.begin(project.folder, request, key, kind);
    try {
      if (kind === 'critique') {
        const latest = await callIn(project.folder, 'outline.state', {request});
        // Older desktop clients automatically request a critique after a draft. This version already had its one hearing.
        if (latest.latest?.outline.review) return latest.critiques.find(opinion => opinion.provider === id) || {suggestions:[]};
        if (latest.latest?.author === 'ai' && latest.latest.provider === id) throw new Error('请让另一家 AI 点评这份大纲');
      }
      const item = await callIn(project.folder, 'request.get', { request });
      const query = [userWords, item.text].filter(Boolean).join(' ');
      const preferences = kind === 'draft' || kind === 'revise'
        ? services.memory.forPlanning(project.folder, services.projectStore.planningLines(project.folder, 7, query), { scopedTastes: true, query }) : [];
      const floor = services.building.floors.floorOf(project.folder, request);
      const before = kind === 'draft' ? null : (await callIn(project.folder, 'outline.state', { request })).latest?.outline;
      named = directUse.of({ agents: connectedAgents(), words: [item.text, kind === 'revise' ? userWords : ''], pinned: services.settings.pinnedRoles, jobs: services.settings.roles,
        roles: lists.roles, before });
      if (named) lists.agents = agents(named.ids);
      await services.building.manager.prepareTaste(project.folder, item, floor);
      if (kind === 'revise' && typeof userWords === 'string' && userWords) await services.building.manager.prepareTaste(project.folder, item, floor, userWords, true);
      let shelf = null;
      if (kind !== 'critique') {
        shelf = await libraryShelfNow().catch(() => null);
        if (shelf) Object.assign(lists, libraryShelf.forPlanner(shelf));
      }
      const ask = await callIn(project.folder, 'outline.prompt', { request, kind, note: typeof note === 'string' ? note : '', ...lists,
        ...(preferences.length ? { preferences } : {}), ...(kind === 'draft' || kind === 'revise' ? { policy: dispatchPolicy() } : {}) });
      if(kind==='draft'||kind==='revise') {await services.building.takeover.preview(project.folder); ask.prompt+=services.building.takeover.context(project.folder,'build');}
      ask.prompt += services.building.experts.prompt(project.folder, request, floor?.template || 'build', [floor?.goal, item.text].filter(Boolean).join(' '));
      ask.prompt += services.projectStore.supplementContext(project.folder, request, { forAI: true });
      ask.prompt += ideaActions.plannerNotes(services.building.experts,project.folder,request,planRole);
      if (controller.signal.aborted) throw new Error('已取消');
      let usedJob, result;
      const activity = { folder: project.folder, request, step: kind, name: kind === 'critique' ? '审查大纲' : '拟定大纲' };
      const stageForPlan = dir => {
        if (shelf) { try { services.libraryTexts.stage(dir, libraryShelf.DIR, shelf); } catch { /* the names in the prompt are enough to pick from */ } }
        return services.attachments ? services.attachments.stageInto(request, dir) : '';
      };
      const run = (job, prompt = ask.prompt) => runAI(job.provider, prompt, {
        library: false,   // it has its own shelf (stageForPlan)
        activity, stage: kind === 'critique' ? 'check' : 'plan',   // /effort 规划 (request-tuning.js)
        secret:secretOf(job.provider),signal:controller.signal,model:job.model,
        purpose:path.basename(project.folder)+' · '+(kind==='critique'?'审查大纲':'拟定大纲')+' · '+request,stageRefs:stageForPlan,
        onProgress: progress.stage(kind === 'critique' ? 'critique' : 'draft', job.provider),
      });
      if(kind==='critique') {
        usedJob={provider:id,model:providers.modelFor(id,'hard')};
        result=await run(usedJob);
      } else {
        ({job:usedJob,result}=await services.building.offices.withLead('algorithm', job => run(job), leadership));
        if (result.actualProvider && result.actualProvider !== usedJob.provider) usedJob = { ...usedJob, provider: result.actualProvider, model: result.actualModel ?? null };
      }
      const usedId=usedJob.provider;
      let moves = [], habits = [];   // what the records moved, and the person's habits they speak against (track-record.js)
      const scoreFor = async output => {
        moves = []; habits = [];
        if (kind !== 'draft' && kind !== 'revise') return;
        try {
          const specified = coordinator.namedEmployee(item.text, lists.agents) ||
            (kind === 'revise' && coordinator.namedEmployee(userWords, lists.agents));
          // 难度打分公式: the level decides the writer's model, unless the user named who writes
          const tiers = specified || services.settings.pinnedRoles.write ? {} : writerTiers();
          Object.assign(lists, { tiers, difficulty_limits: services.settings.difficultyLimits });
          const { modules } = await callIn(project.folder, 'outline.review_input', {
            request, output, score_for: kind, professional: lists.professional, roles: lists.roles, tiers, difficulty_limits: lists.difficulty_limits,
          });
          const all = lists.agents.flatMap(a => a.models.map(m => ({provider:a.id, model:m.model}))).filter(job=>feasibleJob(job));
          const choices = providers.standing(all.map(job => ({ ...job, id: job.provider }))).map(({ id: _, ...job }) => job);
          const quotas = liveQuota.forRouting(quota.LIVE);
          lists.scores = modules.map(m => costs.recommend(m, choices, services.scorecard?.cells, services.settings.dispatchMode,
            specified || (kind === 'revise' && !m.fixed_dispatch) ? {write:true,review:true} : services.settings.pinnedRoles, { quotas, tiers }));
          // the user's own earlier changes on this kind of task (model-choices.js) move a module to the AI they point to
          const kept = new Set();   // the person's habit speaks for this one: not shared out below
          if (services.modelChoices && !specified && kind === 'draft') modules.forEach((m, i) => {
            const sc = lists.scores[i];
            for (const role of ['write', 'review']) {
              if (services.settings.pinnedRoles[role] || (m.fixed_dispatch?.includes(role) ?? m.roles?.[role])) continue;
              const current = sc[role] || m.dispatch?.[role];
              const other = (sc[role === 'write' ? 'review' : 'write'] || m.dispatch?.[role === 'write' ? 'review' : 'write'])?.provider;
              const want = services.modelChoices.steer(role, sc.kind, current, choices, lists.agents.length > 1 ? other : null);
              if (!want || services.leftHabit(role, sc.kind, want.provider)) continue;
              kept.add(i + role);
              if (sc.moves?.[role]) {   // the person's habit goes first; much worse here: asked about once
                habits.push({ role, kind: sc.kind, difficulty: sc.difficulty, habit: want, better: sc.moves[role].to });
                delete sc.moves[role];
              }
              sc[role] = role === 'write' && tiers[want.provider]?.[sc.difficulty] !== undefined ? { ...want, model: tiers[want.provider][sc.difficulty] } : want;
            }
          });
          named?.keep(modules, lists.scores, { agents: lists.agents, tiers });
          // 按剩余额度轮流分: what no record, habit or choice speaks for goes to whoever is freer
          const even = !specified && kind === 'draft' ? fairShare.modules(modules, lists.scores, { choices, tiers, quotas, work: workload() || {},
            available: lists.agents.filter(a => !coolingDown(a.id)).map(a => a.id),
            free: (i, role) => !services.settings.pinnedRoles[role] && !kept.has(i + role) && !lists.scores[i].moves?.[role]
              && !(modules[i].fixed_dispatch?.includes(role) ?? modules[i].roles?.[role]) }) : [];
          modules.forEach((m, i) => outlineDials.follow(lists.scores[i], m, tuningOf(request), all));   // the AI turned to for the whole stage
          // only what is still where the records put it: the person's own choice for the stage goes first, and is not asked about
          const still = (sc, role, job) => sc[role]?.provider === job.provider && (sc[role].model ?? null) === (job.model ?? null);
          moves = lists.scores.flatMap((sc, i) => Object.entries(sc.moves || {}).filter(([role, move]) => still(sc, role, move.to))
            .map(([role, move]) => ({ ...move, role, folder: modules[i].folder })));
          moves.push(...even.filter(move => still(lists.scores[modules.findIndex(m => m.folder === move.folder)] || {}, move.role, move.to)));
          if (tuningOf(request)?.follow) habits = habits.filter(h => !tuningOf(request).follow[h.role]);
          // shadow view of each module's writer, with the other modules as the work lined up after it
          const lined = lists.scores.map((sc, i) => ({ name: modules[i].name, ...(sc.write || modules[i].dispatch?.write || {}), mode: 'write' }))
            .filter(q => q.provider);
          lists.scores.forEach((sc, i) => sc.write && dispatchShadow('outline', sc.write, choices.map(c => ({ ...c, mode: 'write' })),
            { queue: lined.filter((_, j) => j > i), task: { kind: sc.kind, difficulty: sc.difficulty, role: 'write' } }));
        } catch { delete lists.scores; /* the planning ledger still validates the original output */ }
      };
      // 检查按难度: an outline of one or two simple modules is not argued over by two AIs first; each module is still checked by another
      // AI once written. The person's own critics and the professional mode keep the hearing.
      const simpleOutline = async output => {
        if (lists.professional || services.settings.critics.length) return false;
        const { modules } = await itsFault(callIn(project.folder, 'outline.review_input', { request, output, score_for: kind, professional: false,
          roles: lists.roles, tiers: {}, difficulty_limits: services.settings.difficultyLimits }));
        return modules.length <= 2 && modules.every(m => m.difficulty === 'light');
      };
      // what the outline itself has wrong, as against the plan having moved on meanwhile (approved, changed) or an AI that could not answer
      const itsFault = work => work.catch(error => {
        if (!/已经确认|刚有变化|还没有大纲|关键分歧|不支持的操作|已变化|当前细化|后台程序|请求格式不对/.test(error.message)) error.outlineWrong = true;
        throw error;
      });
      const storeOutline = async output => {
        if (kind !== 'critique') await itsFault(callIn(project.folder, 'outline.review_input', { request, output }));
        if (kind !== 'critique' && lists.professional !== modeFor(project.folder, request)) throw new Error('规划期间专业模式设置已变化，请重新规划');
        const reviewed = kind === 'critique' || await simpleOutline(output) ? {output}
          : await reviewOutline(project.folder, request, usedJob, output, item.text, controller.signal, progress);
        await scoreFor(reviewed.output);
        progress.stage('store', null, kind === 'critique' ? '保存大纲点评' : undefined);
        const was = tuningOf(request)?.parts ? (await callIn(project.folder, 'outline.state', { request })).latest?.outline : null;
        const saved = await itsFault(callIn(project.folder,'outline.store',{request,kind,provider:usedId,...reviewed,version:ask.version,...lists}));
        // what was said for one module follows it to its new place in the rewritten outline
        if (was && kind !== 'critique') {
          const now = (await callIn(project.folder, 'outline.state', { request })).latest?.outline;
          for (const patch of outlineDials.renumber(tuningOf(request), was, now)) services.tuningStore.set(request, patch);
        }
        return saved;
      };
      let stored;
      try { stored = await storeOutline(result.tail); }
      catch (error) {
        // anything wrong with the outline itself is put right once by the AI that wrote it, before the person hears of it
        if (!error.outlineWrong || controller.signal.aborted) throw error;
        const repair = await run(usedJob, ask.prompt + '\n上次的回答需要改一处：' + error.message + '。只改这一处，其余照旧，完整交回。\n' + result.tail);
        stored = await storeOutline(repair.tail);
      }
      services.track.moved(request, moves);
      askHabit(habits).catch(() => {});
      if (services.notifier) {
        services.notifier.tell(kind === 'critique' ? 'critique' : (services.settings.autopilot ? 'outline_ready' : 'outline'),
          { folder: project ? project.folder : null, request, quiet: services.settings.autopilot });
      }
      if (kind !== 'critique') services.troubles?.outlineDone(request);
      return usedId !== id ? { ...stored, switchedFrom: id, switchedTo: usedId } : stored;
    } catch (error) {
      if (kind !== 'critique' && !controller.signal.aborted)
        services.troubles?.outline({ folder: project.folder, request, provider: id, error, kind, note: typeof note === 'string' ? note : null, who, decisions, userWords });
      throw error;
    } finally {
      planning.delete(key);
      progress.finish();
    }
  }
  handle('outline:run', (request, kind, note, who, decisions, userWords) => goAhead(request) || runOutline(request, kind, note, who, null, decisions, userWords));

  // 小改动快车道 (Warp-style adaptive ceremony): skips heavyweight multi-module planning while keeping full sandbox isolation,
  // zero-token preflight checks, cross-AI review, native confirmation, and rollback.
  handle('outline:fast', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const item = await backendCall('request.get', { request });
    const list = agents(pinnedOn('write', 'review'));
    // A saved fast lane or the manual shortcut must respect complex work and the user's named team too.
    const allowed = services.settings.devTools === true ? coordinator.mediumAllowed(item.text, list) : coordinator.fastAllowed(item.text, list);
    if (modeFor(projectInfo().folder, request) || !allowed) {
      await runOutline(request, 'draft');
      return { approved: false };
    }
    if (!list.length) throw new Error('请先在“AI 助手”里连接至少一个 AI');
    const pick = id => list.find(a => a.id === id) || null;
    const writerAgent = pick(services.settings.roles.write) || providers.RANKING.write.map(pick).find(Boolean) || list[0];
    const reviewerAgent = (pick(services.settings.roles.review) && services.settings.roles.review !== writerAgent.id ? pick(services.settings.roles.review) : null)
      || providers.RANKING.review.map(pick).find(a => a && a.id !== writerAgent.id)
      || list.find(a => a.id !== writerAgent.id);
    if (!reviewerAgent) throw new Error('小改动也要由另一家 AI 检查，请在“AI 助手”里再连一家');
    const levels = costs.fastLevels(services.settings.dispatchMode);   // cheap ones do, expensive ones check (均衡)
    const fastJob = (a, level) => ({ provider: a.id,
      model: a.id === 'openai-compat' ? a.models[0].model : providers.modelFor(a.id, level) });
    const writeJob = fastJob(writerAgent, levels.write);
    const reviewJob = fastJob(reviewerAgent, levels.review);
    const fast={name:'快速改动',what:item.text,difficulty:'normal',dispatch:{write:writeJob,review:reviewJob}};
    const choices = level => list.map(a => fastJob(a, level)).filter(job => feasibleJob(job));
    const pin=services.settings.pinnedRoles;
    const quotas = liveQuota.forRouting(quota.LIVE);
    const write=costs.recommend(fast,choices(levels.write),services.scorecard?.cells,services.settings.dispatchMode,{...pin,review:true},{ quotas }).write || writeJob;
    fast.dispatch.write=write;
    const review=costs.recommend(fast,choices(levels.review),services.scorecard?.cells,services.settings.dispatchMode,{...pin,write:true},{ quotas }).review || reviewJob;
    dispatchShadow('fast', write, choices(levels.write).map(j => ({ ...j, mode: 'write' })), { queue: [{ name: '检查这次改动', ...review, mode: 'review' }], task: { role: 'write', level: levels.write } });
    await backendCall('outline.fast', { request, agents:list, write, review, score_kind:costs.classify(fast.name,fast.what), rules:teamRules() });
    return approveWith(request, async ({ folder, message, detail, covering }) => {
      if (covering) return covering;
      return askScope(folder, request, '小改动快车道：直接开工？', detail);
    });
  });

  handle('outline:cancel', async request => {
    const keys = [...planning.keys()].filter(k => k === request || k.startsWith(request + '\u0000'));
    for (const k of keys) planning.get(k).abort();
    return keys.length > 0;
  });

  handle('outline:edit', async (request, outline, version) => {
    if (typeof request !== 'string' || !outline || typeof outline !== 'object') throw new Error('refused');
    const before = services.modelChoices ? await backendCall('outline.state', { request }).then(s => s?.latest?.outline || null).catch(() => null) : null;
    const saved = await editFrom(projectInfo().folder, request, outline, version);
    // the person moved a module to another AI: that weighs on who gets this kind of task next time (model-choices.js)
    for (const change of require('../model-choices').outlineChanges(before, outline)) {
      try { services.modelChoices.record(change); } catch { /* only a preference */ }
    }
    return saved;
  });

  // The start approval. A card above the chat box (chat-ask.js; native dialog until the page is ready): the page's script cannot
  // answer it, only a real click there, so only the person at the computer can confirm. The person picks
  // how far the approval reaches (permits.js): within it, continuing asks nothing; red lines are still asked every time.
  const START_RULES = '没有前置的模块同时开工，有前置的等前置做完后自动接上；每个模块按大纲里的标准验收，由上面写的 AI 和模型来做，确认后不变。\n'
    + '做的过程中发现大纲漏了一块，会自己补上再告诉你；明显多花额度或会改变目标时先问你。\n'
    + '它们在软件自己的工作副本里做，不直接改你的项目文件夹；全部做完后，放进你的项目文件夹前会再问你。\n'
    + '随时可以点“停下”；关掉软件时会先问你：现在就关，还是做完这一步再关。';
  const SCOPE_BUTTONS = ['开工（这个项目 7 天内不再问）', '开工（这条需求做完为止）', '开工（先做 2 小时）', '先不了'];
  const SCOPE_KINDS = ['project', 'request', 'hours'];
  const REQUEST_SCOPE_WORDS = '从现在到这条需求的所有模块完成，软件不再问你“要不要继续”，关掉软件再打开也会接着做。\n'
    + '只管这一条需求、这一版大纲；大纲改了会重新问你。做完后这个批准自动结束。\n'
    + '删除文件、写到项目以外、联网付费、碰账号和密钥，仍然每次单独问你。\n'
    + '随时可以点“停下”，或在“授权记录”里撤销。';

  // Ask for an approval and its scope. Returns the new permit, or null when the person said no.
  async function askScope(folder, request, message, detail) {
    for (;;) {
      const answer = await askDialog.showMessageBox(services.window, {
        type: 'question', buttons: SCOPE_BUTTONS, defaultId: 0, cancelId: 3, noLink: true, message,
        detail: detail + '\n\n批准范围：“这个项目 7 天内”这 7 天里这个项目的需求继续做、新需求确认大纲后直接开工，都不再多问；'
          + '“这条需求做完为止”只管这一条；“先做 2 小时”和以前一样，到时再问。',
      });
      if (answer.response === 3) return null;
      const kind = SCOPE_KINDS[answer.response];
      if (kind === 'request') {
        const sure = await askDialog.showMessageBox(services.window, {
          type: 'info', buttons: ['明白了，开工', '换一个范围'], defaultId: 0, cancelId: 1, noLink: true,
          message: '“这条需求做完为止”管什么', detail: REQUEST_SCOPE_WORDS,
        });
        if (sure.response !== 0) continue;
      }
      return services.permits.grant(kind, folder, request);
    }
  }

  services.askAgainScope = (folder, request) => askScope(folder, request, '这次批准的时间到了，要继续做吗？', START_RULES);

  // A grant in the work ledger under the permit (the ledger keeps its own time limit for it).
  const startUnder = (folder, request, permit) => callIn(folder, 'work.start', {
    request, ...PermitStore.ledger(permit),
    ...(services.settings && services.settings.autopilot ? { defer_person: true } : {}),
    go_ahead: true,   // 决定卡片: an acceptance that can be undone and has a clear recommendation goes on as recommended
  });

  async function begin(folder, request, permit) {
    goAhead(request);
    // a project on GitHub starts from GitHub's newest version (only a plain fast-forward; the user's own changes are never touched)
    if (services.github.link(folder) && !services.worker.workspace(request).exists()) await services.github.sync(folder).catch(() => null);
    await startUnder(folder, request, permit);
    await services.aligner.begun(folder, request).catch(() => {});   // what changed in the project since its outline was made
    noteQuotaStart(request);
    await Promise.race([services.quotaPlan.refresh(), new Promise(done => setTimeout(done, 3000))]);   // who will run out before it is done; never holds the start up
    services.worker.begin(folder, request);
    stayAwake();
  }

  // Confirming an outline starts its work. decide({ folder, message, detail, covering }) returns the approval to start under, or null:
  // at the computer, its native dialogs; from the phone, the scope picked there (docs/mobile.md). version: the version the phone
  // showed, which must still be the latest.
  async function approveWith(request, decide, version, folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await outlineFor(project.folder, request);
    if (state.professionalMode && !state.latest?.outline.professional) throw new Error('请先让 AI 补齐四项专业约束，再确认大纲');
    if (!state.latest) throw new Error('还没有大纲');
    if (version !== undefined && version !== state.latest.version) throw new Error('大纲刚改过，请先看一眼新的这一版');
    if (state.approval) throw new Error('这一版大纲已经确认过了');
    if (state.latest.outline.review?.items.some(planningReview.pending)) throw new Error('这版大纲有关键分歧，请先选定方向');
    checkDispatch(state.latest.outline);   // every module handed out to a connected AI before anything is confirmed
    if (services.worker.busy(request)) throw new Error('这条需求正在做');
    const message = '按第 ' + state.latest.version + ' 版大纲开工？';
    const detail = '确认后这一版大纲就定下来了，之后的开发和验收都按它来。\n\n' + dispatchWords(state.latest.outline, request) + '\n\n' + START_RULES;
    const permit = await decide({ folder: project.folder, message, detail, covering: services.permits.covering(project.folder, request) });
    if (!permit) return { approved: false };
    if (modeFor(project.folder, request) !== state.professionalMode) throw new Error('项目设置已变化，请重新看一眼大纲');
    const approval = await callIn(project.folder, 'outline.approve', { request, version: state.latest.version, digest: state.latest.digest });
    services.memory.noteAnswers(state.latest.outline.questions);
    await begin(project.folder, request, permit);
    return { approved: true, approval };
  }

  // 全交给 AI: a polished outline starts by itself, but only inside an approval the person already gave for this project (its 7 days).
  // Without one nothing starts: the outline waits for 开工 like at the other levels, and that question offers the 7 days.
  handle('outline:auto-start', async request => {
    if (services.settings.handsOff !== 'full' || modeFor(projectInfo().folder, request)) return { approved: false };
    if (tuningOf(request)?.planOnly) return { approved: false };   // /plan: the outline waits for 开工 even here
    return approveWith(request, async ({ covering }) => covering || null);
  });

  handle('outline:approve', async (request, version) => approveWith(request, async ({ folder, message, detail, covering }) => {
    if (covering) {   // the project's 7 days: the outline is still confirmed by the person, with no second question about starting
      const answer = await askDialog.showMessageBox(services.window, {
        type: 'question', buttons: ['确认，按这一版开工', '再看看'], defaultId: 1, cancelId: 1, noLink: true, message,
        detail: detail + '\n\n这个项目在“这个项目 7 天内”的批准范围里，确认后直接开工。',
      });
      return answer.response === 0 ? covering : null;
    }
    return askScope(folder, request, message, detail);
  }, version));

  // ---- the work (docs/desktop-planning-design.md steps 5-6; super_agent/local_work.py) ----------------------------------------
  async function reportDiff(folder, request, part, index, revision, offset) {
    if (!Number.isSafeInteger(index) || index < 0 || !folder) throw new Error('找不到这份汇报');
    if (part === 'round') {
      const state = services.building.research.get(request);
      const round = state?.folder === folder && state.rounds.find(r => r.n === index);
      if (!round?.professional) throw new Error('这个项目里找不到这轮汇报');
      return nextDiff(services.building.research.workspaceFor(request), { base: round.professionalBase, commits: [round.change.commit] }, revision, offset);
    }
    if (part !== 'module') throw new Error('找不到这份汇报');
    const state = await callIn(folder, 'work.state', { request });
    return nextDiff(services.worker.workspace(request), state?.modules[index]?.professional, revision, offset);
  }
  handle('professional:diff', (request, part, index, revision, offset) => reportDiff(projectInfo()?.folder, request, part, index, revision, offset));
  handle('work:state', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    await services.worker.recover(request, projectInfo()?.folder || null);
    const live = services.worker.current(request);
    const state = await backendCall('work.state', { request });
    if (!state) return null;
    const folder = projectInfo()?.folder;
    if (folder) services.scorecard?.cells.observe(folder, request, trackRecord.withReactions(state), costs.classify);
    for (const m of state.modules) {   // where each accepted module is in your library, and whether it was shared
      const saved = services.localLibrary.find(request, m.index);
      m.library = saved ? { id: saved.id, shared: saved.meta.shared && { ...saved.meta.shared, state: services.publicShares.stateOf(saved.meta.shared.url) } } : null;
    }
    const project = projectInfo();
    const permit = project ? services.permits.covering(project.folder, request) : null;
    const ws = services.worker.workspace(request);
    let previewOpener = null;
    const gh = project ? await githubOf(project.folder, request) : null;
    await attachReports(state, ws, gh);
    if ((!state.applied || (gh && gh.pr && gh.pr.state === 'open')) && ws.exists() && fs.existsSync(ws.files)) {
      const plan = launch.detect(ws.files, []);
      if (plan.kind !== 'none') {
        previewOpener = { kind: plan.kind, words: plan.words, how: plan.how, running: services.previewLaunches ? services.previewLaunches.view(request) : null };
      }
    }
    const backupDir = path.join(app.getPath('userData'), 'backups', workKey(request));
    return { ...state, live, others: services.worker.current().filter(a => a.request !== request).length,
      notesVault: project ? services.settings.notesVault(project.folder) : null,
      permit: permit && { id: permit.id, kind: permit.kind, until: permit.until },
      quotaStart: services.quotaStarts.data[request] ? services.quotaStarts.data[request].readings : {},
      opener: state.applied && project ? openerOf(project.folder, request, state.applied_files) : null,
      previewOpener,
      artifacts: services.artifacts ? services.artifacts.viewFor(request) : {},
      counterexamples: services.counterexampleArchive
        ? Object.fromEntries((state.modules || []).map(m => [String(m.index), services.counterexampleArchive.view(request, m.index)]))
        : {},
      backups: Workspace.listBackups(backupDir),
      arenas: services.arenaStore ? services.arenaStore.read(request) : {},
      attachments: services.attachments ? services.attachments.list(request) : [],
      github: gh };
  });

  // Going on with an approved request. decide({ folder, message, detail }) is asked only when no approval covers it.
  async function startWith(request, decide, folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const outline = await callIn(project.folder, 'outline.state', { request });
    if (!outline.approval) throw new Error('请先确认大纲');
    const state = await callIn(project.folder, 'work.state', { request });
    const approved = outline.latest;   // the approved version is the latest (frozen)
    checkDispatch(approved.outline);
    if (services.worker.busy(request)) throw new Error('这条需求正在做');
    if (state && state.grant.active) {   // still approved (it paused to wait for you): just go on
      goAhead(request);
      services.worker.begin(project.folder, request);
      return { started: true };
    }
    let permit = services.permits.covering(project.folder, request);
    if (permit) {
      services.permits.note({ category: 'start', folder: project.folder, request, decision: 'auto', words: '继续做（在“' + PERMIT_KINDS[permit.kind] + '”范围内，不再问）' });
      services.permits.save();
    } else {
      const done = state ? state.modules.filter(m => m.done).length : 0;
      permit = await decide({ folder: project.folder,
        message: state ? '继续做这条需求？（已完成 ' + done + ' / ' + state.modules.length + ' 个模块）' : '按确认的大纲开工？',
        detail: dispatchWords(approved.outline, request) + '\n\n' + START_RULES });
      if (!permit) return { started: false };
    }
    await begin(project.folder, request, permit);
    return { started: true };
  }

  handle('work:start', async request => startWith(request, ({ folder, message, detail }) => askScope(folder, request, message, detail)));

  // What the phone's confirm sheet says before a start: the same words as the dialogs above, and whether an approval already covers it.
  async function startWords(request, folder) {
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const outline = await callIn(project.folder, 'outline.state', { request });
    if (!outline.latest) throw new Error('还没有大纲');
    const covering = services.permits.covering(project.folder, request);
    if (!outline.approval) {
      return { title: '按第 ' + outline.latest.version + ' 版大纲开工？', covered: Boolean(covering), requestWords: REQUEST_SCOPE_WORDS,
        detail: '确认后这一版大纲就定下来了，之后的开发和验收都按它来。\n\n' + dispatchWords(outline.latest.outline, request) + '\n\n' + START_RULES };
    }
    const state = await callIn(project.folder, 'work.state', { request });
    const done = state ? state.modules.filter(m => m.done).length : 0;
    return { title: state ? '继续做这条需求？（已完成 ' + done + ' / ' + state.modules.length + ' 个模块）' : '按确认的大纲开工？',
      covered: Boolean(covering) || Boolean(state && state.grant.active), requestWords: REQUEST_SCOPE_WORDS,
      detail: dispatchWords(outline.latest.outline, request) + '\n\n' + START_RULES };
  }

  // The phone's start: the scope the person picked on the phone after reading the same words (or the approval that covers it).
  const phoneDecides = (request, scope) => async ({ folder, covering }) => {
    if (covering) return covering;
    if (!scope || !SCOPE_KINDS.includes(scope)) throw new Error('请先选一个批准范围');
    return services.permits.grant(scope, folder, request);
  };

  // A decision made on the bulletin board belongs to the building on the card,
  // even when another project is open on the computer.
  const decisionId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
  async function researchPivot(input, folder) {
    if (!decisionId(input?.request) || !decisionId(input?.pivot) || typeof input.approve !== 'boolean')
      throw new Error('请求格式不对');
    return services.building.researchPivot(folder, input);
  }
  async function reviewChoice(input, folder) {
    if (!decisionId(input?.request) || !decisionId(input?.item) || !['planner', 'critic'].includes(input.side))
      throw new Error('请求格式不对');
    if (services.building.floors.floorOf(folder, input.request)?.template === 'research') return services.building.pivotReviewChoice(folder, input);
    const { request, item, side } = input;
    const result = await callIn(folder, 'outline.review_choice', { request, item, side });
    send('phone:changed', { kind: 'outline', request });
    tellPhone('requests', request);
    return result;
  }
  function desktopDecision(action, input) {
    const folder = input?.project === undefined ? projectInfo()?.folder : services.phoneActions.folderFor(input.project);
    if (!folder) throw new Error('找不到这个项目');
    return action(input, folder);
  }
  for(const [channel,name] of Object.entries({'research:joint':'research-joint','research:stop-joint':'stop-joint','research:redo-synthesis':'redo-synthesis','floor:ticket-decide':'ticket-decide','floor:field-verdict':'field-verdict','floor:paper-left':'paper-left','machines:power':'machine-power','models:fetch':'fetch-model'}))
    handle(channel,input=>desktopDecision((body,folder)=>services.building.actions[name](folder,body),input));
  handle('research:pivot', input => desktopDecision(researchPivot, input));
  handle('outline:review-choice', input => desktopDecision(reviewChoice, input));


  handle('work:stop', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return stopPressed(request, projectInfo()?.folder);
  });

  handle('work:stop-all', async () => {
    await services.worker.stopAll('stopped');
    return true;
  });

  // The user's own acceptance, and "try again": the work goes on by itself while the request is approved.
  async function goOn(request, folder) {
    const project = folder ? { folder } : projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const state = await callIn(project.folder, 'work.state', { request });
    if (services.worker.busy(request)) services.worker.wake();   // its loop may be resting on a question about a proposed module
    if (!state || !project || services.worker.busy(request) || state.finished) return state;
    if (services.heldWork.has(request)) return state;   // the person said to stop: only 「继续」 or a button starts it again
    if (state.grant.active) services.worker.begin(project.folder, request);
    else {
      const permit = services.permits.covering(project.folder, request);
      if (permit) await begin(project.folder, request, permit);
    }
    return state;
  }


  async function rememberFeedback(folder, request, words) {
    if (!expertTastes.preference(words) && !expertTastes.KEEP_LAST.test(words)) return;
    const item = await callIn(folder, 'request.get', { request });
    await services.building.manager.prepareTaste(folder, item, services.building.floors.floorOf(folder, request), words, true);
  }
  handle('work:decide', async (request, module, criterion, passed, reason) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(criterion) || typeof passed !== 'boolean') throw new Error('refused');
    await backendCall('work.decide', { request, module, criterion, passed, reason: typeof reason === 'string' ? reason : null });
    if (!passed && typeof reason === 'string') {
      await rememberFeedback(projectInfo().folder, request, reason);
      services.habitStore.note(reason, 'reject', request);
    }
    return goOn(request);
  });

  // Several criteria of one version at once: each 不通过 with its own reason, all sent back to the AI in one round.
  handle('work:feedback', async (request, module, reviewStep, decisions) => {
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(reviewStep) || !Array.isArray(decisions)) throw new Error('refused');
    await backendCall('work.feedback', { request, module, review_step: reviewStep, decisions });
    for (const d of decisions) if (d?.passed === false && typeof d.reason === 'string') {
      await rememberFeedback(projectInfo().folder, request, d.reason);
      services.habitStore.note(d.reason, 'reject', request);
    }
    return goOn(request);
  });

  async function pointFeedback(request, module, step, at, points, folder = projectInfo()?.folder, allowFinished = true) {
    if (!folder) throw new Error('请先选择项目');
    if (typeof request !== 'string' || !Number.isInteger(module) || !Number.isInteger(step)) throw new Error('请求格式不对');
    const state = await callIn(folder, 'work.state', { request });
    const m = state?.modules?.find(item => item.index === module);
    const shot = services.artifacts.readAll(request)[module];
    const finished = m?.state === 'done' && state.finished;
    if (finished && !allowFinished) throw new Error('交付后的修改请在电脑上确认');
    if (!m || (!finished && m.state !== 'accepting') || !shot?.commit || !m.commit?.startsWith(shot.commit)
        || m.steps?.at(-1)?.step_no !== step) throw new Error('验收版本已经更新，请查看本轮结果');
    const decisions = require('../preview-points').decisions(services.artifacts, require('electron').nativeImage, request, module, at, points);
    if (finished) {
      await callIn(folder,'work.point_revision',{request,module,review_step:step,commit:m.commit,text:decisions.map(d=>d.reason).join('\n')});
    } else await callIn(folder, 'work.feedback', { request, module, review_step: step, decisions });
    send('phone:changed', { kind: 'work', request });
    return goOn(request, folder);
  }
  handle('preview:feedback', (request, module, step, at, points) => pointFeedback(request, module, step, at, points));

  handle('work:decide-all', async (request, module) => {
    if (typeof request !== 'string' || (module !== null && !Number.isInteger(module))) throw new Error('refused');
    await backendCall('work.decide_all', { request, module });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  // 决定卡片: the person's answer to one card (choice 0 is 通过; 1 sends the module back with their words), or 「都按推荐」.
  async function answerCard(request, card, choice, reason, folder = projectInfo()?.folder) {
    if (typeof request !== 'string') throw new Error('refused');
    const answer = decisionCards.cleanAnswer(card, choice, reason);
    await callIn(folder, 'work.answer', { request, ...answer });
    if (answer.reason) {
      await rememberFeedback(folder, request, answer.reason);
      services.habitStore.note(answer.reason, 'reject', request);
    }
    const state = await goOn(request, folder);
    tellPhone('work', request);
    return state;
  }
  handle('work:answer', (request, card, choice, reason) => answerCard(request, card, choice, reason));
  handle('work:answer-recommended', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    await backendCall('work.answer_recommended', { request });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  handle('work:defer-person', async (request, enabled, promote) => {
    if (typeof request !== 'string' || typeof enabled !== 'boolean' || typeof promote !== 'boolean') throw new Error('refused');
    await backendCall('work.defer_person', { request, enabled, promote });
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  handle('work:retry', async (request, module, note, handoff) => {
    if (typeof request !== 'string' || !Number.isInteger(module)) throw new Error('refused');
    let cleanHandoff = null;
    if (handoff !== undefined && handoff !== null) {
      if (typeof handoff !== 'object' || typeof handoff.provider !== 'string') throw new Error('refused');
      providers.provider(handoff.provider);
      if (!services.settings.available.includes(handoff.provider) || !ready(handoff.provider)) {
        throw new Error(providers.provider(handoff.provider).name + ' 现在没连上，请先在「AI 助手」里连上它');
      }
      cleanHandoff = {
        provider: handoff.provider,
        model: handoff.model === undefined || handoff.model === null ? null : String(handoff.model),
      };
    }
    await backendCall('work.retry', {
      request, module,
      note: typeof note === 'string' && note.trim() ? note : null,
      ...(cleanHandoff ? { handoff: cleanHandoff } : {}),
    });
    goAhead(request);
    return goOn(request);
  });

  handle('work:message', async (request, module, text, replyTo = null) => {
    if (typeof request !== 'string' || (module !== null && !Number.isInteger(module)) || typeof text !== 'string' || !text.trim()
        || (replyTo !== null && !Number.isInteger(replyTo))) {
      throw new Error('refused');
    }
    // 一条需求只做一件事：回答模块的问题照旧转告；别的话先看是否超出这条需求，超出就交回总管另开（request-scope.js）
    if (replyTo === null) {
      const off = await services.spinOffIfOutside(projectInfo().folder, request, text).catch(() => null);
      if (off) {
        const spunOff = { title: off.title, created: off.created, proposed: off.proposed };
        const state = await backendCall('work.state', { request });
        return state ? { ...state, spunOff } : { spunOff };
      }
    }
    await rememberFeedback(projectInfo().folder, request, text);
    await backendCall('work.message', { request, module, text, ...(replyTo !== null ? { reply_to: replyTo } : {}) });
    services.worker.refreshBoards(request).catch(() => {});   // a module working now finds it in its inbox at once
    const state = await goOn(request);
    tellPhone('work', request);
    return state;
  });

  // 同步到 Obsidian (obsidian.js): the project's maintenance notes, kept up to date while the work goes on. The first time asks for the
  // folder (the user's vault) and remembers it for the project; `again` asks again (改位置); `off` stops syncing (the notes stay).
  handle('work:notes', async (request, title, mode = 'sync') => {
    if (typeof request !== 'string' || typeof title !== 'string' || !['sync', 'again', 'off'].includes(mode)) throw new Error('refused');
    const project = projectInfo();
    if (!project) throw new Error('先选一个项目');
    if (mode === 'off') { services.settings.setNotesVault(project.folder, null); return { vault: null }; }
    let vault = services.settings.notesVault(project.folder);
    if (!vault || mode === 'again' || !fs.existsSync(vault)) {
      const picked = await dialog.showOpenDialog(services.window, {
        title: '选一个放项目笔记的文件夹', message: NOTES_FOLDER_WORDS, ...notesStart(), buttonLabel: '存到这里', properties: ['openDirectory', 'createDirectory'],
      });
      if (picked.canceled || !picked.filePaths.length) return null;
      vault = picked.filePaths[0];
      services.settings.setNotesVault(project.folder, vault);
    }
    importVerifiedLessons(project.folder);
    notesTitles.set(request, title.slice(0, 40));
    const written = await syncNotes(project.folder, request, true);
    return { vault, dir: written.dir, count: written.files.length };
  });

  return { callIn, submitRequest, runOutline, outlineFor, modeFor, approveWith, researchPivot, reviewChoice, offerProfessional,
    startWords, phoneDecides, reportDiff, startWith, goOn, answerCard, pointFeedback, backendCall, askScope,
    START_RULES, begin, rememberFeedback, floorFor, teamRules };
}
module.exports = { register };
