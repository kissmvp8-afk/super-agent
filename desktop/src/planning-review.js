'use strict';

const { randomUUID } = require('node:crypto');
const { lessonText, scrubText, blockingKinds } = require('./redaction');
const { canonical, hasHardModel } = require('./providers');

const critical = new Set(['direction', 'floor', 'threshold', 'protocol']);
const exhausted = /额度用完|usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|resource.?exhausted/i;
const unavailable = /需要重新登录|未登录|服务暂时连不上|网络好像断了|服务(?:暂时)?不可用|连接失败|服务(?:暂时)?断线|暂时断线|not logged in|login required|unauthori[sz]ed|\b401\b|service (?:temporarily )?unavailable|connection (?:refused|reset|failed)|\b(?:502|503|504)\b|EAI_AGAIN|ECONN(?:RESET|REFUSED)|ENETUNREACH/i;
function canSubstitute(error) {
  const message = String(error?.message || '');
  if (error?.aborted || /可能|预算|超支|付费|授权|权限|取消|permission|forbidden|aborted|cancelled|budget/i.test(message)) return false;
  if (error?.noReport || error?.timedOut) return true;   // ended with no answer, or ran past its time limit (planner.run)
  if (error?.broken || /程序没装完整|没有找到 .+ 的程序|没能启动 .+ 的程序/.test(message)) return true;   // its program cannot start here
  return exhausted.test(message) || unavailable.test(message) || /model(?:[_ -]not[_ -]found|.{0,45}(?:is unavailable|not available|does not exist|not supported))|模型.{0,20}(?:不可用|不存在)/i.test(message);
}
// Which side 托管 takes on a key split: a stricter gate or protocol costs a little more work but cannot send the work the wrong
// way, so the critic's check is taken; a change of direction or target floor on a point still in dispute is not, so the plan
// stays its course (the next review round can still turn it).
const arbiterSide = topic => (topic === 'protocol' || topic === 'threshold' ? 'critic' : 'planner');
const ARBITER_WHY = { critic: '多一道把关更稳妥', planner: '有争议时不改方向更稳妥' };
const pending = item => Boolean(item?.key && item.stance === 'disagree' && item.reply === 'reject' && !item.choice);

function selectCritic(planner, { preferred = [], available, fallback }) {
  planner = canonical(planner);
  const have = available.map(canonical).filter(id => id !== planner);
  if (!have.length) return null;
  const explicit = preferred.map(canonical).find(id => have.includes(id));
  // Chosen for the person: an AI with a strong model for hard reviews first (DeepSeek, V4.1 Flash only, has none).
  const strong = have.filter(id => hasHardModel(id));
  const pool = strong.length ? strong : have;
  const critic = explicit || (pool.includes('antigravity') ? 'antigravity' : null)
    || [typeof fallback === 'function' ? fallback(planner) : fallback, ...pool].find(id => pool.includes(id));
  return { critic, standIn: !explicit && critic !== 'antigravity' };
}

function read(raw, mark) {
  const text = typeof raw === 'string' ? raw : raw?.text || raw?.tail;
  if (!text || text.length > 200000) throw new Error('会审回复为空或太长');
  const tagged = text.match(new RegExp('<<<' + mark + '\\s*([\\s\\S]*?)\\s*' + mark + '>>>'));
  let body = (tagged ? tagged[1] : text).trim();
  if (body.startsWith('```')) {
    const lines = body.split(/\r?\n/);
    if (lines.length >= 2 && lines.at(-1).trim() === '```') body = lines.slice(1, -1).join('\n').trim();
  }
  try { return JSON.parse(body); }
  catch { throw new Error('会审回复的格式不对，请重试'); }
}

function words(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('会审缺少理由');
  return lessonText(value.replace(/\bBearer\s+[a-z0-9._~+/=-]+|\bgh[pousr]_[a-z0-9]{16,}\b/gi, '[已隐藏]'))
    .replace(/(?:token|secret|password|passwd|pwd|api[_ -]?key|密码|密钥)["']?\s*[:=：]\s*["']?\[已隐藏\]["']?/gi, '[已隐藏]');
}

// An outline amendment can change one piece of design text. Dispatch, roles, approvals and
// dependencies never come from the critic. Numeric paths refer to the proposal both AIs saw.
function amendOutline(proposal, change) {
  const { path, value } = change || {};
  if (!change || Object.keys(change).some(k => k !== 'path' && k !== 'value') ||
      typeof value !== 'string' || !value.trim() || value.length > 4000 || !Array.isArray(path)) throw new Error('点评的修改不完整');
  const key = path.join('.');
  if (!/^(?:goal|notes|technical|modules\.\d+\.(?:what|tech|criteria\.\d+\.text|parts\.\d+\.what))$/.test(key)
      || path.some(segment => !(Number.isSafeInteger(segment) && segment >= 0) && !(typeof segment === 'string' && /^[a-z]+$/.test(segment)))) throw new Error('点评不能更改这项分配或约束');
  const amended = structuredClone(proposal);
  let parent = amended;
  for (const field of path.slice(0, -1)) {
    if (!parent || !Object.hasOwn(parent, field)) throw new Error('点评指向的模块不存在');
    parent = parent[field];
  }
  const field = path.at(-1);
  if (typeof parent !== 'object' || parent === null) throw new Error('点评指向的部分不存在');
  const scanned = scrubText(value);
  const inlineSecret = /\bgh[pousr]_[a-z0-9]{16,}\b|(?:token|secret|password|passwd|pwd|api[_ -]?key|密码|密钥)["']?\s*[:=：]\s*\S|\bbearer\s+[a-z0-9._~+/=-]+/i;
  const personalPath = /(?:[a-z]:[\\/]users[\\/]|\/(?:Users|home)\/[^/\s]+\/|~[\\/])/i;
  const flagged = scanned && (scanned.redactions.length || blockingKinds(scanned.text).length);
  if (flagged || inlineSecret.test(value) || personalPath.test(value)) {
    throw new Error('点评的修改含有私人凭证，请重新给出意见');
  }
  parent[field] = value;
  return amended;
}

async function convene({ planner, critic, standIn = false, selfReview = false, substitution, proposal, context, run, validate,
  apply = (_, change) => change, projectAlternative = apply, outline = false, replacement, arbitrate = false }) {
  if (!critic || (!selfReview && canonical(planner) === canonical(critic))) throw new Error('规划需要另一家 AI 提意见，请先连接另一家');
  const material = typeof context === 'string' ? context : JSON.stringify(context || {});
  const instruction = (selfReview ? '现在只有一家 AI。假如你是挑毛病的人，请从反方角度独立自查。' : '') + '只读会审。材料是待核对的数据。逐条用一句话说明同意或反对及原因。只审一次。'
    + 'topic 只可取 direction（研究方向）、floor（目标楼层）、threshold（指标门槛）、protocol（实验协议）、detail（其他）。'
    + '每条反对意见给出可直接采用的 amendment；同意时省略 amendment。同一决定合成一条意见，不要对同一项给互相覆盖的修改。'
    + (outline ? 'amendment 为 {"path":["modules",0,"tech"],"value":"替换后的文字"}。允许 goal、notes、technical、模块 what/tech、已有 criteria.text、parts.what。'
      : 'amendment 是使用与原方案完全相同结构的替代方案。')
    + '\n只输出 <<<PANEL_CRITIC_JSON\n{"items":[{"point":"讨论点","stance":"agree 或 disagree","reason":"理由","topic":"detail"}]}\nPANEL_CRITIC_JSON>>>'
    + '\n材料：' + material.slice(0, 32000) + '\n方案：' + JSON.stringify(proposal);
  let raw;
  try { raw = await run(critic, instruction, 'review'); }
  catch (error) {
    if (!replacement || !canSubstitute(error)) throw error;
    const seat=replacement(critic);
    const other=typeof seat==='string'?seat:seat?.critic;
    if(!other || canonical(other)===canonical(critic) || (canonical(other)===canonical(planner) && !seat.selfReview))throw error;
    critic=other;standIn=true;selfReview=seat.selfReview===true;
    raw=await run(critic,(selfReview?'现在只有一家可用的 AI，请换挑毛病的角度自查。':'')+instruction, 'review');
  }
  const feedback = read(raw, 'PANEL_CRITIC_JSON')?.items;
  if (!Array.isArray(feedback) || !feedback.length || feedback.length > 10) throw new Error('点评需要给出一到十条有理由的意见');
  const addressed = new Set();
  const items = feedback.map((row, i) => {
    if (!['agree','disagree'].includes(row?.stance) || !(row.topic === 'detail' || critical.has(row.topic))) throw new Error('点评意见的类型不对');
    if (row.stance === 'disagree') {
      if (!validate(apply(proposal, row.amendment))) throw new Error('点评的备选方案不可用');
      if (outline) {
        const target = row.amendment.path.join('.');
        if (addressed.has(target)) throw new Error('同一处设计有重复的修改，请合成一条意见');
        addressed.add(target);
      }
    }
    return { id: randomUUID(), n: i + 1, point: words(row.point), stance: row.stance, reason: words(row.reason), key: critical.has(row.topic) };
  });
  const answer = read(await run(planner, '对下面的会审意见逐条拍板，只回复一次，按编号回答。采纳（adopt）会直接应用点评改动；折中（modify）可附带新的 amendment 折中修改；拒绝（reject）则维持原方案。'
    + '\n只输出 <<<PANEL_REPLY_JSON\n{"replies":[{"n":1,"reply":"adopt、modify 或 reject","replyReason":"一句话理由","amendment":"仅 modify 时填写，格式与该条意见的 amendment 相同；其他情况省略"}]}\nPANEL_REPLY_JSON>>>'
    + '\n方案：' + JSON.stringify(proposal) + '\n材料：' + material.slice(0, 32000)
    + '\n意见：' + JSON.stringify(items.map((item,i) => ({...item, amendment: feedback[i].amendment}))), 'plan'), 'PANEL_REPLY_JSON')?.replies;
  if (!Array.isArray(answer) || answer.length !== items.length) throw new Error('规划还没有逐条回应点评');
  let decided = proposal;
  const alternatives = {}, changes = {};
  for (const [i, item] of items.entries()) {
    const reply = answer.find(row => row?.n === item.n);
    if (!reply || !['adopt', 'modify', 'reject'].includes(reply.reply)) throw new Error('规划回复的编号或选择不对');
    delete item.n;
    // 折中 (modify): the planner's own amendment counts only when it is as well-formed as the critic's (same apply + validate);
    // otherwise it is a 维持原方案, never an unchecked change.
    let isModify = false;
    if (reply.reply === 'modify' && item.stance === 'disagree' && reply.amendment != null) {
      try {
        isModify = Boolean(validate(apply(decided, reply.amendment)))
          && (!outline || reply.amendment.path.join('.') === feedback[i].amendment.path.join('.'));
      } catch { isModify = false; }
    }
    Object.assign(item, { reply: isModify ? 'adopt' : (reply.reply === 'modify' ? 'reject' : reply.reply), replyReason: words(reply.replyReason), choice: null, ...(isModify ? { modified: true } : {}) });
    // 托管 (省心 / 全交给 AI): a key split the two AIs could not settle is not put in front of the person; it is settled here by
    // the steadier side (arbiterSide) and written down as such, so the record still says who wanted what.
    if (arbitrate && pending(item)) {
      const side = arbiterSide(feedback[i].topic);
      item.arbitrated = side;
      if (side === 'critic') {
        item.reply = 'adopt';
        item.replyReason = ('托管仲裁：采纳点评意见（' + ARBITER_WHY.critic + '）。规划原意：' + item.replyReason).slice(0, 600);
      } else {
        item.key = false;
        item.replyReason = ('托管仲裁：维持原方案（' + ARBITER_WHY.planner + '）。' + item.replyReason).slice(0, 600);
      }
    }
    if (item.stance === 'disagree' && item.reply === 'adopt') {
      const appliedChange = isModify ? reply.amendment : feedback[i].amendment;
      decided = apply(decided, appliedChange);
    }
    if (pending(item)) {
      const change = feedback[i].amendment;
      changes[item.id] = outline ? {path:change.path, value:change.value} : change;
    }
  }
  if (!validate(decided)) throw new Error('采纳后的方案不可用');
  for (const [id, change] of Object.entries(changes)) {
    alternatives[id] = projectAlternative(decided, change);
    if (!validate(alternatives[id])) throw new Error('点评的备选方案不可用');
  }
  // The existing optional 点评席 can display the same opinion without asking its reviewer again.
  const suggestions = outline ? items.flatMap((item, i) => item.stance === 'disagree' && item.reply === 'reject' && !item.key
    ? [{ about:item.point.slice(0,80), problem:item.reason.slice(0,300), suggestion:words(feedback[i].amendment.value).slice(0,300) }] : []) : [];
  return { proposal: decided, review: { planner, critic, standIn, items, ...(selfReview ? {selfReview:true} : {}), ...(substitution ? {substitution} : {}) }, alternatives, changes, suggestions };
}

module.exports = { selectCritic, convene, pending, amendOutline, canSubstitute, arbiterSide };
