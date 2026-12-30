'use strict';
const { writeStateJson } = require('./state-json');
// The user's own roles (docs/desktop-roles.md): a name, a short description (what the planning AI reads to pick a role for a module),
// which steps it is for (做规划 / 写代码 / 检查代码), the user's own requirements for those steps, and optionally which AI and model
// does a step with this role. Kept on this computer in <userData>/custom-roles.json. A role only adds requirements to the app's fixed
// instructions; it never replaces them (super_agent/local_planner.py, super_agent/local_work.py), so a wrong or copied prompt cannot
// make an AI step outside its module, change files while checking or skip the start approval.
//
// Files: a role is exported to and imported from a small text file (.md):
//   ---
//   name: 前端设计师
//   summary: 做页面：无障碍、配色统一
//   steps: 写代码, 检查代码
//   ai: claude/opus          (optional; "claude" alone = its default model)
//   review: antigravity | 审核前端    (optional, one line per step: the role split among several AIs, who does that step and what
//   ---                                  it is about; "自动" lets the app choose)
//   the requirements, as many lines as needed
// A file without the header is taken as the requirements alone; the user fills in the rest before saving.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PROVIDERS = ['claude', 'codex', 'antigravity', 'kimi', 'grok', 'deepseek', 'glm', 'openai-compat'];
// The three fixed jobs, and the two kinds of extra job (a team member beyond the three): act works on a module after the writer and
// before the checker; check checks it with the checker (read only). An extra-job role is only that one kind.
const STEPS = ['plan', 'write', 'review', 'act', 'check'];
const EXTRA = ['act', 'check'];
// How the steps are called on screen and in role files. The two extra jobs got plainer names (2026-11-24); the old ones are still read.
const STEP_WORDS = { plan: '做规划', write: '写代码', review: '检查代码', act: '写完后补充', check: '再查一遍' };
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;           // the same rule as super_agent/outline_plans.py
const OPENCODE_PREFIX = { deepseek: 'deepseek/', glm: 'zhipuai/' };
const ROLE_ID = /^r-[0-9a-f]{16}$/;
const PART_TASK = 80;   // super_agent/outline_plans.py PART_TASK
const LIMITS = { name: 60, summary: 300, prompt: 4000 };
const MAX_ROLES = 10;
const MAX_FILE = 64 * 1024;

class RoleError extends Error {}

function text(value, limit, what, allowEmpty = false) {
  if (typeof value !== 'string') throw new RoleError(what + '必须是文字');
  const v = value.replace(/\r\n?/g, '\n').trim();
  if (!v && !allowEmpty) throw new RoleError(what + '不能是空的');
  if (v.length > limit) throw new RoleError(what + '太长了（最多 ' + limit + ' 个字）');
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(v)) throw new RoleError(what + '里有不能显示的字符');
  return v;
}

function ai(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || !PROVIDERS.includes(value.provider)) throw new RoleError('指定的 AI 不对');
  const model = value.model === undefined || value.model === '' ? null : value.model;
  if (model !== null) {
    if (typeof model !== 'string' || !MODEL.test(model)) throw new RoleError('模型名称只能用字母、数字和 . _ : / -，不能有空格');
    const prefix = OPENCODE_PREFIX[value.provider];
    if (prefix && !model.startsWith(prefix)) throw new RoleError('这一家的模型名称要以 ' + prefix + ' 开头');
  }
  return { provider: value.provider, model };
}

// The role in its one shape, with its id: the first 16 hex digits of the sha256 of its content, so the same role has the same id on
// every computer (and a changed role is a new one; outlines keep the copy they were approved with).
function normalize(input) {
  if (!input || typeof input !== 'object') throw new RoleError('角色写得不对');
  require('./paper-integrity').assertReference([input.name, input.prompt, input.summary, input.parts]);
  // The one-line description is optional for the user: left empty, it is the first line of the requirements.
  if ((input.summary === undefined || input.summary === null || (typeof input.summary === 'string' && !input.summary.trim()))
    && typeof input.prompt === 'string' && input.prompt.trim()) input = { ...input, summary: summaryFrom(input.prompt) };
  const steps = Array.isArray(input.steps) ? STEPS.filter(s => input.steps.includes(s)) : [];
  if (!steps.length || input.steps.length !== steps.length) throw new RoleError('请选这个角色用在哪些步骤（做规划、写代码、检查代码，或额外岗位）');
  if (steps.filter(s => EXTRA.includes(s)).length > 1) throw new RoleError('一个角色的额外工作只能是“写完后补充”或“再查一遍”中的一种');
  const name = text(input.name, LIMITS.name, '角色名称');
  const prompt = text(input.prompt, LIMITS.prompt, '角色的要求');
  const role = { name, summary: text(input.summary, LIMITS.summary, '角色说明'), steps, prompt, ai: ai(input.ai) };
  const split = parts(input.parts, steps);
  if (split) role.parts = split;
  return { id: idOf(role), ...role };
}

// A role split among several AIs: {step: {task, ai}} for the steps that say what they are about or who does them; null when none do.
function parts(value, steps) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !steps.includes(k))) throw new RoleError('角色的分工写得不对');
  const out = {};
  for (const step of steps) {
    const part = value[step];
    if (part === undefined || part === null) continue;
    if (typeof part !== 'object') throw new RoleError('角色的分工写得不对');
    const task = text(part.task === undefined || part.task === null ? '' : part.task, PART_TASK, '“' + STEP_WORDS[step] + '”负责的事', true);
    const who = ai(part.ai);
    if (task || who) out[step] = { task, ai: who };
  }
  return Object.keys(out).length ? out : null;
}

// Who does a step of a role ({provider, model}, or null: the planning AI chooses), and what that step is about ('' when not split).
function roleAi(role, step) {
  const part = role.parts && role.parts[step];
  return (part && part.ai) || role.ai || null;
}
function roleTask(role, step) { return (role.parts && role.parts[step] && role.parts[step].task) || ''; }
function extraStep(role) { return role.steps.find(s => EXTRA.includes(s)) || null; }

// The first line of the requirements, without Markdown marks, as a one-line description.
function summaryFrom(prompt) {
  const line = String(prompt).replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/^[\s#>*\-+\d.、)）]+/, '').trim()).find(Boolean) || '';
  return line.length > 60 ? line.slice(0, 59) + '…' : line;
}

function idOf(role) {
  const pick = j => j && { model: j.model, provider: j.provider };
  const content = { ai: pick(role.ai), name: role.name };
  // left out when the role is not split, so older roles keep their ids (the same as super_agent/outline_plans.py role_id)
  if (role.parts && Object.keys(role.parts).length) {
    content.parts = {};
    for (const s of STEPS) if (role.parts[s]) content.parts[s] = { ai: pick(role.parts[s].ai), task: role.parts[s].task };
  }
  Object.assign(content, { prompt: role.prompt, steps: role.steps, summary: role.summary });
  const canonical = JSON.stringify(content);
  return 'r-' + crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

// ---- files --------------------------------------------------------------------------------------------------------------------
function format(role) {
  const lines = ['---', 'name: ' + role.name, 'summary: ' + role.summary.replace(/\n/g, ' '),
    'steps: ' + role.steps.map(s => STEP_WORDS[s]).join(', ')];
  if (role.ai) lines.push('ai: ' + role.ai.provider + (role.ai.model ? '/' + role.ai.model : ''));
  for (const s of role.steps) {
    const part = role.parts && role.parts[s];
    if (part) lines.push(s + ': ' + (part.ai ? part.ai.provider + (part.ai.model ? '/' + part.ai.model : '') : '自动') + (part.task ? ' | ' + part.task : ''));
  }
  return lines.concat('---', role.prompt, '').join('\n');
}

const STEP_NAMES = { plan: 'plan', write: 'write', review: 'review', act: 'act', check: 'check', 做规划: 'plan', 规划: 'plan',
  写代码: 'write', 写: 'write', 检查代码: 'review', 检查: 'review', '额外岗位·动手': 'act', 动手: 'act', '额外岗位·检查': 'check', 额外检查: 'check',
  写完后补充: 'act', 补充: 'act', 再查一遍: 'check' };

// A file's content as a draft for the page to show (never saved without the user): {name, summary, steps, prompt, ai}.
function parse(content, fileName = '') {
  if (typeof content !== 'string' || content.length > MAX_FILE) throw new RoleError('文件太大了');
  const body = content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const draft = { name: path.basename(fileName).replace(/\.(role\.)?(md|txt)$/i, '').slice(0, LIMITS.name), summary: '', steps: [],
    prompt: body.trim(), ai: null };
  const header = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(body);
  if (!header) return draft;
  draft.prompt = header[2].trim();
  for (const line of header[1].split('\n')) {
    const m = /^\s*([a-z]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!m) { if (line.trim()) throw new RoleError('文件开头的设置看不懂：' + line.trim().slice(0, 40)); continue; }
    const [, key, value] = m;
    if (key === 'name') draft.name = value;
    else if (key === 'summary') draft.summary = value;
    else if (key === 'steps') {
      draft.steps = [];
      for (const word of value.split(/[,，、\s]+/).filter(Boolean)) {
        if (!STEP_NAMES[word]) throw new RoleError('不认识的步骤：' + word);
        if (!draft.steps.includes(STEP_NAMES[word])) draft.steps.push(STEP_NAMES[word]);
      }
    } else if (key === 'ai') {
      if (!value || value === '无' || value === 'none') { draft.ai = null; continue; }
      const at = value.indexOf('/');
      draft.ai = ai({ provider: at < 0 ? value : value.slice(0, at), model: at < 0 ? null : value.slice(at + 1) });
    } else if (STEPS.includes(key)) {
      const bar = value.indexOf('|');
      const who = (bar < 0 ? value : value.slice(0, bar)).trim(), task = bar < 0 ? '' : value.slice(bar + 1).trim();
      const at = who.indexOf('/');
      draft.parts = { ...(draft.parts || {}), [key]: { task, ai: !who || who === '自动' || who === 'auto' ? null
        : ai({ provider: at < 0 ? who : who.slice(0, at), model: at < 0 ? null : who.slice(at + 1) }) } };
    } else throw new RoleError('不认识的设置：' + key);
  }
  return draft;
}

// A file (or pasted text) that already is a role, written in the format above with its steps: read directly, no AI needed. Anything
// else (someone's own prompts in any shape) returns null and goes to the planning AI to be split (main.js, roles:import-team).
function roleFile(content, fileName = '') {
  if (typeof content !== 'string' || !/^\uFEFF?---\r?\n/.test(content)) return null;
  let draft;
  try { draft = parse(content, fileName); } catch { return null; }
  if (!draft.steps.length || !draft.prompt || !draft.name) return null;
  try { normalize(draft); } catch { return null; }
  return { ...draft, summary: draft.summary || summaryFrom(draft.prompt) };
}

// ---- a few common roles to start from (no prompt writing needed; once added they are the user's own to change) ---------------
const STARTERS = [
  { name: '界面设计师', summary: '做页面：清爽好看，手机上也好用', steps: ['write'],
    prompt: '页面简洁，留白充足，同一种操作在各处长得一样；\n按钮和可点的地方至少 44px 高，文字至少 14px；\n手机竖屏也能正常使用，不出现横向滚动；\n出错时用一句大白话告诉用户怎么办。' },
  { name: '测试员', summary: '给每条验收标准补自动测试', steps: ['act'],
    prompt: '给这个模块的每条能自动检查的验收标准写一个自动测试，放在模块文件夹的 tests/ 里；\n测试要能一条命令跑完，并在汇报里写明这条命令；\n不改模块的功能，只补测试；发现功能有问题就在汇报里写清楚。' },
  { name: '安全员', summary: '输入校验、密码和隐私有没有泄露', steps: ['check'],
    prompt: '逐个看用户能输入的地方有没有校验；\n密码、密钥、个人信息不能写进日志、页面源码或提交的文件；\n涉及付款、登录的地方要特别仔细；\n发现问题写清楚在哪个文件哪一行、怎么改。' },
  { name: '文档员', summary: '补一份大白话的使用说明', steps: ['act'],
    prompt: '在模块文件夹里写 README.md：这个模块做什么、怎么打开或运行、常见问题；\n用不懂编程的人也能看懂的话写，少用术语；\n不改模块的代码。' },
  // Split among three AIs, as the user described it: one designs, one reviews the interface, one checks the interfaces between
  // parts. An AI that is not connected is left to the app (main.js offeredRoles), so the role works with any one AI.
  { name: '前端规划师', summary: '动效细腻丝滑：按“状态变化”找问题，规划时定好、检查时把关', steps: ['plan', 'review', 'check'],
    parts: { plan: { task: '设计前端', ai: { provider: 'claude', model: null } },
      review: { task: '审核前端', ai: { provider: 'antigravity', model: null } },
      check: { task: '检查接口', ai: { provider: 'codex', model: null } } },
    prompt: [
      '把界面的动效做到细腻、丝滑的水准。',
      '怎么找：不要按部件去列，按“状态变化”去找。界面上任何东西的状态一变（出现、消失、移动、变大小、换内容、换图标、数值跳动、按下、悬停、加载、完成、出错），都问一句：这个变化用户看得懂吗？是突然跳过去的，还是有来有去、交代清楚了？大到页面切换，小到一个图标、一个数字、一个勾，都在范围里。',
      '好动效的标准：',
      '- 动效是在解释发生了什么：东西从哪来、到哪去、和什么有关，而不是装饰。',
      '- 整个项目一套语言：同一类变化用同一种曲线和节奏，已有的统一下来，不要每处自己发明。',
      '- 克制：快、轻、不抢戏；用户反复做的操作要更快，宁可少动也不乱动。',
      '- 跟手、可打断：拖动和调整大小时直接跟手，动画进行中再次操作也能自然接上。',
      '- 不付性能代价：只动必要的东西，长内容里也要稳定满帧，量过再交付。',
      '- 不引入新问题：不抖、不闪、不重排、不溢出，尊重系统的“减少动态效果”设置。',
      '- 手机、窄窗口、宽屏、深浅色都要成立。',
      '规划时：把这些写进验收标准和技术规则。审核时：逐条对照，发现问题写清楚是哪个状态变化、哪里不对、怎么改。',
      '检查接口时：前端和后端、组件之间传的数据和约定是否一致，加载中、出错、空数据时界面有没有对应的状态。',
    ].join('\n') },
  { name: '严格的检查员', summary: '更挑剔：边界情况、出错时的表现', steps: ['review'],
    prompt: '除了逐条对照验收标准，还要试空输入、超长输入、重复点击、断网等情况；\n出错时页面要有提示，不能白屏或卡住；\n代码里没有用不到的部分和写死的测试数据。' },
].map(r => normalize({ ai: null, ...r }));

// ---- the store ------------------------------------------------------------------------------------------------------------------
class RoleStore {
  constructor(file) {
    this.file = file;
    this.roles = load(file);
  }

  list() { return structuredClone(this.roles); }

  get(id) { return structuredClone(this.roles.find(r => r.id === id) || null); }

  // Save a new role, or a changed one in place of `replaces` (its id changes with its content). Returns the saved role.
  save(input, replaces = null) {
    const role = normalize(input);
    const others = this.roles.filter(r => r.id !== replaces && r.id !== role.id);
    if (others.some(r => r.name === role.name)) throw new RoleError('已经有一个叫“' + role.name + '”的角色了');
    if (others.length >= MAX_ROLES) throw new RoleError('最多 ' + MAX_ROLES + ' 个角色，请先删掉一个');
    const at = this.roles.findIndex(r => r.id === replaces);
    const next = [...others];
    next.splice(at < 0 ? next.length : Math.min(at, next.length), 0, role);
    this.roles = next;
    this._write();
    return { ...role };
  }

  remove(id) {
    const before = this.roles.length;
    this.roles = this.roles.filter(r => r.id !== id);
    if (this.roles.length !== before) this._write();
    return before !== this.roles.length;
  }

  _write() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, this.roles, 2);
  }
}

function load(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, MAX_ROLES)) {
    try {
      const role = normalize(item);
      if (!out.some(r => r.id === role.id || r.name === role.name)) out.push(role);
    } catch { /* a damaged entry is left out */ }
  }
  return out;
}

module.exports = { roleAi, roleTask, extraStep, STARTERS, RoleStore, RoleError, normalize, parse, roleFile, summaryFrom, format, idOf, STEPS, EXTRA, STEP_WORDS, ROLE_ID, MAX_ROLES, LIMITS };
