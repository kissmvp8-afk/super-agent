'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const permitActions = require('../src/permit-actions');
const roleActions = require('../src/role-actions');
const githubActions = require('../src/github-actions');
const previewActions = require('../src/preview-actions');

test('modular-actions: permit-actions registers expected channels and revokes running work cleanly', async () => {
  const handlers = new Map();
  const stopped = [];
  const view = { permits: [], rules: [{ id: 'rule-1', words: '放进项目' }], lifts: [] };

  permitActions.register({
    handle: (ch, fn) => handlers.set(ch, fn),
    permits: {
      revoke: id => (id === 'p1' ? { kind: 'request', request: 'req-1' } : null),
      revokeRule: () => {},
      list: () => view,
      widen: id => { view.widened = id; },
      lift: () => {},
      unlift: () => {},
    },
    permitsView: () => view,
    worker: {
      current: () => [{ request: 'req-1', folder: '/tmp/proj' }],
      stop: async req => { stopped.push(req); },
      wake: () => {},
    },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    getWindow: () => null,
    liveQuota: { low: () => null },
  });

  for (const ch of ['permits:list', 'permits:revoke', 'permits:revoke-rule', 'permits:widen-rule', 'throttle:lift', 'throttle:restore']) {
    assert.ok(handlers.has(ch), 'missing handler: ' + ch);
  }
  await handlers.get('permits:revoke')('p1');
  assert.deepEqual(stopped, ['req-1']);
  await handlers.get('permits:widen-rule')('rule-1');
  assert.equal(view.widened, 'rule-1');
});

test('modular-actions: role-actions, github-actions, and preview-actions register all domain channels and enforce validation', async () => {
  const handlers = new Map();
  const registerHandle = (ch, fn) => {
    assert.ok(!handlers.has(ch), 'duplicate channel: ' + ch);
    handlers.set(ch, fn);
  };

  roleActions.register({
    handle: registerHandle,
    app: { getPath: () => '/tmp' },
    dialog: {},
    shell: { openExternal: async () => {} },
    getWindow: () => null,
    settings: { setCritics: () => {}, setPlanRole: () => {} },
    habitStore: { keep: () => {}, dismiss: () => {}, removeRule: () => {} },
    roleStore: { get: () => null, list: () => [], save: () => ({ id: 'r-0000000000000001', steps: [] }) },
    localLibrary: {},
    catalog: {},
    roleDrafts: new Map(),
    shareDrafts: new Map(),
    appState: () => ({ ok: true }),
    planningRole: () => null,
    roleProvider: () => 'claude',
    requireBackend: () => ({}),
    backendCall: async () => null,
    saveAccepted: async () => {},
    runAI: async () => ({ tail: '' }),
    secretOf: () => null,
    agents: () => [],
    critic: () => null,
    ready: () => false,
    resolveProgram: async () => null,
  });

  githubActions.register({
    handle: registerHandle,
    app: { getPath: () => '/tmp' },
    dialog: {},
    shell: { openExternal: async () => {} },
    getWindow: () => null,
    settings: { githubRepo: false, setGithubRepo: () => {}, setProject: () => {} },
    github: { view: async () => ({ installed: true }), pr: () => null, link: () => null },
    projectInfo: () => null,
    deliverToGitHub: async () => ({}),
    mergeWith: async () => ({}),
  });

  previewActions.register({
    handle: registerHandle,
    dialog: {},
    shell: {},
    getWindow: () => null,
    projectInfo: () => null,
    worker: {},
    backendCall: async () => null,
    resolveProgram: async () => null,
    previewLaunches: { stop: () => true },
    artifacts: {},
    attachments: {},
    agents: () => [],
    permits: {},
    askScope: async () => null,
    startRules: '',
    reusePackages: async () => [],
    arenaControllers: new Map(),
    arenaStore: {},
    runAI: async () => ({}),
    secretOf: () => null,
    send: () => {},
    begin: async () => {},
  });

  const expected = [
    'habits:keep', 'habits:dismiss', 'habits:remove',
    'roles:save', 'roles:remove', 'team:critics', 'roles:plan', 'roles:import-team', 'roles:export',
    'roles:share-prepare', 'roles:share-upload', 'roles:public', 'roles:adopt',
    'module:share-prepare', 'module:share-upload', 'link:open',
    'github:view', 'github:project', 'github:publish', 'github:repos', 'github:take',
    'github:deliver', 'github:merge', 'github:open',
    'code:view', 'code:open', 'preview:launch', 'preview:stop', 'preview:capture',
    'arena:start', 'arena:adopt',
  ];
  for (const ch of expected) assert.ok(handlers.has(ch), 'missing channel: ' + ch);

  await assert.rejects(() => handlers.get('link:open')('https://evil.example.com/pr/1'), /refused/);
  await assert.rejects(() => handlers.get('github:publish')('../bad-name'), /仓库名只能用/);
  await assert.rejects(() => handlers.get('arena:adopt')('req', 0, 'invalid-tag'), /refused/);
});

test('modular-actions: every renderer script referenced in index.html exists and passes syntax check', () => {
  const rendererDir = path.resolve(__dirname, '../src/renderer');
  const html = fs.readFileSync(path.join(rendererDir, 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);
  assert.ok(scripts.includes('permits-drawer.js'));
  assert.ok(scripts.includes('phone-drawer.js'));
  assert.ok(scripts.includes('quick-palette.js'));
  assert.ok(scripts.includes('code-viewer.js'));

  for (const rel of scripts) {
    const full = path.resolve(rendererDir, rel);
    assert.ok(fs.existsSync(full), 'missing script referenced in index.html: ' + rel);
    execFileSync(process.execPath, ['--check', full]);
  }
});
