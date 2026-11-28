'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { GitHub, repoName, parseRemote, looksSecret, branchOf } = require('../src/github');
const { Workspace } = require('../src/workspace');

const fakeGh = path.join(__dirname, 'fake-gh.js');
fs.chmodSync(fakeGh, 0o755);
// the fake gh is a script with a #! line; Windows runs programs only
const skip = process.platform === 'win32' ? 'the fake gh needs a Unix shell' : false;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-github-'));
  const ghDir = path.join(root, 'gh');
  fs.mkdirSync(ghDir);
  const env = { ...process.env, FAKE_GH_DIR: ghDir };
  const hub = new GitHub({ toolsDir: path.join(root, 'tools'), store: path.join(root, 'github.json'), env,
    resolve: async () => ({ file: fakeGh, path: process.env.PATH }), platform: process.platform === 'win32' ? 'win32' : 'linux' });
  const ghState = () => JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
  const remote = name => path.join(ghDir, 'repos', name + '.git');
  return { root, hub, ghState, remote, env };
}
const show = (repo, ref, file) => execFileSync('git', ['--git-dir=' + repo, 'show', ref + ':' + file], { encoding: 'utf8' });

test('the model table publish and deliver path is refused in the pilot',{skip},async t=>{
  const {root,hub,remote}=setup();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'directions');fs.mkdirSync(project);
  const files=require('../src/vault-files');
  const table='## 模型\n| 方向 | 轮次 | SHA-256 |\n|---|---|---|\n| Actor | 1 | first |';
  files.write(project,['.super-agent','models.md'],table,{managed:true});
  for(const parts of [['.super-agent','model.pt'],['.super-agent-run','run','run.log'],['.super-agent','literature','paper.pdf']])files.write(project,parts,'private');
  await assert.rejects(hub.publish(project,{name:'directions'}),/试用期间不能写入 GitHub/);
  files.write(project,['.super-agent','models.md'],table.replace('first','updated'),{managed:true});
  await assert.rejects(hub.deliver(project,'room',{changes:[],title:'研究层模型清单',body:'更新清单'}),/试用期间不能写入 GitHub/);
});
test('repository names, addresses and key-looking files', () => {
  assert.strictEqual(repoName('Bookkeeping App!', '记账'), 'bookkeeping-app');
  assert.strictEqual(repoName('', '记账小程序', 'my notes'), 'my-notes');
  assert.match(repoName('记账'), /^project-\d{8}$/);
  assert.deepStrictEqual(parseRemote('https://github.com/a-b/c.d.git'), { owner: 'a-b', repo: 'c.d' });
  assert.deepStrictEqual(parseRemote('git@github.com:me/x'), { owner: 'me', repo: 'x' });
  assert.strictEqual(parseRemote('https://gitlab.com/me/x'), null);
  assert.ok(looksSecret('config/.env', Buffer.from('A=1')));
  assert.ok(looksSecret('app.js', Buffer.from('const k = "sk-abcdefghijklmnopqrstuvwxyz"')));
  assert.ok(!looksSecret('app.js', Buffer.from('const password = input.value')));
  assert.match(branchOf('r1'), /^super-agent\/[0-9a-f]{10}$/);
});

test('publishing a new project on GitHub is refused in the pilot', { skip }, async () => {
  const { root, hub, ghState, remote } = setup();
  const folder = path.join(root, '记账小程序');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'hello');
  fs.writeFileSync(path.join(folder, 'keys.txt'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n');
  await assert.rejects(hub.publish(folder, { name: 'bookkeeping', readme: '# 记账小程序\n' }), /试用期间不能写入 GitHub/);
});

test('publishing, delivering and merging a request are refused in the pilot', { skip }, async () => {
  const { root, hub, ghState, remote } = setup();
  const folder = path.join(root, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'index.html'), '<h1>old</h1>');
  fs.writeFileSync(path.join(folder, 'gone.txt'), 'bye');
  await assert.rejects(hub.publish(folder, { name: 'shop' }), /试用期间不能写入 GitHub/);
  await assert.rejects(hub.deliver(folder, 'req-1', { changes: [], title: '做一个商店首页', body: '说明' }), /试用期间不能写入 GitHub/);
  await assert.rejects(hub.merge('req-1'), /试用期间不能写入 GitHub/);
});

test('repository writes and cloning are refused; not signed in is said plainly', { skip }, async () => {
  const { root, hub, remote, env } = setup();
  const src = path.join(root, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'a.txt'), 'A');
  await assert.rejects(hub.publish(src, { name: 'old-repo' }), /试用期间不能写入 GitHub/);
  // The source repository already held the checkpoint before Super Agent took it over.
  fs.writeFileSync(path.join(src,'best.pt'),'synthetic checkpoint');
  await assert.rejects(hub.git(src, ['add', 'best.pt']), /试用期间不能写入 GitHub/);
  await assert.rejects(hub.git(src, ['commit', '-qm', 'upstream result']), /试用期间不能写入 GitHub/);
  await assert.rejects(hub.git(src, ['push', '-q', 'origin', 'HEAD']), /试用期间不能写入 GitHub/);
  const folder = path.join(root, 'taken');
  await assert.rejects(hub.clone({ owner: 'mvp', repo: 'old-repo' }, folder), /试用期间不能写入 GitHub/);

  fs.writeFileSync(path.join(env.FAKE_GH_DIR, 'state.json'), JSON.stringify({ loggedIn: false, prs: [], calls: [] }));
  hub.who = null;
  assert.deepStrictEqual(await hub.view(), { installed: true, login: null });
  await assert.rejects(hub.repos(), /请先登录 GitHub/);
});

test('conjoined API write methods are refused before GitHub lookup', { skip }, async t => {
  const { root, hub } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const method of ['-XPOST', '-XPUT', '-XPATCH', '-XDELETE', '--method=POST', '--method=PUT', '--method=PATCH', '--method=DELETE', '--method=post']) {
    await assert.rejects(hub.api(['repos/o/r/pulls', method]), /试用期间不能写入 GitHub/);
  }
});
