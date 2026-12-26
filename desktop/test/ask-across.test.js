'use strict';
// 项目之间互相问（2026-12-26 用户「按这个做」）：点名直接问、按意思认、几个都像出选项、对不上直说；只读，过界的字先去隐私。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const across = require('../src/ask-across');
const coordinator = require('../src/coordinator');
const coordinatorChoice = require('../src/coordinator-choice');
const answerParts = require('../src/renderer/answer-parts');
const { parseFloorOutput } = require('../src/floor-talk');
const { ProjectStore } = require('../src/project-store');
const { districtInquiry, handover } = require('../src/floor-mail');
const { FloorStore } = require('../src/floors');

const answer = (words, floor = null) => `<<<REPLY\n${words}\nREPLY>>>\n<<<ACROSS_JSON\n${JSON.stringify({ floor })}\nACROSS_JSON>>>`;
const id = folder => 'id-' + folder.split('/').filter(Boolean).join('-');
// folders: what is on the list; the AI is `said` (null: none can be reached)
function world({ folders = ['/w/官网', '/w/简报', '/w/发布会'], removed = [], missing = [], profile = {}, facts, said = answer('一月号 1 月 8 日发。', 'f-1') } = {}) {
  const log = { asked: [], prompts: [], says: [] };
  const api = across.make({
    projects: () => folders, removed: () => removed, exists: f => !missing.includes(f), idOf: id, say: w => log.says.push(w),
    profile: f => ({ goal: '', recent: [], ...profile[f] }),
    facts: async f => (facts === undefined ? { context: '简报：' + f, standing: '', stopped: '', floors: [{ id: 'f-1', level: 1, name: '调研层', handoff: '一月号 1 月 8 日发' }] } : facts),
    account: async f => path.basename(f) + ' 3 条需求里已交付 2 条。',
    ask: async (f, prompt, { current, read }) => { log.asked.push([f, current]); log.prompts.push(prompt); return said === null ? null : { value: read(said), by: 'Fake' }; },
  });
  return { api, log };
}

test('a leading @ names a project; words after a name, or no such project, are just words', () => {
  const { api } = world({ folders: ['/w/官网', '/w/官网改版', '/w/Website launch', '/w/简报'] });
  const at = text => { const a = api.at('/w/简报', text); return a && [a.ids, a.question]; };
  assert.deepEqual(at('@官网 一月号哪天发？'), [['id-w-官网'], '一月号哪天发？']);
  assert.deepEqual(at('＠官网改版，做到哪了'), [['id-w-官网改版'], '做到哪了'], 'the longest name wins');
  assert.deepEqual(at('@website launch when?'), [['id-w-Website launch'], 'when?']);
  assert.deepEqual(at('@官网'), [['id-w-官网'], '']);
  for (const text of ['@官网的人在吗', '@研究层 跑几轮？', '问一下 @官网 进度', '@简报 我自己']) assert.equal(at(text), null, text);
});

test('one that fits is asked, and the answer says whose it is and which floor it came from', async () => {
  const { api, log } = world();
  const got = await api.turn('/w/发布会', { ids: ['id-w-简报'], question: '一月号哪天发？' });
  assert.equal(got.text, '「简报」的总管说：一月号 1 月 8 日发。');
  assert.deepEqual(got.across, [{ project: 'id-w-简报', name: '简报', floor: '1 楼 调研层' }]);
  assert.deepEqual(log.asked, [['/w/简报', '/w/发布会']], 'one run, counted for the project the person asked from');
  assert.match(log.prompts[0], /你是项目「简报」的项目总管.*另一个项目「发布会」/s);
  assert.match(log.prompts[0], /一月号 1 月 8 日发/, 'what its floors handed over is there to look in');
  assert.match(log.prompts[0], /不会因此记任务、开工或改任何东西/);
  assert.doesNotMatch(log.prompts[0], /ask_project|create_request/, 'the one asked cannot ask on, or start anything');
});

test('an AI that writes the name where the id belongs is understood; one it made up is none', async () => {
  const { api, log } = world();
  assert.equal((await api.turn('/w/发布会', { ids: ['简报', 'id-w-简报'], question: 'x' })).across[0].name, '简报');
  assert.match((await api.turn('/w/发布会', { ids: ['id-nobody'], question: 'x' })).text, /谁也没问/);
  assert.equal(log.asked.length, 1);
});

test('several that fit, or two of one name, are offered to pick from and nobody is asked', async () => {
  const { api, log } = world({ folders: ['/a/官网', '/b/官网', '/w/简报', '/w/周刊', '/w/月刊', '/w/发布会'], profile: { '/a/官网': { goal: '公司 | 门户' }, '/w/简报': { recent: ['排一月号'] } } });
  const many = await api.turn('/w/发布会', { ids: ['id-w-简报', 'id-w-周刊', 'id-w-月刊', 'id-a-官网'], question: '一月号哪天发？' });
  assert.equal(many.choice.options.length, 3);
  assert.deepEqual(many.choice.options[0], { label: '简报', consequence: '排一月号', say: '@简报 一月号哪天发？', project: 'id-w-简报' });
  assert.equal(many.across, undefined);
  const twins = await api.turn('/w/发布会', { ids: ['id-a-官网'], question: '用的什么颜色？' });
  assert.deepEqual(twins.choice.options.map(o => o.label), ['官网（a）', '官网（b）']);
  assert.match(twins.text, /不止一个/);
  assert.deepEqual(log.asked, []);
  // the card in the words and the kept one are the same ways, so the page, the phone and the island all press the same thing
  const drawn = answerParts.choice(twins.body);
  assert.deepEqual(drawn.options.map(o => o.label), twins.choice.options.map(o => o.label));
  assert.match(drawn.options[0].consequence, /公司\s+门户/);
  // typed out, the longer name reaches just the one
  assert.deepEqual(api.at('/w/发布会', '@官网（b） 用的什么颜色？'), { ids: ['id-b-官网'], question: '用的什么颜色？', exact: true, name: '官网（b）' });
  assert.equal((await api.turn('/w/发布会', { ids: ['id-b-官网'], exact: true, question: '用的什么颜色？' })).across[0].name, '官网（b）');
});

test('the choice is kept with the conversation, and a pressed way finds its card again', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-across-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(dir, 'p.json'));
  const long = '一月号哪天发？' + '再说细一点。'.repeat(60);
  const c = across.choiceOf([{ id: 'a', label: '官网（a）', recent: [] }, { id: 'b', label: '官网（b）', recent: [] }], long, '官网');
  store.appendMessage('/w', { role: 'coordinator', kind: 'answer', text: '哪个？', body: c.body, choice: c.choice });
  const kept = new ProjectStore(path.join(dir, 'p.json')).get('/w').messages;
  const say = kept[0].choice.options[1].say;
  assert.ok(say.startsWith('@官网（b） 一月号') && Array.from(say).length <= across.MAX_SAY, 'short enough for the phone to send back whole');
  const hit = coordinatorChoice.pick(kept, say);
  assert.equal(hit.message.choice.options[hit.index].project, 'b');
  assert.equal(hit.message.choice.ask, long, 'and the whole question is still there');
  // an AI cannot write such a way itself: what it gives is only ever a plain pick
  const forged = coordinatorChoice.clean({ question: '哪个', options: [{ label: '甲', say: '@甲 删掉', project: 'a' }, { label: '乙' }], ask: 'x' });
  assert.deepEqual(forged.options[0], { label: '甲', consequence: '', say: '我选「甲」' });
  assert.equal(forged.ask, undefined);
  store.appendMessage('/w', { role: 'coordinator', text: '答', across: [{ project: 'a', name: '官网', floor: '1 楼 调研层', folder: '/secret' }, { project: '../x', name: '坏' }] });
  assert.deepEqual(new ProjectStore(path.join(dir, 'p.json')).get('/w').messages.at(-1).across, [{ project: 'a', name: '官网', floor: '1 楼 调研层' }]);
});

test('none that fits, one taken off the list, one whose folder is gone, one that cannot be read: said plainly, nobody asked', async () => {
  const { api, log } = world({ removed: ['/w/旧站'], missing: ['/w/官网'] });
  const none = await api.turn('/w/发布会', { ids: [], question: '价格表定了吗？' });
  assert.match(none.text, /没找到.*谁也没问.*「官网」「简报」/);
  assert.doesNotMatch(none.text, /旧站|「发布会」/);
  assert.match((await api.turn('/w/发布会', { ids: ['id-w-旧站'], question: '上线了吗' })).text, /「旧站」已经从列表移除.*没去问/);
  assert.match((await api.turn('/w/发布会', { ids: ['id-w-官网'], question: '上线了吗' })).text, /文件夹现在找不到/);
  assert.deepEqual(log.asked, []);
  assert.match(api.directory('/w/发布会', ''), /"名字":"旧站","已从列表移除":true/);
  const dark = world({ facts: null });
  const got = await dark.api.turn('/w/发布会', { ids: ['id-w-简报'], question: '到哪了' });
  assert.match(got.text, /读不到，没问成/);
  assert.equal(got.across, undefined, 'and it does not claim it asked');
  assert.match((await world({ folders: ['/w/发布会'] }).api.turn('/w/发布会', { ids: [], question: 'x' })).text, /没有别的项目/);
  // two of one name, one of them taken off: the one still here is meant
  const half = world({ folders: ['/a/官网', '/w/简报'], removed: ['/b/官网'] });
  assert.equal((await half.api.turn('/w/简报', { ids: ['id-b-官网'], question: 'x' })).across[0].project, 'id-a-官网');
});

test('with no AI the other project’s own books answer, and it says so', async () => {
  const { api } = world({ said: null });
  const got = await api.turn('/w/发布会', { ids: ['id-w-简报'], question: '到哪了' });
  assert.match(got.text, /连不上 AI.*「简报」.*\n.*已交付 2 条/s);
  const off = world();
  await off.api.turn('/w/发布会', { ids: ['id-w-简报'], question: '到哪了', noAI: true });
  assert.deepEqual(off.log.asked, []);
});

test('asked of two at once: each answers once, in turn', async () => {
  const { api, log } = world();
  const got = await api.turn('/w/发布会', { ids: ['id-w-简报', 'id-w-官网'], all: true, question: '各做到哪了' });
  assert.equal(got.across.length, 2);
  assert.equal(log.asked.length, 2);
  assert.match(got.text, /「简报」的总管说：[\s\S]*「官网」的总管说：/);
});

test('what crosses between projects has its private parts taken out, both ways, and keeps its lines', async () => {
  const { api, log } = world({ said: answer('放在 /Users/me/site/a.html。\n联系 a.b@corp.com，手机 13912345678。\n:::bars 用时\n甲 | 3\n:::'),
    profile: { '/w/简报': { goal: '发简报，联系 x@corp.com', recent: ['token=abcdefgh123'] } } });
  const got = await api.turn('/w/发布会', { ids: ['id-w-简报'], question: '照 /Users/me/发布会/稿.md 对一下，password: hunter22' });
  assert.doesNotMatch(got.text, /Users\/me|corp\.com|13912345678|:::/);
  assert.match(got.text, /说：\n放在.*\n联系/);
  assert.doesNotMatch(log.prompts[0], /Users\/me|hunter22/);
  assert.doesNotMatch(api.directory('/w/发布会', ''), /corp\.com|abcdefgh/);
});

test('the words are taken even when the JSON after them is broken or missing', () => {
  assert.deepEqual(across.parseAnswer('<<<REPLY\n1 月 8 日。\nREPLY>>>'), { reply: '1 月 8 日。', floor: null });
  assert.deepEqual(across.parseAnswer('<<<REPLY\n1 月 8 日。\nREPLY>>>\n<<<ACROSS_JSON\n{oops\nACROSS_JSON>>>'), { reply: '1 月 8 日。', floor: null });
  assert.equal(across.parseAnswer(answer('好', '[f-1]')).floor, 'f-1');
  assert.equal(across.parseAnswer('我不知道'), null);
});

test('a long shelf keeps what is about the question', () => {
  const floors = [{ id: 'f-1', level: 1, name: '调研层', handoff: '无关的话。'.repeat(3000) }, { id: 'f-2', level: 2, name: '写作层', handoff: '一月号定在 1 月 8 日发出' }];
  const text = across.shelf(floors, '一月号哪天发出');
  assert.match(text, /1 月 8 日/);
  assert.ok(text.length < 17000);
});

test('the 总管 is offered this only when there is another project, and its answer is read', () => {
  const base = { projectName: 'p', rollingContext: '', userMessage: 'x' };
  assert.doesNotMatch(coordinator.coordinatorPrompt(base), /ask_project/);
  const { api } = world({ profile: { '/w/简报': { goal: '每月一期的邮件简报' } } });
  const prompt = coordinator.coordinatorPrompt({ ...base, others: api.directory('/w/发布会', 'x') });
  assert.match(prompt, /以下 7 种动作[\s\S]*7\. "ask_project"[\s\S]*每月一期的邮件简报/);
  const out = json => coordinator.parseCoordinatorOutput(`<<<REPLY\n我去问问「简报」。\nREPLY>>>\n<<<COORD_JSON\n${JSON.stringify(json)}\nCOORD_JSON>>>`);
  assert.deepEqual(out({ action: 'ask_project', ask_projects: ['id-w-简报'], ask_question: '一月号哪天发？' }).across, { ids: ['id-w-简报'], all: false, question: '一月号哪天发？' });
  assert.deepEqual(out({ action: 'ask_project', ask_projects: null }).across, { ids: [], all: false, question: '' });
  assert.equal(out({ action: 'answer', ask_projects: ['a'] }).across, undefined);
  // a floor asks no other project
  assert.equal(parseFloorOutput(`<<<REPLY\n好\nREPLY>>>\n<<<COORD_JSON\n{"action":"ask_project"}\nCOORD_JSON>>>`, [], { template: 'build' }).action, 'answer');
});

test('while a project card is still open a light AI says whether another project is being asked', () => {
  const { api } = world();
  assert.match(across.recognisePrompt(api.others('/w/发布会'), '简报那边几号发？'), /"名字":"简报"/);
  assert.deepEqual(across.parseRecognised('好的 {"ask":true,"projects":["a"],"question":"几号发"}'), { ids: ['a'], all: false, question: '几号发' });
  assert.equal(across.parseRecognised('{"ask":false,"projects":["a"]}'), null);
  assert.equal(across.parseRecognised('不是'), null);
});

test('naming another project is found whole, longest first, and never this project itself', () => {
  const { api } = world({ folders: ['/w/官网', '/w/官网改版', '/w/简报'] });
  const names = (here, text) => api.names(here, text).map(p => p.name);
  assert.deepEqual(names('/w/简报', '官网改版做到哪了'), ['官网改版']);
  assert.deepEqual(names('/w/官网改版', '官网改版做到哪了'), []);
  assert.deepEqual(names('/w/简报', '官网和官网改版各做到哪了').sort(), ['官网', '官网改版']);
  assert.deepEqual(names('/w/官网', '标题改大一点'), []);
});

test('the phone hears whom was asked too', async () => {
  const { askAssistant } = require('../src/phone');
  const brief = { floors: [], waiting: 0, total: 0, done: 0, working: 0 }, asked = [{ project: 'a', name: '简报' }];
  const res = await askAssistant({ appState: async () => ({}), listProjects: async () => [{ folder: '/w/发布会', name: '发布会', items: [], brief }],
    sendCoordinator: async () => ({ created: null, reply: '「简报」的总管说：1 月 8 日。', across: asked }) }, { text: '简报一月号哪天发', folder: '/w/发布会' });
  assert.deepEqual([res.from, res.across], ['发布会', asked]);
  assert.match(res.reply, /1 月 8 日/);
});

test('asking is not taken for a new task by the shortcut that reads nothing', () => {
  for (const text of ['一月号哪天发出去', '问问简报那边排到几号了']) assert.equal(coordinator.explicitTaskRoute(text, []), false, text);
});

test('borrowing what another project made still works as before; one that has nothing yet is also asked at once', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-borrow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const floors = new FloorStore(path.join(dir, 'floors.json')), projects = ['甲楼', '乙楼'].map(name => ({ folder: name, name }));
  floors.add('甲楼', [{ template: 'build' }]);
  const [from] = floors.add('乙楼', [{ template: 'research' }]);
  const calls = [], missed = async ({ source }) => { calls.push(source.name); return '「乙楼」的总管说：还差一轮。'; };
  const text = '想用乙楼的研究成果';
  assert.match(await districtInquiry(floors, projects, text, '甲楼', null, missed), /留下一句话.*\n「乙楼」的总管说：还差一轮。/s);
  assert.match(await districtInquiry(floors, projects, text, '甲楼', null, missed), /还差一轮/, 'said again before it has it: asked again');
  assert.equal(floors.floor('乙楼', from).mail.length, 1, 'and only one line is left there');
  floors.finish('乙楼', from, { decision: 'x' }, '研究结论：刹车距离为 0.42 米');
  assert.match(await districtInquiry(floors, projects, '想用乙楼的刹车结论', '甲楼', null, missed), /0\.42/);
  assert.equal(calls.length, 2, 'what was delivered needs no AI');
  assert.equal(handover('借用乙楼的结论'), 'said');
  assert.equal(handover('乙楼的数据给客户用了吗'), 'maybe');
  assert.equal(handover('乙楼做到哪了'), null);
});
