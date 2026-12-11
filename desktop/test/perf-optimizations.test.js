'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { Research } = require('../src/research');
const { Documents } = require('../src/documents');
const { confirm, measure } = require('../src/research-protocol');
const { scrubText, blockingKinds, lessonText } = require('../src/redaction');

test('research-protocol: malformed null sample returns missing instead of throwing', () => {
  const protocol = confirm({
    checkpoints: ['L128'], trainingSeed: 1, evaluationSeed: 2,
    platform: 'simulation', environment: 'controlled',
    windows: [{ kind: 'stop', from: 0, to: 199 }, { kind: 'track', from: 200, to: 399, target: 1 }, { kind: 'stop', from: 400, to: 599 }],
  });
  const samples = Array.from({ length: 600 }, (_, step) => ({ step, vx: 0, vy: 0, wz: 0 }));
  samples[5] = null;
  const out = measure(protocol, {
    checkpoint: 'L128', initial: 1, mode: 'D', trainingSeed: 1, evaluationSeed: 2,
    survived: true, taskPass: true, samples,
  });
  assert.equal(out.status, 'missing');
});

test('Research.peek() caches unchanged files and immediately invalidates on save() or external rewrite', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-research-peek-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = new Research({
    dir,
    runAI: async () => ({ output: '' }),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: () => null,
    machines: {},
    machineStore: { get: () => null, list: () => [] },
  });
  r.create('req-1', '/tmp/proj', '初始目标');
  const a = r.peek('req-1');
  const b = r.peek('req-1');
  assert.equal(a, b, 'unchanged file returns cached snapshot');
  assert.equal(a.goal, '初始目标');

  const edited = r.get('req-1');
  assert.notEqual(edited, a, 'get() returns a fresh mutable copy');
  edited.goal = '保存后新目标';
  r.save(edited);
  const c = r.peek('req-1');
  assert.notEqual(c, a);
  assert.equal(c.goal, '保存后新目标');

  // External file replacement (new inode/size) must invalidate immediately too.
  const file = r.file('req-1');
  const tmp = file + '.ext';
  fs.writeFileSync(tmp, JSON.stringify({ ...edited, goal: '外部更新目标！！！' }));
  fs.renameSync(tmp, file);
  const d = r.peek('req-1');
  assert.equal(d.goal, '外部更新目标！！！');

  fs.unlinkSync(file);
  assert.equal(r.peek('req-1'), null);
});

test('Documents.peek() caches unchanged files and immediately invalidates on save() or external rewrite', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-doc-peek-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const docs = new Documents({
    dir, who: () => ({}), runAI: async () => '', relay: null, context: () => '', publish: () => {}, changed: () => {},
  });
  docs.create('/tmp/proj', 'doc-1', 'survey', '调研缓存');
  const first = docs.peek('doc-1');
  const second = docs.peek('doc-1');
  assert.equal(first, second);
  assert.equal(first.goal, '调研缓存');

  const copy = docs.get('doc-1');
  copy.status = 'done';
  copy.handoff = '已交付的调研结论';
  docs.save(copy);
  assert.equal(docs.delivered('doc-1', 'survey'), '已交付的调研结论');
  assert.notEqual(docs.peek('doc-1'), first);
});

test('redaction: single-pass fast path preserves exact findings, blocking kinds, and lesson sanitization', () => {
  const clean = scrubText('普通中文说明，没有密钥或隐私信息。');
  assert.deepEqual(clean, { text: '普通中文说明，没有密钥或隐私信息。', redactions: [] });

  const alreadyRedacted = scrubText('password="[已隐藏]" 电话 13800000000 邮箱 user@example.com IP 192.0.2.1');
  assert.deepEqual(alreadyRedacted.redactions, []);

  const sensitive = [
    'key sk-1234567890abcdef1234',
    'password="supersecretvalue"',
    'https://alice:topsecret@example.org/repo',
    'mail alice@corp.org',
    'phone 13912345678',
    'ip 10.20.30.40',
  ].join('\n');
  const out = scrubText(sensitive);
  assert.deepEqual(out.redactions.map(r => r.kind), ['密钥', '密码或口令', '网址里的账号密码', '邮箱', '手机号', 'IP 地址']);
  assert.doesNotMatch(out.text, /sk-123456|supersecretvalue|topsecret|alice@corp\.org|13912345678|10\.20\.30\.40/);
  assert.deepEqual(blockingKinds(sensitive), ['密钥', '密码或口令', '网址里的账号密码']);
  assert.deepEqual(blockingKinds(out.text), []);
  assert.equal(lessonText('查看 "/Users/alice/secret/run.py" 和 https://docs.example.org/a?token=1'), '查看 "[本地路径]" 和 https://docs.example.org/a');
});

test('mascots.js boots lazily and builds valid run-length SVG paths for all providers and street sprites', () => {
  const makeEl = tag => ({
    tag, attrs: {}, style: {}, children: [], innerHTML: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...kids) { this.children.push(...kids); },
    querySelectorAll() { return []; },
  });
  const ctx = {
    window: { matchMedia: () => ({ matches: false }) },
    document: { createElementNS: (_, tag) => makeEl(tag) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/mascots.js'), 'utf8'), ctx);
  for (const id of ['claude', 'codex', 'antigravity', 'deepseek', 'kimi', 'grok', 'glm']) {
    const side = ctx.window.Mascots.picture(id, 'side');
    const front = ctx.window.Mascots.picture(id, 'front');
    assert.ok(side.innerHTML.includes('<path class="'), id + ' side');
    assert.ok(front.innerHTML.includes('<path class="'), id + ' front');
  }
  for (const kind of ['guard', 'cleaner', 'board', 'flag']) {
    const svg = ctx.window.Mascots.street(kind);
    assert.ok(svg.children.length > 0, kind);
    for (const p of svg.children) {
      assert.match(p.attrs.d, /^M\d+ \d+H\d+v1H\d+z/);
    }
  }
});
