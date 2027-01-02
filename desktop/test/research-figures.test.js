'use strict';
// 曲线以外的图（research-figures.js）：写错的那张丢掉而不拖累一轮，样例图真的取回本机，手机和电脑拿到的是同一份数。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const figures = require('../src/research-figures');
const { cards } = require('../src/round-card');
const { readMetrics, Machines } = require('../src/machine');
const { Research } = require('../src/research');
const { PhoneLink, projectId } = require('../src/phone');

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('a picture')]);
const JPG = Buffer.concat([Buffer.from('ffd8ff', 'hex'), Buffer.from('another')]);
const tmp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'figures-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const one = f => figures.read([f])[0];
const bars = { kind: 'bars', title: '刹车距离', unit: 'm', items: [{ label: '基线', value: 0.8 }, { label: '现在', value: 0.5, err: 0.02, main: true }] };

test('a drawing that is written wrong is left out; the round keeps its numbers', () => {
  const wrong = [null, 7, { kind: 'constructor' }, { kind: 'pie' }, { kind: 'bars', items: 'x' }, { kind: 'bars', items: [{ label: 'a', value: 'NaN' }, { label: 'b', value: 1 }] },
    { kind: 'matrix', labels: ['a', 'b'], values: [[1, 2]] }, { kind: 'matrix', labels: ['a', 'b'], values: [[1, -2], [0, 1]] },
    { kind: 'heat', x: { values: [1, 2] }, y: { values: [1, 2] }, values: [[null, null], [null, null]] }];
  const data = readMetrics(JSON.stringify({ metrics: { dist: 0.5 }, figures: [...wrong, bars] }));
  assert.deepEqual(data.metrics, { dist: 0.5 });
  assert.deepEqual(data.figures.map(f => f.kind), ['bars']);
  for (const raw of [undefined, null, 'x', {}, wrong]) assert.equal(readMetrics(JSON.stringify({ metrics: { dist: 1 }, figures: raw })).figures, undefined);
  assert.equal(figures.read(Array(9).fill(bars)).length, figures.MAX_FIGURES);
});
test('a share of more than five parts is drawn as bars, the largest first', () => {
  const share = n => one({ kind: 'share', title: 't', items: Array.from({ length: n }, (_, i) => ({ label: 'p' + i, value: i + 1 })) });
  assert.equal(share(5).kind, 'share');
  assert.equal(share(6).kind, 'bars');
  assert.deepEqual(share(6).items.map(i => i.value), [6, 5, 4, 3, 2, 1]);
});
test('the line of best trade-offs is found here, and only when both directions are known', () => {
  const points = [[1, 1], [2, 5], [3, 4], [4, 8], [5, 8]].map(([x, y]) => ({ x, y }));
  assert.deepEqual(one({ kind: 'scatter', x: { label: '用时', better: 'low' }, y: { label: '准', better: 'high' }, points }).front, [0, 1, 3]);
  assert.equal(one({ kind: 'scatter', x: { label: '用时' }, y: { label: '准', better: 'high' }, points }).front, undefined);
});
test('a long replay is thinned with both ends kept; time that runs backwards is refused', () => {
  const track = n => Array.from({ length: n }, (_, i) => [i, i * 2]);
  const got = one({ kind: 'replay', tracks: [{ label: 'a', points: track(5000) }] }).tracks[0].points;
  assert.equal(got.length, 200);
  assert.deepEqual([got[0], got.at(-1)], [[0, 0], [4999, 9998]]);
  assert.equal(one({ kind: 'replay', tracks: [{ label: 'a', points: [[1, 0], [0, 1]] }] }), undefined);
});

const engineOf = (dir, picture) => new Research({ dir, machines: { picture }, workspaceFor: () => null });
const round = (n, value, extra = {}) => ({ n, title: 't' + n, plan: { title: 't' + n }, step: 'decided', trace: { commit: 'c' + n }, change: { commit: 'c' + n },
  data: { metrics: { dist: value } }, verdict: [{ key: 'dist', value, pass: value <= 0.5 }], ...extra });
const stateOf = rounds => ({ request: 'q1', folder: '/p', log: [], roadmap: { thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5, unit: 'm' }] }, rounds });

test('sample pictures come back from the training machine into the round; a missing or fake one is dropped', async t => {
  const dir = tmp(t), files = { 'figs/a.png': PNG, 'figs/b.jpg': JPG, 'figs/fake.png': Buffer.from('<svg onload=x>') }, asked = [];
  const engine = engineOf(dir, async (machine, rel, max, { workCopy }) => { asked.push([machine.folder, rel, workCopy]); return files[rel] || null; });
  const r = { ...round(0, 0.8), step: 'run', fixes: 0, run: { config: { kind: 'local', folder: '/train' } }, trace: { attempts: ['job1'] } };
  delete r.data;
  const state = stateOf([r]);
  const data = readMetrics(JSON.stringify({ metrics: { dist: 0.8 }, figures: [bars, { kind: 'images', title: '样例', items: [
    { label: '一', file: 'figs/a.png', before: 'figs/b.jpg' }, { label: '二', file: 'figs/b.jpg', before: 'figs/gone.png' }, { label: '三', file: 'figs/fake.png' },
    { label: '外面', file: '../secret.png' }, { label: '绝对', file: '/etc/x.png' }] }] }));
  await engine._accept(state, r, { kind: 'local' }, data, { attempt: 'job1', maxFixes: 3, workCopy: '/copy' });
  assert.ok(asked.every(([folder, rel, copy]) => folder === '/train' && rel.startsWith('figs/') && copy === '/copy'));
  const [first, pictures] = r.data.figures;
  assert.equal(first.kind, 'bars');
  assert.deepEqual(pictures.items.map(i => [i.label, Boolean(i.before)]), [['一', true], ['二', false]]);
  engine.save(state);
  assert.equal(engine.figureImage('q1', pictures.items[0].id), 'data:image/png;base64,' + PNG.toString('base64'));
  assert.match(engine.figureImage('q1', pictures.items[0].before), /^data:image\/jpeg/);
  for (const id of ['job1/fig-0000000000000000.png', '../q1.json', 'job1/../../q1.json', '', null]) assert.throws(() => engine.figureImage('q1', id), /找不到这张图/);
});
test('a picture on this computer is read from the training folder only, never through a link', { skip: process.platform === 'win32' }, async t => {
  const dir = tmp(t), folder = path.join(dir, 'train'), machines = new Machines({});
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.png'), PNG); fs.writeFileSync(path.join(dir, 'outside.png'), PNG);
  fs.symlinkSync(path.join(dir, 'outside.png'), path.join(folder, 'link.png'));
  const get = (rel, max = 1000) => machines.picture({ kind: 'local', folder }, rel, max);
  assert.deepEqual(await get('a.png'), PNG);
  assert.equal(await get('a.png', 4), null);
  assert.equal(await get('link.png'), null);
  assert.equal(await get('none.png'), null);
  await assert.rejects(get('../outside.png'), /文件路径不对/);
});
test('the phone gets every round of the main number, and the drawings of the latest round that has some', () => {
  const state = stateOf([round(0, 0.8), round(1, 0.6, { data: { metrics: { dist: 0.6 }, figures: [bars] } }), round(2, 0.5), { n: 3, title: '正在跑', step: 'run' }]);
  const got = figures.experiment(state, cards(state));
  assert.deepEqual(got.points.map(p => [p.n, p.value]), [[0, 0.8], [1, 0.6], [2, 0.5]]);
  assert.deepEqual([got.label, got.unit, got.op, got.target, got.figuresOf], ['刹车距离', 'm', '<=', 0.5, 1]);
  assert.equal(figures.experiment(stateOf([{ n: 0, step: 'run' }]), cards(stateOf([]))), null);
});
test('finished ablations draw their own bars, the full method marked', () => {
  const v = (id, role, variant, seedValues, status = 'done') => ({ id, role, variant, disabled: [], status, seedValues });
  const ablation = { direction: 'min', primaryKey: 'dist', variants: [v('A0', 'full', '完整方案', [0.5, 0.52]), v('A1', 'drop', '去掉前馈', [0.7, 0.72]), v('A2', 'drop', '去掉限幅', [], 'pending')] };
  const state = { ...stateOf([round(0, 0.8), round(1, 0.5), round(2, 0.7, { ablationId: 'A1' })]), ablation };
  assert.deepEqual(figures.ofRound(state, state.rounds[1]), []);
  const [f] = figures.ofRound(state, state.rounds[2]);
  assert.deepEqual(f.items.map(i => [i.label, +i.value.toFixed(2), Boolean(i.main)]), [['完整方案', 0.51, true], ['去掉前馈', 0.71, false]]);
  assert.equal(f.target, 0.5);
  assert.deepEqual(figures.experiment(state, cards(state)).points.map(p => p.n), [0, 1]);   // an ablation is not a step of the curve
});
test('the phone asks for one project\'s experiment and only for pictures by name', async t => {
  const calls = [];
  const link = new PhoneLink({ dataDir: tmp(t), actions: { listProjects: async () => [{ folder: '/p', name: 'P', items: [] }], folderFor: async id => (id === projectId('/p') ? '/p' : null),
    appState: async () => ({}), experiment: (...a) => { calls.push(a); return { points: [] }; }, experimentImage: (...a) => { calls.push(a); return 'data:image/png;base64,'; } } });
  const ask = (name, body) => link._act(name, { project: projectId('/p'), request: 'q1', ...body });
  assert.deepEqual(await ask('experiment'), { points: [] });
  assert.deepEqual(await ask('experiment-image', { image: 'job/fig.png' }), { src: 'data:image/png;base64,' });
  await assert.rejects(ask('experiment-image', { image: {} }), /请求格式不对/);
  assert.deepEqual(calls, [['/p', 'q1'], ['/p', 'q1', 'job/fig.png']]);
});
