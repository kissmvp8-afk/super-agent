'use strict';
// 作品页 in the real window: what several projects delivered stands on one shelf; a work opens out of its niche and is used there, and
// what it kept is still there next time; it becomes one file, and a public link only after the person's own tap (a stand-in gh).
// SUPER_AGENT_WORKS_SHOTS=<dir> saves screenshots, light and dark; SUPER_AGENT_WORKS_FILM=<file>.mp4 films the screen (needs ffmpeg).
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { seed } = require('./works-seed');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'works-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), gh = path.join(root, 'gh');
  for (const dir of [bin, home, data, gh]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.copyFileSync(path.join(__dirname, 'fake-gh.js'), path.join(bin, 'gh')); fs.chmodSync(path.join(bin, 'gh'), 0o755);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const made = seed({ data, root: path.join(root, 'projects') });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ project: made.ledger, projects: Object.values(made) }));
  const shots = process.env.SUPER_AGENT_WORKS_SHOTS, film = process.env.SUPER_AGENT_WORKS_FILM;
  const dark = process.env.SUPER_AGENT_E2E_DARK === '1';
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP, colorScheme: dark ? 'dark' : 'light',
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', FAKE_GH_DIR: gh,
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  let recorder = null;
  try {
    await app.evaluate(({ app: a, shell }, at) => { a.setPath('downloads', at); shell.showItemInFolder = () => {}; }, home);
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(60000);   // the pictures are taken one after another, a page may take 12 s to load: a busy CI machine needs more than 20 s
    if (!film) await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#projects-list li').first().waitFor();   // the button is on the page before its script is: an earlier click does nothing
    const snap = async name => { if (shots) { await page.waitForTimeout(900); await page.screenshot({ path: path.join(shots, (dark ? 'dark-' : 'light-') + name + '.png') }); } };
    const pause = ms => (film ? page.waitForTimeout(ms) : null);

    if (film) {
      await (await app.browserWindow(page)).evaluate(w => { w.setMenuBarVisibility(false); w.setBounds({ x: 0, y: 0, width: 1440, height: 900 }); });
      await page.locator('#nav-works').waitFor();
      await page.waitForTimeout(1200);
      recorder = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-video_size', '1440x900', '-framerate', '30', '-f', 'x11grab', '-draw_mouse', '0', '-i', process.env.DISPLAY,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', film], { stdio: ['pipe', 'ignore', 'inherit'] });
      await page.waitForTimeout(1000);
    }

    // the shelf: newest in the big niche, a dot on what is new, every picture there
    await page.locator('#nav-works').click();
    await page.locator('.wk.open .wk-niche[data-id]').nth(5).waitFor();
    assert.deepEqual((await page.locator('.wk-niche[data-id] .wk-cap span').allInnerTexts()).sort(), ['双轮机器人', '记账小程序', '番茄钟', '速度前馈让双轮机器人的刹车更短', '缩短双轮机器人的刹车距离', '选哪种传感器', '市集海报'].filter(n => n !== '双轮机器人').sort());
    assert.equal(await page.locator('#page-title').innerText(), '作品');
    const ledger = page.locator('.wk-niche', { hasText: '记账小程序' }), stage = page.frameLocator('.wk-screen iframe');
    assert.equal(await page.locator('.wk-niche').first().locator('.wk-cap span').innerText(), '记账小程序');
    assert.equal(await page.locator('.wk-new').count(), 1);
    await ledger.locator('img.in').waitFor();
    await page.locator('.wk-niche', { hasText: '番茄钟' }).locator('img.in').waitFor();
    await snap('1-shelf');
    await pause(900);
    await page.locator('.wk-tabs button', { hasText: '文稿' }).click();
    await page.waitForFunction(() => document.querySelectorAll('.wk-niche[data-id]').length === 2);
    await pause(1200);
    await page.locator('.wk-tabs button', { hasText: '全部' }).click();
    await pause(1200);

    // opened: it is the real page, and it keeps what it is told
    await ledger.click();
    await stage.locator('#add').waitFor();
    await page.waitForFunction(() => !document.querySelector('.wk-fly'));
    assert.equal(await page.locator('.wk-versions span').innerText(), '第 3 版');
    await pause(700);
    await stage.locator('#add').click();
    assert.equal(await stage.locator('li').count(), 5);
    await snap('2-open');
    await page.locator('.wk-seg button', { hasText: '手机' }).click();
    await page.waitForFunction(() => document.querySelector('.wk-screen').getBoundingClientRect().width < 400);
    await snap('3-phone-size');
    await pause(900);
    await page.locator('.wk-seg button', { hasText: '电脑' }).click();
    await page.keyboard.press('Escape');
    await page.locator('.wk-op').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.wk-new').count(), 0);
    await pause(900);
    // the flight back from the last close may still be in the air on a slow machine: let it land before opening again
    await page.waitForFunction(() => !document.querySelector('.wk-fly'));
    await ledger.click();
    await stage.locator('li').nth(4).waitFor();
    await page.waitForFunction(() => !document.querySelector('.wk-fly'));

    // one file
    const share = page.locator('.wk-tools .main');
    await share.click();
    await page.locator('.wk-share').waitFor();
    await snap('4-share');
    await pause(900);
    await page.locator('.wk-share button', { hasText: '存成一个文件' }).click();
    await page.waitForFunction(() => !document.querySelector('.wk-share button:disabled'));
    assert.match(fs.readFileSync(path.join(home, '记账小程序.html'), 'utf8'), /<script src="data:text\/javascript/);

    // a public link: nothing leaves before the tap on the card
    await page.locator('.wk-share button', { hasText: '公开一条链接' }).click();
    const card = page.locator('#ask-dock .ask-card');
    await card.waitFor();
    assert.match(await card.innerText(), /公开「记账小程序」的链接/);
    assert.ok(!fs.existsSync(path.join(gh, 'repos')));
    await snap('5-ask');
    await pause(1200);
    await page.waitForTimeout(500);
    await card.locator('.ask-btn', { hasText: '公开' }).click();
    await page.locator('.wk-url span', { hasText: 'mvp.github.io/super-agent-works/' }).waitFor();
    assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /^https:\/\/mvp\.github\.io\/super-agent-works\//);
    await snap('6-link');
    await pause(1500);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.locator('.wk-op').waitFor({ state: 'hidden' });

    // a paper and a curve read as pages
    await page.locator('.wk-niche', { hasText: '速度前馈' }).click();
    await stage.locator('td', { hasText: '0.54' }).waitFor();
    await snap('7-paper');
    await pause(1200);
    await page.locator('.wk-back').click();
    await page.locator('.wk-op').waitFor({ state: 'hidden' });
    await page.locator('.wk-niche', { hasText: '缩短双轮' }).click();
    await stage.locator('svg .best, svg path').first().waitFor();
    await snap('8-study');
    await pause(1200);
    await page.locator('.wk-back').click();
    await page.locator('.wk-op').waitFor({ state: 'hidden' });

    // Memory and 作品 are never both open; a frame may not leave for the web
    await page.locator('#nav-memory').click();
    await page.locator('.mem.open').waitFor();
    await page.locator('.wk').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#nav-works.on').count(), 0);
    assert.deepEqual(errors, []);
    console.log('works e2e: ok');
  } catch (error) {
    // why a cover never came is only in the app's own log
    const logs = fs.readdirSync(data, { recursive: true }).filter(n => String(n).endsWith('diagnostics.jsonl'));
    for (const n of logs) console.error(fs.readFileSync(path.join(data, String(n)), 'utf8').split('\n').filter(l => l.includes('"works"')).slice(-10).join('\n'));
    throw error;
  } finally {
    if (recorder) { const ended = new Promise(done => recorder.once('close', done)); recorder.stdin.end('q'); await ended; }
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
