'use strict';

// The module report keeps its usual messages array. Only mail explicitly addressed to the
// project manager is taken out before the build ledger validates its module recipients.
const { createHash } = require('node:crypto');
const { lessonText } = require('./redaction');
const { overlapScore, tokenize } = require('./neighborhood-guild');

function splitReport(output) {
  const messages = [];
  const clean = String(output).replace(/<<<([A-Z_]+_JSON)\s*([\s\S]*?)\s*\1>>>/g, (block, mark, json) => {
    let report;
    try { report = JSON.parse(json); } catch { return block; }
    if (!Array.isArray(report?.messages) || !report.messages.some(m => m?.to === '楼总管')) return block;
    report.messages = report.messages.filter(m => {
      if (m?.to !== '楼总管') return true;
      if (messages.length < 3 && typeof m.floor === 'string' && ['question', 'reopen', 'answer'].includes(m.kind) &&
          typeof m.text === 'string' && m.text.trim()) messages.push(m);
      return false;
    });
    return '<<<' + mark + '\n' + JSON.stringify(report) + '\n' + mark + '>>>';
  });
  return { clean, messages };
}

function instructions(floors, folder, request) {
  const from = floors.floorOf(folder, request);
  const project = floors.data.projects[folder];
  const others = from ? floors.list(folder).filter(f => f.id !== from.id) : [];
  const district = [...(project?.mail || []),...(from?.mail || [])].filter(m => m.district).slice(-4);
  const relay = district.length ? '\n小区总管转交：' + district.map(m => m.text).join('\n') + '\n答复待补充的问题时请给楼总管留 messages，kind:answer，floor:小区总管，replyTo 填问题编号。' : '';
  if (!others.length) return relay;
  return relay + '\n\n楼总管可代查资料或转交补充。楼层：' + others.map(f => f.id + ' ' + f.name).join('、')
    + '。如确有需要，在汇报 JSON 的 messages 中给楼总管留一条：'
    + '{"to":"楼总管","floor":"目标层编号","kind":"question 或 reopen","text":"一个具体问题或补充说明","large":false}。'
    + '重开只用于已完成的下层。改动大要填 large:true。答复楼总管转来的问题时，用 kind:answer，floor 填提问楼层编号，replyTo 填问题编号。'
    + (from.mail?.length ? '\n楼总管转交：\n' + latestMail(from.mail).slice(-6).map(m => m.text).join('\n') : '');
}

// A 补单's answer sent again (corrected after a check) replaces its earlier one in what the next run reads.
function latestMail(mail) {
  const last = new Map();
  mail.forEach((m, i) => { if (m.ticketRef) last.set(m.ticketRef, i); });
  return mail.filter((m, i) => !m.ticketRef || last.get(m.ticketRef) === i);
}
function leave(floors, floor, key, text, { limit = 20000, ...details } = {}) {
  if ((floor.mail || []).some(m => m.key === key)) return;
  floor.mail = [...(floor.mail || []), { key, text: text.slice(0, limit), ...details }].slice(-32);
  floors.save();
}

// The project coordinator tells a floor that something else in the project changed (align.js): read with its next model turn.
function tell(floors, folder, request, text) {
  const floor = floors.floorOf(folder, request);
  if (!floor) return false;
  leave(floors, floor, 'align:' + createHash('sha256').update(text).digest('hex').slice(0, 24), '项目总管提醒：' + text);
  return true;
}

async function deliver({ floors, folder, request, messages, reopen, brief, delivered = async () => null, ask = null }) {
  const from = floors.floorOf(folder, request);
  for (const m of messages) {
    if (m.kind === 'answer' && m.floor === '小区总管') {
      const question = (from || floors.data.projects[folder])?.mail?.find(x => x.district && x.key === m.replyTo && x.recipient);
      if (question) {
        const p = floors.data.projects[question.recipient];
        if (p) {
          const dest = p.floors.find(f => f.id === question.recipientFloor) || p;
          leave(floors,dest,'answer:' + question.key,'小区总管转交「' + require('node:path').basename(folder) + '」的答复：' + lessonText(m.text, Infinity),{district:true});
        }
      }
      continue;
    }
    if (!from) continue;
    const to = floors.list(folder).find(f => f.id === m.floor && f.id !== from.id);
    if (!to) continue;
    const target = floors.floor(folder, to.id);
    const key = createHash('sha256').update(JSON.stringify([request, m.kind, m.floor, m.text, to.doneAt || null])).digest('hex');
    // A question naming a 补单 (its number, or the research record it was answered in) is answered from that ticket alone, by
    // its state: waiting for the user's approval, at work, or its own delivery, whole and redacted; never a line from another
    // direction or an old measurement that happens to match. Several named: each its own answer, in the order the question names
    // them. Checked before the duplicate check: the same question asked again after the ticket moved on gets the new state.
    if (m.kind === 'question') {
      const position = id => {
        if (!id) return -1;
        const hit = new RegExp('(?<![\\w-])' + String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])').exec(m.text);
        return hit ? hit.index : -1;
      };
      const waiting = [target.pendingReopen, ...(target.reopenQueue || [])].filter(Boolean).map(t => ({ ...t, waiting: true }));
      const declined = (target.declinedTickets || []).map(t => ({ ...t, declined: true }));
      const named = [...(target.followups || []), ...waiting, ...declined].filter(t => t.request || t.id)
        .map(t => ({ t, at: [position(t.id), position(t.request)].filter(i => i >= 0).sort((a, b) => a - b)[0] ?? -1 }))
        .filter(x => x.at >= 0).sort((a, b) => a.at - b.at).map(x => x.t);
      // a 补单 number this floor has no record of (declined before such records were kept, or not this floor's): still ends here
      const known = new Set(named.flatMap(t => [t.id, t.request]));
      const unknown = [...new Set(m.text.match(/(?<![\w-])re-[0-9a-f]{10}(?![\w-])/g) || [])].filter(id => !known.has(id));
      if (named.length || unknown.length) {
        for (const t of named.slice(0, 3)) {
          const id = t.id || t.request;
          const here = floors.floorOf?.(folder, t.request)?.id === target.id;
          // a development floor reads its applied ledger first: a receipt written by an older version may carry rejected drafts;
          // the checked answer replaces the stored receipt, and one that could not be checked says so
          const fresh = !t.waiting && !t.declined && t.request && target.template === 'build'
            && floors.floorOf?.(folder, t.request)?.id === target.id ? await delivered(folder, target.id, t.request) : null;
          if (fresh && t.handoff && t.handoff !== fresh) { t.handoff = fresh; t.verified = true; floors.save(); }
          let own = !t.waiting && !t.declined && t.request && (target.deliveries?.[t.request]?.text || fresh
            || t.handoff || t.delivered || await delivered(folder, target.id, t.request));
          // said first, so that a long receipt cut at its limit still says it
          if (own && target.template === 'build' && !fresh && !t.verified && !own.startsWith('【未能')) own = '【未能和已应用的记录核对，下面的数值待核】' + own;
          const label = '「' + target.name + '」补单 ' + id + (t.request ? '（研究记录 ' + t.request + '）' : '');
          // the answer's own text is in its key: a corrected answer to the same question is sent, not kept out as a repeat
          if (own) leave(floors, from, key + ':' + id + ':done:' + createHash('sha256').update(own).digest('hex').slice(0, 12),
            label + '的完整交付：' + lessonText(own, 19000), { ticketRef: target.id + ':' + id });
          else if (t.declined) leave(floors, from, key + ':' + id + ':declined', label + '没有被用户批准，没有开工，也没有本单的结果。');
          else if (t.waiting) leave(floors, from, key + ':' + id + ':approval', label + '还在等用户批准，尚未开工，没有本单的结果。');
          else if (t.request && here && target.state !== 'done')
            leave(floors, from, key + ':' + id + ':working:' + t.request, label + '已开工、还没有交回，交回后再问即可拿到它自己的结果。');
          else leave(floors, from, key + ':' + id + ':missing:' + (target.doneAt || ''), label + '查不到本单的交付记录，没有可用的结果。');
        }
        for (const id of unknown.slice(0, 3))
          leave(floors, from, key + ':' + id + ':unknown', '「' + target.name + '」查不到补单 ' + id + ' 的结果（可能未获批准或不是这一层的单），请勿把其他实验的数值当作它的结果。');
        continue;
      }
    }
    if ((from.mail || []).some(entry => entry.key === key)) continue;
    if (m.kind === 'answer') {
      const question = from.mail?.find(entry => entry.key === m.replyTo && entry.askedBy === to.id);
      if (question) leave(floors, target, 'answer:' + question.key, '「' + from.name + '」答复「' + question.question + '」：' + m.text);
      continue;
    }
    if (m.kind === 'reopen') {
      if (to.level >= floors.list(folder).find(f => f.id === from.id).level || (target.state !== 'done' && !target.followups?.length)) continue;
      const result = await reopen(folder, target.id, { fromFloor: from.id, note: m.text, large: m.large === true, paid: m.paid === true });
      leave(floors, from, key, '「' + target.name + '」' + (result.needsApproval ? '的补充已交给用户确认。' : '已收到补充需求。'));
      continue;
    }
    if (ask?.(request, target, m.text)) continue;   // 调研、研究、写作三层之间由 AI 翻完整记录来答（floor-ask.js）
    const tokens = tokenize(m.text);
    const room = floors.room(folder, null).find(f => f.floor === target.id);
    const lines = [room?.text, room?.package && JSON.stringify(room.package), brief(folder, target)].filter(Boolean)
      .flatMap(s => s.split(/[。\n]+/)).filter(s => s.trim());
    const hits = lines
      .map(text => ({ text: text.trim(), score: overlapScore(tokens, text) }))
      .filter(h => h.score >= 2)
      .sort((a, b) => b.score - a.score);
    const picked = [];
    for (const h of hits) {
      if (!picked.includes(h.text)) picked.push(h.text);
      if (picked.length >= 3) break;
    }
    const combined = picked.join('；').slice(0, 900);
    if (!combined) leave(floors, target, key, '「' + from.name + '」（' + from.id + '）问：' + m.text + '（问题编号 ' + key + '）', { askedBy: from.id, question: m.text });
    leave(floors, from, key, combined ? '「' + target.name + '」的资料：' + combined
      : '资料室暂无此答案，已转给「' + target.name + '」：' + m.text);
  }
}
// Is this about handing over what another project made? 'said': in so many words. 'maybe': words a question about it uses as well
// (「乙楼的数据给客户用了吗」); inside a project main.js leaves those to the 总管, who can ask over there (ask-across.js). null: no.
function handover(text) {
  if (/借用|引用|牵线|转交|补充.{0,30}(?:成果|数据|实验|对照|资料)/.test(text)) return 'said';
  return /(?:成果|结论|数据|结果|资料).*(?:给|用)|(?:想用|需要|想看|要用).*(?:成果|结论|数据|结果|资料)/.test(text) ? 'maybe' : null;
}
// The district supervisor is the only sender across buildings. Published handoffs are the only material consulted.
// missed({ source, recipient }): nothing published fits. The line is left there as ever, and what this gives (the other 总管's answer now) goes with the reply.
function districtInquiry(floors, projects, text, current = null, reopen = null, missed = null) {
  if (!handover(text)) return null;
  const orAsk = said => (missed ? Promise.resolve(missed({ source, recipient })).then(now => (now ? said + '\n' + now : said)) : said);
  const named = projects.filter(p => p.name && text.includes(p.name)).sort((a,b) => text.indexOf(a.name)-text.indexOf(b.name));
  if (new Set(named.map(p=>p.name)).size !== named.length) return '这两栋楼有重名，请先打开要接收成果的项目再说。';
  if (named.length > 2) return '这次是哪栋楼要用哪栋楼的成果？';
  const here = current && projects.find(p => p.folder === current);
  let recipient = here, source = named.find(p=>p !== here);
  if (named.length === 2) {
    const between = text.slice(text.indexOf(named[0].name) + named[0].name.length,text.indexOf(named[1].name));
    const toSecond = /(?:转给|交给|给|提供给|供|用于|转交到|送到|为)$/.test(between.trim()) || /^(?:请|帮我)?(?:把|将|从)/.test(text.trim());
    [recipient,source] = toSecond ? [named[1],named[0]] : [named[0],named[1]];
  } else if (here && source && /(?:把|将)(?:本楼|本项目|这里).*(?:给|转交)/.test(text)) {
    [recipient,source] = [source,here];
  }
  if (!source || !recipient) return null;
  const dst = floors._project(recipient.folder,true);
  const dest = dst.floors.find(f => f.state === 'active') || dst.floors.at(-1) || dst;
  const key = createHash('sha256').update(JSON.stringify([source.folder,recipient.folder,text])).digest('hex');
  const prior = dest.mail?.find(m => m.key === 'answer:' + key) || dest.mail?.find(m => m.key === key);
  if (prior) return prior.missed && prior.key === key ? orAsk(prior.text) : prior.text;
  const tokens = tokenize(text.replace(source.name,'').replace(recipient.name,''));
  const rooms = floors.room(source.folder,null);
  const candidates = rooms.map(r => ({r,score:overlapScore(tokens,r.name + ' ' + r.text)})).sort((a,b)=>b.score-a.score);
  const hit = candidates.find(x => x.score > 0) || (rooms.length === 1 ? candidates[0] : null);
  let answer;
  if (hit && reopen && /(?:请|让|需要).{1,60}补充|补做.{1,40}(?:对照|实验)/.test(text)) {
    return Promise.resolve(reopen(source.folder,hit.r.floor,{note:'小区总管代「' + recipient.name + '」转交：' + text.slice(0,300)})).then(res=>{
      const reply = res.needsApproval ? '小区总管已把补充交给「' + source.name + '」，等你确认。' : '小区总管已把补充转给「' + source.name + '」的项目总管。';
      leave(floors,dest,key,reply,{district:true});
      return reply;
    });
  }
  if (hit) {
    const summary = hit.r.text || JSON.stringify(hit.r.package);
    answer = '小区总管从「' + source.name + ' · ' + hit.r.name + '」的交接包转给「' + recipient.name + '」：' + lessonText(summary).slice(0,460);
  } else {
    const src = floors._project(source.folder,true), f = src.floors.find(f=>f.state === 'active') || src.floors.at(-1) || src;
    leave(floors,f,key,'小区总管代「' + recipient.name + '」问：' + text.slice(0,260) + '（问题编号 ' + key + '）',
      {district:true,recipient:recipient.folder,recipientFloor:dest.id || null});
    answer = '小区总管已替「' + recipient.name + '」给「' + source.name + '」留下一句话，有成果时再接着用。';
  }
  leave(floors,dest,key,answer,{district:true,...(hit ? {} : {missed:true})});
  return hit ? answer : orAsk(answer);
}
// A confirmed project-card transfer uses the same district mail ledger as floor handoffs.
// The card remains the authority for its full originals, facts and private attachment reference.
function transferIdea(floors, from, to, card, received) {
  const key = 'idea-transfer:' + card.id;
  const source = floors._project(from, true), target = floors._project(to, true);
  const detail = { district: true, idea: received.id, from, to };
  const words = '项目总管经小区交接「' + card.title + '」：' + card.redirect.reason;
  leave(floors, target, key, words, detail);
  leave(floors, source, key, words, detail);
}
module.exports = { tell, splitReport, instructions, deliver, handover, districtInquiry, transferIdea };
