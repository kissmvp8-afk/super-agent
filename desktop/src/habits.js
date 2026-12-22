'use strict';
const { writeStateJson } = require('./state-json');
// The team's rules, grown from what the user keeps asking for (docs/desktop-roles.md, "角色自己长出来"). The app notes what the user
// says when sending a module back (不通过 and the reason), the extra words when asking for a revised outline and the suggestions they
// adopt. When something like the same wish comes up a second time (in another request, or later), the page asks once: "记进团队规矩？"
// One click and it is a rule every step of every new outline follows (outline_plans.rules, frozen with the outline). Nothing is learned
// without that click; a wish the user waves away is not asked about again. Kept on this computer in <userData>/habits.json.

const fs = require('node:fs');
const path = require('node:path');

const MAX_NOTES = 200, MAX_RULES = 20, RULE_TEXT = 200, NOTE_TEXT = 300;
const SIMILAR = 0.5;   // Dice coefficient over character pairs: "金额要保留两位小数" and "金额少了一位，要两位小数" match
const ASK_AFTER = 2;   // how many times a wish must come up before the page asks

class HabitError extends Error {}

function clean(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

// Character pairs of the words that carry meaning (punctuation and spaces dropped).
function pairs(text) {
  const t = text.toLowerCase().replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()【】\[\]{}<>《》—\-_/\\|]+/g, '');
  const out = new Map();
  for (let i = 0; i < t.length - 1; i++) {
    const p = t.slice(i, i + 2);
    out.set(p, (out.get(p) || 0) + 1);
  }
  return out;
}

function similarity(a, b) {
  const x = pairs(a), y = pairs(b);
  let both = 0, total = 0;
  for (const n of x.values()) total += n;
  for (const n of y.values()) total += n;
  for (const [p, n] of x) both += Math.min(n, y.get(p) || 0);
  return total ? (2 * both) / total : 0;
}

// How many occasions a group of notes comes from: the same request, the same kind of moment (planning or acceptance), within an hour,
// is one occasion.
function occasions(g) {
  const seen = [];
  for (const n of g.notes) if (!seen.some(s => s.request === n.request && s.source === n.source && Math.abs(s.at - n.at) < 3600e3)) seen.push(n);
  return seen.length;
}

class HabitStore {
  constructor(file) {
    this.file = file;
    const raw = load(file);
    this.notes = raw.notes;
    this.rules = raw.rules;
    this.dismissed = raw.dismissed;
  }

  // Something the user said that may be a lasting wish: {text, source: 'reject' | 'revise' | 'adopt', request}.
  note(text, source, request) {
    const t = clean(text, NOTE_TEXT);
    if (t.length < 4 || !['reject', 'revise', 'adopt'].includes(source)) return;
    this.notes.push({ text: t, source, request: typeof request === 'string' ? request.slice(0, 80) : '', at: Date.now() });
    this.notes = this.notes.slice(-MAX_NOTES);
    this._write();
  }

  // The wish to ask about now, if any: a group of similar notes from at least ASK_AFTER occasions (different requests, different
  // moments such as planning and acceptance, or an hour apart), not already a rule, not waved away. {key, text (the latest wording, editable), times, source}.
  suggestion() {
    const ready = this._groups().filter(g => occasions(g) >= ASK_AFTER && !g.notes.some(n => this._known(n.text)));
    if (!ready.length) return null;
    const g = ready.sort((a, b) => b.notes[b.notes.length - 1].at - a.notes[a.notes.length - 1].at)[0];
    const last = g.notes[g.notes.length - 1];
    return { key: last.text, text: last.text, times: occasions(g), source: last.source, said: g.notes.slice(-3).map(n => n.text) };
  }

  _groups() {
    const groups = [];
    for (const n of this.notes) {
      const g = groups.find(x => similarity(x.notes[x.notes.length - 1].text, n.text) >= SIMILAR || similarity(x.notes[0].text, n.text) >= SIMILAR);
      if (g) g.notes.push(n); else groups.push({ notes: [n] });
    }
    return groups;
  }

  _known(t) {
    return this.rules.some(r => similarity(r, t) >= SIMILAR) || this.dismissed.some(d => similarity(d, t) >= SIMILAR);
  }

  // The Memory page (memory-page.js): every wish kept, the rules first, each with how many occasions it came up on; then the ones
  // still being counted, the newest first. What was waved away is not a wish any more and is left out.
  said() {
    const groups = this._groups();
    const near = (g, t) => g.notes.some(n => similarity(n.text, t) >= SIMILAR);
    const rules = this.rules.map(text => ({ text, rule: true, times: Math.max(0, ...groups.filter(g => near(g, text)).map(occasions)) }));
    const waiting = groups.filter(g => !g.notes.some(n => this._known(n.text))).map(g => {
      const last = g.notes[g.notes.length - 1];
      return { text: last.text, rule: false, times: occasions(g), source: last.source, at: last.at };
    }).sort((a, b) => b.at - a.at);
    return [...rules, ...waiting];
  }

  // Forget a wish for good: the rule, if it is one, and every note that says the same.
  forget(text) {
    const had = this.rules.length + this.notes.length;
    const gone = new Set(this._groups().filter(g => g.notes.some(n => similarity(n.text, text) >= SIMILAR)).flatMap(g => g.notes));
    this.rules = this.rules.filter(r => r !== text);
    this.notes = this.notes.filter(n => !gone.has(n));
    if (this.rules.length + this.notes.length === had) return false;
    this._write();
    return true;
  }

  keep(text, key) {
    const t = clean(text, RULE_TEXT);
    if (!t) throw new HabitError('规矩不能是空的');
    if (this.rules.includes(t)) return;
    if (this.rules.length >= MAX_RULES) throw new HabitError('团队规矩最多 ' + MAX_RULES + ' 条，请先去掉一条');
    this.rules.push(t);
    if (typeof key === 'string' && key && clean(key, NOTE_TEXT) !== t) this.dismissed.push(clean(key, NOTE_TEXT));   // its group is answered
    this._write();
  }

  dismiss(key) {
    const t = clean(key, NOTE_TEXT);
    if (t && !this.dismissed.includes(t)) { this.dismissed.push(t); this.dismissed = this.dismissed.slice(-MAX_NOTES); this._write(); }
  }

  removeRule(text) {
    const before = this.rules.length;
    this.rules = this.rules.filter(r => r !== text);
    if (this.rules.length !== before) { this.dismissed.push(text); this._write(); }   // not asked about again
  }

  _write() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    writeStateJson(this.file, { notes: this.notes, rules: this.rules, dismissed: this.dismissed }, 2);
  }
}

function load(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = {}; }
  const list = (v, limit, max) => (Array.isArray(v) ? v : []).filter(x => typeof x === 'string').map(x => clean(x, limit)).filter(Boolean).slice(-max);
  const notes = (Array.isArray(raw.notes) ? raw.notes : []).filter(n => n && typeof n.text === 'string' && typeof n.at === 'number')
    .map(n => ({ text: clean(n.text, NOTE_TEXT), source: ['reject', 'revise', 'adopt'].includes(n.source) ? n.source : 'revise',
      request: typeof n.request === 'string' ? n.request.slice(0, 80) : '', at: n.at })).slice(-MAX_NOTES);
  return { notes, rules: [...new Set(list(raw.rules, RULE_TEXT, MAX_RULES))], dismissed: list(raw.dismissed, NOTE_TEXT, MAX_NOTES) };
}

module.exports = { HabitStore, HabitError, similarity, ASK_AFTER, MAX_RULES };
