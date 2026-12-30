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

const PENDING = 8;                       // learnings that can still be taken back
const SAYS_NO = /^(?:先不|不|取消|暂|算了)/;   // answers kept before the log knew which button says no
const short = words => String(words).replace(/（.*?）/g, '').trim();
const place = folder => (folder ? path.basename(folder) || folder : '所有项目');

function view({ memory, experts, habitStore, modelChoices, decisionLog, permits, names, projectMemory, activeWorlds }) {
  const recent = decisionLog.all();
  const copies = (activeWorlds?.() || []).filter(w => !recent.some(d => d.folder === w.folder && d.at === w.at));
  return {
    project: projectMemory?.() || null,
    looks: memory.list(),
    scenes: experts.learnedTastes(),
    said: habitStore.said(),
    choices: modelChoices.cells(names()),
    decisions: recent.map(d => ({ folder: d.folder, project: place(d.folder), at: d.at, q: d.q, answer: d.said || d.options[d.chosen],
      yes: Number.isInteger(d.no) ? d.chosen !== d.no : !SAYS_NO.test(d.options[d.chosen]) })).concat(copies.map(w => ({
        ...w, project: place(w.folder), q: '已分叉的历史决定', answer: '查看分支', copy: true }))),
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

  handle('memory:page', async preview => preview && typeof preview.query === 'string'
    ? services.projectMemory(preview) : view(services));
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
  return { allowed: rule => announce('以后不再问你：' + short(permits.list().rules.find(r => r.id === rule.id)?.words || ''), () => permits.revokeRule(rule.id)) };
}

module.exports = { register, view };
