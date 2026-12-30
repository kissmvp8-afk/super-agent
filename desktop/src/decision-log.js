'use strict';
// 决定账本·项目这一级（2026-12-18 盘点「决定选完就消失」）: the 请你定夺 cards answered in the chat (chat-ask.js) — start the work,
// put it in the project, merge, publish, delete old versions… Each answer is kept, per project folder, newest first: the question, the
// buttons, the one taken and the one the card leaned to (its default). The board draws them as small diamonds on the project in the
// middle of the web. Only what the person answered is kept; a card cancelled because the window closed is not a decision.
//
// 实例澄清 (1B): an answer to an example (decision-cards.js) keeps the example with it. The last one of a topic also carries what was settled:
// rule (in words) and accept (the rule and its examples as data). A later decision that says something else never overwrites the earlier one:
// both rows stay, `against` says where they differ, and the earlier one stands unless the person chose the new one. Forgetting a row undoes it.
// How something looks is kept as a preference with its screenshot (look, shot), never as a rule.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exampleView } = require('./decision-cards');

const KEEP = 30;   // per project; as many again that settled something
const PAGES = 10, SHOT = /\.(png|jpe?g|webp)$/i, SHOT_MAX = 4 * 1024 * 1024;
const PLACE = m => m.request + ':' + m.module;
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function create({ file, now = () => Date.now(), onDrop = () => {} } = {}) {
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

  const rows = folder => { const all = load(); return Array.isArray(all[folder]) ? all[folder] : []; };
  function put(folder, next) {
    let plain = 0, settled = 0;
    const kept = next.filter(r => (r.accept ? ++settled : ++plain) <= KEEP);
    for (const r of next) if (!kept.includes(r)) {
      if (r.shot) dropShot(r.shot);
      onDrop(folder, r.at);
    }
    load()[folder] = kept;
    save();
  }

  // view: the card as chat-ask.js showed it; index: the button taken; said: the words that came with 都不对
  function add(folder, view, index, via = 'page', said = '') {
    if (!folder || typeof folder !== 'string' || !view || !Array.isArray(view.buttons) || !Number.isInteger(index)) return null;
    if (index < 0 || index >= view.buttons.length) return null;
    const entry = { q: clip(view.message, 60), options: view.buttons.slice(0, 4).map(b => clip(b, 18)), chosen: index,
      rec: Number.isInteger(view.defaultId) ? view.defaultId : -1, at: now(),
      ...(Number.isInteger(view.cancelId) ? { no: view.cancelId } : {}),   // the button that says no
      ...(view.level === 'red' ? { red: true } : {}), ...(via === 'phone' ? { phone: true } : via === 'feishu' ? { feishu: true } : {}) };
    const example = exampleView(view.example), own = index === view.free ? clip(said, 500) : '';
    if (example) entry.example = { ...example, result: example.result || ([view.free, view.cancelId].includes(index) ? '' : clip(view.buttons[index], 18)) };
    if (own) entry.said = own;
    if (index >= 4) entry.chosen = entry.options.push(clip(view.buttons[index], 18)) - 1;   // past the four kept: beside them, so none of them reads as the answer
    if (index === view.cancelId) entry.no = entry.chosen;
    put(folder, [entry, ...rows(folder)]);
    return entry;
  }

  // n: Infinity gives the whole rows (reading the records); a page gets them without the data to play back
  function list(folder, n = 12) {
    return rows(folder).slice(0, n).map(r => { if (n === Infinity || !r.accept) return r; const { accept: _, ...rest } = r; return rest; });
  }

  // ---- 实例澄清 ------------------------------------------------------------------------------------------------------------------------
  const last = (folder, topic) => rows(folder).find(r => r.example?.topic === topic);
  // the decision that stands on a topic (decision-cards.js acceptance), or null
  const standing = (folder, topic) => rows(folder).find(r => r.accept?.topic === topic)?.accept || null;
  // The person's answers settled a topic: kept with the last of them. false: that answer is not here any more, so nothing stands on it.
  function settle(folder, accept) {
    const row = last(folder, accept.topic);
    if (!row) return false;
    row.rule = accept.words;
    row.accept = accept;
    put(folder, rows(folder));
    return true;
  }
  // They said something else than before; diff: decision-cards.js differences
  function against(folder, topic, diff) {
    const row = last(folder, topic);
    if (row) { row.against = diff.slice(0, 3); put(folder, rows(folder)); }
  }
  // Which controls of a module's page the examples are played on (browser-trials.js); null: none
  function mapPage(folder, topic, module, page) {
    const row = rows(folder).find(r => r.accept?.topic === topic);
    if (!row) return;
    const { [PLACE(module)]: _, ...pages } = row.pages || {};
    row.pages = Object.fromEntries([...Object.entries(pages), ...(page ? [[PLACE(module), page]] : [])].slice(-PAGES));
    put(folder, rows(folder));
  }
  // What to play back on a module's page: only decisions that stand
  function toPlay(folder, module) {
    const seen = new Set();
    return rows(folder).filter(r => r.accept && !seen.has(r.accept.topic) && seen.add(r.accept.topic))
      .flatMap(r => (r.pages?.[PLACE(module)] ? [{ accept: r.accept, page: r.pages[PLACE(module)] }] : []));
  }

  // How something should look: the newest answer to q keeps that it is a preference, and the picture that was chosen.
  function prefer(folder, q, picture = null) {
    const row = rows(folder).find(r => r.q === clip(q, 60));
    if (!row) return null;
    row.look = true;
    const shot = picture && keepShot(picture);
    if (shot) row.shot = shot;
    put(folder, rows(folder));
    return row;
  }
  const shots = file ? path.join(path.dirname(file), 'decision-shots') : null;
  function keepShot(picture) {
    try {
      if (!shots || !SHOT.test(picture) || fs.statSync(picture).size > SHOT_MAX) return null;
      const data = fs.readFileSync(picture), name = crypto.createHash('sha256').update(data).digest('hex').slice(0, 24) + path.extname(picture).toLowerCase();
      fs.mkdirSync(shots, { recursive: true });
      fs.writeFileSync(path.join(shots, name), data);
      return name;
    } catch { return null; }
  }
  function dropShot(name) {
    if (!shots || Object.values(load()).some(list => Array.isArray(list) && list.filter(r => r.shot === name).length > 1)) return;
    fs.rmSync(path.join(shots, path.basename(name)), { force: true });
  }

  // The Memory page: the newest answers of every project, and forgetting one of them.
  function all(n = 24) {
    return Object.entries(load()).flatMap(([folder, rows]) => (Array.isArray(rows) ? rows : []).map(r => ({ ...r, folder })))
      .sort((a, b) => b.at - a.at).slice(0, n);
  }
  function forget(folder, at) {
    const gone = rows(folder).filter(r => r.at === at);
    if (!gone.length) return false;
    for (const r of gone) if (r.shot) dropShot(r.shot);
    onDrop(folder, at);
    data[folder] = rows(folder).filter(r => r.at !== at);
    if (!data[folder].length) delete data[folder];
    save();
    return true;
  }

  // Historical context only. Never carry an acceptance, permit or replay payload.
  function locate(folder, at) {
    const found = rows(folder).filter(r => r.at === at);
    if (found.length !== 1) throw Error('找不到唯一的历史决定');
    const r = found[0];
    return { at, q: r.q, answer: r.said || r.options[r.chosen] };
  }

  // 省心托管替人选的 human_as_tool：记下推荐项，标 source: 'autopilot'，交付卡可撤回。approval 不走这里。
  function autopilot(folder, q, chosen, rec = chosen) {
    if (!folder || typeof folder !== 'string' || !q) return null;
    const entry = { q: clip(q, 60), options: [], chosen: Number.isInteger(chosen) ? chosen : 0,
      rec: Number.isInteger(rec) ? rec : 0, at: now(), source: 'autopilot' };
    put(folder, [entry, ...rows(folder)]);
    return entry;
  }

  return { add, list, locate, all, forget, standing, settle, against, mapPage, toPlay, prefer, autopilot };
}

module.exports = { create, KEEP };
