'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Experts } = require('../src/experts');
const { ProjectStore } = require('../src/project-store');
const { attachReports, verifyReview, nextDiff } = require('../src/professional-report');
const { Workspace } = require('../src/workspace');
const { workView } = require('../src/phone');
const { START, END } = require('../src/obsidian');
const { Memory } = require('../src/memory');
function root(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-context-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('one answer per context, one-time requests win, and a change to one project leaves the others intact', async t => {
  const dir = root(t), file = path.join(dir, 'experts.json'), vault = path.join(dir, 'vault');
  fs.mkdirSync(vault);
  let experts = new Experts(file);
  const id = experts.propose({ name: '设计', templates: ['build'], triggers: ['设计'], checks: [{ level: 'must', text: '颜色对比可读' }] }, '私人');
  experts.keep(id, true);
  const row = (project, request, goal, message = goal, ask = assert.fail) =>
    experts.prepare(project, request, 'build', '设计' + goal, message, ask);
  const prompt = (project, request) => experts.prompt(project, request, 'build', '设计细节');
  await row('记账', 'a1', '记账工具', '我喜欢克制');
  assert.match(prompt('记账','a1'), /这次的口味.*克制/);
  let asked = 0;
  await Promise.all(['b1', 'b2'].map(r => row('春展', r, '活动海报', '设计活动海报', (name, options) => {
    asked++; assert.deepEqual(options, ['克制', '大胆', '你来定']); return '大胆';
  })));
  assert.equal(asked, 1);
  await row('预算', 'c1', '工具类软件');
  assert.match(prompt('预算','c1'), /这次的口味.*克制/);
  await row('记账', 'a2', '记账工具', '这次大胆点');
  assert.match(prompt('记账','a2'), /这次的口味.*大胆/);
  await row('记账', 'a3', '改按钮');
  assert.match(prompt('记账','a3'), /这次的口味.*克制/);
  for (const folder of ['记账','春展']) {
    const gate = experts.inspect({ folder, request:'review', template:'build', goal:'设计', scope:'module', attempt:1, evidence:{reviewed:true} });
    assert.ok(gate.problems.some(p => p.includes('颜色对比可读')));
  }
  experts.sync(vault);
  const notes = path.join(vault,...experts.folder(id,'设计')), tasteFile = path.join(notes,'口味.md');
  const personal = '\r\n- 手写备注，保留两个空格  \r\n';
  fs.appendFileSync(tasteFile, personal);
  await row('记账','a4','记账工具','这次大胆点');
  await experts.prepare('记账','a4','build','设计记账工具','以后都这样',assert.fail,{revision:true});
  experts.sync(vault);
  const written = fs.readFileSync(tasteFile,'utf8');
  assert.ok(written.endsWith(personal));
  assert.match(written, /场合：活动海报 · 大胆 · 用于：春展/);
  assert.match(written, /场合：工具类软件 · 克制 · 用于：预算/);
  assert.match(fs.readFileSync(path.join(notes,'履历.md'),'utf8'), /从 克制 改成 大胆/);
  fs.writeFileSync(tasteFile, written.replace('工具类软件 · 大胆', '工具类软件 · 留白多'));
  experts = new Experts(file);
  await row('记账','a5','给记账工具改图标');
  assert.match(prompt('记账','a5'), /这次的口味.*留白多/);
});

test('legacy tastes prompt before being bound, and a handwritten note remains byte-for-byte intact', async t => {
  const dir = root(t), vault = path.join(dir,'notes'); fs.mkdirSync(vault);
  const e = new Experts(path.join(dir,'e.json'));
  const id = e.propose({ name:'版式', templates:['build'], triggers:[], checks:[{level:'must',text:'保留说明'}], tastes:['少用动画'] }, '旧笔记');
  e.keep(id,true); e.sync(vault);
  const file = path.join(vault, ...e.folder(id,'版式'), '口味.md');
  assert.match(fs.readFileSync(file,'utf8'), /通用（待确认） · 少用动画/);
  const header = '我的文字  \r\n', tail = '\r\n手写  \r\n';
  fs.writeFileSync(file,header + START + '\n- 少用动画\n' + END + tail);
  await e.prepare('A','r','build','记账工具','做记账工具',(_expert, choices) => choices[0]);
  e.sync(vault);
  assert.equal(fs.readFileSync(file,'utf8'),header + START + '\n- 场合：工具类软件 · 少用动画 · 用于：A\n' + END + tail);
});

test('a project that had 专业模式 on opens as an ordinary one: what was stored for it is left out, the rest stays', t => {
  const dir = root(t), file = path.join(dir,'projects.json');
  const store = new ProjectStore(file);
  store.appendMessage('A',{ from: 'user', text: '做一个接口' });
  const stored = JSON.parse(fs.readFileSync(file,'utf8'));
  Object.assign(stored.A ||= {}, { professional: { enabled: true, asked: true, pending: false, floors: { 'f-build': false } }, messages: stored.A?.messages });
  fs.writeFileSync(file,JSON.stringify(stored));
  const again = new ProjectStore(file);
  assert.equal(again.get('A').messages.length,1);
  again.appendMessage('A',{ from: 'user', text: '再做一个' });
  assert.equal(new ProjectStore(file).get('A').messages.length,2);
  again.setBrief('A',{ goal: '做一个接口' });
  assert.ok(!('professional' in JSON.parse(fs.readFileSync(file,'utf8')).A));
});

test('a taste learnt in one project is not read out in another', t => {
  const memory = new Memory(path.join(root(t),'memory.json'));
  memory.noteRequest('我喜欢蓝色和简洁的界面');
  assert.doesNotMatch(memory.forPlanning('B',[],{scopedTastes:true}).join('\n'),/蓝色|简洁/);
});

test('review quotations and the paired-phone diff use the real module commit', async t => {
  const dir = root(t), project = path.join(dir,'project'); fs.mkdirSync(project);
  const ws = Workspace.for(dir, 'module-test');
  await ws.create(project);
  const lane = await ws.lane(0);
  fs.writeFileSync(path.join(lane,'items.js'),'export const create = () => ({ id: 1 });\n');
  const head = await ws.laneCommit(0,'implement');
  const constraints = ['id: 1','id: 2'].map(quote => ({result:'pass',file:'items.js', quote, verified:true}));
  const body = await verifyReview('<<<REVIEW_JSON\n' + JSON.stringify({constraints}) + '\nREVIEW_JSON>>>',ws,head);
  const proof = JSON.parse(body.split('\n')[1]).constraints;
  assert.deepEqual(proof.map(c => c.verified), [true,false]);
  const state = {modules:[{index:0, professional:{summary:'可以添加记录', commits:[head], added:'POST /items', covered:'返回 id', uncovered:'并发未测'}}]};
  await attachReports(state,ws,{pr:{url:'https://github.com/example/tool/pull/3'}});
  const r = workView(state).modules[0].professional;
  assert.match(r.diff,/\+export const create/);
  assert.deepEqual(r.files,['items.js']);
  assert.equal(r.pr,'https://github.com/example/tool/pull/3');
  assert.equal(r.uncovered,'并发未测');
  assert.equal(r.commits,undefined);
  fs.writeFileSync(path.join(lane,'long.txt'),'a'.repeat(27000) + '第二页可见');
  const nextCommit = await ws.laneCommit(0,'long diff');
  const source = { commits:[nextCommit], summary:'长改动' };
  const long = { modules:[{ professional:source }] };
  await attachReports(long,ws,null);
  const first = long.modules[0].professional;
  assert.equal(first.next,24000);
  assert.doesNotMatch(first.diff,/第二页可见/);
  const rest = await nextDiff(ws,source,first.revision,first.next);
  assert.match(rest.diff,/第二页可见/);
  assert.equal(rest.next,null);
  await assert.rejects(nextDiff(ws,source,r.revision,first.next),/版本已变化/);
});
