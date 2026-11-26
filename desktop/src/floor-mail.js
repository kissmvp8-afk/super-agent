'use strict';

// The module report keeps its usual messages array. Only mail explicitly addressed to the
// project manager is taken out before the build ledger validates its module recipients.
const { createHash } = require('node:crypto');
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
          typeof m.text === 'string' && m.text.trim() && m.text.trim().length <= 400) messages.push(m);
      return false;
    });
    return '<<<' + mark + '\n' + JSON.stringify(report) + '\n' + mark + '>>>';
  });
  return { clean, messages };
}

function instructions(floors, folder, request) {
  const from = floors.floorOf(folder, request);
  if (!from) return '';
  const others = floors.list(folder).filter(f => f.id !== from.id);
  if (!others.length) return '';
  return '\n\n楼总管可代查资料或转交补充。楼层：' + others.map(f => f.id + ' ' + f.name).join('、')
    + '。如确有需要，在汇报 JSON 的 messages 中给楼总管留一条：'
    + '{"to":"楼总管","floor":"目标层编号","kind":"question 或 reopen","text":"一个具体问题或补充说明","large":false}。'
    + '重开只用于已完成的下层。改动大要填 large:true。答复楼总管转来的问题时，用 kind:answer，floor 填提问楼层编号，replyTo 填问题编号。'
    + (from.mail?.length ? '\n楼总管转交：\n' + from.mail.slice(-6).map(m => m.text).join('\n') : '');
}

function leave(floors, floor, key, text, details = {}) {
  if ((floor.mail || []).some(m => m.key === key)) return;
  floor.mail = [...(floor.mail || []), { key, text: text.slice(0, 600), ...details }].slice(-32);
  floors.save();
}

async function deliver({ floors, folder, request, messages, reopen, brief }) {
  const from = floors.floorOf(folder, request);
  if (!from) return;
  for (const m of messages) {
    const to = floors.list(folder).find(f => f.id === m.floor && f.id !== from.id);
    if (!to) continue;
    const target = floors.floor(folder, to.id);
    const key = createHash('sha256').update(JSON.stringify([request, m.kind, m.floor, m.text, to.doneAt || null])).digest('hex');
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
    const tokens = tokenize(m.text);
    const room = floors.room(folder, null).find(f => f.floor === target.id);
    const lines = [room?.text, room?.package && JSON.stringify(room.package), brief(folder, target)].filter(Boolean)
      .flatMap(s => s.split(/[。\n]+/)).filter(s => s.trim());
    const hit = lines.map(text => ({ text, score: overlapScore(tokens, text) })).filter(h => h.score >= 2)
      .sort((a, b) => b.score - a.score)[0];
    if (!hit) leave(floors, target, key, '「' + from.name + '」（' + from.id + '）问：' + m.text + '（问题编号 ' + key + '）', { askedBy: from.id, question: m.text });
    leave(floors, from, key, hit ? '「' + target.name + '」的资料：' + hit.text.slice(0, 500)
      : '资料室暂无此答案，已转给「' + target.name + '」：' + m.text);
  }
}
module.exports = { splitReport, instructions, deliver };
