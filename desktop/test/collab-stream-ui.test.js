'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '..', 'src');
const read = file => fs.readFileSync(path.join(SRC, file), 'utf8');
const CollabStream = require('../src/renderer/collab-stream');

function createDom({ reducedMotion = false } = {}) {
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
      this.disabled = false;
      this.value = '';
      this.placeholder = '';
      this.rows = 2;
      this.listeners = {};
      this.offsetTop = 0;
      this.offsetHeight = 32;
      this.offsetWidth = 84;
      if (this.tagName === '#TEXT') this._text = String(text);
    }
    get className() { return this._className; }
    set className(v) { this._className = String(v || ''); }
    get children() { return this.childNodes.filter(n => n.tagName !== '#TEXT'); }
    get firstElementChild() { return this.children[0] || null; }
    get nextElementSibling() { const k = this.parentNode?.children || []; return k[k.indexOf(this) + 1] || null; }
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
    getBoundingClientRect() { return { left: 0, top: this.offsetTop, right: this.offsetWidth, bottom: this.offsetTop + this.offsetHeight, width: this.offsetWidth, height: this.offsetHeight }; }
    focus() { document.activeElement = this; }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    removeEventListener(ev, fn) { if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter(x => x !== fn); }
    dispatchEvent(ev) {
      const event = {
        type: ev.type,
        key: ev.key,
        metaKey: Boolean(ev.metaKey),
        ctrlKey: Boolean(ev.ctrlKey),
        target: this,
        defaultPrevented: false,
        _stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this._stopped = true; },
      };
      let cur = this;
      while (cur) {
        for (const fn of cur.listeners[event.type] || []) fn(event);
        if (event._stopped || ev.bubbles === false) break;
        cur = cur.parentElement;
      }
      return event;
    }
    click() { return this.dispatchEvent({ type: 'click', bubbles: true }); }
    _matchesSimple(s) {
      if (!s) return false;
      const tagMatch = /^([a-z0-9]+)/i.exec(s);
      if (tagMatch && this.tagName !== tagMatch[1].toUpperCase()) return false;
      for (const m of s.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(m[1])) return false;
      for (const m of s.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
        const val = m[1].startsWith('data-') ? this.dataset[m[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] : this.getAttribute(m[1]);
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
    activeElement: null,
    createElement: tag => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    querySelectorAll: sel => document.body.querySelectorAll(sel),
    querySelector: sel => document.body.querySelector(sel),
  };
  const rafQueue = [];
  const window = {
    document,
    matchMedia: q => ({ matches: q.includes('reduce') ? reducedMotion : false }),
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame() {},
  };
  const ctx = {
    window, document, globalThis: window,
    matchMedia: window.matchMedia,
    requestAnimationFrame: window.requestAnimationFrame,
    cancelAnimationFrame: window.cancelAnimationFrame,
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    Date, JSON, Math, Map, Set, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
  };
  vm.runInNewContext(read('renderer/collab-stream.js'), ctx);
  return {
    window,
    document,
    flushRaf: () => { while (rafQueue.length) rafQueue.shift()(); },
  };
}

const { homeCards } = require('../src/pending-cards');
const plainOf = x => JSON.parse(JSON.stringify(x));
// The real shape: what pending-cards.js makes for the home page and the island
const acceptCard = homeCards([{ id: 'c1:req-1:0', kind: 'accepting', request: 'req-1', module: 0, floorName: '开发层', project: 'city' }],
  [{ items: [{ id: 'req-1', text: '实现支付重试队列', view: null, modules: [{ index: 0, name: '队列引擎', state: 'accepting', criteria: 3, passed: 3 }],
    decisions: [{ number: 1, module: 0, status: 'waiting', question: '队列引擎：断网重试对吗？', options: [{ label: '对', consequence: '验收这一条。' }, { label: '不对', consequence: '退回去改。' }], recommended: 0, why: '自动检查都通过了' }] }] }], { direct: true })[0];
const roadCard = { id: 'city:r:road', kind: 'roadmap', request: 'req-1', module: null, where: '研究层', question: '按这份路线开始吗？', why: '', detail: '', recommended: 0,
  options: [{ label: '按这份路线开始', consequence: '从基线做起。', act: { do: 'road' } }, { label: '先看路线图', consequence: '打开软件。', act: { do: 'open' } }] };

function makeRichItem(overrides = {}, cards = [acceptCard]) {
  const now = new Date(2026, 11, 25, 14, 30).getTime();
  return {
    cards,
    f: { id: 'dev', name: '开发层', level: 2, template: 'build', tickets: [] },
    room: { id: 'req-1', text: '实现支付重试队列' },
    state: 'wait',
    summary: '模块 1 等待验收',
    steps: [
      { name: '写大纲', state: 'done' },
      { name: '模块 1 · 队列引擎', state: 'wait' },
    ],
    calls: [],
    data: {
      workingCount: 2,
      lanes: [
        { id: 'main', label: '主线', kind: 'main', status: 'wait', colorSlot: 0 },
        { id: 'module:0', label: '队列引擎', kind: 'module', provider: 'claude', model: 'sonnet', status: 'working', colorSlot: 1 },
        { id: 'search:codex', label: '指数退避最佳实践', kind: 'search', provider: 'codex', status: 'working', colorSlot: 2, canDrop: true, dropKey: 'ai:指数退避最佳实践' },
      ],
      stream: [
        {
          id: 'ev-2',
          at: now - 2000,
          lane: 'search:codex',
          kind: 'working',
          badge: '进行中',
          state: 'working',
          actor: { provider: 'codex', model: 'gpt-5' },
          title: '联网检索指数退避最佳实践',
          subtitle: 'Codex',
          detail: { action: '正在比对 4 篇工程文档', elapsedMs: 12000, tools: [{ label: '联网检索', count: 3 }] },
        },
        {
          id: 'ev-1',
          at: now - 15000,
          lane: 'module:0',
          kind: 'return',
          badge: '已推进',
          state: 'done',
          actor: { provider: 'claude', model: 'sonnet' },
          title: '完成队列引擎编写与自测',
          subtitle: 'Claude · sonnet',
          detail: {
            basis: '按大纲约定的幂等键规范实现',
            summary: '12 项单元测试全部通过',
            files: [{ path: 'src/queue/retry.js', added: 84, removed: 12 }],
            metrics: [{ label: '覆盖率', value: '94%', tone: 'ok' }],
            elapsedMs: 28000,
            tools: [{ label: '编辑', count: 2 }, { label: '运行命令', count: 1 }],
          },
        },
      ],
      ...overrides,
    },
  };
}

test('computeRailLayout calculates valid multi-lane tracks, branches, active nodes, and upward pending curves', () => {
  const layout = CollabStream.computeRailLayout({
    lanes: [
      { id: 'main', status: 'wait', colorSlot: 0 },
      { id: 'module:0', status: 'working', colorSlot: 1 },
      { id: 'module:1', status: 'done', colorSlot: 2 },
    ],
    pending: [
      { id: 'p1', lane: 'module:0' },
    ],
    events: [
      { id: 'e1', lane: 'module:0', state: 'working' },
      { id: 'e2', lane: 'module:1', state: 'done' },
      { id: 'e3', lane: 'main', state: 'done' },
    ],
    railWidth: 84,
    totalHeight: 320,
    nowY: 110,
    pendingY: { p1: 42 },
    eventY: { e1: 150, e2: 200, e3: 250 },
  });

  assert.equal(layout.tracks.length, 3);
  assert.ok(layout.tracks[0].x < layout.tracks[1].x && layout.tracks[1].x < layout.tracks[2].x);
  assert.ok(layout.tracks.every(t => t.x >= 10 && t.x <= 80));
  assert.equal(layout.pendingCurves.length, 1);
  assert.equal(layout.pendingCurves[0].lane, 'module:0');
  assert.equal(layout.pendingCurves[0].xStart, layout.tracks[1].x);
  assert.equal(layout.pendingCurves[0].yEnd, 42);
  assert.match(layout.pendingCurves[0].d, /^M [\d.]+ 110 L/);
  assert.equal(layout.branches.length, 2);
  assert.equal(layout.branches.find(b => b.id === 'module:0').live, true);
  assert.equal(layout.branches.find(b => b.id === 'module:1').live, false);
  assert.equal(layout.activeNodes.length, 1);
  assert.equal(layout.activeNodes[0].id, 'module:0');
  assert.equal(layout.eventDots.length, 3);

  // Narrow rail width stays inside bounds
  const narrow = CollabStream.computeRailLayout({
    lanes: Array.from({ length: 6 }, (_, i) => ({ id: i === 0 ? 'main' : 'l' + i, status: 'done', colorSlot: i })),
    pending: [{ id: 'p', lane: 'l5' }],
    events: [{ id: 'e', lane: 'l5', state: 'done' }],
    railWidth: 44,
    totalHeight: 200,
    nowY: 60,
    pendingY: { p: 24 },
    eventY: { e: 120 },
  });
  assert.ok(narrow.tracks.every(t => t.x >= 0 && t.x <= 44));
  assert.ok(narrow.pendingCurves[0].xEnd <= 44);
});

test('deriveStreamData gracefully derives lanes, pending, stream, and workingCount for legacy/offline fixtures', () => {
  const t = new Date(2026, 5, 1, 10, 0).getTime();
  const legacyItem = {
    f: { id: 'paper', name: '写作层', level: 3, template: 'writing', tickets: [] },
    room: { id: 'p1', text: '论文写作', need: { kind: 'paper-proof', words: '第 2 章等待确认证据' } },
    state: 'wait',
    summary: '第 2 章等待确认证据',
    steps: [
      { name: '起草第 1 章', state: 'done', took: 15000 },
      { name: '确认第 2 章证据', state: 'wait', live: { step: '等待核对引用', basis: '依据：已检查 3 条文献' } },
    ],
    calls: [{ provider: 'claude', model: 'sonnet', task: '核查第 2 章', startedAt: t + 10000 }],
    data: {
      history: [
        { provider: 'codex', name: '第 1 章 · 核查', queued: t, start: t, end: t + 8000, status: 'returned', actions: [{ name: 'read', at: t + 2000, count: 2 }] },
      ],
      review: {
        status: 'running',
        branches: [
          { name: '方法学', provider: 'codex', status: 'returned', count: 2 },
          { name: '可复现性', provider: 'antigravity', status: 'working' },
        ],
      },
    },
  };
  const d = CollabStream.deriveStreamData(legacyItem, a => a.provider || '');
  assert.ok(d.workingCount >= 1);
  assert.ok(d.lanes.some(l => l.id === 'main'));
  assert.ok(d.lanes.some(l => l.kind === 'review'));
  assert.deepEqual(d.pending, [], 'nothing is guessed: only the shared cards wait for the person');
  assert.ok(d.stream.length >= 4, 'fuses history, review branches, steps, and active calls');

  const quiet = CollabStream.deriveStreamData({
    f: { id: 'dev', name: '开发层' },
    room: { id: 'r2', done: true },
    state: 'done',
    steps: [],
    calls: [],
    data: { workingCount: 0, lanes: [{ id: 'main', label: '开发层', kind: 'main', status: 'done', colorSlot: 0 }], stream: [] },
  });
  assert.equal(quiet.pending.length, 0);
  assert.equal(quiet.stream.length, 0);
  assert.equal(quiet.workingCount, 0);
});

test('keyed in-place sync() preserves expanded review card, textarea draft, and SVG rail elements across live refreshes', () => {
  const env = createDom({ reducedMotion: false });
  const host = env.document.createElement('div');
  env.document.body.append(host);

  const view = env.window.CollabStream.mount(host, {
    who: a => a.provider || '',
    onPick: async () => 'done',
    notify: () => {},
  });

  const item1 = makeRichItem();
  view.sync(item1);
  env.flushRaf();

  const cardBefore = host.querySelector('.cs-pcard');
  const toggleBtn = cardBefore.querySelector('.cs-pcard-toggle');
  const existingEvRow = host.querySelector('.cs-ev[data-event-id="ev-1"]');
  const pendingCurveBefore = host.querySelector('.cs-rail-pending');
  assert.ok(cardBefore && toggleBtn && existingEvRow && pendingCurveBefore);
  assert.equal(existingEvRow.classList.contains('cs-ev-new'), false, 'initial render does not slide-spam');

  // Expand pending card and open send-back textarea with user draft
  toggleBtn.click();
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(cardBefore.classList.contains('is-open'), true);
  assert.equal(toggleBtn.textContent, '关闭');

  assert.equal(cardBefore.querySelector('.cs-pcard-title b').textContent, acceptCard.question);
  assert.equal(cardBefore.dataset.lane, 'module:0', 'the card hangs on its own module');
  cardBefore.querySelectorAll('.cs-choice')[1].click();
  const ta = cardBefore.querySelector('.cs-sendback-input');
  assert.equal(cardBefore.classList.contains('is-asking'), true);
  ta.focus();
  ta.value = '请补充边界条件测试';
  ta.dispatchEvent({ type: 'input', bubbles: true });

  // Live refresh arrives: other words on the card, and a brand new event ev-3 at the top
  const item2 = makeRichItem({
    stream: [
      {
        id: 'ev-3',
        at: Date.now(),
        lane: 'module:0',
        kind: 'tool',
        badge: '已推进',
        state: 'done',
        actor: { provider: 'claude', model: 'sonnet' },
        title: '新增回归校验',
        detail: { basis: '验证超时重入' },
      },
      ...item1.data.stream,
    ],
  }, [{ ...acceptCard, where: '开发层 · 又查过一遍' }]);
  view.sync(item2);
  env.flushRaf();

  assert.equal(host.querySelector('.cs-pcard'), cardBefore, 'pending card DOM element is reused in place');
  assert.equal(cardBefore.classList.contains('is-open'), true, 'expanded review card stays open');
  assert.equal(cardBefore.classList.contains('is-asking'), true, 'send-back box stays open');
  assert.equal(cardBefore.querySelector('.cs-sendback-input'), ta, 'textarea DOM node is untouched');
  assert.equal(ta.value, '请补充边界条件测试', 'user draft survives live refresh');
  assert.match(cardBefore.querySelector('.cs-pcard-sum').textContent, /又查过一遍/, 'words update in place');
  assert.equal(host.querySelector('.cs-ev[data-event-id="ev-1"]'), existingEvRow, 'existing event row reused in place');
  assert.equal(existingEvRow.classList.contains('cs-ev-new'), false, 'existing event row does not replay entrance');
  assert.equal(host.querySelector('.cs-ev[data-event-id="ev-3"]').classList.contains('cs-ev-new'), true, 'new event row plays slide-in entrance');
  assert.equal(host.querySelector('.cs-rail-pending'), pendingCurveBefore, 'SVG pending curve node is reused without animation reset');

  view.stop();
});

test('one click does it, a reason goes along, a refusal stays on the card, and 「先放下」 stops one lane', async () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const picks = [], dropped = [], notices = [];
  let answer = async () => 'done';
  const view = env.window.CollabStream.mount(host, {
    onPick: (...args) => { picks.push(args); return answer(); },
    onDrop: async (...args) => { dropped.push(args); },
    notify: m => notices.push(m),
  });
  const tick = () => new Promise(r => setImmediate(r));
  view.sync(makeRichItem());
  const card = host.querySelector('.cs-pcard'), choices = () => card.querySelectorAll('.cs-choice');
  card.querySelector('.cs-pcard-toggle').click();
  assert.equal(choices().length, 2);
  assert.match(choices()[0].textContent, /推荐/);

  // the recommended one: at once (the main process takes it only right after the click), once only, and busy meanwhile
  let settle;
  answer = () => new Promise(r => { settle = r; });
  choices()[0].click();
  assert.deepEqual(plainOf(picks), [[plainOf(acceptCard), 0, null]]);
  assert.ok(choices().every(b => b.disabled) && card.classList.contains('is-busy'));
  choices()[0].click();
  assert.equal(picks.length, 1);
  settle('done');
  await tick();
  assert.ok(choices().every(b => !b.disabled));

  // refused: the reason stays on the card
  answer = async () => { throw new Error("Error invoking remote method 'card:act': Error: 这件事已经变了"); };
  choices()[0].click();
  await tick();
  assert.equal(card.querySelector('.cs-sendback-err').textContent, '这件事已经变了');

  // sending back: a reason to tap, or their own words, never an empty one
  answer = async () => 'done';
  picks.length = 0;
  choices()[1].click();
  assert.equal(picks.length, 0, 'asks why first');
  const send = card.querySelector('.cs-sendback .cs-btn-warn'), own = card.querySelector('.cs-sendback-input');
  send.click();
  assert.match(card.querySelector('.cs-sendback-err').textContent, /写一句/);
  own.value = '断网时没有重试';
  own.dispatchEvent({ type: 'input', bubbles: true });
  own.dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true, bubbles: true });
  await tick();
  assert.deepEqual(picks.pop().slice(1), [1, '断网时没有重试']);
  assert.equal(card.classList.contains('is-asking'), false);
  choices()[1].click();
  assert.equal(own.value, '', 'a sent draft does not come back');
  card.querySelectorAll('.cs-reason')[0].click();
  await tick();
  assert.deepEqual(picks.pop().slice(1), [1, acceptCard.options[1].reasons[0]]);

  // the card is gone by the time it is refused: said in the capsule instead
  answer = async () => { throw new Error('读不到项目'); };
  choices()[0].click();
  view.sync(makeRichItem({}, []));
  await tick();
  assert.deepEqual(notices, ['读不到项目']);

  const drop = host.querySelector('.cs-ev-drop');
  assert.equal(drop.hidden, false);
  drop.click();
  await tick();
  assert.deepEqual(plainOf(dropped), [['req-1', 'ai:指数退避最佳实践']]);
  view.stop();
});

test('event row inline expansion toggles detail cleanly and survives sync()', () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const view = env.window.CollabStream.mount(host, {});
  const item = makeRichItem();
  view.sync(item);

  const row = host.querySelector('.cs-ev[data-event-id="ev-1"]');
  const btn = row.querySelector('.cs-ev-btn');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  btn.click();
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.equal(row.classList.contains('is-open'), true);
  assert.match(row.querySelector('.cs-ev-detail').textContent, /幂等键规范/);
  assert.match(row.querySelector('.cs-ev-detail').textContent, /编辑 × 2/);
  assert.match(row.querySelector('.cs-ev-detail').textContent, /28 秒/);

  // Re-sync keeps event expanded
  view.sync(makeRichItem());
  assert.equal(row.classList.contains('is-open'), true);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  view.stop();
});

test('Escape inside send-back input and expanded review card stops propagation without closing parent board', () => {
  const env = createDom({ reducedMotion: true });
  const boardFull = env.document.createElement('section');
  let boardClosed = false;
  boardFull.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.defaultPrevented) boardClosed = true;
  });
  const host = env.document.createElement('div');
  boardFull.append(host);
  env.document.body.append(boardFull);

  const view = env.window.CollabStream.mount(host, {});
  view.sync(makeRichItem());

  const card = host.querySelector('.cs-pcard');
  card.querySelector('.cs-pcard-toggle').click();
  card.querySelectorAll('.cs-choice')[1].click();
  const ta = card.querySelector('.cs-sendback-input');
  assert.equal(card.classList.contains('is-asking'), true);

  // First Escape closes send-back composer only
  const ev1 = ta.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(ev1.defaultPrevented, true);
  assert.equal(card.classList.contains('is-asking'), false);
  assert.equal(card.classList.contains('is-open'), true, 'review card remains expanded after closing composer');
  assert.equal(boardClosed, false, 'parent board did not close');

  // Second Escape collapses review card without closing board
  const ev2 = card.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(ev2.defaultPrevented, true);
  assert.equal(card.classList.contains('is-open'), false);
  assert.equal(boardClosed, false, 'parent board still did not close');

  // Third Escape (nothing open inside card) reaches parent board
  card.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(boardClosed, true, 'parent board closes once inline card is already collapsed');

  view.stop();
});

test('the board uses the cards of the home page and the island, answered the same way', () => {
  const app = read('renderer/app.js'), html = read('renderer/index.html');
  assert.ok(html.indexOf('src="collab-stream.js"') > 0 && html.indexOf('src="collab-stream.js"') < html.indexOf('src="swarm-figures.js"'));
  assert.match(app, /boardFull\?\.addEventListener\('keydown',\s*e => \{ if \(e\.key === 'Escape' && !e\.defaultPrevented\)/);
  const from = app.indexOf('  function teamCards('), to = app.indexOf('  async function loadTeam(');
  const make = new Function('projectsCache', 'state', 'district', 'heldWorks', 'decideHome', 'closeBoard',
    app.slice(from, to) + '\nreturn { teamCards, pickTeamCard };');
  const card = (id, request, project = 'city') => ({ id, request, project });
  const district = {
    here: [card('a', 'r1'), card('b', 'r2'), card('merged', 'r3'), card('ticket', null), card('money', null)],
    cards: [card('elsewhere', 'r1', 'other')],
    items: [{ id: 'a', floor: 'f1' }, { id: 'b', floor: 'f1' }, { id: 'merged', floor: 'f1', requests: ['r3', 'r1'] }, { id: 'ticket', floor: 'f1' }, { id: 'money' }],
  };
  let how = 'done', closed = 0;
  const { teamCards, pickTeamCard } = make([{ folder: '/p', cityId: 'city' }], { project: { folder: '/p' } }, district,
    () => [{ request: 'r2', name: '第二件' }], async () => how, () => { closed++; });
  assert.deepEqual(teamCards('f1', 'r1').map(c => c.id), ['a', 'merged', 'ticket']);
  assert.deepEqual(teamCards('f2', 'r9').map(c => c.id), []);
  assert.deepEqual(teamCards('f1', 'r2').map(c => c.id), ['b', 'ticket', 'held:r2']);
  assert.deepEqual(teamCards('f1', 'r2').at(-1).options[0].act, { do: 'go-on' });
  return pickTeamCard(roadCard, 0).then(() => { assert.equal(closed, 0); how = 'open'; return pickTeamCard(roadCard, 1); })
    .then(() => assert.equal(closed, 1, 'the page it opens is not left under the board'));
});

test('formatClock rejects epoch 0 and non-positive timestamps so undated events display —', () => {
  assert.equal(CollabStream.formatClock(0), '');
  assert.equal(CollabStream.formatClock(-1000), '');
  assert.equal(CollabStream.formatClock(null), '');
  assert.equal(CollabStream.formatClock(undefined), '');
  assert.match(CollabStream.formatClock(new Date(2026, 5, 1, 9, 5).getTime()), /^\d\d:\d\d$/);

  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const view = env.window.CollabStream.mount(host, {});
  view.sync(makeRichItem({
    stream: [{ id: 'ev-zero', at: 0, lane: 'main', kind: 'return', badge: '已推进', state: 'done', title: '无时间戳记录', detail: null }],
  }));
  assert.equal(host.querySelector('.cs-ev-time').textContent, '—');
  view.stop();
});

test('removing cardA above cardB does NOT move cardB in DOM or blur its textarea', () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const view = env.window.CollabStream.mount(host, {});

  const cardA = { ...roadCard, id: 'card-a' }, cardB = { ...acceptCard, id: 'card-b' };
  view.sync(makeRichItem({}, [cardA, cardB]));
  const pendingList = host.querySelector('.cs-pending-list');
  const cardBEl = host.querySelector('.cs-pcard[data-pending-id="card-b"]');
  cardBEl.querySelector('.cs-pcard-toggle').click();
  cardBEl.querySelectorAll('.cs-choice')[1].click();
  const ta = cardBEl.querySelector('.cs-sendback-input');
  ta.focus();
  ta.value = '继续输入中';
  ta.dispatchEvent({ type: 'input', bubbles: true });

  // Spy on insertBefore to guarantee cardBEl is never re-inserted/moved when cardA disappears above it
  const movedNodes = [];
  const origInsertBefore = pendingList.insertBefore.bind(pendingList);
  pendingList.insertBefore = (node, ref) => {
    movedNodes.push(node);
    return origInsertBefore(node, ref);
  };

  view.sync(makeRichItem({}, [cardB]));

  assert.equal(movedNodes.includes(cardBEl), false, 'cardB must not be moved by insertBefore when cardA disappears above it');
  assert.equal(host.querySelector('.cs-pcard[data-pending-id="card-b"]'), cardBEl);
  assert.equal(env.document.activeElement, ta, 'focused textarea keeps focus');
  assert.equal(ta.value, '继续输入中', 'draft text preserved');
  view.stop();
});
