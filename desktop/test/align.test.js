'use strict';
// 总管主动对齐 (align.js, workspace.js takeIn, worker.js takeProject, github.js): one part of a project changes, the rest is brought in line.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Aligner, parseAffected, chatWords } = require('../src/align');
const { Workspace } = require('../src/workspace');
const { Worker } = require('../src/worker');
const { GitHub } = require('../src/github');
const { stopBackend, removeDir } = require('./cleanup');
const { Backend, findPython, repositoryRoot } = require('../src/backend');

const temp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-align-')); t.after(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })); return d; };
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

async function twoRequests(t) {
  const root = temp(t), project = path.join(root, 'project');
  write(project, 'shared.txt', LINES);
  write(project, 'old.txt', 'old\n');
  const a = Workspace.for(path.join(root, 'work'), 'a'), b = Workspace.for(path.join(root, 'work'), 'b');
  await a.create(project); await b.create(project);
  return { root, project, a, b, backup: path.join(root, 'backup') };
}

test('what another request delivered is taken in; only this request\'s own changes are delivered afterwards', async t => {
  const { project, a, b, backup } = await twoRequests(t);
  write(a.files, 'shared.txt', LINES.replace('one', 'ONE')); write(a.files, 'new-a.txt', 'a\n'); fs.rmSync(path.join(a.files, 'old.txt'));
  await a.commit('a');
  write(b.files, 'shared.txt', LINES.replace('seven', 'SEVEN')); write(b.files, 'new-b.txt', 'b\n');
  await b.commit('b');
  const done = await a.apply(project, backup, { proposal: await a.propose(project) });
  const taken = await b.takeIn(project, done.files);
  assert.equal(taken.state, 'clean');
  assert.deepEqual(taken.files.sort(), ['new-a.txt', 'old.txt', 'shared.txt']);
  assert.deepEqual(taken.both, ['shared.txt']);
  assert.equal(read(b.files, 'new-a.txt'), 'a\n');
  assert.deepEqual((await b.changes()).files.map(f => f.status + f.path).sort(), ['Anew-b.txt', 'Mshared.txt']);
  await b.apply(project, backup, { proposal: await b.propose(project) });   // was refused before: 「相关文件被改过」
  assert.equal(read(project, 'shared.txt'), LINES.replace('one', 'ONE').replace('seven', 'SEVEN'));
  assert.equal(fs.existsSync(path.join(project, 'old.txt')), false);
  assert.equal((await b.takeIn(project, ['shared.txt'])).state, 'same');
});

test('a clash waits in the finished module\'s lane; the request keeps its own starting point until that lane is merged', async t => {
  const { project, a, b, backup } = await twoRequests(t);
  write(a.files, 'shared.txt', LINES.replace('one', 'A')); await a.commit('a');
  write(await b.lane(0), 'shared.txt', LINES.replace('one', 'B')); await b.laneCommit(0, 'b'); await b.integrate(0, 'b');
  const { files } = await a.apply(project, backup, { proposal: await a.propose(project) });
  const clash = await b.takeIn(project, files);
  assert.equal(clash.state, 'conflict');
  assert.deepEqual(clash.files, ['shared.txt']);
  await b.holdConflict(0, clash);
  assert.match(read(b.laneDir(0), 'shared.txt'), /<<<<<<<[\s\S]*=======[\s\S]*>>>>>>>/);
  assert.equal(read(b.files, 'shared.txt'), LINES.replace('one', 'B'));
  assert.deepEqual((await b.changes()).files.map(f => f.path), ['shared.txt']);
  assert.equal((await b.takeIn(project, files)).state, 'later');
  write(b.laneDir(0), 'shared.txt', LINES.replace('one', 'A and B')); await b.laneCommit(0, 'both');
  assert.ok((await b.integrate(0, 'both')).commit);
  await b.apply(project, backup, { proposal: await b.propose(project) });
  assert.equal(read(project, 'shared.txt'), LINES.replace('one', 'A and B'));
});

test('keys, ignored folders and links of the project are never taken in', async t => {
  const { project, b } = await twoRequests(t);
  write(project, '.env', 'KEY=1\n'); write(project, 'node_modules/x/i.js', '1\n'); write(project, 'ok.txt', 'ok\n');
  const files = ['.env', 'node_modules/x/i.js', '../outside.txt', 'ok.txt'];
  if (process.platform !== 'win32') { fs.symlinkSync('/etc/hostname', path.join(project, 'link.txt')); files.push('link.txt'); }
  assert.deepEqual((await b.takeIn(project, files)).files, ['ok.txt']);
});

test('the worker: a resting request takes it in now, one at work at its next step, a note survives a restart', async t => {
  const { root, project, a, b, backup } = await twoRequests(t);
  write(a.files, 'new-a.txt', 'a\n'); await a.commit('a');
  const { files } = await a.apply(project, backup, { proposal: await a.propose(project) });
  const seen = [];
  const make = () => new Worker({ call: async method => (method === 'work.next' ? { action: 'finished' } : method === 'work.interrupted' ? { steps: [] } : null),
    workRoot: path.join(root, 'work'), onOutside: r => seen.push(r.state) });
  assert.equal(await make().takeProject(project, 'nobody', { files }), null);
  assert.equal((await make().takeProject(project, 'b', { files, what: 'A' })).state, 'clean');
  assert.equal(b.outside(), null);
  write(project, 'later.txt', '1\n');
  b.noteOutside({ files: ['later.txt'] });   // noted, then the app was closed
  const worker = make();
  await worker.begin(project, 'b');
  assert.equal(read(b.files, 'later.txt'), '1\n');
  assert.deepEqual(seen, ['clean', 'clean']);
  assert.equal(await worker.catchUp(project, 'b'), null);
});

// Two requests against the real backend, with a program that writes what the test says. Each outline has one module.
async function twoAtWork(t, write) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-align-')), project = path.join(root, 'project');
  fs.mkdirSync(project); fs.writeFileSync(path.join(project, 'shared.txt'), LINES);
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(root, 'data') });
  // the backend goes first: on Windows its open database keeps the folder from being removed, and a backend left running never lets the tests end
  t.after(async () => { await stopBackend(backend); await removeDir(root); });
  const call = (method, params) => backend.request(method, { folder: project, ...params });
  const add = async text => {
    const { id } = await call('request.submit', { text });
    const version = await call('outline.edit', { request: id, outline: { goal: text, modules: [{ name: text + '模块', what: text, folder: 'm', level: 'normal',
      criteria: [{ text: '能用', check: 'auto' }], dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } } }] } });
    await call('outline.approve', { request: id, version: version.version, digest: version.digest });
    await call('work.start', { request: id });
    return id;
  };
  const clashes = [];
  const worker = new Worker({ call, workRoot: path.join(root, 'work'), secretOf: () => null, onOutside: r => clashes.push(r),
    run: async (_id, prompt, options) => {
      if (options.mode === 'review') return { tail: '<<<REVIEW_JSON\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"看过了"}]}\nREVIEW_JSON>>>' };
      await write(prompt, options.cwd);
      return { tail: '<<<RESULT_JSON\n{"summary":"做好了","how_to_try":"看"}\nRESULT_JSON>>>' };
    } });
  const deliver = async id => { const ws = worker.workspace(id); const r = await ws.apply(project, path.join(root, 'backup', id), { proposal: await ws.propose(project) }); await call('work.applied', { request: id, files: r.files }); return r.files; };
  return { root, project, call, add, worker, clashes, deliver };
}

test('a finished request that clashes goes back to its writer with both sides, and is then delivered with both', async t => {
  const prompts = [];
  const box = await twoAtWork(t, async (prompt, cwd) => {
    prompts.push(prompt);
    const now = read(cwd, 'shared.txt');
    write(cwd, 'shared.txt', now.includes('<<<<<<<') ? LINES.replace('one', 'A and B') : LINES.replace('one', prompt.includes('甲') ? 'A' : 'B'));
  });
  const a = await box.add('甲'), b = await box.add('乙');
  await box.worker.begin(box.project, a); await box.worker.begin(box.project, b);
  assert.equal((await box.call('work.state', { request: b })).finished, true);
  const files = await box.deliver(a);
  const result = await box.worker.takeProject(box.project, b, { files, what: '「甲」交付了的改动' });
  assert.equal(result.state, 'conflict');
  assert.equal(result.module.name, '乙模块');
  assert.equal(box.clashes.length, 1);
  assert.equal((await box.call('work.state', { request: b })).finished, false);
  await box.call('work.start', { request: b });
  await box.worker.begin(box.project, b);
  assert.match(prompts.at(-1), /「甲」交付了的改动和它改到了同一处：shared\.txt/);
  assert.equal((await box.call('work.state', { request: b })).finished, true);
  await box.deliver(b);
  assert.equal(read(box.project, 'shared.txt'), LINES.replace('one', 'A and B'));
});

test('a request at work hears of the change while its module is being written, and has the new files by the end', async t => {
  let release, started; const gate = new Promise(r => { release = r; }), begun = new Promise(r => { started = r; });
  let inbox = '';
  const box = await twoAtWork(t, async (prompt, cwd) => {
    if (prompt.includes('甲')) { write(cwd, 'api.js', 'export const v = 2;\n'); return; }
    started(); await gate;
    inbox = read(cwd, '.super-agent-board/inbox.md');
    write(cwd, 'page.js', 'page\n');
  });
  const a = await box.add('甲'), b = await box.add('乙');
  await box.worker.begin(box.project, a);
  const running = box.worker.begin(box.project, b);
  await begun;
  const files = await box.deliver(a);
  assert.deepEqual(await box.worker.takeProject(box.project, b, { files }), { state: 'queued' });
  await box.call('work.align', { request: b, notes: [{ module: 0, text: '接口改成了 v2' }] });
  await box.worker.refreshBoards(b);
  release(); await running;
  assert.match(inbox, /项目总管（同项目的别处有变化）[\s\S]*接口改成了 v2/);
  const ws = box.worker.workspace(b);
  assert.equal(read(ws.files, 'api.js'), 'export const v = 2;\n');
  assert.deepEqual((await ws.changes()).files.map(f => f.path), ['page.js']);
  const message = (await box.call('work.state', { request: b })).messages[0];
  assert.deepEqual([message.from_name, message.role], ['项目总管', 'coordinator']);
});

const change = { request: 'a', what: '交付了', title: '登录页', detail: '接口改成 /v2', files: ['api.js'] };
const TARGETS = () => [{ id: 'b', title: '订单页', code: true, kind: 'work', plain: '正在做', modules: [{ index: 0, name: '列表', what: '' }] },
  { id: 'c', title: '报表', kind: 'later', plain: '没开工', modules: [] }, { id: 'd', title: '写论文', kind: 'floor', plain: '正在做', modules: [] },
  { id: 'e', title: '首页', code: true, kind: 'done', plain: '做好', modules: [] }, { id: 'a', title: '登录页', code: true, kind: 'done', modules: [] }];

function aligner(t, answer, extra = {}) {
  const log = { took: [], notes: [], mail: [], said: [], asked: 0 };
  const file = path.join(temp(t), 'notes.json');
  const make = () => new Aligner({ file, targets: async () => TARGETS(), takeProject: async (_f, r) => { log.took.push(r); return { state: 'clean' }; },
    note: async (_f, r, n) => log.notes.push([r, n]), mail: async (_f, r, x) => { log.mail.push([r, x]); return true; },
    ask: async (_f, p) => { log.asked++; log.prompt = p; if (answer instanceof Error) throw answer; return answer; }, goOn: async () => true,
    say: (_f, text) => log.said.push(text), ...extra });
  return { log, make, it: make() };
}

test('one change: code goes to every work copy but its own, notes only to who is affected, one line in the chat', async t => {
  const { log, it, make } = aligner(t, '好的 {"affected":[{"request":"b","module":0,"say":"接口改成 /v2，调用处跟着改"},{"request":"b","module":0,"say":"重复"},'
    + '{"request":"c","module":7,"say":"按 /v2 来"},{"request":"d","module":null,"say":"第三章写 /v2"},{"request":"e","module":null,"say":"不该提醒"},{"request":"zz","say":"?"}]}');
  await it.changed('/p', change);
  assert.deepEqual(log.took, ['b', 'e']);
  assert.equal(log.notes.length, 1);
  assert.deepEqual(log.notes[0][0], 'b');
  assert.equal(log.notes[0][1][0].module, 0);
  assert.match(log.notes[0][1][0].text, /「登录页」交付了：接口改成 \/v2/);
  assert.equal(log.mail[0][0], 'd');
  assert.equal(log.said.length, 1);
  assert.match(log.said[0], /「订单页」：已提醒它：.*\n- 「报表」：开工时会带上/s);
  assert.doesNotMatch(log.prompt, /"request":"e"/);
  const again = make();   // after a restart, what was kept goes along when that work begins, once
  await again.begun('/p', 'c'); await again.begun('/p', 'c');
  assert.deepEqual(log.notes.slice(1).map(([r, n]) => [r, n[0].module]), [['c', null]]);
});

test('nothing affected, no AI, or a broken answer: the code still goes, and the chat stays quiet', async t => {
  for (const answer of ['{"affected":[]}', null, 'not json {', new Error('offline')]) {
    const { log, it } = aligner(t, answer);
    await it.changed('/p', change);
    assert.deepEqual(log.took, ['b', 'e']);
    assert.deepEqual(log.said, []);
  }
  const alone = aligner(t, '{}', { targets: async () => [] });
  await alone.it.changed('/p', change);
  assert.equal(alone.log.asked, 0);
});

test('a clash is said once, with whether it goes on by itself; a decision only sends notes', async t => {
  const { log, it } = aligner(t, '{"affected":[]}', { goOn: async () => false });
  await it.clashed({ folder: '/p', request: 'b', what: '「登录页」交付了的改动', module: { index: 0, name: '列表' }, title: '订单页' });
  assert.match(log.said[0], /已让「列表」把两边合好，点开那条需求按「继续」/);
  await it.changed('/p', { request: null, what: '新决定', title: '金额一律用分', detail: '' });
  assert.deepEqual(log.took, []);
  assert.equal(parseAffected('{"affected":"x"}', TARGETS()).length, 0);
  assert.equal(chatWords(change, []), null);
});

test('a pull request merged on GitHub\'s page: the next change opens a new one; after the project moved on the branch says so',
  { skip: process.platform === 'win32' && 'the fake gh needs a Unix shell' }, async t => {
    const root = temp(t), gh = path.join(root, 'gh'), folder = path.join(root, 'shop'); fs.mkdirSync(gh);
    const fake = path.join(__dirname, 'fake-gh.js'); fs.chmodSync(fake, 0o755);
    const hub = new GitHub({ toolsDir: path.join(root, 'tools'), store: path.join(root, 'github.json'), env: { ...process.env, FAKE_GH_DIR: gh },
      resolve: async () => ({ file: fake, path: process.env.PATH }), platform: 'linux' });
    write(folder, 'shared.txt', LINES);
    await hub.publish(folder, { name: 'shop' });
    const a = Workspace.for(path.join(root, 'work'), 'a'), b = Workspace.for(path.join(root, 'work'), 'b');
    await a.create(folder); await b.create(folder);
    const send = async (id, ws) => { const d = await ws.deliverable(); return hub._setPr(id, { ...await hub.deliver(folder, id, { changes: d.files, base: d.base, title: id }), work: d.head }); };
    write(a.files, 'shared.txt', LINES.replace('one', 'ONE')); await a.commit('a'); await send('a', a);
    write(b.files, 'shared.txt', LINES.replace('seven', 'SEVEN')); await b.commit('b'); await send('b', b);
    assert.deepEqual(hub.openPrs().map(p => p.request).sort(), ['a', 'b']);
    await hub.merge('a', await hub.refresh('a'));
    assert.equal((await b.takeIn(folder, [])).state, 'clean');   // found from the project's own git
    const pr = await send('b', b);
    assert.equal(pr.number, 2);
    const remote = path.join(gh, 'repos', 'shop.git'), git = (...args) => execFileSync('git', ['--git-dir=' + remote, ...args], { encoding: 'utf8' });
    git('merge-base', '--is-ancestor', 'main', pr.branch);   // throws when it is not
    assert.deepEqual(git('diff', '--name-only', 'main', pr.branch).trim().split('\n'), ['shared.txt']);
    assert.equal(git('show', pr.branch + ':shared.txt'), LINES.replace('one', 'ONE').replace('seven', 'SEVEN'));
    // merged on the web page, unseen; the sentence said afterwards is only what is new, in a new pull request
    const state = JSON.parse(read(gh, 'state.json'));
    git('update-ref', 'refs/heads/main', git('rev-parse', pr.branch).trim());
    Object.assign(state.prs[1], { merged: true, state: 'closed' }); write(gh, 'state.json', JSON.stringify(state));
    write(b.files, 'more.txt', 'more\n'); await b.commit('tweak');
    assert.equal((await hub.refresh('b')).state, 'merged');
    await hub.sync(folder);
    await b.markDelivered(folder, hub.pr('b').work, await hub.head(folder));
    const next = await send('b', b);
    assert.equal(next.number, 3);
    assert.deepEqual(next.files.map(f => f.path), ['more.txt']);
  });
