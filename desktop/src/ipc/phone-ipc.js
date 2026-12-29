'use strict';
function register(services) {
  const { mergeWith, cardAct, send, handle, tellPhone, markSeen, districtView, questionsNow, chatAsk, researchPivot, reviewChoice, districtInputs,
    ideaAction, districtInquiry, quotaMap, districtReport, activityState, projectInfo, directoryExists, path,
    projectId, projectBrief, districtBrief, requireBackend, offerProfessional, submitRequest, coordinatorTurn,
    answerParts, decisionLog, callIn, experimentCard, goAhead, answerExperiment, outlineFor, planningProgress,
    startWords, approveWith, phoneDecides, reportDiff, coordinatorJobFor, githubOf, attachReports, startWith,
    stopPressed, goOn, answerCard, sayHeldReports, projectMessages, roomPageView, routeChoice, HANDS_OFF,
    setRequestSwarm, pointFeedback, runOutline, PhoneLink, app, Tailnet, TAILSCALE_LOGIN, shell } = services;

  // ---- the phone link (phone.js, docs/mobile.md): the same actions as the page above, with the phone's own confirm in place of the
  // native dialogs. Off until the user first asks for a QR code; then on at every start while a phone is paired.
  const saveDistrictName = name => {
    const saved = services.settings.setDistrictName(name);
    send('district:name-changed', saved);
    return saved;
  };
  handle('district:name', () => services.settings.districtName);
  handle('district:set-name', name => {
    const saved = saveDistrictName(name);
    tellPhone('district');
    return saved;
  });
  // 「看过了」from the computer's list or board, or a phone's board: one record on this computer for both (attention.js).
  async function attentionSeen(ids) {
    if (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string' || id.length > 200)) throw new Error('refused');
    const raw = await phoneActions.listProjects({ allRooms: true });
    markSeen(ids, districtView(raw, { ...questionsNow(), seen: {} }).ids);
    return districtView(raw, questionsNow());
  }
  const phoneActions = {
    attentionSeen,
    // 对话框里的权限请求 (chat-ask.js): the phone sees and answers the same cards, red lines too
    asks: () => chatAsk.list(),
    answerAsk: (id, index, picked, always, said) => chatAsk.answer(id, index, 'phone', picked, always, said),
    cardAct,
    mergePr: async (request, approved) => mergeWith(request, async pr => {
      if (approved.number !== pr.number || approved.targetDigest !== pr.targetDigest) throw new Error('合并提案已失效，请重新确认');
      return true;
    }),
    machineViews:()=>services.building.machineViews(),
    officeAction:(name,body,folder)=>services.building.actions[name](folder,body),
    researchPivot,
    reviewChoice,
    confirmPaperEvidence: (folder, request, identity) => services.building.confirmPaperEvidence(folder, request, identity),
    decideExpertDraft: (draftId, keep) => services.building.decideExpertDraft(draftId, keep),
    stopResearch: (folder, request) => services.building.stopResearch(folder, request),
    districtInputs: () => ({ ...districtInputs(), rentOf: questionsNow().rentOf }),
    districtName: () => services.settings.districtName,
    setDistrictName: saveDistrictName,
    ideaCount: () => services.ideas.openCount(),
    ideas: (action,scope,ref,options) => ideaAction(action,scope,ref,options),
    guideIdea: input => services.ideas.turn(input),
    districtInquiry: (projects,text,folder) => districtInquiry(services.building.floors,projects,text,folder,services.building.reopen),
    // 「额度还够吗」「哪个需求花得最多」: the river picture, with one sentence of what it says
    quotaReport: async () => {
      const map = await services.quotaPlan.view();
      return { reply: quotaMap.words(map), links: [], choices: [], blocks: [{ type: 'quota', map }] };
    },
    districtReport: (named,projects) => districtReport(projects, districtInputs(), services.budget.spendingByProject(), named),
    appState: activityState,
    // every project folder chosen before, the one open on the computer first; the phone looks into any of them without switching
    // the computer's own page
    listProjects: async ({ withItems = true, allRooms = false } = {}) => {
      const open = projectInfo();
      const folders = withItems ? services.settings.projects : services.settings.projects.filter(directoryExists);
      return Promise.all(folders.map(async folder => {
        const p = { folder, name: path.basename(folder) || folder, current: open?.folder === folder, archived: Boolean(services.ideas.archived(projectId(folder))) };
        if (!withItems) return p;
        if (!directoryExists(folder)) return { ...p, items: [], brief: { ...projectBrief(folder, [], true), dim: true, folderMissing: true } };
        try {
          const items = await phoneActions.listRequests(folder);
          const brief = projectBrief(folder,items);
          return { ...p, items, brief: allRooms ? brief : districtBrief(brief) };
        } catch {
          return { ...p, items: [], brief: projectBrief(folder, [], true) };
        }
      }));
    },
    shelf: (text, picked) => services.shelf.say(text, picked),   // 「把某项目移除」「放回来」
    folderFor: id => {
      const folder = services.settings.projects.find(f => projectId(f) === id);
      return folder && directoryExists(folder) ? folder : null;
    },
    listRequests: async (folder, office = false) => {
      const at = folder || projectInfo()?.folder;
      // modules: one line per module in the floor's steps, and what /model 模块2 can name (floor-steps.js parts)
      const items = at ? await requireBackend().request('request.list', { folder: at, all: true, waiting_modules: true, office, modules: true }) : [];
      return items.filter(item => !services.building?.floors.data.projects[at]?.retired?.includes(item.id)).map(item => ({ ...item,
        text: item.text + services.projectStore.supplementContext(at, item.id), pr: services.prState(item.id) }));
    },
    submitRequest: async (text, folder) => {
      const project = folder ? { folder } : projectInfo();
      if (!project) throw new Error('电脑上还没有选项目文件夹，请先在电脑上选一个');
      offerProfessional(project.folder, null, text);
      const item = await submitRequest(project.folder, text, null);
      send('phone:changed', { kind: 'requests', request: item.id });
      return item;
    },
    // The phone's input box is the same as the computer's: a plain new request is written down, a question or a setting is
    // answered by the project coordinator.
    sendCoordinator: async (text, folder, floor = null, ref = null, files = null) => {
      const project = folder ? { folder, name: path.basename(folder) || folder } : projectInfo();
      if (!project) throw new Error('电脑上还没有选项目文件夹，请先在电脑上选一个');
      if (floor) {
        const ids = floor === 'f-default' ? (await phoneActions.listRequests(project.folder)).map(item => item.id) : [];
        if (!services.building.floors.list(project.folder, ids).some(f => f.id === floor && f.ready && f.state !== 'done')) throw new Error('这层楼已经变化，请重新打开');
      }
      const res = await coordinatorTurn(project, text, files, floor, ref);
      if (res.created) send('phone:changed', { kind: 'requests', request: res.created.id });
      const desktopAuto = res.action && (res.action.auto || res.action.confirm || res.action.choose) && ['settings', 'helpers', 'experts', 'team', 'replay', 'inventory', 'building', 'topic', 'hands', 'add-floor'].includes(res.action.do);
      const replyText = res.reply ? String(res.reply.text || '') : '';
      // which floor the coordinator put it on (floor-actions placed()), so the 小区总管 can say where it went
      const landed = res.created && services.building ? services.building.floors.floorOf(project.folder, res.created.id) : null;
      return { created: res.created || null, reply: desktopAuto ? (replyText + '（此操作需在电脑端确认或打开面板）') : replyText,
        ...(!desktopAuto && res.reply?.body ? { body: answerParts.pinned(res.reply.body, id => { try { return services.building?.seriesOf(id) || null; } catch { return null; } }), guessed: res.reply.guessed } : {}),
        ...(!desktopAuto && res.reply?.choice?.options ? { ways: res.reply.choice.options.map(o => o.say) } : {}),
        ...(res.reply?.across ? { across: res.reply.across } : {}),
        ...(landed?.name ? { floorName: (landed.level ? landed.level + ' 楼 · ' : '') + landed.name } : {}) };
    },
    briefFor: (folder, items, office) => folder ? projectBrief(folder, items, false, office) : null,
    backstageFor: folder => folder && services.building ? services.building.backstage(folder) : [],   // 幕后, for the phone's chat room
    // 手机白板（2026-12-18）：一个项目的楼层（带步骤、递单），和电脑 floors:list 喂白板的是同一类数据；名字和决定账本给蛛网中心
    boardFor: async folder => {
      if (!folder || !services.building) return { floors: [] };
      const items = await phoneActions.listRequests(folder, true);
      const brief = projectBrief(folder, items, false, true);
      const raw = new Map(services.building.floors.list(folder, items.map(i => i.id)).map(f => [f.id, f]));
      return { name: path.basename(folder) || folder, asked: decisionLog.list(folder),
        floors: brief.floors.map(f => ({ ...f, tickets: services.building.tickets.view(folder, f), asks: services.building.asks.view(folder, f), ...(raw.get(f.id)?.pendingReopen ? { pendingReopen: true } : {}) })) };
    },
    ownsRequest: async (folder, request) => Boolean(await callIn(folder, 'request.get', { request }).catch(() => null)),
    memberRound: (folder, request) => {
      const state = services.building?.research.get(request);
      const round = state?.rounds?.at(-1);
      if (state?.folder !== folder || state.roadmap?.collection !== 'manual' || round?.step !== 'collect') return null;
      return { round: round.n, keys: state.roadmap.thresholds.map(t => t.key) };
    },
    memberManual: (folder, request, round, values) => {
      if (phoneActions.memberRound(folder, request)?.round !== round) throw new Error('过期');
      // Persist measurements only. The owner resumes analysis on the desktop.
      services.building.research.record(request, { kind: 'manual', values }, { waitForOwner: true });
      tellPhone('research', request);
    },
    memberUpload: params => requireBackend().request('member.quarantine', params),
    researchRoom: (folder, request) => {
      const state = services.building.research.get(request);
      if (!state || state.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      const card = experimentCard(state, state.machine && services.building.research.machineStore.get(state.machine), services.budget);
      Object.assign(card,services.building.manager.roomState(state),{machines:services.building.machineViews()});
      if (state.roadmap?.professional) card.reports = state.rounds.filter(r => r.professional).map(r => ({ round: r.n, report: r.professional }));
      return card;
    },
    experiment: (folder, request) => {   // 手机看一层实验的曲线和图
      const state = services.building.research.get(request);
      if (!state || state.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      return require('../research-figures').experiment(state);
    },
    experimentImage: (folder, request, id) => {
      if (services.building.research.get(request)?.folder !== folder) throw new Error('这个项目里找不到这轮实验');
      return services.building.research.figureImage(request, id);
    },
    answerResearch: (folder, request, ...rest) => { goAhead(request); return answerExperiment(services.building.research, folder, request, ...rest); },
    outlineState: async (request, folder) => {
      folder ||= projectInfo()?.folder;
      const state = await outlineFor(folder, request);
      const progress = planningProgress.snapshot(folder, request);
      return { ...state, running: Boolean(progress), progress };
    },
    startWords,
    approveOutline: async (request, { version, scope }, folder) => {
      const result = await approveWith(request, phoneDecides(request, scope), version, folder);
      send('phone:changed', { kind: 'outline', request });
      return result;
    },
    reportDiff: (request, part, index, revision, offset, folder) => reportDiff(folder || projectInfo()?.folder, request, part, index, revision, offset),
    workState: async (request, folder) => {
      folder ||= projectInfo()?.folder;
      const live = services.worker.current(request);
      const state = await callIn(folder, 'work.state', { request });
      // the office building's gatekeeper is the project assistant: the AI that answers for this project now
      const p = folder && services.projectStore ? services.projectStore.get(folder) : null;
      const job = coordinatorJobFor(folder);
      const gh = folder ? await githubOf(folder, request) : null;
      await attachReports(state, services.worker.workspace(request), gh);
      return state && { ...state, live, assistant: job ? job.provider : null, github: gh };
    },
    startWork: async (request, { scope }, folder) => {
      const result = await startWith(request, phoneDecides(request, scope), folder);
      send('phone:changed', { kind: 'work', request });
      return result;
    },
    stopWork: (request, folder) => stopPressed(request, folder || projectInfo()?.folder),
    decide: async (request, module, criterion, passed, reason, folder) => {
      folder ||= projectInfo()?.folder;
      await callIn(folder, 'work.decide', { request, module, criterion, passed, reason });
      const state = await goOn(request, folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    answer: async (request, card, choice, reason, folder) => {
      const state = await answerCard(request, card, choice, reason, folder || projectInfo()?.folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    troubleFix: (folder, request, module) => services.troubles.fix(folder || projectInfo()?.folder, request, module),
    retry: async (request, module, note, folder) => {
      folder ||= projectInfo()?.folder;
      await callIn(folder, 'work.retry', { request, module, note: note && note.trim() ? note : null });
      const state = await goOn(request, folder);
      send('phone:changed', { kind: 'work', request });
      return state;
    },
    // the project coordinator's conversation (what the phone input box asked, and its answers), the one 托管 switch, the
    // pictures the trial run took, and 免打扰 (no notifications on the phone either)
    listMessages: async folder => {
      const at = folder || projectInfo()?.folder;
      if (at) sayHeldReports(at);   // the phone opened the conversation: what was kept while away is said now, as one summary
      return at && services.projectStore ? projectMessages(at) : [];
    },
    roomPage: (folder, options) => {
      const at = folder || projectInfo()?.folder;
      if (!at) throw new Error('请先选择一个项目');
      return roomPageView(at, options);
    },
    routeChoice: (folder, message, choice) => routeChoice(folder || projectInfo()?.folder, message, choice),
    rememberOffer: (folder, message) => {
      const f = folder || projectInfo()?.folder;
      const kept = f ? services.projectStore.keepOffer(f, message) : null;
      if (f) send('coordinator:changed', { folder: f });
      return { kept };
    },
    launchSuggestions: async (folder, messageId, indices) => {
      const created = await services.launchSuggestions(folder, messageId, indices);
      if (created.length) send('phone:changed', { kind: 'requests', request: created[0].id });
      return created.length;
    },
    setHandsOff: async level => {
      if (!HANDS_OFF.includes(level)) throw new Error('refused');
      services.settings.setHandsOff(level);
      send('phone:changed', { kind: 'settings', request: null });
    },
    setSwarm: (folder, request, n) => setRequestSwarm(folder || projectInfo()?.folder, request, n),
    pointFeedback: (request, module, step, at, points, allowFinished, folder) =>
      pointFeedback(request, module, step, at, points, folder, allowFinished),
    works: () => services.works.list(),
    workShot: id => services.works.shot(id),
    workSite: id => services.works.forPhone(id),
    workSay: (id, text) => services.works.say(id, text),
    shots: async request => (services.artifacts ? services.artifacts.readAll(request) : {}),
    shot: async (request, module, which) => (services.artifacts ? services.artifacts.image(request, module, which) : null),
    muted: folder => Boolean(services.projectStore && folder && services.projectStore.get(folder).pacing.notifyMode === 'quiet'),

    // Cached clients may still send a seed. It builds the project and hands the idea to its coordinator;
    // only that coordinator's confirmed project card becomes the first planning request.
    // repo: the user said yes to 「在 GitHub 上建个私有仓库放代码」, with this name (null: no). A repository that could not be made does
    // not stop the project; it says why, and 「放到 GitHub」 on the project page tries again.
    foundProject: async (seed, { repo = null, topic = null } = {}) => {
      const directions = topic && (topic.directions || services.building.offices.previews?.get(seed.core)?.directions);
      const research = topic ? { ...require('../paper').options(topic),
        ...(directions ? { directions: require('../research-rooms').directions(directions) } : {}) } : null;
      const card = services.ideas.legacy(seed, research);
      return ideaAction('confirm', null, {id:card.id,version:card.status === 'grown' ? services.ideas.cards[card.id].accepted : card.version}, {repo});
    },
    githubView: async () => ({ ...(await services.github.view()), repoDefault: services.settings.githubRepo }),
    reviseOutline: async (request, note, folder) => {
      send('phone:changed', { kind: 'outline', request });
      try {
        goAhead(request);
        return await runOutline(request, 'revise', note, null, folder);
      } finally {
        send('phone:changed', { kind: 'outline', request });
      }
    },
  };
  services.phone = new PhoneLink({ dataDir: app.getPath('userData'), actions: phoneActions, onPaired: name => send('phone:paired', String(name)) });
  services.tailnet = new Tailnet({
    dir: path.join(app.getPath('userData'), 'tailnet'),
    onChange: st => {
      services.phone.setPublic(st.state === 'public' ? st.url : null);
      send('phone:remote', st);
    },
  });

  async function phoneOn() {
    if (!services.phone.running()) {
      await services.phone.start(services.settings.phonePort || services.PHONE_PORT);
      if (services.phone.address().port !== services.settings.phonePort) services.settings.setPhonePort(services.phone.address().port);
    }
    if (services.settings.remote) services.tailnet.start(services.phone.address().port);
  }
  async function phoneOff() {   // no phone left: no port open, nothing public
    services.tailnet.stop();
    await services.phone.stop();
  }
  if (services.phone.devices().length) phoneOn().catch(() => {});

  const phoneView = () => ({ on: services.phone.running(), devices: services.phone.devices(), remote: { wanted: services.settings.remote, chosen: services.settings.remoteChosen, ...services.tailnet.state() } });
  const folderForIdea = id => phoneActions.folderFor(id);

  let pairingGeneration = 0;
  handle('phone:pair', async (role = 'owner') => {
    const generation = ++pairingGeneration;
    services.phone.pairCode = null;
    const folder = projectInfo()?.folder;
    if (role === 'member' && (!folder || !phoneActions.folderFor(projectId(folder)))) throw new Error('请先打开要授权的项目');
    // the first time: 在外面也能用 comes on by itself, so the first QR code can already carry the address that works everywhere
    if (!services.settings.remoteChosen && services.tailnet.state().state !== 'missing') services.settings.setRemote(true);
    await phoneOn();
    if (generation !== pairingGeneration || (role === 'member' && projectInfo()?.folder !== folder)) throw new Error('请重新选择手机权限');
    return { ...services.phone.pairing({ role, projects: role === 'member' ? [projectId(folder)] : [] }), label: role === 'member' ? path.basename(folder) : '', ...phoneView() };
  });
  handle('phone:devices', async () => phoneView());
  handle('phone:forget', async id => {
    if (typeof id !== 'string') throw new Error('refused');
    services.phone.forget(id);
    if (!services.phone.devices().length) await phoneOff();
    return phoneView();
  });
  // 在外面也能用: on starts the app's own Tailscale node (sign in once in the browser); off stops it at once
  handle('phone:remote', async yes => {
    if (typeof yes !== 'boolean') throw new Error('refused');
    services.settings.setRemote(yes);
    if (yes) await phoneOn();
    else services.tailnet.stop();
    return phoneView();
  });
  // Tailscale's own pages, and only those: signing in, and allowing Funnel on the tailnet
  handle('phone:remote-open', async () => {
    const st = services.tailnet.state();
    const url = (st.state === 'login' || st.state === 'no-funnel') && st.url.startsWith(TAILSCALE_LOGIN) ? st.url : null;
    if (!url) throw new Error('refused');
    await shell.openExternal(url);
    return true;
  });

  return { phoneActions, folderForIdea, attentionSeen };
}
module.exports = { register };
