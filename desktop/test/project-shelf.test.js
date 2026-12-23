'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parse, make } = require('../src/project-shelf');
const { Settings } = require('../src/settings');
const { projectId } = require('../src/attention');
const { askAssistant } = require('../src/phone');

const p = name => ({ id: name, folder: '/x/' + name, name });
const LIST = ['基于YOLO的飞行员疲劳驾驶检测方法', '基于YOLO的飞行员疲劳驾驶检测', '基于YOLO模型的飞行员疲劳驾驶检测方法', '喝水记录', '删除重复照片'].map(p);
const hits = (text, removed = []) => { const r = parse(text, { projects: LIST, removed }); return r && [r.do, r.stop, r.hits.map(h => h.name)]; };

test('a sentence that takes a project off the list names it whole, in part, or not at all', () => {
  assert.deepEqual(hits('把喝水记录移除'), ['remove', false, ['喝水记录']]);
  assert.deepEqual(hits('帮我把「喝水记录」从项目列表里移除吧。'), ['remove', false, ['喝水记录']]);
  assert.deepEqual(hits('删掉喝水记录这个项目'), ['remove', false, ['喝水记录']]);
  assert.deepEqual(hits('停下再移除喝水记录'), ['remove', true, ['喝水记录']]);
  assert.deepEqual(hits('把删除重复照片移除'), ['remove', false, ['删除重复照片']]);
  assert.deepEqual(hits('把基于YOLO模型的飞行员疲劳驾驶检测方法移除'), ['remove', false, ['基于YOLO模型的飞行员疲劳驾驶检测方法']]);
  assert.equal(hits('把YOLO那个项目移除')[2].length, 3, 'several fit: the person picks');
  assert.deepEqual(hits('移除项目'), ['remove', false, []]);
  assert.deepEqual(hits('停下再移除这个项目'), ['remove', true, []]);
});

test('ordinary sentences with the same words in them are left to the AI', () => {
  for (const text of ['把喝水记录的删除按钮去掉', '删除重复照片怎么样了', '怎么移除项目', '喝水记录能不能移除？', '把登录页从项目里删掉', '不要移除喝水记录', '删除按钮放右边',
    '把喝水记录里没用的文件删掉', '想做一个能去掉照片水印的项目', '恢复喝水记录的进度', '去掉YOLO', '删除重复照片'])
    assert.equal(hits(text), null, text);
  assert.equal(hits('把喝水记录放回来'), null, 'nothing was taken off');
  assert.deepEqual(hits('把旧账本放回来', [p('旧账本')]), ['restore', false, ['旧账本']]);
  assert.deepEqual(hits('恢复项目', [p('旧账本')]), ['restore', false, []]);
});

function shelfOf(t, { busy = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json'), settings = new Settings(file), stopped = [], told = [];
  const folders = ['甲', '乙', '丙'].map(n => path.join(root, n));
  for (const f of folders) { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'a.txt'), 'x'); settings.setProject(f); }
  const shelf = make({ settings, projectId, exists: f => fs.existsSync(f), running: async f => busy[path.basename(f)] || [],
    stop: async f => { stopped.push(path.basename(f)); if (busy.fail) throw new Error('down'); }, told: w => told.push(w) });
  return { root, file, settings, shelf, stopped, told, folders };
}

test('off the list: files stay, the open project passes on, a restart remembers, and it can be put back', async t => {
  const f = shelfOf(t), [a, b, c] = f.folders;
  assert.equal(f.settings.project, c);
  const out = await f.shelf.remove(c);
  assert.equal(out.removed, true);
  assert.equal(out.wasOpen, true);
  assert.equal(fs.readFileSync(path.join(c, 'a.txt'), 'utf8'), 'x');
  assert.equal(f.settings.project, b);
  assert.deepEqual(f.settings.projects, [b, a]);
  assert.deepEqual(new Set(f.settings.everyProject), new Set(f.folders));
  const again = new Settings(f.file);
  assert.deepEqual(again.projects, [b, a]);
  assert.deepEqual(again.removed.map(r => r.folder), [c]);
  await assert.rejects(f.shelf.remove(c), /已经不在列表/);
  f.shelf.restore(c);
  assert.equal(f.settings.project, b, 'putting one back does not open it');
  assert.deepEqual(f.settings.projects, [b, c, a]);
  assert.deepEqual(f.settings.removed, []);
  assert.throws(() => f.shelf.restore(c), /不在「已移除」/);
  assert.deepEqual(f.told.map(w => w.kind), ['removed', 'restored']);
  for (const x of [a, b, c]) await f.shelf.remove(x);
  assert.equal(f.settings.project, null);
  f.settings.setProject(a);   // the same folder chosen again with ＋
  assert.deepEqual(f.settings.removed.map(r => r.folder), [c, b]);
});

test('one at work is asked about once, then stopped before it leaves; one that will not stop stays', async t => {
  const f = shelfOf(t, { busy: { 甲: ['「读论文」'] } }), [a] = f.folders;
  assert.deepEqual(await f.shelf.remove(a), { removed: false, busy: ['「读论文」'] });
  assert.ok(f.settings.projects.includes(a));
  assert.deepEqual(f.stopped, []);
  const out = await f.shelf.remove(a, { stop: true });
  assert.equal(out.stopped, 1);
  assert.deepEqual(f.stopped, ['甲']);
  const g = shelfOf(t, { busy: { 甲: ['「读论文」'], fail: true } });
  await assert.rejects(g.shelf.remove(g.folders[0], { stop: true }), /没能停下/);
  assert.ok(g.settings.projects.includes(g.folders[0]));
});

test('said to the 小区总管: which one, the question about work, and the way back, all without an AI', async t => {
  const f = shelfOf(t, { busy: { 甲: ['「读论文」'] } }), [a, b] = f.folders;
  const actions = { shelf: (text, picked) => f.shelf.say(text, picked), guideIdea: () => assert.fail('no AI is needed'), listProjects: async () => assert.fail('not read') };
  const which = await askAssistant(actions, { text: '移除项目' });
  assert.equal(which.choices.length, 3);
  const asked = await askAssistant(actions, { text: '移除项目', project: projectId(a) });
  assert.match(asked.reply, /还在干活.*读论文/);
  assert.ok(f.settings.projects.includes(a));
  const go = asked.choices[0];
  assert.match((await askAssistant(actions, { text: go.ask, project: go.project })).reply, /已从列表移除，手里的活也停了/);
  assert.ok(!f.settings.projects.includes(a));
  await askAssistant(actions, { text: '移除项目', folder: b });
  assert.ok(!f.settings.projects.includes(b));
  assert.match((await askAssistant(actions, { text: '把甲项目放回来' })).reply, /放回列表/);
  assert.ok(f.settings.projects.includes(a));
});
