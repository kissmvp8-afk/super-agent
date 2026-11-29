'use strict';
// The user's own roles (src/custom-roles.js): one shape and id, the store, the role file format. No Electron, no AI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const roles = require('../src/custom-roles');

const FRONT = { name: '前端设计师', summary: '做页面：无障碍、配色统一', steps: ['write'], prompt: '页面要符合 WCAG AA；\n按钮文字至少 16px。', ai: null };

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roles-'));
  return path.join(dir, 'custom-roles.json');
}

test('a role has one shape, and its id comes from its content', () => {
  const a = roles.normalize({ ...FRONT, name: '  前端设计师  ', steps: ['write'] });
  assert.match(a.id, /^r-[0-9a-f]{16}$/);
  assert.equal(a.name, '前端设计师');
  assert.equal(roles.normalize(FRONT).id, a.id);
  assert.notEqual(roles.normalize({ ...FRONT, prompt: FRONT.prompt + '另外要圆角。' }).id, a.id);
  assert.deepEqual(roles.normalize({ ...FRONT, steps: ['review', 'plan'] }).steps, ['plan', 'review']);   // fixed order
  assert.deepEqual(roles.normalize({ ...FRONT, ai: { provider: 'claude', model: '' } }).ai, { provider: 'claude', model: null });
  for (const bad of [
    { ...FRONT, name: '' }, { ...FRONT, prompt: ' ' }, { ...FRONT, prompt: 'x'.repeat(4001) }, { ...FRONT, steps: [] },
    { ...FRONT, steps: ['deploy'] }, { ...FRONT, steps: ['write', 'deploy'] }, { ...FRONT, ai: { provider: 'other', model: null } },
    { ...FRONT, ai: { provider: 'claude', model: 'opus 5' } }, { ...FRONT, ai: { provider: 'deepseek', model: 'zhipuai/glm' } },
    { ...FRONT, summary: 'a\u0000b' }, null,
  ]) assert.throws(() => roles.normalize(bad), roles.RoleError);
});

test('the store keeps roles on this computer, replaces a changed one in place and limits their number', () => {
  const file = tmp();
  const store = new roles.RoleStore(file);
  const first = store.save(FRONT);
  const second = store.save({ ...FRONT, name: '安全审查员', steps: ['review'], prompt: '看输入校验。', ai: { provider: 'codex', model: null } });
  assert.deepEqual(store.list().map(r => r.name), ['前端设计师', '安全审查员']);
  store.get(second.id).ai.model = 'other';
  store.list()[1].steps.length = 0;
  assert.deepEqual(store.get(second.id), second);
  assert.equal(store.get('missing'), null);
  assert.throws(() => store.save({ ...FRONT, prompt: '别的' }), /已经有一个叫/);
  const changed = store.save({ ...FRONT, prompt: '新的要求' }, first.id);
  assert.notEqual(changed.id, first.id);
  assert.deepEqual(store.list().map(r => r.id), [changed.id, second.id]);   // same place
  assert.equal(new roles.RoleStore(file).get(changed.id).prompt, '新的要求');   // kept on disk
  if (process.platform !== 'win32') assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');   // Windows has no such bits
  for (let n = 2; n < roles.MAX_ROLES; n++) store.save({ ...FRONT, name: '角色 ' + n });
  assert.throws(() => store.save({ ...FRONT, name: '多一个' }), /最多 10 个角色/);
  assert.equal(store.remove(second.id), true);
  assert.equal(store.remove(second.id), false);
  fs.writeFileSync(file, JSON.stringify([{ ...FRONT, steps: 'write' }, FRONT, FRONT, 'x']));   // damaged entries are left out
  assert.deepEqual(new roles.RoleStore(file).list().map(r => r.name), ['前端设计师']);
  fs.writeFileSync(file, '{oops');
  assert.deepEqual(new roles.RoleStore(file).list(), []);
});

test('a role file round-trips, and a plain text file becomes a draft to fill in', () => {
  const role = roles.normalize({ ...FRONT, steps: ['write', 'review'], ai: { provider: 'claude', model: 'opus' } });
  const text = roles.format(role);
  assert.match(text, /^---\nname: 前端设计师\nsummary: .*\nsteps: 写代码, 检查代码\nai: claude\/opus\n---\n/);
  assert.equal(roles.normalize(roles.parse(text, 'x.md')).id, role.id);
  const english = roles.parse('---\r\nname: Reviewer\r\nsteps: review, plan\r\nai: codex\r\n---\r\nCheck inputs.\r\n', 'r.md');
  assert.deepEqual([english.name, english.steps, english.ai, english.prompt], ['Reviewer', ['review', 'plan'], { provider: 'codex', model: null }, 'Check inputs.']);
  const plain = roles.parse('﻿只写了要求，没有开头的设置。\n', '/home/u/我的规范.md');
  assert.deepEqual(plain, { name: '我的规范', summary: '', steps: [], prompt: '只写了要求，没有开头的设置。', ai: null });
  assert.throws(() => roles.parse('---\nsteps: deploy\n---\nx'), /不认识的步骤/);
  assert.throws(() => roles.parse('---\nowner: me\n---\nx'), /不认识的设置/);
  assert.throws(() => roles.parse('---\nai: claude/opus 5\n---\nx'), roles.RoleError);
  assert.throws(() => roles.parse('x'.repeat(70 * 1024)), /太大/);
});

test('an extra job (a team member beyond the three fixed jobs) can go with the fixed jobs, one of the two at most, and its file round-trips', () => {
  const tester = roles.normalize({ ...FRONT, name: '测试员', steps: ['act'] });
  assert.deepEqual(tester.steps, ['act']);
  assert.deepEqual(roles.normalize({ ...FRONT, steps: ['check'] }).steps, ['check']);
  assert.deepEqual(roles.normalize({ ...FRONT, steps: ['act', 'write'] }).steps, ['write', 'act']);
  assert.throws(() => roles.normalize({ ...FRONT, steps: ['act', 'check'] }), /额外工作只能是/);
  assert.match(roles.format(tester), /\nsteps: 写完后补充\n/);
  assert.deepEqual(roles.parse('---\nsteps: 额外岗位·动手\n---\nx').steps, ['act']);   // the old words are still read
  assert.equal(roles.normalize(roles.parse(roles.format(tester), 'x.md')).id, tester.id);
  assert.deepEqual(roles.parse('---\nsteps: check\n---\nx').steps, ['check']);
});

test('a file that already is a role is read directly; anything else is left for the planning AI', () => {
  const role = roles.normalize({ ...FRONT, steps: ['review'] });
  const read = roles.roleFile(roles.format(role), '/x/a.md');
  assert.equal(roles.normalize(read).id, role.id);
  assert.equal(roles.roleFile('# 程序员\n按需求写代码。'), null);                // someone's own prompt
  assert.equal(roles.roleFile('---\nname: A\n---\n要求'), null);                 // no steps: the AI decides
  assert.equal(roles.roleFile('---\nname: A\nsteps: deploy\n---\n要求'), null);
  assert.equal(roles.roleFile('---\nname: A\nsteps: 写代码\n---\n## 页面要好看\n按钮要大').summary, '页面要好看');
});

test('the one-line description is optional: the first line of the requirements stands in', () => {
  assert.equal(roles.normalize({ ...FRONT, summary: '' }).summary, '页面要符合 WCAG AA；');
  assert.equal(roles.normalize({ ...FRONT, summary: undefined, prompt: '- 第一条\n第二条' }).summary, '第一条');
  assert.equal(roles.summaryFrom('x'.repeat(80)).length, 60);
  assert.throws(() => roles.normalize({ ...FRONT, summary: '', prompt: ' ' }), /要求不能是空的/);
});

test('a few common roles to start from: each a valid role for one job', () => {
  assert.ok(roles.STARTERS.length >= 4);
  for (const r of roles.STARTERS) {
    assert.equal(roles.normalize(r).id, r.id);
    assert.equal(r.ai, null);
  }
  assert.equal(new Set(roles.STARTERS.map(r => r.name)).size, roles.STARTERS.length);
  const fp = roles.STARTERS.find(r => r.name === '前端规划师');
  assert.deepEqual(fp.steps, ['plan', 'review', 'check']);
  assert.deepEqual(fp.steps.map(s => roles.roleAi(fp, s).provider), ['claude', 'antigravity', 'codex']);
  assert.deepEqual(fp.steps.map(s => roles.roleTask(fp, s)), ['设计前端', '审核前端', '检查接口']);
});

test('a role can be split among several AIs: each job its own AI and what it is about', () => {
  const split = roles.normalize({ ...FRONT, steps: ['write', 'review', 'check'], parts: {
    write: { task: '设计前端', ai: { provider: 'claude', model: null } },
    review: { task: '审核前端', ai: { provider: 'antigravity', model: null } },
    check: { task: '', ai: null } } });   // an empty part is left out
  assert.deepEqual(Object.keys(split.parts), ['write', 'review']);
  assert.equal(roles.roleAi(split, 'review').provider, 'antigravity');
  assert.equal(roles.roleAi(split, 'check'), null);
  assert.equal(roles.extraStep(split), 'check');
  assert.equal(roles.normalize(roles.parse(roles.format(split), 'x.md')).id, split.id);
  assert.match(roles.format(split), /\nreview: antigravity \| 审核前端\n/);
  // a role that is not split keeps the id it had before parts existed
  assert.equal(roles.normalize({ ...FRONT, parts: {} }).id, roles.normalize(FRONT).id);
  assert.throws(() => roles.normalize({ ...FRONT, steps: ['write'], parts: { review: { task: 'x', ai: null } } }), /分工/);
});
