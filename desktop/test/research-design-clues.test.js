'use strict';
// 「打开任务」先看见查到的东西 (2027-01-02)：以前一打开是一大张空的选题压测表，交回的线索一条都看不到。
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDom } = require('./fake-dom');
const { collaboration } = require('../src/collaboration');

const SCHEMA = { frameworks: { engineering: { goal: '目标', baseline: '基线' } }, finer: { novel: '新意' }, gaps: { evidence: '证据矛盾' } };
const opened = [];
const api = { surveyFramingOptions: async () => SCHEMA, academicKeyStatus: async () => [], openLink: async url => { opened.push(url); } };
const START = Date.now() - 65000, at = s => new Date(START + s * 1000).toISOString();
const team = [
  { provider: 'codex', name: 'ChatGPT 联网搜索 · 算法', angle: '算法', status: 'returned', count: 7, queries: ['gait control'], startedAt: START, elapsed: 20000 },
  { provider: 'claude', name: 'Claude 联网搜索 · 硬件 方案', angle: '硬件 方案', status: 'returned', count: 11, queries: ['hexapod servo'], startedAt: START, elapsed: 30000,
    leads: Array.from({ length: 11 }, (_, i) => ({ title: '线索 ' + (i + 1), url: 'https://example.org/' + (i + 1), year: 2024, summary: '摘要 ' + (i + 1) })) },
  { provider: 'grok', name: 'Grok 联网搜索 · 失败案例', status: 'failed', error: '太久没有返回，没再等' },
];
const doc = more => ({ request: 'd1', template: 'survey', status: 'running', goal: '六足机器人',
  field: { status: 'running', stage: 'read', startedAt: START, found: 58, read: 2, total: 12, searchTeam: team,
    live: { step: '精读文献与核对实测', basis: '依据：已读 2/12 篇', who: 'DeepSeek', trail: [{ label: '筛选候选文献', state: 'done' }, { label: '精读文献', state: 'doing' }] } },
  prismaSearch: [{ date: at(3), database: 'openalex', retrieved: 30 }, { date: at(4), database: 'AI 联网 · Claude', retrieved: 11 }],
  prismaScreening: [{ date: at(40), title: '论文甲', source: 'https://arxiv.org/abs/1', depth: '全文' }, { date: at(41), title: '没读到的', source: 'https://doi.org/2', depth: '未读到' },
    { date: at(-900), title: '上一次的', source: 'https://doi.org/3', depth: '摘要' }], ...more });

function page() {
  const env = createDom();
  let clicked = null;
  env.document.addEventListener = (type, fn) => { if (type === 'click') clicked = fn; };
  env.ctx.Option = class { constructor(text, value) { return Object.assign(env.document.createElement('option'), { textContent: text, value }); } };
  const make = env.document.createElement;
  env.document.createElement = tag => { const el = make(tag); if (tag === 'select') el.add = o => el.append(o); return el; };
  Object.assign(env.ctx, { requestAnimationFrame: fn => setTimeout(fn, 0), structuredClone });
  env.run('renderer/research-design.js');
  const host = env.document.createElement('div');
  env.document.body.append(host);
  const open = async d => { const el = await env.window.ResearchDesign.survey(d, api, () => {}); host.replaceChildren(el); return el; };
  // the chart beside its inspector, as workflow-pane.js puts them up
  const press = id => {
    const pane = env.document.createElement('div'), node = env.document.createElement('button'), side = env.document.createElement('aside'), go = env.document.createElement('button');
    node.className = 'wp-node is-on'; node.dataset.id = id; go.className = 'wp-open'; side.append(go); pane.append(node, side);
    clicked({ target: go });
  };
  return { env, host, open, press };
}
const folds = el => el.querySelectorAll('.doc-section').map(d => ({ name: d.querySelector('.doc-section-title').textContent, badge: d.querySelector('.doc-badge')?.textContent, open: d.open, el: d }));
const form = el => el.querySelector('.doc-revise');

test('a survey at work shows what it is doing, what came back and what was read; the empty form is folded at the bottom', async () => {
  const p = page(), el = await p.open(doc()), text = el.textContent;
  assert.match(text, /正在做精读文献与核对实测 · DeepSeek/);
  assert.match(text, /做完了：筛选候选文献/);
  assert.match(text, /已用时 1 分 \d+ 秒 · 找到 58 条来源 · 读完 2 \/ 12 篇/);
  assert.match(text, /论文库和网站另外找到 30 条/);
  const list = folds(el);
  assert.deepEqual(list.map(f => [f.name, f.badge, f.open]), [['ChatGPT 联网搜索 · 算法', '交回 7 条线索', false], ['Claude 联网搜索 · 硬件 方案', '交回 11 条线索', true],
    ['Grok 联网搜索 · 失败案例', '没查成', false], ['读过的论文', '1 篇', true]]);
  assert.equal(list[1].el.querySelectorAll('li').length, 11);
  assert.match(list[1].el.textContent, /线索 32024 · 摘要 3https:\/\/example\.org\/3/);
  await list[1].el.querySelectorAll('li')[2].querySelector('button').onclick();
  assert.deepEqual(opened, ['https://example.org/3']);
  assert.match(list[0].el.textContent, /只记了条数/, '没存下来的照实说');
  assert.doesNotMatch(text, /没读到的|上一次的/);
  assert.equal(form(el).open, false);
  assert.equal(form(el).querySelector('summary').textContent, '手动补充选题压测');
  assert.equal(el.children.at(-1), form(el));
});

test('the form left open does not greet you next time while it is empty, and stays as you have it on a redraw', async () => {
  const p = page(), first = form(await p.open(doc()));
  first.open = true; first.ontoggle();
  assert.equal(form(await p.open(doc())).open, true, '页面自己重画不收起你正在看的');
  p.host.replaceChildren();
  assert.equal(form(await p.open(doc())).open, false);
  const filled = form(await p.open(doc({ request: 'd2', framing: { framework: 'engineering', fields: { goal: '更稳' }, status: 'draft' } })));
  assert.equal(filled.querySelector('summary').textContent, '选题压测与检索日志');
});

test('opened from one search on the chart: that one is first, open, marked and scrolled to', async () => {
  const p = page();
  const { lanes } = collaboration({ id: 'f', template: 'survey', state: 'active' }, { id: 'd1', text: '六足机器人', document: doc() }, { activity: [] }, [], 'd1', Date.now());
  p.press('d1|' + lanes.find(l => l.label === '算法').id);   // the id the chart really gives it
  const el = await p.open(doc()), [one] = folds(el);
  assert.equal(one.name, '你点的这一路 · ChatGPT 联网搜索 · 算法');
  assert.equal(one.open, true);
  assert.ok(one.el.classList.contains('needs-review'));
  await new Promise(done => setTimeout(done, 20));
  assert.equal(p.env.document.scrolledTo, one.el);
  one.el.open = false; one.el.ontoggle();
  assert.equal(folds(await p.open(doc()))[0].open, false, '你收起来的，重画时不再弹开');
  p.host.replaceChildren();
  assert.doesNotMatch((await p.open(doc())).textContent, /你点的这一路/, '从别处打开就没有高亮');
  p.press('d9|search:x');
  assert.doesNotMatch((await p.open(doc())).textContent, /你点的这一路/);
});

test('a finished report keeps the clues folded, and a survey with nothing found yet shows only the folded form', async () => {
  const p = page(), el = await p.open(doc({ status: 'done', handoff: '结论', field: { ...doc().field, status: 'done', endedAt: START + 60000 } }));
  assert.ok(folds(el).every(f => !f.open));
  assert.match(el.textContent, /检索用时 1 分 0 秒/);
  const bare = await p.open({ request: 'd3', template: 'survey', status: 'running', goal: '新的' });
  assert.equal(bare.children.length, 1);
  assert.equal(form(bare).open, false);
});

test('each search keeps what it brought back, and only addresses a page was handed can be opened', async () => {
  const web = require('../src/ai-web-search'), heard = [];
  const answer = '<<<SOURCES\n' + JSON.stringify([{ title: '舵机实测', url: 'https://example.com/servo', kind: 'paper', year: 2024, summary: '功耗' }]) + '\nSOURCES>>>';
  await web.search({ goal: 'g', queries: ['q'], engines: [{ id: 'codex', run: async () => ({ output: answer }) }], signal: new AbortController().signal, onEngine: e => heard.push(e) });
  const done = heard.find(e => e.state === 'done');
  assert.equal(done.count, done.leads.length);
  assert.deepEqual([done.leads[0].title, done.leads[0].url, done.leads[0].summary], ['舵机实测', 'https://example.com/servo', '功耗']);
  assert.equal(web.offered('https://example.com/servo'), false);
  const bad = ['http://localhost:8080/x', 'http://127.0.0.1/x', 'http://router.local/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://a:b@example.com/'];
  web.offer(['https://example.com/servo', ...bad]);
  assert.equal(web.offered('https://example.com/servo'), true);
  for (const url of bad) assert.equal(web.offered(url), false, url);
});
