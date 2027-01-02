'use strict';
// Talking to one floor directly (2026-11-29, the user: "少走一层省点token"). With a floor picked, what the user types goes to that
// floor, not through the project 总管: a plain new task with nothing open on the floor is written down at once (no AI); anything
// else goes to an AI (askFloor below, 2026-12-24 用户同意「简单问话用便宜快速的，要研究判断的才用 Astra」): a simple question to the quick,
// cheap one the 总管 uses, a hard one to the AI that has the say on this floor (research / survey: the research lead, astra by
// default; build / writing: the planner, Claude by default; research-roles.js). Either has only this floor in its prompt: its goal, what came up the
// stairs, its requests and where they stand, its step checklist and the last few lines said here. It answers, adds to one of this
// floor's open requests, or writes a new one on this floor. Its words stay in the floor's own conversation (floors.js say()), never
// in the 总管's.

const { COORD_START, COORD_END, START_RULE, actionFields, parseCoordinatorOutput, classifyCoordinatorTurn } = require('./coordinator');
const { replyWithRelay } = require('./provider-relay');
const replyDraft = require('./reply-draft');
const { role } = require('./roles');

const leadKind = template => (template === 'research' || template === 'survey' ? 'research' : 'plan');

// What the quick AI writes instead of an answer when the sentence needs more judgment than it should give.
const HAND_UP = 'hand_up';
const handUpRule = () => [
  '先掂量这句话要不要深想。问进度、问某个数或某个词是什么意思、问做过什么、找东西、简单的补充和安排、开工、停下或接着做，你直接办。',
  '需要专业判断的交给这一层的负责人：解释结果为什么这样、下一步怎么设计、选方法或指标、权衡方案、判断证据够不够、查根因、推导，或者要改方向、实验设计和验收标准。拿不准也交。',
  '要交的话，不写给用户的话，也不要先答一半，整个回复只写这三行：',
  COORD_START,
  JSON.stringify({ action: HAND_UP }),
  COORD_END,
].join('\n');
function handsUp(output) {
  const text = String(output || ''), s = text.lastIndexOf(COORD_START);
  const e = s >= 0 ? text.indexOf(COORD_END, s) : -1;
  if (e < 0) return false;
  try { return JSON.parse(text.slice(s + COORD_START.length, e).trim())?.action === HAND_UP; } catch { return false; }
}

// Who answers one sentence said to a floor. The wording alone sends the plainly hard ones (a correction, a comparison, a long ask)
// to the lead; the rest is read by the quick AI, which either answers or hands it up. An attachment, or work on a server, is the lead's.
// quick() -> the quick job or null; lead(exclude) -> the lead's job or null; ask(job, { mayHandUp, handedUp }) -> the parsed answer,
// { handUp: true }, or null. When the quick AI cannot answer, the lead stands in. Returns what replyWithRelay returns.
async function askFloor({ text, attached = false, server = [], quick, lead, ask }) {
  let handedUp = false;
  if (!attached && !server.length && classifyCoordinatorTurn(text, { turns: 1, floor: true }).tier !== 'deep') {
    const job = quick();
    if (job) {
      const got = await replyWithRelay(job, failed => lead([failed]), j => ask(j, { mayHandUp: j === job, handedUp: false }));
      if (got?.value.handUp) handedUp = true;
      // its light model may be the only thing wrong: the lead of the same AI company was not asked yet (the relay skips a whole company)
      else if (got || lead([])?.provider !== job.provider) return got;
    }
  }
  const job = lead(server);
  return job ? replyWithRelay(job, failed => lead([failed]), j => ask(j, { mayHandUp: false, handedUp })) : null;
}

function floorPrompt({ projectName, floor, view, open, userMessage, roomLog = null, folder = null, level = null, standing = '', members = '', stopped = '', mayHandUp = false }) {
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
    ? '这一层的真实进度可以画成一张过程卡，放不放由你判断。要放就用 :::steps，标题行请写成 `:::steps <标题> floor=' + floor.id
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
      ? '这一层是例行运营巡检层（没有需求工单），只管回答巡检进度、最近简报或确认重点。action 只能选 "answer"，用大白话简短回答。用户在交代以后巡检重点看什么时，把那个重点写进 focus，软件会换掉原来的重点；只是说了个情况、提问、道谢，或者在说开关和时间，focus 写 null。'
      : '只管这一层的事，用大白话回答，长短跟着问题走。从下面几种动作里选一个：',
    ...(isOps ? [] : [
      '先看整段话最终想要什么：想知道答案的就回答，提到某条需求也一样；想让东西变个样的，哪怕说得像在问，也是要动手；又问又要改的，先答了再按要改的那部分选动作。用户说了这次不改、不新开，就照办。',
      '1. "answer"：问进度、问原因、聊思路，或者只是告诉你一个情况（网络断过、电脑重启了），直接回答，不建任务；情况可能影响在做的活时，对照软件查到的实情说现在怎么样。',
      '2. "route_existing"：是在补充或修改这一层还没做完的某条需求，给出 target_request_id（只能从下面「没做完的需求」里选）和 instruction。',
      '3. "create_request"：是这一层要做的一件新事，给出 request_text。',
      '4. "stop"：用户要这一层停下、暂停、先别做。只有写了这个动作软件才会真的去停；说的是其中一条就给 target_request_id，否则写 null。没写这个动作，就不要说已经停了。',
      '5. "resume"：用户要停着的活接着做，target_request_id 同上。',
      START_RULE,
    ]),
    // 选择题优先 (2026-12-30), the same as the 总管's (coordinator.js)
    '要用户澄清需求、选方案、定范围或做权衡时，尽量出选择题（在话里画一个岔路 :::fork），不要甩一串问号让用户自己组织语言：给 2 到 4 个具体选项，每个写清选了会怎样（多久、花什么、牺牲什么），明确标出 1 个推荐和理由，能推断的默认值就是推荐项。要问的有好几件时先问最关键的一件。只有猜不到的外部事实（路径、数据集名字、只有用户知道的阈值、报错原文）才简短直接地问。无关紧要、事后能改的小事按最合理的做法自己定，说一声就行。用户没选、自己说了一句的，照原话做，不再追问。',
    '这一层的目标：' + (floor.goal || '（没写）'),
    floor.routine?.note ? '用户补充关注：' + floor.routine.note : '',
    latestReport ? '最近一次巡检简报：' + [latestReport.body, latestReport.note].filter(Boolean).join('\n').slice(0, 1200) : '',
    floor.handoff ? '下层交上来的结论：' + floor.handoff : '',
    steps ? '这一层现在的步骤：' + steps : '',
    liveStepsHint,
    !isOps ? (rooms.length ? '这一层的需求：\n' + rooms.join('\n') : '这一层还没有需求。') : '',
    !isOps && open.length ? '没做完的需求：' + open.map(r => '[' + r.id + '] ' + String(r.text).split('\n')[0].slice(0, 80)).join('；') : '',
    standing,
    members,
    stopped,
    said.length ? '最近在这一层说过的话：\n' + said.join('\n') : '',
    `用户刚刚对这一层说：\n<<<用户输入\n${String(userMessage || '').trim()}\n用户输入>>>`,
    mayHandUp ? handUpRule() : '',
    // 先说话、后给动作（reply-draft.js）：和总管一样，这一层也是一边写一边显示
    replyDraft.replyFormat(COORD_START, 'JSON 里不要再写 reply'),
    JSON.stringify({ ...(isOps ? { focus: null, action: 'answer', target_request_id: null, instruction: null }
      : actionFields(['answer', 'route_existing', 'create_request', 'start_request', 'stop', 'resume'], members)), request_text: null, mode: 'fast | plan',
      choice: '话里已经画了岔路就写 null。没画、又要用户拿主意时：{"question":"一句话的问题","options":[{"label":"选项（<=12字）","consequence":"选了会怎样"}],"recommended":推荐项序号(从0数),"why":"为什么推荐"}，2 到 4 个选项' }),
    COORD_END,
  ].filter(Boolean).join('\n\n');
}

// A question the AI put in the JSON instead of drawing it: a floor's words are all it says, so the fork is drawn under them.
function withFork(d) {
  if (!d.choice || /^\s*:::\s*fork/m.test(d.reply)) return d;
  const cell = s => String(s || '').replace(/[|\n]/g, ' ').trim(), { question, options, recommended, why } = d.choice;
  return { ...d, reply: d.reply + '\n\n:::fork ' + cell(question) + '\n' + options.map((o, i) => [cell(o.label), '', cell(o.consequence), ...(i === recommended ? ['推荐：' + cell(why)] : [])].join(' | ')).join('\n') + '\n:::' };
}

function parseFloorOutput(output, open, floor = null, { mayHandUp = false } = {}) {
  if (handsUp(output)) return mayHandUp ? { handUp: true } : null;
  const heard = parseCoordinatorOutput(output);
  if (!heard) return null;
  const d = withFork(heard);
  if (floor?.template === 'ops' || d.action === 'ask_project') return { ...d, action: 'answer' };   // a floor asks no other project
  if (d.action === 'propose') {   // a floor takes one thing at a time: the first suggestion becomes its new request; keep the rest attached
    const first = d.suggestions[0];
    const extraSuggestions = d.suggestions.slice(1);
    return first
      ? { ...d, action: 'create_request', requestText: first.text, mode: first.mode, ...(extraSuggestions.length ? { extraSuggestions } : {}) }
      : { ...d, action: 'answer' };
  }
  // a start that names no request of this floor stays a start: the app says that nothing was started, never the AI's own 「开始了」
  if (d.action === 'start_request' && !open.some(r => r.id === d.targetRequestId)) return { ...d, targetRequestId: null };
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

module.exports = { leadKind, askFloor, floorPrompt, parseFloorOutput, plainStatus };
