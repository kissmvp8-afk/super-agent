'use strict';
// 「停下」真的停下、「继续」从停的那一步接着做（stop-words.js 听、held-work.js 记、stop-work.js 办）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hear, asksStopped, claimsStopped, mentionsStop } = require('../src/stop-words');
const { HeldWork } = require('../src/held-work');
const { Documents } = require('../src/documents');
const { make } = require('../src/stop-work');

const temp = t => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-work-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };
const until = async (ok, ms = 20000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) throw new Error('等太久：' + ok); await new Promise(r => setTimeout(r, 15)); } };

test('words: a short order to stop or go on is heard, a question or a task that mentions stopping is not', () => {
  for (const s of ['停下', '停！', '暂停', '先停一下', '都停了吧', '整个项目都停下', '别做了', '先不要调研了', '把调研停了', '我不是让你暂停了吗', 'stop']) assert.equal(hear(s)?.do, 'stop', s);
  assert.equal(hear('暂停调研').kind, 'survey');
  assert.equal(hear('停止训练').training, true);
  assert.equal(hear('停下').training, false);
  assert.equal(hear('怎么还在跑').after, true, 'only a complaint when something was told to stop before');
  for (const s of ['继续', '接着做', '好的，继续', '恢复']) assert.equal(hear(s)?.do, 'resume', s);
  for (const s of ['停了吗', '暂停了没有', '不要停', '别停', '做一个番茄钟，能暂停', '加一个暂停按钮', '停车场管理系统', '第三章先别写了', '为什么停了', '说说停的原因', '继续优化登录页', '继续吗', '恢复默认设置']) assert.equal(hear(s), null, s);
  for (const s of ['训练停了', '实验中断了', '训练刚才停了', '调研恢复了', '实验又停了']) assert.equal(hear(s), null, s + '：在说发生了什么，由 AI 听');
  assert.equal(asksStopped('停了吗？'), true);
  assert.equal(claimsStopped('收到，暂停调研，保留当前进度。'), true, 'what the AI said on 2026-12-23 while the floor kept going');
  assert.equal(claimsStopped('还没停下来'), false);
  assert.equal(claimsStopped('好的，暂停按钮改成蓝色了'), false);
  assert.equal(mentionsStop('把暂停按钮改成蓝色'), false);
  assert.equal(mentionsStop('剩下的停一停再说'), true);
});

test('held: nothing but the person starts it again, and a restart remembers', async t => {
  const root = temp(t), file = path.join(root, 'held-work.json'), held = new HeldWork(file);
  const docs = new Documents({ dir: path.join(root, 'documents'), changed: () => {} });
  docs.heldWork = held;
  let runs = 0;
  docs.advance = async (_id, signal) => { runs++; await new Promise(done => signal.addEventListener('abort', done)); };
  docs.save({ request: 'd1', folder: '/p', status: 'running', step: 'draft' });
  const run = docs.start('d1');
  await new Promise(setImmediate);
  const again = docs.resume('d1');            // a 递单 that came back while it ran: queued behind the run
  held.hold('d1', { folder: '/p' });
  docs.stop('d1');
  await Promise.all([run, again]);
  await docs.resume('d1', () => true);
  await docs.start('d1');
  assert.equal(runs, 1);
  assert.equal(docs.get('d1').status, 'idle', 'its record does not say it is running');
  const restarted = new HeldWork(file);
  assert.equal(restarted.get('d1').status, 'cancelled');
  const pending = path.join(root, 'quit-work.json');
  fs.writeFileSync(pending, JSON.stringify({ items: [{ folder: '/p', request: 'd1', kind: 'floor' }, { folder: '/p', request: 'other', kind: 'floor' }] }));
  assert.deepEqual(require('../src/quit-work').make({ file: pending }).pickUp(restarted).map(i => i.request), ['other']);
  assert.deepEqual(new HeldWork(file).list('/p'), ['d1']);
  held.release('d1');
  docs.start('d1');
  await new Promise(setImmediate);
  assert.equal(runs, 2);
  await docs.pause('d1');
});

function engine(t, extra = {}) {
  const root = temp(t), held = new HeldWork(path.join(root, 'held.json'));
  const live = new Set(extra.live || []), log = [], said = [], asked = [];
  const kinds = { s1: 'survey', b1: 'build', b2: 'build', r1: 'research' }, floorOf = { s1: 'f1', b1: 'f0', b2: 'f0', r1: 'f2' };
  const plan = new Map();
  const end = id => { if (!extra.stubborn) live.delete(id); };
  const building = {
    research: { running: id => id === 'r1' && live.has(id), get: id => (id === 'r1' ? extra.research || { status: 'running' } : null), training: () => Boolean(extra.training && live.has('r1')),
      goOn: id => { log.push('go ' + id); live.add(id); }, stopAround: id => log.push('around ' + id) },
    documents: { running: id => id === 's1' && live.has(id), get: id => (id === 's1' ? { status: live.has(id) ? 'running' : 'idle' } : null), stop: id => { log.push('stop ' + id); end(id); }, start: id => { log.push('go ' + id); live.add(id); } },
    stopResearch: (_f, id) => { log.push('stop ' + id); end(id); },
  };
  const w = make({ held, building: () => building, requests: async () => Object.keys(kinds).filter(id => !(extra.delivered || []).includes(id)).map(id => ({ id, text: '事情' + id })), floorFor: (_f, id) => floorOf[id], template: (_f, id) => kinds[id],
    worker: { current: id => id === 'b1' && live.has(id), kill: async id => { log.push('kill ' + id); end(id); } },
    planning: { of: (_f, id) => (plan.has(id) ? [plan.get(id)] : []), run: (_f, id, args) => log.push('plan ' + id + ' ' + args.kind) },
    office: { of: () => [], halt: () => {} }, troubles: () => ({ desk: { list: id => (extra.retry === id ? [{ at: 1 }] : []) }, cancel: id => log.push('cancel ' + id) }),
    goOnBuild: async (_f, id) => { log.push('build ' + id); return extra.permit !== false; }, ask: async o => { asked.push(o); return { response: await extra.answer }; },
    tell: (_f, floor, text) => said.push([floor, text]), settleMs: 40, pollMs: 5, againMs: 30 });
  return { w, held, live, log, said, asked, plan, building };
}

test('stop: the whole project stops at once, only what was going is held, and 「继续」 takes all of it up', async t => {
  const f = engine(t, { live: ['s1', 'b1'], retry: 'r1' });
  const planner = Object.assign(new AbortController(), { args: { kind: 'revise', note: '改短些' } });
  planner.signal.addEventListener('abort', () => f.plan.delete('b2'));
  f.plan.set('b2', planner);
  const res = await f.w.stop('/p');
  assert.match(res.text, /^已停下：「事情s1」、「事情b1」、「事情b2」、「事情r1」/);
  assert.ok(f.log.includes('kill b1') && f.log.includes('stop s1') && f.log.includes('cancel r1'), f.log.join());
  assert.match((await f.w.stop('/p')).text, /已经停着了/);
  assert.match(await f.w.standing('/p'), /现在没有活在跑；叫停后停着的有/);
  f.log.length = 0;
  const on = await f.w.resume('/p');
  assert.equal(on.did, true);
  assert.deepEqual(f.log.sort(), ['build b1', 'go r1', 'go s1', 'plan b2 revise']);
  assert.deepEqual(f.held.list('/p'), []);
});

test('stop: the button on a request stops that one only, 「继续」 in the conversation takes it up; a change after the delivery stops too', async t => {
  const f = engine(t, { live: ['s1', 'b1'] });
  assert.match((await f.w.stop('/p', { request: 'b1' })).text, /^已停下：「事情b1」/);
  assert.deepEqual([...f.live], ['s1']);
  assert.deepEqual(f.held.list('/p'), ['b1']);
  assert.match((await f.w.resume('/p')).text, /事情b1/);
  assert.deepEqual(f.held.list('/p'), []);

  const g = engine(t, { live: ['b1'], delivered: ['b1'] });   // no longer among what is not finished
  await g.w.stop('/p', { request: 'b1' });
  assert.ok(g.log.includes('kill b1'), g.log.join());
});

test('stop: one floor only, nothing running is said plainly, and work with no approval left asks for a click', async t => {
  const f = engine(t, { live: ['s1', 'b1'], permit: false });
  assert.match((await f.w.stop('/p', { floor: 'f2' })).text, /这一层现在没有在跑的活/);
  await f.w.stop('/p', { floor: 'f0' });
  assert.deepEqual([...f.live], ['s1']);
  const res = await f.w.resume('/p', { floor: 'f0' });
  assert.match(res.text, /「事情b1」等你在卡片上点一下/);
  assert.equal(res.asks, 1, 'the island then takes the person there');
});

test('stop: what has not ended yet is never called stopped; it is said once it has', async t => {
  const f = engine(t, { live: ['s1'], stubborn: true });
  const res = await f.w.stop('/p', { floor: 'f1' });
  assert.match(res.text, /^还没停住：「事情s1」/);
  assert.doesNotMatch(res.text, /已停下/);
  f.live.delete('s1');
  await until(() => f.said.length);
  assert.deepEqual(f.said, [['f1', '「事情s1」停住了。']]);
});

test('stop: a training is asked about once; not answered or 「跑完再停」 leaves it, a click stops it, 「停止训练」 does not ask', async t => {
  let answer; const f = engine(t, { live: ['r1', 's1'], training: true, answer: new Promise(r => { answer = r; }) });
  const res = await f.w.stop('/p');
  assert.match(res.text, /已停下：「事情s1」/);
  assert.match(res.text, /「事情r1」有训练在跑/);
  assert.ok(f.live.has('r1') && f.held.has('r1'));
  assert.equal(f.asked[0].cancelId, 1, 'closing the card lets it finish');
  answer(0);
  await until(() => f.said.length);
  assert.ok(!f.live.has('r1'));
  assert.match(f.said[0][1], /训练停了/);

  const g = engine(t, { live: ['r1'], training: true, answer: 1 });
  await g.w.stop('/p');
  await new Promise(r => setTimeout(r, 20));
  assert.ok(g.live.has('r1'));
  assert.match((await g.w.stop('/p')).text, /跑完就停/);
  assert.match((await g.w.stop('/p', { training: true })).text, /已停下/);
  assert.equal(g.asked.length, 1);
});

test('offerStop: only the training is asked about, and either answer goes on by itself', async t => {
  const f = engine(t, { live: ['r1', 's1'], training: true, answer: 0 });
  await f.w.offerStop('/p', 'r1');
  assert.match(f.asked[0].detail, /事情r1/);
  assert.ok(f.log.includes('stop r1') && f.log.includes('go r1'));
  assert.ok(!f.held.has('r1') && f.live.has('s1'));
  const g = engine(t, { live: ['r1'], training: true, answer: 1 });
  await g.w.offerStop('/p', 'r1');
  assert.ok(!g.held.has('r1') && !g.log.length, 'let run: nothing is held');
});

test('stop: a training whose machine cannot be reached is not called stopped; it is called off again until it is', async t => {
  let left = true;
  const f = engine(t, { live: ['r1'], training: true });
  const research = f.building.research;
  research.training = () => left;
  research.dropTraining = async () => { f.log.push('drop'); left = false; return true; };
  const res = await f.w.stop('/p', { training: true });
  assert.ok(!f.live.has('r1'));
  assert.match(res.text, /^还没停住：「事情r1」/);
  assert.equal(res.status, 'stop_unknown');
  await until(() => f.said.length);
  assert.ok(f.log.includes('drop'));
  assert.equal(new HeldWork(f.held.file).get('r1').status, 'cancelled');
  assert.match(f.said[0][1], /停住了/);
});

test('research: a training let run to its end stops there, and 「继续」 goes on from the next step', { skip: process.platform === 'win32' }, async t => {
  const { Research, MARKS } = require('../src/research');
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
  const root = temp(t), project = path.join(root, 'project'), gate = path.join(root, 'gate');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'), "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: 0.4 } }));\n");
  const store = new MachineStore(path.join(root, 'machines.json')), machine = store.put({ kind: 'local', name: '本机', folder: '' }), machines = new Machines({ store });
  const status = machines.status.bind(machines);
  machines.status = async (m, job, o) => (fs.existsSync(gate) ? status(m, job, o) : { done: false, gone: false, alive: true, tail: '', exits: {} });
  const steps = [];
  const research = new Research({ dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }), workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines, machineStore: store, handsOff: () => 'easy', pollMs: 15,
    runAI: async (_p, _prompt, { activity }) => {
      steps.push(activity.step);
      if (activity.step === 'roadmap') return marked('roadmap', { goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '' });
      if (activity.step === 'change') return marked('change', { summary: '评估脚本' });
      if (activity.step === 'analyze') return marked('analyze', { conclusion: '达标', recommended: 0, options: [{ title: '停', what: '够了', stop: true }] });
      return marked(activity.step === 'review' ? 'review' : 'critique', { verdict: 'ok', problems: [] });
    } });
  const held = research.heldWork = new HeldWork(path.join(root, 'held.json'));
  research.create('rq', project, '刹车距离降到 0.5 米以内');
  await research.start('rq');
  research.confirm('rq', { machine: machine.id, autoRounds: 0 });
  const run = research.start('rq');
  await until(() => research.training('rq'));
  held.hold('rq', { folder: project });
  assert.equal(research.resting('rq'), false, 'the training is watched to its end');
  assert.equal(await research.dropTraining('rq'), false, 'not behind the back of a run that is watching it');
  fs.writeFileSync(gate, '');
  await run;
  assert.equal(research.get('rq').status, 'stopped');
  assert.equal(research.get('rq').rounds[0].step, 'analyze', 'its results are in, the next step has not begun');
  assert.ok(!steps.includes('analyze'));
  await research.resume('rq');
  assert.ok(!steps.includes('analyze'), 'a wake-up does not start it');
  held.release('rq');
  await research.goOn('rq');
  assert.ok(steps.includes('analyze'));
});

test('an answer that decides to stop is read as such, and a stopped floor says so', () => {
  const { floorPrompt, parseFloorOutput } = require('../src/floor-talk');
  const { COORD_START, COORD_END } = require('../src/coordinator');
  const said = (action, target = null) => '<<<REPLY\n好\nREPLY>>>\n' + COORD_START + '\n' + JSON.stringify({ action, target_request_id: target }) + '\n' + COORD_END;
  assert.equal(parseFloorOutput(said('stop'), []).action, 'stop');
  assert.equal(parseFloorOutput(said('stop'), [], { template: 'ops' }).action, 'answer');
  assert.match(floorPrompt({ projectName: 'p', floor: { name: '调研层', template: 'survey', chat: [] }, view: null, open: [], userMessage: 'x', standing: '软件查到的实情：在跑' }), /软件查到的实情：在跑/);

  const { buildingBrief } = require('../src/neighborhood');
  const BoardFeed = require('../src/renderer/board-feed');
  const brief = (status, heldOf) => buildingBrief({ floors: [{ id: 'f1', level: 1, name: '调研层', template: 'survey', state: 'active', requests: ['s1'] }], views: [{ id: 's1', text: '查资料' }],
    document: () => ({ status, step: 'draft', template: 'survey' }), research: () => null, running: () => status === 'running', heldOf }).floors[0];
  const going = brief('running', () => false), rest = brief('idle', () => true);
  assert.equal(BoardFeed.word(going), '在做');
  assert.equal(BoardFeed.word(rest), '已暂停');
  assert.match(rest.steps.title, /（已暂停）$/);
  assert.match(rest.steps.lead, /^暂停在这里：下一步/);
  assert.ok(!rest.steps.steps.some(s => s.state === 'doing'));
  assert.match(rest.rooms[0].words, /已暂停/);
});
