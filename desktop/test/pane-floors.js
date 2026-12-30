'use strict';
// Three floors as floors:list(true) gives them, for the tests of the two panes: a build with two modules side by side (one asks for you),
// a paper with its evidence, and an experiment whose training holds a card of the machine.
const T = Date.parse('2026-12-30T10:00:00Z');
const step = (name, state, x = {}) => ({ name, state, ...x });
const floors = () => [
  { id: 'b', name: '开发层', template: 'build', state: 'active', experts: ['界面设计师'], tickets: [{ id: 't1', from: 'w', to: 'b', status: 'running', text: '要一张导出后的截图' }],
    steps: { request: 'r1', title: '记账软件', steps: [step('写大纲', 'done', { took: 4000 }), step('写「登录」', 'done', { part: 'module:0', took: 31200, value: '模块1' }), step('写「导出」', 'doing', { part: 'module:1', value: '模块2' }), step('放进项目', 'todo')],
      decisions: [{ q: '登录用什么', options: ['手机号', '邮箱'], chosen: 1, rec: 0 }] },
    rooms: [{ id: 'r1', text: '记账软件', running: true, run: { startedAt: T - 60000 }, collaboration: {
      lanes: [{ id: 'module:0', kind: 'module', label: '登录', provider: 'claude', model: 'opus', status: 'done' }, { id: 'module:1', kind: 'module', label: '导出', provider: 'codex', model: 'sol', status: 'working' }],
      calls: [{ lane: 'module:1', provider: 'codex', model: 'sol', task: '写「导出」', liveAction: '跑命令' }],
      history: [{ lane: 'module:0', provider: 'claude', model: 'opus', name: '登录', kind: 'write', status: 'returned', start: T - 50000, end: T - 20000, actions: [{ name: 'Read', count: 3 }, { name: 'WebSearch', count: 2 }] },
        { lane: 'module:1', provider: 'codex', model: 'sol', name: '导出', kind: 'write', status: 'working', start: T - 10000, end: null, actions: [{ name: 'Bash', count: 4 }] }] } }] },
  { id: 'w', name: '写作层', template: 'writing', state: 'active', tickets: [], steps: { request: 'p1', steps: [step('写「方法」', 'done', { part: 'chapter:0' }), step('写「实验」', 'wait', { part: 'chapter:1' })] },
    rooms: [{ id: 'p1', text: '论文', need: { kind: 'review', words: '第 2 章等你核对' }, collaboration: {
      lanes: [{ id: 'chapter:0', kind: 'chapter', label: '方法', provider: 'claude', status: 'done' }, { id: 'chapter:1', kind: 'chapter', label: '实验', provider: 'claude', status: 'wait' }],
      history: [], claims: [{ id: 'c1', text: '刹车距离降到 0.48 米', refs: ['F1'] }], evidence: { entries: [{ id: 'S1', kind: 'source', text: '制动研究' }, { id: 'F1', kind: 'fact', text: '0.48' }] } } }] },
  { id: 'l', name: '研究层', template: 'research', state: 'active', tickets: [], steps: { request: 'e1', steps: [step('基线', 'done', { part: 'round:0' }), step('训练', 'doing', { part: 'step:train' })] },
    rooms: [{ id: 'e1', text: '刹车实验', running: true, collaboration: { calls: [{ provider: 'codex', model: 'astra', task: '训练' }], history: [{ provider: 'codex', model: 'astra', name: '基线', status: 'returned', start: T - 7200000, end: T - 7000000, actions: [] }] } }] },
];
const snapshot = (x = {}) => ({ project: { name: '刹车' }, floors: floors(), now: T, machines: [{ id: 'm', name: '实验室服务器', kind: 'ssh', gpus: [{ name: 'RTX 4090' }], slots: [{ busy: { request: 'e1' } }, {}] }],
  github: { link: { owner: 'o', repo: 'brake', branch: 'main' } }, prs: { r1: { number: 7, state: 'open' } }, ...x });
module.exports = { T, floors, snapshot };
