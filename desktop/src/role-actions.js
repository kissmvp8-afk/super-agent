'use strict';
// IPC actions for 团队规矩 (habits.js), 自定义角色 (custom-roles.js), and 公共模块/角色分享 (share.js, library.js).

const fs = require('node:fs');
const path = require('node:path');
const habits = require('./habits');
const customRoles = require('./custom-roles');
const share = require('./share');
const library = require('./library');
const providers = require('./providers');

function register({
  handle, app, dialog, shell, getWindow,
  settings, habitStore, roleStore, localLibrary, catalog,
  roleDrafts, shareDrafts, publicShares,
  appState, planningRole, roleProvider,
  requireBackend, backendCall, saveAccepted,
  runAI, secretOf, agents, critic, ready, resolveProgram,
}) {
  const habitCall = fn => {
    try { fn(); } catch (error) { if (error instanceof habits.HabitError) throw new Error(error.message); throw error; }
    return appState();
  };

  handle('habits:keep', async (text, key) => {
    if (typeof text !== 'string' || (key !== null && typeof key !== 'string')) throw new Error('refused');
    return habitCall(() => habitStore.keep(text, key));
  });
  handle('habits:dismiss', async key => {
    if (typeof key !== 'string') throw new Error('refused');
    return habitCall(() => habitStore.dismiss(key));
  });
  handle('habits:remove', async text => {
    if (typeof text !== 'string') throw new Error('refused');
    return habitCall(() => habitStore.removeRule(text));
  });

  handle('roles:save', async (input, replaces) => {
    if (replaces !== null && (typeof replaces !== 'string' || !customRoles.ROLE_ID.test(replaces))) throw new Error('refused');
    try {
      const saved = roleStore.save(input, replaces);
      if (replaces && settings.planRole === replaces) settings.setPlanRole(saved.steps.includes('plan') ? saved.id : null);
      if (saved.steps.includes('plan') && !planningRole()) settings.setPlanRole(saved.id);
      return { saved, state: appState() };
    } catch (error) {
      if (error instanceof customRoles.RoleError) throw new Error(error.message);
      throw error;
    }
  });

  handle('roles:remove', async id => {
    if (typeof id !== 'string' || !customRoles.ROLE_ID.test(id)) throw new Error('refused');
    const role = roleStore.get(id);
    if (!role) return appState();
    const answer = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['删除', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '删除角色「' + role.name + '」？', detail: '已经确认的大纲里存着它当时的副本，不受影响。',
    });
    if (answer.response !== 0) return appState();
    roleStore.remove(id);
    if (settings.planRole === id) settings.setPlanRole((roleStore.list().find(r => r.steps.includes('plan')) || { id: null }).id);
    return appState();
  });

  handle('team:critics', async ids => {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('refused');
    settings.setCritics(ids);
    return appState();
  });

  handle('roles:plan', async id => {
    if (id !== null && (typeof id !== 'string' || !(roleStore.get(id) || { steps: [] }).steps.includes('plan'))) throw new Error('refused');
    settings.setPlanRole(id);
    return appState();
  });

  handle('roles:import-team', async pasted => {
    const direct = [];
    const parts = [];
    if (typeof pasted === 'string' && pasted.trim()) {
      const role = customRoles.roleFile(pasted);
      if (role) direct.push(role); else parts.push(pasted);
    } else {
      const result = await dialog.showOpenDialog(getWindow(), {
        title: '导入角色', buttonLabel: '导入', properties: ['openFile', 'multiSelections'],
        filters: [{ name: '文字文件', extensions: ['md', 'txt', 'json', 'yaml', 'yml', 'mdc', 'prompt'] }],
      });
      if (result.canceled || !result.filePaths.length) return null;
      if (result.filePaths.length > 20) throw new Error('一次最多导入 20 个文件');
      for (const file of result.filePaths) {
        const stat = fs.statSync(file);
        if (!stat.isFile()) continue;
        if (stat.size > 100 * 1024) throw new Error('「' + path.basename(file) + '」太大了（每个最多 100 KB）');
        const content = fs.readFileSync(file, 'utf8');
        const role = customRoles.roleFile(content, file);
        if (role) direct.push(role); else parts.push('=== 文件：' + path.basename(file) + ' ===\n' + content);
      }
    }
    const read = direct.map(r => ({ ...r, why: '是现成的角色文件，直接读出来的' }));
    if (!parts.length) return { roles: read, by: null };
    const text = parts.join('\n\n');
    if (text.length > 60000) throw new Error('内容太长了（最多 60000 个字），请分几次导入');
    const id = roleProvider('plan', '做规划');
    const ask = await requireBackend().request('team.prompt', { text });
    const result = await runAI(id, ask.prompt, { purpose: '整理导入的团队角色', secret: secretOf(id), model: providers.modelFor(id, 'normal') });
    const parsed = await requireBackend().request('team.parse', { output: result.tail });
    return { roles: read.concat(parsed.roles), by: providers.provider(id).name };
  });

  handle('roles:export', async id => {
    const role = typeof id === 'string' ? roleStore.get(id) : null;
    if (!role) throw new Error('refused');
    const result = await dialog.showSaveDialog(getWindow(), {
      title: '导出角色', buttonLabel: '导出', defaultPath: path.join(app.getPath('documents'), role.name.replace(/[\\/:*?"<>|]/g, '_') + '.md'),
      filters: [{ name: '角色文件', extensions: ['md'] }],
    });
    if (result.canceled || !result.filePath) return { exported: false };
    fs.writeFileSync(result.filePath, customRoles.format(role), { mode: 0o644 });
    return { exported: true, file: result.filePath };
  });

  handle('roles:share-prepare', async id => {
    const role = typeof id === 'string' ? roleStore.get(id) : null;
    if (!role) throw new Error('refused');
    const have = agents().map(a => a.id);
    const checker = settings.roles.plan && have.includes(settings.roles.plan) ? critic(settings.roles.plan) : have[0];
    const runAi = checker ? async (prompt, cwd) => (await runAI(checker, prompt, {
      purpose: '检查分享角色 · ' + role.name, mode: 'review', cwd, model: null, secret: secretOf(checker) })).tail : null;
    let result;
    try {
      result = await share.desensitizeRole(role, { runAi });
    } catch (error) {
      if (error instanceof share.ShareError || error instanceof library.LibraryError) throw new Error(error.message);
      throw error;
    }
    const prepared = await publicShares.prepare('role', result.role);
    roleDrafts.set(id, { role: result.role, submission: prepared.submission });
    return {
      role: result.role, submission: prepared.submission, redactions: result.redactions,
      ai: { ...result.ai, provider: checker ? providers.provider(checker).name : null },
      blocked: result.blocked,
    };
  });

  handle('roles:share-upload', async id => {
    const draft = typeof id === 'string' ? roleDrafts.get(id) : null;
    if (!draft) throw new Error('请先看一下脱敏后的内容');
    const answer = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['提交', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '把角色「' + draft.role.name + '」提交到公共库？',
      detail: '提交的就是你刚才看到的脱敏后的内容，会以你的 GitHub 账号提交一个合并请求；“由谁来做”不会分享。\n'
        + '仓库主人审核通过后，它会按 MIT 许可证公开：任何人都可以使用、修改和再分享。\n\n' + require('./public-submission').words(draft.submission)
        + '\n\n提交即确认：\n' + share.CHECKLIST.map(c => '· ' + c).join('\n'),
    });
    if (answer.response !== 0) return { uploaded: false };
    const result = await publicShares.upload('role', draft.role, draft.submission);
    roleDrafts.delete(id);
    return { uploaded: true, url: result.url };
  });

  handle('roles:public', async () => {
    const refreshed = await catalog.refresh();
    const mine = new Set(roleStore.list().map(r => r.id));
    return { roles: catalog.roles().map(r => ({ ...r, mine: mine.has(r.id) })), error: refreshed.error || null };
  });

  handle('roles:adopt', async id => {
    if (typeof id !== 'string' || !customRoles.ROLE_ID.test(id)) throw new Error('refused');
    let role;
    try { role = await catalog.getRole(id); } catch (error) { throw new Error(error.message); }
    if (!role) throw new Error('公共库里没有这个角色了');
    try {
      roleStore.save(role);
    } catch (error) {
      if (error instanceof customRoles.RoleError) throw new Error(error.message);
      throw error;
    }
    return appState();
  });

  handle('module:share-prepare', async (request, module) => {
    if (typeof request !== 'string' || !Number.isInteger(module)) throw new Error('refused');
    const state = await backendCall('work.state', { request });
    const m = state && state.modules[module];
    if (!m || !m.done) throw new Error('这个模块还没验收通过');
    await saveAccepted(request);
    const saved = localLibrary.find(request, module);
    if (!saved) throw new Error('这个模块没有自己的文件，没有可以分享的');
    const reviewer = m.dispatch.review;
    const runAi = ready(reviewer.provider) ? async (prompt, cwd) => (await runAI(reviewer.provider, prompt, {
      purpose: '检查分享模块 · ' + m.name, mode: 'review', cwd, model: reviewer.model, secret: secretOf(reviewer.provider) })).tail : null;
    const result = await share.desensitize(localLibrary.get(saved.id), { runAi });
    const prepared = await publicShares.prepare('module', result.package);
    shareDrafts.set(request + '/' + module, { from: saved.id, package: result.package, submission: prepared.submission });
    return {
      submission: prepared.submission, name: result.package.name, summary: result.package.summary, files: share.preview(result.package),
      dropped: result.dropped, redactions: result.redactions,
      ai: { ...result.ai, provider: providers.provider(reviewer.provider).name },
      blocked: result.blocked,
    };
  });

  handle('module:share-upload', async (request, module) => {
    if (typeof request !== 'string' || !Number.isInteger(module)) throw new Error('refused');
    const draft = shareDrafts.get(request + '/' + module);
    if (!draft) throw new Error('请先看一下脱敏后的内容');
    const answer = await dialog.showMessageBox(getWindow(), {
      type: 'question', buttons: ['提交', '先不了'], defaultId: 1, cancelId: 1, noLink: true,
      message: '把「' + draft.package.name + '」提交到公共模块库？',
      detail: '提交的就是你刚才看到的脱敏后的内容（' + Object.keys(draft.package.files).length + ' 个文件），会以你的 GitHub 账号提交一个合并请求。\n'
        + '仓库主人审核通过后，它会按 MIT 许可证公开：任何人都可以使用、修改和再分享。你的项目文件不会被改动。\n\n' + require('./public-submission').words(draft.submission)
        + '\n\n提交即确认：\n' + share.CHECKLIST.map(c => '· ' + c).join('\n'),
    });
    if (answer.response !== 0) return { uploaded: false };
    const result = await publicShares.upload('module', draft.package, draft.submission);
    localLibrary.markShared(draft.from, result.url);
    shareDrafts.delete(request + '/' + module);
    return { uploaded: true, url: result.url };
  });

  handle('shares:list', () => publicShares.refresh());
  handle('shares:retry', url => publicShares.retry(url));
  handle('library:public', async () => {
    const refresh = await catalog.refresh();
    return { modules: catalog.list(), roles: catalog.roles().map(r => ({ ...r, mine: Boolean(roleStore.get(r.id)) })), lessons: catalog.lessons(), error: refresh.error || null };
  });
  handle('library:lesson', id => catalog.getLesson(id));

  handle('link:open', async url => {
    if (typeof url !== 'string' || !share.PR_URL.test(url)) throw new Error('refused');
    await shell.openExternal(url);
    return true;
  });
}

module.exports = { register };
