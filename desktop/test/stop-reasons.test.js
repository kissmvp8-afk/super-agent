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

// 2026-12-25 实测：问总管「研究层在等我决定什么」，只说了等确认路线图，漏了伦理批件、预审「大修」的 5 条风险和用不了的服务器
const RISKS = ['同人混入实验和去重规则冲突', '降低误报的比较标准没定', '样本量不够', '标注不一致', '没有外部验证'].map((title, i) => ({ severity: i < 2 ? 'high' : 'medium', title, why: '结果可能解释不了', mitigation: '先定规则再跑' }));
const roadmapWaits = { confirmed: false, rounds: [], machine: null, ask: { kind: 'roadmap', words: '路线图拟好了：看一下指标门槛' },
  roadmap: { compliance: { involvesSensitivePersonalData: true }, ethicsScreen: { why: '公开驾驶员视频里有能认出来的人脸' } },
  mockReviews: [{ overallScore: 'Major Revision', fatalRisks: RISKS }], designAudit: { mockReview: { status: 'completed' } } };
const lab = over => make({ requests: async () => [{ id: 'r1', text: '疲劳检测' }], floorOf: () => ({ id: 'f3', name: '研究', template: 'research' }), live: () => false,
  documentOf: () => null, researchOf: () => roadmapWaits, ticketsOf: () => [{ source: 'r1', text: '数据集许可', status: 'declined', decision: '先退回来，指定的资料没读到原文' }],
  reachOf: async () => '刚试过，「实验室」现在连不上：它可能关机了或不在网络里', ...over });

test('a roadmap that waits: the approval, every risk of the pre-review, the machine that is down and what was not found', async () => {
  const said = await lab().text('/p', { floor: 'f3' });
  for (const w of ['必须先过伦理这一关', '敏感个人', '能认出来的人脸', 'Major Revision', '提了 5 条风险', ...RISKS.map(r => r.title), '「实验室」现在连不上', '数据集许可', '没读到原文']) assert.ok(said.includes(w), w);
  assert.match(said, /风险 1（严重）：同人混入实验和去重规则冲突。结果可能解释不了；怎么改：先定规则再跑/);
  const approved = { ...roadmapWaits, roadmap: { compliance: { involvesHuman: true, ethics: { isFormalApproval: true, committee: '校伦理委员会', approvalNumber: 'A1', protocolVersion: '1' } } } };
  assert.doesNotMatch(researchFacts(approved).join('\n'), /伦理这一关/, 'an approval that is there is not asked for');
  assert.doesNotMatch(researchFacts({ ...roadmapWaits, confirmed: true, ask: null }).join('\n'), /风险 1/, 'a confirmed roadmap no longer waits for it');
  // the ethics questions (research-ethics.js): the one open now, not the one the card was written with
  const at = ethicsAsk => researchFacts({ ...roadmapWaits, roadmap: { ...roadmapWaits.roadmap, ethicsAsk } }).join('\n'), answer = { text: '我自己收集', at: 1 };
  assert.match(at({ asked: true }), /现在要用户答的一题：这个课题用的数据从哪来/);
  assert.match(at({ asked: true, answer }), /已经答了「我自己收集」，AI 正在看/);
  assert.match(at({ asked: true, answer, verdict: { needs: 'yes', why: '要招募被试' } }), /要招募被试.*「已经有批件」/);
  assert.match(await lab({ reachOf: async () => { throw new Error('坏了'); } }).text('/p'), /伦理/, 'not being able to ask the machine hides nothing else');
});

test('the card that only says 「等你确认」 opens to the same facts, without calling the machine', async () => {
  const { wantsWhy, cardsFor, cleanCards, askNote } = require('../src/pending-cards');
  let asked = 0;
  const told = await lab({ reachOf: async () => { asked++; return ''; } }).told('/p');
  assert.equal(asked, 0);
  assert.match(told.get('r1'), /^等你决定：路线图拟好了/);
  assert.match(told.get('r1'), /风险 5：没有外部验证/);
  const [card] = cardsFor([{ id: 'p:r1:roadmap', kind: 'roadmap', label: '实验路线图等你确认', request: 'r1' }]);
  assert.equal(wantsWhy(card), true);
  assert.match(cleanCards([{ ...card, detail: told.get('r1') }])[0].detail, /伦理/);
  assert.equal(wantsWhy({ ...card, kind: 'merge' }), false);
  assert.match(askNote({ cards: [card], total: 1 }), /1\. 实验路线图等你确认/);
});

test('whether a training machine answers is asked shortly and once, and only where it says something', async () => {
  const at = { now: 0 }, ran = [];
  const machines = [{ id: 'a', name: '实验室', kind: 'ssh', host: 'lab', platform: 'none' }, { id: 'b', name: '租的', kind: 'ssh', host: 'x', platform: 'autodl' }, { id: 'c', name: '本机', kind: 'local' }];
  const reach = require('../src/machine-reach').make({ list: () => machines, now: () => at.now, sshArgs: () => ['-o', 'BatchMode=yes'], wordsOf: () => '它可能关机了',
    exec: async (file, args, { signal }) => { assert.ok(signal); ran.push([file, ...args]); return { code: 255, tail: 'timed out' }; } });
  assert.match(await reach({ machine: 'a' }), /^刚试过，「实验室」现在连不上：它可能关机了。恢复之前跑不了训练$/);
  assert.match(await reach({ machine: null }), /「实验室」现在连不上/);
  assert.deepEqual(ran, [['ssh', '-o', 'BatchMode=yes', 'lab', 'echo ok']], 'remembered; a machine rented by the hour is left alone');
  at.now = 5 * 60000; await reach({ machine: 'a' });
  assert.equal(ran.length, 2);
  assert.equal(await reach({ machine: 'c' }), '');
  assert.equal(await reach({ machine: 'a', roadmap: { collection: 'manual' } }), '');
  assert.match(await require('../src/machine-reach').make({ list: () => [] })({}), /还没有添加训练机/);
});
