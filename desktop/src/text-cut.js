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

module.exports = { clause };
