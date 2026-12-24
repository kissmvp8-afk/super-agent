'use strict';
// Talking to one floor directly (2026-11-29, the user: "少走一层省点token"). With a floor picked, what the user types goes to that
// floor, not through the project 总管: a plain new task with nothing open on the floor is written down at once (no AI); anything
// else is one run of the AI that has the say on this floor (research / survey: the research lead, astra by default; build /
// writing: the planner, Claude by default; research-roles.js), with only this floor in its prompt: its goal, what came up the
// stairs, its requests and where they stand, its step checklist and the last few lines said here. It answers, adds to one of this
// floor's open requests, or writes a new one on this floor. Its words stay in the floor's own conversation (floors.js say()), never
// in the 总管's.

const { COORD_START, COORD_END, parseCoordinatorOutput } = require('./coordinator');
const replyDraft = require('./reply-draft');
const { role } = require('./roles');

const leadKind = template => (template === 'research' || template === 'survey' ? 'research' : 'plan');

function floorPrompt({ projectName, floor, view, open, userMessage, roomLog = null, folder = null, level = null, standing = '', stopped = '' }) {
  // (9th CartPole run) floors.floor() has no level, so the prompt read 「（ 楼）」: the caller passes it, and with none nothing is said
  const at = Number.isInteger(level ?? floor.level) ? '（' + (level ?? floor.level) + ' 楼）' : '';
  const rooms = (view?.rooms || []).slice(-12).map(r => '- [' + r.id + '] ' + r.text.slice(0, 120) + '：' + (r.need?.words || r.words || ''));
  const stateWord = st => ({ done: '已完成', doing: '在做', wait: '等用户', stuck: '卡住', todo: '未开始' }[st] || st);
  const formatStep = s => {
    const head = s.name + '（' + (s.state === 'doing' && s.trouble?.quiet ? '刚才没做成，软件自己在重试：' + s.trouble.head : stateWord(s.state)) + '）';
    const active = ['doing', 'wait', 'stuck'].includes(s.state);
    const extra = [];
    if ((active || s.live?.basis) && s.live) {
      if (s.live.step) extra.push('当前子步：' + s.live.step);
      if (s.live.who) extra.push('负责：' + s.live.who);
      if (s.live.action && s.live.action !== s.live.step) extra.push('实时动作：' + s.live.action);
      if (s.live.basis) extra.push(s.live.basis);
      if (Array.isArray(s.live.trail) && s.live.trail.length) {
        const doneItems = s.live.trail.filter(t => t.state === 'done').map(t => t.label + (t.basis ? '（' + String(t.basis).slice(0, 60) + '）' : ''));
        const todoItems = s.live.trail.filter(t => t.state === 'todo').map(t => t.label);
        if (doneItems.length) extra.push('已完成子步：' + doneItems.join('；'));
        if (todoItems.length) extra.push('待判子步：' + todoItems.join('、'));
      }
    }
    if (active && Array.isArray(s.facts) && s.facts.length) {
      const shown = s.facts.filter(f => !['当前子步', '判断依据', '查证依据'].includes(f.k)).slice(0, 3);
      if (shown.length) extra.push(shown.map(f => f.k + '：' + (f.full || f.v)).join('；'));
    }
    return extra.length ? head + '［' + extra.join(' | ') + '］' : head;
  };
  const steps = view?.steps ? (view.steps.title + '：' + view.steps.steps.map(formatStep).join('，')) : '';
  const liveStepsHint = floor.id
    ? '用 :::steps 展示本层进度时，标题行请写成 `:::steps <标题> floor=' + floor.id
      + (view?.steps?.request ? ' request=' + view.steps.request : '')
      + '`，卡片会自动实时更新当前子步骤、AI 动作和判断依据。'
    : '';
  const chat = roomLog && folder ? roomLog.recent(folder, { to: 'floor:' + floor.id, limit: 60 }).filter(m => !['ticket', 'joint'].includes(m.kind)) : floor.chat || [];
  const said = chat.slice(-10).map(m => (m.role === 'user' ? '用户：' : '你：') + m.text.slice(0, 400));
  const isOps = floor.template === 'ops';
  const latestReport = isOps ? floor.routine?.reports?.at(-1) : null;
  return [
    `你是项目「${projectName}」里「${floor.name}」${at}这一层拍板的 AI。用户现在直接在这一层跟你说话，没有经过项目总管。`,
    role('answers'),
    isOps
      ? '这一层是例行运营巡检层（没有需求工单），只管回答巡检进度、最近简报或确认重点。action 只能选 "answer"，用大白话简短回答。'
      : '只管这一层的事，用大白话回答，长短跟着问题走。从下面三种动作里选一个：',
    ...(isOps ? [] : [
      '先看整段话最终想要什么：想知道答案的就回答，提到某条需求也一样；想让东西变个样的，哪怕说得像在问，也是要动手；又问又要改的，先答了再按要改的那部分选动作。用户说了这次不改、不新开，就照办。',
      '1. "answer"：问进度、问原因、聊思路，直接回答，不建任务。',
      '2. "route_existing"：是在补充或修改这一层还没做完的某条需求，给出 target_request_id（只能从下面「没做完的需求」里选）和 instruction。',
      '3. "create_request"：是这一层要做的一件新事，给出 request_text。',
      '4. "stop"：用户要这一层停下、暂停、先别做。只有写了这个动作软件才会真的去停；说的是其中一条就给 target_request_id，否则写 null。没写这个动作，就不要说已经停了。',
      '5. "resume"：用户要停着的活接着做，target_request_id 同上。',
    ]),
    '这一层的目标：' + (floor.goal || '（没写）'),
    floor.routine?.note ? '用户补充关注：' + floor.routine.note : '',
    latestReport ? '最近一次巡检简报：' + [latestReport.body, latestReport.note].filter(Boolean).join('\n').slice(0, 1200) : '',
    floor.handoff ? '下层交上来的结论：' + String(floor.handoff).slice(0, 1600) : '',
    steps ? '这一层现在的步骤：' + steps : '',
    liveStepsHint,
    !isOps ? (rooms.length ? '这一层的需求：\n' + rooms.join('\n') : '这一层还没有需求。') : '',
    !isOps && open.length ? '没做完的需求：' + open.map(r => '[' + r.id + '] ' + String(r.text).split('\n')[0].slice(0, 80)).join('；') : '',
    standing,
    stopped,
    said.length ? '最近在这一层说过的话：\n' + said.join('\n') : '',
    `用户刚刚对这一层说：\n<<<用户输入\n${String(userMessage || '').trim()}\n用户输入>>>`,
    // 先说话、后给动作（reply-draft.js）：和总管一样，这一层也是一边写一边显示
    replyDraft.replyFormat(COORD_START, 'JSON 里不要再写 reply'),
    JSON.stringify({ action: isOps ? 'answer' : 'answer | route_existing | create_request | stop | resume', target_request_id: null, instruction: null, request_text: null, mode: 'fast | plan' }),
    COORD_END,
  ].filter(Boolean).join('\n\n');
}

function parseFloorOutput(output, open, floor = null) {
  const d = parseCoordinatorOutput(output);
  if (!d) return null;
  if (floor?.template === 'ops') return { ...d, action: 'answer' };
  if (d.action === 'propose') {   // a floor takes one thing at a time: the first suggestion becomes its new request; keep the rest attached
    const first = d.suggestions[0];
    const extraSuggestions = d.suggestions.slice(1);
    return first
      ? { ...d, action: 'create_request', requestText: first.text, mode: first.mode, ...(extraSuggestions.length ? { extraSuggestions } : {}) }
      : { ...d, action: 'answer' };
  }
  if (d.action === 'route_existing' && !open.some(r => r.id === d.targetRequestId)) return { ...d, action: 'answer' };
  return d;
}

// No AI to ask (none connected, or it failed): say where the floor stands from its own ledgers.
function plainStatus(view) {
  const s = view?.steps;
  if (!s) return '这一层还没开工。想做什么直接说，我记成这一层的新需求。';
  const now = s.steps.find(x => x.state !== 'done');
  const done = s.steps.filter(x => x.state === 'done').length;
  const livePart = now?.live ? [now.live.step ? '当前子步：' + now.live.step : '', now.live.basis || ''].filter(Boolean).join('；') : '';
  return s.title + '：' + (now ? '现在在「' + now.name + '」' + (now.state === 'wait' ? '，等你处理' : now.state === 'stuck' ? '，卡住了，需要你看一下' : '') + (livePart ? '（' + livePart + '）' : '') : '全部做完了')
    + '（' + done + ' / ' + s.steps.length + '）。';
}

module.exports = { leadKind, floorPrompt, parseFloorOutput, plainStatus };
