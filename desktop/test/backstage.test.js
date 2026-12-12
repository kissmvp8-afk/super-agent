'use strict';
// 幕后（backstage.js）：各层内部和专家之间的来往整理成一段段，聊天室里一段一行。只读已有记录。
const test = require('node:test');
const assert = require('node:assert/strict');
const { collect, moduleNotes } = require('../src/backstage.js');

const names = { a: '速度前馈', b: '模型预测控制', w: '论文', m: '记账' };

test('the research lines writing to each other are one exchange per round, named by the lines', () => {
  const floor = { id: 'r', template: 'research', requests: ['a', 'b'], talk: [
    { n: 1, from: 'a', to: 'b', kind: 'question', text: '你的约束是怎么设的？', round: 2, at: 10 },
    { n: 2, from: 'b', to: 'a', kind: 'answer', text: '速度上限 1 m/s', round: 2, at: 20 },
    { n: 3, from: 'b', to: 'all', kind: 'heads-up', text: '训练机 A 下午维护', round: 3, at: 30 }] };
  const out = collect({ floors: [floor], names });
  assert.deepEqual(out.map(t => t.title), ['速度前馈 ↔ 模型预测控制 · 第 2 轮', '模型预测控制 · 第 3 轮']);
  assert.deepEqual(out[0].lines.map(l => [l.who, l.to, l.tone]), [['速度前馈', '模型预测控制', '问'], ['模型预测控制', '速度前馈', '答']]);
  assert.equal(out[1].lines[0].to, '大家');
});

test('another AI checking a round, the review panel seats and the editor each show who said what', () => {
  const floors = [{ id: 'r', template: 'research', requests: ['a'] }, { id: 'w', template: 'writing', requests: ['w'] }];
  const research = { a: { rounds: [{ n: 1, startedAt: 5, review: { verdict: 'ok', problems: [], by: 'codex' },
    critique: { verdict: 'changes', problems: ['只测了一个速度'], by: 'gemini' }, conclusion: { text: '前馈有效', by: 'claude' } }, { n: 2, startedAt: 9 }] } };
  const docs = { w: { paper: { mockReview: { status: 'completed', at: 50, decision: 'major', summary: '方法清楚，实验不够',
    panel: [{ seat: 'stats', name: '统计与方法学', recommendation: 'major', summary: '样本量太小' }, { seat: 'domain', name: '领域', recommendation: 'minor', summary: '' , comments: 3 }] } } } };
  const out = collect({ floors, names, research, docs });
  assert.equal(out.length, 2, 'a round nobody checked yet has no line');
  assert.equal(out[0].title, '速度前馈 · 第 1 轮的复核');
  assert.deepEqual(out[0].lines.map(l => [l.who, l.tone]), [['codex · 审改动', '通过'], ['gemini · 挑毛病', '要改'], ['claude', '结论']]);
  assert.equal(out[0].lines[0].text, '没发现问题。');
  assert.equal(out[1].title, '审稿专家团 · 2 位');
  assert.deepEqual(out[1].lines.map(l => [l.who, l.tone, l.text]), [['统计与方法学', '大修', '样本量太小'], ['领域', '小修', '3 条意见'], ['责任编辑', '大修', '方法清楚，实验不够']]);
  assert.deepEqual(collect({ floors, names, docs: { w: { paper: { mockReview: { status: 'stale' } } } } }), [], 'an unfinished review shows nothing');
});

test('modules leaving each other notes: the same pair close in time is one exchange; your own notes stay out', () => {
  const floor = { id: 'f-default', template: 'build', requests: ['m'] };
  const work = { m: [
    { number: 1, from_name: '记一笔', to_name: '月度报表', text: '金额字段改成分', sent_at: 100, role: 'write' },
    { number: 2, from_name: '月度报表', to_name: '记一笔', text: '收到', sent_at: 160, role: 'write' },
    { number: 3, from_name: '你', to_name: '记一笔', text: '加个备注', sent_at: 170, role: 'user' },
    { number: 4, from_name: '记一笔', to_name: '月度报表', text: '又改了', sent_at: 100 + 3600, role: 'write', effect: 'reopened' }] };
  const out = collect({ floors: [floor], names, work });
  assert.deepEqual(out.map(t => [t.title, t.lines.length]), [['记一笔 ↔ 月度报表', 2], ['记一笔 ↔ 月度报表', 1]]);
  assert.equal(out[1].lines[0].tone, '退回重做');
  assert.equal(out[0].at, 160 * 1000, 'seconds from the ledger become milliseconds');
  assert.deepEqual(moduleNotes(floor, 'm', null), []);
});
