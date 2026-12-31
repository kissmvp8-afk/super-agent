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
// A round of three plans tried side by side (research.js round.fork.children), as the real projection gives it: one at 审改动, one in training with
// a first number, one done. `over`: the round went to the best of them.
const forkState = ({ over = false } = {}) => ({ confirmed: true, status: 'running',
  roadmap: { goal: '认得更准', by: 'claude', model: 'claude-opus-5-6', effort: 'high', thresholds: [{ key: 'map', label: 'mAP', op: '>=', target: 0.75 }] },
  rounds: [{ n: 2, title: '同时试 3 个方案', step: over ? 'critique' : 'fork', fork: { children: [
    { id: 'x-r2c0', title: '加大输入分辨率', plan: { what: '输入从 640 提到 960' }, provider: 'claude', model: 'claude-opus-5-6', effort: 'high', step: 'review', change: { summary: '输入改到 960，批量减半' }, log: [{ step: 'change', at: T - 9000 }, { step: 'review', at: T - 4000 }] },
    { id: 'x-r2c1', title: '换损失函数', plan: { what: '改用 focal loss' }, provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium', step: 'run', change: { summary: 'focal loss，gamma 2' }, metrics: { map: 0.742 }, ...(over ? { failed: '训练中断' } : {}) },
    { id: 'x-r2c2', title: '更强的数据增强', plan: { what: '加 mosaic' }, provider: 'antigravity', model: 'gemini-4-neon', step: 'decided', done: true, passed: true, met: 1, total: 1, metrics: { map: 0.761 }, verdict: [{ key: 'map', value: 0.761, pass: true }], ...(over ? { chosen: true } : {}) },
  ].map(c => (over && c.step === 'review' ? { ...c, step: 'decided', done: true, passed: false, met: 0, total: 1, metrics: { map: 0.733 }, verdict: [{ key: 'map', value: 0.733, pass: false }] } : c)) } }] });
function forked(x = {}) {
  const { collaboration } = require('../src/collaboration'), research = forkState(x);
  const f = { id: 'l', name: '研究层', template: 'research', state: 'active', tickets: [] };
  const view = { activity: x.over ? [] : [{ request: 'q-r2c1', provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium', step: 'run' }] };
  return { ...f, rooms: [{ id: 'q', text: '提高识别精度', running: true, collaboration: collaboration(f, { id: 'q', text: '提高识别精度', running: true, research }, view, null, null, T) }] };
}
// The same floor on an ordinary round, one step after another
function serial() {
  const { collaboration } = require('../src/collaboration');
  const f = { id: 's', name: '实验层', template: 'research', state: 'active', tickets: [] };
  const research = { ...forkState(), rounds: [{ n: 1, step: 'run', change: { by: 'codex', model: 'gpt-6.3-astra', effort: 'high', summary: '学习率降到 0.001' }, review: { by: 'claude', model: 'claude-opus-5-6', verdict: 'ok' } }] };
  return { ...f, rooms: [{ id: 'z', text: '学习率', running: true, collaboration: collaboration(f, { id: 'z', text: '学习率', running: true, research }, {}, null, null, T) }] };
}
const worlds = [{ id: 'world-1', title: '分支 1a2b3c4d', decision: { at: 123, q: '包邮吗' }, detail: '1 项实验 · 2 份设计', updatedAt: T }];
module.exports = { T, floors, snapshot, forked, serial, worlds, forkState };
