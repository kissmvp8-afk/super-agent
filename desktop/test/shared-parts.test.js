'use strict';
// Parts that were written two or three times and are one now (2026-12-26): the words for tools, the form that adds a machine (main side:
// servers:add), 补充资料, the pixel person; and the entries that moved.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MachineStore } = require('../src/machine');
const ToolWords = require('../src/tool-words');
const SRC = path.join(__dirname, '../src');
const read = name => fs.readFileSync(path.join(SRC, name), 'utf8');

test('a tool has one name everywhere', () => {
  assert.equal(ToolWords.wordOf('Bash'), '跑命令');
  assert.equal(ToolWords.wordOf('WebSearch'), '联网检索');
  assert.equal(ToolWords.wordOf('constructor'), ToolWords.OTHER, 'not a word of the prototype');
  assert.equal(ToolWords.wordOf(undefined), ToolWords.OTHER);
  for (const name of ['collaboration.js', 'renderer/collab-stream.js', 'renderer/swarm-figures.js']) {
    assert.match(read(name), /ToolWords|tool-words/, name);
    assert.doesNotMatch(read(name), /(multiedit|todowrite)\s*:/i, name + ' keeps no table of its own');
  }
  assert.ok(read('renderer/index.html').indexOf('tool-words.js') < read('renderer/index.html').indexOf('collab-stream.js'), 'loaded before its first use');
});

test('one form adds a machine, one box adds material, one drawing is a person', () => {
  for (const name of ['renderer/servers.js', 'renderer/research.js']) assert.match(read(name), /MachineForm\.create/, name);
  for (const name of ['renderer/app.js', 'renderer/research.js']) assert.match(read(name), /MaterialSupply\.box/, name);
  for (const name of ['renderer/building.js']) { assert.match(read(name), /\.person\(/, name); assert.doesNotMatch(read(name), /function person\(/, name); }
  const html = read('renderer/index.html');
  for (const part of ['machine-form.js', 'material-supply.js']) assert.ok(html.indexOf(part) > 0 && html.indexOf(part) < html.indexOf('"research.js"'), part);
});

test('the entries that moved are where they are said to be', () => {
  const html = read('renderer/index.html');
  assert.doesNotMatch(html, /id="(dispatch-choices|memory-line|tool-wheel|roles-step|professional-settings|papers-depth|papers-engine|papers-count|cleaner-frequency|isle-project-list)"/);
  assert.match(html, /id="dispatch-links"/);
  assert.match(html, /class="side-rail"/);
  assert.match(html, /id="side-pane"/);
  assert.match(html, /id="recents-list"/);
  const header = html.slice(html.indexOf('<header class="bar">'), html.indexOf('</header>'));
  assert.doesNotMatch(header, /负载/, '负载 has one way in on the page: the list pane');
  assert.equal(html.split('>负载<').length, 2);
  assert.doesNotMatch(header, /id="rank-open"/, '排行榜 moved out of the top bar');
  const cost = html.slice(html.indexOf('id="cost-step"'), html.indexOf('</section>', html.indexOf('id="cost-step"')));
  assert.match(cost, /id="rank-open"/, '排行榜 lives inside 花销');
  assert.doesNotMatch(cost, /id="(review-strict|review-always|counterexamples-on)"/, 'safety switches folded out of 花销');
  const adv = html.slice(html.indexOf('class="settings-advanced"'));
  for (const id of ['review-strict', 'review-always', 'counterexamples-on', 'dev-tools-on']) {
    assert.ok(adv.indexOf('id="' + id + '"') > 0 && adv.indexOf('id="' + id + '"') < adv.indexOf('</details>'), id + ' is folded into 高级 → 安全与验证');
  }
  const team = html.slice(html.indexOf('id="custom-roles-step"'));
  const teamBody = team.slice(0, team.indexOf('</section>'));
  assert.match(teamBody, /id="expert-apartment"/, '团队 keeps primary 专家公寓 entry');
  assert.doesNotMatch(teamBody, /id="(custom-role-public|roles-step)"/);
  const teamMoreStart = teamBody.indexOf('<details class="team-more">');
  const teamMoreEnd = teamBody.indexOf('</details>', teamMoreStart);
  assert.ok(teamMoreStart > 0 && teamMoreEnd > teamMoreStart, '团队 folds secondary actions into default-collapsed details.team-more');
  const teamMore = teamBody.slice(teamMoreStart, teamMoreEnd);
  for (const id of ['team-import', 'custom-role-new', 'custom-role-starters']) {
    assert.match(teamMore, new RegExp('id="' + id + '"'), id + ' is reachable inside details.team-more');
  }
  assert.doesNotMatch(teamBody.slice(0, teamMoreStart), /id="(team-import|custom-role-new|custom-role-starters)"/, 'secondary team actions are not top-level beside 专家公寓');
  assert.doesNotMatch(read('renderer/memory-page.js'), /function allows\(/, 'Memory removes duplicate 点头 section');
  assert.doesNotMatch(read('renderer/app.js'), /starterChips/);
  // UI-2: desktop removes district home/skyline, adds top-bar breadcrumb dropdowns, native project-new dialog & desktop-only focus-chat.css
  assert.match(html, /focus-chat\.css/, 'desktop loads focus-chat.css');
  assert.doesNotMatch(html, /home-sky\.(css|js)|id="assistant-input"|id="home-ideas"|id="assistant-clear"/, 'desktop removes home-sky and district chat');
  for (const id of ['crumb-project-menu', 'crumb-task-menu', 'project-new-dialog', 'proj-create-form', 'welcome-new-project', 'welcome-open-folder', 'repo-take']) {
    assert.match(html, new RegExp('id="' + id + '"'), id + ' present in desktop index.html');
  }
  assert.match(read('mobile/index.html'), /data-tab="chat"/, 'mobile district chat preserved untouched');
  for (const name of ['mobile/index.html', 'mobile/app.js', 'phone.js']) assert.doesNotMatch(read(name), /「用手机连接」/, name);
});

// servers:add with a machine that answers at once
function actions() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-parts-')), store = new MachineStore(path.join(dir, 'machines.json'));
  const calls = {}, ran = [];
  require('../src/server-actions').register({ handle: (name, fn) => { calls[name] = fn; }, store, confirm: async () => true, listHosts: () => [{ host: 'office' }], removeMachine: async id => store.remove(id),
    tools: { usable: () => store.list().filter(m => m.kind === 'ssh'), view: () => ({ jobs: [], grants: [] }), forget() {}, data: { jobs: [] } },
    setup: { connect: async ({ host }) => (host === 'me@down' ? { ok: false, words: '连不上' } : { ok: true, os: 'unix', home: '/home/me/', key: true }), uninstall: async () => {} },
    machines: { exec: async (_bin, args) => { ran.push(args.at(-1)); return { code: 0 }; }, probe: async () => ({ ok: true }) } });
  return { store, ran, call: (name, arg) => calls[name](arg) };
}

test('a machine is added with everything the shared form asks', async () => {
  const s = actions();
  const got = await s.call('servers:add', { host: 'ssh -p 2222 me@lab', folder: '~/train', paid: true, price: 2.5, maxHours: 8, autoEarlyStop: true, slurm: { partition: 'gpu', gpus: '1', time: '12:00:00', account: null } });
  assert.deepEqual([got.ok, got.known], [true, false]);
  const m = s.store.get(got.id);
  assert.deepEqual([m.host, String(m.port), m.folder, m.paid, m.price, m.maxHours, m.autoEarlyStop, m.platform, m.slurm.partition], ['me@lab', '2222', '/home/me/train', true, 2.5, 8, true, 'slurm', 'gpu']);
  assert.match(s.ran[0], /mkdir -p '\/home\/me\/train'/);
  assert.equal((await s.call('servers:add', { host: 'me@down' })).ok, false);
  assert.equal(s.store.list().length, 1, 'not reached, not kept');
  await assert.rejects(s.call('servers:add', { host: 'me at lab' }), /用户名@地址/);
});

test('the same machine added again stays one, and leaving 租来的 out does not turn it off', async () => {
  const s = actions();
  const first = await s.call('servers:add', { host: 'me@lab', paid: true, price: 2.5, maxHours: 8 });
  const again = await s.call('servers:add', { host: 'me@lab', paid: false, autoEarlyStop: true });
  assert.deepEqual([again.known, again.id === first.id, s.store.list().length], [true, true, 1]);
  const m = s.store.get(first.id);
  assert.deepEqual([m.paid, m.price, m.maxHours, m.autoEarlyStop], [true, 2.5, 8, true]);
  const elsewhere = await s.call('servers:add', { host: 'me@lab', folder: '/data/other' });
  assert.equal(elsewhere.known, false, 'another folder is another place to train');
  assert.equal(s.store.list().length, 2);
});

test('「就是这台电脑」 is listed with the servers and says which kind it is', async () => {
  const s = actions();
  s.store.put({ name: '这台电脑', kind: 'local' });
  const v = await s.call('servers:list');
  assert.deepEqual(v.machines.map(m => [m.name, m.kind]), [['这台电脑', 'local']]);
  assert.deepEqual(v.hosts.map(h => h.host), ['office']);
});
