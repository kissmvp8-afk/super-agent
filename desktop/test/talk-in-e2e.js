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
    // #nav-home and the input are in index.html itself, so they show before app.js has run: without its handlers a send is lost
    await page.waitForLoadState('load');
    await page.locator('#nav-home').click();
    // The box itself is in index.html, there before app.js has run; the drop hint is added by app.js right before it listens for
    // the send, so only then does a message go anywhere (CI twice sent before that, and no bubble appeared).
    const homeReady = async () => {
      await page.locator('#assistant-input').waitFor();
      await page.locator('#home .chat-drop-hint').waitFor({ state: 'attached' });
    };
    await homeReady();
    const install = () => page.evaluate(() => {
      window.motionCalls = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, timing) {
        if (timing.id === 'talk-in') window.motionCalls.push({ id: this.dataset.id, duration: timing.duration, delay: timing.delay || 0 });
        return animate.call(this, frames, timing);
      };
      window.sendMotion = (text, project = false) => {
        const input = document.querySelector(project ? '#input' : '#assistant-input');
        input.value = text; input.dispatchEvent(new Event('input'));
        document.querySelector(project ? '#composer' : '#assistant-form').requestSubmit();
      };
    });
    await install();
    fs.writeFileSync(hold, '1');
    const continuity = await page.evaluate(() => {
      sendMotion('第一条：发出后还可以接着说');
      const n = document.querySelector('#assistant-thread .me');
      const animations = n.getAnimations().filter(a => a.id === 'talk-in');
      for (const a of animations) { a.pause(); a.currentTime = 60; }
      const before = { opacity: +getComputedStyle(n).opacity, width: n.getBoundingClientRect().width, top: n.getBoundingClientRect().top };
      sendMotion('第二条：排队时也要流畅'); // drawTalk replaces the first bubble while it is still entering
      const after = document.querySelector('#assistant-thread [data-id="' + CSS.escape(n.dataset.id) + '"]');
      const result = { before, after: { opacity: +getComputedStyle(after).opacity, width: after.getBoundingClientRect().width, top: after.getBoundingClientRect().top },
        carried: animations.every(a => a.effect.target === after && a.currentTime === 60), id: n.dataset.id,
        queued: document.querySelector('#assistant-thread .queued').dataset.id };
      for (const a of animations) a.play();
      return result;
    });
    assert.ok(continuity.before.opacity > 0 && continuity.before.opacity < 1);
    close(continuity.before.opacity, continuity.after.opacity, 'opacity', .005);
    close(continuity.before.width, continuity.after.width, 'scale');
    close(continuity.before.top, continuity.after.top, 'position');
    assert.ok(continuity.carried, 'redraw keeps the very same animation and time');
    await page.locator('#assistant-input').fill('动画过程中照常输入');
    await expect(page.locator('#assistant-input')).toHaveValue('动画过程中照常输入');
    fs.unlinkSync(hold);
    await expect(page.locator('#assistant-thread .thinking')).toHaveCount(0);
    await expect(page.locator('#assistant-thread .queued')).toHaveCount(0);
    assert.equal(await page.locator('#assistant-thread .me').count(), 2);
    assert.equal(await page.evaluate(id => motionCalls.filter(c => c.id === id).length, continuity.queued), 2, 'queued -> sending never replays its two entrance effects');
    assert.ok(await page.evaluate(id => TalkBreak.timeOf(JSON.parse(localStorage.getItem('assistant.talk')).find(m => m.id === id)) > 1e12, continuity.id), 'new stable IDs retain explicit timestamps for conversation dividers');

    // Opening history is still. A reply while reading it must not drag the reader to the bottom; their own send does.
    await page.evaluate(() => localStorage.setItem('assistant.talk', JSON.stringify(Array.from({ length: 20 }, (_, i) => ({
      id: 'history-' + i, role: i % 2 ? 'ai' : 'me', text: '旧对话 ' + i + '\n第二行\n第三行',
    })))));
    await page.reload(); await page.locator('#nav-home').click(); await homeReady(); await install();
    assert.equal(await page.locator('#assistant-thread').evaluate(n => n.getAnimations({ subtree: true }).filter(a => a.id.startsWith('talk-')).length), 0);
    fs.writeFileSync(hold, '1');
    await page.evaluate(() => sendMotion('我先翻看上面的记录'));
    await page.locator('#assistant-thread').evaluate(n => { n.scrollTop = 0; });
    fs.unlinkSync(hold);
    await expect(page.locator('#assistant-thread .thinking')).toHaveCount(0);
    assert.equal(await page.locator('#assistant-thread').evaluate(n => n.scrollTop), 0, 'incoming reply preserves reading position');
    fs.writeFileSync(hold, '1');
    await page.evaluate(() => sendMotion('现在接着说'));
    // A line that grows while the bubbles still slide (the list looks far taller then) is followed too: hold them mid-way to be sure.
    await page.locator('#assistant-thread .thinking').waitFor();
    const slid = await page.evaluate(async () => {
      const list = document.querySelector('#assistant-thread'), line = list.querySelector('.thinking'), frame = () => new Promise(requestAnimationFrame);
      const shift = line.previousElementSibling.previousElementSibling.animate([{ translate: '0 1900px' }, { translate: '0 0' }], { duration: 1000 });
      shift.pause();
      const inflated = list.scrollHeight - list.scrollTop - list.clientHeight;
      const more = document.createElement('div'); more.style.height = '51px'; line.append(more);
      await frame(); await frame(); await frame();
      shift.cancel();
      for (const a of list.getAnimations({ subtree: true })) if (a.id.startsWith('talk-')) a.finish();
      const gap = list.scrollHeight - list.scrollTop - list.clientHeight;
      more.remove();
      return { inflated, gap };
    });
    assert.ok(slid.inflated > 140, 'the sliding bubble makes the list look taller: ' + slid.inflated);
    assert.ok(slid.gap < 5, 'the line that grew meanwhile is in view: ' + slid.gap);
    await expect.poll(() => page.locator('#assistant-thread').evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight)).toBeLessThan(5);
    // the line of what is being done grows by itself a moment later: still at the end (macOS CI found it 51 px short, 2026-12-23)
    await page.waitForFunction(() => document.querySelector('#assistant-thread .thinking')?.offsetHeight > 60);
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#assistant-thread').evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight) < 5, 'the end of the talk stays in view while the thinking line grows');
    fs.unlinkSync(hold);
    await expect(page.locator('#assistant-thread .thinking')).toHaveCount(0);

    // Project messages must get a fresh outgoing animation each time, not reuse a constant "sending" id.
    // The conversation is read after the project opens, and its first drawing is history (talk-in.js): a send before that has no
    // entrance (macOS CI once sent that early). Its first drawing registers the scope, also when nothing was said yet.
    await page.evaluate(() => {
      const fresh = window.TalkIn.freshIds;
      window.hubDrawn = false;
      window.TalkIn.freshIds = (scope, ids) => { if (scope.startsWith('hub:')) window.hubDrawn = true; return fresh(scope, ids); };
    });
    await page.locator('.project-open').filter({ hasText: '对话测试' }).click();
    await page.waitForFunction(() => window.hubDrawn);
    const projectIds = [];
    for (let i = 0; i < 2; i++) {
      fs.writeFileSync(hold, '1');
      const id = await page.evaluate(i => {
        sendMotion('我们继续聊聊？第 ' + i + ' 次', true);
        const n = document.querySelector('.hub-stream .user.pending');
        if (!n?.getAnimations().some(a => a.id === 'talk-in')) throw Error('project outgoing animation missing');
        return n.dataset.id;
      }, i);
      projectIds.push(id);
      fs.unlinkSync(hold);
      await expect(page.locator('.hub-stream .user.pending')).toHaveCount(0);
      // the words are kept before the answer comes, so the stand-in bubble leaves early: the turn is over with the 总管's answer under them
      await expect(page.locator('.hub-stream > .hub-msg:last-child')).toHaveClass(/\bcoordinator\b(?!.*drafting)/);
    }
    assert.notEqual(...projectIds);

    // (2026-12-16) 停 by the input box: while the 总管 works and the box is empty, 停 takes the send seal's place; pressing it ends
    // the answer (its AI run is killed) and the words come back into the box (chat-paper.js, coordinator:stop)
    fs.writeFileSync(hold, '1');
    await page.evaluate(() => sendMotion('我们再聊聊别的？', true));
    await expect(page.locator('.hub-stream .user.queued')).toHaveCount(0);   // its own turn has begun: 停 is for this sentence
    await page.locator('#stop').waitFor();
    await expect(page.locator('#send'), 'the send seal makes room for 停').toBeHidden();   // it fades out first
    await page.locator('#stop').click();
    await expect(page.locator('#input')).toHaveValue('我们再聊聊别的？');
    await expect(page.locator('#error')).toContainText('已停下');
    await expect(page.locator('#stop')).toBeHidden();
    fs.unlinkSync(hold);
    await page.locator('#input').fill('');

    await page.evaluate(async () => {
      const [id] = await window.superAgent.addFloors([{ template: 'research', name: '消息实验', goal: '讨论实验进展' }]);
      await window.superAgent.activateFloor(id);
    });
    await page.reload(); await install();
    await page.locator('.project-open').filter({ hasText: '对话测试' }).click();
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
