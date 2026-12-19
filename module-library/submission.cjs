'use strict';
// Wire contract shared verbatim with module-library/submission.cjs and Yu-Gong.
const FIELDS = Object.freeze({ type: '提交类型', problem: '解决了什么问题', reproduction: '怎么复现解决过程' });
const TYPES = Object.freeze({ module: '模块', role: '角色 / 专家', lesson: '经验' });
const MARKER = 'super-agent-submission';
const FEEDBACK = 'super-agent-submission-check';
const PATH = /^(modules\/m-[0-9a-f]{16}\.json|roles\/r-[0-9a-f]{16}\.json|lessons\/[0-9a-f]{20}\.md)$/;
// Contributor-facing format (CONTRIBUTING.md): one kind per PR, a fixed title, and a fixed lesson body.
const TAGS = Object.freeze({ module: '模块', role: '角色', lesson: '经验' });
const MAX_FILES = 20;
const TITLE_LIMIT = 60;
const LESSON_SECTIONS = Object.freeze(['触发场景', '常见误区', '正确做法', '验证标准']);
// A lesson may also carry search tags (optional, so older lessons stay valid): at most 8, each 1 to 20 characters, no repeats.
// They go into the public directory so that a planning AI reading it can find the lesson.
const TAG_LIMITS = Object.freeze({ count: 8, length: 20 });
function tagIssues(tags) {
  if (tags === undefined) return [];
  if (!Array.isArray(tags) || tags.length > TAG_LIMITS.count) return [{ field: 'tags', reason: '「标签」最多 ' + TAG_LIMITS.count + ' 个' }];
  if (tags.some(t => typeof t !== 'string' || !t.trim() || t.trim().length > TAG_LIMITS.length || /[\u0000-\u001f]/.test(t))) {
    return [{ field: 'tags', reason: '每个「标签」要是 1 到 ' + TAG_LIMITS.length + ' 个字' }];
  }
  if (new Set(tags.map(t => t.trim())).size !== tags.length) return [{ field: 'tags', reason: '「标签」不能重复' }];
  return [];
}
function lessonIssues(text) {
  const errors = [], lines = String(text).split('\n');
  const title = /^# (\S.*)$/.exec(lines[0] || '');
  if (!title) errors.push({ field: 'lesson', reason: '经验正文第一行要是「# 标题」' });
  else if (title[1].trim().length > TITLE_LIMIT) errors.push({ field: 'lesson', reason: '经验标题最多 ' + TITLE_LIMIT + ' 字' });
  const heads = [], bodies = [];
  let fenced = false;
  for (const line of lines.slice(1)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (!fenced && /^#{1,2}\s/.test(line)) { heads.push(line.replace(/^#+\s*/, '').trim()); bodies.push(''); }
    else if (heads.length) bodies[bodies.length - 1] += line.trim();
    else if (line.trim()) errors.push({ field: 'lesson', reason: '经验标题和「## 触发场景」之间不能有其他文字' });
  }
  if (heads.join('|') !== LESSON_SECTIONS.join('|')) {
    errors.push({ field: 'lesson', reason: '经验正文要依次有且只有四节：' + LESSON_SECTIONS.map(h => '「## ' + h + '」').join('、') });
  } else bodies.forEach((b, i) => { if (!b) errors.push({ field: 'lesson', reason: '经验的「' + LESSON_SECTIONS[i] + '」一节不能为空' }); });
  return errors.filter((e, i) => errors.findIndex(x => x.reason === e.reason) === i);
}
function titleFor(type, count, topic) { return '[' + TAGS[type] + (count > 1 ? '×' + count : '') + '] ' + topic; }
// types: the kind of every shared file in the PR, one entry per file.
function titleIssues(title, types) {
  const errors = [], kinds = [...new Set(types)];
  if (kinds.length > 1) errors.push({ field: 'kind', reason: '一个 PR 只能交一类（模块、角色或经验），这次混了 ' + kinds.map(k => TAGS[k]).join('、') });
  if (types.length > MAX_FILES) errors.push({ field: 'count', reason: '一个 PR 最多交 ' + MAX_FILES + ' 份，这次有 ' + types.length + ' 份，请拆成几个 PR' });
  const m = /^\[(模块|角色|经验)(?:×([1-9][0-9]*))?\] (\S.*)$/.exec(String(title || ''));
  const example = kinds.length === 1 ? titleFor(kinds[0], types.length, '一句话说明主题') : '[经验] 一句话说明主题';
  if (!m) errors.push({ field: 'title', reason: 'PR 标题格式应为「' + example + '」' });
  else {
    if (kinds.length === 1 && m[1] !== TAGS[kinds[0]]) errors.push({ field: 'title', reason: 'PR 标题的类别应为「[' + TAGS[kinds[0]] + '…]」' });
    const n = m[2] ? Number(m[2]) : 1;
    if (n !== types.length || (types.length === 1 && m[2])) errors.push({ field: 'title', reason: 'PR 标题的份数和实际不符，应为「' + example + '」' });
    if (m[3].trim().length > TITLE_LIMIT) errors.push({ field: 'title', reason: 'PR 标题的主题最多 ' + TITLE_LIMIT + ' 字' });
  }
  return errors;
}
function issues(value, type) {
  const errors = [];
  for (const [field, label] of Object.entries(FIELDS)) {
    if (!value || typeof value[field] !== 'string' || !value[field].trim()) errors.push({ field, reason: '缺少「' + label + '」' });
    else if (value[field].length > 4000 || /[\u0000-\u0008\u000b-\u001f]/.test(value[field])) errors.push({ field, reason: '「' + label + '」格式不对或超过 4000 字' });
  }
  if (value && value.type && value.type !== type) errors.push({ field: 'type', reason: '「提交类型」应为 ' + type });
  const extra = type === 'lesson' ? ['tags'] : [];
  if (value && Object.keys(value).some(k => !Object.hasOwn(FIELDS, k) && !extra.includes(k))) {
    errors.push({ field: 'submission', reason: '提交说明只能有 type、problem、reproduction 三项' + (extra.length ? '（经验另可带 tags）' : '') });
  }
  if (value && type === 'lesson') errors.push(...tagIssues(value.tags));
  return errors;
}
function validate(value, type) {
  const errors = issues(value, type);
  if (errors.length) throw new Error(errors.map(e => e.reason).join('；'));
  const clean = { type: value.type.trim(), problem: value.problem.trim(), reproduction: value.reproduction.trim() };
  if (value.tags !== undefined) clean.tags = value.tags.map(t => t.trim());
  return clean;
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
  const shown = Object.entries(FIELDS).map(([key, label]) => label + '：\n' + (key === 'type' ? TYPES[value.type] : value[key]));
  if (Array.isArray(value.tags) && value.tags.length) shown.push('标签：\n' + value.tags.join('、'));
  return shown.join('\n\n');
}
// The same submission, with the same tags in the same order (tags are optional; none and [] are not the same).
function sameSubmission(a, b) {
  return Object.keys(FIELDS).every(k => a[k] === b[k]) && JSON.stringify(a.tags) === JSON.stringify(b.tags);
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
module.exports = { TAGS, TAG_LIMITS, tagIssues, sameSubmission, MAX_FILES, LESSON_SECTIONS, lessonIssues, titleFor, titleIssues, bodyHash, FIELDS, TYPES, MARKER, FEEDBACK, PATH, issues, validate, block, blocks, words, prBody, lessonFile, readLesson };
