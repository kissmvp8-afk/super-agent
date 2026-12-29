#!/usr/bin/env node
'use strict';
// A stand-in for GitHub's own program in tests (github.test.js): repositories are bare git repositories under FAKE_GH_DIR, pull
// requests a JSON file there. Only what github.js calls.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const dir = process.env.FAKE_GH_DIR;
const stateFile = path.join(dir, 'state.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { loggedIn: true, prs: [], calls: [] };
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
const args = process.argv.slice(2);
state.calls.push(args.join(' '));
const out = v => { process.stdout.write(JSON.stringify(v)); save(); process.exit(0); };
const fail = (v, code = 1) => { process.stdout.write(JSON.stringify(v)); process.stderr.write('gh: ' + (v.message || '') + ' (HTTP ' + (v.status || 422) + ')'); save(); process.exit(code); };
const git = (repo, a) => execFileSync('git', ['--git-dir=' + repo, ...a], { encoding: 'utf8' }).trim();

if (args[0] === 'auth' && args[1] === 'status') { save(); process.exit(state.loggedIn ? 0 : 1); }
if (args[0] === 'auth' && args[1] === 'token') { if (state.loggedIn) process.stdout.write('gho_' + 'f'.repeat(36) + '\n'); save(); process.exit(state.loggedIn ? 0 : 1); }
if (args[0] !== 'api') { save(); process.exit(2); }
const route = args[1];
let method = 'GET';
const fields = {};
for (let i = 2; i < args.length; i++) {
  if (args[i] === '-X') method = args[++i];
  else if (args[i] === '-f' || args[i] === '-F') { const [k, ...v] = args[++i].split('='); fields[k] = v.join('='); }
}
if (!state.loggedIn) fail({ message: 'Requires authentication', status: 401 });
const login = 'mvp';
const repoDir = name => path.join(dir, 'repos', name + '.git');
if (route === 'graphql') {
  const pr = state.prs.find(p => p.repo === fields.repo && p.number === Number(fields.number));
  if (!pr) fail({message:'missing PR'});
  const sha = git(repoDir(pr.repo),['rev-parse','refs/heads/'+pr.head]);
  out({data:{repository:{pullRequest:{state:'OPEN',headRefOid:sha,reviewThreads:{nodes:[{id:'fixture',path:'index.html',line:1,
    isResolved:git(repoDir(pr.repo),['show',sha+':index.html']).includes('已核对'),isOutdated:false,comments:{nodes:[{body:'复核首页标题'}]}}],pageInfo:{hasNextPage:false}}}}}});
}
if (route.includes('/check-runs?')) out({check_runs:[]});
if (route === 'user') out({ login, id: 42 });
if (route === 'user/repos' && method === 'POST') {
  if (fs.existsSync(repoDir(fields.name))) fail({ message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] });
  fs.mkdirSync(repoDir(fields.name), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', repoDir(fields.name)]);
  out({ owner: { login }, name: fields.name, html_url: 'https://github.com/' + login + '/' + fields.name, clone_url: repoDir(fields.name), private: fields.private === 'true' });
}
if (route.startsWith('user/repos?')) {
  const names = fs.existsSync(path.join(dir, 'repos')) ? fs.readdirSync(path.join(dir, 'repos')).map(n => n.replace(/\.git$/, '')) : [];
  out(names.map(name => ({ owner: { login }, name, private: true, description: '', default_branch: 'main', clone_url: repoDir(name), html_url: 'https://github.com/' + login + '/' + name })));
}
// 作品的公开链接 (works-share.js): the repository itself, one file's presence, and GitHub Pages
let w = /^repos\/([^/]+)\/([^/]+?)(?:\/(contents\/.+|pages|pages\/builds\/latest))?$/.exec(route);
if (w && fs.existsSync(repoDir(w[2]))) {
  const repo = repoDir(w[2]), pages = (state.pages ??= {});
  if (!w[3]) out({ name: w[2], private: false, clone_url: repo });
  if (w[3].startsWith('contents/')) { try { git(repo, ['cat-file', '-e', 'main:' + w[3].slice(9)]); } catch { fail({ message: 'Not Found', status: 404 }); } out({ path: w[3].slice(9) }); }
  if (w[3] === 'pages' && method === 'POST') pages[w[2]] = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!pages[w[2]]) fail({ message: 'Not Found', status: 404 });
  if (w[3] === 'pages') out({ html_url: 'https://' + login + '.github.io/' + w[2] + '/' });
  out({ status: 'built', commit: git(repo, ['rev-parse', 'main']) });
}
let m = /^repos\/([^/]+)\/([^/]+)\/pulls$/.exec(route);
if (m && method === 'POST') {
  const pr = { number: state.prs.length + 1, repo: m[2], head: fields.head, base: fields.base, title: fields.title, body: fields.body, state: 'open', merged: false };
  state.prs.push(pr);
  out({ number: pr.number, html_url: 'https://github.com/' + login + '/' + m[2] + '/pull/' + pr.number });
}
m = /^repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)(\/merge)?$/.exec(route);
if (m) {
  const pr = state.prs.find(p => p.number === Number(m[3]) && p.repo === m[2]);
  if (!pr) fail({ message: 'Not Found', status: 404 });
  const repo = repoDir(m[2]);
  if (!m[4]) out({ state: pr.state, merged: pr.merged, mergeable: true,
    base: { sha: git(repo, ['rev-parse', 'refs/heads/' + pr.base]) },
    head: pr.merged ? null : { sha: git(repo, ['rev-parse', 'refs/heads/' + pr.head]) } });
  const tip = git(repo, ['rev-parse', 'refs/heads/' + pr.head]);
  if (fields.sha && fields.sha !== tip) fail({ message: 'Head branch was modified', status: 409 });
  const tree = git(repo, ['rev-parse', tip + '^{tree}']);
  const main = git(repo, ['rev-parse', 'refs/heads/' + pr.base]);
  const commit = execFileSync('git', ['--git-dir=' + repo, '-c', 'user.name=gh', '-c', 'user.email=gh@example.com', 'commit-tree', tree, '-p', main, '-m', pr.title], { encoding: 'utf8' }).trim();
  git(repo, ['update-ref', 'refs/heads/' + pr.base, commit]);
  pr.state = 'closed';
  pr.merged = true;
  out({ merged: true, sha: commit });
}
m = /^repos\/([^/]+)\/([^/]+)\/git\/refs\/heads\/(.+)$/.exec(route);
if (m && method === 'DELETE') { git(repoDir(m[2]), ['update-ref', '-d', 'refs/heads/' + m[3]]); save(); process.exit(0); }
fail({ message: 'Not Found', status: 404 });
