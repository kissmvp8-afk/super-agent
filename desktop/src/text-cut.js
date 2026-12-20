'use strict';
// Shortening a sentence for a card or a log line without cutting it in the middle of a word or inside quotes (9th CartPole run: the
// swarm note read 「PPO 在 CartPole-v1 上训 3 万步，SB3 默认超参数对比 RL」 and a lesson card's strategy stopped mid-clause).
//   clause(text, n) -> at most n characters: the text itself when it fits; else up to the last sentence end (。；！？) within n, or the
//   last pause (，、：) when that keeps at least half; else n-1 characters and 「…」. A quote or bracket opened in what is kept and not
//   closed there is cut away before its opening mark when that keeps enough, else closed.
const PAIRS = { '「': '」', '『': '』', '“': '”', '（': '）', '(': ')', '《': '》', '【': '】' };

function balanced(s) {
  const open = [];
  for (const ch of s) {
    if (PAIRS[ch]) open.push({ ch });
    else if (open.length && PAIRS[open.at(-1).ch] === ch) open.pop();
  }
  return open.map(o => o.ch);
}

function clause(text, n) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!Number.isInteger(n) || n < 2 || t.length <= n) return t;
  const head = t.slice(0, n);
  const end = Math.max(...'。；！？;!?'.split('').map(c => head.lastIndexOf(c)));
  const pause = Math.max(...'，、：,:'.split('').map(c => head.lastIndexOf(c)));
  let kept = end >= Math.floor(n / 3) ? head.slice(0, end + 1)
    : pause >= Math.floor(n / 2) ? head.slice(0, pause) + '…'
      : head.slice(0, n - 1).trimEnd() + '…';
  const open = balanced(kept);
  if (open.length) {
    const first = kept.indexOf(open[0]);
    // a few words before the quote are enough to say what it is; otherwise keep the quote and close it
    if (first >= Math.min(6, Math.floor(n / 3))) kept = kept.slice(0, first).replace(/[，、：,:\s]+$/, '') + '…';
    else {
      const closing = open.slice().reverse().map(c => PAIRS[c]).join('');
      const body = kept.replace(/…$/, '');
      kept = body.slice(0, Math.max(1, n - 1 - closing.length)).trimEnd() + '…' + closing;
    }
  }
  return kept.length <= n ? kept : kept.slice(0, n - 1) + '…';
}

// A card's short text without links (17th run: a survey summary cut at 240 characters ended in 「[https://gith」). Markdown links
// keep their words, or become 「出处」 when the words are the address itself; bare addresses go; a link cut off at the end goes too.
const URL_RE = /(?:https?:\/\/|www\.)[^\s<>()（）「」\[\]]*/gi;
function plain(text) {
  return String(text || '')
    .replace(/!?\[([^\]\n]*)\]\(([^)\s]*)\)?/g, (_, words) => (!words.trim() || /^(?:https?:\/\/|www\.)/i.test(words.trim()) ? '出处' : words))
    .replace(/[[(（「]\s*(?:https?:\/\/|www\.)[^\]\n)）」]*(?:[\])）」]|$)/gi, '')
    .replace(URL_RE, '')
    .replace(/(?:出处[\s，、,;；]*){2,}/g, '出处 ')
    .replace(/[ \t]*[（(]\s*[)）]/g, '')
    .replace(/[ \t]+([，。；、,.;:：])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// The first paragraph: a request made from a project card is 「<this floor's goal>\n\n<the card's own words>」 (research-topic.js,
// idea-actions.js); only the goal is the task's name.
function headline(text) {
  return String(text || '').trim().split(/\n\s*\n/)[0].trim();
}

module.exports = { clause, plain, headline };
