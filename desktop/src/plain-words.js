'use strict';
// Words the person reads (待你处理, a floor's mail line, a document's error): the markers meant for AIs and the paper's checker
// read as plain words, and sentences joined from pieces lose doubled stops (5th CartPole run: 「补查。。请」 and 「[[S1]]」 in a tip).
//   [[S3]]            -> 出处 3
//   [[notes/a.md]]    -> a.md
//   {{F12}}           -> 实测 12
//   。。 / 。， / ，。 -> one mark
// Only for display: prompts keep the markers, which the AIs and the checks rely on.
function plainWords(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(/\[\[S([1-9]\d*)\]\]/g, '出处 $1')
    .replace(/\[\[([^\[\]\r\n]{1,200})\]\]/g, (_, p) => String(p).split(/[\\/]/).pop())
    .replace(/\{\{F([1-9]\d*)\}\}/g, '实测 $1')
    .replace(/([。！？；])\s*[。．.]+/g, '$1')
    .replace(/[，,]\s*([。！？])/g, '$1')
    .replace(/([。；])\s*[，,]/g, '$1');
}
module.exports = { plainWords };
