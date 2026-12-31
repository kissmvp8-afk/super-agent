'use strict';
// A page that replaces, cancels and empties clip-path animations all the time, in the engine as the app sets it up (src/page-engine.js).
// Without that setup Electron 45.2.3 loses the page's process here within a few seconds: CLIP_PATH_AS_IS=1 shows it.
//   npx electron --no-sandbox test/clip-path-e2e.js
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
if (main.indexOf("require('./page-engine').prepare(app)") < 0) { console.error('main.js no longer sets the engine up'); process.exit(1); }
if (!process.env.CLIP_PATH_AS_IS) require('../src/page-engine').prepare(app);

const LONG = 12000;
function churn() {
  let turns = 0;
  const box = document.getElementById('box'), any = list => list[Math.random() * list.length | 0], R = Math.random;
  const card = () => { const d = document.createElement('div'); d.className = 'b'; d.innerHTML = '<div>' + 'text '.repeat(5 + R() * 60) + '</div>'; return d; };
  const runs = d => d.getAnimations();
  const open = d => {
    const far = 30 + R() * 80, frames = [];
    for (let i = 0; i <= 20; i++) { const k = 1 - i / 20; frames.push({ transform: `translate(0px, ${20 * k}px)`, clipPath: `inset(-60px -60px ${far * k - 60 * (1 - k)}px -60px)` }); }
    d.animate(frames, { duration: 60 + R() * 300, easing: 'linear' });
  };
  const ways = [open, open, open,
    d => { const old = runs(d); open(d); for (const a of old) a.cancel(); },
    d => { for (const a of runs(d)) a.cancel(); },
    d => { for (const a of runs(d)) a.finish(); },
    d => { for (const a of runs(d)) a.effect = null; },
    d => { runs(d)[0]?.pause(); },
    d => { const a = runs(d)[0]; if (a?.effect?.setKeyframes) a.effect.setKeyframes([{ opacity: .4 }, { opacity: 1 }]); },
    d => { d.classList.add('t'); d.classList.toggle('x'); }, d => { d.classList.add('t'); d.classList.toggle('x'); },
    d => { d.style.display = 'none'; setTimeout(() => { d.style.display = ''; }, R() * 80); },
    d => { d.style.visibility = d.style.visibility ? '' : 'hidden'; },
    d => { d.style.opacity = R(); },
    d => { const c = d.cloneNode(true); d.replaceWith(c); open(c); },
    d => { d.parentNode.prepend(d); },
    d => { if (box.querySelectorAll('.b').length < 80) d.append(card()); else d.remove(); },
    d => { d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 }); }];
  for (let i = 0; i < 14; i++) box.append(card());
  const step = () => {
    setTimeout(step, R() * 30);
    turns++;
    while (box.children.length < 10) box.append(card());
    for (let i = 0; i < 7; i++) any(ways)(any(box.querySelectorAll('.b')));
    if (R() < .3) void box.offsetHeight;
  };
  step();
  window.turns = () => turns;
}
const page = `<!doctype html><style>.b { border: 1px solid; margin: 4px; padding: 4px; background: #ddd; } .b .b { margin: 2px; } #box { overflow: auto; height: 700px; }
  .t { transition: clip-path .2s, opacity .15s; clip-path: inset(0); } .t.x { clip-path: inset(0 60% 0 0); }</style><div id="box"></div><script>(${churn})()</script>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 800, show: true });
  win.webContents.on('render-process-gone', (e, d) => { console.error('the page was lost: ' + d.reason + ' ' + d.exitCode); app.exit(1); });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page));
  setTimeout(async () => {
    const turns = await win.webContents.executeJavaScript('window.turns()');
    if (turns < 50) { console.error('the page stood still: ' + turns); app.exit(1); return; }
    console.log('clip-path e2e: ok');
    app.exit(0);
  }, LONG);
});
