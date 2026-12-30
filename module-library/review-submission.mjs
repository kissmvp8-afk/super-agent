// Trusted base-branch gate. PR files are downloaded as bytes; never checked out or executed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFile } from './build-index.mjs';
import contract from './submission.cjs';
export const LABEL = 'ready-for-maintainer-review';
export const CONTEXT = 'public-submission';

export function assess(files, body, fork, title) {
  const errors = [], accepted = [], kinds = [];
  let descriptions;
  try { descriptions = contract.blocks(body); }
  catch { return { accepted, errors: [{ file: 'PR', field: 'submission', reason: 'PR 描述里的提交说明不是合法 JSON' }] }; }
  const isDescriptor = v => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.file === 'string';
  for (const file of files) {
    const { filename, status, raw } = file;
    if (!contract.PATH.test(filename)) {
      if (fork || /^(modules|roles|lessons)\//.test(filename)) errors.push({ file: filename, field: 'path', reason: '分享只能新增 modules/、roles/、lessons/ 下规定名称的文件' });
      continue;
    }
    if (status !== 'added') { errors.push({ file: filename, field: 'path', reason: '分享只能新增文件，不能覆盖或删除已收录的内容' }); continue; }
    const type = { modules: 'module', roles: 'role', lessons: 'lesson' }[filename.split('/')[0]];
    kinds.push(type);
    let info;
    try {
      info = type === 'lesson' ? contract.readLesson(raw.toString('utf8')).submission : JSON.parse(raw.toString('utf8')).submission;
    } catch (error) { errors.push({ file: filename, field: 'submission', reason: error.message }); continue; }
    const missing = contract.issues(info, type);
    errors.push(...missing.map(e => ({ file: filename, ...e })));
    const entries = descriptions.filter(v => isDescriptor(v) && v.file === filename);
    if (entries.length !== 1) errors.push({ file: filename, field: 'pr', reason: 'PR 描述也需要这个文件的三项提交说明，且只出现一次' });
    else {
      const prErrors = contract.issues(entries[0].submission, type);
      errors.push(...prErrors.map(e => ({ file: filename, ...e, reason: 'PR 描述：' + e.reason })));
      if (!missing.length && !prErrors.length && !contract.sameSubmission(entries[0].submission, info)) {
        errors.push({ file: filename, field: 'pr', reason: 'PR 描述和文件里的提交说明不一致' });
      }
    }
    if (missing.length) continue;
    try { accepted.push(checkFile(filename, raw)); }
    catch (error) { errors.push({ file: filename, field: 'content', reason: error.message }); }
  }
  // A legal JSON value is not necessarily a submission descriptor.
  const sharedAdded = new Set(files.filter(f => contract.PATH.test(f.filename) && f.status === 'added').map(f => f.filename));
  for (const entry of descriptions) {
    if (!isDescriptor(entry)) {
      errors.push({ file: 'PR', field: 'submission', reason: 'PR 描述里的每份提交说明必须是含 file 与 submission 的对象' });
    } else if (!sharedAdded.has(entry.file)) {
      errors.push({ file: 'PR', field: 'submission', reason: 'PR 描述里的提交说明必须对应本次新增的分享文件' });
    }
  }
  // Title and batch rules only apply to shares; a maintainer's code PR has no shared files.
  if (kinds.length) errors.push(...contract.titleIssues(title, kinds).map(e => ({ file: 'PR', ...e })));
  return { accepted, errors };
}

async function allPages(api, endpoint) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = await api(endpoint + '?per_page=100&page=' + page);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

export async function review({ api, repo, number }) {
  const pr = await api(`/repos/${repo}/pulls/${number}`);
  if (pr.state !== 'open') return;
  // Invalidate the previous invitation before reading the new revision. API errors must not leave an old ready label.
  const labelPath = `/repos/${repo}/issues/${number}/labels`;
  const previousLabels = await api(labelPath);
  if (previousLabels.some(l => l.name === LABEL)) await api(labelPath + '/' + LABEL, 'DELETE');
  await api(`/repos/${repo}/statuses/${pr.head.sha}`, 'POST', { state: 'pending', context: CONTEXT, description: '正在检查本次提交说明和文件' });
  const files = await allPages(api, `/repos/${repo}/pulls/${number}/files`);
  // GitHub's PR-files endpoint is capped at 3000; refuse incomplete inspections.
  if (files.length !== pr.changed_files) throw new Error('GitHub 没有返回完整文件清单，不能放行');
  for (const file of files) {
    file.raw = Buffer.alloc(0);
    if (contract.PATH.test(file.filename) && file.status === 'added') {
      const blob = await api(`/repos/${repo}/git/blobs/${file.sha}`);
      if (blob.encoding !== 'base64' || blob.size > 4 * 1024 * 1024) throw new Error('提交文件过大或不是可读取的文件');
      file.raw = Buffer.from(blob.content, 'base64');
    }
  }
  const result = assess(files, pr.body || '', pr.head.repo.full_name !== repo, pr.title);
  const current = await api(`/repos/${repo}/pulls/${number}`);
  if (current.head.sha !== pr.head.sha || current.body !== pr.body || current.title !== pr.title || current.state !== 'open') return;
  const passed = result.errors.length === 0;
  const state = passed ? 'ready' : 'rejected';
  const report = { head: pr.head.sha, bodyHash: contract.bodyHash(pr.body), state, errors: result.errors };
  const detail = passed ? (result.accepted.length ? '三项说明和文件检查通过，等待维护方审查。此标记不代表内容已获认可。' : '这次没有待收录的分享文件。')
    : '提交未通过：\n' + result.errors.map(e => `- ${e.file}：${e.reason}`).join('\n') + '\n\n补齐后推送到原分支或更新 PR 描述即可重查。';
  const comments = await allPages(api, `/repos/${repo}/issues/${number}/comments`);
  const existing = comments.find(c => c.user.login === 'github-actions[bot]' && c.body.includes('<!-- ' + contract.FEEDBACK + '\n'));
  const body = detail + '\n\n' + contract.block(report, contract.FEEDBACK);
  await api(existing ? `/repos/${repo}/issues/comments/${existing.id}` : `/repos/${repo}/issues/${number}/comments`, existing ? 'PATCH' : 'POST', { body });
  await api(`/repos/${repo}/statuses/${pr.head.sha}`, 'POST', { state: passed ? 'success' : 'failure', context: CONTEXT,
    description: passed ? '固定格式检查通过' : '提交说明或文件检查未通过，具体缺项见机器人评论' });
  if (passed && result.accepted.length) {
    // Label creation is repository setup, not a judgment by an AI.
    const repositoryLabels = await allPages(api, `/repos/${repo}/labels`);
    if (!repositoryLabels.some(l => l.name === LABEL)) await api(`/repos/${repo}/labels`, 'POST', { name: LABEL, color: 'c5def5', description: '固定检查通过，等待维护方 AI / 人工审查' });
    await api(`/repos/${repo}/issues/${number}/labels`, 'POST', { labels: [LABEL] });
  }
  return report;
}

// The privileged check runs on workflow_run (pull_request_target is blocked by default in public repos since 2026-12-02).
// Fork runs carry no pull_requests list, so match open PRs by the head commit GitHub recorded for the run.
export async function pullsFor({ api, repo, event }) {
  if (event.pull_request) return [event.pull_request.number];
  const run = event.workflow_run;
  if (!run || run.event !== 'pull_request' || !run.head_sha) return [];
  const open = await allPages(api, `/repos/${repo}/pulls`);
  return open.filter(p => p.head.sha === run.head_sha && p.base.repo.full_name === repo).map(p => p.number);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const api = async (endpoint, method = 'GET', body) => {
    const response = await fetch('https://api.github.com' + endpoint, { method,
      headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(`GitHub ${method} ${endpoint}: ${response.status}`);
    return response.status === 204 ? null : response.json();
  };
  const repo = process.env.GITHUB_REPOSITORY;
  for (const number of await pullsFor({ api, repo, event })) {
    const result = await review({ api, repo, number });
    if (result?.state === 'rejected') process.exitCode = 1;
  }
}
