'use strict';
// 在一个项目里问另一个项目 (ask-across.js), in the real window (Linux: under xvfb-run) with stand-in AI programs: not named and found by
// meaning, picked with @, several that fit offered as a card, none that fits, the phone's way in. Nothing of the other project may change.
// SUPER_AGENT_E2E_SHOTS=<dir> saves screenshots.
//
//   xvfb-run -a node test/ask-across-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const { ProjectStore } = require('../src/project-store');
const { FloorStore } = require('../src/floors');
const { projectId } = require('../src/attention');
const DESKTOP = path.resolve(__dirname, '..');

// The stand-in reads what it is given: as the project's 总管 it says which project is meant, as the other one it answers from its records.
function fake(bin, log, ids) {
  for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(bin, name), `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('9.9.9 (${name === 'claude' ? 'Claude Code' : 'codex-cli'}, fake)'); process.exit(0); }
const ids = ${JSON.stringify(ids)};
let input = ''; process.stdin.on('data', d => { input += d; }).on('end', () => {
  const all = input + ' ' + process.argv.slice(2).join(' ');
  const said = (/<<<用户输入\\n([\\s\\S]*?)\\n用户输入>>>/.exec(all) || [])[1] || '';
  const out = (mark, words, json) => console.log(['<<<REPLY', words, 'REPLY>>>', '<<<' + mark, JSON.stringify(json), mark + '>>>'].join('\\n'));
  const note = kind => require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ kind, said }) + '\\n');
  if (all.includes('ACROSS_JSON')) {
    note('answer');
    const has = all.includes('一月号 1 月 8 日发出');
    return out('ACROSS_JSON', has ? '一月号 1 月 8 日发出，这是排期调研定下来的，发布帖可以直接链过去。' : '记录里还没有定，现在只写了目标。', { floor: (/\\[(f-[a-z0-9-]+)\\] 交付的结论/.exec(all) || [])[1] || null });
  }
  if (!all.includes('COORD_JSON')) { note('other'); return console.log('好'); }
  note('coordinator');
  const ask = (projects, words, question) => out('COORD_JSON', words, { action: 'ask_project', ask_projects: projects, ask_question: question });
  if (/简报|一月号/.test(said)) return ask([ids.简报], '我去问问「简报」。', '一月号哪天发出？');
  if (/那边的主色/.test(said)) return ask([ids.官网, ids.小程序], '有两个都像。', '主色定的是什么？');
  if (/价格表/.test(said)) return ask([], '没听出是哪个项目。', said);
  out('COORD_JSON', '好的。', { action: 'answer' });
});
`, { mode: 0o755 });
}

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ask-across-e2e-')));
  const [bin, home, data] = ['bin', 'home', 'data'].map(n => { const d = path.join(root, n); fs.mkdirSync(d); return d; });
  const names = ['简报', '官网', '小程序', '发布会'], folders = Object.fromEntries(names.map(n => [n, path.join(root, n)])), log = path.join(root, 'runs');
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setAvailable(['claude', 'codex']); settings.setConnected('claude', true); settings.setConnected('codex', true); settings.setRole('plan', 'claude');
  for (const n of names) { fs.mkdirSync(folders[n]); fs.writeFileSync(path.join(folders[n], 'README.md'), '# ' + n + '\n'); settings.setProject(folders[n]); }
  fake(bin, log, Object.fromEntries(names.map(n => [n, projectId(folders[n])])));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const store = new ProjectStore(path.join(data, 'projects-coord.json'));
  store.setBrief(folders.简报, { goal: '每月一期的邮件简报' });
  store.setBrief(folders.官网, { goal: '公司官网' });
  const floorsFile = path.join(data, 'floors.json'), floors = new FloorStore(floorsFile);
  const [survey] = floors.add(folders.简报, [{ template: 'survey', name: '调研层' }]);
  floors.finish(folders.简报, survey, { decision: '一月号 1 月 8 日发出' }, '排期定了：一月号 1 月 8 日发出');
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  let page;
  try {
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1180, height: 820 });
    const shoot = async name => {
      if (!shots) return;
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(900);
        await page.screenshot({ path: path.join(shots, name + (scheme === 'dark' ? '-dark' : '-light') + '.png') });
      }
    };
    const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : []);
    const kinds = from => runs().slice(from).map(r => r.kind);
    await page.waitForFunction(async () => (await window.superAgent?.state())?.providers.some(p => p.id === 'claude' && p.ready));
    await page.locator(`.project-row[data-folder="${folders.发布会}"]`).click();
    await page.waitForSelector('#input');
    // everything the other project has on record, before anyone asked it anything
    const other = () => page.evaluate(async folder => {
      const p = (await window.superAgent.listProjects()).find(x => x.folder === folder);
      return JSON.stringify([p.items, p.brief.total, p.brief.waiting, p.brief.working]);
    }, folders.简报);
    const kept = () => { const p = JSON.parse(fs.readFileSync(floorsFile, 'utf8')); const mine = (p.projects || p)[folders.简报]; assert.ok(mine?.floors.length); return JSON.stringify(mine); };
    const rooms = () => (fs.existsSync(path.join(data, 'rooms')) ? fs.readdirSync(path.join(data, 'rooms'), { recursive: true }).map(f => path.join(data, 'rooms', String(f))).filter(f => fs.statSync(f).isFile()) : [])
      .map(f => fs.readFileSync(f, 'utf8')).join('\n');
    const before = [await other(), kept()];
    const hub = page.locator('#project-hub .hub-stream'), last = hub.locator('.hub-msg.coordinator').last();
    const say = async text => { await page.fill('#input', text); await page.press('#input', 'Escape'); await page.press('#input', 'Enter'); };

    // 1. nobody named in full, no word of a rule in it: the 总管 hears which project it is, and the other one answers here
    let at = runs().length;
    await say('一月号哪天发出去？发布帖要链过去');
    await expect(last).toContainText('「简报」的总管说：一月号 1 月 8 日发出');
    await expect(last.locator('.asked-across')).toHaveText(/已问「简报」的总管 · 看的是1 楼 调研层/);
    assert.deepEqual(kinds(at), ['coordinator', 'answer'], 'two runs: one that heard it, one that answered');
    assert.equal(runs().at(-1).said, '一月号哪天发出？');
    // the line stands between who speaks and what is said, starts where the words start, and stays inside the conversation
    // measured in one go inside the page: the conversation may be redrawn between two separate measurements
    const [head, line, words, room] = await last.evaluate(li => [li.querySelector('.hub-msg-head'), li.querySelector('.asked-across'), li.querySelector('.hub-msg-text'), li.closest('.hub-stream')]
      .map(n => { const { x, y, width, height } = n.getBoundingClientRect(); return { x, y, width, height }; }));
    assert.ok(head.y + head.height <= line.y + 1 && line.y + line.height <= words.y + 1, JSON.stringify({ head, line, words }));
    assert.ok(Math.abs(line.x - words.x) < 4 && line.x + line.width <= room.x + room.width && line.height < 34, JSON.stringify({ line, words, room }));
    await shoot('1-asked');

    // 2. picked with @: the list has the other projects under the floors, and no run is spent on working out which
    at = runs().length;
    await page.fill('#input', ''); await page.locator('#input').pressSequentially('@简');
    await expect(page.locator('.mention-item.t-project')).toHaveCount(1);
    await page.locator('#input').press('Enter');
    await expect(page.locator('#input')).toHaveValue('@简报 ');
    await page.locator('#input').pressSequentially('一月号定了吗');
    await page.press('#input', 'Enter');
    await expect(hub.locator('.asked-across')).toHaveCount(2);
    assert.deepEqual(kinds(at), ['answer']);
    await page.locator('#input').pressSequentially('@');
    await expect(page.locator('.mention-item.t-project')).toHaveCount(3);
    await shoot('2-at-list');
    await page.keyboard.press('Escape'); await page.fill('#input', '');

    // 3. two that fit: a card, and only the one pressed is asked
    at = runs().length;
    await say('那边的主色定了没有？');
    await expect(last).toContainText('你问的是哪个项目？');
    assert.deepEqual(kinds(at), ['coordinator']);
    await shoot('3-which');
    await last.getByText('官网', { exact: true }).first().click();
    await expect(last.locator('.asked-across')).toHaveText(/已问「官网」/);
    assert.deepEqual(kinds(at), ['coordinator', 'answer']);
    await shoot('4-picked');

    // 4. none that fits: said, nobody asked
    at = runs().length;
    await say('价格表那个项目定稿了吗？');
    await expect(last).toContainText('谁也没问');
    assert.deepEqual(kinds(at), ['coordinator']);

    // the other project is as it was: no request, no line left, nothing said in its conversation
    assert.deepEqual([await other(), kept()], before);
    assert.equal((rooms().match(/一月号哪天发出去/g) || []).length > 0, true);
    await last.evaluate(li => li.scrollIntoView({ block: 'nearest' }));   // in one go: the conversation may still be redrawn once, and waiting for this row to hold still loses it
    // the line above the answer goes there
    await hub.locator('.asked-across').first().click();
    await expect(page.locator('#project-hub')).not.toContainText('一月号哪天发出去');
    assert.equal((await page.evaluate(() => window.superAgent.state())).project.folder, folders.简报);
    assert.deepEqual((await page.evaluate(() => window.superAgent.projectHub())).messages.filter(m => m.role === 'user'), []);
    assert.deepEqual(errors, []);
    console.log('ask across e2e ok');
  } catch (error) {
    if (shots && page) await page.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8'));
    throw error;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
