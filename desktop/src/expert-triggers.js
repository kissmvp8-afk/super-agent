'use strict';
// Whether a request's words call an expert in by one of its triggers (experts.js match, idea-guide.js project cards).
// A plain substring test brought the biomedical expert into a CartPole topic whose brief said 「不涉及伦理审批」, and short
// English triggers matched inside other words (ML in HTML). So: an ASCII trigger must stand as a word, and a mention right after
// a negation (不 / 无 / 没有 / 不涉及 / 无需 / 非) does not count. Another mention elsewhere in the text still does.
const NOT = '(?:不|无|没有|无需|不需要|不涉及|不用|非|without|no|not)';
const NEGATION = new RegExp(NOT + '\\s*$', 'i');
// 「不涉及受试者、伦理」: the negation can sit before an earlier item of the same list.
const NEGATED_LIST = new RegExp(NOT + '\\s*(?:[^、，,。；;！？\\s]{1,10}\\s*[、,和与或及]\\s*)+$', 'i');

// 「伦理：不涉及」「受试者：无」: a field answered no right after the word does not count either.
const ANSWERED_NO = /^\s*(?:审批|审查)?\s*[：:]\s*(?:无|否|不涉及|不需要|无需|没有|N\/?A\b|none\b|no\b)/i;

function mentions(text, trigger) {
  const hay = String(text || ''), word = String(trigger || '').trim();
  if (!word) return false;
  const ascii = /^[\x20-\x7e]+$/.test(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(ascii ? '(?<![A-Za-z0-9_])' + escaped + '(?![A-Za-z0-9_])' : escaped, 'gi');
  for (const m of hay.matchAll(re)) {
    const before = hay.slice(Math.max(0, m.index - 24), m.index);
    const after = hay.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (!NEGATION.test(before) && !NEGATED_LIST.test(before) && !ANSWERED_NO.test(after)) return true;
  }
  return false;
}

module.exports = { mentions };
