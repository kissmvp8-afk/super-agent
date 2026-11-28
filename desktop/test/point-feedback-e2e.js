'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session, nativeImage } = require('electron');
const { ArtifactStore } = require('../src/preview');
const { decisions, stage } = require('../src/preview-points');

app.on('window-all-closed', () => {});
async function check() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-point-'));
  app.setPath('userData', path.join(dir, 'user'));
  await app.whenReady();
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<meta charset=utf-8><button id="save" data-source-file="src/ui.html" data-source-line="7">保存</button><input type=password value="do-not-copy"><a id="back">返回</a>',
  );
  const store = new ArtifactStore(path.join(dir, 'shots'), { electron: { BrowserWindow, session } });
  const report = await store.capture('request', 0, dir, ['index.html'], { commit: 'abc123' });
  const view = store.viewFor('request')[0];
  assert.equal(JSON.stringify(view.points).includes('do-not-copy'), false);
  for (const mode of ['desktop', 'mobile'])
    assert.deepEqual(
      view.points[mode].filter((a) => a.tag === 'button').map((a) => a.selector),
      ['#save'],
    );
  const editor = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  await editor.loadURL('about:blank');
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/point-feedback.js'), 'utf8');
  await editor.webContents.executeJavaScript(ui + '\nvoid 0;');
  await editor.webContents.executeJavaScript(
    'window.pointFeedback(' +
      JSON.stringify({
        src: view.mobile,
        anchors: view.points.mobile,
        criteria: [{ index: 1, text: '按钮易用' }],
        view: 'mobile',
      }).slice(0, -1) +
      ',send:async p=>{window.sent=p},onDone:()=>{}})',
  );
  const points = await editor.webContents.executeJavaScript(
    "(async()=>{const d=document.querySelector('dialog'), select=d.querySelector('select'), input=d.querySelector('input');" +
      "while(!d.querySelector('canvas').width || d.querySelector('canvas').width===300) await new Promise(r=>setTimeout(r,20));" +
      "const c=d.querySelector('canvas'), box=c.getBoundingClientRect(), [x,y,w,h]=" +
      JSON.stringify(view.points.mobile.find((a) => a.selector === '#save').rect) +
      "; c.dispatchEvent(new MouseEvent('click',{clientX:box.left+(x+w/2)*box.width,clientY:box.top+(y+h/2)*box.height}));if(select.selectedOptions[0].text!=='保存')throw Error('point missed');" +
      "for(const label of ['保存','返回']){ if(label==='返回'){select.value=[...select.options].find(o=>o.text===label).value; select.onchange();}input.value=label+'再大一点';" +
      "if(label==='保存') d.querySelector('button.secondary').click(); else d.querySelector('button.primary').click(); } return window.sent;})()",
  );
  assert.equal(points.length, 2);
  assert.throws(() => decisions(store, nativeImage, 'request', 0, report.at - 1, points), /版本/);
  const feedback = decisions(store, nativeImage, 'request', 0, report.at, points);
  assert.equal(feedback.length, 1);
  assert.equal(feedback[0].criterion, 1);
  const lane = path.join(dir, 'lane');
  fs.mkdirSync(lane);
  const evidence = stage(store, 'request', 0, lane, feedback[0].reason);
  assert.equal(stage(store, 'request', 1, lane, feedback[0].reason), '');
  assert.match(evidence, /src\/ui.html:7/);
  assert.match(evidence, /#save/);
  assert.match(evidence, /#back/);
  const crops = fs.readdirSync(path.join(lane, '.super-agent-preview'));
  assert.equal(crops.length, 2);
  assert.ok(nativeImage.createFromPath(path.join(lane, '.super-agent-preview', crops[0])).getSize().width < 390);
  editor.destroy();
}
check().then(
  () => {
    console.log('两处点选一次交回；原模块收到定位和局部截图，旧版被拒绝');
    app.exit(0);
  },
  (e) => {
    console.error(e);
    app.exit(1);
  },
);
