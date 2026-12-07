'use strict';
// Wire contract shared verbatim with module-library/submission.cjs and Yu-Gong.
const FIELDS = Object.freeze({ type: '提交类型', problem: '解决了什么问题', reproduction: '怎么复现解决过程' });
const TYPES = Object.freeze({ module: '模块', role: '角色 / 专家', lesson: '经验' });
const MARKER = 'super-agent-submission';
const FEEDBACK = 'super-agent-submission-check';
const PATH = /^(modules\/m-[0-9a-f]{16}\.json|roles\/r-[0-9a-f]{16}\.json|lessons\/[0-9a-f]{20}\.md)$/;
function issues(value, type) {
  const errors = [];
  for (const [field, label] of Object.entries(FIELDS)) {
    if (!value || typeof value[field] !== 'string' || !value[field].trim()) errors.push({ field, reason: '缺少「' + label + '」' });
    else if (value[field].length > 4000 || /[\u0000-\u0008\u000b-\u001f]/.test(value[field])) errors.push({ field, reason: '「' + label + '」格式不对或超过 4000 字' });
  }
  if (value && value.type && value.type !== type) errors.push({ field: 'type', reason: '「提交类型」应为 ' + type });
  if (value && Object.keys(value).some(k => !Object.hasOwn(FIELDS, k))) errors.push({ field: 'submission', reason: '提交说明只能有 type、problem、reproduction 三项' });
  return errors;
}
function validate(value, type) {
  const errors = issues(value, type);
  if (errors.length) throw new Error(errors.map(e => e.reason).join('；'));
  return { type: value.type.trim(), problem: value.problem.trim(), reproduction: value.reproduction.trim() };
}
function block(value, marker = MARKER) {
  // Escape comment delimiters without changing the parsed text.
  return '<!-- ' + marker + '\n' + JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e') + '\n-->';
}
function blocks(text, marker = MARKER) {
  return [...text.matchAll(new RegExp('<!-- ' + marker + '\\n([\\s\\S]*?)\\n-->', 'g'))].map(m => JSON.parse(m[1]));
}
function bodyHash(text) { return require('node:crypto').createHash('sha256').update(text === null ? '' : text).digest('hex'); }
function words(value) {
  return Object.entries(FIELDS).map(([key, label]) => label + '：\n' + (key === 'type' ? TYPES[value.type] : value[key])).join('\n\n');
}
function prBody(file, submission, description) {
  return words(submission) + '\n\n' + block({ file, submission }) + '\n\n' + description
    + '\n\n由 Super Agent 提交：脱敏内容和提交说明已经本人确认，同意按 MIT 许可证公开；请维护方审查后再合并。\n';
}
function lessonFile(text, submission) { return block(validate(submission, 'lesson')) + '\n\n' + text + '\n'; }
function readLesson(raw) {
  const values = blocks(raw);
  if (values.length !== 1 || !raw.startsWith('<!-- ' + MARKER + '\n')) throw new Error('经验开头需要一份提交说明（提交类型、解决了什么问题、怎么复现解决过程）');
  return { submission: values[0], text: raw.slice(raw.indexOf('\n-->') + 4).trim() };
}
module.exports = { bodyHash, FIELDS, TYPES, MARKER, FEEDBACK, PATH, issues, validate, block, blocks, words, prBody, lessonFile, readLesson };
