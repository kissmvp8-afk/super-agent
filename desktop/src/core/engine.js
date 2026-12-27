'use strict';
function create(services) {
  const { callIn, intents, send, projectHubView, appState, HANDS_OFF, tellPhone, swarmPlan, openForRouting, swarmMark, across,
    doing, snooze, snoozeTurn, pendingCards, pendingScopeOf, ideas, projectId, stopReasons, pendingTurn,
    pendingCardsOf, coordinator, path, expertTastes, rememberFeedback, submitRequest, offerProfessional, askAcross,
    quickAnswer, coordinatorJobFor, acrossTurn, handover, districtInquiry, floorFor, floorTemplate, requestSplit,
    projectOverview, agents, standInTold, providers, coordRunning, projectBrief, teamRules, listProjectFilesShallow,
    guideExperts, stopWork, replyWithRelay, runAI, chatReferenceOptions, secretOf, CHAT_MS, standInWords,
    stopDecision, spoken, calmNotify, floorTalk, serverless, quickFloorJob, routineWork, floorLevel, realFloor,
    requestScope, requireBackend, swarmPending, noteQuotaStart, swarmSay, goAhead } = services;
  const gates = require('../roadmap-gate').make({ research: () => services.building.research, goAhead });
  // The AI sent the words to a study whose roadmap waits for the person: done here, and what was really done goes under its answer.
  async function throughGate(folder, target, decision, cleanText, messageId) {
    const asks = coordinator.onlyAsks(cleanText), said = decision.instruction || cleanText;
    if (!asks || decision.gate) services.projectStore.attachSupplement(folder, target.id, { id: messageId, text: said });
    doing.say('正在照你说的办');
    const done = await gates.take(target.id, decision.gate, { instruction: asks ? '' : said });
    tellPhone('requests', target.id);
    return done;
  }

  // ---- the project assistant doing what buttons used to do ---------------------------------------------------------------
  // Words → assistant-intents.parse → done here (adding a floor, lowering 托管), offered with a button when it cannot be taken back
  // (拆楼, raising 托管), or handed to the page (opening a floor, the experts, the take-over form) as `action.auto`.
  async function intentFloors(folder) {
    const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
    return services.building.floors.list(folder, ids);
  }
  async function assistantIntent(project, cleanText, here) {
    const folder = project.folder;
    const floors = await intentFloors(folder);
    const a = intents.parse(cleanText, { floors, here, hands: services.settings.handsOff });
    if (!a) return null;
    const name = id => { const f = floors.find(x => x.id === id); return f ? f.level + ' 楼「' + f.name + '」' : '这一层'; };
    let text = '', action = null;
    if (a.do === 'add-floor') {
      if (!a.template) {
        text = '加哪一种？我先列出来，点一个就加上；也可以直接说「加一层写作层」。';
        action = { do: 'choose', choices: Object.keys(intents.FLOOR_WORD).map(t => ({ do: 'add-floor', template: t, goal: a.goal, label: intents.FLOOR_WORD[t] })) };
      } else if (a.template === 'ops' && !a.goal) {
        text = '运营层要知道定期做什么、多久一次。说一句就行，比如「加一层运营层：每周五更新实验对比表」。';
      } else {
        const done = await assistantAct(folder, { do: 'add-floor', template: a.template, goal: a.goal });
        text = done + (a.goal ? '' : '它现在是毛坯，轮到它时再细化；想先定目标，就说「去' + intents.FLOOR_WORD[a.template] + '」跟它说。') + '不想要了说「拆掉' + intents.FLOOR_WORD[a.template] + '」。';
      }
    } else if (a.do === 'remove-floor') {
      const f = floors.find(x => x.id === a.floor);
      const can = floors.filter(intents.removable);
      if (!f) {
        text = can.length ? '拆哪一层？还没开工的有：' + can.map(x => name(x.id)).join('、') + '。' : '现在没有能拆的楼层：只有还没开工的毛坯层能拆。';
        if (can.length) action = { do: 'choose', choices: can.map(x => ({ do: 'remove-floor', floor: x.id, label: '拆掉' + x.name, confirm: true })) };
      } else if (!intents.removable(f)) {
        text = name(f.id) + (f.virtual ? '是这栋楼的底层，不能拆。' : '已经开工了，拆掉会丢掉做过的东西，所以不能拆。想停下这一层的活，可以去这一层说「先停一下」。');
      } else {
        text = '要拆掉' + name(f.id) + '吗？它还没开工，拆掉后能再加回来。点下面的按钮确认。';
        action = { do: 'remove-floor', floor: f.id, label: '拆掉' + f.name, confirm: true };
      }
    } else if (a.do === 'hands') {
      const now = services.settings.handsOff || 'watch';
      if (now === a.level) text = '现在就是「' + intents.HANDS_NAME[now] + '」，不用改。';
      else if (intents.raises(now, a.level)) {
        text = '改成「' + intents.HANDS_NAME[a.level] + '」后，' + (a.level === 'full' ? '打磨好的大纲在 7 天授权内会直接开工，' : 'AI 会自己打磨大纲、自己验收，做完停一次给你看，') + '删文件、花钱、碰密钥这些仍然每次问你。点下面的按钮确认。';
        action = { do: 'hands', level: a.level, label: '改成「' + intents.HANDS_NAME[a.level] + '」', confirm: true };
      } else text = await assistantAct(folder, { do: 'hands', level: a.level });
    } else {
      const words = {
        floor: a.floor ? '好，接下来你说的话直接交给' + name(a.floor) + '。说「回到项目助手」就回来。' : '回来了，接下来跟项目助手说。',
        building: a.show ? '白板打开了，每一层做到哪、谁在做都在上面。' : '白板收起来了。',
        inventory: '我先把项目里已有的进度盘点一遍，结果在下面，你看对不对。',
        experts: '专家席打开了：可以看谁在席、调整或请新专家。',
        office: a.floor ? '白板打开了，' + name(a.floor) + '每一步是谁在做都画着。' : '哪一层的办公室？说「看看研究层办公室」。',
        topic: '研究课题会一键盖调研、研究、写作三层，确认后从调研开工。' + (a.goal ? '' : '先说一句课题目标。'),
        'export-brief': '正在导出研究进展页。',
        settings: '设置打开了：派活和花钱、笔记和论文、手机、浏览器都在里面。',
        helpers: '这是连接各家 AI 的地方。',
        team: '团队展开了：谁在哪一层做什么都在上面。',
        replay: '长卷铺开了：拖着看，或者点播放从头走一遍，右上角能存成长图和视频。',
      };
      if (a.do === 'office' && !a.floor) text = words.office;
      else { text = words[a.do]; action = { ...a, auto: true }; }
    }
    services.projectStore.appendMessage(folder, { role: 'user', text: cleanText });
    const reply = services.projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text, ...(action ? { action } : {}) });
    send('coordinator:changed', { folder });
    return { hub: await projectHubView(folder), reply, created: null, state: appState(), action: reply?.action || null };
  }
  // The yes behind an offer button (and the steps that need none). Says in words what was done.
  async function assistantAct(folder, a) {
    if (a.do === 'add-floor') {
      await services.building.takeover.preview(folder, true).catch(() => {});
      const ids = (await callIn(folder, 'request.list', { all: true }).catch(() => [])).map(r => r.id);
      const [made] = services.building.floors.add(folder, [{ template: a.template, goal: a.goal || '' }], { requestIds: ids });
      send('floors:changed', { folder });
      const f = services.building.floors.list(folder, ids).find(x => x.id === made);
      return '加好了：' + (f ? f.level + ' 楼「' + f.name + '」' : intents.FLOOR_WORD[a.template]) + '。';
    }
    if (a.do === 'remove-floor') {
      const f = (await intentFloors(folder)).find(x => x.id === a.floor);
      if (!intents.removable(f)) throw new Error('这一层已经开工或不在了，不能拆');
      services.building.floors.remove(folder, f.id);
      send('floors:changed', { folder });
      return '已拆掉「' + f.name + '」。';
    }
    if (a.do === 'hands') {
      if (!HANDS_OFF.includes(a.level)) throw new Error('refused');
      services.settings.setHandsOff(a.level);
      tellPhone('settings', null);
      return '已改成「' + intents.HANDS_NAME[a.level] + '」。删文件、花钱、碰密钥这些哪一档都会先问你。';
    }
    // a swarm card (swarm-intent.js choices): that request, N at once, from now on, as /swarm would
    if (a.do === 'swarm') {
      if (!Number.isInteger(a.n) || a.n < 2 || a.n > swarmPlan.MAX) throw new Error('refused');
      const open = openForRouting(folder, await callIn(folder, 'request.list', { all: true }));
      if (!open.some(r => r.id === a.request)) throw new Error('这件事已经做完或不在了，蜂群没开');
      await swarmMark(folder, [a.request], a.n, null, null, a.scope || null, { part: a.part || null, heard: true });
      return '分 ' + a.n + ' 路同时做';
    }
    throw new Error('refused');
  }
  // The first request of a project brings one card with every choice the start needs, guessed and filled in (assistant-intents.prepFor).
  async function offerPrep(project, cleanText, created = null) {
    const folder = project.folder;
    const earlier = services.projectStore.get(folder).messages.filter(m => m.prep);
    const all = await callIn(folder, 'request.list', { all: true }).catch(() => []);
    const floorsNow = await intentFloors(folder);
    // the project's first request; or a research ask in a building with no 写作层 that was never asked whether it ends in a paper
    const research = created?.place?.template === 'research' && !floorsNow.some(f => f.template === 'writing') && !earlier.some(m => m.prep.paper);
    if (!research && (earlier.length || all.length > 1)) return;
    const link = await services.github.detect(folder).catch(() => null);
    const prep = intents.prepFor(cleanText, { floors: floorsNow, hands: services.settings.handsOff, dispatch: services.settings.dispatchMode,
      budget: services.budget.view().limit, githubLinked: Boolean(link) });
    services.projectStore.appendMessage(folder, { role: 'coordinator', kind: 'prep', prep,
      text: (prep.paper ? '这是一项研究。做完以后要不要写成论文？要的话我加一层写作层，用研究层的实验证据按章节写。' : '')
        + '开工前，这几件事一次选好就不再零散地问你。我按你说的先猜好了，不对的改一下再点「就这样」。' });
    send('coordinator:changed', { folder });
  }

  async function processTurn(project, cleanText, images, floor, ref, attachmentKey, picked = false) {
    // another project is named: no shortcut answers for it before someone has read the sentence (ask-across.js)
    const elsewhere = picked ? [] : across.names(project.folder, cleanText);
    let waiting = null;   // { cards, total }: the person asks what waits for them, and the AI answers with these cards under it
    // 停 pressed: a step that swallowed the stopped run's error (a quick judgment, a guess by keywords) must not act on its own
    const stopIfAsked = () => { if (doing.signal()?.aborted) throw Object.assign(new Error('已停下'), { aborted: true, stopped: true }); };
    doing.say('正在理解你的意思');
    services.projectStore.upgrade(project.folder);
    // What used to be buttons on the project page is said to the assistant now (2026-12-02, the user cut ~80% of the buttons).
    if (!images?.length || /^研究课题[:：]/.test(String(cleanText || '').trim())) {
      const acted = await assistantIntent(project, cleanText, floor);
      if (acted) return acted;
      stopIfAsked();
    }
    if (!images?.length) {
      const aside = snooze.parse(cleanText);
      if (aside) return snoozeTurn(project, cleanText, aside, floor);
      // 「有什么要我处理的？」: the 待你处理 of this project, one card each with a recommendation, no AI needed (pending-cards.js)
      // Something has stopped there: the cards alone cannot say what it waits for, so the 总管 is asked, shown the ledger, and they hang under its answer.
      if (!floor && !elsewhere.length && pendingCards.isPendingAsk(cleanText)) {
        const at = await pendingScopeOf(project.folder, cleanText);
        if (at.missing || ideas.pending(projectId(project.folder)) || !(await stopReasons.text(project.folder, { floor: at.floor?.id || null, summary: true }).catch(() => ''))) return pendingTurn(project, cleanText);
        waiting = await pendingCardsOf(project.folder, at.floor || null);
      }
      // 「你好」「谢谢」「好的」: answered at once, no AI (coordinator.smallTalk; an 「好的」 to a question still goes to the AI)
      const lastSaid = services.projectStore.get(project.folder).messages.filter(m => m.role === 'coordinator' && m.kind !== 'note').at(-1);
      // 总管上一句问过「要我记住这条吗」，回一句「好」「记住吧」就记下，和按「记住」一样（2026-12-11）
      if (!floor && lastSaid?.memoryOffer && !lastSaid.memoryKept && coordinator.yesToRemember(cleanText)) {
        services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
        const kept = services.projectStore.keepOffer(project.folder, lastSaid.id);
        const reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', text: '记下了：' + kept + '。以后都按这个来。' });
        send('coordinator:changed', { folder: project.folder });
        return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
      }
      const small = floor || ideas.pending(projectId(project.folder)) ? null : coordinator.smallTalk(cleanText, lastSaid);
      if (small) {
        services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
        const reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'answer', text: small });
        send('coordinator:changed', { folder: project.folder });
        return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
      }
    }
    // 「放到 GitHub 上」 is said to the project assistant, not a button on the page (user, 2026-12-01). Creating the repository is
    // still the user's own yes: the reply carries the button that does it (github:publish), with the name it will use.
    if (!images?.length && coordinator.githubAsk(cleanText)) {
      services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const link = await services.github.detect(project.folder).catch(() => null);
      const name = require('../github').repoName(path.basename(project.folder));
      const me = await services.github.view().catch(() => ({ login: null }));
      const reply = services.projectStore.appendMessage(project.folder, link
        ? { role: 'coordinator', kind: 'answer', text: '这个项目已经在 GitHub 上了：' + link.owner + '/' + link.repo + '。做好的改动会开成合并请求，你点「合并」才放进去。' }
        : { role: 'coordinator', kind: 'github-offer', githubOffer: { name },
          text: '可以。我会在你的 GitHub 上建一个私有仓库「' + (me.login ? me.login + '/' : '') + name + '」，把这个项目放上去'
            + (me.login ? '' : '（要先登录 GitHub）') + '；像密钥的文件会留在电脑上不上传。在电脑上点下面的按钮确认就开始。' });
      send('coordinator:changed', { folder: project.folder });
      return { hub: await projectHubView(project.folder), reply, created: null, state: appState() };
    }
    if (!attachmentKey && services.projectStore.projects[project.folder]?.professional.pending && /^(?:不要|不用|不开|先不|打开|开启)(?:专业模式)?[。！!\s]*$/.test(cleanText)) {
      const enabled = /^打|^开/.test(cleanText);
      services.projectStore.setProfessional(project.folder, enabled);
      services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', text: enabled ? '这个项目已打开专业模式。' : '这个项目保持原来的方式。' });
      send('coordinator:changed', { folder: project.folder });
      return { reply };
    }
    const lastTaste = services.building.experts.data.lastTaste?.[require('../experts').hash(project.folder)];
    if (!attachmentKey && lastTaste && expertTastes.KEEP_LAST.test(cleanText)) {
      await rememberFeedback(project.folder, lastTaste.request, cleanText);
      services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', text: '记住了，这个项目以后也按这个口味做。' });
      send('coordinator:changed', { folder: project.folder });
      return { reply };
    }
    const targetFloor=floor && services.building.floors.data.projects[project.folder]?.floors.find(f=>f.id===floor);
    if(targetFloor?.template==='research'){
      const add=cleanText.match(/^(?:请|帮我)?(?:再加|新加|新增|增加)(?:一[个间])?\s*[「“]?([^「」“”\n]{1,24}?)[」”]?(?:的)?(?:研究)?方向[。！!]?$/);
      if(add){
        const original=services.projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const direction=require('../research-rooms').words(add[1],12);
        const created=await submitRequest(project.folder,cleanText,images,floor,cleanText,original.id);
        (targetFloor.roomMeta??={})[created.id]={...targetFloor.roomMeta?.[created.id],direction,shared:targetFloor.roomMeta?.[created.id]?.shared || [],affects:targetFloor.roomMeta?.[created.id]?.affects || []};
        services.building.floors.save();const reply=services.projectStore.appendMessage(project.folder,{role:'coordinator',text:'已经加了「'+direction+'」办公室。'});
        send('coordinator:changed',{folder:project.folder});return {created,reply};
      }
    }
    if(!attachmentKey && targetFloor?.template==='research' && /一起|联合|共同/.test(cleanText) && /方案|实验|计划/.test(cleanText)){
      const ids=targetFloor.requests.filter(id=>targetFloor.roomMeta?.[id]?.direction && cleanText.includes(targetFloor.roomMeta[id].direction));
      if(ids.length>=2){
        await services.building.offices.propose(project.folder,targetFloor,ids,cleanText);
        services.projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const reply=services.projectStore.appendMessage(project.folder,{role:'coordinator',text:'联合方案已放到公告栏，等你确认后再训练。'});
        send('coordinator:changed',{folder:project.folder});return {reply};
      }
    }
    offerProfessional(project.folder, floor, cleanText);
    const withImages = Array.isArray(images) && images.length > 0;
    const quickTuning = attachmentKey ? { pureCommand: false, patch: {}, rules: [], memoryDecisions: [], descriptions: [] } : coordinator.parseTuning(cleanText);
    const intake = !floor && ideas.pending(projectId(project.folder));
    if (intake && elsewhere.length && !withImages && coordinator.mayBeAsking(cleanText)) {   // the project card's own AI cannot ask over there
      const heard = askAcross.parseRecognised(await quickAnswer(askAcross.recognisePrompt(across.others(project.folder), cleanText),
        { folder: project.folder, purpose: project.name + ' · 听是不是在问别的项目', fallback: coordinatorJobFor(project.folder) }).catch(error => { if (error?.aborted) throw error; return null; }));
      stopIfAsked();
      if (heard) return acrossTurn(project, cleanText, { ids: heard.ids, all: heard.all, question: heard.question || cleanText }, { attachmentKey });
    }
    if (intake && !quickTuning.pureCommand && !coordinator.statusQueryScope(cleanText)) {
      const selected=ref?.id ? ideas.card(ref.id,intake.scope,ref.version) : intake;
      const history = services.projectStore.get(project.folder).messages.filter(m => ['user','coordinator'].includes(m.role))
        .slice(-30).map(m => ({role:m.role === 'user' ? 'me' : 'ai',text:m.text}));
      const result=await ideas.turn({text:cleanText,scope:intake.scope,ref:{id:selected.id,version:selected.version},attachmentKey,history});
      if (result) {
        // A card update logs both sides through projectCard. A plain answer (chat, a new topic, a remembered habit)
        // has no card, so it is written here; otherwise the person's message would vanish from the conversation.
        if (!result.card) {
          services.projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
          if (result.reply) services.projectStore.appendMessage(project.folder,{role:'coordinator',kind:'answer',text:String(result.reply)});
        }
        send('coordinator:changed',{folder:project.folder});
        return {hub:await projectHubView(project.folder),reply:result,created:null,state:appState()};
      }
    }
    // With a floor picked the user talks to that floor itself, not through the project 总管 (floor-talk.js). A short setting
    // command is still the project's and is handled below without any AI.
    if (targetFloor && !quickTuning.pureCommand) return floorTurn(project, targetFloor, cleanText, withImages ? images : null, quickTuning, attachmentKey);
    if (!withImages && !waiting && !quickTuning.pureCommand && !coordinator.statusQueryScope(cleanText)) {
      const rooms = (services.settings.projects || []).map(folder=>({folder,name:path.basename(folder)}));
      doing.say('正在看这句话该谁来接');
      // a question that only uses such words is read by the 总管 below, and so is one about a project whose name two of them have
      const wants = handover(cleanText), twice = elsewhere.some((p,i)=>elsewhere.findIndex(x=>x.name===p.name)!==i);
      const relayed = !wants || twice || (wants === 'maybe' && coordinator.mayBeAsking(cleanText)) ? null
        : await districtInquiry(services.building.floors,rooms,cleanText,project.folder,services.building.reopen,async ({source}) => {
          if (source.folder === project.folder) return null;
          const got = await across.turn(project.folder,{ids:[projectId(source.folder)],exact:true,question:cleanText}).catch(error=>{ if (error?.aborted) throw error; return null; });
          return got?.across ? '我也当场问了一句。' + got.text : got?.text || null;
        });
      // 灵感箱只归小区总管：和项目助手说的话不存成灵感卡（2026-11-29 用户定），照常当需求、补充或问题处理
      const result = relayed ? {reply:relayed} : null;
      if (result) {
        services.projectStore.appendMessage(project.folder,{role:'user',text:cleanText});
        const reply = services.projectStore.appendMessage(project.folder,{role:'coordinator',kind:result.card ? 'idea' : 'answer',text:result.reply,
          ...(result.card ? {ideaRef:{id:result.card.id,version:result.card.version}} : {})});
        send('coordinator:changed',{folder:project.folder});
        return {hub:await projectHubView(project.folder),reply,created:null,state:appState()};
      }
    }
    const before = await callIn(project.folder, 'request.list', { all: true });
    // A message typed inside a floor office is already addressed to that floor.
    const open = openForRouting(project.folder, before).filter(r => !floor || floorFor(project.folder, r.id) === floor);
    const pBefore = services.projectStore.get(project.folder);
    // A pinned opinion discusses an existing design. Let the usual AI decide its meaning instead of the no-AI new-ticket shortcut.
    // An option picked answers the 总管's own question: the 总管 hears it, nobody asks 「补充还是新需求」 about it.
    // A sentence that may be a question goes to the 总管 too, and so does one the quick look below takes for talk (route 'talk').
    let route = null, splitEarly = null;
    // While a roadmap waits for the person, 「直接开始吧」 is about that: the 总管 reads it, nothing is guessed into a request.
    const gateNote = services.building?.research ? gates.note(open) : '';
    if (!gateNote && !picked && !waiting && !elsewhere.length && !require('../design-chat').feedback(project.folder) && ((withImages && !coordinator.mayBeAsking(cleanText)) || (!pBefore.pacing.proposeFirst && coordinator.explicitTaskRoute(cleanText, open, quickTuning)))) {
      doing.say('正在判断这是补充还是新需求');
      // When the AI has to say whether this adds to an open request, how many things the sentence holds is asked at the same time
      // (two short runs side by side, not one after the other); its answer is only used if the sentence turns out to be new.
      route = await coordinator.routeRequest(cleanText, open, pBefore.messages, async prompt => {
        if (!withImages && !floor) splitEarly = splitWords(project.folder, cleanText);
        const fallback = coordinatorJobFor(project.folder, [], { tier: 'fast', preferFast: true });
        const answer = await quickAnswer(prompt, { folder: project.folder, purpose: project.name + ' · 判断补充还是新需求', fallback });
        return answer === null ? 'unsure' : answer;
      }, id => floorTemplate(project.folder, id));
      stopIfAsked();
    }
    if (route && route.choice !== 'talk') {
      if (route.choice === 'new') {
        // 一句话里可能有几件事、各属不同的层（request-split.js）：先让轻量 AI 看一眼。几件事就出勾选卡片，一件事照旧直接建，
        // 放到 AI 说的那类层；AI 不在或读不出来，按关键词放（和以前一样）。
        const split = withImages || floor ? null : await (splitEarly || splitWords(project.folder, cleanText));
        stopIfAsked();
        if (split && split.length >= 2) {
          const ask = requestSplit.proposal(split);
          services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
          const reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'propose', text: ask.reply, suggestions: ask.suggestions });
          send('coordinator:changed', { folder: project.folder });
          return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
        }
        const item = await submitRequest(project.folder, cleanText, withImages ? images : null, floor, cleanText, null, 'auto', split?.[0]?.floor || null);
        send('coordinator:changed', { folder: project.folder });
        return { created: item, hub: await projectHubView(project.folder), reply: null, state: appState() };
      }
      const source = services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });
      const target = open.find(r => r.id === route.request);
      let reply;
      // 只凭「接着改」这类字眼猜成补充的，先看是否超出那条需求；超出就另开，不塞进去（request-scope.js）
      if (route.choice === 'add' && route.by === 'followup' && !withImages
          && await outsideRequest(project.folder, target.id, cleanText, target.text).catch(() => false)) {
        const off = await spinOff(project.folder, target.id, target.text, cleanText);
        return { created: off.item || null, hub: await projectHubView(project.folder), reply: off.message, state: appState() };
      }
      if (route.choice === 'add') {
        if (withImages) services.attachments?.save(target.id, images);
        services.projectStore.attachSupplement(project.folder, target.id, source);
        await supplyFloor(project.folder, target.id, cleanText);
        reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'supplement', requestId: target.id,
          text: '好，这句补进「' + coordinator.quoteTitle(target.text) + '」了，那边会接着改。',
          route: { ...landedAt(project.folder, target), landed: true, instruction: cleanText } });
        tellPhone('requests', target.id);
      } else {
        if (withImages) services.attachments?.save(source.id, images);
        reply = services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'route-ask', routeFloor: floor,
          text: '这句是接着「' + route.title + '」改，还是另起一件新事？',
          routeAsk: { message: source.id, request: target.id, title: route.title } });
      }
      send('coordinator:changed', { folder: project.folder });
      return { created: null, hub: await projectHubView(project.folder), reply, state: appState() };
    }
    const source = services.projectStore.appendMessage(project.folder, { role: 'user', text: cleanText, attachmentKey });

    // 1. Instant natural-language orchestration tuning (zero AI latency).
    // A setting changes only when the whole message is a short setting command. A sentence that is mostly a task
    // ("做个页面，最多同时显示 3 个商品") goes to the coordinator as it is and changes nothing.
    const parsed = quickTuning;
    const tuning = parsed.pureCommand
      ? parsed
      : {
          ...parsed,
          patch: {},
          descriptions: parsed.memoryDecisions.length || parsed.rules.length
            ? [
                ...parsed.memoryDecisions.map(d => '已记住项目决策：' + d),
                ...parsed.rules.map(r => '已记住团队规矩：' + r),
              ]
            : [],
        };
    if (Object.keys(tuning.patch).length) {
      services.projectStore.setPacing(project.folder, tuning.patch);
      if (services.worker) services.worker.wake();
    }
    for (const dec of tuning.memoryDecisions) services.projectStore.saveMemory(project.folder, { addDecision: dec, source: 'chat' });
    for (const rule of tuning.rules) {
      try { services.habitStore.keep(rule, null); } catch { /* duplicate or max rules reached */ }
    }
    if (tuning.pureCommand) {
      const replyMsg = services.projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'tuning',
        text: '好，' + tuning.descriptions.join('；') + '。',
        tuningApplied: tuning.descriptions,
      });
      send('coordinator:changed', { folder: project.folder });
      return { hub: await projectHubView(project.folder), reply: replyMsg, state: appState() };
    }

    // 2. Smart 3-way routing: fast local status / decoupled Coordinator AI triage / safe heuristic fallback.
    doing.say('我先看看项目现在到哪了');
    const { requests, overview } = await projectOverview(project.folder);
    if (!overview) throw new Error('暂时读不到这个项目的任务记录，请稍后重试');
    const pState = services.projectStore.get(project.folder);
    const avail = agents();
    const turnRoute = coordinator.classifyCoordinatorTurn(cleanText, { hasImages: Boolean(attachmentKey && services.attachments.hasImages(attachmentKey)), turns: pState.messages.length });
    const routeOpts = { tier: turnRoute.tier, preferFast: turnRoute.tier !== 'deep', vision: turnRoute.vision };
    // something has stopped: 「卡在哪了」 is answered by the AI that is shown why, not by counting requests
    const stopped = await stopReasons.text(project.folder, { summary: true }).catch(() => '');
    // 「进度怎么样」 too: the AI that answers decides what to show (2026-12-25); without one, heuristicTriage counts what the records say
    const job = coordinatorJobFor(project.folder, [], routeOpts);
    // Standing in for Gemini (not connected, or its quota nearly used up): said once per project and reason while the app runs.
    if (job && job.switched && standInTold.get(project.folder) !== job.switched) {
      standInTold.set(project.folder, job.switched);
      services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'note',
        text: job.switched + '，这次先由 ' + (providers.PROVIDERS.find(x => x.id === job.provider) || { name: job.provider }).name + ' 担任总管。' });
    }

    let decision = null;
    if (job) {
      coordRunning.add(project.folder);
      send('coordinator:changed', { folder: project.folder, busy: true });
      try {
        let floors = [];
        try { floors = projectBrief(project.folder, requests, false, false, false)?.floors || []; } catch { floors = []; }
        const rollingContext = services.projectStore.buildRollingContext(project.folder, {
          query: cleanText,
          overview,
          rules: teamRules(),
          projectFiles: listProjectFilesShallow(project.folder),
          gotchas: services.memory.matchGotchas(project.folder, cleanText, { limit: 4 }),
          floors,
        });
        const expert = guideExperts.guidance(services.building.experts,guideExperts.PROJECT,services.building.experts.projectLabel(project.folder));
        const shared = guideExperts.guidance(services.building.experts,guideExperts.DISTRICT,null,true).tastes;
        const prompt = coordinator.coordinatorPrompt({
          projectName: project.name,
          rollingContext,
          userMessage: cleanText,
          proposeFirst: pState.pacing.proposeFirst,
          others: across.directory(project.folder, cleanText),
        }) + '\n软件查到的实情：' + await stopWork.standing(project.folder) + (stopped ? '\n' + stopped : '') + (gateNote ? '\n' + gateNote : '') + (waiting ? '\n' + pendingCards.askNote(waiting) : '') + '\n项目总管的工作笔记：' + JSON.stringify({expert,shared});
        const reporter = doing.current();
        const answer = require('../coordinator-lookup').forTurn({
          folder: project.folder, requests: before, building: services.building, projectStore: services.projectStore,
          decisionLog: services.decisionLog, stopReasons, callIn,
        }, words => reporter?.say(words));
        doing.say('在想怎么回你');
        const got = await replyWithRelay(job, failed => coordinatorJobFor(project.folder, [failed], routeOpts), async j => {
          const said = await answer(runAI,j.provider,prompt,{folder:project.folder,signal:doing.signal(),serverTalk:cleanText,purpose:project.name + ' · 项目总管回复',...chatReferenceOptions(attachmentKey,j.provider),
            model:j.model,...(j.effort ? {effort:j.effort} : {}),secret:secretOf(j.provider),timeout:CHAT_MS,silence:turnRoute.tier === 'deep' ? 90000 : 60000})
            .catch(error => { coordinator.noteRefusal(j, error); throw error; });
          doing.say('马上好');
          return said;
        });
        decision = got ? got.value : null;
        if (got?.from) services.projectStore.appendMessage(project.folder, { role: 'coordinator', kind: 'note',
          text: standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答。' });
      } finally {
        coordRunning.delete(project.folder);
      }
    }
    stopIfAsked();
    if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
    if (!decision && waiting) return pendingTurn(project, cleanText, { said: true });
    // no AI to read it, but it asks and names another project: that project's own books answer
    if (!decision && elsewhere.length && coordinator.mayBeAsking(cleanText)) return acrossTurn(project, cleanText,
      { ids: elsewhere.map(p => p.id), all: new Set(elsewhere.map(p => p.name)).size > 1, question: cleanText, noAI: true }, { said: true, tuned: tuning.descriptions });
    if (!decision) {
      decision = coordinator.heuristicTriage({ text: cleanText, overview, proposeFirst: pState.pacing.proposeFirst });
      if (stopped && decision.action === 'answer') decision.reply += '\n停着的：\n' + await stopReasons.plain(project.folder);
    }
    if (typeof decision.waitForFinal === 'boolean') services.building.early.preference(project.folder, decision.waitForFinal);
    if (decision.action === 'ask_project') {
      const { ids, all, question } = decision.across;
      return acrossTurn(project, cleanText, { ids, all, question: question || cleanText, attachmentKey }, { said: true, tuned: tuning.descriptions });
    }
    const gated = ['route_existing', 'resume'].includes(decision.action) && open.find(r => r.id === decision.targetRequestId && gates.waiting(r.id));
    if (gated) decision = { ...decision, action: 'route_existing' };
    else decision = await stopDecision(project.folder, cleanText, decision, floor, requests, stopped);
    // A pure question or a bare 「继续」 is answered, never written down as a new task; polite requests ("能不能帮我把按钮改成蓝色？")
    // are allowed through when the coordinator AI decides create_request.
    if (decision.action === 'create_request' && coordinator.onlyAsks(cleanText)) {
      decision = /已(?:经)?(?:记下|记进|新建|新开|创建|加进|另起)/.test(decision.reply || '')
        ? { ...decision, action: 'answer', reply: '这句我先当成问题来答，没有新开任务。要我动手的话，直接说一声就行。' }
        : { ...decision, action: 'answer' };
    }
    // What the AI thinks is worth remembering goes into every later prompt of this project, so it is never saved on its own:
    // the person sees it under the reply and keeps it with one press (「记住」, coordinator:remember), never by typing a command.
    // A choice for the person (coordinator-choice.js): a decision card under the reply, one press answers it.
    const offers = { ...(decision.memoryNote ? { memoryOffer: decision.memoryNote } : {}), ...(decision.choice ? { choice: decision.choice } : {}) };

    // 3. Execute the routed action cleanly.
    const tuningPrefix = tuning.descriptions.length ? '（已同步调整习惯：' + tuning.descriptions.join('；') + '）\n' : '';
    let replyMsg = null;
    if (decision.action === 'route_existing' && decision.targetRequestId) {
      const target = requests.find(r => r.id === decision.targetRequestId);
      if (target) {
        if (images?.length) services.attachments.save(target.id,images);
        // Still being done: the words go into it, as they do from its floor. Before 2026-12-24 only the reply said so and nothing was kept.
        const still = openForRouting(project.folder, requests).some(r => r.id === target.id);
        const kept = still && !coordinator.onlyAsks(cleanText);
        const through = gated ? await throughGate(project.folder, target, decision, cleanText, source.id) : null;
        // what the AI said it would do is never left standing when it was not done (2026-12-27: 「我现在就转给研究层」, and nothing went)
        if (through) decision.reply += '\n\n' + through.text;
        else if (!kept) decision.reply += still ? '\n（这句没有往那边转。要我转，说一声「转过去」。）' : '\n（那条已经收尾了，没有再转过去。要接着改，说一声我另开一条。）';
        else {
          services.projectStore.attachSupplement(project.folder, target.id, { id: source.id, text: decision.instruction || cleanText });
          await supplyFloor(project.folder, target.id, decision.instruction || cleanText);
          tellPhone('requests', target.id);
        }
        replyMsg = services.projectStore.appendMessage(project.folder, {
          role: 'coordinator',
          kind: 'route',
          requestId: target.id,
          ...spoken(tuningPrefix, decision),
          ...offers,
          route: { requestId: target.id, title: target.text.slice(0, 60), ...(through || kept ? { instruction: decision.instruction || cleanText } : {}) },
          ...(through?.same ? await pendingCardsOf(project.folder, null).then(p => p.cards.filter(c => c.request === target.id)).then(needs => (needs.length ? { needs } : {})).catch(() => ({})) : {}),
          tuningApplied: tuning.descriptions,
        });
      }
    }
    if (!replyMsg && decision.action === 'propose' && decision.suggestions && decision.suggestions.length) {
      replyMsg = services.projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'propose',
        ...spoken(tuningPrefix, decision),
        ...offers,
        suggestions: decision.suggestions,
        tuningApplied: tuning.descriptions,
      });
    }
    let created = null;
    if (!replyMsg && decision.action === 'create_request') {
      const reqText = decision.requestText || cleanText;
      const item = await submitRequest(project.folder, reqText, images, floor, cleanText, null, decision.mode === 'fast' ? 'fast' : 'plan', decision.floor || null);
      created = item;
      replyMsg = services.projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'created',
        requestId: item.id,
        ...spoken(tuningPrefix, decision),
        ...offers,
        route: { requestId: item.id, title: item.text.slice(0, 60), mode: item.lane === 'fast' ? 'fast' : 'plan' },
        tuningApplied: tuning.descriptions,
      });
    }
    if (!replyMsg) {
      // A progress question, or an answer that says something waits for the person: what waits hangs under it as cards with a
      // recommendation each (the AI only writes words; 2026-12-03 the person saw a plain list and nothing to press).
      const pending = waiting || (coordinator.statusQueryScope(cleanText) === 'project' || pendingCards.mentionsPending(decision.reply)
        ? await pendingScopeOf(project.folder, cleanText, floor || null)
          .then(sc => sc.missing ? null : pendingCardsOf(project.folder, sc.floor)).catch(() => null) : null);
      replyMsg = services.projectStore.appendMessage(project.folder, {
        role: 'coordinator',
        kind: 'answer',
        ...spoken(tuningPrefix, decision),
        ...offers,
        tuningApplied: tuning.descriptions,
        ...(pending?.cards.length ? { needs: pending.cards } : {}),
      });
    }

    if (attachmentKey && replyMsg?.kind === 'propose') services.attachments.attachFrom(attachmentKey,replyMsg.id);
    calmNotify(project.folder, 'coordinator_reply', '项目总管回复了你', replyMsg.text.slice(0, 90));
    send('coordinator:changed', { folder: project.folder });
    return { created, hub: await projectHubView(project.folder), reply: replyMsg, state: appState() };
  }

  // One sentence said to a floor, answered by whoever suits it (floor-talk.js askFloor). promptOf(mayHandUp) -> the prompt;
  // `label`: what the run is called in the usage list.
  function floorAnswer(project, f, { text, attachmentKey, open, label, promptOf }) {
    const lead = exclude => { try { return services.building.offices.job(floorTalk.leadKind(f.template), exclude, 'talk'); } catch { return null; } };
    return floorTalk.askFloor({ text, attached: Boolean(attachmentKey), server: serverless(text), quick: quickFloorJob, lead,
      ask: async (j, { mayHandUp, handedUp }) => {
        doing.say(handedUp ? '这句要多想一想，转给 ' + providers.provider(j.provider).name : '正在请这一层的 AI 回你');
        const prompt = promptOf(mayHandUp);
        const result = await runAI(j.provider, prompt, { folder: project.folder, purpose: project.name + ' · ' + f.name + ' · ' + label, serverTalk: text,
          ...chatReferenceOptions(attachmentKey, j.provider), model: j.model, ...(mayHandUp ? { level: 'light' } : {}),
          secret: secretOf(j.provider), timeout: CHAT_MS, silence: mayHandUp ? 60000 : 90000 });
        const said = floorTalk.parseFloorOutput(result.tail, open, f, { mayHandUp });
        return said && (said.handUp ? said : { ...said, known: prompt });
      } });
  }

  // One turn said straight to a floor: a plain new task with nothing open here is written down at once; anything else is one run
  // of the AI with the say on this floor, which answers, adds to an open request of this floor or writes a new one here.
  async function floorTurn(project, f, cleanText, images, quickTuning, attachmentKey) {
    const folder = project.folder;
    const before = await callIn(folder, 'request.list', { all: true });
    const open = openForRouting(folder, before).filter(r => floorFor(folder, r.id) === f.id);
    const changed = () => { send('floors:changed', { folder }); tellPhone('requests', null); };
    if (f.template === 'ops') {
      const mine = services.building.floors.say(folder, f.id, { role: 'user', text: cleanText, attachmentKey });
      let reply = '', known = null;
      if (!attachmentKey && /^(?:请)?(?:帮我)?(?:现在|立即|马上)?(?:检查|巡检|跑一次|更新简报)(?:一下|一次)?[吧。！!]?$/u.test(cleanText.trim())) {
        services.building.recurring.run(folder, f, 'once').catch(() => {});
        reply = '已开始按这一层的规则立刻巡检，稍等片刻就能在下面看到新简报。';
      } else if (!attachmentKey && f.routine?.schedule?.action === 'work' && /^(?:请)?(?:我)?(?:批准|授权|同意)(?:这条|一下)?(?:例行|定时)?(?:任务|开工|授权)?(?:吧|了)?[。！!]?$/u.test(cleanText.trim())) {
        // 例行授权: only the native dialog grants it; these words just open it
        try {
          reply = await routineWork.authorize(folder, f)
            ? '已批准。到点会自动新建需求并开工，做完只开合并请求；超出范围会停下来告诉你。想收回，去「授权记录」里撤销。'
            : '好，先不批准。到点不会自动开工，只会提醒你。';
        } catch (error) { reply = error.message; }
      } else if (!attachmentKey && f.routine && /^(?:请)?(?:先)?(?:暂停|停一下|停下|停止|先别查了?)(?:巡检|检查|例行)?(?:吧|一下)?[。！!]?$/u.test(cleanText.trim())) {
        // (2026-12-02) 暂停 / 恢复 were buttons under the floor; said here they are done, not just answered
        f.routine.enabled = false; services.building.recurring.cancel(folder, f); f.routine.status = 'paused'; services.building.floors.save();
        reply = '已暂停定期检查。想接着查，说「恢复」。';
      } else if (!attachmentKey && f.routine && /^(?:请)?(?:恢复|重新开始|继续|接着查|开启)(?:巡检|检查|例行)?(?:吧|一下)?[。！!]?$/u.test(cleanText.trim())) {
        f.routine.enabled = true; f.routine.status = 'scheduled'; services.building.floors.save();
        reply = '已恢复定期检查，按原来的时间接着查。';
      } else {
        const isQuestion = /[？?]$/.test(cleanText) || /^(?:怎么|为什么|最近|上次|什么|多少|看下|汇报|状态)/.test(cleanText);
        // 「好的」「谢谢」这类应答不是新的关注点，不要拿它替换掉用户之前说的重点
        const ack = /^(?:好|好的|嗯|嗯嗯|收到|谢谢|多谢|ok|okay|行|可以|知道了|明白)[。！!~～]*$/iu.test(cleanText.trim());
        // 「暂停巡检」「改成每天 9 点」是在改开关和时间，不是关注点：不记成重点，由这一层的 AI 回答怎么改
        const setting = /暂停|停止|停一下|别再|恢复巡检|重新开始|开启巡检|关闭巡检|改成每|改到.{0,6}点|几点/.test(cleanText);
        if (!attachmentKey && !isQuestion && !ack && !setting && f.routine) {
          const noteText = require('../floor-materials').cleanNoteText(cleanText, 600);
          if (noteText) {
            f.routine.note = noteText;
            services.building.floors.save();
          }
        }
        const got = await floorAnswer(project, f, { text: cleanText, attachmentKey, open: [], label: '例行对话',
          promptOf: mayHandUp => floorTalk.floorPrompt({ projectName: project.name, floor: f, level: floorLevel(folder, f), view: null, open: [], userMessage: cleanText, roomLog: services.projectStore.roomLog, folder, mayHandUp }) });
        const decision = got ? got.value : null;
        if (got?.from && decision?.reply) decision.reply += '\n（' + standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答）';
        known = decision?.known;
        if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
        const last = f.routine?.reports?.at(-1);
        reply = decision?.reply || (!isQuestion && !ack && !setting && f.routine?.note
          ? '记住了，之后的例行巡检简报会重点关注：' + f.routine.note
          : last ? [last.body, last.note].filter(Boolean).join('\n').slice(0, 600) : '这一层正在按计划值守，还没有新的变化简报。说「现在检查」可立刻跑一次。');
      }
      const floorReply = services.building.floors.say(folder, f.id, { role: 'floor', ...spoken('', { reply, known }), request: null });
      changed();
      return { created: null, reply: null, floorReply, state: appState(), fromMessage: mine };
    }
    if (!require('../design-chat').feedback(folder) && !open.length && coordinator.explicitTaskRoute(cleanText, [], quickTuning)) {
      const item = await submitRequest(folder, cleanText, images, f.id, cleanText, null, 'auto');
      changed();
      return { created: item, reply: null, floorReply: null, state: appState() };
    }
    doing.say('正在看这一层的进度');
    const view = projectBrief(folder, before.map(item => ({ ...item, pr: services.prState(item.id) }))).floors.find(x => x.id === f.id) || null;
    const stopped = await stopReasons.text(folder, { floor: f.id }).catch(() => '');
    const standing = ['软件查到的实情：' + await stopWork.standing(folder, f.id), gates.note(open)].filter(Boolean).join('\n');
    const got = await floorAnswer(project, f, { text: cleanText, attachmentKey, open, label: '层内对话',
      promptOf: mayHandUp => floorTalk.floorPrompt({ projectName: project.name, floor: f, level: floorLevel(folder, f), view, open, standing, stopped, userMessage: cleanText, roomLog: services.projectStore.roomLog, folder, mayHandUp }) });
    let decision = got ? got.value : null;
    if (got?.from && decision?.reply) decision.reply += '\n（' + standInWords(got.from) + providers.provider(got.job.provider).name + ' 代答）';
    if (attachmentKey && !decision) throw new Error('这次还没能读完附件，请重试；附件保留在输入框里');
    const who = got ? providers.provider(got.job.provider).name : '';
    const mine = services.building.floors.say(folder, f.id, { role: 'user', text: cleanText, attachmentKey });
    const gated = decision && ['route_existing', 'resume'].includes(decision.action) && open.find(r => r.id === decision.targetRequestId && gates.waiting(r.id));
    const through = gated ? await throughGate(folder, gated, decision, cleanText, mine.id) : null;
    if (through) decision = { ...decision, action: 'answer', reply: decision.reply + '\n\n' + through.text };
    else decision = await stopDecision(folder, cleanText, decision, f.id, open, stopped);
    // A pure question or a bare 「继续」 said on a floor is only answered; polite actionable requests are allowed through.
    if (decision && (decision.action === 'create_request' || decision.action === 'route_existing')
        && coordinator.onlyAsks(cleanText)) {
      const claims = /已(?:经)?(?:补进|补充|记下|记进|新建|新开|创建|加进|另起)/.test(decision.reply || '');
      decision = { ...decision, action: 'answer', reply: decision.reply && !claims ? decision.reply : floorTalk.plainStatus(view) };
    }
    let created = null, request = gated?.id || null, landed = null, reply = decision ? decision.reply : floorTalk.plainStatus(view) + (stopped ? '\n' + await stopReasons.plain(folder, { floor: f.id }) : '');
    if (decision?.action === 'create_request') {
      created = await submitRequest(folder, decision.requestText || cleanText, images, f.id, cleanText, null, decision.mode === 'fast' ? 'fast' : 'plan');
      request = created.id;
    } else if (decision?.action === 'route_existing') {
      const target = open.find(r => r.id === decision.targetRequestId);
      const supplementText = decision.instruction || cleanText;
      if (images) services.attachments?.save(target.id, images);
      services.projectStore.attachSupplement(folder, target.id, { id: mine.id, text: supplementText });
      await supplyFloor(folder, target.id, supplementText);
      request = target.id;
      landed = landedAt(folder, target);
      reply = reply || '已补进「' + coordinator.quoteTitle(target.text) + '」。';
    }
    const replyRequest = request || view?.steps?.request || null;
    const floorReply = services.building.floors.say(folder, f.id, { role: 'floor', ...spoken('', { reply, known: decision?.known }), who, ...(landed ? { landed } : {}), request: replyRequest });
    changed();
    return { created, reply: null, floorReply, state: appState() };
  }

  // A supplement added to a request of a research, survey or writing floor reaches that floor's run at once (a stuck one starts
  // again with it); a supplement said in the project chat or picked on a route-ask card is handed over the same way as one said on
  // the floor itself (2026-12-01: only the floor's own talk did this, the other two only wrote it down).
  // where a sentence that was added to a request landed: written under the reply, whatever the AI said itself (halt-line.css .landed)
  function landedAt(folder, target) {
    const f = realFloor(folder, services.building.floors.floorOf(folder, target.id)?.id), level = f && floorLevel(folder, f);
    return { requestId: target.id, title: target.text.slice(0, 60), floor: f ? (level ? level + 'F ' : '') + f.name : '' };
  }

  async function supplyFloor(folder, request, note) {
    const f = services.building.floors.floorOf(folder, request);
    if (!f) return;
    if (f.template === 'research') {
      const rs = services.building.research.get(request);
      if (rs && !services.building.research.running(request)) {
        if (rs.ask?.kind === 'stuck' || !rs.roadmap || rs.pivotTransfer?.error) {
          await services.building.research.retry(request, { note });
          services.building.research.resume(request);
        } else {
          services.building.research.supply(request, { note });
          if (!rs.ask && rs.status !== 'done') services.building.research.resume(request);
        }
      }
    } else if (f.template === 'survey' || f.template === 'writing') {
      const ds = services.building.documents.get(request);
      if (ds && !services.building.documents.running(request) && ds.status !== 'done' && !ds.waitingForTicket) {
        services.building.documents.supply(folder, request, { note });
      }
    }
  }

  // 这句话里有几件事、各该放哪类层：问总管用的轻量 AI 一次（request-split.js）。一眼就是一处小改动、或短短一句开发上的事不问；没有 AI、超时或读不出来
  // 返回 null，调用方按以前的关键词规则放。
  async function splitWords(folder, text) {
    if (coordinator.smallChange(text) || !requestSplit.worthAsking(text)) return null;
    try {
      doing.say('正在看这句话里有几件事');
      const answer = await quickAnswer(requestSplit.splitPrompt(text, services.building.floors.data.projects[folder]?.floors || []),
        { folder, purpose: path.basename(folder) + ' · 看这句话里有几件事', fallback: coordinatorJobFor(folder), timeout: 45000 });
      return answer === null ? null : requestSplit.parseSplit(answer);
    } catch { return null; }
  }

  // 这句话还是不是这条需求自己的事（request-scope.js）：先用大纲的目标和模块名快判，拿不准再问总管用的轻量 AI；出错当作是。
  async function outsideRequest(folder, request, text, title) {
    const state = await callIn(folder, 'work.state', { request }).catch(() => null);
    const info = { title, goal: state?.goal || '', modules: Array.isArray(state?.modules) ? state.modules : [] };
    return (await requestScope.checkScope(text, info, async prompt => {
      const answer = await quickAnswer(prompt, { folder, purpose: path.basename(folder) + ' · 判断是否超出这条需求', fallback: coordinatorJobFor(folder) });
      return answer === null ? 'unsure' : answer;
    })) === 'out';
  }

  // 超出范围的一句话交回项目总管：另开一条新需求（放在同一层），总管对话里说一句；人定了「先列建议」就出一张勾选卡片。
  // 返回 { request, title, created, proposed, message, item }，原需求一个字都不加。
  async function spinOff(folder, request, title, text) {
    const short = coordinator.quoteTitle(title);
    const floor = services.building.floors.floorOf(folder, request)?.id || null;
    const newText = requestScope.spinOffText(text, title);
    if (services.projectStore.get(folder).pacing.proposeFirst) {
      const message = services.projectStore.appendMessage(folder, { role: 'coordinator', kind: 'propose', requestId: request,
        text: '这句和「' + short + '」不是一件事，没有补进去。按你定的「先列建议」，勾上就另开一条：',
        suggestions: [{ title: Array.from(text.trim()).slice(0, 24).join(''), text: newText, mode: 'plan', reason: '从「' + short + '」里提出', ...(floor ? { floorId: floor } : {}) }] });
      send('coordinator:changed', { folder });
      return { request, title: short, created: null, proposed: true, message };
    }
    const item = await submitRequest(folder, newText, null, floor, text, null, 'auto');
    const message = services.projectStore.appendMessage(folder, { role: 'coordinator', kind: 'created', requestId: item.id,
      text: '这句和「' + short + '」不是一件事，没有补进去，已另开一条新需求。',
      route: { requestId: item.id, title: item.text.slice(0, 60), mode: item.lane === 'fast' ? 'fast' : 'plan' } });
    send('coordinator:changed', { folder });
    return { request, title: short, created: { id: item.id, title: coordinator.quoteTitle(item.text) }, proposed: false, message, item };
  }

  async function spinOffIfOutside(folder, request, text) {
    if (!folder) return null;
    const item = await callIn(folder, 'request.get', { request }).catch(() => null);
    if (!item?.text) return null;
    if (!(await outsideRequest(folder, request, text, item.text))) return null;
    return spinOff(folder, request, item.text, text);
  }

  async function launchSuggestions(folder, messageId, indices, fast = false) {
    const p = services.projectStore.get(folder);
    const msg = p.messages.find(m => m.id === messageId);
    if (!msg || !Array.isArray(msg.suggestions) || !msg.suggestions.length) throw new Error('找不到这组建议任务');
    if (!Array.isArray(indices) || !indices.length) throw new Error('请先勾选至少一条建议任务');
    if (indices.some(i => !Number.isInteger(i) || i < 0 || i >= msg.suggestions.length)) throw new Error('建议任务的选择有误');
    const chosenIndices = [...new Set(indices)];
    const pending = chosenIndices.filter(i => !(msg.suggestions[i].launched && msg.suggestions[i].requestId));
    if (!pending.length) return [];
    const items = await requireBackend().request('request.submit_suggestions', {
      folder, message_id: messageId,
      suggestions: pending.map(index => ({ index, text: msg.suggestions[index].text })),
    });
    const created = services.projectStore.markSuggestionsLaunched(folder, messageId, items.map((item, position) => {
      const index = pending[position];
      return { ...item, index, mode: fast ? 'fast' : msg.suggestions[index].mode };
    }));
    if (created.length) {
      const swarmAsked = swarmPending.get(messageId) || services.projectStore.takeSwarmPending(folder, messageId, { clear: false });
      const inheritSwarm = swarmAsked && (Date.now() - (swarmAsked.at || 0) < 24 * 3600000);
      if (inheritSwarm) {
        for (const item of created) {
          services.swarmStore.set(item.id, swarmAsked.n, Date.now(), swarmAsked.scope || null);
          noteQuotaStart(item.id);
        }
      }
      // 每条落到自己那一层：卡片上记了层的（总管拆出来的 floor，或从某层另开的 floorId）照它放，楼里没有就加一层；没记的按关键词。
      const grown = [];
      for (const item of created) {
        services.attachments?.attachFrom(messageId,item.id);
        const s = msg.suggestions[item.index] || {};
        const where = (services.building.floors.data.projects[folder]?.floors || []).some(f => f.id === s.floorId && f.state !== 'done') ? s.floorId : null;
        try {
          item.place = await services.building.placed(folder, item, where, item.text, where ? null : (s.floor || null));
        } catch { item.place = { floor: null, template: 'build', auto: false }; }
        if (item.place?.added) grown.push(item.place.added.name);
        services.memory.noteRequest(item.text);
        tellPhone('requests', item.id);
      }
      const label = c => c.place?.template && c.place.template !== 'build' ? (requestSplit.LABEL[c.place.template] || '') : '开发层';
      services.projectStore.appendMessage(folder, {
        role: 'report',
        kind: 'batch_launched',
        requestId: created[0].id,
        text: '已根据你的勾选创建 ' + created.length + ' 条任务：' + created.map(c => '「' + c.text.slice(0, 22) + '」→ ' + label(c)).join('、') + '。'
          + (grown.length ? '楼里原来没有' + [...new Set(grown)].join('、') + '，已经加上。' : ''),
      });
      if (inheritSwarm) {
        const latestMsg = services.projectStore.get(folder).messages.find(m => m.id === messageId);
        if (!latestMsg || latestMsg.suggestions.every(s => s.launched && s.requestId)) {
          swarmPending.delete(messageId);
          services.projectStore.takeSwarmPending(folder, messageId, { clear: true });
        }
        await swarmMark(folder, created.map(c => c.id), swarmAsked.n, swarmAsked.note || null, null, swarmAsked.scope || null)
          .catch(e => swarmSay(folder, '没有记下 /swarm：' + e.message));
      }
    }
    send('coordinator:changed', { folder });
    return created;
  }

  return { launchSuggestions, spinOffIfOutside, supplyFloor, offerPrep, processTurn, intentFloors, assistantAct };
}
module.exports = { create };
