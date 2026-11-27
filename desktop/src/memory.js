'use strict';
// 项目记忆 (2026-11-25): what the user likes, remembered across projects so the next one starts with it: colours, look, the platform it
// runs on, the technology their projects use. It is learned without asking (it is only a default: whatever a request says wins), shown
// on the page as small chips, and each one is forgotten with one click. Kept on this computer in <userData>/memory.json.
// Sources: the words of each request; the user's answers to outline questions about look or technology; the technology of the work
// once it is put into the project folder (package.json, requirements.txt, the kinds of files). Never code, never a credential.
// The planning AI reads them as "以往的偏好" (super_agent/local_planner.py), below the request itself.

const fs = require('node:fs');
const path = require('node:path');

const MAX = 12;   // preferences kept (newest win)

// [kind, pattern, the words remembered]. One per kind: a new colour replaces the old colour.
const COLOURS = [
  [/深色|暗色|黑色主题|夜间模式|dark ?mode/i, '深色界面'],
  [/浅色|亮色|白色主题|light ?mode/i, '浅色界面'],
  [/(?:蓝色|蓝调|天蓝|深蓝|海蓝)/, '蓝色系'], [/(?:绿色|墨绿|薄荷绿|草绿)/, '绿色系'], [/(?:红色|大红|中国红)/, '红色系'],
  [/(?:紫色|淡紫)/, '紫色系'], [/(?:橙色|橘色)/, '橙色系'], [/(?:粉色|粉红)/, '粉色系'], [/(?:黄色|金色)/, '黄色系'],
  [/黑白|灰色系|灰白/, '黑白灰'], [/米色|奶油色|暖色/, '暖色调'],
];
const LOOKS = [
  [/极简|简约|简洁|干净/, '简洁的界面'], [/可爱|卡通|萌/, '可爱的风格'], [/商务|专业|正式/, '正式的风格'], [/大字|字大一点|字体大/, '字大一点'],
];
const PLATFORMS = [
  [/手机|移动端|小屏|响应式/, '手机上也要好用'], [/微信小程序/, '做成微信小程序'], [/桌面(?:软件|程序|应用)|电脑软件/, '做成电脑软件'],
];
const TECH = [
  [/\breact\b/i, 'React'], [/\bvue\b/i, 'Vue'], [/\bsvelte\b/i, 'Svelte'], [/\bnext\.?js\b/i, 'Next.js'], [/\bvite\b/i, 'Vite'],
  [/\btailwind/i, 'Tailwind'], [/\btypescript\b/i, 'TypeScript'], [/\bpython\b/i, 'Python'], [/\bflask\b/i, 'Flask'],
  [/\bfastapi\b/i, 'FastAPI'], [/\bstreamlit\b/i, 'Streamlit'], [/\belectron\b/i, 'Electron'], [/\bnode(?:\.js)?\b/i, 'Node.js'],
  [/原生 ?(?:js|javascript)|不用框架/i, '原生 JavaScript，不用框架'], [/\bsqlite\b/i, 'SQLite'],
];
const ABOUT = /配色|颜色|主题色|风格|样式|界面|技术|框架|语言|字体|平台|手机|电脑|网页/;

class PreferenceError extends Error {}

function clean(text, limit) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

// What a piece of the user's own words says they like: [{kind, text}] (kind: colour, look, platform, tech).
function fromWords(text) {
  const t = clean(text, 4000);
  if (!t) return [];
  const out = [];
  const one = (kind, table) => {
    for (const [pattern, words] of table) {
      if (!pattern.test(t)) continue;
      // "不要深色" / "别用 React": not a liking
      const at = t.search(pattern);
      if (/(?:不要|不用|别用|别|不想要|讨厌)\s*$/.test(t.slice(Math.max(0, at - 4), at))) continue;
      out.push({ kind, text: words });
      if (kind !== 'tech' && kind !== 'look') return;   // one colour and one platform per sentence
    }
  };
  one('colour', COLOURS);
  one('look', LOOKS);
  one('platform', PLATFORMS);
  one('tech', TECH);
  return out;
}

// The technology of a project folder, from the files that say so (package.json, requirements.txt, pyproject.toml).
function fromProject(folder) {
  const out = [];
  const pkg = (() => { try { return JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')); } catch { return null; } })();
  if (pkg && typeof pkg === 'object') {
    const deps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) });
    const has = name => deps.includes(name);
    if (has('react')) out.push('React');
    if (has('vue')) out.push('Vue');
    if (has('svelte')) out.push('Svelte');
    if (has('next')) out.push('Next.js');
    if (has('vite')) out.push('Vite');
    if (has('tailwindcss')) out.push('Tailwind');
    if (has('typescript')) out.push('TypeScript');
    if (has('electron')) out.push('Electron');
  }
  let py = '';
  for (const f of ['requirements.txt', 'pyproject.toml']) {
    try { py += fs.readFileSync(path.join(folder, f), 'utf8').slice(0, 20000).toLowerCase(); } catch { /* none */ }
  }
  if (py) {
    out.push('Python');
    if (/\bflask\b/.test(py)) out.push('Flask');
    if (/\bfastapi\b/.test(py)) out.push('FastAPI');
    if (/\bstreamlit\b/.test(py)) out.push('Streamlit');
  }
  return [...new Set(out)].map(text => ({ kind: 'tech', text }));
}

const MAX_GOTCHAS = 8;

class Memory {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    const loaded = load(file);
    this.items = loaded.items;     // [{kind, text, source, at, times}]
    this.gotchas = loaded.gotchas; // { [projectFolder]: [{ text, at, source }] }
  }

  list() { return this.items.map(({ kind, text, source, times }) => ({ kind, text, source, times })); }

  // The words the planning AI reads: standing project brief/decisions (when present), then "配色：蓝色系" and project gotchas.
  forPlanning(folder = null, extraLines = [], { scopedTastes = false } = {}) {
    const label = { colour: '配色', look: '风格', platform: '平台', tech: '常用技术', answer: '以前回答过' };
    const out = [];
    for (const line of Array.isArray(extraLines) ? extraLines : []) {
      const cleaned = clean(line, 190);
      if (cleaned) out.push(cleaned);
    }
    for (const i of this.items) {
      if (scopedTastes && (['look', 'colour'].includes(i.kind) || (i.kind === 'answer' && /风格|配色|颜色|排版|口味/.test(i.text)))) continue;
      out.push(label[i.kind] + '：' + i.text);
    }
    if (folder) {
      for (const g of this.listGotchas(folder)) out.push('本项目避坑经验：' + g.text);
    }
    return out.slice(0, MAX);
  }

  // Learn: [{kind, text}] from a source ('request', 'answer', 'project'). One colour and one platform at a time; tech and looks add up.
  learn(found, source) {
    let changed = false;
    for (const f of found || []) {
      const text = clean(f.text, 120);
      if (!text || !['colour', 'look', 'platform', 'tech', 'answer'].includes(f.kind)) continue;
      const same = this.items.find(i => i.kind === f.kind && i.text === text);
      if (same) {
        same.at = this.now();
        same.times += 1;
        changed = true;
        continue;
      }
      if (f.kind === 'colour' || f.kind === 'platform') this.items = this.items.filter(i => i.kind !== f.kind || exclusive(i.text, text));
      this.items.unshift({ kind: f.kind, text, source, at: this.now(), times: 1 });
      changed = true;
    }
    if (!changed) return false;
    this.items.sort((a, b) => b.at - a.at);
    this.items = this.items.slice(0, MAX);
    this.save();
    return true;
  }

  // The request's words.
  noteRequest(text) { return this.learn(fromWords(text), 'request'); }

  // The user's answers to outline questions about look or technology: kept as "问题 → 答案" (short), and what they say they like.
  noteAnswers(questions) {
    const found = [];
    for (const q of questions || []) {
      if (!q || typeof q.answer !== 'string' || !q.answer.trim() || typeof q.text !== 'string' || !ABOUT.test(q.text)) continue;
      const words = fromWords(q.answer);
      if (words.length) found.push(...words);
      else found.push({ kind: 'answer', text: clean(q.text, 50) + ' → ' + clean(q.answer, 60) });
    }
    return this.learn(found, 'answer');
  }

  noteProject(folder) { return this.learn(fromProject(folder), 'project'); }

  // Verified project gotchas (Beads-inspired): only compact facts learned after a real check/rescue failure was later verified fixed.
  listGotchas(folder) {
    if (!folder || typeof folder !== 'string') return [];
    const list = this.gotchas[folder];
    return Array.isArray(list) ? list.map(({ text, at, source }) => ({ text, at, source })) : [];
  }

  noteGotcha(folder, text, source = 'verified') {
    if (!folder || typeof folder !== 'string') return false;
    const cleaned = clean(text, 120);
    if (!cleaned || cleaned.length < 6) return false;
    const list = Array.isArray(this.gotchas[folder]) ? [...this.gotchas[folder]] : [];
    const exists = list.find(g => g.text === cleaned);
    if (exists) {
      exists.at = this.now();
    } else {
      list.unshift({ text: cleaned, at: this.now(), source: String(source || 'verified').slice(0, 32) });
    }
    list.sort((a, b) => b.at - a.at);
    this.gotchas[folder] = list.slice(0, MAX_GOTCHAS);
    this.save();
    return true;
  }

  forgetGotcha(folder, text) {
    const list = Array.isArray(this.gotchas[folder]) ? this.gotchas[folder] : [];
    const next = list.filter(g => g.text !== text);
    if (next.length === list.length) throw new PreferenceError('没有这一条避坑经验');
    if (next.length) this.gotchas[folder] = next;
    else delete this.gotchas[folder];
    this.save();
  }

  forget(text) {
    const before = this.items.length;
    this.items = this.items.filter(i => i.text !== text);
    if (this.items.length === before) throw new PreferenceError('没有这一条');
    this.save();
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify({ items: this.items, gotchas: this.gotchas }), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* remembering is a convenience; it never stops the work */ }
  }
}

// Two colours or two platforms that cannot both be wanted: the new one replaces the old one. 深色/浅色 and a hue can go together.
function exclusive(oldText, newText) {
  const mode = t => /深色界面|浅色界面/.test(t);
  return mode(oldText) !== mode(newText);   // true: keep the old one
}

function load(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    const items = (Array.isArray(value.items) ? value.items : []).filter(i => i && typeof i.text === 'string' && typeof i.kind === 'string')
      .map(i => ({ kind: i.kind, text: clean(i.text, 120), source: String(i.source || ''), at: Number(i.at) || 0, times: Number(i.times) || 1 }))
      .slice(0, MAX);
    const gotchas = {};
    if (value.gotchas && typeof value.gotchas === 'object') {
      for (const [folder, list] of Object.entries(value.gotchas)) {
        if (!Array.isArray(list)) continue;
        const cleaned = list.filter(g => g && typeof g.text === 'string')
          .map(g => ({ text: clean(g.text, 120), at: Number(g.at) || 0, source: String(g.source || 'verified') }))
          .filter(g => g.text)
          .slice(0, MAX_GOTCHAS);
        if (cleaned.length) gotchas[folder] = cleaned;
      }
    }
    return { items, gotchas };
  } catch { return { items: [], gotchas: {} }; }
}

module.exports = { Memory, PreferenceError, fromWords, fromProject, MAX, MAX_GOTCHAS };
