'use strict';
// 先说话、后给动作（2026-12-11，用户：和总管对话「总是少一点感觉」）。两位总管的提示词让 AI 先把要对用户说的话写在
// <<<REPLY 和 REPLY>>> 之间（纯文字），再写动作 JSON。这样：
//   · 话是 AI 正常说出来的，不是 JSON 里顺手填的一个字段，读起来更像聊天；
//   · AI 一边写，电脑和手机就能一边显示（doing.js 收到 draft，页面的「总管正在做什么」行变成正在打字的气泡）。
// replyOf(output)：AI 写完后取出这段话（取 JSON 标记前最后一段）；没有就返回 ''，由调用方退回 JSON 里的 reply（老格式、假 AI）。
// draftOf(text)：AI 还在写时，已经写出的那部分话；还没开始写话就是 ''。
const REPLY_START = '<<<REPLY';
const REPLY_END = 'REPLY>>>';
const MAX = 12000;      // 话里可以夹图块（roles/answers.md），比纯文字长

// 提示词里说明格式的几行：先写话，再写 JSON。start：这个总管自己的 JSON 开始标记，调用方接着写 JSON 样例和结束标记。
function replyFormat(start, jsonNote = '') {
  return [
    '回复格式（严格按这个顺序，标记外不要写任何文字）：',
    '第一步，把你要对用户说的话写在下面两行标记之间，就是你平常聊天会说的话，长短跟着话题走。',
    REPLY_START,
    '（这里写你对用户说的话）',
    REPLY_END,
    '第二步，再把动作写成一个 JSON 对象，放在下面两行标记之间' + (jsonNote ? '，' + jsonNote : '') + '：',
    start,
  ].join('\n');
}

const PLACEHOLDER = /^（这里写你对用户说的话）$/;
const tidy = s => String(s || '').replace(/^\s*\n/, '').replace(/\s+$/, '');

function replyOf(output, before = -1) {
  const text = String(output || '');
  const limit = before >= 0 ? before : text.length;
  const s = text.lastIndexOf(REPLY_START, limit);
  if (s < 0) return '';
  const from = s + REPLY_START.length;
  const e = text.indexOf(REPLY_END, from);
  if (e < 0 || e > limit) return '';
  const said = tidy(text.slice(from, e)).trim();
  return said && !PLACEHOLDER.test(said) ? said.slice(0, MAX) : '';
}

function draftOf(text) {
  const all = String(text || '');
  const s = all.lastIndexOf(REPLY_START);
  if (s < 0) return '';
  let body = all.slice(s + REPLY_START.length);
  const e = body.indexOf(REPLY_END);
  if (e >= 0) body = body.slice(0, e);
  else {
    // 结尾可能是写了一半的结束标记（「REP」）：先不显示，免得闪一下
    for (let n = REPLY_END.length - 1; n > 0; n--) if (body.endsWith(REPLY_END.slice(0, n))) { body = body.slice(0, -n); break; }
  }
  const said = tidy(body).trim();
  return said && !PLACEHOLDER.test(said) && !'（这里写你对用户说的话）'.startsWith(said) ? said.slice(0, MAX) : '';
}

module.exports = { MAX, REPLY_START, REPLY_END, replyFormat, replyOf, draftOf };
