'use strict';
// Real Chromium pointer/keyboard gestures against the exact production markup, styles and renderer.
// Navigation callbacks are recorded, not executed: running this test needs no AI account, project or network.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const src = path.join(__dirname, '../src/renderer');
const read = file => fs.readFileSync(path.join(src, file), 'utf8');
const { point, CENTER, childrenAngles } = require('../src/renderer/radial-menu');

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const html = read('index.html');
    const button = html.match(/<button id="radial-trigger"[\s\S]*?<\/button>/)[0];
    const menu = html.match(/<dialog id="radial-menu"[\s\S]*?<\/dialog>/)[0];
    const palette = html.match(/<div id="palette"[\s\S]*?class="palette-foot"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/)[0];
    const sprite = html.match(/<svg class="ico-sprite"[\s\S]*?<\/svg>/)[0];
    await page.setContent(sprite + '<header class="bar"><div class="brand">Super Agent</div><div class="spacer"></div>' + button + '</header><main><button id="outside">outside</button></main>' + menu + palette);
    for (const file of ['style.css', 'tokens.css', 'water.css', 'icons.css', 'motion.css', 'radial-menu.css']) await page.addStyleTag({ content: read(file) });
    await page.addScriptTag({ content: read('quick-palette.js') });
    await page.addScriptTag({ content: read('radial-menu.js') });
    const app = read('app.js');
    // Execute the actual route table, mounting and shortcut wiring from app.js with safe navigation stubs.
    const wiring = app.slice(app.indexOf('  function radialGroups()'), app.indexOf('  if (ui.shotClose)'));
    assert.ok(wiring.includes('const radial = window.RadialMenu.mount'));
    await page.addScriptTag({ content: `
      window.calls = [];
      const note = (...x) => calls.push(x), $ = id => document.getElementById(id);
      const ui = { palette: $('palette'), paletteInput: $('palette-input'), paletteList: $('palette-list'), paletteClose: $('palette-close') };
      const el=(tag,cls,text)=>{ const n=document.createElement(tag); if(cls)n.className=cls; if(text)n.textContent=text;return n; };
      const {openPalette,closePalette} = createQuickPalette({ui,el,glide:(node,on)=>node.hidden=!on,closeAttention:()=>{},buildItems:()=>[
        {cat:'设置',label:'服务器',run:()=>note('server')},{cat:'项目',label:'test',run:()=>note('project')},
        {cat:'需求',label:'example',run:()=>note('request')},{cat:'模块',label:'example',run:()=>note('module')}
      ],ensureProjects:()=>{}});
      let atHome=true, state={project:null}, current=null, floorsData={floors:[]};
      const goHome=()=>note('home'), selectFloor=id=>note('floor',id), openBoard=()=>note('board'), closePages=()=>{},
        openPermits=()=>note('permits'), openRanking=page=>note('rank',page), openHelpers=()=>note('helpers'),
        openExperts=tab=>note('experts',tab), closeOver=()=>{}, closeAttention=()=>{}, openPart=id=>note('settings',id),
        openSettings=()=>note('settings'), code={view:{hidden:true}}, room={isOpen:false}, narrow={matches:false}, leftOver=false, isleAsk=false;
      window.WorksPage={open:()=>note('works'),back:()=>false};
      window.MemoryPage={open:()=>note('memory')};
      window.superAgent={openBrowser:()=>note('browser')};
      ${wiring}
      window.toProject=()=>{atHome=false; state.project={}; floorsData.floors=[{id:'r'}];};
    ` });
    const dialog = page.locator('#radial-menu'), trigger = page.locator('#radial-trigger'), stage = page.locator('.radial-stage');
    const opened = () => dialog.waitFor({ state: 'visible' });
    const closed = () => dialog.waitFor({ state: 'hidden' });
    const move = async (r, angle) => {
      const [x,y] = point(r, angle), b = await stage.boundingBox();
      await page.mouse.move(b.x + x * b.width / (2 * CENTER), b.y + y * b.height / (2 * CENTER));
    };
    const calls = () => page.evaluate(() => window.calls);
    assert.deepEqual(await calls(), []);
    // Hover and dragging over categories do not invoke anything. Only release on a child commits a route.
    await trigger.click(); await opened();
    assert.equal(await dialog.locator('[data-group]').count(), 8);
    await move(0, 0); await page.mouse.down(); await move(105, 315);
    assert.equal(await dialog.locator('[data-action]').count(), 3);
    assert.deepEqual(await calls(), []);
    if (process.env.RADIAL_SCREENSHOT) { await move(175, childrenAngles(7,8,3)[1]); await dialog.screenshot({path:process.env.RADIAL_SCREENSHOT}); }
    await move(175, childrenAngles(7,8,3)[1]); await page.mouse.up(); await closed();
    assert.deepEqual(await calls(), [['settings','servers-step']]);
    // Click and keyboard routes, and direct ordinary search remain usable.
    await trigger.click(); await opened();
    await dialog.getByRole('button',{name:'作品',exact:true}).click();
    await dialog.getByRole('button',{name:'作品：查看作品',exact:true}).click(); await closed();
    assert.deepEqual((await calls()).at(-1), ['works']);
    await page.keyboard.press('Control+Shift+K'); await opened();
    const memory = dialog.getByRole('button',{name:'记忆',exact:true});
    await memory.focus(); await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')), '记忆：打开记忆');
    await page.keyboard.press('Enter'); await closed();
    assert.deepEqual((await calls()).at(-1), ['memory']);
    // Releasing in the gap, going back to centre, Escape and pointer cancellation never invoke a route.
    for (const target of [null, 143]) {
      await trigger.click(); await opened();
      await move(0,0); await page.mouse.down(); await move(105,45);
      await move(target ?? 0,45); await page.mouse.up(); await closed();
    }
    await trigger.click(); await opened(); await page.keyboard.press('Escape'); await closed();
    assert.equal((await calls()).length,3);
    await trigger.click(); await opened(); await move(0,0); await page.mouse.down(); await move(105,45);
    await stage.dispatchEvent('pointercancel', { pointerId: 1, pointerType:'mouse', isPrimary:true });
    await page.mouse.up(); await closed();
    assert.equal((await calls()).length,3);
    // Projection switches according to project context, no fake unavailable board on home.
    await trigger.click(); await opened();
    await dialog.getByRole('button',{name:'楼层',exact:true}).click();
    assert.equal(await dialog.getByRole('button',{name:'楼层：打开白板',exact:true}).count(),0);
    await page.keyboard.press('Escape'); await closed();
    await page.evaluate(()=>window.toProject());
    await trigger.click(); await opened(); await dialog.getByRole('button',{name:'楼层',exact:true}).click();
    await dialog.getByRole('button',{name:'楼层：打开白板',exact:true}).click(); await closed();
    assert.deepEqual((await calls()).at(-1),['board']);
    // Radial search uses the existing palette and fills the real query.
    await trigger.click(); await opened(); await dialog.getByRole('button',{name:'搜索',exact:true}).click();
    await dialog.getByRole('button',{name:'搜索：查找需求',exact:true}).click(); await closed();
    await page.locator('#palette').waitFor(); assert.equal(await page.locator('#palette-input').inputValue(),'需求');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k'); await page.locator('#palette').waitFor();
    assert.equal(await page.locator('#palette-input').inputValue(),'');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    console.log('Radial drag, click, keyboard, cancellation, project context and original search passed');
  } finally { await browser.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
