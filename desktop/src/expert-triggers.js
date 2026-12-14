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

// 「本研究为纯仿真，不涉及人类受试者」: a clear negation earlier in the same clause also covers a word a few characters later
// (5th CartPole run: the clinical expert came in on 「不涉及人类受试者、动物实验」). Only words that cannot start another phrase.
const NEGATED_CLAUSE = /(?:不涉及|无需|不需要|不包含|不含|没有涉及|无关|不使用|不采集|不招募)/;
const clauseOf = before => before.split(/[。；;！？!?\n，,]/).pop();

function mentions(text, trigger) {
  const hay = String(text || ''), word = String(trigger || '').trim();
  if (!word) return false;
  const ascii = /^[\x20-\x7e]+$/.test(word);
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(ascii ? '(?<![A-Za-z0-9_])' + escaped + '(?![A-Za-z0-9_])' : escaped, 'gi');
  for (const m of hay.matchAll(re)) {
    const before = hay.slice(Math.max(0, m.index - 24), m.index);
    const after = hay.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (!NEGATION.test(before) && !NEGATED_LIST.test(before) && !NEGATED_CLAUSE.test(clauseOf(before)) && !ANSWERED_NO.test(after)) return true;
  }
  return false;
}

// An advice item tied to a situation (submitting a paper, human subjects…) is a reminder only where that situation is in play.
// The 3rd CartPole run listed 伦理批件 and 双盲 among a training round's delivery advice. Each topic: the words that mark an
// item as belonging to it, and the words in the goal (or the floor) that bring it in.
const SITUATIONS = [
  { item: /双盲|匿名化|投稿|顶会|期刊|署名|预印本|审稿|Paper Checklist|OpenReview|截止时间|Broader Impact|利益冲突/i,
    goal: ['论文', '投稿', '期刊', '顶会', '稿件', '发表', '审稿', 'paper', 'NeurIPS', 'ICLR', 'ICML', 'CVPR', 'ACL'], templates: ['writing'] },
  { item: /蛋白印迹|Western blot|凝胶|荧光显微|显微图|显微标尺|印迹 Marker/i,
    goal: ['显微', '蛋白', '印迹', '凝胶', '细胞', '荧光', '组织切片', '病理', 'Western'] },
  { item: /伦理|批件|受试者|动物实验|知情同意|隐私|涉密|脱敏|DUA/i,
    goal: ['伦理', '受试者', '患者', '病人', '临床', '医院', '医疗', '动物', '人类', '志愿者', '问卷', '访谈', '隐私', '个人数据', '个人信息', '用户数据', '敏感数据', 'IRB', 'IACUC'] },
];
function adviceApplies(text, { goal = '', template = '' } = {}) {
  const tied = SITUATIONS.filter(s => s.item.test(String(text || '')));
  return !tied.length || tied.some(s => (s.templates || []).includes(template) || s.goal.some(w => mentions(goal, w)));
}

module.exports = { mentions, adviceApplies };
