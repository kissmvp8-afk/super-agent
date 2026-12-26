'use strict';

const { convene, selectCritic, canSubstitute } = require('./planning-review');
const { modelFor } = require('./providers');
const { curveLines } = require('./research');
const { lessonText } = require('./redaction');

// Only finished floors below this research request can receive a supplement.
function targetsFor(floors, state) {
  const source = floors.floorOf(state.folder, state.request);
  const all = floors.list(state.folder);
  const index = all.findIndex(f => f.id === source?.id);
  const targets = index < 0 ? [] : all.slice(0, index).filter(f =>
    !f.virtual && ['survey', 'writing', 'build', 'research'].includes(f.template) && (f.state === 'done' || f.followups?.length));
  targets.rooms = source?.requests?.filter(id=>id!==state.request) || [];
  return targets;
}

function checkVerdict(value, targets) {
  if (!value || !['tune','survey','floor','stop','room'].includes(value.kind)
      || ![value.question,value.reason].every(s => typeof s === 'string' && s.trim() && s.length <= 4000)) return false;
  if (value.kind === 'room') return value.floor === null && targets.rooms?.includes(value.room);
  if (value.kind === 'tune' || value.kind === 'stop') return value.floor === null;
  return targets.some(f => f.id === value.floor && (value.kind !== 'survey' || f.template === 'survey'));
}

function cleanVerdict(raw) {
  return { kind: raw.kind, floor: raw.floor, ...(raw.kind==='room'?{room:raw.room}:{}), question: lessonText(raw.question, Infinity), reason: lessonText(raw.reason, Infinity) };
}

// Opinions refer to the proposal the critic actually saw. Treat kind + floor as one decision.
const fields = { room:['room'], route: ['kind','floor'], question: ['question'], reason: ['reason'] };
const labels = { room:'目标办公室', route:'下一步和楼层', question:'要补充的问题', reason:'研究理由' };
function changes(before, after) {
  const patch = {};
  for (const [group,keys] of Object.entries(fields)) {
    if (keys.some(k => before[k] !== after[k])) {
      patch[group] = { from: keys.map(k => before[k]??null), to: keys.map(k => after[k]??null) };
    }
  }
  return patch;
}
function applyChanges(current, patch, targets) {
  const next = {...current};
  for (const [group,change] of Object.entries(patch)) {
    const keys = fields[group];
    if (!Object.hasOwn(fields,group) || !Array.isArray(change?.from) || !Array.isArray(change?.to) ||
        change.from.length !== keys.length || change.to.length !== keys.length) throw new Error('会审记录不完整');
    if (!keys.every((k,i) => (current[k]??null) === change.from[i]) && !keys.every((k,i) => (current[k]??null) === change.to[i])) {
      throw Object.assign(new Error('两条意见对「' + labels[group] + '」的改法冲突，不能覆盖前一个选择'), {code:'PIVOT_CONFLICT'});
    }
    keys.forEach((k,i) => { if(k==='room' && change.to[i]===null)delete next.room;else next[k] = change.to[i]; });
  }
  if (!checkVerdict(next,targets)) throw new Error('合在一起的研究方向不可执行，请保留原选择');
  return next;
}

async function judgePivot({ state, pivot, signal, floors, experts, settings, agents, reviewAvailable, critic, runAI, secretOf, cells, single }) {
  const available = reviewAvailable || (()=>true);
  const choose=exclude=>require('./research-roles').selectJob('research',{settings,agents,available,cells,exclude});
  let job=choose([]),planner=job.provider;
  const connected = agents([planner, ...(settings.critics || [])]).map(a => a.id);
  if (!planner || !connected.includes(planner)) throw new Error('请先连接负责规划的 AI，再判断研究方向');
  const eligible = connected.filter(available);
  const pick = available => selectCritic(planner, { preferred: settings.critics || [], available, fallback: critic });

  const targets = targetsFor(floors, state);
  const validate = v => checkVerdict(v, targets);
  const rounds = state.rounds.slice().reverse().map(r => ({
    n: r.n, plan: r.plan?.what, change: r.change?.summary, metrics: r.data?.metrics, curves: curveLines(r.data?.curves),
    conclusion: r.conclusion?.text, expertProblems: r.expertProblems, expertAdvice: r.expertAdvice,
    retrials: r.expertTrials?.map(t => ({ metrics: t.metrics, problems: t.problems })),
  }));
  const source = floors.floorOf(state.folder,state.request);
  const material = [
    '研究目标和门槛：' + JSON.stringify({goal:state.goal, thresholds:state.roadmap?.thresholds}),
    '规则发现：' + pivot.words,
    '同层其他办公室：'+JSON.stringify(targets.rooms),
    '可回的下层（必须使用这里的 id）：' + JSON.stringify(targets.map(({id, name, template}) => ({id, name, template}))),
    experts.prompt(state.folder, state.request, 'research', [source?.goal, state.goal].filter(Boolean).join(' ')),
    '下层已经交付的结论和出处：' + floors.stairs(state.folder, source?.id).slice(0, 6000),
    '各轮实验（从最近一轮起）：' + JSON.stringify(rounds),
  ].join('\n').slice(0, 32000);
  const run = async (provider, prompt) => {
    signal?.throwIfAborted();
    const result = await runAI(provider, prompt, { mode: 'plan', model: provider===planner ? job.model : modelFor(provider, 'hard'), signal,
      activity: { folder: state.folder, request: state.request, step: 'pivot', name: '会审研究方向' },
      purpose: '会审研究方向', secret: secretOf(provider) });
    signal?.throwIfAborted();
    return typeof result === 'string' ? result : result?.tail || result?.output || '';
  };
  const prompt = '你负责研究规划。根据下面的实验记录、专家要求和下层的结论，给出一个有依据的方向。'
    + '只建议，不执行。kind 只能选 tune(继续调参)、survey(回调研层)、floor(回其他下层)、room(转同层其他办公室，room 填其 id，floor 填 null)、stop(停下来重定目标)。'
    + '回头时 floor 必须填可回的目标楼层 id，否则填 null。question 写明下一轮调整、交给下层的具体问题或需要重新定的目标。'
    + 'reason 和 question 各用一句大白话。用以下两行包住 JSON：\n'
    + '<<<PIVOT_JSON\n{"kind":"tune","floor":null,"question":"…","reason":"…"}\nPIVOT_JSON>>>\n' + material;
  let draft,held=[];
  try{draft=await run(planner,prompt);}catch(e){if(!canSubstitute(e))throw e;
    held=[planner];job=choose(held);planner=job.provider;draft=await run(planner,prompt);}
  const panel=pick(eligible.filter(id=>!held.includes(id))) || {critic:planner,selfReview:true};
  if(panel.selfReview)single?.(state.folder);
  let proposal;
  const tagged = draft.match(/<<<PIVOT_JSON\s*([\s\S]*?)\s*PIVOT_JSON>>>/);
  try { proposal = JSON.parse(tagged ? tagged[1] : draft.trim()); }
  catch { throw new Error('规划没有给出完整的研究方向'); }
  if (!validate(proposal)) throw new Error('规划没有说清下一步，或写了无法接单的楼层');
  proposal = cleanVerdict(proposal);
  const result = await convene({ planner, ...panel, substitution:job.substitution, proposal, context: material, run, validate,
    arbitrate: ['easy', 'full'].includes(settings?.handsOff),
    apply(current, raw) {
      if (!validate(raw)) throw new Error('点评的研究方向或目标楼层不可用');
      return applyChanges(current, changes(proposal, cleanVerdict(raw)), targets);
    },
    projectAlternative: (_, raw) => cleanVerdict(raw),
    replacement: failed => {const seat=pick(eligible.filter(id=>id!==failed && !held.includes(id))); if(seat)return seat;
      single?.(state.folder);return {critic:planner,selfReview:true,standIn:true};} });
  return { verdict: cleanVerdict(result.proposal), review: result.review,
    amendments: Object.fromEntries(Object.entries(result.changes).map(([id, raw]) => [id, changes(proposal, cleanVerdict(raw))])) };
}

function applyPivotAmendment(floors, state, patch) {
  return applyChanges(state.pivot.verdict, patch, targetsFor(floors,state));
}

module.exports = { judgePivot, applyPivotAmendment };
