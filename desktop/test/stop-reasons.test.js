'use strict';
// 停着的活为什么停、缺什么，给总管、各层和诊断出错的 AI 看 (stop-reasons.js)
const test = require('node:test');
const assert = require('node:assert/strict');
const { make, documentFacts, researchFacts, hidePaths } = require('../src/stop-reasons');
const { surveySources } = require('../src/research-evidence');
const { resolveSources } = require('../src/paper-sources');
const { prompt } = require('../src/mender');
const { floorPrompt } = require('../src/floor-talk');

// what the survey of 2026-12-24 had on its ledger when it stopped
const ERROR = '已连续补查 6 个问题仍缺少关键证据：需补可打开的对照依据。当前未读到：https://arxiv.org/abs/2401.00001。已保留现有原文和反馈，请人工确认方向或先进入受控验证';
const doc = { template: 'survey', status: 'waiting', step: 'review', error: ERROR, feedback: '方案二没有出处',
  unread: [{ source: 'https://arxiv.org/abs/2401.00001', why: '读取 PDF 原文需要 Poppler 的 pdftotext' }],
  field: { status: 'done', papers: 8, read: 6, fulltext: 2, pdfToolMissing: true, reading: [{ title: '甲论文', depth: '全文' }, { title: '乙论文', depth: '摘要' }] },
  surveySearch: { question: '乙论文的数字' }, surveySearchHistory: ['问题一', '问题二'] };
const ticket = { source: 's1', text: '乙论文的数字', status: 'declined', decision: '没查成，指定的资料没读到原文' };

const world = (over = {}) => make({ requests: async () => [{ id: 's1', text: '选步态方向' }, { id: 'b1', text: '登录页', attention: { failed: 1 } }],
  floorOf: (_f, id) => (id === 's1' ? { id: 'f1', name: '调研', template: 'survey' } : { id: 'f2', name: '开发', template: 'build' }),
  live: () => false, documentOf: () => doc, researchOf: () => null, ticketsOf: () => [ticket],
  workOf: async () => ({ modules: [{ name: '表单', state: 'failed', reason: '测试没过：提交后没反应', steps: [] }, { name: '样式', state: 'done' }] }), ...over });

test('the reason is given whole, with what was not read and why, the missing tool and what was looked up', () => {
  const said = documentFacts(doc, [ticket]).join('\n');
  assert.ok(said.includes(ERROR));
  assert.match(said, /https:\/\/arxiv\.org\/abs\/2401\.00001（读取 PDF 原文需要 Poppler/);
  assert.match(said, /缺少读取 PDF 正文的工具/);
  assert.match(said, /没读到全文的：乙论文（摘要）/);
  assert.match(said, /已经补查过 2 个问题：问题一；问题二/);
  assert.match(said, /补查「乙论文的数字」：没查成/);
  assert.match(said, /方案二没有出处/);
  assert.doesNotMatch(documentFacts({ ...doc, field: null }).join('\n'), /PDF 正文的工具/, 'nothing is said that is not on the ledger');
});

test('text: every stopped request, one floor of them, none that is running', async () => {
  const all = await world().text('/p');
  assert.match(all, /\[s1\] 选步态方向（调研）/);
  assert.match(all, /模块「表单」没做成（账上原话）：测试没过：提交后没反应/);
  assert.doesNotMatch(all, /样式/);
  assert.doesNotMatch(await world().text('/p', { floor: 'f1' }), /登录页/);
  assert.equal(await world({ live: () => true }).text('/p'), '');
  assert.equal(await world({ documentOf: () => ({ template: 'survey', status: 'idle' }), requests: async () => [{ id: 's1', text: '选步态方向' }] }).text('/p'), '', 'not started is not stopped');
  assert.match(await world({ held: id => id === 's1' }).text('/p'), /用户自己叫停的/);
  assert.match(await world().plain('/p'), /^「选步态方向」停下的原因：已连续补查 6 个问题/);
});

test('a long ledger is cut at a line, and one unreadable ledger does not hide the others', async () => {
  const long = Array.from({ length: 12 }, (_, i) => ({ ...ticket, text: '题' + i + '长'.repeat(400), decision: '果'.repeat(900) }));
  const said = await world({ ticketsOf: () => long, documentOf: () => ({ ...doc, error: '原'.repeat(1400) }) }).text('/p', { floor: 'f1' });
  assert.ok(said.length < 4600, String(said.length));
  assert.match(said, /原{1400}/);
  assert.match(await world({ documentOf: () => { throw new Error('坏了'); } }).text('/p'), /表单/);
});

test('research: the words it stopped with, what the check said and the end of the log', () => {
  const said = researchFacts({ ask: { kind: 'stuck', words: '训练跑崩了' }, rounds: [{ n: 2, title: '加噪声', step: 'stuck', problems: ['缺 numpy'], failureHistory: [{ why: '退出码 1', tail: 'ModuleNotFoundError: numpy' }] }] }).join('\n');
  for (const w of ['训练跑崩了', '第 2 轮「加噪声」', '缺 numpy', 'ModuleNotFoundError']) assert.ok(said.includes(w), w);
});

test('a path is only its name, a web address stays whole', () => {
  assert.equal(hidePaths('读不到 /Users/me/docs/a.pdf 和 https://arxiv.org/abs/2401.00001'), '读不到 a.pdf 和 https://arxiv.org/abs/2401.00001');
  assert.equal(hidePaths('C:\\Users\\me\\a.pdf'), 'a.pdf');
});

test('why a source could not be read is kept with it', async () => {
  const got = await surveySources(['https://arxiv.org/abs/1', 'https://arxiv.org/abs/2'], [],
    data => resolveSources(data, [], async link => { if (link.endsWith('1')) return '一段足够长的原文'; throw new Error('读取 PDF 原文需要 Poppler 的 pdftotext'); }));
  assert.equal(got.records.length, 1);
  assert.deepEqual(got.unread, [{ source: 'https://arxiv.org/abs/2', why: '读取 PDF 原文需要 Poppler 的 pdftotext' }]);
  assert.deepEqual(got.missing, ['https://arxiv.org/abs/2']);
});

test('the floor and the AI that looks into an error are shown it', () => {
  assert.match(floorPrompt({ projectName: '项目', floor: { id: 'f1', name: '调研', template: 'survey', requests: [] }, open: [], userMessage: '为什么停了', stopped: '【停着的活】甲' }), /【停着的活】甲/);
  assert.match(prompt({ rec: { type: 'document', message: 'x' }, tried: [], facts: '- 没读到原文：甲' }), /没读到原文：甲/);
});
