'use strict';
// Fast tests of the main-process modules, in plain Node (no window). Fake programs only; nothing real is installed or signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { cleanup } = require('./cleanup');

const providers = require('../src/providers');
const { Secrets } = require('../src/secrets');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { Settings } = require('../src/settings');
const { Terminals, MAX_TERMINALS } = require('../src/terminals');

const unix = process.platform !== 'win32';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-unit-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' };
  return { dir, home, bin, env, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('eight providers: five CLI logins, two OpenCode keys and one direct API', () => {
  assert.deepEqual(providers.PROVIDERS.map(p => [p.id, p.method]), [['claude', 'login'], ['codex', 'login'], ['antigravity', 'login'],
    ['kimi', 'login'], ['grok', 'login'], ['deepseek', 'apikey'], ['glm', 'apikey'], ['openai-compat', 'http']]);
  assert.deepEqual(providers.PROVIDERS.filter(p => p.keyVar).map(p => p.keyVar), ['DEEPSEEK_API_KEY', 'ZHIPU_API_KEY']);
  assert.equal(providers.commandOf('deepseek'), 'opencode');
  assert.equal(providers.installOf('glm'), 'npm install -g --allow-scripts=opencode-ai opencode-ai@latest');
  assert.match(providers.installOf('claude'), /--allow-scripts=@anthropic-ai\/claude-code @anthropic-ai\/claude-code@latest$/);
  assert.match(providers.installOf('kimi'), /@moonshot-ai\/kimi-code@latest$/);
  assert.match(providers.installOf('grok'), /@xai-official\/grok@latest$/);
  assert.equal(providers.installOf('codex'), 'npm install -g @openai/codex@latest');
  assert.equal(providers.updateOf('codex'), 'npm install -g @openai/codex@latest');
  assert.equal(providers.commandOf('antigravity'), 'agy');
  assert.equal(providers.installOf('antigravity', 'darwin'), 'curl -fsSL https://antigravity.google/cli/install.sh | bash');
  assert.match(providers.installOf('antigravity', 'win32'), /^powershell .*install\.ps1 \| iex"$/);
  assert.equal(providers.updateOf('antigravity'), 'agy update');
  assert.equal(providers.needsNpm('antigravity'), false);
  assert.equal(providers.needsNpm('codex'), true);
  assert.equal(providers.provider('gemini').id, 'antigravity');   // older settings and outlines
  assert.throws(() => providers.provider('rm -rf /'), /unknown provider/);
  assert.throws(() => providers.role('deploy'), /unknown role/);
  assert.throws(() => providers.launch('claude', 'shell'), /unknown terminal kind/);
  assert.ok(Object.isFrozen(providers.PROVIDERS) && Object.isFrozen(providers.PROVIDERS[0]));
});

test('launches: login shell on Unix, cmd.exe on Windows; an API key goes only into its own program, and stray keys are removed', () => {
  const env = { SHELL: '/bin/zsh', PATH: '/bin', DEEPSEEK_API_KEY: 'stale', ZHIPU_API_KEY: 'other' };
  const codex = providers.launch('codex', 'connect', { platform: 'linux', env });
  assert.deepEqual([codex.file, codex.args], ['/bin/zsh', ['-ilc', 'codex']]);
  assert.equal(codex.env.DEEPSEEK_API_KEY, undefined);
  assert.equal(codex.env.ZHIPU_API_KEY, undefined);
  const deepseek = providers.launch('deepseek', 'connect', { platform: 'linux', env, secret: 'sk-test-1234' });
  assert.deepEqual(deepseek.args, ['-ilc', 'opencode']);
  assert.equal(deepseek.env.DEEPSEEK_API_KEY, 'sk-test-1234');
  assert.equal(deepseek.env.ZHIPU_API_KEY, undefined);
  assert.throws(() => providers.launch('glm', 'connect', { platform: 'linux', env }), /missing key/);
  const win = providers.launch('codex', 'install', { platform: 'win32', env: {} });
  assert.deepEqual([win.file, win.args], ['cmd.exe', ['/d', '/s', '/c', 'npm install -g @openai/codex@latest']]);
  const update = providers.launch('antigravity', 'update', { platform: 'darwin', env });
  assert.deepEqual([update.file, update.args], ['/bin/zsh', ['-ilc', 'agy update']]);
});

test('recommendations: best available per job, a different checker when possible, only image-capable for screens', () => {
  const all = providers.recommend(providers.PROVIDERS.map(p => p.id));
  assert.deepEqual([all.plan.provider, all.write.provider, all.review.provider, all.ui.provider], ['antigravity', 'claude', 'codex', 'antigravity']);   // 2026-12-19: Neon plans and checks screens, Claude writes
  assert.equal(providers.recommend(['deepseek', 'kimi']).plan.provider, 'deepseek');
  const cheap = providers.recommend(['deepseek', 'glm']);
  assert.deepEqual([cheap.write.provider, cheap.review.provider, cheap.ui.provider], ['deepseek', 'glm', null]);
  assert.match(cheap.ui.reason, /可以先空着/);
  const one = providers.recommend(['kimi']);
  assert.deepEqual([one.write.provider, one.review.provider, one.ui.provider], ['kimi', 'kimi', 'kimi']);
  assert.match(one.review.reason, /检查自己写的代码/);
  const none = providers.recommend([]);
  assert.deepEqual([none.write, none.review, none.ui.provider], [null, null, null]);
  const agy = providers.recommend(['antigravity', 'claude']);
  assert.deepEqual([agy.plan.provider, agy.write.provider, agy.review.provider, agy.ui.provider], ['antigravity', 'claude', 'antigravity', 'antigravity']);   // the user's choice (2026-12-19)
  assert.equal(providers.modelFor('antigravity', 'normal'), 'gemini-4-neon-high');
  // a program looked for and not found is passed over while another fits; with nothing else it is still named (2.0 release check)
  const missing = providers.recommend(['antigravity', 'claude', 'codex'], { missing: ['antigravity'] });
  assert.deepEqual([missing.plan.provider, missing.ui.provider], ['claude', 'claude']);
  assert.equal(providers.recommend(['antigravity'], { missing: ['antigravity'] }).plan.provider, 'antigravity');
});

test('detection finds an installed program and its version, and nothing else', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.2.3 (Claude Code)"; exit 0; fi\nexit 9\n', { mode: 0o755 });
    fs.writeFileSync(path.join(box.bin, 'opencode'), '#!/bin/sh\necho "1.19.6"\n', { mode: 0o755 });
    // A stand-in npm that knows only Codex's newest version: for the others the newest version is unknown.
    fs.writeFileSync(path.join(box.bin, 'npm'), '#!/bin/sh\n[ "$1 $2 $3" = "view @openai/codex version" ] && echo "0.171.0"\n', { mode: 0o755 });
    const none = { latest: null, outdated: false };
    const only = async id => { const d = await providers.detect(id, { env: box.env }); return { ...d, copies: d.copies.filter(c => c.path.startsWith(box.bin)), removable: [] }; };
    assert.deepEqual(await only('claude'), { id: 'claude', installed: true, version: '1.2.3 (Claude Code)', path: path.join(box.bin, 'claude'), copies: [{ path: path.join(box.bin, 'claude'), version: '1.2.3' }], removable: [], leftovers: [], broken: null, ...none });
    assert.deepEqual(await only('deepseek'), { id: 'deepseek', installed: true, version: '1.19.6', path: path.join(box.bin, 'opencode'), copies: [{ path: path.join(box.bin, 'opencode'), version: '1.19.6' }], removable: [], leftovers: [], broken: null, ...none });
    assert.deepEqual(await providers.detect('antigravity', { env: box.env }), { id: 'antigravity', installed: false, version: null, path: null, copies: [], removable: [], leftovers: [], broken: null, ...none });
    // npm says a newer version of Codex is out: the installed one is reported as old.
    fs.writeFileSync(path.join(box.bin, 'codex'), '#!/bin/sh\necho "codex-cli 0.98.0"\n', { mode: 0o755 });
    assert.deepEqual(await only('codex'),
      { id: 'codex', installed: true, version: 'codex-cli 0.98.0', path: path.join(box.bin, 'codex'), copies: [{ path: path.join(box.bin, 'codex'), version: '0.98.0' }], removable: [], leftovers: [], broken: null, latest: '0.171.0', outdated: true });
  } finally { box.cleanup(); }
});

test('a program that is there but cannot start is reported as broken, with a fresh reinstall in its own place', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    // killed the moment it starts (what macOS does to a half-downloaded native program), and a stand-in that only prints an error
    fs.writeFileSync(path.join(box.bin, 'claude'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
    fs.writeFileSync(path.join(box.bin, 'codex'), '#!/bin/sh\necho "the native binary is missing" >&2\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(box.bin, 'opencode'), '#!/bin/sh\necho "1.19.6"\nexit 3\n', { mode: 0o755 });   // a version, odd exit: runs
    const claude = await providers.detect('claude', { env: box.env });
    assert.deepEqual([claude.installed, claude.broken, claude.version], [true, 'killed', null]);
    const codex = await providers.detect('codex', { env: box.env });
    assert.deepEqual([codex.installed, codex.broken], [true, 'failed']);
    assert.equal((await providers.detect('deepseek', { env: box.env })).broken, null);
    assert.equal(providers.brokenOf({ ok: false, stdout: '', code: null, signal: null, timedOut: true }), null);   // only slow: unknown
    assert.equal(providers.brokenOf({ ok: false, stdout: '', code: 137, signal: null }), 'killed');               // through a shell
    // the reinstall: removed, then installed again with its setup step allowed, in the folder of the broken copy
    const prefix = path.join(box.home, '.npm-global');
    const pkg = path.join(prefix, 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
    fs.mkdirSync(pkg, { recursive: true });
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'claude.exe'), '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(path.join(pkg, 'claude.exe'), path.join(prefix, 'bin', 'claude'));
    const real = fs.realpathSync(prefix);
    assert.equal(providers.reinstallLine('claude', path.join(prefix, 'bin', 'claude'), 'darwin'),
      `npm uninstall -g --prefix '${real}' @anthropic-ai/claude-code && npm install -g --prefix '${real}' --include=optional --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest`);
    assert.equal(providers.updateLine('claude', path.join(prefix, 'bin', 'claude'), 'darwin'),
      `npm install -g --prefix '${real}' --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest`);
    assert.equal(providers.reinstallLine('codex', null, 'darwin'), 'npm uninstall -g @openai/codex && npm install -g --include=optional @openai/codex@latest');
    assert.equal(providers.reinstallLine('antigravity', null, 'darwin'), providers.installOf('antigravity', 'darwin'));
  } finally { box.cleanup(); }
});

test('npm downloads of a big program are followed in npm\'s cache folder, one file per update, with the size from the registry', async () => {
  const progress = require('../src/progress');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-npm-cache-'));
  const MB = 1024 * 1024;
  try {
    const now = Date.now();
    fs.writeFileSync(path.join(dir, 'a1b2c3'), Buffer.alloc(20 * 1024));    // a package list: too small to be the download
    fs.writeFileSync(path.join(dir, 'd4e5f6'), Buffer.alloc(3 * MB));
    fs.writeFileSync(path.join(dir, 'f7a8b9'), Buffer.alloc(2 * MB));
    const claimed = new Set();
    const opts = { dirs: [dir], names: progress.NPM_TMP_NAME, minBytes: progress.NPM_MIN_BYTES, claimed, intervalMs: 3600000, now: () => now };
    const a = [], b = [];
    const one = progress.watchDownload({ ...opts, onUpdate: u => a.push(u) });
    const two = progress.watchDownload({ ...opts, onUpdate: u => b.push(u) });
    one.tick(); two.tick();
    assert.notEqual(a[0].bytes, b[0].bytes);   // two updates at once each follow their own file
    assert.equal(claimed.size, 2);
    one.stop(); two.stop();
    assert.equal(claimed.size, 0);
    assert.deepEqual(progress.npmCacheDirs({ env: {}, platform: 'darwin', home: '/Users/u' }), ['/Users/u/.npm/_cacache/tmp']);
    assert.deepEqual(progress.npmCacheDirs({ env: { npm_config_cache: '/c' }, platform: 'linux', home: '/h' }), ['/c/_cacache/tmp']);
    assert.deepEqual(progress.npmCacheDirs({ env: {}, platform: 'win32', home: 'C:\\Users\\u' }), ['C:\\Users\\u\\AppData\\Local\\npm-cache\\_cacache\\tmp']);
    // the size: the package for this computer named in optionalDependencies (an alias, as Codex does), then a HEAD of its tarball
    const asked = [];
    const fetch = async (url, init = {}) => {
      asked.push((init.method || 'GET') + ' ' + url);
      if (url === 'https://registry.npmjs.org/@openai%2fcodex/latest') return { ok: true, json: async () => ({ optionalDependencies: { '@openai/codex-darwin-arm64': 'npm:@openai/codex@0.172.0-darwin-arm64', '@openai/codex-linux-x64': 'npm:@openai/codex@0.172.0-linux-x64' } }) };
      if (url === 'https://registry.npmjs.org/@openai%2fcodex/0.172.0-darwin-arm64') return { ok: true, json: async () => ({ dist: { tarball: 'https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz' } }) };
      if (init.method === 'HEAD') return { ok: true, headers: { get: () => String(90 * MB) } };
      return { ok: false };
    };
    assert.equal(await progress.npmNativeBytes(fetch, '@openai/codex', { platform: 'darwin', arch: 'arm64' }), 90 * MB);
    assert.equal(asked.length, 3);
    assert.equal(await progress.npmNativeBytes(fetch, '@openai/codex', { platform: 'sunos', arch: 'x64' }), null);
    assert.equal(await progress.npmNativeBytes(async () => { throw new Error('offline'); }, '@openai/codex'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('two copies of one program: only an older copy inside the home folder may be deleted', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    const old = path.join(box.home, '.local', 'bin');
    const system = path.join(box.dir, 'system-bin');   // outside the home folder, like /opt/homebrew/bin
    fs.mkdirSync(old, { recursive: true });
    fs.mkdirSync(system);
    fs.writeFileSync(path.join(old, 'codex'), '#!/bin/sh\necho "codex-cli 0.163.0"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(system, 'codex'), '#!/bin/sh\necho "codex-cli 0.171.0"\n', { mode: 0o755 });
    fs.symlinkSync(path.join(old, 'codex'), path.join(box.dir, 'alias-codex'));   // the same file by another name: one copy
    const env = { ...box.env, PATH: [old, system, '/usr/bin', '/bin'].join(path.delimiter) };
    const copies = await providers.copiesOf('codex', env.PATH, { env });
    assert.deepEqual(copies, [{ path: path.join(old, 'codex'), version: '0.163.0' }, { path: path.join(system, 'codex'), version: '0.171.0' }]);
    assert.deepEqual(providers.removable(copies, box.home).map(c => c.path), [path.join(old, 'codex')]);
    assert.deepEqual(providers.removable(copies, path.join(box.dir, 'elsewhere')), []);   // not in the user's home: never offered
    assert.deepEqual(providers.removable([copies[0]], box.home), []);                     // a single copy is never removable
    assert.deepEqual(providers.removable([{ ...copies[0], version: '0.171.0' }, copies[1]], box.home), []);   // equal: nothing older
    assert.deepEqual(await providers.copiesOf('codex', env.PATH, { env, platform: 'win32' }), []);
  } finally { box.cleanup(); }
});

test('updates go where the running copy lives; npm-installed older copies are removed with npm', { skip: !unix }, () => {
  const box = sandbox();
  try {
    const prefix = path.join(box.home, '.local');
    const pkg = path.join(prefix, 'lib', 'node_modules', '@openai', 'codex', 'bin');
    fs.mkdirSync(pkg, { recursive: true });
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(pkg, 'codex.js'), '#!/bin/sh\n', { mode: 0o755 });
    fs.symlinkSync(path.join(pkg, 'codex.js'), path.join(prefix, 'bin', 'codex'));
    const real = fs.realpathSync(prefix);
    assert.deepEqual(providers.npmInstallOf(path.join(prefix, 'bin', 'codex')), { prefix: real, package: '@openai/codex' });
    assert.equal(providers.updateLine('codex', path.join(prefix, 'bin', 'codex')), `npm install -g --prefix '${real}' @openai/codex@latest`);
    assert.equal(providers.removeLine('codex', path.join(prefix, 'bin', 'codex')), `npm uninstall -g --prefix '${real}' @openai/codex`);
    assert.equal(providers.removeLine('claude', path.join(prefix, 'bin', 'codex')), null);   // a different package: never
    assert.equal(providers.updateLine('codex', null), 'npm install -g @openai/codex@latest');
    assert.equal(providers.updateLine('codex', '/usr/bin/nothing-here'), 'npm install -g @openai/codex@latest');
    assert.equal(providers.updateLine('antigravity', null), 'agy update');
    assert.equal(providers.npmInstallOf(path.join(box.bin, 'claude')), null);   // not installed by npm
    const quoted = path.join(box.dir, "it's", 'lib', 'node_modules', 'codex');   // a quote in the folder name: refused, never put on a command line
    fs.mkdirSync(quoted, { recursive: true });
    fs.writeFileSync(path.join(quoted, 'x'), '');
    assert.equal(providers.npmInstallOf(path.join(quoted, 'x')), null);
  } finally { box.cleanup(); }
});

const SCUTIL = `<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 0
}`;

test('system proxy: filled in for installers only when the person has set none, and only from sane values', () => {
  assert.deepEqual(providers.proxyEnv({}, SCUTIL), {
    https_proxy: 'http://127.0.0.1:7891', HTTPS_PROXY: 'http://127.0.0.1:7891',
    http_proxy: 'http://127.0.0.1:7890', HTTP_PROXY: 'http://127.0.0.1:7890',
  });
  assert.deepEqual(providers.proxyEnv({ https_proxy: 'http://mine:1' }, SCUTIL), {});   // the person's own setting wins
  assert.deepEqual(providers.proxyEnv({ ALL_PROXY: 'socks5://mine:1' }, SCUTIL), {});
  assert.deepEqual(providers.proxyEnv({}, 'SOCKSEnable : 1\nSOCKSProxy : 10.0.0.2\nSOCKSPort : 1080'),
    { all_proxy: 'socks5h://10.0.0.2:1080', ALL_PROXY: 'socks5h://10.0.0.2:1080' });
  assert.deepEqual(providers.proxyEnv({}, 'HTTPEnable : 0\nHTTPProxy : 127.0.0.1\nHTTPPort : 1'), {});   // not enabled
  assert.deepEqual(providers.proxyEnv({}, 'HTTPEnable : 1\nHTTPProxy : a;b\nHTTPPort : 1'), {});          // odd host: ignored
  assert.deepEqual(providers.proxyEnv({}, ''), {});
});

test('download progress: size and speed while it grows, a percentage when the total is known, a warning when slow or still', () => {
  const progress = require('../src/progress');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-progress-'));
  const MB = 1024 * 1024;
  try {
    const file = path.join(dir, '.new.tar.gz');
    fs.writeFileSync(path.join(dir, 'agy'), 'x'.repeat(10));   // not a download file: ignored
    const base = Date.now();
    let clock = base;
    const seen = [];
    const watch = progress.watchDownload({ dirs: [dir, path.join(dir, 'missing')], onUpdate: u => seen.push(u), now: () => clock, intervalMs: 3600000 });
    watch.tick();
    assert.deepEqual(seen, []);   // nothing downloading yet
    const put = (seconds, bytes) => {
      clock = base + seconds * 1000;
      fs.writeFileSync(file, Buffer.alloc(bytes));
      fs.utimesSync(file, clock / 1000, clock / 1000);   // the file's time follows the test's clock
      watch.tick();
      return seen[seen.length - 1];
    };
    const first = put(0, MB);
    assert.match(first.text, /^已下载 1\.0 MB。$/);                 // the first look: no speed yet, total unknown
    assert.equal(first.percent, null);
    const fast = put(5, 6 * MB);                                      // +5 MB in 5 s
    assert.equal(fast.level, 'ok');
    assert.match(fast.text, /已下载 6\.0 MB，速度约 1\.0 MB\/s。$/);
    // the total becomes known: a percentage, and the time left at the current speed
    watch.setTotal(86 * MB);
    const known = put(10, 11 * MB);
    assert.equal(known.percent, 12);
    assert.equal(known.total, 86 * MB);
    assert.match(known.text, /已下载 11\.0 MB \/ 86\.0 MB（12%），速度约 1\.0 MB\/s，还剩约 1 分钟。$/);
    // a slow connection: 100 KB/s
    for (let i = 1; i <= 8; i++) put(10 + i * 5, 11 * MB + i * 500 * 1024);
    assert.equal(seen[seen.length - 1].level, 'slow');
    assert.match(seen[seen.length - 1].text, /速度约 100 KB\/s，还剩约 \d+ 分钟，很慢/);
    // nothing new for a minute: stalled
    for (let i = 1; i <= 10; i++) { clock += 5000; watch.tick(); }
    assert.equal(seen[seen.length - 1].level, 'stalled');
    assert.match(seen[seen.length - 1].text, /没有新数据/);
    // the file reaching (nearly) the full size and then vanishing is "done"; vanishing early (cancelled) says nothing
    put(200, 86 * MB - 1000);
    fs.rmSync(file);
    clock += 3000;
    watch.tick();
    assert.equal(seen[seen.length - 1].level, 'done');
    assert.equal(seen[seen.length - 1].percent, 100);
    const count = seen.length;
    put(300, 5 * MB);
    fs.rmSync(file);
    clock += 3000;
    watch.tick();
    assert.equal(seen.length, count + 1);   // only the 5 MB report, nothing for the cancelled one
    watch.stop();
    assert.equal(progress.formatBytes(1536 * 1024), '1.5 MB');
    assert.equal(progress.formatSpeed(65 * 1024), '65 KB/s');
    assert.equal(progress.formatEta(30), '不到 1 分钟');
    assert.equal(progress.formatEta(17 * 60), '17 分钟');
    assert.equal(progress.formatEta(3 * 3600 + 120), '3 小时 2 分钟');
    // a download file nobody has touched for ages is not "the download in progress"
    assert.equal(progress.findDownload([dir], base + 10 * 60 * 1000), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the size of the Antigravity download comes from its manifest and a HEAD request, and only from Google\'s package store', async () => {
  const progress = require('../src/progress');
  const calls = [];
  const good = async (url, options = {}) => {
    calls.push([url, options.method || 'GET']);
    if (url.endsWith('/manifests/darwin_arm64.json')) {
      return { ok: true, json: async () => ({ version: '1.5.15', url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.15-1/darwin-arm/cli_mac_arm64.tar.gz', sha512: 'x' }) };
    }
    return { ok: true, headers: { get: name => (name === 'content-length' ? '86166538' : null) } };
  };
  assert.equal(await progress.agyTotalBytes(good, { platform: 'darwin', arch: 'arm64' }), 86166538);
  assert.deepEqual(calls.map(c => c[1]), ['GET', 'HEAD']);
  assert.match(calls[0][0], /^https:\/\/antigravity-cli-auto-updater-974169037036\.us-central1\.run\.app\/manifests\/darwin_arm64\.json$/);
  const intel = [];
  await progress.agyTotalBytes(async url => { intel.push(url); return { ok: false }; }, { platform: 'darwin', arch: 'x64' });
  assert.match(intel[0], /\/manifests\/darwin_amd64\.json$/);   // the manifest calls Intel "amd64"
  // anything odd: no total, and no request to a foreign address
  const foreign = [];
  const evil = async url => { foreign.push(url); return { ok: true, json: async () => ({ url: 'https://evil.example/x.tar.gz' }), headers: { get: () => '99999999' } }; };
  assert.equal(await progress.agyTotalBytes(evil, { platform: 'darwin', arch: 'arm64' }), null);
  assert.equal(foreign.length, 1);
  assert.equal(await progress.agyTotalBytes(async () => { throw new Error('offline'); }, { platform: 'darwin', arch: 'arm64' }), null);
  assert.equal(await progress.agyTotalBytes(good, { platform: 'win32', arch: 'x64' }), null);
});

test('what an Antigravity update leaves beside the program: only agy.<number>.old, in the home folder, as a plain file', { skip: !unix }, () => {
  const box = sandbox();
  try {
    const bin = path.join(box.home, '.local', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'agy'), 'new');
    fs.writeFileSync(path.join(bin, 'agy.1795432508601567000.old'), 'x'.repeat(2048));
    fs.writeFileSync(path.join(bin, 'agy.old'), 'no number: not ours');
    fs.writeFileSync(path.join(bin, 'agyx.12.old'), 'a different program');
    fs.writeFileSync(path.join(bin, '.new.tar.gz'), 'a download in progress is not a backup');
    fs.mkdirSync(path.join(bin, 'agy.5.old'));   // a folder: never
    assert.deepEqual(providers.backupsOf('agy', path.join(bin, 'agy'), box.home), [{ path: path.join(bin, 'agy.1795432508601567000.old'), bytes: 2048 }]);
    assert.deepEqual(providers.backupsOf('agy', path.join(bin, 'agy'), path.join(box.dir, 'elsewhere')), []);   // not in the user's home
    assert.deepEqual(providers.backupsOf('agy', null, box.home), []);
  } finally { box.cleanup(); }
});

test('versions: the first a.b.c of --version, compared number by number', () => {
  assert.deepEqual(providers.parseVersion('codex-cli 0.98.0'), [0, 98, 0]);
  assert.equal(providers.parseVersion('dev build'), null);
  assert.equal(providers.outdated('0.98.0', '0.171.0'), true);
  assert.equal(providers.outdated('0.171.0', '0.171.0'), false);
  assert.equal(providers.outdated('1.0.0', '0.171.0'), false);
  assert.equal(providers.outdated('0.98.0', null), false);
});

function fakeSafeStorage({ available = true, backend = 'gnome_libsecret' } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: text => Buffer.from('enc:' + Buffer.from(text).toString('hex')),
    decryptString: buffer => Buffer.from(buffer.toString().slice(4), 'hex').toString(),
  };
}

test('API keys are stored only encrypted, never echoed, and refused without a real keychain', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-keys-'));
  try {
    const file = path.join(dir, 'keys.json');
    const secrets = new Secrets(file, fakeSafeStorage(), { platform: 'linux' });
    assert.equal(secrets.available(), true);
    secrets.set('deepseek', '  sk-abcdef123456  ');
    assert.equal(secrets.has('deepseek'), true);
    assert.equal(secrets.get('deepseek'), 'sk-abcdef123456');
    const raw = fs.readFileSync(file, 'utf8');
    assert.ok(!raw.includes('sk-abcdef123456'));
    if (unix) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    for (const bad of ['short', 'has space inside key', 'x'.repeat(600), '中文的密钥内容不对', 42]) {
      assert.throws(() => secrets.set('glm', bad), /Key/);
    }
    secrets.remove('deepseek');
    assert.equal(secrets.has('deepseek'), false);
    const weak = new Secrets(file, fakeSafeStorage({ backend: 'basic_text' }), { platform: 'linux' });
    assert.equal(weak.available(), false);
    assert.throws(() => weak.set('glm', 'sk-abcdef123456'), /系统钥匙串/);
    const none = new Secrets(file, fakeSafeStorage({ available: false }), { platform: 'darwin' });
    assert.throws(() => none.set('glm', 'sk-abcdef123456'), /系统钥匙串/);
    fs.writeFileSync(file, 'not json');
    assert.equal(secrets.has('glm'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('terminals run a fixed program, take input, and are closed', { skip: !unix }, async () => {
  const pty = require('node-pty');
  const output = [];
  let exited;
  const done = new Promise(resolve => { exited = resolve; });
  const terminals = new Terminals(pty, { onData: (_id, data) => output.push(data), onExit: (id, code) => exited({ id, code }) });
  const id = terminals.open({ file: '/bin/sh', args: ['-c', 'read line; echo "got:$line"'], cwd: os.tmpdir(), env: { PATH: '/usr/bin:/bin' } });
  assert.equal(terminals.input(id, 'hello\r'), true);
  assert.equal(terminals.input(id, 'x'.repeat(70000)), false);   // over-long input refused
  assert.equal(terminals.input(999, 'x'), false);                // unknown terminal
  const exit = await done;
  assert.equal(exit.id, id);
  assert.match(output.join(''), /got:hello/);
  assert.equal(terminals.count(), 0);
});

test('at most a few terminals at once, and closeAll ends them', { skip: !unix }, () => {
  const pty = require('node-pty');
  const terminals = new Terminals(pty);
  for (let i = 0; i < MAX_TERMINALS; i++) terminals.open({ file: '/bin/sh', args: ['-c', 'sleep 30'], cwd: os.tmpdir(), env: {} });
  assert.throws(() => terminals.open({ file: '/bin/sh', args: [], cwd: os.tmpdir(), env: {} }), /too many/);
  terminals.closeAll();
  assert.equal(terminals.count(), 0);
});

test('settings keep the project, the chosen services, sign-in marks and jobs; never anything else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-settings-'));
  try {
    const file = path.join(dir, 'settings.json');
    const settings = new Settings(file);
    assert.equal(settings.project, null);
    settings.setProject('/some/folder');
    settings.setAvailable(['glm', 'claude']);
    assert.deepEqual(settings.available, ['claude', 'glm']);
    settings.setConnected('claude', true);
    settings.setRole('write', 'claude');
    settings.setRole('review', 'glm');
    assert.throws(() => settings.setRole('review', 'codex'), /unknown provider/);   // not among the chosen
    assert.throws(() => settings.setRole('deploy', 'claude'), /unknown role/);
    assert.throws(() => settings.setAvailable(['evil']), /unknown provider/);
    const again = new Settings(file);
    assert.deepEqual([again.project, again.available, again.connected('claude'), again.roles],
      ['/some/folder', ['claude', 'glm'], true, { plan: null, write: 'claude', review: 'glm', ui: null, research:{provider:'codex',model:'gpt-6.3-astra'} }]);
    again.setAvailable(['claude']);   // a job held by a service no longer chosen is cleared
    assert.deepEqual(again.roles, { plan: null, write: 'claude', review: null, ui: null, research:{provider:'codex',model:'gpt-6.3-astra'} });
    fs.writeFileSync(file, JSON.stringify({ project: 'relative', available: ['claude', 'x'], connected: { claude: 'yes', token: true },
      roles: { write: 'codex' }, apiKey: 'sk-should-not-survive' }));
    const cleaned = new Settings(file);
    assert.deepEqual([cleaned.project, cleaned.available, cleaned.connected('claude'), cleaned.roles.write], [null, ['claude'], false, null]);
    cleaned.setProject('/p');
    assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-should-not-survive'));
    fs.writeFileSync(file, 'not json');
    assert.equal(new Settings(file).project, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('settings remember every project folder chosen, newest first, for the finished projects list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-settings-'));
  try {
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ project: '/old' }));   // settings from before this list existed
    const settings = new Settings(file);
    assert.deepEqual(settings.projects, ['/old']);
    settings.setProject('/a');
    settings.setProject('/b');
    settings.setProject('/a');
    assert.deepEqual(new Settings(file).projects, ['/a', '/b', '/old']);
    for (let i = 0; i < 35; i++) settings.setProject('/p' + i);
    assert.equal(new Settings(file).projects.at(-1), '/old');
    fs.writeFileSync(file, JSON.stringify({ project: '/a', projects: ['relative', 7, '/a', '/c'] }));
    assert.deepEqual(new Settings(file).projects, ['/a', '/c']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the backend round trip: submit and list through the real Python backend', async () => {
  const python = findPython();
  assert.ok(python, 'Python 3.10+ is needed for this test');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-backend-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const backend = new Backend({ python, repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  try {
    const saved = await backend.request('request.submit', { folder: project, text: '做一个小网站' });
    assert.equal(saved.state, 'pending');
    const list = await backend.request('request.list', { folder: project });
    assert.deepEqual(list.map(r => r.text), ['做一个小网站']);
    await assert.rejects(backend.request('request.submit', { folder: project, text: ' ' }), /请先写下你想做什么/);
    await assert.rejects(backend.request('planning.claim'), /不支持的操作/);
    const status = await backend.request('status');
    assert.equal(status.paused, true);
  } finally {
    await cleanup(backend, dir);
  }
});

test('the local backend identifies an oversized request while another call still completes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-frame-'));
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  t.after(() => cleanup(backend, dir));
  await backend.request('hello');
  await Promise.all([
    assert.rejects(backend.request('hello', { text: '句'.repeat(4300000) }, { timeout: 15000 }), /内容太长了/),
    backend.request('hello').then(result => assert.ok(result.version)),
  ]);
});

test('unserializable input never opens a backend or leaves a request waiting', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-frame-'));
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  t.after(() => cleanup(backend, dir));
  const params = {};
  params.self = params;
  await assert.rejects(backend.request('hello', params), /请求格式不对/);
  assert.equal(backend.child, null);
  assert.equal(backend.pending.size, 0);
});

test('a graceful backend stop drains queued work before the next request starts a fresh process', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-frame-'));
  const folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  t.after(() => cleanup(backend, dir));
  await backend.request('hello');
  const old = backend.child;
  const saved = backend.request('request.submit', { folder, text: '只记一次' });
  backend.stop();
  const listed = backend.request('request.list', { folder });
  const [request, rows] = await Promise.all([saved, listed]);
  assert.deepEqual(rows.map(r => r.id), [request.id]);
  assert.notEqual(backend.child, old);
});

test('if the backend process dies, waiting requests fail plainly and the next one restarts it', async () => {
  const { once } = require('node:events');
  const python = findPython();
  // The backend resolves symlinked folders above its data folder (macOS: /var/folders is /private/var/folders), so start from the real path.
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-backend-'));
  const dir = process.platform === 'win32' ? made : fs.realpathSync(made);
  const backend = new Backend({ python, repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  try {
    await backend.request('hello');
    // A request in flight when the process is killed: either it was answered first, or it fails with the plain message.
    let child = backend.child;
    const waiting = backend.request('hello', {}, { timeout: 20000 }).then(() => 'answered', error => error.message);
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    assert.match(await waiting, /^(answered|后台程序停止了，请重试)$/);
    // A request written into a pipe whose reader just died: no crash (EPIPE is handled), a plain failure or a restart.
    child = backend.child || (backend.start(), backend.child);
    child.kill('SIGKILL');
    const racing = await backend.request('hello', {}, { timeout: 20000 }).then(() => 'answered', error => error.message);
    assert.match(racing, /^(answered|后台程序停止了，请重试)$/);
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    // The next request starts a new backend.
    assert.equal((await backend.request('hello')).data_dir, path.join(dir, 'data'));
  } finally {
    await cleanup(backend, dir);
  }
});

test('python discovery honours SUPER_AGENT_PYTHON and refuses what does not run', () => {
  assert.deepEqual(findPython({ env: { SUPER_AGENT_PYTHON: '/x/python' }, check: () => true }), { file: '/x/python', args: [] });
  assert.equal(findPython({ env: {}, platform: 'linux', check: () => false }), null);
  // macOS: an app opened from the Finder has no Homebrew on its PATH; Homebrew's Python is found by its full path
  assert.deepEqual(findPython({ env: {}, platform: 'darwin', check: file => file === '/opt/homebrew/bin/python3.12' }),
    { file: '/opt/homebrew/bin/python3.12', args: [] });
  assert.equal(findPython({ env: {}, platform: 'linux', check: file => file.startsWith('/opt/homebrew') }), null);
  assert.deepEqual(findPython({ env: {}, platform: 'win32', check: f => f === 'py' }), { file: 'py', args: ['-3'] });
});

test('an app opened from the Finder still finds the programs: login shell PATH first, then the usual folders', { skip: !unix }, async () => {
  const shellEnv = require('../src/shell-env');
  const box = sandbox();
  try {
    // Exercise the login invocation and its startup file without importing this computer's system profile or installed AIs.
    const login = path.join(box.dir, 'login-shell');
    fs.writeFileSync(login, '#!/bin/sh\n[ "$1" = "-ilc" ] || exit 2\n. "$HOME/.profile"\nexec /bin/sh -c "$2"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(box.home, '.profile'), 'export PATH="$TEST_LOGIN_BIN"\nread answer\n');
    fs.symlinkSync('/usr/bin/env', path.join(box.bin, 'env'));
    const local = path.join(box.home, '.local', 'bin');
    fs.mkdirSync(local, { recursive: true });
    fs.writeFileSync(path.join(local, 'codex'), '#!/bin/sh\necho "codex-cli 0.171.0"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(box.bin, 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n', { mode: 0o755 });
    fs.writeFileSync(path.join(local, 'claude'), '#!/bin/sh\necho "1.0.0 (Claude Code)"\n', { mode: 0o755 });
    const fixed = { PATH: '/usr/bin:/bin', HOME: box.home, SHELL: login, TEST_LOGIN_BIN: box.bin };
    const done = await shellEnv.adoptLoginEnv({ env: fixed, platform: 'linux', home: box.home, timeout: 5000 });
    assert.equal(done.answered, true);
    const dirs = fixed.PATH.split(path.delimiter);
    assert.equal(dirs[0], box.bin);                              // the login shell's own order comes first
    assert.ok(dirs.includes(local) && dirs.includes('/usr/bin'));   // a usual folder is added; what the app had is kept
    assert.equal(new Set(dirs).size, dirs.length);
    // Found straight in PATH, without a shell, with the version the program reports.
    const claude = await providers.detect('claude', { env: { ...fixed, SHELL: '/nonexistent' } });
    assert.deepEqual([claude.installed, claude.version, claude.path], [true, '2.1.0 (Claude Code)', path.join(box.bin, 'claude')]);
    const codex = await providers.detect('codex', { env: { ...fixed, SHELL: '/nonexistent' } });
    assert.deepEqual([codex.installed, codex.path], [true, path.join(local, 'codex')]);
    // A shell that never answers does not stop the app: the usual folders are still added.
    const slow = path.join(box.dir, 'slow-shell');
    fs.writeFileSync(slow, '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const stuck = { PATH: '/usr/bin:/bin', SHELL: slow };
    const result = await shellEnv.adoptLoginEnv({ env: stuck, platform: 'linux', home: box.home, timeout: 300 });
    assert.equal(result.answered, false);
    assert.ok(stuck.PATH.split(path.delimiter).includes(local));
    assert.equal(shellEnv.userShell({ SHELL: '/bin/fish' }), '/bin/fish');
  } finally { box.cleanup(); }
});

test('notes folder picker opens at the Obsidian vault Obsidian knows; nothing when Obsidian is not installed', () => {
  const obsidian = require('../src/obsidian');
  const box = sandbox();
  try {
    assert.deepEqual(obsidian.knownVaults({ home: box.home, platform: 'darwin' }), []);
    const older = path.join(box.dir, 'old-vault'), newer = path.join(box.dir, '我的笔记');
    fs.mkdirSync(older); fs.mkdirSync(newer);
    const conf = path.join(box.home, 'Library', 'Application Support', 'obsidian');
    fs.mkdirSync(conf, { recursive: true });
    fs.writeFileSync(path.join(conf, 'obsidian.json'), JSON.stringify({ vaults: { a: { path: older, ts: 1 }, b: { path: newer, ts: 9 }, c: { path: path.join(box.dir, 'gone'), ts: 20 } } }));
    assert.deepEqual(obsidian.knownVaults({ home: box.home, platform: 'darwin' }), [newer, older]);
  } finally { box.cleanup(); }
});

test('Codex is asked for Astra by its real id, and a saved bare "astra" is moved over', () => {
  const roles = require('../src/research-roles');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-astra-'));
  try {
    assert.equal(roles.codexModel('astra', { home: dir }), 'gpt-6.3-astra');            // no list on this computer: the known id
    fs.mkdirSync(path.join(dir, '.codex'));
    fs.writeFileSync(path.join(dir, '.codex', 'models_cache.json'), JSON.stringify({ models: [
      { slug: 'gpt-6-astra' }, { slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.10-astra', display_name: 'GPT-6.10-Astra' }, { slug: 'gpt-6.3-astra' }] }));
    assert.equal(roles.codexModel('astra', { home: dir }), 'gpt-6.10-astra');          // the newest of the family Codex lists
    assert.equal(roles.codexModel('gpt-6-astra', { home: dir }), 'gpt-6-astra');       // already an id: kept
    assert.equal(roles.codexModel('gpt-6.2-astra', { home: dir }), 'gpt-6.3-astra');   // the old default moves up to 6.3 (2026-12-14)
    assert.equal(roles.codexModel(null, { home: dir }), null);
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ available: ['codex'], roles: { research: { provider: 'codex', model: 'astra' } } }));
    assert.match(new Settings(file).roles.research.model, /^gpt-[0-9.]+-astra$/);
    const s = new Settings(file);
    s.setRole('research', { provider: 'codex', model: 'astra' });
    assert.match(s.roles.research.model, /^gpt-[0-9.]+-astra$/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
