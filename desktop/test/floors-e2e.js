'use strict';
// End-to-end walk through a building with a research floor, in the real app window (Linux: run under xvfb-run). Fake `claude` and
// `codex` programs stand in for the vendors' CLIs; the "training machine" is this computer, the training a short shell command and
// the evaluation a Python one-liner that writes super_agent_metrics.json. No account, credential or network is used.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/floors-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESKTOP = path.resolve(__dirname, '..');
const M = {
  topic: ['<<<TOPIC_JSON', 'TOPIC_JSON>>>'],
  document: ['<<<DOCUMENT_JSON', 'DOCUMENT_JSON>>>'],
  roadmap: ['<<<ROADMAP_JSON', 'ROADMAP_JSON>>>'], change: ['<<<RESULT_JSON', 'RESULT_JSON>>>'], review: ['<<<REVIEW_JSON', 'REVIEW_JSON>>>'],
  analyze: ['<<<CONCLUSION_JSON', 'CONCLUSION_JSON>>>'], critique: ['<<<CRITIQUE_JSON', 'CRITIQUE_JSON>>>'],
};
const sq = s => "'" + s.replace(/'/g, "'\\''") + "'";
const say = (marks, value) => `printf '%s\\n' ${sq(marks[0])} ${sq(JSON.stringify(value))} ${sq(marks[1])}`;

const EVAL = "python3 -c \"import re,json;b=float(re.search(r'BRAKE = ([0-9.]+)',open('rewards.py').read()).group(1));"
  + "json.dump({'seed':42,'metrics':{'brake_distance':round(0.9/b,3),'reward':150+30*b},'curves':{'reward':[[i*100,(150+30*b)*(1-0.8**(i+1))] for i in range(30)]}},open('super_agent_metrics.json','w'))\"";
const ROADMAP = { goal: '让 tita 在 1 米/秒下刹车距离不超过 0.5 米，奖励不掉', notes: '这是 Isaac Lab 的项目，奖励在 rewards.py 里；训练日志写在 logs/。',
  thresholds: [{ key: 'brake_distance', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }, { key: 'reward', label: '平均奖励', op: '>=', target: 200, unit: '' }],
  train: 'sleep 1; echo "iteration 300 / 300"', eval: EVAL };

function fakeCli(bin, name, log) {
  const body = name === 'claude' ? `
case " $* " in *" -p "*) input=$(cat); echo "claude $*" >> '${log}'
  case " $* " in
    *" acceptEdits "*)
      case "$input" in *"第 0 轮（基线）"*) echo "# 读 TensorBoard 日志，输出 super_agent_metrics.json" > super_agent_eval.py
          ${say(M.change, { summary: '写好了评估脚本 super_agent_eval.py：读最新一次训练的 TensorBoard 日志，跑 20 次 1 米/秒刹车，输出刹车距离和平均奖励。训练配置没动。' })} ;;
        *) b=$(sed -n 's/^BRAKE = //p' rewards.py); nb=$(python3 -c "print($b+0.5)"); echo "BRAKE = $nb" > rewards.py
          ${say(M.change, { summary: '把刹车奖励的权重加大 0.5（rewards.py 的 BRAKE），其他不动。' })} ;;
      esac ;;
    *) case "$input" in
        *TOPIC_JSON*) ${say(M.topic, { floors: [
          { template: 'survey', name: '调研层', goal: '调研 tita 1 米/秒刹车方案与出处', request: '调研 tita 在 1 米/秒下的主流刹车策略与奖励设计，整理可复核出处' },
          { template: 'research', name: '研究层', goal: '让 tita 刹车距离小于 0.5 米', request: '按调研层结论设计 tita 刹车实验路线图并迭代调优' },
          { template: 'writing', name: '写作层', goal: '基于实验记录撰写 tita 刹车论文', request: '结合调研出处与研究层真实数据撰写 tita 刹车论文' },
        ] })} ;;
        *DOCUMENT_JSON*) case "$input" in
          *为目标的读者*) ${say(M.document, { title: '刹车试验报告', document: '试验控制初速度后测量制动距离。', sources: ['制动周报'] })} ;;
          *主流刹车策略*) ${say(M.document, { chosen: '分段速度衰减刹车', options: [{ title: '分段速度衰减刹车', tradeoff: '刹车平稳且稳定低于 0.5 米' }, { title: '最大反向力矩', tradeoff: '容易打滑' }], reason: '多组实测数据可复核', sources: ['Tita刹车调研2026'] })} ;;
          *) ${say(M.document, { chosen: '控制初速度', options: [{ title: '控制初速度', tradeoff: '便于复现实验' }, { title: '提高力矩', tradeoff: '设备限制' }], reason: '已有测量可复核', sources: ['制动周报'] })} ;;
          esac ;;
        *ROADMAP_JSON*)
          case "$input" in *制动周报*) echo "read survey handoff" >> '${log}' ;; esac
          case "$input" in *Tita刹车调研2026*) echo "topic survey handoff" >> '${log}' ;; esac
          ${say(M.roadmap, ROADMAP)} ;;
        *CONCLUSION_JSON*) ${say(M.analyze, { conclusion: '刹车距离比上一轮短了，平均奖励也在涨，但还没到门槛。只跑了一个随机种子，下一轮最好换两个种子确认。',
          options: [{ title: '再加大刹车奖励', what: '把 BRAKE 再加 0.5，预计刹车距离再短 20% 左右' }, { title: '加一个侧翻惩罚', what: '防止刹车太猛翻车，刹车距离可能略变长' }], recommended: 0 })} ;;
        *) echo "好的" ;;
      esac ;;
  esac
  exit 0 ;; esac` : `
if [ "$1" = "exec" ]; then input=$(cat); echo "codex $*" >> '${log}'
  case "$input" in
    *DOCUMENT_JSON*) case "$input" in
      *"目标：写一份制动试验报告"*)
        floor=$(printf '%s\\n' "$input" | sed -nE 's/.*(f-[0-9a-f]{12}) 调研层.*/\\1/p' | head -1)
        ${say(M.document, { pass: true, note: '已核对制动周报中的实测数据。', messages: [{ to: '楼总管', floor: 'TARGET_FLOOR', kind: 'reopen', text: '补充制动数据的采样条件' }] })} | sed "s/TARGET_FLOOR/$floor/g" ;;
      *) ${say(M.document, { pass: true, note: '已核对制动周报中的实测数据。' })} ;;
      esac ;;
    *CRITIQUE_JSON*) ${say(M.critique, { verdict: 'ok', problems: ['只跑了一个随机种子，提升可能有运气成分'] })} ;;
    *REVIEW_JSON*) ${say(M.review, { verdict: 'ok', problems: [] })} ;;
    *) echo "好的" ;;
  esac
  exit 0; fi`;
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (fake)"; exit 0; fi\n${body}\necho "登录成功"\n`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-floors-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, 'tita-刹车'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'rewards.py'), 'BRAKE = 1.0\n');
  const topicProject = path.join(work, 'tita-课题'); fs.mkdirSync(topicProject);
  fs.writeFileSync(path.join(topicProject, 'rewards.py'), 'BRAKE = 1.0\n');
  const vault = path.join(work, 'vault'); fs.mkdirSync(vault);
  const userData = path.join(work, 'user-data'); fs.mkdirSync(userData);
  const log = path.join(work, 'ai.log');
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakeCli(bin, 'claude', log);
  fakeCli(bin, 'codex', log);
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project, topicProject, path.join(work, '离线项目')], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude' }, notesVaults: { [project]: vault } }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', NPM_CONFIG_OFFLINE: 'true',
      SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_RESEARCH_POLL_MS: '200',
      DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' },
  });
  const errors = [];
  try {
    await app.evaluate(({ net }) => { net.fetch = async () => new Response('{}', { status: 200 }); });
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    if (process.env.SUPER_AGENT_E2E_DARK) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1120, height: 820 });
    const shot = async name => { if (!shots) return; await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, name) }); };

    // 1. The project page: a building with one floor (everything as before), 「加高一层」 on the roof.
    await page.getByText('有什么新想法？').waitFor();
    const item = page.locator('#projects-list').getByText('tita-刹车');
    await page.waitForTimeout(800);
    if (!(await item.isVisible())) { await page.locator('#left-toggle').click(); await page.waitForTimeout(800); }
    await item.click();
    await page.locator('.fl-floor').first().waitFor();
    assert.equal(await page.locator('.fl-floor').count(), 1);
    // 2. A research floor (with nothing built yet, it takes the place of the empty ground floor; templates that are not ready yet
    //    cannot be picked). Then a build floor on top of it, a shell for later (the tool that uses the results).
    await page.locator('.fl-up').click();
    await page.locator('.fl-template', { hasText: '研究实验' }).click();
    await page.locator('.fl-goal').fill('找出 1 米/秒下刹车最稳的奖励设置');
    await page.locator('.fl-add button[type=submit]').click();
    await page.locator('.fl-floor.t-research').waitFor();
    assert.ok(await page.locator('.fl-template:disabled', { hasText: '写作' }).count() === 0);   // the form closed
    await page.locator('.fl-up').click();
    assert.equal(await page.locator('.fl-template', { hasText: '写作' }).isEnabled(), true);
    await page.locator('.fl-template', { hasText: '造东西' }).click();
    await page.locator('.fl-goal').fill('把调好的刹车做成遥控器上的一个按钮');
    await page.locator('.fl-add button[type=submit]').click();
    await page.locator('.fl-floor.shell.t-build').waitFor();
    assert.deepEqual(await page.locator('.fl-level').allTextContents(), ['2F', '1F']);
    await shot('1-楼层.png');
    // An unplugged project folder stays in the list, dimmed, without an error under it.
    const listed = await page.evaluate(() => window.superAgent.listProjects());
    assert.equal(listed.find(p => p.name === '离线项目').error, null);
    await page.locator('#nav-home').click();
    await page.locator('.city-preview').click();
    const city = page.getByRole('dialog', { name: '我的小区' });
    await city.locator('summary', { hasText: '2 层' }).click();
    await shot('小区.png');
    await city.getByRole('button', { name: /2 楼/ }).click();
    assert.match(await page.locator('#input').getAttribute('placeholder'), /开发层/);

    // 3. On the research floor, the goal in one sentence: the roadmap is drafted at once (no training runs before you confirm).
    await page.locator('.fl-floor.t-research .fl-floor-main').click();
    assert.match(await page.locator('#input').getAttribute('placeholder'), /在「研究层」说说要做什么/);
    await page.locator('#input').fill('让 tita 在 1 米/秒下刹车距离小于 0.5 米');
    await page.locator('#send').click();
    await page.locator('.message .text', { hasText: '1 米/秒下刹车距离' }).waitFor();
    await page.locator('.message button').first().click();
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor({ timeout: 30000 });
    assert.equal(await page.locator('.rs-th').count(), 2);
    // 4. A training machine: this computer (the commands run in the floor's own work copy).
    await page.locator('.rs-machines button', { hasText: '添加训练机' }).click();
    await page.locator('.rs-machine-form input[name=name]').fill('这台电脑');
    await page.locator('.rs-machine-form select[name=kind]').selectOption('local');
    await page.locator('.rs-machine-form button[type=submit]').click();
    await page.locator('.rs-machine.on', { hasText: '这台电脑' }).waitFor();
    await page.locator('.rs-auto input').fill('1');
    await shot('2-路线图.png');
    await page.locator('.rs-ask button.primary', { hasText: '开跑' }).click();
    // 5. Baseline, then one round by itself; then it asks which way to go next (only one automatic round was allowed).
    await page.locator('.rs-ask .tag', { hasText: '等你选下一轮' }).waitFor({ timeout: 60000 });
    assert.equal(await page.locator('.rs-round').count(), 2);
    assert.equal(await page.locator('.rs-chart').count(), 3);   // two thresholds and the reward curve
    await page.locator('.rs-round-head').first().click();
    await shot('3-两轮之后选方案.png');
    // The same decision is reachable from a paired phone, through the real Electron actions and the real research engine.
    await page.locator('.rs-option.rec').waitFor();
    await app.evaluate(() => {
      process.getBuiltinModule('node:os').networkInterfaces = () => ({ test: [{ family: 'IPv4', address: '127.0.0.1', internal: false }] });
    });
    const pairing = new URL((await page.evaluate(() => window.superAgent.phonePair())).url);
    const post = (endpoint, body, token) => fetch(pairing.origin + '/api/' + endpoint, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
    const { token } = await (await post('pair', { code: pairing.hash.slice('#pair='.length), name: '测试手机' })).json();
    assert.ok(token);
    const buildings = await (await post('projects', {}, token)).json();
    const building = buildings.find(b => b.current);
    const offline = buildings.find(b => b.name === '离线项目');
    assert.ok(offline.brief.dim && offline.brief.folderMissing);
    const lab = building.brief.floors.find(f => f.template === 'research');
    assert.equal(lab.rooms[0].need.kind, 'choose');
    const target = { project: building.id, request: lab.rooms[0].id };
    assert.equal((await post('research', { ...target, project: offline.id }, token)).status, 404);
    const card = await (await post('research', target, token)).json();
    assert.equal(card.kind, 'choose');
    assert.equal((await post('research-choice', { ...target, version: card.version, option: card.recommended }, token)).status, 200);
    assert.equal((await post('research-choice', { ...target, version: card.version, option: card.recommended }, token)).status, 409);
    await page.locator('.rs-status', { hasText: '这一层做完了' }).waitFor({ timeout: 60000 });
    assert.match(await page.locator('.rs-round.best .rs-round-n').textContent(), /第 2 轮/);
    await shot('4-达标.png');
    // 6. Back in the project: the research floor is done; its package is in the reading room and in Obsidian.
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    await page.locator('.fl-floor.done').waitFor({ timeout: 10000 });
    await page.locator('.message button', { hasText: '做完了，看实验' }).waitFor();
    await shot('5-做完的楼.png');
    const notes = path.join(vault, 'Super Agent', 'tita-刹车');
    const logDir = fs.readdirSync(path.join(notes, '实验日志'));
    assert.equal(logDir.length, 1);
    const rounds = fs.readdirSync(path.join(notes, '实验日志', logDir[0])).sort();
    assert.ok(rounds.includes('路线图.md') && rounds.some(n => n.startsWith('第 2 轮')), rounds.join(','));
    assert.ok(fs.existsSync(path.join(notes, '资料室', '研究层.md')));
    assert.equal(fs.readFileSync(path.join(project, 'rewards.py'), 'utf8'), 'BRAKE = 1.0\n');   // the user's folder is untouched
    // The same composer runs survey and writing floors. Their independent reviews and sources arrive on the next floor.
    async function addFloor(name, goal) {
      await page.locator('.fl-up').click();
      await page.locator('.fl-template', { hasText: name }).click();
      await page.locator('.fl-goal').fill(goal);
      await page.locator('.fl-add button[type=submit]').click();
      await page.locator('.fl-add').waitFor({ state: 'hidden' });
    }
    async function submitOn(template, goal) {
      await page.locator('.fl-floor.t-' + template + ' .fl-floor-main').first().click();
      await page.locator('#input').fill(goal);
      await page.locator('#send').click();
      await page.locator('.message').filter({ has: page.getByText(goal, { exact: true }) }).getByRole('button').first().click();
    }
    await addFloor('调研决策', '比较刹车方案');
    await addFloor('研究实验', '交叉验证调研结果');
    await submitOn('survey', '比较两种制动试验设计');
    const doc = page.locator('#document-page');
    await doc.getByText('已完成独立复核').waitFor();
    assert.match(await doc.innerText(), /推荐「控制初速度」/);
    assert.match(await doc.innerText(), /Claude.*起草.*Codex.*复核/);
    assert.match(fs.readFileSync(path.join(notes, '资料室', '调研层.md'), 'utf8'), /制动周报/);
    await doc.getByRole('button', { name: '返回项目' }).click();
    await submitOn('research', '按调研结论设计复核实验');
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor();
    assert.ok(fs.readFileSync(log, 'utf8').includes('read survey handoff'));
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    await addFloor('写作', '给设备使用者整理结论');
    await submitOn('writing', '写一份制动试验报告');
    await doc.getByText('已完成独立复核').waitFor();
    assert.match(await doc.innerText(), /试验控制初速度后测量制动距离/);
    assert.match(fs.readFileSync(path.join(notes, '资料室', '写作层.md'), 'utf8'), /制动周报/);
    const supplements = await page.evaluate(async () => (await window.superAgent.listRequests()).filter(r => r.text === '补充制动数据的采样条件'));
    assert.equal(supplements.length, 1, 'a report to the manager became one real downstairs request');

    // 7. One-click 「研究课题」 on an empty project: one sentence -> 3 floors & each floor's first request -> insert/remove floor
    //    between research and writing -> confirm -> 1F survey conclusion automatically becomes 2F research roadmap input.
    await doc.getByRole('button', { name: '返回项目' }).click();
    const topicItem = page.locator('#projects-list').getByText('tita-课题');
    if (!(await topicItem.isVisible())) { await page.locator('#left-toggle').click(); await page.waitForTimeout(400); }
    await topicItem.click();
    await page.locator('.fl-topic-btn').waitFor();
    await page.locator('.fl-topic-btn').click();
    await page.locator('.fl-topic-goal').fill('让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
    await page.locator('.fl-topic-form button[type=submit]').click();
    await page.locator('.fl-topic-confirm').waitFor({ timeout: 20000 });
    assert.deepEqual(await page.locator('.fl-level').allTextContents(), ['3F', '2F', '1F']);
    assert.equal(await page.locator('.fl-topic-confirm .fl-topic-req').count(), 3);
    // Insert a 开发层 between 2F 研究层 and 3F 写作层, then remove it cleanly.
    await page.locator('.fl-up').click();
    await page.locator('.fl-template', { hasText: '造东西' }).click();
    const betweenVal = await page.locator('.fl-pos option', { hasText: '插在 2F 研究层 和 3F 写作层 之间' }).getAttribute('value');
    assert.ok(betweenVal, 'can choose inserting between 2F 研究层 and 3F 写作层');
    await page.locator('.fl-pos').selectOption(betweenVal);
    await page.locator('.fl-goal').fill('把调好的刹车接上真机遥控器');
    await page.locator('.fl-add button[type=submit]').click();
    await page.locator('.fl-floor.t-build').waitFor();
    assert.deepEqual(await page.locator('.fl-level').allTextContents(), ['4F', '3F', '2F', '1F']);
    await page.locator('.fl-floor.t-build .fl-remove').click();
    await page.locator('.fl-floor.t-build').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.locator('.fl-level').allTextContents(), ['3F', '2F', '1F']);
    // Confirm -> 1F survey runs, finishes, and automatically launches 2F research with 1F's conclusion in its roadmap prompt.
    await page.locator('.fl-topic-confirm button[type=submit]', { hasText: '确认开工' }).click();
    await page.locator('.fl-floor.t-survey.done').waitFor({ timeout: 30000 });
    await page.locator('.fl-floor.t-research.active .fl-floor-main').click();
    await page.locator('.message', { hasText: '按调研层结论设计 tita 刹车实验路线图' }).waitFor({ timeout: 20000 });
    await page.locator('.message', { hasText: '按调研层结论设计 tita 刹车实验路线图' }).getByRole('button').first().click();
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor({ timeout: 30000 });
    assert.ok(fs.readFileSync(log, 'utf8').includes('topic survey handoff'), '1F survey conclusion automatically became 2F research roadmap input');
    assert.deepEqual(errors, []);
    console.log('floors e2e: ok');
  } catch (error) {
    if (shots) { const p = await app.firstWindow(); await p.screenshot({ path: path.join(shots, 'fail.png') }).catch(() => {}); }
    console.error(errors);
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
}

main().catch(error => { console.error(error); process.exit(1); });
