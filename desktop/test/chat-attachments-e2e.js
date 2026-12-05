'use strict';
// Real Electron UI, FileReader and IPC; the fake CLI reads staged bytes. No network or real AI calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-drop-e2e-'));
  const bin = path.join(root,'bin'), home = path.join(root,'home'), data = path.join(root,'data'), project = path.join(root,'附件项目');
  for(const dir of [bin,home,data,project]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(home,'.profile'), `export PATH='${bin}':"$PATH"\n`);
  const log = path.join(root,'read.jsonl'), fail = path.join(root,'fail'), hold = path.join(root,'hold');
  fs.writeFileSync(path.join(bin,'claude'), `#!${process.execPath}
const fs = require('node:fs');
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
const input=fs.readFileSync(0,'utf8');
if(fs.existsSync(${JSON.stringify(fail)})) process.exit(1);
while(fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100);
const dir='.super-agent-refs';
const files=fs.existsSync(dir)?fs.readdirSync(dir).map(name=>({name,bytes:fs.readFileSync(dir+'/'+name).toString('base64')})):[];
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({input,files})+'\\n');
const home=input.includes('IDEA_JSON');
console.log('<<<'+(home?'IDEA':'COORD')+'_JSON');
console.log(JSON.stringify(home?{kind:'chat',reply:'已读附件：'+files.map(f=>f.name).join('、')}:{action:'answer',reply:'已读附件：'+files.map(f=>f.name).join('、')}));
console.log((home?'IDEA':'COORD')+'_JSON>>>');
`, {mode:0o755});
  const settings = new Settings(path.join(data,'settings.json'));
  settings.setProject(project); settings.setAvailable(['claude']); settings.setConnected('claude',true); settings.setRole('plan','claude'); settings.setHandsOff('watch');
  const app = await _electron.launch({ executablePath:require('electron'),args:['--no-sandbox',DESKTOP],cwd:DESKTOP,
    env:{ PATH:[bin,path.dirname(process.execPath),'/usr/bin','/bin'].join(path.delimiter),HOME:home,SHELL:'/bin/sh',LANG:'C.UTF-8',
      SUPER_AGENT_USER_DATA:data,SUPER_AGENT_OFFLINE:'1',NPM_CONFIG_OFFLINE:'true',DISPLAY:process.env.DISPLAY || '',XAUTHORITY:process.env.XAUTHORITY || '' } });
  let page;
  const errors=[];
  try {
    page=await app.firstWindow(); page.on('pageerror',e=>errors.push(e.message)); page.setDefaultTimeout(20000);
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await page.waitForFunction(async()=>{const s=await window.superAgent?.state();return s?.providers.some(p=>p.id==='claude'&&p.ready);});
    await page.locator('#nav-home').click();
    const drop=async(selector,files)=>page.locator(selector).evaluate((node,files)=>{
      const dt=new DataTransfer();
      for(const f of files) dt.items.add(new File([f.base64?Uint8Array.from(atob(f.base64),c=>c.charCodeAt(0)):f.text || 'content'],f.name,{type:f.type || 'text/plain'}));
      node.dispatchEvent(new DragEvent('dragenter',{dataTransfer:dt,bubbles:true,cancelable:true}));
      node.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
    },files);
    const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uCEAAAAASUVORK5CYII=';
    await drop('#assistant-form',[{name:'说明.md',text:'拖入的真实内容'},{name:'照片.png',base64:png,type:'image/png'}]);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(2);
    await expect(page.locator('#assistant-send')).toBeEnabled();
    await page.screenshot({path:path.join(root,'attachments.png')});
    await page.locator('#assistant-send').click(); // files alone are a question, never an implicit work request
    await expect(page.locator('#assistant-refs')).toBeHidden();
    await expect(page.locator('#assistant-thread')).toContainText('已读附件');
    let reads=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(reads.at(-1).files.map(f=>f.name),['ref-1.md','ref-2.png']);
    assert.equal(Buffer.from(reads.at(-1).files[0].bytes,'base64').toString(),'拖入的真实内容');
    assert.equal(reads.at(-1).files[1].bytes,png);
    assert.equal(await page.evaluate(()=>localStorage.getItem('assistant.talk').includes('base64')),false);
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    await drop('#assistant-form',[{name:'保留.txt',text:'重试时仍在'}]);
    fs.writeFileSync(fail,'1');
    await page.locator('#assistant-input').fill('这份附件是什么？');
    await page.locator('#assistant-send').click();
    await expect(page.locator('#assistant-thread')).toContainText('还没能读完附件');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await expect(page.locator('#assistant-input')).toHaveValue('这份附件是什么？');
    fs.unlinkSync(fail);
    await page.locator('#assistant-send').click();
    await expect(page.locator('#assistant-refs')).toBeHidden();
    // 插话 with files: said while the 总管 is still thinking, the sentence and its file wait together; taken back, both return.
    await expect(page.locator('#assistant-thread .assistant-turn.me.queued')).toHaveCount(0);
    await expect(page.locator('#assistant-thread .assistant-turn.ai.thinking')).toHaveCount(0);
    fs.writeFileSync(hold,'1');
    await drop('#assistant-form',[{name:'第一份.txt',text:'先问的'}]);
    await page.locator('#assistant-input').fill('先看第一份');
    await page.locator('#assistant-send').click();
    await drop('#assistant-form',[{name:'第二份.txt',text:'后问的'}]);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await page.locator('#assistant-input').fill('再看第二份');
    await page.locator('#assistant-send').click();
    await expect(page.locator('#assistant-thread .assistant-turn.me.queued')).toContainText('附 1 个文件');
    await expect(page.locator('#assistant-refs')).toBeHidden();
    await page.locator('#assistant-thread .assistant-turn.me.queued').getByText('撤回').click();
    await expect(page.locator('#assistant-input')).toHaveValue('再看第二份');
    await expect(page.locator('#assistant-refs')).toContainText('第二份.txt');
    fs.unlinkSync(hold);
    await expect(page.locator('#assistant-thread')).toContainText('已读附件：ref-1.txt');
    await page.getByRole('button',{name:'移除 第二份.txt',exact:true}).click();
    await page.locator('#assistant-input').fill('');
    // Unsupported files and exceeding the count never silently drop an already selected file.
    await drop('#assistant-form',[{name:'留下.txt'}]);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await drop('#assistant-form',[{name:'bad.exe'}]);
    await expect(page.locator('.toast').last()).toContainText('暂不支持');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await drop('#assistant-form',Array.from({length:4},(_,i)=>({name:`${i}.txt`})));
    await expect(page.locator('.toast').last()).toContainText('最多');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await page.getByRole('button',{name:'移除 留下.txt',exact:true}).click();
    await expect(page.locator('#assistant-refs')).toBeHidden();
    // The project input uses the same picker/drop pipeline; a pure question with an attachment reaches the AI.
    await page.locator('.project-open').filter({hasText:'附件项目'}).click();
    await expect(page.locator('#composer')).toBeVisible();
    await page.locator('#ref-picker').setInputFiles({name:'数据.csv',mimeType:'text/csv',buffer:Buffer.from('step,brake\n1,0.5')});
    await expect(page.locator('#composer-refs .ref-thumb')).toHaveCount(1);
    await page.locator('#input').fill('这份数据是什么？');
    await page.locator('#send').click();
    await expect(page.locator('#composer-refs')).toBeHidden();   // 插话: the box empties at once, the files travel with the sentence
    await expect.poll(()=>fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).at(-1).files[0]?.name).toBe('ref-1.csv');
    await expect(page.locator('#send')).toBeDisabled();
    await expect(page.locator('.hub-msg.user.pending')).toHaveCount(0);
    reads=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(reads.at(-1).files[0].name,'ref-1.csv');
    assert.match(Buffer.from(reads.at(-1).files[0].bytes,'base64').toString(),/brake/);
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    // Floor chat gets the same files, not just filenames. Its request path also retains references.
    const floor=await page.evaluate(async()=>{const [id]=await window.superAgent.addFloors([{template:'research',goal:'分析制动'}]);await window.superAgent.activateFloor(id);return id;});
    // Switching floors during FileReader work must not move the draft to the new conversation.
    await page.evaluate(()=>{
      const read=FileReader.prototype.readAsDataURL;
      FileReader.prototype.readAsDataURL=function(file){ window.finishChatRead=()=>{FileReader.prototype.readAsDataURL=read;read.call(this,file);}; };
    });
    await drop('#composer',[{name:'项目待发.txt',text:'只属于项目总管'}]);
    await expect(page.locator('#send')).toBeDisabled();
    await page.locator('.fl-floor.t-research .fl-floor-main').click();
    await page.evaluate(()=>window.finishChatRead());
    await expect(page.locator('#composer-refs')).toBeHidden();
    await drop('#composer',[{name:'研究待发.txt',text:'只属于研究层'}]);
    await expect(page.locator('#composer-refs')).toContainText('研究待发.txt');
    await page.locator('.project-open').filter({hasText:'附件项目'}).click();
    await expect(page.locator('#composer-refs')).toContainText('项目待发.txt');
    await expect(page.locator('#composer-refs')).not.toContainText('研究待发.txt');
    await page.getByRole('button',{name:'移除 项目待发.txt',exact:true}).click();
    await page.locator('.fl-floor.t-research .fl-floor-main').click();
    await expect(page.locator('#composer-refs')).toContainText('研究待发.txt');
    await page.getByRole('button',{name:'移除 研究待发.txt',exact:true}).click();
    const result=await page.evaluate(({floor,png})=>window.superAgent.sendCoordinator('这张图片是什么？',[{name:'截图.png',dataUrl:'data:image/png;base64,'+png}],floor),{floor,png});
    assert.match(result.floorReply.text,/ref-1.png/);
    const request=await page.evaluate(()=>window.superAgent.submitRequest('做一个参考附件的小页面',[{name:'需求.md',dataUrl:'data:text/markdown;base64,'+btoa('requirements')} ]));
    assert.equal((await page.evaluate(id=>window.superAgent.listAttachments(id),request.id))[0].name,'需求.md');
    assert.deepEqual(errors,[]);
    console.log('chat attachments e2e: ok; screenshot: '+path.join(root,'attachments.png'));
  } finally { fs.rmSync(hold,{force:true}); await app.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
