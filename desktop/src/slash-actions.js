'use strict';
// 「/」命令里真要动手的那几条（slash-commands.js 的 kind: 'action'），手机和电脑发来的都走这里（main.js coordinatorTurn）。
// 不经过 AI 猜意思：说了 /stop 就停，说了 /status 就数。每条都在项目聊天室里留下你那句命令和总管的一句回话。
//   /model /effort /plan   这条需求的临时设定（request-tuning.js）。后面接需求：照常交给总管，建出来的需求记上；不接：管这层手上那条。
//                          可以只管某一步：「/model 模块2 opus」「/effort 第3章 检查 high」「/model 改配置 sol」。
//   /research 要查的事      建在调研层（没有就加一层），带出处交结论。
//   /review                写作层请审稿专家团整篇审；开发层叫另一家 AI 只读地把这条需求的代码再查一遍，问题列在聊天室里。
//   /rerun [换种子]          研究层：卡住的那步重跑；上一轮已经跑完，就换一个没用过的随机种子再跑一次（记成复现，不算进步）。
//   /status                各层做到哪、有几件等你、预计什么时候交付（renderer/delivery-eta.js 的同一套估算）。
//   /stop                  @ 某层就停那层，不 @ 就停这个项目里正在跑的；停的是在跑的活，做过的都留着。
//   /remember 偏好          记进项目的决定（和「记住」按钮同一处，project-store.js saveMemory）。
const fs = require('node:fs');
const tuning = require('./request-tuning');
const deliveryEta = require('./renderer/delivery-eta');

const short = (text, n = 24) => { const s = String(text || '').split(/\r?\n/)[0].trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const DOC = new Set(['writing', 'survey']);

function make(deps) {
  const { projectStore, send, hubView, appState, callIn, openForRouting, floorFor, building, worker, submitRequest, processTurn,
    tunings, etaOf = async () => null, runAI = null, secretOf = () => null, now = () => Date.now() } = deps;
  const pending = new Map();   // folder -> { patch, at }: a tuned sentence that waits on 「新开还是补充」 (main.js routeChoice)

  async function answer(folder, said, text, extra = {}) {
    projectStore.appendMessage(folder, { role: 'user', text: said });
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
  // The newest open request on this floor (or in the project): request.list is newest first. For one step of it (busy: 「模块2」),
  // one running now comes first, as on the floor's step list, so 「/model 模块2 opus」 lands on the module the person saw.
  async function latestOpen(folder, floor, busyFirst = false) {
    const open = openForRouting(folder, await all(folder)).filter(r => !floor || floorFor(folder, r.id) === floor);
    const busy = id => Boolean(worker?.current?.(id) || building?.research?.running?.(id));
    return (busyFirst && open.find(r => busy(r.id))) || open[0] || null;
  }

  // ---- /model /effort /plan --------------------------------------------------------------------------------------------------------
  function patchOf(action, args) {
    if (action === 'model') {
      const p = tuning.parseModel(args);
      return p.error ? p : { patch: { model: p.model, stage: p.stage, ...(p.part ? { part: p.part } : {}) }, text: p.text };
    }
    if (action === 'effort') {
      const p = tuning.parseEffort(args);
      return p.error ? p : { patch: { effort: { stage: p.stage, level: p.effort }, ...(p.part ? { part: p.part } : {}) }, text: p.text };
    }
    const text = String(args || '').trim();
    return text ? { patch: { planOnly: true }, text } : { error: '在 /plan 后面写要做的事，比如「/plan 给项目加一个登录页」。大纲出来先给你看，你点开工才动手。' };
  }
  // An effort said without a stage: the hardest stage of the floor the request is on.
  function fill(patch, folder, request) {
    if (!patch.effort || patch.effort.stage || patch.part) return patch;
    const template = building.floors.floorOf(folder, request)?.template || 'build';
    return { ...patch, effort: { ...patch.effort, stage: tuning.HARDEST[template] || 'code' } };
  }
  function saying(patch, entry) {
    if (patch.planOnly) return '只出方案：大纲出来先给你看，就算是「全交给 AI」也等你点开工。';
    if (patch.part) {
      const where = tuning.partName(patch.part);
      const usable = !patch.model || (deps.available ? deps.available().includes(patch.model.provider) : true);
      return where + (patch.model ? '改用 ' + patch.model.label : '的思考强度改成 ' + patch.effort.level) + '，别的模块、章节和步骤照旧。'
        + (/:check$/.test(patch.part) ? '' : /^(?:module|chapter):/.test(patch.part) ? '它的检查仍由另一家把关。' : '')
        + (usable ? '' : '不过它现在没连上，轮到时会照常换一家能用的，并在步骤里写明。')
        + '步骤清单和白板上这一行会标出来。';
    }
    if (patch.model) {
      const usable = deps.available ? deps.available().includes(patch.model.provider) : true;
      return (patch.stage ? '「' + tuning.STAGE_WORD[patch.stage] + '」这一环改用 ' + patch.model.label + '，其他环节照默认。'
        : '这条改用 ' + patch.model.label + '，规划、写代码、实验、写稿都用它；检查和审稿仍由另一家把关。')
        + (usable ? '' : '不过它现在没连上，轮到时会照常换一家能用的，并在步骤里写明。');
    }
    const word = tuning.STAGE_WORD[patch.effort.stage];
    return '「' + word + '」这一环改成 ' + patch.effort.level + '，其他环节照默认。'
      + ({ low: '会快一些、省额度。', medium: '', high: '会多想一会儿。', xhigh: '会想得最久，也最费额度。' }[patch.effort.level] || '')
      + (entry ? '需求标签上会写「' + tuning.label(entry) + '」，每一环跑完步骤里有实际用的模型和强度。' : '');
  }
  async function modifier(project, slash, ctx) {
    const folder = project.folder, said = ctx.raw;
    const p = patchOf(slash.action, slash.text);
    if (p.error) return answer(folder, said, p.error);
    if (!p.text) {   // no request named: the newest open one here
      const r = await latestOpen(folder, ctx.floor, Boolean(p.patch.part));
      if (!r) return answer(folder, said, (ctx.floor ? '这一层' : '项目里') + '现在没有在做的需求。在命令后面接上要做的事，比如「/' + slash.action + ' '
        + (slash.action === 'model' ? 'opus ' : slash.action === 'effort' ? 'high ' : '') + '把登录页做完」，新建的那条就用这个设定。');
      const patch = fill(p.patch, folder, r.id);
      const entry = tunings.set(r.id, patch);
      return answer(folder, said, '好，「' + short(r.text) + '」' + saying(patch, entry), { tuned: { requests: [r.id] } });
    }
    // with a request: the sentence goes to the 总管 as usual; the requests it makes get the setting
    const before = new Set((await all(folder)).map(r => r.id));
    const res = await processTurn(project, p.text, ctx.images, ctx.floor, ctx.ref, ctx.attachmentKey);
    const made = (await all(folder)).map(r => r.id).filter(id => !before.has(id));
    if (res?.created?.id && !made.includes(res.created.id)) made.push(res.created.id);
    if (!made.length) {
      pending.set(folder, { patch: p.patch, at: now() });
      if (res && typeof res === 'object') res.tuned = { requests: [], waiting: true };
      return res;
    }
    let entry = null;
    for (const id of made) entry = tunings.set(id, fill(p.patch, folder, id));
    note(folder, (made.length > 1 ? '这 ' + made.length + ' 条' : '这条') + saying(fill(p.patch, folder, made[0]), entry));
    if (res && typeof res === 'object') res.tuned = { requests: made };
    return res;
  }
  // 「新开还是补充」 answered 新开 within half an hour: the new request gets the setting the sentence came with.
  function adopt(folder, request) {
    const was = pending.get(folder);
    if (!was || now() - was.at > 30 * 60000) return null;
    pending.delete(folder);
    return tunings.set(request, fill(was.patch, folder, request));
  }

  // ---- /research ---------------------------------------------------------------------------------------------------------------------
  async function research(project, slash, ctx) {
    const folder = project.folder, text = String(slash.text || '').trim();
    if (!text) return answer(folder, ctx.raw, '查什么？在 /research 后面写上，比如「/research 选哪个向量数据库，比较价格和性能」。');
    const here = ctx.floor && (await floorsOf(folder)).find(f => f.id === ctx.floor);
    const item = await submitRequest(folder, text, ctx.images, here?.template === 'survey' ? here.id : null, text, null, null, 'survey');
    const f = item.place?.floor && (await floorsOf(folder)).find(x => x.id === item.place.floor);
    const where = f ? f.level + ' 楼「' + f.name + '」' : '调研层';
    const res = await answer(folder, ctx.raw, '交给' + where + '先查：「' + short(text, 40) + '」。' + (item.place?.added ? '楼里原来没有调研层，刚加了一层。' : '')
      + '查完带出处交一份结论，楼上的层会顺着楼梯拿到；要接着动手，@ 那一层说一声就行。');
    return { ...res, created: item };
  }

  const paperOf = id => { try { const s = building.documents.get(id); return s?.paper ? s : null; } catch { return null; } };
  // ---- /review -----------------------------------------------------------------------------------------------------------------------
  async function review(project, slash, ctx) {
    const folder = project.folder;
    const floors = await floorsOf(folder);
    const requests = await all(folder);
    const onFloor = f => requests.filter(r => floorFor(folder, r.id) === f.id);
    let floor = ctx.floor ? floors.find(f => f.id === ctx.floor) : null;
    if (!floor) {   // no @: a finished paper first, else the newest request that has code
      floor = floors.find(f => f.template === 'writing' && onFloor(f).some(r => paperOf(r.id)?.status === 'done'))
        || floors.find(f => f.template === 'build' && onFloor(f).length) || null;
    }
    if (!floor) return answer(folder, ctx.raw, '还没有能审的东西：要等写作层写出论文，或开发层做出代码。');
    if (floor.template === 'writing') {
      const r = onFloor(floor).find(x => paperOf(x.id));
      if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有论文可审。');
      building.reviewPaper(folder, r.id, { force: true }).then(
        out => { if (out === null) note(folder, '这次没能请专家团审「' + short(r.text) + '」：论文现在不在能审的状态。'); },
        error => note(folder, '专家团没能开审「' + short(r.text) + '」：' + (error?.message || error)));
      return answer(folder, ctx.raw, '请审稿专家团把「' + short(r.text) + '」整篇再审一遍：统计方法、领域、可复现性、伦理、写作各一位，加责任编辑。审完的意见会进返修，结果写在这里。');
    }
    if (floor.template !== 'build') return answer(folder, ctx.raw, floorName(floor) + '不审代码也不审论文。/review 用在开发层（再查一遍代码）或写作层（专家团审论文）。');
    const r = onFloor(floor).find(x => worker.workspace?.(x.id)?.files && fs.existsSync(worker.workspace(x.id).files));
    if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有做出来的代码可查。');
    if (!runAI || !building.relay) return answer(folder, ctx.raw, '现在叫不到检查的 AI。');
    const st = await callIn(folder, 'work.state', { request: r.id }).catch(() => null);
    const writers = [...new Set((st?.modules || []).flatMap(m => (m.steps || []).filter(s => s.action === 'write').map(s => s.provider)).filter(Boolean))];
    const cfg = building.relay({ exclude: writers, level: 'hard' });
    const who = cfg.candidates.find(id => cfg.allow(id)) || building.relay({ level: 'hard' }).candidates.find(id => building.relay({ level: 'hard' }).allow(id));
    if (!who) return answer(folder, ctx.raw, '现在没有能用的 AI 来检查，等连上一家再试。');
    const cwd = worker.workspace(r.id).files;
    const prompt = ['这个文件夹是一条需求做完后的代码（git 仓库，可以用 git log、git diff 看这次改了什么）。',
      '需求：' + String(r.text || '').slice(0, 2000),
      '请只读不改，把这次改动的代码再全面检查一遍：正确性、边界情况、安全、和需求对不对得上、测试是否覆盖。',
      '用中文列出问题，最严重的在前，最多 12 条；每条写在哪个文件哪一行、为什么是问题、怎么改。没发现问题就直说「没发现问题」，不要硬凑。'].join('\n');
    runAI(who, prompt, { mode: 'review', cwd, folder, model: cfg.modelFor(who), level: 'hard', secret: secretOf(who), stage: 'check',
      purpose: '再审一遍代码 · ' + short(r.text, 20), activity: { folder, request: r.id, step: 'recheck', name: '再审一遍代码' } })
      .then(out => {
        const text = String(out?.output || out?.tail || '').trim();
        note(folder, '「' + short(r.text) + '」的代码再查了一遍：\n' + (text ? text.slice(-4000) : '（检查的 AI 没写出结果）') + '\n\n要照着改，@ 开发层说「按检查意见改」。');
      }, error => note(folder, '再查「' + short(r.text) + '」的代码没做成：' + (error?.message || error)));
    return answer(folder, ctx.raw, '叫另一家 AI 把「' + short(r.text) + '」的代码只读地再查一遍，查完把问题列在这里。');
  }

  // ---- /rerun ------------------------------------------------------------------------------------------------------------------------
  async function rerun(project, slash, ctx) {
    const folder = project.folder;
    const floors = (await floorsOf(folder)).filter(f => f.template === 'research');
    const floor = ctx.floor ? floors.find(f => f.id === ctx.floor) : floors.find(f => f.state === 'active') || floors[0];
    if (!floor) return answer(folder, ctx.raw, ctx.floor ? '/rerun 只用在研究层：那里才有实验可以重跑。' : '这栋楼还没有研究层，没有实验可重跑。');
    const res = building.research;
    const r = (floor.requests || []).slice().reverse().map(id => ({ id, st: res.get(id) })).find(x => x.st);
    if (!r) return answer(folder, ctx.raw, floorName(floor) + '还没有跑过实验。');
    const round = r.st.rounds?.at(-1);
    if (!round) return answer(folder, ctx.raw, floorName(floor) + '的路线图还没开跑，没有上一轮可以重跑。');
    if (res.running(r.id) && !['stuck', 'decided'].includes(round.step)) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」还在跑，跑完再重跑。');
    const how = /种子|seed/i.test(slash.text || '') ? 'seed' : /卡住|那一?步/.test(slash.text || '') ? 'stuck' : null;
    const stuck = round.step === 'stuck' || (round.step === 'decided' && round.critique?.verdict === 'changes');
    if (how === 'stuck' && !stuck) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」没有卡住的步骤。要换种子复现，用「/rerun 换种子」。');
    if (how === 'seed' && stuck) return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」还卡着，先「/rerun 卡住的那步」把它跑完，再换种子复现。');
    try {
      if (stuck) {
        await res.retry(r.id, null);
        res.resume(r.id);
        return answer(folder, ctx.raw, '第 ' + round.n + ' 轮「' + round.title + '」卡住的那一步重跑了。');
      }
      res.choose(r.id, { title: '换种子重跑第 ' + round.n + ' 轮', what: '代码和设置都不变，换一个没用过的随机种子，把第 ' + round.n + ' 轮「' + round.title + '」重跑一次，看结果能不能复现。', newSeed: true });
      res.resume(r.id);
      return answer(folder, ctx.raw, '好，第 ' + round.n + ' 轮「' + round.title + '」换一个新种子再跑一次。代码和设置都不动，结果记成复现，不算进步。');
    } catch (error) {
      return answer(folder, ctx.raw, '现在没法重跑：' + (error?.message || error) + '。');
    }
  }

  // ---- /status -----------------------------------------------------------------------------------------------------------------------
  async function status(project, slash, ctx) {
    const folder = project.folder;
    const requests = await all(folder);
    const open = new Set(openForRouting(folder, requests).map(r => r.id));
    const floors = (await floorsOf(folder)).filter(f => !f.virtual || f.requests.length).filter(f => !ctx.floor || f.id === ctx.floor);
    if (!floors.length) return answer(folder, ctx.raw, '这栋楼里还没有在做的事。想做什么直接说。');
    const lines = floors.slice().sort((a, b) => b.level - a.level).map(f => {
      const mine = requests.filter(r => floorFor(folder, r.id) === f.id);
      const going = mine.filter(r => open.has(r.id));
      const asks = going.filter(r => r.attention?.waiting || r.attention?.accepting || r.need).length;
      const word = f.state === 'done' ? '做完了' : !mine.length ? '还没开工' : !going.length ? '手上的都做完了' : '在做 ' + going.length + ' 件';
      const tags = going.map(r => tuning.label(tunings.get(r.id))).filter(Boolean);
      return '· ' + floorName(f) + '：' + word + (asks ? '，' + asks + ' 件等你' : '') + (going[0] ? '，眼下是「' + short(going[0].text, 18) + '」' : '')
        + (tags.length ? '（' + tags[0] + '）' : '');
    });
    const eta = await etaOf(folder).catch(() => null);
    const label = eta ? deliveryEta.label(eta, now()) : null;
    const tail = label ? label.title : open.size ? '还没有做完过同类的事，预计交付先不乱估。' : '';
    return answer(folder, ctx.raw, lines.join('\n') + (tail ? '\n' + tail : ''));
  }

  // ---- /stop ---------------------------------------------------------------------------------------------------------------------------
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
      } catch { /* one that will not stop does not keep the others going */ }
    }
    const where = ctx.floor ? '这一层' : '这个项目';
    if (!stopped.length) return answer(folder, ctx.raw, where + '现在没有在跑的活，不用停。');
    return answer(folder, ctx.raw, '停了' + stopped.map(r => '「' + short(r.text, 18) + '」').join('、') + '。正在跑的那一步收个尾就停，做过的都留着；想接着做，跟那一层说一声。');
  }

  // ---- /remember -----------------------------------------------------------------------------------------------------------------------
  async function remember(project, slash, ctx) {
    const folder = project.folder, text = String(slash.text || '').trim();
    if (!text) return answer(folder, ctx.raw, '记什么？在 /remember 后面写上，比如「/remember 注释一律用中文」。');
    projectStore.saveMemory(folder, { addDecision: text });
    return answer(folder, ctx.raw, '记下了：' + short(text, 60) + '。以后规划和干活都按这个来，在项目记忆里点 × 随时忘掉。');
  }

  const RUN = { model: modifier, effort: modifier, plan: modifier, research, review, rerun, status, stop, remember };
  // ctx: { floor, images, ref, attachmentKey, raw (the sentence as typed) }
  function run(project, slash, ctx) {
    const go = RUN[slash.action];
    if (!go) throw new Error('不认识「/' + slash.action + '」');
    return go(project, slash, ctx);
  }
  return { run, adopt, patchOf, fill };
}

module.exports = { make };
