'use strict';
// Local append-only, scoped to opt-in projects on this desktop. No catalogue or public contribution path.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeStateJson } = require('./state-json');
const { lessonText, blockingKinds } = require('./redaction');

const hash = value => createHash('sha256').update(value).digest('hex');
function validTeam(id) { return typeof id === 'string' && /^[\p{L}\p{N}_-]{1,48}$/u.test(id); }
function clean(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || blockingKinds(value).length)
    throw new Error('条目为空、过长或含有敏感信息');
  const text = lessonText(value, max);
  if (!text) throw new Error('条目没有可用内容');
  return text;
}
function entry(value) {
  if (value?.kind === 'lesson') return { kind: 'lesson', text: clean(value.text, 600) };
  if (value?.kind !== 'expert' || !Array.isArray(value.checks) || !value.checks.length || value.checks.length > 32)
    throw new Error('请选择一张专家卡');
  return { kind: 'expert', name: clean(value.name, 60), checks: value.checks.map(c => clean(c, 400)) };
}
function directory(dir, create) {
  if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('团队目录权限不安全');
}
class TeamScope {
  constructor(dataDir, teamFor) {
    this.root = path.join(dataDir, 'teams');
    this.teamFor = teamFor;
  }
  folder(project, create = false) {
    const id = this.teamFor(project);
    if (!validTeam(id)) throw new Error('当前项目没有启用团队库');
    const folder = path.join(this.root, hash(id));
    directory(this.root, create);
    directory(folder, create);
    return folder;
  }
  append(project, value) {
    const item = entry(value);
    const id = hash(JSON.stringify(item));
    const file = path.join(this.folder(project, true), id + '.json');
    try { writeStateJson(file, item, undefined, { exclusive: true }); }
    catch (error) {
      if (error.code !== 'EEXIST' || !this.list(project).some(item => item.id === id)) throw error;
    }
    return id;
  }
  list(project) {
    if (!this.teamFor(project)) return [];
    let folder;
    try { folder = this.folder(project); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const entries = [];
    for (const name of fs.readdirSync(folder)) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const file = path.join(folder, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) continue;
        const data = fs.readFileSync(file, 'utf8'), id = hash(data);
        if (name === id + '.json') entries.push({ id, ...entry(JSON.parse(data)) });
      } catch { /* damaged or untrusted entries never become context */ }
    }
    return entries;
  }
}
module.exports = { TeamScope, validTeam, entry };
