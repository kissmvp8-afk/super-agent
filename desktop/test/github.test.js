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

test('the model table joins a normal project PR while checkpoints and private training output stay on the machine',{skip},async t=>{
  const {root,hub,remote}=setup();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'directions');fs.mkdirSync(project);
  const files=require('../src/vault-files');
  const table='## 模型\n| 方向 | 轮次 | SHA-256 |\n|---|---|---|\n| Actor | 1 | first |';
  files.write(project,['.super-agent','models.md'],table,{managed:true});
  for(const parts of [['.super-agent','model.pt'],['.super-agent-run','run','run.log'],['.super-agent','literature','paper.pdf']])files.write(project,parts,'private');
  await hub.publish(project,{name:'directions'});
  const tree=ref=>execFileSync('git',['--git-dir='+remote('directions'),'ls-tree','-r','--name-only',ref],{encoding:'utf8'});
  assert.match(tree('main'),/\.super-agent\/models\.md/);assert.doesNotMatch(tree('main'),/\.pt|\.pdf|run\.log/);
  files.write(project,['.super-agent','models.md'],table.replace('first','updated'),{managed:true});
  const pr=await hub.deliver(project,'room',{changes:[],title:'研究层模型清单',body:'更新清单'});
  assert.match(show(remote('directions'),pr.branch,'.super-agent/models.md'),/updated/);
  assert.match(show(remote('directions'),'main','.super-agent/models.md'),/first/);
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

test('a new project goes on GitHub: private repository, first version pushed, keys left out', { skip }, async () => {
  const { root, hub, ghState, remote } = setup();
  const folder = path.join(root, '记账小程序');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'hello');
  fs.writeFileSync(path.join(folder, 'keys.txt'), '-----BEGIN RSA PRIVATE KEY-----\nabc\n');
  fs.mkdirSync(path.join(remote('bookkeeping'), '..'), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', remote('bookkeeping')]);   // the name is taken: -2
  const { link, left } = await hub.publish(folder, { name: 'bookkeeping', readme: '# 记账小程序\n' });
  assert.strictEqual(link.repo, 'bookkeeping-2');
  assert.strictEqual(link.branch, 'main');
  assert.deepStrictEqual(left, ['keys.txt']);
  assert.ok(ghState().calls.some(c => c.includes('private=true')));
  assert.strictEqual(show(remote('bookkeeping-2'), 'main', 'notes.txt'), 'hello');
  assert.match(show(remote('bookkeeping-2'), 'main', 'README.md'), /记账小程序/);
  assert.throws(() => show(remote('bookkeeping-2'), 'main', 'keys.txt'));
  assert.match(fs.readFileSync(path.join(folder, '.gitignore'), 'utf8'), /\/keys\.txt/);
  assert.deepStrictEqual(hub.link(folder), link);
  // the author is the user's GitHub login
  const author = execFileSync('git', ['--git-dir=' + remote('bookkeeping-2'), 'log', '-1', '--format=%an <%ae>', 'main'], { encoding: 'utf8' }).trim();
  assert.strictEqual(author, 'mvp <42+mvp@users.noreply.github.com>');
});

test('a request becomes a pull request; a later change adds to it; 合并 brings the folder up to date', { skip }, async () => {
  const { root, hub, ghState, remote } = setup();
  const folder = path.join(root, 'shop');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'index.html'), '<h1>old</h1>');
  fs.writeFileSync(path.join(folder, 'gone.txt'), 'bye');
  await hub.publish(folder, { name: 'shop' });
  const before = fs.readFileSync(path.join(folder, 'index.html'), 'utf8');

  const ws = new Workspace(path.join(root, 'work'));
  await ws.create(folder);
  assert.ok(ws.base().projectHead);
  fs.writeFileSync(path.join(ws.files, 'index.html'), '<h1>new</h1>');
  fs.writeFileSync(path.join(ws.files, 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(ws.files, '.env'), 'TOKEN=1');   // left out by the project's .gitignore already
  fs.writeFileSync(path.join(ws.files, 'config.js'), 'module.exports = "ghp_' + 'a'.repeat(36) + '"');
  fs.rmSync(path.join(ws.files, 'gone.txt'));
  await ws.commit('模块 1');
  let d = await ws.deliverable();
  let pr = await hub.deliver(folder, 'req-1', { changes: d.files, base: d.base, title: '做一个商店首页', body: '说明' });
  assert.strictEqual(pr.state, 'open');
  assert.strictEqual(pr.number, 1);
  assert.deepStrictEqual(pr.left.map(l => l.path), ['config.js']);
  assert.deepStrictEqual(pr.files.map(f => f.status + f.path).sort(), ['Agone.txt'.replace('A', 'D'), 'Aapp.js', 'Mindex.html'].sort());
  assert.strictEqual(show(remote('shop'), pr.branch, 'index.html'), '<h1>new</h1>');
  assert.strictEqual(show(remote('shop'), 'main', 'index.html'), '<h1>old</h1>');   // the default branch waits for 合并
  assert.strictEqual(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'), before);   // and the folder is untouched

  const approved = await hub.refresh('req-1');
  // one more change of the same request goes into the same pull request
  fs.writeFileSync(path.join(ws.files, 'app.js'), 'console.log(2)');
  await ws.commit('一句话修改');
  d = await ws.deliverable();
  pr = await hub.deliver(folder, 'req-1', { changes: d.files, base: d.base, title: '做一个商店首页' });
  assert.strictEqual(pr.number, 1);
  assert.strictEqual(ghState().prs.length, 1);
  assert.strictEqual(show(remote('shop'), pr.branch, 'app.js'), 'console.log(2)');

  await assert.rejects(hub.merge('req-1', approved), /提案已失效/);
  const latest = await hub.refresh('req-1');
  assert.notEqual(latest.targetDigest, approved.targetDigest);
  await assert.rejects(hub.merge('req-1', { ...latest, targetDigest: approved.targetDigest }), /提案已失效/);
  assert.strictEqual(show(remote('shop'), 'main', 'index.html'), '<h1>old</h1>');
  const { pr: merged, synced } = await hub.merge('req-1', latest);
  assert.strictEqual(merged.state, 'merged');
  assert.ok(synced.updated);
  assert.strictEqual(fs.readFileSync(path.join(folder, 'index.html'), 'utf8'), '<h1>new</h1>');
  assert.ok(!fs.existsSync(path.join(folder, 'gone.txt')));
  assert.ok(!fs.existsSync(path.join(folder, 'config.js')));
  assert.throws(() => execFileSync('git', ['--git-dir=' + remote('shop'), 'rev-parse', '--verify', 'refs/heads/' + pr.branch], { stdio: 'ignore' }));

  // after the merge, a later change starts from the merged version and opens a new pull request with only what is new
  await ws.markDelivered(folder, d.head, await hub.head(folder));
  fs.writeFileSync(path.join(ws.files, 'index.html'), '<h1>newer</h1>');
  await ws.commit('又一句话');
  d = await ws.deliverable();
  assert.deepStrictEqual(d.files.map(f => f.path), ['index.html']);
  pr = await hub.deliver(folder, 'req-1', { changes: d.files, base: d.base, title: '再改一下' });
  assert.strictEqual(pr.number, 2);
  assert.strictEqual(show(remote('shop'), pr.branch, 'app.js'), 'console.log(2)');
});

test('an existing repository is taken over by cloning it; not signed in is said plainly', { skip }, async () => {
  const { root, hub, remote, env } = setup();
  const src = path.join(root, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'a.txt'), 'A');
  await hub.publish(src, { name: 'old-repo' });
  // The source repository already held the checkpoint before Super Agent took it over.
  fs.writeFileSync(path.join(src,'best.pt'),'synthetic checkpoint');
  await hub.git(src,['add','best.pt']);await hub.git(src,['commit','-qm','upstream result']);await hub.git(src,['push','-q','origin','HEAD']);
  const list = await hub.repos();
  assert.deepStrictEqual(list.map(r => r.fullName), ['mvp/old-repo']);
  const folder = path.join(root, 'taken');
  const link = await hub.clone(list[0], folder);
  assert.strictEqual(link.repo, 'old-repo');
  assert.equal(fs.existsSync(path.join(folder,'best.pt')),false);
  assert.deepEqual(link.assets.map(a=>[a.path,a.size]),[['best.pt',20]]);
  assert.strictEqual(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'A');
  assert.ok(remote);

  fs.writeFileSync(path.join(env.FAKE_GH_DIR, 'state.json'), JSON.stringify({ loggedIn: false, prs: [], calls: [] }));
  hub.who = null;
  assert.deepStrictEqual(await hub.view(), { installed: true, login: null });
  await assert.rejects(hub.repos(), /请先登录 GitHub/);
});

test('the signed-in token is read for survey searches, remembered, and null once signed out', { skip }, async t => {
  const { root, hub, ghState } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const token = await hub.token();
  assert.equal(token, 'gho_' + 'f'.repeat(36));
  assert.equal(await hub.token(), token);
  assert.equal(ghState().calls.filter(c => c === 'auth token --hostname github.com').length, 1, 'remembered, not asked again');
  const state = ghState(); state.loggedIn = false;
  fs.writeFileSync(path.join(root, 'gh', 'state.json'), JSON.stringify(state));
  assert.equal(await hub.token({ fresh: true }), null);
});

test('merge rechecks both GitHub refs and refuses stale or missing confirmation before any PUT', async t => {
  const { root, hub } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = 'a'.repeat(40), head = 'b'.repeat(40);
  hub._setPr('req', { owner: 'org', repo: 'project', number: 7, state: 'open', base, head });
  let remote = { base: { sha: base }, head: { sha: head }, state: 'open' };
  const calls = [];
  hub.api = async args => { calls.push(args); return remote; };
  const approved = await hub.refresh('req');
  assert.equal(approved.targetDigest, require('../src/target-digest').codeTarget(base, head));
  await assert.rejects(hub.merge('req'), /提案已失效/);
  for (const ref of ['base', 'head']) {
    remote[ref].sha = 'c'.repeat(40);
    await assert.rejects(hub.merge('req', approved), /提案已失效/);
    remote[ref].sha = ref === 'base' ? base : head;
  }
  remote = null;
  await assert.rejects(hub.merge('req', approved), /提案已失效/);
  assert.ok(calls.every(args => args.length === 1 && args[0] === 'repos/org/project/pulls/7'));
});
