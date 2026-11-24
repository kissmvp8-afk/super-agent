'use strict';
// T3 Code-inspired changes (2026-11-24): the first look around (discover.js), notifications (notify.js), folded activity (activity.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const discover = require('../src/discover');
const notify = require('../src/notify');
const activity = require('../src/renderer/activity');

// Paths as this platform joins them (backslashes on Windows).
const files = map => file => (path.normalize(file) in Object.fromEntries(Object.entries(map).map(([k, v]) => [path.normalize(k), v]))
  ? Promise.resolve(map[Object.keys(map).find(k => path.normalize(k) === path.normalize(file))]) : Promise.reject(new Error('ENOENT')));
const base = { env: {}, home: '/h', platform: 'linux', hasKeychainItem: async () => false };

test('a sign-in is found where the vendor keeps it, and only Claude and Codex can be told', async () => {
  assert.equal(await discover.signedIn('claude', { ...base, readFile: files({ '/h/.claude/.credentials.json': '{"claudeAiOauth":{"accessToken":"x"}}' }) }), true);
  assert.equal(await discover.signedIn('claude', { ...base, readFile: files({}) }), false);
  assert.equal(await discover.signedIn('claude', { ...base, platform: 'darwin', readFile: files({}), hasKeychainItem: async s => s === 'Claude Code-credentials' }), true);
  assert.equal(await discover.signedIn('codex', { ...base, readFile: files({ '/h/.codex/auth.json': '{"tokens":{"access_token":"t"}}' }) }), true);
  assert.equal(await discover.signedIn('codex', { ...base, env: { CODEX_HOME: '/c' }, readFile: files({ '/c/auth.json': '{"OPENAI_API_KEY":"k"}' }) }), true);
  assert.equal(await discover.signedIn('codex', { ...base, readFile: files({ '/h/.codex/auth.json': 'not json' }) }), false);
  assert.equal(await discover.signedIn('kimi', { ...base, readFile: files({}) }), null);
});

test('the first run takes every AI found; later runs only mark a found sign-in connected, never remove anything', () => {
  const found = [
    { id: 'claude', method: 'login', installed: true, signedIn: true },
    { id: 'codex', method: 'login', installed: true, signedIn: false },
    { id: 'kimi', method: 'login', installed: false, signedIn: null },
    { id: 'deepseek', method: 'apikey', installed: true, signedIn: true },
  ];
  const no = () => false;
  assert.deepEqual(discover.plan(found, { available: [], connected: no }), { available: ['claude', 'codex', 'deepseek'], connect: ['claude'] });
  assert.deepEqual(discover.plan(found, { available: ['codex', 'kimi'], connected: no }), { available: null, connect: [] });
  assert.deepEqual(discover.plan(found, { available: ['claude'], connected: id => id === 'claude' }), { available: null, connect: [] });
  assert.deepEqual(discover.plan([], { available: [], connected: no }), { available: null, connect: [] });
});

test('notifications say what needs the person, in plain words', () => {
  const modules = [{ index: 0, name: '登录页', state: 'done' }, { index: 1, name: '购物车', state: 'accepting' }];
  assert.deepEqual(notify.words({ kind: 'paused', action: 'wait_person' }, { title: '做个网店', modules }),
    { title: '做好一块，等你验收', body: '模块 2「购物车」做好了，点开验收。' });
  assert.equal(notify.words({ kind: 'paused', action: 'finished' }, { title: '做个网店', modules }).title, '全部做好了');
  assert.equal(notify.words({ kind: 'outline' }, { title: '做个网店' }).body, '「做个网店」的大纲写好了，等你过目。');
  assert.equal(notify.words({ kind: 'critique' }, { ai: 'Claude' }).title, 'Claude 挑完毛病了');
  assert.equal(notify.words({ kind: 'paused', action: 'stopped' }, {}), null);
});

test('a notification shows only when the person is not looking, once in a while, and its click opens the request', () => {
  const made = [];
  class Fake {
    static isSupported() { return true; }
    constructor(o) { this.o = o; this.handlers = {}; made.push(this); }
    on(name, fn) { this.handlers[name] = fn; }
    show() { this.shown = true; }
  }
  let focused = true, now = 0, opened = null;
  const n = new notify.Notifier({ Notification: Fake, focused: () => focused, open: r => { opened = r; }, now: () => now });
  assert.equal(n.tell('r1', { kind: 'outline' }, {}), false);
  focused = false;
  assert.equal(n.tell('r1', { kind: 'outline' }, {}), true);
  assert.equal(n.tell('r1', { kind: 'outline' }, {}), false);   // the same thing again right away
  now += notify.QUIET_MS;
  assert.equal(n.tell('r1', { kind: 'outline' }, {}), true);
  made[0].handlers.click();
  assert.equal(opened, 'r1');
});

test('the activity is folded into a line and the last steps, newest first', () => {
  const work = { modules: [
    { name: '登录页', state: 'done', steps: [
      { step_no: 1, kind: 'write', round: 1, provider: 'claude', outcome: 'ok', finished_at: 10, file_count: 3 },
      { step_no: 2, kind: 'review', round: 1, provider: 'codex', outcome: 'changes', finished_at: 20 },
      { step_no: 3, kind: 'write', round: 2, provider: 'claude', outcome: 'ok', finished_at: 30, file_count: 2 },
      { step_no: 4, kind: 'review', round: 2, provider: 'codex', outcome: 'ok', finished_at: 40 },
    ] },
    { name: '购物车', state: 'waiting', steps: [{ step_no: 5, kind: 'write', round: 1, provider: 'claude', outcome: null, finished_at: null }] },
  ] };
  const names = { claude: 'Claude', codex: 'ChatGPT' };
  const a = activity.summary(work, id => names[id]);
  assert.equal(a.headline, '到现在：写了 2 次 · 检查了 2 次 · 改了 5 个文件');
  assert.deepEqual(a.lines.map(l => l.text), ['ChatGPT 检查了「登录页」：通过', 'Claude 按意见改好了「登录页」，改了 2 个文件', 'ChatGPT 检查了「登录页」：有要改的地方，退回重写']);
  assert.equal(a.trouble, false);
  assert.equal(activity.summary({ modules: [{ name: 'x', steps: [] }] }), null);
  const bad = activity.summary({ modules: [{ name: '支付', state: 'failed', steps: [{ step_no: 1, kind: 'write', provider: 'claude', outcome: 'failed', finished_at: 1 }] }] }, () => 'Claude');
  assert.equal(bad.lines[0].text, 'Claude 在「支付」上没做成');
  assert.equal(bad.trouble, true);
});
