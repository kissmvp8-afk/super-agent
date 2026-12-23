'use strict';
// 过程回放的长卷：the layout (request-scroll-plan.js), the words that open it, and what main.js lets the page keep.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { layout, span } = require('../src/renderer/request-scroll-plan');
const story = require('./request-story.json');
const T = story.started;

test('time runs left to right, every step has room for its face, and the seals stand where things were settled', () => {
  const p = layout(story, { now: T + 1e6, title: '月度报表' });
  assert.equal(p.done, true);
  const strokes = p.ink.filter(i => i.kind === 'write' || i.kind === 'check');
  assert.equal(strokes.length, story.steps.length);
  for (const i of strokes) assert.ok(i.x1 - i.x >= 34, 'a stroke of ' + (i.x1 - i.x));
  let last = -1;
  for (const s of [...story.steps].sort((a, b) => a.start - b.start)) { const x = p.xOf(s.start); assert.ok(x >= last); last = x; assert.ok(Math.abs(p.at(x) - s.start) < 1); }
  assert.deepEqual(p.marks.filter(m => m.kind === 'seal').map(m => m.seal), ['nuo', 'yan', 'cheng']);
  assert.ok(p.marks.at(-1).seal === 'cheng' && p.marks.at(-1).x < p.W);
});

test('modules that overlap in time never share a row, and what is sent back turns around once', () => {
  const p = layout(story, { now: T + 1e6 });
  const rows = new Map();
  for (const s of p.ink.filter(i => i.kind === 'write' || i.kind === 'check')) { const l = rows.get(s.y) || []; for (const o of l) assert.ok(s.x >= o.x1 - 33 || s.x1 <= o.x, 'two strokes on one another'); l.push(s); rows.set(s.y, l); }
  assert.equal(p.ink.filter(i => i.kind === 'back').length, story.steps.filter(s => s.outcome === 'changes').length);
  assert.ok(p.ink.some(i => i.kind === 'note'));
});

test('hours nobody worked are folded, and a wait for the person says so', () => {
  const p = layout(story, { now: T + 1e6 });
  const f = p.folds.find(x => x.you && x.to - x.from > 7200);
  assert.ok(f && /^等你 2 小时/.test(f.words), JSON.stringify(p.folds));
  assert.ok(f.x1 - f.x0 < 100);
  for (const t of p.ticks) for (const q of p.folds) assert.ok(t.x < q.x0 || t.x > q.x1);
});

test('a change after the delivery starts from the trunk again and ends in a second delivery', () => {
  const again = { ...story, marks: [...story.marks, { kind: 'applied', at: story.applied + 9000 }], applied: story.applied + 9000, tweaks: [{ module: 1, at: story.applied + 7000, applied: story.applied + 9000 }],
    steps: [...story.steps, { module: 1, kind: 'write', round: 1, ai: 'claude', start: story.applied + 7100, end: story.applied + 7700, outcome: 'ok' }, { module: 1, kind: 'review', round: 1, ai: 'codex', start: story.applied + 7700, end: story.applied + 8000, outcome: 'ok' }] };
  const p = layout(again, { now: T + 1e6 });
  assert.equal(p.marks.filter(m => m.seal === 'cheng').length, 2);
  assert.ok(p.marks.some(m => m.kind === 'name' && /再改一处$/.test(m.text)));
  assert.equal(p.done, true);
  const half = layout({ ...again, applied: null, marks: story.marks, steps: again.steps.slice(0, -1) }, { now: again.steps.at(-2).end + 5 });
  assert.equal(half.done, false);
});

test('unfinished, failed, one-module and odd stories are drawn too; no story draws nothing', () => {
  assert.equal(layout(null), null);
  assert.equal(layout({ started: T, modules: [] }), null);
  const one = { started: T, approved: T - 5, outlines: [{ ai: null, author: 'user', at: T - 9 }], modules: [{ name: '改颜色', after: [] }],
    steps: [{ module: 0, kind: 'write', round: 1, ai: 'nobody', start: T + 1, end: T + 2, outcome: 'failed' }, { module: 0, kind: 'write', round: 1, ai: 'claude', start: T + 3, end: null, outcome: null }] };
  const p = layout(one, { now: T + 60 });
  assert.equal(p.done, false);
  assert.equal(p.marks.filter(m => m.kind === 'stop').length, 1);
  assert.ok(p.ink.every(i => Number.isFinite(i.x)) && p.W > 0);
  assert.ok(layout({ ...one, steps: [], modules: [{ name: 'a', after: [0, 7] }] }, { now: T + 1 }));
  const waits = layout({ ...story, applied: null, finished: null, marks: [], decisions: story.decisions.map(d => ({ ...d, answered: null, chosen: null })) }, { now: T + 90000 });
  assert.ok(waits.marks.some(m => m.kind === 'pick' && m.open));
  const back = layout({ ...story, applied: null, marks: [...story.marks, { kind: 'unapplied', at: story.applied + 600 }] }, { now: T + 90000 });
  assert.equal(back.done, false);
  // many modules at once, all steps a second long
  const many = { started: T, approved: T, modules: Array.from({ length: 16 }, (_, i) => ({ name: '模块' + i, after: i > 7 ? [i - 8] : [] })), marks: [{ kind: 'applied', at: T + 80 }],
    steps: Array.from({ length: 16 }, (_, i) => [{ module: i, kind: 'write', round: 1, ai: 'codex', start: T + 1 + (i > 7 ? 30 : 0), end: T + 9 + (i > 7 ? 30 : 0), outcome: 'ok' }, { module: i, kind: 'review', round: 1, ai: 'claude', start: T + 9 + (i > 7 ? 30 : 0), end: T + 20 + (i > 7 ? 30 : 0), outcome: 'ok' }]).flat() };
  assert.equal(layout(many).rows, 8);
  const clock = layout(many).ticks.map(t => t.text);
  assert.equal(new Set(clock).size, clock.length, 'one minute is written once');
  assert.equal(span(8580), '2 小时 23 分');
  assert.equal(span(90000), '1 天 1 小时');
});

test('it is asked for in words, and experience replay is not it', () => {
  const { parse, cleanAction } = require('../src/assistant-intents');
  for (const w of ['回放一下', '过程回放', '看看过程回放', '帮我回放一下吧', '把刚才那条回放一下']) assert.deepEqual(parse(w), { do: 'replay' }, w);
  assert.deepEqual(parse('回放一下月度报表'), { do: 'replay', goal: '月度报表' });
  assert.deepEqual(parse('看看月度报表的过程回放'), { do: 'replay', goal: '月度报表' });
  for (const w of ['经验回放一下', '给模型加上经验回放', '做一个视频回放功能', '加一个回放按钮']) assert.notEqual(parse(w)?.do, 'replay', w);
  assert.deepEqual(cleanAction({ do: 'replay', goal: '月度报表', auto: true }), { do: 'replay', goal: '月度报表', auto: true });
});

test('only a real picture or film is kept, and only where the person says', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-')), handlers = {};
  let pick = { canceled: true }, asked = null;
  require('../src/story-actions').register({ handle: (n, f) => { handlers[n] = f; }, dialog: { showSaveDialog: async (_, o) => { asked = o; return pick; } }, getWindow: () => null,
    call: async (folder, method, p) => ({ folder, method, ...p }), folder: () => '/p', documents: () => dir });
  assert.deepEqual(await handlers['story:read']('r1'), { folder: '/p', method: 'work.story', request: 'r1' });
  await assert.rejects(handlers['story:read'](7));
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]);
  assert.deepEqual(await handlers['story:save']('png', png, '../a/b: 报表'), { saved: null });
  assert.equal(path.dirname(asked.defaultPath), dir);
  pick = { canceled: false, filePath: path.join(dir, '报表.png') };
  assert.deepEqual(await handlers['story:save']('png', png, '报表'), { saved: '报表.png' });
  assert.deepEqual([...fs.readFileSync(pick.filePath)], [...png]);
  for (const bad of [['mp4', png], ['exe', png], ['constructor', png], ['png', 'text'], ['png', new Uint8Array(3)]]) await assert.rejects(handlers['story:save'](...bad, 'x'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('its class names are its own: .rs belongs to the research card and .hs to the skyline', () => {
  const dir = path.join(__dirname, '../src/renderer');
  const names = [...new Set([...fs.readFileSync(path.join(dir, 'request-scroll.css'), 'utf8').matchAll(/\.((?:juan|scroll)[a-z-]*)/g)].map(m => m[1]))];
  assert.ok(names.length > 15);
  const others = fs.readdirSync(dir).filter(f => f.endsWith('.css') && f !== 'request-scroll.css').map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const n of names) assert.ok(!new RegExp('\\.' + n + '(?![\\w-])').test(others), n);
  const page = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const at = f => page.indexOf('"' + f + '"');
  assert.ok(at('request-scroll.css') > 0 && at('seal.js') > 0 && at('request-scroll-plan.js') < at('request-scroll.js') && at('request-scroll.js') < at('app.js'));
});
