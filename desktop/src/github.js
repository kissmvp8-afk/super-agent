'use strict';
const { assetPath, largeProjectFile, safeInventoryPath } = require('./project-assets');
const { writeStateJson } = require('./state-json');
// 项目放在 GitHub 上 (docs/desktop-github.md): a project can live in a GitHub repository of the user. The app asks once when a project is
// made ("在 GitHub 上建个私有仓库放代码？"); from then on it is automatic: each request is done in the app's own work copy as before, and
// when it is done the app puts the change on a new branch of the repository and opens a pull request (合并请求). The user looks at it
// and presses 「合并」; then the project folder on this computer is brought up to date from GitHub.
//
// Red lines: the app pushes, never an AI (the AIs work in the app's work copy, which has no .git and no remote); nothing is ever
// force-pushed; the default branch is only changed by the user's 「合并」; files that look like keys or passwords are never pushed.
// Signing in is GitHub's own program `gh` (the user's own login, kept by gh); a pinned copy is downloaded and checked when the
// computer has none. Git calls in the project run with no hooks, no signing and the user's GitHub login as the author.

const crypto = require('node:crypto');
const { codeTarget } = require('./target-digest');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

class GitHubError extends Error {}

// GitHub's own program, pinned (the published gh_<version>_checksums.txt); the archive is checked before anything in it is used.
const GH = Object.freeze({
  version: '2.89.0',
  url: name => 'https://github.com/cli/cli/releases/download/v2.89.0/' + name,
  assets: Object.freeze({
    'darwin-arm64': ['gh_2.89.0_macOS_arm64.zip', '2423d02ec0a2094898c378703a1b28a5846c08700f87461363857cb8cb3fda94', 'gh_2.89.0_macOS_arm64/bin/gh'],
    'darwin-x64': ['gh_2.89.0_macOS_amd64.zip', '862e21cac6a71f81e7cd6e5127e3cd344f8537441ad2db94cd208319dd17b6e9', 'gh_2.89.0_macOS_amd64/bin/gh'],
    'win32-x64': ['gh_2.89.0_windows_amd64.zip', 'f3326f6406c98c99701b257d77e2b040eedf83d0176c2c2e9809aa339ceb467e', 'bin/gh.exe'],
    'win32-arm64': ['gh_2.89.0_windows_arm64.zip', 'dfffa1fba55ae9c1ba53c307038ddce26ace3db29c9af329e98d568eceae7d98', 'bin/gh.exe'],
    'linux-x64': ['gh_2.89.0_linux_amd64.tar.gz', 'd0422caade520530e76c1c558da47daebaa8e1203d6b7ff10ad7d6faba3490d8', 'gh_2.89.0_linux_amd64/bin/gh'],
    'linux-arm64': ['gh_2.89.0_linux_arm64.tar.gz', '9e64a623dfc242990aa5d9b3f507111149c4282f66b68eaad1dc79eeb13b9ce5', 'gh_2.89.0_linux_arm64/bin/gh'],
  }),
});

const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

// What a new repository leaves out: dependencies, build output, local settings and anything like a key.
const GITIGNORE = [
  '# 由 Super Agent 生成：这些文件不会上传到 GitHub', 'node_modules/', '.venv/', 'venv/', '__pycache__/', '*.pyc', 'dist/', 'build/',
  '.DS_Store', 'Thumbs.db', '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', 'id_rsa*', 'id_ed25519*', '.npmrc', '.pypirc',
  '.netrc', '.git-credentials', '*.sqlite', '*.sqlite3', '*.db', '.super-agent/*', '!.super-agent/models.md', '.super-agent-run/', '打开*.command', '打开*.bat', '打开*.sh', '',
].join('\n');
const LEGACY_IGNORE = GITIGNORE.replace('.super-agent/*\n!.super-agent/models.md\n.super-agent-run/', '.super-agent/');
const MODEL_LIST = '.super-agent/models.md';
const researchPrivate = rel => rel.startsWith('.super-agent-run/') || rel.startsWith('.super-agent/literature/');
// Carry only the managed model table with an already-authorized project delivery.
function modelTable(folder) {
  try {
    const name = require('./vault-files').locate(folder,MODEL_LIST.split('/'));
    const st=fs.statSync(name);
    if(!st.isFile() || st.size>2*1024*1024) return null;
    const {START,END}=require('./obsidian'), text=fs.readFileSync(name,'utf8');
    const begin=text.indexOf(START), finish=text.indexOf(END,begin+START.length);
    if(begin<0 || finish<0) return null;
    const block=text.slice(begin,finish+END.length);
    return block.includes('## 模型\n| 方向 | 轮次 |') && !looksSecret(MODEL_LIST,Buffer.from(block)) ? block : null;
  } catch { return null; }
}
// Never pushed, whatever .gitignore says: names of key files, and contents with a private key or an access key in them.
const SECRET_NAME = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|keystore|jks)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.(npmrc|pypirc|netrc|git-credentials)$/i];
const SECRET_TEXT = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/];

function looksSecret(rel, data) {
  if (SECRET_NAME.some(re => re.test(path.posix.basename(rel)))) return true;
  if (!data || data.length > 2 * 1024 * 1024) return false;
  const text = data.toString('latin1');
  return SECRET_TEXT.some(re => re.test(text));
}

// A repository name from a project's name: the AI's English short name when it gave one, else the name itself when it is plain
// letters, else a dated one. Lower case letters, digits and dashes.
function repoName(...candidates) {
  for (const c of candidates) {
    const s = String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
    if (s.length >= 2) return s;
  }
  return 'project-' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
}

// owner/name of a GitHub address (https or ssh), or null.
function parseRemote(url) {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m && OWNER.test(m[1]) && NAME.test(m[2]) ? { owner: m[1], repo: m[2] } : null;
}

const branchOf = request => 'super-agent/' + crypto.createHash('sha256').update(String(request)).digest('hex').slice(0, 10);

function run(file, args, { cwd, env, input = null, timeout = 120000, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, shell: false },
      (error, stdout, stderr) => {
        const result = { code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') };
        if (raw) { resolve(result); return; }
        if (error) {
          const e = new GitHubError(error.code === 'ENOENT' ? '没有找到需要的程序' : 'GitHub 那边没有成功');
          e.detail = (result.stderr || result.stdout).slice(0, 2000);
          e.code = result.code;
          reject(e);
        } else resolve(result.stdout);
      });
    if (input !== null) child.stdin.end(input);
  });
}

class GitHub {
  // toolsDir: where a downloaded gh is kept; gitPath: git; resolve(command): shell-env.resolveProgram; download(url): a Buffer (Electron's net);
  // store: a JSON file of the linked projects and their pull requests.
  constructor({ toolsDir, store, gitPath = 'git', env = process.env, resolve = async () => null, download = null,
    platform = process.platform, arch = process.arch } = {}) {
    this.toolsDir = toolsDir;
    this.storeFile = store;
    this.gitPath = gitPath;
    this.env = env;
    this.resolve = resolve;
    this.download = download;
    this.platform = platform;
    this.arch = arch;
    this.where = null;
    this.who = null;
    this.data = { projects: {}, prs: {} };
    try { this.data = { projects: {}, prs: {}, ...JSON.parse(fs.readFileSync(store, 'utf8')) }; } catch { /* first time */ }
  }

  _save() {
    if (!this.storeFile) return;
    fs.mkdirSync(path.dirname(this.storeFile), { recursive: true, mode: 0o700 });
    writeStateJson(this.storeFile, this.data, 2);
  }

  // ---- GitHub's own program --------------------------------------------------------------------------------------------------
  _bundled() {
    const asset = GH.assets[this.platform + '-' + this.arch];
    return asset ? path.join(this.toolsDir, 'gh-' + GH.version, ...asset[2].split('/')) : null;
  }

  // { file, path } of gh: the computer's own, else the copy this app downloaded; null when there is none.
  async gh() {
    if (this.where && fs.existsSync(this.where.file)) return this.where;
    const own = await this.resolve('gh').catch(() => null);
    if (own && !own.shell) return (this.where = { file: own.file, path: own.path });
    const copy = this._bundled();
    if (copy && fs.existsSync(copy)) return (this.where = { file: copy, path: this.env.PATH || this.env.Path || '' });
    return null;
  }

  // Download the pinned gh for this computer, check it and unpack it into toolsDir. Returns gh() after.
  async install() {
    const found = await this.gh();
    if (found) return found;
    const asset = GH.assets[this.platform + '-' + this.arch];
    if (!asset || !this.download) throw new GitHubError('这台电脑暂时不能自动安装 GitHub 的程序，请从 cli.github.com 安装');
    const [name, sha256] = asset;
    const data = await this.download(GH.url(name));
    if (crypto.createHash('sha256').update(data).digest('hex') !== sha256) throw new GitHubError('下载的 GitHub 程序校验不对，没有使用');
    const dir = path.join(this.toolsDir, 'gh-' + GH.version);
    const temporary = dir + '.new';
    fs.rmSync(temporary, { recursive: true, force: true });
    fs.mkdirSync(temporary, { recursive: true });
    const archive = path.join(temporary, name);
    fs.writeFileSync(archive, data);
    await run(this.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', archive, '-C', temporary], { env: this.env });
    fs.rmSync(archive, { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(temporary, dir);
    if (this.platform !== 'win32') fs.chmodSync(this._bundled(), 0o755);
    this.where = null;
    return this.gh();
  }

  // The command line that signs in in the app's terminal (GitHub's own device-code page opens in the browser).
  async loginCommand() {
    const where = (await this.gh()) || (await this.install());
    const quoted = this.platform === 'win32' ? '"' + where.file + '"' : "'" + where.file.replace(/'/g, "'\\''") + "'";
    return quoted + ' auth login --hostname github.com --web --git-protocol https';
  }

  _ghEnv(where) {
    return { ...this.env, PATH: where.path || this.env.PATH || '', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1',
      GH_SPINNER_DISABLED: '1' };
  }

  async api(args, { input = null, rateHeaders = false } = {}) {
    const where = await this.gh();
    if (!where) throw new GitHubError('还没有安装 GitHub 的程序');
    const out = await run(where.file, ['api', ...args, ...(rateHeaders ? ['--include'] : [])], { env: this._ghEnv(where), input, raw: true, timeout: 60000 });
    const headers = rateHeaders && /^HTTP\/\S+ [^\n]*\n([\s\S]*?)\r?\n\r?\n/.exec(out.stdout);
    const payload = headers ? out.stdout.slice(headers[0].length) : out.stdout;
    let body = null;
    try { body = payload ? JSON.parse(payload) : null; } catch { body = null; }
    if (out.code !== 0) {
      const said = (body && body.message ? body.message + ' ' + JSON.stringify(body.errors || '') : '') + ' ' + out.stderr;
      const e = new GitHubError(/HTTP 40[13]|auth login|not logged/i.test(said) ? '请先登录 GitHub' : 'GitHub 那边没有成功');
      e.detail = said.slice(0, 2000);
      if (headers) {
        const retry = /^retry-after:\s*(\d+)/im.exec(headers[1]);
        const reset = /^x-ratelimit-reset:\s*(\d+)/im.exec(headers[1]);
        if (retry) e.retryAt = Date.now() + Number(retry[1]) * 1000;
        else if (reset && /^x-ratelimit-remaining:\s*0\s*$/im.test(headers[1])) e.retryAt = Number(reset[1])*1000;
      }
      throw e;
    }
    return body;
  }

  // { login, id } of the signed-in user, or null (no gh, or not signed in). Remembered for a minute.
  async account({ fresh = false } = {}) {
    if (!fresh && this.who && Date.now() - this.who.at < 60000) return this.who.value;
    const where = await this.gh();
    let value = null;
    if (where) {
      const status = await run(where.file, ['auth', 'status', '--hostname', 'github.com'], { env: this._ghEnv(where), raw: true, timeout: 20000 });
      if (status.code === 0) {
        const me = await this.api(['user']).catch(() => null);
        if (me && OWNER.test(String(me.login || '')) && Number.isInteger(me.id)) value = { login: me.login, id: me.id };
      }
    }
    this.who = { at: Date.now(), value };
    return value;
  }

  // The signed-in account's token (`gh auth token`) for the survey floor's read-only GitHub searches (survey-sources.js
  // platformTokens), or null (no gh, not signed in). Kept in memory for ten minutes; it never goes to the page.
  async token({ fresh = false } = {}) {
    if (!fresh && this.searchToken && Date.now() - this.searchToken.at < 600000) return this.searchToken.value;
    const where = await this.gh();
    let value = null;
    if (where) {
      const out = await run(where.file, ['auth', 'token', '--hostname', 'github.com'], { env: this._ghEnv(where), raw: true, timeout: 20000 })
        .catch(() => null);
      const said = out && out.code === 0 ? String(out.stdout || '').trim() : '';
      if (/^[A-Za-z0-9_]{20,255}$/.test(said)) value = said;
    }
    this.searchToken = { at: Date.now(), value };
    return value;
  }

  async view() {
    const where = await this.gh();
    const me = where ? await this.account() : null;
    return { installed: Boolean(where), login: me ? me.login : null };
  }

  // ---- git in a project folder -----------------------------------------------------------------------------------------------
  async git(folder, args, { input = null, env = {}, raw = false, timeout = 10 * 60 * 1000 } = {}) {
    const where = await this.gh();
    const me = this.who && this.who.value;
    const hooks = path.join(this.toolsDir, 'no-hooks');
    fs.mkdirSync(hooks, { recursive: true });
    const helper = where ? '!' + JSON.stringify(where.file.replace(/\\/g, '/')) + ' auth git-credential' : '';
    const full = ['-C', folder, '-c', 'core.hooksPath=' + hooks, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false',
      '-c', 'credential.helper=', ...(helper ? ['-c', 'credential.https://github.com.helper=' + helper] : []),
      '-c', 'user.name=' + (me ? me.login : 'Super Agent'),
      '-c', 'user.email=' + (me ? me.id + '+' + me.login + '@users.noreply.github.com' : 'super-agent@users.noreply.github.com'),
      ...args];
    const genv = { ...this.env, ...(where ? { PATH: where.path || this.env.PATH || '' } : {}), GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GH_PROMPT_DISABLED: '1', ...env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) if (!(k in env)) delete genv[k];
    const out = await run(this.gitPath, full, { cwd: folder, env: genv, input, raw: true, timeout });
    if (raw) return out;
    if (out.code !== 0) {
      const e = new GitHubError(out.code === -1 && /ENOENT/.test(out.stderr) ? '没有找到 Git' : 'Git 没有成功');
      e.detail = (out.stderr || out.stdout).slice(0, 2000);
      throw e;
    }
    return out.stdout;
  }

  // The repository a project folder is linked to: { owner, repo, url, branch }, or null.
  link(folder) {
    const saved = this.data.projects[folder];
    return saved ? { ...saved } : null;
  }

  // A folder that is already a clone of a GitHub repository (made outside the app) is linked as it is.
  async detect(folder) {
    if (this.link(folder)) return this.link(folder);
    if (!fs.existsSync(path.join(folder, '.git'))) return null;
    const url = await this.git(folder, ['remote', 'get-url', 'origin'], { raw: true });
    const where = url.code === 0 ? parseRemote(url.stdout) : null;
    if (!where) return null;
    const head = await this.git(folder, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { raw: true });
    const branch = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : (await this.git(folder, ['symbolic-ref', '--short', 'HEAD'], { raw: true })).stdout.trim() || 'main';
    return this._linkTo(folder, { ...where, branch });
  }

  _linkTo(folder, { owner, repo, branch, url, private: priv = null, assets = [] }) {
    if (!OWNER.test(owner) || !NAME.test(repo) || !BRANCH.test(branch)) throw new GitHubError('仓库的名字不对');
    this.data.projects[folder] = { owner, repo, branch, url: url || 'https://github.com/' + owner + '/' + repo, private: priv, ...(assets.length ? {assets} : {}) };
    this._save();
    return this.link(folder);
  }

  async _needAccount() {
    if (!(await this.gh())) throw new GitHubError('请先登录 GitHub');
    const me = await this.account({ fresh: true });
    if (!me) throw new GitHubError('请先登录 GitHub');
    return me;
  }

  // A new repository of the user (private unless asked otherwise). A name already taken gets -2, -3 … Returns its details.
  async createRepo(name, { description = '', isPrivate = true } = {}) {
    await this._needAccount();
    const base = repoName(name);
    for (let n = 1; n <= 8; n++) {
      const tryName = n === 1 ? base : base + '-' + n;
      try {
        const made = await this.api(['user/repos', '-X', 'POST', '-f', 'name=' + tryName, '-F', 'private=' + (isPrivate ? 'true' : 'false'),
          '-f', 'description=' + String(description).slice(0, 300), '-F', 'auto_init=false']);
        return { owner: made.owner.login, repo: made.name, url: made.html_url, cloneUrl: made.clone_url, private: Boolean(made.private) };
      } catch (error) {
        if (!/already exists/i.test(error.detail || '')) throw error;
      }
    }
    throw new GitHubError('这个名字的仓库已经有好几个了，换个名字试试');
  }

  // Put a project folder on GitHub: a git repository there (made when there is none), a .gitignore when there is none, files that
  // look like keys left out (added to .gitignore), one first version, a new repository, pushed. Returns { link, left }.
  async publish(folder, { name, description = '', isPrivate = true, readme = null } = {}) {
    if (this.link(folder)) return { link: this.link(folder), left: [] };
    const existing = await this.detect(folder);
    if (existing) return { link: existing, left: [] };
    await this._needAccount();
    if (fs.existsSync(path.join(folder,'.git'))) {
      const history=await this.git(folder,['rev-list','--objects','HEAD'],{raw:true});
      const objects=history.stdout.trim().split('\n').filter(Boolean);
      if(objects.some(line=>assetPath(line.slice(line.indexOf(' ')+1))))
        throw new GitHubError('现有提交里包含训练资产或大文件。要接着做，请连接已有仓库；发布新仓库会连历史一起上传。');
      if(objects.length){
        const sizes=await this.git(folder,['cat-file','--batch-check=%(objecttype) %(objectsize)'],
          {input:objects.map(s=>s.split(' ',1)[0]).join('\n')+'\n'});
        if(sizes.split('\n').some(line=>line.startsWith('blob ') && largeProjectFile(Number(line.slice(5)))))
          throw new GitHubError('历史提交里包含超过 8 MB 的文件，请接手原仓库继续。');
      }
    }
    if (!fs.existsSync(path.join(folder, '.git'))) await this.git(folder, ['init', '-q', '-b', 'main']);
    if (readme && !fs.readdirSync(folder).some(f => /^readme(\.|$)/i.test(f))) fs.writeFileSync(path.join(folder, 'README.md'), readme);
    if (!fs.existsSync(path.join(folder, '.gitignore'))) fs.writeFileSync(path.join(folder, '.gitignore'), GITIGNORE);
    const listed = (await this.git(folder, ['ls-files', '-z', '--others', '--cached', '--exclude-standard'])).split('\0').filter(Boolean);
    const left = [];
    for (const rel of listed) {
      const full = path.join(folder, ...rel.split('/'));
      let data = null;
      try { const st=fs.lstatSync(full);if (!st.isFile())continue;
        if(researchPrivate(rel) || assetPath(rel) || largeProjectFile(st.size)) {left.push(rel);continue;}
        data=fs.readFileSync(full);
      } catch { continue; }
      if (looksSecret(rel, data)) left.push(rel);
    }
    if (left.length) fs.appendFileSync(path.join(folder, '.gitignore'), '\n# 私密文件和训练资产留在本机\n' + left.map(f => '/' + f).join('\n') + '\n');
    if (left.length) await this.git(folder, ['rm', '-q', '--cached', '--ignore-unmatch', '--', ...left]);
    await this.git(folder, ['add', '-A']);
    const hasHead = (await this.git(folder, ['rev-parse', '-q', '--verify', 'HEAD'], { raw: true })).code === 0;
    const staged = (await this.git(folder, ['diff', '--cached', '--quiet'], { raw: true })).code !== 0;
    if (!hasHead || staged) await this.git(folder, ['commit', '-q', '--no-verify', '-m', hasHead ? '放到 GitHub 上' : '开始']);
    const branch = (await this.git(folder, ['symbolic-ref', '--short', 'HEAD'])).trim() || 'main';
    const made = await this.createRepo(name || path.basename(folder), { description, isPrivate });
    const hasOrigin = (await this.git(folder, ['remote', 'get-url', 'origin'], { raw: true })).code === 0;
    await this.git(folder, ['remote', hasOrigin ? 'set-url' : 'add', 'origin', made.cloneUrl]);
    await this.git(folder, ['push', '-q', '-u', 'origin', 'HEAD:refs/heads/' + branch]);
    return { link: this._linkTo(folder, { owner: made.owner, repo: made.repo, branch, url: made.url, private: made.private }), left };
  }

  // The user's repositories, the most recently changed first (for 「接手 GitHub 上已有的仓库」).
  async repos() {
    await this._needAccount();
    const list = await this.api(['user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member']);
    return (Array.isArray(list) ? list : []).filter(r => r && r.owner && OWNER.test(r.owner.login) && NAME.test(r.name)).map(r => ({
      fullName: r.owner.login + '/' + r.name, owner: r.owner.login, repo: r.name, private: Boolean(r.private),
      description: String(r.description || '').slice(0, 200), pushedAt: r.pushed_at || null, branch: r.default_branch || 'main',
      cloneUrl: r.clone_url, url: r.html_url,
    }));
  }

  // Download a repository into a new folder and link it.
  async openWork(folder) {
    const link=this.link(folder);
    if (!link) return {issues:null,prs:null};
    const rows=await this.api(['repos/'+link.owner+'/'+link.repo+'/issues?state=open&per_page=100']);
    const brief=r=>({number:r.number,title:require('./project-inventory').clean(r.title).slice(0,160)});
    return {issues:rows.filter(r=>!r.pull_request).map(brief),prs:rows.filter(r=>r.pull_request).map(brief)};
  }
  async clone(repo, folder) {
    await this._needAccount();
    if (!OWNER.test(repo.owner) || !NAME.test(repo.repo)) throw new GitHubError('仓库的名字不对');
    if (fs.existsSync(folder)) throw new GitHubError('这个文件夹已经有了');
    const url = repo.cloneUrl || 'https://github.com/' + repo.owner + '/' + repo.repo + '.git';
    const env={GIT_LFS_SKIP_SMUDGE:'1'};
    await this.git(path.dirname(folder), ['clone','-q','--no-checkout','--filter=blob:none','--',url,folder], {env});
    const tip=(await this.git(folder,['rev-parse','--verify','HEAD'],{raw:true})).stdout.trim();
    const assets=[];
    if(/^[a-f0-9]{40,64}$/.test(tip)) {
      let tree;
      try {
        const meta=await this.api(['repos/'+repo.owner+'/'+repo.repo+'/git/trees/'+tip+'?recursive=1']);
        if(!Array.isArray(meta?.tree)||meta.truncated)throw Error();
        tree=meta.tree.filter(f=>f.type==='blob');
      } catch {
        // Full/local clones have sizes in their existing object store. Do not fetch blobs to learn their sizes.
        const rows=await this.git(folder,['ls-tree','-rlz','HEAD'],{env:{...env,GIT_NO_LAZY_FETCH:'1'},raw:true});
        if(rows.code!==0)throw new GitHubError('还没读到仓库文件清单，未下载工作文件');
        tree=rows.stdout.split('\0').flatMap(row=>{const m=row.match(/^\d+ blob [a-f0-9]+\s+(\d+)\t([\s\S]+)$/);return m?[{path:m[2],size:Number(m[1])}]:[];});
      }
      const excluded=[];
      for(const f of tree) if(assetPath(f.path)||largeProjectFile(f.size)) {
        if(/[\r\n\0]/.test(f.path))throw new GitHubError('仓库的大文件路径不能安全引用');
        excluded.push('!/'+f.path.replace(/[\\*?\[\]]/g,'\\$&'));
        if(safeInventoryPath(f.path)) assets.push({path:f.path,size:f.size,mtime:null});
      }
      if(excluded.length) await this.git(folder,['sparse-checkout','set','--no-cone','--stdin'],{env,input:['/*',...excluded,''].join('\n')});
      await this.git(folder,['read-tree','-mu','HEAD'],{env});
    }
    const head = (await this.git(folder, ['symbolic-ref', '--short', 'HEAD'], { raw: true })).stdout.trim();
    return this._linkTo(folder, { owner: repo.owner, repo: repo.repo, branch: head || repo.branch || 'main', url: repo.url, private: repo.private, assets });
  }

  // Bring the project folder up to date with GitHub's default branch, only when that is a plain fast-forward (the user's own
  // changes are never touched). { updated, words } ; words says why not, in plain Chinese.
  async sync(folder) {
    const link = this.link(folder);
    if (!link) return { updated: false, words: null };
    const fetched = await this.git(folder, ['fetch', '-q', 'origin', 'refs/heads/' + link.branch], { raw: true, timeout: 120000 });
    if (fetched.code !== 0) return { updated: false, words: '暂时连不上 GitHub，先用电脑上的版本' };
    const on = (await this.git(folder, ['symbolic-ref', '--short', 'HEAD'], { raw: true })).stdout.trim();
    if (on !== link.branch) return { updated: false, words: '项目文件夹不在「' + link.branch + '」分支上，没有自动更新' };
    const merged = await this.git(folder, ['merge', '-q', '--ff-only', 'FETCH_HEAD'], { raw: true });
    if (merged.code !== 0) return { updated: false, words: '你在电脑上的项目文件夹里改过东西，和 GitHub 上的对不上，没有自动更新' };
    return { updated: true, words: null };
  }

  async head(folder) {
    const out = await this.git(folder, ['rev-parse', '-q', '--verify', 'HEAD'], { raw: true });
    return out.code === 0 && SHA.test(out.stdout.trim()) ? out.stdout.trim() : null;
  }

  pr(request) { return this.data.prs[request] ? { ...this.data.prs[request] } : null; }

  _setPr(request, value) {
    if (value) this.data.prs[request] = value;
    else delete this.data.prs[request];
    this._save();
    return this.pr(request);
  }

  notePrError(request, folder, words) {
    const was = this.pr(request);
    return this._setPr(request, { ...(was && was.state === 'open' ? was : { folder, state: 'none' }), error: String(words).slice(0, 300) });
  }

  // Put one request's change on its own branch and open a pull request (or add to the one still open for it).
  // changes: [{ status: 'A'|'M'|'D', path, mode, data (Buffer, not for D) }], every path from the work copy (already checked there).
  // base: the project's version the work copy was made from. Returns the pull request record.
  async deliver(folder, request, { changes, base = null, title, body }) {
    const link = this.link(folder);
    if (!link) throw new GitHubError('这个项目还没有放到 GitHub 上');
    await this._needAccount();
    const was = this.pr(request);
    const branch = was && was.branch ? was.branch : branchOf(request);
    let start = base && SHA.test(base) ? base : null;
    if (start && (await this.git(folder, ['cat-file', '-e', start + '^{commit}'], { raw: true })).code !== 0) start = null;
    if (!start) start = await this.head(folder);
    if (!start) throw new GitHubError('项目文件夹里还没有任何版本');
    const table=modelTable(folder);
    if (table && !changes.some(c=>c.path===MODEL_LIST)) {
      const {START,END}=require('./obsidian');
      const old=await this.git(folder,['show',start+':'+MODEL_LIST],{raw:true});
      const prior=old.code===0 ? old.stdout : '';
      const a=prior.indexOf(START),b=prior.indexOf(END,a+START.length);
      const merged=a>=0 && b>a ? prior.slice(0,a)+table+prior.slice(b+END.length) : prior+(prior?'\n\n':'')+table+'\n';
      if(merged!==prior) changes=[...changes,{path:MODEL_LIST,status:old.code===0?'M':'A',mode:'100644',data:Buffer.from(merged)}];
    }
    // what GitHub ignores (not already in the project) and what looks like a key stay on this computer
    const candidates = changes.filter(c => c.status !== 'D');
    const ignored = new Set();
    if (candidates.length) {
      const out = await this.git(folder, ['check-ignore', '-z', '--stdin'], { input: candidates.map(c => c.path).join('\0') + '\0', raw: true });
      for (const p of out.stdout.split('\0').filter(Boolean)) ignored.add(p);
    }
    if(table && ignored.has(MODEL_LIST)) {
      // Old app-created projects excluded the entire directory. User-authored ignore rules still take precedence.
      let original;
      try { original=fs.readFileSync(require('./vault-files').locate(folder,['.gitignore']),'utf8'); } catch {}
      if(original===LEGACY_IGNORE) ignored.delete(MODEL_LIST);
    }
    const tracked = new Set((await this.git(folder, ['ls-tree', '-r', '-z', '--name-only', start])).split('\0').filter(Boolean));
    const left = [];
    const keep = changes.filter(c => {
      if(researchPrivate(c.path) || assetPath(c.path) || largeProjectFile(c.data?.length)) {left.push({path:c.path,why:'训练资产或大文件留在原位置'});return false;}
      if (c.status === 'D') return tracked.has(c.path);
      if (looksSecret(c.path, c.data)) { left.push({ path: c.path, why: '看起来像密钥或密码' }); return false; }
      if (ignored.has(c.path) && !tracked.has(c.path)) { left.push({ path: c.path, why: '项目设置里不上传这类文件' }); return false; }
      return true;
    });
    // the new version, made without touching the project folder: its own index, starting from the base
    const index = path.join(os.tmpdir(), 'super-agent-index-' + crypto.randomBytes(6).toString('hex'));
    let tree;
    try {
      const env = { GIT_INDEX_FILE: index };
      await this.git(folder, ['read-tree', start], { env });
      for (const c of keep) {
        if (c.status === 'D') { await this.git(folder, ['update-index', '--force-remove', '--', c.path], { env }); continue; }
        const blob = (await this.git(folder, ['hash-object', '-w', '--stdin'], { input: c.data })).trim();
        const mode = c.mode === '100755' ? '100755' : '100644';
        await this.git(folder, ['update-index', '--add', '--cacheinfo', mode + ',' + blob + ',' + c.path], { env });
      }
      tree = (await this.git(folder, ['write-tree'], { env })).trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
    const open = was && was.state === 'open' && was.number ? was : null;
    let parent = start;
    if (open) {
      const remote = await this.git(folder, ['ls-remote', 'origin', 'refs/heads/' + branch], { raw: true, timeout: 60000 });
      const tip = remote.code === 0 ? remote.stdout.split(/\s/)[0] : '';
      if (SHA.test(tip)) {
        await this.git(folder, ['fetch', '-q', 'origin', 'refs/heads/' + branch], { raw: true, timeout: 120000 });
        if ((await this.git(folder, ['cat-file', '-e', tip + '^{commit}'], { raw: true })).code === 0) parent = tip;
      }
    }
    const parentTree = (await this.git(folder, ['rev-parse', parent + '^{tree}'])).trim();
    const files = keep.map(c => ({ status: c.status, path: c.path }));
    if (parentTree === tree) {
      if (open) return this._setPr(request, { ...open, left, error: null });
      if (!keep.length) return this._setPr(request, { folder, state: 'empty', left, error: null, files: [] });
    }
    let commit = parent;
    if (parentTree !== tree) {
      // the project moved on since this pull request was opened (the work copy took that in): the branch says so too, as a merge
      const moved = parent !== start && (await this.git(folder, ['merge-base', '--is-ancestor', start, parent], { raw: true })).code !== 0;
      commit = (await this.git(folder, ['commit-tree', tree, '-p', parent, ...(moved ? ['-p', start] : []), '-m', String(title || 'Super Agent 的改动').slice(0, 200)])).trim();
      const pushed = await this.git(folder, ['push', '-q', 'origin', commit + ':refs/heads/' + branch], { raw: true, timeout: 5 * 60 * 1000 });
      if (pushed.code !== 0) {
        const e = new GitHubError('推送到 GitHub 没有成功');
        e.detail = pushed.stderr.slice(0, 2000);
        throw e;
      }
    }
    let number = open ? open.number : null, url = open ? open.url : null;
    if (!open) {
      const made = await this.api(['repos/' + link.owner + '/' + link.repo + '/pulls', '-X', 'POST', '-f', 'title=' + String(title || 'Super Agent 的改动').slice(0, 200),
        '-f', 'head=' + branch, '-f', 'base=' + link.branch, '-f', 'body=' + String(body || '').slice(0, 60000)]);
      number = made.number;
      url = made.html_url;
    }
    return this._setPr(request, { folder, owner: link.owner, repo: link.repo, number, url, branch, head: commit, base: start,
      state: 'open', files: open ? mergeFiles(open.files, files) : files, left, error: null, at: Date.now() });
  }

  // The pull requests still open as far as this computer knows, newest first: [{request, folder}] (align.js looks whether they were merged).
  openPrs() {
    return Object.entries(this.data.prs).filter(([, p]) => p.state === 'open' && p.number && p.folder)
      .sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).map(([request, p]) => ({ request, folder: p.folder }));
  }

  // The pull request as GitHub has it now: 'open' | 'merged' | 'closed', and whether it can be merged.
  async refresh(request) {
    const pr = this.pr(request);
    if (!pr || !pr.number || pr.state !== 'open') return pr;
    const now = await this.api(['repos/' + pr.owner + '/' + pr.repo + '/pulls/' + pr.number]).catch(() => null);
    const current = this.pr(request);
    if (current?.state !== 'open' || current.head !== pr.head || current.number !== pr.number ||
        current.owner !== pr.owner || current.repo !== pr.repo)
      throw new GitHubError('合并请求已变化，请重新查看');
    if (!now) return { ...pr, targetDigest: null };
    // Keep the file list bound to our own head. A remote edit must never inherit that list's approval.
    const targetDigest = SHA.test(now.base?.sha) && SHA.test(pr.head) && now.head?.sha === pr.head
      ? codeTarget(now.base.sha, pr.head) : null;
    const state = now.merged ? 'merged' : now.state === 'closed' ? 'closed' : 'open';
    return this._setPr(request, { ...pr, state, targetDigest, mergeable: now.mergeable === false ? false : now.mergeable === true ? true : null });
  }

  // The user's 「合并」: merged on GitHub as one version (squash), its branch removed, the project folder brought up to date.
  async merge(request, approved) {
    const pr = await this.refresh(request);
    if (!pr || !pr.number) throw new GitHubError('找不到这个合并请求');
    if (pr.state === 'closed') throw new GitHubError('这个合并请求在 GitHub 上被关掉了');
    let mergedSha = pr.mergedSha || null;
    if (pr.state === 'open') {
      if (!pr.targetDigest || approved?.targetDigest !== pr.targetDigest || approved.number !== pr.number ||
          approved.owner !== pr.owner || approved.repo !== pr.repo || approved.head !== pr.head)
        throw new GitHubError('合并提案已失效，请重新查看合并请求');
      try {
        const done = await this.api(['repos/' + pr.owner + '/' + pr.repo + '/pulls/' + pr.number + '/merge', '-X', 'PUT', '-f', 'merge_method=squash',
          '-f', 'sha=' + approved.head]);
        if (done && typeof done.sha === 'string' && SHA.test(done.sha)) mergedSha = done.sha;
      } catch (error) {
        if (/not mergeable|conflict|405/i.test(error.detail || '')) throw new GitHubError('GitHub 上的主分支在这期间变了，和这次的改动有冲突，暂时合并不了');
        if (/modified|409/i.test(error.detail || '')) throw new GitHubError('这个合并请求刚刚又有了新改动，请再看一眼');
        throw error;
      }
      await this.api(['repos/' + pr.owner + '/' + pr.repo + '/git/refs/heads/' + pr.branch, '-X', 'DELETE']).catch(() => null);
    }
    const merged = this._setPr(request, { ...pr, state: 'merged', mergedAt: pr.mergedAt || Date.now(), mergedSha, error: null });
    const synced = await this.sync(pr.folder);
    return { pr: merged, synced };
  }
}

function mergeFiles(before = [], after = []) {
  const map = new Map((before || []).map(f => [f.path, f]));
  for (const f of after) map.set(f.path, f);
  return [...map.values()];
}

module.exports = { GitHub, GitHubError, GH, GITIGNORE, repoName, parseRemote, looksSecret, branchOf };
