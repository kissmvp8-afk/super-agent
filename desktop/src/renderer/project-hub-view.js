'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.ProjectHubView = factory;
})(globalThis, { mount: function mount(services) {
  const { ui, $, show, narrow, reducedMotion, floorItems, roomFloorEntries, refresh, openOutline, loadRepoStrip, api,
    syncStage, el, undoX, plainError, mendNow, folderOfCard, link, markSeen, openAttention,
    goOnWith, decideOnBoard, loadProjects, goTo, runAutopilotPlan, runPlanner, answerNode, designContext, button,
    openGithub, showToast, renderAutopilot, loadFloors, prepCard, landedChip, choiceCard, roomRecords, pinButton,
    pendingCoordinatorBubbles, roomHistoryFor, loadOlderRoom, roomFoldNode, roomFloorNode,
    renderRoomSide, projectsSoon } = services;

  // ---- Phase 1: Project Overview (attention buckets) & Project Coordinator Hub (standing brief, bounded memory, pacing) ----
  let projectHub = null;
  let overviewBucket = null;   // null = pills only (compact), or 'waiting' | 'review' | 'working' | 'done' | 'archived'
  let hubOpen = true;
  let hubTab = 'chat';         // 'chat' | 'brief'
  let hubError = '';
  let hubNote = '';
  let lastHubKey = '', roomLast = '';
  const uncheckedSuggestions = new Set();   // preserve the person's choices when a background report redraws the hub
  const submittingSuggestions = new Set();

  function nearChatBottom(scroller) { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140; }

  function syncScrollBottom() {
    const btn = ui.scrollBottom;
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (!btn || !scroller) return;
    const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const overflowing = scroller.scrollHeight - scroller.clientHeight > 80;
    show(btn, overflowing && gap > 140 && !services.atHome && Boolean(services.state.project));
  }
  {
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (scroller) scroller.addEventListener('scroll', syncScrollBottom, { passive: true });
    window.addEventListener('resize', syncScrollBottom, { passive: true });
    if (ui.scrollBottom) {
      ui.scrollBottom.addEventListener('click', () => {
        scrollChatScroll(false);
        if (!narrow.matches && ui.input) ui.input.focus();
      });
    }
  }

  // 「新消息」线 (new-line.js): above the first thing said here since the person last looked; the room opens at it
  // var: renderProjectHub may run before this line on start-up
  var roomLine = window.NewLine.make({ scroller: ui.chatScroll,
    showing: () => !services.atHome && hubTab === 'chat' && ui.projectHub.offsetParent !== null });
  // atLine: the room itself moves on, so it stops at that line while the person has not moved; without it (they sent something, they
  // pressed 回到底部) it goes all the way
  function scrollChatScroll(instant = false, atLine = false) {
    const scroller = ui.chatScroll || $('chat-scroll') || ui.messages;
    if (!scroller) return;
    if (!atLine) roomLine.release();
    const top = atLine ? roomLine.rest() : scroller.scrollHeight;
    if (instant || reducedMotion()) scroller.scrollTop = top;
    else scroller.scrollTo({ top, behavior: 'smooth' });
    requestAnimationFrame(syncScrollBottom);
  }

  function syncChatEmpty() {
    const items = services.lastItems ? floorItems(services.lastItems) : [];
    const msgs = (projectHub && projectHub.messages) || [];
    // the first words on their way (waiting for the 总管) already make the room not empty: the box glides down at once (chat-paper.css)
    const folder = services.state.project?.folder;
    const sending = Boolean(services.projectQueue && (services.projectQueue.currentEntry()?.item?.folder === folder || services.projectQueue.waiting().some(e => e.item.folder === folder)));
    const hasHub = Boolean(services.state.project && projectHub && (msgs.length || sending || roomFloorEntries().length || (hubOpen && hubTab === 'brief')));
    show(ui.empty, items.length === 0 && !services.selectedFloor && !hasHub);
    requestAnimationFrame(syncScrollBottom);
  }

  const shortTitle = text => { const t = Array.from(String(text || '').trim().split(/\r?\n/)[0]); return t.length ? (t.length > 12 ? t.slice(0, 11).join('') + '…' : t.join('')) : '这条任务'; };
  async function openById(requestId, planningOnly = false) {
    const folder = services.state.project?.folder;
    if (!services.requestsById.has(requestId)) await refresh();
    const item = services.requestsById.get(requestId);
    if (item && folder === services.state.project?.folder) return openOutline(item, false, planningOnly === true);
  }

  async function loadProjectHub({ skipUnchanged = false } = {}) {
    loadRepoStrip();
    if (!services.state.project || !api.projectHub) {
      projectHub = null;
      renderProjectHub();
      return;
    }
    try {
      const folder = services.state.project.folder;
      const hub = await api.projectHub();
      if (folder !== services.state.project?.folder || hub && hub.folder !== folder) return;
      if (skipUnchanged && projectHub && JSON.stringify(hub) === JSON.stringify(projectHub)) return;
      if (takeHub(folder, hub)) syncStage();
      renderProjectHub();
    } catch { /* non-blocking */ }
  }
  // the conversation just read becomes the one shown; true when the main area has to look again (its designs changed)
  function takeHub(folder, hub) {
    projectHub = hub;
    const nextDesigns = Array.isArray(hub?.designs) ? hub.designs : [], nextIssue = hub?.designError || null;
    const designChanged = services.designFolder !== folder || JSON.stringify(nextDesigns) !== JSON.stringify(services.designData) || nextIssue !== services.designIssue;
    const hadDesign = services.designData.length > 0;
    services.designFolder = folder; services.designData = nextDesigns; services.designIssue = nextIssue;
    // An unrelated chat refresh must not invalidate a curve/manuscript fetch already in flight.
    return designChanged && Boolean(hadDesign || services.designData.length || services.designIssue || /设计|海报|标志|画册|界面/.test(services.state.project?.name || ''));
  }

  // Only what the person set by saying it in the input box, each with × to undo; nothing to set here by hand.
  function pacingChips(hub) {
    const chips = el('div', 'hub-chips');
    const p = hub.pacing || {};
    if (p.maxParallel) {
      const c = el('span', 'hub-chip', '最多同时做 ' + p.maxParallel + ' 个');
      c.append(undoX('不再限制', () => updatePacing({ maxParallel: null })));
      chips.append(c);
    }
    if (p.notifyMode === 'quiet') {
      const c = el('span', 'hub-chip', '不弹提醒');
      c.append(undoX('恢复提醒', () => updatePacing({ notifyMode: 'action_only' })));
      chips.append(c);
    }
    if (p.proposeFirst) {
      const c = el('span', 'hub-chip', '先列建议再开工');
      c.append(undoX('不用先列建议', () => updatePacing({ proposeFirst: false })));
      chips.append(c);
    }
    // 「这条先放 3 天」: each request set aside, with the day it comes back; × brings it back now.
    for (const s of hub.snoozes || []) {
      const d = new Date(s.until);
      const title = Array.from(s.title || '').length > 14 ? Array.from(s.title).slice(0, 13).join('') + '…' : (s.title || '一条需求');
      const c = el('span', 'hub-chip', '先放着：「' + title + '」· ' + (d.getMonth() + 1) + '月' + d.getDate() + '日提醒');
      if (api.unsnoozeRequest) c.append(undoX('现在就拿回来', () => unsnooze(s.id)));
      chips.append(c);
    }
    return chips;
  }

  async function unsnooze(id) {
    hubError = '';
    hubNote = '';
    try {
      projectHub = await api.unsnoozeRequest(id);
      hubNote = '拿回来了。';
      renderProjectHub();
    } catch (error) {
      hubError = plainError(error);
      renderProjectHub();
    }
  }

  async function updatePacing(patch) {
    hubError = '';
    hubNote = '';
    try {
      projectHub = await api.saveProjectPacing(patch);
      hubNote = '改好了。';
      renderProjectHub();
    } catch (error) {
      hubError = plainError(error);
      renderProjectHub();
    }
  }

  // The requests this coordinator message opened (one it wrote down, or the suggestions you ticked), each with where it stands now.
  function threadStateOf(id) {
    const item = services.requestsById.get(id);
    if ((services.state.working || []).some(w => String(w.request) === String(id)) || item?.planning) return 'live';
    const w = item?.work, o = item?.outline;
    if (w && (w.applied || w.finished)) return 'done';
    if ((w && w.defer_person) || (o && o.versions && !o.approved)) return 'ask';
    return 'idle';
  }
  function openedThreads(m) {
    const rows = [];
    const add = (id, title, index) => { if (id && !rows.some(r => r.id === String(id))) rows.push({ id: String(id), title: services.requestsById.get(id)?.text || title, state: threadStateOf(id), index }); };
    if (m.kind === 'created' && m.route?.requestId) add(m.route.requestId, m.route.title);
    (Array.isArray(m.suggestions) ? m.suggestions : []).forEach((s, i) => { if (s.launched && s.requestId) add(s.requestId, s.title || s.text, i); });
    return rows;
  }

  // 待你处理 as cards under the assistant's words (pending-cards.js): one question, each option with what it does, the recommended one
  // marked. A card whose entry has left 待你处理 (answered here, on the board or on the phone) folds to one line. An option that needs a
  // sentence of why first opens a box for it, like the cards on the request page.
  const needsAnswered = new Map(), needDrafts = new Map(), needsBusy = new Set(), needOpen = new Set();
  function needsCards(m) {
    const list = el('div', 'needs-cards');
    for (const c of m.needs) list.append(needCard(c));
    return list;
  }
  // One 待你处理 card (pending-cards.js), drawn as a decision card (room.js): options one per line with what happens, the
  // recommended one marked with its reason, one tap decides, and once decided the chosen line keeps its tick (2026-12-11 用户).
  function needCard(c) {
    const live = services.district.items.find(x => x.id === c.id);
    const answer = needsAnswered.get(c.id);
    const doneText = answer ? null : (services.district.ids && !live ? '已处理' : null);
    if (c.trouble && live?.trouble && !answer) {   // 出错：断在哪的图，一个按钮
      const box = el('div', 'decision-card need room-card');
      box.dataset.need = c.id;
      box.append(...(c.where ? [el('div', 'tag', c.where)] : []), window.TroubleFigure.card({ t: live.trouble, small: true, onGo: () => mendNow(live.trouble, { folder: folderOfCard(live) }),
        more: [link('去看看', () => { markSeen([live.id]); openAttention(live); })] }));
      return box;
    }
    // 卡片上只放一两句；原文（论文评估的理由、递单的一串要求……）点开看（2026-12-04 用户：太长显示不全又点不开）
    let more = null;
    if (c.detail && !answer && !doneText) {
      more = document.createElement('details');
      more.className = 'more need-detail';
      if (needOpen.has(c.id)) more.open = true;
      more.addEventListener('toggle', () => { if (more.open) needOpen.add(c.id); else needOpen.delete(c.id); });
      more.append(el('summary', '', '看完整内容'), el('div', 'need-detail-body', c.detail));
    }
    const draft = needDrafts.get(c.id);
    let draftNode = null;
    if (draft) {
      draftNode = el('div', 'decision-draft');
      const why = document.createElement('input');
      why.placeholder = '哪里不行？说一句就好，再点一次这个选项就退回';
      why.maxLength = 500;
      why.value = draft.text;
      why.dataset.draftKey = 'need:' + c.id;
      why.setAttribute('aria-label', '哪里不行');
      why.addEventListener('input', () => { draft.text = why.value; });
      draftNode.append(why);
    }
    return window.Room.card({ id: c.id, tag: c.where, question: c.question, why: c.why, options: c.options,
      recommended: Number.isInteger(c.recommended) ? c.recommended : null, chosen: answer ? answer.choice : null, doneText,
      busy: needsBusy.has(c.id), more, draft: draft ? { choice: draft.choice, node: draftNode } : null, onChoose: i => chooseNeed(c, i) });
  }
  async function chooseNeed(c, i) {
    const o = c.options[i], a = o.act, live = services.district.items.find(x => x.id === c.id);
    if (needsBusy.has(c.id)) return;
    if (a.do === 'open' || a.do === 'fix') {   // fix: only once its picture is gone, there is nothing left to press
      if (live) { markSeen([live.id]); await openAttention(live); }
      else if (c.request) openById(c.request);
      return;
    }
    let reason = null;
    if (a.do === 'answer' && a.why) {
      const draft = needDrafts.get(c.id);
      if (!draft || draft.choice !== i || !draft.text.trim()) {
        needDrafts.set(c.id, { choice: i, text: draft?.text || '' });
        renderProjectHub();
        document.querySelector('[data-draft-key="need:' + CSS.escape(c.id) + '"]')?.focus();
        return;
      }
      reason = draft.text.trim();
    }
    needsBusy.add(c.id); hubError = ''; renderProjectHub();
    try {
      if (a.do === 'answer') await api.answerDecision(c.request, a.card, a.choice, reason);
      else if (!live) throw new Error('这件事已经变了，打开「待你处理」看看现在的样子');
      else if (a.do === 'go-on') { if (await goOnWith([{ request: c.request, folder: folderOfCard(live) }]) === 'open') return; }
      else await decideOnBoard(live, a.value);
      needsAnswered.set(c.id, { choice: i, label: o.label });
      needDrafts.delete(c.id);
      await refresh();
      await loadProjects();
    } catch (error) { hubError = plainError(error); }
    finally { needsBusy.delete(c.id); renderProjectHub(); }
  }

  const routingChoices = new Set();   // route-ask cards being answered
  let githubPublishing = false;
  const actingOn = new Set();
  ui.projectHub.addEventListener('click', async event => {
    const b=event.target.closest('[data-project-intake]');
    if (!b || b.disabled) return;
    const c=projectHub?.messages.find(m=>m.projectCard?.id===b.dataset.projectIntake)?.projectCard;
    if (!c) return;
    b.disabled=true;
    const folder=projectHub.folder;
    try {
      const made=await api.ideaCard(b.dataset.intakeAction,c.scope,{id:c.id,version:Number(b.dataset.version)});
      if (services.state.project?.folder!==folder && services.state.project?.folder!==made.folder) return;
      if (made.folder && made.project !== c.scope) await goTo(made.folder,null);
      else if (made.request) {
        await goTo(folder,made.request,null,{page:true});   // the planning below starts from its page
        if (!c.research && services.outlineState?.planner && !services.outlineState.latest && !services.outlineState.running && services.state.providers.some(p=>p.chosen && p.ready))
          await (services.state.autopilot ? runAutopilotPlan() : runPlanner('draft'));
      }
      else await refresh();
    } catch(error) { if(services.state.project?.folder===folder) {hubError=plainError(error);renderProjectHub();} }
    finally { b.disabled=false; }
  });
  function renderCoordinatorMessage(m) {
    const box = el('div', 'hub-msg ' + m.role + (m.role === 'user' ? '' : ' has-ava'));
    box.dataset.id = m.id;
    const who = m.role === 'user' ? '你' : m.role === 'report' ? '进展简报' : '项目总管';
    const head = el('div', 'hub-msg-head');
    head.append(el('span', null, who));
    if (m.role !== 'user' && window.Room) box.append(window.Room.avatar(null));
    // the requests it names in 「」 are blue pills; the ones it just opened hang under its words (thread-links.js)
    const threads = window.ThreadLinks;
    // a card pushed on its own (card-push.js) says its question in words too, for the phone and the notification; here the card
    // right under it already says it, so the words keep only their first clause (2026-12-11 减负)
    const words = Array.isArray(m.needs) && m.needs.length && /^新来.{0,8}等你处理：/.test(m.text || '') ? m.text.split('：')[0] + '。' : m.text;
    // (2026-12-13) a progress report is a card: its first sentence, in plain words, is the headline; the rest sits under it
    const cut = m.role === 'report' ? String(words || '').search(/[。！？!?]/) : -1;
    const lead = cut > 0 && cut < 80 && String(words).slice(cut + 1).trim() ? String(words).slice(0, cut + 1) : '';
    const body = lead ? String(words).slice(lead.length).trim() : words;
    const written = m.role === 'coordinator' && !lead ? answerNode(m, null) : null;
    const said = written ? el('div', 'hub-msg-text') : threads && m.role !== 'user' ? threads.textNode(body, [...services.requestsById.values()], openById) : el('div', 'hub-msg-text', body);
    if (written) said.append(written);
    if (m.halt) { box.append(head, window.HaltLine.node(m.id, m.halt)); return box; }
    // 「已问某项目」：在答案上面，点它就去那个项目（ask-across.js）
    const asked = (Array.isArray(m.across) ? m.across : []).map(a => {
      const at = services.projectsCache.find(p => p.cityId === a.project), tag = el('button', 'asked-across', '已问「' + a.name + '」的总管' + (a.floor ? ' · 看的是' + a.floor : ''));
      tag.type = 'button';
      tag.disabled = !at;
      tag.title = at ? '打开「' + a.name + '」' : '这个项目不在列表里了';
      tag.addEventListener('click', () => goTo(at.folder, null));
      return tag;
    });
    if (lead) { const card = el('div', 'rep-card'); card.append(el('div', 'rep-head', lead), said); box.append(head, card); }
    else box.append(head, ...asked, said);
    // 你说的话右下角一个小勾：记进项目对话的都已经交到项目总管手里，是两个蓝勾（read-ticks.js）
    if (m.role === 'user' && window.ReadTicks) box.lastChild.append(window.ReadTicks.node(m.seen));
    const opened = threads && m.role === 'coordinator' ? openedThreads(m) : [];
    if (opened.length) box.append(threads.listNode(opened, openById));
    if (m.projectCard && window.ProjectCard) {
      const card=el('div');card.innerHTML=window.ProjectCard.html(m.projectCard);box.append(card);
    }

    window.DesignWall?.chat(box, m, designContext());

    // 项目总管拿不准这句话是补进没做完的需求还是另起一条：问一句，两个按钮
    if (m.kind === 'route-ask' && m.routeAsk) {
      const title = m.routeAsk.title || '那条需求';
      if (m.routeAnswered === 'add' || m.routeAnswered === 'new') {
        box.append(el('div', 'note route-done', m.routeAnswered === 'add' ? '已补进「' + title + '」' : '已另起一条新需求'));
      } else if (!m.routeAnswered && api.routeChoice) {
        const folder = projectHub.folder, row = el('div', 'hub-suggest-actions');
        const choose = choice => async () => {
          if (routingChoices.has(m.id)) return;
          routingChoices.add(m.id); hubError = ''; renderProjectHub();
          try { await api.routeChoice({ message: m.routeAsk.message, choice }); if (services.state.project?.folder === folder) await refresh(); }
          catch (error) { if (services.state.project?.folder === folder) hubError = plainError(error); }
          finally { routingChoices.delete(m.id); if (services.state.project?.folder === folder) renderProjectHub(); }
        };
        const busy = routingChoices.has(m.id);
        row.append(button('补进「' + title + '」', 'primary', choose('add'), busy), button('另起新需求', 'secondary', choose('new'), busy));
        box.append(row);
      }
    }
    // 「放到 GitHub 上」 said to the assistant: the yes is this button (it builds a private repository and uploads the folder)
    if (m.kind === 'github-offer' && m.githubOffer) {
      if (services.ghProject?.link) box.append(el('div', 'note route-done', '已放到 GitHub 上：' + services.ghProject.link.owner + '/' + services.ghProject.link.repo));
      else if (api.githubPublish) {
        const row = el('div', 'hub-suggest-actions');
        if (!services.ghProject?.login) row.append(button('先登录 GitHub', 'secondary', () => openGithub(true)));
        row.append(button(githubPublishing ? '正在建…' : '建私有仓库并上传', 'primary', async () => {
          githubPublishing = true; hubError = ''; renderProjectHub();
          try {
            const made = await api.githubPublish(m.githubOffer.name);
            await loadRepoStrip();
            showToast('已放到 GitHub 上' + (made.left && made.left.length ? '，有 ' + made.left.length + ' 个像密钥的文件留在电脑上没上传' : ''));
          } catch (error) { hubError = plainError(error); }
          finally { githubPublishing = false; renderProjectHub(); }
        }, githubPublishing || !services.ghProject?.login));
        box.append(row);
      }
    }
    // The assistant's offer (拆楼, 托管调高, which floor to add): its button is the user's yes; once done only the words stay.
    if (m.action && (m.action.confirm || m.action.do === 'choose')) {
      if (m.action.done) box.append(el('div', 'note route-done', m.action.done));
      else if (api.assistantAct) {
        const row = el('div', 'hub-suggest-actions'), busy = actingOn.has(m.id);
        const go = pick => async () => {
          if (actingOn.has(m.id)) return;
          actingOn.add(m.id); hubError = ''; renderProjectHub();
          try { const r = await api.assistantAct(m.id, pick); if (r?.state) services.state = r.state; renderAutopilot(); await loadFloors(); await refresh(); }
          catch (error) { hubError = plainError(error); }
          finally { actingOn.delete(m.id); renderProjectHub(); }
        };
        if (m.action.do === 'choose') (m.action.choices || []).forEach((c, i) => row.append(button(c.label || '这个', i ? 'secondary' : 'primary', go(i), busy)));
        else row.append(button(m.action.label || '确认', 'primary', go(null), busy));
        box.append(row);
      }
    }
    // 开工前准备: one card, every choice guessed and filled in, one button (2026-12-02)
    if (m.kind === 'prep' && m.prep) {
      if (m.prep.done) box.append(el('div', 'note route-done', m.prep.done));
      else if (api.assistantPrep) box.append(prepCard(m));
    }
    if (m.route?.landed) box.append(landedChip(m.route));
    else if (m.route && m.route.requestId && !(opened.length && m.kind === 'created')) {
      const row = el('div', 'hub-suggest-actions');
      row.append(button(m.kind === 'route' ? '打开原任务处理' : '打开这条任务', 'secondary', () => openById(m.route.requestId)));
      box.append(row);
    } else if (m.role === 'report' && Array.isArray(m.links) && m.links.length) {
      // 直达: one button per request the report talks about (a summary of the time away can name several)
      const row = el('div', 'hub-suggest-actions');
      const many = m.links.length > 1;
      for (const link of m.links) row.append(button(many ? (link.label || '查看') + ' · ' + shortTitle(services.requestsById.get(link.requestId)?.text) : (link.label || '查看这条任务'), 'secondary', () => openById(link.requestId)));
      box.append(row);
    } else if (m.role === 'report' && m.requestId) {
      const row = el('div', 'hub-suggest-actions');
      row.append(button('查看这条任务', 'secondary', () => openById(m.requestId)));
      box.append(row);
    }

    if (Array.isArray(m.needs) && m.needs.length) box.append(needsCards(m));
    // 总管觉得值得记住的一句：一个「记住」按钮，不用打字（2026-12-11，原来要回一句「记住：……」）
    if (m.role === 'coordinator' && m.memoryOffer) {
      if (m.memoryKept) box.append(el('div', 'note route-done', '已记住：' + m.memoryOffer));
      else if (api.rememberOffer) {
        const row = el('div', 'hub-memory-offer');
        row.append(el('span', 'hub-memory-offer-text', '要我记住这条吗：' + m.memoryOffer));
        row.append(button('记住', 'secondary', async () => {
          hubError = '';
          try { await api.rememberOffer(m.id); await refresh(); }
          catch (error) { hubError = plainError(error); renderProjectHub(); }
        }));
        box.append(row);
      }
    }
    // 总管出的选择题（coordinator-choice.js，2026-12-18 用户：选择题而不是填空题）：一张决定卡片，点一个选项就替你说出来
    if (m.role === 'coordinator' && m.choice && Array.isArray(m.choice.options) && m.choice.options.length && !/^\s*:::\s*fork/m.test(m.body || '')) box.append(choiceCard(m));

    if (Array.isArray(m.suggestions) && m.suggestions.length) {
      const folder = projectHub.folder;
      const card = JSON.stringify([folder, m.id]);
      const submitting = submittingSuggestions.has(card);
      const list = el('div', 'hub-suggest-list');
      const boxes = [];
      m.suggestions.forEach((s, idx) => {
        if (opened.some(t => t.index === idx)) return;   // already opened: it hangs under the words above instead
        const label = el('label', 'hub-suggest-item' + (s.launched ? ' launched' : ''));
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        const key = JSON.stringify([folder, m.id, idx]);
        // 写代码时发现的范围外的事（scope-propose）默认不勾，人勾了才另开；其余建议默认全勾。这个集合记的是人改过的勾。
        const optIn = m.kind === 'scope-propose';
        if (s.launched) uncheckedSuggestions.delete(key);
        cb.checked = !s.launched && (optIn ? uncheckedSuggestions.has(key) : !uncheckedSuggestions.has(key));
        cb.disabled = Boolean(s.launched || submitting);
        cb.addEventListener('change', () => {
          if (cb.checked === optIn) uncheckedSuggestions.add(key);
          else uncheckedSuggestions.delete(key);
        });
        boxes.push({ idx, cb });
        const meta = el('div', 'hub-suggest-meta');
        const floorName = { survey: '调研层', research: '研究层', writing: '写作层', build: '开发层' }[s.floor] || '';
        meta.append(el('strong', null, s.title + (s.launched ? '（已创建）' : '') + (s.mode === 'fast' ? ' · 快车道' : ' · 规划') + (floorName ? ' · ' + floorName : '')),
          el('span', 'note', s.reason || s.text));
        label.append(cb, meta);
        list.append(label);
      });
      if (list.children.length) box.append(list);
      const hasPending = m.suggestions.some(s => !s.launched);
      if (hasPending) {
        const actions = el('div', 'hub-suggest-actions');
        actions.append(button(submitting ? '正在创建…' : '一键创建已选任务', 'primary', async () => {
          if (submittingSuggestions.has(card)) return;
          const pickedIdx = boxes.filter(b => b.cb.checked && !b.cb.disabled).map(b => b.idx);
          if (!pickedIdx.length) { hubError = '请先勾选至少一条建议任务'; renderProjectHub(); return; }
          submittingSuggestions.add(card);
          hubError = '';
          hubNote = '';
          renderProjectHub();
          try {
            const res = await api.launchSuggestions(m.id, pickedIdx, false);
            if (services.state.project?.folder !== folder) return;
            projectHub = res.hub;
            hubNote = res.created.length ? '已创建 ' + res.created.length + ' 条任务。' : '所选任务已创建。';
            await refresh();
          } catch (error) {
            if (services.state.project?.folder === folder) hubError = plainError(error);
          } finally {
            submittingSuggestions.delete(card);
            if (services.state.project?.folder === folder) renderProjectHub();
          }
        }, submitting));
        box.append(actions);
      }
    }
    return box;
  }

  // Under each thing the 总管 or a floor said (2026-12-16, like Claude / ChatGPT): 复制 · 钉到白板 · 单聊 (a floor's words), each
  // an icon with its name on hover (2026-12-24), quiet until you point at the message. The pin keeps its own class (.room-pin), the e2e and the board rely on it.
  // its words: an answer with blocks as the plain words it also has, a report with its headline; never the time stamp or the folded 「用了 N 步」
  const recordOf = node => roomRecords().find(x => x.id === node.dataset.id)?.text || '';
  function saidIn(node) {
    const said = node.querySelector('.answer-slot, .rep-card') && recordOf(node);
    if (said) return said;
    const words = node.querySelector('.hub-msg-text')?.cloneNode(true);
    words?.querySelectorAll('.ws-fold, .room-time').forEach(n => n.remove());
    return words?.textContent || '';
  }
  function messageActs(node, item) {
    const row = el('div', 'msg-acts');
    const COPY = '复制这段话';
    let back = 0;
    // 复制 turns into a tick (or a cross) for a moment, then back
    const say = (state, label) => {
      copy.classList.toggle('done', state === 'done'); copy.classList.toggle('failed', state === 'failed');
      copy.title = label; copy.setAttribute('aria-label', label);
    };
    const copy = window.IconButton('copy', COPY, async e => {
      e.stopPropagation();
      // what was said, not the question on the card under it; a card alone has only its question
      const words = saidIn(node).trim() || node.querySelector('.decision-card .question')?.textContent.trim() || recordOf(node).trim();
      try { await window.CopyText.copy(words); say('done', '已复制'); }
      catch { say('failed', '没能复制'); }
      clearTimeout(back);
      back = setTimeout(() => say('', COPY), 1600);
    }, 'msg-act msg-copy');
    copy.append(window.Icon('check', 'is-ok'), window.Icon('x', 'is-no'));
    row.append(copy, pinButton(node, item));
    const face = node.querySelector(':scope > .room-ava-btn');
    if (face) {
      row.append(window.IconButton('chat', face.title, e => { e.stopPropagation(); face.click(); }, 'msg-act msg-talk'));
    }
    return row;
  }

  function renderProjectHub() {
    if (!ui.projectHub || window.ResearchCharts.afterDrag(ui.projectHub, renderProjectHub)) return;
    const msgs = (projectHub && projectHub.messages) || [];
    // Full-height conversation with the Project Assistant directly above the composer; hidden only when empty (on chat tab)
    // or while talking directly to a picked floor.
    const pend = pendingCoordinatorBubbles();   // said but not answered yet (插话)
    const floorSaid = services.state.project && projectHub && !services.atHome ? roomFloorEntries() : [];
    if (projectHub && !msgs.length && !pend.length && !floorSaid.length) window.TalkIn?.freshIds('hub:' + projectHub.folder, []);
    if (!services.state.project || !projectHub || (!msgs.length && !pend.length && !floorSaid.length && (!hubOpen || hubTab === 'chat'))) {
      show(ui.projectHub, false);
      ui.projectHub.replaceChildren();
      syncChatEmpty();
      return;
    }
    show(ui.projectHub, true);
    syncChatEmpty();
    if (!hubOpen) {
      ui.projectHub.className = 'project-hub compact';
      const last = msgs[msgs.length - 1];
      const left = el('div', 'hub-title-row');
      left.append(el('span', 'hub-title', '聊天室'), el('span', 'note', last ? last.text.slice(0, 40) : ''));
      ui.projectHub.replaceChildren(left, button('展开', 'secondary', () => { hubOpen = true; renderProjectHub(); }));
      return;
    }

    ui.projectHub.className = 'project-hub' + (hubTab === 'brief' ? ' in-brief' : '');
    // (2026-12-17) one quiet menu instead of two rows of tabs: how much of the room to show (全部 / 精简 / 只看结果, room-fold.js) and the
    // 项目简报 page. Closed, it is a single word at the right — the mode, or 「回到对话」 on the 简报 page.
    const head = el('div', 'hub-head');
    const tabChanged = services.hubTabShown !== undefined && services.hubTabShown !== hubTab;
    services.hubTabShown = hubTab;
    const view = document.createElement('details');
    view.className = 'hub-view';
    const summary = document.createElement('summary');
    const modeWord = window.RoomFold ? window.RoomFold.LABELS[services.roomFoldMode] : '对话';
    summary.textContent = hubTab === 'brief' ? '项目简报' : modeWord;
    if (services.hubWordShown !== undefined && services.hubWordShown !== summary.textContent) summary.classList.add('swap');   // the word itself changes: it slides in
    services.hubWordShown = summary.textContent;
    summary.title = '聊天室显示多少，或者看项目简报';
    const menu = el('div', 'hub-view-menu');
    menu.setAttribute('role', 'menu');
    const pick = (cls, label, on, tip, run) => {
      const b = el('button', cls + (on ? ' on' : ''), label);
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(on));
      if (tip) b.title = tip;
      b.addEventListener('click', () => closeView(run));
      menu.append(b);
      return b;
    };
    if (window.RoomFold) for (const id of window.RoomFold.MODES) {
      pick('room-fold-mode', window.RoomFold.LABELS[id], hubTab === 'chat' && services.roomFoldMode === id,
        { all: '各层的每一句、递单和幕后都摆出来', brief: '各层的过程折成一行，只留它最后一句', result: '只看你、总管、等你定的事和各层的结论' }[id],
        () => { services.roomFoldMode = id; hubTab = 'chat'; hubError = ''; hubNote = ''; try { localStorage.setItem('room.fold', id); } catch { /* only a convenience */ } renderProjectHub(); });
    }
    else pick('hub-tab', '对话', hubTab === 'chat', '', () => { hubTab = 'chat'; renderProjectHub(); }).dataset.tab = 'chat';
    menu.append(el('span', 'hub-view-sep'));
    pick('hub-tab', '项目简报', hubTab === 'brief', '目标、约束和这个项目定下的事', () => { hubTab = 'brief'; hubError = ''; hubNote = ''; renderProjectHub(); }).dataset.tab = 'brief';
    // closing plays the menu out (shrinks back toward the word) before the choice redraws the room
    // whether it is open is said at the click, not when the animation or the later toggle event is through: a redraw in between
    // would bring the menu back the way it was (2026-12-22)
    function closeView(then) {
      services.hubViewOpen = false;
      const a = window.Motion?.animate(menu, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: .96, translate: '0 -3px' }], { duration: 'exit', easing: 'in' });
      const done = () => { view.open = false; then?.(); };
      if (a) a.finished.then(done, done); else done();
    }
    summary.addEventListener('click', e => { if (view.open) { e.preventDefault(); closeView(); } else services.hubViewOpen = true; });
    view._close = closeView;   // a tap anywhere else closes it (one listener for the page, below)
    view.addEventListener('keydown', e => { if (e.key === 'Escape' && view.open) { e.stopPropagation(); closeView(); summary.focus(); } });
    // the room redraws often (new words, live progress): an open menu stays open across a redraw, without playing its entrance again
    if (services.hubViewOpen) { view.open = true; view.classList.add('kept'); }
    view.addEventListener('toggle', () => { if (!view.open) view.classList.remove('kept'); });
    view.append(summary, menu);
    head.append(view);
    if (hubTab === 'brief') {
      const back = button('回到对话', 'hub-tab hub-back', () => { hubTab = 'chat'; hubError = ''; hubNote = ''; renderProjectHub(); });
      back.dataset.tab = 'chat';
      head.prepend(back);
    }

    // Keep the actual summary under the pointer when the coordinator refreshes mid-click.
    const currentHead = ui.projectHub.querySelector('.hub-head');
    const key = JSON.stringify([projectHub.folder, hubTab, services.roomFoldMode]);
    head.dataset.key = key;
    const nodes = [currentHead?.dataset.key === key ? currentHead : head, pacingChips(projectHub)];
    if (hubError) nodes.push(el('div', 'error', hubError));
    if (hubNote) nodes.push(el('div', 'note', hubNote));

    if (hubTab === 'chat') {
      const oldStream = ui.projectHub.querySelector('.hub-stream');
      const before = window.TalkIn?.snap([ui.messages, oldStream]);   // where each bubble stood (talk-in.js)
      const scrollTop = ui.chatScroll.scrollTop, follow = nearChatBottom(ui.chatScroll);
      if (!lastHubKey.startsWith(projectHub.folder + ':')) roomLine.open('room:' + projectHub.folder);
      const stream = el('div', 'hub-stream');
      const history = roomHistoryFor();
      if (history.loaded ? history.hasMore : projectHub.room?.hasMore) {
        const more = button(history.busy ? '正在读取更早的消息…' : '加载更早的消息', 'secondary room-load-earlier', loadOlderRoom);
        more.disabled = history.busy; stream.append(more);
      }
      if (history.error || projectHub.room?.error) stream.append(el('div', 'note', history.error || projectHub.room.error));
      if (!msgs.length && !pend.length && !floorSaid.length) {
        stream.append(el('div', 'note', '在下面的输入框里说就行：新需求会直接记下；问进度、列一串待办，项目总管会在这里回你。句首打 @ 可以直接交给某一层。'));
      } else {
        // the 总管's words and every floor's, in the order they were said (2026-12-11: one chat room)
        const room = [...roomRecords().filter(m => m.to === null).map(m => ({ at: window.TalkBreak.timeOf(m), seq: m.seq, key: m.id, coord: m })), ...floorSaid]
          .map((e, i) => ({ ...e, i })).sort((a, b) => (a.at || 0) - (b.at || 0) || (a.seq || 0) - (b.seq || 0) || a.i - b.i);
        const opens = window.TalkBreak.walker();   // each new conversation starts under a thin wavy line with its time
        // (2026-12-11, like the chat apps people use every day) the same speaker saying several things in a row is one group:
        // face and name on the first, the rest tuck under it; a new speaker, a card or a few minutes' pause starts a new group
        let last = null;
        const shown = window.RoomFold ? window.RoomFold.fold(room, services.roomFoldMode) : room;
        const newFrom = roomLine.plan(shown.map(e => (e.fold ? { at: e.fold.from, to: e.fold.to, quiet: !e.fold.said && !e.fold.handoffs }
          : { at: e.coord ? e.at : window.TalkBreak.timeOf(e), mine: (e.coord || e.said)?.role === 'user', quiet: Boolean(e.backstage) })));
        const lineAbove = (i, at) => {   // the 「新消息」 line, the time of a new conversation, or both in one
          if (i !== newFrom && !at) return;
          stream.append(i === newFrom ? roomLine.node('div', at) : window.TalkBreak.node(at));
          last = null;
        };
        // 主线瘦身（room-fold.js，2026-12-16 参考 t3code）：同一层连着说的过程话、递单、幕后折成一行，它最后那句留着
        for (const [i, e] of shown.entries()) {
          if (e.fold) {
            lineAbove(i, opens({ at: e.fold.from }));
            stream.append(roomFoldNode(e.fold)); last = null; continue;
          }
          lineAbove(i, opens(e.coord || { at: e.at }));
          const node = e.coord ? renderCoordinatorMessage(e.coord) : roomFloorNode(e);
          const who = e.coord ? (e.coord.role === 'user' ? 'user' : e.coord.role === 'coordinator' ? 'coord' : null)
            : e.said ? (e.said.role === 'user' ? 'user' : 'floor:' + e.floor.id) : null;
          const when = e.coord ? window.TalkBreak.timeOf(e.coord) : e.at;
          const plain = who && !node.querySelector('.decision-card, .hub-suggest, .city-decide, .project-card');
          if (plain && last && last.who === who && when && last.when && when - last.when < 5 * 60e3) node.classList.add('cont');
          if (plain && when) {
            const t = new Date(when), stamp = el('span', 'room-time', String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'));
            node.querySelector('.hub-msg-text')?.append(stamp);
          }
          last = plain ? { who, when } : null;
          // what the 总管 or a floor said, and a card waiting on you, can be pinned to the 白板
          if (node.classList.contains('has-ava') && node.dataset.id) {
            node.append(messageActs(node, () => {
              const q = node.querySelector('.decision-card .question');
              const text = q ? q.textContent : saidIn(node);
              const name = node.querySelector('.room-name')?.textContent || node.querySelector('.hub-msg-head span')?.textContent || '';
              return { id: 'msg:' + node.dataset.id, ref: node.dataset.id, kind: q ? 'decision' : 'note', title: q ? name + ' · 等你定' : name, text,
                tone: e.floor ? 't-' + (e.floor.template || 'build') : '' };
            }));
          }
          stream.append(node);
        }
        roomLast = room.length ? room[room.length - 1].key + ':' + (room[room.length - 1].ticket?.status || '') : '';
        stream.append(...pend);
      }
      if (tabChanged || (lastHubKey && !lastHubKey.startsWith(projectHub.folder + ':'))) stream.classList.add('tab-in');   // another tab, another project
      nodes.push(stream);
      window.AnswerView.swap(ui.projectHub, nodes);
      if (services.roomSide) renderRoomSide();
      const hubKey = projectHub.folder + ':' + roomLast + ':' + pend.length;
      const folder = projectHub.folder;
      if (hubKey !== lastHubKey) {
        const isFirst = !lastHubKey || !lastHubKey.startsWith(folder + ':');
        lastHubKey = hubKey;
        const sent = pend.some(n => !before?.has(n.dataset.id));
        if (sent && !isFirst) roomLine.release();
        if (isFirst || follow || sent || roomLine.pinned()) scrollChatScroll(isFirst || Boolean(window.TalkIn), true);
        else ui.chatScroll.scrollTop = scrollTop;
      } else ui.chatScroll.scrollTop = roomLine.pinned() ? roomLine.rest() : scrollTop;
      roomLine.look();
      // Finish the redraw before the next paint; a delayed frame could scroll a different project or flash an unanimated bubble.
      window.TalkIn?.play(stream, before, 'hub:' + folder, [ui.messages], ui.chatScroll);
      const focusedDesignMessage = window.DesignWall?.focusTarget(services.designJump, folder, performance.now());
      if (focusedDesignMessage) {
        const target = stream.querySelector('[data-id="' + CSS.escape(focusedDesignMessage) + '"]');
        target?.classList.add('dw-highlight');
        roomLine.release();
        target?.scrollIntoView({block: 'center'});
      }
      return;
    }

    if (hubTab === 'brief') {
      const box = el('div', 'hub-form' + (tabChanged ? ' tab-in' : ''));
      const goalIn = document.createElement('input');
      goalIn.value = projectHub.brief.goal || '';
      goalIn.maxLength = 300;
      goalIn.placeholder = '一句话说说这个项目要做成什么样（以后每个需求都会带上）';
      const verifyIn = document.createElement('input');
      verifyIn.value = projectHub.brief.verify || '';
      verifyIn.maxLength = 1000;
      verifyIn.placeholder = '比如：每次交工前把测试跑一遍，确保没有报错';
      const redIn = document.createElement('textarea');
      redIn.rows = 2;
      redIn.value = projectHub.brief.redlines || '';
      redIn.maxLength = 3000;
      redIn.placeholder = '比如：缺密钥或缺文件时先停下说明缺什么，不要自己编';
      const briefSave = button('保存', 'primary', async () => {
        hubError = '';
        hubNote = '';
        try {
          projectHub = await api.saveProjectBrief({
            goal: goalIn.value, verify: verifyIn.value, redlines: redIn.value, extra: projectHub.brief.extra || '',
          });
          hubNote = '存好了，以后的规划和开发都会照着做。';
          renderProjectHub();
        } catch (error) { hubError = plainError(error); renderProjectHub(); }
      });

      const mem = projectHub.memory || { index: '', lines: 0, bytes: 0, maxLines: 200, maxBytes: 25600, topics: [] };
      const nearLimit = mem.lines >= 160 || mem.bytes >= 20000;
      const meter = el('div', 'hub-meter' + (nearLimit ? ' warn' : ''),
        `项目记忆（已用 ${mem.lines} / ${mem.maxLines} 行，写满会自动把旧的收起来）`);
      const memIn = document.createElement('textarea');
      memIn.rows = 4;
      memIn.value = mem.index || '';
      memIn.placeholder = '- 这个项目定下来的事，比如：金额一律按分存';
      const memSave = button('保存记忆', 'secondary', async () => {
        hubError = '';
        hubNote = '';
        try {
          const res = await api.saveProjectMemory({ index: memIn.value, revision: mem.revision });
          projectHub = res;
          hubNote = res.compacted ? '写满了，旧的已经自动收起来。' : '存好了。';
          renderProjectHub();
        } catch (error) { hubError = plainError(error); renderProjectHub(); }
      });

      const field = (labelText, control) => {
        const f = el('label', 'hub-field');
        f.append(el('span', null, labelText), control);
        return f;
      };
      box.append(
        field('项目目标', goalIn),
        field('交工前要自己检查什么', verifyIn),
        field('缺东西时怎么办', redIn),
        el('div', 'hub-suggest-actions'),
        meter,
        memIn,
        el('div', 'hub-suggest-actions'),
      );
      box.querySelectorAll('.hub-suggest-actions')[0].append(briefSave);
      const pits = (services.state.gotchas || []).length;
      box.querySelectorAll('.hub-suggest-actions')[1].append(memSave, link('查找与管理记忆' + (pits ? '（含避坑 ' + pits + ' 条）' : ''), () => window.MemoryPage.open('project')));

      if (mem.topics && mem.topics.length) {
        const topicsBox = el('div', 'hub-topics');
        topicsBox.append(el('span', 'note', '收起来的旧记忆（用到时会自动带上，共 ' + mem.topics.length + ' 条）：'));
        for (const t of mem.topics) {
          const row = el('div', 'hub-topic-row');
          row.append(el('span', null, t.title), link('删除', async () => {
            try { projectHub = await api.saveProjectMemory({ removeTopicId: t.id, revision: mem.revision }); renderProjectHub(); }
            catch (error) { hubError = plainError(error); renderProjectHub(); }
          }));
          topicsBox.append(row);
        }
        box.append(topicsBox);
      }
      nodes.push(box);
      ui.projectHub.replaceChildren(...nodes);
      return;
    }

  }

  if (api.onCoordinatorChanged) {
    let refreshing = false, again = false;
    api.onCoordinatorChanged(async (message) => {
      projectsSoon();   // a project card written or filled in, a question the 总管 asked: what waits on the first page and in the capsule changes
      if (message?.folder && services.state.project?.folder && message.folder !== services.state.project.folder) return;
      // Keep one read in flight and process the last change even during a burst.
      if (refreshing) { again = true; return; }
      refreshing = true;
      try {
        do {
          again = false;
          await loadProjectHub({ skipUnchanged: true });
        } while (again);
      } finally { refreshing = false; }
    });
  }

  return { openById, loadProjectHub, roomLine, renderProjectHub, get projectHub() { return projectHub; },
    set projectHub(value) { projectHub = value; }, get hubOpen() { return hubOpen; },
    set hubOpen(value) { hubOpen = value; }, get hubTab() { return hubTab; }, set hubTab(value) { hubTab = value; },
    get lastHubKey() { return lastHubKey; }, set lastHubKey(value) { lastHubKey = value; }, nearChatBottom,
    syncChatEmpty, scrollChatScroll, takeHub, shortTitle, actingOn, get hubError() { return hubError; },
    set hubError(value) { hubError = value; } };
} });
