'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { projectId } = require('./attention');
const { topicPlan } = require('./research-topic');
const { options: paperOptions } = require('./paper');
const { background } = require('./idea-guide');
const { PROJECT, PLANNER, guidance } = require('./guide-experts');
const { noteName } = require('./obsidian');
const { roleTask } = require('./custom-roles');
const { hash } = require('./experts');
const { transferIdea } = require('./floor-mail');

function handoff(c) {
  return c.title + '：' + (c.facts.first?.value || c.facts.problem?.value || c.understanding) + '。\n\n' + background(c);
}

function transfer({ building, backend, folderFor, receive, settings }) {
  return async c => {
    const from = folderFor(c.scope), to = folderFor(c.redirect.project);
    if (!from || !to || !fs.existsSync(to)) throw new Error('请先接回要转入的项目文件夹');
    const items = await backend().request('request.list', { folder: from, all: true });
    if (items.length) throw new Error('这个项目已经有任务，不能作为刚建的空项目归档');
    const card = receive({ ...c, target: c.redirect.project }, to, c.redirect.project);
    transferIdea(building.floors, from, to, c, card);
    settings.setProject(to);
    return { folder: to, project: c.redirect.project, name: path.basename(to), request: null, intake: { id: card.id, version: card.version } };
  };
}

// All paths and destinations come from the main process. The client confirms a revision, never a folder or a new seed.
function planter({ building, backend, folderFor, home, settings, log, notify, publish, projectStore = null, attachReferences = () => {}, receive }) {
  async function publishOnce(c, folder, save) {
    if (c.options.repo === null || c.target || c.repoAttempted) return;
    c.repoAttempted = true;
    save();
    try { c.github = await publish(folder, c.options.repo || c.repo || c.title, c.understanding); }
    catch { c.githubError = '项目已建好。GitHub 仓库可以在项目里重新连接。'; }
    save();
  }
  return async (c, save) => {
    let folder = c.target && folderFor(c.target);
    if (c.target && !folder) throw new Error('原项目未连接，接回后可以继续交接');
    if (!folder) {
      const root = home();
      fs.mkdirSync(root, { recursive: true });
      if (fs.lstatSync(root).isSymbolicLink()) throw new Error('项目位置是链接，请在电脑核对');
      if (!c.folder) {
        const base = noteName(c.title).replace(/[. ]+$/, '') || '新项目';
        let name = base;
        for (let i = 2; ; i++) {
          try {
            folder = path.join(root, name);
            fs.mkdirSync(folder);
            break;
          } catch (err) {
            if (err.code !== 'EEXIST') throw err;
            name = base + ' ' + i;
          }
        }
        c.folder = folder;
        save();
      } else folder = c.folder;
      if (path.dirname(folder) !== root || !fs.existsSync(folder) || fs.lstatSync(folder).isSymbolicLink())
        throw new Error('上次创建的项目位置已改变，请先在电脑核对');
      settings.setProject(folder);
    }
    if (!c.scope) {
      if (!receive) throw new Error('项目总管尚未连接，交接资料已保留，请稍后重试');
      const card = receive(c, folder, projectId(folder));
      building.experts.seat(folder, card.id, PROJECT);
      await publishOnce(c, folder, save);
      notify(folder, null);
      return { folder, project: projectId(folder), name: path.basename(folder), request: null,
        intake: { id: card.id, version: card.version }, github: c.github || null, githubError: c.githubError || null };
    }
    const body = handoff(c);
    const floors = building.floors;
    let request;
    const primaryGoal = c.facts.first?.value || c.facts.problem?.value || c.understanding;
    if (c.research && (!c.target || c.establish)) {
      const plan = topicPlan(primaryGoal);
      if (c.topic?.directions) plan.directions = c.topic.directions;
      if (c.attachmentKey) plan.attachmentKey = c.attachmentKey;
      for (const t of plan.tasks) t.text += '\n\n' + body;
      const result = await building.topics.confirm(folder, plan, paperOptions(c.topic || {}));
      request = floors.floor(folder, result.floors[0]).seed;
    } else {
      if (c.addFloor && !c.placedFloor) {
        const existing = floors.data.projects[folder]?.floors.find((f) => f.idea === c.id);
        if (existing) c.placedFloor = existing.id;
        else {
          const ids = (await backend().request('request.list', { folder, all: true })).map((i) => i.id);
          [c.placedFloor] = floors.add(folder, [{ template: c.addFloor, goal: primaryGoal, idea: c.id }], {
            requestIds: ids,
          });
        }
        save();
      }
      const floor = c.placedFloor || c.floor || null;
      building.checkFloor(folder, floor);
      const [item] = await backend().request('request.submit_suggestions', {
        folder,
        message_id: 'idea:' + c.id,
        suggestions: [{ index: 0, text: body }],
      });
      request = item.id;
      if (c.attachmentKey) attachReferences(c.attachmentKey, request);
      if (!floors.floorOf(folder, request))
        await building.placed(folder, item, floor || (c.research ? null : 'f-default'));
    }
    building.experts.seat(folder, c.id, PROJECT);
    for (const p of c.experts) building.experts.seat(folder, request, p.id);
    // Only a project coordinator's confirmed card becomes the standing project brief and a planning request.
    // Only fields still blank are filled: a brief the person already wrote for an existing project stays as it is.
    if (projectStore && typeof projectStore.setBrief === 'function') {
      try {
        const existingBrief = projectStore.get(folder)?.brief || {};
        const text = v => (Array.isArray(v) ? v.join('；') : typeof v === 'string' ? v : '').trim();
        const goal = existingBrief.goal || [c.understanding, text(c.facts?.problem?.value)].filter(Boolean).join('：').slice(0, 300);
        const verify = existingBrief.verify || text(c.facts?.success?.value).slice(0, 1000);
        const redlines = existingBrief.redlines || (text(c.facts?.skip?.value) ? '先不做：' + text(c.facts.skip.value) : '');
        if ((goal && !existingBrief.goal) || (verify && !existingBrief.verify) || (redlines && !existingBrief.redlines)) {
          projectStore.setBrief(folder, { goal, verify, redlines, extra: existingBrief.extra || '' });
        }
        if (typeof projectStore.saveMemory === 'function') {
          for (const src of (c.sources || []).slice(0, 6)) {
            projectStore.saveMemory(folder, { source: 'idea', addDecision: '立项参考资料：' + src });
          }
          for (const corr of (c.corrections || []).slice(0, 4)) {
            if (typeof corr === 'string' && corr.trim()) {
              projectStore.saveMemory(folder, { source: 'idea', addDecision: '用户立项纠正（避免重复误解）：' + corr.trim() });
            }
          }
        }
      } catch { /* non-fatal handoff enrichment */ }
    }
    log(folder, {
      role: 'coordinator',
      kind: 'idea-handoff',
      ideaRef: { id: c.id, version: c.version + 1 },
      text: body,
      requestId: request,
      route: { requestId: request },
      dedupeKey: 'idea:' + c.id,
    });
    // Publishing is an optional, separately selected action. An indeterminate remote result must not be replayed after a crash.
    await publishOnce(c, folder, save);
    notify(folder, request);
    return {
      folder,
      project: projectId(folder),
      name: path.basename(folder),
      request,
      github: c.github || null,
      githubError: c.githubError || null,
    };
  };
}

function migratePlanRoles(experts, roles) {
  if (!roles.length) return;
  const ledger = (experts.data.ledger[PLANNER] ??= { uses: {}, blocks: {}, learned: [], pending: {} });
  for (const role of roles) {
    const stamp = hash([role.name, role.prompt, role.summary, roleTask(role, 'plan')].join('\n'));
    if ((ledger.migrated ||= {})[role.id] === stamp) continue;
    // Keep model pins out of the apartment. A role's words remain editable in Obsidian.
    for (const line of (role.prompt || '').split(/\r?\n/).filter(Boolean)) {
      for (let i = 0; i < line.length; i += 340) {
        const text = line.slice(i, i + 340);
        if (!ledger.learned.some((k) => k.text === text && k.source === '规划角色：' + role.name))
          ledger.learned.push({ text, source: '规划角色：' + role.name });
      }
    }
    experts.rememberTaste(
      PLANNER,
      '场合：规划（' +
        role.name +
        '） · ' +
        (roleTask(role, 'plan') || role.summary || role.name) +
        ' · 用于：所有项目',
    );
    ledger.migrated[role.id] = stamp;
    experts.save();
  }
}

function plannerNotes(experts, folder, request, role) {
  if (!experts.seat(folder, request, PLANNER)) return '';
  migratePlanRoles(experts, role ? [role] : []);
  const p = guidance(experts, PLANNER, experts.projectLabel(folder));
  const personal = experts.get(PLANNER);
  p.knowledge = personal.knowledge
    .filter((k) => !k.source.startsWith('规划角色：') || k.source === '规划角色：' + role?.name)
    .map((k) => k.text);
  p.tastes = p.tastes.filter(
    (line) => !line.startsWith('场合：规划（') || line.startsWith('场合：规划（' + role?.name + '）'),
  );
  return (
    (role ? '\n这次规划按用户定的角色「' + role.name + '」来做。' : '') +
    '\n规划专家的工作笔记：' +
    JSON.stringify(p) +
    '\n只负责怎么做。有已定背景时，把每一条成功标准原文放到负责模块的 criteria.text，' +
    '不要重新问给谁用、怎么算成功或第一版范围。每个模块职责独立，只问仍缺的事，一次最多两个问题。'
  );
}
module.exports = { handoff, planter, transfer, migratePlanRoles, plannerNotes };
