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
// (9th CartPole run) 「与伦理无关」「伦理审批不适用」「用户数据无」: a no right after the word, without a colon, does not count either.
const SAID_NO_AFTER = /^\s*(?:审批|审查|问题|方面|要求)?\s*(?:无关|不适用|不涉及|不需要|无需|N\/?A\b|无(?=$|[，,。；;、\s)）]))/i;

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
    if (!NEGATION.test(before) && !NEGATED_LIST.test(before) && !NEGATED_CLAUSE.test(clauseOf(before)) && !ANSWERED_NO.test(after)
      && !SAID_NO_AFTER.test(after)) return true;
  }
  return false;
}

// An advice item tied to a situation (submitting a paper, human subjects…) is a reminder only where that situation is in play.
// The 3rd CartPole run listed 伦理批件 and 双盲 among a training round's delivery advice. Each topic: the words that mark an
// item as belonging to it, and the words in the goal (or the floor) that bring it in.
// A strict topic (human subjects, wet lab, formal paperwork) keeps an item out wherever that topic is not in play, even when
// another topic of the same item is (7th CartPole run: 「遇伦理批件……双盲泄密」 and the CRediT and 科技部令第 24 号 items still
// came in on a writing floor because they also name 双盲 or 署名). The paperwork topic is in play only when the goal itself
// speaks of submitting, publishing or funding, not merely of writing a paper.
// (9th CartPole run) 「人类」 alone is not people taking part (「超过人类水平」「人类反馈」「人类演示」): only the phrases that are.
const ETHICS_GOAL = ['伦理', '受试者', '被试', '患者', '病人', '临床', '医院', '医疗', '动物', '人类受试者', '人类参与者', '人体', '志愿者', '问卷', '访谈', '隐私', '个人数据', '个人信息',
  '用户数据', '敏感数据', 'IRB', 'IACUC'];
const SITUATIONS = [
  { item: /双盲|匿名化|投稿|顶会|期刊|署名|预印本|审稿|Paper Checklist|OpenReview|截止时间|Broader Impact|利益冲突/i,
    goal: ['论文', '投稿', '期刊', '顶会', '稿件', '发表', '审稿', 'paper', 'NeurIPS', 'ICLR', 'ICML', 'CVPR', 'ACL'], templates: ['writing'] },
  { item: /蛋白印迹|Western blot|凝胶|荧光显微|显微图|显微标尺|印迹 Marker/i, strict: true,
    goal: ['显微', '蛋白', '印迹', '凝胶', '细胞', '荧光', '组织切片', '病理', 'Western'] },
  { item: /伦理|批件|受试者|动物实验|知情同意|隐私|涉密|脱敏|DUA/i, goal: ETHICS_GOAL },
  // the approvals themselves: never a reminder for a study with no people, animals or private data in it
  { item: /伦理(?:审批|审查|委员会|批件|批号|批准)|批件|知情同意|IRB|IACUC|赫尔辛基|3Rs|贝尔蒙|Belmont|受试者隐私|患者隐私/i, strict: true, goal: ETHICS_GOAL },
  { item: /科技部令|国科发|科研失信|CRediT|ICMJE|署名标准/i, strict: true,
    goal: ['投稿', '期刊', '顶会', '发表', '出版', '基金', '资助', '课题申报', '结题', 'NeurIPS', 'ICLR', 'ICML', 'CVPR', 'ACL'] },
];
// (10th CartPole run) The project card handed to the research floor ends with lines the software writes itself: 「楼层：调研层、…」
// 「专家：…、伦理与AI合规…」. An expert's name there is not the topic speaking: 「伦理」 in it brought IRB and IACUC lines into a
// CartPole study. Only the user's topic and background decide which situations are in play.
const OWN_LINE = /^[ \t]*(?:楼层|专家|已定背景（[^）\n]*）)[ \t]*[：:]?.*$/gm;
const ownWords = goal => String(goal || '').replace(OWN_LINE, '');
const inPlay = (s, goal, template) => (s.templates || []).includes(template) || s.goal.some(w => mentions(ownWords(goal), w));
// A must is a hard gate everywhere, except one about a strict topic the project does not touch (an IRB number for a simulation).
function mustApplies(text, { goal = '', template = '' } = {}) {
  return !SITUATIONS.some(s => s.strict && s.item.test(String(text || '')) && !inPlay(s, goal, template));
}
function adviceApplies(text, { goal = '', template = '' } = {}) {
  if (!mustApplies(text, { goal, template })) return false;
  const tied = SITUATIONS.filter(s => s.item.test(String(text || '')));
  const loose = tied.filter(s => !s.strict);
  return !loose.length || loose.some(s => inPlay(s, goal, template));
}
// Whether the topic involves people, animals or private data: the ethics seat of a paper review and the research prompts only
// raise approvals and consent when it does.
const humanSubjects = goal => ETHICS_GOAL.some(w => mentions(ownWords(goal), w));

module.exports = { mentions, adviceApplies, mustApplies, humanSubjects, ownWords };
