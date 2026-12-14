'use strict';
// GitHub links as reading material for the survey and research floors (literature-order.js). A link is read from GitHub's
// plain-text copy, never the web page, which is mostly menus and scripts:
//   · a repository or folder: its README (raw.githubusercontent.com, trying the usual README names);
//   · a file: that file;
//   · an issue or pull request: its title, text and first comments, from GitHub's public API;
//   · a release: its notes.
// A private repository opens only through the GitHub account the person signed in to in the app (github.js `api`, set from
// main.js with useAccount): the public copies are tried first, the account only when they say not found.
const GH_NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const README_NAMES = ['README.md', 'readme.md', 'README.rst', 'README.txt', 'README'];
const MAX_TEXT = 18000;
const MAX_COMMENTS = 30;

let account = null;   // (args) => parsed JSON of `gh api <args>`, or null when GitHub is not set up
function useAccount(api) { account = typeof api === 'function' ? api : null; }

// A file link may point at lines (#L10-L40); the words around a link in a source label ("ppo.yml（CartPole-v1 那段）") say which
// part of a long file matters (5th CartPole run: the writing floor got the top of ppo.yml, cut before CartPole's section).
function linesOf(url) {
  const m = /^#L(\d{1,6})(?:-L(\d{1,6}))?$/.exec(url.hash || '');
  return m ? { from: Number(m[1]), to: Number(m[2] || m[1]) } : null;
}
function focusOf(address, url) {
  const words = String(address || '').replace(/https?:\/\/\S+/g, ' ').match(/[A-Za-z][A-Za-z0-9_.-]{2,40}/g) || [];
  return [...new Set(words.filter(w => !/^(?:https?|www|com|github|the|and|for|yml|yaml|json|py)$/i.test(w)))].slice(0, 6);
}
function githubSource(url, address = '') {
  const lines = linesOf(url), focus = focusOf(address, url);
  const extra = { ...(lines ? { lines } : {}), ...(focus.length ? { focus } : {}) };
  if (url.hostname === 'raw.githubusercontent.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 4 || !parts.every(p => GH_NAME.test(p))) throw Error('请提供有效的 GitHub 文件链接');
    const [owner, name, ref, ...rest] = parts;
    return { url: 'https://github.com/' + owner + '/' + name + '/blob/' + parts.slice(2).join('/'), download: 'https://raw.githubusercontent.com/' + parts.join('/'),
      title: owner + '/' + name + ' ' + rest.join('/'), github: owner + '/' + name, file: { ref, path: rest.join('/') }, ...extra };
  }
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[1]) parts[1] = parts[1].replace(/\.git$/i, '');
  if (parts.length < 2 || !parts.every(p => GH_NAME.test(p))) throw Error('请提供有效的 GitHub 仓库链接');
  const [owner, name, kind, ref, ...rest] = parts;
  const repo = owner + '/' + name, raw = 'https://raw.githubusercontent.com/' + repo + '/', page = 'https://github.com/' + parts.join('/');
  if (kind === 'blob' && ref && rest.length)
    return { url: page, download: raw + ref + '/' + rest.join('/'), title: repo + ' ' + rest.join('/'), github: repo, file: { ref, path: rest.join('/') }, ...extra };
  if (!kind || (kind === 'tree' && ref)) {
    const dir = (kind ? ref : 'HEAD') + '/' + (rest.length ? rest.join('/') + '/' : '');
    const [download, ...fallbacks] = README_NAMES.map(n => raw + dir + n);
    return { url: page, download, fallbacks, title: repo + (rest.length ? ' ' + rest.join('/') : ''), github: repo,
      readme: { ref: kind ? ref : null, dir: rest.join('/') } };
  }
  if ((kind === 'issues' || kind === 'pull') && /^\d{1,9}$/.test(ref || '') && !rest.length)
    return { url: 'https://github.com/' + repo + '/' + kind + '/' + ref, title: repo + (kind === 'pull' ? ' PR #' : ' issue #') + ref, github: repo, issue: Number(ref) };
  if (kind === 'releases' && ref === 'tag' && rest.length === 1)
    return { url: page, title: repo + ' ' + rest[0], github: repo, release: rest[0] };
  // a discussion, wiki page or anything else: the page itself
  return { url: page, download: page, github: repo };
}

// GitHub's public API without a token (60 calls an hour per address: one link is one to three calls), then the account.
async function apiJson(path, { fetcher = fetch, signal } = {}) {
  let status = 0;
  try {
    const res = await fetcher('https://api.github.com/' + path, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Super-Agent-Documentation' },
      signal: signal || AbortSignal.timeout(15000) });
    status = res.status;
    if (res.ok) return await res.json();
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) throw error;
  }
  // not found to the public (private) or the hourly allowance used up: the person's own GitHub account, when set up
  if (account && (status === 0 || status === 401 || status === 403 || status === 404 || status === 429)) {
    try { return await account([path]); } catch { /* not signed in, or no access either */ }
  }
  const e = Error(status === 403 || status === 429 ? 'GitHub 暂时不让读（每小时的公开额度用完了），稍后再试' : 'GitHub 上找不到它（可能是私有的或已删除）');
  e.retryable = status === 403 || status === 429 || status === 0 || status >= 500;
  throw e;
}

const clip = (s, n) => String(s || '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, n);
const decode = (file) => file && file.encoding === 'base64' && typeof file.content === 'string' ? Buffer.from(file.content, 'base64').toString('utf8') : null;

// The text of a GitHub source that is not a plain download, or a private repository's file or README through the account.
async function readGithub(s, { fetcher = fetch, signal } = {}) {
  const [owner, name] = s.github.split('/');
  const base = 'repos/' + owner + '/' + name;
  if (s.issue) {
    const item = await apiJson(base + '/issues/' + s.issue, { fetcher, signal });
    let comments = [];
    if (item.comments > 0) {
      try { comments = await apiJson(base + '/issues/' + s.issue + '/comments?per_page=' + MAX_COMMENTS, { fetcher, signal }); } catch { comments = []; }
    }
    const kind = item.pull_request ? 'Pull request' : 'Issue';
    const text = [kind + ' #' + item.number + ': ' + clip(item.title, 300), 'State: ' + (item.state || 'unknown') + (item.user?.login ? ' · by ' + item.user.login : ''),
      '', clip(item.body, 8000),
      ...(Array.isArray(comments) ? comments : []).map(c => '\n--- comment by ' + (c.user?.login || 'someone') + ' ---\n' + clip(c.body, 2000))].join('\n');
    return { text: text.slice(0, MAX_TEXT) };
  }
  if (s.release) {
    const rel = await apiJson(base + '/releases/tags/' + encodeURIComponent(s.release), { fetcher, signal });
    return { text: ('Release ' + clip(rel.name || rel.tag_name, 300) + '\n\n' + clip(rel.body, MAX_TEXT)).slice(0, MAX_TEXT) };
  }
  // the raw copy did not open: a private repository, read through the account only
  if (!account) throw Error('GitHub 上的「' + s.github + '」没读到说明文件（仓库可能是私有的：在软件里登录 GitHub 后就能读你有权限的仓库）');
  let file;
  try {
    if (s.file) file = await account([base + '/contents/' + s.file.path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(s.file.ref)]);
    else file = await account([base + '/readme' + (s.readme?.dir ? '/' + s.readme.dir.split('/').map(encodeURIComponent).join('/') : '') + (s.readme?.ref ? '?ref=' + encodeURIComponent(s.readme.ref) : '')]);
  } catch { file = null; }
  const text = decode(file);
  if (!text) throw Error('GitHub 上的「' + s.github + '」没读到' + (s.file ? '这个文件' : '说明文件') + '（你登录的 GitHub 账号也看不到，可能已改名或没有 README）');
  return { text: s.file ? fileText(text, s) : text.slice(0, MAX_TEXT * 2) };
}

// The part of a file worth reading: the linked lines with a little context, else (a file too long to give whole) the stretch
// around the first line naming a focus word, else its beginning. Line breaks are kept: a config file means nothing flattened.
function fileText(text, s, limit = 15000) {
  const all = String(text || '').replace(/\r/g, '').split('\n');
  if (s.lines) {
    const a = Math.max(1, s.lines.from - 5), b = Math.min(all.length, Math.max(s.lines.to, s.lines.from) + 5);
    return ('（' + (s.title || s.github) + ' 第 ' + a + '–' + b + ' 行）\n' + all.slice(a - 1, b).join('\n')).slice(0, limit);
  }
  const whole = all.join('\n');
  if (whole.length <= limit) return whole;
  const hit = (s.focus || []).map(w => all.findIndex(line => line.toLowerCase().includes(w.toLowerCase()))).filter(i => i >= 0);
  const start = hit.length ? Math.max(0, Math.min(...hit) - 15) : 0;
  let out = '', n = start;
  while (n < all.length && out.length + all[n].length + 1 <= limit) out += all[n++] + '\n';
  return (start ? '（' + (s.title || s.github) + ' 第 ' + (start + 1) + '–' + n + ' 行，全文 ' + all.length + ' 行）\n' : '') + out;
}

module.exports = { githubSource, readGithub, useAccount, fileText, README_NAMES };
