'use strict';
// Actual Electron input, IPC and rendered card. Scripted CLI answers isolate the intake contract;
// these checks do not measure a real model's semantic accuracy or use a real account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');
const first = '想研究飞行员疲劳检测，给飞行员用，先跑 YOLO 基线，暂不做机载部署';
const source = '数据集ieee的sensor貌似是有的';
const answer = '检测准确率达到百分之95以上，fps是什么意思';
const receive = '接手小区总管交来的想法，整理项目卡，只问还缺的部分。';
const duplicate = '想比较同一批飞行员资料的实时表现';
const replies = {
  [first]: { kind:'idea', title:'飞行员疲劳检测', research:true, reply:'明白了，可以建项目，具体项目卡交给项目总管整理。你可以直接在确认卡上点确认。',
    facts:{who:{value:'飞行员',quote:'给飞行员用'},problem:{value:'飞行员疲劳检测',quote:'飞行员疲劳检测'},
      first:{value:'先跑 YOLO 基线',quote:'先跑 YOLO 基线'},skip:{value:'暂不做机载部署',quote:'暂不做机载部署'}} },
  [source]: { kind:'idea', reply:'先把 IEEE Sensors 记为待核实的资料线索，一起交给项目总管。',
    sources:[{value:'IEEE Sensors 相关数据集（待核实）',quote:source}] },
  [answer]: { kind:'idea', reply:'FPS 是每秒能处理多少帧画面，代表处理速度，和准确率不同。我先记下准确率至少 95%，具体评估口径仍要调研核实。',
    facts:{success:{value:['检测准确率达到百分之95以上'],quote:'检测准确率达到百分之95以上'}} },
  [receive]: {kind:'idea',reply:'原话和 IEEE Sensors 线索都收到了。你希望检测准确率达到什么水平？',ask:'success'},
  [duplicate]: {kind:'idea',new:true,related:[],reason:'小区总管这次没有识别到旧课题。',title:'实时检测对比',reply:'先交给项目总管整理。',
    facts:{problem:{value:duplicate,quote:duplicate}},sources:[{value:'同一批飞行员资料',quote:'同一批飞行员资料'}]},
};
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-intake-e2e-'));
  const bin = path.join(root,'bin'), home = path.join(root,'home'), data = path.join(root,'data');
  for (const dir of [bin,home,data]) fs.mkdirSync(dir);
  if(process.platform!=='win32') fs.symlinkSync(require('node:child_process').execFileSync('which',['python3'],{encoding:'utf8'}).trim(),path.join(bin,'python3'));
  fs.writeFileSync(path.join(home,'.profile'), `export PATH='${bin}':"$PATH"\n`);
  const log = path.join(root,'calls.jsonl'), fail = path.join(root,'fail'), route = path.join(root,'route');
  fs.writeFileSync(path.join(bin,'claude'), `#!${process.execPath}
const fs = require('node:fs');
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
const input = fs.readFileSync(0,'utf8');
const line = input.split('\\n').find(line => line.startsWith('本轮用户原话 '));
const text = line && JSON.parse(line.slice('本轮用户原话 '.length));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({text,project:input.includes('你是项目总管')})+'\\n');
if (fs.existsSync(${JSON.stringify(fail)})) { console.log('没有完整的回答'); process.exit(0); }
let reply = ${JSON.stringify(replies)}[text];
if (fs.existsSync(${JSON.stringify(route)}) && text === ${JSON.stringify(receive)}) {
  const card = JSON.parse(input.split('\\n').find(line => line.startsWith('正在聊的卡片 ')).slice('正在聊的卡片 '.length));
  const projects = JSON.parse(input.split('本次可见的项目 ')[1].split('\\n')[0]);
  const old = projects.find(p => p.id !== card.target);
  reply = card.establish
    ? {kind:'route',target:old.id,reason:'同一批飞行员资料的实时表现是旧课题的补充。',reply:'这可以接着原来的飞行员疲劳检测做，要转回旧项目吗？'}
    : {kind:'idea',reply:'已收到实时表现的补充和同一批飞行员资料，不用重新说明。'};
}
if (!reply) process.exit(1);
console.log('<<<IDEA_JSON\\n'+JSON.stringify(reply)+'\\nIDEA_JSON>>>');
`, {mode:0o755});
  const settings = new Settings(path.join(data,'settings.json'));
  settings.setAvailable(['claude']); settings.setConnected('claude',true); settings.setRole('plan','claude');
  const app = await _electron.launch({ executablePath:require('electron'), args:['--no-sandbox',DESKTOP], cwd:DESKTOP,
    env:{PATH:[bin,path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter), HOME:home,SHELL:'/bin/sh',LANG:'C.UTF-8',
      SUPER_AGENT_USER_DATA:data,SUPER_AGENT_OFFLINE:'1',NPM_CONFIG_OFFLINE:'true',DISPLAY:process.env.DISPLAY || '',XAUTHORITY:process.env.XAUTHORITY || ''} });
  const errors = [];
  try {
    const page = await app.firstWindow(); page.on('pageerror',e=>errors.push(e.message)); page.setDefaultTimeout(20000);
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await page.waitForFunction(async()=> (await window.superAgent?.state())?.providers.some(p=>p.id==='claude'&&p.ready));
    await page.locator('#nav-home').click();
    const send = async text => { await page.locator('#assistant-input').fill(text); await page.locator('#assistant-send').click(); };
    const thread = page.locator('#assistant-thread');
    await send(first);
    await expect(thread).toContainText('具体项目卡交给项目总管');
    await expect(thread.locator('.seed-card')).toHaveCount(1);
    await send(source);
    await expect(thread).toContainText('待核实的资料线索');
    const seed = thread.locator('.seed-card').last();
    assert.equal(await seed.locator('dt').count(),1);
    await seed.getByRole('button',{name:'建成项目'}).click();
    const project=page.locator('#project-hub');
    await expect(project).toContainText('你希望检测准确率达到什么水平');
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    await expect(project.locator('.project-intake')).toHaveCount(1);
    await page.locator('#input').fill(answer);
    await page.locator('#send').click();
    await expect(project).toContainText('FPS 是每秒能处理多少帧画面');
    const values=await project.locator('.project-intake dd').allTextContents();
    assert.equal(values[0], '飞行员');
    assert.ok(values.includes('检测准确率达到百分之95以上'));
    assert.ok(values.some(v=>v.includes('IEEE Sensors 相关数据集（待核实）')));
    assert.ok(values.some(v=>v.includes('调研层')&&v.includes('研究层')&&v.includes('写作层')));
    assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s)),[
      {text:first,project:false},{text:source,project:false},{text:receive,project:true},{text:answer,project:true}]);
    const shots = process.env.SUPER_AGENT_E2E_SHOTS || root;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,'idea-intake.png')});
    const before = fs.readFileSync(path.join(data,'ideas.json'));
    fs.writeFileSync(fail,'1');
    await page.locator('#input').fill('目标改成准确率 96%');
    await page.locator('#send').click();
    await expect(page.locator('#error')).toContainText('没有改动');
    await expect(page.locator('#input')).toHaveValue('目标改成准确率 96%');
    assert.deepEqual(fs.readFileSync(path.join(data,'ideas.json')),before);
    fs.rmSync(fail);
    // back on the first page the talk is still there: what waits (the unfinished project card) lies in a pile above the box,
    // and the answer above the built project no longer asks for the card to be confirmed
    await page.locator('#nav-home').click();
    const pile = page.locator('.hs-pile');
    await expect(pile).toContainText('飞行员疲劳检测');
    await expect(page.locator('#home')).toHaveClass(/talking/);
    await expect(thread).not.toContainText('点确认');
    await page.waitForTimeout(1500);
    await page.screenshot({path:path.join(shots,'home-pile.png')});
    await pile.locator('.pl-open').click();
    await expect(page.locator('.dk-sheet .dk-label')).toHaveText(['确认，开始规划', '先看项目卡']);   // one tap settles it, or the project opens
    await page.waitForTimeout(1500);
    await page.screenshot({path:path.join(shots,'home-pile-open.png')});
    await page.keyboard.press('Escape');
    await expect(page.locator('.dk-sheet')).toHaveCount(0);
    await pile.locator('.pl-open').click();
    await page.locator('.dk-sheet .dk-pick', { hasText: '先看项目卡' }).click();
    await expect(project.locator('.project-intake')).toBeVisible();
    fs.writeFileSync(route,'1');
    const oldProject=await page.evaluate(async()=>(await window.superAgent.state()).project);
    await page.locator('#nav-home').click();
    await send(duplicate);
    await expect(thread).toContainText('先交给项目总管整理');
    await thread.locator('.seed-card').last().getByRole('button',{name:'建成项目'}).click();
    await expect(project.getByRole('button',{name:'转到旧项目',exact:true})).toBeVisible();
    await expect(project.getByRole('button',{name:'继续新建',exact:true})).toBeVisible();
    await expect(project).toContainText('旧课题的补充');
    const newProject=await page.evaluate(async()=>(await window.superAgent.state()).project);
    await project.getByRole('button',{name:'转到旧项目',exact:true}).click();
    await expect(project).toContainText('不用重新说明');
    assert.equal((await page.evaluate(async()=>(await window.superAgent.state()).project)).folder,oldProject.folder);
    const projects=await page.evaluate(()=>window.superAgent.listProjects());
    assert.ok(!projects.some(p=>p.folder===newProject.folder),'the empty project handed over leaves the list by itself');
    await expect(page.locator('.shelf-group')).toContainText('已移除 · 1');
    assert.equal(projects.find(p=>p.folder===oldProject.folder).archived,false);
    assert.equal(fs.existsSync(newProject.folder),true);
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    await page.screenshot({path:path.join(shots,'idea-transfer.png')});
    assert.deepEqual(errors,[]);
    console.log('PASS idea intake: district handoff, project-authored card, source + goal + question, failed retry, duplicate project transfer/archive. Screenshots: '+shots);
  } finally { await app.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
