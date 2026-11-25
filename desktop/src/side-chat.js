'use strict';
// Non-blocking Side Chat (#9):
// A lightweight, strictly isolated side conversation per project so the user can ask quick architecture questions,
// brainstorm next steps, or inspect concepts while active workers keep running uninterrupted — never cancels work,
// never modifies files, and never pollutes the main worker or coordinator context.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_TURNS = 24;
const MAX_TEXT = 2000;

class SideChatError extends Error {}

function clean(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, limit);
}

class SideChatStore {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.threads = load(file);
  }

  list(folder) {
    if (!folder || typeof folder !== 'string') return [];
    const list = this.threads[folder];
    return Array.isArray(list) ? list.map(m => ({ ...m })) : [];
  }

  append(folder, role, text) {
    if (!folder || typeof folder !== 'string') throw new SideChatError('请先选择项目文件夹');
    const body = clean(text, MAX_TEXT);
    if (!body) throw new SideChatError('消息不能为空');
    if (!Array.isArray(this.threads[folder])) this.threads[folder] = [];
    const entry = {
      id: 'sc-' + crypto.randomBytes(6).toString('hex'),
      role: role === 'user' ? 'user' : 'assistant',
      text: body,
      at: this.now(),
    };
    this.threads[folder].push(entry);
    this.threads[folder] = this.threads[folder].slice(-MAX_TURNS);
    this.save();
    return entry;
  }

  clear(folder) {
    if (!folder || typeof folder !== 'string') return [];
    delete this.threads[folder];
    this.save();
    return [];
  }

  buildPrompt(folder, { projectName, question, briefGoal = '', projectFiles = [], activeSummary = '' } = {}) {
    const recent = this.list(folder).slice(-8);
    return [
      `你是项目「${projectName || '当前项目'}」的旁路顾问（Side Chat）。主线工作正在后台照常运行，请不要要求停止主线、不要修改任何文件。`,
      '请用简洁的大白话直接回答用户的问题（通常 3-6 句），方便用户快速理清思路。',
      briefGoal ? '项目长期目标：' + briefGoal : '',
      activeSummary ? '当前后台进展摘要：' + activeSummary : '',
      projectFiles.length ? '项目主要文件（只含名字）：' + projectFiles.slice(0, 30).join(', ') : '',
      recent.length ? '最近的旁路问答：\n' + recent.map(m => (m.role === 'user' ? '用户：' : '顾问：') + m.text.slice(0, 300)).join('\n') : '',
      '用户现在的旁路提问：\n<<<提问\n' + clean(question, MAX_TEXT) + '\n提问>>>',
    ].filter(Boolean).join('\n\n');
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify(this.threads, null, 2), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* best-effort */ }
  }
}

function load(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    for (const [folder, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      out[folder] = list
        .filter(m => m && typeof m.id === 'string' && typeof m.text === 'string')
        .map(m => ({ id: m.id, role: m.role === 'user' ? 'user' : 'assistant', text: clean(m.text, MAX_TEXT), at: Number(m.at) || 0 }))
        .slice(-MAX_TURNS);
    }
    return out;
  } catch {
    return {};
  }
}

module.exports = { SideChatStore, SideChatError, MAX_TURNS };
