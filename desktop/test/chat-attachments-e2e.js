'use strict';
// Real Electron UI, FileReader and IPC; the fake CLI reads staged bytes. No network or real AI calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-drop-e2e-'));
  const bin = path.join(root,'bin'), home = path.join(root,'home'), data = path.join(root,'data'), project = path.join(root,'附件项目');
  for(const dir of [bin,home,data,project]) fs.mkdirSync(dir);
  // Keep the fixture PATH isolated but use CI's configured Python, not macOS's possibly older system Python.
  const python = execFileSync('python3',['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
  fs.symlinkSync(python,path.join(bin,'python3'));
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
    await require('./test-keychain').testKeychain(app);   // macOS: no login keychain in the test's HOME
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
    // Chromium creates genuine disk-backed File objects and performs hit testing; no injected DOM drop events here.
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(() => {
      window.nativeDrags = [];
      for (const type of ['dragenter','dragleave','dragend','drop']) window.addEventListener(type, event => {
        window.nativeDrags.push({type, trusted:event.isTrusted, files:event.dataTransfer?.files.length, target:event.target.id || event.target.tagName});
      }, true);
    });
    const nativeHover = async (selector, files) => {
      const target = page.locator(selector);
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      assert.ok(box, 'drop target is visible: ' + selector);
      const data = {items:[], files, dragOperationsMask:1};
      const drag = {x:box.x+box.width/2, y:box.y+box.height/2, data};
      for (const type of ['dragEnter','dragOver']) await cdp.send('Input.dispatchDragEvent', {type,...drag});
      return drag;
    };
    const nativeDrop = async (selector, files, accepted = true) => {
      const drag = await nativeHover(selector, files);
      if (accepted) await expect(page.locator('.chat-drop-hint:visible')).toHaveText('松开即可添加图片、录屏或文件');
      await cdp.send('Input.dispatchDragEvent', {type:'drop',...drag});
      await expect(page.locator('.chat-drop-hint:visible')).toHaveCount(0);
    };
    const nativeFolder = path.join(root,'拖入的文件 资料'); fs.mkdirSync(nativeFolder);
    const nativeText = path.join(nativeFolder,'说明.md'), nativeImage = path.join(nativeFolder,'照片.png');
    fs.writeFileSync(nativeText,'拖入的真实内容'); fs.writeFileSync(nativeImage,Buffer.from(png,'base64'));
    await nativeDrop('#assistant-input',[nativeText,nativeImage]);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(2);
    console.log('native disk files into textarea: ok');
    await page.getByRole('button',{name:'移除 说明.md',exact:true}).click();
    await page.getByRole('button',{name:'移除 照片.png',exact:true}).click();
    const cancelled = await nativeHover('.hs-title',[nativeText]);
    await expect(page.locator('#home .chat-drop-hint')).toBeVisible();
    await page.screenshot({path:path.join(root,'drop-hint.png')});
    // Move off the conversation before cancelling. CDP dragCancel alone ends the source-side protocol
    // without dispatching a target-side DOM dragleave (unlike leaving a window in Finder).
    const outside = await page.locator('#page-title').boundingBox();
    await cdp.send('Input.dispatchDragEvent',{type:'dragOver',x:outside.x+outside.width/2,y:outside.y+outside.height/2,data:cancelled.data});
    await expect(page.locator('#home .chat-drop-hint')).toBeHidden();
    await cdp.send('Input.dispatchDragEvent',{type:'dragCancel',...cancelled});
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(0);
    await nativeDrop('.hs-title',[nativeText,nativeImage]);
    await expect(page.locator('#assistant-input')).toBeFocused();
    const drags = await page.evaluate(()=>window.nativeDrags);
    assert.ok(drags.some(e=>e.type==='dragenter' && e.trusted && e.files===0),'native hover has a protected, empty FileList');
    assert.ok(drags.some(e=>e.type==='drop' && e.trusted && e.files===2),'native drop supplies disk-backed files');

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
    // A recording (2026-12-23): gone through here, kept as the moments that change, each with its time; the AI gets the pictures.
    await nativeDrop('#assistant-input',[path.join(__dirname,'fixtures','recording.mp4')]);
    // The first recording on a CI Mac took 6.1 s (2026-12-25), later ones 1.3–2.7 s: starting to decode is slow there. One that is stuck
    // ends by itself with an error (video-frames.js), so this still fails then.
    await expect(page.locator('#assistant-refs .ref-thumb.is-video')).toContainText('0:06 · 4 张画面',{timeout:60000});
    await page.screenshot({path:path.join(root,'recording.png')});
    await page.locator('#assistant-refs .ref-thumb.is-video img').click();
    await expect(page.locator('#shot-modal')).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({path:path.join(root,'recording-sheet.png')});
    await page.locator('#shot-modal').click({position:{x:5,y:5}});
    await page.locator('#assistant-send').click();
    await expect(page.locator('#assistant-refs')).toBeHidden();
    await expect.poll(()=>fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).at(-1).files.map(f=>f.name)).toEqual(['ref-1-01.jpg','ref-1-02.jpg','ref-1-03.jpg','ref-1-04.jpg']);
    assert.match(fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse).at(-1).input,/录屏（recording\.mp4），长 0:06\.0/);
    await expect(page.locator('#assistant-thread .assistant-turn.ai.thinking')).toHaveCount(0);
    await drop('#assistant-form',[{name:'坏的.mp4',text:'not a video'}]);
    await expect(page.locator('.isle-flash-text')).toContainText('放不出来');
    await expect(page.locator('#assistant-refs')).toBeHidden();
    // The large message area is a drop target too. A header is not; dropping there must never navigate.
    await nativeDrop('#assistant-thread .assistant-turn.ai:last-child',[nativeText]);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await page.getByRole('button',{name:'移除 说明.md',exact:true}).click();
    const beforeUrl = page.url();
    await nativeDrop('#page-title',[nativeText],false);
    assert.equal(page.url(),beforeUrl);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(0);
    await nativeDrop('#assistant-input',[nativeFolder]);
    await expect(page.locator('.isle-flash-text')).toContainText('暂不支持整个文件夹');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(0);
    // Some sources expose files only through items; capture them before the event's data store closes.
    await page.locator('#assistant-thread').evaluate(node=>{
      const dt=new DataTransfer(); dt.items.add(new File(['重试时仍在'],'保留.txt',{type:'text/plain'}));
      Object.defineProperty(dt,'files',{value:[]});
      node.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
    });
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
    await expect(page.locator('.isle-flash-text')).toContainText('暂不支持');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await drop('#assistant-form',Array.from({length:4},(_,i)=>({name:`${i}.txt`})));
    await expect(page.locator('.isle-flash-text')).toContainText('最多');
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(1);
    await page.getByRole('button',{name:'移除 留下.txt',exact:true}).click();
    await expect(page.locator('#assistant-refs')).toBeHidden();
    // The project input uses the same picker/drop pipeline; a pure question with an attachment reaches the AI.
    await page.locator('.project-open').filter({hasText:'附件项目'}).click();
    await page.mouse.move(700,300);   // off the projects panel: beside a floor it folds to its spine
    await expect(page.locator('#composer')).toBeVisible();
    await nativeDrop('#status-note', [nativeImage]);
    await expect(page.locator('#input')).toBeFocused();
    await expect(page.locator('#composer-refs .ref-thumb')).toHaveCount(1);
    await expect(page.locator('#assistant-refs .ref-thumb')).toHaveCount(0);
    await page.getByRole('button',{name:'移除 照片.png',exact:true}).click();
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
    await page.locator('#mention-chips .mention-chip.t-research').click();
    await page.evaluate(()=>window.finishChatRead());
    await expect(page.locator('#composer-refs')).toBeHidden();
    const floorFile = path.join(nativeFolder,'研究待发.txt'); fs.writeFileSync(floorFile,'只属于研究层');
    await nativeDrop('#chat-scroll',[floorFile]);
    await expect(page.locator('#input')).toBeFocused();
    await expect(page.locator('#composer-refs')).toContainText('研究待发.txt');
    await page.locator('.project-open').filter({hasText:'附件项目'}).click();
    await page.mouse.move(700,300);
    await expect(page.locator('#composer-refs')).toContainText('项目待发.txt');
    await expect(page.locator('#composer-refs')).not.toContainText('研究待发.txt');
    await page.getByRole('button',{name:'移除 项目待发.txt',exact:true}).click();
    await page.locator('#mention-chips .mention-chip.t-research').click();
    await expect(page.locator('#composer-refs')).toContainText('研究待发.txt');
    await page.getByRole('button',{name:'移除 研究待发.txt',exact:true}).click();
    const result=await page.evaluate(({floor,png})=>window.superAgent.sendCoordinator('这张图片是什么？',[{name:'截图.png',dataUrl:'data:image/png;base64,'+png}],floor),{floor,png});
    assert.match(result.floorReply.text,/ref-1.png/);
    const request=await page.evaluate(()=>window.superAgent.submitRequest('做一个参考附件的小页面',[{name:'需求.md',dataUrl:'data:text/markdown;base64,'+btoa('requirements')} ]));
    assert.equal((await page.evaluate(id=>window.superAgent.listAttachments(id),request.id))[0].name,'需求.md');
    assert.equal(fs.readFileSync(nativeText,'utf8'),'拖入的真实内容');
    assert.equal(fs.readFileSync(nativeImage).toString('base64'),png);
    assert.deepEqual(errors,[]);
    console.log('chat attachments e2e: ok; screenshot: '+path.join(root,'attachments.png'));
  } finally { fs.rmSync(hold,{force:true}); await app.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
