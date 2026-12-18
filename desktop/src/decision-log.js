'use strict';
// 决定账本·项目这一级（2026-12-18 盘点「决定选完就消失」）: the 请你定夺 cards answered in the chat (chat-ask.js) — start the work,
// put it in the project, merge, publish, delete old versions… Each answer is kept, per project folder, newest first: the question, the
// buttons, the one taken and the one the card leaned to (its default). The board draws them as small diamonds on the project in the
// middle of the web. Only what the person answered is kept; a card cancelled because the window closed is not a decision.
const fs = require('fs');
const path = require('path');

const KEEP = 30;   // per project
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function create({ file, now = () => Date.now() } = {}) {
  let data = null;
  const load = () => {
    if (data) return data;
    try { const raw = JSON.parse(fs.readFileSync(file, 'utf8')); data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}; } catch { data = {}; }
    return data;
  };
  const save = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, file);
    } catch {}
  };

  // view: the card as chat-ask.js showed it; index: the button taken
  function add(folder, view, index, via = 'page') {
    if (!folder || typeof folder !== 'string' || !view || !Array.isArray(view.buttons) || !Number.isInteger(index)) return null;
    if (index < 0 || index >= view.buttons.length) return null;
    const entry = { q: clip(view.message, 60), options: view.buttons.slice(0, 4).map(b => clip(b, 18)), chosen: index,
      rec: Number.isInteger(view.defaultId) ? view.defaultId : -1, at: now(), ...(view.level === 'red' ? { red: true } : {}), ...(via === 'phone' ? { phone: true } : {}) };
    if (index >= 4) entry.options[3] = clip(view.buttons[index], 18), entry.chosen = 3;
    const all = load();
    all[folder] = [entry, ...(Array.isArray(all[folder]) ? all[folder] : [])].slice(0, KEEP);
    save();
    return entry;
  }

  function list(folder, n = 12) {
    const all = load();
    return (Array.isArray(all[folder]) ? all[folder] : []).slice(0, n);
  }

  return { add, list };
}

module.exports = { create, KEEP };
