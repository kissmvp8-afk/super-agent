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
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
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
    AiFace: { fill: el => el, svg: () => null },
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
    setTimeout, clearTimeout, setInterval, clearInterval,
    Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  };
  return { window, document, ctx, run: file => vm.runInNewContext(read(file), ctx) };
}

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

test('AnswerBlocks.draw.steps binds live floorSteps and updates sub-step, basis, action, and trail in place', () => {
  const env = createDom();
  env.run('renderer/answer-blocks.js');

  let liveData = {
    request: 'req-1',
    title: '调研进度',
    steps: [
      { name: 'Gemini 研究报告 · 已跳过', state: 'done' },
      { name: '读最新论文 · 已读 2 篇', state: 'done' },
      {
        name: '判断值不值得做',
        state: 'doing',
        progressLabel: '主判断与四维价值评估',
        live: {
          step: '主判断与四维价值评估',
          basis: '依据：已读 2 篇论文（全文 2 篇）、开源线索 1 条；按新颖性/重要性/可行性/被抢先风险与 FINER 评估',
          action: '正在核实飞行员疲劳数据集获取方式',
          who: 'ChatGPT (Codex)',
          trail: [
            { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '近 3 年稳步增长' },
            { id: 'assess', label: '主判断与四维价值评估', state: 'doing', basis: '评估新颖性与可行性', who: 'Codex' },
            { id: 'critic', label: '独立点评唱反调与复核', state: 'todo' },
          ],
        },
      },
      { name: '比较方案', state: 'todo' },
    ],
  };

  const calls = [];
  let enters = 0;
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const [block] = parts.read(':::steps 调研进度 floor=f1 request=req-1\n判断值不值得做 | 在做 | 旧快照\n:::', true);
  const inst = env.window.AnswerBlocks.draw.steps(host, block, {
    view: {
      key: 'msg:1',
      ctx: {
        floorSteps(ref) { calls.push(ref); return liveData; },
      },
    },
    at: 0,
    enter: () => { enters++; },
  });

  inst.update(block.items, true);
  assert.deepEqual({ ...calls[0] }, { floor: 'f1', request: 'req-1' });
  assert.equal(host.querySelector('.an-live-tag')?.textContent, '实时更新');
  const rows = host.querySelectorAll('.an-steps li');
  assert.equal(rows.length, 4);
  assert.equal(rows[0].className, 'done');
  assert.equal(rows[0].querySelector('b').textContent, 'Gemini 研究报告');
  assert.equal(rows[0].querySelector('time').textContent, '');
  assert.equal(rows[0].querySelector('span').textContent, '已跳过');

  const activeLi = rows[2];
  assert.equal(activeLi.className, 'doing');
  assert.equal(activeLi.querySelector('time').textContent, '在做');
  assert.match(activeLi.querySelector('.an-step-now').textContent, /主判断与四维价值评估/);
  assert.equal(activeLi.querySelector('.an-step-who').textContent, 'ChatGPT (Codex)');
  assert.equal(activeLi.querySelector('.an-step-action').textContent, '正在核实飞行员疲劳数据集获取方式');
  assert.match(activeLi.querySelector('.an-step-basis').textContent, /已读 2 篇论文/);
  assert.equal(activeLi.querySelectorAll('.an-step-sub').length, 3);
  const initialEnters = enters;

  // Unchanged sync does not re-animate or rebuild DOM
  const liveBoxBefore = activeLi.querySelector('.an-step-live');
  inst.sync();
  assert.equal(enters, initialEnters);
  assert.equal(host.querySelectorAll('.an-steps li')[2], activeLi);
  assert.equal(activeLi.querySelector('.an-step-live'), liveBoxBefore);

  // Live sub-step advances from assess -> critic: updates in place without recreating <li>
  liveData = {
    ...liveData,
    steps: liveData.steps.map((s, idx) => idx !== 2 ? s : {
      ...s,
      live: {
        step: '独立点评唱反调与复核',
        basis: '由 Claude 独立核查引用出处、反例与开源替代，并另行四维打分',
        action: '比对公开开源替代方案',
        who: 'Claude',
        trail: [
          { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '近 3 年稳步增长' },
          { id: 'assess', label: '主判断与四维价值评估', state: 'done', basis: '初判 4/4/3/4' },
          { id: 'critic', label: '独立点评唱反调与复核', state: 'doing', who: 'Claude' },
        ],
      },
    }),
  };
  inst.sync();
  assert.equal(host.querySelectorAll('.an-steps li')[2], activeLi, 'reuses the exact <li> node in place');
  assert.equal(enters, initialEnters, 'does not replay row enter animations on live update');
  assert.match(activeLi.querySelector('.an-step-now').textContent, /独立点评唱反调与复核/);
  assert.equal(activeLi.querySelector('.an-step-who').textContent, 'Claude');
  assert.match(activeLi.querySelector('.an-step-basis').textContent, /Claude 独立核查/);

  // Step finishes with a judgment summary basis: live tag clears, done step keeps summary basis
  liveData = {
    ...liveData,
    steps: liveData.steps.map((s, idx) => idx === 2 ? {
      name: '判断值不值得做 · 值得做',
      state: 'done',
      live: { basis: '四维均 ≥4，两家分差 <2，无已做过撞车', trail: [{ id: 'gate', label: '汇总选题价值关口', state: 'done', basis: '通过' }] },
    } : s),
  };
  inst.sync();
  assert.equal(host.querySelector('.an-live-tag'), null, 'live tag hides once no step is doing');
  assert.equal(activeLi.className, 'done');
  assert.equal(activeLi.querySelector('time').textContent, '');
  assert.ok(activeLi.querySelector('.an-step-live').classList.contains('is-done'));
  assert.match(activeLi.querySelector('.an-step-basis').textContent, /四维均 ≥4/);
});

test('AnswerBlocks.draw.steps smart fallback binds floor progress cards but never overwrites unrelated custom steps', () => {
  const env = createDom();
  env.run('renderer/answer-blocks.js');

  const floorLive = {
    request: 'req-2',
    steps: [
      { name: 'Gemini 研究报告 · 已跳过', state: 'done' },
      { name: '读最新论文 · 已读 3 篇', state: 'done' },
      { name: '判断值不值得做', state: 'doing', live: { step: '不限年份撞车检查', basis: '按拟新增贡献查撞车' } },
      { name: '比较方案', state: 'todo' },
    ],
  };

  // 1) Screenshot-style message without floor= attr: title mentions 进度 -> binds live
  const host1 = env.document.createElement('div');
  const [b1] = parts.read(':::steps 调研进度\nGemini 研究报告 | 跳过 | 已跳过\n阅读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 可行性与创新性评估\n:::', true);
  const inst1 = env.window.AnswerBlocks.draw.steps(host1, b1, { view: { key: 'm1', ctx: { floorSteps: () => floorLive } }, at: 0, enter() {} });
  inst1.update(b1.items, true);
  assert.equal(host1.querySelector('.an-live-tag')?.textContent, '实时更新');
  assert.match(host1.querySelector('.an-step-basis').textContent, /按拟新增贡献查撞车/);

  // 2) Generic title without 进度/步骤, but >= 2 overlapping static step names -> binds live
  const host2 = env.document.createElement('div');
  const [b2] = parts.read(':::steps 当前情况\n阅读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 评估中\n比较技术方案 | 没开始\n:::', true);
  const inst2 = env.window.AnswerBlocks.draw.steps(host2, b2, { view: { key: 'm2', ctx: { floorSteps: () => floorLive } }, at: 0, enter() {} });
  inst2.update(b2.items, true);
  assert.equal(host2.querySelector('.an-live-tag')?.textContent, '实时更新');
  assert.match(host2.querySelector('.an-step-now').textContent, /不限年份撞车检查/);

  // 3) Unrelated custom plan (这周的安排) -> MUST NOT be overwritten
  const host3 = env.document.createElement('div');
  const [b3] = parts.read(':::steps 这周的安排\n周一买菜 | 跳过 | 已跳过\n周二开会 | 在做 | 核对预算\n周三体检 | 没开始\n:::', true);
  const inst3 = env.window.AnswerBlocks.draw.steps(host3, b3, { view: { key: 'm3', ctx: { floorSteps: () => floorLive } }, at: 0, enter() {} });
  inst3.update(b3.items, true);
  inst3.sync();
  assert.equal(host3.querySelector('.an-live-tag'), null);
  const rows3 = host3.querySelectorAll('.an-steps li');
  assert.deepEqual(rows3.map(li => li.querySelector('b').textContent), ['周一买菜', '周二开会', '周三体检']);
  assert.equal(rows3[0].className, 'done', 'static 跳过 maps to done');
  assert.equal(rows3[0].querySelector('time').textContent, '');
  assert.equal(rows3[1].className, 'doing');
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

test('FloorSteps, StepFlow, BoardDetail, PlanningDisplay, and PhoneTree render live sub-step and basis cleanly', () => {
  const env = createDom();
  env.run('renderer/floor-steps.js');
  env.run('renderer/step-flow.js');
  env.run('renderer/board-detail.js');
  env.run('renderer/planning-progress.js');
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

  // 1) FloorSteps
  const fsHost = env.document.createElement('div');
  const fsView = env.window.FloorSteps.mount(fsHost);
  fsView.update(floor.steps, 'f1');
  assert.equal(fsHost.querySelector('.fs-live-step')?.textContent, '主判断与四维价值评估');
  assert.equal(fsHost.querySelector('.fs-live-action')?.textContent, '核实公开数据集链接');
  assert.match(fsHost.querySelector('.fs-live-basis')?.textContent || '', /已读 5 篇论文/);
  assert.equal(fsHost.querySelectorAll('.fs-live-sub').length, 2);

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

  // 4) PlanningDisplay.hub
  const pdRoot = env.document.createElement('div');
  env.window.PlanningDisplay.hub(pdRoot, [{
    template: 'survey', floor: 'f1', request: 'r1', name: '判断值不值得做',
    stepIndex: 3, stepTotal: 6, state: 'doing', providerName: 'ChatGPT',
    substep: '主判断与四维价值评估', basis: '已读 5 篇论文，按四维评分评估',
  }], () => {});
  assert.equal(pdRoot.querySelector('.progress-substep')?.textContent, '主判断与四维价值评估');
  assert.equal(pdRoot.querySelector('.progress-basis')?.textContent, '已读 5 篇论文，按四维评分评估');

  // 5) PhoneTree (s.run must NOT hide s.live.step / s.live.basis)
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
  assert.match(view.el.querySelector('.an-step-now').textContent, /查方向近年发文趋势/);
  assert.match(view.el.querySelector('.an-step-basis').textContent, /OpenAlex/);

  const liBefore = view.el.querySelectorAll('.an-steps li')[1];
  currentSteps = {
    request: 'req-live',
    steps: [
      { name: '读最新论文 · 已读 2 篇', state: 'done' },
      { name: '判断值不值得做', state: 'doing', live: { step: '独立点评唱反调与复核', basis: '由 Claude 独立核查引用出处与反例', who: 'Claude' } },
      { name: '比较方案', state: 'todo' },
    ],
  };
  env.window.AnswerView.refresh();
  assert.equal(view.el.querySelectorAll('.an-steps li')[1], liBefore);
  assert.match(view.el.querySelector('.an-step-now').textContent, /独立点评唱反调与复核/);
  assert.equal(view.el.querySelector('.an-step-who').textContent, 'Claude');
  assert.match(view.el.querySelector('.an-step-basis').textContent, /Claude 独立核查/);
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

  // FloorSteps keeps 四维评分 but does NOT repeat 当前子步/判断依据/查证依据 in .fs-facts
  const fsHost = env.document.createElement('div');
  env.window.FloorSteps.mount(fsHost).update(floor.steps, 'f1');
  const fsFacts = fsHost.querySelector('.fs-facts')?.textContent || '';
  assert.match(fsFacts, /四维评分/);
  assert.doesNotMatch(fsFacts, /当前子步|判断依据|查证依据/);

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

test('answer-view.css reduced-motion rule covers pseudo-elements including .an-live-tag::before', () => {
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
  env.run('renderer/board.js');

  const host = env.document.createElement('div');
  env.document.body.append(host);
  const board = env.window.Board.mount(host, { mapOnly: true, web: true, look: 'web' });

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

test('board-section.js timber tower shows live.step, distinct live.action, live.basis, and tooltip on active rooms', () => {
  const env = createDom();
  env.run('renderer/board-section.js');
  env.run('renderer/board.js');

  const host = env.document.createElement('div');
  env.document.body.append(host);
  const board = env.window.Board.mount(host, { mapOnly: true, web: true, look: 'tower' });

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
  assert.match(appSrc, /renderCoordinatorMessage\(m\)[\s\S]*?answerNode\(m,\s*null\)/);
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
  assert.equal(blocks[0].querySelector('.an-live-tag')?.textContent, '实时更新');
  assert.match(blocks[0].querySelector('.an-step-now')?.textContent || '', /查方向近年发文趋势/);
  assert.match(blocks[0].querySelector('.an-step-basis')?.textContent || '', /OpenAlex/);
  // Explicit floor=f2 MUST NOT be blocked by coordMsg.request = 'r-coord'
  assert.equal(blocks[1].querySelector('.an-live-tag')?.textContent, '实时更新');
  assert.match(blocks[1].querySelector('.an-step-now')?.textContent || '', /第 1 轮基线训练/);
  // Untagged :::steps in coordinator chat (f = null) MUST stay static
  assert.equal(blocks[2].querySelector('.an-live-tag'), null);
  assert.equal(blocks[2].querySelector('.an-steps li b')?.textContent, '整理笔记');

  // Simulated takeFloors() -> AnswerView.refresh() updates coordinator :::steps in place
  const liBefore = blocks[0].querySelectorAll('.an-steps li')[1];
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
  assert.equal(blocks[0].querySelectorAll('.an-steps li')[1], liBefore, 'updates coordinator :::steps <li> in place');
  assert.match(blocks[0].querySelector('.an-step-now')?.textContent || '', /独立点评唱反调与复核/);
  assert.equal(blocks[0].querySelector('.an-step-who')?.textContent, 'Claude');
  assert.match(blocks[0].querySelector('.an-step-basis')?.textContent || '', /Claude 核查反例/);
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
  env.run('renderer/answer-blocks.js');
  env.run('renderer/answer-view.js');

  const oldFloorMsg = { id: 'fl-old', request: 'r1' };
  const oldCtx = { floorSteps: ref => liveFloorSteps(ref, 'f1', oldFloorMsg.request || null) };
  const oldSource = '旧课题还在评估中。\n:::steps 调研进度\n读最新论文 | 做完 | 已读 2 篇\n判断值不值得做 | 在做 | 旧快照\n:::';

  // 1) While f1 is still on r1, the floor reply binds live
  const liveOldView = env.window.AnswerView.show('msg:fl-old', oldSource, oldCtx);
  env.document.body.append(liveOldView.el);
  assert.equal(liveOldView.el.querySelector('.an-live-tag')?.textContent, '实时更新');
  assert.match(liveOldView.el.querySelector('.an-step-now')?.textContent || '', /旧课题四维评估/);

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

  // Mounted historical reply clears live badge and MUST NOT be overwritten with r2 steps
  env.window.AnswerView.refresh();
  assert.equal(liveOldView.el.querySelector('.an-live-tag'), null, 'live badge clears once floor moves to r2');
  assert.doesNotMatch(liveOldView.el.textContent, /全新课题检索|新课题文献检索/);
  assert.match(liveOldView.el.textContent, /旧课题四维评估/);

  // 3) Historical reply mounted AFTER floor already moved to r2 preserves its static snapshot
  const reloadedOldView = env.window.AnswerView.show('msg:fl-old-reload', oldSource, oldCtx);
  env.document.body.append(reloadedOldView.el);
  assert.equal(reloadedOldView.el.querySelector('.an-live-tag'), null);
  assert.doesNotMatch(reloadedOldView.el.textContent, /全新课题检索|新课题文献检索/);
  assert.match(reloadedOldView.el.textContent, /旧快照/);

  // 4) Coordinator explicit floor=f1 request=r1 also stops matching once f1 moves to r2
  assert.equal(liveFloorSteps({ floor: 'f1', request: 'r1' }, null, null), null);
  assert.equal(liveFloorSteps({ floor: 'f1', request: 'r2' }, null, null)?.request, 'r2');
});

test('board.js layout heights reserve room for active live.who + live.basis and board-section.css keeps r-now within storey height', () => {
  const Board = require('../src/renderer/board.js');
  const mk = step => [{ id: 'f1', name: '1F 调研层', template: 'survey', steps: { steps: [step] } }];
  const bare = { name: '判断值不值得做', state: 'doing' };
  const basisOnly = { name: '判断值不值得做', state: 'doing', live: { basis: '依据：已读 5 篇论文' } };
  const whoAndBasis = { name: '判断值不值得做', state: 'doing', live: { who: 'Claude', basis: '依据：已读 5 篇论文' } };

  const hOf = (lay, id = 'l:f1:0') => lay.nodes.find(n => n.id === id).h;
  // mapLayout, columnLayout, and laneLayout all give who+basis more room than basis-only (and both > bare)
  assert.ok(hOf(Board.mapLayout(mk(whoAndBasis))) > hOf(Board.mapLayout(mk(basisOnly))));
  assert.ok(hOf(Board.columnLayout(mk(whoAndBasis))) > hOf(Board.columnLayout(mk(basisOnly))));
  assert.ok(hOf(Board.laneLayout(mk(whoAndBasis))) > hOf(Board.laneLayout(mk(basisOnly))));
  assert.ok(hOf(Board.laneLayout(mk(basisOnly))) > hOf(Board.laneLayout(mk(bare))));

  // board-section.css clamps active room title and subtitle to 1 line when tw-basis is present so r-now stays inside T.h (142px)
  const css = read('renderer/board-section.css');
  assert.match(css, /\.wb-map\.is-tower \.r-now:has\(\.tw-basis\) \.wb-node-name\s*\{[^}]*-webkit-line-clamp:\s*1\b/);
  assert.match(css, /\.wb-map\.is-tower \.r-now:has\(\.tw-basis\) \.tw-fact\s*\{[^}]*-webkit-line-clamp:\s*1\b/);
});



