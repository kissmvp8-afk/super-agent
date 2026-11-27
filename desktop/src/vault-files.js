'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { merged } = require('./obsidian');

// Only fixed relative names under the selected vault. Reject links at every component, including an existing target.
function locate(root, parts) {
  if (!root || !path.isAbsolute(root)) throw new Error('请先选择自己的 Obsidian 笔记库');
  let dir = fs.realpathSync(root);
  for (const part of parts) {
    if (typeof part !== 'string' || !part.trim() || /[/\\:\0]/.test(part) || part === '.' || part === '..')
      throw new Error('笔记文件名不对');
    dir = path.join(dir, part);
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('笔记位置是链接，请选择普通文件夹');
  }
  return dir;
}
function write(root, parts, content, { managed = false, onlyMissing = false, expected } = {}) {
  const file = locate(root, parts);
  if (onlyMissing && fs.existsSync(file)) return;
  if (managed) content = merged(file, String(content).replace(/<!--\s*super-agent:(?:start|end)/gi, 'super-agent'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 });
  try {
    if (expected && !fs.readFileSync(locate(root,parts)).equals(expected)) throw new Error('笔记刚有改动，保留最新版');
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
module.exports = { locate, write };
