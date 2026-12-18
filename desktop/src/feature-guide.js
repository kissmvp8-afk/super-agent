'use strict';

// 项目总管的功能手册（2026-12-18 用户：「项目总管应该要对我们软件所拥有的功能十分熟悉，能根据用户要求充分发挥我们软件的优势」）。
// 两部分：roles/features.md 用大白话写的「你手里的本事」，加上从 slash-commands.js 现生成的「/ 命令速查」，
// 所以新加的命令不用再改手册。总管觉得某条命令能帮上忙时，在回答 JSON 的 commands 里写 0–2 条完整命令；
// commandOffers() 只留下真能认出的命令，挂在回答下面，用户点一下就填进输入框（不替用户发，用户可以改了再发）。
const { role } = require('./roles');
const slashCommands = require('./slash-commands');

const MAX_OFFERS = 2;
const MAX_TEXT = 160;

// A command a chip may carry: not a desktop panel (those open locally and the main process refuses them, main.js 「只在电脑上用」).
const offerable = command => command && command.kind !== 'panel';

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
      '## / 命令速查（用户在聊天框打 / 就能用；你也可以在 commands 里替用户备好，用户点一下就填进输入框）\n' + cheatSheet(),
    ].join('\n\n');
  }
  return cached;
}

// The commands the coordinator offered, kept only when each starts with a command the app knows: [{ text, command, title, desktopOnly }].
function commandOffers(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const text = String(typeof item === 'string' ? item : item?.text || '').replace(/\s+/g, ' ').trim().replace(/^／/, '/').slice(0, MAX_TEXT);
    const hit = slashCommands.read(text);
    if (!hit || !offerable(hit.command) || seen.has(text)) continue;
    seen.add(text);
    out.push({ text, command: hit.command.name, title: hit.command.title, ...(hit.command.desktopOnly ? { desktopOnly: true } : {}) });
    if (out.length >= MAX_OFFERS) break;
  }
  return out;
}

module.exports = { guide, cheatSheet, commandOffers, MAX_OFFERS };
