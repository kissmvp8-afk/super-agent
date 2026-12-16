'use strict';
// 「/」命令主进程执行引擎（slash-commands.js 的 kind: 'action'），电脑与手机共用（main.js coordinatorTurn）。
// 不经过 AI 猜意思，直接调用各科研与工程子系统，支持：
//   · 模型与编排：/model /effort /plan /review /stop /resume /snooze /pr /swarm-status
//   · 调研与文献：/survey (new/frame/verify/cite/depth/gemini)、/research
//   · 立项与实验：/exp (seed/retry/ablation/mock-review/power/record/direction/joint/pivot/end)、/rerun、/machine
//   · 写作与审稿：/paper (revise/format/blind/review/checklist/disclosure/evidence)、/rebuttal、/submit
//   · 导出与同步：/export (brief/pdf/zip/repro/prisma/prereg/obsidian)、/report
//   · 状态与协作：/status (概览 + pending/tickets/cost/quota/backstage)、/memory /remember、/mode、/help
const fs = require('node:fs');
const path = require('node:path');
const tuning = require('./request-tuning');
const deliveryEta = require('./renderer/delivery-eta');
const slashCmds = require('./slash-commands');

const short = (text, n = 24) => { const s = String(text || '').split(/\r?\n/)[0].trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const DOC = new Set(['writing', 'survey']);

function splitSub(args) {
  const raw = String(args || '').trim();
  if (!raw) return { sub: '', rest: '' };
  const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(raw);
  return { sub: m[1].toLowerCase(), rawSub: m[1], rest: (m[2] || '').trim() };
}

function make(deps) {
  const { projectStore, send, hubView, appState, callIn, openForRouting, floorFor, building, worker, submitRequest, processTurn,
    tunings, etaOf = async () => null, runAI = null, secretOf = () => null, now = () => Date.now(),
    settings = null, habitStore = null, usage = null, liveQuota = null, swarmStore = null,
    cancelPlanning = null, snoozeTurn = null, pendingCardsOf = null, prState = null, openArtifact = null } = deps;

  // Bind pending tuning to the routeAsk message id (with folder fallback for legacy callers); never leak on unrelated turns.
  const pendingByMessage = new Map();
  const pendingByFolder = new Map();

  async function answer(folder, said, text, extra = {}, floor = null) {
    projectStore.appendMessage(folder, { role: 'user', text: said, ...(floor ? { floor } : {}) });
    const reply = projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text });
    send('coordinator:changed', { folder });
    return { hub: await hubView(folder), reply, created: null, state: appState(), ...extra };
  }
  function note(folder, text) {   // a line said later, when background work (a review) comes back
    projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', text });
    send('coordinator:changed', { folder });
  }
  const all = folder => callIn(folder, 'request.list', { all: true }).catch(() => []);
  async function floorsOf(folder) {
    const ids = (await all(folder)).map(r => r.id);
    return building.floors.list(folder, ids);
  }
  const floorName = f => (f.level ? f.level + ' 楼' : '') + '「' + f.name + '」';
  // The newest open request on this floor (or in the project): request.list is newest first.
  async function latestOpen(folder, floor) {
    const open = openForRouting(folder, await all(folder));
    return open.find(r => !floor || floorFor(folder, r.id) === floor) || null;
  }

  function findFloor(floors, ctxFloor, template) {
    if (ctxFloor) {
      const f = floors.find(x => x.id === ctxFloor);
      return f && (!template || f.template === template) ? f : null;
    }
    const list = template ? floors.filter(f => f.template === template) : floors;
    return list.find(f => f.state === 'active') || list[0] || null;
  }

  function pickResearchRoom(floor, query = '') {
    const res = building.research;
    const rooms = (floor?.requests || []).slice().reverse().map(id => ({ id, st: res?.get?.(id) })).filter(x => x.st);
    if (!rooms.length) return null;
    const q = String(query || '').trim().toLowerCase();
    if (!q) return rooms[0];
    const byNum = /^\d+$/.test(q) ? rooms[Number(q) - 1] : null;
    if (byNum) return byNum;
    return rooms.find(x => String(x.st.roadmap?.direction || x.st.goal || x.id).toLowerCase().includes(q)) || rooms[0];
  }

  const docOf = id => { try { return building.documents?.get?.(id) || null; } catch { return null; } };
  const paperOf = id => { const s = docOf(id); return s?.paper ? s : null; };

  function pickPaper(floors, requests, folder, ctxFloor) {
    const onFloor = f => requests.filter(r => floorFor(folder, r.id) === f.id);
    const floor = findFloor(floors, ctxFloor, 'writing');
    if (!floor) return { floor: null, req: null, doc: null };
    const list = onFloor(floor);
    const req = list.find(x => paperOf(x.id)?.status === 'done') || list.find(x => paperOf(x.id)) || null;
    return { floor, req, doc: req ? paperOf(req.id) : null };
  }

  function pickSurvey(floors, requests, folder, ctxFloor) {
    const onFloor = f => requests.filter(r => floorFor(folder, r.id) === f.id);
    const floor = findFloor(floors, ctxFloor, 'survey');
    if (!floor) return { floor: null, req: null, doc: null };
    const req = onFloor(floor).find(x => docOf(x.id)?.template === 'survey') || null;
    return { floor, req, doc: req ? docOf(req.id) : null };
  }

  // ---- /model /effort /plan (with reset & chained modifier support) ---------------------------------------------------------------
  function patchOf(action, args) {
    if (action === 'model') {
      const p = tuning.parseModel(args);
      if (p.error) return p;
      if (p.reset) return { patch: { clearModel: true, stage: p.stage }, text: p.text };
      return { patch: { model: p.model, stage: p.stage }, text: p.text };
    }
    if (action === 'effort') {
      const p = tuning.parseEffort(args);
      if (p.error) return p;
      if (p.reset) return { patch: { clearEffort: true, stage: p.stage }, text: p.text };
      return { patch: { effort: { stage: p.stage, level: p.effort } }, text: p.text };
    }
    const text = String(args || '').trim();
    return text ? { patch: { planOnly: true }, text } : { error: '在 /plan 后面写要做的事，比如「/plan 给项目加一个登录页」。大纲/路线图出来先给你看，你点开工才动手。' };
  }
  function fill(patch, folder, request) {
    if (!patch.effort || patch.effort.stage) return patch;
    const template = building.floors.floorOf(folder, request)?.template || 'build';
    return { ...patch, effort: { ...patch.effort, stage: tuning.HARDEST[template] || 'code' } };
  }
  function saying(patch, entry) {
    if (patch.clearModel) return (patch.stage ? '「' + tuning.STAGE_WORD[patch.stage] + '」的模型覆写已恢复默认。' : '已清除这条需求的模型覆写，恢复自动选模型。');
    if (patch.clearEffort) return (patch.stage ? '「' + tuning.STAGE_WORD[patch.stage] + '」的思考强度已恢复默认。' : '已清除这条需求的思考强度覆写，恢复默认。');
    if (patch.planOnly) return '只出方案：大纲、调研判断或研究路线图出来先给你看，就算是「全交给 AI」也等你确认再往下走。';
    if (patch.model) {
      const usable = deps.available ? deps.available().includes(patch.model.provider) : true;
      return (patch.stage ? '「' + tuning.STAGE_WORD[patch.stage] + '」这一环改用 ' + patch.model.label + '，其他环节照默认。'
        : '这条改用 ' + patch.model.label + '，规划、精读、写代码、实验、写稿都用它；检查、挑毛病和审稿仍由另一家独立把关。')
        + (usable ? '' : '不过它现在没连上，轮到时会照常换一家能用的，并在步骤里写明。');
    }
    const word = tuning.STAGE_WORD[patch.effort.stage];
    return '「' + word + '」这一环改成 ' + patch.effort.level + '，其他环节照默认。'
      + ({ low: '会快一些、省额度。', medium: '', high: '会多想一会儿。', xhigh: '会想得最久，也最费额度。' }[patch.effort.level] || '')
      + (entry ? '需求标签上会写「' + tuning.label(entry) + '」，每一环跑完步骤里有实际用的模型和强度。' : '');
  }
  function parseModifiers(list) {
    const patches = [];
    for (const m of list || []) {
      const p = m.action === 'plan' ? { patch: { planOnly: true } } : patchOf(m.action, m.text);
      if (p.error) return { error: p.error };
      patches.push(p.patch);
    }
    return { patches };
  }
  function applyPatches(folder, ids, patches) {
    let lastEntry = null;
    for (const id of ids) {
      for (const patch of patches) lastEntry = tunings.set(id, fill(patch, folder, id));
    }
    return lastEntry;
  }
  async function modifier(project, slash, ctx) {
    const folder = project.folder, said = ctx.raw;
    const extraMods = parseModifiers(slash.modifiers);
    if (extraMods.error) return answer(folder, said, extraMods.error, {}, ctx.floor);
    const p = patchOf(slash.action, slash.text);
    if (p.error) return answer(folder, said, p.error, {}, ctx.floor);
    const patches = [...extraMods.patches, p.patch];
    if (!p.text) {   // no request named: the newest open one here
      const r = await latestOpen(folder, ctx.floor);
      if (!r) return answer(folder, said, (ctx.floor ? '这一层' : '项目里') + '现在没有在做的需求。在命令后面接上要做的事，比如「/' + slash.action + ' '
        + (slash.action === 'model' ? 'opus ' : slash.action === 'effort' ? 'high ' : '') + '把登录页做完」，新建的那条就用这个设定。', {}, ctx.floor);
      const entry = applyPatches(folder, [r.id], patches);
      const summary = patches.map(pt => saying(fill(pt, folder, r.id), entry)).join(' ');
      return answer(folder, said, '好，「' + short(r.text) + '」' + summary, { tuned: { requests: [r.id] } }, ctx.floor);
    }
    // with a request: the sentence goes to the 总管 as usual; the requests it makes get the setting
    const before = new Set((await all(folder)).map(r => r.id));
    const res = await processTurn(project, p.text, ctx.images, ctx.floor, ctx.ref, ctx.attachmentKey);
    const made = (await all(folder)).map(r => r.id).filter(id => !before.has(id));
    if (res?.created?.id && !made.includes(res.created.id)) made.push(res.created.id);
    if (res?.reply?.kind === 'supplement' && res.reply.requestId && !made.includes(res.reply.requestId)) made.push(res.reply.requestId);
    if (!made.length) {
      const msgId = res?.reply?.routeAsk?.message || (res?.reply?.id === 'ask' ? 'ask' : null);
      const isRouteAsk = Boolean(res?.reply?.kind === 'route-ask' || res?.reply?.routeAsk || res?.reply?.id === 'ask');
      if (isRouteAsk) {
        const record = { patches, at: now() };
        if (msgId) pendingByMessage.set(msgId, record);
        pendingByFolder.set(folder, { ...record, msgId });
        if (res && typeof res === 'object') res.tuned = { requests: [], waiting: true };
      } else if (res && typeof res === 'object') {
        res.tuned = { requests: [], waiting: false };
      }
      return res;
    }
    const entry = applyPatches(folder, made, patches);
    const summary = patches.map(pt => saying(fill(pt, folder, made[0]), entry)).join(' ');
    note(folder, (made.length > 1 ? '这 ' + made.length + ' 条' : '这条') + summary);
    if (res && typeof res === 'object') res.tuned = { requests: made, strippedText: p.text };
    return res;
  }
  function adopt(folder, request, messageId = null) {
    let was = null;
    if (messageId && pendingByMessage.has(messageId)) {
      was = pendingByMessage.get(messageId);
      pendingByMessage.delete(messageId);
      const fRec = pendingByFolder.get(folder);
      if (fRec && fRec.msgId === messageId) pendingByFolder.delete(folder);
    } else if (pendingByFolder.has(folder)) {
      was = pendingByFolder.get(folder);
      pendingByFolder.delete(folder);
      if (was.msgId) pendingByMessage.delete(was.msgId);
    }
    if (!was || now() - was.at > 30 * 60000) return null;
    return applyPatches(folder, [request], was.patches);
  }

  // ---- /research & /survey ----------------------------------------------------------------------------------------------------------
  async function research(project, slash, ctx) {
    const folder = project.folder, text = String(slash.text || '').trim();
    if (!text) return answer(folder, ctx.raw, '查什么？在 /research 后面写上，比如「/research 选哪个向量数据库，比较价格和性能」。', {}, ctx.floor);
    const extraMods = parseModifiers(slash.modifiers);
    if (extraMods.error) return answer(folder, ctx.raw, extraMods.error, {}, ctx.floor);
    const here = ctx.floor && (await floorsOf(folder)).find(f => f.id === ctx.floor);
    const item = await submitRequest(folder, text, ctx.images, here?.template === 'survey' ? here.id : null, text, null, null, 'survey');
    if (extraMods.patches.length) applyPatches(folder, [item.id], extraMods.patches);
    const f = item.place?.floor && (await floorsOf(folder)).find(x => x.id === item.place.floor);
    const where = f ? f.level + ' 楼「' + f.name + '」' : '调研层';
    const res = await answer(folder, ctx.raw, '交给' + where + '先查：「' + short(text, 40) + '」。' + (item.place?.added ? '楼里原来没有调研层，刚加了一层。' : '')
      + '查完带出处交一份结论，楼上的层会顺着楼梯拿到；要接着动手，@ 那一层说一声就行。', {}, ctx.floor);
    return { ...res, created: item };
  }

  async function survey(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    if (!sub || sub === 'new') return research(project, { ...slash, text: sub === 'new' ? rest : slash.text }, ctx);
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const { floor, req, doc } = pickSurvey(floors, requests, folder, ctx.floor);
    if (sub === 'depth') {
      const mode = /^(quick|standard|deep)$/i.exec(rest)?.[1]?.toLowerCase();
      if (!mode) return answer(folder, ctx.raw, '调研深度请写 quick、standard 或 deep，比如「/survey depth deep」。', {}, ctx.floor);
      if (settings?.setSurvey) settings.setSurvey({ depth: mode });
      else if (settings) { settings.surveyDepth = mode; settings.save?.(); }
      return answer(folder, ctx.raw, '调研深度已切换为 ' + mode + '（' + ({ quick: '快速初筛', standard: '标准多库检索', deep: '深度全文精读与持续追踪' }[mode]) + '）。', {}, ctx.floor);
    }
    if (sub === 'verify') {
      if (!rest) return answer(folder, ctx.raw, '在 /survey verify 后面写上 DOI、ISSN 或文献链接，比如「/survey verify 10.1145/3292500.3330919」。', {}, ctx.floor);
      const sp = require('./survey-providers');
      if (typeof sp.verifySource !== 'function') return answer(folder, ctx.raw, '当前环境暂不支持自动 DOI/ISSN 核验。', {}, ctx.floor);
      try {
        const res = await sp.verifySource(rest);
        const lines = ['文献/期刊核验结果（' + short(rest, 50) + '）：'];
        if (res.title) lines.push('· 标题：' + res.title);
        if (res.journal) lines.push('· 刊物：' + res.journal);
        if (res.retracted) lines.push('· ⚠ 警告：该文献已被标记为撤稿（Retracted）！');
        else if (res.verified) lines.push('· 状态：已核验真实存在，未见撤稿记录。');
        else lines.push('· 状态：' + (res.note || res.status || '未能确认收录'));
        return answer(folder, ctx.raw, lines.join('\n'), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '核验失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'cite') {
      if (!rest) return answer(folder, ctx.raw, '在 /survey cite 后面写明要补查的论文、链接或问题，比如「/survey cite 核对 2025 年对比方法的实测指标」。', {}, ctx.floor);
      const fromReq = await latestOpen(folder, ctx.floor);
      if (!fromReq || !building.tickets?.request) return research(project, { ...slash, text: '补查文献：' + rest }, ctx);
      try {
        const t = await building.tickets.request(folder, fromReq.id, { kind: 'literature', text: rest, why: '用户通过 /survey cite 要求核对文献依据' });
        return answer(folder, ctx.raw, t?.id ? '已向调研层递出补文献单（' + t.id.slice(0, 8) + '）：' + short(rest, 50) + '。' : '已在已有记录中找到相关材料并回执。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '没能递出补文献单：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'frame') {
      if (!req || !doc) return answer(folder, ctx.raw, '还没有进行中的调研文稿。先用「/survey new <主题>」发起调研。', {}, ctx.floor);
      const fw = rest ? rest.split(/\s+/)[0] : '';
      const f = doc.framing;
      if (!fw) {
        if (!f) return answer(folder, ctx.raw, '当前调研还没有构题框架，可用「/survey frame PICO」或 SPIDER / SPICE / PCC / 工程 设定。', {}, ctx.floor);
        return answer(folder, ctx.raw, '当前构题框架（' + (f.framework || '未命名') + '）：' + short(f.question || f.core || doc.goal, 80)
          + (f.queries?.length ? '\n检索词：' + f.queries.slice(0, 5).join('；') : ''), {}, ctx.floor);
      }
      try {
        const framingMod = require('./research-framing');
        const nextFraming = framingMod.normalizeFraming({ ...(f || {}), framework: fw, question: rest.slice(fw.length).trim() || f?.question || doc.goal });
        doc.framing = nextFraming;
        building.documents.save(doc);
        return answer(folder, ctx.raw, '已把当前调研构题框架更新为 ' + nextFraming.framework + '。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '更新构题框架失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'gemini') {
      if (!req || !doc) return answer(folder, ctx.raw, '当前没有进行中的调研文稿。', {}, ctx.floor);
      const op = rest.split(/\s+/)[0]?.toLowerCase() || 'status';
      if (op === 'status') {
        const d = doc.deep;
        return answer(folder, ctx.raw, d ? 'Gemini 深度研究状态：' + (d.status || '未知') + (d.reason ? '（' + d.reason + '）' : '') : '当前调研未等待 Gemini 会员扩展。', {}, ctx.floor);
      }
      if (op === 'skip' && building.documents.skipMemberDeepResearch) {
        building.documents.skipMemberDeepResearch(folder, req.id);
        building.documents.start(req.id);
        return answer(folder, ctx.raw, '已跳过 Gemini 会员等待，直接进入本地多库检索与精读。', {}, ctx.floor);
      }
      if (op === 'retry' && building.documents.retryMemberDeepResearch) {
        building.documents.retryMemberDeepResearch(folder, req.id);
        building.documents.start(req.id);
        return answer(folder, ctx.raw, '已重新发起 Gemini 深度研究任务。', {}, ctx.floor);
      }
      return answer(folder, ctx.raw, 'Gemini 操作支持 status / retry / skip，比如「/survey gemini skip」。', {}, ctx.floor);
    }
    // Unrecognized subcommand: treat whole text as a new survey topic (convenient shorthand).
    return research(project, slash, ctx);
  }

  // ---- /review (writing 6-seat panel + research mock-review + build code review) ---------------------------------------------------
  async function review(project, slash, ctx) {
    const folder = project.folder;
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const onFloor = f => requests.filter(r => floorFor(folder, r.id) === f.id);
    let floor = ctx.floor ? floors.find(f => f.id === ctx.floor) : null;
    if (!floor) {   // no @: finished paper first, then research roadmap, then build code
      floor = floors.find(f => f.template === 'writing' && onFloor(f).some(r => paperOf(r.id)?.status === 'done'))
        || floors.find(f => f.template === 'research' && onFloor(f).some(r => building.research?.get?.(r.id)?.roadmap))
        || floors.find(f => f.template === 'build' && onFloor(f).length) || null;
    }
    if (!floor) return answer(folder, ctx.raw, '还没有能审的东西：要等写作层写出论文、研究层拟好路线图，或开发层做出代码。', {}, ctx.floor);
    if (floor.template === 'writing') {
      const r = onFloor(floor).find(x => paperOf(x.id)?.status === 'done') || onFloor(floor).find(x => paperOf(x.id));
      if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有论文可审。', {}, ctx.floor);
      const doc = paperOf(r.id);
      if (doc.status !== 'done' || !doc.paper?.bundle) return answer(folder, ctx.raw, '「' + short(r.text) + '」还在起草或等待核对，完稿交付后再请专家团整篇审稿。', {}, ctx.floor);
      if (building.documents?.running?.(r.id)) return answer(folder, ctx.raw, '「' + short(r.text) + '」正在改稿，等这一轮完成后再审。', {}, ctx.floor);
      building.reviewPaper(folder, r.id, { force: true }).then(
        out => {
          if (out === null) note(folder, '这次没能请专家团审「' + short(r.text) + '」：论文现在不在能审的状态。');
          else {
            const mr = out?.paper?.mockReview;
            const decision = mr?.decision || mr?.editor?.decision || '已完成';
            const cnt = Array.isArray(mr?.comments) ? mr.comments.length : 0;
            note(folder, '「' + short(r.text) + '」审稿专家团已审完：结论「' + decision + '」，共提出 ' + cnt + ' 条意见并已自动进入返修流程（可用 /rebuttal status 查看）。');
          }
        },
        error => note(folder, '专家团没能开审「' + short(r.text) + '」：' + (error?.message || error)));
      return answer(folder, ctx.raw, '请审稿专家团把「' + short(r.text) + '」整篇再审一遍：统计方法、领域、可复现性、因果、伦理、写作各一位，加责任编辑。审完的意见会进返修，结果写在这里。', {}, ctx.floor);
    }
    if (floor.template === 'research') {
      const room = pickResearchRoom(floor, slash.text);
      if (!room || !room.st?.roadmap) return answer(folder, ctx.raw, floorName(floor) + '还没有拟好的研究路线图可以预审。', {}, ctx.floor);
      if (building.research.running(room.id)) return answer(folder, ctx.raw, '研究层正在运行，请先 /stop 暂停后再做立项预审。', {}, ctx.floor);
      const venue = String(slash.text || '').trim() || require('./research-mock-review').planVenue(room.st) || require('./research-mock-review').DEFAULT_VENUE;
      building.research.runMockReview(room.id, venue).then(
        view => {
          const mr = view?.methodology?.mockReview;
          note(folder, '研究路线图「' + short(room.st.goal) + '」立项预审（' + venue + '）已完成：' + (mr?.decision || '已生成评分卡')
            + (mr?.summary ? '。' + short(mr.summary, 160) : ''));
        },
        error => note(folder, '研究路线图立项预审没做成：' + (error?.message || error)));
      return answer(folder, ctx.raw, '已请独立 AI 按 ' + venue + ' 评分卡对研究路线图做立项模拟预审，完成后把结论写在这里。', {}, ctx.floor);
    }
    if (floor.template !== 'build') return answer(folder, ctx.raw, floorName(floor) + '不审代码、路线图或论文。/review 用在开发层、研究层或写作层。', {}, ctx.floor);
    const r = onFloor(floor).find(x => worker.workspace?.(x.id)?.files && fs.existsSync(worker.workspace(x.id).files));
    if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有做出来的代码可查。', {}, ctx.floor);
    if (!runAI || !building.relay) return answer(folder, ctx.raw, '现在叫不到检查的 AI。', {}, ctx.floor);
    const st = await callIn(folder, 'work.state', { request: r.id }).catch(() => null);
    const writers = [...new Set((st?.modules || []).flatMap(m => (m.steps || []).filter(s => s.action === 'write').map(s => s.provider)).filter(Boolean))];
    const cfg = building.relay({ exclude: writers, level: 'hard' });
    const who = cfg.candidates.find(id => cfg.allow(id)) || building.relay({ level: 'hard' }).candidates.find(id => building.relay({ level: 'hard' }).allow(id));
    if (!who) return answer(folder, ctx.raw, '现在没有能用的 AI 来检查，等连上一家再试。', {}, ctx.floor);
    const cwd = worker.workspace(r.id).files;
    const prompt = ['这个文件夹是一条需求做完后的代码（git 仓库，可以用 git log、git diff 看这次改了什么）。',
      '需求：' + String(r.text || '').slice(0, 2000),
      '请只读不改，把这次改动的代码再全面检查一遍：正确性、边界情况、安全、和需求对不对得上、测试是否覆盖。',
      '用中文列出问题，最严重的在前，最多 12 条；每条写在哪个文件哪一行、为什么是问题、怎么改。没发现问题就直说「没发现问题」，不要硬凑。'].join('\n');
    runAI(who, prompt, { mode: 'review', cwd, folder, model: cfg.modelFor(who), level: 'hard', secret: secretOf(who), stage: 'check', exclude: writers,
      purpose: '再审一遍代码 · ' + short(r.text, 20), activity: { folder, request: r.id, step: 'recheck', name: '再审一遍代码' } })
      .then(out => {
        const text = String(out?.output || out?.tail || '').trim();
        note(folder, '「' + short(r.text) + '」的代码再查了一遍：\n' + (text ? text.slice(-4000) : '（检查的 AI 没写出结果）') + '\n\n要照着改，@ 开发层说「按检查意见改」。');
      }, error => note(folder, '再查「' + short(r.text) + '」的代码没做成：' + (error?.message || error)));
    return answer(folder, ctx.raw, '叫另一家 AI 把「' + short(r.text) + '」的代码只读地再查一遍，查完把问题列在这里。', {}, ctx.floor);
  }

  // ---- /rerun & /exp (fine-grained research floor control) -------------------------------------------------------------------------
  async function rerun(project, slash, ctx, forcedMode = null, roomQuery = '') {
    const folder = project.folder;
    const floors = (await floorsOf(folder)).filter(f => f.template === 'research');
    const floor = ctx.floor ? floors.find(f => f.id === ctx.floor) : floors.find(f => f.state === 'active') || floors[0];
    if (!floor) return answer(folder, ctx.raw, ctx.floor ? '/rerun 只用在研究层：那里才有实验可以重跑。' : '这栋楼还没有研究层，没有实验可重跑。', {}, ctx.floor);
    const res = building.research;
    const r = pickResearchRoom(floor, roomQuery);
    if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有跑过实验。', {}, ctx.floor);
    const round = r.st.rounds?.at(-1);
    const how = forcedMode || (/种子|seed/i.test(slash.text || '') ? 'seed' : /卡住|那一?步|retry/i.test(slash.text || '') ? 'stuck' : null);
    const roadmapStuck = !round && (r.st.ask?.kind === 'stuck' || r.st.pivotTransfer?.error);
    if (!round && !roadmapStuck) return answer(folder, ctx.raw, floorName(floor) + '的路线图还没开跑，没有上一轮可以重跑。', {}, ctx.floor);
    if (roadmapStuck) {
      if (how === 'seed') return answer(folder, ctx.raw, '路线图还没开跑，不能换种子复现；请用「/exp retry」重试路线图。', {}, ctx.floor);
      try {
        await res.retry(r.id, null);
        res.resume(r.id);
        return answer(folder, ctx.raw, '已重试卡住的研究路线图/交接步骤。', {}, ctx.floor);
      } catch (error) {
        return answer(folder, ctx.raw, '现在没法重试：' + (error?.message || error) + '。', {}, ctx.floor);
      }
    }
    if (res.running(r.id) && !['stuck', 'decided'].includes(round.step)) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」还在跑，跑完再重跑。', {}, ctx.floor);
    const stuck = round.step === 'stuck' || (round.step === 'decided' && round.critique?.verdict === 'changes');
    if (how === 'stuck' && !stuck) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」没有卡住的步骤。要换种子复现，用「/rerun 换种子」。', {}, ctx.floor);
    if (how === 'seed' && stuck) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」还卡着，先「/rerun 卡住的那步」把它跑完，再换种子复现。', {}, ctx.floor);
    if (!stuck && r.st.roadmap?.collection === 'manual') {
      return answer(folder, ctx.raw, '这一研究层是线下/问卷/湿实验人工采集模式，不适用换随机种子重跑；请用「/exp record」查看实测录入状态。', {}, ctx.floor);
    }
    try {
      if (stuck) {
        await res.retry(r.id, null);
        res.resume(r.id);
        return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」卡住的那一步重跑了。', {}, ctx.floor);
      }
      res.choose(r.id, { title: '换种子重跑第 ' + round.n + ' 轮', what: '代码和设置都不变，换一个没用过的随机种子，把第 ' + round.n + ' 轮「' + round.title + '」重跑一次，看结果能不能复现。', newSeed: true });
      res.resume(r.id);
      return answer(folder, ctx.raw, '好，第 ' + round.n + ' 轮「' + round.title + '」换一个新种子再跑一次。代码和设置都不动，结果记成复现，不算进步。', {}, ctx.floor);
    } catch (error) {
      return answer(folder, ctx.raw, '现在没法重跑：' + (error?.message || error) + '。', {}, ctx.floor);
    }
  }

  async function exp(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    if (!sub) return answer(folder, ctx.raw, '在 /exp 后面写具体实验动作：seed（换种子）、retry（重试）、ablation（消融）、mock-review（预审）、power（功效）、record（线下录入）、direction（新方向）、joint（联合实验）、pivot（停滞转向）、end（冻结结算）。', {}, ctx.floor);
    if (sub === 'seed' || sub === '换种子') return rerun(project, slash, ctx, 'seed', rest);
    if (sub === 'retry' || sub === '重试') return rerun(project, slash, ctx, 'stuck', rest);
    const floors = await floorsOf(folder);
    const floor = findFloor(floors, ctx.floor, 'research');
    if (!floor) return answer(folder, ctx.raw, '这栋楼还没有研究层。可用「/topic <目标>」或「/floor 研究层 <目标>」建立。', {}, ctx.floor);
    const res = building.research;
    if (sub === 'direction') {
      if (!rest) return answer(folder, ctx.raw, '在 /exp direction 后面写新方向名，比如「/exp direction 课程学习奖励塑形」。', {}, ctx.floor);
      const item = await submitRequest(folder, '探索新方向：' + rest, ctx.images, floor.id, '探索新方向：' + rest, null, null, 'research');
      return { ...(await answer(folder, ctx.raw, '已在' + floorName(floor) + '新开一间方向办公室：「' + short(rest, 40) + '」。', {}, ctx.floor)), created: item };
    }
    const room = pickResearchRoom(floor, sub === 'mock-review' ? '' : rest);
    if (!room) return answer(folder, ctx.raw, floorName(floor) + '还没有研究记录。', {}, ctx.floor);
    if (sub === 'mock-review' || sub === '预审') return review(project, { ...slash, text: rest }, { ...ctx, floor: floor.id });
    if (sub === 'ablation' || sub === '消融') {
      if (typeof res.startAblation !== 'function') return answer(folder, ctx.raw, '当前环境未挂载结构化消融入口。', {}, ctx.floor);
      try {
        await res.startAblation(room.id, {});
        res.resume(room.id);
        return answer(folder, ctx.raw, '已从获胜轮次启动结构化消融实验（按锁定基线与相同种子集逐项对照）。', {}, ctx.floor);
      } catch (e) {
        const msg = String(e?.message || e);
        const tip = /种子/.test(msg) ? '（提示：可先执行「/exp seed」为基线补充独立随机种子后再启动消融）' : '';
        return answer(folder, ctx.raw, '暂未能启动消融：' + msg + tip, {}, ctx.floor);
      }
    }
    if (sub === 'power' || sub === '功效') {
      const p = room.st.designAudit?.power;
      if (p?.result) return answer(folder, ctx.raw, '当前功效分析结果：' + JSON.stringify(p.result).slice(0, 300), {}, ctx.floor);
      return answer(folder, ctx.raw, '尚未运行功效与样本量估算。请在电脑端研究办公室「实验设计与预审」面板填写效应量、显著性 α 与目标功效 1-β 计算。', {}, ctx.floor);
    }
    if (sub === 'record' || sub === '录入') {
      const last = room.st.rounds?.at(-1);
      if (room.st.roadmap?.collection !== 'manual') return answer(folder, ctx.raw, '当前研究是自动训练模式（非线下实测）。若要查看各轮指标请用 /status。', {}, ctx.floor);
      return answer(folder, ctx.raw, last?.step === 'collect'
        ? '第 ' + last.n + ' 轮「' + last.title + '」正在等待录入线下/问卷/湿实验数据，请在电脑端研究办公室导入或填写实测表。'
        : '当前线下实测共记录 ' + (room.st.rounds || []).filter(x => x.record).length + ' 轮有效数据。', {}, ctx.floor);
    }
    if (sub === 'joint' || sub === '联合') {
      if ((floor.requests || []).length < 2) return answer(folder, ctx.raw, '联合实验需要同一研究层至少有两间方向办公室（可先用「/exp direction <方向>」新开一间）。', {}, ctx.floor);
      if (!rest) return answer(folder, ctx.raw, '在 /exp joint 后面写下联合实验方案，比如「/exp joint 把方向 A 的特征与方向 B 的损失函数组合训练」。', {}, ctx.floor);
      return processTurn(project, '联合实验方案：' + rest, ctx.images, floor.id, ctx.ref, ctx.attachmentKey);
    }
    if (sub === 'pivot' || sub === '转向') {
      const pv = room.st.pivot;
      if (pv?.status === 'asked') return answer(folder, ctx.raw, '当前已有待你拍板的方向转向建议：' + short(pv.words || '', 160) + '，请在研究办公室确认是否转向。', {}, ctx.floor);
      return answer(folder, ctx.raw, '方向停滞检测已开启（覆盖机跑与线下实测模式）。若现在要手动回调研层查新思路，可用「/survey new ' + short(rest || room.st.goal, 40) + '」。', {}, ctx.floor);
    }
    if (sub === 'end' || sub === '结束') {
      try {
        await res.end(room.id);
        return answer(folder, ctx.raw, '已按当前最好轮次冻结可复现快照并结算「' + short(room.st.goal, 30) + '」。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '暂未能结束研究层：' + (e?.message || e), {}, ctx.floor);
      }
    }
    return answer(folder, ctx.raw, '不认识「/exp ' + sub + '」。支持：seed / retry / ablation / mock-review / power / record / direction / joint / pivot / end。', {}, ctx.floor);
  }

  // ---- /machine ---------------------------------------------------------------------------------------------------------------------
  async function machine(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    const store = building.research?.machineStore || building.machineStore;
    if (!store) return answer(folder, ctx.raw, '当前未配置训练机管理器。', {}, ctx.floor);
    const list = store.list ? store.list() : [];
    if (!sub || sub === 'status') {
      if (!list.length) return answer(folder, ctx.raw, '还没有添加训练机（默认使用本机或需在研究办公室添加 SSH/AutoDL/Slurm 机器）。', {}, ctx.floor);
      const lines = list.map(m => {
        const ledger = store.ledger?.data?.(m);
        const active = ledger?.active?.length || 0;
        const slots = m.slots?.length || 1;
        return '· ' + m.name + '（' + m.kind + (m.paid ? ' · 付费' : '') + '）：占用 ' + active + '/' + slots + ' 槽位';
      });
      return answer(folder, ctx.raw, '训练机状态：\n' + lines.join('\n'), {}, ctx.floor);
    }
    if (sub === 'check') {
      const m = rest ? list.find(x => x.name.toLowerCase().includes(rest.toLowerCase()) || x.id === rest) : list[0];
      if (!m) return answer(folder, ctx.raw, '找不到名为「' + rest + '」的训练机。', {}, ctx.floor);
      if (typeof building.research?.machines?.check !== 'function') return answer(folder, ctx.raw, '训练机「' + m.name + '」已登记（' + m.kind + '）。', {}, ctx.floor);
      try {
        const ok = await building.research.machines.check(m);
        return answer(folder, ctx.raw, '训练机「' + m.name + '」探测完成：' + (ok?.summary || ok?.gpu || '连接正常'), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '训练机「' + m.name + '」连接失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'approve') {
      return answer(folder, ctx.raw, '涉及付费租机或连跑预算包的授权属于花钱红线，请在电脑端或手机端实验决策卡核对每小时单价与上限后点击确认。', {}, ctx.floor);
    }
    return answer(folder, ctx.raw, '训练机命令支持：/machine status、/machine check [机器名]、/machine approve。', {}, ctx.floor);
  }

  // ---- /paper -----------------------------------------------------------------------------------------------------------------------
  async function paperCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const { floor, req, doc } = pickPaper(floors, requests, folder, ctx.floor);
    if (!sub) return answer(folder, ctx.raw, '在 /paper 后面写动作：revise（重写单章）、format（换模板）、blind（双盲）、review（专家团审稿）、checklist（报告清单）、disclosure（AI 披露）、evidence（证据核对）。', {}, ctx.floor);
    if (sub === 'review') return review(project, { ...slash, text: rest }, { ...ctx, floor: floor?.id || ctx.floor });
    if (!req || !doc) return answer(folder, ctx.raw, '这个项目里还没有论文文稿。', {}, ctx.floor);
    if (sub === 'revise') {
      const m = /^(\S+)\s+([\s\S]+)$/.exec(rest);
      if (!m) return answer(folder, ctx.raw, '写法：/paper revise <章节号或标题关键词> <修改要求>，例如「/paper revise 3 补充误差分析」。', {}, ctx.floor);
      const secs = doc.paper.sections || [];
      const target = m[1];
      const idx = /^\d+$/.test(target) ? Number(target) - 1 : secs.findIndex(c => String(c.title || '').toLowerCase().includes(target.toLowerCase()));
      if (idx < 0 || idx >= secs.length) return answer(folder, ctx.raw, '找不到章节「' + target + '」。当前章节：' + secs.map((c, i) => (i + 1) + '.' + c.title).join('、'), {}, ctx.floor);
      try {
        building.documents.editPaper(folder, req.id, 'revise-section', { index: idx, note: m[2].trim() });
        building.documents.start(req.id);
        return answer(folder, ctx.raw, '已安排定向重写并独立复核第 ' + (idx + 1) + ' 章「' + secs[idx].title + '」：' + short(m[2].trim(), 50), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '暂未能重写该章：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'format') {
      const fmt = rest.split(/\s+/)[0]?.toLowerCase();
      if (!fmt) return answer(folder, ctx.raw, '当前论文模板为 ' + (doc.paper.format || 'markdown') + '。可切换为 ieee / neurips / icml / iclr / cvpr / acm / lncs / article / markdown。', {}, ctx.floor);
      try {
        building.documents.editPaper(folder, req.id, 'reformat', { format: fmt });
        return answer(folder, ctx.raw, '论文模板已切换为 ' + fmt + '。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '切换模板失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'blind') {
      const v = rest.split(/\s+/)[0]?.toLowerCase();
      const on = v === 'off' || v === '关' ? false : true;
      try {
        building.documents.editPaper(folder, req.id, 'reformat', { anonymous: on });
        return answer(folder, ctx.raw, '论文双盲匿名模式已' + (on ? '开启' : '关闭') + '。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '设置双盲模式失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'checklist') {
      const guide = (rest.split(/\s+/)[0] || 'neurips').toLowerCase();
      try {
        const ce = require('./checklist-engine');
        const rep = ce.evaluateChecklist(doc, guide);
        const total = rep.items?.length || 0;
        const ok = (rep.items || []).filter(i => i.status === 'pass' || i.status === 'na').length;
        const missing = (rep.items || []).filter(i => i.status !== 'pass' && i.status !== 'na').slice(0, 5).map(i => i.label || i.id);
        return answer(folder, ctx.raw, '报告规范清单（' + guide.toUpperCase() + '）：通过 ' + ok + '/' + total + ' 项'
          + (missing.length ? '\n待补项：' + missing.join('；') : '，全部达标。'), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '评估报告清单失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'disclosure') {
      try {
        const pw = require('./paper-work');
        const cfg = pw.refreshDisclosure(building.documents, doc);
        building.documents.save(doc);
        const n = cfg.ledger?.length || 0;
        const blockers = cfg.blockingViolations?.length || 0;
        return answer(folder, ctx.raw, 'AI 使用披露台账已刷新（目标刊物：' + (cfg.effectiveVenue || '默认') + '）：共记录 ' + n + ' 条 AI 调用'
          + (blockers ? '，存在 ' + blockers + ' 项阻断级合规提醒，请在写作办公室核对。' : '，无阻断级合规问题。'), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '刷新 AI 披露台账失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'evidence') {
      const proof = require('./paper-proof');
      const waiting = (doc.paper.sections || []).map((c, i) => ({ i, c })).filter(({ c }) => c.proof?.decision && c.proof.decision !== 'ALLOW' && !c.signoff);
      const pending = proof.waitingSection(doc);
      if (!waiting.length && !pending) return answer(folder, ctx.raw, '当前所有已写章节的文献引用与实测数字均已核对放行。', {}, ctx.floor);
      const lines = waiting.map(({ i, c }) => '· 第 ' + (i + 1) + ' 章「' + c.title + '」：' + c.proof.decision);
      return answer(folder, ctx.raw, '以下章节存在待核对证据：\n' + lines.join('\n') + '\n请在写作办公室逐句确认或用「/paper revise」修订。', {}, ctx.floor);
    }
    return answer(folder, ctx.raw, '不认识「/paper ' + sub + '」。支持：revise / format / blind / review / checklist / disclosure / evidence。', {}, ctx.floor);
  }

  // ---- /rebuttal --------------------------------------------------------------------------------------------------------------------
  async function rebuttalCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const { req, doc } = pickPaper(floors, requests, folder, ctx.floor);
    if (!req || !doc) return answer(folder, ctx.raw, '这个项目里还没有论文文稿。', {}, ctx.floor);
    const reb = require('./paper-rebuttal');
    if (!sub || sub === 'status') {
      const items = doc.paper?.rebuttal ? reb.allItems(doc) : [];
      if (!items.length) return answer(folder, ctx.raw, '当前论文还没有审稿返修清单。可用「/rebuttal plan <审稿意见>」拆解，或用「/paper review」先跑模拟审稿。', {}, ctx.floor);
      const counts = { done: 0, in_progress: 0, pending: 0 };
      for (const it of items) counts[it.status === 'done' ? 'done' : it.status === 'in_progress' ? 'in_progress' : 'pending']++;
      const preview = items.slice(0, 6).map(it => '· [' + it.id + ']（' + it.status + '）' + short(it.comment, 50));
      return answer(folder, ctx.raw, '返修进度：已完成 ' + counts.done + ' / 处理中 ' + counts.in_progress + ' / 待处理 ' + counts.pending + '\n' + preview.join('\n'), {}, ctx.floor);
    }
    if (sub === 'plan') {
      if (!rest) return answer(folder, ctx.raw, '在 /rebuttal plan 后面粘贴审稿意见原文，系统会自动拆解并向研究层/调研层派单。', {}, ctx.floor);
      try {
        reb.planRebuttal(doc, rest, {});
        building.documents.save(doc);
        if (typeof building.routeRebuttal === 'function') await building.routeRebuttal(folder, req.id);
        const cnt = reb.allItems(doc).length;
        return answer(folder, ctx.raw, '已拆解 ' + cnt + ' 条审稿意见并开始派发补实验/补文献单。用「/rebuttal status」查看进展。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '拆解审稿意见失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'route') {
      if (typeof building.routeRebuttal !== 'function') return answer(folder, ctx.raw, '当前环境未挂载自动续派返修单接口。', {}, ctx.floor);
      await building.routeRebuttal(folder, req.id);
      const updated = paperOf(req.id);
      const left = updated?.paper?.rebuttal ? reb.routeItems(updated).length : 0;
      return answer(folder, ctx.raw, '已尝试续派剩余返修补单' + (left ? '（仍有 ' + left + ' 项待排队，等当前在办单完成后会自动续派）。' : '，全部补实验/补文献项均已派出。'), {}, ctx.floor);
    }
    if (sub === 'letter' || sub === 'diff') {
      if (!doc.paper?.rebuttal) return answer(folder, ctx.raw, '还没有返修记录，请先用「/rebuttal plan」拆解审稿意见。', {}, ctx.floor);
      const letter = reb.buildNobleResponseLetter(doc);
      return answer(folder, ctx.raw, (sub === 'diff' ? '已生成回复信预览（完整 marked-diff 文件可在写作办公室返修面板导出）：\n' : '审稿回复信预览：\n') + String(letter || '').slice(0, 1800), {}, ctx.floor);
    }
    return answer(folder, ctx.raw, '返修命令支持：/rebuttal status / plan <意见> / route / letter / diff。', {}, ctx.floor);
  }

  // ---- /submit ----------------------------------------------------------------------------------------------------------------------
  async function submitCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const { req, doc } = pickPaper(floors, requests, folder, ctx.floor);
    if (!sub) return answer(folder, ctx.raw, '投稿命令支持：/submit audit <ISSN/刊名>、/submit cover [刊物]、/submit triage、/submit galley。', {}, ctx.floor);
    const ps = require('./paper-submission');
    if (sub === 'audit') {
      if (!rest) return answer(folder, ctx.raw, '在 /submit audit 后面写 ISSN 或期刊名，比如「/submit audit 0162-8828」。', {}, ctx.floor);
      try {
        const res = await ps.auditJournal(rest);
        return answer(folder, ctx.raw, '拟刊核查结果（' + short(rest, 40) + '）：' + (res.verdict || res.status || '已完成')
          + (res.summary ? '\n' + short(res.summary, 300) : ''), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '拟刊核查失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (!req || !doc) return answer(folder, ctx.raw, '这个项目里还没有论文文稿。', {}, ctx.floor);
    if (sub === 'cover') {
      try {
        const text = ps.buildCoverLetter(doc, { venue: rest || doc.paper.submission?.venueId || '' });
        return answer(folder, ctx.raw, '投稿信（Cover Letter）草稿：\n' + String(text || '').slice(0, 1800), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '生成投稿信失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'triage') {
      try {
        const out = ps.triageRejection(doc, { reason: rest });
        return answer(folder, ctx.raw, '拒稿分诊建议：' + (out.recommendation || out.summary || JSON.stringify(out).slice(0, 400)), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '生成拒稿分诊失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (sub === 'galley') {
      try {
        const list = ps.galleyChecklist(doc);
        const lines = (Array.isArray(list) ? list : list?.items || []).slice(0, 8).map((x, i) => (i + 1) + '. ' + (typeof x === 'string' ? x : x.label || x.title));
        return answer(folder, ctx.raw, '接收后 72 小时清样核查清单：\n' + lines.join('\n'), {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '生成清样清单失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    return answer(folder, ctx.raw, '投稿命令支持：audit / cover / triage / galley。', {}, ctx.floor);
  }

  // ---- /export & /report (main-process export working on both desktop & mobile!) ---------------------------------------------------
  async function exportCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub } = splitSub(slash.action === 'report' ? 'brief' : slash.text);
    const kind = sub || 'brief';
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    if (kind === 'brief') {
      try {
        const { writeProgressBrief } = require('./progress-brief');
        const target = findFloor(floors, ctx.floor, 'writing') || findFloor(floors, ctx.floor, 'research') || findFloor(floors, ctx.floor, 'survey') || floors[0];
        const reqId = target?.requests?.[0] || requests[0]?.id || 'project';
        const out = writeProgressBrief(folder, {
          project: path.basename(folder),
          floors: floors.map(f => ({ name: f.name, template: f.template, state: f.state, goal: f.goal, handoff: f.handoff })),
          request: reqId,
        });
        if (openArtifact && out?.file) await Promise.resolve(openArtifact(out.file)).catch(() => {});
        const fileName = out?.file ? path.basename(out.file) : 'progress-brief.html';
        return answer(folder, ctx.raw, '已导出研究进展页：' + fileName + '（已保存在项目目录中）。', { exported: fileName }, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '导出研究进展页失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (['pdf', 'zip', 'repro'].includes(kind)) {
      const { req, doc } = pickPaper(floors, requests, folder, ctx.floor);
      if (!req || !doc) return answer(folder, ctx.raw, '还没有可导出的论文文稿。', {}, ctx.floor);
      if (!doc.paper?.bundle) return answer(folder, ctx.raw, '论文尚未生成定稿包，请等全部章节复核通过后再导出。', {}, ctx.floor);
      if (typeof building.exportPaperArtifact === 'function') {
        try {
          const out = await building.exportPaperArtifact(folder, req.id, kind);
          return answer(folder, ctx.raw, '已导出论文 ' + kind.toUpperCase() + '：' + (out?.name || out?.file || '已完成') + '。', {}, ctx.floor);
        } catch (e) {
          return answer(folder, ctx.raw, '导出 ' + kind.toUpperCase() + ' 失败：' + (e?.message || e), {}, ctx.floor);
        }
      }
      return answer(folder, ctx.raw, '论文已定稿（修订 ' + doc.paper.bundle.revision + '），可在写作办公室一键打开或导出 ' + kind.toUpperCase() + '。', {}, ctx.floor);
    }
    if (kind === 'prisma') {
      const { req, doc } = pickSurvey(floors, requests, folder, ctx.floor);
      if (!req || !doc) return answer(folder, ctx.raw, '还没有可导出 PRISMA-S 记录的调研文稿。', {}, ctx.floor);
      try {
        const out = building.documents.exportPrismaSLog(folder, req.id, {});
        return answer(folder, ctx.raw, '已生成 PRISMA-S 检索与纳排日志（共记录 ' + (out?.searches?.length || doc.prismaSearch?.length || 0) + ' 次检索）。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '导出 PRISMA-S 失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (kind === 'prereg') {
      const floor = findFloor(floors, ctx.floor, 'research');
      const room = pickResearchRoom(floor);
      if (!room) return answer(folder, ctx.raw, '还没有可导出预注册稿的研究记录。', {}, ctx.floor);
      try {
        const out = building.research.exportPreregistration(room.id, {});
        return answer(folder, ctx.raw, '已导出研究预注册包' + (out?.file ? '：' + path.basename(out.file) : '') + '。', {}, ctx.floor);
      } catch (e) {
        return answer(folder, ctx.raw, '导出预注册包失败：' + (e?.message || e), {}, ctx.floor);
      }
    }
    if (kind === 'obsidian') {
      const vault = settings?.notesVault?.(folder);
      if (!vault) return answer(folder, ctx.raw, '当前项目尚未关联 Obsidian 笔记库，请在电脑端设置中绑定后再同步。', {}, ctx.floor);
      const { req } = pickPaper(floors, requests, folder, ctx.floor);
      const targetId = req?.id || pickSurvey(floors, requests, folder, ctx.floor).req?.id;
      if (!targetId) return answer(folder, ctx.raw, '当前还没有已定稿的调研或论文报告可同步。', {}, ctx.floor);
      return answer(folder, ctx.raw, '已关联笔记库，请在写作/调研办公室点击「同步到笔记库」确认项目外写入。', {}, ctx.floor);
    }
    return answer(folder, ctx.raw, '导出命令支持：/export brief | pdf | zip | repro | prisma | prereg | obsidian。', {}, ctx.floor);
  }

  // ---- /status (fixes research/survey/writing pending count + 5 drill-down views) --------------------------------------------------
  function countWaiting(folder, floor, going) {
    let asks = 0;
    const proof = require('./paper-proof');
    for (const r of going) {
      if (r.attention?.waiting || r.attention?.accepting || r.need) { asks++; continue; }
      if (floor.template === 'research') {
        const st = building.research?.get?.(r.id);
        if (st?.ask || st?.status === 'waiting') asks++;
      } else if (floor.template === 'survey') {
        const d = docOf(r.id);
        if (d?.field?.status === 'asked' || d?.status === 'waiting') asks++;
      } else if (floor.template === 'writing') {
        const d = docOf(r.id);
        if (d?.status === 'setup' || d?.status === 'waiting' || (d?.paper && proof.waitingSection(d))) asks++;
      }
    }
    return asks;
  }

  async function status(project, slash, ctx) {
    const folder = project.folder;
    const { sub } = splitSub(slash.text);
    if (sub === 'pending') {
      if (typeof pendingCardsOf === 'function') {
        const cards = await pendingCardsOf(folder).catch(() => []);
        if (!cards.length) return answer(folder, ctx.raw, '当前没有等你拍板的事项。', {}, ctx.floor);
        return answer(folder, ctx.raw, '待你处理（' + cards.length + ' 项）：\n' + cards.slice(0, 8).map((c, i) => (i + 1) + '. ' + short(c.title || c.words || c.text, 60)).join('\n'), {}, ctx.floor);
      }
      const requests = await all(folder);
      const open = openForRouting(folder, requests);
      const floors = await floorsOf(folder);
      const waiting = [];
      for (const f of floors) {
        const mine = open.filter(r => floorFor(folder, r.id) === f.id);
        const n = countWaiting(folder, f, mine);
        if (n) waiting.push('· ' + floorName(f) + '：' + n + ' 项等你处理');
      }
      return answer(folder, ctx.raw, waiting.length ? '待你处理：\n' + waiting.join('\n') : '当前没有等你拍板的事项。', {}, ctx.floor);
    }
    if (sub === 'tickets') {
      const list = building.tickets?.all?.(folder) || [];
      const active = list.filter(t => ['asked', 'accepted', 'running'].includes(t.status));
      if (!active.length) return answer(folder, ctx.raw, '当前没有在办的跨层递单。', {}, ctx.floor);
      return answer(folder, ctx.raw, '在办跨层递单（' + active.length + ' 张）：\n' + active.slice(0, 8).map(t => '· [' + t.kind + ' · ' + t.status + '] ' + short(t.text, 50)).join('\n'), {}, ctx.floor);
    }
    if (sub === 'cost') {
      const sum = usage?.summary?.() || null;
      if (!sum) return answer(folder, ctx.raw, '暂无用量账单数据。', {}, ctx.floor);
      const today = sum.today?.runs || 0, d7 = sum.days7?.runs || 0;
      return answer(folder, ctx.raw, 'AI 调用统计：今日 ' + today + ' 次，近 7 天 ' + d7 + ' 次。详细按模型账单可在设置中查看。', {}, ctx.floor);
    }
    if (sub === 'quota') {
      const avail = deps.available ? deps.available() : [];
      if (!avail.length) return answer(folder, ctx.raw, '当前没有已连接的 AI 助手。', {}, ctx.floor);
      const lines = avail.map(id => {
        const q = liveQuota?.reading?.(id);
        return '· ' + id + '：' + (q?.summary || (q?.remaining != null ? '剩余 ' + Math.round(q.remaining * 100) + '%' : '已连接'));
      });
      return answer(folder, ctx.raw, '各家 AI 订阅额度：\n' + lines.join('\n'), {}, ctx.floor);
    }
    if (sub === 'backstage') {
      const logs = building.backstage?.(folder) || [];
      if (!logs.length) return answer(folder, ctx.raw, '最近没有跨层或专家幕后通信记录。', {}, ctx.floor);
      return answer(folder, ctx.raw, '最近幕后通信：\n' + logs.slice(-6).map(x => '· ' + short(x.text || x.summary || JSON.stringify(x), 70)).join('\n'), {}, ctx.floor);
    }
    const requests = await all(folder);
    const open = new Set(openForRouting(folder, requests).map(r => r.id));
    const floors = (await floorsOf(folder)).filter(f => !f.virtual || f.requests.length).filter(f => !ctx.floor || f.id === ctx.floor);
    if (!floors.length) return answer(folder, ctx.raw, '这栋楼里还没有在做的事。想做什么直接说。', {}, ctx.floor);
    const lines = floors.slice().sort((a, b) => b.level - a.level).map(f => {
      const mine = requests.filter(r => floorFor(folder, r.id) === f.id);
      const going = mine.filter(r => open.has(r.id));
      const asks = countWaiting(folder, f, going);
      const word = f.state === 'done' ? '做完了' : !mine.length ? '还没开工' : !going.length ? '手上的都做完了' : '在做 ' + going.length + ' 件';
      const tags = going.map(r => tuning.label(tunings.get(r.id))).filter(Boolean);
      return '· ' + floorName(f) + '：' + word + (asks ? '，' + asks + ' 件等你' : '') + (going[0] ? '，眼下是「' + short(going[0].text, 18) + '」' : '')
        + (tags.length ? '（' + tags[0] + '）' : '');
    });
    const eta = await etaOf(folder).catch(() => null);
    const label = eta ? deliveryEta.label(eta, now()) : null;
    const tail = label ? label.title : open.size ? '还没有做完过同类的事，预计交付先不乱估。' : '';
    return answer(folder, ctx.raw, lines.join('\n') + (tail ? '\n' + tail : ''), {}, ctx.floor);
  }

  // ---- /stop & /resume --------------------------------------------------------------------------------------------------------------
  async function stop(project, slash, ctx) {
    const folder = project.folder;
    const requests = openForRouting(folder, await all(folder)).filter(r => !ctx.floor || floorFor(folder, r.id) === ctx.floor);
    const stopped = [];
    for (const r of requests) {
      const template = building.floors.floorOf(folder, r.id)?.template || 'build';
      try {
        if (template === 'research' && building.research.running(r.id)) { building.stopResearch(folder, r.id); stopped.push(r); }
        else if (DOC.has(template) && building.documents.running(r.id)) { building.documents.stop(r.id); stopped.push(r); }
        else if (worker.current(r.id)) { await worker.stop(r.id, 'stopped', folder); stopped.push(r); }
        else if (cancelPlanning && await cancelPlanning(folder, r.id)) { stopped.push(r); }
      } catch { /* one that will not stop does not keep the others going */ }
    }
    const where = ctx.floor ? '这一层' : '这个项目';
    if (!stopped.length) return answer(folder, ctx.raw, where + '现在没有在跑的活，不用停。', {}, ctx.floor);
    return answer(folder, ctx.raw, '停了' + stopped.map(r => '「' + short(r.text, 18) + '」').join('、') + '。正在跑的那一步收个尾就停，做过的都留着；想接着做，发 /resume 就行。', {}, ctx.floor);
  }

  async function resume(project, slash, ctx) {
    const folder = project.folder;
    const requests = openForRouting(folder, await all(folder)).filter(r => !ctx.floor || floorFor(folder, r.id) === ctx.floor);
    const resumed = [];
    for (const r of requests) {
      const template = building.floors.floorOf(folder, r.id)?.template || 'build';
      try {
        if (template === 'research' && !building.research.running(r.id)) {
          const st = building.research.get(r.id);
          if (st && st.status !== 'done' && !st.ask) { building.research.resume(r.id); resumed.push(r); }
        } else if (DOC.has(template) && !building.documents.running(r.id)) {
          const d = docOf(r.id);
          if (d && d.status !== 'done' && d.status !== 'setup') { building.documents.start(r.id); resumed.push(r); }
        }
      } catch { /* skip ones waiting on explicit user confirmation */ }
    }
    const where = ctx.floor ? '这一层' : '这个项目';
    if (!resumed.length) return answer(folder, ctx.raw, where + '现在没有可直接自动恢复的任务（等待确认的项请在决策卡操作）。', {}, ctx.floor);
    return answer(folder, ctx.raw, '已恢复继续运行：' + resumed.map(r => '「' + short(r.text, 18) + '」').join('、') + '。', {}, ctx.floor);
  }

  // ---- /memory & /remember ----------------------------------------------------------------------------------------------------------
  async function remember(project, slash, ctx) {
    const folder = project.folder, text = String(slash.text || '').trim();
    if (!text) return answer(folder, ctx.raw, '记什么？在 /remember 后面写上，比如「/remember 注释一律用中文」。', {}, ctx.floor);
    projectStore.saveMemory(folder, { addDecision: text });
    return answer(folder, ctx.raw, '记下了：' + short(text, 60) + '。以后规划和干活都按这个来，在项目记忆里点 × 随时忘掉。', {}, ctx.floor);
  }

  async function memoryCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    if (!sub || sub === 'list') {
      const m = projectStore.get?.(folder)?.memory || {};
      const decisions = m.decisions || [];
      const rules = habitStore?.list?.() || [];
      const parts = [];
      if (decisions.length) parts.push('项目决策：\n' + decisions.slice(-8).map((d, i) => (i + 1) + '. ' + d).join('\n'));
      if (rules.length) parts.push('团队规矩：\n' + rules.slice(-6).map((r, i) => (i + 1) + '. ' + (r.text || r)).join('\n'));
      return answer(folder, ctx.raw, parts.length ? parts.join('\n\n') : '目前还没有记下的项目决策或团队规矩。用「/memory add <内容>」或「/memory rule <规矩>」添加。', {}, ctx.floor);
    }
    if (sub === 'add') return remember(project, { ...slash, text: rest }, ctx);
    if (sub === 'rule') {
      if (!rest) return answer(folder, ctx.raw, '在 /memory rule 后面写团队规矩，比如「/memory rule 论文结论必须附实测编号」。', {}, ctx.floor);
      if (habitStore?.keep) habitStore.keep(rest);
      else projectStore.saveMemory(folder, { addDecision: '团队规矩：' + rest });
      return answer(folder, ctx.raw, '已记入团队规矩：' + short(rest, 60) + '。', {}, ctx.floor);
    }
    if (sub === 'forget') {
      if (!rest) return answer(folder, ctx.raw, '在 /memory forget 后面写要忘掉的关键词。', {}, ctx.floor);
      const decisions = projectStore.get?.(folder)?.memory?.decisions || [];
      const hit = decisions.find(d => d.toLowerCase().includes(rest.toLowerCase()));
      if (!hit) return answer(folder, ctx.raw, '项目记忆里没找到包含「' + rest + '」的条目。', {}, ctx.floor);
      projectStore.saveMemory(folder, { removeDecision: hit });
      return answer(folder, ctx.raw, '已忘掉项目决策：「' + short(hit, 50) + '」。', {}, ctx.floor);
    }
    return remember(project, slash, ctx);
  }

  // ---- /mode ------------------------------------------------------------------------------------------------------------------------
  async function modeCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub, rest } = splitSub(slash.text);
    if (!sub) {
      const pacing = projectStore.get?.(folder)?.pacing || {};
      return answer(folder, ctx.raw, '当前模式：托管=' + (settings?.handsOff || 'watch') + '，通知=' + (pacing.notifyMode || 'action') + '，汇报=' + (pacing.reportStyle || 'brief') + '。', {}, ctx.floor);
    }
    if (['watch', 'easy', 'full'].includes(sub)) {
      const sayMap = { watch: '我盯着', easy: '省心托管', full: '全交给 AI' };
      return processTurn(project, sayMap[sub], ctx.images, ctx.floor, ctx.ref, ctx.attachmentKey);
    }
    if (sub === 'notify') {
      const m = /^(quiet|action|all)$/i.exec(rest)?.[1]?.toLowerCase();
      if (!m) return answer(folder, ctx.raw, '通知节奏请写 quiet / action / all，比如「/mode notify action」。', {}, ctx.floor);
      projectStore.setPacing?.(folder, { notifyMode: m });
      return answer(folder, ctx.raw, '通知节奏已设为 ' + m + '。', {}, ctx.floor);
    }
    if (sub === 'brief' || sub === 'detailed') {
      projectStore.setPacing?.(folder, { reportStyle: sub });
      return answer(folder, ctx.raw, '汇报风格已设为' + (sub === 'brief' ? '简短汇报' : '详细汇报') + '。', {}, ctx.floor);
    }
    if (sub === 'propose') {
      const on = rest.toLowerCase() !== 'off';
      projectStore.setPacing?.(folder, { proposeFirst: on });
      return answer(folder, ctx.raw, '「开工前先列建议」已' + (on ? '开启' : '关闭') + '。', {}, ctx.floor);
    }
    if (sub === 'pro') {
      const on = rest.toLowerCase() !== 'off';
      projectStore.setProfessional?.(folder, on, ctx.floor || null);
      return answer(folder, ctx.raw, (ctx.floor ? '这一层的' : '本项目的') + '专业模式已' + (on ? '开启' : '关闭') + '。', {}, ctx.floor);
    }
    return answer(folder, ctx.raw, '模式命令支持：watch / easy / full / notify <quiet|action|all> / brief / detailed / propose <on|off> / pro <on|off>。', {}, ctx.floor);
  }

  // ---- /snooze /pr /swarm-status /help ----------------------------------------------------------------------------------------------
  async function snoozeCmd(project, slash, ctx) {
    const folder = project.folder, raw = String(slash.text || '').trim();
    const text = /^off|取消$/i.test(raw) ? '取消先放' : /^\d+$/.test(raw) ? '先放 ' + raw + ' 天' : (raw || '先放 3 天');
    if (typeof snoozeTurn === 'function') {
      const parsed = require('./request-snooze').parse(text);
      if (parsed) return snoozeTurn(project, ctx.raw, parsed, ctx.floor);
    }
    return answer(folder, ctx.raw, '暂缓命令写法：/snooze 3（放 3 天）或 /snooze off（取消暂缓）。', {}, ctx.floor);
  }

  async function prCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub } = splitSub(slash.text);
    const r = await latestOpen(folder, ctx.floor);
    if (!r) return answer(folder, ctx.raw, '当前没有开发中的需求。', {}, ctx.floor);
    const pr = typeof prState === 'function' ? prState(r.id) : null;
    if (!pr) return answer(folder, ctx.raw, '「' + short(r.text) + '」还没有关联的 GitHub PR（交付后可在开发页创建 PR）。', {}, ctx.floor);
    return answer(folder, ctx.raw, 'PR 状态（' + short(r.text) + '）：' + (pr.url || pr.branch || '已建分支')
      + (pr.files?.length ? '，改动 ' + pr.files.length + ' 个文件' : '')
      + (sub === 'feedback' ? '。请在开发页点击「拉取评审意见」同步最新评论。' : '。'), {}, ctx.floor);
  }

  async function swarmStatusCmd(project, slash, ctx) {
    const folder = project.folder;
    const open = openForRouting(folder, await all(folder));
    const running = open.map(r => ({ r, n: swarmStore?.get?.(r.id) })).filter(x => x.n);
    if (!running.length) return answer(folder, ctx.raw, '当前没有开启 /swarm 并行分路的任务（用「/swarm 3」可给当前需求开启 3 路并行）。', {}, ctx.floor);
    return answer(folder, ctx.raw, '当前并行分路任务：\n' + running.map(x => '· 「' + short(x.r.text, 30) + '」：' + x.n + ' 路并行').join('\n'), {}, ctx.floor);
  }

  async function helpCmd(project, slash, ctx) {
    const folder = project.folder;
    const { sub } = splitSub(slash.text);
    const group = sub ? slashCmds.GROUPS.find(g => g.id === sub || g.title.includes(sub)) : null;
    const list = group
      ? slashCmds.COMMANDS.filter(c => c.group === group.id)
      : slashCmds.COMMANDS.filter(c => c.group !== 'view');
    const lines = list.map(c => '· /' + c.name + '（' + c.title + '）：' + c.note);
    return answer(folder, ctx.raw, (group ? '【' + group.title + '】命令清单：\n' : '科研与协作常用 / 命令（输入 / + 空格可逐级展开子命令）：\n') + lines.join('\n'), {}, ctx.floor);
  }

  const RUN = {
    model: modifier, effort: modifier, plan: modifier,
    research, survey, exp, rerun, machine,
    paper: paperCmd, rebuttal: rebuttalCmd, submit: submitCmd,
    export: exportCmd, report: exportCmd,
    review, status, stop, resume,
    remember, memory: memoryCmd, mode: modeCmd,
    snooze: snoozeCmd, pr: prCmd, 'swarm-status': swarmStatusCmd, help: helpCmd,
  };
  // ctx: { floor, images, ref, attachmentKey, raw (the sentence as typed) }
  function run(project, slash, ctx) {
    const go = RUN[slash.action];
    if (!go) throw new Error('不认识「/' + slash.action + '」');
    return go(project, slash, ctx);
  }
  return { run, adopt, patchOf, fill, applyPatches, parseModifiers };
}

module.exports = { make };
