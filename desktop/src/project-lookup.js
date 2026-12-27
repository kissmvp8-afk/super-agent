'use strict';
const { files, scanFile, BUILT } = require('./project-files');
const { sections, records } = require('./project-records');

const PAGE = 8000;
const directory = Object.entries(sections).map(([key, name]) => key + ' ' + name).join('\n');
function tool(name, description, required = []) {
  const properties = {
    path: { type: 'string', description: '目录名或记录路径。省略表示整个项目' },
    offset: { type: 'integer', minimum: 0, description: '从第几个字符起，默认 0，翻页用上次返回的 next' },
  };
  if (name === 'project_find') properties.query = { type: 'string', description: '要找的原文片段，忽略大小写' };
  return { name, description, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}
const tools = [
  tool('project_list', '列本项目的目录、记录编号或文件夹内容'),
  tool('project_find', '在本项目指定范围递归找原文，返回路径、位置和上下文。文件夹 ' + [...BUILT].join('、') + ' 是装来或构建出来的，默认不进去，要查就把 path 指到里面', ['query']),
  tool('project_read', '按具体路径读一条记录或一段文件原文', ['path']),
];

// 只保留本页和用来判断还有没有下一页的一个字符。文件通过密钥检查后才合入本页。
class Page {
  constructor(skip) { this.skip = skip; this.text = ''; }
  get full() { return this.text.length > PAGE; }
  add(chunk) {
    if (this.full) return;
    this.text += chunk.slice(this.skip, this.skip + PAGE + 1 - this.text.length);
    this.skip = Math.max(0, this.skip - chunk.length);
  }
  result(offset) {
    const n = this.full && /[\uD800-\uDBFF]/.test(this.text[PAGE - 1]) ? PAGE - 1 : PAGE;
    return { text: this.text.slice(0, n) || '没有这条记录', ...(this.full ? { next: offset + n } : {}) };
  }
}

// 跨块保留还没比较完的片段，位置也按整份文件计算。
function finder(page, path, query) {
  let carry = '', position = 0;
  const needle = query.toLowerCase();
  return chunk => {
    if (page.full) return;
    const text = carry + chunk, lower = text.toLowerCase();
    let at = 0;
    while (!page.full && (at = lower.indexOf(needle, at)) !== -1) {
      const start = Math.max(0, at - 100);
      page.add(path + ' @' + (position + start) + ' ' + text.slice(start, at + needle.length + 160) + '\n');
      at += needle.length;
    }
    const keep = Math.max(at, text.length - needle.length + 1);
    position += keep;
    carry = text.slice(keep);
  };
}

function progress(tool, path) {
  const round = /^tasks\/[^/]+\/rounds\/(\d+)$/.exec(path);
  if (round) return '在翻第 ' + round[1] + ' 轮实验的记录';
  const name = { tasks: '任务记录', floors: '各层的交接记录', chat: '以前的聊天', decisions: '你拍过的板', memory: '项目记忆', files: '项目文件' }[path.split('/')[0]];
  return (tool === 'project_find' ? '在查找' : '在翻') + (name || '项目资料');
}

function createLookup(source, report = () => {}) {
  const entries = records(source);
  async function query(tool, { path = '', query, offset = 0 }, signal) {
    signal?.throwIfAborted();
    const list = tool === 'project_list', find = tool === 'project_find';
    if (!tools.some(t => t.name === tool)) return { text: '没有这个工具' };
    if (typeof path !== 'string' || !Number.isSafeInteger(offset) || offset < 0 || (find && (typeof query !== 'string' || !query))) return { text: '查询参数不对' };
    report(progress(tool, path));
    const section = path.split('/')[0];
    if (!list && !find && !path.includes('/')) return { text: '请给出具体记录或文件的路径' };
    let page = new Page(offset);
    if (list && !path) page.add(directory);
    else for (const key of path ? [section] : Object.keys(sections)) {
      if (key === 'files') {
        const rel = path.slice('files/'.length).replace(/\/$/, '');
        try {
          for await (const item of files(source.folder, rel, find, signal)) {
            const name = 'files/' + item.relative;
            if (list) page.add(name + (item.stat.isDirectory() ? '/' : '') + '\n');
            else if (item.stat.isFile() && (find || name === path)) {
              const part = Object.assign(new Page(), page);
              const take = find ? finder(part, name, query) : chunk => part.add(chunk);
              if (await scanFile(item, signal, take)) page = part;
            }
            if (page.full) break;
          }
        } catch (error) {
          if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(error.code)) throw error;
        }
      } else {
        for await (const [name, value] of entries(key, path, list, signal)) {
          if (list) page.add(name + ' ' + value + '\n');
          else if (find) finder(page, name, query)(value);
          else page.add(value);
          if (page.full) break;
        }
      }
      if (page.full) break;
    }
    return page.result(offset);
  }
  return { query, tools };
}

module.exports = { createLookup, directory, tools };
