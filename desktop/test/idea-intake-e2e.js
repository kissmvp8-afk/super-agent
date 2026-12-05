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
const replies = {
  [first]: { kind:'idea', title:'飞行员疲劳检测', research:true, ask:'success', reply:'你希望检测准确率达到什么水平？',
    facts:{who:{value:'飞行员',quote:'给飞行员用'},problem:{value:'飞行员疲劳检测',quote:'飞行员疲劳检测'},
      first:{value:'先跑 YOLO 基线',quote:'先跑 YOLO 基线'},skip:{value:'暂不做机载部署',quote:'暂不做机载部署'}} },
  [source]: { kind:'idea', ask:'success', reply:'先把 IEEE Sensors 记为待核实的资料线索。希望检测准确率达到多少？',
    sources:[{value:'IEEE Sensors 相关数据集（待核实）',quote:source}] },
  [answer]: { kind:'idea', reply:'FPS 是每秒能处理多少帧画面，代表处理速度，和准确率不同。我先记下准确率至少 95%，具体评估口径仍要调研核实。',
    facts:{success:{value:['检测准确率达到百分之95以上'],quote:'检测准确率达到百分之95以上'}} },
};
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-intake-e2e-'));
  const bin = path.join(root,'bin'), home = path.join(root,'home'), data = path.join(root,'data');
  for (const dir of [bin,home,data]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(home,'.profile'), `export PATH='${bin}':"$PATH"\n`);
  const log = path.join(root,'calls.jsonl'), fail = path.join(root,'fail');
  fs.writeFileSync(path.join(bin,'claude'), `#!${process.execPath}
const fs = require('node:fs');
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
const input = fs.readFileSync(0,'utf8');
const line = input.split('\\n').find(line => line.startsWith('本轮用户原话 '));
const text = line && JSON.parse(line.slice('本轮用户原话 '.length));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({text})+'\\n');
if (fs.existsSync(${JSON.stringify(fail)})) { console.log('没有完整的回答'); process.exit(0); }
const reply = ${JSON.stringify(replies)}[text];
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
    await expect(thread).toContainText('你希望检测准确率达到什么水平');
    await expect(thread.locator('.seed-card')).toHaveCount(0);
    await send(source);
    await expect(thread).toContainText('待核实的资料线索');
    await expect(thread.locator('.seed-card')).toHaveCount(0); // a source alone never completes success
    await send(answer);
    await expect(thread).toContainText('FPS 是每秒能处理多少帧画面');
    const seed = thread.locator('.seed-card');
    await expect(seed).toHaveCount(1);
    const values = await seed.locator('dd').allTextContents();
    assert.equal(values[0], '飞行员');
    assert.equal(values[3], '检测准确率达到百分之95以上');
    assert.ok(values.some(v=>v.includes('IEEE Sensors 相关数据集（待核实）')));
    assert.ok(values.some(v=>v.includes('调研层')&&v.includes('研究层')&&v.includes('写作层')));
    assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').map(s=>JSON.parse(s).text),[first,source,answer]);
    const shots = process.env.SUPER_AGENT_E2E_SHOTS || root;
    fs.mkdirSync(shots,{recursive:true});
    await page.screenshot({path:path.join(shots,'idea-intake.png')});
    const before = fs.readFileSync(path.join(data,'ideas.json'));
    fs.writeFileSync(fail,'1');
    await send('目标改成准确率 96%');
    await expect(thread).toContainText('灵感卡没有改动');
    await expect(page.locator('#assistant-input')).toHaveValue('目标改成准确率 96%');
    assert.deepEqual(fs.readFileSync(path.join(data,'ideas.json')),before);
    assert.deepEqual(errors,[]);
    console.log('PASS idea intake: source + goal + question, research floors, failed retry preserves draft/card. Screenshot: '+path.join(shots,'idea-intake.png'));
  } finally { await app.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
