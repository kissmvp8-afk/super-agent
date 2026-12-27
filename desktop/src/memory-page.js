'use strict';
// Memory 页（2026-12-22，用户：「我们对用户选择的习惯、喜好的收集，用户在哪里能直接看到呢？」）: everything the app keeps about what the
// user likes, gathered from the six places it lives in, and one way to forget any of it. Nothing is stored here.
//   project    project-store.js    decisions in the current project, kept apart from personal preferences; and its 避坑 (memory.js gotchas)
//   looks      memory.js          colours, look, platform, technology, learned from the user's words and projects
//   scenes     experts.js         tastes for an occasion (做海报时…), learned from a project's choice
//   said       habits.js          the team's rules, and the wishes still being counted
//   choices    model-choices.js   who does each kind of task, where the user changed it
//   decisions  decision-log.js    the 请你定夺 cards answered in the chat
//   allows     permits.js         what no longer asks, after three yeses in a row
// When something new is learned without a question, the page is told once (memory:learned) and can take it back (memory:undo).
const path = require('node:path');
const { budgets } = require('./project-memory');
const { taskLessons, CATEGORY_LABEL } = require('./experience');

const PENDING = 8;                       // learnings that can still be taken back
const SAYS_NO = /^(?:先不|不|取消|暂|算了)/;   // answers kept before the log knew which button says no
const short = words => String(words).replace(/（.*?）/g, '').trim();
const place = folder => (folder ? path.basename(folder) || folder : '所有项目');

function view({ memory, experts, habitStore, modelChoices, decisionLog, permits, names, projectInfo, projectStore }) {
  const current = projectInfo?.();
  return {
    project: current ? { ...projectStore.memoryView(current.folder),
      gotchas: memory.listGotchas(current.folder).map(g => ({ text: g.text, at: g.at })) } : null,
    looks: memory.list(),
    scenes: experts.learnedTastes(),
    said: habitStore.said(),
    choices: modelChoices.cells(names()),
    decisions: decisionLog.all().map(d => ({ folder: d.folder, project: place(d.folder), at: d.at, q: d.q, answer: d.options[d.chosen],
      yes: Number.isInteger(d.no) ? d.chosen !== d.no : !SAYS_NO.test(d.options[d.chosen]) })),
    allows: permits.list().rules.map(r => ({ id: r.id, words: short(r.words), project: place(r.folder), uses: r.uses || 0 })),
  };
}

function register(services) {
  const { handle, send, memory, experts, habitStore, modelChoices, decisionLog, permits } = services;
  const undo = new Map();
  let next = 0;

  const forget = {
    look: item => memory.forget(item.text),
    scene: item => experts.forgetTaste(item.scene, item.text),
    said: item => habitStore.forget(item.text),
    choice: item => modelChoices.forget(item.role, item.kind),
    decision: item => decisionLog.forget(item.folder, item.at),
    allow: item => permits.revokeRule(item.id),
  };

  function announce(words, takeBack) {
    const id = String(++next);
    undo.set(id, takeBack);
    if (undo.size > PENDING) undo.delete(undo.keys().next().value);
    send('memory:learned', { id, words });
  }
  memory.onLearn = change => announce('记下了：' + change.added.slice(0, 2).map(i => i.text).join('、')
    + (change.added.length > 2 ? ' 等 ' + change.added.length + ' 条' : ''), () => memory.unlearn(change));

  function checkProject(revision) {
    const project = services.projectInfo?.();
    if (!project || services.projectStore.memoryRevision(project.folder) !== revision)
      throw new Error('项目或记忆已变动，请刷新后重试。');
    return project;
  }

  handle('memory:page', async preview => {
    if (!preview) return view(services);
    const { stage = 'worker', query, revision } = preview;
    if (typeof query !== 'string' || typeof stage !== 'string' || !Object.hasOwn(budgets, stage)) throw new Error('refused');
    const { folder } = checkProject(revision);
    const entries = services.projectStore.recallMemory(folder, query, budgets[stage]);
    const gotchas = taskLessons(memory, folder, query, stage)
      .map(g => ({ text: g.text, category: CATEGORY_LABEL[g.category], count: g.count }));
    return { entries, gotchas };
  });
  handle('memory:page-forget', async item => {
    if (!item || !Object.hasOwn(forget, item.type)) throw new Error('refused');
    forget[item.type](item);
    return view(services);
  });
  handle('memory:undo', async id => {
    const takeBack = undo.get(id);
    if (!takeBack) return false;
    const changed = takeBack();
    undo.delete(id);
    return changed !== false;
  });

  // An operation that will not ask again from now on (permits.js, the third yes in a row).
  return { checkProject, allowed: rule => announce('以后不再问你：' + short(permits.list().rules.find(r => r.id === rule.id)?.words || ''), () => permits.revokeRule(rule.id)) };
}

module.exports = { register, view };
