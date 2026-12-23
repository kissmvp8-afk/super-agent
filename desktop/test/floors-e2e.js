'use strict';
const { checkedOptions } = require('./survey-fixture');
// End-to-end walk through a building with a research floor, in the real app window (Linux: run under xvfb-run). Fake `claude` and
// `codex` programs stand in for the vendors' CLIs; the "training machine" is this computer, the training a short shell command and
// the evaluation a Python one-liner that writes super_agent_metrics.json. No account, credential or network is used.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/floors-e2e.js
//
// FLOORS_E2E_ALL_AI=1 runs the same walk with all seven AIs connected (test/fake-ai.js stands in for each program and checks its
// command line the way the real one reads it). FLOORS_E2E_FAIL=opencode:'Error: …' (comma-separated) makes programs fail, to watch
// who takes over; FLOORS_E2E_GARBAGE=claude:OFFICE_ORDER_JSON makes one answer with a chat line instead of the report.

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DESKTOP = path.resolve(__dirname, '..');
const ALL_AI = process.env.FLOORS_E2E_ALL_AI === '1';
const M = {
  chapter: ['<<<CHAPTER_JSON', 'CHAPTER_JSON>>>'],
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

const technicalPlan = {
  goal: '保存一笔条目并返回编号',
  modules: [{ name: '保存条目', folder: 'items', what: '实现 POST /items', criteria: [{ text: '能新建条目', check: 'auto' }],
    dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } } }],
  professional: { architecture: '使用一个函数', interfaces: '提供 POST /items', data: '返回对象', stack: '使用 JavaScript' },
};
const technicalReview = valid => ({
  verdict: 'ok', problems: [], criteria: [{ index: 1, result: 'pass', evidence: '检查了 items.js' }],
  constraints: Object.keys(technicalPlan.professional).map(k => ({ id: k + '.1', result: k === 'interfaces' && !valid ? 'fail' : 'pass',
    file: 'modules/items/items.js', quote: 'createItem', evidence: k === 'interfaces' && !valid ? 'POST /items 的返回值缺少 id' : '核对 createItem 的返回对象' })),
  report: { added: 'POST /items', changed: '无', removed: '无', covered: '检查了返回对象', uncovered: '并发请求未测' },
});

const idea = { kind:'idea', title:'机器人上楼梯', research:true, reply:'先做上楼梯实验，记录是否稳定，你看这样可以吗？',
  facts:{problem:{value:'机器人能不能自己上楼梯',quote:'机器人能不能自己上楼梯'}},
  guesses:{who:'研究人员',first:'先在仿真里验证上楼梯',success:['完成一次上楼梯并记录稳定性'],skip:'先不做实机部署'},
  accept:{mode:'delegate',fields:['who','first','success','skip'],quote:'你定吧'} };
function fakeCli(bin, name, log) {
  const body = name === 'claude' ? `
case " $* " in *" -p "*) input=$(cat); echo "claude $*" >> '${log}'
  ${panelFixture(true)}
  case "$input" in *IDEA_JSON*) ${say(['<<<IDEA_JSON','IDEA_JSON>>>'],idea)}; exit 0 ;; esac
  case " $* " in
    *" acceptEdits "*)
      case "$input" in *"已确认的专业约束"*)
          mkdir -p modules/items
          if [ -f modules/items/items.js ]; then echo 'const createItem = () => ({id: 1});' > modules/items/items.js; else echo 'const createItem = () => ({});' > modules/items/items.js; fi
          ${say(M.change, {summary:'现在可以保存条目。',how_to_try:'调用 createItem'})} ;;
        *"第 0 轮（基线）"*) echo "# 读 TensorBoard 日志，输出 super_agent_metrics.json" > super_agent_eval.py
          ${say(M.change, { summary: '写好了评估脚本 super_agent_eval.py：读最新一次训练的 TensorBoard 日志，跑 20 次 1 米/秒刹车，输出刹车距离和平均奖励。训练配置没动。' })} ;;
        *) b=$(sed -n 's/^BRAKE = //p' rewards.py); nb=$(python3 -c "print($b+0.5)"); echo "BRAKE = $nb" > rewards.py
          ${say(M.change, { summary: '把刹车奖励的权重加大 0.5（rewards.py 的 BRAKE），其他不动。' })} ;;
      esac ;;
    *) case "$input" in
        *OFFICE_ORDER_JSON*) echo '{"steps":[{"action":"按已批准的路线图完成本次任务并核对记录","result":"本轮评估或本章节"}],"files":["super_agent_eval.py","rewards.py","modules/items/items.js"]}' ;;
        *"只做科研方向设计"*) echo '{"directions":[{"direction":"刹车","goal":"研究刹车控制","shared":[]}]}' ;;
        *OUTLINE_JSON*) ${say(['<<<OUTLINE_JSON','OUTLINE_JSON>>>'],technicalPlan)} ;;
        *CHAPTER_JSON*) case "$input" in
          *"本章：实验"*) if [ ! -e '${log}.bad' ]; then touch '${log}.bad'; ${say(M.chapter,{body:'刹车距离为 99 米。[[S1]]'})};
            else ${say(M.chapter,{body:'评估记录显示，{{F1}}。[[S1]]'})}; fi ;;
          *) ${say(M.chapter,{body:'固定初速度可以比较制动效果。[[S1]]'})} ;; esac ;;
        *DOCUMENT_JSON*) case "$input" in
          *为目标的读者*) ${say(M.document, { title: '刹车试验报告', document: '试验控制初速度后测量制动距离。', sources: ['制动周报'] })} ;;
          *) ${say(M.document, { chosen: '控制初速度', options: [{ title: '控制初速度', tradeoff: '便于复现实验' }, { title: '提高力矩', tradeoff: '设备限制' }], reason: '已有测量可复核', sources: ['制动周报'] })} ;;
          esac ;;
        *ROADMAP_JSON*) case "$input" in *制动周报*) echo "read survey handoff" >> '${log}' ;; esac
          case "$input" in *"专业模式已开启"*) ${say(M.roadmap, {...ROADMAP, professional: technicalPlan.professional})} ;;
            *) ${say(M.roadmap, ROADMAP)} ;; esac ;;
        *CONCLUSION_JSON*) ${say(M.analyze, { conclusion: '刹车距离比上一轮短了，平均奖励也在涨，但还没到门槛。只跑了一个随机种子，下一轮最好换两个种子确认。',
          options: [{ title: '再加大刹车奖励', what: '把 BRAKE 再加 0.5，预计刹车距离再短 20% 左右' }, { title: '加一个侧翻惩罚', what: '防止刹车太猛翻车，刹车距离可能略变长' }], recommended: 0 })} ;;
        *) echo "好的" ;;
      esac ;;
  esac
  exit 0 ;; esac` : `
if [ "$1" = "exec" ]; then input=$(cat); echo "codex $*" >> '${log}'
  ${panelFixture(true)}
  case "$input" in *IDEA_JSON*) ${say(['<<<IDEA_JSON','IDEA_JSON>>>'],idea)}; exit 0 ;; esac
  case "$input" in *PAPER_REVIEW_JSON*|*SEAT_REVIEW_JSON*) printf '%s' "$input" | python3 ${sq(path.join(__dirname, 'fixtures', 'paper-review.py'))}; exit 0 ;; esac
  case "$input" in
    *"已确认的专业约束"*) if grep -q 'id: 1' modules/items/items.js; then ${say(M.review,technicalReview(true))}; else ${say(M.review,technicalReview(false))}; fi ;;
    *DOCUMENT_JSON*) case "$input" in
      *"目标：写一份制动试验报告"*)
        floor=$(printf '%s\\n' "$input" | sed -nE 's/.*(f-[0-9a-f]{12}) 调研层.*/\\1/p' | head -1)
        ${say(M.document, { pass: true, note: '已核对制动周报中的实测数据。', checks:checkedOptions(['控制初速度','提高力矩'],'固定初速度可以比较制动效果。提高力矩受设备限制',['固定初速度','提高力矩']), messages: [{ to: '楼总管', floor: 'TARGET_FLOOR', kind: 'reopen', text: '补充制动数据的采样条件' }] })} | sed "s/TARGET_FLOOR/$floor/g" ;;
      *) ${say(M.document, { pass: true, note: '已核对制动周报中的实测数据。', checks:checkedOptions(['控制初速度','提高力矩'],'固定初速度可以比较制动效果。提高力矩受设备限制',['固定初速度','提高力矩']) })} ;;
      esac ;;
    *CHAPTER_JSON*) ${say(M.chapter,{pass:true,note:'出处原文与论断相符',sourceChecks:[{id:'S1',supported:true,evidence:'固定初速度可以比较制动效果'}]})} ;;
    *CRITIQUE_JSON*) ${say(M.critique, { verdict: 'ok', problems: ['只跑了一个随机种子，提升可能有运气成分'] })} ;;
    *REVIEW_JSON*) ${say(M.review, { verdict: 'ok', problems: [] })} ;;
    *) echo "好的" ;;
  esac
  exit 0; fi`;
  fs.writeFileSync(path.join(bin, ALL_AI ? name + '-real' : name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (fake)"; exit 0; fi\n${body}\necho "登录成功"\n`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-floors-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, 'tita-刹车'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'rewards.py'), 'BRAKE = 1.0\n');
  fs.writeFileSync(path.join(project,'制动周报.md'),'固定初速度可以比较制动效果。提高力矩受设备限制。');
  const topicProject = path.join(work, 'tita-论文'); fs.mkdirSync(topicProject);
  fs.writeFileSync(path.join(topicProject,'rewards.py'),'BRAKE = 1.0\n');
  fs.writeFileSync(path.join(topicProject,'制动周报.md'),'固定初速度可以比较制动效果。提高力矩受设备限制。\n');
  const proProject = path.join(work, '专业开发'); fs.mkdirSync(proProject);
  const vault = path.join(work, 'vault'); fs.mkdirSync(vault);
  const userData = path.join(work, 'user-data'); fs.mkdirSync(userData);
  const log = path.join(work, 'ai.log');
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakeCli(bin, 'claude', log);
  fakeCli(bin, 'codex', log);
  const simLog = path.join(work, 'ai-calls.jsonl');
  if (ALL_AI) {
    for (const name of ['claude', 'codex', 'agy', 'opencode', 'kimi', 'grok'])
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nSIM_BIN=${sq(bin)} SIM_LOG=${sq(simLog)} exec ${sq(process.execPath)} ${sq(path.join(__dirname, 'fake-ai.js'))} ${name} "$@"\n`, { mode: 0o755 });
    for (const [kind, list] of [['fail', process.env.FLOORS_E2E_FAIL], ['garbage', process.env.FLOORS_E2E_GARBAGE]])
      for (const f of (list || '').split(',').filter(Boolean)) { const i = f.indexOf(':'); fs.writeFileSync(path.join(work, kind + '-' + (i < 0 ? f : f.slice(0, i))), i < 0 ? '' : f.slice(i + 1)); }
    // API keys for DeepSeek and 智谱 (the test's keychain below hands them back as they are)
    fs.writeFileSync(path.join(userData, 'keys.json'), JSON.stringify({ deepseek: Buffer.from('sk-fake-deepseek-0000').toString('base64'), glm: Buffer.from('fake-glm-key-0000').toString('base64') }));
  }
  const ledger = new (require('../src/floors').FloorStore)(path.join(userData,'floors.json'));
  const neighbors = ['甲楼','乙楼','丙楼'].map(name => {
    const folder = path.join(work,name); fs.mkdirSync(folder);
    ledger.add(folder,[{name:'开发层',template:'build',goal:'改好表单'}]);
    const floor=ledger.list(folder)[0]; ledger.finish(folder,floor.id);
    ledger.requestReopen(folder,floor.id,{note:'补一次比较',large:true});
    return folder;
  });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project, topicProject, path.join(work, '离线项目'), ...neighbors], ...(ALL_AI ? { available: ['claude', 'codex', 'antigravity', 'deepseek', 'glm', 'kimi', 'grok'],
      connected: { claude: true, codex: true, antigravity: true, kimi: true, grok: true }, roles: { plan: 'claude' } } : { available: ['claude', 'codex'],
      connected: { claude: true, codex: true }, roles: { plan: 'claude', research:{provider:'claude',model:'opus'}, runner:{provider:'claude',model:'sonnet'} } }), notesVaults: { [project]: vault, [topicProject]:vault } }));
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
    await app.evaluate(({ net, dialog }) => {
      const original=dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox=(...args)=>args.at(-1)?.message?.includes('Obsidian') ? Promise.resolve({response:0}) : original(...args);
      net.fetch = async () => new Response('{}', { status: 200 }); });
    if (ALL_AI) await app.evaluate(({ safeStorage }) => {   // a keychain for the test: keys go back as they were written
      Object.assign(safeStorage, { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
        decryptString: b => Buffer.from(b).toString(), encryptString: t => Buffer.from(t) });
    });
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    if (process.env.SUPER_AGENT_E2E_DARK) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1120, height: 820 });
    // 现场 floats over the page while the project's main area is up: open it from its strip on the right when it is folded away
    const scene = async () => {
      await page.waitForTimeout(500);
      if (await page.locator('#side-building').isHidden() && await page.locator('#building-rail').isVisible()) { await page.locator('#building-rail').click(); await page.locator('#side-building .fl-floor').first().waitFor(); }
      else if (await page.locator('#side-building').isHidden() && await page.locator('.shell > main.staged').count()) {
        // (2026-12-16) beside the side panel there is no 现场 strip; the command palette still opens it over the page
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
        await page.locator('#palette-input').fill('展开整栋楼');
        await page.locator('#palette-list .palette-item', { hasText: '展开整栋楼' }).click();
        await page.locator('#side-building .fl-floor').first().waitFor();
      }
    };
    const pickFloor = async template => {
      // The stage may fold the floating scene while an automatic floor starts.
      // Room members stay visible and call the same selectFloor action.
      const face = page.locator('#mention-chips .mention-chip.t-' + template).first();
      await face.waitFor();
      // At this width the left panel is a spine that opens over the page while the pointer is on it, as it still is after a click on
      // 首页 or a project: a person's hand leaves it on the way to the chip, so the pointer does too.
      await page.mouse.move(page.viewportSize().width / 2, 300);
      if (await face.getAttribute('aria-pressed') !== 'true') await face.click();
    };
    const shot = async name => { if (!shots) return; await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, name) }); };
    // what used to be a button is said to the project assistant (2026-12-02)
    const say = async words => {
      await page.locator('#input').fill(words);
      await page.locator('#send').click();
      await page.waitForFunction(() => !/\S/.test(document.querySelector('#input').value.replace(/^@\S+\s*/, '')) && !document.querySelector('#composer-doing:not([hidden])'));
    };

    // 1. The project page: a building with one floor (everything as before), 「加高一层」 on the roof.
    await page.locator('#home .hs-title').waitFor();
    // Both clients read the live ledgers. Clearing one ticket removes only its building's flag.
    await page.evaluate(() => window.superAgent.setBudget(0));
    const top=page.locator('#attention-button');
    await page.getByRole('button',{name:'待你处理 4',exact:true}).waitFor();
    await app.evaluate(() => {
      process.getBuiltinModule('node:os').networkInterfaces = () => ({ test: [{ family: 'IPv4', address: '127.0.0.1', internal: false }] });
    });
    const pairing = new URL((await page.evaluate(() => window.superAgent.phonePair())).url);
    const post = (endpoint, body, token) => fetch(pairing.origin + '/api/' + endpoint, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
    const { token } = await (await post('pair', { code: pairing.hash.slice('#pair='.length), name: '测试手机' })).json();
    assert.ok(token);
    await page.evaluate(() => {
      window.districtUpdates = [];
      window.superAgent.onDistrictName(name => window.districtUpdates.push(name));
    });
    const renamed = await post('district-name', { name: '  实验小区  ' }, token);
    assert.deepEqual(await renamed.json(), { name: '实验小区' });
    await page.waitForFunction(() => window.districtUpdates.includes('实验小区'));
    assert.equal(await page.evaluate(() => window.superAgent.districtName()), '实验小区');
    assert.equal((await page.evaluate(() => window.superAgent.listProjects(true))).district.name, '实验小区');
    assert.equal(await page.evaluate(() => window.superAgent.setDistrictName('')), '我的小区');
    assert.equal((await (await post('projects', { district: true }, token)).json()).district.name, '我的小区');
    async function sameEntries() {
      const desktop=await page.evaluate(()=>window.superAgent.listProjects(true));
      const response=await post('projects',{district:true},token);
      assert.equal(response.status,200); const phone=await response.json();
      assert.deepEqual(phone.district.items,desktop.district.items);
      await top.click();
      assert.deepEqual(await page.locator('#attention-list [data-entry]').evaluateAll(ns=>ns.map(n=>n.dataset.entry)),phone.district.items.map(i=>i.id));
      await top.click(); return phone.district.items;
    }
    assert.equal((await sameEntries()).length,4);
    // 2026-12-17: the old 3D district is gone from the desktop home; the skyline's bells say the same (one per building that waits)
    const bells=()=>page.locator('#home .hs-bell b').allTextContents();
    assert.deepEqual(await bells(),['1','1','1']);
    await shot('三栋楼的铃铛.png');
    await top.click();
    // the 待你处理 sheet answers it in place, the way the district's bulletin did
    await page.locator('#attention-list li',{has:page.locator('[data-entry]',{hasText:'乙楼'})}).first().getByRole('button',{name:'暂不重开'}).click();
    await page.getByRole('button',{name:'待你处理 3',exact:true}).waitFor();
    assert.equal((await sameEntries()).length,3);
    await page.locator('#nav-home').click();
    await page.waitForFunction(()=>document.querySelectorAll('#home .hs-bell').length===2);
    await page.evaluate(()=>window.superAgent.setBudget(null));
    const item = page.locator('#projects-list').getByText('tita-刹车');
    await page.waitForTimeout(800);
    if (!(await item.isVisible())) { await page.locator('#left-toggle').click(); await page.waitForTimeout(800); }
    await item.click();
    // (2026-12-02) no floor strip and no buttons on the building: it is shown beside the chat, a picture; floors are added by the
    // building itself or by a sentence to the project assistant
    await page.locator('#side-building .fl-floor').first().waitFor();
    // (2026-12-17) who is in the room is the row of @ chips over the box, the 总管 first; no floor @'ed, so the 总管's chip is lit
    await page.locator('#mention-chips .mention-chip.t-coord.on').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#side-building .fl button:not(.fl-floor-main):not(.fl-fold)').count(), 0, '现场 has no buttons but its floors and the fold arrows');
    assert.equal(await page.locator('.fl-floor').count(), 1);
    // 2. A research floor (with nothing built yet, it takes the place of the empty ground floor). Then a build floor on top of it, a
    //    shell for later (the tool that uses the results). Each in one sentence; the assistant guesses the kind from the words.
    await say('加一层研究层：找出 1 米/秒下刹车最稳的奖励设置');
    await page.locator('.fl-floor.t-research').waitFor();
    await page.locator('.hub-msg', { hasText: '加好了' }).last().waitFor();
    await say('再加一层开发层：把调好的刹车做成遥控器上的一个按钮');
    await page.locator('.fl-floor.shell.t-build').waitFor();
    assert.deepEqual(await page.locator('.fl-level').allTextContents(), ['2F', '1F']);
    // 「再加一层」 with nothing to guess from: the assistant asks which kind, one tap each
    await say('再加一层');
    const which = page.locator('.hub-msg', { hasText: '加哪一种' }).last();
    assert.deepEqual((await which.locator('button:not(.msg-act)').allTextContents()).sort(), ['写作层', '开发层', '研究层', '调研层', '运营层'].sort());
    // 拆楼 cannot be taken back once work starts, so the assistant offers it and the button is the yes
    await say('拆掉开发层');
    const offer = page.locator('.hub-msg', { hasText: '要拆掉' }).last();
    assert.equal(await page.locator('.fl-floor.shell.t-build').count(), 1, 'nothing happens before the tap');
    await offer.getByRole('button', { name: '拆掉开发层' }).click();
    await page.locator('.fl-floor.shell.t-build').waitFor({ state: 'detached' });
    await offer.locator('.route-done', { hasText: '已拆掉「开发层」' }).waitFor();
    await say('加一层开发层：把调好的刹车做成遥控器上的一个按钮');
    await page.locator('.fl-floor.shell.t-build').waitFor();
    // (2026-12-11) 现场: with nobody @'ed and nothing waiting, every floor and the lobby are one line; ▾ opens one by hand
    assert.equal(await page.locator('.fl-facade').count(), 0, 'one line each until @ or ▾');
    assert.equal(await page.locator('.fl-floor-head').count(), 2, 'titles stay');
    await page.locator('.fl-floor.t-build .fl-fold').click();
    await page.locator('.fl-floor.t-research .fl-fold').click();
    await page.locator('.fl-lobby-strip .fl-fold').click();
    await page.locator('.fl-floor.shell.t-build .fl-win-agent.is-worker .mascot-worker').waitFor();
    await page.locator('.fl-floor.t-research .fl-win-agent .mascot').first().waitFor();
    await page.locator('.fl-lobby-strip .fl-lobby-glass .mascot').waitFor();
    assert.match(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('floors.scene.')).map(k => localStorage.getItem(k)).join()), /"lobby":true/);
    await shot('1-楼层.png');
    // Hovering a figure shows which model drives it: the project assistant in the lobby, and a seat on a floor.
    await page.locator('.fl-lobby-glass .bird[data-tip-title="项目助手"]').hover();
    await page.locator('.fl-model-tip:not([hidden])', { hasText: '日常问答走便宜快速档' }).waitFor();
    assert.match(await page.locator('.fl-model-tip').textContent(), /项目助手由 .+驱动/);
    await shot('1-助手模型.png');
    await page.locator('.fl-floor.t-research .fl-win-agent').first().hover();
    await page.locator('.fl-model-tip:not([hidden])', { hasText: '驱动' }).waitFor();
    await shot('1-角色模型.png');
    await page.mouse.move(0, 0);
    // folding by hand: that floor keeps only its title row, the other stays open
    await page.locator('.fl-floor.t-research .fl-fold').click();
    await page.locator('.fl-floor.t-research.is-folded').waitFor();
    assert.equal(await page.locator('.fl-floor.t-research .fl-facade').count(), 0, 'a folded floor keeps only its title row');
    assert.equal(await page.locator('.fl-floor.t-build .fl-facade').count(), 1, 'the other floor stays open');
    await shot('1-楼层收起.png');
    // @'ing a floor always opens it in 现场
    await page.locator('#mention-chips .mention-chip.t-research').click();
    await page.locator('.fl-floor.t-research.on:not(.is-folded) .fl-facade').waitFor();
    assert.match(await page.locator('#input').inputValue(), /^@1F研究层 $/);
    await page.locator('#mention-chips .mention-chip.t-research.on').click();
    assert.equal(await page.locator('#input').inputValue(), '');
    // (2026-12-05) the whole building is a side panel that folds away into a thin strip on the right edge, and comes back from it
    await page.locator('#building-close').click();
    await page.locator('#side-building').waitFor({ state: 'hidden' });
    await page.locator('#building-rail').waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('side.building.v2')), '0', 'remembered folded');
    await page.mouse.move(400, 300);
    await page.waitForTimeout(700);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll once folded');
    await shot('1-整栋楼收起.png');
    await page.locator('#building-rail').click();
    await page.locator('#side-building .fl-floor').first().waitFor();
    assert.equal(await page.locator('#building-rail').isHidden(), true);
    // An unplugged project folder stays in the list, dimmed, without an error under it.
    const listed = await page.evaluate(() => window.superAgent.listProjects());
    assert.equal(listed.find(p => p.name === '离线项目').error, null);
    await page.locator('#nav-home').click();
    // (2026-12-17) the old 3D district is gone from the desktop home: a floor of the skyline's building goes straight into that floor
    const devFloor = (await page.evaluate(() => window.superAgent.listFloors())).floors.find(f => f.template === 'build').id;
    const band = page.locator('#home .hs-b', { has: page.locator('.hs-plate', { hasText: 'tita-刹车' }) }).locator('[data-floor="' + devFloor + '"]').first();
    await band.waitFor();
    await shot('小区.png');
    await band.dispatchEvent('click');   // the buildings stand close together: a click by position could land on a neighbour
    await page.locator('#home').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#page-title').textContent.includes('tita-刹车') && document.querySelector('#input').value.includes('开发层'));
    await page.waitForTimeout(600);
    // the pointer still rests on 首页, where it was clicked: the folded projects panel gives the page back all the same, and opens on the next visit
    const spine = () => page.evaluate(() => { const s = document.querySelector('#side-left'); return [s.classList.contains('slim'), s.offsetWidth]; });
    const [slim, folded] = await spine();
    if (slim) {
      assert.ok(folded < 70, 'folded back after a choice: ' + folded);
      await page.mouse.move(700, 300);
      await page.mouse.move(30, 300);
      await page.waitForFunction(() => document.querySelector('#side-left').offsetWidth > 150, null, { timeout: 3000 });
      await page.mouse.move(700, 300);
      await page.waitForFunction(() => document.querySelector('#side-left').offsetWidth < 70, null, { timeout: 3000 });
      console.log('spine: ok');
    }

    // 3. On the research floor, the goal in one sentence: the roadmap is drafted at once (no training runs before you confirm).
    // The research roadmap stays in its original format when this floor overrides the project's professional mode.
    await page.evaluate(async folder => {
      const api = window.superAgent, data = await api.listFloors();
      await api.setProfessional(folder, null, true);
      await api.setProfessional(folder, data.floors.find(f => f.template === 'research').id, false);
    }, project);
    await pickFloor('research');
    // (2026-12-11) one chat room: picking a floor puts its @ at the start of the box, and what follows goes to that floor
    assert.match(await page.locator('#input').inputValue(), /^@\d+F研究层 $/);
    await page.locator('#input').fill(await page.locator('#input').inputValue() + '让 tita 在 1 米/秒下刹车距离小于 0.5 米');
    await page.locator('#send').click();
    await page.locator('.message .text', { hasText: '1 米/秒下刹车距离' }).waitFor();
    await page.locator('.message button').first().click();
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor({ timeout: 30000 });
    assert.equal(await page.locator('.rs-th').count(), 2);
    // (2026-12-13) no training machine yet: the grey 开跑 says why and offers to add one (3rd CartPole run: it went grey silently)
    assert.equal(await page.locator('.rs-ask button.primary', { hasText: '开跑' }).isDisabled(), true);
    assert.match(await page.locator('.rs-ask .rs-why').innerText(), /还没有训练机，加一台才能开跑/);
    assert.equal(await page.locator('.rs-ask .rs-actions button', { hasText: '加一台训练机' }).count(), 1);
    // 4. A training machine: this computer (the commands run in the floor's own work copy).
    // (2026-12-02) said in the roadmap's box, not a button
    await page.locator('.rs-ask .material-supply textarea').fill('加一台训练机');
    await page.locator('.rs-ask .material-supply button', { hasText: '发送' }).click();
    await page.locator('.rs-machine-form input[name=name]').fill('这台电脑');
    await page.locator('.rs-machine-form select[name=kind]').selectOption('local');
    await page.locator('.rs-machine-form button[type=submit]').click();
    await page.locator('.rs-machine.on', { hasText: '这台电脑' }).waitFor();
    assert.equal(await page.locator('.rs-ask .rs-why').count(), 0, 'the reason goes once a machine is picked');
    await page.locator('.rs-auto input[type="number"]').fill('1');
    await shot('2-路线图.png');
    await page.locator('.rs-ask button.primary', { hasText: '开跑' }).click();
    // 5. Baseline, then one round by itself; then it asks which way to go next (only one automatic round was allowed).
    await page.locator('.rs-ask .tag', { hasText: '等你选下一轮' }).waitFor({ timeout: 60000 });
    assert.equal(await page.locator('.rs-round').count(), 2);
    assert.equal(await page.locator('.rs-chart').count(), 3);   // two thresholds and the reward curve
    await shot('3-两轮之后选方案.png');
    // The same decision is reachable from a paired phone, through the real Electron actions and the real research engine.
    await page.locator('.rs-option.rec').waitFor();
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
    const desktopExperiment = await page.evaluate(id => window.superAgent.researchView(id), target.request);
    assert.deepEqual(card.cycles, desktopExperiment.cycles);
    assert.deepEqual(card.cycles.find(c => c.n === 1).rounds, [0, 1]);
    const office = (await page.evaluate(() => window.superAgent.listFloors())).floors.find(f => f.id === lab.id);
    const phoneOffice = (await (await post('requests', { project: building.id, floor: lab.id }, token)).json()).floor;
    // the desktop seats also say which model drives them (hover in 整栋楼); the phone gets the same seats without the words
    assert.deepEqual(office.rooms[0].team.map(({ drive, ...seat }) => seat), phoneOffice.rooms[0].team);
    assert.ok(office.rooms[0].team.every(seat => /^(平时)?由 .+驱动$/.test(seat.drive || '')), JSON.stringify(office.rooms[0].team));
    const seats = office.rooms[0].team;
    const lastRound = desktopExperiment.rounds.at(-1);
    for (const [job, by] of [['规划', desktopExperiment.roadmap.by], ['实验', lastRound.change.by], ['点评', lastRound.critique.by]]) {
      assert.ok(seats.some(s => s.job === job && s.provider === by), job + ' ' + by);
    }
    const rendered = await page.evaluate(room => window.Building.model({ modules: [window.Building.floorModule(room, 0)] }).modules[0].team, office.rooms[0]);
    assert.deepEqual(rendered.map(t => [t.provider, t.job]), seats.map(t => [t.provider, t.job]));
    assert.equal(office.rooms[0].state, phoneOffice.rooms[0].state);
    assert.equal((await post('research-choice', { ...target, version: card.version, option: card.recommended }, token)).status, 200);
    assert.equal((await post('research-choice', { ...target, version: card.version, option: card.recommended }, token)).status, 409);
    await page.locator('.rs-status', { hasText: '这一层做完了' }).waitFor({ timeout: 60000 });
    assert.match(await page.locator('.rs-round.best .rs-round-n').textContent(), /第 2 轮/);
    await page.locator('#research-page [data-fold="marks"].is-open .leaf-stamp .seal').waitFor();   // done: 落成, and the book turned to 成绩
    await page.waitForTimeout(700);
    // (2026-12-23) a chart grows again once it is scrolled to (ResearchCharts.grow): wait until the first one has grown, so its plot is not redrawn under the keys
    await page.locator('#research-page .rs-curve').first().evaluate(n => n.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(() => { const c = document.querySelector('#research-page .rs-curve'); return c && !c.classList.contains('is-seed'); });
    await page.waitForTimeout(1800);
    const detail = page.locator('.rs-curve .rs-scrub').first();
    await detail.press('Home');
    assert.match(await detail.getAttribute('aria-valuetext'), /第 0 步/);
    await detail.press('ArrowRight');
    assert.match(await detail.getAttribute('aria-valuetext'), /第 100 步/);
    await detail.evaluate(n => n.blur());
    await page.locator('#research-page .rs-charts').first().evaluate(n => n.scrollIntoView({ block: 'center' }));
    await shot('4-达标.png');
    // 6. Back in the project: the research floor is done; its package is in the reading room and in Obsidian.
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    // (2026-12-12) a project with a research floor opens on its experiment curves; the chat is the rail beside them and 现场
    // slides over the page when asked for
    // (2026-12-15) the 白板 map comes first; the curves are the next tab
    // (2026-12-17) the 白板 left the side panel: the curves are its first tab, the 白板 floats from its round button
    await page.locator('#stage .stage-tab.on', { hasText: '实验曲线' }).waitFor({ state: 'attached', timeout: 10000 });
    await page.locator('#board-fab:not([hidden])').waitFor({ timeout: 10000 });
    await page.locator('#stage .lab-line').first().waitFor({ timeout: 10000 });
    assert.match(await page.locator('#stage .stage-head').textContent(), /研究层/);
    await page.locator('#stage .lab-svg circle.p').nth(1).waitFor({ timeout: 5000 }).catch(async () => { console.log(await page.locator('#stage').innerHTML()); throw new Error('the finished rounds are points on the curve'); });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    const slider = page.locator('#stage .lab-svg.rs-scrub');
    await slider.waitFor();
    const point = await page.locator('#stage .lab-svg circle.p').first().boundingBox();
    const end = await page.locator('#stage .lab-svg circle.p').last().boundingBox();
    await page.mouse.move(end.x + 4, end.y + 4);
    await page.mouse.down();
    await page.mouse.move(point.x + 4, point.y + 4, { steps: 10 });
    await page.mouse.up();
    assert.equal(await slider.getAttribute('aria-valuenow'), '0');
    assert.match(await slider.getAttribute('aria-valuetext'), /\d{2}:\d{2}:\d{2}/);
    await slider.press('ArrowRight');
    await slider.evaluate(n => n.blur());
    await shot('时间游标.png');
    await page.locator('#stage .rs-readout').getByText('追问这点').click();
    assert.match(await page.locator('#input').inputValue(), /刹车距离/);
    await page.locator('#input').fill('');
    await slider.press('End');
    await page.setViewportSize({ width: 1120, height: 820 });
    await scene();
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
    async function addFloor(name, goal) {   // said to the project assistant (2026-12-02)
      const before = await page.locator('.fl-floor').count();
      await say('加一层' + name + '：' + goal);
      await page.waitForFunction(n => document.querySelectorAll('.fl-floor').length > n, before);
    }
    async function submitOn(template, goal) {
      await scene();
      await pickFloor(template);
      await page.locator('#input').fill(await page.locator('#input').inputValue() + goal);
      await page.locator('#send').click();
      await page.locator('.message').filter({ has: page.getByText(goal, { exact: true }) }).getByRole('button').first().click();
    }
    await addFloor('调研层', '比较刹车方案');
    await addFloor('研究层', '交叉验证调研结果');
    await submitOn('survey', '比较两种制动试验设计');
    const doc = page.locator('#document-page');
    await doc.getByText('已完成独立复核').waitFor();
    assert.match(await doc.innerText(), /推荐「控制初速度」/);
    if (!ALL_AI) assert.match(await doc.innerText(), /Claude.*起草.*Codex.*复核/);
    else assert.match(await doc.innerText(), /起草.*复核/);
    assert.match(fs.readFileSync(path.join(notes, '资料室', '调研层.md'), 'utf8'), /制动周报/);
    await doc.getByRole('button', { name: '返回项目' }).click();
    await submitOn('research', '按调研结论设计复核实验');
    await page.locator('.rs-ask .tag', { hasText: '实验路线图' }).waitFor();
    await page.locator('.rs-ask').getByText('接口 · AI 定的，等你确认').waitFor();
    assert.ok(fs.readFileSync(log, 'utf8').includes('read survey handoff'));
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    await addFloor('写作层', '给设备使用者整理结论');
    await submitOn('writing', '写一份制动试验报告');
    await doc.getByText('已完成独立复核').waitFor();
    assert.match(await doc.innerText(), /试验控制初速度后测量制动距离/);
    assert.match(fs.readFileSync(path.join(notes, '资料室', '写作层.md'), 'utf8'), /制动周报/);
    const supplements = await page.evaluate(async () => (await window.superAgent.listRequests()).filter(r => r.text === '补充制动数据的采样条件'));
    assert.equal(supplements.length, 1, 'a report to the manager became one real downstairs request');
    await doc.getByRole('button',{name:'返回项目'}).click();
    await page.locator('#projects-list').getByText('tita-论文',{exact:true}).click();
    await say('研究课题：让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
    assert.equal(await page.locator('.fl-add input').first().inputValue(), '让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
    await page.getByRole('button',{name:'查看三层安排'}).click();
    await page.getByRole('button',{name:'确认并从调研开始'}).waitFor();
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0,'preview does not start work');
    await page.getByRole('button',{name:'确认并从调研开始'}).click();
    await scene();
    await page.locator('#mention-chips .mention-chip.t-writing').waitFor();
    async function waitState(read,id,predicate,timeout=60000) {
      const until=Date.now()+timeout;
      let value;
      do {
        value=await page.evaluate(read,id);
        if(value && predicate(value)) return value;
        await page.waitForTimeout(150);
      } while(Date.now()<until);
      throw new Error('楼层没有到达预期状态：'+JSON.stringify(value).slice(-2500));
    }
    const topic=(await page.evaluate(()=>window.superAgent.listFloors())).floors;
    assert.deepEqual(topic.map(f=>[f.template,f.requests.length]),[['survey',1],['research',1],['writing',1]]);
    await waitState(id=>window.superAgent.researchView(id),topic[1].seed,v=>v.ask?.kind==='roadmap');
    await say('看看专家席');
    const lobby=page.getByRole('dialog',{name:'专家公寓'});
    await lobby.locator('summary',{hasText:'强化学习奖励设计'}).waitFor();
    await lobby.getByRole('button',{name:'关闭'}).click();
    await scene();
    await pickFloor('research');
    await page.locator('.message button').first().click();
    await page.locator('.rs-ask .tag',{hasText:'实验路线图'}).waitFor();
    await page.locator('.rs-machine',{hasText:'这台电脑'}).click();
    await page.locator('.rs-ask button.primary',{hasText:'开跑'}).click();
    const paper=await waitState(id=>window.superAgent.floorDocument(id),topic[2].seed,v=>v.status==='done',90000);
    assert.equal(paper.paper.sections.length,6);
    assert.ok(paper.paper.sections.every(c=>(ALL_AI ? c.author && c.reviewer && c.author!==c.reviewer : c.author==='claude' && c.reviewer==='codex') && c.sourceChecks.length===1));
    assert.equal(paper.paper.sections.find(c=>c.title==='实验').attempt,2,'incorrect figure was rejected before delivery');
    // the expert panel reviews the delivered paper once, by another AI than the chapters' author, on the venue's rubric
    const reviewed=await waitState(id=>window.superAgent.floorDocument(id),topic[2].seed,v=>v.paper?.mockReview?.status && v.paper.mockReview.status!=='stale',30000);
    assert.equal(reviewed.paper.mockReview.status,'completed',JSON.stringify(reviewed.paper.mockReview));
    assert.ok(reviewed.paper.mockReview.by && reviewed.paper.sections.every(c=>c.author!==reviewed.paper.mockReview.by));
    // a panel of reviewers, one per direction, and a handling editor who scored it
    assert.ok(reviewed.paper.mockReview.panel.length>=5 && reviewed.paper.mockReview.editor,JSON.stringify(reviewed.paper.mockReview.panel));
    assert.equal(reviewed.status,'done');
    const bundle=path.join(userData,'papers',topic[2].seed,paper.paper.bundle.revision);
    const markdown=fs.readFileSync(path.join(bundle,'paper.md'),'utf8');
    assert.match(markdown,/0\.45 米/); assert.doesNotMatch(markdown,/99 米/);
    assert.match(markdown,/figures\/figure-/);
    assert.match(fs.readFileSync(path.join(bundle,'references.bib'),'utf8'),/制动周报/);
    assert.ok(fs.existsSync(path.join(vault,'Super Agent','tita-论文','论文',topic[2].seed,paper.paper.bundle.revision,'chapters','05.tex')));
    const seedProject=await page.evaluate(()=>window.superAgent.foundProject({name:'新课题',core:'对比 tita 的制动方案',who:'研究人员'},null,{format:'markdown',chapters:['方法','实验']}));
    assert.equal(seedProject.name,'新课题');
    assert.equal(seedProject.request,null);
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    const seededRequest=await page.evaluate(async()=>{
      const api=window.superAgent;await api.sendCoordinator('你定吧');
      const card=(await api.projectHub()).messages.findLast(m=>m.projectCard)?.projectCard;
      return api.ideaCard('confirm',card.scope,{id:card.id,version:card.version});
    });
    const seeded=(await page.evaluate(()=>window.superAgent.listFloors())).floors;
    assert.deepEqual(seeded.map(f=>f.template),['survey','research','writing']);
    assert.deepEqual(seeded.at(-1).paper,{format:'markdown',chapters:['方法','实验']});
    assert.equal(seeded[0].seed,seededRequest.request);
    // The district supervisor uses the same three-floor engine with the actual frozen request on each floor.
    const grown = await page.evaluate(async()=>{
      const api=window.superAgent, first=await api.askAssistant('想研究一台机器人能不能自己上楼梯');
      const ready=await api.askAssistant('你定吧',null,[],{id:first.card.id,version:first.card.version});
      const result=await api.ideaCard('confirm',null,{id:ready.card.id,version:ready.card.version});
      if((await api.listRequests()).length)throw new Error('district handoff must not start work');
      const card=(await api.projectHub()).messages.findLast(m=>m.projectCard)?.projectCard;
      await api.ideaCard('confirm',card.scope,{id:card.id,version:card.version});
      return {result,known:ready.card.known,floors:(await api.listFloors()).floors,items:await api.listRequests(),hub:await api.projectHub()};
    });
    assert.deepEqual(grown.floors.map(f=>f.template),['survey','research','writing']);
    assert.ok(grown.floors.every(f=>grown.items.find(i=>i.id===f.seed)?.text.includes(grown.known)));
    assert.ok(grown.hub.messages.some(m=>m.kind==='idea-handoff' && m.text.includes(grown.known)));
    {
      await app.evaluate(({dialog}, folder) => {
        dialog.showOpenDialog = async () => ({canceled:false, filePaths:[folder]});
      }, proProject);
      await page.evaluate(() => window.superAgent.chooseProject());
      await page.reload();
      await page.locator('#projects-list').getByText('专业开发',{exact:true}).click();
      const goal = '做一个为数据库表保存条目的接口';
      await page.locator('#input').fill(goal);
      await page.locator('#send').click();
      await page.locator('.message').filter({hasText:goal}).waitFor();
      const request = await page.evaluate(async text => (await window.superAgent.listRequests()).find(r => r.text === text).id, goal);
      await page.getByRole('button',{name:'打开专业模式',exact:true}).filter({visible:true}).click();
      await page.evaluate(id => window.superAgent.runPlanner(id,'draft',''),request);
      const district = (await page.evaluate(() => window.superAgent.listProjects(true))).district;
      const split = district.items.find(i => i.kind === 'review-split' && i.request === request);
      assert.ok(split?.mobile && split.planner && split.critic);
      const choice = { project: split.project, request, item: split.item, side: 'critic' };
      const mobileOutline = await (await post('outline', choice, token)).json();
      assert.equal(mobileOutline.review.items.find(i => i.id === split.item).choice, null);
      const wrongBuilding = { ...choice, project: building.id };
      assert.notEqual(wrongBuilding.project, choice.project);
      assert.equal((await post('review-choice', wrongBuilding, token)).status, 404);
      await assert.rejects(page.evaluate(value => window.superAgent.reviewChoice(value), wrongBuilding));
      assert.equal((await post('review-choice', choice, token)).status, 200);
      await assert.rejects(page.evaluate(value => window.superAgent.reviewChoice(value), choice), /已经选过了/);
      assert.equal((await post('review-choice', choice, token)).status, 409);
      const chosenOutline = (await page.evaluate(id => window.superAgent.outlineState(id), request)).latest.outline;
      assert.equal(chosenOutline.goal, '用统一协议保存条目');
      assert.equal(chosenOutline.review.items.find(i => i.id === split.item).choice, 'critic');
      assert.ok(!(await (await post('projects', { district: true }, token)).json()).district.items.some(i => i.id === split.id));
      const professionalItem = page.locator('.message').filter({hasText:goal});
      await professionalItem.getByRole('button').first().click();
      const card = page.getByRole('region',{name:'专业约束'});
      await card.getByText('架构 · AI 定的，等你确认').waitFor();
      assert.equal((await page.evaluate(id => window.superAgent.autoStartOutline(id),request)).approved,false);
      await card.getByRole('button',{name:'改',exact:true}).click();
      await card.getByRole('textbox',{name:'接口',exact:true}).fill('POST /items 必须返回 id');
      await card.getByRole('button',{name:'保存',exact:true}).click();
      await card.getByText('接口 · 你定的').waitFor();
      await app.evaluate(({dialog}) => { dialog.showMessageBox = async () => ({response:0}); });
      await page.locator('#outline-approve').click();
      const verified = await waitState(id => window.superAgent.workState(id),request,s => s?.modules[0].state === 'done',60000);
      const module = verified.modules[0];
      assert.ok(module.steps.some(s=>s.outcome==='changes' && s.summary.includes('接口约束第 1 条') && s.summary.includes('缺少 id')));
      assert.match(module.professional.diff,/\+const createItem/);
      assert.deepEqual(module.professional.files,['modules/items/items.js']);
      assert.equal(module.professional.uncovered,'并发请求未测');
    }
    const takeoverProject=path.join(work,'接手训练');fs.mkdirSync(takeoverProject);
    fs.writeFileSync(path.join(takeoverProject,'train.py'),"import pathlib, sys\nassert pathlib.Path(sys.argv[1]).read_text() == 'best'\nassert pathlib.Path(sys.argv[2]).is_file()\n");
    fs.writeFileSync(path.join(takeoverProject,'config.yaml'),'seed: 1');
    for (const [i,value] of [0.8,0.55].entries()) {
      const dir=path.join(takeoverProject,'run-'+i);fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir,'log.csv'),'step,distance\n0,'+value+'\n');
      fs.writeFileSync(path.join(dir,'model.pt'),i===1?'best':'old');
    }
    fs.writeFileSync(path.join(takeoverProject,'thresholds.json'),JSON.stringify({thresholds:[{key:'distance',label:'距离',op:'<=',target:0.5,unit:'m'}]}));
    await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},takeoverProject);
    await page.evaluate(()=>window.superAgent.chooseProject());await page.reload();
    await page.locator('#projects-list').getByText('接手训练',{exact:true}).click();
    await say('接手已有进度');
    await page.getByRole('button',{name:'对，就是这样'}).click();
    await page.locator('.fl-intake').waitFor({ state: 'detached' });
    const intakeFloors=(await page.evaluate(()=>window.superAgent.listFloors())).floors;
    assert.deepEqual(intakeFloors.map(f=>f.template),['survey','research','writing']);
    await scene();
    await pickFloor('research');
    const nextGoal='接着做下一次距离评估';await page.locator('#input').fill(await page.locator('#input').inputValue()+nextGoal);await page.locator('#send').click();
    await page.locator('.message .text',{hasText:nextGoal}).waitFor();
    const req=await page.evaluate(async goal=>(await window.superAgent.listRequests()).find(r=>r.text===goal),nextGoal);
    const live=await waitState(id=>window.superAgent.researchView(id),req.id,v=>v.ask?.kind==='roadmap');
    assert.deepEqual(live.rounds.map(r=>r.data.metrics.distance),[0.8,0.55]);
    assert.deepEqual(live.cycles.find(c => c.n === 0).rounds, [0, 1]);
    assert.equal(live.resume.n,1);
    await page.locator('.message button').first().click();
    await page.locator('.rs-ask .tag',{hasText:'实验路线图'}).waitFor();
    assert.equal(await page.locator('.rs-round').count(),2);
    assert.match(await page.locator('.rs-round.best').textContent(),/第 1 轮/);
    assert.ok(await page.locator('.rs-chart').count()>0);
    const patch={machine:live.machines.find(m=>m.kind==='local').id,autoRounds:0,train:'python3 train.py {checkpoint} {config}',
      eval:'python3 -c "import json;json.dump({\'metrics\':{\'distance\':0.45}},open(\'super_agent_metrics.json\',\'w\'))"'};
    await page.evaluate(({id,patch})=>window.superAgent.researchConfirm(id,patch),{id:req.id,patch});
    // the round has settled before the routine reads it (only decided rounds are rows): otherwise the second check finds it new
    await waitState(id=>window.superAgent.researchView(id),req.id,v=>v.rounds[2]?.data?.metrics?.distance===0.45 && !v.running);
    const routine = await page.evaluate(async () => {
      const api=window.superAgent, [id]=await api.addFloors([{template:'ops',goal:'每周五上午9点更新实验对比表，退步再叫我'}]);
      const read=async()=>(await api.listFloors()).floors.find(f=>f.id===id);
      await api.routine(id,'run'); const first=(await read()).routine;
      await api.routine(id,'run'); const second=(await read()).routine;
      await api.sendCoordinator('重点关注刹车距离退步', null, id);
      const afterTalk = await read();
      await api.routine(id,'pause');return {first, second, afterTalk, paused:(await read()).routine.enabled};
    });
    assert.equal(routine.first.schedule.day,5);
    assert.equal(routine.first.status,'done');
    assert.match(routine.first.reports[0].body,/距离/);
    assert.equal(routine.second.status,'skipped');
    assert.equal(routine.second.reports.length,1);
    assert.equal(routine.afterTalk.requests.length,0,'ops floor never creates stray requests');
    assert.match(routine.afterTalk.routine.note,/刹车距离退步/);
    assert.equal(routine.paused,false);
    const localNote = path.join(work, 'extra_research_note.md');
    fs.writeFileSync(localNote, '# 额外资料\n实测补充说明\n');
    await app.evaluate(({dialog}, selected) => { dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[selected] }); }, localNote);
    const imported = await page.evaluate(() => window.superAgent.importFloorMaterial());
    assert.equal(imported.canceled, false);
    assert.equal(imported.relPath, '资料室/extra_research_note.md');
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    // (2026-12-11) 现场 keeps a floor one line until it is @'ed or opened by hand
    await scene();
    await page.locator('.fl-floor.t-ops').waitFor();
    if (await page.locator('.fl-floor.t-ops.is-folded').count()) await page.locator('.fl-floor.t-ops .fl-fold').click();
    await page.locator('.fl-floor.t-ops .fl-scene').waitFor();
    await page.locator('.fl-banner', { hasText: '补充关注：重点关注刹车距离退步' }).waitFor();
    await page.locator('.fl-floor.t-ops .fl-win-agent .mascot-role-ops').waitFor();
    // the figures in the windows are pictures: the floor itself is the way in, and its request opens the research page
    await pickFloor('research');
    await page.locator('.message button').first().click();
    await page.locator('#research-page .leaf.is-open .leaf-page').waitFor();
    assert.ok(await page.locator('#research-page .rs-round').count() > 0);
    await page.locator('#research-page button', { hasText: '返回项目' }).click();
    // Interaction polish: command palette exposes floor/building actions & Expert Office, arrow nav stays visible
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
    await page.locator('#palette').waitFor();
    // 收起 while 现场 is docked; beside the project's main area it floats and is folded away until asked for (展开)
    await page.locator('#palette-list .palette-item', { hasText: /(收起|展开)整栋楼/ }).waitFor();
    await page.locator('#palette-list .palette-item', { hasText: '加宽整栋楼' }).waitFor();
    await page.locator('#palette-list .palette-item', { hasText: '浏览器小窗' }).waitFor();
    await page.locator('#palette-list .palette-item', { hasText: '切到 ' }).first().waitFor();
    await page.keyboard.press('ArrowDown');
    await page.locator('#palette-list .palette-item.on').waitFor();
    await page.locator('#palette-input').fill('打开专家公寓');
    await page.locator('#palette-list .palette-item', { hasText: '打开专家公寓' }).click();
    await page.locator('#palette').waitFor({ state: 'hidden' });
    await page.locator('.expert-dialog .eo-filters .eo-filter').first().waitFor();
    const totalCards = await page.locator('.expert-dialog .eo-card').count();
    await page.locator('.expert-dialog .eo-filters .eo-filter', { hasText: '开发' }).click();
    await page.locator('.expert-dialog .eo-filters .eo-filter.on', { hasText: '开发' }).waitFor();
    const devCards = await page.locator('.expert-dialog .eo-card').count();
    assert.ok(devCards > 0 && devCards <= totalCards, 'expert category filter should show matching subset');
    await page.locator('.expert-dialog header button', { hasText: '关闭' }).click();
    await page.locator('.expert-dialog').waitFor({ state: 'hidden' });
    // Scroll-to-bottom pill appears when scrolled up in long history and jumps smoothly back to bottom
    await page.evaluate(() => {
      const m = document.querySelector('#messages');
      const s = document.createElement('div');
      s.id = '__e2e_scroll_spacer';
      s.style.height = '1800px';
      m.prepend(s);
      const cs = document.querySelector('#chat-scroll');
      cs.scrollTop = 0;
      cs.dispatchEvent(new Event('scroll'));
    });
    await page.locator('#scroll-bottom').waitFor();
    await page.locator('#scroll-bottom').click();
    await page.locator('#scroll-bottom').waitFor({ state: 'hidden' });
    await page.evaluate(() => document.querySelector('#__e2e_scroll_spacer')?.remove());
    await page.setViewportSize({ width: 900, height: 720 });
    if (await page.locator('#side-building').isHidden()) await say('打开整栋楼');
    await page.locator('#side-building.over').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#side-building').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    if (ALL_AI) {
      // Every program was started the way it reads its command line: no call stopped on a wrong option, folder or file (only the
      // failures this run asked for), and every connected AI did some of the work.
      const calls = fs.readFileSync(simLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      assert.deepEqual(calls.filter(c => c.error).map(c => c.provider + ': ' + c.error), []);
      const failing = new Set(['fail', 'garbage'].flatMap(k => fs.readdirSync(work).filter(n => n.startsWith(k + '-')).map(n => n.slice(k.length + 1))));
      // Kimi and Grok take work only when the person picks them (no seat or ranking chooses them first), so the plain walk checks the
      // four programs the routing really uses.
      for (const p of ['claude', 'codex', 'agy', 'opencode'].filter(p => !failing.has(p))) assert.ok(calls.some(c => c.provider === p && c.ok), p + ' did no work');
      // Each failure this run asked for: that program was asked first and failed (or answered with a chat line), and the same task was
      // then done by another program. A fault that nobody took over would leave the floor stopped or a canned reply.
      const faults = calls.map((c, i) => ({ c, i })).filter(({ c }) => failing.has(c.provider) && (c.forcedFail || c.garbage));
      if (failing.size) assert.ok(faults.length > 0, 'the failure asked for never happened: ' + [...failing].join(','));
      const handed = faults.filter(({ c, i }) => calls.slice(i + 1).some(d => d.provider !== c.provider && d.ok && !d.garbage && d.head === c.head));
      const left = faults.filter(f => !handed.includes(f)).map(({ c }) => c.provider + ' ' + (c.marker || '') + ' ' + c.head.slice(0, 60));
      assert.deepEqual(left, [], 'failed and not taken over by another AI');
      if (failing.size) console.log('  ' + faults.length + ' injected failures, each taken over by another AI');
    }
    console.log('floors e2e' + (ALL_AI ? ' (all AIs' + (process.env.FLOORS_E2E_FAIL ? ', failing ' + process.env.FLOORS_E2E_FAIL : '') + ')' : '') + ': ok');
  } catch (error) {
    if (shots) { const p = await app.firstWindow(); await p.screenshot({ path: path.join(shots, 'fail.png') }).catch(() => {}); }
    console.error(errors);
    throw error;
  } finally {
    await app.close().catch(() => {});
  }
}

main().catch(error => { console.error(error); process.exit(1); });
