'use strict';
// 导出到 Obsidian: the project's modules, what each really built, the interface agreements and the messages between modules, as
// plain Markdown notes with [[links]] plus one canvas (项目地图.canvas) that draws the modules and who uses whose interface. Written
// into a folder the user picks (their Obsidian vault, or any folder: the notes are ordinary Markdown). Only ever writes inside
// <picked>/Super Agent/<project title>/, and only files it names itself; nothing is read back.

const fs = require('node:fs');
const path = require('node:path');

const STATE = { waiting: '还没开始', reviewing: '写好了，等检查', accepting: '等你验收', done: '已完成', failed: '需要你看一下' };

// A name that is safe as a file name everywhere and inside [[...]] links.
function noteName(text, fallback = '未命名') {
  const name = String(text || '').replace(/[\\/:*?"<>|#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 80);
  return name || fallback;
}

const moduleNote = m => noteName(`模块 ${m.index + 1} ${m.name}`);
const quote = text => String(text || '').split('\n').map(l => '> ' + l).join('\n');
const yaml = text => JSON.stringify(String(text == null ? '' : text));

function moduleText(m, state, byFolder) {
  const lines = ['---', 'super-agent: module', 'state: ' + yaml(STATE[m.state] || m.state), 'folder: ' + yaml(m.folder || ''),
    'writer: ' + yaml(m.dispatch && m.dispatch.write ? m.dispatch.write.provider : ''), '---', '', `# ${m.name}`, '', m.what || '', ''];
  lines.push(`状态：**${STATE[m.state] || m.state}**　·　回到 [[总览]]`, '');
  const lastWrite = [...(m.steps || [])].reverse().find(s => s.kind === 'write' && s.outcome === 'ok' && !s.role);
  if (lastWrite && lastWrite.summary) lines.push('## 做了什么', '', quote(lastWrite.summary), '');
  if (m.exports && m.exports.length) {
    lines.push('## 真实接口（软件从代码里读出来的）', '');
    for (const e of m.exports) lines.push(`- \`${e.signature || e.name}\` · ${e.kind} · \`${e.file}:${e.line}\``);
    lines.push('');
  }
  if (m.parts && m.parts.length) {
    lines.push('## 组成部分', '');
    for (const p of m.parts) lines.push(`- **${p.name}**：${p.what}（\`${p.file}:${p.start}-${p.end}\`）`);
    lines.push('');
  }
  const mine = (state.contracts || []).filter(c => c.owner === m.folder || (c.users || []).includes(m.folder));
  if (mine.length) {
    lines.push('## 接口约定', '');
    for (const c of mine) lines.push(`- [[接口约定#${noteName(c.name)}|${c.name}]]（${c.owner === m.folder ? '我提供' : '我使用，由 [[' + moduleNote(byFolder[c.owner] || { index: 0, name: c.owner }) + ']] 提供'}）`);
    lines.push('');
  }
  if (m.criteria && m.criteria.length) {
    lines.push('## 验收标准', '');
    for (const c of m.criteria) lines.push(`- [${c.result === 'pass' ? 'x' : ' '}] ${c.text}`);
    lines.push('');
  }
  const talk = (state.messages || []).filter(x => x.from === m.index || x.to === m.index);
  if (talk.length) {
    lines.push('## 消息', '');
    for (const x of talk) lines.push(`- #${x.number} ${x.from_name} → ${x.to_name}${x.reply_to ? `（回复 #${x.reply_to}）` : ''}：${x.text}`);
    lines.push('');
  }
  return lines.join('\n');
}

function overviewText(title, state) {
  const lines = ['---', 'super-agent: project', '---', '', `# ${title}`, '', state.goal || '', '', '## 模块', ''];
  for (const m of state.modules) lines.push(`- [[${moduleNote(m)}]] · ${STATE[m.state] || m.state}`);
  lines.push('', '另见：[[接口约定]] · [[消息]] · 画布 `项目地图.canvas`', '');
  return lines.join('\n');
}

function contractsText(state, byFolder) {
  const lines = ['# 接口约定', '', '开工前定好的、模块之间怎么对接；只有提供它的模块能改，改了会通知用到它的模块。', ''];
  if (!(state.contracts || []).length) lines.push('（这个项目没有接口约定）');
  for (const c of state.contracts || []) {
    const name = f => byFolder[f] ? `[[${moduleNote(byFolder[f])}]]` : f;
    lines.push(`## ${noteName(c.name)}`, '', `第 ${c.version} 版 · ${name(c.owner)} 提供 · ${(c.users || []).map(name).join('、')} 使用`, '',
      quote(c.text), '');
    if (c.why) lines.push(`上次改动的原因：${c.why}`, '');
  }
  return lines.join('\n');
}

function messagesText(state) {
  const lines = ['# 消息', '', '模块之间（还有你）通过中台传的话，最新的在最后。', ''];
  if (!(state.messages || []).length) lines.push('（还没有消息）');
  for (const x of state.messages || []) {
    lines.push(`- #${x.number} **${x.from_name}** → **${x.to_name}**${x.reply_to ? `（回复 #${x.reply_to}）` : ''}：${x.text}${x.read ? '' : '（未读）'}`);
  }
  return lines.join('\n') + '\n';
}

// Obsidian's JSON Canvas: one file node per module (laid out in a grid), edges for "after" (waits for) and agreements (offers to).
function canvasText(base, state, byFolder) {
  const nodes = state.modules.map((m, i) => ({ id: 'm' + m.index, type: 'file', file: `${base}/模块/${moduleNote(m)}.md`,
    x: (i % 3) * 460, y: Math.floor(i / 3) * 340, width: 400, height: 260, color: m.state === 'done' ? '4' : m.state === 'failed' ? '1' : undefined }));
  const edges = [];
  for (const m of state.modules) {
    for (const name of m.after || []) {
      const from = state.modules.find(x => x.name === name);
      if (from) edges.push({ id: `a${from.index}-${m.index}`, fromNode: 'm' + from.index, toNode: 'm' + m.index, toEnd: 'arrow', label: '先做' });
    }
  }
  (state.contracts || []).forEach((c, n) => {
    const owner = byFolder[c.owner];
    for (const u of c.users || []) {
      if (owner && byFolder[u]) edges.push({ id: `c${n}-${byFolder[u].index}`, fromNode: 'm' + owner.index, toNode: 'm' + byFolder[u].index,
        toEnd: 'arrow', color: '5', label: c.name });
    }
  });
  return JSON.stringify({ nodes, edges }, null, 2) + '\n';
}

// Write the notes; returns {dir, files} (files relative to dir).
function writeNotes(root, { title, state }) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !state || !Array.isArray(state.modules)) throw new Error('导出的位置不对');
  const name = noteName(title, '项目');
  const base = 'Super Agent/' + name;
  const dir = path.join(root, 'Super Agent', name);
  const byFolder = Object.fromEntries(state.modules.filter(m => m.folder).map(m => [m.folder, m]));
  const notes = { '总览.md': overviewText(title || name, state), '接口约定.md': contractsText(state, byFolder), '消息.md': messagesText(state),
    '项目地图.canvas': canvasText(base, state, byFolder) };
  for (const m of state.modules) notes['模块/' + moduleNote(m) + '.md'] = moduleText(m, state, byFolder);
  for (const [rel, text] of Object.entries(notes)) {
    const target = path.join(dir, ...rel.split('/'));
    if (!target.startsWith(dir + path.sep)) throw new Error('导出的位置不对');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  return { dir, files: Object.keys(notes) };
}

module.exports = { writeNotes, noteName };
