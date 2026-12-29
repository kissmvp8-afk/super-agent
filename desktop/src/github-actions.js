'use strict';
// IPC actions for 项目放在 GitHub 上 (github.js, docs/desktop-github.md): publishing, cloning, opening PRs, and confirmed merges.

const fs = require('node:fs');
const path = require('node:path');
const { repoName } = require('./github');

function register({
  handle, app, dialog, shell, getWindow,
  settings, github, projectInfo, deliverToGitHub, mergeWith,
}) {
  handle('github:view', async () => ({ ...(await github.view()), repoDefault: settings.githubRepo }));

  handle('github:project', async () => {
    const project = projectInfo();
    return {
      ...(await github.view()),
      link: project ? await github.detect(project.folder).catch(() => null) : null,
      suggested: project ? repoName(path.basename(project.folder)) : null,
    };
  });

  handle('github:publish', async name => {
    if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(name)) throw new Error('仓库名只能用英文字母、数字和横线');
    const project = projectInfo();
    if (!project) throw new Error('请先选择一个项目文件夹');
    const made = await github.publish(project.folder, { name, readme: '# ' + project.name + '\n\n由 Super Agent 放到 GitHub 上。\n' });
    settings.setGithubRepo(true);
    return made;
  });

  handle('github:repos', async () => github.repos());

  handle('github:take', async fullName => {
    if (typeof fullName !== 'string') throw new Error('refused');
    const repo = (await github.repos()).find(r => r.fullName === fullName);
    if (!repo) throw new Error('找不到这个仓库');
    const home = path.join(app.getPath('documents'), 'Super Agent 项目');
    fs.mkdirSync(home, { recursive: true });
    let folder = path.join(home, repo.repo);
    for (let n = 2; fs.existsSync(folder); n++) folder = path.join(home, repo.repo + ' ' + n);
    await github.clone(repo, folder);
    settings.setProject(folder);
    return { folder, name: path.basename(folder) };
  });

  handle('github:deliver', async request => {
    if (typeof request !== 'string') throw new Error('refused');
    const project = projectInfo();
    if (!project || !github.link(project.folder)) throw new Error('这个项目还没有放到 GitHub 上');
    return deliverToGitHub(project.folder, request);
  });

  const merge = async request => {
    if (typeof request !== 'string') throw new Error('refused');
    return mergeWith(request, async (pr, link) => {
      const words = { A: '新增', M: '修改', D: '删除' };
      const files = pr.files || [];
      const deletes = files.filter(f => f.status === 'D').length;
      const answer = await dialog.showMessageBox(getWindow(), {
        permitCategory: 'irreversible', type: deletes ? 'warning' : 'question', buttons: ['合并', '先不了'], defaultId: 0, cancelId: 1, noLink: true,
        message: (pr.degradedReview ? '【同厂商降级盲审】' : '') + '把这次的改动合并进 GitHub 上的「' + ((link && link.branch) || 'main') + '」？',
        detail: '合并请求 #' + pr.number + '（版本 ' + pr.head.slice(0, 12) + '），改动 ' + files.length + ' 个文件' + (deletes ? '（其中删除 ' + deletes + ' 个）' : '') + '：\n'
          + files.slice(0, 15).map(f => words[f.status] + '  ' + f.path).join('\n') + (files.length > 15 ? '\n……' : '')
          + '\n\n合并后，电脑上的项目文件夹会跟着更新。以后想退回，GitHub 上每一版都留着。',
      });
      return answer.response === 0;
    });
  };
  handle('github:merge', merge);

  handle('github:open', async request => {
    const project = projectInfo();
    const pr = typeof request === 'string' ? github.pr(request) : null;
    const link = project ? github.link(project.folder) : null;
    const url = pr && pr.url ? pr.url : link ? link.url : null;
    if (!url || !/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(\/pull\/\d+)?$/.test(url)) throw new Error('refused');
    await shell.openExternal(url);
    return true;
  });
  return { merge };
}

module.exports = { register };
