'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');
const parts = require('../src/renderer/answer-parts');
const BoardFeed = require('../src/renderer/board-feed');

// Lightweight DOM mock sufficient for testing renderer modules in Node without external dependencies.
function createDom() {
  class ClassList {
    constructor(el) { this.el = el; }
    _list() { return String(this.el._className || '').split(/\s+/).filter(Boolean); }
    _save(arr) { this.el._className = [...new Set(arr)].join(' '); }
    add(...cls) { this._save([...this._list(), ...cls.filter(Boolean)]); }
    remove(...cls) { const drop = new Set(cls); this._save(this._list().filter(c => !drop.has(c))); }
    contains(c) { return this._list().includes(c); }
    toggle(c, force) { const has = this.contains(c), on = force === undefined ? !has : Boolean(force); if (on) this.add(c); else this.remove(c); return on; }
  }
  class Node {
    constructor(tag, text = '') {
      this.tagName = String(tag || '').toUpperCase();
      this.childNodes = [];
      this.parentNode = null;
      this.attributes = {};
      this.dataset = {};
      this.style = {
        _props: {},
        setProperty(k, v) { this._props[k] = v; },
        getPropertyValue(k) { return this._props[k] || ''; },
      };
      this._className = '';
      this.classList = new ClassList(this);
      this.hidden = false;
      this.listeners = {};
      if (this.tagName === '#TEXT') this._text = String(text);
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); }
    get children() { return this.childNodes.filter(n => n.tagName !== '#TEXT'); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() { const k = this.parentNode?.children || []; return k[k.indexOf(this) + 1] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
    get isConnected() {
      let cur = this;
      while (cur) { if (cur === document.body) return true; cur = cur.parentNode; }
      return false;
    }
    get textContent() {
      if (this.tagName === '#TEXT') return this._text;
      return this.childNodes.map(c => c.textContent).join('');
    }
    set innerHTML(v) { const n = new Node(/<(\w+)/.exec(v)?.[1] || 'span'); n.className = /class="([^"]*)"/.exec(v)?.[1] || ''; this.content = { firstChild: n }; }   // <template> only
    set textContent(v) {
      if (this.tagName === '#TEXT') { this._text = String(v ?? ''); return; }
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      const s = String(v ?? '');
      if (s) this.append(new Node('#TEXT', s));
    }
    _asNode(x) { return x instanceof Node ? x : new Node('#TEXT', String(x ?? '')); }
    append(...items) {
      for (const raw of items) {
        if (raw == null) continue;
        const n = this._asNode(raw);
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.childNodes.push(n);
      }
    }
    prepend(...items) {
      for (const raw of [...items].reverse()) {
        if (raw == null) continue;
        const n = this._asNode(raw);
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.childNodes.unshift(n);
      }
    }
    insertBefore(node, ref) {
      const n = this._asNode(node);
      if (n.parentNode) n.remove();
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      n.parentNode = this;
      if (idx < 0) this.childNodes.push(n);
      else this.childNodes.splice(idx, 0, n);
      return n;
    }
    replaceChildren(...items) {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes = [];
      this.append(...items);
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.childNodes.indexOf(this);
      if (i >= 0) this.parentNode.childNodes.splice(i, 1);
      this.parentNode = null;
    }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else this.attributes[k] = String(v);
    }
    getAttribute(k) { return k === 'class' ? this.className : (this.attributes[k] ?? null); }
    removeAttribute(k) { delete this.attributes[k]; }
    get parentElement() { return this.parentNode && this.parentNode.tagName !== '#TEXT' ? this.parentNode : null; }
    closest(sel) {
      let cur = this;
      while (cur) { if (cur.tagName !== '#TEXT' && cur.matches(sel)) return cur; cur = cur.parentElement; }
      return null;
    }
    getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 600, width: 900, height: 600 }; }
    focus() {}
    click() {
      const ev = { target: this, stopPropagation() {}, preventDefault() {}, clientX: 0, clientY: 0 };
      for (const fn of this.listeners.click || []) fn(ev);
    }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    removeEventListener(ev, fn) { if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter(x => x !== fn); }
    dispatchEvent() { return true; }
    _matchesSimple(s) {
      if (!s) return false;
      const tagMatch = /^([a-z0-9]+)/i.exec(s);
      if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
      for (const m of s.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(m[1])) return false;
      for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        const val = m[1].startsWith('data-') ? this.dataset[m[1].slice(5)] : this.getAttribute(m[1]);
        if (val == null) return false;
        if (m[2] !== undefined && String(val) !== m[2]) return false;
      }
      return true;
    }
    matches(sel) {
      return sel.split(',').some(part => {
        const chain = part.trim().split(/\s+/).filter(Boolean);
        if (!chain.length || !this._matchesSimple(chain[chain.length - 1])) return false;
        let cur = this.parentNode;
        for (let i = chain.length - 2; i >= 0; i--) {
          while (cur && !cur._matchesSimple(chain[i])) cur = cur.parentNode;
          if (!cur) return false;
          cur = cur.parentNode;
        }
        return true;
      });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const document = {
    body: new Node('body'),
    documentElement: new Node('html'),
    hidden: false,
    createElement: tag => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: text => new Node('#TEXT', text),
    querySelectorAll: sel => document.body.querySelectorAll(sel),
    querySelector: sel => document.body.querySelector(sel),
  };
  const store = new Map();
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: k => { store.delete(k); },
  };
  const getComputedStyle = () => ({ overflowX: 'visible', overflowY: 'visible', borderTopLeftRadius: '14px' });
  const window = {
    document,
    innerWidth: 1280,
    innerHeight: 800,
    localStorage,
    getComputedStyle,
    AnswerParts: parts,
    Motion: { calm: () => true, ms: () => 0, ease: () => 'linear', animate: () => null },
    AiFace: { fill: el => el, svg: () => null, nameOf: x => x },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    CSS: { escape: s => String(s) },
  };
  const ctx = {
    window, document, globalThis: window,
    localStorage, getComputedStyle, CSS: window.CSS,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    ResizeObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    matchMedia: window.matchMedia,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, performance, Intl,
    Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  };
  return { window, document, ctx, run: file => vm.runInNewContext(read(file), ctx) };
}

// what a process card shows of each step: its name, its state, what is under it, how it came out
const laneOf = r => ({ name: r.querySelector('.rn-title').textContent, state: /is-(\w+)/.exec(r.className.replace(/is-open/, ''))[1], steps: r.querySelectorAll('.rn-step .rn-tx').map(x => x.textContent), end: r.querySelector('.rn-end')?.textContent || '' });
const lanesOf = host => host.querySelectorAll('.rn-lane').map(laneOf);
const run = lanes => ({ key: 'steps:r', request: 'r', serial: true, icon: 'search', title: '调研', sub: '一步接一步', question: '题目', split: '分 ' + lanes.length + ' 步', state: 'run', startedAt: Date.now() - 1000, lanes });

test('AnswerParts.read parses floor= and @floorId live bindings without polluting block title', () => {
  const [a] = parts.read(':::steps 调研进度 floor=f1 request=req-9\n判断值不值得做 | 在做 | 评估中\n:::', true);
  assert.equal(a.type, 'steps');
  assert.equal(a.title, '调研进度');
  assert.deepEqual(a.attrs, { floor: 'f1', request: 'req-9' });

  const [b] = parts.read(':::steps 调研进度 @f1\n判断值不值得做 | 在做 | 评估中\n:::', true);
  assert.equal(b.type, 'steps');
  assert.equal(b.title, '调研进度');
  assert.deepEqual(b.attrs, { floor: 'f1' });

  const [c] = parts.read(':::steps @floor-2 调研进度\n一步 | 做完\n:::', true);
  assert.equal(c.title, '调研进度');
  assert.deepEqual(c.attrs, { floor: 'floor-2' });

  // Existing attrs behavior remains intact
  const [d] = parts.read(':::curve 刹车距离 unit=米 goal=0.5\n前馈 | 0.8 0.5\n:::', true);
  assert.equal(d.title, '刹车距离');
  assert.deepEqual(d.attrs, { unit: '米', goal: '0.5' });
});

const draw = (env, key, source, ctx) => {
  const host = env.document.createElement('div'), [block] = parts.read(source, true);
  env.document.body.append(host);
  const inst = env.window.AnswerBlocks.draw.steps(host, block, { view: { key, ctx }, at: 0, enter() {} });
  inst.update(block.items, true);
  return { host, inst };
};

test('a progress report is the task\'s own process card, and grows in place', () => {
  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  const calls = [], asked = [];
  let data = { request: 'req-1', steps: [{ name: 'x', state: 'doing' }], run: run([
    { id: 'a', title: '读最新论文', state: 'done', steps: [], end: '已读 2 篇' },
    { id: 'b', title: '判断值不值得做', state: 'busy', ai: 'ChatGPT', steps: [{ id: 't', icon: 'think', text: '四维评分', state: 'done', more: '初判：很长的一段', scores: [{ k: '新颖性', n: 2 }, { k: '可行性', n: 4 }] }] },
    { id: 'c', title: '比较方案', state: 'wait', steps: [] }]) };
  const { host, inst } = draw(env, 'msg:1', ':::steps 调研进度 floor=f1 request=req-1\n判断值不值得做 | 在做 | 旧快照\n:::',
    { floorSteps(ref) { calls.push(ref); return data; }, runCard: (r, key) => { asked.push(key); return {}; } });
  assert.deepEqual({ ...calls[0] }, { floor: 'f1', request: 'req-1' });
  assert.match(asked[0], /^say:/);
  assert.deepEqual(lanesOf(host).map(l => [l.name, l.state, l.end]), [['读最新论文', 'done', '已读 2 篇'], ['判断值不值得做', 'busy', ''], ['比较方案', 'wait', '']]);
  assert.equal(host.querySelectorAll('.rn-score').length, 2, 'scores are drawn');
  assert.equal(host.querySelectorAll('.rn-score')[0].querySelectorAll('.on').length, 2);
  const line = host.querySelector('.rn-tap'), row = host.querySelectorAll('.rn-lane')[1];
  assert.equal(line.getAttribute('aria-expanded'), 'false');
  line.click();
  assert.equal(line.getAttribute('aria-expanded'), 'true', 'the long words open at a tap');
  assert.equal(host.querySelector('.rn-more').textContent, '初判：很长的一段');

  data = { ...data, run: run([data.run.lanes[0], { ...data.run.lanes[1], steps: [...data.run.lanes[1].steps, { id: 'u', icon: 'check', text: '独立点评', state: 'now' }] }, { id: 'n', title: '补查', state: 'wait', steps: [] }, data.run.lanes[2]]) };
  inst.sync();
  assert.equal(host.querySelectorAll('.rn-lane')[1], row, 'the same row goes on');
  assert.deepEqual(lanesOf(host).map(l => l.name), ['读最新论文', '判断值不值得做', '补查', '比较方案'], 'a step gained in the middle stands in the middle');
  assert.equal(host.querySelector('.rn-tap').getAttribute('aria-expanded'), 'true', 'what you opened stays open');

  data = { ...data, run: run([data.run.lanes[0]]) };
  inst.sync();
  assert.equal(lanesOf(host).length, 1, 'steps that are gone leave');
  data = null;
  inst.sync();
  assert.equal(lanesOf(host).length, 1, 'a moment without it changes nothing');
});

test('without a card on the books the steps are drawn from the floor; a plan of its own is never overwritten', () => {
  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  const floorLive = { request: 'req-2', steps: [
    { name: 'Gemini 研究报告 · 已跳过', state: 'done' }, { name: '读最新论文 · 已读 3 篇', state: 'done' },
    { name: '判断值不值得做', state: 'doing', live: { step: '不限年份撞车检查' } }, { name: '比较方案', state: 'todo' }] };
  const ctx = { floorSteps: () => floorLive };
  const byTitle = draw(env, 'm1', ':::steps 调研进度\nGemini 研究报告 | 跳过 | 已跳过\n判断值不值得做 | 在做 | 评估\n:::', ctx).host;
  assert.equal(lanesOf(byTitle).length, 4);
  assert.deepEqual(lanesOf(byTitle)[2].steps, ['不限年份撞车检查']);
  const byNames = draw(env, 'm2', ':::steps 当前情况\n阅读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 评估中\n比较技术方案 | 没开始\n:::', ctx).host;
  assert.deepEqual(lanesOf(byNames)[2].steps, ['不限年份撞车检查']);

  const { host, inst } = draw(env, 'm3', ':::steps 这周的安排\n周一买菜 | 跳过 | 已跳过\n周二开会 | 在做 | 核对预算\n周三体检 | 09:30\n:::', ctx);
  inst.sync();
  assert.deepEqual(lanesOf(host).map(l => [l.name, l.state]), [['周一买菜', 'done'], ['周二开会', 'busy'], ['周三体检', 'wait']]);
  assert.equal(host.querySelectorAll('time')[2].textContent, '09:30');
  assert.ok(host.querySelector('.rn-card').classList.contains('is-plan'));
  assert.equal(host.querySelector('.rn-chip').textContent, '1 / 3');
});

test('floor and written fallback plans use the same request folding as a live report', () => {
  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  const cards = env.window.RunCard;
  const report = (id, at, floorSteps) => draw(env, id, ':::steps 进度 request=req-9\n整理资料 | 在做\n:::', {
    floorSteps,
    planCard(run, key, request) {
      assert.ok(run.plain);
      assert.equal(request, 'req-9');
      cards.told(request, id, at);
      return { isFolded: cards.newest(request) !== id };
    },
  });
  const old = report('one', 1, () => ({ request: 'req-9', steps: [{ name: '整理资料', state: 'doing' }] }));
  const next = report('two', 2, () => null);
  old.inst.sync();
  assert.ok(old.host.querySelector('.rn-card').classList.contains('is-folded'));
  assert.ok(!next.host.querySelector('.rn-card').classList.contains('is-folded'));
});

test('BoardFeed.steps forwards live object cleanly while omitting it when absent', () => {
  const live = { step: '主判断与四维价值评估', basis: '已读 4 篇论文', action: '评估可行性', who: 'Codex', trail: [{ id: 'a', label: '查趋势', state: 'done' }] };
  const out = BoardFeed.steps({
    steps: {
      request: 'r1',
      title: '调研',
      steps: [
        { name: '读最新论文', state: 'done' },
        { name: '判断值不值得做', state: 'doing', progressLabel: '主判断', live },
      ],
    },
  });
  assert.equal('live' in out.steps[0], false);
  assert.deepEqual(out.steps[1].live, live);
});

test('FloorSteps, StepFlow, BoardDetail and PhoneTree render live sub-step and basis cleanly', () => {
  const env = createDom();
  env.run('renderer/floor-steps.js');
  env.run('renderer/step-flow.js');
  env.run('renderer/board-detail.js');
  env.run('mobile/tree.js');

  const live = {
    step: '主判断与四维价值评估',
    basis: '依据：已读 5 篇论文，按四维评分与 FINER 评估',
    action: '核实公开数据集链接',
    who: 'ChatGPT (Codex)',
    trail: [
      { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '稳步上升' },
      { id: 'assess', label: '主判断与四维价值评估', state: 'doing', who: 'Codex' },
    ],
  };
  const step = { name: '判断值不值得做', state: 'doing', progressLabel: '主判断', run: { ai: 'Codex', model: 'gpt-5.5-codex', effort: 'high' }, live, facts: [] };
  const floor = { id: 'f1', name: '1F 调研层', template: 'survey', steps: { request: 'r1', title: '调研', steps: [step] } };

  // 2) StepFlow
  const sfRoot = env.window.StepFlow.render(floor);
  assert.equal(sfRoot.querySelector('.sf-now-text')?.textContent, '主判断与四维价值评估');
  assert.equal(sfRoot.querySelector('.sf-live-action')?.textContent, '核实公开数据集链接');
  assert.match(sfRoot.querySelector('.sf-live-basis')?.textContent || '', /已读 5 篇论文/);
  assert.equal(sfRoot.querySelectorAll('.sf-live-sub').length, 2);

  // 3) BoardDetail (must render live section and NOT show "这一步没有更多记录。")
  const bdRoot = env.window.BoardDetail.render({ kind: 'leaf', id: 'l:f1:0', state: 'doing', step, floor }, {});
  assert.equal(bdRoot.querySelector('.wbd-live-step')?.textContent, '主判断与四维价值评估');
  assert.match(bdRoot.querySelector('.wbd-live-basis')?.textContent || '', /已读 5 篇论文/);
  assert.equal(bdRoot.querySelector('.wbd-empty'), null, 'must not show empty placeholder when st.live has content');

  // 4) PhoneTree (s.run must NOT hide s.live.step / s.live.basis)
  const ptHost = env.document.createElement('div');
  const pt = env.window.PhoneTree.mount(ptHost);
  pt.update('p1', { floors: [floor], root: { name: '测试项目' } });
  const whoTexts = ptHost.querySelectorAll('.tw-now .tw-who').map(n => n.textContent);
  assert.equal(whoTexts[0], '主判断与四维价值评估');
  assert.match(whoTexts[1], /已读 5 篇论文/);
  assert.match(whoTexts[2], /Codex/);
});

test('AnswerView.refresh() pushes live step updates into mounted chat :::steps views in place', () => {
  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  env.run('renderer/answer-view.js');

  let currentSteps = {
    request: 'req-live',
    steps: [
      { name: '读最新论文 · 已读 2 篇', state: 'done' },
      { name: '判断值不值得做', state: 'doing', live: { step: '查方向近年发文趋势', basis: '按核心检索词查 OpenAlex 逐年发文量' } },
      { name: '比较方案', state: 'todo' },
    ],
  };

  const source = '目前正在评估选题。\n:::steps 调研进度 @f1\n读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 评估中\n:::';
  const view = env.window.AnswerView.show('msg:live', source, { floorSteps: () => currentSteps });
  env.document.body.append(view.el);
  assert.deepEqual(lanesOf(view.el)[1].steps, ['查方向近年发文趋势']);

  const before = view.el.querySelectorAll('.rn-lane')[1];
  currentSteps = {
    request: 'req-live',
    steps: [
      { name: '读最新论文 · 已读 2 篇', state: 'done' },
      { name: '判断值不值得做', state: 'doing', live: { step: '独立点评唱反调与复核', basis: '由 Claude 独立核查引用出处与反例', who: 'Claude' } },
      { name: '比较方案', state: 'todo' },
    ],
  };
  env.window.AnswerView.refresh();
  assert.equal(view.el.querySelectorAll('.rn-lane')[1], before);
  assert.deepEqual(lanesOf(view.el)[1].steps, ['独立点评唱反调与复核']);
});

test('FloorSteps, BoardDetail, and StepFlow deduplicate 当前子步/判断依据/查证依据 facts when live is rendered while keeping other facts', () => {
  const env = createDom();
  env.run('renderer/floor-steps.js');
  env.run('renderer/step-flow.js');
  env.run('renderer/board-detail.js');

  const live = {
    step: '主判断与四维价值评估',
    basis: '已读 4 篇论文，按四维评分评估',
    who: 'Codex',
  };
  const step = {
    name: '判断值不值得做',
    state: 'doing',
    live,
    facts: [
      { k: '当前子步', v: '主判断与四维价值评估' },
      { k: '判断依据', v: '已读 4 篇论文，按四维评分评估' },
      { k: '查证依据', v: 'OpenAlex 检索词' },
      { k: '四维评分', v: '新颖 4 · 重要 4 · 可行 3 · 风险 4' },
    ],
  };
  const floor = { id: 'f1', name: '1F 调研层', template: 'survey', steps: { request: 'r1', title: '调研', steps: [step] } };

  // BoardDetail renders live section + 四维评分 section, without duplicate 当前子步/判断依据/查证依据 sections
  const bdRoot = env.window.BoardDetail.render({ kind: 'leaf', id: 'l:f1:0', state: 'doing', step, floor }, {});
  const headings = bdRoot.querySelectorAll('.wbd-sec h4').map(h => h.textContent);
  assert.ok(headings.includes('正在做什么 · 判断依据'));
  assert.ok(headings.includes('四维评分'));
  assert.ok(!headings.includes('当前子步') && !headings.includes('判断依据') && !headings.includes('查证依据'));

  // StepFlow renders .sf-live and picks non-duplicate 四维评分 for .sf-result instead of repeating 当前子步
  const sfRoot = env.window.StepFlow.render(floor);
  assert.equal(sfRoot.querySelector('.sf-now-text')?.textContent, '主判断与四维价值评估');
  assert.match(sfRoot.querySelector('.sf-result')?.textContent || '', /新颖 4/);
});

test('answer-view.css reduced-motion rule covers pseudo-elements', () => {
  const css = read('renderer/answer-view.css');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^{]*\{[^}]*\.an-part \*::before/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^{]*\{[^}]*\.an-part \*::after/);
});

test('mobile/app.js restricts mobileFloorSteps strictly to the message project and prevents cross-project f-default collision', () => {
  const src = read('mobile/app.js');
  // Extract messageProjectId + mobileFloorSteps logic and run against two projects sharing f-default
  const fnSrc = src.slice(src.indexOf('function messageProjectId'), src.indexOf('async function loadBoardFor'));
  let boardData = {
    projA: { floors: [{ id: 'f-default', steps: { request: 'req-A', steps: [{ name: '项目A步骤', state: 'doing' }] } }] },
  };
  const projects = [{ id: 'projA', name: '项目A' }, { id: 'projB', name: '项目B' }];
  const boardProject = () => projects[0];
  const fn = new Function('boardData', 'projects', 'boardProject', fnSrc + '\nreturn { mobileFloorSteps };');
  const { mobileFloorSteps } = fn(boardData, projects, boardProject);

  // Message forwarded from projB before projB is cached MUST NOT collide with projA's f-default
  assert.equal(mobileFloorSteps({ floor: 'f-default', request: null }, { forwarded: { project: 'projB', floor: 'f-default' } }), null);
  assert.equal(mobileFloorSteps(null, { from: '项目B', forwarded: { project: 'projB', floor: 'f-default' } }), null);

  // Once projB is cached, it resolves strictly to projB's f-default
  boardData.projB = { floors: [{ id: 'f-default', steps: { request: 'req-B', steps: [{ name: '项目B步骤', state: 'doing' }] } }] };
  const resolved = mobileFloorSteps({ floor: 'f-default', request: null }, { forwarded: { project: 'projB', floor: 'f-default' } });
  assert.equal(resolved?.steps?.[0]?.name, '项目B步骤');
});

test('board.js renders live.step and live.basis on active nodes, deduplicates fallback detail facts, and refreshes open detail on update()', () => {
  const env = createDom();
  env.run('renderer/board-feed.js');
  env.run('renderer/board.js');

  const host = env.document.createElement('div');
  env.document.body.append(host);
  const board = env.window.Board.mount(host, { look: 'web' });

  const makeLiveData = (stepText, whoText, actionText, basisText) => ({
    root: { name: '疲劳监测研究' },
    floors: [{
      id: 'f1',
      name: '1F 调研层',
      template: 'survey',
      steps: {
        request: 'r1',
        title: '调研进度',
        steps: [
          { name: '读最新论文', state: 'done' },
          {
            name: '判断值不值得做',
            part: 'judge',
            state: 'doing',
            who: 'ChatGPT (Codex)',
            progressLabel: '旧标签',
            live: {
              step: stepText,
              who: whoText,
              action: actionText,
              basis: basisText,
              trail: [
                { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '近 3 年稳步增长' },
                { id: 'assess', label: stepText, state: 'doing', who: whoText },
              ],
            },
            facts: [
              { k: '当前子步', v: stepText },
              { k: '判断依据', v: basisText },
              { k: '查证依据', v: 'OpenAlex 检索词' },
              { k: '四维评分', v: '新颖 4 · 重要 4 · 可行 3 · 风险 4' },
            ],
          },
          {
            name: '比较方案',
            part: 'compare',
            state: 'wait',
            live: {
              step: '等你确认候选路线',
              basis: '依据：已对比 3 套传感器融合方案',
            },
          },
        ],
      },
    }],
  });

  board.update('proj-1', makeLiveData('主判断与四维价值评估', 'ChatGPT (Codex)', '核实公开数据集获取方式', '依据：已读 5 篇论文，按四维评分评估'));

  // Active doing node prefers live.step over progressLabel and shows live.basis + tooltip
  const doingNode = host.querySelector('.wb-node[data-node="l:f1:1"]');
  assert.ok(doingNode);
  assert.match(doingNode.querySelector('.wb-node-sub')?.textContent || '', /主判断与四维价值评估/);
  assert.doesNotMatch(doingNode.querySelector('.wb-node-sub')?.textContent || '', /旧标签/);
  assert.equal(doingNode.querySelector('.wb-node-basis')?.textContent, '依据：已读 5 篇论文，按四维评分评估');
  assert.match(doingNode.title || '', /主判断与四维价值评估/);
  assert.match(doingNode.title || '', /核实公开数据集获取方式/);
  assert.match(doingNode.title || '', /已读 5 篇论文/);

  // Active wait node also surfaces live.step and live.basis
  const waitNode = host.querySelector('.wb-node[data-node="l:f1:2"]');
  assert.ok(waitNode);
  assert.match(waitNode.querySelector('.wb-node-sub')?.textContent || '', /等你确认候选路线/);
  assert.equal(waitNode.querySelector('.wb-node-basis')?.textContent, '依据：已对比 3 套传感器融合方案');

  // Click doing node -> opens fallback detail panel (BoardDetail not loaded) with full live block and deduplicated facts
  doingNode.click();
  const detail = host.querySelector('.wb-detail');
  assert.equal(detail.hidden, false);
  assert.equal(detail.querySelector('.wb-detail-live-step')?.textContent, '主判断与四维价值评估');
  assert.equal(detail.querySelector('.wb-detail-live-who')?.textContent, 'ChatGPT (Codex)');
  assert.equal(detail.querySelector('.wb-detail-live-action')?.textContent, '核实公开数据集获取方式');
  assert.equal(detail.querySelector('.wb-detail-live-basis')?.textContent, '依据：已读 5 篇论文，按四维评分评估');
  assert.equal(detail.querySelectorAll('.wb-detail-live-sub').length, 2);
  const rowKeys = detail.querySelectorAll('.wb-detail-k').map(k => k.textContent);
  assert.ok(rowKeys.includes('四维评分'), 'keeps non-duplicate facts');
  assert.ok(!rowKeys.includes('正在'), 'does not duplicate progressLabel row when live block is shown');
  assert.ok(!rowKeys.includes('当前子步') && !rowKeys.includes('判断依据') && !rowKeys.includes('查证依据'), 'excludes duplicated live fact keys');

  // Updating step.live refreshes BOTH the node subtitle/basis AND the already-open fallback detail panel in place
  board.update('proj-1', makeLiveData('独立点评唱反调与复核', 'Claude', '比对公开开源替代方案', '依据：由 Claude 独立核查引用出处与反例'));
  const doingNodeAfter = host.querySelector('.wb-node[data-node="l:f1:1"]');
  assert.match(doingNodeAfter.querySelector('.wb-node-sub')?.textContent || '', /独立点评唱反调与复核/);
  assert.equal(doingNodeAfter.querySelector('.wb-node-basis')?.textContent, '依据：由 Claude 独立核查引用出处与反例');
  assert.equal(detail.hidden, false, 'open detail panel stays open on live update');
  assert.equal(detail.querySelector('.wb-detail-live-step')?.textContent, '独立点评唱反调与复核');
  assert.equal(detail.querySelector('.wb-detail-live-who')?.textContent, 'Claude');
  assert.equal(detail.querySelector('.wb-detail-live-action')?.textContent, '比对公开开源替代方案');
  assert.equal(detail.querySelector('.wb-detail-live-basis')?.textContent, '依据：由 Claude 独立核查引用出处与反例');
});

test('board.js draws the 详情 of a step once: with board-detail.js loaded the plain rows are never built', () => {
  const env = createDom();
  env.run('renderer/board-feed.js');
  env.run('renderer/board.js');
  const host = env.document.createElement('div');
  env.document.body.append(host);
  let asked = 0;
  env.window.BoardDetail = { render: n => { asked++; const box = env.document.createElement('div'); box.className = 'wbd k-' + n.kind; return box; } };
  const board = env.window.Board.mount(host, { look: 'web' });
  board.update('proj-1', { root: { name: 'p' }, floors: [{ id: 'f1', name: '1F 调研层', template: 'survey', steps: { request: 'r1', title: '调研', steps: [
    { name: '读最新论文', state: 'doing', part: 'read', who: 'Claude', live: { step: '读第 3 篇', basis: '依据：摘要' }, facts: [{ k: '出处', v: '3 条' }] }] } }] });
  const make = env.document.createElement, plain = [];
  env.document.createElement = tag => {
    const n = make.call(env.document, tag);
    Object.defineProperty(n, 'className', { get() { return n._className; }, set(v) { n._className = String(v || ''); if (/^wb-detail-(body|row|k|v|live)/.test(n._className)) plain.push(n._className); } });
    return n;
  };
  host.querySelector('.wb-node[data-node="l:f1:0"]').click();
  env.document.createElement = make;
  assert.equal(host.querySelector('.wb-detail').hidden, false);
  assert.equal(asked, 1);
  assert.ok(host.querySelector('.wb-detail .wbd.k-leaf'));
  assert.deepEqual(plain, [], 'no plain row was made to be thrown away');
});

test('board-section.js timber tower shows live.step, distinct live.action, live.basis, and tooltip on active rooms', () => {
  const env = createDom();
  env.run('renderer/board-section.js');
  env.run('renderer/board-feed.js');
  env.run('renderer/board.js');

  const host = env.document.createElement('div');
  env.document.body.append(host);
  const board = env.window.Board.mount(host, { look: 'tower' });

  const makeTower = (doingStep, doingAction, doingBasis) => ({
    root: { name: '疲劳监测研究' },
    floors: [{
      id: 'f1',
      name: '1F 调研层',
      template: 'survey',
      steps: {
        request: 'r1',
        title: '调研',
        steps: [
          { name: '读最新论文', state: 'done', value: '已读 5 篇' },
          {
            name: '判断值不值得做',
            part: 'judge',
            state: 'doing',
            progressLabel: '旧标签',
            live: {
              step: doingStep,
              action: doingAction,
              basis: doingBasis,
              who: 'ChatGPT (Codex)',
            },
          },
          {
            name: '比较方案',
            part: 'compare',
            state: 'wait',
            live: {
              step: '等你拍板方案 A/B',
              basis: '依据：已对照准确率与部署成本',
            },
          },
          {
            name: '补充数据',
            part: 'data',
            state: 'wait',
            facts: [{ k: '卡点', v: '缺少开源数据链接' }],
          },
        ],
      },
    }],
  });

  board.update('proj-tower', makeTower('主判断与四维价值评估', '核实公开数据集获取方式', '依据：已读 5 篇论文，按四维评分评估'));

  const doingRoom = host.querySelector('.wb-node[data-node="l:f1:1"]');
  assert.ok(doingRoom && doingRoom.classList.contains('r-now'));
  assert.equal(doingRoom.querySelector('.tw-fact')?.textContent, '主判断与四维价值评估 · 核实公开数据集获取方式');
  assert.equal(doingRoom.querySelector('.tw-basis')?.textContent, '依据：已读 5 篇论文，按四维评分评估');
  assert.match(doingRoom.title || '', /主判断与四维价值评估/);
  assert.match(doingRoom.title || '', /核实公开数据集获取方式/);
  assert.match(doingRoom.title || '', /已读 5 篇论文/);

  const waitLiveRoom = host.querySelector('.wb-node[data-node="l:f1:2"]');
  assert.ok(waitLiveRoom && waitLiveRoom.classList.contains('r-now'));
  assert.equal(waitLiveRoom.querySelector('.tw-fact')?.textContent, '等你拍板方案 A/B');
  assert.equal(waitLiveRoom.querySelector('.tw-basis')?.textContent, '依据：已对照准确率与部署成本');

  // Wait room without live falls back to factOf(x)
  const waitPlainRoom = host.querySelector('.wb-node[data-node="l:f1:3"]');
  assert.equal(waitPlainRoom.querySelector('.tw-fact')?.textContent, '缺少开源数据链接');
  assert.equal(waitPlainRoom.querySelector('.tw-basis'), null);

  // Live update refreshes active tower room card
  board.update('proj-tower', makeTower('独立点评唱反调与复核', '独立点评唱反调与复核', '依据：Claude 核查反例与开源替代'));
  const doingRoomAfter = host.querySelector('.wb-node[data-node="l:f1:1"]');
  assert.equal(doingRoomAfter.querySelector('.tw-fact')?.textContent, '独立点评唱反调与复核', 'deduplicates identical action and step');
  assert.equal(doingRoomAfter.querySelector('.tw-basis')?.textContent, '依据：Claude 核查反例与开源替代');
});

test('app.js liveFloorSteps binds coordinator :::steps floor=f1 request=r1 cleanly, ignores m.request on explicit floor=, and refreshes in place', () => {
  const appSrc = read('renderer/app.js');
  // Verify coordinator & floor message wiring invariants in app.js
  assert.match(read('renderer/project-hub-view.js'), /renderCoordinatorMessage\(m\)[\s\S]*?answerNode\(m,\s*null\)/);
  assert.match(appSrc, /function roomFloorNode\(e,\s*spot = ''\)[\s\S]*?answerNode\(m,\s*f,\s*spot\)/);
  assert.match(appSrc, /floorSteps:\s*ref => liveFloorSteps\(ref,\s*floor,\s*m\?\.request \|\| null\)/);
  assert.match(appSrc, /function takeFloors[\s\S]*?window\.AnswerView\?\.refresh\(\);/);

  const fnStart = appSrc.indexOf('function liveFloorSteps(');
  const fnEnd = appSrc.indexOf('function writeDraft(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const liveFloorStepsSrc = appSrc.slice(fnStart, fnEnd);

  const { liveFloorSteps, setFloorsData } = new Function(`
    let floorsData = null;
    ${liveFloorStepsSrc}
    return { liveFloorSteps, setFloorsData: v => { floorsData = v; } };
  `)();

  let floorsData = {
    floors: [
      {
        id: 'f1',
        name: '1F 调研层',
        steps: {
          request: 'r1',
          title: '调研进度',
          steps: [
            { name: '读最新论文 · 已读 3 篇', state: 'done' },
            { name: '判断值不值得做', state: 'doing', live: { step: '查方向近年发文趋势', basis: '依据：查 OpenAlex 近年发文量', who: 'Codex' } },
            { name: '比较方案', state: 'todo' },
          ],
        },
      },
      {
        id: 'f2',
        name: '2F 研究层',
        steps: {
          request: 'r2',
          title: '实验进度',
          steps: [
            { name: '跑基线', state: 'doing', live: { step: '第 1 轮基线训练', basis: '依据：按默认参数建立对照基线' } },
          ],
        },
      },
    ],
  };
  setFloorsData(floorsData);

  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  env.run('renderer/answer-view.js');

  // Coordinator message (f = null, even carrying m.request = 'r-coord') with explicit floor=f1 request=r1 and floor=f2
  const coordMsg = { id: 'coord-1', request: 'r-coord' };
  const coordCtx = { floorSteps: ref => liveFloorSteps(ref, null, coordMsg.request || null) };
  const source = [
    '各层最新进度如下：',
    ':::steps 调研进度 floor=f1 request=r1',
    '读最新论文 | 做完 | 已读 2 篇',
    '判断值不值得做 | 在做 | 旧快照',
    ':::',
    ':::steps 实验进度 floor=f2',
    '跑基线 | 在做 | 旧快照',
    ':::',
    ':::steps 通用待办',
    '整理笔记 | 没开始',
    ':::',
  ].join('\n');

  const view = env.window.AnswerView.show('msg:coord-1', source, coordCtx);
  env.document.body.append(view.el);

  const blocks = view.el.querySelectorAll('.an-b-steps');
  assert.equal(blocks.length, 3);
  assert.deepEqual(lanesOf(blocks[0])[1].steps, ['查方向近年发文趋势']);
  // Explicit floor=f2 MUST NOT be blocked by coordMsg.request = 'r-coord'
  assert.deepEqual(lanesOf(blocks[1])[0].steps, ['第 1 轮基线训练']);
  // Untagged :::steps in coordinator chat (f = null) MUST stay static
  assert.deepEqual(lanesOf(blocks[2]).map(l => l.name), ['整理笔记']);

  // Simulated takeFloors() -> AnswerView.refresh() updates coordinator :::steps in place
  const before = blocks[0].querySelectorAll('.rn-lane')[1];
  floorsData = {
    ...floorsData,
    floors: floorsData.floors.map(f => f.id !== 'f1' ? f : {
      ...f,
      steps: {
        ...f.steps,
        steps: f.steps.steps.map((s, i) => i !== 1 ? s : {
          ...s,
          live: { step: '独立点评唱反调与复核', basis: '依据：Claude 核查反例与开源替代', who: 'Claude' },
        }),
      },
    }),
  };
  setFloorsData(floorsData);
  env.window.AnswerView.refresh();
  assert.equal(blocks[0].querySelectorAll('.rn-lane')[1], before, 'updates in place');
  assert.deepEqual(lanesOf(blocks[0])[1].steps, ['独立点评唱反调与复核']);
});

test('historical floor reply with m.request=r1 is NOT overwritten when floor moves to r2', () => {
  const appSrc = read('renderer/app.js');
  const fnStart = appSrc.indexOf('function liveFloorSteps(');
  const fnEnd = appSrc.indexOf('function writeDraft(', fnStart);
  const liveFloorStepsSrc = appSrc.slice(fnStart, fnEnd);

  const { liveFloorSteps, setFloorsData } = new Function(`
    let floorsData = null;
    ${liveFloorStepsSrc}
    return { liveFloorSteps, setFloorsData: v => { floorsData = v; } };
  `)();

  setFloorsData({
    floors: [{
      id: 'f1',
      name: '1F 调研层',
      steps: {
        request: 'r1',
        title: '调研进度',
        steps: [
          { name: '读最新论文 · 已读 2 篇', state: 'done' },
          { name: '判断值不值得做', state: 'doing', live: { step: '旧课题四维评估', basis: '依据：旧课题 2 篇论文' } },
        ],
      },
    }],
  });

  const env = createDom();
  env.run('renderer/run-card.js');
  env.run('renderer/answer-blocks.js');
  env.run('renderer/answer-view.js');

  const oldFloorMsg = { id: 'fl-old', request: 'r1' };
  const oldCtx = { floorSteps: ref => liveFloorSteps(ref, 'f1', oldFloorMsg.request || null) };
  const oldSource = '旧课题还在评估中。\n:::steps 调研进度\n读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 旧快照\n:::';

  // 1) While f1 is still on r1, the floor reply binds live
  const liveOldView = env.window.AnswerView.show('msg:fl-old', oldSource, oldCtx);
  env.document.body.append(liveOldView.el);
  assert.deepEqual(lanesOf(liveOldView.el)[1].steps, ['旧课题四维评估']);

  // 2) Floor moves on to a brand-new request r2
  setFloorsData({
    floors: [{
      id: 'f1',
      name: '1F 调研层',
      steps: {
        request: 'r2',
        title: '调研进度',
        steps: [
          { name: '全新课题检索', state: 'doing', live: { step: '新课题文献检索', basis: '依据：新课题关键词' } },
        ],
      },
    }],
  });

  // Mounted historical reply MUST NOT be overwritten with r2 steps
  env.window.AnswerView.refresh();
  assert.doesNotMatch(liveOldView.el.textContent, /全新课题检索|新课题文献检索/);
  assert.match(liveOldView.el.textContent, /旧课题四维评估/);

  // 3) Historical reply mounted AFTER floor already moved to r2 preserves its static snapshot
  const reloadedOldView = env.window.AnswerView.show('msg:fl-old-reload', oldSource, oldCtx);
  env.document.body.append(reloadedOldView.el);
  assert.doesNotMatch(reloadedOldView.el.textContent, /全新课题检索|新课题文献检索/);
  assert.match(reloadedOldView.el.textContent, /旧快照/);

  // 4) Coordinator explicit floor=f1 request=r1 also stops matching once f1 moves to r2
  assert.equal(liveFloorSteps({ floor: 'f1', request: 'r1' }, null, null), null);
  assert.equal(liveFloorSteps({ floor: 'f1', request: 'r2' }, null, null)?.request, 'r2');
});

test('board-section.css keeps r-now within storey height', () => {
  // board-section.css clamps active room title and subtitle to 1 line when tw-basis is present so r-now stays inside T.h (142px)
  const css = read('renderer/board-section.css');
  assert.match(css, /\.wb-map\.is-tower \.r-now:has\(\.tw-basis\) \.wb-node-name\s*\{[^}]*-webkit-line-clamp:\s*1\b/);
  assert.match(css, /\.wb-map\.is-tower \.r-now:has\(\.tw-basis\) \.tw-fact\s*\{[^}]*-webkit-line-clamp:\s*1\b/);
});



