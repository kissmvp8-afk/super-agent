'use strict';
// 导出项目归档 (src/project-export.js): a project with decisions, evidence, works and a memory, with made-up keys and this computer's paths
// written wherever a person or an AI may have written them, packed for real, unpacked by another program and read back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore } = require('../src/project-store');
const { Works } = require('../src/works');
const { build, verify, register, SCHEMA, SCHEMA_VERSION } = require('../src/project-export');

// Invented, and put together here so that no scanner takes this file for a leak.
const KEYS = {
  model: 'sk-' + 'madeup0'.repeat(4), cloud: 'AKIA' + 'MADEUP00MADEUP00', github: 'ghp_' + 'MadeUp00'.repeat(5), word: 'horse-battery-7', spoken: 'tortoise-wheel-9', zh: 'lantern-river-3',
  inField: 'copper-kettle-5', bearer: 'bWFkZXVwLWJlYXJlci10b2tlbg', env: 'madeup-env-value-11', login: 'paperplane42', pem: 'TUFERVVQS0VZTUFERVVQ', cut: 'Q1VUT0ZGTUFERVVQS0VZ',
};
const pem = '-----BEGIN PRIVATE KEY-----\n' + KEYS.pem + '\n-----END PRIVATE KEY-----';
const MAIL = 'lin@madeup-lab.cn', PHONE = '13912345678', HOST = 'gpu7.madeup.internal', UNUSUAL = '/实验记录/林工/曲线.csv';

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-export-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, '林工 的家'), folder = path.join(home, '刹车 实验');
  const put = (at, files) => { for (const [name, data] of Object.entries(files)) { const f = path.join(at, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } };
  put(folder, { 'index.html': '<!doctype html><title>面板</title><link rel="stylesheet" href="style.css"><script src="app.js"></script><p>联系 ' + MAIL + '</p>', 'style.css': 'body{color:#333}',
    'app.js': 'const token = nextToken();\nconst api = { key: "' + KEYS.model + '" };\n// 数据在 ' + folder + '/raw\n', 'photo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff]),
    'data.json': JSON.stringify({ password: KEYS.inField, rows: [1, 2] }), '.env': 'API_KEY=' + KEYS.env, 'src/train.py': 'print(1)' });
  const store = new ProjectStore(path.join(root, 'projects.json'));
  store.saveMemory(folder, { addDecision: '验收看刹车距离，不看速度' });
  store.saveMemory(folder, { addDecision: '原始曲线放在 ' + UNUSUAL + ' ，机器是 ' + HOST });
  store.projects[folder].memory.index += '\n- 训练机的 password="' + KEYS.word + '"';   // from before the app refused such a line
  const say = (text, role = 'user') => store.appendMessage(folder, { role, text });
  say('登录那台机器：ssh root@' + HOST + '，密码：' + KEYS.spoken + '\n出问题写信到\n' + MAIL + ' 或打 ' + PHONE);
  say('password="' + KEYS.word + '"，备用的是 token: ' + KEYS.zh);
  say('curl -H "Authorization: Bearer ' + KEYS.bearer + '" https://api.example.com/v1?access_token=' + KEYS.login, 'coordinator');
  say('报错全文：\n' + pem + '\nexport DEPLOY_TOKEN=' + KEYS.env + '\n截到一半 -----BEGIN RSA PRIVATE KEY-----\n' + KEYS.cut);
  say('看图 ![曲线](https://tracker.example.com/p.png) <img src=https://tracker.example.com/q.png> 和半个字符 \ufffd');
  const decisionLog = require('../src/decision-log').create({ file: path.join(root, 'decisions.json'), now: () => Date.UTC(2026, 11, 28) });
  decisionLog.add(folder, { message: '用前馈还是反馈？', buttons: ['前馈', '反馈'], defaultId: 0 }, 1);
  const lab = { folder, request: 'lab', goal: '缩短刹车距离', status: 'waiting', roadmap: { data: folder + '/raw' }, designAudit: { ok: true }, evidenceReview: { note: '五个种子都复现' },
    rounds: [{ n: 1, title: '前馈', step: 'decided', data: { metrics: { distance: 0.54 } }, conclusion: { text: '0.82 米降到 0.54 米' }, notes: 'mysql://lin:' + KEYS.login + '@' + HOST + '/lab\n登录 password="' + KEYS.word + '"\n' + MAIL }] };
  const survey = { request: 'doc', folder, status: 'done', template: 'survey', goal: '选传感器', updatedAt: 2e12, sourceLedger: [{ key: 'a', source: 'https://example.com/paper', title: '编码器综述', text: '编码器误差 0.1 度' }],
    draft: { chosen: '编码器', reason: '便宜，' + KEYS.github, sources: ['https://example.com/paper'] } };
  const paperDir = path.join(root, 'papers');
  put(path.join(paperDir, 'paper', 'rev1'), { 'paper.md': '# 刹车更短\n\n平均刹车距离降到 0.54 米，种子和曲线见证据清单。', 'evidence-manifest.json': JSON.stringify({ F1: { value: 0.54, from: folder + '/raw/1.csv' } }), 'main.pdf': Buffer.from('%PDF-1.7\n\xff\xfe', 'latin1') });
  const paper = { request: 'paper', folder, status: 'done', template: 'writing', updatedAt: 3e12, paper: { title: '刹车更短', bundle: { revision: 'rev1', files: ['paper.md', 'evidence-manifest.json', 'main.pdf'], pdf: true } }, draft: {} };
  const docs = { doc: survey, paper };
  const requests = [{ id: 'lab', text: lab.goal }, { id: 'doc', text: '选传感器' }, { id: 'paper', text: '写成论文' }, { id: 'web', text: '做个面板\n要能看曲线', outline: { versions: 1 }, work: { applied: true, applied_at: 1000 } }, { id: 'broken', text: '账本坏了的那条', work: {} }];
  const floors = [{ id: 'f1', name: '研究层', template: 'research', requests: ['lab'] }, { id: 'f2', name: '调研层', template: 'survey', requests: ['doc'] }, { id: 'f3', name: '写作层', template: 'writing', requests: ['paper'] }, { id: 'f4', name: '开发层', template: 'build', requests: ['web', 'broken'] }];
  const research = { peek: id => (id === 'lab' ? lab : null) }, documents = { peek: id => docs[id] || null };
  const building = { floors: { list: () => floors }, research, documents, manager: { papers: () => [] }, tickets: { all: () => [{ from: 'f1', to: 'f3', text: '复核第一轮' }] }, asks: { all: () => [] } };
  const callIn = async (at, action, { request }) => {
    assert.equal(at, folder);
    if (request === 'broken') throw Error('账本读不了');
    return action === 'outline.state' ? { goal: '面板' } : { modules: [{ index: 0, checks: ['单测通过'], env: { password: KEYS.inField, port: 8080 } }], [folder + '/dist/a.js']: '产物' };
  };
  const stopReasons = { record: async (at, r, { ask }) => { assert.equal(ask, false, 'an export never tries the training machine'); return r.id === 'lab' ? { why: '等你确认' } : null; } };
  const works = new Works({ dir: path.join(root, 'works'), env: {}, folders: () => [folder], requests: async () => requests, workState: async () => ({ applied_files: ['index.html'] }), documents, paperRoot: paperDir,
    paperTitle: s => s.paper.title, research, labLine: () => null, designs: () => ({ designs: [] }), log: assert.fail });
  const source = { folder, requests, building, projectStore: store, decisionLog, stopReasons, callIn };
  return { root, home, folder, source, works, delivered: f => works.delivered(f), pack: more => build({ source, delivered: f => works.delivered(f), home, now: new Date(Date.UTC(2026, 11, 29, 13)), appVersion: '2.1.0', ...more }) };
}
// Unpacked by Python, not by the code that packed it. → Map of name → Buffer, read from the folder it was unpacked to
function unpack(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.zip'), zip);
  const out = path.join(dir, 'out');
  execFileSync(process.platform === 'win32' ? 'py' : 'python3', ['-c', 'import sys,zipfile\nwith zipfile.ZipFile(sys.argv[1]) as z:\n assert z.testzip() is None\n z.extractall(sys.argv[2])', path.join(dir, 'a.zip'), out]);
  const files = new Map(fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => {
    const file = path.join(e.parentPath, e.name);
    return [path.relative(out, file).split(path.sep).join('/'), fs.readFileSync(file)];
  }));
  return files;
}
const json = (files, section) => JSON.parse(files.get('data/' + section + '.json'));
const everything = files => [...files].map(([name, data]) => name + '\n' + data.toString('utf8')).join('\n');
// Every text also as it reads once JSON's own escapes are undone.
const plainly = files => everything(files) + [...files].filter(([n]) => n.endsWith('.json')).map(([, d]) => { const out = []; JSON.parse(d, (k, v) => { out.push(k, String(v)); return v; }); return out.join('\n'); }).join('\n');

function offline(t) {
  const no = () => { throw Error('an export asked the network'); };
  for (const [of, name] of [[require('node:net').Socket.prototype, 'connect'], [require('node:dns'), 'lookup'], [require('node:http'), 'request'], [require('node:https'), 'request'], [globalThis, 'fetch']]) t.mock.method(of, name, no);
}

test('决定、证据、作品和记忆都在包里：断网打包，换个地方解开能读，格式合法，清单对得上', async t => {
  const { pack, root } = setup(t);
  offline(t);
  const { zip, manifest } = await pack();
  t.mock.restoreAll();
  const files = unpack(zip, path.join(root, '别处'));
  assert.deepEqual(verify(files), manifest);
  assert.equal(manifest.schema, SCHEMA); assert.equal(manifest.schemaVersion, SCHEMA_VERSION); assert.equal(manifest.redacted, false);

  const Ajv = require('ajv').default, ajv = new Ajv({ strict: true, strictTypes: false });
  const valid = ajv.compile(JSON.parse(files.get('schema.json')));
  for (const name of ['manifest.json', ...manifest.sections.map(s => 'data/' + s.section + '.json')]) assert.ok(valid(JSON.parse(files.get(name))), name + ' ' + ajv.errorsText(valid.errors));
  assert.equal(valid({ ...JSON.parse(files.get('manifest.json')), schemaVersion: 2 }), false);
  const wrong = json(files, 'decisions'); delete wrong.entries[0].q;
  assert.equal(valid(wrong), false, 'the schema says what a decision is');

  const read = name => files.get(name).toString('utf8');
  assert.match(read('decisions.md'), /用前馈还是反馈？[\s\S]*- 前馈（推荐）\n- \*\*反馈\*\*（你选的）/);
  assert.match(read('evidence.md'), /0\.82 米降到 0\.54 米[\s\S]*五个种子都复现/);
  assert.match(read('evidence.md'), /编码器误差 0\.1 度/);
  assert.match(read('evidence.md'), /单测通过/);
  assert.match(read('memory.md'), /验收看刹车距离，不看速度/);
  assert.match(read('tasks.md'), /等你确认/);
  assert.match(read('floors.md'), /复核第一轮/);
  assert.equal(json(files, 'chat').count, 5);
  const works = json(files, 'works').entries;
  assert.deepEqual(works.map(w => [w.kind, w.title]), [['doc', '选传感器'], ['doc', '刹车更短'], ['web', '刹车 实验']]);
  for (const w of works) { assert.ok(w.files.length); for (const f of w.files) assert.ok(files.has(f), f); }
  assert.ok(works[1].files.some(f => f.endsWith('/evidence-manifest.json')) && works[1].files.some(f => f.endsWith('/main.pdf')), 'the paper keeps its evidence list and its PDF');
  assert.ok(files.get(works[2].files.find(f => f.endsWith('photo.png'))).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff])));
  assert.deepEqual(json(files, 'files').entries.map(f => f.id).filter(f => f.includes('env')), []);
  assert.ok(json(files, 'files').entries.some(f => f.id === 'src/train.py'));

  // a reader that renders the Markdown fetches nothing, and every link in it stays inside the archive
  for (const [name, data] of files) if (/^[\w-]+\.md$/.test(name)) {
    const text = data.toString('utf8');
    assert.doesNotMatch(text, /(?<!\\)!\[|(?<!\\)<\w/, name);
    for (const [, to] of text.matchAll(/\]\(([^)]+)\)/g)) if (!/^https:\/\/tracker/.test(to)) assert.ok(files.has(decodeURIComponent(to)), name + ' → ' + to);
  }
});

test('原样版也不带密钥，但路径、邮箱照旧；读不出来的和不敢收的都写明', async t => {
  const { pack, folder } = setup(t);
  const { files, manifest } = await pack();
  const all = plainly(files);
  for (const [name, key] of Object.entries(KEYS)) assert.ok(!all.includes(key), name);
  for (const kept of [folder, MAIL, PHONE, HOST, UNUSUAL]) assert.ok(all.includes(kept), kept);
  const app = files.get('works/03/app.js').toString();
  assert.match(app, /const token = nextToken\(\);\nconst api = \{ key: "\[已隐藏的密钥\]" \};/, 'only the line with the key changed');
  assert.ok(json(files, 'works').entries[2].hidden.includes('works/03/app.js'));
  assert.equal(json(files, 'evidence').entries.find(e => e.id === 'web').work.modules[0].env.port, 8080);
  assert.deepEqual(manifest.omitted.map(o => o.what), ['任务 broken 的细节', '项目记忆 1 条']);
  assert.equal(json(files, 'tasks').entries.find(e => e.id === 'broken').title, '账本坏了的那条', 'what was asked for is there even when its ledger cannot be read');
  assert.match(files.get('README.md').toString(), /任务 broken 的细节：没读出来：账本读不了/);
});

test('脱敏版：整包查不到一处密钥、私人路径、邮箱或内网地址，仍然断网可读、格式合法', async t => {
  const { pack, root, folder, home } = setup(t);
  offline(t);
  const { zip, manifest } = await pack({ redact: true });
  t.mock.restoreAll();
  const files = unpack(zip, path.join(root, '别处'));
  verify(files);
  const all = plainly(files);
  for (const [name, key] of Object.entries({ ...KEYS, folder, home, root, MAIL, PHONE, HOST, UNUSUAL, person: '林工' })) assert.ok(!all.includes(key), name);
  const { leftovers, assertArchiveClean } = require('../src/redaction');
  assert.deepEqual(leftovers(Object.fromEntries([...files].map(([n, d]) => [n, d.toString('base64')]))), []);
  assertArchiveClean(files);

  const Ajv = require('ajv').default, valid = new Ajv({ strictTypes: false }).compile(JSON.parse(files.get('schema.json')));
  for (const name of ['manifest.json', ...manifest.sections.map(s => 'data/' + s.section + '.json')]) assert.ok(valid(JSON.parse(files.get(name))), name);
  assert.equal(manifest.redacted, true);
  // what is not private is all still there
  for (const kept of ['用前馈还是反馈？', '验收看刹车距离，不看速度', '0.82 米降到 0.54 米', '编码器误差 0.1 度', 'https://example.com/paper']) assert.ok(all.includes(kept), kept);
  // what cannot be looked into stays out, and is named
  assert.ok(![...files.keys()].some(f => /\.(png|pdf)$/.test(f)));
  assert.deepEqual(manifest.omitted.filter(o => o.why === '不是文字，没法检查').map(o => o.what), ['作品「刹车更短」的 main.pdf', '作品「刹车 实验」的 photo.png']);
});

test('最后一遍检查查出东西就不导出，报错不带内容；缺一个字节也对不上清单', async t => {
  const { pack, source } = setup(t);
  const { files } = await pack();
  const broken = new Map(files).set('memory.md', Buffer.concat([files.get('memory.md'), Buffer.from(' ')]));
  assert.throws(() => verify(broken), /归档不完整：memory\.md/);
  assert.throws(() => verify(new Map(files).set('extra.md', Buffer.from('x'))), /多出了文件/);
  // a key in the name of the folder or in the name of a field is looked for as well
  const name = path.join(path.dirname(source.folder), KEYS.github);
  fs.renameSync(source.folder, name);
  const bare = { ...source, folder: name, requests: [], projectStore: { memoryView: () => ({ entries: [] }), roomLog: { page: () => ({ entries: [], hasMore: false }) } },
    decisionLog: { list: () => [{ q: '用哪台？', options: ['甲'], chosen: 0, at: 1, [KEYS.model]: 1, secret: KEYS.word, pin: { api_key: 123456 } }] } };
  for (const redact of [false, true]) {
    const got = plainly((await build({ source: bare, redact })).files);
    for (const key of [KEYS.github, KEYS.model, KEYS.word, '123456']) assert.ok(!got.includes(key), key);
  }
});

test('主进程只收自己的项目，只写进系统保存框选的那一个地方；取消或出错什么都不留', async t => {
  const { source, delivered, root, folder } = setup(t), handlers = {}, asked = [];
  let pick = { canceled: true }, broken = false;
  register({ handle: (n, f) => { handlers[n] = f; }, dialog: { showSaveDialog: async (_, o) => { asked.push(o); return pick; } }, getWindow: () => null, documents: () => root,
    known: f => f === folder, sourceOf: async () => { if (broken) throw Error('账本打不开'); return source; }, delivered });
  const run = handlers['project:export'], out = path.join(root, '存这里');
  fs.mkdirSync(out);
  await assert.rejects(run(root, false), /refused/);
  await assert.rejects(run({ folder }, true), /refused/);
  assert.deepEqual(await run(folder, false), { saved: null });
  assert.match(path.basename(asked[0].defaultPath), /^刹车 实验 归档 \d{4}-\d\d-\d\d\.zip$/);
  pick = { filePath: path.join(out, '归档.zip') };
  const [first, second] = [run(folder, true), run(folder, true)];
  await assert.rejects(second, /还在导出/);
  assert.equal((await first).saved, '归档.zip');
  assert.match(asked.at(-1).title, /脱敏/);
  assert.deepEqual(fs.readdirSync(out), ['归档.zip']);
  assert.equal(verify(unpack(fs.readFileSync(path.join(out, '归档.zip')), path.join(root, '解开'))).redacted, true);
  // a failure leaves what was there before
  const before = fs.readFileSync(path.join(out, '归档.zip'));
  broken = true;
  await assert.rejects(run(folder, true), /账本打不开/);
  assert.deepEqual(fs.readdirSync(out), ['归档.zip']); assert.ok(fs.readFileSync(path.join(out, '归档.zip')).equals(before));
});
