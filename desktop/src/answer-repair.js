'use strict';
// 交回的东西不合格式时只改那一处（2026-12-25，用户「软件在遇到限制时能不能自己更改然后使格式符合要求」）。
// 先照常读；读不了就把原稿和读不了的原因交回给同一家 AI，请它只改那一处，再读一次。改一次还不行才报错，由 mender.js 接着换办法。
// 长短由 AI 自己定，软件不替它删减（2026-12-25，用户「能让ai自己完成的功能我们尽量不要限制或者自己写代码去完成」）。
//   usable(text, read, ask, { signal, task, onRepair }) -> { text, value, fixed }；onRepair(改好了没有)：只给记数用（flow-stats.js）
//     read(text)：读得懂就返回结果，读不懂就抛错，错误里写清是哪一项；ask(prompt)：再问同一家 AI，返回它的文字
// 底线：补不出的数字、出处照实写没有；检查和复核的结论（通过、退回）不许在改格式时变掉，变了就不算数。
const { claimsStopped } = require('./stop-words');

const SHOWN = 400000, TASK = 30000;   // characters of the answer and of the task it was given, sent along

function repairPrompt(text, why, task = '') {
  return ['下面是你刚交回的回答，软件读不了，原因是：' + why + '。',
    '请只改这一处，其余内容一字不动，按原来要求的标记和格式把整份重新交回，标记外面不写别的。',
    '缺的内容只能从原回答和任务材料里补。数字、出处、实测结果没有就照实写没有，不能编；原来判断的通过或退回、同意或反对也不能改。',
    ...(task ? ['当时的任务（只供参考，不用重做）：\n' + (task.length > TASK ? task.slice(0, TASK / 2) + '\n……\n' + task.slice(-TASK / 2) : task)] : []),
    '你刚交回的回答：\n' + text.slice(-SHOWN)].join('\n\n');
}

// Nothing to put right in an empty answer, a chat line, or one that only says it stopped: those are for the next AI (provider-relay.js).
function worthFixing(text) {
  const said = String(text || '').trim();
  return said.includes('{') && !(said.length <= 600 && claimsStopped(said));
}

// How many times the report says no (sent back, failed, disagreed). Putting the format right may never leave fewer.
const NO = /"(?:verdict|stance|result|reply|pass|agree)"\s*:\s*(?:false|"[^"]*(?:changes|disagree|fail|reject|partial|partly|不|未|退|改)[^"]*")/g;
function noes(text) {
  const marked = [...String(text).matchAll(/<<<[A-Z_]+([\s\S]*?)[A-Z_]+>>>/g)].at(-1);
  return ((marked ? marked[1] : String(text)).match(NO) || []).length;
}

async function usable(text, read, ask, { signal, task = '', onRepair = () => {} } = {}) {
  let refused;
  try { return { text, value: await read(text), fixed: false }; } catch (error) { refused = error; }
  signal?.throwIfAborted?.();
  if (!worthFixing(text)) throw refused;
  let next;
  try { next = await ask(repairPrompt(text, String(refused.message || refused).replace(/[。.\s]+$/, ''), task)); } catch (error) {
    if (error?.aborted || signal?.aborted) throw error;
    throw refused;
  }
  signal?.throwIfAborted?.();
  if (noes(next) < noes(text)) { onRepair(false); throw refused; }
  let value;
  try { value = await read(next); } catch (error) { onRepair(false); throw error; }
  onRepair(true);
  return { text: next, value, fixed: true };
}

module.exports = { usable, repairPrompt, worthFixing };
