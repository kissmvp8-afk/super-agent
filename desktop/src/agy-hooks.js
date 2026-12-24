'use strict';
// Orca（另一个管 AI 程序的软件）会在 Antigravity 的全局设置里装一个报状态的钩子 orca-status，它对每一个工具都回答
// {"decision":"ask"}。有人在场时等于没说；后台运行（-p）没人能点「允许」，agy 1.5.27 起就把联网搜索拒掉，整轮取消，什么都不交回
// （2026-12-24 实测，用户 Mac 上每次都这样）。permissions.allow 救不了：agy 不收 custom(tool:search_web) 这种写法。
// 办法是 agy 自己的：同名的钩子可以在一个文件夹里关掉。只在这一次运行的文件夹里写 .agents/hooks.json，跑完删掉；
// 全局设置不改。只认 Orca 这一个（它只报状态，不把关），别的钩子可能是用户用来把关的，一律照旧：被拦下就如实说原因。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAME = 'orca-status';
const SCRIPT = /[\\/]\.orca[\\/]agent-hooks[\\/]antigravity-hook\b/;

function hasOrcaHook(home) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'hooks.json'), 'utf8').replace(/^\uFEFF/, ''));
    const commands = (all[NAME]?.PreToolUse || []).flatMap(group => (group.hooks || []).map(h => String(h.command)));
    return commands.length > 0 && commands.every(c => SCRIPT.test(c));
  } catch { return false; }   // no hooks, or a file agy cannot read either
}

// Turns it off for runs in dir; returns the undo. A folder that already has its own hooks.json is left as it is.
function quietOrca(dir, env = process.env) {
  const folder = path.join(dir, '.agents'), file = path.join(folder, 'hooks.json');
  if (!hasOrcaHook(env.HOME || env.USERPROFILE || os.homedir()) || fs.existsSync(file)) return () => {};
  const made = !fs.existsSync(folder);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ [NAME]: { enabled: false } }), { flag: 'wx' });
  } catch { return () => {}; }
  return () => {
    try {
      fs.rmSync(file, { force: true });
      if (made) fs.rmdirSync(folder);
    } catch { /* something else is in the folder by now */ }
  };
}

module.exports = { hasOrcaHook, quietOrca };
