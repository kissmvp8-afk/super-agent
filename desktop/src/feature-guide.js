'use strict';

// 项目总管的功能手册（2026-12-18 用户：「项目总管应该要对我们软件所拥有的功能十分熟悉，能根据用户要求充分发挥我们软件的优势」）。
// 两部分：roles/features.md 用大白话写的「你手里的本事」，加上从 slash-commands.js 现生成的「/ 命令速查」，
// 所以新加的命令不用再改手册。总管想让用户用上某条命令时，把它做成选择题的一个选项（coordinator-choice.js），用户点一下就执行。
const { role } = require('./roles');
const slashCommands = require('./slash-commands');

// A command worth listing: not a short way of writing another one, and not a desktop panel (those open locally and the main process refuses them, main.js 「只在电脑上用」).
const offerable = command => command && command.kind !== 'panel' && !command.short;

// One line per command, grouped as the picker groups them: 「/swarm 子代理同时干：说明（例：/swarm 4 分章 把论文写完）」.
function cheatSheet() {
  const lines = [];
  for (const group of slashCommands.GROUPS) {
    const list = slashCommands.COMMANDS.filter(c => c.group === group.id && offerable(c));
    if (!list.length) continue;
    lines.push('· ' + group.title + '：');
    for (const c of list) {
      lines.push('  /' + c.name + ' ' + c.title + (c.note ? '：' + c.note : '') + (c.hint ? '（例：' + c.hint + '）' : '') + (c.desktopOnly ? '［仅电脑］' : ''));
    }
  }
  return lines.join('\n');
}

let cached = null;
function guide() {
  if (!cached) {
    cached = [
      role('features'),
      '## / 命令速查（用户在聊天框打 / 就能用；你也可以把命令放进选择题的选项里，用户点一下就执行）\n' + cheatSheet(),
    ].join('\n\n');
  }
  return cached;
}

module.exports = { guide, cheatSheet };
