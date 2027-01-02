'use strict';
// Real Electron renderer, WAAPI and input queues; a local fake CLI holds replies until the test releases them.
// Freeze animation times to check visual continuity, not wall-clock frame rate or real-model latency.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');
const close = (a, b, label, tolerance = .6) => assert.ok(Math.abs(a - b) < tolerance, `${label}: ${a} -> ${b}`);

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-in-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), project = path.join(root, '对话测试');
  for (const dir of [bin, home, data, project]) fs.mkdirSync(dir);
  // Use setup-python's interpreter on macOS as well as Linux, not an older /usr/bin/python3.
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  const hold = path.join(root, 'hold');
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs');
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
const input = fs.readFileSync(0, 'utf8');
while (fs.existsSync(${JSON.stringify(hold)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
const home = input.includes('IDEA_JSON');
console.log('<<<' + (home ? 'IDEA' : 'COORD') + '_JSON');
console.log(JSON.stringify(home ? {kind:'chat', reply:'收到，我们接着聊。'} : {action:'answer', reply:'我在这里，我们接着聊。'}));
console.log((home ? 'IDEA' : 'COORD') + '_JSON>>>');
`, { mode: 0o755 });
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setProject(project); settings.setAvailable(['claude']); settings.setConnected('claude', true); settings.setRole('plan', 'claude'); settings.setHandsOff('watch');
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    await require('./test-keychain').testKeychain(app);   // macOS: no login keychain in the test's HOME
    const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await page.waitForFunction(async () => (await window.superAgent?.state())?.providers.some(p => p.id === 'claude' && p.ready));
    await page.waitForLoadState('load');
    await page.locator('#crumb-project', { hasText: '对话测试' }).waitFor();
    // The breadcrumb appears before loadFloors has read the hub. The empty conversation
    // marks the first render, which also establishes the baseline for outgoing animations.
    await page.locator('#chat #empty').waitFor();
    const install = () => page.evaluate(() => {
      window.motionCalls = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        if (timing.id === 'talk-in') window.motionCalls.push({ id: this.dataset.id, duration: timing.duration, delay: timing.delay || 0 });
        return animate.call(this, frames, timing);
      };
      window.sendMotion = text => {
        const input = document.querySelector('#input');
        input.value = text; input.dispatchEvent(new Event('input'));
        document.querySelector('#composer').requestSubmit();
      };
    });
    await install();
    fs.writeFileSync(hold, '1');
    const continuity = await page.evaluate(() => {
      sendMotion('第一条：发出后还可以接着说');
      const n = document.querySelector('.hub-stream .user.pending');
      const animations = n.getAnimations().filter(a => a.id === 'talk-in');
      for (const a of animations) { a.pause(); a.currentTime = 60; }
      const before = { opacity: +getComputedStyle(n).opacity, width: n.getBoundingClientRect().width, top: n.getBoundingClientRect().top };
      sendMotion('第二条：排队时也要流畅'); // renderProjectHub redraws while the first bubble is still entering
      const after = document.querySelector('.hub-stream [data-id="' + CSS.escape(n.dataset.id) + '"]');
      const result = { before, after: { opacity: +getComputedStyle(after).opacity, width: after.getBoundingClientRect().width, top: after.getBoundingClientRect().top },
        carried: animations.every(a => a.effect.target === after && a.currentTime === 60), id: n.dataset.id,
        queued: document.querySelector('.hub-stream .user.queued').dataset.id };
      for (const a of animations) a.play();
      return result;
    });
    assert.ok(continuity.before.opacity > 0 && continuity.before.opacity < 1);
    close(continuity.before.opacity, continuity.after.opacity, 'opacity', .005);
    close(continuity.before.width, continuity.after.width, 'scale');
    close(continuity.before.top, continuity.after.top, 'position');
    assert.ok(continuity.carried, 'redraw keeps the very same animation and time');
    await page.locator('#input').fill('动画过程中照常输入');
    await expect(page.locator('#input')).toHaveValue('动画过程中照常输入');
    await page.locator('#input').fill('');
    fs.unlinkSync(hold);
    await expect(page.locator('.hub-stream .user.pending')).toHaveCount(0);
    await expect(page.locator('.hub-stream .user.queued')).toHaveCount(0);
    assert.equal(await page.evaluate(id => motionCalls.filter(c => c.id === id).length, continuity.queued), 2, 'queued -> sending never replays its two entrance effects');

    // Project messages must get a fresh outgoing animation each time, not reuse a constant "sending" id.
    const projectIds = [];
    for (let i = 0; i < 2; i++) {
      fs.writeFileSync(hold, '1');
      const id = await page.evaluate(i => {
        sendMotion('我们继续聊聊？第 ' + i + ' 次');
        const n = document.querySelector('.hub-stream .user.pending');
        if (!n?.getAnimations().some(a => a.id === 'talk-in')) throw Error('project outgoing animation missing');
        return n.dataset.id;
      }, i);
      projectIds.push(id);
      fs.unlinkSync(hold);
      await expect(page.locator('.hub-stream .user.pending')).toHaveCount(0);
      await expect(page.locator('.hub-stream > .hub-msg:last-child')).toHaveClass(/\bcoordinator\b(?!.*drafting)/);
    }
    assert.notEqual(...projectIds);

    // (2026-12-16) 停 by the input box: while the 总管 works and the box is empty, 停 takes the send seal's place; pressing it ends
    // the answer (its AI run is killed) and the words come back into the box (chat-paper.js, coordinator:stop)
    fs.writeFileSync(hold, '1');
    await page.evaluate(() => sendMotion('我们再聊聊别的？'));
    await expect(page.locator('.hub-stream .user.queued')).toHaveCount(0);   // its own turn has begun: 停 is for this sentence
    await page.locator('#stop').waitFor();
    await expect(page.locator('#send'), 'the send seal makes room for 停').toBeHidden();   // it fades out first
    await page.locator('#stop').click();
    await expect(page.locator('#input')).toHaveValue('我们再聊聊别的？');
    await expect(page.locator('#error')).toContainText('已停下');
    await expect(page.locator('#stop')).toBeHidden();
    fs.unlinkSync(hold);
    await page.locator('#input').fill('');

    // (2027-01-02) the steps of an answer stand in the conversation, the box keeps only 停; the answer takes the bubble's own place, its
    // steps folded over it, and at no moment are both on the page or is there neither
    fs.writeFileSync(hold, '1');
    await page.evaluate(() => sendMotion('最后说一句，在想什么？'));
    const thinking = page.locator('.hub-stream > .hub-msg.thinking');
    await expect(thinking).toHaveCount(1);
    await expect(thinking.locator('.hub-msg-head')).toHaveText('项目总管');
    await expect(thinking.locator('.doing-now').last()).toBeVisible();
    await expect(page.locator('.hub-stream > .hub-msg').last()).toHaveClass(/thinking/);
    assert.deepEqual(await page.evaluate(() => { const d = document.querySelector('#composer-doing'); return [d.hidden, d.childNodes.length, d.getBoundingClientRect().height]; }), [false, 0, 0]);
    await expect(page.locator('#stop')).toBeVisible();
    await page.waitForTimeout(1500);   // long enough for the step to show its clock
    await expect(thinking.locator('.doing-time')).toHaveText(/秒/);
    if (process.env.SUPER_AGENT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'thinking.png') });
    await page.evaluate(() => {
      window.thinkingSeen = [];
      const top = document.querySelector('.hub-msg.thinking').getBoundingClientRect().top;
      new MutationObserver(() => {
        const all = [...document.querySelectorAll('.hub-stream > .hub-msg')], at = all.findLastIndex(n => n.textContent.includes('最后说一句'));
        window.thinkingSeen.push({ answers: all.length - 1 - at, top, now: all.at(-1).getBoundingClientRect().top, opacity: getComputedStyle(all.at(-1)).opacity });
      }).observe(document.querySelector('#project-hub'), { childList: true });
    });
    fs.unlinkSync(hold);
    const answered = page.locator('.hub-stream > .hub-msg.coordinator:not(.drafting)').last();
    await expect(thinking).toHaveCount(0);
    await expect(answered.locator('.ws-head')).toHaveText(/用了 \d+ 步 · \d+ 秒/);
    await expect(answered.locator('.answer')).toContainText('我们接着聊。');
    const seen = await page.evaluate(() => window.thinkingSeen);
    assert.ok(seen.length && seen.every(s => s.answers === 1 && s.opacity === '1'), 'one bubble all the way: ' + JSON.stringify(seen));
    await answered.locator('.ws-head').click();
    assert.ok(await answered.locator('.ws-step:visible').count() >= 1);
    await page.evaluate(() => { document.querySelector('.ws-fold.is-open').kept = true; });
    await app.evaluate(({ BrowserWindow }, folder) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('coordinator:changed', { folder }); }, project);
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => document.querySelector('.hub-stream .ws-fold.is-open')?.kept), true, 'an open one stays open when the room is drawn again');
    if (process.env.SUPER_AGENT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'answered.png') });

    await page.evaluate(async () => {
      const [id] = await window.superAgent.addFloors([{ template: 'research', name: '消息实验', goal: '讨论实验进展' }]);
      await window.superAgent.activateFloor(id);
    });
    await page.reload();
    await page.locator('#crumb-project', { hasText: '对话测试' }).waitFor();
    await install();
    await page.locator('#mention-chips .mention-chip.t-research').click();
    // (2026-12-11) one chat room: picking a floor puts its @ in the box, and the waiting words show in the room itself.
    await expect(page.locator('#input')).toHaveValue(/^@\S*消息实验 $/);
    fs.writeFileSync(hold, '1');
    assert.ok(await page.evaluate(() => {
      sendMotion(document.querySelector('#input').value + '这一步是什么？', true);
      return document.querySelector('.hub-stream .user.pending')?.getAnimations().some(a => a.id === 'talk-in');
    }), 'a floor conversation animates its outgoing message too');
    fs.unlinkSync(hold);
    await expect(page.locator('.hub-stream .user.pending')).toHaveCount(0);
    await expect(page.locator('.hub-stream .user.to-floor').last()).toContainText('这一步是什么？');
    await expect(page.locator('.hub-stream .hub-msg.floor').last()).toContainText('消息实验');

    // Focused compositor checks with a clipped viewport, using the production TalkIn + Settle scripts.
    await page.evaluate(() => {
      const host = document.createElement('div'); host.id = 'motion-fixture';
      host.style.cssText = 'position:fixed;inset:100px auto auto 100px;width:500px;height:180px;overflow:auto;background:#eee;z-index:10000';
      const list = document.createElement('ol'); list.id = 'motion-list'; list.style.cssText = 'margin:0;padding:0'; host.append(list); document.body.append(host);
      window.drawMotion = count => {
        const before = TalkIn.snap(list);
        list.replaceChildren(...Array.from({ length: count }, (_, i) => {
          const n = document.createElement('li'); n.dataset.id = 'fixture-' + i; n.className = 'ai'; n.textContent = '消息 ' + i;
          n.style.cssText = 'height:40px;list-style:none'; return n;
        }));
        TalkIn.play(list, before, 'fixture', [], host);
      };
      drawMotion(0); drawMotion(16);
    });
    const batch = await page.locator('#motion-list').evaluate(n => ({
      end: Math.max(...n.getAnimations({ subtree: true }).map(a => a.effect.getComputedTiming().endTime)),
      offscreen: [...n.children].slice(6).some(c => c.getAnimations().length),
    }));
    assert.ok(batch.end <= 400, 'burst does not accumulate seconds of stagger');
    assert.equal(batch.offscreen, false);
    await page.waitForFunction(() => !document.querySelector('#motion-list').getAnimations({ subtree: true }).length);
    assert.ok(await page.evaluate(() => {
      TalkIn.forget('fixture'); drawMotion(0); drawMotion(3);
      return document.querySelector('#motion-list').getAnimations({ subtree: true }).length;
    }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => !document.getAnimations().some(a => a.id.startsWith('talk-')));
    await page.evaluate(() => { document.querySelector('#motion-fixture').scrollTop = 9999; drawMotion(20); });
    assert.equal(await page.locator('#motion-list').evaluate(n => n.getAnimations({ subtree: true }).length), 0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.ok(await page.evaluate(() => {
      TalkIn.forget('fixture'); drawMotion(0); drawMotion(4);
      return document.querySelector('#motion-list').getAnimations({ subtree: true }).length;
    }));
    // Playwright forces Electron visible even after BrowserWindow.hide(). Deliver the visibility event explicitly;
    // the animation objects and the production visibility listener remain real.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.id.startsWith('talk-')).length), 0);
    await page.evaluate(() => drawMotion(6));
    await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
    assert.equal(await page.locator('#motion-list').evaluate(n => n.getAnimations({ subtree: true }).length), 0, 'returning to foreground does not replay hidden replies');
    await page.evaluate(() => document.querySelector('#motion-fixture').remove());
    assert.deepEqual(errors, []);
    console.log('PASS talk motion: continuous redraw, queued identity, repeat send, reading position, bounded burst, clipping, reduced motion and background.');
  } finally { fs.rmSync(hold, { force: true }); await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
