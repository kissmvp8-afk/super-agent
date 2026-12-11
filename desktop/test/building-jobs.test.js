'use strict';
// A floor's office calls each AI by its job on that floor: only a build floor 写代码 (2026-11-29: a survey room showed Claude 写代码).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const window = { matchMedia: () => ({ matches: true }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/building.js'), 'utf8'), { window, document: {}, performance: { now: () => 0 }, setTimeout, clearTimeout, requestAnimationFrame: () => 0 });
  return window.Building;
}

test('a room keeps the job its floor gave; a build module still 写代码', () => {
  const Building = load();
  const survey = Building.model({ modules: [{ index: 0, name: '调研', state: 'waiting', steps: [],
    dispatch: { write: { provider: 'codex', job: '调研' }, review: { provider: 'antigravity', job: '点评' } } }] });
  assert.equal(JSON.stringify(survey.modules[0].team.map(t => [t.provider, t.job])), JSON.stringify([['codex', '调研'], ['antigravity', '点评']]));
  const build = Building.model({ modules: [{ index: 0, name: '导出', state: 'waiting', steps: [],
    dispatch: { write: { provider: 'claude' }, review: { provider: 'codex' } } }] });
  assert.equal(JSON.stringify(build.modules[0].team.map(t => t.job)), JSON.stringify(['写代码', '检查']));
});

test('research offices on desktop and phone keep all three jobs, including when the machine alone is running', () => {
  const Building = load();
  const team = [{ provider: 'codex', job: '规划' }, { provider: 'deepseek', job: '实验' }, { provider: 'antigravity', job: '点评' }];
  const room = { id: 'tita', text: '刹车距离', state: 'working', team };
  const draw = room => Building.model({ modules: [Building.floorModule(room, 0)] });
  assert.equal(JSON.stringify(draw(room).modules[0].team.map(t => [t.provider, t.kind])),
    JSON.stringify([['codex', 'plan'], ['deepseek', 'do'], ['antigravity', 'review']]));
  assert.equal(draw(room).runs.length, 0);
  team[2].working = true;
  assert.equal(draw(room).runs.length, 1);
  assert.equal(draw(room).modules[0].words, '点评');
  assert.equal(draw({ id: 'old' }).modules[0].team.length, 0);
});

test('non-research floors render scenario role characters and customRoles inside cutaway windows', () => {
  const mkNode = (tag = 'div') => {
    const attrs = new Map();
    const n = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      dataset: {},
      classList: { toggle() {}, add() {}, remove() {}, contains: (c) => String(n.className || '').split(/\s+/).includes(c) },
      style: { setProperty() {} },
      children: [],
      set innerHTML(v) { n._html = String(v); },
      get innerHTML() { return n._html || ''; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return k === 'class' ? (attrs.get('class') || n.className) : attrs.get(k); },
      append(...items) { n.children.push(...items.filter(Boolean)); },
      prepend(...items) { n.children.unshift(...items.filter(Boolean)); },
      replaceChildren(...items) { n.children = items.filter(Boolean); },
      addEventListener() {},
      querySelectorAll(sel) {
        if (sel === '.frame' && n._html) {
          return [...n._html.matchAll(/data-frame="([^"]+)"/g)].map((m) => ({
            dataset: { frame: m[1] },
            setAttribute() {},
            animate: () => ({ currentTime: 0 }),
          }));
        }
        const out = [];
        const walk = (x) => {
          if (!x || typeof x !== 'object') return;
          if (sel === '.fl-win-agent' && String(x.className || '').includes('fl-win-agent')) out.push(x);
          for (const ch of x.children || []) walk(ch);
        };
        walk(n);
        return out;
      },
      querySelector() { return null; },
      get childElementCount() { return n.children.length; },
    };
    return n;
  };
  const doc = {
    createElement: (t) => mkNode(t),
    createElementNS: (_ns, t) => mkNode(t),
    createTextNode: (t) => String(t),
  };
  const win = { matchMedia: () => ({ matches: true }), RoutineSchedule: { words: () => '每天' } };
  const ctx = { window: win, document: doc, performance: { now: () => 0 }, setTimeout, clearTimeout, requestAnimationFrame: () => 0, CSS: { escape: (x) => x },
    // (2026-12-11) 现场 opens a floor only when @'ed or opened by hand: open every one, as a person would with ▾
    localStorage: { getItem: k => k === 'floors.scene./app' ? JSON.stringify({ 'f-b': true, 'f-s': true, 'f-w': true, 'f-o': true, 'f-sh': true, lobby: true }) : null, setItem() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/mascots.js'), 'utf8'), ctx);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/floors.js'), 'utf8'), ctx);
  for (const kind of ['designer', 'dev', 'tester', 'security', 'writer', 'surveyor', 'ops', 'planner', 'researcher']) {
    const pic = win.Mascots.role(kind, false, 'codex');
    assert.ok(pic.getAttribute('class').includes('mascot-role-' + kind));
    assert.ok(pic.getAttribute('class').includes('mascot-codex'));
  }
  for (const p of ['claude', 'codex', 'antigravity', 'deepseek', 'kimi', 'grok', 'glm']) {
    const w = win.Mascots.worker(p);
    assert.ok(w.getAttribute('class').includes('mascot-worker'));
    assert.ok(w.getAttribute('class').includes('mascot-' + p));
  }
  const gatherText = (node) => {
    if (typeof node === 'string') return node;
    if (!node || typeof node !== 'object') return '';
    return (node.textContent || '') + (node.children || []).map(gatherText).join('|');
  };
  const host = mkNode('div');
  const view = win.FloorsView.mount(host, {});
  view.update({
    folder: '/app',
    floors: [
      { id: 'f-b', level: 1, name: '开发层', template: 'build', templateName: '开发', state: 'active', goal: '前端样式', requests: ['r1'], rooms: [] },
      { id: 'f-s', level: 2, name: '调研层', template: 'survey', templateName: '调研', state: 'active', goal: '技术选型', requests: ['r2'], rooms: [{ id: 'r2', team: [{ provider: 'codex', job: '调研', drive: '由 ChatGPT（gpt-6-luna）驱动' }, { provider: 'claude', job: '调研' }] }] },
      { id: 'f-w', level: 3, name: '写作层', template: 'writing', templateName: '写作', state: 'active', goal: '产品文档', requests: [], rooms: [] },
      { id: 'f-o', level: 4, name: '运维层', template: 'ops', templateName: '运营', state: 'active', goal: '每日巡检', requests: [], rooms: [] },
      { id: 'f-sh', level: 5, name: '待建层', template: 'research', templateName: '研究', state: 'shell', goal: '下一步研究', requests: [], rooms: [] },
    ],
    templates: { build: { name: '开发' }, survey: { name: '调研' }, writing: { name: '写作' }, ops: { name: '运营' }, research: { name: '研究' } },
    defaultAi: { build: 'claude', survey: 'codex', writing: 'claude', ops: 'deepseek', research: 'codex', default: 'claude' },
    assistant: { provider: 'antigravity', drive: '由 Gemini（Gemini 4 Hydrogen High）驱动' },
    drivers: { claude: '平时由 Claude（Sonnet · 思考强度 中）驱动', codex: '平时由 ChatGPT（gpt-6）驱动', deepseek: '平时由 DeepSeek（V4.1 Flash）驱动' },
    lobby: ['实验严谨性'],
    customRoles: [
      { id: 'r-ui', name: '界面设计师', summary: '统一页面配色排版', steps: ['write'] },
      { id: 'r-qa', name: '测试员', summary: '补充回归测试', steps: ['act'] },
    ],
  });
  const agents = host.querySelectorAll('.fl-win-agent');
  const labels = agents.map((a) => [a.dataset.roleKind, gatherText(a)]);
  assert.ok(labels.some(([k, txt]) => k === 'designer' && txt.includes('界面设计师')));
  assert.ok(labels.some(([k, txt]) => k === 'tester' && txt.includes('测试员')));
  assert.ok(labels.some(([k, txt]) => k === 'surveyor' && txt.includes('调研分析')));
  // two AIs both surveying keep the surveying title; neither is shown as the checker
  assert.equal(labels.filter(([, txt]) => txt.includes('调研分析')).length, 2);
  assert.ok(!labels.some(([, txt]) => txt.includes('独立核查')));
  assert.ok(labels.some(([k, txt]) => k === 'writer' && txt.includes('主笔作者')));
  assert.ok(labels.some(([k, txt]) => k === 'ops' && txt.includes('值班巡检')));
  assert.ok(labels.some(([k, txt]) => k === 'worker' && txt.includes('ChatGPT · 搭实验架台')));
  // hovering any figure says which model drives it: the one it runs now, else its AI's usual model; no native title on top
  const drives = agents.map(a => a.dataset.tipDrive);
  assert.ok(drives.includes('由 ChatGPT（gpt-6-luna）驱动'));
  assert.ok(drives.includes('平时由 Claude（Sonnet · 思考强度 中）驱动'));
  assert.ok(agents.every(a => a.title === '' && a.dataset.tipTitle && a.dataset.tipDrive));
  // the lobby bird is the project assistant (Gemini here), not a floor's planner, and says so on hover
  const found = [];
  const walk = x => { if (!x || typeof x !== 'object') return; if (x.dataset?.tipTitle) found.push(x); (x.children || []).forEach(walk); };
  walk(host);
  const assistant = found.find(x => x.dataset.tipTitle === '项目助手');
  assert.match(assistant.dataset.tipDrive, /^由 Gemini（Gemini 4 Hydrogen High）驱动。日常问答走便宜快速档/);
  assert.match(found.find(x => x.dataset.tipTitle === '专家「实验严谨性」').dataset.tipDrive, /不单独调用模型/);
});

