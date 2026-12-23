'use strict';
// 作品（src/works.js, works-site.js, works-share.js, renderer/works-page.js）: what counts as a work, what of a project a frame may read, what the
// person is told before anything is public, and that a link is one folder in one repository that comes and goes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const site = require('../src/works-site');
const { Works, wayOf } = require('../src/works');
const { WorksShare } = require('../src/works-share');
const { GitHub } = require('../src/github');
const { arrange } = require('../src/renderer/works-page');
const { when } = require('../src/renderer/work-face');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'works-'));
function put(dir, files) {
  for (const [name, text] of Object.entries(files)) { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  return dir;
}
const PAGE = '<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body><img src="a.svg"><script defer src="app.js"></script></body></html>';
const get = (url, headers = {}) => new Promise((done, bad) => http.get(url, { headers }, res => { let text = ''; res.on('data', c => { text += c; }).on('end', () => done({ status: res.statusCode, type: res.headers['content-type'], text })); }).on('error', bad));

function setup({ folders = [], requests = {}, docs = {}, studies = {}, ...more } = {}) {
  const dir = temp(), downloads = temp(), told = [], asked = [];
  const works = new Works({ dir, env: process.env, folders: () => folders, requests: async f => requests[f] || [], workState: async () => ({ applied_files: [] }),
    documents: { peek: id => docs[id] || null }, paperRoot: path.join(dir, 'papers'), paperTitle: s => s.paper.title,
    research: { peek: id => studies[id] || null, view: id => studies[id] }, labLine: require('../src/renderer/stage').labLine,
    designs: () => ({ designs: [] }), designImage: () => null, trialShot: () => null, downloads: () => downloads, log: () => {},
    tell: async (folder, text) => { told.push([folder, text]); return { created: { id: 'r9' }, reply: '' }; }, confirm: async q => { asked.push(q); return works.yes !== false; }, ...more });
  return { works, dir, downloads, told, asked };
}
const applied = (id, at, text = '做一个记账小程序') => ({ id, text, work: { applied: true, applied_at: at } });

test('a project is one work however often it changed; what is not delivered is not there', async () => {
  const folder = put(path.join(temp(), '记账'), { 'index.html': PAGE });
  const { works } = setup({ folders: [folder], requests: { [folder]: [applied('a', 1000), applied('b', 2000, '改成绿色'), { id: 'c', text: '还在做', work: { applied: false } }, { id: 'd', text: '论文' }] },
    docs: { d: { request: 'd', folder, status: 'running', template: 'writing', draft: {} } } });
  const list = await works.list();
  assert.deepEqual(list.map(w => [w.kind, w.title, w.count, w.at, w.fresh]), [['web', '记账', 2, 2000000, false]]);
  assert.ok(!JSON.stringify(list).includes(folder), 'no path leaves the main process');
});

test('a paper, a survey and a study become pages of their own, with nothing from them run as code', async () => {
  const folder = path.join(temp(), 'p'), dir = temp();
  put(path.join(dir, 'papers', 'w1', 'rev1'), { 'paper.md': '# 刹车更短\n\n摘要在这里，讲了什么 <script>alert(1)</script>\n\n![图一](fig1.svg)\n\n| 轮 | 米 |\n|---|---|\n| 1 | 0.8 |\n', 'fig1.svg': '<svg/>', 'main.pdf': '%PDF', 'bundle.json': '{}' });
  const verdict = value => [{ key: 'd', value, pass: value <= .6 }];
  const { works } = setup({ dir, paperRoot: path.join(dir, 'papers'), folders: [folder], requests: { [folder]: [{ id: 'w1' }, { id: 's1' }, { id: 'r1' }, { id: 'r2' }] },
    docs: { w1: { request: 'w1', folder, status: 'done', template: 'writing', updatedAt: 3e12, paper: { title: '刹车更短', bundle: { revision: 'rev1', files: ['paper.md', 'fig1.svg', 'main.pdf'], pdf: true } }, draft: {} },
      s1: { request: 's1', folder, status: 'done', template: 'survey', updatedAt: 2e12, goal: '选哪种传感器', draft: { chosen: '编码器', reason: '便宜', discarded: [{ title: '视觉', tradeoff: '慢' }], sources: ['https://example.com/a'] } } },
    studies: { r1: { request: 'r1', folder, status: 'done', updatedAt: 1e12, goal: '缩短刹车', best: 2, roadmap: { thresholds: [{ key: 'd', label: '刹车距离', target: .6 }] },
      rounds: [{ n: 1, title: '基线', verdict: verdict(.82) }, { n: 2, title: '前馈', verdict: verdict(.54) }] }, r2: { request: 'r2', folder, status: 'done', goal: 'x', rounds: [] } } });
  const list = await works.list();
  assert.deepEqual(list.map(w => [w.kind, w.look, w.title]), [['doc', 'paper', '刹车更短'], ['doc', 'book', '选哪种传感器'], ['chart', 'curve', '缩短刹车']]);
  const paper = (await works.get(list[0].id)).site(), html = paper.read('index.html').data.toString();
  assert.match(html, /<img src="fig1\.svg"/); assert.match(html, /<td>0\.8<\/td>/);
  assert.ok(!html.includes('<script>'), 'the words of a paper are words');
  assert.equal(paper.read('bundle.json'), null); assert.equal(paper.read('../w1/rev1/paper.md'), null);
  assert.match((await works.get(list[1].id)).site().read('index.html').data.toString(), /选了「编码器」[\s\S]*没选「视觉」[\s\S]*href="https:\/\/example\.com\/a"/);
  assert.deepEqual(list[2].points, [{ n: 1, value: .82 }, { n: 2, value: .54, best: true }]);
  const saved = await works.save(list[0].id);
  assert.equal(saved.name, '刹车更短.pdf');
});

test('a frame reads the page and its files, never keys, dot files, the set-up or a link out of the folder', async () => {
  const root = temp(), folder = put(path.join(root, 'p'), { 'index.html': PAGE, 'style.css': 'body{}', 'app.js': 'x', 'a.svg': '<svg/>', '.env': 'K=1', 'secret.json': '{}', 'package.json': '{}', 'main.py': 'x', 'node_modules/x/i.js': 'x', '.git/config.js': 'x' });
  put(root, { 'out.js': 'private' });
  fs.symlinkSync(path.join(root, 'out.js'), path.join(folder, 'link.js'));
  const s = site.folderSite(folder, 'index.html');
  assert.deepEqual(s.files().map(f => f.rel).sort(), ['a.svg', 'app.js', 'index.html', 'style.css']);
  const up = await site.serve(s);
  assert.equal((await get(up.origin + '/')).text, PAGE);
  for (const bad of ['/.env', '/secret.json', '/package.json', '/main.py', '/link.js', '/node_modules/x/i.js', '/.git/config.js', '/..%2fout.js', '/%2e%2e/out.js']) assert.equal((await get(up.origin + bad)).status, 404, bad);
  assert.equal((await get(up.origin + '/', { Host: 'evil.example:' + up.port })).status, 403);
  await up.close();
});

test('opened again it has the same address, so what the page kept is still there; only an open work may be framed', async () => {
  const folder = put(path.join(temp(), 'p'), { 'index.html': PAGE });
  const { works } = setup({ folders: [folder], requests: { [folder]: [applied('a', 1000)] } });
  const [w] = await works.list(), one = await works.start(w.id);
  assert.equal(one.state, 'ready');
  assert.ok(works.allows(one.url)); assert.ok(!works.allows('http://127.0.0.1:1/')); assert.ok(!works.allows('https://example.com/'));
  await works.close(w.id);
  assert.ok(!works.allows(one.url));
  assert.equal((await works.start(w.id)).url, one.url);
  works.stopAll();
});

test('a project with a build is built in a private copy, and opens from there', async () => {
  const folder = put(path.join(temp(), 'p'), { 'package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'node b.js' } }), 'b.js': "const fs=require('fs');fs.mkdirSync('dist');fs.writeFileSync('dist/index.html','<b>'+fs.existsSync('.env')+'</b>')", '.env': 'K=1' });
  fs.mkdirSync(path.join(folder, 'node_modules'));
  assert.equal(wayOf(folder, []).how, 'build');
  const states = [];
  const { works } = setup({ folders: [folder], requests: { [folder]: [applied('a', 1000)] }, onState: (id, st) => states.push(st.state) });
  const [w] = await works.list();
  assert.equal((await works.forPhone(w.id)).state, 'building');
  await works.builds.get(w.id).done;
  const { state, site: built } = await works.forPhone(w.id);
  assert.equal(state, 'ready');
  assert.equal(built.read('index.html').data.toString(), '<b>false</b>', 'keys do not go into the copy');
  assert.ok(!fs.existsSync(path.join(folder, 'dist')), 'the project folder is as it was');
});

test('before it is public: keys stop it, personal things are named', () => {
  const file = (rel, text) => ({ rel, data: Buffer.from(text) });
  const key = 'ghp_' + 'a'.repeat(36);
  assert.deepEqual(site.check([file('app.js', 'const t="' + key + '"')]).secrets, [{ file: 'app.js', kind: '密钥' }]);
  const found = site.check([file('index.html', '<p>找我 someone@mail.test 13912345678</p>'), file('login.js', 'const words = {password: "请输入密码"}')]);
  assert.deepEqual(found.secrets, []);
  assert.deepEqual(found.notes.map(n => [n.kind, n.file]), [['邮箱', 'index.html'], ['手机号', 'index.html'], ['密码或口令', 'login.js']]);
});

test('one file holds the whole page, or a zip when it cannot', () => {
  const folder = put(path.join(temp(), 'p'), { 'index.html': PAGE, 'style.css': 'b{background:url(a.svg)}', 'app.js': 'go()', 'a.svg': '<svg/>' });
  const one = site.single(site.folderSite(folder, 'index.html')).toString();
  assert.match(one, /<style>b\{background:url\("data:image\/svg\+xml;base64,/);
  assert.match(one, /<script defer src="data:text\/javascript;charset=utf-8;base64,/);
  assert.ok(!/(?:src|href)="(?!data:)/.test(one));
  put(folder, { 'app.js': "fetch('data.json')", 'data.json': '[]' });
  assert.equal(site.single(site.folderSite(folder, 'index.html')), null);
  assert.equal(site.pack(site.folderSite(folder, 'index.html')).subarray(0, 2).toString(), 'PK');
  assert.equal(site.rebase('<a href="/x.html"><img src="//cdn/x.png">', 'docs/index.html'), '<a href="../x.html"><img src="//cdn/x.png">');
});

test('a link: asked first, one folder of the user\'s own repository, brought up to date in place, and taken back', { skip: process.platform === 'win32' && 'the fake gh is a script' }, async () => {
  const root = temp(), gh = path.join(root, 'gh');
  fs.mkdirSync(gh);
  const env = { ...process.env, FAKE_GH_DIR: gh };
  const github = new GitHub({ toolsDir: path.join(root, 'tools'), store: path.join(root, 'github.json'), env, resolve: async () => ({ file: path.join(__dirname, 'fake-gh.js'), path: process.env.PATH }) });
  const folder = put(path.join(root, 'ledger'), { 'index.html': PAGE, 'style.css': 'body{}', 'app.js': 'v1', 'notes.md': 'mine' });
  const requests = { [folder]: [applied('a', 1000)] };
  const { works, asked } = setup({ folders: [folder], requests });
  works.sharing = new WorksShare({ github, dir: path.join(root, 'public'), repo: () => works.data.repo, keepRepo: n => { works.data.repo = n; }, wait: async () => {} });
  const [w] = await works.list(), repo = path.join(gh, 'repos', 'super-agent-works.git');
  const show = f => execFileSync('git', ['--git-dir=' + repo, 'show', 'main:' + f], { encoding: 'utf8' });
  works.yes = false;
  assert.deepEqual(await works.share(w.id), { canceled: true });
  assert.ok(!fs.existsSync(repo), 'nothing is made without the yes');
  works.yes = true;
  const made = await works.share(w.id);
  assert.match(made.url, /^https:\/\/mvp\.github\.io\/super-agent-works\/ledger-[0-9a-f]{6}\/$/);
  assert.equal(made.live, true);
  const slug = made.url.split('/').at(-2);
  assert.match(show(slug + '/index.html'), /href="\.\/style\.css"/);
  assert.throws(() => show(slug + '/notes.md'), 'only what a page uses goes up');
  assert.deepEqual(asked.map(q => [q.again, q.count]), [[false, 3], [false, 3]]);

  put(folder, { 'app.js': 'v2' }); fs.rmSync(path.join(folder, 'style.css'));
  requests[folder].push(applied('b', 5000));
  assert.equal((await works.list())[0].shared.old, true);
  assert.equal((await works.share(w.id)).url, made.url);
  assert.equal(show(slug + '/app.js'), 'v2');
  assert.throws(() => show(slug + '/style.css'));
  await works.takeBack(w.id);
  assert.throws(() => show(slug + '/index.html'));
  assert.equal((await works.list())[0].shared, null);
  assert.ok(!fs.existsSync(path.join(root, 'public')));
});

test('a sentence goes to the project it belongs to', async () => {
  const folder = put(path.join(temp(), '记账'), { 'index.html': PAGE });
  const { works, told } = setup({ folders: [folder], requests: { [folder]: [applied('a', 1000)] } });
  const [w] = await works.list();
  await works.say(w.id, ' 按钮大一点 ');
  assert.deepEqual(told, [[folder, '改一下作品「记账」：按钮大一点']]);
  await assert.rejects(works.say(w.id, ' '));
  await assert.rejects(works.get('nope'));
});

test('the shelf: every work has one niche, the newest the big one, standing ones the tall niches', () => {
  const w = (id, look) => ({ id, look, kind: look ? 'doc' : 'web' });
  for (let n = 1; n <= 16; n++) {
    const items = Array.from({ length: n }, (_, i) => w(i, i % 3 ? null : 'paper')), shelves = arrange(items);
    assert.deepEqual(shelves.flat().filter(s => s.item).map(s => s.item.id).sort((a, b) => a - b), items.map(i => i.id));
    assert.equal(shelves[0][0].item.id, 0);
  }
  for (const n of [4, 5, 6, 7]) assert.ok(arrange(Array.from({ length: n }, (_, i) => w(i))).flat().every(s => s.item), 'no empty niche with ' + n);
  assert.equal(arrange([w(0), w(1), w(2, 'paper')])[0][1].item.id, 2);
  const now = new Date(2026, 11, 22, 15).getTime();
  assert.deepEqual([now - 60000, now - 5 * 3600000, now - 20 * 3600000, new Date(2026, 11, 20).getTime(), new Date(2026, 11, 1).getTime(), new Date(2025, 0, 2).getTime()].map(t => when(t, now)), ['刚才', '5 小时前', '昨天', '周日', '12月1日', '2025年1月2日']);
});

test('a picture that did not come out is taken again; one that never does leaves nothing behind', async () => {
  const folder = put(path.join(temp(), '记账'), { 'index.html': PAGE });
  let asked = 0, good = 3;
  const { works, dir } = setup({ folders: [folder], requests: { [folder]: [applied('a', 1000)] }, shotPause: 1,
    capture: async () => { if (++asked < good) throw new Error('UnknownVizError'); return Buffer.from('jpeg'); } });
  const [w] = await works.list();
  good = 9;
  assert.equal(await works.shot(w.id), null);
  assert.equal(asked, 3, 'it stops trying');
  assert.equal(fs.existsSync(path.join(dir, 'shots')), false);
  good = 6;
  assert.equal(await works.shot(w.id), 'data:image/jpeg;base64,' + Buffer.from('jpeg').toString('base64'));
  assert.equal(asked, 6);
  await works.shot(w.id);
  assert.equal(asked, 6, 'the one on disk is used');
  for (const f of fs.readdirSync(path.join(dir, 'shots'))) fs.writeFileSync(path.join(dir, 'shots', f), '');
  good = 0;
  assert.ok(await works.shot(w.id), 'an empty file is not a picture');
  assert.equal(asked, 7);
});
