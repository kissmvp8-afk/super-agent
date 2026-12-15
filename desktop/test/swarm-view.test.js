'use strict';
// Swarm 可视化测试（swarm-view.js、floor-steps.js、neighborhood.js、slash-commands.js、renderer/floor-steps.js、mobile/phone-room.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Usage } = require('../src/usage');
const { swarmView, badgeText, formatTokens, formatCost, aiLabel } = require('../src/swarm-view');
const { floorSteps } = require('../src/floor-steps');
const { buildingBrief } = require('../src/neighborhood');
const slash = require('../src/slash-commands');
const phoneRoom = require('../src/mobile/phone-room');
const FloorSteps = require('../src/renderer/floor-steps');

test('swarmView returns null when /swarm is not set or < 2', () => {
  assert.equal(swarmView({ template: 'build', swarm: null }), null);
  assert.equal(swarmView({ template: 'build', swarm: 1 }), null);
});

test('provider names align with drive-words.js and never expose raw antigravity', () => {
  assert.equal(aiLabel('antigravity'), 'Gemini');
  assert.equal(aiLabel('gemini'), 'Gemini');
  assert.equal(aiLabel('codex'), 'ChatGPT');
  assert.equal(aiLabel('claude'), 'Claude');
  assert.equal(aiLabel('glm'), '智谱');
  assert.equal(aiLabel('deepseek'), 'DeepSeek');
  assert.equal(aiLabel('kimi'), 'Kimi');
  assert.equal(aiLabel('minimax'), 'MiniMax');
  assert.equal(aiLabel('grok'), 'Grok');

  const cost = formatCost({
    runs: 2, tokens: 12000,
    quotas: [{ provider: 'antigravity', label: '日额度', used: 5, left: 80 }],
  });
  assert.match(cost.short, /Gemini 日额度/);
  assert.doesNotMatch(cost.detail, /antigravity/i);
});

test('build: shows armed before work, live concurrent lanes with model/effort/difficulty/reason/marks, and throttled idle slots', () => {
  const armed = swarmView({ template: 'build', swarm: 4, maxParallel: 2, view: { stage: 'outline', done: 0, total: 5 } });
  assert.equal(armed.status, 'armed');
  assert.equal(armed.limit, 2);
  assert.match(armed.capReason, /2 路/);
  assert.match(armed.summary, /2 路待命/);

  const active = swarmView({
    template: 'build', swarm: 3, running: true,
    view: { stage: 'working', done: 1, total: 5 },
    workerSteps: [
      { name: '登录接口', module: 1, provider: 'claude', kind: 'write', model: 'opus', level: 'hard', effort: 'high', reason: '核心模块·重度难度', escalated: true },
      { name: '权限校验', module: 2, provider: 'codex', kind: 'review', model: 'gpt-6.2-sol', level: 'normal', effort: 'xhigh', reason: 'Claude 并发已满，分散至 ChatGPT', spread: true },
    ],
  });
  assert.equal(active.status, 'active');
  assert.equal(active.active, 2);
  assert.equal(active.limit, 3);
  assert.equal(active.scope, '开发多模块');
  assert.equal(active.lanes.length, 3);   // 2 active + 1 idle slot
  assert.equal(active.lanes[0].label, '登录接口');
  assert.equal(active.lanes[0].detail, '写代码 · Claude');
  assert.equal(active.lanes[0].modelLabel, 'Opus');
  assert.equal(active.lanes[0].effort, '高');
  assert.equal(active.lanes[0].difficulty, '重');
  assert.equal(active.lanes[0].reason, '核心模块·重度难度');
  assert.equal(active.lanes[0].escalated, true);
  assert.equal(active.lanes[1].detail, '复核 · ChatGPT');
  assert.equal(active.lanes[1].modelLabel, 'Sol');
  assert.equal(active.lanes[1].effort, '极高');
  assert.equal(active.lanes[1].difficulty, '常规');
  assert.equal(active.lanes[1].spread, true);
  assert.equal(active.lanes[2].state, 'todo');
  assert.equal(active.lanes[2].detail, '等待依赖就绪');
  assert.equal(badgeText(active), '蜂群 2/3路');

  const held = swarmView({
    template: 'build', swarm: 3, running: true,
    view: { stage: 'working', done: 1, total: 5 },
    throttled: ['antigravity'],
    workerSteps: [
      { name: '缓存层', module: 1, provider: 'antigravity', kind: 'write', model: 'gemini-4-neon-high', level: 'light' },
    ],
  });
  assert.equal(held.lanes[0].detail, '写代码 · Gemini');
  assert.equal(held.lanes[0].modelLabel, 'Neon');
  assert.equal(held.lanes[0].difficulty, '轻');
  assert.equal(held.lanes[0].effort, '高');
  assert.equal(held.lanes[1].detail, '额度限流排队');
  assert.equal(held.adjustments[0].kind, 'quota');
  assert.match(held.adjustments[0].text, /Gemini/);
  assert.doesNotMatch(held.adjustments[0].text, /antigravity/i);

  const done = swarmView({ template: 'build', swarm: 3, view: { stage: 'applied', done: 5, total: 5 } });
  assert.equal(done.status, 'done');
  assert.equal(badgeText(done), '蜂群完成');
});

test('writing: shows per-chapter lanes with runInfo/relayed metadata and marks single-doc as unsupported', () => {
  const paper = swarmView({
    template: 'writing', swarm: 4, maxParallel: 3, running: true,
    document: {
      status: 'running',
      paper: {
        index: 1,
        active: [1, 2],
        sections: [
          { title: '引言', body: 'ok', reviewer: 'codex', proofIdentity: 'p1' },
          { title: '方法', body: '', runInfo: { provider: 'claude', model: 'opus', level: 'hard', effort: 'high', difficulty: 'hard', reason: '核心方法章·重度难度', phase: 'draft' } },
          { title: '实验', body: 'draft', runInfo: { provider: 'antigravity', model: 'gemini-4-neon-high', difficulty: 'normal', phase: 'review' }, relayed: { from: 'claude', to: 'antigravity' } },
          { title: '结论', body: '' },
        ],
      },
    },
  });
  assert.equal(paper.status, 'active');
  assert.equal(paper.limit, 3);
  assert.equal(paper.active, 2);
  assert.equal(paper.done, 1);
  assert.equal(paper.total, 4);
  assert.deepEqual(paper.lanes.map(l => [l.label, l.state, l.detail]), [
    ['引言', 'done', '已定稿'],
    ['方法', 'doing', '起草中 · Claude'],
    ['实验', 'doing', '核稿中 · Gemini'],
    ['结论', 'todo', '等前章汇总'],
  ]);
  assert.equal(paper.lanes[1].modelLabel, 'Opus');
  assert.equal(paper.lanes[1].difficulty, '重');
  assert.equal(paper.lanes[1].effort, '高');
  assert.equal(paper.lanes[1].reason, '核心方法章·重度难度');
  assert.equal(paper.lanes[2].modelLabel, 'Neon');
  assert.equal(paper.lanes[2].spread, true);
  assert.match(paper.lanes[2].reason, /Claude 接力至 Gemini/);

  const single = swarmView({ template: 'writing', swarm: 3, document: { status: 'running', step: 'draft' } });
  assert.equal(single.status, 'unsupported');
  assert.equal(single.limit, 1);
  assert.match(single.summary, /单篇文稿/);
});

test('research: shows multi-seed lanes, fork candidate real-time step/provider/model, and paid-machine unsupported notice', () => {
  const seeds = swarmView({
    template: 'research', swarm: 4, running: true,
    machine: { kind: 'ssh', platform: 'linux', slots: [{ id: 's0' }, { id: 's1' }] },
    research: {
      confirmed: true, status: 'running',
      rounds: [{
        n: 2, step: 'run',
        run: {
          batch: [
            { seed: 42, data: { metrics: { acc: 0.9 } } },
            { seed: 7, job: { id: 'j1' } },
            { seed: 13, job: { id: 'j2' } },
            { seed: 99 },
          ],
        },
      }],
    },
  });
  assert.equal(seeds.status, 'active');
  assert.equal(seeds.scope, '多种子复现');
  assert.equal(seeds.limit, 2);
  assert.equal(seeds.active, 2);
  assert.equal(seeds.done, 1);
  assert.match(seeds.capReason, /2 个槽位/);
  assert.deepEqual(seeds.lanes.map(l => [l.label, l.state, l.detail]), [
    ['种子 42', 'done', '已完成'],
    ['种子 7', 'doing', '训练中'],
    ['种子 13', 'doing', '训练中'],
    ['种子 99', 'todo', '排队中'],
  ]);

  const fork = swarmView({
    template: 'research', swarm: 3, running: true,
    machine: { kind: 'local', slots: [{ id: 's0' }] },
    research: {
      confirmed: true, status: 'running',
      rounds: [{
        n: 2, step: 'fork',
        fork: {
          children: [
            { id: 'c0', title: '方案甲', done: true, passed: true, met: 2, total: 2 },
            { id: 'c1', title: '方案乙', step: 'change', provider: 'codex', model: 'gpt-6.3-astra', level: 'hard', effort: 'high', difficulty: 'hard', reason: '算法重构分支' },
            { id: 'c2', title: '方案丙', failed: '出错' },
            { id: 'c3', title: '方案丁' },
          ],
        },
      }],
    },
  });
  assert.equal(fork.status, 'active');
  assert.equal(fork.scope, '多方案分叉');
  assert.equal(fork.active, 2);
  assert.equal(fork.done, 1);
  assert.match(fork.capReason, /单槽训练机/);
  assert.deepEqual(fork.lanes.map(l => [l.label, l.state, l.detail]), [
    ['方案甲', 'done', '全部达标'],
    ['方案乙', 'doing', '改配置 · ChatGPT'],
    ['方案丙', 'stuck', '未完成'],
    ['方案丁', 'doing', '方案试验中'],
  ]);
  assert.equal(fork.lanes[1].modelLabel, 'Astra');
  assert.equal(fork.lanes[1].effort, '高');
  assert.equal(fork.lanes[1].difficulty, '重');
  assert.equal(fork.lanes[1].reason, '算法重构分支');

  const paid = swarmView({
    template: 'research', swarm: 3,
    machine: { kind: 'ssh', paid: true, platform: 'autodl' },
    research: { confirmed: true, status: 'running', rounds: [{ n: 1, step: 'run' }] },
  });
  assert.equal(paid.status, 'unsupported');
  assert.match(paid.summary, /计费训练机/);
});

test('survey and ops honestly explain that /swarm does not parallelize those floors', () => {
  const s = swarmView({ template: 'survey', swarm: 3 });
  assert.equal(s.status, 'unsupported');
  assert.equal(s.scope, '调研层');
  assert.match(s.summary, /开发多模块/);
});

test('floorSteps and buildingBrief propagate adjustments/throttled, and phone-room shows avatar badge without duplicate cost', () => {
  const steps = floorSteps({
    template: 'build',
    maxParallel: 2,
    adjustments: [{ kind: 'budget', text: '月度预算已达 85%，自动缩容' }],
    rooms: [{
      id: 'b1', text: '做登录', swarm: 4, running: true,
      view: { stage: 'working', done: 1, total: 4 },
      workerSteps: [
        { name: '表单', module: 1, provider: 'claude', kind: 'write', model: 'haiku', level: 'light' },
        { name: '接口', module: 2, provider: 'codex', kind: 'write', model: 'gpt-6.2-sol', level: 'normal' },
      ],
    }],
  });
  assert.equal(steps.swarm, 4);
  assert.equal(steps.swarmView.status, 'active');
  assert.equal(steps.swarmView.active, 2);
  assert.equal(steps.swarmView.limit, 2);
  assert.equal(steps.swarmView.adjustments[0].kind, 'budget');

  const brief = buildingBrief({
    floors: [{ id: 'f1', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['b1'], ready: true }],
    views: [{
      id: 'b1', text: '做登录', stage: 'working', words: '做了 1 / 4 个模块', done: 1, total: 4, swarm: 3,
      swarmUsage: {
        runs: 5, tokens: 128000, input: 98000, output: 30000, counted: 5, ms: 180000,
        quotas: [{ provider: 'claude', label: '5小时额度', used: 6, left: 72 }],
      },
      workerSteps: [
        { name: '表单', module: 1, provider: 'claude', kind: 'write' },
        { name: '接口', module: 2, provider: 'codex', kind: 'review' },
      ],
    }],
    throttled: [{ provider: 'claude', left: 18 }],
    adjustments: [{ kind: 'fallback', text: '已将部分模块分流至 ChatGPT' }],
    running: () => true,
  });
  const floor = brief.floors[0];
  assert.equal(floor.swarm.status, 'active');
  assert.equal(floor.swarm.active, 2);
  assert.equal(floor.swarm.limit, 3);
  assert.equal(floor.swarm.request, 'b1');
  assert.equal(floor.swarm.cost.tokens, 128000);
  assert.match(floor.swarm.cost.short, /13 万 token/);
  assert.match(floor.swarm.cost.short, /Claude 5小时额度 -6%（剩 72%）/);
  assert.equal(floor.swarm.adjustments.length, 2);
  assert.equal(floor.steps.swarmView.adjustments.length, 2);

  const faces = phoneRoom.facesHtml(brief.floors, null);
  assert.match(faces, /has-swarm s-active/);
  assert.match(faces, /room-face-swarm[^>]*>2\/3</);

  const html = phoneRoom.sceneHtml(brief.floors, null);
  assert.match(html, /m-swarm-tag s-active/);
  assert.match(html, /蜂群 2\/3路/);
  assert.doesNotMatch(html, /m-swarm-cost/, 'cost is rendered once inside FloorSteps, not duplicated in .sfloor');
  const peek = phoneRoom.scenePeek(brief.floors, null);
  assert.match(peek, /蜂群 2 路并行/);

  // sceneStructKey stays identical when only tokens/summary change
  const key1 = phoneRoom.sceneStructKey(brief.floors, null);
  const updatedFloors = structuredClone(brief.floors);
  updatedFloors[0].swarm.cost.tokens = 200000;
  updatedFloors[0].swarm.summary = '2 / 3 路并行中（已完成 2/4 个模块）';
  assert.equal(phoneRoom.sceneStructKey(updatedFloors, null), key1);
  assert.notEqual(phoneRoom.sceneStructKey(updatedFloors, 'f1'), key1);
});

test('/swarm progressive picker offers off and second-level ON_HAND for in-place adjustment', () => {
  const lvl1 = slash.next('swarm', '');
  assert.equal(lvl1.items.find(x => x.on).value, String(slash.SWARM_DEFAULT));
  const off = lvl1.items.find(x => x.value === 'off');
  assert.ok(off, 'first level includes off option');
  assert.equal(off.title, '关闭并行');
  assert.equal(off.send, true);

  const lvl2 = slash.next('swarm', '4 ');
  assert.equal(lvl2.items.length, 1);
  assert.equal(lvl2.items[0].title, '就管手上那条');
  assert.equal(lvl2.items[0].send, true);

  assert.equal(slash.next('swarm', '4 把论文写完'), null, 'typing a task closes options');
  assert.equal(slash.next('swarm', 'off '), null, 'no second level after off');
});

test('renderer/floor-steps.js renders tags, marks, adjustments, expandable lane footnote, and swarm-set controls', () => {
  // Minimal DOM stub to exercise FloorSteps.mount without a browser
  function makeEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      hidden: false,
      disabled: false,
      title: '',
      tabIndex: undefined,
      dataset: {},
      children: [],
      attrs: {},
      listeners: {},
      parentElement: null,
      isConnected: true,
      _text: '',
      classList: {
        add(...cs) { el.className = [...new Set([...el.className.split(/\s+/).filter(Boolean), ...cs])].join(' '); },
        remove(...cs) { el.className = el.className.split(/\s+/).filter(c => c && !cs.includes(c)).join(' '); },
        toggle(c, on) { if (on) this.add(c); else this.remove(c); },
        contains(c) { return el.className.split(/\s+/).includes(c); },
      },
      setAttribute(k, v) { el.attrs[k] = String(v); },
      getAttribute(k) { return el.attrs[k]; },
      removeAttribute(k) { delete el.attrs[k]; },
      addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
      dispatchEvent(ev) {
        let cur = el;
        let stopped = false;
        ev.stopPropagation = () => { stopped = true; };
        ev.preventDefault = () => { ev.defaultPrevented = true; };
        while (cur) {
          for (const fn of cur.listeners[ev.type] || []) fn(ev);
          if (stopped || !ev.bubbles) break;
          cur = cur.parentElement;
        }
        return !ev.defaultPrevented;
      },
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === 'string') { el._text += n; continue; }
          if (n && n.nodeType === 3) { el._text += n.textContent; continue; }
          n.parentElement = el;
          el.children.push(n);
        }
      },
      replaceChildren(...nodes) { el.children = []; el._text = ''; el.append(...nodes); },
      get lastElementChild() { return el.children[el.children.length - 1] || null; },
      remove() {
        if (!el.parentElement) return;
        el.parentElement.children = el.parentElement.children.filter(c => c !== el);
        el.parentElement = null;
      },
      get textContent() { return el._text + el.children.map(c => c.textContent).join(''); },
      set textContent(v) { el.children = []; el._text = String(v ?? ''); },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const out = [];
        const walk = node => {
          for (const c of node.children) {
            if (cls ? c.classList.contains(cls) : c.tagName === sel.toUpperCase()) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  }
  const prevDoc = global.document;
  const prevCE = global.CustomEvent;
  global.document = {
    createElement: tag => makeEl(tag),
    createElementNS: (_ns, tag) => makeEl(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  };
  global.CustomEvent = class CustomEvent {
    constructor(type, opts = {}) {
      this.type = type;
      this.detail = opts.detail;
      this.bubbles = Boolean(opts.bubbles);
      this.cancelable = Boolean(opts.cancelable);
      this.defaultPrevented = false;
    }
  };
  try {
    assert.equal(FloorSteps.laneTagText({ difficulty: '重', modelLabel: 'Opus', effort: '高' }), '重·Opus 高');
    assert.equal(FloorSteps.laneTagText({ difficulty: '轻', modelLabel: 'Haiku' }), '轻·Haiku');

    const host = makeEl('div');
    const events = [];
    host.addEventListener('floor-steps:swarm-set', e => events.push(e.detail));
    const view = FloorSteps.mount(host);
    view.update({
      request: 'req-42',
      title: '开发多模块',
      lead: '正在写代码。',
      steps: [{ name: '写代码', state: 'doing' }],
      swarmView: {
        asked: 3, limit: 3, active: 2, status: 'active', scope: '开发多模块',
        summary: '2 / 3 路并行中',
        adjustments: [
          { kind: 'quota', text: 'Claude 额度剩 14%，已缩容' },
          { kind: 'cap', text: '项目上限 3 路' },
        ],
        lanes: [
          { label: '核心引擎', state: 'doing', detail: '写代码 · Claude', model: 'opus', modelLabel: 'Opus', effort: '高', difficulty: '重', reason: '核心模块·重度难度', escalated: true },
          { label: '文档整理', state: 'doing', detail: '写代码 · ChatGPT', model: 'gpt-6-luna', modelLabel: 'Luna', difficulty: '轻', spread: true },
        ],
      },
    }, 'p:f1');

    // Adjustments rendered
    const adjs = host.querySelectorAll('.fs-swarm-adj');
    assert.equal(adjs.length, 2);
    assert.ok(adjs[0].classList.contains('k-quota'));
    assert.ok(adjs[1].classList.contains('k-cap'));

    // Lane tags & marks
    const tags = host.querySelectorAll('.fs-lane-tag');
    assert.deepEqual(tags.map(t => t.textContent), ['重·Opus 高', '轻·Luna']);
    assert.equal(host.querySelectorAll('.fs-lane-mark').length, 2);

    // Click first lane -> expands .fs-lane-note
    assert.equal(host.querySelector('.fs-lane-note'), null);
    host.querySelectorAll('.fs-lane')[0].dispatchEvent({ type: 'click', bubbles: true });
    const note = host.querySelector('.fs-lane-note');
    assert.ok(note, 'clicking lane expands ivory footnote');
    assert.match(note.textContent, /Opus/);
    assert.match(note.textContent, /核心模块·重度难度/);

    // Click again -> collapses
    host.querySelectorAll('.fs-lane')[0].dispatchEvent({ type: 'click', bubbles: true });
    assert.equal(host.querySelector('.fs-lane-note'), null);

    // Swarm controls emit floor-steps:swarm-set
    const btns = host.querySelectorAll('.fs-swarm-btn');
    assert.equal(btns.length, 3); // −, +, 单路
    btns[0].dispatchEvent({ type: 'click', bubbles: true });
    btns[1].dispatchEvent({ type: 'click', bubbles: true });
    btns[2].dispatchEvent({ type: 'click', bubbles: true });
    assert.deepEqual(events, [
      { request: 'req-42', n: 2 },
      { request: 'req-42', n: 4 },
      { request: 'req-42', n: 0 },
    ]);

    // Done status hides controls
    view.update({
      request: 'req-42',
      title: '开发多模块',
      lead: '全部做完了。',
      steps: [{ name: '写代码', state: 'done' }],
      swarmView: { asked: 3, limit: 3, active: 0, status: 'done', scope: '开发多模块', summary: '已完成', lanes: [] },
    }, 'p:f1');
    assert.equal(host.querySelector('.fs-swarm-ctrl'), null);
  } finally {
    global.document = prevDoc;
    global.CustomEvent = prevCE;
  }
});

test('Usage.forRequest aggregates direct runs and research fork branches, and formatCost flags low quota', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-usage-'));
  const u = new Usage(path.join(dir, 'usage.json'));
  u.record('claude', 'sonnet', 'write', 40000, true, null, { tokens: { input: 30000, output: 12000 }, request: 'req-1' });
  u.record('codex', 'astra', 'review', 20000, true, null, { tokens: { total: 18000 }, request: 'req-1-r2c0' });
  u.record('claude', 'sonnet', 'write', 15000, true, null, { tokens: { total: 9000 }, request: 'other-req' });

  const agg = u.forRequest('req-1');
  assert.equal(agg.runs, 2);
  assert.equal(agg.tokens, 60000);
  assert.equal(agg.input, 30000);
  assert.equal(agg.output, 12000);
  assert.equal(agg.byProvider.claude.tokens, 42000);
  assert.equal(agg.byProvider.codex.tokens, 18000);

  assert.equal(formatTokens(4200), '4200 token');
  assert.equal(formatTokens(60000), '6.0 万 token');

  const lowCost = formatCost({
    ...agg,
    quotas: [{ provider: 'claude', label: '5小时额度', used: 14, left: 15 }],
  });
  assert.match(lowCost.short, /6\.0 万 token/);
  assert.equal(lowCost.items.find(i => i.kind === 'quota').low, true);

  const runsOnly = formatCost({ runs: 3, tokens: 0, ms: 120000, quotas: [] });
  assert.equal(runsOnly.short, '已调用 3 次');
  assert.match(runsOnly.detail, /约 2 分钟/);
});
