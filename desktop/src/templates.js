'use strict';
// Floor templates (docs/desktop-floors-research.md "模板"): a small file per kind of work that says which steps it has, whether each
// step does (do), checks (check) or waits for something outside (wait), and what each step tells the AI. The words live in the
// template, not in the code; the app adds the fixed parts itself: the safety rules of each mode (planner.js) and the exact output
// format its parser reads.
//   desktop/src/templates/<id>.json   templates the desktop app runs itself (research)
//   super_agent/templates/build.json  the build template, run by the backend's work ledger (local_work.py)
// Templates are written by us; users cannot change them yet.

const fs = require('node:fs');
const path = require('node:path');

const KINDS = new Set(['do', 'check', 'wait']);
const cache = new Map();

function validate(t, id) {
  if (!t || t.id !== id || typeof t.name !== 'string' || !Array.isArray(t.steps) || !t.steps.length) throw new Error('模板 ' + id + ' 写得不对');
  const seen = new Set();
  for (const s of t.steps) {
    if (!s || typeof s.id !== 'string' || seen.has(s.id) || !KINDS.has(s.kind) || !Array.isArray(s.say)) throw new Error('模板 ' + id + ' 的步骤写得不对');
    if (s.kind === 'check' && !t.steps.some(x => x.id === s.of && x.kind === 'do')) throw new Error('模板 ' + id + ' 的「查」步骤没有对应的「做」');
    seen.add(s.id);
  }
  return t;
}

function load(id, dir = path.join(__dirname, 'templates')) {
  if (!/^[a-z]{2,20}$/.test(String(id))) throw new Error('没有这种模板');
  const key = dir + '\u0000' + id;
  if (!cache.has(key)) cache.set(key, Object.freeze(validate(JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')), id)));
  return cache.get(key);
}

function step(template, id) {
  const s = template.steps.find(x => x.id === id);
  if (!s) throw new Error('模板里没有这一步：' + id);
  return s;
}

// The words of one step with {{name}} filled in; a paragraph whose placeholders are all empty is left out.
function say(template, id, vars = {}, { lines = null } = {}) {
  const out = [];
  for (const line of lines || step(template, id).say) {
    const names = [...line.matchAll(/\{\{([a-z_]+)\}\}/g)].map(m => m[1]);
    const filled = line.replace(/\{\{([a-z_]+)\}\}/g, (_, n) => (vars[n] === undefined || vars[n] === null ? '' : String(vars[n])));
    if (names.length && names.every(n => !vars[n]) && !filled.replace(/\s+/g, '').replace(/[：:]/g, '').length) continue;
    if (names.length && line.trim() === '{{' + names[0] + '}}' && !vars[names[0]]) continue;
    out.push(filled);
  }
  return out.join('\n\n');
}

module.exports = { load, step, say, KINDS };
