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

function makeRichItem(overrides = {}) {
  const now = new Date(2026, 11, 25, 14, 30).getTime();
  return {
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
      pending: [
        {
          id: 'accept:req-1:0',
          kind: 'accepting',
          scope: 'room',
          lane: 'module:0',
          at: now - 3000,
          actor: { provider: 'claude', model: 'sonnet' },
          title: '验收模块：队列引擎',
          summary: '已通过 3/3 自动检查，等待你确认改动',
          checking: { done: 2, total: 3, label: '核查中 2/3' },
          basis: {
            text: '新增死信队列与退避计时器，核心单测全部通过。',
            files: [
              { path: 'src/queue/retry.js', added: 84, removed: 12 },
              { path: 'test/retry.test.js', added: 42, removed: 0 },
            ],
            metrics: [{ label: '测试通过', value: '12 / 12', tone: 'ok' }],
            issues: [],
          },
          actions: {
            mode: 'approve-sendback',
            undoable: true,
            primary: { label: '通过', action: 'work-decide-all', payload: { request: 'req-1', module: 0 } },
            sendBack: { label: '退回并留言', placeholder: '写一句修改要求', required: true, action: 'work-decide', payload: { request: 'req-1', module: 0, criterion: null, passed: false } },
            openFallback: true,
          },
        },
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
      { id: 'p1', lane: 'module:0', checking: { done: 1, total: 2 } },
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
  assert.equal(layout.pendingCurves[0].checking, true);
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
  assert.ok(d.pending.length >= 2, 'derives both room.need and running review checking card');
  assert.ok(d.pending.some(p => p.checking && p.checking.done === 1 && p.checking.total === 2));
  assert.ok(d.stream.length >= 4, 'fuses history, review branches, steps, and active calls');

  // Explicit empty pending stays empty when no running review is overlaid
  const quiet = CollabStream.deriveStreamData({
    f: { id: 'dev', name: '开发层' },
    room: { id: 'r2', done: true },
    state: 'done',
    steps: [],
    calls: [],
    data: { workingCount: 0, lanes: [{ id: 'main', label: '开发层', kind: 'main', status: 'done', colorSlot: 0 }], pending: [], stream: [] },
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
    open: () => {},
    onAction: async () => {},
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

  const sendBackBtn = cardBefore.querySelectorAll('.cs-actions button').find(b => b.textContent.includes('退回'));
  sendBackBtn.click();
  const ta = cardBefore.querySelector('.cs-sendback-input');
  assert.equal(cardBefore.querySelector('.cs-sendback').hidden, false);
  ta.focus();
  ta.value = '请补充边界条件测试';
  ta.dispatchEvent({ type: 'input', bubbles: true });

  // Live refresh arrives: checking advances 2/3 -> 3/3 and a brand new event ev-3 arrives at top
  const item2 = makeRichItem({
    pending: [{
      ...item1.data.pending[0],
      checking: { done: 3, total: 3, label: '核查中 3/3' },
    }],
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
  });
  view.sync(item2);
  env.flushRaf();

  assert.equal(host.querySelector('.cs-pcard'), cardBefore, 'pending card DOM element is reused in place');
  assert.equal(cardBefore.classList.contains('is-open'), true, 'expanded review card stays open');
  assert.equal(cardBefore.querySelector('.cs-sendback').hidden, false, 'send-back box stays open');
  assert.equal(cardBefore.querySelector('.cs-sendback-input'), ta, 'textarea DOM node is untouched');
  assert.equal(ta.value, '请补充边界条件测试', 'user draft survives live refresh');
  assert.match(cardBefore.querySelector('.cs-checking-label').textContent, /3\/3/, 'checking progress updates in place');
  assert.equal(host.querySelector('.cs-ev[data-event-id="ev-1"]'), existingEvRow, 'existing event row reused in place');
  assert.equal(existingEvRow.classList.contains('cs-ev-new'), false, 'existing event row does not replay entrance');
  assert.equal(host.querySelector('.cs-ev[data-event-id="ev-3"]').classList.contains('cs-ev-new'), true, 'new event row plays slide-in entrance');
  assert.equal(host.querySelector('.cs-rail-pending'), pendingCurveBefore, 'SVG pending curve node is reused without animation reset');

  view.stop();
});

test('inline approve / send-back undo toast cancellation, flush-on-stop, error rollback, non-undoable dispatch, and drop-lane', async () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);

  const actions = [];
  const notices = [];
  let shouldFail = false;
  const view = env.window.CollabStream.mount(host, {
    who: a => a.provider || '',
    open: () => {},
    undoMs: 5000,
    onAction: async (action, payload, note) => {
      if (shouldFail) throw new Error('网络暂不可用');
      actions.push({ action, payload, note });
    },
    notify: msg => notices.push(msg),
  });

  const item = makeRichItem();
  view.sync(item);
  env.flushRaf();

  // 1. Click '通过' -> optimistic hide + undo toast, then click '撤销' -> restored & zero IPC
  const card = host.querySelector('.cs-pcard');
  card.querySelector('.cs-pcard-toggle').click();
  card.querySelector('.cs-btn-primary').click();
  assert.equal(host.querySelectorAll('.cs-pcard').length, 0, 'card optimistically hidden during undo window');
  assert.equal(host.querySelector('.cs-toast').hidden, false, 'undo toast shown');
  assert.equal(actions.length, 0, 'IPC not dispatched during undo window');

  host.querySelector('.cs-toast-undo').click();
  assert.equal(host.querySelectorAll('.cs-pcard').length, 1, 'card restored after undo');
  assert.equal(host.querySelector('.cs-toast').hidden, true, 'toast hidden after undo');
  assert.equal(actions.length, 0, 'undo cancelled commit completely');

  // 2. Send back with feedback -> undo restores draft comment AND re-opens composer
  const restoredCard = host.querySelector('.cs-pcard');
  const sbBtn = restoredCard.querySelectorAll('.cs-actions button').find(b => b.textContent.includes('退回'));
  sbBtn.click();
  const ta = restoredCard.querySelector('.cs-sendback-input');
  // Required validation blocks empty send-back
  restoredCard.querySelector('.cs-sendback .cs-btn-warn').click();
  assert.equal(restoredCard.querySelector('.cs-sendback-err').hidden, false, 'required note shows validation error');
  assert.equal(host.querySelector('.cs-toast').hidden, true);

  ta.value = '缺少对照实验';
  ta.dispatchEvent({ type: 'input', bubbles: true });
  restoredCard.querySelector('.cs-sendback .cs-btn-warn').click();
  assert.equal(host.querySelector('.cs-toast').hidden, false, 'send-back starts undo window');
  assert.equal(actions.length, 0);

  host.querySelector('.cs-toast-undo').click();
  const afterSbUndo = host.querySelector('.cs-pcard');
  assert.equal(afterSbUndo.querySelector('.cs-sendback').hidden, false, 'send-back composer reopened on undo');
  assert.equal(afterSbUndo.querySelector('.cs-sendback-input').value, '缺少对照实验', 'draft feedback restored on undo');

  // 3. Inline drop-lane uses dropKey ('ai:指数退避最佳实践')
  const dropBtn = host.querySelector('.cs-ev-drop');
  assert.ok(dropBtn && !dropBtn.hidden, 'drop-lane button rendered on working droppable lane');
  dropBtn.click();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(actions.pop())), { action: 'drop-lane', payload: { request: 'req-1', lane: 'ai:指数退避最佳实践' }, note: '' });

  // 4. Error rollback restores card and notifies user
  shouldFail = true;
  afterSbUndo.querySelector('.cs-btn-primary').click();
  await view.flush();
  assert.equal(host.querySelectorAll('.cs-pcard').length, 1, 'failed commit restores card');
  assert.deepEqual(notices, ['网络暂不可用']);
  shouldFail = false;

  // 5. stop() flushes active pending commit so approvals are never silently dropped
  host.querySelector('.cs-pcard .cs-btn-primary').click();
  assert.equal(actions.length, 0);
  await view.stop();
  assert.equal(actions.length, 1, 'stop() flushed pending commit');
  assert.equal(actions[0].action, 'work-decide-all');
  assert.deepEqual(JSON.parse(JSON.stringify(actions[0].payload)), { request: 'req-1', module: 0 });
});

test('non-undoable card dispatches immediately without undo toast', async () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const actions = [];
  const view = env.window.CollabStream.mount(host, {
    onAction: async (action, payload, note) => actions.push({ action, payload, note }),
  });

  const item = makeRichItem({
    pending: [{
      id: 'choice:1',
      kind: 'choose',
      scope: 'room',
      lane: 'main',
      title: '选择下一轮方向',
      summary: '两套方案已准备好',
      actions: {
        mode: 'choices',
        undoable: false,
        choices: [
          { label: '方案 A', detail: '更稳妥', recommended: true, action: 'research-choose', payload: { request: 'req-1', pick: 0 } },
          { label: '停止研究', action: 'research-end', payload: { request: 'req-1' } },
        ],
        openFallback: false,
      },
    }],
  });
  view.sync(item);
  host.querySelector('.cs-pcard-toggle').click();
  host.querySelector('.cs-choice.is-rec').click();
  assert.equal(host.querySelector('.cs-toast').hidden, true, 'non-undoable action does not fake undo toast');
  await Promise.resolve();
  assert.equal(actions.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(actions[0])), { action: 'research-choose', payload: { request: 'req-1', pick: 0 }, note: '' });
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
  card.querySelectorAll('.cs-actions button').find(b => b.textContent.includes('退回')).click();
  const ta = card.querySelector('.cs-sendback-input');
  assert.equal(card.querySelector('.cs-sendback').hidden, false);

  // First Escape closes send-back composer only
  const ev1 = ta.dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  assert.equal(ev1.defaultPrevented, true);
  assert.equal(card.querySelector('.cs-sendback').hidden, true);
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

test('app.js wires all 25 allowlisted actions, guards board Escape, and index.html loads collab-stream.js before swarm-figures.js', () => {
  const appSrc = read('renderer/app.js');
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('src="collab-stream.js"') > 0);
  assert.ok(html.indexOf('src="collab-stream.js"') < html.indexOf('src="swarm-figures.js"'));
  assert.match(appSrc, /boardFull\?\.addEventListener\('keydown',\s*e => \{ if \(e\.key === 'Escape' && !e\.defaultPrevented\)/);
  assert.match(appSrc, /onAction:\s*runCollabAction,\s*notify:\s*showToast/);
  for (const act of CollabStream.ALLOW_ACTIONS) {
    assert.ok(appSrc.includes("case '" + act + "':"), 'app.js runCollabAction handles ' + act);
  }
});

test('supports hybrid open-only + sendBack (outline/roadmap) and approve-sendback with both sendBack and secondary (ticket needsDetail)', async () => {
  const env = createDom({ reducedMotion: true });
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const actions = [];
  const opened = [];
  const view = env.window.CollabStream.mount(host, {
    open: id => opened.push(id),
    onAction: async (action, payload, note) => actions.push({ action, payload, note }),
    undoMs: 0,
  });

  view.sync(makeRichItem({
    pending: [
      {
        id: 'dev:ticket:t1',
        kind: 'ticket',
        scope: 'floor',
        lane: 'main',
        title: '来自「调研层」的递单',
        summary: '需要补充说明后再做',
        actions: {
          mode: 'approve-sendback',
          undoable: true,
          primary: null,
          secondary: { label: '不做', action: 'ticket-decide', payload: { floor: 'dev', ticket: 't1', approve: false } },
          sendBack: { label: '补充说明并同意', placeholder: '补一句…', required: true, action: 'ticket-decide', payload: { floor: 'dev', ticket: 't1', approve: true } },
          openFallback: true,
        },
      },
      {
        id: 'req-1:outline',
        kind: 'outline',
        scope: 'room',
        lane: 'main',
        title: '大纲写好了，等你确认开工',
        summary: '可在任务页批准开工，或直接退回改大纲',
        actions: {
          mode: 'open-only',
          undoable: false,
          primary: null,
          secondary: null,
          sendBack: { label: '退回改大纲', placeholder: '告诉规划 AI…', required: true, action: 'outline-revise', payload: { request: 'req-1' } },
          openFallback: true,
        },
      },
    ],
  }));

  const cards = host.querySelectorAll('.cs-pcard');
  assert.equal(cards.length, 2);

  // Ticket card exposes BOTH '补充说明并同意' AND '不做'
  cards[0].querySelector('.cs-pcard-toggle').click();
  const ticketBtns = cards[0].querySelectorAll('.cs-actions button').map(b => b.textContent);
  assert.ok(ticketBtns.includes('补充说明并同意'));
  assert.ok(ticketBtns.includes('不做'));
  cards[0].querySelectorAll('.cs-actions button').find(b => b.textContent === '不做').click();
  await Promise.resolve();
  assert.deepEqual(JSON.parse(JSON.stringify(actions.pop())), { action: 'ticket-decide', payload: { floor: 'dev', ticket: 't1', approve: false }, note: '' });

  // Outline hybrid card exposes BOTH '退回改大纲' AND '打开处理 ↗'
  cards[1].querySelector('.cs-pcard-toggle').click();
  const outlineBtns = cards[1].querySelectorAll('.cs-actions button').map(b => b.textContent);
  assert.ok(outlineBtns.includes('退回改大纲'));
  assert.ok(outlineBtns.includes('打开处理 ↗'));
  cards[1].querySelectorAll('.cs-actions button').find(b => b.textContent === '打开处理 ↗').click();
  assert.deepEqual(opened, ['req-1']);

  view.stop();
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

  const cardA = {
    id: 'card-a', kind: 'decision', scope: 'room', lane: 'main', title: '顶部卡片 A', summary: '待确认',
    actions: { mode: 'open-only', undoable: false, openFallback: true },
  };
  const cardB = {
    id: 'card-b', kind: 'accepting', scope: 'room', lane: 'module:0', title: '下方卡片 B', summary: '正在写退回意见',
    actions: {
      mode: 'approve-sendback', undoable: true,
      primary: { label: '通过', action: 'work-decide-all', payload: { request: 'req-1', module: 0 } },
      sendBack: { label: '退回并留言', placeholder: '写意见…', required: true, action: 'work-decide', payload: { request: 'req-1', module: 0, criterion: null, passed: false } },
      openFallback: true,
    },
  };

  view.sync(makeRichItem({ pending: [cardA, cardB] }));
  const pendingList = host.querySelector('.cs-pending-list');
  const cardBEl = host.querySelector('.cs-pcard[data-pending-id="card-b"]');
  cardBEl.querySelector('.cs-pcard-toggle').click();
  cardBEl.querySelectorAll('.cs-actions button').find(b => b.textContent.includes('退回')).click();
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

  view.sync(makeRichItem({ pending: [cardB] }));

  assert.equal(movedNodes.includes(cardBEl), false, 'cardB must not be moved by insertBefore when cardA disappears above it');
  assert.equal(host.querySelector('.cs-pcard[data-pending-id="card-b"]'), cardBEl);
  assert.equal(env.document.activeElement, ta, 'focused textarea keeps focus');
  assert.equal(ta.value, '继续输入中', 'draft text preserved');
  view.stop();
});

test('app.js runCollabAction work-decide resolves 1-based pending criterion via api.workState when criterion is null/0', async () => {
  const appSrc = read('renderer/app.js');
  const start = appSrc.indexOf('async function runCollabAction(');
  const end = appSrc.indexOf('async function loadTeam(', start);
  assert.ok(start > 0 && end > start);
  const fnSrc = appSrc.slice(start, end);

  const decideCalls = [];
  let modules = [{
    index: 0,
    criteria: [
      { index: 1, result: 'pass' },
      { index: 2, result: 'pending' },
    ],
  }];
  const api = {
    workState: async () => ({ modules }),
    decide: async (req, mod, crit, passed, reason) => { decideCalls.push({ req, mod, crit, passed, reason }); },
  };
  const runCollabAction = new Function('api', 'plainError', 'loadTeam', 'loadFloors', 'showToast', 'closeBoard', 'openById',
    fnSrc + '\nreturn runCollabAction;')(api, e => e.message, async () => {}, async () => {}, () => {}, () => {}, () => {});

  // Resolves criterion 2 (skipping already-passed criterion 1) when criterion is null or 0
  await runCollabAction('work-decide', { request: 'req-1', module: 0, criterion: null, passed: false }, '请补单元测试');
  assert.deepEqual(decideCalls.pop(), { req: 'req-1', mod: 0, crit: 2, passed: false, reason: '请补单元测试' });

  await runCollabAction('work-decide', { request: 'req-1', module: 0, criterion: 0, passed: false }, '还是不行');
  assert.deepEqual(decideCalls.pop(), { req: 'req-1', mod: 0, crit: 2, passed: false, reason: '还是不行' });

  // Uses explicit valid 1-based criterion directly
  await runCollabAction('work-decide', { request: 'req-1', module: 0, criterion: 3, passed: true }, '');
  assert.deepEqual(decideCalls.pop(), { req: 'req-1', mod: 0, crit: 3, passed: true, reason: null });

  // Rejects cleanly when no pending criterion remains
  modules = [{ index: 0, criteria: [{ index: 1, result: 'pass' }] }];
  await assert.rejects(
    () => runCollabAction('work-decide', { request: 'req-1', module: 0, criterion: null, passed: false }, '重试'),
    /这一条现在不需要你验收/,
  );
});


