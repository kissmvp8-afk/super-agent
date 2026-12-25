'use strict';
// 卡片点一下就办 (card-actions.js, pending-cards.js direct, attention.js, chat-ask.js 'desk'): what a tap on the island may do, for whom, and what it says back.
const test = require('node:test');
const assert = require('node:assert/strict');
const pending = require('../src/pending-cards');
const { districtView } = require('../src/attention');
const choice = require('../src/coordinator-choice');
const { askCard, clean } = require('../src/desk-isle');

function setup(run, over = {}) {
  const s = { touched: true, asks: [], said: [], calls: [] };
  const { act } = require('../src/card-actions').register({ handle() {}, touched: () => s.touched, asks: () => s.asks, say: (words, tone) => s.said.push([words, tone]),
    folderFor: id => (id === 'p' ? '/p' : null), owns: async (folder, request) => folder === '/p' && request === 'r', run, patience: 150, ...over });
  return Object.assign(s, { act });
}
const tick = ms => new Promise(r => setTimeout(r, ms));

test('a card is done in the project it belongs to, only after a real tap and only for a request of that project', async () => {
  const seen = [], s = setup({ start: async (folder, input) => { seen.push([folder, input.request, input.act.scope]); return { words: '开工了' }; }, pay: async folder => { seen.push([folder]); } });
  const start = { project: 'p', request: 'r', act: { do: 'start', scope: 'request', version: 2 } };
  assert.deepEqual(await s.act(start), { how: 'done', words: '开工了' });
  await assert.rejects(s.act({ ...start, request: 'other' }), /找不到这条需求/);
  await assert.rejects(s.act({ ...start, project: 'q' }), /找不到这个项目/);
  for (const name of ['toString', 'nothing', null]) await assert.rejects(s.act({ ...start, act: { do: name } }), /refused/);
  assert.deepEqual(await s.act({ act: { do: 'pay', id: 'x' } }), { how: 'done', words: '' });
  s.touched = false;
  await assert.rejects(s.act(start), /直接点/);
  assert.deepEqual(seen, [['/p', 'r', 'request'], [null]]);
});

test('a question that comes up on the way takes over; what comes of it later is said, good or bad', async () => {
  let done, fail;
  const s = setup({ apply: () => new Promise((yes, no) => { done = yes; fail = no; s.asks = [{ id: 'new' }]; }) });
  const input = { project: 'p', request: 'r', act: { do: 'apply' } };
  assert.deepEqual(await s.act(input), { how: 'asked', words: '' });
  await assert.rejects(s.act(input), /正在办/, 'one tap, one time');
  done({ words: '放进去了' }); await tick(5);
  assert.deepEqual(s.said, [['放进去了', 'ok']]);
  s.asks = [];
  await s.act(input); fail(new Error('磁盘满了')); await tick(5);
  assert.deepEqual(s.said[1], ['磁盘满了', 'warn']);
});

test('what takes long does not hold the card', async () => {
  const s = setup({ say: () => new Promise(() => {}) });
  assert.deepEqual(await s.act({ project: 'p', act: { do: 'say' } }), { how: 'done', words: '在办了' });
});

const item = over => ({ id: 'i', project: 'p', projectName: 'P', request: 'r', label: '等你', ...over });
const one = (it, raw = {}) => pending.homeCards([item(it)], [{ items: [{ id: 'r', text: '记账', ...raw }] }], { direct: true })[0];
const acts = c => c.options.map(o => o.act.do);

test('on the computer every waiting thing has something to tap besides opening the app', () => {
  const outline = one({ kind: 'outline' }, { outline: { versions: 3 }, modules: [{ name: '记一笔' }, { name: '图表' }] });
  assert.deepEqual(outline.options[0].act, { do: 'start', scope: 'request', version: 3 });
  assert.equal(outline.options[1].act.scope, 'project');
  assert.equal(outline.recommended, 0);
  assert.match(outline.detail, /1\. 记一笔\n2\. 图表/);
  assert.deepEqual(acts(one({ kind: 'finished' })), ['apply', 'open']);
  assert.deepEqual(acts(one({ kind: 'merge' })), ['merge', 'open']);
  const paid = one({ kind: 'paid', rent: { words: '约 ¥12', version: 'v9' } });
  assert.deepEqual(paid.options[0].act, { do: 'rent', version: 'v9' });
  assert.equal(paid.recommended, null, 'money is never recommended');
  assert.equal(paid.detail, '约 ¥12');
  assert.deepEqual(acts(one({ kind: 'budget', payment: 'b1', amount: 3, terms: 't' })), ['pay', 'pay']);
  assert.equal(one({ kind: 'budget', limit: 100, spent: 100 }).options[0].act.amount, 150);
  assert.deepEqual(acts(one({ kind: 'roadmap', road: '目标' })), ['road', 'open']);
  assert.deepEqual(acts(one({ kind: 'machine-release', left: 2, machine: 'm' })), ['fetch', 'open']);
  assert.deepEqual(acts(one({ kind: 'project-card', prepared: true, ready: false, missing: ['目标'], intake: { id: 'c', version: 1 } })), ['idea', 'open']);
  assert.deepEqual(acts(one({ kind: 'ticket', needsDetail: true, ticketKind: 'data' })), ['board', 'board', 'open']);
});

test('the phone and the conversation keep the cards they had', () => {
  const [c] = pending.homeCards([item({ kind: 'finished' })], [{ items: [{ id: 'r', text: '记账' }] }]);
  assert.ok(!acts(c).includes('apply'));
});

test("the 总管's open question becomes a card; answered or talked past, it is gone", () => {
  const ways = { question: '先做哪个？', options: [{ label: '登录', consequence: '快', say: '我选「登录」' }, { label: '图表', consequence: '慢', say: '我选「图表」' }], recommended: 1, why: '更要紧' };
  const ask = { id: 'm1', role: 'coordinator', choice: ways };
  assert.equal(choice.waiting([{ role: 'user' }, ask, { role: 'report' }]), ask);
  assert.equal(choice.waiting([ask, { role: 'user' }]), null);
  assert.equal(choice.waiting([{ ...ask, choiceAnswered: 0 }]), null);
  const projects = [{ folder: '/p', name: 'P', items: [], brief: { floors: [] } }];
  const id = districtView(projects, {}).items.length, project = require('../src/attention');
  assert.equal(id, 0);
  const view = districtView(projects, { choices: [{ project: project.projectId ? project.projectId('/p') : require('../src/neighborhood').projectId('/p'), id: 'm1', ...ways }] });
  const [card] = pending.homeCards(view.items, projects, { direct: true });
  assert.equal(card.question, '先做哪个？');
  assert.equal(card.recommended, 1);
  assert.deepEqual(card.options[1].act, { do: 'say', message: 'm1', index: 1 });
});

test('「请你定夺」 on the desktop: the way out last, a red line never recommended, a share takes what was not held back', () => {
  const ask = { id: 'x', message: '删掉？', detail: '3 个文件', buttons: ['先不', '删除'], cancelId: 0, defaultId: 1, level: 'red' };
  const red = askCard(ask);
  assert.deepEqual(red.order, [1, 0]);
  assert.deepEqual(red.card.options.map(o => o.label), ['删除', '先不']);
  assert.equal(red.card.recommended, null);
  assert.equal(red.card.red, true);
  assert.equal(askCard({ ...ask, level: 'ask' }).card.recommended, 0);
  const share = askCard({ ...ask, level: 'ask', buttons: ['分享', '这次不了'], cancelId: 1, defaultId: 0, share: { foot: '公开', items: [{ kind: '模块', name: '甲' }, { kind: '模块', name: '乙', held: true }, { kind: '经验', name: '丙' }] } });
  assert.deepEqual(share.picked, [0, 2]);
  assert.equal(share.card.options[0].label, '分享 2 件');
  assert.ok(!share.card.detail.includes('乙'));
  const view = clean({ card: { id: 'c', question: 'q', detail: 'd', options: [{ label: 'a', reasons: ['r1'] }] } });
  assert.equal(view.card.detail, 'd');
  assert.deepEqual(view.card.options[0].reasons, ['r1']);
});
