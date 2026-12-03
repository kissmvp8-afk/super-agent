'use strict';
// 例行任务按时开工 (docs/desktop-routine-work.md): an ops floor whose words ask for work (「每周一早上检查依赖，有更新就升级并开 PR」)
// opens a new request at its time, plans it, and starts it without asking, but only inside the 例行授权 the person gave once in a
// native dialog (permits.js grantRoutine). Anything outside that approval stops the run and waits for the person, with the reason.
//
// What the approval covers, and nothing more:
//   * opening the request, planning it, confirming the outline the planner wrote and starting it;
//   * working only in the app's own work copy; the result only ever goes to GitHub as a pull request (the project must be on GitHub);
//   * continuing that same request later (it is "adopted" by the approval).
// What it never covers: merging (asked every time), putting work into the project folder, the red lines (deleting, writing outside the
// project, paying, accounts and keys: permits.js RED), an outline with a question for the person or a disagreement to settle, a
// project in 专业模式, and a new run while the last one is still open.

const crypto = require('node:crypto');
const { pending } = require('./planning-review');

// The routine's words as approved. Changing them ends what the approval covers: the person approves the new words again.
const taskKey = goal => crypto.createHash('sha256').update(String(goal || '').trim()).digest('hex').slice(0, 16);

const SCOPE_LINES = [
  '到点自动新建一条需求，按这条例行任务的话规划，写出大纲后直接开工，不再问你。',
  '只在软件自己的工作副本里改；做完在 GitHub 上开一个合并请求，不放进你的项目文件夹。',
  '合并每次都问你。删除文件、写到项目以外、联网付费、碰账号和密钥，照旧每次单独问你。',
  '大纲里有要你拿主意的问题、有关键分歧，或上次例行开的需求还没做完，就停下来等你，并告诉你为什么。',
  '一直有效，直到你在「授权记录」里撤销，或改了这条例行任务的内容。',
];

function authorizeDetail(floor) {
  return '例行任务：' + String(floor.goal || '').slice(0, 200) + '\n\n批准后：\n' + SCOPE_LINES.map(line => '· ' + line).join('\n');
}

// Why this run cannot start, or null. lastRun: { finished } of the request the previous run opened, or null when there was none.
function blockedBefore({ permit, floor, linked, lastRun }) {
  if (!permit) return '还没批准例行授权：进这一层说「批准例行任务」，批准一次后到点就自动开工';
  if (permit.task !== taskKey(floor.goal)) return '例行任务的内容改过了，请进这一层说「批准例行任务」重新批准';
  if (!linked) return '这个项目还没放到 GitHub 上；例行任务做完只开合并请求，请先把项目放到 GitHub 上';
  if (lastRun && !lastRun.finished) return '上次例行开的需求还没做完或在等你，这次先不开新的';
  return null;
}

// What in the planner's outline needs the person, or null.
function blockedOutline(state, professional) {
  const latest = state && state.latest;
  if (!latest) return '大纲没有写出来';
  if (professional) return '这个项目开着专业模式，大纲要你亲自确认';
  const asks = (latest.outline.questions || []).filter(q => q && !q.answer);
  if (asks.length) return '大纲里有 ' + asks.length + ' 个问题要你拿主意，例如：' + String(asks[0].text || '').slice(0, 80);
  if ((latest.outline.review?.items || []).some(pending)) return '大纲有关键分歧，要你选定方向';
  return null;
}

// What the new request says: the routine's own words, what the precheck found (if it ran), and the limits of the approval.
function requestText(floor, findings) {
  return ['例行任务：' + String(floor.goal || '').trim(),
    ...(findings ? ['', '这次巡检发现：', String(findings).slice(0, 4000)] : []),
    '', '要求：只做这条例行任务里说的事；没有需要改的地方就写明“这次不用改”。做完会自动开合并请求，不会直接合并。'].join('\n');
}

// One run. deps (main.js):
//   permit()                    the floor's live routine approval, or null
//   linked()                    the project is on GitHub
//   lastRun(request)            { finished } of a request an earlier run opened
//   submit(text)                the new request ({ id })
//   draft(request)              plans it (resolves when the outline is stored)
//   outline(request)            outline state ({ latest, approval })
//   professional(request)       whether 专业模式 is on for it
//   adopt(permit, request)      the approval now covers this request too
//   approve(request, permit)    confirms the outline and starts the work under the approval
// Returns { request?, blocked? }: blocked is the reason it stopped, in plain words.
async function startRun(deps, floor, { findings = '', signal = null } = {}) {
  const last = [...(floor.routine?.runs || [])].reverse().find(r => r.request);
  const lastRun = last ? await deps.lastRun(last.request) : null;
  const permit = deps.permit();
  const before = blockedBefore({ permit, floor, linked: deps.linked(), lastRun });
  if (before) return { blocked: before };
  if (signal?.aborted) return { blocked: '已暂停' };
  const item = await deps.submit(requestText(floor, findings));
  const request = item.id;
  deps.adopt(permit, request);
  try {
    await deps.draft(request);
    if (signal?.aborted) return { request, blocked: '已暂停' };
    const why = blockedOutline(await deps.outline(request), deps.professional(request));
    if (why) return { request, blocked: why };
    const result = await deps.approve(request, permit);
    if (!result || !result.approved) return { request, blocked: '没能开工' };
    return { request };
  } catch (error) {
    return { request, blocked: String(error.message || '没能开工').slice(0, 200) };
  }
}

module.exports = { taskKey, SCOPE_LINES, authorizeDetail, blockedBefore, blockedOutline, requestText, startRun };
