'use strict';
// 项目资料的文件入口。根目录由软件绑定，工具只接受用 / 分隔的相对路径。
const fs = require('node:fs');
const path = require('node:path');
const { looksSecret } = require('./github');

// 装来的依赖和构建出来的东西：目录照列，从上面往下搜时不进去，要查就把 path 指到里面。
const BUILT = new Set(['node_modules', '__pycache__', '.venv', 'venv', 'dist', 'build', 'target']);

function allowed(name) {
  return Boolean(name && name !== '.' && name !== '..' && !/[\\/:\0]|[. ]$|^\.(git|super-agent|super-agent-run)$|\.(lnk|url|webloc|alias)$/i.test(name) && !looksSecret(name));
}

async function inspect(root, relative) {
  const file = path.join(root, relative);
  const stat = await fs.promises.lstat(file);
  if (!stat.isDirectory() && !(stat.isFile() && stat.nlink === 1)) return null;
  // 同时拒绝目录联接、短文件名别名和被换掉的父目录。
  if (await fs.promises.realpath(file) !== file) return null;
  return { file, stat, relative };
}

// 列、找、读都先经过相同的逐段核对，不跟随任何链接。
async function* files(folder, rel, recursive, signal) {
  const root = await fs.promises.realpath(folder);
  let start = { file: root, relative: '' };
  for (const part of rel ? rel.split('/') : []) {
    if (!allowed(part)) return;
    start = await inspect(root, start.relative ? start.relative + '/' + part : part);
    if (!start) return;
  }
  if (start.stat?.isFile()) { yield start; return; }
  const dirs = [start];
  while (dirs.length) {
    signal?.throwIfAborted();
    const dir = dirs.pop();
    for (const name of await fs.promises.readdir(dir.file)) {
      signal?.throwIfAborted();
      if (!allowed(name)) continue;
      const item = await inspect(root, dir.relative ? dir.relative + '/' + name : name);
      if (!item) continue;
      if (recursive && item.stat.isDirectory()) { if (!BUILT.has(name)) dirs.push(item); }
      else yield item;
    }
  }
}

// 逐块核对，保留交界处识别跨块的密钥。读到文件末尾前不把摘录交出去。
async function scanFile({ file, stat }, signal, take) {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1 || await fs.promises.realpath(file) !== file) return false;
    let carry = '';
    for await (const chunk of handle.createReadStream({ encoding: 'utf8', signal: signal ?? undefined, autoClose: false })) {
      if (chunk.includes('\0') || looksSecret(file, Buffer.from(carry + chunk))) return false;
      carry = chunk.slice(-128);
      take(chunk);
    }
    return true;
  } finally { await handle.close(); }
}

module.exports = { files, scanFile, allowed, BUILT };
