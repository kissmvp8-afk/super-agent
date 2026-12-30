'use strict';
// Experts travel as provider-independent role files, so an existing public library can index and verify every version.
const tasteNotes = require('./expert-tastes');
const { PUBLIC, roleFile } = require('./library');
const { scrubText, blockingKinds, lessonText } = require('./redaction');
const { profile, hash } = require('./experts');
const { isAnon } = require('./yugong-inbox');
const prefix = 'Super Agent 专家 v1 ';
const repo = 'repos/' + PUBLIC.owner + '/' + PUBLIC.repo;
function meta(summary) {
  const m = /^专家公寓 · ([a-f0-9]{16}) · v([1-9]\d{0,5}) · @([a-z\d-]{1,39}) · (first|r-[a-f0-9]{16})$/i.exec(summary);
  return m && { series: m[1], version: Number(m[2]), author: m[3], root: m[4] };
}
function scan(text) {
  const result = scrubText(text);
  if (/(?:[A-Za-z]:[\\/]|(?:^|[\s"'（(])(?:~\/|\/(?:Users|home|workspace|private|tmp|mnt|var|opt)\/))/.test(text))
    throw new Error('内容里有本地路径，请处理后再分享');
  if (!result || result.redactions.length || blockingKinds(text).length)
    throw new Error('内容里有密钥或私人信息，请处理后再分享');
}
// meta() validates the entire summary. Only a non-anonymous login is free text:
// the series and first-role hashes can contain a phone-shaped run of digits.
function scanCard(name, metadata, prompt) {
  scan([name, isAnon(metadata.author) ? '' : metadata.author, prompt].join('\n'));
}
function pack(p, metadata) {
  const { series, version, author, root = 'first' } = metadata;
  const fields = {
    templates: p.templates,
    triggers: p.triggers,
    checks: p.checks.map(({ level, text }) => ({ level, text })),
    knowledge: p.knowledge.map((k) => k.text),
    tastes: p.tastes,
    used: p.used,
    blocked: p.blocked,
  };
  const summary = '专家公寓 · ' + series + ' · v' + version + ' · @' + author + ' · ' + root;
  const m = meta(summary);
  if (!m) throw new Error('公共专家的作者或版本有误');
  const prompt = prefix + JSON.stringify(fields);
  scanCard(p.name, m, prompt);
  if (prompt.length > 4000) throw new Error('选中的条目过多，请减少一些再提交');
  return roleFile({ name: p.name, summary, prompt, steps: ['plan', 'write', 'review'], ai: null });
}
function unpack(role) {
  const m = meta(role?.summary);
  if (!m || !role.prompt.startsWith(prefix)) throw new Error('找不到这份专家卡片');
  scanCard(role.name, m, role.prompt);
  const data = JSON.parse(role.prompt.slice(prefix.length));
  if (!Array.isArray(data.knowledge) || ![data.used, data.blocked].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new Error('公共专家履历有误');
  return {
    ...profile({ ...data, name: role.name, knowledge: data.knowledge.map((text) => ({ text, source: '来自公共库' })) }),
    used: data.used,
    blocked: data.blocked,
    origin: { ...m, root: m.root === 'first' ? role.id : m.root, role: role.id },
  };
}
class ExpertLibrary {
  constructor(experts, services) {
    this.experts = experts;
    this.services = services;
    this.previews = new Map();
    this.info = new Map();
  }
  async prepare(p, rewrite, projects) {
    const last = this.experts.data.publications?.[p.id];
    const author = await this.author(last);
    const metadata = {
      series: hash(author.toLowerCase() + '|' + p.id),
      version: (last?.version || 0) + 1,
      author,
      root: last?.root || 'first',
    };
    const scrub = (t) => {
      let clean = lessonText(t);
      for (const name of projects.map((x) => require('node:path').basename(x)).filter(Boolean))
        clean = clean.split(name).join('该项目');
      return clean.replace(/[-+]?\d+(?:[.,]\d+)*/g, '记录值');
    };
    // AI gets an already scrubbed list; its output is never selected by default.
    const originals = p.knowledge.map((k) => scrub(k.text));
    const clean = originals.length && rewrite ? await rewrite(originals) : [];
    if (
      !Array.isArray(clean) ||
      clean.length !== (rewrite ? originals.length : 0) ||
      clean.some((t) => typeof t !== 'string' || !t.trim())
    )
      throw new Error('知识脱敏结果不完整，请重试');
    const knowledge = clean.map((text) => ({ text: scrub(text).slice(0, 400), source: '来自公共库' }));
    const { tasteEntries, managedTastes, ...card } = p;
    const tastes = (tasteEntries || p.tastes.map(tasteNotes.parse))
      .map(e => tasteNotes.format({ scene: scrub(e.scene), text: scrub(e.text), projects: [] }));
    const draft = { ...card, tastes, knowledge, metadata };
    scan(JSON.stringify([p.name, p.triggers, p.checks, knowledge]));
    const token = hash(JSON.stringify(draft));
    this.previews.set(token, draft);
    return { token, ...draft, knowledgeUnavailable: !rewrite && originals.length > 0 };
  }
  // Who publishes this expert: every version keeps the first version's author. Without a GitHub account (and with the inbox
  // deployed) that is this computer's submission key, shown as 「匿名投稿者」.
  async author(last) {
    if (last?.author) return last.author;
    const account = await this.services.account();
    if (account?.login) return account.login;
    if (last) throw new Error('这位专家的首版是用 GitHub 账号交的，请先在电脑上登录 GitHub');
    const inbox = this.services.inbox;
    if (inbox?.ready()) return inbox.author();
    throw new Error('请先在电脑上登录 GitHub');
  }
  async same(author) {
    if (isAnon(author)) return this.services.inbox?.ready() && this.services.inbox.author() === author.toLowerCase();
    return (await this.services.account())?.login?.toLowerCase() === author.toLowerCase();
  }
  // The knowledge lines, from the first, that fit on one public card.
  fitting(token) {
    const d = this.previews.get(token);
    for (let n = d.knowledge.length; ; n--) {
      try { pack({ ...d, knowledge: d.knowledge.slice(0, n), tastes: [] }, d.metadata); }
      catch (error) { if (n && /条目过多/.test(error.message)) continue; throw error; }
      return d.knowledge.slice(0, n).map((_, i) => i);
    }
  }
  async upload(input) {
    const d = this.previews.get(input.token);
    if (!d || !Array.isArray(input.knowledge) || !Array.isArray(input.tastes)) throw new Error('请先看脱敏预览');
    const select = (list, indices) =>
      [...new Set(indices)].map((i) => {
        if (!Number.isInteger(i) || i < 0 || i >= list.length) throw new Error('勾选已变化');
        return list[i];
      });
    const p = { ...d, knowledge: select(d.knowledge, input.knowledge), tastes: select(d.tastes, input.tastes) };
    const role = pack(p, d.metadata);
    const prepared = await this.services.prepareSubmission(role);
    if (
      !(await this.services.confirm(
        '公开这份专家卡片？',
        [
          p.name,
          ...p.triggers,
          ...p.checks.map((c) => c.text),
          ...p.knowledge.map((k) => k.text),
          ...p.tastes,
          require('./public-submission').words(prepared.submission),
          '请过 ' + p.used + ' 次，挡下 ' + p.blocked + ' 个问题',
        ].join('\n'),
      ))
    )
      return null;
    if (!(await this.same(d.metadata.author)))
      throw new Error(isAnon(d.metadata.author) ? '本机投稿钥匙已变化，请重新预览' : 'GitHub 账号已变化，请重新预览');
    if ((this.experts.data.publications?.[d.id]?.version || 0) + 1 !== d.metadata.version)
      throw new Error('已经有新版提交，请重新预览');
    this.previews.delete(input.token);
    let url;
    try {
      url = await this.services.upload(role, prepared.submission, isAnon(d.metadata.author) ? 'inbox' : 'github');
    } catch (e) {
      this.previews.set(input.token, d);
      throw e;
    }
    (this.experts.data.publications ??= {})[d.id] = {
      version: d.metadata.version,
      root: d.metadata.root === 'first' ? role.id : d.metadata.root,
      author: d.metadata.author,
    };
    this.experts.save();
    return url;
  }
  async catalogue() {
    const catalog = this.services.catalog();
    this.lastRefresh = await catalog.refresh();
    const all = catalog
      .roles()
      .map((r) => ({ ...r, meta: meta(r.summary) }))
      .filter((r) => r.meta);
    if (!all.length && this.lastRefresh?.error) throw new Error(this.lastRefresh.error);
    return all.sort((a, b) => b.meta.version - a.meta.version);
  }
  read(endpoint) {
    return this.services.publicRead ? this.services.publicRead(endpoint) : this.services.api([endpoint]);
  }
  async pull(roleId, author) {
    const key = roleId + ':' + author;
    if (this.info.has(key)) return this.info.get(key);
    const head = 'role-' + roleId.slice(2);
    const result = await this.read(
      'search/issues?q=' + encodeURIComponent('repo:' + PUBLIC.owner + '/' + PUBLIC.repo + ' is:pr is:merged head:' + head),
    );
    // An anonymous expert's pull request is opened by the inbox's GitHub App, which only accepts an expert card whose author is
    // the sender's own key; a GitHub user's is opened by that user.
    const opener = isAnon(author) ? this.services.inbox?.bot() : author;
    const by = (p) => p.user?.login?.toLowerCase() === opener?.toLowerCase();
    const hit = opener && (result.items?.find(by) || (await this.introduced(roleId)).find(by));
    if (!hit) throw new Error('暂未能核实公共库作者，稍后再试');
    this.info.set(key, hit.number);
    return hit.number;
  }
  // One pull request may bring several experts (Yu-Gong takes up to 20 of one kind), so its branch is not named after each of them:
  // then the merged pull request that first added this role's file is the one that published it.
  async introduced(roleId) {
    const commits = await this.read(repo + '/commits?per_page=100&path=roles/' + roleId + '.json');
    const first = Array.isArray(commits) ? commits.at(-1)?.sha : null;
    if (!/^[0-9a-f]{40}$/.test(first || '')) return [];
    const pulls = await this.read(repo + '/commits/' + first + '/pulls');
    const upstream = (PUBLIC.owner + '/' + PUBLIC.repo).toLowerCase();
    return Array.isArray(pulls) ? pulls.filter((p) => p.merged_at && p.base?.repo?.full_name?.toLowerCase() === upstream) : [];
  }
  async stats(origin) {
    const number = await this.pull(origin.root, origin.author);
    const users = new Set(),
      marker = '<!-- super-agent-expert-adopt:' + origin.series + ' -->';
    for (let page = 1; ; page++) {
      const entries = await this.read(repo + '/issues/' + number + '/comments?per_page=100&page=' + page);
      if (!Array.isArray(entries)) throw new Error('请用人数暂时读不到');
      for (const c of entries) if (c.body === marker && c.user?.login) users.add(c.user.login.toLowerCase());
      if (entries.length < 100) break;
    }
    return { number, marker, users };
  }
  async preview(id, project, adopting = false) {
    const catalog = this.services.catalog();
    // A preview uses an existing pin but cannot freeze a new asset on the user's behalf.
    const pinned = project && catalog.frozen?.(project, 'roles/' + id + '.json');
    const role = pinned || await catalog.getRole(id, adopting ? project : undefined);
    const p = unpack(role);
    // An exact bundled digest authenticates the offline card. Never trust an author string by itself.
    if (role.trust === 'official' && (pinned || this.services.offline?.())) return { ...p, adoptions: null };
    await this.pull(id, p.origin.author);
    if (p.origin.root !== id) {
      const first = unpack(await catalog.getRole(p.origin.root)).origin;
      if (
        first.version !== 1 ||
        first.root !== p.origin.root ||
        first.series !== p.origin.series ||
        first.author.toLowerCase() !== p.origin.author.toLowerCase()
      )
        throw new Error('新版专家与首版作者或编号不一致');
    }
    const stats = await this.stats(p.origin);
    return { ...p, adoptions: stats.users.size };
  }
  async adopt(input, project) {
    const p = await this.preview(input.id, project, true);
    const rows = Array.isArray(input.knowledge) ? input.knowledge : [],
      tastes = Array.isArray(input.tastes) ? input.tastes : [];
    p.knowledge = p.knowledge.filter((_, i) => rows.includes(i));
    p.tastes = p.tastes.filter((_, i) => tastes.includes(i));
    const id = 'x-' + hash(p.origin.author.toLowerCase() + '|' + p.origin.series),
      previous = this.experts.data.profiles[id];
    if (previous && (previous.origin.root !== p.origin.root || previous.origin.version >= p.origin.version))
      throw new Error('已是这一版或更新版本');
    if (previous) {
      const current = this.experts.get(id);
      p.knowledge.push(
        ...current.knowledge.filter((k) => k.source !== '来自公共库' && !p.knowledge.some((a) => a.text === k.text)),
      );
      p.tastes = [...new Set([...current.tastes, ...p.tastes])];
      p.checks.push(
        ...current.checks.filter(
          (c) =>
            !previous.checks.some((b) => b.level === c.level && b.text === c.text) &&
            !p.checks.some((b) => b.level === c.level && b.text === c.text),
        ),
      );
      p.triggers = [...new Set([...p.triggers, ...current.triggers.filter((t) => !previous.triggers.includes(t))])];
      (this.experts.data.refresh ??= {})[id] = true;
    }
    this.experts.data.profiles[id] = profile(p);
    this.experts.save();
    // Publishing an identifiable adoption is a separate opt-in; private installs stay private.
    if (
      input.record === true &&
      (await this.services.account()) &&
      (await this.services.confirm('以你的 GitHub 账号公开这次请用？', '公共库只记录账号和专家编号。'))
    ) {
      const stats = await this.stats(p.origin),
        me = await this.services.account();
      if (me && !stats.users.has(me.login.toLowerCase()))
        await this.services.api([repo + '/issues/' + stats.number + '/comments', '-X', 'POST', '-f', 'body=' + stats.marker]);
    }
    return id;
  }
}
module.exports = { ExpertLibrary, meta, pack, unpack };
