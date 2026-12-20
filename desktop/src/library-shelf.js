'use strict';
// 规划 AI 自己查愚公库 (2026-12-19). The user: "我们不需要再搞一个权重，这不是 AI 自己的能力吗？自己去搜需要的角色。"
// So the app no longer pre-picks ten modules by matching words (library.search): it lays the whole library — your own modules and
// the public Yu-Gong directory's modules, roles and lessons — into the planning AI's empty temporary folder as read-only files, and
// puts a names list in the prompt. The AI reads what it needs and picks; the app only checks that every id it wrote is really there
// (super_agent/local_planner.py check_against) and refuses an invented one. A public role the AI suggests is only a suggestion: the
// user clicks 采用 before it joins the team and the plan.
//
//   gather({localLibrary, catalog, team}) -> {modules, roles, lessons}   what is on the shelf (roles: public ones not in the team)
//   forPlanner(shelf)                     -> {candidates, library}       the ids and names the planning backend checks against
//   stage(dir, shelf)                     -> words for the prompt         writes <dir>/library/ (README.md + three .jsonl files)
//   lessonsText(ids, getLesson)           -> words for a write or review prompt: the lessons the outline picked for a module
const fs = require('node:fs');
const path = require('node:path');

const DIR = 'library';
const MAX_ENTRIES = 3000;   // per kind; the backend refuses more (local_planner.MAX_LIBRARY)
const NAMES_LIMIT = 12000;  // characters of the names list in the prompt; the files always have everything
const MAX_LESSONS = 3;      // per module (outline_plans.MAX_LESSONS)
const LESSON_TEXT = 4000;

// Planning steps of the other layers that read the same shelf (A4): a research floor's roadmap and its next round's directions,
// a writing floor splitting a chapter into sections. The 小改动快车道 never does (it plans nothing).
const FLOOR_STEPS = Object.freeze([/^roadmap$/, /^critique$/, /^\d+-split$/]);

const safe = fn => { try { return fn() || []; } catch { return []; } };

function gather({ localLibrary, catalog, team = [] }) {
  const mine = new Set(team.map(r => r.id));
  const modules = [...safe(() => localLibrary.list()), ...safe(() => catalog.list())].slice(0, MAX_ENTRIES)
    .map(m => ({ id: m.id, name: m.name, summary: m.summary || '', tags: m.tags || [], source: m.source === 'local' ? 'local' : 'public' }));
  // a role that can only plan is left out: planning is already under way when the shelf is read (outline_plans.SUGGEST_STEPS)
  const roles = safe(() => catalog.roles()).filter(r => !mine.has(r.id) && r.steps.some(x => x !== 'plan')).slice(0, MAX_ENTRIES)
    .map(r => ({ id: r.id, name: r.name, description: r.description || '', tags: r.tags || [], templates: r.templates || [], steps: r.steps }));
  const lessons = safe(() => catalog.lessons()).slice(0, MAX_ENTRIES)
    .map(l => ({ id: l.id, name: l.name, summary: l.summary || '', when: l.when || '', tags: l.tags || [] }));
  return { modules, roles, lessons };
}

function forPlanner(shelf) {
  return {
    candidates: shelf.modules.map(m => ({ id: m.id, name: m.name, source: m.source })),
    library: { roles: shelf.roles.map(r => ({ id: r.id, name: r.name, steps: r.steps })), lessons: shelf.lessons.map(l => ({ id: l.id, name: l.name })) },
  };
}

const jsonl = list => list.map(e => JSON.stringify(e)).join('\n') + (list.length ? '\n' : '');

const README = `# 可以复用的现成东西（只读）

这个文件夹是软件放进来给你挑的，不要修改。每行一个 JSON。

- modules.jsonl：现成模块。id、name（名称）、summary（说明）、tags（标签）、source（local = 用户自己的模块库，public = 公共库愚公）。
- roles.jsonl：公共库里的角色 / 专家（用户团队里还没有的）。id、name、description（解决什么问题）、tags（什么场合用得上）、
  templates（适用的层：build 开发 / research 研究 / survey 调研 / writing 写作 / ops 运营）、steps（能做的步骤：plan 规划 / write 写 /
  review 检查 / act 写完后补充 / check 再查一遍）。
- lessons.jsonl：公共经验。id、name、summary（解决的问题）、when（什么情况下会碰到）、tags（标签）。

想找什么，就在这几个文件里按名称、说明和标签搜（例如 grep 关键词）。用到的只写 id，id 要照抄，没有合适的就不写，不要编造。
`;

// The names list goes in the prompt in case the AI's program cannot read its folder; cut, not left out, when it is very long.
function namesList(shelf) {
  const kinds = [
    ['现成模块（reuse 用，source 照抄）', shelf.modules, m => m.id + ' ' + m.name + '（' + (m.source === 'local' ? '你的模块库，source=local' : '公共库，source=public') + '）'],
    ['公共角色 / 专家（suggested_roles 用）', shelf.roles, r => r.id + ' ' + r.name],
    ['公共经验（lessons 用）', shelf.lessons, l => l.id + ' ' + l.name],
  ];
  let left = NAMES_LIMIT;
  const out = [];
  for (const [title, list, line] of kinds) {
    if (!list.length) { out.push(title + '：没有'); continue; }
    const rows = [];
    for (const e of list) {
      const row = '- ' + line(e);
      if (left - row.length < 0) break;
      left -= row.length + 1;
      rows.push(row);
    }
    out.push(title + '，共 ' + list.length + ' 个' + (rows.length < list.length ? '，这里只列出前 ' + rows.length + ' 个，其余见文件' : '') + '：\n' + rows.join('\n'));
  }
  return out.join('\n\n');
}

// Writes <dir>/library/. The build planner's prompt (super_agent/local_planner.py) already tells the AI about it and lists the names.
function stage(dir, shelf) {
  const where = path.join(dir, DIR);
  fs.mkdirSync(where, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(where, 'README.md'), README, { mode: 0o600 });
  fs.writeFileSync(path.join(where, 'modules.jsonl'), jsonl(shelf.modules), { mode: 0o600 });
  fs.writeFileSync(path.join(where, 'roles.jsonl'), jsonl(shelf.roles), { mode: 0o600 });
  fs.writeFileSync(path.join(where, 'lessons.jsonl'), jsonl(shelf.lessons), { mode: 0o600 });
  return '';
}

// A layer's own planning (research roadmap and next directions, a writing floor splitting a chapter): the same shelf, read for
// reference only; nothing it picks is checked or recorded.
function floorStep(step) {
  return typeof step === 'string' && FLOOR_STEPS.some(re => re.test(step));
}
function stageForFloor(dir, shelf) {
  if (!shelf.roles.length && !shelf.lessons.length && !shelf.modules.length) return '';
  stage(dir, shelf);
  return '\n\n你的文件夹里有一个只读的 ' + DIR + '/ 目录（先看 ' + DIR + '/README.md）：用户自己的模块库和公共库「愚公」里全部的现成模块、'
    + '公共角色 / 专家和经验，每项有说明和标签。需要时自己去里面搜（例如 grep 关键词）、自己判断用不用。这些只是参考：碰到相关的经验'
    + '或专家要求，按它们的做法来；没有相关的就不用管，也不要在回答里列出它们。读不到这个目录时，下面是名称清单：\n\n' + namesList(shelf);
}

// The lessons the outline picked for a module, read in full and checked against the directory (library.js getLesson), for the AIs
// that write and check it. A lesson that cannot be fetched is skipped and named, never fatal.
async function lessonsText(ids, getLesson) {
  if (!Array.isArray(ids) || !ids.length) return '';
  const parts = [], missing = [];
  for (const id of ids.slice(0, MAX_LESSONS)) {
    try {
      const { text } = await getLesson(id);
      parts.push(text.length > LESSON_TEXT ? text.slice(0, LESSON_TEXT) + '\n（后面略）' : text);
    } catch { missing.push(id); }
  }
  if (!parts.length) return '';
  return '\n\n规划时为这个模块挑的公共经验（来自愚公库，别人踩过并验证过的坑；按它们的「正确做法」做，检查时按它们的「验证标准」查）：\n\n'
    + parts.join('\n\n---\n\n') + (missing.length ? '\n\n（另有 ' + missing.length + ' 条经验暂时下载不了，已略过）' : '');
}

module.exports = { DIR, MAX_ENTRIES, NAMES_LIMIT, MAX_LESSONS, gather, forPlanner, stage, namesList, floorStep, stageForFloor, lessonsText };
