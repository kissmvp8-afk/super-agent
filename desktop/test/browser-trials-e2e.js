'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, session } = require('electron');
const { ArtifactStore } = require('../src/preview');
const preflight = require('../src/preflight');

app.on('window-all-closed', () => {});
async function check() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-trial-'));
  app.setPath('userData', path.join(dir, 'user'));
  await app.whenReady();
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!require('../src/preview').allowsNavigation(contents, event.url || url)) event.preventDefault();
    });
  });
  const artifacts = new ArtifactStore(path.join(dir, 'reports'), { electron: { BrowserWindow, session } });
  const trials = [
    {
      criterion: 1,
      text: '保存后刷新仍能读到',
      steps: [
        { op: 'fill', target: '内容', value: '试玩记录' },
        { op: 'click', target: '保存' },
        { op: 'reload' },
        { op: 'see', text: '试玩记录' },
      ],
    },
  ];
  for (const works of [false, true]) {
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<meta charset=utf-8><input aria-label="内容"><button>保存</button><p></p><script>' +
        'document.querySelector("p").textContent=localStorage.note || "";' +
        (works
          ? 'document.querySelector("button").onclick=()=>localStorage.note=document.querySelector("input").value;'
          : '') +
        '</script>',
    );
    const gate = await preflight.run({
      cwd: dir,
      files: ['index.html'],
      trials,
      runTests: false,
      webCheck: (folder, files) =>
        artifacts.capture('sample', 0, folder, files, { trials, commit: works ? 'fixed' : 'broken' }),
    });
    assert.equal(gate.ok, works, gate.summary);
    assert.match(gate.summary, works ? /实际试玩通过/ : /找不到预期文字/);
    const evidence = artifacts.viewFor('sample')[0];
    assert.equal(evidence.trials[0].passed, works);
    assert.equal(evidence.trials[0].steps.length, 4);
    assert.equal(evidence.commit, works ? 'fixed' : 'broken');
  }
  fs.writeFileSync(path.join(dir, 'next.html'), '<meta charset=utf-8><p>第二页的核对结果</p>');
  fs.writeFileSync(path.join(dir, 'index.html'), '<meta charset=utf-8><a href="next.html">下一页</a>');
  const link = [
    {
      criterion: 2,
      text: '可看第二页',
      steps: [
        { op: 'click', target: '下一页' },
        { op: 'see', text: '第二页的核对结果' },
      ],
    },
  ];
  const flow = await artifacts.capture('sample', 1, dir, ['index.html'], { trials: link });
  assert.equal(flow.trials[0].passed, true, flow.trials[0].error);
}
check().then(
  () => {
    console.log('无效保存被退回，修复后的记录刷新仍在');
    app.exit(0);
  },
  (err) => {
    console.error(err);
    app.exit(1);
  },
);
