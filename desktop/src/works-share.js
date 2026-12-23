'use strict';
// 作品的公开链接（2026-12-22 用户选「一条公开链接」）: every shared work is one folder of one public repository in the user's own
// GitHub account (super-agent-works), shown to the world by GitHub Pages. Nothing goes through a server of ours, and the link works
// with this computer off. Each time the repository is cloned fresh, that one folder replaced, committed and pushed (never forced).
// Taking a link back deletes the folder; the repository's history on GitHub still has the old files, and the page says so.
const fs = require('node:fs');
const path = require('node:path');
const { repoName } = require('./github');
const { rebase } = require('./works-site');

const REPO = 'super-agent-works';
const MARK = '.super-agent-works';
const README = '# 作品\n\n这里是用 Super Agent 做的东西，一件一个文件夹，由软件自动更新。\n';
class ShareError extends Error { constructor(message, code = null) { super(message); this.code = code; } }

class WorksShare {
  // github: github.js; dir: where the clone is made; repo()/keepRepo(name): the repository used before on this computer
  constructor({ github, dir, repo, keepRepo, wait = ms => new Promise(r => setTimeout(r, ms)), tries = 45 }) {
    Object.assign(this, { github, dir, repo, keepRepo, wait, tries });
    this.line = Promise.resolve();   // one at a time: they all write the same repository
  }

  _alone(run) { const next = this.line.then(run, run); this.line = next.catch(() => {}); return next; }
  async login() { return (await this.github.view().catch(() => null))?.login || null; }

  // The repository the works live in: the one used before, one of that name made by this app on another computer, or a new one.
  async _repository(login) {
    for (const name of new Set([this.repo(), REPO].filter(Boolean))) {
      const it = await this.github.api(['repos/' + login + '/' + name]).catch(error => { if (/HTTP 404/.test(error.detail || '')) return null; throw error; });
      if (!it) continue;
      const ours = await this.github.api(['repos/' + login + '/' + name + '/contents/' + MARK]).catch(() => null);
      if (!ours || it.private) continue;
      return { name, url: it.clone_url };
    }
    const made = await this.github.createRepo(REPO, { description: '用 Super Agent 做的作品', isPrivate: false });
    return { name: made.repo, url: made.cloneUrl };
  }

  // Change the clone with edit(folder), push it, and say which commit is up. Nothing to change: the commit already there.
  async _push(url, words, edit) {
    for (let again = false; ; again = true) {
      fs.rmSync(this.dir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(this.dir), { recursive: true });
      await this.github.git(path.dirname(this.dir), ['clone', '-q', '--depth', '1', url, path.basename(this.dir)]);
      try {
        await this.github.git(this.dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        edit(this.dir);
        fs.writeFileSync(path.join(this.dir, MARK), '1\n');
        fs.writeFileSync(path.join(this.dir, '.nojekyll'), '');
        fs.writeFileSync(path.join(this.dir, 'README.md'), README);
        await this.github.git(this.dir, ['add', '-A', '-f']);
        if ((await this.github.git(this.dir, ['status', '--porcelain'])).trim()) await this.github.git(this.dir, ['commit', '-q', '-m', words]);
        const push = await this.github.git(this.dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main'], { raw: true });
        if (push.code === 0) return (await this.github.git(this.dir, ['rev-parse', 'HEAD'])).trim();
        if (again || !/rejected|fetch first/i.test(push.stderr)) throw Object.assign(new ShareError('没能传到 GitHub，请稍后再试'), { detail: push.stderr });
      } finally { fs.rmSync(this.dir, { recursive: true, force: true }); }   // another computer pushed meanwhile: from its version, once more
    }
  }

  async _pages(where) {
    const now = await this.github.api([where + '/pages']).catch(() => null);
    if (now?.html_url) return now.html_url;
    const on = await this.github.api([where + '/pages', '-X', 'POST', '--input', '-'], { input: JSON.stringify({ build_type: 'legacy', source: { branch: 'main', path: '/' } }) });
    return on.html_url;
  }

  // Files are [{rel, data}]. Returns { url, slug, repo, live }: live false when GitHub is still putting it up.
  publish({ slug, name, id, title, entry, files, onStep = () => {} }) {
    return this._alone(async () => {
      const me = await this.login();
      if (!me) throw new ShareError('请先登录 GitHub', 'login');
      const at = slug || repoName(name).slice(0, 30) + '-' + id.slice(0, 6);
      onStep('upload');
      const repo = await this._repository(me), where = 'repos/' + me + '/' + repo.name;
      this.keepRepo(repo.name);
      const commit = await this._push(repo.url, '更新「' + title + '」', dir => {
        const own = path.join(dir, at);
        fs.rmSync(own, { recursive: true, force: true });
        for (const f of files) {
          const to = path.join(own, ...f.rel.split('/'));
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.writeFileSync(to, /\.html?$/i.test(f.rel) ? rebase(f.data.toString('utf8'), f.rel) : f.data);
        }
      });
      const base = await this._pages(where);
      if (!/^https?:\/\//.test(base || '')) throw new ShareError('GitHub 没有给出网址，请稍后再试');
      onStep('live');
      return { slug: at, repo: repo.name, live: await this._live(where, commit),
        url: base.replace(/\/*$/, '/') + at + '/' + (entry === 'index.html' ? '' : entry.split('/').map(encodeURIComponent).join('/')) };
    });
  }
  async _live(where, commit) {
    for (let i = 0; i < this.tries; i++) {
      const b = await this.github.api([where + '/pages/builds/latest']).catch(() => null);
      if (b?.commit === commit && b.status === 'built') return true;
      if (b?.commit === commit && b.status === 'errored') return false;
      await this.wait(4000);
    }
    return false;
  }

  takeBack({ slug, repo, title }) {
    return this._alone(async () => {
      const me = await this.login();
      if (!me) throw new ShareError('请先登录 GitHub', 'login');
      const it = await this.github.api(['repos/' + me + '/' + repo]).catch(error => { if (/HTTP 404/.test(error.detail || '')) return null; throw error; });
      if (it) await this._push(it.clone_url, '收回「' + title + '」', dir => fs.rmSync(path.join(dir, slug), { recursive: true, force: true }));
    });
  }
}

module.exports = { WorksShare, ShareError, REPO, MARK };
