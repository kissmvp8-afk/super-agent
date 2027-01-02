'use strict';
const cloud = require('./cloud-drivers');
// The page's actions for the floors of a building and for research floors (docs/desktop-floors-research.md). Kept out of main.js:
// main.js passes what it already has (its handle(), the backend, settings, the AI runner) and calls register() once.
//
//   floors:list           the building of the open project: its floors from the ground up, each with its requests and, for a
//                         research request, how it stands
//   floors:add            加高: shell floors on top ([{template, name?, goal}])
//   floors:activate/remove/rename/move
//   research:*            one research request: view, confirm the roadmap, start/stop, choose the next round, agree to a paid run,
//                         retry a stuck step, end the floor here
//   machines:*            the training machines (machine.js)
// A request submitted with a floor goes on that floor; one without, that reads like an experiment (训练、调参、奖励……) while the
// project has no research floor yet, gets one made for it (the page offers to undo that).

const fs = require('node:fs');
const path = require('node:path');

const { FloorStore, FloorError, TEMPLATES } = require('./floors');
const { SingleFlight } = require('./single-flight');
const { Research, ResearchError, normalizeRoadmap, best: bestResearchRound } = require('./research');
const { Machines, MachineStore, MachineError } = require('./machine');
const { Workspace } = require('./workspace');
const obsidian = require('./obsidian');
const { Documents, isDocument, surveySize } = require('./documents');
const floorMail = require('./floor-mail');
const floorAsk = require('./floor-ask');
const { FloorAsks } = floorAsk;
const { leadKind } = require('./floor-talk');
const { topicPlan, topicManager } = require('./research-topic');
const paper = require('./paper');
const paperRepro = require('./paper-repro');
const paperWork = require('./paper-work');
const disclosure = require('./ai-disclosure');
const costs = require('./costs');
const providers = require('./providers');
const fair = require('./fair-share');
const { classifyChapterDifficulty, classifyResearchTask, SwarmRouter } = require('./swarm-router');
const { allocateDirections } = require('./core/swarm-allocator');
const { writeProgressBrief } = require('./progress-brief');
const { Experts } = require('./experts');
const { expertActions } = require('./expert-actions');

// 调研 / 研究 / 写作 的关键词和先后顺序只在 request-split.js 定义一次；AI 判断不了时才按它们放层。
const requestSplit = require('./request-split');
const { looksLikeResearch, kindOf } = requestSplit;
// 调研边找边读: reading starts with what arrived after EARLY_MS; the AI web search gets WEB_WAIT in all, and slower sources
// LATE_WAIT once the first papers are read.
const EARLY_MS = 15000, LATE_WAIT = 60000, WEB_WAIT = 180000;
// Light work hands over cheapest-fast first (tier, then price); hard work keeps the quality order it was given.
// Light work handed over: same level first; within it, one whose already-paid subscription covers it (no new money: Gemini Hydrogen,
// then Claude Haiku) before a pay-as-you-go one (2026-11-30: when DeepSeek Flash cannot take it, Hydrogen does, on the plan's quota).
function relayOrder(ids, level) {
  if (level !== 'light') return ids;
  const { modelFor } = require('./providers'), { tierOf, rateOf, billingOf, pickQuickJob } = require('./costs');
  // When no source is given, prefer the catalog's substitutes within the same tier and billing class.
  const substitutes = new Set(Object.values(pickQuickJob.HANDOFF));
  const at = id => ({ id, tier: tierOf(id, modelFor(id, 'light')), paid: billingOf(id) === 'metered' ? 1 : 0, heir: substitutes.has(id) ? 0 : 1,
    rate: rateOf(id, modelFor(id, 'light')) });
  return ids.map(at).sort((a, b) => a.tier - b.tier || a.paid - b.paid || a.heir - b.heir || a.rate - b.rate).map(x => x.id);
}

// The building's own floor for words said in the building (not inside a floor), or null for the build floor / the usual placing.
// The words pick one kind of floor (request-split.js kindOf, the same order neededFloor uses); when the building has no floor of
// that kind it is null here, and placed() adds one. Only words that name no kind fall back to the active floor of a building
// without a build floor.
function floorForWords(all, text) {
  const real = all.filter(f => f.state !== 'done');
  const of = t => real.find(f => f.template === t && f.state === 'active') || real.find(f => f.template === t);
  const kind = kindOf(text);
  if (kind) return of(kind) || null;
  if (!real.length || all.some(f => f.template === 'build')) return null;
  return real.find(f => f.state === 'active') || real[0];
}

// Which kind of floor an ask needs when it is not plain building work, and why in one sentence (shown to the user). null = build.
function neededFloor(text) {
  const kind = kindOf(text);
  return kind ? { template: kind, why: requestSplit.WHY[kind] } : null;
}

function plain(error) {
  if (error instanceof FloorError || error instanceof ResearchError || error instanceof MachineError) return new Error(error.message);
  return error;
}

// Per module of an applied build, only the round that passed review and was applied (steps oldest first). Earlier drafts the
// reviewer sent back stay in the work ledger, not in the answer.
// Like the work ledger's own round (_round_work): the module's last main write and the extra jobs that acted after it.
function finalSummaries(work) {
  return (work?.modules || []).flatMap(m => {
    const good = (m.steps || []).filter(s => s.kind === 'write' && s.outcome === 'ok');
    const start = good.map(s => !s.role).lastIndexOf(true);
    return (start < 0 ? good : good.slice(start)).map(s => s.summary).filter(Boolean);
  });
}
function register({ handle, dataDir, decisionsFor = () => [], grades, quotas = () => ({}), work = null, credentials, pickFolder, pickMaterial = null, folderForProject, stageRefs = null, attachRefs = () => {}, openBrowser, officesFor = () => [], inventoryGithub, inventoryAssets, projectInfo, projectArchived = () => false, projectRemoved = () => false, githubToken = null, backend, settings, runAI, quickAnswer = null, secretOf, agents, critic, reviewAvailable = () => true, floorDone = () => {}, stopEarlyTraining, researchInDepth = null, searchScholar = null, scholarGuard = null, searchWithAIs = null, memberClipboard = null, memberExtensionFolder = null, pairedBrowser = null, memory = null, fetcher = fetch, send, notify, budget, planRequest = () => {}, briefFor = () => '', projectMemoryFor = () => '', chooseVault, confirmExternal = async () => false, openArtifact = async () => {}, expertServices = {}, onBusy = () => {}, shadow = () => null, routineWork = null, maxParallelFor = () => null, swarmFor = () => null, swarmRouter = null, held = () => [], coolingDown = () => false, feasibleJob = null, budgetTotals = null, swarmSplits = () => null, planOnlyFor = () => false, trouble = null, heldWork = null, worldsFor = null, tokensOf = null, quickJob = null, flowStats = null, usageNow = () => undefined }) {
  const router = swarmRouter || new SwarmRouter();
  const floors = new FloorStore(path.join(dataDir, 'floors.json'));
  const takeover=new (require('./takeover').Takeover)(path.join(dataDir,'takeovers'),{github:inventoryGithub,assets:inventoryAssets,tests:require('./inventory-tests').inspect});
  const machineStore = new MachineStore(path.join(dataDir, 'machines.json'));
  machineStore.savedToken=(id,m)=>credentials?.has(cloud.slot(m))===true;
  const machines = new Machines({store:machineStore});
  const rooms = require('./research-rooms');
  const offices = new (require('./research-offices').ResearchOffices)({floors,settings,agents,available:reviewAvailable,grades,quotas,work,critic,runAI,secretOf,shadow,
    research:()=>research,
    paidRooms:(_folder,ids)=>(ids || []).some(rid=>{const s=research.get(rid);return Boolean(s?.machine && machineStore.get(s.machine)?.paid);}),
    changed:(folder,f)=>{send('floors:changed',{folder}); scheduleOfficeNote(folder,f);},
    single:folder=>{if(settings.noteSingleAI?.()) notify(folder,'研究会审','现在只连了一家 AI，没有别家帮着挑毛病，建议再连一家。');}});
  const routines = require('./routines');
  const recurring = new routines.Routines({
    store:floors, changed:folder=>send('floors:changed',{folder}), notify,
    work:routineWork ? (folder,floor,options)=>routineWork.start(folder,floor,options) : null,
    read:(folder, source, floor)=>{
      if (source === 'external') {
        if (expertServices.offline?.()) return { findings: [], ids: floor?.routine?.known || [], alert: '' };
        const proj = floors.data.projects[folder];
        const surveyDocs = (proj?.floors || []).filter(f => f.template === 'survey').flatMap(f => f.requests.map(r => documents.get(r)).filter(Boolean));
        const keywords = [...new Set([floor?.goal, ...surveyDocs.map(d => d.goal)].filter(Boolean))].slice(0, 3);
        const repos = [...new Set(surveyDocs.flatMap(d => (d.field?.repos || []).filter(r => r.kind === 'code').map(r => r.title)))].slice(0, 5);
        return routines.externalWatch({ keywords, repos, knownIds: floor?.routine?.known || [], fetcher: externalFetch });
      }
      return source==='rounds' ? {rows:routines.researchRows(floors.data.projects[folder],id=>research.get(id))}
        : routines.projectRows(folder,where=>backend().request('request.list',{folder:where,all:true}));
    },
    write:async (folder,floor,body,signal)=>{
      const job=offices.job('execution');
      if (!job?.provider) throw new Error('请连接一位 AI，再点现在检查');
      const reply=await runAI(job.provider,'按用户的例行任务写一段中文简报，仅使用下面的本地变化记录。\n任务：'+floor.goal+(floor.routine?.note?'\n补充关注：'+floor.routine.note:'')+'\n记录：\n'+body.slice(0,12000),
        {mode:'plan',model:job.model,signal,secret:secretOf(job.provider),activity:{folder,step:'routine',name:floor.name},purpose:'例行运营'});
      return require('./redaction').scrubText(String(reply.tail || reply.output || ''))?.text.slice(0,2000) || '';
    },
  });
  const workRoot = path.join(dataDir, 'research-work');

  const vaultOf = folder => {
    const vault = settings.notesVault(folder);
    return vault && fs.existsSync(vault) ? vault : null;
  };
  // Research and survey: astra (or whoever leads) decides, Gemini critiques (2026-11-27); another AI only when Gemini is not there or
  // cannot take work now. Never the author itself while another one is connected.
  const researchCritic = author => {
    const have = (agents(settings.critics || []) || []).map(a => a?.id ?? a).filter(pid => typeof pid === 'string' && reviewAvailable(pid));
    const usual = require('./planning-review').selectCritic(author, { preferred: settings.critics, available: have, fallback: critic })?.critic || null;
    return usual && !settings.critics?.length ? shared(usual, 'review', have.filter(id => id !== author)) : usual;
  };
  // 按剩余额度轮流分 (fair-share.js): who takes the next piece among the AIs as good at it; as before when the workload is not known
  const shared = (usual, role, ids) => {
    const done = work?.();
    return done ? fair.next(usual, fair.suited(role, ids), { quotas: quotas?.() || {}, work: done }) : usual;
  };
  const who = () => {
    // the writer of a writing floor: the planning AI, unless it cannot work now (out of quota, failed twice in a row); then the first
    // one that can (reviewAvailable), the same rule research and survey floors already follow
    const plan = settings.roles.plan;
    const have = agents(settings.pinnedRoles?.plan ? [plan] : []).map(a => a.id);
    const fit = have.filter(id => reviewAvailable(id));
    const usual = plan && fit.includes(plan) ? plan : fit[0] || (plan && have.includes(plan) ? plan : have[0]) || null;
    const maker = usual && fit.includes(usual) && !settings.pinnedRoles?.plan ? shared(usual, 'plan', fit) : usual;
    return { maker, checker: maker ? critic(maker) : null };
  };

  // The floor's 看板 in Obsidian follows its progress (at most every 15 seconds).
  const boards = new Map();
  function board(request) {
    if (boards.has(request)) return;
    boards.set(request, setTimeout(() => {
      boards.delete(request);
      try {
        const state = research.get(request);
        const vault = state && vaultOf(state.folder);
        if (!vault) return;
        const f = floors.floorOf(state.folder, request);
        obsidian.writeBoard(vault, { project: path.basename(state.folder), title: (f && f.name ? f.name + ' · ' : '') + state.goal.slice(0, 30), state,
          running: research.running(request) });
      } catch { /* the notes are a convenience */ }
    }, 15000));
  }

  // A round just settled: the research floor says so in the chat room, once, with its small curve (research-report.js).
  function reportRound(request) {
    try {
      const state = research.get(request);
      const said = state && require('./research-report').roundReport(state);
      if (!said) return;
      const f = floors.floorOf(state.folder, request);
      if (f?.template !== 'research' || (floors.floor(state.folder, f.id).chat || []).some(m => m.report && m.report.request === request && m.report.round === said.round)) return;
      floors.say(state.folder, f.id, { role: 'floor', text: said.text, request, report: require('./round-card').dress(said.report, state) });
      send('floors:changed', { folder: state.folder });
    } catch { /* the report is a courtesy; the round itself is already saved */ }
  }

  const topics = topicManager({ floors, backend, startFloor, attachRefs, notify: folder => send('floors:changed', { folder }) });
  const experts = new Experts(path.join(dataDir,'experts.json'), {catalog: expertServices.catalog, defaultVault:() => (settings.everyProject || settings.projects || []).map(vaultOf).find(Boolean) || null});
  const migratePlanners = () => require('./idea-actions').migratePlanRoles(experts,expertServices.planningRoles?.() || []);
  migratePlanners();
  const paperRoot = path.join(dataDir,'papers');
  // A branch of a forked research round (research-fork.js) is on no floor itself: it works for its main line's floor, so its expert
  // checks and orders follow that floor (2026-12-15 第八次实测: branches were checked as a build floor and never passed).
  const branchParent = req => { try { return research.peek(req)?.forkOf?.parent || null; } catch { return null; } };   // research is set up below
  const homeFloor = (folder,req) => floors.floorOf(folder,req) || (branchParent(req) && floors.floorOf(folder, branchParent(req))) || null;
  const identity = (folder,req,goal) => {
    const f=homeFloor(folder,req);
    return { template:f?.template || 'build', goal:[f?.goal,goal].filter(Boolean).join(' ') };
  };
  const prepareTaste = async (folder, item, floor, words = item.text, revision = false) => {
    const goal = [expertServices.projectGoal?.(folder), floor?.goal, item.text].filter(Boolean).join('。');
    const describe = async ({ goal, scenes }) => {
      const provider = who().maker;
      if (!provider) return null;
      const ask = '你是这次出场的专家。根据目标，用一句短语概括口味适用的工作场合；相同用途沿用已有场合。'
        + '只返回场合，不带项目名、人名、具体数据或路径。已有场合和目标如下：\n' + JSON.stringify({ scenes, goal });
      if (quickAnswer) {   // one phrase: a program's text mode on its quota-saving model, not a full planning run
        const said = await quickAnswer(ask, { folder, purpose: '归纳专家口味的场合', timeout: 60000, fallback: { provider, model: null } });
        return String(said || '').trim();
      }
      const result = await runAI(provider, ask,
        { mode: 'plan', activity: { folder, request: item.id, step: 'taste', name: '归纳专家口味的场合' }, secret: secretOf(provider), purpose: '归纳专家口味的场合' });
      return (typeof result === 'string' ? result : result?.output || result?.tail || '').trim();
    };
    const changed = await experts.prepare(folder, item.id, floor?.template || 'build', goal, words, expertServices.askTaste,
      { revision, describe, relayed: words !== item.text && !revision });
    const vault = experts.vault();
    if (!changed?.length || !vault || !fs.existsSync(vault)) return;
    const rel = path.relative(fs.realpathSync(folder), fs.realpathSync(vault));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
      if (!(await confirmExternal('把这次记住的专家口味同步到 Obsidian？', changed.map(id => experts.get(id).name).join('、') + '\n' + vault))) return;
    }
    experts.sync(vault, changed, { tasteOnly: true });
  };
  const office=expertActions({experts, services:expertServices, runAI, who, secretOf, notify});
  const changed=folder=>send('floors:changed',{folder});
  const allowWrite=async(folder,dest)=>{const rel=path.relative(fs.realpathSync(folder),fs.realpathSync(dest));
    return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep) || await confirmExternal('允许本次写入项目外的文件夹？',dest);};
  // Coalesce a burst of room updates into one marked note and one external-write decision.
  const pendingNotes = new Map();
  function scheduleOfficeNote(folder, f) {
    if (f?.template !== 'research' || f.requests.length < 2 || !vaultOf(folder)) return;
    const key = folder + '\0' + f.id;
    if (pendingNotes.has(key)) { pendingNotes.get(key).dirty = true; return; }
    const work = {dirty:true};
    pendingNotes.set(key, work);
    work.promise = Promise.resolve().then(async () => {
      while (work.dirty) {
        work.dirty = false;
        const vault = vaultOf(folder);
        if (!vault) return;
        const files = require('./vault-files');
        const parts = ['Super Agent', obsidian.noteName(path.basename(folder)), '实验日志', obsidian.noteName(f.name), '方向之间.md'];
        const file = files.locate(vault,parts), content = offices.note(f);
        const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
        if (old?.toString('utf8') === obsidian.merged(file,content)) continue;
        if (!await allowWrite(folder,vault)) return;
        files.write(vault,parts,offices.note(f),{managed:true,expected:old});
      }
    }).catch(() => {}).finally(() => pendingNotes.delete(key));
  }
  // papers a 调研层 already found in its own field study (its snapshot) and the .bib files the person put in 资料室: a literature
  // order looks these up first instead of asking for them again
  const literatureSeeds=(folder,f)=>{
    const seeds=[];
    for(const id of f?.requests||[]){
      const file=documents.get(id)?.field?.snapshotFile;
      try{if(file)seeds.push(...(JSON.parse(fs.readFileSync(file,'utf8')).papers||[]).slice(0,30));}catch{/* snapshot is best-effort */}
    }
    seeds.push(...require('./survey-sources').personalSeeds(folder));
    return seeds.slice(0,60);
  };
  const externalFetch=(...args)=>{if(expertServices.offline?.())throw Error('当前处于离线模式');return fetcher(...args);};
  const academic = new (require('./survey-providers').AcademicProviderRegistry)({secrets:credentials,fetchImpl:externalFetch});
  const drive=new (require('./model-drive').DriveVerification)({keys:credentials,open:openBrowser,fetcher:externalFetch,client:settings.value?.driveClientId || process.env.SUPER_AGENT_DRIVE_CLIENT_ID});
  drive.folder=()=>settings.modelStore.folder;drive.binding=settings.value?.driveBinding;
  const models=new (require('./model-files').ModelFiles)({floors,settings,machines,drive,changed,confirmWrite:allowWrite,chooseFolder:pickFolder,onlineOnly:require('./drive-desktop').onlyOnline,notify,
    writeManifest:async(folder,table)=>{
      const files=require('./vault-files'); files.write(folder,['.super-agent','models.md'],'## 模型\n'+table,{managed:true});
      const vault=vaultOf(folder);
      if(vault && await allowWrite(folder,vault))files.write(vault,['Super Agent',obsidian.noteName(path.basename(folder)),'实验日志','模型.md'],'## 模型\n'+table,{managed:true});
    }});
  const platform=new (require('./machine-platform').MachinePlatform)({store:machineStore,machines,keys:credentials,notify,fetcher,offline:()=>expertServices.offline?.(),
    protectedModels:async mid=>!Object.values(floors.data.projects).some(p=>
      (p.models||[]).some(r=>r.machine===mid && !r.archived && !r.superseded && ['best','latest'].includes(r.kind) && !r.path) ||
      p.floors.some(f=>f.template==='research' && f.requests.some(id=>{const s=research.get(id),r=s?.rounds.at(-1);
        return s?.machine===mid && r?.run?.ok && (r.checkpoint || s.roadmap?.checkpoint) && r.step!=='decided';})))});
  const tickets=new (require('./floor-tickets').FloorTickets)({floors,offices,research:()=>research,changed,handsOff:()=>settings.handsOff,
    rental:(folder,t,to)=>{const rooms=t.room?[t.room]:to.requests;
      return to.template==='research' && rooms.some(id=>{const s=research.get(id);return s?.machine && machineStore.get(s.machine)?.paid;});},
    resume:(folder,id)=>{if(!id)return;
      const state=research.get(id);
      if(state?.folder===folder) {
        if(state.evidenceReview) research.resume(id,()=>{const current=research.get(id);return current?.evidenceReview && current.status!=='stopped' && current.ask?.kind!=='stuck';});
        else offices.wake([id]);
      }
      const d=documents.get(id);if(d?.folder===folder && d.waitingForTicket) {
        documents.resume(id,()=>{followPaper(folder,id);return true;});
      } else if(d?.folder===folder && d.paper) documents.resume(id,()=>followPaper(folder,id));
    },
    dispatch:async(folder,t)=>{
      if(t.kind==='literature') {
        const vault=vaultOf(folder),target=floors.floor(folder,t.to);
        if(target.state==='done' && !t.reopened){
          const receipt=floors.requestReopen(folder,target.id,{fromFloorId:t.from,note:t.text});
          if(!receipt.reopened){t.reopen=receipt.ticket.id;floors.save();return;}
          t.reopened=true;target.followups.find(item=>item.id===receipt.followup.id).officeTicket=t.id;floors.save();
        }
        // every scholarly library the floor's own paper search uses, and what the floor already holds, before the person is asked
        const fp=require('./field-papers');
        const keyOf=id=>{try{return credentials?.get('papers-'+id)||null;}catch{return null;}};
        const wide=fp.indexesFor({keyOf,scholar:scholarForRun(undefined,()=>{})});
        return orders.exclusive(folder,target.id,()=>require('./literature-order').perform({folder,t,vault,offices,allow:()=>allowWrite(folder,vault),offline:expertServices.offline?.(),persist:()=>floors.save(),
          fetcher:externalFetch,wide,seeds:literatureSeeds(folder,target)}));
      }
      const target=floors.floor(folder,t.to);
      if(target.template==='research'){
        const eligible=target.requests.map(id=>research.get(id)).filter(s=>s?.confirmed && s.machine && (!t.room || s.request===t.room));
        if(eligible.length===1){
          t.inRoom=true;t.work=eligible[0].request;floors.save();
          research.resume(t.work);return;
        }
      }
      const text=[t.text,t.why,'已确认的执行单',...t.order.steps.map(x=>x.text)].join('\n');
      const [item]=await backend().request('request.submit_suggestions',{folder,message_id:'ticket:'+t.id,suggestions:[{index:0,text}]});
      t.work=item.id;floors.save();
      if(!floors.floorOf(folder,item.id)) await placed(folder,item,t.to);
      else if(!research.get(item.id) && !documents.get(item.id))await startFloor(folder,floors.floor(folder,t.to),item);
    }});
  // A 递单 for papers, data or a check opens a lookup, not a topic: its survey is marked so when it is made (documents.js isFactCheckSurvey).
  const lookupFor=(folder,request)=>({factCheck:tickets.all(folder).some(t=>t.work===request && ['literature','data','check'].includes(t.kind))});
  const orders=new (require('./floor-orders').FloorOrders)({floors,offices,changed});
  // 层与层之间轻量互问（floor-ask.js）
  const asks=new FloorAsks({floors,quick:()=>quickJob?.() || null,
    lead:(f,exclude)=>{try{return offices.job(leadKind(f.template),exclude,'talk');}catch{return null;}},
    changed:folder=>send('floors:changed',{folder}),
    records:async(folder,f)=>{
      const out=[];
      const codeOf=async(s,r)=>{ if(!r.change?.commit || !r.baseCommit)return null;
        try{return await Workspace.for(workRoot,s.request).diffText(r.baseCommit,r.change.commit);}catch{return null;} };   // the working copy is gone
      for(const id of f.requests) {
        const s=f.template==='research'?research.get(id):documents.get(id);
        if(s?.folder!==folder) continue;
        if (f.template === 'research') {
          // 互问只引用有效实验。总管查原始记录时仍能看到作废轮和原因。
          out.push(...await floorAsk.researchRecords({ ...s, rounds:s.rounds.filter(r => !r.basisChanged) }, codeOf));
        } else out.push(...floorAsk.documentRecords(s,manager.papers(s)));
      }
      return out;
    },
    run:async(job,prompt,{folder,request,signal,light,name})=>{
      const result=await runAI(job.provider,prompt,{folder,request,mode:'plan',model:job.model,signal,secret:secretOf(job.provider),purpose:path.basename(folder)+' · '+name,
        ...(light?{level:'light'}:job.effort?{effort:job.effort}:{})});
      return typeof result==='string'?result:result?.output || result?.tail || '';
    }});
  const asking=run=>asks.wrap(run,(folder,source,evidence)=>{if(evidence)askedFacts(folder,source,evidence);});
  // only what the research floor said about its own experiments is a 实验设定 of the paper
  const askedFacts=(folder,source,evidence)=>paper.addAsked(evidence,asks.mine(folder,source).filter(a=>a.status==='done' && floors.floor(folder,a.to)?.template==='research'));
  const early = new (require('./early-handoff').EarlyHandoff)({
    floors, advance: topics.advance, engine: f => f.template === 'research' ? research : documents,
    ask: async (s, words, signal) => (await offices.draft(s.paper ? 'plan' : 'research', words, s.folder, s.request,
      s.early ? '核对楼下的新结论' : '安排先写的章节', signal)).text,
    reopen: require('./paper-work').reopen, validate: require('./research').normalizeRoadmap,
    stop: stopEarlyTraining, changed: folder => send('floors:changed', { folder }),
  });
  const manager = {
    early, orders,
    powerForRound:(m,s,signal)=>platform.start(m,signal),
    ticket:(folder,req,raw)=>tickets.request(folder,req,raw),
    literature:(s,raw)=>tickets.request(s.folder,s.request,{...raw,kind:'literature'}),
    papers:s=>tickets.all(s.folder).filter(t=>t.source===s.request && t.kind==='literature' && t.status==='done').flatMap(t=>t.papers || []),
    priorLiterature:s=>tickets.all(s.folder).filter(t=>t.source===s.request && t.kind==='literature')
      .slice(-3).map(t=>({id:t.id,floor:t.to,text:t.text,why:t.why})),
    validFloor:(folder, floorId)=>{
      if (!floorId || typeof floorId !== 'string') return false;
      try {
        const f = floors.floor(folder, floorId);
        return Boolean(f && ['survey', 'research', 'writing'].includes(f.template));
      } catch { return false; }
    },
    async receipts(s) {
      const result = [];
      const supplements = (s.evidenceReview.materials || []).map(f => '[[' + f + ']]');
      let changed = false;
      for (const q of s.evidenceReview.questions) {
        if (!q.id) {
          const created = await manager.literature(s, q);
          q.id = created.id;
          changed = true;
        }
        const id = q.id;
        const ticket = tickets.all(s.folder).find(t => t.id === id && t.source === s.request && t.kind === 'literature');
        if (!ticket) throw Error('原来的文献单暂时找不到，请核对这条需求的资料');
        const receipt = require('./research-evidence').ticketEvidence(ticket);
        if (ticket.status === 'done' || supplements.length) {
          for (const source of supplements) if (!receipt.sources.some(p => p.source === source))
            receipt.sources.push({id:'S' + (receipt.sources.length + 1),source,text:''});
          if (receipt.sources.some(p => !p.text)) {
            const data = {sources:receipt.sources.map(p=>p.source), texts:Object.fromEntries(receipt.sources.filter(p=>p.text).map(p=>[p.id,p.text]))};
            const texts = await surveyTexts(s.folder,data);
            for (const p of receipt.sources) if (!p.text) p.text = texts[p.id]?.slice(0,1200) || '';
          }
          receipt.supplemented = receipt.sources.some(p => p.text && supplements.includes(p.source));
        }
        result.push(receipt);
      }
      if (changed) research.save(s);
      return result;
    },
    grade: (...args) => offices.grade(...args),
    fallbackResearch:provider=>offices.job('research',[provider]),
    async roadmapPanel(s,job,signal,receipts=[]){
      const {goal,thresholds,train,eval:evaluate,notes}=s.roadmap,proposal={goal,thresholds,train,eval:evaluate,notes, ...(s.roadmap.optimization ? {optimization:s.roadmap.optimization} : {}),
        ...(s.roadmap.collection ? {collection:s.roadmap.collection,instrument:s.roadmap.instrument} : {})};
      return require('./planning-review').convene({planner:job.provider,...offices.panel(job,s.folder),proposal,
        context:[s.goal,s.stairs,rooms.context(floors.floorOf(s.folder,s.request),s.request),receipts.length ? '刚收到的文献原文和取舍：'+JSON.stringify(receipts) : ''].filter(Boolean).join('\n'),
        run:(provider,prompt,step)=>offices.call(provider===job.provider?job:{provider,model:providers.modelFor(provider,'hard')},prompt,s.folder,s.request,'实验路线图会审',signal,step),
        apply: (_, p) => normalizeRoadmap(p), arbitrate: ['easy', 'full'].includes(settings?.handsOff),
        validate: p => { try { normalizeRoadmap(p); return true; } catch { return false; } } });
    },
    receiveOffice:s=>offices.receive(s),
    waitingTickets:(folder,req)=>tickets.all(folder).some(t=>t.source===req && ['asked','accepted','running'].includes(t.status)),
    roomState:s=>{
      const f=floors.floorOf(s.folder,s.request), room= f && enrich(s.folder,f,{rooms:[{id:s.request}]}).rooms[0];
      return {models:models.list(s.folder,s.request),slot:room?.slot||null,spent:room?.spent||0,
        ...(f?.requests.length>1?{jointResults:[...(f.jointHistory || []),f.joint].filter(j=>j?.rooms.includes(s.request)).flatMap(j=>(j.results || []).map(r=>({joint:j.id,stage:r.stage,room:r.room,round:r.round,metrics:r.metrics,passed:r.passed}))),paused:room?.paused}:{})};
    },
    roomMeta(state,raw) {
      const f=floors.floorOf(state.folder,state.request); if(!f) return {};
      const initial=f.roomMeta?.[state.request];
      const row=rooms.metadata(f,state.request,initial && !state.roadmap ? {...raw,...initial} : raw);
      if(!row.direction && !row.shared.length && !initial) return {};
      (f.roomMeta??={})[state.request]={...initial,...row}; offices.change(state.folder,f); return row;
    },
    officeNext:(s,next)=>{
      const joint=offices.next(s,next);
      if(joint!==next || s.pivotTransfer || s.pivotStop || ['asked','judging'].includes(s.pivot?.status))return joint;
      const r=s.rounds.at(-1);
      // a 递单 taken by this office belongs to the floor it was sent to: an office moved elsewhere does not run it there
      const here=floors.floorOf(s.folder,s.request)?.id;
      const t=tickets.all(s.folder).find(t=>t.inRoom && t.work===s.request && t.to===here && t.status==='running' && !s.rounds.some(x=>x.ticket===t.id && (x.ticketGen||0)===(t.gen||0)));
      if(t && s.confirmed && (!r || ['decided','joint-stopped'].includes(r.step)))return {kind:'begin',n:(r?.n??-1)+1,auto:false,ticket:t.id,ticketGen:t.gen||0,
        plan:{title:'递单 · '+t.text.slice(0,24),what:t.order.steps.map(x=>x.text).join('。')}};
      return next;
    },
    // before a 递单's round starts its machine: the 递单 is still this office's, on this floor, at the generation the round took
    ticketCurrent:(s,r)=>{
      const t=r.ticket && tickets.all(s.folder).find(t=>t.id===r.ticket);
      return !t || (t.inRoom && t.work===s.request && t.to===floors.floorOf(s.folder,s.request)?.id && (r.ticketGen||0)===(t.gen||0));
    },
    async roundDecided(s,r,best){
      if(r.ticket){
        const t=tickets.all(s.folder).find(t=>t.id===r.ticket);
        // measured on another floor than the one the 递单 asked, or by an office the 递单 was taken from meanwhile (moved away and
        // handed out again, even if it came back): not this 递单's answer
        if(t && r.run?.ok && t.to===floors.floorOf(s.folder,s.request)?.id && t.inRoom && t.work===s.request && (r.ticketGen||0)===(t.gen||0)){
          const values=r.data?.metrics || {};
          const result=t.metric && require('./floor-tickets').measurement(s,r,{...t.scope,metric:t.metric});
          if(t.metric && !result){t.status='declined';t.decision='第 '+r.n+' 轮没有符合递单范围和精度的指标 '+t.metric;tickets.receipt(s.folder,floors.floor(s.folder,t.from),t);}
          else tickets.delivered(s.folder,t.id,(result || '办公室 '+s.request+' 第 '+r.n+' 轮，'+JSON.stringify(values))+'。'+(r.conclusion?.text||''));
        }
      }
      await early.deliver(s);
      const row=models.record(s,r,best);
      if(row) await models.fetch(s.folder,s.request,r.n);
      await offices.decided(s,r,best);
    },
    roomPivot(s,p) {
      const f=floors.floorOf(s.folder,s.request);
      if(!rooms.send(f,s.request,p.verdict.room,s.rounds.at(-1).n,'heads-up',p.verdict.question)) throw Error('找不到要提醒的办公室');
      offices.change(s.folder,f);
    },
    readMail(s) {
      const f=floors.floorOf(s.folder,s.request);
      if(!f || f.requests.length<2) return;
      const unread=rooms.inbox(f,s.request);
      const delivered=[...unread.filter(m=>m.kind==='result').slice(-5),...unread.filter(m=>m.kind!=='result').slice(-12).filter(m=>m.kind==='answer')];
      return ()=>{if(delivered.length){rooms.read(f,s.request,delivered.map(m=>m.n));floors.save();}};
    },
    async planMail(s,r,signal) {
      const f=floors.floorOf(s.folder,s.request);
      if(!f || f.requests.length<2 || r.officePlan) return;
      const mail=rooms.inbox(f,s.request);
      const required=mail.filter(m=>m.kind==='heads-up');
      if (!required.length) return; // Ordinary mail rides along with the next scheduled model turn.
      const prompt='根据下一轮计划和收件箱安排实验。逐条回应共享配置提醒：重跑基线、固定旧值或说明不受影响的理由。只给 JSON {"plan":"具体安排","responses":[{"n":编号,"decision":"rebaseline 或 pin 或 unaffected","why":"理由"}]}。'+JSON.stringify(r.plan)+rooms.context(f,s.request)+'\n必须回应的提醒：'+JSON.stringify(required.map(({n,text})=>({n,text})));
      for(let i=0;i<2;i++) {
        const {text}=await offices.draft('research',prompt+(i?'\n上一稿漏答了共享配置提醒，请逐条回应。':''),s.folder,s.request,'处理办公室提醒',signal,
          {check:t=>JSON.parse(t.trim())});
        const value=JSON.parse(text.trim());
        if(!rooms.words(value.plan) || !required.every(m=>value.responses?.some(x=>x.n===m.n && ['rebaseline','pin','unaffected'].includes(x.decision) && rooms.words(x.why)))) continue;
        r.officePlan=rooms.words(value.plan)+' '+required.map(m=>rooms.words(value.responses.find(x=>x.n===m.n).why)).join('；');
        r.plan.what+='。'+r.officePlan; research.save(s); rooms.read(f,s.request,required.map(m=>m.n)); floors.save(); return;
      }
      throw Error('两次安排都没有逐条回应共享配置提醒，这一步先停下。可以点「再试一次」，或在「AI 助手」里换一家来拍板。');
    },
    judgePivot: (state, pivot, signal) => require('./pivot-planning').judgePivot({
      state, pivot, signal, floors, experts, settings, agents, reviewAvailable, critic, runAI, secretOf, cells:grades?.(), single:offices.single,
    }),
    applyPivotAmendment: (state, patch) => require('./pivot-planning').applyPivotAmendment(floors, state, patch),
    async reopenPivot(state, pivot) {
      const from = floors.floorOf(state.folder, state.request);
      if (from?.template !== 'research') throw new Error('找不到提出补充的研究层');
      const target = pivot.verdict.floor;
      const origin = { request: state.request, id: pivot.id };
      const result = await reopen(state.folder, target, { fromFloor: from.id, note: pivot.verdict.question }, origin);
      if (result.declined) cancelHandoff(state.folder,origin);
      return { floor: target, request: result.followup?.request || null };
    },
    contract: (state, action, args = {}) => backend().request('professional.' + action, { folder: state.folder, request: state.request, ...args }),
    prepareTaste,
    context: (folder, req, goal='', pro = false) => {
      const type=identity(folder,req,goal);
      const supplement = expertServices.supplements?.(folder, req);
      return (supplement ? supplement + '\n执行以已批准的大纲和授权为限；补充超出范围时，先报告需要变更的内容。' : '')
        + (['research', 'survey', 'writing'].includes(type.template)
          ? '\n项目的研究工作笔记（原文出处、竞争解释和未解决问题）：\n' + researchNotebook(folder) : '')
        + '\n如果需要其他层的实测数据或文献，将 tickets:[{floor,kind:"experiment|literature|data|check",text,why,metric?,round?,precision?}] 放进汇报。已经收到的递单结果：'+JSON.stringify(tickets.view(folder,floors.floorOf(folder,req)||{}).filter(t=>t.from===floors.floorOf(folder,req)?.id && ['done','declined'].includes(t.status)).slice(-5))
        + (type.template==='survey' ? '\n本次文献单读到的材料：'+JSON.stringify(manager.papers({folder,request:req}).slice(-10).map(p=>({source:p.link,title:p.title,read:p.depth || '全文',result:p.result,excerpt:p.excerpt}))) : '')
        + rooms.context(floors.floorOf(folder,req),req)
        + floorMail.instructions(floors, folder, req) + experts.prompt(folder, req, type.template, type.goal)
        +(pro ? '\n请用专业术语说明判断。专家清单每条给出证据，指出违反的标准、具体接口或文件及原因。' : '')
        +'\n首次需要陌生领域知识时，可随汇报附 expertCandidate:{name,url}，url 填对应工具的官方文档。';
    },
    inspect: (folder,request,scope,attempt,evidence,checks,goal='') => experts.inspect({folder,request,...identity(folder,request,goal),scope,attempt,evidence,checks,professional: evidence.professional === true}),
    buildReport(folder, request, step, output) {
      return output.replace(/<<<(RESULT_JSON|CHECK_JSON|REVIEW_JSON)\s*([\s\S]*?)\s*\1>>>/g, (original, tag, text) => {
        let result;
        try { result = JSON.parse(text); } catch { return original; }
        if (!result || typeof result !== 'object') return original;
        if (result.expertCandidate) manager.suggest(folder, request, result.expertCandidate);
        if (tag === 'REVIEW_JSON' && ['ok','changes'].includes(result.verdict) && Array.isArray(result.problems)) {
          const gate = manager.inspect(folder,request,'module-'+step.module,step.round || 1,
            {reviewed:true,professional:step.professional === true},result.expertChecks,step.name);
          if (gate.problems.length) {
            result.verdict = 'changes';
            result.problems = [...new Set([...result.problems,...gate.problems])].slice(0,10).map(v=>String(v).slice(0,300));
          }
        }
        delete result.expertCandidate;
        delete result.expertChecks;
        return '<<<'+tag+'\n'+JSON.stringify(result)+'\n'+tag+'>>>';
      });
    },
    suggest: (folder,id,candidate) => office.suggest(folder,id,candidate).catch(()=>{}),
    deliver: (folder, req, messages) => floorMail.deliver({ floors, folder, request: req, messages, reopen,
      brief: (folder, f) => [f.goal, briefFor(folder, f)].filter(Boolean).join('\n'), delivered: publishedOn,
      ask: (source, target, text) => { if (!asks.targets(folder, source).some(f => f.id === target.id)) return false;
        asks.ask(folder, source, { floor: target.id, text }).catch(() => {}); return true; } }),
  };
  async function syncDocument(s, { explicit = false } = {}) {
    const vault = vaultOf(s.folder);
    if (!vault && settings.notesVault(s.folder)) {
      if (explicit) throw new Error('笔记库暂时离线，请连接后继续同步');
      s.syncWarning = '笔记库暂时离线，交付已继续；连接后可再同步';
      return;
    }
    const floor = floors.floorOf(s.folder, s.request);
    if (floor?.template !== s.template) throw new Error('这条需求已经移到另一层');
    if (vault) {
      if (!explicit) {
        try {
          const rel = path.relative(fs.realpathSync(s.folder), fs.realpathSync(vault));
          const outside = rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
          if (outside && !(await confirmExternal('同步本层结论到 Obsidian？', floor.name + '\n' + vault))) {
            s.syncWarning = '未同步到项目外笔记库，稍后可手动同步';
            return;
          }
        } catch {
          s.syncWarning = '笔记库路径暂时不可读，交付已继续';
          return;
        }
      }
      obsidian.writePackage(vault, { project: path.basename(s.folder), floor: floor.name, text: s.handoff, pkg: s.draft });
      delete s.syncWarning;
    }
  }
  async function syncDelivery(s, explicit = false) {
    const vault = vaultOf(s.folder);
    const hasPaper = Boolean(s.paper?.bundle);
    // Finish a whole topic with one vault confirmation for its paper and expert notes.
    if (!hasPaper && floors.data.projects[s.folder]?.topic) return;
    if (!explicit && s.syncDecision) return;
    const selected = experts.vault();
    const apartment = selected && fs.existsSync(selected) ? selected : null;
    const exportPaper = hasPaper && Boolean(vault);
    const roots = [...new Set([exportPaper && vault, apartment].filter(Boolean))];
    if (roots.length) {
      const projectRoot = fs.realpathSync(s.folder);
      const outside = roots.some(root => {
        const rel = path.relative(projectRoot, fs.realpathSync(root));
        return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
      });
      const contents = [exportPaper && '论文与工程文件', apartment && '本次专家卡片'].filter(Boolean).join('、');
      if (outside && !(await confirmExternal('同步本次交付到 Obsidian？', contents + '\n' + roots.join('\n')))) {
        s.syncDecision = 'later';
        return;
      }
      if (exportPaper) {
        paper.sync(paperRoot, vault, s);
        await syncDocument(s, { explicit: true });
      }
      if (apartment) experts.sync(apartment);
    }
    s.syncDecision = hasPaper && !vault ? 'paper-local' : selected && !apartment ? 'experts-local' : 'synced';
  }
  // 综合室: when every office on a research floor has delivered, one cross-direction conclusion (research-offices.js synthesize).
  // The synthesis is kept with the evidence it read (key); a later delivery, a newer joint result or letter, or a stop makes an
  // older run's answer void, so only the latest one is delivered. Returns {text, pkg}, or null when this run was overtaken/stopped.
  const synthRuns = new Map();   // floor id -> {gen, ctl}
  const evidenceKey = input => require('node:crypto').createHash('sha256').update(input).digest('hex');
  function stopSynthesis(folder, request) {
    const f = floors.floorOf(folder, request), run = f && synthRuns.get(f.id);
    if (!run) return;
    f.synthesisStops = (f.synthesisStops || 0) + 1;   // a 重做 pressed before this stop does not undo it
    run.ctl.abort(); synthRuns.set(f.id, { gen: run.gen + 1, ctl: new AbortController() });
    f.synthesisPending = 'stopped'; floors.save(); send('floors:changed', { folder });
  }
  async function synthesizeRooms(folder, floorId) {
    const ro = require('./research-offices');
    for (let attempt = 0; ; attempt++) {
      const f = floors.floor(folder, floorId);
      if (!f || f.requests.some(id => !f.deliveries?.[id])) return null;
      const input = ro.synthesisInput(f, f.deliveries, id => research.get(id));
      const key = evidenceKey(input);
      const before = synthRuns.get(f.id);
      before?.ctl.abort();
      const run = { gen: (before?.gen || 0) + 1, ctl: new AbortController(), key };
      synthRuns.set(f.id, run);
      let synthesis = f.synthesis?.key === key ? f.synthesis.result : null, failure = null;
      if (!synthesis) {
        try { synthesis = await offices.synthesize(folder, f, input, researchCritic, run.ctl.signal); }
        catch (e) { if (run.ctl.signal.aborted) return null; failure = e; }
      }
      if (synthRuns.get(f.id) !== run || run.ctl.signal.aborted) return null;   // overtaken by a newer run, or stopped
      const now = floors.floor(folder, floorId);
      if (!now || now.requests.some(id => !now.deliveries?.[id])) { synthRuns.delete(f.id); return null; }
      const moved = evidenceKey(ro.synthesisInput(now, now.deliveries, id => research.get(id))) !== key;
      if (moved && attempt < 2) continue;   // new evidence came in meanwhile: read it again
      synthRuns.delete(f.id);
      if (moved) {
        // The evidence kept changing: hand over the directions' own conclusions, without a synthesis that may be out of date.
        synthesis = null;
        now.synthesisPending = 'stale';
        notify(folder, '跨方向综合先没写', '综合时一直有新结果或来信进来。各方向的结论先往上交；稍后在公告栏或「待你处理」里点「重做综合」补上，不用重跑实验。');
      } else if (synthesis) { now.synthesis = { key, result: synthesis, at: Date.now() }; delete now.synthesisPending; }
      else {
        now.synthesisPending = 'failed';
        notify(folder, '跨方向综合没写成', (failure?.message || '') + '。各方向的结论照常往上交；可以在公告栏或「待你处理」里点「重做综合」补上，不用重跑实验。');
      }
      floors.save();
      const text = ro.synthesisText(synthesis, now.requests.map(id => '【' + (now.roomMeta?.[id]?.direction || '方向') + '】' + now.deliveries[id].text));
      const pkg = ro.fitPackage({ template: 'research', directions: now.requests.map(id => ({ request: id, ...now.deliveries[id].pkg })), ...(synthesis ? { synthesis } : {}) }, require('./floors').LIMITS.package - 1000);
      return { text, pkg };
    }
  }
  // 「重做综合」: the floor's offices all delivered but the synthesis failed or was stopped. Runs it again from the delivered
  // handoffs (no new experiment); a finished floor gets its handoff and package replaced, an unfinished one hands over now.
  const redoFlights = new (require('./single-flight').SingleFlight)();
  // Two 重做 presses for the same floor share one run (and one model call).
  function redoSynthesis(folder, input = {}) {
    const f = floors.floor(folder, id(input.floor));
    const stops = f.synthesisStops || 0;
    return redoFlights.run(folder + '\0' + f.id, () => redoOnce(folder, f.id, stops));
  }
  // 递单 taken by an office that is not (or no longer) on the floor they were sent to: handed back, a new generation, so a round
  // the old office still finishes cannot answer them
  function releaseTickets(folder, request = null, dest = null) {
    const out = [];
    for (const t of tickets.all(folder)) {
      if (!t.inRoom || !t.work || !['running', 'accepted'].includes(t.status) || (request && t.work !== request)) continue;
      const at = request ? dest : floors.floorOf(folder, t.work)?.id;
      if (at === t.to) continue;
      delete t.inRoom; delete t.work; t.status = 'running'; t.gen = (t.gen || 0) + 1;
      out.push(t);
    }
    return out;
  }
  const floorRuns = new Map();   // floor id -> the delivery (synthesis, then handover) running for it
  async function redoOnce(folder, floorId, stops = null) {
    const running = floorRuns.get(floorId);
    if (running) { await running.catch(() => {}); }
    const f = floors.floor(folder, floorId);
    if (stops != null && (f?.synthesisStops || 0) !== stops) return { ok: false, stopped: true };   // stopped after 重做 was pressed
    if (f?.template === 'research') { backfillRooms(f); floors.save(); }
    if (f?.template !== 'research' || f.requests.length < 2 || f.requests.some(r => !f.deliveries?.[r])) throw Error('这一层的方向还没有全部交付');
    if (!f.synthesisPending && f.synthesis && f.state === 'done' && !openTickets(folder, f.requests, f.id).length) return { ok: true };   // this version is already handed over
    const out = await synthesizeRooms(folder, f.id);
    if (!out) return { ok: false };
    await handOver(folder, f.id, out.pkg, out.text, f.requests);
    const vault = vaultOf(folder);
    if (vault) try { obsidian.writePackage(vault, { project: path.basename(folder), floor: f.name, text: out.text, pkg: out.pkg }); } catch { /* the vault went offline */ }
    send('floors:changed', { folder });
    return { ok: !f.synthesisPending };
  }
  function backfillRooms(f) {
    for (const id of f.requests) {
      if (f.deliveries?.[id]) continue;
      let s = null;
      try { s = research.get(id); } catch { /* an unreadable record is not backfilled */ }
      if (s?.status === 'done' && s.handoff) (f.deliveries ??= {})[id] = { pkg: s.handoff, text: require('./research').handoffText(s.handoff) };
    }
  }
  // What a finished request handed over on the floor it was done on, for a 补单 asked by number that has no receipt of its own
  // (one published before receipts were kept): the research handoff, the document's (its archived copy when the request moved
  // to another kind of floor since), or the applied work's summary.
  async function publishedOn(folder, floorId, request) {
    try { return await readPublished(folder, floorId, request); } catch { return null; }   // an unreadable record answers nothing
  }
  async function readPublished(folder, floorId, request) {
    const f = floors.floor(folder, floorId);
    if (!f || !request) return null;
    if (f.template === 'research') {
      const s = floors.floorOf(folder, request)?.id === f.id ? research.get(request) : null;
      return s?.status === 'done' && s.handoff ? require('./research').handoffText(s.handoff) : null;
    }
    if (isDocument(f.template)) return documents.delivered(request, f.template);
    // the applied work answers only for the development floor that holds the request: moved to another before it was delivered
    // here, its work there is not this floor's delivery (one delivered here first keeps its checked receipt)
    if (f.template === 'build' && floors.floorOf(folder, request)?.id === f.id) return appliedText(folder, request, null);
    return null;
  }
  async function appliedText(folder, request, note) {
    const work = await backend().request('work.state', { folder, request }).catch(() => null);
    if (!work?.applied) return null;
    return (finalSummaries(work).join('\n') || (note ? '已交付补充需求「' + note + '」。' : '已交付并应用到项目。')).slice(0, 4000);
  }
  // A delivered paper takes in what came back later (paper-followup.js): a finished ablation below, the 回单 of its reviewer
  // tickets. Returns true when chapters went back to be rewritten, so that documents.resume starts the writer.
  function followPaper(folder, id) {
    let s;
    try { s = documents.get(id); } catch { return false; }
    const f = s?.folder === folder && s.paper?.bundle && floors.floorOf(folder, id);
    if (!f) return false;
    const plans = [];
    for (const item of floors.room(folder, f.id)) {
      if (item.template !== 'research') continue;
      for (const req of floors.floor(folder, item.floor)?.requests || []) {
        const state = research.get(req);
        if (state?.folder === folder && state.status === 'done' && state.ablation) plans.push({ request: req, plan: state.ablation });
      }
    }
    const outcome = require('./paper-followup').follow(s, { plans, tickets: tickets.all(folder).filter(t => t.source === id) });
    const moreToRoute = !routing.has(id) && s.paper?.rebuttal && !s.paper.rebuttal.mock?.final && require('./paper-rebuttal').routeItems(s).length > 0
      && tickets.all(folder).filter(t => ['asked', 'accepted', 'running'].includes(t.status) && (t.from === f.id || t.to === f.id)).length < 3;
    if (moreToRoute) void routeRebuttal(folder, id).catch(() => {});
    if (!outcome) return false;
    if (outcome === 'revise') s.error = null;
    documents.save(s);
    return outcome === 'revise';
  }
  // 再审满次数后剩下的严重意见（paper.mockLeft）：按它们再改一轮，或者就这样交付。改完这一轮不再自动审
  async function decideLeft(folder, request, revise) {
    const doc = documents._document(folder, request);
    if (!doc.paper?.mockLeft) throw Object.assign(Error('没有等你决定的审稿意见，可能已经处理过了'), { status: 409 });
    if (doc.status !== 'done') throw Error('论文正在修订，等这一轮改完再决定');
    delete doc.paper.mockLeft;
    const plan = doc.paper.rebuttal?.mock && doc.paper.rebuttal;
    if (plan) delete plan.mock.final;
    if (!revise && plan) for (const q of require('./paper-rebuttal').allItems(doc)) {
      delete q.autoWrite;
      if (q.status !== 'done') Object.assign(q, { status: 'done', autoReply: { status: 'declined', by: 'user', at: Date.now() } });
    }
    documents.save(doc);
    if (revise) { await routeRebuttal(folder, request); followPapers(folder); }   // tickets out first, then the writing comments start their chapters
    send('board:changed', { folder });
  }
  function followPapers(folder) {
    for (const f of floors.data.projects[folder]?.floors || [])
      if (f.template === 'writing') for (const id of f.requests) documents.resume(id, () => {
        if (followPaper(folder, id)) return true;
        // 最后一张单子被退回、没有东西要改写时，论文不会再交付一次：再审从这里接着走。没审过的旧论文不在这里开审
        if (documents.get(id)?.paper?.mockRounds?.length) void reviewPaper(folder, id);
        return false;
      });
  }
  // The expert panel reviews the delivered paper as a whole (paper-mock-review.js, paper-review-panel.js): reviewers on AIs other
  // than the chapters' authors each read it for one direction, a handling editor merges and rules and scores the venue's rubric,
  // and the comments enter the rebuttal flow by themselves (tickets below, writing comments straight back to the chapter). Once
  // per paper; a review that finds the manuscript changed under it is tried once more. Never asks the person, never replaces a
  // review they pasted. force: the person asked for another review from the paper page.
  // AI calls: one per seat (five, six for a paper with causal claims), one more for a seat whose AI failed (on another AI), and the editor (a second editor only
  // when the first gave no usable answer).
  const paperReviews = new Map();
  // The project's experts of the writing, research and survey floors for this paper: the research floor's statistics and rigour
  // experts take part in the review too, not only the writing floor's.
  // review: the words that call the reviewing experts in (审稿 …). An expert they alone bring in takes part only when it is a
  // general reviewer (a seat's name, 责任编辑, 论文审稿…); one for a field (医学审稿人, say) must match the paper's own words
  // (2026-12-12 实测: a medical reviewer sat on the panel of a CartPole paper only because its triggers held 审稿).
  function reviewExperts(folder, request, goal, review = '') {
    const seen = new Map(), general = require('./paper-review-panel').generalReviewer;
    for (const template of ['writing', 'research', 'survey']) {
      for (const p of experts.match(folder, request, template, goal)) if (!p.problem && !seen.has(p.id)) seen.set(p.id, p);
      if (review) for (const p of experts.match(folder, request, template, goal + ' ' + review))
        if (!p.problem && !seen.has(p.id) && general(p.name)) seen.set(p.id, p);
    }
    return [...seen.values()];
  }
  // The public-library modules the panel names, read in full (library.js checks every download against the index); a library
  // that cannot be reached only leaves them out. Returns name → text.
  async function reviewModules(names) {
    const texts = new Map();
    const catalog = process.env.SUPER_AGENT_OFFLINE === '1' ? null : expertServices.catalog?.();
    if (!catalog || !names.length) return texts;
    try { await catalog.refresh?.(); } catch { /* the cached index still serves */ }
    const panel = require('./paper-review-panel');
    for (const entry of panel.resolve(names, catalog.list?.() || [])) {
      try {
        const pkg = await catalog.get(entry.id);
        if (pkg) for (const n of names) if (n === entry.name || entry.name.split('：')[0] === n) texts.set(n, panel.moduleText(pkg));
      } catch { /* a module that does not check out is not read */ }
    }
    return texts;
  }
  async function reviewPaper(folder, request, { force = false } = {}) {
    const pmr = require('./paper-mock-review'), panel = require('./paper-review-panel');
    if (floors.floorOf(folder, request)?.early) {
      if (force) throw Error('等研究层正式交付并核对完再审整篇');
      return null;
    }
    if (paperReviews.has(request)) { if (force) throw Error('专家团正在审这篇论文'); return null; }
    let s;
    try { s = documents.get(request); } catch { return null; }
    if (s?.folder !== folder || !floors.floorOf(folder, request) || documents.running(request)) {
      if (force) throw Error('请在论文暂停时请专家团审稿');
      return null;
    }
    const outstanding = () => tickets.all(folder).some(t => t.source === request && ['asked', 'accepted', 'running'].includes(t.status));
    const why = pmr.due(s, { waiting: outstanding() });
    if (why && !(force && ['reviewed', 'revising'].includes(why) && s.status === 'done')) {
      if (force) throw Error(why === 'real-review' ? '已导入真实审稿意见，不再模拟审稿' : '论文成品生成后才能审稿');
      return null;
    }
    paperReviews.set(request, null);
    let swarm;
    // 再审：上一次的意见（还没被这次的记录盖掉）交给审稿人核对
    const before = pmr.previous(s), round = (s.paper.mockRounds?.length || 0) + 1;
    const identity = pmr.identity(s), attempts = s.paper.mockReview?.status === 'stale' ? (s.paper.mockReview.attempts || 0) + 1 : 1;
    const base = s.paper.mockReview?.status === 'stale' ? s.paper.mockReview.before : before;
    let reviewed = false;
    const record = (patch) => {
      const latest = documents.get(request);
      if (!latest?.paper) return null;
      paperReviews.set(request, null);
      latest.paper.mockReview = { identity, attempts, round, ...(patch.status === 'stale' && base ? { before: base } : {}), at: Date.now(), ...(swarm ? { swarm: swarm.view } : {}), ...patch };
      documents.save(latest);
      return latest;
    };
    const textOf = output => typeof output === 'string' ? output : (output?.output || output?.tail || '');
    try {
      const f = floors.floorOf(folder, request);
      const plan = floors.room(folder, f.id).filter(x => x.template === 'research')
        .flatMap(x => floors.floor(folder, x.floor)?.requests || []).map(id => research.get(id))
        .find(r => r?.folder === folder && require('./research-mock-review').planVenue(r));
      const venueId = pmr.venueFor(s, plan && require('./research-mock-review').planVenue(plan));
      const authors = [...new Set(s.paper.sections.map(c => c.author).filter(Boolean))];
      const counts = authors.map(a => [a, s.paper.sections.filter(c => c.author === a).length]).sort((a, b) => b[1] - a[1]);
      // the reviewers: every AI that wrote no chapter; when each wrote some, every one but the main author
      let pool = [];
      for (const exclude of [authors, counts.slice(0, 1).map(([a]) => a)]) {
        const cfg = relay({ exclude, level: 'hard' });
        pool = cfg.candidates.filter(id => cfg.allow(id));
        if (pool.length) break;
      }
      if (!pool.length) return record({ status: 'unavailable', venueId, reason: '没有另一家可用 AI 担任审稿人' });
      const modelOf = id => relay({ level: 'hard' }).modelFor(id) || null;
      const assigned = new Map();
      const ask = (by, prompt, name) => {
        const attempt = (assigned.get(name) || 0) + 1;
        assigned.set(name, attempt);
        return runAI(by, prompt, { mode: 'plan', model: modelOf(by), level: 'hard', secret: secretOf(by),
        purpose: '整篇论文模拟审稿 · ' + name, activity: { folder, request, step: 'paper-review', attempt,
            seat: seats.findIndex(x => x.name === name), name: '专家团整篇审稿 · ' + name } });
      };
      // the reviewing experts come in on the words of a review, so a public reviewer with 审稿 among its triggers takes its seat
      const goal = [s.goal, s.paper.title].filter(Boolean).join(' ');
      const { seats, editor: editorBrief } = panel.compose(reviewExperts(folder, request, goal, '论文 审稿 评审 预审'),
        [goal, ...s.paper.sections.map(c => c.title + ' ' + String(c.body || '').slice(0, 4000))].join('\n'),
        { goal: [goal, floors.floorOf(folder, request)?.goal].filter(Boolean).join(' ') });
      const texts = await reviewModules([...new Set([...seats.flatMap(x => x.modules), ...editorBrief.modules])]);
      const read = (names, budget) => panel.within(names.map(name => ({ name, text: texts.get(name) })), budget);
      const notes = researchNotebook(folder).slice(0, panel.BUDGET.notes);
      swarm = require('./review-swarm').reviewSwarm(seats, pool, () => send('board:changed', { folder }));
      paperReviews.set(request, swarm.view);
      const { answers, error } = await swarm.collect(async (seat, by) => {
        const prompt = pmr.seatPrompt(s, venueId, seat, { brief: panel.brief(seat, read(seat.modules, panel.BUDGET.modules)), notes, before: base });
        const output = await ask(by, prompt, seat.name);
        return { ...pmr.parseSeat(textOf(output), venueId, seat), by, model: output && Object.hasOwn(output, 'model') ? output.model : modelOf(by),
          ...(output?.effort?.sent ? { effort: output.effort.sent } : {}) };
      });
      const order = seats.map(x => x.id);
      if (!answers.length) return record({ status: 'unavailable', venueId, reason: '专家团的审稿人都没能给出意见：' + String(error?.message || '').slice(0, 160) });
      const panelRecord = answers.map(r => ({ seat: r.seat, name: r.name, by: r.by, model: r.model, recommendation: r.recommendation,
        comments: r.comments.length, summary: r.summary }));
      const missing = seats.filter(x => !answers.some(r => r.seat === x.id)).map(x => x.name);
      const changed = () => {
        const latest = documents.get(request);
        return documents.running(request) || pmr.identity(latest) !== identity || (latest.paper.rebuttal && !latest.paper.rebuttal.mock);
      };
      if (changed()) return record({ status: 'stale', venueId, by: pool[0], reason: '审稿期间论文改过了' });
      // the handling editor: the first AI of the pool, another one when its answer is not usable
      let review = null, editor = null;
      {
        const prompt = pmr.editorPrompt(s, venueId, answers, { guide: panel.editorGuide(editorBrief, read(editorBrief.modules, panel.BUDGET.editorModules)), before: base });
        for (const by of pool.slice(0, 2)) {
          try {
            review = await swarm.edit(by, async () => {
              const output = await ask(by, prompt, '责任编辑');
              return { ...pmr.parse(textOf(output), venueId, documents.get(request).paper.sections, order),
                model: output && Object.hasOwn(output, 'model') ? output.model : modelOf(by), ...(output?.effort?.sent ? { effort: output.effort.sent } : {}) };
            });
            editor = by;
            break;
          } catch (error) { console.warn('[paper-review] editor ' + by + ':', error?.message || error); }
        }
      }
      if (changed()) return record({ status: 'stale', venueId, by: editor || pool[0], reason: '审稿期间论文改过了' });
      if (!review) review = { venueId, overallScore: null, dimensions: [], decision: null, rulings: [], dropped: [],
        comments: pmr.mergeSeats(answers, documents.get(request).paper.sections),
        summary: '责任编辑没能给出汇总，按严重程度合并了各位审稿人的意见，没有打总分。' };
      // 改完反而掉分 (2026-12-23): both versions side by side, and only the chapters that got worse go back
      const undone = await undoWorse(request, review, { venueId, by: editor, ask, textOf });
      if (changed()) return record({ status: 'stale', venueId, by: editor || pool[0], reason: '审稿期间论文改过了' });
      if (undone) {
        review = { ...review, comments: undone.comments };
        const latest = documents.get(request);
        for (const c of undone.sections) latest.paper.sections[c.index] = c.section;
        delete latest.paper.rebuttal?.letter;
        documents.save(latest);
      }
      const by = editor || answers[0].by;
      review = { ...review, by, model: editor ? review.model : null, at: Date.now() };
      const done = record({ status: 'completed', venueId, by, model: review.model, editor, overallScore: review.overallScore,
        decision: review.decision, dimensions: review.dimensions, comments: review.comments, dropped: review.dropped,
        rulings: review.rulings, summary: review.summary, ...(undone ? { undone: undone.list } : {}), panel: panelRecord, ...(missing.length ? { missing } : {}) });
      reviewed = true;
      const left = pmr.serious(review.comments), final = left.length > 0 && round > pmr.MAX_AGAIN;
      {
        const latest = documents.get(request);
        latest.paper.mockRounds = [...(latest.paper.mockRounds || []), { round, identity, at: review.at, by, venueId, decision: review.decision, overallScore: review.overallScore,
          comments: review.comments.length, serious: left.length, ...(undone ? { undone: undone.list.map(x => x.title) } : {}) }].slice(-12);
        latest.paper.mockBase = pmr.baseOf(latest, review, undone ? latest.paper.mockBase : null);
        // 再审满了还有严重意见：列出来等用户决定，不再自己改
        if (final) latest.paper.mockLeft = { at: review.at, round, comments: left.map(c => ({ comment: c.comment, ...(c.sectionTitle ? { section: c.sectionTitle } : {}) })) };
        else delete latest.paper.mockLeft;
        documents.save(latest);
      }
      // the chapters put back are set into the PDF again: nothing is written, the finished text only goes through the gate
      const deliveredAt = documents.get(request).doneAt;
      const redeliver = () => { if (undone) documents.resume(request, () => { const d = documents.get(request); if (d.status !== 'done' || d.doneAt !== deliveredAt) return false; d.paper.index = d.paper.sections.length; d.status = 'idle'; documents.save(d); return true; }); };
      if (!review.comments.length) { redeliver(); return undone ? documents.get(request) : done; }
      const lab = (floors.data.projects[folder]?.floors || []).some(x => x.template === 'research');
      const current = documents._document(folder, request);
      require('./paper-rebuttal').planRebuttal(current, pmr.reviewText(review), { venueId, fresh: true });
      pmr.shapeItems(current.paper.rebuttal, review, { lab, final });
      current.paper.followLog = [...(current.paper.followLog || []), { kind: 'mock-review', by, comments: review.comments.length, at: Date.now() }].slice(-30);
      documents.save(current);
      if (final) { redeliver(); return documents.get(request); }
      await routeRebuttal(folder, request);
      redeliver();
      return documents.get(request);
    } catch (error) {
      if (force && !reviewed) throw error;
      if (reviewed) { console.warn('[paper-review] routing failed:', error?.message || error); return documents.get(request); }
      return record({ status: 'unavailable', reason: String(error?.message || error).slice(0, 200) });
    } finally { paperReviews.delete(request); send('board:changed', { folder }); }
  }
  // Chapters the last revision made worse: { list, sections, comments }, or null when the score held, the versions cannot be compared
  // or the editor does not agree that a chapter got worse (an AI's score moves a little by itself).
  async function undoWorse(request, review, { venueId, by, ask, textOf }) {
    const pmr = require('./paper-mock-review'), s = documents.get(request), base = s.paper.mockBase;
    if (!by || !base || !pmr.dropped(base, review, venueId)) return null;
    const pairs = pmr.changedChapters(s, base);
    if (!pairs.length) return null;
    let worse = [];
    try { worse = pmr.parseWorse(textOf(await ask(by, pmr.worsePrompt(s, venueId, base, review, pairs), '对照改前改后')), pairs); }
    catch (error) { console.warn('[paper-review] compare:', error?.message || error); return null; }
    const copy = structuredClone(s), kept = worse.map(x => ({ index: x.index, section: base.sections[x.index] }));
    const back = new Set(require('./paper-work').restore(copy, kept));
    const list = worse.filter(x => back.has(x.index));
    if (!list.length) return null;
    return { list, sections: list.map(x => ({ index: x.index, section: copy.paper.sections[x.index] })), comments: pmr.commentsAfter(review.comments, base, list) };
  }
  // 补实验 to the research floor, 补文献 to the survey floor, as ordinary tickets: the receiving floor's lead still decides, and a
  // run on a rented machine is still asked round by round. Sent as soon as the comments are split (层之间自己解决).
  // A comment nobody can take now (no research floor, three tickets already out) stays in the list: routing it again from inside its
  // own routing would never end. The next receipt or delivery tries again.
  const routing = new Set();
  async function routeRebuttal(folder, request) {
    if (routing.has(request)) return;
    routing.add(request);
    try { await routeOnce(folder, request); } finally { routing.delete(request); }
  }
  async function routeOnce(folder, request) {
    const s = documents.get(request);
    if (!s?.paper?.rebuttal) return;
    const layers = floors.data.projects[folder]?.floors || [];
    const lab = layers.find(x => x.template === 'research');
    let sent = 0;
    const skipped = [];
    for (const item of require('./paper-rebuttal').routeItems(s)) {
      const ids = new Set(item.tickets || []);
      for (const a of item.actions || []) {
        const kind = a.startsWith('research:') ? 'experiment' : a.startsWith('survey:') ? 'literature' : null;
        if (!kind) continue;
        if (kind === 'experiment' && !lab) { skipped.push(item.id + '：项目里还没有研究层'); continue; }
        try {
          const t = await tickets.request(folder, request, { kind, ...(kind === 'experiment' ? { floor: lab.id } : {}),
            text: '审稿意见 ' + item.id + (kind === 'experiment' ? ' 要求补实验：' : ' 要求补文献对比：') + item.comment.slice(0, 300),
            why: '回应审稿人，结果写进修改稿和回复信' });
          if (t?.id) ids.add(t.id);
          const current = documents._document(folder, request);
          const plan = current.paper?.rebuttal;
          if (plan?.at !== s.paper.rebuttal.at || plan?.originalText !== s.paper.rebuttal.originalText)
            throw Error('审稿意见已更新，请在派单记录核对原意见');
          if (!t?.id && t?.result) {   // the floor already held it: answered on the spot, no ticket
            require('./paper-followup').recordInstant(current, item.id, kind, t.result);
            documents.save(current);
          }
          documents.updateRebuttalItem(folder, request, item.id, {
            status: 'in_progress', tickets: [...ids], sentActions: [a],
          });
          sent += 1;
        } catch (error) { skipped.push(item.id + '：' + String(error.message || '没递出去').slice(0, 80)); }
      }
    }
    documents.rebuttalRouted(folder, request, { sent, skipped });
    documents.resume(request, () => followPaper(folder, request));
  }
  async function finishFloor(folder, floor, pkg, text, deliveredRequest) {
    // a 递单 that asked for a measurement is checked the same way whichever office ran it (its own, or one opened for it):
    // the asked metric within its scope and precision, or a declined receipt saying so
    const order=deliveredRequest && tickets.all(folder).find(t=>!t.inRoom && t.work===deliveredRequest && t.to===floor && t.status!=='done' && t.metric);
    let state=null; try{ state=order && research.get(deliveredRequest); }catch{ /* unreadable: checked as no measurement */ }
    if(order && state){
      const {measurement}=require('./floor-tickets');
      const result=[...(state.rounds||[])].reverse().map(r=>measurement(state,r,{...order.scope,metric:order.metric})).find(Boolean);
      if(result) tickets.delivered(folder,deliveredRequest,result+'。'+text,floor);
      else { order.status='declined'; order.decision='交付里没有符合递单范围和精度的指标 '+order.metric; order.needsUser=false; tickets.receipt(folder,floors.floor(folder,order.from),order); floors.save(); }
    } else tickets.delivered(folder,deliveredRequest,text,floor);
    const roomFloor=floors.floor(folder,floor);
    // A research floor records every office's delivery, a single office's too: a second office opened later (a reopened
    // supplement) must find the first one's, and an office finished before that record existed is read back from its own state.
    if(roomFloor.template==='research' && deliveredRequest) {
      (roomFloor.deliveries??={})[deliveredRequest]={pkg,text}; backfillRooms(roomFloor); floors.save();
    }
    if(roomFloor.template==='research' && roomFloor.requests.length>1 && deliveredRequest) {
      if(roomFloor.requests.some(id=>!roomFloor.deliveries[id])) return;
      // recorded while it runs, so that 「重做综合」 pressed meanwhile (a publish resumed after a restart) joins it; a second office
      // finishing at the same moment waits for it and then only redoes what changed (the same evidence reuses the synthesis)
      // only for the same evidence: new evidence (a third office) still replaces a run reading the older one
      const current=evidenceKey(require('./research-offices').synthesisInput(roomFloor,roomFloor.deliveries,id=>research.get(id)));
      const before=synthRuns.get(roomFloor.id)?.key===current ? floorRuns.get(roomFloor.id) : null;
      const stops=roomFloor.synthesisStops||0;
      const job=(async()=>{
        if(before){
          await before.catch(()=>{});
          if((floors.floor(folder,roomFloor.id)?.synthesisStops||0)!==stops) return;   // stopped meanwhile: only 重做 resumes it
          const g=floors.floor(folder,roomFloor.id);
          if(g?.state==='done' && !g.synthesisPending && g.synthesis?.key===evidenceKey(require('./research-offices').synthesisInput(g,g.deliveries,id=>research.get(id)))) return;
        }
        const out=await synthesizeRooms(folder,roomFloor.id);
        if(!out) return;
        return handOver(folder, roomFloor.id, out.pkg, out.text, roomFloor.requests);
      })();
      floorRuns.set(roomFloor.id,job);
      try { return await job; } finally { if(floorRuns.get(roomFloor.id)===job) floorRuns.delete(roomFloor.id); }
    }
    return handOver(folder, floor, pkg, text, [deliveredRequest]);
  }
  // The one place a floor's handoff goes up (first delivery, a reopened floor's new delivery, 「重做综合」): the floor package and
  // text, the named 补单 back to the research office that asked for it, unused 开工 drafts above (floors.finish), the next floor.
  async function handOver(folder, floor, pkg, text, requests) {
    // Every named 补单 this delivery answers goes back, each once (a ticket that already carries its handoff was returned).
    const returning = openTickets(folder, requests, floor);
    // Persist the named handoff with the floor package. Other deliveries on this floor must not wake the researcher.
    // Each 补单 gets the answer of the direction it asked first (its own delivery), then the floor's summary.
    const own = floors.floor(folder, floor)?.deliveries || {};
    if (text) for (const t of returning) {
      const answer = requests.length > 1 && own[t.request]?.text;
      // the whole answer first; when it alone is too long, its record (the request) is named so the asking office can read it
      const head = !answer ? '' : answer.length <= 3600 ? '本方向的交付：' + answer
        : '本方向的交付（前 3400 字，完整内容在研究记录 ' + t.request + '）：' + answer.slice(0, 3400);
      t.handoff = (head ? head + '\n\n整层结论：' + text : text).slice(0, 20000);
    }
    // Every named 补单 this delivery answers (a pivot's or an ordinary one) keeps its own answer, so that asking by its number
    // reads that answer; waking the asker stays with the pivot tickets above.
    // Only the tickets this floor took (a request later moved to another floor keeps the answer it gave here).
    if (text) for (const t of floors.floor(folder, floor)?.followups || [])
      if (t.request && requests.includes(t.request)) t.delivered = ((requests.length > 1 && own[t.request]?.text) || text).slice(0, 4000);
    const fitPkg = p => {
      if (!p || typeof p !== 'object') return p;
      const limit = require('./floors').LIMITS.package - 1000;
      if (JSON.stringify(p).length <= limit) return p;
      const copy = JSON.parse(JSON.stringify(p));
      if (copy.method && JSON.stringify(copy).length > limit) {
        copy.method = { ...(copy.method.brief ? { brief: copy.method.brief } : {}), trimmed: true };
      }
      if (Array.isArray(copy.deadEnds) && JSON.stringify(copy).length > limit) {
        copy.deadEnds = copy.deadEnds.slice(-10).map(d => typeof d === 'string' ? d.slice(0, 240) : d);
      }
      if (Array.isArray(copy.rounds) && JSON.stringify(copy).length > limit) {
        copy.rounds = copy.rounds.slice(-12);
      }
      if (JSON.stringify(copy).length > limit) {
        return require('./research-offices').fitPackage(copy, limit);
      }
      return copy;
    };
    floors.finish(folder, floor, fitPkg(pkg), text);
    const delivered = floors.floor(folder, floor);
    const checked = early.delivered(folder, delivered);
    if (text) floorDone(folder, delivered, requests.at(-1) || null, text, checked);
    for (const t of returning) returnHandoff(folder, t);
    await topics.advance(folder);
  }
  // A pivot 补单 is answered only by the floor that took it, with the request still there: a request moved to another floor
  // (a survey moved to the writing floor) and published there does not answer the survey 补单 nor wake its research office.
  function openTickets(folder, requests, floorId) {
    const f = floors.floor(folder, floorId);
    return (f?.followups || []).filter(t => t.originPivot && requests.includes(t.request) && !t.handoff && floors.floorOf(folder, t.request)?.id === f.id);
  }
  function pivotTicket(folder, deliveredRequest) {
    if (!deliveredRequest) return null;
    const f = floors.floorOf(folder, deliveredRequest);
    return (f?.followups || []).find(t => t.request === deliveredRequest && t.originPivot) || null;
  }
  function returnHandoff(folder, ticket) {
    const origin = ticket.originPivot;
    const state = research.get(origin.request);
    if (state?.folder === folder && floors.floorOf(folder,origin.request)?.template === 'research' &&
        state.pivotTransfer?.id === origin.id && ticket.handoff) {
      research.resumePivot(origin.request, origin.id, ticket.handoff);
    }
  }
  function cancelHandoff(folder, origin) {
    if (floors.floorOf(folder,origin.request)?.template === 'research' && research.get(origin.request)?.folder === folder)
      research.cancelTransfer(origin.request, origin.id);
  }
  // Who takes over when an AI cannot go on, at the same level of work (2026-11-29): light work (执行员) goes to another fast, cheap
  // model first (Gemini Hydrogen, Claude Haiku, DeepSeek/GLM Flash), and only when none can, a stronger one; hard work keeps a strong
  // model. The one taking over runs on its own model for that level, not on its program's default.
  const relay = ({ exclude = [], level = 'hard' } = {}) => {
    const normLevel = ['light', 'normal', 'hard'].includes(level) ? level : 'hard';
    return {
      // agents() lists AIs as { id, name, ... }: the relay works with their ids
      candidates: relayOrder((agents() || []).map(a => (a && typeof a === 'object' ? a.id : a)).filter(pid => typeof pid === 'string' && !exclude.includes(pid)), normLevel),
      modelFor: pid => providers.modelFor(pid, normLevel),
      note: normLevel !== 'light' ? null : (from, to) => {
        const { modelFor } = require('./providers'), { tierOf } = require('./costs');
        return tierOf(to, modelFor(to, 'light')) > tierOf(from, modelFor(from, 'light')) ? '同样又快又便宜的都用不了，这次换了档次高一些的模型' : '';
      },
      allow: pid => {
        if (!reviewAvailable(pid)) return false;
        if (costs.billingOf(pid) === 'metered' && budget) {
          const model = providers.modelFor(pid, normLevel);
          const estMinutes = normLevel === 'light' ? 2 : normLevel === 'normal' ? 5 : 10;
          const exposure = Math.ceil(costs.rateOf(pid, model) * estMinutes * 100) / 100;
          const totals = typeof budgetTotals === 'function' ? budgetTotals() : undefined;
          if (budget.error || budget.terms(exposure, totals || undefined).exceeds) return false;
        }
        return true;
      },
    };
  };
  const SUMMARY_CHAPTER_RE = /^(?:摘要|内容提要|abstract|总结|结论|结语|结论与展望|总结与展望|conclusions?|summary)$/i;
  const routingAvailable = () => (agents() || []).map(a => (a && typeof a === 'object' ? a.id : a)).filter(pid => typeof pid === 'string');
  const jobFeasible = (job, mode) => {
    if (!reviewAvailable(job.provider)) return false;
    if (typeof feasibleJob === 'function') return feasibleJob(job, mode);
    if (costs.billingOf(job.provider) === 'metered' && budget) {
      const estMinutes = job.level === 'light' ? 2 : job.level === 'normal' ? 5 : 10;
      const exposure = Math.ceil(costs.rateOf(job.provider, job.model) * estMinutes * 100) / 100;
      const totals = typeof budgetTotals === 'function' ? budgetTotals() : undefined;
      if (budget.error || budget.terms(exposure, totals || undefined).exceeds) return false;
    }
    return true;
  };
  const pickChapterJob = ({ lease, section = null, index = 0, phase = 'draft', exclude = [], attempt = 1, defaultJob = null, document: doc = null } = {}) => {
    const have = routingAvailable();
    if (!have.length) return null;
    const title = String(section?.title || ('第 ' + (Number(index) + 1) + ' 章'));
    const cleanTitle = title.trim().replace(/^[一二三四五六七八九十\d]+[、.．\s]*/, '');
    const isSummary = SUMMARY_CHAPTER_RE.test(cleanTitle);
    const hasNumericFacts = Boolean(section?.facts?.length || /\{\{F\d+\}\}/.test(String(section?.body || section?.brief || '')));
    const format = doc?.paper?.format || doc?.format || null;
    const att = Math.max(1, Number(attempt) || 1);
    const cls = classifyChapterDifficulty(title, { format, isSummary, hasNumericFacts, attempt: att });
    const isReview = phase === 'review';
    const level = isReview ? (cls.level === 'light' && att < 2 ? 'normal' : 'hard') : cls.level;
    const docId = doc?.request || doc?.id || null;
    const spread = Boolean(docId && typeof swarmFor === 'function' && swarmFor(docId));
    const stage = isReview ? 'review' : 'draft';
    const role = isReview ? 'review' : 'write';
    const mode = settings?.dispatchMode || 'balanced';
    const heldSet = new Set((typeof held === 'function' ? held() : []) || []);
    const coolSet = new Set(have.filter(pid => typeof coolingDown === 'function' && coolingDown(pid)));
    const picked = router.pick({
      lease,
      role,
      level,
      stage,
      exclude: Array.isArray(exclude) ? exclude : [],
      preferred: defaultJob?.provider || null,
      mode,
      quotas: typeof quotas === 'function' ? (quotas() || {}) : {},
      available: have,
      coolingDown: coolSet,
      held: heldSet,
      modelFor: (pid, lvl) => providers.modelFor(pid, lvl),
      feasible: job => jobFeasible(job, isReview ? 'review' : 'write'),
      spread,
    });
    if (!picked) return null;
    let { provider, model, effort } = picked;
    let reason = picked.spreadFrom ? (cls.reason + ' · ' + picked.reason) : cls.reason;
    if (!isReview && att >= 2) {
      const upgraded = costs.escalateWrite(
        { provider, model, effort, round: att },
        { modelFor: providers.modelFor, raiseEffort: providers.raiseEffort, feasible: job => jobFeasible(job, 'write'), mode },
      );
      if (upgraded && typeof upgraded === 'object') {
        let bumped = false;
        if (upgraded.model && upgraded.model !== model) { model = upgraded.model; bumped = true; }
        if (upgraded.effort && upgraded.effort !== effort) { effort = upgraded.effort; bumped = true; }
        if (bumped) reason += ' · 返工升档';
      }
    }
    return {
      provider,
      model,
      level: picked.level,
      effort,
      difficulty: cls.difficulty || picked.difficulty,
      reason,
      ...(picked.spreadFrom ? { spreadFrom: picked.spreadFrom } : {}),
    };
  };
  // Who changes and who checks each plan of a round that tries several side by side (/swarm), shared out over all its branches at once
  // (core/swarm-allocator.js). Returns this branch's row, or null when it is no such branch. Every branch works the same table out
  // from the same facts; a branch already changed keeps its AI, so a later call only moves those that have not started.
  // What the person chose stays: the 执行员 they picked writes every branch, and a critic they picked checks.
  const branchSeat = ({ state, level, mode, writer = null, have, quota, cooling, defaultJob }) => {
    const { parent, n } = state?.forkOf || {};
    const round = parent ? research.peek(parent)?.rounds?.at(-1) : null;
    const kids = round?.n === n && Array.isArray(round?.fork?.children) ? round.fork.children.filter(c => !c.failed) : [];
    if (kids.length < 2 || !kids.some(c => c.id === state.request)) return null;
    const { canonical } = providers;
    const runner = settings?.roles?.runner;
    // the model the seat really runs on (selectJob lifts a light 执行员 to its normal model for code)
    const pin = runner?.provider ? { provider: runner.provider,
      ...(defaultJob?.model && canonical(defaultJob.provider) === canonical(runner.provider) ? { model: defaultJob.model } : runner.model ? { model: runner.model } : {}) } : null;
    const fixed = {};
    for (const c of kids) {
      const last = c.id === state.request ? null : research.peek(c.id)?.rounds?.at(-1);
      const by = last?.n === n ? last.change?.by || last.runs?.change?.provider : null;
      if (pin) fixed[c.id] = pin;
      else if (by && by !== 'app') fixed[c.id] = { provider: by };
    }
    if (writer) fixed[state.request] = { provider: writer };
    // an AI paid by use joins only where it already has the seat: sharing out never starts spending money
    const named = [defaultJob?.provider, writer, pin?.provider].filter(Boolean).map(canonical);
    const order = providers.RANKING.write, at = id => (order.indexOf(id) + 1 || order.length + 1);
    const pool = [...new Set([...have.map(canonical), ...(writer ? [canonical(writer)] : [])])]
      .filter(id => (costs.billingOf(id) !== 'metered' || named.includes(id)) && (id === (writer && canonical(writer)) ||
        jobFeasible({ provider: id, model: providers.modelFor(id, level), level }, 'write')))
      .sort((a, b) => at(a) - at(b));
    // the change is written: its AI's quota no longer matters, only who checks it
    const quotaState = Object.fromEntries(Object.entries(quota).filter(([id]) => !writer || canonical(id) !== canonical(writer)));
    for (const id of cooling) if (!writer || canonical(id) !== canonical(writer)) quotaState[id] = { ...(quota[id] || {}), coolingDown: true };
    const rows = allocateDirections({ providers: pool, quotaState, fixed,
      directions: kids.map(c => ({ id: c.id, difficulty: c.id === state.request ? level : classifyResearchTask('change', { plan: c.plan, mode }).level })) });
    const row = rows.find(r => r.directionId === state.request);
    if (!row) return null;
    const critic = row.checkerProvider && (settings?.critics || []).map(canonical).find(id => id !== canonical(row.provider) &&
      have.some(x => canonical(x) === id) && !cooling.has(id) && !(quota[id]?.left <= 0));
    return { ...row, pinned: Boolean(pin && !writer), ...(critic ? { checkerProvider: critic, degraded: false } : {}) };
  };
  const pickBranchJob = ({ lease, state = null, round = null, stepId = 'change', plan = null, author = null, attempt = 1, exclude = [], defaultJob = null } = {}) => {
    const have = routingAvailable();
    if (!have.length) return null;
    const step = String(stepId || 'change').toLowerCase();
    const att = Math.max(1, Number(attempt) || 1);
    const mode = settings?.dispatchMode || 'balanced';
    const diffLines = Number.isFinite(round?.change?.diffLines) ? round.change.diffLines
      : Number.isFinite(round?.diffLines) ? round.diffLines : null;
    const isWinner = (step === 'analyze' || step === 'critique') && state?.forkOf
      ? (round?.run?.ok === false ? false : round?.passed === true ? true : undefined)
      : undefined;
    const cls = classifyResearchTask(step, { plan: plan || round?.plan || null, diffLines, isWinner, attempt: att, mode });
    // a branch of a forked round (<request>-r<n>c<i>) is spread only when its main line was sent with /swarm
    const rootId = state?.forkOf?.parent || state?.request || null;
    const spread = Boolean(rootId && typeof swarmFor === 'function' && swarmFor(rootId));
    const isReview = step === 'review' || step === 'critique';
    const role = isReview ? 'review' : step === 'change' ? 'write' : 'plan';
    const excludeList = Array.isArray(exclude) ? [...exclude] : [];
    if (isReview && author && have.length > 1 && !excludeList.includes(author)) excludeList.push(author);
    const heldSet = new Set((typeof held === 'function' ? held() : []) || []);
    const coolSet = new Set(have.filter(pid => typeof coolingDown === 'function' && coolingDown(pid)));
    const quota = typeof quotas === 'function' ? (quotas() || {}) : {};
    const seatOf = writer => branchSeat({ state, level: cls.level, mode, writer, have, quota, cooling: coolSet, defaultJob });
    const written = step === 'review' ? author || round?.change?.by || null : null;
    let seat = spread && (step === 'change' || written) ? seatOf(written) : null;
    const wanted = !seat ? null : step === 'change' ? seat.provider : seat.degraded ? null : seat.checkerProvider;
    const pinned = Boolean(seat?.pinned);
    let picked = router.pick({
      lease,
      role,
      level: cls.level,
      stage: step,
      exclude: excludeList,
      preferred: wanted || defaultJob?.provider || null,
      mode,
      quotas: quota,
      available: pinned ? [seat.provider] : have,
      coolingDown: coolSet,
      held: heldSet,
      modelFor: (pid, lvl) => providers.modelFor(pid, lvl),
      feasible: job => jobFeasible(job, isReview ? 'review' : 'write'),
      spread,
    });
    // what the person fixed is handed back even when it cannot run now, with why: never another AI in its place
    if (!picked && pinned) picked = { provider: seat.provider, model: seat.model, level: cls.level, effort: seat.effort, difficulty: cls.difficulty, reason: seat.reason };
    if (!picked) return null;
    let { provider, model, effort } = picked;
    let reason = picked.spreadFrom ? (cls.reason + ' · ' + picked.reason) : cls.reason;
    let spreadFrom = picked.spreadFrom;
    if (seat) {
      const moved = step === 'change' && seat.provider && provider !== providers.canonical(seat.provider);
      // the router knew of other work going on and moved it: who checks is worked out again for the AI that really writes
      if (moved) { const why = seat.reason; seat = seatOf(provider) || seat; if (!seat.degraded) seat = { ...seat, reason: why }; }
      else if (step === 'review' && !seat.degraded) seat = { ...seat, reason: '写和查分给不同厂商' };
      if (seat.degraded || !picked.spreadFrom) reason += ' · ' + seat.reason;
      if (pinned && seat.model) { model = seat.model; effort = providers.effortForTask({ provider, model, stage: step, difficulty: picked.level, mode }); }
      else if (wanted && defaultJob?.provider && !spreadFrom && provider !== providers.canonical(defaultJob.provider)) spreadFrom = defaultJob.provider;
    }
    // The researcher's own steps (everything but changing the code: research-offices.job 'research') keep the researcher's model
    // (2026-12-16, the user: 「研究员不用改」); their thinking level still follows the step's type and difficulty.
    if (step !== 'change' && defaultJob?.model && !picked.spreadFrom && provider === providers.canonical(defaultJob.provider || '')) {
      model = defaultJob.model;
      effort = providers.effortForTask({ provider, model, stage: step, difficulty: picked.level, mode });
    }
    if (step === 'change' && att >= 2) {
      const upgraded = costs.escalateWrite(
        { provider, model, effort, round: att },
        { modelFor: providers.modelFor, raiseEffort: providers.raiseEffort, feasible: job => jobFeasible(job, 'write'), mode },
      );
      if (upgraded && typeof upgraded === 'object') {
        let bumped = false;
        if (upgraded.model && upgraded.model !== model && !(pinned && seat.model)) { model = upgraded.model; bumped = true; }
        if (upgraded.effort && upgraded.effort !== effort) { effort = upgraded.effort; bumped = true; }
        if (bumped) reason += ' · 重试升档';
      }
    }
    return {
      provider,
      model,
      level: picked.level,
      effort,
      difficulty: cls.difficulty || picked.difficulty,
      reason,
      ...(spreadFrom ? { spreadFrom } : {}),
      ...(seat ? { checkerProvider: seat.checkerProvider, degraded: seat.degraded, allocationReason: seat.reason } : {}),
    };
  };
  const experienceMod = require('./experience');
  const experienceFor = (folder, query, category = null) => {
    if (!folder) return '';
    const matched = memory?.matchGotchas(folder, query, { category, recordHit: true }) || [];
    const decisions = projectMemoryFor(folder, query);
    return (decisions ? '\n\n' + decisions : '') + experienceMod.formatForPrompt(matched);
  };
  const recordLessons = (folder, request, kind, moduleName, lessons) => {
    if (!memory || !folder || !Array.isArray(lessons) || !lessons.length) return;
    let vault = null;
    try { vault = vaultOf(folder); } catch { vault = null; }
    for (const lesson of lessons) {
      try {
        if (!memory.noteGotcha(folder, lesson, lesson.source || 'verified')) continue;
        for (const expert of experts.match(folder, request, kind, moduleName || '')) {
          try { experts.learn(expert.id, lesson.text); } catch { /* ignore */ }
        }
        if (vault) try { obsidian.writeLesson(vault, path.basename(folder), lesson.text); } catch { /* vault unwritable */ }
      } catch { /* experience persistence must never interrupt a floor */ }
    }
  };
  const surveyTexts=(folder,data)=>require('./paper-sources').resolveSources(data,[folder,vaultOf(folder)],expertServices.offline?.() ? null : require('./literature-order').readSurveySource);
  let member;
  // 并行过程卡上「先放下」一路（run-card.js）：只停这一家的联网搜索，别的几路照做
  const laneDrops = new Map();   // request + that lane's name -> AbortController of its search
  const laneDrop = (request, name) => { const c = new AbortController(); laneDrops.set(request + ' ' + name, c); return c.signal; };
  // 这次调研查多深、最多读几篇：由 AI 按任务定一次，记在文稿上，重试不再问；用户用 /survey depth 说过的照用户的（2026-12-30）
  const scopeOf = async (s, signal) => {
    const tiers = require('./deep-research').DEPTH_TIERS, { scopePrompt, parseScope } = require('./research-guidance');
    const said = settings.surveyDepth;
    if (said && tiers[said]) return { depth: said, papers: tiers[said].paperLimit, reason: '你用 /survey depth 定的' };
    if (s.scope?.goal === s.goal) return s.scope;   // another angle is another survey
    let scope;
    try {
      scope = parseScope(await offices.call({ ...offices.job('runner') }, scopePrompt(s.goal, tiers), s.folder, s.request, '定调研深浅', signal, 'read'), tiers);
    } catch {
      signal?.throwIfAborted();
      return { depth: 'standard', papers: tiers.standard.paperLimit, reason: '' };   // no usable answer: the usual depth, asked again next time
    }
    s.scope = { ...scope, goal: s.goal };
    documents.save(s);
    return s.scope;
  };
  // 调研、实验、写作真正交付的那一刻，留一行脱敏的运行轨迹（flow-stats.js recordFloorTrace）。记不下来也不耽误交付。
  const traceDelivery = (state, floor, by = {}) => {
    if (state?.status !== 'done' || !state.doneAt) return;
    try {
      flowStats?.recordFloorTrace({ folder: state.folder, request: state.request, floor, startedAt: state.createdAt, finishedAt: state.doneAt, outcome: state.status, usage: usageNow(), ...by });
    } catch { /* the floor is already delivered */ }
  };
  const documents = new Documents({
    tokensOf: (request, since) => tokensOf?.(request, since) || 0,
    surveyDepth: () => settings.surveyDepth,
    dir: path.join(dataDir, 'documents'), surveyTexts, manager, paperRoot, relay, vaultOf, handsOff: () => settings.handsOff, maxParallelFor, swarmFor, pickChapterJob, swarmSplits, planOnlyFor,
    experienceFor,
    onExperience: doc => recordLessons(doc.folder, doc.request, doc.paper ? 'paper' : 'survey', doc.goal, experienceMod.extractFromDocumentReview(doc)),
    paperDrafts:folder=>{const s=takeover.get(folder);return s?.layers.includes('writing')?s.info.writing.chapters:[];},
    paperReference: async (id, label) => {
      const url = require('./source-link').linkIn(label);
      if (!url || !/^https:\/\/(?:doi\.org|arxiv\.org|github\.com|openreview\.net|aclanthology\.org|pmc\.ncbi\.nlm\.nih\.gov|europepmc\.org|pubmed\.ncbi\.nlm\.nih\.gov|huggingface\.co)\//i.test(url)) return null;
      const source = new URL(url);
      const cleanUrl = source.hostname === 'openreview.net' && source.searchParams.get('id')
        ? source.origin + source.pathname + '?id=' + encodeURIComponent(source.searchParams.get('id'))
        : source.origin + source.pathname;
      const meta = await paper.bib.resolveMetadata(cleanUrl, expertServices.offline?.() ? null : externalFetch);
      return meta.doi || meta.arxiv || meta.booktitle || meta.journal || meta.note ? meta : null;
    },
    paperSources:(folder,data)=>require('./paper-sources').resolveSources(data,[folder,vaultOf(folder)],expertServices.offline?.()?null:undefined),
    // a dataset's or method's original paper by its title (paper-cites.js); a source that is down leaves it to the other one
    paperFind: expertServices.offline?.() ? null : async (title, signal) => {
      const rows = [];
      for (const id of ['arxiv', 'openalex']) try { rows.push(...await academic.search(id, id === 'arxiv' ? '"' + title.replace(/"/g, ' ') + '"' : title, { limit: 5, signal })); } catch (e) { if (signal?.aborted) throw e; }
      return rows;
    },
    disclosureSources: (folder, id) => {
      const result = { surveyDocs: [], researchStates: [] };
      const current = floors.floorOf(folder, id);
      if (!current) return result;
      for (const item of floors.list(folder)) {
        if (item.id === current.id) break;
        if (!['survey', 'research'].includes(item.template)) continue;
        for (const req of item.requests) {
          const state = item.template === 'survey' ? documents.recordFor(req, 'survey') : research.get(req);
          if (state?.folder === folder) result[item.template === 'survey' ? 'surveyDocs' : 'researchStates'].push(state);
        }
      }
      return result;
    },
    // the winning rounds' code changes for the method chapter (paper-code.js)
    paperCode:(folder,id)=>require('./paper-code').collect(paper.researchRequests(floors,folder,floors.floorOf(folder,id).id).map(req=>{
      let snapshot=null;
      try { snapshot=research.reproSnapshot(req); } catch { /* a damaged snapshot is not used */ }
      const state=research.get(req);
      return {request:req,name:state?.roadmap?.direction || String(state?.goal || '').slice(0,30),snapshot};
    })),
    // who looks at the PDF's pages (paper-layout.js): one known to read pictures, the user's own choice for looking at screens first
    paperEyes:()=>{
      const have=agents().map(a=>a.id).filter(reviewAvailable), sees=id=>have.includes(id) && providers.provider(id).vision===true;
      return sees(settings.roles?.ui) ? settings.roles.ui : providers.recommend(have).ui.provider;
    },
    paperEvidence:async (folder,id,options)=>{
      if (!floors.floorOf(folder,id).early && asks.mine(folder,id).some(a => a.preliminary)) {
        await asks.settled(folder,id,options.signal);
        for (const a of asks.mine(folder,id).filter(a => a.preliminary)) {
          await asks.ask(folder,id,{floor:a.to,text:a.text},{signal:options.signal});
        }
      }
      const evidence=paper.evidence(floors,folder,floors.floorOf(folder,id).id,research,options);
      for(const t of tickets.all(folder).filter(t=>t.status==='done'))
        for(const p of t.papers||[])if(!evidence.sources.includes(p.link))evidence.sources.push(p.link);
      return askedFacts(folder,id,evidence);
    },
    who: (author,template,step,size) => {
      const levels = costs.fastLevels(settings.dispatchMode);
      if(template==='survey' && step==='draft') {
        const job=offices.job('research',[],null,size);
        const checker=researchCritic(job.provider);
        return {maker:job.provider,model:job.model,checker,checkerModel:checker?providers.modelFor(checker,levels.review):null};
      }
      const w=who();
      const checker=author?(template==='survey'?researchCritic(author):critic(author)):w.checker;
      const model=w.maker?providers.modelFor(w.maker,levels.write):null;
      const checkerModel=checker?providers.modelFor(checker,levels.review):null;
      return {...w,model,checker,checkerModel};
    },
    runAI: asking((id, prompt, options) => runAI(id, prompt, { ...options, secret: secretOf(id),
      ...(stageRefs && options?.activity?.request && !options.stageRefs ? { stageRefs: dir => stageRefs(options.activity.request,dir,options) } : {}) })),
    // 深度研究 before a survey's first comparison (deep-research.js): kept beside the floor's state and in the reading room.
    deepResearch: (researchInDepth || memberExtensionFolder) ? async (s, signal, onStage) => {
      if (expertServices.offline?.()) return { by: null, offline: true, tried: [] };   // 离线模式: nothing goes out
      const dr = require('./deep-research');
      if (settings.surveyEngine === 'papers-only') return { by: null, papersOnly: true };
      const scope = await scopeOf(s, signal);
      if (scope.factCheck && !s.reResearch) return { by: null, factCheck: true };
      if (dr.DEPTH_TIERS[scope.depth].useDeepResearch === false) return { by: null, quick: true };
      const question = dr.questionFor(s.goal, (floors.stairs(s.folder, floors.floorOf(s.folder, s.request)?.id) || ''));
      // The member engine waits for a paired browser extension. When this computer was never paired, waiting would only pop a
      // 「请连接扩展」 todo in the middle of the survey (fifth CartPole run): carry on with AI web search and the paper libraries.
      // The same when it was paired but did not come back even after the app opened it (s.memberAway).
      const unpaired = settings.surveyEngine === 'gemini-member' && (Boolean(s.memberAway) || !member.status().paired);
      if (settings.surveyEngine === 'gemini-member' && !unpaired) {
        const safeQuestion = require('./redaction').lessonText(question, 4000);
        return member.begin(s, safeQuestion, scope.depth === 'deep' ? 'deep' : 'normal');
      }
      const skipped = unpaired ? [{ by: 'gemini-member', error: s.memberAway || '这台电脑没连接 Gemini 会员浏览器扩展，这次改用 AI 联网检索和论文库' }] : [];
      if (!researchInDepth) return { by: null, tried: skipped };
      const found = await researchInDepth(question, signal, onStage, { folder: s.folder, request: s.request, stop: () => documents.stop(s.request) });
      const result = skipped.length ? { ...found, tried: [...skipped, ...(found?.tried || [])] } : found;
      if (!result?.text) return result;
      const text = dr.asMarkdown(s.goal, result);
      const file = path.join(dataDir, 'documents', s.request + '-深度研究.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      const vault = vaultOf(s.folder);
      let note = null;
      if (vault) try { note = obsidian.writeResearch(vault, { project: path.basename(s.folder), title: s.goal, text }); } catch { /* the vault went offline */ }
      return { ...result, file, note };
    } : null,
    // A user-approved change of research direction needs fresh sources. Only minor supplements reuse the first survey.
    followup: s => Boolean(floors.floorOf(s.folder, s.request)?.followups?.some(t => t.request === s.request && !t.originPivot)),
    // 领域现状 before a survey's comparison (field-papers.js + survey-sources.js):
    // searches academic libraries (with snowballing & cache) + topic-matched engineering/code/community/patent platforms,
    // verifies Deep Research links, checks OpenReview peer reviews & licenses/CVEs, and audits survey quality.
    fieldReview: async (s, deep, signal, onStage) => {
      if (expertServices.offline?.()) return { offline: true };   // 离线模式: no library can be searched; the floor says so
      const fp = require('./field-papers');
      const surveySources = require('./survey-sources');
      const { writeStateJson } = require('./state-json');
      const hasOriginals = (notes, items) => notes.some(n => !n.retracted && n.excerpt) || items.some(i => !i.report && i.abstract);
      const cache = new surveySources.SurveyCache(path.join(dataDir, 'survey-cache.json'));
      const prefs = new surveySources.SourcePreferences(path.join(dataDir, 'survey-prefs.json'));
      const runner = offices.job('runner');
      const light = (prompt, name = '读资料') => offices.call(runner, prompt, s.folder, s.request, name, signal, 'read');   // 「精读」环节：/model 精读 haiku、/effort 精读 low 管的就是这一步
      const inquiry = require('./research-guidance');
      const scope = await scopeOf(s, signal);
      if (scope.factCheck && !s.reResearch) return { factCheck: true };
      const tier = require('./deep-research').DEPTH_TIERS[scope.depth], size = surveySize(s, settings.surveyDepth);
      const keyOf = id => { try { return credentials?.get('papers-' + id) || null; } catch { return null; } };
      const indexes = fp.indexesFor({ keyOf, academic, scholar: scholarForRun(signal, () => documents.stop(s.request)) });
      // GitHub / PatentsView keys from the settings (GitHub falls back to the signed-in account); none → anonymous as before.
      const tokens = await surveySources.platformTokens({ keyOf, signedIn: githubToken });
      const scrubSearch = academic.scrubber();
      const onSearch = event => onStage({searchEvent:scrubSearch(event)});
      const onBatch = batch => onStage({searchBatch:batch});
      const onScreen = notes => onStage({screeningBatch:scrubSearch(notes.map(n=>({date:new Date().toISOString(),title:n.title,source:n.link,depth:n.depth,action:n.reading?.action || 'unrecorded',reason:n.reading?.reason || ''})))});
      const providerLabel = id => {
        if (!id) return '';
        try { return providers.provider(id)?.name || String(id); } catch { return String(id); }
      };
      const safeLeadName = () => {
        try { return providerLabel(offices.job('research')?.provider); } catch { return ''; }
      };
      const cloneTrail = list => list.map(x => ({
        id: x.id, label: x.label, state: x.state,
        ...(x.basis ? { basis: x.basis } : {}),
        ...(x.who ? { who: x.who } : {}),
      }));
      let judgeLive = null;
      const catalogue = { indexes: Object.fromEntries(Object.keys(indexes).map(id => [id, fp.INDEX_NAMES[id]])), platforms: Object.keys(surveySources.CONNECTORS), web: Boolean(searchWithAIs) };
      const propose = async ({ remaining, critic = null, needsSources = false, history = [] }) => {
        if (history.length && judgeLive) {
          const gapsText = critic?.missingQueries?.length
            ? '点评指出缺口（' + critic.missingQueries.slice(0, 3).join('、') + '）'
            : '现有可核对原始材料不足';
          const fBasis = '依据：' + gapsText + '，正在规划补充检索路线';
          judgeLive.upsert('followup', '按点评缺口补充检索与重评', { state: 'doing', basis: fBasis, who: judgeLive.leadName }, 'critic');
          judgeLive.emit('judge', { step: '按点评缺口补充检索与重评', basis: fBasis, who: judgeLive.leadName, extra: { followupPhase: true } });
        }
        const context = { ...catalogue, remaining, critic, needsSources, history, snowball: tier.snowball, papersSaid: !history.length && scope.papersSaid === true };
        const check = text => {
          const plan = scrubSearch(inquiry.parsePlan(text, context));
          if (!history.length && plan.action !== 'search') throw Error('首轮调研需要先查证，不能直接宣布结束');
          return plan;
        };
        const out = await offices.draft('research', inquiry.planPrompt(s.goal, context) + (s.framing ? '\n本项目已登记的构题与跨词反查：'+JSON.stringify(s.framing) : ''), s.folder, s.request, '安排查证路线', signal,
          { check, size: scope.depth === 'quick' ? 'light' : 'normal' });   // arranging a search is routine work; a plan that cannot be used goes to a strong model (draft)
        const plan = check(out.text);
        if (!history.length) s.simple = plan.simple === true;   // how hard this survey is, said by the AI that planned it
        return plan;
      };
      const currentFloor = floors.floorOf(s.folder, s.request);
      signal.throwIfAborted();
      const fetcher = (url, opts = {}) => {
        signal.throwIfAborted();
        return externalFetch(url, { ...opts, signal: opts.signal ? AbortSignal.any([signal, opts.signal]) : signal });
      };
      // AI 联网检索 (ai-web-search.js): the search each installed AI program carries itself, at the same time as the indexes. Its
      // papers are merged into the index results; its other links join the platform findings below.
      const aiRun = {}, searchTeam = {};
      function webSearchUpdate(queries, event) {
        aiRun[event.name] = event.state;
        const previous = searchTeam[event.name];
        const startedAt = event.state === 'start' ? Date.now() : previous?.startedAt;
        searchTeam[event.name] = { provider: event.by, name: event.name, ...(event.angle ? { angle: event.angle } : {}), startedAt,
          queries: event.queries?.slice(0, 6) || previous?.queries || queries.slice(0, 6),
          ...(event.dropped ? { dropped: true } : {}),
          status: ({ start: 'working', done: 'returned', failed: 'failed' })[event.state],
          ...(event.state === 'done' ? { count: event.count, model: event.model, ...(event.leads?.length ? { leads: scrubSearch(event.leads) } : {}) } : {}),
          ...(event.state === 'failed' && event.error ? { error: event.error } : {}),
          ...(event.state !== 'start' && startedAt ? { elapsed: Date.now() - startedAt } : {}) };
        onStage({ ai: { ...aiRun }, searchTeam: Object.values(searchTeam) });
        if (event.state === 'done' || event.state === 'failed') {
          onSearch({ date: new Date().toISOString(), database: 'AI 联网 · ' + event.name,
            query: queries.join('\n'), retrieved: event.state === 'done' ? event.count : null,
            totalHits: null, status: event.state === 'done' ? 'searched' : 'failed' });
        }
      }
      // Papers this survey already read in an earlier try are not read again (2026-12-11 实测: 「继续这一步」 started the reading
      // over and the earlier batch was lost). The notes are kept per request beside its documents, read ones only.
      const readFile = path.join(dataDir, 'documents', s.request + '-已读论文.json');
      const paperKey = p => require('./research-evidence').sourceKey(p.link || p.title);
      let earlier = {};
      try {
        // a paper whose PDF could not be read for want of a reader (older versions needed Poppler installed) is read again
        earlier = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(readFile, 'utf8')) || {}).filter(([, n]) => !n.pdfToolMissing && n.unread !== 'tool'));
      } catch { /* nothing read yet */ }
      const studyOnce = async (papers, { target = null, ...extra }) => {
        const reuse = papers.filter(p => earlier[paperKey(p)]).map(p => earlier[paperKey(p)]);
        const fresh = papers.filter(p => !earlier[paperKey(p)]);
        const wanted = target === null ? null : target - reuse.length;
        const got = wanted !== null && wanted <= 0 ? [] : await fp.studyInPasses({ goal: s.goal, papers: fresh, signal, ai: light, ...(wanted === null ? {} : { target: wanted }),
          read: url => require('./public-document').readOfficial(url, 0, true, signal), ...extra });
        for (const n of got) if (n.depth !== '未读到' && (n.link || n.title)) earlier[paperKey(n)] = n;
        try { fs.mkdirSync(path.dirname(readFile), { recursive: true }); writeStateJson(readFile, Object.fromEntries(Object.entries(earlier).slice(-120))); } catch { /* best-effort */ }
        return [...reuse, ...got];
      };
      const topicValue = require('./topic-value');
      const projectContext = [projectMemoryFor(s.folder, s.goal), currentFloor ? briefFor(s.folder, currentFloor) : '', takeover.context(s.folder, 'survey')].filter(Boolean).join('\n').slice(0, 2000);
      // 上一次停在判断这一步：同样的目标和设置就接着用查到的材料和已经写好的判断（survey-checkpoint.js）
      const checkpoint = require('./survey-checkpoint').open(dataDir, s.request,
        { goal: s.goal, framing: s.framing || null, deep: deep?.text || '', projectContext, papers: scope.papers });
      const gather = async () => {
        const findTrail = [
          { id: 'plan', label: '安排查证路线', state: 'doing' },
          { id: 'search', label: '并行检索论文库、平台与联网来源', state: 'todo' },
        ];
        const planLead = safeLeadName();
        const planBasis = '依据：根据选题目标挑选学术库、平台与检索词' + (s.framing ? '，并结合已登记构题反查' : '') + '；这次最多读 ' + scope.papers + ' 篇' + (scope.reason ? '（' + scope.reason + '）' : '');
        findTrail[0].basis = planBasis;
        if (planLead) findTrail[0].who = planLead;
        onStage({ stage: 'find', live: { step: '安排查证路线', basis: planBasis, ...(planLead ? { who: planLead } : {}), updatedAt: Date.now(), trail: cloneTrail(findTrail) } });
        const searchPlan = await propose({ remaining: scope.papers }).catch(error => {
          signal.throwIfAborted();
          const { topicQueries } = require('./topic-keywords');
          const plan = inquiry.fallbackPlan({ queries: topicQueries([s.goal, floors.floorOf(s.folder, s.request)?.goal].join(' '), path.basename(s.folder)),
            indexes: Object.keys(indexes), platforms: surveySources.classifyTopic(s.goal).recommendedPlatforms,
            remaining: scope.papers, since: new Date().getFullYear() - 3, snowball: tier.snowball });
          if (!plan) throw error;
          return plan;
        });
        if (searchPlan.factCheck && !s.reResearch) return { factCheck: true };   // the depth was fixed by the person, so nobody had been asked yet
        const { queries, counterQueries, platformQueries } = searchPlan;
        const chosenIdx = (searchPlan.indexes || []).map(id => fp.INDEX_NAMES[id] || id);
        const chosenPlat = (searchPlan.platforms || []).slice(0, 4);
        const chosenQ = [...queries, ...counterQueries].slice(0, 3);
        const searchBasisParts = [];
        if (chosenQ.length) searchBasisParts.push('检索词「' + chosenQ.join('、') + '」');
        if (chosenIdx.length) searchBasisParts.push(chosenIdx.length + ' 个论文库（' + chosenIdx.slice(0, 4).join('、') + (chosenIdx.length > 4 ? '等' : '') + '）');
        if (chosenPlat.length) searchBasisParts.push((searchPlan.platforms || []).length + ' 个平台（' + chosenPlat.join('、') + '）');
        if (searchPlan.webQueries?.length && searchWithAIs) searchBasisParts.push('AI 联网引擎');
        const searchBasis = '依据：' + (searchBasisParts.length ? '按 ' + searchBasisParts.join('、') : '按查证计划') + '并行检索' + (searchPlan.since ? '（' + searchPlan.since + ' 年起）' : '');
        findTrail[0] = { id: 'plan', label: '安排查证路线', state: 'done', basis: String(searchPlan.reason || '已确定论文库、平台与检索词').slice(0, 140), ...(planLead ? { who: planLead } : {}) };
        findTrail[1] = { id: 'search', label: '并行检索论文库、平台与联网来源', state: 'doing', basis: searchBasis };
        onStage({ stage: 'find', searchAt: Date.now(), live: { step: '并行检索论文库、平台与联网来源', basis: searchBasis, updatedAt: Date.now(), trail: cloneTrail(findTrail) } });
        const linkCheck = await fp.verifyReportLinks(deep?.links || [], fetcher);
        signal.throwIfAborted();
        // Auto-load any personal Zotero/BibTeX seed files placed in <project>/资料室/
        const seedPapers = surveySources.personalSeeds(s.folder);
        // 边找边读 (2026-12-23, the person's choice): what the libraries return first is read at once; slower libraries and the AI web
        // search join the second half of the batch. Once that first half is read they get LATE_WAIT more, then the survey goes on.
        // A number the person named is read in this batch: later rounds come only with a gap, and there are few of them.
        const target = scope.papersSaid ? scope.papers : Math.min(scope.papers, Math.max(fp.FIRST_BATCH, Math.min(searchPlan.limit, 12)));
        const late = new AbortController();
        setTimeout(() => late.abort(), WEB_WAIT).unref?.();
        const aiSearch = searchPlan.webQueries.length ? searchWithAIs({ cutoff: late.signal, folder: s.folder, request: s.request, goal: s.goal, queries: searchPlan.webQueries, angles: searchPlan.angles, signal,
          check: urls => fp.verifyReportLinks(urls, fetcher), gradeEvidence: surveySources.gradeEvidence,
          dropOf: name => laneDrop(s.request, name), onEngine: e => webSearchUpdate(searchPlan.webQueries, e) }).catch(error => { if (signal.aborted) throw error; return null; }) : Promise.resolve(null);
        aiSearch.catch(() => {});   // read below; a stop while the indexes are searched must not leave it unhandled
        const platformSearch = surveySources.searchMultiPlatform({
          goal: s.goal, queries, counterQueries, platformQueries, platforms: searchPlan.platforms, from: searchPlan.since, preferences: prefs, fetcher, tokens, cache, signal, onSearch,
        }).catch(() => ({ topic: surveySources.classifyTopic(s.goal, { kind: platformQueries.kind }), items: [], diagnostics: [], vulnerabilities: [], platformQueries }));
        // 论文库连不上时，请一位 AI 到那个网站上搜 (2026-12-23, the person's choice): only then, and only for the first batch.
        const rescue = searchWithAIs ? async sites => {
          const names = sites.map(x => x.name).join('、');
          const asked = [...new Set([...queries, ...counterQueries])];
          const out = await searchWithAIs({ sites, cutoff: late.signal, folder: s.folder, request: s.request, goal: s.goal, queries: asked, signal,
            gradeEvidence: surveySources.gradeEvidence, onEngine: e => {
              aiRun[e.name.replace(/（.*$|联网搜索$/, '').trim() + ' 代查 ' + names] = e.state;
              onStage({ ai: { ...aiRun } });
              if (e.state !== 'start') onSearch({ date: new Date().toISOString(), database: 'AI 代查 ' + names + ' · ' + e.name, query: asked.join('\n'),
                retrieved: e.state === 'done' ? e.count : null, totalHits: null, status: e.state === 'done' ? 'searched' : 'failed' });
            } });
          return (out?.groups || []).map(g => ({ ...g, from: g.from + '（代查）' }));
        } : null;
        // Twice as many as will be read: an irrelevant or unreadable paper is replaced by the next one.
        let found = await fp.find({
          extraGroups: aiSearch.then(r => r?.groups || [], () => []),
          queries: [...new Set([...queries, ...counterQueries])], reportLinks: linkCheck.live, seedPapers, limit: target * 2, since: searchPlan.since, fetcher, snowball: searchPlan.snowball, allowUnavailable: true, cache, signal, onSearch, onBatch,
          indexes: Object.fromEntries(searchPlan.indexes.map(id => [id, indexes[id]])), early: { ms: EARLY_MS, limit: target }, rescue,
        });
        signal.throwIfAborted();
        const readable = list => list.filter(n => n.depth !== '未读到').length;
        const runnerName = providerLabel(runner?.provider);
        const readTrail = [
          { id: 'screen', label: '筛选候选文献', state: 'todo' },
          { id: 'extract', label: '精读文献与核对实测', state: 'todo' },
          { id: 'pages', label: '读取开源项目与公开网页', state: 'todo' },
          { id: 'openreview', label: '核查公开审稿意见', state: 'todo' },
        ];
        const setReadStep = (id, patch) => {
          const item = readTrail.find(x => x.id === id);
          if (item) Object.assign(item, patch);
        };
        const emitRead = (step, basis, counts = {}) => {
          onStage({
            stage: 'read',
            found: found.found,
            total: target,
            down: found.down,
            ...counts,
            live: { step, basis, ...(runnerName ? { who: runnerName } : {}), updatedAt: Date.now(), trail: cloneTrail(readTrail) },
          });
        };
        let fulltextSoFar = 0;
        const readBatch = async (papers, goal, before) => {
          const screenBasis = '依据：按相关度与 5C 标准筛候选 ' + papers.length + ' 篇（目标精读 ' + target + ' 篇）';
          setReadStep('screen', { state: 'doing', basis: screenBasis });
          emitRead('筛选候选文献', screenBasis, { read: before });
          const got = await studyOnce(papers, {
            target: goal,
            onRead: readNow => {
              setReadStep('screen', { state: 'done', basis: '已按相关度与 5C 标准完成候选初筛' });
              const exBasis = '依据：已读 ' + (before + readNow) + '/' + target + ' 篇' + (fulltextSoFar ? '（全文 ' + fulltextSoFar + ' 篇）' : '') + '，对照原文提取方法、数值与条件';
              setReadStep('extract', { state: 'doing', basis: exBasis });
              emitRead('精读文献与核对实测', exBasis, { read: before + readNow });
            },
          });
          onScreen(got);
          const kept = got.filter(n => !n.reading?.spare);   // relevant ones there was no room for stay unread, and out of the evidence
          fulltextSoFar += kept.filter(n => n.depth === '全文').length;
          const doneRead = before + readable(kept);
          setReadStep('screen', { state: 'done', basis: '已完成候选初筛（' + papers.length + ' 篇）' });
          const exSummary = '依据：已读 ' + doneRead + '/' + target + ' 篇（全文 ' + fulltextSoFar + ' 篇），已提取方法、数值与局限';
          setReadStep('extract', { state: 'doing', basis: exSummary });
          emitRead('精读文献与核对实测', exSummary, { read: doneRead });
          return kept;
        };
        const trendSearch = topicValue.fieldTrend(queries, fetcher);   // 方向热度（只作参考）：OpenAlex 逐年发文数，失败就不写
        trendSearch.catch(() => {});
        const watched = [...found.papers];
        const notes = await readBatch(found.papers, found.rest ? Math.ceil(target * 0.6) : target, 0);
        if (found.rest) {
          const timer = setTimeout(() => late.abort(), LATE_WAIT);
          try {
            // Left over from the first list (not read, not judged irrelevant): they compete again with what came late.
            const done = notes.map(n => n.link || n.title), missing = target - readable(notes);
            found = await found.rest({ exclude: done, limit: missing * 2, cutoff: late.signal });
          } finally { clearTimeout(timer); }
          signal.throwIfAborted();
          watched.push(...found.papers);
        } else found = { ...found, papers: [] };
        const platformResult = await platformSearch;
        signal.throwIfAborted();
        // Merge verified non-paper links from Deep Research into platform findings so GitHub/HF/docs links are never discarded.
        const extraWeb = (found.webSources || []).filter(w => !platformResult.items.some(i => i.link === w.link));
        if (extraWeb.length) platformResult.items.push(...extraWeb);
        const aiFound = await aiSearch;
        signal.throwIfAborted();
        const aiWeb = (aiFound?.items || []).filter(w => !platformResult.items.some(i => i.link === w.link));
        if (aiWeb.length) platformResult.items.push(...aiWeb);
        const readPages = async () => {
          if (platformResult.items.length) {
            const pagesBasis = '依据：读取命中的 ' + platformResult.items.length + ' 条开源仓库 README 与公开平台页面';
            setReadStep('pages', { state: 'doing', basis: pagesBasis });
            if (!found.papers.length) emitRead('读取开源项目与公开网页', pagesBasis, { read: readable(notes) });
          }
          await surveySources.readFoundSources(platformResult.items, { limit: target, signal, diagnostics: platformResult.diagnostics,
            read: url => require('./public-document').readOfficial(url, 0, true, signal) });
          // Read actual README excerpts for top 3 GitHub repos so engineering/CUDA/benchmark hurdles are visible to the research lead.
          const topRepos = platformResult.items.filter(i => i.kind === 'code' && /github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i.test(i.link || '')).slice(0, 3);
          await Promise.all(topRepos.map(async repoItem => {
            const readme = await surveySources.fetchRepoReadme(repoItem.repo || repoItem.link, { fetcher, githubToken: tokens.githubToken }).catch(() => null);
            if (readme?.excerpt) repoItem.abstract = [repoItem.abstract, 'README 节选：' + readme.excerpt].filter(Boolean).join('\n').slice(0, 2400);
          }));
          setReadStep('pages', { state: 'done', basis: platformResult.items.length ? '已读取 ' + platformResult.items.length + ' 条开源仓库与公开网页' : '本次未命中需展开的开源/平台页面' });
        };
        const [second] = await Promise.all([
          found.papers.length ? readBatch(found.papers, target - readable(notes), readable(notes)) : [],
          readPages(),
        ]);
        notes.push(...second);
        setReadStep('extract', { state: 'done', basis: '已读 ' + readable(notes) + ' 篇论文（全文 ' + notes.filter(n => n.depth === '全文').length + ' 篇）' });
        // Fetch OpenReview peer-review weaknesses for top OpenReview hits to surface real experimental flaws.
        const openReviewCritiques = [];
        const openReviewHits = watched.filter(x => /openreview\.net\/forum\?id=/i.test(x.link || '')).slice(0, 3);
        if (openReviewHits.length) {
          const orBasis = '依据：检索 ' + openReviewHits.length + ' 篇 OpenReview 论文的公开评审意见与质疑';
          setReadStep('openreview', { state: 'doing', basis: orBasis });
          emitRead('核查公开审稿意见', orBasis, { read: readable(notes) });
          for (const p of openReviewHits) {
            const fid = (p.link.match(/[?&]id=([A-Za-z0-9_-]+)/) || [])[1];
            if (fid) openReviewCritiques.push(...(await surveySources.fetchOpenReviewCritiques(fid, fetcher).catch(() => [])));
          }
          setReadStep('openreview', { state: 'done', basis: openReviewCritiques.length ? '已提取 ' + openReviewCritiques.length + ' 条 OpenReview 公开审稿意见' : '未查到公开审稿意见' });
        } else {
          setReadStep('openreview', { state: 'done', basis: '未命中 OpenReview 公开审稿链接' });
        }
        signal.throwIfAborted();
        return { searchPlan, linkCheck, found, platformResult, aiTried: aiFound?.tried || [], notes, watched, openReviewCritiques, trendSearch };
      };
      const resumed = checkpoint.gathered(), gathered = resumed || await gather();
      if (gathered.factCheck) return { factCheck: true };
      const { searchPlan, linkCheck, found, platformResult, aiTried, notes, watched, openReviewCritiques } = gathered;
      if (resumed) onStage({ found: found.found, down: found.down, ...(resumed.shown || {}) });
      const queries = [...searchPlan.queries], counterQueries = [...searchPlan.counterQueries];
      const originalTexts = new Map();   // 核对数字时打开过的全文，重评时不再下载
      const history = [];
      let read = notes.filter(n => n.depth !== '未读到').length;
      const lead = offices.job('research', [], null, size);
      // An answer that cannot be used is put right by the same AI's strong model: the critic stays another company's
      const strongLead = () => {
        if (lead.level === 'hard') return lead;
        try { return offices.job('research', (agents() || []).map(a => a?.id ?? a).filter(id => id !== lead.provider)); } catch { return lead; }   // it cannot take more work now
      };
      const leadName = providerLabel(lead?.provider);
      const criticId = researchCritic(lead?.provider);
      // 点评和撞车检查要和主判断分开：这家没做成就换别家，都不行才交给用户 (provider-relay.js reviewWithRelay)
      let reviewer = criticId;   // whoever managed it last is asked first next time
      const independent = async ({ prompt, step, name, read, onRelay }) => {
        const own = lead?.provider ? [lead.provider] : [];
        // quick and standard: another company's normal model. 「质量优先」 is the person's own choice and keeps the strong one.
        let level = size && settings.dispatchMode !== 'quality' ? size : null;
        const unclear = [];   // who answered at that level with something that cannot be used
        const cfg = () => relay({ exclude: own, level: level || costs.fastLevels(settings.dispatchMode).review });
        const ask = (first, candidates) => require('./provider-relay').reviewWithRelay({ first, exclude: own, candidates, allow: pid => cfg().allow(pid), signal,
          ask: async (pid, out) => {
            const at = level, model = cfg().modelFor(pid);
            const ran = await runAI(pid, prompt, { mode: 'plan', web: true, stage: 'check', exclude: out, excludeProviders: out, request: s.request,
              activity: { folder: s.folder, request: s.request, step, name },
              model, ...(at ? { level: at } : {}), secret: secretOf(pid), signal, purpose: path.basename(s.folder) + ' · ' + name });
            const by = ran?.actualProvider || pid;
            try { return { by, model: ran?.actualModel || ran?.model || model || '', answer: read(ran?.output || ran?.tail || '') }; }
            catch (error) {
              if (at) { unclear.push(by); level = null; }   // from here on a strong model is asked
              throw Object.assign(error, { actualProvider: by });
            }
          },
          onRelay: info => {
            (s.relays ??= []).push({ step: name, ...info, at: Date.now() });
            onRelay(providerLabel(info.from), providerLabel(info.to));
          } });
        let done = await ask(reviewer, cfg().candidates);
        // nobody else could either: the one whose normal model was unclear is asked once more, its strong model this time
        if (!done.value && unclear.length && !signal.aborted && !done.error?.aborted) done = await ask(unclear[0], []);
        if (done.value) reviewer = done.value.by;
        return done;
      };
      const judgeTrail = [
        { id: 'trend', label: '查方向近年发文趋势', state: 'todo' },
        { id: 'assess', label: '主判断与四维价值评估', state: 'todo' },
        { id: 'critic', label: '独立点评唱反调与复核', state: 'todo' },
        { id: 'collision', label: '不限年份撞车检查', state: 'todo' },
        { id: 'gate', label: '汇总选题价值关口', state: 'todo' },
      ];
      const upsertJudge = (id, label, patch, afterId = null) => {
        let item = judgeTrail.find(x => x.id === id);
        if (!item) {
          item = { id, label, state: 'todo' };
          const idx = afterId ? judgeTrail.findIndex(x => x.id === afterId) : -1;
          if (idx >= 0) judgeTrail.splice(idx + 1, 0, item);
          else judgeTrail.push(item);
        }
        if (label) item.label = label;
        Object.assign(item, patch);
        return item;
      };
      const emitJudge = (stageName, { step, basis, who, extra = {} }) => {
        const currentRead = notes.filter(n => n.depth !== '未读到').length;
        onStage({
          stage: stageName,
          total: notes.length,
          read: currentRead,
          ...extra,
          live: {
            step,
            basis,
            ...(who ? { who } : {}),
            updatedAt: Date.now(),
            trail: cloneTrail(judgeTrail),
          },
        });
      };
      judgeLive = { upsert: upsertJudge, emit: emitJudge, leadName, get: id => judgeTrail.find(x => x.id === id) };
      const formatValueScores = val => (val
        ? Object.entries(topicValue.DIMENSIONS)
            .filter(([k]) => Number.isFinite(val[k]?.score))
            .map(([k, label]) => label + ' ' + val[k].score + '分')
            .join(' / ')
        : '');
      const trendQueries = queries.filter(Boolean).slice(0, 2);
      const trendBasis = trendQueries.length
        ? '依据：按核心检索词「' + trendQueries.join('、') + '」查 OpenAlex 逐年发文量（只作热度参考）'
        : '依据：按核心检索词查 OpenAlex 逐年发文量（只作热度参考）';
      upsertJudge('trend', '查方向近年发文趋势', { state: 'doing', basis: trendBasis });
      emitJudge('judge', { step: '查方向近年发文趋势', basis: trendBasis });
      const trend = resumed ? resumed.trend || [] : await gathered.trendSearch.catch(error => { if (signal.aborted) throw error; return []; });
      signal.throwIfAborted();
      // 一篇原文都没拿到的检索不存：重试时应当重新找
      if (!resumed && hasOriginals(notes, platformResult.items)) checkpoint.saveGathered({ searchPlan, linkCheck, found, platformResult, aiTried, notes, watched, openReviewCritiques, trend,
        shown: { ai: { ...aiRun }, searchTeam: Object.values(searchTeam) } });
      const trendDoneBasis = trend.length
        ? trend.map(t => {
            const last = t.years?.at(-1);
            return '「' + t.query + '」' + (last ? last.year + ' 年 ' + last.count + ' 篇' : '')
              + (t.growth == null ? '' : '（同比前三年' + (t.growth >= 0 ? '+' : '') + t.growth + '%）');
          }).join('；')
        : '未获取到逐年发文趋势（不影响价值判断）';
      upsertJudge('trend', '查方向近年发文趋势', { state: 'done', basis: trendDoneBasis });
      const assessEvidenceBasis = () => {
        const readN = notes.filter(n => n.depth !== '未读到').length;
        const ftN = notes.filter(n => n.depth === '全文').length;
        const platN = platformResult.items.length;
        const sourcesUsed = ['已读 ' + readN + ' 篇论文' + (ftN ? '（全文 ' + ftN + ' 篇）' : '')];
        if (platN) sourcesUsed.push('平台/开源线索 ' + platN + ' 条');
        if (openReviewCritiques.length) sourcesUsed.push('OpenReview 审稿意见 ' + openReviewCritiques.length + ' 条');
        if (deep?.text) sourcesUsed.push('深度研究报告');
        if (projectContext) sourcesUsed.push('本地项目与硬件条件');
        if (trend.length) sourcesUsed.push('OpenAlex 发文趋势');
        return '依据：' + sourcesUsed.join('、') + '；按新颖性/重要性/可行性/被抢先风险 1–5 分与 FINER/Miles 框架评估';
      };
      const assess = async history => {
        if (judgeLive.get('followup')) upsertJudge('followup', '按点评缺口补充检索与重评', { state: 'done' });
        const roundTag = history.length > 1 ? '（第 ' + history.length + ' 轮重评）' : '';
        const aBasis = assessEvidenceBasis();
        upsertJudge('assess', '主判断与四维价值评估', { state: 'doing', basis: aBasis, ...(leadName ? { who: leadName } : {}) });
        if (history.length > 1) upsertJudge('critic', '独立点评唱反调与复核', { state: 'todo', basis: undefined, ...(reviewer ? { who: providerLabel(reviewer) } : {}) });
        emitJudge('judge', { step: '主判断与四维价值评估' + roundTag, basis: aBasis, who: leadName, extra: { followupPhase: false } });
        const trail = '\n已执行的查证与结果（不要重复要求同一查询）：' + JSON.stringify(history);
        const prompt = fp.verdictPrompt(s.goal, notes, deep?.text || '', { platformResult, openReviewCritiques, projectContext, trend }) + trail;
        const ran = [searchPlan, ...history.map(h => h.plan)].flatMap(p => ['queries', 'counterQueries', 'webQueries', 'platformQueries']
          .flatMap(k => (Array.isArray(p?.[k]) ? p[k] : []))).filter(q => typeof q === 'string');
        const material = { notes, items: platformResult.items, queries: ran };
        // 只有第一轮判断用存档；存下的原话这一版仍读不懂，就请研究负责人重写
        const first = history.length === 1, kept = first ? checkpoint.answer(lead.provider) : null;
        let judged = null;
        if (kept) try { judged = fp.parseVerdict(kept, material); } catch { /* 重写 */ }
        if (!judged) {
          const said = await offices.call(lead, prompt, s.folder, s.request, '判断值不值得做', signal, 'plan');
          if (first) checkpoint.saveAnswer(lead.provider, said);
          const read = answer => require('./answer-repair').usable(answer, t => fp.parseVerdict(t, material),
            words => offices.call(strongLead(), words, s.folder, s.request, '改判断的格式', signal, 'plan'), { signal, task: prompt });
          let again = false;
          const { text, value, fixed } = await read(said).catch(async error => {
            const strong = strongLead();
            if (signal.aborted || error?.aborted || strong === lead) throw error;
            again = true;   // nothing in it to put right: the whole judgement is asked of the strong model, once
            return read(await offices.call(strong, prompt, s.folder, s.request, '判断值不值得做', signal, 'plan'));
          });
          if (first && (fixed || again)) checkpoint.saveAnswer(lead.provider, text);
          judged = value;
        }
        const assessSummary = j => {
          const vWord = fp.VERDICTS[j.verdict] || j.verdict;
          const sc = formatValueScores(j.value);
          return '初判「' + vWord + '」' + (sc ? '（' + sc + '）' : '') + (j.value?.contribution ? '；拟新增贡献：' + String(j.value.contribution).slice(0, 60) : '');
        };
        const issue = fp.checkMeasurements(judged, notes, s.goal, platformResult.items);
        if (issue) {
          // 只改对不上的那一处（measurement-fix.js）：先补查那篇原文，查不到标「待核实」，不整份重写
          upsertJudge('assess', '主判断与四维价值评估', { state: 'done', basis: assessSummary(judged), ...(leadName ? { who: leadName } : {}) });
          const step = (label, basis, state = 'doing') => {
            const who = providerLabel(runner?.provider);
            upsertJudge('measure', label, { state, basis, ...(who ? { who } : {}) }, 'assess');
            if (state === 'doing') emitJudge('judge', { step: label, basis, who });
          };
          const fixed = await require('./measurement-fix').settle({ judged, notes, items: platformResult.items, goal: s.goal, papers: watched, texts: originalTexts, signal,
            read: url => require('./public-document').readOfficial(url, 0, true, signal), ai: prompt => light(prompt, '改对不上的数字'), onStep: step });
          judged = fixed.judged;
          if (fixed.unverified.length) judged = { ...judged, measurementIssue: fixed.unverified.join('、') + ' 待核实', reason: judged.reason + '（' + fixed.unverified.map(v => '「' + v + '」').join('、') + '在原文里没核对上，待核实）' };
          step('核对实测数字与条件', fixed.summary, 'done');
        }
        // 价值打分是放行的前提：漏了或格式不对就请研究负责人补一次，仍没有就交给用户
        if (!judged.value) {
          const vrBasis = '依据：补交四维评分及对应已读论文出处（新颖性/重要性/可行性/被抢先风险 1–5 分）';
          upsertJudge('assess', '主判断与四维价值评估', { state: 'done', basis: assessSummary(judged), ...(leadName ? { who: leadName } : {}) });
          upsertJudge('value-retry', '补齐四维选题价值打分', { state: 'doing', basis: vrBasis, ...(leadName ? { who: leadName } : {}) }, judgeLive.get('measure') ? 'measure' : 'assess');
          emitJudge('judge', { step: '补齐四维选题价值打分', basis: vrBasis, who: leadName });
          const again = fp.parseVerdict(await offices.call(strongLead(), prompt + '\n上一版缺少 value 选题价值打分或分数格式不对（各项 1～5 的整数，出处用已读材料的 [编号]）。请完整交回，其余判断可以不变。',
            s.folder, s.request, '补选题价值打分', signal, 'plan'), material);
          if (again.value) judged = { ...judged, value: again.value };
          const gotSc = formatValueScores(judged.value);
          upsertJudge('value-retry', '补齐四维选题价值打分', { state: 'done', basis: gotSc ? '已补齐：' + gotSc : '仍缺少完整四维评分，将交给用户决定', ...(leadName ? { who: leadName } : {}) });
        }
        upsertJudge('assess', '主判断与四维价值评估', { state: 'done', basis: assessSummary(judged), ...(leadName ? { who: leadName } : {}) });
        let critic = null;
        if (criticId) {
          const asked = providerLabel(reviewer);
          const cBasis = '依据：由 ' + asked + ' 独立核查引用出处、反例与开源替代，并另行四维打分';
          upsertJudge('critic', '独立点评唱反调与复核', { state: 'doing', basis: cBasis, who: asked });
          emitJudge('judge', { step: '独立点评唱反调与复核', basis: cBasis, who: asked });
          const { value: got } = await independent({ prompt: fp.critiquePrompt(s.goal, notes, judged, { platformResult }) + trail, step: 'field-critic', name: '点评领域现状',
            read: text => {
              const answer = fp.parseCritique(text);
              if (typeof answer.agree === 'boolean') return answer;
              throw Error('点评没有给出明确结论');
            },
            onRelay: (from, to) => {
              const basis = from + ' 没能给出点评，换 ' + to + ' 补审（仍与主判断分开）';
              upsertJudge('critic', '独立点评唱反调与复核', { state: 'doing', basis, who: to });
              emitJudge('judge', { step: '独立点评唱反调与复核', basis, who: to });
            } });
          critic = got ? { by: got.by, model: got.model, ...got.answer } : null;
          const actualCritic = providerLabel(critic?.by || criticId);
          const cScores = formatValueScores(critic?.value);
          const stance = critic?.agree === true ? '同意主判' : critic?.agree === false ? '提出异议' : '未明确表态';
          const cDone = critic
            ? actualCritic + '：' + stance + (cScores ? '（' + cScores + '）' : '')
              + (critic.missingQueries?.length ? '；指出缺口：' + critic.missingQueries.slice(0, 2).join('、') : critic.note ? '；' + String(critic.note).slice(0, 70) : '')
            : '能用的 AI 都没能给出独立点评，将交给用户决定';
          upsertJudge('critic', '独立点评唱反调与复核', { state: 'done', basis: cDone, who: actualCritic });
        } else {
          upsertJudge('critic', '独立点评唱反调与复核', { state: 'done', basis: '当前仅连接一家 AI，未做独立点评' });
        }
        // No original material yet: a failed first lookup should reach the next search plan, not send the user hunting papers.
        const needsSources = !hasOriginals(notes, platformResult.items);
        return { judged, critic, needsSources };
      };
      history.push({ plan: searchPlan, added: notes.length + platformResult.items.length });
      onStage({ inquiry: { history } });
      const first = await assess(history);
      const followed = await inquiry.followups({ current: first, history, maxRounds: tier.followRounds,
        remaining: Math.max(0, scope.papers - Math.max(1, read)), propose, signal, assess,
        save: history => onStage({ inquiry: { history } }),
        collect: async plan => {
          const missingQ = [...(plan.queries || []), ...(plan.webQueries || [])];
          const fBasis = '依据：点评指出缺口（' + (missingQ.slice(0, 3).join('、') || plan.reason || '待补查') + '），补查后重新评估';
          upsertJudge('followup', '按点评缺口补充检索与重评', { state: 'doing', basis: fBasis }, 'critic');
          emitJudge('judge', {
            step: '按点评缺口补充检索与重评',
            basis: fBasis,
            extra: { followupPhase: true, followupQueries: missingQ, inquiry: { history } },
          });
          const web = searchWithAIs && plan.webQueries.length
            ? await searchWithAIs({ folder: s.folder, request: s.request, goal: s.goal, queries: plan.webQueries, angles: plan.angles, signal, cutoff: AbortSignal.timeout(WEB_WAIT), dropOf: name => laneDrop(s.request, name), onEngine: e => webSearchUpdate(plan.webQueries, e),
              check: urls => fp.verifyReportLinks(urls, fetcher), gradeEvidence: surveySources.gradeEvidence })
              .catch(error => { if (signal.aborted) throw error; return { groups: [], items: [], tried: [] }; })
            : { groups: [], items: [], tried: [] };
          const [extra, platforms] = await Promise.all([
            fp.find({ queries: [...plan.queries, ...plan.counterQueries], extraGroups: web.groups, exclude: notes.filter(n => n.excerpt).map(n => n.link || n.title), limit: plan.limit, since: plan.since,
              indexes: Object.fromEntries(plan.indexes.map(id => [id, indexes[id]])), fetcher, snowball: plan.snowball,
              allowUnavailable: true, cache, signal, onSearch, onBatch }),
            surveySources.searchMultiPlatform({ goal: s.goal, queries: plan.queries, counterQueries: plan.counterQueries,
              platformQueries: plan.platformQueries, platforms: plan.platforms, from: plan.since, fetcher, tokens, cache, signal, onSearch })
              .catch(error => { if (signal.aborted) throw error; return { topic: platformResult.topic, items: [], diagnostics: [], counterLinks: [] }; }),
          ]);
          const fresh = extra.papers;
          watched.push(...fresh);
          const beforeRead = notes.filter(n => n.depth !== '未读到').length;
          const more = await studyOnce(fresh, {
            onRead: (doneN, totalN) => {
              const readNow = beforeRead + doneN;
              const rBasis = '依据：按缺口补读 ' + doneN + '/' + (totalN || fresh.length) + ' 篇（累计已读 ' + readNow + ' 篇），随后重新评估';
              upsertJudge('followup', '按点评缺口补充检索与重评', { state: 'doing', basis: rBasis }, 'critic');
              emitJudge('judge', {
                step: '按点评缺口补充检索与重评',
                basis: rBasis,
                extra: { read: readNow, total: notes.length + fresh.length, followupPhase: true },
              });
            },
          });
          onScreen(more);
          for (const note of more) {
            const key = require('./research-evidence').sourceKey(note.link || note.title);
            const i = notes.findIndex(n => require('./research-evidence').sourceKey(n.link || n.title) === key);
            if (i < 0) notes.push(note); else notes[i] = note;
          }
          const known = new Set(platformResult.items.map(p => p.link));
          const newItems = [...platforms.items, ...web.items].filter(p => {
            if (known.has(p.link)) return false;
            known.add(p.link);
            return true;
          });
          platformResult.items.push(...newItems);
          platformResult.diagnostics.push(...platforms.diagnostics);
          await surveySources.readFoundSources(newItems, { limit: plan.limit, signal, diagnostics: platformResult.diagnostics,
            read: url => require('./public-document').readOfficial(url, 0, true, signal) });
          platformResult.counterLinks = [...new Set([...(platformResult.counterLinks || []), ...platforms.counterLinks])];
          found.down.push(...extra.down.filter(x => !found.down.includes(x)));
          found.downDetails.push(...extra.downDetails);
          found.found += fresh.length;
          queries.push(...plan.queries);
          counterQueries.push(...plan.counterQueries);
          read = notes.filter(n => n.depth !== '未读到').length;
          upsertJudge('followup', '按点评缺口补充检索与重评', { state: 'doing', basis: '已补查新增 ' + more.length + ' 篇论文、' + newItems.length + ' 条平台线索，准备重评' }, 'critic');
          return { added: more.length + newItems.length, read: more.length };
        },
      });
      if (judgeLive.get('followup')?.state === 'doing') {
        upsertJudge('followup', '按点评缺口补充检索与重评', { state: 'done', basis: followed.reason || '无需继续补查，沿用现有证据' }, 'critic');
      }
      const { judged, critic } = followed;
      // 撞车检查：拿「拟新增的贡献」不限年份再查一次，请另一家 AI 逐篇判断是否已有人做过
      let collision = null;
      if (judged.value?.contribution && judged.value.collisionQueries.length && !followed.needsSources) {
        const colQueries = judged.value.collisionQueries.slice(0, 3).join('、');
        const colSearchBasis = '依据：按拟新增贡献「' + String(judged.value.contribution).slice(0, 60) + '」与检索词（' + colQueries + '）不限年份查撞车';
        upsertJudge('collision', '不限年份撞车检查', { state: 'doing', basis: colSearchBasis });
        emitJudge('collision', { step: '不限年份撞车检查', basis: colSearchBasis });
        try {
          const hits = await fp.find({ queries: judged.value.collisionQueries, limit: 10, since: 1990, fetcher, allowUnavailable: true, cache, signal, onSearch,
            indexes: Object.fromEntries(searchPlan.indexes.filter(id => indexes[id]).map(id => [id, indexes[id]])) });
          const candidates = topicValue.collisionCandidates(hits.papers, judged.value, notes);
          if (candidates.length) {
            let colJudgeName = providerLabel(reviewer || lead?.provider);
            const colJudgeBasis = '依据：命中 ' + candidates.length + ' 篇相近候选，由 ' + colJudgeName + ' 逐篇比对是否已做过/重叠/不同';
            upsertJudge('collision', '不限年份撞车检查', { state: 'doing', basis: colJudgeBasis, who: colJudgeName });
            emitJudge('collision', { step: '不限年份撞车检查', basis: colJudgeBasis, who: colJudgeName });
            const prompt = topicValue.collisionPrompt(judged.value.contribution, candidates);
            const read = text => topicValue.parseCollision(text, candidates);
            let rows, by = lead?.provider;
            if (criticId) {
              const { value: got, error } = await independent({ prompt, step: 'field-collision', name: '撞车检查', read,
                onRelay: (from, to) => {
                  const basis = from + ' 没能做完比对，换 ' + to + ' 接着比（仍与主判断分开）';
                  upsertJudge('collision', '不限年份撞车检查', { state: 'doing', basis, who: to });
                  emitJudge('collision', { step: '不限年份撞车检查', basis, who: to });
                } });
              if (!got) throw error;
              ({ by, answer: rows } = got);
              colJudgeName = providerLabel(by);
            } else rows = read(await offices.call(lead, prompt, s.folder, s.request, '撞车检查', signal, 'plan'));
            collision = { queries: judged.value.collisionQueries, rows, by };
            const sameN = collision.rows.filter(r => r.relation === 'same').length;
            const ovN = collision.rows.filter(r => r.relation === 'overlap').length;
            upsertJudge('collision', '不限年份撞车检查', {
              state: 'done',
              basis: '比对 ' + collision.rows.length + ' 篇候选：' + (sameN ? '发现 ' + sameN + ' 篇已做过' : '未发现已做过') + (ovN ? '，' + ovN + ' 篇部分重叠' : ''),
              who: colJudgeName,
            });
          } else {
            collision = { queries: judged.value.collisionQueries, rows: [], down: hits.down || [] };
            upsertJudge('collision', '不限年份撞车检查', { state: 'done', basis: '不限年份未命中含摘要的相近候选' });
          }
        } catch (error) {
          if (signal.aborted) throw error;
          collision = { queries: judged.value.collisionQueries, rows: [], error: String(error?.message || error).slice(0, 200) };
          upsertJudge('collision', '不限年份撞车检查', { state: 'done', basis: '撞车检查未完成：' + String(error?.message || error).slice(0, 80) });
        }
      } else {
        upsertJudge('collision', '不限年份撞车检查', { state: 'done', basis: '未生成撞车检索词或原始资料不足，跳过撞车检索' });
      }
      const gateBasis = '依据：核查四维均 ≥3 分、两家分差 <2、无已做过撞车、研究空白均有出处';
      upsertJudge('gate', '汇总选题价值关口', { state: 'doing', basis: gateBasis });
      emitJudge('judge', { step: '汇总选题价值关口', basis: gateBasis });
      const criticScores = critic?.value || null;
      const valueGate = topicValue.gate(judged.value || null, { critic: criticScores, collision, cover: topicValue.coverage(judged), verdict: judged.verdict });
      const valueField = { value: judged.value || null, criticValue: criticScores, collision, trend, valueGate };
      const inquiryRecord = { history, reason: followed.reason, ...(followed.open.length ? { open: followed.open } : {}) };
      const gateDoneBasis = valueGate.pass
        ? '价值关口通过（四维均达标、两家一致、无已做过撞车）'
        : '需你决定：' + (valueGate.reasons || []).slice(0, 3).join('；');
      upsertJudge('gate', '汇总选题价值关口', { state: 'done', basis: gateDoneBasis });
      emitJudge('judge', { step: '汇总选题价值关口', basis: gateDoneBasis, extra: { inquiry: inquiryRecord, followupPhase: false } });
      checkpoint.clear();   // 判断已经收下；没拿到原始资料的，重试时也要重新找
      if (followed.needsSources) throw new Error('已完成自主检索，仍未取得可核对的原始资料；已保留查证记录，不能把检索线索当作结论');
      const quality = surveySources.auditSurveyQuality({
        papers: notes.filter(n => n.reading?.action !== 'skip' || n.retracted),
        platformItems: platformResult.items,
        deep,
        counterEvidenceCount: (platformResult.counterLinks?.length || 0) + openReviewCritiques.filter(c => c.weaknesses).length
          + notes.filter(n => !n.retracted && n.limits && n.limits !== '未知' && /fail|limit|不适用|失败|缺少|局限/i.test(n.limits)).length,
        diagnostics: [...(found.downDetails || []), ...(platformResult.diagnostics || [])],
        topic: platformResult.topic,
      });
      prefs.observe(platformResult.topic?.kind || 'hybrid', [...new Set(platformResult.items.map(i => i.source).filter(Boolean))]);
      const text = fp.landscapeMarkdown(s.goal, judged, critic && { ...critic, by: providers.provider(critic.by).name }, notes, {
        found: found.found, down: found.down, downDetails: found.downDetails, queries: [...queries, ...counterQueries],
        platformResult, quality, deadLinks: linkCheck.dead || [], aiSearch: aiTried, inquiry: inquiryRecord, valueField,
      });
      const file = path.join(dataDir, 'documents', s.request + '-领域现状.md');
      const snapshotFile = path.join(dataDir, 'documents', s.request + '-调研快照.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      try {
        writeStateJson(snapshotFile, surveySources.buildSurveySnapshot({
          goal: s.goal, topic: platformResult.topic, queries, counterQueries, papers: notes,
          platformItems: platformResult.items, deep, quality,
        }));
      } catch { /* snapshot export is best-effort */ }
      const vault = vaultOf(s.folder);
      let note = null;
      if (vault && await allowWrite(s.folder, vault).catch(() => false))
        try { note = require('./vault-files').write(vault, ['Super Agent', obsidian.noteName(path.basename(s.folder)), '资料室', '领域现状-' + obsidian.noteName(s.goal.slice(0, 40)) + '.md'], text, { managed: true }); } catch { /* offline vault */ }
      const repos = platformResult.items
        .filter(i => i.kind === 'code' || i.kind === 'model' || i.kind === 'dataset')
        .slice(0, 12)
        .map(r => ({ title: r.title, link: r.link, kind: r.kind, source: r.source, license: r.license?.spdx || null, health: r.health?.status || null }));
      // 新资料跟进：没有列追踪问题时，用拟新增的贡献或调研目标当默认问题，照样每天跟（2026-12-22）
      if (currentFloor) horizon.track(s.folder, floors.floor(s.folder, currentFloor.id), s.request,
        history.map(h => h.plan), [...watched, ...platformResult.items.filter(i => i.retrievedAt).map(i => ({ title: i.title, link: i.link, text: i.abstract }))],
        judged.method || { questions: [] }, { fallback: judged.value?.contribution || s.goal, value: judged.value || null });
      return {
        ...judged, by: lead.provider, critic, singleAI: !criticId, file, snapshotFile, note, inquiry: inquiryRecord, ...valueField,
        reading: notes.map(n => ({ title: n.title, link: n.link, depth: n.depth, ...(n.reading ? { reading: n.reading } : {}) })),
        papers: notes.length, read,
        fulltext: notes.filter(n => n.depth === '全文').length, found: found.found,
        ...(notes.some(n => n.unread) ? { unread: require('./public-document').unreadCounts(notes) } : {}),
        down: found.down, downDetails: found.downDetails || [], repos, quality,
      };
    },
    context: (folder, id) => (floors.stairs(folder, floors.floorOf(folder, id)?.id)||'')+takeover.context(folder,floors.floorOf(folder,id)?.template),
    publish: async s => {
      if (s.template === 'survey' && s.field?.method) s.draft.method = s.field.method;
      if (!s.paper) await syncDocument(s); await syncDelivery(s); await finishFloor(s.folder, floors.floorOf(s.folder, s.request).id, s.draft, s.handoff, s.request);
      // once this run has settled: replies to drafted revisions, and results that came back while it ran
      // and, once nothing came back to rewrite, the whole-paper mock review (once per paper)
      if (s.paper) documents.resume(s.request, () => followPaper(s.folder, s.request) || (void reviewPaper(s.folder, s.request), false));
    },
    changed: s => {
      early.sourceChanged(s);
      // the run that delivered it is still on: a later save of the delivered report (a PDF, a checked claim) is not another delivery
      if (documents.running(s.request)) traceDelivery(s, s.template, { provider: s.author, model: s.authorModel });
      member?.track(s);
      const mending = trouble?.document(s);   // trying again by itself (trouble-actions.js): nobody is told yet
      send('floors:changed', { folder: s.folder, request: s.request });
      if (s.status === 'waiting' && !mending && !s.waitingForTicket && s.deep?.status !== 'waiting') notify(s.folder, '楼层需要你看一下', s.error); },
  });
  member = new (require('./gemini-member-surveys').GeminiMemberSurveys)({
    dir: dataDir, documents, floors,
    enabled: () => !expertServices.offline?.() && settings.surveyEngine === 'gemini-member' && settings.surveyDepth !== 'quick',
    browser: pairedBrowser,
    switched: (folder, request) => {   // said once, in the floor's own chat and on the isle; nothing for the person to do
      const floor = floors.floorOf(folder, request);
      if (!floor) return;
      const text = '配对的浏览器没打开成，这份调研改用 AI 联网检索接着查，不用你动手。';
      floors.say(folder, floor.id, { role: 'floor', text, request });
      send('floors:changed', { folder, request });
      send('trouble:news', { text, request, folder });
    },
  });
  void member.startIfPaired().catch(() => {}); // Status and recovery remain available if the local port is busy.
  const research = new Research({
    manager, relay, stageRefs, vaultOf, handsOff: () => settings.handsOff, swarmFor, swarmSplits, maxParallelFor, pickBranchJob, planOnlyFor,
    // 下面几层调研读过的论文（标题和链接）：路线图要同场比的已发表方法只能从这里挑
    knownPapers:(folder,request)=>{
      const { linkIn }=require('./source-link'), current=floors.floorOf(folder,request), out=new Map();
      const add=(title,link)=>{ if(link && !out.has(link)) out.set(link,{title:String(title||'').replace(link,'').replace(/[\s·（(：:，,-]+$/,'').replace(/\s+/g,' ').trim().slice(0,160),link}); };
      for(const item of current ? floors.room(folder,current.id) : [])
        if(item.template==='survey') for(const label of item.package?.sources || []) if(typeof label==='string') add(label,linkIn(label));
      for(const t of tickets.all(folder)) if(t.source===request) for(const p of t.papers || []) add(p.title,p.link);
      return [...out.values()].slice(0,40);
    },
    surveyDesign:(folder,request)=>{
      const current=floors.floorOf(folder,request);
      const notes=[];
      for(const floor of floors.list(folder)) {
        if(!current || floor.id===current.id) break;
        if(floor.template!=='survey') continue;
        for(const id of floor.requests) {
          const doc=documents.get(id);
          if(doc?.folder!==folder || doc.template!=='survey') continue;
          if(doc.framing || doc.field?.method) notes.push({framing:doc.framing,brief:doc.field?.method?.brief,gaps:doc.field?.gaps});
        }
      }
      return notes;
    },
    experienceFor,
    onExperience: (state, round) => recordLessons(state.folder, state.request, 'research', round?.title || state.goal, experienceMod.extractFromResearchRound(state, round)),
    dir: path.join(dataDir, 'research'),
    pollMs: Number(process.env.SUPER_AGENT_RESEARCH_POLL_MS) > 0 ? Number(process.env.SUPER_AGENT_RESEARCH_POLL_MS) : 20000,
    runAI: asking((id, prompt, options) => runAI(id, prompt, { ...options, secret: secretOf(id) })),
    who: (author, step, size) => offices.roundJob(author, step, size),
    workspaceFor: request => Workspace.for(workRoot, request),
    discard: dir => Workspace.discard(dir),
    machines, machineStore, budget,
    onEvent: (kind, payload) => {
      const mending = kind !== 'research:output' && trouble?.research(research.peek(payload.request));   // trying again by itself (trouble-actions.js)
      if (kind === 'research:output') send('research:output', payload);
      else { early.sourceChanged(research.peek(payload.request)); send('research:changed', payload); reportRound(payload.request); }
      board(payload.request);
      if (kind === 'research:ask' && !mending && payload.ask?.kind !== 'transfer') {
        const state = research.get(payload.request);
        const next = payload.ask?.kind === 'pivot' && require('./attention').pivotNeeds(state?.pivot)[0];
        notify(state && state.folder, '研究层等你', next?.text || payload.ask?.words);
      }
      if (kind === 'research:done') {
        const state = research.get(payload.request);
        traceDelivery(state, 'research');
        notify(state && state.folder, '研究层做完了', '全部指标达标，或你决定到这里为止');
      }
      onBusy();
    },
    notes: async (request, round, state) => {
      const vault = vaultOf(state.folder);
      if (!vault) return;
      const f = floors.floorOf(state.folder, request);
      obsidian.writeExperiment(vault, { project: path.basename(state.folder), title: (f && f.name ? f.name + ' · ' : '') + state.goal.slice(0, 30), round, state });
    },
    finished: async (request, pkg, text) => {
      const state = research.get(request);
      const f = state && floors.floorOf(state.folder, request);
      if (f?.template !== 'research') return;
      await syncDelivery(state); research.save(state);
      await finishFloor(state.folder, f.id, pkg, text, request);
      followPapers(state.folder);
      const vault = vaultOf(state.folder);
      if (vault && (f.requests.length===1 || f.state==='done')) obsidian.writePackage(vault, { project: path.basename(state.folder), floor: f.name, text:f.handoff || text, pkg:f.package || pkg });
      send('floors:changed', { folder: state.folder });
    },
    remind: (title, body) => notify(null, title, body),
    lookupFailure: async errorText => {
      if (expertServices.offline?.()) return null;
      const surveySources = require('./survey-sources');
      const keyOf = id => { try { return credentials?.get('papers-' + id) || null; } catch { return null; } };
      const tokens = await surveySources.platformTokens({ keyOf, signedIn: githubToken });
      return surveySources.lookupFailureSolutions(errorText, { fetcher: externalFetch, tokens });
    },
  });
  research.heldWork = documents.heldWork = heldWork;
  const horizon = new (require('./research-horizon').ResearchHorizon)({
    floors,
    find: async (watch, signal) => {
      const fp = require('./field-papers');
      const keyOf = id => { try { return credentials?.get('papers-' + id) || null; } catch { return null; } };
      const indexes = fp.indexesFor({ keyOf, scholar: null });
      const selected = watch.indexes.filter(id => Object.hasOwn(indexes, id));
      if (!selected.length && !watch.pages.length && !watch.anchors?.length) throw Error('此前选用的资料库现在未连接，恢复连接后再跟进');
      const out = await fp.find({ queries: watch.queries, indexes: Object.fromEntries(selected.map(id => [id, indexes[id]])),
        limit: 12, allowUnavailable: true, signal, fetcher: (url, opts) => externalFetch(url, { ...opts,
          signal: opts?.signal ? AbortSignal.any([signal, opts.signal]) : signal }) });
      const pages = [];
      let pageErrors = 0;
      for (const page of watch.pages) {
        signal.throwIfAborted();
        try {
          const doc = await require('./public-document').readOfficial(page.link, 0, true, signal);
          pages.push({ ...page, text: require('./survey-sources').sanitizeUntrustedText(doc.text, 8000).text.trim() });
        } catch (error) {
          if (signal.aborted || error?.name === 'AbortError') throw error;
          pageErrors++;
        }
      }
      // 谁引用了关键论文（基线、最相近的工作）：换了说法的新论文也能找到
      const citing = watch.anchors?.length ? await require('./research-horizon').citingPapers(watch.anchors, (url, opts) => externalFetch(url, { ...opts, signal }), watch.checked || Date.now(), signal) : [];
      const allIndexesDown = !selected.length || (out.down.length === selected.length && !out.papers.length);
      const allPagesFailed = !watch.pages.length || pageErrors === watch.pages.length;
      if (allIndexesDown && allPagesFailed && !citing.length) throw Error('本次跟进的资料库和跟踪页面暂时都连不上，已有记录保留');
      return [...out.papers, ...citing, ...pages];
    },
    decide: (folder, request, prompt, signal, check) => offices.draft('research', prompt, folder, request, '判断新资料是否影响研究', signal, { check }).then(r => r.text),
    refresh: (folder, request, prompt, signal) => offices.draft('research', prompt, folder, request, '更新跟进检索词', signal,
      { check: text => require('./research-horizon').refreshedQueries(text, []), size: 'light' }).then(r => r.text),
    // 可能被抢先：通知用户；研究办公室在下一轮结束时据此请规划和点评会审方向（research-cycles 的 scooped）
    scooped: async (folder, item) => {
      research.flagScoop?.(item.owner, item);
      notify(folder, '可能有人抢先做了相近的工作', String(item.title || '').slice(0, 120) + '：' + String(item.reason || '').slice(0, 200));
    },
    deliver: (folder, item) => {
      const state = research.get(item.owner) || documents.get(item.owner), floor = floors.floorOf(folder, item.owner);
      if (!state || state.status === 'done' || floor?.state !== 'active' || projectArchived(folder)) return null;
      if (expertServices.offline?.()) throw Error('离线模式已开启，新资料跟进尚未递单');
      return manager.literature({ folder, request: item.owner }, { text: item.question + '；核对新材料：' + item.link, why: item.reason });
    },
    changed: async (folder, floor, { updated = true } = {}) => {
      send('floors:changed', { folder });
      if (!updated) return;
      const vault = vaultOf(folder);
      if (!vault) return;
      try {
        // Background follow-up must never pop an unsolicited external-write dialog; sync silently only inside the project folder.
        const rel = path.relative(fs.realpathSync(folder), fs.realpathSync(vault));
        if (path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep)) return;
        require('./vault-files').write(vault,
          ['Super Agent', obsidian.noteName(path.basename(folder)), '资料室', '新资料跟进-' + floor.id + '.md'],
          require('./research-horizon').text(floor.horizon), { managed: true });
      } catch { /* offline vault or unavailable folder */ }
    },
  });

  // An app that was closed (or a computer that slept) while a floor ran: a training still running on its machine is picked up
  // again (断点续跑); an AI step that was cut off waits to be started again.
  // Clear reservations that never reached the durable launch intent. A recorded token
  // stays attached to its slot even if SSH is temporarily unreachable.
  for(const m of machineStore.list()){
    for(const a of [...machineStore.ledger.data(m).active]){
      if (String(a.request).startsWith('srv:')) continue;   // a background task an AI started (server-tools.js keeps its own)
      const [baseReq, seedStr] = String(a.request || '').split('#seed-');
      const state=research.get(baseReq),run=state?.rounds.at(-1)?.run;
      const batch = Array.isArray(run?.batch) ? run.batch : null;
      const batchLive = batch ? (seedStr !== undefined
        ? batch.some(it => String(it.seed) === seedStr && it.job && !it.job.ended && !it.data && !it.failed)
        : batch.some(it => it.job && !it.job.ended && !it.data && !it.failed)) : false;
      const singleLive = seedStr === undefined && Boolean(run?.job && !run.job.ended);
      if(!singleLive && !batchLive){const elapsed=machineStore.ledger.release(m,a.request,run?.elapsedMs);if(run?.charge && seedStr === undefined)budget?.finish(run.charge,elapsed);}
    }
  }
  const asleep = new Set();   // projects off the list when the app started: what is taken up again at a start waits until they are back
  for(const [folder,p] of Object.entries(floors.data.projects)){
    if(projectRemoved(folder))asleep.add(folder);
    for(const f of p.floors)if(['drafting','reviewing'].includes(f.joint?.status)){
      f.joint.status='stopped';f.joint.why+='。上次会审中断，重新提议后可以继续';floors.save();
    }
    if(!asleep.has(folder))for(const t of p.tickets||[])if(t.status==='asked' && !t.needsUser && !t.decision)
      tickets.prepare(folder,t,floors.floor(folder,t.to)).catch(()=>{});
  }
  const project = () => {
    const p = projectInfo();
    if (!p) throw new Error('请先选择一个项目文件夹');
    return p;
  };
  const requestIds = async folder => (await backend().request('request.list', { folder, all: true })).map(r => r.id);
  // 数据从哪来、要不要伦理批件 (research-ethics.js), answered on the page or on a card. The judgement goes on by itself.
  function answerEthics(request, input) {
    if (research.answerEthics(request, input).redraw) { goAhead(request); research.resume(request); }
  }
  const guard = fn => async (...args) => { try { return await fn(...args); } catch (error) { throw plain(error); } };
  const id = value => { if (typeof value !== 'string' || !value || value.length > 80) throw new Error('refused'); return value; };

  function summary(request) {
    const v = research.view(request);
    if (!v) return null;
    const last = v.rounds[v.rounds.length - 1];
    return { status: v.status, running: v.running, ask: v.ask, rounds: v.rounds.filter(r => r.verdict).length, best: v.best, ethics: v.ethics?.step || null,
      step: last ? last.step : v.roadmap ? null : 'roadmap', passed: Boolean(last && last.passed) };
  }

  // Google Scholar for one 调研 run (scholar-guard.js): only when the person turned it on and it has not been stopped by a failure,
  // and at most RUN_PAGES pages in the run.
  function scholarForRun(signal, stopFloor) {
    if (!settings.scholarSearch || !searchScholar || scholarGuard?.()?.stoppedReason()) return null;
    return require('./scholar-guard').limitPerRun((q, n, from) => searchScholar(q, n, from, signal, stopFloor));
  }

  // 调研层读论文的设置: Google Scholar (browser window) on/off, the optional keys of CORE / IEEE / Springer.
  // A key goes to the system keychain (secrets.js) and never back to the page.
  const papersView = () => ({ member: member.status(), depth: settings.surveyDepth, engine: settings.surveyEngine, scholar: settings.scholarSearch && !scholarGuard?.()?.stoppedReason(), scholarStopped: settings.scholarSearch ? scholarGuard?.()?.stoppedReason() || null : null,
    academic:academic.listStatus(), keys: Object.fromEntries([...require('./field-papers').KEY_IDS, ...require('./survey-sources').PLATFORM_KEY_IDS].map(id => [id, credentials?.has('papers-' + id) === true])), keychain: credentials?.available?.() !== false });
  handle('papers:settings', guard(async (action, value, key) => {
    const ids = [...require('./field-papers').KEY_IDS, ...require('./survey-sources').PLATFORM_KEY_IDS];
    if (action === 'member-pair') {
      if (expertServices.offline?.()) throw new Error('当前处于离线模式，请联网后连接 Gemini');
      if (settings.surveyEngine !== 'gemini-member') { settings.setSurveyEngine('gemini-member'); member.refresh(); }
      const { code, expiresAt } = await member.pair();
      return { ...papersView(), pairing: { code, expiresAt } };
    }
    if (action === 'member-folder') {
      if (!memberExtensionFolder) throw new Error('找不到随桌面版安装的浏览器扩展');
      await openArtifact(memberExtensionFolder);
    } else if (action === 'member-disconnect') await member.disconnect();
    else if (action === 'depth') settings.setSurveyDepth(value);
    else if (action === 'engine') settings.setSurveyEngine(value);
    else if (action === 'scholar') { settings.setScholarSearch(value === true); if (value === true) scholarGuard?.()?.resume(); }
    else if (action === 'key-save') { if (!ids.includes(value)) throw new Error('refused'); credentials.set('papers-' + value, key); }
    else if (action === 'key-remove') { if (!ids.includes(value)) throw new Error('refused'); credentials.remove('papers-' + value); }
    else if (action === 'diagnose') {
      if (expertServices.offline?.()) throw new Error('当前处于离线模式，无法检测外部连通性');
      const connectivity = await require('./survey-sources').diagnoseConnectivity(externalFetch);
      return { ...papersView(), connectivity };
    }
    else if (action !== 'view') throw new Error('refused');
    if (action === 'engine' || action === 'depth') member.refresh();
    return papersView();
  }));
  handle('experts:office',guard(async(action,input={})=>{
    migratePlanners();
    const folder = projectInfo()?.folder || '';
    if (!folder && ['dismiss','restore','sync','personal'].includes(action)) throw new Error('请先打开一个项目');
    if(action==='sync') { const root=experts.vault() || vaultOf(folder) || (await expertServices.chooseVault?.()); if(root && await confirmExternal('同步专家公寓到此笔记库？',root)) experts.sync(root); }
    else if(action==='choose-vault') {
      const root=await expertServices.chooseVault?.();
      if(root && await confirmExternal('将专家公寓同步到这个 Obsidian 笔记库？',root)) experts.sync(root);
    }
    else if(action==='open') {const p=experts.get(input.id), root=experts.vault();
      if(!p || !root) throw new Error('请先同步专家公寓'); const dir=require('./vault-files').locate(root,experts.folder(p.id,p.name)); await openArtifact(dir); }
    else return office.action(folder,action,input);
    return experts.list(folder);
  }));
  handle('floors:topic', guard(async (action, input) => {
    const plan = topicPlan(input?.goal);
    if (action === 'preview') {const folder=projectInfo()?.folder || null;return {...await offices.preview(plan.goal,folder),folder};}
    // 多候选题（topic-candidates.js）：从一句话拆出 3 个具体研究问题，各查几篇论文摘要，按选题价值四项打分排好给用户挑
    if (action === 'candidates') {
      if (expertServices.offline?.()) throw new Error('离线模式下查不了论文，没法比较候选题');
      if (!agents().length) throw new Error('请先连接一位 AI');
      const folder = projectInfo()?.folder || null;
      const tc = require('./topic-candidates'), fp = require('./field-papers');
      const out = await offices.draft('research', tc.candidatesPrompt(plan.goal), folder, null, '拆候选研究问题', undefined, { check: tc.parseCandidates });
      const rows = tc.parseCandidates(out.text);
      const keyOf = id => { try { return credentials?.get('papers-' + id) || null; } catch { return null; } };
      const all = fp.indexesFor({ keyOf });
      const indexes = Object.fromEntries(['openalex', 'semanticscholar', 'arxiv'].filter(id => all[id]).map(id => [id, all[id]]));
      const since = new Date().getFullYear() - 5;
      for (const r of rows) {
        const found = await fp.find({ queries: r.queries, limit: 6, since, indexes, fetcher: externalFetch, allowUnavailable: true }).catch(() => ({ papers: [] }));
        r.papers = found.papers.filter(p => !p.retracted).slice(0, 6).map(p => ({ title: p.title, year: p.year || null, link: p.link || '', abstract: p.abstract || '' }));
      }
      const scored = await offices.draft('research', tc.scorePrompt(plan.goal, rows), folder, null, '给候选题打分', undefined, { check: t => tc.parseScores(t, rows) });
      return { goal: plan.goal, candidates: tc.view(tc.parseScores(scored.text, rows)) };
    }
    if(input?.directions) plan.directions=rooms.directions(input.directions);
    const { folder } = project();
    if (action !== 'confirm' || input.folder !== folder) throw new Error('项目已经切换，请重新确认课题');
    if (Array.isArray(input?.tasks) && input.tasks.length === plan.tasks.length) {
      plan.tasks = plan.tasks.map((t, i) => {
        const edited = typeof input.tasks[i]?.text === 'string' ? input.tasks[i].text.trim().slice(0, 600) : '';
        return edited ? { ...t, text: edited } : t;
      });
    }
    return topics.confirm(folder, plan, paper.options(input.paper));
  }));
  handle(
    'floors:takeover',
    guard(async (action, input = {}) => {
      const { folder } = project();
      if (action === 'preview') {
        const s = await takeover.preview(folder, true);
        const advisors = s.layers.flatMap((layer) =>
          experts.match(folder, 'takeover-' + layer, layer, s.notes[layer].slice(0, 500)).map((p) => p.name)
        );
        const accepted = takeover.get(folder);
        return { ...(accepted?.id === s.id ? accepted : s), advisors: [...new Set(advisors)] };
      }
      if (input.folder !== folder) throw new Error('项目已经切换，请重新盘点');
      if (action === 'save-draft') {
        const vault = vaultOf(folder);
        if (!vault) throw new Error('请先选一个放笔记的文件夹（普通文件夹就行，不需要装 Obsidian）');
        if (!(await confirmExternal('将盘点草稿写进自己的 Obsidian 库？', vault))) return false;
        takeover.sync(folder, vault, await takeover.preview(folder));
        return true;
      }
      if (action === 'help') {
        const s = await takeover.preview(folder);
        const provider = who().maker;
        if (!provider) throw new Error('请先连接一位 AI');
        const reply = await runAI(
          provider,
          '只读盘点。只解释这些文件之间可能的关系，把不确定的写成待核对，不补写指标。\n' +
            JSON.stringify(s.notes).slice(0, 11000) +
            s.layers
              .map((layer) => experts.prompt(folder, 'takeover-' + layer, layer, s.notes[layer].slice(0, 500)))
              .join('\n'),
          {
            mode: 'plan',
            activity: { folder, step: 'inventory', name: '核对已有进度' },
            secret: secretOf(provider),
            purpose: '补充盘点',
          }
        );
        return require('./project-inventory')
          .clean(reply.tail || reply.output || '')
          .slice(0, 3000);
      }
      if (action !== 'confirm') throw new Error('不支持的盘点操作');
      if (!Array.isArray(input.layers)) throw new Error('请选择楼层');
      const ids = await requestIds(folder),
        list = floors.list(folder, ids);
      let missing = input.layers.filter((t) => !list.some((f) => f.template === t && !f.virtual));
      if (missing.length + list.filter((f) => !f.virtual || f.requests.length).length > 12)
        throw new Error('一栋楼最多十二层');
      const s = await takeover.confirm(folder, input);
      const current = floors.list(folder, ids);
      missing = s.layers.filter(t=>!current.some(f=>!f.virtual && f.template===t));
      if (
        typeof input.goal === 'string' &&
        input.goal.trim() &&
        !ids.length &&
        !current.some((f) => !f.virtual) &&
        s.layers.join(',') === 'survey,research,writing'
      )
        await topics.confirm(folder, topicPlan(input.goal), paper.options());
      else if (missing.length)
        floors.add(
          folder,
          missing.map((template) => ({ template })),
          { requestIds: ids }
        );
      for (const f of floors.list(folder, ids).filter((f) => f.template === 'research'))
        for (const req of f.requests) {
          const live = research.get(req);
          if (live && !research.running(req) && !live.confirmed && live.rounds.every((r) => r.imported)) {
            takeover.importResearch(s, live);
            if (live.roadmap && live.resume?.thresholds.length) live.roadmap.thresholds = live.resume.thresholds;
            research.save(live);
          }
        }
      send('floors:changed', { folder });
      const vault = vaultOf(folder);
      if (
        vault &&
        (fs.realpathSync(folder) === fs.realpathSync(vault) ||
          fs.realpathSync(vault).startsWith(fs.realpathSync(folder) + path.sep) ||
          (await confirmExternal('把确认的目前进度写进这个 Obsidian 库？', vault)))
      )
        takeover.sync(folder, vault, s);
      return { confirmed: true };
    })
  );
  handle('floors:list', guard(async detailed => {
    const p = projectInfo();
    if (!p) return { floors: [], templates: TEMPLATES };
    const items = await backend().request('request.list', { folder: p.folder, all: true, waiting_modules: true, office: true, modules: true });
    const list = floors.list(p.folder, items.map(r => r.id));
    const officeViews = new Map(officesFor(p.folder, items, detailed === true).map(f => [f.id, f]));
    const seen=await takeover.preview(p.folder).catch(()=>null);
    return {
      inventory: seen?.hasContent ? {confirmed:Boolean(takeover.get(p.folder)),layers:seen.layers} : null,
      ...(detailed === true && worldsFor ? { worlds: worldsFor(p.folder) } : {}),   // 平行世界: only what the 工作流 pane names of each
      templates: TEMPLATES, lobby: experts.residents(p.folder),
      asked: decisionsFor(p.folder),   // 决定账本·项目这一级：聊天里答过的请你定夺卡片（decision-log.js），蛛网中心的小菱形
      floors: list.map(f => {
        const office = officeViews.get(f.id);
        if (detailed === true) for (const room of office?.rooms || []) {
          const live = paperReviews.get(room.id);
          if (live && room.collaboration) room.collaboration.review = { ...live, status: 'running' };
        }
        const {samples,published,talkNo,talk,joint,roomMeta,jointHistory,startedRooms,deliveries,orders,runnerOrder,...visible}=f;
        return { ...visible, ...(f.routine ? {routine:{enabled:f.routine.enabled,schedule:f.routine.schedule,status:f.routine.status,
          checked:f.routine.checked,error:f.routine.error,reports:f.routine.reports,...(f.routine.note?{note:f.routine.note}:{}), vault:Boolean(vaultOf(p.folder)),
          ...(f.routine.schedule?.action==='work'?{runs:f.routine.runs||[],authorized:Boolean(routineWork?.authorized(p.folder,f))}:{})}} : {}), ...offices.view(f), ...office, rooms: office?.rooms || [], experts: office?.experts || [], ...(office?.gate ? { gate: office.gate } : {}),
          research: f.template === 'research' ? Object.fromEntries(f.requests.map(r => [r, summary(r)])) : null };
      }),
    };
  }));
  // 幕后 (backstage.js, 2026-12-12): what floors, AIs and experts said among themselves, for one quiet line each in the chat room.
  // Read only: stored records, no AI call. Module notes need the work ledger, so only build requests still being worked on are read.
  // The phone's chat room reads the same, for the project it shows (phone.js 'requests' with room: true).
  async function backstageOf(folder) {
    if (!folder) return [];
    const items = await backend().request('request.list', { folder, all: true });
    const list = floors.list(folder, items.map(r => r.id));
    const names = Object.fromEntries(items.map(i => [i.id, String(i.text || '').split(/[\n。！？!?；;]/)[0].trim().slice(0, 16)]));
    const lines = {}, docs = {}, work = {};
    for (const f of list) for (const r of f.requests || []) {
      if (f.template === 'research') lines[r] = research.peek(r);
      if (f.template === 'writing') docs[r] = documents.get(r) || null;
    }
    const building = items.filter(i => i.work && !i.work.applied && i.work.total > 0).slice(0, 4);
    for (const i of building) {
      try { work[i.id] = (await backend().request('work.state', { folder, request: i.id }))?.messages || []; } catch { /* that request's notes stay out */ }
    }
    return require('./backstage').collect({ floors: list, names, research: lines, docs, work, asks: asks.all(folder), aiName: id => { try { return providers.provider(id).name; } catch { return id; } } });
  }
  handle('floors:backstage', guard(async () => backstageOf(projectInfo()?.folder)));
  handle('floors:routine', guard(async (floor,action)=>{
    const {folder}=project(), f=floors.floor(folder,id(floor)), r=f.routine;
    if (!r) throw new Error('这里没有例行任务');
    if (action==='run') await recurring.run(folder,f,true);
    else if (action==='authorize') { if (!routineWork || r.schedule.action!=='work') throw new Error('这条例行任务只出报告，不用批准开工'); await routineWork.authorize(folder,f); }
    else if (action==='pause' || action==='resume') {r.enabled=action==='resume';if (!r.enabled) recurring.cancel(folder,f);r.status=r.enabled?'scheduled':'paused';floors.save();}
    else if (action==='note') {
      const vault=vaultOf(folder), last=r.reports.at(-1);
      if (!vault || !last) throw new Error('请先选笔记库并完成一次检查');
      const root=fs.realpathSync(folder), target=fs.realpathSync(vault);
      if (target!==root && !target.startsWith(root+path.sep) && !await confirmExternal('把这次例行报告写进你选的笔记库？',vault)) return;
      require('./vault-files').write(vault,['Super Agent','例行运营',obsidian.noteName(path.basename(folder))+'-'+f.id+'.md'],
        '# '+f.name+'\n\n'+r.reports.map(v=>new Date(v.at).toLocaleDateString()+'\n\n'+v.body+'\n\n'+v.note).join('\n\n'),{managed:true});
    } else throw new Error('不支持的操作');
    send('floors:changed',{folder});
  }));
  handle('floors:add', guard(async (items, before) => {
    const p = project();
    await takeover.preview(p.folder,true);
    const made = floors.add(p.folder, items, { requestIds: await requestIds(p.folder), before });
    send('floors:changed', { folder: p.folder });
    return made;
  }));
  function checkFloor(folder, floor) {
    if (!floor || floor==='f-default') return;
    const f=floors.floor(folder,id(floor));
    if (f.seed && f.state==='shell' && !f.dispatched) {
      const list = floors.list(folder);
      const idx = list.findIndex(x => x.id === f.id);
      const waitingDownstairs = idx > 0 && list.slice(0, idx).some(x => x.template !== 'ops' && x.state !== 'done');
      if (waitingDownstairs) throw new Error('这一层已有首条需求，下层交付后会自动开工');
    }
  }
  handle('floors:activate', guard(async floor => { const p = project(); checkFloor(p.folder,floor); floors.activate(p.folder, id(floor)); send('floors:changed', { folder: p.folder }); }));
  handle('floors:remove', guard(async floor => { const p = project(); floors.remove(p.folder, id(floor)); send('floors:changed', { folder: p.folder }); }));
  handle('floors:rename', guard(async (floor, patch) => { const p = project(); floors.rename(p.folder, id(floor), patch || {}); send('floors:changed', { folder: p.folder }); }));
  handle('floors:room', guard(async floor => floors.room(project().folder, typeof floor === 'string' ? floor : null)));
  handle('floors:dismiss-relay', guard(async floor => {
    const p = project();
    floors.dismissRelay(p.folder, id(floor));
    send('floors:changed', { folder: p.folder });
  }));
  // Downstairs Escalation (跨层电梯补单): enforce paid-machine red line automatically on research floors.
  const making = new SingleFlight();
  function materialize(folder, floor, ticket) {
    return making.run(ticket.id, async () => {
      const [item] = await backend().request('request.submit_suggestions', {
        folder, message_id: 'floor:' + ticket.id, suggestions: [{ index: 0, text: ticket.note }],
      });
      const target = floors.floor(folder, floor);
      const stored = target.followups.find(t => t.id === ticket.id);
      if (stored.request && !stored.preparing) return stored.request;
      stored.request = item.id;
      stored.preparing = true;
      floors.save();
      if (!target.requests.includes(item.id)) await placed(folder, item, floor);
      else await startFloor(folder, target, item);
      delete stored.preparing;
      floors.save();
      if (target.template === 'build') planRequest(folder, item.id);
      send('floors:changed', { folder, request: item.id });
      return item.id;
    });
  }
  async function reopen(folder, floor, opts = {}, originPivot = null) {
    const target = floors.floor(folder, id(floor));
    const paidMachine = target.template === 'research' && target.requests.some(req => {
      const st = research.get(req);
      return st?.machine && machineStore.get(st.machine)?.paid;
    });
    const res = floors.requestReopen(folder, target.id, { fromFloorId: opts.fromFloor || null, note: opts.note, originPivot,
      paid: paidMachine || opts.paid === true || /租机|租用|付费/.test(opts.note),
      large: opts.large === true || /重写|推倒重来|全面改动|整体重构/.test(opts.note) });
    if (res.reopened) res.followup.request = await materialize(folder, target.id, res.followup);
    else if (res.ticket && !res.duplicate) notify(folder, '下楼补单等你确认', res.ticket.reason);
    send('floors:changed', { folder });
    return res;
  }
  handle('floors:reopen', guard((floor, opts) => reopen(project().folder, floor, opts)));
  handle('floors:resolve-reopen', guard(async (floor, approve, ticket) => {
    const { folder } = project();
    const res = floors.resolveReopen(folder, id(floor), approve === true, id(ticket));
    const order=tickets.all(folder).find(t=>t.reopen===ticket);
    if(order){
      if(res.reopened){floors.floor(folder,floor).followups.find(item=>item.id===res.followup.id).officeTicket=order.id;order.reopened=true;delete order.reopen;floors.save();await tickets.execute(folder,order);}
      else{order.status='declined';order.decision='用户选择不重开调研';tickets.receipt(folder,floors.floor(folder,order.from),order);}
    } else if (res.reopened) await materialize(folder, floor, res.followup);
    else if (res.originPivot) cancelHandoff(folder, res.originPivot);
    send('floors:changed', { folder });
    return res;
  }));
  const startupChecks = new Map();   // research request -> the check of the development receipt it is about to read
  const UNCHECKED = '【未能和已应用的记录核对，下面的数值待核】';
  function markUnchecked(t) {
    if (!t.verified && t.handoff && !t.handoff.startsWith(UNCHECKED)) { t.handoff = (UNCHECKED + t.handoff).slice(0, 20000); floors.save(); }
  }
  // The ticket precedes the backend insert. Its stable identifier recovers either side of a restart.
  for (const [folder, project] of Object.entries(floors.data.projects)) {
    if (!fs.existsSync(folder)) continue;
    for (const f of project.floors) {
      for (const t of f.followups || []) {
        if (!t.officeTicket && (!t.request || t.preparing)) materialize(folder, f.id, t).catch(e => notify(folder, '补充需求等待恢复', e.message));
        // an applied development 补单's receipt is read again from the applied ledger (a receipt written by an older version may
        // carry drafts the reviewer sent back); the stored one goes back only when the ledger has nothing
        // the research office this answers is restored only after this check (startupChecks), so its next round never starts
        // from the unchecked receipt
        if (t.originPivot && t.handoff && f.template === 'build' && t.request && floors.floorOf(folder, t.request)?.id === f.id
            && research.get(t.originPivot.request)?.pivotTransfer?.id === t.originPivot.id)
          startupChecks.set(t.originPivot.request, deliverAppliedSupplement(folder,t)
            .then(done => { if (!done) { markUnchecked(t); returnHandoff(folder,t); } })
            .catch(() => { markUnchecked(t); returnHandoff(folder,t); }));
        else if (t.originPivot && t.handoff) {
          returnHandoff(folder,t);
          if (f.template === 'build' && t.request && !t.verified) startupChecks.set(t.originPivot.request, correctPlanned(folder,t).catch(() => {}));
        }
        if (f.template === 'build' && t.originPivot && t.request && !t.preparing && !t.handoff && floors.floorOf(folder, t.request)?.id === f.id &&
            research.get(t.originPivot.request)?.pivotTransfer?.id === t.originPivot.id)
          deliverAppliedSupplement(folder,t).catch(e => notify(folder,'开发补单等待交接',e.message));
      }
      for (const t of f.declinedPivots || []) cancelHandoff(folder,t.originPivot);
      // A research floor whose offices all finished but that never handed over (stuck before deliveries were recorded, or the app
      // closed mid-synthesis): the board offers 「重做综合」, which writes it from what was delivered, without new experiments.
      if (f.template === 'research' && f.requests.length > 1 && f.state !== 'done' && !f.synthesisPending) {
        backfillRooms(f);
        if (f.requests.every(id => f.deliveries?.[id])) { f.synthesisPending = 'unfinished'; floors.save(); }
      }
    }
  }
  // Move a request to another floor (undo the automatic choice): a research request moved off a research floor keeps its state,
  // which is simply no longer shown.
  handle('floors:move', guard(async (request, floor) => {
    const p = project(), dest = floors.floor(p.folder, id(floor));
    checkFloor(p.folder,dest.id);
    const item = await backend().request('request.get', { folder: p.folder, request: id(request) });
    const source = floors.floorOf(p.folder, request);
    if (isDocument(source?.template) && source.template !== dest.template) await documents.pause(request);
    if (source?.template === 'research' && dest.template !== 'research') await research.pause(request);
    // a 递单 this office took on its old floor goes back to that floor to be handed out again (another office there, or new work);
    // released before the move is saved, so both are written together
    const released = releaseTickets(p.folder, request, dest.id);
    floors.assign(p.folder, dest.id, request, { requestIds: await requestIds(p.folder) });
    if (source?.template === 'survey' && dest.template !== 'survey') member.abandon(p.folder, request);
    for (const t of released) tickets.execute(p.folder, t).catch(e => notify(p.folder, '递单等待重新分派', e.message));
    const f = dest;
    if (isDocument(f.template)) {
      documents.create(p.folder, request, f.template, item.text, undefined, lookupFor(p.folder, request));
      documents.start(request);
    } else if (f.template === 'research') {
      const state = research.create(request, p.folder, item.text);
      if (state.pivotTransfer) for (const level of floors.data.projects[p.folder].floors) {
        const receipt = level.followups?.find(t => t.originPivot?.request === request && t.originPivot.id === state.pivotTransfer.id);
        if (receipt?.handoff) returnHandoff(p.folder,receipt);
        const cancelled = level.declinedPivots?.find(t => t.originPivot.request === request && t.originPivot.id === state.pivotTransfer.id);
        if (cancelled) cancelHandoff(p.folder,cancelled.originPivot);
      }
    }
    send('floors:changed', { folder: p.folder });
    return { floor: f.id, template: f.template };
  }));

  // A request moved to another floor retains its old ledger. Only the floor that
  // currently owns it can restore it. Supplement receipts above are reconciled first.
  const restoring = [];
  for (const [folder, project] of Object.entries(floors.data.projects)) {
    const projectAvailable = fs.existsSync(folder);
    for (const f of project.floors) {
      for (const request of f.requests) {
        if (f.template === 'research') {
          const jointRunning = f.joint?.status === 'running' && f.joint.rooms?.includes(request);
          restoring.push(Promise.resolve(startupChecks.get(request)).catch(() => {})
            .then(() => { research.restore(folder, request, { jointRunning, projectAvailable }).catch(error => notify(folder, '研究层等待恢复', error.message)); }));
        } else if (isDocument(f.template)) {
          documents.restore(folder, request, f.template)
            .catch(() => notify(folder, '报告等待恢复', '「' + f.name + '」的一份文稿暂时读不到，请核对本地记录'));
        }
      }
    }
  }
  // After main.js stored a new request: put it on its floor. Returns {floor, template, auto}.
  // kind: the kind of floor the coordinator's AI judged it needs ('build' | 'survey' | 'research' | 'writing', request-split.js);
  // it wins over the keywords, and a building without that floor gets one. null = the keywords decide, as before.
  async function placed(folder, item, floorId, words = item.text, kind = null) {
    kind = requestSplit.normalizeKind(kind);
    // The virtual ground floor already contains every unassigned build request.
    if (floorId === 'f-default') {
      await prepareTaste(folder, item, null, words);
      return { floor: floorId, template: 'build', auto: false };
    }
    const ids = await requestIds(folder);
    let floor = null, auto = false, added = null;
    if (floorId) floor = floors.floor(folder, id(floorId));
    else if (kind && kind !== 'build') { ({ floor, added } = floorOfKind(folder, ids, item, kind)); auto = true; }
    else if (floors.data.projects[folder]?.topic) floor = floors.data.projects[folder].floors.find(f=>f.state==='active');
    // kind 'build': the AI judged it plain building work, so it stays on the build floor whatever the words say (below is skipped)
    // Said in the building rather than inside a floor: a survey or writing ask goes to that floor when the building has one; a
    // building with no build floor (调研层 → 研究层 → 写作层) keeps it on its own floors, never on a build floor made up for it, where
    // it would be planned as code (2026-11-28: a survey ask was written and checked as code, all by Claude).
    if (!floor && !floorId && !kind) {
      floor = floorForWords(floors.data.projects[folder]?.floors || [], item.text);
      if (floor) auto = true;
    }
    // The building grows a floor by itself when the ask needs another way of working than any floor here offers (2026-12-02, user:
    // whether to add a floor is the model's call, and the test is whether that floor serves the ask better). Each floor works its own
    // way: 调研层 reads sources and ends in a conclusion with references, 研究层 runs experiments against numbers (astra decides
    // the direction), 写作层 writes chapters from the evidence, 运营层 repeats on a schedule (that one is set up by its own words, not grown from an ask). An ask of that kind done on a build
    // floor would be planned and checked as code, so it gets its own floor; the reply says why in one sentence and it can be undone.
    if (!floor && !floorId && !kind) {
      const need = neededFloor(item.text);
      if (need) {
        ({ floor, added } = floorOfKind(folder, ids, item, need.template));
        auto = true;
      }
    }
    if (!floor) {
      await prepareTaste(folder, item, null, words);
      return { floor: null, template: 'build', auto: false };
    }
    floors.assign(folder, floor.id, item.id, { requestIds: ids.filter(r => r !== item.id) });
    await startFloor(folder, floor, item, words);
    send('floors:changed', { folder });
    return { floor: floor.id, template: floor.template, auto, ...(added ? { added: { why: added.why, name: floor.name } } : {}) };
  }

  // This building's floor of one kind (the active one first, never a finished one); none yet: one is added, and added says why.
  function floorOfKind(folder, ids, item, template) {
    const all = floors.list(folder, ids).filter(f => f.template === template && f.state !== 'done' && !f.virtual);
    const have = all.find(f => f.state === 'active') || all[0];
    if (have) return { floor: floors.floor(folder, have.id), added: null };
    const goal = String(item.text).slice(0, 120);
    const [made] = floors.add(folder, [{ template, goal }], { requestIds: ids.filter(r => r !== item.id) });
    return { floor: floors.floor(folder, made), added: { template, why: requestSplit.WHY[template] } };
  }

  async function startFloor(folder, floor, item, words = item.text) {
    await takeover.preview(folder);
    await prepareTaste(folder, item, floor, words);
    if (isDocument(floor.template)) {
      documents.create(folder, item.id, floor.template, item.text, floor.paper, lookupFor(folder, item.id));
      documents.start(item.id);
    }
    if (floor.template === 'research') {
      const state = research.create(item.id, folder, item.text);
      takeover.importResearch(takeover.get(folder),state);
      const stairs = !floor.early && floors.stairs(folder, floor.id);
      if (stairs && !state.stairs?.includes(stairs)) state.stairs=(state.stairs||'')+'\n下面几层交上来的：\n'+stairs;
      research.save(state);
      if (who().maker) research.start(item.id);   // the roadmap is drafted at once; nothing runs on a machine before the user confirms
    }
  }

  for (const [folder, p] of Object.entries(floors.data.projects)) {
    if (p.topic && !asleep.has(folder) && fs.existsSync(folder)) topics.resume(folder).then(() => early.restore(folder)).catch(err => notify(folder, '研究课题等待恢复', err.message));
  }
  function wakeProject(folder) {
    if (!asleep.delete(folder)) return;
    const p = floors.data.projects[folder];
    if (p?.topic && fs.existsSync(folder)) topics.resume(folder).then(() => early.restore(folder)).catch(err => notify(folder, '研究课题等待恢复', err.message));
    for (const t of p?.tickets || []) if (t.status === 'asked' && !t.needsUser && !t.decision) tickets.prepare(folder, t, floors.floor(folder, t.to)).catch(() => {});
  }
  const briefRoot = path.join(dataDir, 'briefs');
  // A survey or writing floor's report: what it says, how far it is, and what can be done with it. The computer passes the open
  // project; the phone names its project (and may only look, retry, supply a line, or rewrite one chapter: see 'floor-document').
  const documentActivity = new Set();
  // The person started this request again with a button (held-work.js).
  const goAhead = request => { heldWork?.release(request); };
  const STARTS = new Set(['start', 'configure', 'supply', 'revise-section', 'correct-evidence', 'confirm-evidence', 'paper-mock-review', 'paper-left', 'plan-rebuttal',
    'rebuttal-route', 'rebuttal-revise', 'member-skip', 'member-retry']);
  async function documentAction(p, request, action, input) {
    if (STARTS.has(action)) goAhead(request);
    const operations = require('./document-operations').documentOperations;
    if (!Object.hasOwn(operations, action)) return performDocumentAction(p, request, action, input);
    const activity = { folder: p.folder, request, step: action, startedAt: Date.now() };
    documentActivity.add(activity);
    send('floors:changed', { folder: p.folder, request });
    try { return await performDocumentAction(p, request, action, input); }
    finally { documentActivity.delete(activity); send('floors:changed', { folder: p.folder, request }); }
  }
  // What the manuscript view needs and nothing more: chapters with their text, the reviewer's note, the sentences the proof check
  // wants a person to read, and what the user asked to change.
  function peekDocument(d) {
    if (!d) return null;
    const cut = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const flagged = c => (c.proof?.results || []).filter(r => r.text && r.decision !== 'ALLOW').slice(0, 8)
      .map(r => ({ text: cut(r.text, 400), decision: r.decision, reason: cut(r.reason, 200) }));
    return {
      template: d.template, goal: cut(d.goal, 400), status: d.status, step: d.step, error: cut(d.error, 300), feedback: cut(d.feedback, 1200),
      title: d.paper ? cut(d.paper.title || '', 200) : cut(d.draft?.title, 200),
      index: d.paper ? d.paper.index : null,
      sections: d.paper ? (d.paper.sections || []).map((c, i) => ({ index: i, title: cut(c.title, 120), body: cut(c.body, 40000),
        review: cut(c.review, 1200), reviewPass: c.reviewPass ?? null, feedback: cut(c.feedback, 1200), flagged: flagged(c),
        author: typeof c.author === 'string' ? c.author : null })) : null,
      document: d.paper ? null : cut(d.draft?.document, 40000),
      reviews: (d.reviewHistory || []).slice(-3).map(r => ({ note: cut(r.note, 1200), at: r.at })),
    };
  }
  async function performDocumentAction(p, request, action, input) {
    const f = floors.floorOf(p.folder, id(request));
    if (action === 'export-brief') {
      if (!f || (f.template !== 'research' && !isDocument(f.template))) throw new Error('这里没有可以导出的进展记录');
      const state = f.template === 'research' ? research.view(request) : null;
      const room = floors.room(p.folder, f.id) || [];
      const surveyFloor = room.find(item => item.template === 'survey' && item.package);
      const docState = isDocument(f.template) ? documents.get(request) : null;
      const out = writeProgressBrief(briefRoot, request, {
        projectName: path.basename(p.folder) || p.folder,
        floorName: f.name,
        goal: state?.goal || docState?.goal || f.goal,
        state,
        survey: surveyFloor?.package || (docState?.template === 'survey' ? docState.draft : null),
        cycles: state?.cycles || [],
        best: state?.best ?? null,
      });
      await openArtifact(out.file);
      return { ok: true, brief: { name: out.name } };
    }
    if (!f || !isDocument(f.template)) throw new Error('这里没有这份报告');
    // (2026-12-12) the writing floor's manuscript drawn in the project's main area: read only, never creates the document
    if (action === 'peek') return peekDocument(documents.get(request));
    if (f.seed===request && !f.dispatched && f.state==='shell') {
      if (action==='view') return {goal:f.goal,status:'queued',step:'queued'};
      throw new Error('下层交付后再开工');
    }
    if (!documents.get(request)) {
      const item = await backend().request('request.get', { folder: p.folder, request });
      documents.create(p.folder, request, f.template, item.text, undefined, lookupFor(p.folder, request));
    }
    let exportedZip = null, exportedReproZip = null;
    const artifacts = {};
    if (['pdf', 'files', 'export-docx', 'export-bibtex', 'export-overleaf', 'export-zip', 'export-repro-zip', 'sync', 'retry-pdf'].includes(action)) {
      const current = documents.get(request)?.paper;
      if (current?.anonymous && current.bundle && current.bundle.anonymousVersion !== 2)
        throw new Error('这份旧版匿名稿需要重新核对身份。请在论文模板旁填好要隐去的姓名和机构，再点「切换模板重编」。');
    }
    if (['member-import', 'member-retry', 'member-skip'].includes(action)) {
      const state = documents.get(request);
      if (state?.folder !== p.folder || state.template !== 'survey' ||
          state.deep?.status !== 'waiting' || state.deep.by !== 'gemini-member') {
        throw Object.assign(new Error('这份调研当前没有等 Gemini 报告'), { status: 409 });
      }
      if (action === 'member-skip') member.skip(p.folder, request);
      else if (state.deep.memberState === 'running') throw new Error('Gemini 正在后台研究，完成后会自动交回报告');
      else if (action === 'member-retry') await member.retry(p.folder, request);
      else {
        if (!memberClipboard) throw new Error('请在电脑上导入报告');
        documents.acceptMemberReport(p.folder, request, memberClipboard.readText(), { jobId: state.deep.job });
        member.abandon(p.folder, request);
      }
    } else if (['checklist-evaluate','checklist-update','checklist-export','highlights-update','authorship-update','figure-columns'].includes(action)) {
      const s=documents._document(p.folder,request);
      if(!s.paper || documents.running(request))throw Error('请在论文暂停时填写出版材料');
      const engine=require('./checklist-engine'),suite=require('./paper-compliance');
      if(action.startsWith('checklist-')){
        const key=input?.checklistId;engine.definition(key);
        s.paper.reportingEvidence=reportingContext(p.folder,request);
        paperWork.refreshDisclosure(documents,s);
        if(action==='checklist-update')engine.updateChecklistItem(s,key,input.itemId,input);
        else if(action==='checklist-evaluate'){
          if(input.selected===false){if(s.paper.reporting)delete s.paper.reporting[key];}
          else ((s.paper.reporting??={})[key]??={});
        } else {await writeDesignExport(request,engine.exportChecklist(s,key));}
      } else if(action==='authorship-update')s.paper.authorship=suite.validateAuthorship(input.authors).authors;
      else if(action==='figure-columns') {
        require('./paper-figures').venueCanvas(s.paper.format,input.cols);s.paper.figureColumns=input.cols;
      } else {const h=suite.validateHighlights(input);if(!h.ok)throw Error(h.warnings.join('。'));s.paper.highlights={publisher:h.publisher,items:h.items};}
      s.paper.preflight=paper.preflightManuscript(s);
      documents.save(s);
    } else if (action === 'ai-disclosure-update' || action === 'figure-meta-update') {
      documents.updateDisclosure(p.folder, request, action, input || {});
    } else if (['configure', 'revise-section', 'correct-evidence', 'confirm-evidence'].includes(action)) {
      documents.editPaper(p.folder, request, action, input || {});
    } else if (['journal-audit', 'cover-letter', 'rebuttal-diff', 'rejection-triage', 'galley-checklist'].includes(action)) {
      const submission = require('./paper-submission');
      let state = documents._document(p.folder, request);
      if (!state.paper || documents.running(request)) throw Error('请在分章论文暂停时更新投稿资料');
      const draft = (state.paper.submission ??= {});
      const data = input || {};
      let files;
      if (action === 'journal-audit') {
        const previous = JSON.stringify(draft);
        const preprint = submission.checkPreprintConflicts(data.preprint || draft.preprint);
        if (data.venueId) submission.venue(data.venueId);
        const journals = await submission.auditJournals(data.candidates, {
          registry: academic, stage: data.stage, previous: draft.journals || [],
        });
        // The lookup may outlive a paper edit or a second audit. Re-read before writing the result.
        state = documents._document(p.folder, request);
        if (documents.running(request) || JSON.stringify(state.paper.submission || {}) !== previous)
          throw Error('投稿资料已更新，请重试本次核查');
        state.paper.submission = { ...draft, venueId: data.venueId || draft.venueId, preprint, journals };
      } else if (action === 'cover-letter') {
        paperWork.refreshDisclosure(documents, state);
        const letter = submission.coverLetter(state, data, reportingContext(p.folder, request));
        Object.assign(draft, { coverLetter: letter, coverInput: data, venueId: letter.venueId });
        if (data.preprint) draft.preprint = submission.checkPreprintConflicts(data.preprint);
        if (data.export === true) files = new Map([['cover-letter-' + letter.language + '.md', letter.text]]);
      } else if (action === 'rebuttal-diff') {
        const letter = require('./paper-rebuttal').buildNobleResponseLetter(state);
        files = new Map([['response-letter.md', letter.text], ['marked-diff.md', letter.markedDiff]]);
        if (letter.conflictCoverLetter) files.set('revision-cover-letter.md', letter.conflictCoverLetter);
      } else if (action === 'rejection-triage') {
        draft.rejection = submission.triageRejection(data);
      } else {
        draft.galley = submission.postAcceptanceChecklist(data, draft.galley);
      }
      documents.save(state);
      if (files) {
        const scrub = academic.scrubber({ forExport: true });
        await writeDesignExport(request, new Map([...files].map(([name, text]) => [name, scrub(text)])));
      }
    } else if (action === 'paper-mock-review') {
      await reviewPaper(p.folder, request, { force: true });
    } else if (action === 'paper-left') {
      await decideLeft(p.folder, request, input?.revise === true);
    } else if (action === 'plan-rebuttal') {
      documents.planRebuttal(p.folder, request, input?.text || '', {
        venueId: input?.venueId || documents.get(request)?.paper?.submission?.venueId,
        reviewers: input?.reviewers,
      });
      await routeRebuttal(p.folder, request);
    } else if (action === 'rebuttal-status') {
      documents.updateRebuttalItem(p.folder, request, input?.id, { status: input?.status, response: input?.response });
    } else if (action === 'rebuttal-response') {
      const { tickets: _tickets, sentActions: _sentActions, ...response } = input || {};
      documents.updateRebuttalItem(p.folder, request, input?.id, response);
    } else if (action === 'rebuttal-letter') {
      documents.rebuttalLetter(p.folder, request);
    } else if (action === 'rebuttal-route') {
      await routeRebuttal(p.folder, request);
    } else if (action === 'rebuttal-revise') {
      const s = documents.get(request);
      const item = require('./paper-rebuttal').allItems(s).find(x => x.id === input?.id);
      if (!item) throw new Error('找不到这条审稿意见');
      documents.editPaper(p.folder, request, 'revise-section', {
        index: Number(input?.index), note: ('回应审稿意见 ' + item.id + '：' + item.comment).slice(0, 1200),
      });
      documents.updateRebuttalItem(p.folder, request, item.id, { status: 'in_progress' });
    } else if (action === 'supply') {
      documents.supply(p.folder, request, input || {});
    } else if (action === 'reformat' || action === 'retry-pdf') {
      const options = action === 'reformat' ? {
        format: input?.format,
        ...(typeof input?.anonymous === 'boolean' ? { anonymous: input.anonymous, authorNames: input.authorNames, institutions: input.institutions } : {}),
        ...(typeof input?.includeManifest === 'boolean' ? { includeManifest: input.includeManifest } : {}),
      } : {};
      const state = await documents.rebuildPaper(p.folder, request, options);
      if (action === 'reformat' && vaultOf(p.folder)) await syncDelivery(state, true);
    } else if (action === 'export-bibtex' && f.template === 'survey') {
      const s = documents.get(request);
      if (s?.folder !== p.folder || s.template !== 'survey' || !/^[\w-]{1,80}$/.test(request)) throw Error('调研文稿不属于当前项目');
      const snapshot = path.join(dataDir, 'documents', request + '-调研快照.json');
      if (s.field?.snapshotFile !== snapshot || !fs.existsSync(snapshot)) throw Error('请先完成文献检索，生成调研快照');
      const { papers } = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
      const { cleanRecord, writeExport } = require('./research-design-export');
      const rows = cleanRecord(academic.scrubber({ forExport: true })(papers), { extraSensitive: [s.folder] });
      const bib = require('./bibtex').serializeBibtex(rows);
      const name = 'zotero.bib';
      const dir = writeExport(designExports, request, new Map([[name, bib]]));
      artifacts.exportedBibtex = name;
      await openArtifact(dir);
    } else if (['export-docx', 'export-overleaf', 'export-bibtex'].includes(action)) {
      const s = documents.get(request);
      if (s?.folder !== p.folder || !s.paper || s.status !== 'done' || documents.running(request))
        throw Error('请等当前项目的论文完成复核后再导出');
      paperWork.refreshDisclosure(documents, s);
      const [key, run] = {
        'export-docx': ['exportedDocx', require('./paper-docx').exportDocx],
        'export-overleaf': ['exportedOverleaf', require('./paper-overleaf').exportOverleaf],
        'export-bibtex': ['exportedBibtex', require('./paper-export').exportBibtex],
      }[action];
      const output = await run(paperRoot, s);
      artifacts[key] = output.name;
      await openArtifact(action === 'export-bibtex' ? path.dirname(output.file) : output.file);
    } else if (action === 'export-zip') {
      const s = documents.get(request);
      paperWork.refreshDisclosure(documents, s);
      const zip = paper.exportZip(paperRoot, s);
      exportedZip = zip.name;
      await openArtifact(zip.file);
    } else if (action === 'export-repro-zip') {
      const s = documents.get(request), rooms = [];
      paperWork.refreshDisclosure(documents, s);
      const many = new Set(paper.researchRequests(floors, p.folder, f.id)).size > 1;
      for (const item of floors.room(p.folder, f.id).filter(item => item.template === 'research')) {
        for (const req of floors.floor(p.folder, item.floor).requests) {
          const state = research.get(req), snapshot = research.reproSnapshot(req);
          if (state || snapshot) rooms.push({ request: req, state, snapshot, evidenceName: paper.experimentName(item.name, state?.goal ?? snapshot?.goal ?? '', many),
            winnerRound: !snapshot && !state.handoff ? bestResearchRound(state)?.n : undefined });
        }
      }
      const zip = await paperRepro.exportReproZip(paperRoot, s, rooms, { anonymous: Boolean(s.paper?.anonymous),
        evidence: Array.isArray(s.paper?.evidence?.experiments) ? s.paper.evidence : paper.evidence(floors, p.folder, f.id, research) });
      exportedReproZip = zip.name;
      await openArtifact(zip.file);
    }
    else if (action === 'pdf' || action === 'files') {
      const s=documents.get(request), bundle=s.paper?.bundle;
      if (!bundle || (action==='pdf'&&!bundle.pdf)) throw new Error('这份论文还没有可用的文件');
      paperWork.refreshDisclosure(documents, s);
      paper.checkStoredBundle(paperRoot, s);
      await openArtifact(path.join(paperRoot,request,bundle.revision,...(action==='pdf'?['main.pdf']:[])));
    } else if (action === 'start') documents.start(request);
    else if (action === 'sync') {
      const s = documents.get(request);
      if (!s.handoff) throw new Error('这份报告还没有定稿');
      if (!vaultOf(p.folder) && !(await chooseVault(p.folder))) return s;
      if (!s.paper) await syncDocument(s, { explicit: true });
      else paperWork.refreshDisclosure(documents, s);
      await syncDelivery(s,true); documents.save(s);
    } else if (action !== 'view') throw new Error('操作不对');
    const waitingTickets = tickets.all(p.folder)
      .filter(t => t.source === request && ['asked', 'accepted', 'running'].includes(t.status))
      .map(t => ({ ...require('./floor-tickets').publicTicket(t), to: t.to, toName: t.from === t.to ? '' : floors.floor(p.folder, t.to)?.name || '' }));
    const currentDoc = documents.get(request);
    if (currentDoc?.paper) {
      paperWork.refreshDisclosure(documents, currentDoc);
      const reporting=require('./checklist-engine'),suite=require('./paper-compliance');
      currentDoc.reportingOptions={guides:reporting.listChecklists(),roles:suite.CREDIT_ROLES,icmje:suite.ICMJE,
        reports:Object.keys(currentDoc.paper.reporting||{}).map(id=>reporting.evaluateChecklist(currentDoc,id))};
      const submission = require('./paper-submission');
      currentDoc.submissionOptions = {
        venues: require('./research-mock-review').venues.map(v => [v.id, v.name]),
        // A paper with no named venue opens on the same track its own review used, not the first venue on the list.
        defaultVenue: require('./paper-mock-review').venueFor(currentDoc),
        notice: submission.policyNotice, flags: submission.flags, diligence: submission.diligence,
        appealKinds: submission.appealKinds, proofItems: submission.proofItems, redLine: submission.redLine,
        hunks: currentDoc.paper.rebuttal ? require('./paper-rebuttal').changes(currentDoc)
          .map(({ index, sectionIndex, beforeStart, afterStart }) => ({ index, sectionIndex, beforeStart, afterStart })) : [],
      };
      currentDoc.disclosureOptions = { venues: disclosure.catalog.venues.map(v => [v.id, v.name]), categories: disclosure.labels };
    }
    if (currentDoc?.template === 'survey') {   // what its page lists can be opened from there
      const field = currentDoc.field || currentDoc.fieldStopped || {};
      require('./ai-web-search').offer([...(field.searchTeam || []).flatMap(t => (t.leads || []).map(l => l.url)), ...(currentDoc.prismaScreening || []).map(n => n.source),
        ...(field.reading || []).map(n => n.link), ...(field.repos || []).map(r => r.link)]);
    }
    return { ...currentDoc, ...artifacts, vault: Boolean(vaultOf(p.folder)), waitingTickets, ...(exportedZip ? { exportedZip } : {}),
      ...(exportedReproZip ? { exportedReproZip } : {}) };
  }
  // 并行过程卡的「先放下」：one web search of a survey ends, the others go on (the computer's card and the phone's)
  function dropLane(folder, request, lane) {
    const stop = laneDrops.get(id(request) + ' ' + String(lane).replace(/^ai:/, ''));
    if (!stop || documents.get(request)?.folder !== folder) throw new Error('这一路已经停了');
    stop.abort();
  }
  handle('floors:drop-lane', guard((request, lane) => dropLane(project().folder, request, lane)));
  handle('floors:document', guard((request, action, input) => documentAction(project(), request, action, input)));
  handle('floors:import-material', guard(async (input = {}) => {
    const folder = input.project === undefined ? project().folder : folderForProject?.(input.project);
    if (!folder) throw Error('找不到接收这份资料的项目');
    const chosenPath = await pickMaterial?.(folder, input.bibtex === true);
    if (!chosenPath) return { canceled: true };
    let count;
    if (input.bibtex === true) {
      const stat = fs.lstatSync(chosenPath);
      if (!/\.bib$/i.test(chosenPath) || !stat.isFile() || stat.size > require('./bibtex').MAX_BYTES)
        throw Error('请选择不超过 2 MiB 的 .bib 文件');
      count = require('./survey-sources').parseSeedBibtex(fs.readFileSync(chosenPath, 'utf8')).length;
      if (!count) throw Error('未找到带标题的 BibTeX 文献');
    }
    const saved = require('./floor-materials').importMaterial(folder, chosenPath);
    send('floors:changed', { folder });
    // a PDF nobody can read is said at once, not found out when the floor has nothing to go on
    let note = '';
    if (/\.pdf$/i.test(saved.name)) {
      const { pdfText, UNREAD } = require('./public-document');
      const why = await pdfText(fs.readFileSync(path.join(folder, ...saved.relPath.split('/')))).then(text => (text ? '' : 'scan'), error => error.unread || 'broken');
      if (why) note = '「' + saved.name + '」' + UNREAD[why] + (why === 'tool' ? '' : '。换一份能选中文字的，或把要点写在说明里');
    }
    return { canceled: false, ...saved, ...(count ? { count } : {}), ...(note ? { note } : {}) };
  }));
  const req = request => { id(request); return request; };
  function pivotRequest(folder, request) {
    if (floors.floorOf(folder, id(request))?.template !== 'research' || research.get(request)?.folder !== folder)
      throw Object.assign(new Error('这个项目里没有这条研究需求'), {status:404});
    return request;
  }
  async function researchPivot(folder, { request, pivot, approve }) {
    if (typeof approve !== 'boolean') throw Object.assign(new Error('请求格式不对'), {status:400});
    await research.decidePivot(pivotRequest(folder, request), id(pivot), approve);
    return {ok:true};
  }
  async function pivotReviewChoice(folder, { request, item, side }) {
    if (!['planner','critic'].includes(side)) throw Object.assign(new Error('请求格式不对'), {status:400});
    if(offices.reviewChoice(folder,request,item,side)) return {ok:true};
    const owner = pivotRequest(folder, request);
    if (!await research.decideRoadmapReview(owner, item, side)) await research.resolvePivotReview(owner, id(item), side);
    return {ok:true};
  }
  function reportingContext(folder,request) {
    return require('./checklist-engine').projectEvidence(documents.disclosureSources(folder,request),req=>research.reproSnapshot(req));
  }
  documents.reportingContext=reportingContext;

  const designExports=path.join(dataDir,'research-exports');
  const writeDesignExport=async(request,files,options)=>{
    const dir=require('./research-design-export').writeExport(designExports,request,files,options);
    await openArtifact(dir);
    return {files:[...files.keys()]};
  };
  handle('research:mock-review',guard((request,venue)=>research.runMockReview(pivotRequest(project().folder,request),venue)));
  handle('research:design-update',guard((request,input)=>research.designAudit(pivotRequest(project().folder,request),input)));
  handle('research:power-calc',guard((request,input)=>research.designAudit(pivotRequest(project().folder,request),{power:input})));
  handle('research:export-prereg',guard(async(request,opts={})=>{
    const owner=pivotRequest(project().folder,request);
    const anonymous = opts.anonymous === true;
    return writeDesignExport(owner,research.exportPreregistration(owner,{anonymous,extraSensitive:opts.extraSensitive,scrub:academic.scrubber({forExport:true})}),{readOnly:anonymous});
  }));
  // The same two exports for the 「/export prisma」「/export prereg」 commands (slash-actions.js), scrubbed and opened like the buttons.
  const exportPrisma=(folder,request)=>writeDesignExport(request,documents.exportPrismaSLog(folder,request,{scrub:academic.scrubber({forExport:true})}));
  const exportPrereg=(folder,request)=>{
    const owner=pivotRequest(folder,request);
    return writeDesignExport(owner,research.exportPreregistration(owner,{anonymous:false,scrub:academic.scrubber({forExport:true})}),{readOnly:false});
  };
  handle('survey:framing-options',guard(()=>{const {frameworks,finer,gaps}=require('./research-framing');return {frameworks,finer,gaps};}));
  handle('survey:framing-update',guard((request,input)=>documents.updateFraming(project().folder,req(request),academic.scrubber()(input))));
  handle('survey:export-prisma-s',guard(request=>writeDesignExport(req(request),documents.exportPrismaSLog(project().folder,request,{scrub:academic.scrubber({forExport:true})}))));
  handle('survey:verify-source',guard(async(request,{provider,kind,value})=>{
    const doc=documents.get(req(request));
    if(!doc || doc.folder!==project().folder || doc.template!=='survey') throw Error('找不到本项目调研文稿');
    if(kind==='issn') return academic.lookupIssn(provider,value);
    if(kind==='doi') return academic.lookupDoi(provider,value);
    if(kind==='retraction') return academic.retractionStatus(value);
    throw Error('未知的核验类型');
  }));
  handle('academic-keys:status',guard(()=>academic.listStatus()));
  handle('academic-keys:set',guard((id,key,options)=>academic.setKey(id,key,options)));
  handle('academic-keys:remove',guard((id,options)=>academic.removeKey(id,options)));
  handle('research:rate', guard((request, key, vote) => {
    const folder = project().folder;
    const state = research.peek(pivotRequest(folder, request));
    require('./research-feedback').rate(state, grades?.(), key, vote);
    return { ok: true };
  }));
  handle('research:view', guard(async request => research.view(req(request))));
  handle('research:figure-image', guard(async (request, id) => research.figureImage(req(request), id)));   // 一张样例图
  handle('research:confirm', guard(async (request, patch) => { goAhead(request); research.confirm(req(request), patch || {}); research.resume(request); return research.view(request); }));
  handle('research:ethics', guard(async (request, input) => { answerEthics(req(request), input || {}); return research.view(request); }));
  handle('research:start', guard(async request => { goAhead(request); research.goOn(req(request)); return research.view(request); }));
  handle('research:stop', guard(async request => { const st=research.get(req(request)); if(st) { stopSynthesis(st.folder,request); heldWork?.hold(request, { folder: st.folder, cancelTraining: true }); } research.stop(request); return research.view(request); }));
  handle('research:record', guard(async (request, input) => { research.record(req(request), input && typeof input === 'object' ? input : {}); goAhead(request); research.resume(request); return research.view(request); }));
  handle('research:choose', guard(async (request, pick) => { research.choose(req(request), pick); goAhead(request); research.resume(request); return research.view(request); }));
  handle('research:approve-run', guard(async (request, version, options = null) => {
    research.approveRun(req(request), version, options);
    if (!options?.cancelEnvelope) { goAhead(request); research.resume(request); }
    return research.view(request);
  }));
  handle('research:retry', guard(async (request, input = null) => { await research.retry(req(request), input); goAhead(request); research.resume(request); return research.view(request); }));
  handle('research:ablation-start', guard(async (request, opts) => {
    await research.startAblation(req(request), opts || {}); goAhead(request); research.resume(request); return research.view(request);
  }));
  handle('research:supply', guard(async (request, input = null) => { research.supply(req(request), input); return research.view(request); }));
  handle('research:end', guard(async request => { await research.end(req(request)); return research.view(request); }));

  const actions={
    'research-joint':(folder,input)=>offices.decide(folder,input),
    'stop-joint':(folder,input)=>offices.stop(folder,input),
    'redo-synthesis':(folder,input)=>redoSynthesis(folder,input),
    // the phone's report page: look, run the stuck step again, add a line of material (no files from a phone), rewrite one chapter
    'floor-document':async(folder,input)=>{
      if(!['view','start','supply','revise-section'].includes(input.action))throw Object.assign(new Error('这一步请在电脑上做'),{status:403});
      if(!isDocument(floors.floorOf(folder,id(input.request))?.template))throw Object.assign(new Error('这里没有这份报告'),{status:404});
      const d=documents.get(input.request);
      if (input.action !== 'view' && d?.deep?.by === 'gemini-member' && d.deep.status === 'waiting') {
        throw Object.assign(new Error('请在电脑上处理 Gemini 会员调研报告'), { status: 403 });
      }
      // 「重新试一次」 is offered only where the computer offers it: the step stopped on an error
      if(input.action==='start' && (!d?.error || ['setup','queued','done'].includes(d.status)))throw Object.assign(new Error('现在没有出错的步骤'),{status:409});
      const extra=input.action==='supply'?{note:String(input.input?.note||'')}:input.action==='revise-section'?{index:input.input?.index,note:String(input.input?.note||'')}:null;
      return documentAction({folder},input.request,input.action,extra);
    },
    'ticket-decide':(folder,input)=>tickets.decide(folder,input),
    // 领域现状 said 「换个角度」 or 「不值得做」 (or the critic disagreed): the person decides (documents.js answerField)
    // one card for several surveys on a floor (attention.js mergeFieldVerdicts): the answer goes to each of them that still asks
    'field-verdict':(folder,input)=>{
      const list=Array.isArray(input.requests)&&input.requests.length>1?input.requests.map(String).slice(0,20):null;
      for(const one of list||[input.request])goAhead(one);
      if(!list){documents.answerField(folder,input.request,input.go===true);return {ok:true};}
      return {ok:true,answered:documents.answerFields(folder,list,input.go===true).length};
    },
    'paper-left':async(folder,input)=>{ goAhead(input.request); await decideLeft(folder,id(input.request),input.go===true); return {ok:true}; },
    'fetch-model':(folder,input)=>{
      const s=research.get(pivotRequest(folder,input.request));
      if(!Number.isSafeInteger(input.round) || input.round<0)throw Error('轮次不对');
      if(!models.list(folder,s.request).some(m=>m.round===input.round)){
        const round=s.rounds.find(r=>r.n===input.round),best=require('./research').best(s)?.n;
        if(round?.step==='decided' && round.checkpoint && !s.rounds.some(later=>later.n>round.n && later.checkpoint===round.checkpoint && later.run?.job?.folder===round.run?.job?.folder))models.record(s,round,best);
      }
      return models.fetch(folder,s.request,input.round,{extra:true});
    },
    'machine-power':async(folder,input)=>{
      const m=machineStore.get(id(input.machine));if(!m || typeof input.on!=='boolean') throw Error('请求格式不对');
      if(!cloud.managed(m))throw Error('请在训练机网页上手动开关机');
      if(!input.on){await platform.off(m,true);return {ok:true};}
      const waiting=floors.data.projects[folder]?.floors.flatMap(f=>f.requests).map(r=>research.get(r)).filter(s=>s?.machine===m.id && s.ask?.kind==='paid') || [];
      if(m.power==='on' || m.power==='starting')return {ok:true,power:m.power};
      if(waiting.length!==1)throw Error('请选择要批准的那一轮训练');
      if(!input.version){const s=waiting[0];return {ok:false,requiresApproval:true,request:s.request,quote:research.view(s.request).quote};}
      research.approveRun(waiting[0].request,input.version);goAhead(waiting[0].request);research.resume(waiting[0].request);return {ok:true};
    }
  };
  handle('machines:slots',guard(async({machine,slots})=>{
    const m=machineStore.get(id(machine));if(!m || !Array.isArray(slots))throw Error('请检查训练机和槽位');
    return machineStore.setSlots(m.id,await machines.partitions(m,slots,confirmExternal));}));
  handle('machines:token',guard(async({machine,token})=>{
    const m=machineStore.get(id(machine));if(!cloud.managed(m))throw Error('请选择云平台实例');
    if(!await confirmExternal('允许把这台训练机的开发者令牌保存到系统钥匙串？',m.name))return {saved:false};
    credentials.set(cloud.slot(m),token);return {saved:true};}));
  handle('models:folder',guard(async(input={})=>{const dir=await pickFolder();if(dir){settings.setModelStore(dir,false,input.mode);drive.binding=null;}return settings.modelStore;}));
  handle('models:authorize',guard(async(input={})=>{
    if(input.clientId){
      if(typeof input.clientId!=='string' || !/^[\w-]{6,180}\.apps\.googleusercontent\.com$/.test(input.clientId))throw Error('请输入 Google 桌面应用的 OAuth 客户端 ID');
      if(input.clientSecret){
        if(!await confirmExternal('将 Google 桌面应用的 OAuth 凭据存入系统钥匙串？','只用来核对网盘里的模型文件。'))return {authorized:false};
        credentials.set('drive-client-secret',input.clientSecret);
      }
      settings.setDriveClient(input.clientId);drive.client=input.clientId;
    }
    const binding=await drive.authorize(settings.modelStore.folder,input.remoteFolderId);settings.setDriveBinding(binding);return {authorized:true};}));
  handle('machines:release-check',guard(async mid=>{
    const m=machineStore.get(id(mid));if(!m)throw Error('找不到训练机');
    const left=Object.values(floors.data.projects).flatMap(p=>p.models||[]).filter(r=>r.machine===mid && !r.path);
    machineStore.ledger.data(m).releasePending=true;machineStore.save();changed(project().folder);return {left:left.length,models:left.map(require('./model-files').view)};
  }));
  handle('machines:list', guard(async () => machineStore.list()));
  handle('machines:save', guard(async input => machineStore.put(input)));
  const removeMachine = async mid => { const m=machineStore.get(id(mid));
    if(m && (m.slots.some(s=>s.busy)||m.queue.length))throw Error('这台机器上还有实验在跑或排队');
    if(Object.values(floors.data.projects).some(p=>p.models?.some(r=>r.machine===mid && !r.path))){
      const d=machineStore.ledger.data(m);
      if(!d.releasePending || !await confirmExternal('仍要移除这台训练机的连接？','机器上还有未取回的模型。移除连接后需要重新添加才能取回。')){
        d.releasePending=true;machineStore.save();changed(project().folder);throw Error('请先查看这台机器上尚未取回的模型');}}
    if (cloud.managed(m)) credentials?.remove?.(cloud.slot(m));
    machineStore.remove(mid);return machineStore.list(); };
  handle('machines:remove', guard(removeMachine));
  handle('machines:check', guard(async (mid, request) => {
    const m = machineStore.get(id(mid));
    if (!m) throw new Error('找不到这台训练机');
    const ws = typeof request === 'string' ? Workspace.for(workRoot, request) : null;
    return machines.probe(m, ws && ws.exists() ? ws.files : null);
  }));

  async function deliverAppliedSupplement(folder, ticket) {
    const text = await appliedText(folder, ticket.request, ticket.note);
    if (!text) return false;
    ticket.handoff = text; ticket.verified = true;
    floors.save();
    returnHandoff(folder,ticket);
    return true;
  }
  // A development 补单 answered by an older version (its receipt may list drafts the reviewer sent back) that the research office
  // already took: the receipt is read again from the applied ledger, and the next round's plan, not begun yet, gets the checked one.
  async function correctPlanned(folder, ticket) {
    const fresh = await appliedText(folder, ticket.request, ticket.note).catch(() => null);
    const st0 = research.get(ticket.originPivot.request), r0 = st0?.rounds.at(-1);
    const planned = r0 && r0.step === 'decided' && st0.cycleStarts?.at(-1)?.pivot === ticket.originPivot.id && r0.next?.what?.startsWith('本次补单结论：');
    if (!fresh) {
      // not readable now: the plan not begun yet says, at its start, that its numbers are to be checked
      if (planned && !r0.next.what.includes(UNCHECKED)) { r0.next.what = '本次补单结论：' + UNCHECKED + r0.next.what.slice('本次补单结论：'.length); research.save(st0); }
      return;
    }
    const old = ticket.handoff;
    ticket.handoff = fresh; ticket.verified = true; floors.save();
    if (old === fresh) return;
    const st = research.get(ticket.originPivot.request), r = st?.rounds.at(-1);
    if (!r || r.step !== 'decided' || st.cycleStarts?.at(-1)?.pivot !== ticket.originPivot.id || !r.next?.what?.startsWith('本次补单结论：')) return;
    const what = '本次补单结论：' + fresh;
    if (st.roadmap?.notes) st.roadmap.notes = st.roadmap.notes.split(r.next.what).join(what);
    r.next.what = what;
    research.save(st);
  }
  async function buildApplied(folder, request) {
    const f = floors.floorOf(folder, request);
    if (!f || f.template==='build') {
      const record=experts.data.deliveries??={};
      if (!record[request] && experts.vault() && experts.residents(folder).length) {
        const delivery={folder, request};
        await syncDelivery(delivery);
        if (delivery.syncDecision) {record[request]=delivery.syncDecision;experts.save();}
      }
    }
    if (f?.template !== 'build' || f.state !== 'active') return;
    const ticket = pivotTicket(folder, request);
    if (ticket) await deliverAppliedSupplement(folder,ticket);
    if (!ticket && !floors.data.projects[folder]?.topic) return;
    const items = await backend().request('request.list', { folder, all: true });
    if (f.requests.every(id => items.find(r => r.id === id)?.work?.applied)) {
      const text = items.filter(r => f.requests.includes(r.id)).map(r => r.text).join('\n');
      // each ordinary 补单 on this floor keeps what its own applied work did, readable by its number
      for (const t of f.followups || []) if (t.request && f.requests.includes(t.request) && !t.delivered)
        t.delivered = await appliedText(folder, t.request, t.note) || undefined;
      await finishFloor(folder, f.id, { template: 'build', work: text }, text);
      send('floors:changed', { folder });
    }
  }
  async function confirmPaperEvidence(folder, request, identity) {
    const f = floors.floorOf(folder, id(request));
    if (!f || f.template !== 'writing') throw Object.assign(new Error('这个项目里没有这份论文'), { status: 404 });
    documents.editPaper(folder, request, 'confirm-evidence', { identity });
    return { ok: true };
  }
  function decideExpertDraft(draftId, keep) {
    if (typeof draftId !== 'string' || !experts.data.drafts?.[draftId]) {
      throw Object.assign(new Error('这位专家草稿已经处理过了'), { status: 404 });
    }
    experts.keep(draftId, Boolean(keep));
    send('floors:changed', {});
    return { ok: true };
  }
  function stopResearch(folder, request) {
    const f = floors.floorOf(folder, id(request));
    const state = research.get(request);
    if (!f || f.template !== 'research' || state?.folder !== folder) {
      throw Object.assign(new Error('这个项目里找不到这条研究实验'), { status: 404 });
    }
    stopSynthesis(folder, request);
    research.stop(request);
    return { ok: true };
  }
  function enrich(folder,f,view) {
    const more={...offices.view(f)};
    if(['survey','research','writing'].includes(f.template)) {
      more.tickets=tickets.view(folder,f);
      more.asks=asks.view(folder,f);
      const order=f.orders?.[f.runnerOrder] || Object.values(f.orders||{}).findLast(o=>o.status==='waiting');
      const runner=tickets.runner(folder,f);
      if(order?.runner)more.runner={...order.runner,status:order.status==='working'?'working':'waiting',task:order.steps?.[0]?.action||order.problem||null};
      else if(runner)more.runner=runner;
    }
    if(f.template==='research'){
      const month=new Date();month.setDate(1);month.setHours(0,0,0,0);
      const all=machineStore.list(),spending=all.map(m=>machineStore.ledger.totals(m,+month));
      more.rooms=view.rooms.map(r=>{
        const meta=f.roomMeta?.[r.id], costs=spending.reduce((v,m)=>v+(m.get(r.id)||0),0);
        let slot=null;for(const m of all){const s=m.slots.find(s=>s.busy?.request===r.id);if(s)slot={machine:m.id,slot:s.id};}
        const issues=models.rows(folder).filter(row=>row.request===r.id && !row.superseded && row.status==='failed');
        return {...r,...(meta?.direction?{direction:meta.direction}:{}),...(f.requests.length>1?{shared:meta?.shared||[],affects:meta?.affects||[],
          paused:f.joint?.status==='running' && f.joint.rooms.includes(r.id)?'joint':null,inbox:rooms.inbox(f,r.id).length}:{}),slot,spent:costs,
          ...(issues.length?{modelError:issues.at(-1).error}:{})};
      });
      const active=more.rooms.find(r=>r.slot);
      if(active && more.runner?.status==='idle'){more.runner.status='working';more.runner.task='在训练机上收集「'+(active.direction || active.text)+'」的结果';}
      const rows=models.rows(folder);
      more.releases=all.filter(m=>machineStore.ledger.data(m).releasePending).flatMap(m=>{
        const left=rows.filter(r=>r.machine===m.id && !r.path).length;
        return left?[{machine:m.id,left}]:[];});
    }
    return {...view,...more};
  }
  function researchNotebook(folder) {
    const project = floors.data.projects[folder];
    if (!project) return '';
    return project.floors.filter(f => f.template === 'survey').flatMap(f => f.requests.map(id => documents.get(id)))
      .filter(s => s && (s.field?.status === 'done' && s.field.method || s.framing))
      .map(s => [s.field?.method ? require('./research-method').surveyText(s.field.method) : '', s.framing ? JSON.stringify(s.framing) : ''].filter(Boolean).join('\n')).join('\n\n').slice(0, 14000)
      + project.floors.filter(f => f.horizon).map(f => require('./research-horizon').text(f.horizon)).join('\n').slice(0, 6000);
  }
  let maintaining=false;
  async function maintain(){
    if(maintaining)return;maintaining=true;
    try{
      for(const [folder,p] of Object.entries(floors.data.projects)) {
        if (projectRemoved(folder)) continue;
        if (fs.existsSync(folder)) for (const f of p.floors) if (f.routine?.enabled) recurring.run(folder,f).catch(()=>{});
        if (fs.existsSync(folder) && !projectArchived(folder) && !expertServices.offline?.()) {
          const owners = p.floors.filter(f => ['research', 'writing'].includes(f.template) && f.state === 'active').flatMap(f => f.requests)
            .filter(id => { const state = research.get(id) || documents.get(id); return state && state.status !== 'done'; });
          const progress = owners.map(id => {
            const state = research.get(id) || documents.get(id), round = state.rounds?.at(-1);
            return { id, goal: state.goal, status: state.status, step: state.step, round: round?.n,
              metrics: round?.data?.metrics, conclusion: round?.conclusion?.text, chapter: state.paper?.sections[state.paper.index]?.title };
          });
          for (const f of p.floors.filter(f => f.horizon && documents.get(f.horizon.request)?.field?.status === 'done'))
            void horizon.check(folder, f, owners, researchNotebook(folder) + '\n正在推进的办公室：' + JSON.stringify(progress).slice(0, 8000)).catch(error =>
              console.warn('新资料跟进暂停：' + require('./redaction').lessonText(error.message)));
        }
        for (const r of (p.models||[]).filter(m=>m.status==='uploading' || m.status==='saved' && !m.archived)) {
          if (r.path && !r.listed) await models.fetch(folder,r.request,r.round);
          else await models.verify(folder,r);
        }
        await tickets.retryDue(folder,expertServices.offline?.());
        await tickets.settleWaiting(folder);
        if(releaseTickets(folder).length) floors.save();   // a move interrupted before its 递单 were handed back
        for(const t of (p.tickets||[]).filter(t=>t.status==='accepted' || t.status==='running' && !t.work && !t.reopen)) await tickets.execute(folder,t);
      }
      await platform.tick();

    }finally{maintaining=false;}
  }
  function machineViews(){return machineStore.list().map(({id,name,platform,power,gpus,slots,queue})=>({id,name,platform,power,...(gpus?{gpus}:{}),slots,queue}));}
  const seriesOf = id => { const state = research.get(id); return state ? require('./research-report').mainSeries(state) : null; };
  return { restored: Promise.all(restoring), early, published: publishedOn, answerEthics, wakeProject, dropLane, seriesOf, relay, pickChapterJob, pickBranchJob, reviewPaper, routeRebuttal, documentAction, exportPrisma, exportPrereg, machineStore, machineRunner: machines, removeMachine, member, horizon, backstage: backstageOf, asks, documentActivity, machineViews,maintain,recurring,actions,platform,models, tickets,enrich,takeover, offices, floors, research, documents, machines, manager, experts, topics, reopen, researchPivot, pivotReviewChoice, confirmPaperEvidence, decideExpertDraft, stopResearch, checkFloor, placed, buildApplied, checkExpertUpdates: office.updates, busy: () => research.running() || documents.running(), looksLikeResearch };
}

module.exports = { register, looksLikeResearch, floorForWords, relayOrder, neededFloor, finalSummaries };
